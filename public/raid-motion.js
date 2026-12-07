// Shared movement contract. Coordinates and clock are authoritative; clients only render plans.
const plans = new WeakMap();
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function randomStep(state) {
  let x = state.value | 0;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  state.value = x >>> 0;
  return state.value / 4294967296;
}
export function createMotion(points, at, rules, seed) {
  return {
    at,
    points: points.map((p) => ({ x: p.x, y: p.y })),
    seed: seed || 1,
    walk: (rules.walk / rules.meters) * 4096,
    run: (rules.run / rules.meters) * 4096,
    runChance: rules.runChance,
    pauseChance: rules.pauseChance,
    pauseSeconds: rules.pauseSeconds,
  };
}
export function sampleMotion(plan, time) {
  if (!plan || !plan.points?.length) return null;
  const points = plan.points;
  if (plan.linear) {
    const u = Math.max(0, Math.min(1, (time - plan.at) / plan.duration)),
      a = points[0],
      b = points.at(-1);
    return {
      x: a.x + (b.x - a.x) * u,
      y: a.y + (b.y - a.y) * u,
      heading: Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 2,
      remaining: u < 1 ? [b] : [],
      done: u >= 1,
      paused: false,
    };
  }
  let cache = plans.get(plan);
  if (!cache) {
    const lengths = [0];
    for (let i = 1; i < points.length; i++)
      lengths.push(lengths.at(-1) + distance(points[i - 1], points[i]));
    cache = {
      lengths,
      total: lengths.at(-1),
      phases: [],
      elapsed: 0,
      traveled: 0,
      rng: { value: plan.seed },
    };
    plans.set(plan, cache);
  }
  const elapsed = Math.max(0, (time - plan.at) / 1000);
  while (
    cache.elapsed <= elapsed &&
    cache.traveled < cache.total &&
    cache.phases.length < 20000
  ) {
    const running = randomStep(cache.rng) < plan.runChance,
      paused = randomStep(cache.rng) < plan.pauseChance;
    const speed = paused ? 0 : running ? plan.run : plan.walk;
    const duration = paused ? Math.max(0.05, plan.pauseSeconds) : 2;
    const end = Math.min(cache.total, cache.traveled + speed * duration);
    cache.phases.push({
      at: cache.elapsed,
      duration,
      distance: cache.traveled,
      end,
      speed,
      paused,
      running,
      look: randomStep(cache.rng) * Math.PI * 2,
    });
    cache.elapsed += duration;
    cache.traveled = end;
  }
  let low = 0,
    high = cache.phases.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (cache.phases[mid].at <= elapsed) low = mid;
    else high = mid - 1;
  }
  const phase = cache.phases[low];
  const traveled = phase
    ? Math.min(
        phase.end,
        phase.distance + Math.max(0, elapsed - phase.at) * phase.speed,
      )
    : 0;
  let index = 1;
  while (index < points.length && cache.lengths[index] <= traveled) index++;
  if (index >= points.length)
    return {
      ...points.at(-1),
      remaining: [],
      done: true,
      paused: false,
      heading:
        points.length > 1
          ? Math.atan2(
              points.at(-1).y - points.at(-2).y,
              points.at(-1).x - points.at(-2).x,
            ) +
            Math.PI / 2
          : 0,
    };
  const a = points[index - 1],
    b = points[index],
    span = cache.lengths[index] - cache.lengths[index - 1],
    u = span ? (traveled - cache.lengths[index - 1]) / span : 0;
  return {
    x: a.x + (b.x - a.x) * u,
    y: a.y + (b.y - a.y) * u,
    heading: phase?.paused
      ? phase.look
      : Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 2,
    remaining: points.slice(index),
    done: false,
    paused: phase?.paused ?? false,
    running: phase?.running ?? false,
  };
}
export function visibleMotion(plan, time) {
  const a = sampleMotion(plan, time),
    b = sampleMotion(plan, time + 300);
  if (!a || a.done) return null;
  return {
    at: time,
    linear: true,
    duration: 300,
    points: [
      { x: a.x, y: a.y },
      { x: b.x, y: b.y },
    ],
  };
}
// Local perception chooses an attack intent, never a hit or a damage result.
export function chooseVisibleTarget(
  actors,
  poses,
  me,
  team,
  radius,
  currentId,
) {
  let best = null,
    bestDistance = Infinity;
  for (const actor of actors) {
    if (actor.team === team) continue;
    const pose = poses.get(actor.id) ?? actor,
      d = Math.hypot(pose.x - me.x, pose.y - me.y);
    if (d > radius) continue;
    if (actor.id === currentId) return { ...pose, id: actor.id };
    if (d < bestDistance) {
      bestDistance = d;
      best = { ...pose, id: actor.id };
    }
  }
  return best;
}

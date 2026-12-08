import {
  createMotion,
  sampleMotion,
  visibleMotion,
} from "./public/raid-motion.js";
import { randomUUID } from "node:crypto";
import { outpostMap, outpostObstacles } from "./public/outpost-level.js";
import {
  distance,
  findPath,
  blocked,
  validateConfig,
} from "./public/dam-navigation.js";
import {
  carriedAreas,
  wornSlots,
  inventoryGrid,
  firstFree,
  relocate,
} from "./public/inventory-model.js";
import { createInventoryActions } from "./inventory-actions.mjs";
export const defaultRaidRules = {
  version: 1,
  meters: 2000,
  obstacles: [],
  walk: 2.4,
  run: 5.5,
  runChance: 0.55,
  pauseChance: 0.08,
  pauseSeconds: 1.5,
  hitChance: 0.32,
  damage: 16,
  fireSeconds: 1.2,
  probabilityExit: 0.5,
  vision: 100,
  searchDistance: 1,
  exitDistance: 10,
  exitSeconds: 10,
  elevatorSeconds: 180,
  roundSeconds: 1800,
  weightLimit: 30,
};
const colors = [
  "#38b7ff",
  "#ff5a64",
  "#fac454",
  "#9b8dff",
  "#65d8b4",
  "#e585db",
  "#f18d43",
  "#83b943",
  "#5dd3db",
  "#a29ce6",
  "#d8b692",
  "#d36a9d",
  "#b6d86f",
  "#d17856",
];
export function createRaids(
  db,
  inventory,
  map,
  { now = Date.now, random = Math.random } = {},
) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS raid_matches(id TEXT PRIMARY KEY,data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS raid_settings(id INTEGER PRIMARY KEY,data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS raid_queue(visitor TEXT PRIMARY KEY,data TEXT NOT NULL)",
  );
  const put = db.prepare(
      "INSERT INTO raid_matches VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
    ),
    queue = new Map(
      db
        .prepare("SELECT visitor,data FROM raid_queue")
        .all()
        .map((r) => [r.visitor, JSON.parse(r.data)]),
    ),
    matches = new Map(
      db
        .prepare(
          "SELECT id,data FROM raid_matches WHERE COALESCE(json_extract(data,'$.archived'),0)=0",
        )
        .all()
        .map((r) => [r.id, JSON.parse(r.data)]),
    );
  db.prepare(
    "DELETE FROM raid_inventory_locks WHERE raid NOT IN (SELECT id FROM raid_matches)",
  ).run();
  for (const m of matches.values()) {
    m.rules = { ...defaultRaidRules, ...m.rules };
    m.events ??= [];
    for (const a of m.actors)
      if (!a.motion && a.path?.length && !a.outcome)
        a.motion = createMotion(
          [{ x: a.x, y: a.y }, ...a.path],
          now(),
          m.rules,
          Math.floor(random() * 4294967295),
        );
  }
  for (const [v] of queue)
    if (
      [...matches.values()].some((m) =>
        m.actors.some((a) => a.visitor === v && !a.dismissed),
      )
    )
      queue.delete(v);
  let rules = {
    ...defaultRaidRules,
    ...map.navigation,
    ...JSON.parse(
      db.prepare("SELECT data FROM raid_settings WHERE id=1").get()?.data ??
        "{}",
    ),
  };
  const persist = (m) => {
    put.run(m.id, JSON.stringify(m));
    m.checkpointAt = now();
  };
  const saveQueue = () => {
    db.exec("DELETE FROM raid_queue");
    const s = db.prepare("INSERT INTO raid_queue VALUES (?,?)");
    for (const [id, q] of queue) s.run(id, JSON.stringify(q));
  };
  let cachedDefinitions,
    cachedIndex,
    definitionsUntil = 0;
  function definitions() {
    if (!cachedDefinitions || now() >= definitionsUntil) {
      cachedDefinitions = inventory.definitions();
      cachedIndex = new Map(cachedDefinitions.map((d) => [d.id, d]));
      definitionsUntil = now() + 5000;
    }
    return cachedDefinitions;
  }
  function definitionIndex() {
    definitions();
    return cachedIndex;
  }
  const locate = (v) => {
    for (const m of matches.values()) {
      const a = m.actors.find((a) => a.visitor === v && !a.dismissed);
      if (a) return { m, a };
    }
    return {};
  };
  function roll(m) {
    let x = m.rng ?? 123456789;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    m.rng = x >>> 0;
    return m.rng / 4294967296;
  }
  const pixels = (m, meters) => (meters / m.rules.meters) * 4096,
    meters = (m, d) => (d / 4096) * m.rules.meters;
  function freshItems(m, box) {
    if (box.items) return;
    const defs = definitions();
    box.items = [];
    box.rows = 6;
    for (let i = 0, n = 1 + Math.floor(roll(m) * 5); i < n; i++) {
      const d = defs[Math.floor(roll(m) * defs.length)];
      if (!d) break;
      const unit = {
        id: randomUUID(),
        item: d.id,
        bound: false,
        quantity: 1,
        at: { area: "main", x: 0, y: 0 },
      };
      const index = definitionIndex();
      let at;
      while (
        !(at = firstFree(box.items, index, unit, "main", false, () => ({
          columns: 6,
          rows: box.rows,
        })))
      ) {
        box.rows++;
        if (box.rows > 120) throw Error("物品尺寸超过容器限制");
      }
      unit.at = at;
      box.items.push(unit);
    }
    box.revision = 0;
    m.critical = true;
  }
  function settle(m, a, outcome) {
    if (a.outcome) return;
    m.critical = true;
    a.outcome = outcome;
    a.finished = now();
    a.path = [];
    a.motion = null;
    a.target = null;
    a.exiting = null;
    a.openBox = null;
    if (outcome === "failed") {
      const lost = a.items.filter(
        (i) => i.at.area !== "secure" && i.at.slot !== "secure",
      );
      const box = {
        id: "body-" + a.id,
        name: "战利品箱",
        icon: "dwqx",
        x: a.x,
        y: a.y,
        items: [],
        rows: 6,
        revision: 0,
      };
      const defs = definitionIndex();
      for (const item of lost) {
        let at;
        while (
          !(at = firstFree(box.items, defs, item, "main", false, () => ({
            columns: 6,
            rows: box.rows,
          })))
        )
          box.rows++;
        box.items.push({ ...item, bound: false, at });
      }
      m.boxes.push(box);
      a.items = a.items.filter(
        (i) => i.at.area === "secure" || i.at.slot === "secure",
      );
    }
  }
  function flush(m) {
    const pending = m.actors.some((a) => a.visitor && a.outcome && !a.saved);
    if (!pending) {
      if (m.critical || now() - (m.checkpointAt ?? 0) >= 5000) {
        m.critical = false;
        persist(m);
      }
      return;
    }
    persist(m);
    for (const a of m.actors.filter(
      (a) => a.visitor && a.outcome && !a.saved,
    )) {
      inventory.raidFinish(a.visitor, m.id, a.items);
      a.saved = true;
    }
    persist(m);
  }
  function target(m, a, p, kind = "move") {
    let destination = p;
    if (m.level === "outpost-3d" && kind === "search") {
      const d = distance(a, p),
        r = Math.min(d, pixels(m, 0.85));
      if (d > 0) {
        const near = {
          x: p.x + ((a.x - p.x) / d) * r,
          y: p.y + ((a.y - p.y) / d) * r,
        };
        if (!blocked(near, near, m.rules.obstacles)) destination = near;
      }
    }
    const path = findPath(a, destination, m.rules.obstacles);
    if (!path) throw Error("目标不可达，请调整位置或联系管理员完善导航");
    a.path = path
      .slice(1)
      .filter((p) => distance(a, p) > 0.001)
      .map((p) => ({ x: p.x, y: p.y }));
    a.motion = createMotion(
      [{ x: a.x, y: a.y }, ...a.path],
      now(),
      m.rules,
      Math.floor(roll(m) * 4294967295),
    );
    a.target = { id: p.id, x: p.x, y: p.y, name: p.name, actor: p.actor, kind };
    a.exiting = null;
    a.openBox = null;
    a.behavior = "前往" + (p.name ?? "目标区域");
  }
  function botLoadout(m) {
    const defs = definitions(),
      items = [];
    for (const [type, slot] of [
      ["rifle", "primary"],
      ["helmet", "helmet"],
      ["armor", "armor"],
      ["rig", "rig"],
      ["backpack", "backpack"],
    ]) {
      const options = defs.filter((d) => d.type === type);
      const d = options[Math.floor(roll(m) * options.length)];
      if (d)
        items.push({
          id: randomUUID(),
          item: d.id,
          bound: false,
          at: { slot },
        });
    }
    return items;
  }
  function create(players, squad, prototype = false) {
    const level = prototype ? outpostMap : map;
    const id = randomUUID(),
      spawns = level.points.filter((p) => p.icon === "csd"),
      m = {
        id,
        squad,
        level: prototype ? "outpost-3d" : "inlet",
        created: now(),
        last: now(),
        rules: prototype
          ? {
              ...defaultRaidRules,
              meters: 360,
              obstacles: outpostObstacles(),
              hitChance: 0.42,
              damage: 12,
              roundSeconds: 900,
            }
          : structuredClone(rules),
        actors: [],
        boxes: [],
        exits: level.points
          .filter((p) => p.type === "retreat")
          .map((p) => ({
            ...p,
            active: p.icon !== "sjcld" || random() < rules.probabilityExit,
          })),
        elevatorUntil: 0,
        events: [],
        seed: randomUUID(),
        rng: Math.floor(random() * 4294967295) || 1,
      };
    const shuffled = [...spawns];
    for (let j = prototype ? 0 : shuffled.length - 1; j > 0; j--) {
      const k = Math.floor(roll(m) * (j + 1));
      [shuffled[j], shuffled[k]] = [shuffled[k], shuffled[j]];
    }
    let ix = 0;
    for (let team = 0; team < spawns.length; team++) {
      const spawn = shuffled[team];
      for (let number = 1; number <= (squad ? 3 : 1); number++) {
        const player = players[ix++];
        m.actors.push({
          id: randomUUID(),
          visitor: player?.visitor,
          name: player?.name ?? "游荡者",
          team,
          number,
          color: colors[team],
          x:
            spawn.x +
            (squad ? (number === 1 ? -18 : number === 2 ? 18 : 0) : 0),
          y: spawn.y + (squad && number === 3 ? -28 : 0),
          spawn: spawn.id,
          side: [
            "dam-370",
            "dam-371",
            "dam-372",
            "dam-373",
            "dam-374",
            "dam-375",
            "dam-376",
          ].includes(spawn.id)
            ? "west"
            : "east",
          heading: 0,
          hp: 100,
          items: player
            ? inventory.raidBegin(player.visitor, id)
            : botLoadout(m),
          path: [],
          revision: 0,
          kills: 0,
          seenAbsent: [],
          behavior: "观察周边",
          shotAt: 0,
          nextDecision: now() + 3000,
          bot: !player,
        });
      }
    }
    const regions = level.regions.filter((p) =>
      ["军营", "水泥厂", "行政辖区", "主变电站", "游客中心"].includes(p.name),
    );
    for (const r of regions) {
      const candidates = level.points
        .filter((p) => p.icon === "bxx")
        .filter(
          (p) =>
            regions.reduce(
              (best, q) => (distance(p, q) < distance(p, best) ? q : best),
              regions[0],
            ).name === r.name,
        );
      if (candidates.length)
        m.boxes.push({
          ...candidates[Math.floor(roll(m) * candidates.length)],
          region: r.name,
          safe: true,
        });
    }
    m.boxes.push(
      ...level.points
        .filter(
          (p) =>
            !p.type &&
            p.icon !== "bxx" &&
            p.catalog !== "fish" &&
            !level.unavailableIcons.includes(p.icon),
        )
        .map((p) => ({ id: p.id, name: p.name, icon: p.icon, x: p.x, y: p.y })),
    );
    matches.set(id, m);
    persist(m);
    return m;
  }
  function admit(players, squad) {
    const existing = [...matches.values()].find(
      (m) =>
        m.level !== "outpost-3d" &&
        m.squad === squad &&
        now() - m.created < 15000 &&
        m.actors.some((a) => a.visitor && !a.outcome) &&
        m.actors.filter((a) => a.bot && !a.outcome).length >= players.length,
    );
    if (!existing) return create(players, squad);
    const freeTeams = [
      ...new Set(
        existing.actors.filter((a) => a.bot && !a.outcome).map((a) => a.team),
      ),
    ].filter((team) =>
      existing.actors
        .filter((a) => a.team === team)
        .every((a) => a.bot && !a.outcome),
    );
    const slots = existing.actors
      .filter((a) => freeTeams.includes(a.team))
      .slice(0, players.length);
    if (slots.length < players.length) return create(players, squad);
    for (let i = 0; i < players.length; i++) {
      const a = slots[i],
        p = players[i],
        spawn = map.points.find((p) => p.id === a.spawn);
      Object.assign(a, {
        visitor: p.visitor,
        name: p.name,
        bot: false,
        items: inventory.raidBegin(p.visitor, existing.id),
        x:
          spawn.x +
          (squad ? (a.number === 1 ? -18 : a.number === 2 ? 18 : 0) : 0),
        y: spawn.y + (squad && a.number === 3 ? -28 : 0),
        hp: 100,
        path: [],
        target: null,
        openBox: null,
        exiting: null,
        behavior: "观察周边",
      });
    }
    persist(existing);
    return existing;
  }
  function attemptQueue() {
    const live = [...queue.entries()].filter(
      ([, q]) => now() - q.heartbeat < 15000,
    );
    if (live.length < 3) return;
    const group = live.slice(0, Math.min(42, Math.floor(live.length / 3) * 3));
    admit(
      group.map(([visitor, q]) => ({ visitor, name: q.name })),
      true,
    );
    for (const [v] of group) queue.delete(v);
    saveQueue();
  }
  function tick() {
    const time = now();
    for (const m of matches.values()) {
      if (m.actors.some((a) => a.visitor && a.outcome && !a.saved)) flush(m);
      if (!m.actors.some((a) => a.visitor && !a.outcome)) continue;
      const dt = Math.min(0.5, (time - m.last) / 1000);
      m.last = time;
      for (const a of m.actors) {
        if (!a.outcome && a.motion) {
          const pose = sampleMotion(a.motion, time);
          a.x = pose.x;
          a.y = pose.y;
          a.path = pose.remaining;
          a.heading = pose.heading;
        }
      }
      const cell = (p) => [
        Math.floor(p.x / pixels(m, m.rules.vision)),
        Math.floor(p.y / pixels(m, m.rules.vision)),
      ];
      const grid = new Map();
      for (const b of m.actors) {
        if (b.outcome) continue;
        const key = cell(b).join(",");
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(b);
      }
      for (const a of m.actors) {
        if (a.outcome) continue;
        if (time - m.created > m.rules.roundSeconds * 1000) {
          settle(m, a, "failed");
          continue;
        }
        const [cx, cy] = cell(a),
          foes = [];
        for (let dx = -1; dx <= 1; dx++)
          for (let dy = -1; dy <= 1; dy++)
            for (const b of grid.get([cx + dx, cy + dy].join(",")) ?? [])
              if (
                b.team !== a.team &&
                !b.outcome &&
                distance(a, b) <= pixels(m, m.rules.vision) &&
                (m.level !== "outpost-3d" || !blocked(a, b, m.rules.obstacles))
              )
                foes.push(b);
        const foe =
          foes.find((b) => b.id === a.combatTarget) ??
          foes.sort((b, c) => distance(a, b) - distance(a, c))[0];
        if (foe && time - a.shotAt >= m.rules.fireSeconds * 1000) {
          a.heading = Math.atan2(foe.y - a.y, foe.x - a.x) + Math.PI / 2;
          a.shotAt = time;
          a.firing = true;
          const event = {
            id: randomUUID(),
            kind: "shot",
            at: time,
            from: a.id,
            to: foe.id,
            x: a.x,
            y: a.y,
            tx: foe.x,
            ty: foe.y,
          };
          m.events.push(event);
          if (m.events.length > 80) m.events.shift();
          if (roll(m) < m.rules.hitChance) {
            event.hit = true;
            event.damage = m.rules.damage;
            foe.hp = Math.max(0, foe.hp - m.rules.damage);
            if (!foe.hp) {
              a.kills++;
              settle(m, foe, "failed");
              event.killed = true;
            }
          }
        } else a.firing = false;
        if (a.bot && time >= a.nextDecision && !a.path.length) {
          a.nextDecision = time + 5000 + roll(m) * 5000;
          const options = [
            ...m.boxes,
            ...m.exits.filter((p) => p.icon === "cgcld" && allowed(a, p)),
          ];
          const p = options[Math.floor(roll(m) * options.length)];
          if (p)
            try {
              target(m, a, p, p.type === "retreat" ? "exit" : "search");
            } catch {}
        }
        if (a.target?.kind === "follow") {
          const f = m.actors.find((f) => f.id === a.target.actor);
          if (
            f &&
            !f.outcome &&
            distance(a, f) <= pixels(m, m.rules.vision) &&
            time > (a.repath ?? 0)
          ) {
            const path = findPath(a, f, m.rules.obstacles);
            if (path) {
              a.path = path.slice(1);
              a.motion = createMotion(
                [{ x: a.x, y: a.y }, ...a.path],
                time,
                m.rules,
                Math.floor(roll(m) * 4294967295),
              );
            }
            a.repath = time + 2000;
          }
        }

        for (const e of m.exits.filter(
          (e) => e.icon === "sjcld" && !e.active,
        )) {
          if (
            distance(a, e) <= pixels(m, m.rules.vision) &&
            !a.seenAbsent.includes(e.id)
          )
            a.seenAbsent.push(e.id);
        }
        const t = a.target;
        if (
          t &&
          distance(a, t) <=
            pixels(
              m,
              t.kind === "search"
                ? m.rules.searchDistance
                : m.rules.exitDistance,
            )
        ) {
          if (t.kind === "search") {
            a.path = [];
            const box = m.boxes.find((b) => b.id === t.id);
            if (box) {
              freshItems(m, box);
              a.openBox = box.id;
              a.behavior = "搜索 " + box.name;
              if (a.bot) {
                const defs = definitionIndex();
                const combined = [...a.items, ...box.items];
                for (const item of [...box.items])
                  try {
                    createInventoryActions({
                      rules: inventory.transferRules(),
                      getGrid: (items, defs, area) =>
                        area === "main"
                          ? { columns: 6, rows: box.rows }
                          : inventoryGrid()(items, defs, area),
                      warehouses: {
                        main: {
                          label: box.name,
                          grid: { columns: 6, rows: box.rows },
                        },
                      },
                    }).quickUse(combined, defs, item.id);
                  } catch {}
                a.items = combined.filter((i) => i.at.area !== "main");
                box.items = combined.filter((i) => i.at.area === "main");
                box.revision++;
                a.openBox = null;
              }
            }
            a.target = null;
          } else if (t.kind === "switch") {
            a.path = [];
            a.behavior = "等待拉闸操作";
          } else if (t.kind === "exit") {
            a.path = [];
            const e = m.exits.find((e) => e.id === t.id);
            if (e && available(m, a, e) && e.icon !== "dtcld") {
              a.exiting ??= time;
              a.behavior = "撤离中";
              if (time - a.exiting >= m.rules.exitSeconds * 1000)
                settle(m, a, "success");
            } else
              a.behavior =
                e?.icon === "ffcld"
                  ? "付费撤离 · 等待局内任务系统"
                  : e?.icon === "dtcld"
                    ? "等待电梯倒计时结束"
                    : e?.["撤离条件"] === "丢弃背包"
                      ? "需要先丢弃背包"
                      : "等待撤离条件";
          } else if (t.kind === "move") {
            a.path = [];
            a.target = null;
            a.behavior = "警戒";
          }
        } else a.exiting = null;
      }
      if (m.elevatorUntil && time >= m.elevatorUntil) {
        const e = m.exits.find((e) => e.icon === "dtcld");
        for (const a of m.actors)
          if (!a.outcome && distance(a, e) <= pixels(m, m.rules.exitDistance))
            settle(m, a, "success");
        m.elevatorUntil = 0;
      }
      flush(m);
    }
  }
  function available(m, a, e) {
    if (e.icon === "dtwz" || e.icon === "ffcld") return false;
    if (e.icon === "dtcld") return m.elevatorUntil > now();
    if (e.icon === "sjcld") return e.active;
    if (e.icon === "tjcld") {
      if (e["撤离条件"] === "丢弃背包")
        return !a.items.some((i) => i.at.slot === "backpack");
      const defs = definitionIndex();
      return (
        a.items.reduce(
          (sum, i) =>
            sum + (defs.get(i.item)?.source?.weight ?? 0) * (i.quantity ?? 1),
          0,
        ) <= m.rules.weightLimit
      );
    }
    return true;
  }
  const allowed = (a, e) =>
    e.allSides ||
    !["cgcld"].includes(e.icon) ||
    (a.side === "west" ? e.source.x > 350000 : e.source.x < 350000);
  function view(v) {
    const { m, a } = locate(v);
    if (!m) {
      const q = queue.get(v);
      if (q) {
        q.heartbeat = now();
        attemptQueue();
        if (locate(v).m) return view(v);
        return {
          phase: "queue",
          waiting: [...queue.values()].filter(
            (q) => now() - q.heartbeat < 15000,
          ).length,
          since: q.since,
        };
      }
      return { phase: "lobby" };
    }
    const visible = m.actors
      .filter(
        (b) =>
          !b.outcome &&
          (b.team === a.team ||
            (distance(a, b) <= pixels(m, m.rules.vision) &&
              (m.level !== "outpost-3d" || !blocked(a, b, m.rules.obstacles)))),
      )
      .map((b) => ({
        id: b.id,
        team: b.team,
        number: b.number,
        name: b.team === a.team ? b.name : "敌人",
        x: b.x,
        y: b.y,
        hp: b.hp,
        color: b.color,
        heading: b.heading,
        firing: b.firing,
        motion: b.team === a.team ? b.motion : visibleMotion(b.motion, now()),
        behavior: b.team === a.team ? b.behavior : undefined,
      }));
    return {
      phase: a.outcome ? "result" : "active",
      id: m.id,
      level: m.level ?? "inlet",
      serverNow: now(),
      remaining: Math.max(0, m.rules.roundSeconds - (now() - m.created) / 1000),
      rules: m.rules,
      me: {
        ...visible.find((b) => b.id === a.id),
        id: a.id,
        x: a.x,
        y: a.y,
        hp: a.hp,
        team: a.team,
        behavior: a.behavior,
      },
      actors: visible,
      events: m.events
        .filter(
          (e) =>
            now() - e.at < 3000 &&
            (e.from === a.id ||
              (distance(a, { x: e.x, y: e.y }) <= pixels(m, m.rules.vision) &&
                distance(a, { x: e.tx, y: e.ty }) <=
                  pixels(m, m.rules.vision) &&
                (m.level !== "outpost-3d" ||
                  (!blocked(a, { x: e.x, y: e.y }, m.rules.obstacles) &&
                    !blocked(a, { x: e.tx, y: e.ty }, m.rules.obstacles))))),
        )
        .map((e) => ({ ...e })),
      squad: m.actors
        .filter((b) => b.team === a.team)
        .map((b) => ({
          id: b.id,
          name: b.name,
          number: b.number,
          color: b.color,
          hp: b.hp,
          outcome: b.outcome,
        })),
      exits: m.exits
        .filter((e) => allowed(a, e) && !a.seenAbsent.includes(e.id))
        .map(({ active, ...e }) => ({
          ...e,
          available:
            e.icon === "sjcld" && !a.seenAbsent.includes(e.id)
              ? true
              : available(m, a, { ...e, active }),
          known:
            e.icon !== "sjcld" || distance(a, e) <= pixels(m, m.rules.vision),
        })),
      boxes: m.boxes
        .filter((b) => b.safe || distance(a, b) <= pixels(m, m.rules.vision))
        .map((b) => ({
          id: b.id,
          name: b.name,
          icon: b.icon,
          x: b.x,
          y: b.y,
          safe: b.safe,
          region: b.region,
        })),
      path: a.path,
      elevatorUntil: m.elevatorUntil,
      exiting: a.exiting,
      openBox: a.openBox,
      dropReady:
        m.exits.some(
          (e) =>
            e["撤离条件"] === "丢弃背包" &&
            distance(a, e) <= pixels(m, m.rules.exitDistance),
        ) && a.items.some((i) => i.at.slot === "backpack"),
      switchReady: m.exits.some(
        (e) =>
          e.icon === "dtwz" &&
          distance(a, e) <= pixels(m, m.rules.exitDistance),
      ),
      result: a.outcome
        ? {
            outcome: a.outcome,
            kills: a.kills,
            items: a.items.length,
            duration: Math.floor((a.finished - m.created) / 1000),
          }
        : null,
    };
  }
  return {
    tick,
    view,
    settings: () => rules,
    saveSettings(input) {
      validateConfig(input);
      for (const p of map.points.filter(
        (p) => p.icon === "csd" || p.icon === "bxx" || p.type === "retreat",
      ))
        if (blocked(p, p, input.obstacles))
          throw Error("障碍覆盖了出生点、保险箱或撤离点：" + p.id);
      if (
        input.vision <= 0 ||
        input.walk <= 0 ||
        input.run <= 0 ||
        input.roundSeconds <= 0 ||
        input.fireSeconds <= 0
      )
        throw Error("速度、感知范围、开火间隔和对局时间必须大于零");
      for (const [k, v] of Object.entries(defaultRaidRules)) {
        if (["obstacles", "version", "meters"].includes(k)) continue;
        if (
          !Number.isFinite(input[k]) ||
          input[k] < 0 ||
          input[k] >
            (["walk", "run"].includes(k)
              ? 30
              : k.includes("Chance") || k === "probabilityExit"
                ? 1
                : 10000)
        )
          throw Error("规则参数无效：" + k);
      }
      rules = structuredClone(input);
      db.prepare(
        "INSERT INTO raid_settings VALUES (1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
      ).run(JSON.stringify(rules));
      return rules;
    },
    start(v, name, squad, mapId) {
      if (!["inlet", "outpost-3d"].includes(mapId))
        throw Error("当前地图尚未开放");
      if (locate(v).m || queue.has(v)) return view(v);
      if (mapId === "outpost-3d") {
        create([{ visitor: v, name }], false, true);
        return view(v);
      }
      if (squad) {
        queue.set(v, { name, since: now(), heartbeat: now() });
        saveQueue();
        attemptQueue();
      } else admit([{ visitor: v, name }], false);
      return view(v);
    },
    command(v, c) {
      const { m, a } = locate(v),
        result = () => (c.thin ? { ok: true } : view(v));
      if (a?.motion && !a.outcome) {
        const pose = sampleMotion(a.motion, now());
        a.x = pose.x;
        a.y = pose.y;
        a.path = pose.remaining;
        a.heading = pose.heading;
      }
      if (c.kind === "cancelQueue") {
        queue.delete(v);
        saveQueue();
        return result();
      }
      if (!m) throw Error("没有进行中的行动");
      if (c.kind === "dismiss") {
        if (a.outcome && !a.saved) flush(m);
        if (!a.outcome) throw Error("行动尚未结束");
        a.dismissed = true;
        if (m.actors.filter((a) => a.visitor).every((a) => a.dismissed)) {
          m.archived = true;
          persist(m);
          matches.delete(m.id);
        } else persist(m);
        return result();
      }
      if (a.outcome) throw Error("行动已结束");
      if (c.kind === "abandon") {
        settle(m, a, "failed");
        flush(m);
        return result();
      }
      if (c.kind === "fire") {
        const enemy = m.actors.find(
          (b) => b.id === c.id && b.team !== a.team && !b.outcome,
        );
        if (
          !enemy ||
          distance(a, enemy) > pixels(m, m.rules.vision) ||
          (m.level === "outpost-3d" && blocked(a, enemy, m.rules.obstacles))
        )
          throw Error("目标已离开视野");
        if (now() - (a.lastFireIntent ?? 0) < m.rules.fireSeconds * 750)
          return { ok: false };
        a.lastFireIntent = now();
        a.combatTarget = enemy.id;
        return { ok: true };
      }
      if (c.kind === "dropBackpack") {
        const lost = a.items.filter(
          (i) => i.at.slot === "backpack" || i.at.area === "backpack",
        );
        if (!lost.length) throw Error("当前没有背包");
        const box = {
            id: "drop-" + randomUUID(),
            name: "遗落背包",
            icon: "dsb",
            x: a.x,
            y: a.y,
            items: [],
            rows: 6,
            revision: 0,
          },
          defs = definitionIndex();
        for (const item of lost) {
          let at;
          while (
            !(at = firstFree(box.items, defs, item, "main", false, () => ({
              columns: 6,
              rows: box.rows,
            })))
          )
            box.rows++;
          box.items.push({ ...item, at });
        }
        m.boxes.push(box);
        a.items = a.items.filter((i) => !lost.some((b) => b.id === i.id));
        a.revision++;
        a.openBox = null;
        a.behavior = "已丢弃背包";
      } else if (c.kind === "stop") {
        a.path = [];
        a.motion = null;
        a.target = null;
        a.openBox = null;
        a.exiting = null;
        a.behavior = "原地警戒";
      } else if (c.kind === "switch") {
        if (
          !m.exits.some(
            (e) =>
              e.icon === "dtwz" &&
              distance(a, e) <= pixels(m, m.rules.exitDistance),
          )
        )
          throw Error("请先到达拉闸点10米内");
        m.elevatorUntil = now() + m.rules.elevatorSeconds * 1000;
        a.behavior = "电梯已开启";
      } else if (c.kind === "move") {
        if (
          !Number.isFinite(c.x) ||
          !Number.isFinite(c.y) ||
          c.x < 0 ||
          c.x > 4096 ||
          c.y < 0 ||
          c.y > 4096
        )
          throw Error("无效目标");
        target(m, a, c);
      } else if (c.kind === "point") {
        const p = [...m.boxes, ...m.exits].find((p) => p.id === c.id);
        if (!p) throw Error("点位不存在");
        if (
          m.boxes.includes(p) &&
          !p.safe &&
          distance(a, p) > pixels(m, m.rules.vision)
        )
          throw Error("点位尚未发现");
        if (
          m.exits.includes(p) &&
          (!allowed(a, p) || a.seenAbsent.includes(p.id))
        )
          throw Error("该撤离点不属于当前路线");
        target(
          m,
          a,
          p,
          p.icon === "dtwz"
            ? "switch"
            : p.type === "retreat"
              ? "exit"
              : "search",
        );
      } else if (c.kind === "follow") {
        const p = m.actors.find(
          (b) =>
            b.id === c.id &&
            b.id !== a.id &&
            !b.outcome &&
            distance(a, b) <= pixels(m, m.rules.vision) &&
            (m.level !== "outpost-3d" || !blocked(a, b, m.rules.obstacles)),
        );
        if (!p) throw Error("目标已离开视野");
        target(m, a, { ...p, actor: p.id }, "follow");
      } else if (c.kind !== "closeBox") throw Error("不支持的指令");
      if (c.kind === "closeBox") a.openBox = null;
      persist(m);
      return result();
    },
    bag(v, action) {
      const { m, a } = locate(v);
      if (a?.motion && !a.outcome) {
        const pose = sampleMotion(a.motion, now());
        a.x = pose.x;
        a.y = pose.y;
        a.path = pose.remaining;
      }
      if (!m || a.outcome) throw Error("行动已结束");
      const box = m.boxes.find((b) => b.id === a.openBox);
      if (box && distance(a, box) > pixels(m, 2)) throw Error("已离开搜索范围");
      const rows = box?.rows ?? 6,
        grid = { columns: 6, rows },
        items = structuredClone([...a.items, ...(box?.items ?? [])]),
        revision = [a.revision, box?.id ?? "none", box?.revision ?? 0].join(
          ":",
        );
      const label = box?.name ?? "未搜索容器";
      if (action) {
        if (action.revision !== revision)
          throw Object.assign(Error("容器已变化，已刷新最新物品"), {
            status: 409,
          });
        if (
          !box &&
          items.some((i) => i.id === action.id && i.at.area === "main")
        )
          throw Error("没有打开的容器");
        const defs = definitionIndex();
        const getGrid = (items, defs, area) =>
          area === "main" ? grid : inventoryGrid()(items, defs, area);
        const rules = inventory.transferRules(),
          warehouses = { main: { label, grid } };
        if (action.kind === "move")
          relocate(items, defs, action, rules.secureAllowed, {
            getGrid,
            warehouses,
          });
        else if (["transfer", "equip", "quickUse"].includes(action.kind))
          createInventoryActions({ getGrid, warehouses, rules })[action.kind](
            items,
            defs,
            action.id,
          );
        else throw Error("局内不支持此操作");
        if (!box && items.some((i) => i.at.area === "main"))
          throw Error("请先搜索一个容器");
        const owned = new Set(a.items.map((i) => i.id));
        a.items = items
          .filter((i) => i.at.area !== "main")
          .map((i) => (owned.has(i.id) ? i : { ...i, bound: false }));
        a.revision++;
        if (box) {
          box.items = items.filter((i) => i.at.area === "main");
          box.revision++;
        }
        persist(m);
      }
      return inventory.raidPayload(
        v,
        [...a.items, ...(box?.items ?? [])],
        grid,
        label,
        [a.revision, box?.id ?? "none", box?.revision ?? 0].join(":"),
      );
    },
  };
}

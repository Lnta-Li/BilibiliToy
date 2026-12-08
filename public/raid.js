import { chooseVisibleTarget } from "./raid-motion.js";
import { createRaidScene, actorPoses } from "./raid-scene.js";
import {
  createOutpostScene,
  zoomRaidCamera,
  outpostCameraRig,
} from "./raid-scene-3d.js";
import { connectRaidStream } from "./raid-transport.js";
import { preloadImageGroup, gameImage } from "./game-assets.js";
import { setRaidInventory } from "./inventory.js";
import { showToast } from "./toast.js";
const assetFetch = globalThis.fetch.bind(globalThis);
const $ = (id) => document.getElementById(id);
let starting = false,
  scene,
  liveStream,
  serverClock = { at: 0, local: 0 },
  lastHud = 0,
  nextPerception = 0,
  selectedEnemyId = null,
  firePending = false,
  poses = new Map();
let root,
  state,
  map,
  canvas,
  ctx,
  width = 1600,
  height = 900,
  zoom = 1,
  offset = { x: 0, y: 0 },
  loaded = false,
  loading = false,
  polling = false,
  images = new Map(),
  lastTouch = 0,
  followAt = 0,
  pointers = new Map(),
  gesture,
  down,
  hover,
  bagBox,
  bagOpen = false,
  bagParent,
  initialView = true,
  lastFrame = 0;
const path = "media/levels/inlet/";
let renderLevel = "inlet";
let startGeneration = 0;
let overviewMode = false;
async function api(action, route = "/api/raid") {
  const r = await fetch(
    route,
    action
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(action),
        }
      : {},
  );
  const result = await r.json();
  if (!r.ok) throw Error(result.error ?? "网络连接失败");
  return result;
}
function mount() {
  if (root) return;
  root = document.createElement("section");
  root.className = "raid";
  root.hidden = true;
  root.innerHTML = `<div id="raid-map" role="img" aria-label="对局地图，点击区域下达移动指令"></div><header class="raid-head"><div><span class="raid-kicker">烽火地带 / 沙盘行动</span><h1>零号大坝 <small>常规</small></h1></div><div class="raid-time"><span>行动剩余</span><strong id="raid-time">30:00</strong></div><button id="raid-bag">随身背包 <kbd>B</kbd></button><button id="raid-leave">放弃行动</button></header><aside class="raid-team" id="raid-team"></aside><div class="raid-context" id="raid-context" hidden></div><footer class="raid-foot"><div><span class="raid-kicker">当前指令</span><strong id="raid-behavior">观察周边</strong><span id="raid-hint">点击区域移动 · 点击图标搜索或撤离 · 滚轮缩放</span></div><button id="raid-stop">原地警戒</button><button id="raid-center">锁定自身</button><button id="raid-fit">完整地图</button></footer><div class="raid-scale" id="raid-scale"></div><div class="raid-count" id="raid-count" hidden></div><div class="raid-loading" id="raid-loading"><span class="raid-kicker">行动部署</span><h2>正在准备零号大坝</h2><p id="raid-load-status">读取关卡资源</p><progress id="raid-progress" max="1" value="0"></progress><button id="raid-retry" hidden>重试加载</button></div><div class="raid-cover" id="raid-queue" hidden><span class="raid-kicker">三人行动</span><h2>正在寻找队友</h2><p id="raid-queue-status"></p><p>三名真实在线玩家组成队伍后出发</p><button id="raid-cancel">取消匹配</button></div><div class="raid-cover" id="raid-result" hidden><span class="raid-kicker">行动报告</span><h2 id="raid-result-title"></h2><div id="raid-result-stats"></div><button id="raid-return" class="primary">返回大厅</button></div><div id="raid-bag-host" class="raid-bag-host" hidden><header><strong>随身装备 / 搜索容器</strong><button id="raid-bag-close">返回地图</button></header></div><dialog id="raid-abandon"><h2>放弃本次行动？</h2><p>除安全箱外，所有随身装备和物资都会遗失。</p><button id="raid-abandon-no">继续行动</button><button id="raid-abandon-yes">确认放弃</button></dialog>`;
  document.querySelector(".shell").append(root);
  canvas = $("raid-map");
  const sound = document.createElement("button");
  sound.id = "raid-sound";
  sound.textContent = "音效：开";
  sound.hidden = true;
  sound.onclick = () => {
    sound.textContent = "音效：" + (scene?.toggleSound() ? "开" : "关");
  };
  root.querySelector(".raid-head").insertBefore(sound, $("raid-bag"));
  const mission = document.createElement("aside");
  mission.className = "raid-mission";
  mission.innerHTML =
    "<span>FIELD NOTES / 前哨行动</span><strong>穿过营地，带回物资</strong><p>点击保险箱与补给箱搜索<br>进入视野的敌人会自动交火<br>抵达河岸接应点，坚守 10 秒</p><small>滚轮缩放 · 拖拽观察 · B 背包</small>";
  root.append(mission);
  const loadBack = document.createElement("button");
  loadBack.id = "raid-load-back";
  loadBack.textContent = "返回大厅";
  loadBack.onclick = () => {
    if (state?.phase === "active") $("raid-abandon").showModal();
    else {
      startGeneration++;
      root.hidden = true;
      scene?.pause();
    }
  };
  $("raid-loading").append(loadBack);
  $("raid-stop").onclick = () => command({ kind: "stop" });
  $("raid-center").onclick = () => {
    overviewMode = false;
    initialView = false;
    lastTouch = 0;
    followAt = 0;
  };
  $("raid-fit").onclick = () => {
    fit();
    if (renderLevel === "outpost-3d") initialView = true;
    lastTouch = performance.now();
    followAt = lastTouch + 3000;
  };
  $("raid-bag").onclick = () => openBag();
  $("raid-bag-close").onclick = closeBag;
  $("raid-leave").onclick = () => $("raid-abandon").showModal();
  $("raid-abandon-no").onclick = () => $("raid-abandon").close();
  $("raid-abandon-yes").onclick = () => {
    $("raid-abandon").close();
    command({ kind: "abandon" });
  };
  $("raid-cancel").onclick = () => command({ kind: "cancelQueue" });
  $("raid-return").onclick = () => command({ kind: "dismiss" });
  $("raid-retry").onclick = load;
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      scale(Math.exp(-e.deltaY * 0.001), position(e));
      if (performance.now() < followAt) interact();
    },
    { passive: false },
  );
  canvas.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button")) return;
    canvas.setPointerCapture(e.pointerId);
    const p = position(e);
    pointers.set(e.pointerId, p);
    down = { p, moved: false, multi: pointers.size > 1 };
    if (pointers.size === 2) {
      interact();
      const a = [...pointers.values()];
      gesture = { distance: dist(...a), mid: mid(...a) };
    }
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = position(e),
      old = pointers.get(e.pointerId);
    hover = world(p);
    if (!old) return;
    pointers.set(e.pointerId, p);
    if (dist(p, down.p) > 5) down.moved = true;
    if (down.moved || pointers.size === 2) interact();
    if (pointers.size === 2) {
      down.multi = true;
      const a = [...pointers.values()],
        d = dist(...a),
        m = mid(...a);
      if (gesture) {
        scale(d / gesture.distance, gesture.mid);
        offset.x += m.x - gesture.mid.x;
        offset.y += m.y - gesture.mid.y;
      }
      gesture = { distance: d, mid: m };
    } else if (down.moved) {
      if (renderLevel === "outpost-3d") {
        const a = world(old),
          b = world(p);
        if (a && b) {
          offset.x += (b.x - a.x) * zoom;
          offset.y += (b.y - a.y) * zoom;
        }
      } else {
        offset.x += p.x - old.x;
        offset.y += p.y - old.y;
      }
    }
  });
  const release = (e, cancel) => {
    if (!pointers.has(e.pointerId)) return;
    if (down?.moved || down?.multi) interact();
    pointers.delete(e.pointerId);
    gesture = null;
    if (
      !cancel &&
      down &&
      !down.moved &&
      !down.multi &&
      state?.phase === "active"
    ) {
      const screen = position(e),
        p = world(screen);
      if (!p) return;
      const target = scene?.pick
        ? scene.pick(screen, state)
        : [
            ...(state.actors ?? [])
              .filter((a) => a.team !== state.me.team)
              .map((a) => ({ ...a, ...poses.get(a.id) })),
            ...(state.exits ?? []),
            ...(state.boxes ?? []),
          ]
            .reverse()
            .find((a) => dist(a, p) * zoom < 22);
      if (target)
        command({
          kind: target.team !== undefined ? "follow" : "point",
          id: target.id,
        });
      else command({ kind: "move", x: p.x, y: p.y });
    }
  };
  canvas.addEventListener("pointerup", (e) => release(e, false));
  canvas.addEventListener("pointercancel", (e) => release(e, true));
  new ResizeObserver(() => {
    const cx = (width / 2 - offset.x) / zoom,
      cy = (height / 2 - offset.y) / zoom,
      oldWidth = width;
    width = root.clientWidth;
    height = root.clientHeight;
    scene?.resize(width, height);
    if (renderLevel === "outpost-3d" && loaded && width > 0 && oldWidth > 0) {
      zoom *= width / oldWidth;
      offset = { x: width / 2 - cx * zoom, y: height / 2 - cy * zoom };
    } else fit();
  }).observe(root);
  document.addEventListener("keydown", (e) => {
    if (root.hidden || e.target.closest("input,textarea,dialog")) return;
    if (e.key.toLowerCase() === "b") {
      e.preventDefault();
      bagOpen ? closeBag() : openBag();
    }
    if (e.key === "Escape" && bagOpen) closeBag();
  });
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y),
  mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
function position(e) {
  const r = canvas.getBoundingClientRect();
  return {
    x: ((e.clientX - r.left) * width) / r.width,
    y: ((e.clientY - r.top) * height) / r.height,
  };
}
function world(p) {
  if (renderLevel === "outpost-3d" && scene)
    return scene.world(p, {
      width,
      height,
      zoom,
      offset,
      overview: overviewMode,
    });
  return { x: (p.x - offset.x) / zoom, y: (p.y - offset.y) / zoom };
}
function scale(f, p) {
  const next = zoomRaidCamera(
    { width, height, zoom, offset, overview: overviewMode },
    f,
    p,
    {
      locked: performance.now() >= followAt,
      actor: poses.get(state?.me?.id) ?? state?.me,
      groundAt: (point, view) =>
        renderLevel === "outpost-3d" && scene
          ? scene.world(point, view)
          : {
              x: (point.x - view.offset.x) / view.zoom,
              y: (point.y - view.offset.y) / view.zoom,
            },
      maxZoom: renderLevel === "outpost-3d" ? 8 : 4,
      minZoom:
        renderLevel === "outpost-3d" && !overviewMode
          ? ((width / 950) * Math.tan(outpostCameraRig.fov / 2)) /
            Math.tan((82 * Math.PI) / 360)
          : 0.12,
    },
  );
  zoom = next.zoom;
  offset = next.offset;
  initialView = false;
}
function fit() {
  overviewMode = renderLevel === "outpost-3d";
  zoom = Math.min(width, height) / 4096;
  offset = { x: (width - 4096 * zoom) / 2, y: (height - 4096 * zoom) / 2 };
}
function interact() {
  lastTouch = performance.now();
  followAt = lastTouch + 3000;
}
async function load() {
  if (loading) return;
  loading = true;
  $("raid-loading").hidden = false;
  $("raid-load-back").textContent =
    state?.phase === "active" ? "放弃行动" : "返回大厅";
  root.querySelector(".raid-loading h2").textContent =
    renderLevel === "outpost-3d" ? "正在准备河岸前哨" : "正在准备零号大坝";
  $("raid-retry").hidden = true;
  try {
    if (renderLevel === "outpost-3d") {
      $("raid-load-status").textContent = "搭建前哨、角色与光影";
      $("raid-progress").value = 0.35;
      scene ??= await createOutpostScene(canvas, frame, (id) =>
        command({ kind: "point", id }),
      );
      scene.resize(width, height);
      loaded = true;
      $("raid-progress").value = 1;
      $("raid-loading").hidden = true;
      fit();
      initialView = true;
      followAt = performance.now() + 1800;
      scene.resume();
      return;
    }
    map ??= await (
      await assetFetch(new URL("dam-map.json", import.meta.url))
    ).json();
    await preloadImageGroup("level:inlet", (n, total) => {
      $("raid-progress").value = n / total;
      $("raid-load-status").textContent =
        `载入地图资源 ${Math.round((n / total) * 100)}%`;
    });
    const files = [
      ...Array.from(
        { length: 256 },
        (_, i) => `tiles/4_${Math.floor(i / 16)}_${i % 16}.jpg`,
      ),
      ...[...new Set(map.points.map((p) => p.icon))]
        .filter((i) => !map.unavailableIcons.includes(i))
        .map((i) => "icons/" + i + ".png"),
      "actor.png",
      "enemy.png",
      "safe.png",
    ];
    await Promise.all(
      files.map(async (p) => {
        if (images.has(p)) return;
        const im = new Image();
        im.src = await gameImage(path + p);
        await im.decode();
        images.set(p, im);
      }),
    );
    scene ??= await createRaidScene(canvas, images, frame);
    scene.resize(width, height);
    loaded = true;
    $("raid-loading").hidden = true;
    fit();
    initialView = true;
    followAt = performance.now() + 3000;
    scene.resume();
  } catch (e) {
    $("raid-load-status").textContent = e.message;
    $("raid-retry").hidden = false;
  } finally {
    loading = false;
  }
}
function setState(next) {
  const oldId = state?.id;
  if (next.level && next.level !== renderLevel) selectRenderer(next.level);
  state = next;
  root.dataset.level = renderLevel;
  canvas.setAttribute(
    "role",
    renderLevel === "outpost-3d" ? "application" : "img",
  );
  $("raid-sound").hidden = renderLevel !== "outpost-3d";
  root.querySelector("h1").innerHTML =
    renderLevel === "outpost-3d"
      ? "河岸前哨 <small>三维试炼</small>"
      : "零号大坝 <small>常规</small>";
  root.querySelector(".raid-kicker").textContent =
    renderLevel === "outpost-3d"
      ? "RIVERSIDE / 行动代号 01"
      : "烽火地带 / 沙盘行动";
  if (next.serverNow)
    serverClock = { at: next.serverNow, local: performance.now() };
  if (next.phase === "lobby" || next.phase === "result") {
    liveStream?.close();
    liveStream = null;
    scene?.pause();
  } else {
    if (next.phase === "active") scene?.resume();
    else scene?.pause();
    ensureStream();
  }
  if (next.id && next.id !== oldId) {
    fit();
    initialView = true;
    lastTouch = 0;
    followAt = performance.now() + 3000;
  }
  for (const child of root.parentElement.children)
    if (child !== root) child.inert = next.phase !== "lobby";
  if (next.phase === "lobby") {
    root.hidden = true;
    initialView = true;
    closeBag();
    window.dispatchEvent(new Event("outpost:raid-ended"));
    return;
  }
  root.hidden = false;
  $("raid-queue").hidden = next.phase !== "queue";
  $("raid-result").hidden = next.phase !== "result";
  if (next.phase === "queue") {
    $("raid-loading").hidden = true;
    $("raid-queue-status").textContent =
      `已找到 ${next.waiting} 名玩家 / 每队3人`;
    return;
  }
  if (next.phase === "result") {
    $("raid-loading").hidden = true;
    closeBag();
    $("raid-result-title").textContent =
      next.result.outcome === "success" ? "撤离成功" : "撤离失败";
    $("raid-result").dataset.outcome = next.result.outcome;
    $("raid-result-stats").textContent =
      `行动 ${format(next.result.duration)}　·　击败 ${next.result.kills} 人　·　带回 ${next.result.items} 件物品`;
    return;
  }
  if (!loaded && !loading) void load();
  $("raid-time").textContent = format(
    next.roundEndsAt
      ? (next.roundEndsAt - next.serverNow) / 1000
      : next.remaining,
  );
  $("raid-behavior").textContent = next.me.behavior ?? "观察周边";
  $("raid-team").replaceChildren(
    ...(next.squad ?? next.actors.filter((a) => a.team === next.me.team)).map(
      (a) => {
        const el = document.createElement("div");
        el.className = "raid-member";
        el.innerHTML = '<b></b><span></span><progress max="100"></progress>';
        el.querySelector("b").textContent = a.number;
        el.querySelector("b").style.background = a.color;
        el.querySelector("span").textContent =
          a.name +
          (a.outcome === "failed"
            ? " · 已阵亡"
            : a.outcome === "success"
              ? " · 已撤离"
              : a.id === next.me.id
                ? " · 自身"
                : "");
        el.querySelector("progress").value = a.hp;
        return el;
      },
    ),
  );
  const context = $("raid-context");
  context.replaceChildren();
  context.hidden = !next.switchReady && !next.dropReady;
  if (next.switchReady) {
    context.replaceChildren();
    const b = document.createElement("button");
    b.textContent = next.elevatorUntil
      ? "重新拉闸 · 180秒"
      : "拉闸 · 开启工业电梯";
    b.onclick = () => command({ kind: "switch" });
    context.append(b);
  }
  if (next.dropReady) {
    const b = document.createElement("button");
    b.textContent = "丢弃背包及包内物资 · 满足撤离条件";
    b.onclick = () => command({ kind: "dropBackpack" });
    context.append(b);
  }
  const count = $("raid-count");
  count.hidden = !next.exiting && !next.elevatorUntil;
  if (next.exiting)
    count.textContent = `正在撤离 · ${Math.max(0, Math.ceil(next.rules.exitSeconds - (next.serverNow - next.exiting) / 1000))} 秒`;
  else if (next.elevatorUntil)
    count.textContent = `工业电梯 ${format((next.elevatorUntil - next.serverNow) / 1000)} · 结束时须在电梯10米内`;
  if (!next.openBox && !bagOpen) bagBox = null;
  if (next.openBox && next.openBox !== bagBox) {
    bagBox = next.openBox;
    void openBag();
  }
  if (bagOpen && !next.openBox && bagBox) closeBag();
}
function format(s) {
  return (
    Math.floor(Math.max(0, s) / 60)
      .toString()
      .padStart(2, "0") +
    ":" +
    Math.floor(Math.max(0, s) % 60)
      .toString()
      .padStart(2, "0")
  );
}
function ensureStream() {
  if (liveStream) return;
  liveStream = connectRaidStream(
    (path, options) => fetch(path, options),
    (next) => {
      setState(next);
    },
    (status) => {
      $("raid-hint").textContent =
        status === "connected"
          ? "点击区域移动 · 点击图标搜索或撤离 · 滚轮缩放"
          : "状态连接恢复中，暂缓新指令";
      root.dataset.connection = status;
      if (status !== "connected") selectedEnemyId = null;
    },
  );
}
async function command(c) {
  if (
    state?.phase === "active" &&
    root.dataset.connection !== "connected" &&
    !["abandon", "closeBox"].includes(c.kind)
  ) {
    showToast("正在重新同步，请稍候", { error: true });
    return;
  }
  try {
    if (c.kind === "dismiss") setState(await api(c));
    else await api({ ...c, thin: true });
  } catch (e) {
    showToast(e.message, { error: true });
  }
}
async function openBag() {
  if (state?.phase !== "active") return;
  bagOpen = true;
  const inv = $("inventory-screen");
  inv.inert = false;
  bagParent ??= inv.parentNode;
  $("raid-bag-host").append(inv);
  $("raid-bag-host").hidden = false;
  inv.hidden = false;
  await setRaidInventory(true);
}
function closeBag() {
  if (!bagOpen) return;
  bagOpen = false;
  bagBox = state?.openBox;
  const inv = $("inventory-screen");
  inv.hidden = true;
  inv.inert = !root.hidden;
  bagParent?.append(inv);
  $("raid-bag-host").hidden = true;
  void setRaidInventory(false);
  if (state?.phase === "active") void command({ kind: "closeBox" });
}
function frame(time, delta, renderer) {
  if (
    !root ||
    root.hidden ||
    !loaded ||
    state?.phase !== "active" ||
    !state.me
  ) {
    renderer.pause();
    return;
  }
  const now = performance.now(),
    serverTime =
      serverClock.at +
      Math.min(
        now - serverClock.local,
        root.dataset.connection === "connected" ? Infinity : 1000,
      );
  root.dataset.cameraMode = now >= followAt ? "locked" : "free";
  $("raid-center").setAttribute("aria-pressed", String(now >= followAt));
  poses = actorPoses(state, serverTime);
  const me = poses.get(state.me.id) ?? state.me;
  if (now > followAt) {
    overviewMode = false;
    const centerX = (width / 2 - offset.x) / zoom,
      centerY = (height / 2 - offset.y) / zoom;
    const desired = initialView
      ? renderLevel === "outpost-3d"
        ? width / 950
        : Math.max(0.65, Math.min(width, height) / 1050)
      : zoom;
    zoom += (desired - zoom) * Math.min(1, delta / 250);
    const blend = Math.min(1, delta / 200);
    offset.x = width / 2 - (centerX + (me.x - centerX) * blend) * zoom;
    offset.y = height / 2 - (centerY + (me.y - centerY) * blend) * zoom;
    if (Math.abs(zoom - desired) < 0.005) initialView = false;
  }
  const sceneState = { ...state, path: me.remaining ?? state.path ?? [] };
  renderer.draw(
    sceneState,
    poses,
    { zoom, width, height, offset, overview: overviewMode },
    hover,
    serverTime,
  );
  if (now - lastHud > 200) {
    lastHud = now;
    $("raid-time").textContent = format(
      state.roundEndsAt
        ? (state.roundEndsAt - serverTime) / 1000
        : state.remaining - (serverTime - state.serverNow) / 1000,
    );
    $("raid-scale").style.width =
      ((renderLevel === "outpost-3d" ? 10 : 100) / state.rules.meters) *
        4096 *
        zoom +
      "px";
    $("raid-scale").textContent =
      renderLevel === "outpost-3d" ? "10 米" : "100 米";
    if (me.paused && state.me.motion)
      $("raid-behavior").textContent = "停步观察";
    else $("raid-behavior").textContent = state.me.behavior ?? "警戒";
    if (state.exiting)
      $("raid-count").textContent =
        "正在撤离 · " +
        Math.max(
          0,
          Math.ceil(
            state.rules.exitSeconds - (serverTime - state.exiting) / 1000,
          ),
        ) +
        " 秒";
    else if (state.elevatorUntil)
      $("raid-count").textContent =
        "工业电梯 " +
        format((state.elevatorUntil - serverTime) / 1000) +
        " · 结束时须在电梯10米内";
  }
  if (
    now >= nextPerception &&
    !firePending &&
    root.dataset.connection === "connected"
  ) {
    nextPerception = now + 120;
    const enemy = chooseVisibleTarget(
      state.actors,
      poses,
      me,
      state.me.team,
      (state.rules.vision / state.rules.meters) * 4096,
      selectedEnemyId,
    );
    if (!enemy) {
      selectedEnemyId = null;
      return;
    }
    if (enemy.id !== selectedEnemyId) {
      selectedEnemyId = enemy.id;
      firePending = true;
      api({ kind: "fire", id: enemy.id })
        .then((result) => {
          if (!result.ok) selectedEnemyId = null;
        })
        .catch(() => {
          selectedEnemyId = null;
        })
        .finally(() => (firePending = false));
    }
  }
}
function selectRenderer(level) {
  if (renderLevel === level) return;
  scene?.destroy();
  scene = null;
  loaded = false;
  renderLevel = level;
  poses.clear();
  hover = null;
}
export async function startRaid(level = "inlet") {
  if (starting) return;
  starting = true;
  const generation = ++startGeneration;
  mount();
  selectRenderer(level);
  root.dataset.level = level;
  root.hidden = false;
  try {
    if (!loaded) await load();
    if (generation !== startGeneration) {
      scene?.pause();
      return;
    }
    if (!loaded) {
      $("raid-retry").onclick = () => startRaid(level);
      return;
    }
    setState(await api({ kind: "start", level }));
  } catch (e) {
    root.hidden = true;
    showToast(e.message, { error: true });
  } finally {
    starting = false;
  }
}
export async function resumeRaid() {
  mount();
  try {
    setState(await api());
  } catch (e) {
    showToast(e.message, { error: true });
  }
}

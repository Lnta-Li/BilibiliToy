import { sampleMotion } from "./raid-motion.js";
let engine;
export async function loadPhaser() {
  if (globalThis.Phaser) return globalThis.Phaser;
  if (!engine)
    engine = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = new URL(
        "vendor/phaser/phaser-3.90.0.min.js",
        import.meta.url,
      ).href;
      script.onload = () => resolve(globalThis.Phaser);
      script.onerror = () => {
        engine = null;
        script.remove();
        reject(Error("Phaser引擎载入失败，请重试"));
      };
      document.head.append(script);
    });
  return engine;
}
export async function createRaidScene(parent, images, frame) {
  const Phaser = await loadPhaser();
  let scene;
  const actors = new Map(),
    markers = new Map(),
    seenShots = new Set();
  let graphics, tooltip;
  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent,
    width: Math.max(1, parent.clientWidth),
    height: Math.max(1, parent.clientHeight),
    backgroundColor: "#07110e",
    banner: false,
    audio: { noAudio: true },
    render: { antialias: true, pixelArt: false },
    scene: {
      create() {
        scene = this;
        parent.dataset.renderer =
          this.sys.game.renderer.type === Phaser.WEBGL ? "WebGL" : "Canvas";
        parent.dataset.engine = "Phaser " + Phaser.VERSION;
        for (const [key, image] of images) this.textures.addImage(key, image);
        for (let x = 0; x < 16; x++)
          for (let y = 0; y < 16; y++)
            this.add
              .image(x * 256, y * 256, `tiles/4_${x}_${y}.jpg`)
              .setOrigin(0)
              .setDepth(0);
        graphics = this.add.graphics().setDepth(10);
        tooltip = this.add
          .text(0, 0, "", {
            fontFamily: "Microsoft YaHei UI",
            fontSize: "13px",
            color: "#edf8ef",
            backgroundColor: "#0b1d15dd",
            padding: { x: 8, y: 5 },
          })
          .setDepth(50)
          .setOrigin(0.5, 1)
          .setVisible(false);
      },
      update(time, delta) {
        if (scene) frame(time, Math.min(delta, 80), api);
      },
    },
  });
  function actorNode(a) {
    let node = actors.get(a.id);
    if (!node) {
      const arrow = scene.add
        .image(0, 0, "actor.png")
        .setOrigin(51 / 102, 73 / 98)
        .setTint(Phaser.Display.Color.HexStringToColor(a.color).color);
      const number = scene.add
        .text(0, 0, String(a.number), {
          fontFamily: "Arial",
          fontSize: "16px",
          fontStyle: "bold",
          color: "#ffffff",
          stroke: "#07110e",
          strokeThickness: 2,
        })
        .setOrigin(0.5);
      const enemy = scene.add.image(0, 0, "enemy.png");
      const container = scene.add
        .container(a.x, a.y, [arrow, number, enemy])
        .setDepth(30);
      node = { container, arrow, number, enemy };
      actors.set(a.id, node);
    }
    return node;
  }
  const api = {
    resize(w, h) {
      if (w > 0 && h > 0) game.scale.resize(w, h);
    },
    pause() {
      game.loop.sleep();
    },
    resume() {
      game.loop.wake();
    },
    destroy() {
      game.destroy(true);
    },
    renderer() {
      return game.renderer.type === Phaser.WEBGL ? "WebGL" : "Canvas";
    },
    draw(state, poses, camera, hover, serverTime) {
      if (!scene) return;
      const { zoom, width, height, offset } = camera;
      scene.cameras.main
        .setZoom(zoom)
        .centerOn(
          (width / 2 - offset.x) / zoom,
          (height / 2 - offset.y) / zoom,
        );
      graphics.clear();
      if (state.path?.length) {
        const points = [poses.get(state.me.id) ?? state.me, ...state.path];
        graphics.lineStyle(1.5 / zoom, 0x7fe9b8, 0.65);
        for (let i = 1; i < points.length; i++)
          dashed(graphics, points[i - 1], points[i], 6 / zoom);
      }
      const elevator = state.exits.find((p) => p.icon === "dtcld");
      if (elevator) {
        graphics.lineStyle(1.5 / zoom, 0xd9e5df, 0.55);
        for (const p of state.exits.filter((p) => p.icon === "dtwz"))
          dashed(graphics, elevator, p, 8 / zoom);
      }
      const liveMarkers = new Set();
      tooltip.setVisible(false);
      for (const p of [...state.boxes, ...state.exits]) {
        liveMarkers.add(p.id);
        let node = markers.get(p.id);
        const key = p.safe ? "safe.png" : "icons/" + p.icon + ".png";
        if (!scene.textures.exists(key)) continue;
        if (!node) {
          node = scene.add.image(p.x, p.y, key).setDepth(20);
          markers.set(p.id, node);
        }
        node.setPosition(p.x, p.y).setDisplaySize(34 / zoom, 34 / zoom);
        const inactive = p.icon === "dtcld" && !p.available;
        node.setAlpha(inactive ? 0.55 : 1);
        if (inactive !== node.inactive && node.postFX) {
          node.postFX.clear();
          if (inactive) node.postFX.addColorMatrix().grayscale(1);
          node.inactive = inactive;
        }
        if (hover && Math.hypot(hover.x - p.x, hover.y - p.y) * zoom < 22) {
          tooltip
            .setText((p["自定义区域"] ?? p.region ?? p.name) + " · " + p.name)
            .setPosition(p.x, p.y - 25 / zoom)
            .setScale(1 / zoom)
            .setVisible(true);
        }
      }
      for (const [id, node] of markers)
        if (!liveMarkers.has(id)) {
          node.destroy();
          markers.delete(id);
        }
      const liveActors = new Set();
      const me = poses.get(state.me.id) ?? state.me;
      for (const a of state.actors) {
        const pose = poses.get(a.id) ?? a;
        if (
          a.team !== state.me.team &&
          Math.hypot(pose.x - me.x, pose.y - me.y) >
            (state.rules.vision / state.rules.meters) * 4096
        )
          continue;
        liveActors.add(a.id);
        const node = actorNode(a);
        node.container
          .setPosition(pose.x, pose.y)
          .setDepth(a.id === state.me.id ? 40 : 30);
        let facing = pose.heading ?? a.heading;
        for (let i = (state.events?.length ?? 0) - 1; i >= 0; i--) {
          const shot = state.events[i];
          if (
            shot.from === a.id &&
            serverTime - shot.at < state.rules.fireSeconds * 1000
          ) {
            facing =
              Math.atan2(shot.ty - shot.y, shot.tx - shot.x) + Math.PI / 2;
            break;
          }
        }
        node.arrow
          .setRotation(
            Phaser.Math.Angle.RotateTo(
              node.arrow.rotation,
              facing,
              Math.min(0.45, game.loop.delta * 0.006),
            ),
          )
          .setScale(58 / 102 / zoom);
        node.number.setVisible(a.team === state.me.team).setScale(1 / zoom);
        node.enemy
          .setVisible(a.team !== state.me.team)
          .setDisplaySize(18 / zoom, 18 / zoom);
      }
      for (const [id, node] of actors)
        if (!liveActors.has(id)) {
          node.container.destroy();
          actors.delete(id);
        }
      for (const shot of state.events ?? []) {
        if (seenShots.has(shot.id)) continue;
        seenShots.add(shot.id);
        if (serverTime - shot.at > 1500) continue;
        const ray = scene.add.graphics().setDepth(25);
        ray
          .lineStyle(1.4 / zoom, 0xffdb8a, 0.85)
          .lineBetween(shot.x, shot.y, shot.tx, shot.ty);
        scene.tweens.add({
          targets: ray,
          alpha: 0,
          duration: 130,
          onComplete: () => ray.destroy(),
        });
      }
      if (seenShots.size > 500) {
        const recent = new Set((state.events ?? []).map((e) => e.id));
        seenShots.clear();
        for (const id of recent) seenShots.add(id);
      }
    },
  };
  return api;
}
function dashed(graphics, a, b, length) {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    d = Math.hypot(dx, dy);
  if (!d) return;
  for (let start = 0; start < d; start += length * 2) {
    const end = Math.min(d, start + length);
    graphics.lineBetween(
      a.x + (dx * start) / d,
      a.y + (dy * start) / d,
      a.x + (dx * end) / d,
      a.y + (dy * end) / d,
    );
  }
}
export function actorPoses(state, serverTime) {
  const result = new Map();
  for (const a of state.actors ?? [])
    result.set(a.id, a.motion ? (sampleMotion(a.motion, serverTime) ?? a) : a);
  return result;
}

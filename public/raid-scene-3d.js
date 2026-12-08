import {
  outpostBuildings,
  outpostSolids,
  outpostTrees,
  outpostScale as S,
} from "./outpost-level.js";

let loadingEngine;
// Pitch is measured from the ground plane, not from the vertical axis.
export const outpostCameraRig = Object.freeze({
  pitch: (Math.PI * 50) / 180,
  yaw: (Math.PI * 32) / 180,
  height: 42,
  overviewHeight: 400,
  fov: (Math.PI * 55) / 180,
});
export function applyOutpostCamera(B, scene, camera, view) {
  const cx = (view.width / 2 - view.offset.x) / view.zoom,
    cy = (view.height / 2 - view.offset.y) / view.zoom;
  const target = new B.Vector3((cx - 2048) * S, 0, (2048 - cy) * S);
  const height = view.overview
    ? outpostCameraRig.overviewHeight
    : outpostCameraRig.height;
  const distance = height / Math.tan(outpostCameraRig.pitch);
  camera.mode = B.Camera.PERSPECTIVE_CAMERA;
  camera.position.set(
    target.x + distance * Math.sin(outpostCameraRig.yaw),
    height,
    target.z - distance * Math.cos(outpostCameraRig.yaw),
  );
  camera.setTarget(target);
  const relativeZoom = view.zoom / (view.width / 950);
  const lensZoom = view.overview
    ? view.zoom / (Math.min(view.width, view.height) / 4096)
    : relativeZoom;
  camera.fov = Math.max(
    0.12,
    Math.min(
      (82 * Math.PI) / 180,
      2 * Math.atan(Math.tan(outpostCameraRig.fov / 2) / lensZoom),
    ),
  );
  scene.fogStart = view.overview ? 650 : 180;
  scene.fogEnd = view.overview ? 1100 : 450;
  camera.getViewMatrix(true);
  camera.getProjectionMatrix(true);
  scene.updateTransformMatrix(true);
}
export function zoomRaidCamera(
  view,
  factor,
  point,
  { locked, actor, groundAt, maxZoom = 8, minZoom = 0.12 },
) {
  const zoom = Math.max(minZoom, Math.min(maxZoom, view.zoom * factor));
  if (locked && actor)
    return {
      ...view,
      zoom,
      offset: {
        x: view.width / 2 - actor.x * zoom,
        y: view.height / 2 - actor.y * zoom,
      },
    };
  const center = {
    x: (view.width / 2 - view.offset.x) / view.zoom,
    y: (view.height / 2 - view.offset.y) / view.zoom,
  };
  const next = {
    ...view,
    zoom,
    offset: {
      x: view.width / 2 - center.x * zoom,
      y: view.height / 2 - center.y * zoom,
    },
  };
  const before = groundAt(point, view),
    after = groundAt(point, next);
  if (before && after) {
    next.offset.x -= (before.x - after.x) * zoom;
    next.offset.y -= (before.y - after.y) * zoom;
  }
  return next;
}
async function loadEngine() {
  if (globalThis.BABYLON) return globalThis.BABYLON;
  loadingEngine ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URL("vendor/babylon/babylon.js", import.meta.url).href;
    script.onload = () => resolve(globalThis.BABYLON);
    script.onerror = () => {
      script.remove();
      loadingEngine = null;
      reject(Error("三维引擎加载失败，请重试"));
    };
    document.head.append(script);
  });
  return loadingEngine;
}

export async function createOutpostScene(parent, frame, onPoint) {
  const B = await loadEngine(),
    canvas = document.createElement("canvas");
  canvas.setAttribute("aria-label", "河岸前哨三维对局");
  parent.append(canvas);
  let engine;
  try {
    engine = new B.Engine(canvas, true, {
      preserveDrawingBuffer: false,
      stencil: true,
    });
  } catch (error) {
    canvas.remove();
    throw Error("无法启动三维画面，请启用浏览器硬件加速。");
  }
  engine.setHardwareScalingLevel(
    Math.max(1, globalThis.devicePixelRatio / 1.5),
  );
  const scene = new B.Scene(engine),
    V = B.Vector3;
  scene.clearColor = new B.Color4(0.62, 0.69, 0.67, 1);
  scene.fogMode = B.Scene.FOGMODE_LINEAR;
  scene.fogStart = 330;
  scene.fogEnd = 600;
  scene.fogColor = new B.Color3(0.62, 0.69, 0.67);
  scene.imageProcessingConfiguration.contrast = 1.12;
  scene.imageProcessingConfiguration.exposure = 0.96;
  const camera = new B.FreeCamera(
    "camera",
    new V(
      0,
      outpostCameraRig.height,
      -outpostCameraRig.height / Math.tan(outpostCameraRig.pitch),
    ),
    scene,
  );
  camera.mode = B.Camera.PERSPECTIVE_CAMERA;
  camera.minZ = 0.1;
  camera.maxZ = 1300;
  const sky = new B.HemisphericLight("sky", new V(0, 1, 0), scene);
  sky.intensity = 0.55;
  sky.groundColor = B.Color3.FromHexString("#74664f");
  const sun = new B.DirectionalLight(
    "late afternoon",
    new V(-0.65, -1, 0.5),
    scene,
  );
  sun.position = new V(80, 150, -80);
  sun.intensity = 0.95;
  sun.diffuse = B.Color3.FromHexString("#fff0ce");
  const shadow = new B.ShadowGenerator(2048, sun);
  shadow.usePercentageCloserFiltering = true;
  shadow.filteringQuality = B.ShadowGenerator.QUALITY_LOW;
  shadow.bias = 0.002;
  shadow.normalBias = 0.06;
  shadow.setDarkness(0.23);
  const mats = new Map(),
    batches = new Map(),
    roofs = [],
    actors = new Map(),
    markers = new Map(),
    shots = [],
    seen = new Set();
  let route,
    routeKey = "";
  const fallen = [];
  const mat = (color) => {
    if (mats.has(color)) return mats.get(color);
    const m = new B.StandardMaterial(color, scene);
    m.diffuseColor = B.Color3.FromHexString(color);
    m.specularColor = new B.Color3(0.05, 0.05, 0.04);
    mats.set(color, m);
    return m;
  };
  const p = (x, y, h = 0) => new V((x - 2048) * S, h, (2048 - y) * S);
  function applyView(view) {
    applyOutpostCamera(B, scene, camera, view);
  }
  function mesh(kind, name, opts, x, y, h, color, batch = true, cast = true) {
    const m = B.MeshBuilder[kind](name, opts, scene);
    m.position = p(x, y, h);
    m.material = typeof color === "string" ? mat(color) : color;
    m.receiveShadows = true;
    m.isPickable = false;
    if (batch) {
      const key = m.material.name + "|" + cast;
      if (!batches.has(key)) batches.set(key, []);
      batches.get(key).push(m);
    } else if (cast) shadow.addShadowCaster(m);
    return m;
  }
  const box = (
    name,
    x,
    y,
    w,
    d,
    h,
    color,
    elevation = 0,
    batch = true,
    cast = true,
  ) =>
    mesh(
      "CreateBox",
      name,
      { width: w * S, depth: d * S, height: h },
      x,
      y,
      elevation + h / 2,
      color,
      batch,
      cast,
    );
  const cyl = (name, x, y, r, h, color, elevation = 0, top = r, batch = true) =>
    mesh(
      "CreateCylinder",
      name,
      {
        diameterBottom: r * 2,
        diameterTop: top * 2,
        height: h,
        tessellation: 7,
      },
      x,
      y,
      elevation + h / 2,
      color,
      batch,
    );
  let seed = 83012;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  box("earth", 2048, 2048, 4350, 4350, 3, "#9b9c6d", -3, true, false);
  box("river", 3900, 2048, 740, 4350, 0.1, "#668f91", -0.1, true, false);
  box("river bank", 3540, 2048, 100, 4096, 0.18, "#b5ac84", 0, true, false);
  box("main track", 2100, 2048, 350, 4096, 0.025, "#b6a382", 0.02, true, false);
  box("camp track", 1760, 3210, 2650, 230, 0.025, "#b6a382", 0.03, true, false);
  box(
    "warehouse track",
    1790,
    1840,
    1780,
    200,
    0.025,
    "#b6a382",
    0.04,
    true,
    false,
  );
  box(
    "camp clearing",
    1000,
    2650,
    1050,
    970,
    0.025,
    "#a6a17a",
    0.015,
    true,
    false,
  );
  for (let i = 0; i < 180; i++) {
    const x = 170 + rnd() * 3300,
      y = 180 + rnd() * 3720;
    // Small ground variation uses meshes, keeping the local art self-contained.
    mesh(
      "CreateDisc",
      "grass",
      { radius: 1 + rnd() * 2.8, tessellation: 7 },
      x,
      y,
      0.045,
      i % 2 ? "#939767" : "#a5a174",
    ).rotation.x = Math.PI / 2;
  }
  function label(text, x, y, h = 4, color = "#f4ead4", size = 7) {
    const single = text.length === 1;
    const tex = new B.DynamicTexture(
      "label " + text,
      { width: single ? 128 : 512, height: 128 },
      scene,
      false,
    );
    tex.hasAlpha = true;
    tex.drawText(
      text,
      null,
      single ? 98 : 83,
      (single ? "bold 86px" : "bold 48px") + " Microsoft YaHei",
      color,
      "transparent",
      true,
    );
    const material = new B.StandardMaterial("label " + text, scene);
    material.diffuseTexture = tex;
    material.emissiveColor = B.Color3.White();
    material.disableLighting = true;
    material.backFaceCulling = false;
    material.useAlphaFromDiffuseTexture = true;
    const m = B.MeshBuilder.CreatePlane(
      text,
      { width: size, height: single ? size : size / 4 },
      scene,
    );
    m.position = p(x, y, h);
    m.material = material;
    m.billboardMode = B.Mesh.BILLBOARDMODE_ALL;
    m.renderingGroupId = 1;
    m.isPickable = false;
    return m;
  }
  for (const b of outpostBuildings) {
    const { x, y, w, h, height } = b,
      t = 22,
      door = 120;
    box("foundation", x + w / 2, y + h / 2, w + 35, h + 35, 0.16, "#b9b5a0");
    const wm = mat(b.color).clone(b.name + " walls");
    const walls = [
      box("back wall", x + w / 2, y + t / 2, w, t, height, wm, 0, false),
      box("west wall", x + t / 2, y + h / 2, t, h, height, wm, 0, false),
      box("east wall", x + w - t / 2, y + h / 2, t, h, height, wm, 0, false),
      box(
        "front wall",
        x + (w - door) / 4,
        y + h - t / 2,
        (w - door) / 2,
        t,
        height,
        wm,
        0,
        false,
      ),
      box(
        "front wall",
        x + (w + door) / 2 + (w - door) / 4,
        y + h - t / 2,
        (w - door) / 2,
        t,
        height,
        wm,
        0,
        false,
      ),
    ];
    box(
      "door lintel",
      x + w / 2,
      y + h - t / 2,
      door,
      t,
      1,
      b.color,
      height - 1,
    );
    const roof = box(
      "roof",
      x + w / 2,
      y + h / 2,
      w + 45,
      h + 45,
      0.65,
      "#53645f",
      height,
      false,
    );
    const ridge = box(
      "roof seam",
      x + w / 2,
      y + h / 2,
      16,
      h + 50,
      0.25,
      "#697a70",
      height + 0.65,
      false,
    );
    roofs.push({ b, roof, ridge, walls, wm });
    box("step", x + w / 2, y + h + 15, 150, 50, 0.17, "#bcb8a1");
    for (let i = 0; i < 3; i++)
      box(
        "window",
        x + w * (0.17 + i * 0.3),
        y - 1,
        95,
        4,
        1.5,
        "#263d3b",
        height * 0.45,
      );
    label(b.name, x + w / 2, y + h / 2, height + 3, "#eae3cd", 8);
  }
  for (const b of outpostSolids) {
    box(b.kind, b.x + b.w / 2, b.y + b.h / 2, b.w, b.h, b.height, b.color);
    if (b.kind === "container")
      for (let i = 0; i < 11; i++)
        box(
          "corrugation",
          b.x + 10 + (i * b.w) / 11,
          b.y + b.h + 1,
          4,
          3,
          b.height,
          b.color,
        );
  }
  for (const [x, y] of outpostTrees) {
    cyl("field pine trunk", x, y, 0.65, 4.5, "#625f46");
    cyl("field pine lower", x, y, 2.8, 5.2, "#526b51", 2, 0);
    cyl("field pine crown", x, y, 1.9, 4.5, "#70815a", 5, 0);
  }
  for (let i = 0; i < 90; i++) {
    const x = 600 + rnd() * 2800,
      y = 600 + rnd() * 2850;
    if (
      outpostBuildings.some(
        (b) =>
          x > b.x - 40 &&
          x < b.x + b.w + 40 &&
          y > b.y - 40 &&
          y < b.y + b.h + 40,
      )
    )
      continue;
    if (
      Math.abs(x - 2100) < 200 ||
      Math.abs(y - 3210) < 130 ||
      Math.abs(y - 1840) < 120
    )
      continue;
    mesh(
      "CreateSphere",
      "low scrub",
      { diameter: 0.8 + rnd() * 0.8, segments: 4 },
      x,
      y,
      0.22,
      i % 2 ? "#8b9360" : "#7f8d5e",
    ).scaling.y = 0.65;
    for (let n = 0; n < 3; n++)
      mesh(
        "CreateCylinder",
        "grass tuft",
        { height: 0.5, diameterBottom: 0.3, diameterTop: 0, tessellation: 3 },
        x + n * 6,
        y + n * 3,
        0.24,
        "#83905c",
      );
  }
  for (const b of outpostBuildings) {
    for (let i = 0; i < 3; i++) {
      const x = b.x + 100 + i * 100,
        y = b.y + 100;
      box("workbench", x, y, 80, 30, 0.18, "#8f8061", 1.1);
      for (const dx of [-30, 30])
        box("bench leg", x + dx, y, 5, 25, 1.1, "#515e50");
      box("shelf", x, y + 65, 60, 22, 2, "#5c7165");
    }
  }
  // Tree clusters frame the playable lanes; their trunks stay outside the navigation area.
  for (let i = 0; i < 92; i++) {
    let x, y;
    if (i < 48) {
      x = 180 + rnd() * 370;
      y = 250 + rnd() * 3500;
    } else if (i < 70) {
      x = 600 + rnd() * 2750;
      y = 190 + rnd() * 350;
    } else {
      x = 1500 + rnd() * 1900;
      y = 3660 + rnd() * 220;
    }
    const h = 5 + rnd() * 6;
    cyl("trunk", x, y, 0.45, h * 0.55, "#625f46");
    cyl(
      "pine lower",
      x,
      y,
      2.1 + rnd(),
      h * 0.65,
      i % 2 ? "#526b51" : "#657a56",
      h * 0.3,
      0,
    );
    cyl("pine upper", x, y, 1.5, h * 0.55, "#71835c", h * 0.6, 0);
  }
  for (let i = 0; i < 28; i++) {
    const x = 3500 + rnd() * 35,
      y = 250 + rnd() * 3500;
    mesh(
      "CreatePolyhedron",
      "shore rock",
      { type: 1, size: 1 + rnd() * 1.4 },
      x,
      y,
      0.5,
      "#8a8e7f",
    );
  }
  for (const y of [720, 3520]) {
    for (let x = 700; x < 3300; x += 110) {
      cyl("fence post", x, y, 0.16, 1.6, "#706e53");
      box("fence rail", x + 55, y, 110, 5, 0.13, "#8e8967", 1.1);
    }
  }
  // A small camp composition with a radio mast, barrels and supply pallets.
  for (const [x, y] of [
    [1520, 2830],
    [1610, 2820],
    [1530, 2920],
    [2520, 1550],
    [2630, 1550],
  ]) {
    cyl("barrel", x, y, 0.7, 1.5, "#6c7b6a");
    cyl("barrel rim", x, y, 0.72, 0.09, "#444e45", 1.3);
  }
  box("radio pedestal", 2440, 1900, 50, 50, 0.5, "#8c8c78");
  cyl("radio mast", 2440, 1900, 0.12, 14, "#525e59");
  box("antenna", 2440, 1900, 160, 7, 0.12, "#525e59", 12);
  box("dock", 3370, 3360, 270, 230, 0.38, "#8e8062", 0.05);
  for (let y = 3260; y < 3470; y += 28)
    box("dock seam", 3370, y, 270, 3, 0.025, "#695f4e", 0.44);
  box("extraction pad", 3270, 3360, 220, 180, 0.03, "#a3ad83", 0.06);
  label("河岸接应", 3290, 3370, 6, "#e5f2bd", 9);
  label(
    "R I V E R S I D E   /   0 1",
    1900,
    3370,
    0.12,
    "#d0bc97",
    13,
  ).rotation.x = Math.PI / 2;
  for (const [key, parts] of batches) {
    const cast = key.endsWith("|true");
    const merged = B.Mesh.MergeMeshes(
      parts,
      true,
      true,
      undefined,
      false,
      false,
    );
    if (merged) {
      merged.isPickable = false;
      merged.receiveShadows = true;
      merged.freezeWorldMatrix();
      if (cast) shadow.addShadowCaster(merged);
    }
  }
  function character(a) {
    const root = new B.TransformNode("actor " + a.id, scene),
      body = new B.TransformNode("body", scene);
    body.parent = root;
    const pieces = [];
    const part = (kind, name, opts, x, y, z, color) => {
      const m = B.MeshBuilder[kind](name, opts, scene);
      m.position.set(x, y, z);
      m.material = mat(color);
      m.parent = body;
      m.isPickable = false;
      shadow.addShadowCaster(m);
      pieces.push(m);
      return m;
    };
    part(
      "CreateSphere",
      "jacket",
      { diameter: 1, segments: 6 },
      0,
      1.05,
      0,
      "#697f68",
    ).scaling.set(0.85, 1.05, 0.6);
    part(
      "CreateBox",
      "vest",
      { width: 0.69, height: 0.64, depth: 0.42 },
      0,
      1.17,
      -0.26,
      "#465b50",
    );
    part(
      "CreateBox",
      "backpack",
      { width: 0.64, height: 0.72, depth: 0.38 },
      0,
      1.22,
      0.39,
      "#a49974",
    );
    part(
      "CreateSphere",
      "head",
      { diameter: 0.72, segments: 8 },
      0,
      1.87,
      0,
      "#d9c4a2",
    );
    part(
      "CreateSphere",
      "helmet",
      { diameter: 0.83, segments: 8 },
      0,
      2.08,
      0.035,
      "#536a59",
    ).scaling.y = 0.65;
    part(
      "CreateBox",
      "visor",
      { width: 0.58, height: 0.18, depth: 0.1 },
      0,
      1.96,
      -0.35,
      "#344a43",
    );
    part(
      "CreateBox",
      "scarf",
      { width: 0.78, height: 0.18, depth: 0.58 },
      0,
      1.59,
      0,
      a.color,
    );
    part(
      "CreateBox",
      "arm left",
      { width: 0.23, height: 0.65, depth: 0.23 },
      -0.47,
      1.1,
      -0.19,
      "#71866a",
    ).rotation.x = -0.9;
    part(
      "CreateBox",
      "arm right",
      { width: 0.23, height: 0.65, depth: 0.23 },
      0.47,
      1.1,
      -0.19,
      "#71866a",
    ).rotation.x = -0.9;
    part(
      "CreateBox",
      "rifle",
      { width: 0.17, height: 0.2, depth: 1.05 },
      0.37,
      1.25,
      -0.65,
      "#343f39",
    );
    part(
      "CreateBox",
      "magazine",
      { width: 0.16, height: 0.34, depth: 0.2 },
      0.37,
      1.04,
      -0.6,
      "#313b34",
    );
    const legs = [-0.23, 0.23].map((x) =>
      part(
        "CreateBox",
        "boot",
        { width: 0.31, height: 0.62, depth: 0.42 },
        x,
        0.36,
        -0.04,
        "#424f43",
      ),
    );
    const ring = B.MeshBuilder.CreateTorus(
      "team ring",
      { diameter: 2.25, thickness: 0.065, tessellation: 32 },
      scene,
    );
    ring.parent = root;
    ring.position.y = 0.07;
    ring.material = mat(a.color);
    ring.isPickable = false;
    const badge = label(
      a.team === 0 ? String(a.number) : "敌",
      2048,
      2048,
      0,
      a.team === 0 ? "#f7efd8" : "#ffb099",
      2.4,
    );
    badge.parent = root;
    badge.position.set(0, 3.15, 0);
    const hp = B.MeshBuilder.CreateBox(
      "health",
      { width: 1.7, height: 0.12, depth: 0.04 },
      scene,
    );
    hp.parent = root;
    hp.position.set(0, 2.83, 0);
    hp.material = mat(a.color);
    hp.isPickable = false;
    return { root, body, legs, ring, badge, hp, last: null, pieces };
  }
  function marker(q) {
    const m = box(
      q.safe ? "safe" : "supply",
      q.x,
      q.y,
      q.safe ? 9 : 13,
      10,
      q.safe ? 1.4 : 0.8,
      q.safe ? "#7b856b" : "#8c815f",
      0,
      false,
    );
    const key = q.type === "retreat" ? "cgcld" : q.icon;
    const button = document.createElement("button");
    button.className = "raid-world-point";
    button.setAttribute(
      "aria-label",
      (q.type === "retreat" ? "前往撤离：" : "搜索：") + q.name,
    );
    button.dataset.exit = String(q.type === "retreat");
    const icon = document.createElement("img");
    icon.alt = "";
    icon.draggable = false;
    icon.src = new URL(
      "media/levels/inlet/" + (q.safe ? "safe.png" : "icons/" + key + ".png"),
      import.meta.url,
    ).href;
    const name = document.createElement("span");
    name.textContent = q.name;
    button.append(icon, name);
    button.onclick = (event) => {
      event.stopPropagation();
      onPoint(q.id);
    };
    parent.append(button);
    return { m, button };
  }
  let active = true,
    last = performance.now(),
    lastView,
    audio,
    muted = false;
  const audioUnlock = () => {
    if (!muted) {
      try {
        audio ??= new (window.AudioContext || window.webkitAudioContext)();
        void audio.resume();
      } catch {}
    }
  };
  parent.addEventListener("pointerdown", audioUnlock);
  function sound(enemy) {
    if (!audio || muted || audio.state !== "running") return;
    const o = audio.createOscillator(),
      g = audio.createGain();
    o.type = "triangle";
    o.frequency.setValueAtTime(enemy ? 110 : 160, audio.currentTime);
    o.frequency.exponentialRampToValueAtTime(35, audio.currentTime + 0.07);
    g.gain.setValueAtTime(0.025, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.09);
    o.connect(g);
    g.connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + 0.1);
  }
  const api = {
    resize() {
      engine.resize();
    },
    pause() {
      active = false;
    },
    resume() {
      active = true;
      last = performance.now();
    },
    destroy() {
      parent.removeEventListener("pointerdown", audioUnlock);
      audio?.close();
      for (const q of markers.values()) q.button.remove();
      scene.dispose();
      engine.dispose();
      canvas.remove();
    },
    renderer: () => "WebGL 3D",
    toggleSound() {
      muted = !muted;
      return !muted;
    },
    world(point, view = lastView) {
      if (view) applyView(view);
      const ray = scene.createPickingRay(
        (point.x * engine.getRenderWidth()) / parent.clientWidth,
        (point.y * engine.getRenderHeight()) / parent.clientHeight,
        B.Matrix.Identity(),
        camera,
      );
      const d = ray.intersectsPlane(new B.Plane(0, 1, 0, 0));
      if (d === null) return null;
      const at = ray.origin.add(ray.direction.scale(d));
      return { x: at.x / S + 2048, y: 2048 - at.z / S };
    },
    pick(point, state) {
      const list = [
        ...state.actors.filter((a) => a.team !== state.me.team),
        ...state.boxes,
        ...state.exits,
      ];
      let best,
        range = 28 * (parent.clientWidth / 844);
      for (const q of list) {
        const at = actors.get(q.id)?.root.position ?? p(q.x, q.y);
        const screen = V.Project(
          at.add(new V(0, q.team !== undefined ? 1.2 : 4.3, 0)),
          B.Matrix.Identity(),
          scene.getTransformMatrix(),
          camera.viewport.toGlobal(
            engine.getRenderWidth(),
            engine.getRenderHeight(),
          ),
        );
        if (screen.z <= 0 || screen.z >= 1) continue;
        const dx =
            (screen.x / engine.getRenderWidth()) * parent.clientWidth - point.x,
          dy =
            (screen.y / engine.getRenderHeight()) * parent.clientHeight -
            point.y,
          d = Math.hypot(dx, dy);
        if (d < range) {
          range = d;
          best = q;
        }
      }
      return best;
    },
    draw(state, poses, view, hover, time) {
      lastView = view;
      const cx = (view.width / 2 - view.offset.x) / view.zoom,
        cy = (view.height / 2 - view.offset.y) / view.zoom;
      applyView(view);
      const me = poses.get(state.me.id) ?? state.me;
      parent.dataset.view = JSON.stringify({
        center: [Math.round(cx), Math.round(cy)],
        me: [Math.round(me.x), Math.round(me.y)],
        zoom: view.zoom,
        width: view.width,
        height: view.height,
        render: [engine.getRenderWidth(), engine.getRenderHeight()],
        cameraHeight: camera.position.y,
        pitchDegrees: (outpostCameraRig.pitch * 180) / Math.PI,
        projection: "perspective",
        fovDegrees: (camera.fov * 180) / Math.PI,
        overview: !!view.overview,
      });
      const points = state.path ?? [],
        key = JSON.stringify([points.length, points.at(-1)]);
      if (key !== routeKey) {
        route?.dispose();
        route = null;
        routeKey = key;
        if (points.length) {
          route = B.MeshBuilder.CreateLines(
            "command route",
            {
              points: [
                p(me.x, me.y, 0.18),
                ...points.map((q) => p(q.x, q.y, 0.18)),
              ],
            },
            scene,
          );
          route.color = B.Color3.FromHexString("#dbe8a1");
          route.isPickable = false;
        }
      }
      for (const r of roofs) {
        const inside =
          me.x > r.b.x - 60 &&
          me.x < r.b.x + r.b.w + 60 &&
          me.y > r.b.y - 60 &&
          me.y < r.b.y + r.b.h + 100;
        r.roof.setEnabled(!inside);
        r.ridge.setEnabled(!inside);
        r.wm.alpha = inside ? 0.22 : 1;
      }
      const live = new Set();
      for (const a of state.actors) {
        live.add(a.id);
        let node = actors.get(a.id);
        if (!node) {
          node = character(a);
          actors.set(a.id, node);
        }
        const pose = poses.get(a.id) ?? a;
        const moving =
          node.last &&
          Math.hypot(pose.x - node.last.x, pose.y - node.last.y) > 0.03;
        node.root.position.copyFrom(p(pose.x, pose.y));
        node.body.rotation.y = (pose.heading ?? a.heading ?? 0) + Math.PI;
        const swing = moving ? Math.sin(time * 0.012) * 0.65 : 0;
        node.legs[0].rotation.x = swing;
        node.legs[1].rotation.x = -swing;
        node.body.position.y = moving
          ? Math.abs(Math.sin(time * 0.012)) * 0.07
          : Math.sin(time * 0.002) * 0.025;
        node.hp.scaling.x = Math.max(0.01, a.hp / 100);
        node.last = { x: pose.x, y: pose.y };
      }
      for (const [id, node] of actors)
        if (!live.has(id)) {
          node.badge.dispose(false, true);
          if ((state.events ?? []).some((e) => e.to === id && e.killed)) {
            node.hp.setEnabled(false);
            node.ring.setEnabled(false);
            fallen.push({ node, at: performance.now() });
          } else node.root.dispose();
          actors.delete(id);
        }
      for (let i = fallen.length - 1; i >= 0; i--) {
        const f = fallen[i],
          age = performance.now() - f.at;
        f.node.body.rotation.z = Math.min(1, age / 350) * 1.45;
        f.node.body.position.y = -Math.min(1, age / 350) * 0.3;
        if (age > 1200) {
          f.node.root.dispose();
          fallen.splice(i, 1);
        }
      }
      const livePoints = new Set();
      for (const q of [...state.boxes, ...state.exits]) {
        livePoints.add(q.id);
        if (!markers.has(q.id)) markers.set(q.id, marker(q));
        const node = markers.get(q.id);
        const at = V.Project(
          p(q.x, q.y, 3.5),
          B.Matrix.Identity(),
          scene.getTransformMatrix(),
          camera.viewport.toGlobal(
            engine.getRenderWidth(),
            engine.getRenderHeight(),
          ),
        );
        node.button.hidden =
          at.z < 0 ||
          at.z > 1 ||
          at.x < 0 ||
          at.y < 0 ||
          at.x > engine.getRenderWidth() ||
          at.y > engine.getRenderHeight();
        node.button.style.left = (at.x / engine.getRenderWidth()) * 100 + "%";
        node.button.style.top = (at.y / engine.getRenderHeight()) * 100 + "%";
      }
      for (const [id, node] of markers)
        if (!livePoints.has(id)) {
          node.m.dispose();
          node.button.remove();
          markers.delete(id);
        }
      for (const e of state.events ?? []) {
        if (seen.has(e.id)) continue;
        seen.add(e.id);
        if (time - e.at > 600) continue;
        const a = p(e.x, e.y, 1.3),
          b = p(e.tx, e.ty, 1.2),
          d = b.subtract(a).normalize();
        const flash = B.MeshBuilder.CreateSphere(
          "muzzle",
          { diameter: 0.45, segments: 4 },
          scene,
        );
        flash.position = a.add(d.scale(0.9));
        flash.material = mat("#ffe6a0");
        flash.material.emissiveColor = B.Color3.FromHexString("#ffd17c");
        flash.isPickable = false;
        const tracer = B.MeshBuilder.CreateLines(
          "tracer",
          { points: [a, a.add(d.scale(3))] },
          scene,
        );
        tracer.color = B.Color3.FromHexString("#ffe8ad");
        tracer.isPickable = false;
        shots.push({ flash, tracer, a, b, at: performance.now(), hit: e.hit });
        sound(e.from !== state.me.id);
      }
      if (seen.size > 500) {
        seen.clear();
        for (const e of state.events ?? []) seen.add(e.id);
      }
      for (let i = shots.length - 1; i >= 0; i--) {
        const s = shots[i],
          age = performance.now() - s.at;
        s.flash.setEnabled(age < 65);
        s.tracer.position = s.b.subtract(s.a).scale(Math.min(1, age / 160));
        if (age > 200) {
          s.flash.dispose();
          s.tracer.dispose();
          if (s.hit) {
            const spark = B.MeshBuilder.CreateSphere(
              "impact",
              { diameter: 0.42, segments: 4 },
              scene,
            );
            spark.position = s.b;
            spark.material = mat("#f1c28c");
            spark.isPickable = false;
            setTimeout(() => {
              if (!scene.isDisposed) spark.dispose();
            }, 130);
          }
          shots.splice(i, 1);
        }
      }
      parent.dataset.fps = String(Math.round(engine.getFps()));
      parent.dataset.actors = String(actors.size);
    },
  };
  parent.dataset.engine = "Babylon.js " + B.Engine.Version;
  parent.dataset.renderer = "WebGL 3D";
  engine.runRenderLoop(() => {
    if (!active || document.hidden) return;
    const now = performance.now();
    frame(now, Math.min(80, now - last), api);
    last = now;
    scene.render();
  });
  canvas.addEventListener("webglcontextlost", () => {
    parent.dataset.connection = "graphics-lost";
  });
  return api;
}

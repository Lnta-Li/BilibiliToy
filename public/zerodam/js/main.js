(function () {
  'use strict';

  const B = BABYLON;
  const el = {
    canvas: document.getElementById('c'),
    stat: document.getElementById('stat'),
    fps: document.getElementById('fps'),
    loading: document.getElementById('loading'),
    error: document.getElementById('error')
  };

  function fail(msg) {
    el.error.hidden = false;
    el.error.textContent = String(msg);
    el.loading.classList.add('done');
  }

  const engine = new B.Engine(el.canvas, true, { preserveDrawingBuffer: true, stencil: true }, true);
  engine.setHardwareScalingLevel(Math.min(1, 1 / (window.devicePixelRatio || 1)));
  const scene = new B.Scene(engine);
  scene.clearColor = new B.Color4(0.086, 0.094, 0.106, 1);
  scene.ambientColor = new B.Color3(0.42, 0.45, 0.50);

  // ---------------------------------------------------------------- lights
  // A flat-shaded board lives or dies on value separation, so the light budget
  // is kept at roughly 1.15 total. An earlier pass summed to about 2.0 and every
  // wall clipped to the same washed-out cream no matter what colour it carried.
  const SUN = new B.Vector3(-0.60, -0.58, -0.56);
  const sun = new B.DirectionalLight('sun', SUN.clone().normalize(), scene);
  sun.intensity = 0.92;
  sun.diffuse = new B.Color3(1.0, 0.97, 0.90);
  sun.specular = new B.Color3(0.05, 0.05, 0.05);

  const hemi = new B.HemisphericLight('hemi', new B.Vector3(0, 1, 0), scene);
  hemi.intensity = 0.42;
  hemi.diffuse = new B.Color3(0.82, 0.81, 0.77);
  hemi.groundColor = new B.Color3(0.34, 0.33, 0.30);

  const fill = new B.DirectionalLight('fill', new B.Vector3(0.6, -0.35, -0.7), scene);
  fill.intensity = 0.13;
  fill.diffuse = new B.Color3(0.62, 0.70, 0.82);

  // second bounce from the far side: with a single fill the facades that face
  // away from the sun went almost black, which reads as broken geometry
  const fill2 = new B.DirectionalLight('fill2', new B.Vector3(-0.55, -0.25, 0.78), scene);
  fill2.intensity = 0.10;
  fill2.diffuse = new B.Color3(0.55, 0.62, 0.74);
  fill2.specular = new B.Color3(0, 0, 0);

  const shadow = new B.ShadowGenerator(2048, sun);
  shadow.usePercentageCloserFiltering = true;
  shadow.filteringQuality = B.ShadowGenerator.QUALITY_MEDIUM;
  shadow.darkness = 0.62;
  shadow.bias = 0.0012;
  shadow.normalBias = 0.01;

  // ---------------------------------------------------------------- camera
  // beta is measured from +Y, so 0.62 rad is a 55-degree depression — the
  // bird's-eye angle the board is meant to be read at. At 1.0 the roofs
  // foreshorten to slivers and the whole massing flattens out.
  const camera = new B.ArcRotateCamera('cam', Math.PI * 0.30, 0.62, 190,
    new B.Vector3(0, 4, 0), scene);
  camera.fov = 0.42;
  camera.minZ = 1;
  camera.maxZ = 24000;
  camera.lowerBetaLimit = 0.62;
  camera.upperBetaLimit = 0.62;
  camera.lowerRadiusLimit = 22;
  camera.upperRadiusLimit = 3000;
  camera.attachControl(el.canvas, true);
  camera.panningSensibility = 0;
  camera.allowUpsideDown = false;

  // fixed bird's-eye: drag pans on the ground plane, wheel zooms
  const state = { alpha: camera.alpha, beta: camera.beta, radius: camera.radius, target: camera.target.clone() };
  state.home = { alpha: state.alpha, beta: state.beta, radius: state.radius, target: state.target.clone() };

  // ?tx=&tz=&radius=&alpha= pins the board so screenshots are reproducible;
  // without it the camera opens on whatever the scene's own framing picks.
  const QP = new URLSearchParams(location.search);
  function applyUrlCamera() {
    if (QP.has('tx')) {
      state.target.set(+QP.get('tx'), +(QP.get('ty') || 0), +QP.get('tz') || 0);
      state.home.target.copyFrom(state.target);
    }
    if (QP.has('radius')) state.radius = state.home.radius = +QP.get('radius');
    if (QP.has('alpha')) state.alpha = state.home.alpha = +QP.get('alpha');
    if (QP.has('beta')) camera.beta = +QP.get('beta');
  }
  window.__board = { camera: camera, state: state, scene: scene, engine: engine };

  let drag = null;
  el.canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, shift: e.shiftKey };
    el.canvas.setPointerCapture(e.pointerId);
  });
  el.canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const k = state.radius * 0.0016;
    const right = new B.Vector3(Math.cos(state.alpha), 0, -Math.sin(state.alpha));
    const fwd = new B.Vector3(Math.sin(state.alpha), 0, Math.cos(state.alpha));
    const dx = (e.clientX - drag.x) * k;
    const dz = (e.clientY - drag.y) * k / Math.max(0.35, Math.cos(state.beta));
    state.target.addInPlace(right.scale(-dx)).addInPlace(fwd.scale(-dz));
    drag.x = e.clientX; drag.y = e.clientY;
  });
  const endDrag = () => { drag = null; };
  el.canvas.addEventListener('pointerup', endDrag);
  el.canvas.addEventListener('pointercancel', endDrag);
  el.canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const f = Math.exp(e.deltaY * 0.0012);
    state.radius = B.Scalar.Clamp(state.radius * f, 24, 3000);
  }, { passive: false });
  el.canvas.addEventListener('dblclick', () => {
    state.target.copyFrom(state.home.target);
    state.radius = state.home.radius;
  });

  // pinch
  let pinch = null;
  el.canvas.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      pinch = Math.hypot(e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY);
    }
  }, { passive: true });
  el.canvas.addEventListener('touchmove', (e) => {
    if (pinch && e.touches.length === 2) {
      const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY);
      state.radius = B.Scalar.Clamp(state.radius * (pinch / Math.max(d, 1)), 24, 3000);
      pinch = d;
    }
  }, { passive: true });
  el.canvas.addEventListener('touchend', () => { pinch = null; }, { passive: true });

  // ---------------------------------------------------------------- ground
  const groundMat = new B.StandardMaterial('groundMat', scene);
  groundMat.diffuseColor = new B.Color3(0.285, 0.300, 0.275);
  groundMat.specularColor = B.Color3.Black();
  const ground = B.MeshBuilder.CreateGround('ground', { width: 1400, height: 1400, subdivisions: 2 }, scene);
  ground.material = groundMat;
  ground.receiveShadows = true;
  // A backdrop plane, not a floor: the map sits as low as -80 m, so anything
  // near ground level would rise above the terrain and hide it.
  // well below the deepest water (-206 m), or it caps the reservoir
  ground.position.y = -420;

  // ---------------------------------------------------------------- loader
  const MAT = new B.StandardMaterial('lodMat', scene);
  MAT.diffuseColor = new B.Color3(1, 1, 1);
  MAT.specularColor = new B.Color3(0.04, 0.04, 0.04);
  MAT.specularPower = 8;
  // keeps back-turned surfaces from going to pure black — reads as bounced light
  MAT.ambientColor = new B.Color3(0.56, 0.55, 0.51);
  // Open shells with mixed winding: culling punches holes, so keep it off.
  // twoSidedLighting is deliberately NOT used — it re-flips every normal and
  // turns the roofs black, because the stored normals are already correct.
  MAT.backFaceCulling = false;

  function buildMesh(name, buf, place, yaw) {
    // Two layouts on disk. 'ZL2\0' is the quantised one: positions as u16
    // normalised to the mesh's own bbox, normals as i8, colours as u8, and
    // u16 indices. The float32 layout is kept readable for older scenes.
    const quant = new Uint8Array(buf, 0, 4);
    const isV2 = quant[0] === 90 && quant[1] === 76 && quant[2] === 50 && quant[3] === 0;
    const head = new Uint32Array(buf, isV2 ? 4 : 0, 2);
    const nV = head[0], nT = head[1];

    const pos = new Float32Array(nV * 3);
    const nrm = new Float32Array(nV * 3);
    const colors = new Float32Array(nV * 4);
    let idx;

    if (isV2) {
      const bbox = new Float32Array(buf, 12, 6);
      const off = 36;
      const q = new Uint16Array(buf, off, nV * 3);
      const ni = new Int8Array(buf, off + nV * 6, nV * 3);
      const cu = new Uint8Array(buf, off + nV * 9, nV * 3);
      for (let i = 0; i < nV; i++) {
        for (let a = 0; a < 3; a++) {
          const k = i * 3 + a;
          pos[k] = bbox[a] + q[k] / 65535 * (bbox[a + 3] - bbox[a]);
          nrm[k] = ni[k] / 127;
          colors[i * 4 + a] = cu[k] / 255;
        }
        colors[i * 4 + 3] = 1;
      }
      const wide = nV > 65535;
      idx = wide
        ? new Uint32Array(buf, off + nV * 12, nT * 3)
        : new Uint16Array(buf, off + nV * 12, nT * 3);
    } else {
      const offPos = 8;
      const offNrm = offPos + nV * 12;
      const offCol = offNrm + nV * 12;
      pos.set(new Float32Array(buf, offPos, nV * 3));
      nrm.set(new Float32Array(buf, offNrm, nV * 3));
      const col4 = new Uint8Array(buf, offCol, nV * 4);
      for (let i = 0; i < nV * 4; i++) colors[i] = col4[i] / 255;
      idx = new Uint32Array(buf, offCol + nV * 4, nT * 3);
    }

    const mesh = new B.Mesh(name, scene);
    const vd = new B.VertexData();
    vd.positions = pos;
    vd.normals = nrm;
    vd.colors = colors;
    vd.indices = new Uint32Array(idx);
    vd.applyToMesh(mesh, false);
    mesh.material = MAT;
    mesh.position.set(place[0], place[1], place[2]);
    mesh.rotation.y = yaw * Math.PI / 180;
    mesh.receiveShadows = true;
    shadow.addShadowCaster(mesh);
    return mesh;
  }

  let tris = 0, meshes = 0, drawn = 0;
  const q = new URLSearchParams(location.search);
  const sceneUrl = q.get('scene') || 'data/group/scene.json';
  const base = sceneUrl.replace(/[^/]*$/, '');

  // ---------------------------------------------------------------- map mode
  // The whole map ships as ~1.3k unique meshes placed 17k times. One mesh per
  // unique asset plus a thin-instance matrix buffer per asset keeps the geometry
  // upload tiny: the same wall is uploaded once and drawn 536 times.
  const DEG = Math.PI / 180;

  function buildInstanced(name, buf, places) {
    const src = buildMesh(name, buf, [0, 0, 0], 0);
    src.rotation.y = 0;
    const m = new Float32Array(places.length * 16);
    const mat = new B.Matrix();
    const pos = new B.Vector3(), scl = new B.Vector3(), quat = new B.Quaternion();
    for (let i = 0; i < places.length; i++) {
      const p = places[i];
      // instance payload is (mesh, UE x, UE y, UE z, yaw, sx, sy, sz): the
      // renderer wants Y-up, so UE y becomes depth and UE z becomes height
      pos.set(p[1], p[3], p[2]);
      // UE yaw is about +Z; after swapping Y/Z the same turn runs the other way
      B.Quaternion.RotationAxisToRef(B.Axis.Y, -(p[4] || 0) * DEG, quat);
      // UE scale (x, y, z) becomes (x, z, y) once Z-up turns into Y-up
      scl.set(p[5], p[7], p[6]);
      B.Matrix.ComposeToRef(scl, quat, pos, mat);
      mat.copyToArray(m, i * 16);
    }
    src.thinInstanceSetBuffer('matrix', m, 16, false);
    src.thinInstanceRefreshBoundingInfo(false);
    return src;
  }

  function loadMap(data) {
    const byMesh = new Map();
    for (const p of data.instances) {
      let a = byMesh.get(p[0]);
      if (!a) byMesh.set(p[0], a = []);
      a.push(p);
    }
    // 1.3k files: firing them all at once trips the dev server, so keep a
    // small window in flight
    const queue = [];
    data.meshes.forEach((m, i) => {
      const places = byMesh.get(i);
      if (places) queue.push({ m, places });
    });
    const made = [];
    let cursor = 0;
    const worker = () => {
      const job = queue[cursor++];
      if (!job) return Promise.resolve();
      return fetch(base + 'm/' + job.m.file).then(r => r.arrayBuffer()).then(buf => {
        made.push(buildInstanced(job.m.name, buf, job.places));
        tris += job.m.tris;
        drawn += job.m.tris * job.places.length;
        meshes++;
        return worker();
      });
    };
    return Promise.all(Array.from({ length: 12 }, worker)).then(() => {
      // Once the Decorations tiles were given their real 64 m grid the map
      // collapsed into one contiguous 1.5 km block, so framing the whole
      // bounding box is now correct — the old "densest 100 m cell" hunt was
      // working around three clusters that only existed because of that bug.
      // The terrain, water and bank layers sit at the world origin and carry
      // absolute vertex positions, so including their (0,0) instance would
      // stretch the frame back to the origin. Framing is about the placed
      // objects, and those are everywhere except exactly at the origin.
      let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
      for (const p of data.instances) {
        if (p[1] === 0 && p[2] === 0) continue;
        x0 = Math.min(x0, p[1]); x1 = Math.max(x1, p[1]);
        z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]);
      }
      const span = Math.max(x1 - x0, z1 - z0, 120);
      state.target.set((x0 + x1) / 2, 0, (z0 + z1) / 2);
      state.home.target.copyFrom(state.target);
      state.radius = state.home.radius = B.Scalar.Clamp(span * 1.9, 60, 2900);
      ground.scaling.set(span / 700, 1, span / 700);
      ground.position.set(state.target.x, -420, state.target.z);
      el.stat.innerHTML = '<b>' + meshes + '</b> 网格 · <b>' + drawn.toLocaleString() +
        '</b> 实例面 · 唯一几何 <b>' + (tris / 1000).toFixed(1) + 'K</b>';
      el.loading.classList.add('done');
      applyUrlCamera();
      return made;
    });
  }

  function fit(all) {
    let min = new B.Vector3(1e9, 1e9, 1e9), max = new B.Vector3(-1e9, -1e9, -1e9);
    for (const m of all) {
      const bi = m.getBoundingInfo().boundingBox;
      min = B.Vector3.Minimize(min, bi.minimumWorld);
      max = B.Vector3.Maximize(max, bi.maximumWorld);
    }
    const c = min.add(max).scale(0.5);
    const span = Math.max(max.x - min.x, max.z - min.z, (max.y - min.y) * 1.6) * 1.12;
    state.target.set(c.x, min.y + (max.y - min.y) * 0.35, c.z);
    state.home.target.copyFrom(state.target);
    state.radius = B.Scalar.Clamp(span * 2.05 + 15, 22, 3000);
    state.home.radius = state.radius;
  }

  fetch(sceneUrl).then(r => r.json()).then(async (data) => {
    if (data.instances) return loadMap(data);
    const made = [];
    for (const p of data.parts) {
      const res = await fetch(base + p.file);
      const buf = await res.arrayBuffer();
      made.push(buildMesh(p.file.replace('.bin', ''), buf, p.place, p.yaw || 0));
      tris += p.tris;
      meshes++;
    }
    fit(made);
    applyUrlCamera();
    el.stat.innerHTML = '<b>' + meshes + '</b> 体 · <b>' + (tris / 1000).toFixed(1) + 'K</b> 三角面' +
      (data.stats ? ' · 原 <b>' + (data.stats.srcTris / 1000).toFixed(1) + 'K</b>' : '');
    el.loading.classList.add('done');
  }).catch(fail);

  // ---------------------------------------------------------------- loop
  let frames = 0, acc = 0;
  engine.runRenderLoop(() => {
    camera.alpha = state.alpha;
    camera.beta = state.beta;
    camera.radius = state.radius;
    camera.target.copyFrom(state.target);
    camera.setTarget(state.target);
    // keep the sun-shifted shadow frustum centred on the view target
    sun.position.set(state.target.x + 260, state.target.y + 330, state.target.z - 200);
    sun.shadowMinZ = 10;
    sun.shadowMaxZ = 1200;

    scene.render();
    acc += engine.getDeltaTime();
    frames++;
    if (acc > 500) {
      el.fps.textContent = Math.round(frames * 1000 / acc) + ' FPS';
      frames = 0; acc = 0;
    }
  });

  window.addEventListener('resize', () => engine.resize());
  window.__zerodam = { scene, camera, state, engine };
})();

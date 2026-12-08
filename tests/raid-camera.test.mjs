import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {
  zoomRaidCamera,
  outpostCameraRig,
  applyOutpostCamera,
} from "../public/raid-scene-3d.js";
import { outpostScale as S } from "../public/outpost-level.js";
// Test the shipped engine's real perspective and ray matrices.
const exports = {};
const sandbox = {
  module: { exports },
  exports,
  console,
  setTimeout,
  clearTimeout,
  performance,
  window: { addEventListener() {}, removeEventListener() {} },
};
vm.runInNewContext(
  fs.readFileSync("public/vendor/babylon/babylon.js", "utf8"),
  sandbox,
  { filename: "babylon-vendor" },
);
const B = exports,
  engine = new B.NullEngine({ renderWidth: 1600, renderHeight: 900 }),
  scene = new B.Scene(engine),
  camera = new B.FreeCamera("test", B.Vector3.Zero(), scene);
camera.minZ = 0.1;
camera.maxZ = 1300;
const view = {
  width: 1600,
  height: 900,
  zoom: 1600 / 950,
  offset: { x: 800 - 2048 * (1600 / 950), y: 450 - 2048 * (1600 / 950) },
};
const groundAt = (point, v) => {
  applyOutpostCamera(B, scene, camera, v);
  const ray = scene.createPickingRay(
      point.x,
      point.y,
      B.Matrix.Identity(),
      camera,
    ),
    d = ray.intersectsPlane(new B.Plane(0, 1, 0, 0));
  if (d === null) return null;
  const p = ray.origin.add(ray.direction.scale(d));
  return { x: p.x / S + 2048, y: 2048 - p.z / S };
};
test.after(() => engine.dispose());
test("实际透视相机锁定缩放仍以角色为画面中心", () => {
  const actor = { x: 1300, y: 2400 };
  for (const point of [
    { x: 0, y: 0 },
    { x: 1400, y: 820 },
  ])
    for (const factor of [0.2, 1.8, 20]) {
      const next = zoomRaidCamera(view, factor, point, {
        locked: true,
        actor,
        groundAt,
      });
      const center = groundAt({ x: 800, y: 450 }, next);
      assert(Math.abs(center.x - actor.x) < 0.02);
      assert(Math.abs(center.y - actor.y) < 0.02);
    }
});
test("透视与斜向镜头下，鼠标缩放前后地面交点不漂移", () => {
  for (const point of [
    { x: 0, y: 0 },
    { x: 800, y: 450 },
    { x: 1490, y: 810 },
  ])
    for (const factor of [0.001, 0.7, 1.2, 100]) {
      const before = groundAt(point, view),
        next = zoomRaidCamera(view, factor, point, { locked: false, groundAt }),
        after = groundAt(point, next);
      assert(before && after);
      assert(Math.abs(before.x - after.x) < 0.15);
      assert(Math.abs(before.y - after.y) < 0.15);
    }
});
test("真实投影矩阵让等尺寸物体近大远小，绝非正交投影", () => {
  applyOutpostCamera(B, scene, camera, view);
  assert.equal(camera.mode, B.Camera.PERSPECTIVE_CAMERA);
  const horizontal = new B.Vector3(
      camera.position.x,
      0,
      camera.position.z,
    ).normalize(),
    right = camera.getDirection(B.Axis.X);
  const project = (p) =>
    B.Vector3.Project(
      p,
      B.Matrix.Identity(),
      scene.getTransformMatrix(),
      camera.viewport.toGlobal(1600, 900),
    );
  const width = (p) =>
    Math.abs(
      project(p.add(right.scale(0.5))).x -
        project(p.subtract(right.scale(0.5))).x,
    );
  const near = width(horizontal.scale(20)),
    far = width(horizontal.scale(-20));
  assert(near > far * 1.3, "near=" + near + ", far=" + far);
});
test("移动和光学缩放不改变正常游玩的相机高度；总览也使用透视", () => {
  for (const x of [100, 2048, 3900])
    for (const zoom of [0.8, 2, 6]) {
      const v = {
        ...view,
        zoom,
        offset: { x: 800 - x * zoom, y: 450 - 1800 * zoom },
      };
      applyOutpostCamera(B, scene, camera, v);
      assert.equal(camera.position.y, outpostCameraRig.height);
      assert.equal(camera.mode, B.Camera.PERSPECTIVE_CAMERA);
    }
  applyOutpostCamera(B, scene, camera, { ...view, overview: true });
  assert.equal(camera.mode, B.Camera.PERSPECTIVE_CAMERA);
  assert.equal(camera.position.y, outpostCameraRig.overviewHeight);
});

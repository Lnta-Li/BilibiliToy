import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  createMotion,
  sampleMotion,
  visibleMotion,
} from "../public/raid-motion.js";
import {
  wireSnapshot,
  stateChanges,
  createRaidStreams,
} from "../raid-stream.mjs";
import { connectRaidStream } from "../public/raid-transport.js";
const rules = {
  meters: 4096,
  walk: 2,
  run: 5,
  runChance: 0.5,
  pauseChance: 0.2,
  pauseSeconds: 1.2,
};
const points = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 100 },
];
test("不同帧率和JSON重建后的移动计算一致", () => {
  const plan = createMotion(points, 1000, rules, 42),
    copy = JSON.parse(JSON.stringify(plan));
  for (let t = 1000; t < 100000; t += 137) {
    assert.deepEqual(sampleMotion(plan, t), sampleMotion(copy, t));
  }
});
test("客户端和服务端均不穿越拐角或超过速度上限", () => {
  const plan = createMotion(points, 0, { ...rules, pauseChance: 0 }, 42);
  let old = sampleMotion(plan, 0);
  for (let t = 16; t < 60000; t += 16) {
    const p = sampleMotion(plan, t);
    assert(p.y === 0 || p.x === 100);
    assert(Math.hypot(p.x - old.x, p.y - old.y) <= 5 * 0.016 + 0.00001);
    old = p;
  }
});
test("暂停计划可重复，负时间和结束时间均被夹紧", () => {
  const p = createMotion(points, 1000, { ...rules, pauseChance: 1 }, 99);
  assert.equal(sampleMotion(p, 900).x, 0);
  assert.equal(sampleMotion(p, 100000).x, 0);
  const moving = createMotion(points, 0, { ...rules, pauseChance: 0 }, 99);
  assert.equal(sampleMotion(moving, 1e6).done, true);
  assert.equal(sampleMotion(moving, 1e6).y, 100);
});
test("敌人同步仅包含300毫秒可见运动片段", () => {
  const p = createMotion(points, 0, rules, 50),
    visible = visibleMotion(p, 1000);
  assert.equal(visible.points.length, 2);
  assert.equal(visible.duration, 300);
  assert(!("seed" in visible));
  assert(!("walk" in visible));
});
function view(time = 1000) {
  const motion = createMotion(points, 1000, rules, 42),
    actor = { id: "self", team: 1, x: 0, y: 0, heading: 0, motion };
  return {
    phase: "active",
    id: "m",
    serverNow: time,
    remaining: (100000 - time) / 1000,
    rules: { ...rules, obstacles: [{ secret: true }] },
    me: actor,
    actors: [actor],
    events: [],
  };
}
test("连续移动不重复下发自身位置和完整规则", () => {
  const a = view(),
    b = view(1200);
  b.actors[0].x = 20;
  b.me = b.actors[0];
  assert.deepEqual(stateChanges(wireSnapshot(a), wireSnapshot(b)), {});
  assert(!("obstacles" in wireSnapshot(a).rules));
});
class Response extends EventEmitter {
  writableLength = 0;
  destroyed = false;
  packets = [];
  writeHead(status, headers) {
    this.status = status;
    this.headers = headers;
  }
  flushHeaders() {}
  write(p) {
    this.packets.push(p);
  }
  end() {
    this.destroyed = true;
    this.emit("close");
  }
}
test("推送初始快照、变更补丁、心跳和背压断开", () => {
  let time = 1000,
    v = view();
  const streams = createRaidStreams({ view: () => v }, { now: () => time }),
    res = new Response();
  streams.open("p", res);
  assert.equal(JSON.parse(res.packets[0].slice(6)).kind, "snapshot");
  time = 1500;
  streams.flush();
  assert.equal(res.packets.length, 1);
  v = { ...v, events: [{ id: "shot" }] };
  streams.flush();
  assert.equal(JSON.parse(res.packets[1].slice(6)).data.events[0].id, "shot");
  assert(!("rules" in JSON.parse(res.packets[1].slice(6)).data));
  time = 7000;
  streams.flush();
  assert.equal(res.packets.length, 3);
  res.writableLength = 300000;
  streams.flush();
  assert(res.destroyed);
  assert.equal(streams.metrics().active, 0);
});
test("分片SSE的UTF8解码与补丁合并", async () => {
  const encoder = new TextEncoder();
  let client;
  const states = [];
  let done;
  const complete = new Promise((r) => (done = r));
  const request = async () => new Response();
  const body = new ReadableStream({
    start(controller) {
      const bytes = encoder.encode(
        "data: " +
          JSON.stringify({
            kind: "snapshot",
            seq: 1,
            serverNow: 10,
            data: { phase: "queue", name: "中文" },
          }) +
          "\n\ndata: " +
          JSON.stringify({
            kind: "patch",
            seq: 2,
            serverNow: 20,
            data: { waiting: 3 },
          }) +
          "\n\n",
      );
      controller.enqueue(bytes.slice(0, 37));
      controller.enqueue(bytes.slice(37));
    },
  });
  client = connectRaidStream(
    async () => ({ ok: true, body }),
    (state) => {
      states.push(state);
      if (states.length === 2) {
        client.close();
        done();
      }
    },
    () => {},
  );
  await complete;
  assert.equal(states[1].name, "中文");
  assert.equal(states[1].waiting, 3);
  assert.equal(states[1].serverNow, 20);
});

test("建立连接超时后重试而不长期卡住", async () => {
  let client, done;
  const finished = new Promise((r) => (done = r));
  client = connectRaidStream(
    (path, { signal }) =>
      new Promise((resolve, reject) =>
        signal.addEventListener("abort", () => reject(Error("timeout")), {
          once: true,
        }),
      ),
    () => {},
    (status) => {
      if (status === "reconnecting") {
        client.close();
        done();
      }
    },
    { connectMs: 5, idleMs: 5, retryMs: 1 },
  );
  await finished;
});
test("已建立的连接失去心跳后自动重连", async () => {
  let client, done;
  const finished = new Promise((r) => (done = r));
  client = connectRaidStream(
    async (path, { signal }) => ({
      ok: true,
      body: new ReadableStream({
        start(controller) {
          signal.addEventListener(
            "abort",
            () => controller.error(Error("idle")),
            { once: true },
          );
        },
      }),
    }),
    () => {},
    (status) => {
      if (status === "reconnecting") {
        client.close();
        done();
      }
    },
    { connectMs: 100, idleMs: 5, retryMs: 1 },
  );
  await finished;
});

test("客户端持续锁定有效目标，避免逐发子弹或距离抖动重复发指令", async () => {
  const { chooseVisibleTarget } = await import("../public/raid-motion.js");
  const me = { x: 0, y: 0 },
    actors = [
      { id: "a", team: 2, x: 80, y: 0 },
      { id: "b", team: 2, x: 20, y: 0 },
    ],
    poses = new Map();
  assert.equal(chooseVisibleTarget(actors, poses, me, 1, 100, null).id, "b");
  assert.equal(chooseVisibleTarget(actors, poses, me, 1, 100, "a").id, "a");
  actors[0].x = 101;
  assert.equal(chooseVisibleTarget(actors, poses, me, 1, 100, "a").id, "b");
  assert.equal(chooseVisibleTarget(actors, poses, me, 1, 10, "b"), null);
});

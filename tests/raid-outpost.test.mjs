import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import { createRaids } from "../raids.mjs";
import { createInventory } from "../inventory.mjs";
import { outpostMap, outpostObstacles } from "../public/outpost-level.js";
import { blocked, findPath } from "../public/dam-navigation.js";
const dam = JSON.parse(fs.readFileSync("public/dam-map.json"));
function setup() {
  const db = new DatabaseSync(":memory:"),
    inventory = createInventory(db);
  let time = 1000000;
  let raids = createRaids(db, inventory, dam, {
    now: () => time,
    random: () => 0.3,
  });
  const read = () =>
    JSON.parse(
      db.prepare("SELECT data FROM raid_matches ORDER BY rowid DESC").get()
        .data,
    );
  return {
    db,
    inventory,
    read,
    get raids() {
      return raids;
    },
    advance(ms) {
      time += ms;
      raids.tick();
    },
    restore(m) {
      db.prepare("UPDATE raid_matches SET data=? WHERE id=?").run(
        JSON.stringify(m),
        m.id,
      );
      raids = createRaids(db, inventory, dam, {
        now: () => time,
        random: () => 0.3,
      });
    },
  };
}
test("三维试炼独立建局，不进入普通匹配池，点位不是出生图标", () => {
  const s = setup(),
    v = s.raids.start("trial", "试玩", true, "outpost-3d");
  assert.equal(v.phase, "active");
  assert.equal(v.level, "outpost-3d");
  assert.equal(s.read().actors.length, 3);
  assert.equal(s.read().boxes.length, 5);
  assert.equal(s.read().actors[0].x, 1120);
  assert.equal(v.rules.meters, 360);
  assert(!v.boxes.some((b) => b.icon === "csd"));
  const ordinary = s.raids.start("normal", "普通玩家", false, "inlet");
  assert.notEqual(v.id, ordinary.id);
  assert.equal(ordinary.level, "inlet");
  s.db.close();
});
test("全部出生、搜索、撤离点可通行，跨建筑路径从门口绕行", () => {
  const obstacles = outpostObstacles(),
    start = outpostMap.points[0];
  for (const q of outpostMap.points) {
    assert(!blocked(q, q, obstacles), q.id + " 位于墙体内");
    const path = findPath(start, q, obstacles);
    assert(path, q.id + " 不可达");
    assert(
      path.every((p, i) => !i || !blocked(path[i - 1], p, obstacles)),
      q.id + " 路线穿墙",
    );
  }
});
test("三维墙体遮住敌人并阻止自动和伪造开火", () => {
  const s = setup();
  s.raids.start("trial", "试玩", false, "outpost-3d");
  const m = s.read(),
    [a, b, c] = m.actors;
  Object.assign(a, { x: 1250, y: 1300 });
  Object.assign(b, { x: 1500, y: 1300, nextDecision: 1e20 });
  c.outcome = "success";
  s.restore(m);
  assert.equal(s.raids.view("trial").actors.length, 1);
  assert.throws(() =>
    s.raids.command("trial", {
      kind: "fire",
      id: b.id,
      hit: true,
      damage: 999,
    }),
  );
  s.advance(2000);
  assert.equal(s.raids.view("trial").me.hp, 100);
  assert.equal(s.read().events.length, 0);
  s.db.close();
});
test("开阔处真实交火、击杀死亡盒与失败结算", () => {
  const s = setup();
  s.raids.start("trial", "试玩", false, "outpost-3d");
  const m = s.read(),
    [a, b, c] = m.actors;
  Object.assign(a, { x: 2200, y: 3200 });
  Object.assign(b, { x: 2400, y: 3200, hp: 1, nextDecision: 1e20 });
  c.outcome = "success";
  m.rules.hitChance = 1;
  s.restore(m);
  s.advance(1300);
  assert.equal(s.raids.view("trial").actors.length, 1);
  assert(s.read().boxes.some((q) => q.name.includes("战利品")));
  assert(s.read().events.some((e) => e.hit && e.killed));
  s.raids.command("trial", { kind: "abandon" });
  assert.equal(s.raids.view("trial").result.outcome, "failed");
  assert(!s.inventory.raidLocked("trial"));
  s.db.close();
});
test("真实指令走到营房搜索，再走到河岸并完成10秒撤离", () => {
  const s = setup();
  s.raids.start("trial", "试玩", false, "outpost-3d");
  const m = s.read();
  for (const a of m.actors) if (a.bot) a.outcome = "success";
  m.rules.pauseChance = 0;
  s.restore(m);
  s.raids.command("trial", { kind: "point", id: "outpost-safe" });
  for (let n = 0; n < 500 && !s.raids.view("trial").openBox; n++)
    s.advance(250);
  assert.equal(s.raids.view("trial").openBox, "outpost-safe");
  const bag = s.raids.bag("trial");
  assert(bag.state.items.length >= 1 && bag.state.items.length <= 5);
  s.raids.command("trial", { kind: "closeBox" });
  s.raids.command("trial", { kind: "point", id: "outpost-exit" });
  for (let n = 0; n < 1000 && s.raids.view("trial").phase === "active"; n++)
    s.advance(250);
  const result = s.raids.view("trial");
  assert.equal(result.result?.outcome, "success");
  assert(!s.inventory.raidLocked("trial"));
  s.db.close();
});

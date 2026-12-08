// One shared ground plan: server navigation, sight lines and client geometry.
export const outpostScale = 360 / 4096;
const rect = (x, y, w, h) => ({
  closed: true,
  points: [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ],
});
export const outpostBuildings = [
  {
    name: "河岸仓库",
    x: 1350,
    y: 1050,
    w: 820,
    h: 650,
    height: 7,
    color: "#7a8982",
  },
  {
    name: "值守营房",
    x: 720,
    y: 2380,
    w: 650,
    h: 530,
    height: 5,
    color: "#a99c82",
  },
  {
    name: "机电室",
    x: 2700,
    y: 1860,
    w: 490,
    h: 520,
    height: 5.5,
    color: "#8c9b91",
  },
];
export const outpostSolids = [
  {
    x: 1690,
    y: 2190,
    w: 420,
    h: 140,
    height: 2.8,
    color: "#536a60",
    kind: "container",
  },
  {
    x: 2250,
    y: 2650,
    w: 400,
    h: 145,
    height: 2.8,
    color: "#aa7655",
    kind: "container",
  },
  {
    x: 2320,
    y: 1190,
    w: 130,
    h: 270,
    height: 1.8,
    color: "#b2a184",
    kind: "sandbag",
  },
  {
    x: 1450,
    y: 1850,
    w: 240,
    h: 90,
    height: 1.7,
    color: "#b2a184",
    kind: "sandbag",
  },
];
export const outpostTrees = [
  [620, 2110],
  [650, 2190],
  [1510, 3370],
  [1640, 3460],
  [1780, 3400],
  [3260, 2540],
  [3370, 2600],
  [3290, 2740],
  [2470, 650],
  [2610, 690],
  [1060, 1840],
  [1180, 1930],
  [2670, 2410],
  [2790, 2530],
];
export function outpostObstacles() {
  const walls = [];
  for (const b of outpostBuildings) {
    const { x, y, w, h } = b,
      t = 22,
      door = 120;
    walls.push(
      rect(x, y, w, t),
      rect(x, y, t, h),
      rect(x + w - t, y, t, h),
      rect(x, y + h - t, (w - door) / 2, t),
      rect(x + (w + door) / 2, y + h - t, (w - door) / 2, t),
    );
  }
  for (const b of outpostSolids) walls.push(rect(b.x, b.y, b.w, b.h));
  for (const [x, y] of outpostTrees) walls.push(rect(x - 10, y - 10, 20, 20));
  // River and map boundary are physical barriers, not visual-only obstacles.
  walls.push(
    rect(3530, 0, 566, 4096),
    rect(0, 0, 4096, 130),
    rect(0, 0, 130, 4096),
    rect(0, 3966, 4096, 130),
  );
  return walls;
}
const point = (id, name, icon, x, y, extra = {}) => ({
  id,
  name,
  icon,
  x,
  y,
  ...extra,
});
export const outpostMap = {
  id: "outpost-3d",
  name: "河岸前哨",
  unavailableIcons: [],
  regions: [{ name: "军营", x: 1040, y: 2600 }],
  points: [
    point("outpost-player", "西南入口", "csd", 1120, 3170, { type: "spawn" }),
    point("outpost-guard-1", "仓库巡逻", "csd", 2450, 850, { type: "spawn" }),
    point("outpost-guard-2", "河岸巡逻", "csd", 2940, 1450, { type: "spawn" }),
    point("outpost-safe", "营房保险箱", "bxx", 1060, 2610),
    point("outpost-crate-1", "仓库物资箱", "dwqx", 1740, 1380),
    point("outpost-crate-2", "营地工具箱", "gjg", 1590, 2600),
    point("outpost-crate-3", "机电室储物柜", "cwg", 2930, 2100),
    point("outpost-crate-4", "补给箱", "dwqx", 2530, 3060),
    point("outpost-exit", "河岸接应点", "cgcld", 3290, 3360, {
      type: "retreat",
      source: { x: 0 },
      allSides: true,
    }),
  ],
};

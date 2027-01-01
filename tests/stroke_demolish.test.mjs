// 拆除与曲线笔画：拖拽修出的路登记为 roadStrokes（连续带状网格）；拆除某格后
// 笔画网格必须把该格「断开」——不能把已拆掉的格继续画回来（快速路/普通路同理）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { City } from '../src/sim/City.js';
import { GRID, R_ARTERIAL, R_HIGHWAY, ROAD_DEF } from '../src/sim/constants.js';
import { WorldView } from '../src/render/WorldView.js';
import { polylineCells } from '../src/sim/roadtools.js';

const I = (x, y) => y * GRID + x;

function flatCity(seed = 1) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.freeMode = true;
  c.money = 9e9;
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
    const i = I(x, y);
    if (c._mapOwned(i)) { c.terrain[i] = 0; c.hgt[i] = 0.4; }
  }
  c._gradeNat = null; c._gradeDelta = null; c._gradeIdx = null;
  return c;
}

/** 只构造渲染层的笔画部分（无需浏览器 renderer） */
function strokeWorld(city) {
  const w = Object.create(WorldView.prototype);
  w.scene = new THREE.Scene();
  w.city = city;
  w._time = 0;
  w._simT = 0;
  w._hover = -1;
  w._selected = -1;
  w._dirty = {};
  w._initRoads();
  w._roadColorMode = 0;
  w.strokeGroup = new THREE.Group();
  w.scene.add(w.strokeGroup);
  w._strokeObjs = [];
  return w;
}

/** 每条笔画网格在格坐标 x 上的覆盖范围（格心坐标） */
function strokeXRange(w) {
  w._rebuildStrokes(true);
  return w._strokeObjs.map((o) => {
    o.mesh.geometry.computeBoundingBox();
    const b = o.mesh.geometry.boundingBox;
    return [b.min.x / 8 + 127.5, b.max.x / 8 + 127.5];
  });
}

test('直线拖拽笔画（pts 只有两个端点）：拆掉中间一格 → 笔画网格在该格断开，不再画回来', () => {
  const c = flatCity(1);
  // 复刻 App 直线拖拽：pts 只有起止两点
  const pts = [{ x: 10, y: 24 }, { x: 30, y: 24 }];
  const cells = [];
  for (let x = 10; x <= 30; x++) { cells.push([x, 24]); c.setRoad(x, 24, R_ARTERIAL); }
  c.addStroke(R_ARTERIAL, pts, cells);
  c.dirty.graph = true;
  c._rebuildGraph();
  const w = strokeWorld(c);
  let rng = strokeXRange(w);
  assert.equal(rng.length, 1, '整条直线笔画 = 1 条带');
  assert.ok(rng[0][0] <= 10.05 && rng[0][1] >= 29.95, `应覆盖 10..30（实际 ${rng[0]}）`);

  // 拆除中段 18..22
  for (const x of [18, 19, 20, 21, 22]) c.setRoad(x, 24, 0);
  c.dirty.graph = true;
  c._rebuildGraph();
  rng = strokeXRange(w);
  assert.equal(rng.length, 2, '拆掉中段后应断成两条带');
  rng.sort((a, b) => a[0] - b[0]);
  // 左段不得越过 18 格中心；右段不得早于 22 格中心（被拆掉的格不画）
  assert.ok(rng[0][0] <= 10.05 && rng[0][1] <= 18.0 + 1e-6, `左段应止于 18 格前（实际 ${rng[0]}）`);
  assert.ok(rng[1][0] >= 22.0 - 1e-6 && rng[1][1] >= 29.95, `右段应从 22 格起（实际 ${rng[1]}）`);
  // 被拆掉的格确实没有任何笔画覆盖
  for (let x = 19; x <= 21; x++) {
    for (const [a, b] of rng) assert.ok(!(x > a + 0.4 && x < b - 0.4), `被拆格 ${x} 不应被笔画覆盖（段 ${a}..${b}）`);
  }
});

test('拆掉一格后该格从 roadStrokes.cells 摘掉、roadStroke 标记清零（数据层）', () => {
  const c = flatCity(2);
  const pts = [{ x: 10, y: 24 }, { x: 30, y: 24 }];
  const cells = [];
  for (let x = 10; x <= 30; x++) { cells.push([x, 24]); c.setRoad(x, 24, R_ARTERIAL); }
  c.addStroke(R_ARTERIAL, pts, cells);
  c.setRoad(20, 24, 0);
  assert.equal(c.road[I(20, 24)], 0, '道路格应清空');
  assert.equal(c.roadStroke[I(20, 24)], 0, '笔画标记应清零');
  assert.ok(!c.roadStrokes[0].cells.some(([x, y]) => x === 20 && y === 24), 'cells 里应摘掉该格');
  assert.equal(c.roadStrokes[0].cells.length, 20, '其余 20 格保留');
});

test('快速路（id 8）从拖拽笔画中拆除：不残留可见路面（专用回归：用户报的「快速路拆不掉」）', () => {
  const c = flatCity(3);
  const pts = [{ x: 10, y: 24 }, { x: 30, y: 24 }];
  const cells = [];
  for (let x = 10; x <= 30; x++) { cells.push([x, 24]); c.setRoad(x, 24, ROAD_DEF[8].id); }
  c.addStroke(8, pts, cells);
  c.dirty.graph = true;
  c._rebuildGraph();
  const w = strokeWorld(c);
  // 逐格点拆（模拟用户用拆除工具一格格点）
  for (const x of [15, 20, 25]) { c.setRoad(x, 24, 0); c.dirty.graph = true; c._rebuildGraph(); }
  const rng = strokeXRange(w);
  assert.ok(rng.length >= 3, `拆 3 个点后应至少断成 3 段（实际 ${rng.length} 段）`);
  for (const x of [15, 20, 25]) {
    for (const [a, b] of rng) assert.ok(!(x > a + 0.4 && x < b - 0.4), `被拆格 ${x} 不应仍被路面覆盖（段 ${a}..${b}）`);
  }
  // 把整条拆完 → 不应剩任何笔画网格
  for (let x = 10; x <= 30; x++) c.setRoad(x, 24, 0);
  c.dirty.graph = true;
  c._rebuildGraph();
  const rng2 = strokeXRange(w);
  assert.equal(rng2.length, 0, '全部拆完后不应再有任何笔画路面');
});

test('曲线笔画（弧线采样多段）：拆掉中间一段也能正确断开', async () => {
  const c = flatCity(4);
  // 造一条弧线采样（pts 多点）
  const pts = [];
  for (let k = 0; k <= 24; k++) { const t = k / 24; pts.push([10 + 16 * t, 24 + Math.sin(t * Math.PI) * 6]); }
  const cells = polylineCells(pts.map(([x, y]) => ({ x, y })));
  for (const [x, y] of cells) c.setRoad(x, y, R_ARTERIAL);
  c.addStroke(R_ARTERIAL, pts.map(([x, y]) => ({ x, y })), cells);
  c.dirty.graph = true;
  c._rebuildGraph();
  const w = strokeWorld(c);
  const before = strokeXRange(w);
  assert.ok(before.length >= 1, '弧线应画成带状网格');
  // 拆掉弧线中点附近 2 格
  const mid = cells[Math.floor(cells.length / 2)];
  const mid2 = cells[Math.min(cells.length - 1, Math.floor(cells.length / 2) + 1)];
  c.setRoad(mid[0], mid[1], 0);
  c.setRoad(mid2[0], mid2[1], 0);
  c.dirty.graph = true;
  c._rebuildGraph();
  const after = strokeXRange(w);
  assert.ok(after.length >= 2, `弧线拆掉中间后应断成多段（实际 ${after.length} 段）`);
  const totalBefore = before.reduce((s, r) => s + (r[1] - r[0]), 0);
  const totalAfter = after.reduce((s, r) => s + (r[1] - r[0]), 0);
  assert.ok(totalAfter < totalBefore, '拆掉后剩余路面覆盖长度应减少');
});

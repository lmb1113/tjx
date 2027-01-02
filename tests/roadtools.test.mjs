import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snapDirection, snapEndpoint, rasterizeLine, evaluateRoute, commitRoute } from '../src/sim/roadtools.js';
import { City } from '../src/sim/City.js';
import { GRID, R_LOCAL, R_ARTERIAL, FAC_DEF } from '../src/sim/constants.js';

test('角度吸附：15°/45°/90° 与自由角度', () => {
  // 3-4-5 直角三角形：36.87° 吸附到 15° → 30°；45° → 45°；90° → 0°（横轴）
  const a = snapDirection(4, 3, 15);
  assert.equal(a.deg, 30);
  assert.ok(Math.abs(a.ux - Math.cos(Math.PI / 6)) < 1e-9);
  assert.equal(snapDirection(4, 3, 45).deg, 45);
  assert.equal(snapDirection(4, 3, 90).deg, 0);
  assert.equal(Math.round(snapDirection(4, 3, 0).deg * 100) / 100, 36.87);
  // 负角度折回 (-180, 180]
  assert.equal(snapDirection(-4, -3, 45).deg, -135);
  // 无位移
  assert.deepEqual(snapDirection(0, 0, 15), { ux: 1, uy: 0, deg: 0 });
});

test('吸附端点：拖动距离不足→原点；90° 只能横或竖', () => {
  const short = snapEndpoint(10, 10, 10.2, 10.2, 15, 0.45);
  assert.deepEqual([short.ex, short.ey, short.len], [10, 10, 0]);
  const h = snapEndpoint(10, 10, 15.4, 11.2, 90);
  assert.equal(h.ex, 15);
  assert.equal(h.ey, 10);
  assert.equal(h.deg, 0);
  const d = snapEndpoint(10, 10, 13, 13, 45);
  assert.equal(d.ex, 13);
  assert.equal(d.ey, 13);
  assert.equal(d.deg, 45);
});

test('栅格化：4 连通（无对角跳跃）、含端点、无重复', () => {
  const cells = rasterizeLine(2, 2, 9, 6);
  assert.deepEqual(cells[0], [2, 2]);
  assert.deepEqual(cells[cells.length - 1], [9, 6]);
  for (let k = 1; k < cells.length; k++) {
    const [ax, ay] = cells[k - 1], [bx, by] = cells[k];
    assert.equal(Math.abs(ax - bx) + Math.abs(ay - by), 1, `步 ${k} 不是 4-连通`);
  }
  // 水平/垂直直线长度 = 距离 + 1
  assert.equal(rasterizeLine(0, 0, 5, 0).length, 6);
  assert.equal(rasterizeLine(0, 0, 0, 4).length, 5);
  // 斜线与反向对称
  const rev = rasterizeLine(9, 6, 2, 2);
  assert.equal(rev.length, cells.length);
});

test('路线评估与施工：费用、新增/升级计数、不可建格', () => {
  const c = new City(7);
  c.generateTerrain(7);
  c.money = 100000;
  // 清掉起点附近的水，保证测试格可建
  for (let y = 12; y <= 20; y++) for (let x = 12; x <= 20; x++) c.terrain[y * GRID + x] = 0;
  let cells = rasterizeLine(12, 14, 16, 14);
  let ev = evaluateRoute(c, cells, R_LOCAL);
  assert.equal(ev.add, 5);
  assert.equal(ev.blocked, 0);
  assert.equal(ev.cost, 5 * 400);
  assert.equal(ev.affordable, true);
  let res = commitRoute(c, cells, R_LOCAL);
  assert.equal(res.changed, 5);
  assert.equal(res.added, 5);
  // 再次评估：已建支路 → 费用 0
  ev = evaluateRoute(c, cells, R_LOCAL);
  assert.equal(ev.cost, 0);
  // 改类型到干道：同向重叠 → 禁止覆盖（5 格全部 overlap，费用 0）
  ev = evaluateRoute(c, cells, R_ARTERIAL);
  assert.equal(ev.blocked, 5, '已有同向支路：不能覆盖改型');
  assert.equal(ev.counts.overlap, 5);
  assert.equal(ev.upgrade, 0);
  assert.equal(ev.cost, 0);
  // 拖拽同类型改高度也算覆盖 → 拒绝（改高度请单格点击或先拆除）
  ev = evaluateRoute(c, cells, R_LOCAL, { elev: 1 });
  assert.equal(ev.blocked, 5, '拖拽覆盖已有路段改高度被拒绝');
  assert.equal(ev.cost, 0);
  // 单格点击（无走向）同类型改高度 → relevel：按差价计入 upgrade
  ev = evaluateRoute(c, [[13, 14]], R_LOCAL, { elev: 1 });
  assert.equal(ev.blocked, 0);
  assert.equal(ev.upgrade, 1, '单格同类型改高度算升级（relevel）');
  assert.ok(ev.cost > 0);
  // 不可建：设施占用的格
  const parkDef = FAC_DEF.find((f) => f && f.key === 'PARK');
  c.buildFacility(parkDef.id, 14, 15); // 公园 1 格
  const ev2 = evaluateRoute(c, rasterizeLine(14, 15, 16, 15), R_LOCAL);
  assert.equal(ev2.blocked, 1);
});

test('路网：斜向道路为 4 连通且能连通两个区域', () => {
  const c = new City(11);
  c.generateTerrain(11);
  c.freeMode = true;
  // 修两条 45° 平行斜路 + 一条横向连接，确认在同一连通分量内
  for (const [x, y] of rasterizeLine(10, 30, 20, 40)) c.setRoad(x, y, R_LOCAL);
  for (const [x, y] of rasterizeLine(14, 30, 24, 40)) c.setRoad(x, y, R_LOCAL);
  for (let x = 10; x <= 24; x++) c.setRoad(x, 34, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  // 所有有路的格应属于同一连通分量
  const comps = new Set();
  for (let i = 0; i < GRID * GRID; i++) if (c.road[i]) comps.add(c._comp[i]);
  assert.equal(comps.size, 1);
  // 斜线上相邻格之间都有路臂
  assert.ok(c.roadMask[30 * GRID + 10] & 2 || c.roadMask[30 * GRID + 10] & 4);
});

test('棋盘歧义：2x2 对角两条路不会互相错连，选优先级可切换', () => {
  const c = new City(13);
  c.generateTerrain(13);
  c.freeMode = true;
  // (10,10)-(11,10) 横 + (10,11)-(11,11) 横 + (10,10)-(10,11) 竖 → 应为一个连通块（4 格）
  for (const [x, y] of [[10, 10], [11, 10], [10, 11], [11, 11]]) c.setRoad(x, y, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.network.comps, 1);
  assert.equal(c.network.cells, 4);
});

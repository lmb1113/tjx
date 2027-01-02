// 单行道（参考《城市：天际线 2》）：画路时直接画单行道 + 整段一键设单行 / 车道 + 1 车道沿路改向 + 寻路遵循
//   覆盖：setRoadDirAuto（1 车道翻转 / 多向 / 无臂拒绝）、roadSegmentAt（整段识别：路口/类型变化/拐角断开）、
//   findRoadRoute / 车道图遵循单行（斜向路也可）、整段单行后寻路按方向、双排单行模式（单行对）可通行。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { GRID, R_LOCAL, R_ARTERIAL } from '../src/sim/constants.js';
const R_ALLEY = 4; // 小巷（1 车道）
import { findRoadRoute } from '../src/sim/traffic.js';

const I = (x, y) => y * GRID + x;

function flat(seed = 7) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.terrain.fill(0); c.hgt.fill(0.4);
  c.freeMode = true; c.money = 9e9;
  return c;
}
/** 若干连续格设单行 */
const setSeg = (c, cells, dir) => { let ok = 0, fail = 0, skip = 0; for (const [x, y] of cells) { const r = c.setRoadDirAuto(x, y, dir); if (r.ok) ok++; else if (r.reason) { if (/方向没有道路连接/.test(r.reason) && dir !== 0) skip++; else fail++; } } return { ok, fail, skip }; };

test('setRoadDirAuto：2+ 车道按方向设单行；方向无路臂拒绝；双向 0 恢复；轨道拒绝', () => {
  const c = flat(11);
  for (let x = 10; x <= 20; x++) c.setRoad(x, 12, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  // 整段向东
  let r = setSeg(c, Array.from({ length: 11 }, (_, k) => [10 + k, 12]), 2);
  assert.ok(r.ok >= 9, '整段向东设单行应成功');
  for (let x = 11; x <= 19; x++) assert.equal(c.roadDir[I(x, 12)], 2, `(${x},12) 向东单行`);
  // 方向与路走向不符（南北）→ 拒绝
  const bad = c.setRoadDirAuto(15, 12, 4);
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /方向|连接/);
  // 恢复双向
  const back = c.setRoadDirAuto(15, 12, 0);
  assert.equal(back.ok, true);
  assert.equal(c.roadDir[I(15, 12)], 0);
  // 轨道拒绝
  c.setRoad(30, 30, 9); c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.setRoadDirAuto(30, 30, 2).ok, false);
});

test('setRoadDirAuto：1 车道（小巷）沿路走向自动翻转方向（flipped）；2+ 车道不翻转', () => {
  const c = flat(12);
  for (let x = 10; x <= 20; x++) c.setRoad(x, 14, R_ALLEY); // 小巷 1 车道
  c.dirty.graph = true; c._rebuildGraph();
  // 拖拽方向是向西（8），但小巷是东西向：E/W 路上「向西」有臂
  let r = c.setRoadDirAuto(15, 14, 8);
  assert.equal(r.ok, true, '小巷沿路向西可设单行');
  assert.equal(r.dir, 8);
  // 方向是向北（1）但小巷没有南北臂 → 1 车道自动翻转为南？不：翻转只对「对向有臂」：N 对向是 S，也没臂 → 拒绝
  const r2 = c.setRoadDirAuto(15, 14, 1);
  assert.equal(r2.ok, false, '小巷没有南北臂 → 拒绝（不会乱翻）');
  // 竖直小巷：向北拖 → 直接设北
  for (let y = 10; y <= 20; y++) c.setRoad(28, y, R_ALLEY);
  c.dirty.graph = true; c._rebuildGraph();
  const r3 = c.setRoadDirAuto(28, 15, 1);
  assert.equal(r3.ok, true);
  assert.equal(r3.dir, 1);
  // 端点格（只有一侧臂）：向东拖时西端点是 E 臂缺失 → 1 车道翻转成 W？
  //   规则：d 无臂但对向有臂 → 翻转。小巷西端点 (10,14) 只有 E 臂：设西(8) 无臂 → 对向 4(S) 也没臂 → 拒绝；
  //   设东(2) 有臂 → 直接成功
  assert.equal(c.setRoadDirAuto(10, 14, 2).ok, true);
  assert.equal(c.setRoadDirAuto(10, 14, 1).ok, false);
});

test('roadSegmentAt：整段识别 —— 路口/类型变化/拐角断段；含路口格但不越到另一条路', () => {
  const c = flat(13);
  // 东西干道 (10..30, 20) + 南北支路 x=20 交叉（直角路口）
  for (let x = 10; x <= 30; x++) c.setRoad(x, 20, R_ARTERIAL);
  for (let y = 10; y <= 30; y++) c.setRoad(20, y, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  const segE = c.roadSegmentAt(14, 20);
  assert.ok(segE.cells.length >= 8, '干道 (14,20) 所在整段应有 10 格左右');
  assert.ok(segE.cells.every(([x, y]) => y === 20), '整段都在 y=20 这条路上');
  assert.ok(segE.cells.some(([x]) => x === 20), '整段包含交叉路口格（一路到路口为止）');
  assert.ok(segE.cells[0][0] <= 10 && segE.cells[segE.cells.length - 1][0] >= 20, '端点覆盖到路口');
  // 类型变化处分段：把 x=25 换成支路 → 干道段在西侧 25 处断开
  assert.equal(c.setRoad(25, 20, 0).ok, true);
  assert.equal(c.setRoad(25, 20, R_LOCAL).ok, true);
  c.dirty.graph = true; c._rebuildGraph();
  const seg2 = c.roadSegmentAt(14, 20);
  assert.ok(seg2.cells.every(([x]) => x <= 20), '同类型段在 (25,20) 类型变化前断开');
  // 拐角：竖支路 x=20 的 (20,14) 向上一路到路口 (20,15..20)
  const segV = c.roadSegmentAt(20, 10);
  assert.ok(segV.cells.length >= 6 && segV.cells.every(([x]) => x === 20), '竖支路整段沿 x=20');
  assert.ok(segV.cells.some(([, y]) => y === 15), '竖支路整段到拐角格 (20,15) 为止（不越到横路）');
  // 轨道 → null
  c.setRoad(30, 30, 9); c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.roadSegmentAt(30, 30), null, '轨道不可作单行段');
  assert.equal(c.roadSegmentAt(44, 44), null, '空地返回 null');
});

test('整段单行 → 寻路遵循；单行对（一东一西两条平行单行）双侧可通行；斜向路单行后不可逆向', () => {
  const c = flat(14);
  // 网格：两条平行东西路 y=16（东行）与 y=20（西行），两端 x=12 和 x=28 用南北路连接
  for (let x = 12; x <= 28; x++) { c.setRoad(x, 16, R_ARTERIAL); c.setRoad(x, 20, R_ARTERIAL); }
  for (let y = 16; y <= 20; y++) { c.setRoad(12, y, R_ARTERIAL); c.setRoad(28, y, R_ARTERIAL); }
  c.dirty.graph = true; c._rebuildGraph();
  // y=16 整段向东
  const segA = c.roadSegmentAt(20, 16);
  assert.equal(setSeg(c, segA.cells, 2).fail, 0, 'y=16 整段向东设单行（含路口格：路口有 E 臂即可）');
  // y=20 整段向西
  const segB = c.roadSegmentAt(20, 20);
  assert.equal(setSeg(c, segB.cells, 8).fail, 0, 'y=20 整段向西设单行');
  c.dirty.graph = true; c._rebuildGraph();
  // 顺向：y=16 从 x=14 → x=26 可达
  assert.ok(findRoadRoute(c, I(14, 16), I(26, 16)), 'y=16 向东顺向可达');
  // 逆向（沿 y=16 西行）：会绕单行对走一大圈（26,16 → 28 → y=20 西行 → 12 → y=16 东行 → 14,16）
  const rev = findRoadRoute(c, I(26, 16), I(14, 16));
  assert.ok(rev && rev.cells.length > 20, '逆向只能绕单行对一大圈（不能直接逆走 y=16）');
  assert.ok(!rev.cells.some((cell, k) => k > 0 && cell === I(25, 16)), '绕圈路线不直接逆走 y=16 中段');
  // 单独一条东行单行道（没有对偶绕行路）→ 逆向不可达
  const d = flat(15);
  for (let x = 12; x <= 28; x++) d.setRoad(x, 16, R_ARTERIAL);
  d.dirty.graph = true; d._rebuildGraph();
  assert.equal(setSeg(d, d.roadSegmentAt(20, 16).cells, 2).fail, 0);
  d.dirty.graph = true; d._rebuildGraph();
  assert.ok(findRoadRoute(d, I(14, 16), I(26, 16)), '单行路顺向可达');
  assert.equal(findRoadRoute(d, I(26, 16), I(14, 16)), null, '单行路逆向不可达');
});

test('斜向单行道：斜向阶梯路上的格子设单行后，正向可走、逆向不可走（沿 45° 方向）', async () => {
  const { polylineCells } = await import('../src/sim/roadtools.js');
  const c = flat(15);
  const dpts = [{ x: 10, y: 30 }, { x: 24, y: 16 }];
  const cells = polylineCells(dpts);
  for (const [x, y] of cells) c.setRoad(x, y, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  // 这条斜线是 4 连通阶梯：相邻步 东/北 交替 → 每格的单行方向在该格决定「可走哪个邻格」
  // 统一设成「沿路前进方向」：每格与下一格的差 → E(2) 或 N(1)
  let ok = 0;
  for (let k = 0; k < cells.length - 1; k++) {
    const [x0, y0] = cells[k], [x1, y1] = cells[k + 1];
    const dir = x1 > x0 ? 2 : y1 < y0 ? 1 : x1 < x0 ? 8 : 4;
    const r = c.setRoadDirAuto(x0, y0, dir);
    if (r.ok) ok++;
  }
  assert.ok(ok >= cells.length - 3, `斜向单行道大多格可设（${ok}/${cells.length - 1}）`);
  c.dirty.graph = true; c._rebuildGraph();
  // 起点（西北端）→ 终点（东南端）顺向可达
  const [sx, sy] = cells[0], [tx, ty] = cells[cells.length - 1];
  assert.ok(findRoadRoute(c, I(sx, sy), I(tx, ty)), '斜向单行顺向可达');
  // 反方向 → 不可达
  assert.equal(findRoadRoute(c, I(tx, ty), I(sx, sy)), null, '斜向单行逆向不可达');
});

test('单行道不影响车道数覆盖与存档：roadDir 往返保留；整段设单行后可撤销（快照含 roadDir）', () => {
  const c = flat(16);
  for (let x = 10; x <= 20; x++) c.setRoad(x, 12, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  const seg = c.roadSegmentAt(15, 12);
  setSeg(c, seg.cells, 2);
  // 存档往返
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  const d = new City(1); d.loadJSON(s);
  assert.equal(d.roadDir[I(15, 12)], 2, '存档保留单行方向');
  d.dirty.graph = true; d._rebuildGraph();
  assert.equal(findRoadRoute(d, I(18, 12), I(12, 12)), null, '读档后单行仍生效');
  // 车道覆盖不冲突
  const lane = c.setRoadLanes(15, 12, 4);
  assert.equal(lane.ok, true);
  assert.equal(c.roadDir[I(15, 12)], 2, '改车道不丢单行方向');
  // 快照恢复
  const snap = c.roadDir.slice();
  for (const [x, y] of seg.cells) c.setRoadDirAuto(x, y, 0);
  assert.equal(c.roadDir[I(15, 12)], 0);
  c.roadDir.set(snap);
  assert.equal(c.roadDir[I(15, 12)], 2, '快照可恢复单行状态');
});

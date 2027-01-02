// 道路不能覆盖（参考《城市：天际线》）：已有道路不能被另一种等级/高度直接盖掉；
//   · 同向重叠（拖拽/点击）→ 拒绝（保留旧路、不扣钱）
//   · 垂直交叉 → 只接通成路口（保留旧路等级、不收费）
//   · 新高架垂直跨过地面路 → 自动成双层交叉格（地面保留 + 桥面层 over，互不连通）
//   · 新地面路垂直穿过高架 → 旧高架转入桥面层，新地面路铺在下面
//   · 同类型单格点击改高度（relevel）仍允许，按差价结算
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { GRID, R_LOCAL, R_ARTERIAL, R_HIGHWAY, ROAD_DEF, roadElevCost } from '../src/sim/constants.js';
import { commitRoute, evaluateRoute } from '../src/sim/roadtools.js';
import { planRoadCell, existingRoadAxis, routeAxes, isDual } from '../src/sim/overpass.js';
import { findRoadRoute } from '../src/sim/traffic.js';
import { analyzeRoadNet, analyzeOverNet, KIND } from '../src/render/roadmarks.js';
import { buildOverSurface } from '../src/render/roadgeom.js';

const I = (x, y) => y * GRID + x;
const R_EXP = 8; // 快速路

function flat(seed = 1) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.freeMode = true; c.money = 9e9;
  for (let y = 4; y < 44; y++) for (let x = 4; x < 44; x++) { const i = I(x, y); if (c._mapOwned(i)) { c.terrain[i] = 0; c.hgt[i] = 0.4; } }
  return c;
}
/** 铺一条横向（沿 x）路 y=row, x=x0..x1 */
const hline = (c, x0, x1, y, type, elev = 0) => { const cells = []; for (let x = x0; x <= x1; x++) cells.push([x, y]); return commitRoute(c, cells, type, { elev }); };
/** 铺一条纵向（沿 z）路 x=col, y=y0..y1 */
const vline = (c, col, y0, y1, type, elev = 0) => { const cells = []; for (let y = y0; y <= y1; y++) cells.push([col, y]); return commitRoute(c, cells, type, { elev }); };

test('planRoadCell：纯规则（空地新建 / 同型同高已存在 / 同向重叠拒绝 / 垂直交叉成路口 / 高架跨过成 over / 下穿成 under / 原地改高度）', () => {
  const c = flat(2);
  // 空地
  let p = planRoadCell(c, I(20, 20), R_LOCAL, 0, 0);
  assert.equal(p.ok, true); assert.equal(p.action, 'add'); assert.equal(p.cost, ROAD_DEF[R_LOCAL].cost);
  // 铺一条东西向干道
  hline(c, 10, 30, 20, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  // 同型同高 → none
  p = planRoadCell(c, I(20, 20), R_ARTERIAL, 0, 0);
  assert.equal(p.ok, false); assert.equal(p.action, 'none'); assert.equal(p.cost, 0);
  // 同向不同类型（拖拽）→ blocked
  p = planRoadCell(c, I(20, 20), R_LOCAL, 0, 0);
  assert.equal(p.ok, false); assert.equal(p.action, 'blocked'); assert.match(p.reason, /同向|不能覆盖/);
  // 单格点击（走向未知）不同型 → blocked（同样不能覆盖）
  p = planRoadCell(c, I(20, 20), R_LOCAL, 0, -1);
  assert.equal(p.ok, false); assert.equal(p.action, 'blocked');
  // 垂直交叉（支路南北向穿过干道）→ junction，不收费、保留旧路等级
  p = planRoadCell(c, I(20, 20), R_LOCAL, 0, 1);
  assert.equal(p.ok, true); assert.equal(p.action, 'junction'); assert.equal(p.cost, 0);
  // 新高架垂直跨过 → over（桥面写入 over，轴 = 新路走向）
  p = planRoadCell(c, I(20, 20), R_EXP, 2, 1);
  assert.equal(p.ok, true); assert.equal(p.action, 'over');
  assert.equal(p.over.axis, 1); assert.equal(p.over.type, R_EXP); assert.equal(p.over.elev, 2);
  assert.equal(p.cost, roadElevCost(R_EXP, 2));
  // 新高架同向重叠 → blocked（即使同类型，拖拽也不允许覆盖已有路段）
  p = planRoadCell(c, I(20, 20), R_ARTERIAL, 1, 0);
  assert.equal(p.ok, false); assert.equal(p.action, 'blocked');
  // 同类型单格点击改高度（走向未知）→ relevel 允许
  p = planRoadCell(c, I(20, 20), R_ARTERIAL, 1, -1);
  assert.equal(p.ok, true); assert.equal(p.action, 'relevel'); assert.ok(p.cost > 0);
});

test('existingRoadAxis / routeAxes：走向判定（直行段 / 拐角 / 单格）', () => {
  const c = flat(3);
  hline(c, 10, 20, 20, R_ARTERIAL);
  assert.equal(existingRoadAxis(c, I(15, 20), R_ARTERIAL, 0), 0, '东西向道路走向 = 0（沿 x）');
  vline(c, 14, 10, 30, R_LOCAL);
  assert.equal(existingRoadAxis(c, I(14, 15), R_LOCAL, 0), 1, '南北向道路走向 = 1（沿 z）');
  // routeAxes：直线段全为 0/1；拐角处为 -1；单格为 -1
  assert.deepEqual(Array.from(routeAxes([[10, 14], [11, 14], [12, 14], [13, 14]])), [0, 0, 0, 0]);
  assert.deepEqual(Array.from(routeAxes([[10, 10], [10, 11], [10, 12]])), [1, 1, 1]);
  const corner = Array.from(routeAxes([[10, 10], [11, 10], [12, 10], [12, 11], [12, 12]]));
  assert.equal(corner[0], 0); assert.equal(corner[4], 1);
  assert.equal(corner[2], -1, '拐角格走向未知（-1）');
  assert.deepEqual(Array.from(routeAxes([[10, 10]])), [-1], '单格路线走向未知');
});

test('同向重叠：拖拽覆盖同一条路 / 覆盖成另一等级 → 全部拒绝，旧路、钱、笔画都不变', () => {
  const c = flat(4);
  assert.equal(hline(c, 10, 20, 20, R_ARTERIAL).changed, 11);
  const m0 = c.money;
  // 完全同向重叠（同类型）：无变化、不收费、不报错
  let r = hline(c, 10, 20, 20, R_ARTERIAL);
  assert.equal(r.changed, 0); assert.equal(r.failed, 0); assert.equal(r.cost, 0);
  // 同向重叠改成支路（拖拽）：拒绝
  r = hline(c, 10, 20, 20, R_LOCAL);
  assert.equal(r.changed, 0, '同向不同等级不能覆盖');
  assert.equal(r.failed, 11);
  assert.match(r.reason, /同向|不能覆盖/);
  // 部分重叠（15..25 干道 → 高速）：重叠的 15..20 拒绝，只新增 21..25
  const r2 = hline(c, 15, 25, 20, R_HIGHWAY);
  assert.equal(r2.changed, 5, '只有未占用的 21..25 是新增');
  assert.equal(r2.failed, 6, '15..20 同向重叠被拒');
  for (let x = 10; x <= 20; x++) assert.equal(c.road[I(x, 20)], R_ARTERIAL, `(${x},20) 旧干道保持不变`);
  for (let x = 21; x <= 25; x++) assert.equal(c.road[I(x, 20)], R_HIGHWAY, `(${x},20) 新铺高速`);
  assert.ok(c.money < m0, '只有新增段扣钱');
  // 单格点击（无走向）覆盖已有干道 → 拒绝
  const single = c.setRoad(12, 20, R_LOCAL);
  assert.equal(single.ok, false);
  assert.match(single.reason, /不能覆盖|已有/);
  assert.equal(c.road[I(12, 20)], R_ARTERIAL);
});

test('垂直交叉：支路南北向穿过东西干道 → 交叉格保留干道等级、自然成为路口（有红绿灯），两边各是各的路', () => {
  const c = flat(5);
  hline(c, 10, 30, 20, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  const r = vline(c, 20, 14, 26, R_LOCAL);
  assert.equal(r.failed, 0, '垂直穿过不需要拒绝');
  assert.equal(r.changed, 12, '只计 12 个新建格（交叉格只接通成路口，不算新建）');
  const ci = I(20, 20);
  assert.equal(c.road[ci], R_ARTERIAL, '交叉格保留干道（更高等级），不会被支路覆盖');
  assert.equal(c.roadElev[ci], 0);
  assert.equal(isDual(c, ci), false, '平面交叉，不是双层');
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.junctionCount(), 1, '十字路口应被识别（有红绿灯）');
  assert.equal(c.signalCount(), 1);
  const m = c.roadMask[ci];
  assert.ok((m & 1) && (m & 4), '南北向路臂');
  assert.ok((m & 2) && (m & 8), '东西向路臂');
  // 四个方向都能走通
  assert.ok(findRoadRoute(c, I(14, 20), I(26, 20)), '东西向通行');
  assert.ok(findRoadRoute(c, I(20, 15), I(20, 26)), '南北向通行');
  assert.ok(findRoadRoute(c, I(14, 20), I(20, 26)), '可以拐弯（同一平面路口）');
});

test('高架跨过地面路：自动变双层交叉格（地面保留 + 桥面层 over），两层互不连通、无红绿灯', () => {
  const c = flat(6);
  hline(c, 10, 30, 20, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  // 南北向 2 级高架快速路跨过
  const r = vline(c, 20, 14, 26, R_EXP, 2);
  assert.equal(r.failed, 0, '高架跨过地面路应自动成桥面：' + r.reason);
  assert.equal(r.changed, 13, '13 格都算新建（含 1 格桥面）');
  const ci = I(20, 20);
  assert.equal(c.road[ci], R_ARTERIAL, '地面层保留原干道');
  assert.equal(c.roadElev[ci], 0, '地面层仍是地面');
  assert.equal(c.over[ci], R_EXP, '桥面层是新路（快速路）');
  assert.equal(c.overElev[ci], 2, '桥面高度 2 级');
  assert.equal(c.overAxis[ci], 1, '桥面沿 z（南北向，与新路走向一致）');
  assert.equal(isDual(c, ci), true);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.junctionCount(), 0, '双层交叉格不是平面路口');
  assert.equal(c.signalCount(), 0, '不产生红绿灯');
  assert.equal(c.roadMask[ci], 2 | 8, '地面层只沿东西连通');
  assert.equal(c.overMask[ci], 1 | 4, '桥面层只沿南北连通');
  // 通行：东西走地面、南北走桥面；跨层换不了
  const ew = findRoadRoute(c, I(12, 20), I(28, 20));
  const ns = findRoadRoute(c, I(20, 15), I(20, 25));
  assert.ok(ew && ew.cells.length === 17, '东西沿地面穿过交叉格');
  assert.ok(ns && ns.cells.length === 11, '南北沿桥面穿过交叉格');
  assert.equal(findRoadRoute(c, I(12, 20), I(20, 25)), null, '地面层与桥面层不连通（无匝道时不能换层）');
  // 渲染数据：整格路网按地面（直行沿 x），桥面单独一套几何
  const gnet = analyzeRoadNet(c);
  assert.equal(gnet.kind[ci], KIND.STRAIGHT, '地面层按直行带分析');
  assert.equal(gnet.axis[ci], 0, '地面层沿 x');
  const onet = analyzeOverNet(c);
  assert.equal(onet.list.length, 1, '识别出 1 个桥面格');
  const surf = buildOverSurface(c, { net: onet, colorOf: () => [0.55, 0.58, 0.62] });
  assert.ok(surf.length >= 1, '桥面有几何');
  const ys = surf.flatMap((p) => p.pts.map((q) => q[1]));
  assert.ok(Math.min(...ys) > 6, '桥面几何在桥面高度（地形 0.4 + 2×3 = 6.4）');
});

test('高架同向重叠 / 高架交叉：拖拽遇到已有高架一律拒绝；高架无法叠高架', () => {
  const c = flat(7);
  // 东西向 2 级高架
  vline(c, 20, 10, 30, R_HIGHWAY, 2);
  c.dirty.graph = true; c._rebuildGraph();
  // 拖一条同向（南北）不同级高架覆盖 → 拒绝
  let r = vline(c, 20, 15, 25, R_HIGHWAY, 1);
  assert.equal(r.changed, 0, '同向高架不能覆盖（拖拽）');
  assert.equal(r.failed, 11);
  assert.match(r.reason, /同向|不能覆盖|高架/);
  assert.equal(c.roadElev[I(20, 20)], 2, '旧高架高度不变');
  // 拖一条垂直高架（不同类型快速路 2 级）跨过 → 交叉格 (20,20) 两条高架不能重叠被拒；两侧空地正常新建
  r = hline(c, 15, 25, 20, R_EXP, 2);
  assert.equal(r.failed, 1, '交叉格 1 格被拒（高架不能叠高架）');
  assert.equal(r.changed, 10, '其余 10 格是空地新建');
  assert.equal(c.over[I(20, 20)], 0, '不会写出桥面层');
  assert.equal(c.roadElev[I(20, 20)], 2, '原高架保持不变');
  assert.equal(c.road[I(20, 20)], R_HIGHWAY, '原高架类型保持不变');
  // 先拆掉交叉格再铺：拆 (20,20) 后重新拖水平高架 → 中间格空地可建、两侧相邻格仍拒绝
  assert.equal(c.setRoad(20, 20, 0).ok, true);
  const ok = c.setRoad(20, 20, R_HIGHWAY, { elev: 2, axis: 0 });
  assert.equal(ok.ok, true, '拆掉后空地可铺高架');
});

test('新地面路垂直穿过高架下方：旧高架转入桥面层，新地面路铺在下面（上下分层）', () => {
  const c = flat(8);
  vline(c, 20, 10, 30, R_HIGHWAY, 2); // 南北向高架
  c.dirty.graph = true; c._rebuildGraph();
  const r = hline(c, 14, 26, 20, R_ARTERIAL); // 东西向地面干道从下方穿过
  assert.equal(r.failed, 0, '地面路可从高架下方穿过：' + r.reason);
  const ci = I(20, 20);
  assert.equal(c.road[ci], R_ARTERIAL, '地面层是新干道');
  assert.equal(c.roadElev[ci], 0, '地面层在地面');
  assert.equal(c.over[ci], R_HIGHWAY, '旧高架转入桥面层');
  assert.equal(c.overElev[ci], 2, '桥面保持 2 级');
  assert.equal(c.overAxis[ci], 1, '桥面沿 z（南北向，原高架走向）');
  assert.equal(isDual(c, ci), true);
  c.dirty.graph = true; c._rebuildGraph();
  assert.ok(findRoadRoute(c, I(15, 20), I(25, 20)), '东西向地面通行');
  assert.ok(findRoadRoute(c, I(20, 12), I(20, 28)), '南北向高架/桥面通行');
  assert.equal(findRoadRoute(c, I(15, 20), I(20, 28)), null, '两层不连通');
});

test('单格点击同类型原地改高度（relevel）：干道地面 ↔ 高架，按差价结算；改类型仍需先拆', () => {
  const c = flat(9);
  hline(c, 10, 20, 20, R_ARTERIAL);
  c.freeMode = false; c.money = 500000;
  const m0 = c.money;
  const r = c.setRoad(15, 20, R_ARTERIAL, { elev: 1 });
  assert.equal(r.ok, true, '同类型单格抬为高架');
  assert.equal(r.action, 'relevel');
  assert.equal(c.roadElev[I(15, 20)], 1);
  const diff = roadElevCost(R_ARTERIAL, 1) - roadElevCost(R_ARTERIAL, 0);
  assert.equal(r.cost, Math.round(diff * 0.85), '抬升按差价 85%');
  assert.equal(Math.round(m0 - c.money), r.cost);
  // 降回地面：按差价 12%
  const r2 = c.setRoad(15, 20, R_ARTERIAL, { elev: 0 });
  assert.equal(r2.ok, true);
  assert.equal(r2.action, 'relevel');
  assert.equal(c.roadElev[I(15, 20)], 0);
  assert.equal(r2.cost, Math.round(diff * 0.12), '降回按差价 12%');
  // 改类型（干道 → 高速）仍不允许直接覆盖
  const r3 = c.setRoad(15, 20, R_HIGHWAY);
  assert.equal(r3.ok, false);
  assert.match(r3.reason, /不能覆盖|已有/);
  // 拆掉再铺 → 全额新建
  assert.equal(c.setRoad(15, 20, 0).ok, true);
  const r4 = c.setRoad(15, 20, R_HIGHWAY);
  assert.equal(r4.ok, true);
  assert.equal(r4.cost, ROAD_DEF[R_HIGHWAY].cost);
});

test('地面连通保护：路口 / 转弯格叠桥会切断地面连通 → 拒绝；同向不同类型相接也不允许叠桥', () => {
  const c = flat(11);
  hline(c, 10, 30, 20, R_ARTERIAL);
  // (20,20) 南侧接一段支路 → 该格变成「干道 + 南侧支路」的转弯点（不同类型地面邻格）
  assert.equal(c.setRoad(20, 21, R_LOCAL).ok, true);
  c.dirty.graph = true; c._rebuildGraph();
  // 南北向高架（1 级，与地面高差 1 级不触发「坡道过陡」）穿过 (20,20)：
  //   若在 (20,20) 叠桥，地面层只剩东西向 → 南侧支路的地面连通被切断 → 拒绝
  const cells = []; for (let y = 14; y <= 26; y++) cells.push([20, y]);
  const r = commitRoute(c, cells, R_EXP, { elev: 1 });
  assert.ok(r.failed >= 1, '转弯格叠桥应被拒绝');
  assert.match(r.reason, /切断/);
  assert.equal(c.over[I(20, 20)], 0, '转弯格不写桥面');
  assert.equal(c.road[I(20, 20)], R_ARTERIAL, '转弯格地面层保持原样');
  // 地面连通未被破坏：东西向仍可从 12 走到 28
  c.dirty.graph = true; c._rebuildGraph();
  assert.ok(findRoadRoute(c, I(12, 20), I(28, 20)), '东西向地面连通保留');
});

test('已有跨线桥面（双层交叉格）不能再叠加道路；同桥面类型视为已存在', () => {
  const c = flat(10);
  hline(c, 10, 30, 20, R_ARTERIAL);
  vline(c, 20, 14, 26, R_EXP, 2);
  const ci = I(20, 20);
  assert.equal(isDual(c, ci), true);
  // 再往交叉格上铺（地面 / 高架 / 桥面）→ 全部拒绝或无效
  let r = c.setRoad(20, 20, R_LOCAL, { elev: 0 });
  assert.equal(r.ok, false, '不能再压地面路');
  r = c.setRoad(20, 20, R_HIGHWAY, { elev: 2, axis: 1 });
  assert.equal(r.ok, false, '桥面类型不同 → 不能再叠加');
  r = c.setRoad(20, 20, R_EXP, { elev: 2, axis: 1 });
  assert.equal(r.ok, false, '同桥面类型同高 → 已存在（无变化）');
  // 拆掉整格（含桥面）再铺
  assert.equal(c.setRoad(20, 20, 0).ok, true);
  assert.equal(isDual(c, ci), false);
  assert.equal(c.over[ci], 0);
  assert.equal(c.setRoad(20, 20, R_LOCAL, { elev: 0, axis: 1 }).ok, true, '拆后可重新铺地面支路');
  assert.equal(c.road[ci], R_LOCAL);
});

// 公交环线：公交与地铁/铁路一样是「站点线路」（routes, type='bus'），但必须闭环
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { GRID, R_LOCAL } from '../src/sim/constants.js';
import { buildVehicles } from '../src/sim/traffic.js';

const I = (x, y) => y * GRID + x;

function flat() {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  c.freeMode = true;
  c.money = 5e6;
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
    const i = I(x, y);
    if (c._mapOwned(i)) { c.terrain[i] = 0; c.hgt[i] = 0.4; c.road[i] = 0; }
  }
  c.dirty.coverage = true; c._rebuildCoverage();
  return c;
}

/** 在 y0..y1, x0..x1 围一圈普通道路（矩形环路） */
function ringRoad(c, x0, y0, x1, y1) {
  for (let x = x0; x <= x1; x++) { c.setRoad(x, y0, R_LOCAL); c.setRoad(x, y1, R_LOCAL); }
  for (let y = y0; y <= y1; y++) { c.setRoad(x0, y, R_LOCAL); c.setRoad(x1, y, R_LOCAL); }
  c.dirty.graph = true; c._rebuildGraph();
}

test('公交环线：必须闭环——直线往返被拒绝并说明原因，首尾相邻（环路）可闭合', () => {
  const c = flat();
  // 只有一条直线道路 → 两站之间只能原路往返，不是闭环 → 拒绝
  for (let x = 8; x <= 30; x++) c.setRoad(x, 38, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  const straight = c.addRoute('bus', [[10, 38], [28, 38]]);
  assert.equal(straight.ok, false, '直线往返不能作为公交线');
  assert.match(straight.reason, /闭环/, '应明确告知必须闭环');
  const pl0 = c.planRoute('bus', [[10, 38], [28, 38]]);
  assert.equal(pl0.ok, false);
  assert.equal(pl0.loop, undefined, '失败时不返回 loop');

  // 围一圈道路（矩形环路）→ 首尾相邻 → 闭环通过
  ringRoad(c, 8, 38, 30, 42);
  const ring = c.addRoute('bus', [[10, 38], [10, 42], [28, 42], [28, 38]]);
  assert.equal(ring.ok, true, '环路公交线应可设：' + ring.reason);
  assert.equal(ring.route.loop, true);
  assert.equal(ring.route.type, 'bus');
  assert.ok(ring.cells >= 40, '环线应沿道路绕一整圈');
  // 路径每一格都是可通车道路，且首尾相邻（闭环）
  const cells = ring.route.cells;
  for (const [x, y] of cells) assert.ok(c.road[I(x, y)] && c.road[I(x, y)] !== 9 && c.road[I(x, y)] !== 10, '线路格应为普通道路');
  const a = cells[0], b = cells[cells.length - 1];
  assert.equal(Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]), 1, '公交环线首尾应相邻闭合');
});

test('公交环线：两站只要沿另一条路绕回起点也能自动闭环（三站/两站都可）', () => {
  const c = flat();
  ringRoad(c, 6, 30, 26, 40);
  // 两站：都在北侧道路，去程走北侧一段，回程走南侧绕回 → 自动成环
  const r = c.addRoute('bus', [[8, 30], [16, 30]]);
  assert.equal(r.ok, true, '两站环线应可设：' + r.reason);
  assert.equal(r.route.loop, true, '回程不重复去程路段 → 自动闭环');
  const cells = r.route.cells;
  assert.ok(cells.length > 30, '应绕环路一整圈而不是只走 8 格直线');
  const a = cells[0], b = cells[cells.length - 1];
  assert.equal(Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]), 1, '首尾相邻');
  // 三站也一样
  const r3 = c.addRoute('bus', [[8, 40], [16, 40], [24, 40]]);
  assert.equal(r3.ok, true, '三站环线应可设：' + r3.reason);
  assert.equal(r3.route.loop, true);
  // 公交站只能设在普通道路上（轨道/草地拒绝）
  assert.equal(c.addRoute('bus', [[0, 0], [1, 0]]).ok, false, '草地不能设公交站');
});

test('预设小镇的起步公交是闭环站点线路：4 站绕主干道一圈，载客计入公交客流与维护费', () => {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.money = 5e6;
  const bus = c.routes.filter((r) => r.type === 'bus');
  assert.equal(bus.length, 1, '预设应有 1 条起步公交环线');
  assert.equal(bus[0].loop, true, '起步公交应是闭环');
  assert.equal(bus[0].stops.length, 4, '应有 4 个站点');
  for (let i = 0; i < 80; i++) c.tickDay(1);
  assert.ok(c.transitInfo.busRiders > 0, '公交环线应产生公交客流');
  assert.ok(bus[0].ridersToday > 0, '线路自身应统计载客');
  // 维护费：线路长度 × 公交 upkeep
  c.tickDay(1);
  const upWith = c.finance.upFac;
  const rtLen = bus[0].len;
  c.removeRoute(bus[0].id);
  c.tickDay(1);
  assert.ok(c.finance.upFac < upWith, '删除公交环线后维护费应下降');
  assert.ok(Math.abs((upWith - c.finance.upFac) - rtLen * 0.6) < 0.01, '差额应等于线路长度 × 公交线路维护单价（0.6/格）');
});

test('公交环线生成巴士车辆：沿闭环道路循环运行、在道路上、随线路删除而取消', () => {
  const c = flat();
  ringRoad(c, 6, 30, 26, 40);
  const r = c.addRoute('bus', [[8, 30], [16, 30], [24, 30]]);
  assert.equal(r.ok, true, r.reason);
  const built = buildVehicles(c);
  const buses = built.list.filter((v) => v.role === 'bus');
  assert.ok(buses.length >= 1, `应生成巴士，实际 ${buses.length}`);
  assert.ok(built.stats.bus >= 1);
  for (const v of buses) {
    assert.equal(v.kind, 'bus');
    assert.equal(v.loop, true, '公交环线车辆应循环运行');
    assert.ok(v.path.cells.length >= 2);
    // 路径采样点都落在普通道路上
    for (const p of v.path.pts) {
      if (p.cell === undefined || p.cell < 0) continue;
      assert.ok(c.road[p.cell] && c.road[p.cell] !== 9 && c.road[p.cell] !== 10, '巴士路径必须落在道路上');
    }
  }
  // 删除线路后不再生成巴士
  c.removeRoute(r.id);
  const built2 = buildVehicles(c);
  assert.equal(built2.list.filter((v) => v.role === 'bus').length, 0, '删掉公交环线后不应再有巴士');
});

test('公交环线：拆掉经过的道路后线路自动作废；存档往返保留闭环与站点', () => {
  const c = flat();
  ringRoad(c, 6, 30, 26, 40);
  const r = c.addRoute('bus', [[8, 30], [16, 30], [24, 30]]);
  assert.equal(r.ok, true, r.reason);
  // 存档往返
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  assert.ok(Array.isArray(s.routes) && s.routes.length === 1 && s.routes[0].type === 'bus');
  const d = new City(1); d.loadJSON(s);
  assert.equal(d.routes.length, 1);
  assert.equal(d.routes[0].type, 'bus');
  assert.equal(d.routes[0].loop, true);
  assert.equal(d.routes[0].stops.length, 3);
  assert.equal(d.routes[0].cells.length, c.routes[0].cells.length);
  // 拆掉环路上任意一格道路 → 线路自动作废
  c.setRoad(20, 30, 0);
  assert.equal(c.routes.length, 0, '拆路后经过它的公交环线应自动作废');
});

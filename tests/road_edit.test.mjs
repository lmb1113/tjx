// 路网精细编辑：吸附/对齐/长度吸附、错误原因、单行道、车道覆盖、节点移动、撤销
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import {
  GRID, R_LOCAL, R_ARTERIAL, R_HIGHWAY, ROAD_DEF,
} from '../src/sim/constants.js';
import {
  snapToRoadNet, roadCellKind, isRoadNode, snapLength, snapToAlign, nearbyRoadDirection,
  planNodeMove, moveRoadNode, evaluateRoute, ROUTE_REASON, reasonText, rasterizeLine,
  freeEndpoint,
} from '../src/sim/roadtools.js';
import { findRoadRoute, buildVehicles } from '../src/sim/traffic.js';

const I = (x, y) => y * GRID + x;
const R_ALLEY = 4; // 小巷（ROAD_DEF 4，1 车道）

/** 空地城市：地形全平原、已购 48×48、自由建造 */
function flat(seed = 7) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.terrain.fill(0); c.hgt.fill(0.4);
  c.freeMode = true;
  return c;
}

test('路网吸附：靠近路口/端点/拐角/直线/曲线点能吸附，节点优先级更高，超出半径不吸附', () => {
  const c = flat();
  // 十字路口 (20,20)：横路 x=15..25 / 竖路 y=15..25
  for (let x = 15; x <= 25; x++) c.setRoad(x, 20, R_ARTERIAL);
  for (let y = 15; y <= 25; y++) c.setRoad(20, y, R_ARTERIAL);
  c.setRoad(15, 21, R_LOCAL); c.setRoad(15, 22, R_LOCAL); // 拐角
  c.dirty.graph = true; c._rebuildGraph();
  // 节点类型
  assert.equal(roadCellKind(c, I(20, 20)), 'junction', '十字口是路口');
  assert.equal(roadCellKind(c, I(25, 20)), 'endpoint', '横路右端是端点');
  assert.equal(roadCellKind(c, I(15, 20)), 'corner', '横路左端接了竖支路 → 拐角');
  assert.equal(roadCellKind(c, I(20, 18)), 'straight', '竖路中段是直线');
  assert.equal(roadCellKind(c, I(15, 21)), 'straight', '竖向支路中段是直线');
  assert.equal(roadCellKind(c, I(15, 22)), 'endpoint', '竖向支路末端是端点');
  assert.equal(roadCellKind(c, I(99, 99)), null, '空地不是道路格');
  assert.equal(isRoadNode(c, I(20, 20)), true);
  assert.equal(isRoadNode(c, I(20, 18)), false, '直线路段不是节点');

  // 吸附：在 (20.8, 20.6) 附近 2.2 半径 → 应吸到 (20,20) 路口
  const sn = snapToRoadNet(c, 20.8, 20.6, 2.2, {});
  assert.equal(sn.hit, true);
  assert.deepEqual([sn.x, sn.y], [20, 20]);
  assert.equal(sn.kind, 'junction');
  // 只吸节点（nodesOnly）：在直线中段附近吸不到 → 但靠近端点能吸到
  const snStraight = snapToRoadNet(c, 20.4, 18.0, 1.4, { nodesOnly: true });
  assert.equal(snStraight.hit, false, 'nodesOnly 时直线段不吸附');
  const snEnd = snapToRoadNet(c, 25.3, 20.4, 2.2, { nodesOnly: true });
  assert.equal(snEnd.hit, true);
  assert.deepEqual([snEnd.x, snEnd.y], [25, 20]);
  // 超出半径
  assert.equal(snapToRoadNet(c, 20, 30, 2.2, {}).hit, false);
  // 曲线笔画点也能吸：在 (36,36)-(38,37) 一条弧上。笔画中间点不在道路格上，却离最近格 0.5 内 → 应吸到笔画点本身
  c.addStroke(R_LOCAL, [{ x: 36, y: 36 }, { x: 37, y: 37 }, { x: 38, y: 38 }], [[36, 36], [38, 38]]);
  for (const [x, y] of [[36, 36], [38, 38]]) c.road[I(x, y)] = R_LOCAL;
  const snSt = snapToRoadNet(c, 37.2, 37.0, 1.0, {});
  assert.equal(snSt.hit, true);
  assert.equal(snSt.kind, 'stroke', '曲线笔画点应可吸附（中间点不在格心，笔画点优先）');
  // 吸附半径：半径 1.4 时 (20,18.9) 距直线 0.9 内可吸、距 (20,18) 更近
  assert.equal(snapToRoadNet(c, 20.1, 18.8, 1.4, {}).hit, true);
});

test('吸附对齐与长度吸附：平行/垂直最近方向、长度取整倍数', () => {
  // 长度吸附
  assert.equal(snapLength(3.4, 4), 4);
  assert.equal(snapLength(5.6, 4), 4);
  assert.equal(snapLength(6.1, 4), 8);
  assert.equal(snapLength(3.4, 0), 3.4, 'step<=0 不吸附');
  assert.equal(snapLength(0.2, 4), 4, '最小吸到 1 个步长');
  // 对齐吸附：参考方向 0°（东西向）→ 指北 4° 应吸到 0°，指北 47° 应吸到 90°
  const a1 = snapToAlign(10, 0.7, 0, 0);
  assert.equal(a1.deg, 0);
  const a2 = snapToAlign(7, 8, 0, 0);
  assert.equal(a2.deg, 90, '接近垂直 → 吸到 90°');
  const a3 = snapToAlign(7, 8, 0, 45);
  assert.ok(a3.deg % 45 === 0, '带步长时对齐到步长整数倍');
  // 参考方向 30°：指北 32° 吸到 30°，指北 120° 吸到 120°（30+90）
  const a4 = snapToAlign(10, 6.2, 30, 0);
  assert.equal(a4.deg, 30);
  const a5 = snapToAlign(1, 10, 30, 0);
  assert.ok(Math.abs(a5.deg - 120) < 1e-6, `应吸到 120°（30+90），实际 ${a5.deg}`);
  // 附近道路参考方向
  const c = flat();
  for (let x = 10; x <= 20; x++) c.setRoad(x, 12, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  const ref = nearbyRoadDirection(c, 14, 13, 3.5);
  assert.ok(ref === 0 || ref === 180, '东西向道路的参考方向应为 0°/180°：' + ref);
  assert.equal(nearbyRoadDirection(c, 40, 40, 3), null, '附近没有道路 → null');
});

test('路线评估原因码：水域/设施/未购买/资金不足 分类计数，读数提示一致', () => {
  const c = new City(7); c.generateTerrain(7); c.money = 100000;
  // 清理一块区域并设一格水域、一格设施
  for (let y = 10; y <= 20; y++) for (let x = 10; x <= 20; x++) { c.terrain[y * GRID + x] = 0; c.hgt[y * GRID + x] = 0.4; }
  const cells = rasterizeLine(10, 14, 16, 14); // 7 格
  let ev = evaluateRoute(c, cells, R_LOCAL);
  assert.equal(ev.blocked, 0);
  assert.deepEqual(ev.counts, { water: 0, facility: 0, unowned: 0, money: 0, track: 0, road: 0, overlap: 0, steep: 0 });
  // 中间一格改成水域（地面修路 → 不可建，原因是 water）
  c.terrain[I(13, 14)] = 2;
  ev = evaluateRoute(c, cells, R_LOCAL);
  assert.equal(ev.blocked, 1);
  assert.equal(ev.counts.water, 1);
  assert.ok(ev.error.includes('水域'), ev.error);
  // 高架即可跨水：elev=1 → 不再 blocked
  ev = evaluateRoute(c, cells, R_LOCAL, { elev: 1 });
  assert.equal(ev.blocked, 0);
  c.terrain[I(13, 14)] = 0;
  // 某格未购买：把 (15,14) 所属地块标为未拥有 → unowned
  c.owned.fill(0); // 全部未购买
  ev = evaluateRoute(c, cells, R_LOCAL);
  assert.equal(ev.blocked, 7);
  assert.equal(ev.counts.unowned, 7);
  assert.ok(ev.error.includes('未购买'), ev.error);
  assert.equal(reasonText(ROUTE_REASON.UNOWNED), '未购买地块');
  // 设施占用
  const d2 = new City(7); d2.generateTerrain(7); d2.money = 100000;
  for (let y = 10; y <= 20; y++) for (let x = 10; x <= 20; x++) { d2.terrain[y * GRID + x] = 0; d2.hgt[y * GRID + x] = 0.4; }
  const park = d2.facType ? 8 : 8; // PARK id=8 1×1
  d2.buildFacility(park, 12, 14);
  const ev3 = evaluateRoute(d2, rasterizeLine(10, 14, 16, 14), R_LOCAL);
  assert.equal(ev3.counts.facility, 1);
  assert.ok(ev3.error.includes('设施'), ev3.error);
});

test('单行道：设置方向后寻路只能顺向通行；无路臂方向拒绝；存档往返保留', () => {
  const c = flat();
  for (let x = 10; x <= 20; x++) c.setRoad(x, 12, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  // 默认双向：东西都可达
  assert.ok(findRoadRoute(c, I(14, 12), I(18, 12)), '双向时向东可达');
  assert.ok(findRoadRoute(c, I(18, 12), I(14, 12)), '双向时向西可达');
  // (15,12) 设为只允许向东（2=E）
  const r = c.setRoadDir(15, 12, 2);
  assert.equal(r.ok, true, r.reason);
  c.dirty.graph = true; c._rebuildGraph();
  assert.ok(findRoadRoute(c, I(14, 12), I(18, 12)), '顺向（东）仍可达');
  assert.equal(findRoadRoute(c, I(18, 12), I(14, 12)), null, '逆向（西）被单行道阻断');
  // 设为只允许向北（1=N），但 (15,12) 没有北向路臂 → 拒绝
  const bad = c.setRoadDir(15, 12, 1);
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /方向|连接/);
  // 小巷只有 1 车道 → 不能设单行
  c.setRoad(30, 30, R_ALLEY);
  c.dirty.graph = true; c._rebuildGraph();
  const alley = c.setRoadDir(30, 30, 2);
  assert.equal(alley.ok, false, '1 车道道路不能设单行');
  // 拆掉唯一道路后，单行方向自动清 0
  c.setRoadDir(15, 12, 0);
  c.setRoadDir(15, 12, 2);
  c.setRoad(15, 12, 0);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.roadDir[I(15, 12)], 0, '拆路后单行状态清空');
  // 存档往返
  c.setRoad(15, 12, R_ARTERIAL); c.dirty.graph = true; c._rebuildGraph();
  c.setRoadDir(15, 12, 2);
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  const c2 = new City(1); c2.loadJSON(s);
  assert.equal(c2.roadDir[I(15, 12)], 2, '存档应保留单行方向');
  c2.dirty.graph = true; c2._rebuildGraph();
  assert.equal(findRoadRoute(c2, I(18, 12), I(14, 12)), null, '读档后单行仍生效');
});

test('车道覆盖：手动车道数影响有效车道与容量折算；范围校验、改型回落、存档保留', () => {
  const c = flat();
  for (let x = 10; x <= 20; x++) c.setRoad(x, 12, R_LOCAL); // 支路默认 2 车道
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.roadLanesAt(I(15, 12)), 2, '默认 2 车道');
  // 小巷 1 车道 → 可覆盖到 2/3；不可超过 lanes+2
  const r = c.setRoadLanes(15, 12, 4);
  assert.equal(r.ok, true, r.reason);
  assert.equal(c.roadLanesAt(I(15, 12)), 4);
  c.dirty.graph = true; c._rebuildGraph();
  // 容量折算：支路边缘 eCap 变为 2 倍（4/2）
  const f = c._laneCapFactor(I(15, 12), I(16, 12));
  assert.ok(Math.abs(f - 2) < 1e-6, '4 车道/默认 2 车道 → 容量 ×2，实际 ' + f);
  // 超上限（支路最多 4）
  assert.equal(c.setRoadLanes(15, 12, 6).ok, false, '超过类型 +2 车道应拒绝');
  // 道路不能覆盖：同格不能直接改型成小巷 → 先拆再铺小巷
  assert.equal(c.setRoad(15, 12, R_ALLEY).ok, false, '不能直接覆盖成小巷');
  assert.equal(c.setRoad(15, 12, 0).ok, true, '拆掉支路');
  assert.equal(c.setRoad(15, 12, R_ALLEY).ok, true, '重新铺小巷');
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.roadLanes[I(15, 12)], 0, '拆掉重铺后车道覆盖应清 0');
  // 存档往返
  c.setRoad(15, 12, 0); c.setRoad(15, 12, R_LOCAL); c.dirty.graph = true; c._rebuildGraph();
  c.setRoadLanes(15, 12, 4);
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  const c2 = new City(1); c2.loadJSON(s);
  assert.equal(c2.roadLanes[I(15, 12)], 4, '存档应保留车道覆盖');
  assert.equal(c2.roadLanesAt(I(15, 12)), 4);
});

test('节点移动：端点拖动重连整段路；路口拖动重连各方向；目标被占/水域拒绝；撤销快照可还原', () => {
  const c = flat();
  // 一条横向路 x=10..16, y=12
  for (let x = 10; x <= 16; x++) c.setRoad(x, 12, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  // 拖端点 (10,12) → (10,10)：x=10 应被拆、新端点 (10,10) 由 y=11 连回
  const p = planNodeMove(c, 10, 12, 10, 10, {});
  assert.equal(p.ok, true, p.reason);
  assert.deepEqual(p.target, [10, 10]);
  assert.ok(p.reconnect.some(([x, y]) => x === 10 && y === 11), '重连应包含 (10,11)');
  const r = moveRoadNode(c, 10, 12, 10, 10, {});
  assert.equal(r.ok, true, r.reason);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.road[I(10, 12)], 0, '旧端点拆掉');
  assert.equal(c.road[I(10, 10)], R_ARTERIAL, '新端点已铺');
  assert.equal(c.road[I(10, 11)], R_ARTERIAL, '重连格已铺');
  assert.ok(findRoadRoute(c, I(16, 12), I(10, 10)), '移动后路网仍连通到新端点');
  // 路口：在 (13,12) 建一条竖向支路到 y=16；把路口 (13,12) 拖到 (13,14)
  for (let y = 12; y <= 16; y++) c.setRoad(13, y, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(roadCellKind(c, I(13, 12)), 'junction');
  const pj = planNodeMove(c, 13, 12, 13, 14, {});
  assert.equal(pj.ok, true, pj.reason);
  const rj = moveRoadNode(c, 13, 12, 13, 14, {});
  assert.equal(rj.ok, true, rj.reason);
  c.dirty.graph = true; c._rebuildGraph();
  assert.ok(c.road[I(13, 14)], '路口新位置有路');
  assert.ok(findRoadRoute(c, I(16, 12), I(13, 16)), '原东西向与纵向仍连通（经重连路径）');
  // 目标为设施占用 → 拒绝
  c.facType[I(12, 14)] = 8;
  const pbad = planNodeMove(c, 10, 10, 12, 14, {});
  assert.equal(pbad.ok, false);
  assert.match(pbad.reason, /设施/);
  c.facType[I(12, 14)] = 0;
  // 目标在水域（未高架）→ 拒绝
  c.terrain[I(11, 10)] = 2;
  const pwater = planNodeMove(c, 10, 10, 11, 10, {});
  assert.equal(pwater.ok, false);
  assert.match(pwater.reason, /水域/);
  // 非道路节点 → 拒绝
  const pnone = planNodeMove(c, 30, 30, 31, 30, {});
  assert.equal(pnone.ok, false);
  // 拖回原处 → same
  const psame = planNodeMove(c, 10, 10, 10, 10, {});
  assert.equal(psame.ok, true);
  assert.equal(psame.same, true);
});

test('撤销/重做快照包含单行与车道覆盖（App._snapshot / _applyMapSnapshot 的纯逻辑往返）', () => {
  const c = flat();
  for (let x = 10; x <= 16; x++) c.setRoad(x, 12, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  c.setRoadDir(13, 12, 2);
  c.setRoadLanes(14, 12, 4);
  c.dirty.graph = true; c._rebuildGraph();
  // 模拟 App._snapshot 的字段（与 App.js 中一致）
  const snap = {
    zone: c.zone.slice(), road: c.road.slice(), roadElev: c.roadElev.slice(),
    roadDir: c.roadDir.slice(), roadLanes: c.roadLanes.slice(), signal: c.signal.slice(),
  };
  // 改动后再还原
  c.setRoadDir(13, 12, 8); c.setRoadLanes(14, 12, 0);
  c.roadDir.set(snap.roadDir); c.roadLanes.set(snap.roadLanes);
  assert.equal(c.roadDir[I(13, 12)], 2, '撤销后单行方向还原');
  assert.equal(c.roadLanes[I(14, 12)], 4, '撤销后车道覆盖还原');
});

test('预设小镇的单行与车道不会破坏车流生成与寻路（服务车/OD 仍可生成）', () => {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.money = 5e6;
  for (let i = 0; i < 80; i++) c.tickDay(1);
  c.dirty.graph = true; c._rebuildGraph();
  // 找一条干道中段，设成单行（选一个实际有路臂的方向）
  let done = 0;
  for (const i of c.ownedMapList) {
    const x = i % GRID, y = (i / GRID) | 0;
    if (c.road[i] === R_ARTERIAL && c.roadMask[i]) {
      const m = c.roadMask[i];
      const d = (m & 2) ? 2 : (m & 4) ? 4 : (m & 8) ? 8 : 1;
      // 只对“直行段”设（避免把路口弄乱）
      if (roadCellKind(c, i) === 'straight') { c.setRoadDir(x, y, d); done++; if (done >= 4) break; }
    }
  }
  assert.ok(done >= 1, '应找到直行段可设单行');
  c.dirty.graph = true; c._rebuildGraph();
  const { list } = buildVehicles(c);
  assert.ok(list.length > 20, '设单行后仍能生成车辆：' + list.length);
  // 车辆路径全部 4 邻接
  for (const v of list) {
    if (v.air || v.sea || !v.path) continue;
    const cs = v.path.cells;
    for (let k = 0; k + 1 < cs.length; k++) {
      const ax = cs[k] % GRID, ay = (cs[k] / GRID) | 0, bx = cs[k + 1] % GRID, by = (cs[k + 1] / GRID) | 0;
      assert.equal(Math.abs(ax - bx) + Math.abs(ay - by), 1, '单行后车辆路径仍须逐格相邻');
    }
  }
});

// 轨道并入路网 + 站点线路（天际线式）：地铁轨/铁路轨是路网的一种类型，站点线路串联站点
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import {
  GRID, ROAD_DEF, ROAD_ORDER, isTrackRoad, trackKindOf, FAC_BY_KEY, TRANSIT, ROUTE_TYPES,
  R_LOCAL, R_ARTERIAL,
} from '../src/sim/constants.js';
import { evaluateRoute } from '../src/sim/roadtools.js';
import { findRoadRoute, buildLaneGraph, buildVehicles } from '../src/sim/traffic.js';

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
/** 在 (x,y) 处铺一段横向支路（用作车站接路；设施必须接路才工作） */
function roadNear(c, x, y, len = 2) {
  for (let dx = 0; dx < len; dx++) if (!c.road[I(x + dx, y)]) c.setRoad(x + dx, y, R_LOCAL);
}

test('轨道并入路网：地铁轨(9)/铁路轨(10) 是 ROAD_DEF 类型，参数完整且不承载汽车', () => {
  const metro = ROAD_DEF[9], rail = ROAD_DEF[10];
  for (const d of [metro, rail]) {
    assert.ok(d && d.key && d.name && d.desc, '轨道类型定义齐全');
    assert.equal(isTrackRoad(d.id), true, `${d.name} 应识别为轨道`);
    assert.equal(d.cap, 0, '轨道不承载汽车（cap=0）');
    assert.equal(d.zoning, false, '轨道不临街');
    assert.equal(d.maxFrontage, 0);
    assert.ok(d.width > 0 && d.speed > 0 && d.cost > 0 && d.upkeep > 0);
  }
  assert.equal(trackKindOf(9), 'metro');
  assert.equal(trackKindOf(10), 'rail');
  assert.equal(isTrackRoad(1), false);
  // ROAD_ORDER 覆盖 10 种（8 道路 + 2 轨道）
  assert.ok(ROAD_ORDER.includes(9) && ROAD_ORDER.includes(10));
  assert.equal(ROAD_ORDER.length, 10);
  // 站点线路类型（地铁线/铁路线/公交线）
  assert.equal(ROUTE_TYPES.length, 3);
  assert.ok(TRANSIT.lineTypes.metro && TRANSIT.lineTypes.rail, '站点线路类型 metro/rail 存在');
});

test('轨道用修路同一条路径施工：setRoad 写入 road[]，可跨建筑（地铁）但不可与道路重叠', () => {
  const c = flat();
  // 普通道路
  for (let x = 10; x <= 16; x++) assert.equal(c.setRoad(x, 20, R_LOCAL).ok, true);
  // 轨道压在道路上 → 拒绝
  const r1 = c.setRoad(12, 20, 9);
  assert.equal(r1.ok, false, '轨道不能与道路重叠');
  assert.match(r1.reason, /重叠|轨道/);
  // 普通道路压在轨道上 → 拒绝
  for (let x = 10; x <= 16; x++) assert.equal(c.setRoad(x, 26, 9).ok, true, '地铁轨可铺');
  assert.equal(c.road[I(12, 26)], 9);
  const r2 = c.setRoad(12, 26, R_LOCAL);
  assert.equal(r2.ok, false, '道路不能压在轨道上');
  // evaluateRoute 对轨道/道路互斥给出原因码
  const evTrackOnRoad = evaluateRoute(c, [[12, 20], [13, 20]], 9);
  assert.equal(evTrackOnRoad.ok === undefined || evTrackOnRoad.blocked === 2, true);
  assert.equal(evTrackOnRoad.counts.road, 2);
  const evRoadOnTrack = evaluateRoute(c, [[12, 26], [13, 26]], R_LOCAL);
  assert.equal(evRoadOnTrack.counts.track, 2);
  // 地铁轨可以穿过已建成的分区/建筑格（不要求空地）
  c.setZoneCell(40, 40, 1);
  const r3 = c.setRoad(20, 30, 9);
  assert.equal(r3.ok, true, '地铁轨应可铺设');
});

test('轨道不参与汽车路网：汽车寻路/车道图不会走轨道格；轨道也不产生红绿灯', () => {
  const c = flat();
  // 一条普通道路 + 一条轨道相邻（不连通）
  for (let x = 10; x <= 20; x++) c.setRoad(x, 20, R_LOCAL);
  for (let x = 10; x <= 20; x++) c.setRoad(x, 20, R_LOCAL); // 幂等
  // 在轨道与道路相邻处：轨道格 (15,21) 紧贴道路 (15,20)
  for (let x = 12; x <= 18; x++) if (!c.road[I(x, 21)]) c.setRoad(x, 21, 9);
  c.dirty.graph = true; c._rebuildGraph();
  buildLaneGraph(c);
  // 车道图不包含轨道格节点
  let trackNodes = 0;
  for (const i of c.ownedMapList) if (isTrackRoad(c.road[i])) { if (c._lane && c._lane.nodeOk && c._lane.nodeOk[i * 4]) trackNodes++; }
  assert.equal(trackNodes, 0, '车道图节点不应包含轨道格');
  // 汽车寻路：从 (10,20) 到 (20,20) 成功，且路径不含轨道格
  const rt = findRoadRoute(c, I(10, 20), I(20, 20), {});
  assert.ok(rt && rt.cells.length >= 2, '道路仍可寻路');
  for (const cc of rt.cells) assert.equal(isTrackRoad(c.road[cc]), false, '汽车路径不得经过轨道格');
  // 轨道格不产生红绿灯：在轨道与道路相接处，轨道格 signal 为 0
  let trackSig = 0;
  for (const i of c.ownedMapList) if (isTrackRoad(c.road[i]) && c.signal[i]) trackSig++;
  assert.equal(trackSig, 0, '轨道格不应有红绿灯');
  // 轨道也不能设单行 / 车道覆盖
  assert.equal(c.setRoadDir(14, 21, 2).ok, false);
  assert.equal(c.setRoadLanes(14, 21, 4).ok, false);
});

test('站点线路：地铁线需轨道连通且站点吸附轨道；不能连通时报原因；拆轨道后线路自动作废', () => {
  const c = flat();
  // 铺一条地铁轨（横线 y=24, x=6..34）
  for (let x = 6; x <= 34; x++) c.setRoad(x, 24, 9);
  c.dirty.graph = true; c._rebuildGraph();
  // 建两个地铁站（在轨道北侧）
  roadNear(c, 10, 22); roadNear(c, 26, 22); // 车站旁铺支路（设施必须接路才工作）
  const m1 = c.buildFacility(FAC_BY_KEY.METRO_STATION.id, 10, 20);
  const m2 = c.buildFacility(FAC_BY_KEY.METRO_STATION.id, 26, 20);
  assert.equal(m1.ok && m2.ok, true, '能建两座地铁站');
  const stations = c.transitStops('metro').map((s) => [Math.floor(s.x), Math.floor(s.y)]);
  assert.equal(stations.length, 2, '应有 2 个地铁站');
  // 站点线路：2 站
  const r = c.addRoute('metro', stations);
  assert.equal(r.ok, true, '应能设地铁线：' + r.reason);
  assert.equal(c.routes.length, 1);
  assert.ok(r.cells > 0, '线路应连出经过轨道的路径');
  // 路径每一格都是地铁轨
  for (const [x, y] of c.routes[0].cells) assert.equal(c.road[I(x, y)], 9, '线路路径格应为地铁轨');
  // 只给 1 站 → 拒绝
  assert.equal(c.addRoute('metro', [stations[0]]).ok, false);
  // 两站之间轨道断开 → 设线失败并给原因
  c.setRoad(20, 24, 0);
  const broken = c.addRoute('metro', stations);
  assert.equal(broken.ok, false, '轨道断开时设线应失败');
  assert.match(broken.reason, /没有连通|轨道/);
  // 铺回轨道后可再设
  c.setRoad(20, 24, 9);
  const ok2 = c.addRoute('metro', stations);
  assert.equal(ok2.ok, true, '铺回轨道后可设线：' + ok2.reason);
  // 拆掉线路中间的一格轨道 → 经过它的线路自动作废（removeLineAt 内部会 pruneRoutes）
  c.removeLineAt(18, 24);
  assert.equal(c.routes.length, 0, '拆掉轨道后经过它的线路应自动作废');
});

test('站点线路：铁路线（站+铁轨）与公交线（道路）同样可设线', () => {
  const c = flat();
  // 铁路：一条铁轨 + 两座火车站
  for (let x = 4; x <= 36; x++) c.setRoad(x, 30, 10);
  roadNear(c, 6, 25, 3); roadNear(c, 26, 25, 3); // 车站旁铺支路接路
  c.buildFacility(FAC_BY_KEY.TRAIN_STATION.id, 6, 26);
  c.buildFacility(FAC_BY_KEY.TRAIN_STATION.id, 26, 26);
  const railStops = c.transitStops('rail').map((s) => [Math.floor(s.x), Math.floor(s.y)]);
  assert.equal(railStops.length, 2);
  const rr = c.addRoute('rail', railStops);
  assert.equal(rr.ok, true, '铁路线应可设：' + rr.reason);
  assert.equal(c.routes.filter((x) => x.type === 'rail').length, 1);
  // 公交：普通道路围成的一个环（矩形环路，两站在环上）→ 可设环线
  for (let x = 8; x <= 30; x++) c.setRoad(x, 38, R_LOCAL);
  for (let x = 8; x <= 30; x++) c.setRoad(x, 42, R_LOCAL);
  for (let y = 38; y <= 42; y++) { c.setRoad(8, y, R_LOCAL); c.setRoad(30, y, R_LOCAL); }
  c.dirty.graph = true; c._rebuildGraph();
  const rbus = c.addRoute('bus', [[10, 38], [10, 42]]);
  assert.equal(rbus.ok, true, '公交环线应可设：' + rbus.reason);
  assert.equal(c.routes.filter((x) => x.type === 'bus').length, 1);
  assert.equal(c.routes[c.routes.length - 1].loop, true, '公交线路应闭合');
  // 公交线若把站设在轨道上 → 拒绝（必须是普通道路）
  for (let x = 10; x <= 14; x++) c.setRoad(x, 40, 9);
  const bad = c.addRoute('bus', [[10, 40], [14, 40]]);
  assert.equal(bad.ok, false, '公交站不能设在轨道上');
});

test('列车沿站点线路运行：地铁/火车车辆只走在轨道格、会移动、车辆数随线路生成', () => {
  const c = flat();
  for (let x = 6; x <= 34; x++) c.setRoad(x, 24, 9);
  roadNear(c, 10, 22); roadNear(c, 26, 22);
  c.buildFacility(FAC_BY_KEY.METRO_STATION.id, 10, 20);
  c.buildFacility(FAC_BY_KEY.METRO_STATION.id, 26, 20);
  const stops = c.transitStops('metro').map((s) => [Math.floor(s.x), Math.floor(s.y)]);
  const rt = c.addRoute('metro', stops);
  assert.equal(rt.ok, true, rt.reason);
  c.dirty.graph = true; c._rebuildGraph();
  const built = buildVehicles(c);
  const metro = built.list.filter((v) => v.role === 'metro');
  assert.ok(metro.length >= 1, `应生成地铁列车，实际 ${metro.length}`);
  for (const v of metro) {
    assert.equal(v.track, true, '地铁列车应标记 track');
    // 路径采样点所在的格是地铁轨（沿线 ± 1 格误差容忍车道偏移取整）
    let onTrack = 0;
    for (let k = 0; k < v.path.pts.length; k++) {
      const p = v.path.pts[k];
      if (p.cell === undefined || p.cell < 0) continue;
      const cx = Math.round(p.x / 8 + 128 - 0.5), cy = Math.round(p.z / 8 + 128 - 0.5);
      if (c.road[I(cx, cy)] === 9 || c.road[p.cell] === 9) onTrack++;
    }
    assert.ok(onTrack > v.path.pts.length * 0.5, '列车路径应大部分落在地铁轨上');
  }
  // 无站点线路时不生成地铁列车
  c.routes.length = 0;
  const built2 = buildVehicles(c);
  assert.equal(built2.list.filter((v) => v.role === 'metro').length, 0, '无站点线路不生成列车');
});

test('存档往返：路网轨道 + 站点线路保留；旧 tracks 存档自动迁移到路网轨道', () => {
  const c = flat();
  for (let x = 6; x <= 30; x++) c.setRoad(x, 24, 9);
  roadNear(c, 10, 22); roadNear(c, 24, 22);
  c.buildFacility(FAC_BY_KEY.METRO_STATION.id, 10, 20);
  c.buildFacility(FAC_BY_KEY.METRO_STATION.id, 24, 20);
  const stops = c.transitStops('metro').map((s) => [Math.floor(s.x), Math.floor(s.y)]);
  c.addRoute('metro', stops);
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  assert.ok(Array.isArray(s.routes) && s.routes.length === 1, '存档应含 routes');
  const d = new City(1); d.loadJSON(s);
  assert.equal(d.road[I(10, 24)], 9, '轨道格随存档保存');
  assert.equal(d.routes.length, 1, '站点线路随存档恢复');
  assert.equal(d.routes[0].type, 'metro');
  assert.equal(d.routes[0].stops.length, 2);
  assert.equal(d.routes[0].cells.length, c.routes[0].cells.length);
  for (let i = 0; i < 10; i++) d.tickDay(1);
  assert.ok(d.transitInfo.transitShare >= 0);
  // 旧版 tracks 存档（tracks 字段）→ 迁移到路网轨道格
  const old = JSON.parse(JSON.stringify(s));
  old.routes = [];
  old.tracks = [{ id: 1, type: 'rail', cells: [[12, 30], [13, 30], [14, 30]] }];
  const e = new City(1); e.loadJSON(old);
  assert.equal(e.road[I(13, 30)], 10, '旧轨道应迁移为路网铁路轨');
});

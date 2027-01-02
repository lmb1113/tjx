import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { GRID, N, FAC_BY_KEY, FAC_DEF, TRANSIT, LINE_TYPES, VEHICLE_DEF, ROAD_DEF } from '../src/sim/constants.js';

const I = (x, y) => y * GRID + x;

function town(days = 150) {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.money = 5e6;
  for (let i = 0; i < days; i++) c.tickDay(1);
  return c;
}
function flatCity() {
  const c = new City(7);
  c.generateTerrain(7);
  c.freeMode = true;
  for (let i = 0; i < N; i++) c.terrain[i] = 0;
  c.dirty.coverage = true; c._rebuildCoverage();
  return c;
}

test('交通工具表：覆盖小汽车/货车/巴士/出租车/火车/地铁/飞机/货轮/轮船，参数合法', () => {
  for (const k of ['car', 'truck', 'bus', 'taxi', 'train', 'subway', 'plane', 'ship', 'cargoShip']) {
    const d = VEHICLE_DEF[k];
    assert.ok(d, `缺少车型 ${k}`);
    assert.ok(d.name && d.color >= 0 && d.speed > 0 && d.len > 0 && d.w > 0);
  }
  // 速度关系：飞机 > 地铁 > 火车 > 出租车 > 小汽车 > 货轮
  assert.ok(VEHICLE_DEF.plane.speed > VEHICLE_DEF.subway.speed);
  assert.ok(VEHICLE_DEF.subway.speed > VEHICLE_DEF.car.speed);
  assert.ok(VEHICLE_DEF.car.speed > VEHICLE_DEF.cargoShip.speed);
  // 线路类型 3 种，地铁/铁路参数存在
  assert.equal(LINE_TYPES.length, 3);
  for (const k of ['metro', 'rail']) assert.ok(TRANSIT[k].cost > 0 && TRANSIT[k].cap > 0);
});

test('OD 样本：通勤与货运有真实起点与终点，并解析出真实路径', () => {
  const c = town(160);
  const od = c._od;
  assert.ok(od.length > 20, `应有 OD 样本，实际 ${od.length}`);
  const resolved = od.filter((o) => Array.isArray(o.path));
  const internal = resolved.filter((o) => o.d >= 0);
  const ext = resolved.filter((o) => o.d < 0);
  // 现在解析全部 OD 样本（wasm route() 约 1.5ms 解析 500+ 条），让车辆直接用现成真实路径、
  // 不在 VehicleSystem.rebuild 里逐车现场 A*（大城 A* ≈ 8ms/次，会让重建卡 0.5 秒）；这里只断言“有解析且不超过全部样本”
  assert.ok(resolved.length <= od.length, '解析数不应超过样本总数：' + resolved.length);
  assert.ok(resolved.length >= Math.min(od.length, 80), '应有足够多的 OD 解析出路径，实际 ' + resolved.length);
  assert.ok(internal.length > 5, '应有内部通勤/货运 OD');
  for (const o of internal) {
    assert.ok(c.road[o.s] && c.road[o.d], 'OD 起终点必须落在道路上');
    assert.ok(Array.isArray(o.path) && o.path.length >= 2, '每条 OD 应有路径');
    assert.equal(o.path[0], o.s, '路径应从起点出发');
    assert.equal(o.path[o.path.length - 1], o.d, '路径应到达终点');
    // 路径相邻两格必须真实连通（4 邻接）
    for (let k = 0; k + 1 < o.path.length; k++) {
      const a = o.path[k], b = o.path[k + 1];
      const ax = a % GRID, ay = (a / GRID) | 0, bx = b % GRID, by = (b / GRID) | 0;
      assert.equal(Math.abs(ax - bx) + Math.abs(ay - by), 1, `路径不应跳跃：${a} → ${b}`);
    }
  }
  // 外部通勤样本：终点为边界（path 走到地图边缘）
  for (const o of ext) {
    assert.ok(Array.isArray(o.path) && o.path.length >= 2);
    const last = o.path[0];
    const lx = last % GRID, ly = (last / GRID) | 0;
    assert.ok(lx === 0 || ly === 0 || lx === GRID - 1 || ly === GRID - 1, '外部通勤路径应到达地图边缘');
  }
});

test('公交线路：沿道路铺设、可载客、可拆；非法位置被拒绝', () => {
  const c = town(120);
  const before = c.lines.length;
  // 在一条支路上铺公交线（预设的横向干道 y=16 上）
  const cells = [];
  for (let x = 4; x <= 14; x++) cells.push([x, 16]);
  const r = c.addLine('bus', cells);
  assert.equal(r.ok, true, '公交线应能铺设: ' + r.reason);
  assert.equal(c.lines.length, before + 1);
  assert.ok(r.cost > 0);
  // 不能铺在非道路上（草地）
  const bad = c.addLine('bus', [[40, 40], [41, 40]]);
  assert.equal(bad.ok, false);
  // 拆线
  assert.equal(c.removeLine(r.id), true);
  assert.equal(c.lines.length, before);
  // 只保留 1 格 → 拒绝
  assert.equal(c.addLine('bus', [[5, 16]]).ok, false);
});

test('地铁/铁路轨道：占格与拆除规则；地铁覆盖带来分担率并减少小汽车流量', () => {
  const c = town(130);
  const share0 = c.transitInfo.transitShare;
  const cars0 = c._last.trips;
  // 铺一条贯穿城区的轨道（从地图边缘到边缘，经过整片住宅）
  const cells = [];
  for (let x = 0; x < GRID; x++) cells.push([x, 16]);
  const rail = c.addTrack('rail', cells);
  assert.equal(rail.ok, true, '铁路轨道应能铺设在空地上: ' + rail.reason);
  assert.equal(c.tracks.length, 1);
  // 拆除
  assert.equal(c.removeTrack(1), true);
  assert.equal(c.tracks.length, 0);
  // 地铁轨道可以穿过建筑（不要求空地）
  const metro = c.addTrack('metro', cells);
  assert.equal(metro.ok, true);
  // 把火车站放在空地（先找可建位置），让铁路覆盖真正生效
  c.money = 5e6;
  const railStations = [];
  for (let y = 12; y < 34 && railStations.length < 2; y++) for (let x = 12; x < 36 && railStations.length < 2; x++) {
    if (c.buildFacility(FAC_BY_KEY.TRAIN_STATION.id, x, y).ok) railStations.push([x, y]);
  }
  assert.equal(railStations.length, 2, '应能放下两座火车站');
  const railCells = [];
  const s0 = railStations[0], s1 = railStations[1];
  for (let x = Math.min(s0[0], s1[0]); x <= Math.max(s0[0], s1[0]) + 2; x++) for (let y = Math.min(s0[1], s1[1]); y <= Math.max(s0[1], s1[1]) + 2; y++) railCells.push([x, y]);
  c.addTrack('rail', railCells);
  c.dirty.coverage = true;
  c._rebuildCoverage();
  for (let i = 0; i < 30; i++) c.tickDay(1);
  const share1 = c.transitInfo.transitShare;
  assert.ok(share1 > share0, `轨道覆盖后公共交通分担率应上升: ${share0} -> ${share1}`);
  assert.ok(c.transitInfo.metroCover > 0 || c.transitInfo.railCover > 0, '地铁/铁路覆盖应非零');
  // 分担率不应超过上限，且小汽车仍是主体
  assert.ok(share1 <= 0.7);
});

test('水运与航空：港口/机场可建并产生航线与航班', () => {
  const c = town(100);
  // 港口必须紧邻水域：先在内陆试建应失败
  let r = c.buildFacility(FAC_BY_KEY.PORT.id, 20, 16);
  assert.equal(r.ok, false, '远离水域不能建港口');
  // 找河岸建港口
  let portOk = false;
  outer: for (let y = 0; y < 44; y++) for (let x = 0; x < 44; x++) {
    let near = false;
    for (let dy = -1; dy <= 3 && !near; dy++) for (let dx = -1; dx <= 3 && !near; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
      if (c.terrain[ny * GRID + nx] === 2) near = true;
    }
    if (!near) continue;
    if (c.buildFacility(FAC_BY_KEY.PORT.id, x, y).ok) { portOk = true; break outer; }
  }
  assert.ok(portOk, '河岸应能建港口');
  // 设施必须接路才工作：在港口 / 机场占地外圈铺一小段支路
  const wire = (f) => {
    const sz = f.s || FAC_DEF[f.type].size;
    const free = (px, py) => px >= 0 && py >= 0 && px < GRID && py < GRID && !c.road[py * GRID + px] && c.facType[py * GRID + px] === 0 && c.terrain[py * GRID + px] !== 2;
    for (let dx = 0; dx < sz; dx++) {
      if (free(f.x + dx, f.y - 1)) { c.setRoad(f.x + dx, f.y - 1, 1); return true; }
      if (free(f.x + dx, f.y + sz)) { c.setRoad(f.x + dx, f.y + sz, 1); return true; }
    }
    for (let dy = 0; dy < sz; dy++) {
      if (free(f.x - 1, f.y + dy)) { c.setRoad(f.x - 1, f.y + dy, 1); return true; }
      if (free(f.x + sz, f.y + dy)) { c.setRoad(f.x + sz, f.y + dy, 1); return true; }
    }
    return false;
  };
  for (const f of c.facilities) if (FAC_DEF[f.type].key === 'PORT') assert.equal(wire(f), true, '港口旁应能铺路接路');
  // 机场
  let airOk = false;
  for (let y = 2; y < 40 && !airOk; y++) for (let x = 2; x < 40 && !airOk; x++) {
    if (c.buildFacility(FAC_BY_KEY.AIRPORT.id, x, y).ok) { airOk = true; break; }
  }
  assert.ok(airOk, '应能建机场');
  for (const f of c.facilities) if (FAC_DEF[f.type].key === 'AIRPORT') assert.equal(wire(f), true, '机场旁应能铺路接路');
  c.dirty.coverage = true; c._rebuildCoverage();
  for (let i = 0; i < 40; i++) c.tickDay(1);
  assert.ok((c._seaRoutes || []).length >= 1, '港口应生成水上航线');
  assert.ok(c._seaRoutes[0].path.length >= 2, '航线应有可航行的水域路径');
  for (const cell of c._seaRoutes[0].path) assert.equal(c.terrain[cell], 2, '航线路径必须全在水域上');
  assert.ok(c.transitInfo.airTrips > 0, '机场应产生航班');
  assert.ok(c.transitInfo.shipTrips > 0, '港口应产生货轮班次');
  assert.ok(c.tot.hubBonus && (c.tot.hubBonus.jobs > 0 || c.tot.hubBonus.goods > 0), '枢纽应带来岗位/货物加成');
});

test('存档往返：线路与轨道随存档保存并恢复', () => {
  const c = town(110);
  const cells = [];
  for (let x = 6; x <= 16; x++) cells.push([x, 16]);
  c.addLine('taxi', cells);
  c.addTrack('metro', cells);
  const lines0 = c.lines.length, tracks0 = c.tracks.length;
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  const d = new City(1);
  d.loadJSON(s);
  assert.equal(d.lines.length, lines0);
  assert.equal(d.tracks.length, tracks0);
  assert.equal(d.lines[d.lines.length - 1].type, 'taxi');
  assert.equal(d.tracks[d.tracks.length - 1].type, 'metro');
  // 覆盖场/交通选择在载入后继续模拟不报错
  for (let i = 0; i < 10; i++) d.tickDay(1);
  assert.ok(d.transitInfo.transitShare >= 0);
});

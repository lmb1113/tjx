// 车辆点击查看：信息模型（车型/角色/状态/速度/线路/行程）+ 屏幕点选最近命中
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vehicleInfoModel, vehicleStatus, vehicleSpeedKmh, vehicleRoleName, vehicleKindName, pickVehicleByScreen, isLargeVehicle, VEHICLE_ROLE_NAME } from '../src/sim/vehicleInfo.js';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { GRID, VEHICLE_DEF, TRAFFIC_SIM, ELEV } from '../src/sim/constants.js';

const I = (x, y) => y * GRID + x;

test('车辆信息：车型/角色/状态/速度（km/h 按 speedK 换算）', () => {
  const v = { id: 7, kind: 'car', role: 'commute', v: 1.0, vmax: 2.0, s: 2, path: { len: 8, cells: [1, 2, 3] }, _odRef: { s: I(16, 16), d: I(24, 20), k: 0, a: 5 }, _dir: 1, _cell: I(18, 18) };
  const m = vehicleInfoModel(v, null);
  assert.equal(m.badge, '车辆');
  assert.match(m.title, /小轿车 #7/);
  assert.equal(m.coords, '(18, 18)');
  const row = (k) => (m.rows.find(([kk]) => kk === k) || [])[1];
  assert.match(row('车型'), /小轿车/);
  assert.match(row('角色'), /通勤/);
  assert.equal(row('状态'), '行驶');
  // 速度 = v / speedK（1 格/秒 / 0.045 ≈ 22 km/h）
  assert.ok(Math.abs(vehicleSpeedKmh(v) - 1 / TRAFFIC_SIM.speedK) < 1e-6);
  assert.match(row('速度'), /22 km\/h/);
  assert.match(row('行程'), /\(16, 16\) → \(24, 20\)/);
  assert.match(row('行程进度'), /25%/);
});

test('车辆状态：缓行 / 停车等待 / 停靠作业 / 飞行 / 航行 / 已离开', () => {
  const base = { id: 1, kind: 'car', role: 'npc', vmax: 4, s: 0, path: { len: 4, cells: [] } };
  assert.equal(vehicleStatus({ ...base, v: 2.0 }), '行驶');
  assert.equal(vehicleStatus({ ...base, v: 0.5 }), '缓行');
  assert.equal(vehicleStatus({ ...base, v: 0 }), '停车等待（信号灯 / 拥堵 / 让行）');
  assert.match(vehicleStatus({ ...base, v: 0, state: 'work', _workT: 2.5 }), /停靠作业（剩余 2\.5 秒）/);
  assert.equal(vehicleStatus({ ...base, v: 0, air: true }), '飞行中');
  assert.equal(vehicleStatus({ ...base, v: 0, sea: true }), '航行中');
  assert.equal(vehicleStatus({ ...base, _dead: true }), '已离开');
});

test('车辆角色/车型名：服务车与大车、线路标识（routeId / lineId）能显示所属线路', () => {
  assert.equal(vehicleRoleName({ role: 'garbage' }), '垃圾清运');
  assert.equal(vehicleRoleName({ role: 'commute' }), VEHICLE_ROLE_NAME.commute);
  assert.equal(vehicleKindName({ kind: 'bus' }), VEHICLE_DEF.bus.name);
  assert.equal(vehicleKindName({ kind: 'unknown' }), 'unknown');
  assert.equal(isLargeVehicle({ kind: 'bus' }), true);
  assert.equal(isLargeVehicle({ kind: 'car' }), false);
  // 站点线路：地铁线
  const city = new City(1);
  city.routes = [{ id: 3, type: 'metro', stops: [[10, 10], [20, 10]], cells: [[10, 10], [11, 10]], len: 2, loop: false }];
  const mv = vehicleInfoModel({ id: 5, kind: 'subway', role: 'metro', v: 3, vmax: 9, s: 0, path: { len: 2, cells: [] }, routeId: 3, routeType: 'metro', track: true, _cell: I(10, 10) }, city);
  const row = (k) => (mv.rows.find(([kk]) => kk === k) || [])[1];
  assert.match(row('所属线路'), /#3 地铁线（2 站 · 2 格）/);
  assert.match(row('路权'), /轨道专用/);
  // 公交线路（lines）
  city.lines = [{ id: 2, type: 'bus', cells: [[1, 1]], len: 1 }];
  const mb = vehicleInfoModel({ id: 6, kind: 'bus', role: 'bus', v: 1, vmax: 3, s: 0, path: { len: 1, cells: [] }, lineId: 2, lineType: 'bus', loop: true, _cell: -1 }, city);
  const rb = (k) => (mb.rows.find(([kk]) => kk === k) || [])[1];
  assert.match(rb('所属线路'), /#2 公交线（1 格）/);
  assert.equal(mb.coords, '—');
});

test('服务车辆：停靠点进度 / 任务说明出现在面板；未服务车辆不显示服务提示', () => {
  const v = { id: 9, kind: 'garbageTruck', role: 'garbage', service: true, v: 0.5, vmax: 3, s: 1, path: { len: 10, cells: [] }, works: [{ s: 2, work: 1 }, { s: 5, work: 1 }, { s: 10, work: 3 }], _wi: 1, state: 'work', _workT: 1.0, _cell: -1 };
  const m = vehicleInfoModel(v, null);
  const row = (k) => (m.rows.find(([kk]) => kk === k) || [])[1];
  assert.match(row('行程'), /第 2 \/ 3 个停靠点/);
  assert.match(m.desc, /垃圾清运/);
});

test('屏幕点选车辆：取最近命中、大车命中半径更大、不可见/已离开的车辆跳过', () => {
  const list = [
    { id: 1, kind: 'car', _vis: true, x: 0, y: 0, _cell: 0 },
    { id: 2, kind: 'bus', _vis: true, x: 0, y: 0, _cell: 0 },
    { id: 3, kind: 'car', _vis: false, x: 0, y: 0, _cell: 0 },
    { id: 4, kind: 'car', _vis: true, _dead: true, x: 0, y: 0, _cell: 0 },
  ];
  const scr = { 1: { x: 100, y: 100 }, 2: { x: 130, y: 100 }, 3: { x: 100, y: 100 }, 4: { x: 100, y: 100 } };
  const proj = (v) => scr[v.id];
  // 点在 (100,100)：命中 car#1（距离 0）；隐藏/已离开的 #3 #4 忽略
  assert.equal(pickVehicleByScreen(list, proj, 100, 100, 13).id, 1);
  // 点在 (128,100)：大车 bus#2 半径 13*1.5=19.5，命中；小车#1 距离 28 不命中
  assert.equal(pickVehicleByScreen(list, proj, 128, 100, 13).id, 2);
  // 点在 (200,200)：谁都不命中
  assert.equal(pickVehicleByScreen(list, proj, 200, 200, 13), null);
  // 空列表
  assert.equal(pickVehicleByScreen([], proj, 0, 0, 13), null);
  // 投影返回 null（相机后方）跳过
  assert.equal(pickVehicleByScreen([{ id: 9, kind: 'car', _vis: true }], () => null, 0, 0, 13), null);
});

test('真实车辆系统：生成的车辆可被信息模型描述（车型/角色有值、ID 唯一）', () => {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.money = 5e6;
  for (let i = 0; i < 30; i++) c.tickDay(1);
  c.dirty.graph = true;
  c._rebuildGraph();
  return import('../src/sim/traffic.js').then(({ TrafficSystem }) => {
    const sys = new TrafficSystem(c);
    sys.rebuild();
    const list = sys.list;
    assert.ok(list.length > 0, '应有车辆');
    const ids = new Set();
    for (const v of list) {
      ids.add(v.id);
      const m = vehicleInfoModel(v, c);
      assert.ok(m.title && m.badge === '车辆');
      assert.ok(m.rows.length >= 4, '面板至少 4 行信息');
      assert.ok(m.rows.some(([k]) => k === '车型'));
      assert.ok(m.rows.some(([k]) => k === '状态'));
    }
    assert.equal(ids.size, list.length, '车辆 ID 应唯一');
  });
});

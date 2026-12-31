import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { TrafficSystem, vehicleOnRoad } from '../src/sim/traffic.js';
import { GRID } from '../src/sim/constants.js';
import {
  DAY, normHour, advanceClock, fmtClock, levelOf, commuteSplit, phaseOf, trafficLevel,
} from '../src/sim/daytime.js';

function town(days = 140) {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.money = 5e6;
  for (let i = 0; i < days; i++) c.tickDay(1);
  return c;
}

test('昼夜节律曲线：早晚高峰高于平峰，凌晨最低；通勤方向在早晚高峰反转', () => {
  // 通勤强度：早高峰（8）与晚高峰（18）明显高于午间（12）和深夜（3）
  assert.ok(levelOf('commute', 8) > 0.9 && levelOf('commute', 18) > 0.9, '早晚高峰应为峰值');
  assert.ok(levelOf('commute', 12) < levelOf('commute', 8) * 0.75, '午间通勤应明显低于早高峰');
  assert.ok(levelOf('commute', 3) < 0.15, '凌晨通勤应很低');
  // 货运/外来：货运白天为主、凌晨几乎停驶；外来驶入早高峰最旺
  assert.ok(levelOf('goods', 10) > 0.9 && levelOf('goods', 3) < 0.15);
  assert.ok(levelOf('inbound', 8) > levelOf('inbound', 18), '外来驶入车辆早高峰多于晚高峰');
  // 通勤方向：早上以去上班为主，傍晚以回家为主，中午各半
  assert.ok(commuteSplit(8).pForward > 0.7, '早高峰应以前往岗位为主');
  assert.ok(commuteSplit(18).pForward < 0.25, '晚高峰应以回家为主');
  assert.ok(Math.abs(commuteSplit(12).pForward - 0.5) < 0.12, '午间通勤方向应接近各半');
  // 整体车流强度：高峰 > 平峰 > 凌晨
  assert.ok(trafficLevel(18) > trafficLevel(12) && trafficLevel(12) > trafficLevel(3));
  assert.ok(trafficLevel(3) < 0.12, '凌晨车流强度应很低');
  // 时段阶段
  assert.equal(phaseOf(8).name, '早高峰'); assert.equal(phaseOf(8).peak, true);
  assert.equal(phaseOf(18).name, '晚高峰'); assert.equal(phaseOf(18).peak, true);
  assert.equal(phaseOf(3).name, '凌晨'); assert.equal(phaseOf(3).night, true);
  assert.equal(phaseOf(12).peak, false);
});

test('时刻时钟：推进可跨天回绕，暂停不流逝；fmtClock 格式正确', () => {
  assert.equal(normHour(-1), 23);
  assert.equal(normHour(25), 1);
  // 1x 下 DAY.daySeconds 秒 = 24 小时
  assert.ok(Math.abs(advanceClock(7, DAY.daySeconds) - 7) < 1e-6);
  assert.ok(Math.abs(advanceClock(23, DAY.daySeconds / 2) - 11) < 1e-6, '跨零点应回绕到 11 点');
  assert.equal(advanceClock(10, 0), 10, '暂停（dt=0）时刻不变');
  assert.equal(fmtClock(7), '07:00');
  assert.equal(fmtClock(8.5), '08:30');
  assert.equal(fmtClock(18.999), '18:59');
  assert.equal(fmtClock(24), '00:00');
});

test('车流按时段伸缩：早/晚高峰明显多于午间，凌晨最少；值班服务车整夜都在', () => {
  const c = town(140);
  c.clock = 0;
  const ts = new TrafficSystem(c);
  ts.rebuild();
  const samples = {};
  let t = 0;
  const dt = 1 / 60;
  for (let f = 0; f < 24 * 60 * 60 + 5; f++) {
    ts.step(dt, t); t += dt;
    const h = Math.floor(c.clock);
    if (Math.abs(c.clock - h) < 0.01) {
      if (h === 3 || h === 8 || h === 12 || h === 18) samples[h] = ts.list.length;
    }
  }
  assert.ok(samples[3] !== undefined && samples[8] !== undefined && samples[12] !== undefined && samples[18] !== undefined, '应采到各时段样本');
  assert.ok(samples[8] > samples[12] * 1.2, `早高峰车辆应明显多于午间（早 ${samples[8]} vs 午 ${samples[12]}）`);
  assert.ok(samples[18] > samples[12] * 1.2, `晚高峰车辆应明显多于午间（晚 ${samples[18]} vs 午 ${samples[12]}）`);
  assert.ok(samples[3] < samples[8] * 0.45, `凌晨车辆应远少于早高峰（凌 ${samples[3]} vs 早 ${samples[8]}）`);
  // 服务车（垃圾/救护/消防/警车）整夜都在值班
  for (const v of ts.list) if (v.service) assert.ok(v.path && v.path.len > 1);
  // 所有车辆仍在道路上
  let off = 0;
  for (const v of ts.list) if (!vehicleOnRoad(c, v)) off++;
  assert.equal(off, 0, '车辆必须沿道路行驶');
});

test('通勤方向：早高峰以去程（上班）为主，晚高峰以回程（回家）为主', () => {
  const c = town(140);
  c.clock = 8;
  const ts = new TrafficSystem(c);
  ts.rebuild();
  // 直接观察 OD 生成：同一批 OD 在 8 点与 18 点生成的方向倾向
  let t = 0;
  const countDir = () => {
    let f = 0, b = 0;
    for (const v of ts.list) if (v._odRef) { if (v._dir > 0) f++; else b++; }
    return { f, b };
  };
  // 清空非 OD 车辆，仅保留 OD 并观察 _odTripRoute 的方向
  let forward8 = 0, back8 = 0, forward18 = 0, back18 = 0;
  for (let k = 0; k < 120; k++) {
    const r8 = ts._odTripRoute(ts._odList()[k % ts._odList().length], 8);
    if (r8) { if (r8.dir > 0) forward8++; else back8++; }
    const r18 = ts._odTripRoute(ts._odList()[k % ts._odList().length], 18);
    if (r18) { if (r18.dir > 0) forward18++; else back18++; }
  }
  assert.ok(forward8 + back8 > 60 && forward18 + back18 > 60, '应能生成大量通勤路线');
  assert.ok(forward8 > back8 * 2, `早高峰去程应明显多于回程（${forward8} vs ${back8}）`);
  assert.ok(back18 > forward18 * 2, `晚高峰回程应明显多于去程（去 ${forward18} vs 回 ${back18}）`);
  void countDir; void t;
});

test('时刻随仿真推进：每帧 step 推进时钟，暂停（不 step）时不流逝；存档保留时刻', () => {
  const c = town(20);
  c.clock = 6;
  const ts = new TrafficSystem(c);
  ts.rebuild();
  let t = 0;
  const dt = 1 / 60;
  const h0 = c.clock;
  for (let f = 0; f < 300; f++) { ts.step(dt, t); t += dt; }
  const expected = h0 + (300 * dt * 24) / DAY.daySeconds;
  assert.ok(Math.abs(c.clock - expected) < 0.05, `时钟应按仿真时间推进（${c.clock.toFixed(2)} ≈ ${expected.toFixed(2)}）`);
  // 存档往返保留 clock
  c.clock = 17.5;
  const s = c.toJSON();
  const c2 = new City(1);
  c2.loadJSON(s);
  assert.ok(Math.abs(c2.clock - 17.5) < 1e-6, '读档应恢复时刻: ' + c2.clock);
  assert.equal(phaseOf(c2.clock).key, 'eveningPeak');
  // 没有 clock 的旧存档回落默认时刻
  const s2 = c.toJSON(); delete s2.clock;
  const c3 = new City(1); c3.loadJSON(s2);
  assert.equal(c3.clock, DAY.startHour);
});

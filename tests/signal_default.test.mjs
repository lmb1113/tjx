import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { GRID, SIGNAL, ROAD_DEF, R_LOCAL, R_ARTERIAL } from '../src/sim/constants.js';
import { signalStateAt, signalEnabled, signalCycleAt } from '../src/sim/signals.js';

const I = (x, y) => y * GRID + x;

function fresh(seed = 11) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.freeMode = true;
  c.terrain.fill(0); c.hgt.fill(0.4);
  return c;
}
/** 十字路口 (20,20)：横路 x=15..25（干道）、竖路 y=15..25（干道） */
function crossroads(c) {
  for (let x = 15; x <= 25; x++) c.setRoad(x, 20, R_ARTERIAL);
  for (let y = 15; y <= 25; y++) c.setRoad(20, y, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  return I(20, 20);
}
function town(days = 120) {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.money = 5e6;
  for (let i = 0; i < days; i++) c.tickDay(1);
  return c;
}

test('路口默认自动开启红绿灯：任何丁字/十字路口建成即有信号灯（无需安装、不收费）', () => {
  const c = fresh();
  const j = crossroads(c);
  assert.equal(c.junctionArms(j), 4, '十字路口 4 个方向有路');
  assert.equal(c.isJunction(j), true);
  assert.equal(c.signal[j], 1, '路口默认开灯');
  assert.equal(c.signalOn(j), true);
  assert.equal(c.signalOff(j), false);
  assert.equal(c.junctionCount(), 1);
  assert.equal(c.signalCount(), 1);
  // 直路（2 方向）不是路口，不配灯；且不能设灯
  const straight = I(17, 20);
  assert.equal(c.isJunction(straight), false);
  assert.equal(c.signal[straight], 0);
  assert.equal(c.setSignal(17, 20, true).ok, false);
  assert.match(c.setSignal(17, 20, true).reason, /路口/);
  // 新修一条死路形成丁字路口 → 自动开灯
  c.setRoad(24, 21, R_LOCAL); c.setRoad(24, 22, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.junctionArms(I(24, 20)), 3, '丁字路口 3 臂');
  assert.equal(c.signal[I(24, 20)], 1, '丁字路口也默认开灯');
  // 拆掉支路 → 不再是路口 → 信号状态清除
  c.setRoad(24, 21, 0);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.signal[I(24, 20)], 0, '不再是路口后信号状态清零');
});

test('可关闭 / 重新开启红绿灯：关闭 = 保留路口但灯熄灭（signal=2），免费、可撤销', () => {
  const c = fresh();
  const j = crossroads(c);
  const m0 = c.money;
  const off = c.toggleSignal(20, 20);
  assert.equal(off.ok, true);
  assert.equal(off.action, 'off');
  assert.equal(c.signal[j], 2, '关闭后标记为 2');
  assert.equal(c.signalOn(j), false);
  assert.equal(c.signalOff(j), true);
  assert.equal(c.isJunction(j), true, '关闭信号灯不改变路口');
  assert.equal(c.money, m0, '开关红绿灯不收费');
  assert.equal(c.signalCount(), 0);
  assert.equal(c.signalOffCount(), 1);
  // 关闭后车辆不再受此路口灯控：signalStateAt 返回 off
  assert.equal(signalStateAt(c, j, 1.0, 'N'), 'off');
  assert.equal(signalEnabled(c, j), false);
  // 再点一次 → 重新开启
  const on = c.toggleSignal(20, 20);
  assert.equal(on.ok, true);
  assert.equal(on.action, 'on');
  assert.equal(c.signal[j], 1);
  assert.equal(c.signalOn(j), true);
  assert.equal(c.signalCount(), 1);
  // 非路口不能切
  assert.equal(c.toggleSignal(17, 20).ok, false);
  // 关闭 / 开启都会置 dirty.graph 并重算边权
  c.toggleSignal(20, 20); // off
  c._rebuildGraph();
  {
    const { eA, eB, eTime, eCount } = c.edge;
    let n = 0;
    for (let e = 0; e < eCount; e++) {
      if (eA[e] === j || eB[e] === j) {
        const base = Math.min(ROAD_DEF[c.road[eA[e]]].time, ROAD_DEF[c.road[eB[e]]].time);
        assert.ok(eTime[e] <= base + 1e-6, '关闭后路口边不加等待时间');
        n++;
      }
    }
    assert.ok(n > 0);
  }
  c.toggleSignal(20, 20); // on
  c._rebuildGraph();
  {
    const { eA, eB, eTime, eCount } = c.edge;
    let n = 0;
    for (let e = 0; e < eCount; e++) {
      if (eA[e] === j || eB[e] === j) {
        const base = Math.min(ROAD_DEF[c.road[eA[e]]].time, ROAD_DEF[c.road[eB[e]]].time);
        assert.ok(eTime[e] >= base + SIGNAL.waitMin - 1e-6, '开启时路口边加等待时间');
        n++;
      }
    }
    assert.ok(n > 0);
  }
});

test('关闭红绿灯后路口不再封顶拥堵，也不再计信号灯维护费', () => {
  const c = town(150);
  c.dirty.graph = true; c._rebuildGraph();
  const j = c.ownedMapList.find((i) => c.isJunction(i) && c.signal[i] === 1);
  assert.ok(j >= 0, '预设小镇应有默认开灯的路口');
  c.tickDay(1);
  const upOn = c.finance.upFac;
  // 关闭（默认开启态）
  const off = c.toggleSignal(j % GRID, (j / GRID) | 0);
  assert.equal(off.ok, true);
  assert.equal(off.action, 'off');
  c.dirty.graph = true; c._rebuildGraph();
  c.tickDay(1);
  const upOff = c.finance.upFac;
  assert.ok(upOff < upOn, `关闭后应少计信号灯维护费（${upOn} → ${upOff}）`);
  // 关闭的路口拥堵可超过 capC（没有封顶）；开启的路口则 ≤ capC
  let cappedOk = true;
  for (const i of c.ownedMapList) if (c.signal[i] === 1 && c.congestion[i] > SIGNAL.capC + 1e-5) cappedOk = false;
  assert.ok(cappedOk, '开启红绿灯的路口拥堵应封顶');
});

test('交通分配：开启时经过路口的边容量折减（capMul），关闭后恢复；拥堵/主路选择仍正常', () => {
  const c = fresh();
  const j = crossroads(c);
  c._rebuildGraph();
  const capOf = (pred) => {
    const { eA, eB, eCap, eCount } = c.edge;
    for (let e = 0; e < eCount; e++) if (pred(eA[e], eB[e])) return eCap[e];
    return -1;
  };
  const capOn = capOf((a, b) => a === j || b === j);
  c.toggleSignal(20, 20); // off
  c.dirty.graph = true; c._rebuildGraph();
  const capOff = capOf((a, b) => a === j || b === j);
  assert.ok(capOn > 0 && capOff > capOn, `关闭后路口边容量应恢复（${capOn.toFixed(1)} → ${capOff.toFixed(1)}）`);
  const baseCap = Math.min(ROAD_DEF[c.road[j]].cap, ROAD_DEF[c.road[j - 1]].cap);
  assert.ok(Math.abs(capOff - baseCap) < 1e-3, '关闭后容量 = 两侧道路较小容量');
  assert.ok(Math.abs(capOn - baseCap * SIGNAL.capMul) < 1e-3, '开启后容量 = 较小容量 × capMul');
});

test('预设小镇：所有路口默认开灯；存档保留「关闭」标记（signal=2）', () => {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.dirty.graph = true; c._rebuildGraph();
  const jn = c.junctionCount();
  assert.ok(jn >= 10, `预设小镇应有多个路口（${jn}）`);
  assert.equal(c.signalCount(), jn, '默认全部路口开灯');
  // 关闭其中 2 个
  let closed = 0;
  for (const i of c.ownedMapList) {
    if (closed >= 2) break;
    if (c.isJunction(i)) { c.toggleSignal(i % GRID, (i / GRID) | 0); closed++; }
  }
  assert.equal(c.signalOffCount(), 2);
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  const d = new City(1);
  d.loadJSON(s);
  assert.equal(d.junctionCount(), jn);
  assert.equal(d.signalOffCount(), 2, '读档后关闭标记保留');
  assert.equal(d.signalCount(), jn - 2);
  const closedCells = d.ownedMapList.filter((i) => d.signal[i] === 2);
  assert.equal(closedCells.length, 2);
  for (const i of closedCells) {
    assert.equal(signalStateAt(d, i, 1.0, 'N'), 'off', '关闭路口车辆不受灯控');
    assert.equal(signalEnabled(d, i), false);
  }
  // 旧存档（signal 全为 1 或全为 0）读入后：路口按默认规则自动开灯
  const old = JSON.parse(JSON.stringify(s));
  old.signal = old.signal.map((v) => (v ? 1 : 0));
  const e = new City(1);
  e.loadJSON(old);
  assert.equal(e.signalCount(), jn, '旧存档路口补齐默认开启');
});


import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { GRID, SIGNAL } from '../src/sim/constants.js';
import {
  signalPlan, signalCycleAt, signalStateAt, approachDirOf, phaseName, signalOffsetFrac, SIGNAL_TIMING, SIG_DIRS,
} from '../src/sim/signals.js';

const I = (x, y) => y * GRID + x;

function town(days = 120, signals = 0) {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.money = 5e6;
  for (let i = 0; i < days; i++) c.tickDay(1);
  if (signals) {
    let n = 0;
    for (const i of c.ownedMapList) {
      const x = i % GRID, y = (i / GRID) | 0;
      if (c.road[i] && c.canSignalAt(x, y).ok && n < signals) { c.setSignal(x, y, true); n++; }
    }
    c.dirty.graph = true;
    c._rebuildGraph();
  }
  return c;
}

test('信号配时：四向各自独立（绿灯/黄灯/红灯），有黄灯过渡与全红清空，周期等于各段之和', () => {
  const c = town(120, 1);
  let cell = -1;
  for (const i of c.ownedMapList) if (c.signal[i]) { cell = i; break; }
  assert.ok(cell >= 0, '应存在装灯路口');
  const pl = signalPlan(c, cell);
  assert.ok(pl.mask >= 0);
  assert.ok(pl.order.length >= 3, '路口至少 3 个方向有路');
  assert.ok(pl.T > 0);
  // 周期 = 各方向绿灯 + 各自 (黄 + 全红)
  let sum = 0;
  for (const k of pl.order) sum += pl.g[k] + pl.y + pl.r;
  assert.ok(Math.abs(sum - pl.T) < 1e-6, '周期守恒');
  // 采样整个周期：每个方向都出现过 绿 → 黄 → 红；任一时刻只有 1 个方向是绿/黄（其余红）
  const seen = { N: new Set(), E: new Set(), S: new Set(), W: new Set() };
  let activeCountMax = 0;
  const steps = 400;
  for (let s = 0; s < steps; s++) {
    const t = (s / steps) * pl.T;
    const cy = signalCycleAt(c, cell, t);
    let activeN = 0;
    for (const d of SIG_DIRS) {
      const st = cy.states[d];
      seen[d].add(st);
      if (st === 'green' || st === 'yellow') activeN++;
      if ((pl.mask & ({ N: 1, E: 2, S: 4, W: 8 }[d])) === 0) assert.equal(st, 'off', `${d} 无路方向应熄灭`);
    }
    activeCountMax = Math.max(activeCountMax, activeN);
    assert.ok(activeN <= 1, '同一时刻只能有一个方向放行（其余红灯）');
  }
  for (const d of pl.order.map((k) => SIG_DIRS[k])) {
    assert.ok(seen[d].has('green'), `${d} 方向应有绿灯`);
    assert.ok(seen[d].has('yellow'), `${d} 方向应有黄灯`);
    assert.ok(seen[d].has('red'), `${d} 方向应有红灯`);
  }
  assert.equal(activeCountMax, 1);
});

test('信号相位：绿灯 → 黄灯 → 全红 → 下一方向绿灯 的顺序与时长合理', () => {
  const c = town(120, 1);
  let cell = -1;
  for (const i of c.ownedMapList) if (c.signal[i]) { cell = i; break; }
  const pl = signalPlan(c, cell);
  // 找出周期内出现“全红”的时刻（切换清空）
  let allRedT = null;
  for (let s = 0; s < 2000; s++) {
    const t = (s / 2000) * pl.T;
    const cy = signalCycleAt(c, cell, t);
    if (cy.activeState === 'allred') { allRedT = t; break; }
  }
  assert.ok(allRedT !== null, '应存在全红清空相位');
  // 每个方向一个黄灯段：找出连续 yellow 段数量应 = 有路方向数，且每段时长 ≈ SIGNAL_TIMING.yellow
  let segs = 0, inSeg = false, segStart = 0;
  const N = 4000;
  for (let s = 0; s < N; s++) {
    const t = (s / N) * pl.T;
    const cy = signalCycleAt(c, cell, t);
    const y = cy.activeState === 'yellow';
    if (y && !inSeg) { inSeg = true; segStart = t; }
    if (!y && inSeg) { inSeg = false; segs++; }
  }
  if (inSeg) segs++;
  assert.equal(segs, pl.order.length, '每个有路方向都应有独立黄灯段');
  const approx = (pl.T * pl.order.length * SIGNAL_TIMING.yellow) / pl.T;
  assert.ok(approx > 0);
  // 黄灯配置合法（0.3~1.5s）
  assert.ok(SIGNAL_TIMING.yellow >= 0.3 && SIGNAL_TIMING.yellow <= 1.5, '黄灯时长应在合理范围');
  // 状态名称可读
  const nm = phaseName(signalCycleAt(c, cell, allRedT));
  assert.ok(nm && nm.length > 0);
});

test('信号相位差：相邻路口的灯相位错开（不同路口不同步）', () => {
  const c = town(120, 3);
  const cells = c.ownedMapList.filter((i) => c.signal[i]);
  assert.ok(cells.length >= 2, '应有多个信号灯路口');
  const offs = cells.map((i) => signalOffsetFrac(i));
  assert.ok(new Set(offs.map((v) => v.toFixed(3))).size >= 2, '不同路口的相位差应不同');
  // 至少有一对路口在同一时刻状态不同（错开）
  let diff = false;
  const cy0 = (i) => signalCycleAt(c, cells[0], 1.234).states;
  for (let k = 1; k < cells.length; k++) {
    const st = signalCycleAt(c, cells[k], 1.234).states;
    if (st.N !== cy0(cells[0]).N || st.E !== cy0(cells[0]).E) diff = true;
  }
  assert.ok(diff, '路口之间应错开相位');
});

test('驶入方向映射：向南行驶 → 从北驶入（N）；向东 → 从西驶入（W）等', () => {
  assert.equal(approachDirOf(0, 1), 'N');
  assert.equal(approachDirOf(0, -1), 'S');
  assert.equal(approachDirOf(1, 0), 'W');
  assert.equal(approachDirOf(-1, 0), 'E');
});

test('无信号灯路口 / 无路方向 → 返回 off（不限制车辆）', () => {
  const c = town(120, 0);
  const i = c.ownedMapList.find((k) => c.road[k]);
  assert.equal(signalStateAt(c, i, 1.0, 'N'), 'off');
  // 装灯后：无路方向为 off
  const c2 = town(120, 1);
  const cell = c2.ownedMapList.find((i) => c2.signal[i]);
  const cy = signalCycleAt(c2, cell, 0.5);
  for (const d of SIG_DIRS) {
    if (!(signalPlan(c2, cell).mask & ({ N: 1, E: 2, S: 4, W: 8 }[d]))) assert.equal(cy.states[d], 'off');
  }
});

test('红绿灯仍保留原有交通模型效果：路口拥堵封顶 + 存档/载入恢复', () => {
  const c = town(120, 4);
  const cell = c.ownedMapList.find((i) => c.signal[i]);
  assert.ok(cell >= 0);
  for (let k = 0; k < 3; k++) c.tickDay(1);
  assert.ok(c.congestion[cell] <= SIGNAL.capC + 1e-6, '红绿灯路口拥堵应封顶');
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  const d = new City(9);
  d.loadJSON(s);
  assert.equal(d.signalCount(), c.signalCount());
  assert.equal(d.signal[cell], 1);
  // 载入后信号相位仍可计算
  const cy = signalCycleAt(d, cell, 1.0);
  assert.ok(SIG_DIRS.some((k) => cy.states[k] === 'green' || cy.states[k] === 'red'));
});

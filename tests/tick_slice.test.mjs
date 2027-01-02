// tickStep 时间片推进：把「一天」拆成多帧跑完，结果必须与同步 tickDay 完全一致（可逐位对比）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { buildMegaCity } from '../tools/mega_city.mjs';

function town(seed = 20261231) {
  const c = new City(seed);
  c.generateTerrain(seed);
  applyPreset(c);
  return c;
}

test('tickStep：预算足够时一次跑完一天，day 前进 1', () => {
  const c = town();
  const d0 = c.day;
  const done = c.tickStep(1, 100000);
  assert.equal(done, true, '预算充裕应一次完成');
  assert.equal(c.day, d0 + 1, 'day 应前进 1');
  assert.equal(c.tickInProgress, false, '完成后不应残留进行中的时间片');
});

test('tickStep：预算极小（0ms）时分多帧跑完，期间 tickInProgress=true，最终结果与同步 tickDay 一致', () => {
  const a = town(), b = town();
  const dayA = a.day, popA = a.tot.pop;
  // a：同步跑 3 天
  for (let d = 0; d < 3; d++) a.tickDay(1);
  // b：0 毫秒预算（每次只推一个阶段）→ 需要多帧
  let steps = 0, doneDays = 0;
  while (doneDays < 3) {
    const done = b.tickStep(1, 0);
    steps++;
    if (done) doneDays++;
    assert.ok(steps < 500, '不应无限循环');
  }
  assert.ok(steps >= 3 * 2, `0ms 预算应至少拆成多步（实际 ${steps} 步）`);
  assert.equal(b.tickInProgress, false, '跑完后无残留时间片');
  assert.equal(b.day, a.day, '天数一致');
  assert.ok(Math.abs(b.tot.pop - a.tot.pop) < 1e-6, `人口一致（${b.tot.pop} vs ${a.tot.pop}）`);
  assert.ok(Math.abs(b.money - a.money) < 1e-3, `资金一致（${b.money} vs ${a.money}）`);
  assert.ok(Math.abs(a.day - dayA) === 3 && popA >= 0, '同步路径正常推进');
});

test('tickStep：中途暂停（abortTick）后可以重新开始下一天，不会留下半途状态', () => {
  const c = town();
  // 只推一步（第一阶段）就中止
  const done = c.tickStep(1, 0);
  if (!done) assert.equal(c.tickInProgress, true, '未跑完时应处于进行中');
  c.abortTick();
  assert.equal(c.tickInProgress, false, 'abortTick 后应清掉进行中的时间片');
  // 再正常跑完一天：day 只前进 1（没有重复推进或跳过）
  const d0 = c.day;
  let guard = 0;
  while (!c.tickStep(1, 100000) && guard++ < 10) { /* 最多 10 次内必须完成 */ }
  assert.equal(c.day, d0 + 1, 'abort 后重新开始一天应只前进 1 天');
});

test('tickStep：大城时间片与同步 tickDay 的单日结果一致（人口/资金/日增量）', () => {
  const a = buildMegaCity(7);
  const b = buildMegaCity(7);
  // 先各跑一天预热（结果应与构造后的初始态一致）
  a.tickDay(1);
  let guard = 0;
  while (!b.tickStep(1, 1000) && guard++ < 2000) { /* 时间片跑完 */ }
  assert.equal(b.tickInProgress, false, '大城应能跑完一天');
  assert.equal(b.day, a.day, '天数一致');
  assert.ok(Math.abs(b.tot.pop - a.tot.pop) < 1e-4, `大城人口一致（${b.tot.pop.toFixed(3)} vs ${a.tot.pop.toFixed(3)}）`);
  assert.ok(Math.abs(b.money - a.money) < 1e-2, `大城资金一致（${b.money.toFixed(2)} vs ${a.money.toFixed(2)}）`);
});

test('tickStep：时间片可多次调用且不重复计天（1000ms 预算下一天只扣一次）', () => {
  const c = town();
  const d0 = c.day;
  let days = 0, guard = 0;
  while (days < 2 && guard++ < 200) { if (c.tickStep(1, 0)) days++; }
  assert.equal(days, 2);
  assert.equal(c.day, d0 + 2, '两次完成 = 两天');
});

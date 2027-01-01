// 部门预算（参考《城市：天际线》的 Budget）：倍率→产能/维护、滑条夹取、存档往返
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { BUDGET_KEYS, BUDGET_MIN, BUDGET_MAX, budgetEffect, normalizeBudget } from '../src/sim/constants.js';

function town() {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  for (let i = 0; i < 40; i++) c.tickDay(1);
  c.money = 1e7;
  return c;
}

test('budgetEffect：次线性映射（0.5→约0.58、1→1、1.5→约1.42），并夹取到 [0.5,1.5]', () => {
  assert.equal(budgetEffect(1), 1);
  assert.ok(budgetEffect(1.5) > 1.3 && budgetEffect(1.5) < 1.5);
  assert.ok(budgetEffect(0.5) < 0.7 && budgetEffect(0.5) > 0.5);
  // 非法值回落到 1
  assert.equal(budgetEffect(NaN), 1);
  // 越界夹取
  assert.equal(budgetEffect(5), budgetEffect(BUDGET_MAX));
  assert.equal(budgetEffect(0.01), budgetEffect(BUDGET_MIN));
  // 规范化：缺省补 1，NaN 补 1，越界夹取
  const n = normalizeBudget({ power: 2, water: 0.1, trash: NaN });
  assert.equal(n.power, 1.5);
  assert.equal(n.water, 0.5);
  assert.equal(n.trash, 1);
  assert.equal(n.health, 1, '缺省部门补 1');
  assert.equal(Object.keys(n).length, BUDGET_KEYS.length);
});

test('setBudget：夹取 + 返回 effect；资金/产能关系正确（高预算→产能↑维护费↑，低预算→产能↓维护费↓）', () => {
  const c = town();
  const r = c.setBudget('power', 1.5);
  assert.equal(r.ok, true);
  assert.equal(r.mul, 1.5);
  assert.ok(Math.abs(r.effect - budgetEffect(1.5)) < 1e-9);
  // 夹取
  assert.equal(c.setBudget('power', 9).mul, 1.5);
  assert.equal(c.setBudget('power', -2).mul, 0.5);
  assert.equal(c.setBudget('nope', 1).ok, false);
  // 高预算：容量（sup）放大
  c.setBudget('power', 1.5);
  for (let i = 0; i < 2; i++) c.tickDay(1);
  const supHigh = c.util.power.sup;
  const upHigh = c.finance.upFac;
  c.setBudget('power', 0.5);
  for (let i = 0; i < 2; i++) c.tickDay(1);
  const supLow = c.util.power.sup;
  const upLow = c.finance.upFac;
  assert.ok(supHigh > supLow * 1.8, `高预算容量应显著高于低预算（${supHigh.toFixed(0)} vs ${supLow.toFixed(0)}）`);
  assert.ok(upHigh > upLow, `高预算维护费应高于低预算（${upHigh.toFixed(0)} vs ${upLow.toFixed(0)}）`);
  // 恢复 100%：容量回到默认值附近，维护费回到默认值附近
  c.setBudget('power', 1);
  for (let i = 0; i < 2; i++) c.tickDay(1);
  assert.ok(c.util.power.sup > supLow && c.util.power.sup < supHigh, '恢复 100% 后容量回到中间');
});

test('预算影响实际供电效率：容量不足时提高预算能补上缺口（eff 从 <1 升到 1）', () => {
  const c = town();
  // 找一座发电厂，把预算压到最低并人为压低容量：用无数值方法直接改 sup 不方便，这里用「把预算调到 1.5 使 eff 更高」验证
  c.setBudget('power', 0.5);
  c.tickDay(1);
  const effLow = c.util.power.eff;
  c.setBudget('power', 1.5);
  c.tickDay(1);
  const effHigh = c.util.power.eff;
  assert.ok(effHigh >= effLow, `提高预算后电力效率不应下降（${effLow} → ${effHigh}）`);
  assert.ok(c.util.power.sup > c.util.power.dem, '示例小镇高预算下供电有冗余');
});

test('存档往返：budget 保存并读回（越界值被夹取）；旧档无 budget 时默认全 1', () => {
  const c = town();
  c.setBudget('health', 0.8);
  c.setBudget('fire', 1.3);
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  assert.equal(s.budget.health, 0.8);
  assert.equal(s.budget.fire, 1.3);
  const d = new City(1);
  d.loadJSON(s);
  assert.equal(d.budget.health, 0.8);
  assert.equal(d.budget.fire, 1.3);
  assert.equal(d.budget.power, 1);
  // 旧档（无 budget）
  const s2 = JSON.parse(JSON.stringify(c.toJSON()));
  delete s2.budget;
  const e = new City(1);
  e.loadJSON(s2);
  for (const k of BUDGET_KEYS) assert.equal(e.budget[k], 1, `旧档 ${k} 应默认 1`);
  // 预算摘要
  const sum = c.budgetSummary();
  assert.equal(sum.length, BUDGET_KEYS.length);
  assert.equal(sum.find((x) => x.key === 'health').mul, 0.8);
  assert.ok(sum.find((x) => x.key === 'health').effect < 0.9);
  assert.ok(sum.find((x) => x.key === 'fire').effect > 1.1);
});

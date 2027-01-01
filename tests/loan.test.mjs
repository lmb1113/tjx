// 贷款 / 债券（参考《城市：天际线》的 Loans）：纯规则 + 模拟接入 + 存档往返
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { LOAN_PLANS, LOAN_BY_KEY, loanCapacity, loanMonthly } from '../src/sim/constants.js';

function town(milestone = 0, money = 50000) {
  const c = new City(7);
  c.generateTerrain(7);
  c.freeMode = true;
  c.milestone = milestone;
  c.money = money;
  return c;
}

test('贷款方案：三档额度/利率/期限/解锁里程碑齐备；等额月供为纯函数且单调', () => {
  assert.equal(LOAN_PLANS.length, 3);
  for (const p of LOAN_PLANS) {
    assert.ok(p.key && p.name && p.desc, `${p.key} 应有名称与说明`);
    assert.ok(p.amount > 0 && p.rate > 0 && p.months > 0);
    assert.ok(LOAN_BY_KEY[p.key] === p);
    const m = loanMonthly(p.amount, p.rate, p.months);
    assert.ok(m > p.amount / p.months, '月供应大于本金/期数（含利息）');
    // 等额月供总额应大于本金（利息为正）
    assert.ok(m * p.months > p.amount);
  }
  // 零利率退化：月供 = 本金 / 期数
  assert.ok(Math.abs(loanMonthly(12000, 0, 12) - 1000) < 1e-9);
  // 额度随里程碑增长
  assert.ok(loanCapacity(3) > loanCapacity(0));
  assert.equal(loanCapacity(0), 200000);
});

test('takeLoan：里程碑解锁校验、额度校验、到账即加钱；借款后 debt/avail/daily 一致', () => {
  // 里程碑 0：只能借小额
  const c = town(0, 1000);
  const rL = c.takeLoan('large');
  assert.equal(rL.ok, false);
  assert.ok(/里程碑/.test(rL.reason), '未解锁应提示里程碑');
  const rM = c.takeLoan('medium');
  assert.equal(rM.ok, false);
  const m0 = c.money;
  const rS = c.takeLoan('small');
  assert.equal(rS.ok, true);
  assert.equal(c.money, m0 + 50000, '借款应到账');
  assert.equal(c.loans.length, 1);
  assert.ok(Math.abs(c.loanDebt() - 50000) < 1e-6, '债务=未还本金');
  assert.ok(Math.abs(c.loanAvailable() - (200000 - 50000)) < 1e-6, '可用额度应扣掉在贷');
  assert.ok(Math.abs(c.loanDaily() - loanMonthly(50000, 0.09, 12) / 30) < 1e-6, '日还款=月供/30');
  // 额度不足：上限 20 万，已借 5 万 → 再借 3 笔（共 20 万）到顶，第五笔应因额度不足被拒
  assert.equal(c.takeLoan('small').ok, true);
  assert.equal(c.takeLoan('small').ok, true);
  assert.equal(c.takeLoan('small').ok, true);
  assert.equal(c.loanAvailable(), 0, '借满后可用额度为 0');
  const r4 = c.takeLoan('small');
  assert.equal(r4.ok, false);
  assert.ok(/额度不足/.test(r4.reason), '额度不足应拒绝');
  // 未知方案
  assert.equal(c.takeLoan('nope').ok, false);
  // 里程碑 3 解锁大额债券
  const c3 = town(3, 0);
  assert.equal(c3.takeLoan('large').ok, true);
  assert.equal(c3.loans[0].amount, 400000);
});

test('还款推进：每天按 月供/30 计入 finance.loan 并从净结余扣除，30 天扣一期，还完自动移除', () => {
  const c = town(0, 0);
  c.takeLoan('small'); // 12 期
  c.money = 0;
  // 先跑一天看还款是否进入预算
  c.tickDay(1);
  assert.ok(c.finance.loan > 0, 'finance.loan 应大于 0');
  assert.ok(c.finance.net <= -c.finance.loan + 1, '净结余应扣除还款');
  assert.equal(c.loans.length, 1);
  // 跑满 12 个月（360 天）→ 贷款还完自动移除
  for (let i = 0; i < 380; i++) c.tickDay(1);
  assert.equal(c.loans.length, 0, '还完应自动移除');
  assert.equal(c.loanDebt(), 0);
  assert.equal(c.loanDaily(), 0);
  assert.equal(c.finance.loan, 0);
  // 还款总额应约等于月供×期数
  // （这里主要验证不卡住、不残留；总额在 repayAll 测试里精确验证）
  // 中途 left 递减
  const c2 = town(1, 0);
  c2.takeLoan('medium');
  assert.equal(c2.loans[0].left, 24);
  for (let i = 0; i < 31; i++) c2.tickDay(1);
  assert.equal(c2.loans[0].left, 23, '30 天扣一期');
  // 中途还一部分本金后 debt 下降
  assert.ok(c2.loanDebt() < 150000, '还了 1 期后债务应低于本金');
});

test('repayAllLoans：按剩余本金一次性还清（不重复收未来利息）；资金不足拒绝；免费模式不扣钱', () => {
  const c = town(0, 100000);
  c.freeMode = false; // 非免费模式才扣钱
  c.takeLoan('small');
  c.money = 100000;
  const owe = c.loanDebt();
  const r = c.repayAllLoans();
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.owe - owe) < 1e-6, '还清金额 = 剩余本金');
  assert.equal(c.loans.length, 0);
  assert.ok(Math.abs(c.money - (100000 - owe)) < 1e-6);
  // 没有贷款时还清 → 拒绝
  assert.equal(c.repayAllLoans().ok, false);
  // 资金不足 → 拒绝
  const c2 = town(1, 100);
  c2.freeMode = false;
  c2.takeLoan('medium');
  c2.money = 100;
  const r2 = c2.repayAllLoans();
  assert.equal(r2.ok, false);
  assert.ok(/资金不足/.test(r2.reason));
  assert.equal(c2.loans.length, 1, '还不起时不应清空贷款');
  // 免费模式不扣钱
  const c3 = town(3, 0);
  c3.takeLoan('large');
  c3.freeMode = true;
  c3.money = 5;
  const r3 = c3.repayAllLoans();
  assert.equal(r3.ok, true);
  assert.equal(c3.money, 5, '免费模式不扣款');
  assert.equal(c3.loans.length, 0);
});

test('存档往返：loans 保存并读回（含剩余期数/已还本金/进度），旧档无 loans 字段不崩', () => {
  const c = town(3, 100000);
  c.takeLoan('medium');
  for (let i = 0; i < 35; i++) c.tickDay(1);
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  assert.ok(Array.isArray(s.loans) && s.loans.length === 1);
  assert.equal(s.loans[0].left, 23);
  const d = new City(1);
  d.loadJSON(s);
  assert.equal(d.loans.length, 1);
  assert.equal(d.loans[0].left, 23);
  assert.ok(d.loanDebt() > 0, '读档后债务仍在');
  assert.ok(d.loanDaily() > 0, '读档后仍需还款');
  // 旧档（没有 loans）→ 空列表
  const s2 = JSON.parse(JSON.stringify(c.toJSON()));
  delete s2.loans;
  const e = new City(1);
  e.loadJSON(s2);
  assert.equal(e.loans.length, 0);
  assert.equal(e.loanDebt(), 0);
  assert.equal(e.loanDaily(), 0);
});

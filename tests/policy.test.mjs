// 城市政策（参考《城市：天际线》的 Policies）：纯规则 + 模拟接入 + 存档往返
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { POLICY_LIST, POLICY_BY_KEY, defaultPolicies, normalizePolicies, policyEffects, policySummary, canTogglePolicy } from '../src/sim/policy.js';

function presetCity() {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  for (let i = 0; i < 50; i++) c.tickDay(1);
  c.money = 1e7;
  return c;
}

test('政策定义：每条政策字段齐全（key/name/group/color/cost/upkeep/desc/tip），默认全部关闭', () => {
  assert.ok(POLICY_LIST.length >= 8, '应有至少 8 条政策');
  const keys = new Set();
  for (const p of POLICY_LIST) {
    assert.ok(p.key && !keys.has(p.key), `key 唯一：${p.key}`);
    keys.add(p.key);
    assert.ok(p.name && p.desc && p.tip, `${p.key} 应有名称/说明/提示`);
    assert.ok(p.group, `${p.key} 应分组`);
    assert.ok(p.color && /^#[0-9a-f]{6}$/i.test(p.color), `${p.key} 颜色应为 hex`);
    assert.ok(p.cost >= 0 && p.upkeep >= 0, `${p.key} 费用应非负`);
    assert.equal(POLICY_BY_KEY[p.key], p);
  }
  const d = defaultPolicies();
  for (const p of POLICY_LIST) assert.equal(d[p.key], false, `${p.key} 默认关闭`);
  // 规范化：未知字段忽略、缺省补 false、非布尔转布尔
  const n = normalizePolicies({ nightlife: 1, bogus: true });
  assert.equal(n.nightlife, true);
  assert.equal(n.recycling, false);
  assert.equal(n.bogus, undefined, '未知字段不应保留');
  assert.equal(normalizePolicies(null).nightlife, false);
});

test('policyEffects：各政策效果按定义生效（绿色出行/垃圾分类/禁烟/免费医疗/教育/夜经济/旅游/大企业/道路收费/节电）', () => {
  const fx0 = policyEffects(null);
  assert.equal(fx0.any, false);
  assert.equal(fx0.transitShare, 1);
  assert.equal(fx0.trashGen, 1);
  assert.equal(fx0.happy, 0);
  // 垃圾分类回收：垃圾 −20%，工商业税基 +2%
  const r = policyEffects({ recycling: true });
  assert.ok(Math.abs(r.trashGen - 0.8) < 1e-9);
  assert.ok(r.taxMulC > 1 && r.taxMulI > 1);
  // 绿色出行：公交分担 +20%、通勤 −15%
  const g = policyEffects({ green: true });
  assert.ok(Math.abs(g.transitShare - 1.2) < 1e-9);
  assert.ok(Math.abs(g.commute - 0.85) < 1e-9);
  // 禁烟令：幸福 +2、商业需求 −5
  const s = policyEffects({ smoke: true });
  assert.equal(s.happy, 2);
  assert.equal(s.demandC, -5);
  // 免费医疗：幸福 +3、医疗覆盖 +15%
  const h = policyEffects({ healthcare: true });
  assert.equal(h.happy, 3);
  assert.ok(Math.abs(h.healthEff - 1.15) < 1e-9);
  // 教育普及：教育覆盖 +20%、劳动力 +2%
  const e = policyEffects({ education: true });
  assert.ok(Math.abs(e.eduEff - 1.2) < 1e-9);
  assert.ok(Math.abs(e.laborShare - 0.02) < 1e-9);
  // 夜间经济：商业需求 +8、噪声 +10%
  const n = policyEffects({ nightlife: true });
  assert.equal(n.demandC, 8);
  assert.ok(Math.abs(n.noise - 1.1) < 1e-9);
  // 旅游推广：地价 +4、枢纽岗位 +15%
  const t = policyEffects({ tourism: true });
  assert.equal(t.landBonus, 4);
  assert.ok(Math.abs(t.hubBonus - 1.15) < 1e-9);
  // 大企业优惠：工业 +6 商业 +3、工商税 −6%
  const b = policyEffects({ bigbusiness: true });
  assert.equal(b.demandI, 6);
  assert.equal(b.demandC, 3);
  assert.ok(b.taxMulC < 1 && b.taxMulI < 1);
  // 道路收费：通勤 +6%、收费单价 > 0
  const toll = policyEffects({ toll: true });
  assert.ok(Math.abs(toll.commute - 1.06) < 1e-9);
  assert.ok(toll.tollPerCell > 0);
  // 节约用电：电力需求 −10%、幸福 −1
  const p = policyEffects({ powerSave: true });
  assert.ok(Math.abs(p.powerDem - 0.9) < 1e-9);
  assert.equal(p.happy, -1);
  // 叠加：维护费相加
  const many = policyEffects({ smoke: true, healthcare: true, nightlife: true });
  assert.equal(many.upkeep, 20 + 120 + 40);
  assert.equal(many.happy, 5);
});

test('togglePolicy：开启扣开启费、关闭免费；资金不足拒绝；返回计数与状态', () => {
  const c = presetCity();
  const def = POLICY_BY_KEY.nightlife;
  const m0 = c.money;
  const r = c.togglePolicy('nightlife', true);
  assert.equal(r.ok, true);
  assert.equal(r.on, true);
  assert.equal(r.cost, def.cost);
  assert.ok(Math.abs(c.money - (m0 - def.cost)) < 1e-6, '应扣开启费');
  assert.equal(c.policies.nightlife, true);
  assert.equal(c.policyUpkeep(), def.upkeep);
  // 重复开启：幂等（不算成功、也不扣费）
  const m1 = c.money;
  const r2 = c.togglePolicy('nightlife', true);
  assert.equal(r2.ok, false);
  assert.equal(r2.noop, true);
  assert.equal(c.money, m1, '重复开启不扣费');
  // 关闭：免费
  const r3 = c.togglePolicy('nightlife', false);
  assert.equal(r3.ok, true);
  assert.equal(r3.on, false);
  assert.equal(r3.cost, 0);
  assert.equal(c.money, m1, '关闭不收费');
  assert.equal(c.policyUpkeep(), 0);
  // 资金不足：拒绝开启
  const c2 = presetCity();
  c2.freeMode = false;
  c2.money = 10;
  const r4 = c2.togglePolicy('healthcare', true);
  assert.equal(r4.ok, false);
  assert.ok(/资金不足/.test(r4.reason), '应提示资金不足');
  assert.equal(c2.policies.healthcare, false, '资金不足不应开启');
  // 未知政策
  const r5 = c2.togglePolicy('nope', true);
  assert.equal(r5.ok, false);
  assert.equal(canTogglePolicy(c2, 'nope', true).ok, false);
  // 免费模式不扣费
  const c3 = presetCity();
  c3.freeMode = true;
  const m3 = c3.money;
  assert.equal(c3.togglePolicy('tourism', true).ok, true);
  assert.equal(c3.money, m3, '免费模式不扣开启费');
});

test('政策接入模拟：夜间经济推高商业需求；垃圾分类降低垃圾处理需求；免费医疗提升幸福度；关闭即回退', () => {
  const c = presetCity();
  /** 在「当前城市状态」上直接重算一次受政策影响的派生量（不受城市自然演化干扰，确定性比较） */
  const probe = () => {
    c._syncPolicies();
    c._updateHappiness();   // 幸福度会喂给需求，必须先算，保证多次探测可复现
    c._computeDemand();
    c._computeUtilityEff();
    return { demC: c.demand.C, trashDem: c.util.trash.dem, happy: c.happiness };
  };
  const base = probe();
  // 夜间经济：商业需求 +8
  c.policies.nightlife = true;
  const p1 = probe();
  assert.ok(p1.demC >= base.demC + 7.5, `夜间经济应推高商业需求（${base.demC.toFixed(1)} → ${p1.demC.toFixed(1)}）`);
  assert.ok(p1.happy <= base.happy + 1e-6);
  // 垃圾分类：垃圾处理需求 −20%
  c.policies.nightlife = false; c.policies.recycling = true;
  const p2 = probe();
  assert.ok(Math.abs(p2.trashDem - base.trashDem * 0.8) < 1e-6, `垃圾分类应使垃圾处理需求 ×0.8（${base.trashDem.toFixed(1)} → ${p2.trashDem.toFixed(1)}）`);
  // 免费医疗：幸福度 +3
  c.policies.recycling = false; c.policies.healthcare = true;
  const p3 = probe();
  assert.ok(p3.happy >= base.happy + 2.9, `免费医疗应提升幸福度（${base.happy.toFixed(1)} → ${p3.happy.toFixed(1)}）`);
  // 节约用电：电力需求 −10%
  c.policies.healthcare = false; c.policies.powerSave = true;
  c._syncPolicies(); c._computeUtilityEff();
  const basePower = (() => { c.policies.powerSave = false; c._syncPolicies(); c._computeUtilityEff(); return c.util.power.dem; })();
  c.policies.powerSave = true; c._syncPolicies(); c._computeUtilityEff();
  assert.ok(Math.abs(c.util.power.dem - basePower * 0.9) < 1e-6, '节约用电应使电力需求 ×0.9');
  // 关闭全部 → 数值回退到基线
  c.policies = defaultPolicies();
  const back = probe();
  assert.ok(Math.abs(back.demC - base.demC) < 1e-6, '关闭政策后商业需求应完全回退');
  assert.ok(Math.abs(back.trashDem - base.trashDem) < 1e-6, '关闭政策后垃圾需求应完全回退');
  assert.ok(Math.abs(back.happy - base.happy) < 1e-6, '关闭政策后幸福度应完全回退');
});

test('政策计入预算：开启后每日维护费进入 finance.upPol；道路收费带来 toll 收入', () => {
  const c = presetCity();
  // 先跑一天拿到基线
  c.tickDay(1);
  const up0 = c.finance.upPol || 0;
  assert.equal(up0, 0, '默认没有政策维护');
  c.togglePolicy('healthcare', true); // upkeep 120
  c.tickDay(1);
  assert.equal(c.finance.upPol, POLICY_BY_KEY.healthcare.upkeep, '政策维护应计入 upPol');
  assert.ok(c.finance.upFac >= c.finance.upPol, 'upFac 已含政策维护');
  // 道路收费：修一段高速 → 有收费收入
  const c2 = presetCity();
  c2.tickDay(1);
  const toll0 = c2.finance.toll || 0;
  c2.togglePolicy('toll', true);
  c2.tickDay(1);
  assert.ok((c2.finance.toll || 0) > toll0, '开启道路收费后应产生收费收入');
  // 关闭后维护归零
  c2.togglePolicy('toll', false);
  c2.tickDay(1);
  assert.equal(c2.finance.upPol, 0, '全部关闭后政策维护归零');
});

test('存档往返：policies 保存并读回（旧档无此字段时默认全关）', () => {
  const c = presetCity();
  c.togglePolicy('recycling', true);
  c.togglePolicy('green', true);
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  assert.equal(s.policies.recycling, true);
  assert.equal(s.policies.green, true);
  const d = new City(1);
  d.loadJSON(s);
  assert.equal(d.policies.recycling, true);
  assert.equal(d.policies.green, true);
  assert.equal(d.policies.tourism, false);
  assert.ok(d.policyUpkeep() > 0, '读档后政策仍生效');
  // 旧档（没有 policies 字段）→ 默认全关，不崩
  const s2 = JSON.parse(JSON.stringify(c.toJSON()));
  delete s2.policies;
  const e = new City(1);
  e.loadJSON(s2);
  for (const p of POLICY_LIST) assert.equal(e.policies[p.key], false, `旧档 ${p.key} 应默认关闭`);
});

test('policySummary：返回每条政策的当前状态（面板/提示用）', () => {
  const c = presetCity();
  c.togglePolicy('smoke', true);
  const sum = policySummary(c);
  assert.equal(sum.length, POLICY_LIST.length);
  const smoke = sum.find((x) => x.key === 'smoke');
  assert.equal(smoke.on, true);
  assert.equal(sum.filter((x) => x.on).length, 1);
  assert.equal(sum.find((x) => x.key === 'tourism').on, false);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { COV_UNIT, FAC_DEF, ROAD_DEF } from '../src/sim/constants.js';
import { VIEWS } from '../src/sim/views.js';
import { utilText, withUnit, fmtNum } from '../src/sim/units.js';
import { facilitySubHtml } from '../src/ui/subbar.js';

function town(days = 140) {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.money = 5e6;
  for (let i = 0; i < days; i++) c.tickDay(1);
  return c;
}

test('单位定义：水/垃圾按 吨/天，电按 kW，医疗/治安/教育按 人', () => {
  assert.equal(COV_UNIT.water, '吨/天');
  assert.equal(COV_UNIT.trash, '吨/天');
  assert.equal(COV_UNIT.power, 'kW');
  assert.equal(COV_UNIT.health, '人');
  assert.equal(COV_UNIT.police, '人');
  assert.equal(COV_UNIT.school, '人');
  // 设施描述文字里带上单位（水厂 = 吨/天，电厂 = kW）
  const water = FAC_DEF.find((d) => d && d.key === 'WATER');
  const power = FAC_DEF.find((d) => d && d.key === 'POWER');
  const trash = FAC_DEF.find((d) => d && d.key === 'TRASH');
  assert.ok(/吨\/天/.test(water.desc), '水厂描述应包含 吨/天：' + water.desc);
  assert.ok(/kW/.test(power.desc), '电厂描述应包含 kW');
  assert.ok(/吨\/天/.test(trash.desc), '垃圾处理描述应包含 吨/天');
  // 道路描述带通行能力单位（次/天）与限速单位（km/h）
  const local = ROAD_DEF.find((d) => d && d.key === 'LOCAL');
  const arterial = ROAD_DEF.find((d) => d && d.key === 'ARTERIAL');
  assert.ok(/次\/天/.test(local.desc) && /km\/h/.test(local.desc), '支路描述应有 次/天 与 km/h：' + local.desc);
  assert.ok(/次\/天/.test(arterial.desc) && /km\/h/.test(arterial.desc));
});

test('utilText：容量类行文本带单位；缺口带百分比与缺额；无设施/无需求', () => {
  assert.equal(utilText('water', null).text, '无需求');
  assert.equal(utilText('water', { sup: 0, dem: 12, eff: 0 }).text, '无设施');
  assert.equal(utilText('water', { sup: 9000, dem: 1892, eff: 1 }).text, '1,892 / 9,000 吨/天');
  assert.equal(utilText('power', { sup: 6000, dem: 791.4, eff: 1 }).text, '791 / 6,000 kW');
  assert.equal(utilText('trash', { sup: 9000, dem: 1072, eff: 1 }).text, '1,072 / 9,000 吨/天');
  assert.equal(utilText('health', { sup: 12000, dem: 1138, eff: 1 }).text, '1,138 / 12,000 人');
  // 容量不足：缺口百分比 + 缺额（带单位）
  const g = utilText('water', { sup: 1000, dem: 1500, eff: 1000 / 1500 });
  assert.ok(g.text.startsWith('缺口 33%'), g.text);
  assert.ok(g.text.includes('缺 500 吨/天'), g.text);
  assert.equal(g.ratio, 1000 / 1500);
  // 通用格式化
  assert.equal(fmtNum(1234567), '1,234,567');
  assert.equal(withUnit(12.34, 'km', 2), '12.34 km');
});

test('信息视图摘要：水管网/电力/垃圾的「供给 / 需求」带单位；交通/公交/地价带单位', () => {
  const c = town(140);
  const byKey = Object.fromEntries(VIEWS.map((v) => [v.key, v]));
  const wRows = byKey.water.stats(c);
  assert.ok(wRows.find((r) => r[0] === '供给 / 需求')[1].includes('吨/天'), '供水视图应显示 吨/天');
  const pRows = byKey.power.stats(c);
  assert.ok(pRows.find((r) => r[0] === '供给 / 需求')[1].includes('kW'), '电力视图应显示 kW');
  const gRows = byKey.garbage.stats(c);
  assert.ok(gRows.find((r) => r[0] === '供给 / 需求')[1].includes('吨/天'), '垃圾视图应显示 吨/天');
  const tRows = byKey.transit.stats(c);
  assert.ok(tRows.find((r) => r[0] === '航班 / 货轮班次')[1].includes('班/天'));
  const lRows = byKey.land.stats(c);
  assert.ok(lRows.find((r) => r[0] === '平均地价')[1].includes('/ 100'), '地价应标注指数 / 100');
});

test('设施按钮提示：容量带单位（水厂 吨/天、电厂 kW）', () => {
  const app = { tool: 'facility', facType: 1, roadType: 1, zoneType: 1, transitKind: 'bus', brush: 1, roadSnap: 0, roadStraightMode: false, roadElev: 0 };
  const html = facilitySubHtml(app);
  assert.ok(/容量 [\d,]+ 吨\/天/.test(html), '设施按钮提示应显示 吨/天');
  assert.ok(/容量 [\d,]+ kW/.test(html), '设施按钮提示应显示 kW');
});

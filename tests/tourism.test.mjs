// 旅游系统（参考《城市：天际线》的 Tourism）：吸引力模型 / 收入 / 幸福度 / 视图 / 存档
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City, zoneCellToMap } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { TOURISM, tourismModel, tourismHappy } from '../src/sim/tourism.js';
import { VIEW_BY_KEY } from '../src/sim/views.js';

function town(days = 90) {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  for (let i = 0; i < days; i++) c.tickDay(1);
  c.money = 1e7;
  return c;
}

test('旅游模型：公园/休闲/枢纽越多吸引力越高；游客数与收入随之提高；幸福度加成有上限', () => {
  const c = town();
  const b = c.tourism;
  assert.ok(b && b.score > 0, '示例小镇应已有一定旅游吸引力（有公园/休闲设施）');
  assert.ok(b.visitors > 0 && b.revenue > 0, '游客数与收入应为正');
  // 加一座中央公园（半径 24，强覆盖）→ 吸引力上升（先在空地里找一块能建的位置）
  let placed = null;
  for (let y = 8; y <= 40 && !placed; y++) for (let x = 8; x <= 40 && !placed; x++) {
    if (c.road[y * 256 + x] || c.facType[y * 256 + x]) continue;
    if (c.buildFacility(19, x, y).ok) placed = [x, y];
  }
  assert.ok(placed, '应能建出中央公园');
  c.dirty.coverage = true; c._rebuildCoverage();
  c._deriveServiceAndValue();
  c._updateHappiness();
  const t2 = tourismModel(c);
  assert.ok(t2.score > b.score, `新增中央公园后吸引力应提高（${b.score.toFixed(3)} → ${t2.score.toFixed(3)}）`);
  assert.ok(t2.visitors >= b.visitors);
  // 幸福度加成有上限
  assert.equal(tourismHappy(0), 0);
  assert.equal(tourismHappy(10), TOURISM.happyBonusMax);
  assert.ok(tourismHappy(0.5) > 0 && tourismHappy(0.5) < TOURISM.happyBonusMax);
});

test('旅游接入预算与幸福度：finance.tourism 记入营收，幸福度略高于无旅游时的基线', () => {
  const c = town();
  c._deriveServiceAndValue();
  c._updateHappiness();
  const h0 = c.happiness;
  c.tickDay(1);
  assert.ok(c.finance.tourism > 0, '预算里应有旅游收入');
  const rev = c.finance.rev;
  assert.ok(rev >= c.finance.tourism, '旅游收入应计入日收入');
  // 关掉旅游（把 tourism 置 0）后再算幸福度 → 基线更低
  const t0 = c.tourism.score;
  c.tourism = { ...c.tourism, score: 0 };
  c._updateHappiness();
  const hNo = c.happiness;
  c.tourism = { ...c.tourism, score: t0 };
  c._updateHappiness();
  const hYes = c.happiness;
  assert.ok(hYes > hNo, `有旅游吸引力时幸福度应更高（${hNo.toFixed(2)} → ${hYes.toFixed(2)}）`);
});

test('旅游视图：tourism 视图存在并归入分组，采样非空、摘要合法', () => {
  const v = VIEW_BY_KEY.tourism;
  assert.ok(v, '应有 tourism 视图');
  assert.ok(v.sample && v.stats && v.stops && v.stops.length >= 2);
  const c = town();
  const out = new Float32Array(4);
  let filled = 0;
  for (let i = 0; i < 256 * 256; i++) {
    out[0] = out[1] = out[2] = out[3] = -1;
    const r = v.sample(c, i, out);
    if (!r) continue;
    for (let q = 0; q < 4; q++) assert.ok(Number.isFinite(r[q]) && r[q] >= 0 && r[q] <= 255);
    if (r[3] > 0) filled++;
  }
  assert.ok(filled > 20, `旅游视图应有可见结果（实际 ${filled} 格）`);
  const rows = v.stats(c);
  assert.ok(rows.length >= 4);
  for (const [k, val] of rows) {
    assert.ok(typeof k === 'string' && k.length > 0);
    assert.ok(!String(val).includes('NaN') && !String(val).includes('undefined'), `${k}=${val}`);
  }
});

test('存档往返：旅游数据由城市状态重建（读档后 tick 一致），不依赖额外字段', () => {
  const c = town();
  c._deriveServiceAndValue();
  const t0 = c.tourism;
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  const d = new City(1);
  d.loadJSON(s);
  d.tickDay(1);
  assert.ok(d.tourism && d.tourism.score > 0, '读档后应重新算出旅游数据');
  assert.ok(Math.abs(d.tourism.visitors - t0.visitors) <= Math.max(5, t0.visitors * 0.3), `读档后游客数应接近（${t0.visitors} → ${d.tourism.visitors}）`);
  assert.ok(d.finance.tourism > 0, '读档后旅游收入仍在');
});

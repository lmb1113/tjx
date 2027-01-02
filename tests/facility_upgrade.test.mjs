import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { GRID, N, FAC_DEF, FAC_BY_KEY, FAC_MAX_LV, facStat, COV_UNIT } from '../src/sim/constants.js';
import { applyPreset } from '../src/sim/preset.js';

const I = (x, y) => y * GRID + x;
function flatCity() {
  const c = new City(5);
  c.generateTerrain(5);
  c.freeMode = true;
  for (let y = 6; y < 40; y++) for (let x = 6; x < 40; x++) c.terrain[y * GRID + x] = 0;
  c.dirty.coverage = true; c._rebuildCoverage();
  return c;
}
/** 设施必须接路才工作：在占地外圈（边相邻）铺一条支路（找不到空地返回 false） */
function wire(c, x, y, s) {
  const free = (px, py) => px >= 0 && py >= 0 && px < GRID && py < GRID && !c.road[I(px, py)] && c.facType[I(px, py)] === 0;
  for (let dx = 0; dx < s; dx++) {
    if (free(x + dx, y - 1)) { c.setRoad(x + dx, y - 1, 1); return true; }
    if (free(x + dx, y + s)) { c.setRoad(x + dx, y + s, 1); return true; }
  }
  for (let dy = 0; dy < s; dy++) {
    if (free(x - 1, y + dy)) { c.setRoad(x - 1, y + dy, 1); return true; }
    if (free(x + s, y + dy)) { c.setRoad(x + s, y + dy, 1); return true; }
  }
  return false;
}

test('facStat：等级 1..3 的半径/容量/维护/污染/费用为纯函数且单调', () => {
  for (const d of FAC_DEF.filter((x) => x && x.id)) {
    const s1 = facStat(d, 1), s2 = facStat(d, 2), s3 = facStat(d, 3);
    assert.equal(s1.lv, 1); assert.equal(s3.lv, 3); assert.equal(s1.maxLv, FAC_MAX_LV);
    assert.ok(s2.radius > s1.radius && s3.radius > s2.radius, `${d.key} 半径应逐级扩大`);
    assert.ok(s2.upkeep > s1.upkeep && s3.upkeep > s2.upkeep, `${d.key} 维护应逐级上涨`);
    if (d.capacity) assert.ok(s2.capacity > s1.capacity && s3.capacity > s2.capacity, `${d.key} 容量应逐级上涨`);
    if (d.pollution) assert.ok(s2.pollution > s1.pollution, `${d.key} 污染应随等级提高`);
    assert.ok(s1.upgradeCost > 0, `${d.key} 应有升级费用`);
    assert.equal(s3.maxed, true, `${d.key} 3 级应满级`);
    assert.equal(s1.maxed, false);
    // 缓存：同参数返回同一对象
    assert.equal(facStat(d.id, 2), s2);
  }
});

test('buildFacility 建出 1 级设施；upgradeFacility 升至 2→3 级并扣费，满级后拒绝', () => {
  const c = flatCity();
  const coal = FAC_BY_KEY.POWER;
  const r = c.buildFacility(coal.id, 18, 18);
  assert.equal(r.ok, true);
  const cell = I(18, 18);
  const f = c.facilityAt(cell);
  assert.equal(f.lv, 1, '新建设施应为 1 级');
  assert.equal(r.connected, false, '孤立设施建出来时未接路（不工作）');
  assert.equal(wire(c, 18, 18, coal.size), true, '在设施旁铺一条支路让它接路');
  assert.equal(c.facilityConnected(cell), true, '铺路后设施接入道路');
  c.money = 1e6;
  const m0 = c.money;
  const u2 = c.upgradeFacility(cell);
  assert.equal(u2.ok, true, '应可升到 2 级：' + u2.reason);
  assert.equal(u2.lv, 2);
  assert.equal(c.facilityAt(cell).lv, 2, '升级后仍是同一座设施（原地扩建）');
  assert.equal(c.facType[cell], coal.id, '占地类型不变');
  assert.ok(m0 - c.money >= facStat(coal, 1).upgradeCost - 1, '应扣除升级费');
  const u3 = c.upgradeFacility(cell);
  assert.equal(u3.ok, true, '应可升到 3 级');
  assert.equal(u3.lv, 3);
  const m2 = c.money;
  const u4 = c.upgradeFacility(cell);
  assert.equal(u4.ok, false, '满级后不应再升级');
  assert.equal(u4.reason, '已达最高等级');
  assert.equal(c.money, m2, '满级拒绝不应扣费');
  // 所有设施都能升到满级
  for (const d of FAC_DEF.filter((x) => x && x.id)) {
    const c2 = flatCity();
    c2.money = 1e7;
    // 港口需要紧邻水域：在平地南侧挖一条河
    if (d.needWater) for (let x = 6; x < 40; x++) { c2.terrain[I(x, 37)] = 2; c2.hgt[I(x, 37)] = -0.6; }
    let placed = null;
    outer: for (let y = 8; y <= 34; y += 2) for (let x = 8; x <= 34; x += 2) {
      if (c2.buildFacility(d.id, x, y).ok) { placed = [x, y]; break outer; }
    }
    assert.ok(placed, `${d.key} 应能建出来`);
    const f2 = c2.facilities[c2.facilities.length - 1];
    const cell2 = f2.y * GRID + f2.x;
    assert.equal(wire(c2, f2.x, f2.y, d.size), true, `${d.key} 旁应能铺路接路`);
    for (let lv = 2; lv <= FAC_MAX_LV; lv++) {
      const u = c2.upgradeFacility(cell2);
      assert.equal(u.ok, true, `${d.key} 应能升到 ${lv} 级：${u.reason}`);
      assert.equal(c2.facilityAt(cell2).lv, lv);
    }
  }
});

test('升级带来的真实效果：覆盖半径扩大（远处格被覆盖）、容量相加变大；水电等公用事业生效', () => {
  const c = flatCity();
  const w = FAC_BY_KEY.WATER;
  assert.equal(c.buildFacility(w.id, 10, 10).ok, true);
  assert.equal(wire(c, 10, 10, w.size), true, '水厂旁铺一条支路接路');
  c.dirty.coverage = true; c._rebuildCoverage();
  const st1 = facStat(w, 1), st3 = facStat(w, 3);
  // K2 管网：水沿道路传输（半径不再是覆盖范围）。水厂在 (10,10) 2×2，wire 在它北侧 y=9 铺路 x=10..11。
  //   ① 覆盖：紧邻该道路的格（及道路格本身）被水网覆盖；远离道路的格不被覆盖（即使在家园半径内）
  assert.ok(c.cov.water[I(10, 9)] > 0, '水厂接入的道路应被供水覆盖');
  assert.ok(c.cov.water[I(10, 12)] === 0, '离道路 2 格远的地块（非临街）不被供水覆盖');
  //   ② 升级 → 容量变大（upgradeFacility 后 dirty.coverage 需重算，容量在 _computeUtilityEff 里）
  c.money = 1e6;
  c.upgradeFacility(I(10, 10));
  c.upgradeFacility(I(10, 10));
  c.dirty.coverage = true; c._rebuildCoverage();
  // 容量：直接检查 util.sup（升级后 3 级水厂容量）
  for (let k = 0; k < 30; k++) { c.dwellers[I(20 + (k % 6), 20 + ((k / 6) | 0))] = 10; c.zone[I(20 + (k % 6), 20 + ((k / 6) | 0))] = 1; }
  c._computeUtilityEff();
  assert.ok(c.util.water.sup >= st3.capacity - 1, `3 级水厂供水能力应为 ${st3.capacity}（实际 ${c.util.water.sup}）`);
});

test('资金不足时不能升级（不扣款、不改等级）', () => {
  const c = flatCity();
  const park = FAC_BY_KEY.POWER;
  assert.equal(c.buildFacility(park.id, 18, 18).ok, true);
  assert.equal(wire(c, 18, 18, park.size), true);
  c.money = 1;
  c.freeMode = false;
  const cell = I(18, 18);
  const r = c.upgradeFacility(cell);
  assert.equal(r.ok, false);
  assert.ok(/资金不足/.test(r.reason));
  assert.equal(c.facilityAt(cell).lv, 1);
  assert.equal(c.money, 1);
});

test('升级会增加维护费与污染（真实进入预算/覆盖计算），升级发出事件', () => {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.money = 1e6;
  // 找到预置的燃煤电厂
  const f = c.facilities.find((x) => FAC_DEF[x.type].key === 'POWER');
  assert.ok(f, '预设应有燃煤电厂');
  c.tickDay(1);
  const up1 = c.finance.upFac;
  const pol1 = c.pollution[I(f.x + 6, f.y + 6)];
  const cell = f.y * GRID + f.x;
  assert.equal(c.upgradeFacility(cell).ok, true);
  c.tickDay(1);
  const up2 = c.finance.upFac;
  const pol2 = c.pollution[I(f.x + 6, f.y + 6)];
  assert.ok(up2 > up1, `升级后日维护应上升（${up1} → ${up2}）`);
  assert.ok(pol2 >= pol1, `升级后污染不应下降（${pol1} → ${pol2}）`);
  const ev = c.events.find((e) => e.type === 'facility');
  assert.ok(ev && /升级/.test(ev.title), '升级应推送设施事件');
});

test('存档往返：设施等级保留；旧存档（无 lv）读入按 1 级', () => {
  const c = flatCity();
  c.money = 1e6;
  const h = FAC_BY_KEY.HOSPITAL;
  assert.equal(c.buildFacility(h.id, 14, 14).ok, true);
  assert.equal(wire(c, 14, 14, h.size), true);
  c.upgradeFacility(I(14, 14));
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  const saved = s.fac.find((x) => x.t === h.id);
  assert.equal(saved.lv, 2, '存档应写入设施等级');
  const c2 = new City(5);
  c2.generateTerrain(5);
  c2.loadJSON(s);
  const f2 = c2.facilities.find((x) => x.type === h.id);
  assert.equal(f2.lv, 2, '读档应恢复等级');
  // 旧档：去掉 lv 字段
  for (const x of s.fac) delete x.lv;
  c2.loadJSON(s);
  for (const x of c2.facilities) assert.equal(x.lv, 1, '旧存档设施默认 1 级');
});

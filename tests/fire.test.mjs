// 灾害事件：火灾（参考《城市：天际线》的火灾 / 消防）—— 纯规则 + 模拟接入 + 存档往返
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City, zoneCellToMap } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { FIRE, fireRisk, fireFightProgress, fireSpreads, normalizeFire } from '../src/sim/disaster.js';

function town() {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  for (let i = 0; i < 100; i++) c.tickDay(1);
  return c;
}

test('火灾规则：消防覆盖降低起火概率与扑灭进度；火势阈值判定；规范化容错', () => {
  // 无覆盖：风险最大；有覆盖：显著降低
  const r0 = fireRisk(0, 1), r1 = fireRisk(1, 1);
  assert.ok(r1 < r0 * 0.3, `消防满覆盖应大幅降低起火概率（${r0} → ${r1}）`);
  assert.ok(Math.abs(r1 - r0 * FIRE.coveredFactor) < 1e-12, '覆盖系数应精确生效（r1 = r0 × coveredFactor）');
  // 扑灭进度：有覆盖 > 无覆盖
  assert.ok(fireFightProgress(1, 1) > fireFightProgress(0, 1) * 3, '有消防覆盖扑灭快得多');
  assert.ok(fireFightProgress(1, 1) > FIRE.growPerDay, '满覆盖扑救速度应快于火势增长');
  assert.ok(fireFightProgress(0, 1) < FIRE.growPerDay, '无覆盖时火势增长快于自熄');
  // 蔓延阈值
  assert.equal(fireSpreads(0.2), false);
  assert.equal(fireSpreads(FIRE.spreadAt), true);
  assert.equal(fireSpreads(1), true);
  // 规范化：脏数据被丢弃/夹取
  assert.equal(normalizeFire(null), null);
  assert.equal(normalizeFire({}), null);
  const f = normalizeFire({ anchor: 12, grow: 5, ext: -3, age: 2 });
  assert.equal(f.anchor, 12);
  assert.equal(f.grow, 1, 'grow 应夹到 0..1');
  assert.equal(f.ext, 0, 'ext 应夹到 0..1');
});

test('有消防覆盖的建筑起火后会被扑灭（建筑保留、火点清除）', () => {
  const c = town();
  let covered = null;
  for (const a of c.ownedZoneList) {
    if (c.bldLvl[a] > 0 && c.cov.fire[zoneCellToMap(a)] > 0.6) { covered = a; break; }
  }
  assert.ok(covered != null, '示例小镇应有消防覆盖的建筑');
  const lv0 = c.bldLvl[covered];
  const f = c.igniteBuilding(covered);
  assert.ok(f, '应能点燃');
  assert.equal(c.fires.length, 1);
  let days = 0;
  while (c.fires.length && days < 40) { c.tickDay(1); days++; }
  assert.equal(c.fires.length, 0, '覆盖内应被扑灭');
  assert.ok(days <= 8, `覆盖内应在数天内扑灭（实际 ${days} 天）`);
  assert.ok(c.bldLvl[covered] > 0, '扑灭后建筑应保留');
});

test('无消防覆盖的建筑起火后会烧毁（建筑被清掉、产生事件）', () => {
  const c = town();
  let uncovered = null;
  for (const a of c.ownedZoneList) {
    if (c.bldLvl[a] > 0 && c.cov.fire[zoneCellToMap(a)] === 0) { uncovered = a; break; }
  }
  assert.ok(uncovered != null, '示例小镇应有消防覆盖之外的建筑');
  const lv0 = c.bldLvl[uncovered];
  const evBefore = c.events.length;
  c.igniteBuilding(uncovered);
  let days = 0;
  while (c.fires.length && days < 80) { c.tickDay(1); days++; }
  assert.equal(c.fires.length, 0);
  assert.equal(c.bldLvl[uncovered], 0, `无消防覆盖的建筑应被烧毁（原等级 ${lv0}）`);
  assert.ok(c.events.some((e) => e.type === 'fire'), '应产生火灾事件');
  assert.ok(c.events.length > evBefore);
});

test('火灾会蔓延到邻近建筑：拆掉消防站后（无消防覆盖），火点会烧到邻居', () => {
  const c = town();
  // 拆掉所有消防设施 → 全镇无消防覆盖（模拟「没修消防站」的新城）
  for (const f of c.facilities.slice()) { if ([6, 14].includes(f.type)) c.removeFacilityAt(f.y * 256 + f.x); }
  c.money = 1e7;
  for (let i = 0; i < 120; i++) c.tickDay(1);
  const zl = c.ownedZoneList.filter((a) => c.bldLvl[a] > 0 && c.cov.fire[zoneCellToMap(a)] === 0 && c._fireNeighbors(a).length > 0);
  assert.ok(zl.length > 0, '拆掉消防站后应有无覆盖且有邻居的建筑');
  const target = zl[0];
  const nbs = c._fireNeighbors(target);
  c.igniteBuilding(target);
  let spread = false;
  for (let i = 0; i < 80; i++) {
    c.tickDay(1);
    if (c.fires.some((f) => f.anchor !== target)) { spread = true; break; }
    if (!c.fires.length) break;
  }
  assert.equal(spread, true, '无消防覆盖时火势达到阈值应蔓延到邻近建筑');
  assert.ok(nbs.some((n) => c.fires.some((f) => f.anchor === n)) || c.fires.some((f) => f.anchor !== target));
});

test('自动起火：正常小镇长期运行会出现火点（不会永不发生）', () => {
  const c = town();
  let fireDays = 0;
  for (let i = 0; i < 500; i++) { c.tickDay(1); if (c.fires.length) fireDays++; }
  assert.ok(fireDays > 0, '城市长期运行应偶尔发生火灾（消防覆盖会降低概率但不应为零）');
  assert.ok(fireDays < 500, '不应每天都有火灾');
});

test('存档往返：fires 保存并读回；旧档无 fires 字段不崩', () => {
  const c = town();
  const a = c.ownedZoneList.find((x) => c.bldLvl[x] > 0);
  c.igniteBuilding(a);
  c.fires[0].grow = 0.42;
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  assert.equal(s.fires.length, 1);
  assert.equal(s.fires[0].anchor, a);
  const d = new City(1);
  d.loadJSON(s);
  assert.equal(d.fires.length, 1);
  assert.equal(d.fires[0].anchor, a);
  assert.ok(Math.abs(d.fires[0].grow - 0.42) < 1e-6, '火势进度应保留');
  // 旧档（无 fires）
  const s2 = JSON.parse(JSON.stringify(c.toJSON()));
  delete s2.fires;
  const e = new City(1);
  e.loadJSON(s2);
  assert.equal(e.fires.length, 0);
  // extinguishFire
  assert.equal(c.extinguishFire(a), true);
  assert.equal(c.fires.length, 0);
  assert.equal(c.extinguishFire(a), false, '重复扑灭应返回 false');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { GRID, N, FAC_DEF, FAC_BY_KEY, COV_KEYS } from '../src/sim/constants.js';

function flatCity() {
  const c = new City(5);
  c.generateTerrain(5);
  c.freeMode = true;
  // 清出一块平地
  for (let y = 6; y < 40; y++) for (let x = 6; x < 40; x++) c.terrain[y * GRID + x] = 0;
  c.dirty.coverage = true; c._rebuildCoverage();
  return c;
}
const I = (x, y) => y * GRID + x;

/** 给设施占地外圈铺一条支路（设施必须接路才工作：测试里手工补路） */
function connectFacility(c, x, y, size = 1) {
  for (let dx = 0; dx < size; dx++) {
    const rx = x + dx, ry = y - 1;
    if (ry >= 0 && !c.road[I(rx, ry)] && c.facType[I(rx, ry)] === 0) c.setRoad(rx, ry, 1);
  }
}

/** 某设施已建成后，在它四周找一格空地铺支路让它接路（找不到返回 false） */
function wireFacility(c, f) {
  const s = f.s || 1;
  const free = (x, y) => x >= 0 && y >= 0 && x < GRID && y < GRID && !c.road[I(x, y)] && c.facType[I(x, y)] === 0;
  for (let x = f.x; x < f.x + s; x++) {
    if (free(x, f.y - 1)) { c.setRoad(x, f.y - 1, 1); return true; }
    if (free(x, f.y + s)) { c.setRoad(x, f.y + s, 1); return true; }
  }
  for (let y = f.y; y < f.y + s; y++) {
    if (free(f.x - 1, y)) { c.setRoad(f.x - 1, y, 1); return true; }
    if (free(f.x + s, y)) { c.setRoad(f.x + s, y, 1); return true; }
  }
  return false;
}

test('设施表：29 种、按 id 索引、覆盖类别都在 COV_KEYS 内', () => {
  const list = FAC_DEF.filter((d) => d && d.id);
  assert.equal(list.length, 29);
  for (const d of list) {
    assert.equal(FAC_DEF[d.id], d);
    assert.ok(COV_KEYS.includes(d.cov), `${d.key} 的 cov=${d.cov} 必须在 COV_KEYS 内`);
    assert.ok(d.cost > 0 && d.radius >= 8 && d.size >= 1 && d.size <= 4);
  }
  // 每类服务至少有一种设施
  for (const k of COV_KEYS) assert.ok(list.some((d) => d.cov === k), `缺少 ${k} 类设施`);
});

test('同类多设施：电容量相加（煤电+风电）；公园可叠加覆盖；污水处理压低污染', () => {
  const c = flatCity();
  const coal = FAC_BY_KEY.POWER, wind = FAC_BY_KEY.CLEANPOWER;
  // K2 管网：电力沿道路传输。connectFacility 在煤电（20,20 3×3）北侧 y=19 铺路 x=20..22
  connectFacility(c, 20, 20, 3);
  assert.equal(c.buildFacility(coal.id, 20, 20).ok, true);
  c.dirty.coverage = true; c._rebuildCoverage();
  const coalCov = c.cov.power[I(20, 19)]; // 紧贴电厂的北侧道路格
  assert.ok(coalCov > 0, '煤电应覆盖（沿它接入的道路）');
  // 风电放在远处（connectFacility 在 y=3 铺路 x=4..5 → 独立网络，覆盖自己接入的路）
  connectFacility(c, 4, 4, 2);
  assert.equal(c.buildFacility(wind.id, 4, 4).ok, true);
  c.dirty.coverage = true; c._rebuildCoverage();
  assert.equal(c.cov.power[I(4, 3)], 1, '风电应覆盖它接入的道路');
  // 把两段路连通（y=3 从 x=4 到 20 的竖线 + x=20 从 y=3 到 19 的竖线）→ 两个电厂并入同一网络 → 容量相加
  for (let x = 5; x <= 20; x++) c.setRoad(x, 3, 1);
  for (let y = 4; y <= 18; y++) c.setRoad(20, y, 1);
  c.dirty.coverage = true; c._rebuildCoverage();
  c._computeUtilityEff();
  assert.ok(c.util.power.sup >= 6000 + 3200 - 1, '同网络内电容量应相加');
  // 污染：风电零污染，不增加周围污染
  const polBefore = c.pollution[I(8, 8)];
  assert.equal(polBefore, 0, '清洁电源不产生污染');

  // 公园叠加：两座小公园的覆盖强度应高于一座
  connectFacility(c, 10, 10, 1);
  connectFacility(c, 11, 10, 1);
  assert.equal(c.buildFacility(FAC_BY_KEY.PARK.id, 10, 10).ok, true);
  c.dirty.coverage = true; c._rebuildCoverage();
  const one = c.cov.park[I(10, 10)];
  assert.equal(c.buildFacility(FAC_BY_KEY.PARK.id, 11, 10).ok, true);
  c.dirty.coverage = true; c._rebuildCoverage();
  const two = c.cov.park[I(10, 10)];
  assert.ok(two >= one, '两座公园的叠加覆盖不应低于一座');

  // 污水处理厂：覆盖内 pollutionIn 降低
  c.freeMode = true;
  c.zone[I(20, 30)] = 3; c.bldLvl[I(20, 30)] = 3; c.dirty.coverage = true; c._rebuildCoverage();
  // 找个远离电厂的地方放污水厂并人为加污染（先铺一条路让它接路）
  connectFacility(c, 4, 30, 3);
  c.buildFacility(FAC_BY_KEY.TREATMENT.id, 4, 30);
  c.dirty.coverage = true; c._rebuildCoverage();
  c.pollution[I(3, 30)] = 60; c.pollution[I(4, 30)] = 60; c.pollution[I(5, 30)] = 60;
  c._deriveServiceAndValue();
  const cleaned = c.pollutionIn[I(4, 30)];
  c.pollution.fill(0); c.pollution[I(3, 30)] = 60; c.pollution[I(4, 30)] = 60; c.pollution[I(5, 30)] = 60;
  c.cov.clean.fill(0);
  c._deriveServiceAndValue();
  const raw = c.pollutionIn[I(4, 30)];
  assert.ok(cleaned < raw * 0.8, `污水厂应显著降低吸入污染: ${cleaned} vs ${raw}`);
});

test('新设施全部可建造并可拆除；公用事业效率含风电与医院/分局容量', () => {
  const c = flatCity();
  c.money = 1e7;
  let placed = 0;
  for (const def of FAC_DEF) {
    if (!def || !def.id) continue;
    // 按 6 格间距选址（给每座设施留出外侧铺路 / 接路的空间），找到第一个可建位置后立刻在旁边铺一条支路
    let ok = false;
    outer: for (let y = 2; y < 44; y += 6) for (let x = 2; x < 44; x += 6) {
      const r = c.buildFacility(def.id, x, y);
      if (r.ok) {
        wireFacility(c, c.facilities[c.facilities.length - 1]);
        ok = true; placed++; break outer;
      }
    }
    assert.ok(ok, `${def.name} 应能找到位置建造`);
  }
  assert.equal(placed, 29);
  c.dirty.coverage = true; c._rebuildCoverage();
  // 拆除一个设施：应释放占地并减少计数
  const f = c.facilities[c.facilities.length - 1];
  const cell = f.y * GRID + f.x;
  const type = c.removeFacilityAt(cell);
  assert.ok(type > 0);
  assert.equal(c.facType[cell], 0);
  assert.equal(c.facilities.length, 28);
  // 需求：放 500 人口对应的住宅，检查 util 效率与覆盖
  for (let k = 0; k < 30; k++) { c.zone[I(20 + (k % 6), 20 + ((k / 6) | 0))] = 1; c.dwellers[I(20 + (k % 6), 20 + ((k / 6) | 0))] = 10; }
  c.dirty.coverage = true; c._rebuildCoverage();
  c.tickDay(1);
  // 医院/分局存在时医疗/治安容量应 >= 12000
  assert.ok(c.util.health.sup >= 12000, '医疗容量应包含医院 / 大医院');
  assert.ok(c.util.police.sup >= 12000, '治安容量应包含警察局 / 公安局');
  assert.ok(c.util.power.sup >= 6000 + 3200 - 1, '电力容量应含风电（若未被拆）');
});

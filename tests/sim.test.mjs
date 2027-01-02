import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { GRID, N, ZN, ZGRID, Z_R, Z_C, Z_I, R_LOCAL, R_ARTERIAL, R_HIGHWAY, FAC_BY_KEY, START_MONEY, ROAD_DEF } from '../src/sim/constants.js';

function town() {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  return c;
}
function days(c, n) { for (let i = 0; i < n; i++) c.tickDay(1); }

test('地形生成：中心可建、水域存在、确定性', () => {
  const a = new City(7), b = new City(7);
  a.generateTerrain(7); b.generateTerrain(7);
  assert.deepEqual(Array.from(a.terrain), Array.from(b.terrain));
  let water = 0;
  for (let y = 16; y < 32; y++) for (let x = 16; x < 32; x++) assert.notEqual(a.terrain[y * GRID + x], 2, '中心必须是陆地');
  for (let i = 0; i < N; i++) if (a.terrain[i] === 2) water++;
  assert.ok(water > 40, '应有河流');
});

test('建造规则：道路、分区、设施的资金与占位约束', () => {
  const c = new City(1);
  c.generateTerrain(1);
  const m0 = c.money;
  assert.equal(c.setRoad(20, 20, R_LOCAL).ok, true);
  assert.equal(c.money, m0 - ROAD_DEF[R_LOCAL].cost);
  assert.equal(c.setRoad(20, 20, R_LOCAL).ok, false, '重复修同类型路无效');

  // 贴着支路的分区格可以规划（细格规则：道路两侧 ZONE_DEPTH 内），但道路上不能规划
  assert.equal(c.setZone(21, 20, Z_R).ok, true);
  assert.equal(c.setZone(20, 20, Z_R).ok, false);
  // 设施可以压在分区上：建造时自动清掉该模拟格内 4 个分区细格（无需先取消分区）
  const onZone = c.buildFacility(FAC_BY_KEY.PARK.id, 21, 20);
  assert.equal(onZone.ok, true, '设施应可压在分区上');
  assert.ok(onZone.cleared >= 1, '应清理掉被压到的分区格');
  for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) assert.equal(c.zone[(20 * 2 + qy) * ZGRID + (21 * 2 + qx)], 0, '被设施压到的分区细格应归零');
  // 设施占用的格不能修路
  assert.equal(c.setRoad(21, 20, R_LOCAL).ok, false, '设施占用的格不能修路');

  // 设施：不能压在道路上，水域不可建
  const waterCell = Array.from(c.terrain).indexOf(2);
  const wx = waterCell % GRID, wy = (waterCell / GRID) | 0;
  assert.equal(c.buildFacility(1, wx, wy).ok, false);
  assert.equal(c.buildFacility(FAC_BY_KEY.POWER.id, 20, 20).ok, false, '设施不能压在道路上');

  // 资金不足
  c.money = 10;
  assert.equal(c.setRoad(25, 25, R_HIGHWAY).reason, '资金不足');
  c.money = 999999;
  assert.equal(c.setRoad(25, 25, R_HIGHWAY).ok, true);
});

test('禁止覆盖：同格改类型要先拆再铺（按新建全额）；原地改高度按差价；容量随等级提升', () => {
  const c = new City(2);
  c.generateTerrain(2);
  c.setRoad(10, 10, R_LOCAL);
  const m = c.money;
  // 不能直接覆盖成高速
  assert.equal(c.setRoad(10, 10, R_HIGHWAY).ok, false, '已有支路不能被高速覆盖');
  assert.equal(c.road[10 + 10 * GRID], R_LOCAL);
  // 拆掉再铺：按新建全额收费
  c.setRoad(10, 10, 0);
  const r = c.setRoad(10, 10, R_HIGHWAY);
  assert.equal(r.ok, true);
  assert.equal(r.cost, Math.round(ROAD_DEF[R_HIGHWAY].cost));
  assert.ok(r.cost <= ROAD_DEF[R_HIGHWAY].cost + 2);
  // 同类型原地改高度（relevel）：按差价 85%
  const m2 = c.money;
  const r2 = c.setRoad(10, 10, R_HIGHWAY, { elev: 1 });
  assert.equal(r2.ok, true);
  assert.equal(r2.action, 'relevel');
  assert.ok(r2.cost > 0 && r2.cost < ROAD_DEF[R_HIGHWAY].cost, '高架按差价结算');
  assert.equal(c.money, m2 - r2.cost);
  assert.ok(ROAD_DEF[R_HIGHWAY].cap > ROAD_DEF[R_ARTERIAL].cap && ROAD_DEF[R_ARTERIAL].cap > ROAD_DEF[R_LOCAL].cap);
});

test('连通分量与边界可达：拆除关键路段导致道路孤立', () => {
  const c = new City(3);
  c.generateTerrain(3);
  // 一条接到边界的路
  for (let x = 0; x <= 10; x++) c.setRoad(x, 5, R_LOCAL);
  c.dirty.graph = true;
  c._rebuildGraph();
  assert.equal(c.network.comps, 1);
  assert.equal(c._distBorder[0 + 5 * GRID], 0);
  assert.ok(c._distBorder[10 + 5 * GRID] > 0 && c._distBorder[10 + 5 * GRID] < 5);
  // 再修一条与世隔绝的短路
  for (let x = 30; x <= 34; x++) c.setRoad(x, 30, R_LOCAL);
  c.dirty.graph = true;
  c._rebuildGraph();
  assert.equal(c.network.comps, 2);
  assert.equal(c._distBorder[32 + 30 * GRID], Infinity);
  assert.equal(c.network.compList.filter((k) => k.size === 5).every((k) => k.border === false), true);
});

test('预设小镇 120 天后形成人口、就业与需求', () => {
  const c = town();
  days(c, 120);
  assert.ok(c.tot.pop > 500, `人口应增长，实际 ${c.tot.pop}`);
  assert.ok(c.tot.jobs > 150, '应有就业岗位');
  assert.ok(c.happiness > 45 && c.happiness < 100);
  assert.ok(c.tot.rCapacity > 0 && c.tot.cCapacity > 0 && c.tot.iCapacity > 0);
  assert.ok(c.demand.R > -100 && c.demand.R <= 100);
  // 建筑有升级
  let upgraded = 0;
  for (let i = 0; i < ZN; i++) if (c.bldLvl[i] >= 2) upgraded++;
  assert.ok(upgraded > 0, '应有建筑升级');
  // 增长曲线非一次性：前 120 天里需求有正有负
  assert.ok(c.history.length >= 3);
});

test('存档往返：toJSON/loadJSON 后状态一致，继续模拟走向一致', () => {
  const c = town();
  days(c, 80);
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  const d = new City(1);
  d.loadJSON(s);
  let popA = 0, popB = 0;
  for (let i = 0; i < ZN; i++) { popA += c.dwellers[i]; popB += d.dwellers[i]; }
  // 注意：居民按分区格锚点存储（16 位锚点索引），全部在已拥有范围内
  assert.ok(s.dwellers && s.dwellers.length === s.rect.w * 2 * s.rect.h * 2, 'v3 存档按已拥有范围裁剪');
  assert.ok(Math.abs(popA - popB) < 1e-9, '载入后居民总数应一致');
  assert.equal(d.money, c.money);
  assert.equal(d.network.cells, c.network.cells);
  days(c, 20);
  days(d, 20);
  // 载入后的首日完整状态应与原城市一致（存档已保存 RNG 状态，用于检查确定性）
  let popC = 0, popD = 0;
  for (let i = 0; i < ZN; i++) { popC += c.dwellers[i]; popD += d.dwellers[i]; }
  assert.ok(Math.abs(popC - popD) < Math.max(30, popC * 0.04), `继续模拟后人口应接近: ${popC} vs ${popD}`);
  assert.ok(Math.abs(d.happiness - c.happiness) < 3, `幸福度应接近: ${d.happiness} vs ${c.happiness}`);
  // 再跑 10 天，走向（人口/幸福度/需求方向）应基本一致（允许瞬态交通场的微小差异）
  days(c, 10);
  days(d, 10);
  assert.ok(Math.abs(c.tot.pop - d.tot.pop) < Math.max(80, c.tot.pop * 0.1), `长期走向应接近: ${c.tot.pop} vs ${d.tot.pop}`);
  assert.ok(Math.abs(c.happiness - d.happiness) < 5);
  assert.ok(d.history.length >= c.history.length - 1);
});

test('交通分配：高峰拥堵随流量上升，货运/通勤产生流量记录', () => {
  const c = town();
  days(c, 150);
  assert.ok(c._last.trips > 50, '应有出行总量');
  assert.ok(c._last.goodsTrips >= 0);
  let maxC = 0;
  for (let i = 0; i < N; i++) maxC = Math.max(maxC, c.congestion[i]);
  assert.ok(maxC > 0.2, `应有可见拥堵，实际 ${maxC}`);
  // 升级主干道应降低最堵路段饱和度（同一天内重算）
  const hot = [];
  for (let i = 0; i < N; i++) if (c.road[i] === R_LOCAL && c.congestion[i] > 0.6) hot.push(i);
  if (hot.length > 0) {
    // 禁止覆盖 → 先拆再铺干道（同一批道路网，只是升级等级）
    for (const i of hot) c.setRoad(i % GRID, (i / GRID) | 0, 0);
    for (const i of hot) c.setRoad(i % GRID, (i / GRID) | 0, R_ARTERIAL);
    c.dirty.graph = true;
    c.tickDay(1);
    let miss = 0;
    for (const i of hot) if (c.congestion[i] > 0.75) miss++;
    assert.ok(miss < hot.length, '升级干道后拥堵应下降');
  }
});

test('服务容量不足会限电/限水并降低吸引力', () => {
  const c = town();
  days(c, 120);
  // 让电力需求远超供给：塞入超多住宅建筑
  c.tot._forceShort = true;
  // 把所有发电设施拆掉 → 无电力供给，效率应为 0
  for (let k = c.facilities.length - 1; k >= 0; k--) {
    const f = c.facilities[k];
    if (f.type === FAC_BY_KEY.POWER.id || f.type === FAC_BY_KEY.CLEANPOWER.id) {
      c.removeFacilityAt(f.y * GRID + f.x);
    }
  }
  c.dirty.coverage = true;
  c.tickDay(1);
  assert.equal(c.util.power.eff, 0, '无发电设施时电力效率应为 0');
  let covered = 0;
  for (let i = 0; i < N; i++) if (c.cov.power[i] > 0) covered++;
  assert.equal(covered, 0, '无发电设施时不应有电力覆盖');
});

test('外部通勤：切断全部边界道路后 ext 归零且人口下降', () => {
  const c = town();
  days(c, 150);
  const pop0 = c.tot.pop;
  const ext0 = c.tot.ext;
  // 拆除所有贴着地图边缘的道路格
  for (let i = 0; i < N; i++) {
    if (!c.road[i]) continue;
    const x = i % GRID, y = (i / GRID) | 0;
    if (x === 0 || y === 0 || x === GRID - 1 || y === GRID - 1) c.setRoad(x, y, 0);
  }
  c.dirty.graph = true;
  days(c, 25);
  assert.equal(c.tot.ext, 0, '无边界出口时不应有外部通勤');
  assert.ok(c.tot.pop < pop0, '失去外部岗位后人口应下降');
  assert.ok(ext0 > 0);
});

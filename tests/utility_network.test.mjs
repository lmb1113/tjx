// 电网 / 水网连接（参考《城市：天际线 2》）：电与水沿道路传输
//
//   规则：
//   1. 可通行地面道路（非轨道 / 非高架 / 非隧道）携带电网与水网；
//      道路的 4 邻接连通分量 = 一个网络；不同网络互不相连。
//   2. 临街建筑自动接入其相邻道路所在的网络（不用逐栋接线）；建筑无路 → 无电无水。
//   3. 发电厂 / 水厂（接路）把容量注入相邻道路的网络；同网络内的容量相加。
//   4. 每个网络独立核算容量/需求/效率：某网络容量不足 → 只限该网络内的建筑
//      （局部瓶颈），其它网络不受影响；修路连通两个网络 → 合并，容量互补。
//   5. 拆路 / 改高架 / 改轨道 → 网络断开、覆盖消失（不再按半径覆盖）。
//   6. 水厂 / 水塔不再按半径供水，煤电 / 风电不再按半径供电。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { GRID, N, ZGRID, ZN, FAC_BY_KEY, R_LOCAL, R_ARTERIAL, Z_R, Z_C, Z_I } from '../src/sim/constants.js';
import { utilityNetworks, buildRoadNetworks, roadCarriesNetwork, zoneAccessRoad } from '../src/sim/utilities.js';

const I = (x, y) => y * GRID + x;

function flat(seed = 5) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.terrain.fill(0); c.hgt.fill(0.4);
  c.freeMode = true; c.money = 1e7;
  return c;
}
/** 在 (mx,my) 放一栋 2×2 分区格的建筑锚点（临街朝向 N，y0=mx*2, y0=my*2 北侧为路） */
function putBld(c, mx, my, zone = Z_R, lv = 2, dwellers = 20) {
  const a = (my * 2) * ZGRID + mx * 2;
  c.zone[a] = zone; c.bldLvl[a] = lv; c.dwellers[a] = dwellers;
  c.lotSpan[a] = 2; c.lotDepth[a] = 2; c.lotSide[a] = 78; c.lotX0[a] = mx * 2; c.lotY0[a] = my * 2;
  for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) c.lotRoot[(my * 2 + qy) * ZGRID + (mx * 2 + qx)] = a;
  return a;
}
function hroad(c, x0, x1, y, t = R_LOCAL) { for (let x = x0; x <= x1; x++) c.setRoad(x, y, t); }
function refresh(c) { c.dirty.graph = true; c.dirty.coverage = true; c._rebuildGraph(); c._rebuildCoverage(); c._computeUtilityEff(); c._deriveServiceAndValue(); }

test('道路携带管网：普通地面道路算；轨道 / 高架 / 隧道不算', () => {
  const c = flat();
  c.setRoad(10, 10, R_LOCAL);
  assert.equal(roadCarriesNetwork(c, I(10, 10)), true, '支路携带管网');
  c.setRoad(11, 10, R_LOCAL, { elev: 1 });
  assert.equal(roadCarriesNetwork(c, I(11, 10)), false, '高架不携带管网');
  c.setRoad(12, 10, R_LOCAL); c.roadTunnel[I(12, 10)] = 1;
  assert.equal(roadCarriesNetwork(c, I(12, 10)), false, '隧道不携带管网');
  c.setRoad(9, 9, 0); c.setRoad(9, 9, 9); // 地铁轨
  assert.equal(roadCarriesNetwork(c, I(9, 9)), false, '轨道不携带管网');
});

test('网络连通分量：断开的道路 = 不同网络；修路连通后合并；拆路断开', () => {
  const c = flat();
  hroad(c, 10, 14, 20); hroad(c, 20, 24, 20);
  let r = buildRoadNetworks(c);
  assert.equal(r.count, 2, '两段断路 = 2 张网');
  assert.notEqual(r.comp[I(12, 20)], r.comp[I(22, 20)], '断开的道路在不同网络');
  // 连通
  hroad(c, 15, 19, 20);
  r = buildRoadNetworks(c);
  assert.equal(r.count, 1, '连通后合并为 1 张网');
  // 拆掉中间一格 → 重新断开
  c.setRoad(17, 20, 0);
  r = buildRoadNetworks(c);
  assert.equal(r.count, 2, '拆掉连接格 → 断开成 2 张网');
});

test('临街建筑自动接入所在路网；建筑无路 = 无电无水；不再按半径覆盖', () => {
  const c = flat();
  hroad(c, 10, 16, 20);
  c.buildFacility(FAC_BY_KEY.POWER.id, 10, 16);
  hroad(c, 10, 12, 19); // 电厂接路（连到 y=20 的路）
  const a = putBld(c, 14, 21, Z_R, 2, 20); // 住宅在 y=21~22（临路 y=20 南侧）
  refresh(c);
  assert.ok(c.cov.power[I(14, 21)] > 0, '临街建筑格应被所在网络覆盖');
  // 远离道路（非临街，但仍在旧半径 30 格内）→ 不覆盖
  const b = putBld(c, 14, 30, Z_R, 2, 20);
  refresh(c);
  assert.equal(c.cov.power[I(14, 30)], 0, '不临街的地块不覆盖（K2：沿路传输，不是半径）');
  // 给远处那块铺一条自己接自己的路，但没电厂 → 覆盖为 0（网络没容量）
  hroad(c, 12, 16, 32);
  refresh(c);
  assert.equal(c.cov.power[I(14, 30)], 0, '没有电厂的独立网络不供电');
});

test('同网络容量相加：电厂 + 风电并入同一网络；分开则各自独立', () => {
  const c = flat();
  // 网 A：煤电（3×3，x10..12,y16..18，南侧 y=19 紧贴）+ 风电（2×2，x24..25,y16..17，南侧 y=18 紧贴）
  hroad(c, 10, 26, 20);
  c.buildFacility(FAC_BY_KEY.POWER.id, 10, 16); hroad(c, 10, 12, 19);
  c.buildFacility(FAC_BY_KEY.CLEANPOWER.id, 24, 16); hroad(c, 24, 25, 18); hroad(c, 24, 25, 19);
  refresh(c);
  c._computeUtilityEff();
  assert.ok(c.util.power.sup >= 6000 + 3200 - 1, '同网络电容量相加: ' + c.util.power.sup);
  // 再放一台风电在独立的孤路（没有连到主网）→ 总 sup 不变，但形成第 2 张网
  hroad(c, 40, 44, 20);
  c.buildFacility(FAC_BY_KEY.CLEANPOWER.id, 40, 16); hroad(c, 40, 41, 18); hroad(c, 40, 41, 19);
  refresh(c);
  c._computeUtilityEff();
  assert.equal(c._utilNet.count, 2, '孤路 = 第 2 张网');
  assert.ok(c.util.power.sup >= 6000 + 3200 + 3200 - 2, '总量含两台风电');
});

test('K2 局部瓶颈：某网络无电厂 → 该网络内建筑限电（eff=0），另一网络正常；联网后恢复', () => {
  const c = flat();
  // 网 A（有电厂）：y=20, x=10..20；网 B（无电厂）：y=20, x=40..50
  hroad(c, 10, 20, 20); hroad(c, 40, 50, 20);
  c.buildFacility(FAC_BY_KEY.POWER.id, 10, 16); hroad(c, 10, 12, 19);
  putBld(c, 14, 21, Z_R, 2, 20); // 网 A 的住宅
  putBld(c, 44, 21, Z_R, 2, 20); // 网 B 的住宅
  refresh(c);
  const un = c._utilNet;
  const nA = un.comp[I(14, 20)], nB = un.comp[I(44, 20)];
  assert.notEqual(nA, nB, '两张网');
  assert.ok(un.power.capOf[nA] > 0 && un.power.capOf[nB] === 0, 'A 有电、B 没电');
  assert.equal(un.power.effOf[nA], 1, 'A 效率 100%');
  assert.equal(un.power.effOf[nB], 0, 'B 效率 0（限电）');
  assert.ok(c.service[I(14, 21)] > 0.05, 'A 网建筑有服务（供电）');
  assert.equal(c.service[I(44, 21)], 0, 'B 网建筑限电 → service 0');
  // 把两张网连起来（y=20 的路修通 x=21..39）→ 合并为 1 张网，B 也通电
  hroad(c, 21, 39, 20);
  refresh(c);
  assert.equal(c._utilNet.count, 1, '修路连通 → 合并为 1 张网');
  assert.ok(c.service[I(44, 21)] > 0.05, '联网后 B 网建筑恢复供电');
  // 再拆掉连接段 → 又断开、B 再次限电
  for (let x = 21; x <= 39; x++) c.setRoad(x, 20, 0);
  refresh(c);
  assert.equal(c._utilNet.count, 2, '拆路 → 再次断开');
  assert.equal(c.service[I(44, 21)], 0, '断开后 B 再次限电');
});

test('水网同理：水厂只供它所在的路网；把路修到水厂并连通 → 整网供水；拆路/改高架 → 断水', () => {
  const c = flat();
  hroad(c, 10, 20, 20);
  c.buildFacility(FAC_BY_KEY.WATER.id, 10, 16); hroad(c, 10, 11, 18); hroad(c, 10, 11, 19);
  putBld(c, 16, 21, Z_R, 2, 20);
  refresh(c);
  assert.ok(c.cov.water[I(16, 20)] > 0 || c.cov.water[I(16, 21)] > 0, '临街建筑被水网覆盖');
  assert.ok(c.cov.water[I(16, 21)] > 0, '临街格有水覆盖');
  // 把水厂旁的两段路都改成高架 → 水厂不接路 → 供水消失
  c.setRoad(10, 18, R_LOCAL, { elev: 1 }); c.setRoad(11, 18, R_LOCAL, { elev: 1 });
  c.setRoad(10, 19, R_LOCAL, { elev: 1 }); c.setRoad(11, 19, R_LOCAL, { elev: 1 });
  refresh(c);
  assert.equal(c.cov.water[I(16, 21)], 0, '水厂改高架断水');
});

test('预设小镇：电网/水网覆盖全部建筑，无孤立建成区缺电缺水', () => {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.money = 3e6;
  for (let d = 0; d < 100; d++) c.tickDay(1);
  let bld = 0, noP = 0, noW = 0;
  for (let a = 0; a < ZN; a++) {
    if (c.bldLvl[a] === 0) continue;
    bld++;
    const mx = (a % ZGRID) >> 1, my = ((a / ZGRID) | 0) >> 1;
    const mi = my * GRID + mx;
    if (!(c.cov.power[mi] > 0)) noP++;
    if (!(c.cov.water[mi] > 0)) noW++;
  }
  assert.ok(bld > 30, '小镇应有建筑: ' + bld);
  assert.equal(noP, 0, '每栋建筑都应有电（电网沿道路覆盖）');
  assert.equal(noW, 0, '每栋建筑都应有水');
  assert.ok(c.util.power.eff > 0.99 && c.util.water.eff > 0.99, '供电/供水充足');
  assert.ok(c.util.power.sup >= 6000 && c.util.water.sup >= 9000, '容量正常');
});

test('设施未接路 → 不计入网络容量；设施接路但所在路网与城市不通 → 只覆盖自己那片', () => {
  const c = flat();
  hroad(c, 10, 20, 20);
  putBld(c, 14, 21, Z_R, 2, 20);
  // 把电厂放在远处且不接路（仍在初始 48×48 已购范围内）
  assert.equal(c.buildFacility(FAC_BY_KEY.POWER.id, 30, 30).ok, true);
  refresh(c);
  assert.equal(c.util.power.sup, 0, '未接路电厂不计容量');
  assert.equal(c.cov.power[I(14, 21)], 0, '城市没有电');
  // 在电厂旁铺一条孤立的路（x=30..32, y=33 紧贴电厂南侧；没连到城市）→ 电厂接路，但城市路网仍没电
  hroad(c, 30, 32, 33);
  refresh(c);
  assert.ok(c.util.power.sup >= 6000, '接路后设施计入容量');
  assert.equal(c.cov.power[I(14, 21)], 0, '孤立的电厂路网不覆盖城市');
  // 把孤路修通到城市：横路 y=20 延长到 x=30 + 竖线 x=30 (y=21..33，注意避开电厂占地 y=30..32)
  hroad(c, 21, 29, 20);
  c.setRoad(30, 20, R_LOCAL); c.setRoad(30, 33, R_LOCAL);
  // 横路延长到 x=33（电厂北侧 y=20），竖线走 x=33（电厂东侧）从 y=20 到 y=33，再接回孤路
  hroad(c, 30, 33, 20);
  for (let y = 20; y <= 33; y++) c.setRoad(33, y, R_LOCAL);
  hroad(c, 30, 33, 33);
  refresh(c);
  assert.equal(c._utilNet.count, 1, '两段路连通 → 1 张网');
  assert.ok(c.cov.power[I(14, 21)] > 0, '电厂路网并入城市后，城市通电');
});

test('zoneAccessRoad：临街分区格优先取相邻的「携带管网道路」', () => {
  const c = flat();
  hroad(c, 10, 20, 20);
  const a = putBld(c, 14, 21, Z_R, 2, 20);
  assert.equal(zoneAccessRoad(c, a), I(14, 20), '住宅在 y=21 北临 y=20 的路');
  // 把 y=20 的路改成高架 → 不算管网 → 返回 -1
  for (let x = 10; x <= 20; x++) c.setRoad(x, 20, 0);
  for (let x = 10; x <= 20; x++) c.setRoad(x, 20, R_LOCAL, { elev: 1 });
  assert.equal(zoneAccessRoad(c, a), -1, '高架旁不算管网');
});

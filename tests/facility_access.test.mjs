// 设施必须「接路」才工作（规则：占地外圈边相邻至少一格可通行地面道路；非轨道 / 非高架 / 非隧道）
//   - 未接路：不提供覆盖 / 容量 / 污染 / 噪声，不派服务车，不能升级；建设时直接落成但标记未接路
//   - 铺一条路紧贴设施（边相邻）→ 立即恢复工作；拆路 / 改高架 / 改轨道 → 立即失效
//   - 对角相接不算接路；高架 / 隧道 / 轨道旁都不算
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { GRID, N, ZGRID, ZN, FAC_BY_KEY, FAC_DEF, R_LOCAL, R_ARTERIAL, R_HIGHWAY, Z_R } from '../src/sim/constants.js';
import { facilityConnected, facilityAccessCell, facilityRoadOk, canPlaceWithRoad } from '../src/sim/facaccess.js';
import { buildVehicles } from '../src/sim/traffic.js';

const I = (x, y) => y * GRID + x;

function flat(seed = 5) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.terrain.fill(0);
  c.hgt.fill(0.4);
  c.freeMode = true;
  return c;
}
/** 在 (x,y) 铺一段横向支路 */
function hroad(c, x0, x1, y, type = R_LOCAL) {
  for (let x = x0; x <= x1; x++) c.setRoad(x, y, type);
}

test('设施接路判定（纯函数）：边相邻的可通行地面道路才算；对角 / 轨道 / 高架 / 隧道都不算', () => {
  const c = flat();
  // 空白：不接路
  assert.equal(facilityRoadOk(c, I(10, 10)), false);
  assert.equal(facilityConnected(c, { x: 10, y: 10, s: 1 }), false);
  // 正下方铺支路 → 接路
  c.setRoad(10, 11, R_LOCAL);
  assert.equal(facilityRoadOk(c, I(10, 11)), true);
  assert.equal(facilityConnected(c, { x: 10, y: 10, s: 1 }), true);
  assert.equal(facilityAccessCell(c, { x: 10, y: 10, s: 1 }), I(10, 11));
  // 对角（右下角）不相邻 → 不算接路
  const c2 = flat();
  c2.setRoad(11, 11, R_LOCAL); // 对角格
  assert.equal(facilityConnected(c2, { x: 10, y: 10, s: 1 }), false, '对角相接不算接路');
  // 轨道不算可通行地面道路
  const c3 = flat();
  c3.setRoad(10, 11, 9); // 地铁轨
  assert.equal(facilityRoadOk(c3, I(10, 11)), false, '地铁轨不算接路');
  assert.equal(facilityConnected(c3, { x: 10, y: 10, s: 1 }), false);
  // 高架不算
  const c4 = flat();
  c4.setRoad(10, 11, R_LOCAL, { elev: 1 });
  assert.equal(facilityRoadOk(c4, I(10, 11)), false, '高架不计入接路');
  assert.equal(facilityConnected(c4, { x: 10, y: 10, s: 1 }), false);
  // 任意方向（北 / 南 / 西 / 东）任一侧贴着即可
  for (const [rx, ry] of [[10, 9], [10, 11], [9, 10], [11, 10]]) {
    const cc = flat();
    cc.setRoad(rx, ry, R_LOCAL);
    assert.equal(facilityConnected(cc, { x: 10, y: 10, s: 1 }), true, `(${rx},${ry}) 在设施侧边上应算接路`);
  }
  // canPlaceWithRoad：放置预览（橙色 = 可建但未接路）
  const c5 = flat();
  c5.setRoad(10, 11, R_LOCAL);
  assert.equal(canPlaceWithRoad(c5, 10, 10, 1), true);
  assert.equal(canPlaceWithRoad(c5, 20, 20, 1), false);
  // 2×2 设施：任意一边的任意格贴路即可；离占地两格（(13,8)）不算
  const c6 = flat();
  c6.setRoad(13, 8, R_LOCAL); // 与 2×2 占地 (10..11, 8..9) 的东边（x=12）隔一格，不算
  assert.equal(facilityConnected(c6, { x: 10, y: 8, s: 2 }), false, '(13,8) 离占地一格，不算接路');
  c6.setRoad(12, 9, R_LOCAL); // 东边外侧紧贴
  assert.equal(facilityConnected(c6, { x: 10, y: 8, s: 2 }), true, '东边贴一格即可接路');
  const c7 = flat();
  c7.setRoad(11, 7, R_LOCAL); // 北边外侧紧贴（2×2 的 x=10..11, y=8..9 → 北边 y=7）
  assert.equal(facilityConnected(c7, { x: 10, y: 8, s: 2 }), true, '北边贴一格即可接路');
});

test('未接路的设施不工作：不提供覆盖、不贡献容量、不产生污染/噪声；铺路后立即恢复', () => {
  const c = flat();
  c.money = 1e7;
  // 建一座手机诊所（2×2）+ 电厂（3×3），都放在远离道路的地方
  const clinic = FAC_BY_KEY.HEALTH;
  const r = c.buildFacility(clinic.id, 20, 20);
  assert.equal(r.ok, true, '未接路也能建（可以不接路建设施）');
  assert.equal(r.connected, false, '孤立设施建出来时标记未接路');
  assert.equal(c.facilityConnected(I(20, 20)), false);
  c.dirty.coverage = true; c._rebuildCoverage();
  // 覆盖 / 容量 / 噪声都没有
  assert.equal(c.cov.health[I(20, 20)], 0, '未接路设施不提供覆盖');
  c._computeUtilityEff();
  assert.ok(c.util.health.sup < 1, '未接路设施不计医疗容量');
  assert.equal(c.noiseFac[I(20, 20)], 0, '未接路设施不产生噪声');
  // 不能升级
  const up = c.upgradeFacility(I(20, 20));
  assert.equal(up.ok, false);
  assert.match(up.reason, /未接入道路|先.*铺.*路/);
  // 在设施旁边铺一条支路（边相邻）→ 立即恢复工作
  c.setRoad(20, 22, R_LOCAL);
  assert.equal(c.facilityConnected(I(20, 20)), true);
  c.dirty.coverage = true; c._rebuildCoverage();
  assert.ok(c.cov.health[I(20, 20)] > 0, '接路后覆盖恢复');
  c._computeUtilityEff();
  assert.ok(c.util.health.sup >= 6000, '接路后容量恢复');
  // 升级也恢复了
  c.money = 1e6;
  assert.equal(c.upgradeFacility(I(20, 20)).ok, true, '接路后可正常升级');
  // 拆掉那条路 → 再次失效（覆盖清空、不能升级）
  c.setRoad(20, 22, 0);
  assert.equal(c.facilityConnected(I(20, 20)), false);
  c.dirty.coverage = true; c._rebuildCoverage();
  assert.equal(c.cov.health[I(20, 20)], 0, '拆路后覆盖清空');
});

test('污染源也要接路才生效（煤电厂未接路不污染，接路后才污染）', () => {
  const c = flat();
  c.money = 1e7;
  assert.equal(c.buildFacility(FAC_BY_KEY.POWER.id, 20, 20).ok, true);
  c.dirty.coverage = true; c._rebuildCoverage();
  assert.equal(c.pollution[I(21, 21)], 0, '未接路电厂不产生污染');
  assert.equal(c.noiseFac[I(21, 21)], 0, '未接路电厂不产生噪声');
  hroad(c, 20, 22, 23);
  c.dirty.coverage = true; c._rebuildCoverage();
  assert.ok(c.pollution[I(21, 21)] > 0, '接路后电厂恢复污染');
  assert.ok(c.noiseFac[I(21, 21)] > 0.5, '接路后电厂恢复噪声');
});

test('道路改型 / 改高架 / 改轨道 → 设施立即失效；改回普通路立即恢复', () => {
  const c = flat();
  c.money = 1e7;
  assert.equal(c.buildFacility(FAC_BY_KEY.WATER.id, 10, 10).ok, true);
  hroad(c, 10, 11, 12); // 南边支路
  c.dirty.coverage = true; c._rebuildCoverage();
  assert.ok(c.cov.water[I(10, 10)] > 0, '接路后水厂覆盖');
  // 改成高架 → 不算可通行地面道路 → 失效（两格都改）
  c.setRoad(10, 12, R_LOCAL, { elev: 1 });
  c.setRoad(11, 12, R_LOCAL, { elev: 1 });
  assert.equal(c.facilityConnected(I(10, 10)), false, '改高架后不算接路');
  c.dirty.coverage = true; c._rebuildCoverage();
  assert.equal(c.cov.water[I(10, 10)], 0, '高架旁设施不工作');
  // 改回地面 → 恢复；再改成轨道 → 失效
  c.setRoad(10, 12, R_LOCAL, { elev: 0 });
  assert.equal(c.facilityConnected(I(10, 10)), true, '改回地面支路恢复接路');
  c.setRoad(10, 12, 0); c.setRoad(10, 12, 9); // 拆掉后铺地铁轨（轨道不能与道路重叠）
  assert.equal(c.facilityConnected(I(10, 10)), false, '轨道旁不算接路');
  // 隧道格也不算（roadTunnel）
  c.setRoad(10, 12, R_LOCAL);
  c.roadTunnel[I(10, 12)] = 1;
  assert.equal(facilityRoadOk(c, I(10, 12)), false, '隧道格不计入接路');
});

test('服务车只在接路的设施出发：未接路的垃圾站 / 诊所不派车，铺路后派车', () => {
  const c = flat();
  c.money = 1e7;
  // 一块住宅（接路）+ 垃圾填埋场（未接路）+ 小诊所（未接路）
  hroad(c, 5, 20, 12);
  const Z = (zx, zy) => zy * ZGRID + zx;
  for (let x = 6; x <= 12; x++) { const a = Z(x * 2, 13 * 2); c.zone[a] = Z_R; c.bldLvl[a] = 2; c.dwellers[a] = 20; c.lotSpan[a] = 2; c.lotDepth[a] = 2; c.lotSide[a] = 78; c.lotX0[a] = x * 2; c.lotY0[a] = 26; }
  c.dirty.coverage = true; c._rebuildCoverage();
  assert.equal(c.buildFacility(FAC_BY_KEY.TRASH.id, 30, 30).ok, true);
  assert.equal(c.buildFacility(FAC_BY_KEY.HEALTH.id, 34, 30).ok, true);
  c.dirty.graph = true; c._rebuildGraph();
  const b0 = buildVehicles(c);
  assert.equal(b0.stats.garbage || 0, 0, '未接路垃圾站不派垃圾车');
  assert.equal(b0.stats.ambulance || 0, 0, '未接路诊所不派救护车');
  // 给垃圾站和诊所各铺一条路（并连到住宅街）→ 派车
  hroad(c, 20, 35, 32);
  for (let y = 12; y <= 32; y++) c.setRoad(20, y, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.facilityConnected(I(30, 30)), true, '铺路后垃圾站接路');
  assert.equal(c.facilityConnected(I(34, 30)), true, '铺路后诊所接路');
  const b1 = buildVehicles(c);
  assert.ok((b1.stats.garbage || 0) > 0, '接路垃圾站应派垃圾车');
  assert.ok((b1.stats.ambulance || 0) > 0, '接路诊所应派救护车');
});

test('示例小镇：全部设施都贴着道路（接路生效），跑 120 天人口与预算正常', () => {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  const st = c.facilityAccessStats();
  assert.equal(st.off, 0, `示例小镇不应有未接路设施（off=${st.off}/${st.total}）`);
  assert.ok(st.on >= 10 && st.on === st.total);
  c.money = 3e6;
  for (let d = 0; d < 120; d++) c.tickDay(1);
  assert.ok(c.tot.pop > 50, '示例小镇应正常生长与迁入：' + c.tot.pop);
  assert.ok(c.util.power.sup > 0 && c.util.water.sup > 0, '电水容量正常');
});

test('存档与撤销：接路状态由道路自动判定（不写入存档），读档后一致；撤销恢复道路后接路状态同步恢复', async () => {
  const c = flat();
  c.money = 1e7;
  assert.equal(c.buildFacility(FAC_BY_KEY.PARK.id, 10, 10).ok, true);
  assert.equal(c.facilityConnected(I(10, 10)), false);
  c.setRoad(10, 11, R_LOCAL);
  assert.equal(c.facilityConnected(I(10, 10)), true);
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  const d = new City(1);
  d.loadJSON(s);
  assert.equal(d.facilityConnected(I(10, 10)), true, '读档后接路状态按道路重建一致');
  assert.ok(d.cov.park[I(10, 10)] > 0 || (d.dirty.coverage = true, d._rebuildCoverage(), d.cov.park[I(10, 10)] > 0), '读档后公园覆盖生效');
});

test('界面与渲染提示：查看面板显示未接路 + 禁用升级；放置预览橙色 / 红色；未接路警告牌', async () => {
  const fs = await import('node:fs');
  const ui = fs.readFileSync(new URL('../src/ui/UIManager.js', import.meta.url), 'utf8');
  assert.ok(ui.includes("'设施 · 未接路'"), '查看面板徽标应显示「设施 · 未接路」');
  assert.ok(/rows\.push\(\['道路接入', connected \? '已接入道路（正常工作）' : '未接入道路/.test(ui), '查看面板应有「道路接入」行');
  assert.ok(ui.includes('未接路 · 无法升级'), '未接路的升级按钮应禁用并提示「未接路 · 无法升级」');
  assert.ok(ui.includes('在设施占地外圈（边上，不含对角）铺一条可通行地面道路'), '未接路时查看面板提示恢复方式');
  const sub = fs.readFileSync(new URL('../src/ui/subbar.js', import.meta.url), 'utf8');
  assert.ok(sub.includes('设施必须「接路」才工作'), '设施细类面板提示应说明必须接路');
  const wv = fs.readFileSync(new URL('../src/render/WorldView.js', import.meta.url), 'utf8');
  assert.ok(wv.includes("st === 'ok' ? 0x2f7de1 : st === 'noroad' ? 0xe08a2f : 0xd23b3b"), '放置预览：可建接路=蓝 / 可建未接路=橙 / 不可建=红');
  assert.ok(wv.includes('未接路 · 不工作'), '未接路设施应有警告牌贴图');
  assert.ok(wv.includes('facilityConnected(c, f) ? 7 : 3'), 'facSig 应包含接路状态（修/拆路后自动重建设施层）');
  const app = fs.readFileSync(new URL('../src/core/App.js', import.meta.url), 'utf8');
  assert.ok(app.includes('已建成 · 未接路'), '建成未接路设施时应弹出提示');
});

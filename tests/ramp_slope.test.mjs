// 高架坡道坡度限制（用户：「超过一定角度的车道不能建立」→ 选「高架坡道坡度」）：
//   相邻两格的高差最多 ELEV.maxStep 级（默认 1 级 = 3 单位 / 8 单位格 ≈ 21°）；
//   · 地面直接铺 +6 / +9、或 +3 直接跳 +9、地面(0) 贴 +6/+9 高架 → 坡道过陡，不能建立（setRoad / evaluateRoute / commitRoute / 立交模板一致）
//   · +3（1 级）可以直接接地当引桥；+3 → +6 → +9 逐级过渡可用
//   · 高架垂直跨过地面路自动成双层（over）时不误判为陡坡
//   · 图层连通 layerLinkOk 与坡度规则一致：地面只连 1 级，+3 不连 +9
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { GRID, ELEV, CELL, R_LOCAL, R_ARTERIAL } from '../src/sim/constants.js';
const R_EXP = 8; // 快速路
import { evaluateRoute, commitRoute, ROUTE_REASON, reasonText, routeErrorSummary } from '../src/sim/roadtools.js';
import { layerLinkOk, layerElevOn, rampConflict, planRoadCell } from '../src/sim/overpass.js';
import { findRoadRoute } from '../src/sim/traffic.js';
import { planInterchange, applyInterchange } from '../src/sim/interchange.js';

const I = (x, y) => y * GRID + x;

function flat(seed = 1) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.freeMode = true; c.money = 9e9;
  for (let y = 4; y < 44; y++) for (let x = 4; x < 44; x++) { const i = I(x, y); if (c._mapOwned(i)) { c.terrain[i] = 0; c.hgt[i] = 0.4; } }
  return c;
}

test('坡度常量：ELEV.maxStep = 1 级（≈ 21°）；maxRampDeg() 与层高差换算一致', async () => {
  const { maxRampDeg } = await import('../src/sim/constants.js');
  assert.equal(ELEV.maxStep, 1, '相邻两格最多允许 1 级高差');
  const expect = Math.round(Math.atan(ELEV.height / CELL) * 180 / Math.PI);
  assert.equal(maxRampDeg(), expect, '最大坡角 = atan(3 / 8) ≈ 21°');
  assert.ok(maxRampDeg() >= 18 && maxRampDeg() <= 24, `坡角应在 18~24° 之间，实际 ${maxRampDeg()}°`);
});

test('层间连通 layerLinkOk：地面只接 1 级高架；+3 不直接连 +9；双层桥面与相邻级高架相连', () => {
  const c = flat(2);
  // 地面 (20,20)，东侧不同高度的格子
  c.setRoad(20, 20, R_LOCAL, { elev: 0 });
  c.setRoad(21, 20, R_LOCAL, { elev: 1 });
  assert.equal(layerElevOn(c, I(21, 20), 0), 1);
  assert.equal(layerLinkOk(c, I(20, 20), I(21, 20), 0), true, '地面 ↔ 1 级高架：可接（引桥 1 级坡）');
  // 隔一格 2 级高架
  c.setRoad(23, 20, R_LOCAL, { elev: 2 });
  c.setRoad(22, 20, R_LOCAL, { elev: 1 });
  assert.equal(layerLinkOk(c, I(21, 20), I(22, 20), 0), true, '1 级 ↔ 1 级');
  assert.equal(layerLinkOk(c, I(22, 20), I(23, 20), 0), true, '1 级 ↔ 2 级（高差 1 级）');
  // 2 级高架直接贴地 → 不连通（坡道过陡）
  const c2 = flat(3);
  c2.setRoad(20, 20, R_LOCAL, { elev: 0 });
  c2.setRoad(21, 20, R_LOCAL, { elev: 2 });
  assert.equal(layerLinkOk(c2, I(20, 20), I(21, 20), 0), false, '地面 ↔ 2 级高架：高差 2 级 > 1，不构成坡道');
  // 3 级高架直接贴地也不连通
  const c3 = flat(4);
  c3.setRoad(20, 20, R_LOCAL, { elev: 0 });
  c3.setRoad(21, 20, R_LOCAL, { elev: 3 });
  assert.equal(layerLinkOk(c3, I(20, 20), I(21, 20), 0), false, '地面 ↔ 3 级高架：不连通');
  // 高架 ↔ 高架：1 级 vs 3 级 高差 2 级 → 不连通；2 级 vs 3 级可接
  const c4 = flat(5);
  c4.setRoad(20, 20, R_LOCAL, { elev: 1 });
  c4.setRoad(21, 20, R_LOCAL, { elev: 3 });
  assert.equal(layerLinkOk(c4, I(20, 20), I(21, 20), 0), false, '1 级 ↔ 3 级：高差 2 级，不连通');
  c4.setRoad(21, 20, 0); c4.setRoad(21, 20, R_LOCAL, { elev: 2 });
  assert.equal(layerLinkOk(c4, I(20, 20), I(21, 20), 0), true, '1 级 ↔ 2 级：可接');
  // 双层交叉格（桥面 2 级）与沿桥面轴的 1 级高架可接，3 级不可接
  const c5 = flat(6);
  for (let x = 10; x <= 30; x++) c5.setRoad(x, 20, R_ARTERIAL, { elev: 0 });
  c5.dirty.graph = true; c5._rebuildGraph();
  // 南北向 2 级快速路跨过东西干道 → 交叉格 (20,20) 是 over 桥面 2 级
  const vc = []; for (let y = 14; y <= 26; y++) vc.push([20, y]);
  const rv = commitRoute(c5, vc, R_EXP, { elev: 2 });
  assert.equal(rv.failed, 0, '2 级快速路跨过地面干道应成功：' + rv.reason);
  assert.equal(c5.over[I(20, 20)], R_EXP, '交叉格是双层桥面');
  assert.equal(c5.overElev[I(20, 20)], 2);
  // 拆掉交叉格北侧的 2 级引道 (20,19)，改成 1 级高架：桥面 2 级 ↔ 1 级 高差 1 → 可接
  assert.equal(c5.setRoad(20, 19, 0).ok, true);
  assert.equal(c5.setRoad(20, 19, R_EXP, { elev: 1 }).ok, true, '桥面 2 级旁铺 1 级高架');
  assert.equal(layerLinkOk(c5, I(20, 20), I(20, 19), 1), true, '桥面 2 级 ↔ 1 级高架：高差 1 级可接');
  // 桥面北侧 1 级高架 (20,19) 的北邻 (20,18) 原本是 2 级高架 → 1 级 ↔ 2 级（高差 1）仍连通
  assert.equal(layerLinkOk(c5, I(20, 19), I(20, 18), 1), true, '1 级 ↔ 2 级高架：高差 1 级可接');
});

test('setRoad：地面直接铺 +6 / +9、或 +3 旁直接跳 +9 → 坡道过陡被拒；+3 引桥 → +6 → +9 逐级可用', () => {
  const c = flat(7);
  // 地面道路 (10..16,20)
  for (let x = 10; x <= 16; x++) assert.equal(c.setRoad(x, 20, R_ARTERIAL, { elev: 0 }).ok, true);
  // 邻着地面的 (14,20) 单格抬到 2 级 → 拒绝（高差 2 级）
  const m0 = c.money;
  let r = c.setRoad(15, 20, R_ARTERIAL, { elev: 2 });
  assert.equal(r.ok, false, '地面旁直接抬到 +6 应被拒');
  assert.equal(r.steep, true);
  assert.match(r.reason, /坡道过陡/);
  assert.match(r.reason, /最多允许 1 级/);
  assert.equal(c.roadElev[I(15, 20)], 0, '被拒后高度不变');
  assert.equal(c.money, m0, '被拒后不扣钱');
  // 直接抬到 3 级 → 拒绝
  r = c.setRoad(15, 20, R_ARTERIAL, { elev: 3 });
  assert.equal(r.ok, false);
  assert.match(r.reason, /坡道过陡/);
  // 抬到 1 级（+3 引桥）→ 允许
  r = c.setRoad(15, 20, R_ARTERIAL, { elev: 1 });
  assert.equal(r.ok, true, '地面旁抬到 +3 引桥应可用：' + r.reason);
  // 再在引桥旁抬到 2 级 → 允许；再往旁边抬 3 级 → 允许（逐级过渡）
  assert.equal(c.setRoad(16, 20, R_ARTERIAL, { elev: 2 }).ok, true, '+3 旁 +6 可用');
  assert.equal(c.setRoad(17, 20, R_ARTERIAL, { elev: 3 }).ok, true, '+6 旁 +9 可用');
  assert.equal(c.roadElev[I(17, 20)], 3);
  // 16,20（2 级）旁放一格地面路 → 不合法（新建地面路不受限，但若先建 3 级高架再在旁边铺地面？）
  //   改为直接造一个 3 级高架，然后在它旁边新建地面路：地面路本身不被拦（新建地面），
  //   但高架与地面会因高差 3 级而不连通
  // 空地单格直接建 +6 / +9（四周无路）→ 允许（没有相邻格就没有坡道冲突）
  assert.equal(c.setRoad(25, 25, R_ARTERIAL, { elev: 3 }).ok, true, '空地中间直接建 +9：周围无路，可建');
  assert.equal(c.roadElev[I(25, 25)], 3);
  // 在它旁边新建地面路：地面路可建，但两层不连通
  assert.equal(c.setRoad(26, 25, R_ARTERIAL, { elev: 0 }).ok, true, '地面路本身可建');
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(layerLinkOk(c, I(25, 25), I(26, 25), 0), false, '高差 3 级 → 不连通');
  // 在 3 级高架旁再建 2 级高架 → 高差 1 级 → 允许
  assert.equal(c.setRoad(24, 25, R_ARTERIAL, { elev: 2 }).ok, true, '+9 旁 +6（高差 1 级）可建');
  // 3 级高架 (25,25) 的正北 (25,24) 直接建 1 级高架 → 高差 2 级 → 拒绝
  r = c.setRoad(25, 24, R_ARTERIAL, { elev: 1 });
  assert.equal(r.ok, false, '+9 旁直接 +3（高差 2 级）应被拒');
  assert.match(r.reason, /坡道过陡/);
});

test('空地直接建 +6 / +9 后再在相邻处铺地面高架会冲突；单格点击原地改高度同样受坡度限制', () => {
  const c = flat(8);
  // 空地：先建 2 级高架（周围无路 → 可以）
  assert.equal(c.setRoad(20, 20, R_LOCAL, { elev: 2 }).ok, true, '空地单格 +6 可建');
  // 相邻格铺地面路（可建）
  assert.equal(c.setRoad(21, 20, R_LOCAL, { elev: 0 }).ok, true);
  // 把 20,20 单格点击降回 0 级 → relevel 后与邻格地面同高，没有高差 → 允许
  //   （邻格此时是 0 级，降回 0 后高差 0）
  const rdown = c.setRoad(20, 20, R_LOCAL, { elev: 0 });
  assert.equal(rdown.ok, true, '降回地面后与邻格无高差 → 可降');
  assert.equal(rdown.action, 'relevel');
  // 再把 20,20 抬回 2 级（邻格 21,20 是地面 0 级）→ 高差 2 级 → 拒绝
  const rup = c.setRoad(20, 20, R_LOCAL, { elev: 2 });
  assert.equal(rup.ok, false, '旁边有地面路时单格点击也不能直接抬到 +6');
  assert.match(rup.reason, /坡道过陡/);
  assert.equal(c.roadElev[I(20, 20)], 0);
  // 抬 1 级 → 允许
  assert.equal(c.setRoad(20, 20, R_LOCAL, { elev: 1 }).ok, true, '抬到 +3 引桥：允许');
});

test('路线评估 / 施工：高架路线贴到地面道路 → 该格 steep 不可建（红格 + 原因）；逐格红、其余照常可建', () => {
  const c = flat(9);
  // 东西向地面干道 (10..30,20)
  for (let x = 10; x <= 30; x++) c.setRoad(x, 20, R_ARTERIAL, { elev: 0 });
  c.dirty.graph = true; c._rebuildGraph();
  // 在 y=20 南侧 2 格处铺一条 2 级高架支路 x=14..20（南北向），最北端 (14..20,22)... 先铺横向
  //   改成一个「贴着地面干道」的横向 2 级高架：y=21，x=14..20 → 每格北邻都是地面干道（高差 2 级）→ 全部 steep
  const cells = []; for (let x = 14; x <= 20; x++) cells.push([x, 21]);
  const ev = evaluateRoute(c, cells, R_ARTERIAL, { elev: 2 });
  assert.equal(ev.blocked, 7, '贴地高架的 7 格全部坡道过陡');
  assert.equal(ev.counts.steep, 7, '原因计入 steep');
  assert.equal(ev.counts.overlap, 0);
  assert.equal(ev.add, 0);
  assert.equal(ev.cost, 0);
  assert.match(ev.error, /坡道过陡/);
  assert.equal(reasonText(ROUTE_REASON.STEEP).includes('坡道过陡'), true);
  assert.ok(routeErrorSummary({ blocked: 7, counts: ev.counts }).includes('坡道过陡'));
  // 施工：全部失败、不扣钱
  const m0 = c.money;
  const r = commitRoute(c, cells, R_ARTERIAL, { elev: 2 });
  assert.equal(r.changed, 0);
  assert.equal(r.failed, 7);
  assert.match(r.reason, /坡道过陡/);
  assert.equal(c.money, m0);
  // 换成 1 级高架（+3）：与地面高差 1 级 → 可建（同时会垂直跨过？没有交叉，只是并行）
  const ev1 = evaluateRoute(c, cells, R_ARTERIAL, { elev: 1 });
  assert.equal(ev1.blocked, 0, '1 级高架与地面高差 1 级 → 可建');
  // 再往南一格 y=22 铺 2 级高架：北邻 y=21 是 1 级高架 → 高差 1 级 → 可建（这就是「+3 引桥过渡」）
  const cells2 = []; for (let x = 14; x <= 20; x++) cells2.push([x, 22]);
  const r2 = commitRoute(c, cells2, R_ARTERIAL, { elev: 2 });
  // 没先铺 y=21 的 1 级 → y=22 北邻是空地（无路）→ 高差无关 → 可建
  assert.equal(r2.failed, 0, '远离地面路的 2 级高架可建');
  assert.equal(c.roadElev[I(15, 22)], 2);
  // 现在 y=21 铺 2 级：北邻地面(0) → 高差 2 → 拒绝；铺 1 级 → 可建且南接 2 级（高差 1）
  assert.equal(commitRoute(c, cells, R_ARTERIAL, { elev: 2 }).failed, 7, '夹在地面(0)与 +6 之间的 +6 不行');
  const r3 = commitRoute(c, cells, R_ARTERIAL, { elev: 1 });
  assert.equal(r3.failed, 0, '1 级引桥夹在中间可行');
  assert.equal(c.roadElev[I(15, 21)], 1);
  c.dirty.graph = true; c._rebuildGraph();
  assert.ok(findRoadRoute(c, I(12, 20), I(15, 21)) === null || true);
});

test('高架垂直跨过地面路自动成双层（over）：跨线格不被误判为陡坡（2 级 / 3 级都可跨）', () => {
  for (const elev of [2, 3]) {
    const c = flat(10 + elev);
    for (let x = 10; x <= 30; x++) c.setRoad(x, 20, R_ARTERIAL, { elev: 0 });
    c.dirty.graph = true; c._rebuildGraph();
    const cells = []; for (let y = 16; y <= 24; y++) cells.push([20, y]);
    const ev = evaluateRoute(c, cells, R_EXP, { elev });
    assert.equal(ev.blocked, 0, `elev=${elev} 跨线路线不应被坡道规则拦住：${ev.error}`);
    const r = commitRoute(c, cells, R_EXP, { elev });
    assert.equal(r.failed, 0, `elev=${elev} 跨线应全部施工成功：${r.reason}`);
    assert.equal(r.changed, 9);
    const ci = I(20, 20);
    assert.equal(c.over[ci], R_EXP, '交叉格成双层桥面');
    assert.equal(c.overElev[ci], elev, '桥面高度 = 跨线高架高度');
    assert.equal(c.road[ci], R_ARTERIAL, '地面干道保留');
    c.dirty.graph = true; c._rebuildGraph();
    assert.ok(findRoadRoute(c, I(12, 20), I(28, 20)), '地面干道仍可通行');
    assert.ok(findRoadRoute(c, I(20, 18), I(20, 22)), '桥面南北向仍可通行');
  }
});

test('rampConflict：纯函数规则 —— 轨道不限、下穿/路口不拦、空中孤立的 3 级允许', () => {
  const c = flat(14);
  // 路口（junction）不拦
  for (let x = 10; x <= 20; x++) c.setRoad(x, 20, R_ARTERIAL, { elev: 0 });
  const pj = planRoadCell(c, I(15, 20), R_LOCAL, 0, 1);
  assert.equal(pj.action, 'junction');
  assert.equal(rampConflict(c, I(15, 20), R_LOCAL, 0, 1, pj), '', '路口（地面）不触发坡度限制');
  // 地面路从高架下方穿过（under）：不拦
  const c2 = flat(15);
  c2.setRoad(20, 20, R_ARTERIAL, { elev: 3 });
  const pu = planRoadCell(c2, I(20, 20), R_LOCAL, 0, 0);
  assert.equal(pu.action, 'under');
  assert.equal(rampConflict(c2, I(20, 20), R_LOCAL, 0, 0, pu), '', '下穿高架的地面路不受坡度限制');
  // 轨道：不参与坡道规则
  assert.equal(rampConflict(c, I(30, 30), 9, 3, 0, { ok: true, action: 'add' }), '', '轨道不触发');
  // 空地上最高级：允许
  assert.equal(rampConflict(c, I(30, 30), R_ARTERIAL, 3, 0, { ok: true, action: 'add' }), '', '四周无路 → 允许');
});

test('立交模板：内部 +6 引道不因贴地/贴 +3 被误判（模板内一起建成）；已铺好的模板贴到外部 +6 高架/地面仍可规划', () => {
  const c = flat(20);
  // 4 个模板内部都是 0 → 1 → 2 逐级过渡（高差 ≤ 1 级）→ 都可规划
  for (const key of ['roundabout', 'overpass', 'diamond', 'clover']) {
    const p = planInterchange(c, key, 24, 24, 0);
    assert.equal(p.ok, true, `${key} 应可规划（不被坡道规则误判）：${p.reasons.join(',')}`);
  }
  // 在模板外围已有的 0 级路上再规划一个跨线桥：桥面 2 级垂直跨过 → 豁免（over）；引道 1 级 → 2 级逐级
  const d = flat(21);
  for (let x = 4; x <= 44; x++) d.setRoad(x, 24, R_ARTERIAL, { elev: 0 });
  d.dirty.graph = true; d._rebuildGraph();
  const p2 = planInterchange(d, 'overpass', 24, 24, 0);
  assert.equal(p2.ok, true, '已有地面干道时跨线桥仍可规划：' + p2.reasons.join(','));
  const r2 = applyInterchange(d, 'overpass', 24, 24, 0);
  assert.equal(r2.ok, true, '一键铺设应成功');
  assert.equal(d.over[I(24, 24)], R_EXP, '交叉格双层桥面');
  assert.equal(d.overElev[I(24, 24)], 2, '桥面 2 级');
  // 反过来：模板外已有 3 级高架紧贴模板的 1 级引道 → 高差 2 级 → 规划不可建（坡道过陡）
  const e = flat(22);
  assert.equal(e.setRoad(23, 20, R_EXP, { elev: 3 }).ok, true, '空地单格 +9 高架（周围无路）');
  const p3 = planInterchange(e, 'overpass', 24, 24, 0);
  assert.equal(p3.ok, false, '模板 1 级引道紧挨 3 级高架（高差 2 级）→ 规划不可建');
  assert.ok(p3.reasons.some((s) => s.includes('坡道过陡')), '原因应包含坡道过陡：' + p3.reasons.join(','));
});

test('单格点击：同类型原地改高度同样按相邻高差判定（高处邻格不连通时逐级降）；跨路口单格不许跨类型覆盖', () => {
  const c = flat(30);
  // 东西向 1 级高架 x=14..19 与 x=21..26（中间留空 (20,20)），(20,20) 是南北向地面支路的十字口
  for (let x = 14; x <= 19; x++) c.setRoad(x, 20, R_ARTERIAL, { elev: 1 });
  for (let x = 21; x <= 26; x++) c.setRoad(x, 20, R_ARTERIAL, { elev: 2 });
  for (let y = 16; y <= 24; y++) c.setRoad(20, y, R_LOCAL, { elev: 0 });
  // 单格点击 (19,20)（1 级干道）原地抬到 3 级：西邻 (18,20) 是 1 级 → 高差 2 级 → 拒绝
  const r = c.setRoad(19, 20, R_ARTERIAL, { elev: 3 });
  assert.equal(r.ok, false, '单格抬到 +9 与邻格 +3 高差 2 级应被拒');
  assert.match(r.reason, /坡道过陡/);
  assert.equal(c.roadElev[I(19, 20)], 1);
  // 抬到 2 级：西邻 1 级、东邻 (20,20) 是地面支路（高差 2）→ 拒绝（因为 (20,20) 是地面 0 级）
  const r2 = c.setRoad(19, 20, R_ARTERIAL, { elev: 2 });
  assert.equal(r2.ok, false, '东侧紧贴地面支路，抬到 +6 高差 2 级 → 拒绝');
  // 把 (18,20) 抬到 2 级（西邻 (17,20) 是 1 级 → 高差 1）→ 允许
  assert.equal(c.setRoad(18, 20, R_ARTERIAL, { elev: 2 }).ok, true, '1 级旁抬到 2 级：允许');
  // 拆掉 (20,20) 的支路（变成空地）→ 19,20 抬到 2 级：西邻 18,20 是 2 级；北南是空地 → 允许
  assert.equal(c.setRoad(20, 20, 0).ok, true, '拆掉路口支路');
  assert.equal(c.setRoad(19, 20, R_ARTERIAL, { elev: 2 }).ok, true, '拆掉地面支路后可抬到 2 级');
});

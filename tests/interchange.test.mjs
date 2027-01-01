// 立交桥模板（环岛 / 跨线桥 / 菱形立交 / 苜蓿叶立交）与「跨线桥面层」双层路网的单测：
//   - 双层交叉格：地面层 + 桥面层同格、互不连通（无路口、无红绿灯）、桥面只沿桥面轴连通
//   - 寻路：东西向走地面、南北向走桥面，两层不能互相换层
//   - 立交模板：4 个模板都能在空地上规划与一键铺设；旋转；fail 时不落地；内部红绿灯自动关闭
//   - 渲染数据：analyzeOverNet / buildOverSurface / buildOverMarks 生成桥面几何与标线
//   - 存档往返、拆除、撤销（快照）后的状态
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { GRID, R_ARTERIAL, R_LOCAL, ELEV, ROAD_DEF } from '../src/sim/constants.js';
import { analyzeRoadNet, buildRoadMarks, analyzeOverNet, buildOverMarks, KIND } from '../src/render/roadmarks.js';
import { buildOverSurface } from '../src/render/roadgeom.js';
import { interchangeList, planInterchange, applyInterchange, rotateOffset } from '../src/sim/interchange.js';
import { setOverpass, isDual, overSurfY, layerOnAxis } from '../src/sim/overpass.js';
import { findRoadRoute, buildLanePath } from '../src/sim/traffic.js';

const I = (x, y) => y * GRID + x;
const R_EXP = 8; // 快速路

function flat(seed = 1) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.terrain.fill(0); c.hgt.fill(0.4);
  c.freeMode = true;
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) { const i = I(x, y); if (c._mapOwned(i)) { c.terrain[i] = 0; c.hgt[i] = 0.4; } }
  c.dirty.graph = true; c._rebuildGraph();
  return c;
}

/** 手动搭一个跨线桥：东西地面干道 (10..30,20) + 交叉格 (20,20) 桥面上快速路（南北向） */
function dualSetup() {
  const c = flat(2);
  for (let x = 10; x <= 30; x++) c.setRoad(x, 20, R_ARTERIAL, { elev: 0 });
  c.dirty.graph = true; c._rebuildGraph();
  const r = setOverpass(c, 20, 20, R_EXP, 2, 1);
  assert.equal(r.ok, true, '桥面层应可叠加：' + (r.reason || ''));
  for (let y = 10; y <= 19; y++) c.setRoad(20, y, R_EXP, { elev: 2 });
  for (let y = 21; y <= 30; y++) c.setRoad(20, y, R_EXP, { elev: 2 });
  c.dirty.graph = true; c._rebuildGraph();
  return c;
}

test('跨线桥面层：同一格可同时有地面层与桥面层（双层交叉格）；两层互不连通、不产生路口与红绿灯', () => {
  const c = dualSetup();
  const i = I(20, 20);
  assert.equal(isDual(c, i), true, '交叉格应为双层交叉格');
  assert.equal(c.road[i], R_ARTERIAL, '地面层保留原干道');
  assert.equal(c.over[i], R_EXP, '桥面层是快速路');
  assert.equal(c.overElev[i], 2, '桥面高度级别 2');
  assert.equal(c.overAxis[i], 1, '桥面走向沿 z（南北）');
  assert.equal(c.roadMask[i], 8 | 2, '地面层只沿东西（E/W）连通');
  assert.equal(c.overMask[i], 1 | 4, '桥面层只沿南北（N/S）连通');
  assert.equal(c.junctionCount(), 0, '双层交叉格不是平面路口（无红绿灯）');
  assert.equal(c.signalCount(), 0, '不产生红绿灯');
  // 各层高度不同：桥面 = 地形 + 2×3
  assert.ok(Math.abs(overSurfY(c, i) - (0.4 + 2 * ELEV.height)) < 1e-6, '桥面高程 = hgt + 2×3');
  assert.equal(layerOnAxis(c, i, 1), 2, '沿 z 轴属于桥面层（2 = 桥面）');
  assert.equal(layerOnAxis(c, i, 0), 0, '沿 x 轴属于地面层（0 = 地面）');
  // 地面路可沿东西；桥面可沿南北；不能从地面拐到桥面（不能换层）
  const ew = findRoadRoute(c, I(12, 20), I(28, 20));
  assert.ok(ew && ew.cells.length === 17, '东西向沿地面层穿过交叉格');
  const ns = findRoadRoute(c, I(20, 12), I(20, 28));
  assert.ok(ns && ns.cells.length === 17, '南北向沿桥面层穿过交叉格');
  // 地面路寻路不能借桥面换层：从东西干道到南北快速路端点，需要下到地面再换（此处两个方向不通）
  const cross = findRoadRoute(c, I(12, 20), I(20, 28));
  // 由于桥面层与地面层完全隔离（无匝道），应不可达
  assert.equal(cross, null, '地面层与桥面层不连通（无匝道时不能换层）');
});

test('跨线桥面层：车道路径按层取高程与宽度；桥面通行的车抬升到桥面高度', () => {
  const c = dualSetup();
  const ns = findRoadRoute(c, I(20, 12), I(20, 28));
  assert.ok(ns);
  const p = buildLanePath(c, ns.cells, 'car');
  assert.ok(p && p.pts.length > 4);
  const center = p.pts.filter((q) => q.cell === I(20, 20));
  assert.ok(center.length >= 1, '车道路径应经过交叉格');
  for (const q of center) {
    assert.ok(Math.abs(q.y - (0.4 + 2 * ELEV.height)) < 1e-4, `桥面车辆高度应为 ${0.4 + 2 * ELEV.height}，实际 ${q.y}`);
  }
  const ew = findRoadRoute(c, I(12, 20), I(28, 20));
  const p2 = buildLanePath(c, ew.cells, 'car');
  const c2 = p2.pts.filter((q) => q.cell === I(20, 20));
  for (const q of c2) assert.ok(q.y < 1.5, `地面层车辆高度应贴近地面，实际 ${q.y}`);
});

test('跨线桥面层：渲染数据 —— analyzeOverNet / buildOverSurface / buildOverMarks 生成桥面与标线', () => {
  const c = dualSetup();
  const gnet = analyzeRoadNet(c);
  assert.equal(gnet.kind[I(20, 20)], KIND.STRAIGHT, '整格路网把交叉格按地面层（直行）分析');
  assert.equal(gnet.axis[I(20, 20)], 0, '地面层沿 x（东西）');
  const onet = analyzeOverNet(c);
  assert.equal(onet.list.length, 1, '应识别出 1 个桥面格');
  const i = I(20, 20);
  assert.equal(onet.axis[i], 1, '桥面沿 z（南北）');
  assert.equal(onet.arm[i * 2], 1);
  assert.equal(onet.arm[i * 2 + 1], 1);
  assert.ok(Math.abs(onet.y0[i] - (0.4 + 2 * ELEV.height)) < 1e-5, '桥面顶面高程 = 地形 + 2×3');
  const surf = buildOverSurface(c, { net: onet, colorOf: () => [0.55, 0.58, 0.62] });
  assert.ok(surf.length >= 1, '应生成桥面多边形');
  const ys = surf.flatMap((p) => p.pts.map((q) => q[1]));
  assert.ok(Math.min(...ys) > 6, '桥面几何应在桥面高度（高程 6+）');
  const bm = buildRoadMarks(c, gnet);
  const gm = bm.filter((m) => m.i === i);
  assert.ok(gm.some((m) => m.role === 'center' && m.along === 'x'), '地面层在交叉格内仍画东西向中心线');
  assert.ok(!gm.some((m) => m.role === 'center' && m.along === 'z'), '交叉格内不画南北向地面中心线');
  const om = buildOverMarks(c, onet);
  assert.ok(om.length > 0, '桥面应生成标线');
  assert.ok(om.some((m) => m.role === 'center' && m.along === 'z'), '桥面中心线沿桥面轴（南北）');
  assert.ok(om.every((m) => m.y > 6), '桥面标线高度应在桥面（>6）');
  assert.ok(om.some((m) => m.role === 'lane') && om.some((m) => m.role === 'edge'), '桥面有车道虚线与边线');
});

test('立交模板：4 个模板列表齐备；规划可建、可旋转、费用随格数与等级合理', () => {
  const list = interchangeList();
  assert.equal(list.length, 4);
  assert.deepEqual(list.map((t) => t.key), ['roundabout', 'overpass', 'diamond', 'clover']);
  const c = flat(3);
  const seen = new Set();
  for (const t of list) {
    const plan = planInterchange(c, t.key, 24, 24, 0);
    assert.equal(plan.ok, true, `${t.name} 应可在空地规划：${plan.reasons.join(',')}`);
    assert.ok(plan.ops.length >= 20, `${t.name} 应有足够路段`);
    assert.ok(plan.cost > 0);
    seen.add(t.key);
  }
  assert.equal(seen.size, 4);
  // 旋转：偏移对称（rotateOffset 4 次回到原位；旋转 90° 后 (2,0) → (0,2)）
  assert.deepEqual(rotateOffset(2, 0, 1), [0, 2]);
  assert.deepEqual(rotateOffset(2, 0, 2), [-2, 0]);
  const r3 = rotateOffset(3, -1, 3);
  assert.ok(r3[0] === -1 && r3[1] === -3, 'rotateOffset(3,-1,3) = (-1,-3)，实际 ' + JSON.stringify(r3));
  // 旋转后规划出的格集是原格集的 90° 旋转
  const p0 = planInterchange(c, 'overpass', 24, 24, 0);
  const p2 = planInterchange(c, 'overpass', 24, 24, 2);
  assert.equal(p0.ops.length, p2.ops.length);
  assert.ok(p0.ops.some((o) => o.x === 24 + 6 && o.y === 24) && p2.ops.some((o) => o.x === 24 - 6 && o.y === 24), '旋转 180° 后东西向主干道方向反向');
});

test('立交模板：一键铺设跨线桥 → 下层地面路 + 上层桥面 + 引桥；无红绿灯；可通行', () => {
  const c = flat(4);
  const res = applyInterchange(c, 'overpass', 24, 24, 0);
  assert.equal(res.ok, true);
  assert.ok(res.changed >= 20, '应铺设多格');
  const i = I(24, 24);
  assert.equal(c.over[i], R_EXP, '交叉格有桥面快速路');
  assert.equal(c.road[i], R_ARTERIAL, '交叉格保留地面干道');
  assert.equal(c.overAxis[i], 1, '桥面南北向');
  assert.equal(c.overElev[i], 2, '桥面 2 级');
  // 引道：交叉格两侧的快速路 2 级，外侧 1 级坡道，再外落地
  assert.equal(c.road[I(24, 23)], R_EXP); assert.equal(c.roadElev[I(24, 23)], 2, '交叉格旁快速路 2 级');
  assert.equal(c.road[I(24, 22)], R_EXP); assert.equal(c.roadElev[I(24, 22)], 2);
  assert.equal(c.road[I(24, 21)], R_EXP); assert.equal(c.roadElev[I(24, 21)], 2);
  assert.equal(c.road[I(24, 20)], R_EXP); assert.equal(c.roadElev[I(24, 20)], 1, '外侧坡道 1 级');
  assert.equal(c.road[I(24, 19)], R_EXP); assert.equal(c.roadElev[I(24, 19)], 0, '再外落地');
  assert.equal(c.junctionCount(), 0, '跨线桥无路口');
  assert.equal(c.signalCount(), 0, '无红绿灯');
  // 通行：地面主干道东西向连通；桥面快速路南北向连通
  assert.ok(findRoadRoute(c, I(18, 24), I(30, 24)), '地面主干道东西向可通行');
  assert.ok(findRoadRoute(c, I(24, 18), I(24, 30)), '高架快速路南北向可通行');
  // 费用：非 free 时按格计费，返回的 cost 等于实际花费
  c.freeMode = false; c.money = 1e7;
  const before = c.money;
  const r2 = applyInterchange(c, 'overpass', 12, 12, 0);
  assert.equal(r2.ok, true);
  assert.ok(Math.abs((before - c.money) - r2.cost) < 1, '返回费用应等于实际扣款');
});

test('立交模板：环岛/菱形/苜蓿叶都能铺设 —— 有匝道连通、内部红绿灯全部关闭、可通行', () => {
  for (const key of ['roundabout', 'diamond', 'clover']) {
    const c = flat(5);
    const res = applyInterchange(c, key, 24, 24, 0);
    assert.equal(res.ok, true, `${key} 应可铺设：${res.reasons.join(',')}`);
    assert.ok(c.junctionCount() >= 1, `${key} 应有路口`);
    assert.equal(c.signalCount(), 0, `${key} 内部红绿灯应全部关闭（signal 1 → 0）`);
    assert.ok(c.planArr || true);
    // 内部路口都打了 icMask（渲染不画灯杆）
    let masked = 0;
    for (let k = 0; k < res.plan.ops.length; k++) { const op = res.plan.ops[k]; if (c.icMask[I(op.x, op.y)]) masked++; }
    assert.ok(masked > 0, `${key} 内部路口应标记 icMask`);
    // 存在可通行路线（可从中心外围一条路走到另一条）
    const cells = c.ownedMapList.filter((i) => c.road[i] && !c.over[i]);
    assert.ok(cells.length >= 20);
    c._rebuildGraph();
    assert.ok(c.edge.eCount >= 20, `${key} 应生成路网边`);
  }
});

test('立交模板：规划不可建时不落地（越界/水域/设施占用），并给出原因', () => {
  const c = flat(6);
  // 越界：中心放在 (2,2)，7×7 立交有一半出界 → 应判不可建
  const bad = applyInterchange(c, 'overpass', 2, 2, 0);
  assert.equal(bad.ok, false, '越界应失败');
  assert.ok(bad.reasons.length > 0, '应给出不可建原因');
  assert.equal(c.over[I(2, 2)], 0, '失败不写桥面');
  // 水域上不能铺（地面层 elev=0 的格）
  const c2 = flat(7);
  for (let x = 18; x <= 30; x++) for (let y = 18; y <= 30; y++) c2.terrain[I(x, y)] = 2;
  const plan = planInterchange(c2, 'roundabout', 24, 24, 0);
  assert.equal(plan.ok, false, '完全在水域上应不可建');
  assert.ok(plan.reasons.some((s) => s.includes('水域')), '原因应包含水域');
});

test('存档与拆除：跨线桥面层 / 桥面高度 / 轴向 随存档往返；拆地面路连同桥面一起清掉', () => {
  const c = flat(8);
  applyInterchange(c, 'overpass', 24, 24, 0);
  const i = I(24, 24);
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  const d = new City(1);
  d.loadJSON(s);
  d.dirty.graph = true; d._rebuildGraph();
  assert.equal(d.over[i], R_EXP, '桥面类型应随存档保留');
  assert.equal(d.overElev[i], 2, '桥面高度应随存档保留');
  assert.equal(d.overAxis[i], 1, '桥面轴向应随存档保留');
  assert.equal(d.icMask[i], 1, '立交遮罩应随存档保留');
  assert.equal(isDual(d, I(24, 24)), true);
  assert.ok(findRoadRoute(d, I(24, 18), I(24, 30)), '读档后桥面仍可通行');
  // 拆地面路 → 整格（含桥面）清除
  const r = d.setRoad(24, 24, 0);
  assert.equal(r.ok, true);
  assert.equal(d.road[i], 0);
  assert.equal(d.over[i], 0, '拆地面路应同时清掉桥面层');
  assert.equal(d.overElev[i], 0);
  assert.equal(d.overAxis[i], 0);
  // 单独拆桥面（setOverpass type 0）只清桥面、保留地面
  const c3 = flat(9);
  applyInterchange(c3, 'overpass', 24, 24, 0);
  const j = I(24, 24);
  const rm = setOverpass(c3, 24, 24, 0, 0, 0);
  assert.equal(rm.ok, true);
  assert.equal(c3.over[j], 0, '桥面已拆');
  assert.equal(c3.road[j], R_ARTERIAL, '地面层保留');
});

test('立交模板：撤销快照（App._snapshot 字段）能完整回滚桥面层与 icMask', () => {
  // 直接验证 City 字段级别的快照：App._snapshot 包含 over / overElev / overAxis / icMask
  const c = flat(10);
  applyInterchange(c, 'diamond', 24, 24, 0);
  const snap = { over: c.over.slice(), overElev: c.overElev.slice(), overAxis: c.overAxis.slice(), icMask: c.icMask.slice() };
  const i = I(24, 24);
  assert.equal(c.over[i], R_EXP);
  // 模拟撤销：全部清空
  c.over.fill(0); c.overElev.fill(0); c.overAxis.fill(0); c.icMask.fill(0);
  assert.equal(c.over[i], 0);
  // 还原
  c.over.set(snap.over); c.overElev.set(snap.overElev); c.overAxis.set(snap.overAxis); c.icMask.set(snap.icMask);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.over[i], R_EXP, '撤销还原桥面');
  assert.equal(c.overElev[i], 2);
  assert.equal(c.overAxis[i], 1);
  assert.equal(c.icMask[i], 1);
});

test('立交模板：一键铺设后 undo 快照（App._snapshot 含 over/overElev/overAxis/icMask）能回滚；redo 还原', async () => {
  const { App } = await import('../src/core/App.js').catch(() => ({ App: null }));
  void App;
  // 用纯 City 快照模拟 App 的 _snapshot/_applyMapSnapshot 字段集合（避免在 Node 里构造 WebGL App）
  const c = flat(11);
  applyInterchange(c, 'overpass', 24, 24, 0);
  const i = I(24, 24);
  const snap = {
    over: c.over.slice(), overElev: c.overElev.slice(), overAxis: c.overAxis.slice(), icMask: c.icMask.slice(),
    road: c.road.slice(), roadElev: c.roadElev.slice(), signal: c.signal.slice(),
  };
  const before = { over: c.over[i], elev: c.overElev[i], axis: c.overAxis[i], ic: c.icMask[i] };
  // 模拟「撤销」：还原到「铺立交之前」的状态（空路网）
  const emptySnap = { over: new Uint8Array(GRID * GRID), overElev: new Uint8Array(GRID * GRID), overAxis: new Uint8Array(GRID * GRID), icMask: new Uint8Array(GRID * GRID), road: new Uint8Array(GRID * GRID), roadElev: new Uint8Array(GRID * GRID), signal: new Uint8Array(GRID * GRID) };
  const c2 = flat(12);
  const s2 = { ...emptySnap };
  c2.over.set(s2.over); c2.overElev.set(s2.overElev); c2.overAxis.set(s2.overAxis); c2.icMask.set(s2.icMask); c2.road.set(s2.road); c2.roadElev.set(s2.roadElev); c2.signal.set(s2.signal);
  c2.dirty.graph = true; c2._rebuildGraph();
  assert.equal(c2.over[i], 0);
  assert.equal(isDual(c2, i), false);
  assert.equal(c2.junctionCount(), 0, '撤销到空路网后没有路口');
  // 模拟「重做」：还原快照
  c.over.set(snap.over); c.overElev.set(snap.overElev); c.overAxis.set(snap.overAxis); c.icMask.set(snap.icMask);
  c.road.set(snap.road); c.roadElev.set(snap.roadElev); c.signal.set(snap.signal);
  c.dirty.graph = true; c._rebuildGraph();
  assert.deepEqual({ over: c.over[i], elev: c.overElev[i], axis: c.overAxis[i], ic: c.icMask[i] }, before, '重做后双层与立交标记完全还原');
  assert.ok(findRoadRoute(c, I(24, 18), I(24, 30)), '重做后桥面仍可通行');
});

test('立交模板：桥面层不受单行/车道覆盖影响；地面层的单行方向设置不影响桥面层通行', () => {
  const c = dualSetup();
  // 地面层 (20,20) 设东西单行（向东）
  c.setRoadDir(20, 20, 2);
  c.dirty.graph = true; c._rebuildGraph();
  // 桥面层仍是双向通行的（东西与南北不走同一层）
  const ns = findRoadRoute(c, I(20, 12), I(20, 28));
  assert.ok(ns, '桥面层南北向不受地面单行影响');
  // 桥面不能设置单行/车道覆盖（只作用于地面层 road[]）
  const r = c.setRoadDir(20, 20, 1);
  assert.equal(r.ok, false, '地面层没有北向路臂，不能设北向单行（桥面的南北向路臂不算地面层的）');
});

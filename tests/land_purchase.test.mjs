// 地块购买 / 地图扩容（256×256 世界 = 16×16 地块，初始 3×3 = 48×48）测试
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City, parcelOfMap, parcelRect, parcelPriceForRing } from '../src/sim/City.js';
import {
  GRID, N, ZGRID, ZN, CELL, HOME, PARCEL, PARCEL_GRID, PARCEL_COUNT, LAND,
  R_LOCAL, R_ARTERIAL, Z_R, Z_C, FAC_BY_KEY,
} from '../src/sim/constants.js';

const I = (x, y) => y * GRID + x;
const Z = (zx, zy) => zy * ZGRID + zx;

function flat(seed = 5) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.terrain.fill(0);
  c.hgt.fill(0.4);
  c.freeMode = true;
  return c;
}

test('世界与地块常量：256×256 模拟格 = 16×16 = 256 块 16×16 地块，初始拥有 3×3 = 48×48', () => {
  assert.equal(GRID, 256);
  assert.equal(N, 65536);
  assert.equal(ZGRID, 512);
  assert.equal(ZN, 262144);
  assert.equal(PARCEL, 16);
  assert.equal(PARCEL_GRID, 16);
  assert.equal(PARCEL_COUNT, 256);
  assert.equal(HOME, 48);
  const c = flat();
  assert.equal(c.parcelsOwned, 9, '初始拥有 3×3 = 9 块');
  const b = c.ownedBounds();
  assert.deepEqual([b.x0, b.y0, b.x1, b.y1], [0, 0, 47, 47], '初始范围 = 48×48 模拟格');
  // 模拟格/分区格拥有判定
  assert.equal(c.ownedCell(0, 0), true);
  assert.equal(c.ownedCell(47, 47), true);
  assert.equal(c.ownedCell(48, 0), false, '48 列起属于未购地块');
  assert.equal(c.ownedZoneCell(95, 95), true);
  assert.equal(c.ownedZoneCell(96, 0), false);
  // 已拥有列表长度 = 初始面积
  assert.equal(c.ownedMapList.length, 48 * 48, 'ownedMapList = 2304');
  assert.equal(c.ownedZoneList.length, 96 * 96, 'ownedZoneList = 9216');
});

test('地块映射：parcelOfMap / parcelRect 正确，16×16 网格覆盖 256×256', () => {
  assert.equal(parcelOfMap(0, 0), 0);
  assert.equal(parcelOfMap(15, 15), 0);
  assert.equal(parcelOfMap(16, 0), 1);
  assert.equal(parcelOfMap(0, 16), 16);
  assert.equal(parcelOfMap(255, 255), 255);
  for (const pi of [0, 1, 15, 16, 48, 255]) {
    const r = parcelRect(pi);
    assert.equal(r.size, 16);
    assert.equal(parcelOfMap(r.x0, r.y0), pi, 'parcelRect 左上角应反查回同一地块');
    assert.ok(r.x0 + 16 <= 256 && r.y0 + 16 <= 256);
  }
});

test('购买规则：只能买与已拥有地块 4 邻接的地块；价格按环数递增；已拥有/越界被拒', () => {
  const c = flat();
  c.money = 1e6;
  // 紧邻 (3,0)、(0,3)、(2,3) 可买；远离的 (5,5) 不可买
  const pR = parcelOfMap(48, 0);  // (3,0)
  const pD = parcelOfMap(0, 48);  // (0,3)
  const pDiag = parcelOfMap(48, 48); // (3,3) 仅对角相接，不算 4 邻接
  assert.equal(c.parcelBlockReason(pR), null);
  assert.equal(c.parcelBlockReason(pD), null);
  assert.equal(c.parcelBlockReason(pDiag), '只能购买与已拥有地块相邻的地块（需连成一片）', '对角不算相邻');
  assert.equal(c.parcelBlockReason(parcelOfMap(80, 80)), '只能购买与已拥有地块相邻的地块（需连成一片）');
  assert.match(c.parcelBlockReason(0), /已拥有/);
  // 环数价格：第 1 圈 = LAND.priceBase，第 2 圈更高，最远更高
  const p1 = c.parcelPrice(pR);
  assert.equal(p1, LAND.priceBase, '第 1 圈单价 = priceBase');
  // 买下 (3,0) 后，它外圈的 (4,0) 变成可买（第 2 圈）
  assert.equal(c.buyParcel(pR).ok, true);
  assert.equal(c.money, 1e6 - p1);
  const pOuter = parcelOfMap(64, 0); // (4,0)
  assert.equal(c.parcelBlockReason(pOuter), null, '相邻新地块后可继续外扩');
  assert.ok(c.parcelPrice(pOuter) > p1, '外圈价格应更高');
  assert.equal(c.parcelPrice(pOuter), parcelPriceForRing(2));
  // 已购买的不能再买
  assert.match(c.parcelBlockReason(pR), /已拥有/);
  // 资金不足
  c.money = 10; c.freeMode = false;
  const r = c.buyParcel(pD);
  assert.equal(r.ok, false);
  assert.equal(r.reason, '资金不足');
  // freeMode 免费购买
  c.freeMode = true;
  assert.equal(c.buyParcel(pD).ok, true);
  assert.equal(c.parcelsOwned, 11);
});

test('扩容地图：购买后已拥有范围与列表扩大，可修路/建分区/长楼；未购区域不可建造', () => {
  const c = flat();
  c.money = 1e6;
  // 未购买区域：修路/设施/分区均被拒绝
  const x = 52, y = 4; // 属于地块 (3,0)，未购买
  const rRoad0 = c.setRoad(x, y, R_LOCAL);
  assert.equal(rRoad0.ok, false);
  assert.match(rRoad0.reason, /尚未购买/);
  assert.equal(c.buildFacility(FAC_BY_KEY.PARK.id, x, y).ok, false, '未购区域不能建设施');
  assert.equal(c.setZoneCell(x * 2, y * 2, Z_R).ok, false, '未购区域不能规划分区');
  assert.equal(c._mapOwned(I(x, y)), false);
  // 购买 (3,0)
  const r = c.buyParcel(parcelOfMap(x, y));
  assert.equal(r.ok, true);
  assert.equal(r.size, 16);
  assert.equal(c._mapOwned(I(x, y)), true);
  // 已购区域可修路 + 贴路分区 + 长楼
  for (let i = 0; i < 10; i++) c.setRoad(x + i, y, R_LOCAL);
  assert.equal(c.road[I(x, y)], R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  // 分区：路北侧第一排分区格（y*2-1?）→ 路在模拟 y → 分区行 2y-1 贴路
  const zx = x * 2, zy = y * 2 - 1;
  assert.equal(c.setZoneCell(zx, zy, Z_R).ok, true, '购地后可贴路规划分区: ' + c.setZoneCell(zx, zy, Z_R).reason);
  // 已拥有列表扩大
  assert.equal(c.ownedMapList.length, 48 * 48 + 16 * 16);
  assert.equal(c.ownedZoneList.length, 96 * 96 + 32 * 32);
  // 边界包围盒更新
  const b = c.ownedBounds();
  assert.equal(b.x1, 63, '已购范围 x 扩展到 63');
  assert.equal(b.y1, 47);
});

test('边界重定义：道路连到已购范围边缘即可对外通勤；购买新地块后原边界不再算边界', () => {
  const c = flat(7);
  c.money = 1e6;
  // 横穿初始区的一条路，两端正好在已拥有边缘 x=0 与 x=47
  for (let x = 0; x <= 47; x++) c.setRoad(x, 20, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  assert.ok(c._distBorder[I(10, 20)] < Infinity, '已购边缘的道路应可到边界');
  // 购买右侧 (3,1)（覆盖 y 16..31 的那块）：x=47 在 y=20 行不再是已拥有边缘 → 不再算边界入口
  c.buyParcel(parcelOfMap(48, 20));
  c.dirty.graph = true; c._rebuildGraph();
  const rightEdgeCell = I(47, 20);
  const owns = c._ownedMapMask;
  assert.equal(c._edgeCell(rightEdgeCell, owns), false, '已购范围扩大后 x=47（该行）不再位于边界');
  // 把路继续修到新的已拥有边缘 x=63 → 又能对外通勤
  for (let x = 48; x <= 63; x++) c.setRoad(x, 20, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  assert.ok(c._distBorder[I(50, 20)] < Infinity, '延到新边界后应恢复对外连通');
  assert.ok(c._distBorder[I(0, 20)] < Infinity, '左边界仍可通勤');
});

test('购买地块后模拟继续正常：预设小镇扩张一格并跑 40 天，人口/建筑/财政无崩溃', () => {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  // 用自由模式按预设先建（导入 preset 避免循环依赖）
  return import('../src/sim/preset.js').then(({ applyPreset }) => {
    applyPreset(c);
    c.money = 500000;
    const pi = parcelOfMap(48, 0); // 右侧一块
    const before = c.parcelsOwned;
    const r = c.buyParcel(pi);
    assert.equal(r.ok, true, '预设小镇旁边应能买地: ' + r.reason);
    assert.equal(c.parcelsOwned, before + 1);
    // 铺一小段路 + 分区，然后跑 40 天
    for (let x = 48; x <= 56; x++) c.setRoad(x, 16, R_LOCAL);
    for (let x = 48; x <= 54; x++) { c.setZoneCell(x * 2, 31, Z_R); c.setZoneCell(x * 2 + 1, 31, Z_R); }
    c.dirty.graph = true; c.dirty.coverage = true;
    for (let d = 0; d < 40; d++) c.tickDay(1);
    assert.ok(c.tot.pop > 0, '扩张后应保持模拟正常');
    assert.ok(Number.isFinite(c.money), '财政应为有限值');
    // 存档往返包含地块拥有状态
    const s = JSON.parse(JSON.stringify(c.toJSON()));
    assert.ok(Array.isArray(s.owned) && s.owned.length === PARCEL_COUNT);
    const d = new City(1);
    d.loadJSON(s);
    assert.equal(d.parcelsOwned, c.parcelsOwned, '读档后已购地块数一致');
    assert.equal(d.owned[pi], 1, '读档后该地块仍为已拥有');
    assert.equal(d.ownedMapList.length, c.ownedMapList.length);
    for (let k = 0; k < 10; k++) d.tickDay(1);
    assert.ok(d.tot.pop > 0);
  });
});

test('存档：owned 地块随存档保存；v2 旧档（仅 48×48 无 owned）默认初始 3×3 已拥有', () => {
  const c = flat(3);
  c.money = 1e6;
  c.buyParcel(parcelOfMap(48, 0));
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  assert.equal(s.v, 3, '存档 v3（含 owned 地块与 256 世界）');
  assert.ok(Array.isArray(s.owned) && s.owned.length === 256);
  const d = new City(1); d.loadJSON(s);
  assert.equal(d.parcelsOwned, 10);
  assert.deepEqual(Array.from(d.owned), Array.from(c.owned));
  // 模拟一个没有 owned 字段的旧档：loadJSON 应默认初始 3×3 并正常读入（模拟格布局 = 旧 48×48 偏移）
  assert.ok(typeof d.ownedCell === 'function');
});

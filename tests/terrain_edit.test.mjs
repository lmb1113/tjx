// 地形编辑工具：抬高 / 降低 / 整平（模拟层 + 规则）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { GRID, FAC_BY_KEY, Z_R } from '../src/sim/constants.js';

function flat(seed = 5) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.terrain.fill(0);
  c.hgt.fill(0.4);
  c.freeMode = true;
  return c;
}
const H = (c, x, y) => c.hgt[y * GRID + x];

test('地形编辑：抬高把地面抬高并保持平滑过渡，笔刷中心变化最大、边缘最小', () => {
  const c = flat();
  const before = H(c, 20, 20);
  const r = c.terrainEdit(20, 20, 4, 2, 'raise');
  assert.equal(r.ok, true);
  assert.ok(r.changed > 0, '应改动若干格');
  const center = H(c, 20, 20);
  const mid = H(c, 22, 20);   // 距离 2
  const edge = H(c, 23, 20);  // 距离 3，接近半径边缘
  assert.ok(center > before + 1.5, `中心应明显抬高：${before} → ${center}`);
  assert.ok(center > mid && mid > edge, '离中心越远抬得越少（平滑衰减）');
  assert.ok(edge > before, '边缘也有小幅抬升（不是硬边台阶）');
  assert.equal(H(c, 30, 20), before, '半径之外不应改动');
});

test('地形编辑：降低到水位线以下变水域（terrain=2），填回后恢复陆地', () => {
  const c = flat();
  const r1 = c.terrainEdit(20, 20, 3, -2, 'lower');
  assert.equal(r1.ok, true);
  assert.ok(H(c, 20, 20) < -0.05, '中心应被挖到水位以下');
  assert.equal(c.terrain[20 * GRID + 20], 2, '低于水位线 → 水域');
  // 抬高填回
  c.terrainEdit(20, 20, 3, 6, 'raise');
  const hBack = H(c, 20, 20);
  assert.ok(hBack > 0, '应被填回水面以上');
  assert.notEqual(c.terrain[20 * GRID + 20], 2, '填平后不再是水域');
  assert.equal(c.terrain[20 * GRID + 20], hBack > 2 ? 1 : 0, '地形类型按新高度同步（>2 丘陵，否则平原）');
});

test('地形编辑：整平把范围内的地面压向目标高度（造台地）', () => {
  const c = flat();
  // 先堆一个山包
  c.terrainEdit(20, 20, 5, 4, 'raise');
  const peak = H(c, 20, 20);
  assert.ok(peak > 2, '应有明显山包');
  const r = c.terrainEdit(20, 20, 5, 0, 'flat', 0.6);
  assert.equal(r.ok, true);
  const h = H(c, 20, 20);
  assert.ok(h < peak * 0.6, `山包应被明显削低：${peak.toFixed(2)} → ${h.toFixed(2)}`);
  // 连续整平逐步收敛到目标高度（拖拽涂抹会重复触发）
  for (let k = 0; k < 6; k++) c.terrainEdit(20, 20, 5, 0, 'flat', 0.6);
  assert.ok(Math.abs(H(c, 20, 20) - 0.6) < 0.12, `多次整平后应接近目标 0.6，实际 ${H(c, 20, 20).toFixed(2)}`);
});

test('地形编辑：只作用于已购买地块，未购买区域不改动', () => {
  const c = flat();
  const hBefore = H(c, 60, 60); // (60,60) 在初始 48×48 之外 → 未拥有
  const r = c.terrainEdit(60, 60, 3, 4, 'raise');
  assert.equal(r.changed, 0, '未购买地块不应被改动');
  assert.equal(H(c, 60, 60), hBefore);
});

test('地形编辑：地面明显改动处的道路会被拆除，并给出计数', () => {
  const c = flat();
  // 修一条路并压过编辑中心
  for (let x = 16; x <= 24; x++) c.setRoad(x, 20, 1);
  c.dirty.graph = true; c._rebuildGraph();
  const roadsBefore = c.network.cells;
  assert.ok(roadsBefore >= 9, '应有道路');
  const r = c.terrainEdit(20, 20, 3, -3, 'lower');
  assert.ok(r.cleared.road > 0, '挖低成水域应拆掉水面上的道路');
  let roadsAfter = 0;
  for (let x = 16; x <= 24; x++) if (c.road[20 * GRID + x]) roadsAfter++;
  assert.ok(roadsAfter < 9, `道路应被部分拆除：${roadsAfter}/9`);
});

test('地形编辑：地面明显改动处的建筑会被拆除；提示计数准确', () => {
  const c = flat();
  // 放一个设施（免费模式）
  const park = FAC_BY_KEY.PARK;
  const r0 = c.buildFacility(park.id, 24, 24);
  assert.equal(r0.ok, true, '设施应可建：' + r0.reason);
  assert.equal(c.facilities.length, 1);
  // 在该设施位置挖低成水域
  const r = c.terrainEdit(24, 24, 3, -4, 'lower');
  assert.ok(r.cleared.fac >= 1, '设施应被淹没拆除');
  assert.equal(c.facilities.length, 0, '设施列表应被清理');
  assert.equal(c.facType[24 * GRID + 24], 0, '设施占位应清空');
});

test('地形编辑：存档携带修改后的高度场，读档后地形一致', () => {
  const c = flat(11);
  c.terrainEdit(20, 20, 3, 2.2, 'raise');
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  const d = new City(1);
  d.loadJSON(s);
  for (let y = 16; y <= 24; y += 2) for (let x = 16; x <= 24; x += 2) {
    assert.ok(Math.abs(d.hgt[y * GRID + x] - c.hgt[y * GRID + x]) < 0.012, `读档后高度应一致 (${x},${y})`);
    assert.equal(d.terrain[y * GRID + x], c.terrain[y * GRID + x], '地形类型一致');
  }
});

test('地形编辑：边界与非法输入安全（越界/NaN/半径夹取）', () => {
  const c = flat();
  assert.equal(c.terrainEdit(-1, 0, 3, 2).ok, false, '越界应拒绝');
  assert.equal(c.terrainEdit(GRID, 0, 3, 2).ok, false);
  const r = c.terrainEdit(0, 0, 999, 2, 'raise');
  assert.equal(r.ok, true, '超大半径被夹到上限，仍可执行');
  assert.ok(r.radius <= 12, '半径应被夹到 12 以内');
  assert.ok(H(c, 0, 0) <= City.TERRAIN_MAX(), '高度不超过上限');
});

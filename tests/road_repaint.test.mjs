// 重复铺路 / 覆盖改型：同一条路不能被「重复铺」，也不能把同一段路叠画两条笔画
//   （用户报「道路居然可以重复覆盖 / 可以一直重复铺」：拖拽修重叠路段时新笔画把旧格也登记了一遍）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { GRID, R_ARTERIAL, R_HIGHWAY, R_LOCAL } from '../src/sim/constants.js';
import { commitRoute } from '../src/sim/roadtools.js';

const I = (x, y) => y * GRID + x;

function flat(seed = 1) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.freeMode = true;
  c.money = 9e9;
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
    const i = I(x, y);
    if (c._mapOwned(i)) { c.terrain[i] = 0; c.hgt[i] = 0.4; }
  }
  c._gradeNat = null; c._gradeDelta = null; c._gradeIdx = null;
  return c;
}

/** 复刻 App 的拖拽提交：commitRoute → 只给 changedCells 登记笔画 */
function dragRoad(c, x0, x1, y, type) {
  const cells = [];
  for (let x = x0; x <= x1; x++) cells.push([x, y]);
  const res = commitRoute(c, cells, type);
  if (res.changed > 0) {
    const pts = [{ x: x0, y }, { x: x1, y }];
    const got = (res.changedCells || []).filter(([x, yy]) => c.road[yy * GRID + x] === type);
    if (got.length) c.addStroke(type, pts, got);
  }
  return res;
}

const overlapCount = (c) => {
  const per = {};
  for (const st of c.roadStrokes) for (const [x, y] of st.cells) { const k = x + ',' + y; per[k] = (per[k] || 0) + 1; }
  return Object.values(per).filter((v) => v > 1).length;
};

test('同一条线重复铺同型路：不会重复压价、不会重复登记笔画（第二次起 0 变化）', () => {
  const c = flat(1);
  const r1 = dragRoad(c, 10, 20, 24, R_ARTERIAL);
  assert.equal(r1.changed, 11, '第一次铺 11 格');
  assert.equal(c.roadStrokes.length, 1);
  const moneyAfter1 = c.money;
  for (let rep = 0; rep < 3; rep++) {
    const r = dragRoad(c, 10, 20, 24, R_ARTERIAL);
    assert.equal(r.changed, 0, '同型同级再铺不应有任何改动');
    assert.equal(r.cost, 0, '同型同级再铺不应收费');
  }
  assert.equal(c.money, moneyAfter1, '重复铺不应扣钱');
  assert.equal(c.roadStrokes.length, 1, '笔画仍只有 1 条');
  assert.equal(overlapCount(c), 0, '不应出现被重复登记的格');
});

test('部分重叠：先铺 10..20，再铺 15..30 → 重叠的 15..20 不重复登记（新笔画只含 21..30）', () => {
  const c = flat(2);
  dragRoad(c, 10, 20, 24, R_ARTERIAL);
  const r2 = dragRoad(c, 15, 30, 24, R_ARTERIAL);
  assert.equal(r2.changed, 10, '只有 21..30 是新增的 10 格');
  assert.equal(c.roadStrokes.length, 2, '两段各一条笔画');
  const cells2 = c.roadStrokes[1].cells.map(([x]) => x).sort((a, b) => a - b);
  assert.equal(cells2[0], 21, '新笔画应从 21 起（重叠的 15..20 不重复登记）');
  assert.equal(cells2[cells2.length - 1], 30);
  assert.equal(overlapCount(c), 0, '没有任何格被两条笔画同时登记');
  // 全线段都还有路面标记
  for (let x = 10; x <= 30; x++) assert.equal(c.roadStroke[I(x, 24)], 1, `(${x},24) 应有笔画标记`);
});

test('覆盖改等级（干道 → 高速）：只把改动的格记到新笔画，旧笔画摘掉这些格（不叠加）', () => {
  const c = flat(3);
  dragRoad(c, 10, 20, 24, R_ARTERIAL);
  const r = dragRoad(c, 12, 16, 24, R_HIGHWAY);
  assert.equal(r.changed, 5, '12..16 共 5 格改型');
  assert.equal(r.added, 0);
  assert.equal(r.upgraded, 5);
  assert.equal(c.roadStrokes.length, 2, '干道段（含 10..11,17..20）+ 高速段（12..16）各一条');
  assert.equal(overlapCount(c), 0, '改型后不应出现重复登记');
  assert.deepEqual(c.roadStrokes[1].cells.map(([x]) => x).sort((a, b) => a - b), [12, 13, 14, 15, 16]);
  // 旧笔画里 12..16 已被摘掉
  const oldCells = c.roadStrokes[0].cells.map(([x]) => x);
  for (let x = 12; x <= 16; x++) assert.ok(!oldCells.includes(x), `旧笔画不应再含 ${x}`);
  assert.equal(oldCells.length, 6, '旧笔画剩 10,11,17,18,19,20 共 6 格');
  // 改回干道：又是新笔画（只含 12..16），旧的高速笔画被摘空移除 → 仍 2 条、不叠加
  const r2 = dragRoad(c, 12, 16, 24, R_ARTERIAL);
  assert.equal(r2.changed, 5);
  assert.equal(overlapCount(c), 0, '改回后仍不重复登记');
  assert.equal(c.roadStrokes.length, 2, '高速笔画已被摘空移除，剩干道旧段 + 新段 2 条');
  assert.deepEqual(c.roadStrokes[1].cells.map(([x]) => x).sort((a, b) => a - b), [12, 13, 14, 15, 16]);
});

test('轨道也遵守同一规则：重复铺轨道不重复登记、不重复收费', () => {
  const c = flat(4);
  const r1 = dragRoad(c, 10, 20, 24, 9); // 地铁轨
  assert.equal(r1.changed, 11);
  const m = c.money;
  const r2 = dragRoad(c, 10, 20, 24, 9);
  assert.equal(r2.changed, 0);
  assert.equal(r2.cost, 0);
  assert.equal(c.money, m);
  assert.equal(c.roadStrokes.length, 1);
  assert.equal(overlapCount(c), 0);
});

test('拆掉一段再重铺：只给拆掉的格登记新笔画，旧笔画不残留、不重叠', () => {
  const c = flat(5);
  dragRoad(c, 10, 30, 24, R_ARTERIAL);
  // 拆 18..22
  for (let x = 18; x <= 22; x++) c.setRoad(x, 24, 0);
  assert.equal(c.roadStrokes[0].cells.length, 16, '旧笔画剩 16 格');
  const r = dragRoad(c, 10, 30, 24, R_ARTERIAL);
  assert.equal(r.changed, 5, '只重铺 5 格');
  assert.equal(overlapCount(c), 0, '新旧笔画不重叠');
  const newCells = c.roadStrokes[1].cells.map(([x]) => x).sort((a, b) => a - b);
  assert.deepEqual(newCells, [18, 19, 20, 21, 22], '新笔画只含被拆的 5 格');
  assert.equal(c.roadStrokes.length, 2, '旧笔画 + 新笔画各一条');
});

test('commitRoute 返回 changedCells，且与 changed 数量一致', () => {
  const c = flat(6);
  const cells = [];
  for (let x = 10; x <= 20; x++) cells.push([x, 24]);
  const r = commitRoute(c, cells, R_LOCAL);
  assert.equal(r.changed, 11);
  assert.ok(Array.isArray(r.changedCells), '应返回 changedCells');
  assert.equal(r.changedCells.length, 11);
  // 再铺一次：changed 0，changedCells 空
  const r2 = commitRoute(c, cells, R_LOCAL);
  assert.equal(r2.changed, 0);
  assert.equal(r2.changedCells.length, 0);
});

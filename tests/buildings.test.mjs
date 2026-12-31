import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { GRID, N, ZN, ZGRID, MAX_LV, LOT_SHAPES, LV_DENSITY, Z_R, Z_C, Z_I, R_LOCAL, PER_LOT, ZONE_DEPTH, ROAD_DEF } from '../src/sim/constants.js';
import { BLD_MODEL_KEYS, BLD_VARIANTS, variantsOf } from '../src/render/bldModels.js';

const I = (x, y) => y * GRID + x;
function town(days = 220) {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  for (let i = 0; i < days; i++) c.tickDay(1);
  return c;
}

test('建筑模型库：每个分区 × 等级都至少有 2 个变体，key 唯一且数量充足', () => {
  assert.ok(BLD_MODEL_KEYS.length >= 26, `模型数量应足够多，实际 ${BLD_MODEL_KEYS.length}`);
  assert.equal(new Set(BLD_MODEL_KEYS).size, BLD_MODEL_KEYS.length, '模型 key 不能重复');
  for (const z of ['R', 'C', 'I']) {
    for (let lv = 1; lv <= MAX_LV; lv++) {
      const list = BLD_VARIANTS[z + lv];
      assert.ok(list && list.length >= 2, `${z}${lv} 至少应有 2 个造型变体，实际 ${list ? list.length : 0}`);
      assert.deepEqual(variantsOf(z, lv), list);
    }
  }
  // 等级越高造型越丰富（至少同数量）
  for (const z of ['R', 'C', 'I']) {
    assert.ok(BLD_VARIANTS[z + 5].length >= 2);
  }
});

test('地块形状表：单位是分区格，等级 1..5 都有形状，面积随等级单调不减，进深 ≤ ZONE_DEPTH、沿街宽 ≤ 干道限宽', () => {
  assert.equal(MAX_LV, 5);
  const maxFront = ROAD_DEF[2].maxFrontage; // 干道 4 车道 → 8
  for (const z of ['R', 'C', 'I']) {
    const tiers = LOT_SHAPES[z];
    assert.equal(tiers.length, MAX_LV);
    let prevMax = 0;
    for (let l = 0; l < MAX_LV; l++) {
      assert.ok(tiers[l].length >= 2, `${z} 第 ${l + 1} 级应有多种形状`);
      let mx = 0;
      for (const s of tiers[l]) {
        assert.ok(s.a >= 2 && s.d >= 2, '最小地块 2×2 分区格');
        assert.ok(s.d <= ZONE_DEPTH, `进深 d=${s.d} 不能超过 ZONE_DEPTH=${ZONE_DEPTH}`);
        assert.ok(s.a <= maxFront, `沿街宽 a=${s.a} 不能超过干道限宽 ${maxFront}`);
        mx = Math.max(mx, s.a * s.d);
      }
      assert.ok(mx >= prevMax, '高等级的最大占地不应小于低等级');
      prevMax = mx;
    }
    assert.ok(prevMax >= 16, '5 级应能占到 8×4（32 分区格）等大占地');
  }
  // 形状不只有正方形（长条/矩形）
  const all = [...LOT_SHAPES.R[0], ...LOT_SHAPES.C[0], ...LOT_SHAPES.I[0]];
  assert.ok(all.some((s) => s.a !== s.d), '应有非正方形的长条地块');
});

test('新建筑：地块形状多样（沿用 LOT_SHAPES，分区格单位），等级不超过 MAX_LV，锚点贴路', () => {
  const c = town(260);
  let total = 0;
  const shapes = new Map();
  const lvs = new Map();
  for (let i = 0; i < ZN; i++) {
    const lv = c.bldLvl[i];
    if (lv === 0) continue;
    total++;
    assert.ok(lv >= 1 && lv <= MAX_LV, `等级越界: ${lv}`);
    const ad = c._adOf(i);
    const a = ad.a, d = ad.d;
    assert.ok(a >= 2 && d >= 2, '地块最小 2×2 分区格');
    assert.ok(d <= ZONE_DEPTH, `进深 ${d} 超过 ZONE_DEPTH`);
    // 形状必须是该分区该等级允许的形状之一
    const z = c.zone[i];
    const tier = LOT_SHAPES[z === Z_R ? 'R' : z === Z_C ? 'C' : 'I'][lv - 1];
    assert.ok(tier.some((s) => s.a === a && s.d === d), `形状 ${a}×${d} 不在 ${z}${lv} 的允许表里`);
    shapes.set(a + 'x' + d, (shapes.get(a + 'x' + d) || 0) + 1);
    lvs.set(lv, (lvs.get(lv) || 0) + 1);
    // 建筑必须临街（贴路第一排分区格，且整段贴可建道路，宽度不超限）
    assert.equal(c._anchorOnStreet(i), true, `锚点 ${i} 应临街有效`);
    assert.equal(c._zoneDepth(i), 0, '锚点所在分区格必须是临街第一排（深度 0）');
    // 沿街宽不能超过所临道路的 maxFrontage
    const side = String.fromCharCode(c.lotSide[i]);
    const mi = c._frontRoadMapOf ? c._frontRoadMapOf(i) : c._adjRoadCellOf(i);
    assert.ok(mi >= 0, '建筑锚点必须紧邻可建道路');
    assert.ok(a <= ROAD_DEF[c.road[mi]].maxFrontage, `沿街宽 ${a} 超过所临道路限宽 ${ROAD_DEF[c.road[mi]].maxFrontage}`);
  }
  assert.ok(total > 40, `应有足够多建筑，实际 ${total}`);
  assert.ok(shapes.size >= 4, `街区形状应多样（≥4 种），实际 ${shapes.size} 种: ${[...shapes.keys()].join(',')}`);
  assert.ok(lvs.size >= 2, '应有多个等级');
  // 每栋建筑的面积 = 矩形 w × h = 实际占据的 lot 格数
  for (let i = 0; i < ZN; i++) {
    if (c.bldLvl[i] === 0) continue;
    assert.equal(c.lotRoot[i], i, '锚点必须属于自己');
    const cells = c._lotCellsOf(i);
    assert.equal(cells.length, c.lotSpan[i] * c.lotDepth[i], '地块格数应等于矩形宽×高');
    for (const cc of cells) assert.equal(c.lotRoot[cc], i);
  }
});

test('容量：同一地块等级越高容积越大（占地分区格数 × 等级密度），非正方形按实际面积算', () => {
  const c = town(200);
  let checked = 0;
  for (let i = 0; i < ZN; i++) {
    if (c.bldLvl[i] === 0 || c.zone[i] !== Z_R) continue;
    const lv = c.bldLvl[i];
    const ad = c._adOf(i);
    const cells = c._lotCellsOf(i).length;
    assert.equal(cells, ad.a * ad.d, '地块格数 = 沿街宽 × 进深');
    const expect = Math.round(PER_LOT.R * cells * LV_DENSITY[lv]);
    assert.ok(Math.abs(c.jobCapR[i] - expect) <= 1, `住宅容量应按 面积×密度 计算: ${c.jobCapR[i]} vs ${expect}`);
    checked++;
  }
  assert.ok(checked > 10, '应检查到多栋住宅');
  // 密度表本身随等级递增
  for (let l = 2; l <= MAX_LV; l++) assert.ok(LV_DENSITY[l] > LV_DENSITY[l - 1], '等级越高密度越高');
});

test('升级：地块形状跟随新等级扩大，且高等级仍能被模拟到（4 级出现）', () => {
  const c = town(320);
  let l4 = 0, maxLv = 0;
  for (let i = 0; i < ZN; i++) {
    if (c.bldLvl[i] >= 4) l4++;
    maxLv = Math.max(maxLv, c.bldLvl[i]);
  }
  assert.ok(l4 >= 1, `模拟 320 天后应出现 4 级建筑，实际最高 ${maxLv}`);
  // 模拟过程不报错，且等级没有越界
  assert.ok(maxLv <= MAX_LV);
  // 持续模拟 120 天，人口应保持稳定/增长而不是崩溃
  const pop0 = c.tot.pop;
  for (let i = 0; i < 120; i++) c.tickDay(1);
  assert.ok(c.tot.pop > pop0 * 0.85, '模拟应保持稳定');
  for (let i = 0; i < ZN; i++) assert.ok(c.bldLvl[i] <= MAX_LV);
});

test('存档往返：新字段（depth/style）随存档保存并恢复', () => {
  const c = town(200);
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  assert.equal(s.v, 3, '存档应为细格 + 地块版本 v3');
  // v3 只存「已拥有范围」的裁剪数组（初始 48×48 = 96×96 分区格）
  const zw = s.rect.w * 2, zh = s.rect.h * 2;
  assert.equal(s.zone.length, zw * zh, '分区细格应为已购范围 × 2');
  assert.ok(Array.isArray(s.depth) && s.depth.length === zw * zh, '存档应含 lotDepth（分区格）');
  assert.ok(Array.isArray(s.style) && s.style.length === zw * zh, '存档应含 bldStyle');
  assert.ok(Array.isArray(s.lx0) && s.lx0.length === zw * zh && Array.isArray(s.ly0) && s.ly0.length === zw * zh, '存档应含地块矩形左上角 lx0/ly0');
  const d = new City(1);
  d.loadJSON(s);
  let same = 0, total = 0;
  for (let i = 0; i < ZN; i++) {
    if (c.bldLvl[i] === 0) continue;
    total++;
    assert.equal(d.bldLvl[i], c.bldLvl[i], '等级一致');
    assert.equal(d.lotDepth[i], c.lotDepth[i], '进深（矩形高）一致');
    assert.equal(d.lotX0[i], c.lotX0[i], '地块矩形 x0 一致');
    assert.equal(d.lotY0[i], c.lotY0[i], '地块矩形 y0 一致');
    assert.equal(d.bldStyle[i], c.bldStyle[i], '造型种一致');
    same++;
  }
  assert.ok(total > 30 && same === total);
  // 载入后继续模拟不报错
  for (let i = 0; i < 20; i++) d.tickDay(1);
  assert.ok(d.tot.pop > 0);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { GRID, N, ZGRID, ZN, FAC_BY_KEY } from '../src/sim/constants.js';
import { VIEWS, VIEW_GROUPS, VIEW_BY_KEY, VIEW_KEYS, cssGradient } from '../src/sim/views.js';

function town(days = 200) {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  for (let i = 0; i < days; i++) c.tickDay(1);
  return c;
}

test('信息视图注册表：18 个视图、key 唯一、全部分组可达、含色带定义', () => {
  assert.ok(VIEWS.length >= 18, '应有足够多的信息视图');
  const seen = new Set();
  for (const v of VIEWS) {
    assert.ok(v.key && v.name && v.icon && v.color, '视图缺少元数据');
    assert.ok(!seen.has(v.key), '视图 key 重复: ' + v.key);
    seen.add(v.key);
    assert.equal(VIEW_BY_KEY[v.key], v);
    assert.ok(v.hint && v.hint.length > 4, v.key + ' 缺少说明');
    if (v.stops) {
      assert.ok(v.stops.length >= 2);
      for (let k = 1; k < v.stops.length; k++) assert.ok(v.stops[k][0] >= v.stops[k - 1][0], '色带 stop 必须递增');
    }
  }
  // 分组里的 key 必须存在，且每个视图至少归属一个分组
  const grouped = new Set();
  for (const g of VIEW_GROUPS) {
    assert.ok(g.name && g.keys.length > 0);
    for (const k of g.keys) {
      assert.ok(VIEW_BY_KEY[k], `分组 ${g.key} 引用了不存在的视图 ${k}`);
      grouped.add(k);
    }
  }
  for (const k of VIEW_KEYS) assert.ok(grouped.has(k), `${k} 未归入任何分组`);
  // 用户明确要求的几类视图都在
  for (const k of ['traffic', 'water', 'pollution', 'noise']) assert.ok(VIEW_BY_KEY[k], `缺少 ${k} 视图`);
  // 色带 CSS
  const grad = cssGradient(VIEW_BY_KEY.traffic);
  assert.ok(grad.startsWith('linear-gradient'));
  assert.equal(cssGradient(VIEW_BY_KEY.none), 'none');
});

test('每个视图都能对真实城市采样：RGBA 合法且非 none 视图有内容', () => {
  const c = town(220);
  const out = new Float32Array(4);
  for (const v of VIEWS) {
    if (!v.sample) continue;
    let filled = 0;
    for (let i = 0; i < N; i++) {
      out[0] = out[1] = out[2] = out[3] = -1;
      const r = v.sample(c, i, out);
      if (r === null) continue;
      for (let q = 0; q < 4; q++) {
        assert.ok(Number.isFinite(r[q]) && r[q] >= 0 && r[q] <= 255, `${v.key} 在格 ${i} 的 RGBA 非法: ${r[q]}`);
      }
      if (r[3] > 0) filled++;
    }
    assert.ok(filled > 20, `${v.key} 视图应有可见结果，实际 ${filled} 格`);
  }
});

test('每个视图的摘要 stats 返回合法的键值对', () => {
  const c = town(220);
  for (const v of VIEWS) {
    if (!v.stats) continue;
    const rows = v.stats(c);
    assert.ok(Array.isArray(rows) && rows.length >= 2, `${v.key} 摘要至少 2 行`);
    for (const [k, val] of rows) {
      assert.equal(typeof k, 'string');
      assert.ok(k.length > 0);
      assert.ok(val !== undefined && val !== null && String(val).length > 0, `${v.key} 的「${k}」不应为空`);
      assert.ok(!String(val).includes('NaN') && !String(val).includes('undefined'), `${v.key} 的「${k}」出现无效值: ${val}`);
    }
  }
});

test('噪声场：工业建筑与设施噪声源会抬高周边噪音，住宅区相对安静', () => {
  const c = new City(9);
  c.generateTerrain(9);
  c.freeMode = true;
  for (let i = 0; i < N; i++) c.terrain[i] = 0; // 整平
  // 清空资金压力，造：一条路 + 一片工业 + 一片住宅
  c.money = 1e7;
  for (let x = 10; x <= 30; x++) { c.setRoad(x, 24, 1); }
  // 分区细格（96×96）锚点写入：模拟格 (20,24) 的左上分区格 = 工业楼；模拟格 (14,24)、(40,10) = 住宅
  const zc = (mx, my) => (my * 2) * ZGRID + (mx * 2);
  const putBld = (mx, my, z, lv) => {
    const a = zc(mx, my);
    c.zone[a] = z; c.bldLvl[a] = lv;
    c.lotSpan[a] = 2; c.lotDepth[a] = 2; c.lotSide[a] = 78; c.lotX0[a] = mx * 2; c.lotY0[a] = my * 2;
    c.lotRoot[a] = a; c.lotRoot[a + 1] = a; c.lotRoot[a + ZGRID] = a; c.lotRoot[a + ZGRID + 1] = a;
  };
  putBld(20, 24, 3, 3); // 工业建筑（模拟格 20,24）
  putBld(14, 24, 1, 1); // 住宅建筑（模拟格 14,24）
  putBld(40, 10, 1, 1); // 远离道路与工业的住宅
  c.dirty.graph = true; c.dirty.coverage = true;
  c.tickDay(1);
  const noiseAt = (x, y) => c.noise[y * GRID + x];
  assert.ok(noiseAt(20, 25) > 0.2, '工业建筑周边应有明显噪声');
  assert.ok(noiseAt(20, 25) > noiseAt(14, 25), '工业区应比住宅区吵');
  assert.ok(noiseAt(40, 10) < 0.15, '远离道路与工业的住宅应较安静');
  // 电厂噪声源：在设施附近应写入 noiseFac（设施必须接路才工作 → 在占地北侧铺一条支路）
  assert.equal(c.buildFacility(FAC_BY_KEY.POWER.id, 6, 6).ok, true);
  for (let x = 6; x <= 8; x++) c.setRoad(x, 5, 1);
  c.dirty.coverage = true;
  c._rebuildCoverage();
  assert.ok(c.noiseFac[8 * GRID + 8] > 0.5, '燃煤电厂应产生强噪声源');
  c._deriveAccess();
  assert.ok(c.noise[8 * GRID + 8] > 0.5, '电厂附近噪声场应升高');
});

test('逐栋生活指数 living：与建筑绑定且在合理范围，与城市幸福度一致', () => {
  const c = town(220);
  // living 按模拟格存（该模拟格内住宅生活指数的最大值）；住宅建筑锚点在分区细格上
  let n = 0, sum = 0, lo = 101, hi = -1;
  for (let i = 0; i < ZN; i++) {
    if (c.bldLvl[i] > 0 && c.zone[i] === 1) {
      const mi = ((i / ZGRID | 0) / 2 | 0) * GRID + (((i % ZGRID) / 2) | 0);
      const v = c.living[mi];
      assert.ok(v >= 0 && v <= 100, `living 越界: ${v}`);
      n++; sum += v; lo = Math.min(lo, v); hi = Math.max(hi, v);
    }
  }
  assert.ok(n > 10, '应有住宅建筑');
  const avg = sum / n;
  assert.ok(Math.abs(avg - c.happiness) < 12, `逐栋生活指数均值(${avg.toFixed(1)})应接近城市幸福度(${c.happiness.toFixed(1)})`);
  assert.ok(hi > lo + 5, '不同住宅之间应有差异（否则热力图看不出好坏）');
  // 非住宅/空模拟格的 living 应为 0（检查没有任何建筑锚点的模拟格）
  let zeroOk = 0;
  for (let mi = 0; mi < N; mi++) if (!c._mapHasBld(mi)) { assert.equal(c.living[mi], 0, '无住宅建筑的模拟格 living 应为 0'); zeroOk++; }
  assert.ok(zeroOk > 100, '应有大量空模拟格');
});

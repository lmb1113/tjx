import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BLD_MODEL_KEYS, BLD_VARIANTS, bldModelTop, bldModelTags, bldModelZone, bldModelColors, bldModelParts,
} from '../src/render/bldModels.js';
import { getBldGeometry } from '../src/render/bldModels.js';
import { MAX_LV } from '../src/sim/constants.js';

const hex = (n) => n;

test('三种分区各有专属模型族：每区 ≥16 个模型、每级 ≥3 变体，总数 52', () => {
  assert.equal(BLD_MODEL_KEYS.length, 52);
  for (const z of ['R', 'C', 'I']) {
    const list = BLD_MODEL_KEYS.filter((k) => bldModelZone(k) === z);
    assert.ok(list.length >= 16, `${z} 区模型数应 ≥16，实际 ${list.length}`);
    for (let lv = 1; lv <= MAX_LV; lv++) {
      const v = BLD_VARIANTS[z + lv] || [];
      assert.ok(v.length >= 3, `${z}${lv} 至少 3 个变体，实际 ${v.length}`);
      for (const k of v) assert.equal(k[0], z.toLowerCase(), `${k} 应属 ${z} 区`);
    }
  }
});

test('模型几何边界：x/z 不超出地块、y 不落地下、楼高合理', () => {
  for (const k of BLD_MODEL_KEYS) {
    const g = getBldGeometry(k);
    assert.ok(g && g.attributes.position.count > 400, `${k} 应有像样体量（顶点数 ${g && g.attributes.position.count}）`);
    const p = g.attributes.position;
    let mx = 0, mz = 0, my = 0, mn = 1e9;
    for (let i = 0; i < p.count; i++) {
      mx = Math.max(mx, Math.abs(p.getX(i)));
      mz = Math.max(mz, Math.abs(p.getZ(i)));
      my = Math.max(my, p.getY(i));
      mn = Math.min(mn, p.getY(i));
    }
    assert.ok(mx <= 0.56, `${k} 横向越界 x=${mx.toFixed(2)}`);
    assert.ok(mz <= 0.56, `${k} 进深越界 z=${mz.toFixed(2)}`);
    assert.ok(mn >= -0.05, `${k} 有部件落到地面以下 ${mn.toFixed(2)}`);
    assert.ok(my > 5 && my < 78, `${k} 楼高应合理，实际 ${my.toFixed(1)}`);
    assert.ok(Math.abs(bldModelTop(k) - my) < 0.05, `${k} 缓存楼高应与几何一致（${bldModelTop(k)} vs ${my}）`);
  }
});

test('三区造型语言各不相同：住宅=坡顶/阳台/烟囱/水箱/绿篱；商业=玻璃/幕墙/招牌/雨棚；工业=锯齿顶/烟囱/储罐/集装箱', () => {
  const tagsOf = (z) => BLD_MODEL_KEYS.filter((k) => bldModelZone(k) === z).flatMap((k) => bldModelTags(k));
  const R = new Set(tagsOf('R')), C = new Set(tagsOf('C')), I = new Set(tagsOf('I'));
  // R 的特色构件
  for (const t of ['gable', 'balcony', 'chimney', 'hedge', 'porch', 'watertank', 'dormer', 'rowhouse']) assert.ok(R.has(t), `住宅应有 ${t}`);
  // C 的特色构件
  for (const t of ['glass', 'sign', 'curtain', 'awning', 'billboard', 'blade', 'arcade', 'skylight']) assert.ok(C.has(t), `商业应有 ${t}`);
  // I 的特色构件
  for (const t of ['sawtooth', 'stack', 'tank', 'silo', 'container', 'dock', 'pipe', 'furnace', 'balltank', 'cooling', 'gable']) assert.ok(I.has(t), `工业应有 ${t}`);
  // 互斥：住宅没有工业的烟囱式储罐/锯齿厂房；工业没有商业玻璃幕墙与招牌
  assert.equal(R.has('sawtooth'), false, '住宅不应有锯齿厂房');
  assert.equal(R.has('curtain'), false, '住宅不应有玻璃幕墙');
  assert.equal(I.has('curtain'), false, '工业不应有玻璃幕墙');
  assert.equal(I.has('sign'), false, '工业不应有商业招牌');
  // 每个模型至少 2 个特色标签
  for (const k of BLD_MODEL_KEYS) assert.ok(bldModelTags(k).length >= 2, `${k} 标签过少`);
});

test('三区调色板不交叉：住宅用暖色板、商业用冷玻璃+招牌色、工业用水泥灰+金属+警示色', () => {
  const WARM = new Set([0xf4eee2, 0xecdfcb, 0xe6d5bb, 0xd2a184, 0xe2dcd2, 0xd6c9b2, 0xc26b4b, 0x8a6858, 0x6c7b8a, 0x8f6f52, 0xe6ddca]);
  const COM = new Set([0x8fbcdc, 0x648fae, 0xf0b23f, 0xd6493a, 0x3f8368, 0xcf6549, 0x3e8090, 0xf0f4f8, 0xe1e8f0, 0xd6dee8, 0xe8edf3, 0x6f98b8, 0xc7b79a]);
  const IND = new Set([0xcfcfc7, 0xc2c5c3, 0xb7bbbf, 0xa3acb6, 0x959ea8, 0x7a828c, 0x4e5560, 0x9b9fa6, 0x6c727a, 0xb8bfc7, 0xaea696, 0xdfb03c, 0xc64e38, 0xa9d2e8, 0xdfe6ec]);
  for (const k of BLD_MODEL_KEYS) {
    const z = bldModelZone(k);
    const cols = bldModelColors(k);
    const hit = (set) => cols.filter((c) => set.has(c)).length;
    if (z === 'R') {
      assert.ok(hit(WARM) >= 3, `${k} 应使用住宅暖色板（命中 ${hit(WARM)}）`);
      assert.equal(hit(IND), 0, `${k} 不应混入工业色板`);
    } else if (z === 'C') {
      assert.ok(hit(COM) >= 2, `${k} 应使用商业冷色/招牌色板（命中 ${hit(COM)}）`);
      assert.equal(hit(IND), 0, `${k} 不应混入工业色板`);
    } else {
      assert.ok(hit(IND) >= 4, `${k} 应使用工业色板（命中 ${hit(IND)}）`);
      assert.equal(hit(COM), 0, `${k} 不应混入商业招牌色`);
    }
  }
});

test('轮廓差异：同级住宅比商业更暖/更矮胖；商业玻璃占比更高；工业平均更暗更灰', () => {
  const avg = (keys) => {
    let r = 0, g = 0, b = 0, n = 0, glass = 0, h = 0;
    for (const k of keys) {
      const geo = getBldGeometry(k), c = geo.attributes.color, p = geo.attributes.position;
      for (let i = 0; i < c.count; i++) { r += c.getX(i); g += c.getY(i); b += c.getZ(i); n++; }
      h = Math.max(h, bldModelTop(k));
      const cols = bldModelColors(k);
      if (cols.includes(0x8fbcdc) || cols.includes(0x648fae)) glass++;
    }
    return { r: r / n, g: g / n, b: b / n, warm: (r - b) / n, glass: glass / keys.length, h };
  };
  const R = avg(BLD_MODEL_KEYS.filter((k) => bldModelZone(k) === 'R'));
  const C = avg(BLD_MODEL_KEYS.filter((k) => bldModelZone(k) === 'C'));
  const I = avg(BLD_MODEL_KEYS.filter((k) => bldModelZone(k) === 'I'));
  // 住宅暖（R > B），商业偏冷（B ≥ R），工业更暗（亮度更低）且偏中性
  assert.ok(R.warm > 0, `住宅平均应偏暖（R-B > 0），实际 ${R.warm.toFixed(3)}`);
  assert.ok(R.warm - C.warm > 0.05, `住宅应比商业明显更暖：R ${R.warm.toFixed(3)} vs C ${C.warm.toFixed(3)}`);
  assert.ok(C.warm < 0, '商业平均应偏冷（R-B < 0）');
  assert.ok(I.g < R.g && I.g < C.g, '工业平均亮度应低于住宅与商业');
  // 商业模型的玻璃色命中率应最高
  assert.ok(C.glass > 0.5, `商业多数模型应有玻璃色（实际 ${C.glass.toFixed(2)}）`);
  // 工业平均色偏冷灰（蓝灰金属 + 天空色），且整体最暗
  assert.ok(I.b >= I.r - 0.01, '工业平均色应偏冷灰');
  assert.ok(I.r + I.g + I.b < (R.r + R.g + R.b) * 0.85, '工业整体应比住宅更暗');
});

test('等级越高体量越大：同区最大楼高与平均顶点数随等级递增', () => {
  for (const z of ['R', 'C', 'I']) {
    let prevH = 0, prevV = 0;
    for (let lv = 1; lv <= MAX_LV; lv++) {
      const v = BLD_VARIANTS[z + lv];
      const hs = v.map((k) => bldModelTop(k));
      const mx = Math.max(...hs);
      const vs = v.map((k) => getBldGeometry(k).attributes.position.count);
      const av = vs.reduce((a, b) => a + b, 0) / vs.length;
      assert.ok(mx > prevH, `${z}${lv} 最大楼高应高于 ${lv - 1} 级：${mx} vs ${prevH}`);
      assert.ok(av > prevV, `${z}${lv} 平均顶点数应高于 ${lv - 1} 级：${av.toFixed(0)} vs ${prevV.toFixed(0)}`);
      prevH = mx; prevV = av;
    }
  }
});

// ---------------------------------------------------------------------------
// 回归：住宅/厂房侧立面窗曾被误用「朝 ±z 立面」的窗函数（floorsZ）来画 ——
//   侧立面窗应朝 ±x，却把窗画到了 z=±(半楼宽) 的「正面外沿」上，结果楼侧面悬着一排突兀的窗户。
//   审计规则：每个窗色部件（薄 z 或薄 x 的玻璃条）都必须紧贴某个实体墙/楼体部件（在其表面 0.08 内
//   且背靠的墙覆盖自己的矩形范围）—— 找不到背靠墙的 = 悬空窗。
// ---------------------------------------------------------------------------
const WIN_COLS = new Set([0x7d9db6, 0x5f7f99, 0x8fbcdc, 0x648fae, 0x86a7bd, 0x6f98b8, 0x3d5873]);
function floatingWindows(key) {
  const parts = bldModelParts(key);
  const solids = parts.filter((p) => !WIN_COLS.has(p.col));
  const bad = [];
  for (const w of parts) {
    if (!WIN_COLS.has(w.col)) continue;
    const wy0 = w.y - w.h / 2, wy1 = w.y + w.h / 2;
    const thinZ = w.d < 0.03, thinX = w.w < 0.03;
    if (!thinZ && !thinX) continue; // 玻璃体块（幕墙/门厅）不算窗条
    let ok = false;
    for (const s of solids) {
      const sx0 = s.x - s.w / 2, sx1 = s.x + s.w / 2, sy0 = s.y - s.h / 2, sy1 = s.y + s.h / 2;
      const sz0 = s.z - s.d / 2, sz1 = s.z + s.d / 2;
      if (thinZ) {
        if (w.x >= sx0 - 1e-6 && w.x <= sx1 + 1e-6 && wy0 >= sy0 - 1e-6 && wy1 <= sy1 + 1e-6
          && sz0 - 0.08 <= w.z && w.z <= sz1 + 0.08) { ok = true; break; }
      } else {
        if (w.z >= sz0 - 1e-6 && w.z <= sz1 + 1e-6 && wy0 >= sy0 - 1e-6 && wy1 <= sy1 + 1e-6
          && sx0 - 0.08 <= w.x && w.x <= sx1 + 0.08) { ok = true; break; }
      }
    }
    if (!ok) bad.push(w);
  }
  return bad;
}

test('住宅/厂房立面窗都贴在墙上：没有悬空的一排窗（侧立面窗必须朝 ±x 贴在侧墙，不能画到正面外沿）', () => {
  for (const k of ['r2_0', 'r3_0', 'r3_1', 'r4_0', 'r4_1', 'r5_0', 'r5_2', 'i3_2']) {
    const bad = floatingWindows(k);
    assert.equal(bad.length, 0, `${k} 有 ${bad.length} 扇悬空窗：${bad.slice(0, 3).map((w) => `(${w.x.toFixed(2)},${w.y.toFixed(1)},${w.z.toFixed(2)})`).join(' ')}`);
  }
  // 全库体检：除「凸出玻璃门厅」（c3_1 中央玻璃盒子）外不应有悬空窗
  const badKeys = BLD_MODEL_KEYS.filter((k) => floatingWindows(k).length > 0);
  assert.deepEqual(badKeys, ['c3_1'], `悬空窗只允许出现在凸出玻璃门厅 c3_1（实际：${badKeys.join(',')}）`);
});

test('侧立面窗朝 ±x：高层住宅的侧窗贴在侧墙面上（x 在墙外 0.006~0.03 内），不是画到 z 正面外沿', () => {
  for (const [k, wallX] of [['r3_0', 0.41], ['r4_0', 0.3], ['r5_0', 0.31]]) {
    const side = bldModelParts(k).filter((p) => WIN_COLS.has(p.col) && p.w < 0.03);
    assert.ok(side.length > 0, `${k} 应有侧立面窗`);
    for (const w of side) {
      assert.ok(Math.abs(w.x) > wallX - 0.05 && Math.abs(w.x) < wallX + 0.05, `${k} 侧窗 x=${w.x.toFixed(2)} 应贴侧墙 x≈±${wallX}`);
      assert.ok(Math.abs(w.z) < 0.35, `${k} 侧窗 z=${w.z.toFixed(2)} 应在楼体进深内（不能跑到正面外沿）`);
    }
  }
});

// ============================================================================
// 工业烟囱不能悬空：烟囱的底面圆（圆心 + 8 方向采样）必须落在某个「实心屋面/墙体」的水平范围内，
//   否则模型看起来像烟囱浮在半空（用户截图反馈：i5_0 烟囱 0.38 在厂房 x∈[-0.13,0.33] 之外）。
//   屋面/墙体件 = 带墙脸色 / 屋面色、且 y 范围覆盖烟囱底面所在高度的部件（墙体 / 屋面片 / 锯齿片 / 女儿墙）。
// ============================================================================
const I_STACK = 0x9b9fa6;
const SOLID_COLS = new Set([0xcfcfc7, 0xc2c5c3, 0xb7bbbf, 0xc9cbc8, 0x959ea8, 0x7a828c]);

test('工业烟囱不能悬空：烟囱底圆必须被墙体/屋面完整托住（不越出屋面边缘）', () => {
  let checked = 0;
  for (const k of BLD_MODEL_KEYS) {
    if (bldModelZone(k) !== 'I') continue;
    const parts = bldModelParts(k);
    const stacks = parts.filter((p) => p.col === I_STACK && Math.abs(p.w - p.d) < 1e-6 && p.h >= 4);
    for (const s of stacks) {
      checked++;
      const y0 = s.y - s.h / 2, r = s.w / 2;
      // 水平实心覆盖：墙面/屋面件，且其 y 范围覆盖烟囱底面（允许 0.3 的穿屋面余量）
      const solid = parts.filter((q) => q !== s && (q.y - q.h / 2) <= y0 + 0.05 && (q.y + q.h / 2) >= y0 - 0.3 &&
        SOLID_COLS.has(q.col) && q.w > 0.05 && q.d > 0.05);
      const N = 16;
      let miss = 0;
      for (let i = 0; i < N; i++) {
        const th = (i / N) * Math.PI * 2;
        const px = s.x + Math.cos(th) * r, pz = s.z + Math.sin(th) * r;
        if (!solid.some((q) => Math.abs(px - q.x) <= q.w / 2 + 1e-6 && Math.abs(pz - q.z) <= q.d / 2 + 1e-6)) miss++;
      }
      assert.equal(miss, 0, `${k} 烟囱(${s.x.toFixed(2)},${y0.toFixed(1)},${s.z.toFixed(2)}) 底圆有 ${miss}/${N} 个采样点悬空（无屋面/墙体支撑）`);
    }
  }
  assert.ok(checked >= 10, `应检查到所有工业烟囱（实际 ${checked} 个）`);
});

test('工业烟囱底座在屋面内：i4_0 双烟囱与 i4_0 烟囱底 y 不高于屋面板（不悬在檐口之上）', () => {
  const parts = bldModelParts('i4_0');
  const stacks = parts.filter((p) => p.col === I_STACK && Math.abs(p.w - p.d) < 1e-6 && p.h >= 4);
  assert.equal(stacks.length, 2, 'i4_0 应有 2 座烟囱');
  for (const s of stacks) {
    const y0 = s.y - s.h / 2;
    assert.ok(y0 <= 9.0 + 1e-6, `i4_0 烟囱底面 y=${y0} 应落在屋檐（9.0）处或以下（原 9.4 悬空）`);
  }
});

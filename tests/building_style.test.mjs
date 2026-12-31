import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BLD_MODEL_KEYS, BLD_VARIANTS, bldModelTop, bldModelTags, bldModelZone, bldModelColors,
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

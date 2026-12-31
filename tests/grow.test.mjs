import { test } from 'node:test';
import assert from 'node:assert/strict';
import { growFloors, growDuration, growCap, growFloorAt, easeInOut } from '../src/render/growAnim.js';
import { buildCraneParts } from '../src/render/crane.js';
import { BLD_MODEL_KEYS, bldModelTop } from '../src/render/bldModels.js';

test('施工生长：层数/时长随楼高递增且被限制在合理区间', () => {
  let prevF = 0, prevD = 0;
  for (const H of [4, 8, 16, 28, 40, 54]) {
    const f = growFloors(H);
    const d = growDuration(f);
    assert.ok(f >= 2 && f <= 14, `层数应在 2..14，实际 ${f}`);
    assert.ok(d >= 1.5 && d <= 5.2, `时长应在 1.5..5.2s，实际 ${d}`);
    assert.ok(f >= prevF, '楼越高层数不应减少');
    assert.ok(d >= prevD, '楼越高施工不应更快');
    prevF = f; prevD = d;
  }
  assert.equal(growFloors(0), 2, '极矮的楼也至少有 2 层');
  // 用真实模型高度走一遍
  for (const k of BLD_MODEL_KEYS) {
    const H = bldModelTop(k);
    assert.ok(H > 1 && H < 80, `${k} 楼高应合理，实际 ${H}`);
    const f = growFloors(H);
    assert.ok(f >= 2 && f <= 14);
  }
});

test('施工生长：高度按层「台阶式」上升（先停后升），起止点正确且单调', () => {
  const H = 30, floors = 12, base = 0.1, dur = growDuration(floors);
  // 起止点
  assert.equal(growCap(0, floors, H, base), base, '进度 0 时应完全没起来');
  assert.ok(Math.abs(growCap(1, floors, H, base) - (base + H)) < 1e-9, '进度 1 时应封顶');
  // 单调不减
  let prev = growCap(0, floors, H, base);
  for (let i = 1; i <= 200; i++) {
    const y = growCap(i / 200, floors, H, base);
    assert.ok(y >= prev - 1e-9, '施工高度不应下降');
    assert.ok(y <= base + H + 1e-9, '不应超过楼顶');
    prev = y;
  }
  // 台阶特征：同一层内的“前段”高度几乎不变（放楼板/立柱子），后段才上涨
  const fl = 1 / floors;
  const plateauA = growCap(fl * 0.05, floors, H, base);
  const plateauB = growCap(fl * 0.30, floors, H, base);
  assert.ok(Math.abs(plateauB - plateauA) < 1e-9, '每层前 30% 时间应停在当前层高度（平台期）');
  // 后段上涨
  const rising = growCap(fl * 0.75, floors, H, base);
  assert.ok(rising > plateauB, '每层后段应继续升高');
  // 相邻两层之间存在“跃升”：第二层平台期高度明显高于第一层
  const nextPlateau = growCap(fl * 1.10, floors, H, base);
  assert.ok(nextPlateau - plateauB > H / floors * 0.9, '第二层应比第一层高出一整层');
  // 每层正好升一层高：k 层平台期高度 = base + k * H/floors
  for (let k = 1; k <= 3; k++) {
    const y = growCap((k - 1) * fl + fl * 0.15, floors, H, base);
    const expect = base + ((k - 1) / floors) * H;
    assert.ok(Math.abs(y - expect) < 1e-6, `第 ${k} 层平台期高度应为 ${expect.toFixed(2)}，实际 ${y.toFixed(2)}`);
  }
  assert.ok(dur > 0);
});

test('施工生长：正在施工的层号正确，缓动单调且端点正确', () => {
  assert.equal(growFloorAt(0, 8), 0);
  assert.equal(growFloorAt(1, 8), 8);
  assert.equal(growFloorAt(0.01, 8), 1);
  assert.equal(growFloorAt(0.2, 8), 2);
  assert.ok(growFloorAt(0.99, 8) <= 8);
  assert.equal(easeInOut(0), 0); assert.equal(easeInOut(1), 1);
  assert.ok(easeInOut(0.5) > 0.4 && easeInOut(0.5) < 0.6);
  assert.ok(easeInOut(-1) === 0 && easeInOut(2) === 1, '越界输入应被夹住');
});

test('塔吊模型：8 个部件几何完整（有顶点/法线/顶点色，且高度方向为正）', () => {
  const parts = buildCraneParts();
  const keys = ['base', 'mast', 'jib', 'counter', 'cab', 'trolley', 'cable', 'hook'];
  for (const k of keys) {
    const g = parts[k];
    assert.ok(g, `缺少塔吊部件 ${k}`);
    assert.ok(g.attributes.position.count > 0, `${k} 应有顶点`);
    assert.ok(g.attributes.normal && g.attributes.color, `${k} 应有法线与顶点色`);
    g.computeBoundingBox();
    const bb = g.boundingBox;
    if (k === 'mast') {
      assert.ok(Math.abs(bb.min.y) < 1e-6 && Math.abs(bb.max.y - 1) < 1e-6, '塔身 y 应覆盖 [0,1] 以便按高度缩放');
      assert.ok(bb.max.x - bb.min.x < 2, '塔身截面不应过大');
    }
    if (k === 'jib') {
      assert.ok(bb.min.x >= -0.1 && bb.max.x <= 1.15, '起重臂 x 应覆盖 [0,1] 以便按臂长缩放');
    }
    if (k === 'base') {
      assert.ok(bb.min.y >= 0 && bb.max.y < 1, '基础应贴地（y 从 0 起）');
      assert.ok(bb.max.x - bb.min.x <= 2 && bb.max.z - bb.min.z <= 2, '基础尺寸应紧凑');
    }
    if (k === 'counter') {
      assert.ok(bb.min.x > -4 && bb.max.x < 1, '平衡臂固定尺寸（约 -3.2..0），不随臂长缩放');
      assert.ok(bb.max.y < 1.2, '塔帽应小巧（高约 0.9），不能像第二个大字架');
    }
    if (k === 'cable') {
      assert.ok(Math.abs(bb.min.y + 1) < 1e-6 && Math.abs(bb.max.y) < 1e-6, '吊索 y 应覆盖 [-1,0] 以便按绳长缩放');
    }
  }
  assert.equal(Object.keys(parts).length, keys.length, '应恰好 8 个部件');
});

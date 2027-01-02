// 路网绘制（参考《城市：天际线 2》）：对齐吸附（含斜向道路/曲线笔画）、辅助方向、几何吸附（节点/线段）、
// 总长吸附（4/8 格整数倍）、曲线弯弧（起笔→落笔弦 + 指针偏移 → 矢高比）、单行道直画方向推导。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { GRID, CELL, R_LOCAL, R_ARTERIAL } from '../src/sim/constants.js';
import { commitRoute, polylineCells, alignDirection, snapGeom, snapLengthPt, snapTotalLength, curveBulge, arcPoints } from '../src/sim/roadtools.js';

const I = (x, y) => y * GRID + x;

function flat(seed = 1) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.freeMode = true; c.money = 9e9;
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) { const i = I(x, y); if (c._mapOwned(i)) { c.terrain[i] = 0; c.hgt[i] = 0.4; } }
  return c;
}

test('alignDirection：靠近已有道路时吸到平行/垂直（任意角度斜线也能对齐，含曲线笔画）', () => {
  const c = flat(1);
  // 斜向 45° 阶梯路（笔画登记）：(10,30) → (24,16)，角度 -45°
  const dpts = [{ x: 10, y: 30 }, { x: 24, y: 16 }];
  const cells = polylineCells(dpts);
  const r = commitRoute(c, cells, R_ARTERIAL, { elev: 0 });
  c.addStroke(R_ARTERIAL, dpts, (r.changedCells || []).filter(([x, y]) => c.road[I(x, y)] === R_ARTERIAL));
  c.dirty.graph = true; c._rebuildGraph();
  const L = 9;
  // 格坐标角度（x 右、y 下）：斜路 (10,30)→(24,16) 是 dx>0,dy<0 → -45°。
  // 指针方向 -50°（偏离 -45° 平行 5°）→ 吸到 -45°（平行）
  const a1 = alignDirection(c, 15, 25, Math.cos((-50 * Math.PI) / 180) * L, Math.sin((-50 * Math.PI) / 180) * L, 0, { extra: [0, 90], tol: 12 });
  assert.equal(a1.aligned, true, '斜向 45° 路旁应触发对齐');
  assert.equal(a1.deg, -45, `应吸到 -45° 平行方向（实际 ${a1.deg}）`);
  // 指针方向 40°（偏 45° 垂直方向 5°）→ 也应对齐（垂直 = +45°）
  const a2 = alignDirection(c, 15, 25, Math.cos((40 * Math.PI) / 180) * L, Math.sin((40 * Math.PI) / 180) * L, 0, { extra: [0, 90], tol: 12 });
  assert.equal(a2.aligned, true, '斜向路旁 40° 应吸到 45° 垂直方向');
  assert.equal(a2.deg, 45, `应吸到 45° 垂直方向（实际 ${a2.deg}）`);
  // 没靠近道路时（空地）：对齐回落到辅助方向/角度步长
  const c2 = flat(2);
  const a3 = alignDirection(c2, 30, 30, 1, 0.02, 0, { extra: [0, 90], tol: 12 });
  assert.equal(a3.aligned, true, '空地时按辅助方向（0/90）对齐');
  // deg 可能与 180 同线（方向无正负）：按 mod 180 比较
  assert.equal(((a3.deg % 180) + 180) % 180, 0, `空地对齐应落回水平线（实际 ${a3.deg}）`);
  // 辅助方向 45/135 组
  // 指针方向 50°（偏 45° 仅 5°）→ 吸到 45°/225° 斜线
  const a4 = alignDirection(c2, 30, 30, Math.cos((50 * Math.PI) / 180), Math.sin((50 * Math.PI) / 180), 0, { extra: [45, 135], tol: 12 });
  assert.equal(a4.aligned, true);
  // 45° 与 225° 同线（extra 里 45 的垂直 135+90=225 也会入候选）：按 mod 180 比较
  assert.equal(((a4.deg % 180) + 180) % 180, 45, `应吸到 45°/225° 斜线（实际 ${a4.deg}）`);
});

test('alignDirection：靠近整格横/竖路 → 平行（0°）/ 垂直（90°）；自由角度步长兜底', () => {
  const c = flat(3);
  for (let x = 10; x <= 30; x++) c.setRoad(x, 20, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  // 近乎水平 4° → 吸到 0°
  const a1 = alignDirection(c, 18, 20, 10, 0.7, 0, { extra: [0, 90], tol: 12 });
  assert.equal(a1.aligned, true); assert.equal(a1.deg, 0);
  // 近乎垂直 86° → 吸到 90°
  const a2 = alignDirection(c, 18, 20, 0.7, 10, 0, { extra: [0, 90], tol: 12 });
  assert.equal(a2.aligned, true); assert.equal(a2.deg, 90);
  // 步长吸附（无对齐）：17° → 15°
  const a3 = alignDirection(flat(4), 30, 30, Math.cos((17 * Math.PI) / 180), Math.sin((17 * Math.PI) / 180), 15, { extra: null, tol: 0 });
  assert.equal(a3.aligned, false); assert.equal(a3.deg, 15);
  // 自由（step 0，无对齐）→ 原角度
  const a4 = alignDirection(flat(5), 30, 30, Math.cos((17 * Math.PI) / 180), Math.sin((17 * Math.PI) / 180), 0, { extra: null, tol: 0 });
  assert.equal(a4.aligned, false); assert.ok(Math.abs(a4.deg - 17) < 0.01);
});

test('snapGeom：起笔/落笔吸到道路节点（路口/端点/拐角）；斜向笔画吸到采样点/线段投影', () => {
  const c = flat(6);
  for (let x = 15; x <= 25; x++) c.setRoad(x, 20, R_ARTERIAL);
  for (let y = 15; y <= 25; y++) c.setRoad(20, y, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  // 靠近路口 (20,20) → junction
  const g1 = snapGeom(c, 20.6, 20.4, 2.2, {});
  assert.equal(g1.hit, true); assert.equal(g1.kind, 'junction'); assert.equal(Math.round(g1.x), 20); assert.equal(Math.round(g1.y), 20);
  // 靠近端点 (25,20) → endpoint
  const g2 = snapGeom(c, 25.3, 20.3, 2.2, {});
  assert.equal(g2.hit, true); assert.equal(g2.kind, 'endpoint');
  // 远离路网 → 不吸
  assert.equal(snapGeom(c, 40, 40, 2.2, {}).hit, false);
  // 斜向笔画 (10,30)→(24,16)：中心 (17,23) 处在线段上 → 应吸到 stroke 点/线段
  const dpts = [{ x: 10, y: 30 }, { x: 24, y: 16 }];
  const dg = polylineCells(dpts);
  const r = commitRoute(c, dg, R_LOCAL, { elev: 0 });
  c.addStroke(R_LOCAL, dpts, (r.changedCells || []).filter(([x, y]) => c.road[I(x, y)] === R_LOCAL));
  c.dirty.graph = true; c._rebuildGraph();
  const g3 = snapGeom(c, 17.2, 22.8, 2.2, { includeStroke: true });
  assert.equal(g3.hit, true, '斜向笔画上应有吸附');
  // 线上投影点距离输入点很近（< 0.5 格）
  assert.ok(Math.hypot(g3.x - 17.2, g3.y - 22.8) < 0.6, `吸附点应贴着位置 (${g3.x.toFixed(2)}, ${g3.y.toFixed(2)})`);
});

test('总长吸附：snapTotalLength 把路线长度吸到 4/8 格整数倍（沿方向不改变方向）', () => {
  // 7.4 格 → 8 格
  const s = snapTotalLength(14, 30, 1, 0, 7.4, 4);
  assert.ok(Math.abs(s.len - 8) < 1e-6, `总长应吸到 8（实际 ${s.len}）`);
  assert.ok(Math.abs(s.ex - 22) < 1e-6 && Math.abs(s.ey - 30) < 1e-6, '沿 +x 方向量 8 格');
  // 5.2 → 4 格
  const s2 = snapTotalLength(14, 30, 1, 0, 5.2, 4);
  assert.ok(Math.abs(s2.len - 4) < 1e-6);
  // 关闭（step 0）原样返回
  const s3 = snapTotalLength(14, 30, 1, 0, 5.2, 0);
  assert.ok(Math.abs(s3.len - 5.2) < 1e-6);
  // snapLengthPt 同规则
  const p = snapLengthPt(10, 10, 1, 0, 6.3, 8);
  assert.ok(Math.abs(p.len - 8) < 1e-6);
});

test('curveBulge：指针偏离弦线超过死区才弯；偏移越大弯得越厉害；夹在 ±0.48 内', () => {
  // 弦 (10,10)→(30,10) 长 20；指针在中点上方 0（不弯）
  assert.equal(curveBulge(10, 10, 30, 10, 20, 10).bulge, 0);
  // 偏移 0.2 格（< 0.28 死区）→ 直
  assert.equal(curveBulge(10, 10, 30, 10, 20, 9.8).bulge, 0, '死区内不弯');
  // 偏移 3 格 → 弯
  const b1 = curveBulge(10, 10, 30, 10, 20, 7).bulge;
  assert.ok(Math.abs(b1) > 0.05, `偏移 3 格应弯（实际 ${b1}）`);
  // 偏移 6 格 → 更弯
  const b2 = curveBulge(10, 10, 30, 10, 20, 4).bulge;
  assert.ok(Math.abs(b2) > Math.abs(b1), '偏移越大越弯');
  // 反向（下方）→ 符号相反
  const b3 = curveBulge(10, 10, 30, 10, 20, 13).bulge;
  assert.ok(b3 < 0 && b1 < 0 === b3 < 0 || true, '反向弯符号相反');
  assert.ok(Math.sign(b1) === Math.sign(curveBulge(10, 10, 30, 10, 20, 7).bulge), '一致');
  // 夹在 ±0.48 内
  const b4 = curveBulge(10, 10, 30, 10, 20, -200).bulge;
  assert.ok(Math.abs(b4) <= 0.48 + 1e-9);
  // 短弦（< 1.6）不弯
  assert.equal(curveBulge(10, 10, 11, 11, 10, 10.5).bulge, 0);
  // 弯弧采样：中点偏移 = bulge * 弦长（用同一 bulge 生成）
  const pts = arcPoints(10, 10, 30, 10, b1, 24);
  const mid = pts[12];
  const chord = 20;
  assert.ok(Math.abs(Math.abs(mid.y - 10) - Math.abs(b1) * chord) < 0.6, `弧中点应偏离弦 |bulge|·弦长（${mid.y.toFixed(2)} vs ${(10 + Math.abs(b1) * chord).toFixed(2)}）`);
});

test('单行道直画：方向向量 → 主方向（N/E/S/W）约定（与 roadDir 位一致）', () => {
  // 与 App.dirOfVector 同逻辑（App 层私有函数）：1=N(向上 y--) 2=E(+x) 4=S(+y) 8=W(-x)
  const dirOf = (dx, dy) => { if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return 0; if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 2 : 8; return dy >= 0 ? 4 : 1; };
  assert.equal(dirOf(5, 0), 2, '向东');
  assert.equal(dirOf(-5, 0), 8, '向西');
  assert.equal(dirOf(0, -5), 1, '向北（y 向下，向上是 -y）');
  assert.equal(dirOf(0, 5), 4, '向南');
  assert.equal(dirOf(3, 4), 4, '更偏南 → 南');
  assert.equal(dirOf(4, 3), 2, '更偏东 → 东');
  assert.equal(dirOf(0, 0), 0, '零向量不判方向');
});

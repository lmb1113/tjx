import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arcPoints, arcCells, bulgeFromPointer } from '../src/sim/roadtools.js';
import { GRID } from '../src/sim/constants.js';

test('圆弧：首尾点精确、矢高与方向正确、中点偏移 = bulge*弦长', () => {
  const pts = arcPoints(10, 10, 30, 10, 0.3, 32);
  const a = pts[0], b = pts[pts.length - 1];
  assert.ok(Math.abs(a.x - 10) < 1e-6 && Math.abs(a.y - 10) < 1e-6);
  assert.ok(Math.abs(b.x - 30) < 1e-6 && Math.abs(b.y - 10) < 1e-6);
  // 中点偏移：弦长 20，矢高 = 0.3*20 = 6；左法线（A→B 沿 +x）为 (0, +1)（grid y 向下）
  const mid = pts[16];
  assert.ok(Math.abs(mid.x - 20) < 0.05, `mid.x=${mid.x}`);
  assert.ok(Math.abs(mid.y - 16) < 0.3, `mid.y=${mid.y}`);
  // 反向 bulge → 另一侧
  const pts2 = arcPoints(10, 10, 30, 10, -0.3, 32);
  assert.ok(Math.abs(pts2[16].y - 4) < 0.3);
  // bulge=0 → 直线
  const line = arcPoints(0, 0, 10, 0, 0, 4);
  assert.equal(line.length, 5);
  assert.ok(line.every((p) => Math.abs(p.y) < 1e-9));
});

test('圆弧栅格化：4 连通、首尾格正确、弯曲半径足够时能绕开弦', () => {
  const cells = arcCells(10, 10, 30, 10, 0.45);
  assert.deepEqual(cells[0], [10, 10]);
  assert.deepEqual(cells[cells.length - 1], [30, 10]);
  for (let k = 1; k < cells.length; k++) {
    const [ax, ay] = cells[k - 1], [bx, by] = cells[k];
    assert.equal(Math.abs(ax - bx) + Math.abs(ay - by), 1, `步 ${k} 不是 4-连通`);
  }
  let maxY = 0;
  for (const [x, y] of cells) if (x >= 15 && x <= 25) maxY = Math.max(maxY, y);
  assert.ok(maxY >= 16, `弧中间应明显偏离弦，实际 maxY=${maxY}`);
  // 所有格在边界内
  assert.ok(cells.every(([x, y]) => x >= 0 && y >= 0 && x < GRID && y < GRID));
  // 直线时等于 rasterizeLine
  assert.equal(arcCells(3, 3, 8, 3, 0).length, 6);
});

test('bulgeFromPointer：垂直距离/弦长并夹紧', () => {
  // 弦 (10,10)->(20,10) 长 10；鼠标在 (15,13) → 垂直距离 3 → bulge 0.3
  assert.ok(Math.abs(bulgeFromPointer(10, 10, 20, 10, 15, 13) - 0.3) < 1e-9);
  assert.ok(Math.abs(bulgeFromPointer(10, 10, 20, 10, 15, 7) + 0.3) < 1e-9);
  assert.equal(bulgeFromPointer(10, 10, 20, 10, 15, 80), 0.48);
  assert.equal(bulgeFromPointer(10, 10, 20, 10, 15, -80), -0.48);
  assert.equal(bulgeFromPointer(10, 10, 10, 10, 15, 10), 0);
});

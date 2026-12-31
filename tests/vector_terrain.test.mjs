import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freeEndpoint, polylineCells, polylineLength, clampPolyline } from '../src/sim/roadtools.js';
import { generateHeight, heightAt, terrainTypeOf, fillTerrainTypes, smoothstep } from '../src/sim/terrain.js';
import { City } from '../src/sim/City.js';
import { GRID, N, Z_R } from '../src/sim/constants.js';

test('自由角度端点：不圆整到格心、保留任意角度、可夹在边界内', () => {
  // 30° 方向：终点保持 30° 而不是被吸到 (x, y) 格点
  const s = freeEndpoint(10, 10, 10 + Math.cos(Math.PI / 6) * 10, 10 + 0.5 * 10, 0);
  assert.ok(Math.abs(s.deg - 30) < 0.5, `自由角度应约 30°，实际 ${s.deg}`);
  assert.ok(Math.abs(s.ex - (10 + Math.cos(Math.PI / 6) * 10)) < 1e-6, '终点 x 不应被圆整到格心');
  assert.ok(Math.abs(s.ey - 15) < 1e-6, '终点 y 应保留浮点');
  // 20° 这种“非 15/45/90 倍数”也能表达，且终点不是整数格
  const r = freeEndpoint(10, 10, 10 + Math.cos(20 * Math.PI / 180) * 8, 10 + Math.sin(20 * Math.PI / 180) * 8, 0);
  assert.ok(Math.abs(r.deg - 20) < 0.5);
  assert.ok(Math.abs(r.ex - Math.round(r.ex)) > 1e-4 || Math.abs(r.ey - Math.round(r.ey)) > 1e-4, '终点应为浮点（非格点）');
  // 15° 吸附：36.87° → 30°
  const sn = freeEndpoint(10, 10, 14, 13, 15);
  assert.ok(Math.abs(sn.deg - 30) < 0.5, `15° 吸附后应约 30°，实际 ${sn.deg}`);
  // 90° 吸附：只能横/竖
  const orth = freeEndpoint(10, 10, 15.4, 11.2, 90);
  assert.ok(Math.abs(orth.deg) < 0.5 || Math.abs(Math.abs(orth.deg) - 90) < 0.5);
  // 太短 → 原点
  assert.equal(freeEndpoint(10, 10, 10.1, 10.1, 0, 0.45).len, 0);
  // 拖出地图 → 终点夹在地图内
  const far = freeEndpoint(40, 40, 200, 200, 0);
  assert.ok(far.ex <= GRID - 1 && far.ey <= GRID - 1);
});

test('矢量折线栅格化：4 连通、首尾正确、长度合理（模拟层仍可跑）', () => {
  const pts = [{ x: 2, y: 2 }, { x: 9, y: 6.2 }, { x: 12, y: 6.2 }];
  const cells = polylineCells(pts);
  assert.deepEqual(cells[0], [2, 2]);
  for (let k = 1; k < cells.length; k++) {
    const [ax, ay] = cells[k - 1], [bx, by] = cells[k];
    assert.equal(Math.abs(ax - bx) + Math.abs(ay - by), 1, `第 ${k} 步不是 4 连通`);
  }
  // 长度 = 折线真实长度（浮点，不是格数）
  const L = polylineLength(pts);
  assert.ok(Math.abs(L - Math.hypot(7, 4.2) - 3) < 1e-9);
  // 任意角度直线：栅格化后端点仍在附近
  const cells2 = polylineCells([{ x: 10, y: 10 }, { x: 10 + Math.cos(0.5) * 10, y: 10 + Math.sin(0.5) * 10 }]);
  const last = cells2[cells2.length - 1];
  assert.ok(Math.abs(last[0] - Math.round(10 + Math.cos(0.5) * 10)) <= 1);
  assert.ok(Math.abs(last[1] - Math.round(10 + Math.sin(0.5) * 10)) <= 1);
  // 夹紧
  assert.deepEqual(clampPolyline([{ x: -5, y: 300 }, { x: 5, y: 5 }]), [{ x: 0, y: GRID - 1 }, { x: 5, y: 5 }]);
});

test('地形高度场：确定、有山有水、中心可建台地、双线性采样连续', () => {
  const a = generateHeight(7, () => 0.42);
  const b = generateHeight(7, () => 0.42);
  assert.deepEqual(Array.from(a), Array.from(b), '同 seed 应可复现');
  let maxH = -1e9, minH = 1e9, water = 0, hill = 0, plain = 0;
  const types = new Uint8Array(N);
  fillTerrainTypes(a, types);
  for (let i = 0; i < N; i++) {
    maxH = Math.max(maxH, a[i]); minH = Math.min(minH, a[i]);
    if (types[i] === 2) water++; else if (types[i] === 1) hill++; else plain++;
  }
  assert.ok(maxH > 1.0, `应有可见起伏（最高 ${maxH.toFixed(2)}）`);
  assert.ok(minH < -0.5, `应有下切河谷（最低 ${minH.toFixed(2)}）`);
  assert.ok(water > 10, '应有水域');
  assert.ok(hill > 20, '应有丘陵');
  assert.ok(plain > 500, '应有平原');
  // 中心 16×16 可建（非水域、非丘陵）
  for (let y = 16; y < 32; y++) for (let x = 16; x < 32; x++) assert.equal(types[y * GRID + x], 0, '中心应为平原地带');
  // 双线性采样：格点处 = 格值；中点连续介于两端
  assert.equal(heightAt(a, 5, 5), a[5 * GRID + 5]);
  const mid = heightAt(a, 5.5, 5);
  assert.ok(mid >= Math.min(a[5 * GRID + 5], a[5 * GRID + 6]) - 1e-9 && mid <= Math.max(a[5 * GRID + 5], a[5 * GRID + 6]) + 1e-9);
  // 类型阈值与 smoothstep 端点
  assert.equal(terrainTypeOf(-1), 2);
  assert.equal(terrainTypeOf(5), 1);
  assert.equal(terrainTypeOf(0.5), 0);
  assert.equal(smoothstep(0, 1, 0), 0);
  assert.equal(smoothstep(0, 1, 1), 1);
});

test('City 接入高度场：terrain 由 hgt 派生、地面高度可查、存档携带', () => {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  let mismatch = 0;
  for (let i = 0; i < N; i++) if (c.terrain[i] !== terrainTypeOf(c.hgt[i])) mismatch++;
  // 中心台地允许被兜底改写（hgt<0.05 → 0.3），因此只允许极少数差异
  assert.ok(mismatch <= 1, `terrain 应由 hgt 派生，实际不一致 ${mismatch} 格`);
  assert.equal(c.groundHeight(24 * 48 + 24), c.hgt[24 * 48 + 24]);
  assert.ok(Math.abs(c.groundHeightAt(24.5, 24.5) - heightAt(c.hgt, 24.5, 24.5)) < 1e-9);
  // 存档/读档：高度场随存档往返
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  // v3 存档只携带已拥有范围（rect.w × rect.h）的 hgt/terrain（初始 48×48）
  assert.ok(Array.isArray(s.hgt) && s.hgt.length === s.rect.w * s.rect.h, '存档应携带已购范围 hgt');
  const d = new City(1);
  d.loadJSON(s);
  for (let y = 0; y < s.rect.h; y += 3) for (let x = 0; x < s.rect.w; x += 3) {
    assert.ok(Math.abs(d.hgt[(s.rect.y0 + y) * 256 + s.rect.x0 + x] - c.hgt[(s.rect.y0 + y) * 256 + s.rect.x0 + x]) < 0.011, '读档后已购范围高度应一致（存档保留 2 位小数）');
  }
  // 中心仍可规划住宅（需先有路：新规则要求分区紧邻支路/干道）
  assert.equal(c.setZone(24, 24, Z_R).ok, false, '不贴路不能规划');
  assert.equal(c.setRoad(24, 24, 1).ok, true);
  assert.equal(c.setZone(25, 24, Z_R).ok, true, '贴路后可以规划');
});

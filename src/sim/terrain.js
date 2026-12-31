// 地形高度场：生成 + 双线性采样 + 类型判定（世界 256×256 模拟格）
// 设计目标：参考天际线的“地势”——起伏的丘陵、下切的河床、可建的平地；
// 高度 hgt 的单位 = 世界单位（0 = 水面），负值 = 水下。模拟层只关心 terrain 类型（0 平原 / 1 丘陵 / 2 水域），
// 渲染层用 hgt 做连续起伏的地表（不再用“每格一个方柱”的格子丘陵）。
// 初始已购区域（HOME×HOME = 48×48，位于世界左上角 (0,0) 起）保证可建：中心台地 + 兜底陆地；
// 购买的新地块沿用同一高度场（可能山/水，需要整地或高架）。
import { GRID, HOME } from './constants.js';

/** 平滑阶跃（0..1）：用于丘陵剖面与中心平地过渡 */
export function smoothstep(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * 生成高度场（确定性，给定 seed 结果固定）。
 * 世界 = 256×256 模拟格；初始已购区 = 左上角 HOME×HOME（48×48，旧地图范围）。
 * 公式（坐标 0..GRID-1）：
 *   - 河道：x>30 的弯曲河心线，在世界范围连续（初始区东侧 = 旧地图的河）
 *   - 丘陵：初始区 9 座 + 大世界外围 22 座（取最高，不平滑求和）
 *   - 初始区台地：HOME×HOME 中心 16×16 区域平滑压平（可建）；其余自然起伏
 * 返回 Float32Array(N)（世界单位高度）
 */
export function generateHeight(seed, rand) {
  const rng = rand || (() => 0.5);
  const hgt = new Float32Array(GRID * GRID);
  const BASE = 0.7;
  const BUILD_H = 0.4;
  const hc = HOME / 2; // 初始区中心（模拟格坐标 24）
  // 初始区内的 9 座丘陵（沿用旧地图参数，半径 6..22，围绕初始区中心）
  const hills = [];
  for (let i = 0; i < 9; i++) {
    const ang = rng() * Math.PI * 2;
    const rad = 6 + rng() * 16;
    hills.push({ x: hc + Math.cos(ang) * rad, y: hc + Math.sin(ang) * rad, r: 5.0 + rng() * 5.5, h: 3.4 + rng() * 5.0 });
  }
  const rp = rng() * 6.28;
  // 大世界外围丘陵（半径 40..170，避免侵入初始区中心）
  for (let i = 0; i < 22; i++) {
    const ang = rng() * Math.PI * 2;
    const rad = 40 + rng() * 130;
    hills.push({ x: hc + Math.cos(ang) * rad, y: hc + Math.sin(ang) * rad, r: 7.0 + rng() * 8.0, h: 3.4 + rng() * 5.4 });
  }
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      const i = y * GRID + x;
      // 低频缓坡
      let h = BASE + 0.35 * Math.sin(x * 0.17 + 1.3) * Math.cos(y * 0.15 + 0.7) + 0.22 * Math.sin((x + y) * 0.11 + 2.1);
      // 丘陵叠加：取最高
      let bump = 0;
      for (let k = 0; k < hills.length; k++) {
        const hl = hills[k];
        const d = Math.hypot(x - hl.x, y - hl.y) / hl.r;
        if (d < 1.6) {
          const dc = Math.max(Math.abs(x - hc + 0.5), Math.abs(y - hc + 0.5));
          const guard = smoothstep(8.5, 12, dc); // 初始区中心 17×17 内丘陵淡出
          bump = Math.max(bump, hl.h * Math.pow(1 - smoothstep(0, 1.6, d), 1.35) * guard);
        }
      }
      h += bump;
      // 河道：沿弯曲河心线把高度切到水面以下（-1.6 深）；在世界范围连续，初始区东侧穿过
      const ry = hc + Math.sin((x - 34) * 0.42 + rp) * 2.4 + Math.sin(x * 0.19 + rp * 2) * 1.1;
      const distR = Math.hypot((x - 43) * 0.16, y - ry);
      if (x > 30) {
        const k = 1 - smoothstep(1.6, 3.6, distR);
        h = h * (1 - k) + -1.6 * k;
      }
      // 初始已购区台地：平滑压平到可建高度（沿初始区方形边界之外快速衰减）
      const dc = Math.max(Math.abs(x - hc + 0.5), Math.abs(y - hc + 0.5));
      const flat = 1 - smoothstep(7.5, 12, dc);
      h = h * (1 - flat) + BUILD_H * flat;
      hgt[i] = Math.round(h * 1000) / 1000;
    }
  }
  return hgt;
}

/** 根据高度判定格子类型：0 平原 / 1 丘陵 / 2 水域 */
export function terrainTypeOf(h) {
  if (h < -0.05) return 2;   // 水面以下 = 水域
  if (h > 2.0) return 1;     // 高丘
  return 0;
}

/** 在高度场上取值（格坐标，双线性插值；越界夹到边缘） */
export function heightAt(hgt, x, y) {
  const fx = Math.max(0, Math.min(GRID - 1, x));
  const fy = Math.max(0, Math.min(GRID - 1, y));
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const x1 = Math.min(GRID - 1, x0 + 1), y1 = Math.min(GRID - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0;
  const a = hgt[y0 * GRID + x0], b = hgt[y0 * GRID + x1];
  const c = hgt[y1 * GRID + x0], d = hgt[y1 * GRID + x1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

/**
 * 高度场 → 地形类型数组（就地写入 Uint8Array(N)）
 */
export function fillTerrainTypes(hgt, terrain) {
  for (let i = 0; i < hgt.length; i++) terrain[i] = terrainTypeOf(hgt[i]);
}

// 曲线笔画（拖拽/曲线修路）的几何采样（纯逻辑，不依赖 THREE / DOM）：
//   - 把笔画的采样点按 0.5 格加密（直线笔画只有两个端点，需加密后才能按格判断「是否被拆掉」）
//   - 按「仍在册的格」把笔画裁成若干连续段（拆掉中间一段后前后两截各自成带）
//   - 输出每个采样点的世界坐标、左法线与路面高程
// WorldView 的带状路面网格（_rebuildStrokes）与 roadmarks 的笔画标线（buildStrokeMarks）共用本模块，
// 保证标线严格贴在同一条路带上（同一份加密/裁剪/法线/高程结果）。
import { GRID, CELL, ROAD_DEF, ELEV } from '../sim/constants.js';

const W = (gx, gy) => [(gx - GRID / 2 + 0.5) * CELL, (gy - GRID / 2 + 0.5) * CELL];

/** 地形高度双线性采样（与 WorldView 的 heightAtGrid 同一算法） */
export function heightAtGrid(hgt, x, y) {
  const fx = Math.max(-0.5, Math.min(GRID - 0.5, x));
  const fy = Math.max(-0.5, Math.min(GRID - 0.5, y));
  let x0 = Math.floor(fx), y0 = Math.floor(fy);
  let tx = fx - x0, ty = fy - y0;
  if (x0 < 0) { x0 = 0; tx = fx; }
  else if (x0 > GRID - 2) { x0 = GRID - 2; tx = fx - x0; }
  if (y0 < 0) { y0 = 0; ty = fy; }
  else if (y0 > GRID - 2) { y0 = GRID - 2; ty = fy - y0; }
  const x1 = x0 + 1, y1 = y0 + 1;
  const a = hgt[y0 * GRID + x0], b = hgt[y0 * GRID + x1];
  const c = hgt[y1 * GRID + x0], d = hgt[y1 * GRID + x1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

/** 笔画采样点加密：每段按 0.5 格步进（保留首尾点） */
export function densifyStroke(pts) {
  if (!pts || pts.length < 2) return pts || [];
  const D = [];
  for (let k = 0; k < pts.length - 1; k++) {
    const a = pts[k], b = pts[k + 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.ceil(len * 2));
    for (let q = 0; q < steps; q++) { const t = q / steps; D.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  }
  D.push(pts[pts.length - 1]);
  return D;
}

/**
 * 一条笔画的几何采样：
 *   返回 { lvl, def, w, hw, runs: [ [ { x, z, y, nx, nz, gx, gy, ci } ... ] ] }（无有效段返回 null）
 *   - x/z：世界坐标（格坐标 → 世界）；y：该点路面高程（地面设计高程或高架桥面，未含 ROAD_LIFT）
 *   - nx/nz：左法线（世界 XZ 平面，单位向量）：沿 -n 侧 = 路带左侧、+n 侧 = 右侧
 *   - gx/gy：格坐标（浮点）；ci：所在模拟格下标
 */
export function strokeRuns(city, st) {
  if (!st || !st.p || st.p.length < 2) return null;
  const lvl = st.t;
  const def = ROAD_DEF[lvl];
  if (!def) return null;
  const P = densifyStroke(st.p);
  const hw = def.width / 2;
  const alive = new Set();
  for (const [cx2, cy2] of st.cells || []) alive.add(cy2 * GRID + cx2);
  const cellOfPt = (k) => {
    const gx = Math.max(0, Math.min(GRID - 1, Math.round(P[k][0])));
    const gy = Math.max(0, Math.min(GRID - 1, Math.round(P[k][1])));
    return gy * GRID + gx;
  };
  // 段 k（已按 0.5 格加密）：段中点落在仍在册的格里才算有效；采样点正差 0.5 落在格边界上时
  // Math.round 可能圆到相邻格 → 再看 3×3 邻域内是否有在册格距中点 ≤ 0.72 格（只吸收边界舍入误差）。
  const segAlive = (k) => {
    const mx = (P[k][0] + P[k + 1][0]) * 0.5, my = (P[k][1] + P[k + 1][1]) * 0.5;
    const cx = Math.max(0, Math.min(GRID - 1, Math.round(mx)));
    const cy = Math.max(0, Math.min(GRID - 1, Math.round(my)));
    if (alive.has(cy * GRID + cx)) return true;
    for (let dy = -1; dy <= 1; dy++) {
      const gy = cy + dy;
      if (gy < 0 || gy >= GRID) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const gx = cx + dx;
        if (gx < 0 || gx >= GRID) continue;
        if (!alive.has(gy * GRID + gx)) continue;
        if (Math.hypot(mx - gx, my - gy) <= 0.72) return true;
      }
    }
    return false;
  };
  const hgtOf = (j) => (city.hgt && city.hgt[j]) || 0;
  const deckAt = (j) => (city.roadDeck && city.roadDeck[j] > -900 ? city.roadDeck[j] : hgtOf(j));
  // 浮点格坐标处的设计高程（roadDeck 双线性插值；无路格回落地形高度）
  const deckAtF = (gx, gy) => {
    const x = Math.max(0, Math.min(GRID - 1, gx)), y = Math.max(0, Math.min(GRID - 1, gy));
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const x1 = Math.min(GRID - 1, x0 + 1), y1 = Math.min(GRID - 1, y0 + 1);
    const tx = x - x0, ty = y - y0;
    const a = deckAt(y0 * GRID + x0), b = deckAt(y0 * GRID + x1);
    const c = deckAt(y1 * GRID + x0), d = deckAt(y1 * GRID + x1);
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  };
  const groundYF = (gx, gy) => (city.hgt && city.hgt.length ? heightAtGrid(city.hgt, gx, gy) : 0);
  const hAt = (k) => {
    const ci = cellOfPt(k);
    if (!(city.roadElev && city.roadElev[ci])) return deckAtF(P[k][0], P[k][1]);
    return groundYF(P[k][0], P[k][1]);
  };
  const elevAt = (k) => {
    const ci = cellOfPt(k);
    return (city.roadElev ? (city.roadElev[ci] | 0) : 0) * ELEV.height;
  };

  // 把采样点按「仍在册的连续段」分段（拆掉中间一段后，前后两截各自成一条带）
  const n = P.length;
  let k0 = 0;
  const idxRuns = [];
  while (k0 < n - 1) {
    while (k0 < n - 1 && !segAlive(k0)) k0++;
    if (k0 >= n - 1) break;
    let k1 = k0;
    while (k1 < n - 1 && segAlive(k1)) k1++;
    idxRuns.push([k0, k1]);
    k0 = k1;
  }

  const runs = [];
  for (const [ra, rb] of idxRuns) {
    const m = rb - ra + 1;
    if (m < 2) continue;
    const pts = [];
    for (let q = 0; q < m; q++) {
      const k = ra + q;
      const [x, z] = W(P[k][0], P[k][1]);
      // 切向：中心差分（限制在本段内，避免用已被拆掉的一侧做差分把端头扭歪）
      const k0i = Math.max(ra, k - 1), k1i = Math.min(rb, k + 1);
      const [ax, az] = W(P[k0i][0], P[k0i][1]);
      const [bx, bz] = W(P[k1i][0], P[k1i][1]);
      let tx = bx - ax, tz = bz - az;
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl; tz /= tl;
      const ci = cellOfPt(k);
      pts.push({ x, z, y: hAt(k) + elevAt(k), nx: -tz, nz: tx, gx: P[k][0], gy: P[k][1], ci });
    }
    runs.push(pts);
  }
  return { lvl, def, w: def.width, hw, runs };
}

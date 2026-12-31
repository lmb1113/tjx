// 路网绘制工具：角度吸附、线段栅格化（4 连通阶梯）、费用预估、批量施工
// 纯函数，不依赖 DOM / 渲染，便于单测。
import { GRID, ROAD_DEF, ELEV, roadElevCost } from './constants.js';

/** 角度吸附：把 (dx,dy) 吸附到 stepDeg 的整数倍方向，返回吸附后的单位向量与实际角度（度） */
export function snapDirection(dx, dy, stepDeg) {
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return { ux: 1, uy: 0, deg: 0 };
  let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (stepDeg > 0) deg = Math.round(deg / stepDeg) * stepDeg; // stepDeg <= 0 → 不吸附（自由角度）
  // 折到 (-180, 180]
  while (deg > 180) deg -= 360;
  while (deg <= -180) deg += 360;
  const rad = (deg * Math.PI) / 180;
  return { ux: Math.cos(rad), uy: Math.sin(rad), deg };
}

/**
 * 从起点 (sx,sy) 到指针 (fx,fy) 计算吸附后的终点格与角度。
 *  - stepDeg：角度吸附步长（15/45/90/1）
 *  - minLen：最小有效长度（格），小于它返回终点=起点
 * 返回 { ex, ey, deg, len, ux, uy }
 */
export function snapEndpoint(sx, sy, fx, fy, stepDeg, minLen = 0.45) {
  const dx = fx - sx, dy = fy - sy;
  const raw = Math.hypot(dx, dy);
  if (raw < minLen) return { ex: sx, ey: sy, deg: 0, len: 0, ux: 0, uy: 0 };
  const { ux, uy, deg } = snapDirection(dx, dy, stepDeg);
  // 沿吸附方向投影出长度，再取最近的格心
  const proj = dx * ux + dy * uy;
  const t = Math.max(minLen, proj);
  let ex = Math.round(sx + ux * t);
  let ey = Math.round(sy + uy * t);
  ex = Math.max(0, Math.min(GRID - 1, ex));
  ey = Math.max(0, Math.min(GRID - 1, ey));
  // 用实际端点重算角度（格心对齐后会有 1~3° 偏差，读数以实际为准）
  const adx = ex - sx, ady = ey - sy;
  const len = Math.hypot(adx, ady);
  const adeg = len > 1e-6 ? (Math.atan2(ady, adx) * 180) / Math.PI : deg;
  return { ex, ey, deg: Math.round(adeg * 10) / 10, len, ux: adx / (len || 1), uy: ady / (len || 1) };
}

/**
 * 把栅格里的线段转成 4 连通（上下左右相邻）的格子序列，避免斜线只在对角相接而“断路”。
 * 斜向每走一步时交替优先 x / y，让阶梯保持对称。
 * 返回 [[x,y],...]（含起点与终点，不含重复格）
 */
export function rasterizeLine(x0, y0, x1, y1) {
  const out = [[x0, y0]];
  let cx = x0, cy = y0;
  let guard = 0;
  while ((cx !== x1 || cy !== y1) && guard++ < GRID * 8) {
    const dx = x1 - cx, dy = y1 - cy;
    if (dx !== 0 && dy !== 0) {
      // 斜向：交替优先，避免出现长斜边
      if (((cx + cy) & 1) === 0) { if (Math.abs(dx) >= Math.abs(dy)) cx += Math.sign(dx); else cy += Math.sign(dy); }
      else { if (Math.abs(dy) > Math.abs(dx)) cy += Math.sign(dy); else cx += Math.sign(dx); }
    } else if (dx !== 0) cx += Math.sign(dx);
    else cy += Math.sign(dy);
    cx = Math.max(0, Math.min(GRID - 1, cx));
    cy = Math.max(0, Math.min(GRID - 1, cy));
    const prev = out[out.length - 1];
    if (prev[0] !== cx || prev[1] !== cy) out.push([cx, cy]);
    // 越界保护：如果被夹住导致死循环
    if (guard > GRID * 6) break;
  }
  return out;
}

/** 把 opts.elev（true/false/数值）规整成 0..ELEV.levels 的高度级别（true → 1 级，兼容旧调用） */
export function normElev(elev) {
  if (elev === true) return 1;
  if (elev === false || elev === undefined || elev === null) return 0;
  const n = elev | 0;
  return Math.max(0, Math.min(ELEV.levels, n));
}

/** 估算一条路线（格子序列）的可行性与费用；不修改城市 */
export function evaluateRoute(city, cells, type, opts = {}) {
  const def = ROAD_DEF[type];
  const elev = normElev(opts.elev);
  const segValid = [];
  let cost = 0, add = 0, upgrade = 0, blocked = 0;
  const old = [];
  for (const [x, y] of cells) {
    const i = y * GRID + x;
    let ok = true, c = 0;
    if (city.terrain[i] === 2 && !elev) { ok = false; blocked++; }
    else if (city.facType[i] !== 0 && city.road[i] === 0) { ok = false; blocked++; }
    else {
      const cur = city.road[i];
      const curElev = city.roadElev ? (city.roadElev[i] | 0) : 0;
      if (cur === 0) { c = roadElevCost(type, elev); add++; }
      else if (cur !== type || curElev !== elev) {
        const oldC = roadElevCost(cur, curElev);
        const diff = roadElevCost(type, elev) - oldC;
        c = Math.round(Math.max(0, diff) * 0.85 + Math.max(0, -diff) * 0.12);
        upgrade++;
      }
    }
    cost += c;
    segValid.push(ok);
  }
  return { cost, add, upgrade, blocked, segValid, affordable: cost <= city.money || city.freeMode, elev };
}

/** 批量施工：对路线上的格子按顺序 setRoad；返回统计（不负责撤销快照，由调用方处理） */
export function commitRoute(city, cells, type, opts = {}) {
  let changed = 0, added = 0, upgraded = 0, cost = 0, failed = 0, reason = '';
  for (const [x, y] of cells) {
    const r = city.setRoad(x, y, type, opts);
    if (r.ok) {
      changed++;
      cost += r.cost || 0;
      if (r.action === 'add') added++;
      else if (r.action === 'upgrade') upgraded++;
    } else if (r.reason) { failed++; reason = r.reason; }
  }
  return { changed, added, upgraded, cost, failed, reason };
}

// ============================================================================
// 弯道：圆弧几何与栅格化
//   bulge（矢高比）= 带符号的 弧中点到弦的垂直距离 / 弦长，范围 [-0.48, 0.48]；
//   正值向 A→B 方向的“左法线”（在格坐标 x 右、y 下的平面上）弯曲。0 = 直线。
// ============================================================================

/** 圆弧采样（格坐标，含首尾点）。bulge≈0 时退化为直线采样 */
export function arcPoints(ax, ay, bx, by, bulge, samples) {
  const dx = bx - ax, dy = by - ay;
  const c = Math.hypot(dx, dy);
  const n = Math.max(2, samples | 0);
  const out = [];
  if (c < 1e-6 || Math.abs(bulge) < 1e-4) {
    for (let k = 0; k <= n; k++) { const t = k / n; out.push({ x: ax + dx * t, y: ay + dy * t }); }
    return out;
  }
  const b = Math.max(-0.48, Math.min(0.48, bulge));
  const s = b * c;                      // 矢高（带符号）
  const nx = -dy / c, ny = dx / c;      // 弦的左法线
  const mx = (ax + bx) / 2, my = (ay + by) / 2;
  const R = (c * c / 4 + s * s) / (2 * Math.abs(s));
  const h = R - Math.abs(s);            // 圆心到弦的距离
  const sign = s > 0 ? 1 : -1;
  const ox = mx - nx * sign * h, oy = my - ny * sign * h;
  const t1 = Math.atan2(ay - oy, ax - ox);
  const t2 = Math.atan2(by - oy, bx - ox);
  let dt = t2 - t1;
  while (dt > Math.PI) dt -= Math.PI * 2;
  while (dt < -Math.PI) dt += Math.PI * 2;
  // 校验弧中点是否落在矢高 s 一侧；若落在另一侧则走大弧
  const midT = t1 + dt / 2;
  const qx = ox + Math.cos(midT) * R, qy = oy + Math.sin(midT) * R;
  if (((qx - mx) * nx + (qy - my) * ny) * s < 0) dt = dt > 0 ? dt - Math.PI * 2 : dt + Math.PI * 2;
  for (let k = 0; k <= n; k++) {
    const t = t1 + dt * (k / n);
    out.push({ x: ox + Math.cos(t) * R, y: oy + Math.sin(t) * R });
  }
  return out;
}

/** 圆弧栅格化：沿弧采样并 4 连通连接为格子序列（模拟层使用） */
export function arcCells(ax, ay, bx, by, bulge) {
  if (Math.abs(bulge) < 1e-3) return rasterizeLine(ax, ay, bx, by);
  const len = Math.hypot(bx - ax, by - ay);
  if (len < 0.6) return rasterizeLine(ax, ay, bx, by);
  const pts = arcPoints(ax, ay, bx, by, bulge, Math.max(6, Math.ceil(len * 2.2)));
  const cl = (v) => Math.max(0, Math.min(GRID - 1, v));
  const cells = [];
  let px = cl(Math.round(pts[0].x)), py = cl(Math.round(pts[0].y));
  cells.push([px, py]);
  for (let k = 1; k < pts.length; k++) {
    const nx2 = cl(Math.round(pts[k].x)), ny2 = cl(Math.round(pts[k].y));
    if (nx2 === px && ny2 === py) continue;
    const seg = rasterizeLine(px, py, nx2, ny2);
    for (let q = 1; q < seg.length; q++) {
      const p = seg[q];
      const last = cells[cells.length - 1];
      if (p[0] !== last[0] || p[1] !== last[1]) cells.push(p);
    }
    px = nx2; py = ny2;
  }
  return cells;
}

/** 依据弦中点与鼠标位置计算矢高比（拖拽弯曲阶段用）：垂直距离 / 弦长，夹紧到 ±0.48 */
export function bulgeFromPointer(ax, ay, bx, by, mx, my) {
  const dx = bx - ax, dy = by - ay;
  const c = Math.hypot(dx, dy);
  if (c < 1e-6) return 0;
  const d = ((mx - ax) * (-dy) + (my - ay) * dx) / (c * c);
  return Math.max(-0.48, Math.min(0.48, d));
}

// ============================================================================
// 自由角度矢量道路（任意角度画线）
//   旧的 snapEndpoint 会把终点圆整到格心（roads 只能走格点 → 45° 路在渲染上是阶梯格）；
//   这里新增 freeEndpoint：保留浮点坐标，配合“连续带状网格”渲染，可画任意角度的直线/弧线。
// ============================================================================

/** 自由角度端点：不圆整到格心，返回浮点终点坐标（夹在地图内） */
export function freeEndpoint(sx, sy, fx, fy, stepDeg, minLen = 0.45) {
  const dx = fx - sx, dy = fy - sy;
  const raw = Math.hypot(dx, dy);
  if (raw < minLen) return { ex: sx, ey: sy, deg: 0, len: 0, ux: 0, uy: 0 };
  const { ux, uy, deg } = snapDirection(dx, dy, stepDeg);
  // 沿吸附方向投影出长度（这样鼠标拉多长、路就多长，而不是被“吸”到最近的格心）
  let proj = dx * ux + dy * uy;
  if (proj < minLen) proj = minLen;
  let ex = sx + ux * proj, ey = sy + uy * proj;
  ex = Math.max(0, Math.min(GRID - 1, ex));
  ey = Math.max(0, Math.min(GRID - 1, ey));
  const adx = ex - sx, ady = ey - sy;
  const len = Math.hypot(adx, ady);
  if (len < 1e-6) return { ex: sx, ey: sy, deg: 0, len: 0, ux: 0, uy: 0 };
  const adeg = (Math.atan2(ady, adx) * 180) / Math.PI;
  return { ex, ey, deg: Math.round(adeg * 10) / 10, len, ux: adx / len, uy: ady / len };
}

/**
 * 把任意折线（格坐标浮点）栅格化为「4 连通」的格子序列——只给模拟层用（图/流量/地块），
 * 渲染层不消费它（渲染直接画矢量带状网格，所以不会出现阶梯）。
 * 做法：沿折线取点 → 圆整到格 → 相邻点用 rasterizeLine 补齐 4 连通，保证图不“断”。
 */
export function polylineCells(pts) {
  if (!pts || pts.length === 0) return [];
  const cl = (v) => Math.max(0, Math.min(GRID - 1, Math.round(v)));
  let px = cl(pts[0].x), py = cl(pts[0].y);
  const cells = [[px, py]];
  for (let k = 1; k < pts.length; k++) {
    const nx = cl(pts[k].x), ny = cl(pts[k].y);
    if (nx === px && ny === py) continue;
    const seg = rasterizeLine(px, py, nx, ny);
    for (let q = 1; q < seg.length; q++) {
      const p = seg[q];
      const last = cells[cells.length - 1];
      if (p[0] !== last[0] || p[1] !== last[1]) cells.push(p);
    }
    px = nx; py = ny;
  }
  return cells;
}

/** 折线长度（格） */
export function polylineLength(pts) {
  let len = 0;
  for (let k = 1; k < pts.length; k++) len += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
  return len;
}

/**
 * 把折线裁到地图内（保留浮点）：越界部分沿边界截断。
 * 用于拖拽时指针拖出地图外——路不会突然消失，而是在边缘收住。
 */
export function clampPolyline(pts) {
  const out = [];
  for (const p of pts) {
    out.push({ x: Math.max(0, Math.min(GRID - 1, p.x)), y: Math.max(0, Math.min(GRID - 1, p.y)) });
  }
  return out;
}

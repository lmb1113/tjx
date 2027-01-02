// 路网绘制工具：角度吸附、线段栅格化（4 连通阶梯）、费用预估、批量施工
// 纯函数，不依赖 DOM / 渲染，便于单测。
import { GRID, CELL, ROAD_DEF, ELEV, roadElevCost, isTrackRoad, GRADE, maxRampDeg } from './constants.js';
import { planRoadCell, routeAxes, rampConflict, layerElevOn } from './overpass.js';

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

/** 不可建原因码（供预览高亮、读数面板与测试共用） */
export const ROUTE_REASON = {
  WATER: 'water',       // 水域（需高架桥）
  FACILITY: 'facility', // 设施占用
  UNOWNED: 'unowned',   // 未购买地块
  MONEY: 'money',       // 资金不足
  SHORT: 'short',       // 路线过短
  TRACK: 'track',       // 该格已有轨道（轨道与道路不重叠）
  ROAD: 'road',         // 该格已有道路（轨道不能压道路）
  OVERLAP: 'overlap',   // 该格已有同向道路 / 高架（道路不能覆盖，只能垂直交叉或高架跨过）
  STEEP: 'steep',       // 高架坡道过陡：与相邻格高差超过 ELEV.maxStep 级（默认 1 级 ≈ 21°）
};

/** 原因码 → 中文提示 */
export function reasonText(reason) {
  return {
    water: '水域（需高架）',
    facility: '设施占用',
    unowned: '未购买地块',
    money: '资金不足',
    short: '路线过短',
    track: '已有轨道（轨道与道路不重叠）',
    road: '已有道路（轨道不能压道路）',
    overlap: '已有道路（不能覆盖；可垂直交叉或高架跨过）',
    steep: `坡道过陡（相邻高差最多 ${ELEV.maxStep | 0} 级 ≈ ${maxRampDeg()}°）`,
  }[reason] || '';
}

/** 评估结果里的逐格原因汇总成一句话（按类型计数），无问题返回 '' */
export function routeErrorSummary(ev) {
  if (!ev) return '';
  const parts = [];
  const c = ev.counts || {};
  if (c.water) parts.push(`${c.water} 格水域（需高架桥）`);
  if (c.facility) parts.push(`${c.facility} 格设施占用`);
  if (c.track) parts.push(`${c.track} 格已有轨道`);
  if (c.road) parts.push(`${c.road} 格已有道路`);
  if (c.overlap) parts.push(`${c.overlap} 格已有同向道路（不能覆盖）`);
  if (c.steep) parts.push(`${c.steep} 格坡道过陡（相邻高差最多 ${ELEV.maxStep | 0} 级 ≈ ${maxRampDeg()}°）`);
  if (c.unowned) parts.push(`${c.unowned} 格未购买地块`);
  if (ev.blocked && !parts.length) parts.push(`${ev.blocked} 格不可建`);
  if (c.money) parts.push('资金不足');
  return parts.join(' · ');
}

/**
 * 估算一条路线（格子序列）的可行性与费用；不修改城市。
 * 逐格给出 ok 与不可建原因码（reasons[j] = '' 或 ROUTE_REASON.*），
 * counts 按原因计数，便于预览着色与错误提示。
 */
export function evaluateRoute(city, cells, type, opts = {}) {
  const elev = normElev(opts.elev);
  const segValid = [];
  const reasons = [];
  const counts = { water: 0, facility: 0, unowned: 0, money: 0, track: 0, road: 0, overlap: 0, steep: 0 };
  let cost = 0, add = 0, upgrade = 0, blocked = 0;
  // 纵坡预估（不改城市）：按路线自然地形跑一遍与正式求解同规则的简化纵剖面
  //   （平滑 + 向地形松弛 + 相邻纵坡 ≤ maxGrade），再判削填与隧道：
  //   挖方 > cutMax → 隧道；隧道格相邻、挖方 > tunnelMinCut 的深挖格并入隧道段。
  //   只做估算（不写回地形），用于读数条提示「削填 N 格 / 隧道 M 格」并在费用里计入隧道造价
  let cutN = 0, fillN = 0, tunN = 0, extraCost = 0;
  if (!elev) {
    const G = GRADE.maxGrade;
    const nC = cells.length;
    const nat = cells.map(([x, y]) => (city.hgt[y * GRID + x] || 0));
    const yv = nat.slice();
    const z = new Float32Array(nC);
    const rIdx = new Int32Array(GRID * GRID).fill(-1);
    for (let k = 0; k < nC; k++) rIdx[cells[k][1] * GRID + cells[k][0]] = k;
    // 路线相邻关系（4 邻）：同一格被重复列出时取首次
    const adj = [];
    for (let k = 0; k < nC; k++) {
      const x = cells[k][0], y = cells[k][1];
      const a = [];
      if (x > 0 && rIdx[y * GRID + x - 1] >= 0 && rIdx[y * GRID + x - 1] !== k) a.push(rIdx[y * GRID + x - 1]);
      if (x < GRID - 1 && rIdx[y * GRID + x + 1] >= 0 && rIdx[y * GRID + x + 1] !== k) a.push(rIdx[y * GRID + x + 1]);
      if (y > 0 && rIdx[(y - 1) * GRID + x] >= 0 && rIdx[(y - 1) * GRID + x] !== k) a.push(rIdx[(y - 1) * GRID + x]);
      if (y < GRID - 1 && rIdx[(y + 1) * GRID + x] >= 0 && rIdx[(y + 1) * GRID + x] !== k) a.push(rIdx[(y + 1) * GRID + x]);
      adj.push(a);
    }
    for (let k = 0; k < nC; k++) rIdx[cells[k][1] * GRID + cells[k][0]] = -1;
    const sm = GRADE.smooth != null ? GRADE.smooth : 0.35;
    const rel = GRADE.relax != null ? GRADE.relax : 0.04;
    const itN = Math.min(120, (GRADE.iters | 0) || 120);
    for (let it = 0; it < itN; it++) {
      if (sm > 0) {
        for (let k = 0; k < nC; k++) {
          const a = adj[k]; if (!a.length) { z[k] = yv[k]; continue; }
          let s = 0; for (let q = 0; q < a.length; q++) s += yv[a[q]];
          z[k] = yv[k] + sm * (s / a.length - yv[k]);
        }
        for (let k = 0; k < nC; k++) yv[k] = z[k];
      }
      for (let k = 0; k < nC; k++) yv[k] += rel * (nat[k] - yv[k]);
      for (let pass = 0; pass < 2; pass++) {
        for (let k = 0; k < nC; k++) { const a = adj[k]; for (let q = 0; q < a.length; q++) { const j = a[q]; const d = yv[k] - yv[j]; if (d > G) yv[k] = yv[j] + G; else if (d < -G) yv[k] = yv[j] - G; } }
        for (let k = nC - 1; k >= 0; k--) { const a = adj[k]; for (let q = 0; q < a.length; q++) { const j = a[q]; const d = yv[k] - yv[j]; if (d > G) yv[k] = yv[j] + G; else if (d < -G) yv[k] = yv[j] - G; } }
      }
    }
    const tun = new Uint8Array(nC);
    for (let k = 0; k < nC; k++) {
      const [x, y] = cells[k];
      if (city.terrain[y * GRID + x] === 2) continue;
      if (nat[k] - yv[k] > GRADE.cutMax) tun[k] = 1;
    }
    if (GRADE.tunnelMinCut > 0) {
      const q = []; for (let k = 0; k < nC; k++) if (tun[k]) q.push(k);
      let qh = 0;
      while (qh < q.length) {
        const k = q[qh++]; const a = adj[k];
        for (let t = 0; t < a.length; t++) {
          const j = a[t];
          if (tun[j]) continue;
          if (nat[j] - yv[j] <= GRADE.tunnelMinCut) continue;
          tun[j] = 1; q.push(j);
        }
      }
    }
    for (let k = 0; k < nC; k++) {
      const [x, y] = cells[k];
      const i = y * GRID + x;
      if (city.terrain[i] === 2) continue;
      const cut = nat[k] - yv[k];
      if (tun[k]) {
        tunN++; extraCost += GRADE.tunnelCost;
        // 已存在且已是隧道的格不重复计费
        if (city.road[i] && city.roadTunnel && city.roadTunnel[i]) extraCost -= GRADE.tunnelCost;
      } else if (cut > 0.05) cutN++;
      else if (cut < -0.05) fillN++;
    }
  }
  // 路线逐格走向（0 沿 x / 1 沿 z / -1 转弯或单格）
  const axes = routeAxes(cells);
  // 坡度检查用的「邻格级别查询」：路线内部未施工的格按本次规划的 elev 算（模拟整条路线一起建成），
  // 路线外（已有路网）按实际层高；被本路垂直跨过的地面格（planRoadCell → 'over'）视作同高（会变成双层桥面）。
  const routeElev = new Map();
  for (let k = 0; k < cells.length; k++) { const ci0 = cells[k][1] * GRID + cells[k][0]; if (!routeElev.has(ci0)) routeElev.set(ci0, elev); }
  const elevAt = (j, ax) => {
    if (routeElev.has(j)) {
      // 路线内：新铺的高架（普通/桥面）按本次高度；若邻格是「被本路垂直跨过的旧地面路」→ 视作同高（施工后会成双层桥面，不阻挡本格）
      if (layerElevOn(city, j, ax) === 0) {
        const pj = planRoadCell(city, j, type, routeElev.get(j), ax);
        if (pj.action === 'over') return routeElev.get(j);
      }
      return routeElev.get(j);
    }
    return layerElevOn(city, j, ax);
  };
  for (let ci = 0; ci < cells.length; ci++) {
    const [x, y] = cells[ci];
    const i = y * GRID + x;
    let ok = true, c = 0, why = '';
    const owned = city._mapOwned ? city._mapOwned(i) : true;
    if (city.terrain[i] === 2 && !elev) { ok = false; why = ROUTE_REASON.WATER; }
    else if (city.facType[i] !== 0 && city.road[i] === 0) { ok = false; why = ROUTE_REASON.FACILITY; }
    else if (!owned) { ok = false; why = ROUTE_REASON.UNOWNED; }
    else if (city.road[i] && isTrackRoad(city.road[i]) !== isTrackRoad(type)) {
      // 轨道与普通道路不能重叠：轨道上修路 / 道路上铺轨 都被拒绝
      ok = false; why = isTrackRoad(type) ? ROUTE_REASON.ROAD : ROUTE_REASON.TRACK;
    }
    if (ok) {
      // 统一走 planRoadCell：与 setRoad 完全一致（禁止覆盖 / 垂直交叉成路口 / 高架自动跨过成双层 / 原地改高度）
      const plan = planRoadCell(city, i, type, elev, axes[ci]);
      // 高架坡道坡度：与相邻格高差超过 ELEV.maxStep 级 → 坡道过陡，不能建（与 setRoad 同一套 rampConflict）
      const steep = plan.ok ? rampConflict(city, i, type, elev, axes[ci], plan, elevAt) : '';
      if (steep) { ok = false; why = ROUTE_REASON.STEEP; }
      else if (plan.action === 'blocked') { ok = false; why = ROUTE_REASON.OVERLAP; }
      else if (plan.action === 'add') { c = plan.cost; add++; }
      else if (plan.action === 'relevel') { c = plan.cost; upgrade++; }
      else if (plan.action === 'over' || plan.action === 'under') { c = plan.cost; add++; }
      // 'junction' / 'none'：不改旧路、不收费（垂直交叉成路口 / 已存在）
    }
    if (!ok) { blocked++; counts[why] = (counts[why] || 0) + 1; reasons.push(why); segValid.push(false); continue; }
    cost += c;
    segValid.push(true);
    reasons.push('');
  }
  cost += extraCost;
  return {
    cost, add, upgrade, blocked, segValid, reasons, counts,
    affordable: cost <= city.money || city.freeMode, elev,
    cut: cutN, fill: fillN, tunnel: tunN, tunnelCost: extraCost,
    error: routeErrorSummary({ blocked, counts }),
  };
}

/**
 * 批量施工：对路线上的格子按顺序 setRoad；返回统计（不负责撤销快照，由调用方处理）。
 * changedCells 记录「本次真正改动过（新增/升级/改高度）」的格子 —— 调用方只给这些格登记笔画，
 * 已存在且同型同级（setRoad 返回 ok:false 且无 reason）的旧格不重复登记，避免同一条路被叠画/重复铺。
 */
export function commitRoute(city, cells, type, opts = {}) {
  let changed = 0, added = 0, upgraded = 0, cost = 0, failed = 0, reason = '';
  const changedCells = [];
  // 逐格走向：与 evaluateRoute 同一套（0 沿 x / 1 沿 z / -1 转弯或单格）→ setRoad 决定平面交叉 / 跨线桥
  const axes = routeAxes(cells);
  for (let ci = 0; ci < cells.length; ci++) {
    const [x, y] = cells[ci];
    const r = city.setRoad(x, y, type, axes[ci] >= 0 ? { ...opts, axis: axes[ci] } : opts);
    if (r.ok) {
      // 'junction'：只把交叉格接通成路口，不产生新路、不登记笔画、不计「新增/升级」
      if (r.action === 'junction') continue;
      changed++;
      changedCells.push([x, y]);
      cost += r.cost || 0;
      if (r.action === 'add' || r.action === 'over' || r.action === 'under') added++;
      else if (r.action === 'relevel') upgraded++;
      else if (r.action === 'upgrade') upgraded++;
    } else if (r.reason) { failed++; reason = r.reason; }
  }
  return { changed, added, upgraded, cost, failed, reason, changedCells };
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
 * 做法：沿折线按 0.1 格密集采样 → 圆整到格 → 相邻采样点之间用 rasterizeLine 补齐 4 连通，保证图不“断”。
 * 注意必须「沿真实折线密集采样」而不是只把端点圆整后连线：后者得到的阶梯格与直线实际
 * 经过的格子不一致（斜线中段会错开一格），渲染层按「段中点所在格是否在册」裁笔画时就会
 * 把一条连续斜路误切成两段、端头错位凸出（用户报「凭空多出来一截」）。
 */
export function polylineCells(pts) {
  if (!pts || pts.length === 0) return [];
  const cl = (v) => Math.max(0, Math.min(GRID - 1, Math.round(v)));
  const cells = [];
  const push = (x, y) => {
    const last = cells[cells.length - 1];
    if (last && last[0] === x && last[1] === y) return;
    cells.push([x, y]);
  };
  let px = cl(pts[0].x), py = cl(pts[0].y);
  push(px, py);
  for (let k = 1; k < pts.length; k++) {
    const ax = pts[k - 1].x, ay = pts[k - 1].y, bx = pts[k].x, by = pts[k].y;
    const len = Math.hypot(bx - ax, by - ay);
    const n = Math.max(1, Math.ceil(len * 10)); // 0.1 格步长：直线经过的每一格都会被采到
    for (let q = 1; q <= n; q++) {
      const t = q / n;
      const nx = cl(ax + (bx - ax) * t), ny = cl(ay + (by - ay) * t);
      if (nx === px && ny === py) continue;
      const seg = rasterizeLine(px, py, nx, ny);
      for (let j = 1; j < seg.length; j++) push(seg[j][0], seg[j][1]);
      px = nx; py = ny;
    }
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


// ============================================================================
// 路网吸附与对齐（参考《城市：天际线》的节点连接 / 角度与长度吸附）
//   吸附目标优先级：路口 / 端点 / 拐角（节点类） > 直线路段 > 曲线笔画采样点
//   返回的是格坐标（整数格心）或笔画采样点（浮点），供拖拽时把起点/终点“吸”上去。
// ============================================================================

/** 某道路格的拓扑类型：endpoint（端点）/ junction（路口 ≥3 臂）/ corner（弯角）/ straight（直行） */
export function roadCellKind(city, cell) {
  if (!(cell >= 0 && cell < GRID * GRID)) return null;
  if (!city.road[cell]) return null;
  if (isTrackRoad(city.road[cell])) return null; // 轨道格不是普通道路节点（不参与修路吸附）
  const m = city.roadMask ? city.roadMask[cell] : 0;
  const bits = (m & 1 ? 1 : 0) + (m & 2 ? 1 : 0) + (m & 4 ? 1 : 0) + (m & 8 ? 1 : 0);
  if (bits <= 1) return 'endpoint';
  if (bits >= 3) return 'junction';
  // 直行：N+S (1+4=5) 或 E+W (2+8=10)
  if (m === 5 || m === 10) return 'straight';
  return 'corner';
}

/** 节点类（优先吸附的目标）：端点 / 路口 / 拐角 */
export function isRoadNode(city, cell) {
  const k = roadCellKind(city, cell);
  return k === 'endpoint' || k === 'junction' || k === 'corner';
}

/**
 * 在 (fx,fy) 附近半径 radius（格）内找可吸附的道路目标。
 *   opts.nodesOnly：只在节点类目标里找（起笔/落笔接路用）
 *   opts.includeStroke：是否把曲线笔画采样点也当作吸附目标（默认 true）
 * 返回 { hit, x, y, cell, kind, dist }（未命中 hit=false）
 */
export function snapToRoadNet(city, fx, fy, radius = 2.2, opts = {}) {
  const R = Math.max(0.5, radius);
  const nodesOnly = !!opts.nodesOnly;
  const includeStroke = opts.includeStroke !== false;
  const x0 = Math.max(0, Math.floor(fx - R)), x1 = Math.min(GRID - 1, Math.ceil(fx + R));
  const y0 = Math.max(0, Math.floor(fy - R)), y1 = Math.min(GRID - 1, Math.ceil(fy + R));
  const owned = city._mapOwned ? (i) => city._mapOwned(i) : () => true;
  let bestNode = null;   // 节点类（端点/路口/拐角）与曲线点：优先
  let bestStraight = null;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = y * GRID + x;
      if (!city.road[i] || !owned(i)) continue;
      const kind = roadCellKind(city, i);
      if (!kind) continue; // 轨道格不参与普通道路的吸附
      const d = Math.hypot(x - fx, y - fy);
      if (d > R) continue;
      if (kind === 'straight') {
        if (!bestStraight || d < bestStraight.dist) bestStraight = { hit: true, x, y, cell: i, kind, dist: d };
      } else {
        // 节点类权重：路口略优先于端点/拐角（更容易接进主干）
        const w = d - (kind === 'junction' ? 0.25 : 0);
        if (!bestNode || w < bestNode.w) bestNode = { hit: true, x, y, cell: i, kind, dist: d, w };
      }
    }
  }
  if (includeStroke && city.roadStrokes && city.roadStrokes.length) {
    for (const st of city.roadStrokes) {
      for (let k = 0; k < st.p.length; k += 1) {
        const p = st.p[k];
        const d = Math.hypot(p[0] - fx, p[1] - fy);
        if (d > R) continue;
        if (!bestNode || d < bestNode.w) {
          const gx = Math.max(0, Math.min(GRID - 1, Math.round(p[0])));
          const gy = Math.max(0, Math.min(GRID - 1, Math.round(p[1])));
          bestNode = { hit: true, x: p[0], y: p[1], cell: gy * GRID + gx, kind: 'stroke', dist: d, w: d };
        }
      }
    }
  }
  if (bestNode) return { hit: true, x: bestNode.x, y: bestNode.y, cell: bestNode.cell, kind: bestNode.kind, dist: bestNode.dist };
  if (nodesOnly || !bestStraight) return { hit: false };
  return bestStraight;
}

/** 长度吸附：把长度 t（格）吸到 step 的整数倍（step<=0 不吸） */
export function snapLength(t, step) {
  if (!(step > 0)) return t;
  const v = Math.round(t / step) * step;
  return v < step ? step : v;
}

/** 平行 / 垂直吸附：把方向吸附到参考方向（refDeg）的平行或垂直方向（最近者） */
export function snapToAlign(dx, dy, refDeg, stepDeg = 0) {
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return { ux: 1, uy: 0, deg: 0 };
  const raw = (Math.atan2(dy, dx) * 180) / Math.PI;
  let ref = ((refDeg % 180) + 180) % 180;
  // 候选：与参考方向平行（±ref）或垂直（ref±90）
  const cands = [ref, ref + 90, ref - 90, ref + 180];
  let best = raw, bd = 1e9;
  for (const c of cands) {
    for (const off of [-360, 0, 360]) {
      const a = c + off;
      const d = Math.abs(a - raw);
      if (d < bd) { bd = d; best = a; }
    }
  }
  let deg = best;
  if (stepDeg > 0) deg = Math.round(deg / stepDeg) * stepDeg;
  while (deg > 180) deg -= 360;
  while (deg <= -180) deg += 360;
  const rad = (deg * Math.PI) / 180;
  return { ux: Math.cos(rad), uy: Math.sin(rad), deg };
}

/** 附近连接道路的参考方向（度）：取 (fx,fy) 附近道路的走向（直行/端点的路臂方向）；没有返回 null */
export function nearbyRoadDirection(city, fx, fy, radius = 3) {
  const x0 = Math.max(0, Math.floor(fx - radius)), x1 = Math.min(GRID - 1, Math.ceil(fx + radius));
  const y0 = Math.max(0, Math.floor(fy - radius)), y1 = Math.min(GRID - 1, Math.ceil(fy + radius));
  let bx = -1, by = -1, bd = 1e9;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const i = y * GRID + x;
    if (!city.road[i]) continue;
    const d = Math.hypot(x - fx, y - fy);
    if (d < bd) { bd = d; bx = x; by = y; }
  }
  if (bx < 0) return null;
  const m = city.roadMask[by * GRID + bx] || 0;
  // 优先用长臂（直行方向）；否则取某一条臂的方向
  const arms = [];
  if (m & 1) arms.push(-90); if (m & 2) arms.push(0); if (m & 4) arms.push(90); if (m & 8) arms.push(180);
  if (!arms.length) return null;
  if (arms.length >= 2) {
    // 对向成对 → 直行方向取第一个（0 或 90 等）
    for (let k = 0; k < arms.length; k++) {
      const opp = ((arms[k] + 180) % 360 + 360) % 360;
      if (arms.some((a) => ((a % 360) + 360) % 360 === opp)) return arms[k];
    }
  }
  return arms[0];
}

/**
 * 规划一次「节点移动」：把 (x,y) 处道路节点挪到 (nx,ny)，把原来连着的每条路臂用直线重连过来，
 * 不修改城市。返回 { ok, reason, type, arms, reconnect:[[x,y]...], remove:[[x,y]], target:[nx,ny], cells }
 *   - reconnect：需要新铺的格（不含目标格本身；按 4 连通直线栅格化，跳过已有道路格）
 *   - cells：本次移动涉及的全部格子（旧节点 + 目标格 + reconnect），供预览高亮
 *   - 任一重连格被设施占用 / 水域（未高架）/ 未购买 → ok=false 并给出原因（预览可提前变红）
 */
export function planNodeMove(city, x, y, nx, ny, opts = {}) {
  if (!city.inb(x, y) || !city.inb(nx, ny)) return { ok: false, reason: '超出地图' };
  const i = y * GRID + x, j = ny * GRID + nx;
  if (!city.road[i]) return { ok: false, reason: '这里不是道路节点' };
  if (i === j) return { ok: true, same: true, type: city.road[i], arms: [], reconnect: [], remove: [], target: [nx, ny], cells: [[x, y]] };
  const elev = opts.elev || 0;
  if (city.facType[j] !== 0 && city.road[j] === 0) return { ok: false, reason: '目标格被设施占用' };
  if (city.terrain[j] === 2 && !elev) return { ok: false, reason: '目标格在水域上（可先升为高架）' };
  if (city._mapOwned && !city._mapOwned(j)) return { ok: false, reason: '目标格尚未购买' };
  const type = city.road[i];
  const m = city.roadMask[i] || 0;
  const arms = [];
  if (m & 1) arms.push([x, y - 1]);
  if (m & 2) arms.push([x + 1, y]);
  if (m & 4) arms.push([x, y + 1]);
  if (m & 8) arms.push([x - 1, y]);
  const seen = new Set();
  const reconnect = [];
  for (const [ax, ay] of arms) {
    const seg = rasterizeLine(ax, ay, nx, ny);
    for (let k = 1; k < seg.length - 1; k++) {
      const [sx, sy] = seg[k];
      const si = sy * GRID + sx;
      if (si === i || si === j || seen.has(si)) continue;
      seen.add(si);
      if (city.road[si]) continue; // 穿越已有道路：直接连通，不重复铺
      if (city.facType[si] !== 0) return { ok: false, reason: '重连路径被设施占用' };
      if (city.terrain[si] === 2 && !elev) return { ok: false, reason: '重连路径经过水域（可先升高架）' };
      if (city._mapOwned && !city._mapOwned(si)) return { ok: false, reason: '重连路径经过未购买地块' };
      reconnect.push([sx, sy]);
    }
  }
  const cells = [[x, y], [nx, ny], ...reconnect];
  return { ok: true, type, arms, reconnect, remove: [[x, y]], target: [nx, ny], cells };
}

// ============================================================================
// 路网绘制 · 方向与吸附纯逻辑（参考《城市：天际线 2》的修路手感）
//   1) 平行 / 垂直 / 辅助方向对齐：不依赖格坐标路臂 → 任意角度道路（笔画）也能对齐
//   2) 几何吸附：起笔吸到附近道路段的端点 / 拐角 / 路口 / 曲线采样点，落笔吸到附近已有道路
//   3) 角度吸附（0/15/45/90）+ 辅助方向
//   4) 长度吸附：把「路线总长」吸到 4 / 8 格的整数倍（不再只吸终点的直线距离）
// ============================================================================

/** 方向单位向量（度）→ {ux,uy,deg}（deg 折到 (-180,180]） */
function unitOfDeg(deg) {
  let d = deg;
  while (d > 180) d -= 360;
  while (d <= -180) d += 360;
  const rad = (d * Math.PI) / 180;
  return { ux: Math.cos(rad), uy: Math.sin(rad), deg: d };
}

/** 某条路在 (fx,fy) 附近可用的「参考方向」：返回 {deg, from}（deg 为度，方向线无正负）或 null */
function refDirAt(city, fx, fy, radius = 3.5) {
  const R = Math.max(1, radius);
  const x0 = Math.max(0, Math.floor(fx - R)), x1 = Math.min(GRID - 1, Math.ceil(fx + R));
  const y0 = Math.max(0, Math.floor(fy - R)), y1 = Math.min(GRID - 1, Math.ceil(fy + R));
  let best = null, bd = 1e9;
  // 笔画（任意角度 / 曲线）：按「点到线段距离」找最近的线段 → 用该段方向
  //   （直线笔画只有 2 个端点采样，只看采样点距离会漏掉中段）
  for (const st of (city.roadStrokes || [])) {
    const p = st && st.p;
    if (!p || p.length < 2) continue;
    for (let k = 0; k < p.length - 1; k++) {
      const ax = p[k][0], ay = p[k][1], bx = p[k + 1][0], by2 = p[k + 1][1];
      const vx = bx - ax, vy = by2 - ay;
      const l2 = vx * vx + vy * vy;
      if (l2 < 1e-8) continue;
      let t = ((fx - ax) * vx + (fy - ay) * vy) / l2;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(ax + vx * t - fx, ay + vy * t - fy);
      if (d > R || d >= bd) continue;
      bd = d;
      best = { deg: (Math.atan2(vy, vx) * 180) / Math.PI, from: 'stroke' };
    }
  }
  // 斜向 4 连通阶梯路（roadStroke 标记为 1、但 roadStrokes 里没有采样点，如斜向铺的整格路）：
  //   用 2 邻域内这些阶梯格的整体走向（首尾格连线）当方向（45° 阶梯 → 45°）
  {
    const diag = [];
    for (const st of (city.roadStrokes || [])) {
      const cells = st && st.cells;
      if (!cells || cells.length < 3) continue;
      let cx = 0, cy = 0;
      for (const [qx, qy] of cells) { cx += qx; cy += qy; }
      cx /= cells.length; cy /= cells.length;
      const dc = Math.hypot(cx - fx, cy - fy);
      const half = Math.max(4, Math.hypot(cells[cells.length - 1][0] - cells[0][0], cells[cells.length - 1][1] - cells[0][1]) * 0.5);
      if (dc > R + half) continue;
      // 最近的一段阶梯的走向：取两端格连线
      const ax = cells[0][0], ay = cells[0][1], bx = cells[cells.length - 1][0], by2 = cells[cells.length - 1][1];
      if (Math.abs(bx - ax) + Math.abs(by2 - ay) < 2) continue;
      diag.push({ deg: (Math.atan2(by2 - ay, bx - ax) * 180) / Math.PI, d: dc });
    }
    for (const q of diag) if (q.d < bd) { bd = q.d; best = { deg: q.deg, from: 'stroke' }; }
  }
  // 整格路：最近的道路格，按路臂取直行方向
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const i = y * GRID + x;
    if (!city.road[i] || isTrackRoad(city.road[i])) continue;
    const d = Math.hypot(x - fx, y - fy);
    if (d > R || d >= bd) continue;
    // 只有笔画（斜向 / 曲线）登记的路格，其 roadMask 是 4 连通阶梯（斜向相邻格互相不连）→ 没有稳定方向：
    //   跳过它，继续找同笔画里更远的采样点（上面的 stroke 分支已按最近采样点取了切线方向）
    if (city.roadStroke && city.roadStroke[i] && !(city.roadMask[i] & 15)) continue;
    const m = city.roadMask[i] || 0;
    const arms = [];
    if (m & 1) arms.push(-90); if (m & 2) arms.push(0); if (m & 4) arms.push(90); if (m & 8) arms.push(180);
    if (!arms.length) {
      const rr = city.roadRender ? city.roadRender[i] : 0;
      if (rr === 1) arms.push(0); else if (rr === 2) arms.push(90); else continue; // 无路臂的孤立格 / 斜向阶梯格：方向不明 → 跳过
    }
    let deg = arms[0];
    if (arms.length >= 2) {
      for (let k = 0; k < arms.length; k++) {
        const opp = ((arms[k] + 180) % 360 + 360) % 360;
        if (arms.some((a) => ((a % 360) + 360) % 360 === opp)) { deg = arms[k]; break; }
      }
    }
    bd = d;
    best = { deg, from: 'road' };
  }
  // 斜向阶梯路（未登记笔画 / 阶梯格 mask=0）：对半径内的道路格做主轴（PCA）求整体走向
  if (!best) {
    const pts = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * GRID + x;
      if (!city.road[i] || isTrackRoad(city.road[i])) continue;
      if (Math.hypot(x - fx, y - fy) > R + 0.5) continue;
      pts.push([x, y]);
    }
    if (pts.length >= 3) {
      let sx2 = 0, sy2 = 0, sxy = 0, sxx = 0, syy = 0;
      for (const [x, y] of pts) { sx2 += x; sy2 += y; }
      const mx = sx2 / pts.length, my = sy2 / pts.length;
      for (const [x, y] of pts) { const dx = x - mx, dy = y - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
      const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy); // 主轴角度（rad）
      const deg = (ang * 180) / Math.PI;
      const tr = sxx + syy, det = sxx * syy - sxy * sxy;
      const disc = Math.max(0, tr * tr / 4 - det);
      const l1 = tr / 2 + Math.sqrt(disc), l2 = tr / 2 - Math.sqrt(disc);
      if (l1 > 0 && l2 >= 0 && (l1 + 1e-6) / (l2 + 1e-6) > 3) best = { deg, from: 'diag' };
    }
  }
  // 整格斜向路（roadStroke 标记但无采样步长，如 polylineCells 铺出的斜线）：按「roadStroke/cells 登记」找斜线整体走向
  if (!best) {
    for (const st of (city.roadStrokes || [])) {
      const cells = st && st.cells;
      if (!cells || cells.length < 4) continue;
      let sx2 = 0, sy2 = 0, sxy = 0, sxx = 0, syy = 0;
      let near = 0;
      for (const [x, y] of cells) {
        if (Math.hypot(x - fx, y - fy) > R + 3) continue;
        sx2 += x; sy2 += y; near++;
      }
      if (near < 3) continue;
      const mx = sx2 / near, my = sy2 / near;
      for (const [x, y] of cells) {
        if (Math.hypot(x - fx, y - fy) > R + 3) continue;
        const dx = x - mx, dy = y - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
      }
      const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
      const deg = (ang * 180) / Math.PI;
      const tr = sxx + syy, det = sxx * syy - sxy * sxy;
      const disc = Math.max(0, tr * tr / 4 - det);
      const l1 = tr / 2 + Math.sqrt(disc), l2 = tr / 2 - Math.sqrt(disc);
      // 斜向阶梯（单步 45°）λ2 很小；横竖直线 λ2=0 会被上面整格路分支覆盖
      if (l1 > 0 && (l1 + 1e-6) / (l2 + 1e-6) > 3) { best = { deg, from: 'diag' }; break; }
    }
  }
  return best;
}

/**
 * 对齐吸附（全角度）：指针方向 (dx,dy) 若靠近某个「已有路方向」的平行或垂直方向（±tol° 内）→ 吸到该方向；
 * 否则按 stepDeg 兜底（stepDeg>0 才吸；否则保留自由方向）。
 *   opts.tol  ：平行/垂直判定的容差（度，默认 12）
 *   opts.extra：辅助方向数组（度），用于自定义对齐方向（不传则只用附近道路方向）
 * 返回 { ux, uy, deg, aligned, refDeg, refFrom }：aligned=true 表示吸到了平行/垂直/辅助方向
 */
export function alignDirection(city, fx, fy, dx, dy, stepDeg = 0, opts = {}) {
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return { ux: 1, uy: 0, deg: 0, aligned: false, refDeg: null, refFrom: '' };
  const rawDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const tol = opts.tol !== undefined ? opts.tol : 12;
  const cands = [];
  // 附近已有道路的方向（任意角度：斜路 / 曲线笔画）→ 平行 / 垂直都算候选
  const ref = refDirAt(city, fx, fy, opts.radius || 3.5);
  if (ref) {
    cands.push({ deg: ref.deg, from: ref.from });
    cands.push({ deg: ref.deg + 90, from: ref.from });
  }
  if (Array.isArray(opts.extra) && opts.extra.length) {
    for (const e of opts.extra) if (Number.isFinite(e)) { cands.push({ deg: e, from: 'extra' }); cands.push({ deg: e + 90, from: 'extra' }); }
  }
  let pick = null, bd = 1e9;
  for (const c of cands) {
    // 方向线无正负（0° 与 180° 同线）：按 mod 180 比较，最小夹角范围 [0, 90]
    let d = ((c.deg - rawDeg) % 180 + 180) % 180;
    if (d > 90) d = 180 - d;
    if (d < bd) { bd = d; pick = { deg: c.deg, from: c.from }; }
  }
  if (pick && bd <= tol) {
    const u = unitOfDeg(pick.deg);
    return { ...u, aligned: true, refDeg: pick.deg, refFrom: pick.from };
  }
  if (stepDeg > 0) {
    const u = unitOfDeg(Math.round(rawDeg / stepDeg) * stepDeg);
    return { ...u, aligned: false, refDeg: null, refFrom: '' };
  }
  const u = unitOfDeg(rawDeg);
  return { ...u, aligned: false, refDeg: null, refFrom: '' };
}

/**
 * 几何吸附（起笔 / 落笔）：给定指针格坐标 (fx,fy) 与半径：
 *   - 先看最近的点状目标（已有路段的端点 / 拐角 / 路口；曲线路采样点）：{x,y,kind:'endpoint'|'corner'|'junction'|'stroke'}
 *   - 再看最近的道路段（投影到轴线 / 笔画线段）：{x,y,kind:'segment', deg}
 *   - 都没有 → {hit:false}
 */
export function snapGeom(city, fx, fy, radius = 2.2, opts = {}) {
  const R = Math.max(0.5, radius);
  const segOnly = !!opts.segment;
  const includeStroke = opts.includeStroke !== false;
  let bestPt = null, bestSeg = null;
  // 1) 整格路点目标（端点/路口/拐角）——复用 snapToRoadNet 的节点判定与优先级
  if (!segOnly) {
    const sn = snapToRoadNet(city, fx, fy, R, { nodesOnly: true, includeStroke: false });
    if (sn.hit) bestPt = { hit: true, x: sn.x, y: sn.y, kind: sn.kind, dist: Math.hypot(sn.x - fx, sn.y - fy), cell: sn.cell };
  }
  // 2) 曲线 / 直线笔画：最近采样点（点）与最近线段（投影）
  if (includeStroke) {
    for (const st of (city.roadStrokes || [])) {
      const p = st && st.p;
      if (!p || p.length < 2) continue;
      for (let k = 0; k < p.length; k++) {
        const d = Math.hypot(p[k][0] - fx, p[k][1] - fy);
        if (d <= R && (!bestPt || d < bestPt.dist)) {
          bestPt = { hit: true, x: p[k][0], y: p[k][1], kind: 'stroke', dist: d, cell: Math.round(p[k][1]) * GRID + Math.round(p[k][0]) };
        }
      }
      for (let k = 0; k < p.length - 1; k++) {
        const ax = p[k][0], ay = p[k][1], bx = p[k + 1][0], by2 = p[k + 1][1];
        const vx = bx - ax, vy = by2 - ay;
        const l2 = vx * vx + vy * vy;
        if (l2 < 1e-8) continue;
        let t = ((fx - ax) * vx + (fy - ay) * vy) / l2;
        t = Math.max(0, Math.min(1, t));
        const qx = ax + vx * t, qy = ay + vy * t;
        const d = Math.hypot(qx - fx, qy - fy);
        if (d <= R && (!bestSeg || d < bestSeg.dist)) {
          bestSeg = { hit: true, x: qx, y: qy, kind: 'segment', deg: (Math.atan2(vy, vx) * 180) / Math.PI, dist: d };
        }
      }
    }
  }
  // 3) 整格路：把指针投影到最近一条轴线上
  if (opts.segment !== false && !opts.nodesOnly) {
    const x0 = Math.max(0, Math.floor(fx - R)), x1 = Math.min(GRID - 1, Math.ceil(fx + R));
    const y0 = Math.max(0, Math.floor(fy - R)), y1 = Math.min(GRID - 1, Math.ceil(fy + R));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * GRID + x;
      if (!city.road[i] || isTrackRoad(city.road[i])) continue;
      const m = city.roadMask[i] || 0;
      const hz = (m & 2) || (m & 8); const vt = (m & 1) || (m & 4);
      const cand = [];
      if (hz || (!hz && !vt)) cand.push([Math.max(x - 0.5, Math.min(x + 0.5, fx)), y, 0]);
      if (vt) cand.push([x, Math.max(y - 0.5, Math.min(y + 0.5, fy)), 90]);
      for (const [qx, qy, deg] of cand) {
        const d = Math.hypot(qx - fx, qy - fy);
        if (d <= R * 0.75 && (!bestSeg || d < bestSeg.dist)) bestSeg = { hit: true, x: qx, y: qy, kind: 'segment', deg, dist: d };
      }
    }
  }
  if (bestPt) return bestPt;
  if (bestSeg) return bestSeg;
  return { hit: false };
}

/**
 * 长度吸附（沿方向）：把总长 t 吸到 step 的整数倍，返回吸附后的终点。
 */
export function snapLengthPt(sx, sy, ux, uy, t, step) {
  let tt = snapLength(t, step);
  let ex = Math.max(0, Math.min(GRID - 1, sx + ux * tt));
  let ey = Math.max(0, Math.min(GRID - 1, sy + uy * tt));
  return { ex, ey, len: Math.hypot(ex - sx, ey - sy) };
}

/**
 * 曲线弯弧（Curve 模式，K2 手感）：
 *   弦 = 起笔 → 当前指针（指针就是终点本身；不松手继续弯：指针沿弦方向前进 = 拉长直线，指针偏离弦线 = 弯成弧）。
 *   指针到直线「起笔→落笔基准」的垂直距离 = 弓高 → 矢高比（bulge = 弓高 / 弦长，夹在 ±0.48）。
 *   死区：垂直距离小于约 2.2 个世界单位（0.28 格）视为直线（不弯）。
 *   返回 { bulge, ok }：bulge = 0 表示直；> 0 向左弯（网格 y 向下时为正法线侧）。
 *   opts.limit：可选，弦长上限（超过后按上限算，避免贴边拉太长时把弧压平）
 */
export function curveBulge(sx, sy, bx, by, mx, my, minChord = 1.6, opts = {}) {
  const c = Math.hypot(bx - sx, by - sy);
  if (c < minChord) return { bulge: 0, ok: false };
  // 垂距（有符号）：(M - S) 在 A→B 左法线方向的投影；这里直接在指针位置上算
  const dx = bx - sx, dy = by - sy;
  const nx = -dy / c, ny = dx / c;
  const perp = (mx - sx) * nx + (my - sy) * ny; // 有符号垂距（格）
  const dead = 0.28; // 0.28 格 ≈ 2.2 世界单位
  if (Math.abs(perp) < dead) return { bulge: 0, ok: true };
  // 夹在 ±MIN(|c|*0.48, 6.5 格)：太长的弦不要弯成夸张的圆
  const maxPerp = Math.min(c * 0.48, opts.maxPerp || 6.5);
  const sgn = perp > 0 ? 1 : -1;
  const clamped = Math.min(maxPerp, Math.abs(perp));
  const mag = Math.max(0, clamped - dead) * (0.48 / Math.max(0.05, maxPerp - dead));
  return { bulge: sgn * Math.min(0.48, mag), ok: true };
}

/**
 * 路线长度 → 是否触发「总长吸附」：吸附时终点沿方向平移 (snapLen - len)。
 * 返回新的终点 {ex, ey}（沿单位向量 ux,uy 从起点量 snapLen）
 */
export function snapTotalLength(sx, sy, ux, uy, len, step) {
  if (!(step > 0)) return { ex: sx + ux * len, ey: sy + uy * len, len };
  const t = snapLength(len, step);
  const cl = (v) => Math.max(0, Math.min(GRID - 1, v));
  const ex = cl(sx + ux * t), ey = cl(sy + uy * t);
  return { ex, ey, len: Math.hypot(ex - sx, ey - sy) };
}

/**
 * 移动道路节点（节点编辑）：应用 planNodeMove 的规划（通过 city.setRoad 施工，费用按新建/拆除结算）。
 * 调用方负责撤销快照与重建。返回 { ok, reason, removed, added, cost, type }
 */
export function moveRoadNode(city, x, y, nx, ny, opts = {}) {
  const plan = planNodeMove(city, x, y, nx, ny, opts);
  if (!plan.ok) return { ok: false, reason: plan.reason };
  if (plan.same) return { ok: true, removed: [], added: [], cost: 0, type: plan.type };
  const type = plan.type, elev = opts.elev || 0;
  let cost = 0;
  const removed = [], added = [];
  // 先铺新位置与重连格（若新位置原来没有路），再拆旧节点格 → 避免拆完后重连寻路找不到原来的路臂？
  // 重连格是显式直线栅格化的，不依赖 roadMask，所以顺序无所谓；先拆旧格可以避免旧格残留的路臂影响。
  const r0 = city.setRoad(x, y, 0);
  if (r0.ok) { removed.push([x, y]); cost += r0.cost || 0; }
  const j = ny * GRID + nx;
  if (!city.road[j]) {
    const r = city.setRoad(nx, ny, type, { elev });
    if (!r.ok) return { ok: false, reason: r.reason || '无法在新位置修路' };
    added.push([nx, ny]); cost += r.cost || 0;
  }
  for (const [sx, sy] of plan.reconnect) {
    const r = city.setRoad(sx, sy, type, { elev });
    if (r.ok) { added.push([sx, sy]); cost += r.cost || 0; }
  }
  city.dirty.graph = true;
  city.dirty.coverage = true; // 移路/重连可能改变旁边设施的接路状态
  return { ok: true, removed, added, cost, type };
}

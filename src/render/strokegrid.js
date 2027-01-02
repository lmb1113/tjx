// 曲线笔画（拖拽/曲线修路）的几何采样（纯逻辑，不依赖 THREE / DOM）：
//   - 把笔画的采样点按 0.5 格加密（直线笔画只有两个端点，需加密后才能按格判断「是否被拆掉」）
//   - 按「仍在册的格」把笔画裁成若干连续段（拆掉中间一段后前后两截各自成带）
//   - 输出每个采样点的世界坐标、左法线与路面高程
// WorldView 的带状路面网格（_rebuildStrokes）与 roadmarks 的笔画标线（buildStrokeMarks）共用本模块，
// 保证标线严格贴在同一条路带上（同一份加密/裁剪/法线/高程结果）。
import { GRID, CELL, ROAD_DEF, ELEV, isTrackRoad } from '../sim/constants.js';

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
export function strokeRuns(city, st, drop) {
  if (!st || !st.p || st.p.length < 2) return null;
  const lvl = st.t;
  const def = ROAD_DEF[lvl];
  if (!def) return null;
  const P = densifyStroke(st.p);
  const hw = def.width / 2;
  const alive = new Set();
  for (const [cx2, cy2] of st.cells || []) alive.add(cy2 * GRID + cx2);
  // drop：交叉口格（被两条笔画共用 / 由交叉口方块取代）→ 本笔画在该格让位，从格边界收口
  if (drop && drop.size) { for (const i of drop) alive.delete(i); }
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

  // ---- 走向切向（全部采样点，不依赖在册格裁剪）：给高架桥墩 / 护栏对齐实际走线用 ----
  //   切向 = 中心差分（首尾用相邻点）；法线 = 左法线 (nx, nz) = (-tz, tx)
  const tang = new Array(P.length);
  for (let k = 0; k < P.length; k++) {
    const k0 = Math.max(0, k - 1), k1 = Math.min(P.length - 1, k + 1);
    const [ax, az] = W(P[k0][0], P[k0][1]);
    const [bx, bz] = W(P[k1][0], P[k1][1]);
    let tx = bx - ax, tz = bz - az;
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl; tz /= tl;
    tang[k] = { tx, tz, nx: -tz, nz: tx };
  }
  const samples = P.map((q, k) => {
    const [x0, z0] = W(q[0], q[1]);
    return { gx: q[0], gy: q[1], x: x0, z: z0, nx: tang[k].nx, nz: tang[k].nz };
  });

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
  return { lvl, def, w: def.width, hw, runs, samples };
}

/**
 * 笔画交叉口分析（纯逻辑）：
 *   两条笔画在**同一个模拟格**相交时，该格不能由任一条笔画的「格边界长条带」直接拼接——先画的路带截面
 *   宽 4.8 被横穿路截掉一块、后画的路端头停在格边界，两者之间空出 1.6 单位。修法与整格路网的 NODE 路口
 *   一致：交叉格由「交叉口方块 + 四向渐变段」接管，两条笔画都在该格让位（在格边界收口）。
 *
 *   判定：每格统计「覆盖它的来源」——每条笔画用自己的**完整走线**（polylineCells(st.p)，不是只登记到
 *   某条的 st.cells）栅格化的格集，整格路（road!=0 且非笔画登记格）算一个来源。来源 ≥ 2 → 交叉格。
 *   这样：
 *     · 单条斜路只会被自己覆盖 1 次 → 不会误判（斜路栅格化后相邻格互相挨着也仍是同一条）
 *     · T 字：B 从 A 的中间格起笔，A 的完整走线也经过该格 → 该格 2 个来源 → 交叉格
 *     · 十字：后画的跳过该格 → 该格仍被两条完整走线覆盖 → 交叉格
 *   返回按格序排列的 [{ cell, boxW, arms: [{ dx, dz, w }] }]
 */
export function analyzeStrokeNet(city) {
  const road = city.road;
  const strokes = city.roadStrokes || [];
  if (!strokes.length) return [];
  const N = GRID * GRID;
  const hits = new Int32Array(N); // 每格被几条笔画走线覆盖
  for (let si = 0; si < strokes.length; si++) {
    const st = strokes[si];
    // 完整走线栅格（与登记 cells 同源：polylineCells 的密集采样 + 4 连通栅格）
    const cells = rasterizeStrokeCells(st.p);
    const seen = new Set();
    for (const [cx, cy] of cells) {
      if (cx < 0 || cy < 0 || cx >= GRID || cy >= GRID) continue;
      const i = cy * GRID + cx;
      if (seen.has(i)) continue;
      seen.add(i);
      if (road[i] && !isTrackRoad(road[i])) hits[i]++;
    }
    // 登记格也算覆盖（有些老存档 cells 可能比走线更全）
    for (const [cx, cy] of st.cells || []) {
      if (cx < 0 || cy < 0 || cx >= GRID || cy >= GRID) continue;
      const i = cy * GRID + cx;
      if (seen.has(i)) continue;
      seen.add(i);
      if (road[i] && !isTrackRoad(road[i])) hits[i]++;
    }
  }
  const res = [];
  for (let y = 1; y < GRID - 1; y++) {
    for (let x = 1; x < GRID - 1; x++) {
      const i = y * GRID + x;
      if (!road[i] || isTrackRoad(road[i])) continue;
      // 双层交叉格（地面 + 跨线桥面）不是平面路口：桥面层走 buildOverSurface，不画路口方块
      if (city.over && city.over[i] > 0) continue;
      // 只处理「笔画格」：整格路（roadStroke=0）的路口由 analyzeRoadNet 的 NODE 负责，避免重复叠加
      if (!(city.roadStroke && city.roadStroke[i])) continue;
      if (hits[i] < 2) continue;
      // 只有「至少 2 个方向有路」才值得做交叉口（孤立单格不算）
      const arms = [];
      let bw = 0;
      let nArm = 0;
      for (let d = 0; d < 4; d++) {
        const nx = x + (d === 1 ? 1 : d === 3 ? -1 : 0);
        const ny = y + (d === 0 ? -1 : d === 2 ? 1 : 0);
        const j = ny * GRID + nx;
        if (!road[j] || isTrackRoad(road[j])) continue;
        const w = defWidthOf(road[j]) || 0;
        arms.push({ dx: d === 1 ? 1 : d === 3 ? -1 : 0, dz: d === 0 ? -1 : d === 2 ? 1 : 0, w });
        nArm++;
        if (w > bw) bw = w;
      }
      if (nArm < 2) continue;
      res.push({ cell: i, boxW: Math.min(GRID, Math.max(bw, 3.0)), arms });
    }
  }
  return res;
}

/** 笔画走线 → 4 连通格序列（复用 sim/roadtools 的 polylineCells；此处本地薄封装避免循环依赖） */
function rasterizeStrokeCells(pts) {
  if (!pts || pts.length < 2) return [];
  // 与 polylineCells 相同的算法：沿折线 0.1 格采样 + 逐点圆整 + 4 连通补齐
  const out = [];
  const seen = new Set();
  const push = (x, y) => { const k = x * 4096 + y; if (seen.has(k)) return; seen.add(k); out.push([x, y]); };
  let last = null;
  const step = 0.1;
  for (let k = 0; k < pts.length - 1; k++) {
    const a = pts[k], b = pts[k + 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(len / step));
    for (let q = 0; q <= n; q++) {
      const t = q / n;
      const gx = Math.round(a[0] + (b[0] - a[0]) * t), gy = Math.round(a[1] + (b[1] - a[1]) * t);
      if (!last) { push(gx, gy); last = [gx, gy]; continue; }
      if (gx === last[0] && gy === last[1]) continue;
      // 4 连通补齐：先走 x 再走 y
      let x = last[0], y = last[1];
      while (x !== gx) { x += Math.sign(gx - x); push(x, y); }
      while (y !== gy) { y += Math.sign(gy - y); push(x, y); }
      last = [gx, gy];
    }
  }
  return out;
}

/** 道路类型的宽度（世界单位）；未知类型返回 0 */
function defWidthOf(t) { const d = ROAD_DEF[t]; return d ? d.width : 0; }

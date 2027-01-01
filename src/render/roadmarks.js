// 道路构成要素（车道线 / 中心线 / 边线 / 人行横道 / 停止线 / 导向箭头）的纯逻辑生成。
// 不依赖 THREE / DOM：输入 city + 路网分析结果，输出平面图元（axis-aligned 矩形 / 三角形），
// 供 WorldView 拼成合并网格，也供单元测试直接断言。
//
// 坐标约定（与 WorldView 一致）：
//   模拟格 (x, y) 的格心世界坐标 = ((x - GRID/2 + 0.5) * CELL, (y - GRID/2 + 0.5) * CELL)
//   世界 x 向东、z 向南（y 轴向上）
import { GRID, CELL, ROAD_DEF, roadRank, isTrackRoad, ELEV } from '../sim/constants.js';
import { strokeRuns } from './strokegrid.js';
import { isDual, overAxisOf, layerLinkOk, axisSurfY, axisWidth } from '../sim/overpass.js';

/** 道路格分类 */
export const KIND = { NONE: 0, END: 1, STRAIGHT: 2, NODE: 3 };
/** 四向：N/E/S/W（bit 与 roadMask 一致：1=N 2=E 4=S 8=W） */
export const DIR = [
  { dx: 0, dy: -1, bit: 1 }, // N
  { dx: 1, dy: 0, bit: 2 },  // E
  { dx: 0, dy: 1, bit: 4 },  // S
  { dx: -1, dy: 0, bit: 8 }, // W
];

/** 标线颜色（线性 RGB，渲染端配合 toneMapped=false 输出接近 sRGB 的亮白 / 亮黄） */
export const MARK_COLORS = {
  white: [0.95, 0.95, 0.93],
  yellow: [1.0, 0.80, 0.12],
};

/** 路面抬升（与 WorldView 的 ROAD_LIFT 保持一致）与标线贴面高度 */
const ROAD_LIFT = 0.05;
const MARK_DY = 0.02;

/** 标线布局常量（世界单位；1 模拟格 = CELL = 8 世界单位，半格 = 4） */
export const MARK = {
  ZEBRA_NEAR: 0.55, // 斑马线靠近路口边界一侧
  ZEBRA_FAR: 1.40,  // 斑马线远离路口边界一侧
  STOP_DIST: 1.72,  // 停止线中心距路口边界
  ARROW_DIST: 2.95, // 导向箭头中心距路口边界
  ARROW_LEN: 1.8,   // 导向箭头总长
  CLIP: 3.70,       // 临近路口时车道线/中心线/边线要在距边界多远收住
  DASH: 1.35,       // 车道虚线线段长
  GAP: 1.25,        // 车道虚线间隔
  W_CLIP_DEFAULT: 0.45, // 端点/尽头处标线内缩
};

/** 该格的可见车道数（车道覆盖优先，否则取道路类型默认） */
export function effLanes(city, i, def) {
  const o = city.roadLanes ? (city.roadLanes[i] | 0) : 0;
  return o > 0 ? o : (def ? def.lanes || 1 : 1);
}

/** 某道路格的「路面设计高程」（高架 = 地形 + 高度级 × ELEV.height；地面 = roadDeck；否则地形） */
export function cellSurfY(city, j) {
  if (isDual(city, j)) {
    // 双层交叉格：整格路面分析绘的是「地面层」
    if (city.roadDeck && city.roadDeck[j] > -900) return city.roadDeck[j];
    return city.hgt ? (city.hgt[j] || 0) : 0;
  }
  if (city.roadElev && city.roadElev[j]) return (city.hgt ? (city.hgt[j] || 0) : 0) + (city.roadElev[j] | 0) * ELEV.height;
  if (city.roadDeck && city.roadDeck[j] > -900) return city.roadDeck[j];
  return city.hgt ? (city.hgt[j] || 0) : 0;
}

/** 跨线桥面层顶面高程（未含 ROAD_LIFT）；非双层格返回 0 */
export function overCellSurfY(city, j) {
  if (!isDual(city, j)) return 0;
  return (city.hgt ? (city.hgt[j] || 0) : 0) + (city.overElev[j] | 0) * ELEV.height;
}

/**
 * 分析路网：为每个需要按「整格 / 节点」绘制的道路格生成几何分类信息。
 *   - kind：END（尽头 1 臂）/ STRAIGHT（对向 2 臂直行）/ NODE（拐角、丁字、十字）/ NONE（不画，如轨道/笔画/隧道）
 *   - axis：STRAIGHT/END 的走廊轴向（0 = 沿 x，1 = 沿 z）
 *   - armExists / armLvl / armW：四向是否有路臂、路臂的道路类型与宽度
 *   - boxW：节点格（NODE）的交叉口中心方块边长 = 各方向路臂（含本格）里最大的道路宽度
 *   - junction：是否真正的路口（≥3 臂；用于斑马线/停止线/导向箭头）
 *   - disp：显示等级（交叉口取相连道路里等级最高者，与旧「路口取宽」规则一致）
 */
export function analyzeRoadNet(city) {
  const N = GRID * GRID;
  const road = city.road;
  const mask = city.roadMask || new Uint8Array(N);
  const ML = city.ownedMapList || [];
  const list = [];
  const kind = new Uint8Array(N), deg = new Uint8Array(N), axis = new Int8Array(N).fill(-1);
  const boxW = new Float32Array(N);
  const w = new Float32Array(N), lvl = new Uint8Array(N), disp = new Uint8Array(N), lanes = new Uint8Array(N);
  const y0 = new Float32Array(N), elev = new Uint8Array(N), junction = new Uint8Array(N);
  const armLvl = new Uint8Array(N * 4), armW = new Float32Array(N * 4), armExists = new Uint8Array(N * 4);

  for (let q = 0; q < ML.length; q++) {
    const i = ML[q];
    const t = road[i];
    if (!t || isTrackRoad(t)) continue;
    if (city.roadStroke && city.roadStroke[i]) continue;
    if (city.roadTunnel && city.roadTunnel[i] && !(city.roadElev && city.roadElev[i])) continue;
    const def = ROAD_DEF[t];
    if (!def) continue;
    const x = i % GRID, y = (i / GRID) | 0;
    const m = mask[i] || 0;
    const dual = isDual(city, i);
    const dualAxis = dual ? overAxisOf(city, i) : -1; // 桥面轴：地面层只沿垂直轴连通
    lvl[i] = t; w[i] = def.width; disp[i] = t; lanes[i] = effLanes(city, i, def);
    elev[i] = city.roadElev ? (city.roadElev[i] | 0) : 0;
    y0[i] = cellSurfY(city, i);
    let cnt = 0;
    for (let d = 0; d < 4; d++) {
      const D = DIR[d];
      if (!(m & D.bit)) continue;
      const nx = x + D.dx, ny = y + D.dy;
      if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
      const ni = ny * GRID + nx;
      const nt = road[ni];
      if (!nt || isTrackRoad(nt)) continue;
      const nd = ROAD_DEF[nt];
      if (!nd) continue;
      const ax = (d === 1 || d === 3) ? 0 : 1;
      // 分层连通：双层格只沿地面轴（垂直于桥面轴）连地面层邻格
      if (dual) { if (ax === dualAxis) continue; }
      if (!layerLinkOk(city, i, ni, ax)) continue;
      armExists[i * 4 + d] = 1;
      cnt++;
      armLvl[i * 4 + d] = nt;
      armW[i * 4 + d] = nd.width;
      if (roadRank(nt) > roadRank(disp[i])) disp[i] = nt;
    }
    deg[i] = cnt;
    if (cnt === 0) continue;
    if (cnt === 1) kind[i] = KIND.END;
    else if (cnt === 2 && ((armExists[i * 4] && armExists[i * 4 + 2]) || (armExists[i * 4 + 1] && armExists[i * 4 + 3]))) {
      kind[i] = KIND.STRAIGHT;
    } else kind[i] = KIND.NODE;
    if (kind[i] === KIND.STRAIGHT) axis[i] = armExists[i * 4 + 1] ? 0 : 1;
    else if (kind[i] === KIND.END) axis[i] = (armExists[i * 4 + 1] || armExists[i * 4 + 3]) ? 0 : 1;
    if (kind[i] === KIND.NODE) {
      let bw = def.width;
      for (let d = 0; d < 4; d++) if (armExists[i * 4 + d] && armW[i * 4 + d] > bw) bw = armW[i * 4 + d];
      boxW[i] = bw;
    }
    if (cnt >= 3) junction[i] = 1;
    list.push(i);
  }
  // 相邻节点（两个路口 / 拐角紧挨）取较大的 boxW，保证两侧宽度一致、过渡连续
  for (let q = 0; q < list.length; q++) {
    const i = list[q];
    if (kind[i] !== KIND.NODE) continue;
    const x = i % GRID, y = (i / GRID) | 0;
    let bw = boxW[i];
    for (let d = 0; d < 4; d++) {
      const D = DIR[d];
      const nx = x + D.dx, ny = y + D.dy;
      if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
      const ni = ny * GRID + nx;
      if (kind[ni] === KIND.NODE && boxW[ni] > bw) bw = boxW[ni];
    }
    boxW[i] = bw;
  }
  return { list, kind, deg, axis, boxW, w, lvl, disp, lanes, y0, elev, junction, armLvl, armW, armExists };
}

/**
 * 分析「跨线桥面层」（立体交叉的桥面）：对每个 over[i] > 0 的格，按桥面轴寻找两端相连的桥面/高架引道。
 *   - axis：桥面轴（0 = 沿 x，1 = 沿 z）
 *   - kind：STRAIGHT（两端都接）/ END（只有一端接）
 *   - lvl：桥面道路类型；w：桥面宽；y0：桥面顶面高程（未含 ROAD_LIFT）
 *   - arm[2 + sign]：两端是否相连（0 = -轴端，1 = +轴端）、邻格宽度与边界高度
 * 与整格路网同一套分层判定（overpass.layerLinkOk）。
 */
export function analyzeOverNet(city) {
  const N = GRID * GRID;
  const over = city.over;
  const res = { list: [], kind: new Uint8Array(N), axis: new Int8Array(N).fill(-1), lvl: new Uint8Array(N), w: new Float32Array(N), y0: new Float32Array(N), arm: new Uint8Array(N * 2), armW: new Float32Array(N * 2), armY: new Float32Array(N * 2) };
  if (!over) return res;
  const ML = city.ownedMapList || [];
  const dualOf = (j) => over[j] > 0;
  for (let q = 0; q < ML.length; q++) {
    const i = ML[q];
    if (!dualOf(i)) continue;
    const t = over[i];
    const def = ROAD_DEF[t];
    if (!def) continue;
    const x = i % GRID, y = (i / GRID) | 0;
    const ax = city.overAxis ? (city.overAxis[i] | 0) : 1;
    res.axis[i] = ax;
    res.lvl[i] = t;
    res.w[i] = def.width;
    res.y0[i] = overCellSurfY(city, i);
    let cnt = 0;
    for (let s = 0; s < 2; s++) {
      const sgn = s === 0 ? -1 : 1;
      const nx = ax === 0 ? x + sgn : x, ny = ax === 1 ? y + sgn : y;
      if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
      const j = ny * GRID + nx;
      if (!layerLinkOk(city, i, j, ax)) continue;
      // 只与本层相接：同轴双层桥面（同高度）或普通高架（高度差 ≤ 1 级）
      if (dualOf(j) && (city.overAxis[j] | 0) !== ax) continue;
      res.arm[i * 2 + s] = 1;
      res.armW[i * 2 + s] = axisWidth(city, j, ax, undefined);
      res.armY[i * 2 + s] = axisSurfY(city, j, ax);
      cnt++;
    }
    // 桥面格尺寸：两端都接 → STRAIGHT；否则 END（两端都无 → 也按 END 画一段短桥）
    res.kind[i] = cnt === 2 ? 2 : 1;
    res.list.push(i);
  }
  return res;
}

/**
 * 生成全部路面标线图元：
 *   - rect: { type:'rect', role, i, x, z, len, wid, along:'x'|'z', y, slope, c:[r,g,b] }
 *       (x,z) = 中心；len 沿 along 轴；wid 横向宽度；y = 中心处标高；slope = 沿 along 轴每单位高度的变化
 *   - tri:  { type:'tri', role, i, pts:[[x,z,y] ×3], c }
 *   role: 'center'（中心线）/ 'lane'（车道分隔虚线）/ 'edge'（车行道边缘线）/
 *         'stop'（停止线）/ 'zebra'（人行横道）/ 'arrow'（导向箭头）
 *
 * 规则：
 *   1) 中心线：双向路 2 车道 = 单黄实线；4+ 车道 = 双黄实线；单行道不画黄线（车道用白虚线分隔）。
 *   2) 车道线：白虚线（按世界坐标相位排布，跨格连续、不会在格边界重置）；中心线的位置不再重复画白线。
 *   3) 边线：白色实线，距路缘内侧 0.30。
 *   4) 交叉口：路口格内部不画任何车道线/中心线；接入路口的直行格在距路口边界 MARK.CLIP 内收住，
 *      并依次画 导向箭头 → 停止线 → 人行横道（斑马线）。高速公路/快速路、轨道、步行街不画人行道标线。
 *   5) 弯道（拐角格）内部同样不画车道线，靠路面圆角与路缘过渡。
 */
export function buildRoadMarks(city, net) {
  const marks = [];
  const WHITE = MARK_COLORS.white, YELLOW = MARK_COLORS.yellow;
  const HALF = CELL / 2;

  const cxOf = (i) => ((i % GRID) - GRID / 2 + 0.5) * CELL;
  const czOf = (i) => (((i / GRID) | 0) - GRID / 2 + 0.5) * CELL;

  for (let q = 0; q < net.list.length; q++) {
    const i = net.list[q];
    const k = net.kind[i];
    if (k !== KIND.STRAIGHT && k !== KIND.END) continue;
    const t = net.lvl[i], def = ROAD_DEF[t];
    if (!def || def.pedestrian) continue;
    const w = net.w[i];
    const n = net.lanes[i];
    const a = net.axis[i] === 0 ? 'x' : 'z'; // 走廊轴向
    const cx = cxOf(i), cz = czOf(i);
    const cAlong = a === 'x' ? cx : cz;
    const y0 = net.y0[i] + ROAD_LIFT + MARK_DY;
    const oneWay = !!(city.roadDir && city.roadDir[i]);
    const x = i % GRID, y = (i / GRID) | 0;

    /** 该格沿轴 ±1 方向的邻格信息（-1 = 无） */
    const sideInfo = (dirSign) => {
      let ni = -1;
      if (a === 'x') ni = dirSign > 0 ? (x < GRID - 1 ? i + 1 : -1) : (x > 0 ? i - 1 : -1);
      else ni = dirSign > 0 ? (y < GRID - 1 ? i + GRID : -1) : (y > 0 ? i - GRID : -1);
      const nk = ni >= 0 ? net.kind[ni] : 0;
      const isNode = nk === KIND.NODE;
      const isJunction = isNode && net.junction[ni] === 1;
      const isRoad = ni >= 0 && city.road[ni] && !isTrackRoad(city.road[ni]);
      const eB = isRoad ? (net.y0[i] + cellSurfY(city, ni)) / 2 : net.y0[i];
      const yBound = eB + ROAD_LIFT + MARK_DY;
      // 该侧「车道线/中心线/边线要铺到多靠近边界」（距边界的收口量）
      let clip = MARK.W_CLIP_DEFAULT;
      if (isJunction) clip = MARK.CLIP;
      else if (isNode) clip = 0.9;
      else if (!isRoad) clip = MARK.W_CLIP_DEFAULT;
      else if (nk !== 0 && nk !== KIND.STRAIGHT && nk !== KIND.END) clip = MARK.W_CLIP_DEFAULT;
      else if (isRoad && !(nk === KIND.STRAIGHT || nk === KIND.END)) clip = MARK.W_CLIP_DEFAULT; // 相邻是笔画/轨道等非风格化格
      else if (nk === KIND.STRAIGHT && net.axis[ni] !== net.axis[i]) clip = MARK.W_CLIP_DEFAULT; // 垂直方向接过来（非节点）
      else clip = 0.02; // 同轴直行相邻：铺到格边界（±0.02 微重叠，避免发丝缝）
      return { ni, nk, isNode, isJunction, isRoad, yBound, clip, dirSign };
    };
    const A = sideInfo(-1), B = sideInfo(+1);
    const reachNeg = HALF - A.clip, reachPos = HALF - B.clip; // 从格心向两侧可铺多远

    // 沿轴任一点（世界坐标）的高度：从格心 y0 向两侧边界线性插值到 yBound
    const yAt = (p) => {
      const d = p - cAlong;
      if (d >= 0) { const t2 = Math.min(1, d / HALF); return y0 + (B.yBound - y0) * t2; }
      const t2 = Math.min(1, -d / HALF); return y0 + (A.yBound - y0) * t2;
    };
    const toW = (p, lat) => (a === 'x' ? [p, cz + lat] : [cx + lat, p]);
    /** 以格心为基准的弧长范围 [pA, pB] 推一条矩形标线 */
    const pushSpan = (role, pA, pB, lat, wid, color) => {
      const lo = Math.min(pA, pB), hi = Math.max(pA, pB);
      if (hi - lo < 0.04) return;
      const pMid = (lo + hi) / 2;
      const [wx, wz] = toW(pMid, lat);
      const yA = yAt(lo), yB = yAt(hi);
      marks.push({
        type: 'rect', role, i, x: wx, z: wz, len: hi - lo, wid,
        along: a, y: (yA + yB) / 2, slope: (yB - yA) / (hi - lo), c: color,
      });
    };

    // ============ 线路类标线（每格只铺一次，跨格无缝） ============
    if (n >= 2) {
      const segA = cAlong - reachNeg, segB = cAlong + reachPos;
      // ---- 中心黄线 ----
      if (!oneWay) {
        if (n === 2) pushSpan('center', segA, segB, 0, 0.16, YELLOW);
        else {
          pushSpan('center', segA, segB, 0.11, 0.13, YELLOW);
          pushSpan('center', segA, segB, -0.11, 0.13, YELLOW);
        }
      }
      // ---- 车道分隔白虚线（世界坐标相位：跨格连续） ----
      const laneW = w / n;
      const offs = [];
      for (let kk = 1; kk < n; kk++) {
        if (!oneWay && n % 2 === 0 && kk === n / 2) continue; // 中心已画黄线
        offs.push(-w / 2 + kk * laneW);
      }
      const per = MARK.DASH + MARK.GAP;
      for (const off of offs) {
        const first = Math.ceil(segA / per) * per;
        for (let st = first; st < segB; st += per) {
          const e0 = Math.max(segA, st), e1 = Math.min(segB, st + MARK.DASH);
          if (e1 - e0 < 0.35) continue;
          pushSpan('lane', e0, e1, off, 0.11, WHITE);
        }
      }
      // ---- 车行道边缘线（白色实线，距路缘内侧 0.30） ----
      const eo = w / 2 - 0.30;
      pushSpan('edge', segA, segB, eo, 0.10, WHITE);
      pushSpan('edge', segA, segB, -eo, 0.10, WHITE);
    }

    // ============ 路口接入设施：斑马线 / 停止线 / 导向箭头（按侧生成） ============
    for (const sd of [A, B]) {
      if (!sd.isJunction || !def.zoning || n < 2) continue;
      const dirSign = sd.dirSign;
      const pBound = cAlong + dirSign * HALF;
      const travel = dirSign; // 朝路口行驶的方向
      const posAt = (dist) => pBound - travel * dist; // 距路口边界 dist 处的纵向坐标（向本格内）
      const rectDist = (role, distFar, distNear, lat, wid, color) => {
        const pa = posAt(distFar), pb = posAt(distNear);
        const lo = Math.min(pa, pb), hi = Math.max(pa, pb);
        const pMid = (lo + hi) / 2;
        const [wx, wz] = toW(pMid, lat);
        const yA = yAt(lo), yB = yAt(hi);
        marks.push({
          type: 'rect', role, i, x: wx, z: wz, len: hi - lo, wid,
          along: a, y: (yA + yB) / 2, slope: (yB - yA) / Math.max(1e-6, hi - lo), c: color,
        });
      };
      // 斑马线（白色条纹，横跨整条车行道）
      const latMax = w / 2 - 0.32;
      const stripe = 0.36, gap = 0.34, step = stripe + gap;
      const cnt = Math.max(1, Math.floor((2 * latMax + gap) / step));
      const total = cnt * stripe + (cnt - 1) * gap;
      for (let kk = 0; kk < cnt; kk++) {
        const off = -total / 2 + kk * step + stripe / 2;
        rectDist('zebra', MARK.ZEBRA_FAR, MARK.ZEBRA_NEAR, off, stripe, WHITE);
      }
      // 停止线：双向路只占来向（右侧）半幅；单行道占整幅
      const rightSign = a === 'x' ? travel : -travel;
      if (oneWay) {
        rectDist('stop', MARK.STOP_DIST + 0.19, MARK.STOP_DIST - 0.19, 0, Math.max(0.4, w - 0.6), WHITE);
      } else {
        const inner = 0.24, outer = w / 2 - 0.30;
        const sw = Math.max(0.4, outer - inner);
        rectDist('stop', MARK.STOP_DIST + 0.19, MARK.STOP_DIST - 0.19, rightSign * (inner + sw / 2), sw, WHITE);
      }
      // 导向箭头（直行）：来向每条车道一枚
      const laneW = w / n;
      const laneOffs = [];
      if (oneWay) {
        for (let kk = 0; kk < n; kk++) laneOffs.push(-w / 2 + (kk + 0.5) * laneW);
      } else {
        const nHalf = Math.floor(n / 2);
        for (let kk = 0; kk < nHalf; kk++) laneOffs.push(rightSign * ((kk + 0.5) * laneW));
      }
      const tipD = MARK.ARROW_DIST - MARK.ARROW_LEN / 2;
      const baseD = MARK.ARROW_DIST + MARK.ARROW_LEN / 2;
      const headLen = 0.72;
      const headBaseD = tipD + headLen;
      for (const off of laneOffs) {
        rectDist('arrow', baseD, headBaseD, off, 0.16, WHITE);
        const pTip = posAt(tipD), pBase = posAt(headBaseD);
        const [tx, tz] = toW(pTip, off);
        const [b1x, b1z] = toW(pBase, off - 0.32);
        const [b2x, b2z] = toW(pBase, off + 0.32);
        marks.push({
          type: 'tri', role: 'arrow', i,
          pts: [[tx, tz, yAt(pTip)], [b1x, b1z, yAt(pBase)], [b2x, b2z, yAt(pBase)]], c: WHITE,
        });
      }
    }
  }
  return marks;
}

export function marksOfCell(marks, i, role) {
  return marks.filter((m) => m.i === i && (!role || m.role === role));
}

// ============================================================================
// 笔画（拖拽 / 曲线修路）的道路标线。
//   新画的路登记为 roadStroke（渲染用连续带状网格，见 strokegrid.js），因此不在 analyzeRoadNet 的
//   整格路网里——这里单独按「笔画实际走线」生成中心黄线 / 车道白虚线 / 边线，以及接入路口一侧的
//   斑马线 / 停止线 / 导向箭头。所有标线都按笔画的法线横向偏移、沿走线逐段贴合 → 弯道、斜线、坡道上
//   标线跟着路带走，不会歪、不会断。
// ============================================================================

/**
 * 沿笔画连续段生成标线图元：
 *   strokegrid：strokeRuns() 结果数组（可选，缺省时内部按笔画现算；WorldView 会把 _rebuildStrokes 的缓存传进来）
 *   输出与 buildRoadMarks 相同格式的图元：
 *     rect（整格路网用）/ quad（笔画走线四边形，pts 四个世界坐标）/ tri（导向箭头）
 *   规则与整格路一致：
 *     - 2 车道双向：单黄中心实线；4+ 车道：双黄；单行不画黄线
 *     - 2+ 车道：白色车道虚线（相位按弧长，跨格连续） + 两侧边线（距路缘 0.30）
 *     - 步行街不画；高速/快速路/轨道不画人行设施
 *     - 接入路口的一端（紧邻 NODE 且 junction）：留出 CLIP 距离，依次画斑马线 → 停止线 → 导向箭头
 */
export function buildStrokeMarks(city, net, strokegrid, dropSet) {
  const marks = [];
  if (!city.roadStrokes || !city.roadStrokes.length) return marks;
  const drop = (dropSet && dropSet.size) ? dropSet : null;
  const WHITE = MARK_COLORS.white, YELLOW = MARK_COLORS.yellow;
  const mask = city.roadMask || [];
  const road = city.road;
  const LIFT = ROAD_LIFT + MARK_DY;

  for (let si = 0; si < city.roadStrokes.length; si++) {
    const st = city.roadStrokes[si];
    const sg = (strokegrid && strokegrid[si]) || strokeRuns(city, st, drop);
    if (!sg) continue;
    const def = sg.def;
    if (!def || def.pedestrian) continue;
    const w = sg.w;
    const n = effLanes(city, 0, def); // 笔画默认取道路类型车道数（笔画格不支持逐格覆盖）
    if (n < 2) continue;
    // 单行道：整条笔画按所在格的方向统一判断（笔画一致单行；不一致时取首格）
    let oneWay = false;
    if (city.roadDir) {
      for (const run of sg.runs) { for (const p of run) { if (city.roadDir[p.ci]) { oneWay = true; break; } } if (oneWay) break; }
    }
    const laneW = w / n;
    const offs = [];
    for (let kk = 1; kk < n; kk++) {
      if (!oneWay && n % 2 === 0 && kk === n / 2) continue; // 中心已画黄线
      offs.push(-w / 2 + kk * laneW);
    }
    const eo = w / 2 - 0.30;
    const per = MARK.DASH + MARK.GAP;

    for (const run of sg.runs) {
      const m = run.length;
      if (m < 2) continue;
      // 累计弧长（供虚线相位与路口收口）
      const acc = [0];
      for (let k = 1; k < m; k++) acc.push(acc[k - 1] + Math.hypot(run[k].x - run[k - 1].x, run[k].z - run[k - 1].z));
      const total = acc[m - 1];
      if (total < 0.2) continue;

      // ---- 与其它道路的接驳 / 交叉点（按所在模拟格判定） ----
      //   · 笔画走线穿过「其它道路」的格（整格路，或同格里被另一条笔画登记）→ 该格是交叉口：
      //     线路标线在格内收住，并在交叉口两侧画斑马线 / 停止线 / 导向箭头
      //   · 笔画端点格紧邻整格路口（≥3 臂）→ 端点处同样补人行设施（接在路口边界）
      const cellKind = (pt) => {
        const gx = Math.max(0, Math.min(GRID - 1, Math.round(pt.gx)));
        const gy = Math.max(0, Math.min(GRID - 1, Math.round(pt.gy)));
        return gy * GRID + gx;
      };
      const isStrokeCell = (i2) => !!(city.roadStroke && city.roadStroke[i2]);
      // 交点格：不是笔画格（整格路），或同格被另一条笔画登记
      // 同一格只会登记到一条笔画（setRoad 改型/重复铺路会把该格从旧笔画摘掉），所以交叉格只可能是整格路
      const isXingCell = (i2) => !!road[i2] && !isStrokeCell(i2);
      const atEndpointJunction = (pt) => {
        const i0 = cellKind(pt);
        const m0 = mask[i0] || 0;
        for (let d = 0; d < 4; d++) {
          if (!(m0 & DIR[d].bit)) continue;
          const nx = (i0 % GRID) + DIR[d].dx, ny = ((i0 / GRID) | 0) + DIR[d].dy;
          if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
          const ni = ny * GRID + nx;
          if (net && net.kind[ni] === KIND.NODE && net.junction[ni] === 1) return true;
        }
        return false;
      };
      const startAtJunction = atEndpointJunction(run[0]);
      const endAtJunction = atEndpointJunction(run[m - 1]);
      // 交叉口区间：连续 isXing 的采样点所在弧长范围 [x0, x1]（每处交叉一个；通常仅 1 格）
      const xings = [];
      {
        let sCur = 0;
        for (let k = 0; k < m; k++) {
          if (k > 0) sCur = acc[k];
          const isX = isXingCell(cellKind(run[k]));
          if (!isX) continue;
          const cellC = cellKind(run[k]);
          // 该格覆盖的弧长区间 = 中点到两侧格边界
          const sm = acc[k];
          const halfC = 0.5 * CELL;
          const a0 = Math.max(0, sm - halfC), a1 = Math.min(total, sm + halfC);
          const last = xings[xings.length - 1];
          if (last && last.cell === cellC) continue;
          if (last && a0 <= last.s1 + 1e-3) { last.s1 = Math.max(last.s1, a1); last.cell = cellC; }
          else xings.push({ s0: a0, s1: a1, cell: cellC });
        }
      }
      const s0 = 0, s1 = total;
      if (s1 - s0 < 0.3) continue;

      // 在累计弧长 s 处插值取点（世界坐标 / 法线 / 高程 / 所在格）
      const atS = (s) => {
        let lo = 0, hi = m - 1;
        while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (acc[mid] <= s) lo = mid; else hi = mid; }
        const a = run[lo], b = run[hi];
        const seg = acc[hi] - acc[lo];
        const t = seg > 1e-6 ? (s - acc[lo]) / seg : 0;
        return {
          x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, y: a.y + (b.y - a.y) * t,
          nx: a.nx + (b.nx - a.nx) * t, nz: a.nz + (b.nz - a.nz) * t,
          gx: a.gx + (b.gx - a.gx) * t, gy: a.gy + (b.gy - a.gy) * t,
          ci: t < 0.5 ? a.ci : b.ci,
        };
      };
      const norm = (p) => { const l = Math.hypot(p.nx, p.nz) || 1; return { ...p, nx: p.nx / l, nz: p.nz / l }; };

      /** 端点处沿走线向内避让的弧长（接入路口时避开圆角/方块） */
      const cutStart = startAtJunction ? Math.min(MARK.CLIP, total * 0.5) : 0;
      const cutEnd = endAtJunction ? Math.min(MARK.CLIP, total * 0.5) : 0;
      const stripA = cutStart, stripB = total - cutEnd;

      /** 沿弧长区间 [sa, sb] 推一条标线（横向偏移 lat，线宽 wid）
       *  自适应分段：直路段合并（少顶点），转角处按切向变化切开 → 标线贴着走线折弯 */
      const pushStrip = (role, sa, sb, lat, wid, color) => {
        if (sb - sa < 0.06) return;
        const MAXSEG = 6.0, TURN = 0.985;
        const hw = wid / 2, a0 = lat - hw, a1 = lat + hw;
        let a = sa;
        let pa = norm(atS(a));
        while (a < sb - 1e-6) {
          let b = Math.min(sb, a + MAXSEG);
          let pb = norm(atS(b));
          const steps = Math.max(1, Math.ceil((b - a) / 0.5));
          for (let q = 1; q <= steps; q++) {
            const s2 = a + (b - a) * (q / steps);
            const p2 = norm(atS(s2));
            const dot = Math.abs(p2.nx * pa.nx + p2.nz * pa.nz);
            if (q > 1 && dot < TURN) { b = a + (b - a) * ((q - 1) / steps); pb = norm(atS(b)); break; }
            if (q === steps) pb = p2;
          }
          if (b - a < 1e-4) { a = Math.min(sb, a + 0.5); continue; }
          const p = pa, p2 = pb;
          // 落在交叉口区间内的分段不画线路标线（与整格路「路口格内部不画标线」一致）
          if (xings.length && xings.some((x) => a < x.s1 - 1e-3 && b > x.s0 + 1e-3)) { a = b; pa = pb; continue; }
          const pts = [
            [p.x + p.nx * a0, p.y + LIFT, p.z + p.nz * a0],
            [p.x + p.nx * a1, p.y + LIFT, p.z + p.nz * a1],
            [p2.x + p2.nx * a1, p2.y + LIFT, p2.z + p2.nz * a1],
            [p2.x + p2.nx * a0, p2.y + LIFT, p2.z + p2.nz * a0],
          ];
          marks.push({ type: 'quad', role, i: p.ci, pts, c: color });
          a = b; pa = pb;
        }
      };

      // ---- 中心黄线 ----
      if (!oneWay) {
        if (n === 2) pushStrip('center', stripA, stripB, 0, 0.16, YELLOW);
        else {
          pushStrip('center', stripA, stripB, 0.11, 0.13, YELLOW);
          pushStrip('center', stripA, stripB, -0.11, 0.13, YELLOW);
        }
      }
      // ---- 车道虚线（按弧长相位，跨格连续） ----
      for (const off of offs) {
        const first = Math.ceil(stripA / per) * per;
        for (let s = first; s < stripB; s += per) {
          const e0 = Math.max(stripA, s), e1 = Math.min(stripB, s + MARK.DASH);
          if (e1 - e0 < 0.35) continue;
          pushStrip('lane', e0, e1, off, 0.11, WHITE);
        }
      }
      // ---- 边线（两侧） ----
      pushStrip('edge', stripA, stripB, eo, 0.10, WHITE);
      pushStrip('edge', stripA, stripB, -eo, 0.10, WHITE);

      // ---- 接入路口端的人行设施（斑马线 / 停止线 / 导向箭头） ----
      // travel = 行驶方向（+1 沿 +s，-1 沿 -s）；sBoundary = 路口边界所在弧长
      const addApproach = (sBoundary, travel, endPt) => {
        if (!def.zoning || def.kind === 'highway') return;
        const pAt = (dist) => Math.max(0, Math.min(total, sBoundary - travel * dist));
        // 右半幅（来向）：+n 为行进方向右侧（见 strokegrid 法线约定）
        const rightSign = travel;
        const laneOffs = [];
        if (oneWay) { for (let kk = 0; kk < n; kk++) laneOffs.push(-w / 2 + (kk + 0.5) * laneW); }
        else { const nHalf = Math.floor(n / 2); for (let kk = 0; kk < nHalf; kk++) laneOffs.push(rightSign * ((kk + 0.5) * laneW)); }
        // 斑马线（白色条纹，横跨车行道）
        {
          const latMax = w / 2 - 0.32;
          const stripe = 0.36, gap = 0.34, step = stripe + gap;
          const cnt = Math.max(1, Math.floor((2 * latMax + gap) / step));
          const totalW = cnt * stripe + (cnt - 1) * gap;
          for (let kk = 0; kk < cnt; kk++) {
            const off = -totalW / 2 + kk * step + stripe / 2;
            const pa = pAt(MARK.ZEBRA_FAR), pb = pAt(MARK.ZEBRA_NEAR);
            pushStrip('zebra', Math.min(pa, pb), Math.max(pa, pb), off, stripe, WHITE);
          }
        }
        // 停止线
        {
          const pa = pAt(MARK.STOP_DIST + 0.19), pb = pAt(MARK.STOP_DIST - 0.19);
          const sa2 = Math.min(pa, pb), sb2 = Math.max(pa, pb);
          if (oneWay) pushStrip('stop', sa2, sb2, 0, Math.max(0.4, w - 0.6), WHITE);
          else {
            const inner = 0.24, outer = w / 2 - 0.30;
            const sw = Math.max(0.4, outer - inner);
            pushStrip('stop', sa2, sb2, rightSign * (inner + sw / 2), sw, WHITE);
          }
        }
        // 导向箭头（直行）：来向每条车道一枚
        {
          const tipD = MARK.ARROW_DIST - MARK.ARROW_LEN / 2;
          const baseD = MARK.ARROW_DIST + MARK.ARROW_LEN / 2;
          const headLen = 0.72;
          const headBaseD = tipD + headLen;
          const pa = pAt(baseD), pb = pAt(headBaseD);
          const sA = Math.min(pa, pb), sB = Math.max(pa, pb);
          const atPt = (s, lat) => { const p = norm(atS(s)); return [p.x + p.nx * lat, p.y + LIFT, p.z + p.nz * lat]; };
          for (const off of laneOffs) {
            pushStrip('arrow', sA, sB, off, 0.16, WHITE);
            // 箭头三角：头尖在 tipD（更靠近路口），两底角在 headBaseD
            const tip = atPt(pAt(tipD), off);
            const b1 = atPt(pAt(headBaseD), off + 0.32);
            const b2 = atPt(pAt(headBaseD), off - 0.32);
            marks.push({ type: 'tri', role: 'arrow', i: endPt.ci, pts: [tip, b1, b2], c: WHITE });
          }
        }
      };
      if (startAtJunction) addApproach(0, -1, run[0]);
      if (endAtJunction) addApproach(total, +1, run[m - 1]);
    }
  }
  return marks;
}

/**
 * 跨线桥面层标线：与整格路网同一套规则（中心黄线 / 车道白虚线 / 边线），但不画人行设施
 * （桥面不落地、无路口）。overNet：analyzeOverNet() 结果。
 *   返回与 buildRoadMarks 相同格式的 rect 图元{ type:'rect', role, i, x, z, len, wid, along, y, slope, c }
 */
export function buildOverMarks(city, overNet) {
  const marks = [];
  if (!city.over) return marks;
  const net = overNet || analyzeOverNet(city);
  const WHITE = MARK_COLORS.white, YELLOW = MARK_COLORS.yellow;
  const HALF = CELL / 2;
  for (let q = 0; q < net.list.length; q++) {
    const i = net.list[q];
    const x = i % GRID, y = (i / GRID) | 0;
    const ax = net.axis[i];
    const a = ax === 0 ? 'x' : 'z';
    const lvl = net.lvl[i];
    const def = ROAD_DEF[lvl];
    if (!def || def.pedestrian) continue;
    const w = net.w[i];
    const n = def.lanes || 1;
    if (n < 2) continue;
    const cx = (x - GRID / 2 + 0.5) * CELL, cz = (y - GRID / 2 + 0.5) * CELL;
    const cAlong = ax === 0 ? cx : cz;
    const y0 = net.y0[i] + ROAD_LIFT + MARK_DY;
    const oneWay = false;
    // 两端：是否与相邻层相连（相连 → 铺到边界；不相连 → 略收）
    const endInfo = (s) => {
      const sgn = s === 0 ? -1 : 1;
      const linked = net.arm[i * 2 + s] === 1;
      const nx = ax === 0 ? x + sgn : x, ny = ax === 1 ? y + sgn : y;
      let isRoad = false, nk = 0, nAxis = -1;
      if (nx >= 0 && ny >= 0 && nx < GRID && ny < GRID) {
        const j = ny * GRID + nx;
        const t = city.over[j] > 0 ? city.over[j] : city.road[j];
        isRoad = !!t && !isTrackRoad(t);
        if (isRoad) { nk = 1; nAxis = ax; }
      }
      let clip = 0.02;
      if (!linked) clip = MARK.CLIP; // 桥头（悬挑端）留出收口
      else if (city.over && city.over[ny * GRID + nx] > 0) clip = 0.02;
      else if (city.roadElev && city.roadElev[ny * GRID + nx]) clip = 0.02; // 接高架引道
      const yb = linked ? (y0 + (net.armY[i * 2 + s] || net.y0[i])) * 0.5 : y0;
      return { clip, yBound: linked ? yb + ROAD_LIFT + MARK_DY : y0, linked, isRoad, nk };
    };
    const A = endInfo(0), B = endInfo(1);
    const reachNeg = HALF - A.clip, reachPos = HALF - B.clip;
    const yAt = (p) => {
      const d = p - cAlong;
      if (d >= 0) { const t = Math.min(1, d / HALF); return y0 + (B.yBound - y0) * t; }
      const t = Math.min(1, -d / HALF); return y0 + (A.yBound - y0) * t;
    };
    const toW = (p, lat) => (ax === 0 ? [p, cz + lat] : [cx + lat, p]);
    const pushSpan = (role, pA, pB, lat, wid, color) => {
      const lo = Math.min(pA, pB), hi = Math.max(pA, pB);
      if (hi - lo < 0.04) return;
      const pMid = (lo + hi) / 2;
      const [wx2, wz2] = toW(pMid, lat);
      const yA = yAt(lo), yB = yAt(hi);
      marks.push({ type: 'rect', role, i, x: wx2, z: wz2, len: hi - lo, wid, along: a, y: (yA + yB) / 2, slope: (yB - yA) / (hi - lo), c: color });
    };
    const segA = cAlong - reachNeg, segB = cAlong + reachPos;
    // 中心黄线
    if (n === 2) pushSpan('center', segA, segB, 0, 0.16, YELLOW);
    else { pushSpan('center', segA, segB, 0.11, 0.13, YELLOW); pushSpan('center', segA, segB, -0.11, 0.13, YELLOW); }
    // 车道白虚线
    const laneW = w / n;
    const per = MARK.DASH + MARK.GAP;
    for (let kk = 1; kk < n; kk++) {
      if (n % 2 === 0 && kk === n / 2) continue;
      const off = -w / 2 + kk * laneW;
      const first = Math.ceil(segA / per) * per;
      for (let st = first; st < segB; st += per) {
        const e0 = Math.max(segA, st), e1 = Math.min(segB, st + MARK.DASH);
        if (e1 - e0 < 0.35) continue;
        pushSpan('lane', e0, e1, off, 0.11, WHITE);
      }
    }
    // 边线
    const eo = w / 2 - 0.30;
    pushSpan('edge', segA, segB, eo, 0.10, WHITE);
    pushSpan('edge', segA, segB, -eo, 0.10, WHITE);
  }
  return marks;
}

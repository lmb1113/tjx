// 车辆微仿真（纯 JS）：真实寻路 + 沿车道连续行驶 + 跟车 + 红绿灯 + 服务车辆任务
// ---------------------------------------------------------------------
// 1) 车道有向图（City._rebuildGraph → buildLaneGraph）：
//    - 节点 = (道路格, 驶出方向)：node = cell*4 + d（d: 0=N 1=E 2=S 3=W）
//    - 普通格：一条边连到相邻格同方向节点（直行 1 格长）
//    - 路口格（≥3 个方向有路）：按「驶入方向 → 驶出方向」建立转向边（直行/右转/左转/掉头），
//      这样寻路能区分左转代价、信号灯等待，也能让“进入路口的车”在路口内走平滑弯道。
//    - findRoadRoute() 用 A* 在车道图上求路，返回 4 邻接的格序列 cells（严格沿道路，不穿格、不跳跃）。
// 2) 车道路径（buildLanePath）：
//    格序列 → 连续折线：每个格心按「靠右车道」偏移；路口转弯用二次贝塞尔平滑（切线连续）；
//    高架/地形按 roadElev 与 hgt 插值抬升；返回带累计弧长 s 的 waypoints。
// 3) 车辆持续运行（TrafficSystem）：
//    - 车辆不随“模拟日”重置（旧实现每天重建 → 肉眼可见的突然停顿/瞬移），而是在路网/设施变化时重建；
//    - 每辆车沿弧长 s 前进，速度 v 连续（加速度/减速度受限），前车检测（空间桶 + 前向距离）保持车距，
//      信号灯在停车线前减速停车（红停、黄判断、绿行），到终点/任务点减速停靠后再出发；
//    - 通勤/货运/随机 NPC 车辆：起始点与目的地随机、路程长短随机（短/中/长按权重抽），完成一趟后回家/重新出发。
// 4) 车辆生成（buildVehicles）：OD 通勤与货运、随机 NPC、特殊服务车辆（垃圾车沿路清运→回垃圾站/回收中心、
//    救护车诊所/医院→病患、消防车消防站→火警点、警车巡逻）、公交/出租线路、轨道、航空、水运。
import {
  GRID, N, CELL, ROAD_DEF, ROAD_TURN, ELEV, VEHICLE_DEF, TRAFFIC_SIM, FAC_DEF, SPEEDS, isTrackRoad, trackKindOf, ZGRID, ZSUB,
} from './constants.js';
import { signalStateAt } from './signals.js';
import { DAY, levelOf, commuteSplit, advanceClock } from './daytime.js';
import { facilityConnected } from './facaccess.js';

const HALF = GRID / 2;
const wx = (x) => (x - HALF + 0.5) * CELL;
const wz = (y) => (y - HALF + 0.5) * CELL;
const DX = [0, 1, 0, -1]; // N E S W（格坐标：y 向南）
const DY = [-1, 0, 1, 0];
const BIT = [1, 2, 4, 8];
const DIRS = ['N', 'E', 'S', 'W'];

/** 可复现随机数 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 双线性地面高度（模拟格坐标） */
export function groundAt(city, x, y) {
  const hgt = city.hgt;
  if (!hgt || !hgt.length) return 0;
  const fx = Math.max(0, Math.min(GRID - 1, x));
  const fy = Math.max(0, Math.min(GRID - 1, y));
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const x1 = Math.min(GRID - 1, x0 + 1), y1 = Math.min(GRID - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0;
  const a = hgt[y0 * GRID + x0], b = hgt[y0 * GRID + x1];
  const c = hgt[y1 * GRID + x0], d = hgt[y1 * GRID + x1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

const dirBetween = (a, b) => {
  const dx = (b % GRID) - (a % GRID), dy = ((b / GRID) | 0) - ((a / GRID) | 0);
  if (dy < 0) return 0;
  if (dx > 0) return 1;
  if (dy > 0) return 2;
  return 3;
};

// =====================================================================
// 1) 车道有向图
// =====================================================================
/** 极简堆（数组实现，避免 TypedArray 重建） */
class LaneHeap {
  constructor() { this.k = []; this.v = []; }
  clear() { this.k.length = 0; this.v.length = 0; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v;
    let i = k.length; k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= k[i]) break;
      const tk = k[p]; k[p] = k[i]; k[i] = tk;
      const tv = v[p]; v[p] = v[i]; v[i] = tv;
      i = p;
    }
  }
  pop() {
    const k = this.k, v = this.v;
    const tk = k[0], tv = v[0];
    const lk = k.pop(), lv = v.pop();
    const n = k.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c]; v[i] = v[c];
        i = c;
      }
      k[i] = lk; v[i] = lv;
    }
    this.lastKey = tk;
    return tv;
  }
}

/**
 * 构建车道有向图（在 City._rebuildRoadMasks 之后调用；只在路网变化/读档时重建）。
 * 节点语义：node(i, d) = 车辆位于格 i、行进方向为 d（d: 0 北 1 东 2 南 3 西）的“已驶入”状态。
 *   有效条件：格 i 在 d 方向的来向（opp(d) = (d+2)&3）有道路（mask[i] & BIT[opp(d)]），
 *   即车辆确实可以从那一侧驶入本格（起点的初始状态由 A* 直接松弛，不依赖此条件）。
 * 边：node(i, din) → node(j, dout)，j = i + step(dout)，代价按 dout（直行 / 右转 / 左转 / 掉头）区分。
 * 返回 g：{ nodeOk, nEdge, adjStart, adjE, eFrom, eTo, eLen, eTurn, eOutCell, stamp, dist, prevN }
 */
export function buildLaneGraph(city) {
  const g = city._lane || (city._lane = {});
  const road = city.road, over = city.over, overMask = city.overMask, overAxis = city.overAxis;
  const dualOf = (i) => !!(over && over[i] > 0);
  // 合并掩码：双层交叉格 = 地面层路臂（roadMask，垂直轴）| 桥面层路臂（overMask，桥面轴）
  const mask = city.roadMask;
  const cm = (i) => mask[i] | (dualOf(i) ? overMask[i] : 0);
  const nc = N * 4;
  if (!g.nodeOk) g.nodeOk = new Uint8Array(nc);
  const nodeOk = g.nodeOk;
  nodeOk.fill(0);
  const ML = city.ownedMapList || [];
  const cells = [];
  for (let k = 0; k < ML.length; k++) {
    const i = ML[k];
    if (road[i] && cm(i) && !isTrackRoad(road[i])) cells.push(i); // 轨道不进入汽车车道图
  }
  // 节点有效性：incoming 方向 opp(d) 有路
  for (let k = 0; k < cells.length; k++) {
    const i = cells[k], m = cm(i);
    for (let d = 0; d < 4; d++) if (m & BIT[(d + 2) & 3]) nodeOk[i * 4 + d] = 1;
  }
  const eFrom = [], eTo = [], eLen = [], eOutCell = [], eTurn = [];
  const deg = g.deg && g.deg.length === nc ? g.deg : (g.deg = new Int32Array(nc));
  deg.fill(0);
  for (let k = 0; k < cells.length; k++) {
    const i = cells[k], m = cm(i);
    const x = i % GRID, y = (i / GRID) | 0;
    const dualI = dualOf(i);
    const oa = dualI ? (overAxis[i] | 0) : -1;
    for (let din = 0; din < 4; din++) {
      const from = i * 4 + din;
      if (!nodeOk[from]) continue;
      for (let dout = 0; dout < 4; dout++) {
        if (!(m & BIT[dout])) continue;
        // 双层交叉格：两层各自直行，格内不能换轴/转弯（只能 din === dout）
        if (dualI && dout !== din) continue;
        const nx = x + DX[dout], ny = y + DY[dout];
        if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
        const j = ny * GRID + nx;
        if (!road[j] || !cm(j) || isTrackRoad(road[j])) continue;
        // 双层交叉格：直行方向必须走桥面轴/地面轴对应的那层；且邻格在该轴要有对应路臂
        if (dualI) {
          const ax = (dout === 1 || dout === 3) ? 0 : 1;
          if (ax === oa) { if (!(overMask[i] & BIT[dout])) continue; }
          else { if (!(mask[i] & BIT[dout])) continue; }
        }
        // 单行道（K2 语义）：单行只约束「驶出格 i」——i 是单行且方向不是 dout → 禁止这条边；
        // 驶入单行格（j 是单行）不限制（从路口/对向汇入允许）。双层交叉格的桥面层不受地面层单行约束
        if (city.roadDir) {
          const bit = BIT[dout];
          const oi = onOverAt(city, i, dout);
          if (!oi && city.roadDir[i] && city.roadDir[i] !== bit) continue;
        }
        const to = j * 4 + dout;
        if (!nodeOk[to]) continue;
        const turn = dout === din ? 0 : dout === ((din + 1) & 3) ? 1 : dout === ((din + 3) & 3) ? 2 : 3;
        const ti = dualI && ((dout === 1 || dout === 3) ? 0 : 1) === oa ? over[i] : road[i];
        const tj = dualOf(j) && (((dout === 1 || dout === 3) ? 0 : 1) === (overAxis[j] | 0)) ? over[j] : road[j];
        const R = Math.min(ROAD_TURN[ti] || 0.6, ROAD_TURN[tj] || 0.6);
        let len;
        if (turn === 0) len = 1;
        else if (turn === 3) len = 0.9;
        else len = (1 - R) + Math.PI * 0.5 * R;
        eFrom.push(from); eTo.push(to); eLen.push(len); eOutCell.push(j); eTurn.push(turn);
        deg[from]++;
      }
    }
  }
  const ec = eFrom.length;
  let adjStart = g.adjStart;
  if (!adjStart || adjStart.length !== nc + 1) adjStart = g.adjStart = new Int32Array(nc + 1);
  adjStart.fill(0);
  for (let i = 0; i < nc; i++) adjStart[i + 1] = adjStart[i] + deg[i];
  const adjE = new Int32Array(Math.max(ec, 16));
  const cur = g.cur || (g.cur = new Int32Array(nc));
  cur.fill(0);
  for (let e = 0; e < ec; e++) {
    const f = eFrom[e];
    adjE[adjStart[f] + cur[f]++] = e;
  }
  g.nodeOk = nodeOk;
  g.nEdge = ec;
  g.adjStart = adjStart;
  g.adjE = adjE;
  g.eFrom = eFrom; g.eTo = eTo; g.eLen = eLen; g.eOutCell = eOutCell; g.eTurn = eTurn;
  if (!g.stamp || g.stamp.length < nc) {
    g.stamp = new Int32Array(nc); g.dist = new Float32Array(nc); g.prevN = new Int32Array(nc);
  }
  if (!g.heap) g.heap = new LaneHeap();
  g._sid = 0;
  return g;
}

/** 边的「驶入 j 的方向」：eTo[e] = j*4 + dout */
const eToDir = (e, j) => (e % 4);
/** 某格沿行进方向 d 是否位于桥面层（双层交叉格 + 方向与桥面轴一致） */
function onOverAt(city, cell, d) {
  const over = city.over;
  return !!(over && over[cell] > 0) && (((d === 1 || d === 3) ? 0 : 1) === (city.overAxis[cell] | 0));
}

/** 某节点 (cell*4+d) 在行进方向 d 上所用的道路类型：双层交叉格按轴取桥面/地面 */
function typeAt(city, cell, d) {
  const over = city.over;
  if (over && over[cell] > 0) {
    const ax = (d === 1 || d === 3) ? 0 : 1;
    if ((city.overAxis[cell] | 0) === ax) return over[cell];
  }
  return city.road[cell];
}

/** 一条边的代价（寻路用） */
function edgeCost(city, road, con, truck, bias, e, eOutCell, eTurn, eLen) {
  const j = eOutCell[e];
  const rd = ROAD_DEF[typeAt(city, j, eToDir(e, j))] || ROAD_DEF[1];
  let c = eLen[e] * (26 / Math.max(8, rd.speed));
  if ((city.roadElev && city.roadElev[j]) || (city.over && city.over[j] > 0)) c *= 1.05;
  if (truck && (rd.lanes <= 1 || rd.pedestrian)) c *= 4.0;
  const turn = eTurn[e];
  // 转向代价：左转 0.5 / 右转 0.1 / 掉头（turn=3）6.0 —— 掉头只作最后手段，
  //   否则目的地在后方时 A* 会在路中间直接折返（视觉上就是「突然掉头」）
  if (turn === 2) c += 0.5; else if (turn === 1) c += 0.1; else if (turn === 3) c += 6.0;
  const cg = con ? Math.min(1.5, con[j] || 0) : 0;
  if (cg > 0.05) c *= 1 + cg * cg * 1.4;
  const sigCell = city.junctionRepOf && city.junctionRepOf(j) >= 0 ? city.junctionRepOf(j) : j;
  if (city.signal && city.signal[sigCell] === 1) c += 0.32;
  if (bias > 0) c += bias * ((((e * 2654435761) >>> 0) % 977) / 977);
  return c;
}

/**
 * 道路寻路（A*）：from / to 为道路格索引（4 邻接）。返回 { cells, dist } 或 null。
 * cells 严格相邻、首 = from、尾 = to，全部是道路格。
 *   opts.truck：大车（规避小巷/步行街）；opts.bias：0..1 随机绕行强度（同起终点可走不同但合法的路线）。
 */
export function findRoadRoute(city, from, to, opts = {}) {
  if (from === to) return { cells: [from], dist: 0 };
  if (!(from >= 0 && from < N && to >= 0 && to < N)) return null;
  if (!city.road[from] || !city.road[to]) return null;
  const g = city._lane;
  if (!g || !g.nEdge) return null;
  const nodeOk = g.nodeOk, starts = g.adjStart, AE = g.adjE;
  const eFrom = g.eFrom, eTo = g.eTo, eLen = g.eLen, eOutCell = g.eOutCell, eTurn = g.eTurn;
  const road = city.road, con = city.congestion;
  const over = city.over;
  const dualOf = (i) => !!(over && over[i] > 0);
  const mask = city.roadMask;
  const cm = (i) => mask[i] | (dualOf(i) ? city.overMask[i] : 0);
  const stamp = g.stamp, dist = g.dist, prevN = g.prevN;
  const sid = ++g._sid;
  const heap = g.heap;
  heap.clear();
  const tx = to % GRID, ty = (to / GRID) | 0;
  const H = 0.22;
  const heur = (cell) => (Math.abs((cell % GRID) - tx) + Math.abs(((cell / GRID) | 0) - ty)) * H;
  const bias = opts.bias || 0;
  const truck = !!opts.truck;
  const noFirst = opts.noFirst !== undefined ? opts.noFirst : -1; // 第一步不许走向这个格（绕圈返程：不原路折返）
  const m0 = cm(from);
  if (!m0) return null;
  const fx = from % GRID, fy = (from / GRID) | 0;
  // 起点：直接松弛“第一步”（从 from 向任一可通方向驶出到相邻格 j），初始状态不再区分驶入方向
  let seeded = 0;
  // 双层交叉格：起点的直行方向受自身两层路臂约束
  const dualFrom = dualOf(from), oaFrom = dualFrom ? (city.overAxis[from] | 0) : -1;
  for (let dout = 0; dout < 4; dout++) {
    if (!(m0 & BIT[dout])) continue;
    if (dualFrom) {
      const ax = (dout === 1 || dout === 3) ? 0 : 1;
      if (ax === oaFrom) { if (!(city.overMask[from] & BIT[dout])) continue; }
      else if (!(mask[from] & BIT[dout])) continue;
    }
    const nx = fx + DX[dout], ny = fy + DY[dout];
    if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
    const j = ny * GRID + nx;
    if (j === noFirst) continue; // 绕圈返程：第一步不回头
    if (!road[j] || !cm(j) || isTrackRoad(road[j])) continue;
    if (city.roadDir) {
      const bit = BIT[dout];
      const of = onOverAt(city, from, dout);
      if (!of && city.roadDir[from] && city.roadDir[from] !== bit) continue;
    }
    const to_n = j * 4 + dout;
    if (!nodeOk[to_n]) continue;
    const rd = ROAD_DEF[typeAt(city, j, dout)] || ROAD_DEF[1];
    let c = 1 * (26 / Math.max(8, rd.speed));
    if (truck && (rd.lanes <= 1 || rd.pedestrian)) c *= 4.0;
    const cg = con ? Math.min(1.5, con[j] || 0) : 0;
    if (cg > 0.05) c *= 1 + cg * cg * 1.4;
    const sigCell = city.junctionRepOf && city.junctionRepOf(j) >= 0 ? city.junctionRepOf(j) : j;
    if (city.signal && city.signal[sigCell] === 1) c += 0.32;
    if (stamp[to_n] !== sid || c < dist[to_n]) {
      stamp[to_n] = sid; dist[to_n] = c; prevN[to_n] = -1;
      heap.push(c + heur(j), to_n);
      seeded++;
    }
  }
  if (!seeded) return null;
  if (to === from) return { cells: [from], dist: 0 };
  let goal = -1, guard = 0;
  while (heap.size > 0 && guard++ < 500000) {
    const u = heap.pop();
    const key = heap.lastKey;
    if (stamp[u] !== sid) continue;
    const du = dist[u];
    if (key > du + heur(u >> 2) + 1e-4) continue;
    const cell = u >> 2;
    if (cell === to) { goal = u; break; }
    for (let p = starts[u]; p < starts[u + 1]; p++) {
      const e = AE[p];
      const vnode = eTo[e];
      const c = edgeCost(city, road, con, truck, bias, e, eOutCell, eTurn, eLen);
      const nd = du + c;
      if (stamp[vnode] !== sid || nd < dist[vnode]) {
        stamp[vnode] = sid; dist[vnode] = nd; prevN[vnode] = u;
        heap.push(nd + heur(eOutCell[e]), vnode);
      }
    }
  }
  if (goal < 0) return null;
  // 回溯：节点链（每节点 = 到达的格 + 行进方向）→ 格序列
  const cells = [];
  let cur = goal, g2 = 0;
  while (cur >= 0 && g2++ < 4000) {
    const cc = cur >> 2;
    if (!cells.length || cells[cells.length - 1] !== cc) cells.push(cc);
    cur = prevN[cur];
  }
  cells.reverse();
  if (cells[0] !== from) cells.unshift(from);
  if (cells[cells.length - 1] !== to) cells.push(to);
  return { cells, dist: dist[goal] };
}

// =====================================================================
// 2) 路径 → 车道折线
// =====================================================================
/** 右侧法线（格/世界同向：x 东、z 南）：前进 (dx,dz) → 右 (-dz, dx) */
const rightOf = (dx, dz) => [-dz, dx];

/** 确保格序列 4 邻接：遇到不相邻的两格（如玩家手绘线路跳格/缺格），用路网寻路补齐中间路段 */
export function connectCells(city, cells) {
  if (!cells || cells.length < 2) return cells;
  const out = [cells[0]];
  for (let k = 1; k < cells.length; k++) {
    const a = out[out.length - 1], b = cells[k];
    if (a === b) continue;
    const ax = a % GRID, ay = (a / GRID) | 0, bx = b % GRID, by = (b / GRID) | 0;
    if (Math.abs(ax - bx) + Math.abs(ay - by) === 1) { out.push(b); continue; }
    const r = findRoadRoute(city, a, b, {});
    if (r && r.cells.length >= 2) {
      for (let q = 1; q < r.cells.length; q++) if (r.cells[q] !== out[out.length - 1]) out.push(r.cells[q]);
    } else if (city.road[b]) out.push(b);
  }
  return out;
}

/**
 * 把格序列 cells 转成连续的车道折线（靠右行驶 + 路口贝塞尔平滑 + 高架/地形高度）。
 * 序列不连续时自动用路网补齐（connectCells），保证车辆永远沿道路走、不穿格。
 * 返回 { pts:[{x,z,y,cell,ci,s,elev,dx,dz}], len, cells }。
 */
export function buildLanePath(city, cellsIn, kind = 'car', loop = false) {
  const cells = connectCells(city, cellsIn);
  const n = cells.length;
  if (n < 2) return null;
  const kd = VEHICLE_DEF[kind] || VEHICLE_DEF.car;
  // 车道中心偏移比例：大车更靠车道外侧一点（视觉上不压中线）
  const offFrac = TRAFFIC_SIM.laneOff + Math.min(0.05, ((kd.w || 1.8) - 1.8) * 0.03);
  const road = city.road, elevArr = city.roadElev, mask = city.roadMask;
  const overArr = city.over, overElevArr = city.overElev, overAxisArr = city.overAxis;
  const dualOf = (c) => !!(overArr && overArr[c] > 0);
  // 某格沿行进方向 dir 是否在桥面层（双层交叉格：桥面轴与行进方向同轴）
  const onOver = (c, dir) => dualOf(c) && ((dir === 1 || dir === 3) ? 0 : 1) === (overAxisArr[c] | 0);
  // 某格沿行进方向 dir 的实际道路类型
  const typeOn = (c, dir) => (onOver(c, dir) ? overArr[c] : road[c]);
  const pts = [];
  const pushPt = (x, z, cell, ci, dir) => {
    const last = pts[pts.length - 1];
    if (last && Math.abs(last.x - x) < 1e-4 && Math.abs(last.z - z) < 1e-4) return;
    const oL = onOver(cell, dir);
    const elev = oL ? (overElevArr[cell] | 0) : (elevArr ? (elevArr[cell] | 0) : 0);
    const def = ROAD_DEF[typeOn(cell, dir)] || ROAD_DEF[1];
    const rw = def.width;
    // 路面高度：地面路用纵断面设计高程（roadDeck，含削填）；高架/桥面 = 地形 + 高度级 × 层高
    const deck = !elev && city.roadDeck && city.roadDeck[cell] > -900 ? city.roadDeck[cell] : null;
    const y = deck !== null ? deck : groundAt(city, x / CELL + HALF - 0.5, z / CELL + HALF - 0.5) + elev * ELEV.height;
    // 朝向在最后统一计算（点数少，后面一遍）
    pts.push({ x, z, y, cell, ci, elev, rw, s: 0, dx: 0, dz: 1 });
  };
  // 靠右车道中心相对道路中线的距离：最外侧车道中心 = 半路宽 - 半车道宽（按车道数自适应）
  const laneOff = (cell, dir) => {
    const def = ROAD_DEF[typeOn(cell, dir)] || ROAD_DEF[1];
    const laneW = def.laneW || def.width;
    return Math.max(0, def.width * 0.5 - laneW * (0.5 + (offFrac - 0.5) * 0.5));
  };
  const degOf = (cell) => {
    const m = (mask[cell] || 0);
    return (m & 1 ? 1 : 0) + (m & 2 ? 1 : 0) + (m & 4 ? 1 : 0) + (m & 8 ? 1 : 0);
  };
  const center = (cell) => [wx(cell % GRID), wz((cell / GRID) | 0)];
  for (let k = 0; k < n; k++) {
    const cell = cells[k];
    const [cx, cz] = center(cell);
    const dIn = k > 0 ? dirBetween(cells[k - 1], cell) : -1;
    const dOut = k < n - 1 ? dirBetween(cell, cells[k + 1]) : -1;
    const dirC = dIn >= 0 ? dIn : dOut; // 该格的行进方向（双层交叉格两层各自直行，dIn === dOut）
    const off = laneOff(cell, dirC);
    if (k === 0) {
      // 起点：沿驶出方向的车道点
      const d = dOut >= 0 ? dOut : 0;
      const [rx, rz] = rightOf(DX[d], DY[d]);
      pushPt(cx + rx * off, cz + rz * off, cell, k, d);
      continue;
    }
    if (k === n - 1) {
      // 环线闭合：终点格 = 起点格 → 补一段“驶入 → 驶出（朝第 2 格）”的平滑转弯，回绕时位置/朝向连续
      if (loop && n >= 3 && cell === cells[0]) {
        const dIn2 = dIn;
        const dOut2 = dirBetween(cells[n - 1], cells[1]);
        // 环线拐角（含只有两臂的矩形环拐角，不再要求 deg>=3）也画圆弧，回绕处朝向/位置连续
        if (dIn2 !== dOut2 && dOut2 !== ((dIn2 + 2) & 3)) {
          const R = Math.min(ROAD_TURN[road[cell]] || 0.6, 0.66) * CELL * 0.55;
          const [rix, riz] = rightOf(DX[dIn2], DY[dIn2]);
          const ax = cx + rix * off - DX[dIn2] * R, az = cz + riz * off - DY[dIn2] * R;
          // 终点恰好落在路径起点（pts[0]）上：回绕时位置零跳变
          const p0 = pts[0];
          const cx2 = p0.x, cz2 = p0.z;
          const vx = cx2 - ax, vz = cz2 - az;
          const t2 = Math.max(0, vx * DX[dIn2] + vz * DY[dIn2]);
          const bx = ax + DX[dIn2] * t2, bz = az + DY[dIn2] * t2;
          const SEG = 7;
          for (let q = 0; q <= SEG; q++) {
            const u = q / SEG, iu = 1 - u;
            pushPt(iu * iu * ax + 2 * iu * u * bx + u * u * cx2, iu * iu * az + 2 * iu * u * bz + u * u * cz2, cell, k, dIn);
          }
          continue;
        }
      }
      // 终点：沿驶入方向的车道点
      const [rx, rz] = rightOf(DX[dIn], DY[dIn]);
      pushPt(cx + rx * off, cz + rz * off, cell, k, dIn);
      continue;
    }
    if (dIn !== dOut && dOut === ((dIn + 2) & 3) && dIn >= 0) {
      // U 形掉头（死胡同折返 / 路口掉头）：半椭圆回环，并按弧长等距重采样（否则切线角度在顶端会挤成一团）。
      //   横向从 +b 绕到 −b（b = max(车道偏移, 0.19 格)），纵向向前鼓出 a = 0.45 格（不出本格）。
      //   弧长 ≈ 1.03 格 → 车头在弧上以约 3 rad/s 匀速转完 180°，不再原地翻头。
      const [ux, uz] = rightOf(DX[dIn], DY[dIn]);
      const bLat = Math.max(off, 0.19 * CELL);
      const aLon = 0.45 * CELL;
      const K = 96;
      const tmp = [];
      let alen = 0;
      for (let q = 0; q <= K; q++) {
        const ph = Math.PI * (q / K);
        const px = cx + ux * bLat * Math.cos(ph) + DX[dIn] * aLon * Math.sin(ph);
        const pz = cz + uz * bLat * Math.cos(ph) + DY[dIn] * aLon * Math.sin(ph);
        if (q > 0) alen += Math.hypot(px - tmp[q - 1].x, pz - tmp[q - 1].z);
        tmp.push({ x: px, z: pz, s: alen });
      }
      const SEG = 16;
      let qi = 0;
      for (let q = 0; q <= SEG; q++) {
        const target = (q / SEG) * alen;
        while (qi < K - 1 && tmp[qi + 1].s < target) qi++;
        const u = tmp[qi].s === tmp[qi + 1].s ? 0 : (target - tmp[qi].s) / (tmp[qi + 1].s - tmp[qi].s);
        const px = tmp[qi].x + (tmp[qi + 1].x - tmp[qi].x) * Math.max(0, Math.min(1, u));
        const pz = tmp[qi].z + (tmp[qi + 1].z - tmp[qi].z) * Math.max(0, Math.min(1, u));
        pushPt(px, pz, cell, k, dIn);
      }
    } else if (dIn !== dOut && dIn >= 0 && dOut >= 0) {
      // 路口转向（右转 / 左转，含两臂 L 形拐角与环线拐角）：真正的 90° 圆弧。
      //   圆心 O 取「同时在入车道右侧（右转）或左侧（左转）R、且在出车道同侧 R」的点：
      //     O = P_in + σ·R·u_in + t·d_in，由 dot(O − P_out, u_out) = σ·R 解出 t；
      //   切点 A = O − σ·R·u_in（在入车道上）、C = O − σ·R·u_out（在出车道上），扫过 90° 到 C。
      //   弧长 = π/2·R（右转 R≈0.42 格 → 0.66 格；左转 R≈0.55 格 → 0.86 格）→ 车头在弧上匀速转完。
      const rightTurn = dOut === ((dIn + 1) & 3);
      const R = (rightTurn ? 0.42 : 0.55) * CELL * Math.min(1.15, 0.9 + (ROAD_TURN[road[cell]] || 0.6) * 0.25);
      const sg = rightTurn ? 1 : -1;
      const [uix, uiz] = rightOf(DX[dIn], DY[dIn]);
      const [uox, uoz] = rightOf(DX[dOut], DY[dOut]);
      const pinx = cx + uix * off, pinz = cz + uiz * off;
      const poutx = cx + uox * off, poutz = cz + uoz * off;
      const du = DX[dIn] * uox + DY[dIn] * uoz;
      const t = (sg * R - ((pinx - poutx) * uox + (pinz - poutz) * uoz)) / (Math.abs(du) > 1e-6 ? du : 1);
      const ox = pinx + sg * R * uix + t * DX[dIn];
      const oz = pinz + sg * R * uiz + t * DY[dIn];
      const a0 = Math.atan2(-sg * uix, -sg * uiz); // 入口切点 A 相对圆心的角度
      const dir = -sg;                             // 右转顺时针（角度减小）、左转逆时针（角度增大）
      const SEG = 8;
      for (let q = 0; q <= SEG; q++) {
        const aa = a0 + dir * (Math.PI / 2) * (q / SEG);
        pushPt(ox + Math.sin(aa) * R, oz + Math.cos(aa) * R, cell, k, dIn);
      }
    } else {
      // 直行：本格中心靠右车道点
      const [rx, rz] = rightOf(DX[dIn], DY[dIn]);
      pushPt(cx + rx * off, cz + rz * off, cell, k, dIn);
    }
  }
  if (pts.length < 2) return null;
  // 累计弧长 + 朝向
  // 弧长 s 的单位 = 格（1 格 = CELL 世界单位），与 TRAFFIC_SIM 的间距/预瞄/停车线参数一致
  let acc = 0;
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k];
    if (k > 0) acc += Math.hypot(p.x - pts[k - 1].x, p.z - pts[k - 1].z) / CELL;
    p.s = acc;
  }
  for (let k = 0; k < pts.length; k++) {
    const a = pts[Math.max(0, k - 1)], b = pts[Math.min(pts.length - 1, k + 1)];
    const dx = b.x - a.x, dz = b.z - a.z;
    const d = Math.hypot(dx, dz) || 1;
    pts[k].dx = dx / d; pts[k].dz = dz / d;
  }
  return { pts, len: acc, cells: cells.slice() };
}

/** 折线上按弧长 s 取位置/朝向 */
export function sampleLanePath(path, s) {
  const P = path.pts;
  const n = P.length;
  if (s <= 0) return { x: P[0].x, z: P[0].z, y: P[0].y, dx: P[0].dx, dz: P[0].dz, cell: P[0].cell, ci: P[0].ci, s: 0 };
  if (s >= path.len) { const p = P[n - 1]; return { x: p.x, z: p.z, y: p.y, dx: p.dx, dz: p.dz, cell: p.cell, ci: p.ci, s: path.len }; }
  let lo = 0, hi = n - 1;
  while (lo + 1 < hi) { const m = (lo + hi) >> 1; if (P[m].s <= s) lo = m; else hi = m; }
  const a = P[lo], b = P[lo + 1];
  const seg = b.s - a.s;
  const t = seg > 1e-6 ? (s - a.s) / seg : 0;
  // 朝向同样在两点间插值并归一化：段内切线连续变化（不再整段取 a 点朝向、到 waypoint 处硬跳）
  let dx = a.dx + (b.dx - a.dx) * t, dz = a.dz + (b.dz - a.dz) * t;
  const dl = Math.hypot(dx, dz) || 1;
  dx /= dl; dz /= dl;
  return {
    x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, y: a.y + (b.y - a.y) * t,
    dx, dz, cell: a.cell, ci: a.ci, s,
  };
}

// =====================================================================
// 3) 车辆生成
// =====================================================================
const laneOkFor = (city, cell, kind) => {
  if (!(cell >= 0 && cell < N)) return false;
  const t = city.road[cell];
  if (!t) return false;
  const d = ROAD_DEF[t];
  if (!d) return false;
  if (kind === 'truck' || kind === 'bus' || kind === 'dumpTruck' || kind === 'firetruck' || kind === 'garbageTruck') {
    if (d.lanes <= 1 || d.pedestrian) return false;
  }
  return true;
};

const nearestRoad = (city, x, y, maxR = 6) => {
  if (city.road[y * GRID + x]) return y * GRID + x;
  for (let r = 1; r <= maxR; r++) {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
      const i = ny * GRID + nx;
      if (city.road[i]) return i;
    }
  }
  return -1;
};

/** 设施外圈最近的道路格（服务车辆基地出入口） */
const facilityRoad = (city, f) => {
  const def = FAC_DEF[f.type];
  const sz = def.size || 2;
  const cx = f.x + (sz - 1) / 2, cy = f.y + (sz - 1) / 2;
  // 在设施外圈 r=1..R 逐圈找最近的道路格（真实出入口：靠设施最近的路边）
  let best = -1, bd = Infinity;
  const R = 7;
  for (let r = 1; r <= R && best < 0; r++) {
    for (let y = f.y - r; y <= f.y + sz - 1 + r; y++) {
      for (let x = f.x - r; x <= f.x + sz - 1 + r; x++) {
        if (x < 0 || y < 0 || x >= GRID || y >= GRID) continue;
        // 只取外圈（r 环）
        const inX = x >= f.x - (r - 1) && x <= f.x + sz - 1 + (r - 1);
        const inY = y >= f.y - (r - 1) && y <= f.y + sz - 1 + (r - 1);
        if (r > 1 && (inX && inY)) continue;
        const i = y * GRID + x;
        if (!city.road[i]) continue;
        const d = Math.hypot(x - cx, y - cy);
        if (d < bd) { bd = d; best = i; }
      }
    }
  }
  if (best < 0) best = nearestRoad(city, Math.round(cx), Math.round(cy), 10);
  return best;
};

/** 能够派服务车的设施：必须接入道路（facilityRoad 找到的基地出入口必须可通行） */
function serviceFacilities(city, cov) {
  const out = [];
  for (const f of city.facilities || []) {
    const d = FAC_DEF[f.type];
    if (!d || d.cov !== cov) continue;
    if (!facilityConnected(city, f)) continue; // 未接路设施不工作：不派车
    if (facilityRoad(city, f) < 0) continue;
    out.push(f);
  }
  return out;
}

/** 设施/建筑可用的“服务点”道路格列表：建成区（有建筑的住宅/商业/工业）附近道路（按城市 + 分区组缓存） */
function serviceTargets(city, zones) {
  const key = zones.slice().sort().join(',');
  const cache = city._svcTargets || (city._svcTargets = new Map());
  // 缓存键：路网/设施签名 + 天数（建筑等级变化按天生效；同一天内多次调用直接复用，避免重复扫 26 万分区格）
  const sig = (city._roadMetaSigVal || 0) + '|' + Math.floor(city.day || 0);
  const hit = cache.get(key);
  if (hit && hit.sig === sig) return hit.list;
  const out = [];
  const ZL = city.ownedZoneList || [];
  for (let k = 0; k < ZL.length; k++) {
    const a = ZL[k];
    if (!(city.bldLvl[a] > 0)) continue;
    if (!zones.includes(city.zone[a])) continue;
    const adj = city._adjRoadCellOf(a);
    if (adj >= 0) out.push(adj);
  }
  cache.set(key, { sig, list: out });
  return out;
}

/** 在路网上随机找一个目标格：从 start 起算，路程（曼哈顿距离）落在 [lo, hi] 的随机道路格 */
function randomRoadTarget(city, start, lo, hi, kind, rng) {
  const pool = city._vehRoadPool || (city._vehRoadPool = []);
  // 缓存键只看「路网签名 + 已购格数」：旧代码还比较 pool.length !== ownedMapList.length ——
  // pool 只装可通行道路格（比 ownedMapList 少），条件永远成立 → 每次调用都重扫 6.5 万格重建（266ms 热点）
  const poolSig = (city._roadMetaSigVal || 0) + ':' + city.ownedMapList.length;
  if (city._vehPoolSig !== poolSig) {
    // 重建候选池（只含可通行道路格）
    pool.length = 0;
    for (const i of city.ownedMapList) if (laneOkFor(city, i, 'car')) pool.push(i);
    city._vehPoolSig = poolSig;
  }
  if (!pool.length) return -1;
  const sx = start % GRID, sy = (start / GRID) | 0;
  for (let t = 0; t < 24; t++) {
    const c = pool[Math.floor(rng() * pool.length)];
    const d = Math.abs((c % GRID) - sx) + Math.abs(((c / GRID) | 0) - sy);
    if (d >= lo && d <= hi && laneOkFor(city, c, kind)) return c;
  }
  return -1;
}

/** 生成一次服务车任务（基地 → 服务点… → 基地）：返回 { cells, works, vmax } 或 null */
function makeServiceMission(city, kind, role, rng) {
    const covOf = { garbage: 'trash', ambulance: 'health', fire: 'fire', police: 'police' }[role];
    const facs = serviceFacilities(city, covOf);
    if (!facs.length) return null;
    const f = facs[Math.floor(rng() * facs.length)];
    const base = facilityRoad(city, f);
    if (base < 0 || !laneOkFor(city, base, kind)) return null;
    const truck = kind === 'garbageTruck' || kind === 'firetruck';
    let targets = [];
    let visits, lo, hi, work;
    if (role === 'garbage') {
      // 垃圾车：沿路连续清理多个住宅/商业点（由近到远），再回垃圾站/回收中心
      const pool = serviceTargets(city, [1, 2]).filter((c) => laneOkFor(city, c, kind));
      if (!pool.length) return null;
      visits = 2 + Math.floor(rng() * 3);
      // 从 base 附近挑起点：按曼哈顿距离排序，取最近的若干里随机一个起点，然后逐步向外
      const cand = pool.map((c) => ({ c, d: Math.abs((c % GRID) - (base % GRID)) + Math.abs(((c / GRID) | 0) - ((base / GRID) | 0)) }))
        .filter((o) => o.d > 1).sort((a, b) => a.d - b.d);
      if (!cand.length) return null;
      // 随机起点（前 12 个近点里），随后每次从剩余中挑“最近 8 个里的随机一个” → 路线像巡回清运、长短随机
      let idx = Math.floor(rng() * Math.min(cand.length, 12));
      targets.push(cand[idx].c);
      let cur = cand[idx];
      for (let k = 1; k < visits; k++) {
        const near = cand.filter((o) => !targets.includes(o.c) && o.d > 1)
          .map((o) => ({ c: o.c, d: Math.abs((o.c % GRID) - (cur.c % GRID)) + Math.abs(((o.c / GRID) | 0) - ((cur.c / GRID) | 0)) }))
          .sort((a, b) => a.d - b.d).slice(0, 8);
        if (!near.length) break;
        const pick = near[Math.floor(rng() * near.length)];
        targets.push(pick.c); cur = pick;
      }
      work = 1.1 + rng() * 0.5;
    } else if (role === 'ambulance') {
      const pool = serviceTargets(city, [1]).filter((c) => laneOkFor(city, c, kind));
      if (!pool.length) return null;
      targets = [pool[Math.floor(rng() * pool.length)]];
      visits = 1; work = 1.1 + rng() * 0.4;
    } else if (role === 'fire') {
      // 有火点时优先出警到火点（取离基地最近的火点），否则随机巡检
      const fires = (city.fires || []).filter((f) => city.bldLvl[f.anchor] > 0);
      if (fires.length) {
        let best = -1, bd = Infinity;
        for (const f of fires) {
          const a = f.anchor;
          const zx = a % ZGRID, zy = (a / ZGRID) | 0;
          const mx = Math.floor(zx / ZSUB), my = Math.floor(zy / ZSUB);
          const adj = city._adjRoadCellOf(a);
          const cell = adj >= 0 ? adj : (my * GRID + mx);
          if (!laneOkFor(city, cell, kind)) continue;
          const d = Math.abs((cell % GRID) - (base % GRID)) + Math.abs(((cell / GRID) | 0) - ((base / GRID) | 0));
          if (d < bd) { bd = d; best = cell; }
        }
        if (best >= 0) { targets = [best]; visits = 1; work = 1.6 + rng() * 0.8; }
      }
      if (!targets.length) {
        const pool = serviceTargets(city, [2, 3]).filter((c) => laneOkFor(city, c, kind));
        if (!pool.length) return null;
        targets = [pool[Math.floor(rng() * pool.length)]];
        visits = 1; work = 1.2 + rng() * 0.5;
      }
    } else {
      // 巡逻：随机 1~2 个巡逻点
      visits = 1 + (rng() < 0.5 ? 1 : 0);
      for (let k = 0; k < visits; k++) {
        const t = randomRoadTarget(city, k === 0 ? base : targets[k - 1], 6, 40, kind, rng);
        if (t >= 0) targets.push(t);
      }
      if (!targets.length) return null;
      work = 1.0 + rng() * 0.4;
    }
    // 拼路径：base → targets... → base
    const cells = [];
    const stopCi = []; // 停靠点对应的 cells 索引
    const pushCells = (cc) => { for (const c of cc) if (!cells.length || cells[cells.length - 1] !== c) cells.push(c); };
    pushCells([base]);
    let cur = base;
    for (const tg of targets) {
      const r = findRoadRoute(city, cur, tg, { truck, bias: 0.03 });
      if (!r || r.cells.length < 2) continue;
      pushCells(r.cells);
      stopCi.push(cells.length - 1);
      cur = tg;
    }
    if (!stopCi.length) return null;
    const back = findRoadRoute(city, cur, base, { truck, bias: 0.03 });
    if (!back || back.cells.length < 2) {
      // 回不去就沿原路返回
      for (let k = cells.length - 2; k >= 0; k--) cells.push(cells[k]);
    } else pushCells(back.cells);
    const path = buildLanePath(city, cells, kind);
    if (!path || path.len < 2) return null;
    // 停靠点弧长：在 path.pts 中找 ci === stopCi 的第一个点；终点为 path.len（回站）
    const works = [];
    for (const ci of stopCi) {
      const wp = path.pts.find((p) => p.ci >= ci);
      if (wp) works.push({ s: wp.s, work: work + rng() * 0.4 });
    }
    works.push({ s: path.len, work: 3.0 });
    return { cells, works, vmax: role === 'garbage' ? 4.6 : role === 'fire' ? 6.4 : role === 'ambulance' ? 7.0 : 7.4 };
  
}

/**
 * 生成初始车辆集合（TrafficSystem.rebuild 调用）。
 * 返回 { list, stats }。
 */
export function buildVehicles(city) {
  const rng = mulberry32(20260101 ^ Math.floor(city.day || 0) * 2654435761);
  const list = [];
  const stats = { od: 0, npc: 0, inbound: 0, bus: 0, taxi: 0, rail: 0, air: 0, sea: 0, garbage: 0, ambulance: 0, fire: 0, police: 0 };
  const MAX = TRAFFIC_SIM.maxVeh;
  const roadPool = [];
  for (const i of city.ownedMapList || []) if (city.road[i]) roadPool.push(i);
  if (!roadPool.length) return { list, stats };

  const addVehicle = (kind, cells, extra = {}) => {
    if (list.length >= MAX) return null;
    const path = buildLanePath(city, cells, kind, !!extra.loop);
    if (!path || path.len < 0.9) return null;
    const kd = VEHICLE_DEF[kind] || VEHICLE_DEF.car;
    const base = kd.speed || 7.5;
    const v = {
      id: list.length, kind, path, loop: !!extra.loop,
      vmax: Math.min(base, extra.vmax || base) * (0.86 + rng() * 0.26) * 0.62,
      s: 0, v: 0, x: path.pts[0].x, z: path.pts[0].z, y: path.pts[0].y, yaw: Math.atan2(path.pts[0].dx, path.pts[0].dz),
      role: extra.role || 'npc', service: !!extra.service, track: !!extra.track, air: !!extra.air, sea: !!extra.sea,
      works: extra.works || null, _wi: 0, state: 'run', _workT: 0,
      _dwell: 0, _vis: true, _tint: rng(), _seed: list.length,
      _maxLeg: extra.maxLeg || 0,
      _odRef: null, _dir: 1, _retiring: false, _retireAcc: 0,
    };
    if (extra.loop && extra.off) v.s = (extra.off % 1) * path.len;
    else if (extra.s0) v.s = Math.min(path.len - 0.1, extra.s0);
    const p = sampleLanePath(path, v.s);
    v.x = p.x; v.z = p.z; v.y = p.y; v.yaw = Math.atan2(p.dx, p.dz);
    v.v = Math.min(v.vmax, 1.2);
    list.push(v);
    return v;
  };

  // ------------------------------------------------------------------
  // A) 特殊服务车辆：基地 ↔ 服务点（沿道路寻路）
  // ------------------------------------------------------------------
  const servicePlan = [
    ['garbage', 'garbageTruck', 3],
    ['ambulance', 'ambulance', 2],
    ['fire', 'firetruck', 2],
    ['police', 'policeCar', 2],
  ];
  for (const [role, kind, n] of servicePlan) {
    const facs = serviceFacilities(city, { garbage: 'trash', ambulance: 'health', fire: 'fire', police: 'police' }[role]);
    if (!facs.length) continue;
    for (let q = 0; q < n; q++) {
      const m = makeServiceMission(city, kind, role, rng);
      if (!m) continue;
      const v = addVehicle(kind, m.cells, { role, service: true, works: m.works, vmax: m.vmax, loop: false, off: 0 });
      if (v) {
        // 初始位置错开：放到路线不同进度上
        v.s = Math.min(v.path.len - 0.5, (q / n + rng() * 0.3) * v.path.len);
        const p = sampleLanePath(v.path, v.s);
        v.x = p.x; v.z = p.z; v.y = p.y; v.yaw = Math.atan2(p.dx, p.dz);
        // 跳过已经越过（进度上）的服务点
        while (v._wi < v.works.length && v.works[v._wi].s < v.s + 0.5) v._wi++;
        stats[role]++;
      }
    }
  }

  // ------------------------------------------------------------------
  // B) 通勤 / 货运（OD）+ 随机 NPC 车辆
  // ------------------------------------------------------------------
  const od = city._od || [];
  const odIdx = [];
  const inboundIdx = [];
  for (let k = 0; k < od.length; k++) {
    const o = od[k];
    if (!o || o.a <= 0) continue;
    if (!laneOkFor(city, o.s, 'car')) continue;
    if (o.d < 0) { if (!o.path || o.path.length < 3) continue; odIdx.push(k); }
    else if (o.k === -2) { if (laneOkFor(city, o.d, 'car') && o.s !== o.d) inboundIdx.push(k); }
    else if (!laneOkFor(city, o.d, 'car') || o.s === o.d) continue;
    else odIdx.push(k);
  }
  // 通勤/货运：从 OD 随机抽（按流量加权），起终点真实、路径由寻路确定
  const odWeight = (k) => Math.min(6, Math.max(0.5, od[odIdx[k]].a || 1));
  let totW = 0;
  for (let k = 0; k < odIdx.length; k++) totW += odWeight(k);
  const pickOd = () => {
    if (!odIdx.length) return null;
    let r = rng() * totW;
    for (let k = 0; k < odIdx.length; k++) {
      r -= odWeight(k);
      if (r <= 0) return od[odIdx[k]];
    }
    return od[odIdx[odIdx.length - 1]];
  };
  const odTrip = (o, idx) => {
    const isGoods = o.k === -1;
    let kind;
    const r = rng();
    if (isGoods) kind = r < 0.45 ? 'truck' : r < 0.72 ? 'dumpTruck' : 'van';
    else kind = r < 0.44 ? 'car' : r < 0.64 ? 'hatch' : r < 0.76 ? 'pickup' : r < 0.88 ? 'van' : 'car';
    if (o.d < 0) {
      // 外部通勤（驶出）：沿边界方向（o.path 是 边界→住宅，这里反向：住宅→边界）
      const p = o.path.slice().reverse();
      if (p.length < 2 || !laneOkFor(city, p[0], 'car')) return null;
      return { kind: 'car', cells: p, role: 'commute', vmax: VEHICLE_DEF.car.speed };
    }
    if (o.k === -2) {
      // 外部来车（驶入）：从连接口（o.s）开进城市到岗位（o.d）
      if (!Array.isArray(o.path) || o.path.length < 2) return null;
      let cells = o.path;
      if (cells[0] !== o.s || cells[cells.length - 1] !== o.d) return null;
      return { kind: 'car', cells: cells.slice(), role: 'inbound', vmax: VEHICLE_DEF.car.speed };
    }
    const truck = kind === 'truck' || kind === 'dumpTruck';
    // 大车不走小巷/步行街：按车道图权重规避；若终点本身是大车不可达的格则换小车
    if (truck && (!laneOkFor(city, o.s, kind) || !laneOkFor(city, o.d, kind))) kind = 'car';
    // 使用 OD 已解析好的路径（真实、按路网），否则现场 A*
    let cells = null;
    if (!truck && Array.isArray(o.path) && o.path.length >= 2 && o.path[0] === o.s && o.path[o.path.length - 1] === o.d) {
      cells = o.path;
    } else {
      const r2 = findRoadRoute(city, o.s, o.d, { truck, bias: 0.02 + rng() * 0.03 });
      if (r2) cells = r2.cells;
    }
    if (!cells || cells.length < 2) return null;
    return { kind, cells, role: isGoods ? 'goods' : 'commute', vmax: VEHICLE_DEF[kind].speed };
  };
  // 车流规模按路网规模缩放：小车网少放车、大车网多放车，避免小图上“堵成一锅粥”
  const roadCells = roadPool.length;
  const budget = Math.max(20, Math.min(MAX, Math.round(roadCells * 0.42)));
  // 初始比例：OD 约 52% + 随机 NPC 18% + 服务车辆（固定）+ 公交/轨道等
  const odTarget = Math.min(odIdx.length ? odIdx.length * 2 : 20, Math.max(6, Math.round(budget * 0.5)));
  // 打乱 OD 顺序：让生成的车辆分散在不同起终点（而不是集中在前几条 OD）
  for (let k = odIdx.length - 1; k > 0; k--) { const j = Math.floor(rng() * (k + 1)); const t = odIdx[k]; odIdx[k] = odIdx[j]; odIdx[j] = t; }
  let oi = 0, guard = 0;
  while (stats.od < odTarget && guard++ < 600 && list.length < MAX - 30) {
    const o = odIdx.length ? od[odIdx[oi++ % odIdx.length]] : null;
    if (!o) break;
    const t = odTrip(o, stats.od);
    if (!t) continue;
    const v = addVehicle(t.kind, t.cells, { role: t.role, vmax: t.vmax, s0: 0 });
    if (v) {
      v._odRef = o; v._dir = 1;
      // 初始位置随机错开（车流铺满整条路，而不是全挤在起点）
      v.s = rng() * v.path.len * 0.95;
      const p = sampleLanePath(v.path, v.s);
      v.x = p.x; v.z = p.z; v.y = p.y; v.yaw = Math.atan2(p.dx, p.dz);
      stats.od++;
    }
  }
  // ---- 从城市出入口驶入的外来车辆（必须有连接口；没有连接 = 没有外来车流） ----
  const conns = (city.connections || []).filter((cn) => laneOkFor(city, cn.cell, 'car'));
  if (conns.length) {
    const inTarget = Math.min(16, Math.max(2, Math.round(conns.length * 2.2 + Math.min(8, budget * 0.05))));
    let inN = 0, gIn = 0;
    while (inN < inTarget && gIn++ < 300 && list.length < MAX - 24) {
      // 优先用当天解析出的“外来通勤”OD（真实从连接口到岗位）
      let o = null;
      if (inboundIdx.length) {
        const k = inboundIdx[Math.floor(rng() * inboundIdx.length)];
        const cand = od[k];
        if (cand && Array.isArray(cand.path) && cand.path.length >= 3 && laneOkFor(city, cand.path[cand.path.length - 1], 'car')) o = cand;
      }
      let cells = null, kindRole = 'inbound';
      if (o) cells = o.path.slice();
      else {
        // 没有 OD 样本时：随机从某个连接口驶入，到内部某个随机目的地下车/卸货
        const cn = conns[Math.floor(rng() * conns.length)];
        const r = rng();
        const lo = r < 0.5 ? 4 : r < 0.82 ? 10 : 20;
        const hi = r < 0.5 ? 10 : r < 0.82 ? 24 : 50;
        const dest = randomRoadTarget(city, cn.cell, lo, hi, 'car', rng);
        if (dest < 0) continue;
        const route = findRoadRoute(city, cn.cell, dest, { bias: 0.03 + rng() * 0.03 });
        if (!route || route.cells.length < 3) continue;
        cells = route.cells;
      }
      if (!cells || cells.length < 2) continue;
      const rr = rng();
      const kind = rr < 0.5 ? 'car' : rr < 0.72 ? 'hatch' : rr < 0.86 ? 'van' : 'pickup';
      const v = addVehicle(kind, cells, { role: kindRole, vmax: VEHICLE_DEF[kind].speed });
      if (v) {
        v.s = rng() * v.path.len * 0.4; // 从连接口附近驶入
        const p = sampleLanePath(v.path, v.s);
        v.x = p.x; v.z = p.z; v.y = p.y; v.yaw = Math.atan2(p.dx, p.dz);
        inN++;
        stats.inbound = (stats.inbound || 0) + 1;
      }
    }
  }

  // 随机 NPC 车辆：起终点随机、路程长短随机（短程多、长途少）
  const npcTarget = Math.max(3, Math.round(budget * 0.16));
  guard = 0;
  while (stats.npc < npcTarget && guard++ < 500 && list.length < MAX - 20) {
    const a = roadPool[Math.floor(rng() * roadPool.length)];
    if (!laneOkFor(city, a, 'car')) continue;
    const r = rng();
    const lo = r < 0.45 ? 3 : r < 0.78 ? 9 : 20;
    const hi = r < 0.45 ? 9 : r < 0.78 ? 22 : 60;
    const b = randomRoadTarget(city, a, lo, hi, 'car', rng);
    if (b < 0) continue;
    const route = findRoadRoute(city, a, b, { bias: 0.03 + rng() * 0.04 });
    if (!route || route.cells.length < 3) continue;
    const rr = rng();
    const kind = rr < 0.46 ? 'car' : rr < 0.68 ? 'hatch' : rr < 0.8 ? 'pickup' : rr < 0.92 ? 'van' : 'taxi';
    const v = addVehicle(kind, route.cells, { role: 'npc', vmax: VEHICLE_DEF[kind].speed });
    if (v) {
      v.s = rng() * v.path.len * 0.8;
      const p = sampleLanePath(v.path, v.s);
      v.x = p.x; v.z = p.z; v.y = p.y; v.yaw = Math.atan2(p.dx, p.dz);
      // NPC 的随机目的地（到达后换一个随机目的地继续开 → 持续随机车流）
      v._npcGoal = b;
      stats.npc++;
    }
  }

  // ------------------------------------------------------------------
  // C) 公交 / 出租（沿玩家线路循环）
  // ------------------------------------------------------------------
  for (const l of city.lines || []) {
    if (!l.cells || l.cells.length < 2) continue;
    const cc = [];
    for (const [x, y] of l.cells) {
      if (x < 0 || y < 0 || x >= GRID || y >= GRID) continue;
      const i = y * GRID + x;
      if (!city.road[i]) continue;
      if (!cc.length || cc[cc.length - 1] !== i) cc.push(i);
    }
    if (cc.length < 2) continue;
    const isBus = l.type === 'bus', isTaxi = l.type === 'taxi';
    if (!isBus && !isTaxi) continue;
    // 首尾相邻 → 闭合成环；若玩家铺的不是环线（首尾不相邻）→ 走“往返”闭环（去程 + 回程）
    const a0 = cc[0], a1 = cc[cc.length - 1];
    const ring = Math.abs((a0 % GRID) - (a1 % GRID)) + Math.abs(((a0 / GRID) | 0) - ((a1 / GRID) | 0)) === 1;
    let baseCells;
    if (ring) { baseCells = cc.concat([a0]); }
    else { const back = cc.slice(0, -1).reverse(); baseCells = cc.concat(back); }
    const n = isBus ? Math.min(6, Math.max(2, Math.round(baseCells.length / 14))) : Math.min(3, Math.max(1, Math.round(baseCells.length / 20)));
    for (let q = 0; q < n; q++) {
      const rev = isBus && (q & 1) === 1 && ring;
      const cells = rev ? baseCells.slice().reverse() : baseCells.slice();
      const v = addVehicle(isBus ? 'bus' : 'taxi', cells, {
        role: isBus ? 'bus' : 'taxi', loop: true, off: q / n + rng() * 0.03, vmax: isBus ? 4.8 : 7.2,
      });
      if (v) { v.lineId = l.id; v.lineType = isBus ? 'bus' : 'taxi'; if (isBus) stats.bus++; else stats.taxi++; }
    }
  }

  // ------------------------------------------------------------------
  // D) 火车 / 地铁 / 公交环线：沿「站点线路」运行（routes: { type:'metro'|'rail'|'bus', cells, stops }）
  //    轨道本身就是路网里的格（ROAD_DEF 9/10），车道路径同样用 buildLanePath 生成
  // ------------------------------------------------------------------
  for (const r of city.routes || []) {
    if (!r.cells || r.cells.length < 2) continue;
    if (r.type === 'bus') {
      // 公交环线：沿道路闭环运行（站点线路必须是闭环；非闭环的旧数据自动补成往返）
      const cells = [];
      for (const [x, y] of r.cells) {
        const i = y * GRID + x;
        if (!cells.length || cells[cells.length - 1] !== i) cells.push(i);
      }
      if (cells.length < 2) continue;
      const b0 = cells[0], b1 = cells[cells.length - 1];
      const isRing = Math.abs((b0 % GRID) - (b1 % GRID)) + Math.abs(((b0 / GRID) | 0) - ((b1 / GRID) | 0)) === 1;
      if (isRing) cells.push(b0);
      else for (let k = cells.length - 2; k >= 0; k--) cells.push(cells[k]);
      const nStops = (r.stops || []).length;
      const n = Math.min(4, Math.max(1, Math.round(Math.max(1, nStops - 1) * 0.6) + 1));
      for (let q = 0; q < n; q++) {
        const bv = addVehicle('bus', cells, { role: 'bus', loop: true, off: q / n, vmax: 4.8 });
        if (bv) { bv.routeId = r.id; bv.routeType = r.type; stats.bus++; }
      }
      continue;
    }
    const track = r.type === 'metro' || r.type === 'rail';
    if (!track) continue;
    const cells = [];
    for (const [x, y] of r.cells) {
      const i = y * GRID + x;
      if (!cells.length || cells[cells.length - 1] !== i) cells.push(i);
    }
    if (cells.length < 2) continue;
    // 首尾连通即环线；否则“去程 + 回程”闭环，保证循环位置连续
    const b0 = cells[0], b1 = cells[cells.length - 1];
    const isRing = Math.abs((b0 % GRID) - (b1 % GRID)) + Math.abs(((b0 / GRID) | 0) - ((b1 / GRID) | 0)) === 1;
    if (isRing) cells.push(b0);
    else for (let k = cells.length - 2; k >= 0; k--) cells.push(cells[k]);
    const kind = r.type === 'metro' ? 'subway' : 'train';
    const vmax = r.type === 'metro' ? 11.5 : 9.0;
    const nStops = (r.stops || []).length;
    const n = Math.min(4, Math.max(1, Math.round(Math.max(1, nStops - 1) * 0.8) + 1));
    for (let q = 0; q < n; q++) {
      const tv = addVehicle(kind, cells, { role: r.type === 'metro' ? 'metro' : 'rail', loop: true, off: q / n, vmax, track: true });
      if (tv) { tv.routeId = r.id; tv.routeType = r.type; stats.rail++; }
    }
  }

  // ------------------------------------------------------------------
  // E) 飞机 / 货轮（空中/河道循环）
  // ------------------------------------------------------------------
  const addLoopPath = (kind, ptsXZ, extra) => {
    const P = ptsXZ.map((q) => ({ x: q.x, z: q.y, y: q.y3 || 0, cell: -1, ci: -1, elev: 0, rw: 0, s: 0, dx: 0, dz: 1 }));
    let acc = 0;
    for (let k = 0; k < P.length; k++) { if (k > 0) acc += Math.hypot(P[k].x - P[k - 1].x, P[k].z - P[k - 1].z); P[k].s = acc; }
    if (P.length < 2 || acc < 1) return null;
    for (let k = 0; k < P.length; k++) {
      const a = P[Math.max(0, k - 1)], b = P[Math.min(P.length - 1, k + 1)];
      const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz) || 1;
      P[k].dx = dx / d; P[k].dz = dz / d;
    }
    const path = { pts: P, len: acc, cells: [] };
    const v = {
      id: list.length, kind, path, loop: true, vmax: extra.vmax * (0.85 + rng() * 0.25),
      s: ((extra.off % 1) + 1) % 1 * acc, v: extra.vmax * 0.8, x: P[0].x, z: P[0].z, y: P[0].y,
      yaw: Math.atan2(P[0].dx, P[0].dz), role: extra.role, service: false, air: !!extra.air, sea: !!extra.sea,
      works: null, _wi: 0, state: 'run', _vis: true, _tint: rng(), _seed: list.length,
    };
    if (extra.air || extra.sea) {
      // 飞行/航行：简单运动（不参与跟车/信号），保留在 list 里由 step 统一处理
      v.kind = kind; v.air = !!extra.air; v.sea = !!extra.sea;
    }
    list.push(v);
    return v;
  };
  const airports = city.transitStops ? city.transitStops('air') : [];
  if (airports.length) {
    const pts = airports.map((p) => ({ x: wx(p.x), y: wz(p.y) }));
    const pairs = [];
    if (pts.length >= 2) for (let k = 0; k < pts.length; k++) pairs.push([pts[k], pts[(k + 1) % pts.length]]);
    else pairs.push([pts[0], pts[0]]);
    let pn = 0;
    for (const [a, b] of pairs) {
      for (let q = 0; q < 2 && pn < 6; q++, pn++) {
        const route = a === b
          ? [{ x: a.x, y: a.y }, { x: a.x + 220, y: a.y - 180 }, { x: a.x - 160, y: a.y - 200 }, { x: a.x - 60, y: a.y + 120 }]
          : [{ x: a.x, y: a.y }, { x: b.x, y: b.y }];
        for (const p of route) p.y3 = 8.5;
        const v = addLoopPath('plane', route, { vmax: 11, off: (pn * 0.37 + q * 0.2) % 1, role: 'air', air: true });
        if (v) stats.air++;
      }
    }
  }
  for (const r of city._seaRoutes || []) {
    if (!r.path || r.path.length < 2) continue;
    const n = Math.min(3, Math.max(1, Math.round(r.path.length / 8)));
    for (let q = 0; q < n; q++) {
      const pts = r.path.map((cell) => ({ x: wx(cell % GRID), y: wz((cell / GRID) | 0), y3: 0.12 }));
      const kind = q % 2 === 0 ? 'cargoShip' : 'ship';
      const v = addLoopPath(kind, pts, { vmax: 4.4, off: q / n + rng() * 0.08, role: 'sea', sea: true });
      if (v) stats.sea++;
    }
  }
  return { list, stats };
}

// =====================================================================
// 4) 车辆系统（持续运行；不随模拟日重置）
// =====================================================================
export class TrafficSystem {
  constructor(city) {
    this.city = city;
    this.list = [];
    this.stats = {};
    this.built = false;
    this.dirty = true;
    this._buckets = new Map();
    this._rng = mulberry32(987654321);
    this._netSig = '';
    this._odSeen = 0;
    this._time = 0;
    this._avgSpeed = 0;
    this._blocked = 0;
    this._moving = 0;
    this._nextId = 1;
    // 昼夜节律：车辆数量与通勤方向由“时刻”决定（见 daytime.js）
    this._maintAcc = 0;      // 维护计时（仿真秒）
    this._maintEvery = 0.3;  // 维护间隔（仿真秒）
    this._spawnLimit = 6;    // 每次维护最多新增车辆（避免卡帧）
    this._retireLimit = 6;   // 每次维护最多开始退役车辆
    this._poolSig = '';
    this._pool = [];
    this._odCacheKey = '';
    this._odCache = [];
    this._counts = { od: 0, npc: 0, inbound: 0, service: 0, loop: 0, other: 0 };
    this._roleCounts = {};
  }

  /** 网络/设施/线路变化时调用（App / WorldView 在签名变化时触发） */
  invalidate() { this.dirty = true; }

  /** 当前路网/设施/线路的快速签名（不包含逐帧变化的东西） */
  _signature() {
    const c = this.city;
    let s = 0;
    const ML = c.ownedMapList || [];
    for (let k = 0; k < ML.length; k++) {
      const i = ML[k];
      const r = c.road[i];
      if (r) s = (s * 31 + i * 7 + r + (c.roadElev ? c.roadElev[i] * 131 : 0) + (c.signal && c.signal[i] === 1 ? 17 : 0)) | 0;
    }
    for (let k = 0; k < c.facilities.length; k++) { const f = c.facilities[k]; s = (s * 31 + f.type * 131 + f.x * 17 + f.y + ((f.lv | 0) || 1) * 997) | 0; }
    for (const l of c.lines) s = (s * 31 + l.cells.length * 7 + (l.cells[0] ? l.cells[0][0] : 0)) | 0;
    s = (s * 31 + (c.lines.length * 13 + (c.routes ? c.routes.length : 0) * 23 + c.tracks.length * 17)) | 0;
    for (const r of c.routes || []) s = (s * 31 + r.cells.length * 11 + (r.stops ? r.stops.length * 71 : 0) + (r.type === 'metro' ? 3 : r.type === 'rail' ? 5 : 7)) | 0;
    return s;
  }

  /** 按当前城市状态重建全部车辆（路网变化/首次启动） */
  rebuild() {
    const c = this.city;
    if (c.dirty && c.dirty.graph) c._rebuildGraph();
    const { list, stats } = buildVehicles(c);
    this.list = list;
    this.stats = stats;
    this.built = true;
    this.dirty = false;
    this._netSig = '';
    this._netChanged();
    this._odSeen = (c._od && c._od.length) || 0;
    this._nextId = 1;
    for (const v of list) { v._retiring = false; v._retireAcc = 0; }
    this._spreadSpawn();
    this._recount();
    this._rebuildBuckets();
  }

  /** 可用道路格候选池（只含可通行道路格；随路网签名缓存） */
  _poolNow() {
    const c = this.city;
    const sig = (c._roadMetaSigVal || 0) + ':' + (c.ownedMapList ? c.ownedMapList.length : 0);
    if (sig !== this._poolSig) {
      this._poolSig = sig;
      const pool = [];
      for (const i of c.ownedMapList || []) if (laneOkFor(c, i, 'car')) pool.push(i);
      this._pool = pool;
    }
    return this._pool;
  }

  /** 当日 OD 样本（可生成车辆的那部分） */
  _odList() {
    const c = this.city;
    const od = c._od || [];
    const key = (Math.floor(c.day * 100) % 100000) + '|' + od.length + '|' + (c._roadMetaSigVal || 0);
    if (key === this._odCacheKey) return this._odCache;
    const out = [];
    for (let k = 0; k < od.length; k++) {
      const o = od[k];
      if (!o || !(o.a > 0)) continue;
      if (!laneOkFor(c, o.s, 'car')) continue;
      if (o.d < 0) { if (!Array.isArray(o.path) || o.path.length < 3) continue; }
      else if (o.k === -2) { if (!laneOkFor(c, o.d, 'car') || o.s === o.d) continue; }
      else if (!laneOkFor(c, o.d, 'car') || o.s === o.d) continue;
      out.push(o);
    }
    this._odCacheKey = key;
    this._odCache = out;
    return out;
  }

  /** 各类车辆计数（用于按时段维持规模） */
  _recount() {
    const c = { od: 0, npc: 0, inbound: 0, service: 0, loop: 0, other: 0 };
    const role = {};
    for (let n = 0; n < this.list.length; n++) {
      const v = this.list[n];
      if (v._dead) continue;
      role[v.role] = (role[v.role] || 0) + 1;
      if (v.service) c.service++;
      else if (v.loop || v.air || v.sea || v.track) c.loop++;
      else if (v.role === 'npc') c.npc++;
      else if (v.role === 'inbound') c.inbound++;
      else c.od++;
    }
    this._counts = c;
    this._roleCounts = role;
  }

  /** 当前“仿真速度档”对应的车流规模系数（倍速快进时车更多，画面更充实） */
  _sizeFactor() {
    const c = this.city;
    const spd = SPEEDS[Math.max(1, Math.min(SPEEDS.length - 1, c.speed | 0))] || 1;
    return 1 + 0.3 * Math.log2(Math.max(1, spd));
  }

  /** 当前时刻各类车辆的目标数量（按时段曲线） */
  _flowTargets(hour) {
    const c = this.city;
    const L = {
      commute: levelOf('commute', hour),
      goods: levelOf('goods', hour),
      npc: levelOf('npc', hour),
      inbound: levelOf('inbound', hour),
    };
    const roadCells = this._poolNow().length;
    const size = this._sizeFactor();
    const base = Math.min(TRAFFIC_SIM.maxVeh * 0.85, Math.max(8, roadCells * 0.42)) * size;
    const odL = 0.72 * L.commute + 0.28 * L.goods;
    const odTarget = Math.max(1, Math.round(base * 0.5 * odL));
    const npcTarget = Math.max(0, Math.round(base * 0.16 * L.npc));
    const conns = (c.connections || []).length;
    const inTarget = conns ? Math.round(Math.min(16, Math.max(2, conns * 2.2 + Math.min(8, base * 0.2))) * L.inbound) : 0;
    // 服务车辆（基地 ↔ 服务点）：各设施有对应车辆即持续值勤（夜间也保留值班车）
    const hasCov = (cov) => serviceFacilities(c, cov).length > 0;
    const svc = {
      garbage: hasCov('trash') ? 3 : 0,
      ambulance: hasCov('health') ? 2 : 0,
      fire: hasCov('fire') ? 2 : 0,
      police: hasCov('police') ? 2 : 0,
    };
    return { odTarget, npcTarget, inTarget, svc, levels: L, base };
  }

  /** 随机可通行目标格（距离区间 [lo,hi] 格） */
  _randomTarget(start, lo, hi, kind) {
    const c = this.city;
    const pool = this._poolNow();
    if (!pool.length || start < 0) return -1;
    const sx = start % GRID, sy = (start / GRID) | 0;
    for (let t = 0; t < 24; t++) {
      const cc = pool[Math.floor(this._rng() * pool.length)];
      const d = Math.abs((cc % GRID) - sx) + Math.abs(((cc / GRID) | 0) - sy);
      if (d >= lo && d <= hi && laneOkFor(c, cc, kind)) return cc;
    }
    return -1;
  }

  /** 造一辆车并加入列表（返回车辆对象；失败 null） */
  _makeVehicle(kind, cells, extra = {}) {
    const c = this.city;
    const list = this.list;
    if (list.length >= TRAFFIC_SIM.maxVeh) return null;
    const path = buildLanePath(c, cells, kind, !!extra.loop);
    if (!path || path.len < 0.9) return null;
    const rng = this._rng;
    const kd = VEHICLE_DEF[kind] || VEHICLE_DEF.car;
    const base = kd.speed || 7.5;
    const id = this._nextId++;
    const v = {
      id, kind, path, loop: !!extra.loop,
      vmax: Math.min(base, extra.vmax || base) * (0.86 + rng() * 0.26) * 0.62,
      s: 0, v: 0, x: path.pts[0].x, z: path.pts[0].z, y: path.pts[0].y, yaw: Math.atan2(path.pts[0].dx, path.pts[0].dz),
      role: extra.role || 'npc', service: !!extra.service, track: !!extra.track, air: false, sea: false,
      works: extra.works || null, _wi: 0, state: 'run', _workT: 0,
      _vis: true, _tint: rng(), _seed: id,
      _odRef: extra._odRef || null, _dir: extra._dir || 1,
      _retiring: false, _retireAcc: 0,
    };
    if (extra.loop && extra.off) v.s = (extra.off % 1) * path.len;
    else if (extra.s0) v.s = Math.min(path.len - 0.1, extra.s0);
    else if (extra.sRand) v.s = Math.min(path.len - 0.1, rng() * path.len * extra.sRand);
    const p = sampleLanePath(path, v.s);
    v.x = p.x; v.z = p.z; v.y = p.y; v.yaw = Math.atan2(p.dx, p.dz);
    v.v = Math.min(v.vmax, 1.2);
    list.push(v);
    return v;
  }

  /** 按 OD 样本生成一辆车：forward = 去程（s→d 或上班出城）；反向为回程 */
  _spawnOd(hour) {
    const c = this.city;
    const rng = this._rng;
    const ods = this._odList();
    if (!ods.length) return false;
    let totW = 0;
    const ws = [];
    for (let k = 0; k < ods.length; k++) { const w = Math.min(6, Math.max(0.5, ods[k].a || 1)); ws.push(w); totW += w; }
    let pick = null, trip = null;
    for (let attempt = 0; attempt < 4 && !pick; attempt++) {
      let r = rng() * totW;
      let cand = ods[ods.length - 1];
      for (let k = 0; k < ods.length; k++) { r -= ws[k]; if (r <= 0) { cand = ods[k]; break; } }
      trip = this._odTripRoute(cand, hour);
      if (trip) pick = cand;
    }
    if (!pick || !trip) return false;
    const v = this._makeVehicle(trip.kind, trip.cells, { role: trip.role, vmax: VEHICLE_DEF[trip.kind].speed, _odRef: pick, _dir: trip.dir });
    if (!v) return false;
    if (trip.role === 'inbound' && trip.dir < 0) {
      // 下班出城：从岗位出发（反向路线的起点是岗位），可从中段开始，避免全挤在路口
      v.s = rng() * v.path.len * 0.7;
      const p = sampleLanePath(v.path, v.s);
      v.x = p.x; v.z = p.z; v.y = p.y; v.yaw = Math.atan2(p.dx, p.dz);
    }
    return true;
  }

  /** OD → 具体路线：按当前时刻的通勤方向倾向决定去程/回程 */
  _odTripRoute(o, hour) {
    const c = this.city;
    const rng = this._rng;
    const split = commuteSplit(hour);
    let forward;
    if (o.k === -1) forward = rng() < 0.8;           // 货运以产地→商店为主
    else if (o.d < 0) forward = rng() < split.pForward; // 外部通勤：上班出城 / 下班回城
    else forward = rng() < split.pForward;           // 内部通勤：住宅→岗位 / 岗位→住宅
    const dir = forward ? 1 : -1;
    let kind, role, base, alt;
    if (o.k === -2) {
      role = 'inbound';
      const r = rng();
      kind = r < 0.5 ? 'car' : r < 0.72 ? 'hatch' : r < 0.86 ? 'van' : 'pickup';
    } else if (o.k === -1) {
      role = 'goods';
      const r = rng();
      kind = r < 0.45 ? 'truck' : r < 0.72 ? 'dumpTruck' : 'van';
      alt = 'van';
    } else {
      role = o.d < 0 ? 'commute' : 'commute';
      const r = rng();
      kind = r < 0.44 ? 'car' : r < 0.64 ? 'hatch' : r < 0.76 ? 'pickup' : r < 0.88 ? 'van' : 'car';
    }
    const truck = kind === 'truck' || kind === 'dumpTruck';
    // 端点：根据不同 OD 类型确定“去程”的 from/to
    let fwdFrom, fwdTo, fwdPath;
    if (o.d < 0) {
      // o.path = 边界 → 住宅（s）；去程（上班出城）= 住宅 → 边界
      fwdFrom = o.s; fwdTo = o.path[0]; fwdPath = o.path.slice().reverse();
    } else if (o.k === -2) {
      fwdFrom = o.s; fwdTo = o.d; fwdPath = Array.isArray(o.path) ? o.path : null;
    } else {
      fwdFrom = o.s; fwdTo = o.d; fwdPath = Array.isArray(o.path) ? o.path : null;
    }
    let cells;
    if (forward) {
      if (fwdPath && fwdPath.length >= 2 && fwdPath[0] === fwdFrom && fwdPath[fwdPath.length - 1] === fwdTo && !truck) cells = fwdPath;
      else { const r = findRoadRoute(c, fwdFrom, fwdTo, { truck, bias: 0.02 + rng() * 0.04 }); if (!r) return null; cells = r.cells; }
    } else {
      if (fwdPath && fwdPath.length >= 2 && fwdPath[0] === fwdFrom && fwdPath[fwdPath.length - 1] === fwdTo && !truck) cells = fwdPath.slice().reverse();
      else { const r = findRoadRoute(c, fwdTo, fwdFrom, { truck, bias: 0.02 + rng() * 0.04 }); if (!r) return null; cells = r.cells; }
    }
    if (!cells || cells.length < 2) return null;
    if (!laneOkFor(c, cells[0], kind) || !laneOkFor(c, cells[cells.length - 1], kind)) {
      if (alt) { kind = alt; if (!laneOkFor(c, cells[0], kind) || !laneOkFor(c, cells[cells.length - 1], kind)) return null; }
      else return null;
    }
    return { kind, cells, role, dir };
  }

  /** 按时刻生成一辆随机 NPC 车辆（随机起点/终点、随机路程长短） */
  _spawnNpc(hour) {
    const c = this.city;
    const rng = this._rng;
    const pool = this._poolNow();
    if (!pool.length) return false;
    const a = pool[Math.floor(rng() * pool.length)];
    if (!laneOkFor(c, a, 'car')) return false;
    const r = rng();
    const lo = r < 0.45 ? 3 : r < 0.78 ? 9 : 20;
    const hi = r < 0.45 ? 9 : r < 0.78 ? 22 : 60;
    const b = this._randomTarget(a, lo, hi, 'car');
    if (b < 0) return false;
    const route = findRoadRoute(c, a, b, { bias: 0.03 + rng() * 0.04 });
    if (!route || route.cells.length < 3) return false;
    const rr = rng();
    const kind = rr < 0.46 ? 'car' : rr < 0.68 ? 'hatch' : rr < 0.8 ? 'pickup' : rr < 0.92 ? 'van' : 'taxi';
    const v = this._makeVehicle(kind, route.cells, { role: 'npc', vmax: VEHICLE_DEF[kind].speed, sRand: 0.85 });
    if (!v) return false;
    v._npcGoal = b;
    return true;
  }

  /** 从城市连接口驶入一辆外来车辆 */
  _spawnInbound(hour) {
    const c = this.city;
    const rng = this._rng;
    const conns = (c.connections || []).filter((cn) => laneOkFor(c, cn.cell, 'car'));
    if (!conns.length) return false;
    const cn = conns[Math.floor(rng() * conns.length)];
    const r = rng();
    const lo = r < 0.5 ? 4 : r < 0.82 ? 10 : 20;
    const hi = r < 0.5 ? 10 : r < 0.82 ? 24 : 50;
    const dest = this._randomTarget(cn.cell, lo, hi, 'car');
    if (dest < 0) return false;
    const route = findRoadRoute(c, cn.cell, dest, { bias: 0.03 + rng() * 0.03 });
    if (!route || route.cells.length < 3) return false;
    const rr = rng();
    const kind = rr < 0.5 ? 'car' : rr < 0.72 ? 'hatch' : rr < 0.86 ? 'van' : 'pickup';
    const v = this._makeVehicle(kind, route.cells, { role: 'inbound', vmax: VEHICLE_DEF[kind].speed, sRand: 0.35 });
    return !!v;
  }

  /** 生成一辆服务车（基地 → 服务点 → 基地） */
  _spawnService(role) {
    const c = this.city;
    const kindOf = { garbage: 'garbageTruck', ambulance: 'ambulance', fire: 'firetruck', police: 'policeCar' };
    const kind = kindOf[role];
    if (!kind) return false;
    const m = makeServiceMission(c, kind, role, this._rng);
    if (!m) return false;
    const v = this._makeVehicle(kind, m.cells, { role, service: true, works: m.works, vmax: m.vmax, sRand: 0.5 });
    if (!v) return false;
    // 跳过已越过的服务点
    while (v._wi < v.works.length && v.works[v._wi].s < v.s + 0.5) v._wi++;
    return true;
  }

  /**
   * 昼夜节律维护（每个维护间隔执行一次）：
   *   1) 按当前时刻（city.clock）计算各类车辆目标数量；
   *   2) 超出目标 → 把「普通车辆」（通勤/货运/NPC/外来）标记退役，到达下一目的地后自然消失；
   *   3) 不足目标 → 按类别补车（新 OD 寻路 / 随机 NPC / 连接口驶入 / 服务车），单次限量避免卡帧。
   */
  _flowTick(dt) {
    const c = this.city;
    this._maintAcc += dt;
    if (this._maintAcc < this._maintEvery) return;
    const elapsed = this._maintAcc;
    this._maintAcc = 0;
    const hour = c.hourNow ? c.hourNow() : 7;
    this._recount();
    const tg = this._flowTargets(hour);
    const list = this.list;
    const rng = this._rng;
    const cnt = this._counts;

    // 1) 退役超量的普通车辆：开到当前行程终点后自然离场（不在路中间凭空消失）
    //    宽限按每辆车「剩余路程 / 最低行车速度」给足（以前时段骤降时统一 2.2s 清场 →
    //    几十辆车在路中间集体蒸发，看起来就是车凭空消失）；宽限只作极端兜底（长期堵死不动）
    let hasDead = false;
    for (let n = 0; n < list.length; n++) {
      const v = list[n];
      if (!v._retiring) continue;
      // 宽限只累计「在动」的时间：堵在路上（v≈0）不算超时，避免车多的路口把退役车误判强删
      if (v.v >= 0.25) v._retireAcc += elapsed;
      const grace = v._retireGrace || 60;
      if (v._retireAcc > grace && v.v < 0.25) { v._dead = true; hasDead = true; this._forceDead = (this._forceDead || 0) + 1; }
    }
    if (hasDead) this.list = list.filter((v) => !v._dead);
    const cur = this.list;
    // 每类超量多少（只针对非服务/非环线车辆）
    const over = (cat, target) => Math.max(0, cnt[cat] - target);
    const wantRetire = {
      od: over('od', tg.odTarget),
      npc: over('npc', tg.npcTarget),
      inbound: over('inbound', tg.inTarget),
    };
    // 超量越多，一次标记退役的越多（时段骤降/手动跳时刻时能较快收敛；自然流逝时每步只标 0~2 辆）
    const retireNeed = wantRetire.od + wantRetire.npc + wantRetire.inbound;
    let retireBudget = retireNeed > this._retireLimit * 2
      ? Math.min(this._retireLimit * 6, Math.ceil(retireNeed / 3))
      : this._retireLimit;
    for (const cat of ['od', 'npc', 'inbound']) {
      let need = wantRetire[cat];
      if (need <= 0 || retireBudget <= 0) continue;
      // 优先挑「剩余路程最短」的车（能尽快开到终点自然离场，不在路中间被删）
      const cand = [];
      for (let n = 0; n < cur.length; n++) {
        const v = cur[n];
        if (v._retiring || v._dead) continue;
        if (catOfRole(v) !== cat) continue;
        cand.push(v);
      }
      if (!cand.length) continue;
      cand.sort((a, b) => ((a.path.len || 1) - a.s) - ((b.path.len || 1) - b.s));
      for (let n = 0; n < cand.length && need > 0 && retireBudget > 0; n++) {
        const v = cand[n];
        v._retiring = true; v._retireAcc = 0;
        // 宽限：按剩余路程 / 保守车速 + 20s 余量（堵车、红灯都有足够时间开完）
        v._retireGrace = Math.max(45, ((v.path.len || 0) - v.s) / 0.55 + 20);
        need--; retireBudget--;
      }
    }

    // 2) 服务车：按设施补齐
    for (const role of Object.keys(tg.svc)) {
      const need = tg.svc[role];
      let have = this._roleCounts[role] || 0;
      while (have < need && this._spawnService(role)) have++;
    }

    // 3) 补足普通车辆（按缺口从大到小轮流补，单次限量）
    const deficit = {
      od: Math.max(0, tg.odTarget - cnt.od),
      npc: Math.max(0, tg.npcTarget - cnt.npc),
      inbound: Math.max(0, tg.inTarget - cnt.inbound),
    };
    // 缺口大时一次多补一些（时段骤升/手动跳时刻），缺口小时每步只补 1~2 辆
    const spawnNeed = deficit.od + deficit.npc + deficit.inbound;
    let budget = spawnNeed > this._spawnLimit * 2
      ? Math.min(26, Math.ceil(spawnNeed / 3))
      : Math.min(this._spawnLimit, Math.max(1, spawnNeed));
    const order = ['od', 'npc', 'inbound'].sort((a, b) => deficit[b] - deficit[a]);
    let guard = 0;
    while (budget > 0 && guard++ < 40) {
      let did = false;
      for (const cat of order) {
        if (budget <= 0) break;
        if (deficit[cat] <= 0) continue;
        let ok = false;
        if (cat === 'od') ok = this._spawnOd(hour);
        else if (cat === 'npc') ok = this._spawnNpc(hour);
        else ok = this._spawnInbound(hour);
        if (ok) { deficit[cat]--; budget--; did = true; }
        else deficit[cat] = 0; // 这一类暂时生成不了（如没有 OD / 没有连接口）
      }
      if (!did) break;
    }
    this._recount();
    // 统计值同步（供界面查询当前时段目标与在线数量）
    this.stats = Object.assign({}, this.stats, {
      od: cnt.od, npc: cnt.npc, inbound: cnt.inbound,
      target: { od: tg.odTarget, npc: tg.npcTarget, inbound: tg.inTarget },
    });
  }

  /**
   * 初始/重建时把车辆在道路上错开（避免多辆车叠在同一位置互相卡死）：
   * 用世界坐标空间哈希，检查同格/邻格内是否有车距 < 1.7 格的车；若有，就沿路径向前挪（最多尝试 8 次）。
   */
  _spreadSpawn() {
    const CELL2 = CELL;
    const grid = new Map();
    const keyOf = (x, z) => Math.floor(x / CELL2) + ':' + Math.floor(z / CELL2);
    const tooClose = (x, z) => {
      const gx = Math.floor(x / CELL2), gz = Math.floor(z / CELL2);
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const arr = grid.get((gx + dx) + ':' + (gz + dz));
        if (!arr) continue;
        for (const o of arr) if (Math.hypot(o.x - x, o.z - z) < 3.2) return true;
      }
      return false;
    };
    for (const v of this.list) {
      if (v.air || v.sea) continue;
      let tries = 0;
      while (tries < 10 && tooClose(v.x, v.z)) {
        v.s += 0.5 + tries * 0.22;
        if (v.s >= v.path.len - 0.15) v.s = Math.max(0, v.s - Math.max(0.4, v.path.len - 0.6));
        const p = sampleLanePath(v.path, v.s);
        v.x = p.x; v.z = p.z; v.y = p.y; v.yaw = Math.atan2(p.dx, p.dz);
        tries++;
      }
      const k = keyOf(v.x, v.z);
      let arr = grid.get(k);
      if (!arr) { arr = []; grid.set(k, arr); }
      arr.push(v);
    }
  }

  _rebuildBuckets() {
    const b = this._buckets;
    b.clear();
    for (let n = 0; n < this.list.length; n++) {
      const v = this.list[n];
      if (v.air || v.sea || v._dead) continue;
      const cell = v._cell;
      if (cell === undefined || cell < 0) continue;
      let arr = b.get(cell);
      if (!arr) { arr = []; b.set(cell, arr); }
      arr.push(v);
    }
  }

  /** 取某格附近（含自身）的所有车辆（调试/测试用：统计某路段车流） */
  vehiclesNear(cell) { return this._buckets.get(cell) || []; }

  /** 当前网络签名串（供 _netChanged / ackNetwork 共用） */
  _netSigStr() {
    const c = this.city;
    return (c._roadMetaSigVal || 0) + '|' + (c.facilities.length * 131 + c.lines.length * 17 + c.tracks.length * 7 + (c.routes ? c.routes.length * 29 : 0)) + '|' + (c.lines.length ? c.lines[c.lines.length - 1].cells.length : 0) + '|' + (c.tracks.length ? c.tracks[c.tracks.length - 1].cells.length : 0) + '|' + (c.routes && c.routes.length ? c.routes[c.routes.length - 1].cells.length : 0);
  }

  /** 快速判断路网/设施/线路是否变了（用模拟层缓存的签名，避免每帧全量扫描） */
  _netChanged() {
    const s = this._netSigStr();
    if (s !== this._netSig) { this._netSig = s; return true; }
    return false;
  }

  /**
   * 承认当前网络签名（只用于「路网拓扑/车道不变、仅信号开关变化」的场合）：
   *   切换红绿灯时 _roadMetaSigVal 会变（里面混了 signal 位），但道路没变、车辆路径没变，
   *   不该重建车辆系统（重建会让所有车瞬移到新路径上，看起来在跳）。
   *   调用后 _netChanged() 返回 false，现有车辆保持原位继续行驶，只是开关状态已按新图生效。
   */
  ackNetwork() { this._netSig = this._netSigStr(); }

  /** 推进一帧 */
  step(dt, t) {
    const c = this.city;
    if (c.dirty && c.dirty.graph) c._rebuildGraph();
    if (!this.built) this.rebuild();
    else if (this.dirty || this._netChanged()) this.rebuild();
    dt = Math.max(0.0005, Math.min(0.1, dt));
    this._time = t;
    // 时钟推进：一天 24 小时按时间倍率走（暂停时 WorldView 不调用 step → 时钟冻结）
    if (c.clock !== undefined) c.clock = advanceClock(c.clock, dt);
    // 昼夜节律：按时段补车 / 退役（内部按维护间隔执行，不会每帧找路）
    this._flowTick(dt);
    const list = this.list;
    // 1) 分桶（用上一帧位置）
    this._rebuildBuckets();
    const sim = TRAFFIC_SIM;
    // 时间倍率：让车速与城市节奏一致（1x=2 天/秒时约 1.0~1.7 格/秒视觉速度）；模拟加速时略提速但不跳跃
    const spdMul = 1.0;
    let blocked = 0, moving = 0, sumV = 0, nV = 0, dead = false;
    for (let n = 0; n < list.length; n++) {
      const v = list[n];
      if (v._dead) { dead = true; continue; }
      if (v.air || v.sea) { this._stepLoop(v, dt, t); moving++; continue; }
      if (v._vis === false) { this._stepHidden(v, dt); continue; }
      const path = v.path;
      const plen = path.len;
      // 当前所在格与道路
      const p0 = sampleLanePath(path, Math.min(v.s, plen));
      v._cell = p0.cell;
      const rdef = ROAD_DEF[c.road[p0.cell]] || ROAD_DEF[1];
      // 巡航速度（格/秒）：道路限速换算 + 车型限制；服务车（救护/消防/警车）略快
      let vmax = Math.min(v.vmax * spdMul, rdef.speed * sim.speedK * (v.service ? 1.18 : 1) * (v.track ? 2.0 : 1));
      if (v.kind === 'bus') vmax = Math.min(vmax, rdef.speed * sim.speedK * 0.86);
      // 弯道降速：按「前方即将进入的转角」提前限速（大角度弯大幅减速），并给刹车留出距离
      const bend = this._turnAhead(v, p0);
      if (bend) vmax = Math.min(vmax, bend.vlim);
      // 拥堵：视觉上略减速（平滑，不会突然停）
      const cg = c.congestion ? Math.min(1.4, c.congestion[p0.cell] || 0) : 0;
      if (cg > 0.55) vmax *= Math.max(0.55, 1 - (cg - 0.55) * 0.55);
      let target = vmax;

      // ---- 停靠/工作状态机（服务车辆在任务点、终点） ----
      if (v.state === 'work') {
        v._workT -= dt;
        v.v = Math.max(0, v.v - sim.brake * dt);
        if (v._workT <= 0) {
          v.state = 'run';
          if (v.works && v._wi < v.works.length) v._wi++;
          // 服务车辆在基地（最后一个停靠点）完成工作 → 立即派下一趟任务（从基地原地出发，连续不瞬移）
          if (v.service && (!v.works || v._wi >= v.works.length)) {
            this._dispatchService(v);
          }
        }
        this._applyMove(v, dt, true);
        sumV += v.v; nV++;
        continue;
      }

      // ---- 服务车辆停靠点：在到达前减速停稳 ----
      if (v.works && v._wi < v.works.length) {
        // 若已越过停靠点（例如初始错开/寻路修正）：跳过该点（终点则触发回站派单）
        while (v._wi < v.works.length && v.works[v._wi].s <= v.s + 0.08) v._wi++;
        if (v.service && v._wi >= v.works.length) { this._dispatchService(v); v._wi = 0; }
      }
      if (v.works && v._wi < v.works.length) {
        const wk = v.works[v._wi];
        const d = wk.s - v.s;
        // 到达判定：够近就停车开始作业；若已停下且极近（剩余 < 0.35 格）也直接开始，避免“差一点点”卡住
        if (d <= 0.14 || (d <= 0.35 && v.v < 0.05)) {
          v.state = 'work'; v._workT = wk.work; target = 0;
        } else if (d < 8) {
          target = Math.min(target, stopSpeed(d, sim, 1.9));
        }
      }

      // ---- 终点 / 环线 ----
      if (v.loop) {
        if (v.s >= plen) v.s -= plen;
      } else if (v.s >= plen - 0.02) {
        v.s = plen;
        if (v.service) {
          // 服务车回到基地：完成收尾并立刻派下一趟（从基地原地出发）
          if (!this._dispatchService(v)) {
            v.v = Math.max(0, v.v - sim.brake * dt);
            this._applyMove(v, dt, true);
            sumV += v.v; nV++;
            continue;
          }
        } else if (v._retiring) {
          // 按节律退役：到达目的地后自然消失（不瞬移）
          v._dead = true; dead = true; this._naturalDead = (this._naturalDead || 0) + 1;
          continue;
        } else if (v.role === 'inbound' && v._dir < 0) {
          // 外部来车「下班出城」：终点就是城市连接口 → 直接离场（不再掉头折返城内）
          v._dead = true; dead = true; this._naturalDead = (this._naturalDead || 0) + 1;
          continue;
        } else {
          // 普通车辆到达目的地：不消失、不停顿——接续下一趟行程（回家/再去上班/换随机目的地）
          const ok = this._continueTrip(v);
          if (!ok) {
            // 找不到新路线（路网极端碎片化）：缓停后重试
            v.v = Math.max(0, v.v - sim.brake * dt);
            this._applyMove(v, dt, false);
            sumV += v.v; nV++;
            continue;
          }
        }
        this._samplePos(v, p0, dt);
        sumV += v.v; nV++;
        continue;
      }

      // ---- 信号灯：前方最近有人行灯/红灯的路口停车线 ----
      if (!v.track) {
        const sig = this._signalAhead(v, p0.cell, t, c);
        if (sig) {
          const dist = sig.dist;
          if (sig.state === 'red') {
            // 红灯：在停车线前停稳
            if (dist < 0.55) { target = 0; if (v.v < 0.35) blocked++; }
            else target = Math.min(target, stopSpeed(dist, sim, 2.2));
          } else if (sig.state === 'yellow') {
            // 黄灯：能停则停，停不住就通过
            const canStop = dist > (v.v * v.v) / (2 * sim.brake) + 0.6;
            if (canStop) target = Math.min(target, stopSpeed(dist, sim, 2.2));
          }
        }
      }

      // ---- 跟车：前车距离（空间桶，前向 + 同车道）—— IDM 简化：期望间距随车速增长，前车停则平稳跟停 ----
      const lead = this._leader(v, list, p0);
      if (lead) {
        const g = lead.gap; // 车头到前车车尾的净距（格，可为负但不会太小）
        const sStar = 0.10 + v.v * 0.42; // 期望净距（格，车尾到前车车头）
        if (g < sim.lookAhead) {
          // 目标速度：前车速度 + 与期望间距的偏差（间距不足则减速，为负则停车）
          target = Math.min(target, Math.max(0, lead.v + (g - sStar) * 1.6));
          if (g < 0.3 && v.v < 0.3) blocked++;
        }
      }

      if (target < 0) target = 0;
      // 连续加减速（速度的一阶平滑，加速度受限）
      if (v.v < target) {
        const a = Math.min(sim.accel, (target - v.v) * 2.4 + 0.5);
        v.v = Math.min(target, v.v + a * dt);
      } else {
        const a = Math.min(sim.brake, (v.v - target) * 3.2 + 0.5);
        v.v = Math.max(target, v.v - a * dt);
      }
      if (v.v < 0.015) v.v = 0;
      // 位移
      if (v.v > 0) {
        v.s += v.v * dt;
        if (v.loop) { if (v.s >= plen) v.s -= plen; }
        else if (v.s > plen) v.s = plen;
      }
      this._applyMove(v, dt, false);
      sumV += v.v; nV++;
      if (v.v > 0.08) moving++;
    }
    if (dead) this.list = list.filter((v) => !v._dead);
    this._blocked = blocked; this._moving = moving;
    this._liveCount = this.list.length;
    this._avgSpeed = nV ? sumV / nV : 0;
  }

  _samplePos(v, p0, dt = 1 / 60) {
    const p = sampleLanePath(v.path, Math.min(v.s, v.path.len));
    this._glideTo(v, p, dt);
    v._cell = p.cell;
    this._steerYaw(v, Math.atan2(p.dx, p.dz), dt, true);
  }

  /** 平滑滑向路径点：单帧位移限制（避免路径续接/重建后瞬移），仍几乎落在路径上 */
  _glideTo(v, p, dt, moving = true) {
    if (v.x === undefined || v.z === undefined) { v.x = p.x; v.z = p.z; v.y = p.y; return; }
    const dx = p.x - v.x, dz = p.z - v.z;
    const d = Math.hypot(dx, dz);
    const lim = moving
      ? Math.max(0.03 * CELL, Math.abs(v.v || 0) * dt * CELL * 1.6 + 0.015 * CELL)
      : Math.max(0.03 * CELL, 0.08 * CELL);
    if (d > lim) {
      const k = lim / d;
      v.x += dx * k; v.z += dz * k; v.y = p.y;
      v._gliding = true;
    } else {
      v.x = p.x; v.z = p.z; v.y = p.y;
      v._gliding = false;
    }
  }

  /**
   * 车头朝向平滑（转向动画）：
   *   - 目标朝向 = 车道折线在当前位置的切线方向（sampleLanePath 已对切线做段内插值 → 连续）
   *   - 角速度上限随车速自适应：停着时很慢（原地只能慢慢打方向），行驶中可达 ≈200°/s，
   *     保证 90° 路口弯能在弯道弧长内（约 0.7~1.2 格）转完，不会「车都进直道了头还歪着」；
   *   - 低速时用一阶跟随（比例 12/s，约 0.08s 收敛），高速时交给角速度上限，不做二次滞后。
   * stopped=true：停靠/作业中，只允许极慢地调整朝向。
   */
  _steerYaw(v, ty, dt, stopped = false) {
    let d = ty - v.yaw;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    if (Math.abs(d) < 1e-4) return;
    const spd = Math.abs(v.v || 0);
    // 角速度上限（rad/s）：怠速 1.0 → 行驶 ≈4.0（≈230°/s）；停靠时 0.5
    // （过弯限速后 1.4~1.5 格/秒、路口弯半径 0.42~0.55 格 → 需要 ≈3 rad/s 才能跟上弧线，上限给足不滞后）
    const maxW = stopped ? 0.5 : Math.min(5.0, 1.6 + spd * 2.6);
    // 期望角速度：一阶跟随（低速也能在两三帧内对准），再受上限约束
    const want = d * (stopped ? 4 : 14);
    const step = Math.max(-maxW, Math.min(maxW, want)) * dt;
    v.yaw += Math.abs(step) > Math.abs(d) ? d : step;
  }

  _applyMove(v, dt, stopped) {
    const p = sampleLanePath(v.path, Math.min(v.s, v.path.len));
    // 位移上限保护：路径续接 / 路网重建后，同一弧长在新路径上的位置可能小幅偏移（拐角弧几何变化），
    //   直接「跳过去」会瞬移一下；_glideTo 把单帧位移限制住，让车 1~3 帧平滑滑到新路径上。
    this._glideTo(v, p, dt, !stopped);
    v._cell = p.cell;
    // 目标朝向 = 当前位置的切线（sampleLanePath 已在 waypoint 之间插值切线 → 连续变化）
    this._steerYaw(v, Math.atan2(p.dx, p.dz), dt, stopped);
  }

  _stepLoop(v, dt, t) {
    const plen = v.path.len;
    v.s += v.vmax * dt;
    if (v.s >= plen) v.s -= plen;
    const p = sampleLanePath(v.path, v.s);
    v.x = p.x; v.z = p.z;
    if (v.air) v.y = 8.5 + 0.45 * Math.sin(t * 0.7 + v.id * 1.3);
    else v.y = 0.12 + 0.03 * Math.sin(t * 1.4 + v.id);
    const ty = Math.atan2(p.dx, p.dz);
    let d = ty - v.yaw;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    v.yaw += d * Math.min(1, dt * 3.5);
    v._cell = -1;
  }

  _stepHidden(v, dt) {
    v._hideT = (v._hideT || 0) + dt;
  }

  /**
   * 前方信号灯：沿路径从当前 s 向前找“即将进入的、装有信号灯的路口格”，
   * 返回 { cell, dir, dist（到停车线的弧长）, state } 或 null。
   * 停车线定义：进入路口格的第一个 waypoint（路口中心或弯道入点）前 stopLineBack 格。
   */
  _signalAhead(v, cellNow, t, city) {
    if (!city.signal || !city.signal.length) return null;
    const P = v.path.pts;
    const sig = city.signal;
    const s0 = v.s;
    const look = TRAFFIC_SIM.lookAhead + 3;
    // 找到当前 waypoint 索引
    let idx = 0;
    for (let k = 0; k < P.length; k++) { if (P[k].s <= s0) idx = k; else break; }
    let prevCell = P[idx].cell;
    let prevS = P[idx].s;
    let prevRep = city.junctionRepOf ? city.junctionRepOf(prevCell) : -1;
    for (let k = idx + 1; k < P.length; k++) {
      const p = P[k];
      if (p.s - s0 > look) break;
      const cc = p.cell;
      if (cc === prevCell || cc < 0) { prevS = p.s; continue; }
      const rep = city.junctionRepOf ? city.junctionRepOf(cc) : -1;
      // 一个路口簇只设一条停车线：簇内后续格（与上一格同簇）不再重复触发停车
      const sameCluster = rep >= 0 && rep === prevRep;
      if (!sameCluster && sig[(rep >= 0 ? rep : cc)] === 1) {
        // 是否正在路口内？若当前已在 cc 中（s0 之后到达 cc 的 waypoint 是当前点）则跳过
        if (p.s - 0.5 > s0 + 0.05) {
          // 灯色按“从哪一侧驶入”判定：行驶方向 dirBetween 转成对向来车（向南行驶 → 从北驶入 'N'）
          const dir = DIRS[(dirBetween(prevCell, cc) + 2) & 3];
          const sl = p.s - TRAFFIC_SIM.stopLineBack;
          const dist = sl - s0;
          if (dist > -0.4) {
            const state = signalStateAt(city, cc, t, dir);
            return { cell: cc, dir, dist: Math.max(0, dist), state };
          }
        }
      }
      prevCell = cc; prevS = p.s; prevRep = rep;
    }
    return null;
  }

  /** 前方曲率（1/格）：沿 waypoints 向前看 dist 格，统计朝向变化总量 / 路程。0 = 直行 */
  /**
   * 前方弯道（转向）探测：沿车道折线向前找「即将进入的转角」（连续弯曲的点簇），返回 { ang, dist, vlim } 或 null。
   *   - ang  = 这一簇弯的累计转角（弧度）；右/左 90° 弯 ≈ π/2，掉头 ≈ π，缓弧按实际累计
   *   - vlim = 过弯速度上限（格/秒）：小角度几乎不限速，中等弯轻减速，大角度弯明显减速
   *     vlim = clamp( (maxRate/ang) * bendFactor ) 形式：以「每秒最多转过的角度」反推速度
   *       直行/微弯（<12°）→ 不限速；右转 90°（≈1.57rad）→ 限到约 58% 巡航速度；
   *       掉头 180°（≈3.14rad）→ 限到约 30% 巡航速度。
   *   - dist = 车辆当前位置到弯起点的弧长；若已在弯中则 dist = 0（弯心前就按上限限速）
   * 找簇时：把相邻朝向差 > 2° 的点纳入同一簇（路口贝塞尔点、缓弧都会连成一片），
   *   直到累计转角 > 8° 或遇到连续 n 个直行点（朝向差 < 1.5°）结束。
   */
  _turnAhead(v, p0) {
    const P = v.path.pts;
    const nP = P.length;
    if (nP < 3) return null;
    const s0 = v.s;
    let idx = 0;
    for (let k = 0; k < nP; k++) { if (P[k].s <= s0) idx = k; else break; }
    const TURN_PT = 0.035; // rad/点：约 2°，超过算弯
    const STRAIGHT = 0.012; // rad/点：约 0.7°，以下算直行
    let i = idx;
    // 找下一个弯的起点（最多往前看 14 格）
    const lookMax = TRAFFIC_SIM.lookAhead + 6;
    while (i < nP - 2) {
      const d1 = Math.acos(Math.max(-1, Math.min(1, P[i].dx * P[i + 1].dx + P[i].dz * P[i + 1].dz)));
      if (d1 > TURN_PT) break;
      if (P[i + 1].s - s0 > lookMax) return null;
      i++;
    }
    if (i >= nP - 2) return null;
    const bendStartS = P[i].s;
    let ang = 0, straightRun = 0, k = i;
    // 累计这一簇弯的转角
    while (k < nP - 1 && k < i + 60) {
      const d = Math.acos(Math.max(-1, Math.min(1, P[k].dx * P[k + 1].dx + P[k].dz * P[k + 1].dz)));
      if (d > TURN_PT) { ang += d; straightRun = 0; }
      else if (d <= STRAIGHT) { straightRun++; if (straightRun >= 3 && ang > 0.05) break; }
      else { ang += d; straightRun = 0; }
      k++;
    }
    if (ang < 0.06) return null; // < 3.5° 当作直行
    // 过弯速度上限（格/秒）：转角越大限速越低（右/左 90° ≈ 1.57 rad → ~1.45；掉头 180° ≈ 3.14 rad → ~1.0；
    //   缓弧 30° ≈ 0.52 rad → ~2.6，几乎不限）；下限 0.9 保证不掉到蠕行；轨道车另由 track 的 2× 限速覆盖
    const vlim = Math.max(0.9, Math.min(6.0, 2.05 / Math.max(0.06, ang) + 0.2));
    const dist = Math.max(0, bendStartS - s0);
    return { ang, dist, vlim };
  }

  /** 前车检测：空间桶 + 前向投影 */
  _leader(v, list, p0) {
    const sim = TRAFFIC_SIM;
    const look = sim.lookAhead;
    // 车长参考（格）：按车型外廓长度换算（vehModels 长 × 0.5 缩放 ÷ CELL）
    const vLen = v.kind === 'bus' || v.kind === 'truck' || v.kind === 'firetruck' || v.kind === 'garbageTruck' || v.kind === 'dumpTruck'
      ? 0.42 : v.kind === 'car' || v.kind === 'taxi' || v.kind === 'pickup' || v.kind === 'van' ? 0.32 : 0.36;
    const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw); // 朝向向量（yaw: atan2(dx,dz)）
    // 探测当前格 + 前方 waypoints 覆盖的格
    const P = v.path.pts;
    const s0 = v.s;
    const probe = v._probe || (v._probe = []);
    probe.length = 0;
    let idx = 0;
    for (let k = 0; k < P.length; k++) { if (P[k].s <= s0) idx = k; else break; }
    for (let k = idx; k < P.length; k++) {
      if (P[k].s - s0 > look + 1) break;
      const cc = P[k].cell;
      if (cc >= 0 && !probe.includes(cc)) probe.push(cc);
    }
    if (p0 && p0.cell >= 0 && !probe.includes(p0.cell)) probe.push(p0.cell);
    let bestGap = Infinity, bestV = 0;
    const buckets = this._buckets;
    for (let q = 0; q < probe.length; q++) {
      const arr = buckets.get(probe[q]);
      if (!arr) continue;
      for (let a = 0; a < arr.length; a++) {
        const o = arr[a];
        if (o === v || o.air || o.sea || o._dead) continue;
        // 正在停靠作业/上下客的车辆（work 状态）不挡路：后方车辆可缓慢通过（避免作业车堵死整条车道）
        if (o.state === 'work') continue;
        const dx = o.x - v.x, dz = o.z - v.z;
        const aheadW = dx * fx + dz * fz;
        if (aheadW <= 0.05) continue;
        const ahead = aheadW / CELL;
        if (ahead > look) continue;
        // 侧向距离（同车道判断）：横向偏差 < 0.42 格（≈3.4 单位，小于一个车道宽）；同路径同向的车在弯道内也算
        const side = Math.abs(dx * fz - dz * fx) / CELL;
        const aligned = Math.cos(o.yaw - v.yaw) > 0.55;
        if (side > TRAFFIC_SIM.sideLimit && !(o.path === v.path && aligned)) continue;
        if (!aligned) continue;
        // 已经严重重叠（< 车长）的车不参与跟车：避免两车互相卡死；会自然拉开
        if (ahead < vLen * 0.95) continue;
        const gap = ahead - vLen;
        if (gap < bestGap) { bestGap = gap; bestV = o.v; }
      }
    }
    if (bestGap === Infinity) return null;
    return { gap: bestGap, v: bestV };
  }

  /**
   * 服务车辆完成一趟任务（回到基地）后：立刻按当前城市重新派单（新目标/新路线），
   * 新路径从基地出发（车辆此刻就在基地），无需隐藏/瞬移。
   */
  _dispatchService(v) {
    const c = this.city;
    const rng = this._rng;
    const role = v.role;
    const covOf = { garbage: 'trash', ambulance: 'health', fire: 'fire', police: 'police' }[role];
    const facs = serviceFacilities(c, covOf);
    if (!facs.length) return false;
    const kind = v.kind;
    for (let attempt = 0; attempt < 3; attempt++) {
      const f = facs[Math.floor(rng() * facs.length)];
      const base = facilityRoad(c, f);
      if (base < 0 || !laneOkFor(c, base, kind)) continue;
      const truck = kind === 'garbageTruck' || kind === 'firetruck';
      let targets = [];
      if (role === 'garbage') {
        const tp = serviceTargets(c, [1, 2]).filter((x) => laneOkFor(c, x, kind) && x !== base);
        if (!tp.length) continue;
        const nv = 2 + Math.floor(rng() * 3);
        for (let k = 0; k < nv; k++) { const t = tp[Math.floor(rng() * tp.length)]; if (!targets.includes(t)) targets.push(t); }
      } else if (role === 'ambulance') {
        const tp = serviceTargets(c, [1]).filter((x) => laneOkFor(c, x, kind));
        if (!tp.length) continue;
        targets = [tp[Math.floor(rng() * tp.length)]];
      } else if (role === 'fire') {
        const tp = serviceTargets(c, [2, 3]).filter((x) => laneOkFor(c, x, kind));
        if (!tp.length) continue;
        targets = [tp[Math.floor(rng() * tp.length)]];
      } else {
        const t = this._randomTarget(base, 5, 36, kind);
        if (t < 0) continue;
        targets = [t];
      }
      const cells = [];
      const stopCi = [];
      const pushCells = (cc) => { for (const q of cc) if (!cells.length || cells[cells.length - 1] !== q) cells.push(q); };
      pushCells([base]);
      let cur = base;
      for (const tg of targets) {
        const r = findRoadRoute(c, cur, tg, { truck, bias: 0.03 });
        if (!r || r.cells.length < 2) continue;
        pushCells(r.cells); stopCi.push(cells.length - 1); cur = tg;
      }
      if (!stopCi.length) continue;
      const back = findRoadRoute(c, cur, base, { truck, bias: 0.03 });
      if (!back || back.cells.length < 2) continue;
      pushCells(back.cells);
      const path = buildLanePath(c, cells, kind);
      if (!path || path.len < 2) continue;
      const works = [];
      for (const ci of stopCi) { const wp = path.pts.find((p) => p.ci >= ci); if (wp) works.push({ s: wp.s, work: 1.1 + rng() * 0.5 }); }
      works.push({ s: path.len, work: 1.4 + rng() * 0.5 });
      // 位置连续性：新路径首点若与车辆当前位置有偏差（转弯驶出车道点不同），
      // 在路径最前面插入“当前位置”作为起点并把弧长整体后移 → 位置不跳变，朝向由平滑转向过渡
      const p0 = sampleLanePath(path, 0);
      const dPos = Math.hypot(v.x - p0.x, v.z - p0.z) / CELL;
      if (dPos > 0.02) {
        const np = [{ x: v.x, z: v.z, y: v.y, cell: path.pts[0].cell, ci: 0, elev: path.pts[0].elev, rw: path.pts[0].rw, s: 0, dx: p0.dx, dz: p0.dz }];
        for (const q of path.pts) { const q2 = { ...q, s: q.s + dPos }; np.push(q2); }
        path.pts = np; path.len += dPos;
        for (const wk of works) wk.s += dPos;
      }
      v.path = path; v.cells = path.cells; v.works = works; v._wi = 0; v.s = 0; v.loop = false;
      return true;
    }
    return false;
  }

  /**
   * 普通车辆到达目的地后接续下一趟：
   *   - OD 车辆（通勤/货运/外来）：沿同一 OD 反向返回（回家 / 再去上班），按当前时刻的通勤倾向决定；
   *   - NPC 车辆：在“当前所在格”起算随机选新目的地（路程长短随机）。
   * 把寻路结果追加到现有路径尾部（保持 s 不变 → 车辆位置/朝向完全连续，不停顿、不瞬移）。
   */
  _continueTrip(v) {
    const c = this.city;
    const rng = this._rng;
    const o = v._odRef;
    if (o) {
      // 当前这趟的终点（= 路径最后一格）
      const cur = v.path.cells[v.path.cells.length - 1];
      const ods = this._odList();
      if (ods.indexOf(o) >= 0) {
        // 反向端点：去程（dir=1）终点为 fwdTo，回程终点为 fwdFrom
        let fwdFrom, fwdTo;
        if (o.d < 0) { fwdFrom = o.s; fwdTo = o.path[0]; }
        else { fwdFrom = o.s; fwdTo = o.d; }
        const nextEnd = v._dir > 0 ? fwdFrom : fwdTo;
        const truck = v.kind === 'truck' || v.kind === 'dumpTruck';
        if (nextEnd === cur) return this._continueNpc(v);
        // 返程目的地是城外（连接口）：车到边界就离场，不折返
        if (c._connMask && c._connMask[cur] && o.d < 0) {
          v._dead = true;
          this._naturalDead = (this._naturalDead || 0) + 1;
          return false;
        }
        // 返程不能「原地掉头」：从终点沿行进方向继续走，绕到邻近路口再折返目的地（见 _returnCells）
        const back = this._returnCells(v, cur, nextEnd, truck);
        if (back) {
          const np = this._appendCells(v, back);
          if (np) { v._dir = -v._dir; return true; }
        }
        // 断头路 / 绕不出去：换随机目的地（能直行就直行，不原地掉头）
        return this._continueNpc(v);
      }
    }
    return this._continueNpc(v);
  }

  /**
   * 返程路线（禁止在终点原地掉头）：
   *   - 先找「从终点继续向前」的邻居格（不是本趟驶来的那一格），优先正前方（直行），其次左右转；
   *   - 从该邻居格寻路到 nextEnd，把 [cur, n, ...route] 作为追加格序列（车绕到前面再回来）；
   *   - 每个候选都失败（断头路/单行限制）→ 返回 null，由调用方走 NPC 兜底。
   */
  _returnCells(v, cur, nextEnd, truck) {
    const c = this.city;
    const cellsOld = v.path.cells;
    if (!cellsOld || cellsOld.length < 2) return null;
    const prev = cellsOld[cellsOld.length - 2];
    const dIn = dirBetween(prev, cur);
    const rng = this._rng;
    for (const cand of this._fwdNeighbors(cur, dIn, v.kind)) {
      const n = cand.cell;
      // 从 n 出发的路线不许第一步就折回 cur（否则等于在 n 处原地掉头）→ 绕一个街区再回来
      const r = findRoadRoute(c, n, nextEnd, { truck, bias: 0.02 + rng() * 0.04, noFirst: cur });
      if (r && r.cells && r.cells.length >= 2) {
        const out = [n].concat(r.cells.slice(1));
        if (out.length >= 2 && out[1] !== prev && out[1] !== cur) return out;
      }
    }
    return null;
  }

  /**
   * 从「终点格 cur（刚驶入方向 dIn）」出发，选一个「向前继续走、不在原地折返」的邻居格：
   *   - 候选：直行 → 右转 → 左转（不选来路方向 = 不倒车）；
   *   - 过滤：邻居 n 必须能通行，且 n 前方（除 cur 外）还有别的可通行格（否则走到 n 就被迫折返 = 掉头）；
   *   - 返回 [{ cell:n, dir:d }]（按优先级排序），无可用 → []。
   */
  _fwdNeighbors(cur, dIn, kind) {
    const c = this.city;
    const fx = cur % GRID, fy = (cur / GRID) | 0;
    const out = [];
    const okCell = (i) => i >= 0 && i < N && c.road[i] && c.roadMask[i] && !isTrackRoad(c.road[i]) && laneOkFor(c, i, kind);
    for (const d of [dIn, (dIn + 1) & 3, (dIn + 3) & 3]) {
      const nx = fx + DX[d], ny = fy + DY[d];
      if (!(nx >= 0 && ny >= 0 && nx < GRID && ny < GRID)) continue;
      const n = ny * GRID + nx;
      if (!okCell(n)) continue;
      if (c.roadDir) {
        const oc = onOverAt(c, cur, d);
        if (!oc && c.roadDir[cur] && c.roadDir[cur] !== BIT[d]) continue;
      }
      // n 前方（除 cur 外）是否还有路？没有 = 死胡同，走到 n 只能折返
      const nx2 = nx + DX[d], ny2 = ny + DY[d];
      let hasAhead = false;
      const m = c.roadMask[n] & ~BIT[(d + 2) & 3]; // 去掉来路方向
      if (m) {
        for (const dd of [d, (d + 1) & 3, (d + 3) & 3]) {
          if (!(m & BIT[dd])) continue;
          const ax = nx + DX[dd], ay = ny + DY[dd];
          if (!(ax >= 0 && ay >= 0 && ax < GRID && ay < GRID)) continue;
          if (okCell(ay * GRID + ax)) { hasAhead = true; break; }
        }
      }
      void nx2; void ny2;
      if (!hasAhead && (c.roadMask[n] || 0) !== BIT[(d + 2) & 3]) continue;
      out.push({ cell: n, dir: d, deadEnd: !hasAhead });
    }
    // 先有前路的（非死胡同），后死胡同（真断头路才允许）
    out.sort((a, b) => (a.deadEnd ? 1 : 0) - (b.deadEnd ? 1 : 0));
    return out;
  }

  /** 把一段后续格序列拼到现有路径尾部（保持 s 与几何连续）；路径过长时裁掉前缀并平移 s */
  _appendCells(v, append) {
    const c = this.city;
    const cellsOld = v.path.cells;
    let cells = cellsOld.concat(append);
    let sKeep = v.s;
    if (cells.length > 420) {
      const cut = cells.length - 420;
      const wp = v.path.pts.find((p) => p.ci >= cut);
      const prefixDrop = wp ? wp.s : 0;
      cells = cells.slice(cut);
      sKeep = Math.max(0, sKeep - prefixDrop);
    }
    const np = buildLanePath(c, cells, v.kind);
    if (!np) return false;
    // 位置对齐：续接时原来的「终点格」（端点型车道点）在新路径里可能变成「路口圆弧入口」点
    //   （两者差 0.1~0.4 格）→ 车身会瞬移一下。在新路径上取离旧位置最近的弧长作为新 s。
    const oldP = sampleLanePath(v.path, Math.min(v.s, v.path.len));
    let sNew = Math.min(sKeep, np.len - 0.01);
    if (oldP) {
      let bestD = Infinity, bestS = sNew;
      const lo = Math.max(0, sNew - 1.5), hi = Math.min(np.len - 0.01, sNew + 1.5);
      for (let q = 0; q <= 60; q++) {
        const s = lo + (hi - lo) * (q / 60);
        const p = sampleLanePath(np, s);
        const d = (p.x - oldP.x) * (p.x - oldP.x) + (p.z - oldP.z) * (p.z - oldP.z);
        if (d < bestD) { bestD = d; bestS = s; }
      }
      if (bestD < 0.25 * 0.25) sNew = bestS; // 只在「确实是同一位置」时对齐（0.25 格内）
    }
    v.path = np; v.cells = np.cells; v.s = sNew;
    v.loop = false;
    return true;
  }

  /** 随机 NPC：从当前终点继续向前，在相邻路口转弯/直行到下一个随机目的地（不原地掉头） */
  _continueNpc(v) {
    const c = this.city;
    const rng = this._rng;
    const cellsOld = v.path.cells;
    if (!cellsOld || cellsOld.length < 3) return false;
    const nOld = cellsOld.length;
    const from = cellsOld[nOld - 1];
    const prev = cellsOld[nOld - 2];
    if (!laneOkFor(c, from, v.kind)) return false;
    const dIn = dirBetween(prev, from);
    const candN = this._fwdNeighbors(from, dIn, v.kind);
    const r = rng();
    const lo = r < 0.5 ? 4 : r < 0.82 ? 10 : 22;
    const hi = r < 0.5 ? 10 : r < 0.82 ? 24 : 64;
    const truck = v.kind === 'truck' || v.kind === 'dumpTruck';
    for (const cand of candN) {
      const n = cand.cell;
      // 从 n 出发的路线不许第一步就折回 from（否则等于在 n 处原地掉头）
      let dest = this._randomTarget(n, lo, hi, v.kind);
      if (dest < 0) dest = this._randomTarget(n, 3, 80, v.kind);
      if (dest < 0 || dest === from) continue;
      const route = findRoadRoute(c, n, dest, { truck, bias: 0.02 + rng() * 0.04, noFirst: from });
      if (!route || route.cells.length < 2) continue;
      const append = [n].concat(route.cells.slice(1));
      if (append.length >= 2 && append[1] === prev) continue;
      if (this._appendCells(v, append)) { v._npcGoal = dest; return true; }
    }
    // 最后手段（死胡同 / 绕不出去）：沿原格折返 —— buildLanePath 会在这格画半椭圆 U 形回环
    //   （弧长 ≈1 格、朝向连续、过弯限速），不是原地翻头；总比卡在终点不动好
    if (laneOkFor(c, prev, v.kind)) {
      const okRev = this._appendCells(v, [prev]);
      if (okRev) { v._npcGoal = -1; return true; }
    }
    return false;
  }
}

/** 车辆所属车队类别（按节律管理）：od（通勤/货运）/ npc / inbound / service / loop / other */
function catOfRole(v) {
  if (v.service) return 'service';
  if (v.loop || v.air || v.sea || v.track) return 'loop';
  if (v.role === 'npc') return 'npc';
  if (v.role === 'inbound') return 'inbound';
  return 'od';
}

/** 到停车线的期望速度（格/秒），以舒适减速度在停车线前停稳 */
function stopSpeed(dist, sim, decel = 2.2) {
  if (dist <= 0.18) return 0;
  return Math.sqrt(2 * decel * Math.max(0, dist - 0.18));
}

/** 调试/测试辅助：车辆是否在道路上（按世界坐标落到模拟格，检查该格是道路） */
export function vehicleOnRoad(city, v) {
  if (v.air || v.sea) return true;
  const gx = Math.round(v.x / CELL + HALF - 0.5), gy = Math.round(v.z / CELL + HALF - 0.5);
  if (gx < 0 || gy < 0 || gx >= GRID || gy >= GRID) return false;
  if (!city.road[gy * GRID + gx]) return false;
  // 距该格中心不超过 0.75 格 + 车道偏移（半路宽 ≤ 0.42 格）
  const cx = wx(gx), cz = wz(gy);
  return Math.hypot(v.x - cx, v.z - cz) <= CELL * 0.78;
}

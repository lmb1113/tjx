// 红绿灯相位控制器（纯函数；模拟层车辆与渲染层灯盘共用，保证“看到的灯色”与“车的行为”一致）
// ---------------------------------------------------------------------
// 四方向独立放行（更精细）：
//   方向 = 车辆从哪一侧驶入路口：N 从北驶入（向南）、E 从东驶入（向西）、S 从南驶入（向北）、W 从西驶入（向东）
//   相位循环：N 绿 → N 黄 → 全红 → E 绿 → E 黄 → 全红 → S 绿 → S 黄 → 全红 → W 绿 → W 黄 → 全红 → 回到 N 绿
//   - 绿灯时长按该方向入口拥堵自适应（忙的方向绿灯更长）；黄灯固定；每次切换前有短暂全红清空
//   - 不同路口有相位差（按格坐标错开），整城不会同时变灯
//   - 只有该方向确有道路接入时才给灯（否则该方向 = 'off' 熄灭）
import { GRID } from './constants.js';

/** 每个方向灯组（灯箱）的灯面数：标准横式三灯（红 / 黄 / 绿各一枚圆灯）。
 *  历史：早期版本在绿灯右侧另加了一枚「右转小圆」，绿灯亮时它也跟着亮，看起来像「两个绿圈」；
 *  现只保留三灯，渲染层（WorldView._rebuildSignals）与测试都引用这个常量。 */
export const SIGNAL_LAMPS_PER_GROUP = 3;

export const SIGNAL_TIMING = {
  greenBase: 2.4,   // 单方向基准绿灯（秒）
  greenMin: 1.2,
  greenMax: 4.4,
  yellow: 0.6,      // 黄灯
  allRed: 0.28,     // 全红清空
};

/** 方向常量（与 roadMask 位一致：1=N 2=E 4=S 8=W） */
export const SIG_DIRS = ['N', 'E', 'S', 'W'];
export const SIG_BIT = { N: 1, E: 2, S: 4, W: 8 };
/** 方向 → 该方向车辆在路网里的“驶入偏移”：从该方向驶入的车在路口格的前一格坐标偏移 */
export const SIG_STEP = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

/**
 * 路口配时：返回 { mask, g:[N,E,S,W] 各自绿灯时长, y, r, T, order:[有路的方向] }
 * 只对 mask 中确有道路接入的方向分配绿灯（路口至少要 3 个方向才有红绿灯）。
 *   路口簇（斜路/曲线交叉形成的多个相邻路口格）共用一套配时：mask 取簇的并集，相位差按代表格算。
 *
 * 关键：**周期 T 只由「有路的方向数」决定（固定不变）**，拥堵只用来在各方向之间**重新分配总绿灯时长**
 *   （绿预算 = n × greenBase，按进口拥堵加权分给各方向，每向夹在 [greenMin, greenMax]）。
 *   以前绿灯时长直接按拥堵算 → 每天拥堵一变 T 就变，而相位位置是 (t + offset·T) % T，
 *   T 一变相位就整体跳一大截（亮着绿灯突然切到别的方向、跳过黄灯），看起来就是「红绿灯切换会跳」。
 *   现在 T 恒定 → 相位位置随时间连续推进，只在绿灯段之间缓慢重新分配时长。
 */
export function signalPlan(city, cell) {
  // 把簇内任意一格都归一到代表格（簇路臂并集 / 相位差 / 入口拥堵都以代表格为准）
  const rep = city.junctionRepOf ? city.junctionRepOf(cell) : -1;
  const c0 = rep >= 0 ? rep : cell;
  const mask = (city.juncMask && city.juncMask[c0] ? city.juncMask[c0] : 0) | (rep >= 0 ? 0 : (city.roadMask ? city.roadMask[c0] : 0)) | 0;
  const con = city.congestion || null;
  const y = SIGNAL_TIMING.yellow, r = SIGNAL_TIMING.allRed;
  const g = [0, 0, 0, 0];
  const order = [];
  const raw = [];
  for (let k = 0; k < 4; k++) {
    const d = SIG_DIRS[k];
    if (!(mask & SIG_BIT[d])) continue;
    // 该方向入口前一格的拥堵（越堵分到的绿灯越长）
    const [dx, dy] = SIG_STEP[d];
    const x = c0 % GRID, yy = (c0 / GRID) | 0;
    const nx = x + dx, ny = yy + dy;
    let c = 0;
    if (nx >= 0 && ny >= 0 && nx < GRID && ny < GRID && con) c = Math.min(1.6, con[ny * GRID + nx] || 0);
    raw.push(0.78 + 0.55 * c);
    order.push(k);
  }
  const n = order.length;
  if (n > 0) {
    // 固定绿预算：n × greenBase（与拥堵无关 → 周期 T 恒定）；按各方向进口拥堵权重分配，
    // 触到 [greenMin, greenMax] 的方向固定下来，剩余预算继续按权重分给未触界的方向
    const budget = n * SIGNAL_TIMING.greenBase;
    const gv = new Array(n).fill(0);
    const free = new Array(n).fill(true);
    let left = budget;
    let remRaw = 0;
    for (const w of raw) remRaw += w;
    for (let it = 0; it < n; it++) {
      let changed = false;
      for (let q = 0; q < n; q++) {
        if (!free[q]) continue;
        const v = remRaw > 0 ? (left * raw[q]) / remRaw : left / n;
        if (v < SIGNAL_TIMING.greenMin) { gv[q] = SIGNAL_TIMING.greenMin; free[q] = false; left -= gv[q]; remRaw -= raw[q]; changed = true; }
        else if (v > SIGNAL_TIMING.greenMax) { gv[q] = SIGNAL_TIMING.greenMax; free[q] = false; left -= gv[q]; remRaw -= raw[q]; changed = true; }
        else gv[q] = v;
      }
      if (!changed) break;
    }
    for (let q = 0; q < n; q++) g[order[q]] = gv[q];
  }
  const T = n * (SIGNAL_TIMING.greenBase + y + r);
  return { mask, g, y, r, T: T || 1, order };
}

/** 路口相位差（0..1 周期比例）：由格坐标决定，相邻路口错开 */
export function signalOffsetFrac(cell) {
  const x = cell % GRID, y = (cell / GRID) | 0;
  return ((x * 7 + y * 13) % 11) / 11;
}

/**
 * 某路口在时刻 t（秒）的完整状态：
 *   { phase, remain, cyclePos, cycleLen, active:'N'|...|null, activeState:'green'|'yellow'|null|'allred',
 *     states:{N,E,S,W}（'green'|'yellow'|'red'|'off'）, order }
 */
export function signalCycleAt(city, cell, t) {
  const pl = signalPlan(city, cell);
  const { g, y, r, T, order, mask } = pl;
  const rep = city.junctionRepOf ? city.junctionRepOf(cell) : -1;
  const c0 = rep >= 0 ? rep : cell;
  const p0 = ((t + signalOffsetFrac(c0) * T) % T + T) % T;
  const states = { N: 'off', E: 'off', S: 'off', W: 'off' };
  for (const k of order) states[SIG_DIRS[k]] = 'red';
  let acc = 0, active = null, activeState = 'allred', phase = 0, remain = 0;
  // 未分配方向（无路）：保持 'off'
  for (let q = 0; q < order.length; q++) {
    const k = order[q];
    const d = SIG_DIRS[k];
    const segG = g[k], segY = y, segR = r;
    if (p0 < acc + segG) { active = d; activeState = 'green'; states[d] = 'green'; phase = q * 3; remain = acc + segG - p0; break; }
    if (p0 < acc + segG + segY) { active = d; activeState = 'yellow'; states[d] = 'yellow'; phase = q * 3 + 1; remain = acc + segG + segY - p0; break; }
    if (p0 < acc + segG + segY + segR) { active = null; activeState = 'allred'; phase = q * 3 + 2; remain = acc + segG + segY + segR - p0; break; }
    acc += segG + segY + segR;
  }
  if (remain === 0 && p0 >= acc) { // 浮点兜底：回到第一相位
    const k = order[0];
    if (k !== undefined) { active = SIG_DIRS[k]; activeState = 'green'; states[active] = 'green'; phase = 0; remain = Math.max(0.01, T - p0); }
  }
  return { phase, remain, cyclePos: p0, cycleLen: T, active, activeState, states, order, mask };
}

/** 某路口某方向在时刻 t 的灯色：'green' | 'yellow' | 'red' | 'off'（无灯 / 已关闭 / 该方向无路） */
export function signalStateAt(city, cell, t, dir) {
  // 信号状态记在路口簇的代表格上：簇内任意一格（含代表格）都按代表格的开关态判断
  const rep = city.junctionRepOf ? city.junctionRepOf(cell) : -1;
  const c0 = rep >= 0 ? rep : cell;
  // signal: 1 = 开启；0/2 = 无信号 / 玩家关闭 → 不限制车辆
  if (!city.signal || city.signal[c0] !== 1) return 'off';
  return signalCycleAt(city, c0, t).states[dir] || 'off';
}
/** 该路口红绿灯是否开启（1 = 开；2 = 手动关闭；0 = 非路口）；簇内任意一格按代表格判断 */
export function signalEnabled(city, cell) {
  const rep = city.junctionRepOf ? city.junctionRepOf(cell) : -1;
  const c0 = rep >= 0 ? rep : cell;
  return !!(city.signal && city.signal[c0] === 1);
}

/**
 * 由车辆行进方向（格坐标增量 dx 向东、dz 向南）推导它“从哪一侧驶入路口”：
 *   向南 → 从北驶入 N；向北 → S；向东 → W；向西 → E
 */
export function approachDirOf(dx, dz) {
  if (Math.abs(dz) >= Math.abs(dx)) return dz >= 0 ? 'N' : 'S';
  return dx >= 0 ? 'W' : 'E';
}

/** 相位中文名（UI 用） */
export function phaseName(cy) {
  if (!cy) return '';
  if (cy.activeState === 'allred' || !cy.active) return '全红清空';
  return cy.active + ' 方向' + (cy.activeState === 'green' ? '绿灯' : '黄灯');
}

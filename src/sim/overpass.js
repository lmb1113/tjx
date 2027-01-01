// 跨线桥面层（立体交叉）纯逻辑辅助：同一模拟格里可以同时存在「地面道路」与「跨线桥面」两层，
//   两层互不连通（跨线桥从上方跨过，不产生路口 / 红绿灯），只在各自轴向延伸。
//
// 数据（存在 City 上，均按 N = GRID*GRID 索引）：
//   over[i]       跨线桥面的道路类型（0 = 无）；非 0 即该格是「双层交叉格」
//   overElev[i]   桥面高度级别 1..ELEV.levels（桥面高程 = hgt[i] + overElev * ELEV.height）
//   overAxis[i]   桥面走向：0 = 沿 x（东西），1 = 沿 z（南北）；地面层沿另一轴穿过
//   overMask[i]   桥面层 4 向路臂位（1=N 2=E 4=S 8=W），由 City._rebuildRoadMasks 计算
// 地面层继续使用 road[] / roadMask[] / roadElev[]（双层格的地面层 roadElev = 0）。
import { GRID, CELL, ELEV, ROAD_DEF, isTrackRoad } from './constants.js';

/** 该格是否是双层交叉格（地面 + 跨线桥面） */
export function isDual(city, i) {
  return !!(city && city.over && city.over[i] > 0);
}

/** 高架级别（地面层为 0） */
export function elevOf(city, i) {
  return city && city.roadElev ? (city.roadElev[i] | 0) : 0;
}

/** 跨线桥面顶高度（世界单位；未含 ROAD_LIFT） */
export function overSurfY(city, i) {
  const h = city.hgt ? (city.hgt[i] || 0) : 0;
  if (isDual(city, i)) return h + (city.overElev[i] | 0) * ELEV.height;
  return h;
}

/** 桥面走向轴：0 = 沿 x，1 = 沿 z（非双层格返回 -1） */
export function overAxisOf(city, i) {
  if (!isDual(city, i)) return -1;
  return city.overAxis ? (city.overAxis[i] | 0) : 1;
}

/** 行进方向（0=N 1=E 2=S 3=W）对应的轴向：1/3 → x(0)，0/2 → z(1) */
export function dirAxis(d) {
  return (d === 1 || d === 3) ? 0 : 1;
}

/**
 * 某格沿「轴 a」方向上的路臂属于哪一层（-1 = 没有可用的道路）：
 *   2 = 桥面层（双层格的桥面轴）/ 1 = 普通高架（roadElev>0）/ 0 = 地面层
 */
export function layerOnAxis(city, c, a) {
  const t = city.road ? city.road[c] : 0;
  if (!t || isTrackRoad(t)) return -1;
  if (isDual(city, c)) return (city.overAxis[c] | 0) === a ? 2 : 0;
  return elevOf(city, c) > 0 ? 1 : 0;
}

/** 同轴相邻两格能否相连：同层；普通格允许 ground↔elev（任意高架级，沿用旧规则）；桥面↔高架需 |Δ级| ≤ 1 */
export function layerLinkOk(city, i, j, a) {
  const x = layerOnAxis(city, i, a), y = layerOnAxis(city, j, a);
  if (x < 0 || y < 0) return false;
  if (x === 2 || y === 2) {
    if (x === 2 && y === 2) return (city.overElev[i] | 0) === (city.overElev[j] | 0);
    if (x === 2) return Math.abs((city.overElev[i] | 0) - (city.roadElev[j] | 0)) <= 1;
    return Math.abs((city.roadElev[i] | 0) - (city.overElev[j] | 0)) <= 1;
  }
  if (x === 0 && y === 1) return !isDual(city, i); // 双层格的地面层不直接接高架
  if (x === 1 && y === 0) return !isDual(city, j);
  return x === y || (x !== 0 && y !== 0 && false);
}

/** 某格沿轴 a 的实际道路类型（双层格按层：桥面轴取 over，地面轴取 road） */
export function axisType(city, c, a) {
  if (isDual(city, c) && (city.overAxis[c] | 0) === a) return city.over[c];
  return city.road[c];
}

/**
 * 某格沿轴 a 的车道层实际道路类型：双层格按层取桥面 / 地面；普通格取 road[]
 */
/** 节点 id：0..N-1 = 地面/高架节点（cell），N..2N-1 = 跨线桥面节点（over 层，与地面同格） */
export const NMAX = 1;
export function overNode(cell, N) { return N + cell; }
export function cellOfNode(node, N) { return node >= N ? node - N : node; }
export function isOverNode(node, N) { return node >= N; }

export function typeOnAxis(city, c, a) {
  if (isDual(city, c) && (city.overAxis[c] | 0) === a) return city.over[c];
  return city.road[c];
}

/** 某格沿轴 a 的车道层有效高程（世界单位）：双层格按层取桥面 / 地面纵断面；普通格按高架 / 纵断面 */
export function axisSurfY(city, j, a) {
  if (isDual(city, j)) {
    if ((city.overAxis[j] | 0) === a) return overSurfY(city, j);
    if (city.roadDeck && city.roadDeck[j] > -900) return city.roadDeck[j];
    return city.hgt ? (city.hgt[j] || 0) : 0;
  }
  if (elevOf(city, j) > 0) return (city.hgt ? (city.hgt[j] || 0) : 0) + elevOf(city, j) * ELEV.height;
  if (city.roadDeck && city.roadDeck[j] > -900) return city.roadDeck[j];
  return city.hgt ? (city.hgt[j] || 0) : 0;
}

/** 某格沿轴 a 的车道层道路宽度（世界单位）：双层格按层取桥面 / 地面；普通格取 netW（或 road[] 类型宽） */
export function axisWidth(city, j, a, netW) {
  if (isDual(city, j) && (city.overAxis[j] | 0) === a) {
    const d = ROAD_DEF[city.over[j]];
    return d ? d.width : (netW || 3);
  }
  return netW || (city.road && ROAD_DEF[city.road[j]] ? ROAD_DEF[city.road[j]].width : 3);
}

/** 某格桥面层的道路宽度（世界单位）；非双层格返回 0 */
export function overWidthOf(city, i) {
  if (!isDual(city, i)) return 0;
  const d = ROAD_DEF[city.over[i]];
  return d ? d.width : 0;
}

/** 某格是否可作为「地面道路」（非轨道非高架；双层格的地面层算） */
export function hasGroundRoad(city, i) {
  const t = city.road ? city.road[i] : 0;
  if (!t || isTrackRoad(t)) return false;
  if (isDual(city, i)) return true;
  return elevOf(city, i) === 0;
}

/** 交通用合并掩码：地面层路臂 | 桥面层路臂（双层格两层互相垂直、各自直行） */
export function trafficMaskOf(city, i) {
  const m = city.roadMask ? (city.roadMask[i] || 0) : 0;
  if (city.overMask && city.overMask[i]) return m | city.overMask[i];
  return m;
}

/** 某格在「沿方向 d 行驶」时实际使用的道路类型（双层格按行进方向取桥面或地面） */
export function roadTypeForDir(city, i, d) {
  if (isDual(city, i) && (city.overAxis[i] | 0) === dirAxis(d)) return city.over[i];
  return city.road[i];
}

/** 某格在「沿方向 d 行驶」时是否在桥面层 */
export function onOverLayer(city, i, d) {
  return isDual(city, i) && (city.overAxis[i] | 0) === dirAxis(d);
}

// 格坐标 → 世界坐标（与 WorldView / roadmarks 约定一致）
export const cellWorldX = (x) => (x - GRID / 2 + 0.5) * CELL;
export const cellWorldZ = (y) => (y - GRID / 2 + 0.5) * CELL;

// ============================================================================
// 跨线交叉格写入 / 拆除（City.setOverpass）
// ============================================================================
import { roadElevCost } from './constants.js';

/**
 * 在已有地面道路格上「加一层跨线桥面」（立体交叉）：地面层保留原类型 / 车道 / 单行 / 红绿灯配置，
 * 桥面层沿 bridgeAxis 走向、用 bridgeType 道路类型、高度级别 bridgeElev。
 *   · 该格必须已有地面道路（road[i] != 0、非轨道、非高架）
 *   · 已有桥面且类型/高度/轴向相同 → 无变化（ok:false，reason:''）
 * 返回 setRoad 风格的结果：{ ok, cost, action: 'overlay' | 'remove' }
 */
export function setOverpass(city, x, y, bridgeType, bridgeElev, bridgeAxis) {
  if (!city.inb(x, y)) return { ok: false, reason: '超出地图' };
  const i = y * GRID + x;
  const t = city.road[i];
  if (!t) return { ok: false, reason: '跨线桥面需要建在已有道路上（同一格的地面层）' };
  if (isTrackRoad(t)) return { ok: false, reason: '轨道上不能叠加跨线桥面' };
  if (bridgeType === 0) {
    // 拆除桥面层（保留地面层）
    if (!city.over[i]) return { ok: false, reason: '' };
    city.over[i] = 0; city.overElev[i] = 0; city.overAxis[i] = 0;
    return { ok: true, cost: 0, action: 'remove' };
  }
  if (!ROAD_DEF[bridgeType]) return { ok: false, reason: '无效的道路类型' };
  const elev = Math.max(1, Math.min(ELEV.levels, bridgeElev | 0));
  const axis = (bridgeAxis | 0) === 0 ? 0 : 1;
  const oldT = city.over[i] | 0, oldE = city.overElev[i] | 0, oldA = city.overAxis[i] | 0;
  if (oldT === bridgeType && oldE === elev && oldA === axis) return { ok: false, reason: '' };
  const cost = roadElevCost(bridgeType, elev);
  if (city.money < cost && !city.freeMode) return { ok: false, reason: '资金不足' };
  city.money -= cost;
  city.over[i] = bridgeType; city.overElev[i] = elev; city.overAxis[i] = axis;
  return { ok: true, cost, action: 'overlay' };
}

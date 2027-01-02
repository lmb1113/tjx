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

/**
 * 同轴相邻两格能否相连：同层；高度不同的两端按「坡道」处理——
 *   相邻两格高差不能超过 ELEV.maxStep 级（默认 1 级 = 3 单位 / 8 单位格 ≈ 21° 坡道）：
 *   · 地面 ↔ 高架：只接 1 级高架（+3）；+6 / +9 直接贴地面属于坡道过陡，不连通
 *   · 高架 ↔ 高架：只接同级或相邻级（|Δ级| ≤ maxStep）
 *   · 桥面 ↔ 高架：|Δ级| ≤ maxStep
 *   · 双层格的地面层不直接接高架；桥面层只接同高度桥面 / 相邻级高架
 */
export function layerLinkOk(city, i, j, a) {
  const x = layerOnAxis(city, i, a), y = layerOnAxis(city, j, a);
  if (x < 0 || y < 0) return false;
  const step = ELEV.maxStep | 0;
  if (x === 2 || y === 2) {
    if (x === 2 && y === 2) return (city.overElev[i] | 0) === (city.overElev[j] | 0);
    if (x === 2) return Math.abs((city.overElev[i] | 0) - (city.roadElev[j] | 0)) <= step;
    return Math.abs((city.roadElev[i] | 0) - (city.overElev[j] | 0)) <= step;
  }
  if (x === 0 && y === 1) return !isDual(city, i) && (city.roadElev[j] | 0) <= step; // 双层格的地面层不直接接高架；高架太高不构成坡道
  if (x === 1 && y === 0) return !isDual(city, j) && (city.roadElev[i] | 0) <= step;
  if (x === 1 && y === 1) return Math.abs((city.roadElev[i] | 0) - (city.roadElev[j] | 0)) <= step;
  return x === y;
}

/**
 * 某格「沿轴 a 的那一层」的高架级别（级）：0 = 地面层 / 1..3 = 高架或桥面；无路（含轨道）返回 -1。
 * 用于坡道坡度检查：相邻两格沿连接轴的层高差 > ELEV.maxStep 即坡道过陡。
 */
export function layerElevOn(city, j, a) {
  const t = city && city.road ? city.road[j] : 0;
  if (!t || isTrackRoad(t)) return -1;
  if (isDual(city, j)) return (city.overAxis[j] | 0) === a ? (city.overElev[j] | 0) : 0;
  return city.roadElev ? (city.roadElev[j] | 0) : 0;
}

/** 高架坡道过陡的中文原因（预览 / 面板 / toast 共用） */
export function steepReason(elev, other) {
  return `坡道过陡：相邻高差 ${Math.abs((elev | 0) - (other | 0))} 级，最多允许 ${ELEV.maxStep | 0} 级（+${(ELEV.maxStep | 0) * ELEV.height} 单位）——请从地面先铺 +${ELEV.height}（1 级）引桥再逐级升高，或降低当前高度`;
}

/**
 * 新建 / 改高度的高架格（elev>0）与相邻已有道路的高差是否超过斜坡上限（纯函数，不改城市）。
 *   plan = planRoadCell(...) 的结果；规则：
 *     · 只在「本格有高架/桥面层」时检查（地面路 / 下穿（under）不拦，层间不连通由 layerLinkOk 处理）
 *     · 普通高架（add / relevel）：四个方向的邻格（非轨道）沿该方向轴的高架级别与本格级别比较
 *     · 跨线（over）：只比较桥面轴方向的两个邻格（桥面高程 = 新高度）；垂直轴上的地面层不变
 *     · 邻格是「地面层」记 0 级 —— 即 +6 / +9 直接贴着地面道路不成立（超过 1 级坡道）
 *   返回 '' = 允许；否则返回中文原因（blocked）。
 */
export function rampConflict(city, i, type, elev, axis, plan, elevAt = null) {
  const e = elev | 0;
  if (!plan || !plan.ok) return '';
  if (isTrackRoad(type)) return '';
  const over = plan.action === 'over';
  const plain = (plan.action === 'add' || plan.action === 'relevel');
  if (!over && !plain) return '';
  if (e <= 0) return '';
  const step = ELEV.maxStep | 0;
  const x = i % GRID, y = (i / GRID) | 0;
  const a = (axis === 0 || axis === 1) ? (axis | 0) : -1;
  const lvOf = elevAt || ((j, ax) => layerElevOn(city, j, ax));
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (const [dx, dy] of dirs) {
    const nx = x + dx, ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
    const j = ny * GRID + nx;
    const ax = dx !== 0 ? 0 : 1;
    // 跨线桥面只与桥面轴方向的两格构成坡道（垂直方向是地面层，不受桥面高度影响）；
    // 但「路线沿此方向继续，且邻格是会被本路垂直跨过的旧地面路（建成后成同高双层桥面）」→ 豁免。
    // 注意：只对「沿路线前进方向」的邻格豁免（路线里的交叉格还没写成双层，会误判成 0 级陡坡）；
    //       单格点击 / 垂直于路线的邻格不豁免（它们不会被本路跨过，仍是悬崖）。
    let nextIsOver = false;
    if (a >= 0 && ax === a && layerElevOn(city, j, ax) === 0) {
      nextIsOver = planRoadCell(city, j, type, e, ax).action === 'over';
    }
    if (over && a >= 0 && ax !== a && !nextIsOver) continue;
    let ne = lvOf(j, ax);
    if (ne < 0) continue;
    if (nextIsOver) ne = e; // 邻格会被本路跨成同高桥面 → 不构成陡坡
    if (Math.abs(e - ne) > step) return steepReason(e, ne);
  }
  return '';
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

/**
 * 已有道路格在「该层」上的走向（用于新路跨过时判定是平面交叉还是同向重叠）：
 *   只看与本格同类（同 type、同高架层 elev）的邻格，避免被刚接上的其他道路影响。
 *   返回 0 = 沿 x（东西）/ 1 = 沿 z（南北）/ -1 = 无法判定（孤立单格 / 路口 / 斜向阶梯）。
 *   elev = 0：地面层（邻格须 roadElev=0 且非轨道）；elev > 0：高架层（邻格 roadElev 同 elev 且非轨道）。
 */
export function existingRoadAxis(city, i, type, elev = 0) {
  const road = city.road, re = city.roadElev;
  const oldT = type !== undefined ? type : road[i];
  if (!oldT || isTrackRoad(oldT)) return -1;
  const x = i % GRID, y = (i / GRID) | 0;
  const same = (j) => {
    if (j < 0 || j >= GRID * GRID) return false;
    if (road[j] !== oldT || isTrackRoad(road[j])) return false;
    const e = re ? (re[j] | 0) : 0;
    return e === (elev | 0);
  };
  const ew = (x > 0 && same(i - 1)) || (x < GRID - 1 && same(i + 1));
  const ns = (y > 0 && same(i - GRID)) || (y < GRID - 1 && same(i + GRID));
  if (ew && !ns) return 0;
  if (ns && !ew) return 1;
  return -1;
}

/**
 * 路线逐格的走向（0 = 沿 x，1 = 沿 z，-1 = 转弯 / 单格无法判定）。
 *   用相邻两格（前驱、后继）的坐标差判断：x 方向差为主 → 0；y 为主 → 1；
 *   前后驱分别在 x 与 y 方向（拐角）或首尾缺失 → -1。
 */
export function routeAxes(cells) {
  const n = cells ? cells.length : 0;
  const out = new Int8Array(n).fill(-1);
  if (n < 2) return out;
  for (let k = 0; k < n; k++) {
    const cur = cells[k];
    let px = -1, py = -1;
    // 找前后各一个不同的邻格（跳过与当前同格的重复）
    for (let j = k - 1; j >= 0; j--) { if (cells[j][0] !== cur[0] || cells[j][1] !== cur[1]) { px = cells[j][0]; py = cells[j][1]; break; } }
    let nx = -1, ny = -1;
    for (let j = k + 1; j < n; j++) { if (cells[j][0] !== cur[0] || cells[j][1] !== cur[1]) { nx = cells[j][0]; ny = cells[j][1]; break; } }
    const dx = (px >= 0 ? cur[0] - px : 0) + (nx >= 0 ? nx - cur[0] : 0);
    const dy = (py >= 0 ? cur[1] - py : 0) + (ny >= 0 ? ny - cur[1] : 0);
    if (dx !== 0 && dy !== 0) { out[k] = -1; continue; }
    if (dx !== 0) out[k] = 0;
    else if (dy !== 0) out[k] = 1;
    else out[k] = -1;
  }
  return out;
}

/** 同类型道路原地调整高度级别的差价（升 85% / 降 12%，与旧规则一致） */
export function relevelCost(oldType, oldElev, newType, newElev) {
  const oldC = roadElevCost(oldType, oldElev | 0);
  const newC = roadElevCost(newType, newElev | 0);
  const diff = newC - oldC;
  return Math.round(Math.max(0, diff) * 0.85 + Math.max(0, -diff) * 0.12);
}

/**
 * 单格道路施工规划（纯函数，不改城市）：统一「禁止覆盖 + 立交跨过」规则，供 setRoad / evaluateRoute /
 * commitRoute / 立交模板共用，保证预览、计价与实际落地完全一致。
 *
 * 规则（参考《城市：天际线》：道路不能直接覆盖已有道路）：
 *   · old 为空                          → action 'add'：新建（造价 roadElevCost(type, elev)）
 *   · old 同类同高度                    → action 'none'：已存在（无改动、不收费）
 *   · 轨道 ↔ 普通道路 互斥              → blocked
 *   · 已有跨线桥面（双层交叉格）         → blocked（不能再叠加；同型同高视为 none）
 *   · 地面 ↔ 地面：
 *       - 新路走向与旧路垂直（或旧路本身是路口 / 斜向）→ action 'junction'：只接通成路口，
 *         保留旧路等级、不收费（十字 / 丁字路口由两侧各修一段路自然形成）
 *       - 同向重叠（或单格点击无法判定走向）→ blocked（不能覆盖）
 *   · 新高架 ↔ 旧地面：
 *       - 垂直跨过 → action 'over'：自动成「双层交叉格」，地面保留 + 新路写入桥面层 over（互不连通）
 *       - 同向且同类型 → action 'relevel'：原地抬高（按差价，改高度不是覆盖）
 *       - 同向不同类型 / 单格点击不同类型 → blocked
 *   · 新地面 ↔ 旧高架：
 *       - 垂直穿过 → action 'under'：旧高架转入桥面层 over，新地面路铺在下面（互不连通）
 *       - 同向且同类型 → action 'relevel'：原地降为地面（按差价）
 *       - 同向不同类型 / 单格点击不同类型 → blocked
 *   · 高架 ↔ 高架：同类型同走向 → relevel（升/降级）；其他 → blocked（两条高架不能重叠）
 *
 * axis：新路在该格的走向（0 = 沿 x，1 = 沿 z，-1 = 单格 / 转弯，无法判定）。
 * 返回 { ok, action: 'add'|'none'|'junction'|'over'|'under'|'relevel'|'blocked', cost, reason, over?, old? }
 *   over = { type, elev, axis }：需要写入 over[] 的桥面层（action 'over' / 'under' 时）
 */
export function planRoadCell(city, i, type, elev, axis = -1) {
  const e = elev | 0;
  const old = (city.road ? city.road[i] : 0) | 0;
  const oldElev = city.roadElev ? (city.roadElev[i] | 0) : 0;
  const oldOver = city.over ? (city.over[i] | 0) : 0;
  const trackNew = isTrackRoad(type);
  const a = (axis === 0 || axis === 1) ? (axis | 0) : -1;
  const nm = (t) => (ROAD_DEF[t] && ROAD_DEF[t].name) || '道路';
  if (!city.road || old === 0) return { ok: true, action: 'add', cost: roadElevCost(type, e), reason: '' };
  if (isTrackRoad(old) !== trackNew) {
    return { ok: false, action: 'blocked', cost: 0, reason: trackNew ? '轨道不能与道路重叠（请拆掉道路后再铺轨，或用高架从上方跨过）' : '请先拆掉轨道再修路' };
  }
  if (old === type && oldElev === e) return { ok: false, action: 'none', cost: 0, reason: '' };
  if (trackNew) {
    if (old !== type) return { ok: false, action: 'blocked', cost: 0, reason: '该格已有另一种轨道（请先拆除再铺）' };
    return { ok: true, action: 'relevel', cost: relevelCost(old, oldElev, type, e), reason: '' };
  }
  if (oldOver) {
    return { ok: false, action: 'blocked', cost: 0, reason: '该格是立交交叉格（已有跨线桥面），不能再叠加道路' };
  }
  // 地面 ↔ 地面
  if (oldElev === 0 && e === 0) {
    if (a < 0) {
      return { ok: false, action: 'blocked', cost: 0, reason: `该格已有${nm(old)}道路（道路不能覆盖；改等级请先拆除，或从上方修高架跨过）` };
    }
    const gAx = existingRoadAxis(city, i, old, 0);
    if (gAx >= 0 && gAx === a) {
      return { ok: false, action: 'blocked', cost: 0, reason: `该格已有同向的${nm(old)}道路（道路不能覆盖；改等级请先拆除，或改用高架从上方跨过）` };
    }
    return { ok: true, action: 'junction', cost: 0, reason: '' };
  }
  // 新高架 ↔ 旧地面
  if (oldElev === 0 && e > 0) {
    const gAx = existingRoadAxis(city, i, old, 0);
    if (a >= 0 && gAx >= 0 && a === gAx) {
      // 拖拽同向重叠：即使是同类型也只允许「同一高度」的无变化（上面已返回 none），不同高度视为覆盖 → 拒绝
      // 改高度请用单格点击（原地抬高/降级）或先拆除
      return { ok: false, action: 'blocked', cost: 0, reason: old === type ? `该格已有同向的${nm(old)}道路（改高度请点单格或先拆除，拖拽不能覆盖已有路段）` : `该格已有同向的${nm(old)}道路（高架只能从上方垂直跨过，不能与旧路同向叠放；并行高架请建在相邻格）` };
    }
    if (a >= 0) {
      if (groundWouldBreak(city, i, old, 0, a)) {
        return { ok: false, action: 'blocked', cost: 0, reason: '该格是路口 / 斜向 / 转弯的地面道路，从这里叠高架会把地面连通切断（请换一格或先把地面路拉直）' };
      }
      return { ok: true, action: 'over', cost: roadElevCost(type, e), reason: '', over: { type, elev: e, axis: a } };
    }
    if (old === type) return { ok: true, action: 'relevel', cost: relevelCost(old, oldElev, type, e), reason: '' };
    return { ok: false, action: 'blocked', cost: 0, reason: `该格已有${nm(old)}道路（高架要跨过请拖出一条穿过它的路线；改等级请先拆除）` };
  }
  // 新地面 ↔ 旧高架
  if (oldElev > 0 && e === 0) {
    const eAx = existingRoadAxis(city, i, old, oldElev);
    if (a >= 0 && eAx >= 0 && a === eAx) {
      return { ok: false, action: 'blocked', cost: 0, reason: old === type ? `该格已有同向的高架${nm(old)}道路（降回地面请点单格或先拆除，拖拽不能覆盖已有路段）` : `该格已有同向的高架${nm(old)}道路（地面路不能与它重叠；改线请先拆除）` };
    }
    if (a >= 0) {
      const bAx = eAx >= 0 ? eAx : (1 - a);
      return { ok: true, action: 'under', cost: roadElevCost(type, 0), reason: '', over: { type: old, elev: oldElev, axis: bAx } };
    }
    if (old === type) return { ok: true, action: 'relevel', cost: relevelCost(old, oldElev, type, e), reason: '' };
    return { ok: false, action: 'blocked', cost: 0, reason: `该格已有高架${nm(old)}道路（地面道路从下方穿过请拖出一条穿过它的路线；或先拆除再修）` };
  }
  // 高架 ↔ 高架
  if (old === type) {
    const eAx = existingRoadAxis(city, i, old, oldElev);
    if (a >= 0) {
      // 拖拽遇到已有高架（无论同向还是交叉）→ 不能重叠，直接拒绝
      return { ok: false, action: 'blocked', cost: 0, reason: eAx >= 0 && a !== eAx ? '该格已有不同走向的高架道路（两条高架不能重叠；改线请先拆除）' : `该格已有同向的高架${nm(old)}道路（改高度请点单格或先拆除，拖拽不能覆盖已有路段）` };
    }
    if (a >= 0 && eAx >= 0 && a !== eAx) {
      return { ok: false, action: 'blocked', cost: 0, reason: '该格已有不同走向的高架道路（两条高架不能重叠；改线请先拆除）' };
    }
    return { ok: true, action: 'relevel', cost: relevelCost(old, oldElev, type, e), reason: '' };
  }
  return { ok: false, action: 'blocked', cost: 0, reason: `该格已有高架${nm(old)}道路（不能重叠；改线请先拆除）` };
}

/**
 * 若把该格叠成双层交叉格（桥面沿 overAxis），地面层的连通会不会被切断：
 *   双层格里地面层只沿「垂直于桥面轴」的那一轴连通（layerLinkOk 对地面层不看类型，
 *   只看邻格是不是地面道路）→ 若桥面轴方向的邻格有「任何地面道路」（非轨道、非高架、非双层格），
 *   叠桥就会把这条地面连接切断。
 *   返回 true = 会切断（不允许叠桥）。用于斜向 / 路口 / 转弯 / 不同类型相接处的保护。
 */
export function groundWouldBreak(city, i, oldType, oldElev, overAxis) {
  const road = city.road, re = city.roadElev, over = city.over;
  const x = i % GRID, y = (i / GRID) | 0;
  const isGroundRoad = (j) => {
    if (j < 0 || j >= GRID * GRID) return false;
    const t = road[j];
    if (!t || isTrackRoad(t)) return false;
    if (re && re[j]) return false;            // 高架不算地面层
    if (over && over[j] > 0) return false;    // 邻格已是双层格
    return true;
  };
  if (overAxis === 1) {
    // 桥面沿 z（南北）：地面层只保留东西向 → 南北轴有地面邻格就会被切断
    return (y > 0 && isGroundRoad(i - GRID)) || (y < GRID - 1 && isGroundRoad(i + GRID));
  }
  // 桥面沿 x（东西）：地面层只保留南北向 → 东西轴有地面邻格就会被切断
  return (x > 0 && isGroundRoad(i - 1)) || (x < GRID - 1 && isGroundRoad(i + 1));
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

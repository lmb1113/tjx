// 立交桥模板（参考《城市：天际线》的立交 / 环岛一键铺设）：
//   每个模板由一串「相对中心格」的道路 / 跨线桥面操作描述，plan 时旋转 + 校验（占地、已购、水域、设施、轨道、资金），
//   apply 时逐格 setRoad / setOverpass（依赖 City 的双层交叉格：同一格地面层 + 跨线桥面层）。
//
// 模板（相对中心 (0,0)，rot = 0..3 表示顺时针旋转 90°×rot）：
//   roundabout 环岛       —— 地面 7×7 环道 + 4 条进出口，无红绿灯（环岛让行）
//   overpass   跨线桥     —— 地面主干道 + 南北向高架快速路跨过（交叉格为双层格），无红绿灯
//   diamond    菱形立交   —— 跨线桥 + 4 条上下匝道（主干道 ↔ 快速路互通）
//   clover     苜蓿叶立交 —— 跨线桥 + 4 条环形匝道（主干道 ↔ 快速路互通，占地更大）
//
// 纯逻辑（不依赖 THREE / DOM），可单测。
import { GRID, ELEV, ROAD_DEF, roadElevCost, isTrackRoad } from './constants.js';
import { setOverpass, planRoadCell, routeAxes, rampConflict, layerElevOn } from './overpass.js';

const ROUNDABOUT_RING = 3;
const ARM_LEN = 3;
const RAMP_TYPE = 1; // 匝道用支路

/** 把相对偏移按 rot（顺时针 90°×rot）旋转 */
export function rotateOffset(dx, dy, rot) {
  const r = ((rot | 0) % 4 + 4) % 4;
  if (r === 0) return [dx, dy];
  if (r === 1) return [dy === 0 ? 0 : -dy, dx];
  if (r === 2) return [dx === 0 ? 0 : -dx, dy === 0 ? 0 : -dy];
  return [dy, dx === 0 ? 0 : -dx];
}

/**
 * 模板定义：返回 { name, desc, half（半径，含外侧格）, ops }
 *   ops：{ kind:'road', dx, dy, type, elev } | { kind:'over', dx, dy, type, elev, axis }（axis 0=x 1=z）
 */
export function interchangeTemplate(key) {
  if (key === 'roundabout') {
    const ops = [];
    const R = ROUNDABOUT_RING;
    // 环道：边长 2R+1 的方形环（次干道）
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        const onRing = Math.abs(dx) === R || Math.abs(dy) === R;
        if (onRing) ops.push({ kind: 'road', dx, dy, type: 6, elev: 0 });
      }
    }
    // 4 条进出口（干道），从环外一格到环外 ARM_LEN 格
    for (const [ux, uy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (let k = R + 1; k <= R + ARM_LEN; k++) ops.push({ kind: 'road', dx: ux * k, dy: uy * k, type: 2, elev: 0 });
    }
    return { key, name: '环岛', desc: '地面 7×7 环道 + 4 条进出口（次干道环道 + 干道进出口），无红绿灯（环岛让行）', half: R + ARM_LEN, ops };
  }
  if (key === 'overpass') {
    const ops = [];
    const H = 6;
    // 地面主干道（东西向，干道）
    for (let dx = -H; dx <= H; dx++) ops.push({ kind: 'road', dx, dy: 0, type: 2, elev: 0 });
    // 南北向快速路：中间 3 格 ×2 高架，外侧 1 级坡道，两端落地
    for (const sy of [1, -1]) {
      for (let k = 1; k <= 3; k++) ops.push({ kind: 'road', dx: 0, dy: sy * k, type: 8, elev: 2 });
      ops.push({ kind: 'road', dx: 0, dy: sy * 4, type: 8, elev: 1 });
      for (let k = 5; k <= H; k++) ops.push({ kind: 'road', dx: 0, dy: sy * k, type: 8, elev: 0 });
    }
    // 交叉格：地面干道 + 桥面快速路（沿 z 轴）
    ops.push({ kind: 'over', dx: 0, dy: 0, type: 8, elev: 2, axis: 1 });
    return { key, name: '跨线桥', desc: '地面主干道（东西）+ 高架快速路（南北）跨过，交叉格上下分层、互不连通、无红绿灯', half: H, ops };
  }
  if (key === 'diamond') {
    const ops = [];
    const H = 6;
    for (let dx = -H; dx <= H; dx++) ops.push({ kind: 'road', dx, dy: 0, type: 2, elev: 0 });
    for (const sy of [1, -1]) {
      for (let k = 1; k <= 3; k++) ops.push({ kind: 'road', dx: 0, dy: sy * k, type: 8, elev: 2 });
      ops.push({ kind: 'road', dx: 0, dy: sy * 4, type: 8, elev: 1 });
      for (let k = 5; k <= H; k++) ops.push({ kind: 'road', dx: 0, dy: sy * k, type: 8, elev: 0 });
    }
    ops.push({ kind: 'over', dx: 0, dy: 0, type: 8, elev: 2, axis: 1 });
    // 4 条上下匝道（支路，1 级）：从主干道 (2sx,0) 上到快速路 (0,2sy)
    for (const sx of [1, -1]) {
      for (const sy of [1, -1]) {
        ops.push({ kind: 'road', dx: 2 * sx, dy: 1 * sy, type: RAMP_TYPE, elev: 1 });
        ops.push({ kind: 'road', dx: 2 * sx, dy: 2 * sy, type: RAMP_TYPE, elev: 1 });
        ops.push({ kind: 'road', dx: 1 * sx, dy: 2 * sy, type: RAMP_TYPE, elev: 1 });
      }
    }
    return { key, name: '菱形立交', desc: '跨线桥 + 4 条上下匝道（主干道 ↔ 快速路互通），无红绿灯', half: H, ops };
  }
  if (key === 'clover') {
    const ops = [];
    const H = 7;
    for (let dx = -H; dx <= H; dx++) ops.push({ kind: 'road', dx, dy: 0, type: 2, elev: 0 });
    for (const sy of [1, -1]) {
      for (let k = 1; k <= 4; k++) ops.push({ kind: 'road', dx: 0, dy: sy * k, type: 8, elev: 2 });
      ops.push({ kind: 'road', dx: 0, dy: sy * 5, type: 8, elev: 1 });
      for (let k = 6; k <= H; k++) ops.push({ kind: 'road', dx: 0, dy: sy * k, type: 8, elev: 0 });
    }
    ops.push({ kind: 'over', dx: 0, dy: 0, type: 8, elev: 2, axis: 1 });
    // 4 条环形匝道（支路，1 级）：(2sx,0) → 绕到 (0,3sy) 的快速路
    for (const sx of [1, -1]) {
      for (const sy of [1, -1]) {
        for (const [dx, dy] of [[2 * sx, 1 * sy], [3 * sx, 1 * sy], [3 * sx, 2 * sy], [3 * sx, 3 * sy], [2 * sx, 3 * sy], [1 * sx, 3 * sy]]) {
          ops.push({ kind: 'road', dx, dy, type: RAMP_TYPE, elev: 1 });
        }
      }
    }
    return { key, name: '苜蓿叶立交', desc: '跨线桥 + 4 条环形匝道（主干道 ↔ 快速路互通，占地更大），无红绿灯', half: H, ops };
  }
  return null;
}

export const INTERCHANGE_KEYS = ['roundabout', 'overpass', 'diamond', 'clover'];

/** 模板列表（供 UI 面板：key / 名称 / 说明 / 占地格数） */
export function interchangeList() {
  return INTERCHANGE_KEYS.map((k) => {
    const t = interchangeTemplate(k);
    return { key: k, name: t.name, desc: t.desc, half: t.half, size: t.half * 2 + 1, cells: t.ops.length };
  });
}

/**
 * 规划某模板放在 (cx, cy)（中心格）：返回 { ok, key, cx, cy, rot, ops, cost, blocked, reasons, count }
 *   ops：已旋转并换算成绝对格坐标的 [{ x, y, kind, type, elev, axis }]
 *   不修改城市（只做可行性与费用预判）。
 */
export function planInterchange(city, key, cx, cy, rot = 0) {
  const tpl = interchangeTemplate(key);
  if (!tpl) return { ok: false, key, cx, cy, rot, ops: [], cost: 0, blocked: 0, reasons: ['未知模板'], count: 0 };
  const r = ((rot | 0) % 4 + 4) % 4;
  const ops = [];
  const seen = new Map();
  for (const o of tpl.ops) {
    const [dx, dy] = rotateOffset(o.dx, o.dy, r);
    const x = cx + dx, y = cy + dy;
    const key2 = o.kind + ':' + x + ',' + y;
    if (seen.has(key2)) continue;
    seen.set(key2, true);
    const axis = o.axis === undefined ? undefined : (r % 2 === 0 ? o.axis : (1 - o.axis));
    ops.push({ x, y, kind: o.kind, type: o.type, elev: o.elev, axis });
  }
  // 先处理地面/高架道路，再处理跨线桥面（后者依赖同格已有地面道路）
  ops.sort((a, b) => (a.kind === 'over' ? 1 : 0) - (b.kind === 'over' ? 1 : 0));
  const planRoad = new Map(); // 本模板内已经铺好的地面路（用于判定 over 格是否有地面层）
  let cost = 0, blocked = 0;
  const reasons = [];
  const reasonCount = {};
  // 模板内部的走向：同一格可能既出现在东西向干道也出现在其他路里 → 先按模板自己的道路算走向表
  const roadOps = ops.filter((o) => o.kind === 'road');
  const axisOf = new Map();
  for (const o of roadOps) {
    const xs = roadOps.filter((q) => q.y === o.y && Math.abs(q.x - o.x) === 1);
    const ys = roadOps.filter((q) => q.x === o.x && Math.abs(q.y - o.y) === 1);
    // 走向：左右有邻居为 x 向；否则上下有邻居为 z 向；都有（交叉）→ undefined（保持 -1）
    const hasX = xs.length > 0, hasY = ys.length > 0;
    if (hasX && !hasY) axisOf.set(o.x + ',' + o.y, 0);
    else if (hasY && !hasX) axisOf.set(o.x + ',' + o.y, 1);
  }
  // 规划内「高架级别查询」：模板里尚未施工的格按模板自身的高度算（整座立交是一起建成的），
  // 模板之外（已有路网）按实际层高 → 这样内部坡道不会互相误判为过陡，而贴到外部地面道路时能拦住。
  const plannedElev = new Map();
  for (const o of roadOps) plannedElev.set(o.y * GRID + o.x, o.elev | 0);
  for (const o of ops) if (o.kind === 'over') plannedElev.set(o.y * GRID + o.x, o.elev | 0);
  const elevAt = (j, ax) => {
    if (plannedElev.has(j)) return plannedElev.get(j) | 0; // 模板内（含跨线桥面）：按模板规划高度
    return layerElevOn(city, j, ax);
  };
  for (const op of ops) {
    const i = op.y * GRID + op.x;
    if (op.x < 0 || op.y < 0 || op.x >= GRID || op.y >= GRID) { blocked++; reasonCount['超出地图'] = (reasonCount['超出地图'] || 0) + 1; op.blocked = true; continue; }
    const owned = city._mapOwned ? city._mapOwned(i) : true;
    if (!owned) { blocked++; reasonCount['未购买地块'] = (reasonCount['未购买地块'] || 0) + 1; op.blocked = true; continue; }
    const curT = city.road[i] | 0;
    const curE = city.roadElev ? (city.roadElev[i] | 0) : 0;
    if (isTrackRoad(curT)) { blocked++; reasonCount['轨道占用'] = (reasonCount['轨道占用'] || 0) + 1; op.blocked = true; continue; }
    const isOver = op.kind === 'over';
    if (op.elev === 0 && !isOver && city.terrain[i] === 2) { blocked++; reasonCount['水域'] = (reasonCount['水域'] || 0) + 1; op.blocked = true; continue; }
    if (city.facType[i] !== 0 && curT === 0) { blocked++; reasonCount['设施占用'] = (reasonCount['设施占用'] || 0) + 1; op.blocked = true; continue; }
    if (isOver) {
      // 跨线桥面层：需要同格有地面道路（本模板铺的或已有的）
      const hasGround = planRoad.has(i) || (curT !== 0 && !isTrackRoad(curT) && curE === 0) || (curT !== 0 && !isTrackRoad(curT));
      if (!hasGround) { blocked++; reasonCount['缺少地面层'] = (reasonCount['缺少地面层'] || 0) + 1; op.blocked = true; continue; }
      const oe = op.elev | 0, ot = op.type | 0;
      const same = city.over && city.over[i] === ot && city.overElev[i] === oe && city.overAxis[i] === op.axis;
      if (!same) cost += roadElevCost(ot, oe); // 新铺桥面按新修计费（不能再按旧覆盖差价）
      continue;
    }
    planRoad.set(i, op);
    const ax = axisOf.has(op.x + ',' + op.y) ? axisOf.get(op.x + ',' + op.y) : -1;
    op.axis = ax;
    const plan = planRoadCell(city, i, op.type, op.elev | 0, ax);
    if (plan.action === 'none') continue;
    if (plan.action === 'blocked') {
      blocked++; op.blocked = true;
      const why = /同向/.test(plan.reason) ? '同向道路重叠' : (/高架/.test(plan.reason) ? '高架重叠' : '道路重叠');
      reasonCount[why] = (reasonCount[why] || 0) + 1;
      continue;
    }
    if (plan.action === 'over' || plan.action === 'under') { cost += plan.cost; continue; }
    // 高架坡道坡度：模板里高架与相邻地面/较低层的落差超过 ELEV.maxStep 级 → 坡道过陡，规划不可建
    const steep = rampConflict(city, i, op.type, op.elev | 0, ax, plan, elevAt);
    if (steep) {
      blocked++; op.blocked = true;
      reasonCount['坡道过陡'] = (reasonCount['坡道过陡'] || 0) + 1;
      continue;
    }
    cost += plan.cost || 0;
  }
  cost = Math.round(cost);
  for (const k in reasonCount) reasons.push(`${reasonCount[k]} 格${k}`);
  const affordable = cost <= city.money || city.freeMode;
  return { ok: blocked === 0 && affordable, key, cx, cy, rot: r, ops, cost, blocked, reasons, affordable, count: ops.length, half: tpl.half, name: tpl.name };
}

/**
 * 一键铺设：按规划结果落地。返回 { ok, changed, cost, blocked, reasons, freeFlow（关掉的红绿灯数） }
 *   全部格都必须可建（planInterchange.ok）才施工；否则不落地（像天际线的「无法建造」）。
 */
export function applyInterchange(city, key, cx, cy, rot = 0) {
  const plan = planInterchange(city, key, cx, cy, rot);
  if (!plan.ok) return { ok: false, changed: 0, cost: 0, blocked: plan.blocked, reasons: plan.reasons, plan };
  let changed = 0, cost = 0;
  // 先道路（含高架引道），再跨线桥面
  for (const op of plan.ops) {
    if (op.kind !== 'road') continue;
    const opts = { elev: op.elev | 0 };
    if (op.axis === 0 || op.axis === 1) opts.axis = op.axis;
    const r = city.setRoad(op.x, op.y, op.type, opts);
    if (r.ok) { changed++; cost += r.cost || 0; }
    else if (r.reason) { plan.blocked++; plan.reasons = [...new Set([...(plan.reasons || []), r.reason])]; }
  }
  for (const op of plan.ops) {
    if (op.kind !== 'over') continue;
    const r = setOverpass(city, op.x, op.y, op.type, op.elev | 0, op.axis);
    if (r.ok) { changed++; cost += r.cost || 0; }
  }
  // 立交内部不设红绿灯：把规划范围内的路口簇信号关掉（signal = 2，与手动关闭一致），并打上 icMask 标记
  let freeFlow = 0;
  if (city.icMask) for (const op of plan.ops) city.icMask[op.y * GRID + op.x] = 1;
  city.dirty.graph = true;
  city.markCoverageDirty(); // 新铺的路可能让旁边的设施接路 → 覆盖要重算
  city._rebuildGraph();
  const seenRep = new Set();
  for (const op of plan.ops) {
    const i = op.y * GRID + op.x;
    const rep = city.juncRep ? city.juncRep[i] : -1;
    if (rep < 0 || seenRep.has(rep)) continue;
    seenRep.add(rep);
    if (city.signal[rep] === 1) { city.signal[rep] = 2; freeFlow++; }
  }
  if (freeFlow) { city.dirty.graph = true; city._rebuildGraph(); }
  return { ok: true, changed, cost, blocked: 0, reasons: [], freeFlow, plan };
}

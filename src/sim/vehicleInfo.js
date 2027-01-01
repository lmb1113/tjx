// 车辆信息模型（纯逻辑）：点击某辆车后「查看」面板要显示的内容
// 与渲染/界面解耦，可在 Node 中直接测试；UIManager 只负责把 model 渲染成 HTML。
import { GRID, VEHICLE_DEF, SERVICE_ROLE, TRANSIT, TRAFFIC_SIM } from './constants.js';

/** 车辆角色中文名（role → 说明） */
export const VEHICLE_ROLE_NAME = {
  commute: '通勤（住宅 ↔ 岗位）',
  goods: '货运（工业 ↔ 商业/住宅）',
  inbound: '外部来车（城市连接口 → 城内）',
  npc: '随机出行',
  bus: '公交',
  taxi: '出租',
  metro: '地铁列车',
  rail: '火车',
  air: '航班',
  sea: '船舶 / 货轮',
  garbage: '垃圾清运',
  ambulance: '救护',
  fire: '消防',
  police: '巡逻',
};

/** 车型大类中文名（VEHICLE_DEF[kind].class） */
const CLASS_NAME = {
  passenger: '小客车', utility: '工具车', bus: '客车', freight: '货车',
  rail: '轨道', sea: '水运', air: '航空', service: '服务车',
};

/** 体型较大的车型（点选时命中半径放大，便于点中） */
const BIG_KIND = {
  bus: 1, truck: 1, dumpTruck: 1, train: 1, subway: 1, plane: 1, ship: 1, cargoShip: 1,
  firetruck: 1, garbageTruck: 1, ambulance: 1,
};

/** 是否大车（点选半径放大用） */
export function isLargeVehicle(v) { return !!(v && (BIG_KIND[v.kind] || v.service || v.track)); }

/** 车型中文名 */
export function vehicleKindName(v) {
  const d = v && VEHICLE_DEF[v.kind];
  return d ? d.name : (v ? v.kind : '车辆');
}

/** 角色中文名 */
export function vehicleRoleName(v) {
  if (!v) return '';
  return VEHICLE_ROLE_NAME[v.role] || v.role || '车辆';
}

/** 车辆当前状态（行驶 / 缓行 / 停车等待 / 停靠作业 / 飞行 / 航行） */
export function vehicleStatus(v) {
  if (!v) return '';
  if (v._dead) return '已离开';
  if (v.air) return '飞行中';
  if (v.sea) return '航行中';
  if (v.state === 'work') return `停靠作业（剩余 ${Math.max(0, v._workT || 0).toFixed(1)} 秒）`;
  if (!(v.v > 0.05)) return '停车等待（信号灯 / 拥堵 / 让行）';
  if (v.vmax > 0 && v.v < v.vmax * 0.35) return '缓行';
  return '行驶';
}

/** 当前车速（km/h）：车辆速度 v 的单位是 格/秒；speedK 为 km/h → 格/秒 的换算系数 */
export function vehicleSpeedKmh(v) {
  const k = TRAFFIC_SIM.speedK || 0.045;
  return Math.max(0, (v && v.v) || 0) / k;
}

/** 固定线路（站点线路 / 公交线路）的中文说明；没有则返回 '' */
export function vehicleRouteText(v, city) {
  if (!v || !city) return '';
  if (v.routeId) {
    const r = (city.routes || []).find((q) => q.id === v.routeId);
    const nm = { metro: '地铁线', rail: '铁路线', bus: '公交环线' }[v.routeType || (r && r.type)] || '站点线路';
    if (r) return `#${r.id} ${nm}（${(r.stops || []).length} 站 · ${r.len} 格${r.loop ? ' · 环线' : ''}）`;
    return `#${v.routeId} ${nm}`;
  }
  if (v.lineId) {
    const l = (city.lines || []).find((q) => q.id === v.lineId);
    const nm = v.lineType === 'taxi' ? '出租车线' : '公交线';
    if (l) return `#${l.id} ${nm}（${l.len} 格）`;
    return `#${v.lineId} ${nm}`;
  }
  return '';
}

/** 行程 / 目的地说明 */
export function vehicleTripText(v, city) {
  if (!v) return '';
  if (v.routeId || v.lineId) return v.loop ? '沿线路循环运行（首尾闭环）' : '在线路上往返运行';
  if (v.service) {
    const total = v.works ? v.works.length : 0;
    const cur = Math.min((v._wi | 0) + 1, total || 1);
    return `第 ${cur} / ${total || 1} 个停靠点（基地 → 服务点 → 回站）`;
  }
  if (v.air) return '机场 → 机场 航线循环';
  if (v.sea) return '河道航线循环';
  if (v._npcGoal !== undefined && v._npcGoal >= 0) {
    const gx = v._npcGoal % GRID, gy = (v._npcGoal / GRID) | 0;
    return `前往 (${gx}, ${gy})`;
  }
  const o = v._odRef;
  if (o) {
    const sx = o.s % GRID, sy = (o.s / GRID) | 0;
    let to;
    if (o.d < 0) to = '城外（城市连接口）';
    else if (o.k === -2) to = `城内岗位 (${o.d % GRID}, ${(o.d / GRID) | 0})`;
    else to = `(${o.d % GRID}, ${(o.d / GRID) | 0})`;
    return `(${sx}, ${sy}) → ${to}${v._dir < 0 ? '（返程）' : ''}`;
  }
  if (v.path && v.path.cells && v.path.cells.length) {
    const end = v.path.cells[v.path.cells.length - 1];
    return `目的地 (${end % GRID}, ${(end / GRID) | 0})`;
  }
  return '';
}

/**
 * 生成车辆查看面板所需的数据模型：
 *   { badge, color, title, coords, rows:[[k,v]...], desc }
 */
export function vehicleInfoModel(v, city) {
  const kd = (v && VEHICLE_DEF[v.kind]) || VEHICLE_DEF.car;
  const kindName = vehicleKindName(v);
  const cls = CLASS_NAME[kd.class] || '车辆';
  const color = '#' + (kd.color || 0x8892a0).toString(16).padStart(6, '0');
  const cell = v && v._cell >= 0 ? v._cell : -1;
  const coords = cell >= 0 ? `(${cell % GRID}, ${(cell / GRID) | 0})` : '—';
  const rows = [];
  rows.push(['车型', `${kindName}（${cls}）`]);
  rows.push(['角色', vehicleRoleName(v)]);
  rows.push(['状态', vehicleStatus(v)]);
  const kmh = vehicleSpeedKmh(v);
  rows.push(['速度', `${Math.round(kmh)} km/h（${((v && v.v) || 0).toFixed(2)} 格/秒）`]);
  if (v && v.track) rows.push(['路权', '轨道专用（不参与公路拥堵）']);
  else if (v && v.air) rows.push(['路权', '空中航线']);
  else if (v && v.sea) rows.push(['路权', '河道航线']);
  else rows.push(['路权', '公路（靠右行驶）']);
  if (v && v.path && v.path.len > 0) {
    const prog = Math.max(0, Math.min(1, (v.s || 0) / v.path.len));
    const nCells = v.path.cells ? v.path.cells.length : 0;
    rows.push(['行程进度', `${Math.round(prog * 100)}% · 本段路线 ${nCells} 格`]);
  }
  const rt = vehicleRouteText(v, city);
  if (rt) rows.push(['所属线路', rt]);
  const trip = vehicleTripText(v, city);
  if (trip) rows.push(['行程', trip]);
  let desc = '车辆沿路网实时行驶（位置/速度/状态随时间刷新）：点击其他车辆可切换查看，点击地面查看格信息，右键或 Esc 关闭。';
  const sr = v && v.service ? SERVICE_ROLE[v.role] : null;
  if (sr && sr.desc) desc += ` ${sr.name}：${sr.desc}。`;
  return { badge: '车辆', color, title: `${kindName} #${v ? v.id : '?'}`, coords, rows, desc };
}

/**
 * 在屏幕上按「离点击点最近」挑选车辆（纯函数，便于测试）：
 *   list = 车辆列表；projectFn(v) → { x, y, z } 屏幕像素坐标（不可见/相机后方返回 null）
 *   命中半径 baseRadius 像素（大车 ×1.5），取最近的一辆；没有命中返回 null。
 */
export function pickVehicleByScreen(list, projectFn, px, py, baseRadius = 13) {
  if (!list || !list.length) return null;
  let best = null, bestD = 1e9;
  for (let k = 0; k < list.length; k++) {
    const v = list[k];
    if (!v || v._vis === false || v._dead) continue;
    const p = projectFn(v);
    if (!p) continue;
    const r = baseRadius * (isLargeVehicle(v) ? 1.5 : 1);
    const d = Math.hypot(p.x - px, p.y - py);
    if (d <= r && d < bestD) { bestD = d; best = v; }
  }
  return best;
}

/** 线路类型中文（供界面复用） */
export function lineTypeName(type) { return ({ bus: '公交线', taxi: '出租车线' }[type]) || '线路'; }

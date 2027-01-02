// 城市模拟核心：路网图 / 交通分配 / 分区 / 人口 / 需求 / 服务覆盖 / 生长 / 预算
// 纯逻辑模块：不依赖 DOM 与渲染，可直接在 Node 中跑测试与基准。
import {
  GRID, N, Z_NONE, Z_R, Z_C, Z_I, ROAD_DEF, LOT_UNITS, PER_LOT, FAC_DEF, facStat, facLvOf, FAC_LV_MUL, FAC_MAX_LV, COV_UNIT, COV_KEYS,
  TAX_BASE, DEFAULT_TAX, MILESTONES, START_MONEY, TRAFFIC, TRANSIT,
  MAX_LV, LOT_SHAPES, LV_DENSITY, ELEV, roadElevCost, roadUpkeep, SIGNAL, roadRank, isTrackRoad, trackKindOf, GRADE,
  ZSUB, ZGRID, ZN, ZONE_DEPTH, ZONE_COST,
  PARCEL, PARCEL_GRID, PARCEL_COUNT, PARCEL_ZONE, HOME_PARCELS, HOME, LAND,
  LOAN_PLANS, LOAN_BY_KEY, loanCapacity, loanMonthly, BUDGET_KEYS, BUDGET_NAME, BUDGET_MIN, BUDGET_MAX, BUDGET_DEFAULT, budgetEffect, normalizeBudget,
} from './constants.js';
import { MinHeap } from './heap.js';
import { generateHeight, fillTerrainTypes, heightAt, terrainTypeOf } from './terrain.js';
import { buildRoadGrade, ungradeRoads, roadDeckAt, isTunnel } from './roadgrade.js';
import { buildLaneGraph } from './traffic.js';
import { DAY, normHour } from './daytime.js';
import { POLICY_LIST, POLICY_BY_KEY, defaultPolicies, normalizePolicies, policyEffects, canTogglePolicy } from './policy.js';
import { FIRE, normalizeFire, fireRisk, fireFightProgress, fireSpreads } from './disaster.js';
import { TOURISM, tourismModel, tourismHappy } from './tourism.js';
import { isDual, dirAxis, overAxisOf, overNode, cellOfNode, isOverNode, trafficMaskOf, layerOnAxis, layerLinkOk, axisType, planRoadCell, routeAxes, rampConflict } from './overpass.js';
import { facilityConnected, facilityAccessCell } from './facaccess.js';
import { utilityNetworks, roadCarriesNetwork, zoneAccessRoad } from './utilities.js';
import { getTrafficWasm } from './trafficwasm.js';

const TAU = TRAFFIC.tau;
const BPR_K = TRAFFIC.bprK;
const MAX_UTIL = TRAFFIC.maxUtil;
const MAX_MIN = TRAFFIC.maxMinutes;

// ---------------------------------------------------------------------------
// 分区细格（zone cell）坐标系：每个模拟格 2×2 → 96×96 分区格
//   map cell (x,y) 覆盖 zone cell [2x..2x+1] × [2y..2y+1]
//   模拟格内 4 个象限：q=0 左上(北西) 1 右上(北东) 2 左下(南西) 3 右下(南东)
// ---------------------------------------------------------------------------
/** 模拟格 → 4 个分区格索引（按 q 顺序） */
export function mapToZoneCells(mi, out) {
  const x = mi % GRID, y = (mi / GRID) | 0;
  const o = out || [0, 0, 0, 0];
  const zx = x * ZSUB, zy = y * ZSUB;
  o[0] = zy * ZGRID + zx;
  o[1] = zy * ZGRID + zx + 1;
  o[2] = (zy + 1) * ZGRID + zx;
  o[3] = (zy + 1) * ZGRID + zx + 1;
  return o;
}
/** 分区格 → 所属模拟格索引 */
export function zoneCellToMap(zi) {
  const zx = zi % ZGRID, zy = (zi / ZGRID) | 0;
  return ((zy / ZSUB) | 0) * GRID + ((zx / ZSUB) | 0);
}
/** 模拟格 (x,y) → 所属地块（大格子）索引 */
export function parcelOfMap(x, y) {
  return ((y / PARCEL) | 0) * PARCEL_GRID + ((x / PARCEL) | 0);
}
/** 地块索引 → 左上角模拟格坐标与边长 */
export function parcelRect(pi) {
  return { x0: (pi % PARCEL_GRID) * PARCEL, y0: ((pi / PARCEL_GRID) | 0) * PARCEL, size: PARCEL };
}
/** 第 ring 圈（以初始 3×3 中心块为原点，Chebyshev 距离）的单块地块价格 */
export function parcelPriceForRing(ring) {
  return Math.round(LAND.priceBase + LAND.priceStep * Math.max(0, ring - 1));
}
/** 模拟格内第 q 个象限的模拟格内偏移（dx,dy ∈ 0..1） */
export function mapQuadOffset(q) { return [(q & 1) ? 1 : 0, (q & 2) ? 1 : 0]; }
/** 由模拟格 + 象限得到分区格索引 */
export function mapQuadToZone(mi, q) {
  const x = mi % GRID, y = (mi / GRID) | 0;
  return (y * ZSUB + ((q & 2) ? 1 : 0)) * ZGRID + (x * ZSUB + ((q & 1) ? 1 : 0));
}

/** 模拟层 70% 随机：保证在同一批调用序列下确定性（不改变 RNG 调用顺序语义） */
function rnd(rng, a, b) { return a + rng() * (b - a); }
function rndInt(rng, a, b) { return a + Math.floor(rng() * (b - a + 1)); }

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 可存档的确定性随机数发生器：函数本体 + 可序列化的状态属性 .s */
export function makeRng(seed = 1) {
  const f = () => {
    f.s = (f.s + 0x6d2b79f5) | 0;
    let t = f.s;
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  f.s = seed >>> 0;
  return f;
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

const perfNow = () => ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now());

export class City {
  constructor(seed = 20261231) {
    this.seed = seed;
    this.reset(seed);
  }

  reset(seed = this.seed) {
    this.seed = seed;
    this.rng = makeRng(seed);
    this.freeMode = false;

    // ---- 世界 / 地块（大格子）拥有状态 ----
    //   世界 256×256 模拟格；world 数组按世界全尺寸分配（未购买地块保持空地/不可用），
    //   逻辑上只有「已拥有地块」参与模拟（owned[]）。初始拥有中心 3×3 块（48×48 模拟格）。
    this.owned = new Uint8Array(PARCEL_COUNT); // 0 未购买 1 已拥有
    this.parcelsOwned = 0;
    // 初始拥有：以 (0,0) 为原点的左上 3×3 块（保持旧地图范围 = 48×48，与既有预设/测试一致）
    for (let py = 0; py < HOME_PARCELS; py++) for (let px = 0; px < HOME_PARCELS; px++) {
      this.owned[py * PARCEL_GRID + px] = 1;
      this.parcelsOwned++;
    }
    // 已拥有模拟格范围（含端点）与分区格范围：随购买动态更新
    this.ownedRects = [];
    this._refreshOwnedExtents();

    // ---- 地图层（世界全尺寸）----
    this.terrain = new Uint8Array(N); // 0 平原 1 丘陵 2 水域（由高程场派生）
    this.hgt = new Float32Array(N);   // 连续高程（世界单位，0 = 水面；水域为负值）
    this.zone = new Uint8Array(ZN);   // 分区细格：512×512（每模拟格 2×2），0 未规划 / Z_R / Z_C / Z_I
    this.road = new Uint8Array(N);
    this.roadMask = new Uint8Array(N); // 4 方向路臂：1=N 2=E 4=S 8=W（按 x 单调连接）
    this.roadRender = new Uint8Array(N); // 0 无路 1 水平 2 垂直 3 + 4 卄
    this.roadDisp = new Uint8Array(N); // 渲染用等级（路口取相连道路最高等级）
    this.roadStroke = new Uint8Array(N); // 1 = 该格路面由「曲线/直线笔画」渲染（不再用整格路带）
    this.roadStrokes = []; // [{ t: 等级, p: [[fx,fy],...] 格坐标采样点, cells: [[x,y],...] }]
    // ---- 道路纵断面 / 隧道（由 roadgrade.js 计算）----
    //   roadDeck[i]：该格路面顶的绝对高度（世界单位，已含削/填方；-999 = 非道路）
    //   roadTunnel[i]：1 = 该格是隧道（山体不动，路面埋在山体下）
    //   roadCutFill[i]：该格相对自然地形的削填量（>0 削方，<0 填方；用于渲染与展示）
    //   roadGradeSig：纵断面签名（变化时触发重建/刷新）
    this.roadDeck = new Float32Array(N).fill(-999);
    this.roadTunnel = new Uint8Array(N);
    this.roadCutFill = new Float32Array(N);
    this.roadGradeSig = 0;
    this._gradeDirty = true; // 每次路网/地形变化后需要重算纵断面
    // 纵断面计算的内部工作区（每次 reset 重新分配，不参与存档）
    this._gradeNat = null; this._gradeDelta = null; this._gradeIdx = null;
    this._gradeY = null; this._gradeAdj = null; this._gradePadX = null; this._gradePadD = null;
    this.roadLink = new Uint8Array(N); // 0 自动 1 优先横 2 优先竖（棋盘歧义时用）
    this.roadElev = new Uint8Array(N); // 道路高度级别：0 地面；1..ELEV.levels 逐级抬高（每级 +ELEV.height 世界单位，可跨水）
    // 道路方向：0 = 双向（默认）；1=N 2=E 4=S 8=W = 单行道，只允许该方向行驶（与 roadMask 位一致）
    this.roadDir = new Uint8Array(N);
    // 道路车道数覆盖：0 = 按道路类型默认（ROAD_DEF.lanes）；1..8 = 手动设置的车道数
    this.roadLanes = new Uint8Array(N);
    // 红绿灯状态：0 = 非路口/非代表格；1 = 开启（路口默认自动开启）；2 = 玩家手动关闭（保留路口，不参与信号控制）
    //   注：一个路口可能由多个相邻的 ≥3 臂路口格组成（斜路/曲线交叉），只在「路口簇代表格」上记信号状态
    this.signal = new Uint8Array(N);
    // 跨线桥面层（立体交叉）：同一格可同时有「地面道路」与「跨线桥面」，两层互不连通。
    //   over[i] = 桥面道路类型（0 = 无；非 0 即双层交叉格）
    //   overElev[i] = 桥面高度级别 1..ELEV.levels（桥面高程 = hgt[i] + overElev * ELEV.height）
    //   overAxis[i] = 桥面走向：0 = 沿 x（东西），1 = 沿 z（南北）；地面道路沿另一轴穿过
    this.over = new Uint8Array(N);
    this.overElev = new Uint8Array(N);
    this.overAxis = new Uint8Array(N);
    this.overMask = new Uint8Array(N); // 桥面层 4 向路臂（由 _rebuildRoadMasks 计算）
    this.icMask = new Uint8Array(N);   // 1 = 该格属于立交模板（内部路口已按立交关闭红绿灯，渲染不画信号灯杆）
    // 轨道连通掩码（仅同类型轨道格互连；轨道不参与普通道路的 roadMask）
    this.trackMask = new Uint8Array(N);
    // 路口簇：juncRep[cell] = 该路口簇的代表格（非路口格 = -1）；juncMask[cell] = 簇内全部路臂的并集
    this.juncRep = new Int32Array(N).fill(-1);
    this.juncMask = new Uint8Array(N);
    this.juncClusters = [];
    this.facType = new Uint8Array(N); // 设施占用（FAC_DEF.id）
    this.facIdx = new Int16Array(N).fill(-1);

    // ---- 建筑（以“地块锚点”为单位，索引 = 分区格；等级 1..MAX_LV）----
    //   lotSpan/lotDepth 存地块矩形 w×h（分区格）；lotX0/lotY0 为矩形左上角
    this.bldLvl = new Uint8Array(ZN); // 锚点（分区格）上的等级 1..5
    this.bldAge = new Float32Array(ZN);
    this.bldPenalty = new Float32Array(ZN);
    this.bldStyle = new Uint8Array(ZN);
    this.lotRoot = new Int32Array(ZN).fill(-1); // 每个分区格归属的锚点（分区格索引，-1 空地）
    this.lotUnit = new Uint8Array(ZN);
    this.lotSpan = new Uint8Array(ZN);
    this.lotDepth = new Uint8Array(ZN);
    this.lotSide = new Uint8Array(ZN);
    this.lotX0 = new Uint16Array(ZN);
    this.lotY0 = new Uint16Array(ZN);
    this._bldN = 0;

    // ---- 场数据（世界全尺寸）----
    this.congestion = new Float32Array(N);
    this.trafficMod = new Float32Array(N);
    this.commuteFlow = new Float32Array(N);
    this.travelTime = new Float32Array(N);
    this.access = new Float32Array(N);
    this.landValue = new Float32Array(N);
    this.pollution = new Float32Array(N);
    this.pollutionIn = new Float32Array(N);
    this.noise = new Float32Array(N);
    this.noiseFac = new Float32Array(N);
    this.living = new Float32Array(N);
    this.service = new Float32Array(N);
    this.cov = {};
    for (const k of COV_KEYS) this.cov[k] = new Float32Array(N);
    this.trafficFactor = new Float32Array(N);

    // ---- 居民 / 岗位（逐建筑，索引 = 建筑锚点分区格）----
    this.workers = new Float32Array(ZN);
    this.dwellers = new Float32Array(ZN);
    this.commuters = new Float32Array(ZN);
    this.transit = new Float32Array(ZN);
    this.jobsR = new Float32Array(ZN);
    this.jobsC = new Float32Array(ZN);
    this.jobsI = new Float32Array(ZN);
    this.jobCapC = new Float32Array(ZN);
    this.jobCapI = new Float32Array(ZN);
    this.jobCapR = new Float32Array(ZN);
    this.reachCap = new Float32Array(ZN);
    this.extQuota = new Float32Array(ZN);

    this.facilities = [];
    this.facCount = new Uint8Array(FAC_DEF.length);

    // ---- 公共交通 ----
    this.lines = [];
    this.routes = [];              // 站点线路：{ id, type:'metro'|'rail'|'bus', stops:[[x,y],...], cells:[[x,y],...], len }
    this.tracks = [];              // 旧版独立轨道列表（仅存档兼容迁移用；现在轨道是路网的一部分）
    this.trackType = new Uint8Array(N); // 旧版轨道占格（仅存档兼容迁移用）
    this.lineKind = new Uint8Array(N);
    this.transitInfo = {
      busRiders: 0, taxiRiders: 0, metroRiders: 0, railRiders: 0, airTrips: 0, shipTrips: 0,
      freightHaul: 0, transitShare: 0,
    };
    this._od = [];
    // 活跃建筑列表（bldLvl>0 的锚点）与脏标记：避免大城每次 tick 全扫 262144 个分区格
    this._activeBld = null;      // Int32Array（活跃锚点索引）
    this._activeBldN = 0;
    this._activeDirty = true;
    this._wasmInfo = { used: false, ms: 0, dijkstras: 0, groups: 0, reason: '' };

    // ---- 预算 / 时间 ----
    this.money = START_MONEY;
    this.tax = { ...DEFAULT_TAX };
    // 城市政策（全城级开关）：默认全关；开启/关闭见 togglePolicy
    this.policies = defaultPolicies();
    this._polFx = policyEffects(null);
    // 贷款 / 债券：已借款项列表 [{ key, amount, rate, months, left, monthly, paid }]
    this.loans = [];
    // 部门预算：各服务部门的拨款倍率（0.5~1.5），影响产能与维护费
    this.budget = normalizeBudget(null);
    // 火灾（灾害事件）：进行中的火点 [{ anchor, age, grow, ext, lastSpread }]
    this.fires = [];
    // 火灾专用随机数发生器：与主 rng 分开，避免灾害判定扰动既有模拟的随机序列（存档确定性/既有测试）
    this._fireRng = makeRng((seed ^ 0x5bd1e995) >>> 0);
    this.day = 0;
    this.clock = DAY.startHour; // 一天内的时刻（0..24 小时）；车流按此分时段生成与退役
    this.milestone = 0;
    this.finance = { taxR: 0, taxC: 0, taxI: 0, upRoad: 0, upFac: 0, upPol: 0, toll: 0, loan: 0, tourism: 0, rev: 0, net: 0 };
    this.demand = { R: 30, C: 20, I: 20 };
    this.desiredC = 6;
    this.desiredI = 4;
    this.happiness = 60;
    this.happinessParts = { service: 0.5, traffic: 0.5, rent: 0.5, env: 0.5, jobs: 0.5, leisure: 0.5 };
    this.eduBoost = 0;
    this.parkBoost = 0;

    this.tot = {
      pop: 0, dwellers: 0, workers: 0, jobsR: 0, jobsC: 0, jobsI: 0, jobs: 0, desiredJobs: 0,
      commuters: 0, transit: 0, ext: 0, employed: 0, unemployed: 0, unempRate: 0, laborForce: 0,
      vacancy: 0, rCapacity: 0, cCapacity: 0, iCapacity: 0, jobCap: 0, extShare: 0,
      goodsRatio: 1, jobSignal: 0, capR: 0, capC: 0, capI: 0, extJobs: 0, borderAccess: 0, cNeed: 0, iNeed: 0,
    };
    this.network = { cells: 0, edges: 0, comps: 0, compList: [], length: 0 };
    // 外部连接口（城市出入口）：只有"有道路直通已购范围边界"的边界道路格才算连接；
    // 初始没有任何连接 → 人和车进不来（人口不迁入、无通勤车、无外来通勤岗位）。
    //   由 _rebuildGraph 动态计算：connections[] = [{ cell, side:'N'|'S'|'E'|'W', isNew?:false }]
    this.connections = [];
    this._connMask = new Uint8Array(N);
    this._connList = [];
    this._extFlow = 0;
    this._connInited = false;
    this._lastConnCount = 0;
    this.util = {};
    for (const k of ['power', 'water', 'trash', 'school', 'health', 'police', 'fire']) {
      this.util[k] = { sup: 0, dem: 0, eff: 1 };
    }
    this.peak = { maxVT: 0, jamCells: 0, avgTime: 0 };
    this.month = this._newMonth();
    this.history = [];
    this.events = [];
    this.dirty = { graph: true, coverage: true };
    this._inflow = { R: 0 };
    this._outflow = { R: 0 };

    // 交通分配工作区（节点数 2N：0..N-1 = 地面/高架节点，N..2N-1 = 跨线桥面节点）
    const NN = N * 2;
    this._dist = new Float32Array(NN);
    this._predEdge = new Int32Array(NN);
    this._predNode = new Int32Array(NN);
    this._stamp = new Int32Array(NN);
    this._stampId = 1;
    this._curStamp = 0;
    this._heap = new MinHeap(4096);
    this._edgeFlow = new Float32Array(0);
    this._borderFlow = new Float32Array(N);
    this._distBorder = new Float32Array(NN).fill(Infinity);
    this._nextEdge = new Int32Array(NN).fill(-1);
    this._comp = new Int32Array(NN).fill(-1);
    this._scanned = new Uint8Array(N);
    this._queue = new Int32Array(N);
    this._hasFlow = false;
    this._lane = null;          // 车道有向图（traffic.js 在 _rebuildGraph 末尾重建）
    this._roadMetaSigVal = '';  // 路网/设施签名（车辆候选池缓存用）
    this._vehRoadPool = null;
    this._last = { trips: 0, tripTime: 0, extTrips: 0, goodsTrips: 0, maxEdgeC: 0, avgTime: 0 };
    this.edge = { eA: new Int32Array(0), eB: new Int32Array(0), eTime: new Float32Array(0), eCap: new Float32Array(0), eType: new Uint8Array(0), eCount: 0, off: new Int32Array(N + 1), adjE: new Int32Array(0), adjN: new Int32Array(0), deg: new Uint8Array(N) };
  }

  /**
   * 刷新已拥有范围（模拟格与分区格）：ownedRects 为若干矩形，
   * 并预计算「已拥有模拟格索引列表」与「已拥有分区格索引列表」——所有按全图遍历的模拟循环
   * 改为只遍历这两个列表（初始 2304 / 9216，最大 65536 / 262144），保证扩容后模拟开销只随已购面积增长。
   */
  _refreshOwnedExtents() {
    const rects = [];
    const mapList = [];
    const zoneList = [];
    for (let pi = 0; pi < PARCEL_COUNT; pi++) {
      if (!this.owned[pi]) continue;
      const x0 = (pi % PARCEL_GRID) * PARCEL, y0 = ((pi / PARCEL_GRID) | 0) * PARCEL;
      rects.push({ x0, y0, x1: x0 + PARCEL - 1, y1: y0 + PARCEL - 1 });
      for (let y = y0; y < y0 + PARCEL; y++) {
        const row = y * GRID;
        for (let x = x0; x < x0 + PARCEL; x++) mapList.push(row + x);
      }
      const zx0 = x0 * ZSUB, zy0 = y0 * ZSUB, zx1 = zx0 + PARCEL * ZSUB, zy1 = zy0 + PARCEL * ZSUB;
      for (let zy = zy0; zy < zy1; zy++) {
        const row = zy * ZGRID;
        for (let zx = zx0; zx < zx1; zx++) zoneList.push(row + zx);
      }
    }
    mapList.sort((a, b) => a - b);
    zoneList.sort((a, b) => a - b);
    this.ownedRects = rects;
    this.ownedMapList = mapList;
    this.ownedZoneList = zoneList;
  }

  /** 模拟格 (x,y) 是否在已购买范围内 */
  ownedCell(x, y) {
    if (x < 0 || y < 0 || x >= GRID || y >= GRID) return false;
    return !!this.owned[parcelOfMap(x, y)];
  }
  /** 分区格 (zx,zy) 是否在已购买范围内 */
  ownedZoneCell(zx, zy) {
    if (zx < 0 || zy < 0 || zx >= ZGRID || zy >= ZGRID) return false;
    return !!this.owned[parcelOfMap((zx / ZSUB) | 0, (zy / ZSUB) | 0)];
  }
  /** 模拟格是否属于已拥有的、已连通的可模拟区域（未购买地块不可建造） */
  _mapOwned(mi) { return !!this.owned[parcelOfMap(mi % GRID, (mi / GRID) | 0)]; }

  _newMonth() {
    return {
      taxR: 0, taxC: 0, taxI: 0, upkeepRoad: 0, upkeepFac: 0, upPol: 0, toll: 0, inflow: 0, outflow: 0,
      trips: 0, tripTime: 0, extTrips: 0, unempSum: 0, happySum: 0, days: 0, maxVT: 0, jamDays: 0,
      goods: 0,
    };
  }

  inb(x, y) { return x >= 0 && y >= 0 && x < GRID && y < GRID; }

  // ---- 分区格 ↔ 模拟格 桥接（模拟层逐格读取用；把 96×96 的分区/建筑数据映射到 48×48 场）----
  /** 建筑锚点（分区格）所属模拟格索引 */
  anchorMap(anchor) { return zoneCellToMap(anchor); }
  /** 锚点所在模拟格的临街可建道路等级（0 = 不临路 / 只临高速 / 高架） */
  _anchorRoadLevel(anchor) {
    const adj = this._adjRoadCellOf(anchor);
    return adj >= 0 ? this._adjRoadBonusCell(anchor) : 0;
  }
  /** 锚点是否有“有效临街”（贴路整段为可建道路，沿街宽 a ≤ 道路 maxFrontage） */
  _anchorOnStreet(anchor) {
    if (this.bldLvl[anchor] === 0) return false;
    const w = this.lotSpan[anchor] || 0, h = this.lotDepth[anchor] || 0;
    const side = String.fromCharCode(this.lotSide[anchor] || 78);
    const x0 = this.lotX0[anchor], y0 = this.lotY0[anchor];
    if (!w || !h) return false;
    const a = (side === 'N' || side === 'S') ? w : h;
    if (x0 < 0 || y0 < 0 || x0 + w > ZGRID || y0 + h > ZGRID) return false;
    if (side === 'N') {
      if (y0 - 1 < 0) return false;
      const row = ((y0 - 1) / ZSUB) | 0;
      for (let xx = x0; xx < x0 + w; xx++) {
        const mi = row * GRID + ((xx / ZSUB) | 0);
        if (!this._isBuildRoad(mi)) return false;
        if (a > ROAD_DEF[this.road[mi]].maxFrontage) return false;
      }
    } else if (side === 'S') {
      if (y0 + h >= ZGRID) return false;
      const row = ((y0 + h) / ZSUB) | 0;
      for (let xx = x0; xx < x0 + w; xx++) {
        const mi = row * GRID + ((xx / ZSUB) | 0);
        if (!this._isBuildRoad(mi)) return false;
        if (a > ROAD_DEF[this.road[mi]].maxFrontage) return false;
      }
    } else if (side === 'W') {
      if (x0 - 1 < 0) return false;
      const col = ((x0 - 1) / ZSUB) | 0;
      for (let yy = y0; yy < y0 + h; yy++) {
        const mi = ((yy / ZSUB) | 0) * GRID + col;
        if (!this._isBuildRoad(mi)) return false;
        if (a > ROAD_DEF[this.road[mi]].maxFrontage) return false;
      }
    } else {
      if (x0 + w >= ZGRID) return false;
      const col = ((x0 + w) / ZSUB) | 0;
      for (let yy = y0; yy < y0 + h; yy++) {
        const mi = ((yy / ZSUB) | 0) * GRID + col;
        if (!this._isBuildRoad(mi)) return false;
        if (a > ROAD_DEF[this.road[mi]].maxFrontage) return false;
      }
    }
    return true;
  }

  /**
   * 模拟格上的“分区/建筑代理索引”：返回该模拟格范围内（2×2 分区格）最具代表性的锚点，
   * 没有建筑则返回 -1。用于模拟层（交通/覆盖/人口/迁移等）按模拟格遍历时仍能拿到建筑数据。
   */
  _anchorInMap(mi) {
    const zc = mapToZoneCells(mi, this._zcTmp || (this._zcTmp = [0, 0, 0, 0]));
    let best = -1, bl = 0;
    for (let q = 0; q < 4; q++) {
      const c = zc[q];
      if (this.bldLvl[c] > bl) { bl = this.bldLvl[c]; best = c; }
    }
    return best;
  }

  /** 模拟格内的分区（多数表决）；没有分区返回 0。用于渲染/视图的 48×48 面场 */
  _zoneOfMap(mi) {
    return this.zoneAtMap(mi);
  }

  /** 模拟格内是否有任何分区格被规划 */
  _mapHasZone(mi) {
    const zc = mapToZoneCells(mi, this._zcTmp || (this._zcTmp = [0, 0, 0, 0]));
    return !!(this.zone[zc[0]] | this.zone[zc[1]] | this.zone[zc[2]] | this.zone[zc[3]]);
  }

  /** 模拟格内是否有建筑（2×2 分区格中任意锚点有等级） */
  _mapHasBld(mi) {
    const zc = mapToZoneCells(mi, this._zcTmp || (this._zcTmp = [0, 0, 0, 0]));
    for (let q = 0; q < 4; q++) if (this.bldLvl[zc[q]] > 0) return true;
    return false;
  }

  /** 模拟格所属的分区格锚点（2×2 中第一个有分区的格；无分区返回 -1） */
  _zoneCellInMap(mi) {
    const zc = mapToZoneCells(mi, this._zcTmp || (this._zcTmp = [0, 0, 0, 0]));
    for (let q = 0; q < 4; q++) if (this.zone[zc[q]] !== 0) return zc[q];
    return -1;
  }

  // ---- 模拟格级道路邻接（按 48×48 模拟格；分区格级见 _adjRoadCellOf / _adjRoadBonusCell）----
  /** 相邻的最高等级道路模拟格（任意道路；没有返回 -1） */
  _adjRoadMap(cell) {
    const x = cell % GRID, y = (cell / GRID) | 0;
    let best = -1, bestR = 0;
    const chk = (j) => { const t = this.road[j]; if (t && !isTrackRoad(t) && roadRank(t) > bestR) { bestR = roadRank(t); best = j; } };
    if (x > 0) chk(cell - 1);
    if (x < GRID - 1) chk(cell + 1);
    if (y > 0) chk(cell - GRID);
    if (y < GRID - 1) chk(cell + GRID);
    return best;
  }
  /** 相邻道路模拟格的最高等级（0 = 不临路） */
  _adjRoadBonusMap(cell) {
    const x = cell % GRID, y = (cell / GRID) | 0;
    let best = 0;
    const chk = (j) => { const t = this.road[j]; if (t && !isTrackRoad(t)) { const r = roadRank(t); if (r > best) best = r; } };
    if (x > 0) chk(cell - 1);
    if (x < GRID - 1) chk(cell + 1);
    if (y > 0) chk(cell - GRID);
    if (y < GRID - 1) chk(cell + GRID);
    return best;
  }
  /** 兼容旧名：分区格级邻路最高道路类型 */
  _adjRoadCell(cell) { return this._adjRoadCellOf(cell); }
  /** 兼容旧名：模拟格级邻路最高道路类型 */
  _adjRoadBonus(cell) { return this._adjRoadBonusMap(cell); }

  // =====================================================================
  // 地形生成
  // =====================================================================
  generateTerrain(seed) {
    this.reset(seed);
    const rng = mulberry32((seed ^ 0x9e3779b9) >>> 0);
    // 连续高程场：丘陵 + 下切河谷 + 初始已购区可建台地（详见 terrain.js）
    this.hgt.set(generateHeight(seed, rng));
    fillTerrainTypes(this.hgt, this.terrain);
    // 初始区中心 16×16 保证可建（地形类型层面再兜一次底；河与丘陵保留在初始区外围，同旧地图）
    for (let y = 16; y < 32; y++) for (let x = 16; x < 32; x++) {
      const i = y * GRID + x;
      if (this.terrain[i] === 2) this.terrain[i] = 0;
      if (this.hgt[i] < 0.05) this.hgt[i] = 0.3;
    }
  }

  /** 某点的地表高度（世界单位，格坐标可带小数） */
  groundHeightAt(x, y) {
    return this.hgt && this.hgt.length ? heightAt(this.hgt, x, y) : 0;
  }

  /** 某格的地表高度 */
  groundHeight(cell) {
    return this.hgt ? this.hgt[cell] || 0 : 0;
  }

  // ---- 道路纵断面 / 隧道查询（由 roadgrade.js 算好）----
  /** 某格路面顶高度（世界单位）：高架=地形+高架高度；地面路=设计路面高程（含削填）；非道路=地形高度 */
  deckAt(cell) { return roadDeckAt(this, cell); }
  /** 某格是否是隧道（山体不动，路面埋在山下） */
  isTunnel(cell) { return isTunnel(this, cell); }
  /** 某格相对自然地形的削填量（>0 削方，<0 填方） */
  cutFillAt(cell) { return this.roadCutFill ? (this.roadCutFill[cell] || 0) : 0; }
  /** 隧道总格数 */
  tunnelCount() {
    let n = 0;
    const L = this.ownedMapList || [];
    for (let k = 0; k < L.length; k++) if (this.roadTunnel[L[k]]) n++;
    return n;
  }

  // =====================================================================
  // 地形编辑（抬高 / 降低 / 整平）
  //   - 作用在已购买地块内的模拟格上；按笔刷半径做平滑衰减的连续高度改动
  //   - 改动后同步 terrain 类型（水位线以下 → 水域；显著抬高 → 丘陵）
  //   - 被地形变化“压到”的建筑/设施/道路会拆除（建筑：地基被淹或坡度被破坏；设施：地面被淹）
  //   - 保持 hgt 的三位小数精度（与 generateHeight 一致），并返回受影响的范围供渲染刷新
  // =====================================================================
  /** 地形高度夹取范围：允许下挖出水面以下（-3.5），最高 22 */
  static TERRAIN_MIN() { return -3.5; }
  static TERRAIN_MAX() { return 22; }
  /** 地面被抬/挖超过这个高度，格子上的道路/设施/建筑会被拆掉 */
  static TERRAIN_SLOPE_TOL() { return 0.28; }

  /**
   * 把 (cx, cy) 周围 radius 格内的地形按「中心强、边缘平滑衰减」的权重施加高度变化。
   *   delta > 0 抬高；delta < 0 下挖（低于 -0.05 变成水域）；mode='flat' 时把范围内压向 target 高度
   * 破坏规则（与天际线一致）：格子的地面被抬/挖动超过 SLOPE_TOL 时，该格上的道路 / 设施 / 建筑拆除；
   *   变成水域的格子：清掉该格分区、建筑、设施、道路（建筑也会因被淹拆除）。
   * 返回 { ok, changed, cleared:{bld,fac,road}, radius }。
   */
  terrainEdit(cx, cy, radius, delta = 0, mode = 'raise', target = 0.4) {
    if (!this.inb(cx, cy)) return { ok: false, reason: '超出地图' };
    const rad = Math.max(0.5, Math.min(12, radius));
    const x0 = Math.max(0, Math.floor(cx - rad - 0.5)), x1 = Math.min(GRID - 1, Math.ceil(cx + rad + 0.5));
    const y0 = Math.max(0, Math.floor(cy - rad - 0.5)), y1 = Math.min(GRID - 1, Math.ceil(cy + rad + 0.5));
    const minH = City.TERRAIN_MIN(), maxH = City.TERRAIN_MAX();
    let changed = 0;
    const cleared = { bld: 0, fac: 0, road: 0 };
    const seenBld = this._terrSeen || (this._terrSeen = new Set());
    seenBld.clear();
    const seenFac = this._terrSeenFac || (this._terrSeenFac = new Set());
    seenFac.clear();
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x - cx, y - cy);
        if (d > rad) continue;
        const i = y * GRID + x;
        if (!this._mapOwned(i)) continue; // 未购买地块不改
        // 平滑衰减权重：中心 1 → 边缘 0
        const t = 1 - d / rad;
        const w = t <= 0 ? 0 : t * t * (3 - 2 * t);
        const before = this.hgt[i];
        let h;
        if (mode === 'flat') h = before + (target - before) * w * 0.86;
        else h = before + delta * w;
        h = Math.max(minH, Math.min(maxH, Math.round(h * 1000) / 1000));
        if (Math.abs(h - before) < 1e-4) continue;
        this.hgt[i] = h;
        changed++;
        const dh = Math.abs(h - before);
        const nt = terrainTypeOf(h);
        const wasWater = this.terrain[i] === 2;
        this.terrain[i] = nt;
        const nowWater = nt === 2;
        // 破坏：变成水域（清分区）或地面被明显改动（拆建筑/设施/道路，保留分区）
        if (nowWater || dh > City.TERRAIN_SLOPE_TOL) {
          this._clearTerrainCell(i, cleared, seenBld, seenFac, nowWater);
        }
      }
    }
    if (seenFac.size > 0) this._pruneRemovedFacilities();
    // 被地形冲掉的道路格：清理因此失去临街条件的分区（连带拆掉其上的建筑）
    if (cleared.roadCells && cleared.roadCells.length) {
      for (const i of cleared.roadCells) { const n = this._pruneZonesNear(i); if (n) cleared.zone = (cleared.zone || 0) + n; }
      cleared.roadCells = undefined;
    }
    if (changed > 0) {
      this.dirty.graph = true;
      this.dirty.coverage = true;
      this._hasFlow = false;
      // 地形改动后道路纵断面要重算（削填基于新的自然地形；被埋/被削的道路若已拆则自动退出）
      this._gradeDirty = true;
      buildRoadGrade(this);
      this._gradeDirty = false;
    }
    return { ok: true, changed, cleared, radius: rad };
  }

  /** 清掉某格上会被地形变化破坏的东西（建筑锚点 / 设施 / 道路；clearZone 时连分区一起清） */
  _clearTerrainCell(i, cleared, seenBld, seenFac, clearZone = false) {
    const mx = i % GRID, my = (i / GRID) | 0;
    // 建筑（地块锚点按分区格，落在该模拟格的 2×2 分区格里）
    for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) {
      const zi = (my * 2 + qy) * ZGRID + (mx * 2 + qx);
      const root = this.lotRoot[zi] >= 0 ? this.lotRoot[zi] : (this.bldLvl[zi] > 0 ? zi : -1);
      if (root >= 0 && this.bldLvl[root] > 0 && !seenBld.has(root)) {
        seenBld.add(root);
        this._destroyBuilding(root);
        cleared.bld++;
      }
      if (clearZone) { this.zone[zi] = 0; this._activeDirty = true; }
    }
    // 设施
    const fi = this.facIdx[i];
    if (fi >= 0 && this.facilities[fi] && !seenFac.has(fi)) {
      seenFac.add(fi);
      const f = this.facilities[fi];
      const def = FAC_DEF[f.type];
      const sz = def ? def.size : 1;
      for (let dy = 0; dy < sz; dy++) for (let dx = 0; dx < sz; dx++) {
        const j = (f.y + dy) * GRID + (f.x + dx);
        if (this.facType[j] === f.type) { this.facType[j] = 0; this.facIdx[j] = -1; }
      }
      f.removed = true;
      cleared.fac++;
    }
    // 道路（含高架 / 红绿灯）
    if (this.road[i]) {
      if (this.roadStroke[i]) this._dropStrokesAt(i); // 同时把该格从曲线笔画里摘掉，避免笔画把被冲掉的路画回来
      this.road[i] = 0; this.roadElev[i] = 0; this.signal[i] = 0;
      this.over[i] = 0; this.overElev[i] = 0; this.overAxis[i] = 0;
      this.roadStroke[i] = 0;
      cleared.road++;
      // 记录被冲掉的道路格，稍后在 terrainEdit 收尾统一清理失去临街条件的分区
      if (!cleared.roadCells) cleared.roadCells = [];
      cleared.roadCells.push(i);
    }
  }
  /** 清掉被地形淹没的设施列表（terrainEdit 之后由调用方/自己收尾） */
  _pruneRemovedFacilities() {
    let k = 0;
    for (let i = 0; i < this.facilities.length; i++) {
      if (this.facilities[i] && this.facilities[i].removed) continue;
      if (k !== i) this.facilities[k] = this.facilities[i];
      k++;
    }
    this.facilities.length = k;
    for (let i = 0; i < this.facilities.length; i++) this.facilities[i].idx = i;
  }

  // =====================================================================
  // 建造类操作
  // =====================================================================
  buildFacility(type, x, y) {
    const def = FAC_DEF[type];
    if (!def) return { ok: false, reason: '未知设施' };
    const s = def.size;
    if (!this.inb(x, y) || x + s > GRID || y + s > GRID) return { ok: false, reason: '超出地图' };
    // 设施可以压在「分区 / 已建成的房子」上：建造时自动把该范围内的分区清掉、建筑拆掉
    // （像天际线里在住宅区中间塞一座消防站：先占地、推楼，再落设施）
    let cleared = 0; // 被清掉的分区格数
    for (let dy = 0; dy < s; dy++) {
      for (let dx = 0; dx < s; dx++) {
        const i = (y + dy) * GRID + (x + dx);
        if (!this._mapOwned(i)) return { ok: false, reason: '该地块尚未购买（需先购买地块）' };
        if (this.terrain[i] === 2) return { ok: false, reason: '水域不可建造' };
        if (this.road[i] !== 0) return { ok: false, reason: '设施不能压在道路上' };
        if (this.facType[i] !== 0) return { ok: false, reason: '已有设施' };
      }
    }
    if (def.needWater) {
      let nearWater = false;
      for (let dy = -1; dy <= s && !nearWater; dy++) for (let dx = -1; dx <= s && !nearWater; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
        if (this.terrain[ny * GRID + nx] === 2) nearWater = true;
      }
      if (!nearWater) return { ok: false, reason: '必须紧邻水域（河岸 1 格内）' };
    }
    if (this.money < def.cost && !this.freeMode) return { ok: false, reason: '资金不足' };
    const idx = this.facilities.length;
    for (let dy = 0; dy < s; dy++) {
      for (let dx = 0; dx < s; dx++) {
        const i = (y + dy) * GRID + (x + dx);
        this.facType[i] = type;
        this.facIdx[i] = idx;
      }
    }
    this.facilities.push({ type, x, y, idx, s, lv: 1 });
    this.facCount[type]++;
    this.money -= def.cost;
    this.dirty.coverage = true;
    // 设施压到的分区 / 建筑清掉（按分区细格：同一栋楼只计一次；分区归零）
    const counted = this._facDemo || (this._facDemo = new Set());
    counted.clear();
    let demolished = 0;
    const zx0 = x * ZSUB, zy0 = y * ZSUB, zx1 = (x + s) * ZSUB, zy1 = (y + s) * ZSUB;
    for (let zy = zy0; zy < zy1; zy++) for (let zx = zx0; zx < zx1; zx++) {
      const zi = zy * ZGRID + zx;
      const root = this.lotRoot[zi] >= 0 ? this.lotRoot[zi] : (this.bldLvl[zi] > 0 ? zi : -1);
      if (root >= 0 && this.bldLvl[root] > 0 && !counted.has(root)) { counted.add(root); demolished++; }
      if (this.zone[zi] !== 0) cleared++;
      this.zone[zi] = 0;
      this._activeDirty = true;
      this._removeLotAt(zi);
    }
    if (demolished > 0) this.dirty.coverage = true;
    if (def.cov === 'rail' || def.cov === 'metro' || def.cov === 'air' || def.cov === 'sea') this.dirty.transit = true;
    // 接路判定：设施占地外圈紧邻可通行地面道路才生效（没有接路也能建，但不工作，铺一条路贴上即可恢复）
    const connected = facilityConnected(this, this.facilities[idx]);
    this.dirty.coverage = true;
    return { ok: true, cost: def.cost, cleared, demolished, connected };
  }

  // =====================================================================
  // 设施升级 / 扩建
  //   设施可原地升级（占地不变，场地内扩建二期/三期设备）：
  //   覆盖半径逐级扩大，容量倍率上涨，维护/污染/噪声提高；模型分等级重建，并带施工生长动画。
  // =====================================================================
  /** 某模拟格上的设施对象（无则 null） */
  facilityAt(cell) {
    const idx = this.facIdx[cell];
    if (idx < 0) return null;
    return this.facilities[idx] || null;
  }

  /**
   * 设施是否「接入道路」：占地外圈（边相邻）紧邻至少 1 格可通行地面道路（普通道路，非轨道 / 非高架 / 非隧道）。
   * 未接路的设施不工作：不提供覆盖 / 容量 / 污染 / 噪声，不派服务车，也不能升级。
   * cell 可以是设施占用的任意一格。
   */
  facilityConnected(cell) {
    const f = this.facilityAt(cell);
    return !!f && facilityConnected(this, f);
  }
  /** 设施接入的最近道路格（没有接路返回 -1） */
  facilityAccessCell(cell) {
    const f = this.facilityAt(cell);
    return f ? facilityAccessCell(this, f) : -1;
  }
  /** 设施接入汇总 { total, on, off }（on = 已接路，off = 未接路不生效） */
  facilityAccessStats() {
    let on = 0;
    const list = this.facilities || [];
    for (let k = 0; k < list.length; k++) if (facilityConnected(this, list[k])) on++;
    return { total: list.length, on, off: list.length - on };
  }

  /**
   * 升级指定设施到下一级。
   * 返回 { ok, lv, prev, cost, title?, text?, reason? }；满级/资金不足/未找到会 ok:false 并带 reason。
   * 升级会同步：dirty.coverage、公用事业、渲染 facSig（设施对象 lv 变化 → 渲染按新等级重建模型）。
   */
  upgradeFacility(cell, free = false) {
    const f = this.facilityAt(cell);
    if (!f) return { ok: false, reason: '此处没有可升级的设施' };
    const def = FAC_DEF[f.type];
    if (!facilityConnected(this, f)) return { ok: false, reason: '设施未接入道路，无法升级（先在设施旁铺一条道路）' };
    const st = facStat(def, facLvOf(f));
    if (st.maxed) return { ok: false, reason: '已达最高等级', maxed: true, lv: st.lv };
    if (!free && !this.freeMode && this.money < st.upgradeCost) {
      return { ok: false, reason: `资金不足（需要 $${st.upgradeCost.toLocaleString('en-US')}）`, cost: st.upgradeCost };
    }
    const prev = st.lv;
    f.lv = prev + 1;
    // 设施类型统计不用改（数量不变）；覆盖场/公用事业需重算
    if (!free) this.money -= st.upgradeCost;
    this.dirty.coverage = true;
    if (def.cov === 'rail' || def.cov === 'metro' || def.cov === 'air' || def.cov === 'sea') this.dirty.transit = true;
    this._emitEvent({
      type: 'facility', title: `${def.name} 升级到 ${f.lv} 级`,
      text: `覆盖半径 ${st.radius} → ${st.next.radius} 格${def.capacity ? `，容量 ${st.capacity.toLocaleString('en-US')} → ${st.next.capacity.toLocaleString('en-US')} ${COV_UNIT[def.cov] || '人'}` : ''}；维护 $${st.upkeep}/天 → $${st.next.upkeep}/天`,
    });
    return { ok: true, lv: f.lv, prev, cost: free ? 0 : st.upgradeCost, title: def.name, stat: facStat(def, f.lv) };
  }

  _emitEvent(ev) {
    if (!this.events) return;
    if (ev.day === undefined) ev.day = Math.floor(this.day);
    this.events.push(ev);
    if (this.events.length > 120) this.events.shift();
  }

  /** 路网变化后可能改变设施接路状态 → 需要重算覆盖（只在设施存在时） */
  _markFacAccessCoverage() {
    // 路网变化会改变设施接路 + 电网/水网连通分量（K2 管网沿道路传输）→ 覆盖场必须重算
    if (this.facilities.length > 0 || this.dirty.powerNet !== false) this.dirty.coverage = true;
  }

  // =====================================================================
  // 路网编辑
  // =====================================================================
  /**
   * 修路 / 拆路 / 改高度（参考《城市：天际线》：道路不能覆盖已有道路）。
   *   opts.elev = 0 地面 / 1..ELEV.levels 高架；opts.axis = 该格走向（0 沿 x，1 沿 z，-1 未知）——
   *     拖拽修路按整条路线逐格算出走向，单格点击可能无法判定。
   * 规则统一由 overpass.planRoadCell 判定：
   *   add      新建（空地上铺路；水域需要高架）
   *   junction 垂直交叉 → 只接通成路口，不改旧路等级、不收费
   *   over     新高架垂直跨过地面路 → 地面保留 + 桥面写入 over[]（双层交叉格，互不连通）
   *   under    新地面路垂直穿过高架 → 旧高架转入 over[]，新地面路铺在下面
   *   relevel  同类型同走向原地改高度（升/降级按差价）
   *   blocked  同向重叠 / 高架叠高架 / 轨道与道路互斥 → 拒绝并给出原因
   */
  setRoad(x, y, type, opts = {}) {
    if (!this.inb(x, y)) return { ok: false, reason: '超出地图' };
    const i = y * GRID + x;
    const rawElev = opts.elev === true ? 1 : (opts.elev === false || opts.elev === undefined ? 0 : (opts.elev | 0));
    const elev = type !== 0 ? Math.max(0, Math.min(ELEV.levels, rawElev)) : 0;
    if (type !== 0 && !this._mapOwned(i)) return { ok: false, reason: '该地块尚未购买（需先购买地块）' };
    if (type !== 0 && this.terrain[i] === 2 && !elev) {
      return { ok: false, reason: '水域上不能修路（可用高架桥跨越）' };
    }
    // 拆路：清掉该格（双层交叉格整体拆除）
    if (type === 0) {
      if (!this.road[i] && !(this.over && this.over[i])) return { ok: false, reason: '' };
      if (this.roadStroke[i]) this._dropStrokesAt(i);
      this.road[i] = 0;
      this.roadElev[i] = 0;
      this.roadDir[i] = 0;
      this.roadLanes[i] = 0;
      this.signal[i] = 0;
      this.over[i] = 0;
      this.overElev[i] = 0;
      this.overAxis[i] = 0;
      this.money -= 40;
      if (this.routes && this.routes.length) { this.pruneRoutes(); this.dirty.transit = true; }
      const pruned = this._pruneZonesNear(i);
      this._markFacAccessCoverage();
      return { ok: true, cost: 40, action: 'remove', zonePruned: pruned };
    }
    if (this.facType[i] !== 0 && this.road[i] === 0) return { ok: false, reason: '设施占用的地块不能修路' };
    const axis = opts.axis === 0 || opts.axis === 1 ? (opts.axis | 0) : -1;
    const plan = planRoadCell(this, i, type, elev, axis);
    if (plan.action === 'none') return { ok: false, reason: '' };
    if (!plan.ok) return { ok: false, reason: plan.reason || '该格无法施工', blocked: true, action: 'blocked' };
    // 高架坡道坡度：与相邻格高差超过 ELEV.maxStep 级（默认 1 级 ≈ 21°）→ 坡道过陡，不能建立
    //   （新建高架 / 跨线桥面 / 原地改高度都要过这一关；地面路与下穿不受影响）
    {
      const steep = rampConflict(this, i, type, elev, axis, plan);
      if (steep) return { ok: false, reason: steep, blocked: true, action: 'blocked', steep: true };
    }
    const cost = plan.cost | 0;
    if (cost > 0 && this.money < cost && !this.freeMode) return { ok: false, reason: '资金不足' };

    if (plan.action === 'relevel') {
      // 同类型同走向 → 原地改高度级别（按差价结算；改型/改高度后车道/单行配置按新类型收敛）
      const oldT = this.road[i], oldEl = this.roadElev[i] | 0;
      this.money -= cost;
      this.road[i] = type;
      this.roadElev[i] = elev;
      const nd = ROAD_DEF[type];
      if (this.roadLanes[i] && (!nd || nd.track || this.roadLanes[i] > (nd.lanes || 1))) this.roadLanes[i] = 0;
      if (this.roadDir[i] && nd && (nd.lanes <= 1 || nd.track)) this.roadDir[i] = 0;
      if (nd && nd.track) this.signal[i] = 0;
      let zonePruned = 0;
      if ((oldEl === 0) !== (elev === 0)) {
        // 高度层变了：地面 ↔ 高架
        if (this.roadStroke[i]) this._dropStrokesAt(i);
        const frontNow = elev === 0 && nd && nd.zoning && !nd.track;
        const frontBefore = oldEl === 0 && ROAD_DEF[oldT] && ROAD_DEF[oldT].zoning && !ROAD_DEF[oldT].track;
        zonePruned = (!frontNow && frontBefore) ? this._pruneZonesNear(i) : 0;
        this._markFacAccessCoverage();
      }
      return { ok: true, cost, action: 'relevel', zonePruned, from: [oldT, oldEl], to: [type, elev] };
    }

    if (plan.action === 'junction') {
      // 垂直交叉：只接通成路口，保留旧路等级、不收费
      return { ok: true, cost: 0, action: 'junction' };
    }

    // 新建 / 跨过（over、under）
    this.money -= cost;
    if (plan.action === 'over') {
      // 新高架跨过旧地面：地面层原样保留（含笔画登记），新路写入桥面层；桥面只沿自身轴直行，不产生路口/红绿灯
      this.over[i] = type;
      this.overElev[i] = elev;
      this.overAxis[i] = plan.over.axis;
      // 桥面格在路网里属于「过境」层：地面层的路口必须保留 → 原地面层不再升级为路口则无所谓
      return { ok: true, cost, action: 'over' };
    }
    if (plan.action === 'under') {
      // 新地面路从旧高架下方穿过：旧高架转入桥面层，新地面路铺在地面层
      this.over[i] = plan.over.type;
      this.overElev[i] = plan.over.elev;
      this.overAxis[i] = plan.over.axis;
      this.roadElev[i] = 0;
      this.road[i] = type;
      this.roadDir[i] = 0;
      this.roadLanes[i] = 0;
      this.signal[i] = 0;
      if (this.roadStroke[i]) this._dropStrokesAt(i);
      // 地面层新增这段路 → 清掉格子上的分区/建筑
      const zcells = mapToZoneCells(i, this._zcTmp || (this._zcTmp = [0, 0, 0, 0]));
      for (const zi of zcells) { this.zone[zi] = 0; this._activeDirty = true; this._removeLotAt(zi); }
      this._markFacAccessCoverage();
      return { ok: true, cost, action: 'under' };
    }
    // add：空地上新建
    // 道路占满整个模拟格：把该格 2×2 分区细格全部清掉并拆掉被压到的建筑
    const zcells = mapToZoneCells(i, this._zcTmp || (this._zcTmp = [0, 0, 0, 0]));
    for (const zi of zcells) { this.zone[zi] = 0; this._activeDirty = true; this._removeLotAt(zi); }
    this.road[i] = type;
    this.roadElev[i] = elev;
    this.roadDir[i] = 0;
    this.roadLanes[i] = 0;
    this.signal[i] = 0;
    this._markFacAccessCoverage();
    return { ok: true, cost, action: 'add' };
  }

  /** 该格的路口类型：返回有路的方向数（0..4）；≥3 即丁字/十字路口（默认配红绿灯） */
  junctionArms(cell) {
    if (!this.inb(cell % GRID, (cell / GRID) | 0)) return 0;
    const m = this.roadMask ? this.roadMask[cell] : 0;
    return (m & 1 ? 1 : 0) + (m & 2 ? 1 : 0) + (m & 4 ? 1 : 0) + (m & 8 ? 1 : 0);
  }
  /** 该格所属路口簇的代表格（非路口 / 未聚类返回 -1） */
  junctionRepOf(cell) {
    const rep = this.juncRep;
    if (!rep || cell < 0 || cell >= N) return -1;
    const r = rep[cell];
    return r >= 0 ? r : -1;
  }
  /** 该格所在路口簇的路臂（相位按簇计算；非路口返回 0） */
  junctionMask(cell) {
    const jm = this.juncMask;
    if (!jm || cell < 0 || cell >= N) return 0;
    return jm[cell] || 0;
  }
  /**
   * 该格是否属于「路口簇」（≥3 臂，且不是并行双排路的错位拼接）。
   *   斜路/曲线与道路交叉会产生一串相邻的 ≥3 臂格，它们同属一个路口簇（只配一套红绿灯）。
   */
  isJunction(cell) {
    return this.junctionRepOf(cell) >= 0;
  }
  /** 该格是否是路口簇的代表格（红绿灯状态与灯盘只记在代表格上） */
  isSignalRep(cell) { return this.junctionRepOf(cell) === cell; }
  /** 该格红绿灯是否开启（仅代表格；路口默认开启；手动关闭为 false） */
  signalOn(cell) { return this.signal[cell] === 1; }
  /** 该格红绿灯是否被玩家手动关闭（仅代表格） */
  signalOff(cell) { return this.signal[cell] === 2; }

  /** 该格是否可设置红绿灯（必须是路口簇代表格；返回 { ok, on, disabled } 供界面展示当前开关态） */
  canSignalAt(x, y) {
    if (!this.inb(x, y)) return { ok: false, reason: '超出地图' };
    const i = y * GRID + x;
    if (!this.road[i]) return { ok: false, reason: '只能装在道路路口上' };
    if (isTrackRoad(this.road[i])) return { ok: false, reason: '轨道不支持红绿灯' };
    const r = this.junctionRepOf(i);
    if (r < 0) return { ok: false, reason: '红绿灯只能装在路口（丁字/十字路口）' };
    const rep = this.signal[r];
    return { ok: true, on: rep === 1, disabled: rep === 2, rep: r };
  }

  /**
   * 控制路口红绿灯开 / 关（默认路口自动开启，所以这里只需切换状态，不收安装费）：
   *   on = true  → 开启（signal = 1）：四向独立相位、车辆按灯停行、路口拥堵封顶、边权加等待
   *   on = false → 关闭（signal = 2）：保留路口但信号灯熄灯，车辆自由通行、不封顶拥堵、不加等待
   *   注意：状态记在路口簇的代表格上——点击簇内任意路口格都会作用到同一个路口。
   * 返回 { ok, on, cost: 0 } 或失败原因（非路口 / 已是目标状态）。
   */
  setSignal(x, y, on = true) {
    if (!this.inb(x, y)) return { ok: false, reason: '超出地图' };
    const i = y * GRID + x;
    if (!this.road[i]) return { ok: false, reason: '这里没有道路' };
    if (isTrackRoad(this.road[i])) return { ok: false, reason: '轨道不支持红绿灯' };
    const r = this.junctionRepOf(i);
    if (r < 0) return { ok: false, reason: '红绿灯只能装在路口（丁字/十字路口）' };
    if (on) {
      if (this.signal[r] === 1) return { ok: false, reason: '该路口红绿灯已开启', already: true, on: true };
      this.signal[r] = 1;
      this.dirty.graph = true;
      return { ok: true, cost: 0, on: true, rep: r };
    }
    if (this.signal[r] !== 1) return { ok: false, reason: '该路口红绿灯已关闭', already: true, on: false };
    this.signal[r] = 2;
    this.dirty.graph = true;
    return { ok: true, cost: 0, on: false, rep: r };
  }

  /** 切换某路口红绿灯的开 / 关状态（工具点击用）；返回 setSignal 结果并带 action:'on'|'off' */
  toggleSignal(x, y) {
    if (!this.inb(x, y)) return { ok: false, reason: '超出地图' };
    const i = y * GRID + x;
    if (!this.road[i]) return { ok: false, reason: '这里没有道路' };
    const r = this.junctionRepOf(i);
    if (r < 0) return { ok: false, reason: '红绿灯只能装在路口（丁字/十字路口）' };
    const on = this.signal[r] !== 1;
    const res = this.setSignal(x, y, on);
    if (res.ok) res.action = on ? 'on' : 'off';
    return res;
  }

  /** 设置某格道路的单行方向：dir = 0 双向 / 1=N / 2=E / 4=S / 8=W（与 roadMask 位一致） */
  setRoadDir(x, y, dir) {
    if (!this.inb(x, y)) return { ok: false, reason: '超出地图' };
    const i = y * GRID + x;
    const t = this.road[i];
    if (!t) return { ok: false, reason: '这里没有道路' };
    const def = ROAD_DEF[t];
    let d = dir | 0;
    if (d && (!(d === 1 || d === 2 || d === 4 || d === 8))) d = 0;
    if (def && def.track) return { ok: false, reason: `${def.name}不支持单行设置（轨道为双向）` };
    if (d && def && def.lanes <= 1) return { ok: false, reason: `${def.name}只有 1 车道，不能设单行` };
    if (d && !(this.roadMask[i] & d)) return { ok: false, reason: '这个方向没有道路连接，不能设为单行方向' };
    if (this.roadDir[i] === d) return { ok: false, reason: '' };
    this.roadDir[i] = d;
    this.dirty.graph = true;
    return { ok: true, dir: d };
  }

  /**
   * 画路 / 整段单行（K2 风格）：给某格设单行方向，自动适配：
   *   · 双向 2 车道及以上：直接设 d（方向必须在该格有路臂）
   *   · 1 车道（小巷 / 步行街）：默认不能单行（超车/让行）—— 但「画路后沿行进方向自动单行」时
   *     允许把行驶方向设为「在该格有路臂的 **反向** 或反向对向」…… 具体：
   *       若 d 在该格没有路臂、但 d 的对向（d^1，N↔S、E↔W 的位对）有路臂 → 1 车道沿路改向为 d 对向？不——
   *       1 车道单行：车辆沿道路轴线单向行驶，方向取「该格在该轴上有路臂的那一侧」；
   *       规则：1 车道格设 d 时，若 (roadMask & d) 有臂 → 直接用 d；
   *             否则若对向有臂 → 用对向（沿路走向一致，只是方向反了，无法单向跨过整段 → 拒绝并提示「反向」）。
   *   · 路口（≥3 臂）：单行方向只能指向一个臂 —— 多向路口设单行会限制转弯，允许但做提示？K2 允许路口单行。
   *     → 这里允许（只要该方向有路臂）。
   *   · 轨道：拒绝。
   * 返回 { ok, dir, auto: 'flipped'|'', reason }
   */
  setRoadDirAuto(x, y, dir) {
    if (!this.inb(x, y)) return { ok: false, reason: '超出地图' };
    const i = y * GRID + x;
    const t = this.road[i];
    if (!t) return { ok: false, reason: '这里没有道路' };
    const def = ROAD_DEF[t];
    let d = dir | 0;
    if (!(d === 1 || d === 2 || d === 4 || d === 8)) d = 0;
    if (def && def.track) return { ok: false, reason: `${def.name}不支持单行设置（轨道为双向）` };
    if (!d) {
      if (this.roadDir[i] === 0) return { ok: false, reason: '' };
      this.roadDir[i] = 0; this.dirty.graph = true;
      return { ok: true, dir: 0 };
    }
    const m = this.roadMask[i] || 0;
    let auto = '';
    if (!(m & d)) {
      // 该方向没有路臂：1 车道道路沿路走向可以翻转方向（两端相对），2+ 车道说明方向与道路走向不符 → 拒绝
      const opp = d === 1 ? 4 : d === 4 ? 1 : d === 2 ? 8 : 2;
      if (def && def.lanes <= 1 && (m & opp)) { d = opp; auto = 'flipped'; }
      else return { ok: false, reason: '这个方向没有道路连接，不能设为单行方向' };
    }
    if (this.roadDir[i] === d) return { ok: false, reason: '' };
    this.roadDir[i] = d;
    this.dirty.graph = true;
    return { ok: true, dir: d, auto };
  }

  /**
   * 路段（整段）单行 / 车道：从 (x,y) 出发沿同轴相邻道路（同类型、同高度、非轨道）找出「一段」
   *   （两端到路口 / 端头 / 类型变化 / 转弯 为止），返回该段所有格 [[x,y],...]（含起点，按 x 或 y 递增排序）。
   *   用于「单行道 / 车道」工具点击一段路：一键设整段（K2 风格）。
   */
  roadSegmentAt(x, y) {
    if (!this.inb(x, y)) return null;
    const i = y * GRID + x;
    const t = this.road[i];
    if (!t || isTrackRoad(t)) return null;
    const e0 = this.roadElev ? (this.roadElev[i] | 0) : 0;
    const m = this.roadMask[i] || 0;
    const hz = (m & 2) || (m & 8), vt = (m & 1) || (m & 4);
    // 方向：优先取更长的臂；只有一轴有臂时取该轴
    const axis = (hz && vt) ? ((m & 2) ? 0 : 1) : (hz ? 0 : vt ? 1 : (this.roadRender && this.roadRender[i] === 2 ? 1 : 0));
    const key = (j) => `${this.road[j]}|${this.roadElev ? (this.roadElev[j] | 0) : 0}`;
    const k0 = key(i);
    const step = axis === 0 ? 1 : GRID;
    const out = [[x, y]];
    const same = (j) => {
      if (j < 0 || j >= N || !this.road[j] || isTrackRoad(this.road[j])) return false;
      if (key(j) !== k0) return false;
      const mj = this.roadMask[j] || 0;
      // 该轴方向上有臂才算连续
      return axis === 0 ? ((mj & 2) || (mj & 8)) : ((mj & 1) || (mj & 4));
    };
    for (const s of [-1, 1]) {
      let j = i;
      let guard = 0;
      while (guard++ < 512) {
        const n = j + s * step;
        // 跨行/列保护
        if (axis === 0) { if (n < 0 || n >= N || ((n / GRID) | 0) !== y) break; }
        else { if (n < 0 || n >= N || (n % GRID) !== x) break; }
        if (!same(n)) break;
        // 遇到路口（在轴上仍直通、但另一轴也有臂）则把路口格算入本段并停止
        const mn = this.roadMask[n] || 0;
        const other = axis === 0 ? ((mn & 1) || (mn & 4)) : ((mn & 2) || (mn & 8));
        out.push([n % GRID, (n / GRID) | 0]);
        j = n;
        if (other) break;
      }
    }
    if (out.length <= 1) return { cells: out, axis, type: t };
    if (axis === 0) out.sort((a, b) => a[0] - b[0]); else out.sort((a, b) => a[1] - b[1]);
    return { cells: out, axis, type: t };
  }

  /** 设置某格道路的车道数覆盖：lanes = 0 恢复类型默认；1..8 手动设置（不能超过类型上限 +2） */
  setRoadLanes(x, y, lanes) {
    if (!this.inb(x, y)) return { ok: false, reason: '超出地图' };
    const i = y * GRID + x;
    const t = this.road[i];
    if (!t) return { ok: false, reason: '这里没有道路' };
    const def = ROAD_DEF[t];
    const n = lanes | 0;
    if (def && def.track) return { ok: false, reason: `${def.name}不支持车道数设置` };
    if (n === 0) { this.roadLanes[i] = 0; this.dirty.graph = true; return { ok: true, lanes: 0, effective: def.lanes }; }
    const maxL = Math.min(8, (def.lanes || 2) + 2);
    if (n < 1 || n > maxL) return { ok: false, reason: `${def.name}车道数范围 1~${maxL}` };
    if (this.roadLanes[i] === n) return { ok: false, reason: '' };
    this.roadLanes[i] = n;
    this.dirty.graph = true;
    return { ok: true, lanes: n, effective: n };
  }

  /** 某格的有效车道数（手动覆盖优先，否则用道路类型默认） */
  roadLanesAt(i) {
    const t = this.road[i];
    if (!t) return 0;
    const o = this.roadLanes ? this.roadLanes[i] : 0;
    return o || (ROAD_DEF[t] ? ROAD_DEF[t].lanes : 1);
  }

  /** 某格作为城市连接口时的描述（供悬停面板/提示用）；不是连接口返回 null */
  connectionAt(cell) {
    const list = this.connections || [];
    for (let k = 0; k < list.length; k++) if (list[k].cell === cell) return list[k];
    return null;
  }

  /** 已开启红绿灯的路口数量 */
  signalCount() {
    let n = 0;
    const L = this.ownedMapList;
    for (let k = 0; k < L.length; k++) { const i = L[k]; if (this.signal[i] === 1) n++; }
    return n;
  }
  /** 被手动关闭红绿灯的路口数量 */
  signalOffCount() {
    let n = 0;
    const L = this.ownedMapList;
    for (let k = 0; k < L.length; k++) { const i = L[k]; if (this.signal[i] === 2) n++; }
    return n;
  }
  /** 路口总数（应配红绿灯的路口簇：相邻的 ≥3 臂路口格合并为一个路口） */
  junctionCount() { return this.juncClusters ? this.juncClusters.length : 0; }

  /** 取消覆盖某格的曲线笔画（该格改由普通路带渲染；同时清掉该笔画的其余格标记以便重绘） */
  _dropStrokesAt(cell) {
    const x = cell % GRID, y = (cell / GRID) | 0;
    for (let k = this.roadStrokes.length - 1; k >= 0; k--) {
      const st = this.roadStrokes[k];
      const idx = st.cells.findIndex(([cx, cy]) => cx === x && cy === y);
      if (idx < 0) continue;
      // 只把「这一格」从曲线笔画里摘掉（该格由直路/新路渲染）；曲线其余部分保留、视觉上从路口穿过
      st.cells.splice(idx, 1);
      this.roadStroke[y * GRID + x] = 0;
      if (st.cells.length === 0) this.roadStrokes.splice(k, 1);
    }
  }

  /** 清除全部曲线笔画（清空/新游戏/读档时用） */
  clearStrokes() { this.roadStrokes.length = 0; this.roadStroke.fill(0); }

  /** 登记一条铺路笔画：pts 为密集采样点（格坐标），cells 为栅格化后的格子（模拟层用） */
  addStroke(type, pts, cells) {
    if (!cells || cells.length === 0) return;
    const st = { t: type, p: pts.map((q) => [Math.round(q.x * 1000) / 1000, Math.round(q.y * 1000) / 1000]), cells: cells.map(([x, y]) => [x, y]) };
    this.roadStrokes.push(st);
    for (const [x, y] of cells) this.roadStroke[y * GRID + x] = 1;
  }

  // =====================================================================
  // 地块（大格子）购买：256 块 16×16 模拟格的地块，初始拥有 3×3（48×48），可买到 256×256
  // =====================================================================
  /** 某地块是否可购买：未拥有 + 与已拥有地块 4 邻接（需连成一片，不能跳买） */
  parcelBlockReason(pi) {
    if (pi < 0 || pi >= PARCEL_COUNT) return '无效地块';
    if (this.owned[pi]) return '已拥有该地块';
    const px = pi % PARCEL_GRID, py = (pi / PARCEL_GRID) | 0;
    let adj = false;
    if (px > 0 && this.owned[pi - 1]) adj = true;
    if (px < PARCEL_GRID - 1 && this.owned[pi + 1]) adj = true;
    if (py > 0 && this.owned[pi - PARCEL_GRID]) adj = true;
    if (py < PARCEL_GRID - 1 && this.owned[pi + PARCEL_GRID]) adj = true;
    if (!adj) return '只能购买与已拥有地块相邻的地块（需连成一片）';
    return null;
  }
  /** 地块价格：按离初始 3×3 中心的环数递增（第 1 圈 = 紧贴初始区的 16 块） */
  parcelPrice(pi) {
    const px = pi % PARCEL_GRID, py = (pi / PARCEL_GRID) | 0;
    const cx = (HOME_PARCELS - 1) / 2, cy = (HOME_PARCELS - 1) / 2; // 初始区中心 (1,1)
    const ring = Math.max(Math.abs(px - cx), Math.abs(py - cy)) - (HOME_PARCELS - 1) / 2;
    return parcelPriceForRing(Math.max(1, Math.round(ring)));
  }
  /** 购买地块：扣款 → 标记拥有 → 刷新范围 → 更新覆盖/路网（新地块上还没有路，图不变但覆盖/边界需重算） */
  buyParcel(pi, opts = {}) {
    const why = this.parcelBlockReason(pi);
    if (why) return { ok: false, reason: why };
    const cost = this.parcelPrice(pi);
    if (!opts.free && this.money < cost && !this.freeMode) return { ok: false, reason: '资金不足', cost };
    this.money -= cost;
    this.owned[pi] = 1;
    this.parcelsOwned++;
    this._refreshOwnedExtents();
    const r = parcelRect(pi);
    this.dirty.graph = true;
    this.dirty.coverage = true;
    return { ok: true, cost, parcel: pi, x0: r.x0, y0: r.y0, size: r.size, owned: this.parcelsOwned };
  }
  /** 购买地块（按模拟格坐标换算） */
  buyParcelAt(x, y, opts = {}) {
    if (!this.inb(x, y)) return { ok: false, reason: '超出世界范围' };
    return this.buyParcel(parcelOfMap(x, y), opts);
  }
  /** 已购买地块的总面积（模拟格数）与轮廓（供 UI / 小地图） */
  landInfo() {
    const list = [];
    for (let pi = 0; pi < PARCEL_COUNT; pi++) if (this.owned[pi]) { const r = parcelRect(pi); list.push({ pi, ...r, price: this.parcelPrice(pi) }); }
    return { owned: this.parcelsOwned, total: PARCEL_COUNT, cells: this.parcelsOwned * PARCEL * PARCEL, parcels: list };
  }
  /** 已拥有地块的包围盒（模拟格，含端点）——渲染/相机聚焦用 */
  ownedBounds() {
    let x0 = GRID, y0 = GRID, x1 = -1, y1 = -1;
    for (let pi = 0; pi < PARCEL_COUNT; pi++) {
      if (!this.owned[pi]) continue;
      const r = parcelRect(pi);
      if (r.x0 < x0) x0 = r.x0;
      if (r.y0 < y0) y0 = r.y0;
      if (r.x0 + r.size - 1 > x1) x1 = r.x0 + r.size - 1;
      if (r.y0 + r.size - 1 > y1) y1 = r.y0 + r.size - 1;
    }
    return { x0, y0, x1, y1 };
  }

  // =====================================================================
  // 分区编辑（分区细格：96×96，每模拟格 2×2）
  // =====================================================================
  /** 该模拟格是否允许临街规划：有地面道路、非高架，且道路类型 zoning=true（高速不允许） */
  _canZoneFront(mi) {
    if (!this.road[mi]) return false;
    if (this.roadElev && this.roadElev[mi]) return false; // 高架桥不产生临街面
    const def = ROAD_DEF[this.road[mi]];
    return !!(def && def.zoning);
  }

  /**
   * 临街深度（分区格，0..ZONE_DEPTH）：0 = 正贴可建道路的第一排分区格。
   * 沿四个方向找“最近的道路模拟格”：
   *   - 是可建道路（zoning=true 且非高架）→ 计算该分区格到它的纵深；深度 ≥ 0 且 < ZONE_DEPTH 才允许规划
   *   - 是高速/高架等不可建道路 → 该方向不提供可建临街（但继续向外看没有意义：被它挡住了）
   * 返回四个方向中的最小纵深（无可用道路返回 255）。
   */
  _zoneDepth(zi) {
    const zx = zi % ZGRID, zy = (zi / ZGRID) | 0;
    const mx = (zx / ZSUB) | 0, my = (zy / ZSUB) | 0;
    const qx = zx & 1, qy = zy & 1;
    let best = 255;
    const dirs = [[0, -1], [0, 1], [-1, 0], [1, 0]];
    for (const [dx, dy] of dirs) {
      for (let step = 1; step <= ZONE_DEPTH; step++) {
        const nx = mx + dx * step, ny = my + dy * step;
        if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) break;
        const ni = ny * GRID + nx;
        if (!this.road[ni]) continue;
        if (this._canZoneFront(ni)) {
          const off = dx !== 0 ? (dx > 0 ? (1 - qx) : qx) : (dy > 0 ? (1 - qy) : qy);
          const d = (step - 1) * ZSUB + off;
          if (d < best) best = d;
        }
        break; // 最近的这格道路已经决定该方向（不可建道路会挡住后面的道路）
      }
    }
    return best;
  }

  /** 模拟格 cell 的 4 个分区格中，允许规划的那几个（§按所在分区格深度判定） */
  zoneCellsOfMap(mi) {
    const out = [];
    const z = mapToZoneCells(mi, this._zcTmp || (this._zcTmp = [0, 0, 0, 0]));
    for (let q = 0; q < 4; q++) out.push(z[q]);
    return out;
  }

  /** 分区格拒绝原因（null = 允许） */
  zoneBlockReasonCell(zi, zone, opts = {}) {
    if (this.zone[zi] === zone) return null;
    if (zi < 0 || zi >= ZN) return '超出地图';
    const zx = zi % ZGRID, zy = (zi / ZGRID) | 0;
    const mi = zoneCellToMap(zi);
    if (!this.inb(mi % GRID, (mi / GRID) | 0)) return '超出地图';
    if (this.terrain[mi] === 2) return '水域不可规划';
    if (this.road[mi] !== 0) return this.roadElev[mi] ? '高架桥下不能规划' : '道路上不能规划';
    if (this.facType[mi] !== 0) return '设施占用的地块不能规划';
    // 取消分区不要求临街/深度；预设蓝图等内部整片规划用 opts.force 跳过
    if (zone !== 0 && !opts.force) {
      const depth = this._zoneDepth(zi);
      if (depth >= ZONE_DEPTH) {
        const near = this._nearAnyRoad(mi);
        if (near.onlyHighway) return '高速公路两侧不能规划分区（请用支路/干道）';
        if (near.zoning) return `超过分区纵深（最多沿街向内 ${ZONE_DEPTH} 个分区格）`;
        return '只能贴着道路两侧规划（需紧邻支路或干道）';
      }
    }
    return null;
  }

  /**
   * 清理「失去临街条件」的分区格：道路被拆除 / 改成不临街的道路（高速、快速路、高架、轨道）后，
   * 原本贴着这条路规划的分区（按规则必须临街）跟着清掉（连带拆掉这些格上的建筑，与「取消分区」一致）。
   * 只检查受影响道路格周围 ZONE_DEPTH 范围内的分区格（_zoneDepth 只沿四个正交方向看），避免全图扫描。
   * 返回清掉的分区格数。
   */
  _pruneZonesNear(mi) {
    if (!this.zone) return 0;
    const mx = mi % GRID, my = (mi / GRID) | 0;
    let pruned = 0;
    const check = (nx, ny) => {
      if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) return;
      const zx0 = nx * ZSUB, zy0 = ny * ZSUB;
      for (let qy = 0; qy < ZSUB; qy++) {
        for (let qx = 0; qx < ZSUB; qx++) {
          const zi = (zy0 + qy) * ZGRID + (zx0 + qx);
          if (this.zone[zi] === 0) continue;
          if (this._zoneDepth(zi) < ZONE_DEPTH) continue; // 仍能临到别的可建道路 → 保留
          this.zone[zi] = 0;
          this._activeDirty = true;
          this._removeLotAt(zi);
          pruned++;
        }
      }
    };
    check(mx, my);
    const dirs = [[0, -1], [0, 1], [-1, 0], [1, 0]];
    for (const [dx, dy] of dirs) {
      for (let step = 1; step <= ZONE_DEPTH; step++) check(mx + dx * step, my + dy * step);
    }
    if (pruned > 0) this.dirty.coverage = true;
    return pruned;
  }

  /** 附近道路情况（用于给出准确拒绝原因）：是否只临高速 / 是否有可建道路 */
  _nearAnyRoad(mi) {
    const x = mi % GRID, y = (mi / GRID) | 0;
    let hi = false, zoning = false;
    for (let dy = -ZONE_DEPTH; dy <= ZONE_DEPTH; dy++) {
      for (let dx = -ZONE_DEPTH; dx <= ZONE_DEPTH; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
        const ni = ny * GRID + nx;
        if (!this.road[ni]) continue;
        const def = ROAD_DEF[this.road[ni]];
        if (def && def.zoning && !(this.roadElev && this.roadElev[ni])) zoning = true;
        else if (def && !def.zoning) hi = true;
      }
    }
    return { onlyHighway: hi && !zoning, zoning, hi };
  }

  /**
   * 分区格规划/取消（新规则的核心写入接口）。
   * 返回 { ok, cost, zone, reason, cell }。
   */
  setZoneCell(zx, zy, zone, opts = {}) {
    if (zx < 0 || zy < 0 || zx >= ZGRID || zy >= ZGRID) return { ok: false, reason: '超出地图' };
    const zi = zy * ZGRID + zx;
    if (this.zone[zi] === zone) return { ok: false, reason: '' };
    const reason = this.zoneBlockReasonCell(zi, zone, opts);
    if (reason) return { ok: false, reason };
    const cost = zone === 0 ? 0 : ZONE_COST;
    if (this.money < cost && !this.freeMode) return { ok: false, reason: '资金不足' };
    this.zone[zi] = zone;
    this._activeDirty = true;
    this.money -= cost;
    this._removeLotAt(zi); // 改变分区会拆除该分区格所属的已生长建筑
    return { ok: true, cost, zone, cell: zi };
  }

  /**
   * 模拟格级旧接口（兼容）：把一个模拟格内的 4 个分区格全部规划/取消。
   *   - 返回 ok = 至少 1 个分区格成功；cleared = 清掉的分区格数；cells = 成功分区格索引
   *   - 临街规则按每个分区格独立判定（贴路一侧 1~2 格成功，超出纵深/不临路的格被跳过）
   *   - opts.force 供预设蓝图整片写入
   */
  setZone(x, y, zone, opts = {}) {
    if (!this.inb(x, y)) return { ok: false, reason: '超出地图' };
    const mi = y * GRID + x;
    const zc = mapToZoneCells(mi, this._zcTmp || (this._zcTmp = [0, 0, 0, 0]));
    const cells = [];
    let reason = '';
    let anyOk = false;
    for (const zi of zc) {
      const r = this.setZoneCell(zi % ZGRID, (zi / ZGRID) | 0, zone, opts);
      if (r.ok) { anyOk = true; cells.push(zi); }
      else if (r.reason && !reason) reason = r.reason;
    }
    if (!anyOk) return { ok: false, reason, cells: [], zone };
    return { ok: true, cost: zone === 0 ? 0 : ZONE_COST * cells.length, zone, cells, partial: cells.length < 4, reason: '' };
  }

  zoneAtMap(mi) { // 模拟格内的分区（4 个分区格中的多数，用于渲染/视图兼容）
    const zc = mapToZoneCells(mi, this._zcTmp || (this._zcTmp = [0, 0, 0, 0]));
    const a = this.zone[zc[0]], b = this.zone[zc[1]], c = this.zone[zc[2]], d = this.zone[zc[3]];
    if (a === b && b === c && c === d) return a;
    // 多数表决（平局取较小非零）
    const cnt = [0, 0, 0, 0];
    cnt[a]++; cnt[b]++; cnt[c]++; cnt[d]++;
    let best = 0, bn = 0;
    for (let z = 1; z <= 3; z++) if (cnt[z] > bn) { bn = cnt[z]; best = z; }
    return best;
  }

  /** 拆除指定格所属的设施（返回被拆设施的类型或 0） */
  removeFacilityAt(cell) {
    const idx = this.facIdx[cell];
    if (idx < 0) return 0;
    const f = this.facilities[idx];
    if (!f) return 0;
    const def = FAC_DEF[f.type];
    for (let dy = 0; dy < def.size; dy++) for (let dx = 0; dx < def.size; dx++) {
      const i = (f.y + dy) * GRID + f.x + dx;
      if (this.facIdx[i] === idx) { this.facType[i] = 0; this.facIdx[i] = -1; }
    }
    f.dead = true;
    this.facilities.splice(idx, 1);
    for (let k = 0; k < this.facilities.length; k++) this.facilities[k].idx = k;
    { const L = this.ownedMapList; for (let k = 0; k < L.length; k++) { const i = L[k]; if (this.facIdx[i] > idx) this.facIdx[i]--; } }
    // 重建 facIdx 精确值（splice 后旧索引需要整体重映射）
    this.facIdx.fill(-1);
    for (let k = 0; k < this.facilities.length; k++) {
      const ff = this.facilities[k];
      const dd = FAC_DEF[ff.type];
      ff.idx = k;
      for (let dy = 0; dy < dd.size; dy++) for (let dx = 0; dx < dd.size; dx++) {
        const i = (ff.y + dy) * GRID + ff.x + dx;
        this.facType[i] = ff.type;
        this.facIdx[i] = k;
      }
    }
    this.facCount[def.id] = Math.max(0, this.facCount[def.id] - 1);
    this.dirty.coverage = true;
    if (def.cov === 'rail' || def.cov === 'metro' || def.cov === 'air' || def.cov === 'sea') this.dirty.transit = true;
    this._rebuildCoverage();
    return f.type;
  }

  // =====================================================================
  // 公共交通：线路（公交 / 出租 / 货运）与轨道（地铁 / 铁路）
  // =====================================================================

  /** 公共设施占用的「站点」列表（按类别；未接路的站点不工作，不计入） */
  transitStops(kind) {
    const out = [];
    for (const f of this.facilities) {
      const d = FAC_DEF[f.type];
      if (!facilityConnected(this, f)) continue; // 未接路设施不工作：不能当枢纽/站点
      if (kind === 'metro' && d.cov === 'metro') out.push({ x: f.x + (d.size - 1) / 2, y: f.y + (d.size - 1) / 2, f });
      else if (kind === 'rail' && d.cov === 'rail') out.push({ x: f.x + (d.size - 1) / 2, y: f.y + (d.size - 1) / 2, f });
      else if (kind === 'air' && d.cov === 'air') out.push({ x: f.x + (d.size - 1) / 2, y: f.y + (d.size - 1) / 2, f });
      else if (kind === 'sea' && d.cov === 'sea') out.push({ x: f.x + (d.size - 1) / 2, y: f.y + (d.size - 1) / 2, f });
      else if (kind === 'bus' && d.cov === 'bus') out.push({ x: f.x + (d.size - 1) / 2, y: f.y + (d.size - 1) / 2, f });
    }
    return out;
  }

  /**
   * 铺设一条线路（公交 / 出租 / 货运）：
   *   cells 是一串相邻的格子（可复用 roadtools 的栅格化结果，只保留可通行格）
   *   bus/taxi 只能走在道路上；freight 可走在道路或（若经过港口/机场设施）做货运接驳
   * 返回 { ok, id, cells, cost, reason }
   */
  addLine(type, cells) {
    const def = TRANSIT.lineTypes[type];
    if (!def) return { ok: false, reason: '未知线路类型' };
    const valid = [];
    for (const [x, y] of cells) {
      if (!this.inb(x, y)) continue;
      const i = y * GRID + x;
      if (!this.road[i] && !(type === 'freight' && this.facType[i])) continue;
      if (valid.length && valid[valid.length - 1][0] === x && valid[valid.length - 1][1] === y) continue;
      valid.push([x, y]);
    }
    if (valid.length < 2) return { ok: false, reason: '线路至少需要 2 格连续的可用道路' };
    const cost = Math.round(def.cost * valid.length);
    if (this.money < cost && !this.freeMode) return { ok: false, reason: '资金不足' };
    this.money -= cost;
    const line = { id: this.lines.length ? Math.max(...this.lines.map((l) => l.id)) + 1 : 1, type, cells: valid, len: valid.length, ridersToday: 0 };
    this.lines.push(line);
    const kind = type === 'bus' ? 1 : type === 'taxi' ? 2 : 3;
    for (const [x, y] of valid) this.lineKind[y * GRID + x] = kind;
    this.dirty.transit = true;
    return { ok: true, id: line.id, cells: valid.length, cost };
  }

  /** 拆除线路 */
  removeLine(id) {
    const k = this.lines.findIndex((l) => l.id === id);
    if (k < 0) return false;
    this.lines.splice(k, 1);
    this.lineKind.fill(0);
    for (const l of this.lines) {
      const kind = l.type === 'bus' ? 1 : l.type === 'taxi' ? 2 : 3;
      for (const [x, y] of l.cells) this.lineKind[y * GRID + x] = kind;
    }
    this.dirty.transit = true;
    return true;
  }

  /**
   * 铺设轨道（地铁 / 铁路）：直线栅格化后占格。
   *   地铁：可从地下穿过建筑与分区（只要求非水域）；铁路：地面，不能压设施/道路（避免与道路抢格），只允许空地与规划带。
   * 返回 { ok, cells, cost, reason }
   */
  /**
   * 铺设轨道（地铁 / 铁路）：兼容接口 —— 现在轨道是「路网的一种类型」（ROAD_DEF 9/10），
   * 直接写入 road[]，与修路共用同一套图、吸附、高架、存档与撤销。
   * 规则：地铁可从建筑/分区上方通过（只排除水域）；铁路不能压设施/道路（空地起步）。
   * 返回 { ok, cells, cost, reason }
   */
  addTrack(type, cells) {
    const def = TRANSIT[type];
    const roadId = type === 'metro' ? 9 : type === 'rail' ? 10 : 0;
    if (!def || !roadId) return { ok: false, reason: '未知轨道类型' };
    const valid = [];
    for (const [x, y] of cells) {
      if (!this.inb(x, y)) continue;
      const i = y * GRID + x;
      if (this.terrain[i] === 2) continue;                        // 水域不可铺轨
      if (type === 'rail' && (this.facType[i] !== 0 || (this.road[i] !== 0 && !isTrackRoad(this.road[i])))) continue;
      if (valid.length && valid[valid.length - 1][0] === x && valid[valid.length - 1][1] === y) continue;
      valid.push([x, y]);
    }
    if (valid.length < 2) return { ok: false, reason: '轨道至少需要 2 格连续陆地' };
    const cost = Math.round(def.cost * valid.length);
    if (this.money < cost && !this.freeMode) return { ok: false, reason: '资金不足' };
    const prevFree = this.freeMode;
    this.freeMode = true;
    let changed = 0;
    for (const [x, y] of valid) {
      const r = this.setRoad(x, y, roadId);
      if (r.ok) changed++;
    }
    this.freeMode = prevFree;
    this.money -= cost;
    // 兼容：同时登记到旧版 tracks 列表（供 stats / 旧测试读 tracks 数量）
    const tr = { id: this.tracks.length ? Math.max(...this.tracks.map((t) => t.id)) + 1 : 1, type, cells: valid, len: valid.length };
    this.tracks.push(tr);
    const tt = type === 'metro' ? 1 : 2;
    for (const [x, y] of valid) this.trackType[y * GRID + x] = tt;
    this.dirty.graph = true;
    this.dirty.transit = true;
    return { ok: true, cells: changed, cost };
  }

  /** 拆除轨道：按 id 从 tracks 列表移除，并清掉对应的路网轨道格（返回是否拆掉了东西） */
  removeTrack(id) {
    const k = this.tracks.findIndex((t) => t.id === id);
    if (k < 0) return false;
    const t = this.tracks[k];
    const roadId = t.type === 'metro' ? 9 : t.type === 'rail' ? 10 : 0;
    this.tracks.splice(k, 1);
    let hit = false;
    if (roadId) {
      for (const [x, y] of t.cells || []) {
        const i = y * GRID + x;
        if (this.inb(x, y) && this.road[i] === roadId) { this.road[i] = 0; this.roadElev[i] = 0; this.signal[i] = 0; hit = true; }
      }
    }
    // 重建 trackType 缓存
    this.trackType.fill(0);
    for (const tt of this.tracks) {
      const v = tt.type === 'metro' ? 1 : 2;
      for (const [x, y] of tt.cells) this.trackType[y * GRID + x] = v;
    }
    this.dirty.graph = true; this.dirty.transit = true;
    return hit || true;
  }

  /** 统计路网里的轨道格数量（按类别） */
  trackCellCount(type) {
    const roadId = type === 'metro' ? 9 : type === 'rail' ? 10 : 0;
    if (!roadId) return 0;
    let n = 0;
    for (const i of this.ownedMapList) if (this.road[i] === roadId) n++;
    return n;
  }
  /** 路网中某一类轨道格索引列表（用于按连通段建线） */
  trackCellsOf(type) {
    const roadId = type === 'metro' ? 9 : type === 'rail' ? 10 : 0;
    const out = [];
    if (!roadId) return out;
    for (const i of this.ownedMapList) if (this.road[i] === roadId) out.push(i);
    return out;
  }
  /** 离某格最近的该类轨道格（在 maxR 圈内；没有返回 -1） */
  nearestTrackCell(cell, type, maxR = 8) {
    const roadId = type === 'metro' ? 9 : type === 'rail' ? 10 : 0;
    if (!roadId) return -1;
    if (this.road[cell] === roadId) return cell;
    const x = cell % GRID, y = (cell / GRID) | 0;
    let best = -1, bd = 1e9;
    for (let r = 1; r <= maxR && best < 0; r++) {
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
        const nx = x + dx, ny = y + dy;
        if (!this.inb(nx, ny)) continue;
        const i = ny * GRID + nx;
        if (this.road[i] === roadId) { const d = dx * dx + dy * dy; if (d < bd) { bd = d; best = i; } }
      }
    }
    return best;
  }
  /** 是否有某类轨道 */
  hasTrack(type) { return this.trackCellCount(type) > 0; }
  /** 某条线路类型是否有可用线路（地铁/铁路看 routes，公交/出租/货运看 lines） */
  routeCountOf(type) { return this.routes.reduce((n, r) => n + (r.type === type ? 1 : 0), 0); }
  /** 清理失效线路（其经过的轨道/道路被拆掉后，线路自动作废） */
  pruneRoutes() {
    let removed = 0;
    for (let k = this.routes.length - 1; k >= 0; k--) {
      const r = this.routes[k];
      const track = this.routeTrackType(r.type);
      const ok = (r.cells || []).every(([x, y]) => {
        if (!this.inb(x, y)) return false;
        const i = y * GRID + x;
        return track ? this.isTrackCell(i, track) : (this.road[i] !== 0 && !isTrackRoad(this.road[i]));
      });
      if (!ok) { this.routes.splice(k, 1); removed++; }
    }
    if (removed) this.dirty.transit = true;
    return removed;
  }

  // =====================================================================
  // 站点线路（参考《城市：天际线》的线路绘制工具）：在站点之间连成一条线
  //   type: 'metro' | 'rail' | 'bus'
  //   stops: 站点坐标 [[x,y], ...]（地铁/铁路为站点设施所在模拟格；公交为道路格）
  //   线路沿 轨道格 / 道路格 用 BFS 连通，得到行车路径 cells；轨道线自动成环往返
  // =====================================================================

  /** 某线路类型对应的轨道类别（metro/rail），公交返回 null */
  routeTrackType(type) { return type === 'metro' || type === 'rail' ? type : null; }

  /** 某模拟格是否是某类轨道格 */
  isTrackCell(cell, trackType) { return this.road[cell] !== 0 && trackKindOf(this.road[cell]) === trackType; }

  /** 从一个格出发、4 邻接 BFS，找最近的满足 goal 谓词的可走格（pred(cell) 必须为真）；返回 { cell, dist } */
  _bfsReach(startCell, pred, goal, maxR = 64) {
    if (!this.inb(startCell % GRID, (startCell / GRID) | 0)) return null;
    if (pred(startCell) && goal(startCell)) return { cell: startCell, dist: 0 };
    const seen = this._bfsSeen || (this._bfsSeen = new Int32Array(N));
    const stamp = ++this._bfsStamp || (this._bfsStamp = 1);
    const q = this._bfsQ || (this._bfsQ = new Int32Array(N));
    let qh = 0, qt = 0;
    seen[startCell] = stamp; q[qt++] = startCell;
    while (qh < qt) {
      const u = q[qh++];
      const ux = u % GRID, uy = (u / GRID) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = ux + dx, ny = uy + dy;
        if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
        const v = ny * GRID + nx;
        if (seen[v] === stamp) continue;
        if (!pred(v)) continue;
        seen[v] = stamp;
        q[qt++] = v;
        if (goal(v)) return { cell: v, dist: 1 };
      }
    }
    return null;
  }

  /** 两个格之间在 pred 允许的格集合内做 4 邻接 BFS 求最短路（返回 [[x,y],...] 或 null） */
  _pathBetween(startCell, goalCell, pred, maxNodes = 6000) {
    if (startCell === goalCell) return [[startCell % GRID, (startCell / GRID) | 0]];
    if (!pred(startCell) || !pred(goalCell)) return null;
    const prev = this._routePrev || (this._routePrev = new Int32Array(N).fill(-1));
    const seen = this._routeSeen || (this._routeSeen = new Int32Array(N));
    const stamp = (this._routeStamp = (this._routeStamp || 0) + 1);
    const q = this._bfsQ || (this._bfsQ = new Int32Array(N));
    let qh = 0, qt = 0, found = false;
    seen[startCell] = stamp; prev[startCell] = -1; q[qt++] = startCell;
    let guard = 0;
    while (qh < qt && guard++ < maxNodes) {
      const u = q[qh++];
      if (u === goalCell) { found = true; break; }
      const ux = u % GRID, uy = (u / GRID) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = ux + dx, ny = uy + dy;
        if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
        const v = ny * GRID + nx;
        if (seen[v] === stamp || !pred(v)) continue;
        seen[v] = stamp; prev[v] = u; q[qt++] = v;
        if (v === goalCell) { found = true; break; }
      }
      if (found) break;
    }
    if (!found) return null;
    const out = [];
    let cur = goalCell, g = 0;
    while (cur >= 0 && g++ < 20000) { out.push([cur % GRID, (cur / GRID) | 0]); cur = prev[cur]; }
    out.reverse();
    return out;
  }

  /**
   * 规划一条站点线路（不落库，用于预览）：返回 { ok, anchors, cells, loop, error }
   *   stops: 站点坐标 [[x,y], ...]（地铁/铁路为站点设施/轨道格；公交为道路格）
   */
  planRoute(type, stops, opts = {}) {
    const track = this.routeTrackType(type);
    if (type !== 'metro' && type !== 'rail' && type !== 'bus') return { ok: false, error: '未知线路类型' };
    if (!stops || stops.length < 2) return { ok: false, error: '线路至少需要 2 个站点', anchors: [], cells: [] };
    const maxSnap = opts.maxSnap || 6;
    const pred = track
      ? (c) => this.isTrackCell(c, track)
      : (c) => this.road[c] !== 0 && !isTrackRoad(this.road[c]);
    const anchors = [];
    for (const [sx, sy] of stops) {
      if (!this.inb(sx, sy)) return { ok: false, error: '站点超出地图', anchors: [], cells: [] };
      const sc = sy * GRID + sx;
      if (pred(sc)) { anchors.push(sc); continue; }
      // 公交站必须就在普通道路上（不吸附到别处）；轨道站允许在周围 maxSnap 圈吸附到最近轨道
      if (!track) return { ok: false, error: '公交站只能设在普通道路上（当前站点位置不是可通车的道路）', anchors: [], cells: [] };
      // 站点（地铁/火车站）周围 maxSnap 圈找最近的轨道格
      let best = -1, bd = 1e9;
      for (let r = 1; r <= maxSnap && best < 0; r++) {
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const nx = sx + dx, ny = sy + dy;
          if (!this.inb(nx, ny)) continue;
          const c = ny * GRID + nx;
          if (pred(c)) { const d = Math.hypot(dx, dy); if (d < bd) { bd = d; best = c; } }
        }
      }
      if (best < 0) return { ok: false, error: track ? `${TRANSIT[track].name}站附近没有轨道（先用轨道工具把轨道铺到站边）` : '站点位置没有可通车的道路', anchors: [], cells: [] };
      anchors.push(best);
    }
    const cells = [];
    const seen = new Set();
    const pushCell = (c) => { if (!seen.has(c)) { seen.add(c); cells.push([c % GRID, (c / GRID) | 0]); } };
    for (let k = 0; k < anchors.length - 1; k++) {
      const seg = this._pathBetween(anchors[k], anchors[k + 1], pred);
      if (!seg) return { ok: false, error: `第 ${k + 1} 站与第 ${k + 2} 站之间没有连通的${track ? TRANSIT[track].name + '轨道' : '道路'}，请先铺通`, anchors, cells: [] };
      for (const [x, y] of seg) pushCell(y * GRID + x);
    }
    const a0 = anchors[0], a1 = anchors[anchors.length - 1];
    const adjacent = (c1, c2) => Math.abs((c1 % GRID) - (c2 % GRID)) + Math.abs(((c1 / GRID) | 0) - ((c2 / GRID) | 0)) === 1;
    let loop = adjacent(a0, a1);
    // 公交线必须闭环（参考《城市：天际线》的公交环线）：
    //   ① 末站与起点相邻 → 直接闭合；
    //   ② 否则必须沿「不重复去程路段」的另一条路绕回起点，形成真正的环线；
    //   ③ 只能原路折返（直线往返）时拒绝，并说明如何改成环线。
    if (type === 'bus' && !loop) {
      if (cells.length < 3) {
        return { ok: false, error: '公交环线至少要能围成一圈：请把站点设在环路/街区道路上（直线往返不算闭环）', anchors, cells: [] };
      }
      const inner = new Set();
      for (let k = 1; k < cells.length - 1; k++) inner.add(cells[k][1] * GRID + cells[k][0]);
      if (inner.size > 0) {
        const predBack = (c) => pred(c) && !inner.has(c);
        const back = this._pathBetween(a1, a0, predBack);
        if (back && back.length >= 2) {
          for (let k = 1; k < back.length; k++) pushCell(back[k][1] * GRID + back[k][0]);
          // 回程末格 = 起点（已去过重）→ cells 首尾相邻，构成闭环
          loop = true;
        }
      }
      if (!loop) {
        return { ok: false, error: '公交线必须闭环：末站到起点之间需要另一条不重复的回程道路（把站点设在环形/网格道路上，或再点起点闭合）', anchors, cells: [] };
      }
    }
    return { ok: true, anchors, cells, loop, len: cells.length };
  }

  /**
   * 新建一条站点线路（参考《城市：天际线》）：stops 至少 2 个站点。
   *   metro / rail：站点附近要有对应轨道，且相邻站之间轨道连通；
   *   bus：站点在普通道路上，相邻站之间道路连通。
   * 返回 { ok, id, route, cells, reason }
   */
  addRoute(type, stops, opts = {}) {
    const pl = this.planRoute(type, stops, opts);
    if (!pl.ok) return { ok: false, reason: pl.error };
    const line = {
      id: this.routes.length ? Math.max(...this.routes.map((r) => r.id)) + 1 : 1,
      type, stops: stops.map(([x, y]) => [x, y]),
      anchors: pl.anchors, cells: pl.cells, len: pl.cells.length, loop: pl.loop,
      ridersToday: 0, built: true,
    };
    this.routes.push(line);
    this.dirty.transit = true;
    return { ok: true, id: line.id, route: line, cells: pl.cells.length };
  }

  removeRoute(id) {
    const k = this.routes.findIndex((r) => r.id === id);
    if (k < 0) return false;
    this.routes.splice(k, 1);
    this.dirty.transit = true;
    return true;
  }

  /** 某条线路的站点是否可加（供 UI 高亮）：返回可吸附的站点列表 */
  routeStopOptions(type) {
    const track = this.routeTrackType(type);
    const out = [];
    if (track) {
      for (const f of this.facilities) {
        const d = FAC_DEF[f.type];
        if (!d) continue;
        if (!facilityConnected(this, f)) continue; // 未接路的站点不工作，不能当线路站点
        if ((track === 'metro' && d.cov === 'metro') || (track === 'rail' && d.cov === 'rail')) {
          const cx = Math.floor(f.x + (d.size - 1) / 2), cy = Math.floor(f.y + (d.size - 1) / 2);
          out.push({ x: cx, y: cy, kind: 'station', f });
        }
      }
    }
    return out;
  }

  /** 拆除某格的线路/轨道（供“拆除”工具调用）：返回是否拆到了东西 */
  removeLineAt(x, y) {
    let hit = false;
    for (let k = this.lines.length - 1; k >= 0; k--) {
      const l = this.lines[k];
      if (l.cells.some(([cx, cy]) => cx === x && cy === y)) { this.removeLine(l.id); hit = true; }
    }
    // 路网里的轨道格（地铁轨/铁路轨）：拆除时直接清掉该轨道格
    const i = y * GRID + x;
    if (this.road[i] && isTrackRoad(this.road[i])) {
      this.road[i] = 0; this.roadElev[i] = 0; this.roadDir[i] = 0; this.roadLanes[i] = 0; this.signal[i] = 0;
      this.dirty.graph = true; this.dirty.transit = true;
      // 拆掉轨道会让经过它的站点线路断开 → 自动作废受影响的线路
      this.pruneRoutes();
      hit = true;
    }
    // 兼容旧 tracks 列表
    for (let k = this.tracks.length - 1; k >= 0; k--) {
      const t = this.tracks[k];
      if (t.cells.some(([cx, cy]) => cx === x && cy === y)) { this.tracks.splice(k, 1); hit = true; }
    }
    return hit;
  }

  /** 拆除某格所属的站点线路（供拆除工具/UI 删除线路用）：按线路 id 移除 */
  removeRouteAt(x, y) {
    let hit = false;
    for (let k = this.routes.length - 1; k >= 0; k--) {
      const r = this.routes[k];
      if (r.cells.some(([cx, cy]) => cx === x && cy === y)) { this.routes.splice(k, 1); hit = true; }
    }
    if (hit) this.dirty.transit = true;
    return hit;
  }

  /** 按类别汇总交通设施的覆盖总量（0..1 的“出行选择权重”） */
  _transitCoverage() {
    const tr = this.transit;
    let bus = 0, metro = 0, rail = 0, air = 0, sea = 0;
    const L = this.ownedMapList;
    for (let k = 0; k < L.length; k++) {
      const i = L[k];
      if (!this._mapHasZone(i) && this._anchorInMap(i) < 0) continue;
      bus += this.cov.bus[i]; metro += this.cov.metro[i]; rail += this.cov.rail[i];
      air += this.cov.air[i]; sea += this.cov.sea[i];
    }
    tr.busCover = bus; tr.metroCover = metro; tr.railCover = rail; tr.airCover = air; tr.seaCover = sea;
  }

  /**
   * 每日交通选择：按公交/出租/地铁/铁路/航空/水运覆盖，把一部分通勤与货运从“小汽车”转到公共交通，
   * 并据此减少道路交通量（让线路建设真的能缓解拥堵）。
   * 返回总“公共交通分担率”（0..1），写进 this.transit.transitShare。
   */
  _applyTransit() {
    if (this.dirty.transit) { this._rebuildTransitCache(); this.dirty.transit = false; }
    const tr = this.transitInfo;
    const cov = this.cov;
    const T = TRANSIT;
    let busShare = 0, taxiShare = 0, metroShare = 0, railShare = 0, airShare = 0, seaShare = 0;
    let popSum = 0;
    // 只遍历活跃住宅锚点（覆盖取值按锚点所在模拟格；比遍历 ownedMapList 快 4~8 倍）
    const act = this._collectActiveBld() ? this._activeBld : null;
    const actN = this._activeBldN;
    const zone = this.zone;
    for (let k = 0; k < actN; k++) {
      const a = act[k];
      if (zone[a] !== Z_R) continue;
      const w = this.dwellers[a];
      if (w <= 0.01) continue;
      const i = (((a / ZGRID) | 0) >> 1) * GRID + ((a % ZGRID) >> 1);
      popSum += w;
      busShare += w * Math.min(1, cov.bus[i]);
      taxiShare += w * Math.min(1, cov.metro[i] * 0.6 + cov.rail[i] * 0.4);
      metroShare += w * Math.min(1, cov.metro[i]);
      railShare += w * Math.min(1, cov.rail[i]);
      airShare += w * Math.min(1, cov.air[i] * 0.5);
    }
    const norm = (v) => (popSum > 0 ? v / popSum : 0);
    tr.busCover = norm(busShare);
    tr.metroCover = norm(metroShare);
    tr.railCover = norm(railShare);
    tr.airCover = norm(airShare);
    tr.seaCover = norm(seaShare);

    // 分担率：各方式按覆盖强度加权（公交最基础、轨道更快更受欢迎、机场/港口带来额外客货流）
    const rates = this._transitRates || (this._transitRates = { bus: 0, taxi: 0, metro: 0, rail: 0, air: 0, sea: 0 });
    rates.bus = Math.min(0.6, busShare / Math.max(1, popSum) * 0.85) * ((this.lineHas('bus') || this.routeCountOf('bus') > 0) ? 1 : 0.35);
    const hasMetroNet = this.hasTrack('metro') && (this.routeCountOf('metro') > 0 || this.trackCellCount('metro') >= 2);
    const hasRailNet = this.hasTrack('rail') && (this.routeCountOf('rail') > 0 || this.trackCellCount('rail') >= 2);
    rates.metro = Math.min(0.55, metroShare / Math.max(1, popSum) * 0.8) * (hasMetroNet ? 1 : 0);
    rates.rail = Math.min(0.45, railShare / Math.max(1, popSum) * 0.7) * (hasRailNet ? 1 : 0);
    rates.air = Math.min(0.3, airShare / Math.max(1, popSum) * 0.6);
    // 总分担率（不会超过 0.7，保证小汽车仍是主体）；政策「绿色出行」放大分担率
    const pfx = this._polFx || this._syncPolicies();
    const total = Math.min(0.7, (rates.bus + rates.metro + rates.rail + rates.air) * (pfx.transitShare || 1));
    tr.transitShare = total;
    tr.busRiders = Math.round(popSum * 0.55 * rates.bus);
    tr.metroRiders = Math.round(popSum * 0.55 * rates.metro);
    tr.railRiders = Math.round(popSum * 0.55 * rates.rail);
    const taxiCover = 0; // 出租车由线路（city.lines, type=taxi）驱动，下面按线路载客另计
    tr.taxiRiders = Math.round(popSum * 0.55 * Math.min(0.12, busShare / Math.max(1, popSum) * 0.1));
    this._transitShare = total;

    // 线路载客统计（公交/出租/货运线路的运量）
    let busRiders = 0, taxiRiders = 0, freightHaul = 0;
    if (this.lines.length) {
      for (const l of this.lines) {
        let load = 0;
        for (const [x, y] of l.cells) {
          const a = this._anchorInMap(y * GRID + x);
          if (a < 0) continue;
          const near = this._mapHasZone(y * GRID + x) ? 1 : 0.3;
          load += (this.dwellers[a] + this.jobsC[a] + this.jobsI[a] * 0.5) * near;
        }
        const ld = TRANSIT.lineTypes[l.type];
        if (!ld) continue;
        if (l.type === 'bus') { l.ridersToday = Math.min(ld.cap, load * 0.35); busRiders += l.ridersToday; }
        else if (l.type === 'taxi') { l.ridersToday = Math.min(ld.cap, load * 0.12); taxiRiders += l.ridersToday; }
        else { l.ridersToday = Math.min(ld.cap, load * 0.25); freightHaul += l.ridersToday; }
      }
    }
    tr.busRiders += Math.round(busRiders);
    tr.taxiRiders += Math.round(taxiRiders);
    tr.freightHaul = Math.round(freightHaul);

    // 站点线路（公交环线/地铁线/铁路线）：按线路沿线周边的居住与岗位估算载客量
    //   线路格本身多是道路/轨道（上面没有建筑），所以统计沿线 2 格范围内的建筑锚点
    let metroRouteRiders = 0, railRouteRiders = 0;
    let busRouteRiders = 0;
    for (const r of this.routes) {
      let load = 0;
      const seen = new Set();
      for (const [x, y] of r.cells || []) {
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx, ny = y + dy;
          if (!this.inb(nx, ny)) continue;
          const mi = ny * GRID + nx;
          const a = this._anchorInMap(mi);
          if (a < 0 || seen.has(a)) continue;
          seen.add(a);
          load += (this.dwellers[a] + this.jobsC[a] + this.jobsI[a] * 0.6) * (Math.abs(dx) <= 1 && Math.abs(dy) <= 1 ? 1 : 0.5);
        }
      }
      const ld = TRANSIT.lineTypes[r.type];
      if (!ld) continue;
      if (r.type === 'metro') { r.ridersToday = Math.min(ld.cap, load * 0.5); metroRouteRiders += r.ridersToday; }
      else if (r.type === 'rail') { r.ridersToday = Math.min(ld.cap, load * 0.4); railRouteRiders += r.ridersToday; }
      else if (r.type === 'bus') { r.ridersToday = Math.min(ld.cap, load * 0.35); busRouteRiders += r.ridersToday; }
    }
    tr.busRiders = Math.round(tr.busRiders + busRouteRiders);
    tr.metroRiders = Math.round(tr.metroRiders + metroRouteRiders);
    tr.railRiders = Math.round(tr.railRiders + railRouteRiders);

    // 机场/港口的航班与货轮班次（供车辆渲染与统计）
    const airCount = this.transitStops('air').length;
    const seaCount = this.transitStops('sea').length;
    tr.airTrips = airCount > 0 ? Math.round(airCount * 12 + this.tot.pop * 0.01 * Math.min(1, tr.airCover)) : 0;
    tr.shipTrips = seaCount > 0 ? Math.round(seaCount * 8 + this.tot.jobsI * 0.05) : 0;

    // 航空/港口带来的外部岗位与货物外运加成；政策「旅游推广」放大枢纽岗位
    const hubJob = Math.min(0.25, (tr.airCover * 0.18 + tr.seaCover * 0.1) * (pfx.hubBonus || 1));
    this.tot.hubBonus = { jobs: hubJob, goods: Math.min(0.3, tr.seaCover * 0.22 + (seaCount > 0 ? 0.05 : 0)) };

    // 水上航线（货轮/轮船）：沿河道连通分量，在港口之间选择航路
    this._buildSeaRoutes();
  }

  /** 水运航线：港口 → 沿河道的最短路径（仅水域格），供渲染层让货轮/轮船沿河跑 */
  _buildSeaRoutes() {
    const ports = this.transitStops('sea');
    const routes = this._seaRoutes || (this._seaRoutes = []);
    routes.length = 0;
    if (ports.length === 0) return;
    // 找每个港口最近的可航行水域格
    const anchorOf = (p) => {
      const px = Math.round(p.x), py = Math.round(p.y);
      let best = -1, bd = 1e9;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const x = px + dx, y = py + dy;
        if (x < 0 || y < 0 || x >= GRID || y >= GRID) continue;
        const i = y * GRID + x;
        if (this.terrain[i] !== 2) continue;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = i; }
      }
      return best;
    };
    const anchors = ports.map(anchorOf).filter((a) => a >= 0);
    if (anchors.length === 0) return;
    // 多港口：按顺序两两连成环；单港口：从港口出发沿河往返（到河道两端）
    const pairs = [];
    if (anchors.length >= 2) { for (let k = 0; k < anchors.length; k++) pairs.push([anchors[k], anchors[(k + 1) % anchors.length]]); }
    else pairs.push([anchors[0], anchors[0]]);
    const prev = new Int32Array(N).fill(-1);
    const q = new Int32Array(N);
    for (const [a, b] of pairs) {
      let path = [];
      if (a === b) {
        // 单港口：沿河走到最远的水域端点再回来
        const seen = new Uint8Array(N);
        let cur = a, best = a, bestD = 0, dist = 0;
        const st = [a]; seen[a] = 1; const dq = [a]; const dd = [0];
        for (let h = 0; h < dq.length; h++) {
          const u = dq[h], du = dd[h];
          if (du > bestD) { bestD = du; best = u; }
          const x = u % GRID, y = (u / GRID) | 0;
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
            const v = ny * GRID + nx;
            if (v === 0) continue;
            if (this.terrain[v] === 2 && !seen[v]) { seen[v] = 1; dq.push(v); dd.push(du + 1); }
          }
        }
        // BFS 从 a 到 best 的路径
        const par = new Int32Array(N).fill(-1); const vis = new Uint8Array(N); const qq = [a]; vis[a] = 1;
        for (let h = 0; h < qq.length; h++) { const u = qq[h]; if (u === best) break; const x = u % GRID, y = (u / GRID) | 0; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue; const v = ny * GRID + nx; if (this.terrain[v] === 2 && !vis[v]) { vis[v] = 1; par[v] = u; qq.push(v); } } }
        let cur2 = best; const rev = []; let g = 0; while (cur2 >= 0 && g++ < 200) { rev.push(cur2); if (cur2 === a) break; cur2 = par[cur2]; }
        path = rev.reverse();
        path = path.concat(path.slice(0, -1).reverse());
      } else {
        // BFS a → b
        const par = new Int32Array(N).fill(-1); const vis = new Uint8Array(N); const qq = [a]; vis[a] = 1; let ok = false;
        for (let h = 0; h < qq.length; h++) { const u = qq[h]; if (u === b) { ok = true; break; } const x = u % GRID, y = (u / GRID) | 0; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue; const v = ny * GRID + nx; if (this.terrain[v] === 2 && !vis[v]) { vis[v] = 1; par[v] = u; qq.push(v); } } }
        if (!ok) continue;
        let cur2 = b; const rev = []; let g = 0; while (cur2 >= 0 && g++ < 200) { rev.push(cur2); if (cur2 === a) break; cur2 = par[cur2]; }
        path = rev.reverse();
      }
      if (path.length >= 2) routes.push({ a, b, path });
    }
  }

  lineHas(type) { return this.lines.some((l) => l.type === type); }

  /** 重建轨道/线路缓存（时间表用的站序、连接关系） */
  _rebuildTransitCache() {
    // 线路缓存：简单处理，station 列表 = 线路端点 + 中间设施
    for (const l of this.lines) {
      l.stops = [];
      l.stops.push(l.cells[0]);
      if (l.cells.length > 2) l.stops.push(l.cells[Math.floor(l.cells.length / 2)]);
      l.stops.push(l.cells[l.cells.length - 1]);
    }
  }

  /** 交通对道路流量的减免：公共交通分担后，除货运外的小汽车流量乘以 (1 - share) */
  _transitRelief() {
    return Math.max(0.3, 1 - (this._transitShare || 0));
  }

  setTax(zone, pct) {
    const v = clamp(Math.round(pct), 3, 20);
    if (zone === 'R' || zone === 'C' || zone === 'I') this.tax[zone] = v;
  }

  // =====================================================================
  // 城市政策（参考《城市：天际线》的 Policies）
  //   全城级开关：开启按定义扣开启费 + 每日维护；关闭免费。
  //   政策只改「系数」，关掉即完全回退 → 存档只需存 policies 布尔表。
  // =====================================================================
  /** 刷新政策系数缓存（togglePolicy / 读档后调用；也很轻，可在 tick 开头幂等调用） */
  _syncPolicies() {
    this._polFx = policyEffects(this.policies);
    return this._polFx;
  }

  /**
   * 切换某条政策。
   * 返回 { ok, key, on, cost, reason? }：成功时已扣费（开启）并刷新系数缓存；
   * 失败时不改状态、不扣费，reason 给出原因（资金不足/未知政策/重复切换）。
   */
  togglePolicy(key, on, free = false) {
    const next = on === undefined ? !(this.policies && this.policies[key]) : !!on;
    const chk = canTogglePolicy(this, key, next);
    if (!chk.ok) {
      // 重复切换视为幂等（不是错误，也不算成功）
      if (chk.reason === '已经开启' || chk.reason === '本来就未开启') {
        return { ok: false, key, on: !!(this.policies && this.policies[key]), reason: chk.reason, noop: true };
      }
      return { ok: false, key, on: !!(this.policies && this.policies[key]), reason: chk.reason };
    }
    const def = POLICY_BY_KEY[key];
    const cost = next && !free && !this.freeMode ? def.cost : 0;
    this.policies[key] = next;
    if (cost > 0) this.money -= cost;
    this._syncPolicies();
    this.dirty.coverage = true; // 政策的覆盖/污染系数变化 → 下一 tick 重算
    this._emitEvent({
      type: 'policy', title: `政策 · ${def.name} ${next ? '已开启' : '已关闭'}`,
      text: next ? `${def.desc}（开启费 $${def.cost.toLocaleString('en-US')}，维护 $${def.upkeep}/天）` : '已停止执行，相关效果立即回退',
    });
    return { ok: true, key, on: next, cost };
  }

  /** 当前生效的政策列表（面板/摘要用） */
  activePolicies() {
    return POLICY_LIST.filter((p) => this.policies && this.policies[p.key]);
  }

  /** 已开启政策每日维护费合计 */
  policyUpkeep() {
    let s = 0;
    for (const p of POLICY_LIST) if (this.policies && this.policies[p.key]) s += p.upkeep;
    return s;
  }

  /**
   * 设置某服务部门的预算倍率（0.5 ~ 1.5，夹取）。
   * 拨款越高：该部门设施产能/覆盖按 budgetEffect 放大，但维护费同比增加；月底/每天结算即时生效。
   * 返回 { ok, key, prev, mul, effect }。
   */
  setBudget(key, mul) {
    if (!BUDGET_KEYS.includes(key)) return { ok: false, reason: '未知部门' };
    const prev = this.budget[key];
    const v = Math.max(BUDGET_MIN, Math.min(BUDGET_MAX, Math.round((Number.isFinite(mul) ? mul : 1) * 100) / 100));
    this.budget[key] = v;
    this.dirty.coverage = true;
    return { ok: true, key, prev, mul: v, effect: budgetEffect(v) };
  }

  /** 全部部门预算倍率的合计维护相对系数（面板展示用：等于 1 表示默认拨款） */
  budgetSummary() {
    const b = this.budget || normalizeBudget(null);
    return BUDGET_KEYS.map((k) => ({ key: k, name: BUDGET_NAME[k], mul: b[k], effect: budgetEffect(b[k]) }));
  }

  // =====================================================================
  // 贷款 / 债券（参考《城市：天际线》的 Loans）
  //   借款立即到账；每天按「等额月供 ÷ 30」从预算里扣，30 天为一期、扣完 months 期为止。
  //   债务上限 = loanCapacity(milestone)（随里程碑解锁更多额度）。
  // =====================================================================
  /** 当前债务余额（未还本金） */
  loanDebt() {
    let s = 0;
    if (this.loans) for (const l of this.loans) s += Math.max(0, l.amount - (l.paid || 0));
    return s;
  }

  /** 每日需还的贷款额（等额月供 ÷ 30 天，按在贷笔数累加） */
  loanDaily() {
    let s = 0;
    if (this.loans) for (const l of this.loans) if (l.left > 0) s += l.monthly / 30;
    return s;
  }

  /** 剩余可借额度（上限 − 当前在贷本金） */
  loanAvailable() {
    const cap = loanCapacity(this.milestone);
    const used = (this.loans || []).reduce((s, l) => s + (l.amount - l.paid), 0);
    return Math.max(0, cap - used);
  }

  /**
   * 借一笔贷款。planKey 见 LOAN_PLANS。
   * 返回 { ok, amount, monthly, reason? }：成功时立刻加钱；失败不改状态。
   */
  takeLoan(planKey) {
    const plan = LOAN_BY_KEY[planKey];
    if (!plan) return { ok: false, reason: '未知的贷款方案' };
    if (this.milestone < (plan.minMilestone | 0)) {
      const need = MILESTONES[plan.minMilestone | 0];
      return { ok: false, reason: `需要里程碑「${need ? need.name : plan.minMilestone}」（人口 ${need ? need.pop : 0}）才能解锁` };
    }
    const avail = this.loanAvailable();
    if (plan.amount > avail) {
      return { ok: false, reason: `可用额度不足（还差 $${Math.ceil(plan.amount - avail).toLocaleString('en-US')}，债务上限 $${loanCapacity(this.milestone).toLocaleString('en-US')}）` };
    }
    const monthly = loanMonthly(plan.amount, plan.rate, plan.months);
    this.loans.push({ key: plan.key, amount: plan.amount, rate: plan.rate, months: plan.months, left: plan.months, monthly, paid: 0 });
    this.money += plan.amount;
    this._emitEvent({ type: 'loan', title: `已借款：${plan.name}`, text: `到账 $${plan.amount.toLocaleString('en-US')} · 年息 ${(plan.rate * 100).toFixed(1)}% · 分 ${plan.months} 个月偿还（月供 $${Math.round(monthly).toLocaleString('en-US')}）` });
    return { ok: true, amount: plan.amount, monthly, plan };
  }

  /** 提前一次性还清全部贷款（按剩余本金，不 Calvin 加利息） */
  repayAllLoans() {
    if (!this.loans || !this.loans.length) return { ok: false, reason: '没有未还的贷款' };
    let owe = 0;
    for (const l of this.loans) owe += Math.max(0, l.amount - l.paid);
    if (!this.freeMode && this.money < owe) return { ok: false, reason: `资金不足（需 $${Math.ceil(owe).toLocaleString('en-US')}）`, owe };
    if (!this.freeMode) this.money -= owe;
    this.loans.length = 0;
    this._emitEvent({ type: 'loan', title: '已还清全部贷款', text: `共偿还 $${Math.ceil(owe).toLocaleString('en-US')}，不再有每日还款` });
    return { ok: true, owe };
  }

  /**
   * 每日还款分摊：只推进还款计划（每满 30 天算一期、left--），不直接改 money ——
   * 还款金额通过 finance.loan 计入 _budget 的净结余（money 由 _budget 统一增减，避免重复扣）。
   * 返回当天应还金额。
   */
  _repayLoans(dt) {
    let pay = 0;
    if (!this.loans || !this.loans.length) return 0;
    for (const l of this.loans) {
      if (l.left <= 0) continue;
      pay += (l.monthly / 30) * dt;
      l._acc = (l._acc || 0) + dt;
      if (l._acc >= 30) {
        l._acc -= 30;
        l.left = Math.max(0, l.left - 1);
        l.paid = Math.min(l.amount, l.paid + l.amount / l.months);
      }
    }
    for (let k = this.loans.length - 1; k >= 0; k--) if (this.loans[k].left <= 0) this.loans.splice(k, 1);
    return pay;
  }

  // =====================================================================
  // 地块（lot）管理 —— 全部基于分区细格（96×96，每格 4 世界单位）
  //   地块 = 分区格坐标矩形 [x0, x0+w) × [y0, y0+h)，锚点在“贴路一排”的沿街中点
  //   校验规则：① 贴路整段必须是允许临街的地面道路（支路/干道），且沿街宽 a ≤ 道路 maxFrontage
  //            ② 矩形内每格必须同为该分区类型、无道路/设施/水域
  //            ③ 不能与既有地块重叠（升级 absorb=true 时允许吸收等级更低的整块地块）
  //            ④ 进深 d ≤ ZONE_DEPTH（所在分区格必须是“临街可建”分区）
  // =====================================================================

  /** 模拟格是否为“可临街建造”的道路：地面、非高架、道路类型 zoning=true（支路/干道） */
  _isBuildRoad(mi) {
    if (!this.road[mi]) return false;
    if (this.roadElev && this.roadElev[mi]) return false;
    const def = ROAD_DEF[this.road[mi]];
    return !!(def && def.zoning);
  }

  /** 2×2 邻域聚合（把模拟格场放大到分区格：取 4 个模拟格中的最大值） */
  _zField(src, zi) {
    const zx = zi % ZGRID, zy = (zi / ZGRID) | 0;
    const mx = (zx / ZSUB) | 0, my = (zy / ZSUB) | 0;
    let v = src[my * GRID + mx];
    if (zx > 0 && (zx % ZSUB) === 0) v = Math.max(v, src[my * GRID + mx - 1]);
    if (zx < ZGRID - 1 && (zx % ZSUB) === ZSUB - 1) v = Math.max(v, src[my * GRID + mx + 1]);
    if (zy > 0 && (zy % ZSUB) === 0) v = Math.max(v, src[(my - 1) * GRID + mx]);
    if (zy < ZGRID - 1 && (zy % ZSUB) === ZSUB - 1) v = Math.max(v, src[(my + 1) * GRID + mx]);
    return v;
  }

  /** 分区格 ci 是否紧邻一条可临街道路（允许临街的地块排） */
  _zoneCellOnStreet(zi) {
    const zx = zi % ZGRID, zy = (zi / ZGRID) | 0;
    if (zx < 0 || zy < 0 || zx >= ZGRID || zy >= ZGRID) return false;
    const mx = (zx / ZSUB) | 0, my = (zy / ZSUB) | 0;
    const qx = zx & 1, qy = zy & 1;
    if (qy === 0 && my > 0 && this._isBuildRoad((my - 1) * GRID + mx)) return true;
    if (qy === 1 && my < GRID - 1 && this._isBuildRoad((my + 1) * GRID + mx)) return true;
    if (qx === 0 && mx > 0 && this._isBuildRoad(my * GRID + mx - 1)) return true;
    if (qx === 1 && mx < GRID - 1 && this._isBuildRoad(my * GRID + mx + 1)) return true;
    return false;
  }

  /** 相邻模拟格中等级最高的可建道路类型（供 _adjRoadBonus 的细格版本使用） */
  _roadTypesAdjMap(mi) {
    const x = mi % GRID, y = (mi / GRID) | 0;
    let best = 0;
    const chk = (j) => { if (this.road[j] && !isTrackRoad(this.road[j])) { const r = roadRank(this.road[j]); if (r > best) best = r; } };
    if (x > 0) chk(mi - 1);
    if (x < GRID - 1) chk(mi + 1);
    if (y > 0) chk(mi - GRID);
    if (y < GRID - 1) chk(mi + GRID);
    return best;
  }

  /** 分区格 4 邻域中“可建道路”的模拟格最高等级（0 = 不临可建道路） */
  _adjRoadBonusCell(zi) {
    const zx = zi % ZGRID, zy = (zi / ZGRID) | 0;
    const mx = (zx / ZSUB) | 0, my = (zy / ZSUB) | 0;
    const qx = zx & 1, qy = zy & 1;
    let best = 0;
    const chk = (mi) => {
      if (!this._isBuildRoad(mi)) return;
      const r = roadRank(this.road[mi]);
      if (r > best) best = r;
    };
    if (qy === 0 && my > 0) chk((my - 1) * GRID + mx);
    if (qy === 1 && my < GRID - 1) chk((my + 1) * GRID + mx);
    if (qx === 0 && mx > 0) chk(my * GRID + mx - 1);
    if (qx === 1 && mx < GRID - 1) chk(my * GRID + mx + 1);
    return best;
  }

  /** 分区格紧邻的“最好道路”模拟格索引（优先可建道路；-1 = 不临路） */
  _adjRoadCellOf(zi) {
    const zx = zi % ZGRID, zy = (zi / ZGRID) | 0;
    const mx = (zx / ZSUB) | 0, my = (zy / ZSUB) | 0;
    const qx = zx & 1, qy = zy & 1;
    let best = -1, bestZ = -1, bestR = 0;
    const chk = (mi) => {
      if (!this.road[mi] || isTrackRoad(this.road[mi])) return;
      const r = roadRank(this.road[mi]);
      const z = this._isBuildRoad(mi) ? 2 : 1; // 可建道路优先
      if (z > bestZ || (z === bestZ && r > bestR)) { bestZ = z; bestR = r; best = mi; }
    };
    if (qy === 0 && my > 0) chk((my - 1) * GRID + mx);
    if (qy === 1 && my < GRID - 1) chk((my + 1) * GRID + mx);
    if (qx === 0 && mx > 0) chk(my * GRID + mx - 1);
    if (qx === 1 && mx < GRID - 1) chk(my * GRID + mx + 1);
    return best;
  }

  /** 分区格的临街朝向（'N'/'S'/'W'/'E'；不临路返回 ''），优先可建道路 */
  _frontSideOfCell(zi) {
    const zx = zi % ZGRID, zy = (zi / ZGRID) | 0;
    const mx = (zx / ZSUB) | 0, my = (zy / ZSUB) | 0;
    const qx = zx & 1, qy = zy & 1;
    const cand = [];
    if (qy === 0 && my > 0) cand.push(['N', (my - 1) * GRID + mx]);
    if (qy === 1 && my < GRID - 1) cand.push(['S', (my + 1) * GRID + mx]);
    if (qx === 0 && mx > 0) cand.push(['W', my * GRID + mx - 1]);
    if (qx === 1 && mx < GRID - 1) cand.push(['E', my * GRID + mx + 1]);
    // 可建道路优先
    for (const [s, mi] of cand) if (this._isBuildRoad(mi)) return s;
    for (const [s, mi] of cand) if (this.road[mi] && !isTrackRoad(this.road[mi])) return s;
    return '';
  }

  /**
   * 检查一个“地块矩形 + 贴路朝向”是否合法（分区格坐标）。
   *   x0,y0,w,h：分区格矩形（w = 沿街宽 a 或进深 d，取决于朝向）
   *   side：'N' 路在北（y0-1 那排模拟格）/'S' 路在南 / 'W' 路在西 / 'E' 路在东
   *   fresh=true：矩形内除锚点外必须为空地（可吸收低等级地块时按 absorb 处理）
   *   absorb=true：允许吸收同分区、等级更低的整块地块
   * 返回 plan 或 null
   */
  _lotCheck(anchor, lv, x0, y0, w, h, side, z, fresh, absorb) {
    const alongX = side === 'N' || side === 'S';
    const a = alongX ? w : h, d = alongX ? h : w;
    if (x0 < 0 || y0 < 0 || x0 + w > ZGRID || y0 + h > ZGRID) return null;
    if (a < 1 || d < 1) return null;
    // 进深不能超过可规划带深度
    if (d > ZONE_DEPTH) return null;
    // 沿街侧整段必须紧邻可建道路的分区格（分区格级相邻；道路占满 2 行/列分区格）
    if (side === 'N') {
      if (y0 - 1 < 0) return null;
      const row = ((y0 - 1) / ZSUB) | 0;
      for (let xx = x0; xx < x0 + w; xx++) if (!this._isBuildRoad(row * GRID + ((xx / ZSUB) | 0))) return null;
    } else if (side === 'S') {
      if (y0 + h >= ZGRID) return null;
      const row = ((y0 + h) / ZSUB) | 0;
      for (let xx = x0; xx < x0 + w; xx++) if (!this._isBuildRoad(row * GRID + ((xx / ZSUB) | 0))) return null;
    } else if (side === 'W') {
      if (x0 - 1 < 0) return null;
      const col = ((x0 - 1) / ZSUB) | 0;
      for (let yy = y0; yy < y0 + h; yy++) if (!this._isBuildRoad(((yy / ZSUB) | 0) * GRID + col)) return null;
    } else {
      if (x0 + w >= ZGRID) return null;
      const col = ((x0 + w) / ZSUB) | 0;
      for (let yy = y0; yy < y0 + h; yy++) if (!this._isBuildRoad(((yy / ZSUB) | 0) * GRID + col)) return null;
    }
    // 道路宽度上限：允许临街的最大地块沿街宽度 a（分区格）≤ 道路 maxFrontage（车道数 × 2）
    for (let t = 0; t < (alongX ? w : h); t++) {
      let mi;
      if (side === 'N') mi = (((y0 - 1) / ZSUB) | 0) * GRID + (((x0 + t) / ZSUB) | 0);
      else if (side === 'S') mi = (((y0 + h) / ZSUB) | 0) * GRID + (((x0 + t) / ZSUB) | 0);
      else if (side === 'W') mi = (((y0 + t) / ZSUB) | 0) * GRID + (((x0 - 1) / ZSUB) | 0);
      else mi = (((y0 + t) / ZSUB) | 0) * GRID + (((x0 + w) / ZSUB) | 0);
      const def = ROAD_DEF[this.road[mi]];
      if (!def || !def.zoning) return null;
      // 沿街宽按整段道路里最窄的车道许可判定（a 是总宽，单位分区格）
      if (a > def.maxFrontage) return null;
    }
    // 矩形内逐格校验
    const cells = [];
    const absorbed = new Set();
    for (let yy = y0; yy < y0 + h; yy++) {
      for (let xx = x0; xx < x0 + w; xx++) {
        const c = yy * ZGRID + xx;
        const mi = ((yy / ZSUB) | 0) * GRID + ((xx / ZSUB) | 0);
        if (this.terrain[mi] === 2 || this.road[mi] || this.facType[mi]) return null;
        if (this.zone[c] !== z) return null;
        if (c === anchor) { cells.push(c); continue; }
        if (this.bldLvl[c] > 0) return null;
        const r = this.lotRoot[c];
        if (r >= 0 && r !== anchor) {
          if (!absorb) return null;
          const rl = this.bldLvl[r];
          if (rl === 0 || rl >= lv || this.zone[r] !== z) return null;
          if (absorbed.has(r)) { cells.push(c); continue; }
          const rcells = this._lotCellsOf(r);
          for (const rc of rcells) {
            const rx = rc % ZGRID, ry = (rc / ZGRID) | 0;
            if (rx < x0 || rx >= x0 + w || ry < y0 || ry >= y0 + h) return null;
          }
          absorbed.add(r);
          cells.push(c);
          continue;
        }
        if (r >= 0 && r !== anchor) return null;
        cells.push(c);
      }
    }
    if (cells.length !== w * h) return null;
    return { cells, x0, y0, a, d, w, h, alongX, side, z, lv, absorbed: [...absorbed], anchor };
  }

  /**
   * 为一个锚点 + 等级寻找合法地块：遍历该等级允许的形状（LOT_SHAPES）与 4 个朝向。
   *   fresh=true（新建筑）：锚点必须是“贴路一排”中的格（建筑临街生长）
   *   fresh=false（升级/校验）：锚点可以是矩形中的任意格
   *   absorb=true（升级）：允许吸收同分区、等级更低的整块地块
   *   prefer：形状下标，用于稳定选择
   */
  _lotPlan(anchor, lv, fresh = true, absorb = false, prefer = -1) {
    const z = this.zone[anchor];
    if (z === 0) return null;
    const shapes = LOT_SHAPES[z === Z_R ? 'R' : z === Z_C ? 'C' : 'I'][Math.min(lv, MAX_LV) - 1] || [];
    if (!shapes.length) return null;
    const n = shapes.length;
    const order = [];
    if (prefer >= 0 && prefer < n) order.push(prefer);
    for (let k = 0; k < n; k++) if (k !== prefer) order.push(k);
    const ax = anchor % ZGRID, ay = (anchor / ZGRID) | 0;
    const sides = fresh ? [this._frontSideOfCell(anchor), 'N', 'S', 'W', 'E'].filter((s, i, arr) => s && arr.indexOf(s) === i) : ['N', 'S', 'W', 'E'];
    for (const side of sides) {
      const alongX = side === 'N' || side === 'S';
      for (const k of order) {
        const sh = shapes[k];
        const a = sh.a, d = sh.d;
        const w = alongX ? a : d, h = alongX ? d : a;
        // 候选偏移：fresh 时锚点必须落在地块“贴路一排”上；否则允许锚点在矩形内任意位置
        const alongN = fresh ? 1 : a, acrossN = fresh ? 1 : d;
        for (let ai = 0; ai < alongN; ai++) {
          for (let di = 0; di < acrossN; di++) {
            let x0, y0;
            if (side === 'N') { x0 = ax - ai; y0 = ay - di; }
            else if (side === 'S') { x0 = ax - ai; y0 = ay - (d - 1) + di; }
            else if (side === 'W') { y0 = ay - ai; x0 = ax - di; }
            else { y0 = ay - ai; x0 = ax - (d - 1) + di; }
            const p = this._lotCheck(anchor, lv, x0, y0, w, h, side, z, fresh, absorb);
            if (p) { p.shape = k; return p; }
          }
        }
      }
    }
    return null;
  }

  /** 该等级所有允许形状里最大的分区格数（快速判断用） */
  _maxAreaFor(lv) {
    const tiers = [1, 2, 3, 4, 5];
    return 64;
  }

  /** 列出属于某锚点的地块格（按锚点记录的矩形扫描；lotSpan/lotDepth 存矩形 w/h） */
  _lotCellsOf(anchor) {
    const w = this.lotSpan[anchor], h = this.lotDepth[anchor];
    const out = [];
    if (!w || !h) return out;
    const x0 = this.lotX0[anchor], y0 = this.lotY0[anchor];
    for (let yy = y0; yy < y0 + h; yy++) for (let xx = x0; xx < x0 + w; xx++) {
      const c = yy * ZGRID + xx;
      if (this.lotRoot[c] === anchor) out.push(c);
    }
    return out;
  }

  _clearLotAnchor(anchor) {
    const w = this.lotSpan[anchor], h = this.lotDepth[anchor];
    if (w && h) {
      const x0 = this.lotX0[anchor], y0 = this.lotY0[anchor];
      for (let yy = y0; yy < y0 + h; yy++) for (let xx = x0; xx < x0 + w; xx++) {
        const c = yy * ZGRID + xx;
        if (this.lotRoot[c] === anchor) this.lotRoot[c] = -1;
      }
    }
    this.lotSpan[anchor] = 0;
    this.lotDepth[anchor] = 0;
    this.lotX0[anchor] = 0;
    this.lotY0[anchor] = 0;
    this.lotSide[anchor] = 0;
  }

  /** 地块的沿街宽 a / 进深 d（由矩形 w×h 与朝向推导） */
  _adOf(anchor) {
    const w = this.lotSpan[anchor], h = this.lotDepth[anchor];
    const side = this.lotSide[anchor];
    if (!w || !h) return null;
    const alongX = side === 78 || side === 83;
    return alongX ? { a: w, d: h } : { a: h, d: w };
  }

  /** 规范锚点：位于地块“贴路一排”的沿街中点（分区格索引） */
  _canonAnchor(plan) {
    const { x0, y0, a, d, w, h, side } = plan;
    if (side === 'N') return y0 * ZGRID + x0 + Math.floor((a - 1) / 2);
    if (side === 'S') return (y0 + h - 1) * ZGRID + x0 + Math.floor((a - 1) / 2);
    if (side === 'W') return (y0 + Math.floor((a - 1) / 2)) * ZGRID + x0;
    return (y0 + Math.floor((a - 1) / 2)) * ZGRID + (x0 + w - 1);
  }

  _applyLot(anchor, plan) {
    this._clearLotAnchor(anchor);
    if (plan.absorbed) for (const a of plan.absorbed) this._clearLotAnchor(a);
    for (const c of plan.cells) {
      this.lotRoot[c] = anchor;
      this.lotUnit[c] = 1;
    }
    // lotSpan / lotDepth 存“矩形宽 w × 高 h”（分区格）；沿街宽 a / 进深 d 由 _adOf 推导
    this.lotSpan[anchor] = plan.w;
    this.lotDepth[anchor] = plan.h;
    this.lotX0[anchor] = plan.x0;
    this.lotY0[anchor] = plan.y0;
    this.lotSide[anchor] = plan.side.charCodeAt(0);
  }

  _rebuildLot(anchor) {
    const lv = this.bldLvl[anchor];
    this._clearLotAnchor(anchor);
    if (lv === 0) return 0;
    const plan = this._lotPlan(anchor, lv, false, false, this._shapeOf(anchor));
    if (!plan) return 0;
    this._applyLot(anchor, plan);
    return plan.cells.length;
  }

  /** 读取地块形状：沿街宽 a / 进深 d（分区格） */
  _shapeOf(anchor) { return this._adOf(anchor); }

  /** 该分区格当前最多可支撑的等级（按周围同分区空地数量估算，用于生长节奏） */
  _maxSpanFor(cell, z) {
    if (this.bldLvl[cell] > 0) return 1;
    const r = this.lotRoot[cell];
    if (r >= 0 && r !== cell) return 1;
    const x = cell % ZGRID, y = (cell / ZGRID) | 0;
    let same = 0;
    for (let dy = -4; dy <= 4; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= ZGRID) continue;
      for (let dx = -4; dx <= 4; dx++) {
        const xx = x + dx;
        if (xx < 0 || xx >= ZGRID) continue;
        const c = yy * ZGRID + xx;
        if (this.zone[c] === z && this.bldLvl[c] === 0) same++;
      }
    }
    if (same >= 48) return 5;
    if (same >= 32) return 4;
    if (same >= 18) return 3;
    if (same >= 8) return 2;
    return 1;
  }

  /** 该分区格是否在可建道路的“临街面”上（贴路第一排） */
  _sideBlocked(cell) {
    return this._zoneCellOnStreet(cell) ? this._frontSideOfCell(cell) : '';
  }

  /** 兼容旧调用：用当前等级返回计划 */
  _lotRegion(anchor, span) {
    const plan = this._lotPlan(anchor, span, false);
    if (!plan) return null;
    return { cells: plan.cells, ok: true, plan };
  }

  _destroyBuilding(anchor) {
    if (this.bldLvl[anchor] === 0 && this.lotRoot[anchor] !== anchor) return;
    if (this.zone[anchor] === Z_I) this.dirty.coverage = true;
    this._clearLotAnchor(anchor);
    this.bldLvl[anchor] = 0;
    this._activeDirty = true;
    this.bldAge[anchor] = 0;
    this.bldPenalty[anchor] = 0;
    this.bldStyle[anchor] = 0;
    this.dwellers[anchor] = 0;
    this.workers[anchor] = 0;
    this.commuters[anchor] = 0;
    this.transit[anchor] = 0;
    this.jobsC[anchor] = 0;
    this.jobsI[anchor] = 0;
    this.jobCapR[anchor] = 0;
    this.jobCapC[anchor] = 0;
    this.jobCapI[anchor] = 0;
    this.reachCap[anchor] = 0;
    this._bldN = Math.max(0, (this._bldN || 0) - 1);
    // 清掉该模拟格的逐栋生活指数（否则拆掉/烧掉建筑后 living 会残留，幸福度视图与测试都会看到“鬼影”）
    this.living[zoneCellToMap(anchor)] = 0;
  }

  _removeLotAt(cell) {
    const r = this.lotRoot[cell];
    if (r >= 0 && this.bldLvl[r] > 0) this._destroyBuilding(r);
    else if (this.bldLvl[cell] > 0) this._destroyBuilding(cell);
  }

  // =====================================================================
  // 路网图构建 + 连通分量 + 边界最短路
  // =====================================================================
  /**
   * 根据 road[] 计算路臂掩码（自相似 + 显式连接）：
   *   - 自相似：每格优先连通所有相邻的道路格（保证连通、不断裂）
   *   - roadLink[] 记录的显式优先（1=优先横 2=优先竖，0=自动）
   *   - 棋盘格歧义：若 N 与 E 同时有路但 N2/E2 无路 → 只能连其中一个（默认 N，显式优先级可改）
   * 掩码位：1=N 2=E 4=S 8=W（N 同时也是“连接到 x 方向”的标记，因此 x 向连通性天然连通）
   */
  _rebuildRoadMasks() {
    const road = this.road, mask = this.roadMask, link = this.roadLink;
    mask.fill(0);
    const tmask = this.trackMask || (this.trackMask = new Uint8Array(N));
    tmask.fill(0);
    const owns = this._ownedMapMask || (this._ownedMapMask = new Uint8Array(N));
    // 已拥有标记（按模拟格）：只有已购买地块上的道路参与路网
    owns.fill(0);
    for (let pi = 0; pi < PARCEL_COUNT; pi++) {
      if (!this.owned[pi]) continue;
      const x0 = (pi % PARCEL_GRID) * PARCEL, y0 = ((pi / PARCEL_GRID) | 0) * PARCEL;
      for (let y = y0; y < y0 + PARCEL; y++) { const row = y * GRID; for (let x = x0; x < x0 + PARCEL; x++) owns[row + x] = 1; }
    }
    // 普通道路连通：轨道格不参与 roadMask（轨道紧邻道路不会被误判成路口/路臂；轨道与道路互不相交）
    // ---- 分层连通（立体交叉）：同一格可以有两层互不连通的路面 ----
    //   · 地面层：普通道路（roadElev=0）、双层交叉格的地面层（只沿「垂直桥面轴」的方向连通）
    //   · 高架层：roadElev>0 的普通格子（只沿同一高度级的邻格连通；双层格的地面层不能接高架）
    //   · 桥面层：over[i]>0 的跨线桥面（只沿桥面轴连通；只与桥面 / 同高度高架相通，不与地面连通）
    const omask = this.overMask || (this.overMask = new Uint8Array(N));
    omask.fill(0);
    const dualOf = (j) => (this.over && this.over[j] > 0);
    /** 某格沿轴 axis 的路臂属于哪一层：-1 无 / 0 地面 / 1 高架 / 2 桥面 */
    const layerOf = (j, axis) => (owns[j] ? layerOnAxis(this, j, axis) : -1);
    /** 同轴相邻两格能否连通（分层规则见 overpass.layerLinkOk） */
    const linkOk = (i, j, axis) => layerLinkOk(this, i, j, axis);
    const has = (i) => owns[i] && road[i] && !isTrackRoad(road[i]);
    // 逐格：对每个轴分别决定是否连通，再写入对应层的掩码（桥面层写 omask，其余写 mask）
    const setArm = (i, axis, bitPos, bitNeg) => {
      // bitPos = 朝 +轴 方向（E / S）的路臂位，bitNeg = 朝 -轴 方向（W / N）的路臂位
      if (layerOf(i, axis) === 2) { omask[i] |= (bitPos | bitNeg); return; }
      mask[i] |= (bitPos | bitNeg);
    };
    for (let y = 0; y < GRID; y++) {
      for (let x = 0; x < GRID; x++) {
        const i = y * GRID + x;
        if (!has(i)) continue;
        // 横向轴（axis=0）：邻格在 x±1
        if (x < GRID - 1) {
          const j = i + 1;
          if (linkOk(i, j, 0)) { setArm(i, 0, 2, 0); setArm(j, 0, 0, 8); }
        }
        // 纵向轴（axis=1）：邻格在 y±1
        if (y < GRID - 1) {
          const j = i + GRID;
          if (linkOk(i, j, 1)) { setArm(i, 1, 4, 0); setArm(j, 1, 0, 1); }
        }
      }
    }
    // 棋盘歧义（仅地面层 / 普通格）：N 与 E 同时有路但各自没有延伸 → 按 link 优先级取其一
    if (link) {
      for (let y = 1; y < GRID - 1; y++) {
        for (let x = 1; x < GRID - 1; x++) {
          const i = y * GRID + x;
          if (!has(i) || dualOf(i) || (this.roadElev[i] | 0) > 0) continue;
          const m0 = mask[i];
          if (!(m0 & 1) || !(m0 & 2) || (m0 & 4) || (m0 & 8)) continue;
          const n2 = has(i - 2 * GRID) && (mask[i - GRID] & 1);
          const e2 = has(i + 2) && (mask[i + 1] & 2);
          if (!n2 && !e2 && link[i] === 2) {
            mask[i] &= ~1; mask[i - GRID] &= ~4;
            mask[i] |= 2; mask[i + 1] |= 8;
          }
        }
      }
    }
    // 轨道连通掩码：只与同类型轨道相邻连通（渲染用：道床/钢轨走向）；与道路互不相连
    for (let y = 0; y < GRID; y++) {
      for (let x = 0; x < GRID; x++) {
        const i = y * GRID + x;
        if (!owns[i]) continue;
        const t = road[i];
        if (!t || !isTrackRoad(t)) continue;
        const kind = trackKindOf(t);
        const same = (j) => j >= 0 && j < N && owns[j] && road[j] && isTrackRoad(road[j]) && trackKindOf(road[j]) === kind;
        if (y > 0 && same(i - GRID)) { tmask[i] |= 1; tmask[i - GRID] |= 4; }
        if (x < GRID - 1 && same(i + 1)) { tmask[i] |= 2; tmask[i + 1] |= 8; }
        if (y < GRID - 1 && same(i + GRID)) { tmask[i] |= 4; tmask[i + GRID] |= 1; }
        if (x > 0 && same(i - 1)) { tmask[i] |= 8; tmask[i - 1] |= 2; }
      }
    }
    // 路口等级一致化：干道/高速 与 支路 相交时，交叉格按较高等级算（路口属于主干一侧）
    // 这样干道穿过支路十字口时不会断开、不会变窄，路网容量也按主路计。
    for (let y = 1; y < GRID - 1; y++) {
      for (let x = 1; x < GRID - 1; x++) {
        const i = y * GRID + x;
        const m = mask[i];
        if (!m || !owns[i]) continue;
        const bits = (m & 1 ? 1 : 0) + (m & 2 ? 1 : 0) + (m & 4 ? 1 : 0) + (m & 8 ? 1 : 0);
        if (bits < 3) continue;
        // 轨道格不参与“路口升级到更高等级”（轨道与道路不相交；轨道之间也不升级）
        if (isTrackRoad(road[i])) continue;
        if (dualOf(i)) continue; // 双层交叉格：两层各自直行，不按路口提级
        let mx = road[i], mxR = roadRank(road[i]);
        const up = (j) => { const t = road[j]; if (t && !isTrackRoad(t)) { const r = roadRank(t); if (r > mxR) { mxR = r; mx = t; } } };
        if (m & 1) up(i - GRID);
        if (m & 2) up(i + 1);
        if (m & 4) up(i + GRID);
        if (m & 8) up(i - 1);
        if (mx !== road[i]) road[i] = mx;
      }
    }
    // ---- 路口簇（Junction Cluster）：斜路/曲线与道路交叉会形成一串相邻的 ≥3 臂格，
    //      它们其实是同一个路口（只应配一套红绿灯）。做法：把相邻（8 邻接）的 ≥3 臂路口格并成簇，
    //      每簇选一个代表格（簇内靠中心/等级最高的那个），只有代表格 signal=1/2，其余簇成员 signal=0。
    //      判定“路口格”还要求：至少有 3 个方向通向「真正的道路延伸」（排除并行双排路产生的错位拼接）：
    //        - 每个路臂方向若只通向“互相平行的双排”，不算一个独立分支。
    //      juncRep[cell] = 代表格；juncMask[cell] = 簇的路臂并集（供信号相位按簇计算）。
    const rep = this.juncRep || (this.juncRep = new Int32Array(N).fill(-1));
    rep.fill(-1);
    const jmask = this.juncMask || (this.juncMask = new Uint8Array(N));
    jmask.fill(0);
    const clusters = this.juncClusters || (this.juncClusters = []);
    clusters.length = 0;
    const isJuncBase = (i) => {
      if (!has(i)) return false;
      if (dualOf(i)) return false; // 双层交叉格：跨线桥 + 地面路 → 不是平面路口（无红绿灯）
      const m = mask[i];
      const bits = (m & 1 ? 1 : 0) + (m & 2 ? 1 : 0) + (m & 4 ? 1 : 0) + (m & 8 ? 1 : 0);
      if (bits < 3) return false;
      // 并行双排路排除：四臂全通，但 4 个邻格都是“横向直通”（左右各连）的同一走廊 → 其实是两条并行路贴在一起
      if (bits === 4) {
        const nb = [i - GRID, i + 1, i + GRID, i - 1];
        // 横向双排：上邻和下邻都是横向直通且与左右相连，左右邻也各自横向直通（整块 2 行并行路）
        const isH = (j) => j > 0 && mask[j] && ((mask[j] & 2) && (mask[j] & 8)) && !((mask[j] & 1) && (mask[j] & 4));
        const isV = (j) => j > 0 && mask[j] && ((mask[j] & 1) && (mask[j] & 4)) && !((mask[j] & 2) && (mask[j] & 8));
        if (isH(nb[0]) && isH(nb[2]) && isH(nb[1]) && isH(nb[3])) return false;
        if (isV(nb[0]) && isV(nb[2]) && isV(nb[1]) && isV(nb[3])) return false;
      }
      // 丁字（3 臂）里“并行错位”情况：两臂相对（直通）+ 侧臂只连到平行路中间，而该侧邻格是直通格 → 同属双排，不算路口
      if (bits === 3) {
        const hBoth = (m & 2) && (m & 8), vBoth = (m & 1) && (m & 4);
        if (hBoth) {
          // 横向直通 + 上或下：若上(下)邻格是竖向直通（上下连）而非横向 → 那是真丁字；若是横向直通格 → 双排路角落
          const side = (m & 1) ? i - GRID : i + GRID;
          const sm = mask[side] || 0;
          if ((sm & 2) && (sm & 8) && !((sm & 1) && (sm & 4))) return false;
        }
        if (vBoth) {
          const side = (m & 2) ? i + 1 : i - 1;
          const sm = mask[side] || 0;
          if ((sm & 1) && (sm & 4) && !((sm & 2) && (sm & 8))) return false;
        }
      }
      return true;
    };
    // 8 邻接聚类（只对 ≥3 臂基础路口格）
    const ML = this.ownedMapList;
    const inCluster = this._juncSeen || (this._juncSeen = new Uint8Array(N));
    inCluster.fill(0);
    const qbuf = this._juncQ || (this._juncQ = new Int32Array(N));
    for (let k = 0; k < ML.length; k++) {
      const start = ML[k];
      if (inCluster[start] || !isJuncBase(start)) continue;
      let qh = 0, qt = 0;
      qbuf[qt++] = start; inCluster[start] = 1;
      const members = [];
      while (qh < qt) {
        const u = qbuf[qh++];
        members.push(u);
        const ux = u % GRID, uy = (u / GRID) | 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = ux + dx, ny = uy + dy;
          if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
          const v = ny * GRID + nx;
          if (inCluster[v] || !isJuncBase(v)) continue;
          inCluster[v] = 1; qbuf[qt++] = v;
        }
      }
      // 代表格：簇内路臂数最多 → 等级最高 → 最靠几何中心 → 索引最小
      let best = members[0], bestArms = -1, bestRank = -1, bestD = 1e9;
      let sumX = 0, sumY = 0, um = 0;
      for (const u of members) {
        const m = mask[u];
        const arms = (m & 1 ? 1 : 0) + (m & 2 ? 1 : 0) + (m & 4 ? 1 : 0) + (m & 8 ? 1 : 0);
        um |= m;
        sumX += u % GRID; sumY += (u / GRID) | 0;
      }
      const cx = sumX / members.length, cy = sumY / members.length;
      for (const u of members) {
        const m = mask[u];
        const arms = (m & 1 ? 1 : 0) + (m & 2 ? 1 : 0) + (m & 4 ? 1 : 0) + (m & 8 ? 1 : 0);
        const rk = roadRank(road[u]);
        const dd = Math.abs((u % GRID) - cx) + Math.abs(((u / GRID) | 0) - cy);
        if (arms > bestArms || (arms === bestArms && rk > bestRank) || (arms === bestArms && rk === bestRank && dd < bestD - 1e-6)) {
          best = u; bestArms = arms; bestRank = rk; bestD = dd;
        }
      }
      for (const u of members) { rep[u] = best; jmask[u] = um; }
      clusters.push({ rep: best, cells: members, mask: um });
    }
    // 红绿灯默认规则：每个路口簇只在其代表格上默认开启（signal=1）；玩家手动关闭的保留 signal=2；
    //   簇内任意一格（含旧代表）是关闭态（2）→ 新代表也是关闭态（代表格会随新并入/拆出的路口格变化，
    //   若不迁移，玩家关掉的路口会因为代表格换了一格而被重新打开）；
    //   非代表格 / 不再是路口（拆路/改型/并簇变化）的清除。
    const sgA = this.signal;
    for (const cl of clusters) {
      let closed = false;
      for (const u of cl.cells) if (sgA[u] === 2) closed = true;
      for (const u of cl.cells) {
        if (u === cl.rep) { if (closed) sgA[u] = 2; else if (sgA[u] === 0) sgA[u] = 1; }
        else if (sgA[u] !== 0) sgA[u] = 0;
      }
    }
    // 不在任何路口簇里的道路格（拆路/改型后的旧路口）清除信号状态
    for (let k = 0; k < ML.length; k++) {
      const i = ML[k];
      if (rep[i] < 0 && sgA[i] !== 0) sgA[i] = 0;
    }
    // 单行方向清理：道路被拆/改型后，单行方向若指向已没有路臂的方向 → 清为双向（避免“单行到死路”）
    const rdir = this.roadDir;
    const rlanes = this.roadLanes;
    for (let k = 0; k < this.ownedMapList.length; k++) {
      const i = this.ownedMapList[k];
      const d = rdir[i];
      if (d && (!mask[i] || !(mask[i] & d) || isTrackRoad(road[i]))) rdir[i] = 0;
      // 车道覆盖清理：道路被拆 → 清 0；改型后超过新类型上限 → 清 0（恢复默认）
      const ln = rlanes[i];
      if (ln) {
        const t = road[i];
        const def = t ? ROAD_DEF[t] : null;
        if (!def || def.track || ln > Math.min(8, (def.lanes || 2) + 2)) rlanes[i] = 0;
      }
    }
    // 渲染用“显示等级”：路口按相连道路里最高等级显示（干道穿过支路十字口时不断开、不变窄）
    const disp = this.roadDisp;
    for (let k = 0; k < this.ownedMapList.length; k++) {
      const i = this.ownedMapList[k];
      const m = mask[i];
      if (dualOf(i)) {
        if (!owns[i]) { disp[i] = 0; this.roadRender[i] = 0; continue; }
        disp[i] = road[i] || this.over[i];
        this.roadRender[i] = (this.overAxis[i] | 0) === 0 ? 1 : 2;
        continue;
      }
      if (!m || !owns[i]) { disp[i] = 0; if (!m) this.roadRender[i] = 0; continue; }
      let d = road[i], dR = roadRank(d);
      if (!isTrackRoad(road[i])) {
        const up2 = (j) => { const t = road[j]; if (t && !isTrackRoad(t)) { const r = roadRank(t); if (r > dR) { dR = r; d = t; } } };
        if (m & 1) up2(i - GRID);
        if (m & 2) up2(i + 1);
        if (m & 4) up2(i + GRID);
        if (m & 8) up2(i - 1);
      }
      disp[i] = d;
      this.roadRender[i] = m === 2 || m === 8 ? 1 : m === 1 || m === 4 ? 2 : m === 15 ? 4 : 3;
    }
    // ---- 道路纵断面 / 削填 / 隧道：路网或地形变化后重算（放在最后，依赖上面的 owns/road 状态）----
    buildRoadGrade(this);
    this._gradeDirty = false;
  }

  /**
   * 城市出入口（连接口）判定：某道路格是否位于“已购范围边界 + 有道路通到该边界之外”？
   *   - 四侧：N（y=0 或上方邻格不属于已拥有范围）、S（y=已购范围下边界）、E（右边界）、W（左边界）
   *   - 只有道路格（road[i]≠0）且方向上有连接（道路延伸方向指向边界）才算一个可用连接口。
   * 返回该连接口所在侧的小写字母索引（0=N,1=S,2=E,3=W；-1=不是连接口）—— 供 _rebuildGraph 使用。
   */
  _connSides(i, owns) {
    const x = i % GRID, y = (i / GRID) | 0;
    let sides = 0;
    if (y === 0 || !owns[i - GRID]) sides |= 1;         // N
    if (y === GRID - 1 || !owns[i + GRID]) sides |= 2;  // S
    if (x === GRID - 1 || !owns[i + 1]) sides |= 4;     // E
    if (x === 0 || !owns[i - 1]) sides |= 8;            // W
    return sides;
  }

  /**
   * 重新计算连接口：遍历已拥有道路，凡位于“已购边界”且道路包含“指向边界外侧的驶出方向”的格 = 城市出入口。
   * 规则与天际线一致：道路修到已购边界（边界上的道路格）即形成城市出入口；
   *   方向优先级 N（上边界）→ S（下边界）→ E（右边界）→ W（左边界）。
   * 返回数组元素：{ cell, x, y, side, dirx, dirz }（dirx/dirz = 朝城市外的单位方向）
   */
  _rebuildConnections() {
    const owns = this._ownedMapMask || (this._ownedMapMask = new Uint8Array(N));
    const road = this.road, mask = this.roadMask;
    const conn = [];
    const maskArr = this._connMask;
    const ML = this.ownedMapList || [];
    for (let k = 0; k < ML.length; k++) maskArr[ML[k]] = 0;
    for (let k = 0; k < ML.length; k++) {
      const i = ML[k];
      if (!road[i] || isTrackRoad(road[i]) || !owns[i]) continue;
      const x = i % GRID, y = (i / GRID) | 0;
      const sides = this._connSides(i, owns);
      if (!sides) continue; // 不是已购范围边界上的道路 → 不是出入口
      // 道路延伸到边界（边界上的道路格）即形成连接口；一个格同属两侧时按 N→S→E→W 取首个方向
      maskArr[i] = 1;
      let side = '', dirx = 0, dirz = 0;
      if (sides & 1) { side = 'N'; dirz = -1; }
      else if (sides & 2) { side = 'S'; dirz = 1; }
      else if (sides & 4) { side = 'E'; dirx = 1; }
      else { side = 'W'; dirx = -1; }
      conn.push({ cell: i, x, y, side, dirx, dirz, sides });
    }
    this.connections = conn;
    this._connList = conn;
    // 连接口变化事件（新接入/断开时给玩家提示，像天际线里接到外部城市）
    {
      const SIDE_TXT = { N: '北', S: '南', E: '东', W: '西' };
      if (this._connInited) {
        const prevN = this._lastConnCount || 0;
        if (conn.length > prevN) {
          const added = [];
          const prevCells = this._connPrevCells || new Set();
          for (const cn of conn) if (!prevCells.has(cn.cell)) added.push(`${SIDE_TXT[cn.side] || ''}侧(${cn.x},${cn.y})`);
          this.events.push({ type: 'connection', title: '新的城市连接口已建立', text: `与新的外部城市接通：${added.join('、') || '边界道路'} · 外来人口与车流可从连接口进出（共 ${conn.length} 个连接口）`, day: Math.floor(this.day) });
        } else if (conn.length < prevN) {
          this.events.push({ type: 'connection', title: '城市连接口减少', text: `当前剩 ${conn.length} 个连接口${conn.length === 0 ? '：城市与外界隔绝，将没有外来人口/车流' : ''}`, day: Math.floor(this.day) });
        }
      }
      this._connPrevCells = new Set(conn.map((q) => q.cell));
      this._lastConnCount = conn.length;
      this._connInited = true;
    }
    let cs = conn.length * 977;
    for (let k = 0; k < conn.length; k++) cs = (cs * 31 + conn[k].cell * 7 + conn[k].dirx * 131 + conn[k].dirz * 17) | 0;
    this._connSig = cs;
  }

  /** 当前连接口数量（供 UI / 测试） */
  connectionCount() { return this.connections ? this.connections.length : 0; }
  /** 某格是否是连接口 */
  isConnection(cell) { return !!(this._connMask && this._connMask[cell]); }

  /** 该模拟格是否位于“已拥有范围”的边缘（外侧 4 邻中有一个不属于已拥有范围，或贴着世界边缘） */
  _edgeCell(i, owns) {
    const x = i % GRID, y = (i / GRID) | 0;
    if (x === 0 || y === 0 || x === GRID - 1 || y === GRID - 1) return true;
    if (!owns[i - 1] || !owns[i + 1] || !owns[i - GRID] || !owns[i + GRID]) return true;
    return false;
  }

  /** 车道覆盖对通行容量的折算：两格都取「有效车道 / 类型默认车道」的较小值（1 = 不变） */
  _laneCapFactor(i, j) {
    const L = this.roadLanes;
    if (!L) return 1;
    let f = 1;
    for (const c of [i, j]) {
      const o = L[c];
      const t = this.road[c];
      const d = t ? ROAD_DEF[t] : null;
      if (!d || !(d.lanes > 0)) continue;
      // 两格各自「有效车道 / 类型默认车道」相乘：4 车道覆盖在 2 车道支路上 → 2 倍容量
      f *= o ? (o / d.lanes) : 1;
    }
    return Math.max(0.25, Math.min(4, f));
  }

  /**
   * 单行规则：从 a 格驶向相邻的 b 格是否允许（K2 风格：单行只约束「驶出格」，不要求驶入格也同向）。
   *   · 单行格（roadDir≠0）只允许沿它的方向驶出：dir[a] && dir[a] !== d → 禁
   *   · 单行格可以被从任意方向驶入（路口 / 对向单行汇入 → 允许）
   *   注意：旧实现要求「两格都同向」会把路口接入 / 两条单行衔接都掐断。
   */
  _canTravel(a, b) {
    const dir = this.roadDir;
    if (a >= N || b >= N) return true; // 跨线桥面节点无单行/车道覆盖
    if (!dir || !dir[a]) return true;
    const d = b === a + 1 ? 2 : b === a + GRID ? 4 : b === a - 1 ? 8 : b === a - GRID ? 1 : 0;
    if (!d) return true;
    return dir[a] === d;
  }

  _rebuildGraph() {
    this.dirty.graph = false;
    this._rebuildRoadMasks();
    const owns = this._ownedMapMask;
    const road = this.road, mask = this.roadMask;
    const over = this.over, overElev = this.overElev, overAxis = this.overAxis, omask = this.overMask;
    const ML = this.ownedMapList;
    const NN = N * 2;
    const dualOf = (i) => over[i] > 0;
    // 节点编号：0..N-1 = 地面/高架节点（cell）；N..2N-1 = 跨线桥面节点（N + cell）
    const typeOfNode = (nid) => (nid >= N ? over[nid - N] : road[nid]);
    let cells = 0, overCells = 0;
    for (let k = 0; k < ML.length; k++) {
      const i = ML[k];
      if (road[i] && !isTrackRoad(road[i])) cells++;
      if (dualOf(i)) overCells++;
    }
    // ---- 收集边（先入 JS 数组再转 TypedArray：边数 ≤ ~2×(N + overCells)）----
    const eA = [], eB = [], eTime = [], eCap = [], eType = [];
    const deg = new Uint8Array(NN);
    const sigAt = (i, j) => (this.signal[i] === 1 || (this.juncRep && this.juncRep[i] >= 0 && this.signal[this.juncRep[i]] === 1) || this.signal[j] === 1 || (this.juncRep && this.juncRep[j] >= 0 && this.signal[this.juncRep[j]] === 1));
    const pushEdge = (a, b, ta, tb, sigHere, lanesF) => {
      eA.push(a); eB.push(b);
      eTime.push(Math.min(ROAD_DEF[ta].time, ROAD_DEF[tb].time) + (sigHere ? SIGNAL.waitMin : 0));
      eCap.push(Math.min(ROAD_DEF[ta].cap, ROAD_DEF[tb].cap) * (sigHere ? SIGNAL.capMul : 1) * lanesF);
      eType.push(Math.min(ta, tb));
      deg[a]++; deg[b]++;
    };
    // 该邻格在「该方向」上是否属于普通路面（不是双层格的桥面层）——桥面层单独用 over 节点连边
    const nbrIsOver = (j, axis) => dualOf(j) && (overAxis[j] | 0) === axis;
    for (let q = 0; q < ML.length; q++) {
      const i = ML[q];
      const ra = road[i];
      if (!ra || isTrackRoad(ra)) continue;
      const x = i % GRID, y = (i / GRID) | 0;
      const m = mask[i];
      if ((m & 2) && x < GRID - 1 && road[i + 1] && !isTrackRoad(road[i + 1]) && !nbrIsOver(i + 1, 0)) {
        const j = i + 1, rb = road[j];
        pushEdge(i, j, ra, rb, sigAt(i, j), this._laneCapFactor(i, j));
      }
      if ((m & 4) && y < GRID - 1 && road[i + GRID] && !isTrackRoad(road[i + GRID]) && !nbrIsOver(i + GRID, 1)) {
        const j = i + GRID, rb = road[j];
        pushEdge(i, j, ra, rb, sigAt(i, j), this._laneCapFactor(i, j));
      }
    }
    // 桥面层边：沿桥面轴连到「桥面节点（同高度）」或「高架节点（高度差 ≤ 1 级）」；无红绿灯、无单行/车道覆盖
    for (let q = 0; q < ML.length; q++) {
      const i = ML[q];
      if (!dualOf(i)) continue;
      const x = i % GRID, y = (i / GRID) | 0;
      const om = omask[i];
      const ta = over[i];
      const oe = overElev[i] | 0;
      const linkSide = (j, dirBit, oppBit) => {
        if (!(om & dirBit)) return;
        if (dualOf(j) && (overAxis[j] | 0) === (overAxis[i] | 0) && (omask[j] & oppBit) && (overElev[j] | 0) === oe) {
          pushEdge(N + i, N + j, ta, over[j], false, 1);
        } else if (!dualOf(j) && road[j] && !isTrackRoad(road[j]) && Math.abs((this.roadElev[j] | 0) - oe) <= 1) {
          pushEdge(N + i, j, ta, road[j], false, 1);
        }
      };
      if (x < GRID - 1) linkSide(i + 1, 2, 8);
      if (y < GRID - 1) linkSide(i + GRID, 4, 1);
      if (x > 0) linkSide(i - 1, 8, 2);
      if (y > 0) linkSide(i - GRID, 1, 4);
    }
    const ec = eA.length;
    const off = new Int32Array(NN + 1);
    for (let i = 0; i < NN; i++) off[i + 1] = off[i] + deg[i];
    const adjE = new Int32Array(ec * 2);
    const adjN = new Int32Array(ec * 2);
    const cur = new Int32Array(NN);
    for (let e = 0; e < ec; e++) {
      const a = eA[e], b = eB[e];
      adjE[off[a] + cur[a]] = e; adjN[off[a] + cur[a]] = b; cur[a]++;
      adjE[off[b] + cur[b]] = e; adjN[off[b] + cur[b]] = a; cur[b]++;
    }
    this.edge = { eA: Int32Array.from(eA), eB: Int32Array.from(eB), eTime: Float32Array.from(eTime), eCap: Float32Array.from(eCap), eType: Uint8Array.from(eType), eCount: ec, off, adjE, adjN, deg };
    this.network.cells = cells + overCells;
    this.network.edges = ec;
    this.network.length = cells + overCells;
    // 已购范围里的道路格列表（拥堵封顶 / 行程时间系数 / 预算维护等只扫这些格，避免遍历 6.5 万格）
    {
      const rc = [];
      for (let k = 0; k < ML.length; k++) { const i = ML[k]; if (road[i]) rc.push(i); }
      this._roadCells = rc;
    }

    // 外部连接口（城市出入口）：必须在“已购边界”且有道路通到边界；没有连接就没有人/车进出
    this._rebuildConnections();
    const connMask = this._connMask;

    // 连通分量（BFS，按节点）：border = 该分量是否包含至少一个外部连接口（能对外通勤/进出）
    const comp = this._comp;
    comp.fill(-1, 0, NN);
    const q = this._queue;
    let nc = 0;
    const compList = [];
    const bfs = (start) => {
      let qh = 0, qt = 0;
      q[qt++] = start; comp[start] = nc;
      let size = 0, border = false;
      while (qh < qt) {
        const u = q[qh++];
        size++;
        if (connMask[u >= N ? u - N : u]) border = true;
        for (let p = off[u]; p < off[u + 1]; p++) {
          const v = adjN[p];
          if (comp[v] === -1) { comp[v] = nc; q[qt++] = v; }
        }
      }
      compList.push({ id: nc, size, border });
      nc++;
    };
    for (let kk = 0; kk < ML.length; kk++) {
      const i = ML[kk];
      if (road[i] && !isTrackRoad(road[i]) && comp[i] === -1) bfs(i);
      if (dualOf(i) && comp[N + i] === -1) bfs(N + i);
    }
    this.network.comps = nc;
    this.network.compList = compList;

    // 连接口多源 Dijkstra：每个节点到最近“外部连接口”的自由流时间 + 下一跳
    const distB = this._distBorder;
    const nextE = this._nextEdge;
    distB.fill(Infinity, 0, NN);
    nextE.fill(-1, 0, NN);
    const heap = this._heap;
    heap.clear();
    for (let kk = 0; kk < ML.length; kk++) {
      const i = ML[kk];
      if (!road[i] || isTrackRoad(road[i]) || !owns[i]) continue;
      if (connMask[i]) {
        distB[i] = 0;
        heap.push(0, i);
      }
    }
    while (heap.n > 0) {
      const u = heap.pop();
      const key = heap.lastKey;
      if (key > distB[u]) continue;
      for (let p = off[u]; p < off[u + 1]; p++) {
        const v = adjN[p];
        const e = adjE[p];
        if (!this._canTravel(v, u)) continue; // 单行道：从 v 驶向 u 才可用于“驶向连接口”
        const nd = key + eTime[e];
        if (nd < distB[v]) {
          distB[v] = nd;
          nextE[v] = e;
          heap.push(nd, v);
        }
      }
    }
    if (this._edgeFlow.length !== ec) {
      this._edgeFlow = new Float32Array(ec);
      this._hasFlow = false;
    }
    // 车道有向图（车辆寻路用）：与路网图同步重建；路网/设施变化会改变签名，车辆系统据此刷新候选池
    buildLaneGraph(this);
    let ms = (ec * 131 + this.network.cells * 7) | 0;
    for (let k = 0; k < ML.length; k++) {
      const i = ML[k];
      if (road[i]) ms = (ms * 31 + i + road[i] * 17 + (this.roadElev ? this.roadElev[i] * 131 : 0) + (this.roadDir ? this.roadDir[i] * 71 : 0) + (this.roadLanes ? this.roadLanes[i] * 43 : 0) + (this.signal[i] * 53)) | 0;
      if (dualOf(i)) ms = (ms * 31 + i * 7 + over[i] * 29 + overElev[i] * 113 + overAxis[i] * 61) | 0;
    }
    for (let k = 0; k < this.facilities.length; k++) { const f = this.facilities[k]; ms = (ms * 31 + f.type * 131 + f.x * 17 + f.y + ((f.lv | 0) || 1) * 997) | 0; }
    this._roadMetaSigVal = ms;
    this._activeDirty = true;
  }

  // =====================================================================
  // 覆盖场（服务 / 污染）
  // =====================================================================
  /** 申请下一 tick 重建覆盖场（修路/拆路/区域变化后调用） */
  markCoverageDirty() { this.dirty.coverage = true; }

  /**
   * 道路修建后同步纵断面，并对「新变成隧道」的格补收隧道造价（GRADE.tunnelCost / 格）。
   * 返回 { tunnels: 新增隧道格数, cost: 追加费用 }。
   * 由 App 在修路提交后调用（需先确保 _rebuildRoadMasks 已跑过 → 这里直接重算一次纵断面）。
   */
  settleRoadGrade() {
    const before = this._tunnelSeen ? this._tunnelSeen : (this._tunnelSeen = new Uint8Array(N));
    let prevTun = 0;
    const L = this.ownedMapList || [];
    // 记录上一次的隧道集合（_tunnelSeen 里 1 = 上一次已是隧道）
    for (let k = 0; k < L.length; k++) { const i = L[k]; if (before[i]) prevTun++; }
    buildRoadGrade(this);
    let added = 0;
    const tun = this.roadTunnel;
    for (let k = 0; k < L.length; k++) {
      const i = L[k];
      if (tun[i] && !before[i]) added++;
      before[i] = tun[i] ? 1 : 0;
    }
    let cost = 0;
    if (added > 0) {
      cost = added * GRADE.tunnelCost;
      if (!this.freeMode) this.money -= cost;
    }
    return { tunnels: added, cost };
  }

  _rebuildCoverage() {
    this.dirty.coverage = false;
    for (const k of COV_KEYS) this.cov[k].fill(0);
    const pol = this.pollution;
    pol.fill(0);
    for (const f of this.facilities) {
      const def = FAC_DEF[f.type];
      if (!facilityConnected(this, f)) continue; // 未接路设施不工作：不产生污染
      const fst = facStat(def, facLvOf(f));
      if (!fst.pollution) continue;
      const cx = f.x + (def.size - 1) / 2;
      const cy = f.y + (def.size - 1) / 2;
      const rad = (def.pollutionRadius || (def.key === 'POWER' ? 13 : 6.5)) * (1 + 0.1 * (fst.lv - 1));
      const x0 = Math.max(0, Math.floor(cx - rad)), x1 = Math.min(GRID - 1, Math.ceil(cx + rad));
      const y0 = Math.max(0, Math.floor(cy - rad)), y1 = Math.min(GRID - 1, Math.ceil(cy + rad));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const d = Math.hypot(x - cx, y - cy);
          if (d >= rad) continue;
          const v = fst.pollution * Math.pow(1 - d / rad, 1.7);
          const i = y * GRID + x;
          if (v > pol[i]) pol[i] = v;
        }
      }
    }
    { const L = this.ownedMapList; for (let k = 0; k < L.length; k++) {
      const i = L[k];
      const a = this._anchorInMap(i);
      if (a >= 0 && this.zone[a] === Z_I) pol[i] = Math.min(100, pol[i] + 5 + 3.5 * this.bldLvl[a]);
    } }

    // 服务覆盖：从每个设施做多源 BFS，覆盖强度随曼哈顿距离衰减
    const distTmp = this._covDist || (this._covDist = new Int16Array(N));
    for (const f of this.facilities) {
      const def = FAC_DEF[f.type];
      if (!def.cov || def.cov === 'power' || def.cov === 'water') continue;
      if (!facilityConnected(this, f)) continue; // 未接路设施不工作：不提供覆盖
      const field = this.cov[def.cov];
      const rad = facStat(def, facLvOf(f)).radius;
      const s = def.size;
      distTmp.fill(-1);
      const bfsQ = [];
      for (let dy = 0; dy < s; dy++) for (let dx = 0; dx < s; dx++) {
        const u = (f.y + dy) * GRID + (f.x + dx);
        distTmp[u] = 0;
        bfsQ.push(u);
      }
      let qh = 0;
      const additive = def.cov === 'park' || def.cov === 'leisure' || def.cov === 'edu' || def.cov === 'clean'
        || def.cov === 'bus' || def.cov === 'metro' || def.cov === 'rail' || def.cov === 'air' || def.cov === 'sea';
      const capVal = additive ? (def.cov === 'park' ? 1 : 0.8) : 1;
      while (qh < bfsQ.length) {
        const u = bfsQ[qh++];
        const du = distTmp[u];
        const val = Math.max(0, 1 - Math.pow(du / (rad + 0.5), 1.6));
        if (additive) {
          // 同类别多个设施可叠加：公园满覆盖 1.0、休闲/高教/环保满覆盖 0.8，总量封顶 1
          const add = val * capVal;
          if (add > 0) field[u] = Math.min(1, field[u] + add * 0.75);
        } else if (val > field[u]) field[u] = val;
        if (du >= rad) continue;
        const ux = u % GRID, uy = (u / GRID) | 0;
        if (ux > 0) { const v = u - 1; if (distTmp[v] < 0) { distTmp[v] = du + 1; bfsQ.push(v); } }
        if (ux < GRID - 1) { const v = u + 1; if (distTmp[v] < 0) { distTmp[v] = du + 1; bfsQ.push(v); } }
        if (uy > 0) { const v = u - GRID; if (distTmp[v] < 0) { distTmp[v] = du + 1; bfsQ.push(v); } }
        if (uy < GRID - 1) { const v = u + GRID; if (distTmp[v] < 0) { distTmp[v] = du + 1; bfsQ.push(v); } }
      }
    }
    // 电 / 水：参考《城市：天际线 2》—— 电网 / 水网沿道路传输（可通行地面道路 = 管网）
    //   · 道路的 4 邻接连通分量 = 一个网络；设施（接路）把容量注入它旁边那条路所属的网络；
    //   · 网络的容量 > 0 → 该网络的道路格及其紧邻的临街地块覆盖为 1（没有半径概念）；
    //   · 不同网络互不联通：修路把它们连起来 → 网络合并、容量互补；拆路/改高架/改轨道 → 网络断开、覆盖消失；
    //   · 容量不足不再看全局，而是按网络：城市某片只有一个电厂而负载超了 → 该网络限电，其它网络不受影响。
    //   utilityNetworks() 同时把每网络的 cap/dem/eff 存进 this._utilNet（_computeUtilityEff 用）。
    const un = utilityNetworks(this);
    this._utilNet = un;
    for (const kind of ['power', 'water']) {
      const srcCov = un[kind].cov, dstCov = this.cov[kind];
      for (let i = 0; i < N; i++) if (srcCov[i]) dstCov[i] = 1;
    }

    // 设施噪声源：电厂/污水厂最吵、垃圾厂居中、其他设施轻微
    const nf = this.noiseFac;
    nf.fill(0);
    for (const f of this.facilities) {
      const def = FAC_DEF[f.type];
      if (!facilityConnected(this, f)) continue; // 未接路设施不工作：不产生噪声
      const lvF = facLvOf(f);
      const lvl = (def.key === 'POWER' ? 0.8 : def.key === 'AIRPORT' ? 0.5 : def.key === 'TREATMENT' ? 0.55 : def.key === 'TRASH' ? 0.45
        : def.key === 'PORT' ? 0.35 : def.key === 'TRAIN_STATION' ? 0.3 : def.key === 'METRO_STATION' ? 0.2
        : def.key === 'BUS_DEPOT' ? 0.25 : (def.key === 'CLEANPOWER' || def.key === 'WATER' || def.key === 'RECYCLE') ? 0.18 : 0.12) * FAC_LV_MUL.noise[lvF];
      const rad = (def.key === 'POWER' ? 9 : def.key === 'AIRPORT' ? 11 : def.key === 'PORT' ? 7 : 5.5) * (1 + 0.12 * (lvF - 1));
      const cx = f.x + (def.size - 1) / 2;
      const cy = f.y + (def.size - 1) / 2;
      for (let y = Math.max(0, Math.floor(cy - rad)); y <= Math.min(GRID - 1, Math.ceil(cy + rad)); y++) {
        for (let x = Math.max(0, Math.floor(cx - rad)); x <= Math.min(GRID - 1, Math.ceil(cx + rad)); x++) {
          const d = Math.hypot(x - cx, y - cy);
          if (d >= rad) continue;
          const v = lvl * Math.pow(1 - d / rad, 1.5);
          const i = y * GRID + x;
          if (v > nf[i]) nf[i] = v;
        }
      }
    }
  }

  /** 3x3 取最大（避免格点对齐锯齿） */
  _covAt(field, i) {
    const x = i % GRID;
    const y = (i / GRID) | 0;
    let m = field[i];
    if (x > 0) m = Math.max(m, field[i - 1]);
    if (x < GRID - 1) m = Math.max(m, field[i + 1]);
    if (y > 0) m = Math.max(m, field[i - GRID]);
    if (y < GRID - 1) m = Math.max(m, field[i + GRID]);
    if (x > 0 && y > 0) m = Math.max(m, field[i - GRID - 1]);
    if (x < GRID - 1 && y > 0) m = Math.max(m, field[i - GRID + 1]);
    if (x > 0 && y < GRID - 1) m = Math.max(m, field[i + GRID - 1]);
    if (x < GRID - 1 && y < GRID - 1) m = Math.max(m, field[i + GRID + 1]);
    return m;
  }

  // =====================================================================
  // 派生场：可达性 / 噪声 / 服务 / 地价
  // =====================================================================
  /**
   * 可达性/交通因子/噪声场：按预算分片（大城 1.1 万~6.5 万格要 10~30ms，一帧全做会卡）。
   * 传 budgetMs（>0）时每次只处理一段并在未完成时返回 false；不传或 budget<=0 时一次跑完（测试/同步路径）。
   * 分片只影响「那一天」在几帧里完成，结果与一次跑完逐位一致（读入的场在分片期间不会变化，见 _runTick 顺序）。
   */
  _deriveAccess(budgetMs = 0) {
    // budgetMs > 0：按时间预算分片（未完成返回 false，下次从 _daCursor 继续）；<= 0：一次跑完
    const road = this.road;
    const access = this.access;
    const tf = this.trafficFactor;
    const noise = this.noise;
    const con = this.congestion;
    const nf = this.noiseFac;
    const distB = this._distBorder;
    const deg = this.edge.deg;
    // 噪声“源格”：设施噪声 + 工业建筑（先扫一遍，避免每格判断邻居时重复查 bldLvl）
    const src = this._noiseSrc || (this._noiseSrc = new Float32Array(N));
    src.set(nf);
    const ML = this.ownedMapList;
    for (let k = 0; k < ML.length; k++) {
      const i = ML[k];
      const a = this._anchorInMap(i);
      if (a >= 0 && this.zone[a] === Z_I) {
        const v = 0.16 + 0.07 * this.bldLvl[a];
        if (v > src[i]) src[i] = v;
      }
    }
    const t0 = budgetMs > 0 ? perfNow() : 0;
    let k0 = budgetMs > 0 && this._daCursor > 0 ? this._daCursor : 0;
    for (let k = k0; k < ML.length; k++) {
      if (budgetMs > 0 && (k & 511) === 511 && perfNow() - t0 > budgetMs) { this._daCursor = k; return false; }
      const i = ML[k];
      const x = i % GRID;
      const y = (i / GRID) | 0;
      if (this.terrain[i] === 2) { access[i] = 0; tf[i] = 0; noise[i] = 0; continue; }
      let nDeg = 0, best = 0;
      let n = 0;
      // 道路噪声权重按等级序：小巷/步行街安静、干道较吵、快速路/高速最吵
      const noiseAdd = (id) => { const k = roadRank(id); return k >= 7 ? 0.32 : k >= 4 ? 0.16 : 0.04; };
      const nchk = (j) => {
        const r = road[j];
        if (!r || isTrackRoad(r)) return;
        nDeg++;
        const k = roadRank(r);
        if (k > best) best = k;
        n = Math.max(n, 0.05 + 0.25 * Math.min(1, con[j]) + noiseAdd(r));
      };
      if (x > 0 && road[i - 1]) nchk(i - 1);
      if (x < GRID - 1 && road[i + 1]) nchk(i + 1);
      if (y > 0 && road[i - GRID]) nchk(i - GRID);
      if (y < GRID - 1 && road[i + GRID]) nchk(i + GRID);
      // 周边 8 格噪声源按距离衰减叠加（设施 / 工业建筑）
      let srcN = src[i];
      if (x > 0) srcN = Math.max(srcN, src[i - 1] * 0.6);
      if (x < GRID - 1) srcN = Math.max(srcN, src[i + 1] * 0.6);
      if (y > 0) srcN = Math.max(srcN, src[i - GRID] * 0.6);
      if (y < GRID - 1) srcN = Math.max(srcN, src[i + GRID] * 0.6);
      if (x > 0 && y > 0) srcN = Math.max(srcN, src[i - GRID - 1] * 0.35);
      if (x < GRID - 1 && y > 0) srcN = Math.max(srcN, src[i - GRID + 1] * 0.35);
      if (x > 0 && y < GRID - 1) srcN = Math.max(srcN, src[i + GRID - 1] * 0.35);
      if (x < GRID - 1 && y < GRID - 1) srcN = Math.max(srcN, src[i + GRID + 1] * 0.35);
      if (road[i] && !isTrackRoad(road[i])) {
        const r = road[i];
        const rk = roadRank(r);
        // 道路自身的可达性/通行因子/噪声：快速路与高速相同（0.72），干道与次干道较高，小巷/步行街低
        let a = rk >= 6 ? 0.72 : rk >= 4 ? 0.74 : rk >= 3 ? 0.66 : 0.58;
        if (deg[i] >= 3) a += 0.06;
        access[i] = Math.min(1, a);
        tf[i] = Math.min(1, a + 0.1);
        const ownNoise = rk >= 7 ? 0.34 : rk >= 4 ? 0.18 : rk >= 3 ? 0.10 : 0.04;
        const env = this._roadEnv ? this._roadEnv(r) : null; // 林荫大道/步行街的环境加成在后续 derive 里处理
        void env;
        noise[i] = Math.min(1, Math.max(0.06 + 0.25 * Math.min(1, con[i]) + ownNoise, srcN));
        continue;
      }
      if (road[i] && isTrackRoad(road[i])) {
        // 轨道格：不提供汽车可达性，噪声很低（独立路权）
        access[i] = 0.3;
        tf[i] = 0.3;
        noise[i] = Math.min(1, 0.04);
        continue;
      }
      noise[i] = Math.min(1, Math.max(n, srcN));
      if (nDeg === 0) {
        access[i] = 0.04;
        tf[i] = 0;
        continue;
      }
      let a = best <= 2 ? 0.62 : 0.8;
      if (nDeg >= 2) a += 0.08;
      if (nDeg >= 3) a += 0.04;
      if (best <= 2 && nDeg === 1) a -= 0.16; // 断头路尽端
      access[i] = Math.min(1, a);
      let tfc = access[i];
      const adj = this._adjRoadCell(i);
      if (adj >= 0) {
        const d = distB[adj];
        if (d < Infinity) tfc = Math.min(1, tfc + 0.1 * Math.max(0, 1 - d / 22));
      }
      tf[i] = Math.min(1, Math.max(0, tfc));
    }
    this._daCursor = -1;
    return true;
  }

  /** 某格相邻的“林荫大道 / 步行街”环境加成（0..1）：给地价与商业升级提供正反馈 */
  _roadAmbience(i) {
    const x = i % GRID, y = (i / GRID) | 0;
    let av = 0, ped = 0;
    const chk = (j) => {
      const t = this.road[j];
      if (!t) return;
      const d = ROAD_DEF[t];
      if (!d) return;
      if (d.landmark) av = 1;
      if (d.pedestrian) ped = 1;
    };
    if (x > 0) chk(i - 1);
    if (x < GRID - 1) chk(i + 1);
    if (y > 0) chk(i - GRID);
    if (y < GRID - 1) chk(i + GRID);
    return av + ped;
  }

  /**
   * 服务覆盖/地价/污染场：大城 6.5 万格要 30~40ms → 按预算分片（budgetMs>0 时未完成返回 false，下次从游标继续）。
   * 分片期间读入的 cov/util/zone 场不会变化（_runTick 顺序保证），结果与一次跑完一致。
   */
  _deriveServiceAndValue(budgetMs = 0) {
    const cov = this.cov;
    const util = this.util;
    const service = this.service;
    const lv = this.landValue;
    const pol = this.pollution;
    const pin = this.pollutionIn;
    const access = this.access;
    const noise = this.noise;
    const zone = this.zone;
    // 政策：免费医疗（医疗覆盖 +15%） / 教育普及（教育覆盖 +20%） / 旅游推广（地价 +4）
    const pfx = this._polFx || this._syncPolicies();
    // 部门预算：消防（覆盖类）按拨款倍率折算；其余容量类已在 _computeUtilityEff 里进 eff
    const budFx = this.budget ? (this.budget.fire || 1) : 1;
    const ePower = util.power.eff, eWater = util.water.eff, eTrash = util.trash.eff, eHealth = util.health.eff,
      ePolice = util.police.eff, eFire = util.fire.eff * budgetEffect(budFx), eSchool = util.school.eff;
    const cP = cov.park;
    const cClean0 = cov.clean, cLeisure0 = cov.leisure, cEdu0 = cov.edu;
    const ML = this.ownedMapList;
    const t0d = budgetMs > 0 ? perfNow() : 0;
    const kStart = budgetMs > 0 && this._dsCursor > 0 ? this._dsCursor : 0;
    for (let k = kStart; k < ML.length; k++) {
      if (budgetMs > 0 && (k & 511) === 511 && perfNow() - t0d > budgetMs) { this._dsCursor = k; return false; }
      const i = ML[k];
      const x = i % GRID;
      const y = (i / GRID) | 0;
      const cClean = this._covAt(cClean0, i);
      const cLeisure = this._covAt(cLeisure0, i);
      const cEdu = this._covAt(cEdu0, i);
      let p = pol[i] * 0.36;
      if (x > 0) p += pol[i - 1] * 0.1;
      if (x < GRID - 1) p += pol[i + 1] * 0.1;
      if (y > 0) p += pol[i - GRID] * 0.1;
      if (y < GRID - 1) p += pol[i + GRID] * 0.1;
      if (x > 0 && y > 0) p += pol[i - GRID - 1] * 0.06;
      if (x < GRID - 1 && y > 0) p += pol[i - GRID + 1] * 0.06;
      if (x > 0 && y < GRID - 1) p += pol[i + GRID - 1] * 0.06;
      if (x < GRID - 1 && y < GRID - 1) p += pol[i + GRID + 1] * 0.06;
      // 污水处理厂/环保覆盖：把吸入污染压低（生态修复）
      const eco = 1 - 0.55 * cClean;
      pin[i] = Math.min(1, Math.max(0, (p / 55) * eco));

      // 电 / 水：按「该格所属网络」的独立效率（K2 局部瓶颈）：网络容量不足只影响该网络的格
      const un = this._utilNet;
      let ePw = ePower, eWt = eWater;
      if (un) {
        const rn = un.roadNet;
        // 该模拟格若有道路 → 取该道路网络；否则找相邻携带管网道路的网络（临街地块）
        let n = rn[i];
        if (n < 0) {
          const ix = i % GRID, iy = (i / GRID) | 0;
          if (ix > 0 && rn[i - 1] >= 0) n = rn[i - 1];
          else if (ix < GRID - 1 && rn[i + 1] >= 0) n = rn[i + 1];
          else if (iy > 0 && rn[i - GRID] >= 0) n = rn[i - GRID];
          else if (iy < GRID - 1 && rn[i + GRID] >= 0) n = rn[i + GRID];
        }
        if (n >= 0) {
          const pe = un.power.effOf[n], we = un.water.effOf[n];
          // 全局平均效率与网络效率取小者：既保留「全局缺电」也体现「局部瓶颈」（网络无容量的格直接 0）
          ePw = Math.min(ePw, pe === undefined ? 1 : pe);
          eWt = Math.min(eWt, we === undefined ? 1 : we);
          if (!(un.power.capOf[n] > 0)) ePw = 0;
          if (!(un.water.capOf[n] > 0)) eWt = 0;
        } else {
          // 不在任何网络（无道路连接）→ 无电无水覆盖
          if (un.count > 0) { ePw = 0; eWt = 0; }
        }
      }
      const cPower = (cov.power[i] > 0 ? 1 : 0) * ePw;
      const cWater = (cov.water[i] > 0 ? 1 : 0) * eWt;
      const cTrash = this._covAt(cov.trash, i) * eTrash;
      const cHealth = this._covAt(cov.health, i) * eHealth * pfx.healthEff;
      const cPolice = this._covAt(cov.police, i) * ePolice;
      const cFire = this._covAt(cov.fire, i) * eFire;
      const cSchool = this._covAt(cov.school, i) * eSchool * pfx.eduEff;
      const cPark = this._covAt(cP, i);
      const z = this.zoneAtMap(i);
      let s;
      if (z === Z_R) {
        s = 0.22 * cPower + 0.17 * cWater + 0.12 * cHealth + 0.09 * cSchool + 0.09 * Math.min(cPolice, cFire) + 0.07 * cTrash
          + 0.09 * cPark + 0.07 * cLeisure + 0.05 * cEdu + 0.03 * cClean;
      } else if (z === Z_C) {
        s = 0.22 * cPower + 0.16 * cWater + 0.12 * cPolice + 0.1 * cFire + 0.09 * cTrash + 0.08 * cSchool + 0.03 * cHealth
          + 0.05 * cPark + 0.09 * cLeisure + 0.04 * cEdu + 0.02 * cClean;
      } else if (z === Z_I) {
        s = 0.3 * cPower + 0.22 * cWater + 0.17 * cTrash + 0.09 * cFire + 0.09 * cPolice + 0.05 * cEdu + 0.08 * cClean;
      } else {
        s = 0.22 * cPower + 0.22 * cWater + 0.12 * cHealth + 0.08 * cSchool + 0.09 * cPolice + 0.09 * cFire + 0.04 * cTrash
          + 0.05 * cPark + 0.05 * cLeisure + 0.02 * cEdu + 0.02 * cClean;
      }
      service[i] = Math.min(1, Math.max(0, s));
      let v = 26 + 34 * s + 16 * access[i] + 14 * cPark + 10 * cLeisure + 8 * cEdu + 6 * cClean - 34 * pin[i] - 12 * Math.min(1, noise[i]);
      // 林荫大道 / 步行街：沿线地价加成（林荫大道偏住宅，步行街偏商业）
      const amb = this._roadAmbience(i);
      if (amb > 0) {
        v += (amb & 1 ? 8 : 0) + (amb & 2 ? 10 : 0);
      }
      if (z === Z_R && noise[i] > 0.3) v -= 20 * (noise[i] - 0.3);
      if (z === Z_C) v += 6 * access[i];
      // 旅游推广：全城地价加成
      if (pfx.landBonus) v += pfx.landBonus;
      lv[i] = Math.min(100, Math.max(1, v));
    }
    this._dsCursor = -1;
    // 高教增强：高教覆盖的“总量”决定岗位效率加成（有 1 所大学覆盖片区时就有明显效果）
    let eduMass = 0, lMass = 0;
    for (let k = 0; k < ML.length; k++) {
      const i = ML[k];
      if (!this._mapHasZone(i) && this._anchorInMap(i) < 0) continue;
      eduMass += this._covAt(this.cov.edu, i);
      lMass += this._covAt(this.cov.leisure, i);
    }
    this.eduBoost = Math.min(0.12, eduMass / 60);
    this.parkBoost = Math.min(1, lMass / 120);
    // 旅游：吸引力 → 游客数 → 收入（公园/休闲/高教/枢纽 + 林荫大道/步行街氛围）
    this.tourism = tourismModel(this);
    return true;
  }

  // =====================================================================
  // 交通分配
  // =====================================================================
  _bpr(e, flow) {
    const c = flow / this.edge.eCap[e];
    return this.edge.eTime[e] * (1 + BPR_K * c * c * c * c);
  }

  _dijkstra(src) {
    const { off, adjN, adjE } = this.edge;
    const dist = this._dist;
    const stamp = ++this._stampId;
    const st = this._stamp;
    const heap = this._heap;
    heap.clear();
    dist.fill(Infinity, 0, N * 2);
    dist[src] = 0;
    st[src] = stamp;
    this._predEdge[src] = -1;
    this._predNode[src] = -1;
    heap.push(0, src);
    while (heap.n > 0) {
      const u = heap.pop();
      const key = heap.lastKey;
      if (key > dist[u]) continue;
      if (key > MAX_MIN) break;
      for (let p = off[u]; p < off[u + 1]; p++) {
        const v = adjN[p];
        if (!this._canTravel(u, v)) continue; // 单行道：反方向不能走
        const nd = key + this._bpr(adjE[p], this._edgeFlow[adjE[p]]);
        if (nd < dist[v] && nd <= MAX_MIN) {
          dist[v] = nd;
          st[v] = stamp;
          this._predEdge[v] = adjE[p];
          this._predNode[v] = u;
          heap.push(nd, v);
        }
      }
    }
    return stamp;
  }

  _accumulatePath(src, node, amount, mark) {
    const st = this._stamp;
    const stamp = this._curStamp;
    const pe = this._predEdge;
    const pn = this._predNode;
    const ef = this._edgeFlow;
    const markArr = mark ? this.commuteFlow : null;
    const modArr = this.trafficMod;
    let cur = node;
    let guard = 0;
    while (cur !== src && guard++ < 400) {
      if (st[cur] !== stamp) break;
      const e = pe[cur];
      if (e < 0) break;
      ef[e] += amount;
      if (cur < N) { modArr[cur] += amount; if (markArr) markArr[cur] += amount; }
      cur = pn[cur];
    }
    if (src < N) { modArr[src] += amount; if (markArr) markArr[src] += amount; }
  }

  _accumulateExternal(src, amount, mark) {
    const nextE = this._nextEdge;
    const { eA, eB } = this.edge;
    const ef = this._edgeFlow;
    const modArr = this.trafficMod;
    const markArr = mark ? this.commuteFlow : null;
    let cur = src;
    let guard = 0;
    while (guard++ < 400) {
      const e = nextE[cur];
      if (e < 0) break;
      ef[e] += amount;
      modArr[cur] += amount;
      if (markArr) markArr[cur] += amount;
      cur = eA[e] === cur ? eB[e] : eA[e];
    }
    modArr[cur] += amount;
    if (markArr) markArr[cur] += amount;
    this._borderFlow[src] += amount;
  }

  /**
   * 交通分配：通勤（R→C/I 岗位 + R→边界外部岗位）+ 货运（I→C/R）。
   * 用“上一轮流量”计算边权（BPR），当天流量按目的地吸引 × 距离衰减分配到最近 2 个目的地。
   */
  _assignTraffic() {
    if (this.dirty.graph) this._rebuildGraph();
    // wasm 批量分配（Rust 核心）：不可用/异常时静默回退到下面的纯 JS 实现
    if (this.trafficEngine !== 'js' && this._assignTrafficWasm()) return;
    const { eCount, eA, eB, eCap } = this.edge;
    const edgeFlow = this._edgeFlow;
    edgeFlow.fill(0);
    this._borderFlow.fill(0);
    this.trafficMod.fill(0);
    this.commuteFlow.fill(0);
    const dist = this._dist;
    const stampArr = this._stamp;
    const rng = this.rng;

    // ---- 收集目的地（按道路节点合并）----
    const wMap = new Map(); // 岗位目的地
    const gMap = new Map(); // 货运目的地（C 商店 + R 居民）
    const mapAdd = (m, node, att, cap) => {
      const prev = m.get(node);
      if (prev) { prev.att += att; prev.cap += cap; } else m.set(node, { node, att, cap });
    };
    { const ZL = this.ownedZoneList;
    for (let kk = 0; kk < ZL.length; kk++) {
      const a = ZL[kk];
      if (this.bldLvl[a] === 0) continue;
      const z = this.zone[a];
      const adj = this._adjRoadCellOf(a);
      if (adj < 0) continue;
      if (z === Z_C) {
        const jc = this.jobsC[a];
        if (jc > 0.01) { mapAdd(wMap, adj, 0.06 * jc, jc); mapAdd(gMap, adj, 0.3 * jc, 0); }
      } else if (z === Z_I) {
        const ji = this.jobsI[a];
        if (ji > 0.01) mapAdd(wMap, adj, 0.08 * ji, ji);
      } else if (z === Z_R) {
        const p = this.dwellers[a];
        if (p > 0.01) mapAdd(gMap, adj, 0.05 * p, 0);
      }
    } }
    const wList = [...wMap.values()];
    const gList = [...gMap.values()];
    const relief = this._transitRelief();

    let trips = 0, tripTime = 0, extTrips = 0, goodsTrips = 0;
    // 真实 OD 行程样本（渲染层据此生成“有起点终点”的车辆）
    const od = this._od || (this._od = []);
    if (od.length) od.length = 0;
    const recordOd = (src, dst, kind, amt) => {
      if (od.length >= 520) return;
      if (amt > 0 && rng() > Math.min(1, 0.55 + amt * 0.12)) return;
      od.push({ s: src, d: dst, k: kind, a: amt });
    };
    // 预计算：每个来源按「距离 + 吸引」选最近 2 个目的地时，把候选列表压缩为每个节点的索引，
    // 并缓存「已计算过的目的地候选」避免每个迭代重复扫描。
    const pickTop2 = (list) => {
      const st = this._curStamp;
      let b1 = null, b2 = null, s1 = 0, s2 = 0;
      for (let k = 0; k < list.length; k++) {
        const d = list[k];
        if (stampArr[d.node] !== st) continue;
        const t = dist[d.node];
        if (t > MAX_MIN) continue;
        const util = t > 0.01 ? Math.min(MAX_UTIL, TAU / t) : 1;
        const score = d.att * util;
        if (score > s1) { b2 = b1; s2 = s1; b1 = d; s1 = score; }
        else if (score > s2) { b2 = d; s2 = score; }
      }
      return [b1, b2];
    };
    // 一个来源对一组目的地的「分配计划」：把总流量按概率拆分到最近 2 个目的地（只算一次）
    const planFlow = (d1, d2, total, p1, p2) => {
      const out = [];
      if (!d1) return out;
      if (!d2) { out.push({ node: d1.node, t: dist[d1.node], amt: total }); return out; }
      // 交替分配：以 2 次为周期，第 1 次去最近的 d1，第 2 次投硬币决定 d1 或 d2
      let n1 = 0, n2 = 0;
      const iters = Math.max(2, Math.min(Math.round(total), 600));
      const amount = total / iters;
      for (let j = 0; j < iters; j++) {
        const pick1 = (j % 2 === 0) ? true : (rng() < p1);
        if (pick1) n1++; else n2++;
      }
      const t1 = dist[d1.node], t2 = dist[d2.node];
      if (n1 > 0) out.push({ node: d1.node, t: t1, amt: amount * n1 });
      if (n2 > 0) out.push({ node: d2.node, t: t2, amt: amount * n2 });
      return out;
    };

    // ---- 通勤：住宅 → 岗位 / 外部 ----
    { const ZL = this.ownedZoneList;
    for (let kk = 0; kk < ZL.length; kk++) {
      const a = ZL[kk];
      if (this.bldLvl[a] === 0 || this.zone[a] !== Z_R) continue;
      const origin = this._adjRoadCellOf(a);
      if (origin < 0) { this.reachCap[a] = 0; this._scanned[a] = 1; continue; }
      this._curStamp = this._dijkstra(origin);
      // 可达岗位容量（更新给下一日使用）
      let reach = 0;
      for (let k = 0; k < wList.length; k++) {
        const d = wList[k];
        if (stampArr[d.node] === this._curStamp) reach += d.cap;
      }
      this.reachCap[a] = reach;
      this._scanned[a] = 1;

      const trans = this.transit[a];
      if (trans > 0.01) {
        const [d1, d2] = pickTop2(wList);
        if (d1) {
          const plan = planFlow(d1, d2, trans, 0.68, 0.95);
          for (const pl of plan) {
            const carAmt = pl.amt * relief;
            this._accumulatePath(origin, pl.node, carAmt, true);
            recordOd(origin, pl.node, a, carAmt);
            tripTime += pl.t * pl.amt;
            trips += pl.amt;
          }
        } else {
          // 可达岗位消失（被拆/断路）：本日回退为外部通勤
          const ext = Math.min(this.workers[a] - trans, this.extQuota[a]);
          if (ext > 0.01 && this._distBorder[origin] < Infinity) this._accumulateExternal(origin, ext, true);
        }
      }
      const ext = this.commuters[a] - trans;
      if (ext > 0.01 && this._distBorder[origin] < Infinity) {
        this._accumulateExternal(origin, ext, true);
        recordOd(origin, -1, a, ext);
        extTrips += ext;
        // 外部通勤的时间成本按「到边界的行程时间 + 边界通关时间」计
        tripTime += (this._distBorder[origin] * 1.0 + 1.5) * ext;
        trips += ext;
      }
    } }

    // ---- 货运：工业 → 商业 / 住宅 ----
    { const ZL = this.ownedZoneList;
    for (let kk = 0; kk < ZL.length; kk++) {
      const a = ZL[kk];
      if (this.bldLvl[a] === 0 || this.zone[a] !== Z_I) continue;
      const jobs = this.jobsI[a];
      if (jobs <= 0.01) continue;
      const origin = this._adjRoadCellOf(a);
      if (origin < 0) continue;
      const g = jobs * 0.25;
      this._curStamp = this._dijkstra(origin);
      const [d1, d2] = pickTop2(gList);
      if (!d1) continue;
      const plan = planFlow(d1, d2, g, 0.65, 0.95);
      for (const pl of plan) {
        this._accumulatePath(origin, pl.node, pl.amt, false);
        recordOd(origin, pl.node, -1, pl.amt);
        tripTime += pl.t * pl.amt;
        trips += pl.amt;
      }
      goodsTrips += g;
    } }

    // ---- 外部进入（外来通勤/过境车流）：必须经由城市出入口（连接口）——没有连接口就没人进得来 ----
    let inboundTrips = 0;
    {
      const conns = this.connections || [];
      if (conns.length && wList.length) {
        const maxConn = Math.min(conns.length, 6);
        const totalJobs = this.tot.jobs || 0;
        let perConn = Math.min(40, Math.max(1, totalJobs * 0.05)) * relief;
        for (let q = 0; q < maxConn; q++) {
          const cc = conns[q].cell;
          if (!this.road[cc] || this.edge.deg[cc] === 0) continue;
          this._curStamp = this._dijkstra(cc);
          const [d1, d2] = pickTop2(wList);
          if (!d1) continue;
          const plan = planFlow(d1, d2, perConn, 0.7, 0.95);
          for (const pl of plan) {
            this._accumulatePath(cc, pl.node, pl.amt, false);
            recordOd(cc, pl.node, -2, pl.amt);
            tripTime += pl.t * pl.amt;
            trips += pl.amt;
            inboundTrips += pl.amt;
          }
        }
      }
    }

    this._finishTraffic(trips, tripTime, extTrips, inboundTrips, goodsTrips);
  }

  /**
   * 交通分配的收尾（JS / wasm 两条路径共用）：边流量 → 拥堵/行程时间系数 → 汇总 → OD 路径解析。
   */
  _finishTraffic(trips, tripTime, extTrips, inboundTrips, goodsTrips) {
    const { eCount, eA, eB, eCap } = this.edge;
    const edgeFlow = this._edgeFlow;
    // 拥堵：流量 / 容量（平滑到 0..1.6）
    const con = this.congestion;
    con.fill(0);
    let maxEdgeC = 0;
    for (let e = 0; e < eCount; e++) {
      const c = edgeFlow[e] / eCap[e];
      if (c > maxEdgeC) maxEdgeC = c;
      const a = eA[e], b = eB[e];
      if (a < N && c > con[a]) con[a] = c;
      if (b < N && c > con[b]) con[b] = c;
    }
    // 只扫“已购道路格”（预计算列表，避免每 tick 遍历 6.5 万格）：堵需封顶（信号灯）与行程时间系数
    const RL = this._roadCells || null;
    const MLc = RL || this.ownedMapList;
    for (let k = 0; k < MLc.length; k++) {
      const i = MLc[k];
      const f = this._borderFlow[i];
      if (f > 0) {
        const c = f / ROAD_DEF[this.road[i]].cap;
        if (c > con[i]) con[i] = c;
      }
      const sRep = this.junctionRep && this.juncRep[i] >= 0 ? this.juncRep[i] : i;
      if (this.signal[sRep] === 1 && con[i] > SIGNAL.capC) con[i] = SIGNAL.capC;
      if (con[i] > 1.6) con[i] = 1.6;
    }
    // 道路格的行程时间系数（1 = 畅通）；政策「绿色出行 / 道路收费」调整通勤倍数
    const tt = this.travelTime;
    tt.fill(0);
    const polCommute = this._polFx ? this._polFx.commute : 1;
    let avgT = 0, avgN = 0;
    for (let k = 0; k < MLc.length; k++) {
      const i = MLc[k];
      if (!this.road[i]) continue;
      const c = con[i];
      const v = (1 + Math.pow(c, 2.6) * 7) * polCommute;
      tt[i] = v;
      if (c > 0.05) { avgT += v; avgN++; }
    }
    this.peak.maxVT = maxEdgeC;
    this.peak.avgTime = avgN > 0 ? avgT / avgN : 1;
    this._hasFlow = true;
    this._last = { trips, tripTime, extTrips, inboundTrips, goodsTrips, maxEdgeC, avgTime: trips > 0 ? tripTime / trips : 0 };
    // 给 OD 样本补上真实路径（渲染层据此让车辆沿路从起点开到终点）
    this._resolveOdRoutes();
  }

  // =====================================================================
  // wasm 批量交通分配（与下面的纯 JS 实现等价；不可用时上层自动回退 JS）
  //   · 目的地/源点只从活跃建筑列表采集（不再全扫 ownedZoneList）
  //   · 大城自适应：源点按街区聚合（每 16 格一块；块内共享一次 Dijkstra，mode=0 组首）
  //   · 全部流量累加在 wasm 线性内存里完成；JS 侧只读回 edgeFlow/mod/commute/border 与 OD 样本
  // =====================================================================
  /**
   * 交通分配（wasm 引擎）：准备输入 + 把任务交给 wasm 状态机。
   * 成功 → 返回 { w, data }（调用方用 _trafficStepWasm 续跑，或 _assignTrafficWasm 同步跑完）；失败 → null（回退 JS）。
   */
  _trafficBeginWasm() {
    if (!this._wasmTried) {
      this._wasmTried = true;
      const w = getTrafficWasm();
      if (!w.init()) { this._wasmInfo.reason = 'init:' + (w.err || ''); return null; }
      this._wasm = w;
    }
    const w = this._wasm;
    if (!w) return null;
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
    try {
      // wasm 是全局单例、只登记一套图指针：多城市实例 / 测试交替使用时，
      // 谁最后 syncGraph 谁生效 → 必须比对「当前 wasm 归哪个 City 所有」。
      // 只比图规模（eCount:off.length）不够：两个同规模城市会互相踩图（读回错城市的数组 → 结果随机漂移）。
      if (!w.ready || w.owner !== this || this._wasmGraphKey !== (this.edge.eCount + ':' + this.edge.off.length)) {
        if (!w.syncGraph(this)) return null;
        w.owner = this;
        this._wasmGraphKey = this.edge.eCount + ':' + this.edge.off.length;
        this._wasmEdgeFlowLen = this.edge.eCount;
      }
      // 边表重建后 _edgeFlow 被替换为新数组：wasm 里登记的指针可能已过期
      if (w.cap.edgeFlow !== this.edge.eCount) {
        if (!w.syncGraph(this)) return null;
        w.owner = this;
      }
      const n = this._collectActiveBld();
      const act = this._activeBld, actN = this._activeBldN;
      const ZL = act;
      // ---- 收集目的地（按道路节点合并；用平行数组 + Map<node, idx> 去重）----
      const wIdx = this._wIdx || (this._wIdx = new Map());
      const gIdx = this._gIdx || (this._gIdx = new Map());
      wIdx.clear(); gIdx.clear();
      const wN = this._wN || (this._wN = []);
      const wA = this._wAtt || (this._wAtt = []);
      const wC = this._wCap || (this._wCap = []);
      const gN = this._gN || (this._gN = []);
      const gA = this._gAtt || (this._gAtt = []);
      wN.length = 0; wA.length = 0; wC.length = 0; gN.length = 0; gA.length = 0;
      let rN = 0, iN = 0;
      const rO = this._rO || (this._rO = []);
      const rT = this._rT || (this._rT = []);
      const rC = this._rC || (this._rC = []);
      const rM = this._rM || (this._rM = []);
      const rA = this._rA || (this._rA = []);
      const iO = this._iO || (this._iO = []);
      const iJ = this._iJ || (this._iJ = []);
      const iM = this._iM || (this._iM = []);
      rO.length = 0; rT.length = 0; rC.length = 0; rM.length = 0; rA.length = 0; iO.length = 0; iJ.length = 0; iM.length = 0;
      const zone = this.zone;
      const agg = actN > 2500; // 大城：源点按街区聚合（16 格一块）
      const blockKey = this._blkKey || (this._blkKey = new Int32Array(N).fill(-1));
      const blockSeen = this._blkSeen || (this._blkSeen = new Int32Array(65536));
      let blkStamp = 0;
      if (agg) { if (!this._blkStampId) this._blkStampId = 0; blkStamp = ++this._blkStampId; }
      const blkUsed = this._blkUsed || (this._blkUsed = new Set());
      if (agg) blkUsed.clear();
      for (let k = 0; k < actN; k++) {
        const a = act[k];
        const lv = this.bldLvl[a];
        if (lv === 0) continue;
        const z = zone[a];
        const adj = this._adjRoadCellOf(a);
        if (adj < 0) continue;
        if (z === Z_C) {
          const jc = this.jobsC[a];
          if (jc > 0.01) {
            let wi = wIdx.get(adj);
            if (wi === undefined) { wi = wN.length; wIdx.set(adj, wi); wN.push(adj); wA.push(0); wC.push(0); }
            wA[wi] += 0.06 * jc; wC[wi] += jc;
            let gi = gIdx.get(adj);
            if (gi === undefined) { gi = gN.length; gIdx.set(adj, gi); gN.push(adj); gA.push(0); }
            gA[gi] += 0.3 * jc;
          }
        } else if (z === Z_I) {
          const ji = this.jobsI[a];
          if (ji > 0.01) {
            let wi = wIdx.get(adj);
            if (wi === undefined) { wi = wN.length; wIdx.set(adj, wi); wN.push(adj); wA.push(0); wC.push(0); }
            wA[wi] += 0.08 * ji; wC[wi] += ji;
            iO.push(adj); iJ.push(ji);
            if (agg) {
              // 同一块内的后续 I 源复用组首（mode=1）
              const bk = (((adj / GRID) | 0) >> 4) * 16 + ((adj % GRID) >> 4);
              if (blockSeen[bk] === blkStamp) iM.push(1);
              else { blockSeen[bk] = blkStamp; iM.push(0); }
            } else iM.push(0);
            iN++;
          }
        } else if (z === Z_R) {
          const p = this.dwellers[a];
          if (p > 0.01) {
            let gi = gIdx.get(adj);
            if (gi === undefined) { gi = gN.length; gIdx.set(adj, gi); gN.push(adj); gA.push(0); }
            gA[gi] += 0.05 * p;
          }
        }
      }
      // ---- 住宅源（R 建筑逐栋：origin / transit / commuters；大城聚合）----
      const rAggList = this._rAgg || (this._rAgg = []);
      rAggList.length = 0;
      for (let k = 0; k < actN; k++) {
        const a = act[k];
        if (this.bldLvl[a] === 0 || zone[a] !== Z_R) continue;
        const origin = this._adjRoadCellOf(a);
        if (origin < 0) { this.reachCap[a] = 0; this._scanned[a] = 1; continue; }
        const trans = this.transit[a] || 0;
        const comm = this.commuters[a] || 0;
        // 即使当前没有通勤量也要入列：wasm 要为每个 R 建筑算可达岗位容量 reachCap（供次日 _matchLabor）
        if (agg) {
          // 按 16×16 街区聚合：同一块内所有 R 建筑合并为一个源点（组首 mode=0，其余 mode=1）
          const bk = (((origin / GRID) | 0) >> 4) * 16 + ((origin % GRID) >> 4);
          let e = rAggList[bk];
          if (!e) {
            // 找块内第一个有效源点作为组首
            let lead = origin;
            e = { lead, trans: 0, comm: 0, members: [] };
            rAggList[bk] = e;
          }
          e.members.push(a);
          e.trans += trans; e.comm += comm;
        } else {
          rO.push(origin); rT.push(trans); rC.push(comm); rM.push(0); rA.push(a);
          rN++;
        }
      }
      if (agg) {
        for (const e of rAggList) {
          if (!e) continue;
          // 组首取块内任一源点（origin 用 lead）；成员共享同一组结果
          rO.push(e.lead); rT.push(e.trans); rC.push(e.comm); rM.push(0); rA.push(e.members.length ? e.members[0] : -1);
          rN++;
        }
      }
      // ---- 连接口 ----
      const conns = this.connections || [];
      const cN = Math.min(conns.length, 6);
      const cCells = this._cCells || (this._cCells = []);
      cCells.length = 0;
      for (let q = 0; q < cN; q++) { const cc = conns[q].cell; if (!this.road[cc] || this.edge.deg[cc] === 0) { cCells.push(-1); continue; } cCells.push(cc); }
      const totalJobs = this.tot.jobs || 0;
      const perConn = Math.min(40, Math.max(1, totalJobs * 0.05)) * this._transitRelief();
      const relief = this._transitRelief();
      // 上一轮边流量已作为 BPR 权重写进 wasm（runAssign 内 set）；这里先把本轮流量缓冲清零
      const mem = w.mem;
      const efW = new Float32Array(mem.buffer, w.ptr.edgeFlow, this.edge.eCount);
      efW.fill(0);
      const data = {
        wN: wN.length, wNodes: wN, wAtt: wA, wCap: wC,
        gN: gN.length, gNodes: gN, gAtt: gA,
        rN, rOrigin: rO, rTransit: rT, rCommuters: rC, rMode: rM, rAnchor: rA,
        iN, iOrigin: iO, iJobs: iJ, iMode: iM,
        cN: cCells.length, cCells,
        relief, perConn,
        startStamp: this._wasmStamp || 0,
      };
      if (!w.assignBegin(this, data)) return null;
      // 保存分组还原信息（聚合模式下写回 reachCap 用）与数据数组引用（保持输入缓冲不被回收）
      this._trCtx = { w, agg, rN, rA, rAggList: rAggList.slice(), data };
      return this._trCtx;
    } catch (e) {
      this._wasmInfo.reason = 'err:' + String((e && e.message) || e);
      this._wasm = null;
      return null;
    }
  }

  /**
   * 分帧续跑 wasm 分配：在 budgetMs 毫秒内尽量推进（每次 4 个源点一批），
   * 返回 true = 已完成（结果已写回 City 并 _finishTraffic 收尾），false = 还没完。
   */
  _trafficStepWasm(budgetMs = 4) {
    const ctx = this._trCtx;
    if (!ctx) return true;
    const w = ctx.w;
    const perf = (typeof performance !== 'undefined' && performance.now) ? performance.now : Date.now;
    const t0 = perf();
    for (;;) {
      const rc = w.chunk(4);
      if (rc === null) { this._wasmInfo.reason = 'chunk:' + (w.err || ''); this._wasm = null; this._trCtx = null; return false; }
      if (rc === 1) { this._trafficFinishWasm(); return true; }
      if (perf() - t0 >= budgetMs) return false;
    }
  }

  /** wasm 分配收尾：读回结果、写回 City 数组、拥堵/行程时间/OD 路径 */
  _trafficFinishWasm() {
    const ctx = this._trCtx;
    this._trCtx = null;
    if (!ctx) return;
    const w = ctx.w;
    const res = w.collectResult();
    const agg = ctx.agg, rN = ctx.rN, rA = ctx.rA, rAggList = ctx.rAggList;
    const efW = new Float32Array(w.mem.buffer, w.ptr.edgeFlow, this.edge.eCount);
    this._wasmStamp = res.newStamp;
      // ---- 读回输出 ----
      const v = w.v;
      // 0. 写回 source 状态（reachCap / d1 / d2 用于 _accumulatePath？不：路径流量已在 wasm 内累完）
      //    只需把每个 R 组的 reachCap 写回成员建筑（受可达岗位限制靠它）
      //    聚合组：组成员共享组首 reach
      const rOutReach = v.rOutReach, rOutD1 = v.rOutD1, rOutD2 = v.rOutD2;
      // 逐栋 R（非聚合）：按 rA 顺序对应
      if (!agg) {
        for (let k = 0; k < rN; k++) {
          const a = rA[k];
          if (a >= 0) { this.reachCap[a] = rOutReach[k]; this._scanned[a] = 1; }
        }
      } else {
        let k = 0;
        for (const e of rAggList) {
          if (!e) continue;
          const reach = rOutReach[k];
          for (const a of e.members) { this.reachCap[a] = reach; this._scanned[a] = 1; }
          k++;
        }
      }
      // 1. 输出缓冲拷回 City 数组
      this._edgeFlow.set(efW);
      this.trafficMod.set(v.outMod);
      this.commuteFlow.set(v.outCommute);
      this._borderFlow.set(v.outBorder);
      // 2. OD 样本（渲染层用）：s/d/k/a（k 为建筑锚点或 -1/-2）
      const od = this._od || (this._od = []);
      od.length = 0;
      const odN = res.odCount;
      for (let q = 0; q < odN; q++) od.push({ s: v.odS[q], d: v.odD[q], k: v.odK[q], a: v.odA[q] });
      // 3. 汇总 + 拥堵/行程时间 + OD 路径解析
      const st = res.stats;
      this._wasmInfo = { used: true, ms: 0, dijkstras: st[5] | 0, groups: st[6] + st[7], reason: '' };
      this._finishTraffic(st[0], st[1], st[2], st[3], st[4]);
  }


  /** 同步跑完一次 wasm 交通分配（tickDay 测试/基准用；主循环走 _trafficStepWasm 分帧） */
  _assignTrafficWasm() {
    const ctx = this._trafficBeginWasm();
    if (!ctx) return false;
    while (true) {
      const rc = ctx.w.chunk(4);
      if (rc === null) { this._wasmInfo.reason = 'chunk:' + (ctx.w.err || ''); this._wasm = null; this._trCtx = null; return false; }
      if (rc === 1) break;
    }
    this._trafficFinishWasm();
    return true;
  }

  /** 收集活跃建筑列表（bldLvl>0 的锚点）：有脏标记时重建；返回计数 */
  _collectActiveBld() {
    if (this._activeBld && !this._activeDirty) return this._activeBldN;
    let list = this._activeBld;
    if (!list) list = this._activeBld = new Int32Array(4096);
    const ZL = this.ownedZoneList;
    const bld = this.bldLvl;
    let n = 0;
    for (let k = 0; k < ZL.length; k++) {
      const a = ZL[k];
      if (bld[a] === 0) continue;
      if (n >= list.length) {
        const nl = new Int32Array(list.length * 2);
        nl.set(list);
        list = this._activeBld = nl;
      }
      list[n++] = a;
    }
    this._activeBldN = n;
    this._activeDirty = false;
    return n;
  }

  /**
   * 为当日 OD 样本计算真实路径（Dijkstra，按自由流/拥堵后的边权）。
   * 外部通勤（d === -1）沿最近边界方向走；每条样本存 { path:[cell...], dist } 供渲染使用。
   * 性能：只解析“代表性”样本（按流量取前 OD_MAX 条），其余样本没有 path，渲染层会跳过——
   * 避免在每 tick 内做上百次 Dijkstra（实测约 +1.4ms/天，占总量 25%）。
   */
  _resolveOdRoutes() {
    const od = this._od;
    if (!od || !od.length) return;
    // 解析全部 OD 样本（wasm route() 很快：520 条约 1.5ms）；渲染层车辆直接用这些现成的真实路径，
    // 不再在 VehicleSystem.rebuild 里对每辆车现场 A*（大城 A* 约 8ms/次，450 辆会把 rebuild 拖到 0.5 秒+）
    const OD_MAX = 640;
    // 按流量降序选样本（流量大的行程更值得展示），只对前 OD_MAX 条求路径
    const idx = od.map((o, k) => k).filter((k) => od[k].a > 0);
    idx.sort((p, q) => od[q].a - od[p].a);
    const keep = new Set(idx.slice(0, OD_MAX));
    // 外部通勤（流向边界，无终点）优先保留一小部分
    let extKeep = 0;
    for (let k = 0; k < od.length; k++) {
      if (keep.has(k)) continue;
      if (od[k].d < 0 && extKeep < 12) { keep.add(k); extKeep++; }
      else od[k].path = null;
    }
    const { off, adjN, adjE } = this.edge;
    const { eA, eB } = this.edge;
    const wasm = this._wasm;
    if (wasm && wasm.ready && this._wasmInfo && this._wasmInfo.used) {
      // 用 wasm 的 route()（原生 Dijkstra，含当前拥堵权）解析 OD 路径：避免每 tick 再做 80 次 JS Dijkstra
      const nodes = this._odNodes || (this._odNodes = new Int32Array(512));
      const cellOf = (nid) => (nid >= N ? nid - N : nid);
      const mem = wasm.mem;
      const p = wasm.ptr.odPath || (wasm.ptr.odPath = wasm.ex.alloc(512 * 4));
      let stamp = this._wasmStamp || 0;
      for (let k = 0; k < od.length; k++) {
        if (!keep.has(k)) continue;
        const o = od[k];
        if (o.d < 0) {
          let cur = o.s, guard = 0;
          const path = [cur];
          while (guard++ < 80) {
            const e = this._nextEdge[cur];
            if (e < 0) break;
            const nxt = eA[e] === cur ? eB[e] : eA[e];
            path.push(nxt);
            cur = nxt;
            const cc = cellOf(cur);
            if (this.edge.deg[cur] === 0 || Math.min(cc % GRID, (cc / GRID) | 0, GRID - 1 - (cc % GRID), GRID - 1 - ((cc / GRID) | 0)) === 0) break;
          }
          o.path = path.map(cellOf).reverse();
          o.ext = true;
          continue;
        }
        if (o.s === o.d) { o.path = null; continue; } // 起终点同格（退化样本）：不生成路径
        const n = wasm.ex.route(o.s, o.d, p, 512);
        if (n > 1) {
          const arr = new Int32Array(mem.buffer, p, n);
          const path = new Array(n);
          for (let q = 0; q < n; q++) path[q] = cellOf(arr[q]);
          o.path = path;
          o.dist = this._odDist && this._odDist[o.d] ? this._odDist[o.d] : 0;
        } else {
          // 寻路失败：不编造“起终点直连”的假路径（会跳跃/重复格）；留空让车辆层跳过该样本
          o.path = null;
        }
      }
      return;
    }
    const dist = this._odDist || (this._odDist = new Float32Array(N * 2));
    const prev = this._odPrev || (this._odPrev = new Int32Array(N * 2));
    const heap = this._odHeap || (this._odHeap = new MinHeap(1024));
    const stArr = this._odStamp || (this._odStamp = new Int32Array(N * 2));
    const cellOf = (nid) => (nid >= N ? nid - N : nid);
    let stampId = 0;
    for (let k = 0; k < od.length; k++) {
      if (!keep.has(k)) continue;
      const o = od[k];
      if (o.d < 0) {
        // 外部通勤：用最近边界方向
        let cur = o.s, guard = 0;
        const path = [cur];
        while (guard++ < 80) {
          const e = this._nextEdge[cur];
          if (e < 0) break;
          const nxt = eA[e] === cur ? eB[e] : eA[e];
          path.push(nxt);
          cur = nxt;
          const cc = cellOf(cur);
          if (this.edge.deg[cur] === 0 || Math.min(cc % GRID, (cc / GRID) | 0, GRID - 1 - (cc % GRID), GRID - 1 - ((cc / GRID) | 0)) === 0) break;
        }
        o.path = path.map(cellOf).reverse(); // 从边界 → 住宅（反向显示为“进城”）
        o.ext = true;
        continue;
      }
      stampId++;
      // Dijkstra（含拥堵时间），目标就是 o.d，到达后回溯路径
      heap.clear();
      const stamp = stampId;
      dist[o.s] = 0; stArr[o.s] = stamp; prev[o.s] = -1;
      heap.push(0, o.s);
      let found = false;
      while (heap.n > 0) {
        const u = heap.pop();
        const key = heap.lastKey;
        if (key > dist[u]) continue;
        if (u === o.d) { found = true; break; }
        for (let p = off[u]; p < off[u + 1]; p++) {
          const v = adjN[p];
          if (!this._canTravel(u, v)) continue; // 单行道
          const w = this._bpr(adjE[p], this._edgeFlow[adjE[p]]);
          const nd = key + w;
          if (stArr[v] !== stamp || nd < dist[v]) {
            dist[v] = nd; stArr[v] = stamp; prev[v] = u;
            heap.push(nd, v);
          }
        }
      }
      const path = [];
      if (found) {
        let cur = o.d, guard = 0;
        while (cur >= 0 && guard++ < 300) { path.push(cellOf(cur)); cur = prev[cur]; }
        path.reverse();
      }
      o.path = path.length > 1 ? path : null; // 寻路失败/同格：不编造假路径（避免跳跃）
      o.dist = found ? dist[o.d] : 0;
    }
  }

  // =====================================================================
  // 每日模拟
  // =====================================================================
  /** 当前时刻（0..24，浮点） */
  hourNow() { return this.clock === undefined ? DAY.startHour : normHour(this.clock); }
  /** 设置时刻（0..24）；供界面/存档/测试用 */
  setClock(h) { this.clock = normHour(h); }

  tickDay(dt = 1) {
    // 同步跑完一整天（测试 / 基准 / 存档前强制推进用）
    this._tickGen = null;
    const g = this._runTick(dt);
    let r = g.next();
    while (!r.done) r = g.next();
    this._tickGen = null;
  }

  /**
   * 一天的模拟步骤（生成器）：每 yield 一次是一段可中断的“阶段”（交通分配 / 生长 / 服务地价…）。
   * 大城一天要 200ms+，直接同步跑完会卡掉 10 多帧；App 主循环用 tickStep() 按帧时间片推进，
   * 帧率保持稳定，模拟速度只略慢。测试 / 基准走 tickDay() 同步跑完（结果逐位一致）。
   */
  *_runTick(dt = 1) {
    if (this.dirty.graph) this._rebuildGraph();
    if (this.dirty.coverage) this._rebuildCoverage();
    this._syncPolicies(); // 政策系数（全城开关；幂等且极轻，避免外部直接改 policies 后不同步）
    yield 1;

    this._syncPop();
    this._computeJobs();
    this._applyTransit();
    yield 2;
    // 交通分配：wasm 引擎按源点分帧（yield 回主循环，每次由 tickStep 用时间预算续跑），
    // 大城 80ms 的分配因此被拆成十几帧；JS 引擎或 wasm 不可用时退回同步整段。
    let wasmStarted = false;
    if (this.trafficEngine !== 'js') {
      const ctx = this._trafficBeginWasm();
      if (ctx) {
        wasmStarted = true;
        // 这里接入时间片：把“续跑”做成子循环 —— 每次 yield 一个标记，由 tickStep 在预算内反复调用
        while (true) {
          const rc = ctx.w.chunk(4);
          if (rc === null) { this._wasmInfo.reason = 'chunk:' + (ctx.w.err || ''); this._wasm = null; this._trCtx = null; break; }
          if (rc === 1) { this._trafficFinishWasm(); break; }
          yield 20; // 尚未完成：回到主循环，下一帧继续
        }
      }
    }
    if (!wasmStarted) this._assignTraffic();
    yield 3;
    this._matchLabor();
    this._computeDemand();
    yield 4;
    // 可达性/交通因子/噪声：大城 1.1 万~6.5 万格要 10~30ms → 按预算分片，未完成就 yield 回主循环续跑
    this._daCursor = -1;
    while (!this._deriveAccess(5)) yield 21;
    yield 5;
    this._computeUtilityEff();
    this._dsCursor = -1;
    while (!this._deriveServiceAndValue(5)) yield 23;
    this._dsCursor = -1;
    yield 6;
    this._migrate(dt);
    this._updateHappiness();
    yield 7;
    this._growCursor = -1;
    while (!this._grow(dt, 5)) yield 22;
    this._growCursor = -1;
    this._disasterTick(dt); // 火灾：起火 / 扑救 / 蔓延 / 烧毁
    yield 8;
    this._syncPop(); // 生长/升级当天就有容量（避免刚建好的楼当天容量为 0）
    // 人口/岗位容量变化后重新匹配一次就业：让 transit/commuters 与当天最终 workers 保持一致，
    // 这样存档后再读档（loadJSON 末尾会按同样公式重算）不会与连续模拟产生漂移。
    this._matchLabor();
    this._repayLoans(dt); // 贷款还款计划推进（金额通过 finance.loan 计入 _budget 的净结余）
    this._budget(dt);
    this._stats(dt);
    yield 9;
    this.day += dt;
  }

  /**
   * 时间片推进：在 budgetMs 毫秒预算内把当前这一天尽量往前推；返回 true 表示这一天已完成。
   * 若上一天的阶段没跑完就继续跑上一天（dt 沿用上一天的）；完成后下一次调用开始新的一天。
   */
  tickStep(dt = 1, budgetMs = 5) {
    if (!this._tickGen) { this._tickGen = this._runTick(dt); this._tickDt = dt; }
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    try {
      for (;;) {
        const r = this._tickGen.next();
        if (r.done) { this._tickGen = null; return true; }
        const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        if (now - t0 >= budgetMs) return false;
      }
    } catch (e) {
      this._tickGen = null;
      throw e;
    }
  }

  /** 是否有尚未跑完的一天（时间片推进用） */
  get tickInProgress() { return !!this._tickGen; }

  /** 放弃进行中的时间片（读档 / 撤销 / 重开时调用，避免旧状态串到新城市） */
  abortTick() { this._tickGen = null; }

  /** 一个地块的“容量单元数” = 占地格数 × 等级密度系数（等级越高，同一块地容纳越多） */
  _lotUnitsOf(anchor) {
    const lv = this.bldLvl[anchor];
    if (lv === 0) return 0;
    // 快路径：地块矩形内全部格都属于该锚点（lotSpan×lotDepth）时无需逐格建数组（大城 3.2 万栋楼每 tick 省数组分配）
    const w = this.lotSpan[anchor], h = this.lotDepth[anchor], x0 = this.lotX0[anchor], y0 = this.lotY0[anchor];
    let area = 0;
    if (w && h) {
      const root = this.lotRoot, ZG = ZGRID;
      area = w * h;
      outer: for (let yy = y0; yy < y0 + h; yy++) {
        const row = yy * ZG;
        for (let xx = x0; xx < x0 + w; xx++) { if (root[row + xx] !== anchor) { area = -1; break outer; } }
      }
    }
    if (area <= 0) {
      const cells = this._lotCellsOf(anchor);
      area = cells.length || (LOT_UNITS[lv] || 1);
    }
    return area * (LV_DENSITY[lv] || 1);
  }

  /** 人口与劳动力（由居民存量推导） + 更新各类容量 */
  _syncPop() {
    let pop = 0, workers = 0, rC = 0, cC = 0, iC = 0;
    const covSchool = this.cov.school;
    const eSchool = this.util.school.eff;
    // 只遍历活跃建筑（bldLvl>0 的锚点）：大城下 3.2 万栋 vs 26 万分区格，快 4~6 倍
    const act = this._collectActiveBld() ? this._activeBld : null;
    const ZL = this.ownedZoneList;
    const actN = this._activeBldN;
    for (let kk = 0; kk < actN; kk++) {
      const i = act[kk];
      const lv = this.bldLvl[i];
      if (lv === 0) continue;
      // 只有“有效临街”（贴路整段为可建道路 + 沿街宽不超过道路 maxFrontage）的建筑才计容量
      // （道路改窄/拆掉/改成高速后，超宽或断街的地块不再有效）
      if (!this._anchorOnStreet(i)) { this.jobCapR[i] = 0; this.jobCapC[i] = 0; this.jobCapI[i] = 0; this.workers[i] = 0; continue; }
      const z = this.zone[i];
      const units = this._lotUnitsOf(i);
      const mi = zoneCellToMap(i);
      if (z === Z_R) {
        const cap = PER_LOT.R * units;
        this.jobCapR[i] = cap; rC += cap;
        let d = this.dwellers[i];
        if (d > cap) { this.dwellers[i] = d = cap; } // 地块降级后裁剪
        pop += d;
        const edu = this._covAt(covSchool, mi) * eSchool;
        const higher = this._covAt(this.cov.edu, mi);
        const share = 0.4 + 0.12 * edu + 0.06 * higher + 0.04 * Math.min(1, this.happiness / 100) + ((this._polFx && this._polFx.laborShare) || 0);
        this.workers[i] = d * share;
        workers += this.workers[i];
      } else if (z === Z_C) {
        const cap = PER_LOT.C * units;
        this.jobCapC[i] = cap; cC += cap;
      } else if (z === Z_I) {
        const cap = PER_LOT.I * units;
        this.jobCapI[i] = cap; iC += cap;
      }
    }
    this.tot.pop = pop;
    this.tot.workers = workers;
    this.tot.rCapacity = rC;
    this.tot.cCapacity = cC;
    this.tot.iCapacity = iC;
  }

  /** 目标岗位、实际岗位（利用率）与供需比 */
  _computeJobs() {
    const pop = this.tot.pop;
    const happy = this.happiness;
    // 期望岗位规模：由人口消费 / 货物需求决定
    // 高教覆盖度：提升岗位产出效率（商业/工业岗位目标 + 最多 12%）
    const eduFactor = 1 + (this.eduBoost || 0);
    const dC = Math.max(0, pop * 0.19 * (0.9 + 0.25 * Math.min(1, happy / 100)) * eduFactor + 5);
    const dI = Math.max(0, (pop * 0.26 + 0.1 * dC) * (1 + (eduFactor - 1) * 0.5) + 3);
    this.desiredC = dC;
    this.desiredI = dI;
    const cC = this.tot.cCapacity, iC = this.tot.iCapacity;
    const uc = cC > 0 ? clamp(dC / cC, 0.03, 1) : 0;
    const ui = iC > 0 ? clamp(dI / iC, 0.03, 1) : 0;
    let jobsC = 0, jobsI = 0;
    { const act = this._collectActiveBld() ? this._activeBld : null;
    const actN = this._activeBldN;
    for (let kk = 0; kk < actN; kk++) {
      const i = act[kk];
      if (this.bldLvl[i] === 0) continue;
      const z = this.zone[i];
      if (z === Z_C) { this.jobsC[i] = this.jobCapC[i] * uc; jobsC += this.jobsC[i]; }
      else if (z === Z_I) { this.jobsI[i] = this.jobCapI[i] * ui; jobsI += this.jobsI[i]; }
    } }
    const hub = this.tot.hubBonus || { jobs: 0, goods: 0 };
    const gDemand = jobsC + 0.55 * jobsI + 1e-6;
    const gSupply = 1.25 * jobsI * (1 + (hub.goods || 0));
    // 枢纽（机场/港口）带来的额外岗位需求：直接抬高商业/工业岗位目标
    if (hub.jobs > 0) { jobsC += hub.jobs * 0.5; jobsI += hub.jobs * 0.3; }
    this.tot.goodsRatio = clamp(gSupply / gDemand, 0, 1.4);
    this.tot.jobsC = jobsC;
    this.tot.jobsI = jobsI;
    this.tot.jobs = jobsC + jobsI;
    this.tot.desiredJobs = dC + dI;
    this.tot.jobCap = cC + iC;
    this.tot.capC = cC; this.tot.capI = iC;
  }

  /** 就业匹配：内部岗位（受可达岗位限制，全局按比例分配）+ 外部通勤（上限 22% × 边界可达度） */
  _matchLabor() {
    const tot = this.tot;
    let sumPot = 0;
    const pot = this._potArr || (this._potArr = new Float32Array(ZN));
    const actL = this._collectActiveBld() ? this._activeBld : null;
    const actNL = this._activeBldN;
    for (let kk = 0; kk < actNL; kk++) {
      const i = actL[kk];
      if (this.bldLvl[i] === 0 || this.zone[i] !== Z_R) { pot[i] = 0; this._scanned[i] = 0; continue; }
      const w = this.workers[i];
      const p = Math.min(w, this._scanned[i] ? this.reachCap[i] : w);
      pot[i] = p;
      sumPot += p;
    }
    const jobs = tot.jobs;
    const scale = sumPot > jobs && sumPot > 0 ? jobs / sumPot : 1;
    let commuters = 0, transit = 0, ext = 0;
    for (let kk = 0; kk < actNL; kk++) {
      const i = actL[kk];
      if (this.bldLvl[i] === 0 || this.zone[i] !== Z_R) continue;
      const w = this.workers[i];
      let tr = pot[i] * scale;
      const adj = this._adjRoadCellOf(i);
      let bf = 0;
      if (adj >= 0) {
        const d = this._distBorder[adj];
        if (d < Infinity) bf = clamp(1 - d / (MAX_MIN * 1.7), 0, 1);
      }
      // 外部岗位池：22% 劳动力 × 边界可达度；如果内部岗位不足，外部岗位池可扩大到 40%
      const quota = w * (0.22 + 0.18 * clamp(1 - (tr + 0.22 * w) / Math.max(w, 0.001), 0, 1)) * bf * bf;
      this.extQuota[i] = quota;
      const ex = Math.min(Math.max(0, w - tr), quota);
      tr = Math.min(tr, w);
      this.transit[i] = tr;
      this.commuters[i] = tr + ex;
      transit += tr; ext += ex; commuters += tr + ex;
    }
    tot.transit = transit;
    tot.ext = ext;
    tot.commuters = commuters;
    tot.employed = commuters;
    tot.laborForce = tot.workers;
    tot.unempRate = tot.workers > 0.01 ? clamp(1 - commuters / tot.workers, 0, 1) : 0;
    tot.extShare = tot.workers > 0.01 ? clamp(ext / tot.workers, 0, 1) : 1;
    tot.vacancy = tot.rCapacity > 0 ? clamp((tot.rCapacity - tot.pop) / tot.rCapacity, 0, 1) : 0;
    // 路网整体到边界的连通度（用于外部岗位池）
    let ba = 0, bn = 0;
    for (let kk = 0; kk < actNL; kk++) {
      const i = actL[kk];
      if (this.bldLvl[i] > 0 && this.zone[i] === Z_R) {
        const adj = this._adjRoadCellOf(i);
        if (adj >= 0) {
          const d = this._distBorder[adj];
          if (d < Infinity) ba += clamp(1 - d / (MAX_MIN * 1.7), 0, 1);
        }
        bn++;
      }
    }
    tot.borderAccess = bn > 0 ? ba / bn : 0;
  }

  _computeDemand() {
    const t = this.tot;
    const happy = this.happiness;
    // 政策附加需求（夜经济 / 大企业优惠 / 禁烟令 等）
    const pfx = this._polFx || this._syncPolicies();
    const pR = pfx.demandR, pC = pfx.demandC, pI = pfx.demandI;
    // 城市起步阶段（人口 < 150）：外部市场驱动的起步需求，让玩家先把小镇建起来
    //   住宅需求看「外部岗位吸收率 + 本地岗位」，产业需求按人口消费/供给缺口
    const starter = clamp(1 - (t.pop - 30) / 140, 0, 1); // 30 人时 1，170 人时 0
    const W = t.workers;
    // ---- 住宅需求 ----
    //   岗位信号：现有岗位 + 外部可通勤岗位 与 劳动力 的对比
    const extPool = W * 0.22 * t.borderAccess; // 外部岗位池
    const offered = t.jobs + extPool;
    let r;
    if (W < 2) {
      r = 36 + (happy - 55) * 0.3;
    } else {
      const jobGap = (offered - W) / Math.max(W, 12);
      r = 56 * clamp(jobGap * 2.0, -1, 1);
      r -= 100 * clamp(t.unempRate - 0.04, 0, 1);
      r += (happy - 55) * 0.3;
    }
    r += starter * 14;
    r -= 52 * (1 - starter) * clamp((t.vacancy - 0.24) / 0.5, 0, 1);
    r -= (this.tax.R - 9) * 2.4;
    r += pR;
    this.demand.R = clamp(r, -100, 100);

    // ---- 商业需求：居民消费（人口 × 0.17 个岗位）与已建商业容量 ----
    const cNeed = t.pop * 0.17 * (0.9 + 0.2 * Math.min(1, happy / 100)) + 4;
    let c = 58 * (cNeed - t.cCapacity) / Math.max(cNeed * 0.4, 7);
    c -= 50 * clamp(t.unempRate - 0.05, 0, 1);
    c -= (this.tax.C - 9) * 2.4;
    c += pC;
    c += pR * 0.25; // 住宅政策（目前无）+ 保守留位
    this.demand.C = clamp(c, -100, 100);

    // ---- 工业需求：产业岗位目标（人口 × 0.24 + 商业带动）与已建工业容量 ----
    const iNeed = t.pop * 0.24 + 0.25 * cNeed + 3;
    let i = 58 * (iNeed - t.iCapacity) / Math.max(iNeed * 0.4, 7);
    if (t.goodsRatio < 1) i += (1 - t.goodsRatio) * 22;
    else i -= Math.min(12, (t.goodsRatio - 1) * 16);
    i -= (this.tax.I - 9) * 2.4;
    i += pI;
    this.demand.I = clamp(i, -100, 100);

    this.tot.jobSignal = W >= 2 ? clamp((offered - W) / Math.max(W * 0.4, 20), -1.2, 1.2) : 0;
    this.tot.cNeed = cNeed;
    this.tot.iNeed = iNeed;
  }

  _computeUtilityEff() {
    let pop = 0, jobs = 0;
    const actU = this._collectActiveBld() ? this._activeBld : null;
    const actNU = this._activeBldN;
    // 同时按「管网连通分量」累计每个网络的居民 / 岗位（电网/水网需求按网络分组：K2 局部瓶颈）
    const un = this._utilNet;
    const popOf = un ? un.popOf : null, jobsOf = un ? un.jobsOf : null;
    if (un) { popOf.fill(0); jobsOf.fill(0); }
    for (let kk = 0; kk < actNU; kk++) {
      const i = actU[kk];
      if (this.bldLvl[i] === 0) continue;
      let pv = 0, jv = 0;
      if (this.zone[i] === Z_R) { pv = this.dwellers[i]; pop += pv; }
      else { jv = this.jobsC[i] + this.jobsI[i]; jobs += jv; }
      if (un) {
        const road = zoneAccessRoad(this, i);
        if (road >= 0) {
          const n = un.comp[road];
          if (n >= 0) { popOf[n] += pv; jobsOf[n] += jv; }
        }
      }
    }
    const sup = { power: 0, water: 0, trash: 0, school: 0, health: 0, police: 0 };
    for (const f of this.facilities) {
      const d = FAC_DEF[f.type];
      if (!(d.cov in sup)) continue;
      if (d.cov === 'power' || d.cov === 'water') continue; // 电 / 水 走管网网络（下面用网络汇总）
      if (!facilityConnected(this, f)) continue; // 未接路设施不工作：不计容量
      sup[d.cov] += facStat(d, facLvOf(f)).capacity;
    }
    // 部门预算：拨款倍率 → 产能倍率（0.5→0.62、1→1、1.5→1.42）
    const bud = this.budget || normalizeBudget(null);
    for (const k of Object.keys(sup)) if (k !== 'power' && k !== 'water') sup[k] *= budgetEffect(bud[k]);
    const setEff = (k, s, dem) => {
      const u = this.util[k];
      u.sup = s; u.dem = dem;
      // 有需求没设施 → 0；有需求有设施 → 容量比（<1 时限电/限水）
      u.eff = dem <= 0.001 ? 1 : s <= 0 ? 0 : Math.min(1, s / dem);
    };
    // 政策：节约用电（−10% 电力需求） / 垃圾分类回收（−20% 垃圾产生量）
    const pfx = this._polFx || this._syncPolicies();
    // 电 / 水：参考 K2 —— 按「管网连通分量」分组
    //   · 每个网络各自核容量/需求（网络内设施容量 vs 网络内建筑需求），网络内效率 eff = cap/dem
    //   · 全局 sup/dem 仍给总量（兼容 UI 显示与旧逻辑），但 eff 取「按需求加权的网络效率」——
    //     某个网络容量不足 → 只有那个网络的建筑限电/限水（其 eff < 1），并拉低整体有效效率
    if (un) {
      for (const kind of ['power', 'water']) {
        const net = un[kind];
        const kPop = kind === 'power' ? 0.35 : 1.0, kJob = kind === 'power' ? 0.45 : 0.7;
        const kDem = kind === 'power' ? pfx.powerDem : 1;
        let cap = 0, dem = 0, weightedEff = 0;
        for (let n = 0; n < un.count; n++) {
          const c = net.capOf[n];
          const d = (un.popOf[n] * kPop + un.jobsOf[n] * kJob) * kDem;
          net.demOf[n] = d;
          cap += c; dem += d;
          const e = d <= 0.001 ? 1 : c <= 0 ? 0 : Math.min(1, c / d);
          net.effOf[n] = e;
          weightedEff += e * d;
        }
        const effAll = dem <= 0.001 ? 1 : weightedEff / dem;
        const u = this.util[kind];
        u.sup = cap; u.dem = dem; u.eff = effAll;
      }
    } else {
      // 兜底（未跑过 _rebuildCoverage 时）：沿用旧的全局统计（电/水容量 = 全部接路设施相加）
      const supP = { power: 0, water: 0 };
      for (const f of this.facilities) {
        const d = FAC_DEF[f.type];
        if ((d.cov === 'power' || d.cov === 'water') && facilityConnected(this, f)) supP[d.cov] += facStat(d, facLvOf(f)).capacity * budgetEffect(bud[d.cov] || 1);
      }
      setEff('water', supP.water, pop * 1.0 + jobs * 0.7);
      setEff('power', supP.power, (pop * 0.35 + jobs * 0.45) * pfx.powerDem);
    }
    setEff('trash', sup.trash, (pop * 0.5 + jobs * 0.55) * pfx.trashGen);
    setEff('school', sup.school, pop * 0.55 + jobs * 0.12);
    setEff('health', sup.health, pop * 0.75 + jobs * 0.08);
    setEff('police', sup.police, pop * 0.5 + jobs * 0.12);
    setEff('fire', 0, 0);
  }

  _migrate(dt) {
    let inflow = 0, outflow = 0;
    const happy = this.happiness;
    const unemp = this.tot.unempRate;
    const dR = this.demand.R;
    const actM = this._collectActiveBld() ? this._activeBld : null;
    const actNM = this._activeBldN;
    for (let kk = 0; kk < actNM; kk++) {
      const i = actM[kk];
      if (this.bldLvl[i] === 0 || this.zone[i] !== Z_R) continue;
      const cap = this.jobCapR[i];
      if (cap <= 0) continue;
      const cur = this.dwellers[i];
      const im = zoneCellToMap(i);
      const sv = this.service[im];
      const road = this._adjRoadCellOf(i);
      const tt = road >= 0 ? this.travelTime[road] : 6;
      const rent = clamp(this.landValue[im] / 100, 0, 1);
      const rentF = clamp(1.45 - rent * 0.95, 0.2, 1.15);
      // 与“城市出入口（外部连接）”连通才算真正接通：没有连接口 → 人进不来，已在的会搬走
      const connected = road >= 0 && this.edge.deg[road] > 0 && this._distBorder[road] < Infinity;
      // 迁入由「吸引力」驱动（就业、服务、环境、幸福度），而不是由建设需求信号驱动：
      // 需求信号只决定「要不要新建住房」；住房一旦建成，人们会搬进来住。
      const attr = clamp(1 - unemp * 3.2, 0.05, 1) * clamp(0.5 + (happy - 48) / 80, 0.15, 1.25);
      if (sv > 0.25 && cur < cap && connected && attr > 0.25) {
        const starter = clamp(1 - (this.tot.pop - 60) / 160, 0, 1);
        const rate = (0.115 + 0.17 * starter) * attr * (0.3 + 0.7 * sv) * rentF;
        let add = (cap - cur) * rate * dt;
        if (add > cap - cur) add = cap - cur;
        if (add > 0) { this.dwellers[i] = cur + add; inflow += add; }
      }
      const cur2 = this.dwellers[i];
      let lr = 0.003;
      if (sv < 0.26) lr += 0.022;
      if (tt > 2.2) lr += 0.03 * clamp((tt - 2.2) / 3, 0, 1);
      if (unemp > 0.1) lr += 0.06 * clamp((unemp - 0.1) / 0.2, 0, 1);
      if (dR < 0) lr += 0.035 * clamp(-dR / 40, 0, 1.5);
      if (happy < 42) lr += 0.035 * clamp((42 - happy) / 22, 0, 1.5);
      if (!connected) lr += 0.06;
      let rem = cur2 * Math.min(lr, 0.45) * dt;
      if (rem > cur2) rem = cur2;
      if (rem > 0) { this.dwellers[i] = cur2 - rem; outflow += rem; }
      if (this.dwellers[i] < 0.01) this.dwellers[i] = 0;
    }
    this._inflow.R = inflow;
    this._outflow.R = outflow;
  }

  _updateHappiness() {
    let wSum = 0, sSum = 0, trSum = 0, rentSum = 0, envSum = 0, jobSum = 0, lSum = 0, pSum = 0;
    const unemp = this.tot.unempRate;
    const lv = this.landValue;
    const living = this.living;
    const empLoss = clamp(unemp * 2.5, 0, 1);
    const vacLoss = clamp(this.tot.vacancy * 1.4, 0, 1);
    const pBoost = 0.25 * (this.parkBoost || 0);
    living.fill(0);
    const actH = this._collectActiveBld() ? this._activeBld : null;
    const actNH = this._activeBldN;
    for (let kk = 0; kk < actNH; kk++) {
      const i = actH[kk];
      if (this.bldLvl[i] === 0 || this.zone[i] !== Z_R) continue;
      const im = zoneCellToMap(i);
      const w = Math.max(this.dwellers[i], 0.3);
      wSum += w;
      sSum += w * this.service[im];
      const road = this._adjRoadCellOf(i);
      const tt = road >= 0 ? this.travelTime[road] : 6;
      trSum += w * tt;
      rentSum += w * (lv[im] / 100);
      const envI = (1 - this.pollutionIn[im]) * (1 - 0.5 * this.noise[im]);
      envSum += w * envI;
      jobSum += w * (1 - empLoss) * (1 - vacLoss);
      const busI = Math.min(1, this._covAt(this.cov.bus, im) + 0.7 * this._covAt(this.cov.metro, im) + 0.5 * this._covAt(this.cov.rail, im) + 0.4 * this._covAt(this.cov.air, im));
      const lI = Math.min(1, this._covAt(this.cov.leisure, im) + 0.6 * this._covAt(this.cov.edu, im) + 0.5 * this._covAt(this.cov.park, im) + 0.25 * busI);
      lSum += w * lI;
      pSum += w * this._covAt(this.cov.park, im);
      // 逐栋生活指数（与全城幸福度同一套分项与权重，供幸福度视图着色）；living 存到模拟格
      const li = clamp(100 * (0.29 * this.service[im] + 0.18 * clamp(1 - (tt - 1.2) / 6, 0, 1)
        + 0.14 * clamp(1.15 - (lv[im] / 100) * 0.95, 0, 1) + 0.13 * envI
        + 0.14 * (1 - empLoss) * (1 - vacLoss) + 0.12 * Math.min(1, lI + pBoost)), 0, 100);
      // 模拟格生活指数取该格内住宅生活指数的最大值
      if (li > living[im]) living[im] = li;
    }
    let parts;
    if (wSum <= 0) {
      parts = { service: 0.5, traffic: 0.6, rent: 0.6, env: 0.75, jobs: 0.7 };
      this.happiness = 60;
    } else {
      const s = sSum / wSum, tt = trSum / wSum, rent = rentSum / wSum, env = envSum / wSum, jb = jobSum / wSum;
      parts = {
        service: s,
        traffic: clamp(1 - (tt - 1.2) / 6, 0, 1),
        rent: clamp(1.15 - rent * 0.95, 0, 1),
        env,
        jobs: jb,
        leisure: clamp(lSum / wSum, 0, 1),
      };
      parts.leisure = clamp(parts.leisure + 0.25 * (this.parkBoost || 0), 0, 1);
      this.happiness = clamp(100 * (0.29 * parts.service + 0.18 * parts.traffic + 0.14 * parts.rent + 0.13 * parts.env + 0.14 * parts.jobs + 0.12 * parts.leisure), 0, 100);
    }
    // 政策直接幸福度增减（免费医疗 +3 / 禁烟令 +2 / 夜间经济 0 / 节约用电 −1）
    const pfx = this._polFx || this._syncPolicies();
    if (pfx.happy) this.happiness = clamp(this.happiness + pfx.happy, 0, 100);
    // 旅游吸引力带来少量幸福度加成（公园/休闲/枢纽越丰富越高）
    if (this.tourism) {
      const th = tourismHappy(this.tourism.score);
      if (th) this.happiness = clamp(this.happiness + th, 0, 100);
    }
    this.happinessParts = parts;
  }

  /**
   * 每日生长：新建筑（按分区细格，贴在可建道路第一排的分区格上萌芽）与已有建筑升级/废弃。
   * 规则：
   *   - 新建筑只能落在“临街第一排分区格”（_zoneDepth === 0）且属于可建道路（支路/干道）两侧
   *   - 形状从该分区该等级允许的 LOT_SHAPES 里按 4 个朝向寻找合法矩形（_lotPlan 校验）
   *   - 已有建筑：临街条件失效（道路被拆/改成高速/缩窄到不够宽）时不再升级；其余按吸引力升级
   */
  // =====================================================================
  // 灾害事件：火灾（参考《城市：天际线》的火灾 / 消防）
  //   - 每天：随机建筑可能起火（有消防覆盖则概率大幅降低）
  //   - 火势每天增长；有消防覆盖按覆盖强度扑救，无覆盖只是慢慢自燃
  //   - 火势超过阈值会向邻近建筑蔓延；火势烧满 1 则建筑被烧毁（连带清掉该地块）
  //   - 全部火点存在 this.fires[]，渲染层用 setFireMarks 显示火苗标记
  // =====================================================================
  /** 点燃一栋建筑（返回火点对象；已在该建筑上的火不会重复点燃） */
  igniteBuilding(anchor) {
    if (!(anchor >= 0) || this.bldLvl[anchor] === 0) return null;
    if (this.fires.some((f) => f.anchor === anchor)) return null;
    if (this.fires.length >= FIRE.maxFires) return null;
    const f = { anchor, age: 0, grow: 0, ext: 0, lastSpread: 0 };
    this.fires.push(f);
    const def = FAC_DEF[this.facType[anchor]] || null;
    void def;
    this._emitEvent({ type: 'fire', title: '发生火灾', text: `建筑起火（分区格 ${anchor % ZGRID},${(anchor / ZGRID) | 0}）：消防覆盖内可自动扑灭，否则火势会蔓延烧毁建筑` });
    return f;
  }

  /** 手动扑灭某处火点（供测试/调试/将来的手动灭火工具） */
  extinguishFire(anchor) {
    const k = this.fires.findIndex((f) => f.anchor === anchor);
    if (k < 0) return false;
    this.fires.splice(k, 1);
    return true;
  }

  /** 每天推进火灾：自然熄灭 / 火势增长 / 蔓延 / 烧毁；dt 为天数 */
  _disasterTick(dt) {
    if (this.fires.length === 0 && this.tot.pop < FIRE.minPop) return;
    const cov = this.cov ? this.cov.fire : null;
    const eFire = this.util && this.util.fire ? this.util.fire.eff : 1;
    // ---- 1) 可能引发新火 ----
    //   每栋建筑每天的真实起火概率 = fireRisk(covFire, fireEff)（与抽样次数无关）：
    //   先按「当前建筑数 × 平均起火概率」定出当天候选次数，再随机抽一栋建筑判定，
    //   这样既避免逐栋全扫（O(建筑数)），期望起火数也与概率严格一致。
    if (this.tot.pop >= FIRE.minPop && this._bldN > 0) {
      const ZL = this.ownedZoneList;
      const nb = this._bldN;
      const risk0 = fireRisk(0, eFire); // 上界（无消防覆盖时的概率），实际按被抽中建筑的覆盖再算一次
      const exp = nb * risk0 * dt;
      const tries = Math.max(1, Math.floor(exp + this._fireRng()));
      for (let t = 0; t < tries; t++) {
        let a = -1;
        for (let g = 0; g < 8; g++) { const q = ZL[Math.floor(this._fireRng() * ZL.length)]; if (q >= 0 && this.bldLvl[q] > 0) { a = q; break; } }
        if (a < 0) continue;
        if (this.fires.some((f) => f.anchor === a)) continue;
        const im = zoneCellToMap(a);
        const risk = fireRisk(cov ? cov[im] : 0, eFire);
        // 以「无消防覆盖概率」为抽样基准：实际概率 / 基准 = 消防带来的下降比例
        if (this._fireRng() < risk / Math.max(risk0, 1e-9)) this.igniteBuilding(a);
      }
    }
    // ---- 2) 逐个火点推进 ----
    for (let k = this.fires.length - 1; k >= 0; k--) {
      const f = this.fires[k];
      const a = f.anchor;
      if (!(a >= 0) || this.bldLvl[a] === 0) { this.fires.splice(k, 1); continue; } // 建筑没了（被拆/已烧毁）
      const im = zoneCellToMap(a);
      const cf = cov ? cov[im] : 0;
      f.age += dt;
      // 扑灭 vs 增长：有覆盖 → 扑救进度追上火势；没覆盖 → 火势增长
      const fight = fireFightProgress(cf, eFire);
      if (fight > FIRE.growPerDay) {
        // 消防够快：把 ext 推进并压低火势；火势被压到 0 且 ext 到 1 → 扑灭
        f.ext = Math.min(1, f.ext + fight * dt);
        f.grow = Math.max(0, f.grow - fight * 0.75 * dt);
        if (f.ext >= 1 && f.grow <= 0.02) { this.fires.splice(k, 1); continue; }
        continue;
      }
      f.grow = Math.min(1, f.grow + FIRE.growPerDay * dt);
      f.ext = Math.max(0, f.ext - 0.05 * dt);
      // 烧到阈值 → 向邻近建筑蔓延
      if (fireSpreads(f.grow)) {
        f.lastSpread = (f.lastSpread || 0) + dt;
        if (f.lastSpread >= 1) {
          f.lastSpread = 0;
          const nb = this._fireNeighbors(a);
          for (const na of nb) {
            if (this._fireRng() < FIRE.spreadChance) this.igniteBuilding(na);
          }
        }
      }
      // 烧满 → 建筑烧毁（清掉地块 + 事件）
      if (f.grow >= 1) {
        this._destroyBuilding(a);
        this.fires.splice(k, 1);
        this._emitEvent({ type: 'fire', title: '建筑被烧毁', text: `一栋建筑烧毁（分区格 ${a % ZGRID},${(a / ZGRID) | 0}）：消防覆盖不足，记得补消防站` });
      }
    }
  }

  /** 找某建筑附近（曼哈顿 3 格内）其他建筑锚点（蔓延目标） */
  _fireNeighbors(anchor) {
    const out = [];
    const ax = anchor % ZGRID, ay = (anchor / ZGRID) | 0;
    const ZL = this.ownedZoneList;
    for (let k = 0; k < ZL.length; k++) {
      const a = ZL[k];
      if (a === anchor || this.bldLvl[a] === 0) continue;
      const dx = Math.abs((a % ZGRID) - ax), dy = Math.abs(((a / ZGRID) | 0) - ay);
      if (dx + dy <= 3) out.push(a);
    }
    return out;
  }

  _grow(dt, budgetMs = 0) {
    const rng = this.rng;
    const D = this.demand;
    const pop = this.tot.pop;
    // 遍历已购分区格（与旧实现同一份列表与顺序：保证「直接写 city.zone」的调用方 / 测试结果不变）
    const zc = this.ownedZoneList;
    const zn = zc.length;
    // 大城 26 万分区格要 40~50ms → 按预算分片（未完成返回 false，下次从 _growCursor 续跑）。
    // 分片期间 _activeDirty/新建建筑可能改动 zc 引用的内容，但 ownedZoneList 本身在 tick 内不变；
    // 游标直接指向 ownedZoneList 下标。
    const t0g = budgetMs > 0 ? perfNow() : 0;
    const list = zc;
    let k0 = budgetMs > 0 && this._growCursor > 0 ? this._growCursor : 0;
    for (let kk = k0; kk < zn; kk++) {
      if (budgetMs > 0 && (kk & 255) === 255 && perfNow() - t0g > budgetMs) { this._growCursor = kk; return false; }
      const a = list[kk];
      const z = this.zone[a];
      if (z === 0) continue;
      const lv = this.bldLvl[a];
      const im = zoneCellToMap(a);
      if (this.road[im] || this.facType[im] || this.terrain[im] === 2) continue;

      if (lv === 0) {
        // ---------- 新建筑生长 ----------
        // 只从“临街第一排”的分区格萌芽；已被其他地块占用的格跳过
        if (this.lotRoot[a] >= 0) continue;
        if (this._zoneDepth(a) !== 0) continue;
        if (!this._zoneCellOnStreet(a)) continue;
        // 该分区格是否已经有楼（被同一格内其他锚点占用的情况）
        if (this._anchorInMap(im) === a) continue;
        // 必须接入外部连接口（城市出入口）：道路孤立/没有连接时不长楼（否则就是凭空冒出来）
        const adjRoad = this._adjRoadCellOf(a);
        if (adjRoad < 0 || this._distBorder[adjRoad] >= Infinity) continue;
        const dem = z === Z_R ? D.R : z === Z_C ? D.C : D.I;
        if (dem < 5) continue;
        const sv = this.service[im];
        const tf = this.trafficFactor[im];
        let p = 0;
        if (z === Z_R) {
          if (sv < 0.25) continue;
          const starter = clamp(1 - (pop - 40) / 160, 0, 1);
          p = (0.075 + 0.1 * starter) * clamp(dem / 100, 0, 1.25) * (0.25 + 0.75 * sv) * (0.45 + 0.55 * tf) * (pop < 80 ? 1.4 : 1);
        } else if (z === Z_C) {
          if (tf < 0.5) continue;
          p = 0.07 * clamp(dem / 100, 0, 1.25) * (0.4 + 0.6 * tf) * (pop > 25 ? 1 : 0.05);
        } else {
          if (tf < 0.45) continue;
          p = 0.07 * clamp(dem / 100, 0, 1.25) * (0.4 + 0.6 * tf) * (pop > 25 ? 1 : 0.4);
        }
        // 住房空置高时不再扩张（空置率 25% 开始刹车，42% 停止）
        if (z === Z_R) p *= clamp((0.42 - this.tot.vacancy) / 0.18, 0, 1);
        // 分区细格每模拟格 2×2、临街面是原来的 2 倍 → 生长概率折半，保持与旧版相近的街区演变节奏
        p *= 0.5;
        if (rng() >= p * dt) continue;
        // 新建筑：优先 1 级小块起步；需求旺时直接落一块更大的（2 级底商/小楼）
        let plan = this._lotPlan(a, 1, true, false);
        if (plan && dem > 24 && rng() < 0.42) {
          const big = this._lotPlan(a, 2, true, false);
          if (big) plan = big;
        }
        if (!plan) continue;
        const anchor = this._canonAnchor(plan);
        const units = plan.cells.length;
        this.bldLvl[anchor] = plan.lv;
        this._activeDirty = true;
        this.bldAge[anchor] = 0;
        this.bldPenalty[anchor] = 0;
        this.bldStyle[anchor] = ((anchor * 2654435761 + Math.floor(this.day) * 97) >>> 0) % 8;
        this._applyLot(anchor, plan);
        this._bldN = (this._bldN || 0) + 1;
        if (z === Z_R) this.dwellers[anchor] = 0.4 * units;
        if (z === Z_I) this.dirty.coverage = true;
        continue;
      }
      // 只处理锚点格
      if (this.lotRoot[a] !== a) continue;
      // 已建成建筑若与外部连接断开：不再升级（会随人口迁出而空置）
      const adjA = this._adjRoadCellOf(a);
      const linked = adjA >= 0 && this._distBorder[adjA] < Infinity;

      // ---------- 已有建筑：升级 / 废弃 ----------
      this.bldAge[a] += dt;
      const sv = this.service[im];
      const tf = this.trafficFactor[im];
      const roadAdj = this._adjRoadBonusCell(a);
      const rent = clamp(this.landValue[im] / 100, 0, 1);
      const pin = this.pollutionIn[im];
      const noise = Math.min(1, this.noise[im]);
      // 建筑个体差异（静态，避免每帧抖动导致升级概率偏低）
      const rsi = 0.9 + 0.1 * ((a * 2654435761) % 1000) / 1000;

      if (z === Z_R) {
        // 居住吸引度：临路与连通、服务、房租压力、环境（远离工业污染与噪声）
        const envR = clamp(0.55 + 0.75 * tf + (roadAdj >= 2 ? 0.15 : 0) - 0.45 * pin - 0.3 * noise, 0.3, 1.9);
        const rentF = clamp(1.28 - rent * 0.5, 0.6, 1.2);
        const serviceF = 0.4 + 1.05 * Math.pow(sv, 1.15);
        const rdi = clamp(1 + D.R / 90, 0.6, 1.4);
        const amen = 1 + 0.1 * Math.min(1, this._covAt(this.cov.leisure, im)) + 0.06 * Math.min(1, this._covAt(this.cov.edu, im));
        const appeal = envR * rentF * serviceF * rdi * rsi * amen;
        if (appeal > 1.12) this.bldPenalty[a] = Math.max(0, this.bldPenalty[a] - dt * 0.05);
        else if (appeal < 0.8) this.bldPenalty[a] = Math.min(1.2, this.bldPenalty[a] + dt * 0.03);
        if (this.bldPenalty[a] > 0.9) { this._destroyBuilding(a); continue; }
        if (linked && lv < MAX_LV && this.bldAge[a] > 4 && !(this.fires && this.fires.length && this.fires.some((f) => f.anchor === a))) {
          const req = [0, 0.86, 1.12, 1.34, 1.56][lv];
          if (appeal > req && rng() < clamp((appeal - req) * 0.55, 0, 0.32) * dt) this._tryUpgrade(a, lv + 1);
        }
      } else {
        const isC = z === Z_C;
        const env = clamp(0.55 + 0.6 * tf + (roadAdj >= 2 ? 0.18 : roadAdj === 1 ? 0 : -0.1) - (isC ? 0.25 : 0.1) * pin - (isC ? 0.1 : 0) * noise, 0.3, 1.7);
        const serviceF = 0.4 + 1.0 * Math.pow(sv, 1.15);
        const rdi = clamp(1 + (isC ? D.C : D.I) / 75, 0.6, 1.4);
        const amenI = z === Z_I ? 1 + 0.07 * Math.min(1, this._covAt(this.cov.clean, im)) : 1 + 0.1 * Math.min(1, this._covAt(this.cov.leisure, im)) + 0.06 * Math.min(1, this._covAt(this.cov.edu, im));
        const appeal = env * serviceF * rdi * rsi * amenI;
        if (appeal > 1.08) this.bldPenalty[a] = Math.max(0, this.bldPenalty[a] - dt * 0.05);
        else if (appeal < 0.78) this.bldPenalty[a] = Math.min(1.2, this.bldPenalty[a] + dt * 0.026);
        if (this.bldPenalty[a] > 0.95) { this._destroyBuilding(a); continue; }
        if (linked && lv < MAX_LV && this.bldAge[a] > 4 && !(this.fires && this.fires.length && this.fires.some((f) => f.anchor === a))) {
          const req = [0, 0.84, 1.08, 1.3, 1.5][lv];
          if (appeal > req && rng() < clamp((appeal - req) * 0.5, 0, 0.28) * dt) this._tryUpgrade(a, lv + 1);
        }
      }
    }
    this._growCursor = -1;
    return true;
  }

  /**
   * 尝试升级到 nlv：寻找合法的新地块矩形（优先沿用旧形状/旧位置），可吸收等级更低的相邻同分区地块。
   * 升级受道路 maxFrontage 限制：道路太窄（支路）时，地块沿街宽不能超过 4 个分区格。
   */
  _tryUpgrade(anchor, nlv) {
    const oldLv = this.bldLvl[anchor];
    const isR = this.zone[anchor] === Z_R;
    const oldDwell = this.dwellers[anchor] || 0;
    const oldStyle = this.bldStyle[anchor] || 0;
    const oldSh = this._shapeOf(anchor);
    let plan = this._lotPlan(anchor, nlv, false, true);
    if (!plan) return false;
    // 合并被吸收建筑：人口并入新楼
    let extraDwell = 0;
    if (plan.absorbed && plan.absorbed.length) {
      for (const a of plan.absorbed) {
        if (isR) extraDwell += this.dwellers[a] || 0;
        this._destroyBuilding(a);
      }
    }
    this._clearLotAnchor(anchor);
    this.bldLvl[anchor] = 0;
    this.dwellers[anchor] = 0;
    const na = this._canonAnchor(plan);
    this.bldLvl[na] = nlv;
    this._activeDirty = true;
    this.bldAge[na] = 0;
    this.bldPenalty[na] = 0;
    this.bldStyle[na] = oldStyle || ((na * 7 + nlv * 3) % 8);
    this._applyLot(na, plan);
    if (isR) {
      // 人口上限按「占地面积（分区格）× 等级密度」算；升级后把旧人口并进来（不超过新容量）
      const cap = PER_LOT.R * plan.cells.length * (LV_DENSITY[nlv] || 1);
      this.dwellers[na] = Math.min(cap, oldDwell + extraDwell);
    }
    this.dirty.coverage = true; // 工业污染源随建筑等级/存在变化
    return true;
  }

  _budget(dt) {
    const t = this.tot;
    const m = this.month;
    const pfx = this._polFx || this._syncPolicies();
    // 政策：大企业优惠（工商业税收 −6%）、垃圾分类回收（税基 +2%）
    const taxR = t.pop * TAX_BASE.R * this.tax.R / 100;
    const taxC = t.jobsC * TAX_BASE.C * this.tax.C / 100 * pfx.taxMulC;
    const taxI = t.jobsI * TAX_BASE.I * this.tax.I / 100 * pfx.taxMulI;
    let upRoad = 0;
    let tollCells = 0;
    { const L = this.ownedMapList; for (let k = 0; k < L.length; k++) { const i = L[k]; if (this.road[i]) { upRoad += roadUpkeep(this.road[i], this.roadElev[i] | 0); if (this.over[i]) upRoad += roadUpkeep(this.over[i], this.overElev[i] | 0); if (this.roadTunnel[i]) upRoad += GRADE.tunnelUpkeep; const rk2 = roadRank(this.road[i]); if (rk2 >= 7) tollCells++; } } }
    let upFac = 0;
    { const L = this.ownedMapList; for (let k = 0; k < L.length; k++) { const i = L[k]; if (this.signal[i] === 1) upFac += SIGNAL.upkeep; } }
    // 部门预算：拨款倍率同时缩放该部门的设施维护费（省预算 = 少花钱但服务打折）
    const bud2 = this.budget || normalizeBudget(null);
    for (const f of this.facilities) {
      const d = FAC_DEF[f.type];
      const bm = BUDGET_KEYS.includes(d.cov) ? (bud2[d.cov] || 1) : 1;
      upFac += facStat(d, facLvOf(f)).upkeep * bm;
    }
    for (const l of this.lines) upFac += (TRANSIT.lineTypes[l.type] ? TRANSIT.lineTypes[l.type].upkeep : 1) * l.len;
    // 站点线路（公交环线/地铁线/铁路线）：按线路长度计维护费
    for (const r of this.routes) { const ld = TRANSIT.lineTypes[r.type]; if (ld) upFac += ld.upkeep * r.len; }
    for (const t of this.tracks) upFac += TRANSIT[t.type].upkeep * t.len; // 旧版独立轨道（仅旧存档迁移前存在）
    // 政策：道路收费（高速/快速路每格每天小额收入）、政策维护费（记入 upFac）
    const tollRev = pfx.tollPerCell ? tollCells * pfx.tollPerCell : 0;
    const upPol = pfx.upkeep || 0;
    // 贷款还款：每日等额月供 ÷ 30，计入支出（不修改 money，由 _repayLoans 统一扣除）
    const loanDaily = this.loans && this.loans.length ? this.loanDaily() : 0;
    // 旅游收入：游客数 × 人均消费（计入预算的营收，同时记 finance.tourism）
    const tourRev = this.tourism ? (this.tourism.revenue || 0) : 0;
    const rev = taxR + taxC + taxI + tollRev + tourRev;
    const totUpFac = upFac + upPol;
    this.finance.taxR = taxR; this.finance.taxC = taxC; this.finance.taxI = taxI;
    this.finance.upRoad = upRoad; this.finance.upFac = totUpFac;
    this.finance.upPol = upPol; this.finance.toll = tollRev;
    this.finance.tourism = tourRev;
    this.finance.loan = loanDaily;
    this.finance.rev = rev; this.finance.net = rev - upRoad - totUpFac - loanDaily;
    this.money += this.finance.net * dt;
    m.taxR += taxR * dt; m.taxC += taxC * dt; m.taxI += taxI * dt;
    m.upkeepRoad += upRoad * dt; m.upkeepFac += totUpFac * dt;
  }

  _stats(dt) {
    const t = this.tot;
    const m = this.month;
    const L = this._last;
    m.inflow += this._inflow.R * dt;
    m.outflow += this._outflow.R * dt;
    m.trips += L.trips * dt;
    m.tripTime += L.tripTime * dt;
    m.extTrips += L.extTrips * dt;
    m.maxVT = Math.max(m.maxVT, this.peak.maxVT);
    m.unempSum += t.unempRate * dt;
    m.happySum += this.happiness * dt;
    m.goods += t.goodsRatio * dt;
    m.days += dt;

    const next = MILESTONES[this.milestone + 1];
    if (next && t.pop >= next.pop) {
      this.milestone++;
      this.money += next.reward;
      this.events.push({ type: 'milestone', title: `里程碑：${next.name}`, text: `人口突破 ${next.pop}，获得奖励 $${next.reward.toLocaleString()}`, day: Math.floor(this.day) });
    }
    if (m.days >= 30) {
      const snap = {
        month: this.history.length + 1,
        day: Math.floor(this.day),
        pop: Math.round(t.pop),
        money: Math.round(this.money),
        happiness: Math.round(this.happiness),
        unemp: +(m.unempSum / m.days).toFixed(3),
        avgTime: m.trips > 0 ? +(m.tripTime / m.trips).toFixed(2) : 0,
        income: Math.round(m.taxR + m.taxC + m.taxI),
        expense: Math.round(m.upkeepRoad + m.upkeepFac),
        net: Math.round(m.taxR + m.taxC + m.taxI - m.upkeepRoad - m.upkeepFac),
        inflow: Math.round(m.inflow),
        outflow: Math.round(m.outflow),
        demand: { R: Math.round(this.demand.R), C: Math.round(this.demand.C), I: Math.round(this.demand.I) },
        maxVT: +m.maxVT.toFixed(2),
        jobs: Math.round(t.jobs),
        rCapacity: Math.round(t.rCapacity),
      };
      this.history.push(snap);
      if (this.history.length > 180) this.history.shift();
      this.month = this._newMonth();
    }
  }

  // =====================================================================
  // 存档
  // =====================================================================
  toJSON() {
    // v3：世界 256×256；只保存「已拥有范围」矩形内的数据（初始 48×48 → 与旧档大小一致），
    //     未购区域的地形由 seed 重新生成（hgt/terrain 不存未购部分）。
    const b = this.ownedBounds();
    const x0 = b.x0, y0 = b.y0, w = b.x1 - x0 + 1, h = b.y1 - y0 + 1;
    const cutM = (arr) => { const out = new Array(w * h); for (let y = 0; y < h; y++) { const row = (y0 + y) * GRID + x0; for (let x = 0; x < w; x++) out[y * w + x] = arr[row + x]; } return out; };
    const M = (v) => (typeof v === 'number' ? Math.round(v * 10000) / 10000 : v);
    const cutMapR = (arr) => { const out = new Array(w * h); for (let y = 0; y < h; y++) { const row = (y0 + y) * GRID + x0; for (let x = 0; x < w; x++) out[y * w + x] = M(arr[row + x]); } return out; };
    const cutMapF = (arr) => { const out = new Array(w * h); for (let y = 0; y < h; y++) { const row = (y0 + y) * GRID + x0; for (let x = 0; x < w; x++) out[y * w + x] = arr[row + x]; } return out; };
    const zw = w * ZSUB, zh = h * ZSUB, zx0 = x0 * ZSUB, zy0 = y0 * ZSUB;
    const cutZ = (arr) => { const out = new Array(zw * zh); for (let y = 0; y < zh; y++) { const row = (zy0 + y) * ZGRID + zx0; for (let x = 0; x < zw; x++) out[y * zw + x] = arr[row + x]; } return out; };
    const cutZF = (arr) => { const out = new Array(zw * zh); for (let y = 0; y < zh; y++) { const row = (zy0 + y) * ZGRID + zx0; for (let x = 0; x < zw; x++) out[y * zw + x] = M(arr[row + x]); } return out; };
    return {
      v: 3, seed: this.seed, zg: ZGRID, grid: GRID,
      owned: Array.from(this.owned),
      rect: { x0, y0, w, h },
      terrain: cutM(this.terrain), hgt: cutMapR(this.hgt),
      // 道路纵断面：保存「未被削填的原自然地形」与每格削填量，读档后能精确还原（削填不固化进地形）
      gradeNat: this._gradeNat ? cutMapR(this._gradeNat) : null,
      gradeDelta: this._gradeDelta ? cutMapR(this._gradeDelta) : null,
      zone: cutZ(this.zone), road: cutM(this.road), roadLink: cutM(this.roadLink),
      strokes: this.roadStrokes.map((st) => ({ t: st.t, p: st.p, c: st.cells })),
      roadElev: cutM(this.roadElev), roadDir: cutM(this.roadDir), roadLanes: cutM(this.roadLanes), signal: cutM(this.signal),
      over: cutM(this.over), overElev: cutM(this.overElev), overAxis: cutM(this.overAxis), icMask: cutM(this.icMask),
      fac: this.facilities.map((f) => ({ t: f.type, x: f.x, y: f.y, lv: facLvOf(f) })),
      lvl: cutZ(this.bldLvl), age: cutZF(this.bldAge), pen: cutZF(this.bldPenalty),
      dwellers: cutZ(this.dwellers),
      root: cutZ(this.lotRoot), unit: cutZ(this.lotUnit), span: cutZ(this.lotSpan), side: cutZ(this.lotSide),
      depth: cutZ(this.lotDepth), style: cutZ(this.bldStyle),
      lx0: cutZ(this.lotX0), ly0: cutZ(this.lotY0),
      jobsC: cutZF(this.jobsC), jobsI: cutZF(this.jobsI), reach: cutZF(this.reachCap), transit: cutZF(this.transit),
      money: this.money, tax: this.tax, policies: { ...this.policies }, loans: this.loans.map((l) => ({ key: l.key, amount: l.amount, rate: l.rate, months: l.months, left: l.left, monthly: l.monthly, paid: l.paid, acc: l._acc || 0 })), budget: { ...this.budget }, fires: this.fires.map((f) => ({ anchor: f.anchor, age: f.age, grow: f.grow, ext: f.ext, lastSpread: f.lastSpread })), day: this.day, clock: this.clock, milestone: this.milestone, history: this.history,
      rngState: this.rng.s,
      fireRngState: this._fireRng ? this._fireRng.s : undefined,
      happiness: this.happiness,
      demandR: this.demand.R, demandC: this.demand.C, demandI: this.demand.I,
      eduBoost: this.eduBoost, parkBoost: this.parkBoost,
      util: JSON.parse(JSON.stringify(this.util)),
      congestion: cutMapF(this.congestion),
      lines: this.lines.map((l) => ({ id: l.id, type: l.type, cells: l.cells })),
      tracks: this.tracks.map((t) => ({ id: t.id, type: t.type, cells: t.cells })),
      routes: this.routes.map((r) => ({ id: r.id, type: r.type, stops: r.stops, cells: r.cells, loop: !!r.loop })),
    };
  }

  /**
   * 读档：
   *   - v3（当前）：世界 256×256；数据为「已拥有范围」矩形裁剪（rect: x0,y0,w,h 为模拟格）+ owned 地块位图
   *   - v2：旧 48×48 世界（96×96 分区格）全量数组 → 放到世界左上角 48×48（初始 3×3 地块）并迁移
   *   - v1：旧 48×48 建筑索引 → 同上，建筑放大 ×2 到分区格
   *   - 无 rect 的 v2 数组若长度已是 256 世界尺寸（测试构造）→ 直接按 256 网格读入
   */
  loadJSON(s) {
    this._tickGen = null; // 读档：放弃可能进行中的时间片（旧城市的半天状态不能串到新城市）
    this.reset(s.seed || 20261231);
    // 未购区域地形：先按 seed 重新生成，再用存档里的已购区域数据覆盖
    this.hgt.set(generateHeight(s.seed || 20261231, mulberry32((s.seed || 20261231) ^ 0x9e3779b9)));
    fillTerrainTypes(this.hgt, this.terrain);
    if (s.owned && s.owned.length === PARCEL_COUNT) {
      this.owned.set(s.owned);
      this.parcelsOwned = 0;
      for (let i = 0; i < PARCEL_COUNT; i++) if (this.owned[i]) this.parcelsOwned++;
      this._refreshOwnedExtents();
    }
    const isV3 = s.v >= 3 && s.rect && s.zone && s.zone.length === s.rect.w * ZSUB * s.rect.h * ZSUB;
    if (isV3) {
      const { x0, y0, w, h } = s.rect;
      const zw = w * ZSUB, zh = h * ZSUB, zx0 = x0 * ZSUB, zy0 = y0 * ZSUB;
      const putM = (arr, dst) => { if (!arr) return; for (let y = 0; y < h; y++) { const row = (y0 + y) * GRID + x0; const sr = y * w; for (let x = 0; x < w; x++) dst[row + x] = arr[sr + x]; } };
      const putZ = (arr, dst) => { if (!arr) return; for (let y = 0; y < zh; y++) { const row = (zy0 + y) * ZGRID + zx0; const sr = y * zw; for (let x = 0; x < zw; x++) dst[row + x] = arr[sr + x]; } };
      putM(s.terrain, this.terrain);
      putM(s.hgt, this.hgt);
      // 纵断面：先恢复「自然地形快照」与上次削填量，并把 hgt 还原成自然地形；
      // 之后 _rebuildRoadMasks 里 buildRoadGrade 会按同一套规则重算削填 → 结果与存档前一致
      if (s.gradeNat) {
        const nat = this._gradeNat || (this._gradeNat = new Float32Array(N));
        const dl = this._gradeDelta || (this._gradeDelta = new Float32Array(N));
        putM(s.gradeNat, nat); putM(s.gradeDelta, dl);
        // hgt 里含削填：减掉削填量还原自然地形（若数值一致）
        for (let y = 0; y < h; y++) {
          const row = (y0 + y) * GRID + x0;
          for (let x = 0; x < w; x++) {
            const i = row + x;
            if (Math.abs(dl[i]) > 1e-6 && Math.abs(this.hgt[i] - (nat[i] + dl[i])) < 1e-2) this.hgt[i] = nat[i];
          }
        }
      }
      putM(s.road, this.road); putM(s.roadLink, this.roadLink);
      putM(s.roadElev, this.roadElev); putM(s.roadDir, this.roadDir); putM(s.roadLanes, this.roadLanes); putM(s.signal, this.signal);
      if (s.icMask) putM(s.icMask, this.icMask);
      if (s.over) putM(s.over, this.over);
      if (s.overElev) putM(s.overElev, this.overElev);
      if (s.overAxis) putM(s.overAxis, this.overAxis);
      putZ(s.zone, this.zone);
      putZ(s.lvl, this.bldLvl); putZ(s.age, this.bldAge); putZ(s.pen, this.bldPenalty);
      putZ(s.dwellers, this.dwellers);
      putZ(s.root, this.lotRoot); putZ(s.unit, this.lotUnit); putZ(s.span, this.lotSpan); putZ(s.side, this.lotSide);
      putZ(s.depth, this.lotDepth); putZ(s.style, this.bldStyle);
      putZ(s.jobsC, this.jobsC); putZ(s.jobsI, this.jobsI);
      if (s.reach) { putZ(s.reach, this.reachCap); const ZLr = this.ownedZoneList; for (let q = 0; q < ZLr.length; q++) { const a = ZLr[q]; if (this.bldLvl[a] > 0 && this.zone[a] === Z_R) this._scanned[a] = 1; } }
      if (s.transit) putZ(s.transit, this.transit);
      putZ(s.lx0, this.lotX0); putZ(s.ly0, this.lotY0);
      if (s.congestion) putM(s.congestion, this.congestion);
      // 已购区域的地形类型以存的数据为准；未购区域保持由高度场派生
      if (s.terrain) { for (let y = 0; y < h; y++) { const row = (y0 + y) * GRID + x0; const sr = y * w; for (let x = 0; x < w; x++) this.terrain[row + x] = s.terrain[sr + x]; } }
      if (s.strokes) for (const st of s.strokes) this.addStroke(st.t, st.p.map(([x, y]) => ({ x, y })), st.c);
    } else {
      // 旧格式：v1 / v2（48×48 世界）→ 放到世界左上角 48×48（初始 3×3 地块）
      const oldGrid = 48; // 旧世界边长
      const fits = (arr, len) => arr && arr.length === len;
      const newGrid = (s.v >= 2 && s.zg === ZGRID && s.zone && s.zone.length === ZN); // 已是 256 世界的旧 v2（测试）
      if (newGrid) {
        this.zone.set(s.zone);
        if (s.root) this.lotRoot.set(s.root);
        if (s.unit) this.lotUnit.set(s.unit);
        if (s.span) this.lotSpan.set(s.span);
        if (s.side) this.lotSide.set(s.side);
        if (s.depth) this.lotDepth.set(s.depth);
        if (s.style) this.bldStyle.set(s.style);
        if (s.lx0) this.lotX0.set(s.lx0);
        if (s.ly0) this.lotY0.set(s.ly0);
        for (let i = 0; i < ZN; i++) {
          this.bldLvl[i] = s.lvl[i] || 0;
          this._activeDirty = true;
          this.bldAge[i] = s.age[i] || 0;
          this.bldPenalty[i] = s.pen[i] || 0;
          this.dwellers[i] = s.dwellers[i] || 0;
        }
        if (s.road) this.road.set(s.road);
        if (s.roadLink) this.roadLink.set(s.roadLink);
        if (s.roadElev) this.roadElev.set(s.roadElev);
        if (s.roadDir) this.roadDir.set(s.roadDir);
        if (s.roadLanes) this.roadLanes.set(s.roadLanes);
        if (s.signal) this.signal.set(s.signal);
        if (s.terrain) this.terrain.set(s.terrain);
        if (s.hgt) this.hgt.set(s.hgt);
        if (s.strokes) for (const st of s.strokes) this.addStroke(st.t, st.p.map(([x, y]) => ({ x, y })), st.c);
      } else {
        // 48 网格旧档：map (mx,my) → world (mx,my)（左上角）
        const oldZone = s.zone || [];
        for (let y = 0; y < oldGrid; y++) for (let x = 0; x < oldGrid; x++) {
          const z = oldZone[y * oldGrid + x] || 0;
          if (z === 0) continue;
          for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) this.zone[(y * 2 + qy) * ZGRID + (x * 2 + qx)] = z;
          this._activeDirty = true;
        }
        const oldTerrain = s.terrain || [];
        for (let y = 0; y < oldGrid; y++) for (let x = 0; x < oldGrid; x++) {
          const i = y * oldGrid + x;
          const wi = y * GRID + x;
          if (oldTerrain[i] !== undefined) this.terrain[wi] = oldTerrain[i];
          if (s.hgt && s.hgt[i] !== undefined) this.hgt[wi] = s.hgt[i];
        }
        for (let y = 0; y < oldGrid; y++) for (let x = 0; x < oldGrid; x++) {
          const i = y * oldGrid + x, wi = y * GRID + x;
          if (s.road) this.road[wi] = s.road[i] || 0;
          if (s.roadLink) this.roadLink[wi] = s.roadLink[i] || 0;
          if (s.roadElev) this.roadElev[wi] = s.roadElev[i] || 0;
          if (s.roadDir) this.roadDir[wi] = s.roadDir[i] || 0;
          if (s.roadLanes) this.roadLanes[wi] = s.roadLanes[i] || 0;
          if (s.signal) this.signal[wi] = s.signal[i] || 0;
        }
        if (s.strokes) for (const st of s.strokes) this.addStroke(st.t, st.p.map(([x, y]) => ({ x, y })), st.c);
        this._migrateOldBuildings(s, oldGrid);
      }
    }
    this._bldN = 0;
    const ML = this.ownedZoneList;
    for (let k = 0; k < ML.length; k++) if (this.bldLvl[ML[k]] > 0) this._bldN++;
    for (const f of (s.fac || [])) {
      const idx = this.facilities.length;
      const def = FAC_DEF[f.t];
      for (let dy = 0; dy < def.size; dy++) for (let dx = 0; dx < def.size; dx++) {
        const i = (f.y + dy) * GRID + (f.x + dx);
        this.facType[i] = f.t;
        this.facIdx[i] = idx;
      }
      this.facilities.push({ type: f.t, x: f.x, y: f.y, idx, s: def.size, lv: Math.max(1, Math.min(FAC_MAX_LV, (f.lv | 0) || 1)) });
      this.facCount[f.t]++;
    }
    this.money = s.money;
    this.tax = { ...s.tax };
    this.policies = normalizePolicies(s.policies);
    this._syncPolicies();
    this.loans = (s.loans || []).map((l) => ({ key: l.key, amount: l.amount, rate: l.rate, months: l.months, left: l.left, monthly: l.monthly, paid: l.paid || 0, _acc: l.acc || 0 }));
    this.budget = normalizeBudget(s.budget);
    this.fires = (s.fires || []).map(normalizeFire).filter(Boolean);
    this.day = s.day || 0;
    this.clock = (typeof s.clock === 'number' && isFinite(s.clock)) ? normHour(s.clock) : DAY.startHour;
    this.milestone = s.milestone || 0;
    this.history = s.history || [];
    if (typeof s.rngState === 'number') this.rng.s = s.rngState >>> 0;
    if (typeof s.fireRngState === 'number') this._fireRng.s = s.fireRngState >>> 0;
    if (s.congestion && s.congestion.length === N) this.congestion.set(s.congestion);
    if (s.lines) for (const l of s.lines) {
      const line = { id: l.id, type: l.type, cells: l.cells, len: l.cells.length, ridersToday: 0 };
      this.lines.push(line);
      const kind = l.type === 'bus' ? 1 : l.type === 'taxi' ? 2 : 3;
      for (const [x, y] of l.cells) this.lineKind[y * GRID + x] = kind;
    }
    if (s.tracks) for (const t of s.tracks) {
      // 恢复 tracks 列表，并确保对应轨道格在路网里（旧档没有路网轨道格 → 迁移写入）
      this.tracks.push({ id: t.id, type: t.type, cells: t.cells, len: t.cells.length });
      const roadId = t.type === 'metro' ? 9 : 10;
      const tt = t.type === 'metro' ? 1 : 2;
      for (const [x, y] of t.cells) {
        const wi = y * GRID + x;
        if (this.inb(x, y) && (this.road[wi] === 0 || isTrackRoad(this.road[wi]))) this.road[wi] = roadId;
        this.trackType[wi] = tt;
      }
    }
    if (s.routes) for (const r of s.routes) {
      const cells = (r.cells || []).map((q) => [q[0], q[1]]);
      this.routes.push({
        id: r.id, type: r.type, stops: (r.stops || []).map((q) => [q[0], q[1]]),
        cells, len: cells.length, loop: !!r.loop, ridersToday: 0, built: true,
        anchors: cells.length ? [cells[0][1] * GRID + cells[0][0], cells[cells.length - 1][1] * GRID + cells[cells.length - 1][0]] : [],
      });
    }
    this.dirty.transit = true;
    if (typeof s.happiness === 'number') this.happiness = s.happiness;
    if (typeof s.demandR === 'number') { this.demand.R = s.demandR; this.demand.C = s.demandC; this.demand.I = s.demandI; }
    if (typeof s.eduBoost === 'number') this.eduBoost = s.eduBoost;
    if (typeof s.parkBoost === 'number') this.parkBoost = s.parkBoost;
    if (typeof s.rngState === 'number') this.rng.s = s.rngState >>> 0;
    if (s.util) for (const k of Object.keys(this.util)) if (s.util[k]) Object.assign(this.util[k], s.util[k]);
    this.dirty.graph = true;
    this.dirty.coverage = true;
    this._hasFlow = false;
    this._rebuildGraph();
    this._rebuildCoverage();
    this._syncPop();
    // 与 tickDay 同序：先 _applyTransit（算 hubBonus 等，影响 _computeJobs 的岗位目标），再 _computeJobs → _matchLabor，
    // 这样读档后的 transit / commuters / 岗位数与连续模拟城市完全一致（存档确定性）。
    this._applyTransit();
    this._computeJobs();
    this._matchLabor();
  }

  /** 旧版（48×48 建筑索引）存档迁移到分区格：建筑与地块整体 ×2 放大，再重新校验地块 */
  _migrateOldBuildings(s, oldGrid = 48) {
    const oldN = oldGrid * oldGrid;
    const oldSide = s.side || new Uint8Array(oldN);
    const oldSpan = s.span || new Uint8Array(oldN);
    const oldDepth = s.depth || new Uint8Array(oldN);
    const oldLvl = s.lvl || new Uint8Array(oldN);
    const anchors = [];
    for (let mi = 0; mi < oldN; mi++) {
      if (!oldLvl[mi]) continue;
      const mx = mi % oldGrid, my = (mi / oldGrid) | 0;
      const a = (my * ZSUB) * ZGRID + mx * ZSUB;
      const aW = Math.max(1, oldSpan[mi] || 1) * ZSUB, aD = Math.max(1, oldDepth[mi] || 1) * ZSUB;
      const side = String.fromCharCode(oldSide[mi] || 78);
      const ax = a % ZGRID, ay = (a / ZGRID) | 0;
      let x0, y0;
      if (side === 'N') { x0 = ax; y0 = ay; }
      else if (side === 'S') { x0 = ax; y0 = ay - (aD - 1); }
      else if (side === 'W') { x0 = ax; y0 = ay; }
      else { x0 = ax - (aW - 1); y0 = ay; }
      x0 = Math.max(0, Math.min(ZGRID - aW, x0)); y0 = Math.max(0, Math.min(ZGRID - aD, y0));
      const w = side === 'N' || side === 'S' ? aW : aD, h = side === 'N' || side === 'S' ? aD : aW;
      let ok = true;
      for (let yy = y0; yy < y0 + h && ok; yy++) for (let xx = x0; xx < x0 + w; xx++) {
        const c = yy * ZGRID + xx;
        const mm = ((yy / ZSUB) | 0) * GRID + ((xx / ZSUB) | 0);
        if (this.zone[c] === 0 || this.road[mm] || this.facType[mm]) { ok = false; break; }
      }
      if (!ok) continue;
      anchors.push({ mi, a, x0, y0, w, h, side, lv: oldLvl[mi] });
    }
    // 先登记地块再补建筑数据（这样同格冲突时后者被跳过）
    for (const b of anchors) {
      if (this.bldLvl[b.a] > 0) continue;
      let clash = false;
      for (let yy = b.y0; yy < b.y0 + b.h && !clash; yy++) for (let xx = b.x0; xx < b.x0 + b.w; xx++) {
        if (this.lotRoot[yy * ZGRID + xx] >= 0) { clash = true; break; }
      }
      if (clash) continue;
      for (let yy = b.y0; yy < b.y0 + b.h; yy++) for (let xx = b.x0; xx < b.x0 + b.w; xx++) {
        const c = yy * ZGRID + xx;
        this.lotRoot[c] = b.a; this.lotUnit[c] = 1;
      }
      this.lotSpan[b.a] = b.w;
      this.lotDepth[b.a] = b.h;
      this.lotX0[b.a] = b.x0; this.lotY0[b.a] = b.y0;
      this.lotSide[b.a] = b.side.charCodeAt(0);
      this.bldLvl[b.a] = b.lv;
      this.bldAge[b.a] = s.age && s.age[b.mi] ? s.age[b.mi] : 0;
      this.bldPenalty[b.a] = s.pen && s.pen[b.mi] ? s.pen[b.mi] : 0;
      this.bldStyle[b.a] = s.style && s.style[b.mi] ? s.style[b.mi] : 0;
      this.dwellers[b.a] = s.dwellers && s.dwellers[b.mi] ? s.dwellers[b.mi] : 0;
    }
  }
}

// 全局常量与数据表 —— 所有数值都集中在这里，便于调参
// ---------------------------------------------------------------------
// 双层网格（参考《城市：天际线》）：模拟格负责地形/道路/交通/覆盖，分区格负责规划与地块
//   - 世界（world）：256×256 模拟格（GRID=256），CELL=8 世界单位/格
//   - 分区格（zone cell）：每模拟格 2×2 细分 → 512×512 分区格（ZGRID=512），ZCELL=4 世界单位/格
//   - 地块（parcel）：世界按 PARCEL=16 模拟格见方切成 16×16 = 256 块「大格子」（地块）
//       初始只拥有左上角 3×3 = 9 块（48×48 模拟格，即旧地图范围）；
//       其余地块需要通过「购买地块」解锁（City.buyParcel），可一直买到 256×256 全图。
//   道路 / 分区 / 地块 / 建筑校验统一使用下面这套尺寸定义。
// ---------------------------------------------------------------------
export const GRID = 256; // 世界边长（模拟格）：256×256 = 65536 格
export const N = GRID * GRID;
export const CELL = 8; // 每模拟格对应的世界单位（渲染用）
export const ZSUB = 2; // 每模拟格每个方向细分为 ZSUB 个分区格
export const ZGRID = GRID * ZSUB; // 世界分区格边长（512）
export const ZN = ZGRID * ZGRID; // 世界分区格总数（262144）
export const ZCELL = CELL / ZSUB; // 每分区格对应的世界单位（4）
export const ZONE_DEPTH = 4; // 可规划分区的最远距离（分区格）：沿可建道路两侧最多 4 个分区格深
export const ZONE_COST = 2; // 每分区格规划费（一个模拟格 4 格 = 8，与旧规则一致）

// ---- 地块（大格子）与购买 ----
export const PARCEL = 16; // 单块地块边长（模拟格）：16×16 = 256 模拟格 = 1024 分区格
export const PARCEL_GRID = GRID / PARCEL; // 每边地块数（16）
export const PARCEL_COUNT = PARCEL_GRID * PARCEL_GRID; // 世界地块总数（256 = 16×16）
export const PARCEL_ZONE = PARCEL * ZSUB; // 单块地块边长（分区格，32）
export const HOME_PARCELS = 3; // 初始拥有 3×3 块地块（= 48×48 模拟格）
export const HOME = PARCEL * HOME_PARCELS; // 初始已购边长（模拟格，48）
// 购买价格：以初始 3×3 中心块为原点按环数递增（第 1 圈 = 紧贴初始区的 16 块）
export const LAND = {
  priceBase: 30000, // 第 1 圈（紧邻初始区）一块地的价格
  priceStep: 12000, // 每向外扩一圈（Chebyshev 距离 +1）每块地涨价
};

// 1x 速度下每秒推进的模拟日数
export const DAYS_PER_SECOND = 2;
export const SPEEDS = [0, 1, 2, 4, 8];

// 分区
export const Z_NONE = 0;
export const Z_R = 1;
export const Z_C = 2;
export const Z_I = 3;

export const ZONE_DEF = [
  {
    id: 0,
    key: 'none',
    name: '未规划',
    color: 0xd9dbdd,
    css: '#cfd3d8',
    overlay: '#d9dde2',
    desc: '空地。可规划为住宅 / 商业 / 工业，或建设服务设施。',
  },
  {
    id: 1,
    key: 'R',
    name: '住宅区',
    color: 0x5ab552,
    css: '#5ab552',
    overlay: '#7fc973',
    desc: '居民居住。充足岗位与良好环境吸引人口迁入；最多容纳 4 级住宅（10 → 160 人）。',
  },
  {
    id: 2,
    key: 'C',
    name: '商业区',
    color: 0x4a90e2,
    css: '#4a90e2',
    overlay: '#6aa6ea',
    desc: '提供就业与购物去处。依赖人口规模（客流）与交通可达性；最多 4 级（6 → 96 个岗位）。',
  },
  {
    id: 3,
    key: 'I',
    name: '工业区',
    color: 0xe8c63c,
    css: '#d9b32c',
    overlay: '#eed25a',
    desc: '提供大量就业与货物。需要道路与物流条件；会产生污染，应远离住宅；最多 4 级（5 → 80 个岗位）。',
  },
];

// 道路等级
export const R_NONE = 0;
export const R_LOCAL = 1;
export const R_ARTERIAL = 2;
export const R_HIGHWAY = 3;

// 道路类型参数表
//   lanes        车道数（2 / 4 / 6）：决定渲染宽度、车道线数量与可临街的地块宽度上限
//   width        车行道总宽（世界单位，CELL=8；两侧各留 (CELL-width)/2 人行道余量）
//   laneW        单车道宽（世界单位，= width / lanes）
//   maxFrontage  允许正面临街的地块沿街宽度上限（单位：分区格，每格 4 世界单位）
//                支路 2 车道只能临 4 个分区格宽（16u）的地块；干道 4 车道可临 8 格宽（32u）
//   zoning       是否允许在其两侧规划分区（高速只做过境，两侧不能规划/建房）
//   支持任意两种类型互相切换（升级 / 降级 / 换车道数），由 City.setRoad 按差价结算
export const ROAD_DEF = [
  null,
  {
    id: 1, key: 'LOCAL', name: '支路', short: '支', kind: 'street',
    lanes: 2, cost: 400, upkeep: 1.5, cap: 70, speed: 22, time: 6 / 22,
    width: 3.0, laneW: 1.5, maxFrontage: 4, zoning: true, h: 0.22,
    color: 0x9aa1a9, css: '#8b929b',
    desc: '2 车道街区道路（路宽 3.0 世界单位）：造价与维护低，通行能力 70 次/天、限速 22 km/h；只允许临街 4 分区格宽以内的地块。',
  },
  {
    id: 2, key: 'ARTERIAL', name: '干道', short: '干', kind: 'arterial',
    lanes: 4, cost: 1100, upkeep: 4.5, cap: 220, speed: 45, time: 6 / 45,
    width: 4.8, laneW: 1.2, maxFrontage: 8, zoning: true, h: 0.32,
    color: 0x868e98, css: '#757d87',
    desc: '4 车道干道（路宽 4.8 世界单位）：通行能力 220 次/天（约支路 3 倍）、限速 45 km/h（约 2 倍）；可临街 8 分区格宽的地块。',
  },
  {
    id: 3, key: 'HIGHWAY', name: '高速', short: '高', kind: 'highway',
    lanes: 6, cost: 2400, upkeep: 10, cap: 560, speed: 80, time: 6 / 80,
    width: 6.4, laneW: 6.4 / 6, maxFrontage: 0, zoning: false, h: 0.42,
    color: 0x6d757f, css: '#5c646e',
    desc: '6 车道高速（路宽 6.4 世界单位）：通行能力 560 次/天、限速 80 km/h；只用于跨区/对外过境，两侧不能规划分区与建造房屋。',
  },
  {
    id: 4, key: 'ALLEY', name: '小巷', short: '巷', kind: 'street',
    lanes: 1, cost: 160, upkeep: 0.6, cap: 22, speed: 12, time: 6 / 12,
    width: 1.9, laneW: 1.9, maxFrontage: 2, zoning: true, h: 0.16,
    color: 0xaea99f, css: '#98938a',
    desc: '1 车道生活小巷（路宽 1.9 世界单位）：最便宜的毛细路，通行能力 22 次/天、限速 12 km/h；只允许 2 分区格宽的小地块。',
  },
  {
    id: 5, key: 'AVENUE', name: '林荫大道', short: '荫', kind: 'arterial', landmark: true,
    lanes: 6, cost: 1900, upkeep: 7.5, cap: 380, speed: 40, time: 6 / 40,
    width: 6.2, laneW: 6.2 / 6, maxFrontage: 8, zoning: true, h: 0.40,
    color: 0x94a093, css: '#7f8b7f',
    desc: '6 车道林荫大道（路宽 6.2 世界单位，带绿化隔离带）：通行能力 380 次/天、限速 40 km/h，沿线地价与幸福度有加成；可临街 8 分区格宽。',
  },
  {
    id: 6, key: 'COLLECTOR', name: '次干道', short: '次', kind: 'collector',
    lanes: 2, cost: 700, upkeep: 2.8, cap: 130, speed: 32, time: 6 / 32,
    width: 3.8, laneW: 1.9, maxFrontage: 5, zoning: true, h: 0.26,
    color: 0x959ca5, css: '#828992',
    desc: '2 车道次干道（路宽 3.8 世界单位）：支路与干道之间的集散路，通行能力 130 次/天（约支路 2 倍）、限速 32 km/h；可临街 5 分区格宽。',
  },
  {
    id: 7, key: 'PEDESTRIAN', name: '步行街', short: '步', kind: 'street', pedestrian: true,
    lanes: 2, cost: 520, upkeep: 2.0, cap: 40, speed: 8, time: 6 / 8,
    width: 2.6, laneW: 1.3, maxFrontage: 4, zoning: true, h: 0.24,
    color: 0xbba78c, css: '#a39076',
    desc: '步行街（路宽 2.6 世界单位，铺装步行道）：限速 8 km/h、通行能力 40 次/天，但商业氛围好（沿线商业升级更快、地价加成）；只允许临街 4 分区格宽。',
  },
  {
    id: 8, key: 'EXPRESSWAY', name: '快速路', short: '快', kind: 'highway',
    lanes: 4, cost: 1500, upkeep: 7.0, cap: 360, speed: 70, time: 6 / 70,
    width: 5.2, laneW: 1.3, maxFrontage: 0, zoning: false, h: 0.38,
    color: 0x7b828c, css: '#666d77',
    desc: '4 车道快速路（路宽 5.2 世界单位）：通行能力 360 次/天、限速 70 km/h，介于干道与高速之间；两侧不能规划/建房。',
  },
  // ---- 轨道（与道路共用同一套路网编辑：拖拽 / 曲线 / 吸附 / 高架 / 撤销 / 存档）----
  // track: 'metro' | 'rail' 表示这是轨道类型；不承载汽车（cap=0、不临街、不参与汽车路网与红绿灯）
  {
    id: 9, key: 'METRO', name: '地铁轨', short: '地轨', kind: 'track', track: 'metro',
    lanes: 2, cost: 3200, upkeep: 7.0, cap: 0, speed: 64, time: 6 / 64,
    width: 2.2, laneW: 1.1, maxFrontage: 0, zoning: false, h: 0.18,
    color: 0x8f7fd4, css: '#8b5cf6',
    desc: '地铁轨道（与修路同一套工具：可拖拽、曲线、对齐吸附、高架跨路）：独立路权、不堵车；用「交通 → 地铁线」串联地铁站设线，列车沿线路往返。',
  },
  {
    id: 10, key: 'RAIL', name: '铁路轨', short: '铁轨', kind: 'track', track: 'rail',
    lanes: 2, cost: 2600, upkeep: 6.0, cap: 0, speed: 54, time: 6 / 54,
    width: 2.6, laneW: 1.3, maxFrontage: 0, zoning: false, h: 0.18,
    color: 0x7c838f, css: '#64748b',
    desc: '铁路轨道（与修路同一套工具）：用「交通 → 铁路线」串联火车站设线，火车沿线路往返；可修到 map 边界接驳外部铁路。',
  },
];
/** 该道路类型是否是轨道（地铁/铁路）：轨道不承载汽车、不临街、不参与汽车路网 */
export function isTrackRoad(id) { return !!(ROAD_DEF[id] && ROAD_DEF[id].track); }
/** 该道路类型对应的轨道类别：'metro' | 'rail' | null */
export function trackKindOf(id) { const d = ROAD_DEF[id]; return d && d.track ? d.track : null; }

// 道路等级序（数值越大等级越高）：用于路口取最宽等级、邻路加成、噪声强度等。
// 下标 = road id：1 支路=2、2 干道=4、3 高速=7、4 小巷=1、5 林荫大道=5、6 次干道=3、7 步行街=2、8 快速路=6
export const ROAD_RANK = [0, 2, 4, 7, 1, 5, 3, 2, 6, 1, 1];
/** 道路的等级序（1..7）；未知 id 按 1 */
export function roadRank(id) { return ROAD_RANK[id] || 1; }
/** 所有可施工的道路类型 id（按显示顺序：生活街巷 → 集散 → 主干 → 快速） */
export const ROAD_ORDER = [4, 1, 7, 6, 2, 5, 8, 3, 9, 10];

/**
 * 路口转向半径（格）：车辆在路口内不再走 90° 折线，而是用二次贝塞尔平滑过渡。
 * 单位 = 格（= CELL 世界单位）。(道路 id → 转向半径)
 */
export const ROAD_TURN = { 1: 0.62, 2: 0.72, 3: 0.78, 4: 0.48, 5: 0.74, 6: 0.68, 7: 0.5, 8: 0.74, 9: 0.6, 10: 0.6 };

// =====================================================================
// 建筑：等级 1..5、地块形状（沿街宽 along × 进深 depth）、每级容量密度
// 所有尺寸单位 = 分区格（zone cell，4 世界单位见方；每模拟格 2×2 分区格）
// =====================================================================
export const MAX_LV = 5;
export const LEVEL_NAMES = ['', '1 级', '2 级', '3 级', '4 级', '5 级'];
export const LEVEL_TITLES = ['', '零星小屋', '公寓社区', '中层街区', '高层塔楼', '地标建筑'];
export const LV_DENSITY = [0, 1, 1.1, 1.22, 1.36, 1.55]; // 同占地等级越高，容积率越高

// 每个分区格的基础容量（再乘 占地分区格数 × LV_DENSITY）。
// 说明：分区细格边长是模拟格的 1/2（面积 1/4）。按“每分区格”标定数值，
// 使预设小镇在 300 天左右达到 1500~2000 人、财政可持续（与旧版粗细粒度下的节奏一致）。
// 例：2×2 分区格（= 旧 1×1 模拟格）的 1 级住宅 = 4 × 4 × 1 = 16 人；4×3 的 3 级住宅 = 12 × 4 × 1.22 ≈ 58 人。
export const PER_LOT = { R: 4, C: 2.4, I: 2 };

// 各地块等级允许的形状：[沿街宽 a, 进深 d]（分区格）。
// 规则约束：
//   - 进深 d ≤ ZONE_DEPTH（4 分区格）：地块必须完整落在可规划分区带内
//   - 沿街宽 a ≤ 道路 maxFrontage（支路 2 车道 → 4；干道 4 车道 → 8 = 车道数×2）
//     所以大面宽（a>4）的大型建筑只能沿干道生长；支路两侧的地块最宽 4 分区格
//   - 最小地块 2×2 分区格（= 旧 1×1 模拟格 = 8×8 世界单位）
//   - 每级多种形状（方正/细长/沿街大面宽），高等级最大占地不小于低等级
export const LOT_SHAPES = {
  R: [
    [{ a: 2, d: 2 }, { a: 3, d: 2 }, { a: 2, d: 3 }, { a: 4, d: 2 }],
    [{ a: 3, d: 2 }, { a: 2, d: 3 }, { a: 4, d: 2 }, { a: 2, d: 4 }, { a: 4, d: 3 }, { a: 3, d: 3 }, { a: 5, d: 2 }],
    [{ a: 4, d: 3 }, { a: 3, d: 4 }, { a: 4, d: 4 }, { a: 5, d: 3 }, { a: 6, d: 3 }, { a: 5, d: 4 }, { a: 6, d: 4 }],
    [{ a: 5, d: 4 }, { a: 6, d: 4 }, { a: 4, d: 4 }, { a: 6, d: 3 }, { a: 8, d: 3 }, { a: 8, d: 4 }, { a: 7, d: 4 }, { a: 7, d: 3 }],
    [{ a: 6, d: 4 }, { a: 8, d: 4 }, { a: 8, d: 3 }, { a: 7, d: 4 }, { a: 5, d: 4 }, { a: 6, d: 3 }],
  ],
  C: [
    [{ a: 2, d: 2 }, { a: 3, d: 2 }, { a: 2, d: 3 }, { a: 4, d: 2 }],
    [{ a: 3, d: 2 }, { a: 4, d: 2 }, { a: 2, d: 3 }, { a: 4, d: 3 }, { a: 3, d: 3 }, { a: 5, d: 2 }, { a: 5, d: 3 }],
    [{ a: 4, d: 3 }, { a: 5, d: 3 }, { a: 4, d: 4 }, { a: 5, d: 4 }, { a: 6, d: 3 }, { a: 6, d: 4 }, { a: 3, d: 4 }],
    [{ a: 5, d: 4 }, { a: 6, d: 4 }, { a: 8, d: 3 }, { a: 8, d: 4 }, { a: 7, d: 4 }, { a: 5, d: 3 }, { a: 6, d: 3 }],
    [{ a: 6, d: 4 }, { a: 8, d: 4 }, { a: 8, d: 3 }, { a: 7, d: 4 }, { a: 5, d: 4 }, { a: 6, d: 3 }, { a: 8, d: 2 }],
  ],
  I: [
    [{ a: 3, d: 2 }, { a: 4, d: 2 }, { a: 2, d: 3 }, { a: 4, d: 3 }],
    [{ a: 4, d: 3 }, { a: 5, d: 3 }, { a: 4, d: 4 }, { a: 6, d: 3 }, { a: 6, d: 4 }, { a: 3, d: 4 }],
    [{ a: 5, d: 4 }, { a: 6, d: 4 }, { a: 8, d: 3 }, { a: 6, d: 3 }, { a: 4, d: 4 }],
    [{ a: 8, d: 4 }, { a: 8, d: 3 }, { a: 7, d: 4 }, { a: 6, d: 4 }, { a: 6, d: 3 }],
    [{ a: 8, d: 4 }, { a: 8, d: 3 }, { a: 7, d: 4 }, { a: 6, d: 4 }, { a: 8, d: 2 }],
  ],
};
// 兼容旧引用（渲染层旧的方形尺寸表已由 bldModels.js 的程序化模型取代）
export const LOT_UNITS = [0, 4, 16, 36, 64, 64];
export const BLD_SHAPE = {
  R: { color: 0xf6f4f0 }, C: { color: 0xe9eef4 }, I: { color: 0xefede8 },
};

// 服务设施
// 字段：id/key/name/cov(服务类别)/cost/upkeep/radius/capacity/size/pollution/h/accent/desc
//  - cov 与 COV_KEYS 对应；新增类别自动进入覆盖场与公用事业面板
//  - 同级或跨级的叠加规则见 City._rebuildCoverage（同类取 max / 容量相加 / 特殊叠算）
//  - icon 为左栏图标上的单字，color 用作图标底色
const FAC_LIST = [
  // ---------- 基础公用事业 ----------
  {
    id: 1, key: 'POWER', name: '燃煤电厂', short: '煤电', cov: 'power', icon: '电', color: 0x6b7280,
    cost: 26000, upkeep: 420, radius: 30, capacity: 6000, size: 3, pollution: 85, h: 7, accent: 0x9aa0a8,
    desc: '便宜的大容量电源（装机 6,000 kW）：把路接到它旁边即可并网（电网沿可通行地面道路传输，像天际线 2 那样）——同一路网内的建筑自动通电；容量不足只限该网络的建筑。居民人均 0.35 kW、每个岗位 0.45 kW；污染大（约 13 格），务必远离住宅。',
  },
  {
    id: 9, key: 'CLEANPOWER', name: '风力发电机', short: '风电', cov: 'power', icon: '风', color: 0x3b82f6,
    cost: 30000, upkeep: 300, radius: 24, capacity: 3200, size: 2, pollution: 0, h: 12, accent: 0x60a5fa,
    desc: '单台三叶片风力发电机（2×2 占地，装机 3,200 kW）：零污染、维护低，但单台容量有限。同样沿道路并网（接到同一张路网才向城市输电）；适合放在住宅上风向或城区边缘，多建几台叠加装机。',
  },
  {
    id: 2, key: 'WATER', name: '水厂', short: '水厂', cov: 'water', icon: '水', color: 0x2563eb,
    cost: 12000, upkeep: 180, radius: 30, capacity: 9000, size: 2, pollution: 0, h: 4.6, accent: 0x7fa8d6,
    desc: '大容量水厂（供水能力 9,000 吨/天）：水管沿道路传输（像天际线 2）——把路接到它旁边即并入水网，同路网内的临街建筑自动通水；不同路网互不相连。居民每人 1.0 吨/天、每个岗位 0.7 吨/天。水是住宅/商业升级到 2 级以上的前提。',
  },
  {
    id: 10, key: 'WATERTOWER', name: '水塔', short: '水塔', cov: 'water', icon: '塔', color: 0x0ea5e9,
    cost: 6000, upkeep: 70, radius: 14, capacity: 2200, size: 1, pollution: 0, h: 9, accent: 0x38bdf8,
    desc: '1 格小占地、便宜（$6,000）的供水设施（供水能力 2,200 吨/天）：沿道路并网，适合给新建小区所在的路网补水，或为独立片区单独组网。',
  },
  {
    id: 3, key: 'TRASH', name: '垃圾填埋场', short: '填埋', cov: 'trash', icon: '垃', color: 0x78716c,
    cost: 9000, upkeep: 120, radius: 24, capacity: 6000, size: 2, pollution: 34, h: 3.6, accent: 0x9aa0a8,
    desc: '最便宜的垃圾处理方式（半径 24 格，处理能力 6,000 吨/天）：占地小、造价低，但污染偏重（约 8 格），适合放在城外或工业区边缘。',
  },
  {
    id: 26, key: 'INCINERATOR', name: '垃圾焚烧厂', short: '焚烧', cov: 'trash', icon: '焚', color: 0x92400e,
    cost: 26000, upkeep: 300, radius: 30, capacity: 18000, size: 3, pollution: 22, h: 6.0, accent: 0xf59e0b,
    desc: '大型垃圾处理设施（半径 30 格，处理能力 18,000 吨/天）：容量约为填埋场的 3 倍，污染相对可控（带烟气处理），适合替代填埋场成为中大型城市的主力。',
  },
  {
    id: 11, key: 'RECYCLE', name: '垃圾回收站', short: '回收', cov: 'trash', icon: '回', color: 0x16a34a,
    cost: 9000, upkeep: 170, radius: 18, capacity: 3600, size: 1, pollution: 4, h: 3.4, accent: 0x4ade80,
    desc: '1 格小占地、几乎无污染的回收站（半径 18 格，处理能力 3,600 吨/天）：可补城区垃圾覆盖盲区，或给居民区旁边加一点“环保分”。',
  },
  // ---------- 医疗 / 治安 / 消防 ----------
  {
    id: 4, key: 'HEALTH', name: '小诊所', short: '诊所', cov: 'health', icon: '医', color: 0xdc2626,
    cost: 9000, upkeep: 160, radius: 18, capacity: 6000, size: 2, pollution: 0, h: 4.6, accent: 0xc0392b,
    desc: '社区级医疗点（半径 18 格）：提升幸福度与地价。服务容量按「人」计（居民 0.75 人/人、岗位 0.08 人/岗），超负荷时覆盖效果按比例下降。适合开局或补盲区。',
  },
  {
    id: 12, key: 'HOSPITAL', name: '医院', short: '医院', cov: 'health', icon: '院', color: 0xb91c1c,
    cost: 34000, upkeep: 520, radius: 28, capacity: 30000, size: 3, pollution: 0, h: 10, accent: 0xef4444,
    desc: '综合医疗设施（半径 28 格，服务容量 30,000 人）：覆盖广、容量大，适合中大型城市作为医疗主力；造价与维护都较高。',
  },
  {
    id: 27, key: 'BIG_HOSPITAL', name: '大型医院', short: '大医院', cov: 'health', icon: '大', color: 0x7f1d1d,
    cost: 72000, upkeep: 980, radius: 36, capacity: 80000, size: 4, pollution: 0, h: 16, accent: 0xf87171,
    desc: '区域医疗中心（4×4 占地，半径 36 格，服务容量 80,000 人）：超大覆盖与容量，适合百万级城区或作为全市医疗枢纽；升级后设停机坪与多栋病房楼。',
  },
  {
    id: 5, key: 'POLICE', name: '派出所', short: '派出所', cov: 'police', icon: '派', color: 0x2563eb,
    cost: 8000, upkeep: 140, radius: 16, capacity: 6000, size: 2, pollution: 0, h: 4.4, accent: 0x3b82f6,
    desc: '社区治安点（半径 16 格）：提升幸福度与地价，是住宅/商业升级到 4 级的条件之一。服务容量按「人」计。占地小、造价低，适合街区级覆盖。',
  },
  {
    id: 13, key: 'POLICE_HQ', name: '警察局', short: '警察', cov: 'police', icon: '警', color: 0x1d4ed8,
    cost: 26000, upkeep: 400, radius: 28, capacity: 26000, size: 3, pollution: 0, h: 8, accent: 0x3b82f6,
    desc: '片区治安中心（半径 28 格，服务容量 26,000 人）：覆盖与容量约为派出所的 4 倍，适合片区中心或商业核心。',
  },
  {
    id: 28, key: 'POLICE_BUREAU', name: '公安局', short: '公安局', cov: 'police', icon: '公', color: 0x1e3a8a,
    cost: 56000, upkeep: 760, radius: 36, capacity: 64000, size: 4, pollution: 0, h: 12, accent: 0x60a5fa,
    desc: '全市治安指挥中心（4×4 占地，半径 36 格，服务容量 64,000 人）：覆盖与容量为警察局的 2.5 倍，带指挥塔楼、训练场与停机坪，适合大城市。',
  },
  {
    id: 6, key: 'FIRE', name: '社区消防站', short: '社区消防', cov: 'fire', icon: '消', color: 0xb91c1c,
    cost: 8000, upkeep: 130, radius: 16, capacity: 0, size: 2, pollution: 0, h: 4.6, accent: 0xc0392b,
    desc: '社区级消防点（半径 16 格）：提升安全感和地价，覆盖不足会拉低区域吸引力。造价低、占地小，适合街区级布点。',
  },
  {
    id: 14, key: 'FIRE_STATION', name: '消防站', short: '消防', cov: 'fire', icon: '勤', color: 0x991b1b,
    cost: 22000, upkeep: 320, radius: 26, capacity: 0, size: 3, pollution: 0, h: 6.5, accent: 0xf97316,
    desc: '标准消防站（半径 26 格）：覆盖比社区消防站大 60%，配大车库 + 训练塔 + 消防车列，适合大片城区与工业区。',
  },
  {
    id: 29, key: 'FIRE_BRIGADE', name: '消防总队', short: '总队', cov: 'fire', icon: '总', color: 0x7f1d1d,
    cost: 48000, upkeep: 620, radius: 36, capacity: 0, size: 4, pollution: 0, h: 8.0, accent: 0xfb923c,
    desc: '全市消防总队（4×4 占地，半径 36 格）：覆盖为消防站的 1.4 倍，配直升机坪、大型训练塔与多车库，适合作为大城市的消防中枢。',
  },
  // ---------- 公共交通与枢纽 ----------
  {
    id: 21, key: 'BUS_DEPOT', name: '公交总站', short: '巴士', cov: 'bus', icon: '巴', color: 0xf08c00,
    cost: 9000, upkeep: 140, radius: 14, capacity: 0, size: 2, pollution: 0, h: 4.0, accent: 0xf59f00,
    desc: '公交线路的调度与保养基地（半径 14 格）：覆盖范围内的居民更愿意乘公交，减少小汽车通勤并提升满意度。公交线路（L 键）沿道路布设。',
  },
  {
    id: 22, key: 'METRO_STATION', name: '地铁站', short: '地铁', cov: 'metro', icon: '铁', color: 0x8b5cf6,
    cost: 16000, upkeep: 180, radius: 10, capacity: 0, size: 2, pollution: 0, h: 3.0, accent: 0xa78bfa,
    desc: '大运量轨道交通站点（半径 10 格）：站点之间用“地铁”工具连接成独立轨道网，不受道路交通拥堵影响，通勤时间极短。',
  },
  {
    id: 23, key: 'TRAIN_STATION', name: '火车站', short: '火车', cov: 'rail', icon: '火', color: 0x64748b,
    cost: 26000, upkeep: 300, radius: 12, capacity: 0, size: 3, pollution: 0, h: 5.0, accent: 0x94a3b8,
    desc: '城际铁路枢纽（半径 12 格）：用“铁路”工具连接各站，火车沿轨道运行；连到地图边缘可接驳外部通勤与货物外运。',
  },
  {
    id: 24, key: 'AIRPORT', name: '机场', short: '机场', cov: 'air', icon: '空', color: 0x0ea5e9,
    cost: 65000, upkeep: 900, radius: 26, capacity: 0, size: 4, pollution: 35, h: 3.4, accent: 0x38bdf8,
    desc: '航空枢纽（4×4 占地，影响半径 26 格）：飞机在机场之间往返起降，带来大量外部客流与商务岗位，显著提升地价与商业吸引力。',
  },
  {
    id: 25, key: 'PORT', name: '货运港口', short: '港口', cov: 'sea', icon: '港', color: 0x0891b2,
    cost: 34000, upkeep: 480, radius: 20, capacity: 0, size: 3, pollution: 20, h: 3.2, accent: 0x22d3ee, needWater: true,
    desc: '沿河货运码头（3×3，必须紧邻水域）：货轮在港口之间往返运货，提升周边工业货物外运与收入。',
  },
  // ---------- 教育 ----------
  {
    id: 7, key: 'SCHOOL', name: '小学', short: '小学', cov: 'school', icon: '小', color: 0x4d7c0f,
    cost: 15000, upkeep: 260, radius: 24, capacity: 9000, size: 2, pollution: 0, h: 4.2, accent: 0x84cc16,
    desc: '基础教育覆盖（半径 24 格）：地价与满意度提升明显，是住宅/商业升到 3~4 级的关键条件。学位容量按 9,000 人计。',
  },
  {
    id: 15, key: 'HIGH', name: '中学', short: '中学', cov: 'school', icon: '中', color: 0x3f6212,
    cost: 24000, upkeep: 380, radius: 28, capacity: 16000, size: 3, pollution: 0, h: 7, accent: 0xa3e635,
    desc: '中学（半径 28 格，学位容量 16,000 人）：更大范围的教育覆盖，可与小学叠加容量，支撑高密度城区。',
  },
  {
    id: 16, key: 'UNIVERSITY', name: '大学', short: '大学', cov: 'edu', icon: '大', color: 0x7c3aed,
    cost: 52000, upkeep: 720, radius: 34, capacity: 20000, size: 4, pollution: 0, h: 14, accent: 0xa78bfa,
    desc: '高等教育（半径 34 格，学位容量 20,000 人）：显著提升周边地价与居民素质（劳动力参与率、岗位效率与升级吸引力），并大幅提升幸福度。适合放在城市中轴或新区核心。',
  },
  // ---------- 休闲 / 生态 ----------
  {
    id: 17, key: 'SPORTS', name: '体育馆', short: '体育', cov: 'leisure', icon: '体', color: 0xea580c,
    cost: 20000, upkeep: 280, radius: 22, capacity: 0, size: 3, pollution: 0, h: 5.4, accent: 0xf97316,
    desc: '休闲体育设施（半径 22 格）：提升幸福度、地价与住宅吸引力，可与公园/图书馆叠加。',
  },
  {
    id: 18, key: 'LIBRARY', name: '图书馆', short: '图书', cov: 'leisure', icon: '书', color: 0x854d0e,
    cost: 8000, upkeep: 120, radius: 16, capacity: 0, size: 1, pollution: 0, h: 3.6, accent: 0xeab308,
    desc: '1 格小占地、低维护（$8,000）：提升周边地价、幸福度与一点教育氛围（与公园叠加）。',
  },
  {
    id: 8, key: 'PARK', name: '公园', short: '公园', cov: 'park', icon: '园', color: 0x16a34a,
    cost: 4000, upkeep: 60, radius: 10, capacity: 0, size: 1, pollution: 0, h: 1.2, accent: 0x5a9e57,
    desc: '1 格小地块、低维护：显著提升周边地价、住宅吸引力与幸福度（半径 10 格）。',
  },
  {
    id: 19, key: 'PARK_LARGE', name: '中央公园', short: '央园', cov: 'park', icon: '央', color: 0x15803d,
    cost: 18000, upkeep: 260, radius: 24, capacity: 0, size: 3, pollution: 0, h: 1.6, accent: 0x22c55e,
    desc: '大型城市公园（半径 24 格）：覆盖广、园林体量大，是提升整片城区地价与幸福度的“绿心”。',
  },
  {
    id: 20, key: 'TREATMENT', name: '污水处理厂', short: '污水', cov: 'clean', icon: '净', color: 0x0f766e,
    cost: 30000, upkeep: 480, radius: 36, capacity: 0, size: 3, pollution: 10, h: 5.2, accent: 0x2dd4bf,
    desc: '环保设施（半径 36 格）：净化覆盖范围内的工业污染并提升地价与幸福度（“生态修复”类服务）。适合工业区与河岸附近。',
  },
];

// 按 id 索引的设施表（FAC_DEF[id] = 定义），另给有序列表 FAC_LIST 供遍历/UI 使用
export const FAC_DEF = [null];
for (const f of FAC_LIST) { FAC_DEF[f.id] = f; }
export const FAC_BY_KEY = {};
for (const f of FAC_LIST) FAC_BY_KEY[f.key] = f;

// =====================================================================
// 设施升级 / 扩建（等级 1..FAC_MAX_LV）
//   - 每座设施建成时为 1 级；可原地升级（占地不变，在场地内扩建附属设施/设备）
//   - 升级收益：覆盖半径逐级扩大，容量类（电/水/垃圾/医疗/治安/教育）按倍率放大，
//     污染/噪声/维护费同步增加（更高负荷 = 更贵、更吵）
//   - 模型按「设施 key × 等级」程序化生成（render/facModels.js），等级越高体量越大、部件越多
// =====================================================================
export const FAC_MAX_LV = 3;
export const FAC_LV_NAME = ['', '1 级', '2 级', '3 级'];
// 各级相对 1 级的倍率：下标 = 目标等级（0 占位）
export const FAC_LV_MUL = {
  capacity: [0, 1, 1.7, 2.6],   // 容量倍率（电/水/垃圾/医疗/治安/教育）
  radiusAdd: [0, 0, 3, 6],      // 覆盖半径增量（格）
  upkeep: [0, 1, 1.55, 2.2],    // 维护费倍率
  pollution: [0, 1, 1.28, 1.58],// 污染倍率
  noise: [0, 1, 1.22, 1.45],    // 噪声倍率
  upgradeCost: [0, 0, 0.8, 1.25], // 从 lv-1 升到 lv 的造价（相对建造价）
  h: [0, 1, 1.3, 1.65],         // 视觉体量倍率（模型另有真实高度）
};

const _FAC_STAT_CACHE = new Map();
/**
 * 某设施在某个等级下的实际生效数值（纯函数 + 缓存）。
 * 返回 { lv, maxLv, radius, capacity, upkeep, pollution, upgradeCost, maxed, next }：
 *   - radius / capacity / upkeep / pollution 为该等级的生效值
 *   - upgradeCost 为升到下一级需要的费用；maxed = 已满级；next 为下一等级的预览（无则 null）
 */
export function facStat(defOrId, lv = 1) {
  const def = typeof defOrId === 'number' ? FAC_DEF[defOrId] : defOrId;
  if (!def) return null;
  const maxLv = def.maxLv || FAC_MAX_LV;
  const L = Math.max(1, Math.min(maxLv, lv | 0 || 1));
  const key = def.id + ':' + L;
  let st = _FAC_STAT_CACHE.get(key);
  if (st) return st;
  const radius = def.radius + FAC_LV_MUL.radiusAdd[L];
  const capacity = def.capacity ? Math.round(def.capacity * FAC_LV_MUL.capacity[L]) : 0;
  const upkeep = Math.round(def.upkeep * FAC_LV_MUL.upkeep[L] * 10) / 10;
  const pollution = def.pollution ? Math.round(def.pollution * FAC_LV_MUL.pollution[L]) : 0;
  const maxed = L >= maxLv;
  const upgradeCost = maxed ? 0 : Math.round((def.cost * FAC_LV_MUL.upgradeCost[L + 1]) / 100) * 100;
  st = { lv: L, maxLv, radius, capacity, upkeep, pollution, upgradeCost, maxed, next: null };
  if (!maxed) {
    const nLv = L + 1;
    st.next = {
      lv: nLv,
      radius: def.radius + FAC_LV_MUL.radiusAdd[nLv],
      capacity: def.capacity ? Math.round(def.capacity * FAC_LV_MUL.capacity[nLv]) : 0,
      upkeep: Math.round(def.upkeep * FAC_LV_MUL.upkeep[nLv] * 10) / 10,
      pollution: def.pollution ? Math.round(def.pollution * FAC_LV_MUL.pollution[nLv]) : 0,
      cost: upgradeCost,
    };
  }
  _FAC_STAT_CACHE.set(key, st);
  return st;
}
/** 设施实际等级（设施对象没有 lv 字段时视为 1 级） */
export function facLvOf(f) { return (f && f.lv) | 0 || 1; }

// 需要在 sim 里做覆盖场计算的服务类型
export const COV_KEYS = ['power', 'water', 'trash', 'health', 'police', 'fire', 'school', 'park', 'leisure', 'edu', 'clean', 'bus', 'rail', 'metro', 'air', 'sea'];
export const COV_NAME = {
  power: '电力', water: '供水', trash: '垃圾处理', health: '医疗', police: '治安', fire: '消防',
  school: '教育', park: '公园', leisure: '休闲', edu: '高教', clean: '环保',
  bus: '公交', rail: '铁路', metro: '地铁', air: '航空', sea: '水运',
};
// 各类公用事业 / 服务的计量单位（界面与描述统一使用；容量数字 = 该单位/天）
//   water: 吨/天（1 吨 = 1 m³）；power: kW；trash: 吨/天；其余容量类按「人」计
export const COV_UNIT = {
  power: 'kW', water: '吨/天', trash: '吨/天', health: '人', police: '人', school: '人', fire: '人',
};
export const COV_ICON = {
  power: '电', water: '水', trash: '垃', health: '医', police: '警', fire: '消',
  school: '教', park: '园', leisure: '休', edu: '高', clean: '净',
  bus: '巴', rail: '火', metro: '铁', air: '空', sea: '港',
};

// 覆盖强度叠加规则：max（取最强） / sum（容量门槛类设施可叠加）
export const FAC_CAP_KEYS = ['power', 'water', 'trash', 'school', 'health', 'police'];

// 左栏“服务设施”面板分组（按顺序分组展示）
export const FAC_GROUPS = [
  { key: 'util', name: '公用事业', ids: ['POWER', 'CLEANPOWER', 'WATER', 'WATERTOWER', 'TRASH', 'INCINERATOR', 'RECYCLE'] },
  { key: 'safety', name: '医疗 · 治安 · 消防', ids: ['HEALTH', 'HOSPITAL', 'BIG_HOSPITAL', 'POLICE', 'POLICE_HQ', 'POLICE_BUREAU', 'FIRE', 'FIRE_STATION', 'FIRE_BRIGADE'] },
  { key: 'edu', name: '教育', ids: ['SCHOOL', 'HIGH', 'UNIVERSITY'] },
  { key: 'life', name: '休闲 · 生态', ids: ['PARK', 'PARK_LARGE', 'SPORTS', 'LIBRARY', 'TREATMENT'] },
  { key: 'transport', name: '公共交通 · 枢纽', ids: ['BUS_DEPOT', 'METRO_STATION', 'TRAIN_STATION', 'PORT', 'AIRPORT'] },
];

// 每天每单位税基贡献（税率 100% 时的收入）
export const TAX_BASE = { R: 22, C: 30, I: 32 };
export const DEFAULT_TAX = { R: 9, C: 9, I: 9 };

// 里程碑：人口阈值 → 称号与奖励
export const MILESTONES = [
  { pop: 0, name: '荒野营地', reward: 0 },
  { pop: 120, name: '拓荒聚落', reward: 20000 },
  { pop: 350, name: '河畔小镇', reward: 30000 },
  { pop: 800, name: '新兴城镇', reward: 45000 },
  { pop: 1500, name: '活力小城', reward: 65000 },
  { pop: 3000, name: '区域城市', reward: 90000 },
  { pop: 6000, name: '繁荣大城', reward: 140000 },
  { pop: 10000, name: '都会核心', reward: 200000 },
  { pop: 16000, name: '超级都市', reward: 300000 },
];

export const START_MONEY = 160000;

// =====================================================================
// 部门预算（参考《城市：天际线》的 Budget：按服务部门调节拨款比例）
//   每个部门 0.5x ~ 1.5x：拨款越高 → 该部门设施产能/覆盖按比例放大、维护费同比例增加；
//   拨款越低 → 省钱但服务打折（低于 1 会降低覆盖效果）。每天按预算倍率结算维护费。
// =====================================================================
export const BUDGET_KEYS = ['power', 'water', 'trash', 'health', 'police', 'fire', 'school'];
export const BUDGET_NAME = { power: '电力', water: '供水', trash: '垃圾', health: '医疗', police: '治安', fire: '消防', school: '教育' };
export const BUDGET_MIN = 0.5;
export const BUDGET_MAX = 1.5;
export const BUDGET_DEFAULT = 1;
/** 预算倍率 → 产能/覆盖倍率（0.5→0.62、1→1、1.5→1.42：次线性，避免极值失衡） */
export function budgetEffect(mul) {
  const m = Math.max(BUDGET_MIN, Math.min(BUDGET_MAX, Number.isFinite(mul) ? mul : 1));
  return 1 + (m - 1) * 0.84;
}
/** 规范化预算表（缺省补 1、夹在 0.5..1.5） */
export function normalizeBudget(src) {
  const out = {};
  for (const k of BUDGET_KEYS) {
    const v = src && Number.isFinite(src[k]) ? src[k] : BUDGET_DEFAULT;
    out[k] = Math.max(BUDGET_MIN, Math.min(BUDGET_MAX, Math.round(v * 100) / 100));
  }
  return out;
}

// =====================================================================
// 贷款 / 债券（参考《城市：天际线》的 Loans）
//   - 贷款利率与额度随里程碑（人口）解锁：小城市只能借小额高息，大城可借长期低息债券
//   - 每笔贷款按「等额月供」偿还（月供 = 本金 × 月供系数），每天扣 1/30，30 天计一次利息
//   - 债务上限 = 基础额度 + 里程碑加成；超过上限时不能再借
// =====================================================================
export const LOAN_PLANS = [
  { key: 'small', name: '小额贷款', amount: 50000, rate: 0.09, months: 12, minMilestone: 0, desc: '额度 $50,000 · 年息 9% · 12 个月偿还；起步阶段周转用。' },
  { key: 'medium', name: '中期贷款', amount: 150000, rate: 0.07, months: 24, minMilestone: 1, desc: '额度 $150,000 · 年息 7% · 24 个月；需要里程碑「拓荒聚落」以上。' },
  { key: 'large', name: '长期债券', amount: 400000, rate: 0.055, months: 36, minMilestone: 3, desc: '额度 $400,000 · 年息 5.5% · 36 个月；需要里程碑「新兴城镇」以上。' },
];
export const LOAN_BY_KEY = {};
for (const l of LOAN_PLANS) LOAN_BY_KEY[l.key] = l;
/** 债务上限：基础 20 万 + 每级里程碑 +15 万 */
export function loanCapacity(milestone) {
  return 200000 + Math.max(0, milestone | 0) * 150000;
}
/** 等额月供（纯函数）：P 本金、年利率 r、n 个月 */
export function loanMonthly(P, r, n) {
  if (!(P > 0) || !(n > 0)) return 0;
  const i = r / 12;
  if (i <= 0) return P / n;
  const k = Math.pow(1 + i, n);
  return (P * i * k) / (k - 1);
}

// =====================================================================
// 公共交通运输：线路类型 / 交通工具 / 轨道交通（地铁与火车）
// =====================================================================
// 线路类型（玩家铺设的公共交通/物流线路）
export const LINE_TYPES = [
  { key: 'bus', name: '公交线', color: 0xe8590c, hsl: '#f08c00', cost: 60, upkeep: 0.6, speed: 26, cap: 900, headway: 14, desc: '沿道路行驶的公交线。每站服务周边居民，减少小汽车通勤流量并提升满意度。' },
  { key: 'taxi', name: '出租车线', color: 0xf2c037, hsl: '#e6b422', cost: 20, upkeep: 0.4, speed: 44, cap: 480, headway: 8, desc: '在主要地点之间巡游接客的出租车线，覆盖更灵活但运力小于公交，提升可达性。' },
  { key: 'freight', name: '货运线', color: 0x9ca3af, hsl: '#cbd5e1', cost: 30, upkeep: 0.5, speed: 40, cap: 1600, headway: 20, desc: '依托货运站（卡车）或货运港口/机场（货轮/货机）的物流线，提升工业货物外运能力与收入。' },
];

// 站点线路（天际线式）：地铁线 / 铁路线 / 公交线等。lineTypes 里补充 metro/rail，供线路/站点功能共用
export const ROUTE_TYPES = [
  { key: 'bus',   name: '公交线',   color: 0xe8590c, hsl: '#f08c00', track: false, station: '',            stopHint: '点击道路设站（沿路网连通成闭环）' },
  { key: 'metro', name: '地铁线',   color: 0x8b5cf6, hsl: '#8b5cf6', track: true,  station: 'METRO_STATION', stopHint: '点击地铁站设站（需轨道连通）' },
  { key: 'rail',  name: '铁路线',   color: 0x64748b, hsl: '#64748b', track: true,  station: 'TRAIN_STATION', stopHint: '点击火车站设站（需轨道连通）' },
];

// 交通工具（渲染用的外形与速度）
export const VEHICLE_DEF = {
  // 小客车类
  car:     { name: '小轿车',   color: 0x8892a0, speed: 7.5, len: 3.4, w: 1.8, h: 1.3, class: 'passenger' },
  taxi:    { name: '出租车',   color: 0xf2c037, speed: 8.4, len: 3.4, w: 1.8, h: 1.5, class: 'passenger' },
  hatch:   { name: '两厢车',   color: 0x9fb4a8, speed: 7.8, len: 3.0, w: 1.8, h: 1.3, class: 'passenger' },
  pickup:  { name: '皮卡',     color: 0xb8a08c, speed: 7.0, len: 4.1, w: 1.85, h: 1.45, class: 'utility' },
  van:     { name: '面包车',   color: 0xd9dde3, speed: 6.4, len: 4.35, w: 1.8, h: 2.2, class: 'utility' },
  // 大型客车
  bus:     { name: '大客车',   color: 0x3f8eed, speed: 6.2, len: 5.4, w: 2.24, h: 2.3, class: 'bus' },
  // 货车类
  truck:   { name: '厢式货车', color: 0xe6e9ee, speed: 6.0, len: 5.5, w: 2.33, h: 2.5, class: 'freight' },
  dumpTruck: { name: '自卸车', color: 0xd9c25c, speed: 5.6, len: 5.6, w: 2.38, h: 2.2, class: 'freight' },
  // 轨道
  train:   { name: '火车',     color: 0x64748b, speed: 16, len: 6.6, w: 1.6, h: 2.2, class: 'rail' },
  subway:  { name: '地铁',     color: 0x8b5cf6, speed: 22, len: 6.4, w: 1.55, h: 1.85, class: 'rail' },
  // 水运
  ship:    { name: '轮船',     color: 0x38bdf8, speed: 5.2, len: 6.1, w: 1.7, h: 2.8, class: 'sea' },
  cargoShip: { name: '货轮',   color: 0x334155, speed: 4.4, len: 6.5, w: 2.1, h: 2.5, class: 'sea' },
  // 航空
  plane:   { name: '飞机',     color: 0xffffff, speed: 26, len: 7.0, w: 6.9, h: 2.15, class: 'air' },
  // 特殊服务车辆（沿路网真实寻路：基地 → 服务点 → 基地）
  ambulance: { name: '救护车', color: 0xf2f4f7, speed: 8.6, len: 4.3, w: 1.9, h: 2.0, class: 'service' },
  firetruck: { name: '消防车', color: 0xd93a2e, speed: 8.0, len: 5.2, w: 2.2, h: 2.4, class: 'service' },
  garbageTruck: { name: '垃圾清运车', color: 0x4f8f5a, speed: 5.4, len: 5.4, w: 2.2, h: 2.3, class: 'service' },
  policeCar: { name: '警车', color: 0x2f5fb3, speed: 9.0, len: 3.9, w: 1.85, h: 1.6, class: 'service' },
};

/** 特殊服务车辆（沿路网真实寻路，基地 ↔ 服务点之间往返；渲染与寻路共用） */
export const SERVICE_ROLE = {
  garbage: { name: '垃圾清运', station: 'trash', targets: [1, 2], desc: '垃圾站/回收中心 → 沿路依次清理住宅与商业 → 回站' },
  ambulance: { name: '救护', station: 'health', targets: [1], desc: '诊所/医院 → 病患（住宅）→ 返回' },
  fire: { name: '消防', station: 'fire', targets: [2, 3], desc: '消防站 → 火警点（商业/工业）→ 返回' },
  police: { name: '巡逻', station: 'police', targets: [], desc: '警察局 → 随机道路巡逻点 → 返回' },
};

/** 车辆微仿真参数（渲染层车辆沿车道折线行驶；速度单位为 格/秒，1 格 = CELL 世界单位） */
// 注：1 格 = CELL = 8 世界单位；车模（缩放 0.5 后）车长约 1.6~2.9 世界单位 ≈ 0.2~0.36 格
export const TRAFFIC_SIM = {
  maxVeh: 900,        // 同时存在车辆上限
  inboundCarRatio: 0.5, // 从城市出入口“开进来”的车辆比例（其余从内部出发；只在有连接口时生成）
  minGap: 0.42,       // 车头到前车车尾的参考净距（格 ≈ 3.4 单位）
  lookAhead: 2.8,     // 跟车/停车线预瞄距离（格）
  accel: 2.4,         // 起步加速度（格/秒²）
  brake: 4.6,         // 常用减速度（格/秒²）
  stopLineBack: 0.38, // 停车线在路口中心前方的距离（格）——车辆须在此处停下等灯
  laneOff: 0.55,      // 车道中心相对道路中线的最小偏移（占半路宽比例，按车型微调）
  sideLimit: 0.42,    // 同车道判定：横向偏差上限（格）
  speedK: 0.045,      // 道路限速（km/h）→ 格/秒 的换算系数（45 → 约 2 格/秒）
};

// 轨道（地铁/火车）与航空/水运的参数
export const TRANSIT = {
  lineTypes: {
    bus: LINE_TYPES[0], taxi: LINE_TYPES[1], freight: LINE_TYPES[2],
    // 站点线路（地铁线/铁路线）：按线路长度计维护
    metro: { key: 'metro', name: '地铁线', color: 0x8b5cf6, hsl: '#8b5cf6', cost: 0, upkeep: 1.8, speed: 64, cap: 2600, headway: 8, track: true, desc: '沿地铁轨串联地铁站的线路：列车按站序往返运行，独立路权不受拥堵影响。' },
    rail:  { key: 'rail',  name: '铁路线', color: 0x64748b, hsl: '#64748b', cost: 0, upkeep: 1.2, speed: 54, cap: 3000, headway: 12, track: true, desc: '沿铁路轨串联火车站的线路：火车按站序往返运行，可接驳城际通勤与货运。' },
  },
  metro:  { cost: 3200, upkeep: 7, speed: 64, cap: 2600, name: '地铁', color: 0x8b5cf6, stationCost: 18000, stationUpkeep: 160, stationCap: 5200 },
  rail:   { cost: 2600, upkeep: 6, speed: 54, cap: 3000, name: '铁路', color: 0x64748b, stationCost: 24000, stationUpkeep: 180, stationCap: 6000 },
  busShare: 0.42,   // 公交覆盖区居民改用公交的比例
  taxiShare: 0.10,
  transitRange: 7,   // 站点服务半径（格）
  hubRadius: 12,     // 港口/机场对产业/通勤的影响半径
  shipRadius: 8,
  maxCars: 900,
  maxFrames: 6,
};



// =====================================================================
// 高架桥与红绿灯
// =====================================================================
// 高架桥 / 道路高度分级（参考《城市：天际线》用 PageUp/PageDown 调高度）：
//   level = 0 地面；1..ELEV.levels 为逐级抬高的高架（每级 +height 世界单位）。
//   道路格的高架级别存在 City.roadElev[i]（Uint8：0 地面，1..3 级），旧存档的 0/1 天然兼容（1 = 第一级）。
export const ELEV = {
  height: 3.0,      // 每级抬高（世界单位，渲染用）；level 1 = 3.0（与旧版一致）
  levels: 3,        // 最大级数：+3 / +6 / +9
  maxStep: 1,       // 相邻两格允许的最大高差（级）：1 级 = 3.0 / 8 单位格 ≈ 21° 坡道；
                    //   超过（如地面直接跳 +6 / +9，或 +3 直接跳 +9）视为坡道过陡，不能建立
  costMul: 1.7,     // 第 1 级造价倍率（与旧版一致）
  baseCost: 700,    // 第 1 级每格额外基础费用（桥墩/引桥）
  levelCost: 0.35,  // 每再升 1 级，造价倍率额外 +35%
  upkeepMul: 1.6,   // 第 1 级维护倍率
  levelUpkeep: 0.25,// 每再升 1 级，维护倍率额外 +25%
};

/** 高架坡道允许的最大坡度（度）：atan(maxStep × height / CELL)，默认 1 级/格 ≈ 20.6° */
export function maxRampDeg() {
  return Math.round(Math.atan((ELEV.maxStep | 0) * ELEV.height / CELL) * 180 / Math.PI);
}

/** 某等级道路（含高度级别 lv=0..ELEV.levels）的单格造价 */
export function roadElevCost(type, lv = 0) {
  const base = ROAD_DEF[type] ? ROAD_DEF[type].cost : 0;
  if (!lv) return Math.round(base);
  const mul = ELEV.costMul * (1 + ELEV.levelCost * (lv - 1));
  return Math.round(base * mul + ELEV.baseCost * lv);
}

/** 某等级道路（含高度级别 lv）的单格日维护费 */
export function roadUpkeep(type, lv = 0) {
  const base = ROAD_DEF[type] ? ROAD_DEF[type].upkeep : 0;
  if (!lv) return base;
  return base * ELEV.upkeepMul * (1 + ELEV.levelUpkeep * (lv - 1));
}

// 道路纵坡 / 隧道：
//   地面道路贴着地形起伏，但相邻格的纵向高差不能超过「最大纵坡」（否则车辆/真实道路都不可行）。
//   修路时对路网做一次**纵断面设计**：把道路的高度压成一条平滑曲线（削方 + 填方），
//   地形被削去（削方）或被垫高（填方）——路面永远连续可见，不会被山坡埋掉。
//   若某格山体高出路面太多（挖方太深），该格改为**隧道**（不削山，路面埋在山体下，洞口接隧道）。
//   参数单位：世界单位（1 格 = CELL 世界单位）。
export const GRADE = {
  maxGrade: 1.0,      // 相邻两格之间允许的最大高差（世界单位/格）→ 最大纵坡 ≈ 12.5%
  roadY: 0.0,         // 路面顶相对地形的高度（渲染时路面贴在削/填后的地形上）
  cutMax: 2.6,        // 挖方超过这个深度 → 改隧道（不削山）
  shoulder: 1,        // 路基平台（路肩）宽度（格）：路格及外扩 1 格内整平到路面设计高程，保证地形不会斜插盖住车道
  band: 8,            // 路肩之外再按边坡限坡过渡回自然地形的圈数（格）
  sideSlope: 2.5,     // 边坡坡度：每向外 1 格允许的高差（世界单位/格；2.5 ≈ 27° 路堑边坡）
  tunnelMinCut: 1.2,  // 一旦出现挖方 > cutMax 的格（山太高、削不动 → 隧道），相邻格挖方仍 > 此值的一并并入隧道段
  smooth: 0.35,       // 纵断面平滑强度（每轮向邻格均值靠拢的比例）：抹平逐格地形噪声，避免尖峰坡
  iters: 180,         // 纵断面 POCS 迭代次数（平滑 + 松弛 + 纵坡投影）
  relax: 0.04,        // 每次迭代向自然地形松弛的强度（尽量贴地）
  tunnelCost: 2600,   // 隧道每格额外造价（不含道路基础造价）
  tunnelUpkeep: 6.0,  // 隧道每格额外日维护费
  tunnelHeight: 2.2,  // 隧道洞口/断面高度（渲染用）
};

// 红绿灯：路口（≥3 个方向有路）默认自动开启；可在「红绿灯」工具或查看面板里手动关闭。
// 开启时：四向独立相位放行、经过该路口的边增加固定等待、容量略降；收益：把路口拥堵系数封顶（不再无限恶化）。
// 关闭时：灯熄灭、车辆自由通行、不封顶不加等待，也不计信号灯维护费。
export const SIGNAL = {
  cost: 0,          // 路口默认自带，不收安装费（保留字段兼容旧调用）
  upkeep: 3,        // 开启时每个路口的日维护费（关闭时不计）
  waitMin: 0.07,    // 红灯等待（分钟，加到经过该路口的边时间上）
  capMul: 0.9,      // 路口通行容量折减
  capC: 1.0,        // 有信号灯的路口拥堵系数上限（无灯可到 1.6）
};

// 交通模型参数
export const TRAFFIC = {
  tau: 2.6, // 目的地吸引力的时间衰减（分钟）
  bprK: 0.6, // 拥堵时间放大系数
  maxUtil: 3,
  maxMinutes: 14,
  intervalDays: 2.5,
};

// 需求公式参数
export const DEMAND = {
  rBase: 34,
  rJobSignalMin: -40,
  rJobSignalMax: 55,
  rJobSignalScale: 110,
  rUnempPenalty: 115,
  rVacancyPenalty: 550,
  rHappyWeight: 0.35,
  cPopPerJob: 5.26, // 1 / 0.19
  iPopPerJob: 3.85, // 1 / 0.26
  extPopFactor: 0.22,
  extBase: 25,
  taxWeight: 2.5,
};


// =====================================================================
// 城市出入口（外部连接）
// =====================================================================
// 只有“已购范围边界上有道路”的格才形成连接口（类似《城市：天际线》的开局对外高速/铁路连接）。
// 没有连接口：没有外部通勤岗位、没有外来通勤与过境车流、没有迁入（住宅无法吸引新居民）；
// 把路主动修到地图/已购边界 → 自动新增连接口（与新的外部城市建立连接）。
export const CONNECT = {
  label: '城市连接口',
  desc: '已购范围边界上的道路出口：有了它，外部通勤/外来人流与车流才能进入；人口增长也必须接入连接口。把道路修到已购范围边缘即可新增连接。',
  // 连接口方向（外指方向，世界坐标增量：N=+z? 见 WorldView 箭头；x 东、z 南）
  arrowLen: 5.2,     // 箭头长度（世界单位）
  arrowW: 2.2,       // 箭头底宽
};

// 预设小镇：一份“规划好但还没长起来”的初始蓝图，用于快速体验完整闭环与回归测试
import { GRID, Z_R, Z_C, Z_I, R_LOCAL, R_ARTERIAL, R_HIGHWAY, FAC_BY_KEY, START_MONEY } from './constants.js';

export const PRESET = {
  // 道路：[x0, y0, x1, y1, 类型]
  roads: [
    // 高速：两条进出城主轴（都接到地图边缘）
    [0, 10, 36, 10, R_HIGHWAY],
    [8, 0, 8, 36, R_HIGHWAY],
    // 横向干道
    [2, 16, 36, 16, R_ARTERIAL],
    [2, 24, 36, 24, R_ARTERIAL],
    [2, 32, 36, 32, R_ARTERIAL],
    // 纵向干道
    [16, 10, 16, 32, R_ARTERIAL],
    [24, 10, 24, 32, R_ARTERIAL],
    [32, 10, 32, 32, R_ARTERIAL],
    // 支路：街区内部
    [12, 16, 12, 32, R_LOCAL],
    [20, 16, 20, 32, R_LOCAL],
    [28, 16, 28, 32, R_LOCAL],
    [12, 20, 31, 20, R_LOCAL],
    [12, 28, 31, 28, R_LOCAL],
    [32, 16, 36, 16, R_LOCAL],
    [16, 12, 16, 14, R_LOCAL],
  ],
  // 设施：[key, x, y]（设施都是 1~4 格见方，坐标取左上角）。示例小镇为“起步型”配置：
  // 只用最便宜的同类设施，留出升级/扩建空间，让玩家逐步换上大设施。
  facilities: [
    // 设施必须「接路」才生效：每座都贴着 y=32 横向干道或 x=32 纵向干道（占地外圈边相邻有可通行地面道路）
    ['POWER', 1, 25],          // 燃煤电厂 3x3：城西，主导电源（贴 y=24 干道）
    ['WATER', 4, 33],          // 水厂 2x2（贴 y=32 干道）
    ['TRASH', 20, 33],         // 垃圾填埋场 2x2（贴 y=32 干道）
    ['HEALTH', 12, 33],        // 小诊所 2x2（贴 y=32 干道）
    ['POLICE', 10, 33],        // 派出所 2x2（贴 y=32 干道，避开 x=8 的纵向高速）
    ['FIRE', 22, 33],          // 社区消防站 2x2（贴 y=32 干道）
    ['SCHOOL', 16, 33],        // 小学 2x2（贴 y=32 干道）
    ['PARK', 19, 19],          // 公园 1x1（贴 x=20 支路）
    ['PARK', 23, 11],          // 公园 1x1（贴 x=24 干道）
    ['PARK', 15, 27],          // 公园 1x1（贴 y=28 支路）
    ['LIBRARY', 33, 12],       // 图书馆 1x1：起步级休闲设施（贴 x=32 干道）
    // ---- 公共交通：起步级的一条环线公交 + 地铁 + 火车站，展示车辆运行 ----
    ['BUS_DEPOT', 33, 33],     // 公交总站 2x2（贴 y=32 干道；货运线/公交线路由）
  ],
  // 分区：[zone, x0, y0, x1, y1]（闭区间）
  zones: [
    // 住宅（东侧，远离工业）
    [Z_R, 9, 12, 15, 15],
    [Z_R, 17, 11, 23, 15],
    [Z_R, 25, 11, 31, 15],
    [Z_R, 9, 17, 15, 23],
    [Z_R, 17, 17, 23, 23],
    [Z_R, 25, 17, 31, 23],
    [Z_R, 9, 25, 15, 31],
    [Z_R, 17, 25, 23, 31],
    [Z_R, 25, 25, 31, 31],
    // 商业（中心街区，沿十字干道）
    [Z_C, 13, 21, 15, 23],
    [Z_C, 21, 21, 23, 23],
    [Z_C, 25, 29, 31, 31],
    [Z_C, 29, 17, 31, 23],
    // 工业（西侧，紧贴高速与干道）
    [Z_I, 9, 11, 11, 15],
    [Z_I, 9, 17, 11, 23],
    [Z_I, 1, 17, 7, 23],
    [Z_I, 13, 25, 15, 27],
  ],
};

/** 把预设蓝图应用到城市（不扣建造资金，最后重置为初始资金） */
export function applyPreset(city) {
  city.reset(city.seed);
  city.generateTerrain(city.seed);
  const prevFree = city.freeMode;
  city.freeMode = true;
  const place = (x, y, t) => { if (city.inb(x, y)) city.setRoad(x, y, t); };
  for (const [x0, y0, x1, y1, t] of PRESET.roads) {
    if (x0 === x1) for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) place(x0, y, t);
    else for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) place(x, y0, t);
  }
  for (const [key, x, y] of PRESET.facilities) {
    const def = FAC_BY_KEY[key];
    if (def) city.buildFacility(def.id, x, y);
  }
  for (const [z, x0, y0, x1, y1] of PRESET.zones) {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      // 预设蓝图：整片规划（force 跳过“必须贴路”的规则；之后只有贴着支路/干道的格才会长楼）
      city.setZone(x, y, z, { force: true });
    }
  }
  city.freeMode = prevFree;
  city.money = START_MONEY - 20000;
  city.dirty.graph = true;
  city.dirty.coverage = true;
  city._hasFlow = false;
  city._rebuildGraph();
  city._rebuildCoverage();

  // 起步公交环线：设 4 个站点（主干道绕一圈：y=24 干道 → x=32 干道 → y=32 干道 → x=16 干道）
  //   现在公交与地铁/铁路一样是「站点线路」：在站点之间沿道路连通成闭环
  city.addRoute('bus', [[16, 24], [32, 24], [32, 32], [16, 32]]);
}

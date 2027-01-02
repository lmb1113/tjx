// 设施「接路」判定（纯函数，不依赖 DOM / 渲染，可单测）
//
// 规则（设施必须接路才生效）：
//   - 设施占地至少一侧（**边相邻**，不含对角）紧邻 1 格「可通行地面道路」才算接入道路；
//   - 可通行地面道路 = 普通道路格（非轨道）、非高架（roadElev === 0）、非隧道（roadTunnel === 0）；
//   - 小巷 / 支路 / 次干道 / 干道 / 林荫大道 / 快速路 / 高速 / 步行街 都算可通行地面道路；
//   - 高架桥、地铁轨 / 铁路轨、隧道上方不算接路（设施在地面，接不到桥上 / 地下）。
//
// 未接入道路的设施：不提供覆盖场（医疗/治安/消防/教育/公园/公交/…）、不贡献容量（电/水/垃圾）、
// 不产生污染与噪声、不派服务车（垃圾车/救护车/消防车/警车）、不能升级；维护费照常计（设施还占着地）。
// 铺一条路紧贴它即可立刻恢复工作（不需要重建）。
import { GRID, N, FAC_DEF, isTrackRoad } from './constants.js';

/** 单格是否为「可通行地面道路」：普通道路（非轨道）且不是高架 / 隧道 */
export function facilityRoadOk(city, i) {
  if (!(i >= 0 && i < N)) return false;
  const t = city.road[i];
  if (!t) return false;
  if (isTrackRoad(t)) return false;
  if (city.roadElev && city.roadElev[i]) return false;
  if (city.roadTunnel && city.roadTunnel[i]) return false;
  return true;
}

/** 设施占地的边长（格） */
export function facilitySize(f) {
  const s = f && f.s;
  if (s > 0) return s;
  const def = f && FAC_DEF[f.type];
  return def && def.size ? def.size : 1;
}

/**
 * 设施占地外圈「边相邻」的最近可通行地面道路格（返回格索引；没有接路返回 -1）。
 * 只检查北 / 南 / 西 / 东四条边外侧紧贴的 4s 个格（对角相接不算接路）。
 */
export function facilityAccessCell(city, f) {
  if (!f || !city || !city.road) return -1;
  const s = facilitySize(f);
  const x0 = f.x | 0, y0 = f.y | 0;
  const x1 = x0 + s - 1, y1 = y0 + s - 1;
  // 北边 / 南边
  if (y0 - 1 >= 0) for (let x = x0; x <= x1; x++) { const i = (y0 - 1) * GRID + x; if (facilityRoadOk(city, i)) return i; }
  if (y1 + 1 < GRID) for (let x = x0; x <= x1; x++) { const i = (y1 + 1) * GRID + x; if (facilityRoadOk(city, i)) return i; }
  // 西边 / 东边
  if (x0 - 1 >= 0) for (let y = y0; y <= y1; y++) { const i = y * GRID + (x0 - 1); if (facilityRoadOk(city, i)) return i; }
  if (x1 + 1 < GRID) for (let y = y0; y <= y1; y++) { const i = y * GRID + (x1 + 1); if (facilityRoadOk(city, i)) return i; }
  return -1;
}

/** 设施是否接入可通行地面道路（true = 正常工作） */
export function facilityConnected(city, f) {
  return facilityAccessCell(city, f) >= 0;
}

/** 城市设施接入汇总：{ total, on, off } */
export function facilityAccessStats(city) {
  const list = (city && city.facilities) || [];
  let on = 0;
  for (const f of list) if (facilityConnected(city, f)) on++;
  return { total: list.length, on, off: list.length - on };
}

/**
 * 判断在 (x,y) 放一座 size×size 的设施时能否接入道路（供放置预览：区分蓝色可建 / 橙色可建但未接路）。
 * 只做邻接检查，不检查占位是否合法。
 */
export function canPlaceWithRoad(city, x, y, size) {
  return facilityConnected(city, { x, y, s: size });
}

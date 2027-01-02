// 百万级大都市构造器（基准 / 性能测试共用）：
//   256×256 全图路网（每 4 格一条街道，每 16 格一条干道），临街分区铺满 LV5 建筑（2×2 分区格地块），
//   每片城区配一套服务设施。约 3.2 万栋楼、~80 万人口（接近 256×256 地图的人口上限）。
//   只为压测/基准，不参与游戏逻辑；测试可 import { buildMegaCity } 复用。
import { City } from '../src/sim/City.js';
import { FAC_BY_KEY, Z_R, Z_C, Z_I, GRID, ROAD_DEF } from '../src/sim/constants.js';
import { R_ARTERIAL, R_LOCAL } from '../src/sim/constants.js';

export const MEGA_SPAN = 256;

export function buildMegaCity(seed = 7, opts = {}) {
  const W = GRID;
  const step = opts.step || 4;
  const c = new City(seed);
  c.generateTerrain(seed);
  // 全图已购
  for (let pi = 0; pi < 256; pi++) { c.owned[pi] = 1; c.parcelsOwned++; }
  c._refreshOwnedExtents();
  c.terrain.fill(0); c.hgt.fill(0.4);
  c.money = 9e9; c.freeMode = true;
  // 道路
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    if (!(x % step === 0 || y % step === 0)) continue;
    c.setRoad(x, y, (x % (step * 4) === 0 || y % (step * 4) === 0) ? R_ARTERIAL : R_LOCAL);
  }
  // 分区 + 建筑（直接落 LV5 地块；每格 non-road 仅当贴路时为一个锚点）
  const ZR = (y, x) => y * 512 + x;
  let nb = 0;
  for (let y = 1; y < W - 1; y++) for (let x = 1; x < W - 1; x++) {
    const mi = y * W + x;
    if (c.road[mi]) continue;
    // 贴路方向：北 / 南 / 西 / 东
    let side = 0;
    if (c.road[(y - 1) * W + x]) side = 78;
    else if (c.road[(y + 1) * W + x]) side = 83;
    else if (c.road[y * W + x - 1]) side = 87;
    else if (c.road[y * W + x + 1]) side = 69;
    if (!side) continue;
    const x0 = x * 2, y0 = y * 2;
    const zt = (y > 170 && x < 86) ? Z_I : ((x * 7 + y * 13) % 100 < 26 ? Z_C : Z_R);
    const a = ZR(y0, x0);
    for (let q = 0; q < 4; q++) c.zone[ZR(y0 + (q >> 1), x0 + (q & 1))] = zt;
    c.bldLvl[a] = 5; c.bldAge[a] = 30; c.bldPenalty[a] = 0; c.bldStyle[a] = 2;
    c.lotRoot[a] = a; c.lotUnit[a] = 0; c.lotSpan[a] = 2; c.lotDepth[a] = 2; c.lotSide[a] = side; c.lotX0[a] = x0; c.lotY0[a] = y0;
    if (zt === Z_R) c.dwellers[a] = 24.8;
    nb++;
  }
  // 设施：每个片区一套（接路）
  c.facilities.length = 0;
  const kinds = ['POWER', 'WATER', 'TRASH', 'HOSPITAL', 'BIG_HOSPITAL', 'POLICE_HQ', 'FIRE_BRIGADE', 'SCHOOL', 'UNIVERSITY', 'PARK_LARGE', 'TREATMENT', 'SPORTS', 'LIBRARY'];
  for (let k = 0; k < 20; k++) {
    const px = 4 + (k % 5) * 50, py = 4 + Math.floor(k / 5) * 50;
    for (const kd of kinds) {
      const d = FAC_BY_KEY[kd];
      if (!d) continue;
      c.facilities.push({ type: d.id, x: px + 1, y: py + 1, lv: 3 });
    }
  }
  c.dirty.graph = true; c.dirty.coverage = true;
  c._rebuildGraph(); c._rebuildCoverage();
  c._syncPop(); c._computeJobs(); c._matchLabor();
  c.flags = { nb, step };
  return c;
}

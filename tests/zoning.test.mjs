import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { GRID, N, ZGRID, ZN, Z_R, Z_C, Z_I, R_LOCAL, R_ARTERIAL, R_HIGHWAY, ZONE_DEPTH, ROAD_DEF } from '../src/sim/constants.js';

// 造一张平整地图（无水域/丘陵干扰），方便验证分区规则
function flat(seed = 5) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.terrain.fill(0);
  c.hgt.fill(0.4);
  c.freeMode = true;
  return c;
}
const I = (x, y) => y * GRID + x;

test('分区必须贴着道路两侧：不临路被拒绝，临支路/干道可规划，纵深超过 ZONE_DEPTH 被拒', () => {
  const c = flat();
  // 空地上不能规划
  let r = c.setZone(20, 20, Z_R);
  assert.equal(r.ok, false, '不临路不能规划分区');
  assert.match(r.reason, /道路/, '拒绝原因应提示需要贴路');
  // 修一条支路后：紧贴道路的一排分区格可规划（每个模拟格 2×2 细格）
  c.setRoad(20, 20, R_LOCAL);
  assert.equal(c.setZone(21, 20, Z_R).ok, true, '支路右侧（深度 0/1 的分区格）可以规划');
  assert.equal(c.setZone(19, 20, Z_C).ok, true, '支路左侧可以规划');
  assert.equal(c.setZone(20, 19, Z_I).ok, true, '支路上侧可以规划');
  assert.equal(c.setZone(20, 21, Z_I).ok, true, '支路下侧可以规划');
  // 纵深规则：道路在第 20 列（分区列 40-41）→ 两侧各 4 个分区格（列 36..39 与 42..45）可规划；
  // 模拟格 18（列 36-37）深度 2/3 可通过，模拟格 22（列 44-45）深度 2/3 可通过；模拟格 23（列 46-47）超过 4 格 → 拒绝
  assert.equal(c.setZone(18, 20, Z_R).ok, true, '纵深 2~3 个分区格仍可规划');
  r = c.setZone(23, 20, Z_R);
  assert.equal(r.ok, false, '超过 ZONE_DEPTH（4 个分区格）纵深不能规划');
  assert.match(r.reason, /纵深/, '拒绝原因应提示超过分区纵深');
  // 干道（等级 2，4 车道）也算可规划
  c.setRoad(30, 20, R_ARTERIAL);
  assert.equal(c.setZone(31, 20, Z_R).ok, true, '干道旁可以规划');
  // 取消分区不要求临街
  assert.equal(c.setZone(21, 20, 0).ok, true, '取消分区不要求贴路');
  const dz = c.setZone(40, 40, 0);
  assert.notEqual(dz.reason, '只能贴着道路两侧规划（需紧邻支路或干道）', '取消分区不应触发贴路限制');
});

test('高速公路两侧不能规划分区（支路/干道相邻时可以）', () => {
  const c = flat();
  // 一条高速
  for (let x = 10; x <= 20; x++) c.setRoad(x, 10, R_HIGHWAY);
  // 高速两侧：拒绝 + 明确原因
  const r = c.setZone(15, 11, Z_R);
  assert.equal(r.ok, false, '高速旁不能规划分区');
  assert.match(r.reason, /高速/, '应提示是高速公路不能规划');
  assert.equal(c.setZone(15, 9, Z_C).ok, false, '高速另一侧也不能规划');
  // 高速路口（横向干道接入）旁的格子若同时临干道，则允许
  c.setRoad(12, 11, R_ARTERIAL); // 在高速旁接一条干道
  assert.equal(c.setZone(13, 11, Z_R).ok, true, '同时贴近干道时可以规划');
  // 纯高速旁：远离交叉口仍然不行
  assert.equal(c.setZone(18, 11, Z_R).ok, false);
});

test('高架桥（roadElev）不产生临街面，桥下格不能规划', () => {
  const c = flat();
  // 高架桥
  c.setRoad(20, 20, R_ARTERIAL, { elev: true });
  assert.equal(c._canZoneFront(I(20, 20)), false, '高架桥不算可建临街道路');
  assert.equal(c._zoneDepth((20 * 2) * ZGRID + 21 * 2), 255, '高架桥旁的分区格不在可建带内');
  const r = c.setZone(21, 20, Z_R);
  assert.equal(r.ok, false, '高架桥旁不能规划（桥下不是地面街道）');
  // 同一格补一条地面支路（把桥降回地面）→ 可以规划
  c.setRoad(20, 20, R_LOCAL, { elev: false });
  assert.equal(c.setZone(21, 20, Z_R).ok, true);
});

test('只临高速的分区地块不会生长（保护旧存档/预设的脏数据）', () => {
  const c = flat(9);
  // 强行写入一片“高速旁分区”（绕过规则，模拟旧存档）
  for (let x = 10; x <= 20; x++) c.setRoad(x, 10, R_HIGHWAY);
  // 强行写入一片“高速旁分区”（绕过规则，模拟旧存档/预设脏数据）：覆盖两侧模拟格的 2×2 分区细格
  const zset = (x, y, z) => { for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) c.zone[(y * 2 + qy) * ZGRID + (x * 2 + qx)] = z; };
  for (let x = 12; x <= 16; x++) { zset(x, 11, Z_R); zset(x, 9, Z_R); }
  c.dirty.graph = true; c._rebuildGraph();
  // 多跑几天：这些分区格都不应长出建筑
  for (let i = 0; i < 60; i++) c.tickDay(1);
  let grown = 0;
  for (let x = 12; x <= 16; x++) {
    for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) {
      if (c.bldLvl[(11 * 2 + qy) * ZGRID + (x * 2 + qx)] > 0) grown++;
      if (c.bldLvl[(9 * 2 + qy) * ZGRID + (x * 2 + qx)] > 0) grown++;
    }
  }
  assert.equal(grown, 0, '高速旁的分区不应生长建筑');
});

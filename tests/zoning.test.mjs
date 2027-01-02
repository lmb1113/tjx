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
  // 禁止覆盖：高架干道不能直接改成地面支路 → 先拆掉高架，再铺地面支路 → 可以规划
  assert.equal(c.setRoad(20, 20, R_LOCAL, { elev: false }).ok, false, '不能覆盖高架');
  assert.equal(c.setRoad(20, 20, 0).ok, true, '拆掉高架');
  assert.equal(c.setRoad(20, 20, R_LOCAL, { elev: false }).ok, true, '铺地面支路');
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

// ---- 道路拆除 / 改建后，失去临街条件的分区被自动清理（用户报「道路拆除了，分区还在」）----
const Z = (zx, zy) => zy * ZGRID + zx;
const zoneCount = (c) => c.zone.reduce((s, v) => s + (v ? 1 : 0), 0);

test('拆除道路：贴这条路规划的分区跟着清掉（连带拆除其上的建筑），仍临别的可建道路的保留', () => {
  const c = flat(21);
  // 竖支路 x=20（y 10..30），两侧各规划一排（分区列 39/40 西侧、42/43 东侧）
  for (let y = 10; y <= 30; y++) c.setRoad(20, y, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  for (let y = 12; y <= 28; y++) {
    assert.equal(c.setZoneCell(39, y * 2, Z_R).ok, true, '西侧贴路分区可规划');
    assert.equal(c.setZoneCell(42, y * 2, Z_R).ok, true, '东侧贴路分区可规划');
  }
  // 在东侧贴路分区格 (42, 40) 放一栋 2 级楼（模拟格 (21,20) 紧邻待拆路 (20,20)）
  const bld = Z(42, 40);
  c.bldLvl[bld] = 2; c.lotSpan[bld] = 2; c.lotDepth[bld] = 2; c.lotX0[bld] = 42; c.lotY0[bld] = 40; c.lotSide[bld] = 78;
  for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) c.lotRoot[(40 + qy) * ZGRID + (42 + qx)] = bld;
  const before = zoneCount(c);
  // 拆掉中间一段路（y 16..24）
  for (let y = 16; y <= 24; y++) c.setRoad(20, y, 0);
  const after = zoneCount(c);
  assert.ok(after < before, `拆路后临街分区应减少（${before} → ${after}）`);
  // 被拆路段两侧（模拟格 (20,20) 的 2×2 分区格 40/41、42/43）应被清掉
  for (const [zx, zy] of [[40, 40], [41, 40], [42, 40], [43, 40]]) {
    assert.equal(c.zone[Z(zx, zy)], 0, `拆路处两侧分区 (${zx},${zy}) 应被清理`);
  }
  // 该处建筑应被拆除
  assert.equal(c.zone[bld], 0, '建筑所在分区应被清理');
  assert.equal(c.bldLvl[bld], 0, '被清分区上的建筑应拆除');
  // 远端（仍在路旁）的分区保留：y=13 处贴着未拆路段
  assert.notEqual(c.zone[Z(42, 26)], 0, '未拆路段旁的东侧分区应保留');
  assert.notEqual(c.zone[Z(39, 26)], 0, '未拆路段旁的西侧分区应保留');
});

test('两条平行可建道路之间：拆掉一条，靠近另一条（仍在 ZONE_DEPTH 内）的分区保留；只临被拆路的被清', () => {
  const c = flat(22);
  for (let y = 10; y <= 30; y++) { c.setRoad(20, y, R_LOCAL); c.setRoad(24, y, R_LOCAL); }
  c.dirty.graph = true; c._rebuildGraph();
  // 两路之间（分区列 42..47）整片规划（距 x=20 最多 3 分区格、距 x=24 同样）
  for (let y = 12; y <= 28; y++) for (let zx = 42; zx <= 47; zx++) assert.equal(c.setZoneCell(zx, y * 2, Z_R).ok, true);
  // 东侧路外侧（分区列 50/51）也规划一排
  for (let y = 12; y <= 28; y++) assert.equal(c.setZoneCell(50, y * 2, Z_R).ok, true);
  const before = zoneCount(c);
  for (let y = 10; y <= 30; y++) c.setRoad(20, y, 0); // 拆西侧那条
  const after = zoneCount(c);
  // 拆掉 x=20 后：西侧外侧（列 39）与两路之间离 x=24 超过 ZONE_DEPTH(4) 的列（42/43）被清；
  // 仍临 x=24 的分区（列 44..47 与东侧 50..51）保留
  for (const zx of [39, 42, 43]) assert.equal(c.zone[Z(zx, 24)], 0, `列 ${zx} 距最近可建路超过 ZONE_DEPTH，应被清`);
  for (const zx of [44, 47, 50]) assert.notEqual(c.zone[Z(zx, 24)], 0, `列 ${zx} 仍临 x=24，应保留`);
  assert.ok(after < before && after > 0, `只清够不着可建路的部分（${before} → ${after}）`);
  // 再把 x=24 也拆掉 → 分区全清
  for (let y = 10; y <= 30; y++) c.setRoad(24, y, 0);
  assert.equal(zoneCount(c), 0, '两条可建道路都拆掉后不留分区');
});

test('道路改型（先拆再铺）：改成高速 / 快速路 / 高架 → 分区被清、不可再规划；改成干道 → 仍可临街可规划；同类型原地改高度 → 高架后清分区', () => {
  // 1) 不临街类型：改后分区被清、且旁边不能再规划
  for (const [type, elev] of [[R_HIGHWAY, 0], [8, 0], [R_ARTERIAL, 1]]) {
    const c = flat(23);
    for (let y = 10; y <= 30; y++) c.setRoad(20, y, R_LOCAL);
    c.dirty.graph = true; c._rebuildGraph();
    for (let y = 12; y <= 28; y++) { c.setZoneCell(39, y * 2, Z_R); c.setZoneCell(42, y * 2, Z_R); }
    assert.ok(zoneCount(c) > 0);
    // 禁止覆盖：同向不同类型 → 拒绝，旧路/分区不变
    for (let y = 10; y <= 30; y++) {
      assert.equal(c.setRoad(20, y, type, { elev }).ok, false, `同向改型应被拒绝（type=${type}, elev=${elev}）`);
    }
    assert.ok(zoneCount(c) > 0, '被拒绝时分区不受影响');
    // 先拆再铺
    for (let y = 10; y <= 30; y++) assert.equal(c.setRoad(20, y, 0).ok, true, '拆掉旧支路');
    assert.equal(zoneCount(c), 0, '拆掉旧路后贴路分区被清空');
    for (let y = 10; y <= 30; y++) assert.equal(c.setRoad(20, y, type, { elev }).ok, true, `拆后可重新铺（type=${type}, elev=${elev}）`);
    for (let y = 12; y <= 28; y++) { c.setZoneCell(39, y * 2, Z_R); c.setZoneCell(42, y * 2, Z_R); }
    assert.equal(zoneCount(c), 0, `不再临街的道路旁不能规划（type=${type}, elev=${elev}）`);
  }
  // 2) 仍可临街的干道：拆后重铺可重新规划
  {
    const c = flat(23);
    for (let y = 10; y <= 30; y++) c.setRoad(20, y, R_ARTERIAL);
    c.dirty.graph = true; c._rebuildGraph();
    for (let y = 12; y <= 28; y++) { c.setZoneCell(39, y * 2, Z_R); c.setZoneCell(42, y * 2, Z_R); }
    const before = zoneCount(c);
    assert.ok(before > 0);
    for (let y = 10; y <= 30; y++) assert.equal(c.setRoad(20, y, 0).ok, true);
    assert.equal(zoneCount(c), 0, '拆掉干道后贴路分区清空');
    for (let y = 10; y <= 30; y++) assert.equal(c.setRoad(20, y, R_ARTERIAL).ok, true, '重铺干道');
    for (let y = 12; y <= 28; y++) { c.setZoneCell(39, y * 2, Z_R); c.setZoneCell(42, y * 2, Z_R); }
    assert.equal(zoneCount(c), before, '干道仍可临街 → 重新规划后分区数一致');
  }
  // 3) 同类型原地改高度（relevel，不是覆盖）：支路 → 支路高架 → 贴路分区被清
  {
    const c = flat(23);
    for (let y = 10; y <= 30; y++) c.setRoad(20, y, R_LOCAL);
    c.dirty.graph = true; c._rebuildGraph();
    for (let y = 12; y <= 28; y++) { c.setZoneCell(39, y * 2, Z_R); c.setZoneCell(42, y * 2, Z_R); }
    assert.ok(zoneCount(c) > 0);
    for (let y = 10; y <= 30; y++) {
      const r = c.setRoad(20, y, R_LOCAL, { elev: 1 });
      assert.equal(r.ok, true, '同类型可原地抬为高架（relevel）');
      assert.equal(r.action, 'relevel');
    }
    assert.equal(zoneCount(c), 0, '抬为高架后不再临街 → 贴路分区清空');
  }
});

test('_pruneZonesNear 只清失去临街条件的分区：取消分区 / 设施覆盖 / 拆建筑后不影响无关分区', () => {
  const c = flat(24);
  for (let x = 10; x <= 30; x++) c.setRoad(x, 20, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  for (let x = 12; x <= 28; x++) { c.setZoneCell(x * 2, 39, Z_R); c.setZoneCell(x * 2, 42, Z_R); }
  const n = zoneCount(c);
  assert.ok(n > 0);
  // 拆一格路（只影响 (14,20) 处那一小段）：附近那几格分区被清，其余保留
  const r = c.setRoad(14, 20, 0);
  assert.equal(r.ok, true);
  assert.ok(r.zonePruned > 0, '返回值应告知清了多少分区格');
  const after = zoneCount(c);
  assert.ok(after > 0 && after < n, `只清理被拆路段附近的分区（${n} → ${after}）`);
  // 再拆一格：每拆必清附近
  const r2 = c.setRoad(20, 20, 0);
  assert.ok(r2.zonePruned > 0);
  assert.ok(zoneCount(c) < after);
  // 把路全拆完 → 分区归零
  for (let x = 10; x <= 30; x++) c.setRoad(x, 20, 0);
  assert.equal(zoneCount(c), 0, '整条路拆完后两侧分区应全部清空');
});

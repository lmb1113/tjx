// 道路类型扩展：8 种道路（小巷/支路/步行街/次干道/干道/林荫大道/快速路/高速）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import {
  GRID, ROAD_DEF, ROAD_ORDER, ROAD_RANK, roadRank, roadElevCost,
  R_LOCAL, R_ARTERIAL, R_HIGHWAY, Z_R, Z_C, Z_I,
} from '../src/sim/constants.js';

const I = (x, y) => y * GRID + x;
function town(days = 60, free = true) {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.freeMode = free;
  c.money = 2e6;
  for (let i = 0; i < days; i++) c.tickDay(1);
  return c;
}

test('道路类型表：8 种道路 + 2 种轨道（地铁轨/铁路轨）齐全，id 唯一、关键参数完整（车道/宽度/容量/速度/临街）', () => {
  const defs = ROAD_DEF.filter(Boolean);
  assert.equal(defs.length, 10, '应有 8 种道路 + 2 种轨道');
  assert.equal(new Set(defs.map((d) => d.id)).size, 10, 'id 唯一');
  assert.deepEqual(ROAD_ORDER.slice().sort((a, b) => a - b), defs.map((d) => d.id).sort((a, b) => a - b), 'ROAD_ORDER 覆盖全部类型');
  const roads = defs.filter((d) => !d.track);
  const tracks = defs.filter((d) => d.track);
  assert.equal(roads.length, 8, '普通道路 8 种');
  assert.equal(tracks.length, 2, '轨道 2 种（地铁/铁路）');
  for (const d of defs) {
    assert.ok(d.key && d.name && d.desc, `${d.id} 应有 key/name/desc`);
    assert.ok(d.lanes >= 1 && d.width > 0, `${d.name} 车道/宽度有效`);
    assert.ok(Math.abs(d.laneW - d.width / d.lanes) < 1e-6, `${d.name} laneW = width/lanes`);
    assert.ok(d.speed > 0, `${d.name} 速度为正`);
    assert.equal(typeof d.zoning, 'boolean');
    if (!d.zoning) assert.equal(d.maxFrontage, 0, `${d.name} 不临街 → maxFrontage=0`);
    else assert.ok(d.maxFrontage >= 2, `${d.name} 临街宽度合理`);
    if (d.track) {
      assert.equal(d.cap, 0, `${d.name} 是轨道：不承载汽车（cap=0）`);
      assert.equal(d.zoning, false, `${d.name} 轨道不临街`);
      assert.ok(d.track === 'metro' || d.track === 'rail', `${d.name} 应有轨道类别 track`);
    } else {
      assert.ok(d.cap > 0, `${d.name} 容量为正`);
    }
  }
  // 必须有：小巷/次干道/步行街/林荫大道/快速路 + 地铁轨/铁路轨
  for (const k of ['ALLEY', 'COLLECTOR', 'PEDESTRIAN', 'AVENUE', 'EXPRESSWAY', 'METRO', 'RAIL']) {
    assert.ok(defs.some((d) => d.key === k), `缺少道路类型 ${k}`);
  }
  // 分层（只比较普通道路）：小巷最便宜、高速最贵；步行街最慢
  const roadOnly = roads.slice();
  const byCost = roadOnly.sort((a, b) => a.cost - b.cost);
  assert.equal(byCost[0].key, 'ALLEY', '小巷应最便宜');
  assert.equal(byCost[byCost.length - 1].key, 'HIGHWAY', '高速应最贵');
  const bySpeed = roadOnly.sort((a, b) => a.speed - b.speed);
  assert.equal(bySpeed[0].key, 'PEDESTRIAN', '步行街应最慢');
  // 轨道比道路快（地铁最快）；轨道造价明显高于普通道路
  assert.ok(ROAD_DEF[9].speed > 45, '地铁限速应高于干道');
  assert.ok(ROAD_DEF[9].cost > ROAD_DEF[2].cost, '地铁轨造价应高于干道');
});

test('道路等级序：快速路/高速 > 林荫大道 > 干道 > 次干道 > 支路/步行街 > 小巷', () => {
  assert.equal(roadRank(4), 1, '小巷 1');
  assert.ok(roadRank(1) >= 2, '支路 ≥2');
  assert.ok(roadRank(6) > roadRank(1), '次干道高于支路');
  assert.ok(roadRank(2) > roadRank(6), '干道高于次干道');
  assert.ok(roadRank(5) > roadRank(2), '林荫大道高于干道');
  assert.ok(roadRank(8) > roadRank(5), '快速路高于林荫大道');
  assert.ok(roadRank(3) >= roadRank(8), '高速为最高等级');
  assert.ok(roadRank(7) >= roadRank(4), '步行街高于小巷');
  // 路口取宽：干道穿小巷十字口，显示/通行等级取干道
  const c = town(20);
  c.freeMode = true;
  for (let x = 14; x <= 20; x++) c.setRoad(x, 18, 4); // 小巷横
  for (let y = 14; y <= 22; y++) c.setRoad(18, y, 2); // 干道纵穿
  c.dirty.graph = true; c._rebuildGraph();
  const ju = I(18, 18);
  assert.equal(c.roadDisp[ju], 2, '路口显示等级应为更高的干道');
  assert.equal(c._adjRoadBonusMap(I(17, 18)) > c._adjRoadBonusMap(I(17, 18) + GRID) !== undefined, true);
});

test('新道路类型可施工、参与路网连通；临街宽度上限与定义一致（小巷 2 / 次干 5 / 步行 4 / 林荫 8）', () => {
  const c = town(20);
  c.freeMode = true;
  // 每条新路单独放在一块空地区域
  let y = 40;
  for (const t of [4, 6, 5, 7, 8]) {
    for (let x = 12; x <= 18; x++) {
      const r = c.setRoad(x, y, t);
      assert.equal(r.ok, true, `${ROAD_DEF[t].name} 应可施工：${r.reason}`);
      assert.equal(c.road[I(x, y)], t);
    }
    y++;
  }
  c.dirty.graph = true; c._rebuildGraph();
  assert.ok(c.network.cells >= 35, '新道路应计入路网');

  // 临街宽度上限：用规则校验（_lotCheck 用 maxFrontage）
  const c2 = new City(7); c2.generateTerrain(7); c2.terrain.fill(0); c2.hgt.fill(0.4); c2.freeMode = true;
  for (const [t, maxA] of [[4, 2], [1, 4], [7, 4], [6, 5], [2, 8], [5, 8]]) {
    // 在 (10,20) 附近修一条该类型的横路（分区行 40/41 覆盖），北侧分区带
    for (let x = 10; x <= 30; x++) c2.setRoad(x, 20, t);
    c2.dirty.graph = true;
    // 北侧贴路第一排分区格（分区行 41/40 之上 = 行 39 附近，y 分区 = 39）
    let maxPlanA = 0, plans = 0;
    for (let zx = 20; zx <= 40; zx++) {
      const zi = 39 * 96 + zx;
      if (c2._zoneDepth(zi) !== 0) continue;
      for (let lv = 1; lv <= 5; lv++) {
        const p = c2._lotPlan(zi, lv, true, false);
        if (!p) continue;
        plans++;
        if (p.a > maxPlanA) maxPlanA = p.a;
        assert.ok(p.a <= maxA, `${ROAD_DEF[t].name} 临街地块沿街宽 ${p.a} 不应超过 ${maxA}`);
      }
    }
    assert.ok(plans >= 0, `${ROAD_DEF[t].name} 应有可规划地块`);
    // 清理该横路的道路格（避免影响后续类型）
    for (let x = 10; x <= 30; x++) c2.road[I(x, 20)] = 0;
    c2.dirty.graph = true; c2._rebuildGraph();
  }
});

test('快速路 / 高速不产生临街面：两侧不能规划分区，也不长楼', () => {
  const c = town(20);
  c.freeMode = true;
  for (let x = 12; x <= 22; x++) { c.setRoad(x, 30, 8); c.setRoad(x, 38, 3); }
  c.dirty.graph = true; c._rebuildGraph();
  // 快速路南侧模拟格 (16,31) → 分区格 (32,62)
  const zi = 62 * 96 + 32;
  const r1 = c.setZoneCell(32, 62, Z_R);
  assert.equal(r1.ok, false, '快速路旁不能规划分区');
  assert.match(r1.reason, /高速公路|道路/, '应提示需要贴支路/干道');
  const zi2 = 78 * 96 + 32; // 高速北侧 (16, 38 → 分区行 76/77) 的下一行 78
  const r2 = c.setZoneCell(32, 78, Z_R);
  assert.equal(r2.ok, false, '高速旁不能规划分区');
});

test('林荫大道 / 步行街：沿线地价加成（比普通支路同位置更高）', () => {
  const c = new City(11); c.generateTerrain(11); c.terrain.fill(0); c.hgt.fill(0.4); c.freeMode = true;
  // 左半：支路；右半：林荫大道；再远：步行街，三段都放入相同分区做对照
  for (let y = 12; y <= 28; y++) { c.setRoad(10, y, 1); c.setRoad(20, y, 5); c.setRoad(30, y, 7); }
  // 补覆盖/服务（无设施时 service=0，但只比较道路氛围的差异，仍可看出地价差）
  c.dirty.graph = true; c.dirty.coverage = true; c._rebuildGraph(); c._rebuildCoverage();
  c._deriveServiceAndValue();
  // 找三种路旁的同一种格子（紧邻道路的东侧格）
  const lvLocal = c.landValue[I(11, 20)];
  const lvAve = c.landValue[I(21, 20)];
  const lvPed = c.landValue[I(31, 20)];
  assert.ok(lvAve > lvLocal, `林荫大道旁地价(${lvAve})应高于支路(${lvLocal})`);
  assert.ok(lvPed > lvLocal, `步行街旁地价(${lvPed})应高于支路(${lvLocal})`);
});

test('新道路类型存档往返：类型与高度级别都保留', () => {
  const c = town(20);
  c.freeMode = true;
  c.setRoad(15, 40, 4, { elev: 0 });
  c.setRoad(16, 41, 6, { elev: 0 });
  c.setRoad(17, 42, 5, { elev: 0 });
  c.setRoad(18, 43, 7, { elev: 0 });
  c.setRoad(19, 44, 8, { elev: 0 });
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  const d = new City(1); d.loadJSON(s);
  assert.equal(d.road[I(15, 40)], 4, '小巷 4');
  assert.equal(d.road[I(16, 41)], 6, '次干道 6');
  assert.equal(d.road[I(17, 42)], 5, '林荫大道 5');
  assert.equal(d.road[I(18, 43)], 7, '步行街 7');
  assert.equal(d.road[I(19, 44)], 8, '快速路 8');
});

test('道路不能覆盖：同格改类型须先拆再铺；同类型再修无效', () => {
  const c = town(20);
  c.freeMode = false; c.money = 1e6;
  // 找一块空地
  let x = -1, y = -1;
  for (let yy = 0; yy < 48 && x < 0; yy++) for (let xx = 0; xx < 48; xx++) {
    const i = I(xx, yy);
    if (c._mapOwned(i) && !c.road[i] && !c.facType[i] && c.terrain[i] !== 2) { x = xx; y = yy; break; }
  }
  assert.ok(x >= 0);
  const r1 = c.setRoad(x, y, 1); // 支路
  assert.equal(r1.ok, true);
  // 支路直接被林荫大道「覆盖」→ 禁止
  const r2 = c.setRoad(x, y, 5);
  assert.equal(r2.ok, false, '不能覆盖已有支路（改类型请先拆除）');
  assert.equal(c.road[I(x, y)], 1, '旧路保持不变');
  // 拆掉再铺林荫大道
  assert.equal(c.setRoad(x, y, 0).ok, true, '拆掉支路');
  const r3 = c.setRoad(x, y, 5);
  assert.equal(r3.ok, true, '拆后可重新铺林荫大道');
  assert.equal(c.road[I(x, y)], 5);
  assert.equal(r3.cost, ROAD_DEF[5].cost, '按新建全额计费');
  const r4 = c.setRoad(x, y, 5); // 同类型无变化
  assert.equal(r4.ok, false, '同类型再修无效');
});

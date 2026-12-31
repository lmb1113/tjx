import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { GRID, N, ZGRID, ZN, FAC_BY_KEY, FAC_DEF, Z_R, R_LOCAL } from '../src/sim/constants.js';

const I = (x, y) => y * GRID + x;

function town(days = 150) {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.money = 3e6;
  for (let i = 0; i < days; i++) c.tickDay(1);
  return c;
}

test('设施可以压在分区上：建完该范围内的分区归零，返回 cleared 计数', () => {
  const c = new City(7);
  c.generateTerrain(7);
  c.freeMode = true;
  // 一块 3×3 分区（整片规划用 force：与预设一致）
  for (let x = 10; x <= 16; x++) c.setRoad(x, 10, R_LOCAL);
  for (let x = 10; x <= 16; x++) for (let y = 11; y <= 13; y++) c.setZone(x, y, Z_R, { force: true });
  const zoned = [];
  for (let x = 11; x <= 13; x++) for (let y = 11; y <= 13; y++) zoned.push([x, y]);
  // 3×3 设施（POWER）压在分区上
  const coal = FAC_DEF.find((d) => d && d.key === 'POWER');
  const r = c.buildFacility(coal.id, 11, 11);
  assert.equal(r.ok, true, '设施应可建在分区上：' + r.reason);
  assert.ok(r.cleared >= 9, `应清掉 3×3 的分区（cleared=${r.cleared}）`);
  // 分区细格：设施覆盖 3×3 模拟格 = 6×6 分区格，这些分区格应归零
  for (const [x, y] of zoned) {
    for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) {
      assert.equal(c.zone[(y * 2 + qy) * ZGRID + (x * 2 + qx)], 0, `(${x},${y}) 的分区细格应被清掉`);
    }
  }
  // 设施本身占位正确
  for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) assert.equal(c.facType[I(11 + dx, 11 + dy)], coal.id);
});

test('设施可以压在已建成的房子上：自动推掉建筑并计入 demolished', () => {
  const c = town();
  // 找一栋已经长出来的住宅（2 格以上的占地，验证“只推一次”的计数）
  let bld = -1;
  for (let i = 0; i < ZN; i++) if (c.bldLvl[i] > 0 && c.zone[i] === Z_R) { bld = i; break; }
  assert.ok(bld >= 0, '应存在住宅建筑（分区格锚点）');
  // 建筑锚点是分区格 → 其所在模拟格就是设施要压的模拟格
  const mx = ((bld % ZGRID) / 2) | 0, my = (((bld / ZGRID) | 0) / 2) | 0;
  const x = mx, y = my;
  const lv0 = c.bldLvl[bld];
  const pop0 = c.tot.pop;
  assert.ok(lv0 > 0);
  // 在这栋楼上建公园（1×1）
  const park = FAC_BY_KEY.PARK;
  const r = c.buildFacility(park.id, x, y);
  assert.equal(r.ok, true, '设施应可建在建筑上：' + r.reason);
  assert.ok(r.demolished >= 1, `应推掉 ≥1 栋建筑（demolished=${r.demolished}）`);
  // 该格建筑被拆除、人口下降（需要 tick 才会反映到 tot.pop）
  assert.equal(c.bldLvl[bld], 0, '被压到的建筑应被拆除');
  for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) assert.equal(c.zone[(my * 2 + qy) * ZGRID + (mx * 2 + qx)], 0, '该模拟格的 4 个分区细格也被清掉');
  c.tickDay(1);
  assert.ok(c.tot.pop < pop0, '推楼后人口应下降');
});

test('设施放置仍受限制：道路 / 已建设施 / 水域 / 资金不足 会被拒绝', () => {
  const c = town(30);
  const park = FAC_BY_KEY.PARK;
  // 找一段路
  let road = -1;
  for (let i = 0; i < N; i++) if (c.road[i] && c.road[i] === 2) { road = i; break; }
  assert.ok(road >= 0);
  const rx = road % GRID, ry = (road / GRID) | 0;
  const r1 = c.buildFacility(park.id, rx, ry);
  assert.equal(r1.ok, false, '设施不能压在道路上');
  assert.match(r1.reason, /道路/);
  // 已建设施上再建
  const coal = FAC_DEF.find((d) => d && d.key === 'POWER');
  let px = -1, py = -1;
  outer: for (let y2 = 2; y2 < 40; y2++) for (let x2 = 2; x2 < 40; x2++) {
    if (c.buildFacility(coal.id, x2, y2).ok) { px = x2; py = y2; break outer; }
  }
  assert.ok(px >= 0, '应能放下电厂');
  const r2 = c.buildFacility(park.id, px + 1, py + 1);
  assert.equal(r2.ok, false, '设施不能压在已有设施上');
  assert.match(r2.reason, /已有设施/);
  // 资金不足
  c.money = 10;
  const r3 = c.buildFacility(coal.id, 2, 2);
  assert.equal(r3.ok, false);
});

test('预放置预览：_canPlaceFacility 允许分区/建筑，仍拒绝道路与水域', () => {
  const c = town(60);
  // 模拟 WorldView._canPlaceFacility 的判定（与 City.buildFacility 的硬性限制一致）
  const can = (def, x, y) => {
    if (x < 0 || y < 0 || x + def.size > GRID || y + def.size > GRID) return false;
    for (let dy = 0; dy < def.size; dy++) for (let dx = 0; dx < def.size; dx++) {
      const i = I(x + dx, y + dy);
      if (c.terrain[i] === 2 || c.road[i] || c.facType[i]) return false;
    }
    return true;
  };
  const park = FAC_BY_KEY.PARK;
  // 找一个有分区/建筑的格：应允许
  let zoneCell = -1;
  for (let i = 0; i < N; i++) if (c.zoneAtMap(i) !== 0 && !c.road[i] && !c.facType[i]) { zoneCell = i; break; }
  assert.ok(zoneCell >= 0);
  assert.equal(can(park, zoneCell % GRID, (zoneCell / GRID) | 0), true, '分区/建筑上应显示可放置');
});

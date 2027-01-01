// 红绿灯灯盘：每个方向灯箱 = 标准横式三灯（红/黄/绿各一枚圆灯），不再有「右转小圆」
// （历史 bug：绿灯亮时右转小圆跟着亮，看起来像「两个绿圈」）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { City } from '../src/sim/City.js';
import { GRID, R_ARTERIAL } from '../src/sim/constants.js';
import { SIGNAL_LAMPS_PER_GROUP, signalCycleAt } from '../src/sim/signals.js';
import { WorldView } from '../src/render/WorldView.js';
import { TrafficSystem } from '../src/sim/traffic.js';

const I = (x, y) => y * GRID + x;

function crossCity() {
  const c = new City(1);
  c.generateTerrain(1);
  c.freeMode = true;
  c.money = 9e9;
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
    const i = I(x, y);
    if (c._mapOwned(i)) { c.terrain[i] = 0; c.hgt[i] = 0.4; }
  }
  c._gradeNat = null; c._gradeDelta = null; c._gradeIdx = null;
  for (let x = 6; x <= 40; x++) c.setRoad(x, 24, R_ARTERIAL);
  for (let y = 8; y <= 40; y++) c.setRoad(24, y, R_ARTERIAL);
  c.dirty.graph = true;
  c._rebuildGraph();
  return c;
}

/** 只初始化渲染层的「信号灯」部分（不需要浏览器 renderer） */
function signalWorld(city) {
  const w = Object.create(WorldView.prototype);
  w.scene = new THREE.Scene();
  w.city = city;
  w._time = 0;
  w._simT = 0;
  w._initSignalLamps();
  w._rebuildSignals();
  return w;
}

test('红绿灯灯箱：每方向 3 枚圆灯（红/黄/绿），共 12 枚灯面；SIGNAL_LAMPS_PER_GROUP === 3', () => {
  assert.equal(SIGNAL_LAMPS_PER_GROUP, 3, '每组灯箱应为 3 枚灯面（红黄绿各一）');
  const c = crossCity();
  const w = signalWorld(c);
  assert.equal(w._signalObjs.length, 1, '十字路口应有 1 个路口灯组');
  const groups = w._signalObjs[0].groups.filter(Boolean);
  assert.equal(groups.length, 4, '十字路口 4 个驶入方向各 1 组灯箱');
  for (const g of groups) assert.equal(g.lamps.length, 3, `${g.dir} 方向灯组应只有 3 枚灯面（红/黄/绿）`);
  assert.equal(w._sigLampMesh.count, 12, '灯面实例总数 = 4 方向 × 3 灯');
  // 灯面半径相同（不再有更小的「右转小圆」）：3 枚灯面的实例缩放一致
  const m = w._sigLampMesh.instanceMatrix.array;
  const g0 = groups[0].lamps;
  const scales = g0.map((k) => Math.hypot(m[k * 16], m[k * 16 + 1], m[k * 16 + 2]));
  assert.ok(scales.every((s) => Math.abs(s - scales[0]) < 1e-4), `同组灯面应等径（实际 ${scales.map((s) => s.toFixed(3)).join('/')}）`);
});

test('红绿灯点亮：任一时刻每个有路方向最多 1 枚亮灯（不会出现第二个绿灯圈）', () => {
  const c = crossCity();
  const w = signalWorld(c);
  const o = w._signalObjs[0];
  const cols = w._sigLampMesh.instanceColor.array;
  for (let step = 0; step < 40; step++) {
    w._simT = step * 0.37;
    w._updateSignals();
    const cy = signalCycleAt(c, o.i, w._simT);
    for (let gi = 0; gi < 4; gi++) {
      const g = o.groups[gi];
      if (!g) continue;
      let lit = 0;
      for (const k of g.lamps) {
        const r = cols[k * 3], gr = cols[k * 3 + 1], b = cols[k * 3 + 2];
        if (r > 0.5 || gr > 0.5 || b > 0.5) lit++;
      }
      const st = cy.states[g.dir];
      const expect = st === 'green' || st === 'yellow' ? 1 : 0; // 红时 0 枚亮（红灯只在相位首段亮）
      assert.ok(lit <= 1, `t=${w._simT.toFixed(2)} ${g.dir} 方向同时亮 ${lit} 枚灯（应 ≤ 1）`);
      if (st === 'green') assert.equal(lit, 1, `${g.dir} 绿灯相位应恰好 1 枚亮（不能多出第二个绿圈）`);
      if (st === 'yellow') assert.equal(lit, 1, `${g.dir} 黄灯相位应恰好 1 枚亮`);
      if (st === 'off') assert.equal(lit, 0, `${g.dir} 无路方向不应亮灯`);
      void expect;
    }
  }
});

test('红绿灯关闭：灯面全部熄灭且挂停用牌，不点灯', () => {
  const c = crossCity();
  const w = signalWorld(c);
  const rep = c.juncClusters && c.juncClusters[0] ? c.juncClusters[0].rep : I(24, 24);
  c.dirty.graph = true;
  c.toggleSignal(rep % GRID, (rep / GRID) | 0);
  w._rebuildSignals();
  w._simT = 1.0;
  w._updateSignals();
  const cols = w._sigLampMesh.instanceColor.array;
  let lit = 0;
  for (let k = 0; k < w._sigLampMesh.count; k++) {
    const r = cols[k * 3], g2 = cols[k * 3 + 1], b = cols[k * 3 + 2];
    if (r > 0.3 || g2 > 0.3 || b > 0.3) lit++;
  }
  assert.equal(lit, 0, '关闭态不应有亮灯面');
  assert.ok(w._sigOffMesh.count > 0, '关闭态应挂黄色停用牌');
});

// ---------------------------------------------------------------------------
// 回归：切换红绿灯不能「跳」（灯组重建是正确的，但车流不该被重建/瞬移）
//   旧实现：_toggleSignal 里调用 world.rebuildAll() → _vehSys.invalidate() → 下一帧 rebuild()
//   所有车辆按新路径重新投放 → 车瞬间跳到别的位置（实测 30+ 辆、最远 240+ 单位）。
// ---------------------------------------------------------------------------
test('切换红绿灯不重建车流：旧车辆对象与位置都保持不变，只更新灯组/停用牌与边权', () => {
  const c = crossCity();
  for (let d = 0; d < 6; d++) c.tickDay(1);
  const ts = new TrafficSystem(c);
  ts.rebuild();
  assert.ok(ts.list.length > 0, '应有车辆');
  // 构造最小可用的渲染层：只需 refreshSignals 依赖的字段（信号灯 + 签名）
  const w = Object.create(WorldView.prototype);
  w.scene = new THREE.Scene();
  w.city = c;
  w.viewMode = 'none';
  w._time = 0;
  w._simT = 0;
  w._signatures = WorldView.prototype._signatures;
  w._vehSys = ts;
  w._lastRoadSig = '';
  w._initSignalLamps();
  w._rebuildSignals();
  w._rebuildRoads = () => {}; w._rebuildTracks = () => {}; w._rebuildTunnels = () => {};
  w._rebuildBuildings = () => {}; w._rebuildFacilities = () => {}; w._syncFacRings = () => {};
  w._rebuildBlocks = () => {}; w._rebuildTerrain = () => {}; w._rebuildOwnedBorder = () => {};
  w._initUnowned = () => {}; w._rebuildConnections = () => {}; w._rebuildOverlay = () => {};
  w._rebuildRoutes = () => {}; w._applyRoadTint = () => {}; w._recolorBlocks = () => {};
  w._applyViewTint = () => {};
  w.rebuildAll = () => { throw new Error('切换红绿灯不应触发全量 rebuildAll（会重置车辆）'); };
  const rep = c.juncClusters && c.juncClusters[0] ? c.juncClusters[0].rep : I(24, 24);
  const ids = ts.list.map((v) => v.id);
  const refs = ts.list.slice();
  const pos = ts.list.map((v) => ({ x: v.x, z: v.z }));
  const dirty0 = ts.dirty;
  // 走与 App._toggleSignal 相同的路径：toggle → 重算图 → refreshSignals
  const r = c.toggleSignal(rep % GRID, (rep / GRID) | 0);
  assert.equal(r.ok, true);
  c.dirty.graph = true;
  c._rebuildGraph();
  w.refreshSignals();
  assert.equal(ts.dirty, dirty0, '车流系统不应被标记重建');
  assert.equal(ts.list.length, ids.length, '车辆数量不变');
  for (let k = 0; k < refs.length; k++) {
    assert.equal(ts.list[k], refs[k], '同一批车辆对象（不重建）');
    assert.ok(Math.abs(ts.list[k].x - pos[k].x) < 1e-6 && Math.abs(ts.list[k].z - pos[k].z) < 1e-6, '车辆位置不变（不瞬移）');
  }
  // 再走一帧：_netChanged 应认账，不触发 rebuild
  let rebuilt = false;
  const oldRebuild = ts.rebuild.bind(ts);
  ts.rebuild = (...a) => { rebuilt = true; return oldRebuild(...a); };
  ts.step(1 / 60, 0.016);
  assert.equal(rebuilt, false, '切换后车辆步进不应触发重建');
  // 信号灯已按关闭态更新：停用牌出现、灯面全暗
  assert.ok(w._sigOffMesh.count > 0, '关闭后应挂停用牌');
  const cols = w._sigLampMesh.instanceColor.array;
  let lit = 0;
  for (let k = 0; k < w._sigLampMesh.count; k++) if (cols[k * 3] > 0.3 || cols[k * 3 + 1] > 0.3 || cols[k * 3 + 2] > 0.3) lit++;
  assert.equal(lit, 0, '关闭后灯面不应亮');
  // 再次打开 → 停用牌消失
  const r2 = c.toggleSignal(rep % GRID, (rep / GRID) | 0);
  assert.equal(r2.ok, true);
  c.dirty.graph = true; c._rebuildGraph();
  w.refreshSignals();
  assert.equal(w._sigOffMesh.count, 0, '重新开启后停用牌应消失');
});

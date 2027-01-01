// 红绿灯灯盘：每个方向灯箱 = 标准横式三灯（红/黄/绿各一枚圆灯），不再有「右转小圆」
// （历史 bug：绿灯亮时右转小圆跟着亮，看起来像「两个绿圈」）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { City } from '../src/sim/City.js';
import { GRID, R_ARTERIAL } from '../src/sim/constants.js';
import { SIGNAL_LAMPS_PER_GROUP, signalCycleAt } from '../src/sim/signals.js';
import { WorldView } from '../src/render/WorldView.js';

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

// 渲染层性能相关（纯逻辑 + 不依赖浏览器）：
//   1) 建筑 LOD 几何：只保留大体量部件、三角形数大降、顶点色/法线/楼高与精细几何一致
//   2) 建筑实例容量动态扩容：大城不再被初始 130 截断（过去 3.2 万栋只渲染 1170 栋）
//   3) 建筑 LOD 切换（按镜头距离 + 建筑规模滞回）
//   4) 红绿灯配时缓存与直接计算 signalCycleAt 的灯色逐帧一致
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { City } from '../src/sim/City.js';
import { GRID, R_ARTERIAL } from '../src/sim/constants.js';
import { WorldView } from '../src/render/WorldView.js';
import { BLD_MODEL_KEYS, getBldGeometry, getBldLodGeometry, bldLodStats, BLD_LOD_TRI_BUDGET, BLD_LOD_MAX_PARTS, bldModelTop } from '../src/render/bldModels.js';
import { signalCycleAt } from '../src/sim/signals.js';
import { VIEW_BY_KEY } from '../src/sim/views.js';
import { buildMegaCity } from '../tools/mega_city.mjs';

function minimalWorld(city) {
  const w = Object.create(WorldView.prototype);
  w.scene = new THREE.Scene();
  w.city = city;
  w.viewMode = 'none';
  w._viewDef = VIEW_BY_KEY.none;
  w._time = 0;
  w._frame = 0;
  w._rng = () => 0.5;
  w._grow = new Map();
  w._bldInst = [];
  w._growSeen = new Set();
  w._dirty = {};
  w._initBuildings();
  w._initCranes();
  w._craneDummy = new THREE.Object3D();
  w._craneCap = 20;
  w._applyViewTint = WorldView.prototype._applyViewTint;
  w._applyBldLod = WorldView.prototype._applyBldLod;
  return w;
}

test('建筑 LOD 几何：三角形数 ≤ 预算上限、远小于精细模型；顶点色/法线/包围范围与精细一致', () => {
  let fullSum = 0, lodSum = 0;
  for (const key of BLD_MODEL_KEYS) {
    const st = bldLodStats(key);
    assert.ok(st, `${key} 应有 LOD 统计`);
    fullSum += st.full; lodSum += st.lod;
    assert.ok(st.lod <= BLD_LOD_TRI_BUDGET, `${key} LOD 三角形数 ${st.lod} 应 ≤ 预算 ${BLD_LOD_TRI_BUDGET}`);
    assert.ok(st.lod < st.full, `${key} LOD 应少于精细模型（${st.lod} vs ${st.full}）`);
    const lod = getBldLodGeometry(key), full = getBldGeometry(key);
    assert.ok(lod.attributes.position && lod.attributes.normal && lod.attributes.color, `${key} LOD 应有 position/normal/color`);
    // 最高点不高于精细几何、且楼高缓存（与精细一致）不被 LOD 破坏
    let hi = -Infinity, fhi = -Infinity;
    const lp = lod.attributes.position, fp = full.attributes.position;
    for (let i = 0; i < lp.count; i++) { const y = lp.getY(i); assert.ok(Number.isFinite(y), 'LOD 顶点不得为 NaN'); if (y > hi) hi = y; }
    for (let i = 0; i < fp.count; i++) { const y = fp.getY(i); if (y > fhi) fhi = y; }
    assert.ok(hi <= fhi + 0.01, `${key} LOD 最高点 ${hi.toFixed(2)} 不应超过精细几何 ${fhi.toFixed(2)}`);
    assert.ok(Math.abs(bldModelTop(key) - fhi) < 0.05, `${key} 楼高缓存应仍与精细几何一致`);
  }
  const ratio = lodSum / fullSum;
  assert.ok(ratio < 0.12, `LOD 总三角形数应约为精细的 1/10 以下（实际 ${(ratio * 100).toFixed(1)}%）`);
  for (const k of ['r5_2', 'c5_0', 'i5_0']) {
    const st = bldLodStats(k);
    assert.ok(st.lod <= 100, `${k}（重模型）LOD 应压到 100 三角形内，实际 ${st.lod}`);
  }
  assert.ok(BLD_LOD_MAX_PARTS >= 3 && BLD_LOD_MAX_PARTS <= 8, 'LOD 部件数上限应有界');
});

test('建筑实例容量按需扩容：大城 3.2 万栋全部渲染（不再被 130 实例截断），扩容后数据完整', () => {
  const c = buildMegaCity(7);
  // 让风格分散（贴近真实游戏：bldStyle 0..7 随机）
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (const i of c.ownedZoneList) if (c.bldLvl[i] > 0) c.bldStyle[i] = Math.floor(rnd() * 8);
  const w = minimalWorld(c);
  w._rebuildBuildings();
  assert.equal(w._bldTotal, c.flags.nb, '所有建筑都应落入实例（不被容量截断）');
  let rendered = 0, cap = 0;
  for (const key of BLD_MODEL_KEYS) {
    const m = w.bldMeshes[key];
    rendered += m.count; cap += m.userData.cap;
    assert.ok(m.count <= m.instanceMatrix.count, `${key} 实例数不得超过矩阵容量`);
    assert.equal(m.count, w.bldLodMeshes[key].count, `${key} LOD 网格应与精细网格同实例数`);
    assert.equal(m.userData.base.length, m.userData.cap * 3, 'base 颜色缓冲应与容量一致');
    assert.equal(m.geometry.getAttribute('aGrow').count, m.userData.cap, 'aGrow 属性长度应等于容量');
  }
  assert.equal(rendered, c.flags.nb, '所有建筑都是可见实例');
  assert.ok(cap >= c.flags.nb, '扩出的容量应能容纳全部建筑');
  // 第二次重建不再扩容（容量稳定）
  const cap0 = cap;
  w._rebuildBuildings();
  let cap2 = 0; for (const key of BLD_MODEL_KEYS) cap2 += w.bldMeshes[key].userData.cap;
  assert.equal(cap2, cap0, '第二次重建不应再扩容');
  assert.equal(w._bldTotal, c.flags.nb, '第二次重建后仍渲染全部建筑');
});

test('建筑 LOD 切换：大城近距就切 LOD、拉远保持 LOD；小镇只在远距离切换（带滞回）', () => {
  const c = buildMegaCity(7);
  const w = minimalWorld(c);
  w._rebuildBuildings();
  assert.ok(w._bldTotal > 6000, '大城建筑数应大于 6000');
  // 给相机一个控制距离：设置 app（mock camera + controls.target）
  const cam = new THREE.PerspectiveCamera();
  const target = new THREE.Vector3();
  w._app = { camera: cam, controls: { target } };
  const setDist = (d) => { target.set(0, 0, 0); cam.position.set(0, 0, d); };
  // 大城：近距（>110）就切 LOD
  setDist(150); w._applyBldLod();
  assert.equal(w._bldLodMode, true, '大城镜头距离 150 应切 LOD');
  const shownFull = BLD_MODEL_KEYS.filter((k) => w.bldMeshes[k].visible).length;
  const shownLod = BLD_MODEL_KEYS.filter((k) => w.bldLodMeshes[k].visible).length;
  assert.equal(shownFull, 0, '切 LOD 后精细网格应全部隐藏');
  assert.equal(shownLod, BLD_MODEL_KEYS.length, 'LOD 网格应全部显示');
  // 拉到很远处仍保持 LOD
  setDist(600); w._applyBldLod();
  assert.equal(w._bldLodMode, true, '远处保持 LOD');
  // 拉近到 100（< off=80 才退回精细）→ 仍 LOD
  setDist(100); w._applyBldLod();
  assert.equal(w._bldLodMode, true, '滞回区（80~110）内保持 LOD，不抖动');
  // 拉到 60 → 退回精细
  setDist(60); w._applyBldLod();
  assert.equal(w._bldLodMode, false, '大城近距 60 应退回精细');
  assert.ok(BLD_MODEL_KEYS.every((k) => w.bldMeshes[k].visible && !w.bldLodMeshes[k].visible), '退回精细：精细可见、LOD 隐藏');
});

test('红绿灯：WorldView 缓存配时算出的灯色与 signalCycleAt 逐帧一致（配时缓存不改变结果）', () => {
  const c = new City(1);
  c.generateTerrain(1);
  c.freeMode = true; c.money = 9e9;
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) { const i = y * GRID + x; if (c._mapOwned(i)) { c.terrain[i] = 0; c.hgt[i] = 0.4; } }
  c._gradeNat = null; c._gradeDelta = null; c._gradeIdx = null;
  for (let x = 6; x <= 40; x++) c.setRoad(x, 24, R_ARTERIAL);
  for (let y = 8; y <= 40; y++) c.setRoad(24, y, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  c.tickDay(1);
  const w = Object.create(WorldView.prototype);
  w.scene = new THREE.Scene();
  w.city = c; w._time = 0; w._simT = 0;
  w._initSignalLamps();
  w._rebuildSignals();
  assert.ok(w._signalObjs.length >= 1, '应有路口灯组');
  const cols = w._sigLampMesh.instanceColor.array;
  // 亮灯色都是高饱和（红/黄/绿任一分量 > 0.5），灭灯为暗炭灰（< 0.2）——Float32 存储下别用 1e-6 比色值
  const isOn = (idx) => (cols[idx * 3] > 0.5 || cols[idx * 3 + 1] > 0.5 || cols[idx * 3 + 2] > 0.5);
  for (let step = 0; step < 30; step++) {
    w._simT = step * 0.41;
    w._time = step * 0.41;
    w._updateSignals();
    for (const o of w._signalObjs) {
      const cy = signalCycleAt(c, o.i, w._simT);
      for (const g of o.groups) {
        if (!g) continue;
        const st = cy.states[g.dir];
        // 每组三灯：red/yellow/green 各自亮 iff 对应状态；off 时全暗
        assert.equal(isOn(g.lamps[0]), st === 'red', `t=${w._simT.toFixed(2)} ${g.dir} 红灯应${st === 'red' ? '亮' : '灭'}`);
        assert.equal(isOn(g.lamps[1]), st === 'yellow', `t=${w._simT.toFixed(2)} ${g.dir} 黄灯应${st === 'yellow' ? '亮' : '灭'}`);
        assert.equal(isOn(g.lamps[2]), st === 'green', `t=${w._simT.toFixed(2)} ${g.dir} 绿灯应${st === 'green' ? '亮' : '灭'}`);
      }
    }
  }
});

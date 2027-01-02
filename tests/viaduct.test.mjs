// 高架桥细节：桥墩必须立在「桥面走线中心」正下方（斜向高架不能放到格心 → 否则墩子飘在桥外），
//   桥墩更细（细柱 + 盖梁），桥面两侧有护栏（立柱 + 上下横梁），坡道斜板连接不同高度。
//   用真 WorldView 的 _rebuildRoads 输出（无需浏览器 renderer）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { City } from '../src/sim/City.js';
import { GRID, CELL, ELEV, R_ARTERIAL, R_LOCAL } from '../src/sim/constants.js';
import { commitRoute, polylineCells } from '../src/sim/roadtools.js';
import { WorldView } from '../src/render/WorldView.js';
import { strokeRuns } from '../src/render/strokegrid.js';

const I = (x, y) => y * GRID + x;
const WX = (gx) => (gx - GRID / 2 + 0.5) * CELL;
const WZ = (gy) => (gy - GRID / 2 + 0.5) * CELL;

function flatCity(seed = 1) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.freeMode = true; c.money = 9e9;
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
    const i = I(x, y);
    if (c._mapOwned(i)) { c.terrain[i] = 0; c.hgt[i] = 0.4; }
  }
  c._gradeNat = null; c._gradeDelta = null; c._gradeIdx = null; c._gradeDeck = null;
  return c;
}

/** 只构造渲染层的道路部分（无需浏览器 renderer） */
function roadWorld(city) {
  const w = Object.create(WorldView.prototype);
  w.scene = new THREE.Scene();
  w.city = city;
  w._time = 0; w._simT = 0; w._hover = -1; w._selected = -1; w._dirty = {};
  w._initRoads();
  w._roadColorMode = 0;
  w._rebuildRoads(true);
  return w;
}
/** 读取一个 InstancedMesh 的实例变换（位置 + 旋转 + 缩放） */
function instances(m) {
  const a = m.instanceMatrix.array;
  const out = [];
  for (let k = 0; k < m.count; k++) {
    const o = k * 16;
    out.push({ x: a[o + 12], y: a[o + 13], z: a[o + 14], m: Array.from(a.slice(o, o + 16)) });
  }
  return out;
}

test('斜向高架：桥墩必须落在笔画走线中心的正下方（不能放在格心 → 否则墩子偏到桥外）', () => {
  const c = flatCity(2);
  // 斜向高架（1 级）：直线 (14,30) → (30,18)，用 polylineCells 栅格化 + commitRoute + addStroke（同 App 拖拽）
  const pts = [{ x: 14, y: 30 }, { x: 30, y: 18 }];
  const cells = polylineCells(pts);
  const r = commitRoute(c, cells, R_ARTERIAL, { elev: 1 });
  assert.ok(r.changed > 10, '斜向高架应铺出多格');
  c.addStroke(R_ARTERIAL, pts, r.changedCells.filter(([x, y]) => c.roadElev[I(x, y)] === 1));
  c.dirty.graph = true; c._rebuildGraph();
  const w = roadWorld(c);
  // 笔画走线在每格的采样中心
  const st = c.roadStrokes[c.roadStrokes.length - 1];
  const sgr = strokeRuns(c, st, new Set());
  assert.ok(sgr && sgr.samples && sgr.samples.length > 0, '应有走线采样点');
  const centers = new Map();
  for (const p of sgr.samples) {
    const ci = I(Math.round(p.gx), Math.round(p.gy));
    if (!c.roadElev[ci]) continue;
    const a = centers.get(ci) || { x: 0, z: 0, n: 0 };
    a.x += p.x; a.z += p.z; a.n++;
    centers.set(ci, a);
  }
  assert.ok(centers.size >= 10, '高架格应有走线采样');
  // 桥墩是 2 个实例一组（柱身 + 盖梁），柱身实例在 (px, gy, pz) —— 用实例 y 最低的是柱身
  const pier = instances(w.elevPierMesh);
  const shafts = [];
  for (let k = 0; k < pier.length; k += 2) shafts.push(pier[k]); // 柱身
  assert.ok(shafts.length > 0, '应有桥墩');
  for (const [ci, a] of centers) {
    const cx = a.x / a.n, cz = a.z / a.n;
    const hit = shafts.find((s) => Math.hypot(s.x - cx, s.z - cz) < 0.35);
    assert.ok(hit, `格 (${ci % GRID},${(ci / GRID) | 0}) 的桥墩应落在走线中心 (${cx.toFixed(2)}, ${cz.toFixed(2)}) 附近`);
    // 关键：墩位不能跑到格心上去（斜向时格心偏离走线中心 1~2 单位）
    if (Math.hypot(WX(ci % GRID) - cx, WZ((ci / GRID) | 0) - cz) > 0.8) {
      assert.ok(Math.hypot(hit.x - WX(ci % GRID), hit.z - WZ((ci / GRID) | 0)) > 0.5, '桥墩不应在格心（否则就是旧的偏移 bug）');
    }
  }
});

test('桥墩更细且带盖梁：柱身截面 0.46、盖梁横跨桥宽；护栏有立柱 + 上下横梁，高度在桥面之上', () => {
  const c = flatCity(3);
  const pts = [{ x: 12, y: 24 }, { x: 28, y: 24 }];
  const cells = polylineCells(pts);
  const r = commitRoute(c, cells, R_ARTERIAL, { elev: 1 });
  c.dirty.graph = true; c._rebuildGraph();
  const w = roadWorld(c);
  const piers = instances(w.elevPierMesh);
  assert.ok(piers.length >= 2 * 10, '每格应有一组桥墩（柱身 + 盖梁）');
  const shaft = piers[0], cap = piers[1];
  const scaleOf = (inst) => [Math.hypot(inst.m[0], inst.m[1], inst.m[2]), Math.hypot(inst.m[4], inst.m[5], inst.m[6]), Math.hypot(inst.m[8], inst.m[9], inst.m[10])];
  const sS = scaleOf(shaft), sC = scaleOf(cap);
  assert.ok(sS[0] < 0.6 && sS[2] < 0.6, `柱身应细（<0.6），实际 ${sS[0].toFixed(2)}×${sS[2].toFixed(2)}`);
  // 盖梁比柱身宽（横跨桥面），且很薄（高 <= 0.2）
  assert.ok(sC[0] > sS[0] * 1.5, '盖梁应比柱身宽');
  assert.ok(sC[1] <= 0.2, `盖梁应很薄，实际 ${sC[1].toFixed(2)}`);
  // 墩顶不高于桥面（顶 = 柱身顶 + 盖梁 = bridgeH - 0.3）
  const gy = 0.4, bridgeH = 1 * ELEV.height;
  assert.ok(Math.abs((shaft.y + sS[1] + sC[1]) - (gy + bridgeH - 0.3)) < 0.05, '墩顶应正好顶到桥面底（不悬空、不插进路面）');

  // 护栏：每格每侧 1 立柱 + 2 横梁 → 每格 6 实例
  const rails = instances(w.elevRailMesh);
  assert.ok(rails.length >= 6 * 10, '应有护栏（立柱 + 上下横梁）');
  // 护栏高度：在桥面（gy + bridgeH）之上、不超过 1 单位
  const yTop = gy + bridgeH;
  for (const rl of rails) assert.ok(rl.y >= yTop - 0.1 && rl.y <= yTop + 1.0, `护栏应在桥面附近（${rl.y.toFixed(2)} vs ${yTop.toFixed(2)}）`);
  // 护栏横向偏移：离路中线约半个路宽（两侧各一条，不在中线）
  const halfW = 4.8 / 2;
  const offs = rails.filter((q) => Math.abs(q.z - WZ(24)) > 0.2).map((q) => Math.abs(q.z - WZ(24)));
  assert.ok(offs.length > 0, '护栏应偏离中线（在桥面两侧）');
  for (const o of offs) assert.ok(o > halfW - 1.2 && o < halfW + 0.6, `护栏横向应在桥面边缘附近（off=${o.toFixed(2)}, halfW=${halfW}）`);
});

test('高架护栏存在且与桥面同高：护栏不落到地面（旧 bug：漏加地面高度）', () => {
  const c = flatCity(4);
  // 地形抬高到 2.0，确保护栏跟着地面高度走
  for (let y = 14; y <= 30; y++) for (let x = 8; x <= 34; x++) c.hgt[I(x, y)] = 2.0;
  const pts = [{ x: 10, y: 22 }, { x: 20, y: 22 }];
  const cells = polylineCells(pts);
  commitRoute(c, cells, R_ARTERIAL, { elev: 2 });
  c.dirty.graph = true; c._rebuildGraph();
  const w = roadWorld(c);
  const rails = instances(w.elevRailMesh);
  assert.ok(rails.length > 0, '应有护栏');
  const deckTop = 2.0 + 2 * ELEV.height; // 地形 2.0 + 2 级×3
  for (const rl of rails) assert.ok(rl.y > deckTop - 0.2, `护栏应在桥面之上（${rl.y.toFixed(2)} > ${deckTop.toFixed(2)}），不能落回地面`);
  const piers = instances(w.elevPierMesh);
  for (const p of piers) assert.ok(p.y >= 2.0 - 1e-6, '桥墩底部应落在地面高度上');
});

test('立交模板跨线桥（双层交叉格）：桥面层也有桥墩 + 护栏；与地面层不冲突', () => {
  const c = flatCity(5);
  // 直接拼一个跨线桥：东西地面干道 + 南北高架快速路（交叉格自动双层）
  const hc = []; for (let x = 10; x <= 30; x++) hc.push([x, 20]);
  commitRoute(c, hc, R_ARTERIAL);
  const vc = []; for (let y = 14; y <= 26; y++) vc.push([20, y]);
  const rv = commitRoute(c, vc, 8, { elev: 2 });
  assert.equal(rv.failed, 0, '高架跨过地面干道应成功');
  const ci = I(20, 20);
  assert.equal(c.over[ci], 8, '交叉格是双层（桥面层）');
  c.dirty.graph = true; c._rebuildGraph();
  const w = roadWorld(c);
  const piers = instances(w.elevPierMesh);
  const rails = instances(w.elevRailMesh);
  assert.ok(piers.length > 0 && rails.length > 0, '跨线桥应有桥墩与护栏');
  // 交叉格桥面高度 = 0.4 + 2×3；桥墩在交叉格处、护栏在桥面高度
  const deckTop = 0.4 + 2 * ELEV.height;
  const near = rails.filter((q) => Math.abs(q.x - WX(20)) < 2.5 && Math.abs(q.z - WZ(20)) < 2.5);
  assert.ok(near.length > 0, '交叉格附近应有护栏');
  for (const q of near) assert.ok(q.y > deckTop - 0.2, '桥面护栏在桥面高度');
});

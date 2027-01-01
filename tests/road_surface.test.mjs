// 路面与地形贴合：路面顶面 = 设计高程 + 极薄抬升（ROAD_LIFT），板厚（ROAD_DEF[].h）埋在地面以下
// （历史问题：路板顶面在设计高程上方一整块 def.h（0.16~0.42）+ 竖直侧壁 → 路网远看像铺了一层层“凸出来的厚板”）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { City } from '../src/sim/City.js';
import { GRID, R_ARTERIAL, R_LOCAL, ROAD_DEF } from '../src/sim/constants.js';
import { applyPreset } from '../src/sim/preset.js';
import { WorldView } from '../src/render/WorldView.js';

const I = (x, y) => y * GRID + x;
const ROAD_LIFT_MAX = 0.1; // 允许的路面抬升上限（越小越贴合地面）

function flatCity(seed = 1) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.freeMode = true;
  c.money = 9e9;
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
    const i = I(x, y);
    if (c._mapOwned(i)) { c.terrain[i] = 0; c.hgt[i] = 0.4; }
  }
  c._gradeNat = null; c._gradeDelta = null; c._gradeIdx = null;
  return c;
}

/** 只构造渲染层的道路部分（无需浏览器 renderer） */
function roadWorld(city) {
  const w = Object.create(WorldView.prototype);
  w.scene = new THREE.Scene();
  w.city = city;
  w._time = 0;
  w._simT = 0;
  w._hover = -1;
  w._selected = -1;
  w._dirty = {};
  w._initRoads();
  w._roadColorMode = 0;
  w._rebuildRoads(true);
  return w;
}

/** 每个道路实例的顶面高度：几何已 translate(0,0.5,0) → 顶面 = 实例 y + 纵向缩放 */
function roadTops(w) {
  const rm = w.roadMesh, im = rm.instanceMatrix.array;
  const out = [];
  for (let k = 0; k < rm.count; k++) {
    const o = k * 16;
    const ty = im[o + 13];
    const sy = Math.hypot(im[o + 4], im[o + 5], im[o + 6]);
    const tx = im[o + 12], tz = im[o + 14];
    // 几何已 translate(0, 0.5, 0)：本地 y∈[0,1] → 顶面世界高度 = ty + 本地方向 y 分量（含纵坡倾斜）
    const top = ty + im[o + 5];
    out.push({ tx, ty, tz, sy, top });
  }
  return out;
}

test('路面顶面贴合设计高程（不再高出整块板厚）：平地道路顶面离地面只有极薄抬升', () => {
  const c = flatCity(1);
  for (let x = 6; x <= 40; x++) c.setRoad(x, 24, R_ARTERIAL);
  c.dirty.graph = true;
  c._rebuildGraph();
  const w = roadWorld(c);
  const tops = roadTops(w);
  assert.ok(tops.length > 20, '应有路面实例');
  for (const t of tops) {
    const deck = c.roadDeck[I(Math.round(t.tx / 8 + 128 - 0.5), Math.round(t.tz / 8 + 128 - 0.5))];
    const lift = t.top - deck;
    assert.ok(lift > 0 && lift < ROAD_LIFT_MAX, `路面顶面应只高出设计高程 ${ROAD_LIFT_MAX} 以内（实际 ${lift.toFixed(3)}，def.h=${ROAD_DEF[R_ARTERIAL].h}）`);
  }
  // 板体中心在地面以下：顶面 - 全厚 < 设计高程
  const t0 = tops[0];
  assert.ok(t0.top - t0.sy < 0.4, '板厚应埋入地面以下（底面低于设计高程）');
});

test('不同等级道路的路面顶面都与设计高程齐平（干道 0.42 / 支路 0.22 的板厚不再外露）', () => {
  const c = flatCity(2);
  for (let x = 6; x <= 40; x++) c.setRoad(x, 24, R_ARTERIAL);   // 干道 h=0.42
  for (let x = 6; x <= 40; x++) c.setRoad(x, 28, R_LOCAL);      // 支路 h=0.22
  c.dirty.graph = true;
  c._rebuildGraph();
  const w = roadWorld(c);
  const tops = roadTops(w);
  let nA = 0, nL = 0;
  for (const t of tops) {
    const gx = Math.round(t.tx / 8 + 128 - 0.5), gy = Math.round(t.tz / 8 + 128 - 0.5);
    const lvl = c.road[I(gx, gy)];
    if (lvl !== R_ARTERIAL && lvl !== R_LOCAL) continue;
    const deck = c.roadDeck[I(gx, gy)];
    const lift = t.top - deck;
    assert.ok(lift > 0 && lift < ROAD_LIFT_MAX, `(${gx},${gy}) 路面顶面应与设计高程齐平（lift=${lift.toFixed(3)}）`);
    if (lvl === R_ARTERIAL) nA++; else nL++;
  }
  assert.ok(nA > 10 && nL > 10, '两条路都应画出来');
});

test('坡道：路面仍连续贴合纵坡（相邻格顶面高差 ≤ 纵坡上限 + 微小抬升）', () => {
  const c = flatCity(3);
  // 缓坡：沿 x 方向上升
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
    const i = I(x, y);
    if (c._mapOwned(i)) c.hgt[i] = 0.4 + Math.max(0, Math.min(3.4, (x - 10) * 0.12));
  }
  c._gradeNat = null;
  for (let x = 6; x <= 40; x++) c.setRoad(x, 24, R_ARTERIAL);
  c.dirty.graph = true;
  c._rebuildGraph();
  const w = roadWorld(c);
  const tops = roadTops(w);
  const byCol = new Map();
  for (const t of tops) {
    const gx = Math.round(t.tx / 8 + 128 - 0.5);
    byCol.set(gx, t);
  }
  let maxD = 0;
  for (let x = 10; x <= 36; x++) {
    const a = byCol.get(x), b = byCol.get(x + 1);
    if (!a || !b) continue;
    maxD = Math.max(maxD, Math.abs(b.top - a.top));
  }
  assert.ok(maxD > 0.05, '坡道上路面顶面应随纵坡变化');
  assert.ok(maxD < 1.2, `坡道相邻格高差应受纵坡约束（实际 ${maxD.toFixed(2)}）`);
});

test('预设小镇：所有路面顶面都贴在设计高程附近（没有整条路凸起）', () => {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.dirty.graph = true;
  c._rebuildGraph();
  const w = roadWorld(c);
  const tops = roadTops(w);
  assert.ok(tops.length > 100, '示例小镇应有大量路面实例');
  let sum = 0, checked = 0, worstExcess = 0;
  for (const t of tops) {
    const gx = Math.round(t.tx / 8 + 128 - 0.5), gy = Math.round(t.tz / 8 + 128 - 0.5);
    const i = I(gx, gy);
    if (!c.road[i] || c.roadDeck[i] < -900) continue;
    // 高架（roadElev>0）桥面本来就高于地面；隧道格不画地表板 —— 这两类不在本断言范围内
    if (c.roadElev && c.roadElev[i]) continue;
    if (c.roadTunnel && c.roadTunnel[i]) continue;
    checked++;
    const lift = t.top - c.roadDeck[i];
    // 坡道格：带中点按相邻两格平均、会使顶面相对本格设计高程偏移（接缝连续）→ 允许 = 邻格最大高差的一半
    let nbMax = 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const j = I(gx + dx, gy + dy);
      if (j < 0 || j >= GRID * GRID) continue;
      if (!c.road[j] || c.roadDeck[j] < -900) continue;
      nbMax = Math.max(nbMax, Math.abs(c.roadDeck[j] - c.roadDeck[i]));
    }
    // 关键：顶面不得再高出整块板厚（旧问题 = +def.h，0.16~0.42）
    const excess = lift - (0.10 + nbMax * 0.5);
    worstExcess = Math.max(worstExcess, excess);
    sum += lift;
  }
  assert.ok(checked > 50, '应检查到大量路面实例');
  // 坡道格顶面相对本格设计高程必然有 = 邻格高差一半的倾斜量（两端取与邻格边界中点）→ 用 <= 0.02 的余量
  const avg = sum / checked;
  assert.ok(avg < 0.15, `平均抬升应很小（实际 ${avg.toFixed(3)}）`);
  assert.ok(worstExcess <= 0.02, `示例小镇路面顶面都不应高出「设计高程 + 邻格倾斜量 + 0.1」（超出 ${worstExcess.toFixed(3)}）`);
});

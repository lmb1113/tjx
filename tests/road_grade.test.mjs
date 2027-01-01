// 道路纵坡 / 削填 / 隧道：坡度上限、削填地形、隧道判定、渲染色、存档与撤销一致性
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { GRID, GRADE, R_ARTERIAL, R_LOCAL, ELEV } from '../src/sim/constants.js';
import { evaluateRoute } from '../src/sim/roadtools.js';
import * as THREE from 'three';
import { WorldView } from '../src/render/WorldView.js';

const I = (x, y) => y * GRID + x;

/** 一块平地（0.4）+ 一座陡峭山包（坡度 > 纵坡上限 → 必须削填/隧道） */
function hillCity(seed = 1, peak = 10) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.freeMode = true;
  c.money = 9e9;
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
    const i = I(x, y);
    if (!c._mapOwned(i)) continue;
    c.terrain[i] = 0; c.hgt[i] = 0.4;
  }
  // 山包（中心 22,24，半径 5.5；峰高 peak，坡度约 2.5/格 → 远超纵坡上限）
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
    const i = I(x, y);
    if (!c._mapOwned(i)) continue;
    const d = Math.hypot(x - 22, y - 24);
    if (d < 5.5) c.hgt[i] = 0.4 + peak * Math.pow(1 - d / 5.5, 1.2);
  }
  c._gradeNat = null; c._gradeDelta = null; c._gradeIdx = null;
  return c;
}
function buildEastWest(c) {
  for (let x = 8; x <= 38; x++) c.setRoad(x, 24, R_ARTERIAL);
  c.dirty.graph = true;
  c._rebuildGraph();
  c.settleRoadGrade();
}

test('纵坡：修路后相邻两格路面高差不超过最大纵坡（地面坡段被削/填成连续坡道）', () => {
  const c = hillCity(1, 10);
  buildEastWest(c);
  let maxStep = 0;
  for (let x = 8; x < 38; x++) {
    const a = c.roadDeck[I(x, 24)], b = c.roadDeck[I(x + 1, 24)];
    if (a < -900 || b < -900) continue;
    maxStep = Math.max(maxStep, Math.abs(b - a));
  }
  assert.ok(maxStep <= GRADE.maxGrade + 0.02, `相邻路面高差应 ≤ ${GRADE.maxGrade}，实际 ${maxStep.toFixed(2)}`);
  // 路面连续（没有断开的格）
  for (let x = 8; x <= 38; x++) assert.ok(c.roadDeck[I(x, 24)] > -900, `(${x},24) 应有路面高程`);
});

test('纵坡：坡段会自动削方 / 填方（地形被改成路基，路面不会被山坡埋住）', () => {
  const c = hillCity(1, 10);
  const natBefore = new Map();
  for (let x = 8; x <= 38; x++) natBefore.set(x, c.hgt[I(x, 24)]);
  buildEastWest(c);
  let cut = 0, fill = 0;
  for (let x = 8; x <= 38; x++) {
    const i = I(x, 24);
    if (c.isTunnel(i)) continue; // 隧道格山体保留（不削填）
    const d = c.hgt[i] - c.roadDeck[i];
    // 地面路：地形必须等于路面（削填完毕）
    assert.ok(Math.abs(d) < 0.06, `(${x},24) 地形应等于路面：hgt ${c.hgt[i].toFixed(2)} vs deck ${c.roadDeck[i].toFixed(2)}`);
    const cf = c.cutFillAt(i);
    if (cf > 0.05) cut++; else if (cf < -0.05) fill++;
  }
  assert.ok(cut > 0, '坡段应出现削方');
  assert.ok(fill > 0, '坡段应出现填方');
});

test('纵坡：山体高出路面太多 → 自动判为隧道（山体保持、路面埋在山下）', () => {
  const c = hillCity(1, 10);
  buildEastWest(c);
  const tun = c.tunnelCount();
  assert.ok(tun > 0, '穿越高山的道路应出现隧道段');
  // 隧道格：山体保持自然地形（hgt 高于路面），且路面高程仍连续
  let checked = 0, deep = 0;
  for (let x = 8; x <= 38; x++) {
    const i = I(x, 24);
    if (!c.isTunnel(i)) continue;
    checked++;
    const cut = c.hgt[i] - c.roadDeck[i];
    // 隧道段由「挖方 > cutMax」的格 + 相邻深挖格（> tunnelMinCut）合并而成：
    //   每个隧道格都必须明显高于路面（山体保留），且至少有一格挖方超过 cutMax（真正的穿山段）
    assert.ok(cut > GRADE.tunnelMinCut - 0.1, `隧道格应保留山体（地形高于路面，cut=${cut.toFixed(2)}）`);
    if (cut > GRADE.cutMax - 0.1) deep++;
  }
  assert.ok(checked === tun, '隧道格数应与统计一致');
  assert.ok(deep > 0, '隧道段中应至少有一格挖方超过 cutMax');
});

test('隧道：修路后按格补收隧道造价；拆掉后隧道消失', () => {
  const c = hillCity(1, 10);
  for (let x = 8; x <= 38; x++) c.setRoad(x, 24, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  c.freeMode = false; // 收费模式：隧道造价应真实扣除
  const before = c.money;
  const r = c.settleRoadGrade();
  assert.ok(r.tunnels > 0, '应有新隧道');
  assert.equal(r.cost, r.tunnels * GRADE.tunnelCost, '隧道造价 = 格数 × 单价');
  assert.equal(Math.round(before - c.money), r.cost, '资金应扣除隧道造价');
  // 幂等：再算一次不重复收费
  const r2 = c.settleRoadGrade();
  assert.equal(r2.tunnels, 0);
  assert.equal(r2.cost, 0);
  // 拆掉隧道段 → 隧道消失
  for (let x = 18; x <= 26; x++) c.setRoad(x, 24, 0);
  c.dirty.graph = true; c._rebuildGraph(); c.settleRoadGrade();
  assert.equal(c.tunnelCount(), 0, '拆掉穿山段后不应再有隧道');
});

test('纵坡：平地上修路不应削填、不产生隧道', () => {
  const c = new City(3);
  c.generateTerrain(3);
  c.freeMode = true; c.money = 9e9;
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
    const i = I(x, y);
    if (!c._mapOwned(i)) continue;
    c.terrain[i] = 0; c.hgt[i] = 0.4;
  }
  c._gradeNat = null; c._gradeDelta = null; c._gradeIdx = null;
  for (let x = 8; x <= 38; x++) c.setRoad(x, 24, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph(); c.settleRoadGrade();
  assert.equal(c.tunnelCount(), 0, '平地不应有隧道');
  let cf = 0;
  for (let x = 8; x <= 38; x++) cf += Math.abs(c.cutFillAt(I(x, 24)));
  assert.ok(cf < 0.05, `平地不应削填，实际 ${cf.toFixed(3)}`);
  for (let x = 8; x <= 38; x++) assert.ok(Math.abs(c.roadDeck[I(x, 24)] - 0.4) < 0.01, '平地路面高程应 = 地面');
});

test('纵坡：路线评估会预估削填与隧道格数，并把隧道造价计入费用', () => {
  const c = hillCity(2, 10);
  const cells = [];
  for (let x = 8; x <= 38; x++) cells.push([x, 24]);
  const ev = evaluateRoute(c, cells, R_ARTERIAL, { elev: 0 });
  assert.ok(ev.segValid.every(Boolean), '路线应可建');
  assert.ok(ev.tunnel > 0, '穿山路线应预估出隧道');
  assert.ok(ev.cut > 0 && ev.fill > 0, '应预估出削方与填方');
  assert.ok(ev.tunnelCost > 0, '隧道造价应计入');
});

test('纵坡：存档往返后纵断面、削填与隧道保持一致（削填不固化进地形）', () => {
  const c = hillCity(4, 10);
  buildEastWest(c);
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  assert.ok(Array.isArray(s.gradeNat), '存档应携带自然地形快照');
  const d = new City(1);
  d.loadJSON(s);
  assert.equal(d.tunnelCount(), c.tunnelCount(), '读档后隧道数一致');
  for (let x = 8; x <= 38; x++) {
    const i = I(x, 24);
    assert.ok(Math.abs(d.hgt[i] - c.hgt[i]) < 0.02, `读档后地形一致 (${x},24)`);
    assert.ok(Math.abs(d.roadDeck[i] - c.roadDeck[i]) < 0.05, `读档后路面高程一致 (${x},24)`);
    assert.ok(Math.abs(d.cutFillAt(i) - c.cutFillAt(i)) < 0.05, `读档后削填量一致 (${x},24)`);
  }
});

test('纵坡：轨道与道路同样按纵断面连续（轨道也可走坡/隧道）', () => {
  const c = hillCity(5, 10);
  // 地铁轨（id 9）横穿山包
  for (let x = 8; x <= 38; x++) c.setRoad(x, 24, 9);
  c.dirty.graph = true; c._rebuildGraph(); c.settleRoadGrade();
  // 铺轨道不产生削填以外的异常（轨道格同样有路面高程）
  let n = 0;
  for (let x = 8; x <= 38; x++) {
    const i = I(x, 24);
    if (c.roadDeck[i] > -900) n++;
    if (x > 8) {
      const a = c.roadDeck[I(x - 1, 24)], b = c.roadDeck[i];
      if (a > -900 && b > -900 && !c.isTunnel(i) && !c.isTunnel(I(x - 1, 24))) {
        assert.ok(Math.abs(b - a) <= GRADE.maxGrade + 0.02, `轨道相邻高差应受纵坡约束 (${x})`);
      }
    }
  }
  assert.equal(n, 31, '轨道格应有路面高程');
});

// ---------------------------------------------------------------------------
// 回归：路面被地形掩埋（山体斜插进车道）+ 坡道要顺（不能变成尖峰）
//   旧实现的问题：
//     ① 地形网格顶点按 (ix/N)*(GRID-1) 采样 → 与逻辑格心差半个格（格心被邻格高度平均）；
//     ② 削填只覆盖路格 ±1.6 格、边坡 0.9/格 → 缓坡上地形仍高出路面，车道被山体埋掉；
//     ③ 纵断面只做「投影到 ±maxGrade」不做平滑 → 路面跟着逐格地形抖动成锯齿尖峰。
// ---------------------------------------------------------------------------
/** 在 Node 里复现渲染用的地形网格顶点高度（与 WorldView._rebuildTerrain 同一套采样） */
function terrainMeshAt(city, gx, gy) {
  const w = Object.create(WorldView.prototype);
  w.scene = new THREE.Scene();
  w.city = city;
  const geo = new THREE.PlaneGeometry(GRID * 8, GRID * 8, GRID, GRID);
  geo.rotateX(-Math.PI / 2);
  w.terrainMesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
  w._rebuildTerrain();
  return (x, y) => {
    const pos = geo.attributes.position;
    const vy = (ix, iz) => pos.getY(iz * (GRID + 1) + ix);
    const vx = x + 0.5, vz = y + 0.5;
    const ix = Math.min(GRID - 1, Math.max(0, Math.floor(vx))), iz = Math.min(GRID - 1, Math.max(0, Math.floor(vz)));
    const tx = vx - ix, tz = vz - iz;
    const a = vy(ix, iz), b = vy(ix, iz + 1), cc = vy(ix + 1, iz + 1), d = vy(ix + 1, iz);
    return (tx + tz <= 1) ? a + (d - a) * tx + (b - a) * tz : cc + (b - cc) * (1 - tx) + (d - cc) * (1 - tz);
  };
}

test('路面不被地形掩埋：缓坡山包上的干道，地形网格处处不高于路面（含路缘/角落）', () => {
  const c = hillCity(3, 3.6); // r=5.5 峰高 3.6 → 坡度约 0.9/格，纯削填不隧道的坡段
  buildEastWest(c);
  const meshAt = terrainMeshAt(c, 0, 0);
  let bad = 0, worst = 0;
  for (let x = 8; x <= 38; x++) {
    const i = I(x, 24);
    if (c.isTunnel(i)) continue;
    const deck = c.roadDeck[i];
    for (const oz of [0, 0.3, -0.3]) {
      const bury = meshAt(x, 24 + oz) - (deck + 0.05);
      if (bury > 0.005) { bad++; worst = Math.max(worst, bury); }
    }
  }
  assert.equal(bad, 0, `地形不应高过路面（被掩埋采样点 ${bad} 个，最深 ${worst.toFixed(3)}）`);
});

test('自然地形网格路（丘陵起伏）：地形网格同样不掩埋路面', () => {
  const c = new City(1);
  c.generateTerrain(1);
  c.freeMode = true; c.money = 9e9;
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
    const i = I(x, y); if (!c._mapOwned(i)) continue;
    c.road[i] = 0; c.roadElev[i] = 0; c.signal[i] = 0;
  }
  for (let x = 4; x <= 44; x += 6) for (let y = 4; y <= 44; y++) c.setRoad(x, y, R_LOCAL);
  for (let y = 4; y <= 44; y += 6) for (let x = 4; x <= 44; x++) c.setRoad(x, y, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph(); c.settleRoadGrade();
  const meshAt = terrainMeshAt(c, 0, 0);
  let bad = 0, worst = 0;
  for (const i of c.ownedMapList) {
    if (!c.road[i] || c.roadElev[i] || c.isTunnel(i) || c.terrain[i] === 2) continue;
    const x = i % GRID, y = (i / GRID) | 0;
    const deck = c.roadDeck[i]; if (deck < -900) continue;
    for (const [ox, oz] of [[0, 0], [0.19, 0], [-0.19, 0], [0, 0.19], [0, -0.19]]) {
      const bury = meshAt(x + ox, y + oz) - (deck + 0.05);
      if (bury > 0.005) { bad++; worst = Math.max(worst, bury); }
    }
  }
  assert.equal(bad, 0, `自然丘陵网格路不应被地形掩埋（${bad} 个采样点，最深 ${worst.toFixed(3)}）`);
});

test('纵坡：坡道是平滑顺直的（不是逐格抖动的锯齿尖峰）', () => {
  const c = hillCity(1, 10);
  buildEastWest(c);
  // 坡段（非隧道）一阶差分的方向变化应很小：平滑算法下几乎没有「上坡→下坡」的来回折返
  let flips = 0, maxStep = 0;
  let prevSign = 0;
  for (let x = 9; x <= 37; x++) {
    const a = c.roadDeck[I(x - 1, 24)], b = c.roadDeck[I(x, 24)], d = c.roadDeck[I(x + 1, 24)];
    if (c.isTunnel(I(x - 1, 24)) || c.isTunnel(I(x, 24)) || c.isTunnel(I(x + 1, 24))) continue;
    const s1 = b - a, s2 = d - b;
    maxStep = Math.max(maxStep, Math.abs(s1));
    const sg = Math.abs(s1) > 0.05 ? Math.sign(s1) : prevSign;
    if (prevSign !== 0 && sg !== 0 && sg !== prevSign) flips++;
    if (sg !== 0) prevSign = sg;
  }
  assert.ok(maxStep <= GRADE.maxGrade + 0.02, `纵坡应受上限约束（实际 ${maxStep.toFixed(2)}）`);
  assert.ok(flips <= 1, `坡道应顺直平滑（方向折返 ${flips} 次）`);
});

test('削填：路肩成平台（路格外扩 shoulder 格内地形被整平，不高于相邻路面）', () => {
  const c = hillCity(6, 3.6);
  buildEastWest(c);
  let checked = 0, cutByShoulder = 0;
  for (let x = 10; x <= 36; x++) {
    const i = I(x, 24);
    if (c.isTunnel(i) || c.terrain[i] === 2) continue;
    const deck = c.roadDeck[i];
    for (const d of [-1, 1]) {
      const j = I(x, 24 + d);
      if (!c._mapOwned(j) || c.road[j]) continue;
      const nat = c._gradeNat[j];
      // 路肩平台：地形不高于相邻路面（否则地形网格会把车道盖住）；
      //   原本比路面高的山体被削下来（削方 > 0.2）
      assert.ok(c.hgt[j] <= deck + GRADE.maxGrade + 0.02, `(${x},${24 + d}) 路肩不应高过相邻路面太多（hgt=${c.hgt[j].toFixed(2)} deck=${deck.toFixed(2)}）`);
      if (nat > deck + 0.3) {
        assert.ok(c.hgt[j] < nat - 0.2, `(${x},${24 + d}) 高出路面的路肩应被削方（nat=${nat.toFixed(2)} hgt=${c.hgt[j].toFixed(2)}）`);
        cutByShoulder++;
      }
      checked++;
    }
  }
  assert.ok(checked > 20, '应检查到足够多的路肩格');
  assert.ok(cutByShoulder > 3, '坡段的路肩应有削方');
});

test('隧道段连续：穿山隧道的格在路线上连成一段（不是散落的单格）', () => {
  const c = hillCity(2, 10);
  buildEastWest(c);
  const tunX = [];
  for (let x = 8; x <= 38; x++) if (c.isTunnel(I(x, 24))) tunX.push(x);
  assert.ok(tunX.length >= 2, '应有多个隧道格');
  for (let k = 1; k < tunX.length; k++) {
    assert.equal(tunX[k], tunX[k - 1] + 1, `隧道格应连续（${tunX.join(',')}）`);
  }
  // 隧道格自身设计高程仍连续（不会在隧道里突然掉下去）
  for (let k = 1; k < tunX.length; k++) {
    const a = c.roadDeck[I(tunX[k - 1], 24)], b = c.roadDeck[I(tunX[k], 24)];
    assert.ok(Math.abs(b - a) <= GRADE.maxGrade + 0.02, '隧道内纵坡也受上限约束');
  }
});

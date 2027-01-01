// 道路纵坡 / 削填 / 隧道：坡度上限、削填地形、隧道判定、渲染色、存档与撤销一致性
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { GRID, GRADE, R_ARTERIAL, R_LOCAL, ELEV } from '../src/sim/constants.js';
import { evaluateRoute } from '../src/sim/roadtools.js';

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
  let checked = 0;
  for (let x = 8; x <= 38; x++) {
    const i = I(x, 24);
    if (!c.isTunnel(i)) continue;
    checked++;
    assert.ok(c.hgt[i] > c.roadDeck[i] + GRADE.cutMax - 0.1, '隧道格应保留山体（地形高于路面）');
  }
  assert.ok(checked === tun, '隧道格数应与统计一致');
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

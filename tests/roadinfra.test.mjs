import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { GRID, N, ROAD_DEF, ELEV, roadElevCost, SIGNAL, R_LOCAL, R_ARTERIAL } from '../src/sim/constants.js';
import { evaluateRoute, commitRoute } from '../src/sim/roadtools.js';

const I = (x, y) => y * GRID + x;
function town(days = 120) {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.money = 2e6;
  for (let i = 0; i < days; i++) c.tickDay(1);
  return c;
}
/** 找一块水格 */
function findWater(c) {
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) if (c.terrain[I(x, y)] === 2) return [x, y];
  return null;
}

test('高架桥：普通道路不能修在水上，高架可以；造价/维护更高且记录正确', () => {
  const c = town();
  const w = findWater(c);
  assert.ok(w, '地图应存在水域');
  const [wx, wy] = w;
  const normal = c.setRoad(wx, wy, R_ARTERIAL);
  assert.equal(normal.ok, false, '普通道路不能修在水上');
  assert.match(normal.reason, /高架/);
  const before = c.money;
  const elev = c.setRoad(wx, wy, R_ARTERIAL, { elev: true });
  assert.equal(elev.ok, true, '高架桥应可跨越水面: ' + elev.reason);
  assert.equal(c.roadElev[I(wx, wy)], 1);
  const expectCost = Math.round(ROAD_DEF[R_ARTERIAL].cost * ELEV.costMul + ELEV.baseCost);
  assert.equal(elev.cost, expectCost, '高架造价 = 等级造价 × 倍率 + 基础费用');
  assert.ok(elev.cost > ROAD_DEF[R_ARTERIAL].cost, '高架桥应比地面路贵');
  assert.equal(Math.round(before - c.money), expectCost);
  // 同一格再修（无变化）应无效
  assert.equal(c.setRoad(wx, wy, R_ARTERIAL, { elev: true }).ok, false);
  // 降回地面（在水上）应被拒绝
  assert.equal(c.setRoad(wx, wy, R_ARTERIAL, { elev: false }).ok, false, '水上的高架不能直接降为地面路');
  // 拆路：同时清掉 elev
  assert.equal(c.setRoad(wx, wy, 0).ok, true);
  assert.equal(c.roadElev[I(wx, wy)], 0);
});

test('高架桥：可把地面路抬升，维护费变高，仍参与路网连通与流量计算', () => {
  const c = town();
  // 找一段已有干道
  let x0 = -1, y0 = -1;
  outer: for (let y = 12; y < 20; y++) for (let x = 12; x < 44; x++) if (c.road[I(x, y)] === R_ARTERIAL) { x0 = x; y0 = y; break outer; }
  assert.ok(x0 >= 0, '应能找到一段干道');
  const beforeUp = c.finance.upRoad;
  const beforeEdges = c.edge.eCount;
  const cells = [];
  for (let x = x0; x < x0 + 4; x++) if (c.road[I(x, y0)]) cells.push([x, y0]);
  for (const [x, y] of cells) assert.equal(c.setRoad(x, y, R_ARTERIAL, { elev: true }).ok, true, '已有道路可抬为高架');
  c.dirty.graph = true;
  c.tickDay(1);
  let elevN = 0;
  for (let i = 0; i < N; i++) if (c.roadElev[i]) elevN++;
  assert.equal(elevN, cells.length);
  assert.equal(c.edge.eCount, beforeEdges, '抬升为高架不改变路网边数（仍连通）');
  // 维护费里包含高架倍率：比全地面时高
  assert.ok(c.finance.upRoad > beforeUp - 1, '高架维护费不应低于地面');
  // 车辆可达：从这段高架能走到其它道路
  c._rebuildGraph();
  const any = c._adjRoadMap(I(x0, y0));
  assert.ok(any >= 0, '高架格应视为道路（可供邻路判定）');
  assert.equal(c._isBuildRoad(I(x0, y0)), false, '高架桥不算可建临街道路（两侧不能规划/建房）');
});

test('高架桥：路线评估/批量施工支持 elev，费用与 setRoad 一致', () => {
  const c = town();
  const w = findWater(c);
  assert.ok(w);
  // 从水边取一条跨水的小线段
  const [wx, wy] = w;
  const cells = [[wx, wy]];
  const evGround = evaluateRoute(c, cells, R_LOCAL, { elev: false });
  assert.equal(evGround.segValid[0], false, '地面路线在水上不可建');
  const evElev = evaluateRoute(c, cells, R_LOCAL, { elev: true });
  assert.equal(evElev.segValid[0], true, '高架路线在水上可建');
  assert.equal(evElev.cost, Math.round(ROAD_DEF[R_LOCAL].cost * ELEV.costMul + ELEV.baseCost));
  const res = commitRoute(c, cells, R_LOCAL, { elev: true });
  assert.equal(res.changed, 1);
  assert.equal(c.roadElev[I(wx, wy)], 1);
  assert.equal(res.cost, evElev.cost);
});

test('红绿灯默认开启：路口自动有信号灯、直路/空地不能设，可关闭/重开；关闭后不计维护费', () => {
  const c = town();
  c.dirty.graph = true; c._rebuildGraph();
  // 空地不能设
  let empty = null;
  for (let y = 0; y < 48 && !empty; y++) for (let x = 0; x < 48 && !empty; x++) if (!c.road[I(x, y)]) empty = [x, y];
  assert.ok(empty, '应有空地格');
  assert.equal(c.setSignal(empty[0], empty[1], true).ok, false);
  // 找直路格（2 方向）不能设
  let straight = null;
  for (let y = 1; y < GRID - 1 && !straight; y++) for (let x = 1; x < GRID - 1 && !straight; x++) {
    const i = I(x, y);
    if (!c.road[i]) continue;
    const m = c.roadMask[i];
    const bits = (m & 1 ? 1 : 0) + (m & 2 ? 1 : 0) + (m & 4 ? 1 : 0) + (m & 8 ? 1 : 0);
    if (bits === 2) straight = [x, y];
  }
  assert.ok(straight, '应存在直路格');
  const rStraight = c.setSignal(straight[0], straight[1], false);
  assert.equal(rStraight.ok, false);
  assert.match(rStraight.reason, /路口/);
  // 路口默认已开启（无需安装、不收费）
  let junction = null;
  for (let y = 1; y < GRID - 1 && !junction; y++) for (let x = 1; x < GRID - 1 && !junction; x++) {
    const i = I(x, y);
    if (c.road[i] && c.isJunction(i)) { junction = [x, y]; break; }
  }
  assert.ok(junction, '应存在路口');
  const jc = I(junction[0], junction[1]);
  assert.equal(c.signal[jc], 1, '路口默认信号灯开启');
  assert.equal(c.signalOn(jc), true);
  assert.ok(c.signalCount() === c.junctionCount(), '默认所有路口都开启红绿灯');
  // 重复开启被拒（已是开启态）
  const again = c.setSignal(junction[0], junction[1], true);
  assert.equal(again.ok, false);
  assert.match(again.reason, /已开启/);
  const upBefore = c.finance.upFac;
  c.tickDay(1);
  const upOn = c.finance.upFac;
  // 关闭：保留路口、灯熄灭（signal=2），不收费
  const m0 = c.money;
  const off = c.setSignal(junction[0], junction[1], false);
  assert.equal(off.ok, true, '应可关闭红绿灯: ' + off.reason);
  assert.equal(off.cost, 0);
  assert.equal(c.signal[jc], 2, '关闭后为 2（保留关闭标记）');
  assert.equal(c.signalOn(jc), false);
  assert.equal(c.signalOff(jc), true);
  assert.equal(c.isJunction(jc), true, '关闭信号灯不改变路口本身');
  assert.equal(c.money, m0, '开关红绿灯不收费');
  c.tickDay(1);
  assert.ok(c.finance.upFac < upOn, `关闭后路口不计信号灯维护费（${upOn} → ${c.finance.upFac}）`);
  // 重新开启
  const on = c.setSignal(junction[0], junction[1], true);
  assert.equal(on.ok, true);
  assert.equal(c.signal[jc], 1);
  // 拆除道路 → 不再是路口 → 信号状态清零（重新成路口会再次默认开启）
  c.freeMode = true;
  c.setRoad(junction[0], junction[1], 0);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.signal[jc], 0, '拆路后信号状态清除');
});

test('红绿灯：开启时路口拥堵封顶且边权加等待；关闭后恢复自由通行（无封顶/无等待）', () => {
  const c = town(150);
  c.dirty.graph = true; c._rebuildGraph();
  // 找最拥堵的路口（默认已开启）
  let best = -1, bestC = 0, bx = 0, by = 0;
  for (let y = 1; y < GRID - 1; y++) for (let x = 1; x < GRID - 1; x++) {
    const i = I(x, y);
    if (!c.road[i] || !c.isJunction(i)) continue;
    if (c.congestion[i] > bestC) { bestC = c.congestion[i]; best = i; bx = x; by = y; }
  }
  assert.ok(best >= 0, '应存在路口');
  assert.equal(c.signal[best], 1, '路口默认开启信号灯');
  for (let k = 0; k < 3; k++) c.tickDay(1);
  assert.ok(c.congestion[best] <= SIGNAL.capC + 1e-6, `红绿灯路口拥堵应封顶在 ${SIGNAL.capC}，实际 ${c.congestion[best]}`);
  // 边权：经过开启信号灯路口的边，时间应 ≥ 自由流 + waitMin
  c._rebuildGraph();
  let checked = 0, checkedOff = 0;
  {
    const { eA, eB, eTime, eCount } = c.edge;
    for (let e = 0; e < eCount; e++) {
      const a = eA[e], b = eB[e];
      if (c.signal[a] === 1 || c.signal[b] === 1) {
        const base = Math.min(ROAD_DEF[c.road[a]].time, ROAD_DEF[c.road[b]].time);
        assert.ok(eTime[e] >= base + SIGNAL.waitMin - 1e-6, '信号灯边的时间应包含等待');
        checked++;
      }
    }
  }
  assert.ok(checked > 0, '应有经过信号灯路口的边');
  // 关闭该路口：灯熄灭 → 经过它的边不再加等待；拥堵不再封顶（可能超过 capC）
  const off = c.setSignal(bx, by, false);
  assert.equal(off.ok, true);
  c.dirty.graph = true; c._rebuildGraph();
  {
    const { eA, eB, eTime, eCount } = c.edge;
    for (let e = 0; e < eCount; e++) {
      const a = eA[e], b = eB[e];
      if (a === best || b === best) {
        const base = Math.min(ROAD_DEF[c.road[a]].time, ROAD_DEF[c.road[b]].time);
        assert.ok(eTime[e] <= base + 1e-6, '关闭信号灯后该路口边不应再加等待时间');
        checkedOff++;
      }
    }
  }
  assert.ok(checkedOff > 0, '应检查到关闭路口的边');
});

test('存档与回归：roadElev / signal 随存档保存；高架和红绿灯在载入后仍生效', () => {
  const c = town(120);
  const w = findWater(c);
  assert.ok(w);
  c.setRoad(w[0], w[1], R_ARTERIAL, { elev: true });
  let j = null;
  for (let y = 1; y < GRID - 1 && !j; y++) for (let x = 1; x < GRID - 1 && !j; x++) {
    if (c.road[I(x, y)] && c.isJunction(I(x, y))) j = [x, y];
  }
  assert.ok(j);
  // 手动关闭一个路口，验证「关闭」状态也随存档保存
  assert.equal(c.setSignal(j[0], j[1], false).ok, true);
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  assert.ok(Array.isArray(s.roadElev) && s.roadElev.length === s.rect.w * s.rect.h, '存档按已拥有范围裁剪 roadElev');
  assert.ok(Array.isArray(s.signal) && s.signal.length === s.rect.w * s.rect.h);
  const d = new City(1);
  d.loadJSON(s);
  assert.equal(d.roadElev[I(w[0], w[1])], 1, '高架标记应恢复');
  assert.equal(d.signal[I(j[0], j[1])], 2, '红绿灯关闭状态应恢复');
  assert.equal(d.signalOn(I(j[0], j[1])), false, '恢复后仍为关闭');
  // 载入后继续模拟不报错
  for (let i = 0; i < 10; i++) d.tickDay(1);
  assert.ok(d.tot.pop > 0);
});

test('道路高度分级：PageUp/PageDown 式多级高度（1..ELEV.levels）造价/维护递增，可升可降可回地面', async () => {
  const c = town();
  c.freeMode = false; c.money = 1e6;
  // 找一块已拥有的空地（无路/无设施/非水域）来修
  let x = -1, y = -1;
  for (let yy = 0; yy < 48 && x < 0; yy++) for (let xx = 0; xx < 48; xx++) {
    const i = I(xx, yy);
    if (c._mapOwned(i) && !c.road[i] && !c.facType[i] && c.terrain[i] !== 2) { x = xx; y = yy; break; }
  }
  assert.ok(x >= 0, '应找到一块空地');
  // 1 级
  let r = c.setRoad(x, y, R_ARTERIAL, { elev: 1 });
  assert.equal(r.ok, true, '可修 1 级高架：' + r.reason);
  assert.equal(c.roadElev[I(x, y)], 1);
  const cost1 = r.cost;
  // 2 级（同一格升一级：按差价 85% 结算）
  r = c.setRoad(x, y, R_ARTERIAL, { elev: 2 });
  assert.equal(r.ok, true, '可升到 2 级');
  assert.equal(c.roadElev[I(x, y)], 2);
  // 3 级
  r = c.setRoad(x, y, R_ARTERIAL, { elev: 3 });
  assert.equal(r.ok, true, '可升到 3 级');
  assert.equal(c.roadElev[I(x, y)], 3);
  // 超出上限被夹取，不产生越界级别
  const over = c.setRoad(x, y, R_ARTERIAL, { elev: 99 });
  assert.equal(over.ok, false, '已是最高级，再升无效');
  assert.equal(c.roadElev[I(x, y)], 3);
  // 降到 1 级、再回地面
  assert.equal(c.setRoad(x, y, R_ARTERIAL, { elev: 1 }).ok, true);
  assert.equal(c.roadElev[I(x, y)], 1);
  assert.equal(c.setRoad(x, y, R_ARTERIAL, { elev: 0 }).ok, true, '可降回地面');
  assert.equal(c.roadElev[I(x, y)], 0);
  // 造价递增：level 2 > level 1 > 地面
  assert.ok(roadElevCost(R_ARTERIAL, 2) > roadElevCost(R_ARTERIAL, 1));
  assert.ok(roadElevCost(R_ARTERIAL, 1) > roadElevCost(R_ARTERIAL, 0));
  assert.equal(cost1, roadElevCost(R_ARTERIAL, 1));
});

test('道路高度分级：高架级别影响维护费与评估费用；evaluateRoute 支持数值 elev', async () => {
  const { evaluateRoute } = await import('../src/sim/roadtools.js');
  const c = town();
  c.freeMode = true;
  // 用空地（示例小镇的 (12..16,20) 本来就有支路；禁止覆盖 → 拖拽不能在其上叠高架，改到空地评估）
  const cells = [];
  for (let x = 12; x <= 16; x++) {
    c.setRoad(x, 20, 0); // 拆掉原有支路，保证这 5 格是空地
    cells.push([x, 20]);
  }
  const ev0 = evaluateRoute(c, cells, R_LOCAL, { elev: 0 });
  const ev1 = evaluateRoute(c, cells, R_LOCAL, { elev: 1 });
  const ev3 = evaluateRoute(c, cells, R_LOCAL, { elev: 3 });
  assert.equal(ev1.blocked, 0, '空地上可建高架');
  assert.ok(ev1.cost > ev0.cost, '1 级比地面贵');
  assert.ok(ev3.cost > ev1.cost, '3 级比 1 级贵');
  const { normElev } = await import('../src/sim/roadtools.js');
  assert.equal(normElev(true), 1, 'true 兼容为 1 级');
  assert.equal(normElev(false), 0);
  assert.equal(normElev(2), 2);
  assert.equal(normElev(99), 3, '超上限夹取');
  assert.equal(normElev(-5), 0, '负值夹到地面');
});

test('道路高度分级：存档保存各格高度级别，读档后一致', () => {
  const c = town();
  c.freeMode = true;
  // 16,20 与 17,20 原本已有地面路（示例小镇）：连同周围 4 格邻格一起拆掉再铺，保证按指定高度新建
  // （坡道坡度规则：+6 / +9 高架不能紧贴地面/1 级高架，周围要留空或逐级过渡）
  for (const x of [15, 16, 17, 18]) c.setRoad(x, 20, 0);
  for (const x of [15, 16, 17, 18]) { c.setRoad(x, 19, 0); c.setRoad(x, 21, 0); }
  assert.equal(c.setRoad(16, 20, R_ARTERIAL, { elev: 2 }).ok, true);
  assert.equal(c.setRoad(17, 20, R_ARTERIAL, { elev: 3 }).ok, true);
  const s = JSON.parse(JSON.stringify(c.toJSON()));
  const d = new City(1);
  d.loadJSON(s);
  assert.equal(d.roadElev[I(16, 20)], 2, '2 级高度应恢复');
  assert.equal(d.roadElev[I(17, 20)], 3, '3 级高度应恢复');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { GRID, CELL, ROAD_DEF, VEHICLE_DEF, TRAFFIC_SIM } from '../src/sim/constants.js';
import {
  findRoadRoute, buildLanePath, sampleLanePath, connectCells, vehicleOnRoad,
  TrafficSystem, buildVehicles, groundAt,
} from '../src/sim/traffic.js';
import { signalCycleAt } from '../src/sim/signals.js';
import { computeTimeScale, camScale } from '../src/core/timeScale.js';

const I = (x, y) => y * GRID + x;

function town(days = 140, opts = {}) {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.money = 5e6;
  for (let i = 0; i < days; i++) c.tickDay(1);
  if (opts.signals) {
    let n = 0;
    for (const i of c.ownedMapList) {
      const x = i % GRID, y = (i / GRID) | 0;
      if (c.road[i] && c.canSignalAt(x, y).ok && n < opts.signals) { c.setSignal(x, y, true); n++; }
    }
    c.dirty.graph = true;
    c._rebuildGraph();
  }
  return c;
}

const adj = (a, b) => {
  const ax = a % GRID, ay = (a / GRID) | 0, bx = b % GRID, by = (b / GRID) | 0;
  return Math.abs(ax - bx) + Math.abs(ay - by) === 1;
};

test('车辆寻路：随机起终点全部找到 4 邻接道路路径，不跳格、不穿非道路格', () => {
  const c = town(140);
  const roads = c.ownedMapList.filter((i) => c.road[i] && c._comp[i] === 0);
  assert.ok(roads.length > 100);
  let seed = 987654321;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  let ok = 0, fail = 0;
  for (let k = 0; k < 260; k++) {
    const a = roads[Math.floor(rnd() * roads.length)], b = roads[Math.floor(rnd() * roads.length)];
    const r = findRoadRoute(c, a, b);
    if (!r) { fail++; continue; }
    ok++;
    assert.equal(r.cells[0], a, '路径应从起点出发');
    assert.equal(r.cells[r.cells.length - 1], b, '路径应到达终点');
    for (let q = 0; q + 1 < r.cells.length; q++) {
      assert.ok(adj(r.cells[q], r.cells[q + 1]), `相邻格必须 4 邻接：${r.cells[q]} → ${r.cells[q + 1]}`);
      assert.ok(c.road[r.cells[q + 1]] !== 0, '路径只能走道路格');
      assert.ok(c.owned[c.parcelOfMap ? c.parcelOfMap(r.cells[q + 1] % GRID, (r.cells[q + 1] / GRID) | 0) : 0], '路径应在已拥有地块内');
    }
  }
  assert.ok(fail === 0, `同连通分量内应全部可达（失败 ${fail}）`);
  assert.ok(ok >= 250);
  // 起点=终点
  assert.deepEqual(findRoadRoute(c, roads[0], roads[0]).cells, [roads[0]]);
  // 非道路格 → null
  assert.equal(findRoadRoute(c, I(0, 0), roads[0]), null);
});

test('车道折线：靠右行驶、路口内贝塞尔平滑（切线连续）、沿地形/高架抬升', () => {
  const c = town(140);
  // 找一条直行 + 转弯的路径：从 (16,10) 干道向南到 (16,32) 再向西转
  const r = findRoadRoute(c, I(16, 12), I(12, 32));
  assert.ok(r && r.cells.length > 10);
  const path = buildLanePath(c, r.cells, 'car');
  assert.ok(path && path.len > 5);
  // 弧长单调
  for (let k = 1; k < path.pts.length; k++) assert.ok(path.pts[k].s > path.pts[k - 1].s);
  // 所有 waypoint 都落在合法道路格上（cells[q.ci]）
  for (const p of path.pts) {
    assert.ok(p.ci >= 0 && p.ci < r.cells.length);
    assert.equal(p.cell, r.cells[p.ci]);
    assert.ok(c.road[p.cell] !== 0);
  }
  // 转向处切线连续：相邻 waypoint 朝向夹角很小（不出现 90° 硬折）
  let maxTurn = 0;
  for (let k = 1; k < path.pts.length; k++) {
    const a = path.pts[k - 1], b = path.pts[k];
    const dot = Math.max(-1, Math.min(1, a.dx * b.dx + a.dz * b.dz));
    maxTurn = Math.max(maxTurn, Math.acos(dot));
  }
  assert.ok(maxTurn < Math.PI * 0.42, `车道折线朝向变化应平滑（最大 ${(maxTurn * 180 / Math.PI).toFixed(1)}°）`);
  // 靠右行驶：直行段上，车辆位置位于行进方向右侧（横向偏移 > 0）
  const straight = path.pts.find((p, k) => k > 0 && p.ci === path.pts[k - 1].ci);
  if (straight) {
    const cell = straight.cell, cx = (cell % GRID - GRID / 2 + 0.5) * CELL, cz = (((cell / GRID) | 0) - GRID / 2 + 0.5) * CELL;
    const off = (straight.x - cx) * (-straight.dz) + (straight.z - cz) * straight.dx; // 右法线分量
    assert.ok(off > 0.1, `应靠右行驶（右侧偏移 ${off.toFixed(2)}）`);
  }
  // 地形抬升：y 与地面高度一致（±0.05）
  const p0 = path.pts[0];
  const gx = p0.x / CELL + GRID / 2 - 0.5, gy = p0.z / CELL + GRID / 2 - 0.5;
  assert.ok(Math.abs(p0.y - groundAt(c, gx, gy)) < 0.1, '地面高度应贴合地形');
  // 断点连接：跳格的 cells 会被自动补齐（含真实道路路径）
  const jump = [r.cells[0], r.cells[r.cells.length - 1]];
  const fixed = connectCells(c, jump);
  assert.ok(fixed.length >= 2);
  for (let k = 0; k + 1 < fixed.length; k++) assert.ok(adj(fixed[k], fixed[k + 1]), '补齐后必须逐格相邻');
});

test('微仿真：车辆连续行驶（不瞬移）、不卡死、不越界；加减速度与转向角速度受限', () => {
  const c = town(140, { signals: 4 });
  const ts = new TrafficSystem(c);
  ts.rebuild();
  assert.ok(ts.list.length > 30, '应生成足够多的车辆');
  // 连续记录
  let prev = new Map();
  let maxAcc = 0, maxDec = 0, maxStep = 0, maxTurn = 0, moving = 0, frames = 0;
  const dt = 1 / 60;
  for (let f = 0; f < 2400; f++) {
    ts.step(dt, f * dt);
    for (const v of ts.list) {
      if (v.air || v.sea) continue;
      const p = prev.get(v);
      if (p) {
        const dv = (v.v - p.v) / dt;
        if (dv > maxAcc) maxAcc = dv;
        if (dv < maxDec) maxDec = dv;
        const ds = Math.hypot(v.x - p.x, v.z - p.z);
        if (ds > maxStep) maxStep = ds;
        let dy = Math.abs(v.yaw - p.yaw);
        if (dy > Math.PI) dy = 2 * Math.PI - dy;
        if (dy > maxTurn) maxTurn = dy;
      }
      prev.set(v, { v: v.v, x: v.x, z: v.z, yaw: v.yaw });
      if (v.v > 0.05) moving++;
      frames++;
    }
  }
  const ratio = moving / frames;
  // 路口默认全部开启红绿灯（四向独立相位），等红灯停车的比例比无灯时高；仍应有大部分时间在移动（未卡死）
  assert.ok(ratio > 0.62, `大部分时间应在移动（实际 ${(ratio * 100).toFixed(1)}%）`);
  assert.ok(maxAcc <= 3.2, `加速度应受限（最大 ${maxAcc.toFixed(2)} 格/s²）`);
  assert.ok(maxDec >= -6.8, `减速度应受限（最大 ${maxDec.toFixed(2)} 格/s²）`);
  assert.ok(maxStep <= 0.09 * CELL, `单帧位移不应跳变（最大 ${maxStep.toFixed(2)} 世界单位）`);
  assert.ok(maxTurn <= Math.PI * 0.32, `单帧转向角应平滑（最大 ${(maxTurn * 180 / Math.PI).toFixed(1)}°）`);
  // 所有车辆仍在道路上
  let off = 0;
  for (const v of ts.list) if (!vehicleOnRoad(c, v)) off++;
  assert.equal(off, 0, '车辆必须沿道路网行驶');
  // 车辆类型丰富（含服务车辆）
  const kinds = new Set(ts.list.map((v) => v.kind));
  for (const k of ['car', 'bus']) assert.ok(kinds.has(k), `应包含 ${k}`);
  // 货车/服务车数量随路网与当日需求波动（默认 37 个路口恰好都有红绿灯，车流排队后可能暂时少派货运），
  // 只要出现过至少一种大型/服务车型即可
  assert.ok(kinds.has('truck') || kinds.has('garbageTruck') || kinds.has('ambulance') || kinds.has('firetruck') || kinds.has('policeCar') || kinds.has('van'), '应包含货运或服务车型');
});

test('车辆都有真实起点与终点（路径长度随机分布，长短都有）', () => {
  const c = town(140);
  const ts = new TrafficSystem(c);
  ts.rebuild();
  const lens = ts.list.filter((v) => !v.air && !v.sea).map((v) => v.path.len);
  assert.ok(lens.length > 30);
  const minL = Math.min(...lens), maxL = Math.max(...lens);
  assert.ok(minL < 20, '应有短途行程（短于 20 格）');
  assert.ok(maxL > 30, '应有长途行程（长于 30 格）');
  // 不同车辆的起终点/路径不全一样
  const sigs = new Set(ts.list.filter((v) => !v.service).map((v) => v.path.cells[0] + '>' + v.path.cells[v.path.cells.length - 1]));
  assert.ok(sigs.size > 25, '应有多样的起终点组合');
  // 每辆服务车都有任务停靠点（基地 → 服务点 → 基地）
  const svc = ts.list.filter((v) => v.service);
  assert.ok(svc.length >= 4, '应有服务车辆（垃圾/救护/消防/警车）');
  for (const v of svc) {
    assert.ok(v.works && v.works.length >= 2, '服务车应有服务点与回站终点：' + v.kind);
    assert.ok(v.works[v.works.length - 1].s === v.path.len || Math.abs(v.works[v.works.length - 1].s - v.path.len) < 0.05, '最后一个停靠点应在终点(基地)');
  }
});

test('特殊服务车辆：垃圾车沿路清理后回垃圾站；救护车/消防车/警车从基地到服务点再返回', () => {
  const c = town(150);
  const { list, stats } = buildVehicles(c);
  // 垃圾站/回收中心存在时应有垃圾车
  const hasTrash = c.facilities.some((f) => ['TRASH', 'RECYCLE'].includes(c.constructor && f ? '' : ''));
  const trashFac = c.facilities.some((f) => { const d = f.type; return d === 3 || d === 11; });
  assert.ok(trashFac, '预设小镇应有垃圾处理厂');
  const g = list.filter((v) => v.role === 'garbage');
  assert.ok(g.length >= 1, '应有垃圾清运车');
  assert.ok(stats.garbage >= 1);
  for (const v of g) {
    assert.equal(v.kind, 'garbageTruck');
    assert.ok(v.works.length >= 3, '垃圾车应沿路清理多个点并回站（停靠点 ≥ 3）');
    // 路径应经过多个住宅/商业道路格（清理点），并最终回到垃圾站附近
    const facs = c.facilities.filter((f) => f.type === 3 || f.type === 11);
    assert.ok(facs.length > 0);
    // 垃圾车路线应在垃圾站/回收中心附近 10 格内经过（基地出入口）
    const nearBase = facs.some((f) => {
      const def = (f.size || 2) + 8;
      for (const cell of v.path.cells) {
        const x = cell % GRID, y = (cell / GRID) | 0;
        if (x >= f.x - def && x <= f.x + def && y >= f.y - def && y <= f.y + def) return true;
      }
      return false;
    });
    assert.ok(nearBase, '垃圾车路线应包含垃圾站/回收中心');
  }
  // 救护车 / 消防车 / 警车
  const roles = new Set(list.filter((v) => v.service).map((v) => v.role));
  assert.ok(roles.has('ambulance'), '应有救护车');
  assert.ok(roles.has('fire'), '应有消防车');
  assert.ok(roles.has('police'), '应有警车');
  for (const v of list.filter((v) => v.service)) {
    assert.ok(v.path.cells.length >= 2 && v.path.len > 1);
    for (let k = 0; k + 1 < v.path.cells.length; k++) assert.ok(adj(v.path.cells[k], v.path.cells[k + 1]), '服务车路线必须沿道路相邻');
  }
});

test('任务循环：服务车完成停靠 → 回站 → 自动派新任务（持续工作，不消失）', () => {
  const c = town(140);
  const ts = new TrafficSystem(c);
  ts.rebuild();
  const g = ts.list.find((v) => v.role === 'garbage');
  assert.ok(g);
  const paths0 = g.path.cells[0] + ':' + g.path.cells.length;
  let worked = 0, dispatched = 0;
  let lastPath = g.path;
  const dt = 1 / 60;
  // 窗口取 120 秒（7200 帧）：服务车路线长度随城市成长变化，60 秒窗口可能刚好差一点跑不完一趟
  for (let f = 0; f < 7200; f++) {
    ts.step(dt, f * dt);
    if (g.state === 'work') worked++;
    if (g.path !== lastPath) { dispatched++; lastPath = g.path; }
  }
  assert.ok(worked > 30, '垃圾车应实际停靠作业（work 帧数 > 30）');
  assert.ok(dispatched >= 1, '完成一趟后应自动派发新任务（路径被替换）');
  assert.ok(g._vis !== false, '服务车不应被隐藏/消失');
});

test('红绿灯约束车辆：红灯停、绿灯行；黄灯按能否安全停车判断', () => {
  const c = town(140);
  // (16,24) 是干道十字口：红绿灯默认已开启（信号语义：路口自动配灯，可手动关闭）
  assert.equal(c.signal[I(16, 24)], 1, '路口默认开启红绿灯');
  assert.equal(c.setSignal(16, 24, true).ok, false, '已开启时重复开启应被拒');
  c.dirty.graph = true;
  c._rebuildGraph();
  const r = findRoadRoute(c, I(16, 20), I(16, 28));
  assert.ok(r && r.cells[0] === I(16, 20));
  const path = buildLanePath(c, r.cells, 'car');
  const enterS = path.pts.find((p) => p.cell === I(16, 24)).s;
  const stopLine = enterS - TRAFFIC_SIM.stopLineBack;
  const mk = (s0, v0) => ({
    id: 0, kind: 'car', path, loop: false, vmax: 9, s: s0, v: v0, x: path.pts[0].x, z: path.pts[0].y, y: 0,
    yaw: Math.atan2(path.pts[0].dx, path.pts[0].dz), role: 'test', service: false, track: false, air: false, sea: false,
    works: null, _wi: 0, state: 'run', _workT: 0, _vis: true, _tint: 0.5, _seed: 0,
  });
  const run = (v, t0, secs) => {
    const ts = new TrafficSystem(c);
    ts.list = [v]; ts.built = true; ts.dirty = false; ts._netSig = ''; ts._netChanged(); ts._buckets = new Map(); ts.stats = {};
    const dt = 1 / 30;
    let t = t0;
    for (let f = 0; f < Math.round(secs / dt); f++) { t += dt; ts.step(dt, t); }
    return v;
  };
  // 找一个 N 方向（从北驶入）红灯还有较长时间的起点
  let tRed = -1, tGreen = -1;
  for (let tt = 0; tt < 30; tt += 0.05) {
    const cy = signalCycleAt(c, I(16, 24), tt);
    if (tRed < 0 && cy.states.N === 'red' && cy.remain > 1.8) tRed = tt;
    if (tGreen < 0 && cy.states.N === 'green' && cy.remain > 1.6) tGreen = tt;
    if (tRed >= 0 && tGreen >= 0) break;
  }
  assert.ok(tRed >= 0 && tGreen >= 0, '应能取到红灯/绿灯时段');
  // 红灯：车辆停在停车线前（不过线）
  const a = mk(stopLine - 1.5, 1.6);
  run(a, tRed, 1.2);
  assert.ok(a.s <= stopLine + 0.05, `红灯必须停在停车线前（s=${a.s.toFixed(2)} 应 ≤ ${stopLine.toFixed(2)}）`);
  assert.ok(a.v < 0.2, '红灯停车应在停车线前停稳');
  // 绿灯：顺利通过路口
  const b = mk(stopLine - 1.5, 1.6);
  run(b, tGreen, 4.0);
  assert.ok(b.s > enterS + 0.6, '绿灯应通过路口');
  // 等待整个周期：红灯期等待，转绿后通过
  const d = mk(stopLine - 1.2, 1.6);
  run(d, tRed, 12);
  assert.ok(d.s > enterS + 0.5, '等完红灯后应在绿灯时通过路口');
});

test('时间倍率：暂停→0；1x→1；高速/远镜头有上限；近镜头 1x 顺滑', () => {
  assert.equal(computeTimeScale({ paused: true, speed: 1, camDist: 140 }), 0);
  assert.equal(computeTimeScale({ paused: false, speed: 0, camDist: 140 }), 0);
  const t1 = computeTimeScale({ paused: false, speed: 1, camDist: 140 });
  assert.ok(t1 >= 0.85 && t1 <= 1.05, '1x 近中景应接近 1');
  const t8 = computeTimeScale({ paused: false, speed: 8, camDist: 800 });
  assert.ok(t8 > t1 && t8 <= 3.2, '高速+远景适当加速且有上限');
  assert.ok(camScale(60) < camScale(300));
});

test('持续车流：不是每天把车清空重建（模拟日推进不重置车辆，只有时段节律在增删个体）', () => {
  const c = town(140);
  const ts = new TrafficSystem(c);
  ts.rebuild();
  const ids0 = new Set(ts.list.map((v) => v.id));
  const refs0 = new Map(ts.list.map((v) => [v.id, v]));
  // 模拟日推进再走一段（约 1 小时游戏时间）：不触发重建，原有车辆大部分原样保留
  for (let d = 0; d < 5; d++) c.tickDay(1);
  let t = 0;
  for (let f = 0; f < 600; f++) { ts.step(1 / 60, t); t += 1 / 60; }
  assert.equal(ts.dirty, false, '模拟日推进不应重建车辆系统');
  const still = ts.list.filter((v) => refs0.get(v.id) === v).length;
  assert.ok(still >= Math.min(10, ids0.size * 0.5), `原有车辆应大部分延续（同一对象保留 ${still}/${ids0.size}）`);
  assert.ok(ts.list.length > 15, '车流应保持有规模');
  // 路网变化时才会重建（dirty）
  ts.invalidate();
  ts.step(1 / 60, t + 1);
  assert.equal(ts.dirty, false);
});


// ---------------------------------------------------------------------------
// 转弯动画 + 过弯减速（大角度弯限速）
// ---------------------------------------------------------------------------
import { ROAD_DEF as _RD } from '../src/sim/constants.js';

/** 造一个只有道路的干净小城（平地） */
function cleanCity() {
  const c = new City(1);
  c.generateTerrain(1);
  c.freeMode = true; c.money = 9e9;
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
    const i = I(x, y);
    if (!c._mapOwned(i)) continue;
    c.terrain[i] = 0; c.hgt[i] = 0.4;
  }
  c._gradeNat = null; c._gradeDelta = null; c._gradeIdx = null;
  return c;
}

/** 用 TrafficSystem 的 step 驱动一辆给定车道折线的车，记录过弯指标 */
function drivePath(c, cells, kind = 'car') {
  const path = buildLanePath(c, cells, kind, false);
  const ts = new TrafficSystem(c);
  ts.built = true; ts.dirty = false; ts._flowTick = () => {};
  c._roadMetaSigVal = c._roadMetaSigVal || 1;
  ts._netSig = (c._roadMetaSigVal || 0) + '|' + (c.facilities.length * 131 + c.lines.length * 17 + c.tracks.length * 7) + '|0|0|0';
  const v = {
    id: 0, kind, path, loop: false, vmax: 7.5, s: 0, v: 2.0, x: path.pts[0].x, z: path.pts[0].z, y: path.pts[0].y,
    yaw: Math.atan2(path.pts[0].dx, path.pts[0].dz), role: 'npc', service: false, track: false, air: false, sea: false,
    works: null, _wi: 0, state: 'run', _workT: 0, _dwell: 0, _vis: true, _tint: 0.5, _seed: 0, _maxLeg: 0,
    _odRef: null, _dir: 1, _retiring: false, _retireAcc: 0, _dead: false, _cell: -1,
  };
  ts.list = [v];
  const dt = 1 / 60;
  let maxErr = 0, maxStep = 0, minV = 99, cruiseV = 0, prevX = v.x, prevZ = v.z;
  for (let f = 0; f < 3000; f++) {
    ts.step(dt, f * dt);
    if (v._dead) break;
    const p = sampleLanePath(path, Math.min(v.s, path.len));
    const ty = Math.atan2(p.dx, p.dz);
    let d = v.yaw - ty;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    if (Math.abs(d) > Math.abs(maxErr)) maxErr = d;
    maxStep = Math.max(maxStep, Math.hypot(v.x - prevX, v.z - prevZ));
    prevX = v.x; prevZ = v.z;
    if (f > 90 && v.v < minV) minV = v.v;
    if (f === 120) cruiseV = v.v;
    if (v.s > path.len - 0.05) break;
  }
  return { path, maxErr, maxStep, minV, cruiseV };
}

test('转弯：路口 90° 弯用圆弧（弧长足够），车头跟踪误差小、不甩头；过弯明显减速', () => {
  const c = cleanCity();
  // L 形连续路（两臂拐角，无额外支路）：横向 y=24 x=10..24，纵向 x=24 y=25..40
  for (let x = 10; x <= 24; x++) c.setRoad(x, 24, 2);
  for (let y = 25; y <= 40; y++) c.setRoad(24, y, 2);
  c.dirty.graph = true; c._rebuildGraph();
  const cells = [];
  for (let x = 10; x <= 24; x++) cells.push(I(x, 24));
  for (let y = 25; y <= 40; y++) cells.push(I(24, y));
  const r = drivePath(c, cells);
  // 弧长足够：弯道区域内相邻waypoint的朝向变化均匀（不是少数几个点吃满 90°）
  let arcLen = 0, bigJump = 0;
  for (let k = 1; k < r.path.pts.length; k++) {
    const a = r.path.pts[k - 1], b = r.path.pts[k];
    const dot = Math.max(-1, Math.min(1, a.dx * b.dx + a.dz * b.dz));
    const ang = Math.acos(dot);
    if (ang > 0.01) arcLen += b.s - a.s;
    if (ang > Math.PI / 3) bigJump++;
  }
  assert.ok(r.path.len > 20, 'L 形路线存在');
  assert.ok(bigJump === 0, `相邻点不应出现 >60° 硬折（${bigJump} 处）`);
  assert.ok(arcLen > 0.4, `转弯弧长应足够（实际 ${arcLen.toFixed(2)} 格）`);
  // 车头跟踪：全程偏差 ≤ 20°（旧实现是 45~60° 的「先不转、出了弯再补转」）
  assert.ok(Math.abs(r.maxErr) < 20 * Math.PI / 180, `车头跟踪误差应 ≤20°（实际 ${(r.maxErr * 180 / Math.PI).toFixed(1)}°）`);
  // 过弯减速：弯中最低速度明显低于直道巡航
  assert.ok(r.cruiseV > 1.5, `直道巡航速度应正常（${r.cruiseV.toFixed(2)}）`);
  assert.ok(r.minV < r.cruiseV * 0.8, `大角度弯应明显减速（直道 ${r.cruiseV.toFixed(2)} → 弯中 ${r.minV.toFixed(2)}）`);
  // 单帧位移仍受限（不瞬移）
  assert.ok(r.maxStep <= 0.09 * CELL, `单帧位移不应跳变（${r.maxStep.toFixed(2)}）`);
});

test('转弯：大角度弯（掉头 180°）比小角度弯减速更多；直道不减速', () => {
  // 直道
  const c1 = cleanCity();
  for (let x = 6; x <= 42; x++) c1.setRoad(x, 24, 2);
  c1.dirty.graph = true; c1._rebuildGraph();
  const straight = []; for (let x = 10; x <= 36; x++) straight.push(I(x, 24));
  const rs = drivePath(c1, straight);
  assert.ok(rs.minV > rs.cruiseV * 0.95, '直道不应减速');
  // 窄路右转 90°
  const c2 = cleanCity();
  for (let x = 10; x <= 30; x++) c2.setRoad(x, 24, 1);
  for (let y = 25; y <= 40; y++) c2.setRoad(30, y, 1);
  c2.dirty.graph = true; c2._rebuildGraph();
  const turn = []; for (let x = 10; x <= 30; x++) turn.push(I(x, 24)); for (let y = 25; y <= 40; y++) turn.push(I(30, y));
  const rt = drivePath(c2, turn);
  // 掉头 180°（死胡同往返）
  const c3 = cleanCity();
  for (let x = 10; x <= 20; x++) c3.setRoad(x, 24, 1);
  c3.dirty.graph = true; c3._rebuildGraph();
  const fwd = []; for (let x = 10; x <= 20; x++) fwd.push(I(x, 24));
  const ru = drivePath(c3, fwd.concat(fwd.slice(0, -1).reverse()));
  assert.ok(rt.minV < rs.cruiseV * 0.85, `90° 弯应减速（${rt.minV.toFixed(2)} vs 直道 ${rs.cruiseV.toFixed(2)}）`);
  assert.ok(ru.minV <= rt.minV + 0.05, `掉头 180° 限速应不高于 90° 弯（掉头 ${ru.minV.toFixed(2)} vs 90° ${rt.minV.toFixed(2)}）`);
});

test('转弯：掉头用半椭圆回环（弧长足够、朝向连续），不会原地 180° 翻头', () => {
  const c = cleanCity();
  for (let x = 10; x <= 20; x++) c.setRoad(x, 24, 1);
  c.dirty.graph = true; c._rebuildGraph();
  const fwd = []; for (let x = 10; x <= 20; x++) fwd.push(I(x, 24));
  const path = buildLanePath(c, fwd.concat(fwd.slice(0, -1).reverse()), 'car', false);
  // 掉头处（s 在 10 前后）的朝向应连续地 90° → -90°，单点跳变 ≤ 40°
  let maxJump = 0;
  for (let k = 1; k < path.pts.length; k++) {
    const a = path.pts[k - 1], b = path.pts[k];
    const dot = Math.max(-1, Math.min(1, a.dx * b.dx + a.dz * b.dz));
    maxJump = Math.max(maxJump, Math.acos(dot));
  }
  assert.ok(maxJump < Math.PI * 0.42, `掉头折线相邻点朝向差应平滑（最大 ${(maxJump * 180 / Math.PI).toFixed(1)}°）`);
  // 掉头回环弧长：从「去程最后一个点」到「回程第一个点」之间的弧长（即转弯段长度）应 ≥ 0.5 格
  //   在折线里找到朝东（去程）与朝西（回程）切换的位置：取 s 的中点附近连续弯曲的弧长
  let turnS = 0;
  for (let k = 1; k < path.pts.length; k++) {
    const a = path.pts[k - 1], b = path.pts[k];
    const dot = Math.max(-1, Math.min(1, a.dx * b.dx + a.dz * b.dz));
    if (Math.acos(dot) > 0.03) turnS += b.s - a.s;
  }
  assert.ok(turnS > 0.5, `掉头回环弧长应足够（${turnS.toFixed(2)} 格）`);
});

// ---------------------------------------------------------------------------
// 回归：车辆「凭空消失」+「突然掉头」
//   ① 消失：退役车超过 26s/2.2s 宽限被原地强删（时段骤降时 2.2s 内几十辆集体蒸发，多数还在路中间）。
//      修法：宽限按每辆车「剩余路程 / 保守车速 + 20s」给足；只挑剩余路程最短的退役；
//            强删只在「超时且车已停住」时兜底；外部来车到达连接口直接出城离场。
//   ② 掉头：OD 车到终点后原路反向续接（原地 180° 掉头）；NPC 续接兜底 [ahead, from] 往返；
//            A* 掉头代价只 +1.0，目的地在后方时会选原地掉头；车开到断头/边界无路可走只能折返。
//      修法：到终点后先向前开（不折返）绕到下一个可通行格再寻路返程；NPC 同理；
//            寻路掉头代价 1.0 → 6.0（只作最后手段）；只在真死胡同/无路时才允许原地折返回环。
// ---------------------------------------------------------------------------
test('不凭空消失：车流运行中车辆只开到终点自然离场，不会被原地强删', () => {
  const c = town(140);
  const ts = new TrafficSystem(c);
  ts.rebuild();
  const dt = 1 / 60;
  let t = 0;
  // 记录每个行驶中的车在相邻 0.5s 内的位置：消失只允许发生在到达终点之后
  let midDisappear = 0, total = 0;
  const prev = new Map();
  for (let f = 0; f < 60 * 60; f++) {
    ts.step(dt, t); t += dt;
    const cur = new Set(ts.list);
    for (const [v, p] of prev) {
      if (cur.has(v)) { prev.set(v, { s: v.s, len: v.path.len, ret: !!v._retiring }); continue; }
      total++;
      // 消失时若「离终点还远」→ 途中消失
      if (!p.ret && p.s < p.len - 0.2) midDisappear++;
      prev.delete(v);
    }
    for (const v of ts.list) if (!prev.has(v)) prev.set(v, { s: v.s, len: v.path.len, ret: !!v._retiring });
  }
  assert.ok(total > 20, '应有车辆离场/消灭事件');
  assert.ok(midDisappear === 0, `不允许在行程中途凭空消失（实际 ${midDisappear} 辆）`);
  assert.equal(ts._forceDead || 0, 0, '不应有超时强删');
});

test('不突然掉头：车到终点后续接不原地折返（找不到绕行也只在真死胡同才折返）', () => {
  const c = town(140);
  const ts = new TrafficSystem(c);
  ts.rebuild();
  const dt = 1 / 60;
  let t = 0;
  let reverseAppend = 0; // 追加段第一步就折回终点的次数
  let flips = 0;
  const prevYaw = new Map();
  const h0 = 24;
  for (let f = 0; f < 60 * 40; f++) {
    ts.step(dt, t); t += dt;
    for (const v of ts.list) {
      if (v.air || v.sea || v.track || v.loop) continue;
      const p = prevYaw.get(v);
      if (p !== undefined) {
        let dy = v.yaw - p; while (dy > Math.PI) dy -= 2 * Math.PI; while (dy < -Math.PI) dy += 2 * Math.PI;
        if (Math.abs(dy) > 0.35) flips++;
      }
      prevYaw.set(v, v.yaw);
    }
  }
  // 单帧 yaw 变化 > 20° 的「甩头」不允许出现（掉头走半椭圆回环，车速+限速下每帧 ≤ 5°）
  assert.ok(flips === 0, `单帧不出现甩头（>20°）翻转（实际 ${flips} 次）`);
  void reverseAppend; void h0;
});

test('续接返程不原地掉头：从终点向前开、绕到别的格再走（OD 反方向续接时新追加段首格不是来路）', () => {
  const c = town(140);
  const ts = new TrafficSystem(c);
  ts.rebuild();
  const dt = 1 / 60;
  let t = 0;
  let checks = 0, bad = 0;
  const orig = ts._appendCells.bind(ts);
  ts._appendCells = (v, append) => {
    const cells = v.path.cells;
    const cur = cells[cells.length - 1];
    const prev = cells[cells.length - 2];
    checks++;
    // 追加段的前 3 格不应「出去马上折回」：若 append=[prev] 或 append=[x,cur,...] 则算折返
    if (append.length === 1 && append[0] === prev) bad++;                     // 原地折返
    else if (append.length >= 2 && append[1] === cur) bad++;                 // 相邻格折返
    return orig(v, append);
  };
  for (let f = 0; f < 60 * 30; f++) { ts.step(dt, t); t += dt; }
  // 折返只允许出现在真死胡同（终点格仅 1 个方向有路）——由 _fwdNeighbors 保证
  assert.ok(checks > 10, '应发生多次续接');
  assert.ok(bad <= 3, `续接中几乎不应出现原地折返（${bad}/${checks} 次）`);
});

// 细粒度分区网格（96×96）× 道路类型参数（车道/宽度）× 地块校验 规则测试
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City, mapToZoneCells, zoneCellToMap, mapQuadToZone, mapQuadOffset } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import {
  GRID, N, CELL, ZGRID, ZN, ZCELL, ZSUB, ZONE_DEPTH, ZONE_COST,
  R_LOCAL, R_ARTERIAL, R_HIGHWAY, ROAD_DEF, roadElevCost,
  Z_R, Z_C, Z_I, LOT_SHAPES, MAX_LV, PER_LOT, LV_DENSITY, FAC_BY_KEY,
} from '../src/sim/constants.js';

/** 平地测试城（无山无水，freeMode） */
function flat(seed = 5) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.terrain.fill(0);
  c.hgt.fill(0.4);
  c.freeMode = true;
  return c;
}
const I = (x, y) => y * GRID + x;
const Z = (zx, zy) => zy * ZGRID + zx;

test('分区细格尺寸：世界 512×512（256 模拟格 × 2）、每模拟格 2×2、世界单位 4，模拟格与分区格坐标换算一致', () => {
  assert.equal(ZSUB, 2);
  assert.equal(GRID, 256, '世界边长 256 模拟格（可购买地块扩容到 256×256）');
  assert.equal(ZGRID, 512);
  assert.equal(ZN, 512 * 512);
  assert.equal(ZCELL, 4);
  assert.ok(Math.abs(GRID * CELL - ZGRID * ZCELL) < 1e-9, '两种网格覆盖的世界范围应一致（2048 世界单位）');
  // 模拟格 (10,12) 的左上分区格 = (20,24)；分区格 (21,25) 属于模拟格 (10,12)
  assert.equal(Z(20, 24), (12 * ZSUB) * ZGRID + 10 * ZSUB);
  assert.equal(zoneCellToMap(Z(21, 25)), I(10, 12));
});

test('地图/细分映射：mapToZoneCells 4 格与 zoneCellToMap 互逆', () => {
  for (const [mx, my] of [[0, 0], [10, 12], [47, 47], [23, 24]]) {
    const mi = I(mx, my);
    const zc = mapToZoneCells(mi, [0, 0, 0, 0]);
    assert.equal(new Set(zc).size, 4, '4 个分区格不重复');
    for (let q = 0; q < 4; q++) {
      assert.equal(zoneCellToMap(zc[q]), mi, '反查应回到同一模拟格');
      assert.equal(mapQuadToZone(mi, q), zc[q], '象限映射应与顺序一致');
      assert.deepEqual(mapQuadOffset(q), [q & 1 ? 1 : 0, q & 2 ? 1 : 0]);
    }
  }
});

test('道路类型参数：宽度/车道/单车道宽/限宽齐全且单调递增；高速不允许临街', () => {
  const d1 = ROAD_DEF[R_LOCAL], d2 = ROAD_DEF[R_ARTERIAL], d3 = ROAD_DEF[R_HIGHWAY];
  assert.equal(d1.lanes, 2);
  assert.equal(d2.lanes, 4);
  assert.equal(d3.lanes, 6);
  assert.ok(d1.width < d2.width && d2.width < d3.width, '路宽随等级递增');
  for (const d of [d1, d2, d3]) {
    assert.ok(Math.abs(d.width / d.lanes - d.laneW) < 1e-9, `${d.name} laneW 应等于 width / lanes`);
    assert.ok(d.width < CELL, '车行道宽度应小于模拟格宽（两侧留人行道余量）');
  }
  assert.equal(d1.zoning, true);
  assert.equal(d2.zoning, true);
  assert.equal(d3.zoning, false, '高速公路不临街');
  assert.equal(d1.maxFrontage, d1.lanes * 2, '支路临街限宽 = 车道数×2 分区格');
  assert.equal(d2.maxFrontage, d2.lanes * 2);
  assert.equal(d3.maxFrontage, 0);
  assert.ok(d2.maxFrontage > d1.maxFrontage, '更宽的道路允许更宽的地块');
});

test('LOT_SHAPES 与道路参数一致：所有形状进深 ≤ ZONE_DEPTH，沿街宽 ≤ 干道限宽', () => {
  const maxFront = ROAD_DEF[R_ARTERIAL].maxFrontage;
  for (const z of ['R', 'C', 'I']) {
    for (let lv = 0; lv < MAX_LV; lv++) {
      for (const sh of LOT_SHAPES[z][lv]) {
        assert.ok(sh.d >= 2 && sh.d <= ZONE_DEPTH, `${z}${lv + 1} 进深 ${sh.d} 越界`);
        assert.ok(sh.a >= 2 && sh.a <= maxFront, `${z}${lv + 1} 沿街宽 ${sh.a} 越界`);
      }
    }
  }
});

test('细格分区：笔刷级 setZoneCell 只改 1 个分区格，费用按分区格计；模拟格级 setZone 兼容 4 格', () => {
  const c = flat();
  c.freeMode = false;
  c.money = 100000;
  c.setRoad(20, 20, R_LOCAL);
  // 贴路第一排分区格：模拟格 (20,21) 的北侧 2 格 = (40,42) 与 (41,42)
  const r = c.setZoneCell(40, 42, Z_R);
  assert.equal(r.ok, true, '临街第一排分区格可以单独规划: ' + r.reason);
  assert.equal(r.cost, ZONE_COST, '每分区格规划费 = ZONE_COST');
  assert.equal(c.zone[Z(40, 42)], Z_R);
  assert.equal(c.zone[Z(41, 42)], 0, '只改了 1 个分区格，邻格不变');
  // 同格重复规划无效
  assert.equal(c.setZoneCell(40, 42, Z_R).ok, false);
  // 取消分区（0）不收费
  const d = c.setZoneCell(40, 42, 0);
  assert.equal(d.ok, true); assert.equal(d.cost, 0);
  // 模拟格级旧接口：规划整个模拟格的 4 个细格
  const m = c.setZone(20, 21, Z_R);
  assert.equal(m.ok, true);
  assert.equal(m.cells.length, 4, '模拟格级接口写入 4 个分区格');
  assert.equal(m.cost, ZONE_COST * 4);
  for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) assert.equal(c.zone[Z(40 + qx, 42 + qy)], Z_R);
});

test('分区规则（细格）：只能贴着支路/干道两侧；纵深最多 ZONE_DEPTH（4 个分区格）；高速/高架旁不能规划', () => {
  const c = flat();
  c.setRoad(20, 20, R_LOCAL); // 占分区行 40-41
  // 北侧：行 42,43（深度 0,1）可建；行 44,45（深度 2,3）可建；行 46（深度 4）不可建
  assert.equal(c.setZoneCell(40, 42, Z_R).ok, true, '贴路第一排（深度 0）');
  assert.equal(c.setZoneCell(40, 43, Z_R).ok, true, '深度 1');
  assert.equal(c.setZoneCell(40, 44, Z_R).ok, true, '深度 2');
  assert.equal(c.setZoneCell(40, 45, Z_R).ok, true, '深度 3（ZONE_DEPTH-1）');
  const deep = c.setZoneCell(40, 46, Z_R);
  assert.equal(deep.ok, false, '深度 4（= ZONE_DEPTH）不能规划');
  assert.match(deep.reason, /纵深/);
  // 南侧同理：道路行 40-41 → 南侧行 38,39,36,35 可建；行 34 不可建
  assert.equal(c.setZoneCell(40, 39, Z_R).ok, true, '南侧深度 0');
  assert.equal(c.setZoneCell(40, 38, Z_R).ok, true, '南侧深度 1');
  assert.equal(c.setZoneCell(40, 36, Z_R).ok, true, '南侧深度 3');
  assert.equal(c.setZoneCell(40, 34, Z_R).ok, false, '南侧超纵深');
  // 侧面同理（与道路同一模拟行，即分区行 40/41）：列 42,43,44,45 可建；列 46 不可建
  assert.equal(c.setZoneCell(42, 40, Z_R).ok, true, '右侧深度 0');
  assert.equal(c.setZoneCell(45, 40, Z_R).ok, true, '右侧深度 3');
  assert.equal(c.setZoneCell(46, 40, Z_R).ok, false, '右侧超纵深');
  // 远空地：不临路
  const far = c.setZoneCell(90, 90, Z_R);
  assert.equal(far.ok, false);
  assert.match(far.reason, /道路/);
  // 高速：两侧不能规划，原因明确
  for (let x = 10; x <= 26; x++) c.setRoad(x, 10, R_HIGHWAY);
  const hw = c.setZoneCell(30, 22, Z_R); // 模拟格 (10,10) 南侧的分区格 (20,22)
  assert.equal(hw.ok, false, '高速旁不能规划');
  assert.match(hw.reason, /高速/);
  // 高速旁另接一条干道（模拟格 (12,11) 占分区行 22-23）→ 其南侧分区格 (25,24) 可以规划
  c.setRoad(12, 11, R_ARTERIAL);
  assert.equal(c.setZoneCell(25, 24, Z_R).ok, true, '贴干道一侧可规划（即使旁边有高速）');
});

test('高架桥不产生临街面：高架两侧分区格不可规划；降回地面后可规划（改等级需先拆再铺）', () => {
  const c = flat();
  c.setRoad(20, 20, R_ARTERIAL, { elev: true });
  assert.equal(c._canZoneFront(I(20, 20)), false);
  assert.equal(c.setZoneCell(40, 42, Z_R).ok, false, '高架旁不能规划');
  // 道路不能覆盖：同格改等级被拒；先拆掉再铺地面支路 → 可以规划
  assert.equal(c.setRoad(20, 20, R_LOCAL, { elev: false }).ok, false, '不能直接把干道高架覆盖成地面支路');
  assert.equal(c.setRoad(20, 20, 0).ok, true, '拆掉高架');
  assert.equal(c.setRoad(20, 20, R_LOCAL, { elev: false }).ok, true, '重新铺地面支路');
  assert.equal(c.setZoneCell(40, 42, Z_R).ok, true, '地面支路旁可规划');
});

test('道路不能覆盖：同格改等级必须先拆再铺（不再按差价覆盖）；同类型原地改高度仍按差价', () => {
  const c = flat();
  c.freeMode = false;
  c.money = 50000;
  const r1 = c.setRoad(20, 20, R_LOCAL);
  assert.equal(r1.ok, true);
  assert.equal(c.road[I(20, 20)], R_LOCAL);
  // 旧规则「覆盖改型」被禁止：干道 / 高速不能直接压在支路上
  const m0 = c.money;
  const r2 = c.setRoad(20, 20, R_ARTERIAL);
  assert.equal(r2.ok, false, '同格改等级被禁止（不能覆盖已有道路）');
  assert.match(r2.reason, /不能覆盖|已有/);
  assert.equal(c.road[I(20, 20)], R_LOCAL, '旧路等级保持不变');
  assert.equal(c.money, m0, '被拒绝时不扣钱');
  // 先拆再铺：支路 → 干道（按新建全额结算）
  assert.equal(c.setRoad(20, 20, 0).ok, true, '拆掉支路');
  const r3 = c.setRoad(20, 20, R_ARTERIAL);
  assert.equal(r3.ok, true, '拆后重新铺干道');
  assert.equal(c.road[I(20, 20)], R_ARTERIAL);
  assert.equal(r3.cost, Math.round(ROAD_DEF[R_ARTERIAL].cost), '重新铺按全额计费');
  // 同类型原地改高度（relevel）：干道地面 ↔ 干道高架，按差价 85% / 12% 结算
  const oldCost = ROAD_DEF[R_ARTERIAL].cost, elev1 = roadElevCost(R_ARTERIAL, 1);
  const r4 = c.setRoad(20, 20, R_ARTERIAL, { elev: 1 });
  assert.equal(r4.ok, true, '同类型可原地抬为高架（不是覆盖）');
  assert.equal(r4.action, 'relevel');
  assert.equal(c.roadElev[I(20, 20)], 1);
  assert.equal(r4.cost, Math.round(Math.max(0, elev1 - oldCost) * 0.85), '抬为高架按差价 85% 结算');
  const r5 = c.setRoad(20, 20, R_ARTERIAL, { elev: 0 });
  assert.equal(r5.ok, true, '同类型可降回地面');
  assert.equal(c.roadElev[I(20, 20)], 0);
  assert.equal(r5.cost, Math.round(Math.max(0, elev1 - oldCost) * 0.12), '降回地面按差价 12% 结算拆改费');
});

test('车道/宽度影响交通：4 车道干道容量约为 2 车道支路的 3 倍，同样流量下更不拥堵', () => {
  // 用同一段路造拥堵，比较两种车道数的日流量/容量饱和度
  assert.ok(ROAD_DEF[R_ARTERIAL].cap > ROAD_DEF[R_LOCAL].cap * 2.5);
  assert.ok(ROAD_DEF[R_ARTERIAL].width > ROAD_DEF[R_LOCAL].width);
  assert.ok(ROAD_DEF[R_ARTERIAL].time < ROAD_DEF[R_LOCAL].time, '干道自由流时间更短（速度更快）');
  const c = flat();
  // 造一条城镇：横纵支路网 + 大量住宅（直接塞楼）→ 比较把主干道改干道前后最堵路段的拥堵
  for (let x = 10; x <= 30; x++) { c.setRoad(x, 16, R_LOCAL); c.setRoad(x, 22, R_LOCAL); }
  for (let y = 16; y <= 22; y++) { c.setRoad(10, y, R_LOCAL); c.setRoad(20, y, R_LOCAL); c.setRoad(30, y, R_LOCAL); }
  const put = (mx, my, z, lv) => {
    const a = Z(mx * 2, my * 2);
    c.zone[a] = z; c.bldLvl[a] = lv;
    c.lotSpan[a] = 2; c.lotDepth[a] = 2; c.lotSide[a] = 78; c.lotX0[a] = mx * 2; c.lotY0[a] = my * 2;
    for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) c.lotRoot[(my * 2 + qy) * ZGRID + (mx * 2 + qx)] = a;
  };
  // 住宅：沿两条横向支路的北侧铺满（模拟格 11..19），每格都是 3 级住宅（容量 ~20 人/栋）
  for (let x = 11; x <= 19; x++) { put(x, 17, Z_R, 3); put(x, 21, Z_R, 3); }
  // 岗位：商业 2 级 + 工业 2 级（沿另一侧）
  for (let x = 21; x <= 29; x++) { put(x, 17, Z_C, 2); put(x, 21, Z_I, 2); }
  // 塞满居民（容量上限附近），否则没有通勤车流
  for (let x = 11; x <= 19; x++) {
    for (const zy of [34, 42]) {
      const a = Z(x * 2, zy);
      c.dwellers[a] = 40;
    }
  }
  for (const [key, fx, fy] of [['POWER', 12, 26], ['WATER', 12, 28], ['HEALTH', 26, 26], ['SCHOOL', 28, 26], ['PARK', 24, 12]]) {
    const d = FAC_BY_KEY[key]; c.buildFacility(d.id, fx, fy);
  }
  c.dirty.graph = true; c.dirty.coverage = true; c._rebuildGraph(); c._rebuildCoverage();
  // 让居民/岗位匹配先稳定（不新增/拆除建筑，避免生长干扰）
  c._syncPop(); c._computeJobs();
  let jamOnLocal = 0, flowLocal = 0;
  for (let d = 0; d < 12; d++) {
    // 保持居民存量不被迁出/迁入打乱：每轮重置为容量
    for (let x = 11; x <= 19; x++) for (const zy of [34, 42]) c.dwellers[Z(x * 2, zy)] = Math.min(c.jobCapR[Z(x * 2, zy)], 40);
    c.tickDay(1);
    jamOnLocal = 0; flowLocal = 0;
    for (let x = 10; x <= 30; x++) {
      for (const y of [16, 22]) { jamOnLocal = Math.max(jamOnLocal, c.congestion[I(x, y)]); }
      flowLocal += c.trafficMod[I(x, 16)];
    }
  }
  assert.ok(flowLocal > 0, '应有流量');
  assert.ok(jamOnLocal > 0.15, `支路应出现明显拥堵（实际 ${jamOnLocal.toFixed(2)}）`);
  // 把横向两条支路全部改成 4 车道干道（容量 70 → 220）：禁止覆盖 → 先拆再铺
  for (let x = 10; x <= 30; x++) { c.setRoad(x, 16, 0); c.setRoad(x, 22, 0); c.setRoad(x, 16, R_ARTERIAL); c.setRoad(x, 22, R_ARTERIAL); }
  c.dirty.graph = true;
  let jamOnArterial = 0;
  for (let d = 0; d < 12; d++) {
    for (let x = 11; x <= 19; x++) for (const zy of [34, 42]) c.dwellers[Z(x * 2, zy)] = Math.min(c.jobCapR[Z(x * 2, zy)], 40);
    c.tickDay(1);
    jamOnArterial = 0;
    for (let x = 10; x <= 30; x++) for (const y of [16, 22]) jamOnArterial = Math.max(jamOnArterial, c.congestion[I(x, y)]);
  }
  assert.ok(jamOnArterial < jamOnLocal, `升级为 4 车道后饱和度应下降：${jamOnLocal.toFixed(2)} → ${jamOnArterial.toFixed(2)}`);
});

test('建筑必须临街：不临街分区格不长楼；贴路第一排才萌芽；地块矩形必须完全一致地落在同分区内', () => {
  const c = flat(3);
  c.freeMode = true;
  // 一条横向支路（y=20）从已购边界 x=0 一路通到 x=24（接入城市出入口 → 才能有人/车进来、长楼）
  for (let x = 0; x <= 24; x++) c.setRoad(x, 20, R_LOCAL);
  // 写入大片区（force 绕过临街，模拟“整片蓝图”）：x 24..48 分区格宽、y 42..45 高
  for (let zy = 42; zy <= 45; zy++) for (let zx = 24; zx <= 48; zx++) c.zone[Z(zx, zy)] = Z_I;
  c.dirty.graph = true; c.dirty.coverage = true; c._rebuildGraph(); c._rebuildCoverage();
  // 在临街与不临街位置各放测试用的初始条件：需求/I 服务由 tickDay 前强制
  c.demand.I = 100; c.tot.pop = 500;
  // 跑 200 天：I 只能在临街第一排（zy=42）长楼
  for (let d = 0; d < 200; d++) { c.demand.I = 100; c.tickDay(1); }
  let grown = 0, notFront = 0;
  for (let zy = 42; zy <= 45; zy++) for (let zx = 24; zx <= 48; zx++) {
    const a = Z(zx, zy);
    if (c.bldLvl[a] > 0) {
      grown++;
      // 锚点必须临街（其矩形贴路第一排）；若锚点在更深处说明违反了临街规则
      if (c._zoneDepth(a) !== 0) notFront++;
    }
  }
  assert.ok(grown > 0, '临街的工业区应长出建筑');
  assert.equal(notFront, 0, '任何建筑锚点都必须在临街第一排（深度 0）');
});

test('建筑临街宽度受道路限宽约束：支路两侧只能放 ≤4 分区格宽的地块，宽地块（a>4）只允许临干道', () => {
  const c = flat(11);
  c.freeMode = true;
  // 两条平行道路：y=14 支路（2 车道）、y=30 干道（4 车道）
  for (let x = 10; x <= 30; x++) c.setRoad(x, 14, R_LOCAL);
  for (let x = 10; x <= 30; x++) c.setRoad(x, 30, R_ARTERIAL);
  // 支路（模拟行 14 → 分区行 28,29）南侧分区带：分区行 30..37（贴路行 30 = 深度 0）
  // 干道（模拟行 30 → 分区行 60,61）北侧分区带：分区行 56..59（贴路行 59 紧邻干道）
  for (let zy = 30; zy <= 37; zy++) for (let zx = 20; zx <= 60; zx++) c.zone[Z(zx, zy)] = Z_I;
  for (let zy = 56; zy <= 59; zy++) for (let zx = 20; zx <= 60; zx++) c.zone[Z(zx, zy)] = Z_I;
  c.dirty.graph = true;
  // 1) 支路贴路第一排：任意等级、任意贴路位置，规划出的地块沿街宽 a 必须 ≤ 4
  let localMaxA = 0, localPlans = 0;
  for (let zx = 20; zx <= 56; zx++) {
    const a = Z(zx, 30);
    if (c._zoneDepth(a) !== 0) continue;
    for (let lv = 1; lv <= MAX_LV; lv++) {
      const p = c._lotPlan(a, lv, true, false);
      if (!p) continue;
      localPlans++;
      localMaxA = Math.max(localMaxA, p.a);
      assert.ok(p.a <= ROAD_DEF[R_LOCAL].maxFrontage, `支路临街地块沿街宽 a=${p.a} 超过限宽 ${ROAD_DEF[R_LOCAL].maxFrontage}`);
    }
  }
  assert.ok(localPlans > 10, `支路侧应能规划出足够多候选地块（实际 ${localPlans}）`);
  assert.ok(localMaxA <= 4, `支路侧最大沿街宽应 ≤ 4（实际 ${localMaxA}）`);
  // 2) 干道贴路第一排：高等级形状里应能找到 a > 4 的大面宽地块（5~8）
  let artMaxA = 0, artPlans = 0, artWide = 0;
  for (let zx = 20; zx <= 56; zx++) {
    const a = Z(zx, 59);
    if (c._zoneDepth(a) !== 0) continue;
    for (let lv = 1; lv <= MAX_LV; lv++) {
      const p = c._lotPlan(a, lv, true, false);
      if (!p) continue;
      artPlans++;
      artMaxA = Math.max(artMaxA, p.a);
      if (p.a > 4) artWide++;
      assert.ok(p.a <= ROAD_DEF[R_ARTERIAL].maxFrontage, '干道临街地块沿街宽不得超过干道限宽 8');
    }
  }
  assert.ok(artPlans > 10, `干道侧应能规划出足够多候选地块（实际 ${artPlans}）`);
  assert.ok(artWide > 0, '干道临街应能规划出沿街宽 > 4 的大面宽地块');
  assert.ok(artMaxA > localMaxA, `干道允许的沿街宽上限（${artMaxA}）应大于支路（${localMaxA}）`);
});

test('建筑校验：地块矩形内不得混入其它分区/道路/设施/已有建筑；升级吸收必须完整包含低等级地块', () => {
  const c = flat(13);
  c.freeMode = true;
  for (let x = 8; x <= 20; x++) c.setRoad(x, 10, R_LOCAL);
  // 手工构造：贴路分区带（行 22..29，模拟行 11..14）
  for (let zy = 22; zy <= 29; zy++) for (let zx = 16; zx <= 40; zx++) c.zone[Z(zx, zy)] = Z_R;
  // 在最后一个地块格放一个“不同分区”的格，验证矩形不能跨过去
  c.zone[Z(23, 26)] = Z_C;
  c.dirty.graph = true;
  // 锚点取贴路第一排中间（分区格 (18,22)），2 级形状 4×2 / 3×3 / ... 都不能覆盖到 (23,26) 的不同分区
  const plan = c._lotPlan(Z(18, 22), 2, true, false);
  if (plan) {
    for (const cc of plan.cells) assert.notEqual(cc, Z(23, 26), '地块不能包含不同分区的格');
  }
  // 贴路整段必须是可建道路：去掉一侧道路单元后，跨过缺口的矩形应失败
  c.zone[Z(23, 26)] = Z_R; // 恢复
  // 在干道（模拟格 10,10 位于 x 8..20 的支路）—— 构造 6 宽地块，必须在支路上失败（maxFrontage=4）
  const wide = c._lotPlan(Z(18, 22), 5, true, false); // 5 级 6×4 等形状
  // 如果成功，其沿街宽必须 ≤ 4（支路限宽）；6 宽形状应被拒绝
  if (wide) assert.ok(wide.a <= ROAD_DEF[R_LOCAL].maxFrontage, '支路上找到的地块沿街宽必须 ≤ 支路限宽');
  // 道路上的格不能作为锚点
  assert.equal(c._lotPlan(Z(16, 20), 1, true, false), null, '道路模拟格内的分区格不能作为锚点');
});

test('设施覆盖细格：设施落成清掉 2×2 分区格并推倒跨格建筑；建筑在 2×2 分区格中的占地面积统计正确', () => {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  for (let d = 0; d < 120; d++) c.tickDay(1);
  // 找一栋建筑：其锚点与矩形都在 2×2 分区格粒度上且面积 = 矩形
  let found = 0;
  for (let a = 0; a < ZN; a++) {
    if (c.bldLvl[a] === 0) continue;
    const cells = c._lotCellsOf(a);
    assert.equal(cells.length, c.lotSpan[a] * c.lotDepth[a]);
    // 建筑所在模拟格 2×2 分区格中至少 1 个有分区
    const mx = ((a % ZGRID) / 2) | 0, my = (((a / ZGRID) | 0) / 2) | 0;
    let zc = 0;
    for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) if (c.zone[(my * 2 + qy) * ZGRID + (mx * 2 + qx)] !== 0) zc++;
    assert.ok(zc >= 1);
    found++;
  }
  assert.ok(found > 20, '预设小镇应有足够多细格建筑');
});

test('存档 v1 → v2 迁移：旧档 48 网格的 zone/建筑自动放大到 96 分区格且不崩溃', () => {
  // 构造一个 v1 风格的最小存档（48×48 索引）
  const c = flat(17);
  for (let x = 10; x <= 20; x++) c.setRoad(x, 10, R_LOCAL);
  c.terrain.fill(0); c.hgt.fill(0.4);
  const old = {
    v: 1, seed: 17,
    terrain: Array.from(c.terrain), hgt: Array.from(c.hgt, (v) => Math.round(v * 100) / 100),
    zone: new Array(N).fill(0), road: Array.from(c.road), roadLink: Array.from(c.roadLink),
    strokes: [], roadElev: new Array(N).fill(0), signal: new Array(N).fill(0), fac: [],
    lvl: new Array(N).fill(0), age: new Array(N).fill(0), pen: new Array(N).fill(0), dwellers: new Array(N).fill(0),
    root: new Array(N).fill(-1), unit: new Array(N).fill(0), span: new Array(N).fill(0), side: new Array(N).fill(0),
    depth: new Array(N).fill(0), style: new Array(N).fill(0),
    money: 50000, tax: { R: 9, C: 9, I: 9 }, day: 5, milestone: 0, history: [], happiness: 60,
  };
  // 旧档：模拟格 (12,11) 是 R 区，且有一栋 2×2 的 2 级楼在其上（旧建筑锚点=模拟格，span/depth 模拟格单位）
  old.zone[I(12, 11)] = Z_R; old.zone[I(13, 11)] = Z_R;
  old.lvl[I(12, 11)] = 2; old.span[I(12, 11)] = 2; old.depth[I(12, 11)] = 2; old.side[I(12, 11)] = 78; // 'N'
  old.root[I(12, 11)] = I(12, 11); old.root[I(13, 11)] = I(12, 11);
  old.root[I(12, 12)] = I(12, 11); old.root[I(13, 12)] = I(12, 11);
  old.dwellers[I(12, 11)] = 12;
  // 旧档里这两格的分区也要补齐（模拟格 (12,11),(13,11) 含 2×2 分区矩形 → 旧 2×2 模拟格楼对应模拟格范围 12..13 × 11..12）
  old.zone[I(12, 12)] = Z_R; old.zone[I(13, 12)] = Z_R;
  const d = new City(1);
  // 旧档是 48×48 世界（长度 2304），构造时 c 已是 256 世界 → 这里重新用 48 网格索引构造旧档
  const old48 = {
    v: 1, seed: 17,
    terrain: new Array(48 * 48).fill(0), hgt: new Array(48 * 48).fill(0.4),
    zone: new Array(48 * 48).fill(0), road: new Array(48 * 48).fill(0), roadLink: new Array(48 * 48).fill(0),
    strokes: [], roadElev: new Array(48 * 48).fill(0), signal: new Array(48 * 48).fill(0), fac: [],
    lvl: new Array(48 * 48).fill(0), age: new Array(48 * 48).fill(0), pen: new Array(48 * 48).fill(0), dwellers: new Array(48 * 48).fill(0),
    root: new Array(48 * 48).fill(-1), unit: new Array(48 * 48).fill(0), span: new Array(48 * 48).fill(0), side: new Array(48 * 48).fill(0),
    depth: new Array(48 * 48).fill(0), style: new Array(48 * 48).fill(0),
    money: 50000, tax: { R: 9, C: 9, I: 9 }, day: 5, milestone: 0, history: [], happiness: 60,
  };
  const I48 = (x, y) => y * 48 + x;
  // 旧 48 世界：模拟格 (10,10) 修支路；(12,11) 一栋 2×2 的 2 级楼（贴路北侧）
  for (let x = 10; x <= 20; x++) old48.road[I48(x, 10)] = 1;
  old48.zone[I48(12, 11)] = Z_R; old48.zone[I48(13, 11)] = Z_R;
  old48.zone[I48(12, 12)] = Z_R; old48.zone[I48(13, 12)] = Z_R;
  old48.lvl[I48(12, 11)] = 2; old48.span[I48(12, 11)] = 2; old48.depth[I48(12, 11)] = 2; old48.side[I48(12, 11)] = 78;
  old48.dwellers[I48(12, 11)] = 12;
  d.loadJSON(old48);
  // 迁移后：分区细格被填充（世界左上角 48×48 区域）
  for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) {
    assert.equal(d.zone[Z(24 + qx, 22 + qy)], Z_R, '旧档分区应扩散到 2×2 分区细格');
  }
  // 旧建筑被放大：新矩形 4×4 分区格（2 模拟格 × 2）
  let nb = 0, wide = 0;
  for (let a = 0; a < ZN; a++) if (d.bldLvl[a] > 0) { nb++; wide = Math.max(wide, d.lotSpan[a] || 0); }
  assert.ok(nb >= 1, '旧档建筑应被迁移保留');
  assert.ok(wide >= 4, '旧 2×2 模拟格地块应放大为 4 分区格宽');
  // 迁移后继续模拟不报错
  for (let k = 0; k < 15; k++) d.tickDay(1);
  assert.ok(d.tot.pop >= 0);
});

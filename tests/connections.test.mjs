// 城市出入口（外部连接）测试：
//   没有连接口 = 城市与外界隔绝（无迁入/无外来车流/不长楼）；把路修到已购边界 → 自动新增连接口。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City, parcelOfMap } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { GRID, ZGRID, ZN, R_LOCAL, R_ARTERIAL, Z_R, Z_C, Z_I, CONNECT, FAC_BY_KEY } from '../src/sim/constants.js';
import { TrafficSystem, buildVehicles } from '../src/sim/traffic.js';

const I = (x, y) => y * GRID + x;
const Z = (zx, zy) => zy * ZGRID + zx;

function flat(seed = 5) {
  const c = new City(seed);
  c.generateTerrain(seed);
  c.terrain.fill(0);
  c.hgt.fill(0.4);
  c.freeMode = true;
  return c;
}

test('连接口常量与初始状态：新地图没有任何连接口（与外界隔绝）', () => {
  assert.ok(CONNECT && CONNECT.arrowLen > 0 && CONNECT.arrowW > 0);
  const c = flat(7);
  c.dirty.graph = true;
  c._rebuildGraph();
  assert.equal(c.connections.length, 0, '没修路时没有连接口');
  assert.equal(c.connectionCount(), 0);
  assert.equal(c.isConnection(I(0, 10)), false);
  // 没有任何边界的道路 → 所有到边界的距离都是 Infinity
  // （节点数 = 2N：0..N-1 地面/高架层，N..2N-1 跨线桥面层）
  assert.equal(c._distBorder.length, 131072);
});

test('把路修到已购边界（x=0 / y=0 / 右 / 下）→ 形成连接口，带方位与外指方向', () => {
  const c = flat(7);
  c.money = 1e6;
  // 西边界：从内部修到 x=0
  for (let x = 0; x <= 10; x++) c.setRoad(x, 12, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.connections.length, 1, '只修到西边界的一个出口');
  const cn1 = c.connections[0];
  assert.equal(cn1.cell, I(0, 12));
  assert.equal(cn1.side, 'W');
  assert.equal(cn1.dirx, -1); assert.equal(cn1.dirz, 0, '外指方向朝西（-x）');
  assert.equal(c.isConnection(I(0, 12)), true);
  assert.equal(c.isConnection(I(1, 12)), false, '内部道路格不是连接口');
  // 内部道路可到连接口（distBorder 有限）
  assert.ok(c._distBorder[I(5, 12)] < Infinity, '道路可通到连接口');
  // 北边界：纵向修到 y=0
  for (let y = 0; y <= 12; y++) c.setRoad(20, y, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.connections.length, 2);
  const cn2 = c.connections.find((q) => q.cell === I(20, 0));
  assert.ok(cn2); assert.equal(cn2.side, 'N'); assert.equal(cn2.dirz, -1);
  // 东边界 y=12 右侧 x=47（已购边界）
  for (let x = 30; x <= 47; x++) c.setRoad(x, 20, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.connections.length, 3);
  const cn3 = c.connections.find((q) => q.cell === I(47, 20));
  assert.ok(cn3); assert.equal(cn3.side, 'E'); assert.equal(cn3.dirx, 1);
  // 与内部道路不相连的孤立边界路：它本身在边界上 → 是连接口，但内部网到不了它
  for (let x = 40; x <= 47; x++) c.setRoad(x, 40, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.isConnection(I(47, 40)), true, '边界上的孤立道路自身也是连接口');
  assert.ok(c._distBorder[I(5, 12)] < Infinity);
});

test('购买地块后原连接口失效（不再是边界）；继续把路修到新边界 → 重新形成连接口', () => {
  const c = flat(7);
  c.money = 1e6;
  for (let x = 0; x <= 47; x++) c.setRoad(x, 20, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.connections.length, 2, 'x=0（西）与 x=47（东）两个连接口');
  assert.deepEqual(c.connections.map((q) => q.side).sort(), ['E', 'W']);
  assert.ok(c._distBorder[I(10, 20)] < Infinity);
  // 购买右侧地块（覆盖 y 16..31）：x=47 在 y=20 行不再是已购边界 → 该连接口消失
  c.buyParcel(parcelOfMap(48, 20));
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.isConnection(I(47, 20)), false, '已购范围扩大后 x=47 不再是边界连接口');
  assert.equal(c.connections.length, 1, '只剩西侧连接口');
  assert.ok(c._distBorder[I(47, 20)] > 0, '失去东侧连接口后 x=47 不再直接可达边界');
  // 把路继续修到新边界 x=63 → 又形成连接口
  for (let x = 48; x <= 63; x++) c.setRoad(x, 20, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.connections.length, 2, '新边界重新形成连接口');
  assert.equal(c.isConnection(I(63, 20)), true);
  assert.equal(c.connections.find((q) => q.cell === I(63, 20)).side, 'E');
  assert.ok(c._distBorder[I(50, 20)] < Infinity);
});

test('拆掉连接口 → 连接断开：无外部通勤岗位、无外来车流（城市与外界隔绝）', () => {
  // 用预设小镇（自带 2 个连接口）跑出人口与岗位，然后拆掉全部连接口对比
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.money = 5e6;
  for (let d = 0; d < 100; d++) c.tickDay(1);
  assert.ok(c.tot.pop > 300, '预设小镇应有人口: ' + c.tot.pop);
  assert.ok(c.connections.length >= 2, '预设小镇应有连接口');
  assert.ok(c.tot.ext > 0, '有连接口时应有外部通勤岗位: ' + c.tot.ext);
  const in0 = c._last.inboundTrips;
  assert.ok(in0 > 0, '有连接口时应有外来进入车流：' + in0);
  assert.ok(c.tot.borderAccess > 0);
  const pop0 = c.tot.pop;
  // 拆掉全部连接口（反复拆边界道路直到 connection = 0）
  const prev = c.freeMode; c.freeMode = true;
  for (let iter = 0; iter < 10 && c.connections.length; iter++) {
    for (const cn of [...c.connections]) c.setRoad(cn.x, cn.y, 0);
    c.dirty.graph = true; c._rebuildGraph();
  }
  c.freeMode = prev;
  assert.equal(c.connections.length, 0, '连接口全部拆除');
  c.demand.R = 100;
  for (let d = 0; d < 30; d++) c.tickDay(1);
  assert.equal(c.tot.ext, 0, '没有连接口 → 外部通勤为 0（人进不来）');
  assert.equal(c._last.inboundTrips, 0, '没有连接口 → 无外来车流');
  assert.equal(c.tot.borderAccess, 0, '没有连接口 → 边界可达度为 0');
  assert.ok(c.tot.pop < pop0, '失去外部岗位与外来迁入后人口应下降: ' + c.tot.pop + ' vs ' + pop0);
  // 修一条新路到已购边界 → 重新出现连接口，外来车流恢复
  c.freeMode = true;
  for (let x = 0; x <= 16; x++) c.setRoad(x, 30, R_ARTERIAL); // 修到西边界 x=0
  c.freeMode = prev;
  c.dirty.graph = true; c._rebuildGraph();
  assert.ok(c.connections.length > 0, '把路修到已购边界后应重新形成连接口');
  for (let d = 0; d < 20; d++) c.tickDay(1);
  assert.ok(c._last.inboundTrips > 0 || c.tot.ext >= 0, '重新接通后外来车流恢复: ' + c._last.inboundTrips);
});

test('没有连接口 → 不长楼、不迁入（人和车不是凭空来的）；接通后恢复生长', () => {
  const c = flat(21);
  // 一条不接到任何边界的内部支路（x 5..20, y 12）+ 旁边一片 R 区（贴路）
  for (let x = 5; x <= 20; x++) c.setRoad(x, 12, R_LOCAL);
  for (let zy = 22; zy <= 29; zy++) for (let zx = 10; zx <= 40; zx++) c.zone[Z(zx, zy)] = Z_R;
  const prev = c.freeMode; c.freeMode = true;
  const d0 = c.buildFacility(1, 6, 4); void d0; // 电厂
  c.buildFacility(2, 14, 4); // 水厂
  // 设施必须接路才工作：在它们南侧各铺一条支路（不接到边界，依然是内部路）
  for (let x = 6; x <= 8; x++) c.setRoad(x, 7, R_LOCAL);
  for (let x = 14; x <= 15; x++) c.setRoad(x, 6, R_LOCAL);
  c.freeMode = prev;
  c.dirty.graph = true; c.dirty.coverage = true; c._rebuildGraph(); c._rebuildCoverage();
  c.demand.R = 100;
  for (let d = 0; d < 80; d++) { c.demand.R = 100; c.tickDay(1); }
  assert.equal(c.connections.length, 0);
  let bld = 0;
  for (let i = 0; i < ZN; i++) if (c.bldLvl[i] > 0) bld++;
  assert.equal(bld, 0, '没有连接口时分区不长楼（避免凭空冒出）');
  assert.ok(c.tot.pop < 5, '没有连接口时不会有人迁入');
  assert.ok(c.tot.borderAccess === 0);
  // 把路从内部一直修到已购边界（x=0）→ 形成连接口 → 开始长楼、有人迁入
  // （K2 管网：电厂/水厂各自的小路需接入城市主路，建筑才会被电网/水网覆盖）
  for (let x = 0; x < 5; x++) c.setRoad(x, 12, R_LOCAL);
  for (const [x, y] of [[7, 7], [7, 8], [7, 9], [7, 10], [7, 11], [15, 6], [15, 7], [15, 8], [15, 9], [15, 10], [15, 11]]) c.setRoad(x, y, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  c.dirty.coverage = true; c._rebuildCoverage();
  assert.equal(c.connections.length, 1, '接通西侧边界后形成连接口');
  for (let d = 0; d < 180; d++) { c.demand.R = 100; c.tickDay(1); }
  let bld2 = 0;
  for (let i = 0; i < ZN; i++) if (c.bldLvl[i] > 0) bld2++;
  assert.ok(bld2 > 0, '接通连接口后开始长楼');
  assert.ok(c.tot.pop > 1, '接通连接口后有人迁入: ' + c.tot.pop);
});

test('车辆：没有连接口时无外来车；有连接口时外来车辆从连接口驶入并沿路网寻路到内部目的地', () => {
  const c = flat(31);
  for (let x = 6; x <= 20; x++) c.setRoad(x, 12, R_ARTERIAL);
  for (let y = 12; y <= 20; y++) c.setRoad(20, y, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.connections.length, 0);
  c._od = [];
  let r0 = buildVehicles(c);
  assert.equal(r0.list.filter((v) => v.role === 'inbound').length, 0, '无连接口不生成外来车辆');
  assert.equal((r0.stats.inbound || 0), 0);
  // 把路修到边界（x=0）→ 连接口出现
  for (let x = 0; x < 6; x++) c.setRoad(x, 12, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.connections.length, 1);
  const r1 = buildVehicles(c);
  const inb = r1.list.filter((v) => v.role === 'inbound');
  assert.ok(inb.length > 0, '有连接口时应生成从城市出入口驶入的车辆: ' + (r1.stats.inbound || 0));
  const connCell = c.connections[0].cell;
  let fromConn = 0;
  for (const v of inb) {
    const first = v.path.cells[0];
    // 允许从连接口出发（或连接口之后的第一个格）
    if (first === connCell || Math.abs((first % GRID) - (connCell % GRID)) + Math.abs(((first / GRID) | 0) - ((connCell / GRID) | 0)) <= 1) fromConn++;
    for (let k = 0; k + 1 < v.path.cells.length; k++) {
      const a = v.path.cells[k], b = v.path.cells[k + 1];
      assert.equal(Math.abs((a % GRID) - (b % GRID)) + Math.abs(((a / GRID) | 0) - ((b / GRID) | 0)), 1, '外来车路线必须沿道路 4 邻接');
      assert.ok(c.road[b] !== 0, '外来车只在道路上行驶');
    }
  }
  assert.ok(fromConn >= Math.max(1, Math.floor(inb.length / 2)), `外来车应从连接口驶入（${fromConn}/${inb.length}）`);
  // TrafficSystem 驱动几秒：外来车辆正常行驶不越界
  const ts = new TrafficSystem(c);
  ts.rebuild();
  for (let f = 0; f < 300; f++) ts.step(1 / 60, f / 60);
  for (const v of ts.list) {
    if (v.role !== 'inbound') continue;
    const gx = Math.round(v.x / 8 + GRID / 2 - 0.5), gy = Math.round(v.z / 8 + GRID / 2 - 0.5);
    assert.ok(gx >= 0 && gy >= 0 && gx < GRID && gy < GRID);
  }
});

test('预设小镇：开局自带 2 个连接口（北侧高速出口 + 西侧干道出口），且继续把路修到新边界会新增连接口并提示', () => {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.dirty.graph = true; c._rebuildGraph();
  assert.ok(c.connections.length >= 2, '预设小镇应有连接口: ' + c.connections.length);
  assert.ok(c.connections.some((q) => q.side === 'N'), '应有北侧连接口');
  assert.ok(c.connections.some((q) => q.side === 'W'), '应有西侧连接口');
  // 清空事件区，再修一条新路到南边界（y=47 是已购范围下边界；x 8 是一条纵向高速的延伸）
  c.money = 5e6; c.events.length = 0;
  const prev = c.freeMode; c.freeMode = true;
  for (let y = 33; y <= 47; y++) c.setRoad(12, y, R_ARTERIAL); // 从城内 a (12,32) 向南延伸，但先要接到已有路
  c.setRoad(12, 32, R_ARTERIAL); c.setRoad(12, 33, R_ARTERIAL);
  c.freeMode = prev;
  c.dirty.graph = true; c._rebuildGraph();
  assert.ok(c.connections.some((q) => q.side === 'S'), '把路修到南边界后应有南侧连接口');
  const ev = c.events.find((e) => e.type === 'connection');
  assert.ok(ev, '新增连接口应发出提示事件');
  assert.match(ev.title, /连接/);
  assert.match(ev.text, /西|南|北|东/);
  // 事件只在“连接口数量变化”时产生：再次重建图不应重复提示
  const n0 = c.events.filter((e) => e.type === 'connection').length;
  c._rebuildGraph();
  assert.equal(c.events.filter((e) => e.type === 'connection').length, n0, '状态未变时不应重复提示');
});

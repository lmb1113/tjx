// 路口 / 红绿灯数量不应暴涨：斜路/曲线交叉、轨道紧邻道路、并行双排路都不能刷出一堆假路口
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import { GRID, R_LOCAL, R_ARTERIAL } from '../src/sim/constants.js';
import { rasterizeLine, arcCells } from '../src/sim/roadtools.js';
import { signalStateAt, signalEnabled, signalCycleAt } from '../src/sim/signals.js';

const I = (x, y) => y * GRID + x;

function flat() {
  const c = new City(1);
  c.generateTerrain(1);
  c.freeMode = true;
  c.money = 5e6;
  for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
    const i = I(x, y);
    if (c._mapOwned(i)) { c.terrain[i] = 0; c.hgt[i] = 0.4; }
  }
  return c;
}

test('交叉不该刷路口：一条斜路只与横路形成 1 个路口（相邻 ≥3 臂格合并为一个路口簇）', () => {
  const c = flat();
  for (let x = 2; x <= 44; x++) c.setRoad(x, 24, R_ARTERIAL);
  c._rebuildRoadMasks();
  assert.equal(c.junctionCount(), 0, '一条横路没有路口');
  // 一条斜线穿过横路（真实拖动栅格化结果：交叉处会形成一串相邻的 3 臂格）
  for (const [x, y] of rasterizeLine(6, 10, 40, 38)) c.setRoad(x, y, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.junctionCount(), 1, `斜路与横路只应有 1 个路口（实际 ${c.junctionCount()}）`);
  assert.equal(c.signalCount(), 1, '只装 1 套红绿灯');
  // 路口簇内所有格都认得同一个代表格，信号状态只在代表格上
  let members = 0, reps = new Set();
  for (const i of c.ownedMapList) {
    if (!c.isJunction(i)) continue;
    members++;
    const r = c.junctionRepOf(i);
    assert.ok(r >= 0);
    reps.add(r);
  }
  assert.equal(reps.size, 1, '簇内只有一个代表格');
  assert.ok(members >= 1);
  for (const r of reps) assert.equal(c.signal[r], 1, '代表格默认开灯');
  // 簇内非代表格 signal 保持 0（不会被当成独立路口重复渲染灯杆）
  let extraSig = 0;
  for (const i of c.ownedMapList) if (c.isJunction(i) && c.junctionRepOf(i) !== i && c.signal[i] !== 0) extraSig++;
  assert.equal(extraSig, 0, '非代表格不保留信号状态');
});

test('预设小镇画斜路穿过：路口数只按真实交叉增加（不会从 37 涨到 78）', () => {
  const c = new City(20261231);
  c.generateTerrain(20261231);
  applyPreset(c);
  c.dirty.graph = true; c._rebuildGraph();
  const base = c.junctionCount();
  assert.ok(base >= 30 && base <= 45, `预设路口数应正常（${base}）`);
  assert.equal(c.signalCount(), base, '默认全部开灯');
  for (const [x, y] of rasterizeLine(4, 12, 40, 36)) c.setRoad(x, y, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  // 斜路新增的路口应该是 1（穿一次横路）~ 个位数，绝不是几十个
  assert.ok(c.junctionCount() < base + 20, `斜路新增路口过多：${base} → ${c.junctionCount()}`);
  assert.equal(c.signalCount(), c.junctionCount(), '开灯数 = 路口数（每个路口只一套灯）');
  // 每一个 signal=1 的格都是某路口簇的代表格
  for (const i of c.ownedMapList) {
    if (c.signal[i] === 1) assert.equal(c.junctionRepOf(i), i, '信号状态只记在代表格上');
  }
});

test('曲线/弧路穿过网格：路口数只按真实交叉算，且都是单簇', () => {
  const c = flat();
  for (const x of [8, 16, 24, 32, 40]) for (let y = 8; y <= 40; y++) c.setRoad(x, y, R_ARTERIAL);
  for (const y of [8, 16, 24, 32, 40]) for (let x = 8; x <= 40; x++) c.setRoad(x, y, R_ARTERIAL);
  c._rebuildRoadMasks();
  const gridJn = c.junctionCount();
  // 5×5 交叉点：四个角只有 2 臂不算路口 → 21 个路口
  assert.equal(gridJn, 21, `5×5 网格应有 21 个路口（实际 ${gridJn}）`);
  for (const [x, y] of arcCells(10, 12, 38, 36, 0.35)) c.setRoad(x, y, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  const jn = c.junctionCount();
  assert.ok(jn < gridJn + 15, `弧路新增路口过多：${gridJn} → ${jn}`);
  assert.equal(c.signalCount(), jn);
  // 簇代表格数 = 路口数
  let reps = new Set();
  for (const i of c.ownedMapList) if (c.isJunction(i)) reps.add(c.junctionRepOf(i));
  assert.equal(reps.size, jn);
});

test('轨道紧邻道路不算路口：路旁并排铺地铁轨/铁轨不产生红绿灯；轨道本身不进普通路网掩码', () => {
  const c = flat();
  for (let x = 4; x <= 40; x++) c.setRoad(x, 24, R_LOCAL);
  for (let x = 4; x <= 40; x++) c.setRoad(x, 25, 9); // 地铁轨紧贴道路
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.junctionCount(), 0, '轨道紧邻道路不应出现路口');
  assert.equal(c.signalCount(), 0, '不应出现红绿灯');
  // 道路格的普通路网掩码只有横向两臂
  for (let x = 6; x <= 38; x++) assert.equal(c.roadMask[I(x, 24)], 2 | 8, '道路只连横向道路，不与轨道互连');
  // 轨道自己的连通掩码按轨道类型连通（渲染用）
  for (let x = 6; x <= 38; x++) assert.equal(c.trackMask[I(x, 25)], 2 | 8, '轨道掩码只连同类型轨道');
  // 铁轨同理
  for (let x = 4; x <= 40; x++) c.setRoad(x, 28, 10);
  for (let x = 4; x <= 40; x++) c.setRoad(x, 27, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.junctionCount(), 0, '铁轨紧邻道路也不应出现路口');
  assert.equal(c.signalCount(), 0);
});

test('并行双排道路（同向两条路紧贴）不产生虚假丁字/十字路口', () => {
  const c = flat();
  for (let x = 4; x <= 40; x++) c.setRoad(x, 24, R_LOCAL);
  for (let x = 4; x <= 40; x++) c.setRoad(x, 25, R_LOCAL); // 并行双排
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.junctionCount(), 0, `并行双排路不应算路口（实际 ${c.junctionCount()}）`);
  assert.equal(c.signalCount(), 0);
  // 在并行路上再十字交叉一条纵路 → 只有真实交叉口（1 个路口簇）开灯
  for (let y = 10; y <= 40; y++) c.setRoad(20, y, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  assert.ok(c.junctionCount() >= 1 && c.junctionCount() <= 2, `交叉口应有 1~2 个路口簇（实际 ${c.junctionCount()}）`);
  assert.equal(c.signalCount(), c.junctionCount());
});

test('路口簇共用一套信号：簇内任意格取到同一套相位；拆路后簇缩小但信号不炸', () => {
  const c = flat();
  for (let x = 2; x <= 44; x++) c.setRoad(x, 24, R_ARTERIAL);
  for (const [x, y] of rasterizeLine(6, 10, 40, 38)) c.setRoad(x, y, R_LOCAL);
  c.dirty.graph = true; c._rebuildGraph();
  const rep = c.ownedMapList.find((i) => c.isJunction(i) && c.junctionRepOf(i) === i);
  assert.ok(rep >= 0);
  // 簇内所有格与代表格相位一致（同一时刻 states 相同）
  let clMates = 0;
  for (const i of c.ownedMapList) {
    if (!c.isJunction(i)) continue;
    clMates++;
    const a = signalCycleAt(c, i, 1.234).states;
    const b = signalCycleAt(c, rep, 1.234).states;
    assert.deepEqual(a, b, '簇内各格相位应一致（同一路口）');
    // 任意簇内格都能查到信号状态（按代表格）：开启
    assert.equal(signalEnabled(c, i), true, '簇内任意格都按代表格视为已开启');
  }
  assert.ok(clMates >= 1);
  // 关闭后簇内任意格都不受灯控
  c.toggleSignal(rep % GRID, (rep / GRID) | 0);
  assert.equal(c.signal[rep], 2, '关闭记在代表格上');
  for (const i of c.ownedMapList) {
    if (!c.isJunction(i)) continue;
    assert.equal(signalStateAt(c, i, 1.0, 'N'), 'off', '关闭后簇内任意格都返回 off');
    assert.equal(signalEnabled(c, i), false);
  }
  // 拆掉斜路 → 路口回到只有横路（无路口）；再把横路补回 → 重新默认开灯
  for (const [x, y] of rasterizeLine(6, 10, 40, 38)) c.setRoad(x, y, 0);
  c.dirty.graph = true; c._rebuildGraph();
  assert.equal(c.junctionCount(), 0, '拆掉斜路后没有路口');
  assert.equal(c.signalCount(), 0, '红绿灯随之清除');
});

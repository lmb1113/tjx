// 电网 / 水网连接模型（参考《城市：天际线 2》「水电沿道路传输」机制）
//
// 规则：
//   1. 电线 / 水管沿道路铺设：可通行地面道路（非轨道 / 非高架 / 非隧道）携带电网与水网；
//      由 4 邻接可通行地面道路构成的「连通分量」= 一个电网 / 水网（n个连通分量 = n 个互不相连的网络）。
//   2. 建筑临街自动接入：临街（临可建道路）的建筑自动连入其相邻道路的电网 / 水网（不需要逐栋接线）。
//   3. 发电厂 / 水厂需要「接入网络」才输出：设施接路（facilityConnected）后，它输出到「相邻道路格所在网络」；
//      同一个网络内的所有发电/供水设施容量相加（与旧版全局容量之和 = 等价，只要所有设施都连着同一张网）。
//   4. 每个网络独立核算：网络容量 = 网络内设施容量之和 × 预算倍率；网络需求 = 网络内建筑的用电/用水量。
//      容量不足 → 仅该网络内的建筑限电/限水（效率 = 容量/需求），其它网络不受影响（K2 的「局部瓶颈」）。
//   5. 网络之间互不联通：把新路修过去连成一片 → 两个网络合并（容量/需求自然合并，瓶颈消除）。
//   6. 网络覆盖：有设施的网络上，其道路格 + 紧邻该网络道路的分区格（= 临街地块）覆盖为 1；否则 0。
//
// 纯函数（不依赖 DOM / 渲染）；City._rebuildCoverage 调用 utilityNetworks(city) 生成
//   city._utilNet = { comp, count, power: {capOf, demOf, effOf, ...}, water: {...}, roadNet: Int32Array }
// 并把 cov.power / cov.water 换成「网络覆盖」结果。
import { GRID, N, isTrackRoad, FAC_DEF, facStat, facLvOf, budgetEffect } from './constants.js';
import { facilityConnected } from './facaccess.js';

/** 该道路格是否携带管网：普通地面道路（非轨道 / 非高架 / 非隧道） */
export function roadCarriesNetwork(city, i) {
  if (!(i >= 0 && i < N)) return false;
  const t = city.road[i];
  if (!t || isTrackRoad(t)) return false;
  if (city.roadElev && city.roadElev[i]) return false;
  if (city.roadTunnel && city.roadTunnel[i]) return false;
  return true;
}

/** 道路连通分量（4 邻接，仅携带管网的道路）。返回 comp（Int32Array(N)，-1 = 非网络格）与 count */
export function buildRoadNetworks(city) {
  const comp = city._netComp && city._netComp.length === N ? city._netComp : (city._netComp = new Int32Array(N));
  comp.fill(-1);
  const ML = city.ownedMapList || null;
  const q = city._netQ && city._netQ.length === N ? city._netQ : (city._netQ = new Int32Array(N));
  let count = 0;
  const scan = (i) => {
    if (comp[i] !== -1 || !roadCarriesNetwork(city, i)) return;
    // BFS
    let qh = 0, qt = 0;
    q[qt++] = i; comp[i] = count;
    while (qh < qt) {
      const u = q[qh++];
      const x = u % GRID, y = (u / GRID) | 0;
      if (x > 0) { const v = u - 1; if (comp[v] === -1 && roadCarriesNetwork(city, v)) { comp[v] = count; q[qt++] = v; } }
      if (x < GRID - 1) { const v = u + 1; if (comp[v] === -1 && roadCarriesNetwork(city, v)) { comp[v] = count; q[qt++] = v; } }
      if (y > 0) { const v = u - GRID; if (comp[v] === -1 && roadCarriesNetwork(city, v)) { comp[v] = count; q[qt++] = v; } }
      if (y < GRID - 1) { const v = u + GRID; if (comp[v] === -1 && roadCarriesNetwork(city, v)) { comp[v] = count; q[qt++] = v; } }
    }
    count++;
  };
  if (ML) { for (let k = 0; k < ML.length; k++) scan(ML[k]); }
  else { for (let i = 0; i < N; i++) scan(i); }
  return { comp, count };
}

/** 设施外圈边相邻的「携带管网道路格」（与 facaccess.facilityAccessCell 同一扫描，但只认携带管网的路） */
export function utilityAccessCell(city, f) {
  const s = f.s || (FAC_DEF[f.type] && FAC_DEF[f.type].size) || 1;
  const x0 = f.x | 0, y0 = f.y | 0;
  const x1 = x0 + s - 1, y1 = y0 + s - 1;
  if (y0 - 1 >= 0) for (let x = x0; x <= x1; x++) { const i = (y0 - 1) * GRID + x; if (roadCarriesNetwork(city, i)) return i; }
  if (y1 + 1 < GRID) for (let x = x0; x <= x1; x++) { const i = (y1 + 1) * GRID + x; if (roadCarriesNetwork(city, i)) return i; }
  if (x0 - 1 >= 0) for (let y = y0; y <= y1; y++) { const i = y * GRID + (x0 - 1); if (roadCarriesNetwork(city, i)) return i; }
  if (x1 + 1 < GRID) for (let y = y0; y <= y1; y++) { const i = y * GRID + (x1 + 1); if (roadCarriesNetwork(city, i)) return i; }
  return -1;
}

/** 分区格（锚点）相邻的可通行道路格（=_adjRoadCellOf 逻辑的轻量版：4 邻域中「携带管网道路」优先） */
export function zoneAccessRoad(city, zi) {
  const zx = zi % (GRID * 2), zy = (zi / (GRID * 2)) | 0;
  const mx = (zx / 2) | 0, my = (zy / 2) | 0;
  const qx = zx & 1, qy = zy & 1;
  let best = -1;
  if (qy === 0 && my > 0) { const j = (my - 1) * GRID + mx; if (roadCarriesNetwork(city, j)) best = j; }
  if (best < 0 && qy === 1 && my < GRID - 1) { const j = (my + 1) * GRID + mx; if (roadCarriesNetwork(city, j)) best = j; }
  if (best < 0 && qx === 0 && mx > 0) { const j = my * GRID + mx - 1; if (roadCarriesNetwork(city, j)) best = j; }
  if (best < 0 && qx === 1 && mx < GRID - 1) { const j = my * GRID + mx + 1; if (roadCarriesNetwork(city, j)) best = j; }
  return best;
}

/**
 * 分析电 / 水网络：
 *   输入：city（road / facilities / ownedMapList / active bld）；
 *   输出：{ comp, count, capOf, demOf, effOf, netOfFac, roadNet, cov, totalCap, totalDem }
 *   - capOf[n]：网络 n 的容量（含预算倍率，按 facStat 容量）
 *   - demOf[n]：网络 n 的需求（按建筑：居民/岗位 的用量系数由调用方传入）
 *   - effOf[n]：n 的容量/需求 效率（>=1 → 1）
 *   - cov：Uint8/Float32 长度 N，该格是否被「有容量的网络」覆盖
 * 需求计算方式（与旧版全局公式完全一致，只是按网络分组）：
 *   power: (pop*0.35 + jobs*0.45) * pfx.powerDem；water: (pop*1.0 + jobs*0.7)
 *   其中 pop/jobs 是「该网络内建筑」的居民数 / 岗位数（按建筑锚点的临街道路网络归属）。
 */
export function utilityNetworks(city, opts = {}) {
  const { comp, count } = buildRoadNetworks(city);
  const netOfRoad = comp; // 别名：road → 网络
  const res = {
    comp, count,
    power: { capOf: new Float32Array(count), demOf: new Float32Array(count), effOf: new Float32Array(count).fill(1), cov: new Float32Array(N), netOfFac: new Int32Array(city.facilities.length).fill(-1) },
    water: { capOf: new Float32Array(count), demOf: new Float32Array(count), effOf: new Float32Array(count).fill(1), cov: new Float32Array(N), netOfFac: new Int32Array(city.facilities.length).fill(-1) },
    roadNet: netOfRoad,
  };
  // 1) 设施 → 网络 + 容量
  const bud = city.budget || null;
  const budPower = budgetEffect(bud ? bud.power : 1), budWater = budgetEffect(bud ? bud.water : 1);
  for (let k = 0; k < city.facilities.length; k++) {
    const f = city.facilities[k];
    const def = FAC_DEF[f.type];
    if (!def) continue;
    const kind = def.cov === 'power' ? 'power' : def.cov === 'water' ? 'water' : null;
    if (!kind) continue;
    if (!facilityConnected(city, f)) continue;
    const acc = utilityAccessCell(city, f);
    if (acc < 0) continue;
    const n = comp[acc];
    if (n < 0) continue;
    res[kind].netOfFac[k] = n;
    res[kind].capOf[n] += facStat(def, facLvOf(f)).capacity;
  }
  for (let n = 0; n < count; n++) {
    if (res.power.capOf[n] > 0) res.power.capOf[n] *= budPower;
    if (res.water.capOf[n] > 0) res.water.capOf[n] *= budWater;
  }
  // 2) 建筑 → 网络 + 需求（按「活跃建筑」聚合：每个建筑锚点归属它临街的道路网络）
  const actList = city._activeBld, actN = city._activeBldN || 0;
  // 每个网络的居民 / 岗位
  const popOf = (res.popOf || (res.popOf = new Float32Array(count)));
  const jobsOf = (res.jobsOf || (res.jobsOf = new Float32Array(count)));
  popOf.fill(0); jobsOf.fill(0);
  if (actList && actN) {
    for (let k = 0; k < actN; k++) {
      const a = actList[k];
      if (city.bldLvl[a] === 0) continue;
      const road = zoneAccessRoad(city, a);
      if (road < 0) continue;
      const n = comp[road];
      if (n < 0) continue;
      if (city.zone[a] === 1) popOf[n] += city.dwellers[a];
      else jobsOf[n] += city.jobsC[a] + city.jobsI[a];
    }
  }
  // 网络需求 / 效率（与 _computeUtilityEff 同一公式，含政策系数；这样 _rebuildCoverage 之后面板/视图立即有效）
  const pfx = city._polFx || { powerDem: 1 };
  for (let n = 0; n < count; n++) {
    res.power.demOf[n] = (popOf[n] * 0.35 + jobsOf[n] * 0.45) * pfx.powerDem;
    res.water.demOf[n] = popOf[n] * 1.0 + jobsOf[n] * 0.7;
  }
  for (let n = 0; n < count; n++) {
    for (const kind of ['power', 'water']) {
      const s = res[kind].capOf[n], d = res[kind].demOf[n];
      res[kind].effOf[n] = d <= 0.001 ? 1 : s <= 0 ? 0 : Math.min(1, s / d);
    }
  }
  // 3) 网络覆盖：网络有容量 → 其道路格与所有「临道路的分区格所属模拟格」标 1
  //    实现：对携带管网的道路格 i，若它所在网络容>0 → cov[i]=1；并给其 4 邻域的非道路模拟格标 1（临街地块）
  for (const kind of ['power', 'water']) {
    const cov = res[kind].cov;
    const capOf = res[kind].capOf;
    const ML = city.ownedMapList || null;
    const visit = (i) => {
      if (!roadCarriesNetwork(city, i)) return;
      const n = comp[i];
      if (n < 0 || !(capOf[n] > 0)) return;
      cov[i] = 1;
      const x = i % GRID, y = (i / GRID) | 0;
      if (x > 0 && !city.road[i - 1]) cov[i - 1] = 1;
      if (x < GRID - 1 && !city.road[i + 1]) cov[i + 1] = 1;
      if (y > 0 && !city.road[i - GRID]) cov[i - GRID] = 1;
      if (y < GRID - 1 && !city.road[i + GRID]) cov[i + GRID] = 1;
    };
    if (ML) { for (let k = 0; k < ML.length; k++) visit(ML[k]); }
    else for (let i = 0; i < N; i++) visit(i);
    // 设施自身占地格也算被覆盖（设施连着自己的网络）
    for (let k = 0; k < city.facilities.length; k++) {
      const f = city.facilities[k];
      const def = FAC_DEF[f.type];
      if (!def || def.cov !== kind) continue;
      const n = res[kind].netOfFac[k];
      if (n < 0 || !(capOf[n] > 0)) continue;
      const sz = def.size || 1;
      for (let dy = 0; dy < sz; dy++) for (let dx = 0; dx < sz; dx++) {
        const i = (f.y + dy) * GRID + (f.x + dx);
        if (i >= 0 && i < N) cov[i] = 1;
      }
    }
  }
  res.totalPowerCap = 0; res.totalPowerDem = 0;
  res.totalWaterCap = 0; res.totalWaterDem = 0;
  for (let n = 0; n < count; n++) {
    res.totalPowerCap += res.power.capOf[n]; res.totalPowerDem += res.power.demOf[n];
    res.totalWaterCap += res.water.capOf[n]; res.totalWaterDem += res.water.demOf[n];
  }
  return res;
}

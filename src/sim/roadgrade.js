// 道路纵断面（纵坡）与隧道：把路网压成连续可行驶的坡道，并让地形配合削填
// ---------------------------------------------------------------------------
// 背景：此前道路只是「每格一块水平平板、按 hgt 贴地」，遇到坡地会出两个问题：
//   ① 相邻格的平板高度突变 → 路面断开成一串台阶/悬空板；
//   ② 平板在格内是水平的，只有格心贴地 → 斜插进山坡里，路面与车道线被地形埋掉。
// 现在的规则（参考《城市：天际线》的修路）：
//   1) 每条道路有一条**连续的路面高程**（roadDeck[i]，世界单位）。相邻两格高差不得超过
//      GRADE.maxGrade（≈12.5% 纵坡）—— 超过时自动**削方/填方**：削低山坡、垫高低处，
//      地形（hgt）跟着路基改，路面永远露出来。
//   2) 削填只影响路基走廊：路格本身压到设计线，两侧按 GRADE.cutPad / fillPad 横向放坡
//      过渡回原地形（放坡斜率 ≤ GRADE.sideSlope）。每格削填量记在 roadCutFill[]（>0 削方，<0 填方）。
//   3) 若某格山体高出设计路面超过 GRADE.cutMax（挖方太深、削不动）→ 该格改为**隧道**
//      （roadTunnel=1）：山体不动，路面埋在山体下，两端洞口衔接；隧道格不参与削填。
//
// 算法：纵断面 = 带硬约束的最小二乘（POCS 投影）：
//   y 初值 = 自然地形；每轮 (a) 向自然地形松弛、(b) 把相邻两格高差投影到 ±maxGrade 内；
//   收敛后得到「尽量贴地、又满足纵坡上限」的连续曲线。再做削填/隧道判定并写回地形。
// 幂等：_gradeNat 记录每次计算前的自然地形、_gradeDelta 记录本次削填量；
//   下次重算时先把上次改动还原（仅当 hgt 仍是改过的值，避免覆盖外部直接改写），再从自然地形重算。
// 纯逻辑（不依赖 THREE / DOM），可在 Node 中直接测试。

import { GRID, N, GRADE } from './constants.js';

/** 该格是否参与纵断面（地面道路，含轨道；高架路有自己的高度，不参与） */
export function gradeCell(city, i) {
  const t = city.road[i];
  if (!t) return false;
  if (city.roadElev && city.roadElev[i]) return false; // 高架另算
  return true;
}

/** 把上次削填量减回去，还原自然地形（hgt = 自然地形） */
export function ungradeRoads(city) {
  const delta = city._gradeDelta;
  const nat = city._gradeNat;
  if (!delta || !nat) return;
  const L = city.ownedMapList || [];
  for (let k = 0; k < L.length; k++) {
    const i = L[k];
    const d = delta[i];
    if (d === 0) continue;
    const cur = city.hgt[i];
    const expect = nat[i] + d;
    // 仅当 hgt 仍是我们改过的值才还原；若被外部直接改写（如测试/地形工具），以当前值为新自然地形
    if (Math.abs(cur - expect) < 1e-3) city.hgt[i] = nat[i];
    delta[i] = 0;
  }
}

/**
 * 重算全路网纵断面并削填地形（写入 roadDeck / roadTunnel / roadCutFill，修改 hgt）。
 * 调用时机：路网 / 地形 / 高架变化后（City._rebuildRoadMasks 末尾、terrainEdit 后、读档后）。
 */
export function buildRoadGrade(city) {
  const delta = city._gradeDelta || (city._gradeDelta = new Float32Array(N));
  const nat = city._gradeNat || (city._gradeNat = new Float32Array(N));
  const L = city.ownedMapList || [];
  // 1) 还原上次削填 → 取自然地形快照
  ungradeRoads(city);
  for (let k = 0; k < L.length; k++) nat[L[k]] = city.hgt[L[k]];

  // 2) 收集参与格（地面道路/轨道）
  const idx = city._gradeIdx || (city._gradeIdx = new Int32Array(N).fill(-1));
  const cells = [];
  for (let k = 0; k < L.length; k++) idx[L[k]] = -1;
  for (let k = 0; k < L.length; k++) {
    const i = L[k];
    if (!city._mapOwned(i) || !gradeCell(city, i)) continue;
    idx[i] = cells.length;
    cells.push(i);
  }
  const n = cells.length;
  const wet = (i) => city.terrain[i] === 2; // 水域不削填（水上只能高架）

  // 3) 纵断面 POCS：松弛向自然地形 + 坡度硬约束投影
  const y = city._gradeY || (city._gradeY = new Float32Array(N));
  for (let k = 0; k < n; k++) y[k] = nat[cells[k]];
  const adj = city._gradeAdj || (city._gradeAdj = []);
  adj.length = 0;
  for (let k = 0; k < n; k++) adj.push(null);
  for (let k = 0; k < n; k++) {
    const i = cells[k];
    const x = i % GRID, yy = (i / GRID) | 0;
    let list = null;
    if (x > 0 && idx[i - 1] >= 0) (list || (adj[k] = [])).push(idx[i - 1]);
    if (x < GRID - 1 && idx[i + 1] >= 0) (list || (adj[k] = [])).push(idx[i + 1]);
    if (yy > 0 && idx[i - GRID] >= 0) (list || (adj[k] = [])).push(idx[i - GRID]);
    if (yy < GRID - 1 && idx[i + GRID] >= 0) (list || (adj[k] = [])).push(idx[i + GRID]);
  }
  const G = GRADE.maxGrade;
  const relax = GRADE.relax;
  for (let it = 0; it < (GRADE.iters | 0); it++) {
    for (let k = 0; k < n; k++) {
      const i = cells[k];
      if (wet(i)) { y[k] = nat[i]; continue; }
      y[k] += relax * (nat[i] - y[k]);
    }
    for (let pass = 0; pass < 2; pass++) {
      for (let k = 0; k < n; k++) {
        const a = adj[k]; if (!a) continue;
        for (let q = 0; q < a.length; q++) {
          const j = a[q];
          const d = y[k] - y[j];
          if (d > G) y[k] = y[j] + G; else if (d < -G) y[k] = y[j] - G;
        }
      }
      for (let k = n - 1; k >= 0; k--) {
        const a = adj[k]; if (!a) continue;
        for (let q = 0; q < a.length; q++) {
          const j = a[q];
          const d = y[k] - y[j];
          if (d > G) y[k] = y[j] + G; else if (d < -G) y[k] = y[j] - G;
        }
      }
    }
  }

  // 4) 写回 roadDeck：逐格判隧道（挖方太深 → 不削山，改隧道）
  city.roadDeck.fill(-999);
  city.roadTunnel.fill(0);
  city.roadCutFill.fill(0);
  const tunnel = city.roadTunnel;
  for (let k = 0; k < n; k++) {
    const i = cells[k];
    const deck = y[k];
    city.roadDeck[i] = deck;
    const cut = nat[i] - deck; // >0：山体高出路面（要削）
    if (!wet(i) && cut > GRADE.cutMax) tunnel[i] = 1; // 隧道：山体保留
  }

  // 5) 削填影响范围：路格压到设计线；两侧按放坡过渡回原地形（取最近路格的影响）
  const padC = GRADE.cutPad, padF = GRADE.fillPad, sideSlope = GRADE.sideSlope;
  const padDist = city._gradePadX || (city._gradePadX = new Float32Array(N));
  const padDelta = city._gradePadD || (city._gradePadD = new Float32Array(N));
  for (let k = 0; k < L.length; k++) { padDist[L[k]] = 1e9; padDelta[L[k]] = 0; }
  for (let k = 0; k < n; k++) {
    const i = cells[k];
    if (tunnel[i]) continue;
    const deck = y[k];
    const cut = nat[i] - deck;
    if (Math.abs(cut) < 1e-4) continue;
    city.roadCutFill[i] = cut;
    const cx = i % GRID, cy = (i / GRID) | 0;
    const pad = cut > 0 ? padC : padF;
    const R = Math.max(1, Math.ceil(pad));
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        if (!dx && !dy) continue;
        const d = Math.hypot(dx, dy);
        if (d > pad) continue;
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
        const j = ny * GRID + nx;
        if (!city._mapOwned(j)) continue;
        if (idx[j] >= 0) continue; // 路格由设计线直接决定
        if (d < padDist[j]) {
          padDist[j] = d;
          const w = 1 - d / pad; // 0..1：离路越远影响越小
          const maxDelta = sideSlope * d;
          let dlt = (deck - nat[i]) * w;
          if (dlt > maxDelta) dlt = maxDelta; else if (dlt < -maxDelta) dlt = -maxDelta;
          padDelta[j] = dlt;
        }
      }
    }
  }
  // 6) 应用：路格 → 设计线（不低于 0.05，避免被削成水面）；放坡格 → 自然地形 + 放坡量
  for (let k = 0; k < n; k++) {
    const i = cells[k];
    if (tunnel[i]) continue;
    const deck = y[k];
    if (Math.abs(deck - nat[i]) < 1e-4) continue;
    const nh = Math.max(0.05, Math.min(22, deck));
    city.hgt[i] = nh;
    delta[i] += nh - nat[i];
  }
  for (let k = 0; k < L.length; k++) {
    const j = L[k];
    if (padDist[j] >= 1e9) continue;
    const dlt = padDelta[j];
    if (Math.abs(dlt) < 1e-4) continue;
    const nh = Math.max(0.05, Math.min(22, nat[j] + dlt));
    city.hgt[j] = nh;
    delta[j] += nh - nat[j];
  }
  for (let k = 0; k < L.length; k++) { padDist[L[k]] = 1e9; padDelta[L[k]] = 0; }
  // 7) 签名（纵断面 + 隧道）
  let sig = 0;
  for (let k = 0; k < n; k++) {
    const i = cells[k];
    sig = (sig * 31 + i * 7 + Math.round(y[k] * 100) + tunnel[i] * 3) | 0;
  }
  city.roadGradeSig = sig;
}

/** 某格的路面顶高度（世界单位）：高架 = 地形 + 高架高度；地面路 = roadDeck；非道路 = 地形高度 */
export function roadDeckAt(city, i) {
  if (!city.road[i]) return city.hgt[i] || 0;
  const elev = city.roadElev ? (city.roadElev[i] | 0) : 0;
  if (elev) return (city.hgt[i] || 0) + elev * 3.0;
  if (city.roadDeck && city.roadDeck[i] > -900) return city.roadDeck[i];
  return city.hgt[i] || 0;
}

/** 某格是不是隧道 */
export function isTunnel(city, i) { return !!(city.roadTunnel && city.roadTunnel[i]); }

/** 隧道格数（统计/界面用） */
export function tunnelCount(city) {
  let n = 0;
  const L = city.ownedMapList || [];
  for (let k = 0; k < L.length; k++) if (city.roadTunnel[L[k]]) n++;
  return n;
}

/** 某格削填量（>0 削方 / <0 填方） */
export function cutFillAt(city, i) { return city.roadCutFill ? (city.roadCutFill[i] || 0) : 0; }

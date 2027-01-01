// 道路纵断面（纵坡）与隧道：把路网压成连续可行驶的坡道，并让地形配合削填
// ---------------------------------------------------------------------------
// 背景：道路只是「每格一块平板、按 hgt 贴地」，遇到坡地会出两个问题：
//   ① 相邻格的平板高度突变 → 路面断开成一串台阶/悬空板；
//   ② 路格比周围地形低/高却被山坡斜插进来 → 路面与车道线被地形埋掉。
// 现在的规则（参考《城市：天际线》的修路）：
//   1) 每条道路有一条**连续的路面设计高程**（roadDeck[i]，世界单位）。
//      求解 = 带硬约束的平滑最小二乘（POCS 投影）：
//        每轮 (a) 沿路网做拉普拉斯平滑（把自然地形的小起伏抹成顺直坡道，避免锯齿/尖峰坡）
//             (b) 向自然地形松弛（尽量贴地）
//             (c) 相邻两格高差投影到 ±GRADE.maxGrade（≈12.5% 纵坡上限）
//      平滑这一步很关键：没有它时，路面会跟着每一格地形噪声抖动，坡顶变成尖峰，
//      削填只在峰顶那一格发生、周边山体照样高过路面 → 看着还是把路埋了。
//   2) 路基（削填）：
//        · 路格本身压到设计高程（hgt = deck）；
//        · 路肩环（与路格 8 邻接的一圈，GRADE.shoulder 宽）也整平到设计高程 ——
//          形成路基平台，地形网格在线格附近不会因山坡而抬高；
//        · 再向外按边坡坡度（≤ GRADE.sideSlope）逐步过渡回自然地形（band 圈内）；
//      每格削填量记在 roadCutFill[]（>0 削方，<0 填方）。
//   3) 若某格山体高出设计路面超过 GRADE.cutMax（挖方太深、削不动）→ 该格改为**隧道**
//      （roadTunnel=1）：山体不动，路面埋在山体下，两端洞口衔接；隧道格不参与削填/路肩。
// 幂等：_gradeNat 记录自然地形快照、_gradeDelta 记录本次削填量；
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

  // 2) 收集参与格（地面道路/轨道；水域不参与——水上只能高架）
  const idx = city._gradeIdx || (city._gradeIdx = new Int32Array(N).fill(-1));
  const cells = [];
  for (let k = 0; k < L.length; k++) idx[L[k]] = -1;
  for (let k = 0; k < L.length; k++) {
    const i = L[k];
    if (!city._mapOwned(i) || !gradeCell(city, i)) continue;
    if (city.terrain[i] === 2) continue; // 水域：保持自然，不参与纵断面
    idx[i] = cells.length;
    cells.push(i);
  }
  const n = cells.length;
  city.roadDeck.fill(-999);
  city.roadTunnel.fill(0);
  city.roadCutFill.fill(0);
  if (n === 0) { city.roadGradeSig = 0; return; }

  // 3) 纵断面 POCS：拉普拉斯平滑 + 向自然地形松弛 + 纵坡硬约束投影
  //    邻接只走 4 邻（上下左右）的路格 —— 沿道路方向平滑，路口/网格交会处自然过渡
  const adj = city._gradeAdj || (city._gradeAdj = []);
  adj.length = 0;
  for (let k = 0; k < n; k++) {
    const i = cells[k];
    const x = i % GRID, y = (i / GRID) | 0;
    let a = null;
    if (x > 0 && idx[i - 1] >= 0) (a || (a = [])).push(idx[i - 1]);
    if (x < GRID - 1 && idx[i + 1] >= 0) (a || (a = [])).push(idx[i + 1]);
    if (y > 0 && idx[i - GRID] >= 0) (a || (a = [])).push(idx[i - GRID]);
    if (y < GRID - 1 && idx[i + GRID] >= 0) (a || (a = [])).push(idx[i + GRID]);
    adj.push(a);
  }
  const y = city._gradeY || (city._gradeY = new Float32Array(N));
  const z = city._gradeZ || (city._gradeZ = new Float32Array(N));
  for (let k = 0; k < n; k++) y[k] = nat[cells[k]];
  const G = GRADE.maxGrade;
  const relax = GRADE.relax;
  const smooth = GRADE.smooth;
  for (let it = 0; it < (GRADE.iters | 0); it++) {
    // (a) 平滑：向邻格均值靠拢（抹平逐格地形噪声，坡道顺直、不出现尖峰）
    if (smooth > 0) {
      for (let k = 0; k < n; k++) {
        const a = adj[k];
        if (!a) { z[k] = y[k]; continue; }
        let s = 0;
        for (let q = 0; q < a.length; q++) s += y[a[q]];
        z[k] = y[k] + smooth * (s / a.length - y[k]);
      }
      for (let k = 0; k < n; k++) y[k] = z[k];
    }
    // (b) 向自然地形松弛（尽量贴地：高则削、低则填）
    for (let k = 0; k < n; k++) y[k] += relax * (nat[cells[k]] - y[k]);
    // (c) 纵坡硬约束：相邻高差 ≤ G（双扫：正向 + 反向）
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
  const tunnel = city.roadTunnel;
  for (let k = 0; k < n; k++) {
    const i = cells[k];
    const deck = y[k];
    city.roadDeck[i] = deck;
    if (nat[i] - deck > GRADE.cutMax) tunnel[i] = 1; // 隧道：山体保留
  }
  // 隧道段合并：隧道格旁边若挖方仍较深（> tunnelMinCut），单独留一段「贴着隧道的深路堑」会很怪
  //   → 沿路网的隧道格向外扩散，把连续深挖格并入隧道段（挖方 > tunnelMinCut 才并入）
  if (GRADE.tunnelMinCut > 0) {
    const q2 = city._gradeQ2 || (city._gradeQ2 = new Int32Array(n));
    let qh2 = 0, qt2 = 0;
    for (let k = 0; k < n; k++) if (tunnel[cells[k]]) q2[qt2++] = k;
    while (qh2 < qt2) {
      const k = q2[qh2++];
      const a = adj[k]; if (!a) continue;
      for (let q = 0; q < a.length; q++) {
        const j = a[q];
        if (tunnel[cells[j]]) continue;
        if (nat[cells[j]] - y[j] <= GRADE.tunnelMinCut) continue;
        tunnel[cells[j]] = 1;
        q2[qt2++] = j;
      }
    }
  }

  // 5) 削填：
  //    (a) 非隧道路格：地形压到设计线（hgt = deck）；
  //    (b) 以所有非隧道路格为源做 8 邻 BFS（环距 d = 离最近路格的格数）：
  //        d ≤ shoulder → 路基平台（hgt = 该路格设计高程，保证地形网格在路面范围内不会高于路面）；
  //        shoulder < d ≤ band → 按边坡限坡过渡：hgt = clamp(自然地形, D - sideSlope*(d-shoulder), D + sideSlope*(d-shoulder))；
  //        超出 band → 保持自然地形。
  for (let k = 0; k < n; k++) {
    const i = cells[k];
    if (tunnel[i]) continue; // 隧道格：山体保留
    city.roadCutFill[i] = nat[i] - y[k];
    const nh = Math.max(0.05, Math.min(22, y[k]));
    city.hgt[i] = nh;
    delta[i] += nh - nat[i];
  }
  const padDist = city._gradePadX || (city._gradePadX = new Int16Array(N));
  const padBase = city._gradePadB || (city._gradePadB = new Float32Array(N));
  const band = Math.max(0, GRADE.band | 0);
  const shoulder = GRADE.shoulder;
  const maxRing = Math.max(shoulder + band, 1);
  const q = city._gradeQ || (city._gradeQ = new Int32Array(L.length + 1));
  let qh = 0, qt = 0;
  for (let k = 0; k < L.length; k++) padDist[L[k]] = 999;
  for (let k = 0; k < n; k++) {
    const i = cells[k];
    if (tunnel[i]) continue;
    if (padDist[i] === 0) continue;
    padDist[i] = 0;
    padBase[i] = y[k];
    if (qt < q.length) q[qt++] = i;
  }
  while (qh < qt) {
    const u = q[qh++];
    const du = padDist[u];
    if (du >= maxRing) continue;
    const ux = u % GRID, uy = (u / GRID) | 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = ux + dx, ny = uy + dy;
        if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
        const j = ny * GRID + nx;
        if (!city._mapOwned(j)) continue;
        if (padDist[j] <= du + 1) continue;
        padDist[j] = du + 1;
        padBase[j] = padBase[u];
        if (qt < q.length) q[qt++] = j;
      }
    }
  }
  const sideSlope = GRADE.sideSlope;
  // 平台/边坡基准高度 D：路格附近取「邻域内非隧道路格设计高程的最小值」。
  //   地形网格用顶点插值（格心高度 ≈ 周边 3×3 格加权平均），若路肩取最近那一格的 deck，
  //   在坡道上方一侧（邻格 deck 更高）平均后仍可能高过本格路面 → 还是会把路埋住。
  //   取邻域最小 deck 作为基准，能保证任何坡段的路面都不会被平滑后的地形盖住；
  //   外侧边坡再沿用这个基准（逐圈传递），避免出现台阶。
  const R = Math.max(1, shoulder | 0);
  const nearMinDeck = (ux, uy) => {
    let mn = Infinity;
    for (let dy = -R; dy <= R; dy++) {
      const ny = uy + dy; if (ny < 0 || ny >= GRID) continue;
      for (let dx = -R; dx <= R; dx++) {
        const nx = ux + dx; if (nx < 0 || nx >= GRID) continue;
        const j = ny * GRID + nx;
        if (idx[j] >= 0 && !tunnel[j]) { const dk = city.roadDeck[j]; if (dk < mn) mn = dk; }
      }
    }
    return mn;
  };
  // 第一遍：d ≤ shoulder 的平台格，基准 = 邻域最小 deck
  const bandD = city._gradeBandD || (city._gradeBandD = new Float32Array(N));
  for (let k = 0; k < L.length; k++) bandD[L[k]] = 0;
  for (let t = 0; t < qt; t++) {
    const j = q[t];
    const d = padDist[j];
    if (d === 0) continue;
    if (d <= shoulder && !(city.road[j] && tunnel[j]) && city.terrain[j] !== 2) {
      const mn = nearMinDeck(j % GRID, (j / GRID) | 0);
      if (mn < Infinity) padBase[j] = mn;
      bandD[j] = 1;
    }
  }
  // 第二遍：外侧圈沿用内圈的基准（BFS 顺序保证内圈先处理）
  for (let t = 0; t < qt; t++) {
    const j = q[t];
    const d = padDist[j];
    if (d <= shoulder || d > shoulder + band) continue;
    if (city.road[j] && tunnel[j]) continue;
    if (city.terrain[j] === 2) continue;
    if (bandD[j]) continue;
    const ux = j % GRID, uy = (j / GRID) | 0;
    let best = padBase[j];
    let found = false;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = ux + dx, ny = uy + dy;
      if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
      const v = ny * GRID + nx;
      if (padDist[v] === d - 1) { if (!found || padBase[v] < best) { best = padBase[v]; found = true; } }
    }
    padBase[j] = best;
    bandD[j] = 1;
  }
  for (let t = 0; t < qt; t++) {
    const j = q[t];
    const d = padDist[j];
    if (d === 0) continue;
    if (d > shoulder + band) continue;
    if (city.road[j] && tunnel[j]) continue; // 别把隧道格（山体）削掉
    if (city.terrain[j] === 2) continue;      // 水域不动
    const D = padBase[j];
    let nh;
    if (d <= shoulder) {
      nh = D; // 路基平台（基准 = 邻域最低设计高程）
    } else {
      const a = sideSlope * (d - shoulder);
      nh = Math.max(D - a, Math.min(D + a, nat[j]));
    }
    nh = Math.max(0.05, Math.min(22, nh));
    if (Math.abs(nh - nat[j]) < 1e-4) continue;
    city.hgt[j] = nh;
    delta[j] += nh - nat[j];
  }

  // 6) 签名（纵断面 + 隧道）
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

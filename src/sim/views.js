// 信息视图注册表（参考《城市：天际线 2》的 Info Views）
// 纯数据 + 纯函数：不依赖 DOM / Three.js。
//   - WorldView 用 view.sample(city, i, out) 生成 48×48 热力图纹理
//   - UIManager 用 name / icon / hint / stops / stats 生成切换按钮、图例与摘要
//   - Node 单元测试可直接调用 sample / stats 验证
import { N, GRID, ZGRID, ZN, Z_R, Z_C, Z_I, COV_KEYS, COV_UNIT } from './constants.js';

const S = (hex) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const pct = (v) => Math.round(v * 100) + '%';
const num = (v) => Math.round(v).toLocaleString('en-US');
// 视图采样按模拟格（GRID×GRID）；分区是 ZGRID×ZGRID 细格、建筑锚点是分区格 → 统一用模拟格聚合辅助
const isDev = (c, i) => c.zoneAtMap(i) !== 0 || c._mapHasBld(i);
// 兜底：无已拥有列表时遍历全部模拟格
function ownAll(c) { const a = []; for (let i = 0; i < N; i++) a.push(i); return a; }
// 模拟格内所有建筑锚点（2×2 分区格）上的居民合计
function mapPop(c, i) {
  let n = 0;
  const mx = i % GRID, my = (i / GRID) | 0;
  for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) {
    const a = (my * 2 + qy) * ZGRID + (mx * 2 + qx);
    if (c.bldLvl[a] > 0 && c.zone[a] === Z_R) n += c.dwellers[a];
  }
  return n;
}

/** 把 [[t,'#hex'], ...] 预编译为 [[t,[r,g,b]], ...] */
const compile = (stops) => stops.map(([t, hex]) => [t, S(hex)]);

/** 在色带上取色（写入 out 的 r/g/b，0..255） */
function ramp(stops, t, out) {
  const x = clamp01(t);
  let a = stops[0], b = stops[stops.length - 1];
  for (let k = 0; k < stops.length - 1; k++) {
    if (x <= stops[k + 1][0]) { a = stops[k]; b = stops[k + 1]; break; }
  }
  const u = b[0] === a[0] ? 0 : (x - a[0]) / (b[0] - a[0]);
  out[0] = a[1][0] + (b[1][0] - a[1][0]) * u;
  out[1] = a[1][1] + (b[1][1] - a[1][1]) * u;
  out[2] = a[1][2] + (b[1][2] - a[1][2]) * u;
  return out;
}

/** 生成 CSS 线性渐变（给图例色带用） */
export function cssGradient(v) {
  if (!v || !v.stops || v.stops.length < 2) return 'none';
  return 'linear-gradient(90deg, ' + v.stops.map(([t, hex]) => `${hex} ${Math.round(t * 100)}%`).join(', ') + ')';
}

const COL = {
  traffic: compile([[0, '#2ecc71'], [0.45, '#f1c40f'], [0.75, '#e67e22'], [1, '#c0392b']]),
  water: compile([[0, '#bfe0ff'], [0.5, '#5aa9ff'], [1, '#1d5fd0']]),
  power: compile([[0, '#fff3b0'], [0.5, '#ffd23f'], [1, '#f59f00']]),
  garbage: compile([[0, '#f0e4c8'], [0.5, '#c9a15a'], [1, '#7a5416']]),
  health: compile([[0, '#ffe3e3'], [0.5, '#ff8a8a'], [1, '#c92a2a']]),
  police: compile([[0, '#dcd6ff'], [0.5, '#8b7cf6'], [1, '#3b2fa8']]),
  fire: compile([[0, '#ffe8cc'], [0.5, '#ff922b'], [1, '#d9480f']]),
  school: compile([[0, '#f0fdd0'], [0.5, '#a3e635'], [1, '#4d7c0f']]),
  leisure: compile([[0, '#d6f5dd'], [0.5, '#4ade80'], [1, '#15803d']]),
  pollution: compile([[0, '#f6efb0'], [0.25, '#f3d24d'], [0.5, '#f08c00'], [0.75, '#b0338f'], [1, '#5b1a6b']]),
  noise: compile([[0, '#e6f7f1'], [0.3, '#f6e05e'], [0.55, '#f59f00'], [0.78, '#e8590c'], [1, '#b0206f']]),
  land: compile([[0, '#f2d19e'], [0.5, '#acb7b7'], [1, '#669ed1']]),
  population: compile([[0, '#eef9ea'], [0.35, '#a8e09b'], [0.7, '#3f9e46'], [1, '#175e24']]),
  happiness: compile([[0, '#e03131'], [0.35, '#f59f00'], [0.65, '#94d82d'], [1, '#2f9e44']]),
  service: compile([[0, '#e05252'], [0.5, '#f0c05a'], [1, '#3fb56b']]),
  tourism: compile([[0, '#e8e0d0'], [0.35, '#f2c14e'], [0.7, '#f08c00'], [1, '#c2410c']]),
};

const ramp01 = (stops, t, out) => { ramp(stops, t, out); out[0] /= 255; out[1] /= 255; out[2] /= 255; return out; };

// 覆盖类视图的公共统计：已建/规划区中「有覆盖」的比例与平均强度
function coverageStats(c, keys, weight) {
  let built = 0, hit = 0, sum = 0;
  const LL = c.ownedMapList || ownAll(c);
  for (let kk = 0; kk < LL.length; kk++) {
    const i = LL[kk];
    if (!isDev(c, i)) continue;
    built++;
    let t = 0;
    if (weight) { for (let k = 0; k < keys.length; k++) t += weight[k] * c.cov[keys[k]][i]; }
    else { for (const k of keys) t = Math.max(t, c.cov[k][i] * (c.util[k] ? c.util[k].eff : 1)); }
    t = clamp01(t);
    if (t > 0.05) hit++;
    sum += t;
  }
  return built
    ? [['覆盖率', pct(hit / built)], ['平均强度', pct(sum / built)]]
    : [['覆盖率', '—'], ['平均强度', '—']];
}

// ---------------------------------------------------------------------------
// 基础
// ---------------------------------------------------------------------------
const noneView = {
  key: 'none', group: 'base', name: '白模', short: '白模', icon: '模', color: '#9aa6b4',
  hint: '白模视图：灰白体块 + 分区底图，用来观察规划、路网与天际线。',
  rings: [], stats: null,
};

const zoneView = {
  key: 'zone', group: 'base', name: '分区', short: '分区', icon: '区', color: '#5ab552',
  hint: '地面颜色代表规划用途：绿 = 住宅，蓝 = 商业，黄 = 工业；建筑体块保持灰白。',
  rings: [],
  stats(c) {
    let r = 0, cm = 0, ind = 0, bld = 0;
    for (let i = 0; i < c.zone.length; i++) {
      const z = c.zone[i];
      if (z === Z_R) r++; else if (z === Z_C) cm++; else if (z === Z_I) ind++;
      if (c.bldLvl[i] > 0) bld++;
    }
    return [['住宅区', r + ' 格'], ['商业区', cm + ' 格'], ['工业区', ind + ' 格'], ['已建建筑', bld + ' 栋']];
  },
};

// ---------------------------------------------------------------------------
// 交通
// ---------------------------------------------------------------------------
const trafficView = {
  key: 'traffic', group: 'traffic', name: '交通拥堵', short: '拥堵', icon: '车', color: '#e67e22',
  hint: '道路颜色 = 饱和度（日流量 ÷ 容量，单位 次/天）：绿 → 黄 → 橙 → 红，越红越堵；其余地面保持素色。',
  lo: '畅通', hi: '拥堵',
  stops: [[0, '#2ecc71'], [0.45, '#f1c40f'], [0.75, '#e67e22'], [1, '#c0392b']],
  rings: [],
  sample(c, i, out) {
    if (!c.road[i]) return null;
    const cg = c.congestion[i] || 0;
    ramp(COL.traffic, cg / 1.15, out);
    out[3] = 255;
    return out;
  },
  stats(c) {
    let n = 0, sum = 0, max = 0, jam = 0, flow = 0, wsum = 0;
        const LL = c.ownedMapList || ownAll(c);
    for (let kk = 0; kk < LL.length; kk++) {
      const i = LL[kk];
      if (!c.road[i]) continue;
      const cg = c.congestion[i] || 0;
      n++; sum += cg; if (cg > max) max = cg; if (cg >= 0.8) jam++;
      const f = c.trafficMod[i] || 0;
      flow += f; wsum += f * cg;
    }
    const avg = flow > 1 ? wsum / flow : (n ? sum / n : 0);
    return [
      ['平均饱和度', n ? pct(avg) : '—'],
      ['最堵路段', n ? pct(max) : '—'],
      ['拥堵道路 ≥80%', jam + ' 格'],
      ['隧道 / 削填', (c.tunnelCount ? c.tunnelCount() : 0) + ' 格 / ' + (() => { let k = 0; const L = c.ownedMapList || ownAll(c); for (let q = 0; q < L.length; q++) { const i = L[q]; if (c.road[i] && Math.abs(c.roadCutFill ? c.roadCutFill[i] || 0 : 0) > 0.05 && !(c.roadTunnel && c.roadTunnel[i])) k++; } return k; })() + ' 格'],
      ['平均通勤', c._last && c._last.trips > 1 ? c._last.avgTime.toFixed(1) + ' 分钟' : '—'],
    ];
  },
};

// ---------------------------------------------------------------------------
// 交通（公共交通 / 物流）
// ---------------------------------------------------------------------------
const transitView = {
  key: 'transit', group: 'traffic', name: '公共交通', short: '公交', icon: '交', color: '#0ea5e9',
  hint: '紫 = 地铁覆盖，橙 = 公交覆盖，蓝灰 = 铁路，青 = 航空，深青 = 水运；越深覆盖越强。',
  lo: '弱', hi: '强',
  stops: [[0, '#e0f2fe'], [0.5, '#38bdf8'], [1, '#0369a1']],
  rings: ['bus', 'metro', 'rail', 'air', 'sea'],
  sample(c, i, out) {
    if (c.terrain[i] === 2) return null;
    const cv = c.cov;
    let best = 0, col = null;
    const pick = (v, rgb) => { if (v > best + 0.02) { best = v; col = rgb; } };
    pick(cv.metro[i], [139, 92, 246]);
    pick(cv.rail[i], [71, 85, 105]);
    pick(cv.bus[i], [240, 140, 0]);
    pick(cv.air[i], [14, 165, 233]);
    pick(cv.sea[i], [8, 145, 178]);
    if (!col || best < 0.02) return null;
    out[0] = col[0]; out[1] = col[1]; out[2] = col[2];
    out[3] = 40 + 200 * Math.min(1, best * 1.1);
    return out;
  },
  stats(c) {
    const tr = c.transitInfo || {};
    const n0 = (v) => Math.round(v || 0);
    return [
      ['公共交通分担率', pct(tr.transitShare || 0)],
      ['公交 / 地铁 / 铁路', n0(tr.busRiders) + ' / ' + n0(tr.metroRiders) + ' / ' + n0(tr.railRiders) + ' 人次/天'],
      ['航班 / 货轮班次', n0(tr.airTrips) + ' / ' + n0(tr.shipTrips) + ' 班/天'],
      ['线路 / 轨道', (c.lines || []).length + ' / ' + (c.tracks || []).length + ' 条'],
      ['站点线路', (c.routes || []).length + ' 条（公交环线 / 地铁线 / 铁路线）'],
    ];
  },
};

// ---------------------------------------------------------------------------
// 管网（供水 / 电力 / 垃圾）：蓝色系等代表覆盖充足，橙色 = 覆盖但容量不足，红色 = 建成区缺覆盖
// ---------------------------------------------------------------------------
function makeUtilityView(o) {
  return {
    key: o.key, group: 'util', name: o.name, short: o.short, icon: o.icon, color: o.color,
    hint: o.hint, lo: o.lo, hi: o.hi, stops: o.stops, stopsC: o.stopsC, rings: o.rings || [],
    // 电 / 水（K2 管网）：携带管网的道路按所在网络的供电/供水状态着色（蓝色/黄色 = 有供给；橙色 = 有覆盖但容量不足；红色 = 未接入网络/没电）
    roadColor: (o.key === 'power' || o.key === 'water') ? ((c, i) => {
      const cv = c.cov[o.cov][i] || 0;
      if (cv <= 0.04) return [0.62, 0.64, 0.68]; // 无管网/未覆盖：中性灰
      let eff = 1;
      const un = c._utilNet;
      if (un) {
        const rn = un.roadNet;
        const n = rn[i];
        if (n >= 0) eff = un[o.key].effOf[n] === undefined ? 1 : un[o.key].effOf[n];
        if (n >= 0 && !(un[o.key].capOf[n] > 0)) eff = 0;
      }
      if (eff < 0.985) return [0.95, 0.63, 0.22]; // 覆盖但限供（橙）
      if (o.key === 'power') return [0.92, 0.78, 0.3];  // 电力：黄
      return [0.42, 0.66, 0.92];  // 供水：蓝
    }) : null,
    sample(c, i, out) {
      if (c.terrain[i] === 2) {
        if (!o.river) return null;
        out[0] = 59; out[1] = 130; out[2] = 246; out[3] = 150; // 河流（水源）
        return out;
      }
      const cv = c.cov[o.cov][i];
      const u = c.util[o.cov];
      // 电 / 水：按「该格所属管网」的独立效率判断限供（K2 局部瓶颈：某个网络容量不足只影响该网络）
      let eff = u ? u.eff : 1;
      if (o.key === 'power' || o.key === 'water') {
        const un = c._utilNet;
        if (un) {
          const rn = un.roadNet;
          let n = rn[i];
          if (n < 0) {
            const ix = i % GRID, iy = (i / GRID) | 0;
            if (ix > 0 && rn[i - 1] >= 0) n = rn[i - 1];
            else if (ix < GRID - 1 && rn[i + 1] >= 0) n = rn[i + 1];
            else if (iy > 0 && rn[i - GRID] >= 0) n = rn[i - GRID];
            else if (iy < GRID - 1 && rn[i + GRID] >= 0) n = rn[i + GRID];
          }
          if (n >= 0) eff = un[o.key].effOf[n] === undefined ? 1 : un[o.key].effOf[n];
          else eff = cv > 0.04 ? 1 : 0;
        }
      }
      if (cv > 0.04) {
        if (eff < 0.985) { out[0] = 244; out[1] = 162; out[2] = 58; out[3] = 220; return out; } // 覆盖但限供
        ramp(o.stopsC, cv, out);
        out[3] = 120 + 115 * cv;
        return out;
      }
      // 无覆盖：已规划/已建成格标红（缺服务），未开发陆地不着色
      if (isDev(c, i)) { out[0] = 214; out[1] = 69; out[2] = 69; out[3] = 205; return out; }
      return null;
    },
    stats(c) {
      const u = c.util[o.cov] || { sup: 0, dem: 0, eff: 1 };
      let built = 0, hit = 0, popUn = 0;
            const LL = c.ownedMapList || ownAll(c);
      const isNet = o.key === 'power' || o.key === 'water';
      for (let kk = 0; kk < LL.length; kk++) {
        const i = LL[kk];
        if (!isDev(c, i)) continue;
        // 电网 / 水网沿道路传输：未临街的规划格本来就长不出楼、不接网 → 不计入「建成区覆盖」分母
        if (isNet && !c._mapHasBld(i) && !(c.road[i] || c._adjRoadCell(i) >= 0)) continue;
        built++;
        if (c.cov[o.cov][i] > 0.04) hit++;
        else if (c.zoneAtMap(i) === Z_R) popUn += mapPop(c, i);
      }
      const gap = u.dem > 0.5 ? (u.sup <= 0 ? 100 : Math.round((1 - u.eff) * 100)) : 0;
      const unit = o.unit || COV_UNIT[o.cov] || '';
      const rows = [
        ['供给 / 需求', u.sup > 0 ? `${num(u.sup)} / ${num(u.dem)} ${unit}` : '无设施'],
        ['容量缺口', u.dem > 0.5 ? gap + '%' : '—'],
        ['建成区覆盖', built ? pct(hit / built) : '—'],
        ['未覆盖住宅人口', num(popUn) + ' 人'],
      ];
      // 电 / 水：管网连通分量（K2 沿道路联网）：几个网络、几个有供给、几个缺容量
      if ((o.key === 'power' || o.key === 'water') && c._utilNet) {
        const net = c._utilNet[o.key];
        const cnt = c._utilNet.count;
        let withCap = 0, lack = 0;
        for (let n = 0; n < cnt; n++) {
          if (net.capOf[n] > 0) withCap++;
          if (net.demOf[n] > net.capOf[n] + 0.001) lack++;
        }
        rows.push(['管网（沿道路）', `${cnt} 张网 · ${withCap} 张有供给${lack ? ` · ${lack} 张缺容量（局部限供）` : ''}`]);
      }
      return rows;
    },
  };
}

const waterView = makeUtilityView({
  key: 'water', name: '供水', short: '供水', icon: '水', color: '#3b82f6', cov: 'water', river: true, rings: [], stopsC: COL.water,
  hint: '水管沿道路铺设：蓝色 = 已接入水网（临街道路 + 紧邻地块）；橙色 = 覆盖但所在水网供水不足（限供）；红色 = 建成区未接入水网；亮蓝格为河流。把路修通、把水厂接上同一张路网即可联网；不同路网互不相连。供水以「吨/天」计。',
  lo: '未接入水网', hi: '供水充足',
  stops: [[0, '#bfe0ff'], [0.5, '#5aa9ff'], [1, '#1d5fd0']],
});
const powerView = makeUtilityView({
  key: 'power', name: '电力', short: '电力', icon: '电', color: '#f0b429', cov: 'power', river: false, rings: [], stopsC: COL.power,
  hint: '电缆沿道路铺设：黄色 = 已接入电网（临街道路 + 紧邻地块）；橙色 = 覆盖但所在电网容量不足（限电）；红色 = 建成区未接入电网。把路修通、把电厂接上同一张路网即可联网；不同路网互不相连。电力以「kW」计。',
  lo: '未接入电网', hi: '电力充足',
  stops: [[0, '#fff3b0'], [0.5, '#ffd23f'], [1, '#f59f00']],
});
const garbageView = makeUtilityView({
  key: 'garbage', name: '垃圾处理', short: '垃圾', icon: '垃', color: '#a1742c', cov: 'trash', river: false, rings: ['trash'], stopsC: COL.garbage,
  hint: '棕色 = 垃圾处理覆盖（越深越充足）；橙色 = 覆盖但处理能力不足；红色 = 建成区未覆盖。垃圾以「吨/天」计。',
  lo: '未覆盖', hi: '处理充足',
  stops: [[0, '#f0e4c8'], [0.5, '#c9a15a'], [1, '#7a5416']],
});

// ---------------------------------------------------------------------------
// 公共服务（覆盖类）
// ---------------------------------------------------------------------------
function makeCoverageView(o) {
  const keys = o.keys || [o.cov];
  const weight = o.weight || null;
  const tOf = (c, i) => {
    let t = 0;
    if (weight) { for (let k = 0; k < keys.length; k++) t += weight[k] * c.cov[keys[k]][i]; }
    else { for (const k of keys) t = Math.max(t, c.cov[k][i] * (c.util[k] ? c.util[k].eff : 1)); }
    return clamp01(t);
  };
  return {
    key: o.key, group: o.group || 'safety', name: o.name, short: o.short, icon: o.icon, color: o.color,
    hint: o.hint, lo: o.lo, hi: o.hi, stops: o.stops, stopsC: o.stopsC, rings: o.rings || keys,
    sample(c, i, out) {
      if (c.terrain[i] === 2) return null;
      const t = tOf(c, i);
      if (t < 0.02) return null;
      const g = Math.pow(t, 0.72); // 提亮低强度区域，让覆盖边缘也可见
      ramp(o.stopsC, Math.min(1, t * 1.12), out);
      out[3] = 40 + 215 * g;
      return out;
    },
    stats(c) { return coverageStats(c, keys, weight); },
  };
}

const healthView = makeCoverageView({
  key: 'health', name: '医疗覆盖', short: '医疗', icon: '医', color: '#e03131', cov: 'health', stopsC: COL.health,
  hint: '红色越深 = 医疗（小诊所 / 医院 / 大型医院）覆盖越充足；无色 = 无医疗覆盖。容量不足时按效率折算。',
  lo: '无覆盖', hi: '覆盖充足',
  stops: [[0, '#ffe3e3'], [0.5, '#ff8a8a'], [1, '#c92a2a']],
});
const policeView = makeCoverageView({
  key: 'police', name: '治安覆盖', short: '治安', icon: '警', color: '#6d5ce0', cov: 'police', stopsC: COL.police,
  hint: '紫蓝色越深 = 治安（派出所 / 警察局 / 公安局）覆盖越充足；无色 = 无治安覆盖。',
  lo: '无覆盖', hi: '覆盖充足',
  stops: [[0, '#dcd6ff'], [0.5, '#8b7cf6'], [1, '#3b2fa8']],
});
const fireView = makeCoverageView({
  key: 'fire', name: '消防覆盖', short: '消防', icon: '消', color: '#e8590c', cov: 'fire', stopsC: COL.fire,
  hint: '橙色越深 = 消防（社区消防站 / 消防站 / 消防总队）覆盖越充足；无色 = 无消防覆盖。',
  lo: '无覆盖', hi: '覆盖充足',
  stops: [[0, '#ffe8cc'], [0.5, '#ff922b'], [1, '#d9480f']],
});
const schoolView = makeCoverageView({
  key: 'school', name: '教育覆盖', short: '教育', icon: '教', color: '#65a30d', cov: 'school', stopsC: COL.school,
  hint: '黄绿色越深 = 基础教育（小学 / 中学）覆盖越充足；容量不足时按效率折算。',
  lo: '无覆盖', hi: '覆盖充足',
  stops: [[0, '#f0fdd0'], [0.5, '#a3e635'], [1, '#4d7c0f']],
});
const leisureView = makeCoverageView({
  key: 'leisure', name: '休闲绿化', short: '休闲', icon: '绿', color: '#16a34a', stopsC: COL.leisure,
  keys: ['park', 'leisure', 'edu'], weight: [0.85, 0.85, 0.5],
  hint: '绿色越深 = 公园 / 休闲 / 高教叠加后的生活品质越高（同类可叠加，封顶为 1）。',
  lo: '缺乏', hi: '宜居',
  stops: [[0, '#d6f5dd'], [0.5, '#4ade80'], [1, '#15803d']],
});

// ---------------------------------------------------------------------------
// 环境
// ---------------------------------------------------------------------------
const pollutionView = {
  key: 'pollution', group: 'env', name: '污染', short: '污染', icon: '污', color: '#b0338f',
  hint: '地面颜色 = 污染浓度（污染源扩散 + 净化后的吸入污染）：黄 → 橙 → 紫红 → 深紫，越深越严重。',
  lo: '清洁', hi: '重污染',
  stops: [[0, '#f6efb0'], [0.25, '#f3d24d'], [0.5, '#f08c00'], [0.75, '#b0338f'], [1, '#5b1a6b']],
  rings: ['power', 'trash', 'clean'],
  sample(c, i, out) {
    if (c.terrain[i] === 2) return null;
    const t = clamp01(Math.max(c.pollutionIn[i] * 1.15, c.pollution[i] / 100));
    if (t < 0.05) return null;
    ramp(COL.pollution, t, out);
    out[3] = Math.min(255, 30 + 225 * Math.pow(t, 0.85));
    return out;
  },
  stats(c) {
    let built = 0, sum = 0, popAff = 0, mx = 0;
        const LL = c.ownedMapList || ownAll(c);
    for (let kk = 0; kk < LL.length; kk++) {
      const i = LL[kk];
      if (c.pollution[i] > mx) mx = c.pollution[i];
      if (!isDev(c, i)) continue;
      built++;
      sum += c.pollutionIn[i];
      if (c.zoneAtMap(i) === Z_R && c.pollutionIn[i] > 0.25) popAff += mapPop(c, i);
    }
    return [
      ['平均吸入污染', built ? pct(sum / built) + '（指数）' : '—'],
      ['受影响居民', num(popAff) + ' 人'],
      ['最强污染源', Math.round(mx) + ' / 100（指数）'],
    ];
  },
};

const noiseView = {
  key: 'noise', group: 'env', name: '噪音', short: '噪音', icon: '噪', color: '#d6336c',
  hint: '地面颜色 = 噪声强度（道路等级/拥堵 + 工业建筑 + 设施噪声源）：青 → 黄 → 橙 → 紫红，越深越吵。',
  lo: '安静', hi: '嘈杂',
  stops: [[0, '#dff5ee'], [0.25, '#f6e05e'], [0.5, '#f59f00'], [0.78, '#e8590c'], [1, '#b0206f']],
  rings: ['power', 'trash', 'leisure'],
  /** 噪声视图下道路本身也按噪声着色（道路是主要噪声源，避免“路是灰的、旁边一圈黄”） */
  roadColor(c, i) {
    const t = clamp01(c.noise[i] / 0.7);
    const o = ramp01(COL.noise, t, [0, 0, 0]);
    return [o[0] * 0.92, o[1] * 0.92, o[2] * 0.92];
  },
  sample(c, i, out) {
    if (c.terrain[i] === 2) return null;
    const t = clamp01(c.noise[i] / 0.7);
    if (t < 0.08) return null;
    ramp(COL.noise, t, out);
    out[3] = Math.min(250, 20 + 235 * Math.pow(t, 0.8));
    return out;
  },
  stats(c) {
    let built = 0, sum = 0, popAff = 0, mx = 0;
        const LL = c.ownedMapList || ownAll(c);
    for (let kk = 0; kk < LL.length; kk++) {
      const i = LL[kk];
      const nv = c.noise[i] || 0;
      if (nv > mx) mx = nv;
      if (!isDev(c, i)) continue;
      built++;
      sum += nv;
      if (c.zoneAtMap(i) === Z_R && nv > 0.3) popAff += mapPop(c, i);
    }
    return [
      ['平均噪音', built ? pct(sum / built) + '（相对强度）' : '—'],
      ['受扰居民 (>30%)', num(popAff) + ' 人'],
      ['最吵位置', pct(mx) + '（相对强度）'],
    ];
  },
};

const landView = {
  key: 'land', group: 'env', name: '地价', short: '地价', icon: '价', color: '#669ed1',
  hint: '米黄 = 地价低，蓝色 = 地价高。地价受服务、可达性、公园休闲、污染与噪音共同影响。',
  lo: '低', hi: '高',
  stops: [[0, '#f2d19e'], [0.5, '#acb7b7'], [1, '#669ed1']],
  rings: ['park', 'leisure', 'edu', 'clean'],
  sample(c, i, out) {
    if (c.terrain[i] === 2) return null;
    const t = clamp01(c.landValue[i] / 100);
    ramp(COL.land, t, out);
    out[3] = isDev(c, i) ? 90 + 160 * t : 25 + 70 * t;
    return out;
  },
  stats(c) {
    let built = 0, sum = 0, mx = 0, rSum = 0, rN = 0;
        const LL = c.ownedMapList || ownAll(c);
    for (let kk = 0; kk < LL.length; kk++) {
      const i = LL[kk];
      if (!isDev(c, i)) continue;
      built++; sum += c.landValue[i]; if (c.landValue[i] > mx) mx = c.landValue[i];
      if (c.zoneAtMap(i) === Z_R && c._mapHasBld(i)) { rSum += c.landValue[i]; rN++; }
    }
    return [
      ['平均地价', built ? Math.round(sum / built) + ' / 100' : '—'],
      ['最高地价', Math.round(mx) + ' / 100'],
      ['住宅平均地价', rN ? Math.round(rSum / rN) + ' / 100' : '—'],
    ];
  },
};

// ---------------------------------------------------------------------------
// 社会
// ---------------------------------------------------------------------------
const populationView = {
  key: 'population', group: 'society', name: '人口', short: '人口', icon: '人', color: '#3f9e46',
  hint: '绿色越深 = 住宅入住率越高、人口越密；浅色淡块 = 已规划但尚未建成的住宅用地。',
  lo: '稀疏', hi: '密集',
  stops: [[0, '#eef9ea'], [0.35, '#a8e09b'], [0.7, '#3f9e46'], [1, '#175e24']],
  rings: [],
  sample(c, i, out) {
    const z = c.zoneAtMap(i);
    if (z !== Z_R) return null;
    if (!c._mapHasBld(i)) {
      // 已规划未建成的住宅用地：浅色淡块
      out[0] = 255; out[1] = 240; out[2] = 220; out[3] = 90;
      return out;
    }
    const pop = mapPop(c, i);
    // 容量：模拟格内所有住宅锚点的 jobCapR 合计
    let cap = 0;
    const mx = i % GRID, my = (i / GRID) | 0;
    for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) {
      const a = (my * 2 + qy) * ZGRID + (mx * 2 + qx);
      if (c.bldLvl[a] > 0 && c.zone[a] === Z_R) cap += c.jobCapR[a];
    }
    const occ = cap > 0 ? pop / cap : 0;
    const dens = clamp01(pop / 120);
    const t = clamp01(0.55 * occ + 0.45 * dens);
    ramp(COL.population, t, out);
    out[3] = 70 + 185 * t;
    return out;
  },
  stats(c) {
    const t = c.tot;
    let bld = 0;
    for (let i = 0; i < c.zone.length; i++) if (c.zone[i] === Z_R && c.bldLvl[i] > 0) bld++;
    return [
      ['总人口', num(t.pop) + ' 人'],
      ['住房入住率', t.rCapacity > 0 ? pct(t.pop / t.rCapacity) : '—'],
      ['住宅建筑', bld + ' 栋'],
      ['住房容量', num(t.rCapacity) + ' 人'],
    ];
  },
};

const HAPPY_PARTS = [['service', '服务'], ['traffic', '交通'], ['rent', '住房成本'], ['env', '环境'], ['jobs', '就业'], ['leisure', '休闲']];
const happinessView = {
  key: 'happiness', group: 'society', name: '幸福度', short: '幸福', icon: '幸', color: '#2f9e44',
  hint: '按住宅逐栋着色的生活指数（服务、交通、住房成本、环境、就业、休闲加权）：红 = 差，绿 = 好。',
  lo: '不满', hi: '满意',
  stops: [[0, '#e03131'], [0.35, '#f59f00'], [0.65, '#94d82d'], [1, '#2f9e44']],
  rings: [],
  sample(c, i, out) {
    if (c.zoneAtMap(i) !== Z_R || !c._mapHasBld(i)) return null;
    const t = clamp01((c.living[i] || 0) / 100);
    ramp(COL.happiness, t, out);
    out[3] = 55 + 200 * Math.pow(t, 0.85);
    return out;
  },
  stats(c) {
    const p = c.happinessParts || {};
    let worst = null, wv = 2;
    for (const [k, name] of HAPPY_PARTS) {
      const v = p[k] === undefined ? 1 : p[k];
      if (v < wv) { wv = v; worst = name; }
    }
    let wsum = 0, lsum = 0;
    for (let a = 0; a < c.bldLvl.length; a++) {
      if (c.zone[a] !== Z_R || c.bldLvl[a] === 0) continue;
      const w = Math.max(c.dwellers[a], 0.3);
      // living 按模拟格存（该格内住宅生活指数最大值）
      const mi = ((a / ZGRID | 0) / 2 | 0) * GRID + ((a % ZGRID) / 2 | 0);
      wsum += w; lsum += w * (c.living[mi] || 0);
    }
    return [
      ['城市幸福度', c.tot.pop > 1 ? Math.round(c.happiness) + ' / 100' : '—'],
      ['最短板', worst ? `${worst} ${pct(wv)}` : '—'],
      ['住宅平均生活指数', wsum > 0 ? Math.round(lsum / wsum) + ' / 100' : '—'],
    ];
  },
};

const serviceView = {
  key: 'service', group: 'society', name: '综合服务', short: '服务', icon: '服', color: '#3fb56b',
  hint: '综合服务度（按分区加权电力/供水/医疗/教育/治安/消防/垃圾/公园/休闲/高教/环保）：红 → 黄 → 绿。',
  lo: '差', hi: '好',
  stops: [[0, '#e05252'], [0.5, '#f0c05a'], [1, '#3fb56b']],
  rings: COV_KEYS.filter((k) => k !== 'power' && k !== 'water' && k !== 'trash'),
  sample(c, i, out) {
    if (c.terrain[i] === 2) return null;
    const t = clamp01(c.service[i]);
    ramp(COL.service, t, out);
    out[3] = isDev(c, i) ? 70 + 185 * t : 20 + 70 * t;
    return out;
  },
  stats(c) {
    let built = 0, sum = 0, popLow = 0, popAll = 0, lvSum = 0;
        const LL = c.ownedMapList || ownAll(c);
    for (let kk = 0; kk < LL.length; kk++) {
      const i = LL[kk];
      if (!isDev(c, i)) continue;
      built++; sum += c.service[i]; lvSum += c.landValue[i];
      if (c.zoneAtMap(i) === Z_R && c._mapHasBld(i)) {
        const p = mapPop(c, i);
        popAll += p;
        if (c.service[i] < 0.35) popLow += p;
      }
    }
    return [
      ['平均服务度', built ? pct(sum / built) : '—'],
      ['低服务住宅人口', popAll > 0 ? pct(popLow / popAll) : '—'],
      ['平均地价', built ? Math.round(lvSum / built) + ' / 100' : '—'],
    ];
  },
};

// 旅游（参考《城市：天际线》的 Tourism 视图）：景点/休闲/枢纽/氛围合成的吸引力热力图
const tourismView = {
  key: 'tourism', group: 'society', name: '旅游吸引力', short: '旅游', icon: '旅', color: '#f59f00',
  hint: '旅游吸引力：公园/休闲/高教/枢纽 + 林荫大道·步行街氛围的合成热度；越亮表示越值得逛。',
  lo: '冷清', hi: '热门',
  stops: [[0, '#e8e0d0'], [0.35, '#f2c14e'], [0.7, '#f08c00'], [1, '#c2410c']],
  rings: ['park', 'leisure', 'air', 'sea', 'rail'],
  sample(c, i, out) {
    if (c.terrain[i] === 2) return null;
    // 单格旅游热度：公园/休闲/高教/枢纽覆盖加权 + 道路氛围
    const cov = c.cov;
    let t = (cov.park ? cov.park[i] : 0) * 0.9 + (cov.leisure ? cov.leisure[i] : 0) * 0.8
      + (cov.edu ? cov.edu[i] : 0) * 0.5 + ((cov.air ? cov.air[i] : 0) + (cov.sea ? cov.sea[i] : 0)) * 0.4
      + (cov.rail ? cov.rail[i] : 0) * 0.25;
    if (c._roadAmbience) t += c._roadAmbience(i) * 0.12;
    t = clamp01(t);
    ramp(COL.tourism, t, out);
    out[3] = isDev(c, i) ? 70 + 185 * t : 20 + 70 * t;
    return out;
  },
  stats(c) {
    const t = c.tourism || { score: 0, visitors: 0, revenue: 0 };
    return [
      ['吸引力', (t.score || 0).toFixed(2) + ' / 1.5'],
      ['游客', num(t.visitors || 0) + ' 人/天'],
      ['旅游收入', '$' + num(t.revenue || 0) + ' / 天'],
      ['枢纽覆盖', pct(t.hubs || 0)],
    ];
  },
};

export const VIEWS = [
  noneView, zoneView, trafficView, transitView,
  waterView, powerView, garbageView,
  healthView, policeView, fireView, schoolView, leisureView,
  pollutionView, noiseView, landView,
  populationView, happinessView, serviceView, tourismView,
];

export const VIEW_GROUPS = [
  { key: 'base', name: '基础', keys: ['none', 'zone'] },
  { key: 'traffic', name: '交通', keys: ['traffic', 'transit'] },
  { key: 'util', name: '管网', keys: ['water', 'power', 'garbage'] },
  { key: 'safety', name: '公共服务', keys: ['health', 'police', 'fire', 'school', 'leisure'] },
  { key: 'env', name: '环境', keys: ['pollution', 'noise', 'land'] },
  { key: 'society', name: '社会', keys: ['population', 'happiness', 'service', 'tourism'] },
];

export const VIEW_KEYS = VIEWS.map((v) => v.key);
export const VIEW_BY_KEY = {};
for (const v of VIEWS) VIEW_BY_KEY[v.key] = v;

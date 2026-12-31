// 昼夜节律（一天内的时间概念）：时刻时钟 + 各时段出行强度曲线 + 通勤方向倾向
// 纯函数模块：模拟层（traffic.js）与界面（UIManager）共用，方便单测。
//
// 设计：
//   - 城市日历（city.day，用于经济/建设/里程碑）仍按原节奏推进；
//   - 城市时钟（city.clock = 0..24 小时，浮点）按可视节奏转：1x 下约 120 秒走完一整天
//     （1 小时 ≈ 5 秒），暂停冻结，速度/镜头时间倍率联动（WorldView 里推进）。
//   - 车流按「时刻」分时段生成与退役：
//       早高峰 07–09（居民→岗位、外来车辆从连接口驶入）
//       平峰   10–16（通勤下降，NPC 出行/货运为主）
//       晚高峰 17–19（岗位→居民回家、外部通勤从连接口驶回）
//       凌晨   00–05（车流稀少，只有少量车辆与值班服务车）

export const DAY = {
  daySeconds: 120,  // 1x 速度下，现实多少秒 = 游戏内 24 小时
  startHour: 7.0,   // 新游戏 / 默认 / 旧存档回落的时刻（早高峰前）
};

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** 归一化到 [0,24) */
export function normHour(h) {
  if (!isFinite(h)) return 0;
  let v = h % 24;
  if (v < 0) v += 24;
  return v;
}

/** 推进时钟：dtSim 为“车辆仿真秒”（已含暂停/速度/镜头倍率） */
export function advanceClock(hour, dtSim) {
  if (!(dtSim > 0)) return normHour(hour);
  return normHour(normHour(hour) + (dtSim * 24) / DAY.daySeconds);
}

/** 时刻显示 "HH:MM" */
export function fmtClock(hour) {
  const h = normHour(hour);
  let hh = Math.floor(h);
  let mm = Math.floor((h - hh) * 60);
  if (mm >= 60) { mm = 0; hh = (hh + 1) % 24; }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

// 各时段曲线关键帧（小时, 0..1，1 = 该类别一天里的峰值强度；0 与 24 必须闭合）
// 平滑插值（smoothstep）。
const CURVES = {
  // 通勤：早峰略低于晚峰（晚高峰更集中），午间明显回落，凌晨极低
  commute: [[0, 0.07], [4, 0.03], [5, 0.09], [6, 0.34], [7, 0.82], [8, 0.98], [9, 0.74], [10, 0.50], [12, 0.40], [14, 0.42], [16, 0.62], [17, 0.88], [18, 1.0], [19, 0.76], [20, 0.50], [22, 0.26], [24, 0.07]],
  // 货运：白天为主，傍晚收尾，凌晨几乎停驶
  goods: [[0, 0.06], [4, 0.03], [5, 0.10], [6, 0.45], [8, 0.92], [10, 1.0], [13, 0.96], [16, 0.94], [18, 0.76], [20, 0.44], [22, 0.18], [24, 0.06]],
  // 随机 NPC 出行：白天高、傍晚仍活跃，深夜稀少
  npc: [[0, 0.07], [4, 0.03], [5, 0.10], [6, 0.22], [8, 0.82], [10, 1.0], [12, 1.0], [14, 0.96], [16, 0.98], [18, 1.0], [20, 0.82], [22, 0.42], [24, 0.07]],
  // 外来驶入车辆（连接口进入）：早高峰最旺（外部通勤进来），晚高峰回落（下班返程）
  inbound: [[0, 0.06], [4, 0.04], [5, 0.12], [6, 0.45], [7, 0.90], [8, 1.0], [9, 0.86], [10, 0.58], [12, 0.48], [14, 0.48], [16, 0.60], [17, 0.70], [18, 0.62], [19, 0.48], [20, 0.38], [22, 0.20], [24, 0.08]],
};

// 通勤方向倾向：pForward = 「去上班」概率（居民→岗位 / 外部通勤者出城去外部岗位）
// 早高峰以前往岗位为主，晚高峰以回家为主，午间与夜间接近各半。
const DIR_FORWARD = [[0, 0.35], [4, 0.35], [5, 0.50], [6, 0.70], [7, 0.85], [8, 0.88], [9, 0.80], [10, 0.55], [12, 0.50], [15, 0.48], [16, 0.32], [17, 0.16], [18, 0.12], [19, 0.16], [20, 0.30], [22, 0.38], [24, 0.35]];

function sampleCurve(keys, h) {
  const hour = normHour(h);
  for (let k = 1; k < keys.length; k++) {
    const h0 = keys[k - 1][0], h1 = keys[k][0];
    if (hour <= h1) {
      if (h1 <= h0) return keys[k][1];
      const t = (hour - h0) / (h1 - h0);
      const e = t * t * (3 - 2 * t);
      return keys[k - 1][1] + (keys[k][1] - keys[k - 1][1]) * e;
    }
  }
  return keys[keys.length - 1][1];
}

/** 某类出行在指定时刻的强度系数（0..1，1 = 当天峰值） */
export function levelOf(kind, hour) {
  const keys = CURVES[kind];
  if (!keys) return 1;
  return clamp01(sampleCurve(keys, hour));
}

/** 通勤方向倾向：pForward = 去上班（居民→岗位 / 出城去外部岗位）；1-pForward = 回家（岗位→居民 / 由连接口驶回） */
export function commuteSplit(hour) {
  return { pForward: clamp01(sampleCurve(DIR_FORWARD, hour)) };
}

/**
 * 时段阶段：key / name / peak（高峰）/ night（夜间）/ tip
 *   用于界面显示与车流提示。
 */
export function phaseOf(hour) {
  const h = normHour(hour);
  if (h < 5) return { key: 'night', name: '凌晨', peak: false, night: true, tip: '车流稀少，只有少量车辆与值班服务车' };
  if (h < 6.5) return { key: 'dawn', name: '清晨', peak: false, night: false, tip: '早班车开始上路，车流逐渐增多' };
  if (h < 7.5) return { key: 'early', name: '早间', peak: false, night: false, tip: '通勤车流正在汇入，早高峰将至' };
  if (h < 9.5) return { key: 'morningPeak', name: '早高峰', peak: true, night: false, tip: '居民开车去上班，外来车辆从城市连接口驶入' };
  if (h < 11.5) return { key: 'morning', name: '上午', peak: false, night: false, tip: '车流回落，货运与日常出行为主' };
  if (h < 13.5) return { key: 'noon', name: '午间', peak: false, night: false, tip: '通勤低谷，道路通畅' };
  if (h < 16.5) return { key: 'afternoon', name: '下午', peak: false, night: false, tip: '出行逐步回升，晚高峰将至' };
  if (h < 19.5) return { key: 'eveningPeak', name: '晚高峰', peak: true, night: false, tip: '下班回家车流集中，通勤方向反转' };
  if (h < 22.5) return { key: 'evening', name: '晚间', peak: false, night: false, tip: '车流逐步减少' };
  return { key: 'lateNight', name: '深夜', peak: false, night: true, tip: '车辆陆续到达目的地，道路变空' };
}

/** 整体车流强度（0..1，相对晚高峰）：用于界面“车流强度”与测试 */
export function trafficLevel(hour) {
  return clamp01(
    0.45 * levelOf('commute', hour) +
    0.20 * levelOf('goods', hour) +
    0.20 * levelOf('npc', hour) +
    0.15 * levelOf('inbound', hour)
  );
}

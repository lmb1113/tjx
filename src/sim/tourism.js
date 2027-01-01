// 旅游系统（参考《城市：天际线》的 Tourism / 地标吸引力）
//   纯数据 + 纯函数：不依赖 DOM / 渲染，可直接在 Node 里测。
//   思路：不新增设施模型，而是把「已有设施 + 道路氛围」合成旅游吸引力：
//     - 景点供给：公园 / 休闲 / 高教 / 体育 / 图书馆 / 中央公园（覆盖强度 × 权重）
//     - 枢纽可达：机场 / 港口 / 火车站带来外部客流
//     - 城市氛围：林荫大道 / 步行街沿线（地价氛围）
//   游客数 = 城市吸引力 × 可达度；旅游收入按游客 × 人均消费计入预算；幸福度小幅加成。

export const TOURISM = {
  weightPark: 0.9,        // 公园覆盖权重
  weightLeisure: 0.8,     // 休闲覆盖权重
  weightEdu: 0.5,         // 高教覆盖权重
  weightLug: 0.6,         // 枢纽覆盖权重（air/sea/rail）
  ambienceBonus: 0.25,    // 林荫大道/步行街氛围加成（按沿线格比例）
  revenuePerVisitor: 0.55,// 每位游客每天带来的净收入（$）
  visitorsPerScore: 26,   // 吸引力分数 → 游客数系数
  maxVisitors: 6000,      // 游客上限
  happyBonusMax: 4,       // 旅游带来的幸福度上限
};

/**
 * 计算城市旅游吸引力与游客数（纯函数，读 city 的字段，不写状态）。
 * 返回 { score, visitors, revenue, hubs, ambience }
 */
export function tourismModel(city) {
  const cov = city.cov || {};
  const ML = city.ownedMapList || [];
  let park = 0, leisure = 0, edu = 0, lug = 0, n = 0, amb = 0;
  for (let k = 0; k < ML.length; k++) {
    const i = ML[k];
    const developed = (city._mapHasZone && city._mapHasZone(i)) || (city._mapHasBld && city._mapHasBld(i));
    if (!developed) continue;
    n++;
    park += (cov.park ? cov.park[i] : 0);
    leisure += (cov.leisure ? cov.leisure[i] : 0);
    edu += (cov.edu ? cov.edu[i] : 0);
    lug += (cov.air ? cov.air[i] : 0) * 0.5 + (cov.sea ? cov.sea[i] : 0) * 0.5 + (cov.rail ? cov.rail[i] : 0) * 0.25;
    amb += city._roadAmbience ? city._roadAmbience(i) : 0;
  }
  // 用「规模饱和」而不是平均值：设施覆盖总量越大吸引力越高，但边际递减（sqrt），
  // 这样新增一座公园/枢纽会明显提升吸引力，而不会像平均值那样被城市扩张摊薄到看不见。
  const raw = park * TOURISM.weightPark + leisure * TOURISM.weightLeisure + edu * TOURISM.weightEdu + lug * TOURISM.weightLug;
  const att = raw > 0 ? Math.min(1.2, Math.sqrt(raw * 0.0045)) : 0;
  // 氛围：林荫大道 / 步行街覆盖的建成区比例（每格 0..2，按建成区平均后归一）
  const ambN = n > 0 ? Math.min(1, amb / Math.max(1, n) * 0.35) : 0;
  let score = att + ambN * TOURISM.ambienceBonus;
  // 旅游推广政策加成
  if (city._polFx && city._polFx.landBonus) score *= 1 + Math.min(0.3, city._polFx.landBonus * 0.02);
  score = Math.max(0, Math.min(1.5, score));
  const pop = city.tot ? city.tot.pop : 0;
  // 游客 = 吸引力 × 人口规模系数（城市越大接待能力越强，封顶）
  const scale = Math.min(1, Math.max(0.15, pop / 600));
  const visitors = Math.round(Math.min(TOURISM.maxVisitors, score * TOURISM.visitorsPerScore * scale * 10));
  const revenue = visitors * TOURISM.revenuePerVisitor;
  return { score, visitors, revenue, hubs: n > 0 ? lug / n : 0, ambience: ambN, built: n };
}

/** 旅游带来的幸福度加成（0..TOURISM.happyBonusMax） */
export function tourismHappy(score) {
  return Math.max(0, Math.min(TOURISM.happyBonusMax, (score || 0) * 4));
}

// 灾害事件（参考《城市：天际线》的火灾 / 灾害）
//   纯数据 + 纯函数：不依赖 DOM / 渲染，可直接在 Node 里测。
//   - 火灾：建筑随机起火 → 未及时扑灭会烧毁建筑并向邻近建筑蔓延 → 消防覆盖范围内自动扑灭
//   - 防灾：有消防覆盖（cov.fire / util.fire.eff）的建筑起火概率显著降低
//   - 事件由 City._disasterTick 推进，状态存 this.fires[]，存档随 city.fires 保存

/** 火灾参数（全部可调） */
export const FIRE = {
  baseRate: 0.0005,        // 每栋建筑每天的自然起火概率（无消防覆盖）→ 50 栋楼约每 40 天一次
  coveredFactor: 0.18,     // 有消防覆盖时的起火概率倍率（覆盖越强越低）
  maxFires: 12,            // 同时最多存在的火点
  growPerDay: 0.16,        // 火势每天增长（0..1；1 = 烧毁）
  spreadAt: 0.35,          // 火势达到该值时开始向邻近建筑蔓延
  spreadChance: 0.3,       // 每天向每个邻近建筑蔓延的概率
  extinguishCover: 0.55,   // 有消防覆盖时，每天扑灭进度（1 = 扑灭）
  extinguishNone: 0.06,    // 无消防覆盖时自然熄灭速度（很慢）
  extinguishFireFrac: 0.42, // 火势 < 该值且覆盖有效时当天可直接扑灭
  minPop: 20,              // 人口低于该值不起火（避免开局即灾害）
};

/** 规范化火点对象（存档/外部输入用，避免脏数据） */
export function normalizeFire(f) {
  if (!f || typeof f !== 'object') return null;
  if (!Number.isFinite(f.anchor)) return null; // 缺少 anchor（如 {}）→ 丢弃
  const anchor = f.anchor | 0;
  if (!(anchor >= 0)) return null;
  return {
    anchor,
    age: Math.max(0, +f.age || 0),
    grow: Math.max(0, Math.min(1, +f.grow || 0)),
    ext: Math.max(0, Math.min(1, +f.ext || 0)),
    lastSpread: Math.max(0, +f.lastSpread || 0),
  };
}

/**
 * 某栋建筑起火的概率（每天）：基础概率 ×（1 − 消防覆盖）。纯函数。
 * @param {number} covFire 该处消防覆盖强度 0..1
 * @param {number} eff     消防效率（预算/容量后）
 */
export function fireRisk(covFire, eff = 1) {
  const c = Math.max(0, Math.min(1, covFire * eff));
  return FIRE.baseRate * (1 - c * (1 - FIRE.coveredFactor));
}

/** 扑灭进度（每天）：消防覆盖越强越快；无覆盖时只是慢慢自熄。纯函数 */
export function fireFightProgress(covFire, eff = 1) {
  const c = Math.max(0, Math.min(1, covFire * eff));
  return c > 0.02 ? FIRE.extinguishCover * (0.35 + 0.65 * c) : FIRE.extinguishNone;
}

/** 火势是否已烧到蔓延阈值 */
export function fireSpreads(grow) { return grow >= FIRE.spreadAt; }

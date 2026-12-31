// 楼体施工生长动画的纯计算（无 DOM / 无 three 依赖，便于单测）
// 语义：一栋楼从地基开始「一层一层」往上长——每层先停顿（放楼板/立钢柱），再升到下一层高度；
// 渲染层用 growCap() 得到“当前施工到的世界高度”，把高于该高度的楼体裁掉，并在这层顶部放一块楼板。

/** 楼高（世界单位）对应的施工层数：层高约 2.2，至少 2 层、最多 14 层 */
export function growFloors(H) {
  return Math.max(2, Math.min(14, Math.round(H / 2.2)));
}

/** 施工总时长（秒）：层数越多越久，限制在 1.5~5.2 秒 */
export function growDuration(floors) {
  return Math.max(1.5, Math.min(5.2, 1.25 + floors * 0.34));
}

/** 平滑缓动 0..1 */
export function easeInOut(p) {
  const c = Math.max(0, Math.min(1, p));
  return c * c * (3 - 2 * c);
}

/** 每层内部的时间分配：前 HOLD 的时间「停在整层」（放楼板），后段才往上长 */
const HOLD = 0.34;

/**
 * 当前施工高度：p ∈ [0,1] 为总进度，floors 层，楼高 H，baseY 是建筑底面高度。
 * - p=0 → baseY（完全没起来）
 * - p=1 → baseY + H（封顶）
 * - 中间呈“台阶状”：一层一层（plateau）地往上长
 */
export function growCap(p, floors, H, baseY = 0.1) {
  const fl = Math.max(1, floors | 0);
  if (p <= 0) return baseY;
  if (p >= 1) return baseY + H;
  const f = p * fl;
  const k = Math.floor(f);
  const sub = f - k;
  const built = sub > HOLD ? k + easeInOut((sub - HOLD) / (1 - HOLD)) : k;
  return baseY + (Math.min(fl, built) / fl) * H;
}

/** 某进度下正在施工的层号（1..floors；0 表示还没开始） */
export function growFloorAt(p, floors) {
  if (p <= 0) return 0;
  if (p >= 1) return floors;
  return Math.min(floors, Math.floor(p * floors) + 1);
}

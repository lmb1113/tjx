// 车辆动画时间倍率：把「模拟速度」与「镜头距离」映射成车辆动画的倍率（纯函数，可测）
// 目标：
//   - 暂停（paused 或 speed=0）→ 车流也暂停（0）；恢复后从原速度连续加速，不瞬移
//   - 1x/2x 速度 → 车流按 1x/2x 播放，但上限压低（避免高速倍速时车“飞”过路）
//   - 镜头离得越远、城市越大 → 道路上的车更多，动画倍率略微提高让整体更有流动感
//   - 相机在近处看细节时 → 保持 1x，保证顺滑（跟车/红绿灯表现清晰）
// 返回值范围 0..3.2。

/** 由相机高度（世界单位）估计“观看距离档位”：近 0.85 / 中 1.0 / 远 1.2 */
export function camScale(camDist) {
  if (!(camDist > 0)) return 1;
  if (camDist < 90) return 0.85;
  if (camDist < 220) return 1.0;
  if (camDist < 420) return 1.12;
  return 1.2;
}

/**
 * @param {object} p
 * @param {boolean} p.paused  模拟暂停
 * @param {number} p.speed    模拟速度档（1..8 或任意正数）
 * @param {number} p.camDist  相机到目标距离（世界单位）
 */
export function computeTimeScale({ paused, speed, camDist }) {
  if (paused || !(speed > 0)) return 0;
  // 速度映射：1x → 1.0，2x → 1.35，4x → 1.7，8x → 2.0（次线性，避免倍速时车流失真）
  const sp = 1 + Math.log2(Math.max(1, speed)) * 0.34;
  const cs = camScale(camDist);
  return Math.max(0, Math.min(3.2, sp * cs));
}

// 渲染层用的薄包装：从 WorldView / App 取状态
export function trafficTimeScale(world, /* dt */) {
  const c = world.city;
  const app = world._app;
  let dist = 160;
  if (app && app.camera && app.controls) dist = app.camera.position.distanceTo(app.controls.target);
  return computeTimeScale({ paused: !!c.paused, speed: c.speed === undefined ? 1 : c.speed, camDist: dist });
}

// 帧率统计（纯函数/独立类，不依赖 DOM，可被单元测试与界面共用）
// 行为：每帧调用 push(now)；以 win 毫秒为一个统计窗口，窗口结束时用「窗口内帧数 / 窗口时长」得到实时帧率，
// 并与上一次结果做一次指数平滑，避免数字在 59/60 之间乱跳。首帧只记起点、不出读数（显示 —）。

/** 帧率 → 档位：>=50 流畅(good) / >=30 一般(warn) / 其余 卡顿(bad) */
export function fpsLevel(fps) {
  if (!(fps > 0)) return '';
  if (fps >= 50) return 'good';
  if (fps >= 30) return 'warn';
  return 'bad';
}

/** 帧率 → 显示文本：整数；没有读数时 '—'；上限 999 防止异常大数撑破顶栏 */
export function fpsText(fps, digits = 0) {
  if (!(fps > 0) || !isFinite(fps)) return '—';
  const v = Math.min(999, fps);
  return digits > 0 ? v.toFixed(digits) : String(Math.round(v));
}

export class FpsMeter {
  constructor(win = 500, smooth = 0.5) {
    this.win = win;
    this.smooth = smooth;
    this.value = 0; // 当前帧率（平滑后）
    this.ms = 0; // 最近窗口的平均帧耗时（毫秒）
    this.reset();
  }

  reset() {
    this._t0 = -1;
    this._n = 0;
    this.value = 0;
    this.ms = 0;
  }

  /**
   * 推进一帧。now = 毫秒时间戳（performance.now() 或测试内构造的时间）。
   * 返回当前帧率（与 this.value 相同）。
   */
  push(now) {
    if (!(now >= 0) || !isFinite(now)) return this.value;
    if (this._t0 < 0 || now < this._t0) {
      // 第一帧 / 时间倒退（异常）：只重置窗口起点，不出读数
      this._t0 = now;
      this._n = 0;
      return this.value;
    }
    this._n++;
    const dt = now - this._t0;
    if (dt < this.win) return this.value;
    const raw = (this._n * 1000) / dt;
    this.value = this.value > 0 ? this.value + (raw - this.value) * this.smooth : raw;
    this.ms = dt / this._n;
    this._t0 = now;
    this._n = 0;
    return this.value;
  }
}

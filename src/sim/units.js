// 数值单位辅助（纯函数）：把资源量/服务量格式化成带单位的文本，界面与测试共用。
//   - 公用事业容量单位见 constants.js 的 COV_UNIT：水 = 吨/天、电 = kW、垃圾 = 吨/天、医疗/治安/教育 = 人
import { COV_UNIT } from './constants.js';

/** 千分位格式（无小数） */
export function fmtNum(n) {
  if (!isFinite(n)) return '—';
  return Math.round(n).toLocaleString('en-US');
}

/** 带单位的数值："1,892 吨/天" */
export function withUnit(n, unit, d = 0) {
  if (!isFinite(n)) return '—';
  const v = d > 0 ? Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : fmtNum(n);
  return unit ? `${v} ${unit}` : v;
}

/**
 * 公用事业/服务行的显示文本（容量类）：
 *   - 无设施 → '无设施'
 *   - 容量不足 → '缺口 25%（缺 300 吨/天）'
 *   - 充足 → '1,892 / 9,000 吨/天'
 */
export function utilText(k, u) {
  const unit = COV_UNIT[k] || '';
  if (!u || !(u.dem > 0.5)) return { text: '无需求', ratio: 0 };
  if (!(u.sup > 0)) return { text: '无设施', ratio: 0 };
  const ratio = Math.min(1, u.eff);
  if (ratio < 0.999) {
    const gap = Math.max(0, u.dem - u.sup);
    return { text: `缺口 ${Math.round((1 - ratio) * 100)}%（缺 ${fmtNum(gap)} ${unit}）`, ratio };
  }
  return { text: `${fmtNum(u.dem)} / ${fmtNum(u.sup)} ${unit}`, ratio };
}

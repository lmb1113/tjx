// 字体方案：本地自托管（@fontsource，离线可用）+ 可切换
// 改字体只需要改这里的 FONTS / DEFAULT_FONT，再在 style.css 里用 CSS 变量（--sans / --mono / --display）即可

export const FONTS = [
  {
    key: 'default',
    name: '工业默认（推荐）',
    desc: '正文 Inter；标题与关键数字 Rajdhani 窄体（仪表盘感）；中文走系统雅黑/苹方',
    sans: "'Rajdhani', 'Inter Variable', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif",
    mono: "'JetBrains Mono', 'Cascadia Mono', 'SFMono-Regular', Consolas, monospace",
    display: "'Rajdhani', 'Inter Variable', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif",
    ui: "'Inter Variable', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif",
  },
  {
    key: 'inter',
    name: '现代无衬线（Inter）',
    desc: '干净中性、屏幕可读性强；中文走系统字体',
    sans: "'Inter Variable', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', system-ui, sans-serif",
    mono: "'JetBrains Mono', 'Cascadia Mono', 'SFMono-Regular', Consolas, monospace",
    display: "'Inter Variable', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif",
    ui: "'Inter Variable', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif",
  },
  {
    key: 'mono',
    name: '极客等宽（JetBrains Mono）',
    desc: '全等宽，像终端/工程软件；数字对齐最整齐',
    sans: "'JetBrains Mono', 'Cascadia Mono', 'SFMono-Regular', Consolas, 'PingFang SC', 'Microsoft YaHei', monospace",
    mono: "'JetBrains Mono', 'Cascadia Mono', 'SFMono-Regular', Consolas, monospace",
    display: "'JetBrains Mono', 'Cascadia Mono', Consolas, 'PingFang SC', 'Microsoft YaHei', monospace",
    ui: "'JetBrains Mono', 'Cascadia Mono', 'PingFang SC', 'Microsoft YaHei', monospace",
  },
  {
    key: 'system',
    name: '系统默认',
    desc: '不加载任何字体，直接用系统 UI 字体',
    sans: "system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
    mono: "'Cascadia Mono', 'SFMono-Regular', Consolas, 'Liberation Mono', monospace",
    display: "system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
    ui: "system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
  },
  {
    key: 'native',
    name: '系统自带（Bahnschrift）',
    desc: 'Windows 自带的 DIN 风格字体，最接近工程图/仪表感（不下载字体）',
    sans: "'Bahnschrift', 'DIN Alternate', 'Inter Variable', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif",
    mono: "'Cascadia Mono', 'SFMono-Regular', Consolas, monospace",
    display: "'Bahnschrift', 'DIN Alternate', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif",
    ui: "'Bahnschrift', 'DIN Alternate', 'Inter Variable', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif",
  },
];

export const DEFAULT_FONT = 'default';
export const FONT_BY_KEY = {};
for (const f of FONTS) FONT_BY_KEY[f.key] = f;
const STORAGE_KEY = 'modelforge-font-v1';

/** 读取上次选择的字体（默认 default） */
export function loadFontKey() {
  try {
    const k = localStorage.getItem(STORAGE_KEY);
    if (k && FONT_BY_KEY[k]) return k;
  } catch { /* 私密模式等 */ }
  return DEFAULT_FONT;
}

/** 把字体方案写到 <html data-font="...">，CSS 变量随 data-font 切换 */
export function applyFont(key) {
  const def = FONT_BY_KEY[key] || FONT_BY_KEY[DEFAULT_FONT];
  document.documentElement.dataset.font = def.key;
  try { localStorage.setItem(STORAGE_KEY, def.key); } catch { /* ignore */ }
  return def;
}

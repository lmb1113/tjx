// 界面图标库（内联 SVG）：统一的 24×24 线性图标风格
//   - 2px 圆角描边 + 少量实心点缀；颜色用 currentColor，底色由外层（按钮/徽章）决定
//   - 所有图标都是“独立设计的矢量图”，不再用文字/emoji 充当图标
// 用法：iconSvg(name, size) 返回一段 <svg …>…</svg>；未知名称回落到 help 图标。

const P = (d, extra = '') => `<path d="${d}" ${extra}/>`;
const R = (x, y, w, h, r = 0, extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}"${r ? ` rx="${r}"` : ''} ${extra}/>`;
const C = (cx, cy, r, extra = '') => `<circle cx="${cx}" cy="${cy}" r="${r}" ${extra}/>`;
const f = (extra = '') => `fill="currentColor" stroke="none" ${extra}`;
const o = (extra = '') => `fill="none" ${extra}`;

// ---------------------------------------------------------------------------
// 1) 底栏大类
// ---------------------------------------------------------------------------
const ICONS = {
  // 查看：放大镜 + 十字准星
  inspect: `${C(10.5, 10.5, 6.2)}${P('M15.2 15.2 L20.2 20.2', 'stroke-linecap="round"')}${C(10.5, 10.5, 1.5, f())}`,
  // 交通：道路（虚线中线 + 两侧边线）
  road: `${P('M7.4 3.4 L4.4 20.6')}${P('M16.6 3.4 L19.6 20.6')}${P('M12 4 V6.2 M12 9 V11.2 M12 14 V16.2 M12 18.8 V21', 'stroke-width="1.8"')}`,
  // 分区：四宫格（R/C/I + 空），右下角实心点
  zone: `${R(3.6, 3.6, 7, 7, 1.4)}${R(13.4, 3.6, 7, 7, 1.4)}${R(3.6, 13.4, 7, 7, 1.4)}${C(16.9, 16.9, 3.5, f())}`,
  // 设施：建筑（屋顶 + 体块 + 窗）
  facility: `${P('M4 20.2 V9.2 L12 4.4 L20 9.2 V20.2 Z')}${P('M9.2 20.2 V14.4 H14.8 V20.2')}${P('M9 10.2 H15', 'stroke-linecap="round"')}`,
  // 公交：正面巴士
  transit: `${R(4.2, 4, 15.6, 13.4, 2.6)}${P('M4.2 10.4 H19.8')}${P('M8 7.6 V10.2 M16 7.6 V10.2', 'stroke-linecap="round"')}${C(8, 20.2, 1.6, f())}${C(16, 20.2, 1.6, f())}${C(8.4, 13.6, 1.05, f())}${C(15.6, 13.6, 1.05, f())}`,
  // 地块：地契/地图 + 加号
  land: `${P('M3.6 6.8 L9.2 4.4 L14.8 6.8 L20.4 4.4 V17.2 L14.8 19.6 L9.2 17.2 L3.6 19.6 Z')}${P('M9.2 4.4 V17.2 M14.8 6.8 V19.6')}${P('M17.2 8.6 V13.2 M14.9 10.9 H19.5', 'stroke-linecap="round"')}`,
  // 地形：山 + 等高线
  terrain: `${P('M2.8 19.4 L9.2 8.6 L13.2 15 L15.8 11 L21.2 19.4 Z')}${P('M8.4 15.6 L10.6 13.2 L12.8 15.8', 'stroke-linecap="round"')}${P('M4.6 21.4 H19.4', 'stroke-linecap="round"')}`,
  // 拆除：推土机（侧视：履带 + 驾驶室 + 推臂 + 铲刀）
  demolish: `${R(3.4, 16.4, 13.2, 4.4, 2.2)}${C(6.6, 18.6, 1.2, f())}${C(10.2, 18.6, 1.2, f())}${C(13.8, 18.6, 1.2, f())}${R(5.6, 10.6, 7.6, 5.8, 1.2)}${P('M7 10.6 V7.6 H11.4 V10.6', 'stroke-linejoin="round"')}${P('M13.2 12.6 L17.6 14.6', 'stroke-linecap="round"')}${P('M17.2 7.6 V19.4', 'stroke-linecap="round"')}${R(16.2, 12.2, 2.6, 7.2, 1)}`,
  // 政策：卷轴文书 + 印章（全城级法规/政策）
  policy: `${P('M5.4 4.4 H17.6 A1.6 1.6 0 0 1 19.2 6 V18.6 H6.8 A1.4 1.4 0 0 1 5.4 17.2 Z', 'stroke-linejoin="round"')}${P('M5.4 4.4 V17.2', 'stroke-linecap="round"')}${P('M8.6 8.4 H15.8 M8.6 11.4 H15.8 M8.6 14.4 H12.6', 'stroke-linecap="round"')}${C(15.6, 16.2, 1.6, f())}`,
  // 暂停 / 播放
  pause: `${R(7, 5, 3.6, 14, 1.2, f())}${R(13.4, 5, 3.6, 14, 1.2, f())}`,
  play: `${P('M8 5.2 L19 12 L8 18.8 Z', f())}`,
  // 撤销 / 重做
  undo: `${P('M4.6 9.4 H14.4 A4.6 4.6 0 0 1 14.4 18.6 H7.4', 'stroke-linecap="round"')}${P('M8.2 5.4 L4.2 9.4 L8.4 13.2', 'stroke-linecap="round" stroke-linejoin="round"')}`,
  redo: `${P('M19.4 9.4 H9.6 A4.6 4.6 0 0 0 9.6 18.6 H16.6', 'stroke-linecap="round"')}${P('M15.8 5.4 L19.8 9.4 L15.6 13.2', 'stroke-linecap="round" stroke-linejoin="round"')}`,
  // 保存（软盘）
  save: `${P('M5 4.6 H15.6 L19.4 8.4 V19.4 H5 Z', 'stroke-linejoin="round"')}${R(8, 4.6, 6.4, 4.6, 0.6)}${R(8, 13.4, 8, 6, 0.8)}`,
  // 菜单（三横线）
  menu: `${P('M4.4 7 H19.6', 'stroke-linecap="round"')}${P('M4.4 12 H19.6', 'stroke-linecap="round"')}${P('M4.4 17 H19.6', 'stroke-linecap="round"')}`,
  // 帮助
  help: `${C(12, 12, 8.4)}${P('M9.4 9.4 A2.7 2.7 0 1 1 12.4 12.1 V13.4', 'stroke-linecap="round"')}${C(12.3, 16.6, 1.05, f())}`,
  // 导出 / 导入（托盘 + 箭头）
  export: `${P('M12 15 V4.6', 'stroke-linecap="round"')}${P('M8 7.4 L12 3.4 L16 7.4', 'stroke-linecap="round" stroke-linejoin="round"')}${P('M4.6 14.4 V19.4 H19.4 V14.4', 'stroke-linecap="round" stroke-linejoin="round"')}`,
  import: `${P('M12 4.6 V15', 'stroke-linecap="round"')}${P('M8 11.4 L12 15.4 L16 11.4', 'stroke-linecap="round" stroke-linejoin="round"')}${P('M4.6 14.4 V19.4 H19.4 V14.4', 'stroke-linecap="round" stroke-linejoin="round"')}`,
  // 重新载入（双循环箭头）
  refresh: `${P('M4.4 9.2 A7.8 7.8 0 0 1 18.6 7.4', 'stroke-linecap="round"')}${P('M19 3.4 V7.8 H14.6', 'stroke-linecap="round" stroke-linejoin="round"')}${P('M19.6 14.8 A7.8 7.8 0 0 1 5.4 16.6', 'stroke-linecap="round"')}${P('M5 20.6 V16.2 H9.4', 'stroke-linecap="round" stroke-linejoin="round"')}`,
  // 字体（字母 A）
  font: `${P('M6.4 19 L12 5 L17.6 19', 'stroke-linecap="round" stroke-linejoin="round"')}${P('M8.8 14 H15.2', 'stroke-linecap="round"')}`,
  // 刷新（重新生成 / 重来）
  refreshOne: `${P('M19.4 12 A7.4 7.4 0 1 1 17 6.6', 'stroke-linecap="round"')}${P('M17.4 3.2 V7 H21.2', 'stroke-linecap="round" stroke-linejoin="round"')}`,
  // GitHub（章鱼猫剪影，品牌标准路径，24×24 网格）
  github: `<path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.55v-1.94c-3.2.7-3.87-1.54-3.87-1.54-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.69 1.25 3.34.96.1-.75.4-1.25.73-1.54-2.55-.29-5.23-1.28-5.23-5.7 0-1.26.45-2.29 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11.04 11.04 0 0 1 2.89-.39c.98 0 1.97.13 2.89.39 2.2-1.49 3.16-1.18 3.16-1.18.63 1.59.24 2.76.12 3.05.74.8 1.19 1.83 1.19 3.09 0 4.43-2.69 5.4-5.25 5.69.41.35.78 1.05.78 2.13v3.16c0 .3.21.66.8.55A11.01 11.01 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" fill="currentColor" stroke="none"/>`,
  // 城市天际线（品牌标志）
  logo: `${P('M3.6 20.4 H20.4', 'stroke-linecap="round"')}${P('M5.4 20.4 V11.4 H9.4 V20.4', 'stroke-linejoin="round"')}${P('M9.4 20.4 V6.6 H14.2 V20.4', 'stroke-linejoin="round"')}${P('M14.2 20.4 V13.4 H18.8 V20.4', 'stroke-linejoin="round"')}${P('M7 14.2 H7.8 M11.4 9.4 H12.2 M11.4 12.6 H12.2 M16 15.8 H16.8 M16 18 H16.8', 'stroke-linecap="round"')}${P('M11.8 3.4 V6.6', 'stroke-linecap="round"')}`,

  // -------------------------------------------------------------------------
  // 2) 数据视图（18 个）
  // -------------------------------------------------------------------------
  // 白模：立方体
  cube: `${P('M12 3.4 L20 7.6 V16.4 L12 20.6 L4 16.4 V7.6 Z', 'stroke-linejoin="round"')}${P('M4 7.6 L12 11.8 L20 7.6 M12 11.8 V20.6', 'stroke-linejoin="round"')}`,
  // 交通拥堵：道路 + 排队的车辆（前车挡住、后车紧跟）
  traffic: `${R(2.8, 8.6, 18.4, 9.6, 2.2)}${P('M8.4 8.6 V18.2 M15.6 8.6 V18.2', 'stroke-width="1.6"')}${R(4.4, 10.6, 3.2, 5.6, 1.2, f())}${R(10.2, 10.6, 3.2, 5.6, 1.2, f())}${R(16, 10.6, 3.2, 5.6, 1.2, f())}${C(19.6, 4.4, 2, f())}`,
  // 公共交通：正面巴士（与 transit 相同语义、略作简化）
  bus: `${R(4.4, 4.6, 15.2, 13, 2.6)}${P('M4.4 10.8 H19.6')}${C(8, 20.4, 1.5, f())}${C(16, 20.4, 1.5, f())}${P('M8.6 7.6 H15.4', 'stroke-linecap="round"')}`,
  // 供水：水滴 + 水波
  water: `${P('M12 3.4 C12 3.4 6.2 10.2 6.2 14.6 A5.8 5.8 0 0 0 17.8 14.6 C17.8 10.2 12 3.4 12 3.4 Z', 'stroke-linejoin="round"')}${P('M9.2 15.2 A2.9 2.9 0 0 0 12 17.6', 'stroke-linecap="round"')}`,
  // 电力：闪电
  power: `${P('M13.6 2.8 L5.6 13.6 H11.2 L10.2 21.2 L18.6 10.2 H12.8 Z', 'stroke-linejoin="round"')}`,
  // 垃圾处理：垃圾桶
  trash: `${P('M4.6 7 H19.4', 'stroke-linecap="round"')}${P('M9.2 7 V4.8 H14.8 V7', 'stroke-linejoin="round"')}${P('M6.4 7 L7.4 20.2 H16.6 L17.6 7', 'stroke-linejoin="round"')}${P('M10 10.6 V16.8 M14 10.6 V16.8', 'stroke-linecap="round"')}`,
  // 医疗：十字
  health: `${R(3.6, 3.6, 16.8, 16.8, 3.4)}${P('M12 8 V16 M8 12 H16', 'stroke-linecap="round"')}`,
  // 治安：盾牌 + 星
  police: `${P('M12 3.2 L19.4 6 V11.6 C19.4 16.2 16 19.4 12 21 C8 19.4 4.6 16.2 4.6 11.6 V6 Z', 'stroke-linejoin="round"')}${P('M12 8.2 L13.1 10.6 L15.7 10.9 L13.8 12.8 L14.3 15.4 L12 14.1 L9.7 15.4 L10.2 12.8 L8.3 10.9 L10.9 10.6 Z', f())}`,
  // 消防：火焰
  fire: `${P('M12 2.8 C12 2.8 17.8 8.6 17.8 14.4 A5.8 5.8 0 0 1 6.2 14.4 C6.2 11.4 8.2 9.4 8.2 9.4 C8.2 9.4 8.4 11.4 9.8 11.4 C11.6 11.4 12 9.6 12 7.6 C12 6 12 2.8 12 2.8 Z', 'stroke-linejoin="round"')}${P('M12 17.8 A2.4 2.4 0 0 0 14.4 15.4 C14.4 13.6 12 11.8 12 11.8 C12 11.8 9.6 13.6 9.6 15.4 A2.4 2.4 0 0 0 12 17.8 Z', f())}`,
  // 教育：学士帽
  school: `${P('M2.8 9.6 L12 5 L21.2 9.6 L12 14.2 Z', 'stroke-linejoin="round"')}${P('M6.6 11.8 V16 C6.6 16 9 18 12 18 C15 18 17.4 16 17.4 16 V11.8', 'stroke-linejoin="round"')}${P('M20 10.2 V15.6', 'stroke-linecap="round"')}`,
  // 休闲绿化：树
  leisure: `${P('M12 3.2 L17.6 10.4 H6.4 Z', 'stroke-linejoin="round"')}${P('M12 6.6 L18.6 15 H5.4 Z', 'stroke-linejoin="round"')}${P('M12 15 V21', 'stroke-linecap="round"')}`,
  // 污染：工厂烟囱 + 烟
  pollution: `${P('M3.4 20.6 V11 L9.2 11 V14.2 L14.2 14.2 V20.6 Z', 'stroke-linejoin="round"')}${P('M9.2 11 V5.2 H12.4 V14.2', 'stroke-linejoin="round"')}${P('M15.6 8.8 C16.6 7.4 18.4 7.4 19.4 8.8 C20.4 10.2 18.6 11.2 17.6 10.2', 'stroke-linecap="round"')}${P('M14.4 5 C15.2 4 16.6 4 17.4 5', 'stroke-linecap="round"')}`,
  // 噪音：喇叭 + 声波
  noise: `${P('M4 9.6 H7.6 L12.6 5.6 V18.4 L7.6 14.4 H4 Z', 'stroke-linejoin="round"')}${P('M15.8 9.2 A3.8 3.8 0 0 1 15.8 14.8', 'stroke-linecap="round"')}${P('M18.2 6.8 A7.6 7.6 0 0 1 18.2 17.2', 'stroke-linecap="round"')}`,
  // 地价：价签
  landprice: `${P('M12.8 3.4 H19.8 V10.4 L11.4 18.8 L5.2 12.6 Z', 'stroke-linejoin="round"')}${C(16.4, 6.8, 1.3, f())}${P('M5.2 12.6 L11.4 18.8', 'stroke-linecap="round"')}`,
  // 人口：两人剪影
  population: `${C(9, 8.2, 3.2)}${P('M3.4 19.6 C3.4 16.2 6 14.4 9 14.4 C12 14.4 14.6 16.2 14.6 19.6', 'stroke-linecap="round"')}${C(17, 9.6, 2.4)}${P('M15.8 14.8 C18.2 14.8 20.2 16.2 20.2 19', 'stroke-linecap="round"')}`,
  // 幸福度：笑脸
  happiness: `${C(12, 12, 8.4)}${C(9, 10, 1.15, f())}${C(15, 10, 1.15, f())}${P('M8.2 14.4 C9.4 16.8 14.6 16.8 15.8 14.4', 'stroke-linecap="round"')}`,
  // 综合服务：盾牌 + 对勾
  service: `${P('M12 3.2 L19.4 6 V11.6 C19.4 16.2 16 19.4 12 21 C8 19.4 4.6 16.2 4.6 11.6 V6 Z', 'stroke-linejoin="round"')}${P('M8.8 12.2 L11.2 14.6 L15.4 10', 'stroke-linecap="round" stroke-linejoin="round"')}`,
  // 旅游：相机（取景框 + 镜头）
  tourism: `${R(3.6, 7.4, 16.8, 11.6, 2.4)}${C(12, 13.2, 3.2)}${C(12, 13.2, 1.2, f())}${P('M8.4 7.4 L9.6 5 H14.4 L15.6 7.4', 'stroke-linejoin="round"')}${P('M17.6 10.4 H18.2', 'stroke-linecap="round"')}`,

  // -------------------------------------------------------------------------
  // 3) 服务设施（25 种）
  // -------------------------------------------------------------------------
  // 燃煤电厂：冷却塔 + 烟
  POWER: `${P('M5 20.4 H19')}${P('M7.6 20.4 L9.2 9.6 H14.6 L16.2 20.4 Z', 'stroke-linejoin="round"')}${P('M10.2 16.2 H13.6 M10.8 12.6 H13', 'stroke-linecap="round"')}${P('M10.4 6.6 C9.4 5.4 10.6 4.4 12 4.4 C12 3 13.8 2.8 14.4 4', 'stroke-linecap="round"')}`,
  // 风电：风机
  CLEANPOWER: `${P('M12 13.4 V21')}${P('M12 11.4 L12 3.2', 'stroke-linecap="round"')}${P('M13.4 12.6 L20.6 16.6', 'stroke-linecap="round"')}${P('M10.6 12.6 L3.4 16.6', 'stroke-linecap="round"')}${C(12, 11.6, 1.9, f())}${P('M9.4 21 H14.6', 'stroke-linecap="round"')}`,
  // 水厂：水池 + 水滴
  WATER: `${P('M3.6 13.6 H20.4 V20.4 H3.6 Z', 'stroke-linejoin="round"')}${P('M3.6 13.6 L5.4 9.6 H18.6 L20.4 13.6', 'stroke-linejoin="round"')}${P('M12 4.2 C12 4.2 9.2 8 9.2 10.2 A2.8 2.8 0 0 0 14.8 10.2 C14.8 8 12 4.2 12 4.2 Z', 'stroke-linejoin="round"')}${P('M6.8 17 H10.4', 'stroke-linecap="round"')}`,
  // 水塔：高架水箱 + 水滴
  WATERTOWER: `${P('M8.2 14.4 L6 21.4 M15.8 14.4 L18 21.4 M9 17.8 H15', 'stroke-linecap="round"')}${P('M6.8 8.2 H17.2 V14.4 H6.8 Z', 'stroke-linejoin="round"')}${P('M6.8 8.2 L12 3.2 L17.2 8.2', 'stroke-linejoin="round"')}${P('M12 10.2 C12 10.2 10.6 11.8 10.6 12.6 A1.4 1.4 0 0 0 13.4 12.6 C13.4 11.8 12 10.2 12 10.2 Z', f())}`,
  // 垃圾处理厂：厂房 + 烟囱 + 垃圾桶
  TRASH: `${P('M3 20.4 V13 H9.6 V20.4', 'stroke-linejoin="round"')}${P('M6.4 13 V7.4 H8.6 V13', 'stroke-linejoin="round"')}${P('M9.6 20.4 V16 H12.4', 'stroke-linejoin="round"')}${P('M13.8 10 H20.8', 'stroke-linecap="round"')}${P('M15.4 10 V7.6 H19.2 V10', 'stroke-linejoin="round"')}${P('M14.6 10 L15.4 20.4 H19.2 L20 10', 'stroke-linejoin="round"')}${P('M16.8 13 V17', 'stroke-linecap="round"')}`,
  // 回收中心：三箭头循环（简化为两段环 + 箭头）
  RECYCLE: `${P('M6.2 9.4 A6.4 6.4 0 0 1 17.8 9.4', 'stroke-linecap="round"')}${P('M17.8 9.4 L14.8 8.4 M17.8 9.4 L17.4 6.2', 'stroke-linecap="round" stroke-linejoin="round"')}${P('M17.8 14.6 A6.4 6.4 0 0 1 6.2 14.6', 'stroke-linecap="round"')}${P('M6.2 14.6 L9.2 15.6 M6.2 14.6 L6.6 17.8', 'stroke-linecap="round" stroke-linejoin="round"')}${P('M12 9.2 V11.6 M12 14.4 V14.6', 'stroke-linecap="round"')}`,
  // 社区诊所：小医疗十字建筑
  HEALTH: `${P('M4 20.2 V9.4 H20 V20.2 Z', 'stroke-linejoin="round"')}${P('M4 9.4 L12 4.4 L20 9.4', 'stroke-linejoin="round"')}${P('M12 11.4 V17.4 M9 14.4 H15', 'stroke-linecap="round"')}`,
  // 综合医院：高楼 + 十字
  HOSPITAL: `${P('M5 20.4 V4.6 H19 V20.4 Z', 'stroke-linejoin="round"')}${P('M12 7.8 V13.8 M9 10.8 H15', 'stroke-linecap="round"')}${P('M9.4 20.4 V16.4 H14.6 V20.4')}${P('M8 7.4 H8.2 M15.8 7.4 H16', 'stroke-linecap="round"')}`,
  // 警察局：警徽（盾 + 横杠）
  POLICE: `${P('M12 3.2 L19.4 6 V11.6 C19.4 16.2 16 19.4 12 21 C8 19.4 4.6 16.2 4.6 11.6 V6 Z', 'stroke-linejoin="round"')}${P('M8.2 10.4 H15.8', 'stroke-linecap="round"')}${P('M8.2 14.2 H15.8', 'stroke-linecap="round"')}${C(12, 12.3, 1.9, f())}`,
  // 公安分局：盾 + 星（较大）
  POLICE_HQ: `${P('M12 2.8 L20 5.8 V11.8 C20 16.6 16.4 19.8 12 21.4 C7.6 19.8 4 16.6 4 11.8 V5.8 Z', 'stroke-linejoin="round"')}${P('M12 8 L13.3 10.8 L16.3 11.2 L14.1 13.4 L14.7 16.4 L12 14.9 L9.3 16.4 L9.9 13.4 L7.7 11.2 L10.7 10.8 Z', f())}`,
  // 消防站：火焰（外层火舌 + 内焰）+ 底座
  FIRE: `${P('M12.4 3 C12.4 3 17.2 7.6 17.2 13.2 A5.2 5.2 0 0 1 6.8 13.2 C6.8 10.8 8.4 9.2 8.4 9.2 C8.4 9.2 8.8 11 10.2 11 C11.6 11 12.4 9.4 12.4 7.6 C12.4 5.6 12.4 3 12.4 3 Z', 'stroke-linejoin="round"')}${P('M12 17.6 A2.2 2.2 0 0 0 14.2 15.4 C14.2 13.6 12 12 12 12 C12 12 9.8 13.6 9.8 15.4 A2.2 2.2 0 0 0 12 17.6 Z', f())}`,
  // 特勤消防站：火焰 + 盾
  FIRE_STATION: `${P('M12 3.4 L19.2 6.2 V11.6 C19.2 16.2 15.8 19.4 12 21 C8.2 19.4 4.8 16.2 4.8 11.6 V6.2 Z', 'stroke-linejoin="round"')}${P('M12 7.4 C12 7.4 15 10.6 15 13.4 A3 3 0 0 1 9 13.4 C9 12 10.2 10.8 10.2 10.8 C10.2 10.8 10.4 12 11.2 12 C12 12 12 10.6 12 9.6 Z', f())}`,
  // 公交总站：车库屋顶 + 巴士
  BUS_DEPOT: `${P('M3.6 10.2 L12 5 L20.4 10.2', 'stroke-linejoin="round" stroke-linecap="round"')}${R(5.6, 10.2, 12.8, 9, 2.2)}${P('M5.6 15 H18.4')}${C(8.6, 20.6, 1.4, f())}${C(15.4, 20.6, 1.4, f())}`,
  // 地铁站：隧道拱门 + 轨道
  METRO_STATION: `${P('M5 20.4 V11 A7 7 0 0 1 19 11 V20.4', 'stroke-linejoin="round"')}${P('M9 20.4 L10.4 16.2 H13.6 L15 20.4', 'stroke-linejoin="round"')}${P('M9.4 10.6 H14.6', 'stroke-linecap="round"')}${C(12, 16.8, 1.2, f())}`,
  // 火车站：火车头正面
  TRAIN_STATION: `${R(5, 4.4, 14, 12.4, 3)}${P('M5 11 H19')}${P('M8 7.6 H16', 'stroke-linecap="round"')}${P('M8.6 16.8 L6.4 21 M15.4 16.8 L17.6 21', 'stroke-linecap="round"')}${C(8.6, 13.6, 1.1, f())}${C(15.4, 13.6, 1.1, f())}`,
  // 机场：飞机
  AIRPORT: `${P('M12 2.8 C12.8 2.8 13.2 3.6 13.2 4.6 V9.2 L20.4 13.4 V15.4 L13.2 13.4 V17.6 L15.6 19.2 V20.6 L12 19.6 L8.4 20.6 V19.2 L10.8 17.6 V13.4 L3.6 15.4 V13.4 L10.8 9.2 V4.6 C10.8 3.6 11.2 2.8 12 2.8 Z', 'stroke-linejoin="round"')}`,
  // 货运港口：船锚
  PORT: `${C(12, 5.4, 1.8)}${P('M12 7.2 V20.4')}${P('M8.4 10 H15.6', 'stroke-linecap="round"')}${P('M4.6 14.2 C4.6 18 8 20.4 12 20.4 C16 20.4 19.4 18 19.4 14.2', 'stroke-linecap="round"')}${P('M4.6 14.2 L3.4 12.8 M4.6 14.2 L6.6 13.6 M19.4 14.2 L20.6 12.8 M19.4 14.2 L17.4 13.6', 'stroke-linecap="round"')}`,
  // 小学：铅笔 + 课本
  SCHOOL: `${P('M5 19.2 H19', 'stroke-linecap="round"')}${R(5.4, 5, 13.2, 10.2, 1.6)}${P('M12 5 V15.2')}${P('M8.2 8.2 H9.6 M14.4 8.2 H15.8 M8.2 11.4 H9.6 M14.4 11.4 H15.8', 'stroke-linecap="round"')}`,
  // 中学：展开的书
  HIGH: `${P('M3.8 6.4 C6.4 5.2 9.6 5.2 12 6.8 C14.4 5.2 17.6 5.2 20.2 6.4 V18.6 C17.6 17.4 14.4 17.4 12 19 C9.6 17.4 6.4 17.4 3.8 18.6 Z', 'stroke-linejoin="round"')}${P('M12 6.8 V19')}`,
  // 大学：学士帽 + 书本
  UNIVERSITY: `${P('M2.8 8.4 L12 4 L21.2 8.4 L12 12.8 Z', 'stroke-linejoin="round"')}${P('M7 11 V15.6 H17 V11', 'stroke-linejoin="round"')}${P('M19.6 9.4 V14.6', 'stroke-linecap="round"')}${P('M7 19.4 H17', 'stroke-linecap="round"')}`,
  // 体育馆：场馆（弧顶 + 入口）
  SPORTS: `${P('M3.6 20.2 V12 C3.6 8.4 7.4 6 12 6 C16.6 6 20.4 8.4 20.4 12 V20.2 Z', 'stroke-linejoin="round"')}${P('M8 20.2 V15.6 A4 4 0 0 1 16 15.6 V20.2', 'stroke-linejoin="round"')}${P('M9.4 9.6 H14.6', 'stroke-linecap="round"')}`,
  // 图书馆：书架（三本书）
  LIBRARY: `${R(5, 4.4, 3.4, 15.2, 0.9)}${R(9.8, 6.4, 3.4, 13.2, 0.9)}${P('M14.8 4.8 L18.4 5.8 L15.4 20.4 L12.4 19.6 Z', 'stroke-linejoin="round"')}${P('M4 20.4 H20')}`,
  // 公园：树 + 草地
  PARK: `${P('M12 3.4 L17 10.4 H7 Z', 'stroke-linejoin="round"')}${P('M12 6.8 L18.4 15 H5.6 Z', 'stroke-linejoin="round"')}${P('M12 15 V20.6', 'stroke-linecap="round"')}${P('M4.6 20.6 H19.4', 'stroke-linecap="round"')}`,
  // 中央公园：大公园（喷泉/树 + 花坛）
  PARK_LARGE: `${C(12, 8.4, 4.2)}${P('M12 3.2 V2.6 M12 12.6 V13.4', 'stroke-linecap="round"')}${P('M4 20.6 C5.4 17.4 8.6 16.4 12 16.4 C15.4 16.4 18.6 17.4 20 20.6', 'stroke-linejoin="round"')}${P('M8.4 20.6 V17.6 M15.6 20.6 V17.6', 'stroke-linecap="round"')}`,
  // 污水处理厂：沉淀池 + 波浪
  TREATMENT: `${P('M3.6 13.6 H20.4 V20.4 H3.6 Z', 'stroke-linejoin="round"')}${P('M6.4 17 L8.2 15.4 L10 17 L11.8 15.4 L13.6 17 L15.4 15.4 L17.2 17', 'stroke-linecap="round" stroke-linejoin="round"')}${P('M12 10.6 C12 10.6 8.4 7.4 12 4 C15.6 7.4 12 10.6 12 10.6 Z', 'stroke-linejoin="round"')}`,
  // 垃圾焚烧厂：焚烧炉 + 高烟囱 + 火焰
  INCINERATOR: `${P('M4 20.4 V13.6 H11.6 V20.4', 'stroke-linejoin="round"')}${P('M15 20.4 V5.2 H17.4 V20.4', 'stroke-linejoin="round"')}${P('M16.2 5.2 C17.4 3.8 18.6 4.6 19 6', 'stroke-linecap="round"')}${P('M7.8 16.4 C7.8 16.4 9.4 14.4 9.4 12.8 C9.4 11.6 8.6 10.8 8.6 10.8 C8.6 10.8 10.8 11.4 10.8 13.4 C10.8 15 9.4 16.4 9.4 16.4 Z', 'stroke-linejoin="round"')}${C(7.8, 18.8, 0.9, f())}${P('M12.6 10.2 H15.2', 'stroke-linecap="round"')}`,
  // 大型医院：双塔楼 + 大十字 + 停机坪圆环
  BIG_HOSPITAL: `${P('M4.4 20.4 V8.4 H10.4 V20.4', 'stroke-linejoin="round"')}${P('M13.6 20.4 V10.4 H19.6 V20.4', 'stroke-linejoin="round"')}${P('M7.4 12.4 V15.4 M5.9 13.9 H8.9', 'stroke-linecap="round"')}${C(16.6, 5.4, 2.4)}${P('M16.6 3.6 V7.2 M14.8 5.4 H18.4', 'stroke-linecap="round"')}${P('M6.6 20.4 V17 H8.2 V20.4 M15.8 20.4 V16.4 H17.4 V20.4', 'stroke-linejoin="round"')}`,
  // 派出所：小警徽（盾 + 单横杠 + 点）
  POLICE_BUREAU: `${P('M12 3.8 L18.6 6.4 V11.6 C18.6 15.8 15.6 18.8 12 20.2 C8.4 18.8 5.4 15.8 5.4 11.6 V6.4 Z', 'stroke-linejoin="round"')}${P('M8.8 11 H15.2', 'stroke-linecap="round"')}${C(12, 14.4, 1.5, f())}`,
  // 消防总队：大盾 + 火焰 + 星
  FIRE_BRIGADE: `${P('M12 2.6 L20.2 5.8 V11.8 C20.2 16.8 16.2 20.2 12 21.8 C7.8 20.2 3.8 16.8 3.8 11.8 V5.8 Z', 'stroke-linejoin="round"')}${P('M12 7.4 C12 7.4 15.4 10.8 15.4 14 A3.4 3.4 0 0 1 8.6 14 C8.6 12.4 10 11 10 11 C10 11 10.2 12.4 11 12.4 C11.8 12.4 12 11 12 10 Z', 'stroke-linejoin="round"')}${C(12, 16.8, 0.9, f())}`,

  // -------------------------------------------------------------------------
  // 4) 公共交通（5 种线路）
  // -------------------------------------------------------------------------
  busLine: `${R(5, 4.4, 14, 12.4, 2.6)}${P('M5 10.6 H19')}${C(8, 19.4, 1.6, f())}${C(16, 19.4, 1.6, f())}${P('M8.6 7.6 H15.4', 'stroke-linecap="round"')}`,
  taxiLine: `${P('M4.6 15.6 L6.4 10.4 H17.6 L19.4 15.6 Z', 'stroke-linejoin="round"')}${P('M4.6 15.6 V18.4 H6.8 V15.6 M17.2 15.6 V18.4 H19.4 V15.6', 'stroke-linejoin="round"')}${R(9.6, 6.4, 4.8, 2.4, 0.8, f())}${C(8, 17.6, 1.2, f())}${C(16, 17.6, 1.2, f())}`,
  metroLine: `${P('M4.6 20.4 V11 A7.4 7.4 0 0 1 19.4 11 V20.4', 'stroke-linejoin="round"')}${P('M8.6 20.4 L10.2 15.8 H13.8 L15.4 20.4', 'stroke-linejoin="round"')}${P('M9 10.6 H15', 'stroke-linecap="round"')}${C(12, 16.8, 1.3, f())}`,
  railLine: `${P('M5.4 14.4 H18.6', 'stroke-linecap="round"')}${P('M7.4 14.4 L9.4 6.4 H14.6 L16.6 14.4', 'stroke-linejoin="round"')}${R(9.4, 9.4, 5.2, 3, 0.8)}${C(8.4, 17.4, 1.4, f())}${C(15.6, 17.4, 1.4, f())}${P('M8.2 20.4 H15.8', 'stroke-linecap="round"')}`,
  freightLine: `${P('M3.4 16.4 V8.4 H13.4 V16.4', 'stroke-linejoin="round"')}${P('M13.4 10.8 H17.6 L20.4 13.6 V16.4 H13.4', 'stroke-linejoin="round"')}${C(7.6, 18.6, 1.7, f())}${C(16.6, 18.6, 1.7, f())}${P('M6.6 11.4 H10.2', 'stroke-linecap="round"')}`,

  // -------------------------------------------------------------------------
  // 5) 分区徽标（住宅/商业/工业，白色小图标，底色由 CSS 决定）
  // -------------------------------------------------------------------------
  zoneR: `${P('M4 11.4 L12 4.6 L20 11.4', 'stroke-linecap="round" stroke-linejoin="round"')}${P('M6.4 10.2 V19.4 H17.6 V10.2', 'stroke-linejoin="round"')}${P('M10.4 19.4 V14.4 H13.6 V19.4', 'stroke-linejoin="round"')}`,
  zoneC: `${P('M4.6 9.4 H19.4 L18.4 5.4 H5.6 Z', 'stroke-linejoin="round"')}${P('M5.6 9.4 V19.4 H18.4 V9.4', 'stroke-linejoin="round"')}${P('M9 13.4 H15 M9 16.4 H15', 'stroke-linecap="round"')}`,
  zoneI: `${P('M3.6 19.4 V12.4 L8 15 V12.4 L12.4 15 V12.4 L16.8 15 V8.4 H20.4 V19.4 Z', 'stroke-linejoin="round"')}${P('M19.6 8.4 V4.4', 'stroke-linecap="round"')}`,
};

// 兼容别名：图标名 → 规范名
const ALIAS = {
  none: 'cube',      // 白模
  zone: 'zone',
  transport: 'bus',
  garbage: 'trash',  // 垃圾处理视图
  edu: 'school',
  park: 'leisure',
  landValue: 'landprice',
  // 设施 icon 字段（FAC_DEF[].icon）是单字，映射到同名 SVG 或语义别名
  电: 'POWER', 风: 'CLEANPOWER', 水: 'WATER', 塔: 'WATERTOWER', 垃: 'TRASH', 焚: 'INCINERATOR', 回: 'RECYCLE',
  医: 'HEALTH', 院: 'HOSPITAL', 大:'BIG_HOSPITAL', 警: 'POLICE', 派: 'POLICE', 局: 'POLICE_HQ', 公: 'POLICE_BUREAU', 消: 'FIRE', 勤: 'FIRE_STATION', 总: 'FIRE_BRIGADE',
  巴: 'BUS_DEPOT', 铁: 'METRO_STATION', 火: 'TRAIN_STATION', 空: 'AIRPORT', 港: 'PORT',
  小: 'SCHOOL', 中: 'HIGH', 大: 'UNIVERSITY', 体: 'SPORTS', 书: 'LIBRARY',
  园: 'PARK', 央: 'PARK_LARGE', 净: 'TREATMENT',
};

/** 顶栏大类 → 图标名 */
export const CAT_ICON = {
  inspect: 'inspect', road: 'road', zone: 'zone', facility: 'facility',
  transit: 'transit', land: 'land', terrain: 'terrain', policy: 'policy', demolish: 'demolish',
};

/** 数据视图 key → 图标名 */
export const VIEW_ICON = {
  none: 'cube', zone: 'zone', traffic: 'traffic', transit: 'bus',
  water: 'water', power: 'power', garbage: 'trash',
  health: 'health', police: 'police', fire: 'fire', school: 'school', leisure: 'leisure',
  pollution: 'pollution', noise: 'noise', land: 'landprice',
  population: 'population', happiness: 'happiness', service: 'service', tourism: 'tourism',
};

/** 公交线路类型 → 图标名 */
export const TRANSIT_ICON = {
  bus: 'busLine', taxi: 'taxiLine', metro: 'metroLine', rail: 'railLine', freight: 'freightLine',
};

/** 菜单项图标（语义化：导出/导入用上下箭头托盘，重载用循环箭头，字体用字母 A） */
export const MENU_ICON = {
  load: 'undo', save: 'save', exportFile: 'export', importFile: 'import',
  preset: 'refresh', newMap: 'terrain', clear: 'trash', help: 'help', font: 'font', github: 'github',
};

/** 图标名解析（别名 → 规范名） */
export function iconKey(name) {
  if (!name) return 'help';
  const k = ALIAS[name] || name;
  return ICONS[k] ? k : 'help';
}

/** 是否定义了该图标 */
export function hasIcon(name) {
  return !!ICONS[ALIAS[name] || name];
}

/**
 * 生成 SVG 字符串。
 * @param {string} name 图标名（见 ICONS / ALIAS）
 * @param {number} size 像素尺寸（默认 16）
 * @param {string} cls 额外 class（如 'ic'）
 */
export function iconSvg(name, size = 16, cls = '') {
  const body = ICONS[iconKey(name)];
  return `<svg class="ic${cls ? ' ' + cls : ''}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

/** 图标名清单（测试用：确保全部图标都非空且都是合法 SVG 片段） */
export function iconNames() {
  return Object.keys(ICONS);
}

/** 原始路径内容（测试用：校验非空） */
export function iconBody(name) {
  return ICONS[iconKey(name)];
}

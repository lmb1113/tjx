// 鼠标指针（光标）方案：按当前工具切换成对应的 SVG 指针（内联 data URL，无外部依赖）
// 每个光标返回 { url, hx, hy, fallback }：url 是 CSS cursor 的 url(...)，hx/hy 是热点像素，fallback 是浏览器兜底关键字
// 设计原则：白模/浅灰地面上也要看得清 → 所有图形统一「白色描边 + 深色/高饱和填充」；尺寸 36×36（浏览器上限 128）

const VB = '0 0 36 36';
/** 把一个 SVG 片段包成 data URL */
function svg(inner, w = 36, h = 36) {
  const s = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${VB}">${inner}</svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s);
}

/** 统一描边属性：白色描边压在填充下面（paint-order=stroke），保证深浅背景都清楚 */
const HALO = 'stroke="#ffffff" stroke-width="2.4" stroke-linejoin="round" paint-order="stroke"';
const DARK = '#1d2630';
const STEEL = '#8b97a6';
const YEL = '#f2c14e';

/**
 * 带白色外描边的深色线条（用于推臂/放大镜柄/锤柄等“线条型”部件）：
 * 不能把 HALO 直接拼到已有 stroke=... 的元素上——会出现重复的 stroke / stroke-width 属性，
 * 浏览器解析 SVG 时重复属性属于致命错误，整张光标图会直接不显示。
 * 做法：外层粗白线（描边） + 内层深色细线（本体）。
 */
function darkLine(d, w, haloW = 2.8) {
  return `<path d="${d}" fill="none" stroke="#ffffff" stroke-width="${w + haloW}" stroke-linecap="round"/>` +
         `<path d="${d}" fill="none" stroke="${DARK}" stroke-width="${w}" stroke-linecap="round"/>`;
}

// ---------------------------------------------------------------------------
// 图标片段
// ---------------------------------------------------------------------------
/** 推土机（拆除）：侧视，车头与铲刀朝右；热点在铲刀前缘（31,21） */
function bulldozer(moving) {
  // 履带 + 负重轮 + 履带纹
  const tread = `<g>
     <rect x="4.8" y="20.2" width="18.4" height="7.0" rx="3.5" fill="#2f3a46" ${HALO}/>
     <circle cx="8.9" cy="23.7" r="1.9" fill="${STEEL}"/>
     <circle cx="14.0" cy="23.7" r="1.9" fill="${STEEL}"/>
     <circle cx="19.1" cy="23.7" r="1.9" fill="${STEEL}"/>
     <circle cx="8.9" cy="23.7" r="0.7" fill="#2f3a46"/>
     <circle cx="14.0" cy="23.7" r="0.7" fill="#2f3a46"/>
     <circle cx="19.1" cy="23.7" r="0.7" fill="#2f3a46"/>
   </g>`;
  // 作业态（按住拖拽）：铲刀前扬尘 + 车后运动线
  const dust = moving
    ? `<circle cx="32.4" cy="27.4" r="1.7" fill="#e6d9bd"/>
       <circle cx="34.3" cy="24.6" r="1.1" fill="#e6d9bd" opacity="0.85"/>
       <path d="M3.8 28.4 l-2.2 0.5 M3.2 25.0 l-2.0 0.8 M4.4 21.6 l-1.8 1.0" stroke="#1d2630" stroke-width="1.6" stroke-linecap="round" opacity="0.85"/>`
    : '';
  // 铲刀整体略前移（作业态更有“推”的感觉）
  const bx = moving ? 0.6 : 0;
  return `
    <!-- 履带（先画，被车身压住上缘） -->
    ${tread}
    <!-- 车身 -->
    <rect x="7.2" y="13.2" width="12.6" height="7.6" rx="1.8" fill="${YEL}" ${HALO}/>
    <!-- 驾驶室（在车身后上方） -->
    <rect x="8.6" y="5.8" width="7.6" height="8.0" rx="1.5" fill="${YEL}" ${HALO}/>
    <rect x="10.1" y="7.4" width="4.2" height="3.8" rx="0.8" fill="#cfe6f5"/>
    <!-- 排气管 -->
    <rect x="17.6" y="7.4" width="1.9" height="4.4" rx="0.8" fill="${DARK}" ${HALO}/>
    <!-- 推臂：从车身伸到铲刀背面 -->
    ${darkLine('M19.4 17.0 L26.0 20.0', 2.6, 2.4)}
    <!-- 铲刀：大弧面在车头最右侧，前缘在 x≈31（热点落在这里） -->
    <g transform="translate(${bx} 0)">
      <path d="M25.2 10.2 H26.4 C29.6 10.2 31.2 12.4 31.2 15.4 V26.4 C31.2 29.4 29.6 31.6 26.4 31.6 H25.2 Z"
            fill="${YEL}" ${HALO}/>
      <path d="M27.6 13.2 V28.6" stroke="${DARK}" stroke-width="1.3" stroke-linecap="round" opacity="0.5"/>
    </g>
    ${dust}
  `;
}

/** 放大镜（查看信息） */
function magnifier() {
  return `
    <circle cx="15" cy="14.6" r="7.4" fill="#dff0ff" ${HALO}/>
    <circle cx="15" cy="14.6" r="4.2" fill="none" stroke="#3f7fd6" stroke-width="1.8"/>
    ${darkLine('M20.4 20 l6.4 6.6', 3.4, 2.8)}
  `;
}

/** 路面板（修路）：斜视的一小段路面 + 中心虚线 */
function roadTile() {
  return `
    <path d="M6 25 L14 9 H31 L23 25 Z" fill="#4a5564" ${HALO}/>
    <path d="M14.2 10.4 L7.6 24 M18.6 10.4 L12 24 M23 10.4 L16.4 24 M27.4 10.4 L20.8 24"
          stroke="#f2d06b" stroke-width="1.5" stroke-dasharray="3 2.4" stroke-linecap="round"/>
  `;
}

/** 分区方块（住宅/商业/工业）：底色 + 白色图标 */
function zoneBadge(kind) {
  const col = kind === 'R' ? '#5ab552' : kind === 'C' ? '#4a90e2' : '#d9b32c';
  let glyph = '';
  if (kind === 'R') {
    // 小房子
    glyph = `<path d="M11.5 18.2 L18 12.2 L24.5 18.2 V25 H11.5 Z" fill="#fff"/>
             <rect x="16.2" y="20.2" width="3.6" height="4.8" fill="${col}"/>`;
  } else if (kind === 'C') {
    // 店铺：遮阳棚 + 门窗
    glyph = `<rect x="11.5" y="16.6" width="13" height="8.4" fill="#fff"/>
             <path d="M11.2 16.6 h13.6 l1.3 2.6 h-16.2 z" fill="#dbe9ff"/>
             <rect x="14" y="20.2" width="3.2" height="4.8" fill="${col}"/>
             <rect x="19" y="20.2" width="3.4" height="2.6" fill="${col}"/>`;
  } else {
    // 工厂：锯齿屋顶 + 烟囱
    glyph = `<path d="M11.5 25 V17.4 l4 2.4 v-2.4 l4 2.4 v-2.4 l5 3 V25 Z" fill="#fff"/>
             <rect x="23" y="11.2" width="3" height="6" fill="#fff"/>`;
  }
  return `
    <rect x="5.5" y="6.5" width="25" height="25" rx="6" fill="${col}" ${HALO}/>
    ${glyph}
  `;
}

/** 取消分区（橡皮擦） */
function eraser() {
  return `
    <rect x="7" y="13.5" width="22" height="13" rx="3.2" fill="#6b7785" ${HALO}/>
    <path d="M7 17.5 H29" stroke="#ffffff" stroke-width="1.6" opacity="0.85"/>
    <path d="M12.5 22.4 h9" stroke="#ffffff" stroke-width="2" stroke-linecap="round" opacity="0.9"/>
  `;
}

/** 设施（锤子 = 建造） */
function hammer() {
  return `
    ${darkLine('M10.6 12.4 L22.8 24.6', 3.6, 2.8)}
    <path d="M18.6 7.2 l9.2 5.4 -3.4 4.4 -8.8 -5.6 z" fill="#9fb3c8" ${HALO}/>
    <path d="M27.8 12.6 l3.2 -2.2 -1.6 -3.4 -3.4 2.6 z" fill="#c7d3e0" ${HALO}/>
  `;
}

/** 红绿灯 */
function trafficLight() {
  return `
    <rect x="13.2" y="5.6" width="9.6" height="19.5" rx="3.4" fill="${DARK}" ${HALO}/>
    <circle cx="18" cy="10.2" r="2.2" fill="#ef4444"/>
    <circle cx="18" cy="15.4" r="2.2" fill="#f5c542"/>
    <circle cx="18" cy="20.6" r="2.2" fill="#22d36b"/>
    <rect x="17" y="24.6" width="2" height="6.4" fill="${STEEL}" ${HALO}/>
  `;
}

/** 公共交通（巴士/出租车/货运/地铁/铁路 共用一套外形，颜色区分） */
function transitBadge(color, kind) {
  const isRail = kind === 'metro' || kind === 'rail';
  const body = isRail
    ? `<rect x="7.5" y="10.2" width="21" height="14.4" rx="4" fill="${color}" ${HALO}/>
       <rect x="10.2" y="12.8" width="6.6" height="5" rx="1.2" fill="#dff0ff"/>
       <rect x="19.2" y="12.8" width="6.6" height="5" rx="1.2" fill="#dff0ff"/>
       <path d="M10 28 l3.4 -3.6 M26 28 l-3.4 -3.6 M13 28.4 H23" stroke="${DARK}" stroke-width="2" stroke-linecap="round"/>`
    : `<rect x="7.5" y="11.2" width="21" height="12.8" rx="3.6" fill="${color}" ${HALO}/>
       <rect x="10.2" y="13.6" width="6.4" height="4.4" rx="1.1" fill="#dff0ff"/>
       <rect x="19.2" y="13.6" width="6.4" height="4.4" rx="1.1" fill="#dff0ff"/>
       <circle cx="12.4" cy="24.8" r="2.4" fill="${DARK}" ${HALO}/>
       <circle cx="23.6" cy="24.8" r="2.4" fill="${DARK}" ${HALO}/>
       <rect x="14.4" y="9.0" width="7" height="2.6" rx="1.1" fill="${color}" ${HALO}/>`;
  return body;
}

/** 购买地块（地契 + 放大镜/加号：一张地契卷轴带金色印章与 “+” 标记） */
function landDeed() {
  return `
    <rect x="6.5" y="9.5" width="19" height="14.5" rx="2.2" fill="#f3f6fa" ${HALO}/>
    <rect x="6.5" y="9.5" width="19" height="14.5" rx="2.2" fill="none" stroke="#9fb0c2" stroke-width="1.2"/>
    <path d="M9.6 13.6 h10.5 M9.6 16.8 h12.5 M9.6 20 h7.5" stroke="#7d8fa3" stroke-width="1.4" stroke-linecap="round"/>
    <circle cx="24.5" cy="21.2" r="3.6" fill="${YEL}" ${HALO}/>
    <path d="M24.5 19.2 v4 M22.5 21.2 h4" stroke="${DARK}" stroke-width="1.6" stroke-linecap="round"/>
  `;
}

/** 地形编辑（铁锹 + 小土坡：一铲土 + 起伏的地面） */
function terrainShovel() {
  return `
    <path d="M5 27.5 q4.5 -8 9 0 q4 -6.5 8 0 q3.5 -4.5 7 0 v3.5 h-24 z" fill="#7fb069" ${HALO}/>
    ${darkLine('M20.4 6.6 l6.4 6.4', 2.4, 2.6)}
    <path d="M23.6 14.4 l3.6 -3.6 l3.2 3.2 l-4.2 4.6 a2 2 0 0 1 -2.8 0 l-1 -1 a2 2 0 0 1 1.2 -3.2 z" fill="${YEL}" ${HALO}/>
  `;
}

/** 节点编辑（四向箭头 + 小圆点） */
function nodeMove() {
  return `
    <g fill="${YEL}" ${HALO}>
      <circle cx="18" cy="18" r="4.2"/>
    </g>
    <g fill="${DARK}">
      <circle cx="18" cy="18" r="2.1"/>
    </g>
    ${darkLine('M18 6.5 V11', 2.6, 2.4)}
    ${darkLine('M18 25 V29.5', 2.6, 2.4)}
    ${darkLine('M6.5 18 H11', 2.6, 2.4)}
    ${darkLine('M25 18 H29.5', 2.6, 2.4)}
  `;
}

/** 单行道（箭头圆牌） */
function oneWay() {
  return `
    <circle cx="18" cy="18" r="10.5" fill="${YEL}" ${HALO}/>
    <path d="M11.5 18 H23 M18.5 12.5 L24 18 L18.5 23.5" fill="none" stroke="${DARK}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
  `;
}

/** 车道设置（三条平行车道线 + 箭头） */
function laneEdit() {
  return `
    <rect x="8" y="8" width="20" height="20" rx="5" fill="${YEL}" ${HALO}/>
    <path d="M12.5 13.5 H23.5 M12.5 18 H23.5 M12.5 22.5 H23.5" stroke="${DARK}" stroke-width="2" stroke-linecap="round" stroke-dasharray="4 2.6"/>
    <path d="M19.5 10.5 L23 14 L19.5 17.5" fill="none" stroke="${DARK}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
  `;
}

// ---------------------------------------------------------------------------
// 光标表
// ---------------------------------------------------------------------------
const C = {};
const def = (key, inner, hx, hy, fallback = 'pointer') => {
  C[key] = { url: svg(inner), hx, hy, fallback };
};

def('inspect', magnifier(), 15, 15);                 // 热点在镜片中心
def('demolish', bulldozer(false), 31, 21, 'pointer'); // 热点在铲刀前缘
def('demolishActive', bulldozer(true), 31, 21, 'pointer');
def('road', roadTile(), 18, 18);
def('zoneR', zoneBadge('R'), 18, 18);
def('zoneC', zoneBadge('C'), 18, 18);
def('zoneI', zoneBadge('I'), 18, 18);
def('dezone', eraser(), 18, 18);
def('facility', hammer(), 18, 18);
def('signal', trafficLight(), 18, 18);
def('land', landDeed(), 16, 16);
def('terrain', terrainShovel(), 14, 22);
def('nodeedit', nodeMove(), 18, 18);
def('oneway', oneWay(), 18, 18);
def('laneedit', laneEdit(), 18, 18);
def('transit_bus', transitBadge('#f08c00', 'bus'), 18, 18);
def('transit_taxi', transitBadge('#e6b422', 'taxi'), 18, 18);
def('transit_freight', transitBadge('#cbd5e1', 'bus'), 18, 18);
def('transit_metro', transitBadge('#8b5cf6', 'metro'), 18, 18);
def('transit_rail', transitBadge('#64748b', 'rail'), 18, 18);

export const CURSORS = C;

/** 当前工具 → 光标 key（不依赖 DOM，纯函数，便于测试） */
export function cursorKeyFor(tool, opts = {}) {
  if (tool === 'demolish') return 'demolish';
  if (tool === 'road') return 'road';
  if (tool === 'zone') return opts.zoneType === 2 ? 'zoneC' : opts.zoneType === 3 ? 'zoneI' : 'zoneR';
  if (tool === 'dezone') return 'dezone';
  if (tool === 'facility') return 'facility';
  if (tool === 'signal') return 'signal';
  if (tool === 'nodeedit') return 'nodeedit';
  if (tool === 'oneway') return 'oneway';
  if (tool === 'laneedit') return 'laneedit';
  if (tool === 'land') return 'land';
  if (tool === 'terrain') return 'terrain';
  if (tool === 'transit') {
    const k = 'transit_' + (opts.transitKind || 'bus');
    return C[k] ? k : 'transit_bus';
  }
  if (tool === 'route') {
    const k = 'transit_' + (opts.routeType || 'metro');
    return C[k] ? k : 'transit_metro';
  }
  return 'inspect';
}

/** 生成可直接写入 style.cursor 的字符串：`url(...) hx hy, fallback` */
export function cursorCss(key) {
  const c = C[key] || C.inspect;
  return `url("${c.url}") ${c.hx} ${c.hy}, ${c.fallback}`;
}

/** 给 DOM 元素套上光标（渲染层调用；Node 测试里不会调用） */
export function applyCursor(el, key) {
  if (!el || !el.style) return;
  el.style.cursor = cursorCss(key);
}

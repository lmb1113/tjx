// 底部「细类」面板：按当前大类（道路 / 分区 / 设施 / 公共交通）生成按钮 HTML
// 纯函数（不依赖 DOM），便于测试与在 UIManager 里复用。
import { FAC_DEF, FAC_GROUPS, ZONE_DEF, Z_R, Z_C, Z_I, ROAD_DEF, ROAD_ORDER, ZGRID, ZCELL, ZONE_DEPTH, PARCEL, PARCEL_COUNT, LAND, COV_UNIT, FAC_MAX_LV } from '../sim/constants.js';
import { POLICY_LIST } from '../sim/policy.js';
import { iconSvg, TRANSIT_ICON } from './icons.js';
import { interchangeList } from '../sim/interchange.js';

function fmt(n) { return Math.round(n).toLocaleString('en-US'); }

const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** 一个通用小按钮 */
function btn(attr, val, label, title, on) {
  return `<button class="sub-btn${on ? ' on' : ''}" ${attr}="${val}" title="${esc(title || '')}">${label}</button>`;
}

/** 交通（道路）大类的 TAB：道路类型 / 轨道 / 走线与吸附 / 精细编辑 —— 一次只显示一个 TAB 的内容，避免面板过高 */
export const TRAFFIC_TABS = [
  { key: 'road', label: '道路', title: '地面道路类型：街巷 / 集散·主干 / 快速·过境' },
  { key: 'ic', label: '立交模板', title: '立交桥 / 环岛 / 互通一键铺设（环岛·跨线桥·菱形立交·苜蓿叶立交）' },
  { key: 'track', label: '轨道', title: '地铁轨 / 铁路轨（与道路同一套修路工具）' },
  { key: 'opts', label: '走线与吸附', title: '修路模式（曲线/直线）、道路高度、角度吸附、对齐、长度吸附、端点吸附' },
  { key: 'edit', label: '精细编辑', title: '红绿灯 / 节点编辑 / 单行道 / 车道 / 笔刷' },
];

/**
 * 工具 / 道路选择发生变化后，交通面板应该「自动切到」哪个 TAB（返回 null = 保持用户当前 TAB）。
 *   - 红绿灯 / 节点编辑 / 单行道 / 车道 → 精细编辑 TAB
 *   - 选中轨道（地铁轨 9 / 铁路轨 10）→ 轨道 TAB
 *   - 从轨道或精细编辑类工具切回普通道路 → 道路 TAB（否则看不到当前选中的路）
 * 用户自己点 TAB 时不会被强制弹回（由 UIManager 只在工具/道路类型变化时调用本函数）。
 */
export function roadTabFor(app, prev = {}) {
  const tool = app && app.tool;
  if (tool === 'interchange') return 'ic';
  if (tool === 'signal' || tool === 'oneway' || tool === 'laneedit' || tool === 'nodeedit') return 'edit';
  if (tool === 'road') {
    const isTrack = app.roadType === 9 || app.roadType === 10;
    if (isTrack) return 'track';
    const pt = prev.tool, pr = prev.roadType;
    // 从别的工具大类（查看/分区/设施/公交…）切进交通 → 先给「道路」TAB
    const fromOther = pt === undefined || !(pt === 'road' || pt === 'signal' || pt === 'oneway' || pt === 'laneedit' || pt === 'nodeedit');
    const fromTrack = pt === 'road' && (pr === 9 || pr === 10);
    const fromEdit = pt === 'signal' || pt === 'oneway' || pt === 'laneedit' || pt === 'nodeedit';
    if (fromOther || fromTrack || fromEdit) return 'road';
    return null;
  }
  return null;
}

/** 道路大类：多个 TAB 切换不同道路类型与工具，只渲染当前 TAB 的内容 */
export function roadSubHtml(app, tab = 'road') {
  // 道路按“生活街巷 / 集散连接 / 主干快速”三组排列（ROAD_ORDER 控制显示顺序）
  const roadBtn = (t) => {
    const d = ROAD_DEF[t];
    if (!d) return '';
    const tip = `${d.name}：${d.lanes} 车道 · 路宽 ${d.width}（单车道 ${d.laneW.toFixed(1)}）· 容量 ${d.cap} 次/天 · 速度 ${d.speed} km/h · ${d.zoning ? `可临街 ≤ ${d.maxFrontage} 分区格` : '不临街'}\n${d.desc}`;
    const cls = 'sub-btn rk' + (d.key === 'HIGHWAY' || d.key === 'EXPRESSWAY' ? ' hw' : '') + (d.key === 'ALLEY' ? ' al' : '');
    return `<button class="${cls}${app.tool === 'road' && app.roadType === t ? ' on' : ''}" data-tool="road" data-road="${t}" title="${esc(tip)}">${d.name}<small>${d.lanes}车道</small></button>`;
  };
  const row = (label, ids) => `<div class="sub-row"><span class="sub-label">${label}</span>${ids.map(roadBtn).join('')}</div>`;
  const active = TRAFFIC_TABS.some((t) => t.key === tab) ? tab : 'road';

  const tabs = TRAFFIC_TABS.map((t) => `<button class="sub-tab${t.key === active ? ' on' : ''}" data-subtab="${t.key}" title="${esc(t.title)}">${t.label}</button>`).join('');
  const icList = interchangeList();
  const icCur = icList.find((x) => x.key === (app.interchangeKey || 'roundabout')) || icList[0];
  // TAB 栏右侧显示当前选中的道路（切到别的 TAB 也能看到当前在用哪条路）
  const curRoad = app.tool === 'road' && ROAD_DEF[app.roadType] ? ROAD_DEF[app.roadType] : null;
  const toolName = { signal: '红绿灯', nodeedit: '节点编辑', oneway: '单行道', laneedit: '车道', interchange: `立交 · ${icCur.name} ${((app.interchangeRot | 0) % 4) * 90}°` }[app.tool] || '';
  const cur = curRoad ? `${curRoad.name}${app.roadElev ? ` · 高架 ${app.roadElev} 级` : ''}` : toolName;
  const curTip = cur ? `<span class="sub-tab-cur" title="当前选择">${esc(cur)}</span>` : '';

  const icBtn = (t) => `<button class="sub-btn ic${app.tool === 'interchange' && (app.interchangeKey || 'roundabout') === t.key ? ' on' : ''}" data-interchange="${t.key}" title="${esc(`${t.name}：${t.desc}\n占地 ${t.size}×${t.size} 格 · ~${t.cells} 格路面\n左键点击路面中心一键铺设 · R 旋转 90° · 右键 / Esc 取消`)}">${esc(t.name)}<small>${t.size}×${t.size}</small></button>`;
  let pane = '';
  if (active === 'ic') {
    pane = `
      <div class="sub-row">
        <span class="sub-label">立交模板</span>
        ${icList.map(icBtn).join('')}
      </div>
      <div class="sub-row">
        <span class="sub-label">方向</span>
        <button class="sub-btn ic${((app.interchangeRot | 0) % 4) === 0 ? ' on' : ''}" data-icrot="0" title="不旋转（0°）">0°</button>
        <button class="sub-btn ic${((app.interchangeRot | 0) % 4) === 1 ? ' on' : ''}" data-icrot="1" title="顺时针 90°">90°</button>
        <button class="sub-btn ic${((app.interchangeRot | 0) % 4) === 2 ? ' on' : ''}" data-icrot="2" title="顺时针 180°">180°</button>
        <button class="sub-btn ic${((app.interchangeRot | 0) % 4) === 3 ? ' on' : ''}" data-icrot="3" title="顺时针 270°">270°</button>
        <button class="sub-btn" data-icrot-delta="1" title="R：顺时针旋转 90°">旋转 90°</button>
        <span class="sub-tip">${esc(icCur.name)}：${esc(icCur.desc)}</span>
      </div>
      <div class="sub-row sub-note"><span class="sub-tip">左键点击路面中心一键铺设（全格可建才施工；内部路口自动关闭红绿灯）；跨线桥 / 立交的交叉格是「地面层 + 跨线桥面层」上下分层、互不连通；R 旋转方向；再点其他模板可继续铺</span></div>`;
  } else if (active === 'track') {
    pane = `
      ${row('轨道', [9, 10])}
      <div class="sub-row sub-note"><span class="sub-tip">轨道已并入路网：与道路同一套工具（拖拽 / 角度吸附 / 对齐 / 曲线 / 高架 / 撤销 / 存档）。地铁轨独立路权不堵车、可从建筑下方穿过；铁路轨走空地，可修到边界接驳城际。铺好轨道后在「交通 → 站点线路」里串联站点设线。</span></div>`;
  } else if (active === 'opts') {
    const drawMode = app.roadDrawMode || (app.roadStraightMode ? 'straight' : 'curve');
    pane = `
      <div class="sub-row">
        <span class="sub-label">绘制模式</span>
        <button class="sub-btn${drawMode === 'curve' ? ' on' : ''}" data-drawmode="curve" title="曲线（默认）：拖拽时指针偏离起→终弦线即弯成弧（跟手动，像《城市：天际线 2》）">曲线</button>
        <button class="sub-btn${drawMode === 'straight' ? ' on' : ''}" data-drawmode="straight" title="直线：拖拽不弯曲">直线</button>
        <button class="sub-btn${drawMode === 'oneway' ? ' on' : ''}" data-drawmode="oneway" title="单行道：拖拽画路并沿起笔 → 落笔方向自动设单行（方向自动取南北/东西；1 车道小巷沿路改向）">单行道</button>
        <span class="sub-sep"></span>
        <span class="sub-label">角度吸附</span>
        ${btn('data-snap', 0, '自由', '自由角度：任意角度画路（默认）', app.roadSnap === 0)}
        ${btn('data-snap', 15, '15°', '每 15° 吸附', app.roadSnap === 15)}
        ${btn('data-snap', 45, '45°', '每 45° 吸附', app.roadSnap === 45)}
        ${btn('data-snap', 90, '90°', '仅横/竖（正交）', app.roadSnap === 90)}
      </div>
      <div class="sub-row">
        <span class="sub-label">对齐</span>
        ${btn('data-align', 1, '平行/垂直', '靠近已有道路（含斜路/曲线路）时自动平行 / 垂直对齐（按住 Alt 临时关闭）', app.roadAlign !== false)}
        ${btn('data-align', 0, '关', '关闭自动对齐', app.roadAlign === false)}
        <span class="sub-sep"></span>
        <span class="sub-label">辅助方向</span>
        ${btn('data-guide', 0, '正交', '对齐到 0° / 90°（横平竖直）', (app.roadGuideDir | 0) === 0)}
        ${btn('data-guide', 45, '45°', '对齐到 45° / 135°（斜向）', (app.roadGuideDir | 0) === 45)}
        ${btn('data-guide', 30, '30°', '对齐到 30° / 120°', (app.roadGuideDir | 0) === 30)}
        ${btn('data-guide', 60, '60°', '对齐到 60° / 150°', (app.roadGuideDir | 0) === 60)}
        ${btn('data-guide', -1, '关', '关闭辅助方向对齐（仅用附近道路平行/垂直与角度吸附）', (app.roadGuideDir | 0) === -1)}
        <span class="sub-sep"></span>
        <span class="sub-label">长度吸附</span>
        ${btn('data-lensnap', 0, '关', '不吸附长度', (app.roadLenSnap | 0) === 0)}
        ${btn('data-lensnap', 4, '4格', '路线总长吸附到 4 格的整数倍（K2 风格）', (app.roadLenSnap | 0) === 4)}
        ${btn('data-lensnap', 8, '8格', '路线总长吸附到 8 格的整数倍', (app.roadLenSnap | 0) === 8)}
      </div>
      <div class="sub-row">
        <span class="sub-label">端点吸附</span>
        ${btn('data-snapradius', 0, '关', '不吸附到已有路网点', (app.roadSnapRadius | 0) === 0)}
        ${btn('data-snapradius', 1.4, '近', '吸附半径 1.4 格：靠近端点/路口才吸', Math.abs((app.roadSnapRadius || 0) - 1.4) < 0.01)}
        ${btn('data-snapradius', 2.2, '中', '吸附半径 2.2 格（默认）：起笔 / 落笔自动吸到附近的路口、端点、拐角、曲线点或道路段', Math.abs((app.roadSnapRadius || 0) - 2.2) < 0.01)}
        ${btn('data-snapradius', 3.4, '远', '吸附半径 3.4 格', Math.abs((app.roadSnapRadius || 0) - 3.4) < 0.01)}
        <span class="sub-tip">起笔/落笔自动吸到附近道路节点（绿环）、曲线点（黄环，斜向也可对齐）或道路段（青环）</span>
      </div>
      <div class="sub-row">
        <span class="sub-label">新路单行</span>
        ${btn('data-roadoneway', 0, '双向', '新铺的路不设单行（正常双向）', (app.roadDrawMode || 'curve') !== 'oneway' && !(app.roadOneWay | 0))}
        ${btn('data-roadoneway', 1, '北↑', '新铺的路设单行：向北（拖拽时按起笔→落笔方向自动取轴）', (app.roadDrawMode || 'curve') !== 'oneway' && (app.roadOneWay | 0) === 1)}
        ${btn('data-roadoneway', 2, '东→', '新铺的路设单行：向东', (app.roadDrawMode || 'curve') !== 'oneway' && (app.roadOneWay | 0) === 2)}
        ${btn('data-roadoneway', 4, '南↓', '新铺的路设单行：向南', (app.roadDrawMode || 'curve') !== 'oneway' && (app.roadOneWay | 0) === 4)}
        ${btn('data-roadoneway', 8, '西←', '新铺的路设单行：向西', (app.roadDrawMode || 'curve') !== 'oneway' && (app.roadOneWay | 0) === 8)}
        <span class="sub-tip">画路时即可给新路设单行（也可用「绘制模式 · 单行道」直接拖出单行道）</span>
      </div>
      <div class="sub-row">
        <span class="sub-label">道路高度</span>
        <span class="sub-elev-tip">PageUp 升高 / PageDown 降低</span>
        <button class="sub-btn${(app.roadElev | 0) === 0 ? ' on' : ''}" data-elev="0" title="地面道路（高度 0）">地面</button>
        <button class="sub-btn${(app.roadElev | 0) === 1 ? ' on' : ''}" data-elev="1" title="高架 1 级（+3 单位）：可跨水、可垂直跨过地面道路成双层立交；也能直接接地当引桥；造价 ×1.7 + 700/格">+3</button>
        <button class="sub-btn${(app.roadElev | 0) === 2 ? ' on' : ''}" data-elev="2" title="高架 2 级（+6 单位）：坡道相邻高差最多 1 级（≈21°），不能直接贴地/贴 0 级道路，需先用 +3 引桥逐级过渡">+6</button>
        <button class="sub-btn${(app.roadElev | 0) === 3 ? ' on' : ''}" data-elev="3" title="高架 3 级（+9 单位，最高）：坡道过陡不能直接贴地，需 +3 / +6 逐级引桥过渡">+9</button>
        <span class="sub-sep"></span>
        <span class="sub-label">选中高度</span>
        <button class="sub-btn" data-elev-delta="-1" title="PageDown：降低一级">−1</button>
        <button class="sub-btn" data-elev-delta="1" title="PageUp：升高一级">+1</button>
      </div>
      <div class="sub-row sub-note"><span class="sub-tip">画路（K2 风格）：拖拽 = 起笔→落笔定弦，曲线模式下指针偏移弦线即弯弧（跟手动）；对齐会吸附到附近任意角度道路（斜路/曲线的平行或垂直）与辅助方向；端点吸附把起/落笔吸到道路节点、曲线点或道路段；总长吸附把路线长度吸到 4/8 格倍数。高架坡道：相邻两格高差最多 1 级（+3 单位 ≈ 21°），超了提示「坡道过陡」，需 +3 引桥逐级升降</span></div>`;
  } else if (active === 'edit') {
    pane = `
      <div class="sub-row">
        <span class="sub-label">红绿灯</span>
        <button class="sub-btn${app.tool === 'signal' ? ' on' : ''}" data-tool="signal" title="红绿灯：路口（丁字/十字，≥3 个方向有路）默认开启；点路口可关闭 / 重新开启。开启时四向独立相位放行、封顶拥堵；关闭时灯熄灭、车辆自由通行">红绿灯</button>
        <span class="sub-tip">路口默认有灯，点路口可切换开关</span>
      </div>
      <div class="sub-row">
        <span class="sub-label">精细编辑</span>
        <button class="sub-btn${app.tool === 'nodeedit' ? ' on' : ''}" data-tool="nodeedit" title="节点编辑：拖动白色圆环（端点/路口/拐角），相连道路自动重连">节点编辑</button>
        <button class="sub-btn${app.tool === 'oneway' ? ' on' : ''}" data-tool="oneway" title="单行道：选择方向后点/拖道路，车辆只按该方向行驶">单行道</button>
        <button class="sub-btn${app.tool === 'laneedit' ? ' on' : ''}" data-tool="laneedit" title="车道设置：选择车道数后点道路，覆盖该段默认车道数">车道</button>
        <span class="sub-sep"></span>
        <span class="sub-label">笔刷</span>
        ${btn('data-brush', 1, '1×1', '分区笔刷 1×1 分区格（4 世界单位）', app.brush === 1)}
        ${btn('data-brush', 3, '3×3', '分区笔刷 3×3 分区格', app.brush === 3)}
        ${btn('data-brush', 5, '5×5', '分区笔刷 5×5 分区格', app.brush === 5)}
        ${btn('data-brush', 9, '9×9', '分区笔刷 9×9 分区格 = 一整片街区', app.brush === 9)}
      </div>
      ${app.tool === 'oneway' ? `<div class="sub-row">
        <span class="sub-label">单行方向</span>
        ${btn('data-dirsel', 0, '双向', '双向通行（清除单行）', (app.dirSel | 0) === 0)}
        ${btn('data-dirsel', 1, '北 ↑', '只允许向北行驶（整段设单行，K2 风格：点一段路即整段生效）', (app.dirSel | 0) === 1)}
        ${btn('data-dirsel', 2, '东 →', '只允许向东行驶（整段设单行）', (app.dirSel | 0) === 2)}
        ${btn('data-dirsel', 4, '南 ↓', '只允许向南行驶（整段设单行）', (app.dirSel | 0) === 4)}
        ${btn('data-dirsel', 8, '西 ←', '只允许向西行驶（整段设单行）', (app.dirSel | 0) === 8)}
        <span class="sub-tip">点一段路 → 整段一键设置；1 车道（小巷）沿路走向自动改向；方向与道路走向不符会提示。也可在「绘制模式 · 单行道」里拖拽直接画单行道</span>
      </div>` : ''}
      ${app.tool === 'laneedit' ? `<div class="sub-row">
        <span class="sub-label">车道数</span>
        ${btn('data-lanesel', 0, '默认', '恢复该道路类型的默认车道数（整段生效）', (app.laneSel | 0) === 0)}
        ${btn('data-lanesel', 2, '2 车道', '覆盖为 2 车道（整段生效）', (app.laneSel | 0) === 2)}
        ${btn('data-lanesel', 4, '4 车道', '覆盖为 4 车道（整段生效）', (app.laneSel | 0) === 4)}
        ${btn('data-lanesel', 6, '6 车道', '覆盖为 6 车道（整段生效）', (app.laneSel | 0) === 6)}
        <span class="sub-tip">点一段路 → 整段一键设车道数（不能超过该类型 +2 车道）</span>
      </div>` : ''}
      <div class="sub-row sub-note"><span class="sub-tip">道路不能直接覆盖：改类型需先拆除再铺（按新建全额计费）；同一类型可单格点击原地升降高度（按差价结算）；高架可垂直跨过地面道路自动形成双层立交（地面保留、桥面层互不连通）</span></div>`;
  } else {
    pane = `
      ${row('街巷', [4, 1, 7])}
      ${row('集散 / 主干', [6, 2, 5])}
      ${row('快速 / 过境', [8, 3])}
      <div class="sub-row sub-note"><span class="sub-tip">道路不能覆盖已有道路（像天际线）：同格改等级请先用拆除推土机拆掉再铺；新路垂直穿过已有地面路会自然成为路口（保留旧路等级）；想从上方跨过就把高度调到高架，跨过处会自动变成「地面 + 桥面」双层交叉格（互不连通、不设信号灯）；小巷最便宜、步行街最慢但商业氛围好、林荫大道沿线地价高、快速路/高速不临街</span></div>`;
  }

  return `<div class="sub-tabs">${tabs}${curTip}</div>${pane}`;
}

/** 分区大类：R/C/I + 取消分区 + 笔刷 */
export function zoneSubHtml(app) {
  const zc = (z, cls) => {
    const zd = ZONE_DEF[z];
    const ic = z === Z_R ? 'zoneR' : z === Z_C ? 'zoneC' : 'zoneI';
    return `<button class="sub-btn z${app.tool === 'zone' && app.zoneType === z ? ' on' : ''}" data-tool="zone" data-zone="${z}" title="规划为${esc(zd.name)}（${zd.key}）"><span class="zi ${cls}" aria-label="${esc(zd.key)}">${iconSvg(ic, 13)}</span>${esc(zd.name)}</button>`;
  };
  return `
    <div class="sub-row">
      <span class="sub-label">分区</span>
      ${zc(Z_R, 'r')}${zc(Z_C, 'c')}${zc(Z_I, 'i')}
      <button class="sub-btn${app.tool === 'dezone' ? ' on' : ''}" data-tool="dezone" title="取消分区：把已规划地块擦回空地">取消分区</button>
    </div>
    <div class="sub-row">
      <span class="sub-label">涂区笔刷</span>
      ${btn('data-brush', 1, '1×1', '1×1 分区格（4 世界单位）', app.brush === 1)}
      ${btn('data-brush', 3, '3×3', '3×3 分区格', app.brush === 3)}
      ${btn('data-brush', 5, '5×5', '5×5 分区格', app.brush === 5)}
      ${btn('data-brush', 9, '9×9', '9×9 分区格 = 4.5×4.5 模拟格', app.brush === 9)}
    </div>
    <div class="sub-row sub-note"><span class="sub-tip">分区细格 ${ZGRID}×${ZGRID}（每格 ${ZCELL} 世界单位，每模拟格 2×2）：只能贴着支路/干道两侧、沿街向内最多 ${ZONE_DEPTH} 个分区格深规划；高速公路两侧不能规划；建筑必须临街（贴路第一排分区格）才可建造</span></div>`;
}

/** 设施大类：按 FAC_GROUPS 每组一行，图标 + 名称 + 造价 */
export function facilitySubHtml(app) {
  return '<div class="sub-row sub-note"><span class="sub-tip">设施必须「接路」才工作：占地外圈边相邻至少一格可通行地面道路（普通道路，非轨道/高架/隧道）；未接路的设施不提供覆盖·容量·服务车、不能升级（预览橙色=可建但未接路，红框牌子提示）</span></div>'
    + '<div class="sub-row sub-note"><span class="sub-tip">电 / 水（参考天际线 2）：电缆与水管沿道路铺设（可通行地面道路）；临街建筑自动接入所在路网；电厂 / 水厂把路接到同一张路网才有输出；不同路网互不相连——修路连通即合并，拆路 / 改高架 / 改轨道即断开；某张网容量不足只限该网内的建筑（局部瓶颈），其它网络不受影响。水厂 / 水塔不再按半径供水，煤电 / 风电不再按半径供电</span></div>'
    + '<div class="sub-row sub-note"><span class="sub-tip">设施可以建在分区/建筑上：建成时自动清掉分区、推倒范围内的房子（像天际线里把消防站塞进街区）</span></div>' + FAC_GROUPS.map((g) => {
    const btns = g.ids.map((key) => {
      const def = FAC_DEF.find((d) => d && d.key === key);
      if (!def) return '';
      const hex = '#' + (def.color || def.accent).toString(16).padStart(6, '0');
      const on = app.tool === 'facility' && app.facType === def.id;
      const unit = COV_UNIT[def.cov] || '人';
      const isNetUtil = def.cov === 'power' || def.cov === 'water';
      const tip = isNetUtil
        ? `${def.name} · $${fmt(def.cost)} · 维护 $${def.upkeep}/天 · 容量 ${fmt(def.capacity)} ${unit}\n电/水沿道路传输（K2）：把路接到同一张路网即可联网；临街建筑自动接入；不同路网互不相连\n可原地升级 1→${FAC_MAX_LV} 级（占地不变，容量 ×1.7/×2.6）\n${def.desc}`
        : `${def.name} · $${fmt(def.cost)} · 维护 $${def.upkeep}/天 · 覆盖半径 ${def.radius} 格${def.capacity ? ` · 容量 ${fmt(def.capacity)} ${unit}` : ''}\n可原地升级 1→${FAC_MAX_LV} 级（占地不变，每级半径 +3 格、容量 ×1.7/×2.6）\n${def.desc}`;
      const ico = iconSvg(def.key, 13);
      return `<button class="sub-btn fac${on ? ' on' : ''}" data-tool="facility" data-fac="${def.id}" title="${esc(tip)}"><span class="fi" style="background:${hex}">${ico}</span><span class="fnn">${esc(def.short || def.name)}</span><span class="fc">${fmt(def.cost)}</span></button>`;
    }).join('');
    return `<div class="sub-row"><span class="sub-label">${esc(g.name)}</span>${btns}</div>`;
  }).join('');
}

/** 公共交通大类：线路/轨道 5 种 + 摘要（摘要由 UIManager 填充 #transitInfo） */
export function transitSubHtml(app) {
  const kinds = [
    ['bus', '公交线', '#f08c00', '公交线：沿道路拖拽画线，巴士在线路上循环运行'],
    ['taxi', '出租车', '#e6b422', '出租车线：沿道路巡游接客，灵活但运力小'],
    ['metro', '地铁轨', '#8b5cf6', '地铁轨道：与修路同一套工具铺设（可拖拽/曲线/吸附/高架），独立路权不堵车'],
    ['rail', '铁路轨', '#64748b', '铁路轨道：与修路同一套工具铺设，连接火车站或修到边界接驳城际'],
    ['freight', '货运线', '#cbd5e1', '货运线：沿道路/设施的物流线，提升工业货物外运'],
  ].map(([k, n, c, tip]) => `<button class="sub-btn tr${app.tool === 'transit' && app.transitKind === k ? ' on' : ''}" data-transit="${k}" title="${esc(tip)}"><span class="ti" style="background:${c}${k === 'freight' ? ';color:#1e293b' : ''}">${iconSvg(TRANSIT_ICON[k] || 'bus', 13)}</span>${n}</button>`).join('');
  // 站点线路绘制（天际线式）：地铁线 / 铁路线 / 公交环线（公交必须闭环）
  const rt = app.routeType || 'metro';
  const routeKinds = [
    ['metro', '地铁线', '#8b5cf6', '地铁线：依次点击地铁站设站，列车沿地铁轨在线路上往返（需先用地铁轨把站连起来）'],
    ['rail', '铁路线', '#64748b', '铁路线：依次点击火车站设站，火车沿铁路轨往返'],
    ['bus', '公交环线', '#f08c00', '公交环线：依次点击道路设站，巴士沿道路闭环运行（必须围成一圈，直线往返不算）'],
  ].map(([k, n, c, tip]) => `<button class="sub-btn rt${app.tool === 'route' && rt === k ? ' on' : ''}" data-route="${k}" title="${esc(tip)}"><span class="ti" style="background:${c}">${iconSvg(TRANSIT_ICON[k] || 'bus', 13)}</span>${n}</button>`).join('');
  return `<div class="sub-row"><span class="sub-label">线路 / 轨道</span>${kinds}</div>`
    + `<div class="sub-row"><span class="sub-label">站点线路</span>${routeKinds}<span class="sub-tip">依次点击站点设线（轨道线需先用轨道把站连起来；公交线必须闭环），再点起点闭合 / Enter 完成</span></div>`
    + `<div class="sub-row sub-only" id="transitInfo"></div>`;
}

/** 地块大类：购买地块（扩容地图）说明 + 实时摘要（摘要由 UIManager 填充 #landInfo） */
export function landSubHtml(app) {
  return `<div class="sub-row">
      <span class="sub-label">地块</span>
      <span class="sub-tip">左键点击「未购买」的大格子购买（需与已拥有地块相邻）；世界 ${PARCEL * 16}×${PARCEL * 16} 模拟格 = ${PARCEL_COUNT} 块 ${PARCEL}×${PARCEL} 地块，初始拥有 3×3（48×48）</span>
    </div>
    <div class="sub-row sub-only" id="landInfo"></div>`;
}

/** 城市政策大类：全城级开关（开启扣开启费 + 每日维护；关闭免费且效果完全回退） */
export function policySubHtml(app) {
  const pol = app.policies || {};
  const city = app.city || {};
  const cur = city.policies || {};
  const card = (p) => {
    const on = !!cur[p.key];
    const afford = city.freeMode || (city.money || 0) >= p.cost;
    return `<button class="sub-btn pol${on ? ' on' : ''}" data-policy="${p.key}" title="${esc(p.desc + '\n开启：$' + p.cost + '，维护 $' + p.upkeep + '/天\n' + (p.tip || ''))}">`
      + `<span class="pi" style="background:${p.color}">${esc(p.icon)}</span>`
      + `<span class="pn">${esc(p.name)}</span>`
      + `<span class="pc">${on ? '开' : '$' + p.cost}</span>`
      + `</button>`;
  };
  const groups = [...new Set(POLICY_LIST.map((p) => p.group))];
  const rows = groups.map((g) => `<div class="sub-row"><span class="sub-label">${esc(g)}</span>${POLICY_LIST.filter((p) => p.group === g).map(card).join('')}</div>`).join('');
  const nOn = POLICY_LIST.filter((p) => cur[p.key]).length;
  const up = POLICY_LIST.reduce((s, p) => s + (cur[p.key] ? p.upkeep : 0), 0);
  return rows
    + `<div class="sub-row sub-note"><span class="sub-tip">城市政策按全城生效：开启扣开启费（资金不足时不可开启），每天计入维护费；关闭免费且效果立刻回退。当前已开启 ${nOn} 条 · 维护 $${up}/天</span></div>`;
}

/** 地形编辑大类：抬高/降低/整平 + 笔刷半径 + 强度 */
export function terrainSubHtml(app) {
  const bold = app.tool === 'terrain';
  const t = app.terrainMode || 'raise';
  const r = app.terrainRadius || 3;
  const st = app.terrainStrength || 1;
  const modeBtn = (m, label, tip) => `<button class="sub-btn tr${bold && t === m ? ' on' : ''}" data-terrain-mode="${m}" title="${esc(tip)}">${label}</button>`;
  const radBtn = (n) => btn('data-terrain-radius', n, String(n), `笔刷半径 ${n} 模拟格`, r === n);
  const stBtn = (n, label) => btn('data-terrain-strength', n, label, `每次改动强度 ×${n}`, st === n);
  return `
    <div class="sub-row">
      <span class="sub-label">地形</span>
      ${modeBtn('raise', '抬高', '按住左键涂抹：把地面抬高成丘陵/山包（拖拽连续抬高）')}
      ${modeBtn('lower', '降低', '按住左键涂抹：把地面挖低；低于水位线会变成水域（可挖湖/河）')}
      ${modeBtn('flat', '整平', '按住左键涂抹：把范围内地面压平到当前笔刷中心的高度（整地造台地）')}
    </div>
    <div class="sub-row">
      <span class="sub-label">笔刷半径</span>
      ${radBtn(1)}${radBtn(2)}${radBtn(3)}${radBtn(5)}${radBtn(8)}
      <span class="sub-sep"></span>
      <span class="sub-label">强度</span>
      ${stBtn(0.5, '弱')}${stBtn(1, '中')}${stBtn(2, '强')}
    </div>
    <div class="sub-row sub-note"><span class="sub-tip">地形编辑作用于已购买地块：抬高/挖低/整平会平滑过渡；地面被明显改动的格子上的道路、设施与建筑会被拆除并给出提示；挖到水位线以下变成水域（可通航/不可建造），填平后恢复陆地</span></div>`;
}

/** 大类 → 细类 HTML；inspect / demolish 没有细类（返回空串） */
export function subHtmlFor(cat, app, tab = 'road') {
  if (cat === 'road') return roadSubHtml(app, tab);
  if (cat === 'zone') return zoneSubHtml(app);
  if (cat === 'facility') return facilitySubHtml(app);
  if (cat === 'transit') return transitSubHtml(app);
  if (cat === 'land') return landSubHtml(app);
  if (cat === 'terrain') return terrainSubHtml(app);
  if (cat === 'policy') return policySubHtml(app);
  return '';
}

/** 工具 → 底栏大类（inspect / road / zone / facility / transit / demolish） */
export function catOf(tool) {
  if (tool === 'zone' || tool === 'dezone') return 'zone';
  if (tool === 'road' || tool === 'signal' || tool === 'oneway' || tool === 'laneedit' || tool === 'nodeedit' || tool === 'interchange') return 'road';
  if (tool === 'facility') return 'facility';
  if (tool === 'transit' || tool === 'route') return 'transit';
  if (tool === 'land') return 'land';
  if (tool === 'terrain') return 'terrain';
  if (tool === 'policy') return 'policy';
  if (tool === 'demolish') return 'demolish';
  return 'inspect';
}

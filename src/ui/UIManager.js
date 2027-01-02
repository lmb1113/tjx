// 界面层：顶栏指标 / 左侧工具 / 右侧面板（需求、预算、公用事业、数据视图、小地图、历史曲线）/ 悬停信息
// 只读 City 状态 + 调用 App 的公开方法；不直接操作 Three.js
import {
  GRID, N, CELL, ZONE_DEF, ROAD_DEF, FAC_DEF, COV_KEYS, COV_NAME, COV_UNIT, FAC_GROUPS, MILESTONES, SPEEDS, Z_R, Z_C, Z_I, R_LOCAL, R_ARTERIAL, R_HIGHWAY,
  LEVEL_NAMES, LEVEL_TITLES, MAX_LV, ZGRID, ZN, ZCELL, ZONE_DEPTH, ZSUB, PARCEL, PARCEL_COUNT,
  facStat, FAC_MAX_LV,
} from '../sim/constants.js';
import { VIEW_GROUPS, VIEW_BY_KEY, cssGradient } from '../sim/views.js';
import { parcelPriceForRing, parcelOfMap } from '../sim/City.js';
import { FONTS, FONT_BY_KEY, applyFont } from './fonts.js';
import { subHtmlFor, catOf, roadTabFor } from './subbar.js';
import { interchangeList } from '../sim/interchange.js';
import { cursorKeyFor, cursorCss } from './cursors.js';
import { signalCycleAt, phaseName, SIG_DIRS } from '../sim/signals.js';
import { fmtClock, phaseOf, trafficLevel } from '../sim/daytime.js';
import { iconSvg, CAT_ICON, VIEW_ICON, TRANSIT_ICON, MENU_ICON } from './icons.js';
import { utilText } from '../sim/units.js';
import { vehicleInfoModel } from '../sim/vehicleInfo.js';
import { FpsMeter, fpsText, fpsLevel } from './fps.js';
import { POLICY_LIST, POLICY_BY_KEY } from '../sim/policy.js';
import { LOAN_PLANS, LOAN_BY_KEY, loanCapacity, loanMonthly, BUDGET_KEYS, BUDGET_NAME, BUDGET_MIN, BUDGET_MAX, budgetEffect } from '../sim/constants.js';

const $ = (sel, root = document) => root.querySelector(sel);
const CITY_NAME_KEY = 'modelforge-city-name-v1';
/** 项目 GitHub 仓库地址（顶栏 GitHub 图标 / ☰ 菜单「GitHub 仓库」跳转） */
export const GITHUB_URL = 'https://github.com/lmb1113/tjx';
const fmt = (n, d = 0) => {
  if (!isFinite(n)) return '—';
  if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (d > 0) return Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  return Math.round(n).toLocaleString('en-US');
};
const fmtMoney = (n) => (n < 0 ? '-$' : '$') + fmt(Math.abs(n));
const pct = (v) => Math.round(v * 100) + '%';
/** 徽标前景色：按背景亮度选深色/浅色字（深色路面徽标上用浅字，浅色徽标上用深字） */
const badgeFg = (bg) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(bg || ''));
  if (!m) return '#0b1118';
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return lum < 0.5 ? '#f2f6fb' : '#0b1118';
};

export class UIManager {
  constructor(root, app) {
    this.root = root;
    this.app = app;
    this._frame = 0;
    this._fps = new FpsMeter();
    this._fpsLast = 0;
    this._lastPop = -1;
    this._toasts = [];
    this._inspectCell = -1;
    this._inspectVehicleId = -1;
    this._build();
    this.cityName = this._loadCityName();
    this.setCityName(this.cityName);
    this._subbar = this.root.querySelector("#subbar");
    this._subOpen = null;
    this._subTab = 'road'; // 交通大类当前 TAB：road(道路) / track(轨道) / opts(走线与吸附) / edit(精细编辑)
    this._bind();
    this._renderSubbar();
    this.syncTool();
    this.syncView();
    this.syncSpeed();
  }

  // =====================================================================
  // DOM 构建（一次生成，后续只改文本/类名）
  // =====================================================================
  _build() {
    this.root.innerHTML = `
      <div id="topbar">
        <div class="brand">
          <div class="logo">${iconSvg("logo", 16)}</div>
          <div class="brand-name" id="cityName" title="点击修改城市名">白模城市</div>
        </div>
        <div class="stat pop"><div class="k">人口</div><div class="v" id="stPop">0</div></div>
        <div class="stat money"><div class="k">资金</div><div class="v" id="stMoney">$0</div></div>
        <div class="stat opt"><div class="k">就业率</div><div class="v" id="stEmp">—</div></div>
        <div class="stat opt"><div class="k">幸福度</div><div class="v" id="stHappy">—</div></div>
        <div class="stat opt"><div class="k">平均通勤</div><div class="v" id="stCommute">—</div></div>
        <div class="stat opt"><div class="k">最堵路段</div><div class="v" id="stJam">—</div></div>
        <div class="stat fps" title="实时帧率（每秒渲染帧数），悬停可看平均帧耗时"><div class="k">帧率</div><div class="v" id="stFps">—</div></div>
        <div class="spacer"></div>
        <div class="demand-mini" title="需求：住宅 / 商业 / 工业（正值需要建设）">
          <div class="lbl"><span>R</span><span>C</span><span>I</span></div>
          <div class="bar r"><i id="dmR"></i></div><div class="bar c"><i id="dmC"></i></div><div class="bar i"><i id="dmI"></i></div>
        </div>
        <div class="speed-box">
          <button id="btnPause" title="暂停 / 继续（空格）">${iconSvg("pause", 15)}</button>
          <button data-sp="1" title="正常速度（1x）">1x</button>
          <button data-sp="2" title="2x">2x</button>
          <button data-sp="3" title="4x">4x</button>
          <button data-sp="4" title="8x">8x</button>
          <div class="date" id="dateBox">第 <b>0</b> 天</div>
          <div class="clock-box" id="clockBox" title="一天内的时间：车流随早晚高峰与凌晨时段变化">
            <span class="clk-time" id="clkTime">07:00</span>
            <span class="clk-phase" id="clkPhase">早间</span>
            <i class="clk-bar"><b id="clkFill"></b></i>
          </div>
        </div>
        <button class="icon-btn" id="btnUndo" title="撤销（Ctrl+Z）">${iconSvg("undo", 16)}</button>
        <button class="icon-btn" id="btnRedo" title="重做（Ctrl+Shift+Z）">${iconSvg("redo", 16)}</button>
        <button class="icon-btn" id="btnSave" title="保存进度">${iconSvg("save", 16)}</button>
        <a class="icon-btn" id="btnGithub" href="${GITHUB_URL}" target="_blank" rel="noopener noreferrer" title="GitHub 仓库：github.com/lmb1113/tjx（新标签页打开）">${iconSvg("github", 16)}</a>
        <button class="icon-btn" id="btnMenu" title="菜单">${iconSvg("menu", 16)}</button>
      </div>

      <div id="bottombar">
        <div id="bottombar-inner">
          <button class="cat" data-cat="inspect" title="查看信息：点击格子或车辆查看详情（不悬停触发）"><span class="ci">${iconSvg(CAT_ICON.inspect, 16)}</span><span class="cn">查看</span></button>
          <button class="cat" data-cat="road" title="交通与路网"><span class="ci">${iconSvg(CAT_ICON.road, 16)}</span><span class="cn">交通</span></button>
          <button class="cat" data-cat="zone" title="分区规划（住宅 / 商业 / 工业）"><span class="ci">${iconSvg(CAT_ICON.zone, 16)}</span><span class="cn">分区</span></button>
          <button class="cat" data-cat="facility" title="服务设施"><span class="ci">${iconSvg(CAT_ICON.facility, 16)}</span><span class="cn">设施</span></button>
          <button class="cat" data-cat="transit" title="公共交通"><span class="ci">${iconSvg(CAT_ICON.transit, 16)}</span><span class="cn">公交</span></button>
          <button class="cat" data-cat="land" title="购买地块 / 扩容地图"><span class="ci">${iconSvg(CAT_ICON.land, 16)}</span><span class="cn">地块</span></button>
          <button class="cat" data-cat="terrain" title="地形编辑：抬高 / 降低 / 整平"><span class="ci">${iconSvg(CAT_ICON.terrain, 16)}</span><span class="cn">地形</span></button>
          <button class="cat" data-cat="policy" title="城市政策：全城级开关（税收/环境/发展）"><span class="ci">${iconSvg(CAT_ICON.policy, 16)}</span><span class="cn">政策</span></button>
          <button class="cat" data-cat="demolish" title="拆除（推土机）"><span class="ci">${iconSvg(CAT_ICON.demolish, 16)}</span><span class="cn">拆除</span></button>
        </div>
      </div>

      <div id="subbar" class="hidden"></div>

      <div id="rightbar">
        <div class="card">
          <h3><span>数据视图</span></h3>
          <div id="viewGrid"></div>
          <div id="viewInfo">
            <div id="viewLegend"></div>
            <div id="viewRamp"><span id="viewLo"></span><i id="viewBar"></i><span id="viewHi"></span></div>
            <div id="viewStats"></div>
          </div>
        </div>
        <div class="card">
          <h3><span>城市概况</span></h3>
          <div class="kv-grid">
            <div class="kv"><span class="k">居民</span><span class="v" id="kvPop">0</span></div>
            <div class="kv"><span class="k">住房容量</span><span class="v" id="kvRCap">0</span></div>
            <div class="kv"><span class="k">岗位</span><span class="v" id="kvJobs">0</span></div>
            <div class="kv"><span class="k">岗位容量</span><span class="v" id="kvJobCap">0</span></div>
            <div class="kv"><span class="k">劳动力</span><span class="v" id="kvLabor">0</span></div>
            <div class="kv"><span class="k">失业率</span><span class="v" id="kvUnemp">0%</span></div>
            <div class="kv"><span class="k">外部通勤</span><span class="v" id="kvExt">0%</span></div>
            <div class="kv"><span class="k">货运/供给</span><span class="v" id="kvGoods">—</span></div>
            <div class="kv"><span class="k">红绿灯</span><span class="v" id="kvSig">—</span></div>
            <div class="kv"><span class="k">纵坡 / 隧道</span><span class="v" id="kvGrade">—</span></div>
            <div class="kv"><span class="k">旅游</span><span class="v" id="kvTour">—</span></div>
          </div>
        </div>
        <div class="card">
          <h3><span>公共服务覆盖</span><span class="hint">容量类看供需 · 其他看覆盖率</span></h3>
          <div id="utilBox"></div>
        </div>
        <div class="card">
          <h3><span>城市连接</span><span class="hint">外部出入口 · 人和车由此进出</span></h3>
          <div id="connInfo"></div>
        </div>
        <div class="card">
          <h3><span>财政与税率</span><span class="hint" id="finNet">—</span></h3>
          <div class="tax-row"><span class="n" style="color:var(--r)">住宅</span><input type="range" id="taxR" min="3" max="20" step="1"><span class="v" id="taxRv">9%</span></div>
          <div class="tax-row"><span class="n" style="color:var(--c)">商业</span><input type="range" id="taxC" min="3" max="20" step="1"><span class="v" id="taxCv">9%</span></div>
          <div class="tax-row"><span class="n" style="color:var(--i)">工业</span><input type="range" id="taxI" min="3" max="20" step="1"><span class="v" id="taxIv">9%</span></div>
          <div class="kv-grid" style="margin-top:4px">
            <div class="kv"><span class="k">日收入</span><span class="v good" id="finRev">$0</span></div>
            <div class="kv"><span class="k">日维护</span><span class="v bad" id="finCost">$0</span></div>
            <div class="kv"><span class="k">政策维护</span><span class="v" id="finPol">$0</span></div>
            <div class="kv"><span class="k">道路收费</span><span class="v" id="finToll">$0</span></div>
            <div class="kv"><span class="k">贷款还款</span><span class="v" id="finLoan">$0</span></div>
            <div class="kv"><span class="k">债务 / 上限</span><span class="v" id="finDebt">—</span></div>
          </div>
          <div class="loan-box" id="loanBox"></div>
        </div>
        <div class="card">
          <h3><span>部门预算</span><span class="hint">50% ~ 150% · 影响产能与维护</span></h3>
          <div id="budBox"></div>
        </div>
        <div class="card">
          <h3><span>人口与幸福度历史</span><span class="hint">每 30 天</span></h3>
          <canvas id="histChart" width="580" height="150"></canvas>
          <div class="legend"><span><i style="background:#ffcf7a"></i>人口</span><span><i style="background:#58c98a"></i>幸福度</span><span><i style="background:#4f9dff"></i>资金(千)</span></div>
        </div>
        <div class="card">
          <h3><span>小地图</span><span class="hint">点击跳转</span></h3>
          <canvas id="minimap" width="400" height="400"></canvas>
        </div>
      </div>

      <div id="inspect"></div>
      <div id="roadReadout" class="clickable"></div>
      <div id="toasts"></div>


      <div id="welcome" class="hidden">
        <div class="wcard">
          <div class="wt">白模<span>城市</span></div>
          <div class="ws">一个把「规划 → 路网 → 人口 → 反馈」跑通的 3D 城市建造模拟。画面是白模/调试风，重点是把城市当作一个可读的系统来经营。</div>
          <div class="wlist">
            <div class="wi"><b>1. 路网是骨架</b>按住左键拖拽修路（支路 2 车道 / 干道 4 车道 / 高速 6 车道，可斜向、可弯弧），同一路段可用另一等级覆盖切换；按 G 换吸附角度、C 切换曲线/直线 → 分区贴着路生长。</div>
            <div class="wi"><b>2. 分区会生长</b>分区细格 96×96（每模拟格 2×2、每格 4 世界单位）：只能贴着支路/干道两侧、沿街向内最多 4 个分区格深规划，高速两侧不能规划；建筑必须临街（贴路第一排）才可建造，形状随等级与道路限宽变化（1→5 级，沿街宽受车道数限制），环境与服务差会废弃。</div>
            <div class="wi"><b>3. 服务要配套（设施必须接路才工作）</b>29 种设施 / 11 类服务，程序化白模建模。设施占地外圈（边上）必须贴着一条可通行地面道路（普通道路，非轨道/高架/隧道）才生效：未接路会挂红框「未接路 · 不工作」标牌、不提供覆盖 / 容量 / 服务车、也不能升级，在设施旁铺一条路立刻恢复。每种设施都能原地升级 1→3 级（覆盖半径 +3/+6 格、容量 ×1.7/×2.6）；查看模式点选设施 → 面板里点「升级」或按 P。<b>电与水像《城市：天际线 2》一样沿道路传输</b>：可通行地面道路自带电缆/水管，临街建筑自动接入所在路网；电厂/水厂必须把路接到同一张路网才有输出；不同路网互不相连（修路连通即合并，拆路/改高架/改轨道即断开）；某张网容量不足只限该网内的建筑（局部瓶颈）。</div>
            <div class="wi"><b>4. 需求是信号</b>RCI 需求告诉你缺什么；就业、拥堵、污染、地价与幸福度会反过来影响人口迁移。</div>
            <div class="wi"><b>5. 先接通城市连接口</b>开局必须先有「城市连接口」（已购边界上的道路出口，带绿色箭头与标签）：只有连通连接口，外来人口与车流才能进出、住宅才会迁入、建筑才会生长。把道路继续修到已购范围边界会自动新增连接口（与新的外部城市建立连接）。</div>
            <div class="wi"><b>6. 买地扩容</b>世界 256×256 模拟格 = 16×16 = 256 块 16×16 地块；初始只拥有左上 3×3（48×48）。点底栏「地块」后，左键点击未购买的大格子即可购买（需与已购地块相邻，越外圈越贵），买到 256×256 全图。</div>
          </div>
          <div class="wactions">
            <span class="note">示例小镇已就绪：可直接加速观察，或开新游戏从零规划</span>
            <button class="btn" id="wNew">生成新地图</button>
            <button class="btn primary" id="wStart">开始模拟</button>
          </div>
        </div>
      </div>
    `;

    // 数据视图按钮（按 VIEW_GROUPS 分组，含热力图图例与摘要）
    const vg = $('#viewGrid');
    for (const g of VIEW_GROUPS) {
      const wrap = document.createElement('div');
      wrap.className = 'view-group';
      const title = document.createElement('div');
      title.className = 'view-group-title';
      title.textContent = g.name;
      wrap.appendChild(title);
      const row = document.createElement('div');
      row.className = 'view-row';
      for (const k of g.keys) {
        const v = VIEW_BY_KEY[k];
        if (!v) continue;
        const b = document.createElement('button');
        b.className = 'view-btn';
        b.dataset.view = v.key;
        b.title = v.hint;
        b.innerHTML = `<span class="vi" style="background:${v.color}">${iconSvg(VIEW_ICON[v.key] || "help", 13)}</span><span class="vn">${v.short || v.name}</span>`;
        row.appendChild(b);
      }
      wrap.appendChild(row);
      vg.appendChild(wrap);
    }

    // 公用事业 / 服务行（按 COV_KEYS 动态生成，含新增的休闲/高教/环保）
    const utilBox = $('#utilBox');
    const rows = COV_KEYS.map((k) => [k, COV_NAME[k] || k]);
    utilBox.innerHTML = rows.map(([k, n]) => `
      <div class="util-row" data-u="${k}">
        <span class="n">${n}</span>
        <div class="meter" id="uMeter_${k}" style="margin-top:0"><i id="uBar_${k}" style="width:0%"></i></div>
        <span class="val" id="uVal_${k}">—</span>
      </div>`).join('');
  }

  // =====================================================================
  // 城市名（左上角，可点击编辑；localStorage 持久化）
  // =====================================================================
  _loadCityName() {
    try {
      const v = localStorage.getItem(CITY_NAME_KEY);
      if (v && v.trim()) return v.trim().slice(0, 16);
    } catch { /* ignore */ }
    return '白模城市';
  }

  /** 设置并显示城市名；save=true 时写入 localStorage。空名回落到默认「白模城市」 */
  setCityName(name, save = true) {
    const v = (name || '').replace(/\s+/g, ' ').trim().slice(0, 16) || '白模城市';
    this.cityName = v;
    const el = $('#cityName', this.root);
    if (el) el.textContent = v;
    if (save) { try { localStorage.setItem(CITY_NAME_KEY, v); } catch { /* ignore */ } }
  }

  /** 进入原地编辑：显示输入框（保留原 contenteditable 结构，避免 SVG 图标被拖入） */
  _editCityName() {
    const el = $('#cityName', this.root);
    if (!el || this._nameEditing) return;
    this._nameEditing = true;
    this._nameBefore = this.cityName;
    // 用 input 覆盖在标题上：比 contenteditable 更可控（可选中、可回车确认、不会把图标拖进去）
    el.contentEditable = 'true';
    el.textContent = this.cityName;
    el.classList.add('editing');
    el.spellcheck = false;
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  /** 结束编辑：退出 contenteditable 并落盘（回调调用时不再重复 blur） */
  _setCityName(name, save) {
    const el = $('#cityName', this.root);
    this._nameEditing = false;
    if (el) {
      el.contentEditable = 'false';
      el.classList.remove('editing');
      const v = (typeof name === 'string' ? name : this.cityName).replace(/\s+/g, ' ').trim().slice(0, 16) || '白模城市';
      el.textContent = v;
      if (document.activeElement === el) el.blur();
    }
    this.setCityName(name, save);
  }

  _bind() {
    const app = this.app;
    // 城市名（左上角）：点击原地编辑，回车/失焦保存，Esc 取消
    const nameEl = $('#cityName', this.root);
    if (nameEl) {
      nameEl.addEventListener('click', () => this._editCityName());
      nameEl.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); this._setCityName(nameEl.textContent, true); }
        else if (e.key === 'Escape') { e.preventDefault(); this._setCityName(this._nameBefore || '白模城市', false); }
      });
      nameEl.addEventListener('blur', () => {
        if (this._nameEditing) this._setCityName(nameEl.textContent, true);
      });
    }
    // 工具按钮
    this.root.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.subtab) {
        const key = btn.dataset.subtab;
        // 点 TAB 同时切到该 TAB 对应的选择，避免「点了道路 TAB 却还选着地铁轨、点了轨道 TAB 却没有选中任何轨道」：
        //   道路 → 若当前是轨道或精细工具则回到普通道路（沿用上次普通道路类型，默认支路）
        //   轨道 → 选中地铁轨（已是铁路则保持铁路）
        //   （走线与吸附 / 精细编辑 只切 TAB、不动当前工具）
        if (key === 'road') {
          const rt = (app.roadType === 9 || app.roadType === 10 || !(app.roadType >= 1 && app.roadType <= 10))
            ? (this._lastRoadType >= 1 && this._lastRoadType < 9 ? this._lastRoadType : 1) : app.roadType;
          app.setTool('road', { roadType: rt });
        } else if (key === 'ic') {
          app.setInterchange(app.interchangeKey || 'roundabout');
        } else if (key === 'track') {
          app.setTool('road', { roadType: app.roadType === 10 ? 10 : 9 });
        } else if (key === 'opts') {
          if (!(app.tool === 'road')) app.setTool('road', { roadType: (app.roadType >= 1 && app.roadType < 9) ? app.roadType : 2 });
        }
        this._subTab = key;
        this._subTabManual = true; // 手动点 TAB：本次 syncTool 不自动改 TAB
        this._renderSubbar();
        this.syncTool();
        return;
      }
      if (btn.dataset.cat) {
        this._showCat(btn.dataset.cat);
        return;
      }
      if (btn.dataset.facUp !== undefined) {
        app.upgradeFacilityAt(+btn.dataset.facUp);
        return;
      }
      if (btn.dataset.sigToggle !== undefined) {
        const c0 = +btn.dataset.sigToggle;
        app._toggleSignal(c0 % GRID, (c0 / GRID) | 0);
        return;
      }
      if (btn.dataset.routeDel !== undefined) {
        const id = +btn.dataset.routeDel;
        const c = app.city;
        const r = c.routes.find((q) => q.id === id);
        if (!r) return;
        const snap = app._snapshot();
        c.removeRoute(id);
        app._pushUndo({ label: `删除站点线路 #${id}`, snap });
        c.dirty.transit = true;
        app.world.rebuildAll();
        app.ui.refreshAll();
        app.ui.toast('站点线路已删除', `#${id}（${r.stops.length} 站）已删除 · 轨道保留`, 'ok', 2000);
        return;
      }
      if (btn.dataset.loan !== undefined) {
        const c = app.city;
        const preSnap = app._snapshot();
        const r = c.takeLoan(btn.dataset.loan);
        if (r.ok) {
          app._pushUndo({ label: `借款 · ${r.plan.name}`, snap: preSnap });
          this.refreshAll();
          this.toast(`已借款：${r.plan.name}`, `到账 $${r.amount.toLocaleString('en-US')} · 月供 $${Math.round(r.monthly).toLocaleString('en-US')} × ${r.plan.months} 个月`, 'ok', 2800);
        } else {
          this.toast('无法借款', r.reason || '条件不满足', 'warn', 2200);
        }
        return;
      }
      if (btn.dataset.loanRepay !== undefined) {
        const c = app.city;
        const r = c.repayAllLoans();
        if (r.ok) { this.refreshAll(); this.toast('已还清贷款', `共偿还 $${Math.ceil(r.owe).toLocaleString('en-US')}`, 'ok', 2400); }
        else this.toast('还款失败', r.reason || '条件不满足', 'warn', 2200);
        return;
      }
      if (btn.dataset.policy !== undefined) {
        const key = btn.dataset.policy;
        const c = app.city;
        const r = c.togglePolicy(key, !(c.policies && c.policies[key]));
        if (r.ok) {
          c.markCoverageDirty();
          this.refreshAll();
          this.syncTool();
          this._renderSubbar();
          const def = POLICY_LIST.find((p) => p.key === key);
          this.toast(`政策 · ${def.name}`, r.on ? `已开启（花费 $${r.cost.toLocaleString('en-US')}，维护 $${def.upkeep}/天）` : '已关闭，效果回退', r.on ? 'ok' : 'info', 2400);
        } else if (r.reason && !r.noop) {
          this.toast('无法切换政策', r.reason, 'warn', 2000);
        }
        return;
      }
      if (btn.dataset.tool) {
        const tool = btn.dataset.tool;
        if (tool === 'road') app.setTool('road', { roadType: +btn.dataset.road });
        else if (tool === 'zone') app.setTool('zone', { zoneType: +btn.dataset.zone });
        else if (tool === 'facility') app.setTool('facility', { facType: +btn.dataset.fac });
        else app.setTool(tool);
      } else if (btn.dataset.sp !== undefined) {
        app.city.speed = +btn.dataset.sp;
        app.city.paused = false;
        this.syncSpeed();
      } else if (btn.dataset.drawmode !== undefined) {
        app.setDrawMode(btn.dataset.drawmode);
        this.syncTool();
      } else if (btn.dataset.guide !== undefined) {
        app.roadGuideDir = +btn.dataset.guide;
        app._roadCacheKey = null;
        this.syncTool();
        this.toast('辅助方向', app.roadGuideDir === 0 ? '对齐到 0° / 90°（横平竖直）' : `对齐到 ${app.roadGuideDir}° / ${app.roadGuideDir + 90}°`, 'info', 1500);
      } else if (btn.dataset.roadoneway !== undefined) {
        const v = +btn.dataset.roadoneway;
        app.roadOneWay = v;
        if (app.drawMode === 'oneway') app.drawMode = app.roadStraightMode ? 'straight' : 'curve';
        this.syncTool();
        this.toast('新路单行', v === 0 ? '新路双向' : `新铺的路设单行：${{ 1: '向北 ↑', 2: '向东 →', 4: '向南 ↓', 8: '向西 ←' }[v]}`, 'info', 1500);
      } else if (btn.dataset.curve !== undefined) {
        app.roadStraightMode = btn.dataset.curve === '0';
        app.drawMode = app.roadStraightMode ? 'straight' : 'curve';
        if (app.drawMode !== 'oneway') app.roadOneWay = 0;
        this.syncTool();
      } else if (btn.dataset.snap !== undefined) {
        app.roadSnap = +btn.dataset.snap;
        this.syncTool();
        this.toast('道路角度吸附', this.roadSnap === 0 ? '自由角度（任意角度画路）' : `每 ${this.roadSnap}° 吸附` + (this.roadSnap === 90 ? '（正交）' : ''), 'info', 1600);
      } else if (btn.dataset.align !== undefined) {
        app.roadAlign = btn.dataset.align === '1';
        app._roadCacheKey = null;
        this.syncTool();
        this.toast('对齐吸附', app.roadAlign ? '靠近已有道路时自动平行/垂直对齐（按住 Alt 临时关闭）' : '已关闭自动对齐', 'info', 1600);
      } else if (btn.dataset.lensnap !== undefined) {
        app.roadLenSnap = +btn.dataset.lensnap;
        app._roadCacheKey = null;
        this.syncTool();
        this.toast('长度吸附', app.roadLenSnap ? `终点沿方向吸附到 ${app.roadLenSnap} 格整数倍` : '已关闭长度吸附', 'info', 1500);
      } else if (btn.dataset.snapradius !== undefined) {
        app.roadSnapRadius = +btn.dataset.snapradius;
        app._roadCacheKey = null;
        this.syncTool();
        this.toast('端点吸附', app.roadSnapRadius ? `吸附半径 ${app.roadSnapRadius} 格：靠近道路节点/曲线点自动连接` : '已关闭端点吸附', 'info', 1500);
      } else if (btn.dataset.dirsel !== undefined) {
        app.dirSel = +btn.dataset.dirsel;
        this.syncTool();
        this.toast('单行方向', app.dirSel === 0 ? '双向通行' : ({ 1: '向北 ↑', 2: '向东 →', 4: '向南 ↓', 8: '向西 ←' }[app.dirSel]), 'info', 1200);
      } else if (btn.dataset.lanesel !== undefined) {
        app.laneSel = +btn.dataset.lanesel;
        this.syncTool();
        this.toast('车道数', app.laneSel === 0 ? '恢复道路类型默认车道数' : `覆盖为 ${app.laneSel} 车道`, 'info', 1200);
      } else if (btn.dataset.terrainMode) {
        app.terrainMode = btn.dataset.terrainMode;
        this.syncTool();
        this.toast('地形编辑', app.terrainMode === 'raise' ? '抬高：按住左键把地面抬起来' : app.terrainMode === 'lower' ? '降低：按住左键挖低地面（低于水位线变水域）' : '整平：把地面压平到笔刷中心高度', 'info', 1800);
      } else if (btn.dataset.terrainRadius !== undefined) {
        app.terrainRadius = +btn.dataset.terrainRadius;
        this.syncTool();
      } else if (btn.dataset.terrainStrength !== undefined) {
        app.terrainStrength = +btn.dataset.terrainStrength;
        this.syncTool();
      } else if (btn.dataset.brush !== undefined) {
        app.brush = +btn.dataset.brush;
        this.syncTool();
        app.world.setHover(app._hoverCell, app.tool, app._brushInfo());
      } else if (btn.dataset.elevDelta !== undefined) {
        app.setRoadElev((app.roadElev | 0) + (+btn.dataset.elevDelta));
        this.syncTool();
      } else if (btn.dataset.elev !== undefined) {
        app.setRoadElev(+btn.dataset.elev);
        this.syncTool();
      } else if (btn.dataset.interchange) {
        app.setInterchange(btn.dataset.interchange);
      } else if (btn.dataset.icrot !== undefined) {
        app.interchangeRot = +btn.dataset.icrot | 0;
        if (app.tool !== 'interchange') app.setInterchange(app.interchangeKey || 'roundabout'); else app.rotateInterchange(0);
        app.ui._renderSubbar && app.ui._renderSubbar();
        this.syncTool();
      } else if (btn.dataset.icrotDelta !== undefined) {
        app.rotateInterchange(+btn.dataset.icrotDelta);
      } else if (btn.dataset.transit) {
        app.setTransitTool(btn.dataset.transit);
      } else if (btn.dataset.route) {
        app.setRouteTool(btn.dataset.route);
      } else if (btn.dataset.view) {
        app.setViewMode(btn.dataset.view);
      } else if (btn.id === 'btnPause') {
        this.cyclePause();
      } else if (btn.id === 'btnUndo') app.undo();
      else if (btn.id === 'btnRedo') app.redo();
      else if (btn.id === 'btnSave') app.saveToStorage();
      else if (btn.id === 'btnMenu') this._openMenu();
      else if (btn.id === 'wStart') this._closeWelcome(true);
      else if (btn.id === 'wNew') { this._closeWelcome(false); app.newGame(); }
    });

    // 税率滑条
    for (const z of ['R', 'C', 'I']) {
      const el = $(`#tax${z}`);
      el.addEventListener('input', () => {
        app.city.setTax(z, +el.value);
        this.refreshTax();
      });
    }
    // 小地图点击跳转
    const mm = $('#minimap');
    mm.addEventListener('click', (e) => {
      const r = mm.getBoundingClientRect();
      const c = app.city;
      const ob = c.ownedBounds ? c.ownedBounds() : { x0: 0, y0: 0, x1: GRID - 1, y1: GRID - 1 };
      const span = Math.max(ob.x1 - ob.x0 + 1, ob.y1 - ob.y0 + 1);
      const x = ob.x0 + Math.floor(((e.clientX - r.left) / r.width) * span);
      const y = ob.y0 + Math.floor(((e.clientY - r.top) / r.height) * span);
      if (x >= 0 && y >= 0 && x < GRID && y < GRID) app.focusOn(y * GRID + x);
    });
    // 历史曲线：点击切换？保持简单
    this._mmCtx = mm.getContext('2d');
    this._histCtx = $('#histChart').getContext('2d');
    // 部件预算滑条（事件委托：滑条在 refreshAll 时动态生成）
    this.root.addEventListener('input', (e) => {
      const el = e.target;
      if (!el || !el.dataset || el.dataset.budget === undefined) return;
      const k = el.dataset.budget;
      const r = app.city.setBudget(k, +el.value);
      if (r.ok) {
        const v = $(`#bval_${k}`);
        if (v) v.textContent = `${Math.round(r.mul * 100)}%（产能 ${(r.effect * 100).toFixed(0)}%）`;
      }
    });
    // 拖放导入存档
    this._bindSaveDrop();
  }

  _openMenu() {
    const app = this.app;
    const items = [
      ['读取本地存档', () => { if (!app.tryLoadSave()) this.toast('读取存档', '没有找到本地存档', 'info'); }, MENU_ICON.load],
      ['保存到本地', () => app.saveToStorage(), MENU_ICON.save],
      ['导出存档文件…', () => app.exportSaveFile(), MENU_ICON.exportFile],
      ['导入存档文件…', () => this._pickSaveFile(), MENU_ICON.importFile],
      ['重新载入示例小镇', () => app.loadPresetTown(), MENU_ICON.preset],
      ['生成新地图（新游戏）', () => app.newGame(), MENU_ICON.newMap],
      ['清除存档', () => { localStorage.removeItem('modelforge-city-save-v1'); this.toast('已清除', '本地存档已删除', 'info'); }, MENU_ICON.clear],
      ['显示帮助', () => { $('#welcome').classList.remove('hidden'); }, MENU_ICON.help],
      ['界面字体 ▸', () => this._openFontMenu(), MENU_ICON.font],
      ['GitHub 仓库 ↗', () => window.open(GITHUB_URL, '_blank', 'noopener,noreferrer'), MENU_ICON.github],
    ];
    // 简单下拉：用 toast 区域不可行，这里构建一个临时菜单
    let menu = $('#menuPop');
    if (menu) { menu.remove(); return; }
    menu = document.createElement('div');
    menu.id = 'menuPop';
    menu.style.cssText = 'position:absolute;top:64px;right:14px;z-index:50;background:rgba(24,30,39,0.98);border:1px solid rgba(255,255,255,0.14);border-radius:10px;padding:6px;box-shadow:0 16px 40px rgba(0,0,0,0.5);pointer-events:auto;min-width:190px;';
    items.forEach(([label, fn, ic]) => {
      const b = document.createElement('button');
      b.innerHTML = `<span class="mi-ic">${iconSvg(ic || 'help', 15)}</span><span>${label}</span>`;
      b.style.cssText = 'display:flex;align-items:center;gap:9px;width:100%;text-align:left;padding:8px 10px;border-radius:7px;font-size:12.5px;color:#dfe5ec;font-weight:600;';
      b.onmouseenter = () => (b.style.background = 'rgba(255,255,255,0.08)');
      b.onmouseleave = () => (b.style.background = 'transparent');
      b.onclick = () => { menu.remove(); fn(); };
      menu.appendChild(b);
    });
    this.root.appendChild(menu);
    const off = (e) => { if (!menu.contains(e.target) && !e.target.closest('#btnMenu')) { menu.remove(); window.removeEventListener('pointerdown', off, true); } };
    setTimeout(() => window.addEventListener('pointerdown', off, true), 0);
  }

  /** 弹出文件选择框：读取 .json 存档并导入（只接受 json，限制大小约 8MB） */
  _pickSaveFile() {
    let input = document.getElementById('saveImportInput');
    if (!input) {
      input = document.createElement('input');
      input.id = 'saveImportInput';
      input.type = 'file';
      input.accept = '.json,application/json';
      input.style.display = 'none';
      document.body.appendChild(input);
      input.addEventListener('change', () => {
        const f = input.files && input.files[0];
        input.value = '';
        if (f) this._readSaveFile(f);
      });
    }
    input.click();
  }

  /** 读取一个存档文件（File 对象）并交给 App 导入 */
  _readSaveFile(file) {
    if (!file) return;
    if (file.size > 12 * 1024 * 1024) { this.toast('导入失败', '文件过大（超过 12MB），不是本游戏的存档', 'warn'); return; }
    const fr = new FileReader();
    fr.onload = () => { this.app.importSaveText(String(fr.result || '')); };
    fr.onerror = () => this.toast('导入失败', '无法读取文件', 'warn');
    fr.readAsText(file);
  }

  /** 把 .json 存档文件拖到窗口上即可导入（拖到画布/页面任意位置） */
  _bindSaveDrop() {
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    window.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
    window.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      const f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) this._readSaveFile(f);
    });
  }

  /** 字体方案子菜单：点一下立即切换并记住（localStorage） */
  _openFontMenu() {
    let menu = $('#fontPop');
    if (menu) { menu.remove(); return; }
    menu = document.createElement('div');
    menu.id = 'fontPop';
    menu.className = 'pop-menu font-menu';
    const cur = document.documentElement.dataset.font || 'default';
    const head = document.createElement('div');
    head.className = 'font-head';
    head.textContent = '界面字体（立即生效，自动记住）';
    menu.appendChild(head);
    FONTS.forEach((f) => {
      const b = document.createElement('button');
      b.className = 'font-item' + (f.key === cur ? ' on' : '');
      b.innerHTML = '<span class="fn" style="font-family:' + f.sans.replace(/"/g, '&quot;') + '">' + f.name + '</span>' +
        '<span class="fd">' + f.desc + '</span>';
      b.onclick = () => {
        applyFont(f.key);
        menu.remove();
        this.toast('字体 · ' + f.name, '已切换界面字体（可在菜单里随时换）', 'info', 1600);
      };
      menu.appendChild(b);
    });
    const foot = document.createElement('div');
    foot.className = 'font-foot';
    foot.textContent = '字体文件随页面本地打包（离线可用）';
    menu.appendChild(foot);
    this.root.appendChild(menu);
    const off = (e) => { if (!menu.contains(e.target) && !e.target.closest('#menuPop') && !e.target.closest('#btnMenu')) { menu.remove(); window.removeEventListener('pointerdown', off, true); } };
    setTimeout(() => window.addEventListener('pointerdown', off, true), 0);
  }

  _closeWelcome(startSim) {
    $('#welcome').classList.add('hidden');
    const c = this.app.city;
    if (startSim) { c.paused = false; c.speed = 1; this.syncSpeed(); }
  }

  showWelcome() { $('#welcome').classList.remove('hidden'); }
  hideWelcome() { $('#welcome').classList.add('hidden'); }

  // =====================================================================
  // 底栏：大类 → 细类面板（屏幕底部中间）
  // =====================================================================
  /** 当前选中大类（inspect / road / zone / facility / transit / demolish） */
  _catOf(tool) { return catOf(tool); }

  /** 点击底栏大类：切到该大类默认工具并展开细类面板（再点一次收起） */
  _showCat(cat) {
    const app = this.app;
    const cur = catOf(app.tool);
    if (cur === cat && this._subOpen === cat && cat !== 'inspect' && cat !== 'demolish') {
      this._subOpen = null;
      this._renderSubbar();
      this.syncTool();
      return;
    }
    if (cat === 'inspect') { app.setTool('inspect'); this._subOpen = null; }
    else if (cat === 'demolish') { app.setTool('demolish'); this._subOpen = null; }
    else if (cat === 'road') { app.setTool('road', { roadType: app.roadType || 1 }); this._subOpen = 'road'; }
    else if (cat === 'zone') { app.setTool('zone', { zoneType: app.zoneType || 1 }); this._subOpen = 'zone'; }
    else if (cat === 'facility') { app.setTool('facility', { facType: app.facType || 1 }); this._subOpen = 'facility'; }
    else if (cat === 'transit') { app.setTool('transit'); this._subOpen = 'transit'; }
    else if (cat === 'land') { app.setTool('land'); this._subOpen = 'land'; }
    else if (cat === 'terrain') { app.setTool('terrain'); this._subOpen = 'terrain'; }
    else if (cat === 'policy') { app.setTool('policy'); this._subOpen = 'policy'; }
    this._renderSubbar();
    this.syncTool();
  }

  /** 渲染底部中间的细类面板（按钮 HTML 由 subbar.js 纯函数生成） */
  _renderSubbar() {
    const el = this._subbar;
    if (!el) return;
    const html = subHtmlFor(this._subOpen, this.app, this._subTab);
    el.innerHTML = html;
    el.classList.toggle('hidden', !html);
    if (this._subOpen === 'transit') this._refreshTransitInfo();
    if (this._subOpen === 'land') this._refreshLandInfo();
  }

  /** 地块购买摘要：已拥有/总地块、已购面积、下一块价格 */
  _refreshLandInfo() {
    const el = $('#landInfo');
    if (!el) return;
    const c = this.app.city;
    const info = c.landInfo();
    const bounds = c.ownedBounds();
    const ringPrice = parcelPriceForRing(1);
    const w = bounds.x1 - bounds.x0 + 1, h = bounds.y1 - bounds.y0 + 1;
    el.innerHTML = `<div class="ts-row"><span>已拥有地块</span><b>${info.owned} / ${info.total} 块</b></div>` +
      `<div class="ts-row"><span>已购范围</span><b>${w}×${h} 模拟格（${w * h} 格 ≈ ${(w * h * (CELL * 0.01) * (CELL * 0.01)).toFixed(2)} km²）</b></div>` +
      `<div class="ts-row"><span>边界</span><b>(${bounds.x0},${bounds.y0}) → (${bounds.x1},${bounds.y1})</b></div>` +
      `<div class="ts-row"><span>紧邻地块单价</span><b>$${ringPrice.toLocaleString('en-US')} 起（越远越贵）</b></div>`;
  }

  /** 细类面板按钮状态同步（不重绘 HTML，避免 hover 丢失） */
  _syncSubbar() {
    const app = this.app;
    // 底栏大类高亮（即使细类面板收起也要更新）
    const catNow = catOf(app.tool);
    this.root.querySelectorAll("#bottombar .cat").forEach((b) => b.classList.toggle("on", b.dataset.cat === catNow));
    if (!this._subOpen || !this._subbar) return;
    // 交通 TAB 栏右侧的「当前选择」提示随工具/道路类型实时刷新（不重绘 DOM）
    const curEl = this._subbar.querySelector('.sub-tab-cur');
    if (curEl) {
      const rd = app.tool === 'road' ? ROAD_DEF[app.roadType] : null;
      const icNow = interchangeList().find((x) => x.key === (app.interchangeKey || 'roundabout'));
      const dmTxt = app.tool === 'road'
        ? (app.roadDrawMode === 'oneway' ? ' · 单行道' : (app.roadDrawMode === 'straight' || app.roadStraightMode ? ' · 直线' : ' · 曲线'))
        : '';
      const tn = { signal: '红绿灯', nodeedit: '节点编辑', oneway: '单行道', laneedit: '车道', interchange: icNow ? `立交 · ${icNow.name} ${((app.interchangeRot | 0) % 4) * 90}°` : '立交' }[app.tool] || '';
      curEl.textContent = rd ? `${rd.name}${app.roadElev ? ` · 高架 ${app.roadElev} 级` : ''}${dmTxt}` : tn;
      curEl.style.display = curEl.textContent ? '' : 'none';
    }
    this._subbar.querySelectorAll('.sub-btn').forEach((b) => {
      let on = false;
      if (b.dataset.tool === 'road') on = app.tool === 'road' && +b.dataset.road === app.roadType;
      else if (b.dataset.tool === 'zone') on = app.tool === 'zone' && +b.dataset.zone === app.zoneType;
      else if (b.dataset.tool === 'facility') on = app.tool === 'facility' && +b.dataset.fac === app.facType;
      else if (b.dataset.tool) on = app.tool === b.dataset.tool;
      else if (b.dataset.transit) on = app.tool === 'transit' && app.transitKind === b.dataset.transit;
      else if (b.dataset.route) on = app.tool === 'route' && (app.routeType || 'metro') === b.dataset.route;
      else if (b.dataset.brush) on = +b.dataset.brush === app.brush;
      else if (b.dataset.snap !== undefined) on = +b.dataset.snap === app.roadSnap;
      else if (b.dataset.curve !== undefined) on = (b.dataset.curve === '0') === !!app.roadStraightMode;
      else if (b.dataset.drawmode !== undefined) on = (app.roadDrawMode || (app.roadStraightMode ? 'straight' : 'curve')) === b.dataset.drawmode;
      else if (b.dataset.guide !== undefined) on = (app.roadGuideDir | 0) === +b.dataset.guide;
      else if (b.dataset.roadoneway !== undefined) on = (app.roadDrawMode || 'curve') !== 'oneway' && (app.roadOneWay | 0) === +b.dataset.roadoneway;
      else if (b.dataset.elev !== undefined) on = +b.dataset.elev === (app.roadElev | 0);
      else if (b.dataset.align !== undefined) on = (b.dataset.align === '1') === (app.roadAlign !== false);
      else if (b.dataset.lensnap !== undefined) on = +b.dataset.lensnap === (app.roadLenSnap | 0);
      else if (b.dataset.snapradius !== undefined) on = Math.abs(+b.dataset.snapradius - (app.roadSnapRadius || 0)) < 0.01;
      else if (b.dataset.dirsel !== undefined) on = +b.dataset.dirsel === (app.dirSel | 0);
      else if (b.dataset.lanesel !== undefined) on = +b.dataset.lanesel === (app.laneSel | 0);
      else if (b.dataset.terrainMode !== undefined) on = (app.terrainMode || 'raise') === b.dataset.terrainMode;
      else if (b.dataset.terrainRadius !== undefined) on = +b.dataset.terrainRadius === (app.terrainRadius || 3);
      else if (b.dataset.terrainStrength !== undefined) on = +b.dataset.terrainStrength === (app.terrainStrength || 1);
      else if (b.dataset.policy !== undefined) on = !!(app.city && app.city.policies && app.city.policies[b.dataset.policy]);
      else if (b.dataset.interchange !== undefined) on = app.tool === 'interchange' && (app.interchangeKey || 'roundabout') === b.dataset.interchange;
      else if (b.dataset.icrot !== undefined) on = ((app.interchangeRot | 0) % 4) === +b.dataset.icrot;
      b.classList.toggle('on', on);
    });
  }

  /** 鼠标指针跟随当前工具：拆除=推土机 / 查看=放大镜 / 修路=路面板 / 分区=分区方块 / 设施=锤子 … */
  syncCursor(active = false) {
    const app = this.app;
    const key = active && app.tool === 'demolish' ? 'demolishActive' : cursorKeyFor(app.tool, { zoneType: app.zoneType, transitKind: app.transitKind, routeType: app.routeType });
    const cur = cursorCss(key);
    const el = document.getElementById('viewport');
    if (el) el.style.cursor = cur;
    if (this._cursorEl !== cur) { this._cursorEl = cur; }
    // 左栏工具按钮用默认手型，避免按钮跟着变成“推土机/锤子”
    document.documentElement.classList.toggle('tool-demolish', app.tool === 'demolish');
  }

  /** 拖拽状态（按下/松开）影响推土机是否“开动” */
  setCursorActive(on) {
    const app = this.app;
    const key = on && app.tool === 'demolish' ? 'demolishActive' : cursorKeyFor(app.tool, { zoneType: app.zoneType, transitKind: app.transitKind, routeType: app.routeType });
    const el = document.getElementById('viewport');
    if (el) el.style.cursor = cursorCss(key);
  }

  // =====================================================================
  // 同步态（工具 / 视图 / 速度）
  // =====================================================================
  syncTool() {
    const app = this.app;
    // 交通大类：工具 / 道路类型变化时自动切到对应 TAB（选轨道→轨道；红绿灯/单行道/车道/节点编辑→精细编辑；切回普通道路→道路），
    //   用户手动点 TAB 时不会被强制弹回
    let tabRedraw = false;
    const cat = catOf(app.tool);
    // 工具大类变化（点按钮 / 按快捷键）→ 自动展开对应细类面板（inspect/demolish 收起）
    const toolChanged = app.tool !== this._lastTool;
    const catChanged = cat !== this._lastCat;
    if (cat === 'road' && toolChanged) {
      // 进入交通大类或工具变化时同步自动选 TAB（例如 setInterchange 在 _subOpen 还没展开时切换工具）
      if (this._subTabManual) this._subTabManual = false;
      else {
        const auto = roadTabFor(app, { tool: this._lastTool, roadType: this._lastRoadType });
        if (auto && auto !== this._subTab) { this._subTab = auto; tabRedraw = true; }
      }
    }
    if (catChanged || (toolChanged && this._subOpen === cat)) {
      this._lastCat = cat;
      this._lastTool = app.tool;
      if (cat !== this._lastCatPrev) {
        this._subOpen = (cat === 'inspect' || cat === 'demolish') ? null : cat;
      }
      this._renderSubbar();
    } else {
      this._lastTool = app.tool;
      if (tabRedraw) this._renderSubbar();
    }
    this._lastCatPrev = cat;
    this._lastRoadType = app.roadType;
    this.syncCursor();
    this.root.querySelectorAll('.tool').forEach((b) => {
      const on = b.dataset.tool === app.tool &&
        (b.dataset.tool !== 'road' || +b.dataset.road === app.roadType) &&
        (b.dataset.tool !== 'zone' || +b.dataset.zone === app.zoneType);
      b.classList.toggle('on', on);
    });
    this.root.querySelectorAll('.fac-btn').forEach((b) => {
      b.classList.toggle('on', app.tool === 'facility' && +b.dataset.fac === app.facType);
    });
    this.root.querySelectorAll('.tr-btn').forEach((b) => {
      b.classList.toggle('on', app.tool === 'transit' && b.dataset.transit === app.transitKind);
    });
    this.root.querySelectorAll('[data-route]').forEach((b) => {
      b.classList.toggle('on', app.tool === 'route' && (app.routeType || 'metro') === b.dataset.route);
    });
    this.root.querySelectorAll('[data-brush]').forEach((b) => {
      b.classList.toggle('on', +b.dataset.brush === app.brush);
    });
    this.root.querySelectorAll('[data-snap]').forEach((b) => {
      b.classList.toggle('on', +b.dataset.snap === app.roadSnap);
    });
    this.root.querySelectorAll('[data-align]').forEach((b) => {
      b.classList.toggle('on', (b.dataset.align === '1') === (app.roadAlign !== false));
    });
    this.root.querySelectorAll('[data-lensnap]').forEach((b) => {
      b.classList.toggle('on', +b.dataset.lensnap === (app.roadLenSnap | 0));
    });
    this.root.querySelectorAll('[data-snapradius]').forEach((b) => {
      b.classList.toggle('on', Math.abs(+b.dataset.snapradius - (app.roadSnapRadius || 0)) < 0.01);
    });
    this.root.querySelectorAll('[data-dirsel]').forEach((b) => {
      b.classList.toggle('on', +b.dataset.dirsel === (app.dirSel | 0));
    });
    this.root.querySelectorAll('[data-lanesel]').forEach((b) => {
      b.classList.toggle('on', +b.dataset.lanesel === (app.laneSel | 0));
    });
    this.root.querySelectorAll('[data-curve]').forEach((b) => {
      b.classList.toggle('on', (b.dataset.curve === '0') === !!app.roadStraightMode);
    });
    this.root.querySelectorAll('[data-elev]').forEach((b) => {
      b.classList.toggle('on', +b.dataset.elev === (app.roadElev | 0));
    });
    this._syncSubbar();
  }

  syncView() {
    const mode = this.app.viewMode;
    this.root.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === mode));
    const v = VIEW_BY_KEY[mode] || VIEW_BY_KEY.none;
    $('#viewLegend').textContent = v.hint || '';
    const rampEl = $('#viewRamp');
    if (v.stops && v.stops.length >= 2) {
      rampEl.classList.add('show');
      $('#viewBar').style.background = cssGradient(v);
      $('#viewLo').textContent = v.lo || '';
      $('#viewHi').textContent = v.hi || '';
    } else {
      rampEl.classList.remove('show');
    }
    this._refreshViewStats();
  }

  /** 当前视图的摘要数字（每 12 帧刷新） */
  _refreshViewStats() {
    const el = $('#viewStats');
    if (!el) return;
    const v = VIEW_BY_KEY[this.app.viewMode];
    if (!v || !v.stats) { el.innerHTML = ''; return; }
    const rows = v.stats(this.app.city) || [];
    el.innerHTML = rows.map(([k, val]) => `<div class="vs"><span>${k}</span><b>${val}</b></div>`).join('');
  }

  syncSpeed() {
    const c = this.app.city;
    this.root.querySelectorAll('[data-sp]').forEach((b) => b.classList.toggle('on', !c.paused && +b.dataset.sp === c.speed));
    $('#btnPause').classList.toggle('on', c.paused);
    $('#btnPause').innerHTML = c.paused ? iconSvg('play', 15) : iconSvg('pause', 15);
  }

  cycleSpeed(dir) {
    const c = this.app.city;
    c.speed = Math.max(0, Math.min(SPEEDS.length - 1, c.speed + dir));
    c.paused = c.speed === 0;
    this.syncSpeed();
  }

  syncHistory() {
    const u = this.root.querySelector('#btnUndo'), r = this.root.querySelector('#btnRedo');
    const a = this.app;
    if (u) u.disabled = a._undo.length === 0;
    if (r) r.disabled = a._redo.length === 0;
  }

  cyclePause() {
    const c = this.app.city;
    c.paused = !c.paused;
    this.syncSpeed();
  }

  // =====================================================================
  // 刷新
  // =====================================================================
  refreshAll() {
    this.syncHistory();
    this.refreshTop();
    this.refreshRight();
    this.refreshTax();
    this.syncTool();
    this.syncView();
    this.syncSpeed();
    if (this._inspectVehicleId >= 0) this._refreshVehicleInspect();
    else if (this._inspectCell >= 0) this.showInspect(this._inspectCell, false);
    if (this._subOpen === 'land') this._refreshLandInfo();
    this._refreshLoanBox();
    this._refreshBudgetBox();
    this._refreshSigKv();
  }

  /** 部门预算面板：7 个部门的滑条（50%~150%），实时显示产能系数 */
  _refreshBudgetBox() {
    const el = $('#budBox');
    if (!el) return;
    const c = this.app.city;
    if (el.children.length !== BUDGET_KEYS.length) {
      el.innerHTML = BUDGET_KEYS.map((k) => (
        `<div class="bud-row"><span class="n">${BUDGET_NAME[k] || k}</span>`
        + `<input type="range" data-budget="${k}" min="${BUDGET_MIN * 100}" max="${BUDGET_MAX * 100}" step="5" value="100">`
        + `<span class="v" id="bval_${k}">100%（产能 100%）</span></div>`
      )).join('');
    }
    for (const k of BUDGET_KEYS) {
      const inp = el.querySelector(`input[data-budget="${k}"]`);
      const v = $(`#bval_${k}`);
      const mul = (c.budget && c.budget[k]) || 1;
      if (inp && document.activeElement !== inp) inp.value = Math.round(mul * 100);
      if (v) {
        v.textContent = `${Math.round(mul * 100)}%（产能 ${(budgetEffect(mul) * 100).toFixed(0)}%）`;
        v.className = 'v' + (mul > 1.001 ? ' up' : mul < 0.999 ? ' down' : '');
      }
    }
  }

  /** 贷款面板：可用额度与三档借款按钮（未解锁 / 额度不足禁用），有贷款时显示「提前还清」 */
  _refreshLoanBox() {
    const el = $('#loanBox');
    if (!el) return;
    const c = this.app.city;
    const avail = c.loanAvailable();
    const cap = loanCapacity(c.milestone);
    const used = cap - avail;
    const plans = LOAN_PLANS.map((p) => {
      const unlocked = c.milestone >= (p.minMilestone | 0);
      const can = unlocked && p.amount <= avail;
      const m = loanMonthly(p.amount, p.rate, p.months);
      const tip = `${p.desc}\n月供 $${Math.round(m).toLocaleString('en-US')} × ${p.months} 个月` + (unlocked ? '' : `\n未解锁：需要里程碑「${(MILESTONES[p.minMilestone] || {}).name || p.minMilestone}」`);
      return `<button class="btn small${can ? '' : ' off'}" data-loan="${p.key}" title="${tip}"${can ? '' : ' disabled'}>${p.name}<small>$${(p.amount / 1000)}k</small></button>`;
    }).join('');
    const has = c.loans && c.loans.length > 0;
    el.innerHTML = `<div class="loan-head"><span>可用额度 <b>$${Math.round(avail).toLocaleString('en-US')}</b> / $${cap.toLocaleString('en-US')}</span>`
      + (has ? `<button class="btn small" data-loan-repay="1" title="按剩余本金一次性还清全部贷款">还清</button>` : '')
      + `</div>`
      + `<div class="btn-row">${plans}</div>`
      + (has ? `<div class="loan-list">${c.loans.map((l) => { const p = LOAN_BY_KEY[l.key]; return `${p ? p.name : l.key} · 剩 ${l.left} 期 · 月供 $${Math.round(l.monthly).toLocaleString('en-US')}`; }).join('<br>')}</div>` : '');
  }

  frameUpdate() {
    this._frame++;
    this._updateFps();
    if (this._frame % 4 === 0) this.refreshTop();
    if (this._frame % 12 === 0) { this.refreshRightLight(); this._refreshViewStats(); if (this._frame % 36 === 0) this._refreshConnInfo(); }
    if (this._frame % 20 === 0) { this.refreshFinance(); }
    if (this._frame % 45 === 0) { this.drawMinimap(); this.drawHistory(); }
    if (this._frame % 6 === 0) {
      if (this._inspectVehicleId >= 0) this._refreshVehicleInspect();
      else if (this._inspectCell >= 0) this.showInspect(this._inspectCell, false);
    }
    // toast 过期
    const now = performance.now();
    this._toasts = this._toasts.filter((t) => {
      if (now - t.t0 > t.ttl) { t.el.classList.add('out'); setTimeout(() => t.el.remove(), 380); return false; }
      return true;
    });
  }

  /** 帧率显示：每帧更新时间戳，读数（含帧耗时提示）只在变化时写 DOM */
  _updateFps() {
    const el = $('#stFps');
    if (!el) return;
    const v = this._fps.push(performance.now());
    if (!(v > 0)) return;
    const key = Math.round(v * 10);
    if (key === this._fpsLast) return;
    this._fpsLast = key;
    el.textContent = fpsText(v);
    el.className = 'v ' + fpsLevel(v);
    const box = el.parentElement;
    if (box) box.title = `实时帧率 ${fpsText(v)} FPS · 平均帧耗时 ${this._fps.ms.toFixed(1)} ms`;
  }

  refreshTop() {
    const c = this.app.city, t = c.tot;
    $('#stPop').innerHTML = `${fmt(t.pop)}<small>人</small>`;
    const mEl = $('#stMoney');
    mEl.textContent = fmtMoney(c.money);
    mEl.classList.toggle('neg', c.money < 0);
    const empRate = t.workers > 0.5 ? 1 - t.unempRate : 1;
    const empEl = $('#stEmp');
    empEl.textContent = t.workers > 0.5 ? pct(empRate) : '—';
    empEl.className = 'v ' + (t.workers < 0.5 ? '' : empRate > 0.93 ? 'good' : empRate > 0.8 ? 'warn' : 'bad');
    const hEl = $('#stHappy');
    hEl.textContent = t.pop > 1 ? Math.round(c.happiness) : '—';
    hEl.className = 'v ' + (t.pop < 1 ? '' : c.happiness >= 65 ? 'good' : c.happiness >= 48 ? 'warn' : 'bad');
    const cm = $('#stCommute');
    const trips = c._last.trips;
    cm.textContent = trips > 1 ? c._last.avgTime.toFixed(1) + ' 分钟' : '—';
    cm.className = 'v ' + (trips < 1 ? '' : c._last.avgTime < 3 ? 'good' : c._last.avgTime < 5 ? 'warn' : 'bad');
    const jam = $('#stJam');
    const vt = c.peak.maxVT;
    jam.textContent = c._last.trips > 1 ? Math.round(vt * 100) + '%' : '—';
    jam.className = 'v ' + (c._last.trips < 1 ? '' : vt < 0.8 ? 'good' : vt < 1.3 ? 'warn' : 'bad');
    $('#dateBox').innerHTML = `第 <b>${Math.floor(c.day)}</b> 天`;
    // 一天内的时间：时刻（HH:MM）+ 时段名（早高峰/平峰/晚高峰/凌晨…）+ 车流强度条
    const hour = c.hourNow ? c.hourNow() : 7;
    const ph = phaseOf(hour);
    const tEl = $('#clkTime'), pEl = $('#clkPhase'), fEl = $('#clkFill');
    if (tEl) {
      tEl.textContent = fmtClock(hour);
      pEl.textContent = ph.name;
      pEl.className = 'clk-phase' + (ph.peak ? ' peak' : '') + (ph.night ? ' night' : '');
      fEl.style.width = Math.round(trafficLevel(hour) * 100) + '%';
      fEl.parentElement.className = 'clk-bar' + (ph.peak ? ' peak' : '');
      const cb = $('#clockBox');
      if (cb) cb.title = `第 ${Math.floor(c.day)} 天 ${fmtClock(hour)} · ${ph.name}：${ph.tip}`;
    }
    // 需求迷你条
    for (const z of ['R', 'C', 'I']) {
      const v = c.demand[z];
      const el = $(`#dm${z}`);
      const h = Math.max(0, Math.min(1, Math.abs(v) / 100)) * 100;
      el.style.height = h + '%';
      el.style.opacity = v >= -1 ? '1' : '0.35';
    }
  }

  /** 刷新公用事业/服务面板的一行（容量类显示 需求/供给，非容量类显示 覆盖率） */
  _refreshUtilRow(k) {
    const c = this.app.city;
    const bar = $(`#uBar_${k}`), val = $(`#uVal_${k}`);
    if (!bar) return;
    const capKey = ['power', 'water', 'trash', 'school', 'health', 'police'].includes(k);
    let ratio = 1, txt = '未覆盖';
    if (capKey) {
      // 容量类：需求/供给 + 单位（水、垃圾 = 吨/天，电 = kW，医疗/治安/教育 = 人），复用纯函数 utilText
      const r = utilText(k, c.util[k]);
      ratio = r.ratio; txt = r.text;
    } else {
      // 非容量类：统计覆盖格占已开发格的比例，并显示最大值
      const cov = c.cov[k];
      let hit = 0, tot = 0, mx = 0;
      for (let i = 0; i < N; i++) {
        if (!c._mapHasZone(i) && !c._mapHasBld(i)) continue;
        tot++;
        const v = cov[i];
        if (v > 0.05) hit++;
        if (v > mx) mx = v;
      }
      ratio = tot > 0 ? hit / tot : 0;
      txt = tot === 0 ? '无需求' : hit === 0 ? '未覆盖' : `覆盖 ${Math.round(ratio * 100)}%`;
    }
    bar.style.width = Math.round(ratio * 100) + '%';
    bar.style.background = ratio >= 0.999 ? 'var(--good)' : ratio >= 0.7 ? '#6fb3ff' : ratio >= 0.35 ? 'var(--warn)' : 'var(--bad)';
    val.textContent = txt;
    val.className = 'val ' + (ratio >= 0.999 ? '' : ratio >= 0.5 ? '' : 'warn');
  }

  refreshRight() {
    const c = this.app.city, t = c.tot;
    $('#kvPop').textContent = fmt(t.pop) + ' 人';
    $('#kvRCap').textContent = fmt(t.rCapacity) + ' 人';
    $('#kvJobs').textContent = fmt(t.jobs) + ' 个';
    $('#kvJobCap').textContent = fmt(t.cCapacity + t.iCapacity) + ' 个';
    $('#kvLabor').textContent = fmt(t.workers) + ' 人';
    // 红绿灯：路口默认开启，可手动关闭（摘要放在悬停到「最堵路段」时展示，这里保持简洁）
    const uEl = $('#kvUnemp');
    uEl.textContent = pct(t.unempRate);
    uEl.className = 'v ' + (t.unempRate < 0.05 ? 'good' : t.unempRate < 0.12 ? 'warn' : 'bad');
    $('#kvExt').textContent = pct(t.extShare);
    const g = t.goodsRatio;
    const gEl = $('#kvGoods');
    gEl.textContent = g < 0.92 ? '货物短缺 ' + g.toFixed(2) : g > 1.08 ? '货物过剩 ' + g.toFixed(2) : '均衡 ' + g.toFixed(2);
    gEl.className = 'v ' + (g < 0.92 ? 'warn' : g > 1.08 ? 'warn' : 'good');
    for (const k of COV_KEYS) this._refreshUtilRow(k);
    this._refreshTransitInfo();
    this._refreshConnInfo();
    this.refreshFinance();
  }

  /** 城市连接口摘要（右侧城市概况 + 悬停提示）：0 个时提醒玩家去接通边界 */
  _refreshConnInfo() {
    const el = $('#connInfo');
    if (!el) return;
    const c = this.app.city;
    const n = c.connections ? c.connections.length : 0;
    const inbound = (c._last && c._last.inboundTrips) || 0;
    if (n === 0) {
      el.innerHTML = `<div class="ts-row warn"><span>城市连接口</span><b>0 个 · 与外界隔绝</b></div>
        <div class="conn-tip">没有连接口：外来人口/车流进不来，也无人迁入。把道路修到<b>已购范围的蓝色边界</b>上即可创建连接口（看地上的绿色箭头）。</div>`;
    } else {
      const SIDE_TXT = { N: '北', S: '南', E: '东', W: '西' };
      const tags = c.connections.slice(0, 6).map((q) => `${SIDE_TXT[q.side] || ''}(${q.x},${q.y})`).join(' ');
      el.innerHTML = `<div class="ts-row"><span>城市连接口</span><b>${n} 个</b></div>
        <div class="ts-row"><span>外部进入车流</span><b>${Math.round(inbound)} 次/天</b></div>
        <div class="conn-tip">${tags}${n > 6 ? ' …' : ''}　· 把路继续修到已购边界可新增连接</div>`;
    }
  }

  /** 公共交通摘要：分担率 / 各方式客流 / 运行车辆数 */
  _refreshTransitInfo() {
    const el = $('#transitInfo');
    if (!el) return;
    const c = this.app.city;
    const tr = c.transitInfo || {};
    const w = this.app.world;
    const vc = w._liveVehicleCount || 0;
    const share = Math.round((tr.transitShare || 0) * 100);
    const lines = (c.lines || []).length;
    const tracks = ((c.tracks || []).length) + ((c.routes || []).length);
    el.innerHTML = `
      <div class="ts-row"><span>公交分担</span><b>${share}%</b></div>
      <div class="ts-row"><span>公交 / 出租</span><b>${Math.round(tr.busRiders || 0)} / ${Math.round(tr.taxiRiders || 0)} 人次/天</b></div>
      <div class="ts-row"><span>地铁 / 铁路</span><b>${Math.round(tr.metroRiders || 0)} / ${Math.round(tr.railRiders || 0)} 人次/天</b></div>
      <div class="ts-row"><span>航班 / 货轮</span><b>${Math.round(tr.airTrips || 0)} / ${Math.round(tr.shipTrips || 0)} 班/天</b></div>
      <div class="ts-row"><span>线路 / 站点线路</span><b>${lines} / ${(c.routes || []).length} 条</b></div>
      <div class="ts-row"><span>路网轨道</span><b>地铁 ${c.trackCellCount ? c.trackCellCount('metro') : 0} 格 / 铁路 ${c.trackCellCount ? c.trackCellCount('rail') : 0} 格</b></div>
      <div class="ts-row"><span>路上车辆</span><b>${vc} 辆</b></div>
      <div class="ts-row"><span>当前时段</span><b>${fmtClock(c.hourNow ? c.hourNow() : 7)} · ${phaseOf(c.hourNow ? c.hourNow() : 7).name}</b></div>
      <div class="ts-row"><span>车流强度</span><b>${Math.round(trafficLevel(c.hourNow ? c.hourNow() : 7) * 100)}%</b></div>`
      + ((c.routes || []).length ? `<div class="ts-row"><span>站点线路</span><b>${c.routes.map((r) => `${({ metro: '地铁', rail: '铁路', bus: '公交' }[r.type] || r.type)}#${r.id}(${r.stops.length}站${r.loop ? '·环' : ''})`).join(' ')}</b></div>` : '');
  }

  refreshRightLight() {
    // 中频刷新：概况数字与公用事业（比全量刷新轻）
    const c = this.app.city, t = c.tot;
    $('#kvPop').textContent = fmt(t.pop) + ' 人';
    $('#kvJobs').textContent = fmt(t.jobs) + ' 个';
    $('#kvJobCap').textContent = fmt(t.cCapacity + t.iCapacity) + ' 个';
    $('#kvLabor').textContent = fmt(t.workers) + ' 人';
    // 红绿灯：路口默认开启，可手动关闭（摘要放在悬停到「最堵路段」时展示，这里保持简洁）
    const uEl = $('#kvUnemp');
    uEl.textContent = pct(t.unempRate);
    uEl.className = 'v ' + (t.unempRate < 0.05 ? 'good' : t.unempRate < 0.12 ? 'warn' : 'bad');
    $('#kvExt').textContent = pct(t.extShare);
    $('#kvRCap').textContent = fmt(t.rCapacity) + ' 人';
    for (const k of COV_KEYS) this._refreshUtilRow(k);
    const g = t.goodsRatio;
    const gEl = $('#kvGoods');
    gEl.textContent = g < 0.92 ? '货物短缺 ' + g.toFixed(2) : g > 1.08 ? '货物过剩 ' + g.toFixed(2) : '均衡 ' + g.toFixed(2);
    gEl.className = 'v ' + (g < 0.92 || g > 1.08 ? 'warn' : 'good');
    this._refreshSigKv();
  }

  /** 红绿灯摘要：开启 / 关闭 / 路口总数（路口默认开启，可在「红绿灯」工具或查看面板里关闭） */
  _refreshSigKv() {
    const c = this.app.city;
    this._refreshTourKv();
    const el = $('#kvSig');
    if (!el) return;
    const on = c.signalCount(), off = c.signalOffCount(), jn = c.junctionCount();
    el.textContent = jn === 0 ? '无路口' : off > 0 ? `${on} 开 / ${off} 关（${jn} 路口）` : `${on} 开（${jn} 路口）`;
    el.className = 'v ' + (off > 0 ? 'warn' : '');
    this._refreshGradeKv();
  }

  /** 纵坡 / 隧道摘要：隧道格数 · 削填格数（道路按纵断面设计高程铺设，山体过高改隧道） */
  _refreshGradeKv() {
    const c = this.app.city;
    const el = $('#kvGrade');
    if (!el) return;
    let tun = 0, cut = 0, fill = 0;
    const L = c.ownedMapList || [];
    for (let k = 0; k < L.length; k++) {
      const i = L[k];
      if (!c.road[i]) continue;
      if (c.roadTunnel && c.roadTunnel[i]) tun++;
      const cf = c.roadCutFill ? c.roadCutFill[i] : 0;
      if (cf > 0.05) cut++; else if (cf < -0.05) fill++;
    }
    el.textContent = tun > 0 ? `隧道 ${tun} 格 · 削填 ${cut + fill} 格` : (cut + fill > 0 ? `削填 ${cut + fill} 格（削 ${cut} / 填 ${fill}）` : '平缓');
    el.className = 'v ' + (tun > 0 ? 'good' : '');
  }

  /** 旅游摘要：吸引力 / 游客数 / 旅游收入 */
  _refreshTourKv() {
    const c = this.app.city;
    const el = $('#kvTour');
    if (!el) return;
    const t = c.tourism;
    if (!t) { el.textContent = '—'; el.className = 'v'; return; }
    el.textContent = `${t.visitors} 游客/天 · $${Math.round(t.revenue)}/天`;
    el.className = 'v ' + (t.visitors > 0 ? 'good' : '');
    el.parentElement.title = `旅游吸引力 ${(t.score || 0).toFixed(2)} / 1.5（公园·休闲·高教·枢纽 + 林荫大道/步行街氛围）`;
  }

  refreshFinance() {
    const c = this.app.city, f = c.finance;
    $('#finRev').textContent = fmtMoney(f.rev);
    $('#finCost').textContent = fmtMoney(f.upRoad + f.upFac);
    const fp = $('#finPol'), ft = $('#finToll');
    if (fp) { fp.textContent = fmtMoney(f.upPol || 0) + ' / 天'; fp.className = 'v ' + ((f.upPol || 0) > 0 ? 'warn' : ''); }
    if (ft) { ft.textContent = fmtMoney(f.toll || 0) + ' / 天'; ft.className = 'v ' + ((f.toll || 0) > 0 ? 'good' : ''); }
    const fl = $('#finLoan'), fd = $('#finDebt');
    const loanDay = this.app.city.loanDaily ? this.app.city.loanDaily() : (f.loan || 0);
    if (fl) { fl.textContent = fmtMoney(loanDay) + ' / 天'; fl.className = 'v ' + (loanDay > 0 ? 'bad' : ''); }
    if (fd) {
      const debt = this.app.city.loanDebt ? this.app.city.loanDebt() : 0;
      const cap = loanCapacity(this.app.city.milestone);
      fd.textContent = debt > 0.5 ? `${fmtMoney(debt)} / ${fmtMoney(cap)}` : `0 / ${fmtMoney(cap)}`;
      fd.className = 'v ' + (debt > cap * 0.8 ? 'warn' : debt > 0.5 ? '' : '');
    }
    const net = $('#finNet');
    net.textContent = (f.net >= 0 ? '净 +' : '净 ') + fmtMoney(f.net) + ' / 天';
    net.style.color = f.net >= 0 ? 'var(--good)' : 'var(--bad)';
    this.refreshTax();
  }

  refreshTax() {
    const c = this.app.city;
    for (const z of ['R', 'C', 'I']) {
      const el = $(`#tax${z}`);
      if (document.activeElement !== el) el.value = c.tax[z];
      $(`#tax${z}v`).textContent = c.tax[z] + '%';
    }
  }

  // =====================================================================
  // 悬停信息面板
  // =====================================================================
  /** 隐藏查看面板（并清掉当前查看上下文） */
  hideInspect() {
    const box = $('#inspect');
    if (box) box.classList.remove('show');
    this._inspectCell = -1;
    this._inspectVehicleId = -1;
  }

  /**
   * 显示某辆车的信息面板（点击车辆时由 App 调用；面板内容随帧刷新）。
   * 车辆一直存在则持续显示其速度/状态/位置；车辆消失（到达/退役）自动关闭并回到格查看或隐藏。
   */
  showVehicleInspect(v) {
    if (!v) { this.hideInspect(); return; }
    this._inspectVehicleId = v.id;
    this._inspectCell = -1;
    this._refreshVehicleInspect(v);
  }

  /** 刷新车辆信息面板（若车辆已不存在 → 关闭面板） */
  _refreshVehicleInspect(vIn) {
    const box = $('#inspect');
    if (!box) return;
    const app = this.app;
    let v = vIn || null;
    if (!v) {
      const list = (app.world && app.world._vehSys && app.world._vehSys.list) || [];
      for (let k = 0; k < list.length; k++) if (list[k].id === this._inspectVehicleId && !list[k]._dead) { v = list[k]; break; }
    }
    if (!v || v._vis === false || v._dead) {
      // 车辆已离开 / 被移除：关闭面板（并通知 App 清理选中状态）
      this._inspectVehicleId = -1;
      box.classList.remove('show');
      if (app._selVehicleId >= 0) { app._selVehicleId = -1; if (app.world && app.world.setSelectedVehicle) app.world.setSelectedVehicle(null); }
      return;
    }
    const m = vehicleInfoModel(v, app.city);
    box.innerHTML = `<div class="ih"><span class="badge" style="background:${m.color};color:#0b1118">${m.badge}</span><span class="title">${m.title}</span><span class="coords">${m.coords}</span></div>`
      + m.rows.map(([k, val]) => `<div class="irow"><span>${k}</span><span>${val}</span></div>`).join('')
      + `<div class="idesc">${m.desc}</div>`;
    box.classList.add('show');
  }

  showInspect(cell, hover) {
    const c = this.app.city;
    const box = $('#inspect');
    if (cell < 0 || !c.inb(cell % GRID, (cell / GRID) | 0)) { box.classList.remove('show'); this._inspectCell = -1; return; }
    // 正在查看某辆车时，点击格子 → 切回格信息（清掉车辆上下文）
    this._inspectVehicleId = -1;
    this._inspectCell = cell;
    const x = cell % GRID, y = (cell / GRID) | 0;
    if (c.ownedCell && !c.ownedCell(x, y)) {
      // 未购买地块：显示地块索引、价格、可买性
      const pi = parcelOfMap(x, y);
      const can = !c.parcelBlockReason(pi);
      box.innerHTML = `<div class="ih"><span class="badge" style="background:#3a4250;color:#cfd8e3">未购买地块</span><span class="title">地块 #${pi}</span><span class="coords">(${x}, ${y})</span></div>` +
        `<div class="irow"><span>价格</span><span>$${c.parcelPrice(pi).toLocaleString('en-US')}</span></div>` +
        `<div class="irow"><span>可购买</span><span>${can ? '是（与已拥有地块相邻）' : '否（需先买相邻地块）'}</span></div>` +
        `<div class="idesc">这片地块尚未购买：按 <b>L</b> 切换到「地块」工具后点击购买（每块 16×16 模拟格）。购买后可修路、规划分区与建设施。</div>`;
      box.classList.add('show');
      return;
    }
    const z = c.zoneAtMap(cell), rd = c.road[cell], ft = c.facType[cell];
    // 该模拟格内的建筑锚点（2×2 分区格中等级最高的）与分区细格统计
    const anchor = c._anchorInMap(cell);
    const lv = anchor >= 0 ? c.bldLvl[anchor] : 0;
    let routeAction = '';
        let badge = '空地', color = '#6f7c8c', title = '未规划地块', rows = [], desc = '';
    if (ft !== 0) {
      const def = FAC_DEF[ft];
      const fobj = c.facilityAt ? c.facilityAt(cell) : null;
      const lv = Math.max(1, Math.min(FAC_MAX_LV, (fobj && fobj.lv) || 1));
      const st = facStat(def, lv);
      const connected = !!(fobj && c.facilityConnected && c.facilityConnected(cell));
      badge = connected ? (lv >= FAC_MAX_LV ? '设施 · 满级' : `设施 · ${lv} 级`) : '设施 · 未接路';
      color = connected ? '#' + def.accent.toString(16).padStart(6, '0') : '#b45309';
      title = def.name;
      desc = def.desc;
      rows.push(['道路接入', connected ? '已接入道路（正常工作）' : '未接入道路（不工作：不提供覆盖 / 容量 / 服务车，不能升级）']);
      if (!connected) rows.push(['恢复方式', '在设施占地外圈（边上，不含对角）铺一条可通行地面道路']);
      rows.push(['等级', `${lv} / ${FAC_MAX_LV} 级`]);
      // 电 / 水（K2 管网）：沿道路传输，不再按半径覆盖 → 显示联网状态与该网络容量/需求
      const isNetUtil = def.cov === 'power' || def.cov === 'water';
      if (isNetUtil) {
        const un = c._utilNet;
        const fi = c.facIdx && c.facIdx[cell] >= 0 ? c.facIdx[cell] : -1;
        const nIdx = un && fi >= 0 ? un[def.cov].netOfFac[fi] : -1;
        if (nIdx >= 0) {
          const cap = un[def.cov].capOf[nIdx] || 0, dem = un[def.cov].demOf[nIdx] || 0;
          const eff = un[def.cov].effOf[nIdx] || 0;
          rows.push(['管网接入', `已接入道路电网/水网（该网络共 ${un.count} 张网中的 1 张）`]);
          rows.push(['网络供需', `${fmt(dem)} / ${fmt(cap)} ${COV_UNIT[def.cov] || ''}（效率 ${Math.round(eff * 100)}%）`]);
        } else {
          rows.push(['管网接入', connected ? '已接路，但所在道路没有其它设施（等待联网）' : '未接入道路（不工作）']);
        }
        rows.push(['传输方式', '沿道路铺设（可通行地面道路 = 电缆 / 水管）；临街建筑自动接入；不同路网互不相连']);
        rows.push(['容量', `${fmt(st.capacity)} ${COV_UNIT[def.cov] || ''}` + (st.next ? ` → ${fmt(st.next.capacity)} ${COV_UNIT[def.cov] || ''}` : '（已满级）')]);
      } else {
        rows.push(['覆盖半径', `${st.radius} 格` + (st.next ? `（下级 ${st.next.radius} 格）` : '（已满级）')]);
        if (def.capacity) {
          const unit = COV_UNIT[def.cov] || '人';
          const dem = c.util[def.cov] ? c.util[def.cov].dem : 0;
          rows.push(['容量', `${fmt(st.capacity)} ${unit}（当前负荷 ${fmt(dem)} ${unit} · ${c.util[def.cov] ? Math.round(Math.min(1, c.util[def.cov].eff) * 100) : 100}%）`]);
          if (st.next) rows.push(['下级容量', `+${fmt(st.next.capacity - st.capacity)} ${unit} → ${fmt(st.next.capacity)} ${unit}`]);
        } else if (st.next) {
          rows.push(['下级覆盖', `半径 +${st.next.radius - st.radius} 格`]);
        }
      }
      rows.push(['维护', `$${st.upkeep.toLocaleString('en-US')}/天` + (st.next ? ` → $${st.next.upkeep.toLocaleString('en-US')}/天` : '')]);
      // 升级 / 扩建操作行（点击读数条按钮或按 P）
      if (st.maxed) {
        rows.push(['升级', '已达最高等级（3 级）']);
      } else {
        const afford = c.freeMode || c.money >= st.upgradeCost;
        rows.push(['升级费用', `$${st.upgradeCost.toLocaleString('en-US')}（升至 ${lv + 1} 级${afford ? '' : ' · 资金不足'}）`]);
      }
    } else if (rd !== 0 && ROAD_DEF[rd] && ROAD_DEF[rd].track) {
      const def = ROAD_DEF[rd];
      const isMetro = def.track === 'metro';
      const elevLv = c.roadElev ? (c.roadElev[cell] | 0) : 0;
      badge = elevLv ? `轨道 ${elevLv} 级` : (isMetro ? '地铁轨' : '铁路轨'); color = def.css; title = def.name;
      desc = def.desc;
      rows.push(['轨道类型', isMetro ? '地铁轨（独立路权、不堵车）' : '铁路轨（城际/货运）']);
      rows.push(['路宽 / 限速', `路宽 ${def.width.toFixed(1)} 单位 · 限速 ${def.speed} km/h`]);
      rows.push(['临街许可', '不临街（两侧不规划/不长楼）']);
      rows.push(['运行', isMetro ? '在「交通 → 地铁线」里串联地铁站设线，列车沿线路往返' : '在「交通 → 铁路线」里串联火车站设线，火车沿线路往返']);
      // 该格所属线路
      const nearRoutes = (c.routes || []).filter((r) => r.cells.some(([x, y]) => y * GRID + x === cell));
      if (nearRoutes.length) rows.push(['所属线路', nearRoutes.map((r) => `#${r.id} ${({ metro: '地铁线', rail: '铁路线', bus: '公交线' }[r.type] || r.type)}（${r.stops.length} 站 · ${r.len} 格${r.loop ? ' · 环线' : ''}）`).join('、')]);
      else rows.push(['所属线路', '尚未设线（在「交通 → 站点线路」里串联站点）']);
      if (elevLv) rows.push(['结构', `高架 ${elevLv} 级 · 桥面 +${elevLv * 3} 单位`]);
      // 线路删除按钮（该格属于某条站点线路时）
      if (nearRoutes.length) {
        routeAction = `<div class="fac-act"><button class="btn-mini" id="btnRouteDel" data-route-del="${nearRoutes[0].id}" title="删除这条站点线路（列车/火车随之取消；轨道保留）">删除线路 #${nearRoutes[0].id}</button><span class="fac-hint">${({ metro: '地铁线', rail: '铁路线', bus: '公交线' }[nearRoutes[0].type] || '')} · ${nearRoutes[0].stops.length} 站</span></div>`;
      }
    } else if (rd !== 0) {
      const def = ROAD_DEF[rd];
      const elevLv = c.roadElev ? (c.roadElev[cell] | 0) : 0;
      // 该格所属站点线路（公交/地铁/铁路线）
      {
        const rr = (c.routes || []).filter((r) => r.cells.some(([x, y]) => y * GRID + x === cell));
        if (rr.length) {
          const r0 = rr[0];
          rows.push(['站点线路', rr.map((q) => `#${q.id} ${({ metro: '地铁线', rail: '铁路线', bus: '公交线' }[q.type] || q.type)}（${q.stops.length} 站 · ${q.len} 格）`).join('、')]);
          routeAction = `<div class="fac-act"><button class="btn-mini" id="btnRouteDel" data-route-del="${r0.id}" title="删除这条站点线路（车辆随之取消）">删除线路 #${r0.id}</button><span class="fac-hint">${({ metro: '地铁线', rail: '铁路线', bus: '公交线' }[r0.type] || '')}</span></div>`;
        }
      }
      const onElev = elevLv > 0;
      badge = onElev ? `高架 ${elevLv} 级` : '道路'; color = onElev ? '#6b7280' : def.css; title = onElev ? (def.name + ` · 高架 ${elevLv} 级`) : def.name;
      desc = onElev ? `高架桥面（${elevLv} 级，高出地面 ${elevLv * 3} 单位）：可跨越水面与地面道路，造价与维护更高，容量与速度同等级道路。` : def.desc;
      if (def.landmark) desc += ' 林荫大道：沿线地价 +8、步行氛围好。';
      if (def.pedestrian) desc += ' 步行街：车速极低，但沿线商业地价 +10、商业升级更快。';
      const effLanes = c.roadLanesAt ? c.roadLanesAt(cell) : def.lanes;
      rows.push(['车道 / 路宽', `${effLanes} 车道${effLanes !== def.lanes ? '（手动覆盖）' : ''} · 路宽 ${def.width.toFixed(1)} 单位（单车道 ${def.laneW.toFixed(1)}）· 限速 ${def.speed} km/h`]);
      rows.push(['临街许可', def.zoning ? `可临街地块 ≤ ${def.maxFrontage} 分区格宽` : '不临街（两侧不能规划/建房）']);
      // 单行方向 / 节点类型
      const rdir = c.roadDir ? c.roadDir[cell] : 0;
      if (rdir) {
        const DN = { 1: '北 ↑', 2: '东 →', 4: '南 ↓', 8: '西 ←' };
        rows.push(['单行道', `仅允许 ${DN[rdir] || rdir} 行驶（反方向车辆需绕行）`]);
      } else {
        rows.push(['通行方向', '双向']);
      }
      if (c.roadMask) {
        const m = c.roadMask[cell] || 0;
        const bits = (m & 1 ? 1 : 0) + (m & 2 ? 1 : 0) + (m & 4 ? 1 : 0) + (m & 8 ? 1 : 0);
        const kd = bits >= 3 ? '路口（可在「节点编辑」里拖动重连）' : bits === 1 ? '端点（可拖动延伸）' : (m === 5 || m === 10) ? '直线路段' : '拐角（可拖动）';
        rows.push(['节点类型', kd]);
      }
      // 城市连接口（外部连接）：在已购边界上的道路格 = 城市出入口
      const cn = c.connectionAt ? c.connectionAt(cell) : null;
      if (cn) {
        const ST = { N: '北', S: '南', E: '东', W: '西' };
        rows.push(['城市连接口', `外部连接 · ${ST[cn.side] || ''}侧（箭头指向城外）· 人和车由此进出`]);
        rows.push(['连接状态', `当前共 ${c.connections.length} 个连接口 · 到连接口 ${c._distBorder[cell] < Infinity ? c._distBorder[cell].toFixed(1) + ' 分钟' : '不可达'}`]);
      } else if (c.connections && c.connections.length === 0) {
        rows.push(['连接状态', '⚠ 没有城市连接口：外来人口/车流进不来']);
      }

      // 路口红绿灯数量摘要（右侧交通视图 / 顶栏不需要，这里放在道路行末尾不占空间）
      rows.push(['饱和度', Math.round(c.congestion[cell] * 100) + '%（≥100% 拥堵）']);
      rows.push(['日流量', fmt(c.trafficMod[cell]) + ' 次/天']);
      rows.push(['单格容量', def.cap + ' 次/天']);
      rows.push(['行程时间系数', c.travelTime[cell].toFixed(2) + 'x']);
      if (onElev) rows.push(['结构', `高架 ${elevLv} 级 · 桥面 +${elevLv * 3} 单位（最高 ${3 * 3}）· 桥墩 + 引桥坡道`]);
      // 纵坡 / 隧道 / 削填：道路按纵断面设计高程铺设（相邻格高差 ≤ 1.0 单位/格）
      if (!onElev) {
        const isTun = c.isTunnel ? c.isTunnel(cell) : false;
        const deck = c.deckAt ? c.deckAt(cell) : null;
        const cf = c.cutFillAt ? c.cutFillAt(cell) : 0;
        if (isTun) {
          rows.push(['纵断面', `隧道段 · 路面高程 ${deck !== null ? deck.toFixed(1) : '—'} 单位（山体保留，路面埋在山下）`]);
          rows.push(['隧道洞口', '与普通道路衔接处有门框洞口；隧道段不可见路面，车辆仍按路面通行']);
        } else if (deck !== null) {
          const nat = c._gradeNat ? c._gradeNat[cell] : null;
          const gradeTxt = nat !== null ? ` · 原地面 ${nat.toFixed(1)}` : '';
          rows.push(['纵断面', `路面高程 ${deck.toFixed(1)} 单位（自然地形 ${nat !== null ? nat.toFixed(1) : '—'}）${gradeTxt}`]);
        }
        if (Math.abs(cf) > 0.05) {
          rows.push(['削方 / 填方', cf > 0 ? `削方 ${cf.toFixed(1)} 单位（削低山坡让路面通过）` : `填方 ${(-cf).toFixed(1)} 单位（垫高路基/路堤）`]);
        }
      }
      const juncRep = c.junctionRepOf ? c.junctionRepOf(cell) : -1;
      const junc = juncRep >= 0;
      const sv = c.signal ? (c.signal[juncRep >= 0 ? juncRep : cell] | 0) : 0;
      if (junc && sv === 1) {
        // 四向独立相位：显示当前放行方向 / 倒计时 / 各方向灯色（红/黄/绿）
        const tt = this.app.world ? (this.app.world._simT || 0) : 0;
        const cy = signalCycleAt(c, juncRep, tt);
        const DIRN = { N: '北', E: '东', S: '南', W: '西' };
        const CN = { red: '红灯', yellow: '黄灯', green: '绿灯', off: '无路' };
        const stTxt = SIG_DIRS.map((d) => `${DIRN[d]}${CN[cy.states[d]]}`).join(' · ');
        rows.push(['信号灯', `开启 · ${phaseName(cy)} ${cy.remain.toFixed(1)}s（周期 ${cy.cycleLen.toFixed(1)}s）`]);
        rows.push(['四向灯色', stTxt]);
        rows.push(['信号规则', '红停 · 黄判断 · 绿行；绿灯时长按该方向进口拥堵自适应；每向一组横式三灯（红/黄/绿各一）']);
      } else if (junc && sv === 2) {
        rows.push(['信号灯', '已关闭 · 车辆自由通行，不限灯、不封顶拥堵']);
      }
    } else if (z !== 0) {
      const zd = ZONE_DEF[z];
      badge = zd.key + ' 区'; color = zd.css; title = zd.name;
      desc = zd.desc;
      rows.push(['服务度', Math.round(c.service[cell] * 100) + '%']);
      rows.push(['地价', Math.round(c.landValue[cell]) + ' / 100（指数）']);
      rows.push(['可达性', Math.round(c.access[cell] * 100) + '%']);
      rows.push(['污染吸入', Math.round(c.pollutionIn[cell] * 100) + '%（吸入浓度）']);
      rows.push(['噪声', Math.round(c.noise[cell] * 100) + '%（相对强度）']);
      // 分区细格（96×96）统计：该模拟格 2×2 分区格中各类分区/建筑数量
      const zc = [0, 0, 0, 0, 0];
      for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) {
        const zi = (y * 2 + qy) * ZGRID + (x * 2 + qx);
        zc[c.zone[zi]]++;
        if (c.lotRoot[zi] >= 0) zc[4]++;
      }
      rows.push(['细格', `2×2 分区格：R${zc[Z_R]} C${zc[Z_C]} I${zc[Z_I]} · 地块${zc[4]}`]);
      if (lv > 0) {
        const a = anchor;
        const lvA = c.bldLvl[a];
        const lvName = (LEVEL_NAMES[lvA] || ('L' + lvA)) + ' · ' + (LEVEL_TITLES[lvA] || '');
        const ad = c._adOf(a) || { a: c.lotSpan[a] || 1, d: c.lotDepth[a] || 1 };
        const cells = c._lotCellsOf(a).length;
        if (c.zone[a] === Z_R) rows.unshift(['建筑', `${lvName} · ${fmt(c.dwellers[a], 1)}/${fmt(c.jobCapR[a], 0)} 人`]);
        else if (c.zone[a] === Z_C) rows.unshift(['建筑', `${lvName} · ${fmt(c.jobsC[a], 1)} / ${fmt(c.jobCapC[a], 0)} 岗位`]);
        else rows.unshift(['建筑', `${lvName} · ${fmt(c.jobsI[a], 1)} / ${fmt(c.jobCapI[a], 0)} 岗位`]);
        const front = c._anchorOnStreet(a) ? '临街有效' : '临街失效（道路不足）';
        rows.push(['地块', `沿街 ${ad.a} × 进深 ${ad.d} 分区格 = ${cells} 格（${(ad.a * ZCELL)}×${(ad.d * ZCELL)} 世界单位）· ${front}`]);
        rows.push(['年龄', c.bldAge[a].toFixed(0) + ' 天']);
        // 火灾状态：该建筑是否正在着火（火苗标记 + 查看面板双重可见）
        const fire = (c.fires || []).find((f) => f.anchor === a);
        if (fire) rows.unshift(['火情', `⚠ 火灾中 · 火势 ${Math.round(fire.grow * 100)}% · 已持续 ${fire.age.toFixed(1)} 天（消防覆盖内会被扑灭，否则会蔓延烧毁）`]);
      } else {
        // 未建成：给出该模拟格内各分区细格的“临街深度”提示
        let best = 255, frontN = 0;
        for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) {
          const zi = (y * 2 + qy) * ZGRID + (x * 2 + qx);
          const d = c._zoneDepth(zi);
          if (d < best) best = d;
          if (d === 0) frontN++;
        }
        if (best === 0) rows.unshift(['状态', `临街第一排（${frontN}/4 格可萌芽）· 等待生长`]);
        else if (best < ZONE_DEPTH) rows.unshift(['状态', `距可建道路 ${best} 分区格深 · 需先有临街地块`]);
        else rows.unshift(['状态', '不在可建道路的分区带内（需贴支路/干道）']);
      }
    } else {
      rows.push(['地形', c.terrain[cell] === 2 ? '水域' : c.terrain[cell] === 1 ? '丘陵' : '平原']);
      const rb = c._adjRoadBonusMap(cell);
      const rbd = rb === 0 ? null : ROAD_DEF[rb];
      rows.push(['邻路', rb === 0 ? '不邻路（不可规划/生长）' : (rbd && rbd.track ? `邻接 ${rbd.name}（轨道不临街）` : '邻接 ' + rbd.name + `（${rbd.lanes} 车道）`)]);
      rows.push(['分区细格', `${ZGRID}×${ZGRID} 格（每格 ${ZCELL} 世界单位，每模拟格 2×2）`]);
      desc = '空地。分区需贴着支路/干道两侧（纵深最多 ' + ZONE_DEPTH + ' 个分区格）；建筑只能从临街第一排分区格生长。';
    }
    // 路口红绿灯开关按钮（查看模式下点选路口后出现；点在路口簇的任意一格都会作用到同一个路口）
    let sigAction = '';
    if (ft === 0 && c.road[cell] !== 0 && c.junctionRepOf && c.junctionRepOf(cell) >= 0) {
      const sigRep = c.junctionRepOf(cell);
      const sv = c.signal ? (c.signal[sigRep] | 0) : 0;
      const on = sv === 1;
      sigAction = `<div class="fac-act"><button class="btn-mini sig${on ? ' on' : ' off'}" id="btnSigToggle" data-sig-toggle="${cell}" title="切换该路口的红绿灯开关（路口默认开启）">${on ? '关闭红绿灯' : '开启红绿灯'}</button><span class="fac-hint">${on ? '当前：开启（红灯停/绿灯行）' : '当前：已关闭（自由通行）'}</span></div>`;
    }
    // 设施升级操作按钮（查看模式下点选设施后出现；未接路的设施不工作 → 先铺路再升级）
    let facActions = '';
    if (ft !== 0) {
      const def = FAC_DEF[ft];
      const fobj = c.facilityAt ? c.facilityAt(cell) : null;
      const lv = Math.max(1, Math.min(FAC_MAX_LV, (fobj && fobj.lv) || 1));
      const st = facStat(def, lv);
      const connected = !!(fobj && c.facilityConnected && c.facilityConnected(cell));
      if (!connected) {
        facActions = `<div class="fac-act"><button class="btn-mini" id="btnFacUp" disabled title="设施未接入道路，先在设施旁铺一条可通行地面道路">未接路 · 无法升级</button><span class="fac-hint">在占地外圈铺一条道路即可恢复</span></div>`;
      } else if (st.maxed) {
        facActions = `<div class="fac-act"><button class="btn-mini" id="btnFacUp" disabled>已满级</button><span class="fac-hint">${lv} 级 · 覆盖 ${st.radius} 格 · $${st.upkeep}/天</span></div>`;
      } else {
        const afford = c.freeMode || c.money >= st.upgradeCost;
        facActions = `<div class="fac-act"><button class="btn-mini up${afford ? '' : ' lack'}" id="btnFacUp" data-fac-up="${cell}" title="原地升级 / 扩建（占地不变，覆盖与容量提升，维护增加）">升级到 ${lv + 1} 级 · $${st.upgradeCost.toLocaleString('en-US')}</button><span class="fac-hint">${afford ? '按 P 也可升级' : '资金不足'}</span></div>`;
      }
    }
    box.innerHTML = `
      <div class="ih"><span class="badge" style="background:${color};color:${badgeFg(color)}">${badge}</span><span class="title">${title}</span><span class="coords">(${x}, ${y})</span></div>
      ${rows.map(([k, v]) => `<div class="irow"><span>${k}</span><span>${v}</span></div>`).join('')}
      ${sigAction}
      ${routeAction}
      ${facActions}
      <div class="idesc">${desc}</div>`;
    box.classList.add('show');
  }

  // =====================================================================
  // 修路读数（角度 / 长度 / 费用）——跟随鼠标
  // =====================================================================
  showRoadReadout(deg, len, ev, snapStep, bulge, straight, elev, opts = {}) {
    const el = document.getElementById('roadReadout');
    if (!el) return;
    const d = Math.round(deg);
    const arrow = ['→', '↘', '↓', '↙', '←', '↖', '↑', '↗'][((Math.round((((deg % 360) + 360) % 360) / 45)) % 8)];
    const costCls = ev.affordable ? '' : 'bad';
    const reasonTxt = ev.error || (ev.counts ? [ev.counts.water ? `${ev.counts.water} 格水域（需高架桥）` : '', ev.counts.facility ? `${ev.counts.facility} 格设施占用` : '', ev.counts.unowned ? `${ev.counts.unowned} 格未购买地块` : ''].filter(Boolean).join(' · ') : '');
    const blocked = (ev.blocked > 0 || reasonTxt) ? ` · <span class="bad">${reasonTxt || (ev.blocked + ' 格不可建')}</span>` : '';
    const app = this.app;
    if (opts && opts.routeMode) {
      const nm = opts.routeName || '站点线路';
      const col = opts.routeColor || '#3b82f6';
      const stopsN = opts.stops || 0, cellsN = opts.cells || 0;
      const err = opts.error ? `<div class="rr-line bad">不可设线：${opts.error}</div>` : '';
      // 公交线必须闭环：未闭环时给出明确的下一步提示（已报错时不重复）
      const loopHint = opts.mustLoop && !opts.error
        ? (opts.loop ? '<div class="rr-line">公交环线已<b>闭环</b> · 按 Enter 或再点起点完成</div>'
          : `<div class="rr-line bad">公交线必须闭环：继续加站或把末站接到起点${stopsN >= 2 ? '（再点起点 / 相邻站点闭合）' : ''}</div>`)
        : '';
      el.innerHTML = `
        <div class="rr-angle"><b style="color:${col}">${nm}</b><span>◉</span><em>${opts.mustLoop ? '公交环线' : '站点线路'}</em></div>
        <div class="rr-line">已选站点 <b>${stopsN}</b> 个${cellsN ? ` · 连通 <b>${cellsN}</b> 格 (${(cellsN * 0.08).toFixed(2)} km)` : ''}${opts.loop ? ' · <b>环线</b>' : ''}</div>
        <div class="rr-line">点击站点继续加站 · 再点起点闭合 · Enter 完成 · 右键取消</div>
        ${loopHint}
        ${err}`;
      el.style.left = Math.min(window.innerWidth - 260, app._lastMouseX + 18) + 'px';
      el.style.top = Math.max(70, app._lastMouseY - 74) + 'px';
      el.classList.add('show');
      return;
    }
    const targetLen = app._roadRoute ? app._roadRoute.cells.length : Math.max(1, Math.round(len));
    const curves = !straight && Math.abs(bulge || 0) >= 0.022;
    // 圆弧总转角：矢高比 bulge = tan(θ/4) → θ = 4·atan(bulge)（整条弧从起点切线转到终点切线的角度，度）
    const arcDeg = curves ? (4 * Math.atan(Math.abs(bulge)) * 180 / Math.PI) : 0;
    const bdeg = curves ? ` · 弧 ${arcDeg.toFixed(0)}° ${bulge > 0 ? '左' : '右'}弯` : '';
    const tags = [];
    if (opts.align) tags.push('对齐');
    if (opts.lenSnap) tags.push('长度吸附');
    if (opts.oneWay) tags.push('单行·' + ({ 1: '北↑', 2: '东→', 4: '南↓', 8: '西←' }[opts.oneWay] || ''));
    if (opts.snapKind === 'junction') tags.push('起笔·路口');
    else if (opts.snapKind === 'endpoint') tags.push('起笔·端点');
    else if (opts.snapKind === 'corner') tags.push('起笔·拐角');
    else if (opts.snapKind === 'stroke') tags.push('起笔·曲线点');
    const modeLine = tags.length ? `<div class="rr-tags">${tags.map((t) => `<span>${t}</span>`).join('')}</div>` : '';
    const errLine = (!ev.affordable && ev.cost > 0) ? `<div class="rr-line bad">资金不足：需要 $${ev.cost.toLocaleString()}${ev.blocked ? '' : '（可在设置里买地/攒钱）'}</div>` : (reasonTxt ? `<div class="rr-line bad">不可建：${reasonTxt}</div>` : '');
    const gr = opts.grade;
    const gradeLine = gr && (gr.cut || gr.fill || gr.tunnel)
      ? `<div class="rr-line">纵坡：${gr.tunnel ? `<span style="color:#93c5fd">隧道 ${gr.tunnel} 格</span> · ` : ''}${gr.cut ? `削方 ${gr.cut} 格` : ''}${gr.cut && gr.fill ? ' · ' : ''}${gr.fill ? `填方 ${gr.fill} 格` : ''}${gr.tunnel ? ` · 隧道加价 $${(gr.tunnel * 2600).toLocaleString()}` : ''}</div>`
      : '';
    el.innerHTML = `
      <div class="rr-angle"><b>${d}°</b><span>${arrow}</span>${(snapStep && !opts.align) ? `<em>吸附 ${snapStep}°</em>` : `<em>${opts.align ? '平行/垂直对齐' : (opts.mode === 'oneway' ? '单行道' : (opts.mode === 'straight' ? '直线' : '自由'))}</em>`}</div>
      <div class="rr-line">路线 <b>${targetLen}</b> 格（约 ${(len * 0.08).toFixed(2)} km）${curves ? bdeg : ''}${elev ? ` · <span style="color:#ffd166">高架 ${elev} 级 (+${elev * 3} 单位${elev > 1 ? ' · 坡道需 +3 引桥过渡' : ''})</span>` : ''}${ev.upgrade ? ` · 升级 ${ev.upgrade} 格` : ''}${blocked}</div>
      <div class="rr-line ${costCls}">费用 <b>$${ev.cost.toLocaleString()}</b>${ev.add ? ` · 新建 ${ev.add} 格` : ''}${ev.upgrade ? ` · 升级 ${ev.upgrade} 格` : ''}</div>
      ${gradeLine}
      ${modeLine}${errLine}`;
    el.style.left = Math.min(window.innerWidth - 230, app._lastMouseX + 18) + 'px';
    el.style.top = Math.max(70, app._lastMouseY - 74) + 'px';
    el.classList.add('show');
  }

  /** 节点编辑读数（跟随鼠标）：旧位置 → 新位置、重连格数、不可行原因 */
  showNodeMoveReadout(plan, pos) {
    const el = document.getElementById('roadReadout');
    if (!el) return;
    const app = this.app;
    const same = plan.same || (plan.x === pos.x && plan.y === pos.y);
    let body;
    if (same) body = `<div class="rr-line">节点位置未变</div>`;
    else if (plan.ok) body = `<div class="rr-line">节点 (${pos.x}, ${pos.y}) → <b>(${pos.nx}, ${pos.ny})</b> · 重连 <b>${plan.reconnect.length}</b> 格</div><div class="rr-line">松开提交 · 右键 / Esc 取消</div>`;
    else body = `<div class="rr-line bad">不可移动：${plan.reason || ''}</div>`;
    el.innerHTML = `<div class="rr-angle"><b>节点编辑</b><span>✥</span><em>拖动</em></div>${body}`;
    el.style.left = Math.min(window.innerWidth - 230, app._lastMouseX + 18) + 'px';
    el.style.top = Math.max(70, app._lastMouseY - 70) + 'px';
    el.classList.add('show');
  }
  hideNodeMoveReadout() { this.hideRoadReadout(); }

  hideRoadReadout() {
    const el = document.getElementById('roadReadout');
    if (el) el.classList.remove('show');
  }

  // =====================================================================
  // 小地图 / 历史曲线
  // =====================================================================
  drawMinimap() {
    const c = this.app.city;
    const ctx = this._mmCtx;
    // 小地图显示「已拥有范围」（初始 48×48；购买地块后自动缩放显示整个已购区域）
    const ob = c.ownedBounds ? c.ownedBounds() : { x0: 0, y0: 0, x1: GRID - 1, y1: GRID - 1 };
    const spanX = Math.max(1, ob.x1 - ob.x0 + 1), spanY = Math.max(1, ob.y1 - ob.y0 + 1);
    const S = 400, cs = S / Math.max(spanX, spanY);
    ctx.clearRect(0, 0, S, S);
    ctx.fillStyle = 'rgba(18,22,28,0.6)';
    ctx.fillRect(0, 0, S, S);
    for (let y = ob.y0; y <= ob.y1; y++) {
      for (let x = ob.x0; x <= ob.x1; x++) {
        const i = y * GRID + x;
        const px = (x - ob.x0) * cs, py = (y - ob.y0) * cs;
        if (c.road[i]) {
          const con = Math.min(1, c.congestion[i]);
          ctx.fillStyle = con > 0.8 ? '#ef6a5a' : con > 0.45 ? '#f0b04a' : '#c8d0da';
        } else if (c.facType[i]) {
          ctx.fillStyle = '#7cc4ff';
        } else if (c.zoneAtMap(i)) {
          const zz = c.zoneAtMap(i);
          ctx.fillStyle = ZONE_DEF[zz].css;
          ctx.globalAlpha = c._mapHasBld(i) ? 0.95 : 0.38;
          ctx.fillRect(px, py, cs + 0.4, cs + 0.4);
          ctx.globalAlpha = 1;
          continue;
        } else if (c.terrain[i] === 2) {
          ctx.fillStyle = 'rgba(90,140,190,0.45)';
        } else continue;
        ctx.fillRect(px, py, cs + 0.4, cs + 0.4);
      }
    }
    // 相机中心
    const tg = this.app.controls.target;
    const cx = (tg.x / CELL + GRID / 2 - ob.x0) * cs, cy = (tg.z / CELL + GRID / 2 - ob.y0) * cs;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(cx, cy, 6, 0, 6.283); ctx.stroke();
  }

  drawHistory() {
    const c = this.app.city;
    const ctx = this._histCtx;
    const W = 580, H = 150;
    ctx.clearRect(0, 0, W, H);
    const hist = c.history;
    if (hist.length === 0) {
      ctx.fillStyle = 'rgba(255,255,255,0.25)';
      ctx.font = '13px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('每 30 天记录一次…', W / 2, H / 2);
      return;
    }
    const data = hist.slice(-24);
    const maxPop = Math.max(50, ...data.map((d) => d.pop));
    const maxMoney = Math.max(50, ...data.map((d) => Math.abs(d.money)));
    const x = (k) => 10 + (k / Math.max(1, data.length - 1)) * (W - 20);
    // 人口面积
    ctx.beginPath();
    data.forEach((d, k) => { const yy = H - 8 - (d.pop / maxPop) * (H - 22); k ? ctx.lineTo(x(k), yy) : ctx.moveTo(x(k), yy); });
    ctx.strokeStyle = '#ffcf7a'; ctx.lineWidth = 2; ctx.stroke();
    // 幸福度
    ctx.beginPath();
    data.forEach((d, k) => { const yy = H - 8 - (d.happiness / 100) * (H - 22); k ? ctx.lineTo(x(k), yy) : ctx.moveTo(x(k), yy); });
    ctx.strokeStyle = '#58c98a'; ctx.lineWidth = 1.6; ctx.stroke();
    // 资金（0 轴居中）
    ctx.beginPath();
    data.forEach((d, k) => { const yy = H - 8 - ((d.money / maxMoney) * 0.5 + 0.5) * (H - 22); k ? ctx.lineTo(x(k), yy) : ctx.moveTo(x(k), yy); });
    ctx.strokeStyle = '#4f9dff'; ctx.lineWidth = 1.4; ctx.setLineDash([3, 3]); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.font = '11px monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`峰值人口 ${fmt(maxPop)}`, 10, 14);
    ctx.textAlign = 'right';
    ctx.fillText(`第 ${data[data.length - 1].day} 天`, W - 10, 14);
  }

  // =====================================================================
  // Toast
  // =====================================================================
  toast(title, msg = '', type = 'info', ttl = 3200) {
    const box = $('#toasts');
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.innerHTML = `<span class="t">${title}</span><span class="m">${msg}</span>`;
    box.appendChild(el);
    this._toasts.push({ el, t0: performance.now(), ttl });
    while (box.children.length > 4) box.firstChild.remove();
  }
}

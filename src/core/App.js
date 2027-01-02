// 游戏应用层：把模拟核心（City）与渲染、界面粘合在一起
// 维护：工具状态、输入处理、撤销/重做、镜头、主循环、存档
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  GRID, N, CELL, DAYS_PER_SECOND, SPEEDS, ZONE_DEF, ROAD_DEF, FAC_DEF, FAC_BY_KEY, MILESTONES, Z_R, Z_C, Z_I,
  TRANSIT, LINE_TYPES, MAX_LV, LOT_SHAPES, ZGRID, ZN, ZCELL, ZSUB, ZONE_DEPTH, PARCEL_COUNT, HOME, PARCEL, PARCEL_GRID, ELEV,
  facStat, facLvOf, FAC_MAX_LV, COV_UNIT, isTrackRoad,
} from '../sim/constants.js';
import { City, parcelOfMap, parcelRect, parcelPriceForRing } from '../sim/City.js';
import { applyPreset } from '../sim/preset.js';
import { planInterchange, applyInterchange, interchangeList } from '../sim/interchange.js';
import { WorldView } from '../render/WorldView.js';
import { snapDirection, snapEndpoint, rasterizeLine, evaluateRoute, commitRoute, arcPoints, arcCells, bulgeFromPointer, freeEndpoint, polylineCells, polylineLength, snapToRoadNet, snapLength, snapToAlign, nearbyRoadDirection, roadCellKind, planNodeMove, moveRoadNode, routeErrorSummary, ROUTE_REASON, alignDirection, snapGeom, snapLengthPt, snapTotalLength, curveBulge } from '../sim/roadtools.js';
import { UIManager } from '../ui/UIManager.js';
import { VIEW_KEYS, VIEW_GROUPS, VIEW_BY_KEY } from '../sim/views.js';

const SAVE_KEY = 'modelforge-city-save-v1';

/** 向量 → 最近的主方向（南北 / 东西）：1=N 2=E 4=S 8=W（与 roadDir 位一致）；0 = 无法判定 */
function dirOfVector(dx, dy) {
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return 0;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 2 : 8;
  return dy >= 0 ? 4 : 1;
}
/** 向量 → 单位方向向量 {ux, uy}（单行道虚线与箭头方向用）；0 向量返回 {0,0} */
function dirVecOf(dx, dy) {
  const l = Math.hypot(dx, dy);
  return l > 1e-6 ? { ux: dx / l, uy: dy / l } : { ux: 0, uy: 0 };
}

// 俯仰（R 俯视 / F 仰视）的可调范围与手感：单位弧度。
// 注意：这里用的是 OrbitControls 的极角 polar（相机与 +Y 轴的夹角）：
//   - polar 越小 → 相机越靠上 → 越是俯视（top-down）；polar = 0 就是正上方
//   - polar ≈ π/2 → 相机与目标同高（平视）；polar > π/2 → 相机低于目标（仰视）
// 所以：min 对应最大俯视（几乎垂直向下），max 对应最大仰视（相机压到目标下方往上看）。
// 初始 0.82（约 47°）与既有默认斜俯视视角一致；π/2 ≈ 1.5708。
const PITCH = {
  min: 0.03,        // 最大俯视（≈1.7°，几乎垂直向下）
  max: 1.9,         // 最大仰视（≈109°，相机低于目标、抬头看天际线）
  rate: 1.5,        // 按住时的目标极角推进速度（rad/s ≈ 86°/s）
  smoothHold: 9,    // 按住时的指数平滑系数
  smoothFree: 14,   // 松开后的收敛系数
  camClear: 4,      // 仰视时相机离地的最小净空（世界单位）
};

export class App {
  constructor(canvas, uiRoot) {
    this.city = new City(20261231);
    this.city.generateTerrain(20261231);

    // ---- Three.js 基础 ----
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xe8ebef);
    // 雾距随世界尺度放大（世界 = 256×256 模拟格 × 8 世界单位 = 2048；旧 48 世界只有 384）
    this.scene.fog = new THREE.Fog(0xe8ebef, 700, 2400);
    this.camera = new THREE.PerspectiveCamera(42, 1, 1, 2000);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.09;
    this.controls.maxPolarAngle = PITCH.max;
    this.controls.minPolarAngle = PITCH.min;
    this.controls.minDistance = 26;
    this.controls.maxDistance = 1300;
    this.controls.zoomSpeed = 1.1;
    this.controls.rotateSpeed = 0.75;
    this.controls.panSpeed = 1.0;
    this.controls.screenSpacePanning = false;
    // 左键专用于“使用工具/画路/拖拽”，不再控制视角；视角靠 右键平移 + 滚轮/中键缩放 + Q/E 旋转 + W/A/S/D 平移
    this.controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    this.controls.touches = { ONE: null, TWO: THREE.TOUCH.DOLLY_PAN };
    // 初始镜头对准“已拥有地块”的中心（初始 48×48 → 中心 24,24）；配合世界 256×256 坐标（世界中心在 (128,128)）
    this._centerCamera(HOME / 2 - 1, HOME / 2 + 1, 138, 0.82);

    this._lastT = performance.now();
    this.world = new WorldView(this.scene, this.city);
    this.world._app = this; // 让车辆时间倍率读取镜头距离 / 模拟速度
    this.ui = new UIManager(uiRoot, this);

    // ---- 工具状态 ----
    this.tool = 'inspect'; // inspect | road | zone | facility | dezone | demolish | transit
    this.roadType = 1;
    this.roadSnap = 0; // 道路角度吸附步长（度）：0 自由角度（默认）/ 15 / 45 / 90
    this.roadSnapRadius = 2.2; // 端点吸附到路网（路口/端点/拐角/曲线点）的半径（格）：0 = 关闭
    this.roadAlign = true;     // 对齐吸附：靠近已有道路时自动平行/垂直对齐（按住 Alt 临时关闭）
    this.roadLenSnap = 0;      // 长度吸附步长（格）：0 = 关闭 / 4 / 8（把终点沿方向吸到整数倍）
    this.roadElev = 0; // 道路高度级别：0 地面 / 1..ELEV.levels 逐级抬高（PageUp 升高、PageDown 降低；每级 +3 世界单位）
    this.roadCurve = 0; // 当前拖拽的矢高比（圆弧弯曲），0 = 直线
    this._phase = null; // 修路手势阶段：'line'（拖出线段）→ 'bend'（移动指针弯曲成弧）
    this._roadRoute = null;
    this.drawMode = 'curve';  // 修路绘制模式（K2 风格）：'curve' 曲线 / 'straight' 直线 / 'oneway' 单行道
    this.roadOneWay = 0;      // 画路时给新路设单行道方向：0 双向 / 1 N / 2 E / 4 S / 8 W（沿起笔→落笔方向）
    this.roadGuideDir = 0;    // 辅助对齐方向组：0（0/90 正交）/ 45（45/135）/ 30（30/120）/ 60（60/150），-1 = 关
    this._selSeg = null;      // 选中的道路段（oneway/laneedit 点击整段）：{ cells, type }
    this.zoneType = Z_R;
    this.facType = 1;
    this.transitKind = 'bus';   // 交通建造工具：bus/taxi/freight 线路，metro/rail 轨道
    this.routeType = 'metro';   // 站点线路类型：metro / rail / bus
    this._routeStops = [];      // 正在绘制的站点线路站点列表
    this._routePreview = null;
    this.dirSel = 0;            // 单行道工具当前选择的方向：0 双向 / 1 N / 2 E / 4 S / 8 W（与 roadMask 位一致）
    this.laneSel = 0;           // 车道工具当前选择的车道数：0 恢复默认 / 2 / 4 / 6
    this.interchangeKey = 'roundabout'; // 立交模板：roundabout / overpass / diamond / clover
    this.interchangeRot = 0;    // 立交模板旋转：0..3（顺时针 90°×n）
    this._nodeDrag = null;      // 节点编辑拖拽状态：{ cell, plan }
    this._nodeHover = -1;       // 节点编辑悬停的节点格
    this._transitRoute = null;  // 拖拽中的线路/轨道预览
    this.viewMode = 'none';
    this.brush = 1; // 1 / 3 / 5 笔刷尺寸
    this.terrainMode = 'raise'; // 地形编辑：raise 抬高 / lower 降低 / flat 整平
    this.terrainRadius = 3;     // 地形笔刷半径（模拟格）
    this.terrainStrength = 1;   // 每次涂抹的高度变化强度（×0.35 世界单位）
    this._lastTerrainCell = -1; // 地形拖拽：上一格（避免同一格重复叠加）
    this.shiftDown = false;
    this.altDown = false;

    // ---- 输入 / 历史 ----
    this._raycaster = new THREE.Raycaster();
    this._ndc = new THREE.Vector2();
    this._plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this._ground = new THREE.Vector3();
    this._hoverCell = -1;
    this._selVehicleId = -1;   // 点击选中的车辆 id（查看面板显示车辆信息）
    this._drag = null;
    this._lastPaintCell = -1;
    this._keys = new Set();
    this._undo = [];
    this._redo = [];
    this._unemployedTicks = 0;
    this._shortTicks = 0;
    this._toastTimer = 0;

    this._bindInput();
    this._onResize();
    window.addEventListener('resize', () => this._onResize());

    // 首次进入：加载存档 → 否则展示预设蓝图（未开始模拟）
    // 注意：世界已扩为 256×256，旧存档（48×48）加载后镜头需对准已购范围中心
    const loaded = this.tryLoadSave(false);
    if (!loaded) {
      applyPreset(this.city);
      this.ui.showWelcome();
    } else {
      this.ui.hideWelcome();
      this.focusOnOwned();
    }
    this.world.rebuildAll();
    this.ui.refreshAll();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  /** 当前绘制模式（给 UI 读）：'curve' | 'straight' | 'oneway' */
  get roadDrawMode() {
    if (this.drawMode === 'oneway') return 'oneway';
    if (this.drawMode === 'straight' || this.roadStraightMode) return 'straight';
    return 'curve';
  }

  _centerCamera(tx, ty, dist, polar) {
    // 注意：世界坐标原点 = 世界中心（GRID/2, GRID/2）；tx/ty 是模拟格坐标
    const target = new THREE.Vector3((tx - GRID / 2) * CELL, 0, (ty - GRID / 2) * CELL);
    this.controls.target.copy(target);
    const az = 0.78;
    const r = Math.hypot(dist, dist * Math.cos(polar));
    this.camera.position.set(
      target.x + Math.sin(az) * dist * Math.sin(polar) * 1.1,
      dist * Math.cos(polar),
      target.z + Math.cos(az) * dist * Math.sin(polar) * 1.1
    );
    this.camera.lookAt(target);
    this.controls.update();
    // 同步俯仰状态，避免下次按 F/R 时先“跳回”旧角度
    this._qPitch = clampPolar(polar);
    this._qPitchTgt = this._qPitch;
  }

  _onResize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // =====================================================================
  // 主循环
  // =====================================================================
  _loop() {
    requestAnimationFrame(this._loop);
    const now = performance.now();
    const dt = Math.min((now - this._lastT) / 1000, 0.1);
    this._lastT = now;
    // 模拟推进：速度按「天/秒」换算，累加器保证高倍速下均匀
    if (!this.city.paused && this.city.speed > 0) {
      const days = dt * DAYS_PER_SECOND * SPEEDS[this.city.speed];
      this._dayAcc = (this._dayAcc || 0) + days;
      // 每帧最多推进 1 天；大城一天要 200ms+，走 tickStep 时间片（每帧预算 ~6ms），
      // 把一天拆到多帧跑完，帧率不被模拟卡死；小镇几毫秒就跑完，节奏不变。
      if (this._dayAcc >= 1) {
        const budget = this._simBudgetMs !== undefined ? this._simBudgetMs : 6;
        const done = this.city.tickStep ? this.city.tickStep(1, budget) : (this.city.tickDay(1), true);
        if (done) this._dayAcc -= 1;
      }
    } else if (this.city.tickInProgress && this.city.abortTick) {
      // 暂停：放弃进行中的半天，恢复后从下一天重新开始（避免暂停后参数冻结在半途状态）
      this.city.abortTick();
      if (this._dayAcc >= 1) this._dayAcc = Math.floor(this._dayAcc);
    }
    if (this._dayAcc > 6) this._dayAcc = 0;
    if (this.city.events.length > 3) this.city.events.splice(0, this.city.events.length - 3);
    this.city.events.length && this._drainEvents();
    this.world.frameUpdate(dt, this.viewMode, this.city);
    this._applyYaw(dt);
    this._applyPitch(dt);
    this._applyPan(dt);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.ui.frameUpdate(dt);
  }

  _drainEvents() {
    for (const ev of this.city.events) {
      let tone = 'gold';
      if (ev.type === 'connection' || ev.type === 'facility' || ev.type === 'loan') tone = 'ok';
      else if (ev.type === 'fire') tone = 'warn';
      else if (ev.type === 'policy') tone = 'info';
      this.ui.toast(ev.title, ev.text, tone, ev.type === 'connection' || ev.type === 'fire' ? 3600 : undefined);
    }
    this.city.events.length = 0;
  }

  // =====================================================================
  // 输入
  // =====================================================================
  _bindInput() {
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', (e) => this._onPointerDown(e));
    window.addEventListener('pointermove', (e) => this._onPointerMove(e));
    window.addEventListener('pointerup', (e) => this._onPointerUp(e));
    el.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if (e.key === 'Shift') this.shiftDown = true;
      if (e.key === 'Alt') this.altDown = true;
      const k = e.key.toLowerCase();
      if (k === '1') this.setTool('road', { roadType: 1 });
      else if (k === '2') this.setTool('road', { roadType: 2 });
      else if (k === '3') this.setTool('road', { roadType: 3 });
      // 注意：R / F 已分配给相机俯仰（R 俯视、F 仰视），不再作为分区/设施工具切换键；
      // 住宅/商业/工业用 C / V / X 或底栏选择，服务设施从底栏「设施」进入
      else if (k === 'c') this.setTool('zone', { zoneType: Z_C });
      else if (k === 'v') this.setTool('zone', { zoneType: Z_I });
      else if (k === 'x') this.setTool('dezone');
      else if (k === 'g') this.cycleRoadSnap();
      else if (k === 'l') this.toggleStraightRoad();
      else if (k === 'h') { this.roadElev = this.roadElev > 0 ? 0 : 1; this.ui.syncTool(); this.ui.toast('道路高度', this.roadElev ? `高架 ${this.roadElev} 级：新修的路抬高 ${this.roadElev * ELEV.height} 单位，可跨水` : '回到地面道路', 'info', 2000); }
      else if (k === 'pageup') { e.preventDefault(); this.setRoadElev(this.roadElev + 1); }
      else if (k === 'pagedown') { e.preventDefault(); this.setRoadElev(this.roadElev - 1); }
      else if (k === 't') this.setTool('signal');
      else if (k === 'u') this.startOneWayDraw();
      else if (k === 'j') this.setTool('laneedit');
      else if (k === 'k') this.setTool('nodeedit');
      else if (k === 'p') this.upgradeSelectedFacility();
      else if (k === 'r' && this.tool === 'interchange') { this.rotateInterchange(1); }
      else if (k === 'escape') {
        if (this.tool === 'route' && this._routeStops.length) { this._cancelRoute(); }
        else if (this._drag) { this._cancelDrag(); }
        else if (this._selVehicleId >= 0 || this.ui._inspectCell >= 0 || this.ui._inspectVehicleId >= 0) { this.closeInspect(); }
        else this.setTool('inspect');
      }
      else if (k === 'enter' && this.tool === 'route') { e.preventDefault(); this._finishRoute(); }
      else if (k === 'backspace' && this.tool === 'route' && this._routeStops.length) { e.preventDefault(); this._routeStops.pop(); this._updateRoutePreview(); }
      else if (k === 'n' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); this.cycleView(e.shiftKey ? -1 : 1); }
      else if (k === '0') this.setViewMode('none');
      else if (k === ' ') { e.preventDefault(); this.togglePause(); }
      else if (k === '[' || k === ']') this.ui.cycleSpeed(k === ']' ? 1 : -1);
      else if (k === 'z' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); }
      else if (k === 'y' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); this.redo(); }
      this._keys.add(k);
    });
    window.addEventListener('keyup', (e) => {
      if (e.key === 'Shift') this.shiftDown = false;
      if (e.key === 'Alt') this.altDown = false;
      this._keys.delete(e.key.toLowerCase());
    });
    window.addEventListener('blur', () => {
      this._keys.clear();
      this.shiftDown = false;
      this.altDown = false;
      this._qYawTarget = 0;
      this._panTgt = { x: 0, z: 0 };
    });
  }

  /**
   * 相机方位角（yaw）补间目标：Q/E 按住时持续转动（平滑），松开后由弹簧收敛，
   * 避免“按一下跳一截、长按卡顿”的突跳感。只改水平方位，不动俯仰与距离。
   */
  _applyYaw(dt) {
    const kq = this._keys.has('q'), ke = this._keys.has('e');
    const want = (ke ? 1 : 0) - (kq ? 1 : 0); // Q = 逆时针(+)，E = 顺时针(-)
    const target = this._qYawTarget || 0;
    if (want !== 0) {
      // 按住：以 100°/s 的目标角速度推进，指数平滑跟上（约 0.12s 达到）
      this._qYawTarget = target + want * 1.9 * dt;
    } else {
      // 松开：目标停住；实际角度用弹簧追平，尾巴丝滑收住
      this._qYawTarget = target;
    }
    const cur = this._qYaw || 0;
    const tgt = this._qYawTarget;
    const k = 1 - Math.exp(-dt * (want !== 0 ? 9 : 14));
    const delta = (tgt - cur) * k;
    if (Math.abs(delta) < 1e-5 && Math.abs(tgt - cur) < 1e-4) { this._qYaw = 0; this._qYawTarget = 0; return; }
    // 旋转相机位置向量绕目标点的 Y 轴
    const cam = this.camera, tc = this.controls.target;
    const dx = cam.position.x - tc.x, dz = cam.position.z - tc.z;
    const c = Math.cos(delta), sn = Math.sin(delta);
    cam.position.x = tc.x + dx * c - dz * sn;
    cam.position.z = tc.z + dx * sn + dz * c;
    this._qYaw = cur + delta;
    this.controls.update();
  }

  /**
   * 相机俯仰（F 仰视 / R 俯视）：F 让相机降低到目标下方（仰视），R 让相机升高趋近正上方（俯视）。
   * 与 Q/E 同一套「目标 + 指数平滑」：按住持续推进、松开收敛；只改极角，保持目标点 / 方位角 / 距离不变。
   * 极角是 OrbitControls 的 polar（与 +Y 夹角）：减小 = 抬高相机（俯视），增大 = 压低相机（仰视）。
   * 受 PITCH.min / PITCH.max 限制，不会翻到地下。
   */
  _applyPitch(dt) {
    const kr = this._keys.has('r'), kf = this._keys.has('f');
    // R = 俯视（相机升高 → polar 减小）；F = 仰视（相机降低 → polar 增大）
    const want = (kf ? 1 : 0) - (kr ? 1 : 0);
    if (this._qPitch === undefined) {
      this._qPitch = this.controls.getPolarAngle ? this.controls.getPolarAngle() : 0.82;
      this._qPitchTgt = this._qPitch;
    }
    if (want !== 0) this._qPitchTgt = clampPolar(this._qPitchTgt + want * PITCH.rate * dt);
    const cur = this._qPitch, tgt = clampPolar(this._qPitchTgt);
    const k = 1 - Math.exp(-dt * (want !== 0 ? PITCH.smoothHold : PITCH.smoothFree));
    const settled = Math.abs(cur - tgt) < 1e-5;
    const phi = settled ? tgt : cur + (tgt - cur) * k;
    this._qPitch = phi;
    // 俯视/平视（phi ≤ π/2）且已稳定：交给 OrbitControls 自己处理（不干扰右键平移/滚轮缩放）
    if (settled && phi <= Math.PI / 2) return;
    const cam = this.camera, tc = this.controls.target;
    const ox = cam.position.x - tc.x, oy = cam.position.y - tc.y, oz = cam.position.z - tc.z;
    const r = Math.hypot(ox, oy, oz) || 1;
    const az = Math.atan2(ox, oz);
    // 目标点的“地面高度”与仰视时的视线抬升：
    //   俯仰超过平视（phi > π/2）后，相机位于目标下方。为了让相机不钻进地面、同时能看到城市，
    //   把目标点按 same 距离抬到当前地面以上 lift 高度，相机随之等量抬升——机位始终留在地面之上，
    //   镜头朝斜上方看，得到真正的低机位仰视天际线。
    const gy = this.city.groundHeightAt ? this.city.groundHeightAt(tc.x, tc.z) : 0;
    const over = Math.max(0, phi - Math.PI / 2);
    const lift = over > 0 ? (Math.sin(over) * r + PITCH.camClear) : 0;
    tc.y = gy + lift;
    const sinPhi = Math.sin(phi);
    cam.position.set(
      tc.x + Math.sin(az) * r * sinPhi,
      tc.y + r * Math.cos(phi),
      tc.z + Math.cos(az) * r * sinPhi
    );
    this.controls.update();
  }

  /**
   * WASD 平移视角：按住 W/S 沿镜头朝向的前/后移动，A/D 向左/右平移（与 Q/E 旋转共用同一套
   * 「目标 + 指数平滑」手感，松开后短距离滑行收住）。移动的是相机与观察目标，俯仰与距离不变。
   * 速度按「离地高度」缩放：拉得越高，平移越快（与 3D 地图应用一致的直觉）。
   */
  _applyPan(dt) {
    const k = this._keys;
    const fwd = (k.has('w') ? 1 : 0) - (k.has('s') ? 1 : 0);
    const right = (k.has('d') ? 1 : 0) - (k.has('a') ? 1 : 0);
    const want = fwd !== 0 || right !== 0;
    // 相机水平朝向（由相机 → 目标的水平方向，取反得到“镜头看向的方向”）
    const cam = this.camera, tc = this.controls.target;
    let fx = tc.x - cam.position.x, fz = tc.z - cam.position.z;
    const fl = Math.hypot(fx, fz) || 1;
    fx /= fl; fz /= fl;                       // 前向（水平单位向量）
    const rx = -fz, rz = fx;                  // 右向 = 前向顺时针 90°
    // 归一化对角速度，避免斜向走 √2 倍快
    let mx = fx * fwd + rx * right, mz = fz * fwd + rz * right;
    const ml = Math.hypot(mx, mz);
    if (ml > 1e-6) { mx /= ml; mz /= ml; }
    const height = Math.max(20, cam.position.y);
    const speed = Math.max(26, height * 0.45);  // 世界单位/秒
    const tgt = this._panTgt || (this._panTgt = { x: 0, z: 0 });
    if (want) {
      tgt.x += mx * speed * dt;
      tgt.z += mz * speed * dt;
    }
    const cur = this._panCur || (this._panCur = { x: 0, z: 0 });
    const e = 1 - Math.exp(-dt * (want ? 11 : 15));
    const dx = (tgt.x - cur.x) * e, dz = (tgt.z - cur.z) * e;
    if (Math.abs(dx) < 1e-4 && Math.abs(dz) < 1e-4 && Math.abs(tgt.x - cur.x) < 1e-3 && Math.abs(tgt.z - cur.z) < 1e-3) {
      cur.x = 0; cur.z = 0; tgt.x = 0; tgt.z = 0;
      return;
    }
    cur.x += dx; cur.z += dz;
    // 平移相机与观察目标同样的位移（保持相对位置/俯仰/距离）
    cam.position.x += dx; cam.position.z += dz;
    tc.x += dx; tc.z += dz;
    // 把观察目标限制在地图范围内（留一圈边距），避免走进虚空找不到城市
    const lim = GRID * CELL * 0.62;
    const cx = Math.max(-lim, Math.min(lim, tc.x)), cz = Math.max(-lim, Math.min(lim, tc.z));
    cam.position.x += cx - tc.x; cam.position.z += cz - tc.z;
    tc.x = cx; tc.z = cz;
  }

  _pickWorld(cx, cy) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this._ndc.x = ((cx - rect.left) / rect.width) * 2 - 1;
    this._ndc.y = -((cy - rect.top) / rect.height) * 2 + 1;
    this._raycaster.setFromCamera(this._ndc, this.camera);
    const hit = this._raycaster.ray.intersectPlane(this._plane, this._ground);
    if (!hit) return null;
    // 浮点格坐标（格心在整数 (x, y) 处）
    return { fx: this._ground.x / CELL + GRID / 2 - 0.5, fy: this._ground.z / CELL + GRID / 2 - 0.5 };
  }

  /** 采样世界坐标 → 分区细格浮点坐标（格心在整数 zx,zy 处） */
  pickZoneWorld(cx, cy) {
    const w = this._pickWorld(cx, cy);
    if (!w) return null;
    return { zx: (w.fx + 0.5) * ZSUB - 0.5, zy: (w.fy + 0.5) * ZSUB - 0.5, fx: w.fx, fy: w.fy };
  }

  _pickCell(cx, cy) {
    const w = this._pickWorld(cx, cy);
    if (!w) return -1;
    const x = Math.round(w.fx), y = Math.round(w.fy);
    if (x < 0 || y < 0 || x >= GRID || y >= GRID) return -1;
    return y * GRID + x;
  }

  /**
   * 修路拖拽实时计算（曲线版）：
   *   阶段 1 「line」：起点 → 指针（吸附角度）为弦，先画直线；
   *   阶段 2 「bend」：指针的垂直偏移当作“弓高”，把弦弯成圆弧（矢高 = 指针到弦的垂距）。
   *   预览与最终路面都按圆弧采样绘制（顺滑曲线），模拟层按圆弧 4 连通栅格化。
   */
  /**
   * 修路拖拽实时计算（精细编辑版，参考《城市：天际线》）：
   *   1) 起笔吸附：起点若靠近路口/端点/拐角/曲线点（roadSnapRadius 内）→ 吸到该点（节点连接）
   *   2) 方向吸附：角度步长（自由/15/45/90）；roadAlign 打开时若靠近已有道路，优先平行/垂直对齐
   *   3) 长度吸附：roadLenSnap（4/8 格）把终点沿方向吸到整数倍
   *   4) 曲线：指针相对弦的垂直偏移 → 圆弧（矢高比），直线模式强制 0
   *   5) 评估：逐格可行性与原因（水域/设施/未购买/资金），分段上色 + 读数面板错误提示
   * 阶段 1「line」直线；阶段 2「bend」弯弧。
   */
  _updateRoadDrag(cx, cy, startCell) {
    const d = this._drag;
    if (!d) return;
    if (d.tool === 'transit') { this._updateTransitDrag(cx, cy, startCell); return; }
    const w = this._pickWorld(cx, cy);
    if (!w) return;
    const c = this.city;
    const mode = d.roadMode || 'curve'; // 曲线 / 直线 / 单行道
    // ---- 起笔吸附（按下时确定，并固定到 drag 上避免抖动）----
    if (!d.startSnap) {
      const sr = this.roadSnapRadius || 0;
      const sn0 = sr > 0 ? snapToRoadNet(c, w.fx, w.fy, sr, { nodesOnly: false, includeStroke: true }) : { hit: false };
      let sx0 = startCell % GRID, sy0 = (startCell / GRID) | 0;
      let snapKind = '';
      if (sn0.hit && sn0.dist <= sr) { sx0 = sn0.x; sy0 = sn0.y; snapKind = sn0.kind; }
      d.startSnap = { x: sx0, y: sy0, kind: snapKind };
    }
    const sx = d.startSnap.x, sy = d.startSnap.y;
    // ---- 方向：对齐吸附（平行/垂直/辅助方向，兼容任意角度道路）+ 角度吸附 ----
    const rawDx = w.fx - sx, rawDy = w.fy - sy;
    let usedAlign = false;
    let al = null;
    if (this.roadAlign && !this.altDown) {
      const extra = this._alignExtras();
      al = alignDirection(c, sx, sy, rawDx, rawDy, d.snapStep, { extra, tol: 12 });
      if (al.aligned) { usedAlign = true; }
    }
    if (!al) al = alignDirection(c, sx, sy, rawDx, rawDy, d.snapStep, { extra: null, tol: 0 });

    // ---- 曲线弯弧（K2 手感：拖拽先定弦，再侧移弯弧）----
    //   规则：起笔后指针沿当前方向拉出弦（直线）；当指针相对弦线「侧向」偏离超过死区（0.28 格）时，
    //   方向与弦长冻结（B 点不再跟着指针转），侧向偏移量决定弓高 → 形成圆弧；
    //   回到弦线附近（侧偏 < 死区）后恢复自由方向，可以继续拉长/改方向。
    const bendOn = (mode === 'curve' && !d.forceStraight);
    let bulge = 0;
    let chordEnd = null; // 弯弧时的弦终点（冻结）
    if (bendOn) {
      if (!d.curveU) d.curveU = { ux: al.ux, uy: al.uy };
      const u = d.curveU;
      const tProj = rawDx * u.ux + rawDy * u.uy;
      const lat = -rawDx * u.uy + rawDy * u.ux; // 指针相对弦线的有符号侧偏（格）
      if (Math.abs(lat) > 0.28 && tProj >= 1.6) {
        // 弯弧：弦长取「已拉出的最大长度」冻结（d.curveT），方向仍用冻结的 u
        const T = Math.max(1.6, d.curveT || tProj);
        chordEnd = { x: sx + u.ux * T, y: sy + u.uy * T };
        const cb = curveBulge(sx, sy, chordEnd.x, chordEnd.y, w.fx, w.fy, 1.6, { maxPerp: 6.5 });
        bulge = cb.ok ? cb.bulge : 0;
        if (Math.abs(bulge) < 1e-3) chordEnd = null;
      } else {
        d.curveU = { ux: al.ux, uy: al.uy };
        d.curveT = Math.max(0, Math.min(GRID, tProj));
      }
    }
    let sn;
    if (chordEnd) {
      sn = { ex: chordEnd.x, ey: chordEnd.y, deg: (Math.atan2(d.curveU.uy, d.curveU.ux) * 180) / Math.PI, len: Math.hypot(chordEnd.x - sx, chordEnd.y - sy), ux: d.curveU.ux, uy: d.curveU.uy };
    } else {
      const t = Math.max(0.45, rawDx * al.ux + rawDy * al.uy);
      const ex = Math.max(0, Math.min(GRID - 1, sx + al.ux * t));
      const ey = Math.max(0, Math.min(GRID - 1, sy + al.uy * t));
      sn = { ex, ey, deg: al.deg, len: Math.hypot(ex - sx, ey - sy), ux: al.ux, uy: al.uy };
    }
    let bx = sn.ex, by = sn.ey;
    // ---- 落笔几何吸附：靠近已有道路段（投影到线段 / 端点）时把终点吸过去（K2 风格的接路）----
    let endSnapInfo = null;
    const endR = (this.roadSnapRadius || 0) * 0.75;
    if (!chordEnd && endR > 0 && Math.hypot(bx - sx, by - sy) > 1.2) {
      const eg = snapGeom(c, bx, by, endR, { includeStroke: true });
      if (eg.hit && eg.kind !== 'stroke') {
        // 只在终点确实靠近该段时才吸（避免拖拽中途把整条路拽歪）
        const dist2 = Math.hypot(eg.x - bx, eg.y - by);
        if (dist2 <= Math.min(endR, 0.9)) { bx = eg.x; by = eg.y; endSnapInfo = eg; sn = { ...sn, ux: bx - sx, uy: by - sy, len: Math.hypot(bx - sx, by - sy) }; }
      }
    }
    // ---- 长度吸附：把总长吸到 4 / 8 格整数倍（K2 风格）----
    if (this.roadLenSnap > 0 && !endSnapInfo && !chordEnd) {
      const l0 = Math.hypot(bx - sx, by - sy);
      const ux = l0 > 1e-6 ? (bx - sx) / l0 : sn.ux, uy = l0 > 1e-6 ? (by - sy) / l0 : sn.uy;
      const sp = snapTotalLength(sx, sy, ux, uy, l0, this.roadLenSnap);
      bx = sp.ex; by = sp.ey;
      sn = { ...sn, ux, uy, len: sp.len };
    }
    const cacheKey = bx.toFixed(3) + ',' + by.toFixed(3) + ':' + bulge.toFixed(3) + ':' + d.roadType + ':e' + this.roadElev + ':' + d.snapStep + ':' + (usedAlign ? 1 : 0) + ':' + this.roadLenSnap + ':' + mode + ':' + (this.roadOneWay | 0) + ':' + sx.toFixed(2) + ',' + sy.toFixed(2);
    if (this._roadCacheKey === cacheKey && this._roadRoute) return;
    const straight = Math.abs(bulge) < 1e-3;
    let pts;
    if (straight) pts = [{ x: sx, y: sy }, { x: bx, y: by }];
    else {
      const n = Math.max(10, Math.min(80, Math.ceil(Math.hypot(bx - sx, by - sy) * 1.4)));
      pts = arcPoints(sx, sy, bx, by, bulge, n);
    }
    const cells = polylineCells(pts);
    const ev = evaluateRoute(c, cells, d.roadType, { elev: this.roadElev });
    const world = (gx, gy) => [(gx - GRID / 2 + 0.5) * CELL, (gy - GRID / 2 + 0.5) * CELL];
    const previewW = pts.map((q) => world(q.x, q.y));
    const arcLen = polylineLength(pts);
    const segValid = new Array(GRID * GRID).fill(false);
    const segReason = new Array(GRID * GRID).fill('');
    for (let k = 0; k < cells.length; k++) {
      const [cx1, cy1] = cells[k];
      if (cx1 < 0 || cy1 < 0 || cx1 >= GRID || cy1 >= GRID) continue;
      const ci = cy1 * GRID + cx1;
      const ok = ev.segValid[k] !== false;
      if (!segValid[ci] || !ok) { segValid[ci] = ok; segReason[ci] = ok ? '' : (ev.reasons[k] || ''); }
    }
    const rawDeg = Math.atan2(w.fy - sy, w.fx - sx) * 180 / Math.PI;
    const realDeg = Math.atan2(by - sy, bx - sx) * 180 / Math.PI;
    // 单行道方向：单行道模式下沿「起笔 → 落笔」方向自动取主方向；其它模式取「新路单行」按钮选的方向
    const oneWayDir = mode === 'oneway' ? dirOfVector(bx - sx, by - sy) : (this.roadOneWay | 0);
    this.roadCurve = bulge;
    this._roadRoute = {
      cells, pts, bulge, arcLen, cost: ev.cost, add: ev.add, upgrade: ev.upgrade, blocked: ev.blocked, affordable: ev.affordable,
      end: [bx, by], bend: !straight, elev: this.roadElev, reasons: segReason, counts: ev.counts, error: ev.error,
      startSnap: d.startSnap, mode, oneWayDir, dirVec: dirVecOf(bx - sx, by - sy),
    };
    const snapDeg = usedAlign ? al.deg : (d.snapStep > 0 ? Math.round(rawDeg / d.snapStep) * d.snapStep : rawDeg);
    const delta = ((realDeg - snapDeg + 540) % 360) - 180;
    this.world.setRoadPreview({ previewW, segValid, snapDeg, angle: realDeg, deltaDeg: straight && (d.snapStep > 0 || usedAlign) ? delta : 0, elev: this.roadElev, reasons: segReason, affordable: ev.affordable, direction: oneWayDir || undefined, mode }, d.roadType, c);
    const marks = [];
    if (d.startSnap.kind) marks.push({ x: sx, y: sy, color: d.startSnap.kind === 'stroke' ? 0xffd166 : 0x3ddc84, r: 1.15 });
    if (endSnapInfo) marks.push({ x: endSnapInfo.x, y: endSnapInfo.y, color: 0x3ddc84, r: 1.15 });
    else if (!chordEnd && this.roadSnapRadius > 0) {
      const es = snapToRoadNet(c, bx, by, this.roadSnapRadius * 0.75, {});
      if (es.hit && es.kind !== 'stroke') marks.push({ x: es.x, y: es.y, color: 0x3ddc84, r: 1.15 });
    }
    this.world.setNodeMarks(marks);
    this.ui.showRoadReadout(realDeg, arcLen, ev, d.snapStep, bulge, straight, this.roadElev, {
      align: usedAlign, lenSnap: this.roadLenSnap > 0, snapKind: d.startSnap.kind, error: ev.error, startSnap: d.startSnap,
      grade: { cut: ev.cut || 0, fill: ev.fill || 0, tunnel: ev.tunnel || 0 }, oneWay: oneWayDir || (this.roadOneWay | 0), mode,
    });
    this._roadCacheKey = cacheKey;
  }

  /** 对齐辅助方向（roadGuideDir）：0 → 0/90（正交）；45 → 45/135；30 → 30/120；60 → 60/150；-1 → 关 */
  _alignExtras() {
    const g = this.roadGuideDir;
    if (g === -1) return [];
    if (g === 45) return [45, 135];
    if (g === 30) return [30, 120];
    if (g === 60) return [60, 150];
    return [0, 90];
  }

  /**
   * 给一条刚施工完成的路线设置单行方向（K2 风格：拖拽起笔 → 落笔 即行驶方向）。
   *   · 依次对路线格调用 city.setRoadDirAuto（1 车道道路自动沿该轴改向；路口多向 / 无该向路臂 拒绝）
   *   · 返回 { ok, failed, reasons } 并 toast 汇总
   */
  _applyOneWayToRoute(route, dir) {
    if (!route || !route.cells || !(dir === 1 || dir === 2 || dir === 4 || dir === 8)) return { ok: 0, failed: 0 };
    // 单行判定依赖 roadMask（路臂）：刚铺完的路 mask 还是 0（_onRoadUp 里此时还没重建图）→
    //   先重建一次路网掩码，否则每格都会误报「这个方向没有道路连接」
    this.city._rebuildGraph();
    let ok = 0, failed = 0; const reasons = [];
    for (const [x, y] of route.cells) {
      if (!this.city.inb(x, y)) continue;
      const i = y * GRID + x;
      if (!this.city.road[i]) continue;
      const r = this.city.setRoadDirAuto(x, y, dir);
      if (r.ok) ok++;
      else if (r.reason) { failed++; if (!reasons.includes(r.reason)) reasons.push(r.reason); }
    }
    if (ok > 0) {
      this._changed = true;
      this.city.dirty.graph = true;
      const dn = { 1: '向北 ↑', 2: '向东 →', 4: '向南 ↓', 8: '向西 ←' }[dir] || '';
      this.ui.toast('单行道', `已设单行方向：${dn}（${ok} 格）${failed ? ` · ${failed} 格未设（${reasons[0] || ''}）` : ''}`, failed ? 'info' : 'ok', 2200);
    } else if (failed > 0) {
      this.ui.toast('单行道', `${failed} 格未设单行：${reasons[0] || '该路段不能设单行'}`, 'warn', 2400);
    }
    return { ok, failed };
  }

  _onPointerDown(e) {
    if (e.target !== this.renderer.domElement) return;
    const cell = this._pickCell(e.clientX, e.clientY);
    if (cell < 0) return;
    if (e.button === 0) {
      if (this.tool === 'inspect') { this._inspectAt(e.clientX, e.clientY, cell); return; }
      if (this.tool === 'land') { this._buyParcelAt(cell); return; }
      if (this.tool === 'route') { this._onRouteClick(cell); return; }
      if (this.tool === 'interchange') { this._placeInterchange(cell % GRID, (cell / GRID) | 0); return; }
      // 编辑类操作：先拍快照（用于撤销），再开始涂抹/拖拽
      this._drag = {
        startCell: cell, lastCell: cell, roadStart: cell, roadEnd: cell,
        roadType: this.roadType, snapStep: this._snapStep(), moved: false, tool: this.tool, preSnap: this._snapshot(),
        forceStraight: this.roadStraightMode || this.shiftDown,
        startSnap: null,
        roadMode: this.drawMode === 'oneway' ? 'oneway' : (this.roadStraightMode ? 'straight' : 'curve'),
        roadOneWay: this.drawMode === 'oneway' ? 0 : (this.roadOneWay | 0),
      };
      if (this.tool === 'nodeedit') {
        // 节点编辑：必须是道路节点（端点/路口/拐角）才能拖
        const ni = cell;
        const kind = roadCellKind(this.city, ni);
        if (!(kind === 'endpoint' || kind === 'junction' || kind === 'corner')) {
          const w = this._pickWorld(e.clientX, e.clientY);
          const sn = w ? snapToRoadNet(this.city, w.fx, w.fy, Math.max(2.2, this.roadSnapRadius || 2.2), { nodesOnly: true }) : { hit: false };
          if (!sn.hit) { this.ui.toast('节点编辑', '请按住一个道路端点 / 路口 / 拐角拖动（白色圆环提示处）', 'info', 1800); this._drag = null; return; }
          this._drag.startCell = sn.cell;
        }
        this._nodeDrag = { cell: this._drag.startCell, plan: null };
        this._roadCacheKey = null;
        return;
      }
      this._changed = false;
      this._roadCacheKey = null;
      this._lastZoneWarn = '';
      if (this.tool === 'terrain') this._lastTerrainCell = -1;
      if (this.tool === 'zone' || this.tool === 'dezone') {
        const zw = this.pickZoneWorld(e.clientX, e.clientY);
        if (zw) this._zoneHover = { zx: Math.max(0, Math.min(ZGRID - 1, Math.round(zw.zx))), zy: Math.max(0, Math.min(ZGRID - 1, Math.round(zw.zy))) };
        this._lastPaintZone = this._zoneHover ? { ...this._zoneHover } : null;
      }
      if (this.tool === 'demolish' && this.ui.setCursorActive) this.ui.setCursorActive(true);
      if (this.tool === 'road' || this.tool === 'transit') {
        // 按下时只记起点，不一定立刻铺（松开且未拖动 = 单格）
        this._updateRoadDrag(e.clientX, e.clientY, cell);
      } else if (this.tool === 'oneway' || this.tool === 'laneedit') {
        this._paint(cell, this._zoneHover);
      } else {
        this._paint(cell, this._zoneHover);
      }
    } else if (e.button === 2) {
      if (this._drag) { this._cancelDrag(); return; }
      if (this.tool === 'route' && this._routeStops.length) { this._cancelRoute(); return; }
      if (this.tool === 'inspect') { this.closeInspect(); return; } // 查看工具下右键 = 关闭面板 / 取消选中
      this.setTool('inspect'); // 右键取消当前工具
    } else if (e.button === 1) {
      this._inspectAt(e.clientX, e.clientY, cell);
    }
  }

  /** 节点编辑松开：应用节点移动（撤销快照 → 重建图 → 刷新渲染） */
  _onNodeUp(e, d) {
    const nd = this._nodeDrag;
    this._nodeDrag = null;
    this._drag = null;
    this.world.setNodeMovePreview(null);
    this.world.setNodeMarks([]);
    this.ui.hideNodeMoveReadout();
    if (!nd || !nd.plan) return;
    const plan = nd.plan;
    if (plan.same) { this.ui.toast('节点编辑', '节点没有移动', 'info', 1200); this._changed = false; return; }
    if (!plan.ok) {
      this.ui.toast('无法移动节点', plan.reason || '目标位置不可用', 'warn', 2200);
      this._changed = false; this.ui.refreshAll(); return;
    }
    const sx = nd.cell % GRID, sy = (nd.cell / GRID) | 0;
    const type = this.city.road[nd.cell] || plan.type || 1;
    // 沿用节点所在格的原有高度级别（不跟随当前工具栏选择的高度）
    const nodeElev = this.city.roadElev ? (this.city.roadElev[nd.cell] | 0) : 0;
    const res = moveRoadNode(this.city, sx, sy, plan.x, plan.y, { elev: nodeElev });
    if (!res.ok) {
      this.ui.toast('无法移动节点', res.reason || '目标位置不可用', 'warn', 2200);
      this._applyMapSnapshot(d.preSnap, d.preSnap.money - this.city.money);
      this._changed = false; this.ui.refreshAll(); return;
    }
    // 移动后：旧节点的笔画（曲线）也搬不了 → 删掉覆盖旧/新格子的笔画（避免渲染残留旧路线）
    // 并对新节点与重连格登记一条直线笔画（首尾同点），让它们由矢量笔画层渲染，而不是停留在旧路带/缺口上
    const dropAt = (qx, qy) => { if (this.city._dropStrokesAt) this.city._dropStrokesAt(qy * GRID + qx); };
    dropAt(sx, sy); dropAt(plan.x, plan.y);
    for (const [qx, qy] of (plan.reconnect || [])) dropAt(qx, qy);
    // 清除旧节点的残留笔画格（若旧节点所在笔画已被摘格，剩下的格子由整格路带渲染）
    this.city.dirty.graph = true;
    this.city.dirty.coverage = true;
    this._changed = true;
    this._pushUndo({ label: '节点编辑 · 移动道路', snap: d.preSnap });
    this.city.markCoverageDirty();
    this.world.rebuildAll();
    this.ui.refreshAll();
    this.ui.toast('节点已移动', `道路节点 (${sx}, ${sy}) → (${plan.x}, ${plan.y}) · 已重连 ${(plan.reconnect || []).length} 格`, 'ok', 2000);
    this._changed = false;
  }

  _cancelDrag() {
    if (this.ui.setCursorActive) this.ui.setCursorActive(false);
    const d = this._drag;
    this._drag = null;
    if (!d) return;
    if (this._changed) this._applyMapSnapshot(d.preSnap, d.preSnap.money - this.city.money);
    this.world.clearRoadPreview();
    this.world.setNodeMovePreview(null);
    this.world.setNodeMarks([]);
    this._nodeDrag = null;
    this._roadRoute = null;
    this._transitRoute = null;
    this.ui.hideRoadReadout();
    this.ui.hideNodeMoveReadout();
    this.ui.refreshAll();
  }

  _onPointerMove(e) {
    this._lastMouseX = e.clientX; this._lastMouseY = e.clientY;
    const cell = this._pickCell(e.clientX, e.clientY);
    if (cell !== this._hoverCell) {
      this._hoverCell = cell;
      // 分区工具：悬停以分区细格为目标
      this._zoneHover = null;
      if (this.tool === 'zone' || this.tool === 'dezone') {
        const zw = this.pickZoneWorld(e.clientX, e.clientY);
        if (zw) this._zoneHover = { zx: Math.max(0, Math.min(ZGRID - 1, Math.round(zw.zx))), zy: Math.max(0, Math.min(ZGRID - 1, Math.round(zw.zy))) };
      }
      this.world.setHover(cell, this.tool, this._brushInfo(), this._zoneHover);
      // 说明：查看信息只在「点击」时显示（悬停不再弹面板，避免误触）
      if (cell >= 0 && (this.tool === 'road' || (this.tool === 'transit' && this._isTrackKind(this.transitKind))) && !this._drag) {
        // 悬停提示：从当前格出发，沿吸附角度方向的虚线导引（显示“从这里可以怎么走”）
        const w = this._pickWorld(e.clientX, e.clientY);
        const gtype = this.tool === 'road' ? this.roadType : this._trackRoadId(this.transitKind);
        if (w) this.world.setRoadGuide(cell, w, this._snapStep(), gtype, this.city);
        // 悬停起笔吸附点标记：靠近路网节点/曲线点 / 道路段时高亮（K2 风格的接路提示：绿环=节点，青环=线段投影）
        const sr = this.roadSnapRadius || 0;
        const sn = (sr > 0 && w) ? snapToRoadNet(this.city, w.fx, w.fy, sr, {}) : { hit: false };
        if (sn.hit) this.world.setNodeMarks([{ x: sn.x, y: sn.y, color: sn.kind === 'stroke' ? 0xffd166 : 0x3ddc84, r: 1.1, dy: 0.35 }]);
        else {
          const eg = (sr > 0 && w) ? snapGeom(this.city, w.fx, w.fy, sr * 0.75, { includeStroke: true }) : { hit: false };
          if (eg.hit && eg.kind === 'segment') this.world.setNodeMarks([{ x: eg.x, y: eg.y, color: 0x30d5c8, r: 0.95, dy: 0.32 }]);
          else this.world.setNodeMarks([]);
        }
      }
      if (this.tool === 'nodeedit' && !this._drag) {
        const w = this._pickWorld(e.clientX, e.clientY);
        const sr = Math.max(2.2, this.roadSnapRadius || 2.2);
        const sn = w ? snapToRoadNet(this.city, w.fx, w.fy, sr, { nodesOnly: true }) : { hit: false };
        if (sn.hit) this.world.setNodeMarks([{ x: sn.x, y: sn.y, color: 0x3ddc84, r: 1.35, dy: 0.35 }]);
        else this.world.setNodeMarks([]);
      }
      if ((this.tool === 'oneway' || this.tool === 'laneedit') && !this._drag) {
        this.world.setNodeMarks([]);
      }
    }
    if (this._drag && this._drag.tool === 'nodeedit') {
      const nd = this._nodeDrag;
      if (nd) {
        const w = this._pickWorld(e.clientX, e.clientY);
        if (w) {
          const sx = nd.cell % GRID, sy = (nd.cell / GRID) | 0;
          // 拖动节点：目标格 = 指针就近格（按住 Alt 可自由吸附到路网节点）
          let nx = Math.round(w.fx), ny = Math.round(w.fy);
          nx = Math.max(0, Math.min(GRID - 1, nx)); ny = Math.max(0, Math.min(GRID - 1, ny));
          const key = nx + ',' + ny;
          if (nd.lastKey !== key) {
            nd.lastKey = key;
            const nodeElev = this.city.roadElev ? (this.city.roadElev[nd.cell] | 0) : 0;
            const plan = planNodeMove(this.city, sx, sy, nx, ny, { elev: nodeElev });
            nd.plan = { x: nx, y: ny, ...plan, type: this.city.road[nd.cell] || 1 };
            const type = plan.type || this.city.road[nd.cell] || 1;
            this.world.setNodeMovePreview(plan.ok ? { ok: true, remove: plan.remove, target: plan.target, reconnect: plan.reconnect, cells: plan.cells } : { ok: false, cells: plan.cells || [] }, type, this.city);
            this.world.setNodeMarks([{ x: sx, y: sy, color: 0xe05252, r: 1.3, dy: 0.35 }, { x: nx, y: ny, color: plan.ok ? 0x3ddc84 : 0xd23b3b, r: 1.3, dy: 0.35 }]);
            this.ui.showNodeMoveReadout(plan, { x: sx, y: sy, nx, ny });
          }
        }
        return;
      }
    }
    if (this._drag) {
      const d = this._drag;
      if (d.tool === 'road' || d.tool === 'transit') {
        const eff = this._snapStep();
        if (eff !== d.snapStep) { d.snapStep = eff; this._roadCacheKey = null; }
        this.world.clearRoadGuide();
        // 只要指针移动超过阈值就算拖拽路线
        this._dragMoved = (this._dragMoved || 0) + 1;
        if (this._dragMoved > 2) d.moved = true;
        if (d.moved) this._updateRoadDrag(e.clientX, e.clientY, d.startCell);
        else this._updateRoadDrag(e.clientX, e.clientY, d.startCell);
        return;
      }
      if (cell >= 0 && cell !== d.lastCell) {
        d.moved = true;
        d.lastCell = cell;
        // 分区笔刷：按分区格坐标判断是否换了格
        if (this.tool === 'zone' || this.tool === 'dezone') {
          const zw = this.pickZoneWorld(e.clientX, e.clientY);
          const hz = zw ? { zx: Math.max(0, Math.min(ZGRID - 1, Math.round(zw.zx))), zy: Math.max(0, Math.min(ZGRID - 1, Math.round(zw.zy))) } : null;
          const pz = this._lastPaintZone;
          if (hz && (!pz || pz.zx !== hz.zx || pz.zy !== hz.zy)) { this._lastPaintZone = hz; this._lastZoneWarn = ''; this._paint(cell, hz); }
        } else this._paint(cell);
      }
    }
  }

  _onPointerUp(e) {
    if (this.ui.setCursorActive) this.ui.setCursorActive(false);
    if (!this._drag) return;
    const d = this._drag;
    if (d.tool === 'transit') { this._onTransitUp(e, d); return; }
    if (d.tool === 'nodeedit') {
      this._onNodeUp(e, d);
      return;
    }
    if (d.tool === 'road' || (d.tool === 'transit' && this._isTrackKind(this.transitKind))) {
      this._onRoadUp(e, d);
      return;
    }
    this._drag = null;
    if (d.tool === 'road') {
      const route = this._roadRoute;
      // 起笔吸附点（靠近路口/端点/曲线点时，起笔就吸到那一点）
      const sx0 = d.startSnap ? d.startSnap.x : (d.roadStart % GRID);
      const sy0 = d.startSnap ? d.startSnap.y : ((d.roadStart / GRID) | 0);
      const snapStart = !!(d.startSnap && d.startSnap.kind);
      if (route && route.cells.length >= 2 && (d.moved || snapStart || Math.hypot(route.end[0] - sx0, route.end[1] - sy0) >= 0.9)) {
        const res = commitRoute(this.city, route.cells, d.roadType, { elev: route.elev });
        if (res.changed > 0) {
          this._changed = true;
          const pts = route.pts;
          if (pts && pts.length >= 2) {
            // 只登记「本次真正改动过」的格：与已有道路重叠的部分不再重复登记笔画（否则同一条路被叠画两次）
            const cells = (res.changedCells || []).filter(([x, y]) => this.city.road[y * GRID + x] === d.roadType);
            if (cells.length > 0) this.city.addStroke(d.roadType, pts, cells);
          }
        }
        if (res.failed > 0) {
          const why = route.error || res.reason || '';
          this.ui.toast('部分路段无法施工', `${res.failed} 格：${why || res.reason || '条件不允许'}${route.cost ? ` · 已花 $${route.cost.toLocaleString()}` : ''}`, 'warn', 2600);
        }
        if (route.affordable === false) this.ui.toast('资金不足', `需要 $${route.cost.toLocaleString()}，最多可铺部分路段`, 'warn');
      } else {
        // 单击：铺单格（若起笔吸附到路网点，则该点就是它的目标格）
        const r = this.city.setRoad(Math.round(sx0), Math.round(sy0), d.roadType, { elev: this.roadElev });
        if (r.ok) {
          this._changed = true;
          // 单击单格不登记曲线笔画：交给整格路网渲染（自动获得中心线 / 车道线 / 边线 / 路口设施）
        } else if (r.reason) this.ui.toast('无法施工', `${r.reason}（${Math.round(sx0)}, ${Math.round(sy0)}）`, 'warn');
      }
      this.world.clearRoadPreview();
      if (this.world.setNodeMarks) this.world.setNodeMarks([]);
      this._roadRoute = null;
      this._roadCacheKey = null;
      this.roadCurve = 0;
      this.ui.hideRoadReadout();
      this._dragMoved = 0;
    }
    if (this._changed) {
      this._pushUndo({ label: this._toolLabel(d.tool), snap: d.preSnap });
      this.city.markCoverageDirty();
      // 道路变更可能使某些地块不再合法（如把建筑所在格改成道路）：走一次图与覆盖重建
      this.city.dirty.graph = true;
    }
    this._changed = false;
    this._lastPaintCell = -1;
    this._lastTerrainCell = -1;
    this.world.syncBlocks();
    this.ui.refreshAll();
  }

  /** 修路（含轨道）松开：提交路线并落盘/撤销 */
  _onRoadUp(e, d) {
    const route = this._roadRoute;
    this._drag = null;
    const track = d.tool === 'transit';
    const roadType = track ? this._trackRoadId(this.transitKind) : d.roadType;
    // 起笔吸附点（靠近路口/端点/曲线点时，起笔就吸到那一点）
    const sx0 = d.startSnap ? d.startSnap.x : (d.roadStart % GRID);
    const sy0 = d.startSnap ? d.startSnap.y : ((d.roadStart / GRID) | 0);
    const snapStart = !!(d.startSnap && d.startSnap.kind);
    if (route && route.cells.length >= 2 && (d.moved || snapStart || Math.hypot(route.end[0] - sx0, route.end[1] - sy0) >= 0.9)) {
      const res = commitRoute(this.city, route.cells, roadType, { elev: route.elev });
      if (res.changed > 0) {
        this._changed = true;
        const pts = route.pts;
        if (pts && pts.length >= 2) {
          // 只登记「本次真正改动过」的格：与已有道路重叠的部分不重复登记笔画
          const cells = (res.changedCells || []).filter(([x, y]) => this.city.road[y * GRID + x] === roadType);
          if (cells.length > 0) this.city.addStroke(roadType, pts, cells);
        }
      }
      // 单行道模式：给本次新铺 / 改动的格子设置行进方向（起笔 → 落笔；1 车道沿路改向，方向不符的格提示）
      //   只作用于本次真正改动过的格（changedCells），不波及拖拽经过的既有道路
      const routeForOneWay = res.changedCells && res.changedCells.length ? { ...route, cells: res.changedCells } : route;
      if (route.mode === 'oneway' || d.roadMode === 'oneway') {
        this._applyOneWayToRoute(routeForOneWay, route.oneWayDir || dirOfVector(route.end[0] - sx0, route.end[1] - sy0));
      } else if ((route.oneWayDir || d.roadOneWay) && res.changed > 0) {
        // 曲线 / 直线模式里「新路单行」选了方向：给新路同样设单行
        this._applyOneWayToRoute(routeForOneWay, route.oneWayDir || d.roadOneWay);
      }
      if (res.failed > 0) {
        const why = route.error || res.reason || '';
        this.ui.toast('部分路段无法施工', `${res.failed} 格：${why || res.reason || '条件不允许'}${route.cost ? ` · 已花 $${route.cost.toLocaleString()}` : ''}`, 'warn', 2600);
      }
      if (route.affordable === false) this.ui.toast('资金不足', `需要 $${route.cost.toLocaleString()}，最多可铺部分路段`, 'warn');
    } else {
      // 单击：铺单格
      const r = this.city.setRoad(Math.round(sx0), Math.round(sy0), roadType, { elev: this.roadElev });
      if (r.ok) {
        this._changed = true;
        // 单击单格不登记曲线笔画：交给整格路网渲染（自动获得中心线 / 车道线 / 边线 / 路口设施）
      } else if (r.reason) this.ui.toast('无法施工', `${r.reason}（${Math.round(sx0)}, ${Math.round(sy0)}）`, 'warn');
    }
    this.world.clearRoadPreview();
    if (this.world.setNodeMarks) this.world.setNodeMarks([]);
    this._roadRoute = null;
    this._roadCacheKey = null;
    this.roadCurve = 0;
    this.ui.hideRoadReadout();
    this._dragMoved = 0;
    if (this._changed) {
      // 纵断面 / 隧道结算：削填地形、新隧道补收隧道造价（先重算图与掩码）
      this.city.dirty.graph = true;
      this.city._rebuildGraph();
      let gr = null;
      if (!track) {
        gr = this.city.settleRoadGrade();
        if (gr.tunnels > 0) this.ui.toast('隧道', `${gr.tunnels} 格道路转为隧道（山体保留，洞口衔接）· 隧道造价 $${gr.cost.toLocaleString()}`, 'info', 2600);
      }
      this._pushUndo({ label: this._toolLabel(track ? 'transit' : 'road'), snap: d.preSnap });
      this.city.markCoverageDirty();
      if (track) this.city.dirty.transit = true;
      this.world._lastRoadSig = '';
      this.world.rebuildAll();
    }
    this._changed = false;
    this._lastPaintCell = -1;
    this._lastTerrainCell = -1;
    this.world.syncBlocks();
    if (track) this.world.rebuildAll();
    this.ui.refreshAll();
  }

  // =====================================================================
  // 公共交通建造：线路（公交/出租/货运）与轨道（地铁/铁路）
  //   拖拽体验与修路一致：吸附角度 → 栅格化 → 实时预览 + 费用读数 → 松开提交，可撤销
  // =====================================================================
  _transitName(kind) {
    if (kind === 'metro' || kind === 'rail') return TRANSIT[kind].name + '轨道';
    const lt = TRANSIT.lineTypes[kind];
    return lt ? lt.name : kind;
  }

  _isTrackKind(kind) { return kind === 'metro' || kind === 'rail'; }

  /** 轨道类别 → 路网里的道路类型 id（地铁轨 9 / 铁路轨 10） */
  _trackRoadId(kind) { return kind === 'metro' ? 9 : kind === 'rail' ? 10 : 0; }

  /** 当前交通工具对应的道路类型（轨道走修路工具，线路走线路拖拽） */
  _transitRoadType() { return this._isTrackKind(this.transitKind) ? this._trackRoadId(this.transitKind) : 0; }

  /** 线路/轨道工具下的拖拽：从起点格到当前指针格（吸附角度），预览 + 费用读数 */
  _updateTransitDrag(cx, cy, startCell) {
    const d = this._drag;
    if (!d) return;
    if (this._isTrackKind(this.transitKind)) {
      // 轨道 = 路网的一种道路类型：完全复用修路拖拽（对齐/曲线/吸附/高架/预览/费用）
      d.roadType = this._trackRoadId(this.transitKind);
      d.tool = 'road';
      this._updateRoadDrag(cx, cy, startCell);
      d.tool = 'transit';
      return;
    }
    const w = this._pickWorld(cx, cy);
    if (!w) return;
    const sx = startCell % GRID, sy = (startCell / GRID) | 0;
    const sn = snapEndpoint(sx, sy, w.fx, w.fy, d.snapStep, 0.45);
    const bx = sn.ex, by = sn.ey;
    const kind = this.transitKind;
    const track = this._isTrackKind(kind);
    // 轨道用直线；线路（公交/出租）可沿路弯一点，但简化：都用直线栅格化
    const cells = rasterizeLine(sx, sy, bx, by);
    // 线路工具只保留可通行格（道路；货运也可经过设施）；轨道只保留陆地
    const valid = [];
    for (const [x, y] of cells) {
      if (!this.city.inb(x, y)) continue;
      const i = y * GRID + x;
      if (track) {
        if (this.city.terrain[i] === 2) continue;
        if (kind === 'rail' && (this.city.facType[i] !== 0 || this.city.road[i] !== 0)) continue;
      } else {
        if (!this.city.road[i] && !(kind === 'freight' && this.city.facType[i])) continue;
      }
      valid.push([x, y]);
    }
    const unitCost = track ? TRANSIT[kind].cost : TRANSIT.lineTypes[kind].cost;
    const cost = Math.round(unitCost * valid.length);
    this._transitRoute = { kind, cells: valid, cost, affordable: this.city.money >= cost || this.city.freeMode, end: [bx, by] };
    // 预览：直接用修路的蓝色路线带（同宽同走向）
    const world = (gx, gy) => [(gx - GRID / 2 + 0.5) * CELL, (gy - GRID / 2 + 0.5) * CELL];
    const previewW = [world(sx, sy), world(bx, by)];
    const segValid = new Array(N).fill(false);
    for (const [x, y] of valid) segValid[y * GRID + x] = true;
    // 预览用“支路”宽度（线路/轨道都较细）
    this.world.setRoadPreview({ previewW, segValid, snapDeg: d.snapStep > 0 ? Math.round(Math.atan2(by - sy, bx - sx) * 180 / Math.PI / d.snapStep) * d.snapStep : undefined, angle: Math.atan2(by - sy, bx - sx) * 180 / Math.PI, deltaDeg: 0 }, 1, this.city);
    this.ui.showRoadReadout(Math.atan2(by - sy, bx - sx) * 180 / Math.PI, valid.length, { cost, add: valid.length, upgrade: 0, blocked: cells.length - valid.length, affordable: this.city.money >= cost || this.city.freeMode }, d.snapStep, 0, true);
  }

  /** 松开鼠标：提交线路或轨道 */
  _onTransitUp(e, d) {
    if (this._isTrackKind(this.transitKind)) {
      // 轨道：走修路的提交逻辑（d 是 drag，route 在 this._roadRoute）
      d.tool = 'road';
      d.roadType = this._trackRoadId(this.transitKind);
      this._onRoadUp(e, d);
      return;
    }
    this._drag = null;
    const route = this._transitRoute;
    this._transitRoute = null;
    this.world.clearRoadPreview();
    this.ui.hideRoadReadout();
    if (!route || route.cells.length < 2) {
      this.ui.toast('无法建设', '至少需要 2 格连续的可用位置（线路走道路，轨道走陆地）', 'warn');
      this._changed = false;
      this.ui.refreshAll();
      return;
    }
    const kind = route.kind;
    let res;
    if (this._isTrackKind(kind)) res = this.city.addTrack(kind, route.cells);
    else res = this.city.addLine(kind, route.cells);
    if (res.ok) {
      this._changed = true;
      this._pushUndo({ label: this._toolLabel('transit'), snap: d.preSnap });
      this.ui.toast(this._transitName(kind) + ' 已建成', `${route.cells.length} 格 · 花费 ${res.cost.toLocaleString()}`, 'ok');
      this.city.dirty.transit = true;
      this.world.rebuildAll();
    } else if (res.reason) {
      this.ui.toast('无法建设', res.reason, 'warn');
    }
    this._changed = false;
    this._lastPaintCell = -1;
    this.ui.refreshAll();
  }

  /** 设置交通建造工具（kind: bus/taxi/freight/metro/rail） */
  setTransitTool(kind) {
    this.transitKind = kind;
    this.setTool('transit');
  }

  /** 设置站点线路工具（type: metro/rail/bus） */
  setRouteTool(type) {
    this.routeType = type || 'metro';
    this._routeStops = [];
    this._routePreview = null;
    this.setTool('route');
  }

  /** 右键/取消：清空正在绘制的站点线路 */
  _cancelRoute() {
    this._routeStops = [];
    this._routePreview = null;
    this.world.clearRoadPreview();
    this.ui.hideRoadReadout();
    if (this.world.setNodeMarks) this.world.setNodeMarks([]);
    this.ui.toast('站点线路', '已取消当前线路', 'info', 1200);
    this.ui.refreshAll();
  }

  /** 站点线路：点击地图加站（地铁/铁路吸附到车站旁轨道，公交吸附到道路；公交线必须闭环） */
  _onRouteClick(cell) {
    const c = this.city;
    const x = cell % GRID, y = (cell / GRID) | 0;
    const type = this.routeType;
    const track = type === 'metro' || type === 'rail';
    let stop = null;
    if (track) {
      // 优先取点到的站点设施；否则在点击格附近找最近轨道
      const fi = c.facIdx[cell];
      const fd = fi >= 0 ? FAC_DEF[c.facType[cell]] : null;
      if (fd && ((type === 'metro' && fd.cov === 'metro') || (type === 'rail' && fd.cov === 'rail'))) {
        stop = [Math.floor(c.facilities[fi].x + (fd.size - 1) / 2), Math.floor(c.facilities[fi].y + (fd.size - 1) / 2)];
        // 若该站还没有轨道可吸附 → 仍以站点中心为站点，planRoute 会检查附近是否已有轨道
      } else {
        const near = c.nearestTrackCell(cell, type, 3);
        if (near < 0) { this.ui.toast('站点线路', type === 'metro' ? '请点击地铁站（或在轨道附近点击）' : '请点击火车站（或在轨道附近点击）', 'warn', 2000); return; }
        stop = [near % GRID, (near / GRID) | 0];
      }
    } else {
      if (!c.road[cell] || isTrackRoad(c.road[cell])) { this.ui.toast('公交线', '公交站只能设在普通道路上', 'warn', 1800); return; }
      stop = [x, y];
    }
    // 校验：地铁/铁路站点附近必须有轨道
    if (track) {
      const near = c.nearestTrackCell(stop[1] * GRID + stop[0], type, 6);
      if (near < 0) { this.ui.toast('站点线路', `该站附近没有${type === 'metro' ? '地铁' : '铁路'}轨道，请先用轨道工具把轨道铺到站边`, 'warn', 2400); return; }
    }
    // 双击完成：与上一个站点相同（再次点击最后一站）→ 完成线路（公交必须是闭环，_finishRoute 会校验）
    const last = this._routeStops[this._routeStops.length - 1];
    const now = performance.now ? performance.now() : Date.now();
    if (last && last[0] === stop[0] && last[1] === stop[1] && this._routeLastT && now - this._routeLastT < 420) {
      if (this._routeStops.length >= 2) this._finishRoute();
      return;
    }
    this._routeLastT = now;
    // 再次点击起点 → 闭合完成（站点数 >= 2）
    const same = (a, b) => a[0] === b[0] && a[1] === b[1];
    if (this._routeStops.length >= 2 && same(this._routeStops[0], stop)) {
      this._finishRoute();
      return;
    }
    if (this._routeStops.some((st) => same(st, stop))) { this.ui.toast('站点线路', '这个站点已经在线路里了', 'info', 1400); return; }
    // 公交环线：闭环就是全部意义 → 第 3 站起若已经能闭环（起点之后有回程路），自动把起点补到末尾提示已可闭合
    this._routeStops.push(stop);
    this._updateRoutePreview();
  }

  /** 刷新正在绘制的站点线路预览（路径 + 站点标记 + 读数） */
  _updateRoutePreview() {
    const c = this.city;
    const stops = this._routeStops;
    const type = this.routeType;
    if (stops.length < 2) {
      this._routePreview = null;
      this.world.clearRoadPreview();
      this.ui.hideRoadReadout();
      if (this.world.setNodeMarks) {
        this.world.setNodeMarks(stops.map(([sx, sy]) => ({ x: sx, y: sy, color: 0x3ddc84, r: 1.25, dy: 0.4 })));
      }
      return;
    }
    const pl = c.planRoute(type, stops);
    this._routePreview = pl;
    if (this.world.setNodeMarks) {
      this.world.setNodeMarks(stops.map(([sx, sy], k) => ({ x: sx, y: sy, color: k === 0 ? 0xffd166 : 0x3ddc84, r: 1.25, dy: 0.4 })));
    }
    const world = (gx, gy) => [(gx - GRID / 2 + 0.5) * CELL, (gy - GRID / 2 + 0.5) * CELL];
    const COL = { metro: '#8b5cf6', rail: '#64748b', bus: '#f08c00' };
    const nm = { metro: '地铁线', rail: '铁路线', bus: '公交环线' }[type];
    if (pl.ok && pl.cells.length >= 2) {
      const previewW = pl.cells.map(([x, y]) => world(x, y));
      // 公交闭环时预览路径把终点连回起点（显示成完整环线）
      if (type === 'bus' && pl.loop) previewW.push(world(pl.cells[0][0], pl.cells[0][1]));
      const segValid = new Array(N).fill(true);
      this.world.setRoadPreview({ previewW, segValid, deltaDeg: 0 }, type === 'metro' ? 9 : type === 'rail' ? 10 : 1, c);
      this.ui.showRoadReadout(0, pl.len, { cost: 0, add: pl.len, upgrade: 0, blocked: 0, affordable: true }, 0, 0, true, 0, { routeMode: true, routeName: nm, routeColor: COL[type], stops: stops.length, cells: pl.cells.length, loop: pl.loop, mustLoop: type === 'bus', error: pl.error || '' });
    } else {
      this.world.clearRoadPreview();
      this.ui.showRoadReadout(0, 0, { cost: 0, add: 0, upgrade: 0, blocked: 1, affordable: true, error: pl.error || '线路无法连通' }, 0, 0, true, 0, { routeMode: true, routeName: nm, routeColor: COL[type], stops: stops.length, cells: 0, mustLoop: type === 'bus', error: pl.error || '线路无法连通' });
    }
  }

  /** 完成并提交站点线路（需要 >= 2 站且路径连通；公交线必须闭环） */
  _finishRoute() {
    const c = this.city;
    const stops = this._routeStops;
    if (stops.length < 2) { this.ui.toast('站点线路', '至少需要 2 个站点（再点站点设为终点）', 'warn', 1800); return; }
    const preSnap = this._snapshot();
    const r = c.addRoute(this.routeType, stops);
    if (!r.ok) {
      this.ui.toast('无法设线', r.reason || '线路无法连通', 'warn', 2800);
      return;
    }
    this._routeStops = [];
    this._routePreview = null;
    this.world.clearRoadPreview();
    this.ui.hideRoadReadout();
    if (this.world.setNodeMarks) this.world.setNodeMarks([]);
    this._pushUndo({ label: `站点线路 · ${({ metro: '地铁线', rail: '铁路线', bus: '公交线' }[this.routeType] || '线路')}`, snap: preSnap });
    c.dirty.transit = true;
    c._applyTransit && c._applyTransit();
    this.world.rebuildAll();
    this.ui.refreshAll();
    const rtName = { metro: '地铁线', rail: '铁路线', bus: '公交环线' }[this.routeType] || '线路';
    this.ui.toast('站点线路已建成', `${rtName}：${stops.length} 站 · ${r.cells} 格${this.routeType === 'bus' ? ' · 已闭环' : ''}`, 'ok', 2600);
  }

  _toolLabel(tool) {
    if (tool === 'road') return `${isTrackRoad(this.roadType) ? '轨道' : '道路'} · ${ROAD_DEF[this.roadType].name}`;
    if (tool === 'interchange') { const t = interchangeList().find((x) => x.key === (this.interchangeKey || 'roundabout')); return `立交 · ${t ? t.name : '模板'}`; }
    if (tool === 'zone') return `分区 · ${ZONE_DEF[this.zoneType].name}`;
    if (tool === 'facility') return `设施 · ${FAC_DEF[this.facType].name}`;
    if (tool === 'transit') return `交通 · ${this._transitName(this.transitKind)}`;
    if (tool === 'route') return `站点线路 · ${({ metro: '地铁线', rail: '铁路线', bus: '公交环线' }[this.routeType] || '线路')}`;
    if (tool === 'signal') return '红绿灯';
    if (tool === 'oneway') return '单行道';
    if (tool === 'laneedit') return '车道设置';
    if (tool === 'nodeedit') return '节点编辑';
    if (tool === 'dezone') return '取消分区';
    if (tool === 'land') return '购买地块';
    if (tool === 'terrain') return '地形编辑';
    if (tool === 'demolish') return '拆除';
    return '编辑';
  }

  /** 设置道路高度级别（PageUp/PageDown、细类按钮、H 共用）：夹在 0..ELEV.levels，并同步 UI 与提示 */
  setRoadElev(lv, silent = false) {
    const n = Math.max(0, Math.min(ELEV.levels, lv | 0));
    if (n === this.roadElev) return this.roadElev;
    this.roadElev = n;
    this.ui.syncTool();
    if (!silent) {
      this.ui.toast('道路高度', n === 0 ? '地面道路' : `高架 ${n} 级（+${n * ELEV.height} 单位）· 造价更高、可跨水`, 'info', 1400);
    }
    return n;
  }

  // =====================================================================
  // 工具
  // =====================================================================
  setTool(tool, opts = {}) {
    if (tool !== 'route' && this.tool === 'route') {
      // 离开站点线路工具：清掉未完成的站点
      this._routeStops = [];
      this._routePreview = null;
      this.world.clearRoadPreview();
      this.ui.hideRoadReadout();
      if (this.world.setNodeMarks) this.world.setNodeMarks([]);
    }
    this.tool = tool;
    if (opts.roadType) this.roadType = opts.roadType;
    if (opts.zoneType) this.zoneType = opts.zoneType;
    if (opts.facType) this.facType = opts.facType;
    if (opts.roadElev !== undefined) this.roadElev = Math.max(0, Math.min(ELEV.levels, opts.roadElev === true ? 1 : (opts.roadElev | 0)));
    this._drag = null;
    this._nodeDrag = null;
    this.world.clearRoadPreview();
    this.world.setNodeMovePreview(null);
    if (this.world.setNodeMarks) this.world.setNodeMarks([]);
    if (this.world.setSegHighlight) this.world.setSegHighlight(null);
    this._selSeg = null;
    this._roadRoute = null;
    if (this.world.clearInterchangePreview) this.world.clearInterchangePreview();
    this.ui.hideRoadReadout();
    if (this.ui.hideNodeMoveReadout) this.ui.hideNodeMoveReadout();
    this.world.setHover(this._hoverCell, this.tool, this._brushInfo());
    if (this.world.setFacilitySelected) this.world.setFacilitySelected(-1);
    // 切到非查看工具时，关闭查看面板与车辆选中（新工具不该挂着旧对象信息）
    if (this.tool !== 'inspect') this.closeInspect();
    this.ui.syncTool();
    if (this.tool === 'interchange') {
      const t = interchangeList().find((x) => x.key === (this.interchangeKey || 'roundabout'));
      if (t) this.ui.toast('立交模板 · ' + t.name, `${t.desc}；左键点击路面中心一键铺设，R 旋转 90°，右键 / Esc 取消`, 'info', 2800);
    }
    if (this.tool === 'road') this.ui.toast('修路', '按住左键拖拽画线；路线按当前角度吸附栅格化，松开即施工' + (this.roadElev ? `（高架 ${this.roadElev} 级：PageUp/PageDown 调高度）` : '（PageUp/PageDown 调道路高度）'), 'info', 2600);
    if (this.tool === 'demolish') this.ui.toast('拆除', '按住左键拖拽 / 点击推掉建筑、道路与设施（推土机已就位）；红绿灯在「红绿灯」工具里开关', 'info', 2400);
    if (this.tool === 'land') {
      const c = this.city;
      this.ui.toast('购买地块', `点击「未购买」的大格子购买（需与已拥有地块相邻）：世界 ${PARCEL_GRID}×${PARCEL_GRID} = ${PARCEL_COUNT} 块 ${PARCEL}×${PARCEL} 地块，当前已拥有 ${c.parcelsOwned} 块`, 'info', 3200);
    }
    if (this.tool === 'terrain') {
      this._lastTerrainCell = -1;
      this.ui.toast('地形编辑', '按住左键涂抹：抬高 / 降低 / 整平；笔刷半径与强度在底部细类里调（被明显改动的道路/设施/建筑会拆除）', 'info', 3000);
    }
    if (this.tool === 'policy') {
      this.ui.toast('城市政策', '全城级开关：点底部细类里的政策卡片开启 / 关闭（开启扣开启费、每天计维护；关闭免费且效果完全回退）', 'info', 3200);
    }
    if (this.tool === 'transit') {
      const kind = this.transitKind;
      const track = kind === 'metro' || kind === 'rail';
      const name = this._transitName(kind);
      this.ui.toast(name, track ? '轨道与修路同一套工具：按住左键拖拽铺设（可曲线/吸附/高架，地铁不占临街面、铁路走空地）' : '沿道路按住左键拖拽画线路；建好后巴士/出租车会在线路上循环运行', 'info', 3000);
    }
    if (this.tool === 'route') {
      const nm = { metro: '地铁线', rail: '铁路线', bus: '公交环线' }[this.routeType] || '线路';
      const isBus = this.routeType === 'bus';
      this.ui.toast('站点线路 · ' + nm, isBus
        ? '公交环线：依次点击道路设站，线路沿道路绕回起点闭合（必须闭环，直线往返不算）；再点起点、Enter 或双击最后一站完成，Backspace 删上一站，右键取消'
        : '依次点击站点设线：地铁/铁路点站点设施（站边要有轨道且轨道连通）；再点起点闭合、Enter 或双击完成，Backspace 删上一站，右键取消', 'info', 3600);
    }
    if (this.tool === 'nodeedit') {
      this.ui.toast('节点编辑', '在底部细类里点「节点编辑」工具后：拖动白色圆环标出的端点 / 路口 / 拐角，相连道路会自动重连（撤销 Ctrl+Z）', 'info', 3200);
    }
    if (this.tool === 'oneway') {
      this.ui.toast('单行道', '先选一个方向（北/东/南/西 或双向），再点一段路：整段一键设单行（像《城市：天际线 2》整条路一个方向；端点/转弯口自动保留双向）· 也可以用「绘制模式 · 单行道」直接拖拽画单行道', 'info', 3600);
    }
    if (this.tool === 'laneedit') {
      this.ui.toast('车道设置', '先选车道数（默认/2/4/6），再点一段路：整段一键覆盖车道数（影响通行容量与车道线）', 'info', 3000);
    }
    if (this.tool === 'signal') {
      this.ui.toast('红绿灯', '路口默认开启红绿灯（四向独立相位）；点击路口可关闭 / 重新开启信号灯', 'info', 3000);
    }
  }

  /** 单行/车道工具改动后刷新渲染与 UI */
  _renderOneWay() {
    this.city.dirty.graph = true;
    this.world.rebuildAll();
    this.ui.refreshAll();
  }

  /** U 键：进入「单行道」绘制（道路工具 + 单行道模式；再按一次回到普通道路绘制） */
  startOneWayDraw() {
    if (this.tool === 'road' && this.drawMode === 'oneway') {
      this.setDrawMode('curve');
      return;
    }
    this.setTool('road');
    this.setDrawMode('oneway');
  }

  /**
   * 单行道工具点一段路 → 整段一键设置（K2 风格）：
   *   · dirSel = 0 双向：整段恢复双向
   *   · dirSel 为 N/S/E/W：给该段所有格设该方向（1 车道沿路走向自动翻转；方向与整段轴线不符 → 只设兼容的格并提示）
   *   · 选中段高亮（_selSeg）显示在渲染层
   */
  // eslint-disable-next-line no-unused-vars
  _applyOneWaySegment(cx, cy) {
    const seg = this.city.roadSegmentAt(cx, cy);
    if (!seg) { this.ui.toast('单行道', '这里没有可设单行的道路（轨道不支持）', 'warn', 1600); return; }
    const dir = this.dirSel | 0;
    let ok = 0, failed = 0, flipped = 0, skipped = 0; const reasons = [];
    for (const [sx, sy] of seg.cells) {
      const r = this.city.setRoadDirAuto(sx, sy, dir);
      if (r.ok) { ok++; if (r.auto === 'flipped') flipped++; }
      else if (r.reason) {
        // 端点 / 转弯格没有该方向的道路连接：跳过不设（保留双向，让车辆能拐出）→ 不算失败
        if (/方向没有道路连接/.test(r.reason) && dir !== 0) { skipped++; }
        else { failed++; if (!reasons.includes(r.reason)) reasons.push(r.reason); }
      }
    }
    this._selSeg = { cells: seg.cells, type: seg.type, axis: seg.axis };
    if (this.world.setSegHighlight) this.world.setSegHighlight(seg.cells);
    if (ok > 0) {
      this._changed = true;
      this._renderOneWay();
      const dn = { 0: '双向', 1: '向北 ↑', 2: '向东 →', 4: '向南 ↓', 8: '向西 ←' }[dir] || '';
      this.ui.toast('单行道', `已设整段 ${seg.cells.length - skipped} 格：${dn}${flipped ? ` · ${flipped} 格沿路改向` : ''}${skipped ? ` · ${skipped} 格端点/转弯口保持双向` : ''}${failed ? ` · ${failed} 格未设（${reasons[0] || ''}）` : ''}`, failed ? 'info' : 'ok', 2400);
    } else if (failed > 0) {
      this.ui.toast('单行道', `整段 ${failed} 格未设单行：${reasons[0] || '方向与道路走向不符'}`, 'warn', 2400);
    } else if (dir === 0) {
      this.ui.toast('单行道', '该段已是双向通行', 'info', 1400);
    } else {
      this.ui.toast('单行道', '该段已是这个单行方向', 'info', 1400);
    }
  }

  /** 车道工具点一段路 → 整段一键设车道数（方向不变） */
  _applyLanesSegment(cx, cy) {
    const seg = this.city.roadSegmentAt(cx, cy);
    if (!seg) { this.ui.toast('车道设置', '这里没有可设车道的道路', 'warn', 1600); return; }
    const n = this.laneSel | 0;
    let ok = 0, failed = 0; const reasons = [];
    for (const [sx, sy] of seg.cells) {
      const r = this.city.setRoadLanes(sx, sy, n);
      if (r.ok) ok++;
      else if (r.reason) { failed++; if (!reasons.includes(r.reason)) reasons.push(r.reason); }
    }
    this._selSeg = { cells: seg.cells, type: seg.type, axis: seg.axis };
    if (this.world.setSegHighlight) this.world.setSegHighlight(seg.cells);
    if (ok > 0) {
      this._changed = true;
      this._renderOneWay();
      this.ui.toast('车道设置', `已设整段 ${seg.cells.length} 格：${n === 0 ? '恢复默认车道数' : `${n} 车道`}${failed ? ` · ${failed} 格未设（${reasons[0] || ''}）` : ''}`, failed ? 'info' : 'ok', 2000);
    } else if (failed > 0) {
      this.ui.toast('车道设置', `整段 ${failed} 格未设：${reasons[0] || '车道数超出范围'}`, 'warn', 2200);
    }
  }

  /** 切换「曲线 / 直线」绘制（C 键）：曲线模式下弯弧跟随指针；直线模式不弯 */
  toggleStraightRoad() {
    this.roadStraightMode = !this.roadStraightMode;
    this.drawMode = this.roadStraightMode ? 'straight' : 'curve';
    this.ui.syncTool();
    this.ui.toast('修路', this.roadStraightMode ? '直线模式：拖拽不会弯曲' : '曲线模式：拖拽时指针偏离弦线即弯成弧（跟手动）', 'info', 2200);
  }

  /** 切换道路角度吸附：0（自由）→ 15° → 45° → 90° → 0 */
  cycleRoadSnap() {
    const order = [0, 15, 45, 90];
    const idx = order.indexOf(this.roadSnap);
    this.roadSnap = order[(idx + 1) % order.length];
    this.ui.syncTool();
    this.ui.toast('道路角度吸附', this.roadSnap === 0 ? '自由角度（任意角度画路）' : `每 ${this.roadSnap}°` + (this.roadSnap === 90 ? '（正交，仅横/竖）' : ''), 'info', 1800);
  }

  /** 切换道路绘制模式（K2 风格）：曲线 → 直线 → 单行道 → 曲线（按 C 键或细类按钮） */
  setDrawMode(mode) {
    const m = (mode === 'oneway' || mode === 'straight' || mode === 'curve') ? mode : 'curve';
    this.drawMode = m;
    if (m === 'straight') this.roadStraightMode = true;
    else if (m === 'curve') this.roadStraightMode = false;
    if (m !== 'oneway') this.roadOneWay = 0;
    this.ui.syncTool();
    const txt = { curve: '曲线：拖拽时指针偏离弦线即弯成弧', straight: '直线：拖拽不会弯曲', oneway: '单行道：拖拽画路并沿起笔 → 落笔方向设单行（反向自动翻转为该路走向）' }[m];
    this.ui.toast('绘制模式', txt, 'info', 2200);
  }

  /** 当前生效的角度吸附步长（按住 Shift 临时关闭） */
  _snapStep() {
    return (this.shiftDown || this.altDown) ? 0 : this.roadSnap;
  }

  _brushInfo() {
    return { roadType: this.roadType, zoneType: this.zoneType, facType: this.facType, brush: this.brush, shift: this.shiftDown, snap: this.roadSnap, snapRadius: this.roadSnapRadius, align: this.roadAlign, lenSnap: this.roadLenSnap, transitKind: this.transitKind, isTransit: this.tool === 'transit', routeType: this.routeType, roadElev: this.roadElev, terrainMode: this.terrainMode, terrainRadius: this.terrainRadius, terrainStrength: this.terrainStrength, dirSel: this.dirSel, laneSel: this.laneSel };
  }

  _paint(cell, zoneHit = null) {
    if (this.tool === 'land') return;
    if (this.tool === 'policy') return;
    if (this.tool === 'interchange') return;
    if (this.tool === 'terrain') {
      if (cell === this._lastTerrainCell) return;
      this._lastTerrainCell = cell;
      const cx = cell % GRID, cy = (cell / GRID) | 0;
      const c = this.city;
      const mode = this.terrainMode;
      const rad = this.terrainRadius;
      const delta = (mode === 'lower' ? -1 : 1) * 0.35 * this.terrainStrength;
      // 整平：以笔刷中心当前地面高度为目标
      const target = mode === 'flat' ? Math.max(-0.2, c.groundHeight(cell)) : 0.4;
      const r = c.terrainEdit(cx, cy, rad, delta, mode, target);
      if (r.ok && r.changed > 0) {
        this._changed = true;
        const cl = r.cleared || {};
        const parts = [];
        if (cl.bld) parts.push(`拆除 ${cl.bld} 栋建筑`);
        if (cl.fac) parts.push(`拆除 ${cl.fac} 座设施`);
        if (cl.road) parts.push(`拆除 ${cl.road} 格道路`);
        if (parts.length) this.ui.toast('地形改动', parts.join('、') + '（地面被改动的位置）', 'warn', 2200);
        // 立即刷新渲染（地形高度/顶点色 + 贴地物件）
        this.world._rebuildTerrain();
        this.world._lastRoadSig = ''; this.world._lastBldSig = ''; this.world._lastFacSig = '';
      }
      return;
    }
    const size = this.tool === 'road' || this.tool === 'facility' ? 1 : this.brush;
    const half = Math.floor(size / 2);
    const cx = cell % GRID, cy = (cell / GRID) | 0;
    // 分区/取消分区：按分区细格（96×96）涂抹，笔刷尺寸也是分区格
    if (this.tool === 'zone' || this.tool === 'dezone') {
      let hit = zoneHit;
      if (!hit) { const m = mapToZoneCellCenter(cell); hit = m; }
      const zcx = hit.zx, zcy = hit.zy;
      const hz = Math.floor(size / 2);
      let any = false;
      let lastReason = '';
      for (let dy = -hz; dy <= hz; dy++) {
        for (let dx = -hz; dx <= hz; dx++) {
          const zx = zcx + dx, zy = zcy + dy;
          if (zx < 0 || zy < 0 || zx >= ZGRID || zy >= ZGRID) continue;
          const r = this.tool === 'zone' ? this.city.setZoneCell(zx, zy, this.zoneType) : this.city.setZoneCell(zx, zy, 0);
          if (r && r.ok) any = true;
          else if (r && r.reason) lastReason = r.reason;
        }
      }
      if (any) { this._changed = true; this.world.syncBlocks(); }
      else if (lastReason && this._lastZoneWarn !== lastReason) {
        this._lastZoneWarn = lastReason;
        this.ui.toast('无法规划', lastReason, 'warn', 1800);
      }
      return;
    }
    if (this.tool === 'road') {
      const r = this.city.setRoad(cx, cy, this.roadType, { elev: this.roadElev });
      if (r.ok) this._changed = true;
      else if (r.reason && this._lastPaintCell !== cell) { this._lastPaintCell = cell; this.ui.toast('无法施工', `${r.reason}（${cx}, ${cy}）`, 'warn', 1600); }
      return;
    }
    if (this.tool === 'oneway') {
      if (cell === this._lastPaintCell) return;
      this._lastPaintCell = cell;
      // K2 风格：点一段路 → 整段一键设单行（方向由「该段轴线」决定：水平段 → 东/西，竖直段 → 南/北；双向 0 = 恢复双向）
      this._applyOneWaySegment(cx, cy);
      return;
    }
    if (this.tool === 'laneedit') {
      if (cell === this._lastPaintCell) return;
      this._lastPaintCell = cell;
      // K2 风格：点一段路 → 整段一键设车道数
      this._applyLanesSegment(cx, cy);
      return;
    }
    if (this.tool === 'signal') {
      if (cell === this._lastPaintCell) return;
      this._lastPaintCell = cell;
      this._toggleSignal(cx, cy);
      return;
    }
    if (this.tool === 'facility') {
      if (cell === this._lastPaintCell) return;
      this._lastPaintCell = cell;
      const def = FAC_DEF[this.facType];
      const r = this.city.buildFacility(this.facType, cx, cy);
      if (r.ok) {
        this._changed = true;
        if (this.world.refreshFacilities) this.world.refreshFacilities(); else this.world.onFacilityBuilt();
        this.city.markCoverageDirty();
        this.ui.refreshAll();
        if (r.connected === false) {
          this.ui.toast(def.name + ' 已建成 · 未接路', '设施占地外圈没有可通行地面道路 → 不工作（不提供覆盖 / 容量 / 服务车）。在设施旁铺一条路即可恢复', 'warn', 3600);
        } else if (r.demolished > 0) {
          this.ui.toast(def.name + ' 已建成', `覆盖并推倒了 ${r.demolished} 栋建筑、清理 ${r.cleared} 格分区`, 'info', 2200);
        }
      } else if (r.reason) this.ui.toast(`${def.name} 无法建造`, r.reason, 'warn');
      return;
    }
    let any = false;
    for (let dy = -half; dy <= half; dy++) {
      for (let dx = -half; dx <= half; dx++) {
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= GRID || y >= GRID) continue;
        let r = null;
        if (this.tool === 'demolish') r = this._demolish(x, y);
        if (r && r.ok) any = true;
      }
    }
    if (any) { this._changed = true; this.world.syncBlocks(); }
  }

  /**
   * 切换某路口红绿灯开 / 关（信号工具点击用）：
   *   - 非路口 → 提示只能装在路口
   *   - 开启 → 关闭（保留路口，信号灯熄灯、车辆自由通行、不再封顶拥堵/不加等待）
   *   - 关闭 → 开启
   * 红绿灯是路口的默认配置（无需安装费），这里只做开关切换。
   */
  // =====================================================================
  // 立交模板（环岛 / 跨线桥 / 菱形立交 / 苜蓿叶立交）：悬停预览、点击一键铺设、R 旋转
  // =====================================================================
  /** 选立交模板（面板点击） */
  setInterchange(key) {
    if (!interchangeList().some((t) => t.key === key)) return;
    this.interchangeKey = key;
    this.tool = 'interchange';
    this._drag = null;
    this.world.clearRoadPreview();
    this.world.clearInterchangePreview();
    this.ui.syncTool();
    const t = interchangeList().find((x) => x.key === key);
    this.ui.toast('立交模板 · ' + t.name, `${t.desc}；左键点击路面中心一键铺设，R 旋转 90°，右键 / Esc 取消`, 'info', 3000);
  }

  /** 旋转立交模板 90°（界面按钮 / R 键） */
  rotateInterchange(delta = 1) {
    this.interchangeRot = (((this.interchangeRot | 0) + delta) % 4 + 4) % 4;
    this.ui.syncTool();
    this.ui._renderSubbar && this.ui._renderSubbar();
    if (this._hoverCell >= 0) this._updateInterchangePreview(this._hoverCell % GRID, (this._hoverCell / GRID) | 0);
  }

  /** 更新立交预览：按当前模板与旋转在 (cx, cy) 规划并画预览（蓝 = 可建 / 红 = 不可建） */
  _updateInterchangePreview(cx, cy) {
    const plan = planInterchange(this.city, this.interchangeKey || 'roundabout', cx, cy, this.interchangeRot | 0);
    this.world.setInterchangePreview(plan);
    this._icPlan = plan;
    return plan;
  }

  /** 一键铺设立交模板（点击地图）：全格可建才施工；记录撤销 + 提示费用 */
  _placeInterchange(cx, cy) {
    const c = this.city;
    const key = this.interchangeKey || 'roundabout';
    const rot = this.interchangeRot | 0;
    const pre = this._snapshot();
    const res = applyInterchange(c, key, cx, cy, rot);
    if (!res.ok) {
      const why = res.reasons && res.reasons.length ? res.reasons.join(' · ') : '条件不允许';
      this.ui.toast('无法铺设', `立交在该位置无法施工：${why}（中心 ${cx}, ${cy}）`, 'warn', 2600);
      return res;
    }
    this._pushUndo({ label: `立交 · ${res.plan.name}`, snap: pre });
    c.markCoverageDirty();
    c.dirty.graph = true;
    c._rebuildGraph();
    this.world._lastRoadSig = '';
    this.world.rebuildAll();
    this.ui.refreshAll();
    if (this._hoverCell >= 0) this._updateInterchangePreview(this._hoverCell % GRID, (this._hoverCell / GRID) | 0);
    this.ui.toast('立交已铺设', `${res.plan.name}（${res.plan.rot * 90}°）· 改动 ${res.changed} 格 · 花费 $${Math.round(res.cost).toLocaleString('en-US')}${res.freeFlow ? ` · 关闭 ${res.freeFlow} 处红绿灯` : ''}`, 'ok', 3000);
    return res;
  }

  _toggleSignal(x, y) {
    const c = this.city;
    const r = c.toggleSignal(x, y);
    if (r.ok) {
      this._changed = true;
      // 路网边权/边容量依赖开关状态 → 重算路网图；渲染只刷新红绿灯（不触发车辆重建，避免切换瞬间车流瞬移）
      c.dirty.graph = true;
      c._rebuildGraph();
      if (this.world.refreshSignals) this.world.refreshSignals();
      else this.world.rebuildAll();
      this.ui.refreshAll();
      if (r.action === 'off') this.ui.toast('红绿灯 · 已关闭', `路口 (${x}, ${y})：信号灯熄灭，车辆自由通行（不再封顶拥堵、不增加等待）；再次点击可重新开启`, 'info', 2400);
      else this.ui.toast('红绿灯 · 已开启', `路口 (${x}, ${y})：四向独立红/黄/绿相位，车辆按灯色在停车线前停/行`, 'ok', 2200);
      if (this.ui._inspectVehicleId < 0 && this.ui._inspectCell >= 0) this.ui.showInspect(this.ui._inspectCell, false);
    } else if (r.reason) {
      this.ui.toast('红绿灯', r.reason, 'warn', 1600);
    }
    return r;
  }

  /** 单格修路时自动延长 1 格（若新路格是断头且前方为空地且可建）——提高手绘体验 */
  _bfsFixDangling(x, y, type) {
    return type;
  }

  _placeRoad(x, y, type) {
    const r = this.city.setRoad(x, y, type);
    if (!r.ok && r.reason) this.ui.toast('无法施工', `${r.reason}（${x}, ${y}）`, 'warn');
    return type;
  }

  /** 购买地块（扩容地图）：按模拟格换算地块索引 → 校验相邻/资金 → 扣款并重建 */
  _buyParcelAt(cell) {
    const c = this.city;
    const x = cell % GRID, y = (cell / GRID) | 0;
    const pi = parcelOfMap(x, y);
    const why = c.parcelBlockReason(pi);
    if (why) {
      this.ui.toast('无法购买地块', why, 'warn', 1800);
      return;
    }
    const cost = c.parcelPrice(pi);
    if (!c.freeMode && c.money < cost) {
      this.ui.toast('资金不足', `购买这块地需要 $${cost.toLocaleString('en-US')}，当前 $${Math.floor(c.money).toLocaleString('en-US')}`, 'warn', 2200);
      return;
    }
    const r = c.buyParcel(pi);
    if (!r.ok) { this.ui.toast('无法购买地块', r.reason || '未知原因', 'warn'); return; }
    const b = c.ownedBounds();
    this.ui.toast('已购买地块', `花费 $${r.cost.toLocaleString('en-US')} · 已拥有 ${r.owned}/${PARCEL_COUNT} 块（${b.x1 - b.x0 + 1}×${b.y1 - b.y0 + 1} 模拟格）`, 'ok', 2600);
    this.world.rebuildAll();
    this.ui.refreshAll();
    this.ui.drawMinimap();
  }

  _demolish(x, y) {
    const i = y * GRID + x;
    if (this.city.removeLineAt(x, y)) { this.world.rebuildAll(); return { ok: true }; }
    if (this.city.facType[i] !== 0) { this.city.removeFacilityAt(i); if (this.world.refreshFacilities) this.world.refreshFacilities(); else this.world.onFacilityRemoved(); return { ok: true }; }
    if (this.city.road[i] !== 0) return this.city.setRoad(x, y, 0);
    if (this.city.zone[i] !== 0) return this.city.setZone(x, y, 0);
    return { ok: false };
  }

  // =====================================================================
  // 撤销 / 重做
  //   只回滚「地图编辑」（道路 / 分区 / 设施），不回滚时间与人口。
  //   被撤销操作拆掉或改错的建筑会在校验时移除（之后会按规划重新生长），
  //   资金按该次操作的建造成本差额退还/扣除。
  // =====================================================================
  _snapshot() {
    const c = this.city;
    return {
      zone: c.zone.slice(), road: c.road.slice(), roadElev: c.roadElev.slice(), roadDir: c.roadDir.slice(), roadLanes: c.roadLanes.slice(), signal: c.signal.slice(),
      roadTunnel: c.roadTunnel ? c.roadTunnel.slice() : null,
      over: c.over ? c.over.slice() : null, overElev: c.overElev ? c.overElev.slice() : null,
      overAxis: c.overAxis ? c.overAxis.slice() : null, icMask: c.icMask ? c.icMask.slice() : null,
      fac: c.facilities.map((f) => [f.type, f.x, f.y, facLvOf(f)]),
      lines: c.lines.map((l) => ({ id: l.id, type: l.type, cells: l.cells.map((q) => [q[0], q[1]]) })),
      tracks: c.tracks.map((t) => ({ id: t.id, type: t.type, cells: t.cells.map((q) => [q[0], q[1]]) })),
      routes: c.routes.map((r) => ({ id: r.id, type: r.type, stops: r.stops.map((q) => [q[0], q[1]]), cells: r.cells.map((q) => [q[0], q[1]]), loop: !!r.loop })),
      strokes: c.roadStrokes.map((st) => ({ t: st.t, p: st.p.map((q) => [q[0], q[1]]), c: st.cells.map((q) => [q[0], q[1]]) })),
      hgt: c.hgt.slice(), terrain: c.terrain.slice(),
      money: c.money,
    };
  }

  _applyMapSnapshot(s, moneyDelta) {
    const c = this.city;
    if (s.hgt) c.hgt.set(s.hgt);
    if (s.terrain) c.terrain.set(s.terrain);
    // 纵断面工作区清空：快照的 hgt 就是当时的地形，之后由 _rebuildGraph 重新算纵断面/削填
    c._gradeNat = null; c._gradeDelta = null; c._gradeIdx = null;
    c.zone.set(s.zone);
    c.road.set(s.road);
    if (s.roadElev) c.roadElev.set(s.roadElev); else c.roadElev.fill(0);
    if (s.roadDir) c.roadDir.set(s.roadDir); else c.roadDir.fill(0);
    if (s.roadLanes) c.roadLanes.set(s.roadLanes); else c.roadLanes.fill(0);
    if (s.signal) c.signal.set(s.signal); else c.signal.fill(0);
    if (s.over) c.over.set(s.over); else c.over.fill(0);
    if (s.overElev) c.overElev.set(s.overElev); else c.overElev.fill(0);
    if (s.overAxis) c.overAxis.set(s.overAxis); else c.overAxis.fill(0);
    if (s.icMask) c.icMask.set(s.icMask); else c.icMask.fill(0);
    // 恢复曲线笔画（渲染用）并重建标记
    c.clearStrokes();
    if (s.strokes) for (const st of s.strokes) c.addStroke(st.t, st.p.map((q) => ({ x: q[0], y: q[1] })), st.c);
    // 重建道路图与设施（先重建图，后续地块校验要用到 road）
    c.facilities.length = 0;
    c.facType.fill(0); c.facIdx.fill(-1); c.facCount.fill(0);
    for (const [t, x, y, lv] of s.fac) {
      const def = FAC_DEF[t];
      const idx = c.facilities.length;
      for (let dy = 0; dy < def.size; dy++) for (let dx = 0; dx < def.size; dx++) {
        const i = (y + dy) * GRID + x + dx;
        c.facType[i] = t; c.facIdx[i] = idx;
      }
      c.facilities.push({ type: t, x, y, idx, s: def.size, lv: Math.max(1, Math.min(FAC_MAX_LV, (lv | 0) || 1)) });
      c.facCount[t]++;
    }
    // 恢复线路与轨道
    c.lines.length = 0; c.tracks.length = 0; c.lineKind.fill(0); c.trackType.fill(0);
    for (const l of s.lines || []) {
      c.lines.push({ id: l.id, type: l.type, cells: l.cells, len: l.cells.length, ridersToday: 0 });
      const kd = l.type === 'bus' ? 1 : l.type === 'taxi' ? 2 : 3;
      for (const [x, y] of l.cells) c.lineKind[y * GRID + x] = kd;
    }
    for (const t of s.tracks || []) {
      c.tracks.push({ id: t.id, type: t.type, cells: t.cells, len: t.cells.length });
      const tt = t.type === 'metro' ? 1 : 2;
      for (const [x, y] of t.cells) c.trackType[y * GRID + x] = tt;
    }
    c.routes.length = 0;
    for (const r of s.routes || []) {
      c.routes.push({ id: r.id, type: r.type, stops: r.stops, cells: r.cells, len: r.cells.length, loop: !!r.loop, ridersToday: 0, built: true });
    }
    c.dirty.transit = true;
    if (typeof moneyDelta === 'number') c.money += moneyDelta;
    c.dirty.graph = true; c.dirty.coverage = true; c._hasFlow = false;
    c._rebuildGraph();
    c._rebuildCoverage();
    // 地块校验：逐锚点重建；不合法的建筑拆除；其余重新登记 lot 归属
    // 先记下每栋建筑原来的地块矩形，恢复时优先沿用（避免撤销后地块形状跳变）
    for (let i = 0; i < ZN; i++) {
      if (c.bldLvl[i] > 0 && c.lotSpan[i]) continue;
    }
    const oldShape = new Map();
    for (let i = 0; i < ZN; i++) {
      if (c.bldLvl[i] > 0 && c.lotSpan[i] && c.lotDepth[i]) oldShape.set(i, { w: c.lotSpan[i], h: c.lotDepth[i], x0: c.lotX0[i], y0: c.lotY0[i] });
    }
    c.lotRoot.fill(-1); c.lotUnit.fill(0); c.lotSpan.fill(0); c.lotDepth.fill(0); c.lotSide.fill(0); c.lotX0.fill(0); c.lotY0.fill(0);
    const anchors = [];
    for (let i = 0; i < ZN; i++) if (c.bldLvl[i] > 0) anchors.push(i);
    for (const a of anchors) {
      const lv = c.bldLvl[a];
      const sh = oldShape.get(a);
      // 优先按旧矩形尺寸找到允许的形状下标（稳定形状），找不到再由 _lotPlan 自行搜索
      let prefer = -1;
      const zk = c.zone[a] === Z_R ? 'R' : c.zone[a] === Z_C ? 'C' : 'I';
      const shapes = LOT_SHAPES[zk] ? LOT_SHAPES[zk][Math.min(lv, MAX_LV) - 1] : null;
      if (sh && shapes) {
        const side = String.fromCharCode(c.lotSide[a] || 78);
        const alongX = side === 'N' || side === 'S';
        const aW = alongX ? sh.w : sh.h, aD = alongX ? sh.h : sh.w;
        prefer = shapes.findIndex((q) => q.a === aW && q.d === aD);
      }
      const plan = c._lotPlan(a, lv, false, false, prefer);
      if (!plan) { c._destroyBuilding(a); continue; }
      c._applyLot(a, plan);
    }
    c._bldN = anchors.length;
    c._scanned.fill(0); c.reachCap.fill(0); c.extQuota.fill(0);
    this.world.rebuildAll();
  }

  _pushUndo(op) {
    const entry = typeof op === 'string'
      ? { label: op, snap: this._snapshot(), moneyBefore: this.city.money, moneyAfter: this.city.money }
      : { label: op.label, snap: op.snap, moneyBefore: op.snap.money, moneyAfter: this.city.money };
    this._undo.push(entry);
    if (this._undo.length > 60) this._undo.shift();
    this._redo.length = 0;
    this.ui.syncHistory && this.ui.syncHistory();
  }

  undo() {
    if (this._undo.length === 0) { this.ui.toast('撤销', '没有可撤销的操作', 'info'); return; }
    const prev = this._undo.pop();
    const cur = this._snapshot();
    this._redo.push({ label: prev.label, snap: cur, moneyBefore: this.city.money, moneyAfter: this.city.money - (prev.moneyBefore - prev.moneyAfter) });
    this._applyMapSnapshot(prev.snap, prev.moneyBefore - prev.moneyAfter);
    this.ui.refreshAll();
    this.world.clearRoadPreview();
    this.ui.toast('已撤销', prev.label, 'info');
  }

  redo() {
    if (this._redo.length === 0) return;
    const nxt = this._redo.pop();
    const cur = this._snapshot();
    this._undo.push({ label: nxt.label, snap: cur, moneyBefore: this.city.money, moneyAfter: this.city.money + (nxt.moneyAfter - nxt.moneyBefore) });
    this._applyMapSnapshot(nxt.snap, nxt.moneyAfter - nxt.moneyBefore);
    this.ui.refreshAll();
    this.world.clearRoadPreview();
    this.ui.toast('已重做', nxt.label, 'info');
  }

  // =====================================================================
  // 视图 / 模拟控制
  // =====================================================================
  setViewMode(mode) {
    if (!VIEW_KEYS.includes(mode)) return;
    this.viewMode = mode;
    this.world.setViewMode(mode);
    this.ui.syncView();
    // 专题视图会隐藏车辆：若正查看某辆车，切到专题视图后关闭车辆面板（避免看一个看不见的对象）
    if (mode !== 'none' && mode !== 'traffic' && this._selVehicleId >= 0) this.closeInspect();
  }

  /** 顺序切换信息视图（N 下一个 / Shift+N 上一个） */
  cycleView(dir = 1) {
    const i = VIEW_KEYS.indexOf(this.viewMode);
    const n = VIEW_KEYS.length;
    const nxt = VIEW_KEYS[((i < 0 ? 0 : i) + dir + n) % n];
    this.setViewMode(nxt);
    const v = VIEW_BY_KEY[nxt];
    if (v) this.ui.toast('视图 · ' + v.name, 'N 切换下一个 · Shift+N 上一个 · 0 回到白模', 'info', 1400);
  }

  togglePause() {
    this.ui.cyclePause();
  }

  /** 单次旋转（UI 按钮/脚本调用）：以同样的补间路径转动 1 步，保持手感一致 */
  rotateCamera(dir) {
    this._qYawTarget = (this._qYawTarget || 0) + dir * 0.32;
    if (this._qYaw === undefined) this._qYaw = 0;
  }

  /** 调试/测试辅助：把格子中心投影到屏幕坐标 */
  cellToScreen(cell) {
    const x = cell % GRID, y = (cell / GRID) | 0;
    const v = new THREE.Vector3((x - GRID / 2 + 0.5) * CELL, 0.1, (y - GRID / 2 + 0.5) * CELL).project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return { x: (v.x * 0.5 + 0.5) * rect.width + rect.left, y: (-v.y * 0.5 + 0.5) * rect.height + rect.top };
  }

  focusOn(cell) {
    const x = cell % GRID, y = (cell / GRID) | 0;
    const target = new THREE.Vector3((x - GRID / 2 + 0.5) * CELL, 0, (y - GRID / 2 + 0.5) * CELL);
    this.controls.target.copy(target);
    this.controls.update();
  }

  /** 镜头对准「已拥有地块」的中心（读档后调用，避免镜头还停在旧 48 世界中心） */
  focusOnOwned() {
    const b = this.city.ownedBounds();
    this._centerCamera((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, 138, 0.82);
  }

  // =====================================================================
  // 查看信息（点击显示）：点击车辆 → 车辆信息；点击格子 → 格信息
  //   - 只在点击（左键/中键）时显示面板，悬停不弹出（避免误触）
  //   - 面板弹出后若点击到别处/切工具/右键/Esc 可关闭或切换
  // =====================================================================
  _inspectAt(clientX, clientY, cell) {
    // 先看是否点中了某辆车（屏幕空间最近命中；大车命中半径更大）
    if (this.world && this.world.pickVehicle) {
      const v = this.world.pickVehicle(clientX, clientY, 17);
      if (v) { this._selectVehicle(v); return; }
    }
    this._inspect(cell);
  }

  /** 选中一辆车并显示车辆信息（查看面板） */
  _selectVehicle(v) {
    // 再次点击同一辆车 → 取消选中（开关式，便于关闭面板）
    if (v && v.id === this._selVehicleId) {
      this.clearVehicleSelection();
      this.ui.hideInspect();
      return null;
    }
    this._selVehicleId = v.id;
    this.ui.showVehicleInspect(v);
    this.world.setSelectedVehicle(v);
    this.world.setSelected(-1);
    if (this.world.setFacilitySelected) this.world.setFacilitySelected(-1);
    return v;
  }

  /** 取消车辆选中（切回格查看/关闭面板时） */
  clearVehicleSelection() {
    if (this._selVehicleId === -1) return;
    this._selVehicleId = -1;
    if (this.world && this.world.setSelectedVehicle) this.world.setSelectedVehicle(null);
  }

  /** 关闭查看面板（取消选中车辆 + 取消格选中） */
  closeInspect() {
    this.clearVehicleSelection();
    if (this.ui && typeof this.ui.hideInspect === 'function') this.ui.hideInspect();
    if (this.world && this.world.setSelected) this.world.setSelected(-1);
    if (this.world && this.world.setFacilitySelected) this.world.setFacilitySelected(-1);
  }

  /** 打开某个格子的查看信息（同时取消车辆选中，保证同一时刻只显示一个对象） */
  _inspect(cell, hover = false) {
    const c = this.city;
    if (cell < 0) { this.closeInspect(); return; }
    this.clearVehicleSelection();
    const x = cell % GRID, y = (cell / GRID) | 0;
    this.ui.showInspect(cell, hover);
    this.world.setSelected(cell);
    // 选中的是设施 → 渲染层高亮底座框（便于确认升级对象）
    if (this.world.setFacilitySelected) this.world.setFacilitySelected(c.facType[cell] ? cell : -1);
  }

  /** 升级指定格所属的设施（查看模式下点选设施后按 P / 读数条「升级」按钮；可撤销） */
  upgradeFacilityAt(cell) {
    const c = this.city;
    if (cell === undefined || cell < 0 || !c.facType[cell]) {
      this.ui.toast('设施升级', '先切到「查看」并点选一座设施，再按 P 升级 / 扩建', 'info', 2200);
      return null;
    }
    const preSnap = this._snapshot();
    const before = c.money;
    const r = c.upgradeFacility(cell);
    if (!r.ok) {
      // 满级：提示但不再刷新的 toast（读数条按钮会禁用）
      this.ui.toast('无法升级', r.reason || '条件不满足', 'warn', 2000);
      return r;
    }
    c.dirty.coverage = true;
    c.markCoverageDirty();
    this._pushUndo({ label: `设施升级 · ${r.title}`, snap: preSnap });
    // 只刷新设施层：保留生长动画（run 中 _skipGrow 关闭 → 从旧高度往上长）
    if (this.world.refreshFacilities) this.world.refreshFacilities();
    else this.world.rebuildAll();
    this.ui.refreshAll();
    // 提示由 City 推送的事件统一弹出（含花费与升级前后对比），这里不重复 toast
    return r;
  }

  upgradeSelectedFacility() { return this.upgradeFacilityAt(this.ui ? this.ui._inspectCell : -1); }

  // =====================================================================
  // 存档 / 新游戏 / 预设
  // =====================================================================
  saveToStorage(silent) {
    try {
      const data = { city: this.city.toJSON(), viewMode: this.viewMode, savedAt: Date.now() };
      if (this.ui && this.ui.cityName) data.cityName = this.ui.cityName;
      localStorage.setItem(SAVE_KEY, JSON.stringify(data));
      if (!silent) this.ui.toast('已保存', `第 ${Math.floor(this.city.day)} 天 · 人口 ${Math.round(this.city.tot.pop)}`, 'ok');
      return true;
    } catch (err) {
      this.ui.toast('保存失败', String(err && err.message || err), 'warn');
      return false;
    }
  }

  tryLoadSave(silent) {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return false;
      const data = JSON.parse(raw);
      if (!data || !data.city) return false;
      this.city.loadJSON(data.city);
      if (data.viewMode) this.setViewMode(data.viewMode);
      if (data.cityName && this.ui && this.ui.setCityName) this.ui.setCityName(data.cityName, true);
      if (!this._initedCamera) { this.focusOnOwned(); this._initedCamera = true; }
      if (!silent) {
        this._undo && (this._undo.length = 0);
        this._redo && (this._redo.length = 0);
        this.world.rebuildAll();
        this.ui.refreshAll();
        this.ui.toast('已读取存档', `第 ${Math.floor(this.city.day)} 天 · 人口 ${Math.round(this.city.tot.pop)}`, 'ok');
      }
      return true;
    } catch (err) {
      return false;
    }
  }

  // ---------------------------------------------------------------------
  // 存档导入 / 导出（文件）
  //   导出：把 {city, viewMode, savedAt, meta} 序列化为可读 JSON 文件下载（.json）
  //   导入：读取用户选择的 .json 文件 → 校验 → 恢复城市 + 镜头 + UI，并写入本地存档
  // ---------------------------------------------------------------------
  /** 生成存档对象（与 localStorage 存档同一结构），并带上文件格式标识与摘要元信息 */
  exportSaveObject() {
    const c = this.city;
    const b = c.ownedBounds ? c.ownedBounds() : { x0: 0, y0: 0, x1: 0, y1: 0 };
    return {
      format: 'modelforge-city-save',
      version: 3,
      savedAt: new Date().toISOString(),
      meta: {
        cityName: this.ui && this.ui.cityName ? this.ui.cityName : '白模城市',
        day: Math.floor(c.day || 0),
        pop: Math.round(c.tot ? c.tot.pop : 0),
        money: Math.round(c.money || 0),
        owned: c.parcelsOwned || 0,
        bounds: [b.x0, b.y0, b.x1, b.y1],
        seed: c.seed,
      },
      city: c.toJSON(),
      viewMode: this.viewMode,
      camera: this._cameraState(),
      cityName: this.ui && this.ui.cityName ? this.ui.cityName : null,
    };
  }

  /** 把当前存档导出为 JSON 文件下载（返回文件名与字节数） */
  exportSaveFile() {
    try {
      const obj = this.exportSaveObject();
      const json = JSON.stringify(obj);
      const blob = new Blob([json], { type: 'application/json' });
      const name = this._saveFileName(obj);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 200);
      this.ui && this.ui.toast('导出存档', `已下载 ${name}（${(json.length / 1024).toFixed(0)} KB，第 ${obj.meta.day} 天 · 人口 ${obj.meta.pop}）`, 'ok', 3200);
      return { ok: true, name, bytes: json.length };
    } catch (err) {
      this.ui && this.ui.toast('导出失败', String(err && err.message || err), 'warn');
      return { ok: false, error: String(err && err.message || err) };
    }
  }

  /** 存档文件名：城市名-日期-天数.json（去掉非法字符） */
  _saveFileName(obj) {
    const nm = (obj.meta && obj.meta.cityName ? obj.meta.cityName : '白模城市').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 20) || 'city';
    const d = new Date();
    const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    return `${nm}-${ymd}-d${obj.meta ? obj.meta.day : 0}.json`;
  }

  /** 校验读入的存档对象（容忍：带 city 字段的包装、裸 city 对象、旧版 v1/v2） */
  validateSaveObject(data) {
    if (!data || typeof data !== 'object') return { ok: false, reason: '文件内容不是有效的存档 JSON' };
    const city = data.city && typeof data.city === 'object' ? data.city : data;
    if (!city || typeof city !== 'object') return { ok: false, reason: '缺少城市数据' };
    if (!city.zone && !city.road && !city.terrain) return { ok: false, reason: '不是城市存档（缺少 zone/road/terrain 数据）' };
    if (city.zone && !Array.isArray(city.zone) && !ArrayBuffer.isView(city.zone)) return { ok: false, reason: '存档 zone 字段格式错误' };
    return { ok: true, city, wrapper: data };
  }

  /** 从 JSON 文本导入存档（用于文件选择与拖放） */
  importSaveText(text, opts = {}) {
    let data;
    try { data = JSON.parse(text); } catch { this.ui && this.ui.toast('导入失败', '文件不是合法 JSON，无法解析', 'warn', 2600); return { ok: false, reason: 'JSON 解析失败' }; }
    const v = this.validateSaveObject(data);
    if (!v.ok) { this.ui && this.ui.toast('导入失败', v.reason, 'warn', 2600); return { ok: false, reason: v.reason }; }
    return this.applySaveObject(v.wrapper, opts);
  }

  /** 应用读入的存档对象（导入文件与本地读档共用）：恢复城市、视图、镜头、城市名，并写回本地存档 */
  applySaveObject(data, opts = {}) {
    try {
      const city = data.city && typeof data.city === 'object' ? data.city : data;
      this.city.loadJSON(city);
      if (data.viewMode) this.setViewMode(data.viewMode);
      // 城市名：导入文件里带了就恢复（写入 UI + localStorage）
      const nm = data.cityName || (data.meta && data.meta.cityName);
      if (nm && this.ui && this.ui.setCityName) this.ui.setCityName(nm, true);
      // 镜头：优先恢复导出时的镜头状态，否则回到已购范围中心
      if (data.camera && this._applyCameraState(data.camera)) { /* restored */ }
      else if (this.focusOnOwned) this.focusOnOwned();
      this._undo.length = 0; this._redo.length = 0;
      this.closeInspect(); // 读档/导入后清掉旧的选中（车辆/格）
      this.world.rebuildAll();
      this.ui.refreshAll();
      this.ui.hideWelcome && this.ui.hideWelcome();
      if (this.ui && this.ui.drawMinimap) this.ui.drawMinimap();
      // 导入后写回本地存档，刷新页面也能继续
      if (opts.persist !== false) {
        try {
          const blob = { city: this.city.toJSON(), viewMode: this.viewMode, savedAt: Date.now() };
          if (this.ui && this.ui.cityName) blob.cityName = this.ui.cityName;
          localStorage.setItem(SAVE_KEY, JSON.stringify(blob));
        } catch { /* ignore */ }
      }
      const c = this.city;
      if (this.ui) this.ui.toast('已导入存档', `${this.ui.cityName || '白模城市'} · 第 ${Math.floor(c.day)} 天 · 人口 ${Math.round(c.tot.pop)}`, 'ok', 2800);
      return { ok: true };
    } catch (err) {
      this.ui && this.ui.toast('导入失败', '存档内容损坏：' + String(err && err.message || err), 'warn', 3000);
      return { ok: false, reason: String(err && err.message || err) };
    }
  }

  /** 记录当前镜头状态（目标点 / 方位角 / 极角 / 距离），用于导出后还原 */
  _cameraState() {
    try {
      const t = this.controls.target, p = this.camera.position;
      const dx = p.x - t.x, dy = p.y - t.y, dz = p.z - t.z;
      const dist = Math.hypot(dx, dy, dz) || 1;
      return { tx: t.x, ty: t.y, tz: t.z, dist, phi: Math.acos(Math.max(-1, Math.min(1, dy / dist))), az: Math.atan2(dx, dz) };
    } catch { return null; }
  }

  /** 应用镜头状态（非法则返回 false，由调用方回退到已购范围中心） */
  _applyCameraState(cam) {
    if (!cam || !isFinite(cam.tx) || !isFinite(cam.dist)) return false;
    const t = this.controls.target, p = this.camera.position;
    t.set(cam.tx, cam.ty || 0, cam.tz);
    const phi = Math.max(PITCH.min, Math.min(PITCH.max, cam.phi || 0.82));
    const az = isFinite(cam.az) ? cam.az : 0.78;
    const r = Math.max(this.controls.minDistance, Math.min(this.controls.maxDistance, cam.dist));
    p.set(
      t.x + Math.sin(az) * r * Math.sin(phi),
      t.y + r * Math.cos(phi),
      t.z + Math.cos(az) * r * Math.sin(phi)
    );
    this.controls.update();
    this._qPitch = phi; this._qPitchTgt = phi;
    return true;
  }

  newGame() {
    const seed = (Date.now() ^ 0x5bd1e995) >>> 0;
    const c = this.city;
    c.reset(seed);
    c.generateTerrain(seed);
    c.money = 160000;
    // 给一个小镇的“骨架道路”让玩家开局不空：一条从地图边界接入的进城干道（城市出入口）+ 起步路网
    //   （像天际线开局自带的高速连接：没有这条连接，人口与外来车流都进不来）
    const prev = c.freeMode; c.freeMode = true;
    for (let x = 0; x <= 20; x++) c.setRoad(x, 8, 2);   // 进城干道：x=0 边界处形成城市连接口
    for (let y = 8; y <= 34; y++) c.setRoad(10, y, 2);
    for (let x = 10; x <= 26; x++) c.setRoad(x, 20, 1);
    for (let x = 10; x <= 26; x++) c.setRoad(x, 28, 1);
    for (let y = 20; y <= 28; y++) c.setRoad(18, y, 1);
    c.freeMode = prev;
    c.money = 160000; c.day = 0; c.history.length = 0; c.milestone = 0; c.month = c._newMonth();
    c.dirty.graph = true; c.dirty.coverage = true; c._hasFlow = false;
    c._rebuildGraph(); c._rebuildCoverage();
    this._undo.length = 0; this._redo.length = 0;
    this.closeInspect();
    this.world.rebuildAll();
    this.ui.refreshAll();
    this.ui.toast('新游戏', '已生成新地形与起步路网（西侧边界已接入城市连接口）；把路继续修到地图边缘可建立新的外部连接', 'ok', 3200);
  }

  loadPresetTown() {
    this.city.reset(this.city.seed);
    this.city.generateTerrain(this.city.seed);
    applyPreset(this.city);
    this._undo.length = 0; this._redo.length = 0;
    this.closeInspect();
    this.world.rebuildAll();
    this.ui.refreshAll();
    this.ui.toast('示例小镇', '已载入预设计划，加速观察它如何成长', 'ok');
  }
}


/** 模拟格 → 其中心所在的分区细格坐标（模拟格中心在 2×2 分区格的交界处，取左上分区格 zx=2x, zy=2y） */
export function mapToZoneCellCenter(cell) {
  const x = cell % GRID, y = (cell / GRID) | 0;
  return { zx: x * ZSUB, zy: y * ZSUB };
}


/** 把极角夹在 PITCH 允许范围内（非法值回落到默认斜俯视 0.82） */
function clampPolar(phi) {
  if (!isFinite(phi)) return 0.82;
  return Math.max(PITCH.min, Math.min(PITCH.max, phi));
}
// 说明：OrbitControls 在 update() 里也会用 min/maxPolarAngle 夹一次，二者保持一致（都用 PITCH.min/max）

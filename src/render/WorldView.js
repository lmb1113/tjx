// 3D 白模渲染层：画面只服务于「看清规划 / 路网 / 人口 / 模拟状态」
// 调度原则：
//   - 静态层（地形、地块底图、道路、建筑）按需重建：只在数据脏标记为 true 时重建
//   - 覆盖层（服务/污染/地价/幸福度…）每 6 帧或视图切换时更新
//   - 网格每帧改 instanceColor（或整块重建），不创建新几何体
import * as THREE from 'three';
import {
  GRID, N, CELL, ZONE_DEF, ROAD_DEF, FAC_DEF, BLD_SHAPE, Z_R, Z_C, Z_I, R_NONE, ZGRID, ZN, ZCELL, ZSUB,
  PARCEL, PARCEL_GRID, PARCEL_COUNT, HOME, roadRank, facStat, facLvOf, FAC_MAX_LV,
  isTrackRoad, trackKindOf,
} from '../sim/constants.js';
import { mulberry32, parcelRect, parcelOfMap, parcelPriceForRing } from '../sim/City.js';
import { VIEW_BY_KEY } from '../sim/views.js';
import { VEHICLE_DEF, TRANSIT, LINE_TYPES, MAX_LV, ELEV, SIGNAL } from '../sim/constants.js';
import { getVehicleGeometry, VEH_MODEL_KEYS } from './vehModels.js';
import { BLD_MODEL_KEYS, BLD_VARIANTS, getBldGeometry, getBldLodGeometry, variantsOf, bldModelTop } from './bldModels.js';
import { growFloors, growDuration, growCap } from './growAnim.js';
import { getFacilityGeometry, facilityModelTop } from './facModels.js';
import { buildCraneParts } from './crane.js';
import { TrafficSystem, sampleLanePath } from '../sim/traffic.js';
import { isLargeVehicle } from '../sim/vehicleInfo.js';
import { signalCycleAt, signalPlan, signalOffsetFrac, SIG_DIRS, SIG_BIT, phaseName, SIGNAL_LAMPS_PER_GROUP } from '../sim/signals.js';
import { trafficTimeScale } from '../core/timeScale.js';
import { MeshBuilder } from './roadmesh.js';
import { analyzeRoadNet, buildRoadMarks, buildStrokeMarks, analyzeOverNet, buildOverMarks, KIND, cellSurfY, overCellSurfY } from './roadmarks.js';
import { strokeRuns, heightAtGrid, analyzeStrokeNet } from './strokegrid.js';
import { isDual, overAxisOf, layerLinkOk } from '../sim/overpass.js';
import { buildRoadSurface, buildStrokeJunctions, buildOverSurface, ROAD_LIFT as RG_LIFT } from './roadgeom.js';
import { facilityConnected, facilityAccessCell } from '../sim/facaccess.js';

/**
 * 施工裁剪材质：按每实例的施工高度 aGrow 裁掉高于它的片元（世界高度 = 模型本地 y，因为 y 方向不做缩放）。
 * 效果：楼体从地基开始一层层往上长，正在施工的那层顶部平面平齐。
 */
function makeGrowMaterial() {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aGrow;\nvarying float vCap;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vCap = aGrow;\n  vCapY = transformed.y;');
    shader.vertexShader = shader.vertexShader
      .replace('varying float vCap;', 'varying float vCap;\nvarying float vCapY;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vCap;\nvarying float vCapY;')
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n  if (vCapY > vCap) discard;');
  };
  mat.customProgramCacheKey = () => 'bldgrow1';
  return mat;
}

/** 施工裁剪的阴影深度材质（与主材质保持同一裁剪） */
function makeGrowDepth() {
  const mat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aGrow;\nvarying float vCap;\nvarying float vCapY;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vCap = aGrow;\n  vCapY = transformed.y;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vCap;\nvarying float vCapY;')
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n  if (vCapY > vCap) discard;');
  };
  mat.customProgramCacheKey = () => 'bldgrow1d';
  return mat;
}

// 施工台阶缓动（0..1）
function easeStep(x) {
  const c = Math.max(0, Math.min(1, x));
  return c * c * (3 - 2 * c);
}

const HALF = GRID / 2;
// 路面顶面相对设计高程（roadDeck / 削填后地面）的抬升：极小，避免与地形 z-fighting。
// 路板本身厚度（ROAD_DEF[].h）全部埋在地面以下，地面之上只露一层很薄的路面。
const ROAD_LIFT = 0.05;
const wx = (x) => (x - HALF + 0.5) * CELL;
const wz = (y) => (y - HALF + 0.5) * CELL;
// 专题视图下道路压暗为中性灰（突出热力图）
const DIM_ROAD = { 1: [0.62, 0.63, 0.65], 2: [0.52, 0.54, 0.57], 3: [0.4, 0.42, 0.46], 4: [0.68, 0.66, 0.62], 5: [0.56, 0.6, 0.56], 6: [0.58, 0.59, 0.6], 7: [0.68, 0.62, 0.54], 8: [0.45, 0.47, 0.5] };
const ELEV_H = ELEV.height; // 高架桥面离地高度
const PIER_COL = 0x9aa3ad;   // 桥墩颜色


export class WorldView {
  constructor(scene, city) {
    this.scene = scene;
    this.city = city;
    this.viewMode = 'none';
    this._viewDef = VIEW_BY_KEY.none;
    this._ovFrame = 0;
    this._time = 0;
    this._frame = 0;
    this._hover = -1;
    this._selected = -1;
    this._dirty = { blocks: true, roads: true, buildings: true, facilities: true, overlay: true, vehicles: true };
    this._lastZoneSig = null;
    this._dirtyBlocks = true;
    this._rng = mulberry32(99);
    this._vehicles = [];
    this._vehicleList = [];
    this._lastLvlSig = '';
    this._lastRoadSig = '';
    this._lastBldSig = '';
    this._lastFacSig = '';
    this._lastTerrSig = null;
    this._lastConnSig = null;
    this._grow = new Map();        // 锚点 → { t0, dur, floors, from, H }
    this._bldInst = [];            // 重建时记录的实例信息（施工动画用）
    this._growShown = 0;

    this._initLights();
    this._initGround();
    this._initBlocks();
    this._initOverlay();
    this._initRoads();
    this._initBuildings();
    this._initCranes();
    this._initFacilities();
    this._initDecor();
    this._initConnections();
    this._initHover();
    this._vehSys = new TrafficSystem(city);
    this._initVehicles();
    this._initSignalLamps();
    // 选中的车辆（点击车辆查看信息时用于高亮）
    this._vehSelId = null;
    this._vehSel = null;
  }

  // =====================================================================
  // 光照 & 地面（Whitebox 风格：浅色底 + 柔和方向光 + 阴影）
  // =====================================================================
  _initLights() {
    const hemi = new THREE.HemisphereLight(0xffffff, 0xcfd6de, 1.1);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xffffff, 1.9);
    sun.position.set(-120, 190, 90);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -230;
    sun.shadow.camera.right = 230;
    sun.shadow.camera.top = 230;
    sun.shadow.camera.bottom = -230;
    sun.shadow.camera.near = 20;
    sun.shadow.camera.far = 520;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.4;
    this.scene.add(sun);
    this.scene.add(sun.target);
    this.sun = sun;
    const fill = new THREE.DirectionalLight(0xdfe8ff, 0.45);
    fill.position.set(140, 90, -120);
    this.scene.add(fill);
  }

  _initGround() {
    // 大地基座（比地图大一圈，避免看到边缘）
    const base = new THREE.Mesh(
      new THREE.PlaneGeometry(GRID * CELL * 2.4, GRID * CELL * 2.4),
      new THREE.MeshLambertMaterial({ color: 0xdfe3e8 })
    );
    base.rotation.x = -Math.PI / 2;
    base.position.y = -1.9;
    base.receiveShadow = true;
    this.scene.add(base);

    // 地表：按高度场生成的连续曲面（世界 256×256，1 顶点/格；顶点色：平原浅灰 / 丘陵暖灰 / 水域蓝）
    const SEG = GRID;
    const geo = new THREE.PlaneGeometry(GRID * CELL, GRID * CELL, SEG, SEG);
    geo.rotateX(-Math.PI / 2);
    this.terrainMesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true }));
    this.terrainMesh.receiveShadow = true;
    this.terrainMesh.frustumCulled = false;
    this.scene.add(this.terrainMesh);
    this._rebuildTerrain();

    // 水面：一整块半透明蓝色平面（高度 0）
    const water = new THREE.Mesh(
      new THREE.PlaneGeometry(GRID * CELL, GRID * CELL),
      new THREE.MeshLambertMaterial({ color: 0x9dc4e4, transparent: true, opacity: 0.82, depthWrite: false })
    );
    water.rotation.x = -Math.PI / 2;
    water.position.y = 0.02;
    water.renderOrder = 2;
    this.waterPlane = water;
    this.scene.add(water);
  }

  /** 按 city.hgt 重建地表顶点高度与顶点色（地形是静态的，只在初始化/载入新地图时调用） */
  _rebuildTerrain() {
    const c = this.city;
    const hgt = c.hgt;
    if (!hgt || !hgt.length || !this.terrainMesh) return;
    const geo = this.terrainMesh.geometry;
    const pos = geo.attributes.position;
    let col = geo.attributes.color;
    if (!col) {
      col = new THREE.BufferAttribute(new Float32Array(pos.count * 3), 3);
      geo.setAttribute('color', col);
    }
    const N2 = GRID;
    for (let k = 0; k < pos.count; k++) {
      // PlaneGeometry 顶点顺序：行优先（y 从 +z 到 -z），每行 N2+1 个
      // 网格顶点 ix=0..N2 落在世界边界上；逻辑格心 x 对应顶点坐标 (x + 0.5)
      //   → 顶点 ix 处的逻辑格坐标为 (ix - 0.5)（即相邻两格高度的中点 → 连续曲面，且格心处正好等于 hgt）
      const ix = k % (N2 + 1), iz = Math.floor(k / (N2 + 1));
      const gx = ix - 0.5, gy = iz - 0.5;
      let h = heightAtGrid(hgt, gx, gy);
      // 路面「不掩埋」保险：顶点被相邻道路格共用时（含斜向台阶/网格路口/隧道口），
      // 若邻格路面比顶点高，地形网格会从路面上方斜插出来把车道盖住。
      // 这里把顶点高度上限夹到「相邻道路格里最低的设计高程 + 2cm」（略低于路面顶面 ROAD_LIFT=5cm）。
      if (c.road && c.roadDeck) {
        const cx0 = ix - 1, cy0 = iz - 1;
        let minDeck = Infinity;
        for (let dy = 0; dy <= 1; dy++) {
          const cy = cy0 + dy; if (cy < 0 || cy >= GRID) continue;
          for (let dx = 0; dx <= 1; dx++) {
            const cx = cx0 + dx; if (cx < 0 || cx >= GRID) continue;
            const j = cy * GRID + cx;
            if (!c.road[j]) continue;
            if (c.roadTunnel && c.roadTunnel[j]) continue; // 隧道格山体保留，不参与「路面不掩埋」夹取
            if (c.roadElev && c.roadElev[j]) continue;
            const dk = c.roadDeck[j];
            if (dk > -900 && dk < minDeck) minDeck = dk;
          }
        }
        // 顶点只被「地面道路格」共用的情形下夹到路面以下；纯隧道格（山体）不受影响
        if (minDeck < Infinity && h > minDeck + 0.02) h = minDeck + 0.02;
      }
      // 顶面高度 = 地形高度（0 = 基准面）；水域显示为水下（略低于水面）
      pos.setY(k, h);
      // 顶点色：按高度/坡度/水域着色（白模风：浅灰平原、暖灰丘陵、蓝灰水域、山脊更亮）
      const p = c.terrain[Math.max(0, Math.min(GRID - 1, Math.round(gy))) * GRID + Math.max(0, Math.min(GRID - 1, Math.round(gx)))];
      let rr, gg, bb;
      if (h < -0.02) { rr = 0.62; gg = 0.73; bb = 0.84; }                 // 水下（水面色会盖上去）
      else if (h > 1.2) { rr = 0.78 + Math.min(0.14, (h - 1.2) * 0.04); gg = 0.76; bb = 0.72; } // 丘陵：暖灰
      else { rr = 0.92; gg = 0.925; bb = 0.935; }                        // 平原：浅灰
      // 未购买地块：地表压暗偏冷，和已购区（浅亮）明显区分（像天际线未解锁区域）
      if (c._mapOwned) {
        const mi = Math.max(0, Math.min(GRID - 1, Math.round(gx))) + Math.max(0, Math.min(GRID - 1, Math.round(gy))) * GRID;
        if (!c._mapOwned(mi)) { rr *= 0.68; gg *= 0.71; bb *= 0.77; }
      }
      // 坡度阴影：陡坡略暗（用相邻高度差近似）
      const slope = 0; void slope; void p;
      col.setXYZ(k, rr, gg, bb);
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  }

  /** 静态装饰：世界边框 + 「未购买地块」暗色遮罩 + 已购范围边框 + 地块网格线 */
  _initDecor() {
    const edge = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(GRID * CELL, 0.06, GRID * CELL)),
      new THREE.LineBasicMaterial({ color: 0xaab2bc })
    );
    edge.position.y = 0.02;
    this.scene.add(edge);
    this.gridLines = null;
    // 未购买地块遮罩：每个未拥有地块一块半透明深色平面（在分区底图之上、道路之下会让未购区域显得“灰暗不可用”）
    this.unownedGroup = new THREE.Group();
    this.scene.add(this.unownedGroup);
    this._unownedObjs = [];
    this._initUnowned();
    // 已拥有范围边框（高亮显示当前城市边界）
    this.ownedBorder = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 0.06, 1)),
      new THREE.LineBasicMaterial({ color: 0x3f8cff })
    );
    this.ownedBorder.visible = false;
    this.scene.add(this.ownedBorder);
    // 地块（16×16 模拟格）边界虚线：提示可购买的大格子；用细线框按地块单独绘制（只在已拥有边界附近显示）
    this.parcelLines = new THREE.Group();
    this.scene.add(this.parcelLines);
  }

  // =====================================================================
  // 城市连接口（外部连接）：已购边界上的道路出口 —— 箭头 + 标签
  //   没有连接口 = 城市与外界隔绝（无外来通勤/人口）；把路修到已购边界即新增连接口。
  // =====================================================================
  _initConnections() {
    this.connGroup = new THREE.Group();
    this.scene.add(this.connGroup);
    this._connObjs = [];
    this._connLabelTex = new Map();
  }

  /** 文字标签贴图（canvas 渲染，缓存）：白字深绿底圆角，带绿色描边 */
  _connLabelMat(text) {
    if (this._connLabelTex.has(text)) return this._connLabelTex.get(text);
    const cv = document.createElement('canvas');
    cv.width = 320; cv.height = 72;
    const ctx = cv.getContext('2d');
    const r = 20;
    const x0 = 6, y0 = 6, x1 = 314, y1 = 66;
    ctx.fillStyle = 'rgba(14, 36, 24, 0.92)';
    ctx.beginPath();
    ctx.moveTo(x0 + r, y0); ctx.lineTo(x1 - r, y0); ctx.quadraticCurveTo(x1, y0, x1, y0 + r);
    ctx.lineTo(x1, y1 - r); ctx.quadraticCurveTo(x1, y1, x1 - r, y1);
    ctx.lineTo(x0 + r, y1); ctx.quadraticCurveTo(x0, y1, x0, y1 - r);
    ctx.lineTo(x0, y0 + r); ctx.quadraticCurveTo(x0, y0, x0 + r, y0); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#47e08a'; ctx.lineWidth = 4; ctx.stroke();
    ctx.fillStyle = '#f2fff7';
    ctx.font = 'bold 32px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, 160, 38);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false });
    this._connLabelTex.set(text, mat);
    return mat;
  }

  /** 平铺在 XZ 平面的箭头 ShapeGeometry（本地 +z 为箭头指向；y=0） */
  _arrowGeo(len = 6.0, shaftW = 1.0, headW = 3.0, headLen = 2.1) {
    const s = new THREE.Shape();
    const w = shaftW / 2, hw = headW / 2, sl = len - headLen;
    s.moveTo(-w, 0); s.lineTo(w, 0); s.lineTo(w, sl); s.lineTo(hw, sl);
    s.lineTo(0, len); s.lineTo(-hw, sl); s.lineTo(-w, sl); s.closePath();
    const g = new THREE.ShapeGeometry(s);
    // shape 的 +y → 世界 -z；翻转 Z 让箭头指向 +z
    g.rotateX(-Math.PI / 2);
    g.scale(1, 1, -1);
    // 统一法线朝上（单面 MeshBasic 用 DoubleSide 也稳妥）
    const nrm = g.attributes.normal;
    for (let i = 0; i < nrm.count; i++) nrm.setXYZ(i, 0, 1, 0);
    nrm.needsUpdate = true;
    g.computeBoundingSphere();
    return g;
  }

  /**
   * 重建全部连接口标识（城市出入口，位于已购边界上的道路格）：
   *   每个连接口（已购边界的道路格）画：
   *     - 地面上的绿色圆环（贴合地面/桥面，轻微呼吸）
   *     - 平铺的大箭头（指向城市外；白描边 + 绿色填充，远处也醒目）
   *     - 2 枚小箭头沿外指方向循环流动（表示车流由此进出）
   *     - 文字 Sprite：`外部连接 · 西`（按 side 显示方位）
   *   相邻的连接口（同一段边界路）只保留“首/尾 + 每 4 格”，避免一大排箭头堆叠。
   * 定位：格心向边界外偏移半个格，箭头在边界外侧平铺（不遮路）；没有连接口就没有任何标记。
   */
  _rebuildConnections() {
    const c = this.city;
    for (const o of this._connObjs) {
      this.connGroup.remove(o.g);
      o.g.traverse((ch) => {
        if (ch.geometry && ch.userData._ownGeo) ch.geometry.dispose();
        if (ch.material && ch.userData._ownMat) ch.material.dispose();
      });
    }
    this._connObjs = [];
    const allConns = c.connections || [];
    const SIDE_TXT = { N: '北', S: '南', E: '东', W: '西' };
    // 稀疏化：只对“每个方向上的代表性连接口”放标记（同一侧间隔 ≥ 4 格或端点），避免整条边都是箭头
    const conns = [];
    {
      const bySide = new Map();
      for (const cn of allConns) {
        const k = cn.side;
        if (!bySide.has(k)) bySide.set(k, []);
        bySide.get(k).push(cn);
      }
      for (const [side, arr] of bySide) {
        const horiz = side === 'N' || side === 'S';
        arr.sort((a, b) => (horiz ? a.x - b.x : a.y - b.y));
        let lastMark = -1e9, lastCell = -1;
        for (let q = 0; q < arr.length; q++) {
          const cn = arr[q];
          if (cn.cell === lastCell) continue;
          const pos = horiz ? cn.x : cn.y;
          // 首/尾必标；同一段中间每 ≥ 5 格再标一个（避免整条边界排满箭头）
          const far = q === 0 || q === arr.length - 1 || Math.abs(pos - lastMark) >= 5;
          if (far) { conns.push(cn); lastMark = pos; }
          lastCell = cn.cell;
        }
      }
    }
    const bigGeo = this._arrowGeo(6.4, 1.05, 3.1, 2.2);
    const chevGeo = this._arrowGeo(1.9, 5.0, 12.0, 9.0); // 小箭头用较小的参数单独建
    const chevGeo2 = this._arrowGeo(1.9, 0.5, 1.3, 1.0);
    void chevGeo;
    for (const cn of conns) {
      const g = new THREE.Group();
      const gx = wx(cn.x), gz = wz(cn.y);
      const gy = this.groundY(cn.cell);
      const elev = c.roadElev ? (c.roadElev[cn.cell] | 0) : 0;
      const y0 = gy + elev * ELEV_H;
      const dx = cn.dirx || 0, dz = cn.dirz || 0;
      const yaw = Math.atan2(dx, dz);
      const ex = gx + dx * CELL * 0.5, ez = gz + dz * CELL * 0.5;
      // 底座圆圈（在边界上、格心位置）
      const padGeo = new THREE.RingGeometry(1.5, 2.3, 28);
      padGeo.rotateX(-Math.PI / 2);
      const pad = new THREE.Mesh(padGeo, new THREE.MeshBasicMaterial({ color: 0x2fd07a, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }));
      pad.position.set(gx, y0 + 0.28, gz);
      pad.renderOrder = 6;
      pad.userData._ownGeo = true; pad.userData._ownMat = true;
      g.add(pad);
      // 箭头组：白描边层（放大一点垫底）+ 绿色填充层
      const arrow = new THREE.Group();
      {
        const edgeMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, depthWrite: false });
        const fillMat = new THREE.MeshBasicMaterial({ color: 0x2fd07a, side: THREE.DoubleSide, depthWrite: false });
        const e1 = new THREE.Mesh(bigGeo, edgeMat);
        e1.scale.set(1.085, 1, 1.09); e1.position.y = -0.02; e1.renderOrder = 6;
        const f1 = new THREE.Mesh(bigGeo, fillMat);
        f1.renderOrder = 7;
        e1.userData._ownGeo = false; f1.userData._ownGeo = false;
        e1.userData._ownMat = true; f1.userData._ownMat = true;
        arrow.add(e1); arrow.add(f1);
      }
      arrow.position.set(ex, y0 + 0.42, ez);
      arrow.rotation.y = yaw;
      g.add(arrow);
      // 流动小箭头（2 枚）
      const chevrons = [];
      for (let k = 0; k < 2; k++) {
        const ch = new THREE.Group();
        const em = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, depthWrite: false, transparent: true, opacity: 0.6 });
        const fm = new THREE.MeshBasicMaterial({ color: 0xd8ffe8, side: THREE.DoubleSide, depthWrite: false, transparent: true, opacity: 0.9 });
        const e2 = new THREE.Mesh(chevGeo2, em); e2.scale.set(1.12, 1, 1.08); e2.position.y = -0.01; e2.renderOrder = 7;
        const f2 = new THREE.Mesh(chevGeo2, fm); f2.renderOrder = 8;
        e2.userData._ownMat = true; f2.userData._ownMat = true;
        ch.add(e2); ch.add(f2);
        ch.userData._phase = k * 0.5;
        ch.position.set(ex, y0 + 0.5, ez);
        ch.rotation.y = yaw;
        g.add(ch); chevrons.push(ch);
      }
      // 标签 Sprite
      const text = '外部连接 · ' + (SIDE_TXT[cn.side] || '');
      const spr = new THREE.Sprite(this._connLabelMat(text));
      spr.position.set(ex + dx * 3.8, y0 + 3.4, ez + dz * 3.8);
      spr.scale.set(4.6, 1.04, 1);
      spr.renderOrder = 12;
      g.add(spr);
      this.connGroup.add(g);
      this._connObjs.push({ g, cn, ex, ez, y0, dx, dz, pad, chevrons });
    }
  }

  /** 连接口动画：底座呼吸 + 小箭头沿外指方向流动（每帧调用） */
  _updateConnections(dt) {
    if (!this._connObjs || !this._connObjs.length) return;
    const t = this._time;
    for (let k = 0; k < this._connObjs.length; k++) {
      const o = this._connObjs[k];
      o.pad.material.opacity = 0.55 + 0.4 * Math.sin(t * 2.2 + k);
      for (let q = 0; q < o.chevrons.length; q++) {
        const ch = o.chevrons[q];
        const p = ((t * 0.38 + ch.userData._phase) % 1 + 1) % 1;
        const d = 0.6 + p * 7.0;
        ch.position.set(o.ex + o.dx * d, o.y0 + 0.5, o.ez + o.dz * d);
        const a = Math.sin(Math.PI * p);
        ch.children[0].material.opacity = 0.08 + 0.42 * a;
        ch.children[1].material.opacity = 0.15 + 0.8 * a;
      }
    }
  }

  /** 重建「未购买地块」遮罩：每个未拥有地块一块略低于底图的半透明暗面 */
  _initUnowned() {
    const c = this.city;
    for (const o of this._unownedObjs) { this.unownedGroup.remove(o); if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }
    this._unownedObjs = [];
    const geo = new THREE.PlaneGeometry(PARCEL * CELL * 0.996, PARCEL * CELL * 0.996);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color: 0x18202a, transparent: true, opacity: 0.34, depthWrite: false });
    for (let pi = 0; pi < PARCEL_COUNT; pi++) {
      if (c.owned && c.owned[pi]) continue;
      const r = parcelRect(pi);
      const m = new THREE.Mesh(geo, mat);
      const cx = (r.x0 + r.size / 2 - GRID / 2) * CELL;
      const cz = (r.y0 + r.size / 2 - GRID / 2) * CELL;
      m.position.set(cx, 0.09, cz);
      m.renderOrder = 0;
      m.frustumCulled = false;
      this.unownedGroup.add(m);
      this._unownedObjs.push(m);
    }
  }

  // =====================================================================
  // 地块底图（分区着色）——动态实例化平面
  // =====================================================================
  _initBlocks() {
    // 分区底图：96×96 分区细格（每格 4 世界单位），逐格实例化
    const geo = new THREE.PlaneGeometry(ZCELL * 0.94, ZCELL * 0.94);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.92, depthWrite: false });
    this.blockMesh = new THREE.InstancedMesh(geo, mat, ZN);
    this.blockMesh.count = 0;
    this.blockMesh.renderOrder = 1;
    this.blockMesh.frustumCulled = false;
    // 用 instanceColor 做颜色（three 使用 instanceColor 属性）
    this.blockMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(ZN * 3), 3);
    this.scene.add(this.blockMesh);
  }

  _initOverlay() {
    // 信息视图热力图：一张 48×48 的 DataTexture 贴在地图上方，按视图逐格重算像素
    this._viewData = new Uint8Array(N * 4);
    this._viewTex = new THREE.DataTexture(this._viewData, GRID, GRID, THREE.RGBAFormat, THREE.UnsignedByteType);
    this._viewTex.magFilter = THREE.LinearFilter;
    this._viewTex.minFilter = THREE.LinearFilter;
    this._viewTex.generateMipmaps = false;
    this._viewTex.needsUpdate = true;
    const plane = new THREE.PlaneGeometry(GRID * CELL, GRID * CELL);
    plane.rotateX(Math.PI / 2);
    this.viewOverlay = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({
      map: this._viewTex, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    }));
    this.viewOverlay.position.y = 0.14;
    this.viewOverlay.renderOrder = 3;
    this.viewOverlay.visible = false;
    this.viewOverlay.frustumCulled = false;
    this.scene.add(this.viewOverlay);
  }

  _initRoads() {
    // 路面：合并顶点色网格（直行带 / 路口方块 + 圆角 / 路臂渐变段 / 尽头半圆 / 路缘带 → 一张几何体）
    //   —— 相比旧的 InstancedMesh 路带，能无缝画出路口圆角与宽度渐变，整张路网仍是一次 draw call。
    this.roadMesh = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshLambertMaterial({ vertexColors: true })
    );
    this.roadMesh.castShadow = false;
    this.roadMesh.receiveShadow = true;
    this.roadMesh.frustumCulled = false;
    this.roadMesh.renderOrder = 1;
    this.scene.add(this.roadMesh);
    this._roadBuilder = new MeshBuilder(16384);

    // 曲线笔画路面：每条笔画生成一条连续的“带状网格”（ribbon），无接缝、无锯齿
    this.strokeGroup = new THREE.Group();
    this.scene.add(this.strokeGroup);
    this._strokeObjs = [];
    // 道路标线（中心黄线 / 车道白虚线 / 边线 / 斑马线 / 停止线 / 导向箭头）：合并顶点色网格
    //   MeshBasicMaterial + toneMapped=false：自发光平面，不被 ACES 洗白，白线与黄线都清晰可辨。
    this.laneMarkMesh = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, side: THREE.DoubleSide, depthWrite: false })
    );
    this.laneMarkMesh.frustumCulled = false;
    // 标线必须画在「整格路面(1)」与「笔画路带(3)」之后：depthWrite=false 的半透明自发光平面，
    // 若先画会被后画的笔画路带整片盖住（新画的路看不到虚实线）。
    this.laneMarkMesh.renderOrder = 4;
    this.scene.add(this.laneMarkMesh);
    this._markBuilder = new MeshBuilder(8192);
    this._markObjs = [];
    // 单行道方向箭头（每个单行格 1 枚三角箭头，贴路面；颜色亮黄，俯视清晰）
    const owGeo = new THREE.ConeGeometry(0.62, 1.5, 3);
    owGeo.rotateX(Math.PI / 2); // 圆锥顶点朝 +z（本地前进方向）
    this.oneWayMesh = new THREE.InstancedMesh(owGeo, new THREE.MeshBasicMaterial({ color: 0xffd23f }), N);
    this.oneWayMesh.count = 0;
    this.oneWayMesh.frustumCulled = false;
    this.oneWayMesh.renderOrder = 6;
    this.scene.add(this.oneWayMesh);
    // 道路节点/吸附点提示（节点编辑与起笔吸附用：小圆环 InstancedMesh）
    const ndGeo = new THREE.RingGeometry(0.55, 0.95, 20);
    ndGeo.rotateX(-Math.PI / 2);
    this.nodeMarkMesh = new THREE.InstancedMesh(ndGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }), 256);
    this.nodeMarkMesh.count = 0;
    this.nodeMarkMesh.frustumCulled = false;
    this.nodeMarkMesh.renderOrder = 9;
    this.scene.add(this.nodeMarkMesh);
    // 火灾标记（火苗锥体 InstancedMesh）：着火建筑上方显示，随火势变大
    const fireGeo = new THREE.ConeGeometry(1.0, 3.0, 8);
    fireGeo.translate(0, 1.5, 0);
    this.fireMarkMesh = new THREE.InstancedMesh(fireGeo, new THREE.MeshBasicMaterial({ color: 0xff6a00, transparent: true, opacity: 0.92, depthWrite: false }), 32);
    this.fireMarkMesh.count = 0;
    this.fireMarkMesh.frustumCulled = false;
    this.fireMarkMesh.renderOrder = 10;
    this.scene.add(this.fireMarkMesh);
    // 道路装饰：林荫大道中央绿化带（绿色）+ 步行街两侧铺装边带（暖色）
    this.roadDecorMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshLambertMaterial({ color: 0xffffff }), N * 4);
    this.roadDecorMesh.count = 0;
    this.roadDecorMesh.castShadow = false;
    this.roadDecorMesh.frustumCulled = false;
    this.roadDecorMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(N * 4 * 3), 3);
    this.scene.add(this.roadDecorMesh);
    this._roadColorMode = 0; // 0 普通 / 1 交通视图

    // ---- 高架桥：桥墩 / 引桥坡道 / 桥面护栏（桥面带本身复用 roadMesh / strokeGroup，只是抬高 y）----
    //   pierGeo：单位立方体，底部在 y=0（scale.y = 高度）→ 实例位置 (x, 地面, z)，rotation.y 用来对齐桥梁走向
    const pierGeo = new THREE.BoxGeometry(1, 1, 1);
    pierGeo.translate(0, 0.5, 0);
    this.elevPierMesh = new THREE.InstancedMesh(pierGeo, new THREE.MeshLambertMaterial({ color: PIER_COL }), N * 2);
    this.elevPierMesh.count = 0;
    this.elevPierMesh.castShadow = true;
    this.elevPierMesh.frustumCulled = false;
    this.scene.add(this.elevPierMesh);
    this.elevRampMesh = new THREE.InstancedMesh(pierGeo, new THREE.MeshLambertMaterial({ color: 0xb9bfc7 }), N * 2);
    this.elevRampMesh.count = 0;
    this.elevRampMesh.castShadow = true;
    this.elevRampMesh.frustumCulled = false;
    this.scene.add(this.elevRampMesh);
    // 桥面护栏（两侧竖柱 + 横梁），实例化网格集中绘制；每格沿桥面走向放两侧
    this.elevRailMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0xdfe4ea }), N * 8);
    this.elevRailMesh.count = 0;
    this.elevRailMesh.castShadow = false;
    this.elevRailMesh.frustumCulled = false;
    this.scene.add(this.elevRailMesh);

    // ---- 红绿灯：灯柱 + 灯箱（红/绿相位由 _updateSignals 每帧切换）----
    this.signalGroup = new THREE.Group();
    this.scene.add(this.signalGroup);
    this._signalObjs = [];

    // ---- 轨道装饰（道床枕木 / 双轨）与站点线路 ----
    this.trackGroup = new THREE.Group();
    this.scene.add(this.trackGroup);
    this._trackObjs = [];
    this.routeGroup = new THREE.Group();
    this.scene.add(this.routeGroup);
    this._routeObjs = [];
    // 隧道洞口（门框 + 洞身端头）：仅隧道与普通路衔接处放置
    this.tunnelGroup = new THREE.Group();
    this.scene.add(this.tunnelGroup);
    this._tunnelObjs = [];
  }

  _initBuildings() {
    // 程序化建筑模型池：每个「分区 × 等级 × 变体」一个 InstancedMesh（共享合并后的顶点色几何体）
    // 每栋建筑按 (zone, level, bldStyle) 选一个模型 → 同一模型的多栋建筑合成一次 draw call。
    // 每套模型同时准备「精细 / LOD」两份网格：远景或大城（建筑数多）切 LOD（只留大体量部件，三角形数 ~1/10）；
    // 实例容量按需扩容（初始 130，大城可扩到数万，百万人口大城不再被 130 截断）。
    this.bldMeshes = {};
    this.bldLodMeshes = {};
    this._bldOrder = BLD_MODEL_KEYS;
    // 建筑材质：在 Lambert 顶点着色基础上，按每实例的「施工高度」aGrow 裁掉未完工部分
    // （aGrow = 当前施工到的世界高度；1e6 = 已完工）。顶部楼板与塔吊见 _initCranes / _updateGrow
    const mat = makeGrowMaterial();
    this._bldMat = mat;
    const depthMat = makeGrowDepth();
    this._bldDepthMat = depthMat;
    for (const key of BLD_MODEL_KEYS) {
      const full = this._newBldMesh(key, 130, false);
      const lod = this._newBldMesh(key, 130, true);
      lod.visible = false;
      this.scene.add(full);
      this.scene.add(lod);
      this.bldMeshes[key] = full;
      this.bldLodMeshes[key] = lod;
    }
    this._bldLodMode = false;
    this._bldTotal = 0;
    // 兼容旧字段
    this.bldMesh = this.bldMeshes[this._bldOrder[0]];
  }

  /** 新建一个建筑 InstancedMesh（精细或 LOD）；几何体必须 clone —— aGrow 是每实例属性，存在几何体上 */
  _newBldMesh(key, cap, lod) {
    const src = lod ? getBldLodGeometry(key) : getBldGeometry(key);
    const geo = src.clone();
    const mesh = new THREE.InstancedMesh(geo, this._bldMat, cap);
    mesh.count = 0;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    // 大城实例矩阵每帧/每次重建都可能改写：标记为动态缓冲（避免每次全量重传时的驱动同步开销）
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // 施工高度（每实例一个 float）：1 = 完整，<1 = 正在施工（裁剪掉高于该比例的楼体）
    mesh.geometry.setAttribute('aGrow', new THREE.InstancedBufferAttribute(new Float32Array(cap).fill(1e6), 1));
    mesh.customDepthMaterial = this._bldDepthMat; // 阴影也要跟着裁掉，否则施工中的楼影是完整的
    mesh.userData.base = new Float32Array(cap * 3);
    mesh.userData.cap = cap;
    mesh.userData.key = key;
    mesh.userData.lod = !!lod;
    return mesh;
  }

  /** 实例容量不足时扩容（精细 + LOD 两套一起换更大的 InstancedMesh，并搬走已有实例数据） */
  _growBldMesh(key, need) {
    const cur = this.bldMeshes[key];
    if (!cur || need <= cur.userData.cap) return;
    let cap = Math.max(128, cur.userData.cap);
    while (cap < need) cap *= 2;
    for (const lod of [false, true]) {
      const map = lod ? this.bldLodMeshes : this.bldMeshes;
      const old = map[key];
      const mesh = this._newBldMesh(key, cap, lod);
      mesh.count = old.count;
      mesh.visible = old.visible;
      const n16 = Math.min(cap * 16, old.instanceMatrix.array.length);
      mesh.instanceMatrix.array.set(old.instanceMatrix.array.subarray(0, n16));
      const n3 = Math.min(cap * 3, old.instanceColor.array.length);
      mesh.instanceColor.array.set(old.instanceColor.array.subarray(0, n3));
      mesh.userData.base.set(old.userData.base.subarray(0, Math.min(cap * 3, old.userData.base.length)));
      const og = old.geometry.getAttribute('aGrow');
      const ng = mesh.geometry.getAttribute('aGrow');
      if (og) ng.array.set(og.array.subarray(0, Math.min(cap, og.array.length)));
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
      ng.needsUpdate = true;
      this.scene.remove(old);
      old.geometry.dispose();
      if (old.dispose) old.dispose();
      this.scene.add(mesh);
      map[key] = mesh;
      // 注意：不调用 scene.remove 释放 WebGL 缓冲 —— InstancedMesh 的 instanceMatrix 缓冲由渲染器按
      // BufferGeometry 的 dispose 事件释放（这里 old.geometry.dispose() 会同时释放旧实例矩阵/颜色的 GPU 缓冲），
      // 新 mesh 用新几何体 + 新 InstancedBufferAttribute，不会泄漏。
    }
  }

  /**
   * 建筑精细 / LOD 切换：镜头拉远或建筑数很多（大城）时改用 LOD，降低三角形量。
   * 带滞回（进入/退出的阈值不同），避免镜头在阈值附近抖动时来回切换。
   */
  _applyBldLod() {
    if (!this.bldLodMeshes) return;
    const app = this._app;
    let dist = 0;
    if (app && app.camera && app.controls && app.controls.target) dist = app.camera.position.distanceTo(app.controls.target);
    // 建筑越多越早切 LOD：大城（> 6000 栋）中近距就切，普通小镇只在远距离切
    const big = this._bldTotal > 6000;
    const on = big ? 110 : 360;
    const off = big ? 80 : 280;
    let useLod;
    if (this._bldLodMode) useLod = dist > off;
    else useLod = dist > on;
    if (useLod === this._bldLodMode) return;
    this._bldLodMode = useLod;
    for (const k of this._bldOrder) {
      const f = this.bldMeshes[k], l = this.bldLodMeshes[k];
      if (f) f.visible = !useLod;
      if (l) l.visible = useLod;
    }
  }

  _initFacilities() {
    this.facGroup = new THREE.Group();
    this.scene.add(this.facGroup);
    this.facMeshes = []; // {group, x, y, s, type, lv, ring, model, sel}
    // 设施模型共用一套带施工裁剪的顶点色材质（与楼体生长动画同一套 shader）：
    // 新建时按层生长、升级/扩建时从旧高度继续往上长。
    this._facMat = makeGrowMaterial();
    this._facDepth = makeGrowDepth();
    this._facAnim = new Map(); // key `x,y` → { t0, dur, floors, from, top }
    this._facSel = null;       // 当前选中的设施 { x, y, lv }（用于显示选中框）
  }

  _initHover() {
    const geo = new THREE.PlaneGeometry(CELL * 0.96, CELL * 0.96);
    geo.rotateX(-Math.PI / 2);
    this.hoverMesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x2f7de1, transparent: true, opacity: 0.45, depthWrite: false }));
    this.hoverMesh.visible = false;
    this.hoverMesh.renderOrder = 9;
    this.scene.add(this.hoverMesh);

    // 设施建造预选框（按尺寸）
    this.facGhost = null;

    // 道路拖拽预览（细长蓝色盒）
    this.roadPreview = new THREE.Group();
    this.roadPreview.visible = false;
    this.scene.add(this.roadPreview);
    // 立交模板预览（环岛 / 跨线桥 / 菱形 / 苜蓿叶：按规划结果逐格画蓝/红预览块）
    this.icPreview = new THREE.Group();
    this.icPreview.visible = false;
    this.scene.add(this.icPreview);
    // 修路悬停导引（吸附方向虚线 + 终点圈）
    this.roadGuide = new THREE.Group();
    this.roadGuide.visible = false;
    this.scene.add(this.roadGuide);
    // 节点编辑/节点移动预览
    this.nodePreview = new THREE.Group();
    this.nodePreview.visible = false;
    this.scene.add(this.nodePreview);
    // 选中路段高亮（单行道 / 车道工具点一段路）：整段格子描边
    this.segHighlight = new THREE.Group();
    this.segHighlight.visible = false;
    this.scene.add(this.segHighlight);

    // 选中框
    this.selectBox = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(CELL * 0.98, 0.05, CELL * 0.98)),
      new THREE.LineBasicMaterial({ color: 0x1f6fe0 })
    );
    this.selectBox.visible = false;
    this.scene.add(this.selectBox);
  }

  _initVehicles() {
    // 多车型实例化网格：每个车型一个 InstancedMesh，使用 vehModels 的顶点色几何体
    // （车身/车窗/轮胎/灯具各自顶点色 + instanceColor 做漆色微调）
    this.vehicleMeshes = {};
    const kinds = Object.keys(VEHICLE_DEF);
    for (const kind of kinds) {
      const def = VEHICLE_DEF[kind];
      const geo = getVehicleGeometry(kind);
      const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
      // 容量：最多同时 900 辆车，按车型分布（car 占比最高）；420/200 在大城车流里会截断后段车型
      const cap = kind === 'car' ? 520 : (kind === 'hatch' || kind === 'pickup' || kind === 'van') ? 260 : 160;
      const mesh = new THREE.InstancedMesh(geo, mat, cap);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = kind !== 'plane' && kind !== 'subway';
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
      this.scene.add(mesh);
      this.vehicleMeshes[kind] = mesh;
    }
    this.vehicleMesh = this.vehicleMeshes.car;
    this._vehDummy = new THREE.Object3D();
    this._vehVisible = true;
    this._liveVehicleCount = 0;
    // 车辆选中高亮：地面圆环 + 头顶小三角（每帧跟随选中车辆）
    const vr = new THREE.RingGeometry(0.85, 1.15, 28);
    vr.rotateX(-Math.PI / 2);
    this._vehSelRing = new THREE.Mesh(vr, new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false, depthTest: false }));
    this._vehSelRing.visible = false;
    this._vehSelRing.renderOrder = 14;
    this.scene.add(this._vehSelRing);
    const vm = new THREE.MeshBasicMaterial({ color: 0xffd23f, depthTest: false });
    this._vehSelTop = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.75, 4), vm);
    this._vehSelTop.rotation.x = Math.PI; // 倒锥（尖朝下指向车辆）
    this._vehSelTop.visible = false;
    this._vehSelTop.renderOrder = 14;
    this.scene.add(this._vehSelTop);
    this._vehProjV = new THREE.Vector3();
    // 选中车辆的路线叠加：贴在路面上的一整条发光带（已走过=暗、剩余=亮）+ 起终点标记
    //   在「换车 / 路网重建 / 路径续接」时按需重建（_vehRouteKey 防止每帧重算）
    this._vehRouteGroup = new THREE.Group();
    this._vehRouteGroup.visible = false;
    this._vehRouteGroup.renderOrder = 13;
    this.scene.add(this._vehRouteGroup);
    this._vehRouteObjs = [];
    this._vehRouteKey = null;
    this._vehRouteV = new THREE.Vector3();
    this._pathIds = new WeakMap();
    this._pathIdSeq = 0;
  }

  /**
   * 红绿灯圆形灯盘：每盏灯一个实例（InstancedMesh），按信号相位实时切换红/绿/黄/暗。
   * 4 个方向各 1 组标准横式灯盘（红/黄/绿三色圆形，每向 3 个灯面）：
   *   - 灯盘朝向：让各方向来车能正面看到（按该方向驶入的朝向摆放）
   *   - 位置：路口中心四角（东北/东南/西南/西北），每个灯组面向自己方向的车流
   *   - 颜色叠加：自发光色（MeshBasicMaterial）在浅色白模里也很醒目；
   *     亮色饱和度更高、灭灯为深灰，状态切换一目了然。
   * 用顶点色 + 实例色？——所有灯面共用一个 InstancedMesh，按实例缩放与位置摆放，每帧只改实例颜色。
   */
  _initSignalLamps() {
    this.signalGroup = new THREE.Group();
    this.scene.add(this.signalGroup);
    this._signalObjs = [];
    this._signalCount = 0;
    // 圆形灯面（半径 1 的圆，按实例缩放）：每个灯一个实例；背板为更大的深色圆；杆为圆柱；横梁为方块
    const lampGeo = new THREE.CircleGeometry(1, 18);
    const backGeo = new THREE.CircleGeometry(1, 18);
    const poleGeo = new THREE.CylinderGeometry(0.075, 0.075, 3.0, 6);
    const barGeo = new THREE.BoxGeometry(1, 1, 1);
    // 容量按「最大 256×256 世界里的路口簇数」留足：每簇 ≤4 组灯（12 灯面 / 16 灯箱条 / 4 灯杆 / 4 停用牌）
    // 大城（全图 4 格街道）有 4000+ 个路口 × 4 方向 × 3 灯面 ≈ 4.9 万 → 9600 不够（越界读断 → 实例矩阵 NaN → 整屏黑）
    const cap = 65536;
    this._sigCap = cap;
    // 灯面：自发光（MeshBasicMaterial），每实例颜色改灯色
    this._sigLampMesh = new THREE.InstancedMesh(lampGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }), cap);
    this._sigLampMesh.count = 0; this._sigLampMesh.frustumCulled = false; this._sigLampMesh.renderOrder = 6;
    this._sigLampMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.scene.add(this._sigLampMesh);
    // 背板：深色圆盘
    this._sigBackMesh = new THREE.InstancedMesh(backGeo, new THREE.MeshBasicMaterial({ color: 0x1b222b, side: THREE.DoubleSide }), cap);
    this._sigBackMesh.count = 0; this._sigBackMesh.frustumCulled = false; this._sigBackMesh.renderOrder = 5;
    this.scene.add(this._sigBackMesh);
    // 灯杆
    this._sigPoleMesh = new THREE.InstancedMesh(poleGeo, new THREE.MeshLambertMaterial({ color: 0x3a434e }), 16384);
    this._sigPoleMesh.count = 0; this._sigPoleMesh.frustumCulled = false; this._sigPoleMesh.castShadow = true;
    this.scene.add(this._sigPoleMesh);
    // 灯箱横梁（把各圆灯连成一体）：每簇每方向 4 条（悬臂 / 外壳 / 前面板 / 遮阳檐）
    this._sigBarMesh = new THREE.InstancedMesh(barGeo, new THREE.MeshLambertMaterial({ color: 0x2b333d }), 65536);
    this._sigBarMesh.count = 0; this._sigBarMesh.frustumCulled = false;
    this.scene.add(this._sigBarMesh);
    // 关闭态标牌（亮黄小牌，挂在灯箱下：提示此路口信号灯已关闭）
    this._sigOffMesh = new THREE.InstancedMesh(barGeo, new THREE.MeshBasicMaterial({ color: 0xf2c037 }), 16384);
    this._sigOffMesh.count = 0; this._sigOffMesh.frustumCulled = false; this._sigOffMesh.renderOrder = 2;
    this.scene.add(this._sigOffMesh);
    this._sigDummy = new THREE.Object3D();
  }

  /**
   * 只刷新红绿灯（切换某路口开关时用，避免全量 rebuildAll 把车辆重置/瞬移）：
   *   - 灯盘/灯杆/停用牌按当前 signal 状态重建（只动信号灯 InstancedMesh）
   *   - 同步刷新道路签名，避免下一帧又因 roadSig 变化触发 _rebuildRoads（那会重置路面实例、也会让车辆重建）
   * 注意：不调用 _vehSys.invalidate()，车辆保持原位；车道图/路网图已由 City._rebuildGraph 更新。
   */
  refreshSignals() {
    if (!this.city) return;
    this._rebuildSignals();
    const sig = this._signatures();
    this._lastRoadSig = sig.roadSig;
    // 车辆系统：只承认新签名（不重建），车保持原位；车道图/边权已由 _rebuildGraph 按新开关重算
    if (this._vehSys && this._vehSys.built) this._vehSys.ackNetwork();
  }

  /** 清掉全部红绿灯对象（重建前调用；保留 InstancedMesh 只重置计数） */
  _clearSignals() {
    this._signalObjs = [];
    this._signalCount = 0;
    if (this._sigLampMesh) { this._sigLampMesh.count = 0; this._sigBackMesh.count = 0; this._sigPoleMesh.count = 0; this._sigBarMesh.count = 0; if (this._sigOffMesh) this._sigOffMesh.count = 0; }
  }

  /** 路口配时缓存失效（信号灯重建 / 红绿灯开关变化后调用：下次帧更新重新计算配时） */
  _invalidateSignalPlans() { this._sigPlanT = undefined; }

  // =====================================================================
  // 数据签名（用于按需重建）
  // =====================================================================
  _signatures() {
    const c = this.city;
    // 用廉价哈希而非拼接字符串（每 3 帧调用一次，3,000 格）
    let rs = 0, bs = 0, fs = 0, ls = 0, ts = 0;
    const ML = c.ownedMapList || [];
    for (let k = 0; k < ML.length; k++) {
      const i = ML[k];
      const r = c.road[i];
      if (r) rs = (rs * 31 + i * 7 + r + (c.roadElev ? (c.roadElev[i] | 0) * 131 : 0) + (c.signal ? (c.signal[i] | 0) * 17 : 0) + (c.roadDeck && c.roadDeck[i] > -900 ? Math.round(c.roadDeck[i] * 100) * 3 : 0) + (c.roadTunnel && c.roadTunnel[i] ? 7 : 0) + (c.over && c.over[i] ? (c.over[i] * 197 + (c.overElev[i] | 0) * 61 + (c.overAxis[i] | 0) * 29) : 0)) | 0;
      // 地形签名：高度 ×1000 取整参与哈希（地形编辑后触发地表/水面/物件贴地刷新）
      ts = (ts * 31 + Math.round((c.hgt[i] || 0) * 1000)) | 0;
    }
    const ZL = c.ownedZoneList || [];
    for (let k = 0; k < ZL.length; k++) {
      const i = ZL[k];
      const lv = c.bldLvl[i];
      if (lv) bs = (bs * 31 + i * 13 + lv * 5 + c.lotSpan[i] * 3 + c.lotDepth[i] * 7 + (c.bldStyle ? c.bldStyle[i] : 0) * 11 + c.zone[i] + c.lotX0[i] * 17 + c.lotY0[i] * 29) | 0;
      const z = c.zone[i];
      if (z) ls = (ls * 31 + i * 3 + z) | 0;
    }
    for (let k = 0; k < c.facilities.length; k++) {
      const f = c.facilities[k];
      // 接路状态参与签名：设施旁边修/拆路时自动重建（未接路警告牌随之显隐）
      fs = (fs * 31 + f.type * 131 + f.x * 17 + f.y + ((f.lv | 0) || 1) * 997 + (facilityConnected(c, f) ? 7 : 3)) | 0;
    }
    let rts = 0;
    for (const r of c.routes || []) rts = (rts * 31 + r.id * 131 + r.cells.length * 17 + (r.stops ? r.stops.length * 37 : 0) + (r.type === 'metro' ? 3 : r.type === 'rail' ? 5 : 7)) | 0;
    return { roadSig: rs, bldSig: bs, facSig: fs, zoneSig: ls, terrSig: ts, connSig: c._connSig | 0, routeSig: rts };
  }

  /** 申请下一帧重建地块底图（分区被涂抹/拆除后调用） */
  syncBlocks() { this._dirtyBlocks = true; }


  /** 悬停/放置高亮用的表面高度：路格 = 路面高程（隧道格仍用山体表面，避免高亮沉到山体下） */
  _surfY(cell) {
    const c = this.city;
    if (c && c.road && c.road[cell]) {
      if (c.roadTunnel && c.roadTunnel[cell]) return this.groundY(cell);
      if (c.roadElev && c.roadElev[cell]) return this.groundY(cell) + (c.roadElev[cell] | 0) * ELEV_H;
      if (c.roadDeck && c.roadDeck[cell] > -900) return c.roadDeck[cell];
    }
    return this.groundY(cell);
  }

  /** 某格地面高度（世界单位）——所有物体（路/建筑/设施/区划/树木）都按它抬到地面上 */
  groundY(cell) {
    const c = this.city;
    return c && c.hgt && c.hgt[cell] ? c.hgt[cell] : 0;
  }

  /** 浮点格坐标处的插值地面高度 */
  groundYF(x, y) {
    const c = this.city;
    return c && c.hgt && c.hgt.length ? heightAtGrid(c.hgt, x, y) : 0;
  }

  /** 全量重建（载入/撤销/新游戏/预设时调用） */
  rebuildAll(skipGrow = true) {
    if (this.city) this.city._rebuildRoadMasks();
    this._initUnowned();
    this._rebuildOwnedBorder();
    this._rebuildTerrain();
    this._signatures();
    this._lastRoadSig = '';
    this._lastRouteSig = '';
    this._lastBldSig = '';
    this._lastFacSig = '';
    this._bldBase = {};
    this._skipGrow = !!skipGrow;
    this._grow.clear();
    this._rebuildBlocks();
    this._rebuildRoads();
    this._rebuildTracks();
    this._rebuildTunnels();
    this._rebuildRoutes();
    this._applyRoadTint();
    this._recolorBlocks();
    this._rebuildBuildings();
    this._applyViewTint();
    this._rebuildFacilities();
    this._syncFacRings();
    this._rebuildSignals();
    this._rebuildConnections();
    this._rebuildOverlay();
    if (this._vehSys) this._vehSys.invalidate(); // 下一次帧更新按最新路网重建车辆
    this._skipGrow = false;
    this._dirty = {};
  }

  /** 已拥有范围的蓝色边框（按包围盒画一圈线框） + 地块网格虚线（显示可购买大格子） */
  _rebuildOwnedBorder() {
    const c = this.city;
    if (!this.ownedBorder) return;
    const ob = c.ownedBounds ? c.ownedBounds() : { x0: 0, y0: 0, x1: HOME - 1, y1: HOME - 1 };
    const w = (ob.x1 - ob.x0 + 1) * CELL, h = (ob.y1 - ob.y0 + 1) * CELL;
    const cx = ((ob.x0 + ob.x1 + 1) / 2 - GRID / 2) * CELL;
    const cz = ((ob.y0 + ob.y1 + 1) / 2 - GRID / 2) * CELL;
    if (this._ownedBox) this.ownedBorder.geometry.dispose();
    this._ownedBox = new THREE.EdgesGeometry(new THREE.BoxGeometry(w + 0.4, 0.02, h + 0.4));
    this.ownedBorder.geometry = this._ownedBox;
    this.ownedBorder.position.set(cx, 0.16, cz);
    this.ownedBorder.visible = true;
    // 地块网格：每 16 模拟格一条淡线（覆盖整个世界，但低透明度以免喧宾夺主）
    for (const o of this.parcelLines.children) { o.geometry && o.geometry.dispose(); }
    this.parcelLines.clear();
    const g = new THREE.BufferGeometry();
    const pts = [];
    const W = GRID * CELL, x0 = -W / 2, z0 = -W / 2;
    for (let k = 0; k <= PARCEL_GRID; k++) {
      const p = k * PARCEL * CELL;
      pts.push(x0 + p, 0.14, z0, x0 + p, 0.14, z0 + W);
      pts.push(x0, 0.14, z0 + p, x0 + W, 0.14, z0 + p);
    }
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x5b6b7d, transparent: true, opacity: 0.28 }));
    lines.frustumCulled = false;
    this.parcelLines.add(lines);
  }

  // 分区细格中心的世界坐标：分区格 (zx,zy) 的中心 = 模拟格坐标系下 (zx/2-0.25, zy/2-0.25)
  //   因为模拟格 (x,y) 的中心为 integer (x,y)，其 2×2 分区格中心在 ±0.25 处
  _zxw(zx) { return (zx - ZGRID / 2 + 0.5) * ZCELL; }
  _zyw(zy) { return (zy - ZGRID / 2 + 0.5) * ZCELL; }
  /** 分区格处的 interpolated 地面高度 */
  _zGround(zx, zy) {
    const c = this.city;
    return c.hgt && c.hgt.length ? heightAtGrid(c.hgt, Math.max(0, Math.min(GRID - 1, (zx - 0.5) / ZSUB)), Math.max(0, Math.min(GRID - 1, (zy - 0.5) / ZSUB))) : 0;
  }

  _rebuildBlocks() {
    const c = this.city;
    const d = new THREE.Object3D();
    this._syncBlockOpacity();
    let k = 0;
    const colors = this.blockMesh.instanceColor.array;
    const ZL = c.ownedZoneList || [];
    for (let q = 0; q < ZL.length; q++) {
      const zi = ZL[q];
      const z = c.zone[zi];
      if (z === 0) continue;
      const zx = zi % ZGRID, zy = (zi / ZGRID) | 0;
      d.position.set(this._zxw(zx), this._zGround(zx, zy) + 0.06, this._zyw(zy));
      d.rotation.set(0, 0, 0);
      d.scale.set(1, 1, 1);
      d.updateMatrix();
      this.blockMesh.setMatrixAt(k, d.matrix);
      this._blockColor(k, z);
      k++;
    }
    this.blockMesh.count = k;
    this.blockMesh.instanceMatrix.needsUpdate = true;
    this.blockMesh.instanceColor.needsUpdate = true;
  }

  /** 专题视图下地块底图淡出（只留很轻的规划轮廓），避免与热力图叠色变浑 */
  _syncBlockOpacity() {
    const m = this.viewMode;
    const solid = m === 'none' || m === 'zone' || m === 'traffic';
    this.blockMesh.material.opacity = solid ? 0.92 : 0.28;
  }

  /** 地块底图颜色：白模/分区视图用分区色；专题视图去饱和为浅灰，避免与热力图色相打架 */
  _blockColor(k, z) {
    const colors = this.blockMesh.instanceColor.array;
    if (this.viewMode === 'none' || this.viewMode === 'zone' || this.viewMode === 'traffic') {
      const col = this._tmpCol || (this._tmpCol = new THREE.Color());
      col.setHex(ZONE_DEF[z].color, THREE.SRGBColorSpace);
      colors[k * 3] = col.r; colors[k * 3 + 1] = col.g; colors[k * 3 + 2] = col.b;
    } else {
      const g = z === Z_R ? 0.80 : z === Z_C ? 0.84 : 0.88; // 用一点明度差保留 R/C/I 区分
      colors[k * 3] = g; colors[k * 3 + 1] = g + 0.005; colors[k * 3 + 2] = g + 0.01;
    }
  }

  /** 只改地块底图颜色（视图切换时用，不重建矩阵） */
  _recolorBlocks() {
    const c = this.city;
    let k = 0;
    const ZL = c.ownedZoneList || [];
    for (let q = 0; q < ZL.length; q++) {
      const z = c.zone[ZL[q]];
      if (z === 0) continue;
      this._blockColor(k, z);
      k++;
    }
    this.blockMesh.instanceColor.needsUpdate = true;
  }

  /**
   * 道路渲染的“走廊”分析：
   *   hSegId[i] / vSegId[i]：格 i 所在的水平/垂直连续同等级路段编号（-1 = 不属于）
   *   hSegs / vSegs：路段表 { lvl, cells:[...], x0,x1 / y0,y1 }
   *   wide[i]：路口宽度等级（相连走廊中的最高等级）
   *   corner[i]：拐角/路口格（需要正方形盖片）
   * 只有“横向 + 竖向同等级连续段 ≥ 3 格”才算走廊，避免单个支路格打断干道。
   */
  _roadSpans() {
    const c = this.city, road = c.road, mask = c.roadMask;
    const hSegId = this._hSegId || (this._hSegId = new Int16Array(N));
    const vSegId = this._vSegId || (this._vSegId = new Int16Array(N));
    const wide = this._wide || (this._wide = new Uint8Array(N));
    const corner = this._corner || (this._corner = new Uint8Array(N));
    hSegId.fill(-1); vSegId.fill(-1); wide.fill(0); corner.fill(0);
    const hSegs = this._hSegs || (this._hSegs = []);
    const vSegs = this._vSegs || (this._vSegs = []);
    hSegs.length = 0; vSegs.length = 0;
    const ob = c.ownedBounds ? c.ownedBounds() : { x0: 0, y0: 0, x1: GRID - 1, y1: GRID - 1 };
    // 水平连续段（同等级）
    for (let y = ob.y0; y <= ob.y1; y++) {
      let x = ob.x0;
      while (x <= ob.x1) {
        const i = y * GRID + x;
        const lv = road[i];
        if (!lv || isTrackRoad(lv) || !(mask[i] & 2) || isDual(c, i)) { x++; continue; }
        let x2 = x;
        while (x2 < GRID - 1 && !isTrackRoad(road[y * GRID + x2]) && !isDual(c, y * GRID + x2) && (mask[y * GRID + x2] & 2) && road[y * GRID + x2 + 1] === lv && !isTrackRoad(road[y * GRID + x2 + 1]) && !isDual(c, y * GRID + x2 + 1)) x2++;
        const len = x2 - x + 1;
        if (len >= 2) {
          const id = hSegs.length;
          const seg = { lvl: lv, y, x0: x, x1: x2, len };
          hSegs.push(seg);
          for (let k = x; k <= x2; k++) hSegId[y * GRID + k] = id;
        }
        x = x2 + 1;
      }
    }
    // 垂直连续段（同等级）
    for (let x = ob.x0; x <= ob.x1; x++) {
      let y = ob.y0;
      while (y <= ob.y1) {
        const i = y * GRID + x;
        const lv = road[i];
        if (!lv || isTrackRoad(lv) || !(mask[i] & 4) || isDual(c, i)) { y++; continue; }
        let y2 = y;
        while (y2 < GRID - 1 && !isTrackRoad(road[y2 * GRID + x]) && !isDual(c, y2 * GRID + x) && (mask[(y2 + 1) * GRID + x] & 4) && road[(y2 + 1) * GRID + x] === lv && !isTrackRoad(road[(y2 + 1) * GRID + x]) && !isDual(c, (y2 + 1) * GRID + x)) y2++;
        const len = y2 - y + 1;
        if (len >= 2) {
          const id = vSegs.length;
          vSegs.push({ lvl: lv, x, y0: y, y1: y2, len });
          for (let k = y; k <= y2; k++) vSegId[k * GRID + x] = id;
        }
        y = y2 + 1;
      }
    }
    // 路口宽度等级 / 拐角标记
    const ML0 = c.ownedMapList || [];
    for (let q = 0; q < ML0.length; q++) {
      const i = ML0[q];
      if (!road[i]) continue;
      const m = mask[i];
      const bits = (m & 1 ? 1 : 0) + (m & 2 ? 1 : 0) + (m & 4 ? 1 : 0) + (m & 8 ? 1 : 0);
      let w = road[i];
      const hi = hSegId[i], vi = vSegId[i];
      const hasH = hi >= 0 || (bits & 2) || (bits & 8);
      const hasV = vi >= 0 || (bits & 1) || (bits & 4);
      // 相连走廊的等级：本格所在水平段 / 垂直段，以及左右邻居的路
      // 路口取“等级序更高”的道路作为显示宽度；等级序相同保留本格类型（如支路/步行街同级，保持各自颜色）
      const upR = (t) => { if (t && roadRank(t) > roadRank(w)) w = t; };
      if (hi >= 0) { const sg = hSegs[hi]; upR(sg.lvl); if (sg.len >= 3) corner[i] = 1; }
      if (vi >= 0) { const sg = vSegs[vi]; upR(sg.lvl); if (sg.len >= 3) corner[i] = 1; }
      if (m & 2) upR(road[i + 1]);
      if (m & 8) upR(road[i - 1]);
      if (m & 1) upR(road[i - GRID]);
      if (m & 4) upR(road[i + GRID]);
      if (bits >= 3) corner[i] = 1; // 丁字/十字
      // 十字（4 臂）或丁字（3 臂）必须用 3 格以上走廊才升等级，避免支路交叉把干道断开
      if (hasH && hasV) {
        // 交叉点：宽度按相连走廊等级（已经取过）；确保拐角盖片
        if (bits >= 2 || (hi >= 0 && vi >= 0)) corner[i] = 1;
      }
      wide[i] = w;
    }
  }

  /**
   * 道路渲染：按「直行带 / 路口节点 / 尽头格」三类骨架生成整张路面的合并网格（roadgeom.js 出几何）。
   *   - 直行带：整格长条带，两端宽度按相邻同类格平均 → 不同等级道路衔接处宽度连续渐变（不再硬台阶）。
   *   - 路口节点（拐角 / 丁字 / 十字）：圆角交叉口方块（四角四分之一圆弧）+ 各方向路臂渐变段
   *     （交叉口宽 → 路臂宽，梯形平滑收窄）。
   *   - 尽头格：半圆端头。
   *   - 路缘带（路肩）：条带两侧各一条略深细边，贴着路缘。
   *   - 标线（中心黄线 / 车道白虚线 / 边线 / 斑马线 / 停止线 / 导向箭头）：由 roadmarks.js 生成图元，
   *     按纵坡贴面合并进 laneMarkMesh（MeshBasicMaterial + toneMapped=false，不被 ACES 洗白）。
   *   - 高架桥墩 / 引桥坡道、单行道箭头、道路装饰（绿化带 / 铺装边带）仍用独立的实例化网格。
   */
  _rebuildRoads(rebuildMarks = true) {
    const c = this.city;
    this._roadSpans();
    const d = new THREE.Object3D();
    const rb = this._roadBuilder || (this._roadBuilder = new MeshBuilder(16384));
    const mb = this._markBuilder || (this._markBuilder = new MeshBuilder(8192));
    rb.reset(); mb.reset();
    const trafficView = this._roadMode() === 'traffic';
    const net = analyzeRoadNet(c);
    this._roadNet = net;
    const colorOf = (i, lvl) => this._roadColor(i, lvl);
    const elevOf = (j) => (c.roadElev ? (c.roadElev[j] | 0) : 0);
    const isTunCell = (i) => !elevOf(i) && c.roadTunnel && c.roadTunnel[i];

    // ---- 0) 笔画交叉口：两条笔画 / 笔画与整格路在同一格相交时，该格由「路口方块 + 四向渐变段」接管 ----
    //   （否则两条路带截面在格边界错开 1.6 单位，看起来路口空出一截）
    const cross = analyzeStrokeNet(c);
    this._strokeCross = cross;
    const crossSet = new Set(cross.map((q) => q.cell));

    // ---- 1) 路面：直行带 / 路口方块 / 渐变段 / 尽头半圆 / 路缘带（几何由 roadgeom.js 生成）----
    const prims = buildRoadSurface(c, net, { colorOf, lift: RG_LIFT });
    // 跨线桥面层（立体交叉的桥面）：单独一套几何 / 标线（只沿桥面轴、按桥面高程与宽度，不画路口）
    const overNet = analyzeOverNet(c);
    this._overNet = overNet;
    if (overNet.list.length) {
      const op = buildOverSurface(c, { net: overNet, colorOf, lift: RG_LIFT });
      for (let q = 0; q < op.length; q++) prims.push(op[q]);
    }
    if (cross.length) {
      const yCenterOf = (i) => (c.roadDeck && c.roadDeck[i] > -900 ? c.roadDeck[i] : this.groundY(i));
      const jp = buildStrokeJunctions(c, cross, { colorOf, lift: RG_LIFT, yCenterOf });
      for (let p of jp) prims.push(p);
    }
    const roadPrims = this._roadPrims || (this._roadPrims = []);
    roadPrims.length = 0;
    let polyV = 0, polyI = 0;
    for (let q = 0; q < prims.length; q++) {
      const p = prims[q];
      if (p.i >= 0 && isTunCell(p.i)) continue;
      const pts = p.pts, m = pts.length;
      if (m < 3) continue;
      const v0 = rb.v; const c0 = p.c[0], c1 = p.c[1], c2 = p.c[2];
      for (let k = 0; k < m; k++) rb.vert(pts[k][0], pts[k][1], pts[k][2], c0, c1, c2);
      // 凸多边形：扇形三角化；绕序由 triFlat 的判定逻辑保证（叉积 y<0 翻转）
      for (let k = 1; k < m - 1; k++) {
        const A = pts[0], B = pts[k], C = pts[k + 1];
        const ny = (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]);
        if (ny < 0) rb.tri(v0, v0 + k + 1, v0 + k); else rb.tri(v0, v0 + k, v0 + k + 1);
      }
      roadPrims.push({ i: p.i, lvl: p.lvl, curb: !!p.curb, vStart: v0, vc: m, iStart: polyI, ic: (m - 2) * 3 });
      polyV += m; polyI += (m - 2) * 3;
    }
    this._roadPrimVerts = polyV;
    this._roadPrimIdx = polyI;

    // ---- 2) 高架桥墩 / 引桥坡道 / 桥面护栏 ----
    //   桥墩位置必须落在「桥面中心线」上（不能放在格心）：笔画/曲线高架沿任意角度的走线，
    //   格心会偏离桥面中线（斜向时偏移可达 1.4 单位）→ 桥墩看起来飘在桥外。
    //   做法：先给每条「高架笔画」按采样点做空间哈希（格 → 该格内的走线采样点），
    //   桥墩/护栏取该格采样点的位置与切向法线；没有笔画的高架（整格直路 / 立交模板）用格心 + 轴向。
    const ML = c.ownedMapList || [];
    const pierK = this._pierK || (this._pierK = { v: 0 });
    const rampK = this._rampK || (this._rampK = { v: 0 });
    const railK = this._railK || (this._railK = { v: 0 });
    const pm = this.elevPierMesh, rm = this.elevRampMesh, gm = this.elevRailMesh;
    const railH = 0.44;    // 护栏高度（立柱 + 横梁）
    const DECK_T = 0.30;   // 桥面梁厚（桥面顶到梁底）
    const CAP_H = 0.16;    // 墩顶盖梁高度
    /**
     * 在 (px, pz) 立一根桥墩（细柱 + 横向盖梁），yaw = 0 沿 x / 1 沿 z（梁宽沿桥面横向展开）。
     * 墩顶正好顶到桥面梁底（bridgeH - DECK_T），不会悬空或插进路面。
     */
    const addPier = (px, pz, gy, bridgeH, yaw = 0, deckW = 4.2, capYaw = null) => {
      if (pierK.v + 1 >= pm.instanceMatrix.count) return;
      const top = Math.max(0.5, bridgeH - DECK_T);
      const capH = Math.min(CAP_H, Math.max(0.06, top * 0.4));
      const shaftH = Math.max(0.3, top - capH);
      // 柱身：细柱 0.46 × 0.46
      d.position.set(px, gy, pz);
      d.rotation.set(0, 0, 0);
      d.scale.set(0.46, shaftH, 0.46);
      d.updateMatrix();
      pm.setMatrixAt(pierK.v++, d.matrix);
      // 盖梁：横跨桥面（宽约 0.62 × 桥宽），高 capH；朝向 = 桥面走向的横向（斜向时用 capYaw 精确对齐）
      d.position.set(px, gy + shaftH, pz);
      d.rotation.set(0, capYaw !== null ? capYaw : (yaw ? Math.PI / 2 : 0), 0);
      d.scale.set(Math.max(0.9, Math.min(deckW * 0.72, deckW - 0.5)), capH, 0.42);
      d.updateMatrix();
      pm.setMatrixAt(pierK.v++, d.matrix);
    };
    /**
     * 引桥坡道斜板：从本格桥面边缘到邻格（高度不同）之间的斜板。
     *   (px,pz) 本格桥面中心；dx,dz 指向邻格（单位向量）；nh 邻格高度；bridgeH 本格高度。
     *   以两格边界为中点、沿 (dx,dz) 方向倾斜；板厚 0.3（与桥面梁同厚）。
     */
    const addRamp = (px, pz, gy, dx, dz, nh, bridgeH, rw) => {
      if (rampK.v >= rm.instanceMatrix.count) return;
      const dh = bridgeH - nh;
      if (Math.abs(dh) < 0.05) return;
      const len = Math.hypot(CELL, Math.abs(dh));
      const slope = Math.atan2(Math.abs(dh), CELL);
      const mx = px + dx * CELL * 0.5, mz = pz + dz * CELL * 0.5;
      const my = gy + (nh + bridgeH) * 0.5 - 0.15;
      d.position.set(mx, my, mz);
      if (dx !== 0) d.rotation.set(0, 0, -dx * slope * Math.sign(dh));
      else d.rotation.set(dz * slope * Math.sign(dh), 0, 0);
      d.scale.set(dx !== 0 ? len : rw, 0.3, dz !== 0 ? len : rw);
      d.updateMatrix();
      rm.setMatrixAt(rampK.v++, d.matrix);
    };
    /**
     * 桥面护栏（通用）：在桥面两侧（沿法线方向 ±offset）各放一条「细柱 + 上下横梁 + 中横档」护栏。
     *   (cx, cz)：本格桥面中心（笔画格用走线中心，整格用格心）；
     *   (tx, tz)：走线切向（单位向量，护栏沿它走 1 格 = CELL）；(nx, nz)：左法线（单位向量，两侧偏移沿它）；
     *   halfW：桥面半宽；yTop：桥面顶面高度（护栏底部从这里起）。
     */
    const addRails = (cx, cz, tx, tz, nx, nz, halfW, yTop) => {
      // 每格每侧 1 根立柱 + 2 道横梁 → 两侧共 6 个实例（立柱可只放中点一根，格间 8 单位一根才好看：这里用格中点 + 横梁跨满整格，相邻格连成一条）
      if (railK.v + 6 > gm.instanceMatrix.count) return;
      const sideOff = Math.max(0.30, halfW - 0.12);
      const tilt = Math.atan2(tz, tx); // 绕 Y 旋转：局部 +x → (tx, tz)
      // 护栏沿走线一段一格（立柱在两端），每格每侧 1 根立柱 + 2 道横梁
      for (const sgn of [-1, 1]) {
        const ox = nx * sideOff * sgn, oz = nz * sideOff * sgn;
        // 立柱（细 0.06，高 railH）：每格一根，放在格中点（相邻格连成每隔 8 单位一根的等距立柱）
        d.position.set(cx + ox, yTop, cz + oz);
        d.rotation.set(0, 0, 0);
        d.scale.set(0.06, railH, 0.06);
        d.updateMatrix();
        gm.setMatrixAt(railK.v++, d.matrix);
        // 横梁（上弦 / 中横档）：长 1 格，沿走线，以格中点为心铺满本格
        d.rotation.set(0, -tilt, 0);
        d.position.set(cx + ox, yTop + railH - 0.035, cz + oz);
        d.scale.set(CELL + 0.02, 0.07, 0.06);
        d.updateMatrix();
        gm.setMatrixAt(railK.v++, d.matrix);
        d.position.set(cx + ox, yTop + railH * 0.5, cz + oz);
        d.scale.set(CELL + 0.02, 0.045, 0.045);
        d.updateMatrix();
        gm.setMatrixAt(railK.v++, d.matrix);
      }
    };
    // 高架笔画格由 ① 处理（按走线中心放墩/护栏）；② 只处理整格高架与跨线桥面
    // ① 笔画高架：桥墩 / 护栏跟随「笔画走线」（每格一个桥墩 + 一节护栏，不按格心）
    //   先按采样点把走线分到各格（一个格可能被走线穿过多个采样点 → 取均值位置 + 切向均值）
    const strokeDone = new Set();
    {
      for (let si = 0; si < (c.roadStrokes || []).length; si++) {
        const st = c.roadStrokes[si];
        if (!st || !st.t || !ROAD_DEF[st.t]) continue;
        const sgr = strokeRuns(c, st, crossSet) || (this._strokeRuns && this._strokeRuns[si]) || null;
        const samples = sgr && sgr.samples ? sgr.samples : null;
        if (!samples || !samples.length) continue;
        // 只保留本笔画在册的格（被拆掉 / 改成整格路 / 交叉口让位的格不算）
        const aliveS = new Set();
        for (const [cx2, cy2] of st.cells || []) aliveS.add(cy2 * GRID + cx2);
        const def = ROAD_DEF[st.t] || ROAD_DEF[1];
        const rw = def.width;
        // 逐格聚合（该笔画的采样点所在格）
        const cellMap = new Map();
        for (const p of samples) {
          const gx = Math.max(0, Math.min(GRID - 1, Math.round(p.gx))), gy2 = Math.max(0, Math.min(GRID - 1, Math.round(p.gy)));
          const ci = gy2 * GRID + gx;
          if (!(c.roadElev && c.roadElev[ci])) continue;
          if (!aliveS.has(ci)) continue;
          if (strokeDone.has(ci)) continue;
          let a = cellMap.get(ci);
          if (!a) { a = { wx: 0, wz: 0, nx: 0, nz: 0, n: 0, gy: gy2 }; cellMap.set(ci, a); }
          a.wx += p.x; a.wz += p.z; a.nx += p.nx; a.nz += p.nz; a.n++;
        }
        for (const [ci, a] of cellMap) {
          strokeDone.add(ci);
          const gy = this.groundY(ci);
          const bridgeH = (elevOf(ci) || 1) * ELEV_H;
          const cx = a.wx / a.n, cz = a.wz / a.n;
          let nx = a.nx / a.n, nz = a.nz / a.n;
          const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
          const tx = nz, tz = -nx; // 走向（沿走线）
          const yaw = Math.abs(tx) >= Math.abs(tz) ? 0 : 1;
          // 盖梁要「横跨桥面」：长边沿走线横向（法线方向）→ 局部 x 对齐横向
          const capYaw = -Math.atan2(nz, nx);
          addPier(cx, cz, gy, bridgeH, yaw, rw, capYaw);
          addRails(cx, cz, tx, tz, nx, nz, rw / 2, gy + bridgeH + 0.05);
        }
      }
    }
    // ② 整格高架 + 跨线桥面（双层交叉格）：按格心 + 轴向
    for (let q = 0; q < ML.length; q++) {
      const i = ML[q];
      if (strokeDone.has(i)) continue;
      const dual = isDual(c, i);
      if (!elevOf(i) && !dual) continue;
      const x = i % GRID, y = (i / GRID) | 0;
      const gcx = wx(x), gcz = wz(y), gy = this.groundY(i);
      const lvl = dual ? (c.over[i] || 1) : (net.disp[i] || c.road[i]);
      const def = ROAD_DEF[lvl] || ROAD_DEF[1];
      const rw = def.width;
      if (dual) {
        const ax = overAxisOf(c, i);
        const oe = c.overElev ? (c.overElev[i] | 0) : 1;
        const bridgeH = oe * ELEV_H;
        addPier(gcx, gcz, gy, bridgeH, ax, rw);
        for (const sgn of [-1, 1]) {
          const nx2 = ax === 0 ? x + sgn : x, ny2 = ax === 1 ? y + sgn : y;
          if (nx2 < 0 || ny2 < 0 || nx2 >= GRID || ny2 >= GRID) continue;
          const ni = ny2 * GRID + nx2;
          if (!layerLinkOk(c, i, ni, ax)) continue;
          const nh = (c.roadElev && c.roadElev[ni] ? (c.roadElev[ni] | 0) : (c.over && c.over[ni] ? (c.overElev[ni] | 0) : 0)) * ELEV_H;
          addRamp(gcx, gcz, gy, ax === 0 ? sgn : 0, ax === 1 ? sgn : 0, nh, bridgeH, rw);
        }
        addRails(gcx, gcz, ax === 0 ? 1 : 0, ax === 0 ? 0 : 1, ax === 0 ? 0 : 1, ax === 0 ? 1 : 0, rw / 2, gy + bridgeH + 0.05);
        continue;
      }
      const bridgeH = elevOf(i) * ELEV_H;
      const ax = net.axis[i] === 0 ? 0 : 1;
      addPier(gcx, gcz, gy, bridgeH, ax, rw);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, -1], [0, 1]]) {
        const nx2 = x + dx, ny2 = y + dz;
        if (nx2 < 0 || ny2 < 0 || nx2 >= GRID || ny2 >= GRID) continue;
        const ni = ny2 * GRID + nx2;
        if (!c.road[ni]) continue;
        const na = dx !== 0 ? 0 : 1;
        if (isDual(c, ni) && overAxisOf(c, ni) === na) continue;
        const nh = (c.roadElev && c.roadElev[ni] ? (c.roadElev[ni] | 0) : 0) * ELEV_H;
        addRamp(gcx, gcz, gy, dx, dz, nh, bridgeH, rw);
      }
      addRails(gcx, gcz, ax === 0 ? 1 : 0, ax === 0 ? 0 : 1, ax === 0 ? 0 : 1, ax === 0 ? 1 : 0, rw / 2, gy + bridgeH + 0.05);
    }

    // ---- 3) 标线：roadmarks.js 生成图元 → 合并进 laneMarkMesh ----
    //   整格路网（buildRoadMarks）+ 笔画/曲线路（buildStrokeMarks，走同一份 strokegrid 采样）
    let mk = 0;
    if (rebuildMarks) {
      const marks = buildRoadMarks(c, net);
      if (overNet.list.length) {
        const omk = buildOverMarks(c, overNet);
        for (let q = 0; q < omk.length; q++) marks.push(omk[q]);
      }
      if (c.roadStrokes && c.roadStrokes.length) {
        const sm = buildStrokeMarks(c, net, this._strokeRuns, crossSet);
        for (let q = 0; q < sm.length; q++) marks.push(sm[q]);
      }
      this._markObjs = marks;
    }
    {
      const marks = this._markObjs || [];
      for (let mi = 0; mi < marks.length; mi++) {
        const m = marks[mi];
        if (m.type === 'rect') {
          mb.rectSlab(m.x, m.z, m.len, m.wid, m.along === 'x', m.y, m.slope, m.c[0], m.c[1], m.c[2]);
          mk++;
        } else if (m.type === 'quad') {
          mb.quadFlat(m.pts[0], m.pts[1], m.pts[2], m.pts[3], m.c[0], m.c[1], m.c[2]);
          mk++;
        } else if (m.type === 'tri') {
          mb.triFlat(m.pts[0], m.pts[1], m.pts[2], m.c[0], m.c[1], m.c[2]);
          mk++;
        }
      }
    }

    // ---- 4) 单行道方向箭头（沿用实例化网格）----
    if (rebuildMarks && c.roadDir) {
      const om = this.oneWayMesh;
      const okK = this._oneWayK || (this._oneWayK = { v: 0 });
      const MLow = c.ownedMapList || [];
      for (let q = 0; q < MLow.length; q++) {
        const i = MLow[q];
        const od = c.roadDir[i];
        if (!od || !c.road[i]) continue;
        const x = i % GRID, y = (i / GRID) | 0;
        const yaw = od === 1 ? Math.PI : od === 2 ? Math.PI / 2 : od === 4 ? 0 : -Math.PI / 2;
        const elevLv = elevOf(i);
        const y0 = elevLv ? this.groundY(i) + elevLv * ELEV_H : (c.roadDeck && c.roadDeck[i] > -900 ? c.roadDeck[i] : this.groundY(i));
        if (okK.v >= om.instanceMatrix.count) break;
        d.position.set(wx(x), y0 + ROAD_LIFT + 0.12, wz(y));
        d.rotation.set(0, yaw, 0);
        d.scale.set(1, 1, 1);
        d.updateMatrix();
        om.setMatrixAt(okK.v++, d.matrix);
      }
    }

    // ---- 5) 道路装饰：林荫大道中央绿化带 / 步行街两侧铺装边带 ----
    if (rebuildMarks) {
      const dm = this.roadDecorMesh;
      const dk = this._decorK || (this._decorK = { v: 0 });
      for (let q = 0; q < net.list.length; q++) {
        const i = net.list[q];
        if (isTunCell(i)) continue;
        const lvl = net.disp[i] || net.lvl[i];
        const def = ROAD_DEF[lvl];
        if (!def || (!def.landmark && !def.pedestrian)) continue;
        const x = i % GRID, y = (i / GRID) | 0;
        const px = wx(x), pz = wz(y);
        const w = net.w[i];
        const yc = cellSurfY(c, i) + ROAD_LIFT;
        const kind = net.kind[i];
        let alongX;
        if (kind === KIND.STRAIGHT || kind === KIND.END) alongX = net.axis[i] === 0;
        else alongX = (net.armExists[i * 4 + 1] || net.armExists[i * 4 + 3]) === 1;
        const addStrip = (off, wWide, hgt, rgb) => {
          if (dk.v >= dm.instanceMatrix.count) return;
          d.position.set(px + (alongX ? off : 0), yc + hgt * 0.5, pz + (alongX ? 0 : off));
          d.rotation.set(0, 0, 0);
          d.scale.set(alongX ? CELL : wWide, hgt, alongX ? wWide : CELL);
          d.updateMatrix();
          dm.setMatrixAt(dk.v, d.matrix);
          const c3 = dm.instanceColor.array;
          c3[dk.v * 3] = rgb[0]; c3[dk.v * 3 + 1] = rgb[1]; c3[dk.v * 3 + 2] = rgb[2];
          dk.v++;
        };
        if (def.landmark) addStrip(0, Math.min(1.0, w * 0.18), 0.10, [0.46, 0.62, 0.36]);
        else if (def.pedestrian) {
          addStrip(w * 0.34, w * 0.12, 0.06, [0.80, 0.70, 0.55]);
          addStrip(-w * 0.34, w * 0.12, 0.06, [0.80, 0.70, 0.55]);
        }
      }
    }

    // ---- 6) 写回几何体 ----
    rb.build(this.roadMesh.geometry);
    mb.build(this.laneMarkMesh.geometry);
    if (rebuildMarks) {
      const dm = this.roadDecorMesh;
      const dk2 = this._decorK || (this._decorK = { v: 0 });
      dm.count = dk2.v;
      dm.instanceMatrix.needsUpdate = true;
      dm.instanceColor.needsUpdate = true;
      dk2.v = 0;
      const om = this.oneWayMesh;
      const ok2 = this._oneWayK || (this._oneWayK = { v: 0 });
      om.count = ok2.v;
      om.instanceMatrix.needsUpdate = true;
      ok2.v = 0;
    }
    const pk2 = this._pierK || (this._pierK = { v: 0 });
    this.elevPierMesh.count = pk2.v;
    this.elevPierMesh.instanceMatrix.needsUpdate = true;
    pk2.v = 0;
    const rk2 = this._rampK || (this._rampK = { v: 0 });
    this.elevRampMesh.count = rk2.v;
    this.elevRampMesh.instanceMatrix.needsUpdate = true;
    rk2.v = 0;
    const gk2 = this._railK || (this._railK = { v: 0 });
    this.elevRailMesh.count = gk2.v;
    this.elevRailMesh.instanceMatrix.needsUpdate = true;
    gk2.v = 0;
    this._roadColorMode = trafficView ? 1 : 0;
    this._lastMarkCount = mk;
    // 笔画几何 / 标线采样缓存：每次重建路网都同步刷新（即使这次不重建标线图元）
    this._rebuildStrokes();
  }

  /**
   * 曲线笔画渲染：把每条笔画的采样点（格坐标）生成一条连续的带状网格（ribbon）：
   *   - 每个采样点按切向法线向左右各偏移 路宽/2，得到左右边缘点
   *   - 顶面三角带 + 两侧立面（厚度 = 等级高度）→ 整条弧线是一张连续网格，完全无接缝、无锯齿
   *   - 顶点色按所在格拥堵/视图着色，随交通视图刷新
   */
  _rebuildStrokes() {
    const c = this.city;
    // 清掉旧网格
    for (const o of this._strokeObjs) {
      this.strokeGroup.remove(o.mesh);
      o.mesh.geometry.dispose();
      o.mesh.material.dispose();
    }
    this._strokeObjs = [];
    this._strokeRuns = [];
    const colorAt = (ci, lvl) => this._roadColor(ci, lvl);
    const h = ROAD_LIFT; // 笔画路面顶面贴地，板厚（def.h）不再露出
    // 交叉口格（被路口方块取代）：所有笔画在该格让位，从格边界收口
    const drop = new Set((this._strokeCross || analyzeStrokeNet(c)).map((q) => q.cell));
    for (let si = 0; si < c.roadStrokes.length; si++) {
      const st = c.roadStrokes[si];
      // 几何采样（加密 / 裁剪 / 法线 / 高程）统一走 strokegrid.strokeRuns：标线生成复用同一份结果
      const sgr = strokeRuns(c, st, drop);
      this._strokeRuns[si] = sgr;
      if (!sgr || !sgr.runs.length) continue;
      const lvl = sgr.lvl;
      const hw = sgr.hw;
      for (const run of sgr.runs) {
        const m = run.length;
        if (m < 2) continue;
        const pos = [], nrm = [], col = [], idx = [];
        const right = [], left = [];
        for (let q = 0; q < m; q++) {
          const p = run[q];
          const cx = p.x, cz = p.z;
          const nx = p.nx, nz = p.nz; // 左法线（strokegrid 约定：沿走线向前时 +n 侧为右）
          right.push([cx + nx * hw, cz + nz * hw]);
          left.push([cx - nx * hw, cz - nz * hw]);
          const cc = colorAt(p.ci, lvl);
          const gy2 = p.y + h; // p.y 已含地面/高架高程
          pos.push(left[q][0], gy2, left[q][1], right[q][0], gy2, right[q][1]);
          nrm.push(0, 1, 0, 0, 1, 0);
          col.push(cc[0], cc[1], cc[2], cc[0], cc[1], cc[2]);
        }
        // 顶面索引（每段两个三角形）
        for (let q = 0; q < m - 1; q++) {
          const a = q * 2, b = a + 1, c2 = a + 2, d2 = a + 3;
          idx.push(a, c2, b, b, c2, d2);
        }
        // 侧壁（左、右两侧各一条竖直墙）：逐段生成四边形
        const addWall = (edge, sign) => {
          const base = pos.length / 3;
          for (let q = 0; q < m; q++) {
            const [ex, ez] = edge[q];
            const p = run[q];
            const top = p.y + h;
            // 高架桥面：侧壁向下做成梁高（DECK_T，约 0.3），让桥面看起来是一根梁而不是薄片
            const isElevCell = !!(c.roadElev && c.roadElev[p.ci]);
            const bot = p.y - (isElevCell ? 0.30 : 0.05); // 地面路只埋一点，高架露出梁高
            pos.push(ex, top, ez, ex, bot, ez);
            nrm.push(0, 0.5, 0, 0, -0.2, 0); // 侧壁法线近似（Lambert 下足够）
            const cc = colorAt(p.ci, lvl);
            const dk = 0.82;
            col.push(cc[0] * dk, cc[1] * dk, cc[2] * dk, cc[0] * dk, cc[1] * dk, cc[2] * dk);
          }
          for (let q = 0; q < m - 1; q++) {
            const a = base + q * 2, b = a + 1, c2 = a + 2, d2 = a + 3;
            if (sign > 0) idx.push(a, b, c2, b, d2, c2); else idx.push(a, c2, b, b, c2, d2);
          }
        };
        addWall(left, -1);
        addWall(right, 1);
        // 端头封口（矩形面，每段两端）
        const addCap = (q, flip) => {
          const [lx, lz] = left[q], [rx, rz] = right[q];
          const p = run[q];
          const gyk = p.y;
          const base = pos.length / 3;
          const isElevCap = !!(c.roadElev && c.roadElev[p.ci]);
          const botY = gyk - (isElevCap ? 0.30 : 0);
          pos.push(lx, gyk + h, lz, rx, gyk + h, rz, rx, botY, rz, lx, botY, lz);
          nrm.push(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
          const cc = colorAt(p.ci, lvl);
          for (let t = 0; t < 4; t++) col.push(cc[0], cc[1], cc[2]);
          if (flip) idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
          else idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
        };
        addCap(0, true);
        addCap(m - 1, false);

        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
        geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
        geo.setIndex(idx);
        geo.computeVertexNormals();
        const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.frustumCulled = false;
        mesh.renderOrder = 3;
        this.strokeGroup.add(mesh);
        this._strokeObjs.push({ mesh, st });
      }
    }
  }
  /** 仅更新道路颜色（视图切换 / 拥堵变化），不重建几何：直接改合并网格的顶点色 */
  _recolorRoads() {
    const c = this.city;
    const geo = this.roadMesh.geometry;
    const colAttr = geo && geo.getAttribute && geo.getAttribute('color');
    const prims = this._roadPrims || [];
    if (!colAttr || !prims.length) { this._rebuildRoads(true); return; }
    const carr = colAttr.array;
    const elevOf = (j) => (c.roadElev ? (c.roadElev[j] | 0) : 0);
    for (let q = 0; q < prims.length; q++) {
      const p = prims[q];
      const col = this._roadColor(p.i, p.lvl);
      const eLv = elevOf(p.i);
      const f = (eLv > 0 ? (0.86 - 0.05 * (eLv - 1)) : 1) * (p.curb ? 0.86 : 1);
      const r = col[0] * f, g = col[1] * f, b = col[2] * (eLv > 0 ? f - 0.02 : 1);
      const o0 = p.vStart * 3, o1 = Math.min(carr.length, (p.vStart + p.vc) * 3);
      for (let o = o0; o + 2 < o1; o += 3) { carr[o] = r; carr[o + 1] = g; carr[o + 2] = b; }
    }
    colAttr.needsUpdate = true;
    this._roadColorMode = this._roadMode() === 'traffic' ? 1 : 0;
    if (c.roadStrokes.length) this._rebuildStrokes();
  }
  /** 只更新曲线笔画颜色（交通视图每 6 帧刷新时重建网格，量小可接受） */
  _recolorStrokes() { this._rebuildStrokes(); }

  /**
   * 建筑渲染：按 (分区, 等级, 变体) 选程序化模型，按地块矩形（沿街宽 × 进深）平铺到实例上。
   *   - 地块由 lotSpan(沿街宽) / lotDepth(进深) / lotSide(朝向) 决定，锚点在贴路一排的沿街中点
   *   - 模型本地面板：x∈[-0.5,0.5] 沿街、z∈[-0.5,0.5] 进深、z=-0.5 为临街正面
   *   - 朝向 N（路在北）：正面朝 -z；S：绕 Y 旋转 π；W：正面朝 -x（旋转 π/2）；E：旋转 -π/2
   *   - 颜色：靠实例色做「分区色调 × 明度随机」，白模/专题视图下退为浅灰
   */
  // =====================================================================
  // 轨道（地铁/铁路，路网里的轨道格）与站点线路 的渲染
  // =====================================================================
  /**
   * 轨道渲染：每个轨道格按连通方向铺「道床 + 两根钢轨 + 枕木」。
   *   地铁轨：深紫灰道床 + 紫色轨条（地铁在地下/独立路权，颜色偏紫）
   *   铁路轨：棕灰道床 + 深色钢轨 + 横向枕木 + 碎石感
   */
  _rebuildTracks() {
    const c = this.city;
    // 清理旧对象
    for (const o of this._trackObjs || []) { this.trackGroup.remove(o); if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }
    this._trackObjs = [];
    const d = new THREE.Object3D();
    const mats = this._trackMats || (this._trackMats = {
      bedMetro: new THREE.MeshLambertMaterial({ color: 0x5b4e86 }),
      bedRail: new THREE.MeshLambertMaterial({ color: 0x8a8378 }),
      railMetro: new THREE.MeshLambertMaterial({ color: 0xb7a6f0 }),
      railRail: new THREE.MeshLambertMaterial({ color: 0x3d4046 }),
      tie: new THREE.MeshLambertMaterial({ color: 0x6b6055 }),
    });
    const ML = c.ownedMapList || [];
    const boxCache = {};
    const addBox = (w, h, dep, mat) => {
      const key = w.toFixed(2) + '|' + h.toFixed(2) + '|' + dep.toFixed(2) + '|' + mat.uuid;
      let mesh = boxCache[key];
      if (!mesh) { mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(w, h, dep), mat, Math.max(8, ML.length)); mesh.count = 0; mesh.frustumCulled = false; mesh.receiveShadow = true; this.trackGroup.add(mesh); this._trackObjs.push(mesh); boxCache[key] = mesh; }
      return mesh;
    };
    for (let q = 0; q < ML.length; q++) {
      const i = ML[q];
      const t = c.road[i];
      if (!t || !isTrackRoad(t)) continue;
      const kind = trackKindOf(t);
      const def = ROAD_DEF[t];
      const x = i % GRID, y = (i / GRID) | 0;
      const m = c.trackMask ? (c.trackMask[i] || 0) : (c.roadMask[i] || 0);
      const px = wx(x), pz = wz(y);
      const elev = c.roadElev ? (c.roadElev[i] | 0) : 0;
      const isTun = !elev && c.roadTunnel && c.roadTunnel[i];
      const deckOf = (j) => {
        if (c.roadElev && c.roadElev[j]) return this.groundY(j) + (c.roadElev[j] | 0) * ELEV_H;
        if (c.roadDeck && c.roadDeck[j] > -900) return c.roadDeck[j];
        return this.groundY(j);
      };
      const gy = elev ? this.groundY(i) + elev * ELEV_H : (c.roadDeck && c.roadDeck[i] > -900 ? c.roadDeck[i] : this.groundY(i));
      const W = def.width;
      const bedMat = kind === 'metro' ? mats.bedMetro : mats.bedRail;
      const railMat = kind === 'metro' ? mats.railMetro : mats.railRail;
      const horizontal = (m & 2) || (m & 8) || !(m & 5);
      const vertical = (m & 1) || (m & 4) || !(m & 10);
      const segLen = CELL + 0.04;
      // 道床（比路窄一点，略高于地面）
      const bedH = 0.12;
      // 连续纵坡（与道路一致）：两端高度 = 与邻格的边界中点高度
      const yW = (m & 8) ? deckOf(i - 1) : NaN, yE = (m & 2) ? deckOf(i + 1) : NaN;
      const yN = (m & 1) ? deckOf(i - GRID) : NaN, yS = (m & 4) ? deckOf(i + GRID) : NaN;
      const eL = Number.isFinite(yW) ? (gy + yW) * 0.5 : gy, eR = Number.isFinite(yE) ? (gy + yE) * 0.5 : gy;
      const eU = Number.isFinite(yN) ? (gy + yN) * 0.5 : gy, eD = Number.isFinite(yS) ? (gy + yS) * 0.5 : gy;
      const tiltX = elev ? 0 : Math.atan2(eR - eL, CELL);
      const tiltZ = elev ? 0 : -Math.atan2(eD - eU, CELL);
      const ycH = elev ? gy : (eL + eR) * 0.5, ycV = elev ? gy : (eU + eD) * 0.5;
      if (isTun) continue; // 隧道轨：埋在山体下（洞口外另行衔接）
      if (horizontal) { const b = addBox(segLen, bedH, W * 0.92, bedMat); d.position.set(px, ycH, pz); d.rotation.set(0, 0, tiltX); d.scale.set(1, 1, 1); d.updateMatrix(); if (b.count < b.instanceMatrix.count) b.setMatrixAt(b.count++, d.matrix); }
      if (vertical) { const b = addBox(W * 0.92, bedH, segLen, bedMat); d.position.set(px, ycV, pz); d.rotation.set(tiltZ, 0, 0); d.scale.set(1, 1, 1); d.updateMatrix(); if (b.count < b.instanceMatrix.count) b.setMatrixAt(b.count++, d.matrix); }
      // 两股钢轨（间距 = W * 0.42）
      const gauge = W * 0.24;
      const railH = 0.1, railW = 0.12;
      for (const side of [-1, 1]) {
        if (horizontal) {
          const b = addBox(segLen, railH, railW, railMat);
          d.position.set(px, ycH + bedH, pz + side * gauge); d.rotation.set(0, 0, tiltX); d.scale.set(1, 1, 1); d.updateMatrix();
          if (b.count < b.instanceMatrix.count) b.setMatrixAt(b.count++, d.matrix);
        }
        if (vertical) {
          const b = addBox(railW, railH, segLen, railMat);
          d.position.set(px + side * gauge, ycV + bedH, pz); d.rotation.set(tiltZ, 0, 0); d.scale.set(1, 1, 1); d.updateMatrix();
          if (b.count < b.instanceMatrix.count) b.setMatrixAt(b.count++, d.matrix);
        }
      }
      // 枕木（横向短条）
      if (kind === 'rail' || kind === 'metro') {
        const nTie = horizontal && !vertical ? 3 : (!horizontal && vertical ? 3 : 2);
        for (let k = 0; k < nTie; k++) {
          const off = (k - (nTie - 1) / 2) * (CELL / Math.max(2, nTie));
          if (horizontal) {
            const b = addBox(0.26, 0.06, W * 0.78, mats.tie);
            d.position.set(px + off, ycH + bedH + 0.01, pz); d.rotation.set(0, 0, tiltX); d.scale.set(1, 1, 1); d.updateMatrix();
            if (b.count < b.instanceMatrix.count) b.setMatrixAt(b.count++, d.matrix);
          } else if (vertical) {
            const b = addBox(W * 0.78, 0.06, 0.26, mats.tie);
            d.position.set(px, ycV + bedH + 0.01, pz + off); d.rotation.set(tiltZ, 0, 0); d.scale.set(1, 1, 1); d.updateMatrix();
            if (b.count < b.instanceMatrix.count) b.setMatrixAt(b.count++, d.matrix);
          }
        }
      }
    }
    for (const mesh of this._trackObjs) { mesh.instanceMatrix.needsUpdate = true; mesh.visible = mesh.count > 0; mesh.computeBoundingSphere && mesh.computeBoundingSphere(); }
  }

  /**
   * 隧道洞口渲染：隧道格与普通地面道路格衔接的地方，在普通路一侧放一座「混凝土门框」——
   * 左右两片挡墙 + 上方横梁（类似高速公路隧道口的矩形门洞），并把洞口内的路面/两壁刷成暗色，
   * 让玩家一眼看出「路钻进山里 = 隧道」。隧道格本身不画路面板（由山体覆盖）。
   */
  _rebuildTunnels() {
    const c = this.city;
    if (!this.tunnelGroup) return;
    for (const o of this._tunnelObjs || []) {
      this.tunnelGroup.remove(o);
      o.geometry && o.geometry.dispose && o.geometry.dispose();
      o.material && o.material.dispose && o.material.dispose();
    }
    this._tunnelObjs = [];
    const ML = c.ownedMapList || [];
    if (!c.roadTunnel) return;
    const tun = c.roadTunnel;
    const deckOf = (j) => {
      if (c.roadElev && c.roadElev[j]) return this.groundY(j) + (c.roadElev[j] | 0) * ELEV_H;
      if (c.roadDeck && c.roadDeck[j] > -900) return c.roadDeck[j];
      return this.groundY(j);
    };
    const matWall = new THREE.MeshLambertMaterial({ color: 0xb8bcc3 });
    const matDark = new THREE.MeshBasicMaterial({ color: 0x1a1e24 });
    const matBeam = new THREE.MeshLambertMaterial({ color: 0x9aa1ab });
    const addBox = (mat, w, h, dp, x, y, z, rotY = 0) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, dp), mat);
      m.position.set(x, y, z);
      if (rotY) m.rotation.y = rotY;
      m.castShadow = true;
      this.tunnelGroup.add(m);
      this._tunnelObjs.push(m);
      return m;
    };
    // 面向：dir = 0 北 / 1 东 / 2 南 / 3 西（隧道格相对普通路格的方向）
    for (let q = 0; q < ML.length; q++) {
      const i = ML[q];
      if (!tun[i] || !c.road[i]) continue;
      const x = i % GRID, y = (i / GRID) | 0;
      // 检查四邻：哪边是「非隧道的地面路」→ 该侧就是洞口（从普通路一侧进入隧道）
      const dirs = [[0, -1], [1, 0], [0, 1], [-1, 0]];
      for (let d = 0; d < 4; d++) {
        const nx = x + dirs[d][0], ny = y + dirs[d][1];
        if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) continue;
        const j = ny * GRID + nx;
        if (!c.road[j] || tun[j] || (c.roadElev && c.roadElev[j])) continue; // 邻格不是普通地面路
        const def = ROAD_DEF[c.road[j]] || ROAD_DEF[1];
        const W = Math.max(def.width + 0.9, 2.4);       // 门框外宽（比路面宽一点）
        const thick = 0.5;                               // 门框厚度（沿行进方向）
        const px = wx(nx), pz = wz(ny);
        const gy = deckOf(j);
        const dx = dirs[d][0], dy = dirs[d][1];          // 从普通路格指向隧道格
        const alongX = dx !== 0;
        // 门框（洞门）尺寸：贴合路面宽度的洞门，嵌在隧道格边界处，山体自然盖住上方与两侧
        const openH = 2.0;                               // 洞内净高（仅略高于路面，不做高墙）
        const W2 = def.width + 0.35;                     // 门框净宽（略宽于路面，两侧各露出一根窄立柱）
        // 门框中心：隧道格边界内侧 0.2 格（嵌进山体一点，避免浮在山坡外）
        const bx = px + dx * CELL * 0.5 + dx * 0.2, bz = pz + dy * CELL * 0.5 + dy * 0.2;
        // 左右立柱：沿垂直于行进方向的轴，各偏离 W2/2
        const sideX = alongX ? 0 : 1, sideZ = alongX ? 1 : 0;
        for (const sgn of [-1, 1]) {
          addBox(matWall,
            alongX ? thick : 0.4, openH + 0.3, alongX ? 0.4 : thick,
            bx + sideX * sgn * (W2 * 0.5), gy + (openH + 0.3) * 0.5 - 0.05, bz + sideZ * sgn * (W2 * 0.5));
        }
        // 门楣（洞口顶部横梁）
        addBox(matBeam,
          alongX ? thick + 0.08 : W2 + 0.4, 0.34, alongX ? W2 + 0.4 : thick + 0.08,
          bx, gy + openH + 0.12, bz);
        // 洞内暗面（在隧道一侧贴一块深色面，表现“洞内是黑的”；尺寸比门框略小，像洞口）
        addBox(matDark,
          alongX ? 0.05 : def.width * 0.9, openH - 0.3, alongX ? def.width * 0.9 : 0.05,
          bx + dx * 0.16, gy + (openH - 0.3) * 0.5, bz + dy * 0.16);
      }
    }
  }

  /**
   * 站点线路渲染：沿线路经过的轨道/道路格画一条高亮的线路色带（地铁粉紫 / 铁路蓝 / 公交橙），
   * 色带悬在路面上方、中间有白色虚线，站点位置放圆环 + 立柱标记，远看也能一眼认出线路走向。
   */
  _rebuildRoutes() {
    const c = this.city;
    if (!this.routeGroup) return;
    for (const o of this._routeObjs || []) {
      this.routeGroup.remove(o);
      o.geometry && o.geometry.dispose && o.geometry.dispose();
      o.material && o.material.dispose && o.material.dispose();
    }
    this._routeObjs = [];
    if (!(c.routes || []).length) return;
    const COL = { metro: 0xd946ef, rail: 0x3b82f6, bus: 0xf59f00 };
    const geo = new THREE.BoxGeometry(1, 1, 1);
    for (const r of c.routes) {
      if (!r.cells || r.cells.length < 2) continue;
      const col = new THREE.Color(COL[r.type] || 0x3b82f6);
      // 每格放一小段色带：按相邻格方向决定横/竖，形成连续的线路带
      const stripMat = new THREE.MeshBasicMaterial({ color: col, transparent: false, depthWrite: false });
      stripMat.renderOrder = 11;
      const strips = new THREE.InstancedMesh(geo, stripMat, r.cells.length);
      strips.count = 0; strips.frustumCulled = false; strips.renderOrder = 11;
      const d = new THREE.Object3D();
      const setOf = new Set(r.cells.map(([x, y]) => y * GRID + x));
      for (let k = 0; k < r.cells.length; k++) {
        const [x, y] = r.cells[k];
        const i = y * GRID + x;
        const gy = (c.roadElev && c.roadElev[i]) ? this.groundY(i) + (c.roadElev[i] | 0) * ELEV_H : (c.roadDeck && c.roadDeck[i] > -900 ? c.roadDeck[i] : this.groundY(i));
        // 邻接方向：横向 / 竖向 / 拐角（横竖都放）
        const hasH = setOf.has(i + 1) || setOf.has(i - 1);
        const hasV = setOf.has(i + GRID) || setOf.has(i - GRID);
        const H = 0.34, yBase = gy + 0.34;
        const put = (w, dep) => {
          if (strips.count >= r.cells.length) return;
          d.position.set(wx(x), yBase, wz(y));
          d.rotation.set(0, 0, 0);
          d.scale.set(w, 0.1, dep);
          d.updateMatrix();
          strips.setMatrixAt(strips.count++, d.matrix);
        };
        if (hasH || !hasV) put(CELL + 0.06, 0.6);
        if (hasV) put(0.6, CELL + 0.06);
        // 拐角/独立格补一个中心小片，避免转弯处缺口
        if (hasH && hasV) put(0.6, 0.6);
      }
      strips.instanceMatrix.needsUpdate = true;
      this.routeGroup.add(strips);
      this._routeObjs.push(strips);
      // 中线白虚线：细白条，每格中点一段
      const dashMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false });
      for (let k = 0; k < r.cells.length; k++) {
        const [x, y] = r.cells[k];
        const i = y * GRID + x;
        const gy = ((c.roadElev && c.roadElev[i]) ? this.groundY(i) + (c.roadElev[i] | 0) * ELEV_H : (c.roadDeck && c.roadDeck[i] > -900 ? c.roadDeck[i] : this.groundY(i))) + 0.42;
        const hasH = setOf.has(i + 1) || setOf.has(i - 1);
        const m = new THREE.Mesh(geo, dashMat);
        m.position.set(wx(x), gy, wz(y));
        m.scale.set(hasH ? 1.6 : 0.14, 0.06, hasH ? 0.14 : 1.6);
        m.renderOrder = 12;
        this.routeGroup.add(m);
        this._routeObjs.push(m);
      }
      // 站点圆环 + 立柱
      for (const [sx, sy] of r.stops || []) {
        const gy = this.groundY(sy * GRID + sx);
        const ring = new THREE.Mesh(new THREE.RingGeometry(1.5, 2.2, 24), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false }));
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(wx(sx), gy + 0.5, wz(sy));
        ring.renderOrder = 13;
        this.routeGroup.add(ring);
        this._routeObjs.push(ring);
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 3.4, 8), new THREE.MeshBasicMaterial({ color: col }));
        pole.position.set(wx(sx), gy + 2.0, wz(sy));
        this.routeGroup.add(pole);
        this._routeObjs.push(pole);
        const cap = new THREE.Mesh(new THREE.SphereGeometry(0.34, 10, 8), new THREE.MeshBasicMaterial({ color: col }));
        cap.position.set(wx(sx), gy + 3.8, wz(sy));
        this.routeGroup.add(cap);
        this._routeObjs.push(cap);
      }
    }
  }

  _rebuildBuildings() {
    const c = this.city;
    const d = new THREE.Object3D();
    const counts = {};
    for (const k of this._bldOrder) counts[k] = 0;
    // 施工动画：重建时记录每个实例的锚点/楼高/底面位置，下一帧据此算施工进度
    const inst = this._bldInst;
    inst.length = 0;
    const grow = this._grow;
    const seen = this._growSeen || (this._growSeen = new Set());
    seen.clear();
    const now = this._time;
    // 分区基色乘子（白模里的轻微色调区分：住宅暖白 / 商业冷白 / 工业灰黄）
    const zTint = { 1: [1.0, 0.985, 0.955], 2: [0.955, 0.975, 1.0], 3: [1.0, 0.985, 0.93] };
    const bldMeshes = this.bldMeshes;
    const bldLodMeshes = this.bldLodMeshes;
    // 先统计每个模型需要多少实例 → 不足则扩容（大城：每模型可扩到数万，不再被初始 130 截断）
    const need = {};
    for (const k of this._bldOrder) need[k] = 0;
    const ZL = c.ownedZoneList || [];
    for (let q = 0; q < ZL.length; q++) {
      const a = ZL[q];
      const lv = c.bldLvl[a];
      if (lv === 0) continue;
      const z = c.zone[a];
      const zk = z === Z_R ? 'R' : z === Z_C ? 'C' : 'I';
      const lvc = Math.min(lv, MAX_LV);
      let list = BLD_VARIANTS[zk + lvc];
      if (!list || !list.length) list = BLD_VARIANTS[zk + 1];
      const style = c.bldStyle[a] || 0;
      const key = list[style % list.length];
      if (bldMeshes[key]) need[key]++;
    }
    for (const key of this._bldOrder) {
      if (need[key] > bldMeshes[key].userData.cap) this._growBldMesh(key, need[key]);
    }
    // 第一遍：重置所有实例计数
    for (const k of this._bldOrder) { bldMeshes[k].count = 0; if (bldLodMeshes[k]) bldLodMeshes[k].count = 0; }
    let total = 0;
    for (let q = 0; q < ZL.length; q++) {
      const a = ZL[q];
      const lv = c.bldLvl[a];
      if (lv === 0) continue;
      const z = c.zone[a];
      const zk = z === Z_R ? 'R' : z === Z_C ? 'C' : 'I';
      const lvc = Math.min(lv, MAX_LV);
      let list = BLD_VARIANTS[zk + lvc];
      if (!list || !list.length) list = BLD_VARIANTS[zk + 1];
      const style = c.bldStyle[a] || 0;
      const key = list[style % list.length];
      const mesh = bldMeshes[key];
      if (!mesh) continue;
      const k = counts[key];
      // 地块矩形（分区格）：lotSpan=矩形宽 w，lotDepth=矩形高 h；沿街宽 a / 进深 d 由朝向推导
      const w = c.lotSpan[a] || 2, h = c.lotDepth[a] || 2;
      const side = c.lotSide[a] || 78;
      const x0 = c.lotX0[a], y0 = c.lotY0[a];
      const alongX = side === 78 || side === 83;
      const aW = alongX ? w : h;   // 沿街宽 a（分区格）
      const aD = alongX ? h : w;   // 进深 d（分区格）
      // 地块中心世界坐标（分区格中心坐标系）
      const cx = ((x0 + w / 2) - ZGRID / 2) * ZCELL;
      const cz = ((y0 + h / 2) - ZGRID / 2) * ZCELL;
      // 朝向：模型正面朝 -z。N→0；S→π；W→π/2；E→-π/2
      let rotY = 0;
      if (side === 83) rotY = Math.PI;
      else if (side === 87) rotY = Math.PI / 2;
      else if (side === 69) rotY = -Math.PI / 2;
      // 模型本地面板：x 沿街（aw）、z 进深（ad）；模型缩放 = 世界尺寸（分区格 × ZCELL）
      const sx = aW, sz = aD;
      // 地面高度取地块中心处（分区格坐标 → 模拟格坐标）
      const gyBld = this.groundYF((x0 + w / 2 - 0.5) / ZSUB, (y0 + h / 2 - 0.5) / ZSUB) + 0.05;
      d.position.set(cx, gyBld, cz);
      d.rotation.set(0, rotY, 0);
      d.scale.set(sx * ZCELL * 0.98, 1, sz * ZCELL * 0.98);
      d.updateMatrix();
      mesh.setMatrixAt(k, d.matrix);
      const H = bldModelTop(key);
      // 施工动画状态：锚点首次出现 / 等级（或模型）变化时启动；升级从旧高度继续往上长
      let g = grow.get(a);
      const floors = growFloors(H);
      const age = c.bldAge[a] || 0;
      const rebuilt = !!g && age + 0.05 < g.age && g.lv === lv && g.key === key; // 同一造型拆旧建新
      if (!g || g.lv !== lv || g.key !== key || rebuilt) {
        let from = 0;
        // 升级（等级/造型变了）：从旧楼已建到的高度接着往上长，而不是从地基重来
        if (g && !rebuilt && this._skipGrow !== true) {
          const prevFrac = g.dur > 0 ? Math.min(1, Math.max(0, (now - g.t0) / g.dur)) : 1;
          from = Math.min(0.86, (g.H * (g.from + (1 - g.from) * prevFrac)) / H);
        }
        g = { lv, key, t0: this._skipGrow ? -1e9 : now, dur: growDuration(floors), floors, H, from, age };
        grow.set(a, g);
      } else {
        g.age = age;
      }
      seen.add(a);
      inst.push({
        anchor: a, key, idx: k, x: cx, z: cz, y0: gyBld, rotY, H, g,
        sx: sx * ZCELL * 0.98, sz: sz * ZCELL * 0.98,
        yaw: ((a * 2654435761) >>> 0) % 628 / 100, phase: ((a * 40503) % 100) / 15,
      });
      // 实例色：让每栋楼在模型自身顶点色的基础上带一点分区/个体差异
      const tint = (style % 5) * 0.018;
      const baseCol = 0.95 + tint;
      const zt = zTint[z] || [1, 1, 1];
      const r3 = baseCol * zt[0], g3 = baseCol * zt[1], b3 = baseCol * zt[2];
      const lodMesh = bldLodMeshes && bldLodMeshes[key];
      if (lodMesh) {
        lodMesh.setMatrixAt(k, d.matrix);
        lodMesh.instanceColor.array[k * 3] = r3; lodMesh.instanceColor.array[k * 3 + 1] = g3; lodMesh.instanceColor.array[k * 3 + 2] = b3;
        lodMesh.userData.base[k * 3] = r3; lodMesh.userData.base[k * 3 + 1] = g3; lodMesh.userData.base[k * 3 + 2] = b3;
      }
      const colors = mesh.instanceColor.array;
      colors[k * 3] = r3; colors[k * 3 + 1] = g3; colors[k * 3 + 2] = b3;
      const bb = mesh.userData.base;
      bb[k * 3] = r3; bb[k * 3 + 1] = g3; bb[k * 3 + 2] = b3;
      counts[key] = k + 1;
      total++;
    }
    for (const key of this._bldOrder) {
      const mesh = bldMeshes[key];
      mesh.count = counts[key];
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
      const lodMesh = bldLodMeshes && bldLodMeshes[key];
      if (lodMesh) {
        lodMesh.count = counts[key];
        lodMesh.instanceMatrix.needsUpdate = true;
        // LOD 网格也写 instanceColor/base（上面逐栋写），这里只需标脏
        lodMesh.instanceColor.needsUpdate = true;
      }
    }
    this._bldTotal = total;
    // 清理已拆除 / 已被合并的锚点
    for (const a of [...grow.keys()]) if (!seen.has(a)) grow.delete(a);
    this._applyViewTint();
    this._updateGrow();
    this._applyBldLod();
  }

  // =====================================================================
  // 施工生长动画：楼体一层层往上长 + 顶部塔吊作业
  // =====================================================================
  /** 塔吊 8 个部件各一个 InstancedMesh（基础/塔身/起重臂/平衡臂+配重+塔帽/驾驶室/小车/吊索/吊钩） */
  _initCranes() {
    const parts = buildCraneParts();
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const cap = 20;
    this.craneMeshes = {};
    this._craneCap = cap;
    for (const k of Object.keys(parts)) {
      const mesh = new THREE.InstancedMesh(parts[k], mat, cap);
      mesh.count = 0;
      mesh.castShadow = true;
      mesh.receiveShadow = false;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      this.craneMeshes[k] = mesh;
    }
    // 楼板（施工中的楼层顶板）
    const slabGeo = new THREE.BoxGeometry(1, 1, 1);
    const slabMat = new THREE.MeshLambertMaterial({ color: 0xc9ccd2 });
    const slab = new THREE.InstancedMesh(slabGeo, slabMat, 140);
    slab.count = 0;
    slab.castShadow = false;
    slab.receiveShadow = false;
    slab.frustumCulled = false;
    this.scene.add(slab);
    this.slabMesh = slab;
    this._craneDummy = new THREE.Object3D();
  }

  /**
   * 每帧更新施工动画：
   *   1) 每栋楼按「层」台阶式长高 → 写实例属性 aGrow（着色器裁掉未完工部分）
   *   2) 正在施工的楼顶上放一块楼板（让“正在盖的这层”有个清晰的水平面）
   *   3) 每栋正在施工的楼配一台塔吊：塔身随楼长高、起重臂慢转、小车沿臂往复、吊钩吊着钢梁
   */
  _updateGrow() {
    const now = this._time;
    const inst = this._bldInst;
    const dummy = this._craneDummy;
    const c = this._craneCap;
    const counts = { base: 0, mast: 0, jib: 0, counter: 0, cab: 0, trolley: 0, cable: 0, hook: 0 };
    let slabN = 0;
    let active = 0;
    const dirty = this._growDirty || (this._growDirty = new Set());
    dirty.clear();
    const act = this._growAct || (this._growAct = []);
    act.length = 0;
    for (let n = 0; n < inst.length; n++) {
      const it = inst[n];
      const g = it.g;
      const mesh = this.bldMeshes[it.key];
      if (!mesh) continue;
      const attr = mesh.geometry.getAttribute('aGrow');
      if (!attr) continue;
      const p = g && g.dur > 0 ? Math.max(0, Math.min(1, (now - g.t0) / g.dur)) : 1;
      let capLocal = 1e6;
      if (p < 1) {
        // 从旧高度（升级时）继续往上长；按“楼层”台阶推进，每层先停顿再升高
        const q = g.from + (1 - g.from) * p;
        const fl = g.floors;
        const f = Math.min(fl, Math.floor(q * fl));
        const sub = q * fl - f;
        const built = (f + (sub > 0.34 ? easeStep((sub - 0.34) / 0.66) : 0)) / fl;
        const frac = Math.min(1, Math.max(0.02, built));
        capLocal = frac * g.H;
        active++;
        // 楼板：只在已盖起一点之后显示，放在当前施工层的顶面
        if (capLocal > 0.5 && slabN < this.slabMesh.instanceMatrix.count) {
          dummy.position.set(it.x, it.y0 + capLocal + 0.04, it.z);
          dummy.rotation.set(0, it.rotY, 0);
          dummy.scale.set(it.sx * 0.62, 0.28, it.sz * 0.62);
          dummy.updateMatrix();
          this.slabMesh.setMatrixAt(slabN++, dummy.matrix);
        }
        // 塔吊候选：2 级以上的楼才有塔吊（小房子不用塔吊，避免满屏都是）
        if (g.lv >= 2 && frac * g.H > 1.0) act.push({ it, p, frac });
      }
      if (attr.array[it.idx] !== capLocal) {
        attr.array[it.idx] = capLocal;
        dirty.add(it.key);
        // LOD 网格也要同步施工高度（两套几何的 aGrow 各自独立）
        const lm = this.bldLodMeshes && this.bldLodMeshes[it.key];
        if (lm) {
          const la = lm.geometry.getAttribute('aGrow');
          if (la && la.array[it.idx] !== capLocal) la.array[it.idx] = capLocal;
          dirty.add(it.key + '\u0000lod');
        }
      }
    }
    // 塔吊按楼高排序，只给最高的 c 栋配塔吊（避免密集小楼上一堆塔吊互相穿插）
    act.sort((a, b) => b.it.H - a.it.H);
    for (let i = 0; i < act.length && i < c; i++) {
      this._placeCrane(act[i].it, act[i].frac, Math.min(1, act[i].p * 1.2), counts);
    }
    for (const key of dirty) {
      const lod = key.endsWith('\u0000lod');
      const kk = lod ? key.slice(0, -4) : key;
      const m = lod ? (this.bldLodMeshes && this.bldLodMeshes[kk]) : this.bldMeshes[kk];
      const a = m && m.geometry && m.geometry.getAttribute('aGrow');
      if (a) a.needsUpdate = true;
    }
    for (const k of Object.keys(this.craneMeshes)) {
      const m = this.craneMeshes[k];
      m.count = Math.min(c, counts[k]);
      if (m.count > 0) m.instanceMatrix.needsUpdate = true;
    }
    this.slabMesh.count = slabN;
    if (slabN > 0) this.slabMesh.instanceMatrix.needsUpdate = true;
    this._growShown = active;
  }


  /**
   * 放一台塔吊：立在楼房地块外角，**塔身从地面起立**（底部混凝土基础落地），随楼长高；
   * 起重臂固定朝向楼房中心（不再绕塔顶旋转），小车沿臂在楼顶范围内往复、吊索吊着钢梁取料。
   * 顶部比例压小：平衡臂是固定短臂（3.2），塔帽只 0.9 高，驾驶室 0.42 宽。
   */
  _placeCrane(it, frac, growP, counts) {
    const cap = this._craneCap;
    if (counts.mast >= cap) return;
    const d = this._craneDummy;
    const m = this.craneMeshes;
    const t = this._time;
    const H = it.H;
    // 塔吊在楼房外角：本地 (0.5*sx+0.9, 0.5*sz+0.8) 绕 rotY 旋转到世界
    const cs = Math.cos(it.rotY), sn = Math.sin(it.rotY);
    const lx = it.sx * 0.5 + 0.9, lz = it.sz * 0.5 + 0.8;
    const px = it.x + lx * cs + lz * sn;
    const pz = it.z - lx * sn + lz * cs;
    // 塔吊落脚点地面高度：基础从地面起，不再悬空
    const gy = this.groundYF(px / CELL + GRID / 2 - 0.5, pz / CELL + GRID / 2 - 0.5);
    // 基础（固定尺寸）：底面贴地
    d.position.set(px, gy, pz);
    d.rotation.set(0, 0, 0);
    d.scale.set(1, 1, 1);
    d.updateMatrix();
    m.base.setMatrixAt(counts.base++, d.matrix);
    // 塔顶高度：从地面起立到楼顶施工面之上 3.2（塔吊始终高过正在盖的楼）
    const mastTop = gy + Math.max(6.5, frac * H + 3.2);
    const mastH = mastTop - gy;
    // 塔身几何本地 y∈[0,1]（底在 0）：缩放 mastH 后占 [posY, posY+mastH]，
    // 所以 position.y 必须放在“底端”而不是中点，否则整根塔身会悬在离地一半的高度上
    d.position.set(px, gy + 0.04, pz);
    d.rotation.set(0, 0, 0);
    d.scale.set(1, mastH, 1);
    d.updateMatrix();
    m.mast.setMatrixAt(counts.mast++, d.matrix);
    // 起重臂固定朝向：从塔吊位置指向楼房中心
    const dxc = it.x - px, dzc = it.z - pz;
    const dist = Math.hypot(dxc, dzc) || 1;
    const yaw = Math.atan2(-dzc, dxc);
    // 臂长：够得着楼顶中心并略有富余
    const armL = Math.max(7.5, Math.min(22, dist * 1.3 + 1.0 + H * 0.05));
    // 起重臂（在塔顶，略高一点挂在小车下方）
    d.position.set(px, mastTop + 0.02, pz);
    d.rotation.set(0, yaw, 0);
    d.scale.set(armL, 1, 1);
    d.updateMatrix();
    m.jib.setMatrixAt(counts.jib++, d.matrix);
    // 平衡臂 + 配重 + 塔帽（固定尺寸：本地 +x 朝起重臂方向，故同一 yaw、不缩放）
    d.position.set(px, mastTop + 0.02, pz);
    d.rotation.set(0, yaw, 0);
    d.scale.set(1, 1, 1);
    d.updateMatrix();
    m.counter.setMatrixAt(counts.counter++, d.matrix);
    // 驾驶室：贴在塔顶侧面（朝起重臂方向一侧）
    const cabX = px + Math.cos(yaw) * 0.55, cabZ = pz - Math.sin(yaw) * 0.55;
    d.position.set(cabX, mastTop - 0.55, cabZ);
    d.rotation.set(0, yaw, 0);
    d.scale.set(1, 1, 1);
    d.updateMatrix();
    m.cab.setMatrixAt(counts.cab++, d.matrix);
    // 小车：沿臂在楼顶范围内往复（0.55~1.0 × 塔吊到楼中心距离）
    const tr = 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(t * 0.6 + it.phase * 1.7));
    const armD = Math.min(armL - 0.5, dist * tr);
    const tx = px + Math.cos(yaw) * armD;
    const tz = pz - Math.sin(yaw) * armD;
    const armY = mastTop - 0.04;
    d.position.set(tx, armY, tz);
    d.rotation.set(0, yaw, 0);
    d.scale.set(1, 1, 1);
    d.updateMatrix();
    m.trolley.setMatrixAt(counts.trolley++, d.matrix);
    // 吊钩：悬在楼顶施工面附近（略高于当前楼面）
    const bldTop = it.y0 + Math.max(0.4, frac * H);
    const hookY = Math.max(gy + 1.6, Math.min(bldTop + 0.5, armY - 1.4));
    const rope = Math.max(0.8, armY - hookY);
    d.position.set(tx, armY - 0.08, tz);
    d.rotation.set(0, 0, 0);
    d.scale.set(1, rope, 1);
    d.updateMatrix();
    m.cable.setMatrixAt(counts.cable++, d.matrix);
    // 吊钩 + 钢梁
    d.position.set(tx, hookY, tz);
    d.rotation.set(0, yaw, 0);
    d.scale.set(1, 1, 1);
    d.updateMatrix();
    m.hook.setMatrixAt(counts.hook++, d.matrix);
  }

  /** 「未接路」警告牌的底座描边材质（共享，懒创建） */
  _facWarnBarMat() {
    if (this._facWarnBarMatCache) return this._facWarnBarMatCache;
    this._facWarnBarMatCache = new THREE.MeshBasicMaterial({ color: 0xd93a3a, transparent: true, opacity: 0.9, depthWrite: false });
    return this._facWarnBarMatCache;
  }

  /** 「未接路」警告牌贴图材质（canvas：红底白字圆角牌），懒创建并缓存 */
  _facWarnMat() {
    if (this._facWarnMatCache) return this._facWarnMatCache;
    const cv = document.createElement('canvas');
    cv.width = 256; cv.height = 72;
    const ctx = cv.getContext('2d');
    const r = 16, x0 = 4, y0 = 4, x1 = 252, y1 = 68;
    ctx.fillStyle = 'rgba(120, 22, 22, 0.94)';
    ctx.beginPath();
    ctx.moveTo(x0 + r, y0); ctx.lineTo(x1 - r, y0); ctx.quadraticCurveTo(x1, y0, x1, y0 + r);
    ctx.lineTo(x1, y1 - r); ctx.quadraticCurveTo(x1, y1, x1 - r, y1);
    ctx.lineTo(x0 + r, y1); ctx.quadraticCurveTo(x0, y1, x0, y1 - r);
    ctx.lineTo(x0, y0 + r); ctx.quadraticCurveTo(x0, y0, x0 + r, y0); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#ff6b6b'; ctx.lineWidth = 4; ctx.stroke();
    ctx.fillStyle = '#fff3f3';
    ctx.font = 'bold 30px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('未接路 · 不工作', 128, 37);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false });
    this._facWarnMatCache = mat;
    return mat;
  }

  _rebuildFacilities() {
    // 先把旧实例按坐标留档再摘掉旧组；旧组里未被复用的模型/自建几何在此释放（缓存几何不释放）
    const oldByKey = this._facOld || (this._facOld = new Map());
    oldByKey.clear();
    for (const fm of this.facMeshes) oldByKey.set(fm.x + ',' + fm.y, fm);
    for (const fm of this.facMeshes) this.facGroup.remove(fm.group);
    this.facMeshes = [];
    const c = this.city;
    const now = this._time || 0;
    const seen = this._facSeen || (this._facSeen = new Set());
    seen.clear();
    for (const f of c.facilities) {
      const def = FAC_DEF[f.type];
      if (!def) continue;
      const lv = Math.max(1, Math.min(FAC_MAX_LV, facLvOf(f)));
      const st = facStat(def, lv);
      const key = f.x + ',' + f.y;
      seen.add(key);
      const g = new THREE.Group();
      const cx = (f.x + (def.size - 1) / 2 - HALF + 0.5) * CELL;
      const cz = (f.y + (def.size - 1) / 2 - HALF + 0.5) * CELL;
      const gyF = this.groundYF(f.x + (def.size - 1) / 2, f.y + (def.size - 1) / 2);
      g.position.set(cx, gyF, cz);
      // ---- 程序化设施模型（按 设施 key × 等级 取合并几何）----
      const geo = getFacilityGeometry(def.key, lv);
      const top = facilityModelTop(def.key, lv);
      let model = null;
      const old = oldByKey.get(key);
      if (old && old.model && old.geoKey === def.key + '@' + lv) {
        // 同型同等级：复用旧模型（含已有的 aGrow 进度）
        model = old.model;
        g.add(model);
      } else if (geo) {
        // 克隆一份几何以承载本实例的 aGrow 属性（每个设施独立的施工高度），并清掉旧几何
        const gg = geo.clone();
        gg.setAttribute('aGrow', new THREE.InstancedBufferAttribute(new Float32Array([1e6]), 1));
        model = new THREE.Mesh(gg, this._facMat);
        model.customDepthMaterial = this._facDepth;
        model.castShadow = true;
        model.receiveShadow = true;
        model.position.set(0, 0, 0);
        model.userData.grow = gg.attributes.aGrow;
        model.geometry.userData.own = true; // 自建（可释放）；缓存的共享几何没有这个标记
        g.add(model);
      }
      if (old && old.model && old.model !== model && old.model.geometry && old.model.geometry.userData.own) {
        old.model.geometry.dispose();
      }
      // ---- 施工生长动画：新建从 0 长到 top；升级/扩建从旧等级高度接着往上长 ----
      let anim = this._facAnim.get(key);
      const prev = anim ? anim.lv : 0;
      if (!anim || prev !== lv || (anim.top && anim.top !== top)) {
        let from = 0;
        if (anim && prev !== lv && this._skipGrow !== true) {
          const p = anim.dur > 0 ? Math.min(1, Math.max(0, (now - anim.t0) / anim.dur)) : 1;
          const already = anim.from + (1 - anim.from) * p;
          from = Math.min(0.72, (anim.top * already) / Math.max(1, top));
        }
        const floors = Math.max(2, Math.min(12, Math.round(top / 2.4)));
        const dur = Math.max(1.2, Math.min(4.0, 0.9 + floors * 0.26));
        anim = { lv, t0: this._skipGrow ? -1e9 : now, dur, floors, from, top };
        this._facAnim.set(key, anim);
      }
      if (model) {
        this._applyFacGrow(model, anim, now);
      }
      // ---- 覆盖范围环（仅悬停 / 专题视图时显示，由 _syncFacRings 控制）----
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(Math.max(1, st.radius * CELL - 0.55), st.radius * CELL, 72),
        new THREE.MeshBasicMaterial({ color: def.accent, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(0, 0.42, 0); // 相对设施组（组已抬到地面）
      ring.visible = false;
      ring.renderOrder = 4;
      g.add(ring);
      // ---- 选中 / 悬停底座高亮（角标环，不遮挡模型）----
      const selW = def.size * CELL + 0.6;
      const sel = new THREE.Group();
      const selMat = new THREE.MeshBasicMaterial({ color: 0x3ddc84, transparent: true, opacity: 0.85, depthWrite: false });
      const barT = 0.22, hgt = 0.34;
      for (const [bx, bz, bw, bd] of [[0, -selW / 2, selW, barT], [0, selW / 2, selW, barT], [-selW / 2, 0, barT, selW], [selW / 2, 0, barT, selW]]) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(bw, hgt, bd), selMat);
        m.position.set(bx, 0.32, bz);
        m.renderOrder = 6;
        sel.add(m);
      }
      sel.visible = false;
      g.add(sel);
      // ---- 未接路警告牌（设施占地外圈没有可通行地面道路 → 不工作：红色「未接路」标牌 + 占地底座描红）----
      const connected = facilityConnected(c, f);
      let warn = null;
      if (!connected) {
        warn = new THREE.Group();
        const wW = def.size * CELL + 0.5, wT = 0.26, wH = 0.35;
        const wMat = this._facWarnBarMat();
        for (const [bx, bz, bw, bd] of [[0, -wW / 2, wW, wT], [0, wW / 2, wW, wT], [-wW / 2, 0, wT, wW], [wW / 2, 0, wT, wW]]) {
          const m = new THREE.Mesh(new THREE.BoxGeometry(bw, wH, bd), wMat);
          m.position.set(bx, 0.30, bz);
          m.renderOrder = 6;
          warn.add(m);
        }
        const spr = new THREE.Sprite(this._facWarnMat());
        spr.position.set(0, Math.max(2.6, top + 1.6), 0);
        spr.scale.set(3.4, 0.95, 1);
        spr.renderOrder = 12;
        warn.add(spr);
        g.add(warn);
      }
      this.facGroup.add(g);
      this.facMeshes.push({ group: g, ring, sel, warn, connected, model, anim, x: f.x, y: f.y, s: def.size, type: f.type, lv, cx, cz, top, def, geoKey: def.key + '@' + lv });
    }
    // 释放未被复用的旧模型（已拆除 / 已升级换型）与旧 ring / 高亮几何
    const liveModels = new Set(this.facMeshes.map((m) => m.model).filter(Boolean));
    for (const [k, fm] of oldByKey) {
      if (fm.model && !liveModels.has(fm.model) && fm.model.geometry && fm.model.geometry.userData.own) fm.model.geometry.dispose();
      if (fm.ring && fm.ring.geometry) fm.ring.geometry.dispose();
      if (fm.sel) for (const ch of fm.sel.children) { ch.geometry && ch.geometry.dispose(); }
      if (fm.warn) for (const ch of fm.warn.children) { if (ch.geometry) ch.geometry.dispose(); }
    }
    // 清理已拆除设施的动画记录
    for (const k of [...this._facAnim.keys()]) if (!seen.has(k)) this._facAnim.delete(k);
    this.facAnimActive = true; // 触发下一帧重新检查生长动画
    this._syncFacSel();
  }

  /** 立即重建设施层（升级 / 新建后用：不跳过生长动画，从旧高度继续往上长 / 从 0 长起） */
  refreshFacilities() {
    this._skipGrow = false;
    this._lastFacSig = '';
    this._rebuildFacilities();
    this._syncFacRings();
  }

  /** 按动画进度设置某设施模型的施工高度（aGrow） */
  _applyFacGrow(model, anim, now) {
    const p = anim.dur > 0 ? Math.min(1, Math.max(0, (now - anim.t0) / anim.dur)) : 1;
    // p<=0：新建从 0 起、升级保留旧等级高度（from）；p>=1：解除裁剪
    const h = p >= 1 ? 1e6 : anim.top * (anim.from + (1 - anim.from) * this._easeFac(p, anim.floors));
    const attr = model.userData.grow;
    if (attr) { attr.array[0] = h; attr.needsUpdate = true; }
    return p;
  }

  /** 设施施工缓动：呈台阶状一层层往上长（每层先停一下再升，h≤0 无台阶） */
  _easeFac(p, floors) {
    const fl = Math.max(1, floors | 0);
    const f = p * fl;
    const k = Math.floor(f);
    const sub = f - k;
    const HOLD = 0.34;
    const built = sub > HOLD ? k + ((sub - HOLD) / (1 - HOLD)) ** 2 * (3 - 2 * ((sub - HOLD) / (1 - HOLD))) : k;
    return Math.min(1, Math.max(0, built / fl));
  }

  /** 每帧推进设施施工生长动画（有进行中的动画时才更新 aGrow） */
  _updateFacGrow() {
    if (!this.facAnimActive || !this.facMeshes || !this.facMeshes.length) return;
    const now = this._time || 0;
    let active = 0;
    for (let k = 0; k < this.facMeshes.length; k++) {
      const fm = this.facMeshes[k];
      const a = fm.anim;
      if (!a || !fm.model) continue;
      const done = a.top <= 0 || (a.dur > 0 && now - a.t0 > a.dur + 0.05);
      if (done) {
        const attr = fm.model.userData.grow;
        if (attr && attr.array[0] < 1e5) { attr.array[0] = 1e6; attr.needsUpdate = true; }
        continue;
      }
      active++;
      this._applyFacGrow(fm.model, a, now);
    }
    this.facAnimActive = active > 0;
  }

  /** 设置选中设施（高亮底座环 + 上方标记）：cell 为设施任意一格，null 清除 */
  setFacilitySelected(cell) {
    const c = this.city;
    const idx = cell >= 0 ? c.facIdx[cell] : -1;
    const f = idx >= 0 ? c.facilities[idx] : null;
    this._facSel = f ? { x: f.x, y: f.y } : null;
    this._syncFacSel();
  }

  _syncFacSel() {
    if (!this.facMeshes) return;
    const s = this._facSel;
    for (const fm of this.facMeshes) {
      const on = !!s && fm.x === s.x && fm.y === s.y;
      if (fm.sel) fm.sel.visible = on;
    }
  }

  /**
   * 重算热力图纹理：按 views.js 里的 sample(city, i, out) 逐格写 RGBA。
   * sample 返回 null 的格子透明（露出地面 / 道路 / 建筑）。
   */
  _rebuildOverlay() {
    const def = this._viewDef;
    const data = this._viewData;
    const c = this.city;
    const tmp = this._ovOut || (this._ovOut = new Float32Array(4));
    if (!def || !def.sample) { this.viewOverlay.visible = false; return; }
    data.fill(0);
    const ML = c.ownedMapList || [];
    for (let q = 0; q < ML.length; q++) {
      const i = ML[q];
      const r = def.sample(c, i, tmp);
      const o = i * 4;
      if (!r) { data[o] = 0; data[o + 1] = 0; data[o + 2] = 0; data[o + 3] = 0; }
      else { data[o] = r[0]; data[o + 1] = r[1]; data[o + 2] = r[2]; data[o + 3] = r[3]; }
    }
    this._viewTex.needsUpdate = true;
    this.viewOverlay.visible = true;
  }

  /**
   * 每帧渲染车辆：TrafficSystem 已经完成微仿真（位置/朝向/速度），这里只把车辆实例化到 InstancedMesh。
   * 不在这里推导位置 → 渲染与模拟完全同步，车辆不会漂移/跳格。
   */
  _updateVehicles(dt) {
    const c = this.city;
    const dummy = this._vehDummy;
    const sys = this._vehSys;
    // 推进微仿真（时间倍率见 core/timeScale.js：与镜头距离/暂停联动，保证近看平滑、远看也流畅）
    // 暂停（mul<=0）时不推进：车辆原地静止（位置连续，恢复后继续），但仍渲染当前帧
    if (!sys.built || sys.dirty) sys.rebuild();
    const mul = trafficTimeScale(this, dt);
    // 信号灯与车流共用一个“仿真时间” _simT：暂停/低速时灯相位也同步放慢或停住
    this._simT = (this._simT || 0) + dt * mul;
    if (mul > 0) sys.step(dt * mul, this._simT);
    this._liveVehicleCount = sys.list.length;
    this._vehStats = sys.stats;
    this._vehBlocked = sys._blocked;
    this._vehMoving = sys._moving;
    const kinds = Object.keys(this.vehicleMeshes);
    const counts = this._vehCounts || (this._vehCounts = {});
    for (let q = 0; q < kinds.length; q++) counts[kinds[q]] = 0;
    const list = sys.list;
    const COL = this._vehCol || (this._vehCol = new THREE.Color());
    for (let n = 0; n < list.length; n++) {
      const v = list[n];
      if (v._vis === false) continue;
      const mesh = this.vehicleMeshes[v.kind];
      if (!mesh) continue;
      const k = counts[v.kind];
      if (k >= mesh.instanceMatrix.count) continue;
      // 高架/地形：y 已由 path 采样给出；轨道/航空/水运同样用 path 的 y
      let py = v.y;
      if (v.kind === 'plane') py = v.y;
      else if (v.sea) py = v.y;
      else py = v.y + 0.06; // 路面顶面在设计高程上方 ROAD_LIFT（0.05），车底贴到路面上
      // 车身模型朝向：vehModels 车头朝 -z；v.yaw = atan2(dx, dz) 为行进方向（x 东、z 南）。
      //   把本地 -z 转到 (sin yaw, cos yaw) 需要绕 Y 旋转 (yaw + π)；该方向下车辆右侧为本地 -x 侧，
      //   恰好对应靠右行驶的车道偏移结果（路径已按右侧车道偏移，不再额外偏转）。
      dummy.position.set(v.x, py, v.z);
      dummy.rotation.set(0, v.yaw + Math.PI, 0);
      const VS = 0.5;
      dummy.scale.set(VS, VS, VS);
      dummy.updateMatrix();
      mesh.setMatrixAt(k, dummy.matrix);
      // 漆色微调：每条车有固定 _tint —— 只在车辆刚被分配到该实例槽位 / 首次出现时写一次
      // （旧实现每帧对每车重算颜色并设 needsUpdate，900 辆车每帧 900 次上传整个颜色缓冲）
      const colors = mesh.instanceColor.array;
      if (v._vehSlot !== k || v._vehMesh !== mesh) {
        v._vehSlot = k; v._vehMesh = mesh;
        const hue = v._tint !== undefined ? v._tint : ((n * 2654435761) >>> 0) % 100 / 100;
        const base = VEHICLE_DEF[v.kind] ? VEHICLE_DEF[v.kind].color : 0xffffff;
        COL.setHex(base, THREE.SRGBColorSpace);
        const l = 0.82 + hue * 0.3;
        colors[k * 3] = Math.min(1.2, COL.r * l + 0.06);
        colors[k * 3 + 1] = Math.min(1.2, COL.g * l + 0.06);
        colors[k * 3 + 2] = Math.min(1.2, COL.b * l + 0.06);
        mesh.instanceColor.needsUpdate = true;
      }
      counts[v.kind] = k + 1;
    }
    for (let q = 0; q < kinds.length; q++) {
      const mesh = this.vehicleMeshes[kinds[q]];
      mesh.count = counts[kinds[q]];
      if (mesh.count > 0) mesh.instanceMatrix.needsUpdate = true;
    }
    // 选中车辆高亮跟随（圆环 + 头顶倒锥）；车辆已消失/被移除则隐藏
    const selId = this._vehSelId;
    if (selId != null) {
      let sv = null;
      for (let n = 0; n < list.length; n++) { if (list[n].id === selId && list[n]._vis !== false && !list[n]._dead) { sv = list[n]; break; } }
      this._vehSel = sv;
      if (sv) {
        const isAir = sv.kind === 'plane';
        const isSea = !!sv.sea;
        const y = sv.y + (isAir ? 0 : isSea ? 0.05 : 0.06);
        const rr = isAir ? 2.6 : (isLargeVehicle(sv) ? 1.55 : 1.05);
        const vehVis = this.vehicleMeshes && this.vehicleMeshes.car ? this.vehicleMeshes.car.visible : true;
        this._vehSelRing.position.set(sv.x, y, sv.z);
        this._vehSelRing.scale.set(rr, 1, rr);
        this._vehSelRing.visible = vehVis;
        this._vehSelTop.position.set(sv.x, y + (isAir ? 2.4 : 1.55), sv.z);
        this._vehSelTop.visible = vehVis;
        // 小地图/面板刷新用：选中车辆当前所在格
        this._vehSelCell = sv._cell;
        // 路线叠加：在路面上把该车「整段路线」画出来（已走段暗、剩余段亮；起点/终点标记）
        this._updateVehicleRoute(sv, vehVis);
      } else {
        this._vehSelRing.visible = false;
        this._vehSelTop.visible = false;
        this._vehSelCell = -1;
        this._updateVehicleRoute(null, false);
      }
    } else {
      this._vehSelRing.visible = false;
      this._vehSelTop.visible = false;
      this._vehSel = null;
      this._updateVehicleRoute(null, false);
    }
  }

  // =====================================================================
  // 选中车辆的路线叠加（点击车 → 在路网上画出它的整条路线）
  //   - 路线 = 该车 path.pts 的车道中心折线（沿真实车道；环线/往返/续接后的拼接路径都适用）
  //   - 已走段（弧长 s ≤ 车当前进度 v.s）暗灰蓝；剩余段亮橙黄（与选中环 #ffd23f 同色系）
  //   - 起点（路线首格）放绿色小环、终点（路线末格）放橙色小环；
  //     固定线路（公交环线/地铁/铁路/公交线）把整条线路都算作「剩余」之外的线路色叠加
  //   - 每帧只更新「已走段端点」位置（用 drawRange 截断顶带，不必重建几何）
  //   - 换车 / 路径续接 / 路网重建 / 车辆消失 → 按 key 变化重建或隐藏
  // =====================================================================
  _clearVehicleRoute() {
    if (!this._vehRouteGroup) return;
    while (this._vehRouteGroup.children.length) {
      const o = this._vehRouteGroup.children.pop();
      o.geometry && o.geometry.dispose && o.geometry.dispose();
      o.material && o.material.dispose && o.material.dispose();
    }
    this._vehRouteObjs = [];
    this._vehRoutePts = null;
    this._vehRouteS = null;
  }

  /** 重建/更新选中车辆路线叠加。v 为车辆对象；null → 隐藏 */
  _updateVehicleRoute(v, visible = true) {
    if (!this._vehRouteGroup) return;
    if (!v || !v.path || !v.path.pts || v.path.pts.length < 2) {
      this._clearVehicleRoute();
      this._vehRouteGroup.visible = false;
      this._vehRouteKey = null;
      return;
    }
    // key：换车 / 路径被续接或重建 / 路网版本变化 → 重新生成几何
    const path = v.path;
    //   key 用「车辆 id + 路径对象身份 + 路网签名」：
    //     · 换车 → id 变；
    //     · 路径续接/重建（_appendCells 生成新的 path 对象）→ 路径身份变，即使长度凑巧相同也能重建；
    //     · 路网重建时车辆系统会 rebuild（id 可能复用）→ roadSig 变也会触发重建。
    if (!this._pathIds) this._pathIds = new WeakMap();
    let pid = this._pathIds.get(path);
    if (pid === undefined) { this._pathIdSeq = (this._pathIdSeq || 0) + 1; pid = this._pathIdSeq; this._pathIds.set(path, pid); }
    const key = `${v.id}|${pid}|${v.loop ? 1 : 0}|${this._lastRoadSig || 0}`;
    if (this._vehRouteKey !== key || !this._vehRouteObjs.length) {
      this._vehRouteKey = key;
      this._buildVehicleRoute(v, path);
    }
    this._vehRouteGroup.visible = visible;
    if (!visible) return;
    // 每帧更新已走/未走的 drawRange（顶带几何按弧长顺序排，可直接按索引截断）
    this._syncVehicleRouteProgress(v);
  }

  /** 生成路线叠加几何：整条路线一段亮色「剩余」带 + 一段暗色「已走」带（共用同一份折线数据） */
  _buildVehicleRoute(v, path) {
    this._clearVehicleRoute();
    const pts = path.pts;
    const n = pts.length;
    // 采样密度已经足够（每格 1 点 + 路口贝塞尔 5~6 点）；为了更顺滑按 0.5 格再插值一遍（限制总量）
    const P = [];
    for (let k = 0; k < n; k++) {
      const p = pts[k];
      P.push({ x: p.x, y: p.y, z: p.z, s: p.s });
      if (k < n - 1) {
        const q = pts[k + 1];
        if (q.s - p.s > 0.35) {
          const mid = { x: (p.x + q.x) * 0.5, y: (p.y + q.y) * 0.5, z: (p.z + q.z) * 0.5, s: (p.s + q.s) * 0.5 };
          P.push(mid);
        }
      }
    }
    this._vehRoutePts = P;
    const isLoop = !!v.loop;
    // 路宽：带子比最窄支路（3.0）窄，贴在车道上但不遮太多标线
    const BAND_W = 1.05, BAND_H = 0.045;
    const LIFT = ROAD_LIFT + 0.10; // 高于路面一点，压在车道线上方；不遮红绿灯（灯在 2.8+ 高度）
    // 已走段 / 剩余段：两套几何（同一折线，用 drawRange 分界；为省事直接各自建一份顶点数组）
    const buildBand = (from, to, rgb, opacity) => {
      const pos = [], idx = [];
      const cnt = to - from + 1;
      if (cnt < 2) return null;
      for (let k = from; k <= to; k++) {
        const a = P[Math.max(from, k - 1)], b = P[Math.min(to, k + 1)];
        let dx = b.x - a.x, dz = b.z - a.z;
        const d = Math.hypot(dx, dz) || 1; dx /= d; dz /= d;
        const nx = -dz, nz = dx;
        const p = P[k];
        const hw = BAND_W * 0.5;
        const y = p.y + LIFT;
        pos.push(p.x + nx * hw, y, p.z + nz * hw, p.x - nx * hw, y, p.z - nz * hw);
      }
      for (let q = 0; q < cnt - 1; q++) {
        const a0 = q * 2, b0 = a0 + 1, c0 = a0 + 2, d0 = a0 + 3;
        idx.push(a0, b0, c0, b0, d0, c0);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(rgb[0], rgb[1], rgb[2]),
        transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide,
      });
      mat.toneMapped = false; // 关闭 ACES 色调映射：否则高饱和橙会被洗成浅黄
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 13;
      return mesh;
    };
    // 剩余段 = 亮橙（与选中环同色系，toneMapped 关掉保证不被洗白）；已走段 = 压暗半透明
    const restBand = buildBand(0, P.length - 1, [1.0, 0.58, 0.08], 0.92);
    if (restBand) { this._vehRouteGroup.add(restBand); this._vehRouteObjs.push({ mesh: restBand, role: 'rest' }); }
    const goneBand = buildBand(0, P.length - 1, [0.16, 0.20, 0.27], 0.5);
    if (goneBand) { this._vehRouteGroup.add(goneBand); this._vehRouteObjs.push({ mesh: goneBand, role: 'gone' }); }
    // 起点环（绿）/ 终点环（橙，环线不画终点）；环线画「回起点」的小箭头由环本身表达
    const ringAt = (pt, rgb, r0, r1) => {
      if (!pt) return;
      const g = new THREE.RingGeometry(r0, r1, 22);
      g.rotateX(-Math.PI / 2);
      const rm = new THREE.MeshBasicMaterial({ color: new THREE.Color(rgb[0], rgb[1], rgb[2]), transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false, depthTest: false });
      rm.toneMapped = false;
      const m = new THREE.Mesh(g, rm);
      m.position.set(pt.x, pt.y + LIFT + 0.02, pt.z);
      m.renderOrder = 14;
      m.frustumCulled = false;
      this._vehRouteGroup.add(m);
      this._vehRouteObjs.push({ mesh: m, role: 'ring' });
    };
    ringAt(P[0], [0.22, 0.85, 0.45], 0.75, 1.15);                     // 起点：绿环
    if (!isLoop) ringAt(P[P.length - 1], [1.0, 0.74, 0.2], 0.75, 1.15); // 终点：橙环（非环线）
    // 方向小箭头：沿路线每隔若干点放一个（静态摆放，方向即行进方向）
    {
      // 方向箭头：沿路线每 ~9 格放一枚（间距按总长自适应，最多 12 枚），贴地亮橙，不影响车道线判读
      const total = P[P.length - 1].s || 1;
      const stepS = Math.max(6, total / 12);
      const arrowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.72, 0.16), transparent: true, opacity: 0.95, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
      arrowMat.toneMapped = false;
      const shape = new THREE.Shape();
      shape.moveTo(0, 0.9); shape.lineTo(-0.5, -0.5); shape.lineTo(0, -0.15); shape.lineTo(0.5, -0.5); shape.closePath();
      let nextS = stepS;
      for (let k = 1; k < P.length - 1; k++) {
        if (P[k].s < nextS) continue;
        nextS += stepS;
        const a = P[k - 1], b = P[Math.min(P.length - 1, k + 1)];
        let dx = b.x - a.x, dz = b.z - a.z;
        const d = Math.hypot(dx, dz) || 1; dx /= d; dz /= d;
        const g = new THREE.ShapeGeometry(shape);
        g.rotateX(-Math.PI / 2);
        const m = new THREE.Mesh(g, arrowMat);
        m.position.set(P[k].x, P[k].y + LIFT + 0.03, P[k].z);
        m.rotation.y = Math.atan2(dx, dz);
        m.renderOrder = 14;
        m.frustumCulled = false;
        this._vehRouteGroup.add(m);
        this._vehRouteObjs.push({ mesh: m, role: 'arrow' });
      }
    }
    // 记录顶点的弧长，供每帧截断
    this._vehRouteS = P.map((p) => p.s);
  }

  /** 按车辆进度把「已走段」截断到 v.s（drawRange 按索引前缀截断，零重建） */
  _syncVehicleRouteProgress(v) {
    const P = this._vehRoutePts;
    if (!P || P.length < 2) return;
    const S = this._vehRouteS || (this._vehRouteS = P.map((p) => p.s));
    const cur = Math.max(0, Math.min(v.path.len, v.s || 0));
    // 找第一个 s > cur 的点 idx（点到点之间的第 idx-1 段内）
    let idx = 0;
    while (idx < S.length - 1 && S[idx + 1] <= cur) idx++;
    const segCount = idx; // 已走完整段数 = idx（点 0..idx）
    for (const o of this._vehRouteObjs || []) {
      const m = o.mesh;
      if (o.role === 'gone') {
        // 已走带：只画 0..idx 段（顶点对 2*idx+2 个 → 三角形 6*idx 个索引）
        m.geometry.setDrawRange(0, Math.max(0, idx) * 6);
        m.visible = idx > 0;
      } else if (o.role === 'rest') {
        // 剩余带：从 idx 段到最后 → 用 drawRange.start 起跳（几何索引按段顺序连续）
        const totalSeg = P.length - 1;
        m.geometry.setDrawRange(idx * 6, Math.max(0, totalSeg - idx) * 6);
        m.visible = idx < totalSeg;
      }
    }
  }

  /** 车辆系统重建（路网/设施/线路变化后由帧更新检测并自动触发；也可手动调用） */
  _rebuildVehicles() {
    this._vehSys.rebuild();
    this._liveVehicleCount = this._vehSys.list.length;
    this._vehStats = this._vehSys.stats;
  }

  // =====================================================================
  // 悬停 / 选择 / 预览
  // =====================================================================
  setHover(cell, tool, info, zoneHit = null) {
    this._hover = cell;
    this._hoverTool = tool;
    this._hoverInfo = info;
    this._hoverZone = zoneHit;
    if (this.terrainDisc && tool !== 'terrain') this.terrainDisc.visible = false;
    if (tool !== 'road') this.clearRoadGuide();
    if (cell < 0) { this.hoverMesh.visible = false; this._updateFacGhost(null); return; }
    const x = cell % GRID, y = (cell / GRID) | 0;
    // 分区/取消分区：悬停框画在分区细格上（尺寸 = 笔刷 × 分区格）
    if ((tool === 'zone' || tool === 'dezone') && zoneHit) {
      const size = info && info.brush ? info.brush : 1;
      const half = Math.floor(size / 2);
      // 以笔刷中心对齐：当 size 为奇数时以 zoneHit 为中心；偶数时向右下偏移
      const bx = zoneHit.zx + (size % 2 === 0 ? 0.5 : 0), by = zoneHit.zy + (size % 2 === 0 ? 0.5 : 0);
      this.hoverMesh.visible = true;
      const col = tool === 'zone' ? ZONE_DEF[info.zoneType || 1].color : 0xe08a2f;
      this.hoverMesh.material.color.setHex(col);
      this.hoverMesh.scale.set(size * ZCELL, 1, size * ZCELL);
      this.hoverMesh.position.set((bx - ZGRID / 2 + 0.5) * ZCELL, this._zGround(bx, by) + 0.10, (by - ZGRID / 2 + 0.5) * ZCELL);
      this.hoverMesh.material.opacity = 0.42;
      this.facGhost = this._makeGhost(size * ZCELL, half * 2 + 1);
      this._updateFacGhost(null);
      return;
    }
    if (tool === 'road') {
      // 修路：不在格心画大方块，只放一个小吸附点（路线预览会叠加在上面）
      this.hoverMesh.visible = true;
      this.hoverMesh.material.color.setHex(0x2f7de1);
      this.hoverMesh.scale.set(0.16, 1, 0.16);
      this.hoverMesh.position.set(wx(x), 0.55, wz(y));
      this._updateFacGhost(null);
      return;
    }
    if (tool === 'inspect') {
      this.hoverMesh.visible = true;
      this.hoverMesh.material.color.setHex(0x2f7de1);
      this.hoverMesh.material.opacity = 0.45;
      this.hoverMesh.scale.set(1, 1, 1);
      this.hoverMesh.position.set(wx(x), this._surfY(cell) + 0.12, wz(y));
    } else if (tool === 'land') {
      // 购买地块：悬停高亮整个地块（16×16 模拟格），颜色 = 可买(绿) / 不可买(红) / 已拥有(蓝)
      const c = this.city;
      const pi = parcelOfMap(x, y);
      const r = parcelRect(pi);
      const owned = c.owned && c.owned[pi];
      const can = !owned && !c.parcelBlockReason(pi);
      this.hoverMesh.visible = true;
      this.hoverMesh.material.color.setHex(owned ? 0x3f8cff : can ? 0x2ecc71 : 0xd23b3b);
      this.hoverMesh.material.opacity = 0.34;
      this.hoverMesh.scale.set(r.size, 1, r.size);
      const gx = r.x0 + r.size / 2, gy = r.y0 + r.size / 2;
      this.hoverMesh.position.set((gx - GRID / 2) * CELL, this.groundYF(gx, gy) + 0.2, (gy - GRID / 2) * CELL);
      if (this.facGhost) this.facGhost.visible = false;
    } else if (tool === 'demolish') {
      const size = info && info.brush ? info.brush : 1;
      this.hoverMesh.visible = true;
      this.hoverMesh.material.color.setHex(0xdc4b4b);
      this.hoverMesh.material.opacity = 0.45;
      this.hoverMesh.scale.set(size, 1, size);
      this.hoverMesh.position.set(wx(x), 0.12, wz(y));
      if (this.facGhost) this.facGhost.visible = false;
    } else if (tool === 'zone' || tool === 'dezone') {
      // 没有传 zoneHit 时（如程序化调用）退回模拟格高亮
      const size = info && info.brush ? info.brush : 1;
      this.hoverMesh.visible = true;
      this.hoverMesh.material.color.setHex(tool === 'zone' ? ZONE_DEF[(info && info.zoneType) || 1].color : 0xe08a2f);
      this.hoverMesh.material.opacity = 0.42;
      this.hoverMesh.scale.set(size * ZSUB, 1, size * ZSUB);
      this.hoverMesh.position.set(wx(x), this.groundY(cell) + 0.10, wz(y));
      if (this.facGhost) this.facGhost.visible = false;
    } else if (tool === 'terrain') {
      // 地形编辑：圆形笔刷范围（悬停在地面上），颜色随模式变化（抬高=绿 / 降低=橙 / 整平=蓝）
      const rad = (info && info.terrainRadius) || 3;
      const mode = (info && info.terrainMode) || 'raise';
      const col = mode === 'raise' ? 0x35c46a : mode === 'lower' ? 0xe08a2f : 0x3f8cff;
      this.hoverMesh.visible = true;
      this.hoverMesh.material.color.setHex(col);
      this.hoverMesh.material.opacity = 0.30;
      this.hoverMesh.scale.set(rad * 2, 1, rad * 2);
      // 圆形：hoverMesh 是方形平面，地形笔刷另用一个圆盘更直观
      this._ensureTerrainDisc();
      this.terrainDisc.visible = true;
      this.terrainDisc.material.color.setHex(col);
      this.terrainDisc.scale.set(rad, 1, rad);
      this.terrainDisc.position.set(wx(x), this.groundY(cell) + 0.12, wz(y));
      this.hoverMesh.visible = false;
      if (this.facGhost) this.facGhost.visible = false;
    } else if (tool === 'facility') {
      this.hoverMesh.visible = false;
      const def = FAC_DEF[info.facType];
      if (def) this._updateFacGhost(def);
    } else if (tool === 'route') {
      // 站点线路工具：悬停时高亮可吸附的站点/轨道（绿 = 可设站，红 = 不可设）
      const c = this.city;
      const rt = (info && info.routeType) || 'metro';
      const track = rt === 'metro' || rt === 'rail';
      let ok = false;
      if (track) {
        const fi = c.facIdx ? c.facIdx[cell] : -1;
        const fd = fi >= 0 ? FAC_DEF[c.facType[cell]] : null;
        if (fd && ((rt === 'metro' && fd.cov === 'metro') || (rt === 'rail' && fd.cov === 'rail'))) ok = true;
        else if (c.nearestTrackCell && c.nearestTrackCell(cell, rt, 3) >= 0) ok = true;
      } else {
        ok = !!(c.road[cell] && !isTrackRoad(c.road[cell]));
      }
      if (this.hoverMesh) {
        this.hoverMesh.visible = true;
        this.hoverMesh.material.color.setHex(ok ? 0x2ecc71 : 0xd23b3b);
        this.hoverMesh.material.opacity = 0.42;
        this.hoverMesh.scale.set(1.6, 1, 1.6);
        this.hoverMesh.position.set(wx(x), this._surfY(cell) + 0.14, wz(y));
      }
      if (this.facGhost) this.facGhost.visible = false;
    } else if (tool === 'interchange') {
      // 立交模板：悬停位置画规划预览（蓝 = 可建，红 = 有格不可建）
      this.hoverMesh.visible = false;
      if (this.facGhost) this.facGhost.visible = false;
      if (this._app && this._app._updateInterchangePreview) this._app._updateInterchangePreview(x, y);
    } else if (tool === 'signal') {
      // 红绿灯工具：悬停路口时高亮该格（绿 = 点击关闭 / 蓝 = 点击开启 / 红 = 非路口不可设）
      const c = this.city;
      this.hoverMesh.visible = true;
      this.hoverMesh.scale.set(1, 1, 1);
      this.hoverMesh.material.opacity = 0.42;
      this.hoverMesh.position.set(wx(x), this._surfY(cell) + 0.10, wz(y));
      const rep = c.junctionRepOf ? c.junctionRepOf(cell) : -1;
      if (rep >= 0) this.hoverMesh.material.color.setHex(c.signal[rep] === 1 ? 0x2ecc71 : 0x2f7de1);
      else this.hoverMesh.material.color.setHex(0xd23b3b);
      if (this.facGhost) this.facGhost.visible = false;
    } else {
      this.hoverMesh.visible = false;
      this._updateFacGhost(null);
    }
  }

  /** 地形笔刷圆盘：半径 1 的圆（按格缩放），贴合地面高度；只在 terrain 工具悬停时显示 */
  _ensureTerrainDisc() {
    if (this.terrainDisc) return this.terrainDisc;
    const geo = new THREE.CircleGeometry(1, 40);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color: 0x35c46a, transparent: true, opacity: 0.30, depthWrite: false, side: THREE.DoubleSide });
    const m = new THREE.Mesh(geo, mat);
    m.renderOrder = 9;
    m.frustumCulled = false;
    this.terrainDisc = m;
    this.scene.add(m);
    return m;
  }

  _makeGhost(size, worldSize = 0) {
    // 注意：size>0 时按“模拟格数”构造（设施预览）；worldSize>0 时按世界单位构造（分区细格笔刷）
    if (this.facGhost && this.facGhost.userData.size === size && this.facGhost.userData.ws === worldSize) {
      this.facGhost.visible = true;
      return this.facGhost;
    }
    if (this.facGhost) this.scene.remove(this.facGhost);
    const wS = worldSize > 0 ? worldSize : CELL * size * 0.96;
    const g = new THREE.Mesh(new THREE.PlaneGeometry(wS, wS),
      new THREE.MeshBasicMaterial({ color: 0x2f7de1, transparent: true, opacity: 0.28, depthWrite: false }));
    g.rotation.x = -Math.PI / 2;
    g.userData.size = size;
    g.userData.ws = worldSize;
    g.renderOrder = 8;
    this.scene.add(g);
    this.facGhost = g;
    return g;
  }

  _updateFacGhost(def) {
    if (!def) { if (this.facGhost) { this.facGhost.visible = false; this.facGhost.userData.facSize = 0; } return; }
    const g = this._makeGhost(def.size);
    g.userData.facSize = def.size;
    const x = this._hover % GRID, y = (this._hover / GRID) | 0;
    g.position.set(wx(x) + (def.size - 1) * CELL / 2, this.groundYF(x, y) + 0.14, wz(y) + (def.size - 1) * CELL / 2);
    const st = this._placeFacilityState(def, x, y);
    // 蓝 = 可建且接路；橙 = 可建但未接路（建成后不工作，需在旁铺路）；红 = 不可建
    g.material.color.setHex(st === 'ok' ? 0x2f7de1 : st === 'noroad' ? 0xe08a2f : 0xd23b3b);
    g.userData.facState = st;
  }

  _canPlaceFacility(def, x, y) {
    const c = this.city;
    if (x < 0 || y < 0 || x + def.size > GRID || y + def.size > GRID) return false;
    // 设施可以压在分区/建筑上（会自动清掉），所以只挡水域、道路、已有设施
    for (let dy = 0; dy < def.size; dy++) for (let dx = 0; dx < def.size; dx++) {
      const i = (y + dy) * GRID + x + dx;
      if (c.terrain[i] === 2 || c.road[i] || c.facType[i]) return false;
    }
    return true;
  }

  /** 设施放置预览状态：'ok' 可建且接路 / 'noroad' 可建但外圈没有可通行地面道路（建成不工作） / 'bad' 不可建 */
  _placeFacilityState(def, x, y) {
    if (!this._canPlaceFacility(def, x, y)) return 'bad';
    const c = this.city;
    return facilityConnected(c, { x, y, s: def.size }) ? 'ok' : 'noroad';
  }

  setSelected(cell) {
    this._selected = cell;
    if (cell < 0) { this.selectBox.visible = false; return; }
    const x = cell % GRID, y = (cell / GRID) | 0;
    this.selectBox.position.set(wx(x), 0.16, wz(y));
    this.selectBox.visible = true;
  }

  /** 选中某辆车（id 或车辆对象；null/-1 取消）。高亮由 _updateVehicles 每帧跟随。 */
  setSelectedVehicle(v) {
    if (v == null || v === -1) { this._vehSelId = null; this._vehSel = null; this._vehSelRing.visible = false; this._vehSelTop.visible = false; this._updateVehicleRoute(null, false); return; }
    if (typeof v === 'number') { this._vehSelId = v; this._vehSel = null; return; }
    this._vehSelId = v.id;
    this._vehSel = v;
  }
  /** 当前选中的车辆 id */
  selectedVehicleId() { return this._vehSelId; }
  /** 当前选中车辆对象（不存在/已消失时返回 null） */
  selectedVehicle() {
    const id = this._vehSelId;
    if (id == null) return null;
    const list = (this._vehSys && this._vehSys.list) || [];
    for (let k = 0; k < list.length; k++) {
      const v = list[k];
      if (v.id === id && v._vis !== false && !v._dead) return v;
    }
    return null;
  }
  /**
   * 屏幕坐标 → 点选车辆（屏幕空间最近命中：按投影后的图像距离挑最近的车，大车命中半径更大）。
   * 返回车辆对象或 null；车辆列表来自微仿真系统，渲染层只做投影。
   */
  pickVehicle(clientX, clientY, baseR = 17) {
    const list = (this._vehSys && this._vehSys.list) || [];
    if (!list.length) return null;
    const app = this._app;
    const cam = (app && app.camera) || this.camera;
    if (!cam) return null;
    const V = this._vehProjV || (this._vehProjV = new THREE.Vector3());
    const rect = this._vehPickRect || (this._vehPickRect = { w: 1, h: 1 });
    const rend = (app && app.renderer) || this.renderer;
    const dom = rend && rend.domElement;
    const r = dom ? dom.getBoundingClientRect() : null;
    const w = r ? r.width : rect.w, h = r ? r.height : rect.h;
    const left = r ? r.left : 0, top = r ? r.top : 0;
    const proj = (v) => {
      if (!v || v._vis === false || v._dead) return null;
      V.set(v.x, v.y + (v.kind === 'plane' ? 0.6 : 0.5), v.z);
      V.project(cam);
      if (V.z < -1 || V.z > 1) return null; // 相机后方 / 远裁
      return { x: (V.x * 0.5 + 0.5) * w + left, y: (-V.y * 0.5 + 0.5) * h + top };
    };
    let best = null, bestD = 1e9;
    for (let k = 0; k < list.length; k++) {
      const v = list[k];
      if (!v || v._vis === false || v._dead) continue;
      const p = proj(v);
      if (!p) continue;
      const isBig = isLargeVehicle(v);
      const rad = baseR * (v.kind === 'plane' ? 2.6 : isBig ? 1.5 : 1);
      const d = Math.hypot(p.x - clientX, p.y - clientY);
      if (d <= rad && d < bestD) { bestD = d; best = v; }
    }
    return best;
  }

  /**
   * 道路绘制预览（曲线版）：
   *   route.previewW = 世界坐标折线 [[wx, wz]...]（直线=2 点，圆弧=采样点）
   *   route.segValid = 每格是否可建（按格索引）
   *   route.snapDeg / route.angle / route.deltaDeg：吸附方向与实际方向的夹角（画角度弧）
   * 预览条带与最终路面同宽同走向。
   */
  setRoadPreview(route, type, city) {
    while (this.roadPreview.children.length) {
      const ch = this.roadPreview.children.pop();
      ch.geometry && ch.geometry.dispose && ch.geometry.dispose();
      ch.material && ch.material.dispose && ch.material.dispose();
    }
    if (!route || !route.previewW || route.previewW.length < 2) { this.roadPreview.visible = false; return; }
    const def = ROAD_DEF[type];
    const w = def.width + 0.3;
    const capH = def.h + 0.14;
    const yBase = (route.elev === true ? 1 : (route.elev | 0)) * ELEV.height; // 高架预览按当前高度级别抬升
    const segValidE = route.segValid;
    void segValidE;
    const V = route.previewW;
    const okMat = new THREE.MeshBasicMaterial({ color: 0x2f7de1, transparent: true, opacity: 0.86, depthWrite: false });
    const badMat = new THREE.MeshBasicMaterial({ color: 0xd23b3b, transparent: true, opacity: 0.86, depthWrite: false });
    // 不可建原因配色：水域=深蓝、未购买=灰紫、设施占用=砖红、资金不足=橙
    const waterMat = new THREE.MeshBasicMaterial({ color: 0x2563eb, transparent: true, opacity: 0.8, depthWrite: false });
    const unownedMat = new THREE.MeshBasicMaterial({ color: 0x8b7cf6, transparent: true, opacity: 0.8, depthWrite: false });
    const poorMat = new THREE.MeshBasicMaterial({ color: 0xf59f00, transparent: true, opacity: 0.86, depthWrite: false });
    const gh = (x, z) => {
      const gx = Math.max(0, Math.min(GRID - 1, x / CELL + GRID / 2 - 0.5));
      const gz = Math.max(0, Math.min(GRID - 1, z / CELL + GRID / 2 - 0.5));
      return this.groundYF(gx, gz);
    };
    for (let s = 0; s < V.length - 1; s++) {
      const [x0, z0] = V[s], [x1, z1] = V[s + 1];
      const dx = x1 - x0, dz = z1 - z0;
      const len = Math.hypot(dx, dz);
      if (len < 1e-3) continue;
      let ok = true;
      let reason = '';
      if (route.segValid && city) {
        const gx = Math.max(0, Math.min(GRID - 1, Math.round((x0 + x1) / 2 / CELL + GRID / 2 - 0.5)));
        const gy = Math.max(0, Math.min(GRID - 1, Math.round((z0 + z1) / 2 / CELL + GRID / 2 - 0.5)));
        const ci = gy * GRID + gx;
        ok = route.segValid[ci] !== false;
        if (!ok && route.reasons) reason = route.reasons[ci] || '';
      }
      const yMid = (gh(x0, z0) + gh(x1, z1)) * 0.5 + yBase;
      const segMat = ok ? (route.affordable === false ? poorMat : okMat) : (reason === 'unowned' ? unownedMat : reason === 'water' ? waterMat : badMat);
      const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), segMat);
      m.scale.set(len + w * 0.9, capH, w);
      m.position.set((x0 + x1) / 2, yMid + capH / 2 + 0.03, (z0 + z1) / 2);
      // 沿地形坡度倾斜（绕局部 X 轴；简单用两点高差）
      m.rotation.order = 'YXZ';
      m.rotation.y = -Math.atan2(dz, dx);
      const slope = Math.atan2(gh(x1, z1) - gh(x0, z0), len);
      m.rotation.z = ok ? -slope : 0;
      m.rotation.y = -Math.atan2(dz, dx);
      m.renderOrder = 7;
      this.roadPreview.add(m);
    }
    for (let s = 0; s < V.length; s++) {
      const [vx, vz] = V[s];
      const c = new THREE.Mesh(new THREE.CircleGeometry(w / 2, 16), s === 0 ? new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthWrite: false }) : okMat);
      c.rotation.x = -Math.PI / 2;
      c.position.set(vx, gh(vx, vz) + capH + 0.06 + yBase, vz);
      c.renderOrder = 8;
      this.roadPreview.add(c);
    }
    if (Math.abs(route.deltaDeg || 0) > 0.8 && route.snapDeg !== undefined) {
      const [sx, sz] = V[0];
      const r0 = 3.2;
      const a0 = (route.snapDeg * Math.PI) / 180, a1 = (route.angle * Math.PI) / 180;
      const pts = [];
      for (let k = 0; k <= 14; k++) {
        const a = a0 + (a1 - a0) * (k / 14);
        pts.push(new THREE.Vector3(sx + Math.cos(a) * r0, gh(sx, sz) + capH + 0.09, sz + Math.sin(a) * r0));
      }
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.95 }));
      line.renderOrder = 9;
      this.roadPreview.add(line);
      const l2 = new THREE.Line(new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(sx, gh(sx, sz) + capH + 0.09, sz), new THREE.Vector3(sx + Math.cos(a0) * r0 * 1.7, gh(sx, sz) + capH + 0.09, sz + Math.sin(a0) * r0 * 1.7),
      ]), new THREE.LineDashedMaterial({ color: 0xffd166, dashSize: 0.6, gapSize: 0.5, transparent: true, opacity: 0.75 }));
      l2.computeLineDistances();
      l2.renderOrder = 9;
      this.roadPreview.add(l2);
    }
    // 单行道预览：沿路线每隔 3 个采样点画一枚方向箭头（亮黄三角，指向 route.direction 的方位：1 N / 2 E / 4 S / 8 W）
    if (route.direction) {
      const dm = (route.direction === 1 || route.direction === 2 || route.direction === 4 || route.direction === 8) ? route.direction : 0;
      if (dm) {
        const yaw = dm === 1 ? Math.PI : dm === 2 ? Math.PI / 2 : dm === 4 ? 0 : -Math.PI / 2;
        const arrowMat = new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.95, depthWrite: false });
        const arrowGeo = new THREE.ConeGeometry(0.55, 1.15, 3);
        arrowGeo.rotateX(Math.PI / 2);
        for (let s = 0; s < V.length; s += 3) {
          const [vx, vz] = V[s];
          const a = new THREE.Mesh(arrowGeo, arrowMat);
          a.position.set(vx, gh(vx, vz) + capH + 0.1 + yBase, vz);
          a.rotation.y = yaw;
          a.renderOrder = 9;
          this.roadPreview.add(a);
        }
      }
    }
    this.roadPreview.visible = true;
  }

  clearRoadPreview() {
    this.roadPreview.visible = false;
  }

  /**
   * 选中路段高亮（单行道 / 车道工具点一段路后）：把该段所有格描一圈亮黄色边框（贴路面高度）。
   *   cells: [[x,y], ...] 或 null/[] 清除
   */
  setSegHighlight(cells) {
    const g = this.segHighlight;
    if (!g) return;
    while (g.children.length) {
      const ch = g.children.pop();
      ch.geometry && ch.geometry.dispose && ch.geometry.dispose();
      ch.material && ch.material.dispose && ch.material.dispose();
    }
    if (!cells || !cells.length) { g.visible = false; return; }
    const c = this.city;
    for (const [x, y] of cells) {
      const i = y * GRID + x;
      if (!c.road[i]) continue;
      const e = c.roadElev ? (c.roadElev[i] | 0) : 0;
      const gy = e ? this.groundY(i) + e * ELEV_H : (c.roadDeck && c.roadDeck[i] > -900 ? c.roadDeck[i] : this.groundY(i));
      const w = ROAD_DEF[c.road[i]] ? ROAD_DEF[c.road[i]].width + 0.5 : 4;
      const geo = new THREE.BufferGeometry();
      const h = w / 2;
      const cx = (x - GRID / 2 + 0.5) * CELL, cz = (y - GRID / 2 + 0.5) * CELL;
      const yy = gy + ROAD_LIFT + 0.16;
      const pts = [
        cx - h, yy, cz - h, cx + h, yy, cz - h, cx + h, yy, cz - h,
        cx + h, yy, cz + h, cx + h, yy, cz + h, cx - h, yy, cz + h,
        cx - h, yy, cz + h, cx - h, yy, cz - h,
      ];
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const line = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.95 }));
      line.renderOrder = 9;
      g.add(line);
    }
    g.visible = g.children.length > 0;
  }

  /** 悬停导引：按住拖拽即开始画路；从起点格沿吸附方向显示虚线导引与终点圈 */
  setRoadGuide(startCell, worldPos, snapStep, type, city) {
    while (this.roadGuide.children.length) {
      const ch = this.roadGuide.children.pop();
      ch.geometry && ch.geometry.dispose && ch.geometry.dispose();
      ch.material && ch.material.dispose && ch.material.dispose();
    }
    const sx = startCell % GRID, sy = (startCell / GRID) | 0;
    const dx = worldPos.fx - sx, dy = worldPos.fy - sy;
    const raw = Math.hypot(dx, dy);
    if (raw < 0.6) { this.roadGuide.visible = false; return; }
    let deg = Math.atan2(dy, dx) * 180 / Math.PI;
    if (snapStep > 0) deg = Math.round(deg / snapStep) * snapStep;
    const rad = (deg * Math.PI) / 180;
    const ux = Math.cos(rad), uy = Math.sin(rad);
    const t = Math.max(2, Math.min(6, Math.round(raw * 0.85)));
    const ex = Math.max(0, Math.min(GRID - 1, sx + ux * t));
    const ey = Math.max(0, Math.min(GRID - 1, sy + uy * t));
    const x0 = (sx - GRID / 2 + 0.5) * CELL, z0 = (sy - GRID / 2 + 0.5) * CELL;
    const x1 = (ex - GRID / 2 + 0.5) * CELL, z1 = (ey - GRID / 2 + 0.5) * CELL;
    const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x0, 0.5, z0), new THREE.Vector3(x1, 0.5, z1)]);
    const line = new THREE.Line(g, new THREE.LineDashedMaterial({ color: 0x2f7de1, dashSize: 1.4, gapSize: 0.9, transparent: true, opacity: 0.85 }));
    line.computeLineDistances();
    this.roadGuide.add(line);
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.05, 1.45, 24), new THREE.MeshBasicMaterial({ color: 0x2f7de1, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(x1, 0.56, z1);
    this.roadGuide.add(ring);
    this.roadGuide.visible = true;
  }

  clearRoadGuide() { if (this.roadGuide) this.roadGuide.visible = false; }

  /**
   * 吸附/节点标记：在指定格位置上放圆环（起笔吸附到路口/端点、节点编辑的当前节点等）。
   *   items: [{ x, y, color?: 0x.., r?: 1 }]（格坐标浮点；x,y 为格心坐标，世界坐标换算与道路一致）
   * 传空数组清除。注意与 nodeMarkMesh（InstancedMesh，容量 256）共用。
   */
  /**
   * 火灾标记：把 city.fires[] 画成着火建筑上方的火苗锥体（随火势变大、颜色由黄到橙红）。
   * 每帧由 frameUpdate 按签名节流调用；返回绘制的标记数。
   */
  setFireMarks(fires) {
    const fm = this.fireMarkMesh;
    if (!fm) return 0;
    if (!fires || !fires.length) { fm.count = 0; return 0; }
    const c = this.city;
    const d = this._sigDummy || (this._sigDummy = new THREE.Object3D());
    const col = this._nodeMarkCol || (this._nodeMarkCol = new THREE.Color());
    let k = 0;
    for (const f of fires) {
      if (k >= fm.instanceMatrix.count) break;
      const a = f.anchor;
      if (!(a >= 0) || c.bldLvl[a] === 0) continue;
      const zx = a % ZGRID, zy = (a / ZGRID) | 0;
      const wx0 = this._zxw(zx + 0.5), wz0 = this._zyw(zy + 0.5);
      // 分区格 → 模拟格坐标（世界坐标 / CELL + GRID/2 − 0.5），再取地面高度
      const gy = this._zGround(zx + 0.5, zy + 0.5);
      const grow = Math.max(0, Math.min(1, f.grow || 0));
      const sc = 0.55 + grow * 0.9;
      d.position.set(wx0, gy + 2.2 + grow * 1.2, wz0);
      d.rotation.set(0, 0, 0);
      d.scale.set(sc, sc, sc);
      d.updateMatrix();
      fm.setMatrixAt(k, d.matrix);
      if (!fm.instanceColor) fm.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(fm.instanceMatrix.count * 3), 3);
      // 颜色：火势小 = 亮黄，火势大 = 橙红
      col.setRGB(1.0, 0.78 - grow * 0.45, 0.12 + grow * 0.05);
      fm.instanceColor.setXYZ(k, col.r, col.g, col.b);
      k++;
    }
    fm.count = k;
    fm.instanceMatrix.needsUpdate = true;
    if (fm.instanceColor) fm.instanceColor.needsUpdate = true;
    return k;
  }

  setNodeMarks(items) {
    const nm = this.nodeMarkMesh;
    if (!nm) return;
    if (!items || !items.length) { nm.count = 0; nm.visible = false; return; }
    const d = this._sigDummy || (this._sigDummy = new THREE.Object3D());
    const col = this._nodeMarkCol || (this._nodeMarkCol = new THREE.Color());
    let k = 0;
    for (const it of items) {
      if (k >= nm.instanceMatrix.count) break;
      const px = (it.x - GRID / 2 + 0.5) * CELL;
      const pz = (it.y - GRID / 2 + 0.5) * CELL;
      const py = this.groundYF(it.x, it.y) + 0.35 + (it.dy || 0);
      d.position.set(px, py, pz);
      d.rotation.set(0, 0, 0);
      const sc = it.r || 1;
      d.scale.set(sc, sc, sc);
      d.updateMatrix();
      nm.setMatrixAt(k, d.matrix);
      col.setHex(it.color === undefined ? 0xffffff : it.color, THREE.SRGBColorSpace);
      if (!nm.instanceColor) nm.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(nm.instanceMatrix.count * 3), 3);
      nm.instanceColor.setXYZ(k, col.r, col.g, col.b);
      k++;
    }
    nm.count = k;
    nm.visible = k > 0;
    nm.instanceMatrix.needsUpdate = true;
    if (nm.instanceColor) nm.instanceColor.needsUpdate = true;
  }

  /**
   * 节点编辑预览：把「节点移动」的规划结果画出来：
   *   - 旧节点（红圈）/ 目标节点（绿圈）/ 重连路径（黄色路线带）/ 被占用的冲突格（红叉块）
   *   plan: { ok, remove:[[x,y]], target:[nx,ny], reconnect:[[x,y]], cells:[[x,y]] } 或 null
   */
  setNodeMovePreview(plan, type, city) {
    const grp = this.nodePreview || (this.nodePreview = new THREE.Group());
    if (!grp.parent) this.scene.add(grp);
    while (grp.children.length) {
      const ch = grp.children.pop();
      ch.geometry && ch.geometry.dispose && ch.geometry.dispose();
      ch.material && ch.material.dispose && ch.material.dispose();
    }
    if (!plan) { grp.visible = false; return; }
    const def = ROAD_DEF[type] || ROAD_DEF[1];
    const w = def.width + 0.2;
    const yAt = (x, y) => this.groundYF(x, y);
    const worldXZ = (x, y) => [(x - GRID / 2 + 0.5) * CELL, (y - GRID / 2 + 0.5) * CELL];
    const add = (x, y, color, opts = {}) => {
      const [px, pz] = worldXZ(x, y);
      const g = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.5, 0.9), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false }));
      g.position.set(px, yAt(x, y) + 0.5, pz);
      g.scale.set(opts.sx || 1, 1, opts.sz || 1);
      g.renderOrder = 9;
      grp.add(g);
    };
    if (plan.ok) {
      // 旧节点（要拆）红圈，目标绿圈
      for (const [x, y] of plan.remove || []) add(x, y, 0xe05252);
      if (plan.target) add(plan.target[0], plan.target[1], 0x3ddc84);
      // 重连路径：用路线带（蓝）与蓝图一致
      for (const [x, y] of plan.reconnect || []) {
        const [px, pz] = worldXZ(x, y);
        const m = new THREE.Mesh(new THREE.BoxGeometry(CELL, def.h + 0.18, w), new THREE.MeshBasicMaterial({ color: 0x2f7de1, transparent: true, opacity: 0.7, depthWrite: false }));
        m.position.set(px, yAt(x, y) + (def.h + 0.18) / 2 + 0.05, pz);
        m.renderOrder = 8;
        grp.add(m);
      }
    } else {
      for (const [x, y] of plan.cells || []) add(x, y, 0xd23b3b, { sx: 1.2, sz: 1.2 });
    }
    grp.visible = true;
  }

  /**
   * 立交模板预览：按 planInterchange 的结果在 icPreview 组里逐格画预览块。
   *   plan：{ ops:[{x,y,kind,type,elev,axis,blocked}], blocked, ok } 或 null（清空）
   *   颜色：可建 = 蓝色（桥面层更亮），不可建 = 红色；op.kind==='over' 画在桥面高程上。
   */
  setInterchangePreview(plan) {
    const grp = this.icPreview || (this.icPreview = new THREE.Group());
    if (!grp.parent) this.scene.add(grp);
    while (grp.children.length) {
      const ch = grp.children.pop();
      ch.geometry && ch.geometry.dispose && ch.geometry.dispose();
      ch.material && ch.material.dispose && ch.material.dispose();
    }
    if (!plan || !plan.ops || !plan.ops.length) { grp.visible = false; return; }
    const c = this.city;
    const okMat = new THREE.MeshBasicMaterial({ color: 0x2f7de1, transparent: true, opacity: 0.72, depthWrite: false });
    const overMat = new THREE.MeshBasicMaterial({ color: 0x7cc4ff, transparent: true, opacity: 0.85, depthWrite: false });
    const badMat = new THREE.MeshBasicMaterial({ color: 0xd23b3b, transparent: true, opacity: 0.78, depthWrite: false });
    for (const op of plan.ops) {
      const i = op.y * GRID + op.x;
      const px = wx(op.x), pz = wz(op.y);
      const def = ROAD_DEF[op.type] || ROAD_DEF[1];
      const isOver = op.kind === 'over';
      const gh = this.groundY(i);
      const yTop = isOver ? gh + (op.elev | 0) * ELEV_H : gh + (op.elev | 0) * ELEV_H;
      const w = def.width + 0.4;
      const alongX = isOver ? op.axis === 0 : (op.elev | 0) > 0 ? true : false;
      const box = new THREE.BoxGeometry(1, 1, 1);
      const m = new THREE.Mesh(box, op.blocked ? badMat : isOver ? overMat : okMat);
      const hgt = isOver ? 0.3 : 0.22;
      const sx = alongX ? CELL * 0.98 : w, sz = alongX ? w : CELL * 0.98;
      m.scale.set(sx, hgt, sz);
      m.position.set(px, yTop + 0.08 + hgt / 2, pz);
      m.renderOrder = 8;
      grp.add(m);
    }
    grp.visible = true;
    void c;
  }

  clearInterchangePreview() { if (this.icPreview) this.icPreview.visible = false; }

  onFacilityBuilt() { this._dirty.facilities = true; }
  onFacilityRemoved() { this._dirty.facilities = true; }

  // =====================================================================
  // 视图模式
  // =====================================================================
  setViewMode(mode) {
    this.viewMode = mode;
    this._viewDef = VIEW_BY_KEY[mode] || VIEW_BY_KEY.none;
    this._syncBlockOpacity();
    this._rebuildOverlay();
    this._recolorBlocks();
    this._applyViewTint();
    this._applyRoadTint();
    // 车流只在白模/交通视图下显示
    this._vehVisible = mode === 'none' || mode === 'traffic';
    this._syncFacRings();
  }

  /** 道路着色模式：交通视图按拥堵着色；白模/分区保持原色；其它专题视图压暗为中性灰 */
  _roadMode() {
    const m = this.viewMode;
    if (m === 'traffic') return 'traffic';
    if (m === 'none' || m === 'zone') return 'normal';
    return 'dim';
  }

  /** 单格道路颜色（供整格路带 / 曲线 ribbon 共用） */
  _roadColor(i, lvl) {
    const m = this._roadMode();
    if (m === 'traffic') {
      const cc = Math.min(1, this.city.congestion[i] || 0);
      return [0.2 + 0.74 * cc, 0.75 - 0.5 * cc, 0.42 - 0.28 * cc];
    }
    const vd = this._viewDef;
    if (m === 'dim' && vd && vd.roadColor) return vd.roadColor(this.city, i, lvl);
    if (m === 'dim') return DIM_ROAD[lvl] || DIM_ROAD[1];
    const def = ROAD_DEF[lvl];
    return def.rgb || (def.rgb = hexToRgb(def.color));
  }

  /** 建筑着色：白模/分区保留灰白；交通视图压成浅灰；其它专题视图退成浅灰白模底，让热力图成为主体 */
  /**
   * 建筑视图着色：
   *   - 白模/分区：用模型自带顶点色（墙/屋顶/窗带明暗）
   *   - 交通：整体压成浅灰
   *   - 其他专题视图：退成浅灰白模底，让地面热力图成为主体
   * 实现方式：统一实例色乘子（0..1.2），白模=1，其余=偏灰的 0.9 左右。
   */
  _applyViewTint() {
    const mode = this.viewMode;
    const plain = mode === 'none' || mode === 'zone';
    const traffic = mode === 'traffic';
    // 白模：保留模型顶点色（实例色 = 1）；交通/专题：实例色压成中性灰
    const mul = plain ? 1 : traffic ? 0.92 : 0.97;
    for (const key of this._bldOrder) {
      for (const map of [this.bldMeshes, this.bldLodMeshes]) {
        const mesh = map && map[key];
        if (!mesh) continue;
        const arr = mesh.instanceColor.array;
        const n = mesh.count;
        const base = mesh.userData.base;
        for (let k = 0; k < n; k++) {
          const br = base ? base[k * 3] : arr[k * 3], bg = base ? base[k * 3 + 1] : arr[k * 3 + 1], bb2 = base ? base[k * 3 + 2] : arr[k * 3 + 2];
          arr[k * 3] = br * mul; arr[k * 3 + 1] = bg * mul; arr[k * 3 + 2] = bb2 * mul;
        }
        mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  _applyRoadTint() {
    this.roadTint = null;
    this._recolorRoads();
  }

  /**
   * 重建红绿灯：每个装灯路口放 4 组横向圆形三色灯盘（对应 4 个驶入方向 N/E/S/W）。
   * 每组灯盘（总体约 1.7 世界单位宽、0.4 高，像真实路口的横式信号灯）：
   *   - 红 / 黄 / 绿 三个等径圆形灯面（半径 0.29）
   *   - 深色圆形背板 + 横梁灯箱 + 立在路口角上的灯杆
   *   - 灯面法线朝向该方向的来车；灯杆立在来车方向右侧路缘角上，灯箱向路缘上方伸出
   * 每帧 _updateSignals() 按 signals.js 的四向独立相位更新每个灯面的颜色（红/绿/黄/暗）。
   */
  _rebuildSignals() {
    const c = this.city;
    this._invalidateSignalPlans();
    this._clearSignals();
    const MLs = c.ownedMapList || [];
    const dummy = this._sigDummy;
    let lampK = 0, poleK = 0, barK = 0, offK = 0;
    // 灯箱：标准横式三灯（红 / 黄 / 绿 三个等径圆灯），直径 0.58、间距 0.70，互不重叠
    //   早期版本在绿灯右侧另加了一枚更小的「右转小圆」，绿灯亮时它也跟着亮，看起来像「两个绿圈」——
    //   现已去掉，每个方向只保留标准三灯（红黄绿各一个）。
    const LAMP_R = 0.29;
    const OFF_OFF = [-0.70, 0.0, 0.70];      // 红 / 黄 / 绿 相对灯箱中心的横向偏移
    const BOX_CX = 0.30, BOX_W = 2.16, BOX_H = 0.84, BOX_D = 0.26;
    const ARM_LEN = 0.92;
    // 四个方向灯组：来车从哪侧驶入 → 灯面朝那侧；灯杆立在来车方向右侧路缘角上
    const groups = [
      { dir: 'N', bit: 1, corner: [-1, -1], yaw: Math.PI },
      { dir: 'E', bit: 2, corner: [1, -1], yaw: Math.PI / 2 },
      { dir: 'S', bit: 4, corner: [1, 1], yaw: 0 },
      { dir: 'W', bit: 8, corner: [-1, 1], yaw: -Math.PI / 2 },
    ];
    for (let q = 0; q < MLs.length; q++) {
      const i = MLs[q];
      const sv = c.signal ? (c.signal[i] | 0) : 0;
      if (sv !== 1 && sv !== 2) continue;
      // 立交模板内部的路口：已按立交自动关闭红绿灯（signal=2 且 icMask=1）→ 不画信号灯杆
      if (sv === 2 && c.icMask && c.icMask[i]) continue;
      const enabled = sv === 1;
      const x = i % GRID, y = (i / GRID) | 0;
      const px = wx(x), pz = wz(y);
      const gyS = this.groundY(i);
      const elev = c.roadElev ? (c.roadElev[i] | 0) : 0;
      // 灯杆底部落在路面高程上（地面路 = 纵断面设计高程 deck；高架 = 地形 + 桥高）
      const baseY = elev ? gyS + elev * ELEV_H : (c.roadDeck && c.roadDeck[i] > -900 ? c.roadDeck[i] : gyS);
      const mask = (c.juncMask && c.juncMask[i]) || c.roadMask[i] || 15;
      // 路缘位置：由路口内最宽道路宽度决定（灯杆不侵入行车道）
      const def = ROAD_DEF[c.road[i]] || ROAD_DEF[1];
      const curb = Math.min(0.5, Math.max(0.32, (def.width / CELL) * 0.5 + 0.06));
      const headY = baseY + 2.85;
      const poleTop = headY + 0.42;
      const poleH = poleTop - gyS;
      const obj = { i, x, y, enabled, groups: [] };
      for (let gi = 0; gi < 4; gi++) {
        const gr = groups[gi];
        if (!(mask & gr.bit)) { obj.groups.push(null); continue; }
        const poleX = px + gr.corner[0] * curb * CELL, poleZ = pz + gr.corner[1] * curb * CELL;
        const nx = Math.sin(gr.yaw), nz = Math.cos(gr.yaw);   // 灯面法线（朝来车）
        const rx = Math.cos(gr.yaw), rz = -Math.sin(gr.yaw);  // 灯箱横向右方向
        // 悬臂：从灯杆顶端向路口内侧水平伸出
        const hx = poleX - rx * ARM_LEN, hz = poleZ - rz * ARM_LEN;
        // 灯杆（圆柱，底面落地）
        dummy.position.set(poleX, gyS + poleH * 0.5, poleZ);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1.15, poleH / 3.0, 1.15);
        dummy.updateMatrix();
        if (poleK < this._sigPoleMesh.instanceMatrix.count) this._sigPoleMesh.setMatrixAt(poleK++, dummy.matrix);
        // 悬臂（横杆）
        dummy.position.set(poleX - rx * (ARM_LEN * 0.5), headY + 0.36, poleZ - rz * (ARM_LEN * 0.5));
        dummy.rotation.set(0, gr.yaw, 0);
        dummy.scale.set(ARM_LEN + 0.1, 0.12, 0.12);
        dummy.updateMatrix();
        if (barK < this._sigBarMesh.instanceMatrix.count) this._sigBarMesh.setMatrixAt(barK++, dummy.matrix);
        // 灯箱外壳（背面/侧面为深灰盒体）
        dummy.position.set(hx + rx * BOX_CX - nx * 0.02, headY, hz + rz * BOX_CX - nz * 0.02);
        dummy.rotation.set(0, gr.yaw, 0);
        dummy.scale.set(BOX_W, BOX_H, BOX_D);
        dummy.updateMatrix();
        if (barK < this._sigBarMesh.instanceMatrix.count) this._sigBarMesh.setMatrixAt(barK++, dummy.matrix);
        // 前面板（比外壳略小、略亮一点的深色板，让灯面像嵌在灯箱里）
        dummy.position.set(hx + rx * BOX_CX + nx * (BOX_D * 0.5 + 0.005), headY, hz + rz * BOX_CX + nz * (BOX_D * 0.5 + 0.005));
        dummy.rotation.set(0, gr.yaw, 0);
        dummy.scale.set(BOX_W - 0.14, BOX_H - 0.14, 0.04);
        dummy.updateMatrix();
        if (barK < this._sigBarMesh.instanceMatrix.count) this._sigBarMesh.setMatrixAt(barK++, dummy.matrix);
        // 底部遮阳檐（细长条，伸出灯面一点，增加层次）
        dummy.position.set(hx + rx * BOX_CX + nx * (BOX_D * 0.5 + 0.14), headY + BOX_H * 0.5 + 0.03, hz + rz * BOX_CX + nz * (BOX_D * 0.5 + 0.14));
        dummy.rotation.set(0, gr.yaw, 0);
        dummy.scale.set(BOX_W - 0.06, 0.06, 0.3);
        dummy.updateMatrix();
        if (barK < this._sigBarMesh.instanceMatrix.count) this._sigBarMesh.setMatrixAt(barK++, dummy.matrix);
        if (!enabled) {
          // 关闭状态：不点灯；灯箱下方挂一块亮黄小牌提示（灯面保持暗色圆）
          dummy.position.set(hx + rx * BOX_CX + nx * (BOX_D * 0.5 + 0.03), headY - BOX_H * 0.5 - 0.24, hz + rz * BOX_CX + nz * (BOX_D * 0.5 + 0.03));
          dummy.rotation.set(0, gr.yaw, 0);
          dummy.scale.set(1.0, 0.3, 0.06);
          dummy.updateMatrix();
          if (offK < this._sigOffMesh.instanceMatrix.count) this._sigOffMesh.setMatrixAt(offK++, dummy.matrix);
        }
        // 灯面（红 / 黄 / 绿 三个等径圆灯），贴在灯箱正面
        const entries = [];
        const faceX = hx + rx * BOX_CX + nx * (BOX_D * 0.5 + 0.065), faceZ = hz + rz * BOX_CX + nz * (BOX_D * 0.5 + 0.065);
        const allOff = OFF_OFF.slice(0, SIGNAL_LAMPS_PER_GROUP).map((off) => ({ off, r: LAMP_R }));
        for (const sp of allOff) {
          dummy.position.set(faceX + rx * sp.off, headY, faceZ + rz * sp.off);
          dummy.rotation.set(0, gr.yaw, 0);
          dummy.scale.set(sp.r, sp.r, 1);
          dummy.updateMatrix();
          if (lampK < this._sigCap) {
            this._sigLampMesh.setMatrixAt(lampK, dummy.matrix);
            const cols = this._sigLampMesh.instanceColor.array;
            cols[lampK * 3] = 0.075; cols[lampK * 3 + 1] = 0.09; cols[lampK * 3 + 2] = 0.105;
            entries.push(lampK);
            lampK++;
          }
          // 容量耗尽：不再多记灯面（否则 entries 里越界的索引会被 _updateSignals 写坏颜色/读到未初始化矩阵）
        }
        obj.groups.push({ dir: gr.dir, lamps: entries });
      }
      this._signalObjs.push(obj);
    }
    // 灯面计数不能超过容量（灯杆/横梁同理：超出的实例不画，count 夹到容量内）
    lampK = Math.min(lampK, this._sigLampMesh.instanceMatrix.count);
    this._sigLampMesh.count = Math.min(lampK, this._sigLampMesh.instanceMatrix.count);
    this._sigBackMesh.count = 0;
    this._sigPoleMesh.count = Math.min(poleK, this._sigPoleMesh.instanceMatrix.count);
    this._sigBarMesh.count = Math.min(barK, this._sigBarMesh.instanceMatrix.count);
    if (this._sigOffMesh) { this._sigOffMesh.count = offK; this._sigOffMesh.instanceMatrix.needsUpdate = true; }
    this._sigLampMesh.instanceMatrix.needsUpdate = true;
    this._sigLampMesh.instanceColor.needsUpdate = true;
    this._sigPoleMesh.instanceMatrix.needsUpdate = true;
    this._sigBarMesh.instanceMatrix.needsUpdate = true;
    this._signalCount = this._signalObjs.filter((o) => o.enabled).length;
    this._invalidateSignalPlans();
  }

  /**
   * 每帧切换红绿灯灯色（四向独立）：
   *   每个路口的每个方向组：红/黄/绿三个圆灯按 signals.signalCycleAt 的状态点亮（亮色=高饱和，灭灯=暗炭灰）。
   *   状态切换清晰：绿 → 黄 → 全红（各向都红）→ 下一方向绿。
   */
  _updateSignals() {
    if (!this._sigLampMesh || !this._signalObjs || this._signalObjs.length === 0) return;
    const c = this.city;
    const t = this._simT || 0;
    const cols = this._sigLampMesh.instanceColor.array;
    // 亮灯用高饱和纯色（场景开了 ACES 色调映射，低饱和色会被洗成粉/灰）
    const ON = { red: [1.0, 0.06, 0.03], yellow: [1.0, 0.72, 0.02], green: [0.05, 0.95, 0.26] };
    const OFF = [0.07, 0.085, 0.10];
    // 配时缓存：signalCycleAt 每次都会重算 signalPlan（按拥堵重新分配绿灯，含数组分配）。
    // 大城 4000+ 个路口每帧重算 ≈ 2ms/帧；这里把配时缓存到路口对象上、每 ~1 秒刷新一次。
    const nowMs = this._time * 1000;
    const needPlan = this._sigPlanT === undefined || nowMs - this._sigPlanT > 1000 || nowMs < this._sigPlanT;
    if (needPlan) this._sigPlanT = nowMs;
    for (let q = 0; q < this._signalObjs.length; q++) {
      const o = this._signalObjs[q];
      if (!o.enabled) continue;
      if (needPlan || !o.plan) {
        o.plan = signalPlan(c, o.i);
        const reps = c.junctionRepOf ? c.junctionRepOf(o.i) : -1;
        o.planCell = reps >= 0 ? reps : o.i;
        o.planOff = signalOffsetFrac(o.planCell);
      }
      const pl = o.plan;
      const g = pl.g, y = pl.y, r = pl.r, T = pl.T, order = pl.order;
      const m = order.length;
      if (m === 0) continue;
      // 相位位置：与 signalCycleAt 完全同一公式（(t + offset·T) % T）
      const p0 = (((t + o.planOff * T) % T) + T) % T;
      // 激活方向与状态（全红段 active = -1）；hit = 至少命中一个相位段（区分“全红段命中”与“浮点兜底”）
      let active = -1, activeState = 'red', hit = false;
      let acc = 0;
      for (let k = 0; k < m; k++) {
        const di = order[k];
        const seg = g[di] + y + r;
        if (p0 < acc + g[di]) { active = di; activeState = 'green'; hit = true; break; }
        if (p0 < acc + g[di] + y) { active = di; activeState = 'yellow'; hit = true; break; }
        if (p0 < acc + seg) { active = -1; activeState = 'red'; hit = true; break; }
        acc += seg;
      }
      if (!hit && m > 0) { active = order[0]; activeState = 'green'; } // 浮点兜底：p0 ≥ 周期总长 → 回到第一相位（与 signalCycleAt 一致）
      for (let gi = 0; gi < 4; gi++) {
        const gp = o.groups[gi];
        if (!gp) continue;
        // 该方向是否有路（在 order 里）→ 无路方向灯面保持暗色
        const di = SIG_DIRS.indexOf(gp.dir);
        let inOrder = false;
        for (let k = 0; k < m; k++) if (order[k] === di) { inOrder = true; break; }
        const st = !inOrder ? 'off' : (di === active ? activeState : 'red');
        const [redI, yelI, grnI] = gp.lamps;
        const set = (idx, rgb) => { cols[idx * 3] = rgb[0]; cols[idx * 3 + 1] = rgb[1]; cols[idx * 3 + 2] = rgb[2]; };
        set(redI, st === 'red' ? ON.red : OFF);
        set(yelI, st === 'yellow' ? ON.yellow : OFF);
        set(grnI, st === 'green' ? ON.green : OFF);
      }
    }
    this._sigLampMesh.instanceColor.needsUpdate = true;
  }

  /** 设施覆盖环：悬停设施优先；否则按当前视图显示对应覆盖类别的设施 */
  _syncFacRings(hoverIdx) {
    const def = this._viewDef;
    const rings = (def && def.rings) || [];
    for (let k = 0; k < this.facMeshes.length; k++) {
      const fm = this.facMeshes[k];
      const fd = FAC_DEF[fm.type];
      let show = false;
      if (hoverIdx !== undefined) show = k === hoverIdx;
      else if (rings.length) show = rings.includes(fd.cov || '');
      fm.ring.visible = show;
      if (show) {
        const st = facStat(fd, fm.lv);
        const r2 = Math.max(1, st.radius * CELL);
        // 环半径随等级变化（升级后半径扩大）：重设几何只在半径变化时
        if (!fm._ringR || Math.abs(fm._ringR - r2) > 0.01) {
          fm._ringR = r2;
          fm.ring.geometry.dispose();
          fm.ring.geometry = new THREE.RingGeometry(r2 - 0.55, r2, 72);
        }
      }
    }
  }

  // =====================================================================
  // 帧更新
  // =====================================================================
  frameUpdate(dt, viewMode, city) {
    this._frame++;
    this._time += dt;

    // 1) 道路 / 建筑 / 设施 / 分区 需要时重建（签名检测）
    //    间隔自适应：大城（建筑/道路很多）签名扫描本身就要几毫秒，改为 12~24 帧扫一次；
    //    建筑等级/风格变化间隔约 1 秒（grow），慢一点无感；道路/设施/分区变化在交互后本就会触发 rebuildAll。
    //    被外部清空签名（交互后强制刷新）或标记底图脏时，下一帧立即扫描，不等待间隔。
    const nScan = this.city && this.city.ownedZoneList && this.city.ownedZoneList.length > 50000 ? 24 : (this.city && this.city.ownedZoneList && this.city.ownedZoneList.length > 12000 ? 12 : 3);
    const forceScan = this._dirtyBlocks || this._lastRoadSig === '' || this._lastBldSig === '' || this._lastFacSig === '' || this._lastRouteSig === '';
    if (forceScan || this._frame % nScan === 0) {
      const sig = this._signatures();
      // 地形变化（地形编辑）：重建地表高度/顶点色 + 让道路/建筑/设施贴到新地面
      if (sig.terrSig !== this._lastTerrSig) {
        this._lastTerrSig = sig.terrSig;
        this._rebuildTerrain();
        this._lastRoadSig = ''; this._lastBldSig = ''; this._lastFacSig = '';
      }
      if (sig.facSig !== this._lastFacSig) { this._lastFacSig = sig.facSig; this._rebuildFacilities(); this._syncFacRings(); }
      if (sig.roadSig !== this._lastRoadSig) { this._lastRoadSig = sig.roadSig; this._rebuildRoads(true); this._rebuildTracks(); this._rebuildTunnels(); this._rebuildSignals(); }
      if (sig.routeSig !== this._lastRouteSig) { this._lastRouteSig = sig.routeSig; this._rebuildRoutes(); }
      if (sig.connSig !== this._lastConnSig) { this._lastConnSig = sig.connSig; this._rebuildConnections(); }
      if (sig.bldSig !== this._lastBldSig) { this._lastBldSig = sig.bldSig; this._rebuildBuildings(); }
      // 分区变化会改变地块底图：用 zone 签名判断（便宜，只扫已拥有分区格）
      const zs = sig.zoneSig;
      if (this._dirtyBlocks || zs !== this._lastZoneSig) { this._dirtyBlocks = false; this._lastZoneSig = zs; this._rebuildBlocks(); }
    }

    // 2) 热力图：每 6 帧按最新模拟场重算一次（48×48 像素，开销极小）
    if (this._viewDef && this._viewDef.sample && this._frame % 6 === 0) {
      this._rebuildOverlay();
      if (this._roadMode() === 'traffic') this._recolorRoads();
      this._applyViewTint();
    }

    // 3) 设施覆盖环：悬停时显示该设施；专题视图下显示对应类别的设施覆盖环
    if (this._hover >= 0 && this._frame % 4 === 0) this._syncFacRings(this.city.facIdx[this._hover]);
    else if (this._frame % 30 === 0) this._syncFacRings();

    // 4) 车辆微仿真 + 渲染（白模与交通视图显示；专题视图隐藏车辆以免干扰热力图）
    const showVeh = this.viewMode === 'none' || this.viewMode === 'traffic';
    for (const k of Object.keys(this.vehicleMeshes)) this.vehicleMeshes[k].visible = showVeh;
    // 微仿真始终推进（隐藏时也保持车流连续，切回视图不会“跳一下”）；暂停时 timeScale=0 → 不推进
    this._updateVehicles(dt);

    // 4.5) 红绿灯相位动画（四向独立 + 红/黄/绿三色圆灯）
    this._updateSignals();
    // 4.55) 火灾标记（火苗锥体，随火势变大；每帧重建很轻）
    this.setFireMarks(city ? city.fires : (this.city ? this.city.fires : null));

    // 4.6) 楼体施工生长动画 + 塔吊作业（每帧推进）；设施新建/升级的段状生长动画
    if (this._bldInst.length && (this._growShown > 0 || this._frame % 10 === 0)) this._updateGrow();
    this._updateFacGrow();

    // 4.65) 建筑精细/LOD 切换（远景或大城自动切 LOD，降低三角形量）
    this._applyBldLod();

    // 4.7) 城市连接口箭头动画（底座呼吸 + 小箭头流动）
    this._updateConnections(dt);

    // 5) 轻微动态：太阳目标跟随相机中心（避免阴影范围飘出）
    const tg = this.controlsTarget || null;
  }

  /** 每帧同步 App 的相机中心给阴影（可选） */
  setShadowFocus(x, z) {
    if (!this.sun) return;
  }
}

function hexToRgb(hex) {
  const col = new THREE.Color();
  col.setHex(hex, THREE.SRGBColorSpace);
  return [col.r, col.g, col.b];
}

// 小工具：缓存 BoxGeometry
class BoxGeometryCache {
  constructor(w, h, d) { this.geo = new THREE.BoxGeometry(w, h, d); }
}

// 程序化建筑模型库（白模风：盒体 / 圆柱 / 圆锥台 / 球体 / 双坡顶拼装 + 顶点色）
// 三类分区有各自的「造型语言 + 配色 + 专属构件」，远看近看都能区分：
//   R 住宅：暖米白墙面 + 砖红/石板瓦坡屋顶 + 阳台列 / 门廊 / 烟囱 / 屋顶水箱 / 前院绿篱
//   C 商业：冷白浅灰墙面 + 大面积蓝玻璃橱窗与幕墙 + 亮色雨棚 / 灯箱招牌 / 竖招牌 / 屋顶广告牌
//   I 工业：水泥灰/金属板墙面 + 锯齿采光屋顶 / 烟囱 / 储罐 / 球罐 / 管廊 / 集装箱 / 装卸货台
// 每个模型在「1×1 地块」本地坐标系建模：x∈[-0.5,0.5] 沿街、z∈[-0.5,0.5] 进深，
// z = -0.5 为临街正面（所有挑出构件如雨棚/阳台/门廊都在 -z 一侧，且不越过 ±0.5 的边界）。
// 渲染层把模型实例化到实际地块（沿街宽 a×进深 d），只有 x/z 被缩放，y（高度）不缩放。
import * as THREE from 'three';

const G_BOX = new THREE.BoxGeometry(1, 1, 1);
const G_CYL = new THREE.CylinderGeometry(0.5, 0.5, 1, 10);
const G_CYL6 = new THREE.CylinderGeometry(0.5, 0.5, 1, 6);
const G_CONE = new THREE.ConeGeometry(0.5, 1, 10);
const G_CONE4 = new THREE.ConeGeometry(0.5, 1, 4);
const G_FRUSTUM = new THREE.CylinderGeometry(0.33, 0.5, 1, 10); // 圆锥台（上细下粗）
const G_SPHERE = new THREE.SphereGeometry(0.5, 8, 6);

function gableGeometry() {
  // 三棱柱（双坡屋顶）：底宽 1(x)、高 1(y)、进深 1(z)，底在 y=0，屋脊沿 z 方向
  const p = [];
  const a = [-0.5, 0, -0.5], b = [0.5, 0, -0.5], c = [0, 1, -0.5];
  const d = [-0.5, 0, 0.5], e = [0.5, 0, 0.5], f = [0, 1, 0.5];
  const tri = (...v) => p.push(...v[0], ...v[1], ...v[2]);
  tri(a, c, b); tri(d, e, f);           // 前后三角
  tri(a, d, f); tri(a, f, c);           // 左坡
  tri(b, c, f); tri(b, f, e);           // 右坡
  tri(a, b, e); tri(a, e, d);           // 底面
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.computeVertexNormals();
  return g;
}
const G_GABLE = gableGeometry();

// =====================================================================
// 配色表（白模风：低饱和 + 少量语义色；三个分区主色调明显不同）
// =====================================================================
const C = {
  // ---- 通用 ----
  concrete: 0xc9cbc8, dark: 0x4a525e, metal: 0xa8b0b9, frame: 0xb7c1cb, white: 0xf7f6f1,
  win: 0x7d9db6, winD: 0x5f7f99, glass: 0x8fbcdc, glassD: 0x648fae, solar: 0x3d5873,
  // ---- 住宅 R（暖） ----
  rWall1: 0xf4eee2, rWall2: 0xecdfcb, rWall3: 0xe6d5bb, rWallBrick: 0xd2a184, rWallGrey: 0xe2dcd2,
  rRoof1: 0xc26b4b, rRoof2: 0x8a6858, rRoof3: 0x6c7b8a,
  rTrim: 0xd6c9b2, rTimber: 0x8f6f52, rBalcony: 0xe6ddca, rRail: 0x9ba4ac, rDoor: 0x8a6444,
  hedge: 0x6da55e, tree: 0x5c9a55, treeD: 0x4a8048, trunk: 0x8a6b4a, grass: 0x7cba6c,
  // ---- 商业 C（冷 + 亮色招牌） ----
  cWall1: 0xf0f4f8, cWall2: 0xe1e8f0, cWall3: 0xd6dee8, cMall: 0xe8edf3,
  cCanopy: 0xa9b5c2, cDeck: 0xc7b79a, cGlassCap: 0x6f98b8,
  cSign: 0xf0b23f, cSign2: 0xd6493a, cSign3: 0x3f8368, cAwning: 0xcf6549, cAwning2: 0x3e8090,
  // ---- 工业 I（灰 + 金属 + 警示色） ----
  iWall1: 0xcfcfc7, iWall2: 0xc2c5c3, iWall3: 0xb7bbbf, iMetal: 0xa3acb6, iRoof: 0x959ea8, iRoofD: 0x7a828c,
  iDark: 0x4e5560, iStack: 0x9b9fa6, iStackD: 0x6c727a, iTank: 0xb8bfc7, iPipe: 0xaea696,
  iYellow: 0xdfb03c, iRed: 0xc64e38, iWin: 0x86a7bd, sky: 0xa9d2e8, iSteam: 0xdfe6ec,
  container: [0xd4633e, 0x3f79b6, 0x4f9a5f, 0xd7a23a, 0x8962b4, 0xc4c8cc, 0xc25842],
};

const HEX_CACHE = new Map();
function hexCol(hex) {
  let c = HEX_CACHE.get(hex);
  if (!c) {
    const col = new THREE.Color().setHex(hex >>> 0, THREE.SRGBColorSpace);
    c = [col.r, col.g, col.b];
    HEX_CACHE.set(hex, c);
  }
  return c;
}

function makeBuilder() {
  const parts = [];
  const add = (g, x, yc, z, w, h, d, col, rx = 0, ry = 0, rz = 0) => {
    parts.push({ g, x, y: yc, z, w, h, d, col, rx, ry, rz });
  };
  const b = {
    parts,
    /** 盒体：y 为底面高度 */
    box: (x, y, z, w, h, d, col = C.white) => add(G_BOX, x, y + h / 2, z, w, h, d, col),
    /** 旋转盒：传部件中心高度 */
    rbox: (x, yc, z, w, h, d, col = C.white, ry = 0, rz = 0, rx = 0) => add(G_BOX, x, yc, z, w, h, d, col, rx, ry, rz),
    /** 竖圆柱：r 半径、h 高、y 底面 */
    cyl: (x, y, z, r, h, col = C.metal, seg = 10) => add(seg <= 6 ? G_CYL6 : G_CYL, x, y + h / 2, z, r * 2, h, r * 2, col),
    /** 圆锥台（上细下粗，顶径 = 底径 66%） */
    frustum: (x, y, z, rBot, h, col = C.metal) => add(G_FRUSTUM, x, y + h / 2, z, rBot * 2, h, rBot * 2, col),
    /** 圆锥（尖朝上） */
    cone: (x, y, z, r, h, col = C.rRoof1, seg = 10) => add(seg === 4 ? G_CONE4 : G_CONE, x, y + h / 2, z, r * 2, h, r * 2, col),
    /** 双坡屋顶（三棱柱）：y 为檐口底面高度 */
    gable: (x, y, z, w, h, d, col = C.rRoof1) => add(G_GABLE, x, y, z, w, h, d, col),
    /** 球体：yc 为球心高度 */
    sph: (x, yc, z, w, h, d, col = C.metal) => add(G_SPHERE, x, yc, z, w, h, d, col),
  };
  return b;
}

// =====================================================================
// 通用构件
// 坐标约定：x / z 为「归一化地块坐标」（渲染时按地块尺寸缩放），y 为「世界单位」（不缩放）。
// 因此竖向尺寸（层高、窗高、栏板、女儿墙、屋顶设备、烟囱…）都按真实世界单位给值，
// 横向尺寸（墙宽、窗宽、挑出深度）按 0..1 归一化给值。
// =====================================================================

/** 在朝 ±z 的立面上放一排窗：x∈[x0,x1] 均分 n 扇，窗中心高度 y、窗高 h（世界单位） */
function rowZ(b, x0, x1, n, zf, dir, y, h, col = C.win, o = {}) {
  const gap = (x1 - x0) / n;
  const w = o.w || Math.min(0.075, gap * 0.6);
  const fr = o.frame, sy = o.sill;
  for (let k = 0; k < n; k++) {
    const cx = x0 + (k + 0.5) * gap;
    if (fr) b.box(cx, y - h / 2 - 0.09, zf + dir * 0.006, w + 0.035, h + 0.18, 0.012, fr);
    b.box(cx, y - h / 2, zf + dir * 0.012, w, h, 0.016, col);
    if (o.mullion) b.box(cx, y - h / 2, zf + dir * 0.022, 0.014, h, 0.014, fr || C.white);
    if (sy) b.box(cx, y - h / 2 - (fr ? 0.09 : 0), zf + dir * 0.02, w + 0.06, 0.12, 0.04, sy);
  }
}

/** 在朝 ±x 的立面上放一排窗：z∈[z0,z1] 均分 n 扇 */
function rowX(b, z0, z1, n, xf, dir, y, h, col = C.win, o = {}) {
  const gap = (z1 - z0) / n;
  const w = o.w || Math.min(0.06, gap * 0.6);
  const fr = o.frame;
  for (let k = 0; k < n; k++) {
    const cz = z0 + (k + 0.5) * gap;
    if (fr) b.box(xf + dir * 0.006, y - h / 2 - 0.09, cz, 0.012, h + 0.18, w + 0.03, fr);
    b.box(xf + dir * 0.012, y - h / 2, cz, 0.016, h, w, col);
    if (o.sill) b.box(xf + dir * 0.02, y - h / 2 - (fr ? 0.09 : 0), cz, 0.04, 0.12, w + 0.05, o.sill);
  }
}

/** 多层整排窗：y0 为第一层窗中心高度（世界单位） */
function floorsZ(b, x0, x1, n, zf, dir, y0, nf, step, h, col = C.win, o = {}) {
  for (let f = 0; f < nf; f++) rowZ(b, x0, x1, n, zf, dir, y0 + f * step, h, col, o);
}

/** 多层整排侧窗（朝 ±x 的立面）：z∈[z0,z1] 均分 n 扇 —— 与 floorsZ 对应（z 向立面用 floorsZ，x 向立面用 floorsX） */
function floorsX(b, z0, z1, n, xf, dir, y0, nf, step, h, col = C.win, o = {}) {
  for (let f = 0; f < nf; f++) rowX(b, z0, z1, n, xf, dir, y0 + f * step, h, col, o);
}

/** 环绕楼体一圈的横向带（檐口 / 腰线 / 窗槛墙）：y 为带底面高度（世界单位），h 为高度 */
function bandZ(b, cx, cz, w, d, y, h, col, t = 0.03) {
  b.box(cx, y, cz - d / 2 - t / 2, w + 2 * t, h, t, col);
  b.box(cx, y, cz + d / 2 + t / 2, w + 2 * t, h, t, col);
  b.box(cx - w / 2 - t / 2, y, cz, t, h, d, col);
  b.box(cx + w / 2 + t / 2, y, cz, t, h, d, col);
}

/** 屋顶女儿墙：四面矮墙，y 为底面高度，h 世界单位 */
function parapet(b, cx, cz, w, d, y, h = 0.8, col = C.rTrim, t = 0.05) {
  b.box(cx, y, cz - d / 2 + t / 2, w, h, t, col);
  b.box(cx, y, cz + d / 2 - t / 2, w, h, t, col);
  b.box(cx - w / 2 + t / 2, y, cz, t, h, d, col);
  b.box(cx + w / 2 - t / 2, y, cz, t, h, d, col);
}

/** 门（带门框）：y0 为门槛高度，w 归一化宽，h 世界高 */
function doorZ(b, cx, zf, y0, w, h, col = C.rDoor, frame = C.white) {
  if (frame) b.box(cx, y0, zf - 0.008, w + 0.06, h + 0.12, 0.012, frame);
  b.box(cx, y0, zf - 0.018, w, h, 0.016, col);
}

/** 住宅阳台列（每层一块独立挑板 + 实心栏板 + 扶手）：逐层给 x */
function balconies(b, x, zf, yBase, nf, step, w, o = {}) {
  const slab = o.slab || C.rBalcony, rail = o.rail || C.rRail;
  const dep = o.dep || 0.13, rt = o.rt || 0.8;
  for (let k = 0; k < nf; k++) {
    const y = yBase + k * step;
    b.box(x, y, zf - dep / 2, w, 0.16, dep, slab);
    b.box(x, y + 0.16, zf - dep + 0.02, w, rt - 0.12, 0.03, rail);
    b.box(x, y + rt + 0.04, zf - dep + 0.02, w + 0.02, 0.08, 0.05, rail);
  }
}

/** 通长阳台带：每层沿正面挑出一条楼板 + 浅色栏板 + 深色扶手（住宅远景可辨的横向条带） */
function balconyBands(b, x0, x1, zf, yBase, nf, step, o = {}) {
  const w = x1 - x0, cx = (x0 + x1) / 2;
  const slab = o.slab || C.rBalcony, rail = o.rail || C.white;
  const dep = o.dep || 0.11, rt = o.rt || 0.78;
  for (let k = 0; k < nf; k++) {
    const y = yBase + k * step;
    b.box(cx, y, zf - dep / 2, w, 0.16, dep, slab);
    b.box(cx, y + 0.16, zf - dep + 0.02, w, rt - 0.12, 0.028, rail);
    b.box(cx, y + rt + 0.04, zf - dep + 0.02, w + 0.012, 0.08, 0.045, C.rRail);
  }
}

/** 屋顶水箱（支架 + 罐体 + 锥顶）：y 为支架底面高度（世界单位），r 归一化半径，h 世界高度 */
function roofTank(b, x, y, z, r = 0.11, h = 2.2, col = C.metal) {
  const legH = 0.9;
  b.box(x - r * 0.7, y, z, 0.035, legH, 0.035, C.dark);
  b.box(x + r * 0.7, y, z, 0.035, legH, 0.035, C.dark);
  b.box(x, y + legH - 0.1, z, r * 2.1, 0.14, 0.06, C.dark);
  b.cyl(x, y + legH, z, r, h - legH, col, 10);
  b.cyl(x, y + legH + (h - legH) * 0.5, z, r * 1.04, 0.1, C.rRail, 10);
  b.cone(x, y + h, z, r * 1.08, 0.55, C.rRoof3, 10);
}

/** 屋顶空调 / 机组 */
function acBox(b, x, y, z, col = C.metal) {
  b.box(x, y, z, 0.19, 0.9, 0.14, col);
  b.box(x, y + 0.16, z - 0.085, 0.12, 0.58, 0.035, C.dark);
}

/** 屋顶太阳能板（倾斜，带支架） */
function solar(b, x, y, z, w = 0.22, d = 0.16) {
  b.box(x, y, z, w * 0.9, 0.22, 0.05, C.metal);
  b.rbox(x, y + 0.62, z, w, 0.06, d, C.solar, 0, 0, -0.52);
  b.rbox(x, y + 0.66, z - 0.01, w * 0.9, 0.01, d * 0.8, C.glassD, 0, 0, -0.52);
}

/** 小树（住宅前院 / 工业绿化）：s 归一化缩放 */
function tree(b, x, z, s = 1) {
  b.cyl(x, 0, z, 0.022 * s, 1.1 * s, C.trunk, 6);
  b.sph(x, 1.5 * s, z, 0.3 * s, 1.6 * s, 0.3 * s, C.treeD);
  b.sph(x + 0.06 * s, 2.1 * s, z - 0.04 * s, 0.21 * s, 1.2 * s, 0.21 * s, C.tree);
}

/** 临街玻璃店铺橱窗：y0 为窗台高度，h 世界高度；zf 为墙面位置（朝 -z） */
function storefront(b, cx, zf, w, y0, h, o = {}) {
  const gf = o.frame || C.frame, gg = o.glass || C.glass;
  b.box(cx, y0, zf - 0.006, w, h, 0.022, gf);
  b.box(cx, y0 + 0.16, zf - 0.024, w - 0.05, h - 0.32, 0.02, gg);
  const n = Math.max(2, Math.round(w / 0.16));
  for (let k = 1; k < n; k++) b.box(cx - w / 2 + (k * w) / n, y0, zf - 0.036, 0.022, h, 0.02, gf);
  b.box(cx, y0 + h - 0.24, zf - 0.036, w, 0.08, 0.02, gf);
  b.box(cx, y0, zf - 0.036, w, 0.26, 0.028, gf);
  // 横向窗楣
  b.box(cx, y0 + h * 0.5, zf - 0.036, w, 0.06, 0.02, gf);
}

/** 商业雨棚（向街倾斜的棚面 + 前沿垂帘 + 侧支架）：y 为雨棚底面高度（世界单位） */
function awning(b, cx, zf, y, w, o = {}) {
  const col = o.col || C.cAwning, val = o.val || col, d = o.d || 0.22;
  b.rbox(cx, y + 0.04, zf - d / 2 + 0.02, w, 0.12, d, col, 0, 0, -0.36);
  b.box(cx, y - 0.42, zf - d + 0.03, w, 0.42, 0.03, val);
  b.box(cx - w / 2 + 0.025, y - 0.3, zf - 0.03, 0.03, 0.5, 0.06, C.cCanopy);
  b.box(cx + w / 2 - 0.025, y - 0.3, zf - 0.03, 0.03, 0.5, 0.06, C.cCanopy);
}

/** 屋顶广告牌（面向街面 -z）：立柱 + 边框牌面 + 内嵌亮面；y 为底面高度，h 世界高度 */
function roofSign(b, cx, y, cz, w, h, col = C.cSign, inner = C.white) {
  const legH = Math.max(0.8, h * 0.22);
  b.box(cx - w * 0.34, y, cz + 0.04, 0.05, legH, 0.06, C.cCanopy);
  b.box(cx + w * 0.34, y, cz + 0.04, 0.05, legH, 0.06, C.cCanopy);
  b.box(cx - w * 0.34, y + 0.2, cz + 0.04, 0.05, 0.1, 0.06, C.cCanopy);
  b.box(cx + w * 0.34, y + 0.2, cz + 0.04, 0.05, 0.1, 0.06, C.cCanopy);
  b.box(cx, y + legH, cz, w, h - legH, 0.08, col);
  b.box(cx, y + legH + (h - legH) * 0.26, cz - 0.05, w * 0.74, (h - legH) * 0.5, 0.03, inner);
  b.box(cx, y + legH + (h - legH) * 0.26, cz + 0.05, w * 0.74, (h - legH) * 0.5, 0.03, inner);
}

/** 竖招牌（垂直立面挑出，两面都有亮色面板）：y 为底面高度，h 世界高度 */
function bladeSign(b, x, y, zf, h, w = 0.07, d = 0.18, col = C.cSign2, inner = C.cSign) {
  const zc = zf - 0.04 - d / 2;
  b.box(x, y + h - 0.2, zf - 0.04, 0.035, 0.12, 0.14, C.cCanopy);
  b.box(x, y + 0.06, zf - 0.04, 0.035, 0.12, 0.12, C.cCanopy);
  b.box(x, y, zc, w, h, d, col);
  b.box(x + w / 2 + 0.006, y + 0.2, zc, 0.012, h - 0.4, d - 0.055, inner);
  b.box(x - w / 2 - 0.006, y + 0.2, zc, 0.012, h - 0.4, d - 0.055, inner);
}

/** 玻璃幕墙塔身：主体玻璃 + 每层窗槛墙 + 竖向竖梃；y0 底面高度，step 层高（世界单位）→ 返回顶部高度 */
function glassTower(b, cx, cz, w, d, y0, floors, step, o = {}) {
  const gg = o.glass || C.glass, sp = o.spandrel || C.cWall1, mull = o.mull || C.frame;
  const h = floors * step;
  b.box(cx, y0, cz, w, h, d, gg);
  for (let f = 0; f < floors; f++) bandZ(b, cx, cz, w, d, y0 + f * step, 0.62, sp, 0.012);
  const n = Math.max(2, Math.round(w / 0.17));
  for (let k = 0; k <= n; k++) {
    const x = cx - w / 2 + (k * w) / n;
    b.box(x, y0, cz - d / 2 - 0.016, 0.02, h, 0.022, mull);
    b.box(x, y0, cz + d / 2 + 0.016, 0.02, h, 0.022, mull);
  }
  const m = Math.max(2, Math.round(d / 0.17));
  for (let k = 0; k <= m; k++) {
    const z = cz - d / 2 + (k * d) / m;
    b.box(cx - w / 2 - 0.016, y0, z, 0.022, h, 0.02, mull);
    b.box(cx + w / 2 + 0.016, y0, z, 0.022, h, 0.02, mull);
  }
  return y0 + h;
}

/** 锯齿形采光屋顶（工业厂房）：n 个双坡锯齿 + 每个左坡一条玻璃采光带；h 为锯齿高（世界单位） */
function sawtooth(b, cx, y, cz, w, d, n, h, roof = C.iRoof, sky = C.sky) {
  const sw = w / n;
  const hyp = Math.hypot(sw / 2, h);
  const ang = Math.atan2(h, sw / 2);
  const nx = -Math.sin(ang), ny = Math.cos(ang);
  for (let k = 0; k < n; k++) {
    const x = cx - w / 2 + sw * (k + 0.5);
    b.gable(x, y, cz, sw * 1.004, h, d, roof);
    b.rbox(x - sw / 4 + nx * 0.035, y + h / 2 + ny * 0.035, cz, hyp * 0.74, 0.06, d * 0.86, sky, 0, ang, 0);
  }
}

/** 工业烟囱：圆锥台 + 警示色环 + 顶部筒口；r 归一化半径，h 世界高度 */
function stack(b, x, y, z, r, h, col = C.iStack, band = C.iRed) {
  b.frustum(x, y, z, r, h, col);
  b.cyl(x, y + h * 0.78, z, r * 0.76, 0.5, band, 8);
  b.cyl(x, y + h, z, r * 0.64, 0.3, C.iDark, 8);
}

/** 立式储罐：圆柱罐体 + 环箍 + 锥顶 + 侧爬梯；r 归一化半径，h 世界高度 */
function tank(b, x, y, z, r, h, col = C.iTank) {
  b.cyl(x, y, z, r, h, col, 10);
  b.cyl(x, y + h * 0.32, z, r * 1.03, 0.24, C.iMetal, 10);
  b.cyl(x, y + h * 0.66, z, r * 1.03, 0.24, C.iMetal, 10);
  b.cyl(x, y + h - 0.28, z, r * 1.05, 0.3, C.iMetal, 10);
  b.cone(x, y + h, z, r * 0.96, r * 4.5 + 0.5, C.iRoof, 10);
  b.box(x + r * 0.98, y, z, 0.045, h * 0.9, 0.05, C.iMetal);
}

/** 球罐（化工）：球体 + 赤道箍 + 支腿；r 归一化半径，yc 球心高度（世界单位） */
function ballTank(b, x, yc, z, r, col = C.iTank) {
  const R = r * 1.9;
  b.sph(x, yc, z, r * 2, R, r * 2, col);
  b.cyl(x, yc - 0.16, z, r * 0.99, 0.32, C.iMetal, 10);
  b.cyl(x, yc + R * 0.3, z, r * 0.52, 0.34, C.iMetal, 8);
  for (const dx of [-r * 0.55, r * 0.55]) for (const dz of [-r * 0.55, r * 0.55]) {
    b.box(x + dx, 0, z + dz, 0.055, yc - R * 0.3, 0.055, C.iMetal);
  }
}

/** 筒仓（粮食/水泥）：圆柱仓体 + 环箍 + 顶部仓室 + 锥顶；r 归一化半径，h 世界高度 */
function silo(b, x, y, z, r, h, col = C.iTank) {
  b.cyl(x, y, z, r, h, col, 10);
  b.cyl(x, y + h * 0.45, z, r * 1.03, 0.26, C.iMetal, 10);
  b.cyl(x, y + h - 0.28, z, r * 1.04, 0.3, C.iMetal, 10);
  b.cyl(x, y + h, z, r, 1.1, C.iMetal, 10);
  b.cone(x, y + h + 1.1, z, r * 1.05, 1.3, C.iRoof, 10);
}

/** 冷却塔：上细下粗的筒体 + 顶环 + 蒸汽口；r 归一化半径，h 世界高度 */
function coolingTower(b, x, y, z, r, h, col = C.iWall2) {
  b.frustum(x, y, z, r, h, col);
  b.cyl(x, y + h - 0.4, z, r * 0.73, 0.42, C.iMetal, 10);
  b.cyl(x, y + h - 0.06, z, r * 0.6, 0.1, C.iSteam, 10);
}

/** 集装箱（带波纹肋条）：w/d 归一化，h 世界高度（约 1.4） */
function container(b, x, y, z, w, h, d, col) {
  b.box(x, y, z, w, h, d, col);
  b.box(x, y + h * 0.28, z, w + 0.014, 0.11, d + 0.014, C.iRoofD);
  b.box(x, y + h * 0.68, z, w + 0.014, 0.11, d + 0.014, C.iRoofD);
  b.box(x, y, z, w + 0.008, 0.1, d + 0.008, C.iRoofD);
  b.box(x, y + h - 0.1, z, w + 0.008, 0.1, d + 0.008, C.iRoofD);
}

/** 水平管道（沿 x 或沿 z）：方截面管 + 支墩 */
function pipeX(b, x0, x1, y, z, r = 0.035, col = C.iPipe) {
  b.box((x0 + x1) / 2, y, z, Math.abs(x1 - x0), r * 2.6, r * 2.6, col);
}
function pipeZ(b, z0, z1, y, x, r = 0.035, col = C.iPipe) {
  b.box(x, y, (z0 + z1) / 2, r * 2.6, r * 2.6, Math.abs(z1 - z0), col);
}
/** 管廊支架 */
function pipeRack(b, x, z, y, h = 3.2, r = 0.035) {
  b.box(x, 0, z, 0.055, h, 0.055, C.iMetal);
  b.box(x, y, z - 0.07, 0.06, 0.09, 0.2, C.iMetal);
}

// =====================================================================
// 模型清单（R / C / I 各 16~18 个，每个「分区 × 等级」2~4 个变体）
// 层高约定（世界单位）：住宅层 2.6~2.9；商铺底层 3.8~4.4；办公层 3.0~3.4；厂房层 4.5~5.5
// =====================================================================
function buildModelList() {
  const M = [];
  const add = (key, zone, lv, tags, fn) => { M.push({ key, zone, lv, tags, fn }); };

  // =================================================================
  // 住宅 R：暖米白墙 + 砖红/石板瓦坡屋顶 + 阳台 / 门廊 / 烟囱 / 屋顶水箱 / 前院绿篱
  // =================================================================
  add('r1_0', 'R', 1, ['gable', 'porch', 'chimney', 'hedge'], (b) => {
    const W = 0.60, D = 0.56, cz = 0.12, fr = cz - D / 2; // fr = -0.16
    b.box(0, 0, cz, W + 0.05, 0.5, D + 0.05, C.concrete);
    b.box(0, 0.5, cz, W, 4.2, D, C.rWall1);                    // 檐口 4.7
    b.gable(0, 4.7, cz, W + 0.13, 2.0, D + 0.13, C.rRoof1);    // 屋脊 6.7
    b.box(0.2, 5.1, cz + 0.06, 0.09, 2.5, 0.09, C.rWallBrick); // 烟囱
    b.box(0.2, 7.6, cz + 0.06, 0.13, 0.22, 0.13, C.rRoof2);
    // 门廊：顶板 + 两柱 + 台阶
    b.box(0, 2.9, fr - 0.13, 0.34, 0.16, 0.26, C.rTrim);
    b.box(-0.15, 0, fr - 0.24, 0.05, 2.9, 0.05, C.rTrim);
    b.box(0.15, 0, fr - 0.24, 0.05, 2.9, 0.05, C.rTrim);
    b.box(0, 0, fr - 0.06, 0.24, 0.32, 0.16, C.concrete);
    doorZ(b, 0, fr, 0.5, 0.12, 2.05, C.rDoor);
    // 前窗 + 侧窗
    rowZ(b, -0.28, -0.13, 1, fr, -1, 2.0, 1.5, C.win, { w: 0.1, frame: C.white, sill: C.rTrim, mullion: true });
    rowZ(b, 0.12, 0.28, 1, fr, -1, 2.0, 1.5, C.win, { w: 0.1, frame: C.white, sill: C.rTrim, mullion: true });
    rowX(b, cz - 0.14, cz + 0.06, 1, -W / 2, -1, 2.0, 1.4, C.win, { w: 0.09, sill: C.rTrim });
    rowX(b, cz - 0.14, cz + 0.06, 1, W / 2, 1, 2.0, 1.4, C.win, { w: 0.09, sill: C.rTrim });
    // 前院绿篱 + 树
    b.box(-0.27, 0, fr - 0.2, 0.1, 0.55, 0.07, C.hedge);
    b.box(0.27, 0, fr - 0.2, 0.1, 0.55, 0.07, C.hedge);
    tree(b, -0.38, fr - 0.12, 0.55);
  });

  add('r1_1', 'R', 1, ['bay', 'terrace', 'watertank'], (b) => {
    const W = 0.48, D = 0.54, cz = 0.12, fr = cz - D / 2; // fr = -0.15
    b.box(0, 0, cz, W + 0.03, 0.8, D + 0.03, C.concrete);
    b.box(0, 0.8, cz, W, 6.0, D, C.rWall2);                    // 檐口 6.8
    // 二层凸窗（bay window）
    b.box(0, 1.3, fr - 0.07, 0.26, 2.7, 0.14, C.rWall3);
    rowZ(b, -0.1, 0.1, 1, fr - 0.14, -1, 2.75, 1.7, C.win, { w: 0.17, frame: C.white, mullion: true });
    // 上层两排窗
    rowZ(b, -0.19, 0.19, 2, fr, -1, 4.6, 1.3, C.win, { w: 0.075, frame: C.white, sill: C.rTrim });
    rowZ(b, -0.19, 0.19, 2, fr, -1, 6.1, 1.2, C.win, { w: 0.075, frame: C.white, sill: C.rTrim });
    rowX(b, cz - 0.16, cz + 0.14, 1, -W / 2, -1, 4.6, 1.2, C.win, { w: 0.08, sill: C.rTrim });
    rowX(b, cz - 0.16, cz + 0.14, 1, W / 2, 1, 4.6, 1.2, C.win, { w: 0.08, sill: C.rTrim });
    // 檐口 + 屋顶露台女儿墙
    bandZ(b, 0, cz, W, D, 6.8, 0.36, C.rTrim, 0.03);
    parapet(b, 0, cz, W, D, 7.16, 0.7, C.rTrim, 0.05);
    // 入口小雨棚 + 门
    b.box(0, 3.1, fr - 0.09, 0.3, 0.14, 0.18, C.rTrim);
    doorZ(b, 0, fr, 0.8, 0.12, 2.0, C.rDoor);
    // 屋顶水箱
    roofTank(b, -0.1, 7.16, cz + 0.08, 0.095, 2.1, C.rTrim);
  });

  add('r1_2', 'R', 1, ['gable', 'dormer', 'hedge'], (b) => {
    // 主屋（左）+ 侧翼（右），两段不同坡顶
    b.box(-0.15, 0, 0.12, 0.46, 4.0, 0.52, C.rWall1);
    b.gable(-0.15, 4.0, 0.12, 0.54, 1.9, 0.60, C.rRoof1);
    b.box(0.27, 0, 0.12, 0.32, 3.0, 0.56, C.rWall3);
    b.gable(0.27, 3.0, 0.12, 0.40, 1.5, 0.64, C.rRoof3);
    // 主屋老虎窗
    b.box(-0.15, 4.5, -0.15, 0.15, 1.1, 0.22, C.rWall2);
    b.gable(-0.15, 5.6, -0.15, 0.19, 0.7, 0.26, C.rRoof2);
    rowZ(b, -0.19, -0.11, 1, -0.26, -1, 5.05, 0.75, C.win, { w: 0.075 });
    // 主屋前窗 + 山墙小窗
    rowZ(b, -0.37, -0.23, 1, -0.14, -1, 1.9, 1.5, C.win, { w: 0.1, frame: C.white, sill: C.rTrim, mullion: true });
    rowZ(b, -0.07, 0.07, 1, -0.14, -1, 1.9, 1.5, C.win, { w: 0.1, frame: C.white, sill: C.rTrim, mullion: true });
    rowX(b, -0.04, 0.18, 1, -0.38, -1, 1.9, 1.4, C.win, { w: 0.09, sill: C.rTrim });
    // 侧翼：门 + 门廊
    doorZ(b, 0.27, -0.16, 0.5, 0.13, 2.0, C.rDoor);
    b.box(0.27, 2.7, -0.26, 0.26, 0.16, 0.2, C.rTrim);
    b.box(0.16, 0, -0.25, 0.045, 2.7, 0.045, C.rTrim);
    b.box(0.38, 0, -0.25, 0.045, 2.7, 0.045, C.rTrim);
    // 绿篱 + 烟囱
    b.box(-0.3, 0, -0.18, 0.12, 0.5, 0.06, C.hedge);
    b.box(-0.32, 4.6, 0.2, 0.085, 2.2, 0.085, C.rWallBrick);
  });

  add('r1_3', 'R', 1, ['gable', 'balcony', 'timber', 'chimney'], (b) => {
    const W = 0.56, D = 0.58, cz = 0.1, fr = cz - D / 2; // fr = -0.19
    b.box(0, 0, cz, W + 0.04, 0.5, D + 0.04, C.concrete);
    b.box(0, 0.5, cz, W, 4.6, D, C.rWall1);                    // 檐口 5.1
    // 山墙大坡顶 + 木构架装饰条
    b.gable(0, 5.1, cz, W + 0.18, 2.5, D + 0.2, C.rRoof2);
    for (const x of [-0.23, 0.0, 0.23]) b.box(x, 0.7, fr - 0.012, 0.05, 4.4, 0.035, C.rTimber);
    b.box(0, 2.6, fr - 0.012, W, 0.1, 0.035, C.rTimber);
    b.box(0, 5.14, fr - 0.012, W, 0.1, 0.035, C.rTimber);
    // 二层山墙阳台（木托架 + 实心栏板）
    b.box(-0.25, 2.2, fr - 0.09, 0.05, 0.42, 0.16, C.rTimber);
    b.box(0.25, 2.2, fr - 0.09, 0.05, 0.42, 0.16, C.rTimber);
    balconies(b, 0, fr, 2.62, 1, 2.4, 0.58, { dep: 0.14, rail: C.rTimber, rt: 0.82 });
    // 底层窗 + 阳台门 + 山墙小窗
    rowZ(b, -0.29, -0.13, 1, fr, -1, 1.75, 1.7, C.win, { w: 0.1, frame: C.rTimber, mullion: true });
    rowZ(b, 0.13, 0.29, 1, fr, -1, 1.75, 1.7, C.win, { w: 0.1, frame: C.rTimber, mullion: true });
    doorZ(b, 0, fr, 2.62, 0.11, 1.9, C.rDoor, C.rTimber);
    b.box(0, 6.0, fr + 0.03, 0.13, 0.13, 0.04, C.winD);
    // 台阶 + 花池 + 烟囱
    b.box(0, 0, fr - 0.07, 0.28, 0.32, 0.14, C.concrete);
    b.box(-0.37, 0, fr - 0.07, 0.1, 0.55, 0.1, C.hedge);
    b.box(0.37, 0, fr - 0.07, 0.1, 0.55, 0.1, C.hedge);
    b.box(0.3, 5.6, cz + 0.12, 0.085, 2.2, 0.085, C.rWallBrick);
  });

  add('r2_0', 'R', 2, ['balcony', 'watertank', 'solar'], (b) => {
    const W = 0.70, D = 0.60, cz = 0.12, fr = cz - D / 2; // fr = -0.18
    const f0 = 3.0, st = 2.2, nf = 3;
    const h = f0 + nf * st;                                    // 9.6
    b.box(0, 0, cz, W + 0.04, 0.7, D + 0.04, C.concrete);
    b.box(0, 0.7, cz, W, h - 0.7, D, C.rWall1);
    bandZ(b, 0, cz, W, D, h, 0.36, C.rTrim, 0.03);
    parapet(b, 0, cz, W, D, h + 0.36, 0.72, C.rTrim, 0.05);
    // 通长阳台带（2~4 层）+ 每层整排推拉门窗
    balconyBands(b, -0.34, 0.34, fr, f0, nf, st);
    floorsZ(b, -0.32, 0.32, 6, fr, -1, f0 + 1.25, nf, st, 1.4, C.win, { w: 0.075, frame: C.white, sill: C.rTrim });
    // 侧立面窗（两列）
    for (const sgn of [-1, 1]) floorsX(b, cz - 0.24, cz + 0.2, 2, sgn * W / 2, sgn, f0 + 1.25, nf, st, 1.35, C.win, { w: 0.08, sill: C.rTrim });
    // 底层入口：雨棚 + 柱 + 门 + 台阶
    b.box(0, 3.15, fr - 0.13, 0.36, 0.16, 0.26, C.rTrim);
    b.box(-0.15, 0, fr - 0.24, 0.05, 3.15, 0.05, C.rTrim);
    b.box(0.15, 0, fr - 0.24, 0.05, 3.15, 0.05, C.rTrim);
    doorZ(b, 0, fr, 0.5, 0.13, 2.1, C.rDoor);
    rowZ(b, -0.32, -0.2, 1, fr, -1, 1.9, 1.3, C.win, { w: 0.08, sill: C.rTrim });
    rowZ(b, 0.2, 0.32, 1, fr, -1, 1.9, 1.3, C.win, { w: 0.08, sill: C.rTrim });
    // 屋顶：楼梯间 + 水箱 + 太阳能板 + 屋顶绿化
    b.box(-0.22, h + 0.36, cz + 0.08, 0.2, 2.2, 0.3, C.rWall2);
    b.box(-0.22, h + 2.56, cz + 0.08, 0.25, 0.14, 0.35, C.rTrim);
    roofTank(b, 0.2, h + 0.36, cz + 0.06, 0.12, 2.3, C.metal);
    solar(b, 0.0, h + 0.36, cz + 0.16, 0.24, 0.16);
    b.box(-0.02, h + 0.36, cz - 0.16, 0.3, 0.5, 0.06, C.hedge);
  });

  add('r2_1', 'R', 2, ['gable', 'balcony', 'dormer'], (b) => {
    // 左：坡顶公寓 4 层；右：平顶带阳台 4 层
    const f0 = 3.0, st = 2.2;
    b.box(-0.17, 0, 0.12, 0.42, f0 + 4 * st, 0.58, C.rWall1);            // 11.8
    b.gable(-0.17, f0 + 4 * st, 0.12, 0.5, 2.0, 0.66, C.rRoof1);
    floorsZ(b, -0.34, 0.0, 2, -0.17, -1, f0 + 1.2, 3, st, 1.3, C.win, { w: 0.075, frame: C.white, sill: C.rTrim });
    // 老虎窗
    b.box(-0.17, 12.1, -0.16, 0.15, 1.0, 0.2, C.rWall2);
    b.gable(-0.17, 13.1, -0.16, 0.2, 0.62, 0.24, C.rRoof2);
    // 右体块：平顶 + 阳台带
    const rb = 9.6;
    b.box(0.24, 0, 0.12, 0.4, rb, 0.58, C.rWall2);
    parapet(b, 0.24, 0.12, 0.4, 0.58, rb, 0.75, C.rTrim, 0.05);
    balconyBands(b, 0.06, 0.42, -0.17, f0, 3, st, { dep: 0.12 });
    floorsZ(b, 0.07, 0.41, 2, -0.17, -1, f0 + 1.2, 3, st, 1.3, C.win, { w: 0.075, sill: C.rTrim });
    // 两个入口 + 雨棚
    doorZ(b, -0.17, -0.17, 0.5, 0.13, 2.0, C.rDoor);
    b.box(-0.17, 3.1, -0.27, 0.3, 0.15, 0.2, C.rTrim);
    doorZ(b, 0.24, -0.17, 0.5, 0.13, 2.0, C.rDoor);
    b.box(0.24, 3.1, -0.27, 0.3, 0.15, 0.2, C.rTrim);
    roofTank(b, 0.24, rb, 0.2, 0.09, 2.0, C.rTrim);
  });

  add('r2_2', 'R', 2, ['gable', 'rowhouse', 'chimney'], (b) => {
    // 联排坡顶住宅 ×3（山墙朝街，三段不同高）
    const W = 0.26, D = 0.58, cz = 0.1, fr = cz - D / 2;
    const hs = [8.4, 9.6, 8.0];
    for (let k = 0; k < 3; k++) {
      const x = -0.29 + k * 0.29;
      b.box(x, 0, cz, W, hs[k], D, k === 1 ? C.rWall2 : C.rWall1);
      b.gable(x, hs[k], cz, W + 0.07, 2.0, D + 0.08, k === 1 ? C.rRoof3 : C.rRoof1);
      // 山墙面两列窗
      for (let f = 0; f < 3; f++) rowZ(b, x - 0.1, x + 0.1, 2, fr, -1, 2.1 + f * 2.35, 1.35, C.win, { w: 0.06, frame: C.white, sill: C.rTrim });
    }
    b.box(-0.29, 9.0, cz + 0.1, 0.08, 2.0, 0.08, C.rWallBrick);
    b.box(0.29, 8.4, cz + 0.1, 0.08, 1.9, 0.08, C.rWallBrick);
    doorZ(b, -0.29, fr, 0.36, 0.09, 1.95, C.rDoor);
    doorZ(b, 0.0, fr, 0.36, 0.09, 1.95, C.rDoor);
    doorZ(b, 0.29, fr, 0.36, 0.09, 1.95, C.rDoor);
    b.box(-0.29, 0, fr - 0.06, 0.2, 0.36, 0.12, C.concrete);
    b.box(0.0, 0, fr - 0.06, 0.2, 0.36, 0.12, C.concrete);
    b.box(0.29, 0, fr - 0.06, 0.2, 0.36, 0.12, C.concrete);
    b.box(-0.42, 0, fr - 0.1, 0.07, 0.5, 0.06, C.hedge);
    b.box(0.42, 0, fr - 0.1, 0.07, 0.5, 0.06, C.hedge);
  });

  add('r2_3', 'R', 2, ['balcony', 'courtyard', 'tree'], (b) => {
    // L 形围合公寓 + 小院
    const f0 = 3.0, st = 2.25, nf = 3;
    const hL = f0 + nf * st;                     // 9.75
    b.box(-0.16, 0, 0.14, 0.58, hL, 0.44, C.rWall1);
    b.box(0.31, 0, 0.14, 0.26, hL - 2.2, 0.72, C.rWall3);
    balconyBands(b, -0.43, 0.11, -0.08, f0, nf, st, { dep: 0.1 });
    floorsZ(b, -0.42, 0.1, 4, -0.08, -1, f0 + 1.2, nf, st, 1.3, C.win, { w: 0.07, frame: C.white, sill: C.rTrim });
    // 侧楼窗
    for (let f = 0; f < 2; f++) rowZ(b, 0.22, 0.4, 1, -0.22, -1, 2.4 + f * 2.25, 1.3, C.win, { w: 0.09, sill: C.rTrim });
    // 小院：草地 + 绿篱 + 树 + 步道
    b.box(-0.18, 0, -0.34, 0.42, 0.08, 0.2, C.grass);
    b.box(-0.18, 0, -0.44, 0.44, 0.5, 0.05, C.hedge);
    tree(b, -0.31, -0.3, 0.62);
    // 屋顶
    parapet(b, -0.16, 0.14, 0.58, 0.44, hL, 0.75, C.rTrim, 0.05);
    roofTank(b, -0.3, hL, 0.22, 0.1, 2.1, C.rTrim);
  });

  add('r3_0', 'R', 3, ['balcony', 'watertank', 'solar'], (b) => {
    const W = 0.82, D = 0.6, cz = 0.12, fr = cz - D / 2; // fr = -0.18
    const f0 = 3.2, st = 2.35, nf = 6, h = f0 + nf * st;        // 17.3
    b.box(0, 0, cz, W + 0.05, 0.9, D + 0.05, C.concrete);
    b.box(0, 0.9, cz, W, h - 0.9, D, C.rWall1);
    // 顶部退台 + 屋顶花园
    const pw = W - 0.22, pd = D - 0.12, ph = 2.6;
    b.box(0, h, cz, pw, ph, pd, C.rWall2);
    bandZ(b, 0, cz, pw, pd, h + ph, 0.36, C.rTrim, 0.03);
    parapet(b, 0, cz, pw, pd, h + ph + 0.36, 0.72, C.rTrim, 0.05);
    // 通长阳台带 + 每层整排窗 + 两列侧窗
    balconyBands(b, -0.4, 0.4, fr, f0, nf, st);
    floorsZ(b, -0.37, 0.37, 6, fr, -1, f0 + 1.35, nf, st, 1.45, C.win, { w: 0.075, frame: C.white, sill: C.rTrim });
    for (const sgn of [-1, 1]) floorsX(b, cz - 0.27, cz + 0.23, 2, sgn * W / 2, sgn, f0 + 1.35, nf, st, 1.4, C.win, { w: 0.08, sill: C.rTrim });
    // 入口雨棚 + 柱 + 门
    b.box(0, 3.3, fr - 0.12, 0.5, 0.18, 0.24, C.rTrim);
    b.box(-0.22, 0, fr - 0.23, 0.055, 3.3, 0.055, C.rTrim);
    b.box(0.22, 0, fr - 0.23, 0.055, 3.3, 0.055, C.rTrim);
    doorZ(b, 0, fr, 0.6, 0.2, 2.4, C.rDoor);
    rowZ(b, -0.38, -0.26, 1, fr, -1, 2.0, 1.4, C.win, { w: 0.08, sill: C.rTrim });
    rowZ(b, 0.26, 0.38, 1, fr, -1, 2.0, 1.4, C.win, { w: 0.08, sill: C.rTrim });
    // 屋顶：退台花园 + 水箱 + 楼梯间 + 太阳能
    b.box(0, h + ph + 0.36, cz - 0.05, 0.3, 0.5, 0.1, C.hedge);
    b.box(-0.26, h + ph + 0.36, cz - 0.04, 0.14, 0.42, 0.09, C.hedge);
    roofTank(b, -0.2, h + ph + 0.36, cz + 0.08, 0.11, 2.2, C.metal);
    b.box(0.2, h + ph + 0.36, cz + 0.06, 0.2, 2.0, 0.26, C.rWall3);
    b.box(0.2, h + ph + 2.36, cz + 0.06, 0.26, 0.14, 0.32, C.rTrim);
    solar(b, 0.0, h + ph + 0.36, cz + 0.16, 0.22, 0.14);
  });

  add('r3_1', 'R', 3, ['podium', 'balcony', 'watertank'], (b) => {
    const W = 0.86, D = 0.64, cz = 0.12, fr = cz - D / 2; // fr = -0.2
    const py = 6.2;
    b.box(0, 0, cz, W + 0.04, 0.7, D + 0.04, C.concrete);
    b.box(0, 0.7, cz, W, py - 0.7, D, C.rWall2);
    bandZ(b, 0, cz, W, D, py, 0.36, C.rTrim, 0.03);
    parapet(b, 0, cz, W, D, py + 0.36, 0.72, C.rTrim, 0.05);
    // 裙房窗（2 层）
    floorsZ(b, -0.38, 0.38, 5, fr, -1, 1.9, 2, 2.5, 1.4, C.win, { w: 0.07, frame: C.white, sill: C.rTrim });
    // 塔楼（退进）
    const tw = 0.48, td = 0.46, tz = cz + 0.06, ty = py;
    const st = 2.35, nf = 7, th = nf * st;                       // 16.45
    b.box(0, ty, tz, tw, th, td, C.rWall1);
    const tfr = tz - td / 2;
    balconyBands(b, -tw / 2 + 0.03, tw / 2 - 0.03, tfr, ty, nf, st, { dep: 0.12 });
    floorsZ(b, -tw / 2 + 0.05, tw / 2 - 0.05, 4, tfr, -1, ty + 1.35, nf, st, 1.4, C.win, { w: 0.07, frame: C.white, sill: C.rTrim });
    for (const sgn of [-1, 1]) floorsX(b, tz - td / 2 + 0.06, tz + td / 2 - 0.06, 2, sgn * tw / 2, sgn, ty + 1.35, nf, st, 1.35, C.win, { w: 0.075, sill: C.rTrim });
    // 塔楼冠顶 + 水箱 + 天线
    bandZ(b, 0, tz, tw, td, ty + th, 0.36, C.rTrim, 0.03);
    parapet(b, 0, tz, tw, td, ty + th + 0.36, 0.72, C.rTrim, 0.05);
    roofTank(b, -0.1, ty + th + 0.36, tz + 0.06, 0.11, 2.2, C.metal);
    b.cyl(0.16, ty + th + 0.36, tz + 0.06, 0.022, 3.4, C.dark, 6);
    // 裙房入口 + 雨棚 + 窗
    b.box(0, 3.6, fr - 0.12, 0.6, 0.18, 0.24, C.rTrim);
    b.box(-0.26, 0, fr - 0.23, 0.055, 3.6, 0.055, C.rTrim);
    b.box(0.26, 0, fr - 0.23, 0.055, 3.6, 0.055, C.rTrim);
    doorZ(b, 0, fr, 0.7, 0.22, 2.5, C.rDoor);
  });

  add('r3_2', 'R', 3, ['balcony', 'bridge', 'watertank'], (b) => {
    const D = 0.62, cz = 0.12, fr = cz - D / 2; // fr = -0.19
    const b0 = 6.0;                                              // 底部裙房 2 层
    b.box(0, 0, cz, 0.86, b0, D, C.rWall2);
    b.box(0, 0, cz, 0.88, 0.8, D + 0.04, C.concrete);
    floorsZ(b, -0.38, 0.38, 5, fr, -1, 2.2, 2, 2.4, 1.4, C.win, { w: 0.07, frame: C.white, sill: C.rTrim });
    // 双塔（高度不同）
    const st = 2.35, nfA = 6, nfB = 4;
    const hA = nfA * st;                                         // 14.1
    const hB = nfB * st;                                         // 9.4
    b.box(-0.21, b0, cz, 0.38, hA, 0.44, C.rWall1);
    b.box(0.21, b0, cz, 0.38, hB, 0.44, C.rWall1);
    const tfr = cz - 0.22;
    balconyBands(b, -0.39, -0.03, tfr, b0, nfA, st, { dep: 0.1 });
    balconyBands(b, 0.03, 0.39, tfr, b0, nfB, st, { dep: 0.1 });
    floorsZ(b, -0.38, -0.04, 3, tfr, -1, b0 + 1.3, nfA, st, 1.35, C.win, { w: 0.068, frame: C.white, sill: C.rTrim });
    floorsZ(b, 0.04, 0.38, 3, tfr, -1, b0 + 1.3, nfB, st, 1.35, C.win, { w: 0.068, frame: C.white, sill: C.rTrim });
    // 空中连廊
    b.box(0, b0 + 2 * st, cz, 0.12, 1.7, 0.22, C.rTrim);
    b.box(0, b0 + 2 * st + 0.3, cz - 0.01, 0.12, 1.1, 0.2, C.win);
    // 屋顶冠
    bandZ(b, -0.21, cz, 0.38, 0.44, b0 + hA, 0.34, C.rTrim, 0.03);
    parapet(b, -0.21, cz, 0.38, 0.44, b0 + hA + 0.34, 0.7, C.rTrim, 0.045);
    bandZ(b, 0.21, cz, 0.38, 0.44, b0 + hB, 0.34, C.rTrim, 0.03);
    parapet(b, 0.21, cz, 0.38, 0.44, b0 + hB + 0.34, 0.7, C.rTrim, 0.045);
    roofTank(b, 0.21, b0 + hB + 0.34, cz + 0.04, 0.1, 2.0, C.metal);
    // 入口
    doorZ(b, 0, fr, 0.6, 0.2, 2.4, C.rDoor);
    b.box(0, 3.5, fr - 0.1, 0.46, 0.18, 0.2, C.rTrim);
  });

  add('r3_3', 'R', 3, ['balcony', 'courtyard', 'watertank'], (b) => {
    // L 形围合式公寓：左翼（高）+ 右翼（低）+ 连接体 + 中庭
    const f0 = 3.0, st = 2.3;
    const hL = f0 + 4 * st;                                      // 12.2
    const hR = f0 + 2 * st;                                      // 7.6
    b.box(-0.24, 0, 0.12, 0.42, hL, 0.68, C.rWall1);
    b.box(0.24, 0, 0.2, 0.44, hR, 0.48, C.rWall2);
    b.box(0.02, 0, 0.3, 0.5, 4.0, 0.34, C.rWall3);
    const lf = 0.12 - 0.34;                                      // -0.22
    balconyBands(b, -0.42, -0.06, lf, f0, 4, st, { dep: 0.1 });
    floorsZ(b, -0.41, -0.07, 3, lf, -1, f0 + 1.25, 4, st, 1.3, C.win, { w: 0.065, frame: C.white, sill: C.rTrim });
    floorsZ(b, 0.06, 0.4, 3, -0.04, -1, f0 + 1.25, 2, st, 1.3, C.win, { w: 0.07, sill: C.rTrim });
    // 屋顶 + 中庭绿化
    bandZ(b, -0.24, 0.12, 0.42, 0.68, hL, 0.34, C.rTrim, 0.03);
    parapet(b, -0.24, 0.12, 0.42, 0.68, hL + 0.34, 0.7, C.rTrim, 0.045);
    parapet(b, 0.24, 0.2, 0.44, 0.48, hR, 0.7, C.rTrim, 0.045);
    roofTank(b, -0.24, hL + 0.34, 0.14, 0.1, 2.0, C.metal);
    b.box(0.14, 0, -0.38, 0.24, 0.08, 0.16, C.grass);
    tree(b, 0.14, -0.36, 0.7);
    b.box(-0.1, 0, -0.44, 0.22, 0.5, 0.05, C.hedge);
    doorZ(b, 0.02, -0.04, 0.5, 0.18, 2.2, C.rDoor);
  });

  add('r4_0', 'R', 4, ['balcony', 'watertank', 'spire'], (b) => {
    const D = 0.68, cz = 0.1, fr = cz - D / 2; // -0.24
    const b0 = 7.0, st = 2.4;
    b.box(0, 0, cz, 0.84, b0, D, C.rWall1);
    b.box(0, 0, cz, 0.86, 0.8, D + 0.04, C.concrete);
    bandZ(b, 0, cz, 0.84, D, b0, 0.36, C.rTrim, 0.03);
    floorsZ(b, -0.37, 0.37, 5, fr, -1, 2.2, 2, 2.5, 1.4, C.win, { w: 0.07, frame: C.white, sill: C.rTrim });
    // 中段（带通长阳台）
    const mz = cz + 0.02, mw = 0.6, md = 0.56, my = b0, mnf = 6, mh = mnf * st; // 14.4
    b.box(0, my, mz, mw, mh, md, C.rWall1);
    const mfr = mz - md / 2;
    balconyBands(b, -0.27, 0.27, mfr, my, mnf, st, { dep: 0.12 });
    floorsZ(b, -0.26, 0.26, 4, mfr, -1, my + 1.3, mnf, st, 1.35, C.win, { w: 0.068, frame: C.white, sill: C.rTrim });
    for (const sgn of [-1, 1]) floorsX(b, mz - 0.24, mz + 0.24, 2, sgn * mw / 2, sgn, my + 1.3, mnf, st, 1.3, C.win, { w: 0.072, sill: C.rTrim });
    bandZ(b, 0, mz, mw, md, my + mh, 0.36, C.rTrim, 0.03);
    // 上段
    const uz = cz + 0.04, uw = 0.44, ud = 0.42, uy = my + mh, unf = 4, uh = unf * st + 0.6; // 10.2
    b.box(0, uy, uz, uw, uh, ud, C.rWall2);
    floorsZ(b, -0.18, 0.18, 3, uz - ud / 2, -1, uy + 1.3, unf, st, 1.35, C.win, { w: 0.07, sill: C.rTrim });
    // 冠顶 + 水箱 + 天线
    bandZ(b, 0, uz, uw, ud, uy + uh, 0.4, C.rTrim, 0.03);
    b.box(0, uy + uh + 0.4, uz, 0.36, 1.1, 0.34, C.rTrim);
    b.box(0, uy + uh + 1.5, uz, 0.16, 0.7, 0.16, C.rTrim);
    b.cyl(0, uy + uh + 2.2, uz, 0.02, 5.0, C.dark, 6);
    roofTank(b, -0.2, uy + uh + 0.4, uz + 0.02, 0.085, 1.8, C.metal);
    // 入口
    b.box(0, 3.8, fr - 0.09, 0.44, 0.18, 0.18, C.rTrim);
    doorZ(b, 0, fr, 0.7, 0.2, 2.6, C.rDoor);
  });

  add('r4_1', 'R', 4, ['balcony', 'bridge', 'watertank'], (b) => {
    const D = 0.66, cz = 0.12, fr = cz - D / 2; // -0.21
    const b0 = 7.0, st = 2.4;
    b.box(0, 0, cz, 0.86, b0, D, C.rWall2);
    b.box(0, 0, cz, 0.88, 0.8, D + 0.04, C.concrete);
    floorsZ(b, -0.37, 0.37, 5, fr, -1, 2.2, 2, 2.5, 1.4, C.win, { w: 0.07, frame: C.white, sill: C.rTrim });
    const tfr = cz - 0.2;
    // 双塔
    const nfA = 9, nfB = 6;
    b.box(-0.22, b0, cz, 0.34, nfA * st, 0.4, C.rWall1);
    b.box(0.22, b0, cz, 0.34, nfB * st, 0.4, C.rWall1);
    balconyBands(b, -0.37, -0.07, tfr, b0, nfA, st, { dep: 0.1 });
    balconyBands(b, 0.07, 0.37, tfr, b0, nfB, st, { dep: 0.1 });
    floorsZ(b, -0.36, -0.08, 2, tfr, -1, b0 + 1.3, nfA, st, 1.35, C.win, { w: 0.065, frame: C.white, sill: C.rTrim });
    floorsZ(b, 0.08, 0.36, 2, tfr, -1, b0 + 1.3, nfB, st, 1.35, C.win, { w: 0.065, frame: C.white, sill: C.rTrim });
    for (const [tx, tf] of [[-0.22, nfA], [0.22, nfB]]) {
      for (const sgn of [-1, 1]) floorsX(b, cz - 0.18, cz + 0.18, 1, tx + sgn * 0.17, sgn, b0 + 1.3, tf, st, 1.3, C.win, { w: 0.075, sill: C.rTrim });
    }
    // 空中连廊（两塔之间）
    b.box(0, b0 + 3 * st, cz, 0.16, 1.8, 0.24, C.rTrim);
    b.box(0, b0 + 3 * st + 0.32, cz - 0.01, 0.16, 1.2, 0.22, C.win);
    // 冠顶
    bandZ(b, -0.22, cz, 0.34, 0.4, b0 + nfA * st, 0.34, C.rTrim, 0.03);
    parapet(b, -0.22, cz, 0.34, 0.4, b0 + nfA * st + 0.34, 0.7, C.rTrim, 0.045);
    bandZ(b, 0.22, cz, 0.34, 0.4, b0 + nfB * st, 0.34, C.rTrim, 0.03);
    parapet(b, 0.22, cz, 0.34, 0.4, b0 + nfB * st + 0.34, 0.7, C.rTrim, 0.045);
    roofTank(b, 0.22, b0 + nfB * st + 0.34, cz + 0.04, 0.09, 1.9, C.metal);
    b.cyl(-0.22, b0 + nfA * st + 0.34, cz, 0.018, 4.6, C.dark, 6);
    // 入口
    doorZ(b, 0, fr, 0.7, 0.2, 2.6, C.rDoor);
    b.box(0, 3.9, fr - 0.09, 0.46, 0.18, 0.18, C.rTrim);
  });

  add('r4_2', 'R', 4, ['balcony', 'round', 'watertank'], (b) => {
    // 圆柱住宅塔 + 环形阳台/遮阳环
    const D = 0.64, cz = 0.12;
    const b0 = 6.4;
    b.box(0, 0, cz, 0.8, b0, D, C.rWall2);
    b.box(0, 0, cz, 0.82, 0.75, D + 0.04, C.concrete);
    roofTank(b, -0.28, b0, cz + 0.14, 0.1, 2.1, C.metal);
    const cy = cz + 0.04, ty = b0, th = 24.0, nr = 7, rst = 3.2; // 环形阳台每 2 层
    b.cyl(0, ty, cy, 0.24, th, C.rWall1, 12);
    for (let k = 0; k < 6; k++) {
      const y = ty + 1.6 + k * rst;
      b.cyl(0, y, cy, 0.275, 0.18, C.rBalcony, 12);
      b.cyl(0, y + 0.18, cy, 0.28, 0.72, C.white, 12);
      b.cyl(0, y + 0.9, cy, 0.284, 0.09, C.rRail, 12);
      b.cyl(0, y + 1.5, cy, 0.248, 1.1, C.win, 12);
    }
    b.cyl(0, ty + 1.6 + 6 * rst + 0.3, cy, 0.248, 1.1, C.win, 12);
    // 顶冠 + 尖顶 + 天线
    b.cyl(0, ty + th, cy, 0.275, 1.6, C.rTrim, 12);
    b.cyl(0, ty + th + 1.6, cy, 0.19, 1.3, C.rWall2, 12);
    b.cone(0, ty + th + 2.9, cy, 0.15, 5.2, C.rRoof2, 12);
    b.cyl(0, ty + th + 8.1, cy, 0.02, 3.4, C.dark, 6);
    // 入口雨棚
    b.cyl(0, 3.6, cz - D / 2 - 0.04, 0.3, 0.18, C.rTrim, 12);
  });

  add('r5_0', 'R', 5, ['balcony', 'spire', 'watertank'], (b) => {
    const D = 0.74, cz = 0.09, fr = cz - D / 2; // -0.28
    const st = 2.45;
    // 五段退台的超高层住宅 + 尖顶
    b.box(0, 0, cz, 0.86, 8.0, D, C.rWall1);
    b.box(0, 0, cz, 0.88, 0.9, D + 0.04, C.concrete);
    floorsZ(b, -0.38, 0.38, 5, fr, -1, 2.4, 2, 2.8, 1.5, C.win, { w: 0.07, frame: C.white, sill: C.rTrim });
    const mz = cz + 0.02, mw = 0.62, md = 0.58, my = 8.0, mnf = 8, mh = mnf * st; // 19.6
    b.box(0, my, mz, mw, mh, md, C.rWall1);
    const mfr = mz - md / 2;
    balconyBands(b, -0.28, 0.28, mfr, my, mnf, st, { dep: 0.12 });
    floorsZ(b, -0.27, 0.27, 4, mfr, -1, my + 1.3, mnf, st, 1.35, C.win, { w: 0.068, frame: C.white, sill: C.rTrim });
    for (const sgn of [-1, 1]) floorsX(b, mz - 0.25, mz + 0.25, 2, sgn * mw / 2, sgn, my + 1.3, mnf, st, 1.3, C.win, { w: 0.072, sill: C.rTrim });
    bandZ(b, 0, mz, mw, md, my + mh, 0.38, C.rTrim, 0.03);
    const uz = cz + 0.04, uw = 0.46, ud = 0.44, uy = my + mh, unf = 5, uh = unf * st + 1.2; // 13.45
    b.box(0, uy, uz, uw, uh, ud, C.rWall2);
    floorsZ(b, -0.19, 0.19, 3, uz - ud / 2, -1, uy + 1.3, unf, st, 1.35, C.win, { w: 0.07, sill: C.rTrim });
    // 冠顶 + 尖顶 + 天线
    b.box(0, uy + uh, uz, 0.36, 1.2, 0.36, C.rTrim);
    b.cone(0, uy + uh + 1.2, uz, 0.14, 7.5, C.rRoof2, 8);
    b.cyl(0, uy + uh + 8.7, uz, 0.018, 4.2, C.dark, 6);
    // 入口门廊
    b.box(0, 4.1, fr - 0.09, 0.5, 0.2, 0.18, C.rTrim);
    doorZ(b, 0, fr, 0.8, 0.22, 2.7, C.rDoor);
  });

  add('r5_1', 'R', 5, ['balcony', 'round', 'spire'], (b) => {
    // 圆柱地标住宅：环形阳台层 + 玻璃窗带 + 冠顶尖塔
    const D = 0.76, cz = 0.1, cy = cz + 0.02;
    const b0 = 7.0, ty = b0, th = 40.0, rst = 3.4;
    b.box(0, 0, cz, 0.86, b0, D, C.rWall1);
    b.box(0, 0, cz, 0.88, 0.8, D + 0.04, C.concrete);
    roofTank(b, -0.3, b0, cz + 0.16, 0.1, 2.1, C.metal);
    b.cyl(0, ty, cy, 0.25, th, C.rWall2, 12);
    for (let k = 0; k < 10; k++) {
      const y = ty + 1.8 + k * rst;
      b.cyl(0, y, cy, 0.285, 0.18, C.rBalcony, 12);
      b.cyl(0, y + 0.18, cy, 0.29, 0.72, C.white, 12);
      b.cyl(0, y + 0.9, cy, 0.294, 0.09, C.rRail, 12);
      b.cyl(0, y + 1.6, cy, 0.256, 1.25, C.win, 12);
    }
    b.cyl(0, ty + th, cy, 0.285, 1.8, C.rTrim, 12);
    b.cyl(0, ty + th + 1.8, cy, 0.2, 1.5, C.rWall3, 12);
    b.cone(0, ty + th + 3.3, cy, 0.16, 7.0, C.rRoof1, 12);
    b.cyl(0, ty + th + 10.3, cy, 0.02, 4.4, C.dark, 6);
    // 入口
    b.cyl(0, 3.6, cz - D / 2 + 0.04, 0.3, 0.18, C.rTrim, 12);
  });

  add('r5_2', 'R', 5, ['balcony', 'bridge', 'skygarden'], (b) => {
    // 双塔 + 高空花园连廊
    const D = 0.76, cz = 0.09, st = 2.45;
    const b0 = 8.0;
    b.box(0, 0, cz, 0.9, b0, D, C.rWall2);
    b.box(0, 0, cz, 0.92, 0.9, D + 0.04, C.concrete);
    floorsZ(b, -0.39, 0.39, 5, cz - D / 2, -1, 2.4, 2, 2.8, 1.5, C.win, { w: 0.07, frame: C.white, sill: C.rTrim });
    const tfr = cz - 0.22, nfA = 11, nfB = 8;
    b.box(-0.24, b0, cz, 0.36, nfA * st, 0.44, C.rWall1);
    b.box(0.24, b0, cz, 0.36, nfB * st, 0.44, C.rWall1);
    balconyBands(b, -0.4, -0.08, tfr, b0, nfA, st, { dep: 0.1 });
    balconyBands(b, 0.08, 0.4, tfr, b0, nfB, st, { dep: 0.1 });
    floorsZ(b, -0.39, -0.09, 3, tfr, -1, b0 + 1.3, nfA, st, 1.35, C.win, { w: 0.065, frame: C.white, sill: C.rTrim });
    floorsZ(b, 0.09, 0.39, 3, tfr, -1, b0 + 1.3, nfB, st, 1.35, C.win, { w: 0.065, frame: C.white, sill: C.rTrim });
    for (const [tx, tf] of [[-0.24, nfA], [0.24, nfB]]) {
      for (const sgn of [-1, 1]) floorsX(b, cz - 0.2, cz + 0.2, 1, tx + sgn * 0.18, sgn, b0 + 1.3, tf, st, 1.3, C.win, { w: 0.075, sill: C.rTrim });
    }
    // 空中花园连廊（玻璃 + 顶部绿化）
    const gy = b0 + 3 * st;
    b.box(0, gy, cz, 0.18, 2.0, 0.28, C.win);
    b.box(0, gy + 2.0, cz, 0.2, 0.2, 0.3, C.rTrim);
    b.box(-0.05, gy + 2.2, cz, 0.07, 0.55, 0.24, C.hedge);
    b.box(0.05, gy + 2.2, cz, 0.07, 0.55, 0.24, C.hedge);
    // 冠顶
    bandZ(b, -0.24, cz, 0.36, 0.44, b0 + nfA * st, 0.36, C.rTrim, 0.03);
    parapet(b, -0.24, cz, 0.36, 0.44, b0 + nfA * st + 0.36, 0.72, C.rTrim, 0.045);
    bandZ(b, 0.24, cz, 0.36, 0.44, b0 + nfB * st, 0.36, C.rTrim, 0.03);
    parapet(b, 0.24, cz, 0.36, 0.44, b0 + nfB * st + 0.36, 0.72, C.rTrim, 0.045);
    b.cone(0, b0 + nfA * st + 0.36, cz, 0.11, 4.6, C.rRoof2, 8);
    roofTank(b, 0.24, b0 + nfB * st + 0.36, cz + 0.02, 0.1, 2.0, C.metal);
    // 入口
    doorZ(b, 0, cz - D / 2, 0.8, 0.22, 2.7, C.rDoor);
    b.box(0, 4.2, cz - D / 2 - 0.09, 0.5, 0.2, 0.18, C.rTrim);
  });

  // =================================================================
  // 商业 C：冷白/浅灰墙面 + 蓝玻璃橱窗与幕墙 + 亮色雨棚 / 招牌 / 屋顶广告牌
  // =================================================================
  add('c1_0', 'C', 1, ['glass', 'sign', 'awning'], (b) => {
    const W = 0.78, D = 0.6, cz = 0.12, fr = cz - D / 2; // fr = -0.18
    const h = 4.6;
    b.box(0, 0, cz, W + 0.03, 0.4, D + 0.03, C.concrete);
    b.box(0, 0.4, cz, W, h - 0.4, D, C.cWall1);
    parapet(b, 0, cz, W, D, h, 0.8, C.cCanopy, 0.05);
    // 整面玻璃橱窗 + 雨棚 + 灯箱招牌
    storefront(b, 0, fr, W - 0.14, 0.5, 2.9, { glass: C.glass, frame: C.frame });
    awning(b, 0, fr, 3.9, W - 0.04, { col: C.cAwning });
    b.box(0, 3.72, fr - 0.03, 0.54, 0.72, 0.08, C.cSign);
    b.box(0, 3.86, fr - 0.075, 0.4, 0.4, 0.03, C.cSign2);
    // 侧窗 + 屋顶广告牌 + 空调机组
    rowX(b, cz - 0.12, cz + 0.12, 1, -W / 2, -1, 2.0, 1.6, C.glassD, { w: 0.12, frame: C.frame });
    roofSign(b, -0.18, h + 0.8, cz + 0.16, 0.36, 2.4, C.cSign, C.white);
    acBox(b, 0.26, h + 0.8, cz + 0.12);
  });

  add('c1_1', 'C', 1, ['glass', 'sign', 'awning', 'terrace'], (b) => {
    const W = 0.56, D = 0.56, cz = 0.18, fr = cz - D / 2; // fr = -0.1
    const cx = -0.12, h = 4.2;
    b.box(cx, 0, cz, W, h, D, C.cWall2);
    b.box(cx, 0, cz, W + 0.03, 0.4, D + 0.03, C.concrete);
    parapet(b, cx, cz, W, D, h, 0.75, C.cCanopy, 0.05);
    storefront(b, cx, fr, W - 0.1, 0.5, 2.6, { glass: C.glass, frame: C.frame });
    awning(b, cx, fr, 3.6, W - 0.04, { col: C.cAwning2 });
    b.box(cx, 3.5, fr - 0.03, 0.42, 0.64, 0.07, C.cSign);
    b.box(cx, 3.62, fr - 0.07, 0.3, 0.36, 0.025, C.white);
    // 露台：铺装 + 遮阳伞 + 桌椅
    b.box(0.28, 0, -0.32, 0.42, 0.14, 0.32, C.cDeck);
    b.cyl(0.28, 0.14, -0.28, 0.016, 2.2, C.cCanopy, 6);
    b.cone(0.28, 2.34, -0.28, 0.22, 0.5, C.cAwning, 8);
    for (const dx of [-0.12, 0.12]) {
      b.cyl(0.28 + dx, 0.14, -0.32, 0.06, 0.5, C.white, 8);
      b.cyl(0.28 + dx, 0.6, -0.32, 0.014, 0.1, C.white, 6);
      b.box(0.28 + dx, 0.14, -0.24, 0.08, 0.55, 0.03, C.cCanopy);
    }
    // 屋顶空调 + 小招牌
    acBox(b, 0.1, h + 0.75, cz + 0.12);
    roofTank(b, -0.28, h + 0.75, cz + 0.14, 0.07, 1.7, C.metal);
  });

  add('c1_2', 'C', 1, ['glass', 'sign', 'blade'], (b) => {
    const W = 0.64, D = 0.56, cz = 0.14, fr = cz - D / 2; // fr = -0.14
    const h = 5.0;
    b.box(0, 0, cz, W, h, D, C.cWall3);
    b.box(0, 0, cz, W + 0.03, 0.4, D + 0.03, C.concrete);
    parapet(b, 0, cz, W, D, h, 0.75, C.cCanopy, 0.05);
    storefront(b, 0, fr, W - 0.14, 0.45, 2.9, { glass: C.glass, frame: C.frame });
    // 右转角橱窗（侧立面也开店）
    b.box(W / 2 + 0.008, 0.45, cz, 0.018, 2.9, D - 0.16, C.glass);
    b.box(W / 2 + 0.014, 1.9, cz, 0.024, 0.12, D - 0.16, C.frame);
    b.box(W / 2 + 0.014, 0.45, cz, 0.024, 0.26, D - 0.16, C.frame);
    // 竖招牌 + 门头灯箱
    bladeSign(b, -W / 2 + 0.03, 3.7, fr, 3.4, 0.07, 0.18, C.cSign2, C.cSign);
    b.box(0, 3.5, fr - 0.04, 0.44, 0.56, 0.09, C.cSign);
    b.box(0, 3.62, fr - 0.09, 0.32, 0.3, 0.025, C.white);
    // 门前立牌 + 屋顶空调
    b.box(0.22, 0, -0.4, 0.1, 1.5, 0.05, C.cCanopy);
    b.box(0.22, 0.9, -0.43, 0.08, 0.5, 0.02, C.cSign);
    acBox(b, 0.14, h + 0.75, cz + 0.14);
  });

  add('c1_3', 'C', 1, ['glass', 'sign', 'awning'], (b) => {
    const W = 0.7, D = 0.58, cz = 0.14, fr = cz - D / 2; // fr = -0.15
    const h = 4.2;
    b.box(0, 0, cz, W, h, D, C.cWall2);
    b.box(0, 0, cz, W + 0.03, 0.4, D + 0.03, C.concrete);
    parapet(b, 0, cz, W, D, h, 0.7, C.cCanopy, 0.05);
    // 木色框的大橱窗 + 深绿文艺招牌板
    storefront(b, 0, fr, W - 0.16, 0.45, 2.5, { glass: C.glassD, frame: C.rTrim });
    b.box(0, 3.35, fr - 0.03, W - 0.02, 0.86, 0.11, C.cSign3);
    b.box(0, 3.52, fr - 0.095, W - 0.24, 0.5, 0.03, C.white);
    // 坡形玻璃雨棚
    b.rbox(0, 4.35, fr - 0.14, W - 0.12, 0.1, 0.34, C.glass, 0, 0, -0.3);
    b.box(0, 4.1, fr - 0.28, W - 0.12, 0.14, 0.04, C.cCanopy);
    // 屋顶招牌 + 空调
    roofSign(b, 0.16, h + 0.7, cz + 0.16, 0.32, 1.8, C.cSign3, C.cSign);
    acBox(b, -0.22, h + 0.7, cz + 0.14);
  });

  add('c2_0', 'C', 2, ['glass', 'sign', 'awning', 'billboard'], (b) => {
    const W = 0.84, D = 0.62, cz = 0.12, fr = cz - D / 2; // fr = -0.19
    const f0 = 4.4, st = 3.1, nf = 3, h = f0 + nf * st;          // 13.7
    b.box(0, 0, cz, W + 0.04, 0.5, D + 0.04, C.concrete);
    b.box(0, 0.5, cz, W, h - 0.5, D, C.cWall1);
    bandZ(b, 0, cz, W, D, h, 0.5, C.cCanopy, 0.03);
    // 底层商铺：整面玻璃橱窗 + 雨棚 + 灯箱招牌
    storefront(b, 0, fr, W - 0.18, 0.5, 3.0, { glass: C.glass, frame: C.frame });
    awning(b, 0, fr, 4.0, W - 0.06, { col: C.cAwning });
    b.box(0, 3.8, fr - 0.03, 0.6, 0.76, 0.08, C.cSign);
    b.box(0, 3.95, fr - 0.075, 0.46, 0.44, 0.03, C.cSign2);
    // 上层 3 层窗（玻璃带 + 窗槛带）
    for (let f = 0; f < nf; f++) {
      const y = f0 + f * st;
      bandZ(b, 0, cz, W, D, y, 0.85, C.cWall3, 0.02);
      rowZ(b, -0.37, 0.37, 6, fr, -1, y + 1.75, 1.6, C.glass, { w: 0.07, frame: C.frame });
    }
    // 侧墙竖招牌 + 屋顶广告牌 + 机组
    bladeSign(b, W / 2 - 0.07, 5.6, fr, 5.0, 0.085, 0.18, C.cSign2, C.cSign);
    roofSign(b, -0.08, h, cz + 0.14, 0.56, 2.8, C.cSign, C.white);
    acBox(b, 0.26, h, cz + 0.14);
  });

  add('c2_1', 'C', 2, ['glass', 'sign', 'arcade', 'billboard'], (b) => {
    const W = 0.82, D = 0.64, cz = 0.1, fr = cz - D / 2; // fr = -0.22
    const base = 4.2, st = 3.2, nf = 2, h = base + nf * st;       // 10.6
    // 上部楼体（挑出形成骑楼）+ 底层后退的商铺
    b.box(0, base, cz, W, nf * st, D, C.cWall2);
    b.box(0, 0, 0.26, W - 0.06, base, 0.3, C.cWall3);
    b.box(0, 0, 0.26, W - 0.04, 0.42, 0.32, C.concrete);
    storefront(b, 0, 0.11, W - 0.3, 0.45, 2.9, { glass: C.glassD, frame: C.frame });
    // 骑楼：一排柱子 + 顶板
    for (const x of [-0.36, -0.12, 0.12, 0.36]) b.box(x, 0, -0.21, 0.09, base, 0.1, C.cCanopy);
    b.box(0, base - 0.2, -0.06, W, 0.2, 0.42, C.cCanopy);
    b.box(0, base - 1.0, -0.36, W, 0.8, 0.06, C.cSign2);
    b.box(0, base - 0.86, -0.4, W - 0.2, 0.5, 0.03, C.cSign);
    // 上部窗 + 腰线 + 女儿墙 + 竖招牌 + 屋顶广告牌
    for (let f = 0; f < nf; f++) rowZ(b, -0.36, 0.36, 6, fr, -1, base + 1.8 + f * st, 1.6, C.glass, { w: 0.068, frame: C.frame });
    bandZ(b, 0, cz, W, D, base, 0.16, C.cWall1, 0.02);
    parapet(b, 0, cz, W, D, h, 0.8, C.cCanopy, 0.05);
    bladeSign(b, -0.36, base + 1.0, fr, 4.2, 0.08, 0.18, C.cSign2, C.cSign);
    roofSign(b, 0.1, h + 0.8, cz + 0.16, 0.44, 2.2, C.cSign, C.white);
  });

  add('c2_2', 'C', 2, ['glass', 'sign', 'awning', 'billboard'], (b) => {
    const D = 0.62, cz = 0.12, fr = cz - D / 2; // fr = -0.19
    // 双拼商铺：左店 3 层、右店 2 层，各自招牌
    const hL = 11.2, hR = 8.0;
    b.box(-0.21, 0, cz, 0.42, hL, D, C.cWall1);
    b.box(0.21, 0, cz, 0.4, hR, D, C.cWall2);
    b.box(-0.21, 0, cz, 0.42, 0.45, D, C.concrete);
    b.box(0.21, 0, cz, 0.4, 0.45, D, C.concrete);
    parapet(b, -0.21, cz, 0.42, D, hL, 0.75, C.cCanopy, 0.045);
    parapet(b, 0.21, cz, 0.4, D, hR, 0.75, C.cCanopy, 0.045);
    storefront(b, -0.21, fr, 0.32, 0.5, 2.9, { glass: C.glass, frame: C.frame });
    storefront(b, 0.21, fr, 0.3, 0.5, 2.6, { glass: C.glassD, frame: C.frame });
    awning(b, -0.21, fr, 3.9, 0.38, { col: C.cAwning });
    awning(b, 0.21, fr, 3.6, 0.36, { col: C.cAwning2 });
    b.box(-0.21, 3.64, fr - 0.03, 0.32, 0.5, 0.07, C.cSign);
    b.box(0.21, 3.34, fr - 0.03, 0.3, 0.46, 0.07, C.cSign);
    for (let f = 0; f < 2; f++) rowZ(b, -0.39, -0.03, 3, fr, -1, 6.2 + f * 3.0, 1.5, C.glass, { w: 0.062, frame: C.frame });
    rowZ(b, 0.04, 0.38, 3, fr, -1, 6.0, 1.5, C.glass, { w: 0.06, frame: C.frame });
    roofSign(b, 0.21, hR + 0.75, cz + 0.16, 0.36, 1.9, C.cSign2, C.white);
    acBox(b, -0.34, hL + 0.75, cz + 0.14);
    acBox(b, -0.08, hL + 0.75, cz + 0.14);
  });

  add('c2_3', 'C', 2, ['glass', 'sign', 'curtain', 'blade'], (b) => {
    const W = 0.84, D = 0.62, cz = 0.12, fr = cz - D / 2; // fr = -0.19
    const base = 4.4, st = 3.1, nf = 3;
    b.box(0, 0, cz, W, base, D, C.cWall3);
    b.box(0, 0, cz, W + 0.02, 0.45, D + 0.02, C.concrete);
    // 玻璃幕墙 3 层（4.4 → 13.7）
    const top = glassTower(b, 0, cz, W, D, base, nf, st, { glass: C.glass, spandrel: C.cWall1, mull: C.frame });
    parapet(b, 0, cz, W, D, top, 0.8, C.cCanopy, 0.05);
    // 底层橱窗 + 入口雨棚 + 顶部大招牌 + 转角竖招牌
    storefront(b, 0, fr, W - 0.14, 0.5, 3.1, { glass: C.glass, frame: C.frame });
    b.box(0, 4.0, fr - 0.12, 0.6, 0.16, 0.24, C.cCanopy);
    b.box(0, top + 0.8, fr - 0.04, 0.62, 1.1, 0.12, C.cSign2);
    b.box(0, top + 1.06, fr - 0.11, 0.5, 0.6, 0.03, C.white);
    bladeSign(b, W / 2 - 0.04, 5.2, fr, 5.4, 0.085, 0.18, C.cSign, C.cSign2);
    acBox(b, -0.26, top + 0.8, cz + 0.16);
    acBox(b, 0.26, top + 0.8, cz + 0.16);
  });

  add('c3_0', 'C', 3, ['glass', 'curtain', 'sign'], (b) => {
    const W = 0.86, D = 0.66, cz = 0.11, fr = cz - D / 2; // fr = -0.22
    const base = 5.0, st = 3.1, nf = 4;
    b.box(0, 0, cz, W + 0.03, 0.5, D + 0.03, C.concrete);
    b.box(0, 0.5, cz, W, base - 0.5, D, C.cWall1);
    storefront(b, 0, fr, W - 0.18, 0.5, 3.1, { glass: C.glass, frame: C.frame });
    b.box(0, 4.1, fr - 0.12, 0.62, 0.18, 0.24, C.cCanopy);
    bandZ(b, 0, cz, W, D, base, 0.5, C.cCanopy, 0.03);
    // 玻璃幕墙塔身
    const tw = 0.62, td = 0.5, tz = cz + 0.03, ty = base;
    const top = glassTower(b, 0, tz, tw, td, ty, nf, st, { glass: C.glass, spandrel: C.cWall1, mull: C.frame }); // 17.4
    parapet(b, 0, tz, tw, td, top, 0.8, C.cCanopy, 0.05);
    // 顶冠 + 塔名招牌 + 桅杆
    b.box(0, top, tz, tw - 0.1, 1.6, td - 0.1, C.cWall2);
    b.box(0, top + 0.3, tz - (td - 0.1) / 2 - 0.03, 0.44, 1.0, 0.07, C.cSign);
    b.box(0, top + 0.48, tz - (td - 0.1) / 2 - 0.075, 0.32, 0.64, 0.03, C.white);
    b.box(0.16, top + 1.6, tz + 0.1, 0.035, 2.6, 0.035, C.cCanopy);
    b.box(0.16, top + 3.6, tz + 0.1, 0.3, 0.8, 0.04, C.cSign2);
    acBox(b, -0.16, top + 0.2, tz + 0.1);
  });

  add('c3_1', 'C', 3, ['glass', 'sign', 'skylight'], (b) => {
    const W = 0.92, D = 0.72, cz = 0.09, fr = cz - D / 2; // fr = -0.27
    const ry = 6.4;
    b.box(0, 0, cz, W, ry, D, C.cWall1);
    b.box(0, 0, cz, W + 0.02, 0.5, D + 0.02, C.concrete);
    parapet(b, 0, cz, W, D, ry, 0.75, C.cCanopy, 0.05);
    // 两侧大橱窗 + 中央玻璃门厅（凸出）
    storefront(b, -0.29, fr, 0.28, 0.5, 3.6, { glass: C.glass, frame: C.frame });
    storefront(b, 0.29, fr, 0.28, 0.5, 3.6, { glass: C.glass, frame: C.frame });
    b.box(0, 0, fr - 0.06, 0.28, 4.6, 0.14, C.cGlassCap);
    b.box(0, 0.4, fr - 0.135, 0.2, 3.6, 0.02, C.glassD);
    b.box(0, 4.6, fr - 0.08, 0.32, 0.2, 0.2, C.cCanopy);
    // 二层玻璃带
    rowZ(b, -0.4, 0.4, 8, fr, -1, 5.5, 1.7, C.glass, { w: 0.07, frame: C.frame });
    bandZ(b, 0, cz, W, D, 4.5, 0.3, C.cWall3, 0.02);
    // 屋顶采光天窗（拱形玻璃板 + 基座）+ 巨幅招牌 + 机组
    b.box(0, ry, cz + 0.1, 0.54, 1.0, 0.28, C.cWall2);
    b.rbox(-0.17, ry + 2.1, cz + 0.1, 0.38, 0.1, 0.32, C.glass, 0, 0, 0.5);
    b.rbox(0.17, ry + 2.1, cz + 0.1, 0.38, 0.1, 0.32, C.glass, 0, 0, -0.5);
    roofSign(b, 0, ry + 0.05, cz - 0.24, 0.62, 3.8, C.cSign2, C.white);
    acBox(b, -0.37, ry, cz + 0.12);
    acBox(b, 0.37, ry, cz + 0.12);
  });

  add('c3_2', 'C', 3, ['glass', 'sign', 'curtain', 'blade'], (b) => {
    const W = 0.86, D = 0.68, cz = 0.1, fr = cz - D / 2; // fr = -0.24
    const base = 5.2, st = 3.1, nf = 5;
    // 裙房（大堂/宴会）+ 客房塔楼 + 竖招牌 + 门廊落客区
    b.box(0, 0, cz, W, base, D, C.cWall2);
    b.box(0, 0, cz, W + 0.02, 0.45, D + 0.02, C.concrete);
    storefront(b, 0, fr, W - 0.22, 0.5, 3.2, { glass: C.glass, frame: C.frame });
    b.box(0, 4.2, fr - 0.13, 0.62, 0.18, 0.26, C.cCanopy);
    b.box(-0.3, 0, fr - 0.23, 0.055, 4.2, 0.055, C.cCanopy);
    b.box(0.3, 0, fr - 0.23, 0.055, 4.2, 0.055, C.cCanopy);
    bandZ(b, 0, cz, W, D, base, 0.5, C.cCanopy, 0.03);
    // 塔楼
    const tw = 0.56, td = 0.5, tz = cz + 0.03, ty = base;
    b.box(0, ty, tz, tw, nf * st, td, C.cWall1);
    const tfr = tz - td / 2;
    floorsZ(b, -tw / 2 + 0.05, tw / 2 - 0.05, 5, tfr, -1, ty + 1.7, nf, st, 1.6, C.glass, { w: 0.068, frame: C.frame });
    floorsZ(b, -tw / 2 + 0.05, tw / 2 - 0.05, 5, tz + td / 2, 1, ty + 1.7, nf, st, 1.6, C.glass, { w: 0.068, frame: C.frame });
    for (const x of [-tw / 2, tw / 2]) bandZ(b, x + (x < 0 ? 0.025 : -0.025), tz, 0.05, td, ty, nf * st, C.cWall3, 0.02);
    bandZ(b, 0, tz, tw, td, ty + nf * st, 0.5, C.cCanopy, 0.03);
    parapet(b, 0, tz, tw, td, ty + nf * st + 0.5, 0.8, C.cCanopy, 0.05);
    bladeSign(b, -tw / 2 + 0.03, ty + 4.0, tfr, 7.5, 0.085, 0.18, C.cSign, C.cSign2);
    roofSign(b, 0, ty + nf * st + 0.5, tz + 0.06, 0.42, 2.0, C.cSign, C.white);
  });

  add('c3_3', 'C', 3, ['glass', 'sign', 'awning'], (b) => {
    const W = 0.9, D = 0.64, cz = 0.09, fr = cz - D / 2; // fr = -0.23
    const h = 9.6;
    b.box(0, 0, cz, W, h, D, C.cWall3);
    b.box(0, 0, cz, W + 0.02, 0.45, D + 0.02, C.concrete);
    storefront(b, 0, fr, W - 0.16, 0.5, 3.4, { glass: C.glassD, frame: C.frame });
    // 立面中上部的巨幅 LED 广告牌
    b.box(0, 4.6, fr - 0.05, 0.66, 3.8, 0.12, C.cCanopy);
    b.box(0, 4.9, fr - 0.12, 0.6, 3.2, 0.03, C.cSign2);
    b.box(-0.08, 5.2, fr - 0.14, 0.34, 1.3, 0.02, C.cSign);
    b.box(0.16, 6.6, fr - 0.14, 0.16, 0.9, 0.02, C.white);
    // 入口大雨棚 + 排柱
    b.box(0, 4.2, fr - 0.12, W - 0.14, 0.2, 0.26, C.cCanopy);
    for (const x of [-0.34, -0.12, 0.12, 0.34]) b.box(x, 0, fr - 0.22, 0.06, 4.2, 0.06, C.cCanopy);
    // 顶部招牌 + 女儿墙 + 空调
    roofSign(b, 0, h, cz + 0.12, 0.56, 3.0, C.cSign, C.white);
    parapet(b, 0, cz, W, D, h, 0.75, C.cCanopy, 0.05);
    acBox(b, 0.32, h, cz + 0.14);
  });

  add('c4_0', 'C', 4, ['glass', 'curtain', 'sign'], (b) => {
    const W = 0.86, D = 0.72, cz = 0.09, fr = cz - D / 2; // fr = -0.27
    const base = 7.0, st = 3.2, nf = 7;
    // 裙房 + 玻璃幕墙塔楼 + 顶冠
    b.box(0, 0, cz, W, base, D, C.cWall1);
    b.box(0, 0, cz, W + 0.02, 0.5, D + 0.02, C.concrete);
    storefront(b, 0, fr, W - 0.24, 0.5, 3.6, { glass: C.glass, frame: C.frame });
    b.box(0, 4.4, fr - 0.12, 0.66, 0.2, 0.24, C.cCanopy);
    bandZ(b, 0, cz, W, D, base, 0.5, C.cCanopy, 0.03);
    const tw = 0.56, td = 0.48, tz = cz + 0.04, ty = base;
    const top = glassTower(b, 0, tz, tw, td, ty, nf, st, { glass: C.glass, spandrel: C.cWall1, mull: C.frame }); // 29.4
    // 竖向装饰翼板（立面节奏，也加强塔楼的垂直感）
    for (const x of [-0.2, -0.07, 0.07, 0.2]) {
      b.box(x, ty, tz - td / 2 - 0.05, 0.028, nf * st, 0.09, C.cWall2);
      b.box(x, ty, tz + td / 2 + 0.05, 0.028, nf * st, 0.09, C.cWall2);
    }
    parapet(b, 0, tz, tw, td, top, 0.8, C.cCanopy, 0.05);
    // 顶冠（逐级收分）+ 塔名 + 桅杆
    b.box(0, top, tz, tw - 0.06, 1.6, td - 0.06, C.cWall2);
    b.box(0, top + 1.6, tz, tw - 0.18, 1.2, td - 0.18, C.cGlassCap);
    b.box(0, top + 0.3, tz - (td - 0.06) / 2 - 0.03, 0.4, 0.9, 0.07, C.cSign);
    b.box(0.12, top + 2.8, tz + 0.04, 0.035, 3.4, 0.035, C.cCanopy);
    acBox(b, -0.16, top + 2.8, tz + 0.06);
  });

  add('c4_1', 'C', 4, ['glass', 'curtain', 'obs'], (b) => {
    const W = 0.86, D = 0.72, cz = 0.09, fr = cz - D / 2; // fr = -0.27
    const base = 7.0, st = 3.2, nf = 7;
    b.box(0, 0, cz, W, base, D, C.cWall2);
    b.box(0, 0, cz, W + 0.02, 0.5, D + 0.02, C.concrete);
    storefront(b, 0, fr, W - 0.24, 0.5, 3.6, { glass: C.glass, frame: C.frame });
    b.box(0, 4.4, fr - 0.12, 0.72, 0.2, 0.24, C.cCanopy);
    bandZ(b, 0, cz, W, D, base, 0.5, C.cCanopy, 0.03);
    const tw = 0.54, td = 0.46, tz = cz + 0.04, ty = base;
    const top = glassTower(b, 0, tz, tw, td, ty, nf, st, { glass: C.glass, spandrel: C.cWall1, mull: C.frame }); // 29.4
    // 竖向装饰翼板
    for (const x of [-0.2, -0.07, 0.07, 0.2]) {
      b.box(x, ty, tz - td / 2 - 0.05, 0.028, nf * st, 0.09, C.cWall2);
      b.box(x, ty, tz + td / 2 + 0.05, 0.028, nf * st, 0.09, C.cWall2);
    }
    // 顶部观景层（外挑玻璃环廊）
    const oh = 3.6;
    b.box(0, top, tz, tw + 0.14, oh, td + 0.14, C.cWall1);
    b.box(0, top + 0.7, tz, tw + 0.17, 2.2, td + 0.17, C.glass);
    for (const x of [-tw / 2 - 0.085, 0, tw / 2 + 0.085]) b.box(x, top + 0.7, tz - td / 2 - 0.09, 0.045, 2.2, 0.025, C.frame);
    bandZ(b, 0, tz, tw + 0.14, td + 0.14, top + oh, 0.5, C.cCanopy, 0.03);
    b.box(0, top + oh, tz, 0.3, 1.3, 0.3, C.cWall2);
    b.cone(0, top + oh + 1.3, tz, 0.12, 6.4, C.cCanopy, 8);
    b.cyl(0, top + oh + 7.7, tz, 0.018, 3.4, C.dark, 6);
    // 观景层下方的竖招牌
    b.box(tw / 2 + 0.02, top - 5.0, tz - td / 2 - 0.04, 0.075, 3.6, 0.1, C.cSign);
  });

  add('c4_2', 'C', 4, ['glass', 'curtain', 'skew'], (b) => {
    const W = 0.86, D = 0.72, cz = 0.09, fr = cz - D / 2; // fr = -0.27
    const base = 7.0, st = 3.2, nf = 7;
    b.box(0, 0, cz, W, base, D, C.cWall1);
    b.box(0, 0, cz, W + 0.02, 0.5, D + 0.02, C.concrete);
    storefront(b, 0, fr, W - 0.24, 0.5, 3.6, { glass: C.glass, frame: C.frame });
    b.box(0, 4.4, fr - 0.12, 0.68, 0.2, 0.24, C.cCanopy);
    bandZ(b, 0, cz, W, D, base, 0.5, C.cCanopy, 0.03);
    const tw = 0.56, td = 0.48, tz = cz + 0.04, ty = base;
    const top = glassTower(b, 0, tz, tw, td, ty, nf, st, { glass: C.glass, spandrel: C.cWall1, mull: C.frame }); // 29.4
    // 竖向装饰翼板
    for (const x of [-0.2, -0.07, 0.07, 0.2]) {
      b.box(x, ty, tz - td / 2 - 0.05, 0.028, nf * st, 0.09, C.cWall2);
      b.box(x, ty, tz + td / 2 + 0.05, 0.028, nf * st, 0.09, C.cWall2);
    }
    // 斜切屋顶：两个反向斜面 + 顶部设备间
    b.box(0, top, tz, tw, 0.5, td, C.cWall2);
    b.rbox(-0.1, top + 2.0, tz, 0.34, 0.12, td - 0.04, C.cGlassCap, 0, 0, 0.55);
    b.rbox(0.19, top + 1.5, tz, 0.2, 0.12, td - 0.04, C.cCanopy, 0, 0, -0.2);
    b.gable(0.1, top + 0.5, tz, 0.26, 1.8, 0.28, C.cGlassCap);
    b.box(-0.18, top + 0.5, tz + 0.08, 0.14, 1.0, 0.16, C.cWall2);
    acBox(b, -0.02, top + 0.5, tz + 0.14);
  });

  add('c5_0', 'C', 5, ['glass', 'curtain', 'spire', 'sign'], (b) => {
    const W = 0.9, D = 0.76, cz = 0.08, fr = cz - D / 2; // fr = -0.3
    const base = 7.5, st = 3.3;
    b.box(0, 0, cz, W, base, D, C.cWall1);
    b.box(0, 0, cz, W + 0.02, 0.55, D + 0.02, C.concrete);
    storefront(b, 0, fr, W - 0.26, 0.5, 3.8, { glass: C.glass, frame: C.frame });
    b.box(0, 4.8, fr - 0.12, 0.72, 0.22, 0.22, C.cCanopy);
    bandZ(b, 0, cz, W, D, base, 0.55, C.cCanopy, 0.03);
    const tz = cz + 0.02;
    // 三段退台玻璃幕墙
    let y = base;
    y = glassTower(b, 0, tz, 0.66, 0.58, y, 6, st, { glass: C.glass, spandrel: C.cWall1, mull: C.frame }); // 27.3
    b.box(0, y, tz, 0.72, 0.6, 0.64, C.cWall2);
    y = glassTower(b, 0, tz, 0.5, 0.44, y + 0.6, 6, st, { glass: C.glass, spandrel: C.cWall1, mull: C.frame }); // 47.7
    b.box(0, y, tz, 0.56, 0.6, 0.5, C.cWall2);
    y = glassTower(b, 0, tz, 0.36, 0.32, y + 0.6, 4, st, { glass: C.glass, spandrel: C.cWall1, mull: C.frame }); // 61.5
    // 顶冠 + 塔名招牌 + 尖塔
    b.box(0, y, tz, 0.42, 0.6, 0.38, C.cCanopy);
    b.box(0, y + 0.6, tz, 0.36, 2.0, 0.32, C.cWall2);
    b.box(0, y + 1.0, tz - 0.19, 0.3, 0.9, 0.07, C.cSign);
    b.cone(0, y + 2.6, tz, 0.11, 8.6, C.cCanopy, 8);
    b.cyl(0, y + 11.2, tz, 0.018, 4.0, C.dark, 6);
    bladeSign(b, -W / 2 + 0.12, 9.0, fr - 0.02, 8.0, 0.09, 0.18, C.cSign2, C.cSign);
  });

  add('c5_1', 'C', 5, ['glass', 'curtain', 'bridge', 'sign'], (b) => {
    const W = 0.92, D = 0.74, cz = 0.08, fr = cz - D / 2; // fr = -0.29
    const base = 7.2, st = 3.2, nfA = 8, nfB = 6;
    b.box(0, 0, cz, W, base, D, C.cWall2);
    b.box(0, 0, cz, W + 0.02, 0.55, D + 0.02, C.concrete);
    storefront(b, 0, fr, W - 0.26, 0.5, 3.7, { glass: C.glass, frame: C.frame });
    b.box(0, 4.7, fr - 0.12, 0.72, 0.22, 0.22, C.cCanopy);
    bandZ(b, 0, cz, W, D, base, 0.55, C.cCanopy, 0.03);
    const tz = cz + 0.02;
    // 双塔（玻璃幕墙）+ 空中大堂连廊
    const topA = glassTower(b, -0.22, tz, 0.36, 0.46, base, nfA, st, { glass: C.glass, spandrel: C.cWall1, mull: C.frame }); // 32.8
    const topB = glassTower(b, 0.22, tz, 0.36, 0.46, base, nfB, st, { glass: C.glass, spandrel: C.cWall1, mull: C.frame }); // 26.4
    const cy = base + 3 * st;
    b.box(0, cy, tz, 0.2, 2.4, 0.3, C.cWall1);
    b.box(0, cy + 0.6, tz, 0.2, 1.4, 0.32, C.glass);
    bandZ(b, -0.22, tz, 0.36, 0.46, topA, 0.5, C.cCanopy, 0.03);
    bandZ(b, 0.22, tz, 0.36, 0.46, topB, 0.5, C.cCanopy, 0.03);
    b.box(-0.22, topA, tz, 0.3, 1.4, 0.4, C.cWall2);
    b.box(0.22, topB, tz, 0.3, 1.4, 0.4, C.cWall2);
    b.cone(-0.22, topA + 1.4, tz, 0.08, 7.4, C.cCanopy, 8);
    b.cone(0.22, topB + 1.4, tz, 0.08, 5.6, C.cCanopy, 8);
    b.box(0, topA - 3.4, tz + 0.26, 0.4, 1.1, 0.07, C.cSign);
  });

  add('c5_2', 'C', 5, ['glass', 'round', 'obs', 'spire'], (b) => {
    const D = 0.76, cz = 0.09, cy = cz + 0.02;
    const base = 7.6, th = 39.0, r = 0.26;
    b.box(0, 0, cz, 0.88, base, D, C.cWall1);
    b.box(0, 0, cz, 0.9, 0.55, D + 0.02, C.concrete);
    storefront(b, 0, cz - D / 2, 0.6, 0.5, 3.8, { glass: C.glass, frame: C.frame });
    bandZ(b, 0, cz, 0.88, D, base, 0.55, C.cCanopy, 0.03);
    // 圆柱玻璃塔身 + 每层窗槛环 + 竖向竖梃环
    const ty = base;
    b.cyl(0, ty, cy, r, th, C.glass, 12);
    const st = 3.25, nf = 12;
    for (let k = 0; k < nf; k++) b.cyl(0, ty + k * st, cy, r * 1.025, 0.75, C.cWall1, 12);
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      b.box(Math.cos(a) * (r + 0.012), ty, cy + Math.sin(a) * (r + 0.012), 0.032, th, 0.032, C.frame);
    }
    // 顶部圆盘观景台 + 顶冠 + 尖塔
    b.cyl(0, ty + th, cy, 0.38, 3.4, C.cWall1, 12);
    b.cyl(0, ty + th + 0.8, cy, 0.385, 2.0, C.glass, 12);
    b.cyl(0, ty + th + 3.4, cy, 0.34, 0.8, C.cCanopy, 12);
    b.cyl(0, ty + th + 4.2, cy, 0.2, 1.4, C.cWall2, 12);
    b.cone(0, ty + th + 5.6, cy, 0.1, 9.0, C.cCanopy, 8);
    b.cyl(0, ty + th + 14.6, cy, 0.018, 3.6, C.dark, 6);
    b.box(0, 4.8, cz - D / 2 - 0.12, 0.62, 0.2, 0.2, C.cCanopy);
  });

  // =================================================================
  // 工业 I：水泥灰/金属板墙面 + 锯齿采光屋顶 / 烟囱 / 储罐 / 球罐 / 管廊 / 集装箱 / 装卸货台
  // =================================================================
  add('i1_0', 'I', 1, ['sawtooth', 'dock'], (b) => {
    const W = 0.84, D = 0.66, cz = 0.1, fr = cz - D / 2; // fr = -0.23
    b.box(0, 0, cz, W + 0.03, 0.6, D + 0.03, C.concrete);
    b.box(0, 0.6, cz, W, 4.2, D, C.iWall1);                       // 檐口 4.8
    sawtooth(b, 0, 4.8, cz, W, D, 3, 1.5, C.iRoof, C.sky);        // 顶 ~6.3
    // 装卸货台 + 卷帘门 + 雨棚
    b.box(-0.13, 0, fr - 0.06, 0.5, 1.0, 0.12, C.concrete);
    b.box(-0.13, 1.0, fr - 0.005, 0.44, 2.4, 0.035, C.iDark);
    b.box(-0.13, 4.0, fr - 0.1, 0.56, 0.24, 0.22, C.iRoof);
    // 车间高窗带 + 警示色标牌 + 屋顶通风器
    rowZ(b, 0.16, 0.42, 2, fr, -1, 2.6, 1.3, C.iWin, { w: 0.095 });
    b.box(0.29, 3.8, fr - 0.005, 0.22, 0.72, 0.05, C.iYellow);
    b.box(0.29, 3.96, fr - 0.04, 0.16, 0.36, 0.03, C.iDark);
    b.cyl(0.05, 5.6, cz + 0.18, 0.05, 1.0, C.iMetal, 6);
  });

  add('i1_1', 'I', 1, ['stack', 'container', 'gable'], (b) => {
    const W = 0.6, D = 0.62, cz = 0.16, fr = cz - D / 2; // fr = -0.15
    b.box(-0.1, 0, cz, W, 5.8, D, C.iWall2);
    b.box(-0.1, 0, cz, W + 0.03, 0.5, D + 0.03, C.concrete);
    b.box(-0.1, 5.8, cz, W + 0.06, 0.5, D + 0.06, C.iRoof);
    b.gable(-0.1, 6.3, cz, W + 0.06, 1.6, D + 0.08, C.iRoofD);    // 顶 7.9
    // 小烟囱（穿屋面）
    stack(b, 0.06, 6.4, cz + 0.14, 0.075, 6.4, C.iStack, C.iRed); // 顶 12.8
    // 前货台 + 卷帘门 + 集装箱堆
    b.box(-0.1, 0, fr - 0.04, 0.5, 0.9, 0.1, C.concrete);
    b.box(-0.1, 0.9, fr - 0.005, 0.4, 2.3, 0.035, C.iDark);
    container(b, 0.3, 0, -0.3, 0.22, 1.4, 0.26, C.container[1]);
    container(b, 0.3, 1.4, -0.3, 0.22, 1.4, 0.26, C.container[0]);
    // 侧墙高窗
    rowZ(b, -0.34, 0.12, 3, fr, -1, 3.6, 1.4, C.iWin, { w: 0.09 });
  });

  add('i1_2', 'I', 1, ['gable', 'awning', 'vent'], (b) => {
    const cz = 0.16, fr = -0.11;
    b.box(0, 0, cz, 0.8, 0.55, 0.5, C.concrete);
    b.box(0, 0.55, cz, 0.76, 4.0, 0.46, C.iWall3);
    b.gable(0, 4.55, cz, 0.84, 2.0, 0.54, C.iRoof);               // 顶 6.55
    // 屋脊通风器（三个小帽）
    for (const x of [-0.22, 0, 0.22]) {
      b.box(x, 6.0, cz, 0.14, 0.9, 0.1, C.iMetal);
      b.box(x, 6.9, cz, 0.18, 0.2, 0.14, C.iRoofD);
    }
    // 前雨棚 + 支柱 + 大卷帘门 + 高窗
    b.box(0, 3.6, -0.32, 0.7, 0.18, 0.26, C.iRoof);
    for (const x of [-0.32, 0.32]) b.box(x, 0, -0.42, 0.055, 3.6, 0.055, C.iMetal);
    b.box(0, 0.55, fr - 0.005, 0.5, 2.5, 0.035, C.iDark);
    rowZ(b, -0.28, 0.28, 2, fr, -1, 3.7, 1.0, C.iWin, { w: 0.11 });
    b.box(-0.34, 0.55, fr - 0.005, 0.14, 1.2, 0.035, C.iYellow);
  });

  add('i2_0', 'I', 2, ['sawtooth', 'stack', 'dock'], (b) => {
    const W = 0.86, D = 0.64, cz = 0.14, fr = cz - D / 2; // fr = -0.18
    b.box(0, 0, cz, W + 0.03, 0.6, D + 0.03, C.concrete);
    b.box(0, 0.6, cz, W, 6.2, D, C.iWall1);                        // 檐口 6.8
    sawtooth(b, 0, 6.8, cz, W, D, 4, 1.8, C.iRoof, C.sky);         // 顶 8.6
    stack(b, 0.32, 7.2, cz + 0.18, 0.1, 13.0, C.iStack, C.iRed);   // 顶 20.2
    // 货台 + 卷帘门 + 雨棚 + 高窗 + 侧管
    b.box(-0.18, 0, fr - 0.05, 0.44, 1.0, 0.1, C.concrete);
    b.box(-0.18, 1.0, fr - 0.005, 0.38, 2.7, 0.035, C.iDark);
    b.box(-0.18, 3.9, fr - 0.1, 0.5, 0.22, 0.2, C.iRoof);
    rowZ(b, 0.06, 0.4, 2, fr, -1, 4.0, 1.4, C.iWin, { w: 0.105 });
    pipeX(b, -0.42, 0.44, 5.4, fr - 0.03, 0.035);
    pipeRack(b, -0.42, fr - 0.03, 5.4, 5.6);
    pipeRack(b, 0.44, fr - 0.03, 5.4, 5.6);
  });

  add('i2_1', 'I', 2, ['container', 'dock', 'awning'], (b) => {
    const W = 0.84, D = 0.58, cz = 0.2, fr = cz - D / 2; // fr = -0.09
    b.box(0, 0, cz, W, 6.4, D, C.iWall2);
    b.box(0, 0, cz, W + 0.03, 0.55, D + 0.03, C.concrete);
    b.box(0, 6.4, cz, W + 0.06, 0.55, D + 0.06, C.iRoof);
    // 屋脊通风带
    for (let k = 0; k < 5; k++) b.box(-0.32 + k * 0.16, 6.95, cz, 0.1, 0.7, 0.14, C.iMetal);
    // 长货台 + 一排卷帘门 + 大雨棚（悬挑）
    b.box(0, 0, fr - 0.07, W - 0.06, 1.0, 0.14, C.concrete);
    for (let k = 0; k < 4; k++) b.box(-0.27 + k * 0.18, 1.0, fr - 0.005, 0.15, 2.7, 0.035, C.iDark);
    b.box(0, 4.0, fr - 0.13, W - 0.04, 0.22, 0.3, C.iRoof);
    // 前院集装箱堆（两组，上下两层错色）
    container(b, -0.26, 0, -0.41, 0.28, 1.4, 0.15, C.container[0]);
    container(b, 0.06, 0, -0.41, 0.28, 1.4, 0.15, C.container[1]);
    container(b, 0.38, 0, -0.41, 0.28, 1.4, 0.15, C.container[2]);
    container(b, -0.1, 1.4, -0.41, 0.28, 1.4, 0.15, C.container[3]);
    b.box(0.14, 7.6, cz - 0.1, 0.12, 1.0, 0.12, C.iMetal);
  });

  add('i2_2', 'I', 2, ['sawtooth', 'tank', 'stack', 'pipe'], (b) => {
    const D = 0.56, cz = 0.18, fr = cz - D / 2; // fr = -0.1
    b.box(-0.2, 0, cz, 0.46, 7.2, D, C.iWall1);
    b.box(-0.2, 0, cz, 0.48, 0.55, D + 0.02, C.concrete);
    sawtooth(b, -0.2, 7.2, cz, 0.46, D, 3, 1.6, C.iRoof, C.sky);   // 8.8
    b.box(0.22, 0, cz, 0.4, 5.2, D, C.iWall2);
    b.box(0.22, 0, cz, 0.42, 0.55, D + 0.02, C.concrete);
    b.box(0.22, 5.2, cz, 0.44, 0.5, D + 0.04, C.iRoof);
    // 立式储罐 + 烟囱 + 管廊
    tank(b, 0.26, 0, -0.31, 0.13, 5.6, C.iTank);
    stack(b, 0.36, 5.6, cz + 0.1, 0.075, 9.0, C.iStack, C.iRed);
    pipeX(b, -0.4, 0.1, 3.0, fr - 0.05, 0.035);
    pipeX(b, -0.4, 0.1, 3.4, fr - 0.05, 0.028);
    // 卷帘门 + 高窗
    b.box(-0.22, 0.55, fr - 0.005, 0.3, 2.5, 0.035, C.iDark);
    rowZ(b, -0.38, 0.0, 2, fr, -1, 4.6, 1.2, C.iWin, { w: 0.1 });
  });

  add('i2_3', 'I', 2, ['gable', 'container', 'dock'], (b) => {
    const D = 0.56, cz = 0.2, fr = cz - D / 2; // fr = -0.08
    b.box(0, 0, cz, 0.86, 6.4, D, C.iWall3);
    b.box(0, 0, cz, 0.88, 0.55, D + 0.02, C.concrete);
    b.gable(0, 6.4, cz, 0.94, 2.2, D + 0.06, C.iRoof);            // 8.6
    // 货台 + 三个卷帘门 + 雨棚
    b.box(0, 0, fr - 0.07, 0.84, 1.0, 0.14, C.concrete);
    for (const x of [-0.26, 0, 0.26]) b.box(x, 1.0, fr - 0.005, 0.18, 2.8, 0.035, C.iDark);
    b.box(0, 4.1, fr - 0.13, 0.86, 0.22, 0.26, C.iRoof);
    // 前院集装箱（两层）+ 通风器
    container(b, -0.26, 0, -0.41, 0.26, 1.4, 0.15, C.container[4]);
    container(b, 0.04, 0, -0.41, 0.26, 1.4, 0.15, C.container[5]);
    container(b, 0.34, 0, -0.41, 0.26, 1.4, 0.15, C.container[6]);
    container(b, -0.11, 1.4, -0.41, 0.26, 1.4, 0.15, C.container[1]);
    for (const x of [-0.2, 0.2]) {
      b.box(x, 7.6, cz, 0.12, 0.8, 0.1, C.iMetal);
      b.box(x, 8.4, cz, 0.16, 0.2, 0.14, C.iRoofD);
    }
  });

  add('i3_0', 'I', 3, ['sawtooth', 'stack', 'tank', 'pipe'], (b) => {
    const W = 0.9, D = 0.56, cz = 0.18, fr = cz - D / 2; // fr = -0.1
    b.box(0, 0, cz, W + 0.03, 0.65, D + 0.03, C.concrete);
    b.box(0, 0.65, cz, W, 8.35, D, C.iWall1);                      // 檐口 9.0
    sawtooth(b, 0, 9.0, cz, W, D, 4, 2.0, C.iRoof, C.sky);         // 11.0
    // 主烟囱（穿屋面）
    stack(b, 0.32, 9.4, cz + 0.06, 0.12, 19.0, C.iStack, C.iRed);  // 28.4
    // 前院设备：两座立罐 + 管廊 + 管架
    tank(b, -0.32, 0, -0.34, 0.15, 6.4, C.iTank);
    tank(b, 0.3, 0, -0.34, 0.13, 5.0, C.iTank);
    pipeX(b, -0.34, 0.3, 3.4, -0.4, 0.04);
    pipeX(b, -0.34, 0.3, 3.8, -0.4, 0.03);
    pipeRack(b, -0.02, -0.34, 3.8, 4.0);
    // 装卸门 + 雨棚 + 高窗带
    b.box(0, 0.65, fr - 0.005, 0.34, 2.6, 0.035, C.iDark);
    b.box(0, 3.6, fr - 0.1, 0.4, 0.2, 0.18, C.iRoof);
    rowZ(b, -0.42, 0.42, 5, fr, -1, 6.2, 1.5, C.iWin, { w: 0.1 });
  });

  add('i3_1', 'I', 3, ['silo', 'conveyor', 'stack'], (b) => {
    // 筒仓群（前排 3 座）+ 提升塔 + 斜输送带 + 后排低厂房
    b.box(-0.06, 0, 0.32, 0.72, 5.4, 0.28, C.iWall1);
    b.box(-0.06, 5.4, 0.32, 0.76, 0.5, 0.32, C.iRoof);
    b.box(-0.06, 0, 0.32, 0.74, 0.5, 0.3, C.concrete);
    for (const x of [-0.3, -0.02, 0.26]) silo(b, x, 0, -0.27, 0.135, 8.4); // 顶 ~11.9
    // 提升塔（右后）
    b.box(0.34, 0, 0.22, 0.22, 15.0, 0.24, C.iWall2);
    b.box(0.34, 0, 0.22, 0.24, 0.5, 0.26, C.concrete);
    b.box(0.34, 15.0, 0.22, 0.26, 0.7, 0.28, C.iRoof);
    stack(b, 0.34, 15.7, 0.22, 0.075, 6.0, C.iStack, C.iRed);
    // 斜输送带：从筒仓顶通到提升塔顶
    b.box(0.16, 2.0, -0.05, 0.13, 9.4, 0.18, C.iMetal);
    b.box(0.16, 11.2, 0.1, 0.15, 0.5, 0.5, C.iMetal);
    b.box(0.16, 6.0, -0.05, 0.16, 0.2, 0.24, C.iRoofD);
    b.box(0.16, 8.6, -0.05, 0.16, 0.2, 0.24, C.iRoofD);
    // 低厂房的高窗
    rowZ(b, -0.36, 0.24, 3, 0.32 - 0.14, -1, 3.2, 1.4, C.iWin, { w: 0.1 });
  });

  add('i3_2', 'I', 3, ['sawtooth', 'stack', 'cooling'], (b) => {
    const D = 0.56, cz = 0.2, fr = cz - D / 2; // fr = -0.08
    b.box(-0.24, 0, cz, 0.42, 9.0, D, C.iWall1);
    b.box(-0.24, 0, cz, 0.44, 0.6, D + 0.02, C.concrete);
    sawtooth(b, -0.24, 9.0, cz, 0.42, D, 3, 1.8, C.iRoof, C.sky);  // 10.8
    b.box(0.2, 0, cz, 0.38, 6.4, D, C.iWall2);
    b.box(0.2, 0, cz, 0.4, 0.6, D + 0.02, C.concrete);
    b.box(0.2, 6.4, cz, 0.42, 0.5, D + 0.04, C.iRoof);
    // 前院冷却塔 ×2 + 烟囱
    coolingTower(b, -0.28, 0, -0.32, 0.15, 5.6, C.iWall2);
    coolingTower(b, 0.04, 0, -0.32, 0.13, 4.6, C.iWall2);
    stack(b, 0.30, 6.6, cz + 0.04, 0.085, 14.0, C.iStack, C.iRed);
    pipeX(b, -0.3, 0.3, 3.2, -0.43, 0.035);
    b.box(0.2, 0.6, fr - 0.005, 0.28, 2.5, 0.035, C.iDark);
    rowZ(b, -0.42, -0.08, 2, fr, -1, 5.2, 1.3, C.iWin, { w: 0.095 }); // 只贴在左厂房正立面（右厂房另有窗，不跨两楼之间的缝）
  });

  add('i4_0', 'I', 4, ['stack', 'tank', 'balltank', 'pipe'], (b) => {
    const W = 0.9, D = 0.54, cz = 0.19, fr = cz - D / 2; // fr = -0.08
    b.box(0, 0, cz, W + 0.03, 0.65, D + 0.03, C.concrete);
    b.box(0, 0.65, cz, W, 8.35, D, C.iWall1);                      // 檐口 9.0
    bandZ(b, 0, cz, W, D, 9.0, 0.6, C.iRoof, 0.025);
    // 两座高烟囱（穿屋面）
    stack(b, -0.3, 9.0, cz + 0.02, 0.1, 21.4, C.iStack, C.iRed);   // 30.4（从屋檐 9.0 起，底圆在屋面内）
    stack(b, 0.0, 9.0, cz + 0.02, 0.1, 17.4, C.iStack, C.iRed);    // 26.4
    // 前院：立罐 + 球罐 + 管廊
    tank(b, 0.32, 0, -0.31, 0.14, 7.0, C.iTank);
    ballTank(b, -0.1, 3.2, -0.34, 0.14, C.iTank);
    pipeX(b, -0.38, 0.34, 3.2, -0.4, 0.04);
    pipeX(b, -0.38, 0.34, 3.6, -0.4, 0.03);
    pipeRack(b, 0.14, -0.34, 3.6, 3.8);
    // 卷帘门 + 高窗带 + 警示牌
    b.box(-0.26, 0.65, fr - 0.005, 0.34, 2.8, 0.035, C.iDark);
    rowZ(b, -0.42, 0.42, 5, fr, -1, 6.4, 1.5, C.iWin, { w: 0.1 });
    b.box(0.3, 4.2, fr - 0.005, 0.2, 0.7, 0.05, C.iYellow);
  });

  add('i4_1', 'I', 4, ['dock', 'tank', 'pipe', 'awning'], (b) => {
    const W = 0.9, D = 0.52, cz = 0.2, fr = cz - D / 2; // fr = -0.06
    const h = 11.2;
    b.box(0, 0, cz, W, h, D, C.iWall2);
    b.box(0, 0, cz, W + 0.03, 0.6, D + 0.03, C.concrete);
    b.box(0, h, cz, W + 0.06, 0.55, D + 0.06, C.iRoof);
    for (let k = 0; k < 5; k++) b.box(-0.32 + k * 0.16, h + 0.55, cz, 0.11, 0.7, 0.16, C.iMetal);
    // 前院一排装卸台（五个卷帘口）+ 大雨棚 + 货台
    b.box(0, 0, fr - 0.08, W - 0.06, 1.05, 0.16, C.concrete);
    for (let k = 0; k < 5; k++) b.box(-0.32 + k * 0.16, 1.05, fr - 0.005, 0.13, 3.0, 0.035, C.iDark);
    b.box(0, 4.3, fr - 0.14, W - 0.04, 0.24, 0.3, C.iRoof);
    for (const x of [-0.4, -0.14, 0.14, 0.4]) b.box(x, 1.05, fr - 0.25, 0.06, 3.1, 0.06, C.iMetal);
    // 两侧立罐 + 管廊
    tank(b, -0.36, 0, -0.4, 0.09, 5.0, C.iTank);
    tank(b, 0.36, 0, -0.4, 0.09, 5.0, C.iTank);
    pipeX(b, -0.36, 0.36, 5.6, -0.42, 0.035);
    // 高窗带（两排）
    rowZ(b, -0.4, 0.4, 6, fr, -1, 6.6, 1.5, C.iWin, { w: 0.095 });
    rowZ(b, -0.4, 0.4, 6, fr, -1, 9.2, 1.5, C.iWin, { w: 0.095 });
  });

  add('i4_2', 'I', 4, ['tower', 'balltank', 'stack', 'pipe'], (b) => {
    const D = 0.54, cz = 0.2, fr = cz - D / 2; // fr = -0.07
    // 厂房 + 精炼塔（高塔 + 平台环）+ 球罐 + 卷帘门
    b.box(-0.22, 0, cz, 0.4, 6.4, D, C.iWall1);
    b.box(-0.22, 0, cz, 0.42, 0.6, D + 0.02, C.concrete);
    b.box(-0.22, 6.4, cz, 0.44, 0.5, D + 0.04, C.iRoof);
    // 精炼塔（细高圆柱，带两层平台）
    b.cyl(0.18, 0, cz + 0.04, 0.15, 24.0, C.iTank, 10);
    b.cyl(0.18, 24.0, cz + 0.04, 0.13, 1.6, C.iMetal, 10);
    b.cone(0.18, 25.6, cz + 0.04, 0.15, 2.2, C.iRoof, 10);
    b.cyl(0.18, 8.0, cz + 0.04, 0.21, 0.36, C.iMetal, 10);
    b.cyl(0.18, 15.0, cz + 0.04, 0.21, 0.36, C.iMetal, 10);
    // 前院球罐 ×2 + 管廊 + 卷帘门
    ballTank(b, -0.26, 2.2, -0.34, 0.13, C.iTank);
    ballTank(b, 0.08, 2.2, -0.34, 0.13, C.iTank);
    pipeX(b, -0.36, 0.32, 3.0, -0.43, 0.035);
    pipeX(b, -0.2, 0.32, 3.4, -0.43, 0.028);
    b.box(-0.22, 0.6, fr - 0.005, 0.28, 2.4, 0.035, C.iDark);
    rowZ(b, -0.4, -0.04, 2, fr, -1, 4.4, 1.2, C.iWin, { w: 0.1 });
  });

  add('i5_0', 'I', 5, ['furnace', 'stack', 'tank', 'pipe'], (b) => {
    const D = 0.54, cz = 0.2, fr = cz - D / 2; // fr = -0.07
    // 出铁场/厂房（后排）
    b.box(0.1, 0, cz, 0.46, 11.0, D, C.iWall1);
    b.box(0.1, 0, cz, 0.48, 0.65, D + 0.02, C.concrete);
    b.box(0.1, 11.0, cz, 0.5, 0.6, D + 0.04, C.iRoof);
    // 高炉：炉缸 + 炉身（两段收分）+ 炉喉 + 煤气导出管
    const fx = -0.28, fz = -0.3;
    b.frustum(fx, 0, fz, 0.22, 8.0, C.iStackD);
    b.cyl(fx, 8.0, fz, 0.18, 1.0, C.iMetal, 10);
    b.frustum(fx, 9.0, fz, 0.17, 9.0, C.iStackD);
    b.cyl(fx, 18.0, fz, 0.13, 1.0, C.iMetal, 10);
    b.cone(fx, 19.0, fz, 0.13, 1.2, C.iDark, 10);
    // 斜桥上料（从地面斜到炉顶）
    b.box(-0.28, 6.0, -0.42, 0.1, 6.2, 0.14, C.iMetal);
    b.box(-0.28, 12.2, -0.3, 0.12, 0.5, 0.3, C.iMetal);
    b.box(-0.28, 8.4, -0.42, 0.14, 0.2, 0.2, C.iRoofD);
    // 热风炉 ×3（球形顶立罐）
    for (const [x, z] of [[0.16, 0.12], [0.36, 0.12], [0.26, -0.22]]) {
      b.cyl(x, 0, z, 0.11, 6.2, C.iTank, 10);
      b.sph(x, 6.9, z, 0.23, 1.6, 0.23, C.iTank);
      b.cyl(x, 3.0, z, 0.115, 0.2, C.iMetal, 10);
    }
    // 大烟囱 + 管廊
    stack(b, 0.24, 11.4, cz + 0.1, 0.1, 20.0, C.iStack, C.iRed); // 厂房顶（x∈[-0.13,0.33]）之内
    pipeX(b, -0.3, 0.36, 3.6, -0.42, 0.04);
    pipeX(b, -0.3, 0.36, 4.0, -0.42, 0.03);
    pipeRack(b, 0.06, -0.34, 4.0, 4.2);
    b.box(0.1, 0.65, fr - 0.005, 0.34, 2.8, 0.035, C.iDark);
    rowZ(b, -0.08, 0.34, 3, fr, -1, 6.4, 1.5, C.iWin, { w: 0.1 });
  });

  add('i5_1', 'I', 5, ['sawtooth', 'stack', 'tank', 'conveyor'], (b) => {
    const D = 0.52, cz = 0.21, fr = cz - D / 2; // fr = -0.05
    // 高跨主厂房（钢构墙板 + 锯齿采光顶）+ 大烟囱 + 储罐群 + 斜输送廊
    b.box(0, 0, cz, 0.9, 12.6, D, C.iWall2);
    b.box(0, 0, cz, 0.92, 0.7, D + 0.02, C.concrete);
    sawtooth(b, 0, 12.6, cz, 0.86, D, 4, 2.2, C.iRoof, C.sky);   // 14.8
    // 大烟囱（穿屋面）
    stack(b, 0.30, 13.0, cz + 0.05, 0.11, 19.5, C.iStack, C.iRed);
    // 前院储罐 ×2 + 管廊
    tank(b, -0.3, 0, -0.33, 0.14, 7.0, C.iTank);
    tank(b, 0.0, 0, -0.35, 0.12, 5.6, C.iTank);
    pipeX(b, -0.32, 0.34, 3.4, -0.42, 0.04);
    // 斜输送廊（从罐区斜上厂房）
    b.box(0.24, 4.6, -0.2, 0.13, 6.4, 0.16, C.iMetal);
    b.box(0.24, 11.0, 0.0, 0.15, 0.5, 0.5, C.iMetal);
    b.box(0.24, 7.4, -0.2, 0.16, 0.2, 0.22, C.iRoofD);
    // 大门 + 高窗
    b.box(0.24, 0.7, fr - 0.005, 0.36, 3.0, 0.035, C.iDark);
    rowZ(b, -0.4, 0.1, 4, fr, -1, 8.0, 1.6, C.iWin, { w: 0.1 });
    rowZ(b, -0.4, 0.4, 6, fr, -1, 10.8, 1.4, C.iWin, { w: 0.085 });
  });

  add('i5_2', 'I', 5, ['furnace', 'silo', 'pipe', 'bridge'], (b) => {
    const D = 0.5, cz = 0.21, fr = cz - D / 2; // fr = -0.04
    // 厂房（后排左）+ 高位料仓（右）+ 高炉 + 料桥 + 管道
    b.box(-0.22, 0, cz, 0.44, 9.4, D, C.iWall1);
    b.box(-0.22, 0, cz, 0.46, 0.6, D + 0.02, C.concrete);
    b.box(-0.22, 9.4, cz, 0.48, 0.55, D + 0.04, C.iRoof);
    rowZ(b, -0.4, -0.04, 2, fr, -1, 4.4, 1.3, C.iWin, { w: 0.1 });
    rowZ(b, -0.4, -0.04, 2, fr, -1, 6.8, 1.3, C.iWin, { w: 0.1 });
    // 高位料仓 ×3（钢架 + 圆柱仓 + 锥顶）
    for (const x of [0.1, 0.26, 0.42]) {
      b.cyl(x, 5.6, 0.1, 0.075, 4.4, C.iTank, 8);
      b.cone(x, 10.0, 0.1, 0.08, 1.0, C.iRoof, 8);
      for (const dx of [-0.05, 0.05]) b.box(x + dx, 0, 0.1, 0.04, 5.6, 0.04, C.iMetal);
      b.box(x, 5.4, 0.1, 0.19, 0.28, 0.19, C.iMetal);
      b.box(x, 8.0, 0.1, 0.17, 0.16, 0.17, C.iMetal);
    }
    // 高炉（前排中左：炉缸 + 炉身 + 炉喉）
    const fx = -0.06, fz = -0.34;
    b.frustum(fx, 0, fz, 0.18, 6.6, C.iStackD);
    b.cyl(fx, 6.6, fz, 0.15, 0.8, C.iMetal, 10);
    b.frustum(fx, 7.4, fz, 0.14, 7.4, C.iStackD);
    b.cyl(fx, 14.8, fz, 0.11, 0.8, C.iMetal, 10);
    b.cone(fx, 15.6, fz, 0.11, 0.9, C.iDark, 10);
    // 料桥（从料仓斜下到高炉顶，沿 z 抬高）
    b.box(0.1, 6.4, -0.3, 0.1, 7.4, 0.14, C.iMetal);
    b.box(0.1, 6.2, -0.24, 0.12, 0.5, 0.4, C.iMetal);
    b.box(0.1, 9.0, -0.3, 0.14, 0.2, 0.2, C.iRoofD);
    // 管道 + 卷帘门
    pipeX(b, -0.4, 0.42, 3.2, -0.44, 0.04);
    pipeZ(b, -0.42, 0.1, 3.2, 0.4, 0.04);
    b.box(-0.22, 0.6, fr - 0.005, 0.3, 2.6, 0.035, C.iDark);
    stack(b, 0.26, 9.95, 0.1, 0.07, 10.0, C.iStack, C.iRed); // 落在料仓顶部平台
  });

  return M;
}

const MODEL_LIST = buildModelList();
export const BLD_MODEL_KEYS = MODEL_LIST.map((m) => m.key);

const META = {};
for (const m of MODEL_LIST) META[m.key] = m;

/** 模型标签（用于测试 / 说明）：如 gable / balcony / glass / sign / sawtooth / stack / tank … */
export function bldModelTags(key) { return (META[key] && META[key].tags) || []; }
/** 模型所属分区（'R' | 'C' | 'I'） */
export function bldModelZone(key) { return META[key] ? META[key].zone : null; }

/** 模型的全部部件（供测试审计：窗/墙/阳台贴附关系） */
export function bldModelParts(key) {
  const m = META[key];
  if (!m) return [];
  const b = makeBuilder();
  m.fn(b);
  return b.parts;
}

/** 模型用到的颜色集合（十六进制），便于测试 / 说明 */
export function bldModelColors(key) {
  const m = META[key];
  if (!m) return [];
  const b = makeBuilder();
  m.fn(b);
  return [...new Set(b.parts.map((p) => p.col))];
}

/** 每个「分区+等级」对应的几种变体（渲染时按 bldStyle 取模选择） */
export const BLD_VARIANTS = {};
for (const m of MODEL_LIST) {
  const k = m.zone + m.lv;
  (BLD_VARIANTS[k] || (BLD_VARIANTS[k] = [])).push(m.key);
}

/** 把一组部件合并成一个带顶点色的 BufferGeometry（非索引），同时返回实际最高点 */
function mergeParts(parts) {
  let total = 0;
  const prepared = parts.map((p) => {
    const g = p.g.index ? p.g.toNonIndexed() : p.g.clone();
    total += g.attributes.position.count;
    return { p, g };
  });
  const pos = new Float32Array(total * 3);
  const nrm = new Float32Array(total * 3);
  const col = new Float32Array(total * 3);
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const eul = new THREE.Euler();
  const v = new THREE.Vector3();
  const sc = new THREE.Vector3();
  const nm = new THREE.Matrix3();
  let off = 0, top = 0;
  for (const { p, g } of prepared) {
    eul.set(p.rx || 0, p.ry || 0, p.rz || 0);
    q.setFromEuler(eul);
    m4.compose(v.set(p.x, p.y, p.z), q, sc.set(p.w, p.h, p.d));
    nm.getNormalMatrix(m4);
    const gp = g.attributes.position, gn = g.attributes.normal;
    const base = hexCol(p.col);
    for (let i = 0; i < gp.count; i++) {
      v.fromBufferAttribute(gp, i).applyMatrix4(m4);
      if (v.y > top) top = v.y;
      pos[(off + i) * 3] = v.x; pos[(off + i) * 3 + 1] = v.y; pos[(off + i) * 3 + 2] = v.z;
      v.fromBufferAttribute(gn, i).applyMatrix3(nm).normalize();
      nrm[(off + i) * 3] = v.x; nrm[(off + i) * 3 + 1] = v.y; nrm[(off + i) * 3 + 2] = v.z;
      col[(off + i) * 3] = base[0]; col[(off + i) * 3 + 1] = base[1]; col[(off + i) * 3 + 2] = base[2];
    }
    off += gp.count;
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeBoundingSphere();
  return { geo, top, verts: total };
}

const GEO_CACHE = new Map();
const LOD_CACHE = new Map();
const TOP_CACHE = {};
/** LOD 部件预算：按体量（归一化底面积 × 世界高度）从大到小挑部件，直到三角形数达到预算或部件数达上限 */
export const BLD_LOD_TRI_BUDGET = 100;
export const BLD_LOD_MAX_PARTS = 6;
const BLD_LOD_MIN_VOL = 0.05; // 再小的零件（窗框/栏杆/门把手）一律不进 LOD
/**
 * 取某个模型的 LOD 合并几何（远景/大城用）：按体量保留主楼体、屋顶、大构件（最多 6 个部件、约 100 三角形），
 * 总三角形数约为精细模型的 1/14；与精细几何共用同一套本地坐标系与楼高（y 不缩放）。
 */
export function getBldLodGeometry(key) {
  let g = LOD_CACHE.get(key);
  if (g) return g;
  const m = META[key];
  if (!m) return null;
  const b = makeBuilder();
  m.fn(b);
  const trisOf = (p) => (p.g.index ? p.g.index.count : p.g.attributes.position.count) / 3;
  const cand = b.parts
    .filter((p) => p.w * p.h * p.d >= BLD_LOD_MIN_VOL)
    .sort((p, q) => q.w * q.h * q.d - p.w * p.h * p.d);
  // 极端情况：一个候选都没有 → 退回体量最大的那个部件
  const src = cand.length ? cand : [b.parts.slice().sort((p, q) => q.w * q.h * q.d - p.w * p.h * p.d)[0]];
  const picked = [];
  let tris = 0;
  for (const p of src) {
    if (picked.length >= BLD_LOD_MAX_PARTS) break;
    const t = trisOf(p);
    if (picked.length > 0 && tris + t > BLD_LOD_TRI_BUDGET) break;
    picked.push(p);
    tris += t;
  }
  const r = mergeParts(picked);
  LOD_CACHE.set(key, r.geo);
  return r.geo;
}

/**
 * LOD 几何缓存键：同一 key 的 LOD 与精细几何各存一份；这里用于测试/诊断输出
 * 返回 { full: 三角形数, lod: 三角形数, ratio }
 */
export function bldLodStats(key) {
  const full = getBldGeometry(key), lod = getBldLodGeometry(key);
  if (!full || !lod) return null;
  const tf = (full.index ? full.index.count : full.attributes.position.count) / 3;
  const tl = (lod.index ? lod.index.count : lod.attributes.position.count) / 3;
  return { full: tf, lod: tl, ratio: tf > 0 ? tl / tf : 0 };
}

/** 取某个模型的合并几何（首次调用时构建，并缓存楼高） */
export function getBldGeometry(key) {
  let g = GEO_CACHE.get(key);
  if (g) return g;
  const m = META[key];
  if (!m) return null;
  const b = makeBuilder();
  m.fn(b);
  const r = mergeParts(b.parts);
  GEO_CACHE.set(key, r.geo);
  TOP_CACHE[key] = r.top;
  return r.geo;
}

/** 每个模型的楼高（世界单位，精确取合并几何最高点），供施工生长动画按层切片 */
export function bldModelTop(key) {
  if (TOP_CACHE[key] === undefined) getBldGeometry(key);
  return TOP_CACHE[key] || 10;
}

/** 某分区 + 等级的可选变体 key 列表 */
export function variantsOf(zoneKey, lv) {
  return BLD_VARIANTS[zoneKey + lv] || BLD_VARIANTS[zoneKey + 1] || [];
}

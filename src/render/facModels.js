// 程序化服务设施模型库（白模风：盒体 / 圆柱 / 圆锥台 / 球体 / 双坡顶拼装 + 顶点色）
// 每个模型以「设施占地中心」为原点、以世界单位建模：
//   x/z ∈ [-size*CELL/2, size*CELL/2]（占地平面），y 从 0（地面）向上。
// 渲染层按 (key, lv) 取合并后的 BufferGeometry，挂到设施组上；升级 / 扩建时自动换成高一级模型。
// 等级差异（lv = 1..3）表现为：扩建附属建筑 / 增加池体、机组、股道、泊位、风机、储罐等，体量与高度同步上升。
import * as THREE from 'three';
import { CELL, FAC_BY_KEY, FAC_MAX_LV, VEHICLE_DEF } from '../sim/constants.js';
import { getVehicleGeometry } from './vehModels.js';

const G_BOX = new THREE.BoxGeometry(1, 1, 1);
const G_CYL = new THREE.CylinderGeometry(0.5, 0.5, 1, 12);
const G_CYL6 = new THREE.CylinderGeometry(0.5, 0.5, 1, 6);
const G_CONE = new THREE.ConeGeometry(0.5, 1, 12);
const G_CONE4 = new THREE.ConeGeometry(0.5, 1, 4);
const G_FRUSTUM = new THREE.CylinderGeometry(0.33, 0.5, 1, 12); // 圆锥台（顶径 = 底径 66%）
const G_SPHERE = new THREE.SphereGeometry(0.5, 10, 7);

function gableGeometry() {
  const p = [];
  const a = [-0.5, 0, -0.5], b = [0.5, 0, -0.5], c = [0, 1, -0.5];
  const d = [-0.5, 0, 0.5], e = [0.5, 0, 0.5], f = [0, 1, 0.5];
  const tri = (...v) => p.push(...v[0], ...v[1], ...v[2]);
  tri(a, c, b); tri(d, e, f);
  tri(a, d, f); tri(a, f, c);
  tri(b, c, f); tri(b, f, e);
  tri(a, b, e); tri(a, e, d);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.computeVertexNormals();
  return g;
}
const G_GABLE = gableGeometry();

// 白模配色（与建筑 / 车辆一致的低饱和灰白系 + 少量语义色）
const C = {
  wall: 0xf2f0ea, wall2: 0xe6e3da, wall3: 0xd7dbe0, roof: 0xcbd0d6, roofD: 0xb4bbc4,
  dark: 0x4d5664, metal: 0xa6aeb8, steel: 0x8c95a1, pipe: 0xb9b6ad,
  glass: 0x9dbad0, glassD: 0x7f9fb8, tint: 0xe8eef2,
  road: 0x646b74, asphalt: 0x585f68, line: 0xf5f5f0, kerb: 0xcfd3d8,
  grass: 0x74b463, grassD: 0x5e9f50, tree: 0x4f9550, treeD: 0x3f7d42, trunk: 0x8a6b4a,
  water: 0x4f9fd6, waterD: 0x3c86bb, sand: 0xd6c6a2,
  red: 0xd8403a, redD: 0xb8312c, white: 0xf8f8f5, yellow: 0xf2c037, orange: 0xf08c00, blue: 0x3e78b8, cyan: 0x3fb6c9,
  concrete: 0xc9cdd2, concreteD: 0xb2b7be, black: 0x2f3338, coal: 0x3a3d42,
  box: [0xd9603a, 0x3e78b8, 0x4f9f5f, 0xd9a63a, 0x8a63b8, 0xc8ccd0, 0xc0563f],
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
  const add = (g, x, y, z, w, h, d, col, rx = 0, ry = 0, rz = 0) => {
    // 普通图元以「底面 y」传参 → 转成中心 y；双坡顶几何底在 y=0 → 直接用 y
    const yc = g === G_GABLE ? y : y + h / 2;
    parts.push({ g, x, y: yc, z, w, h, d, col, rx, ry, rz });
  };
  const b = {
    parts,
    /** 盒体：y = 底面高度，w/h/d = 尺寸 */
    box: (x, y, z, w, h, d, col = C.wall) => add(G_BOX, x, y, z, w, h, d, col),
    /** 旋转盒（斜梁 / 叶片 / 斜板）：rx/ry/rz 为绕部件中心的欧拉角 */
    rbox: (x, y, z, w, h, d, col = C.wall, ry = 0, rz = 0, rx = 0) => add(G_BOX, x, y, z, w, h, d, col, rx, ry, rz),
    /** 竖圆柱：r = 半径，h = 高，y = 底面 */
    cyl: (x, y, z, r, h, col = C.metal, seg = 12) => add(seg <= 6 ? G_CYL6 : G_CYL, x, y, z, r * 2, h, r * 2, col),
    /** 圆锥台（冷却塔 / 烟囱 / 筒仓）：rBot / rTop 顶底半径（顶径固定 = 底径 66%），h 高 */
    frustum: (x, y, z, rBot, h, col = C.metal) => add(G_FRUSTUM, x, y, z, rBot * 2, h, rBot * 2, col),
    cone: (x, y, z, r, h, col = C.roof, seg = 12) => add(seg === 4 ? G_CONE4 : G_CONE, x, y, z, r * 2, h, r * 2, col),
    gable: (x, y, z, w, h, d, col = C.roof) => add(G_GABLE, x, y, z, w, h, d, col),
    /** 旋转盒（以部件中心为中心，直接传中心 y） */
    rc: (x, yc, z, w, h, d, col, ry = 0, rz = 0, rx = 0) => parts.push({ g: G_BOX, x, y: yc, z, w, h, d, col, rx, ry, rz }),
    /** 球体（中心 y） */
    sph: (x, yc, z, w, h, d, col) => parts.push({ g: G_SPHERE, x, y: yc, z, w, h, d, col, rx: 0, ry: 0, rz: 0 }),
    /** 路网车辆模型（与路上行驶的同一几何、同一 0.5 缩放；自带顶点色）：(x, 落地 y, z)，ry 旋转（车头本地 -z） */
    veh: (kind, x, y, z, ry = 0, scale = 0.5) => parts.push({ g: getVehicleGeometry(kind), x, y, z, w: scale, h: scale, d: scale, own: true, tint: kind, rx: 0, ry, rz: 0 }),
  };
  return b;
}

/** 把部件合并成一个带顶点色的非索引 BufferGeometry，同时返回最高点 */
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
  const s = new THREE.Vector3();
  const nm = new THREE.Matrix3();
  let off = 0;
  let top = 0;
  for (const { p, g } of prepared) {
    eul.set(p.rx || 0, p.ry || 0, p.rz || 0);
    q.setFromEuler(eul);
    m4.compose(v.set(p.x, p.y, p.z), q, s.set(p.w, p.h, p.d));
    nm.getNormalMatrix(m4);
    const gp = g.attributes.position, gn = g.attributes.normal;
    const gc = p.own && g.attributes.color ? g.attributes.color : null;
    // 路网车辆几何的「车身」顶点是白色，靠实例色染成车型基色（VEHICLE_DEF.color）；这里同样乘上去
    const tint = p.own && p.tint && VEHICLE_DEF[p.tint] ? hexCol(VEHICLE_DEF[p.tint].color) : null;
    const c = gc ? null : hexCol(p.col);
    for (let i = 0; i < gp.count; i++) {
      v.fromBufferAttribute(gp, i).applyMatrix4(m4);
      pos[(off + i) * 3] = v.x; pos[(off + i) * 3 + 1] = v.y; pos[(off + i) * 3 + 2] = v.z;
      if (v.y > top) top = v.y;
      v.fromBufferAttribute(gn, i).applyMatrix3(nm).normalize();
      nrm[(off + i) * 3] = v.x; nrm[(off + i) * 3 + 1] = v.y; nrm[(off + i) * 3 + 2] = v.z;
      if (gc) {
        const tr = tint ? tint[0] : 1, tg = tint ? tint[1] : 1, tb = tint ? tint[2] : 1;
        col[(off + i) * 3] = gc.getX(i) * tr; col[(off + i) * 3 + 1] = gc.getY(i) * tg; col[(off + i) * 3 + 2] = gc.getZ(i) * tb;
      }
      else { col[(off + i) * 3] = c[0]; col[(off + i) * 3 + 1] = c[1]; col[(off + i) * 3 + 2] = c[2]; }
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

// =====================================================================
// 通用组件（树 / 围栏 / 旗杆 / 路灯 / 货车 / 集装箱 / 长椅 …）
// =====================================================================
function tree(b, x, z, s = 1, kind = 0, y0 = 0.1) {
  b.cyl(x, y0, z, 0.16 * s, 0.9 * s, C.trunk, 6);
  if (kind === 1) {
    b.cone(x, y0 + 0.7 * s, z, 0.95 * s, 1.7 * s, C.treeD);
    b.cone(x, y0 + 1.35 * s, z, 0.7 * s, 1.35 * s, C.tree);
  } else {
    b.sph(x, y0 + 1.3 * s, z, 1.35 * s, 1.3 * s, 1.35 * s, kind === 2 ? C.tree : C.treeD);
    b.sph(x + 0.34 * s, y0 + 1.62 * s, z - 0.22 * s, 0.95 * s, 0.9 * s, 0.95 * s, C.tree);
  }
}
/** 矩形围栏（细柱 + 横杆） */
function fenceRect(b, x0, z0, x1, z1, h = 0.9, col = C.steel, step = 1.4, gate = -1) {
  const n = (a, c) => Math.max(1, Math.round(Math.abs(c - a) / step));
  const seg = (ax, az, bx, bz, idx) => {
    if (idx === gate) return;
    const len = Math.hypot(bx - ax, bz - az);
    const ang = Math.atan2(bz - az, bx - ax);
    // 横杆（旋转盒）
    b.rc((ax + bx) / 2, h * 0.55, (az + bz) / 2, len, 0.07, 0.07, col, -ang);
    b.rc((ax + bx) / 2, h * 0.9, (az + bz) / 2, len, 0.07, 0.07, col, -ang);
    const k = Math.max(1, Math.round(len / step));
    for (let i = 0; i <= k; i++) {
      const t = k === 0 ? 0 : i / k;
      b.box(ax + (bx - ax) * t, 0.06, az + (bz - az) * t, 0.1, h, 0.1, col);
    }
  };
  const nx = n(x0, x1), nz = n(z0, z1);
  seg(x0, z0, x1, z0, 0);
  seg(x1, z0, x1, z1, gate === 1 ? -1 : nx);
  seg(x1, z1, x0, z1, 2);
  seg(x0, z1, x0, z0, nz);
}
function flagPole(b, x, z, h = 4.6, col = C.metal, flag = C.red) {
  b.cyl(x, 0.05, z, 0.07, h, col, 6);
  b.box(x + 0.42, h - 0.72, z, 0.78, 0.46, 0.05, flag);
}
function lampPost(b, x, z, h = 3.4, y0 = 0.05) {
  b.cyl(x, y0, z, 0.07, h, C.dark, 6);
  b.box(x + 0.3, y0 + h - 0.1, z, 0.66, 0.1, 0.22, C.metal);
  b.box(x + 0.55, y0 + h - 0.18, z, 0.26, 0.08, 0.3, 0xfdf3c8);
}
/** 小汽车白模（沿 z 朝向，w 宽） */
function carModel(b, x, z, col = 0xc8ccd0, ry = 0, y0 = 0.05) {
  const w = 1.26, l = 2.7;
  const c = Math.cos(ry), s = Math.sin(ry);
  const P = (lx, lz, ww, hh, dd, cc, ly) => {
    const wx = x + lx * c + lz * s, wz = z - lx * s + lz * c;
    b.rc(wx, y0 + ly, wz, ww, hh, dd, cc, ry);
  };
  P(0, 0, w, 0.42, l, col, 0.42);
  P(0, -0.1, w * 0.86, 0.36, l * 0.52, C.glass, 0.82);
  P(0, -0.1, w * 0.8, 0.08, l * 0.48, col, 1.02);
  for (const lz of [-0.82, 0.82]) for (const lx of [-w * 0.5, w * 0.5]) P(lx, lz, 0.16, 0.3, 0.56, C.black, 0.14);
  P(-w * 0.3, -l / 2 - 0.02, 0.26, 0.12, 0.06, 0xfdf3c8, 0.42);
  P(w * 0.3, -l / 2 - 0.02, 0.26, 0.12, 0.06, 0xfdf3c8, 0.42);
}
/** 巴士白模（停靠在总站） */
function busModel(b, x, z, col = 0x3f8eed, ry = 0, y0 = 0.05) {
  const w = 1.7, l = 5.2;
  const c = Math.cos(ry), s = Math.sin(ry);
  const P = (lx, lz, ww, hh, dd, cc, ly) => {
    const wx = x + lx * c + lz * s, wz = z - lx * s + lz * c;
    b.rc(wx, y0 + ly, wz, ww, hh, dd, cc, ry);
  };
  P(0, 0, w, 1.55, l, col, 1.0);
  P(0, 0, w * 0.9, 0.5, l * 0.94, C.glass, 1.82);
  P(0, 0, w * 0.86, 0.1, l * 0.9, C.wall, 2.14);
  for (const lz of [-1.5, 1.5]) for (const lx of [-w * 0.5, w * 0.5]) P(lx, lz, 0.2, 0.5, 0.8, C.black, 0.24);
}
/** 集装箱（沿 z 长 2.9，宽 1.4，高 1.3） */
function container(b, x, z, ci = 0, y0 = 0.05, ry = 0) {
  const col = C.box[ci % C.box.length];
  b.rbox(x, y0, z, 1.4, 1.3, 2.9, col, ry);
  b.rbox(x, y0 + 1.3, z, 1.46, 0.08, 2.96, C.dark, ry);
  b.rbox(x, y0, z, 1.44, 0.06, 2.94, C.dark, ry);
}
/** 大储罐（立式圆柱 + 拱顶 + 侧梯 + 顶部栏杆） */
function tank(b, x, z, r, h, col = C.metal, y0 = 0.05, lv = 1) {
  b.cyl(x, y0, z, r, h, col);
  b.frustum(x, y0 + h, z, r, r * 0.42, col === C.metal ? C.wall2 : col);
  b.cyl(x, y0 + h + r * 0.2, z, r * 0.28, 0.16, C.dark, 8);
  // 侧梯
  b.box(x + r + 0.05, y0, z, 0.12, h, 0.5, C.dark);
  for (let k = 1; k < Math.max(2, Math.round(h / 0.9)); k++) b.box(x + r + 0.05, y0 + k * 0.9, z, 0.16, 0.06, 0.56, C.steel);
  if (lv >= 2) b.cyl(x, y0 + h * 0.62, z, r + 0.06, 0.16, C.steel);
}

/** 水面（扁平圆柱 / 盒） */
function waterDisc(b, x, z, r, y, col = C.water) { b.cyl(x, y, z, r, 0.12, col); }

// =====================================================================
// 公用事业
// =====================================================================
/** 燃煤电厂（3 格）：主厂房 + 锯齿屋顶 + 冷却塔群 + 烟囱 + 煤场 + 升压站 + 办公楼 */
function mPower(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 1.0, S * 1.74, 0.05, S * 1.34, C.asphalt);
  // ---- 主厂房（锅炉房 + 汽机房）----
  const mx = 1.8, mz = 2.9, mw = 10.2, md = 5.6, mh = 6.0 + L * 1.1;
  b.box(mx, 0.18, mz, mw, mh, md, C.wall);
  b.box(mx, 0.18 + mh, mz, mw + 0.24, 0.3, md + 0.24, C.roofD);
  // 立面窗带（前 / 后 / 两端）
  for (let k = 0; k < 2 + L; k++) {
    const y = 1.5 + k * 1.75;
    if (y + 0.7 > mh) break;
    b.box(mx, y, mz - md / 2 - 0.03, mw * 0.9, 0.62, 0.1, C.glass);
    b.box(mx, y, mz + md / 2 + 0.03, mw * 0.9, 0.62, 0.1, C.glass);
    b.box(mx - mw / 2 - 0.03, y, mz, 0.1, 0.62, md * 0.84, C.glass);
    b.box(mx + mw / 2 + 0.03, y, mz, 0.1, 0.62, md * 0.84, C.glass);
  }
  // 锯齿屋顶（4 跨单坡 + 高侧窗）
  const spans = 4;
  for (let k = 0; k < spans; k++) {
    const sx = mx - mw / 2 + (k + 0.5) * (mw / spans);
    b.rc(sx, 0.18 + mh + 0.95, mz, mw / spans * 1.04, 0.14, md * 0.96, C.roof, 0, 0.46);
    b.box(sx, 0.18 + mh + 0.3, mz, mw / spans * 0.92, 0.85, 0.12, C.glass);
  }
  // 厂房屋顶通风器与管道
  for (let k = 0; k < 3; k++) b.box(mx - 4 + k * 4, 0.18 + mh + 0.3, mz + 2.2, 1.4, 0.9, 0.9, C.metal);
  // ---- 冷却塔群（圆台壳体 + 水面 + 蒸汽口）：沿厂房后方一字排开 ----
  const towers = [[-5.4, -5.9], [-0.2, -5.9]];
  if (lv >= 2) towers.push([5.0, -5.9]);
  if (lv >= 3) towers.push([9.4, -2.8]);
  const tH = 4.9 + L * 0.55;
  for (let k = 0; k < towers.length; k++) {
    const [tx, tz] = towers[k];
    const rB = lv >= 3 && k === 3 ? 1.9 : 2.6;
    b.cyl(tx, 0.18, tz, rB + 0.22, 0.5, C.concrete);
    b.frustum(tx, 0.5, tz, rB, tH, C.wall2);
    b.cyl(tx, 0.5 + tH, tz, rB * 0.66, 0.22, C.roofD);
    b.cyl(tx, 0.5 + tH + 0.22, tz, rB * 0.5, 0.14, C.tint);
    b.cyl(tx, 0.7, tz, rB * 0.78, 0.1, C.waterD);
    // 底部支撑环柱
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      b.box(tx + Math.cos(a) * rB * 0.82, 0.5, tz + Math.sin(a) * rB * 0.82, 0.16, 0.5, 0.16, C.steel);
    }
  }
  // ---- 烟囱（圆锥台 + 顶部环 + 警示环）----
  const stacks = [[-8.6, 5.2], [-5.8, 5.2]];
  if (lv >= 2) stacks.push([-3.0, 5.2]);
  const sH = 13.5 + L * 1.6;
  for (const [sx, sz] of stacks) {
    b.box(sx, 0.18, sz, 1.7, 0.7, 1.7, C.concrete);
    b.frustum(sx, 0.88, sz, 0.82, sH, C.wall2);
    b.cyl(sx, 0.88 + sH, sz, 0.3, 0.3, C.dark);
    b.cyl(sx, 0.88 + sH * 0.82, sz, 0.56, 0.34, C.red);
    b.cyl(sx, 0.88 + sH * 0.62, sz, 0.64, 0.26, C.white);
  }
  // ---- 煤场（堆煤 + 挡煤墙 + 输煤栈桥）----
  b.cone(0.6, 8.3, 1.1, 1.5, 2.2, C.coal, 12);
  b.box(0.6, 0.18, 8.3, 4.2, 0.32, 1.2, C.concrete);
  b.rbox(1.2, 1.7, 6.2, 1.0, 0.5, 3.6, C.steel, 0, 0, 0.5); // 斜向输煤栈桥（煤场 → 厂房）
  b.rbox(1.2, 1.9, 6.2, 0.5, 0.14, 3.7, C.dark, 0, 0, 0.5);
  if (lv >= 3) {
    b.cone(0.6, 8.3, 6.4, 1.2, 1.8, C.coal, 12);
    b.rbox(1.6, 1.8, 6.6, 1.0, 0.5, 3.6, C.steel, 0, 0, 0.5);
  }
  // ---- 升压站（围栏 + 变压器 + 绝缘子 + 龙门架）----
  const gx = -8.9, gz = 8.6;
  fenceRect(b, gx - 1.9, gz - 1.7, gx + 1.9, gz + 1.7, 1.0, C.steel, 1.2, 2);
  for (let k = -1; k <= 1; k += 2) {
    b.box(gx + k * 0.9, 0.18, gz, 1.1, 1.0, 1.5, C.steel);
    b.cyl(gx + k * 0.9, 1.18, gz, 0.14, 0.7, C.dark, 6);
    for (let j = 0; j < 3; j++) b.cyl(gx + k * 0.9 - 0.3 + j * 0.3, 1.18, gz - 0.5, 0.07, 0.5, C.wall2, 6);
  }
  b.box(gx, 2.1, gz, 3.2, 0.12, 0.12, C.steel);
  b.box(gx - 1.5, 0.18, gz, 0.12, 2.0, 0.12, C.steel);
  b.box(gx + 1.5, 0.18, gz, 0.12, 2.0, 0.12, C.steel);
  // ---- 办公楼（2~3 层）----
  const ox = -9.2, oz = 2.2, oh = 3.2 + L * 1.0;
  b.box(ox, 0.18, oz, 2.8, oh, 4.4, C.wall);
  b.box(ox, 0.18 + oh, oz, 3.0, 0.2, 4.6, C.roofD);
  for (let k = 0; k < 2 + L; k++) {
    const y = 0.8 + k * 1.0;
    if (y + 0.5 > oh) break;
    b.box(ox, y, oz - 2.23, 2.3, 0.5, 0.08, C.glass);
    b.box(ox + 1.43, y, oz, 0.08, 0.5, 3.8, C.glass);
  }
  b.box(ox, 0.18, oz - 2.3, 1.0, 1.5, 0.1, C.dark);
  // ---- 厂区道路 / 绿化带 ----
  for (let k = 0; k < 4; k++) tree(b, -10.6 + k * 0.01, -8.2 + k * 1.9, 0.85, k % 2, 0.18);
  for (let k = 0; k < 3; k++) tree(b, 10.4, -8.0 + k * 2.0, 0.85, 1, 0.18);
  b.box(0, 0.14, -9.3, S * 1.7, 0.06, 0.3, C.yellow);
}

/**
 * 风力发电机（单台风机，不是一组风电场）：一座设施 = 一台三叶片水平轴风机。
 *   - 占地 2 格：中央混凝土基础 + 塔筒（下粗上细）+ 机舱 + 轮毂 + 3 片叶片（静止朝 -z，面向相机可读）
 *   - 叶轮下方是塔底检修平台与围栏，旁边一座小箱变（升压箱）与接地电缆
 *   - 升级（2/3 级）是「同一台风机」的加高加长：塔筒更高、叶片更长更宽、基础更厚、机舱更大
 *     ——保持「单台」形态，不是叠加多台；顶部高度随等级上升（满足升级体量递增）
 */
function mCleanpower(b, S, lv) {
  const L = lv - 1;
  // 每级加高：塔筒更高、叶片更长（lv1 ≈ 22 / lv2 ≈ 26 / lv3 ≈ 30 世界单位）
  const hubH = 18.6 + L * 3.8;       // 轮毂中心离地高度
  const bladeLen = 5.4 + L * 0.9;    // 叶片长度（根在轮毂，叶尖到叶尖约 2×bladeLen）
  const bladeW = 0.82 + L * 0.06;    // 叶片最大宽度决定（实际用 0.36~0.46 宽）
  // ---- 占地：草地 + 混凝土硬地 ----
  b.box(0, 0, 0, S * 1.94, 0.1, S * 1.94, C.grassD);
  b.box(0, 0.1, 0, S * 1.24, 0.05, S * 1.24, C.concrete);
  b.box(0, 0.15, 0, S * 1.16, 0.03, 1.5, C.asphalt);         // 检修道路
  // ---- 塔基：方形承台 + 圆形基础环（加厚随等级）----
  const bi = 2.5 + L * 0.25;                                   // 承台半边长
  b.box(0, 0.15, 0, bi * 2, 0.42 + L * 0.1, bi * 2, C.concreteD);
  b.box(0, 0.57 + L * 0.1, 0, bi * 1.7, 0.14, bi * 1.7, C.wall2);
  b.cyl(0, 0.71 + L * 0.1, 0, 1.1 + L * 0.05, 0.26, C.steel);  // 基础环
  // ---- 塔筒：下粗上细的圆锥台，分节（3 节 + 加强环）----
  const y0 = 0.97 + L * 0.1;
  const segH = (hubH - y0 - 1.2) / 3;
  let yy = y0;
  for (let s = 0; s < 3; s++) {
    const rBot = (0.96 - s * 0.14) * (1 + L * 0.02);
    b.frustum(0, yy, 0, rBot, segH, s % 2 === 0 ? C.wall : C.wall2);
    b.cyl(0, yy + segH - 0.08, 0, rBot * 0.99 + 0.03, 0.14, C.steel); // 节间加强环
    yy += segH;
  }
  // 塔筒中上部：检修平台 + 护栏（1 级起；2/3 级加梯子）
  const py = y0 + (hubH - y0) * 0.56;
  b.cyl(0, py, 0, 1.5, 0.14, C.steel);
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    b.box(Math.cos(a) * 1.42, py + 0.14, Math.sin(a) * 1.42, 0.08, 0.85, 0.08, C.steel);
  }
  b.cyl(0, py + 0.92, 0, 1.44, 0.07, C.steel);
  // 塔身爬梯（细长条贴在 +z 面）
  for (let k = 0; k < 6 + L * 2; k++) {
    const ry = y0 + 0.6 + k * ((hubH - y0 - 1.4) / (6 + L * 2));
    b.box(0.16, ry, 0.98 - (ry - y0) * 0.014, 0.06, 0.5, 0.06, C.dark);
  }
  // ---- 机舱 + 轮毂 + 叶片：叶轮朝「默认相机方向」（+x/+z 偏 45°），这样常规俯视也能看清三片叶片 ----
  const face = Math.PI / 4;                       // 机舱朝向绕 Y 的偏航角
  const fx = Math.sin(face), fz = Math.cos(face); // 叶轮法线（朝外）
  const hx0 = fx * 0.78, hz0 = fz * 0.78;         // 轮毂中心（在塔轴前方，避免叶片扫塔）
  const ny = hubH - 0.55;
  // 机舱（沿朝向 f 布置，ry = face 让盒体本地 z 轴对准 f）
  b.rc(-fx * 0.42, ny, -fz * 0.42, 1.05 + L * 0.06, 1.05 + L * 0.06, 2.25 + L * 0.12, C.wall2, face);
  b.rc(-fx * 0.42, ny + 0.5, -fz * 0.42, 0.82 + L * 0.05, 0.14, 1.9 + L * 0.1, C.steel, face);
  b.rc(-fx * 0.42, ny - 0.09, -fz * 0.42, 0.9 + L * 0.05, 0.12, 2.0 + L * 0.1, C.dark, face);
  // 机舱尾部散热格栅 + 航空障碍灯（顶部小红灯）
  b.rc(-fx * 1.5, ny + 0.1, -fz * 1.5, 0.62, 0.6, 0.1, C.dark, face);
  b.cyl(0, ny + 0.64, 0, 0.1, 0.28, C.red, 6);
  b.sph(0, ny + 0.98, 0, 0.22, 0.22, 0.22, C.red);
  // 轮毂（球）+ 前锥
  b.sph(hx0, hubH, hz0, 1.05, 1.05, 1.05, C.accent || C.wall);
  b.rc(hx0 + fx * 0.52, hubH, hz0 + fz * 0.52, 0.58, 0.58, 0.7, C.steel, face);
  // 3 片叶片：先在叶轮平面内绕 z 转（rz），再随偏航转（ry = face）
  const rot0 = L * 0.5 + 0.4;   // 各级静态叶片角度略不同（避免三级一模一样）
  const cx = Math.cos(face), sx = Math.sin(face);
  for (let k = 0; k < 3; k++) {
    const a = rot0 + (k * Math.PI * 2) / 3;
    const ca = Math.cos(a), sa = Math.sin(a);
    // 叶轮平面内偏移（局部 x' = (cos face, -sin face)，y 向上）→ 世界坐标
    const px = (r) => hx0 + ca * r * cx;
    const py = (r) => hubH + sa * r;
    const pz = (r) => hz0 - ca * r * sx;
    // 叶片根段（靠近轮毂的加厚根部）
    b.rc(px(0.62), py(0.62), pz(0.62), bladeW * 0.72, 1.15, 0.16, C.steel, face, a - Math.PI / 2);
    // 叶片主体（长条盒体，绕 z 旋转指向叶片方向）
    const mid = 0.62 + bladeLen * 0.5;
    b.rc(px(mid), py(mid), pz(mid), 0.44 + L * 0.04, bladeLen, 0.12, C.white, face, a - Math.PI / 2);
    // 叶尖（略细、略灰）
    const tip = 0.62 + bladeLen - 0.35;
    b.rc(px(tip), py(tip), pz(tip), 0.26 + L * 0.03, 0.75, 0.1, C.wall2, face, a - Math.PI / 2);
  }
  // ---- 箱式变压器（塔基旁，带散热片与警示牌）----
  const bx = 2.6 + L * 0.1, bz = 2.4;
  b.box(bx, 0.15, bz, 1.5, 0.22, 1.3, C.concreteD);
  b.box(bx, 0.37, bz, 1.25, 1.05, 1.05, C.wall2);
  b.box(bx, 1.42, bz, 1.33, 0.1, 1.13, C.dark);
  for (const sx of [-0.68, 0.68]) for (let k = 0; k < 4; k++) b.box(bx + sx, 0.56 + k * 0.2, bz, 0.06, 0.11, 0.85, C.steel);
  b.box(bx, 0.9, bz - 0.56, 0.52, 0.36, 0.04, C.yellow);      // 警示牌
  b.box(bx + 0.78, 0.15, bz - 0.2, 0.12, 0.5, 0.12, C.dark);  // 接地极
  // ---- 检修便道 + 围栏（护栏围住塔基与箱变）----
  fenceRect(b, -bi - 0.5, -bi - 0.5, bi + 0.5, bi + 0.5, 0.85, C.steel, 1.3, 3);
  // 2 级起：塔底值班室 + 储能柜；3 级：再加一根小型测风杆（都是单台风机的附属，不增加风机数量）
  if (lv >= 2) {
    b.box(-3.6, 0.15, 2.6, 2.4, 1.7, 2.0, C.wall);
    b.box(-3.6, 1.85, 2.6, 2.52, 0.16, 2.12, C.roofD);
    b.box(-3.6, 0.95, 1.58, 1.1, 0.7, 0.06, C.glass);
    b.box(-3.6, 1.0, 3.62, 1.1, 0.7, 0.06, C.glass);
    container(b, 3.8, -2.8, 1, 0.15, 0);
  }
  if (lv >= 3) {
    container(b, 3.8, -2.8, 2, 1.55, 0);
    container(b, 5.0, -1.6, 0, 0.15, 0);
    b.box(-3.6, 0.15, -3.2, 1.9, 1.2, 1.4, C.wall2);
    b.box(-3.6, 1.35, -3.2, 1.98, 0.1, 1.48, C.dark);
    // 测风杆（小型，非风机）
    b.cyl(-5.0, 0.15, 2.2, 0.07, 4.6, C.steel, 6);
    b.box(-5.0, 4.55, 2.2, 0.9, 0.07, 0.07, C.steel);
  }
  // 绿化：四周点缀
  for (let k = 0; k < 3; k++) tree(b, -6.4 + k * 0.01, -5.8 + k * 1.8, 0.62, k % 2, 0.12);
  for (let k = 0; k < 2; k++) tree(b, 6.2 - k * 0.3, -6.2 + k * 1.6, 0.62, 1, 0.12);
}

/** 水厂（2 格）：沉淀池 ×2 + 过滤池 + 泵房 + 水塔 + 管线 */
function mWater(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 1.2, S * 1.7, 0.05, 1.4, C.asphalt);
  // 圆形沉淀池（带刮泥桥 + 中心筒 + 栏杆）
  const tanks = [[-3.4, -3.2, 2.5], [2.2, -3.4, 2.3]];
  if (lv >= 2) tanks.push([-5.2, 2.6, 2.0]);
  if (lv >= 3) tanks.push([5.6, 1.4, 2.0]);
  for (const [tx, tz, r] of tanks) {
    b.cyl(tx, 0.16, tz, r + 0.2, 0.95, C.concrete);
    b.cyl(tx, 0.35, tz, r - 0.08, 0.8, C.water);
    b.cyl(tx, 0.9, tz, r + 0.22, 0.12, C.wall2);
    b.cyl(tx, 0.9, tz, r * 0.24, 0.9, C.concrete);   // 中心导流筒
    b.cyl(tx, 1.8, tz, r * 0.28, 0.1, C.steel);
    b.box(tx, 2.05, tz, r * 2 + 0.3, 0.1, 0.24, C.steel); // 刮泥桥
    b.box(tx - r, 1.8, tz, 0.14, 0.5, 0.5, C.dark);
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      b.box(tx + Math.cos(a) * (r + 0.1), 1.0, tz + Math.sin(a) * (r + 0.1), 0.08, 0.42, 0.08, C.steel);
    }
  }
  // 过滤池（方形多格池）
  const fx = 2.6, fz = 2.6, fw = 4.8 + L * 1.2, fd = 3.0;
  b.box(fx, 0.16, fz, fw, 1.05, fd, C.concrete);
  const bays = 3;
  for (let k = 0; k < bays; k++) {
    const bx = fx - fw / 2 + (k + 0.5) * (fw / bays);
    b.box(bx, 1.05, fz, fw / bays - 0.34, 0.3, fd - 0.5, C.water);
    b.box(bx, 1.1, fz, fw / bays - 0.12, 0.12, 0.16, C.wall2);
  }
  // 泵房 + 加药间
  const px = -5.6, pz = 3.6;
  b.box(px, 0.16, pz, 4.2, 3.2 + L * 0.7, 3.6, C.wall);
  b.box(px, 0.16 + 3.2 + L * 0.7, pz, 4.5, 0.24, 3.9, C.roofD);
  for (let k = 0; k < 2 + L; k++) {
    const y = 0.8 + k * 1.15;
    if (y + 0.6 > 3.2 + L * 0.7) break;
    b.box(px, y, pz - 1.83, 3.4, 0.62, 0.1, C.glass);
    b.box(px + 2.13, y, pz, 0.1, 0.62, 2.8, C.glass);
  }
  b.box(px, 0.16, pz - 1.86, 1.2, 1.6, 0.06, C.dark);
  b.box(px + 1.6, 3.4 + L * 0.7, pz, 1.1, 0.8, 1.0, C.metal);
  // 水塔（厂区小塔）
  const wx = 5.6, wz = 5.2 + (lv >= 2 ? 0 : 0);
  b.cyl(wx, 0.16, wz, 0.9, 3.4, C.wall2);
  b.cyl(wx, 3.56, wz, 1.2, 1.3, C.blue || C.wall);
  b.cone(wx, 4.86, wz, 1.24, 0.7, C.roofD);
  if (lv >= 3) b.cyl(wx + 0.1, 5.56, wz, 0.1, 0.9, C.steel, 6);
  // 管线（横竖圆管）
  for (let k = 0; k < 3 + L; k++) {
    const pz2 = -0.4 + k * 0.42;
    b.rc(0.2, 0.5 + k * 0.1, pz2, 5.6, 0.26, 0.26, C.pipe, 0, 0, 0);
    b.cyl(-2.4, 0.16, pz2, 0.18, 0.6, C.pipe, 8);
  }
  b.rc(2.6, 1.5, 0.4, 0.32, 0.32, 4.2, C.pipe, 0, 0, 0);
  // 绿化 + 路灯
  for (let k = 0; k < 3; k++) tree(b, -6.6 + k * 0.01, -6.2 + k * 2.0, 0.8, k % 2, 0.16);
  lampPost(b, -6.4, 5.6, 3.0, 0.16);
  lampPost(b, 6.4, -0.4, 3.0, 0.16);
  b.box(0, 0.14, 6.6, S * 1.7, 0.06, 0.3, C.yellow);
}

/** 水塔（1 格）：支腿 + 环梁 + 水箱 + 倒锥底 + 爬梯 + 进出水管 */
function mWatertower(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.9, 0.14, S * 1.9, C.wall3);
  const legH = 5.2 + L * 1.1;
  const tankR = 1.5 + L * 0.2;
  // 支腿（4 根斜撑 + 环梁）
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    b.rbox(sx * 1.15, 0.14, sz * 1.15, 0.22, legH, 0.22, C.steel, 0, 0, -sx * 0.07);
  }
  for (const yy of [0.28, 0.55]) {
    const w = 1.15 * (1 - yy * 0.14) * 2;
    b.box(0, legH * yy + 0.2, 1.15 * (1 - yy * 0.14), w, 0.16, 0.16, C.steel);
    b.box(0, legH * yy + 0.2, -1.15 * (1 - yy * 0.14), w, 0.16, 0.16, C.steel);
    b.box(1.15 * (1 - yy * 0.14), legH * yy + 0.2, 0, 0.16, 0.16, w, C.steel);
    b.box(-1.15 * (1 - yy * 0.14), legH * yy + 0.2, 0, 0.16, 0.16, w, C.steel);
  }
  // 水箱（圆柱 + 倒锥底 + 锥顶 + 顶帽）
  const ty = 0.14 + legH;
  b.frustum(0, 0.14 + legH - 0.9, 0, tankR * 0.62, 0.9, C.steel);
  b.cyl(0, ty, 0, tankR, 2.5 + L * 0.3, C.wall2);
  for (let k = 0; k < 3; k++) b.cyl(0, ty + 0.4 + k * 0.75, 0, tankR + 0.04, 0.16, C.steel);
  b.cone(0, ty + 2.5 + L * 0.3, 0, tankR * 1.06, 0.9, C.roofD);
  b.cyl(0, ty + 3.4 + L * 0.3, 0, 0.28, 0.3, C.steel, 8);
  // 爬梯
  b.box(tankR + 0.08, 0.14, 0, 0.1, legH + 1.6, 0.42, C.dark);
  for (let k = 1; k < 9; k++) b.box(tankR + 0.08, 0.14 + k * 0.72, 0, 0.14, 0.06, 0.48, C.steel);
  // 进出水管
  b.cyl(0.75, 0.14, -0.7, 0.2, legH * 0.62, C.pipe, 8);
  b.rc(0.1, 0.55, -0.7, 1.5, 0.26, 0.26, C.pipe, 0, 0, 0);
  // 泵房（2 级起）
  if (lv >= 2) {
    b.box(-2.6, 0.14, 2.4, 2.2, 1.9, 2.0, C.wall);
    b.box(-2.6, 2.04, 2.4, 2.4, 0.18, 2.2, C.roofD);
    b.box(-2.6, 0.8, 1.38, 1.2, 0.7, 0.08, C.glass);
    b.cyl(-1.7, 0.14, 3.9, 0.16, 2.6, C.pipe, 8);
  }
  if (lv >= 3) {
    // 双联副塔 + 加压泵站
    b.cyl(2.4, 0.14, -2.4, 0.9, 3.6, C.wall2);
    b.frustum(2.4, 3.74, -2.4, 0.9, 1.2, C.wall2);
    b.cone(2.4, 4.94, -2.4, 0.96, 0.6, C.roofD);
    b.box(2.2, 0.14, 2.6, 2.6, 2.2, 2.2, C.wall);
    b.box(2.2, 2.34, 2.6, 2.8, 0.2, 2.4, C.roofD);
    b.box(2.2, 1.0, 1.48, 1.6, 0.8, 0.08, C.glass);
  }
  // 绿地 + 围栏
  for (const [tx, tz] of [[-2.8, -2.6], [3.0, 1.0], [-1.2, 3.0]]) tree(b, tx, tz, 0.72, 0, 0.14);
}

/** 垃圾处理厂（2 格）：厂房 + 卸料大厅 + 烟囱 + 分拣线 + 堆场 + 地磅 */
function mTrash(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 0.6, S * 1.72, 0.05, 1.6, C.asphalt);
  // 主厂房（处理车间）
  const mx = -2.4, mz = 2.6, mw = 8.6 + L * 1.4, md = 5.4, mh = 4.2 + L * 0.7;
  b.box(mx, 0.18, mz, mw, mh, md, C.wall);
  b.box(mx, 0.18 + mh, mz, mw + 0.3, 0.26, md + 0.3, C.roofD);
  b.gable(mx, 0.18 + mh + 0.26, mz, mw * 0.98, 1.2, md * 0.96, C.roof);
  for (let k = 0; k < 2 + L; k++) {
    const y = 1.1 + k * 1.25;
    if (y + 0.62 > mh) break;
    b.box(mx, y, mz - md / 2 - 0.03, mw * 0.86, 0.58, 0.1, C.glass);
    b.box(mx + mw / 2 + 0.03, y, mz, 0.1, 0.58, md * 0.8, C.glass);
  }
  // 卸料大厅（卷帘门 + 雨棚 + 坡道）
  const dx = mx + mw / 2 + 0.02, dz = mz + 1.4;
  b.box(dx - 0.1, 0.18, dz, 0.2, 2.6, 2.6, C.box[0]);
  for (let k = 0; k < 4; k++) b.box(dx + 0.02, 0.5 + k * 0.55, dz, 0.1, 0.12, 2.5, C.dark);
  b.box(dx + 0.5, 2.9, dz, 1.2, 0.16, 3.2, C.roofD);
  // 烟囱
  const sx = -7.2, sz = 5.4, sH = 8.2 + L * 1.4;
  b.box(sx, 0.18, sz, 1.3, 0.6, 1.3, C.concrete);
  b.frustum(sx, 0.78, sz, 0.62, sH, C.wall2);
  b.cyl(sx, 0.78 + sH, sz, 0.24, 0.24, C.dark);
  b.cyl(sx, 0.78 + sH * 0.8, sz, 0.42, 0.28, C.green || C.tree);
  if (lv >= 3) { // 第二烟囱
    b.box(sx + 1.8, 0.18, sz, 1.1, 0.5, 1.1, C.concrete);
    b.frustum(sx + 1.8, 0.68, sz, 0.5, sH * 0.84, C.wall2);
    b.cyl(sx + 1.8, 0.68 + sH * 0.84, sz, 0.2, 0.22, C.dark);
  }
  // 分拣传送带（斜廊 + 支架）
  b.rbox(2.6, 3.0, 2.2, 0.9, 0.4, 4.6, C.steel, 0, 0, 0.42);
  for (const zz of [0.6, 3.6]) b.box(2.2, 0.18, zz, 0.18, 2.4, 0.18, C.steel);
  // 垃圾堆场（半封闭料仓 + 垃圾堆 + 挡墙）
  b.box(2.8, 0.18, -3.4, 5.6, 0.3, 4.6, C.concreteD);
  for (const sx2 of [-2.75, 2.75]) b.box(2.8 + sx2, 0.18, -3.4, 0.32, 2.4, 4.6, C.concrete);
  b.box(2.8, 0.18, -5.7, 5.8, 2.4, 0.32, C.concrete);
  b.cone(1.6, 0.48, -3.6, 1.5, 1.2, C.coal, 12);
  b.cone(3.6, 0.48, -3.2, 1.3, 1.0, C.coal, 12);
  if (lv >= 2) b.cone(4.8, 0.48, -4.2, 1.1, 1.4, C.box[2], 12);
  // 回收箱 + 地磅 + 办公楼
  for (let k = 0; k < 3; k++) {
    b.box(-7.2 + k * 1.2, 0.14, -4.4, 1.0, 1.1, 1.4, C.box[k + 2]);
    b.box(-7.2 + k * 1.2, 1.24, -4.4, 1.06, 0.1, 1.46, C.dark);
  }
  b.box(-1.4, 0.14, -6.6, 4.0, 0.16, 1.5, C.steel);
  b.box(-1.4, 0.3, -6.6, 3.4, 0.1, 0.9, C.dark);
  const ox = -7.0, oz = 0.6;
  b.box(ox, 0.18, oz, 2.4, 2.8 + L * 0.6, 2.8, C.wall2);
  b.box(ox, 0.18 + 2.8 + L * 0.6, oz, 2.6, 0.2, 3.0, C.roofD);
  b.box(ox, 0.9, oz - 1.43, 1.7, 0.8, 0.08, C.glass);
  b.box(ox + 1.23, 0.9, oz, 0.08, 0.8, 2.0, C.glass);
  // 绿化隔离带
  for (let k = 0; k < 4; k++) tree(b, -6.6 + k * 1.9, -7.4, 0.78, k % 2, 0.16);
  for (let k = 0; k < 2; k++) tree(b, 6.8, 5.6 - k * 1.8, 0.78, 1, 0.16);
}


/** 垃圾焚烧厂（3 格）：焚烧主厂房 + 高烟囱 + 烟气净化塔 + 卸料大厅 + 垃圾储坑 + 余热锅炉 */
function mIncinerator(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 2.2, S * 1.7, 0.05, 3.6, C.asphalt);
  // 焚烧主厂房（高跨 + 锯齿屋顶）
  const mx = -1.8, mz = -1.0, mw = 13.4, md = 8.4, mh = 6.4 + L * 0.8;
  b.box(mx, 0.18, mz, mw, mh, md, C.wall);
  b.box(mx, 0.18 + mh, mz, mw + 0.3, 0.26, md + 0.3, C.roofD);
  for (let k = 0; k < 4; k++) {
    const sx = mx - mw / 2 + (k + 0.5) * (mw / 4);
    b.rc(sx, 0.18 + mh + 1.0, mz, mw / 4 * 1.02, 0.14, md * 0.94, C.roof, 0, 0.42);
    b.box(sx, 0.18 + mh + 0.35, mz, mw / 4 * 0.86, 0.7, 0.1, C.glassD);
  }
  // 立面窗带 + 设备平台
  for (let k = 0; k < 2 + L; k++) {
    const y = 1.2 + k * 1.7;
    if (y + 0.7 > mh) break;
    b.box(mx, y, mz - md / 2 - 0.03, mw * 0.86, 0.64, 0.1, C.glass);
    b.box(mx + mw / 2 + 0.03, y, mz, 0.1, 0.64, md * 0.78, C.glass);
  }
  // 卸料大厅（坡道 + 卷帘门 + 雨棚）
  const dx = 2.0, dz = 3.4;
  b.box(dx, 0.18, dz, 5.4, 4.2, 3.6, C.wall2);
  b.box(dx, 4.38, dz, 5.7, 0.22, 3.9, C.roofD);
  for (let k = 0; k < 3; k++) {
    b.box(dx - 1.6 + k * 1.6, 0.18, dz + 1.83, 1.3, 2.8, 0.1, C.dark);
    b.box(dx - 1.6 + k * 1.6, 1.5, dz + 1.85, 1.15, 0.8, 0.06, C.glassD);
  }
  b.box(dx, 3.6, dz + 2.2, 5.2, 0.16, 1.0, C.roofD);
  // 垃圾储坑（半封闭，带抓斗门架）
  b.box(-6.6, 0.18, 4.4, 4.6, 0.3, 4.2, C.concreteD);
  for (const sx of [-4.3, 4.3]) b.box(-6.6 + sx, 0.18, 4.4, 0.3, 2.8, 4.2, C.concrete);
  b.box(-6.6, 0.18, 6.4, 4.8, 2.8, 0.3, C.concrete);
  b.cone(-7.6, 0.48, 4.6, 1.6, 1.5, C.coal, 12);
  b.cone(-5.4, 0.48, 4.2, 1.4, 1.2, C.coal, 12);
  // 抓斗门架（跨储坑）
  for (const sx of [-2.4, 2.4]) b.box(-6.6 + sx, 0.18, 2.6, 0.28, 5.6, 0.28, C.steel);
  b.box(-6.6, 5.78, 2.6, 5.4, 0.3, 0.34, C.steel);
  b.box(-6.6, 4.6, 4.4, 0.16, 2.2, 0.16, C.dark);
  b.box(-6.6, 4.2, 4.4, 0.9, 0.5, 0.9, C.dark);
  // 高烟囱（主烟囱 + 烟气净化塔）
  const sx2 = 5.4, sz2 = -5.6, sH = 14.0 + L * 1.6;
  b.box(sx2, 0.18, sz2, 2.0, 0.8, 2.0, C.concrete);
  b.frustum(sx2, 0.98, sz2, 0.92, sH, C.wall2);
  b.cyl(sx2, 0.98 + sH, sz2, 0.38, 0.34, C.dark);
  b.cyl(sx2, 0.98 + sH * 0.8, sz2, 0.58, 0.4, C.red);
  b.cyl(sx2, 0.98 + sH * 0.55, sz2, 0.66, 0.3, C.wall);
  // 烟气净化塔（石灰浆/活性炭喷淋吸收塔）
  for (const [tx, tz] of [[-8.4, -5.2], [-10.6, -3.2]]) {
    b.cyl(tx, 0.18, tz, 1.0, 7.2 + L * 0.6, C.wall2);
    b.frustum(tx, 7.38 + L * 0.6, tz, 1.0, 1.4, C.wall);
    b.cyl(tx, 8.78 + L * 0.6, tz, 0.35, 0.3, C.dark);
    b.cyl(tx, 3.0, tz, 1.06, 0.26, C.steel);
  }
  // 余热锅炉房 + 汽轮发电机房（3 级起）
  if (lv >= 2) {
    b.box(1.2, 0.18, -6.4, 4.4, 5.2, 3.4, C.wall2);
    b.box(1.2, 5.38, -6.4, 4.7, 0.22, 3.7, C.roofD);
    b.box(1.2, 1.4, -8.13, 3.6, 0.7, 0.1, C.glass);
  }
  if (lv >= 3) {
    b.cyl(-2.4, 0.18, -6.2, 1.2, 5.6, C.wall2);
    b.frustum(-2.4, 5.78, -6.2, 1.2, 1.5, C.wall);
    b.cyl(-2.4, 7.28, -6.2, 0.4, 0.3, C.dark);
  }
  // 绿化隔离带
  for (let k = 0; k < 5; k++) tree(b, -8.0 + k * 2.2, 8.0, 0.82, k % 2, 0.16);
  for (let k = 0; k < 3; k++) tree(b, 8.6, -1.0 + k * 2.0, 0.8, 1, 0.16);
}

/** 回收中心（1 格）：开放棚库 + 四色分类箱 + 传送带 + 压实机 + 堆架 */
function mRecycle(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.9, 0.14, S * 1.9, C.wall3);
  // 棚库：柱 + 轻钢屋顶（单坡）
  const px = -0.8, pz = -1.4, pw = 5.2 + L * 0.8, pd = 3.4;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(px + sx * (pw / 2 - 0.2), 0.14, pz + sz * (pd / 2 - 0.2), 0.18, 2.3 + L * 0.3, 0.18, C.steel);
  b.rc(px, 2.5 + L * 0.3, pz, pw, 0.16, pd, C.roof, 0, 0.1);
  // 四色分类箱（沿棚）
  for (let k = 0; k < 4; k++) {
    const bx = px - pw / 2 + 0.7 + k * ((pw - 1.2) / 3);
    b.box(bx, 0.14, pz + 0.4, 0.98, 1.15, 1.5, C.box[k]);
    b.box(bx, 1.29, pz + 0.4, 1.04, 0.1, 1.56, C.dark);
    b.box(bx, 0.5, pz + 0.4 - 0.78, 0.5, 0.5, 0.06, C.white);
  }
  // 传送带 + 压实机（棚右侧）
  b.rbox(2.4, 1.6, -1.2, 0.7, 0.28, 3.0, C.steel, 0, 0, 0.36);
  b.box(2.0, 0.14, -2.4, 0.7, 0.9, 0.7, C.box[1]);
  b.box(2.0, 1.04, -2.4, 0.78, 0.1, 0.78, C.dark);
  b.box(2.0, 0.5, -2.75, 0.4, 0.36, 0.06, C.white);
  // 压实块堆（叠块）
  for (let k = 0; k < 3 + L; k++) {
    const cx = -2.0 + (k % 3) * 1.0, cy = 0.14 + Math.floor(k / 3) * 0.62, cz = 2.4;
    b.box(cx, cy, cz, 0.86, 0.56, 1.1, C.box[(k + 3) % C.box.length]);
    b.box(cx, cy + 0.56, cz, 0.92, 0.06, 1.16, C.dark);
  }
  // 办公楼（2 级起） / 货架（3 级）
  if (lv >= 2) {
    b.box(2.0, 0.14, 2.6, 2.2, 2.4, 2.0, C.wall);
    b.box(2.0, 2.54, 2.6, 2.4, 0.2, 2.2, C.roofD);
    b.box(2.0, 1.0, 1.58, 1.5, 0.7, 0.08, C.glass);
  }
  if (lv >= 3) {
    // 双层货架
    for (let k = 0; k < 2; k++) {
      b.box(-2.2, 0.14 + k * 0.9, 2.6, 1.8, 0.14, 1.8, C.steel);
      b.box(-2.2, 0.14 + k * 0.9 + 0.14, 2.6, 1.2, 0.5, 1.2, C.box[k + 1]);
    }
    b.box(-2.2, 0.14, 3.4, 1.8, 2.0, 0.12, C.steel);
    b.box(-2.2, 0.14, 1.8, 1.8, 2.0, 0.12, C.steel);
    b.cyl(-2.6, 0.14, -2.8, 0.5, 1.6, C.box[2]);
    b.cyl(-1.4, 0.14, -2.9, 0.42, 1.3, C.box[0]);
  }
  for (const [tx, tz] of [[2.6, -2.9], [2.9, -2.2]]) {
    if (lv < 2) continue;
    tree(b, tx, tz, 0.0, 0, 0.16);
  }
  tree(b, 2.8, -2.8, 0.62, 1, 0.14);
}

// =====================================================================
// 医疗 / 治安 / 消防
// =====================================================================
/** 社区诊所（2 格）：L 形主楼 + 入口雨棚 + 红十字标 + 救护车 + 绿化 */
function mHealth(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 1.6, S * 1.7, 0.05, 1.2, C.asphalt);
  const h = 4.6 + L * 1.3;
  // 主楼（沿 x 长条）
  b.box(-1.2, 0.18, -0.6, 8.4, h, 5.6, C.wall);
  b.box(-1.2, 0.18 + h, -0.6, 8.7, 0.26, 5.9, C.roofD);
  // 侧翼（2 级起）
  if (lv >= 2) {
    b.box(4.0, 0.18, 0.4, 3.4, h * 0.82, 4.4, C.wall2);
    b.box(4.0, 0.18 + h * 0.82, 0.4, 3.6, 0.22, 4.6, C.roofD);
  }
  // 窗带
  const floors = 2 + L;
  for (let k = 0; k < floors; k++) {
    const y = 1.0 + k * 1.5;
    if (y + 0.7 > h) break;
    b.box(-1.2, y, -3.43, 7.4, 0.68, 0.1, C.glass);
    b.box(-1.2, y, 2.23, 7.4, 0.68, 0.1, C.glass);
    b.box(-5.43, y, -0.6, 0.1, 0.68, 4.6, C.glass);
    b.box(3.03, y, -0.6, 0.1, 0.68, 4.6, C.glass);
  }
  // 入口雨棚 + 台阶 + 玻璃门
  b.box(-1.2, 2.7, 2.6, 3.2, 0.18, 1.5, C.roofD);
  b.box(-1.2, 0.18, 3.0, 3.4, 0.1, 1.2, C.concrete);
  b.box(-2.0, 0.3, 2.26, 0.9, 2.0, 0.08, C.glass);
  b.box(-0.4, 0.3, 2.26, 0.9, 2.0, 0.08, C.glass);
  b.box(-1.2, 2.5, 2.3, 3.0, 0.12, 0.12, C.steel);
  // 屋顶红十字标（朝上）+ 设备
  b.box(-1.2, 0.18 + h + 0.26, -0.6, 2.4, 0.34, 2.4, C.white);
  b.box(-1.2, 0.18 + h + 0.6, -0.6, 1.5, 0.2, 0.5, C.red);
  b.box(-1.2, 0.18 + h + 0.6, -0.6, 0.5, 0.2, 1.5, C.red);
  b.box(1.0, 0.18 + h + 0.26, -2.0, 1.4, 0.8, 1.2, C.metal);
  // 救护车 + 车位标线
  b.box(-4.4, 0.14, 2.8, 2.4, 0.04, 3.6, C.dark);
  // 救护车（白车 + 红条 + 蓝灯）
  const ax = -4.4, az = 2.8;
  b.box(ax, 0.2, az, 1.5, 1.25, 3.0, C.white);
  b.box(ax, 1.0, az + 0.3, 1.54, 0.3, 1.6, C.red);
  b.box(ax, 1.2, az - 0.85, 1.3, 0.3, 0.9, C.glass);
  b.box(ax, 1.45, az + 0.3, 0.6, 0.16, 0.3, C.blue);
  for (const lz of [-0.95, 0.95]) for (const lx of [-0.78, 0.78]) b.box(ax + lx, 0.14, az + lz, 0.2, 0.5, 0.6, C.black);
  // 绿化 + 路灯
  for (let k = 0; k < 3; k++) tree(b, 3.2 + k * 1.5, -5.6, 0.8, k % 2, 0.16);
  tree(b, -5.8, -4.8, 0.85, 0, 0.16);
  lampPost(b, 2.6, 2.8, 3.2, 0.16);
}

/** 综合医院（3 格）：高层病房主楼 + 裙房 + 门诊楼 + 急诊入口 + 停机坪 */
function mHospital(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 4.2, S * 1.8, 0.05, 1.6, C.asphalt);
  // 裙房（门诊医技）
  b.box(-1.6, 0.18, 0.4, 14.6, 4.2 + L * 0.5, 8.4, C.wall2);
  b.box(-1.6, 0.18 + 4.2 + L * 0.5, 0.4, 14.9, 0.26, 8.7, C.roofD);
  // 病房主楼（高层塔楼）
  const th = 11.0 + L * 2.6;
  b.box(3.4, 0.18, 0.4, 5.8, th, 6.4, C.wall);
  b.box(3.4, 0.18 + th, 0.4, 6.1, 0.3, 6.7, C.roofD);
  b.box(3.4, 0.18 + th + 0.3, 0.4, 3.6, 0.9, 3.4, C.metal);
  // 主楼窗带（错位）
  for (let k = 0; k < Math.floor((th - 1) / 1.5); k++) {
    const y = 1.1 + k * 1.5;
    b.box(3.4, y, -2.83, 5.0, 0.7, 0.1, C.glass);
    b.box(3.4, y, 3.63, 5.0, 0.7, 0.1, C.glass);
    b.box(0.47, y, 0.4, 0.1, 0.7, 5.4, C.glass);
    b.box(6.33, y, 0.4, 0.1, 0.7, 5.4, C.glass);
  }
  // 裙房窗带
  for (let k = 0; k < 2; k++) {
    const y = 1.2 + k * 1.7;
    if (y + 0.8 > 4.2 + L * 0.5) break;
    b.box(-3.8, y, -3.83, 9.6, 0.78, 0.1, C.glass);
    b.box(-1.6, y, 4.63, 12.8, 0.78, 0.1, C.glass);
  }
  // 主入口（玻璃门厅 + 大雨棚 + 台阶 + 柱）
  b.box(-2.6, 0.18, 4.6, 5.6, 3.6, 1.4, C.glass);
  b.box(-2.6, 3.78, 5.2, 6.6, 0.22, 2.6, C.roofD);
  b.box(-5.4, 0.18, 5.4, 0.3, 3.6, 0.3, C.wall);
  b.box(0.2, 0.18, 5.4, 0.3, 3.6, 0.3, C.wall);
  b.box(-2.6, 0.18, 5.7, 6.0, 0.14, 1.2, C.concrete);
  // 红十字标
  b.box(3.4, 0.18 + th + 1.2, -1.4, 2.2, 0.24, 2.2, C.white);
  b.box(3.4, 0.18 + th + 1.44, -1.4, 1.4, 0.18, 0.46, C.red);
  b.box(3.4, 0.18 + th + 1.44, -1.4, 0.46, 0.18, 1.4, C.red);
  if (lv >= 2) { // 屋顶停机坪
    b.cyl(-5.0, 0.18 + 4.2 + L * 0.5 + 0.26, -1.8, 2.6, 0.16, C.steel);
    b.cyl(-5.0, 0.18 + 4.2 + L * 0.5 + 0.42, -1.8, 2.2, 0.06, C.dark);
    b.box(-5.0, 0.18 + 4.2 + L * 0.5 + 0.5, -1.8, 1.6, 0.06, 0.4, C.yellow);
    b.box(-5.8, 0.18 + 4.2 + L * 0.5 + 0.5, -1.8, 0.4, 0.06, 1.4, C.yellow);
    b.box(-4.2, 0.18 + 4.2 + L * 0.5 + 0.5, -1.8, 0.4, 0.06, 1.4, C.yellow);
  }
  if (lv >= 3) { // 二期住院楼 + 连廊
    b.box(-7.6, 0.18, -5.4, 4.6, 8.2, 4.4, C.wall);
    b.box(-7.6, 8.38, -5.4, 4.9, 0.26, 4.7, C.roofD);
    for (let k = 0; k < 4; k++) b.box(-7.6, 1.2 + k * 1.7, -3.18, 3.8, 0.74, 0.1, C.glass);
    b.box(-7.6, 1.2, -7.63, 3.8, 0.74, 0.1, C.glass);
    b.box(-4.7, 3.4, -3.4, 3.2, 0.22, 1.6, C.glass);
  }
  // 救护车 + 停车位
  for (let k = 0; k < 4; k++) b.box(2.2 + k * 1.6, 0.14, 4.6, 0.08, 0.04, 2.8, C.white);
  const ax = 1.4, az = 4.7;
  b.box(ax, 0.2, az, 1.5, 1.25, 3.0, C.white);
  b.box(ax, 1.0, az + 0.3, 1.54, 0.3, 1.6, C.red);
  b.box(ax, 1.2, az - 0.85, 1.3, 0.3, 0.9, C.glass);
  b.box(ax, 1.45, az + 0.3, 0.6, 0.16, 0.3, C.blue);
  for (const lz of [-0.95, 0.95]) for (const lx of [-0.78, 0.78]) b.box(ax + lx, 0.14, az + lz, 0.2, 0.5, 0.6, C.black);
  carModel(b, 7.4, 4.7, C.white, 0, 0.18);
  // 绿化
  for (let k = 0; k < 4; k++) tree(b, -9.8 + k * 0.01, -8.6 + k * 4.4, 0.88, k % 2, 0.16);
  for (let k = 0; k < 3; k++) tree(b, 9.8, -7.4 + k * 3.4, 0.88, 1, 0.16);
  lampPost(b, 7.0, 2.0, 3.4, 0.16);
  lampPost(b, -8.6, 3.4, 3.4, 0.16);
}


/** 大型医院（4 格）：双病房塔楼 + 门诊裙房 + 急诊入口 + 屋顶停机坪 + 二期楼 + 花园 */
function mBigHospital(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 6.4, S * 1.8, 0.05, 2.4, C.asphalt);
  // 门诊医技裙房（横跨场地）
  b.box(-1.2, 0.18, 0.6, 16.4, 5.0 + L * 0.6, 8.8, C.wall2);
  b.box(-1.2, 0.18 + 5.0 + L * 0.6, 0.6, 16.7, 0.28, 9.1, C.roofD);
  for (let k = 0; k < 3; k++) {
    const y = 1.2 + k * 1.6;
    if (y + 0.74 > 5.0 + L * 0.6) break;
    b.box(-1.2, y, 0.6 - 4.43, 15.2, 0.72, 0.1, C.glass);
    b.box(-1.2, y, 0.6 + 4.43, 15.2, 0.72, 0.1, C.glass);
  }
  // 双病房塔楼（左右各一，高度错落）
  const t1h = 13.0 + L * 2.8, t2h = 10.0 + L * 2.2;
  b.box(-4.6, 0.18, 0.2, 5.6, t1h, 6.2, C.wall);
  b.box(-4.6, 0.18 + t1h, 0.2, 5.9, 0.3, 6.5, C.roofD);
  b.box(-4.6, 0.18 + t1h + 0.3, 0.2, 3.4, 0.8, 3.2, C.metal);
  b.box(3.2, 0.18, 0.2, 5.0, t2h, 5.6, C.wall);
  b.box(3.2, 0.18 + t2h, 0.2, 5.3, 0.28, 5.9, C.roofD);
  b.box(3.2, 0.18 + t2h + 0.28, 0.2, 3.0, 0.7, 2.8, C.metal);
  // 塔楼窗带
  for (let k = 0; k < Math.floor((t1h - 1) / 1.5); k++) {
    const y = 1.1 + k * 1.5;
    b.box(-4.6, y, -2.93, 4.8, 0.7, 0.1, C.glass);
    b.box(-4.6, y, 3.33, 4.8, 0.7, 0.1, C.glass);
    b.box(-7.43, y, 0.2, 0.1, 0.7, 5.4, C.glass);
    b.box(-1.77, y, 0.2, 0.1, 0.7, 5.4, C.glass);
  }
  for (let k = 0; k < Math.floor((t2h - 1) / 1.5); k++) {
    const y = 1.1 + k * 1.5;
    b.box(3.2, y, -2.63, 4.2, 0.66, 0.1, C.glass);
    b.box(3.2, y, 3.03, 4.2, 0.66, 0.1, C.glass);
    b.box(0.67, y, 0.2, 0.1, 0.66, 4.8, C.glass);
    b.box(5.73, y, 0.2, 0.1, 0.66, 4.8, C.glass);
  }
  // 主入口（大雨棚 + 玻璃门厅 + 台阶）
  b.box(-1.2, 0.18, 5.6, 7.2, 4.0, 1.6, C.glass);
  b.box(-1.2, 4.2, 6.4, 8.4, 0.24, 3.0, C.roofD);
  for (const lx of [-5.2, 2.8]) b.box(lx, 0.18, 6.6, 0.34, 4.0, 0.34, C.wall);
  b.box(-1.2, 0.18, 7.0, 7.6, 0.16, 1.2, C.concrete);
  // 屋顶红十字标（主塔顶）
  b.box(-4.6, 0.18 + t1h + 1.1, -1.4, 2.6, 0.26, 2.6, C.white);
  b.box(-4.6, 0.18 + t1h + 1.36, -1.4, 1.6, 0.2, 0.52, C.red);
  b.box(-4.6, 0.18 + t1h + 1.36, -1.4, 0.52, 0.2, 1.6, C.red);
  // 急诊入口（右侧独立门厅）+ 救护车列
  b.box(7.4, 0.18, 5.0, 4.2, 4.2, 4.2, C.wall);
  b.box(7.4, 4.38, 5.0, 4.5, 0.24, 4.5, C.roofD);
  b.box(7.4, 0.18, 7.16, 2.6, 2.8, 0.1, C.glass);
  b.box(7.4, 3.1, 7.5, 4.0, 0.2, 1.2, C.roofD);
  b.box(7.4, 0.18, 7.8, 3.4, 0.14, 1.0, C.concrete);
  // 救护车 + 停车位
  for (let k = 0; k < 4; k++) b.box(0.6 + k * 1.6, 0.14, 6.6, 0.08, 0.04, 2.8, C.white);
  const ax = -0.2, az = 6.7;
  b.veh('ambulance', ax, 0.2, az);
  b.veh('ambulance', ax + 3.2, 0.2, az);
  carModel(b, 4.6, 7.0, C.white, 0, 0.18);
  // 屋顶停机坪（2 级起）
  if (lv >= 2) {
    b.cyl(-4.6, 0.18 + t1h + 0.6, -1.8, 2.6, 0.16, C.steel);
    b.cyl(-4.6, 0.18 + t1h + 0.76, -1.8, 2.2, 0.06, C.dark);
    b.box(-4.6, 0.18 + t1h + 0.84, -1.8, 1.6, 0.06, 0.42, C.yellow);
    b.box(-5.4, 0.18 + t1h + 0.84, -1.8, 0.42, 0.06, 1.4, C.yellow);
    b.box(-3.8, 0.18 + t1h + 0.84, -1.8, 0.42, 0.06, 1.4, C.yellow);
  }
  // 二期住院楼 + 连廊（3 级起）
  if (lv >= 3) {
    b.box(-9.4, 0.18, -6.2, 5.0, 9.0, 5.0, C.wall);
    b.box(-9.4, 9.18, -6.2, 5.3, 0.28, 5.3, C.roofD);
    for (let k = 0; k < 4; k++) b.box(-9.4, 1.2 + k * 1.8, -3.68, 4.2, 0.76, 0.1, C.glass);
    b.box(-6.8, 3.6, -3.8, 3.4, 0.24, 1.8, C.glass);
  }
  // 花园 + 绿化 + 灯柱
  for (let k = 0; k < 5; k++) tree(b, -10.4 + k * 2.4, 8.8, 0.9, k % 2, 0.16);
  for (let k = 0; k < 4; k++) tree(b, 11.0, -2.0 + k * 2.6, 0.88, 1, 0.16);
  for (let k = 0; k < 3; k++) tree(b, -8.0 + k * 0.01, 4.0 - k * 3.2, 0.9, k % 2, 0.16);
  lampPost(b, 6.6, 3.4, 3.6, 0.16);
  lampPost(b, -8.4, 3.8, 3.6, 0.16);
}

/** 警察局（2 格）：主楼 + 车库 + 警车 + 旗杆 + 围墙 */
function mPolice(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 4.4, S * 1.8, 0.05, 2.4, C.asphalt);
  fenceRect(b, -S + 0.6, -S + 0.6, S - 0.6, S - 0.6, 1.0, C.steel, 1.6, 1);
  const h = 4.0 + L * 1.2;
  // 主楼
  b.box(-1.6, 0.18, -1.6, 8.2, h, 5.6, C.wall);
  b.box(-1.6, 0.18 + h, -1.6, 8.5, 0.26, 5.9, C.roofD);
  b.box(-1.6, 0.18 + h + 0.26, -1.6, 2.6, 0.3, 2.6, C.blue);
  b.box(-1.6, 0.18 + h + 0.56, -1.6, 1.2, 0.2, 3.0, C.white);
  for (let k = 0; k < 2 + L; k++) {
    const y = 1.1 + k * 1.4;
    if (y + 0.7 > h) break;
    b.box(-1.6, y, 1.23, 7.2, 0.68, 0.1, C.glass);
    b.box(-1.6, y, -4.43, 7.2, 0.68, 0.1, C.glass);
    b.box(-5.73, y, -1.6, 0.1, 0.68, 4.6, C.glass);
    b.box(2.53, y, -1.6, 0.1, 0.68, 4.6, C.glass);
  }
  // 车库（右侧）
  b.box(4.4, 0.18, 1.6, 4.4, 3.0, 4.8, C.wall2);
  b.box(4.4, 3.18, 1.6, 4.7, 0.22, 5.1, C.roofD);
  for (let k = -1; k <= 1; k++) {
    b.box(4.4 + k * 1.3, 0.18, 4.03, 1.15, 2.2, 0.1, C.dark);
    b.box(4.4 + k * 1.3, 1.2, 4.05, 1.0, 0.7, 0.06, C.glassD);
  }
  // 入口门廊 + 台阶
  b.box(-1.6, 2.5, 1.9, 3.0, 0.18, 1.4, C.roofD);
  b.box(-1.6, 0.18, 2.2, 3.2, 0.12, 1.0, C.concrete);
  b.box(-1.6, 0.3, 1.26, 1.5, 1.9, 0.08, C.glass);
  // 旗杆
  flagPole(b, -5.4, 4.2, 4.8, C.metal, C.blue);
  // 警车
  const px = 2.0, pz = 4.4;
  b.box(px, 0.2, pz, 1.4, 0.84, 2.8, C.white);
  b.box(px, 0.84, pz - 0.1, 1.36, 0.42, 1.4, C.glass);
  b.box(px, 0.98, pz - 0.1, 1.3, 0.1, 1.26, C.white);
  b.box(px, 1.28, pz - 0.1, 0.7, 0.14, 0.24, C.blue);
  b.box(px, 0.42, pz + 0.1, 1.44, 0.34, 1.5, C.blue);
  for (const lz of [-0.9, 0.9]) for (const lx of [-0.72, 0.72]) b.box(px + lx, 0.14, pz + lz, 0.18, 0.4, 0.56, C.black);
  if (lv >= 3) {
    b.box(-6.2, 0.18, 2.4, 2.4, 1.9, 2.4, C.wall2);
    b.box(-6.2, 2.08, 2.4, 2.6, 0.18, 2.6, C.roofD);
  }
  tree(b, 5.8, -5.4, 0.8, 0, 0.16);
  tree(b, 3.2, -5.8, 0.8, 1, 0.16);
  lampPost(b, 6.4, 4.4, 3.2, 0.16);
}

/** 公安分局（3 格）：指挥塔楼 + 裙房 + 车库 + 训练场 + 停机坪 + 旗杆 */
function mPoliceHq(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 7.0, S * 1.8, 0.05, 4.4, C.asphalt);
  fenceRect(b, -S + 0.6, -S + 0.6, S - 0.6, S - 0.6, 1.1, C.steel, 2.0, 1);
  const th = 10.4 + L * 2.2;
  // 指挥塔楼
  b.box(1.4, 0.18, -2.0, 6.4, th, 6.4, C.wall);
  b.box(1.4, 0.18 + th, -2.0, 6.8, 0.3, 6.8, C.roofD);
  b.box(1.4, 0.18 + th + 0.3, -2.0, 4.4, 1.6, 4.4, C.blue);
  b.box(1.4, 0.18 + th + 1.9, -2.0, 2.2, 0.5, 2.2, C.metal);
  b.cyl(1.4, 0.18 + th + 2.4, -2.0, 0.1, 3.0, C.steel, 6);
  for (let k = 0; k < Math.floor((th - 1) / 1.6); k++) {
    const y = 1.2 + k * 1.6;
    b.box(1.4, y, -5.23, 5.4, 0.78, 0.1, C.glass);
    b.box(1.4, y, 1.23, 5.4, 0.78, 0.1, C.glass);
    b.box(-1.83, y, -2.0, 0.1, 0.78, 5.4, C.glass);
    b.box(4.63, y, -2.0, 0.1, 0.78, 5.4, C.glass);
    if (k % 2 === 0) b.box(1.4, y, 1.26, 5.6, 0.22, 0.14, C.blue);
  }
  // 裙房（办事大厅 + 车库）
  b.box(-6.0, 0.18, -1.4, 6.6, 4.4 + L * 0.6, 9.6, C.wall2);
  b.box(-6.0, 0.18 + 4.4 + L * 0.6, -1.4, 6.9, 0.26, 9.9, C.roofD);
  for (let k = 0; k < 2; k++) {
    const y = 1.2 + k * 1.7;
    if (y + 0.8 > 4.4 + L * 0.6) break;
    b.box(-2.68, y, -1.4, 0.1, 0.78, 8.4, C.glass);
    b.box(-6.0, y, 3.43, 5.8, 0.78, 0.1, C.glass);
    b.box(-6.0, y, -6.23, 5.8, 0.78, 0.1, C.glass);
  }
  // 大厅入口
  b.box(-6.0, 0.18, 3.6, 3.4, 3.4, 1.2, C.glass);
  b.box(-6.0, 3.6, 4.1, 4.0, 0.2, 2.0, C.roofD);
  // 车库门（南侧）
  for (let k = 0; k < 3; k++) {
    b.box(-8.0 + k * 2.0, 0.18, 3.43, 1.7, 2.4, 0.1, C.dark);
    b.box(-8.0 + k * 2.0, 1.3, 3.45, 1.5, 0.8, 0.06, C.glassD);
  }
  // 入口广场 + 旗杆 + 警车列
  flagPole(b, 0.4, 4.6, 6.4, C.metal, C.blue);
  for (let k = 0; k < 3; k++) {
    const px = 5.4, pz = 2.4 + k * 2.6;
    b.box(px, 0.2, pz, 1.4, 0.84, 2.8, C.white);
    b.box(px, 0.84, pz - 0.1, 1.36, 0.42, 1.4, C.glass);
    b.box(px, 1.28, pz - 0.1, 0.7, 0.14, 0.26, C.blue);
    b.box(px, 0.42, pz + 0.1, 1.44, 0.34, 1.5, C.blue);
    for (const lz of [-0.9, 0.9]) for (const lx of [-0.72, 0.72]) b.box(px + lx, 0.14, pz + lz, 0.18, 0.4, 0.56, C.black);
  }
  if (lv >= 2) { // 训练场 + 停机坪
    b.box(-2.6, 0.14, 8.4, 8.2, 0.06, 4.2, C.asphalt);
    for (let k = 0; k < 4; k++) b.box(-6.2 + k * 2.2, 0.2, 8.4, 0.12, 0.06, 4.0, C.white);
    b.cyl(8.6, 0.14, -6.4, 3.0, 0.16, C.steel);
    b.cyl(8.6, 0.3, -6.4, 2.6, 0.06, C.dark);
    b.box(8.6, 0.38, -6.4, 0.5, 0.06, 2.0, C.yellow);
    b.box(8.6, 0.38, -6.4, 2.0, 0.06, 0.5, C.yellow);
  }
  if (lv >= 3) {
    b.box(7.4, 0.18, 2.4, 4.2, 4.2, 5.6, C.wall);
    b.box(7.4, 4.38, 2.4, 4.5, 0.24, 5.9, C.roofD);
    for (let k = 0; k < 2; k++) b.box(7.4, 1.2 + k * 1.6, -0.43, 3.4, 0.74, 0.1, C.glass);
  }
  for (let k = 0; k < 4; k++) tree(b, -10.0 + k * 0.01, -9.4 + k * 5.2, 0.9, k % 2, 0.16);
  for (let k = 0; k < 3; k++) tree(b, 10.6, 5.4 + k * 2.2, 0.9, 1, 0.16);
  lampPost(b, 0.0, 7.6, 3.4, 0.16);
  lampPost(b, -4.2, 7.6, 3.4, 0.16);
}


/** 公安局（4 格）：指挥塔楼 + 主楼 + 车库 + 训练场 + 停机坪 + 旗杆 */
function mPoliceBureau(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 9.4, S * 1.8, 0.05, 4.8, C.asphalt);
  fenceRect(b, -S + 0.7, -S + 0.7, S - 0.7, S - 0.7, 1.2, C.steel, 2.2, 1);
  const th = 13.0 + L * 2.6;
  // 指挥塔楼（中心）
  b.box(1.0, 0.18, -2.6, 7.6, th, 7.6, C.wall);
  b.box(1.0, 0.18 + th, -2.6, 8.0, 0.32, 8.0, C.roofD);
  b.box(1.0, 0.18 + th + 0.32, -2.6, 5.2, 1.8, 5.2, C.blue);
  b.box(1.0, 0.18 + th + 2.12, -2.6, 2.6, 0.5, 2.6, C.metal);
  b.cyl(1.0, 0.18 + th + 2.62, -2.6, 0.12, 3.4, C.steel, 6);
  for (let k = 0; k < Math.floor((th - 1) / 1.7); k++) {
    const y = 1.2 + k * 1.7;
    b.box(1.0, y, -6.43, 6.4, 0.8, 0.1, C.glass);
    b.box(1.0, y, 1.23, 6.4, 0.8, 0.1, C.glass);
    b.box(-2.83, y, -2.6, 0.1, 0.8, 6.4, C.glass);
    b.box(4.83, y, -2.6, 0.1, 0.8, 6.4, C.glass);
    if (k % 2 === 0) b.box(1.0, y, 1.26, 6.6, 0.24, 0.14, C.blue);
  }
  // 主楼（左侧办事大厅 + 车库）
  b.box(-8.4, 0.18, -1.0, 7.4, 6.4 + L * 0.8, 11.2, C.wall2);
  b.box(-8.4, 0.18 + 6.4 + L * 0.8, -1.0, 7.7, 0.28, 11.5, C.roofD);
  for (let k = 0; k < 3; k++) {
    const y = 1.2 + k * 1.7;
    if (y + 0.8 > 6.4 + L * 0.8) break;
    b.box(-4.63, y, -1.0, 0.1, 0.8, 9.8, C.glass);
    b.box(-8.4, y, 4.63, 6.4, 0.8, 0.1, C.glass);
    b.box(-8.4, y, -6.63, 6.4, 0.8, 0.1, C.glass);
  }
  // 大厅入口
  b.box(-8.4, 0.18, 5.2, 4.0, 4.0, 1.4, C.glass);
  b.box(-8.4, 4.2, 5.8, 4.8, 0.22, 2.4, C.roofD);
  // 车库门（南侧）
  for (let k = 0; k < 4; k++) {
    b.box(-10.6 + k * 2.0, 0.18, 4.43, 1.7, 2.6, 0.1, C.dark);
    b.box(-10.6 + k * 2.0, 1.4, 4.45, 1.5, 0.8, 0.06, C.glassD);
  }
  // 入口广场 + 旗杆 + 警车列
  flagPole(b, 1.0, 5.8, 7.4, C.metal, C.blue);
  for (let k = 0; k < 4; k++) b.veh('policeCar', 7.0, 0.2, 3.0 + k * 2.8, Math.PI / 2);
  // 训练场 + 停机坪（2 级起）
  if (lv >= 2) {
    b.box(-2.4, 0.14, 9.4, 9.0, 0.06, 4.6, C.asphalt);
    for (let k = 0; k < 4; k++) b.box(-6.4 + k * 2.4, 0.2, 9.4, 0.12, 0.06, 4.2, C.white);
    b.cyl(1.0, 0.14, -8.4, 3.4, 0.16, C.steel);
    b.cyl(1.0, 0.3, -8.4, 2.9, 0.06, C.dark);
    b.box(1.0, 0.38, -8.4, 0.56, 0.06, 2.2, C.yellow);
    b.box(1.0, 0.38, -8.4, 2.2, 0.06, 0.56, C.yellow);
  }
  // 三期配楼（3 级起）
  if (lv >= 3) {
    b.box(10.4, 0.18, 1.6, 4.6, 5.2, 6.4, C.wall);
    b.box(10.4, 5.38, 1.6, 4.9, 0.26, 6.7, C.roofD);
    for (let k = 0; k < 2; k++) b.box(10.4, 1.2 + k * 1.8, -1.63, 3.8, 0.76, 0.1, C.glass);
  }
  for (let k = 0; k < 5; k++) tree(b, -12.8 + k * 0.01, -11.4 + k * 5.2, 0.95, k % 2, 0.16);
  for (let k = 0; k < 4; k++) tree(b, 12.4, 1.0 + k * 2.6, 0.95, 1, 0.16);
  lampPost(b, 0.0, 9.6, 3.6, 0.16);
  lampPost(b, -5.6, 9.6, 3.6, 0.16);
}

/** 消防站（2 格）：车库（3 门）+ 值班楼 + 训练塔 + 消防车 + 旗杆 */
function mFire(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 4.6, S * 1.8, 0.05, 2.6, C.asphalt);
  const h = 4.6 + L * 0.8;
  // 消防车库主楼（红色门楣）
  b.box(-1.8, 0.18, -1.4, 8.8, h, 6.0, C.wall);
  b.box(-1.8, 0.18 + h, -1.4, 9.1, 0.28, 6.3, C.roofD);
  b.box(-1.8, 0.18 + h - 0.9, 1.62, 8.9, 0.5, 0.12, C.red);
  for (let k = 0; k < 3; k++) {
    const gx = -5.0 + k * 2.6;
    b.box(gx, 0.18, 1.62, 2.3, 3.0, 0.12, C.dark);
    for (let j = 0; j < 4; j++) b.box(gx, 0.5 + j * 0.72, 1.66, 2.24, 0.08, 0.08, C.red);
    b.box(gx, 2.6, 1.7, 2.0, 0.42, 0.06, C.glassD);
  }
  // 值班楼（左侧 2 层 + 3 级再加高）
  const sh = 3.2 + L * 1.4;
  b.box(4.4, 0.18, -1.4, 3.6, sh, 5.4, C.wall2);
  b.box(4.4, 0.18 + sh, -1.4, 3.9, 0.24, 5.7, C.roofD);
  for (let k = 0; k < 2 + L; k++) {
    const y = 1.0 + k * 1.35;
    if (y + 0.64 > sh) break;
    b.box(4.4, y, 1.32, 2.8, 0.62, 0.1, C.glass);
    b.box(6.23, y, -1.4, 0.1, 0.62, 4.4, C.glass);
  }
  // 训练塔（右侧）
  const tx = 7.0, tz = -5.2, th = 8.4 + L * 2.2;
  b.box(tx, 0.18, tz, 2.8, th, 2.8, C.concrete);
  b.box(tx, 0.18 + th, tz, 3.1, 0.24, 3.1, C.roofD);
  for (let k = 0; k < Math.floor((th - 0.6) / 1.4); k++) {
    b.box(tx, 0.7 + k * 1.4, tz - 1.43, 1.8, 0.8, 0.08, C.dark);
    b.box(tx + 1.43, 0.7 + k * 1.4, tz, 0.08, 0.8, 1.4, C.dark);
  }
  b.box(tx, 0.18 + th + 0.24, tz, 0.12, 1.6, 0.12, C.steel);
  // 消防车（2 辆）：直接用路网行驶的同一款消防车模型（vehModels.firetruck，0.5 缩放）——
  //   站内停放与出警上路的车比例一致（此前是手搭的大方块车，比路网车大 1.6 倍，比例不对）
  for (let k = 0; k < 2; k++) {
    const fx = -5.2 + k * 3.4, fz = 4.6;
    b.veh('firetruck', fx, 0.2, fz);
  }
  flagPole(b, -5.8, 5.8, 4.4, C.metal, C.red);
  for (let k = 0; k < 3; k++) tree(b, 2.0 + k * 1.9, -5.8, 0.78, k % 2, 0.16);
  lampPost(b, 6.6, 2.6, 3.2, 0.16);
}

/** 特勤消防站（3 格）：大车库 + 训练塔（4 层）+ 油罐 + 消防车列 + 直升机坪（3 级） */
function mFireStation(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 8.2, S * 1.8, 0.05, 3.6, C.asphalt);
  const h = 5.2 + L * 1.0;
  // 主车库
  b.box(-2.4, 0.18, -1.6, 12.6, h, 7.2, C.wall);
  b.box(-2.4, 0.18 + h, -1.6, 13.0, 0.3, 7.6, C.roofD);
  b.box(-2.4, 0.18 + h - 1.0, 2.02, 12.8, 0.56, 0.14, C.red);
  for (let k = 0; k < 4; k++) {
    const gx = -7.4 + k * 3.0;
    b.box(gx, 0.18, 2.02, 2.6, 3.4, 0.12, C.dark);
    for (let j = 0; j < 4; j++) b.box(gx, 0.6 + j * 0.82, 2.06, 2.54, 0.09, 0.08, C.red);
    b.box(gx, 2.9, 2.1, 2.2, 0.46, 0.06, C.glassD);
  }
  // 指挥楼（右侧）
  const sh = 4.2 + L * 1.2;
  b.box(5.6, 0.18, -0.6, 4.2, sh, 6.6, C.wall2);
  b.box(5.6, 0.18 + sh, -0.6, 4.5, 0.24, 6.9, C.roofD);
  for (let k = 0; k < 3; k++) {
    const y = 1.1 + k * 1.4;
    if (y + 0.66 > sh) break;
    b.box(5.6, y, 2.73, 3.2, 0.64, 0.1, C.glass);
    b.box(7.73, y, -0.6, 0.1, 0.64, 5.2, C.glass);
  }
  // 训练塔（4 层，带外挂楼梯 + 塔顶平台）
  const tx = -8.6, tz = -5.4, th = 9.2 + L * 2.4;
  b.box(tx, 0.18, tz, 3.2, th, 3.2, C.concrete);
  b.box(tx, 0.18 + th, tz, 3.5, 0.26, 3.5, C.roofD);
  for (let k = 0; k < Math.floor((th - 0.6) / 1.5); k++) {
    b.box(tx, 0.72 + k * 1.5, tz - 1.63, 2.2, 0.9, 0.08, C.dark);
    b.box(tx + 1.63, 0.72 + k * 1.5, tz, 0.08, 0.9, 1.6, C.dark);
    b.box(tx - 1.63, 0.72 + k * 1.5, tz, 0.08, 0.9, 1.6, C.dark);
  }
  b.box(tx, 0.18 + th + 0.26, tz, 0.12, 2.0, 0.12, C.steel);
  b.box(tx, 0.18 + th + 2.26, tz, 0.9, 0.1, 0.1, C.steel);
  // 泡沫/油罐 + 器材库
  tank(b, 5.2, -6.4, 1.15, 2.6, C.wall2, 0.18, 1);
  tank(b, 7.8, -6.4, 1.15, 2.6, C.wall2, 0.18, 1);
  b.box(2.6, 0.18, -6.4, 2.4, 2.0, 2.6, C.wall2);
  b.box(2.6, 2.18, -6.4, 2.6, 0.18, 2.8, C.roofD);
  b.box(2.6, 0.9, -7.73, 1.6, 0.9, 0.08, C.dark);
  // 消防车 3 辆：与路网同一款消防车模型（0.5 缩放，车顶自带云梯）
  for (let k = 0; k < 3; k++) b.veh('firetruck', -7.4 + k * 3.0, 0.2, 5.2);
  if (lv >= 2) { // 训练场（跑道 + 障碍）
    b.box(0.8, 0.14, 8.2, 6.4, 0.06, 4.6, C.asphalt);
    b.box(0.8, 0.22, 8.2, 5.8, 0.05, 4.0, C.dark);
    for (let k = 0; k < 3; k++) b.box(-1.6 + k * 2.2, 0.24, 8.2, 0.1, 0.06, 4.2, C.white);
    for (const [ox, oz] of [[-7.0, 8.6], [-5.2, 9.6], [-6.2, 6.8]]) b.box(ox, 0.18, oz, 1.6, 0.9, 0.7, C.red);
  }
  if (lv >= 3) { // 直升机坪
    b.cyl(8.8, 0.14, 5.4, 3.2, 0.16, C.steel);
    b.cyl(8.8, 0.3, 5.4, 2.8, 0.06, C.dark);
    b.box(8.8, 0.38, 5.4, 0.6, 0.06, 2.2, C.yellow);
    b.box(8.8, 0.38, 5.4, 2.2, 0.06, 0.6, C.yellow);
    b.box(0.0, 0.18, -6.4, 3.0, 2.2, 2.4, C.wall2);
    b.box(0.0, 2.38, -6.4, 3.2, 0.2, 2.6, C.roofD);
  }
  flagPole(b, -9.4, 6.4, 5.2, C.metal, C.red);
  for (let k = 0; k < 4; k++) tree(b, -10.4 + k * 0.01, -8.8 + k * 4.6, 0.9, k % 2, 0.16);
  lampPost(b, 1.4, 3.0, 3.4, 0.16);
}


/** 消防总队（4 格）：大车库（6 门）+ 指挥楼 + 高层训练塔 + 直升机坪 + 消防车列 + 储罐 */
function mFireBrigade(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 10.4, S * 1.8, 0.05, 4.6, C.asphalt);
  const h = 6.0 + L * 1.0;
  // 主车库（大跨 6 门）
  b.box(-1.8, 0.18, -2.2, 16.6, h, 8.4, C.wall);
  b.box(-1.8, 0.18 + h, -2.2, 17.0, 0.32, 8.8, C.roofD);
  b.box(-1.8, 0.18 + h - 1.1, 1.92, 16.8, 0.6, 0.14, C.red);
  for (let k = 0; k < 6; k++) {
    const gx = -8.2 + k * 2.56;
    b.box(gx, 0.18, 1.92, 2.2, 3.6, 0.12, C.dark);
    for (let j = 0; j < 4; j++) b.box(gx, 0.62 + j * 0.86, 1.96, 2.14, 0.09, 0.08, C.red);
    b.box(gx, 3.2, 2.0, 1.9, 0.48, 0.06, C.glassD);
  }
  // 指挥楼（右侧）
  const sh = 6.8 + L * 1.4;
  b.box(8.4, 0.18, -1.4, 5.4, sh, 8.6, C.wall2);
  b.box(8.4, 0.18 + sh, -1.4, 5.7, 0.28, 8.9, C.roofD);
  b.box(8.4, 0.18 + sh + 0.28, -1.4, 3.2, 1.2, 3.2, C.red);
  for (let k = 0; k < 4; k++) {
    const y = 1.2 + k * 1.6;
    if (y + 0.74 > sh) break;
    b.box(8.4, y, 2.93, 4.2, 0.72, 0.1, C.glass);
    b.box(11.13, y, -1.4, 0.1, 0.72, 7.2, C.glass);
  }
  // 训练塔（4 层 + 外挂楼梯 + 塔顶平台）
  const tx = -10.6, tz = -6.8, th = 12.0 + L * 2.2;
  b.box(tx, 0.18, tz, 3.8, th, 3.8, C.concrete);
  b.box(tx, 0.18 + th, tz, 4.2, 0.3, 4.2, C.roofD);
  for (let k = 0; k < Math.floor((th - 0.6) / 1.6); k++) {
    b.box(tx, 0.74 + k * 1.6, tz - 1.93, 2.6, 0.94, 0.08, C.dark);
    b.box(tx + 1.93, 0.74 + k * 1.6, tz, 0.08, 0.94, 1.8, C.dark);
    b.box(tx - 1.93, 0.74 + k * 1.6, tz, 0.08, 0.94, 1.8, C.dark);
  }
  b.box(tx, 0.18 + th + 0.3, tz, 0.14, 2.2, 0.14, C.steel);
  // 泡沫/油罐 + 器材库
  tank(b, 8.6, -8.2, 1.2, 3.2, C.wall2, 0.18, 1);
  tank(b, 11.2, -8.2, 1.2, 3.2, C.wall2, 0.18, 1);
  b.box(4.6, 0.18, -8.6, 2.6, 2.2, 2.6, C.wall2);
  b.box(4.6, 2.38, -8.6, 2.8, 0.2, 2.8, C.roofD);
  b.box(4.6, 1.0, -9.93, 1.8, 0.94, 0.08, C.dark);
  // 消防车列（车头朝南，车库门方向）
  for (let k = 0; k < 6; k++) {
    b.veh('firetruck', -8.2 + k * 2.56, 0.2, 4.2);
  }
  // 直升机坪（2 级起）
  if (lv >= 2) {
    b.cyl(8.8, 0.14, 7.0, 3.8, 0.16, C.steel);
    b.cyl(8.8, 0.3, 7.0, 3.3, 0.06, C.dark);
    b.box(8.8, 0.38, 7.0, 0.7, 0.06, 2.6, C.yellow);
    b.box(8.8, 0.38, 7.0, 2.6, 0.06, 0.7, C.yellow);
    b.box(2.2, 0.18, -8.4, 3.4, 2.6, 2.8, C.wall);
    b.box(2.2, 2.78, -8.4, 3.6, 0.22, 3.0, C.roofD);
  }
  // 训练场地/跑道（3 级起）
  if (lv >= 3) {
    b.box(0.6, 0.14, 8.2, 6.6, 0.06, 3.6, C.asphalt);
    for (let k = 0; k < 4; k++) b.box(-2.2 + k * 1.8, 0.2, 8.2, 0.1, 0.06, 3.2, C.white);
    b.box(-3.4, 0.18, 8.2, 1.8, 1.1, 0.8, C.red);
    b.box(-1.0, 0.18, 9.4, 1.6, 0.9, 0.7, C.yellow);
  }
  flagPole(b, -13.2, 8.0, 5.6, C.metal, C.red);
  for (let k = 0; k < 5; k++) tree(b, -13.4 + k * 0.01, -11.4 + k * 4.8, 0.92, k % 2, 0.16);
  for (let k = 0; k < 4; k++) tree(b, 13.2, -4.0 + k * 3.0, 0.92, 1, 0.16);
  lampPost(b, 2.4, 3.4, 3.8, 0.16);
  lampPost(b, -4.0, 3.4, 3.8, 0.16);
}

// =====================================================================
// 教育
// =====================================================================
/** 小学（2 格）：教学楼（2 层）+ 操场 + 篮球场 + 旗杆 + 校门 */
function mSchool(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  fenceRect(b, -S + 0.5, -S + 0.5, S - 0.5, S - 0.5, 0.95, C.steel, 1.6, 1);
  const h = 3.6 + L * 0.9;
  // 教学楼（L 形：横楼 + 竖翼）
  b.box(-1.0, 0.18, -3.6, 9.4, h, 3.8, C.wall);
  b.box(-1.0, 0.18 + h, -3.6, 9.7, 0.24, 4.1, C.roofD);
  b.box(-5.2, 0.18, -0.4, 3.6, h, 5.4, C.wall2);
  b.box(-5.2, 0.18 + h, -0.4, 3.9, 0.24, 5.7, C.roofD);
  for (let k = 0; k < 2 + L; k++) {
    const y = 0.9 + k * 1.3;
    if (y + 0.62 > h) break;
    b.box(-1.0, y, -1.68, 8.4, 0.6, 0.1, C.glass);
    b.box(-1.0, y, -5.53, 8.4, 0.6, 0.1, C.glass);
    b.box(-5.2, y, 2.33, 2.8, 0.6, 0.1, C.glass);
    b.box(-3.38, y, -0.4, 0.1, 0.6, 4.6, C.glass);
  }
  // 校门（门柱 + 横梁 + 牌匾）
  b.box(-S + 1.0, 0.18, S - 0.7, 0.5, 2.4, 0.5, C.wall);
  b.box(-S + 3.2, 0.18, S - 0.7, 0.5, 2.4, 0.5, C.wall);
  b.box(-S + 2.1, 2.58, S - 0.7, 3.0, 0.3, 0.42, C.red);
  // 操场（跑道 + 草坪 + 球门）
  b.box(2.6, 0.14, 2.4, 6.6, 0.06, 5.4, C.dark);
  b.box(2.6, 0.2, 2.4, 5.2, 0.05, 4.0, C.grass);
  b.box(2.6, 0.2, 2.4, 5.2, 0.06, 0.1, C.white);
  b.box(2.6, 0.2, 2.4, 0.1, 0.06, 4.0, C.white);
  for (const gz of [0.4, 4.4]) {
    b.box(2.6 - 2.2, 0.24, gz, 0.1, 0.4, 0.9, C.white);
    b.box(2.6 + 2.2, 0.24, gz, 0.1, 0.4, 0.9, C.white);
  }
  // 篮球架
  for (const bx of [1.4, 3.8]) {
    b.cyl(bx, 0.2, 4.2, 0.06, 1.8, C.steel, 6);
    b.box(bx, 1.95, 4.0, 0.6, 0.4, 0.06, C.white);
  }
  // 旗杆 + 花坛 + 树
  flagPole(b, -1.6, 3.4, 4.6, C.metal, C.red);
  for (let k = 0; k < 3; k++) {
    b.box(-6.4 + k * 1.3, 0.18, 3.2, 1.0, 0.36, 1.0, C.concrete);
    b.box(-6.4 + k * 1.3, 0.54, 3.2, 0.7, 0.24, 0.7, C.grass);
  }
  for (let k = 0; k < 3; k++) tree(b, 6.2 - k * 0.2, -5.6 + k * 0.9, 0.8, k % 2, 0.16);
  tree(b, -6.6, -5.8, 0.85, 0, 0.16);
  if (lv >= 3) { // 体育馆/礼堂
    b.box(1.6, 0.18, -6.0, 5.0, 2.6, 3.2, C.wall);
    b.gable(1.6, 2.78, -6.0, 5.2, 1.3, 3.4, C.roof);
  }
}

/** 中学（3 格）：折线教学楼 + 实验楼 + 400m 操场 + 球场 + 宿舍（2 级起） */
function mHigh(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  fenceRect(b, -S + 0.6, -S + 0.6, S - 0.6, S - 0.6, 1.0, C.steel, 2.0, 1);
  const h = 5.4 + L * 1.0;
  // 主教学楼（横楼 3~4 层）
  b.box(-3.4, 0.18, -7.6, 12.6, h, 5.6, C.wall);
  b.box(-3.4, 0.18 + h, -7.6, 13.0, 0.28, 6.0, C.roofD);
  // 连廊 + 实验楼（竖翼）
  b.box(4.0, 0.18, -2.6, 4.6, h * 0.82, 8.6, C.wall2);
  b.box(4.0, 0.18 + h * 0.82, -2.6, 4.9, 0.26, 9.0, C.roofD);
  for (let k = 0; k < 3 + L; k++) {
    const y = 1.0 + k * 1.4;
    if (y + 0.68 > h) break;
    b.box(-3.4, y, -4.77, 11.4, 0.66, 0.1, C.glass);
    b.box(-3.4, y, -10.43, 11.4, 0.66, 0.1, C.glass);
    b.box(-9.73, y, -7.6, 0.1, 0.66, 4.6, C.glass);
    if (y + 0.68 <= h * 0.82) {
      b.box(4.0, y, 1.73, 3.6, 0.64, 0.1, C.glass);
      b.box(6.33, y, -2.6, 0.1, 0.64, 7.4, C.glass);
      b.box(1.67, y, -2.6, 0.1, 0.64, 7.4, C.glass);
    }
  }
  // 主入口 + 钟楼
  b.box(-3.4, 0.18, -4.4, 4.4, 3.4, 1.2, C.glass);
  b.box(-3.4, 3.6, -4.0, 5.2, 0.22, 2.2, C.roofD);
  b.box(-3.4, 0.18, -3.7, 4.8, 0.14, 1.4, C.concrete);
  const tx = -3.4, tz = -7.6;
  b.box(tx, 0.18 + h + 0.28, tz, 2.6, 3.0, 2.6, C.wall);
  b.box(tx, 0.18 + h + 3.28, tz, 2.9, 0.24, 2.9, C.roofD);
  b.cone(tx, 0.18 + h + 3.52, tz, 1.7, 2.0, C.roof, 4);
  for (const [dx, dz, wx, wd] of [[0, -1.33, 1.1, 0.08], [0, 1.33, 1.1, 0.08], [-1.33, 0, 0.08, 1.1], [1.33, 0, 0.08, 1.1]]) {
    b.box(tx + dx, 0.18 + h + 1.9, tz + dz, wx, wx === 1.1 ? 1.1 : 0.08, wd, C.white);
  }
  // 操场（椭圆跑道近似：深色底 + 草皮 + 白线）
  b.box(0.4, 0.14, 5.2, 9.6, 0.06, 7.0, C.dark);
  b.box(0.4, 0.2, 5.2, 7.0, 0.05, 4.6, C.grass);
  b.box(0.4, 0.2, 5.2, 7.0, 0.06, 0.1, C.white);
  b.box(0.4, 0.2, 5.2, 0.1, 0.06, 4.6, C.white);
  b.box(0.4, 0.2, 5.2, 4.6, 0.07, 0.1, C.white);
  for (const gz of [2.9, 7.5]) {
    b.box(-2.6, 0.24, gz, 0.1, 0.44, 1.2, C.white);
    b.box(3.4, 0.24, gz, 0.1, 0.44, 1.2, C.white);
  }
  // 球场 ×2（左侧）
  for (let k = 0; k < 2; k++) {
    const cx = -8.0, cz = 2.0 + k * 4.4;
    b.box(cx, 0.18, cz, 3.6, 0.06, 3.4, C.grass);
    b.box(cx, 0.24, cz, 0.08, 0.05, 3.2, C.white);
    b.box(cx, 0.24, cz, 3.4, 0.05, 0.08, C.white);
    b.cyl(cx, 0.24, cz - 1.5, 0.07, 1.9, C.steel, 6);
    b.box(cx, 2.1, cz - 1.3, 0.7, 0.44, 0.06, C.white);
  }
  flagPole(b, 0.4, 1.2, 5.6, C.metal, C.red);
  // 升旗台
  b.box(0.4, 0.18, 1.2, 1.8, 0.3, 1.8, C.concrete);
  if (lv >= 2) { // 宿舍楼
    const dh = 8.2 + L * 0.9;
    b.box(-8.6, 0.18, -4.2, 4.2, dh, 5.6, C.wall);
    b.box(-8.6, 0.18 + dh, -4.2, 4.5, 0.24, 5.9, C.roofD);
    for (let k = 0; k < 5; k++) {
      const y = 1.1 + k * 1.5;
      if (y + 0.68 > dh) break;
      b.box(-8.6, y, -1.37, 3.2, 0.66, 0.1, C.glass);
      b.box(-6.48, y, -4.2, 0.1, 0.66, 4.8, C.glass);
    }
  }
  for (let k = 0; k < 5; k++) tree(b, 10.2, -9.6 + k * 4.0, 0.92, k % 2, 0.16);
  for (let k = 0; k < 4; k++) tree(b, -10.2 + k * 0.01, -9.0 + k * 4.2, 0.92, k % 2, 0.16);
  lampPost(b, 6.6, 2.6, 3.6, 0.16);
  lampPost(b, -4.6, 2.6, 3.6, 0.16);
}

/** 大学（4 格）：主楼 + 中央钟塔 + 广场 + 图书馆 + 教学楼群 + 体育场 + 宿舍 + 林荫道 */
function mUniversity(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  // 中轴林荫道
  b.box(0, 0.16, 2.0, 3.6, 0.05, 26.0, C.concrete);
  b.box(0, 0.2, 2.0, 1.2, 0.05, 26.0, C.grass);
  // 中央广场（圆形铺装 + 喷泉 + 雕塑）
  b.cyl(0, 0.16, 2.0, 4.6, 0.12, C.concrete);
  b.cyl(0, 0.28, 2.0, 1.7, 0.5, C.concreteD);
  b.cyl(0, 0.42, 2.0, 1.4, 0.3, C.water);
  b.cyl(0, 0.68, 2.0, 0.3, 1.5, C.concrete);
  b.sph(0, 2.6, 2.0, 1.1, 1.1, 1.1, C.yellow);
  // 主楼（北端，两翼 + 中央门廊 + 柱廊）
  const mh = 7.2 + L * 1.4;
  b.box(-6.4, 0.18, -10.6, 7.4, mh, 6.4, C.wall);
  b.box(6.4, 0.18, -10.6, 7.4, mh, 6.4, C.wall);
  b.box(0, 0.18, -10.0, 6.4, mh * 0.86, 5.2, C.wall2);
  for (const sx of [-1, 1]) {
    b.box(sx * 6.4, 0.18 + mh, -10.6, 7.7, 0.3, 6.7, C.roofD);
    for (let k = 0; k < 3 + L; k++) {
      const y = 1.3 + k * 1.6;
      if (y + 0.8 > mh) break;
      b.box(sx * 6.4, y, -7.37, 6.4, 0.78, 0.1, C.glass);
      b.box(sx * 6.4, y, -13.83, 6.4, 0.78, 0.1, C.glass);
    }
  }
  // 柱廊 + 山花 + 大台阶
  for (let k = 0; k < 4; k++) b.cyl(-2.1 + k * 1.4, 0.18, -6.6, 0.28, 5.2, C.wall2);
  b.box(0, 5.38, -6.6, 6.4, 0.5, 1.4, C.wall2);
  b.gable(0, 5.88, -6.6, 6.4, 1.7, 1.4, C.roofD);
  for (let k = 0; k < 3; k++) b.box(0, 0.18 + k * 0.14, -5.6 - k * 0.5, 7.0 - k * 0.6, 0.14, 0.9, C.concrete);
  // 中央钟塔（高塔 + 钟面 + 尖顶）
  const th = 13.5 + L * 2.8;
  b.box(0, 0.18, -10.0, 3.4, th, 3.4, C.wall);
  b.box(0, 0.18 + th, -10.0, 3.8, 0.34, 3.8, C.roofD);
  b.box(0, 0.18 + th + 0.34, -10.0, 2.6, 2.6, 2.6, C.wall2);
  for (const [dx, dz, wx, wd] of [[0, -1.32, 1.5, 0.06], [0, 1.32, 1.5, 0.06], [-1.32, 0, 0.06, 1.5], [1.32, 0, 0.06, 1.5]]) {
    const ww = wx > 1 ? 1.5 : 0.08, dd = wd > 1 ? 1.5 : 0.08;
    b.box(dx, 0.18 + th + 1.0, -10.0 + dz, ww, 1.5, dd, C.white);
  }
  b.cone(0, 0.18 + th + 2.94, -10.0, 2.0, 3.0, C.roofD, 4);
  b.cyl(0, 0.18 + th + 5.94, -10.0, 0.1, 1.6, C.yellow, 6);
  // 东侧教学楼群
  const bx = 8.6, bz = -2.6;
  b.box(bx, 0.18, bz, 5.0, 5.6, 10.6, C.wall);
  b.box(bx, 5.78, bz, 5.4, 0.26, 11.0, C.roofD);
  for (let k = 0; k < 3; k++) {
    b.box(bx - 2.53, 1.1 + k * 1.5, bz, 0.1, 0.7, 9.6, C.glass);
    b.box(bx, 1.1 + k * 1.5, bz - 5.33, 4.0, 0.7, 0.1, C.glass);
    b.box(bx, 1.1 + k * 1.5, bz + 5.33, 4.0, 0.7, 0.1, C.glass);
  }
  // 西侧图书馆（圆顶）
  const lx = -8.8, lz = -2.6;
  b.box(lx, 0.18, lz, 5.6, 5.0, 10.6, C.wall2);
  b.box(lx, 5.18, lz, 6.0, 0.3, 11.0, C.roofD);
  b.cyl(lx, 5.48, lz, 2.6, 2.4, C.wall);
  b.sph(lx, 8.9, lz, 5.0, 2.6, 5.0, C.roof);
  b.cyl(lx, 10.3, lz, 0.36, 0.8, C.yellow, 8);
  for (let k = 0; k < 3; k++) {
    b.box(lx + 2.83, 1.1 + k * 1.5, lz, 0.1, 0.7, 9.6, C.glass);
    b.box(lx, 1.1 + k * 1.5, lz + 5.33, 4.6, 0.7, 0.1, C.glass);
  }
  // 体育场（南侧：椭圆跑道 + 看台 + 球场 + 灯柱）
  b.box(0, 0.16, 12.6, 13.0, 0.08, 5.6, C.dark);
  b.box(0, 0.24, 12.6, 10.4, 0.06, 3.8, C.grass);
  b.box(0, 0.3, 12.6, 10.4, 0.05, 0.1, C.white);
  b.box(0, 0.3, 12.6, 0.1, 0.05, 3.8, C.white);
  b.box(0, 0.3, 12.6, 5.6, 0.06, 0.1, C.white);
  for (const gz of [11.0, 14.2]) {
    b.box(-4.0, 0.34, gz, 0.1, 0.46, 1.1, C.white);
    b.box(4.0, 0.34, gz, 0.1, 0.46, 1.1, C.white);
  }
  b.box(0, 0.18, 15.8, 12.6, 1.3, 1.4, C.concrete);
  b.box(0, 1.48, 15.4, 12.6, 0.12, 0.8, C.steel);
  for (let k = 0; k < 4; k++) {
    b.cyl(-6.0 + k * 4.0, 0.18, 15.9, 0.12, 4.6, C.steel, 6);
    b.box(-6.0 + k * 4.0, 4.78, 15.9, 1.0, 0.3, 0.6, C.white);
  }
  // 宿舍（2 级起 ×2，3 级起再加实验楼）
  if (lv >= 2) {
    for (const sx of [-1, 1]) {
      const dx = sx * 13.4, dz = 8.6;
      b.box(dx, 0.18, dz, 4.6, 10.6, 5.2, C.wall);
      b.box(dx, 10.78, dz, 4.9, 0.26, 5.5, C.roofD);
      for (let k = 0; k < 6; k++) {
        const y = 1.1 + k * 1.6;
        if (y + 0.66 > 10.6) break;
        b.box(dx - sx * 2.33, y, dz, 0.1, 0.64, 4.4, C.glass);
        b.box(dx, y, dz - 2.63, 3.6, 0.64, 0.1, C.glass);
      }
    }
  }
  if (lv >= 3) {
    // 实验楼 + 艺术中心（圆形）
    b.box(8.8, 0.18, 5.4, 5.0, 6.4, 5.0, C.wall2);
    b.box(8.8, 6.58, 5.4, 5.4, 0.26, 5.4, C.roofD);
    b.cyl(-8.8, 0.18, 8.0, 3.0, 4.6, C.wall);
    b.cyl(-8.8, 4.78, 8.0, 3.3, 0.3, C.roofD);
    b.cone(-8.8, 5.08, 8.0, 3.1, 1.5, C.roof);
    b.box(0, 0.18, 8.2, 4.6, 2.6, 2.8, C.wall2);
    b.box(0, 2.78, 8.2, 4.8, 0.2, 3.0, C.roofD);
  }
  // 林荫树 + 国旗
  for (let k = 0; k < 5; k++) {
    tree(b, -2.6, -4.6 + k * 4.0, 0.9, k % 2, 0.16);
    tree(b, 2.6, -4.6 + k * 4.0, 0.9, (k + 1) % 2, 0.16);
  }
  for (let k = 0; k < 4; k++) {
    tree(b, -12.8, -8.0 + k * 3.4, 0.95, k % 2, 0.16);
    tree(b, 13.2, -8.0 + k * 3.4, 0.95, (k + 1) % 2, 0.16);
  }
  flagPole(b, 3.4, 2.0, 7.6, C.metal, C.red);
  for (let k = 0; k < 5; k++) lampPost(b, k % 2 ? 2.4 : -2.4, -4.0 + k * 3.4, 3.8, 0.16);
}

// =====================================================================
// 休闲 / 生态
// =====================================================================
/** 体育馆（3 格）：椭圆穹顶 + 看台基座 + 入口雨棚 + 训练场 + 停车 + 灯柱 */
function mSports(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 0, S * 1.7, 0.06, S * 1.7, C.concrete);
  // 建筑基座（圆角矩形近似：主圆柱 + 两侧长条）
  const R = 5.2 + L * 0.6;
  const baseH = 3.4 + L * 0.6;
  b.cyl(0, 0.2, 0, R, baseH, C.wall2);
  b.box(0, 0.2, 0, R * 2.3, baseH, R * 1.5, C.wall2);
  // 穹顶（半球） + 肋拱
  const domeR = R * 1.04;
  b.sph(0, baseH + 0.2, 0, domeR * 2, domeR * 1.12, R * 1.58, C.roof);
  b.cyl(0, baseH + 0.2, 0, R * 0.16, 0.8, C.metal);
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI;
    b.rc(0, baseH + 0.2 + domeR * 0.46, 0, 0.26, domeR * 0.78, 0.26, C.steel, 0, 0, a - Math.PI / 2 + 0.2);
  }
  // 立面窗带 + 入口雨棚 + 台阶
  b.cyl(0, 1.0, 0, R + 0.04, 0.9, C.glass);
  b.box(0, 2.4, R * 0.9 + 1.6, 6.4, 0.24, 3.4, C.roofD);
  for (const sx of [-1, 1]) b.box(sx * 2.8, 0.2, R * 0.9 + 2.8, 0.36, 2.6, 0.36, C.wall);
  b.box(0, 0.2, R * 0.9 + 2.6, 6.8, 0.14, 2.2, C.concrete);
  b.box(0, 0.34, R * 0.72, 5.2, 2.2, 0.2, C.glass);
  // 两侧训练场 / 停车场
  b.box(-R * 1.1, 0.16, -R * 1.2, 5.4, 0.08, 5.0, C.dark);
  b.box(-R * 1.1, 0.24, -R * 1.2, 4.4, 0.06, 4.0, C.grass);
  b.box(0 - R * 1.1, 0.3, -R * 1.2, 4.4, 0.05, 0.1, C.white);
  b.box(-R * 1.1, 0.3, -R * 1.2, 0.1, 0.05, 4.0, C.white);
  for (let k = 0; k < 4; k++) b.box(R * 1.0 + k * 1.2, 0.16, -R * 1.2, 0.08, 0.05, 4.2, C.white);
  carModel(b, R * 1.0 + 0.6, -R * 1.2, C.white, 0, 0.2);
  carModel(b, R * 1.0 + 1.8, -R * 1.2, C.blue, 0, 0.2);
  if (lv >= 2) { // 副馆（游泳馆）+ 广场
    b.box(R * 1.2 + 1.6, 0.2, 3.0, 4.4, 3.0, 5.6, C.wall);
    b.box(R * 1.2 + 1.6, 3.2, 3.0, 4.7, 0.24, 5.9, C.roofD);
    b.box(R * 1.2 + 1.6, 1.0, 5.83, 3.4, 0.9, 0.08, C.glass);
    b.cyl(R * 1.2 + 1.6, 3.44, 3.0, 1.5, 0.6, C.water);
  }
  if (lv >= 3) { // 商业裙房 + 大屏
    b.box(-R * 1.1 - 1.4, 0.2, 2.6, 3.8, 4.2, 6.4, C.wall2);
    b.box(-R * 1.1 - 1.4, 4.4, 2.6, 4.1, 0.24, 6.7, C.roofD);
    b.box(-R * 1.1 - 1.4 + 1.94, 1.2, 2.6, 0.1, 2.2, 3.4, C.glass);
    b.box(-R * 1.1 - 1.4, 1.4, 5.83, 2.8, 1.6, 0.08, C.glass);
    b.box(-R * 1.1 - 1.4, 4.64, 2.6, 1.2, 1.6, 0.12, C.blue);
  }
  // 灯柱 + 旗杆 + 树
  for (let k = 0; k < 4; k++) {
    const a = 0.6 + k * 1.4;
    b.cyl(Math.cos(a) * (R + 2.6), 0.16, Math.sin(a) * (R + 2.6), 0.14, 5.2, C.steel, 6);
    b.box(Math.cos(a) * (R + 2.6), 5.36, Math.sin(a) * (R + 2.6), 0.9, 0.4, 0.9, C.white);
  }
  flagPole(b, -2.4, R * 0.9 + 2.4, 6.0, C.metal, C.yellow);
  for (let k = 0; k < 4; k++) tree(b, -9.8 + k * 0.01, 8.2 - k * 2.0, 0.9, k % 2, 0.16);
  for (let k = 0; k < 3; k++) tree(b, 9.6, 8.4 - k * 2.2, 0.9, 1, 0.16);
}

/** 图书馆（1 格）：阶梯式主体 + 柱廊 + 大台阶 + 天窗 + 顶棚 */
function mLibrary(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.9, 0.14, S * 1.9, C.wall3);
  b.box(0, 0.14, -1.4, S * 1.7, 0.05, 3.4, C.concrete);
  const h1 = 3.2 + L * 0.7, h2 = 2.4;
  // 主体（前低后高的退台）
  b.box(0, 0.18, -1.4, 5.8 + L * 0.7, h1, 4.2, C.wall);
  b.box(0, 0.18 + h1, -1.6, 5.2 + L * 0.7, h2, 3.4, C.wall2);
  b.box(0, 0.18 + h1 + h2, -1.6, 5.5 + L * 0.7, 0.22, 3.7, C.roofD);
  // 立面柱廊（4 根柱 + 檐口）
  for (let k = 0; k < 4; k++) b.cyl(-2.3 + k * 1.53, 0.18, 1.0, 0.2, h1, C.wall2);
  b.box(0, 0.18 + h1 - 0.3, 1.0, 6.0 + L * 0.7, 0.36, 0.6, C.wall2);
  // 大台阶 + 玻璃门 + 窗带
  for (let k = 0; k < 3; k++) b.box(0, 0.18 + k * 0.13, 1.6 + k * 0.5, 4.4 - k * 0.4, 0.13, 0.9, C.concrete);
  b.box(0, 0.24, -0.1, 2.6, 2.2, 0.12, C.glass);
  b.box(-1.1, 0.24, 0.4, 0.08, 2.2, 1.0, C.glass);
  b.box(1.1, 0.24, 0.4, 0.08, 2.2, 1.0, C.glass);
  for (let k = 0; k < 2 + L; k++) {
    const y = 0.9 + k * 1.2;
    if (y + 0.5 > h1) break;
    b.box(0, y, -3.54, 4.8 + L * 0.5, 0.5, 0.1, C.glass);
    b.box(-2.93 - L * 0.35, y, -1.4, 0.1, 0.5, 3.2, C.glass);
    b.box(2.93 + L * 0.35, y, -1.4, 0.1, 0.5, 3.2, C.glass);
  }
  // 天窗（拱形长窗）
  b.box(0, 0.18 + h1 + 0.4, -1.6, 3.0, 0.16, 2.0, C.glass);
  b.box(0, 0.18 + h1 + h2 + 0.22, -1.6, 3.8, 0.4, 2.2, C.glass);
  // 屋顶书页雕塑 + 旗
  b.rc(-1.4, 0.18 + h1 + h2 + 0.9, -2.0, 0.14, 1.6, 1.4, C.yellow, 0, 0, 0.4);
  b.rc(-0.9, 0.18 + h1 + h2 + 0.9, -2.0, 0.14, 1.6, 1.4, C.white, 0, 0, -0.4);
  if (lv >= 3) {
    b.box(0, 0.18 + h1 + h2 + 0.22, -2.0, 5.0, 0.7, 2.6, C.wall);
  }
  // 入口灯柱 + 绿篱
  lampPost(b, -2.7, 2.6, 2.8, 0.16);
  lampPost(b, 2.7, 2.6, 2.8, 0.16);
  for (const sx of [-1, 1]) {
    b.box(sx * 2.2, 0.14, 3.1, 1.6, 0.5, 0.6, C.grassD);
    tree(b, sx * 3.0, -3.0, 0.62, 0, 0.16);
  }
}

/** 公园（1 格）：草坪 + 十字小径 + 池塘 + 长椅 + 花坛 + 树群 */
function mPark(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.9, 0.14, S * 1.9, C.grass);
  b.box(0, 0.14, 0, S * 1.96, 0.12, 0.3, C.concreteD);
  // 十字小径（略低于草面用小台阶）
  b.box(0, 0.14, 0, 1.2, 0.16, S * 1.86, C.sand);
  b.box(0, 0.14, 0, S * 1.86, 0.16, 1.2, C.sand);
  // 圆形广场 + 喷泉
  b.cyl(0, 0.14, 0, 1.5, 0.18, C.concrete);
  b.cyl(0, 0.32, 0, 0.95, 0.36, C.concreteD);
  b.cyl(0, 0.42, 0, 0.8, 0.26, C.water);
  b.cyl(0, 0.68, 0, 0.16, 1.0, C.concrete);
  b.sph(0, 1.95, 0, 0.6, 0.6, 0.6, C.water);
  // 池塘（荷花 + 汀步石）
  b.cyl(2.4, 0.16, -2.3, 1.15, 0.18, C.waterD);
  b.cyl(2.4, 0.32, -2.3, 0.92, 0.12, C.water);
  b.box(2.4, 0.38, -2.3, 0.5, 0.08, 0.5, C.grass);
  b.cyl(2.4, 0.38, -2.3, 0.16, 0.16, C.box[4], 8);
  for (let k = 0; k < 4; k++) b.cyl(1.6 + k * 0.46, 0.2, -1.0 - k * 0.1, 0.2, 0.22, C.concreteD, 8);
  // 树群（1 级 5 棵 → 2 级 8 棵 → 3 级 11 棵）
  const trees = [[-2.4, -2.4, 0], [-2.8, 1.4, 1], [2.3, 2.4, 0], [-1.4, -2.8, 1], [2.9, 0.4, 0]];
  if (lv >= 2) trees.push([-2.9, -0.6, 0], [1.4, -2.9, 1], [-0.6, 2.9, 0]);
  if (lv >= 3) trees.push([2.9, -1.0, 1], [-2.6, 2.8, 0], [0.9, 2.7, 1]);
  for (let i = 0; i < trees.length; i++) {
    const [tx, tz, kd] = trees[i];
    const sc = i < 5 ? 0.78 : i < 8 ? 0.68 : 0.6;
    tree(b, tx, tz, sc, kd, 0.16);
  }
  // 长椅（沿小径）
  const bench = (x, z, ry) => {
    const c = Math.cos(ry), s = Math.sin(ry);
    const P = (lx, ly, lw, lh, ld, col) => b.rc(x + lx * c, 0.36 + ly, z - lx * s, lw, lh, ld, col, ry);
    P(0, 0.14, 1.2, 0.1, 0.42, C.box[4]);
    P(0, 0.34, 1.2, 0.42, 0.08, C.box[4]);
    for (const lx of [-0.5, 0.5]) P(lx, 0.02, 0.08, 0.28, 0.4, C.dark);
  };
  bench(-2.2, 0.9, 0); bench(2.2, 0.9, 0); bench(0.9, -2.0, Math.PI / 2);
  if (lv >= 2) bench(-0.9, 2.0, Math.PI / 2);
  // 花坛
  for (const [fx, fz, fc] of [[-1.4, 1.3, C.box[3]], [1.4, 1.3, C.red], [-1.2, -1.2, C.box[0]]]) {
    b.cyl(fx, 0.16, fz, 0.46, 0.34, C.concreteD, 8);
    b.cyl(fx, 0.5, fz, 0.36, 0.14, fc, 8);
  }
  // 凉亭（2 级起）
  if (lv >= 2) {
    const gx = -2.6, gz = -0.2;
    for (const [dx, dz] of [[-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7], [0.7, 0.7]]) b.box(gx + dx, 0.16, gz + dz, 0.12, 1.7, 0.12, C.white);
    b.cone(gx, 1.86, gz, 1.1, 0.8, C.red, 8);
    b.cyl(gx, 2.66, gz, 0.1, 0.3, C.metal, 6);
  }
  if (lv >= 3) {
    // 拱桥 + 喷泉升级 + 路灯
    b.rc(1.6, 0.44, -1.0, 1.5, 0.14, 0.7, C.box[4], 0, 0, 0.3);
    lampPost(b, -0.8, 1.8, 2.4, 0.16); lampPost(b, 0.8, -1.8, 2.4, 0.16);
  }
}

/** 中央公园（3 格）：大草坪 + 湖心岛 + 桥 + 环路步道 + 树群 + 喷泉广场 + 凉亭 + 球场 */
function mParkLarge(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.grass);
  // 环园步道
  const pathR = 8.6;
  for (let k = 0; k < 28; k++) {
    const a = (k / 28) * Math.PI * 2;
    b.rc(Math.cos(a) * pathR, 0.26, Math.sin(a) * pathR, 2.2, 0.1, 1.6, C.sand, -a);
  }
  // 中央湖（大圆 + 小圆叠成不规则水面 + 湖心岛 + 栈桥）
  b.cyl(-1.6, 0.18, 0.4, 3.6, 0.16, C.sand);
  b.cyl(1.8, 0.18, 1.6, 3.0, 0.16, C.sand);
  b.cyl(-1.6, 0.3, 0.4, 3.3, 0.14, C.water);
  b.cyl(1.8, 0.3, 1.6, 2.7, 0.14, C.water);
  b.cyl(-1.8, 0.44, 0.4, 1.1, 0.16, C.grassD);
  tree(b, -1.9, 0.3, 0.95, 0, 0.6);
  tree(b, -1.3, 0.8, 0.7, 1, 0.6);
  // 栈桥（跨湖）
  for (let k = 0; k < 6; k++) b.box(-5.4 + k * 1.2, 0.42, 4.4, 1.1, 0.12, 1.0, C.box[4]);
  for (let k = 0; k < 3; k++) b.box(-4.8 + k * 2.4, 0.54, 3.9, 0.08, 0.4, 0.08, C.dark);
  // 北侧广场（圆形铺装 + 喷泉 + 雕塑）
  b.cyl(0, 0.16, -6.4, 3.4, 0.12, C.concrete);
  b.cyl(0, 0.28, -6.4, 1.5, 0.5, C.concreteD);
  b.cyl(0, 0.42, -6.4, 1.2, 0.3, C.water);
  b.cyl(0, 0.72, -6.4, 0.26, 1.5, C.metal);
  b.sph(0, 2.55, -6.4, 0.9, 0.9, 0.9, C.yellow);
  // 凉亭（西南）
  const gx = -7.6, gz = 6.4;
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2;
    b.box(gx + Math.cos(a) * 1.4, 0.16, gz + Math.sin(a) * 1.4, 0.14, 2.2, 0.14, C.white);
  }
  b.cone(gx, 2.36, gz, 2.1, 1.3, C.red, 8);
  b.cyl(gx, 3.66, gz, 0.12, 0.4, C.metal, 6);
  // 树群
  const trees = [
    [-6.0, -6.6, 0], [6.2, -5.8, 1], [7.4, 0.6, 0], [5.2, 6.8, 1], [-2.6, 7.6, 0], [-7.4, 0.8, 1],
    [2.8, -7.8, 0], [-5.2, 2.1, 1], [0.2, 6.8, 0], [8.2, -8.0, 1], [-8.4, -3.8, 0], [4.6, -4.6, 1],
  ];
  for (let i = 0; i < trees.length; i++) tree(b, trees[i][0], trees[i][1], 0.95 + (i % 3) * 0.12, trees[i][2], 0.16);
  // 长椅 ×4 + 路灯
  const bench = (x, z, ry) => {
    const c = Math.cos(ry), s = Math.sin(ry);
    const P = (lx, ly, lw, lh, ld, col) => b.rc(x + lx * c, 0.36 + ly, z - lx * s, lw, lh, ld, col, ry);
    P(0, 0.16, 1.4, 0.1, 0.44, C.box[4]);
    P(0, 0.38, 1.4, 0.46, 0.08, C.box[4]);
    for (const lx of [-0.6, 0.6]) P(lx, 0.02, 0.08, 0.3, 0.42, C.dark);
  };
  bench(4.2, -3.4, 0.6); bench(-4.4, -3.6, -0.6); bench(3.4, 5.0, 2.4); bench(-3.4, 5.6, -2.4);
  for (let k = 0; k < 6; k++) { const a = (k / 6) * Math.PI * 2 + 0.4; lampPost(b, Math.cos(a) * 7.2, Math.sin(a) * 7.2, 2.8, 0.16); }
  if (lv >= 2) {
    // 花海（大片花坛）+ 宠物乐园围栏
    for (let k = 0; k < 6; k++) {
      const fx = 5.6 + (k % 2) * 1.6, fz = 3.0 + Math.floor(k / 2) * 1.5;
      b.cyl(fx, 0.16, fz, 0.66, 0.3, C.concreteD, 8);
      b.cyl(fx, 0.46, fz, 0.54, 0.14, C.box[(k + 2) % C.box.length], 8);
    }
    fenceRect(b, -9.4, -9.6, -5.4, -6.0, 0.9, C.steel, 1.4, 2);
  }
  if (lv >= 3) {
    // 露天剧场（半圆看台 + 舞台）+ 观景塔
    for (let k = 0; k < 3; k++) {
      b.cyl(6.8, 0.16 + k * 0.36, -3.4 - k * 0.0, 2.8 - k * 0.55, 0.36, C.concreteD);
    }
    b.box(6.8, 0.16, -1.0, 4.2, 0.7, 1.8, C.box[4]);
    b.cyl(6.8, 0.86, -1.0, 0.14, 2.6, C.steel, 6);
    b.cone(6.8, 3.46, -1.0, 1.3, 0.7, C.red, 8);
    // 观景塔（东北）
    b.cyl(-6.8, 0.16, -6.6, 0.5, 6.4, C.wall2);
    b.cyl(-6.8, 6.56, -6.6, 1.4, 1.2, C.box[1]);
    b.cone(-6.8, 7.76, -6.6, 1.5, 0.9, C.roof, 8);
  }
}

/** 污水处理厂（3 格）：格栅间 + 曝气池 + 4 个圆形沉淀池 + 消化池 + 出水渠 + 办公楼 */
function mTreatment(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 1.0, S * 1.76, 0.05, 2.0, C.asphalt);
  // 格栅间（进水泵房）
  const gx = -7.4, gz = -6.2;
  b.box(gx, 0.18, gz, 4.4, 3.8 + L * 0.6, 3.6, C.wall);
  b.box(gx, 0.18 + 3.8 + L * 0.6, gz, 4.7, 0.24, 3.9, C.roofD);
  b.box(gx, 1.0, gz - 1.83, 3.4, 0.7, 0.08, C.glass);
  b.box(gx + 2.23, 1.0, gz, 0.08, 0.7, 2.8, C.glass);
  // 曝气池（长条分格 + 气泡水色 + 走道板 + 栏杆）
  const ax = 1.6, az = -6.6, aw = 12.0, ad = 4.2;
  b.box(ax, 0.16, az, aw, 1.0, ad, C.concrete);
  for (let k = 0; k < 3; k++) {
    b.box(ax - aw / 2 + (k + 0.5) * (aw / 3), 1.06, az, aw / 3 - 0.4, 0.3, ad - 0.5, C.water);
    // 曝气气泡
    for (let j = 0; j < 4; j++) b.cyl(ax - aw / 2 + (k + 0.5) * (aw / 3) - 1.3 + j * 0.86, 1.3, az + (j % 2 ? 0.8 : -0.8), 0.12, 0.1, C.tint, 6);
  }
  b.box(ax, 1.16, az, aw - 0.2, 0.1, 0.2, C.steel);
  for (let k = 0; k <= 6; k++) b.box(ax - aw / 2 + k * (aw / 6), 1.16, az - ad / 2 + 0.1, 0.08, 0.5, 0.08, C.steel);
  // 圆形沉淀池（3 → 4 → 5 个）
  const tanks2 = [[-5.6, 1.2, 2.3], [-0.2, 1.6, 2.3], [5.2, 1.2, 2.3]];
  if (lv >= 2) tanks2.push([-7.4, 6.8, 1.9]);
  if (lv >= 3) tanks2.push([7.6, 6.8, 1.9]);
  for (let i = 0; i < tanks2.length; i++) {
    const [tx, tz, r] = tanks2[i];
    b.cyl(tx, 0.16, tz, r + 0.2, 0.95, C.concrete);
    b.cyl(tx, 0.36, tz, r - 0.06, 0.8, C.waterD);
    b.cyl(tx, 0.9, tz, r + 0.22, 0.12, C.wall2);
    b.cyl(tx, 0.92, tz, r * 0.22, 0.8, C.concrete);
    b.box(tx, 2.1, tz, r * 2 + 0.3, 0.1, 0.22, C.steel);
    b.box(tx - r, 1.84, tz, 0.14, 0.5, 0.46, C.dark);
    for (let k = 0; k < 6; k++) { const a = (k / 6) * Math.PI * 2; b.box(tx + Math.cos(a) * (r + 0.1), 1.0, tz + Math.sin(a) * (r + 0.1), 0.08, 0.36, 0.08, C.steel); }
  }
  // 消化池（2 个蛋形罐 + 顶部火炬）
  for (const [dx, dz, r, hh] of [[6.4, -2.8, 1.7, 4.2 + L * 0.6], [-8.2, -1.2, 1.3, 3.6 + L * 0.4]]) {
    b.cyl(dx, 0.18, dz, r + 0.16, 0.5, C.concrete);
    b.frustum(dx, 0.68, dz, r, hh * 0.55, C.wall2);
    b.cyl(dx, 0.68 + hh * 0.55, dz, r * 0.66, hh * 0.45, C.wall2);
    b.cone(dx, 0.68 + hh, dz, r * 0.68, 0.9, C.roofD);
    b.cyl(dx, 0.68 + hh + 0.9, dz, 0.12, 1.2, C.steel, 6);
    b.box(dx, 1.8, dz - r - 0.1, 0.9, 1.0, 0.16, C.dark);
  }
  // 出水渠 + 消毒间 + 办公楼
  b.box(2.2, 0.16, 8.4, 10.4, 0.5, 1.4, C.concrete);
  b.box(2.2, 0.5, 8.4, 10.0, 0.16, 1.0, C.water);
  for (let k = 0; k < 5; k++) b.box(-2.2 + k * 2.2, 0.66, 8.4, 0.1, 0.06, 1.2, C.steel);
  b.box(8.2, 0.16, -7.4, 3.4, 2.8 + L * 0.4, 4.4, C.wall2);
  b.box(8.2, 2.96 + L * 0.4, -7.4, 3.7, 0.22, 4.7, C.roofD);
  b.box(8.2, 1.0, -9.63, 2.4, 0.8, 0.08, C.glass);
  // 管道
  for (let k = 0; k < 3; k++) b.rc(-2.8, 0.56 + k * 0.1, 4.4, 7.0, 0.26, 0.26, C.pipe, 0, 0, 0);
  b.cyl(-9.8, 0.16, -2.6, 0.16, 3.4, C.pipe, 8);
  // 绿化 / 围栏
  for (let k = 0; k < 4; k++) tree(b, -10.6 + k * 0.01, -9.2 + k * 0.01, 0.86, k % 2, 0.16);
  for (let k = 0; k < 3; k++) tree(b, 10.2, 2.0 + k * 2.2, 0.86, 1, 0.16);
  fenceRect(b, -S + 0.6, -S + 0.6, S - 0.6, S - 0.6, 1.0, C.steel, 2.2, 1);
}

// =====================================================================
// 公共交通 / 枢纽
// =====================================================================
/** 公交总站（2 格）：调度楼 + 站台顶棚 + 巴士车位 + 巴士 + 充电桩 + 洗车台 */
function mBusDepot(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 1.4, S * 1.8, 0.05, 4.6, C.asphalt);
  // 调度楼（左侧）
  const ox = -5.4, oz = -4.6, oh = 3.8 + L * 1.2;
  b.box(ox, 0.18, oz, 4.4, oh, 5.2, C.wall);
  b.box(ox, 0.18 + oh, oz, 4.7, 0.26, 5.5, C.roofD);
  for (let k = 0; k < 2 + L; k++) {
    const y = 1.0 + k * 1.35;
    if (y + 0.64 > oh) break;
    b.box(ox, y, oz + 2.63, 3.6, 0.62, 0.1, C.glass);
    b.box(ox + 2.23, y, oz, 0.1, 0.62, 4.2, C.glass);
  }
  b.box(ox, 0.18, oz + 2.7, 1.8, 2.2, 0.12, C.dark);
  // 站台顶棚（右侧：柱 + 轻钢棚）
  const sx = 3.4, sz = -4.4, sw = 6.6, sd = 5.2;
  for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) b.box(sx + dx * (sw / 2 - 0.2), 0.18, sz + dz * (sd / 2 - 0.2), 0.2, 3.2, 0.2, C.steel);
  b.rc(sx, 3.5, sz, sw + 0.5, 0.18, sd + 0.5, C.roof, 0, -0.05);
  b.box(sx, 3.32, sz, sw, 0.1, 0.16, C.steel);
  // 发车位顶棚（3~4 个车位，带编号牌）
  const bays = 3 + (lv >= 2 ? 1 : 0);
  for (let k = 0; k < bays; k++) {
    const bx = -2.4 + k * 2.4;
    b.box(bx, 3.3, 1.8, 0.14, 0.14, 5.4, C.steel);
  }
  b.box(0.6, 3.3, 4.4, bays * 2.4 + 0.6, 0.16, 2.0, C.roof);
  for (let k = 0; k < bays; k++) {
    const bx = -2.4 + k * 2.4;
    b.box(bx, 0.14, 4.4, 0.08, 0.04, 4.4, C.white);
    b.box(bx, 3.46, 5.46, 1.4, 0.34, 0.1, C.orange);
  }
  // 巴士（2 → 3 辆）
  busModel(b, -2.4 - 2.4 + 1.9, 4.6, 0x3f8eed, 0, 0.16);
  busModel(b, 0.0, 4.6, 0xf08c00, 0, 0.16);
  if (lv >= 2) busModel(b, 2.4, 4.6, 0x58b368, 0, 0.16);
  // 充电桩 / 加油岛
  for (let k = 0; k < 2 + L; k++) {
    const cx = 5.4, cz = 1.6 + k * 0.0;
    b.box(6.6, 0.16, 2.2 + k * 0.01, 0.5, 1.4, 0.6, C.wall2);
    b.box(6.6, 1.56, 2.2, 0.56, 0.1, 0.66, C.blue);
  }
  if (lv >= 3) {
    // 洗车台 + 检修沟 + 顶棚储能
    b.box(5.6, 0.16, -4.4, 3.0, 0.12, 4.6, C.steel);
    b.box(5.6, 0.28, -4.4, 2.2, 0.1, 3.6, C.dark);
    for (const dz of [-1.8, 1.8]) b.box(5.6, 0.28, -4.4 + dz, 3.0, 2.8, 0.16, C.steel);
    b.box(5.6, 3.08, -4.4, 3.2, 0.16, 4.0, C.roofD);
  }
  flagPole(b, -7.6, 3.2, 4.6, C.metal, C.orange);
  for (let k = 0; k < 3; k++) tree(b, -7.8, -1.6 + k * 1.4, 0.8, k % 2, 0.16);
  tree(b, 7.2, -7.4, 0.8, 0, 0.16);
  lampPost(b, -4.4, 5.6, 3.2, 0.16);
}

/** 地铁站（2 格）：地面站房 + 两处下沉出入口 + 站台雨棚 + 通风井 + 地下线路示意（站台层） */
function mMetroStation(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 0, S * 1.8, 0.05, S * 1.8, C.concrete);
  // 主站房（玻璃盒子 + 弧形屋顶）
  const h = 3.8 + L * 0.7;
  b.box(0, 0.18, -2.4, 7.6, h, 5.0, C.glass);
  b.box(0, 0.18, -2.4, 7.8, 1.0, 5.2, C.wall2);
  b.box(0, 0.18 + h, -2.4, 8.2, 0.28, 5.6, C.roofD);
  b.box(0, 0.18 + h - 0.36, 0.22, 8.0, 0.3, 0.16, C.blue);
  for (let k = 0; k < 4; k++) {
    const sx = -3.5 + k * 2.33;
    b.box(sx, 0.18, 0.14, 0.2, h, 0.2, C.steel);
    b.box(sx, 0.18, -4.94, 0.2, h, 0.2, C.steel);
  }
  // 屋顶采光天窗（拱形）
  b.rc(0, 0.18 + h + 0.38, -2.4, 5.0, 0.18, 2.0, C.glass, 0, Math.PI / 2, 0);
  // 中间夹层 / 站厅
  b.box(0, 0.18 + h * 0.5, -2.4, 7.4, 0.2, 4.6, C.wall2);
  // 两处出入口（下沉楼梯 + 玻璃顶棚）
  for (const ex of [-4.2, 4.2]) {
    b.box(ex, 0.18, 3.0, 2.8, 0.5, 4.0, C.concreteD);
    b.box(ex, 0.68, 3.0, 2.4, 0.08, 3.6, C.dark);
    for (let k = 0; k < 3; k++) b.box(ex, 0.2 + k * 0.16, 4.4 - k * 0.8, 2.2, 0.16, 0.7, C.concrete);
    b.rc(ex, 2.6, 3.0, 3.0, 0.14, 4.4, C.glass, 0, 0.0, 0.0);
    b.rc(ex, 2.74, 3.0, 3.2, 0.08, 4.6, C.blue, 0, 0.06, 0);
    for (const dx of [-1.2, 1.2]) for (const dz of [-1.9, 1.9]) b.box(ex + dx, 0.68, 3.0 + dz, 0.14, 2.0, 0.14, C.steel);
  }
  // 通风井 + 冷却塔
  for (const [vx, vz] of [[-6.4, -5.2], [6.4, -5.2]]) {
    b.box(vx, 0.18, vz, 1.6, 2.2, 1.6, C.wall2);
    b.box(vx, 2.38, vz, 1.9, 0.2, 1.9, C.roofD);
    b.box(vx, 2.58, vz, 1.2, 0.24, 1.2, C.steel);
  }
  // 站名指示牌（立牌）
  b.box(0, 0.18, 5.4, 3.2, 1.1, 0.16, C.blue);
  b.box(0, 0.5, 5.5, 2.6, 0.4, 0.08, C.white);
  for (const px of [-1.5, 1.5]) b.box(px, 0.18, 5.4, 0.14, 1.2, 0.14, C.steel);
  if (lv >= 2) { // 站前广场 + 自行车棚 + 出入口雨棚加宽
    b.cyl(0, 0.18, 3.2, 2.2, 0.08, C.concrete);
    for (let k = 0; k < 5; k++) b.box(-1.6 + k * 0.8, 0.22, 6.6, 0.08, 0.08, 1.6, C.white);
    for (let k = 0; k < 4; k++) {
      b.cyl(-1.4 + k * 0.9, 0.26, 6.6 + (k % 2 ? 0.3 : -0.3), 0.08, 0.8, C.metal, 6);
    }
    b.rc(0, 2.1, 6.6, 4.6, 0.1, 2.2, C.roof, 0, 0, 0);
  }
  if (lv >= 3) { // 上盖商业 + 连廊
    b.box(0, 0.18 + h + 0.28, -2.4, 5.4, 2.4, 4.0, C.wall2);
    b.box(0, 0.18 + h + 2.68, -2.4, 5.8, 0.22, 4.4, C.roofD);
    for (let k = 0; k < 5; k++) b.box(-2.3 + k * 1.15, 0.18 + h + 1.0, -0.36, 0.8, 0.8, 0.08, C.glass);
    // 站台层轨道示意（地面以下：贴地轨道带）
    for (const rx of [-0.6, 0.6]) b.box(rx, 0.19, -6.2, 0.14, 0.06, 3.4, C.steel);
    b.box(0, 0.19, -6.2, 2.0, 0.06, 3.0, C.concreteD);
  }
  for (let k = 0; k < 4; k++) tree(b, -7.2 + k * 0.01, 6.8 - k * 0.01, 0.78, k % 2, 0.16);
  for (let k = 0; k < 2; k++) tree(b, 7.2, 7.2 - k * 1.8, 0.78, 1, 0.16);
  lampPost(b, -2.0, 5.8, 3.2, 0.16);
  lampPost(b, 2.0, 5.8, 3.2, 0.16);
}

/** 火车站（3 格）：站房 + 钟楼 + 站前广场 + 雨棚 + 股道（铺设在地面）+ 站台 + 火车 + 天桥 */
function mTrainStation(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, -6.6, S * 1.8, 0.05, 10.4, C.dark); // 股道区
  // 股道 + 枕木（3 条：1 级 2 条、2 级 3 条；3 级加存车线）
  const tracks = [[-5.0, 0], [-1.8, 0]];
  tracks.push([1.4, 0]);
  if (lv >= 3) tracks.push([4.6, 0]);
  const useTracks = lv === 1 ? 2 : tracks.length;
  for (let t = 0; t < useTracks; t++) {
    const tx = tracks[t][0];
    for (const dx of [-0.7, 0.7]) b.box(tx + dx, 0.19, -6.6, 0.14, 0.1, 10.2, C.steel);
    for (let k = 0; k < 13; k++) b.box(tx, 0.17, -11.2 + k * 0.82, 2.2, 0.08, 0.3, C.trunk);
  }
  // 站台（2 个）+ 雨棚（柱 + 弧顶）
  for (let s = 0; s < Math.min(2, useTracks); s++) {
    const px = -3.4 + s * 3.3 + (s === 1 ? -0.1 : 0);
    b.box(px, 0.16, -6.6, 1.5, 0.6, 10.2, C.concrete);
    b.box(px, 0.76, -8.6, 1.5, 0.1, 5.6, C.wall2);
    for (let k = 0; k < 4; k++) {
      const pz = -11.0 + k * 1.6;
      b.box(px - 0.6, 0.76, pz, 0.12, 2.6, 0.12, C.steel);
      b.box(px + 0.6, 0.76, pz, 0.12, 2.6, 0.12, C.steel);
    }
    b.rc(px, 3.5, -8.6, 1.9, 0.14, 5.8, C.roof, 0, 0, 0);
    b.rc(px - 0.9, 3.72, -8.6, 0.9, 0.1, 5.8, C.roofD, 0, 0.55, 0);
    b.rc(px + 0.9, 3.72, -8.6, 0.9, 0.1, 5.8, C.roofD, 0, -0.55, 0);
    b.box(px, 2.2, -8.6, 1.3, 0.5, 0.16, C.blue);
  }
  // 站房（主楼）
  const h = 5.2 + L * 1.0;
  b.box(0, 0.18, 4.0, 12.4, h, 5.2, C.wall);
  b.box(0, 0.18 + h, 4.0, 12.8, 0.3, 5.6, C.roofD);
  b.gable(0, 0.18 + h + 0.3, 4.0, 10.0, 1.5, 5.4, C.roof);
  for (let k = 0; k < 2 + L; k++) {
    const y = 1.1 + k * 1.5;
    if (y + 0.72 > h) break;
    b.box(0, y, 6.63, 11.4, 0.7, 0.1, C.glass);
    b.box(0, y, 1.37, 11.4, 0.7, 0.1, C.glass);
    b.box(-6.23, y, 4.0, 0.1, 0.7, 4.4, C.glass);
    b.box(6.23, y, 4.0, 0.1, 0.7, 4.4, C.glass);
  }
  // 入口门廊（3 联拱）+ 大台阶
  for (let k = -1; k <= 1; k++) {
    b.cyl(-3.2 + (k + 1) * 3.2, 0.18, 7.1, 0.28, h * 0.9, C.wall2);
    b.cyl(-4.9 + (k + 1) * 3.2 + 1.7, 0.18, 7.1, 0.12, h * 0.9, C.wall2);
  }
  b.box(0, 0.18 + h * 0.9, 7.1, 10.4, 0.46, 1.4, C.wall2);
  for (let k = 0; k < 3; k++) b.box(0, 0.18 + k * 0.14, 7.7 + k * 0.5, 9.6 - k * 0.5, 0.14, 0.9, C.concrete);
  b.box(0, 0.2, 6.66, 6.4, 2.8, 0.14, C.glass);
  // 钟楼
  const cx = 0, cz = 4.0, th = 12.6 + L * 2.6;
  b.box(cx, 0.18, cz, 3.4, th, 3.4, C.wall);
  b.box(cx, 0.18 + th, cz, 3.8, 0.34, 3.8, C.roofD);
  b.box(cx, 0.18 + th + 0.34, cz, 2.6, 2.6, 2.6, C.wall2);
  for (const [dx, dz] of [[0, -1.32], [0, 1.32], [-1.32, 0], [1.32, 0]]) {
    b.box(cx + dx, 0.18 + th + 1.0, cz + dz, dx === 0 ? 1.5 : 0.08, 1.5, dz === 0 ? 1.5 : 0.08, C.white);
  }
  b.cone(cx, 0.18 + th + 2.94, cz, 2.0, 3.0, C.roofD, 4);
  b.cyl(cx, 0.18 + th + 5.94, cz, 0.1, 1.6, C.yellow, 6);
  // 天桥（跨股道，连接站房与站台）
  b.box(0, 3.6, -2.4, 2.4, 0.2, 6.0, C.steel);
  b.box(-1.15, 3.8, -2.4, 0.08, 0.9, 6.0, C.glass);
  b.box(1.15, 3.8, -2.4, 0.08, 0.9, 6.0, C.glass);
  for (const dz of [-5.2, 0.4]) {
    b.box(-1.0, 0.5, dz, 0.16, 3.1, 0.16, C.steel);
    b.box(1.0, 0.5, dz, 0.16, 3.1, 0.16, C.steel);
  }
  // 站前广场：停车场 + 巴士 + 出租车 + 喷泉 + 灯柱 + 树
  b.box(-2.2, 0.14, 9.4, 6.6, 0.06, 2.6, C.asphalt);
  for (let k = 0; k < 5; k++) b.box(-5.0 + k * 1.4, 0.2, 9.4, 0.08, 0.05, 2.4, C.white);
  carModel(b, -4.4, 9.5, C.yellow, 0, 0.2);
  carModel(b, -3.0, 9.5, C.white, 0, 0.2);
  busModel(b, 4.2, 9.4, 0x3f8eed, 0, 0.2);
  b.cyl(1.0, 0.14, 9.4, 1.2, 0.3, C.concrete);
  b.cyl(1.0, 0.44, 9.4, 0.9, 0.3, C.water);
  flagPole(b, 6.8, 7.0, 6.2, C.metal, C.red);
  for (let k = 0; k < 4; k++) { lampPost(b, -6.0 + k * 4.0, 8.4, 3.6, 0.16); }
  for (let k = 0; k < 3; k++) { tree(b, -9.2, 7.4 + k * 2.2, 0.86, k % 2, 0.16); tree(b, 9.2, 7.4 + k * 2.2, 0.86, k % 2, 0.16); }
  // 停靠的火车（站台旁）
  if (useTracks >= 2) {
    const tx = -3.4, tz = -7.6;
    for (let c = 0; c < 2 + (lv >= 2 ? 1 : 0); c++) {
      const z = tz + c * 3.0;
      b.box(tx, 0.36, z, 1.9, 1.9, 2.7, c === 0 ? C.steel : C.wall2);
      b.box(tx, 1.0, z, 1.94, 0.6, 2.2, C.glass);
      b.box(tx, 2.26, z, 1.7, 0.16, 2.4, C.steel);
      b.box(tx, 0.24, z, 1.7, 0.14, 2.5, C.dark);
      if (c === 0) { b.box(tx, 0.7, z - 1.4, 1.5, 1.3, 0.12, C.glass); b.box(tx, 0.5, z - 1.42, 0.5, 0.3, 0.1, C.yellow); }
      for (const dz of [-0.9, 0.9]) for (const dx of [-0.82, 0.82]) b.box(tx + dx, 0.2, z + dz, 0.18, 0.36, 0.5, C.black);
    }
  }
}

/** 机场（4 格）：航站楼 + 塔台 + 跑道 + 滑行道 + 停机位 + 机库 + 飞机 + 停车场 */
function mAirport(b, S, lv) {
  const L = lv - 1;
  b.box(0, 0, 0, S * 1.96, 0.12, S * 1.96, C.wall3);
  // 跑道（横向贯穿西东，宽 3.4）
  const rz = 2.4;
  b.box(0, 0.14, rz, S * 1.9, 0.05, 3.4, C.asphalt);
  // 跑道中线虚线 + 边线 + 入口标识
  for (let k = 0; k < 18; k++) b.box(-S * 0.9 + 0.9 + k * 1.7, 0.2, rz, 0.9, 0.04, 0.14, C.white);
  for (const dz of [-1.55, 1.55]) b.box(0, 0.2, rz + dz, S * 1.86, 0.04, 0.12, C.white);
  for (let k = 0; k < 4; k++) {
    b.box(-S * 0.86 + k * 0.6, 0.2, rz - 0.9, 0.22, 0.04, 1.0, C.white);
    b.box(S * 0.86 - k * 0.6, 0.2, rz + 0.9, 0.22, 0.04, 1.0, C.white);
  }
  // 滑行道（纵向连接跑道与停机坪）
  b.box(-3.0, 0.14, -3.4, 2.4, 0.05, 11.4, C.asphalt);
  b.box(-3.0, 0.2, -3.4, 0.12, 0.04, 11.0, C.yellow);
  // 停机坪（北侧）
  b.box(4.4, 0.14, -5.4, 9.0, 0.05, 8.6, C.concreteD);
  b.box(4.4, 0.2, -5.4, 8.8, 0.04, 0.12, C.yellow);
  for (let k = 0; k < 3; k++) {
    const px = 1.4 + k * 3.0, pz = -5.4;
    b.cyl(px, 0.2, pz, 1.5, 0.06, C.yellow);
    b.box(px, 0.26, pz, 0.5, 0.05, 0.5, C.dark);
  }
  // 航站楼（指廊式：长条主体 + 3 条登机廊桥）
  const h = 5.2 + L * 1.2;
  const tx = -4.4, tz = -9.2;
  b.box(tx, 0.16, tz, 12.0, h, 4.6, C.wall);
  b.rc(tx, 0.16 + h + 0.2, tz, 12.6, 0.3, 5.2, C.roofD, 0, 0.06, 0);
  for (let k = 0; k < 2 + L; k++) {
    const y = 1.2 + k * 1.5;
    if (y + 0.74 > h) break;
    b.box(tx, y, tz + 2.33, 11.2, 0.72, 0.1, C.glass);
    b.box(tx, y, tz - 2.33, 11.2, 0.72, 0.1, C.glass);
  }
  // 登机廊桥（3 条，通向停机位）
  for (let k = 0; k < 3; k++) {
    const px = 1.4 + k * 3.0;
    b.box(px, 1.5, -7.4, 1.0, 0.9, 2.6, C.wall2);
    b.box(px, 2.4, -7.4, 1.1, 0.14, 2.7, C.roofD);
    b.box(px, 0.16, -6.2, 0.8, 1.4, 0.8, C.steel);
  }
  // 塔台（右侧高塔 + 玻璃控制室 + 天线）
  const twx = 6.6, twz = -9.6, twh = 13.0 + L * 2.4;
  b.cyl(twx, 0.16, twz, 1.0, twh, C.wall2);
  b.cyl(twx, 0.16 + twh * 0.55, twz, 1.1, 0.3, C.steel);
  b.cyl(twx, 0.16 + twh, twz, 1.7, 1.6, C.glass);
  b.cyl(twx, 0.16 + twh + 1.6, twz, 1.9, 0.3, C.roofD);
  b.cyl(twx, 0.16 + twh + 1.9, twz, 0.5, 1.0, C.metal);
  b.cyl(twx, 0.16 + twh + 2.9, twz, 0.1, 2.4, C.steel, 6);
  b.box(twx, 0.16 + twh + 4.0, twz, 1.0, 0.1, 0.1, C.red);
  // 机库（大跨度拱顶 + 大门）
  const gx = -8.6, gz = -2.6;
  b.box(gx, 0.16, gz, 7.0, 3.8 + L * 0.6, 6.0, C.wall);
  b.rc(gx, 0.16 + 3.8 + L * 0.6 + 0.7, gz, 7.2, 2.0, 6.2, C.roof, 0, 0, 0);
  b.box(gx + 3.52, 0.16, gz, 0.12, 3.4, 4.6, C.dark);
  for (let k = 0; k < 4; k++) b.box(gx + 3.6, 0.4 + k * 0.82, gz, 0.08, 0.16, 4.4, C.steel);
  // 飞机（停机位 1 架 + 跑道/滑行道 1 架；3 级再加 1 架）
  const plane = (px, pz, y0, ry, sc = 1.0) => {
    const c = Math.cos(ry), s = Math.sin(ry);
    const P = (lx, ly, lz, w, h, d, col) => b.rc(px + lx * c + lz * s, y0 + ly, pz - lx * s + lz * c, w * sc, h * sc, d * sc, col, ry);
    // 机身
    P(0, 0.7, 0, 1.3, 1.3, 6.4, C.white);
    P(0, 1.35, -0.4, 1.0, 0.4, 4.6, C.wall2);
    P(0, 0.86, -2.9, 1.1, 0.9, 1.2, C.white);
    P(0, 1.05, -3.46, 0.8, 0.5, 0.12, C.glassD);
    // 机翼（后掠）
    for (const sx of [-1, 1]) {
      P(sx * 2.3, 0.62, 0.2, 4.6, 0.18, 1.5, C.wall2);
      P(sx * 4.2, 0.86, 0.5, 0.9, 0.3, 1.1, C.metal);
    }
    // 尾翼
    P(0, 1.7, 2.6, 3.4, 0.16, 1.2, C.wall2);
    P(0, 1.8, 2.7, 0.16, 1.4, 1.2, C.blue);
    // 引擎
    for (const sx of [-1, 1]) P(sx * 1.6, 0.4, 0.2, 0.7, 0.7, 1.5, C.steel);
    // 起落架
    P(0, 0.0, -1.8, 0.14, 0.5, 0.14, C.dark);
    P(0, 0.0, 1.4, 0.14, 0.5, 0.14, C.dark);
    for (const sx of [-1, 1]) P(sx * 1.1, 0.0, 0.2, 0.14, 0.5, 0.14, C.dark);
  };
  plane(4.4, -5.4, 0.24, 0);
  plane(-1.6, 0.6, 0.2, Math.PI / 2);
  if (lv >= 2) plane(7.4, -5.4, 0.24, 0);
  // 油库（2 级起）+ 货运站（3 级）
  if (lv >= 2) {
    tank(b, 8.8, 8.2, 1.1, 2.4, C.wall2, 0.14, 1);
    tank(b, 6.2, 8.2, 1.1, 2.4, C.wall2, 0.14, 1);
    b.box(7.5, 0.16, 5.4, 4.6, 1.6, 1.8, C.wall2);
    b.box(7.5, 1.76, 5.4, 4.9, 0.18, 2.0, C.roofD);
  }
  if (lv >= 3) {
    // 第二条跑道（北侧平行）
    b.box(0, 0.14, -12.6, S * 1.9, 0.05, 2.8, C.asphalt);
    for (let k = 0; k < 18; k++) b.box(-S * 0.9 + 0.9 + k * 1.7, 0.2, -12.6, 0.9, 0.04, 0.12, C.white);
    for (const dz of [-1.3, 1.3]) b.box(0, 0.2, -12.6 + dz, S * 1.86, 0.04, 0.1, C.white);
    // 货运航站楼 + 货机
    b.box(-2.0, 0.16, 9.6, 9.0, 3.6, 4.2, C.wall2);
    b.box(-2.0, 3.76, 9.6, 9.4, 0.24, 4.6, C.roofD);
    for (let k = 0; k < 3; k++) b.box(-5.0 + k * 3.0, 0.16, 12.2, 2.4, 2.6, 0.12, C.dark);
  }
  // 停车场 + 塔台广场 + 树带
  b.box(-9.6, 0.14, 10.0, 6.0, 0.05, 4.0, C.asphalt);
  for (let k = 0; k < 6; k++) b.box(-12.0 + k * 1.0, 0.2, 10.0, 0.08, 0.04, 3.8, C.white);
  carModel(b, -11.4, 10.2, C.white, 0, 0.2);
  carModel(b, -10.4, 10.2, C.red, 0, 0.2);
  busModel(b, -8.8, 10.0, 0x3f8eed, 0, 0.2);
  for (let k = 0; k < 4; k++) { lampPost(b, -14.0 + k * 4.0, 6.4, 4.2, 0.16); }
  for (let k = 0; k < 5; k++) { tree(b, -13.6 + k * 0.01, -10.8 + k * 4.6, 0.95, k % 2, 0.16); tree(b, 13.6, -10.8 + k * 4.6, 0.95, k % 2, 0.16); }
}

/** 货运港口（3 格）：码头岸线 + 岸桥 ×2 + 集装箱堆场 + 仓库 + 货轮 + 防波堤（2 级起） */
function mPort(b, S, lv) {
  const L = lv - 1;
  // 陆域（北半侧高台 + 码头岸壁），南侧为水面
  b.box(0, 0, 0, S * 1.94, 0.14, S * 1.94, C.wall3);
  b.box(0, 0.14, 0.8, S * 1.9, 1.0, S * 1.5, C.concreteD);
  b.box(0, 1.14, 0.8, S * 1.9, 0.12, S * 1.5, C.concrete);
  // 岸壁木桩
  for (let k = 0; k < 12; k++) b.cyl(-S * 0.9 + k * 2.1, 0.0, 5.4, 0.16, 1.3, C.trunk, 6);
  // 水面 + 波纹
  b.box(0, 0.1, 8.0, S * 1.9, 0.06, 5.2, C.waterD);
  for (let k = 0; k < 8; k++) b.box(-S * 0.8 + k * 3.0, 0.17, 7.0 + (k % 3) * 1.6, 1.8, 0.04, 0.12, C.water);
  // 岸桥（2 座：门架 + 斜撑 + 吊臂 + 小车 + 吊具）
  const crane = (cx, cz) => {
    for (const dx of [-1.4, 1.4]) for (const dz of [-1.0, 1.0]) b.box(cx + dx, 1.26, cz + dz, 0.24, 5.0, 0.24, C.yellow);
    b.box(cx, 6.26, cz, 3.4, 0.3, 2.4, C.yellow);
    b.box(cx, 2.6, cz, 3.0, 0.2, 2.2, C.yellow);
    // 吊臂（伸向水面，长 8）
    b.rc(cx, 6.8, cz + 2.6, 0.3, 0.3, 8.4, C.yellow, 0, 0.12, 0);
    b.rc(cx, 7.2, cz - 1.2, 0.26, 0.26, 4.4, C.yellow, 0, -0.1, 0);
    // 拉索 + 塔尖
    b.box(cx, 6.56, cz - 1.2, 0.2, 3.4, 0.2, C.yellow);
    b.rc(cx, 9.0, cz + 2.8, 0.12, 0.12, 7.6, C.steel, 0, 0.28, 0);
    // 小车 + 吊具
    b.box(cx, 6.6, cz + 5.2, 1.0, 0.5, 1.3, C.dark);
    b.box(cx, 4.4, cz + 5.2, 0.14, 2.0, 0.14, C.steel);
    b.box(cx, 4.0, cz + 5.2, 2.2, 0.24, 1.4, C.steel);
    b.box(cx, 2.4, cz + 5.2, 2.2, 1.4, 1.4, C.box[1]);
  };
  crane(-3.8, 2.6);
  crane(3.6, 2.6);
  if (lv >= 3) crane(8.4, 2.6);
  // 集装箱堆场（多层码放，颜色错落）
  const stack = (sx, sz, ci, lv2) => { for (let k = 0; k < lv2; k++) container(b, sx, sz, ci + k, 1.26 + k * 1.38, 0); };
  stack(-8.0, -3.4, 0, 2); stack(-6.4, -3.4, 1, 1); stack(-4.8, -3.4, 2, 3);
  stack(-8.0, -0.6, 3, 1); stack(-6.4, -0.6, 4, 2); stack(-4.8, -0.6, 5, 1);
  stack(1.6, -3.6, 6, 2); stack(3.2, -3.6, 0, 1); stack(1.6, -0.8, 2, 1); stack(3.2, -0.8, 3, 3);
  if (lv >= 2) { stack(5.6, -3.6, 4, 2); stack(7.2, -3.6, 5, 1); stack(5.6, -0.8, 1, 1); stack(7.2, -0.8, 0, 2); }
  if (lv >= 3) { stack(-1.6, -3.4, 3, 2); stack(0.0, -3.4, 5, 1); stack(-1.6, -0.6, 6, 1); }
  // 仓库（后方）+ 港口办公楼 + 门机轨道
  const wx = 8.6, wz = -4.4;
  b.box(wx, 1.26, wz, 5.0, 4.2 + L * 0.6, 5.6, C.wall);
  b.gable(wx, 1.26 + 4.2 + L * 0.6, wz, 5.2, 1.4, 5.8, C.roof);
  b.box(wx - 2.52, 1.26, wz, 0.12, 3.0, 4.0, C.dark);
  const ox = -9.2, oz = -5.6;
  b.box(ox, 1.26, oz, 3.6, 4.4 + L * 1.2, 4.4, C.wall2);
  b.box(ox, 1.26 + 4.4 + L * 1.2, oz, 3.9, 0.24, 4.7, C.roofD);
  for (let k = 0; k < 2 + L; k++) b.box(ox, 2.2 + k * 1.4, oz + 2.23, 2.8, 0.64, 0.08, C.glass);
  b.box(ox + 1.83, 2.2, oz, 0.08, 0.64, 3.4, C.glass);
  // 岸桥轨道
  for (const dz of [-0.9, 0.9]) b.box(0, 1.26, 2.6 - 2.0, S * 1.7, 0.1, 0.14, C.steel);
  // 货轮（停靠泊位：船体 + 驾驶台 + 烟囱 + 3 层集装箱 + 桅杆）
  const sx0 = -0.6, sz0 = 9.0;
  b.box(sx0, 0.2, sz0, 13.4, 1.5, 3.0, C.dark);
  b.box(sx0 - 6.7, 0.2, sz0, 1.4, 1.9, 2.2, C.dark); // 船艏
  b.box(sx0 + 6.1, 0.2, sz0, 1.6, 2.4, 2.6, C.dark);
  b.box(sx0 + 5.2, 1.7, sz0, 3.0, 2.2, 2.8, C.white);
  b.box(sx0 + 5.2, 3.9, sz0, 1.4, 1.9, 1.4, C.red);
  b.box(sx0 + 5.2, 2.4, sz0 - 1.44, 2.4, 0.7, 0.1, C.glass);
  b.box(sx0 + 5.2, 2.4, sz0 + 1.44, 2.4, 0.7, 0.1, C.glass);
  b.cyl(sx0 + 5.2, 5.8, sz0, 0.1, 1.6, C.steel, 6);
  b.box(sx0 + 2.4, 1.7, sz0, 1.6, 1.0, 2.4, C.steel);
  for (let k = 0; k < 4; k++) {
    const cx = sx0 - 4.8 + k * 1.7;
    container(b, cx, sz0, k, 1.7, Math.PI / 2);
    container(b, cx, sz0, k + 3, 3.04, Math.PI / 2);
    if (k % 2 === 0) container(b, cx, sz0, k + 1, 4.38, Math.PI / 2);
  }
  // 防波堤（2 级起）+ 灯塔（3 级）
  if (lv >= 2) {
    b.box(S * 0.5, 0.14, 11.6, 9.0, 1.6, 1.6, C.concreteD);
    b.box(S * 0.5, 1.74, 11.6, 9.2, 0.2, 1.8, C.concrete);
  }
  if (lv >= 3) {
    const lx = S * 0.86, lz = 11.6;
    b.cyl(lx, 1.74, lz, 0.7, 0.6, C.wall2);
    b.frustum(lx, 2.34, lz, 0.5, 4.2, C.white);
    b.cyl(lx, 3.6, lz, 0.54, 0.6, C.red);
    b.cyl(lx, 6.54, lz, 0.6, 0.7, C.glass);
    b.cone(lx, 7.24, lz, 0.7, 0.7, C.red);
    b.box(8.8, 0.14, 8.2, 5.0, 1.4, 1.4, C.concreteD);
  }
  // 集卡（堆场内）
  const truck = (tx, tz) => {
    b.box(tx, 1.26, tz - 2.6, 1.8, 1.7, 1.7, C.red);
    b.box(tx, 1.8, tz - 3.4, 1.6, 0.6, 0.1, C.glass);
    b.box(tx, 1.26, tz + 0.4, 1.8, 0.3, 4.6, C.steel);
    container(b, tx, tz + 0.4, 1, 1.56, Math.PI / 2);
    for (const dz of [-2.6, -0.6, 2.2]) for (const dx of [-0.9, 0.9]) b.box(tx + dx, 1.26, tz + dz, 0.16, 0.5, 0.6, C.black);
  };
  truck(-3.0, 4.6);
  if (lv >= 2) truck(2.2, 4.6);
  for (let k = 0; k < 3; k++) { tree(b, -9.0 + k * 3.6, -8.4, 0.8, k % 2, 1.26); }
  lampPost(b, 0.0, 1.2, 3.6, 1.26);
  lampPost(b, 6.4, 1.2, 3.6, 1.26);
}

// =====================================================================
// 模型注册表（key → 建模函数）；未登记的设施用占位模型
// =====================================================================
const MODELS = {
  POWER: mPower,
  CLEANPOWER: mCleanpower,
  WATER: mWater,
  WATERTOWER: mWatertower,
  TRASH: mTrash,
  INCINERATOR: mIncinerator,
  RECYCLE: mRecycle,
  HEALTH: mHealth,
  HOSPITAL: mHospital,
  BIG_HOSPITAL: mBigHospital,
  POLICE: mPolice,
  POLICE_HQ: mPoliceHq,
  POLICE_BUREAU: mPoliceBureau,
  FIRE: mFire,
  FIRE_STATION: mFireStation,
  FIRE_BRIGADE: mFireBrigade,
  SCHOOL: mSchool,
  HIGH: mHigh,
  UNIVERSITY: mUniversity,
  SPORTS: mSports,
  LIBRARY: mLibrary,
  PARK: mPark,
  PARK_LARGE: mParkLarge,
  TREATMENT: mTreatment,
  BUS_DEPOT: mBusDepot,
  METRO_STATION: mMetroStation,
  TRAIN_STATION: mTrainStation,
  AIRPORT: mAirport,
  PORT: mPort,
};

/** 占位模型：未知设施用一个灰盒 + 强调色顶盖，保证不会崩溃 */
function mDefault(b, S, lv) {
  b.box(0, 0.05, 0, S * 1.6, 1.6 + lv * 0.4, S * 1.6, C.wall);
  b.box(0, 1.65 + lv * 0.4, 0, S * 1.1, 0.4, S * 1.1, C.accent || C.arc);
}

const GEO_CACHE = new Map();
const TOP_CACHE = new Map();
const VERT_CACHE = new Map();

/** 取某设施在指定等级的合并几何（带顶点色 + 法线，首次调用时构建并缓存） */
export function getFacilityGeometry(key, lv = 1) {
  const L = Math.max(1, Math.min(FAC_MAX_LV, lv | 0 || 1));
  const ck = key + '@' + L;
  let g = GEO_CACHE.get(ck);
  if (g) return g;
  const def = FAC_BY_KEY[key];
  if (!def) return null;
  const b = makeBuilder();
  const S = def.size * CELL * 0.5;
  (MODELS[key] || mDefault)(b, S, L, def);
  const res = mergeParts(b.parts);
  GEO_CACHE.set(ck, res.geo);
  TOP_CACHE.set(ck, res.top);
  VERT_CACHE.set(ck, res.verts);
  return res.geo;
}

/** 某设施模型的最高点（世界单位，供生长动画 / 标签定位） */
export function facilityModelTop(key, lv = 1) {
  const L = Math.max(1, Math.min(FAC_MAX_LV, lv | 0 || 1));
  const ck = key + '@' + L;
  if (!TOP_CACHE.has(ck)) getFacilityGeometry(key, L);
  return TOP_CACHE.get(ck) || 4;
}

/** 某设施模型的顶点数（测试 / 调试用） */
export function facilityModelVerts(key, lv = 1) {
  const L = Math.max(1, Math.min(FAC_MAX_LV, lv | 0 || 1));
  const ck = key + '@' + L;
  if (!VERT_CACHE.has(ck)) getFacilityGeometry(key, L);
  return VERT_CACHE.get(ck) || 0;
}

/** 已建模的设施 key 列表 */
export const FAC_MODEL_KEYS = Object.keys(MODELS);

/** 调试用：列出某模型越出占地范围的部件（测试 / 排查用，不参与渲染） */
export function facilityOutliers(key, lv = 1, pad = 0.5) {
  const def = FAC_BY_KEY[key];
  if (!def) return [];
  const b = makeBuilder();
  const S = def.size * CELL * 0.5;
  (MODELS[key] || mDefault)(b, S, Math.max(1, Math.min(FAC_MAX_LV, lv | 0 || 1)), def);
  const lim = S + pad;
  const out = [];
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), sc = new THREE.Vector3();
  for (const p of b.parts) {
    e.set(p.rx || 0, p.ry || 0, p.rz || 0); q.setFromEuler(e);
    m4.compose(v.set(p.x, p.y, p.z), q, sc.set(p.w, p.h, p.d));
    const gp = p.g.attributes.position;
    let mx = 0, my = 1e9;
    for (let i = 0; i < gp.count; i++) {
      v.fromBufferAttribute(gp, i).applyMatrix4(m4);
      mx = Math.max(mx, Math.abs(v.x), Math.abs(v.z)); my = Math.min(my, v.y);
    }
    if (mx > lim || my < -0.3) out.push({ x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), w: +p.w.toFixed(2), h: +p.h.toFixed(2), d: +p.d.toFixed(2), mx: +mx.toFixed(2), my: +my.toFixed(2), col: p.col });
  }
  return out;
}

// 塔吊（塔式起重机）程序化模型：白模风——黄漆桁架 + 深灰配重/吊钩 + 玻璃驾驶室
// 拆成 8 个部件（每个部件一份合并几何，由 WorldView 用 InstancedMesh 批量绘制）：
//   base（混凝土基础+钢底座，固定尺寸，直接落地）
//   mast（塔身，y∈[0,1] 按高度缩放）
//   jib（起重臂，x∈[0,1] 按臂长缩放）
//   counter（平衡臂+配重+塔帽，固定尺寸，不随臂长拉伸）
//   cab（驾驶室，固定小尺寸）/ trolley（小车）/ cable（吊索，按绳长缩放）/ hook（吊钩+钢梁）
//
// 真实塔吊的比例约定（塔身宽 0.6 世界单位）：
//   - 塔身细长；起重臂是细桁架（高约 0.3），长度按需
//   - 平衡臂是固定短臂（约 3.2 长），末端压 2 块配重，不随臂长缩放
//   - 塔帽（猫头）只在塔顶高约 0.85，不是第二个大字架
//   - 驾驶室很小（0.42×0.46），贴在塔顶侧面；钢梁约 1.1 长
import * as THREE from 'three';

const YEL = 0xd6b13c, YEL_D = 0xb8952c, DARK = 0x39404c, STEEL = 0x9aa4b1, GLASS = 0x8fb9cc, CONC = 0xb9bcc2;

/** 把一组轴对齐盒子合并成带顶点色的几何体（parts 用中心坐标） */
function mergeBoxes(parts) {
  const box = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
  const bp = box.attributes.position, bn = box.attributes.normal;
  const n = bp.count;
  const pos = new Float32Array(parts.length * n * 3);
  const nrm = new Float32Array(parts.length * n * 3);
  const col = new Float32Array(parts.length * n * 3);
  const c = new THREE.Color();
  const v = new THREE.Vector3();
  const nm = new THREE.Matrix3();
  const m = new THREE.Matrix4();
  parts.forEach((p, idx) => {
    m.compose(new THREE.Vector3(p.x, p.y, p.z), new THREE.Quaternion(), new THREE.Vector3(p.w, p.h, p.d));
    nm.getNormalMatrix(m);
    c.setHex(p.color === undefined ? YEL : p.color, THREE.SRGBColorSpace);
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(bp, i).applyMatrix4(m);
      const o = (idx * n + i) * 3;
      pos[o] = v.x; pos[o + 1] = v.y; pos[o + 2] = v.z;
      v.fromBufferAttribute(bn, i).applyMatrix3(nm).normalize();
      nrm[o] = v.x; nrm[o + 1] = v.y; nrm[o + 2] = v.z;
      col[o] = c.r; col[o + 1] = c.g; col[o + 2] = c.b;
    }
  });
  box.dispose();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeBoundingSphere();
  return g;
}

/** 基础：混凝土垫块 + 钢制底节 + 四角地脚座（固定尺寸） */
function baseGeo() {
  const P = [];
  P.push({ x: 0, y: 0.10, z: 0, w: 1.5, h: 0.20, d: 1.5, color: CONC });
  P.push({ x: 0, y: 0.32, z: 0, w: 0.84, h: 0.26, d: 0.84, color: DARK });
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    P.push({ x: sx * 0.3, y: 0.40, z: sz * 0.3, w: 0.12, h: 0.16, d: 0.12, color: STEEL });
  }
  return mergeBoxes(P);
}

/** 塔身：方形桁架，y∈[0,1]（按实际高度缩放），四角立柱 + 细横撑 */
function mastGeo() {
  const P = [];
  const w = 0.6, t = 0.075;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    P.push({ x: sx * (w / 2 - t / 2), y: 0.5, z: sz * (w / 2 - t / 2), w: t, h: 1, d: t, color: YEL });
  }
  for (let k = 0; k <= 14; k++) {
    const y = 0.02 + (k / 14) * 0.96;
    P.push({ x: 0, y, z: w / 2 - t / 2, w: w - t, h: 0.035, d: 0.035, color: YEL_D });
    P.push({ x: 0, y, z: -(w / 2 - t / 2), w: w - t, h: 0.035, d: 0.035, color: YEL_D });
    P.push({ x: w / 2 - t / 2, y, z: 0, w: 0.035, h: 0.035, d: w - t, color: YEL_D });
    P.push({ x: -(w / 2 - t / 2), y, z: 0, w: 0.035, h: 0.035, d: w - t, color: YEL_D });
  }
  return mergeBoxes(P);
}

/** 起重臂：x∈[0,1]（按臂长缩放），细三角桁架 + 端部滑轮 */
function jibGeo() {
  const P = [];
  P.push({ x: 0.5, y: 0, z: 0.12, w: 1, h: 0.065, d: 0.055, color: YEL });
  P.push({ x: 0.5, y: 0, z: -0.12, w: 1, h: 0.065, d: 0.055, color: YEL });
  P.push({ x: 0.5, y: 0.30, z: 0, w: 1, h: 0.055, d: 0.055, color: YEL });
  for (let k = 0; k <= 9; k++) {
    const x = Math.min(0.985, k / 9);
    P.push({ x, y: 0.15, z: 0, w: 0.03, h: 0.30, d: 0.03, color: YEL_D });
  }
  P.push({ x: 1, y: 0.02, z: 0, w: 0.09, h: 0.12, d: 0.16, color: DARK });
  return mergeBoxes(P);
}

/** 平衡臂 + 配重 + 塔帽：固定尺寸（不随臂长缩放），本地 +x 朝起重臂方向 */
function counterGeo() {
  const P = [];
  P.push({ x: -1.6, y: 0, z: 0.13, w: 3.2, h: 0.06, d: 0.05, color: YEL });
  P.push({ x: -1.6, y: 0, z: -0.13, w: 3.2, h: 0.06, d: 0.05, color: YEL });
  P.push({ x: -1.6, y: 0.03, z: 0, w: 3.1, h: 0.03, d: 0.24, color: YEL_D });
  P.push({ x: -2.62, y: -0.16, z: 0, w: 0.55, h: 0.30, d: 0.42, color: DARK });
  P.push({ x: -2.94, y: -0.16, z: 0, w: 0.10, h: 0.30, d: 0.42, color: DARK });
  P.push({ x: -0.10, y: 0.45, z: 0.09, w: 0.045, h: 0.90, d: 0.045, color: YEL });
  P.push({ x: -0.10, y: 0.45, z: -0.09, w: 0.045, h: 0.90, d: 0.045, color: YEL });
  P.push({ x: -0.10, y: 0.90, z: 0, w: 0.07, h: 0.06, d: 0.24, color: YEL_D });
  return mergeBoxes(P);
}

/** 驾驶室（固定小尺寸） */
function cabGeo() {
  const P = [];
  P.push({ x: 0, y: 0, z: 0, w: 0.42, h: 0.46, d: 0.44, color: YEL });
  P.push({ x: 0, y: 0.04, z: -0.23, w: 0.32, h: 0.26, d: 0.03, color: GLASS });
  P.push({ x: 0, y: 0.26, z: 0, w: 0.48, h: 0.05, d: 0.5, color: DARK });
  return mergeBoxes(P);
}

/** 小车（沿起重臂移动） */
function trolleyGeo() {
  const P = [];
  P.push({ x: 0, y: 0, z: 0, w: 0.24, h: 0.13, d: 0.24, color: DARK });
  P.push({ x: 0, y: -0.09, z: 0, w: 0.08, h: 0.08, d: 0.08, color: STEEL });
  return mergeBoxes(P);
}

/** 吊索：y∈[-1,0]（按绳长缩放） */
function cableGeo() {
  return mergeBoxes([{ x: 0, y: -0.5, z: 0, w: 0.03, h: 1, d: 0.03, color: DARK }]);
}

/** 吊钩 + 吊着的钢梁 */
function hookGeo() {
  const P = [];
  P.push({ x: 0, y: 0, z: 0, w: 0.18, h: 0.20, d: 0.16, color: STEEL });
  P.push({ x: 0, y: -0.17, z: 0, w: 0.07, h: 0.15, d: 0.07, color: DARK });
  P.push({ x: 0, y: -0.42, z: 0, w: 0.10, h: 0.08, d: 1.1, color: STEEL });
  return mergeBoxes(P);
}

/** 生成塔吊 8 个部件的几何体（首次调用后可缓存） */
export function buildCraneParts() {
  return {
    base: baseGeo(),
    mast: mastGeo(),
    jib: jibGeo(),
    counter: counterGeo(),
    cab: cabGeo(),
    trolley: trolleyGeo(),
    cable: cableGeo(),
    hook: hookGeo(),
  };
}

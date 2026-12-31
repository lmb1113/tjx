// 程序化车辆模型库（白模风：盒体/圆柱拼装 + 顶点色区分 车身/车窗/轮胎/灯具/货箱）
// 每个模型在本地坐标建模：x = 宽度方向（左右），y = 高度（0 接地），z = 车长方向（-z 为车头）。
// 渲染层按车型实例化到 InstancedMesh，并用每实例颜色做车身漆色微调。
import * as THREE from 'three';

const G_BOX = new THREE.BoxGeometry(1, 1, 1);
const G_CYL = new THREE.CylinderGeometry(0.5, 0.5, 1, 10);
const G_CYL6 = new THREE.CylinderGeometry(0.5, 0.5, 1, 6);
const G_CONE = new THREE.ConeGeometry(0.5, 1, 8);

function hexCol(hex) {
  const c = new THREE.Color().setHex(hex, THREE.SRGBColorSpace);
  return [c.r, c.g, c.b];
}

// 颜色语义（顶点色乘子）：
//   BODY  = 车身（实例色会乘上去做漆色变化）
//   GLASS = 车窗玻璃（浅蓝灰，比车身深）
//   TIRE  = 轮胎（深黑）
//   RIM   = 轮毂（银灰）
//   DARK  = 保险杠/格栅/底盘
//   LIGHT = 车灯（暖白）
//   TAIL  = 尾灯（红）
//   TRUCK_BOX = 货箱（白/浅灰）
const C = {
  body: 0xffffff,
  glass: 0x9fb8cc,
  tire: 0x26282c,
  rim: 0xb9c0c8,
  dark: 0x3a3f46,
  light: 0xfff4c9,
  tail: 0xd9413a,
  box: 0xe9edf2,
  accent: 0xffb23f,
};

function makeBuilder() {
  const parts = [];
  // 以“部件中心”为参数
  const B = (x, y, z, w, h, d, col = C.body) => { parts.push({ g: G_BOX, x, y, z, w, h, d, col }); return B; };
  const CylX = (x, y, z, r, len, col = C.tire) => { parts.push({ g: G_CYL, x, y, z, w: r * 2, h: len, d: r * 2, col, rotZ: Math.PI / 2 }); return CylX; };
  const CylY = (x, y, z, r, len, col = C.dark) => { parts.push({ g: G_CYL, x, y, z, w: r * 2, h: len, d: r * 2, col }); return CylY; };
  const P = (x, y, z, w, h, d, col = C.dark) => { parts.push({ g: G_CONE, x, y, z, w, h, d, col }); return P; };
  return { parts, B, CylX, CylY, P };
}

// ===========================================================================
// 车型建模
// 每个函数在 builder 里拼装，坐标：车头朝 -z（行驶方向），车宽沿 x，车高沿 y
// ===========================================================================

/** 小客车（轿车）：低矮车身 + 引擎盖 + 座舱 + 4 轮 */
function sedan(b) {
  const W = 1.5;              // 车宽（模型单位，渲染时再缩放）
  // 底盘/下车身
  b.B(0, 0.34, 0.02, W, 0.36, 3.2, C.body);
  // 引擎盖（前低）
  b.B(0, 0.52, -1.0, W * 0.94, 0.16, 1.15, C.body);
  // 后备箱（后略高）
  b.B(0, 0.56, 1.12, W * 0.94, 0.2, 0.9, C.body);
  // 座舱（中间隆起）：车顶
  b.B(0, 1.0, 0.12, W * 0.9, 0.5, 1.75, C.body);
  // 车顶收窄一点
  b.B(0, 1.26, 0.16, W * 0.8, 0.1, 1.6, C.body);
  // 车窗：前挡风 / 后挡风 / 侧窗（用略深玻璃色贴在座舱内侧，略微凸出）
  b.B(0, 0.96, -0.76, W * 0.78, 0.36, 0.06, C.glass);
  b.B(0, 0.96, 0.98, W * 0.76, 0.34, 0.06, C.glass);
  b.B(-W * 0.46, 0.94, 0.12, 0.05, 0.34, 1.45, C.glass);
  b.B(W * 0.46, 0.94, 0.12, 0.05, 0.34, 1.45, C.glass);
  // 前后保险杠
  b.B(0, 0.32, -1.6, W * 0.96, 0.18, 0.18, C.dark);
  b.B(0, 0.34, 1.6, W * 0.96, 0.18, 0.16, C.dark);
  // 前大灯 / 尾灯
  b.B(-W * 0.34, 0.5, -1.58, 0.28, 0.16, 0.06, C.light);
  b.B(W * 0.34, 0.5, -1.58, 0.28, 0.16, 0.06, C.light);
  b.B(-W * 0.34, 0.52, 1.58, 0.26, 0.14, 0.06, C.tail);
  b.B(W * 0.34, 0.52, 1.58, 0.26, 0.14, 0.06, C.tail);
  // 前格栅
  b.B(0, 0.42, -1.56, W * 0.42, 0.12, 0.06, C.dark);
  // 四个轮子：前轴 z=-0.95，后轴 z=+0.95，轮子略凸出车身
  for (const z of [-0.95, 0.95]) {
    for (const sx of [-1, 1]) {
      b.CylX(sx * (W * 0.5 - 0.02), 0.3, z, 0.3, 0.2, C.tire);
      b.CylX(sx * (W * 0.5 + 0.05), 0.3, z, 0.16, 0.08, C.rim);
    }
  }
  // 后视镜
  b.B(-W * 0.54, 1.0, -0.62, 0.16, 0.1, 0.12, C.body);
  b.B(W * 0.54, 1.0, -0.62, 0.16, 0.1, 0.12, C.body);
}

/** 两厢车/小型车（背门两厢）：更短更高 */
function hatchback(b) {
  const W = 1.45;
  b.B(0, 0.34, 0.0, W, 0.36, 2.7, C.body);
  b.B(0, 0.56, -0.86, W * 0.94, 0.16, 0.95, C.body);
  // 座舱靠后（两厢）
  b.B(0, 1.0, 0.32, W * 0.9, 0.5, 1.65, C.body);
  b.B(0, 1.26, 0.34, W * 0.8, 0.1, 1.5, C.body);
  b.B(0, 0.96, -0.5, W * 0.78, 0.36, 0.06, C.glass);
  b.B(0, 0.96, 1.14, W * 0.76, 0.34, 0.06, C.glass);
  b.B(-W * 0.46, 0.94, 0.32, 0.05, 0.34, 1.35, C.glass);
  b.B(W * 0.46, 0.94, 0.32, 0.05, 0.34, 1.35, C.glass);
  b.B(0, 0.32, -1.36, W * 0.96, 0.18, 0.16, C.dark);
  b.B(0, 0.34, 1.36, W * 0.96, 0.18, 0.14, C.dark);
  b.B(-W * 0.34, 0.5, -1.34, 0.26, 0.16, 0.06, C.light);
  b.B(W * 0.34, 0.5, -1.34, 0.26, 0.16, 0.06, C.light);
  b.B(-W * 0.34, 0.52, 1.34, 0.24, 0.14, 0.06, C.tail);
  b.B(W * 0.34, 0.52, 1.34, 0.24, 0.14, 0.06, C.tail);
  for (const z of [-0.82, 0.82]) for (const sx of [-1, 1]) {
    b.CylX(sx * (W * 0.5 - 0.02), 0.28, z, 0.28, 0.2, C.tire);
    b.CylX(sx * (W * 0.5 + 0.05), 0.28, z, 0.15, 0.08, C.rim);
  }
}

/** 出租车：轿车 + 顶灯 + 车头涂装条 */
function taxi(b) {
  sedan(b);
  // 顶灯（黄底）
  b.B(0, 1.42, 0.1, 0.5, 0.18, 0.22, C.accent);
  // 车头/车身腰线（黄色条）
  b.B(0, 0.72, 0.02, 1.52, 0.1, 3.2, C.accent);
}

/** 大客车 / 公交：长方体高车身 + 大面积侧窗 + 车顶设备 */
function bus(b) {
  const W = 1.7, L = 5.2, H = 2.5;
  // 车身主体（圆角感用上下两段叠出来）
  b.B(0, 0.55, 0, W, 0.75, L, C.body);
  b.B(0, 1.42, 0.05, W, 1.15, L - 0.1, C.body);
  // 车顶
  b.B(0, 2.05, 0.1, W * 0.94, 0.18, L - 0.5, C.body);
  // 车顶空调箱
  b.B(0, 2.22, 0.9, W * 0.62, 0.22, 1.5, C.dark);
  b.B(0, 2.22, -1.0, W * 0.5, 0.18, 0.9, C.dark);
  // 侧窗（长条连续窗）
  b.B(-W * 0.5, 1.55, 0.1, 0.05, 0.64, L - 1.4, C.glass);
  b.B(W * 0.5, 1.55, 0.1, 0.05, 0.64, L - 1.4, C.glass);
  // 前挡风（大面积竖直）
  b.B(0, 1.58, -L / 2 + 0.06, W * 0.84, 0.72, 0.08, C.glass);
  // 后窗
  b.B(0, 1.6, L / 2 - 0.06, W * 0.8, 0.62, 0.08, C.glass);
  // 前脸：大灯 + 格栅 + 保险杠
  b.B(0, 0.62, -L / 2 - 0.02, W * 0.98, 0.3, 0.14, C.dark);
  b.B(-W * 0.34, 0.86, -L / 2 - 0.04, 0.34, 0.18, 0.08, C.light);
  b.B(W * 0.34, 0.86, -L / 2 - 0.04, 0.34, 0.18, 0.08, C.light);
  b.B(0, 0.98, -L / 2 - 0.03, W * 0.5, 0.2, 0.06, C.dark);
  // 尾灯
  b.B(-W * 0.36, 0.9, L / 2 + 0.04, 0.26, 0.3, 0.08, C.tail);
  b.B(W * 0.36, 0.9, L / 2 + 0.04, 0.26, 0.3, 0.08, C.tail);
  // 车门分缝（浅色竖条）
  for (const z of [-1.6, -0.5, 0.6, 1.7]) {
    b.B(-W * 0.5 - 0.02, 1.0, z, 0.03, 1.9, 0.05, C.dark);
    b.B(W * 0.5 + 0.02, 1.0, z, 0.03, 1.9, 0.05, C.dark);
  }
  // 六轮（前 1 轴 + 后 2 轴），比轿车大
  for (const z of [-1.7, 1.35, 2.05]) for (const sx of [-1, 1]) {
    b.CylX(sx * (W * 0.5 - 0.03), 0.44, z, 0.44, 0.24, C.tire);
    b.CylX(sx * (W * 0.5 + 0.06), 0.44, z, 0.22, 0.08, C.rim);
  }
  // 后视镜（大）
  b.B(-W * 0.6, 1.75, -L / 2 + 0.25, 0.2, 0.3, 0.12, C.body);
  b.B(W * 0.6, 1.75, -L / 2 + 0.25, 0.2, 0.3, 0.12, C.body);
}

/** 厢式货车：驾驶室 + 大货箱 + 6 轮 */
function boxTruck(b) {
  const W = 1.85;
  // 驾驶室（前面）
  b.B(0, 0.5, -1.9, W * 0.96, 0.6, 1.5, C.body);
  b.B(0, 1.4, -1.95, W * 0.9, 1.05, 1.35, C.body);
  // 驾驶室顶
  b.B(0, 1.98, -1.95, W * 0.86, 0.14, 1.25, C.body);
  // 前挡风
  b.B(0, 1.48, -2.64, W * 0.76, 0.56, 0.07, C.glass);
  // 驾驶室侧窗
  b.B(-W * 0.47, 1.48, -1.95, 0.05, 0.5, 1.05, C.glass);
  b.B(W * 0.47, 1.48, -1.95, 0.05, 0.5, 1.05, C.glass);
  // 前脸：格栅 + 大灯 + 保险杠
  b.B(0, 0.55, -2.68, W * 0.98, 0.28, 0.16, C.dark);
  b.B(-W * 0.34, 0.86, -2.66, 0.3, 0.18, 0.08, C.light);
  b.B(W * 0.34, 0.86, -2.66, 0.3, 0.18, 0.08, C.light);
  b.B(0, 1.02, -2.66, W * 0.44, 0.2, 0.06, C.dark);
  // 货箱（大长方体，比驾驶室高）
  b.B(0, 1.5, 0.75, W, 1.9, 3.9, C.box);
  // 货箱边框：只做四条竖棱 + 顶沿窄条（不包住货箱侧面，保证白色箱体可见）
  for (const sx of [-1, 1]) {
    for (const zz of [-1.18, 2.68]) b.B(sx * W * 0.5, 1.5, zz, 0.05, 1.92, 0.1, C.dark);
    b.B(sx * W * 0.5, 2.42, 0.75, 0.05, 0.1, 3.86, C.dark);
  }
  b.B(0, 2.44, 0.75, W, 0.06, 3.86, 0xcfd5dc);
  // 货箱尾门线条
  b.B(0, 1.5, 2.7, W * 0.9, 1.8, 0.05, C.box);
  b.B(0, 0.62, 0.6, W * 0.9, 0.2, 3.6, C.dark); // 底架
  // 尾灯
  b.B(-W * 0.4, 0.8, 2.72, 0.24, 0.2, 0.06, C.tail);
  b.B(W * 0.4, 0.8, 2.72, 0.24, 0.2, 0.06, C.tail);
  // 车轮：前 1 轴 + 后 2 轴
  for (const z of [-1.85, 1.25, 2.35]) for (const sx of [-1, 1]) {
    b.CylX(sx * (W * 0.5 - 0.03), 0.44, z, 0.44, 0.24, C.tire);
    b.CylX(sx * (W * 0.5 + 0.06), 0.44, z, 0.22, 0.08, C.rim);
  }
  // 后视镜
  b.B(-W * 0.58, 1.7, -2.5, 0.18, 0.26, 0.1, C.body);
  b.B(W * 0.58, 1.7, -2.5, 0.18, 0.26, 0.1, C.body);
}

/** 皮卡：驾驶室 + 敞开车斗 */
function pickup(b) {
  const W = 1.65;
  // 车头
  b.B(0, 0.42, -0.7, W, 0.42, 2.6, C.body);
  b.B(0, 0.62, -1.5, W * 0.96, 0.2, 1.0, C.body);   // 引擎盖
  // 驾驶室
  b.B(0, 1.12, -0.35, W * 0.94, 0.62, 1.5, C.body);
  b.B(0, 1.42, -0.35, W * 0.84, 0.1, 1.4, C.body);
  b.B(0, 1.08, -1.08, W * 0.8, 0.4, 0.06, C.glass);
  b.B(0, 1.08, 0.36, W * 0.78, 0.38, 0.06, C.glass);
  b.B(-W * 0.47, 1.06, -0.35, 0.05, 0.38, 1.2, C.glass);
  b.B(W * 0.47, 1.06, -0.35, 0.05, 0.38, 1.2, C.glass);
  // 车斗（后部敞开，带围栏）
  b.B(0, 0.62, 0.95, W, 0.1, 1.6, C.body);           // 斗底
  b.B(-W * 0.48, 0.78, 0.95, 0.08, 0.34, 1.6, C.body);
  b.B(W * 0.48, 0.78, 0.95, 0.08, 0.34, 1.6, C.body);
  b.B(0, 0.78, 1.72, W, 0.34, 0.08, C.body);
  // 保险杠
  b.B(0, 0.36, -1.98, W * 0.96, 0.18, 0.16, C.dark);
  b.B(0, 0.36, 1.96, W * 0.96, 0.18, 0.16, C.dark);
  // 灯
  b.B(-W * 0.34, 0.56, -1.95, 0.28, 0.18, 0.06, C.light);
  b.B(W * 0.34, 0.56, -1.95, 0.28, 0.18, 0.06, C.light);
  b.B(-W * 0.4, 0.6, 1.98, 0.22, 0.2, 0.06, C.tail);
  b.B(W * 0.4, 0.6, 1.98, 0.22, 0.2, 0.06, C.tail);
  // 轮子（大）
  for (const z of [-1.2, 1.25]) for (const sx of [-1, 1]) {
    b.CylX(sx * (W * 0.5 - 0.02), 0.36, z, 0.36, 0.22, C.tire);
    b.CylX(sx * (W * 0.5 + 0.06), 0.36, z, 0.18, 0.08, C.rim);
  }
}

/** 面包车/小型厢货（Van）：高顶 + 侧滑门线 */
function van(b) {
  const W = 1.6, L = 4.2;
  b.B(0, 0.5, 0, W, 0.7, L, C.body);
  b.B(0, 1.5, 0.2, W * 0.96, 1.3, L - 0.9, C.body);
  b.B(0, 2.15, 0.25, W * 0.88, 0.12, L - 1.2, C.body);
  // 前挡风（倾斜的前脸）
  b.B(0, 1.5, -L / 2 + 0.55, W * 0.82, 0.8, 0.1, C.glass);
  b.B(0, 1.5, L / 2 - 0.16, W * 0.76, 0.7, 0.08, C.glass);
  // 侧窗（前 2 张 + 后封闭）
  b.B(-W * 0.49, 1.6, -1.08, 0.05, 0.62, 1.0, C.glass);
  b.B(W * 0.49, 1.6, -1.08, 0.05, 0.62, 1.0, C.glass);
  // 侧滑门缝
  b.B(-W * 0.5, 1.15, 0.5, 0.03, 1.9, 0.06, C.dark);
  b.B(W * 0.5, 1.15, 0.5, 0.03, 1.9, 0.06, C.dark);
  // 前脸
  b.B(0, 0.6, -L / 2 - 0.02, W * 0.98, 0.26, 0.14, C.dark);
  b.B(-W * 0.34, 0.92, -L / 2 - 0.03, 0.32, 0.18, 0.08, C.light);
  b.B(W * 0.34, 0.92, -L / 2 - 0.03, 0.32, 0.18, 0.08, C.light);
  b.B(0, 1.02, -L / 2 - 0.02, W * 0.5, 0.18, 0.06, C.dark);
  // 尾灯
  b.B(-W * 0.4, 0.95, L / 2 + 0.02, 0.22, 0.34, 0.08, C.tail);
  b.B(W * 0.4, 0.95, L / 2 + 0.02, 0.22, 0.34, 0.08, C.tail);
  // 轮子
  for (const z of [-1.35, 1.4]) for (const sx of [-1, 1]) {
    b.CylX(sx * (W * 0.5 - 0.02), 0.38, z, 0.38, 0.22, C.tire);
    b.CylX(sx * (W * 0.5 + 0.06), 0.38, z, 0.19, 0.08, C.rim);
  }
}

/** 轻卡/自卸车（Dump truck）：驾驶室 + 倾斜车斗 + 粗轮 */
function dumpTruck(b) {
  const W = 1.9;
  b.B(0, 0.52, -2.0, W * 0.96, 0.62, 1.5, C.body);
  b.B(0, 1.42, -2.05, W * 0.9, 1.05, 1.35, C.body);
  b.B(0, 2.0, -2.05, W * 0.86, 0.14, 1.25, C.body);
  b.B(0, 1.5, -2.74, W * 0.78, 0.56, 0.07, C.glass);
  b.B(-W * 0.47, 1.5, -2.05, 0.05, 0.5, 1.05, C.glass);
  b.B(W * 0.47, 1.5, -2.05, 0.05, 0.5, 1.05, C.glass);
  b.B(0, 0.56, -2.78, W * 0.98, 0.28, 0.16, C.dark);
  b.B(-W * 0.34, 0.88, -2.76, 0.3, 0.18, 0.08, C.light);
  b.B(W * 0.34, 0.88, -2.76, 0.3, 0.18, 0.08, C.light);
  // 自卸车斗（带厚边框，略呈梯形：用两层盒叠）
  b.B(0, 1.35, 0.8, W, 1.55, 3.7, C.box);
  b.B(0, 2.18, 0.8, W * 0.9, 0.14, 3.4, C.dark);   // 斗口边框
  // 车斗加强筋
  for (const z of [-0.4, 0.8, 2.0]) {
    b.B(-W * 0.5, 1.35, z, 0.05, 1.5, 0.12, C.dark);
    b.B(W * 0.5, 1.35, z, 0.05, 1.5, 0.12, C.dark);
  }
  // 底盘
  b.B(0, 0.55, 0.7, W * 0.86, 0.22, 3.5, C.dark);
  // 尾灯
  b.B(-W * 0.4, 0.72, 2.68, 0.26, 0.2, 0.06, C.tail);
  b.B(W * 0.4, 0.72, 2.68, 0.26, 0.2, 0.06, C.tail);
  // 6 轮大轮
  for (const z of [-1.95, 1.2, 2.3]) for (const sx of [-1, 1]) {
    b.CylX(sx * (W * 0.5 - 0.03), 0.5, z, 0.5, 0.28, C.tire);
    b.CylX(sx * (W * 0.5 + 0.07), 0.5, z, 0.25, 0.09, C.rim);
  }
  b.B(-W * 0.58, 1.75, -2.6, 0.18, 0.26, 0.1, C.body);
  b.B(W * 0.58, 1.75, -2.6, 0.18, 0.26, 0.1, C.body);
}

/** 火车（客运列车头/车厢）：长车身 + 多窗 + 车头灯 */
function train(b) {
  const W = 1.55, L = 6.0;
  b.B(0, 0.7, 0, W, 1.2, L, C.body);
  b.B(0, 1.42, 0.1, W * 0.92, 0.28, L - 0.6, C.body);
  b.B(0, 2.05, 0.6, W * 0.7, 0.26, 2.2, C.dark);     // 顶部设备
  // 车头圆头（半圆柱）
  b.CylX(0, 1.2, -L / 2 + 0.1, 0.72, W * 0.9, C.body);
  // 侧窗连续
  b.B(-W * 0.5, 1.42, 0.2, 0.05, 0.46, L - 1.6, C.glass);
  b.B(W * 0.5, 1.42, 0.2, 0.05, 0.46, L - 1.6, C.glass);
  // 车头灯（两只）
  b.B(-W * 0.3, 1.1, -L / 2 - 0.3, 0.3, 0.24, 0.1, C.light);
  b.B(W * 0.3, 1.1, -L / 2 - 0.3, 0.3, 0.24, 0.1, C.light);
  // 车头窗
  b.B(0, 1.5, -L / 2 - 0.28, W * 0.62, 0.5, 0.08, C.glass);
  // 转向架（底下两组）
  for (const z of [-1.9, 1.9]) {
    b.B(0, 0.34, z, W * 0.8, 0.4, 1.6, C.dark);
    for (const sx of [-1, 1]) for (const dz of [-0.45, 0.45]) {
      b.CylX(sx * (W * 0.42), 0.34, z + dz, 0.34, 0.16, C.tire);
    }
  }
}

/** 地铁（轨道列车）：流线型、更圆润、窗更多 */
function subway(b) {
  const W = 1.5, L = 5.6;
  b.B(0, 0.7, 0, W, 1.25, L, C.body);
  b.B(0, 1.45, 0, W * 0.9, 0.3, L - 0.4, C.body);
  // 车头：椭圆/锥形鼻
  b.CylX(0, 1.15, -L / 2, 0.75, W * 0.86, C.body);
  // 侧窗（连续高窗带）
  b.B(-W * 0.5, 1.45, 0.2, 0.05, 0.52, L - 1.4, C.glass);
  b.B(W * 0.5, 1.45, 0.2, 0.05, 0.52, L - 1.4, C.glass);
  // 车头窗（斜）
  b.B(0, 1.55, -L / 2 - 0.16, W * 0.66, 0.46, 0.08, C.glass);
  // 车头灯带
  b.B(0, 0.86, -L / 2 - 0.22, W * 0.5, 0.12, 0.08, C.light);
  // 尾部
  b.B(0, 0.95, L / 2 + 0.02, W * 0.8, 0.2, 0.06, C.tail);
  // 转向架
  for (const z of [-1.7, 1.7]) {
    b.B(0, 0.36, z, W * 0.8, 0.38, 1.5, C.dark);
    for (const sx of [-1, 1]) for (const dz of [-0.42, 0.42]) {
      b.CylX(sx * (W * 0.42), 0.32, z + dz, 0.32, 0.16, C.tire);
    }
  }
}

/** 轮船（客轮/游船）：船体 + 上层建筑 + 桅杆 */
function ship(b) {
  const L = 5.4, W = 1.7;
  // 船体（吃水线处收窄：用两层）
  b.B(0, 0.22, 0, W, 0.34, L, C.body);
  b.B(0, 0.1, 0, W * 0.86, 0.26, L * 0.96, C.dark);
  // 船头（尖）
  b.P(0, 0.3, -L / 2 - 0.3, W * 0.9, 0.5, 0.9, C.body);
  // 甲板
  b.B(0, 0.44, 0.2, W * 0.86, 0.06, L * 0.8, 0xe4e9ee);
  // 上层建筑两层
  b.B(0, 0.86, 0.25, W * 0.74, 0.8, L * 0.54, 0xffffff);
  b.B(0, 1.46, 0.55, W * 0.62, 0.42, L * 0.3, 0xffffff);
  // 窗带
  b.B(-W * 0.38, 0.95, 0.25, 0.05, 0.36, L * 0.5, C.glass);
  b.B(W * 0.38, 0.95, 0.25, 0.05, 0.36, L * 0.5, C.glass);
  b.B(0, 1.48, -L * 0.12, W * 0.56, 0.22, 0.06, C.glass);
  // 烟囱
  b.CylY(0, 1.86, 0.5, 0.26, 0.7, C.dark);
  // 桅杆
  b.CylY(0, 2.1, -0.9, 0.06, 1.4, C.dark);
}

/** 货轮：船体 + 集装箱堆 + 舰桥 */
function cargoShip(b) {
  const L = 5.8, W = 1.8;
  b.B(0, 0.22, 0, W, 0.36, L, C.body);
  b.B(0, 0.1, 0, W * 0.86, 0.26, L * 0.96, C.dark);
  b.P(0, 0.3, -L / 2 - 0.3, W * 0.9, 0.5, 0.9, C.body);
  // 集装箱堆（多层多色块，白模里用不同明度区分）
  const cols = [0xd9d2c4, 0xb9c6d4, 0xd8bfae, 0xc4d2c2];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) for (let k = 0; k < 2; k++) {
    b.B((j - 0.5) * W * 0.62, 0.66 + i * 0.42, -0.8 + k * 1.1, W * 0.56, 0.38, 0.95, cols[(i + j + k) % 4]);
  }
  // 舰桥（后部）
  b.B(0, 1.0, L * 0.34, W * 0.74, 1.1, 0.9, 0xffffff);
  b.B(0, 1.62, L * 0.34, W * 0.66, 0.34, 0.7, 0xffffff);
  b.B(0, 1.62, L * 0.34 - 0.36, W * 0.56, 0.2, 0.06, C.glass);
  b.CylY(0, 2.1, L * 0.34, 0.24, 0.8, C.dark);
}

/** 飞机：机身 + 机翼 + 尾翼 + 引擎 + 起落架 */
function plane(b) {
  const L = 6.2, W = 1.5;
  // 机身（圆柱形，用两个圆柱叠加）
  b.CylY(0, 1.25, 0, 0.9, W, C.body); // 占位：竖圆柱不对，改用盒+锥
  // 机身主体：横置圆柱（沿 z）
  b.parts.push({ g: G_CYL, x: 0, y: 1.3, z: 0, w: W * 0.52, h: L, d: W * 0.52, col: C.body, rotX: Math.PI / 2 });
  // 机头锥
  b.P(0, 1.3, -L / 2 - 0.4, W * 0.52, 0.9, W * 0.52, C.body);
  b.parts[b.parts.length - 1].rotX = -Math.PI / 2;
  // 机翼（横跨左右）
  b.B(0, 1.25, 0.1, W * 4.6, 0.14, 1.2, 0xffffff);
  // 尾翼
  b.B(0, 1.25, L / 2 - 0.6, W * 1.6, 0.1, 0.6, 0xffffff);
  b.B(0, 1.85, L / 2 - 0.7, 0.1, 1.0, 0.7, 0xffffff);
  // 驾驶舱窗
  b.B(0, 1.62, -L / 2 + 0.15, W * 0.34, 0.22, 0.2, C.glass);
  // 舷窗（一排小点）
  for (let k = -3; k <= 3; k++) {
    b.B(W * 0.26, 1.42, k * 0.6, 0.03, 0.1, 0.1, C.glass);
    b.B(-W * 0.26, 1.42, k * 0.6, 0.03, 0.1, 0.1, C.glass);
  }
  // 引擎（机翼下两个）
  b.CylX(-W * 1.15, 1.0, 0.5, 0.26, 0.8, C.dark);
  b.CylX(W * 1.15, 1.0, 0.5, 0.26, 0.8, C.dark);
  // 起落架
  b.CylY(0, 0.6, -0.6, 0.08, 0.8, C.dark);
  b.CylY(-W * 0.7, 0.6, 0.3, 0.08, 0.8, C.dark);
  b.CylY(W * 0.7, 0.6, 0.3, 0.08, 0.8, C.dark);
}

/** 救护车：厢式车身 + 红色十字/灯条（白车身 + 警示灯，车顶蓝色警灯） */
function ambulance(b) {
  const W = 1.8, L = 4.0, H = 2.0;
  b.B(0, 0.5, 0, W, 0.7, L, C.body);
  b.B(0, 1.5, 0.15, W * 0.96, 1.25, L - 0.7, C.body);
  b.B(0, 2.16, 0.2, W * 0.86, 0.12, L - 1.1, C.box);
  b.B(0, 1.52, -L / 2 + 0.5, W * 0.8, 0.78, 0.1, C.glass);
  b.B(0, 1.42, L / 2 - 0.08, W * 0.74, 0.7, 0.06, C.glass);
  b.B(-W * 0.49, 1.55, -1.0, 0.05, 0.56, 1.1, C.glass);
  b.B(W * 0.49, 1.55, -1.0, 0.05, 0.56, 1.1, C.glass);
  // 红色腰线 + 十字
  b.B(0, 0.98, 0.1, W * 1.0, 0.2, L - 0.4, C.tail);
  b.B(0, 1.55, 0.6, 0.5, 0.16, 0.14, C.tail);
  b.B(0, 1.55, 0.6, 0.16, 0.62, 0.14, C.tail);
  // 车顶警灯（蓝）
  b.B(0, 2.32, -0.5, 0.7, 0.16, 0.2, 0x3b82f6);
  b.B(0, 2.32, 0.1, 0.7, 0.16, 0.2, C.tail);
  // 前脸
  b.B(0, 0.6, -L / 2 - 0.02, W * 0.98, 0.26, 0.14, C.dark);
  b.B(-W * 0.34, 0.92, -L / 2 - 0.03, 0.32, 0.18, 0.08, C.light);
  b.B(W * 0.34, 0.92, -L / 2 - 0.03, 0.32, 0.18, 0.08, C.light);
  b.B(-W * 0.4, 0.95, L / 2 + 0.02, 0.22, 0.34, 0.08, C.tail);
  b.B(W * 0.4, 0.95, L / 2 + 0.02, 0.22, 0.34, 0.08, C.tail);
  for (const z of [-1.25, 1.3]) for (const sx of [-1, 1]) {
    b.CylX(sx * (W * 0.5 - 0.02), 0.38, z, 0.38, 0.22, C.tire);
    b.CylX(sx * (W * 0.5 + 0.06), 0.38, z, 0.19, 0.08, C.rim);
  }
}

/** 消防车：大红色车身 + 器材厢 + 车顶云梯/警灯 */
function firetruck(b) {
  const W = 2.1, L = 5.4;
  b.B(0, 0.62, -1.9, W * 0.96, 0.62, 1.8, C.body);
  b.B(0, 1.52, -1.95, W * 0.92, 1.1, 1.65, C.body);
  b.B(0, 2.14, -1.95, W * 0.86, 0.14, 1.55, C.body);
  b.B(0, 1.58, -2.85, W * 0.78, 0.58, 0.08, C.glass);
  b.B(-W * 0.47, 1.56, -1.95, 0.05, 0.52, 1.3, C.glass);
  b.B(W * 0.47, 1.56, -1.95, 0.05, 0.52, 1.3, C.glass);
  // 器材厢
  b.B(0, 1.52, 0.95, W, 1.85, 3.3, C.box);
  for (let k = 0; k < 5; k++) b.B(0, 1.45, -0.3 + k * 0.64, W * 1.01, 1.55, 0.06, C.dark);
  b.B(0, 2.5, 0.95, W * 0.94, 0.12, 3.2, C.dark);
  // 车顶云梯
  b.B(0, 2.74, 0.9, 0.5, 0.16, 4.6, C.light);
  b.B(0, 2.9, 2.9, 0.42, 0.3, 0.3, C.dark);
  // 警灯
  b.B(-W * 0.28, 2.28, -2.0, 0.44, 0.2, 0.26, 0xef4444);
  b.B(W * 0.28, 2.28, -2.0, 0.44, 0.2, 0.26, 0x3b82f6);
  // 前脸
  b.B(0, 0.62, -2.9, W * 0.98, 0.3, 0.16, C.dark);
  b.B(-W * 0.34, 0.94, -2.88, 0.34, 0.2, 0.08, C.light);
  b.B(W * 0.34, 0.94, -2.88, 0.34, 0.2, 0.08, C.light);
  b.B(-W * 0.4, 0.95, 2.66, 0.24, 0.26, 0.06, C.tail);
  b.B(W * 0.4, 0.95, 2.66, 0.24, 0.26, 0.06, C.tail);
  for (const z of [-2.0, 1.15, 2.25]) for (const sx of [-1, 1]) {
    b.CylX(sx * (W * 0.5 - 0.03), 0.48, z, 0.48, 0.26, C.tire);
    b.CylX(sx * (W * 0.5 + 0.07), 0.48, z, 0.24, 0.09, C.rim);
  }
}

/** 垃圾清运车：绿色车身 + 后置压缩料斗 */
function garbageTruck(b) {
  const W = 2.05, L = 5.2;
  b.B(0, 0.6, -1.8, W * 0.96, 0.66, 1.7, C.body);
  b.B(0, 1.5, -1.85, W * 0.92, 1.12, 1.55, C.body);
  b.B(0, 2.12, -1.85, W * 0.86, 0.14, 1.45, C.body);
  b.B(0, 1.56, -2.66, W * 0.78, 0.58, 0.08, C.glass);
  b.B(-W * 0.47, 1.54, -1.85, 0.05, 0.52, 1.2, C.glass);
  b.B(W * 0.47, 1.54, -1.85, 0.05, 0.52, 1.2, C.glass);
  // 压缩料斗（后部）
  b.B(0, 1.62, 0.95, W, 1.95, 3.0, C.box);
  b.B(0, 2.5, 0.95, W * 0.94, 0.12, 2.9, C.dark);
  // 后部装填口（斜面）
  b.B(0, 1.35, 2.62, W * 0.92, 1.2, 0.5, C.dark);
  b.B(0, 2.05, 2.45, W * 0.86, 0.24, 0.6, C.body);
  // 车顶料斗口
  b.B(0, 2.56, 0.45, W * 0.5, 0.16, 0.9, C.dark);
  // 反光条
  b.B(0, 0.86, 0.9, W * 1.0, 0.14, 2.8, C.accent);
  // 前脸
  b.B(0, 0.58, -2.66, W * 0.98, 0.3, 0.16, C.dark);
  b.B(-W * 0.34, 0.9, -2.64, 0.32, 0.2, 0.08, C.light);
  b.B(W * 0.34, 0.9, -2.64, 0.32, 0.2, 0.08, C.light);
  b.B(-W * 0.4, 0.86, 2.86, 0.24, 0.24, 0.06, C.tail);
  b.B(W * 0.4, 0.86, 2.86, 0.24, 0.24, 0.06, C.tail);
  for (const z of [-1.85, 1.15, 2.2]) for (const sx of [-1, 1]) {
    b.CylX(sx * (W * 0.5 - 0.03), 0.46, z, 0.46, 0.26, C.tire);
    b.CylX(sx * (W * 0.5 + 0.07), 0.46, z, 0.23, 0.09, C.rim);
  }
}

/** 警车：轿车 + 车门色带 + 车顶警灯 */
function policeCar(b) {
  sedan(b);
  // 车身色带
  b.B(0, 0.7, 0.02, 1.54, 0.16, 3.2, 0xffffff);
  // 车顶警灯
  b.B(-0.22, 1.42, 0.1, 0.34, 0.16, 0.22, 0xef4444);
  b.B(0.22, 1.42, 0.1, 0.34, 0.16, 0.22, 0x3b82f6);
}

// ===========================================================================
// 导出：车型 → 建模函数，以及合并几何
// ===========================================================================
export const VEH_MODELS = {
  car: sedan,
  hatch: hatchback,
  taxi,
  pickup,
  van,
  bus,
  truck: boxTruck,
  dumpTruck,
  train,
  subway,
  ship,
  cargoShip,
  plane,
  ambulance,
  firetruck,
  garbageTruck,
  policeCar,
};

export const VEH_MODEL_KEYS = Object.keys(VEH_MODELS);

/** 合并部件为带顶点色的 BufferGeometry（非索引） */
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
  const e = new THREE.Euler();
  const v = new THREE.Vector3();
  const nm = new THREE.Matrix3();
  let off = 0;
  for (const { p, g } of prepared) {
    e.set(p.rotX || 0, p.rotY || 0, p.rotZ || 0);
    q.setFromEuler(e);
    m4.compose(v.set(p.x, p.y, p.z), q, new THREE.Vector3(p.w, p.h, p.d));
    nm.getNormalMatrix(m4);
    const gp = g.attributes.position, gn = g.attributes.normal;
    if (!gn) g.computeVertexNormals();
    const gn2 = g.attributes.normal;
    const cc = hexCol(p.col === undefined ? C.body : p.col);
    for (let i = 0; i < gp.count; i++) {
      v.fromBufferAttribute(gp, i).applyMatrix4(m4);
      pos[(off + i) * 3] = v.x; pos[(off + i) * 3 + 1] = v.y; pos[(off + i) * 3 + 2] = v.z;
      v.fromBufferAttribute(gn2, i).applyMatrix3(nm).normalize();
      nrm[(off + i) * 3] = v.x; nrm[(off + i) * 3 + 1] = v.y; nrm[(off + i) * 3 + 2] = v.z;
      col[(off + i) * 3] = cc[0]; col[(off + i) * 3 + 1] = cc[1]; col[(off + i) * 3 + 2] = cc[2];
    }
    off += gp.count;
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeBoundingSphere();
  return geo;
}

const CACHE = new Map();
/** 取某车型的合并几何（首次调用构建） */
export function getVehicleGeometry(kind) {
  if (CACHE.has(kind)) return CACHE.get(kind);
  const fn = VEH_MODELS[kind] || VEH_MODELS.car;
  const b = makeBuilder();
  fn(b);
  const g = mergeParts(b.parts);
  CACHE.set(kind, g);
  return g;
}

/** 车型模型在“本地单位”下的外廓尺寸（宽, 高, 长），供渲染层设置缩放与贴地 */
export function vehicleBounds(kind) {
  const g = getVehicleGeometry(kind);
  g.computeBoundingBox();
  const bb = g.boundingBox;
  return { w: bb.max.x - bb.min.x, h: bb.max.y - bb.min.y, l: bb.max.z - bb.min.z, minY: bb.min.y, maxY: bb.max.y };
}

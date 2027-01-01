// 路面几何生成（纯逻辑，输出凸多边形，不依赖 THREE / DOM）：
//   - 直行带：整格长条带；两端宽度按相邻同类格取平均 → 宽度渐变、无硬台阶
//   - 路口节点（拐角 / 丁字 / 十字）：圆角交叉口方块（四角小圆角）+ 各方向「路臂渐变段」
//     （从交叉口方块宽度平滑收窄到路臂宽度，s0 = half → s1 = HALF）
//   - 尽头格：半圆端头（圆头收口，不是方头）
//   - 路缘带（路肩）：条带两侧各一条略深细边，贴着路缘
//   - 高架桥面按高度级别抬高；四角高度按四个边界中点高度做线性平面插值（与纵坡连续对接）
//
// 坐标：世界坐标（x 向东、y 向上、z 向南）；格心 = ((x - GRID/2 + 0.5)*CELL, ...)。
import { GRID, CELL, ROAD_DEF, ELEV } from '../sim/constants.js';
import { KIND, cellSurfY, analyzeOverNet, overCellSurfY } from './roadmarks.js';
import { axisSurfY as _axisSurfY } from '../sim/overpass.js';

const HALF = CELL / 2;
export const ROAD_LIFT = 0.05;
const CURB_W = 0.20;     // 路缘带宽度
const CURB_DARK = 0.86;  // 路缘带压暗系数
const CURB_LIFT = 0.006; // 路缘带相对路面的微抬（避免 z-fighting）
const ARC_SEG = 5;       // 圆角 / 半圆端头分段数

export const cellCX = (x) => (x - GRID / 2 + 0.5) * CELL;
export const cellCZ = (y) => (y - GRID / 2 + 0.5) * CELL;

// 方向索引：0=N 1=E 2=S 3=W（与 roadMask 位一致）
const DIR_DX = [0, 1, 0, -1];
const DIR_DZ = [-1, 0, 1, 0];

/**
 * 生成整张路网的「路面」多边形：
 *   返回 [{ i, lvl, pts: [[x,y,z], ...], c: [r,g,b], curb?:true }]
 *   pts 为凸多边形顶点（按顺序），渲染端扇形三角化即可。
 */
export function buildRoadSurface(city, net, opts = {}) {
  const colorOf = opts.colorOf || (() => [0.6, 0.62, 0.65]);
  const lift = opts.lift !== undefined ? opts.lift : ROAD_LIFT;
  const prims = [];
  const road = city.road;

  const elevOf = (j) => (city.roadElev ? (city.roadElev[j] | 0) : 0);
  const yCenter = (i) => {
    const e = elevOf(i);
    if (e > 0) return (city.hgt ? (city.hgt[i] || 0) : 0) + e * ELEV.height;
    if (city.roadDeck && city.roadDeck[i] > -900) return city.roadDeck[i];
    return city.hgt ? (city.hgt[i] || 0) : 0;
  };
  /** 能否作为「同类直行带」与邻格在边界处缝接（笔画 / 轨道 / 隧道不参与） */
  const isBandCell = (j) => {
    if (j < 0 || j >= GRID * GRID) return false;
    if (!road[j] || city.roadStroke[j]) return false;
    const k = net.kind[j];
    return k === KIND.STRAIGHT || k === KIND.END;
  };
  /** 某格朝 (dx,dz) 方向边界处的路面顶面高度（抬升后）；无邻格 / 非道路取本格中心高度 */
  const edgeY = (i, x, y, dx, dz, y0) => {
    const nx = x + dx, ny = y + dz;
    if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) return y0 + lift;
    const j = ny * GRID + nx;
    if (!road[j]) return y0 + lift;
    return (y0 + cellSurfY(city, j)) * 0.5 + lift;
  };

  for (let q = 0; q < net.list.length; q++) {
    const i = net.list[q];
    const x = i % GRID, y = (i / GRID) | 0;
    const kind = net.kind[i];
    const lvl = net.disp[i] || net.lvl[i];
    const px = cellCX(x), pz = cellCZ(y);
    const eLv = elevOf(i);
    const y0 = yCenter(i);
    const yc = y0 + lift;
    const wOwn = net.w[i];
    const col0 = colorOf(i, lvl);
    const f = eLv > 0 ? (0.86 - 0.05 * (eLv - 1)) : 1;
    const col = [col0[0] * f, col0[1] * f, col0[2] * (eLv > 0 ? f - 0.02 : 1)];
    const curbCol = [col[0] * CURB_DARK, col[1] * CURB_DARK, col[2] * CURB_DARK];
    const add = (pts, c = col, curb = false) => prims.push({ i, lvl, pts, c, curb });

    if (kind === KIND.STRAIGHT || kind === KIND.END) {
      const axisX = net.axis[i] === 0;
      // 两端（-方向 / +方向）的边界高度与边界宽度
      const endInfo = (sgn) => {
        const dx = axisX ? sgn : 0, dz = axisX ? 0 : sgn;
        const yE = edgeY(i, x, y, dx, dz, y0);
        const nx = x + dx, ny = y + dz;
        let wEdge = wOwn;
        if (nx >= 0 && ny >= 0 && nx < GRID && ny < GRID) {
          const j = ny * GRID + nx;
          if (isBandCell(j)) wEdge = (wOwn + net.w[j]) / 2;
        }
        return { yE, wEdge };
      };
      const eN = endInfo(-1), eP = endInfo(1);
      // 沿轴的两端（-端 / +端），横向半宽
      const hN = eN.wEdge / 2, hP = eP.wEdge / 2;
      const P = (end, lat) => axisX
        ? [px + (end < 0 ? -HALF : HALF), (end < 0 ? eN.yE : eP.yE), pz + lat]
        : [px + lat, (end < 0 ? eN.yE : eP.yE), pz + (end < 0 ? -HALF : HALF)];
      if (kind === KIND.STRAIGHT) {
        add([P(-1, -hN), P(-1, hN), P(1, hP), P(1, -hP)]);
        // 路缘带（两侧）
        addCurbBand(eN, eP, -1);
        addCurbBand(eN, eP, 1);
      } else {
        // END：路臂方向 = 有路臂的一侧（net.armExists）；孤立单格默认朝 +（东/南）
        let armEnd = 1;
        if (net.armExists[i * 4 + 3] || net.armExists[i * 4 + 0]) armEnd = -1;
        if (!net.armExists[i * 4 + 3] && !net.armExists[i * 4 + 0] && !net.armExists[i * 4 + 1] && !net.armExists[i * 4 + 2]) armEnd = 1;
        const sgn = armEnd; // 路臂所在方向
        const hArm = (sgn > 0 ? hP : hN);
        const yArm = (sgn > 0 ? eP.yE : eN.yE);
        // 条带只铺到路臂边界一侧（格心 → 路臂边界），尽头侧留给半圆端头
        const cx2 = px + (axisX ? 1 : 0) * sgn * HALF;
        const cz2 = pz + (axisX ? 0 : 1) * sgn * HALF;
        const hC = wOwn / 2;
        // 条带：从中心到路臂边界，中心宽 = 本格宽，路臂侧宽 = hArm
        const strip = axisX
          ? [[px, yc, pz - hC], [px, yc, pz + hC], [cx2, yArm, cz2 + hArm], [cx2, yArm, cz2 - hArm]]
          : [[px - hC, yc, pz], [px + hC, yc, pz], [cx2 + hArm, yArm, cz2], [cx2 - hArm, yArm, cz2]];
        add(strip);
        // 半圆端头：圆心 = 格内「(HALF - R)」处（保证不出格），半径 R = wOwn/2
        const R = Math.min(hC, HALF - 0.05);
        const ccx = px - (axisX ? sgn : 0) * (HALF - R);
        const ccz = pz - (axisX ? 0 : sgn) * (HALF - R);
        const outX = -(axisX ? sgn : 0), outZ = -(axisX ? 0 : sgn);
        const latX = axisX ? 0 : 1, latZ = axisX ? 1 : 0;
        const cap = [];
        for (let s = 0; s <= ARC_SEG; s++) {
          const th = (s / ARC_SEG) * Math.PI; // 0..π
          const vx = ccx + outX * Math.cos(th) * R + latX * Math.sin(th) * R;
          const vz = ccz + outZ * Math.cos(th) * R + latZ * Math.sin(th) * R;
          cap.push([vx, yc, vz]);
        }
        add(cap);
        // 路缘带（条带两侧：从中心到路臂边界）
        curbStrip(px, pz, cx2, cz2, axisX, hC, hArm, yc, yArm, 1);
        curbStrip(px, pz, cx2, cz2, axisX, hC, hArm, yc, yArm, -1);
      }
      // 内部辅助：直行带两侧路缘带（从 -端 到 +端）
      function addCurbBand(eA, eB, side) {
        const h0 = eA.wEdge / 2, h1 = eB.wEdge / 2;
        if (h0 <= CURB_W * 0.6 && h1 <= CURB_W * 0.6) return;
        const l0 = Math.max(0, h0 - CURB_W), l1 = Math.max(0, h1 - CURB_W);
        const yA = eA.yE + CURB_LIFT, yB = eB.yE + CURB_LIFT;
        const q0 = axisX ? [px - HALF, yA, pz + side * h0] : [px + side * h0, yA, pz - HALF];
        const q1 = axisX ? [px - HALF, yA, pz + side * l0] : [px + side * l0, yA, pz - HALF];
        const q2 = axisX ? [px + HALF, yB, pz + side * h1] : [px + side * h1, yB, pz + HALF];
        const q3 = axisX ? [px + HALF, yB, pz + side * l1] : [px + side * l1, yB, pz + HALF];
        add([q0, q1, q3, q2], curbCol, true);
      }
      // 内部辅助：从 (x0,z0) 到 (x1,z1)（沿轴）的条带一侧路缘带
      function curbStrip(x0, z0, x1, z1, axisX2, h0, h1, yA, yB, side) {
        if (h0 <= CURB_W * 0.6 && h1 <= CURB_W * 0.6) return;
        const l0 = Math.max(0, h0 - CURB_W), l1 = Math.max(0, h1 - CURB_W);
        const yyA = yA + CURB_LIFT, yyB = yB + CURB_LIFT;
        const q0 = axisX2 ? [x0, yyA, z0 + side * h0] : [x0 + side * h0, yyA, z0];
        const q1 = axisX2 ? [x0, yyA, z0 + side * l0] : [x0 + side * l0, yyA, z0];
        const q2 = axisX2 ? [x1, yyB, z1 + side * h1] : [x1 + side * h1, yyB, z1];
        const q3 = axisX2 ? [x1, yyB, z1 + side * l1] : [x1 + side * l1, yyB, z1];
        add([q0, q1, q3, q2], curbCol, true);
      }
      continue;
    }

    if (kind === KIND.NODE) {
      const boxW = Math.min(CELL, net.boxW[i] || wOwn);
      const half = boxW / 2;
      // 四向边界高度（无路臂方向取中心高度）
      const arm = [0, 1, 2, 3].map((d) => {
        const has = net.armExists[i * 4 + d] === 1;
        const yE = has ? edgeY(i, x, y, DIR_DX[d], DIR_DZ[d], y0) : yc;
        return { has, yE, dx: DIR_DX[d], dz: DIR_DZ[d], w: net.armW[i * 4 + d] || wOwn };
      });
      const gx = (arm[1].yE - arm[3].yE) / (2 * HALF);
      const gz = (arm[2].yE - arm[0].yE) / (2 * HALF);
      const yPlane = (wx2, wz2) => yc + gx * (wx2 - px) + gz * (wz2 - pz);

      // ---- 交叉口方块：只有「两侧都没有路臂」的角才做内凹圆角（削掉直角）；有路臂的角保持直角 ----
      //   四角（顺时针）：NE(1,-1)=E(1)&N(0)、SE(1,1)=E&S(2)、SW(-1,1)=W(3)&S、NW(-1,-1)=W&N。
      const R = Math.min(1.0, half * 0.5);
      const outline = [];
      const cornerDef = [
        { sx: 1, sz: -1, a0: -Math.PI / 2, dA: 1, dB: 0 },  // NE
        { sx: 1, sz: 1, a0: 0, dA: 1, dB: 2 },              // SE
        { sx: -1, sz: 1, a0: Math.PI / 2, dA: 3, dB: 2 },   // SW
        { sx: -1, sz: -1, a0: Math.PI, dA: 3, dB: 0 },      // NW
      ];
      for (const cn of cornerDef) {
        const cornerX = px + cn.sx * half, cornerZ = pz + cn.sz * half;
        if (arm[cn.dA].has || arm[cn.dB].has) {
          // 至少一侧有路臂：保直角（弯道内侧/路口的凸角）
          outline.push([cornerX, yPlane(cornerX, cornerZ), cornerZ]);
          continue;
        }
        // 两侧都没路臂：把直角削成圆弧（弯道的内角 / 丁字路口空侧的圆角路缘）
        const ccx = px + cn.sx * (half - R), ccz = pz + cn.sz * (half - R);
        for (let s = 0; s <= ARC_SEG; s++) {
          const th = cn.a0 + (s / ARC_SEG) * (Math.PI / 2);
          const vx = ccx + Math.cos(th) * R, vz = ccz + Math.sin(th) * R;
          outline.push([vx, yPlane(vx, vz), vz]);
        }
      }
      // 以方块中心为扇心扇形三角化（outline 是顺时针一圈，中心在内部 → 每段与中心组成三角形）
      {
        const yC = yPlane(px, pz);
        for (let q2 = 0; q2 < outline.length; q2++) {
          const A = outline[q2], B = outline[(q2 + 1) % outline.length];
          add([A, B, [px, yC, pz]]);
        }
      }

      // ---- 路臂渐变段（平滑展宽/收窄）：从交叉口方块边缘宽 boxW 沿 smoothstep 曲线收窄到路臂宽 armW ----
      //   曲线过渡（而非直线梯形）→ 路口喇叭口更圆润自然。
      const FL_SEG = 4;
      for (let d = 0; d < 4; d++) {
        if (!arm[d].has) continue;
        const s0 = half, s1 = HALF;
        const { dx, dz, w: wA, yE } = arm[d];
        const h0 = half, h1 = wA / 2;
        const yA = yPlane(px + dx * s0, pz + dz * s0);
        if (s1 - s0 < 0.03) {
          // 方块铺满整格：直接铺到边界（宽度从 h0 直线过渡到 h1，用平滑曲线分段）
          if (Math.abs(h0 - h1) < 0.02) continue;
        }
        const pt = (s, lat, yy) => dx !== 0 ? [px + dx * s, yy, pz + lat] : [px + lat, yy, pz + dz * s];
        let prevL = null, prevR = null;
        for (let k = 0; k <= FL_SEG; k++) {
          const u = k / FL_SEG;
          const sm = u * u * (3 - 2 * u); // smoothstep：两端切线水平 → 与直行带/路口方块衔接无折角
          const s = s0 + (s1 - s0) * u;
          const h = h0 + (h1 - h0) * sm;
          const yy = yA + (yE - yA) * u;
          const L = pt(s, -h, yy), R2 = pt(s, h, yy);
          if (prevL) add([prevL, prevR, R2, L]);
          prevL = L; prevR = R2;
        }
      }
      // 路口内不画路缘带（保持交叉口开阔）
      continue;
    }
  }
  return prims;
}

/**
 * 笔画交叉口（经 `analyzeStrokeNet` 判定的交叉格）的「交叉口方块 + 四向渐变段」几何。
 *   crossCells：[{ cell, boxW, arms: [{ dx, dz, w, yFar }] }]
 *   opts：{ colorOf(i, lvl), lift, yCenterOf(i) }
 * 与整格路 NODE 路口同一套形状：方块四角「两侧都没有路臂」的角才削圆角；路臂从方块边缘宽 boxW
 * 沿 smoothstep 曲线收窄到路臂宽，铺到格边界（HALF）；抬升 lift 与 roadSurface 一致。
 * 返回 [{ i, lvl, pts, c }]（pts 为凸多边形顶点）。
 */
export function buildStrokeJunctions(city, crossCells, opts = {}) {
  const colorOf = opts.colorOf || (() => [0.6, 0.62, 0.65]);
  const lift = opts.lift !== undefined ? opts.lift : ROAD_LIFT;
  const out = [];
  if (!crossCells || !crossCells.length) return out;
  const FL_SEG = 4;
  for (const cc of crossCells) {
    const i = cc.cell;
    const x = i % GRID, y = (i / GRID) | 0;
    const px = cellCX(x), pz = cellCZ(y);
    const lvl = city.road[i] || 1;
    const col0 = colorOf(i, lvl);
    const y0 = opts.yCenterOf ? opts.yCenterOf(i) : (city.roadDeck && city.roadDeck[i] > -900 ? city.roadDeck[i] : (city.hgt ? (city.hgt[i] || 0) : 0));
    const yc = y0 + lift;
    const boxW = Math.min(CELL, cc.boxW || 4);
    const half = boxW / 2;
    // 四向：方向索引 0=N 1=E 2=S 3=W；远端高度 = 与邻格在边界处的高度（与整格路直行带同一公式：
    // (本格设计高程 + 邻格设计高程)/2 + lift），保证路臂末端与相邻笔画的带状路面高度无缝
    const arm = [0, 1, 2, 3].map((d) => {
      const a = (cc.arms || []).find((q) => q.dx === DIR_DX[d] && q.dz === DIR_DZ[d]);
      if (!a) return { has: false, w: 0, yFar: yc, dx: DIR_DX[d], dz: DIR_DZ[d] };
      const nx = x + DIR_DX[d], ny = y + DIR_DZ[d];
      let yFar = yc;
      if (nx >= 0 && ny >= 0 && nx < GRID && ny < GRID) {
        const j = ny * GRID + nx;
        if (city.road[j] && !city.roadStroke[j]) yFar = (y0 + cellSurfY(city, j)) * 0.5 + lift;
        else yFar = y0 + lift;
      }
      return { has: true, w: a.w, yFar, dx: DIR_DX[d], dz: DIR_DZ[d] };
    });
    const gx = (arm[1].yFar - arm[3].yFar) / (2 * HALF);
    const gz = (arm[2].yFar - arm[0].yFar) / (2 * HALF);
    const yPlane = (wx2, wz2) => yc + gx * (wx2 - px) + gz * (wz2 - pz);
    const add = (pts, c = col0, curb = false) => out.push({ i, lvl, pts, c, curb });

    // ---- 交叉口方块（无路臂的角削圆角）----
    const R = Math.min(1.0, half * 0.5);
    const cornerDef = [
      { sx: 1, sz: -1, a0: -Math.PI / 2, dA: 1, dB: 0 },  // NE
      { sx: 1, sz: 1, a0: 0, dA: 1, dB: 2 },              // SE
      { sx: -1, sz: 1, a0: Math.PI / 2, dA: 3, dB: 2 },   // SW
      { sx: -1, sz: -1, a0: Math.PI, dA: 3, dB: 0 },      // NW
    ];
    const outline = [];
    for (const cn of cornerDef) {
      const cornerX = px + cn.sx * half, cornerZ = pz + cn.sz * half;
      if (arm[cn.dA].has || arm[cn.dB].has) { outline.push([cornerX, yPlane(cornerX, cornerZ), cornerZ]); continue; }
      const ccx = px + cn.sx * (half - R), ccz = pz + cn.sz * (half - R);
      for (let s = 0; s <= ARC_SEG; s++) {
        const th = cn.a0 + (s / ARC_SEG) * (Math.PI / 2);
        const vx = ccx + Math.cos(th) * R, vz = ccz + Math.sin(th) * R;
        outline.push([vx, yPlane(vx, vz), vz]);
      }
    }
    {
      const yC = yPlane(px, pz);
      for (let q2 = 0; q2 < outline.length; q2++) {
        const A = outline[q2], B = outline[(q2 + 1) % outline.length];
        add([A, B, [px, yC, pz]]);
      }
    }

    // ---- 路臂渐变段（方块边缘 → 格边界，smoothstep 收窄）----
    for (let d = 0; d < 4; d++) {
      if (!arm[d].has) continue;
      const { dx, dz, w: wA, yFar } = arm[d];
      const s0 = half, s1 = HALF;
      const h0 = half, h1 = Math.min(half, wA / 2);
      const yA = yPlane(px + dx * s0, pz + dz * s0);
      if (s1 - s0 < 0.03) {
        if (Math.abs(h0 - h1) < 0.02) continue;
      }
      const pt = (s, lat, yy) => dx !== 0 ? [px + dx * s, yy, pz + lat] : [px + lat, yy, pz + dz * s];
      let prevL = null, prevR = null;
      for (let k = 0; k <= FL_SEG; k++) {
        const u = k / FL_SEG;
        const sm = u * u * (3 - 2 * u);
        const s = s0 + (s1 - s0) * u;
        const h = h0 + (h1 - h0) * sm;
        const yy = yA + (yFar - yA) * u;
        const L = pt(s, -h, yy), R2 = pt(s, h, yy);
        if (prevL) add([prevL, prevR, R2, L]);
        prevL = L; prevR = R2;
      }
    }
  }
  return out;
}

// ============================================================================
// 跨线桥面层（立体交叉的桥面）：与整格路网同一套「直行带 + 路缘带 + 宽度渐变」画法，
//   但只沿桥面轴、只按桥面层的高度与宽度，且不画路口（桥面不落地、不设红绿灯）。
//   overNet：analyzeOverNet() 的结果。
// ============================================================================
/**
 * 生成跨线桥面的路面多边形：
 *   返回 [{ i, lvl, pts: [[x,y,z],...], c: [r,g,b], curb?:true }]（凸多边形）
 */
export function buildOverSurface(city, opts = {}) {
  const colorOf = opts.colorOf || (() => [0.6, 0.62, 0.65]);
  const lift = opts.lift !== undefined ? opts.lift : ROAD_LIFT;
  const prims = [];
  if (!city.over) return prims;
  const net = opts.net || analyzeOverNet(city);
  const over = city.over;
  for (let q = 0; q < net.list.length; q++) {
    const i = net.list[q];
    const x = i % GRID, y = (i / GRID) | 0;
    const ax = net.axis[i]; // 0 = 沿 x，1 = 沿 z
    const px = cellCX(x), pz = cellCZ(y);
    const lvl = net.lvl[i];
    const wOwn = net.w[i];
    const y0 = net.y0[i];
    const eLv = city.overElev ? (city.overElev[i] | 0) : 1;
    const col0 = colorOf(i, lvl);
    const f = 0.86 - 0.05 * Math.max(0, eLv - 1);
    const col = [col0[0] * f, col0[1] * f, col0[2] * (f - 0.03)];
    const curbCol = [col[0] * CURB_DARK, col[1] * CURB_DARK, col[2] * CURB_DARK];
    const yc = y0 + lift;
    const add = (pts, c = col, curb = false) => prims.push({ i, lvl, pts, c, curb });

    // 两端信息：是否相连、边界宽度（取本格与相邻层的平均）、边界高度
    const endInfo = (s) => {
      const sgn = s === 0 ? -1 : 1;
      const linked = net.arm[i * 2 + s] === 1;
      let wEdge = wOwn, yEdge = yc;
      const nx = ax === 0 ? x + sgn : x, ny = ax === 1 ? y + sgn : y;
      if (nx >= 0 && ny >= 0 && nx < GRID && ny < GRID) {
        const j = ny * GRID + nx;
        if (linked) {
          wEdge = (wOwn + (net.armW[i * 2 + s] || wOwn)) / 2;
          yEdge = (y0 + _axisSurfY(city, j, ax)) * 0.5 + lift;
        }
      }
      // 不相连的一端：桥面在格边界略收窄，做成平头（桥头是悬挑的）
      return { wEdge: linked ? wEdge : wOwn, yEdge, linked };
    };
    const eN = endInfo(0), eP = endInfo(1);
    const hN = eN.wEdge / 2, hP = eP.wEdge / 2;
    const P = (s, lat) => ax === 0
      ? [px + (s < 0 ? -HALF : HALF), (s < 0 ? eN.yEdge : eP.yEdge), pz + lat]
      : [px + lat, (s < 0 ? eN.yEdge : eP.yEdge), pz + (s < 0 ? -HALF : HALF)];
    add([P(-1, -hN), P(-1, hN), P(1, hP), P(1, -hP)]);
    // 两侧路缘带
    for (const side of [-1, 1]) {
      const l0 = Math.max(0, hN - CURB_W), l1 = Math.max(0, hP - CURB_W);
      if (hN <= CURB_W * 0.6 && hP <= CURB_W * 0.6) continue;
      const yA = eN.yEdge + CURB_LIFT, yB = eP.yEdge + CURB_LIFT;
      const q0 = ax === 0 ? [px - HALF, yA, pz + side * hN] : [px + side * hN, yA, pz - HALF];
      const q1 = ax === 0 ? [px - HALF, yA, pz + side * l0] : [px + side * l0, yA, pz - HALF];
      const q2 = ax === 0 ? [px + HALF, yB, pz + side * hP] : [px + side * hP, yB, pz + HALF];
      const q3 = ax === 0 ? [px + HALF, yB, pz + side * l1] : [px + side * l1, yB, pz + HALF];
      add([q0, q1, q3, q2], curbCol, true);
    }
  }
  return prims;
}

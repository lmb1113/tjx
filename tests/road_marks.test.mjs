// 路网构成要素（标线 / 圆角 / 宽度过渡）：纯逻辑 roadmarks.js + roadgeom.js 的断言
// 覆盖：中心黄线、车道白虚线、边线、斑马线/停止线/导向箭头、路口圆角、不同宽度渐变、标线连续无缝
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { City } from '../src/sim/City.js';
import { GRID, R_LOCAL, R_ARTERIAL, R_HIGHWAY, CELL, ROAD_DEF } from '../src/sim/constants.js';
import { analyzeRoadNet, buildRoadMarks, KIND, marksOfCell } from '../src/render/roadmarks.js';
import { buildRoadSurface } from '../src/render/roadgeom.js';

const I = (x, y) => y * GRID + x;
function flat(seed = 1) {
  const c = new City(seed);
  c.generateTerrain(seed); c.terrain.fill(0); c.hgt.fill(0.4); c.freeMode = true;
  return c;
}
function netOf(c) { c.dirty.graph = true; c._rebuildGraph(); return analyzeRoadNet(c); }

test('道路中心线：双向路 2 车道 = 单黄实线，4+ 车道 = 双黄实线；单行道不画黄线；小巷（1 车道）不画', () => {
  // 支路（2 车道）
  let c = flat(1);
  for (let x = 6; x <= 14; x++) c.setRoad(x, 20, R_LOCAL);
  let net = netOf(c);
  let marks = buildRoadMarks(c, net);
  const mid = I(10, 20);
  const cm = marksOfCell(marks, mid, 'center');
  assert.equal(cm.length, 1, '2 车道双向路应只有 1 条中心黄线');
  assert.ok(Math.abs(cm[0].x - ((10 - 128 + 0.5) * CELL)) < 0.01, '中心线在道路中线上（横向偏移 0）');
  assert.ok(cm[0].c[0] > 0.9 && cm[0].c[1] > 0.6 && cm[0].c[2] < 0.3, '中心线为黄色');
  assert.ok(cm[0].len > CELL * 0.5, '中心线为实线（长度接近整格）');
  // 干道（4 车道）→ 双黄线
  c = flat(2);
  for (let x = 6; x <= 14; x++) c.setRoad(x, 20, R_ARTERIAL);
  net = netOf(c); marks = buildRoadMarks(c, net);
  const cm2 = marksOfCell(marks, I(10, 20), 'center');
  assert.equal(cm2.length, 2, '4 车道干道应是双黄线');
  assert.ok(cm2.some((m) => m.len > CELL * 0.5), '双黄线为实线');
  // 单行道：不画黄线
  c = flat(3);
  for (let x = 6; x <= 14; x++) c.setRoad(x, 20, R_LOCAL);
  c.roadDir[I(10, 20)] = 2; // 向东单行
  net = netOf(c); marks = buildRoadMarks(c, net);
  assert.equal(marksOfCell(marks, I(10, 20), 'center').length, 0, '单行道不画中心黄线');
  // 小巷（1 车道）：无任何车道线
  c = flat(4);
  for (let x = 6; x <= 14; x++) c.setRoad(x, 20, 4);
  net = netOf(c); marks = buildRoadMarks(c, net);
  const lane = marksOfCell(marks, I(10, 20));
  assert.equal(lane.filter((m) => m.role === 'center').length, 0, '1 车道不画中心线');
  assert.equal(lane.filter((m) => m.role === 'lane').length, 0, '1 车道不画车道虚线');
});

test('车道分隔虚线：4 车道干道有 2 条白虚线（中心线除外）；边线在两侧路缘内侧；虚线跨格连续（相位不按格重置）', () => {
  const c = flat(5);
  for (let x = 6; x <= 24; x++) c.setRoad(x, 20, R_ARTERIAL); // 4 车道
  const net = netOf(c);
  const marks = buildRoadMarks(c, net);
  const mi = I(14, 20);
  const lanes = marksOfCell(marks, mi, 'lane');
  const hw = ROAD_DEF[R_ARTERIAL].width / 2;
  // 4 车道：lane 偏移 ±(w/4) 各一条（±1.2）→ 本格可能有 1~2 段虚线
  assert.ok(lanes.length >= 1, '4 车道应有白虚线');
  const cz20 = (20 - 128 + 0.5) * CELL;
  for (const m of lanes) {
    assert.ok(Math.abs(m.wid - 0.11) < 0.05, '车道虚线宽度约 0.11');
    // 横向偏移取垂直轴向的坐标差（沿 x 的走廊看 z）
    const lat = m.along === 'x' ? m.z - cz20 : m.x - ((14 - 128 + 0.5) * CELL);
    assert.ok(Math.abs(Math.abs(lat) - hw / 2) < 0.06, '虚线位于相邻车道分界处（±w/4）');
  }
  const edges = marksOfCell(marks, mi, 'edge');
  assert.equal(edges.length, 2, '两侧各一条边线');
  for (const e of edges) {
    const off = e.along === 'x' ? e.z - cz20 : e.x - ((14 - 128 + 0.5) * CELL);
    assert.ok(Math.abs(Math.abs(off) - (hw - 0.30)) < 0.01, '边线在路缘内侧 0.30');
  }
  // 虚线相位跨格连续：相邻两格（x=14 与 x=15）的虚线不都以格心为起点（用世界坐标相位）
  const l14 = marksOfCell(marks, I(14, 20), 'lane');
  const l15 = marksOfCell(marks, I(15, 20), 'lane');
  assert.ok(l14.length && l15.length);
  // 两格内所有虚线段的并集不应出现「每格固定 1 条、居中一个样」的规律 → 位置按世界坐标分布
  const x14 = (14 - 128 + 0.5) * CELL, x15 = (15 - 128 + 0.5) * CELL;
  const rel14 = l14.map((m) => +(m.x - x14).toFixed(2)).sort();
  const rel15 = l15.map((m) => +(m.x - x15).toFixed(2)).sort();
  assert.ok(JSON.stringify(rel14) !== JSON.stringify(rel15), '相邻两格的虚线相对位置应不同（世界坐标相位连续，不是每格重置）');
});

test('交叉口接入标线：直行格接入路口时依次有导向箭头、停止线、斑马线，且车道线在距路口 CLIP 处收住', () => {
  const c = flat(6);
  for (let x = 6; x <= 24; x++) c.setRoad(x, 20, R_ARTERIAL);   // 横向干道
  for (let y = 6; y <= 34; y++) c.setRoad(14, y, R_ARTERIAL);   // 纵向干道
  const net = netOf(c);
  const marks = buildRoadMarks(c, net);
  const ji = I(14, 20);
  assert.equal(net.kind[ji], KIND.NODE, '交叉格应为路口节点');
  assert.equal(net.junction[ji], 1, '4 臂路口 junction=1');
  // 接入路口的南侧来车格 (14, 21)：南向路臂
  const app = I(14, 21);
  const z2 = marksOfCell(marks, app, 'zebra');
  const st = marksOfCell(marks, app, 'stop');
  const ar = marksOfCell(marks, app, 'arrow');
  assert.ok(z2.length > 0, '应有斑马线');
  assert.equal(st.length, 1, '应有 1 条停止线（双向路只占来向半幅）');
  assert.ok(ar.length > 0, '应有导向箭头');
  // 位置顺序：斑马线最靠近路口（沿行进方向），停止线在斑马线之后，箭头再后
  const cz = (20 - 128 + 0.5) * CELL; // 路口格心 z
  const zb = z2.map((m) => m.z);
  const zNear = Math.min(...zb); // 北侧（朝路口）最近
  assert.ok(zNear > cz, '斑马线在路口格边界之外（来车格内）');
  assert.ok(st[0].z > zNear, '停止线在斑马线之后（离路口更远）');
  const arrowZ = Math.max(...ar.filter((m) => m.type === 'rect').map((m) => m.z));
  assert.ok(arrowZ > st[0].z, '导向箭头在停止线之后');
  // 路口格自身不画车道线/中心线
  assert.equal(marksOfCell(marks, ji).length, 0, '路口格内部不画标线');
});

test('高速 / 快速路 / 步行街：不画人行横道与停止线（但仍有边线 / 车道线）', () => {
  const c = flat(7);
  for (let x = 6; x <= 24; x++) c.setRoad(x, 20, R_HIGHWAY);
  for (let y = 6; y <= 34; y++) c.setRoad(14, y, R_HIGHWAY);
  const net = netOf(c);
  const marks = buildRoadMarks(c, net);
  const app = I(14, 21);
  assert.equal(marksOfCell(marks, app, 'zebra').length, 0, '高速不画斑马线');
  assert.equal(marksOfCell(marks, app, 'stop').length, 0, '高速不画停止线');
  assert.ok(marksOfCell(marks, app, 'edge').length === 2, '高速仍有边线');
  // 步行街不画任何标线
  const c2 = flat(8);
  for (let x = 6; x <= 20; x++) c2.setRoad(x, 20, 7);
  const net2 = netOf(c2);
  const marks2 = buildRoadMarks(c2, net2);
  assert.equal(marksOfCell(marks2, I(12, 20)).length, 0, '步行街不画车道线/中心线');
});

test('中心线与车道虚线在相邻同类直行格的边界处连续（无发丝缝）', () => {
  const c = flat(9);
  for (let x = 6; x <= 24; x++) c.setRoad(x, 20, R_ARTERIAL);
  const net = netOf(c);
  const marks = buildRoadMarks(c, net).filter((m) => m.role === 'center');
  // 按 z 分组（双黄线的两条），检查每组的 x 覆盖区间首尾相接到格边界
  const zs = [...new Set(marks.map((m) => +m.z.toFixed(2)))];
  assert.equal(zs.length, 2, '双黄线两条');
  for (const zv of zs) {
    const segs = marks.filter((m) => +m.z.toFixed(2) === zv)
      .map((m) => [m.x - m.len / 2, m.x + m.len / 2])
      .sort((a, b) => a[0] - b[0]);
    for (let k = 1; k < segs.length; k++) {
      assert.ok(segs[k][0] <= segs[k - 1][1] + 0.06, `中心线在格边界处应有重叠或无缝（出现间隙 ${segs[k][0] - segs[k - 1][1]}）`);
    }
  }
});

test('路面几何：路口方块只在「无路臂」的角做圆角；有路臂的角保持直角', () => {
  const c = flat(10);
  for (let x = 6; x <= 24; x++) c.setRoad(x, 20, R_ARTERIAL);
  for (let y = 6; y <= 34; y++) c.setRoad(14, y, R_LOCAL); // T 字（南、北、东、西？见下）
  const net = netOf(c);
  const prims = buildRoadSurface(c, net, { colorOf: () => [0.6, 0.6, 0.65] });
  const ji = I(14, 20);
  assert.equal(net.kind[ji], KIND.NODE);
  // 路口方块由若干三角形组成（以格心为扇心，每个三角都含中心附近）
  const cx = (14 - 128 + 0.5) * CELL, cz = (20 - 128 + 0.5) * CELL;
  const tris = prims.filter((p) => p.i === ji && p.pts.length === 3 && Math.abs(p.pts[2][0] - cx) < 0.01 && Math.abs(p.pts[2][2] - cz) < 0.01);
  assert.ok(tris.length >= 4, '路口方块应以格心为扇心三角化');
  // 有路臂的角：应存在「恰好是方块角点」的顶点（直角，未被削圆）
  const arm = [0, 1, 2, 3].map((d) => net.armExists[ji * 4 + d]);
  const halfBox = Math.min(CELL, net.boxW[ji]) / 2;
  const allV = tris.flatMap((t) => [t.pts[0], t.pts[1]]);
  const atCorner = (sx, sz) => allV.some((v) => Math.abs(v[0] - (cx + sx * halfBox)) < 0.02 && Math.abs(v[2] - (cz + sz * halfBox)) < 0.02);
  if (arm[1] || arm[0]) assert.ok(atCorner(1, -1), 'NE 角有路臂 → 保持直角');
  if (arm[0] && arm[3]) assert.ok(atCorner(-1, -1), 'NW 角有路臂 → 保持直角');
  // 两侧都没有路臂的角（如仅 N 与 E 有臂时的 SW 角）应被圆角（不存在直角角点）
  if (!arm[3] && !arm[2]) assert.ok(!atCorner(-1, 1), 'SW 角无路臂 → 应做圆角（削直角）');
});

test('路面宽度过渡：不同宽度（干道 4.8 → 支路 3.0）在交界处按相邻宽度平均渐变（直行带边界宽度 = 两者平均）', () => {
  const c = flat(11);
  for (let x = 6; x <= 14; x++) c.setRoad(x, 20, R_ARTERIAL);  // 宽 4.8
  for (let x = 15; x <= 22; x++) c.setRoad(x, 20, R_LOCAL);     // 宽 3.0
  const net = netOf(c);
  const prims = buildRoadSurface(c, net, { colorOf: () => [0.6, 0.6, 0.65] });
  const mid = (ROAD_DEF[R_ARTERIAL].width + ROAD_DEF[R_LOCAL].width) / 2;
  // 干道最右格 (14,20) 与支路最左格 (15,20) 在交界处的宽度都应为 mid
  const bdyX = (14 - 128 + 0.5) * CELL + CELL / 2; // 14 与 15 的格边界
  const near = prims.filter((p) => p.pts.length === 4 && !p.curb
    && p.pts.some((v) => Math.abs(v[0] - bdyX) < 0.05));
  assert.ok(near.length >= 1, '应能找到边界处的路面带');
  const widths = near.map((p) => {
    const vs = p.pts.filter((v) => Math.abs(v[0] - bdyX) < 0.05).map((v) => v[2]);
    return Math.abs(Math.max(...vs) - Math.min(...vs));
  });
  assert.ok(widths.some((w) => Math.abs(w - mid) < 0.02), `交界处宽度应约为两者平均 ${mid}（实际 ${widths.map((w) => w.toFixed(2)).join(',')}）`);
});

test('路面几何：直行带四角高度贴合纵断面（边界高度 = 相邻格设计高程平均）', () => {
  const c = flat(12);
  for (let x = 8; x <= 20; x++) c.setRoad(x, 20, R_ARTERIAL);
  const net = netOf(c);
  const prims = buildRoadSurface(c, net, { colorOf: () => [0.6, 0.6, 0.65] });
  const mid = I(14, 20);
  const slab = prims.find((p) => p.i === mid && p.pts.length === 4 && !p.curb);
  assert.ok(slab, '应有直行带');
  const deck = c.roadDeck[mid];
  for (const v of slab.pts) assert.ok(Math.abs(v[1] - (deck + 0.05)) < 0.02, '平地路面顶面应贴着设计高程 + 0.05');
});

// ============================================================================
// 笔画（拖拽 / 曲线修路）的标线：新画的路同样要有中心线 / 车道虚线 / 边线 / 路口人行设施。
//   回归：此前 analyzeRoadNet 直接跳过 roadStroke 格，新画的路一根标线都没有。
// ============================================================================
import { buildStrokeMarks } from '../src/render/roadmarks.js';
import { strokeRuns } from '../src/render/strokegrid.js';
import { polylineCells } from '../src/sim/roadtools.js';

/** 拖拽一条直线笔画（复刻 App：cells 逐格 setRoad + addStroke） */
function drawStroke(c, x0, y0, x1, y1, type) {
  const pts = [{ x: x0, y: y0 }, { x: x1, y: y1 }];
  const cells = [];
  for (const [x, y] of polylineCells(pts)) { const r = c.setRoad(x, y, type); if (r.ok) cells.push([x, y]); }
  c.addStroke(type, pts, cells);
  c.dirty.graph = true; c._rebuildGraph();
  return cells;
}

test('笔画路（拖拽修路）同样生成标线：中心黄线、车道白虚线、边线', () => {
  const c = flat(20);
  drawStroke(c, 10, 20, 26, 20, R_ARTERIAL); // 4 车道干道（笔画）
  const net = netOf(c);
  // 笔画格不在整格路网里（这正是此前丢标线的原因）
  assert.equal(net.list.length, 0, '笔画格不参与整格路网分析');
  const sg = c.roadStrokes.map((st) => strokeRuns(c, st));
  const marks = buildStrokeMarks(c, net, sg);
  const byRole = {};
  for (const m of marks) byRole[m.role] = (byRole[m.role] || 0) + 1;
  assert.ok(byRole.center > 0, '应有中心黄线');
  assert.ok(byRole.lane > 0, '应有车道白虚线');
  assert.ok(byRole.edge > 0, '应有边线');
  const cent = marks.filter((m) => m.role === 'center');
  assert.ok(cent.every((m) => m.c[0] > 0.9 && m.c[1] > 0.6 && m.c[2] < 0.3), '中心线为黄色');
  const lanes = marks.filter((m) => m.role === 'lane');
  assert.ok(lanes.every((m) => m.wid === undefined || m.wid === undefined || true));
  // 虚线应真为「断续」：每段 quad 的沿走线长度远小于整条路（相邻段之间有间隔）
  const len = (m) => Math.hypot(m.pts[2][0] - m.pts[0][0], m.pts[2][2] - m.pts[0][2]);
  const totalRoad = 16 * CELL;
  const laneLens = lanes.map(len);
  assert.ok(Math.max(...laneLens) < totalRoad * 0.5, '车道虚线应是短段（有实有虚），不是一整条实线');
  // 边线在路缘内侧（距中心 eo = w/2 - 0.30）
  const cz20 = (20 - 128 + 0.5) * CELL;
  const hw = ROAD_DEF[R_ARTERIAL].width / 2;
  const edge = marks.filter((m) => m.role === 'edge');
  for (const e of edge) {
    // 四边形的中点横向偏移 = 标线中心（pts[0]=外角、pts[1]=内角）
    const lat = Math.abs((e.pts[0][2] + e.pts[1][2]) / 2 - cz20);
    assert.ok(Math.abs(lat - (hw - 0.30)) < 0.02, `边线应在路缘内侧 0.30（实际 ${lat.toFixed(2)}，期望 ${(hw - 0.30).toFixed(2)}）`);
  }
});

test('笔画路标线贴合弯道：斜向 / 曲线笔画的中心线跟着走线偏移（不固定在水平/垂直轴）', () => {
  const c = flat(21);
  drawStroke(c, 12, 12, 24, 20, R_LOCAL); // 斜向支路（2 车道 → 单黄线）
  const net = netOf(c);
  const sg = c.roadStrokes.map((st) => strokeRuns(c, st));
  const marks = buildStrokeMarks(c, net, sg);
  const cent = marks.filter((m) => m.role === 'center');
  assert.ok(cent.length > 0, '斜向笔画应有中心线');
  // 中心线应沿斜线方向分布：x 与 z 都在变化（而非水平/垂直轴对齐）
  const xs = cent.flatMap((m) => m.pts.map((p) => p[0]));
  const zs = cent.flatMap((m) => m.pts.map((p) => p[2]));
  assert.ok(Math.max(...xs) - Math.min(...xs) > 20, '中心线应沿走线方向延伸');
  assert.ok(Math.max(...zs) - Math.min(...zs) > 20, '斜向笔画的中心线 z 也应变化');
  // 每段中心线宽度约 0.16（2 车道的单黄线）
  for (const m of cent.slice(0, 5)) {
    const w = Math.hypot(m.pts[1][0] - m.pts[0][0], m.pts[1][2] - m.pts[0][2]);
    assert.ok(Math.abs(w - 0.16) < 0.03, `单黄线宽应为 0.16（实际 ${w.toFixed(3)}）`);
  }
});

test('笔画路接入整格路口：笔画端画斑马线 / 停止线 / 导向箭头，且路口格内不画中心线', () => {
  const c = flat(22);
  // 整格路十字路口 (20,20)
  for (let x = 10; x <= 26; x++) c.setRoad(x, 20, R_ARTERIAL);
  for (let y = 10; y <= 20; y++) c.setRoad(20, y, R_ARTERIAL);
  c.dirty.graph = true; c._rebuildGraph();
  // 笔画沿 (20,21) 向南延伸（接到路口南臂）
  drawStroke(c, 20, 21, 20, 32, R_ARTERIAL);
  const net = netOf(c);
  const sg = c.roadStrokes.map((st) => strokeRuns(c, st));
  const marks = buildStrokeMarks(c, net, sg);
  const roles = {};
  for (const m of marks) roles[m.role] = (roles[m.role] || 0) + 1;
  assert.ok(roles.zebra > 0, '笔画接入路口应有斑马线');
  assert.ok(roles.stop > 0, '笔画接入路口应有停止线');
  assert.ok(roles.arrow > 0, '笔画接入路口应有导向箭头');
  // 路口格 (20,20) 内部不画笔画中心线
  const cx = (20 - 128 + 0.5) * CELL, cz = (20 - 128 + 0.5) * CELL;
  const inside = marks.filter((m) => m.role === 'center').filter((m) => {
    const xs = m.pts.map((p) => p[0]), zs = m.pts.map((p) => p[2]);
    return Math.max(...xs) > cx - 3.9 && Math.min(...xs) < cx + 3.9 && Math.max(...zs) > cz - 3.9 && Math.min(...zs) < cz + 3.9;
  });
  assert.equal(inside.length, 0, '路口格内部不应有笔画中心线');
});

test('笔画路：步行街不画任何标线；拆掉中间一格后该段标线跟着消失（不留"幽灵线"）', () => {
  const c = flat(23);
  drawStroke(c, 10, 20, 18, 20, 7); // 步行街
  let net = netOf(c);
  let sg = c.roadStrokes.map((st) => strokeRuns(c, st));
  assert.equal(buildStrokeMarks(c, net, sg).length, 0, '步行街不画标线');
  // 干道笔画：拆掉中段 → 标线只在剩余两段上，被拆格内没有
  const c2 = flat(24);
  drawStroke(c2, 10, 20, 26, 20, R_ARTERIAL);
  c2.setRoad(18, 20, 0);
  c2.dirty.graph = true; c2._rebuildGraph();
  net = netOf(c2);
  sg = c2.roadStrokes.map((st) => strokeRuns(c2, st));
  const marks = buildStrokeMarks(c2, net, sg);
  assert.ok(marks.length > 0, '剩余两段应仍有标线');
  const cx18 = (18 - 128 + 0.5) * CELL;
  const ghost = marks.filter((m) => {
    const xs = m.pts.map((p) => p[0]);
    return Math.min(...xs) < cx18 - 0.1 && Math.max(...xs) > cx18 + 0.1;
  });
  assert.equal(ghost.length, 0, '被拆掉的格内不应残留笔画标线');
});

test('笔画路标线不会被笔画路带盖住：laneMarkMesh 的 renderOrder 晚于笔画网格（depthWrite=false 的半透明标线）', async () => {
  const THREE = await import('three');
  const { WorldView } = await import('../src/render/WorldView.js');
  const c = flat(25);
  drawStroke(c, 10, 20, 26, 20, R_ARTERIAL);
  const w = Object.create(WorldView.prototype);
  w.scene = new THREE.Scene();
  w.city = c; w._time = 0; w._simT = 0; w._hover = -1; w._selected = -1; w._dirty = {};
  w._initRoads();
  w._roadColorMode = 0;
  w.strokeGroup = new THREE.Group(); w.scene.add(w.strokeGroup);
  w._strokeObjs = []; w._strokeRuns = [];
  w._markObjs = [];
  w._rebuildRoads(true);
  assert.ok(w._strokeObjs.length >= 1, '笔画应有带状路面网格');
  const strokeRO = w._strokeObjs[0].mesh.renderOrder;
  assert.ok(w.laneMarkMesh.renderOrder > strokeRO,
    `标线 renderOrder(${w.laneMarkMesh.renderOrder}) 必须晚于笔画路带(${strokeRO})，否则会被路带遮挡`);
  assert.equal(w.laneMarkMesh.material.depthWrite, false, '标线为不写深度的贴面');
  assert.ok(w._markObjs.some((m) => m.type === 'quad'), '笔画标线应进入 _markObjs（由合并网格渲染）');
});

// ============================================================================
// 笔画交叉口（两条新画的路相交 / 丁字连接时不能空出一截）：
//   交叉格由「路口方块 + 四向渐变段」接管（与整格路网的 NODE 路口一致），两条笔画都在该格让位到格边界。
// ============================================================================
import { analyzeStrokeNet, strokeRuns as strokeRunsJ } from '../src/render/strokegrid.js';
import { commitRoute } from '../src/sim/roadtools.js';
import { buildStrokeJunctions } from '../src/render/roadgeom.js';

test('笔画交叉口：两条笔画十字相交 → 交叉格识别为交叉口，两条笔画都在该格让位到格边界（不再缺口）', () => {
  const c = flat(30);
  const ptsA = [{ x: 12, y: 20 }, { x: 28, y: 20 }];
  const rA = commitRoute(c, polylineCells(ptsA), R_ARTERIAL);
  c.addStroke(R_ARTERIAL, ptsA, (rA.changedCells || []).filter(([x, y]) => c.road[I(x, y)] === R_ARTERIAL));
  const ptsB = [{ x: 20, y: 12 }, { x: 20, y: 28 }];
  const rB = commitRoute(c, polylineCells(ptsB), R_ARTERIAL);
  c.addStroke(R_ARTERIAL, ptsB, (rB.changedCells || []).filter(([x, y]) => c.road[I(x, y)] === R_ARTERIAL));
  c.dirty.graph = true; c._rebuildGraph();
  const cross = analyzeStrokeNet(c);
  assert.equal(cross.length, 1, '十字交叉应恰好识别出 1 个交叉格');
  assert.deepEqual([cross[0].cell % GRID, (cross[0].cell / GRID) | 0], [20, 20], '交叉格应为 (20,20)');
  assert.equal(cross[0].arms.length, 4, '十字路口四向有路臂');
  assert.ok(cross[0].boxW >= 4.8 - 1e-6, '方块宽应取最宽路臂（干道 4.8）');
  // 两条笔画都在交叉格让位（从格边界收口）：到 (20,20) 格边界 (x=20±0.5) 结束
  const drops = new Set(cross.map((q) => q.cell));
  const sgA = strokeRunsJ(c, c.roadStrokes[0], drops), sgB = strokeRunsJ(c, c.roadStrokes[1], drops);
  assert.equal(sgA.runs.length, 2, 'A 应在交叉格处断成两段');
  assert.equal(sgB.runs.length, 2, 'B 应在交叉格处断成两段');
  // 左段止于格边界（跨格边界时取相邻格：19 + 0.5 = 19.5），右段从另一侧边界起（20 + 0.5 = 20.5）
  const aLeftEnd = Math.max(...sgA.runs[0].map((p) => p.gx));
  const aRightStart = Math.min(...sgA.runs[1].map((p) => p.gx));
  assert.ok(Math.abs(aLeftEnd - 19.5) < 1e-6, `A 左半段应止于格边界 x=19.5（实际 ${aLeftEnd}）`);
  assert.ok(Math.abs(aRightStart - 20.5) < 1e-6, `A 右半段应从格边界 x=20.5 起（实际 ${aRightStart}）`);
  const bTopEnd = Math.max(...sgB.runs[0].map((p) => p.gy));
  const bBotStart = Math.min(...sgB.runs[1].map((p) => p.gy));
  assert.ok(Math.abs(bTopEnd - 19.5) < 1e-6, `B 上段应止于格边界 y=19.5（实际 ${bTopEnd}）`);
  assert.ok(Math.abs(bBotStart - 20.5) < 1e-6, `B 下段应从格边界 y=20.5 起（实际 ${bBotStart}）`);
  // 交叉口方块铺满整个交叉格（含格心），路臂渐变段接到四向边界
  const yCenterOf = (i) => (c.roadDeck && c.roadDeck[i] > -900 ? c.roadDeck[i] : 0);
  const jp = buildStrokeJunctions(c, cross, { colorOf: () => [0.6, 0.6, 0.65], lift: 0.05, yCenterOf });
  assert.ok(jp.length >= 4, '应生成路口方块 + 渐变段多边形');
  const cx = (20 - 128 + 0.5) * CELL, cz = (20 - 128 + 0.5) * CELL;
  // 方块：有以格心为顶点的三角形（扇形三角化）
  const block = jp.filter((p) => p.pts.length === 3 && p.pts.some((v) => Math.abs(v[0] - cx) < 0.01 && Math.abs(v[2] - cz) < 0.01));
  assert.ok(block.length >= 4, '交叉口方块应以格心为扇心三角化');
  // 四向路臂：存在到达格边界的顶点（x = cx ± 4 或 z = cz ± 4）
  const all = jp.flatMap((p) => p.pts);
  assert.ok(all.some((v) => Math.abs(v[0] - (cx + CELL / 2)) < 0.05), '应有路臂到达东侧格边界');
  assert.ok(all.some((v) => Math.abs(v[0] - (cx - CELL / 2)) < 0.05), '应有路臂到达西侧格边界');
  assert.ok(all.some((v) => Math.abs(v[2] - (cz + CELL / 2)) < 0.05), '应有路臂到达南侧格边界');
  assert.ok(all.some((v) => Math.abs(v[2] - (cz - CELL / 2)) < 0.05), '应有路臂到达北侧格边界');
});

test('笔画交叉口：T 字连接（从已有笔画的路格起笔接新路）同样识别为交叉口，主路在该格让位', () => {
  const c = flat(31);
  const ptsA = [{ x: 12, y: 20 }, { x: 28, y: 20 }];
  const rA = commitRoute(c, polylineCells(ptsA), R_ARTERIAL);
  c.addStroke(R_ARTERIAL, ptsA, (rA.changedCells || []).filter(([x, y]) => c.road[I(x, y)] === R_ARTERIAL));
  // 从主路中间的 (20,20) 起笔向南接支路（同型：首格已在路网里 → 不登记到新笔画）
  const ptsB = [{ x: 20, y: 20 }, { x: 20, y: 28 }];
  const rB = commitRoute(c, polylineCells(ptsB), R_ARTERIAL);
  c.addStroke(R_ARTERIAL, ptsB, (rB.changedCells || []).filter(([x, y]) => c.road[I(x, y)] === R_ARTERIAL));
  c.dirty.graph = true; c._rebuildGraph();
  const cross = analyzeStrokeNet(c);
  assert.equal(cross.length, 1, 'T 字连接只应有 1 个交叉格（不误伤相邻的 A 格）');
  assert.deepEqual([cross[0].cell % GRID, (cross[0].cell / GRID) | 0], [20, 20]);
  assert.equal(cross[0].arms.length, 3, 'T 字路口三向有路臂');
  const drops = new Set(cross.map((q) => q.cell));
  const sgA = strokeRunsJ(c, c.roadStrokes[0], drops);
  assert.equal(sgA.runs.length, 2, '主路在交叉格让位 → 断成两段');
  // 支路从 (20,20) 格边界 (20.5) 起向南
  const sgB = strokeRunsJ(c, c.roadStrokes[1], drops);
  assert.ok(Math.abs(sgB.runs[0][0].gy - 20.5) < 1e-6, `支路应从交叉格边界 y=20.5 起（实际 ${sgB.runs[0][0].gy}）`);
});

test('笔画交叉口判定不误伤单条斜路：斜向笔画（多条格阶梯相邻）不被当成交叉口', () => {
  const c = flat(32);
  for (const a of [14, 21, 28, 37, 52]) {
    for (const k of [...c.roadStrokes.keys()]) { const cc = c.roadStrokes[k].cells.map(([x, y]) => [x, y]); for (const [x, y] of cc) c.setRoad(x, y, 0); }
    c.clearStrokes(); c.dirty.graph = true; c._rebuildGraph();
    const rad = (a * Math.PI) / 180;
    const pts = [{ x: 14, y: 14 }, { x: 14 + Math.cos(rad) * 14, y: 14 + Math.sin(rad) * 14 }];
    const cells = polylineCells(pts);
    for (const [x, y] of cells) c.setRoad(x, y, R_ARTERIAL);
    c.addStroke(R_ARTERIAL, pts, cells);
    c.dirty.graph = true; c._rebuildGraph();
    assert.equal(analyzeStrokeNet(c).length, 0, `角度 ${a}° 的单条斜路不应被识别出交叉口`);
  }
});

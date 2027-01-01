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

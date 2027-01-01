// 路面 / 标线 合并网格构建器：把大量小矩形（路面带、圆角、斑马线、虚线、箭头）合并成
// 少量顶点色 BufferGeometry，减少 draw call 并支持逐顶点着色。
// 只依赖 THREE（用于构造 BufferGeometry），不触碰 DOM / WebGL。
import * as THREE from 'three';

/**
 * 动态数组构建器：
 *   - 推入顶点（位置 / 颜色 / 索引），最后 build() 生成 BufferGeometry
 *   - 通过 reset() 复用同一组数组，避免反复分配
 */
export class MeshBuilder {
  constructor(initial = 4096) {
    this.pos = new Float32Array(initial * 3);
    this.col = new Float32Array(initial * 3);
    this.idx = new Uint32Array(initial * 6);
    this.v = 0; // 顶点数
    this.i = 0; // 索引数
    this._cap = initial;
  }
  reset() { this.v = 0; this.i = 0; }
  _ensure(extraV, extraI) {
    if (this.v + extraV <= this._cap && this.i + extraI <= this._cap * 6) return;
    let cap = this._cap;
    while (cap < this.v + extraV || cap * 6 < this.i + extraI) cap *= 2;
    const pos = new Float32Array(cap * 3); pos.set(this.pos.subarray(0, this.v * 3));
    const col = new Float32Array(cap * 3); col.set(this.col.subarray(0, this.v * 3));
    const idx = new Uint32Array(cap * 6); idx.set(this.idx.subarray(0, this.i));
    this.pos = pos; this.col = col; this.idx = idx; this._cap = cap;
  }
  /** 推入一个顶点（位置 + 颜色） */
  vert(x, y, z, r, g, b) {
    this._ensure(1, 0);
    const o = this.v * 3;
    this.pos[o] = x; this.pos[o + 1] = y; this.pos[o + 2] = z;
    this.col[o] = r; this.col[o + 1] = g; this.col[o + 2] = b;
    return this.v++;
  }
  tri(a, b, c) {
    this._ensure(0, 3);
    const o = this.i;
    this.idx[o] = a; this.idx[o + 1] = b; this.idx[o + 2] = c;
    this.i += 3;
  }
  quad(a, b, c, d) { this.tri(a, b, c); this.tri(a, c, d); }

  /**
   * 推入一个带纵坡的水平矩形（顶面，法线朝上）：
   *   cx, cz：中心；alongLen：沿轴长度；latWid：横向宽度；axisX：是否沿 x 轴；
   *   yCenter：中心高度；slope：沿轴每单位长度的升高量（沿正方向）；
   *   r,g,b：颜色。
   */
  rectSlab(cx, cz, alongLen, latWid, axisX, yCenter, slope, r, g, b) {
    this._ensure(4, 6);
    const hl = alongLen / 2, hw = latWid / 2;
    const yA = yCenter - slope * hl, yB = yCenter + slope * hl;
    if (axisX) {
      // 沿 x；横向 z。顶点顺序保证 (b-a)×(c-a) 的 y 分量为正（法线朝上）
      const a = this.vert(cx - hl, yA, cz - hw, r, g, b);
      const b2 = this.vert(cx - hl, yA, cz + hw, r, g, b);
      const c = this.vert(cx + hl, yB, cz + hw, r, g, b);
      const d = this.vert(cx + hl, yB, cz - hw, r, g, b);
      this.quad(a, b2, c, d);
    } else {
      // 沿 z；横向 x
      const a = this.vert(cx - hw, yA, cz - hl, r, g, b);
      const b2 = this.vert(cx - hw, yB, cz + hl, r, g, b);
      const c = this.vert(cx + hw, yB, cz + hl, r, g, b);
      const d = this.vert(cx + hw, yA, cz - hl, r, g, b);
      this.quad(a, b2, c, d);
    }
  }

  /** 推入一个水平三角形（三个点均带高度）；自动修正绕序使法线朝上 */
  triFlat(p0, p1, p2, r, g, b) {
    const ny = (p1[2] - p0[2]) * (p2[0] - p0[0]) - (p1[0] - p0[0]) * (p2[2] - p0[2]);
    // ny 即 (b-a)×(c-a) 的 y 分量（法线朝上为正）：为负时交换两点翻转绕序
    if (ny < 0) { const t = p1; p1 = p2; p2 = t; }
    this._ensure(3, 3);
    const a = this.vert(p0[0], p0[1], p0[2], r, g, b);
    const b2 = this.vert(p1[0], p1[1], p1[2], r, g, b);
    const c = this.vert(p2[0], p2[1], p2[2], r, g, b);
    this.tri(a, b2, c);
  }

  /** 推入一个水平四边形（按 4 个点顺序，自动修正绕序使法线朝上） */
  quadFlat(p0, p1, p2, p3, r, g, b) {
    const ny = (p1[2] - p0[2]) * (p2[0] - p0[0]) - (p1[0] - p0[0]) * (p2[2] - p0[2]);
    if (ny < 0) { const t = p1; p1 = p3; p3 = t; }
    this._ensure(4, 6);
    const a = this.vert(p0[0], p0[1], p0[2], r, g, b);
    const b2 = this.vert(p1[0], p1[1], p1[2], r, g, b);
    const c = this.vert(p2[0], p2[1], p2[2], r, g, b);
    const d = this.vert(p3[0], p3[1], p3[2], r, g, b);
    this.quad(a, b2, c, d);
  }

  /** 从一个顶点开始（供调用方自行用 vert/tri 组多边形时读取索引） */
  build(geometry) {
    const g = geometry || new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos.subarray(0, this.v * 3), 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.col.subarray(0, this.v * 3), 3));
    g.setIndex(new THREE.BufferAttribute(this.idx.subarray(0, this.i), 1));
    g.setDrawRange(0, this.i);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
  get vertexCount() { return this.v; }
  get triCount() { return this.i / 3; }
}

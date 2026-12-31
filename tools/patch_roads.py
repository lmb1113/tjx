import io
p='src/render/WorldView.js'
s=io.open(p,encoding='utf-8').read()

# ---------- 1. 道路实例化改为连片路带（每格 1~4 个路臂）----------
old_start=s.index("  _initRoads() {")
old_end=s.index("  _initBuildings() {")
new='''  _initRoads() {
    // 每条路臂是一个从格心延伸到格边的薄片（高度按等级），相邻路臂首尾相接 → 连成整条路带
    const geo = new THREE.BoxGeometry(1, 1, 1);
    geo.translate(0, 0.5, 0.02); // 顶面略高于地面，底面贴地
    this.roadMesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0xffffff }), N * 4);
    this.roadMesh.count = 0;
    this.roadMesh.castShadow = false;
    this.roadMesh.receiveShadow = true;
    this.roadMesh.frustumCulled = false;
    this.roadMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(N * 4 * 3), 3);
    this.scene.add(this.roadMesh);

    // 道路标线（细虚线）：白模风格里用浅色短条表示，同样按臂生成
    const dashGeo = new THREE.BoxGeometry(1, 1, 1);
    dashGeo.translate(0, 0.5, 0.03);
    this.laneMarkMesh = new THREE.InstancedMesh(dashGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55 }), N * 4);
    this.laneMarkMesh.count = 0;
    this.laneMarkMesh.frustumCulled = false;
    this.scene.add(this.laneMarkMesh);
    this._roadColorMode = 0; // 0 普通 / 1 交通视图
  }

'''
s=s[:old_start]+new+s[old_end:]

# ---------- 2. _rebuildRoads ----------
old_start=s.index("  _rebuildRoads() {")
old_end=s.index("  _rebuildBuildings() {")
new='''  /** 生成/更新道路实例：每格按 roadMask 生成 1~4 条路臂；相邻路臂无缝衔接形成整条路带 */
  _rebuildRoads() {
    const c = this.city;
    const d = new THREE.Object3D();
    const colors = this.roadMesh.instanceColor.array;
    const con = c.congestion;
    let k = 0, mk = 0;
    const HALF = CELL / 2;
    // 每个方向：从格心到格边的盒子尺寸
    // N: 沿 -z；E: 沿 +x；S: 沿 +z；W: 沿 -x
    const arm = (x, y, dir, def, t) => {
      const w = def.width;
      const h = def.h;
      // 中心位置
      let cx = x, cz = y, sx = w, sz = w;
      // 向外延伸一半（格心 → 格边），长度覆盖到格边（+0.06 略压入下格，接缝无缺口）
      if (dir === 'N') { cx = x; cz = y - HALF / 2; sz = HALF + 0.06; }
      else if (dir === 'S') { cx = x; cz = y + HALF / 2; sz = HALF + 0.06; }
      else if (dir === 'E') { cx = x + HALF / 2; cz = y; sx = HALF + 0.06; }
      else { cx = x - HALF / 2; cz = y; sx = HALF + 0.06; }
      d.position.set(cx - HALF + 0.5 - 0.5, 0, cz - HALF + 0.5 - 0.5);
      d.position.y = 0.0;
      d.rotation.set(0, 0, 0);
      d.scale.set(sx, h, sz);
      d.updateMatrix();
      this.roadMesh.setMatrixAt(k, d.matrix);
      // 颜色：等级灰度 + 交通视图/拥堵
      let r, g, b;
      const cc = Math.min(1, con_i(x, y) || 0);
      if (this.viewMode === 'traffic' || this._roadColorMode === 1) {
        // 交通视图：绿 → 黄 → 红（拥堵越严重越红）
        const tt = Math.min(1, cc);
        r = 0.25 + 0.7 * tt; g = 0.78 - 0.55 * tt; b = 0.42 - 0.28 * tt;
      } else {
        const dim = this.viewMode !== 'none' && this.viewMode !== 'zone';
        const base = def.rgb;
        r = base[0]; g = base[1]; b = base[2];
        if (dim) { r = r * 0.55 + 0.42; g = g * 0.55 + 0.42; b = b * 0.55 + 0.44; }
        if (cc > 0.55) {
          const m = Math.min(1, (cc - 0.55) / 0.6);
          r = r + (0.92 - r) * m; g = g + (0.22 - g) * m; b = b + (0.18 - b) * m;
        }
      }
      colors[k * 3] = r; colors[k * 3 + 1] = g; colors[k * 3 + 2] = b;
      k++;
      // 车道中线（仅干道/高速画短虚线，支路不画，保持白模干净）
      if (t >= 2) {
        const dl = 1.6; // 虚线长度（世界单位）
        d.position.y = h;
        d.scale.set(dir === 'N' || dir === 'S' ? 0.16 : dl, 0.03, dir === 'N' || dir === 'S' ? dl : 0.16);
        // 中心向格心偏移一点，避免跨格重复
        if (dir === 'N') { d.position.set(cx - HALF, h, cz - HALF - 0.6); }
        else if (dir === 'S') { d.position.set(cx - HALF, h, cz - HALF + 0.6); }
        else if (dir === 'E') { d.position.set(cx - HALF + 0.6, h, cz - HALF); }
        else { d.position.set(cx - HALF - 0.6, h, cz - HALF); }
        d.updateMatrix();
        this.laneMarkMesh.setMatrixAt(mk, d.matrix);
        mk++;
      }
    };
    const con_i = (x, y) => con[(y | 0) * GRID + (x | 0)];
    for (let y = 0; y < GRID; y++) {
      for (let x = 0; x < GRID; x++) {
        const i = y * GRID + x;
        const t = c.road[i];
        if (!t) continue;
        const def = ROAD_DEF[t];
        def.rgb = def.rgb || (() => { const col = new THREE.Color(); col.setHex(def.color, THREE.SRGBColorSpace); return [col.r, col.g, col.b]; })();
        const m = c.roadMask[i];
        if (!m) continue;
        const px = wx(x), pz = wz(y);
        if (m & 1) arm(px, pz, 'N', def, t);
        if (m & 2) arm(px, pz, 'E', def, t);
        if (m & 4) arm(px, pz, 'S', def, t);
        if (m & 8) arm(px, pz, 'W', def, t);
      }
    }
    this.roadMesh.count = k;
    this.roadMesh.instanceMatrix.needsUpdate = true;
    this.roadMesh.instanceColor.needsUpdate = true;
    this.laneMarkMesh.count = mk;
    this.laneMarkMesh.instanceMatrix.needsUpdate = true;
  }

'''
s=s[:old_start]+new+s[old_end:]

# 修正 arm 里的位置计算：wx(x) 已经是格心世界坐标，arm 里传入 px/pz 后 cx/cz 就是世界坐标
old="""      d.position.set(cx - HALF + 0.5 - 0.5, 0, cz - HALF + 0.5 - 0.5);
      d.position.y = 0.0;"""
new="""      d.position.set(cx, 0, cz);"""
assert old in s; s=s.replace(old,new)
s=s.replace("""        if (dir === 'N') { d.position.set(cx - HALF, h, cz - HALF - 0.6); }
        else if (dir === 'S') { d.position.set(cx - HALF, h, cz - HALF + 0.6); }
        else if (dir === 'E') { d.position.set(cx - HALF + 0.6, h, cz - HALF); }
        else { d.position.set(cx - HALF - 0.6, h, cz - HALF); }""","""        if (dir === 'N') { d.position.set(cx, h, cz - 0.6); }
        else if (dir === 'S') { d.position.set(cx, h, cz + 0.6); }
        else if (dir === 'E') { d.position.set(cx + 0.6, h, cz); }
        else { d.position.set(cx - 0.6, h, cz); }""")

# ---------- 3. _applyRoadTint 改为按路臂重着色（不重建矩阵也行，但最简单：重建） ----------
old_start=s.index("  _applyRoadTint() {")
old_end=s.index("  // =====================================================================\n  // 帧更新")
new='''  _applyRoadTint() {
    // 颜色与矩阵一起重建最省心（路臂数量 = 4×道路格，量级很小）
    this._rebuildRoads();
  }

'''
s=s[:old_start]+new+s[old_end:]

# ---------- 4. 悬停预览：改成“吸附起点 + 角度路线”的折线预览 ----------
old_start=s.index("  setRoadPreview(a, b, type, city) {")
old_end=s.index("  clearRoadPreview() {")
new='''  /**
   * 道路绘制预览：显示从起点到当前光标（已吸附）的实际路线折线。
   * route 由 App 生成：{ cells: [[x,y]...], verts: [[wx,wy]...], valid: bool[] }
   */
  setRoadPreview(route, type, city) {
    while (this.roadPreview.children.length) {
      const ch = this.roadPreview.children.pop();
      this.roadPreview.traverse((o) => { if (o !== ch) return; });
      ch.geometry && ch.geometry.dispose && ch.geometry.dispose();
      ch.material && ch.material.dispose && ch.material.dispose();
    }
    if (!route || !route.verts || route.verts.length === 0) { this.roadPreview.visible = false; return; }
    const def = ROAD_DEF[type];
    const w = def.width + 0.25;
    const mat = new THREE.MeshBasicMaterial({ color: 0x2f7de1, transparent: true, opacity: 0.72, depthWrite: false });
    for (let s = 0; s < route.verts.length - 1; s++) {
      const [x0, y0] = route.verts[s], [x1, y1] = route.verts[s + 1];
      const dx = x1 - x0, dz = y1 - y0;
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) continue;
      const m = new THREE.Mesh(new THREE.BoxGeometry(1, 0.16, 1), mat.clone());
      m.material.color.setHex(route.segValid && route.segValid[s] === false ? 0xd23b3b : 0x2f7de1);
      m.scale.set(len + 0.05, 1, w);
      m.position.set((x0 + x1) / 2, 0.42, (y0 + y1) / 2);
      m.rotation.y = -Math.atan2(dz, dx);
      m.renderOrder = 7;
      this.roadPreview.add(m);
    }
    // 起点 / 终点圆点
    if (route.verts.length > 1) {
      for (const [idx, col] of [[0, 0xffffff], [route.verts.length - 1, 0x2f7de1]]) {
        const [vx, vz] = route.verts[idx];
        const c = new THREE.Mesh(new THREE.CircleGeometry(w * 0.62, 20), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.9, depthWrite: false }));
        c.rotation.x = -Math.PI / 2;
        c.position.set(vx, 0.46, vz);
        c.renderOrder = 8;
        this.roadPreview.add(c);
      }
      // 角度提示：在终点显示度数圈？
    }
    this.roadPreview.visible = true;
  }

'''
s=s[:old_start]+new+s[old_end:]

# ---------- 5. setHover 在 road 工具时不显示格点悬停（有路线预览替代） ----------
old="""    if (tool === 'inspect') {
      this.hoverMesh.visible = true;"""
new="""    if (tool === 'road') {
      // 修路时用路线预览 + 吸附点，不显示大块格点
      this.hoverMesh.visible = false;
      this._updateFacGhost(null);
      return;
    }
    if (tool === 'inspect') {
      this.hoverMesh.visible = true;"""
assert old in s; s=s.replace(old,new)

# ---------- 6. 帧更新里 _applyRoadTint 调用保持（它现在会重建） ----------
s=s.replace("      if (sig.roadSig !== this._lastRoadSig) { this._lastRoadSig = sig.roadSig; this._rebuildRoads(); this._applyRoadTint(); }","      if (sig.roadSig !== this._lastRoadSig) { this._lastRoadSig = sig.roadSig; this._rebuildRoads(); }")
s=s.replace("""        if (this.viewMode === 'traffic') this._applyRoadTint();
        else if (this._frame % 18 === 0) this._applyRoadTint();""","""        if (this.viewMode === 'traffic' || this._frame % 18 === 0) this._applyRoadTint();""")
io.open(p,'w',encoding='utf-8').write(s)
print('ok')

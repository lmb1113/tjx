// 交通分配 wasm 桥接（Rust no_std 模块：wasm/traffic/src/lib.rs → trafficwasm.b64.js）
//
//   - 负责实例化 wasm、在 wasm 线性内存里布局所有大数组（CSR 邻接表 / 边表 / 工作区 / 流量输出），
//     并暴露与 City._assignTraffic 对接的批量分配接口。
//   - 「可用就用，不可用静默退回 JS」：任何异常/结果自检失败 → 上层继续用纯 JS 实现。
//   - 路网拓扑变化（_rebuildGraph）时调 syncGraph()；每 tick 只写目的地/源点小数组并调 runAssign()。
import { TRAFFIC_WASM_B64 } from './trafficwasm.b64.js';

function decodeB64(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export class TrafficWasm {
  constructor() {
    this.ok = false;
    this.inst = null;
    this.ex = null;
    this.mem = null;
    this.ready = false;
    this.ptr = {};
    this.cap = {};
    this.ptr2 = {};
    this.v = null;
    this.lim = null;
    this.ctl = null;
    this.ctlF = null;
  }

  /** 实例化 wasm（同步；~10 KB 模块 1ms 内完成） */
  init() {
    if (this.inst) return this.ok;
    try {
      const bytes = decodeB64(TRAFFIC_WASM_B64);
      const mod = new WebAssembly.Module(bytes);
      const inst = new WebAssembly.Instance(mod, {});
      this.inst = inst;
      this.ex = inst.exports;
      this.mem = this.ex.memory;
      this.ok = !!(this.ex && this.ex.assign && this.ex.setGraph && this.ex.dijkstra);
      return this.ok;
    } catch (e) {
      this.ok = false;
      this.err = String((e && e.message) || e);
      return false;
    }
  }

  /** 路网拓扑变化：把 City 的图拷进 wasm 并登记指针。返回是否成功 */
  syncGraph(city) {
    if (!this.init()) return false;
    const E = city.edge;
    const NN = E.off.length - 1;
    const ec = E.eCount;
    const ex = this.ex;
    ex.resetHeap();
    this.ptr = {}; this.cap = {};
    const add = (name, arr) => {
      const bytes = Math.max(4, arr.byteLength || 4);
      const p = ex.alloc(bytes);
      this.ptr[name] = p; this.cap[name] = arr.length;
      if (arr.byteLength) new Uint8Array(this.mem.buffer).set(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), p);
      return p;
    };
    const heapK = new Float32Array(NN * 8);
    const heapV = new Int32Array(NN * 8);
    const p = this.ptr;
    add('off', E.off); add('adjN', E.adjN); add('adjE', E.adjE);
    add('eTime', E.eTime); add('eCap', E.eCap); add('eA', E.eA); add('eB', E.eB);
    add('roadDir', city.roadDir);
    add('edgeFlow', city._edgeFlow);
    add('dist', city._dist); add('stamp', city._stamp);
    add('predEdge', city._predEdge); add('predNode', city._predNode);
    add('heapK', heapK); add('heapV', heapV);
    add('nextEdge', city._nextEdge); add('distBorder', city._distBorder);
    ex.setGraph(NN, ec, p.off, p.adjN, p.adjE, p.eTime, p.eCap, p.eA, p.eB, p.roadDir,
      p.edgeFlow, p.dist, p.stamp, p.predEdge, p.predNode, p.heapK, p.heapV, p.nextEdge, p.distBorder);
    // 每 tick 写缓冲（按图规模分配一次）
    const W_MAX = Math.min(65536, Math.max(256, ec * 2));
    const R_MAX = Math.min(65536, Math.max(256, ((ec / 3) | 0) + 64));
    const I_MAX = Math.min(65536, Math.max(256, ((ec / 8) | 0) + 32));
    const C_MAX = 8;
    const OD_MAX = 520;
    this.lim = { W_MAX, R_MAX, I_MAX, C_MAX, OD_MAX, NN, ec };
    this.ptr2 = {};
    const add2 = (name, bytes) => { const q = ex.alloc(bytes); this.ptr2[name] = q; return q; };
    add2('wNodes', W_MAX * 4); add2('wAtt', W_MAX * 4); add2('wCap', W_MAX * 4);
    add2('gNodes', W_MAX * 4); add2('gAtt', W_MAX * 4);
    add2('rOrigin', R_MAX * 4); add2('rTransit', R_MAX * 4); add2('rCommuters', R_MAX * 4); add2('rMode', R_MAX); add2('rAnchor', R_MAX * 4);
    add2('rOutReach', R_MAX * 4); add2('rOutD1', R_MAX * 4); add2('rOutD2', R_MAX * 4); add2('rOutT1', R_MAX * 4); add2('rOutT2', R_MAX * 4);
    add2('iOrigin', I_MAX * 4); add2('iJobs', I_MAX * 4); add2('iMode', I_MAX);
    add2('iOutD1', I_MAX * 4); add2('iOutD2', I_MAX * 4); add2('iOutT1', I_MAX * 4); add2('iOutT2', I_MAX * 4);
    add2('cCells', C_MAX * 4); add2('cOutD1', C_MAX * 4); add2('cOutD2', C_MAX * 4); add2('cOutT1', C_MAX * 4); add2('cOutT2', C_MAX * 4);
    add2('outMod', 65536 * 4); add2('outCommute', 65536 * 4); add2('outBorder', 65536 * 4);
    add2('odS', OD_MAX * 4); add2('odD', OD_MAX * 4); add2('odK', OD_MAX * 4); add2('odA', OD_MAX * 4); add2('odCount', 4);
    add2('stats', 8 * 4);
    // 分帧分配的状态缓冲区：rDijk 累计已做 Dijkstra 的组数、progress 原子式进度标记（0 未完成 / 1 完成）、
    // rStamp 每个 R 组自己的 stamp（断点续跑时用来查组首的 dist / top2）
    add2('rDijk', 4); add2('progress', 4); add2('rStamp', R_MAX * 4);
    this.rDijk = new Int32Array(this.mem.buffer, this.ptr2.rDijk, 1);
    this.progress = new Int32Array(this.mem.buffer, this.ptr2.progress, 1);
    this.rStamp = new Int32Array(this.mem.buffer, this.ptr2.rStamp, R_MAX);
    this._dataPtrs = null;
    this.ctlPtr = ex.alloc(64 * 4);
    const b = this.mem.buffer;
    this.ctl = new Int32Array(b, this.ctlPtr, 64);
    this.ctlF = new Float32Array(b, this.ctlPtr, 64);
    const v = {};
    const I = (n, len) => new Int32Array(b, this.ptr2[n], len);
    const F = (n, len) => new Float32Array(b, this.ptr2[n], len);
    v.wNodes = I('wNodes', W_MAX); v.wAtt = F('wAtt', W_MAX); v.wCap = F('wCap', W_MAX);
    v.gNodes = I('gNodes', W_MAX); v.gAtt = F('gAtt', W_MAX);
    v.rOrigin = I('rOrigin', R_MAX); v.rTransit = F('rTransit', R_MAX); v.rCommuters = F('rCommuters', R_MAX); v.rMode = new Uint8Array(b, this.ptr2.rMode, R_MAX); v.rAnchor = I('rAnchor', R_MAX);
    v.rOutReach = F('rOutReach', R_MAX); v.rOutD1 = I('rOutD1', R_MAX); v.rOutD2 = I('rOutD2', R_MAX); v.rOutT1 = F('rOutT1', R_MAX); v.rOutT2 = F('rOutT2', R_MAX);
    v.iOrigin = I('iOrigin', I_MAX); v.iJobs = F('iJobs', I_MAX); v.iMode = new Uint8Array(b, this.ptr2.iMode, I_MAX);
    v.iOutD1 = I('iOutD1', I_MAX); v.iOutD2 = I('iOutD2', I_MAX); v.iOutT1 = F('iOutT1', I_MAX); v.iOutT2 = F('iOutT2', I_MAX);
    v.cCells = I('cCells', C_MAX); v.cOutD1 = I('cOutD1', C_MAX); v.cOutD2 = I('cOutD2', C_MAX); v.cOutT1 = F('cOutT1', C_MAX); v.cOutT2 = F('cOutT2', C_MAX);
    v.outMod = F('outMod', 65536); v.outCommute = F('outCommute', 65536); v.outBorder = F('outBorder', 65536);
    v.odS = I('odS', OD_MAX); v.odD = I('odD', OD_MAX); v.odK = I('odK', OD_MAX); v.odA = F('odA', OD_MAX);
    v.odCount = new Int32Array(b, this.ptr2.odCount, 1); v.stats = F('stats', 8);
    this.v = v;
    this.edgeFlowW = new Float32Array(b, p.edgeFlow, ec);
    this.ready = true;
    this.graphKey = (NN + ':' + ec);
    return true;
  }

  /**
   * 分帧分配：把本轮输入写进 wasm 并 begin；之后用 chunk() 按预算续跑。
   * 返回 { done, resume } 阶段信息；done=true 时表示已全部完成（同步路径）。
   */
  assignBegin(city, data) {
    if (!this.ready) return null;
    const v = this.v, ctl = this.ctl, cf = this.ctlF, p2 = this.ptr2, L = this.lim;
    const wN = Math.min(data.wN, L.W_MAX), gN = Math.min(data.gN, L.W_MAX), rN = Math.min(data.rN, L.R_MAX);
    const iN = Math.min(data.iN, L.I_MAX), cN = Math.min(data.cN, L.C_MAX);
    const put = (dst, src, n) => { if (n > 0) dst.set(src.length !== undefined && n === src.length ? src : (src.subarray ? src.subarray(0, n) : Array.prototype.slice.call(src, 0, n))); };
    put(v.wNodes, data.wNodes, wN); put(v.wAtt, data.wAtt, wN); put(v.wCap, data.wCap, wN);
    put(v.gNodes, data.gNodes, gN); put(v.gAtt, data.gAtt, gN);
    put(v.rOrigin, data.rOrigin, rN); put(v.rTransit, data.rTransit, rN);
    put(v.rCommuters, data.rCommuters, rN); put(v.rMode, data.rMode, rN); put(v.rAnchor, data.rAnchor, rN);
    put(v.iOrigin, data.iOrigin, iN); put(v.iJobs, data.iJobs, iN); put(v.iMode, data.iMode, iN);
    put(v.cCells, data.cCells, cN);
    this.edgeFlowW.fill(0);
    ctl[0] = wN; ctl[1] = p2.wNodes; ctl[2] = p2.wAtt; ctl[3] = p2.wCap;
    ctl[4] = gN; ctl[5] = p2.gNodes; ctl[6] = p2.gAtt;
    ctl[7] = rN; ctl[8] = p2.rOrigin; ctl[9] = p2.rTransit; ctl[10] = p2.rCommuters; ctl[11] = p2.rMode;
    ctl[12] = p2.rOutReach; ctl[13] = p2.rOutD1; ctl[14] = p2.rOutD2; ctl[15] = p2.rOutT1; ctl[16] = p2.rOutT2;
    ctl[17] = iN; ctl[18] = p2.iOrigin; ctl[19] = p2.iJobs; ctl[20] = p2.iMode;
    ctl[21] = p2.iOutD1; ctl[22] = p2.iOutD2; ctl[23] = p2.iOutT1; ctl[24] = p2.iOutT2;
    ctl[25] = cN; ctl[26] = p2.cCells; ctl[27] = p2.cOutD1; ctl[28] = p2.cOutD2; ctl[29] = p2.cOutT1; ctl[30] = p2.cOutT2;
    ctl[31] = p2.outMod; ctl[32] = p2.outCommute; ctl[33] = p2.outBorder;
    ctl[34] = L.OD_MAX; ctl[35] = p2.odS; ctl[36] = p2.odD; ctl[37] = p2.odK; ctl[38] = p2.odA; ctl[39] = p2.odCount;
    cf[40] = data.relief; cf[41] = data.perConn;
    ctl[42] = data.startStamp | 0; ctl[43] = 0; ctl[44] = p2.stats;
    ctl[45] = p2.rAnchor;
    try {
      const rc = this.ex.assignBegin(this.ctlPtr);
      if (rc !== 0) return null;
    } catch (e) { this.ready = false; this.err = String(e && e.message || e); return null; }
    this._chunkMeta = { wN, gN, rN, iN, cN };
    return { wN, gN, rN, iN, cN };
  }

  /** 续跑分帧分配：maxK 个源点/连接口；返回 1 = 完成，0 = 还有剩余，null = 失败 */
  chunk(maxK = 0) {
    if (!this.ready) return null;
    try {
      return this.ex.assignChunk(this.ctlPtr, maxK);
    } catch (e) { this.ready = false; this.err = String(e && e.message || e); return null; }
  }

  /** 读取分帧完成后的结果（与 runAssign 的返回值同形） */
  collectResult() {
    const v = this.v, ctl = this.ctl, m = this._chunkMeta || {};
    return {
      wN: m.wN, gN: m.gN, rN: m.rN, iN: m.iN, cN: m.cN,
      newStamp: ctl[43] | 0,
      odCount: v.odCount[0] | 0,
      stats: v.stats,
    };
  }

  /** 每 tick：把上一轮流量写回 wasm（BPR 权重），运行分配。data 为 JS 侧小数组视图 */
  runAssign(city, data) {
    if (!this.ready) return null;
    const v = this.v, ctl = this.ctl, cf = this.ctlF, p2 = this.ptr2, L = this.lim;
    const wN = Math.min(data.wN, L.W_MAX), gN = Math.min(data.gN, L.W_MAX), rN = Math.min(data.rN, L.R_MAX);
    const iN = Math.min(data.iN, L.I_MAX), cN = Math.min(data.cN, L.C_MAX);
    // 源数据可以是普通数组或 TypedArray：统一用 set(前 N 个)
    const put = (dst, src, n) => { if (n > 0) dst.set(src.length !== undefined && n === src.length ? src : (src.subarray ? src.subarray(0, n) : Array.prototype.slice.call(src, 0, n))); };
    put(v.wNodes, data.wNodes, wN); put(v.wAtt, data.wAtt, wN); put(v.wCap, data.wCap, wN);
    put(v.gNodes, data.gNodes, gN); put(v.gAtt, data.gAtt, gN);
    put(v.rOrigin, data.rOrigin, rN); put(v.rTransit, data.rTransit, rN);
    put(v.rCommuters, data.rCommuters, rN); put(v.rMode, data.rMode, rN); put(v.rAnchor, data.rAnchor, rN);
    put(v.iOrigin, data.iOrigin, iN); put(v.iJobs, data.iJobs, iN); put(v.iMode, data.iMode, iN);
    put(v.cCells, data.cCells, cN);
    // 与 JS 版一致：本轮流量从 0 起累加，Dijkstra 用「本轮已累加流量」算 BPR 权重
    this.edgeFlowW.fill(0);
    ctl[0] = wN; ctl[1] = p2.wNodes; ctl[2] = p2.wAtt; ctl[3] = p2.wCap;
    ctl[4] = gN; ctl[5] = p2.gNodes; ctl[6] = p2.gAtt;
    ctl[7] = rN; ctl[8] = p2.rOrigin; ctl[9] = p2.rTransit; ctl[10] = p2.rCommuters; ctl[11] = p2.rMode;
    ctl[12] = p2.rOutReach; ctl[13] = p2.rOutD1; ctl[14] = p2.rOutD2; ctl[15] = p2.rOutT1; ctl[16] = p2.rOutT2;
    ctl[17] = iN; ctl[18] = p2.iOrigin; ctl[19] = p2.iJobs; ctl[20] = p2.iMode;
    ctl[21] = p2.iOutD1; ctl[22] = p2.iOutD2; ctl[23] = p2.iOutT1; ctl[24] = p2.iOutT2;
    ctl[25] = cN; ctl[26] = p2.cCells; ctl[27] = p2.cOutD1; ctl[28] = p2.cOutD2; ctl[29] = p2.cOutT1; ctl[30] = p2.cOutT2;
    ctl[31] = p2.outMod; ctl[32] = p2.outCommute; ctl[33] = p2.outBorder;
    ctl[34] = L.OD_MAX; ctl[35] = p2.odS; ctl[36] = p2.odD; ctl[37] = p2.odK; ctl[38] = p2.odA; ctl[39] = p2.odCount;
    cf[40] = data.relief; cf[41] = data.perConn;
    ctl[42] = data.startStamp | 0; ctl[43] = 0; ctl[44] = p2.stats;
    ctl[45] = p2.rAnchor;
    let rc = -1;
    try { rc = this.ex.assign(this.ctlPtr); } catch (e) { this.ready = false; this.err = String(e && e.message || e); return null; }
    if (rc !== 0) return null;
    return {
      wN, gN, rN, iN, cN,
      newStamp: ctl[43] | 0,
      odCount: v.odCount[0] | 0,
      stats: v.stats,
    };
  }

  /** 单次最短路 + 路径节点（供 OD 车辆路径；返回节点数组或 null） */
  route(src, dst, outBuf, maxLen = 400) {
    if (!this.ready) return 0;
    const p = this.ptr.odPath || (this.ptr.odPath = this.ex.alloc(maxLen * 4));
    const n = this.ex.route(src, dst, p, maxLen);
    if (n <= 0) return 0;
    const arr = new Int32Array(this.mem.buffer, p, n);
    for (let i = 0; i < n; i++) outBuf[i] = arr[i];
    return n;
  }
}

// 全局单实例（惰性创建：只有真正跑分配时才实例化 wasm）
let _inst = null;
export function getTrafficWasm() {
  if (!_inst) _inst = new TrafficWasm();
  return _inst;
}

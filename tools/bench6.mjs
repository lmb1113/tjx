// 交叉点测试：JS(zero-copy typed array) vs Go/wasm 的 Dijkstra（图构建与计算分开计量）
import fs from 'node:fs';
import './load-wasm-exec.mjs';
const wasmBytes = fs.readFileSync('bench/wasm/main.wasm');
const go = new globalThis.Go();
const { instance } = await WebAssembly.instantiate(wasmBytes, go.importObject);
go.run(instance);
await new Promise((r) => setTimeout(r, 150));
const init = globalThis.goDijkstraInit, run = globalThis.goDijkstraRun;

function grid(n) {
  const eU = [], eV = [], eW = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = y * n + x;
    if (x < n - 1) { eU.push(i); eV.push(i + 1); eW.push(0.1 + ((i * 7) % 5) * 0.02); }
    if (y < n - 1) { eU.push(i); eV.push(i + n); eW.push(0.1 + ((i * 13) % 5) * 0.02); }
  }
  return { nodes: n * n, eU: Int32Array.from(eU), eV: Int32Array.from(eV), eW: Float32Array.from(eW) };
}
function makeJS(nodes, eU, eV, eW) {
  const deg = new Int32Array(nodes);
  for (let e = 0; e < eU.length; e++) { deg[eU[e]]++; deg[eV[e]]++; }
  const off = new Int32Array(nodes + 1);
  for (let i = 0; i < nodes; i++) off[i + 1] = off[i] + deg[i];
  const adjV = new Int32Array(eU.length * 2), adjE = new Int32Array(eU.length * 2);
  const cur = new Int32Array(nodes);
  for (let e = 0; e < eU.length; e++) { const a = eU[e], b = eV[e]; adjV[off[a] + cur[a]] = b; adjE[off[a] + cur[a]] = e; cur[a]++; adjV[off[b] + cur[b]] = a; adjE[off[b] + cur[b]] = e; cur[b]++; }
  const dist = new Float64Array(nodes);
  const HCAP = eU.length * 8 + 1024;
  const hk = new Float64Array(HCAP), hv = new Int32Array(HCAP);
  function dijkstra(src) {
    dist.fill(Infinity, 0, nodes);
    let hn = 1; dist[src] = 0; hk[0] = 0; hv[0] = src;
    while (hn > 0) {
      const key = hk[0], u = hv[0]; hn--;
      if (hn > 0) {
        const lk = hk[hn], lv = hv[hn]; let i = 0;
        for (;;) { let c = i * 2 + 1; if (c >= hn) break; if (c + 1 < hn && hk[c + 1] < hk[c]) c++; if (hk[c] >= lk) break; hk[i] = hk[c]; hv[i] = hv[c]; i = c; }
        hk[i] = lk; hv[i] = lv;
      }
      if (key > dist[u]) continue;
      for (let p = off[u]; p < off[u + 1]; p++) {
        const v = adjV[p]; const nd = key + eW[adjE[p]];
        if (nd < dist[v]) { dist[v] = nd; let j = hn++; while (j > 0) { const par = (j - 1) >> 1; if (hk[par] <= nd) break; hk[j] = hk[par]; hv[j] = hv[par]; j = par; } hk[j] = nd; hv[j] = v; }
      }
    }
  }
  return { dijkstra, dist };
}
console.log('规模        节点数 | JS ms/次 | Go/wasm ms/次 | Go 初始建图+拷贝 ms | 结果');
for (const n of [48, 64, 96, 128, 192, 256]) {
  const g = grid(n);
  const iters = n <= 96 ? 40 : n <= 128 ? 12 : 4;
  const js = makeJS(g.nodes, g.eU, g.eV, g.eW);
  js.dijkstra(0); js.dijkstra(1);
  let t0 = performance.now();
  for (let i = 0; i < iters; i++) js.dijkstra((i * 37) % g.nodes);
  const jsMs = (performance.now() - t0) / iters;
  t0 = performance.now();
  init(g.nodes, g.eU, g.eV, g.eW);
  const initMs = performance.now() - t0;
  run(2, 37);
  t0 = performance.now();
  run(iters, 37);
  const goMs = (performance.now() - t0) / iters;
  console.log(`网格 ${String(n).padStart(3)}x${n}  ${String(g.nodes).padStart(6)} | ${jsMs.toFixed(3).padStart(8)} | ${goMs.toFixed(3).padStart(10)} | ${initMs.toFixed(2).padStart(14)} | ${goMs < jsMs ? 'Go 快 ' + (jsMs / goMs).toFixed(2) + 'x' : 'JS 快 ' + (goMs / jsMs).toFixed(2) + 'x'}`);
}

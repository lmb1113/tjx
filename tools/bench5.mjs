// 对比：同一套「道路图 Dijkstra」在 JS（TypedArray）与 Go/wasm 中的耗时
// 用法：node tools/bench5.mjs
// 结论口径：每次「全图 Dijkstra」的平均毫秒数（JS 与 Go 用相同源点序列、相同图）。
import { City } from '../src/sim/City.js';
import { applyPreset } from '../src/sim/preset.js';
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import './load-wasm-exec.mjs';

execSync('go build -o bench/wasm/main.wasm bench/wasm/main.go', { stdio: 'pipe', env: { ...process.env, GOOS: 'js', GOARCH: 'wasm' } });
const wasmBytes = fs.readFileSync('bench/wasm/main.wasm');
const go = new globalThis.Go();
const { instance } = await WebAssembly.instantiate(wasmBytes, go.importObject);
go.run(instance);
await new Promise((r) => setTimeout(r, 200));
const goInit = globalThis.goDijkstraInit, goRun = globalThis.goDijkstraRun;
if (typeof goRun !== 'function') throw new Error('wasm 未就绪');

// ---------- 图构造 ----------
function buildAdj(nodes, eU, eV) {
  const deg = new Int32Array(nodes);
  for (let e = 0; e < eU.length; e++) { deg[eU[e]]++; deg[eV[e]]++; }
  const off = new Int32Array(nodes + 1);
  for (let i = 0; i < nodes; i++) off[i + 1] = off[i] + deg[i];
  const adjV = new Int32Array(eU.length * 2), adjE = new Int32Array(eU.length * 2);
  const cur = new Int32Array(nodes);
  for (let e = 0; e < eU.length; e++) {
    const a = eU[e], b = eV[e];
    adjV[off[a] + cur[a]] = b; adjE[off[a] + cur[a]] = e; cur[a]++;
    adjV[off[b] + cur[b]] = a; adjE[off[b] + cur[b]] = e; cur[b]++;
  }
  return { off, adjV, adjE };
}
function makeJS(nodes, eU, eV, eW) {
  const G = buildAdj(nodes, eU, eV);
  const dist = new Float64Array(nodes);
  const HCAP = nodes * 8 + eU.length * 8;
  const hk = new Float64Array(HCAP), hv = new Int32Array(HCAP);
  let overflow = 0;
  function dijkstra(src) {
    const { off, adjV, adjE } = G;
    dist.fill(Infinity, 0, nodes);
    let hn = 1;
    dist[src] = 0; hk[0] = 0; hv[0] = src;
    while (hn > 0) {
      const key = hk[0], u = hv[0];
      hn--;
      if (hn > 0) {
        const lk = hk[hn], lv = hv[hn];
        let i = 0;
        for (;;) {
          let c = i * 2 + 1;
          if (c >= hn) break;
          if (c + 1 < hn && hk[c + 1] < hk[c]) c++;
          if (hk[c] >= lk) break;
          hk[i] = hk[c]; hv[i] = hv[c]; i = c;
        }
        hk[i] = lk; hv[i] = lv;
      }
      if (key > dist[u]) continue;
      for (let p = off[u]; p < off[u + 1]; p++) {
        const v = adjV[p];
        const nd = key + eW[adjE[p]];
        if (nd < dist[v]) {
          dist[v] = nd;
          if (hn >= HCAP) { overflow++; continue; }
          let j = hn++;
          while (j > 0) {
            const par = (j - 1) >> 1;
            if (hk[par] <= nd) break;
            hk[j] = hk[par]; hv[j] = hv[par]; j = par;
          }
          hk[j] = nd; hv[j] = v;
        }
      }
    }
  }
  return { dijkstra, dist, overflow: () => overflow, get heapSize() { return hn; } };
}

function measure(name, nodes, eU, eV, eW, stride, iters) {
  const js = makeJS(nodes, eU, eV, eW);
  let sum = 0;
  for (let i = 0; i < 50; i++) js.dijkstra((i * stride) % nodes); // 预热
  let t0 = performance.now();
  for (let i = 0; i < iters; i++) {
    js.dijkstra((i * stride) % nodes);
    for (let v = 0; v < nodes; v++) if (js.dist[v] < 1e30) sum += js.dist[v];
  }
  const jsMs = (performance.now() - t0) / iters;
  goInit(nodes, eU, eV, eW); // 建图 + 一次性字节拷贝
  goRun(50, stride); // 预热
  t0 = performance.now();
  const cs = goRun(iters, stride);
  const goMs = (performance.now() - t0) / iters;
  console.log(`${name}  | 节点 ${nodes}, 边 ${eU.length} | JS ${jsMs.toFixed(4)} ms/次 | Go(wam) ${goMs.toFixed(4)} ms/次 | JS/Go ${(jsMs / goMs).toFixed(2)}x | checksum JS ${(sum / iters).toFixed(1)} Go ${(cs / iters).toFixed(1)} | heap溢出 ${js.overflow()}`);
}

// 1) 真实街道网
{
  const city = new City(20261231); city.generateTerrain(20261231); applyPreset(city);
  for (let d = 0; d < 200; d++) city.tickDay(1);
  for (let i = 0; i < 2304; i++) if (city.road[i] === 1) city.setRoad(i % 48, (i / 48) | 0, 2);
  city.dirty.graph = true; city._rebuildGraph();
  const E = city.edge;
  const eW = new Float32Array(E.eCount); for (let e = 0; e < E.eCount; e++) eW[e] = E.eTime[e];
  measure('街道网(48x48)   ', 2304, Int32Array.from(E.eA), Int32Array.from(E.eB), eW, 37, 500);
}
// 2) 合成网格 (64x64 = 4096 节点，4 邻域)
function grid(n) {
  const eU = [], eV = [], eW = [];
  let id = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = y * n + x;
    if (x < n - 1) { eU.push(i); eV.push(i + 1); eW.push(0.1 + ((i * 7) % 5) * 0.02); }
    if (y < n - 1) { eU.push(i); eV.push(i + n); eW.push(0.1 + ((i * 13) % 5) * 0.02); }
  }
  return { nodes: n * n, eU: Int32Array.from(eU), eV: Int32Array.from(eV), eW: Float32Array.from(eW) };
}
for (const n of [64, 128]) {
  const g = grid(n);
  measure(`合成网格(${n}x${n})`, g.nodes, g.eU, g.eV, g.eW, 37, 80);
}
console.log('wasm 体积:', (wasmBytes.length / 1024).toFixed(0), 'KB');

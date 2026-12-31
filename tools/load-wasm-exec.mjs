// 在 Node 中加载 Go 的 wasm_exec.js（它假设存在 globalThis.crypto 等浏览器 API）
import fs from 'node:fs';
const code = fs.readFileSync(new URL('../bench/wasm/wasm_exec.js', import.meta.url), 'utf8');
if (typeof globalThis.Go === 'undefined') {
  // wasm_exec.js 定义 globalThis.Go，需在全局作用域求值
  (0, eval)(code);
}

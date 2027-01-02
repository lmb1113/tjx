// 构建 wasm 交通模块：cargo build → 拷贝 traffic.wasm → 生成 base64 JS 模块（浏览器/Node 通用，避免依赖 fetch/vite 插件）
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const crateDir = path.join(root, 'wasm', 'traffic');
execSync('cargo build --release --target wasm32-unknown-unknown', { cwd: crateDir, stdio: 'inherit' });
const src = path.join(crateDir, 'target', 'wasm32-unknown-unknown', 'release', 'traffic.wasm');
const dst = path.join(root, 'src', 'sim', 'traffic.wasm');
fs.copyFileSync(src, dst);
const b64 = fs.readFileSync(dst).toString('base64');
const js = `// 自动生成（tools/build_wasm.mjs）：wasm/traffic 编译产物的 base64 内联模块
// 修改 wasm/traffic/src/lib.rs 后运行 npm run build:wasm 重新生成；不要手改本文件。
export const TRAFFIC_WASM_B64 = '${b64}';
export const TRAFFIC_WASM_BYTES = ${fs.statSync(dst).size};
`;
fs.writeFileSync(path.join(root, 'src', 'sim', 'trafficwasm.b64.js'), js);
console.log(`wasm ${fs.statSync(dst).size} bytes → src/sim/trafficwasm.b64.js (${js.length} chars)`);

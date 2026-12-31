// 用 Playwright（本机 Chrome）打开页面并截图，同时收集 console 错误
// 用法：node tools/shot.mjs <url> <outPrefix> [stepsJson]
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const url = process.argv[2];
const out = process.argv[3] || 'F:/project/tjx/.workbuddy/shots/shot';
const stepsFile = process.argv[4];
const steps = stepsFile ? JSON.parse(fs.readFileSync(stepsFile, 'utf8')) : [];
const exe = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}\n${e.stack || ''}`));
await page.goto(url, { waitUntil: 'load', timeout: 30000 });
await page.waitForTimeout(1500);
fs.mkdirSync(out.replace(/[^/\\]+$/, ''), { recursive: true });
let idx = 0;
const shot = async (name) => { const p = `${out}_${String(idx++).padStart(2, '0')}_${name}.png`; await page.screenshot({ path: p }); console.log('saved', p); };
if (steps.length === 0) {
  await shot('initial');
} else {
  for (const st of steps) {
    if (st.eval) { const r = await page.evaluate(st.eval); if (r !== undefined) console.log('eval:', JSON.stringify(r)); }
    if (st.wait) await page.waitForTimeout(st.wait);
    if (st.click) await page.click(st.click);
    if (st.mouse) { const [x, y, type] = st.mouse; if (type === 'move') await page.mouse.move(x, y); else if (type === 'down') await page.mouse.down(); else if (type === 'up') await page.mouse.up(); else if (type === 'click') await page.mouse.click(x, y); }
    if (st.key) await page.keyboard.press(st.key);
    if (st.shot) await shot(st.shot);
  }
}
if (logs.length) { console.log('--- console ---'); console.log(logs.slice(0, 30).join('\n')); } else console.log('no console errors');
await browser.close();

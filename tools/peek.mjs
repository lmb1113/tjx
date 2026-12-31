// 调试用：按屏幕裁剪区域截图（验证塔吊等小物件）
// 用法：node tools/peek.mjs <url> <out.png> <clipJson> <stepsJson>
import { chromium } from 'playwright-core';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const [url, out, clipArg, stepsPath] = process.argv.slice(2);
const steps = JSON.parse(readFileSync(stepsPath, 'utf8'));
const clip = JSON.parse(clipArg);
mkdirSync(dirname(out), { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(url, { waitUntil: 'load' });
await page.waitForTimeout(600);
let i = 0;
for (const st of steps) {
  if (st.wait) await page.waitForTimeout(st.wait);
  if (st.eval) {
    const r = await page.evaluate(st.eval);
    console.log('eval:', JSON.stringify(r));
  }
  if (st.shot) {
    await page.screenshot({ path: out, clip });
    console.log('saved', out);
  }
}
await browser.close();

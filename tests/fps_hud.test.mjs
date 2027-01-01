import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { FpsMeter, fpsText, fpsLevel } from '../src/ui/fps.js';

const uiSrc = fs.readFileSync(new URL('../src/ui/UIManager.js', import.meta.url), 'utf8');

test('帧率统计：按窗口用帧数/时长算实时帧率，并做平滑', () => {
  const m = new FpsMeter(500, 0.5);
  // 首帧只记起点，不出读数
  assert.equal(m.push(0), 0);
  assert.equal(fpsText(m.value), '—');
  // 60fps 跑满一个 500ms 窗口（30 帧 / 0.5s = 60）
  let t = 0, n = 0;
  while (t < 500) { t += 1000 / 60; n++; m.push(t); }
  assert.ok(m.value > 55 && m.value < 65, `60fps 窗口读数应≈60，实际 ${m.value}`);
  assert.ok(m.ms > 15 && m.ms < 18, `平均帧耗时应≈16.7ms，实际 ${m.ms}`);
  // 掉到 20fps 后，平滑值下降但仍为有限值
  let v0 = m.value;
  for (let i = 0; i < 20; i++) { t += 50; m.push(t); }
  assert.ok(m.value < v0, '帧率下降后读数应跟着下降');
  assert.ok(m.value > 0 && isFinite(m.value));
  // 时间倒退不产生 NaN / 负数
  const v = m.push(0);
  assert.ok(Number.isFinite(v) && v >= 0);
  // 重置后回到初始
  m.reset();
  assert.equal(m.value, 0);
  assert.equal(m.push(1000), 0);
});

test('帧率显示：文本与档位（>=50 流畅 / >=30 一般 / 其余 卡顿）', () => {
  assert.equal(fpsText(0), '—');
  assert.equal(fpsText(NaN), '—');
  assert.equal(fpsText(-5), '—');
  assert.equal(fpsText(59.6), '60');
  assert.equal(fpsText(1234), '999', '异常大数封顶 999');
  assert.equal(fpsText(29.96, 1), '30.0');
  assert.equal(fpsLevel(60), 'good');
  assert.equal(fpsLevel(50), 'good');
  assert.equal(fpsLevel(49.9), 'warn');
  assert.equal(fpsLevel(30), 'warn');
  assert.equal(fpsLevel(29.9), 'bad');
  assert.equal(fpsLevel(0), '');
});

test('顶栏：左上角有「帧率」指标，主循环每帧更新并刷新读数', () => {
  // 顶栏 DOM 里紧跟在「最堵路段」之后有帧率格子
  const topbar = uiSrc.slice(uiSrc.indexOf('<div id="topbar">'), uiSrc.indexOf('<div id="bottombar">'));
  assert.ok(topbar.includes('id="stFps"'), '顶栏应有 #stFps');
  assert.ok(/<div class="k">帧率<\/div>/.test(topbar), '标签应为「帧率」');
  const iJam = topbar.indexOf('id="stJam"');
  const iFps = topbar.indexOf('id="stFps"');
  assert.ok(iJam >= 0 && iFps > iJam, '帧率应接在顶栏指标之后（左上角顶栏内）');
  // frameUpdate 每帧调用 _updateFps，且 _updateFps 使用 FpsMeter + fpsText/fpsLevel 写 DOM
  const fu = uiSrc.slice(uiSrc.indexOf('frameUpdate() {'), uiSrc.indexOf('refreshTop() {'));
  assert.ok(/this\._updateFps\(\)/.test(fu), 'frameUpdate 应调用 _updateFps');
  assert.ok(/this\._fps\.push\(performance\.now\(\)\)/.test(uiSrc), '_updateFps 应把当前时间推进 FpsMeter');
  assert.ok(/el\.textContent = fpsText\(v\)/.test(uiSrc), '读数应写入 #stFps');
  assert.ok(/el\.className = 'v ' \+ fpsLevel\(v\)/.test(uiSrc), '档位类应跟随 fpsLevel');
});

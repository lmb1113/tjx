// 工具快捷键精简：I / B / 4-8 不再作为快捷键（改用底栏大类按钮）；
// 保留 1/2/3（道路）、C/V/X（分区）、G/H/L/PageUp/PageDown/T/U/J/K/P/N/0/空格/[]/Ctrl+Z 等。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { App } from '../src/core/App.js';

/** 用最小桩触发 App._bindInput 注册的 keydown 处理（不构造渲染器 / DOM） */
function keyRig() {
  const handlers = {};
  const prevWindow = globalThis.window;
  globalThis.window = {
    addEventListener(type, fn) { handlers[type] = fn; },
  };
  const calls = [];
  const a = Object.create(App.prototype);
  a._keys = new Set();
  a.tool = 'inspect';
  a.shiftDown = false; a.altDown = false;
  a.roadElev = 0;
  a._selVehicleId = -1;
  a._drag = null;
  a.ui = { _inspectCell: -1, _inspectVehicleId: -1, cycleSpeed() {}, syncTool() {}, toast() {} };
  a.renderer = { domElement: { addEventListener() {}, dispatchEvent() {} } };
  a.setTool = (tool, opts) => { calls.push(['setTool', tool, opts]); a.tool = tool; };
  a.setTransitTool = (kind) => { calls.push(['setTransitTool', kind]); a.transitKind = kind; a.tool = 'transit'; };
  a.cycleRoadSnap = () => calls.push(['cycleRoadSnap']);
  a.toggleStraightRoad = () => calls.push(['toggleStraightRoad']);
  a.startOneWayDraw = () => calls.push(['startOneWayDraw']);
  a.setRoadElev = (n) => calls.push(['setRoadElev', n]);
  a.upgradeSelectedFacility = () => calls.push(['upgrade']);
  a.rotateInterchange = (n) => calls.push(['rotateInterchange', n]);
  a.cycleView = (d) => calls.push(['cycleView', d]);
  a.setViewMode = (m) => calls.push(['setViewMode', m]);
  a.togglePause = () => calls.push(['togglePause']);
  a.undo = () => calls.push(['undo']);
  a.redo = () => calls.push(['redo']);
  a._bindInput();
  const press = (key, extra = {}) => {
    const ev = { key, target: null, preventDefault() {}, ...extra };
    handlers.keydown(ev);
    return ev;
  };
  const release = (key) => handlers.keyup && handlers.keyup({ key });
  const restore = () => { globalThis.window = prevWindow; };
  return { press, release, calls, restore, handlers, app: a };
}

test('快捷键精简：I / B / 4-8 不再切换工具（只保留 Esc 取消）', () => {
  const r = keyRig();
  try {
    for (const k of ['b', 'i', '4', '5', '6', '7', '8']) {
      r.calls.length = 0;
      r.press(k);
      assert.deepEqual(r.calls, [], `按 ${k} 不应再切换工具 / 线路类型（实际 ${JSON.stringify(r.calls)}）`);
    }
    // Esc 仍然回到查看工具
    r.calls.length = 0;
    r.press('Escape');
    assert.deepEqual(r.calls, [['setTool', 'inspect', undefined]], 'Esc 仍回查看工具');
  } finally { r.restore(); }
});

test('快捷键保留：1/2/3 道路、C/V/X 分区、T/U/J/K 工具、G/L/H/PageUp/PageDown、P 升级、R 立交旋转', () => {
  const r = keyRig();
  try {
    const expectOne = (key, want, extra) => {
      r.calls.length = 0;
      r.press(key, extra);
      assert.deepEqual(r.calls, [want], `按 ${key} 应触发 ${JSON.stringify(want)}`);
    };
    expectOne('1', ['setTool', 'road', { roadType: 1 }]);
    expectOne('2', ['setTool', 'road', { roadType: 2 }]);
    expectOne('3', ['setTool', 'road', { roadType: 3 }]);
    expectOne('c', ['setTool', 'zone', { zoneType: 2 }]);
    expectOne('v', ['setTool', 'zone', { zoneType: 3 }]);
    expectOne('x', ['setTool', 'dezone', undefined]);
    expectOne('g', ['cycleRoadSnap']);
    expectOne('l', ['toggleStraightRoad']);
    expectOne('PageUp', ['setRoadElev', 1]);
    expectOne('PageDown', ['setRoadElev', -1]);
    expectOne('t', ['setTool', 'signal', undefined]);
    expectOne('u', ['startOneWayDraw']);
    expectOne('j', ['setTool', 'laneedit', undefined]);
    expectOne('k', ['setTool', 'nodeedit', undefined]);
    expectOne('p', ['upgrade']);
    // H 切换道路高度：不切工具，只同步界面并提示
    r.calls.length = 0;
    r.press('h');
    assert.equal(r.app.roadElev, 1, 'H 把道路高度切到高架 1 级');
    assert.ok(!r.calls.some((c) => c[0] === 'setTool'), 'H 只切高度，不切换工具');
    // 非立交工具下 R 不旋转
    r.calls.length = 0;
    r.press('r');
    assert.deepEqual(r.calls, [], '非立交工具下 R 不旋转');
    r.app.tool = 'interchange';
    r.calls.length = 0;
    r.press('r');
    assert.deepEqual(r.calls, [['rotateInterchange', 1]], '立交工具下 R 旋转模板');
    r.app.tool = 'inspect';
    expectOne('n', ['cycleView', 1]);
    expectOne('N', ['cycleView', -1], { shiftKey: true });
    expectOne('0', ['setViewMode', 'none']);
    expectOne(' ', ['togglePause']);
    expectOne('z', ['undo'], { ctrlKey: true });
    expectOne('z', ['redo'], { ctrlKey: true, shiftKey: true });
    expectOne('y', ['redo'], { ctrlKey: true });
  } finally { r.restore(); }
});

test('底栏按钮不再显示 I / B / 4-8 快捷键角标与悬停提示', () => {
  const ui = fs.readFileSync(new URL('../src/ui/UIManager.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.ok(!ui.includes('class="ck"'), '底栏按钮不再渲染 .ck 快捷键角标');
  assert.ok(!ui.includes('查看信息（I）'), '查看按钮 tooltip 不再写（I）');
  assert.ok(!ui.includes('交通与路网（B）'), '交通按钮 tooltip 不再写（B）');
  assert.ok(!ui.includes('4/5/6/7/8'), '公交按钮 tooltip 不再写 4/5/6/7/8');
  assert.ok(!css.includes('.cat .ck'), '样式表移除 .ck 角标规则');
  // App 的 keydown 处理里不再出现 I / B / 4-8 绑定
  const app = fs.readFileSync(new URL('../src/core/App.js', import.meta.url), 'utf8');
  const kd = app.slice(app.indexOf("window.addEventListener('keydown'"), app.indexOf("window.addEventListener('keyup'"));
  for (const bad of ["k === 'b'", "k === 'i'", "k === '4'", "k === '5'", "k === '6'", "k === '7'", "k === '8'"]) {
    assert.ok(!kd.includes(bad), `keydown 不应再绑定 ${bad}`);
  }
});

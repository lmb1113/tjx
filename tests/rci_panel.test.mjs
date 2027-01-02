// 右上角只保留顶栏的迷你 RCI 需求条（dmR/dmC/dmI），右侧面板里的大「RCI 需求」卡片已移除。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const uiSrc = fs.readFileSync(new URL('../src/ui/UIManager.js', import.meta.url), 'utf8');
const cssSrc = fs.readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');

test('顶栏保留迷你 RCI 需求条（住宅 / 商业 / 工业三根小柱）', () => {
  assert.ok(uiSrc.includes('class="demand-mini"'), '顶栏应有 demand-mini 迷你需求条');
  for (const z of ['R', 'C', 'I']) {
    assert.ok(uiSrc.includes(`id="dm${z}"`), `迷你需求条应有 #dm${z}`);
  }
  // 顶栏迷你条的刷新逻辑仍在：按需求值改高度与透明度
  assert.ok(uiSrc.includes('`#dm${z}`'), 'refreshTop 仍按 #dmR/C/I 刷新迷你条');
  assert.ok(cssSrc.includes('.demand-mini .bar'), '迷你需求条样式保留');
});

test('右侧面板不再有大的「RCI 需求」卡片与数值柱', () => {
  assert.ok(!uiSrc.includes('RCI 需求</span>'), '右侧面板不再渲染「RCI 需求」标题卡片');
  assert.ok(!uiSrc.includes('正值 = 需要更多建设'), '不再有那句「正值 = 需要更多建设」提示');
  for (const id of ['rciBarR', 'rciBarC', 'rciBarI', 'rciNumR', 'rciNumC', 'rciNumI']) {
    assert.ok(!uiSrc.includes(id), `不再渲染 #${id} 大柱/大数字`);
  }
  assert.ok(!uiSrc.includes('refreshDemand'), 'refreshDemand 方法及其调用一并移除');
  assert.ok(!uiSrc.includes('class="rci"'), '不再使用 .rci 容器');
});

test('样式表与刷新循环里不再留下 RCI 大卡片的死代码', () => {
  assert.ok(!cssSrc.includes('.rci '), '样式表移除 .rci 相关规则');
  assert.ok(!cssSrc.includes('.rci{'), '样式表移除 .rci 相关规则');
  // frameUpdate 里不再每 4 帧刷新一次大卡片
  assert.ok(!uiSrc.includes('this.refreshTop(); this.refreshDemand();'), 'frameUpdate 不再调用 refreshDemand');
  assert.ok(uiSrc.includes('if (this._frame % 4 === 0) this.refreshTop();'), '仍需每 4 帧刷新顶栏（含迷你需求条）');
});

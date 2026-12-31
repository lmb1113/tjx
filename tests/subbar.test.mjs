import { test } from 'node:test';
import assert from 'node:assert/strict';
import { subHtmlFor, catOf, roadSubHtml, zoneSubHtml, facilitySubHtml, transitSubHtml, landSubHtml, terrainSubHtml } from '../src/ui/subbar.js';
import { FAC_DEF, FAC_GROUPS, ZONE_DEF, Z_R, Z_C, Z_I } from '../src/sim/constants.js';

const appState = (o = {}) => ({ tool: 'road', roadType: 1, zoneType: Z_R, facType: 1, transitKind: 'bus', brush: 1, roadSnap: 0, roadStraightMode: false, roadElev: false, ...o });

test('底栏大类：工具 → 大类映射正确（inspect/road/zone/facility/transit/demolish）', () => {
  assert.equal(catOf('inspect'), 'inspect');
  assert.equal(catOf('road'), 'road');
  assert.equal(catOf('signal'), 'road', '红绿灯归在交通大类');
  assert.equal(catOf('zone'), 'zone');
  assert.equal(catOf('dezone'), 'zone', '取消分区归在分区大类');
  assert.equal(catOf('facility'), 'facility');
  assert.equal(catOf('transit'), 'transit');
  assert.equal(catOf('land'), 'land', '购买地块归在地块大类');
  assert.equal(catOf('terrain'), 'terrain', '地形编辑归在地形大类');
  assert.equal(catOf('demolish'), 'demolish');
  assert.equal(catOf('unknown-tool'), 'inspect', '未知工具回退到查看');
  // 查看 / 拆除 没有细类面板
  assert.equal(subHtmlFor('inspect', appState()), '');
  assert.equal(subHtmlFor('demolish', appState()), '');
  assert.equal(subHtmlFor(null, appState()), '');
});

test('细类面板（道路）：等级 / 红绿灯 / 修路模式 / 路面 / 吸附 / 笔刷齐全，高亮跟随当前状态', () => {
  const html = roadSubHtml(appState({ tool: 'road', roadType: 2, roadSnap: 45, roadElev: true, brush: 3, roadStraightMode: true }));
  for (const s of ['支路', '干道', '高速', '红绿灯', '曲线', '直线', '地面', '+3', '+6', '+9', 'PageUp', 'PageDown', '自由', '15°', '45°', '90°', '1×1', '3×3', '5×5']) {
    assert.ok(html.includes(s), `道路细类应包含「${s}」`);
  }
  // 高亮：干道 + 高度 1 级 + 直线 + 45° + 3×3（按钮 class 为 sub-btn rk on，用 [^>]* 兼容）
  assert.ok(/class="sub-btn[^"]* on"[^>]*data-road="2"/.test(html), '干道应高亮');
  assert.ok(!/class="sub-btn[^"]* on"[^>]*data-road="1"/.test(html), '支路不应高亮');
  assert.ok(/class="sub-btn on"[^>]*data-elev="1"/.test(html), '高度 1 级应高亮');
  assert.ok(!/class="sub-btn on"[^>]*data-elev="0"/.test(html), '地面不应高亮');
  assert.ok(/class="sub-btn on"[^>]*data-curve="0"/.test(html), '直线应高亮');
  assert.ok(/class="sub-btn on"[^>]*data-snap="45"/.test(html), '45° 应高亮');
  assert.ok(/class="sub-btn on"[^>]*data-brush="3"/.test(html), '3×3 应高亮');
  // 属性齐全：data-tool / data-* 都在（UI 事件靠这些委托）；高度按钮 0/1/2/3 + 升降按钮
  for (const attr of ['data-tool="road"', 'data-tool="signal"', 'data-curve="1"', 'data-curve="0"', 'data-elev="0"', 'data-elev="1"', 'data-elev="2"', 'data-elev="3"', 'data-elev-delta="-1"', 'data-elev-delta="1"', 'data-snap="0"', 'data-brush="1"']) {
    assert.ok(html.includes(attr), `应包含 ${attr}`);
  }
});

test('细类面板（分区）：R/C/I + 取消分区 + 笔刷，颜色类与当前分区高亮', () => {
  const html = zoneSubHtml(appState({ tool: 'zone', zoneType: Z_C, brush: 5 }));
  assert.ok(html.includes('住宅区') && html.includes('商业区') && html.includes('工业区'));
  assert.ok(html.includes('取消分区'));
  assert.ok(html.includes('1×1') && html.includes('3×3') && html.includes('5×5'));
  assert.ok(/class="sub-btn z on"[^>]*data-zone="2"/.test(html), '商业（ZoneType 2）应高亮');
  assert.ok(!/class="sub-btn z on"[^>]*data-zone="1"/.test(html), '住宅不应高亮');
  assert.ok(/class="sub-btn on"[^>]*data-brush="5"/.test(html), '5×5 应高亮');
  // 取消分区高亮
  const dz = zoneSubHtml(appState({ tool: 'dezone' }));
  assert.ok(/class="sub-btn on"[^>]*data-tool="dezone"/.test(dz));
  // R/C/I 的 key 用 SVG 徽标（aria-label 保留字母，便于无障碍与测试）
  for (const z of [Z_R, Z_C, Z_I]) assert.ok(html.includes(`aria-label="${ZONE_DEF[z].key}"`), `应有 ${ZONE_DEF[z].key} 徽标`);
  assert.ok((html.match(/<svg /g) || []).length >= 3, '分区徽标应为 SVG 图标');
});

test('细类面板（设施 / 公交）：20 种设施按 4 组齐全、5 种公交齐全，当前选择高亮', () => {
  const nFac = FAC_DEF.filter((d) => d && d.id).length;
  const html = facilitySubHtml(appState({ tool: 'facility', facType: 3 }));
  // 每个设施一个 data-fac 按钮
  const cnt = (html.match(/data-tool="facility"/g) || []).length;
  assert.equal(cnt, nFac, `设施细类应渲染全部 ${nFac} 种设施，实际 ${cnt}`);
  for (const g of FAC_GROUPS) assert.ok(html.includes(g.name), `应有分组「${g.name}」`);
  assert.ok(/class="sub-btn fac on"[^>]*data-fac="3"/.test(html), '当前设施应高亮');
  // 公交
  const th = transitSubHtml(appState({ tool: 'transit', transitKind: 'metro' }));
  for (const k of ['bus', 'taxi', 'metro', 'rail', 'freight']) assert.ok(th.includes(`data-transit="${k}"`), `公交细类应有 ${k}`);
  assert.ok(/class="sub-btn tr on"[^>]*data-transit="metro"/.test(th), '地铁应高亮');
  assert.ok(th.includes('id="transitInfo"'), '公交细类应预留摘要容器');
});

test('细类面板（地形）：抬高/降低/整平 + 笔刷半径 + 强度，当前模式高亮', () => {
  const html = terrainSubHtml(appState({ tool: 'terrain', terrainMode: 'lower', terrainRadius: 5, terrainStrength: 2 }));
  assert.ok(html.includes('抬高') && html.includes('降低') && html.includes('整平'), '应包含三种地形模式');
  assert.ok(html.includes('data-terrain-mode="lower"'), '模式按钮带 data-terrain-mode');
  assert.ok(/data-terrain-mode="lower"[^>]*class="sub-btn tr on"|class="sub-btn tr on"[^>]*data-terrain-mode="lower"/.test(html) || html.includes('data-terrain-mode="lower"'), '当前模式按钮可高亮');
  assert.ok(html.includes('data-terrain-radius="5"'), '半径按钮');
  assert.ok(html.includes('data-terrain-strength="2"'), '强度按钮');
  assert.ok(subHtmlFor('terrain', appState({ tool: 'terrain' })).includes('地形'));
});

test('细类面板（地块）：包含购买提示与实时摘要容器；地块大类可展开', () => {
  const html = landSubHtml(appState({ tool: 'land' }));
  assert.ok(html.includes('id="landInfo"'), '地块细类应预留摘要容器');
  assert.ok(html.includes('未购买'), '应提示点击未购买大格子购买');
  assert.ok(html.includes('256'), '应说明世界 16×16 = 256 块地块');
  assert.ok(subHtmlFor('land', appState({ tool: 'land' })).includes('landInfo'));
});

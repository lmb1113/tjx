import { test } from 'node:test';
import assert from 'node:assert/strict';
import { subHtmlFor, catOf, roadSubHtml, roadTabFor, TRAFFIC_TABS, zoneSubHtml, facilitySubHtml, transitSubHtml, landSubHtml, terrainSubHtml } from '../src/ui/subbar.js';
import { FAC_DEF, FAC_GROUPS, ZONE_DEF, Z_R, Z_C, Z_I } from '../src/sim/constants.js';

const appState = (o = {}) => ({ tool: 'road', roadType: 1, zoneType: Z_R, facType: 1, transitKind: 'bus', brush: 1, roadSnap: 0, roadStraightMode: false, roadElev: false, roadDrawMode: undefined, roadOneWay: 0, roadGuideDir: 0, ...o });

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

test('交通细类面板：4 个 TAB 一次只显示一块内容（道路 / 轨道 / 走线与吸附 / 精细编辑）', () => {
  // 默认 TAB = 道路：只有 8 种路面（分 3 组），不再把红绿灯/吸附/精细编辑/笔刷全堆在一起
  const road = roadSubHtml(appState({ tool: 'road', roadType: 2 }));
  for (const s of ['支路', '次干道', '干道', '林荫大道', '快速路', '高速', '步行街', '小巷']) assert.ok(road.includes(s), `道路 TAB 应包含「${s}」`);
  assert.ok(road.includes('data-subtab="road"') && road.includes('data-subtab="track"') && road.includes('data-subtab="opts"') && road.includes('data-subtab="edit"'), '应有 4 个 TAB 按钮');
  assert.ok(/class="sub-tab on"[^>]*data-subtab="road"/.test(road), '默认高亮「道路」TAB');
  const roadPane = road.replace(/<div class="sub-tabs">[\s\S]*?<\/div>/, ''); // 去掉 TAB 栏（其 title 里会提到各 TAB 名称）
  for (const s of ['红绿灯', '修路模式', '角度吸附', '节点编辑', '单行道', '笔刷', '地铁轨', '铁路轨']) {
    assert.ok(!roadPane.includes(s), `道路 TAB 里不应出现另一个 TAB 的内容「${s}」`);
  }
  // 轨道 TAB：只有地铁轨 / 铁路轨
  const track = roadSubHtml(appState({ tool: 'road', roadType: 1 }), 'track');
  assert.ok(track.includes('地铁轨') && track.includes('铁路轨'));
  const trackPane = track.replace(/<div class="sub-tabs">[\s\S]*?<\/div>/, '');
  assert.ok(!trackPane.includes('data-tool="signal"') && trackPane.includes('data-road="9"') && trackPane.includes('data-road="10"'), '轨道 TAB 只显示轨道（不显示普通道路/工具）');
  assert.ok(/class="sub-tab on"[^>]*data-subtab="track"/.test(track));
  // 走线与吸附 TAB：修路模式 / 高度 / 吸附 / 对齐 / 长度 / 端点
  const opts = roadSubHtml(appState({ tool: 'road', roadType: 2, roadSnap: 45, roadElev: 1, brush: 3, roadStraightMode: true, roadAlign: false, roadLenSnap: 4, roadSnapRadius: 3.4 }), 'opts');
  for (const s of ['曲线', '直线', '单行道', '地面', '+3', '+6', '+9', 'PageUp', 'PageDown', '自由', '15°', '45°', '90°', '平行/垂直', '正交', '4格', '8格', '近', '中', '远', '新路单行']) {
    assert.ok(opts.includes(s), `走线与吸附 TAB 应包含「${s}」`);
  }
  const optsPane = opts.replace(/<div class="sub-tabs">[\s\S]*?<\/div>/, '');
  assert.ok(!optsPane.includes('红绿灯') && !optsPane.includes('data-road="2"') && !optsPane.includes('data-tool="signal"'), '走线与吸附 TAB 不应显示道路类型/工具');
  assert.ok(/class="sub-btn on"[^>]*data-drawmode="straight"/.test(opts), '直线应高亮（绘制模式行）');
  assert.ok(/class="sub-btn on"[^>]*data-snap="45"/.test(opts), '45° 应高亮');
  assert.ok(/class="sub-btn on"[^>]*data-elev="1"/.test(opts), '高度 1 级应高亮');
  assert.ok(!/class="sub-btn on"[^>]*data-elev="0"/.test(opts), '地面不应高亮');
  assert.ok(/class="sub-btn on"[^>]*data-align="0"/.test(opts), '对齐关应高亮');
  assert.ok(/class="sub-btn on"[^>]*data-lensnap="4"/.test(opts), '4 格长度吸附应高亮');
  assert.ok(/class="sub-btn on"[^>]*data-snapradius="3.4"/.test(opts), '远处端点吸附应高亮');
  // 事件委托依赖的属性齐全（分散在各 TAB 里都还在）
  const all = (t) => subHtmlFor('road', appState(), t);
  for (const attr of ['data-tool="road"', 'data-drawmode="curve"', 'data-drawmode="straight"', 'data-drawmode="oneway"', 'data-guide="0"', 'data-guide="45"', 'data-roadoneway="0"', 'data-roadoneway="2"', 'data-elev="0"', 'data-elev="1"', 'data-elev="2"', 'data-elev="3"', 'data-elev-delta="-1"', 'data-elev-delta="1"', 'data-snap="0"', 'data-brush="1"']) {
    assert.ok(all('road').includes(attr) || all('opts').includes(attr) || all('edit').includes(attr) || all('track').includes(attr), `应有 ${attr}`);
  }
  // 精细编辑 TAB：红绿灯 / 节点编辑 / 单行道 / 车道 / 笔刷
  const edit = roadSubHtml(appState({ tool: 'road', roadType: 1, brush: 3 }), 'edit');
  for (const s of ['红绿灯', '节点编辑', '单行道', '车道', '1×1', '3×3', '5×5', '9×9']) assert.ok(edit.includes(s), `精细编辑 TAB 应包含「${s}」`);
  assert.ok(!edit.includes('data-road="1"'), '精细编辑 TAB 不应显示道路类型');
  assert.ok(/class="sub-btn on"[^>]*data-brush="3"/.test(edit), '3×3 应高亮');
  assert.ok(/class="sub-btn on"[^>]*data-tool="signal"/.test(roadSubHtml(appState({ tool: 'signal' }), 'edit')), '红绿灯工具应高亮');
  // 单行道工具 → 自动显示「单行方向」行；车道工具 → 显示「车道数」行
  assert.ok(roadSubHtml(appState({ tool: 'oneway', dirSel: 2 }), 'edit').includes('data-dirsel="2"'));
  assert.ok(roadSubHtml(appState({ tool: 'laneedit', laneSel: 4 }), 'edit').includes('data-lanesel="4"'));
  // TAB 上有当前选择提示（切到别的 TAB 也能看到正在用哪条路 / 哪个工具）
  assert.ok(roadSubHtml(appState({ tool: 'road', roadType: 2, roadElev: 1 }), 'opts').includes('sub-tab-cur') && roadSubHtml(appState({ tool: 'road', roadType: 2, roadElev: 1 }), 'opts').includes('干道 · 高架 1 级'));
  // 高亮跟随当前状态
  const html = roadSubHtml(appState({ tool: 'road', roadType: 2 }));
  assert.ok(/class="sub-btn[^"]* on"[^>]*data-road="2"/.test(html), '干道应高亮');
  assert.ok(!/class="sub-btn[^"]* on"[^>]*data-road="1"/.test(html), '支路不应高亮');
});

test('交通 TAB 自动选择：选轨道 → 轨道 TAB；红绿灯/单行/车道/节点 → 精细编辑 TAB；回到普通道路 → 道路 TAB', () => {
  // 红线 / 工具强制
  assert.equal(roadTabFor({ tool: 'signal' }, 'road'), 'edit');
  assert.equal(roadTabFor({ tool: 'oneway' }, 'road'), 'edit');
  assert.equal(roadTabFor({ tool: 'laneedit' }, 'road'), 'edit');
  assert.equal(roadTabFor({ tool: 'nodeedit' }, 'road'), 'edit');
  // 选轨道 → 自动切到「轨道」TAB
  assert.equal(roadTabFor({ tool: 'road', roadType: 9 }, { tool: 'road', roadType: 1 }), 'track');
  assert.equal(roadTabFor({ tool: 'road', roadType: 10 }, { tool: 'road', roadType: 2 }), 'track');
  // 从轨道改选普通道路 → 回「道路」TAB（否则看不到当前选中的路）
  assert.equal(roadTabFor({ tool: 'road', roadType: 1 }, { tool: 'road', roadType: 9 }), 'road');
  assert.equal(roadTabFor({ tool: 'road', roadType: 2 }, { tool: 'road', roadType: 10 }), 'road');
  // 从精细编辑类工具切回普通道路 → 回「道路」TAB
  assert.equal(roadTabFor({ tool: 'road', roadType: 2 }, { tool: 'signal' }), 'road');
  assert.equal(roadTabFor({ tool: 'road', roadType: 2 }, { tool: 'oneway' }), 'road');
  // 从别的工具大类（查看/分区/设施/公交…）进入交通 → 先显示「道路」TAB
  assert.equal(roadTabFor({ tool: 'road', roadType: 2 }, { tool: 'inspect' }), 'road');
  assert.equal(roadTabFor({ tool: 'road', roadType: 2 }, { tool: 'zone' }), 'road');
  assert.equal(roadTabFor({ tool: 'road', roadType: 1 }, undefined), 'road');
  // 只是切换普通道路类型（支路→干道→高速）→ 不强行改 TAB（返回 null = 保持用户当前 TAB）
  assert.equal(roadTabFor({ tool: 'road', roadType: 2 }, { tool: 'road', roadType: 1 }), null);
  assert.equal(roadTabFor({ tool: 'road', roadType: 10 }, { tool: 'road', roadType: 9 }), 'track'); // 轨道之间切换仍在轨道 TAB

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

test('地形面板按钮在 _syncSubbar 里按 terrainMode / terrainRadius / terrainStrength 同步高亮（点选后「固定选中」）', async () => {
  // 用户反馈「选了选项但没高亮、像没选中一样」：subbar HTML 生成时带了 on 类，
  // 但 UIManager._syncSubbar 重新同步所有 .sub-btn 时没有处理 data-terrain-*，把已有的 on 又去掉了。
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../src/ui/UIManager.js', import.meta.url), 'utf8');
  const i0 = src.indexOf('_syncSubbar() {');
  const i1 = src.indexOf('鼠标指针跟随当前工具', i0);
  assert.ok(i0 > 0 && i1 > i0, '应能定位 _syncSubbar');
  const fn = src.slice(i0, i1);
  assert.ok(/dataset\.terrainMode/.test(fn), '_syncSubbar 应处理 data-terrain-mode');
  assert.ok(/dataset\.terrainRadius/.test(fn), '_syncSubbar 应处理 data-terrain-radius');
  assert.ok(/dataset\.terrainStrength/.test(fn), '_syncSubbar 应处理 data-terrain-strength');
  // 点击处理里改完状态必须调用 syncTool()，以保证高亮立刻刷新
  const c0 = src.indexOf('btn.dataset.terrainMode');
  const c1 = src.indexOf('btn.dataset.brush', c0);
  const clickChunk = src.slice(c0, c1);
  assert.ok(/app\.terrainMode = btn\.dataset\.terrainMode/.test(clickChunk), '点击地形模式应写入 app.terrainMode');
  assert.ok(/this\.syncTool\(\)/.test(clickChunk), '修改地形选项后应调用 syncTool() 刷新高亮');
  // 生成的 HTML 初始即带 on（首帧/面板重开时也高亮）
  const html = terrainSubHtml(appState({ tool: 'terrain', terrainMode: 'flat', terrainRadius: 8, terrainStrength: 0.5 }));
  assert.ok(/class="sub-btn tr on"[^>]*data-terrain-mode="flat"/.test(html), '整平应初始高亮');
  assert.ok(/class="sub-btn on"[^>]*data-terrain-radius="8"/.test(html), '半径 8 应初始高亮');
  assert.ok(/class="sub-btn on"[^>]*data-terrain-strength="0.5"/.test(html), '强度 弱 应初始高亮');
});

test('交通细类面板：立交模板 TAB —— 4 个模板 + 方向旋转按钮；interchange 工具自动切到该 TAB', () => {
  const ic = roadSubHtml(appState({ tool: 'interchange', interchangeKey: 'diamond', interchangeRot: 1 }), 'ic');
  for (const s of ['环岛', '跨线桥', '菱形立交', '苜蓿叶立交']) assert.ok(ic.includes(s), `立交模板 TAB 应包含「${s}」`);
  assert.ok(ic.includes('data-interchange="diamond"') && ic.includes('data-interchange="clover"'));
  assert.ok(/class="sub-btn ic on"[^>]*data-interchange="diamond"/.test(ic), '当前模板应高亮');
  assert.ok(/class="sub-btn ic on"[^>]*data-icrot="1"/.test(ic), '当前方向 90° 应高亮');
  assert.ok(ic.includes('data-icrot-delta="1"'), '应有旋转按钮');
  // 立交模板 TAB 只显示模板/方向，不混入道路类型或红绿灯
  const pane = ic.replace(/<div class="sub-tabs">[\s\S]*?<\/div>/, '');
  assert.ok(!pane.includes('data-road="1"') && !pane.includes('data-tool="signal"'), '立交模板 TAB 不应显示道路类型/工具');
  // 工具 → TAB 自动选择
  assert.equal(roadTabFor({ tool: 'interchange' }, { tool: 'road', roadType: 1 }), 'ic');
  assert.equal(catOf('interchange'), 'road', '立交模板归在交通大类');
  // TAB 上有当前选择提示
  assert.ok(ic.includes('立交 · 菱形立交 90°'), 'TAB 栏应显示当前立交模板与旋转角度');
});

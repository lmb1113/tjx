import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  iconSvg, iconKey, hasIcon, iconNames, iconBody,
  CAT_ICON, VIEW_ICON, TRANSIT_ICON, MENU_ICON,
} from '../src/ui/icons.js';
import { VIEW_KEYS, VIEWS } from '../src/sim/views.js';
import { FAC_DEF, FAC_GROUPS, ROAD_ORDER, ROAD_DEF } from '../src/sim/constants.js';
import { subHtmlFor, catOf } from '../src/ui/subbar.js';

const appState = (o = {}) => ({ tool: 'facility', roadType: 1, zoneType: 1, facType: 1, transitKind: 'bus', brush: 1, roadSnap: 0, roadStraightMode: false, roadElev: 0, ...o });

test('图标库：全部图标非空且为合法 SVG 片段（无重复属性、无未替换模板）', () => {
  const names = iconNames();
  assert.ok(names.length >= 60, '图标数量应足够（底栏/视图/设施/公交）：' + names.length);
  for (const k of names) {
    const body = iconBody(k);
    assert.ok(typeof body === 'string' && body.length > 12, `${k} 图标内容过短`);
    assert.ok(!/undefined|NaN|\$\{/.test(body), `${k} 含未替换片段`);
    // 标签内不允许重复属性（浏览器会整张拒绝解析）
    const tags = body.match(/<[a-zA-Z][^>]*>/g) || [];
    assert.ok(tags.length > 0, `${k} 应有 SVG 标签`);
    for (const t of tags) {
      const attrs = [...t.matchAll(/([a-zA-Z\-:]+)="/g)].map((m) => m[1]);
      const seen = new Set(); const dup = [];
      for (const a of attrs) { if (seen.has(a)) dup.push(a); seen.add(a); }
      assert.equal(dup.length, 0, `${k} 标签存在重复属性 ${dup.join(',')}：${t.slice(0, 60)}`);
    }
    const svg = iconSvg(k, 16);
    assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'), `${k} 应输出完整 svg`);
    assert.ok(svg.includes('viewBox="0 0 24 24"') && svg.includes('currentColor'), `${k} 应统一 24 网格 + currentColor`);
  }
  // 未知名称回落到 help，不抛错
  assert.equal(iconKey('不存在的图标'), 'help');
  assert.equal(hasIcon('不存在的图标'), false);
  assert.ok(iconSvg('不存在的图标').includes('<svg '));
});

test('图标映射：底栏大类 / 18 个数据视图 / 5 种公交 / 菜单项 全部有独立图标', () => {
  // 底栏 8 大类
  for (const c of ['inspect', 'road', 'zone', 'facility', 'transit', 'land', 'terrain', 'demolish']) {
    assert.ok(hasIcon(CAT_ICON[c]), `底栏大类 ${c} 缺少图标`);
    assert.equal(catOf(c), c);
  }
  // 视图：每个 VIEW_KEYS 都有图标，且不同视图不共用同一图标（去重后数量 = 视图数）
  const vIcons = new Set();
  for (const k of VIEW_KEYS) {
    assert.ok(hasIcon(VIEW_ICON[k]), `视图 ${k} 缺少图标`);
    vIcons.add(iconKey(VIEW_ICON[k]));
  }
  assert.equal(vIcons.size, VIEW_KEYS.length, '每个数据视图应有各自独立的图标');
  assert.equal(VIEWS.length, VIEW_KEYS.length);
  // 公交 5 种
  for (const k of ['bus', 'taxi', 'metro', 'rail', 'freight']) assert.ok(hasIcon(TRANSIT_ICON[k]), `公交 ${k} 缺少图标`);
  assert.equal(new Set(Object.values(TRANSIT_ICON).map(iconKey)).size, 5, '5 种公交图标应各不相同');
  // 菜单项
  for (const k of Object.keys(MENU_ICON)) assert.ok(hasIcon(MENU_ICON[k]), `菜单图标缺少：${k}`);
});

test('设施图标：25 种设施各有独立 SVG 图标，细类面板输出图标而不是单字', () => {
  const facs = FAC_DEF.filter((d) => d && d.id);
  assert.ok(facs.length >= 25);
  const keys = new Set();
  for (const d of facs) {
    assert.ok(hasIcon(d.key), `设施 ${d.key}（${d.name}）缺少图标`);
    keys.add(iconKey(d.key));
  }
  assert.equal(keys.size, facs.length, '每种设施应有独立图标');
  const html = subHtmlFor('facility', appState({ facType: 3 }));
  assert.ok((html.match(/<svg /g) || []).length >= facs.length, '设施按钮应全部使用 SVG 图标');
  assert.ok(/class="sub-btn fac on"[^>]*data-fac="3"/.test(html));
  // 分区 / 公交 细类面板也用 SVG
  const zh = subHtmlFor('zone', appState({ tool: 'zone' }));
  assert.ok((zh.match(/<svg /g) || []).length >= 3, '分区 R/C/I 应使用 SVG 图标');
  assert.ok(zh.includes('aria-label="R"') && zh.includes('aria-label="C"') && zh.includes('aria-label="I"'));
  const th = subHtmlFor('transit', appState({ tool: 'transit' }));
  assert.ok((th.match(/<svg /g) || []).length >= 5, '5 种公交按钮应使用 SVG 图标');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CURSORS, cursorKeyFor, cursorCss } from '../src/ui/cursors.js';

// 分区/公交类光标用高饱和底色（本身就是深色主体），其余必须带深色本体
const SKIP_DARK = new Set(['zoneR', 'zoneC', 'zoneI', 'transit_bus', 'transit_taxi', 'transit_freight', 'transit_metro', 'transit_rail', 'road']);

test('鼠标指针：每个工具都有专属光标，且是合法 data URL SVG（带热点）', () => {
  const keys = Object.keys(CURSORS);
  assert.ok(keys.length >= 12, `光标种类应足够多，实际 ${keys.length}`);
  for (const k of keys) {
    const c = CURSORS[k];
    assert.ok(c.url.startsWith('data:image/svg+xml;charset=utf-8,'), `${k} 应是内联 SVG data URL`);
    const raw = decodeURIComponent(c.url.split(',')[1]);
    assert.ok(raw.startsWith('<svg') && raw.includes('</svg>'), `${k} 应是完整 SVG`);
    assert.ok(Number.isFinite(c.hx) && Number.isFinite(c.hy), `${k} 应有热点坐标`);
    assert.ok(c.hx >= 0 && c.hx <= 36 && c.hy >= 0 && c.hy <= 36, `${k} 热点应在画布内`);
    // 必须带白描边，才能在浅色白模地面上看清；且要有实体填充（不是只有线框）
    assert.ok(/stroke="#ffffff"/.test(raw), `${k} 应有白色描边`);
    assert.ok(/fill="#[0-9a-fA-F]{6}"/.test(raw), `${k} 应有实体填充`);
  }
  const css = cursorCss('demolish');
  assert.ok(/^url\("data:image\/svg\+xml/.test(css), 'cursorCss 应输出 url(...) 形式');
  assert.ok(/31 21, pointer$/.test(css), '拆除光标热点应在铲刀前缘 (31,21)');
});

test('鼠标指针：SVG 合法（同一标签不得有重复属性）且能成功解码为图片', () => {
  for (const k of Object.keys(CURSORS)) {
    const raw = decodeURIComponent(CURSORS[k].url.split(',')[1]);
    const tags = raw.match(/<[a-zA-Z][^>]*>/g) || [];
    assert.ok(tags.length > 0, `${k} 应有 SVG 标签`);
    for (const t of tags) {
      const attrs = [...t.matchAll(/([a-zA-Z\-:]+)="/g)].map((m) => m[1]);
      const seen = new Set();
      const dups = [];
      for (const a of attrs) { if (seen.has(a)) dups.push(a); seen.add(a); }
      assert.equal(dups.length, 0, `${k} 的标签存在重复属性 ${dups.join(',')}（浏览器会整张拒绝解析）：${t.slice(0, 80)}`);
    }
    // 不含无描边的散落正文（防止模板字符串拼接错位）
    assert.ok(!/undefined|NaN|\$\{/.test(raw), `${k} 不应包含未替换的模板片段`);
  }
});

test('鼠标指针：工具 → 光标映射正确（拆除=推土机，查看=放大镜，分区/公交按类型区分）', () => {
  assert.equal(cursorKeyFor('demolish'), 'demolish');
  assert.equal(cursorKeyFor('inspect'), 'inspect');
  assert.equal(cursorKeyFor('road'), 'road');
  assert.equal(cursorKeyFor('zone', { zoneType: 1 }), 'zoneR');
  assert.equal(cursorKeyFor('zone', { zoneType: 2 }), 'zoneC');
  assert.equal(cursorKeyFor('zone', { zoneType: 3 }), 'zoneI');
  assert.equal(cursorKeyFor('dezone'), 'dezone');
  assert.equal(cursorKeyFor('facility'), 'facility');
  assert.equal(cursorKeyFor('signal'), 'signal');
  assert.equal(cursorKeyFor('terrain'), 'terrain', '地形编辑用铁锹+土坡光标');
  assert.equal(cursorKeyFor('transit', { transitKind: 'bus' }), 'transit_bus');
  assert.equal(cursorKeyFor('transit', { transitKind: 'taxi' }), 'transit_taxi');
  assert.equal(cursorKeyFor('transit', { transitKind: 'metro' }), 'transit_metro');
  assert.equal(cursorKeyFor('transit', { transitKind: 'rail' }), 'transit_rail');
  assert.equal(cursorKeyFor('transit', { transitKind: 'unknown' }), 'transit_bus', '未知类型应回退到公交光标');
  assert.equal(cursorKeyFor('weird'), 'inspect', '未知工具应回退到查看光标');
  // 推土机与放大镜是不同的图形
  assert.notEqual(CURSORS.demolish.url, CURSORS.inspect.url);
  // 拖拽作业态与静止态不同（扬尘 + 运动线）
  assert.notEqual(CURSORS.demolish.url, CURSORS.demolishActive.url);
});

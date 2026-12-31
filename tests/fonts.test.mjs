import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FONTS, FONT_BY_KEY, DEFAULT_FONT } from '../src/ui/fonts.js';

test('界面字体方案：key 唯一、每套都有完整的 sans/mono/display/ui 回退链', () => {
  assert.ok(FONTS.length >= 4, '至少提供 4 套字体方案');
  assert.equal(new Set(FONTS.map((f) => f.key)).size, FONTS.length, 'key 不能重复');
  assert.ok(FONT_BY_KEY[DEFAULT_FONT], '默认字体必须在表内');
  for (const f of FONTS) {
    assert.ok(f.name && f.desc, `${f.key} 应有名称与说明`);
    for (const k of ['sans', 'mono', 'display', 'ui']) {
      assert.ok(typeof f[k] === 'string' && f[k].length > 10, `${f.key}.${k} 应给出字体回退链`);
    }
    assert.ok(/sans-serif|system-ui|monospace/.test(f.sans), `${f.key}.sans 应以通用族结尾`);
    assert.ok(/monospace/.test(f.mono), `${f.key}.mono 应以 monospace 结尾`);
  }
  // 至少有一家本地打包的 web 字体（Rajdhani / Inter / JetBrains Mono）
  assert.ok(FONTS.some((f) => /Rajdhani/.test(f.display)), '应有 Rajdhani 展示字体方案');
  assert.ok(FONTS.some((f) => /Inter/.test(f.sans)), '应有 Inter 正文字体方案');
  assert.ok(FONTS.some((f) => /JetBrains Mono/.test(f.mono)), '应有等宽字体方案');
});

// 顶栏 GitHub 图标 + 菜单「GitHub 仓库」项：图标存在、链接/新标签页、地址与仓库一致、窄屏隐藏。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { hasIcon, iconKey, iconBody, iconSvg, MENU_ICON } from '../src/ui/icons.js';

const uiSrc = fs.readFileSync(new URL('../src/ui/UIManager.js', import.meta.url), 'utf8');
const cssSrc = fs.readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
const GITHUB = 'https://github.com/lmb1113/tjx';

test('GitHub 图标已加入图标库（品牌章鱼猫剪影，当前色填充，菜单也可用）', () => {
  assert.equal(hasIcon('github'), true, 'hasIcon(github) 应为 true');
  assert.equal(iconKey('github'), 'github');
  const body = iconBody('github');
  assert.ok(body.length > 100, '应有完整的章鱼猫路径');
  assert.ok(body.includes('fill="currentColor"'), '用 currentColor 填充以跟随主题');
  const svg = iconSvg('github', 16);
  assert.ok(svg.includes('viewBox="0 0 24 24"') && svg.includes('</svg>'));
  assert.equal(MENU_ICON.github, 'github', '菜单图标映射指向 github');
});

test('顶栏 GitHub 图标是外链（新标签页 + noopener，地址指向仓库）', () => {
  assert.ok(uiSrc.includes(`export const GITHUB_URL = '${GITHUB}';`), '地址常量应指向仓库');
  const m = /<a class="icon-btn" id="btnGithub"[^>]*>/.exec(uiSrc);
  assert.ok(m, '顶栏应有 #btnGithub 图标按钮');
  const tag = m[0];
  assert.ok(tag.includes('href="${GITHUB_URL}"'), 'href 用 GITHUB_URL 常量指向仓库');
  assert.ok(tag.includes('target="_blank"'), '新标签页打开');
  assert.ok(tag.includes('rel="noopener noreferrer"'), '带 noopener noreferrer');
  assert.ok(tag.includes('${iconSvg("github", 16)}') || uiSrc.includes('${iconSvg("github", 16)}'), '按钮内渲染 GitHub SVG');
  // 位置：在顶栏右侧区、保存与菜单之间
  assert.ok(uiSrc.indexOf('id="btnGithub"') > uiSrc.indexOf('id="btnSave"'));
  assert.ok(uiSrc.indexOf('id="btnGithub"') < uiSrc.indexOf('id="btnMenu"'));
});

test('☰ 菜单新增「GitHub 仓库」项并跳转同一地址（同时有图标）', () => {
  assert.ok(uiSrc.includes("['GitHub 仓库 ↗', () => window.open(GITHUB_URL"), '菜单项使用 GITHUB_URL 打开新标签页');
  assert.ok(uiSrc.includes('MENU_ICON.github'), '菜单项带 GitHub 图标');
  // 外链样式：图标按钮是 <a>，需要 pointer-events 与无下划线；窄屏隐藏
  assert.ok(cssSrc.includes('#ui button, #ui input, #ui a, #ui .clickable { pointer-events: auto; }'), '#ui a 也要可点击');
  assert.ok(cssSrc.includes('text-decoration: none') && cssSrc.includes('.icon-btn {'), '图标按钮去掉链接下划线');
  assert.ok(cssSrc.includes('#btnGithub { display: none; }'), '窄屏（≤980px）隐藏 GitHub 图标');
});

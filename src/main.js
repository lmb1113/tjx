// 字体：本地自托管（@fontsource），先于样式应用，避免闪烁
import '@fontsource/rajdhani/latin-500.css';
import '@fontsource/rajdhani/latin-600.css';
import '@fontsource/rajdhani/latin-700.css';
import '@fontsource-variable/inter/wght.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import { loadFontKey } from './ui/fonts.js';
import './style.css';
import { App } from './core/App.js';
import { FAC_BY_KEY, FAC_DEF, FAC_MAX_LV } from './sim/constants.js';

document.documentElement.dataset.font = loadFontKey();

const canvas = document.getElementById('viewport');
const uiRoot = document.getElementById('ui');
window.__app = new App(canvas, uiRoot);
// 调试 / 自动化脚本用：暴露常量表（只读），便于批量摆放设施与检查
window.__FAC = { FAC_BY_KEY, FAC_DEF, FAC_MAX_LV };

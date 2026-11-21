// 把 src/ 的 CSS、图标、引擎和公共脚本内联进 src/pages/*.html，产出 design/visual-v10/*.html（单文件、无依赖、无外链）。
// 用法：node design/visual-v10/tools/build.mjs [页面名...]
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const rd = f => readFileSync(join(src, f), 'utf8');
const css = rd('kit.css'), sprite = rd('sprite.svg'), side = rd('sidebar.html');
const js = ['engine-data.js', 'engine-calc.js', 'ui.js'].map(rd).join('\n');
const only = process.argv.slice(2);
const pages = readdirSync(join(src, 'pages')).filter(f => f.endsWith('.html') && (!only.length || only.some(o => f.startsWith(o))));
for (const f of pages) {
  let html = readFileSync(join(src, 'pages', f), 'utf8');
  const nav = (html.match(/<!--@SIDEBAR:(\w+)-->/) || [])[1];
  html = html.replace(/<!--@SIDEBAR:\w+-->/, () => side.replace(`data-nav="${nav}"`, `data-nav="${nav}" class="on" aria-current="page"`))
    .replace('<!--@KIT_CSS-->', () => '<style>\n' + css + '</style>')
    .replace('<!--@SPRITE-->', () => '<svg class="sprite" width="0" height="0" aria-hidden="true"><defs>\n' + sprite + '</defs></svg>')
    .replace('<!--@KIT_JS-->', () => '<script>\n' + js + '</script>')
    .replace('<!doctype html>', '<!doctype html>\n<!-- 生成文件：改 src/ 后运行 node tools/build.mjs（单文件，CSS/JS/图标全部内联，无外链） -->');
  if (/<script[^>]+src=|<link[^>]+href=|https?:\/\//i.test(html)) throw new Error(f + ' 含外链');
  if (/保本|unpkg|jsdelivr|cdn\./i.test(html)) throw new Error(f + ' 含禁用词');
  writeFileSync(join(root, f), html);
  console.log('built', f, (html.length / 1024).toFixed(0) + 'KB');
}

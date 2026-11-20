// 把 src/kit*.css|js 内联进 src/pages/*.html，产出 design/views-v8/*.html（单文件、无依赖）。
// 用法：node design/views-v8/tools/build.mjs [页面名...]
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const css = readFileSync(join(src, 'kit.css'), 'utf8');
const js = ['kit-core.js', 'kit-data.js', 'kit-ui.js'].map(f => readFileSync(join(src, f), 'utf8')).join('\n');
const only = process.argv.slice(2);
const pages = readdirSync(join(src, 'pages')).filter(f => f.endsWith('.html') && !f.startsWith('_') && (!only.length || only.some(o => f.startsWith(o))));
for (const f of pages) {
  let html = readFileSync(join(src, 'pages', f), 'utf8');
  // //@INC:_x.js —— 同目录下的共享片段（下划线开头的不单独出页）
  html = html.replace(/^[ \t]*\/\/@INC:(\S+)[ \t]*$/gm, (_, n) => readFileSync(join(src, 'pages', n), 'utf8'));
  html = html.replace('<!--@KIT_CSS-->', () => '<style>\n' + css + '</style>')
             .replace('<!--@KIT_JS-->', () => '<script>\n' + js + '</script>')
             .replace('<!doctype html>', '<!doctype html>\n<!-- 生成文件：改 src/ 后运行 node tools/build.mjs（单文件，CSS/JS 全部内联，无外链） -->');
  if (/<script[^>]+src=|<link[^>]+href=/i.test(html)) throw new Error(f + ' 含外链');
  writeFileSync(join(root, f), html);
  console.log('built', f, (html.length / 1024).toFixed(0) + 'KB');
}

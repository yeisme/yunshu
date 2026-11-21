// 把 src/kit.css + src/kit.js + import map（CDN 的 SRI）内联进 src/pages/*.html，产出 design/visual-v10-3d/*.html。
// three.js 本体不内联（67 万字节 × 3 页太重）：三页共用 vendor/three.r160.min.js，缺了自动走 CDN，再缺走 2D。
// 用法：node tools/build.mjs [页面名前缀...]
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const css = readFileSync(join(src, 'kit.css'), 'utf8');
const js = readFileSync(join(src, 'kit.js'), 'utf8');
const IMPORTMAP = '<script type="importmap">{"integrity":{"https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js":"sha384-8/hf5tabFfIo0BPku31TKUvGIKpWGYaMwNtlSNqNyZzXgZCMd4lnOGWbJElML9dv"}}</script>';
const only = process.argv.slice(2);
for (const f of readdirSync(join(src, 'pages')).filter(f => f.endsWith('.html') && (!only.length || only.some(o => f.startsWith(o))))) {
  let html = readFileSync(join(src, 'pages', f), 'utf8');
  // <!--@INC:x.js--> —— 页面脚本拆成几段写在 src/pages/parts/，这里按顺序拼回去
  html = html.replace(/<!--@INC:(\S+?)-->/g, (_, n) => readFileSync(join(src, 'pages', 'parts', n), 'utf8'));
  html = html.replace('<!--@IMPORTMAP-->', () => IMPORTMAP)
    .replace('<!--@KIT_CSS-->', () => '<style>\n' + css + '</style>')
    .replace('<!--@KIT_JS-->', () => '<script>\n' + js + '</script>')
    .replace('<!doctype html>', '<!doctype html>\n<!-- 生成文件：改 src/ 后运行 node tools/build.mjs。three.js 从 vendor/ 本地加载（离线可用），缺失时走 jsDelivr（SRI 校验），再不行降级为 2D。 -->');
  if (/<script[^>]+src=|<link[^>]+href=/i.test(html)) throw new Error(f + ' 含外链');
  writeFileSync(join(root, f), html);
  console.log('built', f, (html.length / 1024).toFixed(0) + 'KB');
}

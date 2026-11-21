// 把官方 three@0.160.0 的 build/three.module.min.js 包成「经典脚本」：window.THREE = {...}
// 为什么：file:// 双击打开时，Chrome 不允许 <script type="module" src> 读本地文件（CORS: origin null），
//         经典 <script src> 不受这个限制，所以离线也能加载。字节层面只动了首尾：前面加 IIFE，末尾的 export{a as B} 改成 return {B:a}。
// 用法：node tools/vendor-three.mjs <three.module.min.js 路径>   （来源：npm pack three@0.160.0，npm 已按 registry 的 sha512 校验）
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = process.argv[2];
if (!src) throw new Error('用法：node tools/vendor-three.mjs <three.module.min.js>');
const code = readFileSync(src, 'utf8');
const sri = b => 'sha384-' + createHash('sha384').update(b).digest('base64');
const m = code.match(/export\{([^}]*)\};?\s*$/);
if (!m) throw new Error('没找到结尾的 export{...}');
if (/\bimport\s*[{(*'"]/.test(code.slice(0, m.index))) throw new Error('意外：模块里有 import');
const pairs = m[1].split(',').map(s => s.trim()).filter(Boolean).map(s => { const [a, b] = s.split(/\s+as\s+/); return JSON.stringify(b || a) + ':' + a; });
const out = '/* three.js r160 (three@0.160.0, MIT) —— 由 tools/vendor-three.mjs 从官方 build/three.module.min.js 包成经典脚本；源文件 ' + sri(code) + ' */\n' +
  'window.THREE=(function(){"use strict";\n' + code.slice(0, m.index) + '\nreturn Object.freeze({' + pairs.join(',') + '});})();\n';
writeFileSync(join(root, 'vendor', 'three.r160.min.js'), out);
console.log('exports', pairs.length, '· in', code.length, 'B', sri(code), '· out', out.length, 'B', sri(out));

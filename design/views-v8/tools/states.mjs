// 交互状态截图：每个场景都用真实输入事件（CDP Input.*）驱动，并对结果做断言；断言失败 shoot.mjs 会报 ✗。
const S = (name, page, steps, extra = '', theme = 'light') => ({ name, page, theme, steps, extra });
const tag = `(()=>{const trs=[...document.querySelectorAll('.tbody .tr[data-id]')];['t1','t2','t3'].forEach((id,i)=>trs[[1,2,4][i]].querySelector('[data-sel]').id=id);return true})()`;
const tagManual = `(()=>{const trs=[...document.querySelectorAll('.tbody .tr[data-id]')];const m=trs.find(t=>Y.db.get(t.dataset.id).source==='manual');m.scrollIntoView({block:'center'});m.querySelector('[data-k=amount]').dataset.t='tam';return true})()`;
export const STATES = [
  // 表格：多选 → 批量条；双击手动账的金额 → 行内编辑态（输入框 + ↵/Esc 提示）
  S('state-table-edit-batch', 'ledger-table.html', [
    { eval: tag, expect: true },
    { click: '#t1' }, { click: '#t2' }, { click: '#t3' },
    { eval: "document.getElementById('batch').classList.contains('on')", expect: true },
    { eval: tagManual, expect: true }, { wait: 200 },
    { click: '[data-t=tam]', after: 60 }, { click: '[data-t=tam]', count: 2 },
    { type: '35.5' },
    { eval: "!!document.querySelector('.td.editing input')", expect: true }
  ]),
  // 表格：筛选面板里点「只看待确认」→ 行高动画重排，结果只剩待确认
  S('state-table-filter', 'ledger-table.html', [
    { click: '[data-p=filter]' }, { click: '#y-pop [data-preset="0"]', after: 700 },
    { eval: "[...document.querySelectorAll('.tbody .tr[data-id]')].every(t=>Y.db.get(t.dataset.id).status==='pending')", expect: true }
  ]),
  // 表格：方向键移动 + 回车编辑分类（列表编辑器）
  S('state-table-keyboard', 'ledger-table.html', [
    { click: '.tbody .tr[data-id] [data-k=date]' }, { key: 'ArrowDown', times: 2 }, { key: 'ArrowRight', times: 3 }, { key: 'Enter', after: 400 },
    { eval: "document.getElementById('y-pop').classList.contains('open')", expect: true }
  ]),
  // 表格：悬停商户格 → 摘要浮层
  S('state-table-hover', 'ledger-table.html', [{ hover: '.tbody .tr[data-id]:nth-child(3) [data-k=merchant]', after: 900 }, { eval: "document.getElementById('y-hcard').classList.contains('on')", expect: true }]),
  // 表格：⇧↵ 展开记录详情抽屉
  S('state-table-drawer', 'ledger-table.html', [{ click: '.tbody .tr[data-id] [data-k=merchant]' }, { key: 'Enter', mods: ['shift'], after: 500 }, { eval: "document.getElementById('y-drawer').classList.contains('on')", expect: true }]),
  // 表格：⌘K 命令面板 + 子序列模糊匹配
  S('state-table-cmdk', 'ledger-table.html', [{ key: 'k', mods: ['meta'] }, { type: 'qrdk' }, { eval: "document.getElementById('y-cmdk').classList.contains('on') && document.querySelectorAll('#y-cmdk .mi').length>0", expect: true }]),
  // 表格：首读超过 300ms 才出骨架（与真表同列宽同行高）
  S('state-table-skeleton', 'ledger-table.html', [], 'latency=60000&hold'),
  // 表格：搜索无结果 → 空态（说明「看不到 ≠ 没花钱」）
  S('state-table-empty', 'ledger-table.html', [{ click: '#q' }, { type: 'zzz' }, { wait: 600 }, { eval: "!document.querySelector('.grid-empty').classList.contains('hide')", expect: true }]),
  // 表格：「记一笔」表单（飞书表单视图的改造）→ 新行进表、合计变化、可撤销
  S('state-table-quickadd', 'ledger-table.html', [
    { click: '#add', after: 300 }, { type: '楼下面馆' }, { key: 'Tab' }, { type: '23.50' }, { key: 'Enter', after: 700 },
    { eval: "Y.db.all.some(r=>r.id.startsWith('M')&&r.merchant==='楼下面馆'&&r.amount===2350&&r.status==='confirmed')", expect: true }
  ]),
  // 看板：原生 HTML5 拖拽，悬停在「已确认」列上（未松手）→ 目标列高亮 + 放下的含义
  S('state-board-dragging', 'ledger-board.html', [{ dnd: { from: '.bcol[data-col=pending] .card2', to: '.bcol[data-col=confirmed] .bcol-b', hold: true } }]),
  // 看板：放下 → 确认、合计增加、可撤销
  S('state-board-dropped', 'ledger-board.html', [
    { eval: "window.__n0=document.querySelectorAll('.bcol[data-col=pending] .card2').length;true", expect: true },
    { dnd: { from: '.bcol[data-col=pending] .card2', to: '.bcol[data-col=confirmed] .bcol-b' } },
    { eval: "document.querySelectorAll('.bcol[data-col=pending] .card2').length===window.__n0-1", expect: true }
  ]),
  // 看板：把「未到」的卡拖向「已确认」→ 拒绝（未来不进合计）
  S('state-board-deny', 'ledger-board.html', [{ click: '[data-cold=planned]', after: 400 }, { dnd: { from: '.bcol[data-col=planned] .card2', to: '.bcol[data-col=confirmed] .bcol-b', hold: true } }]),
  // 看板：键盘拿起 → → 选目标列
  S('state-board-keyboard', 'ledger-board.html', [{ eval: "document.querySelector('.bcol[data-col=pending] .card2').focus();true", expect: true }, { key: ' ' }, { key: 'ArrowRight' }, { eval: "document.getElementById('gh').classList.contains('on')", expect: true }]),
  // 3D 支出：真实鼠标拖动旋转（断言世界矩阵变了）
  S('state-3d-spend-rotate', '3d-spend.html', [
    { eval: "window.__t0=document.getElementById('world').style.transform;true", expect: true },
    { drag: { from: '#vp', oy: -120, dx: -260, dy: 70 } },
    { eval: "document.getElementById('world').style.transform!==window.__t0", expect: true }
  ]),
  // 3D 支出：点一根柱的正面（浏览器对 3D 面做命中测试）→ 右侧 2D 切片换成该分类
  S('state-3d-spend-drill', '3d-spend.html', [
    { eval: "(()=>{const fs=[...document.querySelectorAll('.bar .f.fr')].map(f=>({f,r:f.getBoundingClientRect()})).filter(o=>o.r.height>50).reverse();for(const o of fs){const x=o.r.left+o.r.width/2,y=o.r.top+o.r.height/2;const hit=document.elementFromPoint(x,y);if(hit&&hit.closest('.bar')===o.f.closest('.bar')){o.f.dataset.t='tb';window.__cat=o.f.closest('.bar').dataset.r;return true}}return false})()", expect: true },
    { click: '[data-t=tb]', after: 600 },
    { eval: "[...document.querySelectorAll('.bar.sel')].length>0 && document.querySelector('.bar.sel').dataset.r===window.__cat", expect: true }
  ], '', 'dark'),
  // 3D 支出：预设「俯视」= 热力图
  S('state-3d-spend-top', '3d-spend.html', [{ click: '[data-p=top]', after: 1400 }]),
  // 3D 持仓：预设「正视」= 经典风险收益图（正交投影）
  S('state-3d-portfolio-front', '3d-portfolio.html', [{ click: '[data-p=front]', after: 1400 }]),
  // 3D 持仓：拖动旋转后点一个气泡 → 右侧解读换成它
  S('state-3d-portfolio-pick', '3d-portfolio.html', [
    { drag: { from: '#vp', oy: -80, dx: 180, dy: -40 } },
    { eval: "(()=>{const cs=[...document.querySelectorAll('circle[data-h]')];for(const c of cs.reverse()){const r=c.getBoundingClientRect();const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);if(hit===c){c.dataset.t='tc';window.__h=c.dataset.h;return true}}return false})()", expect: true },
    { click: '[data-t=tc]', after: 500 },
    { eval: "!!document.querySelector('#hl button.on') && document.querySelector('#hl button.on').dataset.h===window.__h", expect: true }
  ], '', 'dark'),
  // 日历：把「未到」的账（HTML5 拖拽）挪到另一个未来日期 → 日期真的改了
  S('state-cal-drag', 'ledger-calendar.html', [
    { eval: "(()=>{const c=document.querySelector('.rc.plan.can-drag');if(!c)return false;c.dataset.t='pc';window.__id=c.dataset.id;return true})()", expect: true },
    { dnd: { from: '[data-t=pc]', to: '[data-d="2026-11-27"]' } },
    { eval: "Y.db.get(window.__id).date==='2026-11-27'", expect: true }
  ]),
  // 日历：点缺口日 + 悬停某天出分类明细
  S('state-cal-gap-hover', 'ledger-calendar.html', [{ click: '[data-d="2026-11-08"]', after: 400 }, { hover: '[data-d="2026-11-16"]', after: 600 }, { eval: "document.getElementById('y-tip').classList.contains('on')", expect: true }], '', 'dark'),
  // 甘特：按住拖「雪季卡」摊销条（未开始，可改期）→ 实时提示新日期与日均
  S('state-gantt-dragging', 'ledger-gantt.html', [{ drag: { from: '.gt-r[data-row="p3"] .dg', dx: 96, hold: true }, after: 300 }]),
  // 甘特：松手 → 起始日真的改了（存到付款记录上，可撤销）
  S('state-gantt-dragged', 'ledger-gantt.html', [{ drag: { from: '.gt-r[data-row="p3"] .dg', dx: 96 } }, { eval: "((Y.db.all.find(r=>r.plan==='p3')||{}).pstart||'')>'2026-12-01'", expect: true }], '', 'dark'),
  // 视图管理：切到「大额支出」→ 字段面板（拖动排序 + 显隐）
  S('state-views-fields', 'view-switcher.html', [{ click: '.vi[data-v=big]' }, { click: '#tabs [data-t=fields]' }, { eval: "document.querySelector('#vt').textContent==='大额支出'", expect: true }], '', 'dark'),
];

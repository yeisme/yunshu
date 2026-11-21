/* ========= 右栏 2D：总览 = 按死线排的棒棒糖时间线（与 3D 同一把对数时间尺）；选中 = 目标详情 ========= */
const XT = 170; /* 棒棒糖列宽（px） */
const xr = m => (rad(Math.max(0, m)) - 0.5) / (RMAX - 0.5) * (XT - 10) + 5;
function lolli(g, e) {
  const c = 'var(--' + { g: 'state-positive', y: 'state-warning', r: 'state-negative' }[e.st] + ')', x = e.late ? 3 : xr(e.m), rr = 2.5 + 6 * Math.sqrt(g.A / AMAX);
  return `<svg width="${XT}" height="20" viewBox="0 0 ${XT} 20"><line x1="5" x2="${x}" y1="10" y2="10" stroke="${c}" stroke-width="1.5" stroke-opacity=".55"/><circle cx="${x}" cy="10" r="${rr}" fill="${c}"${e.late ? ' fill-opacity=".4"' : ''}/></svg>`;
}
function renderPanel() {
  if (S0.sel) return renderDetail(GOALS.find(g => g.id === S0.sel));
  const ev = GOALS.map(g => ({ g, e: evalGoal(g, S0.delay) })).sort((a, b) => a.g.m0 - b.g.m0);
  const cnt = { g: 0, y: 0, r: 0 }; ev.forEach(o => cnt[o.e.st]++);
  const sumR = ev.reduce((s, o) => s + (o.e.late ? 0 : o.e.r), 0), late = ev.filter(o => o.e.late).length;
  const base = GOALS.map(g => evalGoal(g, 0).st), turned = S0.delay ? GOALS.filter((g, i) => base[i] !== 'r' && evalGoal(g, S0.delay).st === 'r') : [];
  panel.innerHTML = `
    <div class="p-h"><div class="grow"><h2>2D 精确读数 · 目标时间线</h2><div class="xs mf">按死线排 · 横轴与 3D 同一把对数时间尺 · 点一行看详情</div></div><span class="badge badge-outline">${I('chart-column')}精确读数</span></div>
    <div class="ans" style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
      <div class="kpi-c"><div class="xs mf">可行性${S0.delay ? '（推迟 ' + S0.delay + ' 个月后）' : ''}</div><div class="row" style="gap:10px;margin-top:4px;font-weight:600;font-size:16px"><span class="st-g row" style="gap:4px">${I('circle-check', 'i14')}${cnt.g}</span><span class="st-y row" style="gap:4px">${I('circle-alert', 'i14')}${cnt.y}</span><span class="st-r row" style="gap:4px">${I('triangle-alert', 'i14')}${cnt.r}</span></div><div class="xs mf" style="margin-top:2px">轻松 · 需调整 · 不现实</div></div>
      <div class="kpi-c"><div class="xs mf">每月合计要存</div><div class="tnum" style="font-weight:600;font-size:16px;margin-top:4px">${Y.int(sumR)}</div><div class="xs ${sumR > MONTHLY ? 'st-r' : 'mf'}">每月能存 ${Y.int(MONTHLY)} · ${sumR > MONTHLY ? '超出 ' + (sumR / MONTHLY).toFixed(1) + ' 倍' : '够'}</div></div>
    </div>
    ${S0.delay ? `<div class="note" style="border-color:var(--state-negative)"><b>推迟 ${S0.delay} 个月才开始存：</b>${turned.length ? turned.map(g => esc(g.name)).join('、') + ' 变成「不现实」' : '没有目标因此变红'}${late ? '；' + late + ' 个死线前已来不及' : ''}。</div>` : ''}
    <div><div class="sec-t">${I('clock', 'i12')}按死线排<span class="ml">每月需存</span></div>
      ${ev.map(({ g, e }) => `<button class="lol" data-g="${g.id}" title="${esc(g.name)}"><span class="ell">${esc(g.name)}</span>${lolli(g, e)}<span class="r ${ST[e.st].cls}">${e.late ? '来不及' : Y.int(e.r)}</span></button>`).join('')}
      <div style="display:grid;grid-template-columns:76px ${XT}px 64px;gap:6px;padding:0 4px"><span></span><svg width="${XT}" height="16" class="svg2d">${[[0, '今'], [12, '1年'], [36, '3年'], [120, '10年'], [384, '32年']].map(([m, t]) => `<text x="${Math.min(XT - 10, Math.max(6, xr(m)))}" y="12" text-anchor="middle">${t}</text>`).join('')}</svg><span></span></div>
    </div>
    <div class="note"><b>颜色怎么算</b>：每月需存 =（目标 − 已存）÷ 剩余月数，按 0% 收益。现在每月给它存的够 → <span class="st-g">轻松</span>；差额在现在月存额 50% 以内 → <span class="st-y">需调整</span>；差得更多或来不及 → <span class="st-r">不现实</span>。颜色永远配文字。</div>
    <div class="note"><b>3D 在这一屏是「总览」不是「读数」</b>：一眼看出哪些星球挨着「今天」、尾迹拖得长（在逼近）、颜色发红。金额、死线、每月需存都在这一栏和悬停卡里，精确到元。</div>`;
  $$('.lol', panel).forEach(b => { b.addEventListener('click', () => select(b.dataset.g, true)); b.addEventListener('pointerenter', () => { hot = GOALS.find(g => g.id === b.dataset.g); recolor(); }); b.addEventListener('pointerleave', () => { hot = null; recolor(); }); });
}
function renderDetail(g) {
  const e = evalGoal(g, S0.delay), s = ST[e.st], sec = SECTORS.find(x => x.id === g.sec), pct = Math.round(g.S / g.A * 100);
  const need = g.A - g.S, mNeed = g.c > 0 ? need / g.c : Infinity;
  const advice = e.late ? '死线前已经存不够。要么把死线推后，要么降低金额。' : e.st === 'g' ? '按现在每月 ' + Y.int(g.c) + ' 存下去，' + fmtDue(g.due) + ' 前就够了。' : '两条路：① 每月多存 ' + Y.int(e.r - g.c) + '；② 每月存额不变，死线推到 ' + (() => { const d = new Date(Date.UTC(2026, 10, 21)); d.setUTCMonth(d.getUTCMonth() + Math.ceil(mNeed) + S0.delay); return d.toISOString().slice(0, 7); })() + '（多等 ' + fmtM(mNeed - e.m) + '）。';
  panel.innerHTML = `
    <div class="p-h"><button class="btn btn-ghost btn-icon btn-xs" id="back" aria-label="返回总览" title="返回总览（Esc）">${I('chevron-left')}</button><div class="grow"><h2>${esc(g.name)}</h2><div class="xs mf">${I(sec.icon, 'i12')} ${esc(sec.name)} · 死线 ${g.due}</div></div><span class="badge ${s.badge}">${I(s.icon)}${s.name}</span></div>
    <div><div class="row xs" style="justify-content:space-between;margin-bottom:6px"><span class="mf">已存 ${Y.int(g.S)} / ${Y.int(g.A)}</span><span class="fm tnum">${pct}%</span></div><div class="prog"><i style="width:${pct}%;background:var(--${{ g: 'state-positive', y: 'state-warning', r: 'state-negative' }[e.st]})"></i></div></div>
    <div class="facts">
      <div><span class="t">目标金额</span><span class="v">${Y.int(g.A)}</span></div><div><span class="t">还差</span><span class="v">${Y.int(need)}</span></div>
      <div><span class="t">剩余时间</span><span class="v">${e.late ? '来不及' : fmtM(e.m)}</span></div><div><span class="t">死线</span><span class="v">${g.due}</span></div>
      <div><span class="t">每月需存</span><span class="v ${s.cls}">${perMonth(e.r)}</span></div><div><span class="t">现在每月存</span><span class="v">${Y.int(g.c)}/月</span></div>
    </div>
    <div><div class="sec-t">${I('hourglass', 'i12')}如果推迟开始存 · 每月需存</div><div class="sens">${[0, 3, 6, 12].map(d => { const x = evalGoal(g, S0.delay + d); return `<div><div class="k">${d ? '再推 ' + d + ' 月' : '现在'}</div><div class="v ${ST[x.st].cls}">${x.late ? '来不及' : Y.int(x.r)}</div></div>`; }).join('')}</div></div>
    <div class="note"><b>怎么办</b>：${advice}${g.note ? '<br>' + esc(g.note) : ''}</div>
    <div class="row"><button class="btn btn-primary" id="edit">${I('target', 'i14')}调整这个目标</button><button class="btn btn-outline" id="back2">返回总览</button></div>`;
  $('#back').onclick = $('#back2').onclick = () => { select(null, true); if (G) preset('iso'); };
  $('#edit').onclick = () => Y.toast('样稿：这里会打开目标编辑（金额 / 死线 / 每月存额）', 'target');
}
function select(id, user) {
  S0.sel = id; Y.store.set('goal', id);
  if (G) {
    recolor();
    if (id) { const p = G.planets.find(x => x.userData.g.id === id).position; G.st.animate({ tx: p.x * 0.85, ty: 0, tz: p.z * 0.85, zoom: 0.52, el: Math.max(36, G.st.st.el) }, 850); }
  }
  renderPanel(); if (S0.r === '2d') render2D(window.__three && window.__three.reason);
  if (user && id) Y.say('已打开目标详情：' + GOALS.find(g => g.id === id).name);
}
function setDelay(v) {
  S0.delay = v; const r = $('#delay'); r.value = v; Y.rangeFill(r);
  $('#delayv').textContent = v ? v + ' 个月才开始存' : '0 个月（现在就存）';
  if (G) { updateGoals(true); recolor(); }
  renderPanel(); if (S0.r === '2d') render2D(window.__three && window.__three.reason);
}
/* 2D 罗盘：= 3D 俯视（降级 / 点 2D / 导出用） */
function render2D(reason) {
  let f = $('.fallback', vp); if (!f) { f = document.createElement('div'); f.className = 'fallback'; vp.appendChild(f); }
  const N = 560, c = N / 2, k = (c - 46) / (RMAX + 0.4), P = (r, a) => [c + r * k * Math.cos(a), c + r * k * Math.sin(a)];
  let s = `<svg class="polar" viewBox="0 0 ${N} ${N}" width="100%" style="max-height:100%" role="img" aria-label="目标罗盘：中心今天，越远死线越远">`;
  RINGS.forEach(([m, t]) => { const r = rad(m); s += `<circle cx="${c}" cy="${c}" r="${r * k}" fill="none" stroke="var(--border)"/>`; const [x, y] = P(r, 60 * Math.PI / 180); s += `<text x="${x}" y="${y}" text-anchor="middle">${t}</text>`; });
  SECTORS.forEach((sc, i) => { const a = (60 + i * 60) * Math.PI / 180, [x1, y1] = P(0.62, a), [x2, y2] = P(RMAX + 0.5, a); s += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="var(--border)"/>`; const [lx, ly] = P(RMAX + 0.3, (90 + i * 60) * Math.PI / 180); s += `<text x="${lx}" y="${ly}" text-anchor="middle" style="font-weight:500">${esc(sc.name)}</text>`; });
  s += `<circle cx="${c}" cy="${c}" r="7" fill="var(--foreground)"/><text x="${c}" y="${c - 12}" text-anchor="middle" style="fill:var(--foreground);font-weight:600">${S0.delay ? '今天+' + S0.delay + '月' : '今天'}</text>`;
  GOALS.forEach(g => { const e = evalGoal(g, S0.delay), [x, y] = P(e.late ? 0.62 : rad(e.m), g.th), col = 'var(--' + { g: 'state-positive', y: 'state-warning', r: 'state-negative' }[e.st] + ')'; s += `<g data-g="${g.id}" style="cursor:pointer"><circle cx="${x}" cy="${y}" r="${g.size * k}" fill="${col}"${e.late ? ' fill-opacity=".4"' : ''} stroke="${S0.sel === g.id ? 'var(--g-sel)' : 'var(--background)'}" stroke-width="${S0.sel === g.id ? 3 : 1.5}"/><text x="${x}" y="${y + g.size * k + 13}" text-anchor="middle" style="fill:var(--foreground);font-weight:500">${esc(g.name)}</text></g>`; });
  s += '</svg>';
  f.innerHTML = (reason ? `<div class="fb-banner">${I('triangle-alert', 'i14')}<div><b>3D 不可用，已切到 2D 罗盘</b>（${esc(reason)}）。目标、颜色、推迟模拟、右侧读数都不受影响。<br>恢复：把 <b>vendor/three.r160.min.js</b> 放回本目录，或联网刷新（jsDelivr 同版本，SHA-384 校验）。</div></div>` : `<div class="fb-banner">${I('target', 'i14')}<div><b>2D 时间罗盘</b> = 3D 的俯视。中心是今天，环是剩余时间（对数），扇区是类别。导出 / 打印 / 小屏用这一版。</div></div>`) + `<div class="fb-chart">${s}</div>`;
  $$('[data-g]', f).forEach(n => { n.addEventListener('click', () => select(n.dataset.g, true)); n.addEventListener('pointermove', e => Y.tip.show(tipHTML(GOALS.find(g => g.id === n.dataset.g)), { x: e.clientX, y: e.clientY })); n.addEventListener('pointerleave', () => Y.tip.hide()); });
}
$('#legend').innerHTML = `<div class="lg"><span class="st-g row" style="gap:4px">${I('circle-check', 'i12')}轻松</span><span class="st-y row" style="gap:4px">${I('circle-alert', 'i12')}需调整</span><span class="st-r row" style="gap:4px">${I('triangle-alert', 'i12')}不现实</span></div>
  <div class="lg">距离 = 剩余时间（对数）· 大小 = 金额（按面积）· 扇区 = 类别</div>
  <div class="lg">尾迹 = 3 个月前的位置：越长 = 逼近越快</div>`;
$('#delay').addEventListener('input', e => setDelay(+e.target.value));
$('#presets').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) preset(b.dataset.v); });
tbar.addEventListener('click', e => { const z = e.target.closest('[data-z]'); if (!z || !G) return; if (z.dataset.z === 'reset') { select(null); preset('iso'); } else G.st.zoomBy(z.dataset.z === 'in' ? 1 / 1.18 : 1.18); });
$('#rmode').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (!b || b.disabled) return; S0.r = b.dataset.v; Y.seg($('#rmode'), S0.r); if (S0.r === '2d') render2D(null); else { const f = $('.fallback', vp); if (f) f.remove(); if (G) G.st.render(); } });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && S0.sel) { select(null, true); if (G) preset('iso'); } });
const stage = await Y.boot({ build3D, build2D: reason => { S0.r = '2d'; Y.seg($('#rmode'), '2d'); $('#rmode [data-v="3d"]').disabled = true; $$('#presets button,[data-z]').forEach(b => (b.disabled = true)); render2D(reason); } });
setDelay(S0.delay);
if (stage) { const v = Y.param('view'); if (v && ['iso', 'top', 'near'].includes(v)) G.st.preset(v, 0); if (S0.r === '2d') render2D(null); }
if (S0.sel && GOALS.some(g => g.id === S0.sel)) select(S0.sel); else { S0.sel = null; renderPanel(); }
window.__t = { G: () => G, S0, select, setDelay, preset, GOALS, evalGoal };
window.__perf = async ms => (G ? { bench: await G.st.bench(ms || 3000), throughput: G.st.throughput(120) } : null);
window.__ready = true;

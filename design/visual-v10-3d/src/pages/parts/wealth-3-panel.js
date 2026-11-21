/* ========= 2D：同一份数的发散柱 + 净值线（右栏小图 / 降级时的整块大图共用一个函数） ========= */
function chart2D(Wc, Hc, big) {
  const ml = big ? 60 : 46, mr = 8, mt = 22, mb = 22, band = (Wc - ml - mr) / YEARS.length, bw = band * (big ? 0.5 : 0.56);
  const top = 450, y0 = mt + (Hc - mt - mb) / 2, y = v => y0 - v / top * ((Hc - mt - mb) / 2), xc = i => ml + i * band + band / 2;
  let s = `<svg class="svg2d" viewBox="0 0 ${Wc} ${Hc}" width="100%" role="img" aria-label="资产、负债与净值 2015–2026">`;
  s += `<rect x="${xc(S0.selI) - band / 2}" y="${mt - 8}" width="${band}" height="${Hc - mt - mb + 16}" fill="var(--muted)"/>`;
  [-400, -200, 200, 400].forEach(v => (s += `<line x1="${ml}" x2="${Wc - mr}" y1="${y(v)}" y2="${y(v)}" stroke="var(--border)"/><text x="${ml - 4}" y="${y(v) + 4}" text-anchor="end">${v > 0 ? '+' : '−'}${Math.abs(v)}万</text>`));
  YEARS.forEach((yr, i) => {
    const op = yr === PART ? ' fill-opacity=".45"' : '';
    s += `<rect x="${xc(i) - bw / 2}" y="${y(TA[i])}" width="${bw}" height="${Math.max(0.8, y(0) - y(TA[i]))}" rx="1.5" fill="var(--c1)"${op}/>`;
    if (TL[i]) s += `<rect x="${xc(i) - bw / 2}" y="${y(0)}" width="${bw}" height="${Math.max(0.8, y(-TL[i]) - y(0))}" rx="1.5" fill="var(--g-debt)"${op}/>`;
    s += `<rect class="hb" x="${xc(i) - band / 2}" y="${mt - 8}" width="${band}" height="${Hc - mt - mb + 16}" fill="transparent" data-i="${i}"/>`;
    if (big || i % 2 === 1 || i === S0.selI) s += `<text x="${xc(i)}" y="${Hc - 6}" text-anchor="middle"${i === S0.selI ? ' class="k"' : ''}>${big ? yr : String(yr).slice(2)}${yr === PART ? '*' : ''}</text>`;
  });
  s += `<line x1="${ml}" x2="${Wc - mr}" y1="${y(0)}" y2="${y(0)}" stroke="var(--foreground)" stroke-opacity=".5"/>`;
  s += `<polyline points="${NW.map((v, i) => xc(i) + ',' + y(v)).join(' ')}" fill="none" stroke="var(--c4)" stroke-width="${big ? 2.5 : 2}" stroke-linejoin="round"/>`;
  NW.forEach((v, i) => (s += `<circle cx="${xc(i)}" cy="${y(v)}" r="${big ? 4 : 3}" fill="${v < 0 ? 'var(--c6)' : 'var(--c4)'}" stroke="var(--background)" stroke-width="1.2"/>`));
  const cxp = xc(crossI - 1) + crossT * band;
  s += `<line x1="${cxp}" x2="${cxp}" y1="${mt - 6}" y2="${Hc - mb}" stroke="var(--c5)" stroke-dasharray="3 3"/><text x="${cxp + 4}" y="${mt + 2}" class="k" style="fill:var(--state-positive)">${YEARS[crossI]} 资产 &gt; 负债</text>`;
  s += `<text x="${xc(peakI)}" y="${y(-TL[peakI]) + 13}" text-anchor="middle" class="k" style="fill:var(--state-negative)">${YEARS[peakI]} 负债见顶</text>`;
  return s + '</svg>';
}
function renderPanel() {
  const i = S0.selI, yr = YEARS[i], lastFull = YEARS.length - 2;
  const dec = (TL[peakI] - TL[lastFull]) / (lastFull - peakI);
  const bs = (o, sign) => Object.keys(o).map(k => `<div><span class="t">${k}</span><span class="tnum">${o[k][i] ? (sign < 0 ? '−' : '') + W2(o[k][i]) : '—'}</span></div>`).join('');
  panel.innerHTML = `
    <div class="p-h"><div class="grow"><h2>2D 精确读数 · 资产负债</h2><div class="xs mf">年末口径（2026 截至 11-20）· 单位万元，精确到 0.1 万</div></div><span class="badge badge-outline">${I('chart-column')}精确读数</span></div>
    <div class="ans">
      <div><div class="l">${I('trending-down', 'i12')}负债哪年开始下降</div><div class="v">${YEARS[peakI + 1]} 年</div><div class="s">${YEARS[peakI]} 见顶 ${W2(TL[peakI])}，之后平均每年少 ${W2(dec)}</div></div>
      <div><div class="l">${I('trending-up', 'i12')}资产哪年重新超过负债</div><div class="v">${YEARS[crossI]} 年</div><div class="s">净值 ${Y.wan(NW[crossI] * 10000, { sign: true, d: 1 })}（${YEARS[crossI - 1]} 年 ${W2(NW[crossI - 1])}）</div></div>
      <div><div class="l">${I('scale', 'i12')}现在的净值</div><div class="v">${W2(NW[NW.length - 1])}</div><div class="s">截至 11-20 · 负债率 ${Math.round(TL[TL.length - 1] / TA[TA.length - 1] * 100)}%</div></div>
      <div><div class="l">${I('triangle-alert', 'i12')}负债大于资产的年份</div><div class="v">${YEARS[firstNeg]}–${YEARS[crossI - 1]}</div><div class="s">最低 ${W2(Math.min(...NW))}（${YEARS[NW.indexOf(Math.min(...NW))]}，买房 + 借首付）</div></div>
    </div>
    <div>${chart2D(328, 200, false)}<div class="row xs mf" style="gap:12px;flex-wrap:wrap"><span class="row" style="gap:6px"><i class="sw-box" style="background:var(--c1)"></i>资产合计</span><span class="row" style="gap:6px"><i class="sw-box" style="background:var(--g-debt)"></i>负债合计</span><span class="row" style="gap:6px"><svg width="16" height="8"><line x1="0" x2="16" y1="4" y2="4" stroke="var(--c4)" stroke-width="2"/></svg>净值（红点 = 负）</span></div></div>
    <table class="tbl" aria-label="逐年资产负债"><thead><tr><th>年末</th><th>资产</th><th>负债</th><th>净值</th></tr></thead><tbody>${YEARS.map((y2, k) => `<tr data-i="${k}" class="${k === i ? 'on' : ''}"><td>${y2}${y2 === PART ? '*' : ''}${k === peakI ? ' <span class="xs t-neg">见顶</span>' : ''}${k === crossI ? ' <span class="xs t-pos">转正</span>' : ''}</td><td>${r1(TA[k]).toFixed(1)}</td><td>${r1(TL[k]).toFixed(1)}</td><td class="${NW[k] < 0 ? 't-neg' : ''}">${NW[k] < 0 ? '−' : ''}${Math.abs(NW[k]).toFixed(1)}</td></tr>`).join('')}</tbody></table>
    <div><div class="sec-t">${I('calendar', 'i12')}${yr} 年末明细${yr === PART ? '（截至 11-20）' : ''}${NOTE[yr] ? ' · ' + esc(NOTE[yr]) : ''}</div><div class="bs">${bs(A, 1)}${bs(L, -1)}</div></div>
    <div class="note"><b>3D 在这里看的是「每一类自己的轨迹」</b>：房产在跌、房贷在还、投资在涨，堆成 2D 面积图时只有最底下那层读得准。合计、拐点、精确数都在这一栏；导出与打印用 2D。</div>`;
  const svg = panel.querySelector('svg');
  svg.addEventListener('pointermove', e => { const t = e.target.closest('[data-i]'); if (!t) return Y.tip.hide(); Y.tip.show(tipHTML({ kind: 'nw', i: +t.dataset.i }), { x: e.clientX, y: e.clientY }); });
  svg.addEventListener('pointerleave', () => Y.tip.hide());
  svg.addEventListener('click', e => { const t = e.target.closest('[data-i]'); if (t) selectYear(+t.dataset.i, true); });
  $$('tbody tr', panel).forEach(tr => tr.addEventListener('click', () => selectYear(+tr.dataset.i, true)));
}
function selectYear(i, user) { S0.selI = i; recolor(); renderPanel(); if (S0.r === '2d') render2D(window.__three && window.__three.reason); if (user) Y.say('已选中 ' + YEARS[i] + ' 年'); }
function render2D(reason) {
  let f = $('.fallback', vp); if (!f) { f = document.createElement('div'); f.className = 'fallback'; vp.appendChild(f); }
  f.innerHTML = (reason ? `<div class="fb-banner">${I('triangle-alert', 'i14')}<div><b>3D 不可用，已切到 2D</b>（${esc(reason)}）。数据、选中年份、右侧读数不受影响。<br>恢复：把 <b>vendor/three.r160.min.js</b> 放回本目录，或联网刷新（jsDelivr 同版本，SHA-384 校验）。</div></div>` : `<div class="fb-banner">${I('chart-column', 'i14')}<div><b>2D 发散柱 + 净值线</b> = 3D 的「正视」。上柱资产、下柱负债、蓝线净值；导出 / 打印 / 小屏用这一版。</div></div>`) + `<div class="fb-chart">${chart2D(760, 470, true)}</div>`;
  const svg = f.querySelector('svg');
  svg.addEventListener('pointermove', e => { const t = e.target.closest('[data-i]'); if (!t) return Y.tip.hide(); Y.tip.show(tipHTML({ kind: 'nw', i: +t.dataset.i }), { x: e.clientX, y: e.clientY }); });
  svg.addEventListener('pointerleave', () => Y.tip.hide());
  svg.addEventListener('click', e => { const t = e.target.closest('[data-i]'); if (t) selectYear(+t.dataset.i, true); });
}
$('#presets').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) preset(b.dataset.v); });
tbar.addEventListener('click', e => { const z = e.target.closest('[data-z]'); if (!z || !G) return; if (z.dataset.z === 'reset') preset('iso'); else G.st.zoomBy(z.dataset.z === 'in' ? 1 / 1.18 : 1.18); });
$('#lanes').addEventListener('change', e => { setLanes(e.target.checked); Y.toast(e.target.checked ? '已显示分项车道：住房 / 车与设备 / 金融' : '只看合计与净值线', 'layers'); });
$('#rmode').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (!b || b.disabled) return; S0.r = b.dataset.v; Y.seg($('#rmode'), S0.r); if (S0.r === '2d') render2D(null); else { const f = $('.fallback', vp); if (f) f.remove(); if (G) G.st.render(); } });
$('#legend').innerHTML = `<div class="lg"><i class="sw-box sw-a"></i>地板以上 = 资产（灰阶分类）<i class="sw-box sw-l" style="margin-left:8px"></i>地板以下 = 负债</div>
  <div class="lg"><svg width="18" height="8"><line x1="0" x2="18" y1="4" y2="4" stroke="var(--c4)" stroke-width="2.5"/></svg>净值管线：穿过地板 = 资产与负债相等</div>
  <div class="lg">2026* 截至 11-20（半透明）· 玻璃地板就是 0 线</div>`;
const stage = await Y.boot({ build3D, build2D: reason => { S0.r = '2d'; Y.seg($('#rmode'), '2d'); $('#rmode [data-v="3d"]').disabled = true; $$('#presets button,[data-z]').forEach(b => (b.disabled = true)); $('#lanes').disabled = true; render2D(reason); } });
if (stage) { const v = Y.param('view'); if (v && ['iso', 'front', 'below'].includes(v)) G.st.preset(v, 0); if (S0.r === '2d') render2D(null); }
renderPanel();
window.__t = { G: () => G, S0, selectYear, preset, YEARS, NW, TA, TL };
window.__perf = async ms => (G ? { bench: await G.st.bench(ms || 3000), throughput: G.st.throughput(120) } : null);
window.__ready = true;

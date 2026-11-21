/* ========= 右侧 2D 读数切片：这一类 × 12 个月 / 这个月 × 各类 / 峰值或水位以上清单 ========= */
function barPath(x, y, w, base, r) { r = Math.min(r, w / 2, Math.max(0, base - y)); return `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${base}Z`; }
function renderPanel() {
  const c = S0.sel, s = stats[c], vs = MONTHS.map(m => val[c][m]);
  const mx = Math.max(...vs.map(v => v || 0), 1), step = niceStep(mx), top = Math.ceil(mx / step) * step;
  const Wc = 328, Hc = 150, mt = 18, mb = 20, band = (Wc - 8) / 12, bw = 14, base = Hc - mb, y = v => base - v / top * (base - mt);
  const peakI = vs.reduce((bi, v, i) => (complete(MONTHS[i]) && v != null && v > (vs[bi] == null || !complete(MONTHS[bi]) ? -1 : vs[bi]) ? i : bi), 0);
  let svg = `<svg class="svg2d" viewBox="0 0 ${Wc} ${Hc}" width="100%" role="img" aria-label="${esc(c)} 12 个月已确认支出">`;
  for (let t = 0; t <= top; t += step) svg += `<line x1="0" x2="${Wc}" y1="${y(t)}" y2="${y(t)}" stroke="var(--border)"/><text x="${Wc}" y="${y(t) - 3}" text-anchor="end">${t ? Y.yuanShort(t) : ''}</text>`;
  vs.forEach((v, i) => {
    const m = MONTHS[i], x = 4 + i * band + (band - bw) / 2, on = m === S0.selM;
    if (v == null) svg += `<rect x="${x}" y="${base - 28}" width="${bw}" height="28" rx="2" fill="none" stroke="var(--state-warning)" stroke-dasharray="3 2"/><text x="${x + bw / 2}" y="${base - 32}" text-anchor="middle" style="fill:var(--state-warning)">缺口</text>`;
    else if (v === 0) svg += `<rect x="${x}" y="${base - 2}" width="${bw}" height="2" fill="var(--c2)"/><text x="${x + bw / 2}" y="${base - 6}" text-anchor="middle">0</text>`;
    else if (m === PARTIAL) svg += `<path d="${barPath(x + 0.5, y(v), bw - 1, base, 3)}" fill="none" stroke="${on ? 'var(--g-sel)' : 'var(--c2)'}" stroke-dasharray="3 2"/>`;
    else svg += `<path d="${barPath(x, y(v), bw, base, 3)}" fill="${on ? 'var(--g-sel)' : i === peakI ? 'var(--c1)' : 'var(--c3)'}"/>`;
    svg += `<rect class="hb" x="${4 + i * band}" y="${mt - 8}" width="${band}" height="${base - mt + 8}" fill="transparent" data-i="${i}"/>`;
    svg += `<text x="${x + bw / 2}" y="${Hc - 5}" text-anchor="middle"${on ? ' class="k"' : ''}>${+m.slice(5)}${m === PARTIAL ? '*' : ''}</text>`;
  });
  const lab = (i, v) => (v ? `<text class="k" x="${4 + i * band + band / 2}" y="${y(v) - 5}" text-anchor="middle">${Y.yuanShort(v)}</text>` : '');
  svg += lab(peakI, vs[peakI]); const si = MONTHS.indexOf(S0.selM); if (si !== peakI && vs[si]) svg += lab(si, vs[si]);
  if (s.mean > 0) svg += `<line x1="0" x2="${Wc}" y1="${y(s.mean)}" y2="${y(s.mean)}" stroke="var(--c8)" stroke-width="1.5" stroke-dasharray="4 3"/>`;
  svg += '</svg>';
  /* 这个月 × 各类 */
  const m = S0.selM, rows = rowsOf();
  const list = rows.map(cc => ({ c: cc, v: val[cc][m] })).sort((a, b) => (b.v ?? -1) - (a.v ?? -1));
  const mxB = Math.max(...list.map(o => o.v || 0), 1), sumB = list.reduce((a, o) => a + (o.v || 0), 0);
  const hb = list.map(o => `<button class="hrow${o.c === c ? ' on' : ''}" data-c="${esc(o.c)}"><span class="ell">${esc(o.c)}</span><span class="trk">${o.v ? `<i style="width:${Math.max(1, o.v / mxB * 100)}%"></i>` : ''}</span><span class="tnum${o.v == null ? ' t-warn' : ''}">${o.v == null ? '缺口' : Y.yuan(o.v)}</span></button>`).join('');
  /* 清单：开了水位就列「露出水面的格子」，否则列「比该类中位数高几倍」Top 3 */
  const wv = waterV(), ab = above(wv);
  let items, title;
  if (wv > 0) { items = ab.slice(0, 6).map(o => ({ c: o.c, m: o.m, right: fmtMetric(o.x, true) })); title = `露出水面 · ${ab.length} 格（≥ ${fmtMetric(wv, true)}）`; }
  else {
    const pk = []; rows.forEach(cc => MONTHS.forEach(mm => { const v = val[cc][mm]; if (v && stats[cc].med > 0 && complete(mm)) pk.push({ c: cc, m: mm, k: v / stats[cc].med }); }));
    pk.sort((a, b) => b.k - a.k); items = pk.slice(0, 3).map(o => ({ c: o.c, m: o.m, right: o.k.toFixed(1) + '×' })); title = '异常峰值 · 按「比该类中位数高几倍」排';
  }
  const ratio = s.med > 0 ? vs[peakI] / s.med : 0;
  panel.innerHTML = `
    <div class="p-h"><div class="grow"><h2>2D 读数切片 · ${esc(c)}</h2><div class="xs mf">12 个月已确认支出 · 点 3D 里任意柱子 / 分类名切换</div></div><span class="badge badge-outline">${I('chart-column')}精确到分</span></div>
    <div>${svg}<div class="row xs mf" style="gap:12px;margin-top:2px;flex-wrap:wrap"><span class="row" style="gap:6px"><svg width="18" height="4"><line x1="0" x2="18" y1="2" y2="2" stroke="var(--c8)" stroke-width="1.5" stroke-dasharray="4 3"/></svg>完整月均 ${Y.yuan(Math.round(s.mean), true)}</span><span class="row" style="gap:6px"><i class="sw-box" style="background:var(--c1)"></i>峰值月</span><span class="row" style="gap:6px"><i class="sw-box" style="background:var(--g-sel)"></i>选中月</span></div></div>
    <div class="vals">${MONTHS.map((mm, i) => { const v = vs[i]; return `<div class="${i === peakI ? 'pk' : ''}"><span class="m">${monLabel(mm)}${mm === PARTIAL ? '（至 20 日）' : ''}</span><span class="v${v == null ? ' t-warn' : ''}">${v == null ? '缺口' : Y.yuan(v)}</span></div>`; }).join('')}</div>
    <div class="sm">${s.n} 个完整月均 <b class="fm tnum">${Y.yuan(Math.round(s.mean), true)}</b>；峰值 ${monLong(MONTHS[peakI])} <b class="fm tnum">${Y.yuan(vs[peakI], true)}</b>${ratio >= 1.3 ? '，是中位数的 ' + ratio.toFixed(1) + ' 倍' : '，全年平稳'}。${vs.some(v => v == null) ? '<span class="t-warn">缺口月不进均值，也不补。</span>' : ''}</div>
    <div><div class="sec-t">${I('calendar', 'i12')}${monLong(m)} · 各类${m === PARTIAL ? '（截至 11-20，不完整）' : ''}<span class="ml tnum">合计 ${Y.yuan(sumB, true)}${S0.housing ? '' : '（不含居住）'}</span></div><div class="hbars">${hb}</div></div>
    <div><div class="sec-t">${I(wv > 0 ? 'waves' : 'trending-up', 'i12')}${title}</div>${items.length ? items.map((o, n) => `<button class="li" data-fc="${esc(o.c)}" data-fm="${o.m}"><span class="n">${n + 1}</span><span class="grow ell">${esc(o.c)} · ${monLong(o.m)} <span class="xs mf">${esc(NOTE[o.c + '|' + o.m] || '')}</span></span><span class="tnum fm">${o.right}</span>${I('crosshair', 'i14')}</button>`).join('') : '<div class="xs mf">水面以上没有格子</div>'}</div>
    <div class="note"><b>3D 在这里只干一件事：找峰。</b>拖动、换视角、调水位都是为了让「哪个月哪一类冒尖」跳出来；要读数、要比相邻两格，看这一栏或切到 2D 热力图。</div>`;
  const svgEl = panel.querySelector('svg');
  svgEl.addEventListener('pointermove', e => { const t = e.target.closest('[data-i]'); if (!t) return Y.tip.hide(); Y.tip.show(tipHTML(c, MONTHS[+t.dataset.i]), { x: e.clientX, y: e.clientY }); });
  svgEl.addEventListener('pointerleave', () => Y.tip.hide());
  svgEl.addEventListener('click', e => { const t = e.target.closest('[data-i]'); if (t) select(c, MONTHS[+t.dataset.i], true); });
  $$('.hrow', panel).forEach(b => b.addEventListener('click', () => select(b.dataset.c, S0.selM, true)));
  $$('[data-fc]', panel).forEach(b => b.addEventListener('click', () => flyTo(b.dataset.fc, b.dataset.fm)));
}

/* ========= 启动 ========= */
readPalLater();
function readPalLater() { try { readPal(); } catch (e) {} }
const stage = await Y.boot({
  build3D,
  build2D: reason => { S0.r = '2d'; Y.seg($('#rmode'), '2d'); $('#rmode [data-v="3d"]').disabled = true; $$('#presets button,[data-z]').forEach(b => (b.disabled = true)); render2D(reason); }
});
renderLegend();
const wp = Y.param('water');
setWaterPct(wp != null ? Math.round(+wp * (S0.hmode === 'ratio' ? 1 : 100) / maxMetric() * 1000) : 0);
if (stage) {
  const v = Y.param('view'); if (v && ['iso', 'top', 'front', 'side'].includes(v)) G.st.preset(v, 0);
  if (S0.r === '2d') render2D(null);
}
renderPanel();
window.__t = { G: () => G, select, flyTo, preset, setWaterPct, S0, MONTHS, rowsOf };
window.__perf = async ms => (G ? { bench: await G.st.bench(ms || 3000), throughput: G.st.throughput(120) } : null);
window.__ready = true;

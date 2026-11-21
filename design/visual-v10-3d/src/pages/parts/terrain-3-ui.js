/* ========= 交互：选中下钻、水位、口径、居住、视角 ========= */
function select(c, m, user) {
  S0.sel = c; S0.selM = m; Y.store.set('sel', c); Y.store.set('selM', m);
  if (G) recolorAll();
  renderPanel(); if (S0.r === '2d') render2D(window.__three && window.__three.reason);
  if (user) Y.say('已选中' + c + ' · ' + monLong(m) + '，右侧是 2D 切片');
}
function flyTo(c, m) {
  if (!G) return select(c, m, true);
  const i = MONTHS.indexOf(m), j = G.rows.indexOf(c); if (j < 0) return;
  const b = G.bars.find(x => x.userData.cell.c === c && x.userData.cell.m === m);
  select(c, m, true);
  G.st.animate({ tx: G.cx(i), ty: b ? b.userData.h * 0.5 : 0.3, tz: G.cz(j), zoom: 0.62, fov: 30, el: Math.max(22, Math.min(40, G.st.st.el)) }, 850);
}
function setWaterPct(pct) {
  const r = $('#water'); r.value = pct; Y.rangeFill(r);
  const mx = maxMetric(); let v = pct / 1000 * mx;
  v = S0.hmode === 'ratio' ? Math.round(v * 10) / 10 : Math.round(v / 5000) * 5000;
  if (G) {
    G.waterV = v; G.water.visible = G.waterEdge.visible = v > 0; G.waterLbl.show = v > 0;
    const y = v / G.maxM * HMAX; G.water.position.y = y; G.waterEdge.position.y = y + 0.002;
    recolorAll();
  } else S0.waterV = v;
  const n = above(v).length;
  $('#waterv').textContent = v > 0 ? fmtMetric(v, true) + ' · ' + n + ' 格露出' : '关';
  if (G) G.waterLbl.el.textContent = '水位 ' + fmtMetric(v, true);
  renderPanel(); if (S0.r === '2d') render2D(window.__three && window.__three.reason);
}
const waterV = () => (G ? G.waterV || 0 : S0.waterV || 0);
const above = v => (v > 0 ? rowsOf().flatMap(c => MONTHS.filter(complete).map(m => ({ c, m, x: metric(c, m) }))).filter(o => o.x != null && o.x >= v).sort((a, b) => b.x - a.x) : []);
$('#water').addEventListener('input', e => setWaterPct(+e.target.value));
$('#presets').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) preset(b.dataset.v); });
tbar.addEventListener('click', e => {
  const z = e.target.closest('[data-z]'); if (!z || !G) return;
  if (z.dataset.z === 'reset') preset('iso'); else G.st.zoomBy(z.dataset.z === 'in' ? 1 / 1.18 : 1.18);
});
$('#hmode').addEventListener('click', e => {
  const b = e.target.closest('[data-v]'); if (!b || b.dataset.v === S0.hmode) return;
  S0.hmode = b.dataset.v; Y.store.set('hmode', S0.hmode); Y.seg($('#hmode'), S0.hmode);
  if (G) { buildTicks(); setHeights(true); }
  setWaterPct(S0.hmode === 'ratio' ? Math.round(2 / maxMetric() * 1000) : 0);
  renderLegend();
  Y.toast(S0.hmode === 'ratio' ? '高度 = 相对该类中位数：各类拉到同一把尺，平地上冒出来的就是异常' : '高度 = 金额：大类天然更高', 'layers');
});
$('#housing').addEventListener('change', e => {
  S0.housing = e.target.checked; Y.store.set('housing', S0.housing);
  if (!S0.housing && S0.sel === '居住') S0.sel = '餐饮';
  if (G) { buildScene(); setHeights(false); recolorAll(); }
  setWaterPct(0); renderLegend();
  Y.toast(S0.housing ? '已放入居住（每月固定 ¥4,200.00）' : '已移出居住：地形只看会波动的支出', 'layers');
});
$('#rmode').addEventListener('click', e => {
  const b = e.target.closest('[data-v]'); if (!b || b.disabled) return;
  S0.r = b.dataset.v; Y.seg($('#rmode'), S0.r);
  if (S0.r === '2d') render2D(null); else { const f = $('.fallback', vp); if (f) f.remove(); if (G) G.st.render(); }
});

/* ========= 2D：降级时 / 点「2D」时整块换成热力图（同一份数，同样能点） ========= */
function render2D(reason) {
  let f = $('.fallback', vp); if (!f) { f = document.createElement('div'); f.className = 'fallback'; vp.appendChild(f); }
  const rows = rowsOf(), mx = maxMetric(), wv = waterV();
  if (!PAL.h1) readPal();
  f.innerHTML = (reason ? `<div class="fb-banner">${I('triangle-alert', 'i14')}<div><b>3D 不可用，已切到 2D 热力图</b>（${esc(reason)}）。数据、选中、右侧切片都不受影响。<br>恢复办法：把 <b>vendor/three.r160.min.js</b> 放回本目录，或联网后刷新（会从 jsDelivr 取同一版本并校验 SHA-384）。</div></div>` : `<div class="fb-banner">${I('grid', 'i14')}<div><b>2D 热力图</b> = 3D 的俯视。颜色深浅同柱高（${S0.hmode === 'ratio' ? '相对中位数' : '金额'}）。导出、打印、小屏用这一版。</div></div>`) +
    `<table class="hm" role="grid" aria-label="月 × 分类 热力图"><thead><tr><th></th>${MONTHS.map(m => `<th>${monLabel(m)}${m === PARTIAL ? '*' : ''}</th>`).join('')}</tr></thead><tbody>` +
    rows.slice().reverse().map(c => `<tr><th class="r">${esc(c)}</th>${MONTHS.map(m => {
      const v = val[c][m], x = metric(c, m);
      if (v == null) return `<td class="gap${c === S0.sel && m === S0.selM ? ' on' : ''}" data-c="${esc(c)}" data-m="${m}">缺口</td>`;
      if (v === 0) return `<td class="zero${m === PARTIAL ? ' part' : ''}${c === S0.sel && m === S0.selM ? ' on' : ''}" data-c="${esc(c)}" data-m="${m}">0</td>`;
      const k = Math.sqrt(Math.min(1, x / mx)), bg = rgbCss(mixS(PAL.h1, PAL.h4, k));
      return `<td class="${k > 0.55 ? 'ink' : ''}${m === PARTIAL ? ' part' : ''}${c === S0.sel && m === S0.selM ? ' on' : ''}${wv > 0 && x < wv ? ' wet' : ''}" style="background:${bg}" data-c="${esc(c)}" data-m="${m}">${S0.hmode === 'ratio' ? fmtMetric(x) : Y.yuanShort(v)}</td>`;
    }).join('')}</tr>`).join('') + `</tbody></table><p class="xs mf">* 11 月截至 11-20，不完整，不比较。斜线 = 缺口（没进来，不补）；细框 = 真实为 0。点格子 = 右侧看切片。</p>`;
  $$('td[data-c]', f).forEach(td => { td.addEventListener('click', () => select(td.dataset.c, td.dataset.m, true)); td.addEventListener('pointermove', e => Y.tip.show(tipHTML(td.dataset.c, td.dataset.m), { x: e.clientX, y: e.clientY })); td.addEventListener('pointerleave', () => Y.tip.hide()); });
}
function renderLegend() {
  const rs = [10, 30, 50, 70, 90].map(p => `<span style="background:color-mix(in oklab,var(--h4) ${p}%,var(--h1))"></span>`).join('');
  $('#legend').innerHTML = `<div class="lg"><i class="ramp">${rs}</i>${S0.hmode === 'ratio' ? '高度 = 相对该类中位数（1× = 平常）' : '高度 = 当月已确认支出'}，颜色同高度</div>
    <div class="lg"><i class="sw-part"></i>11 月* 不完整<i class="sw-gap" style="margin-left:8px"></i>缺口 · 不补<i class="sw-zero" style="margin-left:8px"></i>真实为 0</div>
    <div class="lg">${S0.housing ? '含居住' : '未含居住（固定 ¥4,200/月）'} · 比例尺最高 ${fmtMetric(maxMetric(), true)}</div>`;
}

function buildTicks() {
  const { THREE, st } = G;
  st.clearLabels('tick');
  const mx = maxMetric(); G.maxM = mx; G.ticks = tickList();
  for (const w of G.walls) {
    if (w.lines) { w.g.remove(w.lines); w.lines.geometry.dispose(); }
    const q = []; G.ticks.forEach(t => { const y = t / mx * HMAX; q.push(-w.w / 2, y, 0.004, w.w / 2, y, 0.004); });
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(q, 3));
    w.lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: new THREE.Color().setRGB(...PAL.line, THREE.SRGBColorSpace) })); w.g.add(w.lines);
  }
  G.lt = G.ticks.map(t => st.label(fmtMetric(t, true) + (S0.hmode === 'ratio' && t === 1 ? ' 中位' : ''), [0, t / mx * HMAX, 0], 'tick', { g: 'tick' }));
}
/* 高度：口径切换时柱子缓动到新高度（中途用 scale.y，到位后按真实高度重建圆角，避免圆角被拉长） */
function targetH(b) { const { c, m } = b.userData.cell; const x = metric(c, m) || 0; return Math.max(0.025, Math.min(1.1, x / G.maxM) * HMAX); }
function setHeights(animate) {
  const to = G.bars.map(targetH);
  if (!animate || Y.reduced()) { G.bars.forEach((b, k) => finalizeH(b, to[k])); G.tween = null; G.st.render(); return; }
  G.tween = { t0: performance.now(), ms: 650, from: G.bars.map(b => b.userData.h), to };
  G.st.render();
}
function finalizeH(b, h) {
  const { THREE } = G;
  if (Math.abs(b.userData.gh - h) > 1e-4) { b.geometry.dispose(); b.geometry = Y.roundedBox(THREE, BW, h, BD, BEV, 2); b.userData.gh = h; }
  b.scale.y = 1; b.userData.h = h;
  if (b.userData.partial) {
    if (b.userData.edge) { b.remove(b.userData.edge); b.userData.edge.geometry.dispose(); }
    const eg = new THREE.EdgesGeometry(new THREE.BoxGeometry(BW, h, BD)); eg.translate(0, h / 2, 0);
    const e = new THREE.LineSegments(eg, new THREE.LineDashedMaterial({ dashSize: 0.07, gapSize: 0.05, color: new THREE.Color().setRGB(...PAL.c2, THREE.SRGBColorSpace) })); e.computeLineDistances();
    b.add(e); b.userData.edge = e;
  }
}
function stepTween(t) {
  const tw = G && G.tween; if (!tw) return false;
  const k = Math.min(1, (t - tw.t0) / tw.ms), e = 1 - Math.pow(1 - k, 3);
  G.bars.forEach((b, n) => { const h = tw.from[n] + (tw.to[n] - tw.from[n]) * e; b.scale.y = h / b.userData.gh; b.userData.h = h; });
  if (k >= 1) { G.bars.forEach((b, n) => finalizeH(b, tw.to[n])); G.tween = null; return false; }
  return true;
}
/* 颜色：顶面明度 = √(值/上限)（俯视即热力图）；选中的类偏蓝，选中的格全蓝；悬停时同行同列保留、其余变淡；水位以下变淡 */
function barRGB(c, m) {
  const x = metric(c, m) || 0; let rgb = mixS(PAL.h1, PAL.h4, Math.sqrt(Math.min(1, x / G.maxM)));
  const isSel = c === S0.sel, isCell = isSel && m === S0.selM;
  if (isSel) rgb = mixS(rgb, PAL.sel, isCell ? 1 : 0.34);
  if (hot) { if (hot.c === c && hot.m === m) rgb = PAL.sel; else if (hot.c !== c && hot.m !== m) rgb = mixS(rgb, PAL.bg, 0.74); }
  else if (G.waterV > 0 && x < G.waterV && !isCell) rgb = mixS(rgb, PAL.bg, 0.58);
  return rgb;
}
function recolorAll() {
  const { THREE } = G, S = THREE.SRGBColorSpace, set = (mat, a) => mat.color.setRGB(a[0], a[1], a[2], S);
  set(G.plinth.material, PAL.floor); set(G.grid.material, PAL.soft);
  G.walls.forEach(w => { set(w.p.material, mixS(PAL.floor, PAL.bg, 0.35)); if (w.lines) set(w.lines.material, PAL.line); });
  const dark = Y.isDark();
  G.tiles.forEach(t => { t.material.map = dark ? G.hatch.dark : G.hatch.light; t.material.color.setRGB(1, 1, 1); t.material.needsUpdate = true; });
  G.zeros.forEach(z => set(z.material, PAL.c2));
  set(G.water.material, PAL.c8); set(G.waterEdge.material, PAL.c8);
  G.bars.forEach(b => {
    const { c, m } = b.userData.cell; set(b.material, barRGB(c, m));
    const isHot = hot && hot.c === c && hot.m === m;
    b.material.emissive.setRGB(...(isHot ? PAL.sel : [0, 0, 0]), S); b.material.emissiveIntensity = isHot ? 0.18 : 0;
    if (b.userData.edge) set(b.userData.edge.material, PAL.c2);
  });
  G.lc.forEach(l => { l.el.classList.toggle('on', l.el.dataset.cat === S0.sel); l.el.classList.toggle('dim', !!hot && hot.c !== l.el.dataset.cat); });
  G.lm.forEach((l, i) => { l.el.classList.toggle('k', MONTHS[i] === S0.selM || (hot && hot.m === MONTHS[i])); l.el.classList.toggle('dim', !!hot && hot.m !== MONTHS[i]); });
  G.st.render();
}
function setHot(cell) { hot = cell; recolorAll(); }
/* 每帧：墙按朝向显隐；标签贴到离镜头近的边；轴被压扁时收起对应标签（避免叠字） */
let lastTop = '';
function frameUpdate(cam) {
  const p = cam.position, s = G.st.st, az = s.az * D2R, el = s.el * D2R;
  for (const w of G.walls) w.g.visible = w.n.x * (p.x - w.c.x) + w.n.z * (p.z - w.c.z) > 0;
  const sZ = p.z >= 0 ? 1 : -1, sX = p.x > 0.01 ? 1 : -1;
  const zExt = Math.hypot(Math.sin(az), Math.sin(el) * Math.cos(az)), xExt = Math.hypot(Math.cos(az), Math.sin(el) * Math.sin(az)), yExt = Math.cos(el);
  G.lm.forEach((l, i) => { l.p.set(G.cx(i), 0, sZ * (G.D / 2 + PAD + 0.42)); l.show = xExt > 0.3; });
  G.lc.forEach((l, j) => { l.p.set(sX * (G.W / 2 + PAD + 0.2), 0, G.cz(j)); l.ax = sX > 0 ? 0 : -100; l.show = zExt > 0.3; });
  const fx = -sX * (G.W / 2 + PAD), fz = -sZ * (G.D / 2 + PAD);
  const leftSide = (fx * Math.cos(az) - fz * Math.sin(az)) < 0;
  G.lt.forEach((l, k) => { l.p.set(fx, G.ticks[k] / G.maxM * HMAX, fz); l.ax = leftSide ? -100 : 0; l.dx = leftSide ? -8 : 8; l.show = yExt > 0.3; });
  if (G.waterLbl.show) { G.waterLbl.p.set(-fx, G.water.position.y, fz); }
  $$('.lb.warn', vp).forEach(e => (e.style.opacity = s.el > 78 ? 0 : 1));
  const top = `<span class="badge badge-outline tnum">2025-12 → 2026-11 · 已确认支出</span><span class="badge badge-outline tnum">方位 ${Math.round(s.az)}° · 仰角 ${Math.round(s.el)}° · ${Math.round(100 / s.zoom)}%</span>`;
  if (top !== lastTop) { $('#vptop').innerHTML = top; lastTop = top; }
  for (const k of ['iso', 'top', 'front', 'side']) { const b = $('#presets [data-v="' + k + '"]'); const on = G.st.isPreset(k); if (b.classList.contains('on') !== on) b.classList.toggle('on', on); }
}
function preset(k) { if (G) { G.st.preset(k); Y.say({ iso: '等轴 3D', top: '俯视，等于热力图', front: '正视，按月', side: '侧视，按分类' }[k]); } }
function tipHTML(c, m) {
  const v = val[c][m], s = stats[c], note = NOTE[c + '|' + m];
  if (v == null) return '<b>缺口 · 不知道</b><span class="t2">' + esc(c) + ' · ' + monLong(m) + '</span><br>' + esc(note || '这一格的数据没进来，不补');
  let h = '<b>' + Y.yuan(v, true) + '</b><span class="t2">' + esc(c) + ' · ' + monLong(m) + '</span>';
  if (m === PARTIAL) h += '<br>截至 11-20，不完整：不和其它月比较';
  else if (v === 0) h += '<br>真实为 0（没有扣费），不是缺口';
  else if (s.med > 0) { const k = v / s.med; h += '<br>是该类完整月中位数的 ' + (k >= 10 ? Math.round(k) : k.toFixed(1)) + ' 倍'; }
  if (note && v !== 0) h += '<br>' + esc(note);
  return h;
}

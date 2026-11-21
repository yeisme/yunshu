/* ========= 3D：玻璃地板（y=0）上资产柱、下挂负债柱；Z 向四条车道；前方一根净值管线穿过地板 ========= */
const PX = 1, PZ = 1.25, HM = 3.0, VMAX = 420, SC = HM / VMAX, CW = 0.56, D2R = Math.PI / 180;
let G = null, hot = null;
const hexRGB = h => { h = h.replace('#', ''); return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255); };
const mixS = (a, b, k) => a.map((x, i) => x + (b[i] - x) * k);
let PAL = {};
const readPal = () => { const g = n => hexRGB(Y.css(n)); PAL = { 资产合计: mixS(g('--c1'), g('--g-bg'), 0.18), 房产: g('--h3'), 车与设备: g('--h2'), 现金: g('--h2'), 投资: g('--h3'), 负债合计: g('--g-debt'), 房贷: g('--g-debt'), 亲友借款: g('--g-debt-2'), 车贷: g('--g-debt'), 消费贷: g('--g-debt-2'), nw: g('--c4'), neg: g('--c6'), pos: g('--c5'), bg: g('--g-bg'), floor: g('--g-floor'), line: g('--g-line'), soft: g('--g-line-soft'), sel: g('--g-sel') }; };
const W = YEARS.length * PX, cx = i => -W / 2 + i * PX + PX / 2, z0 = (LANES.length - 1) * PZ / 2, cz = k => z0 - k * PZ, ZNW = cz(0) + 0.66, ZB = cz(LANES.length - 1) - 0.75;
function build3D(THREE) {
  const st = Y.stage(THREE, vp, {
    radius: 8.2, fitR: 7.4, target: [0, 0, 0], light: [-0.6, 0.8, 0.28], home: 'iso',
    presets: { iso: { az: -30, el: 14, fov: 28, zoom: 1.1, t: [-0.7, 0.15, 0.6] }, front: { az: 0, el: 0, fov: 9, zoom: 0.86, t: [0, 0, 0] }, below: { az: -24, el: -24, fov: 28, zoom: 1.02, t: [0, -0.5, 0.4] } },
    limits: { elMin: -42, elMax: 72, zMin: 0.45, zMax: 1.9 },
    onHover: h => { hot = h ? h.data : null; recolor(); },
    onHoverMove: (h, e) => { if (h) Y.tip.show(tipHTML(h.data), { x: e.clientX, y: e.clientY }); else Y.tip.hide(); },
    onClick: h => { if (h) selectYear(h.data.i, true); },
    onTheme: () => { readPal(); if (G) recolor(); },
    beforeRender: () => frameUpdate(),
    onFps: f => { $('#fps').textContent = Math.round(f) + ' fps · ' + (G.st.renderer.info.render.triangles / 1000).toFixed(1) + 'k 三角形/帧'; },
    onIdle: () => { $('#fps').textContent = '静止时不重绘 · 动起来才渲染'; },
    keys: { 1: () => preset('iso'), 2: () => preset('front'), 3: () => preset('below') }
  });
  G = { THREE, st, cols: [], lanes: [], nwPts: [], laneLbl: [] };
  readPal();
  const root = new THREE.Group(); st.scene.add(root);
  const DZ = LANES.length * PZ;
  /* 玻璃地板 = 零线：半透明，能看到下面挂着的负债；接资产柱的影子 */
  G.floor = new THREE.Mesh(new THREE.PlaneGeometry(W + 1.2, DZ + 1.6), new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.62, roughness: 0.35, depthWrite: false, side: THREE.DoubleSide }));
  G.floor.rotation.x = -Math.PI / 2; G.floor.position.z = (cz(0) + cz(LANES.length - 1)) / 2 + 0.2; G.floor.receiveShadow = true; G.floor.renderOrder = 2; root.add(G.floor);
  const gp = [];
  for (let i = 0; i <= YEARS.length; i++) gp.push(-W / 2 + i * PX, 0.002, ZB + 0.15, -W / 2 + i * PX, 0.002, ZNW + 0.35);
  const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(gp, 3));
  G.grid = new THREE.LineSegments(gg, new THREE.LineBasicMaterial({ transparent: true, opacity: 0.7 })); root.add(G.grid);
  /* 背板：±100 / 200 / 300 / 400 万刻度线，0 线加粗 */
  G.back = new THREE.Mesh(new THREE.PlaneGeometry(W + 1.2, 2 * HM + 0.8), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.55, depthWrite: false })); G.back.position.set(0, 0, ZB); root.add(G.back);
  const bp = []; [-400, -300, -200, -100, 100, 200, 300, 400].forEach(v => bp.push(-W / 2 - 0.6, v * SC, ZB + 0.003, W / 2 + 0.6, v * SC, ZB + 0.003));
  const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.Float32BufferAttribute(bp, 3));
  G.backLines = new THREE.LineSegments(bg, new THREE.LineBasicMaterial()); root.add(G.backLines);
  const zg = new THREE.BufferGeometry(); zg.setAttribute('position', new THREE.Float32BufferAttribute([-W / 2 - 0.6, 0, ZB + 0.004, W / 2 + 0.6, 0, ZB + 0.004], 3));
  G.zeroLine = new THREE.LineSegments(zg, new THREE.LineBasicMaterial()); root.add(G.zeroLine);
  [-400, -200, 0, 200, 400].forEach(v => st.label((v > 0 ? '+' : v < 0 ? '−' : '') + (v ? Math.abs(v) + '万' : '0 = 资产负债相等'), [-W / 2 - 0.6, v * SC, ZB], 'tick', { ax: -100, dx: -6 }));
  /* 柱：每条车道每年一组；上 = 资产（可堆两段），下 = 负债（可堆两段）。2026 不完整 → 半透明 */
  LANES.forEach((ln, k) => {
    const lg = new THREE.Group(); root.add(lg); G.lanes.push(lg);
    const dep = k === 0 ? 0.78 : CW;
    YEARS.forEach((yr, i) => {
      [['up', ln.up], ['down', ln.down]].forEach(([dir, segs]) => {
        let y0 = 0;
        segs.forEach(([name, arr]) => {
          const v = arr[i]; if (!v) return;
          const h = Math.max(0.012, v * SC);
          const mat = new THREE.MeshStandardMaterial({ roughness: 0.6 });
          if (yr === PART) Object.assign(mat, { transparent: true, opacity: 0.45, depthWrite: false });
          const m = new THREE.Mesh(Y.roundedBox(THREE, CW, h, dep, 0.035, 1), mat);
          m.position.set(cx(i), dir === 'up' ? y0 : -(y0 + h), cz(k)); m.castShadow = dir === 'up' && yr !== PART; m.receiveShadow = true;
          m.userData = { kind: 'col', i, k, name, v, dir };
          lg.add(m); st.pickables.push(m); G.cols.push(m); y0 += h;
        });
      });
    });
    G.laneLbl.push(st.label(esc(ln.name), [-W / 2 - 0.25, 0.02, cz(k)], 'lane', { ax: -100, g: 'lane' + k }));
  });
  /* 净值管线：逐年折线（不做平滑，平滑会在年与年之间编出不存在的峰谷）；年点小球，负值用负向色 */
  const pts = NW.map((v, i) => new THREE.Vector3(cx(i), v * SC, ZNW));
  const path = new THREE.CurvePath(); for (let i = 1; i < pts.length; i++) path.add(new THREE.LineCurve3(pts[i - 1], pts[i]));
  G.tube = new THREE.Mesh(new THREE.TubeGeometry(path, 220, 0.03, 8, false), new THREE.MeshStandardMaterial({ roughness: 0.35 })); G.tube.castShadow = true; root.add(G.tube);
  const sg = new THREE.SphereGeometry(0.075, 20, 14);
  pts.forEach((p, i) => { const s = new THREE.Mesh(sg, new THREE.MeshStandardMaterial({ roughness: 0.35 })); s.position.copy(p); s.castShadow = true; s.userData = { kind: 'nw', i }; root.add(s); st.pickables.push(s); G.nwPts.push(s); });
  /* 事件：资产重新超过负债（净值穿过地板的那一点，按年线性插值）、负债见顶 */
  const cxp = cx(crossI - 1) + crossT * PX;
  G.ring = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.022, 10, 48), new THREE.MeshStandardMaterial({ roughness: 0.4 })); G.ring.rotation.x = -Math.PI / 2; G.ring.position.set(cxp, 0.004, ZNW); root.add(G.ring);
  st.label(`${I('trending-up', 'i12')} ${YEARS[crossI]} 资产重新超过负债`, [cxp, 0.05, ZNW], 'ev pos', { ay: -150 });
  st.label(`${I('trending-down', 'i12')} 负债 ${YEARS[peakI]} 见顶 ${W2(TL[peakI])}，${YEARS[peakI + 1]} 起下降`, [cx(peakI), -TL[peakI] * SC, cz(0)], 'ev neg', { ay: 40 });
  st.label('净值 ' + W2(NW[NW.length - 1]) + '*', [cx(YEARS.length - 1), NW[NW.length - 1] * SC, ZNW], 'nw', { ax: 0, dx: 12 });
  G.ly = YEARS.map((yr, i) => st.label(String(yr) + (yr === PART ? '*' : ''), [cx(i), 0, ZNW + 0.95], 'yr'));
  /* 选中年份：一张淡蓝竖切片 */
  G.slice = new THREE.Mesh(new THREE.PlaneGeometry(DZ + 1.4, 2 * HM + 0.5), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.08, depthWrite: false, side: THREE.DoubleSide }));
  G.slice.rotation.y = Math.PI / 2; G.slice.position.set(cx(S0.selI), 0, (ZNW + ZB) / 2); root.add(G.slice);
  setLanes(S0.lanes); recolor();
  return st;
}
function recolor() {
  if (!G) return;
  const S = G.THREE.SRGBColorSpace, set = (m, a) => m.color.setRGB(a[0], a[1], a[2], S);
  set(G.floor.material, PAL.floor); set(G.grid.material, PAL.line); set(G.back.material, mixS(PAL.floor, PAL.bg, 0.3)); set(G.backLines.material, PAL.soft); set(G.zeroLine.material, mixS(PAL.line, [0, 0, 0], 0.25));
  set(G.tube.material, PAL.nw); set(G.ring.material, PAL.pos); set(G.slice.material, PAL.sel);
  G.cols.forEach(m => {
    const d = m.userData, isHot = hot && hot.kind === 'col' && hot.i === d.i && hot.k === d.k && hot.name === d.name;
    let c = PAL[d.name] || PAL.资产合计;
    if (hot && hot.i !== d.i) c = mixS(c, PAL.bg, 0.45);
    set(m.material, isHot ? mixS(c, PAL.sel, 0.6) : c);
    m.material.emissive.setRGB(...(isHot ? PAL.sel : [0, 0, 0]), S); m.material.emissiveIntensity = isHot ? 0.15 : 0;
  });
  G.nwPts.forEach((s, i) => { set(s.material, NW[i] < 0 ? PAL.neg : PAL.nw); s.scale.setScalar(hot && hot.kind === 'nw' && hot.i === i ? 1.5 : i === S0.selI ? 1.3 : 1); });
  G.ly.forEach((l, i) => l.el.classList.toggle('on', i === S0.selI));
  G.slice.position.x = cx(S0.selI);
  G.st.render();
}
function setLanes(on) { S0.lanes = on; if (G) { G.lanes.forEach((g, k) => (g.visible = k === 0 || on)); G.laneLbl.forEach((l, k) => (l.show = k === 0 || on)); G.st.render(); } }
let lastTop = '';
function frameUpdate() {
  const s = G.st.st;
  const t = `<span class="badge badge-outline tnum">资产 / 负债 / 净值 · 年末 · 万元</span><span class="badge badge-outline tnum">方位 ${Math.round(s.az)}° · 仰角 ${Math.round(s.el)}°${s.el < 0 ? '（在地板下面）' : ''}</span>`;
  if (t !== lastTop) { $('#vptop').innerHTML = t; lastTop = t; }
  for (const k of ['iso', 'front', 'below']) { const b = $('#presets [data-v="' + k + '"]'); const on = G.st.isPreset(k); if (b.classList.contains('on') !== on) b.classList.toggle('on', on); }
}
function preset(k) { if (G) { G.st.preset(k); Y.say({ iso: '等轴', front: '正视，等于 2D 合计图', below: '仰视，从地板下面看负债' }[k]); } }
function tipHTML(d) {
  const i = d.i, yr = YEARS[i], part = yr === PART ? '（截至 11-20）' : '';
  if (d.kind === 'nw') return `<b>净值 ${W2(NW[i])}</b><span class="t2">${yr} 年末${part}</span><div class="tr"><span>资产</span><span>${W2(TA[i])}</span></div><div class="tr"><span>负债</span><span>${W2(TL[i])}</span></div>${i ? `<div class="tr"><span>比上年</span><span>${Y.wan((NW[i] - NW[i - 1]) * 10000, { sign: true, d: 1 })}</span></div>` : ''}${NW[i] < 0 ? '<br>负债大于资产' : ''}`;
  const prev = i ? (d.dir === 'up' ? (A[d.name] || TA) : (L[d.name] || TL))[i - 1] : null;
  return `<b>${W2(d.v)}</b><span class="t2">${esc(d.name)} · ${yr} 年末${part}</span>${prev != null ? `<div class="tr"><span>比上年</span><span>${Y.wan((d.v - prev) * 10000, { sign: true, d: 1 })}</span></div>` : ''}${NOTE[yr] ? '<br>' + esc(NOTE[yr]) : ''}`;
}

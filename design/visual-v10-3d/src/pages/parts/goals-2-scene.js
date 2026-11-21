/* ========= 3D：黄道盘 + 时间环 + 扇区 + 星球（球体，真光照与投影）+ 3 个月尾迹 + 选中环 ========= */
let G = null, hot = null;
const hexRGB = h => { h = h.replace('#', ''); return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255); };
const mixS = (a, b, k) => a.map((x, i) => x + (b[i] - x) * k);
let PAL = {};
const readPal = () => { const g = n => hexRGB(Y.css(n)); PAL = { g: g('--state-positive'), y: g('--state-warning'), r: g('--state-negative'), bg: g('--g-bg'), floor: g('--g-floor'), line: g('--g-line'), soft: g('--g-line-soft'), sel: g('--g-sel'), ink: g('--g-ink') }; };
const posOf = (g, delay) => { const e = evalGoal(g, delay), r = e.late ? 0.62 : rad(e.m); return [r * Math.cos(g.th), g.size + 0.06, r * Math.sin(g.th)]; };
function build3D(THREE) {
  const st = Y.stage(THREE, vp, {
    radius: RMAX + 0.9, fitR: RMAX + 0.55, target: [0, 0, 0], light: [-0.5, 1, 0.42], home: 'iso',
    presets: { iso: { az: -16, el: 48, fov: 30, zoom: 0.96, t: [0, 0, 0.45] }, top: { az: 0, el: 89.4, fov: 12, zoom: 0.95, t: [0, 0, 0] }, near: { az: -16, el: 44, fov: 30, zoom: 0.5, t: [0, 0, 0.3] } },
    limits: { elMin: 8, elMax: 89.4, zMin: 0.3, zMax: 1.7 },
    onHover: h => { hot = h && h.data.kind === 'goal' ? h.data.g : null; recolor(); },
    onHoverMove: (h, e) => { if (h && h.data.kind === 'goal') Y.tip.show(tipHTML(h.data.g), { x: e.clientX, y: e.clientY }); else Y.tip.hide(); },
    onClick: h => { if (h && h.data.kind === 'goal') select(h.data.g.id, true); else if (S0.sel) select(null, true); },
    onTheme: () => { readPal(); if (G) recolor(); },
    onFrame: t => stepTween(t),
    beforeRender: () => frameUpdate(),
    onFps: f => { $('#fps').textContent = Math.round(f) + ' fps · ' + (G.st.renderer.info.render.triangles / 1000).toFixed(1) + 'k 三角形/帧'; },
    onIdle: () => { $('#fps').textContent = '静止时不重绘 · 动起来才渲染'; },
    keys: { 1: () => preset('iso'), 2: () => preset('top'), 3: () => preset('near'), Escape: () => { select(null, true); preset('iso'); } }
  });
  G = { THREE, st, planets: [], trails: [], lbl: {} };
  readPal();
  const root = new THREE.Group(); st.scene.add(root);
  G.disc = new THREE.Mesh(new THREE.CircleGeometry(RMAX + 1.2, 128), new THREE.MeshStandardMaterial({ roughness: 0.95 }));
  G.disc.rotation.x = -Math.PI / 2; G.disc.receiveShadow = true; root.add(G.disc);
  /* 时间环（对数刻度，环上写字）+ 扇区分隔线 */
  G.rings = RINGS.map(([m, txt], k) => {
    const r = rad(m), q = []; for (let i = 0; i < 160; i++) { const a = i / 160 * Math.PI * 2; q.push(r * Math.cos(a), 0.004, r * Math.sin(a)); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(q, 3));
    const ln = new THREE.LineLoop(g, new THREE.LineBasicMaterial({ transparent: true, opacity: m === 12 || m === 60 ? 1 : 0.75 })); root.add(ln);
    const a = 240 * Math.PI / 180; st.label(txt, [r * Math.cos(a), 0, r * Math.sin(a)], 'ring pill', { ax: -50, ay: -50 });
    return ln;
  });
  const sp = []; SECTORS.forEach((s, k) => { const a = (60 + k * 60) * Math.PI / 180; sp.push(0.62 * Math.cos(a), 0.004, 0.62 * Math.sin(a), (RMAX + 0.55) * Math.cos(a), 0.004, (RMAX + 0.55) * Math.sin(a)); const c = (90 + k * 60) * Math.PI / 180; st.label(I(s.icon, 'i12') + esc(s.name), [(RMAX + 0.95) * Math.cos(c), 0, (RMAX + 0.95) * Math.sin(c)], 'sec'); });
  const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
  G.secLines = new THREE.LineSegments(sg, new THREE.LineBasicMaterial({ transparent: true, opacity: 0.8 })); root.add(G.secLines);
  /* 太阳 = 今天 */
  G.sun = new THREE.Mesh(new THREE.SphereGeometry(0.22, 40, 28), new THREE.MeshStandardMaterial({ roughness: 0.4 })); G.sun.position.y = 0.24; G.sun.castShadow = true; root.add(G.sun);
  G.sunLbl = st.label('今天', [0, 0.5, 0], 'sun', { ay: -100 });
  /* 星球：共享一个 48×32 的球，按金额缩放 */
  const ball = new THREE.SphereGeometry(1, 48, 32);
  GOALS.forEach(g => {
    const m = new THREE.Mesh(ball, new THREE.MeshStandardMaterial({ roughness: 0.42, metalness: 0 }));
    m.position.fromArray(posOf(g, S0.delay)); m.scale.setScalar(g.size); m.castShadow = true; m.userData = { kind: 'goal', g };
    root.add(m); st.pickables.push(m); G.planets.push(m);
    const tr = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide })); root.add(tr); G.trails.push(tr);
    G.lbl[g.id] = st.label('', [0, 0, 0], 'pl', { ay: 0, dy: 6 }); G.lbl[g.id].g = g;
  });
  G.selRing = new THREE.Mesh(new THREE.TorusGeometry(1, 0.035, 10, 72), new THREE.MeshStandardMaterial({ roughness: 0.3 })); G.selRing.rotation.x = -Math.PI / 2; G.selRing.visible = false; root.add(G.selRing);
  updateGoals(false); recolor();
  return st;
}
/* 尾迹：从现在位置往外到「3 个月前」的位置，一条渐细的平面三角带。越靠近今天、对数刻度越拉开 → 尾迹越长 = 逼近得越快 */
function trailGeom(g, delay) {
  const e = evalGoal(g, delay), T = G.THREE; const geo = new T.BufferGeometry();
  if (e.late) { geo.setAttribute('position', new T.Float32BufferAttribute([], 3)); return geo; }
  const r1 = rad(e.m), r2 = rad(e.m + 3), c = Math.cos(g.th), s = Math.sin(g.th), px = -s, pz = c, w1 = g.size * 0.75, w2 = 0.015, y = 0.006;
  geo.setAttribute('position', new T.Float32BufferAttribute([r1 * c + px * w1, y, r1 * s + pz * w1, r1 * c - px * w1, y, r1 * s - pz * w1, r2 * c + px * w2, y, r2 * s + pz * w2, r2 * c - px * w2, y, r2 * s - pz * w2], 3));
  geo.setIndex([0, 1, 2, 2, 1, 3]); return geo;
}
function updateGoals(animate) {
  const to = GOALS.map(g => posOf(g, S0.delay));
  GOALS.forEach((g, i) => { const tr = G.trails[i]; tr.geometry.dispose(); tr.geometry = trailGeom(g, S0.delay); });
  if (animate && !Y.reduced()) { G.tween = { t0: performance.now(), ms: 700, from: G.planets.map(p => p.position.toArray()), to }; }
  else G.planets.forEach((p, i) => p.position.fromArray(to[i]));
  GOALS.forEach(g => { const e = evalGoal(g, S0.delay); G.lbl[g.id].el.innerHTML = esc(g.name) + '<small>' + Y.wan(g.A) + ' · ' + (e.late ? '来不及' : fmtM(e.m)) + '</small>'; G.lbl[g.id].w = 0; });
  G.sunLbl.el.textContent = S0.delay ? '今天 + ' + S0.delay + ' 个月' : '今天 ' + TODAY.slice(5);
  G.st.render();
}
function stepTween(t) {
  const tw = G && G.tween; if (!tw) return false;
  const k = Math.min(1, (t - tw.t0) / tw.ms), e = 1 - Math.pow(1 - k, 3);
  G.planets.forEach((p, i) => p.position.set(...tw.from[i].map((v, j) => v + (tw.to[i][j] - v) * e)));
  if (k >= 1) { G.tween = null; return false; } return true;
}
function recolor() {
  if (!G) return;
  const S = G.THREE.SRGBColorSpace, set = (m, a) => m.color.setRGB(a[0], a[1], a[2], S);
  set(G.disc.material, PAL.floor); G.rings.forEach(r => set(r.material, PAL.line)); set(G.secLines.material, PAL.soft); set(G.sun.material, PAL.ink); set(G.selRing.material, PAL.sel);
  G.planets.forEach((p, i) => {
    const g = GOALS[i], e = evalGoal(g, S0.delay), isHot = hot === g, isSel = S0.sel === g.id;
    let c = PAL[e.st]; if (S0.sel && !isSel && !isHot) c = mixS(c, PAL.bg, 0.55);
    set(p.material, c); p.material.transparent = e.late; p.material.opacity = e.late ? 0.45 : 1;
    p.material.emissive.setRGB(...(isHot ? c : [0, 0, 0]), S); p.material.emissiveIntensity = isHot ? 0.25 : 0;
    p.scale.setScalar(g.size * (isHot ? 1.1 : 1));
    set(G.trails[i].material, PAL[e.st]); G.trails[i].material.opacity = S0.sel && !isSel ? 0.1 : 0.32;
    G.lbl[g.id].el.classList.toggle('dim', !!S0.sel && !isSel && !isHot); G.lbl[g.id].el.classList.toggle('on', isSel);
  });
  G.st.render();
}
let lastTop = '';
function frameUpdate() {
  const s = G.st.st;
  const cam = G.st.camera, H = G.st.H, th = Math.tan(cam.fov * Math.PI / 360), placed = [], sc = {};
  GOALS.slice().sort((a, b) => a.m0 - b.m0).forEach(g => {
    const pl = G.planets[GOALS.indexOf(g)], l = G.lbl[g.id]; l.p.copy(pl.position);
    const q = G.st.toScreen(pl.position, sc), rp = g.size / (cam.position.distanceTo(pl.position) * th) * H / 2;
    const w = l.w || (l.w = l.el.offsetWidth || 80), h = 30;
    const opts = [[0, rp + 4, q.x - w / 2, q.y + rp + 4], [-100, -rp - 4, q.x - w / 2, q.y - rp - 4 - h], ['r', 0, q.x + rp + 6, q.y - h / 2], ['l', 0, q.x - rp - 6 - w, q.y - h / 2]];
    let pick = opts.find(o => !placed.some(r => o[2] < r[0] + r[2] && o[2] + w > r[0] && o[3] < r[1] + r[3] && o[3] + h > r[1])) || opts[0];
    if (pick[0] === 'r') { l.ax = 0; l.ay = -50; l.dx = rp + 6; l.dy = 0; } else if (pick[0] === 'l') { l.ax = -100; l.ay = -50; l.dx = -rp - 6; l.dy = 0; } else { l.ax = -50; l.ay = pick[0]; l.dx = 0; l.dy = pick[1]; }
    placed.push([pick[2], pick[3], w, h]);
  });
  const sel = S0.sel && G.planets.find(p => p.userData.g.id === S0.sel);
  G.selRing.visible = !!sel; if (sel) { G.selRing.position.set(sel.position.x, 0.012, sel.position.z); G.selRing.scale.setScalar(sel.userData.g.size * 1.45); }
  const n = GOALS.filter(g => evalGoal(g, S0.delay).m < 12).length;
  const t = `<span class="badge badge-outline tnum">${GOALS.length} 个目标 · 1 年内到期 ${n} 个</span><span class="badge badge-outline tnum">方位 ${Math.round(s.az)}° · 仰角 ${Math.round(s.el)}°</span>`;
  if (t !== lastTop) { $('#vptop').innerHTML = t; lastTop = t; }
  for (const k of ['iso', 'top', 'near']) { const b = $('#presets [data-v="' + k + '"]'); const on = G.st.isPreset(k); if (b.classList.contains('on') !== on) b.classList.toggle('on', on); }
}
function preset(k) { if (G) { G.st.preset(k); Y.say({ iso: '总览', top: '俯视，时间罗盘', near: '只看 3 年内' }[k]); } }
function tipHTML(g) {
  const e = evalGoal(g, S0.delay), s = ST[e.st], sec = SECTORS.find(x => x.id === g.sec).name;
  const gap = e.r - g.c;
  return `<b>${esc(g.name)}</b><span class="t2">${sec} · 死线 ${fmtDue(g.due)} · ${e.late ? '推迟后已来不及' : '还有 ' + fmtM(e.m)}</span>` +
    `<div class="tr"><span>目标金额</span><span>${Y.int(g.A)}</span></div><div class="tr"><span>已存</span><span>${Y.int(g.S)}（${Math.round(g.S / g.A * 100)}%）</span></div>` +
    `<div class="tr"><span>每月需存</span><span>${perMonth(e.r)}</span></div><div class="tr"><span>现在每月存</span><span>${Y.int(g.c)}/月</span></div>` +
    `<br>${s.name}：${e.late ? '死线前存不够了' : e.st === 'g' ? '现在的节奏就够' : '每月差 ' + Y.int(gap) + '（是现在月存额的 ' + Math.round(gap / g.c * 100) + '%）'}`;
}

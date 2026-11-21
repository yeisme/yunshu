function build3D(THREE) {
  const st = Y.stage(THREE, vp, {
    radius: 8.4, fitR: 8.1, target: [0, 1.0, 0], light: [-0.57, 0.82, 0.06], lightTop: true, home: 'iso',
    presets: {
      iso: { az: -34, el: 30, fov: 28, zoom: 1.04, t: [-0.35, 0.5, 1.0] },
      top: { az: 0, el: 89.4, fov: 9, zoom: 0.83, t: [0.45, 0, 0] },
      front: { az: 0, el: 0.5, fov: 9, zoom: 0.8, t: [0, 1.9, 0] },
      side: { az: 90, el: 0.5, fov: 9, zoom: 0.8, t: [0, 1.9, 0] }
    },
    limits: { elMin: 0.5, elMax: 89.4, zMin: 0.42, zMax: 1.9 },
    panBox: [-6, 6, 0, 3.5, -6, 6],
    onHover: h => setHot(h && h.data.cell ? h.data.cell : null),
    onHoverMove: (h, e) => { if (h && h.data.cell) Y.tip.show(tipHTML(h.data.cell.c, h.data.cell.m), { x: e.clientX, y: e.clientY }); else Y.tip.hide(); },
    onClick: h => { if (h && h.data.cell) select(h.data.cell.c, h.data.cell.m, true); },
    onTheme: () => { readPal(); if (G) recolorAll(); },
    onFrame: t => stepTween(t),
    beforeRender: cam => frameUpdate(cam),
    onFps: f => { $('#fps').textContent = Math.round(f) + ' fps · ' + (G.st.renderer.info.render.triangles / 1000).toFixed(1) + 'k 三角形/帧'; },
    onIdle: () => { $('#fps').textContent = '静止时不重绘 · 动起来才渲染'; },
    keys: { 1: () => preset('iso'), 2: () => preset('top'), 3: () => preset('front'), 4: () => preset('side') }
  });
  G = { THREE, st, root: new THREE.Group(), bars: [], walls: [], tween: null };
  st.scene.add(G.root);
  G.hatch = { light: Y.hatch(THREE, '#D97706', '#FFF7E6'), dark: Y.hatch(THREE, '#FBBF24', '#2A2112') };
  readPal(); buildScene(); setHeights(false); recolorAll();
  return st;
}
function disposeTree(o) { o.traverse(x => { if (x.geometry) x.geometry.dispose(); if (x.material) [].concat(x.material).forEach(m => m.dispose()); }); }
function buildScene() {
  const { THREE, st, root } = G;
  disposeTree(root); root.clear(); st.clearLabels(); st.pickables.length = 0; G.bars = []; G.walls = []; G.tiles = []; G.zeros = [];
  const rows = rowsOf(), W = MONTHS.length * PX, D = rows.length * PZ, x0 = -W / 2, z0 = -D / 2;
  Object.assign(G, { rows, W, D, x0, z0 });
  G.cx = i => x0 + i * PX + PX / 2; G.cz = j => z0 + j * PZ + PZ / 2;
  /* 地台：圆角厚板，哑光，接影子 */
  G.plinth = new THREE.Mesh(Y.roundedBox(THREE, W + 2 * PAD, 0.2, D + 2 * PAD, 0.07, 1), new THREE.MeshStandardMaterial({ roughness: 0.94 }));
  G.plinth.position.y = -0.2; G.plinth.receiveShadow = true; root.add(G.plinth);
  const gp = [];
  for (let i = 0; i <= MONTHS.length; i++) gp.push(x0 + i * PX, 0.003, z0, x0 + i * PX, 0.003, z0 + D);
  for (let j = 0; j <= rows.length; j++) gp.push(x0, 0.003, z0 + j * PZ, x0 + W, 0.003, z0 + j * PZ);
  const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(gp, 3));
  G.grid = new THREE.LineSegments(gg, new THREE.LineBasicMaterial()); root.add(G.grid);
  /* 柱 / 缺口地砖 / 真实为 0 的空框 */
  const plane = new THREE.PlaneGeometry(BW, BD);
  rows.forEach((c, j) => MONTHS.forEach((m, i) => {
    const v = val[c][m], cell = { c, m, i, j };
    if (v == null) {
      const t = new THREE.Mesh(plane, new THREE.MeshStandardMaterial({ roughness: 1 }));
      t.rotation.x = -Math.PI / 2; t.position.set(G.cx(i), 0.006, G.cz(j)); t.userData = { cell, kind: 'gap' }; t.receiveShadow = true;
      root.add(t); st.pickables.push(t); G.tiles.push(t);
      st.label('缺口', [G.cx(i), 0.42, G.cz(j)], 'warn', { g: 'gap' });
      return;
    }
    if (v === 0) {
      const h = BW / 2, q = [-h, 0.006, -h, h, 0.006, -h, h, 0.006, h, -h, 0.006, h];
      const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(q, 3));
      const loop = new THREE.LineLoop(lg, new THREE.LineDashedMaterial({ dashSize: 0.06, gapSize: m === PARTIAL ? 0.05 : 0 })); loop.computeLineDistances();
      loop.position.set(G.cx(i), 0, G.cz(j)); root.add(loop); G.zeros.push(loop);
      const pk = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ visible: false })); pk.rotation.x = -Math.PI / 2; pk.position.set(G.cx(i), 0.01, G.cz(j)); pk.userData = { cell, kind: 'zero' };
      root.add(pk); st.pickables.push(pk);
      return;
    }
    const partial = m === PARTIAL;
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.56, metalness: 0 });
    if (partial) Object.assign(mat, { transparent: true, opacity: 0.3, depthWrite: false });
    const mesh = new THREE.Mesh(Y.roundedBox(THREE, BW, 1, BD, BEV, 2), mat);
    mesh.position.set(G.cx(i), 0, G.cz(j)); mesh.castShadow = !partial; mesh.receiveShadow = true; /* 斜视时接影子（深度线索）；俯视 = 热力图时主光转到正上方，影子藏到柱子底下，顶面颜色才准 */
    mesh.userData = { cell, kind: 'bar', gh: 1, h: 0.001, partial };
    root.add(mesh); st.pickables.push(mesh); G.bars.push(mesh);
  }));
  /* 四面墙：法线朝内 + 只画正面 → 永远只看到远处那两面（和 v8 的 backface-visibility 同一个思路） */
  const WH = HMAX + 0.4;
  const wall = (w, pos, rotY, n) => {
    const g = new THREE.Group(), p = new THREE.Mesh(new THREE.PlaneGeometry(w, WH), new THREE.MeshBasicMaterial());
    p.position.y = WH / 2; /* 墙不打光：纯色背板，转到哪个角度都一样亮 */ g.add(p); g.position.set(...pos); g.rotation.y = rotY; root.add(g);
    G.walls.push({ g, p, w, n: new THREE.Vector3(...n), c: new THREE.Vector3(...pos), lines: null });
  };
  wall(W + 2 * PAD, [0, 0, z0 - PAD], 0, [0, 0, 1]);
  wall(W + 2 * PAD, [0, 0, -z0 + PAD], Math.PI, [0, 0, -1]);
  wall(D + 2 * PAD, [x0 - PAD, 0, 0], Math.PI / 2, [1, 0, 0]);
  wall(D + 2 * PAD, [-x0 + PAD, 0, 0], -Math.PI / 2, [-1, 0, 0]);
  /* 水位面：半透明、不写深度；下面的柱子被「淹」掉变淡 */
  G.water = new THREE.Mesh(new THREE.PlaneGeometry(W + 2 * PAD, D + 2 * PAD), new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.2, depthWrite: false, roughness: 0.25, side: THREE.DoubleSide }));
  G.water.rotation.x = -Math.PI / 2; G.water.visible = false; root.add(G.water);
  const wq = [x0 - PAD, 0, z0 - PAD, -x0 + PAD, 0, z0 - PAD, -x0 + PAD, 0, -z0 + PAD, x0 - PAD, 0, -z0 + PAD];
  const wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.Float32BufferAttribute(wq, 3));
  G.waterEdge = new THREE.LineLoop(wg, new THREE.LineBasicMaterial({ transparent: true, opacity: 0.85 })); G.waterEdge.visible = false; root.add(G.waterEdge);
  G.waterLbl = st.label('', [0, 0, 0], 'water', { g: 'water', ax: -50, ay: -130 }); G.waterLbl.show = false;
  /* 标签：月（贴离镜头近的那条长边）、分类（贴离镜头近的那条短边，可点）、金额刻度（贴最远那条竖棱） */
  G.lm = MONTHS.map((m, i) => st.label(monShort(m) + (m === PARTIAL ? '*' : ''), [G.cx(i), 0, 0], 'mon' + (m === PARTIAL ? ' part' : ''), { g: 'mon' }));
  G.lc = rows.map((c, j) => { const l = st.label(esc(c), [0, 0, G.cz(j)], 'cat', { g: 'cat' }); l.el.dataset.cat = c; l.el.addEventListener('pointerdown', e => e.stopPropagation()); l.el.addEventListener('click', () => select(c, S0.selM, true)); return l; });
  buildTicks();
}

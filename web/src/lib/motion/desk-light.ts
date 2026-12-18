/**
 * 指光（pointer light）与按压涟漪：壳层唯一的 JS 光源控制器，App 挂载一次。
 * 规范：spec/UI-SYSTEM-V3.md §3.2；样式：styles/shell.css。
 *
 * - 指光：桌面端（hover + fine pointer）指针附近 LIGHT_REACH 内的面板描边被同一个光心照亮
 *   （data-light="on"），相邻面板沿缝隙连成一片；指针所在的可点卡片 / Hero 另有柔光（data-light-fill="on"）。
 *   每帧最多一次 rAF；只写面板自身的 --lx / --ly（@property inherits:false，不波及子树重算）。
 *   滚动时跟随重算；指针离开窗口、悬停在弹层上、页面隐藏、reduced 档时熄灭。
 * - 涟漪：主按钮 / 危险按钮按下时从按下点扩散，键盘触发从中心扩散；data-ripple 在 a / b 间交替以重启动画。
 * - 触屏：不启用指光；注册被动 touchstart 让 iOS 的 :active 生效。
 */

type MotionMode = "expressive" | "subtle" | "reduced";

/** 指光半径（px），与 shell.css 的 --light-reach 保持一致。 */
export const LIGHT_REACH = 180;

/** 会被指光照亮描边的面板类名（都是定位元素；today-split / ys-kpi-strip 的定位由 shell.css 补上）。 */
export const LIGHT_CLASSES = [
  "ys-spatial-card",
  "ys-spatial-hero",
  "today-split",
  "ys-kpi-strip",
  "ys-account-tile",
  "ys-sidebar-capsule",
  "ys-spatial-command-pill",
] as const;

/** 指针在其上方时额外出现柔光的面板类名。 */
export const FILL_CLASSES = ["ys-spatial-card-interactive", "ys-spatial-hero", "ys-account-tile"] as const;

/** 会出涟漪的按钮：主按钮 / 危险按钮（xs 尺寸的 ::after 被用作扩大热区，跳过），以及显式声明的宿主。 */
export const RIPPLE_SELECTOR =
  '[data-slot="button"][data-variant="default"]:not([data-size="xs"]):not([data-size="icon-xs"]),' +
  '[data-slot="button"][data-variant="destructive"]:not([data-size="xs"]):not([data-size="icon-xs"]),' +
  "[data-ripple-host]";

export type RectLike = { left: number; top: number; right: number; bottom: number };

/** 点到矩形的最短距离；点在矩形内为 0。 */
export function distanceToRect(x: number, y: number, r: RectLike): number {
  const dx = Math.max(r.left - x, 0, x - r.right);
  const dy = Math.max(r.top - y, 0, y - r.bottom);
  return Math.hypot(dx, dy);
}

/** 涟漪需要扩散到的半径：按下点到最远角的距离（向上取整，保证盖满）。 */
export function rippleRadius(x: number, y: number, width: number, height: number): number {
  return Math.ceil(Math.hypot(Math.max(x, width - x), Math.max(y, height - y)));
}

function readMode(win: Window): MotionMode {
  if (win.matchMedia("(prefers-reduced-motion: reduce)").matches) return "reduced";
  const v = win.document.documentElement.dataset.motion;
  return v === "subtle" || v === "reduced" ? v : "expressive";
}

function hasFreePseudo(win: Window, el: Element, pseudo: "::before" | "::after"): boolean {
  const content = win.getComputedStyle(el, pseudo).content;
  return content === "none" || content === "normal" || content === "";
}

export function installDeskLight(doc: Document = document): () => void {
  const win = doc.defaultView;
  if (!win || typeof win.requestAnimationFrame !== "function") return () => {};

  const fineQuery = win.matchMedia("(hover: hover) and (pointer: fine)");
  const reduceQuery = win.matchMedia("(prefers-reduced-motion: reduce)");
  let mode = readMode(win);
  let fine = fineQuery.matches;

  const collections = LIGHT_CLASSES.map((c) => doc.getElementsByClassName(c));
  // 面板自身已在用 ::before / ::after 的，不抢；第一次点亮前检查一次并缓存。
  const edgeOk = new WeakMap<Element, boolean>();
  const fillOk = new WeakMap<Element, boolean>();

  let lit = new Set<HTMLElement>();
  let filled: HTMLElement | null = null;
  let px = 0;
  let py = 0;
  let active = false;
  let raf = 0;

  const off = (el: HTMLElement) => {
    if (el.dataset.light === "on") el.dataset.light = "off";
  };
  const unfill = () => {
    if (filled) {
      filled.dataset.lightFill = "off";
      filled = null;
    }
  };
  const extinguish = () => {
    lit.forEach(off);
    lit = new Set();
    unfill();
  };

  const frame = () => {
    raf = 0;
    if (!active || !fine || mode === "reduced" || doc.hidden) {
      extinguish();
      return;
    }
    const vw = win.innerWidth;
    const vh = win.innerHeight;
    const next = new Set<HTMLElement>();
    let fillTarget: HTMLElement | null = null;
    let fillArea = Infinity;
    for (const collection of collections) {
      for (let i = 0; i < collection.length; i += 1) {
        const el = collection[i] as HTMLElement;
        if (next.has(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue;
        const d = distanceToRect(px, py, r);
        if (d > LIGHT_REACH) continue;
        let ok = edgeOk.get(el);
        if (ok === undefined) {
          ok = el.dataset.light !== undefined || hasFreePseudo(win, el, "::after");
          edgeOk.set(el, ok);
        }
        if (!ok) continue;
        el.style.setProperty("--lx", `${(px - r.left).toFixed(1)}px`);
        el.style.setProperty("--ly", `${(py - r.top).toFixed(1)}px`);
        if (el.dataset.light !== "on") el.dataset.light = "on";
        next.add(el);
        if (d === 0 && mode === "expressive" && FILL_CLASSES.some((c) => el.classList.contains(c))) {
          let canFill = fillOk.get(el);
          if (canFill === undefined) {
            canFill = el.dataset.lightFill !== undefined || hasFreePseudo(win, el, "::before");
            fillOk.set(el, canFill);
          }
          const area = r.width * r.height;
          if (canFill && area < fillArea) {
            fillTarget = el;
            fillArea = area;
          }
        }
      }
    }
    lit.forEach((el) => {
      if (!next.has(el)) off(el);
    });
    lit = next;
    if (fillTarget !== filled) {
      unfill();
      if (fillTarget) {
        fillTarget.dataset.lightFill = "on";
        filled = fillTarget;
      }
    }
  };

  const schedule = () => {
    if (!raf) raf = win.requestAnimationFrame(frame);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    px = e.clientX;
    py = e.clientY;
    // 悬停在弹层（portal 到 body，不在壳层内）上时熄灭，被遮住的面板不用算。
    const target = e.target as Element | null;
    active = Boolean(target && typeof target.closest === "function" && target.closest(".yunshu-shell"));
    schedule();
  };
  const onPointerOut = (e: PointerEvent) => {
    if (e.relatedTarget) return;
    active = false;
    schedule();
  };
  const onScroll = () => {
    if (active) schedule();
  };
  const onBlur = () => {
    active = false;
    schedule();
  };
  const onEnvChange = () => {
    mode = readMode(win);
    fine = fineQuery.matches;
    schedule();
  };

  let flip = false;
  const ripple = (el: HTMLElement, clientX: number, clientY: number) => {
    if (mode === "reduced") return;
    const r = el.getBoundingClientRect();
    const x = clientX - r.left;
    const y = clientY - r.top;
    el.style.setProperty("--rx", `${x.toFixed(1)}px`);
    el.style.setProperty("--ry", `${y.toFixed(1)}px`);
    el.style.setProperty("--ripple-max", `${rippleRadius(x, y, r.width, r.height)}px`);
    flip = !flip;
    el.dataset.ripple = flip ? "a" : "b";
  };
  const rippleHost = (target: EventTarget | null): HTMLElement | null => {
    const el = target as Element | null;
    if (!el || typeof el.closest !== "function") return null;
    const host = el.closest<HTMLElement>(RIPPLE_SELECTOR);
    if (!host || host.matches(":disabled") || host.getAttribute("aria-disabled") === "true") return null;
    return host;
  };
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const host = rippleHost(e.target);
    if (host) ripple(host, e.clientX, e.clientY);
  };
  const onClick = (e: MouseEvent) => {
    // detail === 0：键盘（Enter / Space）触发的点击，从中心扩散。
    if (e.detail !== 0) return;
    const host = rippleHost(e.target);
    if (!host) return;
    const r = host.getBoundingClientRect();
    ripple(host, r.left + r.width / 2, r.top + r.height / 2);
  };
  const noop = () => {};

  const motionObserver = new MutationObserver(onEnvChange);
  motionObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-motion"] });
  fineQuery.addEventListener("change", onEnvChange);
  reduceQuery.addEventListener("change", onEnvChange);
  doc.addEventListener("pointermove", onPointerMove, { passive: true });
  doc.addEventListener("pointerout", onPointerOut, { passive: true });
  doc.addEventListener("pointerdown", onPointerDown, { passive: true, capture: true });
  doc.addEventListener("click", onClick, { passive: true, capture: true });
  doc.addEventListener("touchstart", noop, { passive: true });
  doc.addEventListener("visibilitychange", schedule);
  win.addEventListener("scroll", onScroll, { passive: true, capture: true });
  win.addEventListener("blur", onBlur);

  return () => {
    if (raf) win.cancelAnimationFrame(raf);
    raf = 0;
    active = false;
    extinguish();
    motionObserver.disconnect();
    fineQuery.removeEventListener("change", onEnvChange);
    reduceQuery.removeEventListener("change", onEnvChange);
    doc.removeEventListener("pointermove", onPointerMove);
    doc.removeEventListener("pointerout", onPointerOut);
    doc.removeEventListener("pointerdown", onPointerDown, { capture: true });
    doc.removeEventListener("click", onClick, { capture: true });
    doc.removeEventListener("touchstart", noop);
    doc.removeEventListener("visibilitychange", schedule);
    win.removeEventListener("scroll", onScroll, { capture: true });
    win.removeEventListener("blur", onBlur);
  };
}

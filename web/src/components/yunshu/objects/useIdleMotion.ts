import { useEffect, type RefObject } from "react";
import { readMotionMode } from "@/lib/motion/use-motion";

export interface IdleMotionOptions {
  /** 关闭后宿主不带 data-idle，空闲微动 CSS 完全不生效 */
  enabled?: boolean;
  /** 交互结束后多久恢复空闲微动（UI-SYSTEM-V3 §1.2：1.5s） */
  resumeDelayMs?: number;
}

/**
 * 空闲微动控制器（UI-SYSTEM-V3 §1.2「空闲 Idle」硬约束）：
 * 只给宿主元素写 data-idle="on" | "paused"，由 CSS 决定谁动、怎么动；不触发 React 重渲染。
 *
 * - 仅 expressive 档位生效：reduced（含系统「减弱动态」）时不挂 data-idle；subtle / reduced 的 CSS 规则本身也不挂动画，
 *   所以档位在运行中切换时无需重建监听。不依赖 ThemeProvider，可在任何树里使用（含 SSR 测试）。
 * - 不在视口内（IntersectionObserver）、窗口隐藏（visibilitychange）时暂停。
 * - 指针进入 / 按下 / 拖动、键盘、滚轮操作时立即暂停，交互结束 resumeDelayMs 后恢复。
 * - 暂停用 animation-play-state: paused，保持当前位置，不会突然弹回原位。
 */
export function useIdleMotion(ref: RefObject<HTMLElement | null>, { enabled = true, resumeDelayMs = 1500 }: IdleMotionOptions = {}) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!enabled || readMotionMode() === "reduced" || typeof IntersectionObserver === "undefined") {
      delete el.dataset.idle;
      return;
    }

    let visible = false;
    let hovered = false;
    let pressed = false;
    let lastInteraction = performance.now();
    let timer = 0;

    const apply = () => {
      const quiet = performance.now() - lastInteraction >= resumeDelayMs;
      el.dataset.idle = visible && !document.hidden && !hovered && !pressed && quiet ? "on" : "paused";
    };
    const scheduleResume = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(apply, resumeDelayMs + 16);
    };
    const touch = () => {
      lastInteraction = performance.now();
      apply();
      scheduleResume();
    };
    const onPointerEnter = (e: PointerEvent) => {
      if (e.pointerType === "mouse") hovered = true;
      touch();
    };
    const onPointerLeave = () => {
      hovered = false;
      touch();
    };
    const onPointerDown = () => {
      pressed = true;
      touch();
    };
    const onPointerUp = () => {
      if (!pressed) return;
      pressed = false;
      touch();
    };

    const io = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        visible = Boolean(entry?.isIntersecting);
        apply();
      },
      { threshold: 0.15 },
    );
    io.observe(el);

    el.dataset.idle = "paused";
    document.addEventListener("visibilitychange", apply);
    el.addEventListener("pointerenter", onPointerEnter);
    el.addEventListener("pointerleave", onPointerLeave);
    el.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerUp, true);
    el.addEventListener("keydown", touch, true);
    el.addEventListener("wheel", touch, { capture: true, passive: true });
    el.addEventListener("focusin", touch);
    scheduleResume();

    return () => {
      window.clearTimeout(timer);
      io.disconnect();
      document.removeEventListener("visibilitychange", apply);
      el.removeEventListener("pointerenter", onPointerEnter);
      el.removeEventListener("pointerleave", onPointerLeave);
      el.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerUp, true);
      el.removeEventListener("keydown", touch, true);
      el.removeEventListener("wheel", touch, true);
      el.removeEventListener("focusin", touch);
      delete el.dataset.idle;
    };
  }, [ref, enabled, resumeDelayMs]);
}

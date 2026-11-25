import { useSyncExternalStore } from "react";

/**
 * 窄屏判定：与 Tailwind `md` 断点对齐（< 768px = 手机 / 窄窗口）。
 * 只用于「结构切换」（表格 ↔ 卡片列表这类整块换 DOM 的场景）；纯样式差异请直接写 `max-md:` 工具类。
 * 用 useSyncExternalStore 订阅 matchMedia，旋转屏幕 / 拖窗口时同步更新，且只渲染一套 DOM
 * （不像 `hidden md:block` 那样把两套结构都塞进页面，避免重复 data-testid 与隐藏 svg 干扰审计）。
 */
export const MOBILE_QUERY = "(max-width: 767px)";

function subscribe(onChange: () => void) {
  const mq = window.matchMedia(MOBILE_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

export function useIsMobile(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(MOBILE_QUERY).matches,
    () => false,
  );
}

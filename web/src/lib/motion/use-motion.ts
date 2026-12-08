import { useSyncExternalStore } from "react";
import { useTheme, type MotionChoice } from "@/lib/theme";

const REDUCE_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReduce(onChange: () => void) {
  const mq = window.matchMedia(REDUCE_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

/** 生效档位：系统减弱动态永远优先。 */
export function useMotionMode(): MotionChoice {
  const { motion } = useTheme();
  const systemReduce = useSyncExternalStore(subscribeReduce, () => window.matchMedia(REDUCE_QUERY).matches, () => false);
  return systemReduce ? "reduced" : motion;
}

/** 非 Hook 版本：给 rAF 循环在每次启动前读取。 */
export function readMotionMode(): MotionChoice {
  if (typeof window === "undefined") return "reduced";
  if (window.matchMedia(REDUCE_QUERY).matches) return "reduced";
  const v = document.documentElement.dataset.motion;
  return v === "subtle" || v === "reduced" ? v : "expressive";
}

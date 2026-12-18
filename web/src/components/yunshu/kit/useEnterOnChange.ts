import { useEffect, useRef, type RefObject } from "react";
import { readMotionMode } from "@/lib/motion/use-motion";

/**
 * 入场重放（UI-SYSTEM-V3 §1.2「入场 Enter」）：用于「切换页签但内容容器不重挂载」的场景
 * （例如规划与工具、Agent 与连接的页签）。key 变化时，容器前 6 个子区块依次 8px 上浮淡入（40ms 交错）。
 * 首次挂载不重放——首次入场由 styles/motion.css 的 #main 规则负责，避免播两遍。
 */
export function useEnterOnChange(ref: RefObject<HTMLElement | null>, key: string) {
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const el = ref.current;
    if (!el || typeof el.animate !== "function") return;
    const mode = readMotionMode();
    if (mode === "reduced") return;
    const rise = mode === "subtle" ? "4px" : "8px";
    // 单子节点的包裹层向下穿透，让交错落在真正的区块上而不是整块一起动
    let scope: Element = el;
    while (scope.children.length === 1 && scope.firstElementChild) scope = scope.firstElementChild;
    const children = Array.from(scope.children).slice(0, 6) as HTMLElement[];
    const animations = children.map((child, i) =>
      child.animate([{ opacity: 0, translate: `0 ${rise}` }, { opacity: 1, translate: "0 0" }], {
        duration: mode === "subtle" ? 180 : 240,
        delay: i * 40,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "backwards",
      }),
    );
    return () => animations.forEach((a) => a.cancel());
  }, [ref, key]);
}

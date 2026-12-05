import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { readMotionMode, useMotionMode } from "@/lib/motion/use-motion";
import { usePrivacy } from "@/lib/privacy";
import { RubberStamp, type StampLabel } from "./MotionPrimitives";

interface Snapshot {
  node: HTMLElement;
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Ghost extends Snapshot {
  id: string;
  label: StampLabel | null;
}

/** Keep the snapshot outside the live row registry, focus order and containing form. */
export function cleanGhostClone(node: HTMLElement) {
  for (const el of [node, ...node.querySelectorAll("*")]) {
    for (const name of el.getAttributeNames()) {
      if (["id", "name", "tabindex", "autofocus", "data-testid", "data-kbd-focused", "data-ghost-key"].includes(name)
        || name.startsWith("aria-") || name.startsWith("on")) el.removeAttribute(name);
    }
  }
  node.inert = true;
}

function ExitCopy({ ghost, remove }: { ghost: Ghost; remove: (ghost: Ghost) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    host.current?.replaceChildren(ghost.node);
    if (ghost.label !== null || !wrapper.current) return;
    const fade = wrapper.current.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, fill: "forwards" });
    fade.onfinish = () => remove(ghost);
    return () => fade.cancel();
  }, [ghost, remove]);
  return (
    <div ref={wrapper} className={ghost.label === null ? "absolute pointer-events-none" : "ys-exit-ghost"} inert
      style={{ top: ghost.top, left: ghost.left, height: ghost.height, width: ghost.width }}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget && event.animationName === "ys-ghost-out") remove(ghost);
      }}>
      <div ref={host} />
      {ghost.label && <RubberStamp label={ghost.label} size={40} decorative animate className="absolute! right-2 top-1" />}
    </div>
  );
}

export function useExitGhosts({ containerRef, ids, stampFor }: {
  containerRef: RefObject<HTMLElement | null>;
  ids: readonly string[];
  stampFor: (id: string) => StampLabel | null;
}) {
  const mode = useMotionMode();
  const { masked } = usePrivacy();
  const cache = useRef(new Map<string, Snapshot>());
  const [ghosts, setGhosts] = useState<Ghost[]>([]);
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || masked || mode === "reduced" || readMotionMode() === "reduced") {
      cache.current.clear();
      if (ghosts.length) setGhosts([]);
      return;
    }
    const live = new Set(ids);
    const removed: Ghost[] = [];
    for (const [id, snapshot] of cache.current) {
      if (live.has(id)) continue;
      cleanGhostClone(snapshot.node);
      removed.push({ ...snapshot, id, label: stampFor(id) });
    }
    const bounds = container.getBoundingClientRect();
    cache.current.clear();
    for (const row of container.querySelectorAll<HTMLElement>("[data-ghost-key]")) {
      const id = row.dataset.ghostKey!;
      if (!live.has(id) || row.closest(".ys-exit-layer")) continue;
      const rect = row.getBoundingClientRect();
      cache.current.set(id, { node: row.cloneNode(true) as HTMLElement,
        left: rect.left - bounds.left - container.clientLeft + container.scrollLeft,
        top: rect.top - bounds.top - container.clientTop + container.scrollTop,
        width: rect.width, height: rect.height });
    }
    if (removed.length || ghosts.some((g) => live.has(g.id))) {
      setGhosts((prev) => [...prev.filter((g) => !live.has(g.id)), ...removed]);
    }
  });
  const remove = useCallback((finished: Ghost) => setGhosts((prev) => prev.filter((g) => g !== finished)), []);
  return <div className="ys-exit-layer" aria-hidden="true" inert>
    {!masked && mode !== "reduced" && ghosts.map((g) => <ExitCopy key={g.id} ghost={g} remove={remove} />)}
  </div>;
}

import { createContext, useContext, useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  Archive,
  ChevronDown,
  Keyboard,
  Palette,
  SlidersHorizontal,
  Smartphone,
  Users,
  Wallet,
} from "@/lib/ink-icons";
import {
  navigateSettingsSection, readSettingsLocation, sectionSuffix, SETTINGS_SECTIONS,
  type SettingsCategory, type SettingsLocation,
} from "@/lib/settings-navigation";
import { cn } from "@/lib/utils";

const icons = {
  appearance: Palette, keymap: Keyboard, profiles: Users, accounts: Wallet,
  advanced: SlidersHorizontal, sync: Smartphone, data: Archive,
};

export const SettingsTarget = createContext<SettingsLocation | null>(null);

/** 只在收到新定位请求时展开。用户之后可以自行收起，也可再次选中同一搜索结果。 */
export function useSettingsDisclosure(id: string) {
  const request = useContext(SettingsTarget);
  const state = useState(request?.anchor === id);
  const setOpen = state[1];
  useEffect(() => {
    if (request?.anchor === id) setOpen(true);
  }, [request, id, setOpen]);
  return state;
}

export function useSettingsLocation(profileKey: string) {
  const [target, setTarget] = useState(() => readSettingsLocation(typeof location === "undefined" ? "" : location.hash));
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const read = () => setTarget(readSettingsLocation(location.hash));
    const select = (event: Event) => {
      const id = (event as CustomEvent<{ category?: string }>).detail?.category;
      if (id) navigateSettingsSection(id);
    };
    window.addEventListener("hashchange", read);
    window.addEventListener("yunshu:reveal-settings", read);
    window.addEventListener("yunshu:select-settings-category", select);
    return () => {
      window.removeEventListener("hashchange", read);
      window.removeEventListener("yunshu:reveal-settings", read);
      window.removeEventListener("yunshu:select-settings-category", select);
    };
  }, []);

  useEffect(() => {
    const root = panel.current;
    const id = target.anchor;
    if (!root) return;
    if (!id) {
      window.scrollTo({ top: 0, behavior: "instant" });
      return;
    }
    // 汇率与历史等区块在数据返回后才挂载。只观察当前面板，切换时取消未完成的定位。
    let frame = 0;
    const locate = () => {
      const el = document.getElementById(id);
      if (!el || !root.contains(el)) return;
      // 先等目标上方的占位列表换成真实内容，避免手机上汇率操作被推到屏外。
      const loadingAbove = Array.from(root.querySelectorAll('div[aria-busy="true"]'))
        .some(node => node.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (loadingAbove) return;
      observer.disconnect();
      frame = requestAnimationFrame(() => {
        if (!el.isConnected) return;
        el.tabIndex = -1;
        el.focus({ preventScroll: true });
        el.scrollIntoView({ block: "start", behavior: "instant" });
      });
    };
    const observer = new MutationObserver(locate);
    observer.observe(root, { childList: true, subtree: true, attributeFilter: ["aria-busy"] });
    locate();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [target, profileKey]);

  return { target, panel };
}

export function SettingsNavigation({ active }: { active: SettingsCategory }) {
  const [open, setOpen] = useState(false);
  const nav = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const tabs = useRef<Partial<Record<SettingsCategory, HTMLButtonElement | null>>>({});
  const current = SETTINGS_SECTIONS.find(({ id }) => id === active)!;
  const CurrentIcon = icons[active];

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!nav.current?.contains(event.target as Node)) setOpen(false);
    };
    const close = () => setOpen(false);
    const resize = () => {
      if (trigger.current?.offsetWidth === 0) close();
    };
    document.addEventListener("pointerdown", dismiss);
    window.addEventListener("hashchange", close);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("hashchange", close);
      window.removeEventListener("resize", resize);
    };
  }, [open]);

  const select = (id: SettingsCategory) => {
    if (open) {
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    }
    navigateSettingsSection(id);
  };
  const move = (e: KeyboardEvent, index: number) => {
    const n = SETTINGS_SECTIONS.length;
    const offset = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1
      : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    const next = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : offset ? (index + n + offset) % n : -1;
    const spec = SETTINGS_SECTIONS[next];
    if (!spec) return;
    e.preventDefault();
    tabs.current[spec.id]?.focus();
    if (!open) select(spec.id);
  };

  return (
    <nav
      className="settings-nav"
      aria-label="设置分类"
      ref={nav}
      onBlur={(e) => {
        if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (open && e.key === "Escape") {
          e.preventDefault();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        type="button"
        ref={trigger}
        aria-expanded={open}
        aria-controls="settings-tabs"
        data-testid="settings-category-trigger"
        className="settings-category-trigger"
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown") return;
          e.preventDefault();
          setOpen(true);
          requestAnimationFrame(() => tabs.current[active]?.focus());
        }}
      >
        <CurrentIcon size={18} aria-hidden />
        {current.label}
        <ChevronDown className="ml-auto" size={17} aria-hidden />
      </button>
      <div
        role="tablist"
        id="settings-tabs"
        aria-orientation="vertical"
        aria-label="设置分区"
        data-testid="settings-tablist"
        className="settings-tabs"
        data-open={open}
      >
        {SETTINGS_SECTIONS.map(({ id, label, group }, index) => {
          const Icon = icons[id];
          const suffix = sectionSuffix(id);
          return (
            <div key={id} role="presentation">
              {group !== SETTINGS_SECTIONS[index - 1]?.group && (
                <div className="settings-group-label" aria-hidden>{group}</div>
              )}
              <button
                type="button"
                role="tab"
                ref={(el) => { tabs.current[id] = el; }}
                id={`settings-tab-${suffix}`}
                aria-controls={`settings-panel-${suffix}`}
                aria-selected={active === id}
                tabIndex={active === id ? 0 : -1}
                data-testid={`settings-tab-${suffix}`}
                data-category={id}
                onClick={() => select(id)}
                onKeyDown={(e) => move(e, index)}
                className={cn("settings-tab", active === id && "ys-selected-row")}
              >
                <Icon size={17} strokeWidth={1.75} aria-hidden />
                {label}
              </button>
            </div>
          );
        })}
      </div>
    </nav>
  );
}

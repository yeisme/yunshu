import { useEffect, useRef, useState } from "react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { usePrivacy } from "@/lib/privacy";
import { ACCENT_PRESETS, useTheme } from "@/lib/theme";
import { accentNames, routes, showcaseFonts, type ShowcaseFont } from "./navigation";

export function ShowcaseCommandPalette({ onFont }: { onFont: (font: ShowcaseFont) => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const theme = useTheme();
  const privacy = usePrivacy();
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (!e.repeat) setOpen((value) => !value);
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  function run(action: () => void) {
    setOpen(false);
    action();
  }
  const shortcut = typeof navigator !== "undefined" && /mac/i.test(navigator.platform) ? "⌘ K" : "Ctrl K";
  return (
    <>
      <button
        className="cmd-trigger"
        ref={trigger}
        onClick={() => setOpen(true)}
        aria-label="打开命令面板"
        aria-keyshortcuts="Meta+K Control+K"
      >
        <kbd>{shortcut}</kbd>
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className="p-2"
          showCloseButton={false}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            trigger.current?.focus({ preventScroll: true });
          }}
        >
          <DialogTitle className="sr-only">命令面板</DialogTitle>
          <DialogDescription className="sr-only">输入命令或用方向键选择，回车执行。</DialogDescription>
          <Command label="展厅命令">
            <CommandInput placeholder="搜索页面、颜色或设置…" />
            <CommandList>
              <CommandEmpty>没有匹配的命令</CommandEmpty>
              <CommandGroup heading="页面">
                {routes.map(([route, label]) => (
                  <CommandItem
                    key={route}
                    onSelect={() =>
                      run(() => {
                        window.location.hash = route;
                      })
                    }
                  >
                    {label}
                  </CommandItem>
                ))}
              </CommandGroup>
              <CommandGroup heading="画布">
                <CommandItem
                  onSelect={() => run(() => theme.setChoice(theme.resolved === "dark" ? "light" : "dark"))}
                >
                  切换明暗主题
                </CommandItem>
                <CommandItem onSelect={() => run(privacy.toggle)}>
                  {privacy.masked ? "显示金额" : "隐藏金额"}
                </CommandItem>
              </CommandGroup>
              <CommandGroup heading="字体">
                {showcaseFonts.map(([id, label]) => (
                  <CommandItem key={id} onSelect={() => run(() => onFont(id))}>
                    字体 · {label}
                  </CommandItem>
                ))}
              </CommandGroup>
              <CommandGroup heading="强调色">
                {ACCENT_PRESETS.map((a) => (
                  <CommandItem onSelect={() => run(() => theme.setAccent(a.id))} key={a.id}>
                    {accentNames[a.id]}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </DialogContent>
      </Dialog>
    </>
  );
}

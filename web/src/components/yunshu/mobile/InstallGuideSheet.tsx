import { useEffect, useState } from "react";
import { Download, Smartphone } from "@/lib/ink-icons";
import { PlusSquare, Share } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { isNativeMyGo } from "@/lib/go-rpc";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    nav.standalone === true ||
    (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches)
  );
}

export function detectMobileBrowserKind(ua?: string): "ios-safari" | "android" | "other" {
  const s = (ua ?? (typeof navigator !== "undefined" ? navigator.userAgent : "")).toLowerCase();
  if (/iphone|ipad|ipod/.test(s)) return "ios-safari";
  if (/android/.test(s)) return "android";
  return "other";
}

/**
 * 手机浏览器安装至主屏幕（PWA）引导与快捷指令提示卡片。
 * 仅在非原生 MyGo 且非 standalone 模式下展示。
 */
export function MobileInstallPromptCard() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [installed, setInstalled] = useState(() => isStandalonePwa() || isNativeMyGo());

  useEffect(() => {
    if (installed) return;
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setDeferredPrompt(null);
      setGuideOpen(false);
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [installed]);

  if (installed) return null;

  const browserKind = detectMobileBrowserKind();

  const handleInstallClick = async () => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === "accepted") {
        setInstalled(true);
      }
      setDeferredPrompt(null);
      return;
    }
    setGuideOpen(true);
  };

  return (
    <>
      <button
        type="button"
        data-testid="mobile-install-pwa-btn"
        onClick={() => void handleInstallClick()}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-border-hairline bg-card px-3 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Smartphone className="size-4 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
          <span className="truncate">添加到桌面</span>
        </span>
        <span className="shrink-0 text-2xs text-primary">
          {deferredPrompt ? "一键安装" : "查看步骤"}
        </span>
      </button>

      <Drawer open={guideOpen} onOpenChange={setGuideOpen}>
        <DrawerContent data-testid="mobile-install-guide-sheet">
          <DrawerHeader className="px-4 pt-3 pb-1 text-left">
            <DrawerTitle className="text-base font-semibold">将云枢添加到手机桌面</DrawerTitle>
            <DrawerDescription className="text-xs">
              安装后将以全屏独立应用形态运行，并支持桌面长按快捷记账
            </DrawerDescription>
          </DrawerHeader>
          <div className="flex flex-col gap-3 px-4 pt-2 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-xs leading-relaxed text-foreground">
            {browserKind === "ios-safari" ? (
              <ol className="flex flex-col gap-2.5 rounded-xl border border-border bg-muted/25 p-3.5">
                <li className="flex items-start gap-2.5">
                  <Share className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                  <span>1. 在 Safari 底部栏点击「分享」按钮</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <PlusSquare className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                  <span>2. 向上滑动菜单，选择「添加到主屏幕」</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Smartphone className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                  <span>3. 点击右上角「添加」，即可从手机桌面秒开云枢</span>
                </li>
              </ol>
            ) : (
              <ol className="flex flex-col gap-2.5 rounded-xl border border-border bg-muted/25 p-3.5">
                <li className="flex items-start gap-2.5">
                  <Download className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                  <span>1. 点击浏览器右上角菜单（⋮）</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <PlusSquare className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                  <span>2. 选择「安装应用」或「添加到主屏幕」</span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Smartphone className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                  <span>3. 长按主屏幕云枢图标可直接触发「快速记一笔」</span>
                </li>
              </ol>
            )}
            <Button type="button" onClick={() => setGuideOpen(false)} className="min-h-10 w-full">
              知道了
            </Button>
          </div>
        </DrawerContent>
      </Drawer>
    </>
  );
}

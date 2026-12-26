import { PlotDefinitions } from "@/components/yunshu/charts/PaperPlot";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppErrorBoundary } from "@/components/yunshu/AppErrorBoundary";
import { ThemeProvider } from "@/lib/theme";
import { WorkspaceProvider } from "@/lib/go";
import { installHttpRpcRuntime } from "@/lib/go-rpc";
import { logger } from "@/lib/logger";
import App from "./App";
import "@/styles/fonts.css";
import "./style.css";
import "./styles/ledger-day.css";
import "./styles/stationery.css";
import "./styles/calendars.css";

// 全局未捕获异常与 Promise 拒绝监听：脱敏记录至客户端环形日志并上报诊断面板。
window.addEventListener("error", (event) => {
  logger.error("ui", "window_error", event.message || "未捕获脚本错误", {
    error_code: "WINDOW_ERROR",
    attrs: { filename: event.filename, lineno: event.lineno, colno: event.colno },
  });
});

window.addEventListener("unhandledrejection", (event) => {
  const reason = event.reason instanceof Error ? event.reason.message : String(event.reason ?? "unknown");
  logger.error("ui", "unhandled_rejection", reason || "未处理的异步拒绝", {
    error_code: "UNHANDLED_REJECTION",
  });
});

// 在 MyGo 桌面窗口里 window.mygo 由 Go 注入；纯浏览器开发/预览/CDP 审计模式经 /api/rpc/* 直连真实 Go SQLite 服务。
const installedHttpRpc = installHttpRpcRuntime();

// 移动端软键盘高度感知：同步 visualViewport 可视高度至 --vv-height，避免底部抽屉提交栏被软键盘遮挡。
if (typeof window !== "undefined" && window.visualViewport) {
  const syncVisualViewport = () => {
    const h = Math.round(window.visualViewport?.height ?? window.innerHeight);
    if (h > 0) {
      document.documentElement.style.setProperty("--vv-height", `${h}px`);
    }
  };
  syncVisualViewport();
  window.visualViewport.addEventListener("resize", syncVisualViewport);
}

// 仅在浏览器 HTTP/HTTPS 模式注册静态壳 Service Worker（原生 MyGo WebView 绝不注册）。
if (
  installedHttpRpc &&
  typeof window !== "undefined" &&
  typeof navigator !== "undefined" &&
  "serviceWorker" in navigator &&
  (window.location.protocol === "https:" || window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")
) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js")
      .then((reg) => {
        reg.addEventListener("updatefound", () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener("statechange", () => {
            if (worker.state === "installed" && navigator.serviceWorker.controller) {
              window.dispatchEvent(new CustomEvent("yunshu:pwa-update-ready", { detail: { worker } }));
            }
          });
        });
      })
      .catch(() => undefined);
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppErrorBoundary scope="shell">
      <ThemeProvider>
        <TooltipProvider delayDuration={200}>
          <WorkspaceProvider>
            <PlotDefinitions />
            <App />
          </WorkspaceProvider>
        </TooltipProvider>
      </ThemeProvider>
    </AppErrorBoundary>
  </StrictMode>,
);

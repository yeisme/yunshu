import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppErrorBoundary } from "@/components/yunshu/AppErrorBoundary";
import { ThemeProvider } from "@/lib/theme";
import { WorkspaceProvider } from "@/lib/go";
import { AuthProvider } from "@/lib/auth-context";
import { SyncConflictsProvider } from "@/components/yunshu/sync/conflict-context";
import { installPreviewRuntime } from "@/lib/mygo-preview";
import { logger } from "@/lib/logger";
import App from "./App";
import "./style.css";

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

// 在 MyGo 窗口里 window.mygo 由 Go 注入，这一步什么也不做；纯浏览器里装上「回放 Go 响应」的预览垫片。
await installPreviewRuntime();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppErrorBoundary scope="shell">
      <ThemeProvider>
        <TooltipProvider delayDuration={200}>
          <WorkspaceProvider>
            <AuthProvider>
              <SyncConflictsProvider>
                <App />
              </SyncConflictsProvider>
            </AuthProvider>
          </WorkspaceProvider>
        </TooltipProvider>
      </ThemeProvider>
    </AppErrorBoundary>
  </StrictMode>,
);

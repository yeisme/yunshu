import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/lib/theme";
import { WorkspaceProvider } from "@/lib/go";
import { AuthProvider } from "@/lib/auth-context";
import { SyncConflictsProvider } from "@/components/yunshu/sync/conflict-context";
import { installPreviewRuntime } from "@/lib/mygo-preview";
import App from "./App";
import "./style.css";

// 在 MyGo 窗口里 window.mygo 由 Go 注入，这一步什么也不做；纯浏览器里装上「回放 Go 响应」的预览垫片。
await installPreviewRuntime();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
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
  </StrictMode>,
);

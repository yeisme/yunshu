import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/components/ThemeProvider";
import { WorkspaceProvider } from "@/components/WorkspaceProvider";
import App from "./App";
import "./style.css";

const root = document.getElementById("root");
if (!root) throw new Error("index.html 缺少 #root");

createRoot(root).render(
  <StrictMode>
    <ThemeProvider>
      <TooltipProvider delayDuration={200}>
        <WorkspaceProvider>
          <App />
        </WorkspaceProvider>
      </TooltipProvider>
    </ThemeProvider>
  </StrictMode>,
);

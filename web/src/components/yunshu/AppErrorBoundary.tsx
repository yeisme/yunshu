import { Component, type ErrorInfo, type ReactNode } from "react";
import { Check, Home, AlertTriangle, Copy, RotateCw } from "@/lib/ink-icons";
import { Button } from "@/components/ui/button";
import { logger, redactText } from "@/lib/logger";

interface AppErrorBoundaryProps {
  children: ReactNode;
  scope?: string;
  onNavigateHome?: () => void;
}

interface AppErrorBoundaryState {
  error: Error | null;
  copied: boolean;
}

/**
 * Quiet macOS 风格前端错误边界：防止单页面渲染异常导致全屏白屏，
 * 自动写入脱敏日志并提供重试、回到今日与复制脱敏诊断摘要动作。
 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { error: null, copied: false };

  static getDerivedStateFromError(error: Error): Partial<AppErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    logger.error("ui", "render_error", `${this.props.scope ?? "page"} 渲染异常`, {
      error_code: error.name || "RENDER_ERROR",
      attrs: {
        scope: this.props.scope ?? "app",
        message: redactText(error.message),
        component_stack: redactText((info.componentStack ?? "").split("\n").slice(0, 4).join(" | ")),
      },
    });
  }

  private handleReset = () => {
    this.setState({ error: null, copied: false });
  };

  private handleHome = () => {
    this.setState({ error: null, copied: false });
    if (this.props.onNavigateHome) {
      this.props.onNavigateHome();
    } else {
      location.hash = "/today";
    }
  };

  private handleCopySummary = async () => {
    const err = this.state.error;
    const summary = JSON.stringify(
      {
        scope: this.props.scope ?? "app",
        error_name: err?.name ?? "Error",
        error_message: redactText(err?.message ?? "unknown"),
        timestamp: new Date().toISOString(),
        recent_logs: logger.list().slice(0, 10),
      },
      null,
      2,
    );
    try {
      await navigator.clipboard.writeText(summary);
      this.setState({ copied: true });
      window.setTimeout(() => this.setState({ copied: false }), 2500);
    } catch {
      // Clipboard unavailable in headless environments.
    }
  };

  render(): ReactNode {
    if (!this.state.error) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        data-testid="app-error-boundary"
        className="ys-alert-in mx-auto my-8 flex max-w-lg flex-col gap-4 rounded-xl border border-negative/35 bg-card p-6 text-foreground"
      >
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-negative-bg text-negative" aria-hidden="true">
            <AlertTriangle className="size-4" strokeWidth={1.75} />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h2 className="text-base font-semibold">当前页面暂时无法正常显示</h2>
            <p className="text-xs leading-5 text-muted-foreground">
              已将该异常脱敏记录到本地诊断日志中，不会影响已保存的本地账本数据。你可以尝试重新渲染本页，或回到今日总览。
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button type="button" size="sm" onClick={this.handleReset}>
            <RotateCw className="size-3.5" aria-hidden="true" />
            重试本页
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={this.handleHome}>
            <Home className="size-3.5" aria-hidden="true" />
            回到今日
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={this.handleCopySummary}>
            {this.state.copied ? (
              <>
                <Check className="size-3.5 text-positive" aria-hidden="true" />
                已复制脱敏摘要
              </>
            ) : (
              <>
                <Copy className="size-3.5" aria-hidden="true" />
                复制诊断摘要
              </>
            )}
          </Button>
        </div>
      </div>
    );
  }
}

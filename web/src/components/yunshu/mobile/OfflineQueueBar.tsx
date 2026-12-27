import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, CloudOff, RefreshCw } from "lucide-react";
import { EVENT_PWA_AUTH_REQUIRED } from "@/lib/go-rpc";
import { retryNow, useOfflineQueueSummary, type QueueSummary } from "@/lib/offline-queue";
import { cn } from "@/lib/utils";
import { OfflineQueueSheet } from "./OfflineQueueSheet";

/**
 * 顶部离线队列状态条（§4.2.5）。
 *
 * 严格按优先级 1→5 只显示一条：需要重新连接 > 需要处理 > 离线暂存 > 回传中/重试 > 回传成功。
 * **DOM 与 hint 中绝不出现明文金额或商户**（防窥）；颜色一律走语义 token，不写 hex。
 */

export type QueueBarIcon = "off" | "refresh" | "alert" | "check";

export type QueueBarTone = "warning" | "muted" | "success";

export interface QueueBarAction {
  kind: "reconnect" | "view" | "retry";
  label: string;
}

export interface QueueBarModel {
  key: "auth" | "attention" | "offline" | "sending" | "retry" | "success";
  text: string;
  tone: QueueBarTone;
  /** 高 44px = h-11，高 36px = h-9（§4.2.5 表格）。 */
  heightClass: string;
  live: "assertive" | "polite";
  icon: QueueBarIcon;
  action?: QueueBarAction;
}

const TONE_CLASS: Record<QueueBarTone, string> = {
  warning: "border-warning/45 bg-warning-bg text-warning",
  muted: "border-border bg-muted text-muted-foreground",
  success: "border-positive/45 bg-positive-bg text-positive",
};

/**
 * 纯函数：把聚合快照翻译成状态条模型。返回 `null` 表示不显示。
 * 便于单测逐条断言优先级与文案，不需要真实浏览器环境。
 */
export function resolveQueueBarModel(summary: QueueSummary, now: number): QueueBarModel | null {
  if (!summary.available) return null;

  if (summary.blockedAuth > 0) {
    return {
      key: "auth",
      text: `需要重新连接 · ${summary.blockedAuth} 笔待回传`,
      tone: "warning",
      heightClass: "h-11",
      live: "assertive",
      icon: "off",
      action: { kind: "reconnect", label: "重新连接" },
    };
  }

  if (summary.needsAttention > 0) {
    return {
      key: "attention",
      text: `${summary.needsAttention} 笔离线记录需要处理`,
      tone: "warning",
      heightClass: "h-11",
      live: "polite",
      icon: "alert",
      action: { kind: "view", label: "查看" },
    };
  }

  if (!summary.online && summary.queued > 0) {
    return {
      key: "offline",
      text: `离线 · 已暂存 ${summary.queued} 笔，联网后自动回传`,
      tone: "muted",
      heightClass: "h-9",
      live: "polite",
      icon: "off",
    };
  }

  if (summary.sending > 0) {
    return {
      key: "sending",
      text: `正在回传 ${summary.sending} 笔…`,
      tone: "muted",
      heightClass: "h-9",
      live: "polite",
      icon: "refresh",
    };
  }

  if (summary.retryWait > 0) {
    const seconds = Math.max(0, Math.ceil(((summary.nextRetryAt ?? now) - now) / 1000));
    return {
      key: "retry",
      text: `回传失败，${seconds} 秒后重试`,
      tone: "muted",
      heightClass: "h-9",
      live: "polite",
      icon: "refresh",
      action: { kind: "retry", label: "立即重试" },
    };
  }

  if (summary.lastCommittedCount !== undefined && summary.lastCommittedCount > 0) {
    return {
      key: "success",
      text: `已回传 ${summary.lastCommittedCount} 笔`,
      tone: "success",
      heightClass: "h-9",
      live: "polite",
      icon: "check",
    };
  }

  return null;
}

function BarIcon({ icon }: { icon: QueueBarIcon }) {
  if (icon === "check") return <CheckCircle2 className="size-3.5" aria-hidden="true" />;
  if (icon === "refresh") return <RefreshCw className="size-3.5" aria-hidden="true" />;
  if (icon === "alert") return <AlertTriangle className="size-3.5" aria-hidden="true" />;
  return <CloudOff className="size-3.5" aria-hidden="true" />;
}

export interface OfflineQueueBarViewProps {
  model: QueueBarModel;
  onReconnect?: () => void;
  onView?: () => void;
  onRetry?: () => void;
}

/** 纯展示层：给定模型即渲染，便于 `renderToStaticMarkup` 单测。 */
export function OfflineQueueBarView({ model, onReconnect, onView, onRetry }: OfflineQueueBarViewProps) {
  const handler =
    model.action?.kind === "reconnect" ? onReconnect : model.action?.kind === "view" ? onView : onRetry;

  return (
    <div
      data-testid="offline-queue-bar"
      data-state={model.key}
      data-tone={model.tone}
      role="status"
      aria-live={model.live}
      className={cn(
        "flex w-full items-center gap-2 border-b px-3 text-xs font-medium",
        model.heightClass,
        TONE_CLASS[model.tone],
      )}
    >
      <BarIcon icon={model.icon} />
      <span data-testid="offline-queue-bar-text" className="min-w-0 flex-1 truncate">
        {model.text}
      </span>
      {model.action ? (
        <button
          type="button"
          data-testid={`offline-queue-bar-${model.action.kind}`}
          onClick={handler}
          className={cn(
            "shrink-0 rounded-full border border-current/30 px-2.5 py-1 text-[11px] font-semibold",
            "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
          )}
        >
          {model.action.label}
        </button>
      ) : null}
    </div>
  );
}

/**
 * 容器：订阅队列快照、维护重试倒计时与「已回传 N 笔」的 3 秒自动隐藏。
 * 由 Lane 12 在 `runtimeKind === "web"` 时挂到移动端头部下方。
 */
export function OfflineQueueBar() {
  const summary = useOfflineQueueSummary();
  const [now, setNow] = useState(() => Date.now());
  const [sheetOpen, setSheetOpen] = useState(false);
  const [successVisible, setSuccessVisible] = useState(false);
  const lastCommittedKeyRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (summary.retryWait <= 0) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [summary.retryWait]);

  useEffect(() => {
    const count = summary.lastCommittedCount;
    if (count === undefined || count <= 0) return;
    const key = `${summary.lastCommittedSeq ?? 0}:${count}`;
    if (key === lastCommittedKeyRef.current) return;
    lastCommittedKeyRef.current = key;
    setSuccessVisible(true);
    const timer = window.setTimeout(() => setSuccessVisible(false), 3000);
    return () => window.clearTimeout(timer);
  }, [summary.lastCommittedCount, summary.lastCommittedSeq]);

  const model = resolveQueueBarModel(
    successVisible ? summary : { ...summary, lastCommittedCount: undefined },
    now,
  );

  const handleReconnect = () => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(EVENT_PWA_AUTH_REQUIRED, { detail: { code: "YUNSHU_OFFLINE_QUEUE" } }));
    }
  };

  return (
    <>
      {model ? (
        <OfflineQueueBarView
          model={model}
          onReconnect={handleReconnect}
          onView={() => setSheetOpen(true)}
          onRetry={() => {
            void retryNow();
          }}
        />
      ) : null}
      {sheetOpen ? <OfflineQueueSheet open onOpenChange={setSheetOpen} /> : null}
    </>
  );
}

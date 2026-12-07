import { useState } from "react";
import {
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Database,
  FileSpreadsheet,
  FlaskConical,
  Lock,
  Sparkles,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import { SpatialCard } from "@/components/yunshu/spatial";
import { YunshuMark } from "@/components/yunshu/YunshuMark";
import { cn } from "@/lib/utils";

export const ONBOARDING_DISMISSED_STORAGE_KEY = "yunshu:onboarding-dismissed-v22";

type StorageReader = Pick<Storage, "getItem">;
type StorageWriter = Pick<Storage, "setItem" | "removeItem">;

function getBrowserStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readOnboardingDismissed(storage?: StorageReader | null): boolean {
  const store = storage !== undefined ? storage : getBrowserStorage();
  if (!store) return false;
  try {
    return store.getItem(ONBOARDING_DISMISSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function setOnboardingDismissed(dismissed: boolean, storage?: StorageWriter | null): void {
  const store = storage !== undefined ? storage : getBrowserStorage();
  if (!store) return;
  try {
    if (dismissed) store.setItem(ONBOARDING_DISMISSED_STORAGE_KEY, "1");
    else store.removeItem(ONBOARDING_DISMISSED_STORAGE_KEY);
  } catch {
    // 隐私模式或存储受限时静默降级
  }
}

export function resetOnboardingDismissed(storage?: StorageWriter | null): void {
  setOnboardingDismissed(false, storage);
}

export function computeOnboardingReadiness(input: {
  accountsCount: number;
  entriesCount: number;
  agentKeysCount: number;
}): { readyCount: number; totalCount: 3; isFreshRealBook: boolean } {
  const readyCount =
    (input.agentKeysCount > 0 ? 1 : 0) +
    (input.entriesCount > 0 ? 1 : 0) +
    (input.accountsCount > 0 ? 1 : 0);
  const isFreshRealBook = input.accountsCount === 0 || input.entriesCount === 0;
  return { readyCount, totalCount: 3, isFreshRealBook };
}

export interface RealLedgerOnboardingCardProps {
  accountsCount: number;
  entriesCount: number;
  agentKeysCount: number;
  isDemo?: boolean;
  onNavigateAgents: () => void;
  onOpenImport: () => void;
  onOpenNewAccount: () => void;
  onSwitchDemo: () => void;
  className?: string;
}

export interface ActionTileSpec {
  readonly id: "agents" | "import" | "account" | "demo";
  readonly title: string;
  readonly description: string;
  readonly icon: LucideIcon;
  readonly squircleCls: string;
  readonly badge?: string;
  readonly completed?: boolean;
  readonly onClick: () => void;
}

export function buildOnboardingActions(props: {
  accountsCount: number;
  entriesCount: number;
  agentKeysCount: number;
  onNavigateAgents: () => void;
  onOpenImport: () => void;
  onOpenNewAccount: () => void;
  onSwitchDemo: () => void;
}): readonly ActionTileSpec[] {
  return [
    {
      id: "agents",
      title: "30 秒接入 AI Agent",
      description: "Claude / Codex MCP、原生 CLI、飞书 + DeepSeek 自动结构化记账与审阅",
      icon: Bot,
      squircleCls: "bg-primary/14 text-primary",
      badge: props.agentKeysCount > 0 ? `已签发 ${props.agentKeysCount} 枚密钥` : "推荐起点",
      completed: props.agentKeysCount > 0,
      onClick: props.onNavigateAgents,
    },
    {
      id: "import",
      title: "导入微信 / 支付宝 / 银行账单",
      description: "支持 CSV / XLSX 智能列映射、历史去重与原始流水安全归档",
      icon: FileSpreadsheet,
      squircleCls: "bg-positive-bg text-positive",
      badge: props.entriesCount > 0 ? `已导入 ${props.entriesCount} 笔` : "智能映射",
      completed: props.entriesCount > 0,
      onClick: props.onOpenImport,
    },
    {
      id: "account",
      title: "建立首张资金账户",
      description: "统一管理银行卡、信用卡、证券账户与现金多币种余额基准",
      icon: Wallet,
      squircleCls: "bg-info-bg text-info-text",
      badge: props.accountsCount > 0 ? `已建 ${props.accountsCount} 个账户` : "多币种",
      completed: props.accountsCount > 0,
      onClick: props.onOpenNewAccount,
    },
    {
      id: "demo",
      title: "体验完整演示沙盒",
      description: "一键预览 12 个月净值曲线、3D 订阅卡组与 AI 审核队列（隔离真实库）",
      icon: FlaskConical,
      squircleCls: "bg-warning-bg text-warning",
      badge: "随时切回",
      onClick: props.onSwitchDemo,
    },
  ];
}

const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * 商业版首次启动真实账本空间引导卡（Spatial Bento）：
 * - 当真实 SQLite 账本为空（0 账户或 0 账目）时展示，支持本地关闭与重置恢复；
 * - 零嵌套 Card，采用单层 SpatialCard + 4 枚扁平交互瓷砖，确保 layout-audit nestedCards === 0。
 */
export function RealLedgerOnboardingCard({
  accountsCount,
  entriesCount,
  agentKeysCount,
  isDemo = false,
  onNavigateAgents,
  onOpenImport,
  onOpenNewAccount,
  onSwitchDemo,
  className,
}: RealLedgerOnboardingCardProps) {
  const [dismissed, setDismissed] = useState<boolean>(() => readOnboardingDismissed());
  const { readyCount, totalCount, isFreshRealBook } = computeOnboardingReadiness({
    accountsCount,
    entriesCount,
    agentKeysCount,
  });

  if (isDemo || !isFreshRealBook || dismissed) {
    return null;
  }

  const handleDismiss = () => {
    setOnboardingDismissed(true);
    setDismissed(true);
  };

  const actions = buildOnboardingActions({
    accountsCount,
    entriesCount,
    agentKeysCount,
    onNavigateAgents,
    onOpenImport,
    onOpenNewAccount,
    onSwitchDemo,
  });

  return (
    <SpatialCard
      variant="hero"
      padding="hero"
      data-testid="real-ledger-onboarding-card"
      className={cn("flex flex-col gap-5", className)}
    >
      {/* 顶部产品宣言 + 就绪进度胶囊 + 克制关闭按钮 */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-1 items-start gap-3.5">
          <div className="grid size-11 shrink-0 place-items-center rounded-2xl border border-border-hairline bg-card shadow-xs">
            <YunshuMark className="size-6" />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-primary">
                <Sparkles className="size-3 shrink-0" strokeWidth={1.85} aria-hidden="true" />
                云枢 v2.2 · 真实账本冷启动
              </span>
              <span
                data-testid="onboarding-readiness-pill"
                className={cn(
                  "num inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold",
                  readyCount > 0
                    ? "border-positive/30 bg-positive-bg text-positive"
                    : "border-border-hairline bg-muted/60 text-muted-foreground",
                )}
              >
                {readyCount} / {totalCount} 已就绪
              </span>
            </div>
            <h2 className="text-xl font-semibold tracking-tight text-foreground">
              本地优先 · Agent 驱动的个人财富工作台
            </h2>
            <p className="max-w-2xl text-[13px] leading-5 text-muted-foreground">
              100% 本机 SQLite 数据主权，毫秒级 FTS5 检索，零云端订阅锁定。任选以下入口完成首次配置，所有写入均经人类待确认防线。
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleDismiss}
          data-testid="onboarding-dismiss-btn"
          aria-label="收起首次启动引导"
          className={cn(
            "inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-transparent px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:border-border-hairline hover:bg-muted/60 hover:text-foreground",
            FOCUS_RING,
          )}
        >
          <span>稍后再说</span>
          <X className="size-3.5" strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>

      {/* 4 枚扁平行动瓷砖（无嵌套 Card，清晰视觉层级与触控热区） */}
      <div
        role="list"
        aria-label="快速开始行动项"
        className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
      >
        {actions.map((tile) => {
          const Icon = tile.icon;
          return (
            <button
              key={tile.id}
              type="button"
              role="listitem"
              data-testid={`onboarding-action-${tile.id}`}
              data-completed={tile.completed ? "true" : "false"}
              onClick={tile.onClick}
              className={cn(
                "group flex min-h-22 w-full cursor-pointer items-start gap-3 rounded-xl border p-3.5 text-left transition-colors",
                FOCUS_RING,
                tile.completed
                  ? "border-positive/30 bg-positive-bg/35 hover:bg-positive-bg/55"
                  : "border-border-hairline bg-muted/25 hover:border-primary/35 hover:bg-muted/50",
              )}
            >
              <span
                className={cn(
                  "mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl transition-transform duration-150 group-hover:scale-[1.03]",
                  tile.squircleCls,
                )}
                aria-hidden="true"
              >
                <Icon className="size-4" strokeWidth={1.85} />
              </span>

              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-semibold text-foreground">{tile.title}</span>
                  <span className="inline-flex shrink-0 items-center gap-1">
                    {tile.completed ? (
                      <CheckCircle2 className="size-4 text-positive" strokeWidth={2} aria-hidden="true" />
                    ) : (
                      <ArrowUpRight
                        className="size-3.5 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-foreground"
                        strokeWidth={1.8}
                        aria-hidden="true"
                      />
                    )}
                  </span>
                </span>

                <span className="line-clamp-2 text-xs leading-5 text-muted-foreground">
                  {tile.description}
                </span>

                {tile.badge && (
                  <span className="mt-0.5 inline-flex w-fit items-center rounded-md border border-border-hairline bg-card/80 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                    {tile.badge}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>

      {/* 底部数据主权声明条 */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-border-hairline pt-3 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <Database className="size-3.5 shrink-0 text-foreground/75" strokeWidth={1.75} aria-hidden="true" />
          <span>单文件本机 SQLite WAL · 整数分零浮点漂移</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Lock className="size-3.5 shrink-0 text-foreground/75" strokeWidth={1.75} aria-hidden="true" />
          <span>不连云端账号 · 随时导出 CSV / JSON / 数据库快照</span>
        </span>
      </div>
    </SpatialCard>
  );
}

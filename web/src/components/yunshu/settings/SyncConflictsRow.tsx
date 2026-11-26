import { CheckCircle2, GitMerge } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useSyncConflicts } from "@/components/yunshu/sync/conflict-context";
import { formatInstant } from "@/components/yunshu/sync/conflict-store";

/**
 * 设置 · 同步区里的「同步冲突」行：未读数 + 审阅入口。
 * 冲突是本机 SQLite 里的记录（Go 绑定 Sync.Conflicts），与 web 端云账号是否登录无关，所以两种登录态都显示。
 * 字号只用 12 / 14px（layout-audit 的字号集合已到 6 个上限）。
 */
export function SyncConflictsRow() {
  const c = useSyncConflicts();
  const checkedAt = c.lastCheckedAt ? formatInstant(c.lastCheckedAt, c.timeZone).time : null;

  return (
    <div
      id="settings-sync-conflicts"
      data-testid="sync-conflicts-row"
      data-phase={c.phase}
      className="grid grid-cols-1 gap-2 py-3 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-center sm:gap-6"
    >
      <div className="flex flex-col gap-0.5">
        <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
          <GitMerge className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
          同步冲突
        </span>
        <span className="text-xs text-muted-foreground">多设备同改一个字段时按「后写入者胜」合并并留档</span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        {(c.phase === "idle" || c.phase === "loading") && <Skeleton className="h-4 w-40" />}

        {c.phase === "demo" && (
          <span className="text-xs text-muted-foreground" data-testid="sync-conflicts-status">
            演示数据集不参与同步，没有冲突记录
          </span>
        )}

        {c.phase === "error" && (
          <>
            <span role="alert" className="min-w-0 text-xs text-negative [overflow-wrap:anywhere]" data-testid="sync-conflicts-status">
              冲突记录读取失败：{c.error}
            </span>
            <Button type="button" size="sm" variant="outline" onClick={c.refresh}>
              重试
            </Button>
          </>
        )}

        {c.phase === "ready" && c.totalCount === 0 && (
          <span className="flex items-center gap-1.5 text-sm text-foreground" data-testid="sync-conflicts-status">
            <CheckCircle2 className="size-3.5 shrink-0 text-positive" strokeWidth={1.75} aria-hidden="true" />
            暂无冲突
            {checkedAt && <span className="num text-xs text-muted-foreground">· 巡检于 {checkedAt}</span>}
          </span>
        )}

        {c.phase === "ready" && c.totalCount > 0 && (
          <>
            <span className="flex min-w-0 items-center gap-1.5 text-sm text-foreground" data-testid="sync-conflicts-status">
              {c.unreadCount > 0 ? (
                <span className="inline-block size-2 shrink-0 rounded-full bg-warning" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="size-3.5 shrink-0 text-positive" strokeWidth={1.75} aria-hidden="true" />
              )}
              <span data-testid="sync-conflicts-unread" className={c.unreadCount > 0 ? "font-medium" : undefined}>
                {c.unreadCount > 0 ? `${c.unreadCount} 条未读` : "全部已接受现状"}
              </span>
              <span className="num text-xs text-muted-foreground">
                · 共 {c.totalCount} 条{checkedAt ? ` · 巡检于 ${checkedAt}` : ""}
              </span>
            </span>
            <Button
              type="button"
              size="sm"
              variant={c.unreadCount > 0 ? "default" : "outline"}
              data-testid="sync-conflicts-open"
              aria-label={`审阅同步冲突：${c.unreadCount} 条未读，共 ${c.totalCount} 条`}
              onClick={c.openReview}
            >
              审阅冲突
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

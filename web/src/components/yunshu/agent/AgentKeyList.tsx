import { useId, useState } from "react";
import { ChevronDown } from "@/lib/ink-icons";
import { cn } from "@/lib/utils";
import {
  AgentKeyActions,
  computeQuotaScale,
  credentialKindLabel,
  formatGrantedScopes,
  formatNetworkZones,
  formatPermissionBoundary,
  sanitizeDeckText,
  statusStampLabel,
  type AgentDeckCardItem,
  type AgentKeyControls,
} from "./AgentKeyDeck";

type KeyIdentity = Pick<AgentDeckCardItem, "name" | "kind" | "status"> & {
  permissions?: {
    scopes: AgentDeckCardItem["scopes"];
    expanded: boolean;
    detailsId: string;
    onToggle: () => void;
  };
};

export function AgentKeyIdentity({ name: rawName, kind, status, permissions }: KeyIdentity) {
  const name = sanitizeDeckText(rawName) || "未命名凭证";
  const exception = status === "tripped" ? "已停用" : statusStampLabel(status);
  // 短码必须是独立的词。例如 CLI 不应匹配 Client，双通道只补尚未写明的那一项。
  const codes = new Set(name.toUpperCase().split(/[^A-Z0-9]+/));
  const channels = kind === "both" ? ["MCP", "CLI"] : [credentialKindLabel(kind)];
  const channel = channels
    .filter((label) => label === "MCP" || label === "CLI" ? !codes.has(label) : !name.includes(label))
    .join(" + ");
  const granted = permissions && formatGrantedScopes(permissions.scopes);
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <bdi className={cn("min-w-0 [overflow-wrap:anywhere]", permissions ? "text-sm font-semibold" : "font-medium")}>{name}</bdi>
        {exception && (
          <span className={cn("shrink-0 text-xs", status === "revoked" || status === "tripped" ? "text-negative" : "text-warning")}>
            {exception}
          </span>
        )}
      </div>
      {(channel || permissions) && (
        <div className={cn("flex flex-wrap items-center gap-x-1 text-xs font-normal text-muted-foreground", !permissions && "mt-1")}>
          {channel && <span>{channel}{permissions && " · "}</span>}
          {permissions && (
            <button
              type="button"
              data-testid="agent-key-permissions-btn"
              aria-label={`${granted}，${name} 的权限详情`}
              aria-expanded={permissions.expanded}
              aria-controls={permissions.detailsId}
              onClick={permissions.onToggle}
              className="inline-flex min-h-6 min-w-0 cursor-pointer items-center gap-1 rounded-sm text-left hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-expanded:text-foreground max-md:min-h-9"
            >
              {granted}
              <ChevronDown
                aria-hidden="true"
                className={cn("size-3.5 shrink-0 motion-safe:transition-transform motion-safe:duration-150", permissions.expanded && "rotate-180")}
              />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function accessTime(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short", hour12: false })
    : "未知";
}

function KeyDetails({ item }: { item: AgentDeckCardItem }) {
  const boundary = formatPermissionBoundary(item);
  const details: [string, string][] = [];
  if (item.keyPrefix) details.push(["脱敏前缀", item.keyPrefix]);
  if (item.kind !== "guest_pass") {
    if (item.allowedTools?.length) details.push(["允许工具", item.allowedTools.join(" / ")]);
    if (item.allowedCommands?.length) details.push(["允许命令", item.allowedCommands.join(" / ")]);
    if (!item.allowedTools?.length && !item.allowedCommands?.length) {
      details.push([boundary.label, boundary.value]);
    }
  }
  if (item.kind !== "ingress") {
    details.push(["可见账户", item.allowedAccounts?.join(" / ") || "全部账户"]);
  }
  if (item.allowRender != null) details.push(["图表", item.allowRender ? "允许渲染" : "禁止渲染"]);
  if (item.allowSensitive != null) details.push(["敏感字段", item.allowSensitive ? "可见" : "自动脱敏"]);
  details.push(
    ["允许网段", formatNetworkZones(item.allowedZones)],
    ["有效期", item.expiresAt ? accessTime(item.expiresAt) : "永不过期"],
    ["最近使用", item.lastSeenAt ? accessTime(item.lastSeenAt) : "尚未使用"],
  );
  if (item.totalUses != null && item.quotaUsed != null) details.push(["累计调用", `${item.totalUses} 次`]);
  return (
    <dl className="grid gap-x-6 gap-y-2 pb-1 text-xs sm:grid-cols-2">
      {details.map(([label, value]) => (
        <div className="flex min-w-0 items-baseline gap-3" key={label}>
          <dt className="w-14 shrink-0 text-muted-foreground">{label}</dt>
          <dd className="min-w-0 break-words text-foreground"><bdi>{sanitizeDeckText(value)}</bdi></dd>
        </div>
      ))}
    </dl>
  );
}

export function AgentKeyList({
  items, ...controls
}: { items: readonly AgentDeckCardItem[] } & AgentKeyControls) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const id = useId();
  return (
    <ul data-testid="agent-key-list" aria-label="密钥与通行证" className="@container divide-y divide-border-hairline">
      {items.map((item, index) => {
        const expanded = expandedId === item.id;
        const detailsId = `${id}-key-${index}`;
        const quota = computeQuotaScale(item);
        return (
          <li
            key={item.id}
            data-testid={`agent-key-row-${item.id.replace(/^key:/, "")}`}
            className="flex min-w-0 flex-col gap-3 py-3 last:pb-0"
          >
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_8rem] items-center gap-x-3 gap-y-2 @sm:grid-cols-[minmax(0,1fr)_10rem] @3xl:grid-cols-[minmax(0,24rem)_10rem_minmax(max-content,1fr)]">
              <AgentKeyIdentity
                name={item.name}
                kind={item.kind}
                status={item.status}
                permissions={{
                  scopes: item.scopes,
                  expanded,
                  detailsId,
                  onToggle: () => setExpandedId(expanded ? null : item.id),
                }}
              />
              <div className="flex min-w-0 flex-col gap-1.5 text-right">
                <span className={cn("num text-xs", quota.tone === "negative" ? "text-negative"
                  : quota.tone === "warning" ? "text-warning" : "text-muted-foreground")}>
                  {quota.label}
                </span>
                {quota.ratio != null && (
                  <span aria-hidden="true" className="h-1 overflow-hidden rounded-full bg-muted" data-testid="agent-list-quota-track">
                    <span
                      className={cn("block h-full rounded-full", quota.tone === "negative" ? "bg-negative"
                        : quota.tone === "warning" ? "bg-warning" : "bg-primary")}
                      style={{ width: `${quota.ratio * 100}%` }}
                    />
                  </span>
                )}
              </div>
              <div className="col-span-full @3xl:col-span-1 @3xl:justify-self-end">
                <AgentKeyActions {...controls} item={item} />
              </div>
            </div>
            <div id={detailsId} hidden={!expanded}>{expanded && <KeyDetails item={item} />}</div>
          </li>
        );
      })}
    </ul>
  );
}

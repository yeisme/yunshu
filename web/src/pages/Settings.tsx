import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  AlertTriangle, Archive, ArrowUpRight, Bot, ChevronDown, ChevronRight, Database,
  FileDown, Keyboard, Palette, RefreshCw, SlidersHorizontal, Smartphone, Tags, Users, Wallet, type LucideIcon,
} from "lucide-react";
import { BalanceSheet, Ledger, Store, type AssetValuation, type Source } from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import { EMPTY_LEDGER_ROWS, readLedgerMatches, useLedgerRead } from "@/lib/ledger-page";
import { usePageAnchors } from "@/lib/page-anchors";
import { useTheme, type FontFamilyChoice } from "@/lib/theme";
import { deriveRules, ledgerFreshness, liabilityLinks, valuationFreshness, type FreshnessRow } from "@/lib/derive/settings";
import { backupAgeLabel, formatBackupTime, newestBackup } from "@/lib/backup";
import { mmdd, money, percent, timeHM } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

import { AccountsSection } from "@/components/yunshu/account";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { EmptyState, LoadError } from "@/components/yunshu/EmptyState";
import { BackupSection } from "@/components/yunshu/settings/BackupSection";
import { AboutLicenseCard } from "@/components/yunshu/settings/AboutLicenseCard";
import { DiagnosticsSection } from "@/components/yunshu/settings/DiagnosticsSection";
import { ExportSection } from "@/components/yunshu/settings/ExportSection";
import { FontSettingsCard } from "@/components/yunshu/settings/FontSettingsCard";
import { FxSnapshotsSection } from "@/components/yunshu/settings/FxSnapshotsSection";
import { CoverageSection, HistorySection } from "@/components/yunshu/settings/HistorySection";
import { KeymapSection } from "@/components/yunshu/settings/KeymapSection";
import { AppearanceSection, PolicySection, readExtendedTheme, useResolvedThemeMode } from "@/components/yunshu/settings/PolicySection";
import { ProfilesSection } from "@/components/yunshu/settings/ProfilesSection";
import { RulesSection } from "@/components/yunshu/settings/RulesSection";
import { ShortcutReferenceCard } from "@/components/yunshu/settings/ShortcutReferenceCard";
import { SourcesSection } from "@/components/yunshu/settings/SourcesSection";
import { SyncCenterSection } from "@/components/yunshu/sync/SyncCenterSection";
import { formatSyncCompactLabel, useSyncOverview } from "@/components/yunshu/sync/SyncStatusPill";
import { SpatialCard } from "@/components/yunshu/spatial";
import { cn } from "@/lib/utils";

export type SettingsCategory = "appearance" | "profiles" | "sync" | "keymap" | "accounts" | "data" | "advanced";

interface SettingsCategorySpec {
  readonly id: SettingsCategory;
  readonly testIdSuffix: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly hint: string;
  readonly icon: LucideIcon;
  readonly squircleClass: string;
}

const SETTINGS_CATEGORIES: readonly SettingsCategorySpec[] = [
  { id: "appearance", testIdSuffix: "general", label: "外观与字体", shortLabel: "外观", hint: "主题、强调色与字体", icon: Palette, squircleClass: "bg-primary/14 text-primary" },
  { id: "profiles", testIdSuffix: "profiles", label: "账本与成员", shortLabel: "账本", hint: "多账本切换与成员管理", icon: Users, squircleClass: "bg-positive/14 text-positive" },
  { id: "sync", testIdSuffix: "sync", label: "多端同步", shortLabel: "同步", hint: "端到端加密同步与桌面组件", icon: Smartphone, squircleClass: "bg-primary/14 text-primary" },
  { id: "keymap", testIdSuffix: "keymap", label: "布局与快捷键", shortLabel: "布局", hint: "宽屏布局与键盘快捷键", icon: Keyboard, squircleClass: "bg-[color-mix(in_oklab,var(--chart-2)_14%,transparent)] text-[var(--chart-2)]" },
  { id: "accounts", testIdSuffix: "accounts", label: "账户与汇率", shortLabel: "账户", hint: "资金账户、汇率与数据来源", icon: Wallet, squircleClass: "bg-positive/14 text-positive" },
  { id: "data", testIdSuffix: "data", label: "数据与备份", shortLabel: "备份", hint: "本地快照备份与账本导出", icon: Archive, squircleClass: "bg-warning-bg text-warning" },
  { id: "advanced", testIdSuffix: "advanced", label: "规则与口径", shortLabel: "规则", hint: "归类规则、核算口径与诊断", icon: SlidersHorizontal, squircleClass: "bg-muted text-foreground" },
];

const SOURCE_GROUPS = { ledger: "账单来源", valuation: "资产估值" } as const;
const FONT_LABELS: Record<FontFamilyChoice, string> = {
  "source-sans": "思源黑体",
  "lxgw-wenkai": "霞鹜文楷",
  "source-serif": "思源宋体",
  system: "系统原生",
};

/** 消除子组件内部遗留 `<Card data-slot="card">` 的重复外框与阴影，让外层 SpatialCard 成为唯一卡片层级 */
const INNER_CARD_RESET =
  "[&>[data-slot=card]]:gap-4 [&>[data-slot=card]]:rounded-none [&>[data-slot=card]]:bg-transparent [&>[data-slot=card]]:py-0 [&>[data-slot=card]]:shadow-none [&>[data-slot=card]]:ring-0 [&>[data-slot=card]>[data-slot=card-header]]:px-0 [&>[data-slot=card]>[data-slot=card-content]]:px-0";
const HIDE_INNER_HEADER = "[&>[data-slot=card]>[data-slot=card-header]]:hidden";
const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function DetailList({ items }: { items: readonly { label: string; value: string; num?: boolean; muted?: boolean }[] }) {
  return (
    <dl className="ys-inspector-section grid grid-cols-[auto_1fr] gap-2.5 p-4 text-sm">
      {items.map((it) => (
        <div key={it.label} className="contents">
          <dt className="text-muted-foreground">{it.label}</dt>
          <dd className={cn("text-right", it.num && "num", it.muted ? "text-xs text-muted-foreground" : "font-medium")}>
            {it.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function AgentsHubCalloutCard({ compact = false }: { compact?: boolean }) {
  return (
    <SpatialCard
      padding="default"
      data-testid="settings-agents-callout"
      className={cn("flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between", compact && "p-5")}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/14 text-primary">
          <Bot className="size-4" strokeWidth={1.8} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-foreground">Agent 与连接中心</h2>
          <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
            管理 MCP / CLI 密钥，查看近 14 天的写入记录、待审草稿和飞书接入配置。
          </p>
        </div>
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        data-testid="settings-open-agents-btn"
        onClick={() => {
          window.location.hash = "#/agents";
        }}
        className="shrink-0"
      >
        前往 Agent 与连接
        <ArrowUpRight className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
      </Button>
    </SpatialCard>
  );
}

export interface SettingsPageProps {
  onOpenLedgerForAccount?: (accountId: string, accountName: string) => void;
}

function resolveInitialSettingsCategory(): SettingsCategory {
  if (typeof window === "undefined") return "appearance";
  const qIdx = window.location.hash.indexOf("?");
  if (qIdx >= 0) {
    const section = new URLSearchParams(window.location.hash.slice(qIdx + 1)).get("section");
    if (section === "widgets") return "sync";
    if (
      section === "appearance" ||
      section === "profiles" ||
      section === "sync" ||
      section === "keymap" ||
      section === "accounts" ||
      section === "data" ||
      section === "advanced"
    ) {
      return section;
    }
  }
  try {
    const target = sessionStorage.getItem("yunshu.settingsScrollTarget");
    if (target === "profiles" || target === "settings-panel-profiles") return "profiles";
    if (target === "sync" || target === "settings-panel-sync") return "sync";
    if (target === "settings-backup" || target === "settings-export") return "data";
    if (target === "settings-sources" || target === "settings-accounts" || target === "accounts") return "accounts";
    if (target === "settings-rules" || target === "settings-diagnostics-anchor" || target === "settings-policy-anchor") {
      return "advanced";
    }
  } catch {
    // ignore storage errors
  }
  return "appearance";
}

/** macOS System Settings × Spatial Cards 双栏偏好设置页。 */
export default function SettingsPage({ onOpenLedgerForAccount }: SettingsPageProps = {}) {
  const [activeCategory, setActiveCategory] = useState<SettingsCategory>(resolveInitialSettingsCategory);
  const { info } = useWorkspace();

  useEffect(() => {
    const syncFromHash = () => {
      if (!window.location.hash.startsWith("#/settings")) return;
      const qIdx = window.location.hash.indexOf("?");
      if (qIdx >= 0) {
        const section = new URLSearchParams(window.location.hash.slice(qIdx + 1)).get("section");
        if (section === "appearance") {
          setActiveCategory("appearance");
          return;
        }
      }
      const next = resolveInitialSettingsCategory();
      if (next !== "appearance") {
        setActiveCategory(next);
      }
    };
    const onSelectCategory = (ev: Event) => {
      const cat = (ev as CustomEvent<{ category?: SettingsCategory }> | undefined)?.detail?.category;
      if (cat && SETTINGS_CATEGORIES.some((c) => c.id === cat)) {
        setActiveCategory(cat);
      }
    };
    const onOpenSyncPair = () => setActiveCategory("sync");
    window.addEventListener("hashchange", syncFromHash);
    window.addEventListener("yunshu:select-settings-category", onSelectCategory);
    window.addEventListener("yunshu:open-sync-pair", onOpenSyncPair);
    return () => {
      window.removeEventListener("hashchange", syncFromHash);
      window.removeEventListener("yunshu:select-settings-category", onSelectCategory);
      window.removeEventListener("yunshu:open-sync-pair", onOpenSyncPair);
    };
  }, []);

  return (
      <SettingsContent
        key={info?.dataset}
        activeCategory={activeCategory}
        setActiveCategory={setActiveCategory}
        onOpenLedgerForAccount={onOpenLedgerForAccount}
      />
  );
}

function SettingsContent({
  activeCategory,
  setActiveCategory,
  onOpenLedgerForAccount,
}: {
  activeCategory: SettingsCategory;
  setActiveCategory: (next: SettingsCategory) => void;
  onOpenLedgerForAccount?: (accountId: string, accountName: string) => void;
}) {
  const [sourcesExpanded, setSourcesExpanded] = useState(false);
  const [rulesExpanded, setRulesExpanded] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [drill, setDrill] = useState<{ title: string; subtitle: string; body: ReactNode; evidence?: ReactNode } | null>(null);
  const tabRefs = useRef<Partial<Record<SettingsCategory, HTMLButtonElement | null>>>({});

  const rawTheme = useTheme();
  const extTheme = readExtendedTheme(rawTheme);
  const resolvedTheme = useResolvedThemeMode(extTheme.resolved);
  const { info, version, scopeKey, refresh: refreshWorkspace } = useWorkspace();
  const { syncStatus, hostStatus, syncing } = useSyncOverview();
  const syncSummary = formatSyncCompactLabel(syncStatus, hostStatus, syncing);
  const today = useGo(() => Ledger.today(), [version]);
  const cutoff = today.data?.meta.as_of;
  const needsRows = activeCategory === "advanced" || (activeCategory === "data" && exportOpen);
  const entries = useLedgerRead(
    needsRows && cutoff ? JSON.stringify([scopeKey, activeCategory, cutoff]) : null,
    async (signal) => {
      if (activeCategory === "advanced") {
        const page = await Ledger.queryEntriesPage({ page_size: 200, as_of: cutoff });
        signal.throwIfAborted();
        return page.rows;
      }
      const pages = await Promise.all(
        ["confirmed", "pending"].map((status) => readLedgerMatches({ status, as_of: cutoff }, signal)),
      );
      return pages.flat();
    },
  );
  const sheet = useGo(() => BalanceSheet.snapshot(), [version]);
  const backups = useGo(() => Store.listBackups(), [info?.dataset, version]);

  usePageAnchors([], `settings-${activeCategory}`);

  const lastBackupText = useMemo(() => {
    if (backups.error) return "读取失败";
    if (!backups.data) return "—";
    const latest = newestBackup(backups.data);
    if (!latest) return "暂无备份";
    const age = backupAgeLabel(latest.created_at, new Date());
    return age ? `${formatBackupTime(latest.created_at)} · ${age}` : formatBackupTime(latest.created_at);
  }, [backups.data, backups.error, info?.dataset]);

  const rows = entries.data ?? EMPTY_LEDGER_ROWS;
  const derivedRules = useMemo(
    () => deriveRules(activeCategory === "advanced" ? rows : EMPTY_LEDGER_ROWS),
    [activeCategory, rows],
  );

  const refresh = () => {
    today.reload();
    entries.reload();
    sheet.reload();
    backups.reload();
    setLiveAnnouncement("已刷新数据来源、账目、备份与资产估值状态");
  };

  const switchCategory = (next: SettingsCategory, announceText?: string) => {
    setActiveCategory(next);
    tabRefs.current[next]?.scrollIntoView?.({ block: "nearest", inline: "center" });
    const meta = SETTINGS_CATEGORIES.find((c) => c.id === next);
    setLiveAnnouncement(announceText ?? `已切换到${meta?.label ?? next}设置`);
  };

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const n = SETTINGS_CATEGORIES.length;
    const nextIdx =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? (index + 1) % n
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? (index - 1 + n) % n
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? n - 1
              : -1;
    if (nextIdx === -1) return;
    e.preventDefault();
    const nextCat = SETTINGS_CATEGORIES[nextIdx]?.id;
    if (!nextCat) return;
    switchCategory(nextCat);
    tabRefs.current[nextCat]?.focus();
  };

  if (today.loading && !today.data && activeCategory !== "sync" && activeCategory !== "data" && activeCategory !== "advanced" && activeCategory !== "appearance") {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <Skeleton className="h-14 w-full rounded-2xl" />
        <div className="flex flex-col gap-4 lg:flex-row">
          <Skeleton className="h-64 w-full rounded-2xl lg:w-56" />
          <Skeleton className="h-96 flex-1 rounded-2xl" />
        </div>
      </div>
    );
  }

  // 当账本读取失败（如数据库损坏待恢复或 PWA 尚未解锁）时，绝不封锁设置页本身，
  // 保障用户仍可进入「数据与备份」「多端同步」「诊断」完成恢复或连接。
  const d = today.data?.data ?? null;
  const asOf = today.data?.meta.as_of ?? "";
  const rawSources = d?.source_coverage.sources ?? [];
  const ledgerRows = d ? ledgerFreshness(rawSources, asOf) : [];
  const connectedLedgerRows = ledgerRows.filter((r) => r.tier !== "never");
  const ledgerStaleRows = connectedLedgerRows.filter((r) => r.tier === "stale");
  const ledgerHealthyCount = connectedLedgerRows.length - ledgerStaleRows.length;

  const valuationRows = sheet.data?.assets ? valuationFreshness(sheet.data.assets) : [];
  const valuationStaleRows = valuationRows.filter((r) => r.tier === "stale");
  const valuationHealthyCount = valuationRows.length - valuationStaleRows.length;

  const liabilityRows = sheet.data?.liabilities ? liabilityLinks(sheet.data.liabilities) : [];
  const liabilityUnlinkedCount = liabilityRows.filter((l) => l.link === "unlinked").length;

  const totalAttentionCount = ledgerStaleRows.length + valuationStaleRows.length;
  const totalSourceItems = ledgerRows.length + valuationRows.length;
  const sourceById = new Map(rawSources.map((s) => [s.source_id, s]));
  const assetById = new Map((sheet.data?.assets ?? []).map((a) => [a.asset_id, a]));

  const catList = d?.categories ?? [];
  const catTotalMinor = catList.reduce((s, c) => s + c.amount_minor, 0);
  const catUncMinor = catList.find((c) => c.category_id === "uncategorized")?.amount_minor ?? 0;
  const categorizedPct = catTotalMinor > 0 ? percent((catTotalMinor - catUncMinor) / catTotalMinor, 1) : "—";

  const openSourceDetail = (source: Source | null, row: FreshnessRow) => {
    setDrill({
      title: `${SOURCE_GROUPS.ledger} · ${row.name}`,
      subtitle: "同步状态、覆盖区间与缺口",
      body: source ? (
        <DetailList
          items={[
            { label: "状态", value: row.tier_label ?? (source.status === "active" ? "正常" : source.status) },
            { label: "最后成功", value: source.last_success_at ?? "—", num: true },
            { label: "覆盖区间", value: `${source.coverage_start ?? "—"} → ${source.coverage_end ?? "—"}`, num: true },
            { label: "缺口天数", value: row.coverage && row.coverage.gap_days > 0 ? `缺 ${row.coverage.gap_days} 天（截至 ${asOf.slice(0, 10)}）` : "缺 0 天", num: true },
            { label: "阈值策略", value: row.threshold_why, muted: true },
          ]}
        />
      ) : (
        <p className="text-sm text-muted-foreground">该来源尚未连接，可在账本页导入 CSV 建立来源覆盖。</p>
      ),
      evidence: (
        <p className="text-xs text-muted-foreground">
          {source ? `Ledger.Today.source_coverage · source_id=${source.source_id}` : "未连接导入器"}
        </p>
      ),
    });
  };

  const openValuationDetail = (asset: AssetValuation | null, row: FreshnessRow) => {
    const overdue =
      row.age_days != null && row.threshold_days != null && row.age_days > row.threshold_days
        ? Math.max(1, Math.round(row.age_days - row.threshold_days))
        : 0;
    setDrill({
      title: `${SOURCE_GROUPS.valuation} · ${row.name}`,
      subtitle: "估值新鲜度与阈值",
      body: asset ? (
        <DetailList
          items={[
            { label: "当前估值", value: money(asset.market_value_minor), num: true },
            { label: "估值来源", value: row.kind_label },
            { label: "估值日期", value: asset.valuation_at ?? "—", num: true },
            { label: "超阈值天数", value: overdue > 0 ? `超阈值 ${overdue} 天（已 ${asset.stale_days ?? "—"} 天）` : "缺 0 天（有效期内）", num: true },
            { label: "阈值策略", value: row.threshold_why, muted: true },
          ]}
        />
      ) : (
        <p className="text-sm text-muted-foreground">暂无该资产的估值快照。</p>
      ),
      evidence: (
        <p className="text-xs text-muted-foreground">
          {asset ? `BalanceSheet.Snapshot · asset_id=${asset.asset_id}` : "无来源可追"}
        </p>
      ),
    });
  };

  const activeSpec = SETTINGS_CATEGORIES.find((c) => c.id === activeCategory) ?? SETTINGS_CATEGORIES[0]!;
  const attentionRows = [
    ...ledgerStaleRows.map((row) => ({
      key: `src-${row.key}`,
      testId: `attention-source-${row.key}`,
      name: row.name,
      meta: `${SOURCE_GROUPS.ledger} · 覆盖到 ${row.coverage?.end ? mmdd(row.coverage.end) : "—"}`,
      warn: `（缺 ${row.coverage?.gap_days ?? 0} 天）`,
      onClick: () => openSourceDetail(sourceById.get(row.key) ?? null, row),
    })),
    ...valuationStaleRows.map((row) => {
      const overdue =
        row.age_days != null && row.threshold_days != null && row.age_days > row.threshold_days
          ? Math.max(1, Math.round(row.age_days - row.threshold_days))
          : 0;
      return {
        key: `val-${row.key}`,
        testId: `attention-valuation-${row.key}`,
        name: row.name,
        meta: `${SOURCE_GROUPS.valuation} · 估值于 ${row.last_at ? mmdd(row.last_at) : "—"}`,
        warn: `（超阈值 ${overdue} 天）`,
        onClick: () => openValuationDetail(assetById.get(row.key) ?? null, row),
      };
    }),
  ];

  const sourceStatCells = [
    { label: SOURCE_GROUPS.ledger, primary: `${ledgerHealthyCount}/${connectedLedgerRows.length} 正常`, warn: ledgerStaleRows.length > 0 ? `· ${ledgerStaleRows.length} 滞后` : "" },
    { label: SOURCE_GROUPS.valuation, primary: valuationRows.length > 0 ? `${valuationHealthyCount}/${valuationRows.length} 有效` : "—", warn: valuationStaleRows.length > 0 ? `· ${valuationStaleRows.length} 过期` : "" },
    { label: "负债接入", primary: liabilityRows.length > 0 ? `${liabilityRows.length - liabilityUnlinkedCount}/${liabilityRows.length} 已接入` : "—", warn: liabilityUnlinkedCount > 0 ? `· ${liabilityUnlinkedCount} 未接入` : "" },
  ];

  return (
    <div className="flex flex-col gap-5" data-testid="settings-page">
      {/* 顶部精炼状态摘要条（桌面端展示，手机端免占 230px 首屏） */}
      <SpatialCard padding="default" data-testid="settings-overview-bar" className="hidden flex-wrap items-center justify-between gap-3 lg:flex">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            data-testid="overview-item-theme"
            onClick={() => switchCategory("appearance", "已切换到外观与字体设置")}
            className={cn("inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border-hairline bg-muted/40 px-2.5 text-foreground transition-colors hover:bg-muted", FOCUS_RING)}
          >
            <span className="inline-block size-2.5 shrink-0 rounded-full border border-border/60" style={{ backgroundColor: extTheme.accentOption.token }} aria-hidden="true" />
            <span className="font-medium">{resolvedTheme === "dark" ? "深色" : "浅色"}</span>
            <span className="text-muted-foreground">· {FONT_LABELS[rawTheme.fontFamily]}</span>
          </button>
          <button
            type="button"
            data-testid="overview-item-sources"
            onClick={() => switchCategory("accounts", "已切换到账户与数据源状态")}
            className={cn("num inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border-hairline bg-muted/40 px-2.5 text-foreground transition-colors hover:bg-muted", FOCUS_RING)}
          >
            <span className="text-muted-foreground">数据源</span>
            <span className="font-medium">{ledgerHealthyCount}/{connectedLedgerRows.length} 正常</span>
            {ledgerStaleRows.length > 0 && <span className="font-medium text-warning">· {ledgerStaleRows.length} 滞后</span>}
          </button>
          <button
            type="button"
            data-testid="overview-item-backup"
            onClick={() => switchCategory("data", "已切换到数据与备份设置")}
            className={cn("num inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border-hairline bg-muted/40 px-2.5 text-foreground transition-colors hover:bg-muted", FOCUS_RING)}
          >
            <span className="text-muted-foreground">上次备份</span>
            <span className="font-medium">{lastBackupText}</span>
          </button>
          <button
            type="button"
            data-testid="overview-item-profiles"
            onClick={() => switchCategory("profiles", "已切换到账本与成员设置")}
            className={cn("inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border-hairline bg-muted/40 px-2.5 text-foreground transition-colors hover:bg-muted", FOCUS_RING)}
          >
            <Users className="size-3.5 shrink-0 text-positive" strokeWidth={1.75} aria-hidden="true" />
            <span className="font-medium">账本与成员</span>
          </button>
          <button
            type="button"
            data-testid="overview-item-sync"
            onClick={() => switchCategory("sync", "已切换到多端同步设置")}
            className={cn("inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border-hairline bg-muted/40 px-2.5 text-foreground transition-colors hover:bg-muted", FOCUS_RING)}
          >
            <Smartphone className="size-3.5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
            <span className="font-medium">{syncSummary.label}</span>
          </button>
        </div>
        <span className="num text-xs text-muted-foreground" data-testid="settings-asof">
          {asOf ? `数据截至 ${mmdd(asOf)} ${timeHM(asOf)}` : "账本暂未就绪"}
        </span>
      </SpatialCard>
      {today.error && (
        <LoadError error={today.error} onRetry={refresh} />
      )}

      {/* macOS System Settings 双栏主体：左粘性分类栏 + 右 Spatial 卡片内容区 */}
      <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
        <nav aria-label="设置分类" className="w-full shrink-0 lg:sticky lg:top-20 lg:w-56">
          <div
            role="tablist"
            aria-label="设置分区"
            data-testid="settings-tablist"
            data-mobile-scroll="settings-tablist"
            data-horizontal-scroll="true"
            className="flex flex-row gap-1.5 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:rounded-2xl lg:border lg:border-border lg:bg-card lg:p-2 lg:pb-2"
          >
            {SETTINGS_CATEGORIES.map((cat, idx) => {
              const Icon = cat.icon;
              const active = activeCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  ref={(el) => {
                    tabRefs.current[cat.id] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`settings-tab-${cat.testIdSuffix}`}
                  aria-selected={active}
                  aria-controls={`settings-panel-${cat.testIdSuffix}`}
                  tabIndex={active ? 0 : -1}
                  data-testid={`settings-tab-${cat.testIdSuffix}`}
                  data-category={cat.id}
                  onClick={() => switchCategory(cat.id)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  className={cn(
                    "group flex min-h-10 shrink-0 cursor-pointer items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[13px] whitespace-nowrap transition-colors lg:w-full lg:gap-2.5 lg:px-3 lg:py-2",
                    FOCUS_RING,
                    active
                      ? "bg-primary/12 font-semibold text-foreground ring-1 ring-primary/25"
                      : "border border-border-hairline bg-card font-medium text-muted-foreground hover:bg-muted/50 hover:text-foreground lg:border-transparent lg:bg-transparent",
                  )}
                >
                  <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-lg lg:size-7", cat.squircleClass)} aria-hidden="true">
                    <Icon className="size-3.5" strokeWidth={1.85} />
                  </span>
                  <span className="min-w-0 flex-1 truncate lg:hidden">{cat.shortLabel}</span>
                  <span className="hidden min-w-0 flex-1 truncate lg:inline">{cat.label}</span>
                  {cat.id === "accounts" && totalAttentionCount > 0 && (
                    <span className="inline-block size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>
        </nav>

        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <div className="flex items-center gap-2.5 px-0.5">
            <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-xl", activeSpec.squircleClass)} aria-hidden="true">
              <activeSpec.icon className="size-4" strokeWidth={1.85} />
            </span>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-foreground">{activeSpec.label}</h2>
              <p className="text-xs text-muted-foreground">{activeSpec.hint}</p>
            </div>
          </div>

          {today.error && (
            <LoadError error={today.error} onRetry={refresh} layout="banner" />
          )}

          {activeCategory === "appearance" && (
            <div role="tabpanel" id="settings-panel-general" aria-labelledby="settings-tab-general" data-testid="settings-panel-general" className="flex flex-col gap-4">
              <SpatialCard padding="default">
                <AppearanceSection onAnnounce={setLiveAnnouncement} />
              </SpatialCard>
              <FontSettingsCard value={rawTheme.fontFamily} onChange={rawTheme.setFontFamily} className="ys-spatial-card p-5" />
            </div>
          )}

          {activeCategory === "profiles" && (
            <div role="tabpanel" id="settings-panel-profiles" aria-labelledby="settings-tab-profiles" data-testid="settings-panel-profiles" className="flex flex-col gap-4">
              <ProfilesSection onAnnounce={setLiveAnnouncement} />
            </div>
          )}

          {activeCategory === "sync" && (
            <div role="tabpanel" id="settings-panel-sync" aria-labelledby="settings-tab-sync" data-testid="settings-panel-sync" className="flex flex-col gap-4">
              <SyncCenterSection onAnnounce={setLiveAnnouncement} />
            </div>
          )}

          {activeCategory === "keymap" && (
            <div role="tabpanel" id="settings-panel-keymap" aria-labelledby="settings-tab-keymap" data-testid="settings-panel-keymap" className="flex flex-col gap-4">
              <SpatialCard padding="default">
                <KeymapSection onAnnounce={setLiveAnnouncement} />
              </SpatialCard>
              <ShortcutReferenceCard />
            </div>
          )}

          {activeCategory === "accounts" && (
            <div role="tabpanel" id="settings-panel-accounts" aria-labelledby="settings-tab-accounts" data-testid="settings-panel-accounts" className="flex flex-col gap-4">
              <SpatialCard padding="default">
                <AccountsSection onAnnounce={setLiveAnnouncement} onSelectAccount={onOpenLedgerForAccount} />
              </SpatialCard>
              <SpatialCard padding="default">
                <FxSnapshotsSection asOf={asOf} onAnnounce={setLiveAnnouncement} />
              </SpatialCard>
              <SpatialCard padding="default" data-testid="settings-sources-summary" className="flex flex-col gap-4">
                <section id="settings-sources" className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex flex-col gap-0.5">
                      <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                        <Database className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                        数据来源状态
                      </h3>
                      <p className="text-xs text-muted-foreground">按账单覆盖与资产估值新鲜度核查；滞后或过期项可直接点按查明细</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button type="button" size="sm" variant="outline" onClick={refresh} data-testid="sources-refresh-btn" className="max-md:h-9">
                        <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                        刷新
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-expanded={sourcesExpanded}
                        aria-controls="settings-sources-full"
                        data-testid="toggle-sources-full"
                        className="max-md:h-9"
                        onClick={() => {
                          const next = !sourcesExpanded;
                          setSourcesExpanded(next);
                          setLiveAnnouncement(next ? `已展开全部 ${totalSourceItems} 项数据来源与资产估值明细` : "已收起数据来源完整明细，仅保留状态摘要");
                        }}
                      >
                        {sourcesExpanded ? "收起全部明细" : `查看全部（${totalSourceItems} 项）`}
                        <ChevronDown className={cn("size-3.5 transition-transform duration-150", sourcesExpanded && "rotate-180")} strokeWidth={1.75} aria-hidden="true" />
                      </Button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 divide-y divide-border rounded-xl border border-border-hairline sm:grid-cols-3 sm:divide-x sm:divide-y-0">
                    {sourceStatCells.map((cell) => (
                      <div key={cell.label} className="flex flex-col gap-0.5 px-3.5 py-2.5">
                        <span className="text-xs text-muted-foreground">{cell.label}</span>
                        <span className="num text-sm font-medium text-foreground">
                          {cell.primary}
                          {cell.warn && <span className="ml-1.5 text-xs text-warning">{cell.warn}</span>}
                        </span>
                      </div>
                    ))}
                  </div>

                  {!sourcesExpanded ? (
                    attentionRows.length > 0 ? (
                      <ul className="divide-y divide-border-hairline" data-testid="sources-attention-list">
                        {attentionRows.map((item) => (
                          <li key={item.key}>
                            <button
                              type="button"
                              onClick={item.onClick}
                              data-testid={item.testId}
                              className={cn("flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted/50", FOCUS_RING)}
                            >
                              <span className="flex min-w-0 items-center gap-2.5">
                                <AlertTriangle className="size-4 shrink-0 text-warning" strokeWidth={1.75} aria-hidden="true" />
                                <span className="flex min-w-0 flex-col">
                                  <span className="truncate text-sm font-medium text-foreground">{item.name}</span>
                                  <span className="num text-xs text-muted-foreground">
                                    {item.meta}
                                    <span className="ml-1 font-medium text-warning">{item.warn}</span>
                                  </span>
                                </span>
                              </span>
                              <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                                查明细
                                <ChevronRight className="size-3.5" aria-hidden="true" />
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-xs text-muted-foreground">已连接的账单来源与资产估值均在有效期内，无滞后或过期项。</p>
                    )
                  ) : (
                    <div id="settings-sources-full" data-testid="settings-sources-full" className={cn("border-t border-border-hairline pt-4", INNER_CARD_RESET, HIDE_INNER_HEADER)}>
                      <SourcesSection
                        sources={rawSources}
                        asOf={asOf}
                        assets={sheet.data?.assets ?? null}
                        liabilities={sheet.data?.liabilities ?? null}
                        groupTitles={SOURCE_GROUPS}
                        onRefresh={refresh}
                        onSelectSource={openSourceDetail}
                        onSelectValuation={openValuationDetail}
                      />
                    </div>
                  )}
                </section>
              </SpatialCard>
            </div>
          )}

          {activeCategory === "data" && (
            <div role="tabpanel" id="settings-panel-data" aria-labelledby="settings-tab-data" data-testid="settings-panel-data" className="flex flex-col gap-4">
              <SpatialCard padding="default" data-testid="settings-data-backup">
                <div id="settings-backup" className={INNER_CARD_RESET}>
                  <BackupSection
                    dataset={info?.dataset}
                    backups={backups}
                    onRestored={() => {
                      setLiveAnnouncement("已从快照恢复数据库，正在重新读取全部页面数据");
                      void refreshWorkspace();
                    }}
                  />
                </div>
              </SpatialCard>
              <SpatialCard padding="default" data-testid="settings-data-export">
                <div id="settings-export" className={INNER_CARD_RESET}>
                  {!exportOpen ? (
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-foreground">账本导出</h3>
                        <p className="mt-0.5 text-xs text-muted-foreground">导出 CSV / JSON 账本明细与分类结构，支持离线归档与对账</p>
                      </div>
                      <Button type="button" size="sm" variant="outline" onClick={() => setExportOpen(true)}>
                        <FileDown className="size-3.5" aria-hidden="true" />
                        准备导出账本
                      </Button>
                    </div>
                  ) : entries.error ? (
                    <EmptyState
                      variant="sync_failed"
                      layout="banner"
                      title="账目读取失败"
                      description="导出账本需要读取本地账目行；为避免误导，不显示上一次的结果。"
                      onAction={entries.reload}
                    />
                  ) : entries.data ? (
                    <ExportSection rows={rows} asOf={asOf} categories={catList} sources={rawSources} dataset={info?.dataset} />
                  ) : (
                    <Skeleton className="h-48 w-full rounded-xl" />
                  )}
                </div>
              </SpatialCard>
              <AboutLicenseCard />
            </div>
          )}

          {activeCategory === "advanced" && (
            <div role="tabpanel" id="settings-panel-advanced" aria-labelledby="settings-tab-advanced" data-testid="settings-panel-advanced" className="flex flex-col gap-4">
              <AgentsHubCalloutCard compact />
              <SpatialCard padding="default">
                <section id="settings-rules" data-testid="advanced-rules-section">
                  <h3 className="m-0">
                    <button
                      type="button"
                      aria-expanded={rulesExpanded}
                      aria-controls="settings-rules-panel"
                      data-testid="toggle-rules-section"
                      onClick={() => {
                        const next = !rulesExpanded;
                        setRulesExpanded(next);
                        setLiveAnnouncement(next ? `已展开归类规则与分类覆盖，共 ${derivedRules.rules.length} 条已生效规则` : "归类规则已收起");
                      }}
                      className={cn("flex min-h-11 w-full cursor-pointer items-center justify-between gap-4 rounded-lg text-left transition-colors hover:bg-muted/40", FOCUS_RING)}
                    >
                      <span className="flex min-w-0 flex-1 items-start gap-2.5">
                        <Tags className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                        <span className="flex min-w-0 flex-col gap-0.5">
                          <span className="text-sm font-semibold text-foreground">
                            {rulesExpanded ? "归类规则与本月覆盖" : "归类规则 · 点此展开"}
                          </span>
                          <span className="num truncate text-xs font-normal text-muted-foreground max-md:line-clamp-2 max-md:whitespace-normal">
                            {entries.loading
                              ? "正在读取归类规则…"
                              : entries.error
                                ? "账目读取失败，展开后可重试加载规则"
                                : `已生效 ${derivedRules.rules.length} 条 · 本月已归类 ${categorizedPct} · 未归类 ${money(catUncMinor)}${derivedRules.unresolved.length > 0 ? ` · ${derivedRules.unresolved.length} 项待手动` : ""}`}
                          </span>
                        </span>
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground">
                        {rulesExpanded ? "收起" : entries.data ? `展开（${derivedRules.rules.length} 条）` : "展开"}
                        <ChevronDown className={cn("size-4 transition-transform duration-150", rulesExpanded && "rotate-180")} strokeWidth={1.75} aria-hidden="true" />
                      </span>
                    </button>
                  </h3>
                  {rulesExpanded && (
                    <div id="settings-rules-panel" data-testid="rules-expanded-panel" className="mt-3 flex flex-col gap-5 border-t border-border-hairline pt-4">
                      <div className={cn(INNER_CARD_RESET, "[&_.border-card]:border-background")}>
                        <CoverageSection categories={catList} />
                      </div>
                      <div className={cn("border-t border-border-hairline pt-4", INNER_CARD_RESET, HIDE_INNER_HEADER)}>
                        {entries.error ? (
                          <EmptyState variant="sync_failed" layout="banner" title="账目读取失败" description="归类规则与确认历史需要账目行；为避免误导，不显示上一次的结果。" onAction={entries.reload} />
                        ) : entries.loading && !entries.data ? (
                          <Skeleton className="h-48 w-full rounded-xl" />
                        ) : (
                          <RulesSection rows={rows} categories={catList} onDataChanged={refresh} />
                        )}
                      </div>
                    </div>
                  )}
                </section>
              </SpatialCard>
              <SpatialCard padding="default">
                <div id="settings-policy-anchor">
                  <PolicySection d={d} asOf={asOf} />
                </div>
              </SpatialCard>
              <SpatialCard padding="default">
                <div id="settings-history" data-testid="advanced-history-section" className={cn(INNER_CARD_RESET, "[&_.ring-card]:ring-background")}>
                  {entries.error ? (
                    <EmptyState variant="sync_failed" layout="banner" title="确认历史暂时不可用" description="账目行读取失败；请重试后再查看同步与确认记录。" onAction={entries.reload} />
                  ) : entries.data ? (
                    <HistorySection rows={rows} sources={rawSources} comparison={d?.comparison ?? null} />
                  ) : (
                    <Skeleton className="h-20 w-full rounded-xl" />
                  )}
                </div>
              </SpatialCard>
              <SpatialCard padding="default">
                <div id="settings-diagnostics-anchor">
                  <DiagnosticsSection onAnnounce={setLiveAnnouncement} />
                </div>
              </SpatialCard>
            </div>
          )}
        </div>
      </div>

      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{liveAnnouncement}</div>

      <ChartDetailSheet
        open={drill != null}
        onClose={() => setDrill(null)}
        title={drill?.title ?? ""}
        subtitle={drill?.subtitle}
        evidence={drill?.evidence}
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <Button size="sm" variant="outline" onClick={refresh}>刷新来源</Button>
            <Button size="sm" variant="ghost" onClick={() => setDrill(null)}>关闭</Button>
          </div>
        }
      >
        {drill?.body ?? <p className="text-sm text-muted-foreground">无数据</p>}
      </ChartDetailSheet>
    </div>
  );
}

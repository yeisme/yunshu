import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  AlertTriangle,
  Archive,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Coins,
  Database,
  FileDown,
  Keyboard,
  Palette,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  Tags,
  Wallet,
} from "lucide-react";
import { Ledger, BalanceSheet, Store, type AssetValuation, type Source } from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import { EMPTY_LEDGER_ROWS, readLedgerMatches, useLedgerRead } from "@/lib/ledger-page";
import { usePageAnchors, type PageAnchorItem } from "@/lib/page-anchors";
import { useTheme } from "@/lib/theme";
import {
  deriveRules,
  ledgerFreshness,
  liabilityLinks,
  valuationFreshness,
  type FreshnessRow,
} from "@/lib/derive/settings";
import { backupAgeLabel, backupModeOf, formatBackupTime, newestBackup } from "@/lib/backup";
import { money, mmdd, percent, timeHM } from "@/lib/format";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { EmptyState, LoadError } from "@/components/yunshu/EmptyState";
import { SourcesSection } from "@/components/yunshu/settings/SourcesSection";
import { RulesSection } from "@/components/yunshu/settings/RulesSection";
import { CoverageSection, HistorySection } from "@/components/yunshu/settings/HistorySection";
import { DiagnosticsSection } from "@/components/yunshu/settings/DiagnosticsSection";
import { AgentAccessSection } from "@/components/yunshu/settings/AgentAccessSection";
import { AIProviderSection } from "@/components/yunshu/settings/AIProviderSection";
import {
  AppearanceSection,
  PolicySection,
  readExtendedTheme,
} from "@/components/yunshu/settings/PolicySection";
import { ExportSection } from "@/components/yunshu/settings/ExportSection";
import { AnnualReviewPanel } from "@/components/yunshu/AnnualReviewPanel";
import { RenderGalleryDialog } from "@/components/yunshu/render/RenderGalleryDialog";
import { BackupSection } from "@/components/yunshu/settings/BackupSection";
import { SyncSection } from "@/components/yunshu/settings/SyncSection";
import { KeymapSection } from "@/components/yunshu/settings/KeymapSection";
import { FxSnapshotsSection } from "@/components/yunshu/settings/FxSnapshotsSection";
import { AccountsSection } from "@/components/yunshu/account";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { cn } from "@/lib/utils";

type SettingsTab = "general" | "data" | "advanced";

const SETTINGS_TABS: readonly { id: SettingsTab; label: string; hint: string }[] = [
  { id: "general", label: "常用", hint: "云端同步账号、外观与数据来源" },
  { id: "data", label: "数据", hint: "演示模式、账本导出、本地快照备份与恢复" },
  { id: "advanced", label: "高级", hint: "Agent 授权与密钥安全、归类规则、口径六条与确认历史" },
] as const;

const SOURCE_GROUPS = {
  ledger: "账单来源",
  valuation: "资产估值",
} as const;

/** 去除嵌套圆角卡片墙外框，使既有子区块融入 1px 发丝线偏好面板（不修改子组件源码） */
const FLAT_SECTION_CLS =
  "[&>[data-slot=card]]:gap-4 [&>[data-slot=card]]:rounded-none [&>[data-slot=card]]:bg-transparent [&>[data-slot=card]]:py-0 [&>[data-slot=card]]:shadow-none [&>[data-slot=card]]:ring-0 [&>[data-slot=card]>[data-slot=card-header]]:px-0 [&>[data-slot=card]>[data-slot=card-content]]:px-0";

const HIDE_CARD_HEADER_CLS = "[&>[data-slot=card]>[data-slot=card-header]]:hidden";

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function DemoDatasetSetting({ switchRef }: { switchRef?: (node: HTMLButtonElement | null) => void }) {
  const { info, setDataset } = useWorkspace();
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState(false);
  if (info?.dataset !== "real" && info?.dataset !== "demo") return null;

  const changeDataset = async (enabled: boolean) => {
    setSwitching(true);
    setError(false);
    try {
      await setDataset(enabled ? "demo" : "real");
    } catch {
      setError(true);
    } finally {
      setSwitching(false);
    }
  };

  return (
    <section className="pb-4" aria-labelledby="demo-dataset-label">
      <label htmlFor="demo-dataset-switch" className="flex min-h-11 cursor-pointer items-center justify-between gap-4 py-2">
        <span className="min-w-0">
          <span id="demo-dataset-label" className="block text-sm font-medium">演示数据</span>
          <span id="demo-dataset-description" className="mt-1 block text-xs leading-5 text-muted-foreground">
            使用固定种子生成的样本预览功能，与本地真实账本隔离。关闭即返回真实账本。
          </span>
        </span>
        <Switch
          ref={switchRef}
          id="demo-dataset-switch"
          data-testid="settings-demo-switch"
          aria-labelledby="demo-dataset-label"
          aria-describedby="demo-dataset-description"
          aria-disabled={switching}
          checked={info.dataset === "demo"}
          onCheckedChange={(enabled) => { if (!switching) void changeDataset(enabled); }}
          className="mr-2 data-[size=default]:h-6"
        />
      </label>
      {switching && <p role="status" className="text-xs text-muted-foreground">正在切换数据集…</p>}
      {error && <p role="alert" className="text-xs text-negative">无法切换数据集。请稍后重试。</p>}
    </section>
  );
}

/**
 * 设置页：顶部「设置概览」条 + 三分区（常用 / 数据 / 高级）发丝线偏好布局。
 * - 常用：外观可视化配置（置顶）、数据来源状态摘要（异常项直达下钻 + 按需展开完整清单）、同步状态（占位）
 * - 数据：演示模式、导出账本、本地备份与恢复
 * - 高级：归类规则与覆盖、口径六条、确认历史（全部默认收起，按需展开）
 */
export interface SettingsPageProps {
  onOpenLedgerForAccount?: (accountId: string, accountName: string) => void;
}

export default function SettingsPage({ onOpenLedgerForAccount }: SettingsPageProps = {}) {
  const [activeTab, setActiveTab] = useState<SettingsTab>("general");
  const { info } = useWorkspace();
  const restoreSwitchFocus = useRef(false);

  const switchRef = useCallback((node: HTMLButtonElement | null) => {
    if (node && restoreSwitchFocus.current) node.focus({ preventScroll: true });
  }, []);

  return (
    <div
      onFocus={(event) => { restoreSwitchFocus.current = event.target.id === "demo-dataset-switch"; }}
      onBlur={(event) => { if (event.relatedTarget) restoreSwitchFocus.current = false; }}
    >
      <SettingsContent
        key={info?.dataset}
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        switchRef={switchRef}
        onOpenLedgerForAccount={onOpenLedgerForAccount}
      />
    </div>
  );
}

function SettingsContent({ activeTab, setActiveTab, switchRef, onOpenLedgerForAccount }: {
  activeTab: SettingsTab;
  setActiveTab: (tab: SettingsTab) => void;
  switchRef: (node: HTMLButtonElement | null) => void;
  onOpenLedgerForAccount?: (accountId: string, accountName: string) => void;
}) {
  const [sourcesExpanded, setSourcesExpanded] = useState(false);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [rulesExpanded, setRulesExpanded] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [openProxySignal, setOpenProxySignal] = useState(0);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [drill, setDrill] = useState<{
    title: string;
    subtitle: string;
    body: ReactNode;
    evidence?: ReactNode;
  } | null>(null);

  const tabRefs = useRef<Record<SettingsTab, HTMLButtonElement | null>>({
    general: null,
    data: null,
    advanced: null,
  });

  const rawTheme = useTheme();
  const extTheme = readExtendedTheme(rawTheme);
  const { info, version, scopeKey, refresh: refreshWorkspace } = useWorkspace();
  const today = useGo(() => Ledger.today(), [version]);
  const cutoff = today.data?.meta.as_of;
  const needsRows = activeTab === "advanced" || (activeTab === "data" && exportOpen);
  const entries = useLedgerRead(needsRows && cutoff ? JSON.stringify([scopeKey, activeTab, cutoff]) : null, async signal => {
    if (activeTab === "advanced") return readLedgerMatches({ as_of: cutoff }, signal);
    const pages = await Promise.all(["confirmed", "pending"].map(status =>
      readLedgerMatches({ status, as_of: cutoff }, signal)));
    return pages.flat();
  });
  const sheet = useGo(() => info?.dataset === "demo" ? BalanceSheet.snapshot() : Promise.resolve(null), [version]);
  // 快照列表只读一次：概览条「上次备份」与数据分区的 BackupSection 共用同一份状态，备份或恢复后同步刷新。
  const backups = useGo(() => Store.listBackups(), [info?.dataset, version]);
  // 每次渲染重算（很便宜）：「今天 / 昨天」跨过午夜也要跟着变，不能被 memo 冻住。
  const lastBackupSummary = (() => {
    const demo = backupModeOf(info?.dataset) === "demo" ? "演示" : undefined;
    if (backups.error) return { text: "读取失败", sub: demo };
    if (!backups.data) return { text: "—", sub: demo };
    const latest = newestBackup(backups.data);
    if (!latest) return { text: "暂无备份", sub: demo };
    return { text: formatBackupTime(latest.created_at), sub: demo ?? backupAgeLabel(latest.created_at, new Date()) ?? undefined };
  })();

  const rows = entries.data ?? EMPTY_LEDGER_ROWS;
  const derivedRules = useMemo(() => deriveRules(activeTab === "advanced" ? rows : EMPTY_LEDGER_ROWS), [activeTab, rows]);

  const settingsAnchors = useMemo<readonly PageAnchorItem[]>(() => {
    if (today.loading && !today.data) return [];
    if (activeTab === "general") {
      return [
        { id: "settings-sync-anchor", label: "同步诊断", icon: RefreshCw },
        { id: "settings-appearance-anchor", label: "外观偏好", icon: Palette },
        { id: "settings-keymap-anchor", label: "布局与快捷键", icon: Keyboard },
        { id: "settings-accounts-anchor", label: "账户管理", icon: Wallet },
        { id: "settings-fx-anchor", label: "汇率快照", icon: Coins },
        { id: "settings-sources", label: "数据来源", icon: Database },
      ];
    }
    if (activeTab === "data") {
      return [
        { id: "settings-export", label: "账本导出", icon: FileDown },
        { id: "settings-backup", label: "备份档案", icon: Archive },
        { id: "settings-annual-review-anchor", label: "年度财务年鉴", icon: BookOpen },
      ];
    }
    return [
      { id: "settings-agent-auth-anchor", label: "Agent 授权", icon: Shield },
      { id: "settings-rules", label: "归类规则", icon: Tags },
      { id: "settings-policy-anchor", label: "口径六条", icon: SlidersHorizontal },
      { id: "settings-history", label: "确认历史", icon: Database },
      { id: "settings-diagnostics-anchor", label: "同步诊断", icon: AlertTriangle },
    ];
  }, [activeTab, today.loading, today.data]);
  usePageAnchors(settingsAnchors, `settings-${activeTab}`);

  const refresh = () => {
    today.reload();
    entries.reload();
    sheet.reload();
    setLiveAnnouncement("已刷新数据来源、账目与资产估值状态");
  };

  const switchTab = (next: SettingsTab, announceText?: string) => {
    setActiveTab(next);
    const meta = SETTINGS_TABS.find((t) => t.id === next);
    setLiveAnnouncement(announceText ?? `已切换到${meta?.label ?? next}设置分区`);
  };

  const jumpToTarget = (
    tab: SettingsTab,
    elementId: string,
    announceText: string,
    focusSelector?: string,
  ) => {
    setActiveTab(tab);
    setLiveAnnouncement(announceText);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const container = document.getElementById(elementId);
        if (!container) return;
        container.scrollIntoView({
          behavior: prefersReducedMotion() ? "auto" : "smooth",
          block: "start",
        });
        const focusTarget = focusSelector
          ? container.querySelector<HTMLElement>(focusSelector)
          : container;
        focusTarget?.focus({ preventScroll: true });
      });
    });
  };

  useEffect(() => {
    const onOpenSyncProxy = (ev: Event) => {
      const detail = (ev as CustomEvent<{ focus?: "proxy" | "sync" }> | undefined)?.detail;
      const focusMode = detail?.focus === "proxy" ? "proxy" : "sync";
      setActiveTab("general");
      setLiveAnnouncement(
        focusMode === "proxy" ? "已定位到网络代理配置" : "已定位到同步与网络代理面板",
      );
      if (focusMode === "proxy") {
        setOpenProxySignal((n) => n + 1);
      }
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const target =
            document.getElementById("sync-proxy-panel") ??
            document.getElementById("settings-sync");
          target?.scrollIntoView({
            behavior: prefersReducedMotion() ? "auto" : "smooth",
            block: "start",
          });
        });
      });
    };
    window.addEventListener("yunshu:open-sync-proxy", onOpenSyncProxy);
    return () => window.removeEventListener("yunshu:open-sync-proxy", onOpenSyncProxy);
  }, [setActiveTab]);

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIdx = index;
    if (e.key === "ArrowRight") nextIdx = (index + 1) % SETTINGS_TABS.length;
    else if (e.key === "ArrowLeft") nextIdx = (index - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = SETTINGS_TABS.length - 1;
    else return;
    e.preventDefault();
    const nextTab = SETTINGS_TABS[nextIdx]?.id;
    if (!nextTab) return;
    switchTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  };

  if (today.loading && !today.data) {
    return (
      <div>
        {activeTab === "data" && <DemoDatasetSetting switchRef={switchRef} />}
        <div className="flex flex-col gap-4" aria-busy="true">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-72 w-full" />
        </div>
      </div>
    );
  }
  if (today.error || !today.data) {
    return (
      <>
        <DemoDatasetSetting switchRef={switchRef} />
        <LoadError error={today.error} onRetry={refresh} />
      </>
    );
  }

  const { data: d, meta } = today.data;
  const asOf = meta.as_of;
  const ledgerRows = ledgerFreshness(d.source_coverage.sources, asOf);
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

  const sourceById = new Map(d.source_coverage.sources.map((s) => [s.source_id, s]));
  const assetById = new Map((sheet.data?.assets ?? []).map((a) => [a.asset_id, a]));

  const catTotalMinor = d.categories.reduce((s, c) => s + c.amount_minor, 0);
  const catUncMinor = d.categories.find((c) => c.category_id === "uncategorized")?.amount_minor ?? 0;
  const categorizedPct = catTotalMinor > 0 ? percent((catTotalMinor - catUncMinor) / catTotalMinor, 1) : "—";

  const openSourceDetail = (source: Source | null, row: FreshnessRow) => {
    setDrill({
      title: `${SOURCE_GROUPS.ledger} · ${row.name}`,
      subtitle: "同步状态、覆盖区间与缺口",
      body: source ? (
        <dl className="grid grid-cols-[auto_1fr] gap-2 text-sm">
          <dt className="text-muted-foreground">状态</dt>
          <dd className="text-right font-medium">
            {row.tier_label ?? (source.status === "active" ? "正常" : source.status)}
          </dd>
          <dt className="text-muted-foreground">最后成功</dt>
          <dd className="num text-right">{source.last_success_at ?? "—"}</dd>
          <dt className="text-muted-foreground">覆盖区间</dt>
          <dd className="num text-right">
            {source.coverage_start ?? "—"} → {source.coverage_end ?? "—"}
          </dd>
          <dt className="text-muted-foreground">缺口天数</dt>
          <dd className="num text-right">
            {row.coverage && row.coverage.gap_days > 0
              ? `缺 ${row.coverage.gap_days} 天（截至 ${asOf.slice(0, 10)}）`
              : "缺 0 天"}
          </dd>
          <dt className="text-muted-foreground">阈值策略</dt>
          <dd className="text-right text-xs text-muted-foreground">{row.threshold_why}</dd>
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">
          该来源尚未连接，可在账本页导入 CSV 建立来源覆盖。
        </p>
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
        <dl className="grid grid-cols-[auto_1fr] gap-2 text-sm">
          <dt className="text-muted-foreground">当前估值</dt>
          <dd className="num text-right font-medium">{money(asset.market_value_minor)}</dd>
          <dt className="text-muted-foreground">估值来源</dt>
          <dd className="text-right">{row.kind_label}</dd>
          <dt className="text-muted-foreground">估值日期</dt>
          <dd className="num text-right">{asset.valuation_at ?? "—"}</dd>
          <dt className="text-muted-foreground">超阈值天数</dt>
          <dd className="num text-right">
            {overdue > 0 ? `超阈值 ${overdue} 天（已 ${asset.stale_days ?? "—"} 天）` : "缺 0 天（有效期内）"}
          </dd>
          <dt className="text-muted-foreground">阈值策略</dt>
          <dd className="text-right text-xs text-muted-foreground">{row.threshold_why}</dd>
        </dl>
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

  const themeShortLabel = extTheme.resolved === "dark" ? "深色" : "浅色";
  const themeSourceHint = extTheme.choice === "system" ? "跟随系统" : "固定";

  return (
    <div className="flex flex-col gap-4" data-testid="settings-page">
      {/* 1. 顶部「设置概览」条：单行 5 项，每项点击跳到对应分区与控件；上方已有顶栏发丝线，只画底线避免双线 */}
      <nav
        aria-label="当前设置概览"
        data-testid="settings-overview-bar"
        className="grid grid-cols-2 divide-y divide-border border-b border-border sm:grid-cols-3 lg:grid-cols-5 lg:divide-x lg:divide-y-0"
      >
        <button
          type="button"
          data-testid="overview-item-theme"
          aria-label={`主题：${themeShortLabel}（${themeSourceHint}），点击跳转到外观主题设置`}
          onClick={() =>
            jumpToTarget(
              "general",
              "settings-theme-row",
              "已定位到外观主题设置",
              `[data-testid="settings-theme-option-${extTheme.choice}"]`,
            )
          }
          className="group flex min-h-14 min-w-0 flex-col justify-center gap-0.5 px-3 py-2.5 text-left transition-colors lg:first:pl-0 hover:bg-muted/50"
        >
          <span className="text-xs text-muted-foreground">主题</span>
          <span className="flex items-center gap-1.5 truncate text-sm font-medium text-foreground">
            <span>{themeShortLabel}</span>
            <span className="text-xs font-normal text-muted-foreground">· {themeSourceHint}</span>
          </span>
        </button>

        <button
          type="button"
          data-testid="overview-item-accent"
          aria-label={`强调色：${extTheme.accentOption.label}，点击跳转到强调色设置`}
          onClick={() =>
            jumpToTarget(
              "general",
              "settings-accent-row",
              "已定位到强调色设置",
              extTheme.setAccent ? `[data-testid="settings-accent-option-${extTheme.accent}"]` : undefined,
            )
          }
          className="group flex min-h-14 min-w-0 flex-col justify-center gap-0.5 px-3 py-2.5 text-left transition-colors hover:bg-muted/50"
        >
          <span className="text-xs text-muted-foreground">强调色</span>
          <span className="flex items-center gap-1.5 truncate text-sm font-medium text-foreground">
            <span
              className="inline-block size-2.5 shrink-0 rounded-full border border-border/60"
              style={{ backgroundColor: extTheme.accentOption.token }}
              aria-hidden="true"
            />
            <span className="truncate">{extTheme.accentOption.label}</span>
          </span>
        </button>

        <button
          type="button"
          data-testid="overview-item-density"
          aria-label={`界面密度：${extTheme.densityLabel}，点击跳转到界面密度设置`}
          onClick={() =>
            jumpToTarget(
              "general",
              "settings-density-row",
              "已定位到界面密度设置",
              extTheme.setDensity ? `[data-testid="settings-density-option-${extTheme.density}"]` : undefined,
            )
          }
          className="group flex min-h-14 min-w-0 flex-col justify-center gap-0.5 px-3 py-2.5 text-left transition-colors hover:bg-muted/50"
        >
          <span className="text-xs text-muted-foreground">密度</span>
          <span className="truncate text-sm font-medium text-foreground">{extTheme.densityLabel}</span>
        </button>

        <button
          type="button"
          data-testid="overview-item-sources"
          aria-label={`数据源：账单 ${ledgerHealthyCount}/${connectedLedgerRows.length} 正常，资产估值 ${valuationHealthyCount}/${valuationRows.length} 有效，点击跳转到数据来源`}
          onClick={() =>
            jumpToTarget(
              "general",
              "settings-sources",
              "已定位到数据来源状态摘要",
              '[data-testid="toggle-sources-full"]',
            )
          }
          className="group flex min-h-14 min-w-0 flex-col justify-center gap-0.5 px-3 py-2.5 text-left transition-colors hover:bg-muted/50"
        >
          <span className="text-xs text-muted-foreground">数据源</span>
          <span className="num flex items-center gap-1.5 truncate text-sm font-medium text-foreground">
            <span>
              {ledgerHealthyCount}/{connectedLedgerRows.length} 正常
            </span>
            {ledgerStaleRows.length > 0 && (
              <span className="text-xs font-medium text-warning">· {ledgerStaleRows.length} 滞后</span>
            )}
          </span>
        </button>

        <button
          type="button"
          data-testid="overview-item-backup"
          aria-label={`上次备份：${lastBackupSummary.text}${lastBackupSummary.sub ? `（${lastBackupSummary.sub}）` : ""}，点击跳转到备份与恢复`}
          onClick={() =>
            jumpToTarget(
              "data",
              "settings-backup",
              "已切换到数据分区并定位到备份与恢复",
              '[data-testid="backup-integrity-btn"]',
            )
          }
          className="group col-span-2 flex min-h-14 min-w-0 flex-col justify-center gap-0.5 px-3 py-2.5 text-left transition-colors hover:bg-muted/50 sm:col-span-1"
        >
          <span className="text-xs text-muted-foreground">上次备份</span>
          <span className="num flex items-center gap-1.5 truncate text-sm font-medium text-foreground">
            <span className="truncate">{lastBackupSummary.text}</span>
            {lastBackupSummary.sub && (
              <span className="shrink-0 text-xs font-normal text-muted-foreground">
                {lastBackupSummary.sub}
              </span>
            )}
          </span>
        </button>
      </nav>

      {/* 2. 三分区顶部 Tab 栏（常用 / 数据 / 高级）+ 数据截至时间戳 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border">
        <div
          role="tablist"
          aria-label="设置分区"
          data-testid="settings-tablist"
          className="-mb-px flex items-center gap-1"
        >
          {SETTINGS_TABS.map((tab, idx) => {
            const active = activeTab === tab.id;
            const showAttentionDot = tab.id === "general" && totalAttentionCount > 0;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[tab.id] = el;
                }}
                type="button"
                role="tab"
                id={`settings-tab-${tab.id}`}
                aria-selected={active}
                aria-controls={`settings-panel-${tab.id}`}
                tabIndex={active ? 0 : -1}
                aria-label={`${tab.label}（${tab.hint}${showAttentionDot ? `，有 ${totalAttentionCount} 项来源需关注` : ""}）`}
                data-testid={`settings-tab-${tab.id}`}
                onClick={() => switchTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className={cn(
                  "relative inline-flex min-h-10 items-center gap-2 border-b-2 px-3.5 first:pl-0 text-sm transition-colors",
                  active
                    ? "border-ring font-semibold text-foreground"
                    : "border-transparent font-medium text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
                {showAttentionDot && (
                  <span
                    className="inline-block size-1.5 rounded-full bg-warning"
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </div>
        <span className="num pb-2 text-xs text-muted-foreground" data-testid="settings-asof">
          数据截至 {mmdd(asOf)} {timeHM(asOf)}
        </span>
      </div>

      {/* 3. 分区内容面板 */}
      {activeTab === "general" && (
        <div
          role="tabpanel"
          id="settings-panel-general"
          aria-labelledby="settings-tab-general"
          data-testid="settings-panel-general"
          className="flex flex-col divide-y divide-border"
        >
          {/* 常用 · 1：同步（登录 / 注册 / 忘记密码与多设备状态） */}
          <div id="settings-sync-anchor" className="scroll-mt-28 max-md:scroll-mt-24">
            <SyncSection
              asOf={asOf}
              openProxySignal={openProxySignal}
              onAnnounce={setLiveAnnouncement}
            />
          </div>

          {/* 常用 · 2：外观 */}
          <div id="settings-appearance-anchor" className="scroll-mt-28 pt-6 max-md:scroll-mt-24">
            <AppearanceSection onAnnounce={setLiveAnnouncement} />
          </div>

          {/* 常用 · 2.5：宽屏工作区布局与跨平台快捷键录制 */}
          <div id="settings-keymap-anchor" className="scroll-mt-28 max-md:scroll-mt-24">
            <KeymapSection onAnnounce={setLiveAnnouncement} />
          </div>

          {/* 常用 · 3：账户管理（新增 / 编辑 / 停用 + 消费分析下钻） */}
          <div id="settings-accounts-anchor" className="scroll-mt-28 max-md:scroll-mt-24">
            <AccountsSection onAnnounce={setLiveAnnouncement} onSelectAccount={onOpenLedgerForAccount} />
          </div>

          {/* 常用 · 4：汇率快照（多币种折算参考） */}
          <div id="settings-fx-anchor" className="scroll-mt-28 max-md:scroll-mt-24">
            <FxSnapshotsSection asOf={asOf} onAnnounce={setLiveAnnouncement} />
          </div>

          {/* 常用 · 5：数据来源状态摘要（异常项置顶直达下钻 + 按需展开完整清单） */}
          <section id="settings-sources" className="scroll-mt-28 pt-6 max-md:scroll-mt-24" data-testid="settings-sources-summary">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-4">
              <div className="flex flex-col gap-0.5">
                <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
                  <Database className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  数据来源状态
                </h2>
                <p className="text-xs text-muted-foreground">
                  按账单覆盖与资产估值新鲜度核查；滞后或过期项可直接点按查明细
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={refresh}
                  data-testid="sources-refresh-btn"
                  className="max-md:h-9"
                >
                  <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  刷新
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-expanded={sourcesExpanded}
                  aria-controls="settings-sources-full"
                  className="max-md:h-9"
                  data-testid="toggle-sources-full"
                  onClick={() => {
                    const next = !sourcesExpanded;
                    setSourcesExpanded(next);
                    setLiveAnnouncement(
                      next
                        ? `已展开全部 ${totalSourceItems} 项数据来源与资产估值明细`
                        : "已收起数据来源完整明细，仅保留状态摘要",
                    );
                  }}
                >
                  {sourcesExpanded ? "收起全部明细" : `查看全部（${totalSourceItems} 项）`}
                  <ChevronDown
                    className={cn("size-3.5 transition-transform duration-150", sourcesExpanded && "rotate-180")}
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </Button>
              </div>
            </div>

            {/* 三格紧凑健康计数条 */}
            <div className="grid grid-cols-1 divide-y divide-border rounded-lg border border-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
              <div className="flex flex-col gap-0.5 px-3.5 py-2.5">
                <span className="text-xs text-muted-foreground">{SOURCE_GROUPS.ledger}</span>
                <span className="num text-sm font-medium text-foreground">
                  {ledgerHealthyCount}/{connectedLedgerRows.length} 正常
                  {ledgerStaleRows.length > 0 && (
                    <span className="ml-1.5 text-xs text-warning">· {ledgerStaleRows.length} 滞后</span>
                  )}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 px-3.5 py-2.5">
                <span className="text-xs text-muted-foreground">{SOURCE_GROUPS.valuation}</span>
                <span className="num text-sm font-medium text-foreground">
                  {valuationRows.length > 0 ? `${valuationHealthyCount}/${valuationRows.length} 有效` : "—"}
                  {valuationStaleRows.length > 0 && (
                    <span className="ml-1.5 text-xs text-warning">· {valuationStaleRows.length} 过期</span>
                  )}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 px-3.5 py-2.5">
                <span className="text-xs text-muted-foreground">负债接入</span>
                <span className="num text-sm font-medium text-foreground">
                  {liabilityRows.length > 0
                    ? `${liabilityRows.length - liabilityUnlinkedCount}/${liabilityRows.length} 已接入`
                    : "—"}
                  {liabilityUnlinkedCount > 0 && (
                    <span className="ml-1.5 text-xs text-warning">· {liabilityUnlinkedCount} 未接入</span>
                  )}
                </span>
              </div>
            </div>

            {/* 未展开完整清单时，直接置顶可点下钻的异常项 */}
            {!sourcesExpanded && (
              <div className="mt-3">
                {totalAttentionCount > 0 ? (
                  <ul className="divide-y divide-border border-t border-border" data-testid="sources-attention-list">
                    {ledgerStaleRows.map((row) => {
                      const gap = row.coverage?.gap_days ?? 0;
                      const endText = row.coverage?.end ? mmdd(row.coverage.end) : "—";
                      return (
                        <li key={row.key}>
                          <button
                            type="button"
                            onClick={() => openSourceDetail(sourceById.get(row.key) ?? null, row)}
                            data-testid={`attention-source-${row.key}`}
                            className="-mx-2 flex min-h-11 w-[calc(100%+1rem)] items-center justify-between gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-muted/50"
                          >
                            <span className="flex min-w-0 items-center gap-2.5">
                              <AlertTriangle className="size-4 shrink-0 text-warning" strokeWidth={1.75} aria-hidden="true" />
                              <span className="flex min-w-0 flex-col">
                                <span className="truncate text-sm font-medium text-foreground">{row.name}</span>
                                <span className="num text-xs text-muted-foreground">
                                  {SOURCE_GROUPS.ledger} · 覆盖到 {endText}
                                  <span className="ml-1 font-medium text-warning">（缺 {gap} 天）</span>
                                </span>
                              </span>
                            </span>
                            <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                              查明细
                              <ChevronRight className="size-3.5" aria-hidden="true" />
                            </span>
                          </button>
                        </li>
                      );
                    })}
                    {valuationStaleRows.map((row) => {
                      const overdue =
                        row.age_days != null && row.threshold_days != null && row.age_days > row.threshold_days
                          ? Math.max(1, Math.round(row.age_days - row.threshold_days))
                          : 0;
                      return (
                        <li key={row.key}>
                          <button
                            type="button"
                            onClick={() => openValuationDetail(assetById.get(row.key) ?? null, row)}
                            data-testid={`attention-valuation-${row.key}`}
                            className="-mx-2 flex min-h-11 w-[calc(100%+1rem)] items-center justify-between gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-muted/50"
                          >
                            <span className="flex min-w-0 items-center gap-2.5">
                              <AlertTriangle className="size-4 shrink-0 text-warning" strokeWidth={1.75} aria-hidden="true" />
                              <span className="flex min-w-0 flex-col">
                                <span className="truncate text-sm font-medium text-foreground">{row.name}</span>
                                <span className="num text-xs text-muted-foreground">
                                  {SOURCE_GROUPS.valuation} · 估值于 {row.last_at ? mmdd(row.last_at) : "—"}
                                  <span className="ml-1 font-medium text-warning">
                                    （超阈值 {overdue} 天）
                                  </span>
                                </span>
                              </span>
                            </span>
                            <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                              查明细
                              <ChevronRight className="size-3.5" aria-hidden="true" />
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    已连接的账单来源与资产估值均在有效期内，无滞后或过期项。
                  </p>
                )}
              </div>
            )}

            {/* 按需展开完整来源清单（复用 SourcesSection，去外框去重标题） */}
            {sourcesExpanded && (
              <div
                id="settings-sources-full"
                data-testid="settings-sources-full"
                className={cn("mt-4 border-t border-border pt-4", FLAT_SECTION_CLS, HIDE_CARD_HEADER_CLS)}
              >
                <SourcesSection
                  sources={d.source_coverage.sources}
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
        </div>
      )}

      {activeTab === "data" && (
        <div
          role="tabpanel"
          id="settings-panel-data"
          aria-labelledby="settings-tab-data"
          data-testid="settings-panel-data"
          className="flex flex-col divide-y divide-border"
        >
          <DemoDatasetSetting switchRef={switchRef} />
          <div id="settings-export" className={cn("scroll-mt-28 py-6 max-md:scroll-mt-24", FLAT_SECTION_CLS)} data-testid="settings-data-export">
            {!exportOpen ? (
              <Button type="button" size="sm" variant="outline" onClick={() => setExportOpen(true)}>
                <FileDown aria-hidden="true" />准备导出账本
              </Button>
            ) : entries.error ? (
              <EmptyState
                variant="sync_failed"
                layout="banner"
                title="账目读取失败"
                description="导出账本需要读取本地账目行；为避免误导，不显示上一次的结果。"
                onAction={entries.reload}
              />
            ) : entries.data ? (
              <ExportSection
                rows={rows}
                asOf={asOf}
                categories={d.categories}
                sources={d.source_coverage.sources}
                dataset={info?.dataset}
              />
            ) : (
              <Skeleton className="h-64 w-full" />
            )}
          </div>

          <section className="flex flex-wrap items-center justify-between gap-3 py-6" aria-labelledby="settings-gallery-heading">
            <h2 id="settings-gallery-heading" className="text-sm font-semibold">离线财务长图画廊（10 视图）</h2>
            <Button type="button" size="sm" variant="outline" data-testid="open-render-gallery-btn" onClick={() => setGalleryOpen(true)}>
              打开画廊
            </Button>
            <RenderGalleryDialog open={galleryOpen} onOpenChange={setGalleryOpen} />
          </section>

          <div id="settings-backup" className={cn("scroll-mt-28 py-6 max-md:scroll-mt-24", FLAT_SECTION_CLS)} data-testid="settings-data-backup">
            <BackupSection
              dataset={info?.dataset}
              backups={backups}
              onRestored={() => {
                setLiveAnnouncement("已从快照恢复数据库，正在重新读取全部页面数据");
                void refreshWorkspace();
              }}
            />
          </div>
          <div id="settings-annual-review-anchor" className={cn("min-w-0 scroll-mt-28 pt-6 max-md:scroll-mt-24", FLAT_SECTION_CLS)}>
            <AnnualReviewPanel version={version} />
          </div>
        </div>
      )}

      {activeTab === "advanced" && (
        <div
          role="tabpanel"
          id="settings-panel-advanced"
          aria-labelledby="settings-tab-advanced"
          data-testid="settings-panel-advanced"
          className="flex flex-col gap-2"
        >
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <SlidersHorizontal className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            以下为低频规则、核算口径与审计轨迹，默认收起以减少界面噪音；点按任意一项按需展开。
          </p>

          <div className="divide-y divide-border border-t border-border">
            {/* 高级 · 0A：可选 AI 解析增强配置（默认关闭，零静默联网） */}
            <div className="py-3">
              <AIProviderSection />
            </div>

            {/* 高级 · 0：Agent 授权与密钥安全控制台 */}
            <div id="settings-agent-auth-anchor" className="scroll-mt-28 max-md:scroll-mt-24">
              <AgentAccessSection onAnnounce={setLiveAnnouncement} />
            </div>

            {/* 高级 · 1：归类规则与覆盖（默认折叠） */}
            <section id="settings-rules" className="scroll-mt-28 py-2 max-md:scroll-mt-24" data-testid="advanced-rules-section">
              <h2 className="m-0">
                <button
                  type="button"
                  aria-expanded={rulesExpanded}
                  aria-controls="settings-rules-panel"
                  data-testid="toggle-rules-section"
                  onClick={() => {
                    const next = !rulesExpanded;
                    setRulesExpanded(next);
                    setLiveAnnouncement(
                      next
                        ? `已展开归类规则与分类覆盖，共 ${derivedRules.rules.length} 条已生效规则`
                        : "归类规则已收起",
                    );
                  }}
                  className="-mx-2 flex min-h-12 w-[calc(100%+1rem)] items-center justify-between gap-4 rounded-md px-2 py-2.5 text-left transition-colors hover:bg-muted/50"
                >
                  <span className="flex min-w-0 flex-1 items-start gap-2.5">
                    <Tags className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-sm font-semibold text-foreground">
                        {rulesExpanded ? "归类规则与本月覆盖" : "归类规则 · 点此展开"}
                      </span>
                      <span className="num truncate text-xs font-normal text-muted-foreground max-md:line-clamp-2 max-md:whitespace-normal">
                        {entries.loading ? "正在读取归类规则…" : entries.error
                          ? "账目读取失败，展开后可重试加载规则"
                          : `已生效 ${derivedRules.rules.length} 条 · 本月已归类 ${categorizedPct} · 未归类 ${money(catUncMinor)}${derivedRules.unresolved.length > 0 ? ` · ${derivedRules.unresolved.length} 项待手动` : ""}`}
                      </span>
                    </span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground">
                    {rulesExpanded ? "收起" : entries.data ? `展开（${derivedRules.rules.length} 条）` : "展开"}
                    <ChevronDown
                      className={cn("size-4 transition-transform duration-150", rulesExpanded && "rotate-180")}
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  </span>
                </button>
              </h2>

              {rulesExpanded && (
                <div
                  id="settings-rules-panel"
                  data-testid="rules-expanded-panel"
                  className="mt-2 flex flex-col gap-6 border-t border-border pt-4"
                >
                  <div className={cn(FLAT_SECTION_CLS, "[&_.border-card]:border-background")}>
                    <CoverageSection categories={d.categories} />
                  </div>
                  <div className={cn("border-t border-border pt-4", FLAT_SECTION_CLS, HIDE_CARD_HEADER_CLS)}>
                    {entries.error ? (
                      <EmptyState
                        variant="sync_failed"
                        layout="banner"
                        title="账目读取失败"
                        description="归类规则与确认历史需要账目行；为避免误导，不显示上一次的结果。"
                        onAction={entries.reload}
                      />
                    ) : entries.loading && !entries.data ? (
                      <Skeleton className="h-64 w-full" />
                    ) : (
                      <RulesSection rows={rows} categories={d.categories} onDataChanged={refresh} />
                    )}
                  </div>
                </div>
              )}
            </section>

            {/* 高级 · 2：口径六条（默认折叠，展开为紧凑列表） */}
            <div id="settings-policy-anchor" className="scroll-mt-28 max-md:scroll-mt-24">
              <PolicySection d={d} asOf={asOf} />
            </div>

            {/* 高级 · 3：确认历史（沿用 HistorySection 默认折叠态并去外框融入） */}
            <div
              id="settings-history"
              data-testid="advanced-history-section"
              className={cn("scroll-mt-28 py-4 max-md:scroll-mt-24", FLAT_SECTION_CLS, "[&_.ring-card]:ring-background")}
            >
              {entries.error ? (
                <EmptyState
                  variant="sync_failed"
                  layout="banner"
                  title="确认历史暂时不可用"
                  description="账目行读取失败；请重试后再查看同步与确认记录。"
                  onAction={entries.reload}
                />
              ) : entries.data ? (
                <HistorySection
                  rows={rows}
                  sources={d.source_coverage.sources}
                  comparison={d.comparison}
                />
              ) : (
                <Skeleton className="h-20 w-full" />
              )}
            </div>

            {/* 高级 · 4：运行日志与脱敏诊断导出（默认折叠） */}
            <div id="settings-diagnostics-anchor" className="scroll-mt-28 max-md:scroll-mt-24">
              <DiagnosticsSection onAnnounce={setLiveAnnouncement} />
            </div>
          </div>

          {/* 快捷入口提示：数据区备份 */}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <Archive className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              导出账本或核验本地 SQLite 快照，请前往「数据」分区。
            </span>
            <button
              type="button"
              onClick={() => switchTab("data", "已切换到数据分区")}
              className="rounded-sm text-xs font-medium text-[var(--series-accent)] hover:underline max-md:-ml-1.5 max-md:inline-flex max-md:min-h-9 max-md:items-center max-md:px-1.5"
            >
              前往数据分区
            </button>
          </div>
        </div>
      )}

      {/* 全局设置交互播报区 */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>

      <ChartDetailSheet
        open={drill != null}
        onClose={() => setDrill(null)}
        title={drill?.title ?? ""}
        subtitle={drill?.subtitle}
        evidence={drill?.evidence}
        actions={
          <div className="flex w-full items-center justify-between gap-2">
            <Button size="sm" variant="outline" onClick={refresh}>
              刷新来源
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDrill(null)}>
              关闭
            </Button>
          </div>
        }
      >
        {drill?.body ?? <p className="text-sm text-muted-foreground">无数据</p>}
      </ChartDetailSheet>
    </div>
  );
}

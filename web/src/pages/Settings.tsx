import { useState } from "react";
import { ChevronDown, Tags } from "@/lib/ink-icons";
import { FileDown } from "lucide-react";
import { Ledger, Store } from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import { readLedgerMatches, useLedgerRead } from "@/lib/ledger-page";
import { useTheme } from "@/lib/theme";
import { money, percent } from "@/lib/format";
import { sectionSuffix, SETTINGS_SECTIONS } from "@/lib/settings-navigation";
import { Skeleton } from "@/components/ui/skeleton";
import { AccountsSection } from "@/components/yunshu/account";
import { LoadError } from "@/components/yunshu/EmptyState";
import { AccountDataSettings } from "@/components/yunshu/settings/AccountDataSettings";
import { BackupSection } from "@/components/yunshu/settings/BackupSection";
import { AboutLicenseCard } from "@/components/yunshu/settings/AboutLicenseCard";
import { UpdateCenterCard } from "@/components/yunshu/settings/UpdateCenterCard";
import { DiagnosticsSection } from "@/components/yunshu/settings/DiagnosticsSection";
import { ExportSection } from "@/components/yunshu/settings/ExportSection";
import { FontSettingsCard } from "@/components/yunshu/settings/FontSettingsCard";
import { MotionStudioSection } from "@/components/yunshu/motion/MotionStudioSection";
import { CoverageSection, HistorySection } from "@/components/yunshu/settings/HistorySection";
import { KeymapSection } from "@/components/yunshu/settings/KeymapSection";
import { AppearanceSection, PolicySection } from "@/components/yunshu/settings/PolicySection";
import { ProfilesSection } from "@/components/yunshu/settings/ProfilesSection";
import { RulesSection } from "@/components/yunshu/settings/RulesSection";
import { ShortcutReferenceCard } from "@/components/yunshu/settings/ShortcutReferenceCard";
import {
  SettingsNavigation, SettingsTarget, useSettingsDisclosure, useSettingsLocation,
} from "@/components/yunshu/settings/SettingsNavigation";
import { SyncCenterSection } from "@/components/yunshu/sync/SyncCenterSection";
import "@/styles/settings.css";

export type { SettingsCategory } from "@/lib/settings-navigation";

export interface SettingsPageProps {
  onOpenLedgerForAccount?: (accountId: string, accountName: string) => void;
}

type AnnounceProps = { onAnnounce: (message: string) => void };

export default function SettingsPage({ onOpenLedgerForAccount }: SettingsPageProps = {}) {
  const { info, profileId } = useWorkspace();
  const profileKey = `${profileId}:${info?.dataset}`;
  const { target, panel } = useSettingsLocation(profileKey);
  const { category } = target;
  const [announcement, announce] = useState("");
  const suffix = sectionSuffix(category);
  const current = SETTINGS_SECTIONS.find(({ id }) => id === category)!;

  return (
    <div className="settings-page" data-testid="settings-page">
      <SettingsNavigation active={category} />
      <SettingsTarget.Provider value={target}>
        <div
          key={`${profileKey}:${category}`}
          ref={panel}
          role="tabpanel"
          id={`settings-panel-${suffix}`}
          aria-labelledby={`settings-tab-${suffix}`}
          data-testid={`settings-panel-${suffix}`}
          className="settings-panel"
        >
          <h2 className="settings-title">{current.label}</h2>
          {category === "appearance" && <AppearanceSettings onAnnounce={announce} />}
          {category === "profiles" && <ProfilesSection onAnnounce={announce} />}
          {category === "sync" && (info
            ? <SyncCenterSection onAnnounce={announce} />
            : <Skeleton className="h-28 w-full rounded-xl" />)}
          {category === "keymap" && (
            <>
              <KeymapSection onAnnounce={announce} />
              <ShortcutReferenceCard />
            </>
          )}
          {category === "accounts" && (
            <>
              <AccountsSection onAnnounce={announce} onSelectAccount={onOpenLedgerForAccount} />
              <AccountDataSettings onAnnounce={announce} />
            </>
          )}
          {category === "data" && <DataSettings onAnnounce={announce} />}
          {category === "advanced" && (
            <>
              <RulesAndHistory />
              <div id="settings-diagnostics-anchor" className="settings-section">
                <DiagnosticsSection onAnnounce={announce} />
              </div>
            </>
          )}
        </div>
      </SettingsTarget.Provider>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>
    </div>
  );
}

function AppearanceSettings({ onAnnounce }: AnnounceProps) {
  const theme = useTheme();
  return (
    <>
      <AppearanceSection onAnnounce={onAnnounce} motionPreview={<MotionStudioSection />} />
      <FontSettingsCard value={theme.fontFamily} onChange={theme.setFontFamily} className="settings-section" />
    </>
  );
}

function DataSettings({ onAnnounce }: AnnounceProps) {
  const { info, version, refresh } = useWorkspace();
  const backups = useGo(() => Store.listBackups(), [info?.dataset, version]);
  const [exportOpen, setExportOpen] = useSettingsDisclosure("settings-export");
  return (
    <>
      <BackupSection
        dataset={info?.dataset}
        backups={backups}
        onRestored={() => {
          onAnnounce("账本已恢复，正在刷新数据");
          void refresh();
        }}
      >
        <div id="settings-export" data-testid="settings-data-export">
          <button
            type="button"
            className="settings-action"
            aria-expanded={exportOpen}
            aria-controls="settings-export-options"
            onClick={() => setExportOpen(!exportOpen)}
          >
            <FileDown size={19} aria-hidden />
            <span>导出账本</span>
            <span className="settings-action-hint">CSV、JSON 或 Markdown</span>
            <ChevronDown size={17} aria-hidden />
          </button>
          {exportOpen && <div id="settings-export-options"><LedgerExport /></div>}
        </div>
      </BackupSection>
      <UpdateCenterCard />
      <details className="settings-about">
        <summary>关于云枢与开源许可<ChevronDown size={17} aria-hidden /></summary>
        <AboutLicenseCard />
      </details>
    </>
  );
}

/** 只有用户展开导出选项才分页读取完整流水。备份、版本与其他偏好无需等待。 */
function LedgerExport() {
  const { info, scopeKey, version } = useWorkspace();
  const today = useGo(() => Ledger.today(), [version]);
  const cutoff = today.data?.meta.as_of;
  const entries = useLedgerRead(
    cutoff ? JSON.stringify([scopeKey, "export", version, cutoff]) : null,
    async (signal) => {
      const pages = await Promise.all(
        ["confirmed", "pending"].map((status) => readLedgerMatches({ status, as_of: cutoff }, signal)),
      );
      return pages.flat();
    },
  );
  if (today.error) return <LoadError error={today.error} onRetry={today.reload} />;
  if (entries.error) return <LoadError error={entries.error} onRetry={entries.reload} />;
  if (!today.data || !entries.data) return <Skeleton className="h-28 w-full rounded-xl" />;
  const { data, meta } = today.data;
  return (
    <ExportSection rows={entries.data} asOf={meta.as_of} categories={data.categories}
      sources={data.source_coverage.sources} dataset={info?.dataset} />
  );
}

function RulesAndHistory() {
  const { scopeKey, version } = useWorkspace();
  const [expanded, setExpanded] = useSettingsDisclosure("settings-rules");
  const today = useGo(() => Ledger.today(), [version]);
  const cutoff = today.data?.meta.as_of;
  const entries = useLedgerRead(
    cutoff ? JSON.stringify([scopeKey, "advanced", version, cutoff]) : null,
    async (signal) => {
      const page = await Ledger.queryEntriesPage({ page_size: 200, as_of: cutoff });
      signal.throwIfAborted();
      return page.rows;
    },
  );

  if (today.error) return <LoadError error={today.error} onRetry={today.reload} />;
  if (!today.data) return <Skeleton className="h-28 w-full rounded-xl" />;
  const { data, meta } = today.data;
  const total = data.categories.reduce((sum, c) => sum + c.amount_minor, 0);
  const pending = data.categories.find((c) => c.category_id === "uncategorized")?.amount_minor ?? 0;
  const fallback = entries.error
    ? <LoadError error={entries.error} onRetry={entries.reload} />
    : <Skeleton className="h-20 w-full rounded-xl" />;

  return (
    <>
      <section id="settings-rules" className="settings-section" data-testid="advanced-rules-section">
        <h3>
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls="settings-rules-panel"
            data-testid="toggle-rules-section"
            onClick={() => setExpanded(!expanded)}
            className="settings-disclosure"
          >
            <Tags size={18} aria-hidden />
            <span>
              <strong>归类规则</strong>
              <small className="num">
                {total > 0 ? `本月已归类 ${percent((total - pending) / total, 1)} · 未归类 ${money(pending)}` : "本月暂无已确认支出"}
              </small>
            </span>
            <ChevronDown size={17} aria-hidden />
          </button>
        </h3>
        {expanded && (
          <div id="settings-rules-panel" data-testid="rules-expanded-panel" className="mt-5 flex flex-col gap-5">
            <CoverageSection categories={data.categories} />
            {entries.data ? (
              <RulesSection rows={entries.data} categories={data.categories} onDataChanged={() => {
                today.reload();
                entries.reload();
              }} />
            ) : fallback}
          </div>
        )}
      </section>
      <div id="settings-policy-anchor" className="settings-section">
        <PolicySection d={data} asOf={meta.as_of} />
      </div>
      <div id="settings-history" className="settings-section" data-testid="advanced-history-section">
        {entries.data
          ? <HistorySection rows={entries.data} sources={data.source_coverage.sources} comparison={data.comparison} />
          : fallback}
      </div>
    </>
  );
}

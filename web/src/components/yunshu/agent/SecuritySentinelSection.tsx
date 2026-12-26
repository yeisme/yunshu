import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCw, ShieldCheck, SlidersHorizontal, AlertTriangle, Globe, ShieldAlert } from "@/lib/ink-icons";
import { Fingerprint, ShieldOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Section } from "@/components/yunshu/Section";
import { Notice, Panel, SubNav, type NoticeTone, type SubNavOption } from "@/components/yunshu/kit";
import { EVENT_SECURITY_ALERT, getRpcAccessToken, getRpcBaseUrl } from "@/lib/go-rpc";
import {
  beginPasskeyStepUp,
  formatNetworkZoneLabel,
  getPasskeyAssertion,
  getSecurityStatus,
  listSecurityEvents,
  listSecurityPolicies,
  triggerEmergencyFreeze,
  updateSecurityPolicy,
  type EmergencyFreezeResponse,
  type NetworkZone,
  type PasskeyAssertionPayload,
  type RemoteClientOptions,
  type SecurityEvent,
  type SecurityEventSeverity,
  type SecurityPolicy,
  type SecurityStatusResponse,
} from "@/lib/remote-auth";
import { cn } from "@/lib/utils";

const ALL_NETWORK_ZONES: readonly { id: NetworkZone; label: string }[] = [
  { id: "loopback", label: "本机" },
  { id: "lan", label: "局域网" },
  { id: "tailscale", label: "Tailscale" },
  { id: "public", label: "公网" },
] as const;

const SEVERITY_FILTER_OPTIONS: readonly SubNavOption<"all" | SecurityEventSeverity>[] = [
  { value: "all", label: "全部", testId: "sentinel-sev-all" },
  { value: "critical", label: "严重", testId: "sentinel-sev-critical" },
  { value: "warning", label: "警告", testId: "sentinel-sev-warning" },
  { value: "info", label: "提示", testId: "sentinel-sev-info" },
] as const;

export function sanitizeSentinelText(raw: string): string {
  return raw.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "");
}

export function resolveSecurityPosture(status: SecurityStatusResponse | null): {
  tone: NoticeTone;
  title: string;
  points: string[];
} {
  if (!status) {
    return {
      tone: "neutral",
      title: "安全哨兵待连接远程中枢",
      points: ["配对或启动宿主机后可配置网段与配额边界"],
    };
  }
  const points = [
    `在线 Agent ${status.online_agents}`,
    `活跃会话 ${status.active_sessions}`,
    `待审 ${status.pending_approvals}`,
  ];
  if (status.kill_switch) {
    return {
      tone: "negative",
      title: "紧急冻结总闸已触发，外部 Agent 通道全部阻断",
      points,
    };
  }
  if (status.tripped_keys > 0 || status.recent_alerts_24h > 0) {
    return {
      tone: "warning",
      title: `安全哨兵捕获 ${status.recent_alerts_24h} 条近 24h 告警 · ${status.tripped_keys} 把密钥已自动熔断`,
      points,
    };
  }
  return {
    tone: "positive",
    title: "安全哨兵运行正常，所有远端主体处于网段与配额边界内",
    points,
  };
}

function severityBadge(sev: SecurityEventSeverity): { label: string; className: string } {
  switch (sev) {
    case "critical":
      return { label: "严重", className: "border-negative/35 bg-negative-bg text-negative" };
    case "warning":
      return { label: "警告", className: "border-warning/35 bg-warning-bg text-warning" };
    default:
      return { label: "提示", className: "border-info/35 bg-info-bg text-info-text" };
  }
}

function formatShortTime(iso?: string): string {
  if (!iso) return "—";
  const dt = new Date(iso);
  if (!Number.isFinite(dt.getTime())) return iso.slice(0, 16).replace("T", " ");
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

export interface SecuritySentinelSectionProps {
  hubBaseUrl?: string;
  readOnly?: boolean;
  /** Optional subject labels map (e.g. key_id -> key.name). */
  subjectLabels?: Readonly<Record<string, string>>;
  initialStatus?: SecurityStatusResponse | null;
  initialPolicies?: readonly SecurityPolicy[];
  initialEvents?: readonly SecurityEvent[];
  initialFreezeArmed?: boolean;
  disableAutoLoad?: boolean;
  onRequestPasskeyStepUp?: () => Promise<PasskeyAssertionPayload>;
  onFrozen?: (res: EmergencyFreezeResponse) => void;
  onAnnounce?: (msg: string) => void;
  className?: string;
}

/**
 * UI-SYSTEM-V3 安静台面：「安全哨兵与紧急冻结总闸」。
 * 仅使用 Section / Panel / Notice / SubNav 与墨染行，克制呈现网段边界、每日配额、安全告警与两步紧急总闸。
 */
export function SecuritySentinelSection({
  hubBaseUrl,
  readOnly = false,
  subjectLabels,
  initialStatus = null,
  initialPolicies,
  initialEvents,
  initialFreezeArmed = false,
  disableAutoLoad = false,
  onRequestPasskeyStepUp,
  onFrozen,
  onAnnounce,
  className,
}: SecuritySentinelSectionProps) {
  const [status, setStatus] = useState<SecurityStatusResponse | null>(initialStatus);
  const [policies, setPolicies] = useState<SecurityPolicy[]>(() => [...(initialPolicies ?? [])]);
  const [events, setEvents] = useState<SecurityEvent[]>(() => [...(initialEvents ?? [])]);
  const [loading, setLoading] = useState(!disableAutoLoad && initialStatus === null);
  const [unavailableHint, setUnavailableHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Selected subject policy editor
  const [selectedSubject, setSelectedSubject] = useState<string>(
    () => initialPolicies?.[0]?.subject_id ?? "global",
  );
  const activePolicy = useMemo(
    () => policies.find((p) => p.subject_id === selectedSubject) ?? policies[0] ?? null,
    [policies, selectedSubject],
  );
  const [dailyQuotaInput, setDailyQuotaInput] = useState(() =>
    String(activePolicy?.daily_quota ?? 500),
  );
  const [rpmLimitInput, setRpmLimitInput] = useState(() =>
    String(activePolicy?.rpm_limit ?? 30),
  );
  const [autoTripInput, setAutoTripInput] = useState(() =>
    String(activePolicy?.auto_trip_failures ?? 5),
  );
  const [allowedZones, setAllowedZones] = useState<NetworkZone[]>(
    () => activePolicy?.allowed_zones ?? ["loopback", "lan", "tailscale"],
  );
  const [requirePasskeyCLevel, setRequirePasskeyCLevel] = useState<boolean>(
    () => Boolean(activePolicy?.require_passkey_for_c_level),
  );
  const [savingPolicy, setSavingPolicy] = useState(false);

  // Severity filter for events
  const [severityFilter, setSeverityFilter] = useState<"all" | SecurityEventSeverity>("all");

  // Sober two-step emergency freeze
  const [freezeArmed, setFreezeArmed] = useState(initialFreezeArmed);
  const [freezeReason, setFreezeReason] = useState("");
  const [revokeOtherSess, setRevokeOtherSess] = useState(true);
  const [pauseGuests, setPauseGuests] = useState(true);
  const [pauseIngress, setPauseIngress] = useState(true);
  const [freezing, setFreezing] = useState(false);
  const [freezeResult, setFreezeResult] = useState<EmergencyFreezeResponse | null>(null);

  const clientOpts = useCallback(
    (): RemoteClientOptions => ({
      baseUrl: hubBaseUrl ?? getRpcBaseUrl(),
      accessToken: getRpcAccessToken(),
    }),
    [hubBaseUrl],
  );

  const syncFormFromPolicy = useCallback((policy: SecurityPolicy | null) => {
    if (!policy) return;
    setDailyQuotaInput(String(policy.daily_quota ?? 0));
    setRpmLimitInput(String(policy.rpm_limit ?? 0));
    setAutoTripInput(String(policy.auto_trip_failures ?? 5));
    setAllowedZones(policy.allowed_zones?.length ? [...policy.allowed_zones] : ["loopback"]);
    setRequirePasskeyCLevel(Boolean(policy.require_passkey_for_c_level));
  }, []);

  useEffect(() => {
    syncFormFromPolicy(activePolicy);
  }, [activePolicy, syncFormFromPolicy]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    setUnavailableHint(null);
    const opts = clientOpts();
    try {
      const [statusRes, policiesRes, eventsRes] = await Promise.allSettled([
        getSecurityStatus(opts),
        listSecurityPolicies(opts),
        listSecurityEvents(opts, { limit: 50 }),
      ]);
      const allFailed =
        statusRes.status === "rejected" &&
        policiesRes.status === "rejected" &&
        eventsRes.status === "rejected";
      if (allFailed) {
        setUnavailableHint("当前未连接远程中枢，启动宿主机或配对远程 Hub 后可实时管理安全哨兵策略。");
        return;
      }
      if (statusRes.status === "fulfilled") setStatus(statusRes.value);
      if (policiesRes.status === "fulfilled") {
        const list = policiesRes.value.policies ?? [];
        setPolicies(list);
        if (list.length > 0 && !list.some((p) => p.subject_id === selectedSubject)) {
          setSelectedSubject(list[0]!.subject_id);
        }
      }
      if (eventsRes.status === "fulfilled") setEvents(eventsRes.value.events ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [clientOpts, selectedSubject]);

  useEffect(() => {
    if (disableAutoLoad) return;
    void loadAll();
  }, [disableAutoLoad, loadAll]);

  useEffect(() => {
    if (disableAutoLoad || typeof window === "undefined") return;
    const onAlert = () => {
      void loadAll();
    };
    window.addEventListener(EVENT_SECURITY_ALERT, onAlert);
    return () => window.removeEventListener(EVENT_SECURITY_ALERT, onAlert);
  }, [disableAutoLoad, loadAll]);

  const toggleZone = (zone: NetworkZone) => {
    setAllowedZones((prev) => {
      const exists = prev.includes(zone);
      const next = exists ? prev.filter((z) => z !== zone) : [...prev, zone];
      return next.length > 0 ? next : prev;
    });
  };

  const handleSavePolicy = async (resetTrip = false) => {
    if (readOnly || savingPolicy) return;
    const dailyQuota = Math.max(0, Number.parseInt(dailyQuotaInput || "0", 10) || 0);
    const rpmLimit = Math.max(0, Number.parseInt(rpmLimitInput || "0", 10) || 0);
    const autoTrip = Math.max(0, Number.parseInt(autoTripInput || "0", 10) || 0);
    const subjectParam =
      selectedSubject && selectedSubject !== "global" ? selectedSubject : undefined;

    setSavingPolicy(true);
    setError(null);
    try {
      const saved = await updateSecurityPolicy(clientOpts(), subjectParam, {
        daily_quota: dailyQuota,
        rpm_limit: rpmLimit,
        auto_trip_failures: autoTrip,
        allowed_zones: allowedZones,
        require_passkey_for_c_level: requirePasskeyCLevel,
        reset_trip: resetTrip || undefined,
      });
      setPolicies((prev) => {
        const idx = prev.findIndex((p) => p.subject_id === saved.subject_id);
        if (idx >= 0) return prev.map((p, i) => (i === idx ? saved : p));
        return [...prev, saved];
      });
      onAnnounce?.(resetTrip ? "已解除单密钥熔断并保存策略" : "安全哨兵策略已保存");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleExecuteEmergencyFreeze = async () => {
    if (readOnly || freezing) return;
    setFreezing(true);
    setError(null);
    try {
      let passkeyAssertion: PasskeyAssertionPayload | undefined;
      if (status?.require_passkey_for_c_level) {
        if (onRequestPasskeyStepUp) {
          passkeyAssertion = await onRequestPasskeyStepUp();
        } else {
          const begin = await beginPasskeyStepUp(clientOpts());
          passkeyAssertion = await getPasskeyAssertion(begin.publicKey);
        }
      }
      const res = await triggerEmergencyFreeze(clientOpts(), {
        reason: freezeReason.trim() || "Owner 手动触发紧急冻结总闸",
        passkey_assertion: passkeyAssertion,
        revoke_other_sessions: revokeOtherSess,
        pause_guest_passes: pauseGuests,
        pause_ingress_tokens: pauseIngress,
      });
      setFreezeResult(res);
      setFreezeArmed(false);
      setFreezeReason("");
      setStatus((prev) => (prev ? { ...prev, kill_switch: true } : prev));
      onFrozen?.(res);
      onAnnounce?.("紧急冻结总闸已执行，外部通道已全部阻断");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setFreezing(false);
    }
  };

  const posture = useMemo(() => resolveSecurityPosture(status), [status]);
  const filteredEvents = useMemo(
    () =>
      severityFilter === "all"
        ? events
        : events.filter((ev) => ev.severity === severityFilter),
    [events, severityFilter],
  );
  const needsPasskeyFreeze = Boolean(status?.require_passkey_for_c_level);

  const labelForSubject = (subjectId: string) => {
    if (subjectId === "global" || !subjectId) return "全局默认边界";
    return subjectLabels?.[subjectId] || subjectId;
  };

  return (
    <div className={cn("flex min-w-0 flex-col gap-4", className)} data-testid="security-sentinel-section">
      {/* 1. 顶部安全姿态 Notice（正常态可关闭，告警态常驻） */}
      <Notice
        tone={posture.tone}
        title={posture.title}
        points={posture.points}
        testId="sentinel-posture-notice"
        dismissible={posture.tone === "positive"}
        dismissKey={posture.tone === "positive" ? "sentinel-posture-ok" : undefined}
        action={
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={loading}
            aria-busy={loading || undefined}
            onClick={() => void loadAll()}
          >
            <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            刷新
          </Button>
        }
      />

      {unavailableHint && (
        <Notice
          tone="info"
          title={unavailableHint}
          testId="sentinel-unavailable-notice"
          dismissible
          dismissKey="sentinel-unavailable"
        />
      )}
      {error && <Notice tone="negative" role="alert" title={error} testId="sentinel-error-notice" />}
      {freezeResult && (
        <Notice
          tone="negative"
          role="alert"
          title="紧急冻结总闸已执行"
          points={[
            `踢出其他会话 ${freezeResult.revoked_sessions}`,
            `暂停访客通行证 ${freezeResult.paused_guest_passes}`,
            `暂停收件令牌 ${freezeResult.paused_ingress_tokens}`,
          ]}
          testId="sentinel-freeze-result"
        />
      )}

      {/* 2. 克制的紧急冻结总闸（Panel，两步确认 / 可选 Passkey） */}
      <Panel padding="compact" data-testid="sentinel-emergency-freeze-panel" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <ShieldOff
              className="mt-0.5 size-4 shrink-0 text-negative"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-foreground">紧急冻结总闸</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                怀疑设备遗失或密钥泄露时，一步激活 Kill Switch 并阻断全部远端会话与通行证。
              </p>
            </div>
          </div>

          {!freezeArmed && (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={readOnly}
              data-testid="sentinel-freeze-arm-btn"
              onClick={() => setFreezeArmed(true)}
            >
              <AlertTriangle className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              启动紧急冻结
            </Button>
          )}
        </div>

        {freezeArmed && (
          <div
            className="flex flex-col gap-3 border-t border-border-hairline pt-3"
            data-testid="sentinel-freeze-confirm-box"
          >
            <Input
              aria-label="冻结原因说明（写入不可篡改审计日志）"
              data-testid="sentinel-freeze-reason-input"
              value={freezeReason}
              disabled={freezing}
              onChange={(e) => setFreezeReason(e.target.value)}
              placeholder="冻结原因（可选，将写入安全审计链）"
              className="h-8 text-xs"
            />
            <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
              <label className="inline-flex cursor-pointer items-center gap-2">
                <Switch checked={revokeOtherSess} onCheckedChange={setRevokeOtherSess} />
                <span>吊销其他活跃会话</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2">
                <Switch checked={pauseGuests} onCheckedChange={setPauseGuests} />
                <span>暂停访客通行证</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2">
                <Switch checked={pauseIngress} onCheckedChange={setPauseIngress} />
                <span>暂停收件令牌</span>
              </label>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={freezing}
                onClick={() => setFreezeArmed(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                size="xs"
                variant="destructive"
                disabled={readOnly || freezing}
                aria-busy={freezing || undefined}
                data-testid="sentinel-freeze-execute-btn"
                onClick={() => void handleExecuteEmergencyFreeze()}
              >
                {needsPasskeyFreeze ? (
                  <Fingerprint className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <ShieldAlert className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                )}
                {freezing
                  ? "正在冻结…"
                  : needsPasskeyFreeze
                    ? "Passkey 验证并冻结"
                    : "确认执行全局冻结"}
              </Button>
            </div>
          </div>
        )}
      </Panel>

      {/* 3. 单密钥 / 全局配额与来源网段边界编辑器 */}
      <Section
        title="配额与来源网段边界"
        icon={SlidersHorizontal}
        description="按主体限制每日调用配额、每分钟速率、自动熔断阈值与允许来源网段。"
        size="sm"
      >
        <div className="flex flex-col gap-4" data-testid="sentinel-policy-editor">
          {/* 主体选择 */}
          {policies.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="选择安全策略主体">
              {policies.map((pol) => {
                const active = pol.subject_id === (activePolicy?.subject_id ?? selectedSubject);
                return (
                  <Button
                    key={pol.subject_id}
                    type="button"
                    size="xs"
                    variant={active ? "default" : "outline"}
                    data-testid={`sentinel-policy-subject-${pol.subject_id}`}
                    onClick={() => setSelectedSubject(pol.subject_id)}
                  >
                    {sanitizeSentinelText(labelForSubject(pol.subject_id))}
                    {pol.tripped && " · 已熔断"}
                  </Button>
                );
              })}
            </div>
          )}

          {/* 数值配额行 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-foreground">每日调用配额（0 = 不限）</span>
              <Input
                type="number"
                min={0}
                data-testid="sentinel-daily-quota-input"
                disabled={readOnly || savingPolicy}
                value={dailyQuotaInput}
                onChange={(e) => setDailyQuotaInput(e.target.value)}
                className="num h-8 text-xs"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-foreground">每分钟速率上限 (RPM)</span>
              <Input
                type="number"
                min={0}
                data-testid="sentinel-rpm-limit-input"
                disabled={readOnly || savingPolicy}
                value={rpmLimitInput}
                onChange={(e) => setRpmLimitInput(e.target.value)}
                className="num h-8 text-xs"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-foreground">连续失败自动熔断阈值</span>
              <Input
                type="number"
                min={0}
                data-testid="sentinel-auto-trip-input"
                disabled={readOnly || savingPolicy}
                value={autoTripInput}
                onChange={(e) => setAutoTripInput(e.target.value)}
                className="num h-8 text-xs"
              />
            </label>
          </div>

          {/* 来源网段与 Passkey 步进验证 */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-hairline pt-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
                <Globe className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                允许来源网段
              </span>
              {ALL_NETWORK_ZONES.map((z) => {
                const active = allowedZones.includes(z.id);
                return (
                  <Button
                    key={z.id}
                    type="button"
                    size="xs"
                    variant={active ? "default" : "outline"}
                    disabled={readOnly || savingPolicy}
                    data-testid={`sentinel-zone-${z.id}`}
                    onClick={() => toggleZone(z.id)}
                  >
                    {z.label}
                  </Button>
                );
              })}
            </div>

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
              <Switch
                checked={requirePasskeyCLevel}
                disabled={readOnly || savingPolicy}
                onCheckedChange={setRequirePasskeyCLevel}
              />
              <span>远程 C 级审批强制 Passkey</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            {activePolicy?.tripped && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={readOnly || savingPolicy}
                data-testid="sentinel-reset-trip-btn"
                onClick={() => void handleSavePolicy(true)}
              >
                <ShieldCheck className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                解除熔断并保存
              </Button>
            )}
            <Button
              type="button"
              size="xs"
              disabled={readOnly || savingPolicy}
              aria-busy={savingPolicy || undefined}
              data-testid="sentinel-save-policy-btn"
              onClick={() => void handleSavePolicy(false)}
            >
              {savingPolicy ? "保存中…" : "保存哨兵策略"}
            </Button>
          </div>
        </div>
      </Section>

      {/* 4. 近期安全告警流 */}
      <Panel padding="compact" data-testid="sentinel-events-panel" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            <h3 className="text-sm font-semibold text-foreground">近期安全告警与拦截记录</h3>
          </div>
          <SubNav
            ariaLabel="安全告警严重度筛选"
            size="sm"
            testId="sentinel-severity-filter"
            value={severityFilter}
            onChange={setSeverityFilter}
            options={SEVERITY_FILTER_OPTIONS}
          />
        </div>

        {loading && events.length === 0 ? (
          <Skeleton className="h-16 w-full rounded-md" />
        ) : filteredEvents.length === 0 ? (
          <p className="py-1 text-xs text-muted-foreground" data-testid="sentinel-events-empty">
            当前筛选条件下暂无安全告警事件。
          </p>
        ) : (
          <ul className="divide-y divide-border-hairline" data-testid="sentinel-events-list">
            {filteredEvents.slice(0, 15).map((ev) => {
              const sev = severityBadge(ev.severity);
              return (
                <li
                  key={ev.event_id}
                  className="ys-desk-row flex flex-wrap items-start justify-between gap-2 rounded-sm px-2 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className={cn("text-2xs", sev.className)}>
                        {sev.label}
                      </Badge>
                      <span className="font-medium text-foreground">
                        <bdi>{sanitizeSentinelText(ev.summary || ev.event_type)}</bdi>
                      </span>
                    </div>
                    <p className="num mt-0.5 flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                      {ev.actor_label && <span><bdi>{sanitizeSentinelText(ev.actor_label)}</bdi></span>}
                      {ev.network_zone && <span>{formatNetworkZoneLabel(ev.network_zone)}</span>}
                      {ev.client_ip && <span className="font-mono">{sanitizeSentinelText(ev.client_ip)}</span>}
                    </p>
                  </div>
                  <span className="num shrink-0 text-2xs text-muted-foreground">
                    {formatShortTime(ev.created_at)}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </div>
  );
}

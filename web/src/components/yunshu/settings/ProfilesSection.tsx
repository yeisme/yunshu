import { useState, type FormEvent } from "react";
import {
  Archive,
  BookOpen,
  BriefcaseBusiness,
  Check,
  ChevronDown,
  House,
  PenLine,
  Plus,
  Shield,
  Users,
} from "lucide-react";
import { Profiles, type ProfileRecord } from "@/mygo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { SpatialCard } from "@/components/yunshu/spatial";
import { formatUserError } from "@/components/yunshu/EmptyState";
import { profileSharingLabel, readProfiles } from "@/components/yunshu/ProfileManagerDialog";
import { useGo, useWorkspace } from "@/lib/go";
import { isPreview } from "@/lib/go-rpc";
import { cn } from "@/lib/utils";

const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

const PROFILE_ICON_OPTIONS = [
  { key: "book", label: "账本", Icon: BookOpen },
  { key: "home", label: "家庭", Icon: House },
  { key: "briefcase", label: "工作", Icon: BriefcaseBusiness },
] as const;

const ROLE_OPTIONS = [
  { value: "private:owner", label: "个人私密", hint: "仅自己在本机读写，不参与共享" },
  { value: "shared_owner:owner", label: "共享账本 · 所有者", hint: "主账本拥有者，支持同步与成员协作" },
  { value: "shared_member:editor", label: "共享成员 · 读写", hint: "可记账、编辑与同步变更" },
  { value: "shared_member:viewer", label: "共享成员 · 仅查看", hint: "只读浏览报表与流水，禁止写入" },
] as const;

export function rolePermissionHint(profile: Pick<ProfileRecord, "share_mode" | "share_role">): string {
  const key = `${profile.share_mode}:${profile.share_role}`;
  return ROLE_OPTIONS.find((r) => r.value === key)?.hint ?? "仅自己在本机读写";
}

function iconForProfile(iconKey?: string) {
  return PROFILE_ICON_OPTIONS.find((item) => item.key === iconKey)?.Icon ?? BookOpen;
}

/**
 * 设置页「账本与成员」一级分区：
 * 统一管理多本隔离本地账本档案、当前使用身份切换、可视化图标与共享读写权限角色。
 */
export function ProfilesSection({ onAnnounce }: { onAnnounce?: (msg: string) => void }) {
  const { version, refresh } = useWorkspace();
  const preview = isPreview();
  const catalogue = useGo(readProfiles, [version]);

  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [draft, setDraft] = useState<{ id?: string; name: string; icon: string } | null>(null);
  const [confirmArchiveId, setConfirmArchiveId] = useState<string | null>(null);
  const [archivedOpen, setArchivedOpen] = useState(false);

  const profiles = catalogue.data?.profiles ?? [];
  const activeId = catalogue.data?.active_profile_id ?? "";
  const activeList = profiles.filter((p) => !p.archived_at);
  const archivedList = profiles.filter((p) => Boolean(p.archived_at));
  const activeProfile = activeList.find((p) => p.profile_id === activeId) ?? activeList[0] ?? null;

  const trimmedName = draft?.name.trim() ?? "";
  const duplicateName = activeList.some(
    (p) => p.profile_id !== draft?.id && p.name.toLowerCase() === trimmedName.toLowerCase(),
  );
  const nameTooLong = [...trimmedName].length > 60;

  const runAction = async (action: () => Promise<unknown>, successMsg?: string) => {
    if (preview || busy || catalogue.loading) return false;
    setBusy(true);
    setActionError("");
    try {
      await action();
      if (successMsg) onAnnounce?.(successMsg);
      return true;
    } catch (cause) {
      setActionError(formatUserError(cause, "更新账本档案").inlineText);
      return false;
    } finally {
      catalogue.reload();
      setBusy(false);
    }
  };

  const handleSwitch = (profile: ProfileRecord) => {
    void runAction(async () => {
      try {
        await Profiles.switchProfile(profile.profile_id);
      } finally {
        await refresh();
      }
    }, `已切换至账本「${profile.name}」`);
  };

  const handleSaveDraft = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft || !trimmedName || duplicateName || nameTooLong) return;
    const { id, icon } = draft;
    const ok = await runAction(
      () => (id ? Profiles.renameProfile(id, trimmedName, icon) : Profiles.createProfile(trimmedName, icon)),
      id ? `已更新账本「${trimmedName}」` : `已创建新账本「${trimmedName}」`,
    );
    if (ok) setDraft(null);
  };

  const handleShareChange = (profile: ProfileRecord, nextValue: string) => {
    const [mode, role] = nextValue.split(":");
    if (!mode || !role) return;
    void runAction(
      () => Profiles.updateProfileSharing(profile.profile_id, mode, role),
      `已更新「${profile.name}」共享角色`,
    );
  };

  const handleArchive = (profile: ProfileRecord) => {
    void runAction(async () => {
      await Profiles.archiveProfile(profile.profile_id);
      setConfirmArchiveId(null);
    }, `已归档账本「${profile.name}」`);
  };

  if (catalogue.loading && !catalogue.data) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <Skeleton className="h-24 w-full rounded-2xl" />
        <Skeleton className="h-56 w-full rounded-2xl" />
      </div>
    );
  }

  const ActiveIcon = iconForProfile(activeProfile?.icon);
  const loadError = catalogue.error ? formatUserError(catalogue.error, "读取账本档案").inlineText : "";

  return (
    <div id="profiles" data-testid="profiles-settings-section" className="flex min-w-0 flex-col gap-4">
      {/* 1. 当前使用账本摘要卡 */}
      <SpatialCard padding="default" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/14 text-primary">
              <ActiveIcon className="size-5" strokeWidth={1.8} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="truncate text-sm font-semibold text-foreground">
                  {activeProfile?.name ?? (preview ? "演示账本" : "本地账本")}
                </h3>
                {activeProfile && (
                  <span className="inline-flex items-center rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                    {profileSharingLabel(activeProfile)}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {activeProfile
                  ? rolePermissionHint(activeProfile)
                  : preview
                    ? "浏览器预览模式仅供查看，请在桌面端或原生端管理多账本档案。"
                    : "每个账本独立保存流水、账户与附件，彼此完全隔离。"}
              </p>
            </div>
          </div>

          {!preview && (
            <Button
              type="button"
              size="sm"
              disabled={busy || Boolean(draft)}
              data-testid="profiles-create-btn"
              onClick={() => setDraft({ name: "", icon: "book" })}
              className="min-h-9 shrink-0"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              新建账本
            </Button>
          )}
        </div>
      </SpatialCard>

      {/* 新建 / 编辑账本表单卡片 */}
      {draft && !preview && (
        <SpatialCard padding="default" data-testid="profiles-editor-card">
          <form onSubmit={handleSaveDraft} className="flex flex-col gap-3.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-foreground">
                {draft.id ? "编辑账本信息" : "新建隔离账本"}
              </h3>
              <span className="text-xs text-muted-foreground">账本数据独立落盘，随时可切换</span>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="settings-profile-name" className="text-xs font-medium text-muted-foreground">
                账本名称
              </label>
              <Input
                id="settings-profile-name"
                autoFocus
                required
                value={draft.name}
                placeholder="例如：家庭账本、副业账本"
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
              {(duplicateName || nameTooLong) && (
                <p role="alert" className="text-xs text-negative">
                  {duplicateName ? "已存在同名账本，请更换名称" : "账本名称最多 60 个字符"}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">选择图标</span>
              <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="账本图标">
                {PROFILE_ICON_OPTIONS.map((item) => {
                  const active = draft.icon === item.key;
                  const Icon = item.Icon;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setDraft({ ...draft, icon: item.key })}
                      className={cn(
                        "flex min-h-10 cursor-pointer items-center justify-center gap-2 rounded-xl border text-xs font-medium transition-colors",
                        FOCUS_RING,
                        active
                          ? "border-primary/50 bg-primary/10 text-foreground"
                          : "border-border-hairline bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                      )}
                    >
                      <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
                取消
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={busy || !trimmedName || duplicateName || nameTooLong}
              >
                {draft.id ? "保存修改" : "创建账本"}
              </Button>
            </div>
          </form>
        </SpatialCard>
      )}

      {(actionError || loadError) && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-negative/30 bg-negative-bg px-3.5 py-2.5 text-xs text-negative"
        >
          <span>{actionError || loadError}</span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => {
              setActionError("");
              catalogue.reload();
            }}
          >
            重试
          </Button>
        </div>
      )}

      {/* 2. 活跃账本列表与共享角色管理 */}
      <SpatialCard padding="default" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            <h3 className="text-sm font-semibold text-foreground">
              全部账本与成员角色（{activeList.length}）
            </h3>
          </div>
          <span className="text-xs text-muted-foreground">支持个人私密与家庭多角色协作</span>
        </div>

        {activeList.length === 0 ? (
          <p className="rounded-xl border border-border-hairline bg-muted/25 px-3.5 py-4 text-xs text-muted-foreground">
            {preview
              ? "当前为浏览器预览快照；在桌面端或移动原生端可新建、切换和配置共享账本。"
              : "暂无本地账本档案，点击右上角「新建账本」开始。"}
          </p>
        ) : (
          <ul className="divide-y divide-border-hairline rounded-xl border border-border-hairline">
            {activeList.map((profile) => {
              const isActive = profile.profile_id === activeId;
              const Icon = iconForProfile(profile.icon);
              const confirmingArchive = confirmArchiveId === profile.profile_id;
              return (
                <li
                  key={profile.profile_id}
                  data-testid={`profile-row-${profile.profile_id}`}
                  className="flex flex-col gap-3 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <span
                      className={cn(
                        "mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl",
                        isActive ? "bg-primary/14 text-primary" : "bg-muted text-muted-foreground",
                      )}
                    >
                      <Icon className="size-4" strokeWidth={1.8} aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-foreground">{profile.name}</span>
                        {isActive && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-positive-bg px-2 py-0.5 text-[11px] font-medium text-positive">
                            <Check className="size-3" aria-hidden="true" />
                            使用中
                          </span>
                        )}
                        {profile.is_default && (
                          <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                            默认
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                        <Shield className="size-3 shrink-0" aria-hidden="true" />
                        <span className="truncate">
                          {profileSharingLabel(profile)} · {rolePermissionHint(profile)}
                        </span>
                      </p>
                    </div>
                  </div>

                  {!preview && (
                    <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                      <select
                        aria-label={`${profile.name}共享角色`}
                        disabled={busy || Boolean(draft)}
                        value={`${profile.share_mode}:${profile.share_role}`}
                        onChange={(e) => handleShareChange(profile, e.target.value)}
                        className={cn(
                          "h-9 rounded-lg border border-input bg-background px-2.5 text-xs text-foreground transition-colors hover:bg-muted/40",
                          FOCUS_RING,
                        )}
                      >
                        {ROLE_OPTIONS.map((opt) => (
                          <option
                            key={opt.value}
                            value={opt.value}
                            disabled={opt.value === "shared_member:viewer" && profile.is_default}
                          >
                            {opt.label}
                          </option>
                        ))}
                      </select>

                      {!isActive && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy || Boolean(draft)}
                          onClick={() => handleSwitch(profile)}
                          className="min-h-9"
                        >
                          切换
                        </Button>
                      )}

                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busy || Boolean(draft)}
                        onClick={() => setDraft({ id: profile.profile_id, name: profile.name, icon: profile.icon || "book" })}
                        aria-label={`编辑 ${profile.name}`}
                        className="min-h-9 px-2.5"
                      >
                        <PenLine className="size-3.5" aria-hidden="true" />
                        编辑
                      </Button>

                      {!isActive && !profile.is_default && (
                        confirmingArchive ? (
                          <div className="flex items-center gap-1 rounded-lg border border-warning/40 bg-warning-bg px-2 py-1 text-xs">
                            <span className="text-warning">确认归档？</span>
                            <Button
                              type="button"
                              size="xs"
                              variant="destructive"
                              disabled={busy}
                              onClick={() => handleArchive(profile)}
                            >
                              归档
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() => setConfirmArchiveId(null)}
                            >
                              取消
                            </Button>
                          </div>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={busy || Boolean(draft)}
                            onClick={() => setConfirmArchiveId(profile.profile_id)}
                            className="min-h-9 px-2.5 text-muted-foreground hover:text-negative"
                          >
                            <Archive className="size-3.5" aria-hidden="true" />
                            归档
                          </Button>
                        )
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {/* 3. 已归档账本折叠查看 */}
        {archivedList.length > 0 && (
          <div className="border-t border-border-hairline pt-2">
            <button
              type="button"
              aria-expanded={archivedOpen}
              onClick={() => setArchivedOpen((v) => !v)}
              className={cn(
                "flex min-h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-1 text-xs font-medium text-muted-foreground hover:text-foreground",
                FOCUS_RING,
              )}
            >
              <span>已归档账本（{archivedList.length} · 本地文件已保留）</span>
              <ChevronDown
                className={cn("size-3.5 transition-transform duration-150", archivedOpen && "rotate-180")}
                aria-hidden="true"
              />
            </button>
            {archivedOpen && (
              <ul className="mt-2 divide-y divide-border-hairline rounded-xl border border-border-hairline bg-muted/20">
                {archivedList.map((profile) => {
                  const Icon = iconForProfile(profile.icon);
                  return (
                    <li key={profile.profile_id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground">
                      <span className="flex min-w-0 items-center gap-2">
                        <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                        <span className="truncate font-medium text-foreground/80">{profile.name}</span>
                      </span>
                      <span className="shrink-0">{profileSharingLabel(profile)} · 已归档</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </SpatialCard>
    </div>
  );
}

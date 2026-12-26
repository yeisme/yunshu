import { useState, type FormEvent } from "react";
import { BookOpen, House, Plus } from "@/lib/ink-icons";
import { BriefcaseBusiness } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { isPreview } from "@/lib/go-rpc";
import { cn } from "@/lib/utils";
import { Profiles, type ProfileRecord, type ProfilesState } from "@/mygo";

const icons = [
  { key: "book", label: "账本", Icon: BookOpen },
  { key: "home", label: "家庭", Icon: House },
  { key: "briefcase", label: "工作", Icon: BriefcaseBusiness },
];

export async function readProfiles(): Promise<ProfilesState | null> {
  try {
    const state = await Profiles.listProfiles();
    if (Array.isArray(state?.profiles)) return state;
    if (!isPreview()) throw new Error("无法读取本地账本档案");
  } catch (error) {
    if (!isPreview() || !String(error).includes("was not recorded")) throw error;
  }
  return null;
}

type ProfileActions = {
  onSwitch: (id: string) => void;
  onRename: (profile: ProfileRecord) => void;
  onArchive: (id: string) => void;
  onShare: (profile: ProfileRecord, mode: string, role: string) => void;
};

export function profileSharingLabel(profile: Pick<ProfileRecord, "share_mode" | "share_role">): string {
  if (profile.share_mode === "shared_owner") return "共享·所有者";
  if (profile.share_mode === "shared_member") return profile.share_role === "viewer" ? "共享·仅查看" : "共享·读写";
  return "个人私密";
}

export function ProfileList({
  state,
  readOnly,
  busy,
  onSwitch,
  onRename,
  onArchive,
  onShare,
}: {
  state: ProfilesState;
  readOnly: boolean;
  busy: boolean;
} & ProfileActions) {
  return (
    <ul className="divide-y divide-border-hairline rounded-xl border border-border-hairline">
      {state.profiles.map((profile) => {
        const active = profile.profile_id === state.active_profile_id;
        const Icon = icons.find((icon) => icon.key === profile.icon)?.Icon ?? BookOpen;
        return (
          <li key={profile.profile_id} className="flex min-w-0 flex-col gap-2.5 px-3 py-2.5">
            <div className="flex min-w-0 items-start gap-2.5">
              <span
                className={cn(
                  "mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg",
                  active ? "bg-primary/14 text-primary" : "bg-muted text-muted-foreground",
                )}
              >
                <Icon aria-hidden="true" className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <p className="break-all text-sm font-medium text-foreground">{profile.name}</p>
                  <span className="inline-flex w-fit rounded-full border border-border-hairline bg-muted px-1.5 py-0.5 text-2xs leading-none text-muted-foreground">
                    {profileSharingLabel(profile)}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {[active && "使用中", profile.is_default && "默认", profile.archived_at && "已归档"]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
            </div>
            {!profile.archived_at && !readOnly && (
              <div className="flex flex-wrap items-center gap-1.5 pl-10">
                {!active && (
                  <Button size="xs" variant="outline" disabled={busy} onClick={() => onSwitch(profile.profile_id)}>
                    切换
                  </Button>
                )}
                <Button size="xs" variant="ghost" disabled={busy} onClick={() => onRename(profile)}>
                  重命名
                </Button>
                {!active && !profile.is_default && (
                  <Button size="xs" variant="ghost" disabled={busy} onClick={() => onArchive(profile.profile_id)}>
                    归档
                  </Button>
                )}
                <select
                  aria-label={`${profile.name}共享角色`}
                  disabled={busy}
                  value={`${profile.share_mode}:${profile.share_role}`}
                  onChange={(event) => {
                    const [mode, role] = event.target.value.split(":");
                    if (mode && role) onShare(profile, mode, role);
                  }}
                  className="h-7 rounded-lg border border-input bg-background px-2 text-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <option value="private:owner">个人私密</option>
                  <option value="shared_owner:owner">共享账本·所有者</option>
                  <option value="shared_member:editor">共享成员·读写</option>
                  <option value="shared_member:viewer" disabled={profile.is_default}>
                    共享成员·仅查看
                  </option>
                </select>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function ProfileManagerDialog({
  state,
  loading,
  busy,
  error,
  onClose,
  onRetry,
  onSwitch,
  run,
}: {
  state: ProfilesState | null;
  loading: boolean;
  busy: boolean;
  error: string;
  onClose: () => void;
  onRetry: () => void;
  onSwitch: (id: string) => void;
  run: (action: () => Promise<unknown>) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<{ id?: string; name: string; icon: string } | null>(null);
  const preview = isPreview();
  const name = draft?.name.trim() ?? "";
  const duplicate = state?.profiles.some(
    (p) => !p.archived_at && p.profile_id !== draft?.id && p.name.toLowerCase() === name.toLowerCase(),
  );
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft || !name || duplicate || [...name].length > 60) return;
    const { id, icon } = draft;
    if (await run(() => (id ? Profiles.renameProfile(id, name, icon) : Profiles.createProfile(name, icon)))) {
      setDraft(null);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent size="md" className="max-h-[85svh] min-w-0 overflow-y-auto">
        <DialogHeader>
          <DialogTitle>账本档案管理</DialogTitle>
          <DialogDescription>
            {preview ? "浏览器预览仅供查看。请在桌面端管理本地账本。" : "每个账本单独保存流水与附件，归档后仍保留本地文件。"}
          </DialogDescription>
        </DialogHeader>
        {state && (
          <ProfileList
            state={state}
            readOnly={preview}
            busy={busy || loading || !!draft}
            onSwitch={onSwitch}
            onRename={(p) => setDraft({ id: p.profile_id, name: p.name, icon: p.icon || "book" })}
            onArchive={(id) => void run(() => Profiles.archiveProfile(id))}
            onShare={(profile, mode, role) => void run(() => Profiles.updateProfileSharing(profile.profile_id, mode, role))}
          />
        )}
        {loading && (
          <p role="status" className="text-xs text-muted-foreground">
            正在读取档案…
          </p>
        )}
        {error && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-negative">
            {error}
            <Button size="xs" variant="outline" onClick={onRetry} disabled={busy}>
              重新读取
            </Button>
          </div>
        )}
        {!preview &&
          state &&
          (draft ? (
            <form className="grid min-w-0 gap-3 border-t border-border-hairline pt-3" onSubmit={save}>
              <label className="grid gap-1.5 text-xs font-medium text-muted-foreground">
                账本名称
                <Input
                  autoFocus
                  required
                  value={draft.name}
                  placeholder="例如 家庭账本"
                  className="focus-visible:ring-2 focus-visible:ring-ring"
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              {(duplicate || [...name].length > 60) && (
                <p role="alert" className="text-xs text-negative">
                  {duplicate ? "此名称已在使用" : "名称最多 60 个字符"}
                </p>
              )}
              <div className="grid gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">账本图标</span>
                <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="账本图标">
                  {icons.map((icon) => {
                    const active = draft.icon === icon.key;
                    const Icon = icon.Icon;
                    return (
                      <button
                        key={icon.key}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => setDraft({ ...draft, icon: icon.key })}
                        className={cn(
                          "flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg border text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                          active
                            ? "border-primary/50 bg-primary/10 text-foreground"
                            : "border-border-hairline bg-background text-muted-foreground hover:bg-muted/50",
                        )}
                      >
                        <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                        <span>{icon.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
                  取消
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={busy || loading || !name || duplicate || [...name].length > 60}
                >
                  {draft.id ? "保存" : "创建账本"}
                </Button>
              </div>
            </form>
          ) : (
            <Button
              size="default"
              variant="outline"
              disabled={busy || loading}
              onClick={() => setDraft({ name: "", icon: "book" })}
            >
              <Plus aria-hidden="true" />
              新建账本
            </Button>
          ))}
      </DialogContent>
    </Dialog>
  );
}

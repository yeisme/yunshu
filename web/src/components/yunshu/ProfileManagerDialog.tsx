import { useState, type FormEvent } from "react";
import { BookOpen, BriefcaseBusiness, House, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { isPreview } from "@/lib/mygo-preview";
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

export function ProfileList({ state, readOnly, busy, onSwitch, onRename, onArchive, onShare }: {
  state: ProfilesState;
  readOnly: boolean;
  busy: boolean;
} & ProfileActions) {
  return (
    <ul className="divide-y divide-border">
      {state.profiles.map((profile) => {
        const active = profile.profile_id === state.active_profile_id;
        const Icon = icons.find((icon) => icon.key === profile.icon)?.Icon ?? BookOpen;
        return (
          <li key={profile.profile_id} className="flex min-w-0 flex-wrap items-center gap-2 py-2">
            <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="break-all font-medium">{profile.name}</p>
              <p className="text-xs text-muted-foreground">
                {[active && "使用中", profile.is_default && "默认", profile.archived_at && "已归档"].filter(Boolean).join(" · ")}
              </p>
              <span className="mt-1 inline-flex w-fit rounded-full border border-border bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{profileSharingLabel(profile)}</span>
            </div>
            {!profile.archived_at && !readOnly && (
              <div className="flex flex-wrap gap-1">
                {!active && <Button size="xs" variant="outline" disabled={busy} onClick={() => onSwitch(profile.profile_id)}>切换</Button>}
                <Button size="xs" variant="ghost" disabled={busy} onClick={() => onRename(profile)}>重命名</Button>
                {!active && !profile.is_default && <Button size="xs" variant="ghost" disabled={busy} onClick={() => onArchive(profile.profile_id)}>归档</Button>}
                <select aria-label={`${profile.name}共享角色`} disabled={busy} value={`${profile.share_mode}:${profile.share_role}`} onChange={(event) => {
                  const [mode, role] = event.target.value.split(":");
                  if (mode && role) onShare(profile, mode, role);
                }} className="h-6 rounded-md border border-input bg-background px-1 text-[11px] focus-visible:ring-2 focus-visible:ring-ring">
                  <option value="private:owner">个人私密</option>
                  <option value="shared_owner:owner">共享账本·所有者</option>
                  <option value="shared_member:editor">共享成员·读写</option>
                  <option value="shared_member:viewer" disabled={profile.is_default}>共享成员·仅查看</option>
                </select>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function ProfileManagerDialog({ state, loading, busy, error, onClose, onRetry, onSwitch, run }: {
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
  const duplicate = state?.profiles.some((p) => !p.archived_at && p.profile_id !== draft?.id && p.name.toLowerCase() === name.toLowerCase());
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft || !name || duplicate || [...name].length > 60) return;
    const { id, icon } = draft;
    if (await run(() => id ? Profiles.renameProfile(id, name, icon) : Profiles.createProfile(name, icon))) setDraft(null);
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent size="md" className="max-h-[85svh] min-w-0 overflow-y-auto">
        <DialogHeader>
          <DialogTitle>本地账本档案</DialogTitle>
          <DialogDescription>{preview ? "浏览器预览仅供查看。请在桌面端管理本地账本。" : "每个账本单独保存流水与附件，归档后仍保留本地文件。"}</DialogDescription>
        </DialogHeader>
        {state && <ProfileList state={state} readOnly={preview} busy={busy || loading || !!draft} onSwitch={onSwitch}
          onRename={(p) => setDraft({ id: p.profile_id, name: p.name, icon: p.icon })}
          onArchive={(id) => void run(() => Profiles.archiveProfile(id))}
          onShare={(profile, mode, role) => void run(() => Profiles.updateProfileSharing(profile.profile_id, mode, role))} />}
        {loading && <p role="status" className="text-xs text-muted-foreground">正在读取档案…</p>}
        {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-negative">{error}<Button size="xs" variant="outline" onClick={onRetry} disabled={busy}>重新读取</Button></div>}
        {!preview && state && (draft ? (
          <form className="grid min-w-0 gap-3 border-t border-border pt-3" onSubmit={save}>
            <label className="grid gap-1 text-sm">账本名称
              <Input autoFocus required value={draft.name} placeholder="例如 家庭账本" className="focus-visible:ring-2 focus-visible:ring-ring"
                onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </label>
            {(duplicate || [...name].length > 60) && <p role="alert" className="text-xs text-negative">{duplicate ? "此名称已在使用" : "名称最多 60 个字符"}</p>}
            <label className="grid gap-1 text-sm">账本图标
              <select className="h-9 rounded-md border border-input bg-background px-2 focus-visible:ring-2 focus-visible:ring-ring"
                value={draft.icon} onChange={(e) => setDraft({ ...draft, icon: e.target.value })}>
                {!icons.some((i) => i.key === draft.icon) && <option value={draft.icon}>{draft.icon || "默认"}</option>}
                {icons.map((icon) => <option key={icon.key} value={icon.key}>{icon.label}</option>)}
              </select>
            </label>
            <div className="flex justify-end gap-2">
              <Button type="button" size="default" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>取消</Button>
              <Button type="submit" size="default" disabled={busy || loading || !name || duplicate || [...name].length > 60}>{draft.id ? "保存名称和图标" : "创建账本"}</Button>
            </div>
          </form>
        ) : <Button size="default" variant="outline" disabled={busy || loading} onClick={() => setDraft({ name: "", icon: "book" })}><Plus aria-hidden="true" />新建账本</Button>)}
      </DialogContent>
    </Dialog>
  );
}

import { useState, type FormEvent } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SyncHub, type DiscoveredHub, type ScanLANResult } from "@/mygo";
import { formatUserError } from "@/components/yunshu/EmptyState";

const networkLabels: Record<string, string> = { lan: "局域网", tailscale: "Tailscale", loopback: "本机" };

export function RadarResults({ result, onSelectHub }: {
  result: ScanLANResult;
  onSelectHub: (hub: DiscoveredHub) => void;
}) {
  return <div className="grid min-w-0 gap-2" aria-live="polite">
    {!!result.rejected_cidrs?.length && <p role="alert" className="break-all text-xs text-warning">
      已拒绝扫描以下网段：{result.rejected_cidrs.join("、")}
    </p>}
    {result.hubs.length === 0 ? <p className="text-sm text-muted-foreground">暂未发现同步主机。请检查主机是否已开启，以及网段和端口是否正确。</p> : (
      <ul className="grid min-w-0 gap-2" aria-label="发现的同步主机">
        {result.hubs.map(hub => <li key={hub.hub_url} className="grid min-w-0 gap-2 rounded-xl border border-border/60 bg-muted/20 p-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-sm font-medium">{hub.host_name || hub.ip}</span>
            <span className="shrink-0 rounded-full bg-muted px-2 text-[11px] text-muted-foreground">{networkLabels[hub.network_kind] ?? hub.network_kind}</span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="break-all font-mono text-xs text-muted-foreground">
              {hub.ip}:{hub.port} · {hub.latency_ms} ms · 指纹 {hub.fingerprint.slice(0, 12) || "—"}
            </p>
            <Button type="button" size="xs" onClick={() => onSelectHub(hub)}>一键填入连接</Button>
          </div>
        </li>)}
      </ul>
    )}
  </div>;
}

export function SyncRadarDialog({ open, onOpenChange, onSelectHub }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectHub: (hub: DiscoveredHub) => void;
}) {
  const [subnets, setSubnets] = useState("");
  const [ports, setPorts] = useState("8787");
  const [result, setResult] = useState<ScanLANResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const scan = async (event: FormEvent) => {
    event.preventDefault();
    setResult(null);
    setError("");
    const inputPorts = ports.trim().split(/[,，\s]+/).filter(Boolean);
    if (inputPorts.length > 4 || inputPorts.some(p => !/^\d+$/.test(p) || Number(p) < 1 || Number(p) > 65535)) {
      setError("最多可填写 4 个端口，每个端口须为 1–65535 的整数。");
      return;
    }
    setBusy(true);
    try {
      setResult(await SyncHub.scanLAN({ subnets: subnets.trim().split(/[,，\s]+/).filter(Boolean),
        ports: inputPorts.length ? inputPorts.map(Number) : [8787], timeout_ms: 300 }));
    } catch (cause) {
      setError(formatUserError(cause, "扫描局域网同步主机").inlineText);
    } finally {
      setBusy(false);
    }
  };
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent size="md" className="max-h-[85svh] min-w-0 overflow-y-auto">
      <DialogHeader>
        <DialogTitle>内网雷达发现</DialogTitle>
        <DialogDescription>仅扫描私网 RFC1918 / Tailscale 网段，拒绝公网 IP</DialogDescription>
      </DialogHeader>
      <form onSubmit={scan} className="grid min-w-0 gap-3">
        <label className="grid gap-1 text-xs">扫描网段（留空自动发现）
          <Input value={subnets} disabled={busy} onChange={e => { setSubnets(e.target.value); setResult(null); }} placeholder="例如 192.168.1.0/24" />
        </label>
        <label className="grid gap-1 text-xs">端口（多个用逗号分隔）
          <Input value={ports} disabled={busy} onChange={e => { setPorts(e.target.value); setResult(null); }} placeholder="8787" />
        </label>
        {error && <p role="alert" className="break-words text-xs text-negative">{error}</p>}
        {result && <RadarResults result={result} onSelectHub={hub => { onSelectHub(hub); onOpenChange(false); }} />}
        <Button size="sm" type="submit" className="justify-self-start" disabled={busy}>
          {busy ? "扫描中…" : result || error ? "重新扫描" : "开始扫描"}
        </Button>
      </form>
    </DialogContent>
  </Dialog>;
}

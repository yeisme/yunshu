import { useState } from "react";
import { AnnualReview, type RenderChartExport, type ViewSpec } from "@/mygo";
import { useGo } from "@/lib/go";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatUserError } from "@/components/yunshu/EmptyState";

export function defaultRenderPeriod(view: string, today = new Date()): string {
  const year = String(today.getFullYear());
  return view === "annual_review" ? year : `${year}-${String(today.getMonth() + 1).padStart(2, "0")}`;
}

export function RenderPreview({ result, title }: { result: RenderChartExport; title: string }) {
  const src = `data:${result.mime_type};base64,${result.data_base64}`;
  return (
    <figure className="grid min-w-0 gap-2">
      <img src={src} alt={`${title}预览`} width={result.width} height={result.height} className="h-auto w-full rounded-md border border-border" />
      <figcaption className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="num">{result.width} × {result.height} · {(result.byte_size / 1024).toFixed(1)} KB</span>
        <Button asChild size="sm" variant="outline"><a href={src} download={result.filename}>下载长图</a></Button>
      </figcaption>
      {result.warnings?.length > 0 && (
        <ul aria-label="渲染提示" className="space-y-1 break-words text-xs text-warning">
          {result.warnings.map((warning, i) => <li key={i}>{warning}</li>)}
        </ul>
      )}
    </figure>
  );
}

function RenderViewForm({ selected }: { selected: ViewSpec }) {
  const annual = selected.view === "annual_review";
  const [period, setPeriod] = useState(() => defaultRenderPeriod(selected.view));
  const [theme, setTheme] = useState("light");
  const [format, setFormat] = useState("png");
  const [redact, setRedact] = useState(true);
  const [result, setResult] = useState<RenderChartExport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function generate() {
    if (busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await AnnualReview.renderChart(selected.view, selected.supports_period ? period : "", theme, format, redact));
    } catch (err) {
      setError(formatUserError(err, "生成长图").inlineText);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid min-w-0 content-start gap-3">
      <form
        onSubmit={(event) => { event.preventDefault(); void generate(); }}
        onChange={() => { setResult(null); setError(null); }}
      >
        <fieldset disabled={busy} className="grid min-w-0 gap-3 text-sm">
          {selected.supports_period && (
            <label className="grid min-w-0 gap-1 text-xs">
              {annual ? "年份" : "月份"}
              <Input type={annual ? "text" : "month"} inputMode={annual ? "numeric" : undefined} pattern={annual ? "[0-9]{4}" : undefined}
                required value={period} onChange={(event) => setPeriod(event.target.value)} />
            </label>
          )}
          <fieldset className="flex flex-wrap gap-3">
            <legend className="mb-1 text-xs">主题</legend>
            {[["light", "浅色"], ["dark", "深色"]].map(([value, label]) => (
              <label key={value} className="flex min-h-7 items-center gap-1.5">
                <input type="radio" name="render-theme" value={value} checked={theme === value} onChange={(e) => setTheme(e.target.value)} className="accent-primary" />{label}
              </label>
            ))}
          </fieldset>
          <fieldset className="flex flex-wrap gap-3">
            <legend className="mb-1 text-xs">格式</legend>
            {[["png", "高清长图"], ["svg", "矢量图"]].map(([value, label]) => (
              <label key={value} className="flex min-h-7 items-center gap-1.5">
                <input type="radio" name="render-format" value={value} checked={format === value} onChange={(e) => setFormat(e.target.value)} className="accent-primary" />{label}
              </label>
            ))}
          </fieldset>
          <label className="flex min-h-7 items-center gap-2 text-xs">
            <input type="checkbox" checked={redact} onChange={(e) => setRedact(e.target.checked)} className="accent-primary" />
            隐私脱敏：隐藏商户名与卡号后四位
          </label>
          <Button size="sm" type="submit" disabled={busy}>{busy ? "生成中…" : "生成预览"}</Button>
        </fieldset>
      </form>
      {error && <p role="alert" className="text-xs text-negative">{error}</p>}
      {result && <RenderPreview result={result} title={selected.title} />}
    </div>
  );
}

export function GalleryViews({ views }: { views: ViewSpec[] }) {
  const [view, setView] = useState(views[0]?.view);
  const selected = views.find((item) => item.view === view) ?? views[0];
  if (!selected) return <p className="text-sm text-muted-foreground">暂无可用视图</p>;
  return (
    <div className="grid min-w-0 gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div role="group" aria-label="财务视图" className="flex max-h-48 min-w-0 flex-col gap-1 overflow-y-auto sm:sticky sm:top-0 sm:max-h-[60svh]">
        {views.map((item) => (
          <Button type="button" size="sm" variant="ghost" key={item.view} aria-pressed={selected.view === item.view}
            className="h-auto flex-col items-start gap-0.5 whitespace-normal py-2 text-left aria-pressed:bg-muted"
            onClick={() => setView(item.view)}>
            <span className="font-medium">{item.title}</span>
            <span lang="en" className="text-xs text-muted-foreground">{item.subtitle}</span>
            <span className="text-xs font-normal text-muted-foreground">{item.description}</span>
          </Button>
        ))}
      </div>
      <RenderViewForm key={selected.view} selected={selected} />
    </div>
  );
}

export function GalleryContent() {
  const views = useGo(() => AnnualReview.listViews(), []);
  if (views.loading) return <p role="status" className="text-sm text-muted-foreground">加载中…</p>;
  if (views.error) return (
    <div className="space-y-2">
      <p role="alert" className="text-sm text-negative">{formatUserError(views.error, "读取财务视图").inlineText}</p>
      <Button type="button" size="sm" variant="outline" onClick={views.reload}>重试</Button>
    </div>
  );
  return <GalleryViews views={views.data ?? []} />;
}

export function RenderGalleryDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="max-h-[85svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="pr-8 text-base">离线财务长图画廊</DialogTitle>
          <DialogDescription className="text-xs">选择视图，在本机生成并下载财务长图。</DialogDescription>
        </DialogHeader>
        {open && <GalleryContent />}
      </DialogContent>
    </Dialog>
  );
}

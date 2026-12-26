import { useRef } from "react";
import { ChevronLeft, ChevronRight } from "@/lib/ink-icons";
import { DetentRuler } from "@/components/yunshu/motion";
import type { FolioNavigation } from "@/components/yunshu/folio";
import { money } from "@/lib/format";
import { reviewAmount } from "@/lib/month-review";
import { PRIVACY_MASK_TEXT } from "@/lib/privacy";
import type { MonthReview } from "@/mygo";

export function ReviewDock({ navigation: nav, review, masked, locked, onToggle }: {
  navigation: FolioNavigation;
  review?: MonthReview;
  masked: boolean;
  locked: boolean;
  onToggle: () => void;
}) {
  const labelRef = useRef<HTMLOutputElement>(null);
  const t = review?.totals;
  const amount = (value?: number) => !review || reviewAmount(review) == null ? "—" : masked ? PRIVACY_MASK_TEXT : money(value);
  const displays = [
    ["收入", amount(t?.income_minor)], ["退款", amount(t?.refund_minor)],
    ["收支结余", amount(t?.balance_minor)], ["待确认", t ? t.pending_count + " 笔" : "—"],
  ];
  const spread = nav.medium === "book";
  const id = nav.testId ?? "folio";
  const caption = (i: number) => `${String(i + 1).padStart(2, "0")} / ${String(nav.labels.length).padStart(2, "0")}　${nav.labels[i] ?? ""}`;
  const readable = (i: number) => spread ? `第 ${2 * i + 1} 至 ${2 * i + 2} 页，${nav.labels[i]}` : `第 ${i + 1} 页，${nav.labels[i]}`;
  return <div className="ys-print-dock" role="group" aria-label="账册控制台">
    <div className="ys-dock-readouts">
      {displays.map(([label, value]) => <div key={label}><span>{label}</span><b title={value}>{value}</b></div>)}
    </div>
    {nav.medium !== "scroll" && <div className="ys-dock-pages" data-testid={id + "-scrubber"}>
      <button type="button" aria-label={spread ? "上一跨页" : "上一页"} disabled={!nav.index}
        data-testid={id + (spread ? "-prev-spread" : "-eink-prev")} onClick={() => nav.step(-1)}>
        <ChevronLeft size={18} aria-hidden="true" />
      </button>
      <div className="ys-dock-lens">
        <output aria-live="polite" ref={labelRef} data-testid={id + (spread ? "-spread-counter" : "-eink-counter")}>
          {caption(nav.index)}
        </output>
        <DetentRuler surface="metal" min={0} max={Math.max(0, nav.labels.length - 1)}
          value={nav.index} minorPerMajor={7} ariaLabel="拖动翻页刻度" ariaValueText={readable} pageStep={1}
          data-testid={id + "-scrub-track"} data-mobile-scroll="folio-page-ruler"
          onScrub={value => {
            const next = Math.min(nav.labels.length - 1, Math.max(0, Math.round(value)));
            const text = caption(next);
            if (labelRef.current && labelRef.current.textContent !== text) labelRef.current.textContent = text;
          }} onCommit={nav.go} />
      </div>
      <button type="button" aria-label={spread ? "下一跨页" : "下一页"} disabled={nav.index >= nav.labels.length - 1}
        data-testid={id + (spread ? "-next-spread" : "-eink-next")} onClick={() => nav.step(1)}>
        <ChevronRight size={18} aria-hidden="true" />
      </button>
    </div>}
    <button type="button" role="switch" className="ys-dock-switch" aria-label="显示账册金额" aria-checked={!masked}
      title={locked ? "全局隐私遮罩已开启" : masked ? "显示金额" : "隐藏金额"} disabled={locked} onClick={onToggle}>
      <i aria-hidden="true" /><span>金额</span>
    </button>
  </div>;
}

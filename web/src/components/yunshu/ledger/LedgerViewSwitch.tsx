import { List } from "lucide-react";
import { CalendarDays } from "@/lib/ink-icons";

type Props = {
  view: "list" | "day" | "calendar";
  onList: () => void;
  onCalendar: () => void;
};

const viewButton = [
  "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground max-md:h-9",
  "aria-pressed:bg-[var(--ledger-selected)] aria-pressed:font-semibold aria-pressed:text-foreground aria-[pressed=false]:hover:bg-[var(--row-wash)]",
  "focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
].join(" ");

export function LedgerViewSwitch({ view, onList, onCalendar }: Props) {
  return (
    <div role="group" aria-label="切换流水视图"
      className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-[var(--ledger-canvas)] p-0.5">
      <button type="button" className={viewButton} aria-pressed={view !== "calendar"}
        data-testid="ledger-view-list" onClick={onList}>
        <List className="size-3.5" aria-hidden="true" />
        <span>{view === "day" ? "全部流水" : "列表"}</span>
      </button>
      <button type="button" className={viewButton} aria-pressed={view === "calendar"}
        data-testid="ledger-view-calendar" onClick={onCalendar}>
        <CalendarDays className="size-3.5" aria-hidden="true" />
        <span>月历</span>
      </button>
    </div>
  );
}

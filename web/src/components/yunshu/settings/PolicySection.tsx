import { CircleCheck, CircleHelp, Clock, Coins, Layers, Monitor, Moon, Palette, Scale, Sun, Timer } from "lucide-react";
import type { TodayData } from "@/mygo";
import { useTheme, type ThemeChoice } from "@/lib/theme";
import { money, timeHM } from "@/lib/format";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Section } from "@/components/yunshu/Section";

/** 口径六条：界面上每个数字都按这六条算，不可改。例子用当前数据集的真数。 */
export function PolicySection({ d, asOf }: { d: TodayData | null; asOf: string }) {
  const rules = [
    { icon: CircleCheck, title: "只算已确认", body: `待确认${d && d.pending.count ? ` ${money(d.pending.amount_minor)}（${d.pending.count} 笔）` : ""}、不计入、未来日期的账，一律不进合计` },
    { icon: Coins, title: "金额用整数「分」存", body: "只在显示时转元；浮点会毁账本" },
    { icon: Clock, title: "按北京时间切日、切月", body: "不按 UTC，也不按文件里的字符串前缀" },
    { icon: Timer, title: "合计不含未来", body: `今天的边界是现在（${timeHM(asOf)}），不是 23:59` },
    { icon: Layers, title: "一个指标只有一个算法", body: `今日、账本、订阅里的本月已确认${d?.mtd.total_minor != null ? ` ${money(d.mtd.total_minor)}` : ""} 是同一次计算（Go 侧 Ledger）` },
    {
      icon: CircleHelp,
      title: "不确定就显示不确定",
      body: d?.comparison.state === "not_comparable" ? `上月同期 0 条 → 「${d.comparison.reason}」，不编环比` : "缺来源的日子画缺口、不画 0；周期没凑齐两期就写「周期未知」",
    },
  ];
  return (
    <Section title="口径" icon={Scale} description="界面上每个数字都按这六条算，不可改">
      <ol className="grid gap-3 sm:grid-cols-2">
        {rules.map((r, i) => (
          <li key={r.title} className="flex gap-3 rounded-lg border p-3">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-foreground">
              <r.icon className="size-4" strokeWidth={1.75} aria-hidden />
            </span>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm font-semibold"><span className="num mr-1 text-muted-foreground">{i + 1}</span>{r.title}</span>
              <span className="text-xs leading-5 text-muted-foreground">{r.body}</span>
            </div>
          </li>
        ))}
      </ol>
    </Section>
  );
}

/** 外观：跟随系统 / 浅色 / 深色；图表颜色从同一套令牌派生，切换后立即跟着变。 */
export function AppearanceSection() {
  const { choice, resolved, setChoice } = useTheme();
  return (
    <Section title="外观" icon={Palette} description={`现在是${resolved === "dark" ? "深色" : "浅色"}${choice === "system" ? "（跟随系统 prefers-color-scheme）" : "（手动固定）"}；图表颜色跟着变`}>
      <ToggleGroup type="single" variant="outline" value={choice} onValueChange={(v) => v && setChoice(v as ThemeChoice)} aria-label="外观" className="w-full">
        <ToggleGroupItem value="system" className="flex-1"><Monitor className="size-4" strokeWidth={1.75} aria-hidden />跟随系统</ToggleGroupItem>
        <ToggleGroupItem value="light" className="flex-1"><Sun className="size-4" strokeWidth={1.75} aria-hidden />浅色</ToggleGroupItem>
        <ToggleGroupItem value="dark" className="flex-1"><Moon className="size-4" strokeWidth={1.75} aria-hidden />深色</ToggleGroupItem>
      </ToggleGroup>
    </Section>
  );
}

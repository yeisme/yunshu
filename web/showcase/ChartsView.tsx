import { useState } from "react";
import { CategoryParetoChart } from "@/components/yunshu/category/charts/ParetoChart";
import { CategoryWeekdayHeatmap } from "@/components/yunshu/category/charts/WeekdayHeatmap";
import { CashFlowSankeyChart } from "@/components/yunshu/charts/CashFlowSankeyChart";
import { LedgerDailyChart, MerchantCompareBars } from "@/components/yunshu/charts/LedgerCharts";
import { NetWorthChart } from "@/components/yunshu/charts/NetWorthChart";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { money } from "@/lib/format";
import { usePrivacy } from "@/lib/privacy";
import { benchmarks, categorySuite, ledger, merchantTotals, monthlyFlow, netWorth } from "./fixtures/charts";

export function ChartsView() {
  const { masked, setMasked } = usePrivacy();
  const [detail, setDetail] = useState<{ title: string; lines: string[] } | null>(null);
  function showCategory(id: string) {
    const row = categorySuite.weekdayHeatmap.rows.find((r) => r.categoryId === id);
    if (row)
      setDetail({
        title: row.name,
        lines: row.cells.map((c) => c.weekdayLabel + " · " + money(c.amountMinor)),
      });
  }
  return (
    <>
      <header className="page-intro">
        <h1>图表实验室</h1>
        <p>同一本账，从每日支出、月末净值和消费习惯三个角度读。</p>
      </header>
      {masked ? (
        <section className="mask-panel">
          <h2>金额已隐藏</h2>
          <p>****</p>
          <button onClick={() => setMasked(false)}>显示图表金额</button>
        </section>
      ) : (
        <>
          <section className="chart-section">
            <h2>九十天的日常支出</h2>
            <p>每月 5 日支付房租。切换纵轴比例，比较房租与其余日期的开销。</p>
            <LedgerDailyChart
              days={ledger.days}
              average={ledger.average}
              height={300}
              onDayClick={(d) =>
                setDetail({ title: d.date, lines: [d.count + " 笔支出", money(d.confirmed_minor)] })
              }
            />
          </section>
          <section className="exhibit">
            <div>
              <h2>往来商户</h2>
              <p>支出最多的八家商户，与前九十天对照。</p>
            </div>
            <MerchantCompareBars
              rows={merchantTotals.rows}
              prevCovered={merchantTotals.prevCovered}
              onMerchantClick={(r) =>
                setDetail({ title: r.merchant, lines: [r.count + " 笔支出", money(r.now_minor)] })
              }
            />
          </section>
          <div className="chart-pair">
            <section>
              <h2>十二个月的净值</h2>
              <NetWorthChart
                points={netWorth}
                onPointSelect={(_, p) =>
                  setDetail({
                    title: p.title,
                    lines: p.breakdown?.map((b) => b.label + " · " + b.value) ?? [],
                  })
                }
              />
            </section>
            <section>
              <h2>十一月资金流向</h2>
              <CashFlowSankeyChart entries={monthlyFlow} />
            </section>
          </div>
          <div className="chart-pair">
            <section>
              <h2>支出集中度</h2>
              <CategoryParetoChart suite={categorySuite} onSelectCategory={showCategory} />
            </section>
            <section>
              <h2>一周消费节律</h2>
              <CategoryWeekdayHeatmap
                suite={categorySuite}
                onSelectCategory={showCategory}
                onSelectCell={(r, c) =>
                  setDetail({
                    title: r.name + " · " + c.weekdayLabel,
                    lines: c.entries.length
                      ? c.entries.map(
                          (e) => e.business_date + " · " + e.merchant_name + " · " + money(e.amount_minor),
                        )
                      : ["当日无支出"],
                  })
                }
              />
            </section>
          </div>
        </>
      )}
      <section className="exhibit benchmarks">
        <div>
          <h2>账本引擎实测</h2>
          <p>50,000 条 SQLite 账目。耗时单位为毫秒。</p>
        </div>
        <table>
          <thead>
            <tr>
              {["查询", "原热查", "冷查", "热查", "提速"].map((t) => (
                <th key={t}>{t}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {benchmarks.map(([label, ...nums]) => (
              <tr key={label}>
                <th scope="row">{label}</th>
                {nums.map((v, i) => (
                  <td key={i}>{v}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <Dialog
        open={!masked && !!detail}
        onOpenChange={(open) => {
          if (!open) setDetail(null);
        }}
      >
        {detail && !masked && (
          <DialogContent>
            <DialogTitle>{detail.title}</DialogTitle>
            <DialogDescription>分类与金额明细</DialogDescription>
            <ul>
              {detail.lines.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

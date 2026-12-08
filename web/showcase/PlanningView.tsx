import { useMemo, useState } from "react";
import { LedgerCalendarView } from "@/components/yunshu/ledger/LedgerCalendarView";
import { money } from "@/lib/format";
import { usePrivacy } from "@/lib/privacy";
import { planningDays, planningMonth, planningSummaries } from "./fixtures/planning";
import { loanSchedule, type LoanMethod, type LoanMonth, type PrepaymentMode } from "./loanSchedule";

const wan = 1_000_000; // one 万元 in cents
// The sliders cap principal at 500 万元, well within the formatter's safe integer range.
const amount = (cents: bigint) => money(Number(cents));

function SpendingCalendar() {
  const [date, setDate] = useState(planningDays[0]!.date);
  const { masked } = usePrivacy();
  const selected = planningDays.find((day) => day.date === date)!;
  return (
    <section className="planning-calendar" aria-label="本月收支">
      {masked ? (
        <p className="mask-panel">日历金额已隐藏 · ****</p>
      ) : (
        <LedgerCalendarView
          month={planningMonth}
          days={planningSummaries}
          selectedDate={date}
          onSelectDate={setDate}
        />
      )}
      <aside aria-live="polite" data-testid="planning-day-detail">
        <h2>当日流水</h2>
        <time className="num" dateTime={date}>
          {date}
        </time>
        {selected.transactions.length === 0 ? (
          <p>当天没有流水。</p>
        ) : (
          <ul>
            {selected.transactions.map((row) => (
              <li key={row.merchant}>
                <span>
                  {row.merchant}
                  <small>{row.category}</small>
                </span>
                <b className="num">{masked ? "****" : money(row.minor, "CNY", { sign: true })}</b>
              </li>
            ))}
          </ul>
        )}
      </aside>
    </section>
  );
}

function Slider({
  label,
  min,
  max,
  value,
  display,
  onChange,
}: {
  label: string;
  min: number;
  max: number;
  value: number;
  display: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="loan-slider">
      <span>{label}</span>
      <output>{display}</output>
      <input
        type="range"
        aria-label={label}
        aria-valuetext={display}
        min={min}
        max={max}
        value={value}
        onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
      />
    </label>
  );
}

function AmortizationChart({
  original,
  adjusted,
  principal,
}: {
  original: LoanMonth[];
  adjusted: LoanMonth[];
  principal: bigint;
}) {
  const width = 640,
    height = 160;
  const maximum = Math.max(Number(principal), Number(original.at(-1)!.cumulativeInterest));
  function points(rows: LoanMonth[], key: "balance" | "cumulativeInterest") {
    const start = key === "balance" ? principal : 0n;
    return [start, ...rows.map((row) => row[key])]
      .map(
        (value, index) =>
          ((width * index) / original.length).toFixed(2) +
          "," +
          (height * (1 - Number(value) / maximum)).toFixed(2),
      )
      .join(" ");
  }
  return (
    <figure className="loan-chart">
      <figcaption>
        <strong>还款进度</strong>
        <span>实线为调整后，虚线为原计划</span>
      </figcaption>
      <div className="loan-legend">
        <span>剩余本金</span>
        <span>累计利息</span>
      </div>
      <small className="num">
        {(maximum / wan).toLocaleString("zh-CN", { maximumFractionDigits: 1 })} 万元
      </small>
      <svg
        viewBox={`0 -2 ${width} ${height + 4}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`原计划 ${original.length} 期，调整后 ${adjusted.length} 期。剩余本金与累计利息按月比较。`}
      >
        {[0, height / 2, height].map((y) => (
          <line key={y} x1="0" x2={width} y1={y} y2={y} stroke="var(--border)" />
        ))}
        {(["balance", "cumulativeInterest"] as const).map((key) => (
          <g key={key} fill="none" stroke={key === "balance" ? "var(--primary)" : "var(--state-positive)"}>
            <polyline
              points={points(original, key)}
              strokeDasharray="4 4"
              strokeWidth="1.5"
              vectorEffect="non-scaling-stroke"
            />
            <polyline points={points(adjusted, key)} strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
          </g>
        ))}
      </svg>
      <div className="loan-axis num">
        <span>0</span>
        <span>第 {original.length} 期</span>
      </div>
    </figure>
  );
}

function MortgageSimulator() {
  const { masked } = usePrivacy();
  const [principalWan, setPrincipal] = useState(150);
  const [annualBps, setRate] = useState(345);
  const [years, setYears] = useState(30);
  const [method, setMethod] = useState<LoanMethod>("equal_installment");
  const [prepayWan, setPrepay] = useState(20);
  const [selectedPeriod, setPeriod] = useState(24);
  const [mode, setMode] = useState<PrepaymentMode>("reduce_term");
  const terms = useMemo(
    () => ({
      principal: BigInt(principalWan * wan),
      annualBps: BigInt(annualBps),
      months: years * 12,
      method,
    }),
    [principalWan, annualBps, years, method],
  );
  const original = useMemo(() => loanSchedule(terms), [terms]);
  const period = Math.min(selectedPeriod, terms.months - 1);
  const remaining = original[period - 1]!.balance;
  const maxWan = Math.ceil(Number(remaining) / wan);
  const extra = BigInt(Math.min(prepayWan * wan, Number(remaining)));
  const adjusted = useMemo(
    () =>
      extra === 0n
        ? original
        : loanSchedule(terms, {
            period,
            amount: extra,
            mode,
            original,
          }),
    [terms, original, extra, period, mode],
  );
  const nextPayment = (row?: LoanMonth) => (row ? row.principal + row.interest : 0n);
  const saved = original.at(-1)!.cumulativeInterest - adjusted.at(-1)!.cumulativeInterest;
  return (
    <section className="exhibit mortgage">
      <div>
        <h2>提前还款试算</h2>
        <p>在当期月供扣款后偿还一笔本金，看看能少付多少利息。</p>
        <div className="loan-controls">
          {masked ? (
            <p>贷款总额　****</p>
          ) : (
            <Slider
              label="贷款总额"
              min={50}
              max={500}
              value={principalWan}
              display={principalWan + " 万元"}
              onChange={setPrincipal}
            />
          )}
          <Slider
            label="年利率"
            min={250}
            max={550}
            value={annualBps}
            display={(annualBps / 100).toFixed(2) + "%"}
            onChange={setRate}
          />
          <Slider
            label="贷款期限"
            min={10}
            max={30}
            value={years}
            display={years + " 年"}
            onChange={setYears}
          />
          <label>
            还款方式
            <select value={method} onChange={(e) => setMethod(e.target.value as LoanMethod)}>
              <option value="equal_installment">等额本息</option>
              <option value="equal_principal">等额本金</option>
            </select>
          </label>
          <Slider
            label="提前还款期数"
            min={1}
            max={terms.months - 1}
            value={period}
            display={`第 ${period} 期`}
            onChange={setPeriod}
          />
          {masked ? (
            <p>提前还款金额　****</p>
          ) : (
            <Slider
              label="提前还款金额"
              min={0}
              max={maxWan}
              value={Math.min(prepayWan, maxWan)}
              display={extra === remaining ? amount(extra) + "（结清）" : prepayWan + " 万元"}
              onChange={setPrepay}
            />
          )}
          <label>
            还款后
            <select value={mode} onChange={(e) => setMode(e.target.value as PrepaymentMode)}>
              <option value="reduce_term">缩短年限</option>
              <option value="reduce_payment">减少月供</option>
            </select>
          </label>
        </div>
      </div>
      <div>
        <dl className="loan-results" aria-live="polite">
          <div>
            <dt>节省总利息</dt>
            <dd data-testid="loan-interest-saved">{masked ? "****" : amount(saved)}</dd>
          </div>
          <div>
            <dt>缩短月数</dt>
            <dd>{original.length - adjusted.length} 个月</dd>
          </div>
          <div>
            <dt>原月供</dt>
            <dd>{masked ? "****" : amount(nextPayment(original[period]))}</dd>
          </div>
          <div>
            <dt>调整后月供</dt>
            <dd>{masked ? "****" : amount(nextPayment(adjusted[period]))}</dd>
          </div>
        </dl>
        <p className="loan-note">月供取第 {period + 1} 期，利息按月计至分。</p>
        {masked ? (
          <p className="mask-panel">还款曲线已隐藏 · ****</p>
        ) : (
          <AmortizationChart original={original} adjusted={adjusted} principal={terms.principal} />
        )}
      </div>
    </section>
  );
}

export function PlanningView() {
  return (
    <>
      <header className="page-intro">
        <h1>日历与规划</h1>
        <p>点选日期查看收支，调整贷款条件比较还款计划。</p>
      </header>
      <SpendingCalendar />
      <MortgageSimulator />
    </>
  );
}

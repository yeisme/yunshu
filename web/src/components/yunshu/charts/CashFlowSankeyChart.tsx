import { Fragment, useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import type { EntryRow } from "@/mygo";
import {
  accountDifference, buildCashFlowSankey, cashFlowCurrencies, flowSelection, paperFlowLayout,
  type CashFlowSankeyModel, type PaperBand, type SankeyNodeItem,
} from "@/lib/cashflow-sankey";
import { formatCurrencyAmount } from "@/lib/fx";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { ArrowUpRight, ChevronDown, Coins, CreditCard, Journal, Landmark, PiggyBank, X } from "@/lib/ink-icons";
import { sceneForEntry } from "@/lib/icon-semantics";
import { ChartDetailSheet } from "../ChartDetailSheet";
import { RowPrint } from "../RowPrint";
import { ChartEmptyState, useContainerWidth, useInsideButton } from "./shared";
import "@/styles/paper-flow.css";

interface FlowProps {
  entries: readonly EntryRow[];
  currency?: string;
  onCurrencyChange?: (currency: string) => void;
  height?: number;
  unit?: string;
  period?: string;
  onSelectCategoryId?: (id: string, direction: "income" | "expense") => void;
  onSelectEntry?: (entry: EntryRow) => void;
}

type Format = (minor: number) => string;

function figure(node: SankeyNodeItem) {
  if (node.id === "surplus") return PiggyBank;
  if (node.id === "deficit") return Coins;
  if (node.layer === "income") return sceneForEntry(node.name, node.categoryId, Coins);
  if (node.layer === "account") return sceneForEntry(node.name, null, /卡/.test(node.name) ? CreditCard : Landmark);
  return sceneForEntry(node.name, node.categoryId);
}

function amountText(node: SankeyNodeItem, fmt: Format) {
  if (node.layer !== "account") return fmt(node.valueMinor);
  return [node.inflow && "入 " + fmt(node.inflow), node.outflow && "出 " + fmt(node.outflow)].filter(Boolean).join(" · ");
}

function ticketCaption(node: SankeyNodeItem, fmt: Format) {
  return [node.name, amountText(node, fmt), node.layer === "reserve" ? "推算差额" : node.count + " 笔"].join(" · ");
}

function bandCaption({ from, to, link }: PaperBand, fmt: Format) {
  return [from.name + " → " + to.name, fmt(link.valueMinor), link.estimated ? "推算差额" : link.rows.length + " 笔"].join(" · ");
}

function Ticket({ node, fmt }: { node: SankeyNodeItem; fmt: Format }) {
  const Mark = figure(node);
  const account = node.layer === "account";
  const main = fmt(node.valueMinor);
  const length = main.length + (account ? 2 : 0);
  return <>
    <Mark className="ys-flow-drawing" strokeWidth={1.45} aria-hidden />
    <span className="ys-flow-copy" data-length={length > 19 ? "long" : length > 13 ? "wide" : undefined}>
      <strong>{node.name}{node.layer === "reserve" && <small>推算</small>}</strong>
      {account ? <>
        {!!node.inflow && <span className="num">入 {fmt(node.inflow)}</span>}
        {!!node.outflow && <span className="num">出 {fmt(node.outflow)}</span>}
      </> : <span className="num">{main}</span>}
    </span>
  </>;
}

function PaperSeal() {
  return <span className="ys-flow-seal" aria-hidden="true">已选</span>;
}

type Layout = ReturnType<typeof paperFlowLayout>;
interface DiagramProps {
  layout: Layout;
  fmt: Format;
  active: Set<string>;
  locked: string | null;
  hover: (id: string | null) => void;
  select: (id: string) => void;
  readOnly: boolean;
}

function PaperDiagram({ layout, fmt, active, locked, hover, select, readOnly }: DiagramProps) {
  const pattern = useId();
  const dimmed = (id: string) => active.size > 0 && !active.has(id) || undefined;
  const stamp = layout.bands.find(b => b.link.id === locked);
  const interact = (id: string, label: string) => readOnly ? { "aria-label": label } : {
    "aria-label": label, "aria-pressed": locked === id, tabIndex: 0, role: "button",
    onMouseEnter: () => hover(id), onMouseLeave: () => hover(null),
    onFocus: () => hover(id), onBlur: () => hover(null), onClick: () => select(id),
  };
  const titles = { source: "收入来源", account: "资金账户", destination: "支出与留存" };
  const Paper = readOnly ? "div" : "button";
  return <>
    <div className="ys-flow-headings" data-count={layout.columns.length}>
      {layout.columns.map((col, i) => <span key={col} data-col={col}>
        <i>0{i + 1}</i>{col === "destination" && !layout.tickets.some(t => t.node.id === "surplus") ? "支出分类" : titles[col]}
      </span>)}
    </div>
    <div className="ys-flow-diagram" style={{ height: layout.height }}>
      <svg width="100%" height={layout.height} className="ys-paper-bands" aria-label="账户收支连接" role="group">
        <defs>
          <pattern id={pattern} patternUnits="userSpaceOnUse" width="5" height="5">
            <path d="M-1 2L2 -1M0 6L6 0M4 7L7 4" stroke="currentColor" strokeWidth=".85" opacity=".32" />
          </pattern>
        </defs>
        {layout.bands.map(band => {
          const { link, path, width, from } = band;
          const text = bandCaption(band, fmt);
          return <g key={link.id} {...interact(link.id, text)}
            className="ys-paper-band" data-flow={link.estimated ? "estimate" : from.layer === "income" ? "in" : "out"}
            data-dim={dimmed(link.id)} data-lit={active.has(link.id) || undefined}
            onKeyDown={readOnly ? undefined : e => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                if (!e.repeat) select(link.id);
              }
            }}>
            <path d={path} strokeWidth={width + 2.8} className="ys-band-shadow" transform="translate(0 1.7)" />
            <path d={path} strokeWidth={width + 1.8} className="ys-band-edge" />
            <path d={path} strokeWidth={width} className="ys-band-paper" />
            <path d={path} strokeWidth={width} stroke={"url(#" + pattern + ")"} />
            <path d={path} className="ys-band-thread" strokeDasharray={link.estimated ? "5 5" : "1 5"} />
            <path d={path} stroke="transparent" strokeWidth={Math.max(13, width + 3)} pointerEvents="stroke" />
          </g>;
        })}
      </svg>
      {layout.tickets.map(({ node, x, y, width }) => (
        <Paper key={node.id} {...interact(node.id, ticketCaption(node, fmt))} type={readOnly ? undefined : "button"}
          className="ys-flow-ticket" data-layer={node.layer} data-dim={dimmed(node.id)} data-lit={active.has(node.id) || undefined}
          style={{ top: y, left: x, width }}>
          <Ticket node={node} fmt={fmt} />
          {locked === node.id && <PaperSeal />}
        </Paper>
      ))}
      {stamp && <span className="ys-band-stamp" style={{ top: stamp.midY, left: stamp.midX }}><PaperSeal /></span>}
    </div>
  </>;
}

function PocketAccounts({ layout, fmt, locked, select, onDetails }: DiagramProps & { onDetails?: () => void }) {
  const openLine = (id: string) => locked === id && <div className="ys-pocket-stub">
    <PaperSeal />
    {onDetails && <button type="button" className="ys-statement-action" onClick={onDetails}>
      查看明细 <ArrowUpRight size={15} aria-hidden /></button>}
    <button type="button" className="ys-flow-clear" onClick={() => select(id)} aria-label="取消选中"><X size={17} aria-hidden /></button>
  </div>;
  const accounts = layout.tickets.filter(t => t.node.layer === "account");
  const [opened, setOpened] = useState<string | null>(() => {
    const band = locked && layout.bands.find(b => b.link.id === locked);
    const account = band ? band.from.layer === "account" ? band.from : band.to : null;
    return account?.id ?? accounts.find(t => t.node.id === locked)?.node.id ?? accounts[0]?.node.id ?? null;
  });
  return <div className="ys-flow-pocket">
    {accounts.map(({ node }) => {
      const expanded = opened === node.id;
      return <section key={node.id} data-expanded={expanded}>
        <button type="button" className="ys-pocket-account" aria-expanded={expanded}
          onClick={() => { setOpened(expanded ? null : node.id); if (locked) select(locked); }}>
          <Ticket node={node} fmt={fmt} />
          <ChevronDown aria-hidden size={19} />
        </button>
        {expanded && <div className="ys-pocket-list">
          {(["target", "source"] as const).map(end => {
            const bands = layout.bands.filter(b => b.link[end] === node.id);
            if (!bands.length) return null;
            const incoming = end === "target";
            return <div key={end}>
              <h3>{incoming ? "流入" : "流出"}</h3>
              {bands.map(band => {
                const other = incoming ? band.from : band.to;
                const Mark = figure(other);
                return <Fragment key={band.link.id}><button type="button" aria-pressed={locked === band.link.id}
                  className="ys-pocket-line" onClick={() => select(band.link.id)}>
                  <Mark size={19} aria-hidden />
                  <span data-long={other.name.length > 15 || undefined}>{other.name}<small>{band.link.estimated ? "推算" : band.link.rows.length + " 笔"}</small></span>
                  <b className="num">{fmt(band.link.valueMinor)}</b>
                </button>{openLine(band.link.id)}</Fragment>;
              })}
            </div>;
          })}
          <button type="button" className="ys-account-action" onClick={() => select(node.id)} aria-pressed={locked === node.id}>
            账户收支 · {node.count} 笔 <ArrowUpRight size={16} aria-hidden />
          </button>
          {openLine(node.id)}
        </div>}
      </section>;
    })}
  </div>;
}

function FlowDetails({ layout, id, fmt, onClose, onSelectCategoryId, onSelectEntry }: Pick<FlowProps,
  "onSelectEntry" | "onSelectCategoryId"> & { layout: Layout; id: string; fmt: Format; onClose: () => void }) {
  const [limit, setLimit] = useState(20);
  const chosen = layout.tickets.find(t => t.node.id === id)?.node;
  const bands = layout.bands.filter(b => [b.link.id, b.from.id, b.to.id].includes(id));
  const band = bands[0];
  if (!band) return null;
  const rows = bands.flatMap(b => b.link.rows).sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
  const category = chosen ?? (band.from.layer === "income" ? band.from : band.to);
  const account = chosen?.layer === "account" ? chosen : null;
  const estimated = chosen ? chosen.layer === "reserve" : band.link.estimated;
  const title = chosen?.name ?? band.from.name + " → " + band.to.name;
  const sum = account ? accountDifference(account) : chosen?.valueMinor ?? band.link.valueMinor;
  const Mark = figure(chosen ?? category);
  return <ChartDetailSheet open onClose={onClose} title={title} size="md"
    subtitle={estimated ? "按账户收支推算" : rows.length + " 笔已确认账目"}
    headerLeading={<Mark size={28} aria-hidden />}
    collector={{ kicker: account ? "区间收支差额" : estimated ? "推算差额" : "已确认流向", title,
      primaryValue: fmt(sum), primarySub: account ? amountText(account, fmt) : undefined,
      backSummary: estimated ? "按账户分别计算收入与支出的差额，不能据此推断资金来源或账户余额。" : "原币统计，仅含已确认正额收入和支出。",
      backSpecs: [{ label: "范围", value: "已确认收支" }, { label: "排除", value: "转账、退款及未确认账目" },
        { label: "计算", value: account ? "收入减支出" : estimated ? "账户收支差额" : "逐笔原币相加" }] }}
    hideEvidenceSection>
    <div className="ys-flow-detail">
      {chosen && <dl>{bands.map(b => <div key={b.link.id}>
        <dt>{b.from.id === chosen.id ? "至 " + b.to.name : "从 " + b.from.name}
          <small>{b.link.estimated ? "推算" : b.link.rows.length + " 笔"}</small></dt>
        <dd className="num">{fmt(b.link.valueMinor)}</dd>
      </div>)}</dl>}
      {estimated && <p>各账户单独计算。支出超过收入的部分列作缺口，收入超过支出的部分列作留存。两者均为区间差额，不代表账户余额。</p>}
      {category.categoryId && onSelectCategoryId && <button type="button" className="ys-statement-action" onClick={() => {
        onClose();
        onSelectCategoryId(category.categoryId!, category.layer === "income" ? "income" : "expense");
      }}>查看{category.name}分类 <ArrowUpRight size={16} aria-hidden /></button>}
      {!!rows.length && <h3>收支明细 · {rows.length} 笔</h3>}
      {rows.slice(0, limit).map(row => <button type="button" key={row.entry_id} disabled={!onSelectEntry}
        className="ys-flow-entry" onClick={() => { onClose(); onSelectEntry?.(row); }}>
        <span>{row.merchant_name || row.category_name || "未标商户"}<small>{row.business_date} · {row.account_name}</small></span>
        <RowPrint merchant={row.merchant_name} categoryId={row.category_id} />
        <strong className="num">{row.direction === "income" ? "+" : "−"}{fmt(row.amount_minor)}</strong>
      </button>)}
      {rows.length > limit && <button type="button" className="ys-statement-action" onClick={() => setLimit(n => n + 20)}>
        继续查看 · 还有 {rows.length - limit} 笔
      </button>}
    </div>
  </ChartDetailSheet>;
}

function FlowPage({ model, width, height, masked, readOnly, onSelectCategoryId, onSelectEntry }: Pick<FlowProps,
  "onSelectEntry" | "onSelectCategoryId"> & {
  model: CashFlowSankeyModel; width: number; height: number; masked: boolean; readOnly: boolean;
}) {
  const [over, setOver] = useState<string | null>(null);
  const [lock, setLock] = useState<string | null>(null);
  const [details, setDetails] = useState(false);
  const pocket = width < 740 && !readOnly;
  const layout = useMemo(() => paperFlowLayout(model, width, height, masked), [model, width, height, masked]);
  const fmt = (minor: number) => masked ? PRIVACY_MASK_TEXT : formatCurrencyAmount(minor, model.currency);
  const id = lock ?? over;
  const selection = flowSelection(model, id);
  const band = layout.bands.find(b => b.link.id === id);
  const readout = selection.node ? ticketCaption(selection.node, fmt) : band ? bandCaption(band, fmt) : "";
  const clear = () => { setOver(null); setLock(null); setDetails(false); };
  useEffect(() => {
    if (id && !selection.adjacent.has(id)) clear();
  }, [id, model]);
  const select = (key: string) => { clear(); if (lock !== key) setLock(key); };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (details) return;
    if (e.key === "Escape" && id) { e.stopPropagation(); clear(); return; }
    if (!["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown"].includes(e.key)) return;
    const targets = [...e.currentTarget.querySelectorAll<HTMLElement>(".ys-flow-ticket, .ys-paper-band, .ys-pocket-account, .ys-pocket-line, .ys-account-action")];
    const i = targets.indexOf(e.target as HTMLElement);
    if (i < 0) return;
    e.preventDefault();
    const step = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1;
    targets[(i + step + targets.length) % targets.length]?.focus();
  };
  const props = { layout, fmt, active: selection.adjacent, locked: lock, hover: setOver, select, readOnly };
  return <div onKeyDown={keys}>
    <div className="ys-flow-sums">
      {model.mode === "income_to_expense" && <span>收入 <strong className="num">{fmt(model.totalIncomeMinor)}</strong></span>}
      <span>支出 <strong className="num">{fmt(model.totalExpenseMinor)}</strong></span>
      <span>{model.entryCount} 笔已确认</span>
    </div>
    {pocket ? <PocketAccounts {...props} onDetails={masked ? undefined : () => setDetails(true)} /> : <PaperDiagram {...props} />}
    {(!pocket || !lock || (selection.node && selection.node.layer !== "account")) &&
    <div className="ys-flow-readout" data-locked={!!lock && !!readout}>
      <span aria-live="polite">{readout || (pocket ? "展开账户，查看每笔收支去向" : "点选票签或纸带，查看收支明细")}</span>
      {lock && readout && <>
        {!masked && <button type="button" className="ys-statement-action" onClick={() => setDetails(true)}>
          查看明细 <ArrowUpRight size={15} aria-hidden /></button>}
        <button type="button" className="ys-flow-clear" onClick={clear} aria-label="取消选中"><X size={17} aria-hidden /></button>
      </>}
    </div>}
    <p className="ys-flow-footnote">{model.mode === "account_to_category" ? "本期未记录收入，仅列账户支出。" :
      !masked && model.links.some(l => l.estimated) ? "虚线表示各账户的收支差额。缺口与留存为推算值，不计入收支。" : ""}
      按原币统计，退款、转账和待确认账目除外。</p>
    {details && !masked && lock && <FlowDetails layout={layout} id={lock} fmt={fmt} onClose={() => setDetails(false)}
      onSelectCategoryId={onSelectCategoryId} onSelectEntry={onSelectEntry} />}
  </div>;
}

/** One printed spread per original currency. Remount interaction state at a
 * privacy, period or currency boundary so an old detail cannot survive it. */
export function CashFlowSankeyChart({ entries, height = 290, period, unit, onSelectCategoryId, onSelectEntry,
  currency: selectedCurrency, onCurrencyChange }: FlowProps) {
  const [ref, measured] = useContainerWidth<HTMLDivElement>();
  const readOnly = useInsideButton(ref);
  const { masked } = usePrivacy();
  const currencies = useMemo(() => cashFlowCurrencies(entries), [entries]);
  const [chosen, setChosen] = useState("");
  const currency = selectedCurrency ?? (currencies.includes(chosen) ? chosen : currencies[0] ?? "CNY");
  const model = useMemo(() => buildCashFlowSankey(entries, { currency, masked }), [entries, currency, masked]);
  const width = Math.round(measured || 920);
  return <div className="ys-flow-paper" data-testid="cashflow-sankey-chart">
    <div ref={ref}>
      <header className="ys-flow-heading">
        <h2><Journal size={24} aria-hidden />资金流向</h2>
        {period && <span className="num">{period}</span>}
        {currencies.length > 1 && !readOnly ? <div role="group" aria-label="按原币查看">
          {currencies.map(c => <button type="button" key={c} aria-pressed={currency === c} onClick={() => (onCurrencyChange ?? setChosen)(c)}>{c}</button>)}
        </div> : <span className="ys-flow-code">{currency}{unit && currency === "CNY" ? " · " + unit : ""}</span>}
      </header>
      {model.mode === "empty" ? <ChartEmptyState reason="本区间暂无已确认资金流向" detail="确认收入或支出后，这里会列出对应账户和分类。" /> :
        <FlowPage key={JSON.stringify([currency, period, masked, readOnly])} model={model}
          masked={masked} width={width} height={height} readOnly={readOnly}
          onSelectCategoryId={onSelectCategoryId} onSelectEntry={onSelectEntry} />}
    </div>
  </div>;
}

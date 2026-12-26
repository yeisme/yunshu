import { useLayoutEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Check,
  ChevronDown,
  CreditCard,
  Landmark,
  Layers,
  LayoutGrid,
  Repeat,
} from "@/lib/ink-icons";
import { ScrollText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FolioBook, FolioFullscreenDialog } from "@/components/yunshu/folio";
import { Notice } from "@/components/yunshu/kit/Notice";
import { SubNav } from "@/components/yunshu/kit/SubNav";
import { useMotionMode } from "@/lib/motion/use-motion";
import { cn } from "@/lib/utils";
import { FlipCard } from "./FlipCard";
import { GhostDeck } from "./GhostDeck";
import { ObjectDeck } from "./ObjectDeck";
import {
  ObjectSurface,
  type LinenCoverTone,
  type ObjectMaterial,
} from "./ObjectSurface";
import { createScrubChannel } from "./scrub-channel";

// 演示数据：仅用于设置页交互与版式预览，明确标注「演示」，不读写任何真实账本。
const DEMO_FOLIO_MARKDOWN = `---
title: 二〇二六 · 十二月家庭财务复盘与现金流备忘
kind: 演示文档
issue: 演示 · 2026.12
summary: 演示样本：体验多页翻阅、纸面阅读与表格排版效果（仅作展示，不计入账本统计）。
refs: 招行储蓄卡••2381（演示）, 支付宝账单（演示）, 中信悦卡••7706（演示）
---

## 卷一 · 本月收支总览与节奏判读

本月前十八日整体消费节奏平稳，日常餐饮与通勤支出均落在过去六个月的合理四分位区间之内。与十一月大促带来的集中采购不同，十二月尚未出现单笔超过两千元的非计划支出，资金留存速度明显改善。

:::kpi
本月演示支出 | ¥8,420.50 | 较上月 −11.8% | pos
演示净结余 | +¥14,280.00 | 储蓄率 62.9% | pos
30日待扣演示 | ¥1,964.00 | 含 2 笔年付 | warn
:::

:::pullquote
把账本做得清晰耐看，不是为了粉饰数字，而是让每一次复盘都慢下来——看见钱流向何处，也看见生活留下的节奏。
:::

从日度分布看，支出高峰集中在周末聚餐与冬季居家采购两天，其余工作日均维持在百元上下。十二月十七日存在一日外部账单尚未导入的缺口，在日格中以斜纹诚实标示，不作补零处理。

## 卷二 · 核心分类结构与明细表

按大类汇总演示期已确认流水，居住与餐饮两项合计占总支出 58.6%，与年度基准预算偏差控制在 3% 以内：

| 支出分类 | 本月实支 | 占总支出 | 预算余量 | 较上月同期 |
| --- | --- | --- | --- | --- |
| 居住与水电 | ¥3,200.00 | 38.0% | ¥0.00 | 0.0% |
| 餐饮与茶歇 | ¥1,735.50 | 20.6% | ¥1,864.50 | −14.2% |
| 交通与出行 | ¥920.00 | 10.9% | ¥480.00 | −6.5% |
| 居家与日用 | ¥1,148.00 | 13.6% | ¥652.00 | −28.4% |
| 数字订阅与工具 | ¥642.00 | 7.6% | ¥258.00 | +12.0% |
| 书籍与展演 | ¥775.00 | 9.3% | ¥225.00 | +4.8% |

:::callout 口径提示 · 演示样本
上表金额为离线演示数据，仅用于展示表格对齐与分页效果，不读取也不写入真实账本。
:::

## 卷三 · 订阅续费窗口与风险备忘

检视未来三十天周期性扣费票根，建议在扣费前七日完成使用频率复核：

- [x] **iCloud+ 2TB 家庭方案**：每月 12 日扣费 ¥68.00，本月已确认。
- [x] **宽带与移动话费套餐**：每月 15 日自动代扣 ¥169.00，口径一致。
- [ ] **Figma Professional 年付**：预计 01-03 扣费 USD 144，请确认是否继续保留席位。
- [ ] **音频播客年费会员**：预计 01-09 扣费 ¥248.00，近三月收听时长偏低。

> 经验法则：所有超过 ¥200 的年度订阅，建议提前开启「扣费前 7 日提醒」，并将停用决策记录到备注中。

---

## 卷四 · 下月预算校准与自动化规则建议

基于演示期商户归类命中率（91.2%），可新增两条确定性分类规则以减少待确认队列中的零碎条目：

\`\`\`yaml
rules:
  - match: "商户含「蓝瓶|Manner|Seesaw」"
    category: "餐饮与茶歇 / 咖啡"
    auto_confirm: true
  - match: "商户含「铁路12306」 && 金额 < 300"
    category: "交通与出行 / 城际"
    auto_confirm: true
\`\`\`

:::stamp
已确认 · 2026.12.18 | 云枢演示样本
:::
`;

const DEMO_CARDS = [
  { key: "cmb", bank: "招商银行", kind: "储蓄卡", last4: "2381", amount: "¥12,480.00", hue: 18 },
  { key: "alipay", bank: "支付宝", kind: "余额", last4: "0917", amount: "¥3,205.66", hue: 236 },
  { key: "wechat", bank: "微信", kind: "零钱", last4: "5520", amount: "¥861.30", hue: 150 },
  { key: "citic", bank: "中信银行", kind: "信用卡", last4: "7706", amount: "−¥2,014.90", hue: 352 },
  { key: "boc", bank: "中国银行", kind: "外币卡", last4: "4410", amount: "USD 420.00", hue: 268 },
] as const;

const DEMO_HOLDINGS = [
  { key: "hs300", name: "沪深 300 指数基金", code: "510300", value: "¥48,200", pnl: "+6.2%", up: true },
  { key: "bond", name: "中短债基金", code: "007540", value: "¥30,000", pnl: "+1.4%", up: true },
  { key: "gold", name: "黄金 ETF", code: "518880", value: "¥12,560", pnl: "−0.8%", up: false },
  { key: "nasdaq", name: "纳斯达克 100", code: "513100", value: "¥9,870", pnl: "+11.3%", up: true },
] as const;

const QUICK_PREVIEW_CARDS = [
  { key: "checking", title: "常用储蓄卡", meta: "尾号 2381 · 演示", amount: "¥12,480.00" },
  { key: "credit", title: "日常信用卡", meta: "尾号 7706 · 演示", amount: "−¥2,014.90" },
  { key: "cash", title: "备用现金", meta: "本地记录 · 演示", amount: "¥860.00" },
] as const;

const MOTION_STRENGTH_LABEL = {
  expressive: "弹簧过渡",
  subtle: "轻微过渡",
  reduced: "减少动态效果",
} as const;

const MATERIAL_SPECIMENS: readonly {
  material: ObjectMaterial;
  code: string;
  name: string;
  usage: string;
  badge: string;
}[] = [
  {
    material: "paper",
    code: "纸面",
    name: "浅纹纸面",
    usage: "阅读页面、账单明细与持仓凭证（受票根纸感开关控制）",
    badge: "默认",
  },
  {
    material: "linen",
    code: "布纹",
    name: "织布封面",
    usage: "细密织纹与压框，用于月度复盘封面与目标卡片",
    badge: "封面",
  },
  {
    material: "eink",
    code: "阅读",
    name: "柔和阅读面",
    usage: "低反光哑面与暖光调节，适合长文复盘与抽屉阅读",
    badge: "阅读",
  },
  {
    material: "enamel",
    code: "卡片",
    name: "平滑卡片面",
    usage: "按账户色相区分层次，用于银行卡包与快捷卡片",
    badge: "卡片",
  },
  {
    material: "porcelain",
    code: "说明",
    name: "背面说明面",
    usage: "总览日格与卡片背面的数据来源与口径说明",
    badge: "详情",
  },
  {
    material: "brass",
    code: "细节",
    name: "金属细节",
    usage: "凭证标签与装订夹等细小金属点缀",
    badge: "细节",
  },
];

const LINEN_TONES: readonly { value: LinenCoverTone; label: string }[] = [
  { value: "indigo", label: "青黛" },
  { value: "pine", label: "松墨" },
  { value: "hemp", label: "原麻" },
];

const ENAMEL_HUES: readonly { hue: number; label: string }[] = [
  { hue: 222, label: "钴蓝" },
  { hue: 162, label: "松青" },
  { hue: 352, label: "绛红" },
];

type ShowcaseView = "folio" | "materials" | "decks" | "desk";

export interface ObjectsShowcaseProps {
  /** 测试或直达查看完整示例时可预展开次级样册，默认收起以保持首屏简洁。 */
  defaultGalleryOpen?: boolean;
}

/**
 * 交互预览：首屏优先提供列表展开、卡片切换与按钮反馈三项直观试手，
 * 完整示例（翻页、材质、卡片、拖放与空态）收进次级折叠入口，全部使用演示数据。
 */
export function ObjectsShowcase({ defaultGalleryOpen = false }: ObjectsShowcaseProps = {}) {
  const effectiveMotion = useMotionMode();
  const [rowOpen, setRowOpen] = useState(false);
  const [quickCardIdx, setQuickCardIdx] = useState(0);
  const [feedbackCount, setFeedbackCount] = useState(0);
  const [galleryOpen, setGalleryOpen] = useState(defaultGalleryOpen);
  const [view, setView] = useState<ShowcaseView>("folio");
  const [folioFullscreen, setFolioFullscreen] = useState(false);
  const [linenTone, setLinenTone] = useState<LinenCoverTone>("indigo");
  const [enamelHue, setEnamelHue] = useState<number>(222);
  const [cardSel, setCardSel] = useState(0);
  const [holdSel, setHoldSel] = useState(0);
  const [flipped, setFlipped] = useState(false);

  const cardChannel = useMemo(() => createScrubChannel(DEMO_CARDS.map((_, i) => i)), []);
  const holdChannel = useMemo(() => createScrubChannel(DEMO_HOLDINGS.map((_, i) => i)), []);
  useLayoutEffect(() => () => cardChannel.stop(), [cardChannel]);
  useLayoutEffect(() => () => holdChannel.stop(), [holdChannel]);

  const activeQuickCard = QUICK_PREVIEW_CARDS[quickCardIdx] ?? QUICK_PREVIEW_CARDS[0];
  const transitionClass =
    effectiveMotion === "reduced"
      ? ""
      : effectiveMotion === "subtle"
        ? "transition-all duration-150 ease-out"
        : "transition-all duration-300 ease-out";

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="objects-showcase">
      <div
        className="grid grid-cols-1 gap-3 md:grid-cols-3"
        data-testid="objects-showcase-quick-preview"
      >
        {/* 1. 列表展开 */}
        <div className="flex flex-col gap-2 rounded-xl border border-border-hairline bg-card/60 p-3">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>列表展开</span>
            <span>{MOTION_STRENGTH_LABEL[effectiveMotion]}</span>
          </div>
          <button
            type="button"
            aria-expanded={rowOpen}
            aria-controls="objects-preview-row-detail"
            data-testid="objects-preview-expand"
            onClick={() => setRowOpen((open) => !open)}
            className={cn(
              "flex min-h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-border-hairline bg-background px-3 py-2 text-left text-xs text-foreground hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              transitionClass,
            )}
          >
            <span className="truncate font-medium">餐饮支出 · 演示</span>
            <span className="flex shrink-0 items-center gap-1.5">
              <span className="num font-medium">−¥48.00</span>
              <ChevronDown
                className={cn("size-3.5 text-muted-foreground", transitionClass, rowOpen && "rotate-180")}
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </span>
          </button>
          <div
            id="objects-preview-row-detail"
            hidden={!rowOpen}
            className="rounded-lg bg-muted/50 px-3 py-2 text-xs leading-relaxed text-muted-foreground"
          >
            来源：演示账单 · 展开与收起跟随当前过渡强度。
          </div>
        </div>

        {/* 2. 卡片切换 */}
        <div className="flex flex-col gap-2 rounded-xl border border-border-hairline bg-card/60 p-3">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>卡片切换</span>
            <div role="group" aria-label="切换示例卡片" className="inline-flex items-center gap-1">
              {QUICK_PREVIEW_CARDS.map((card, idx) => (
                <button
                  key={card.key}
                  type="button"
                  aria-pressed={quickCardIdx === idx}
                  data-testid={`objects-preview-card-${idx}`}
                  onClick={() => setQuickCardIdx(idx)}
                  className={cn(
                    "cursor-pointer rounded px-1.5 py-0.5 text-2xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                    transitionClass,
                    quickCardIdx === idx
                      ? "bg-primary/12 font-medium text-foreground"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  {idx + 1}
                </button>
              ))}
            </div>
          </div>
          <div
            data-testid="objects-preview-card-stage"
            className={cn(
              "flex min-h-[4.25rem] flex-col justify-between rounded-lg border border-border-hairline bg-background px-3 py-2.5",
              transitionClass,
            )}
          >
            <span className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate font-medium text-foreground">{activeQuickCard.title}</span>
              <span className="shrink-0 text-2xs text-muted-foreground">{activeQuickCard.meta}</span>
            </span>
            <span className="num text-base font-semibold tracking-tight text-foreground">
              {activeQuickCard.amount}
            </span>
          </div>
        </div>

        {/* 3. 按钮反馈 */}
        <div className="flex flex-col gap-2 rounded-xl border border-border-hairline bg-card/60 p-3">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>按钮反馈</span>
            <span className="num">{feedbackCount > 0 ? `已触发 ${feedbackCount} 次` : "点按体验"}</span>
          </div>
          <div className="flex flex-1 items-center justify-between gap-2">
            <Button
              type="button"
              size="sm"
              variant={feedbackCount % 2 === 1 ? "default" : "outline"}
              data-testid="objects-preview-button"
              onClick={() => setFeedbackCount((n) => n + 1)}
              className={cn("ys-btn-tactile min-h-9 flex-1", transitionClass)}
            >
              {feedbackCount % 2 === 1 ? (
                <>
                  <Check className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  已记录演示
                </>
              ) : (
                "点击体验反馈"
              )}
            </Button>
          </div>
        </div>
      </div>

      {/* 次级折叠入口：更多交互与版式示例 */}
      <div className="border-t border-border-hairline pt-2">
        <button
          type="button"
          aria-expanded={galleryOpen}
          aria-controls="objects-showcase-gallery"
          data-testid="objects-showcase-gallery-toggle"
          onClick={() => setGalleryOpen((open) => !open)}
          className="flex min-h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-md text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <span>{galleryOpen ? "收起更多示例（翻页、材质、卡片、拖放）" : "更多示例：翻页、材质、卡片与拖放"}</span>
          <ChevronDown
            className={cn("size-4 shrink-0", transitionClass, galleryOpen && "rotate-180")}
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </button>

        <div id="objects-showcase-gallery" hidden={!galleryOpen} className="mt-3 flex min-w-0 flex-col gap-4">
          {galleryOpen && (
            <>
              <SubNav
                ariaLabel="更多交互示例切换"
                testId="objects-showcase-nav"
                value={view}
                onChange={setView}
                options={[
                  { value: "folio", label: "翻页", icon: BookOpen },
                  { value: "materials", label: "材质", icon: Layers },
                  { value: "decks", label: "卡片", icon: CreditCard },
                  { value: "desk", label: "拖放与面板", icon: LayoutGrid },
                ]}
              />

              {view === "folio" && (
                <div className="flex min-w-0 flex-col gap-3" data-testid="objects-showcase-folio">
                  <p className="text-xs text-muted-foreground">
                    双页翻阅、柔和阅读与长文三种版式（可拖拽页缘翻页、展开目录与选中复制）· 演示
                  </p>
                  <FolioBook
                    content={DEMO_FOLIO_MARKDOWN}
                    allowFullscreen
                    onRequestFullscreen={() => setFolioFullscreen(true)}
                    testId="objects-showcase-folio-book"
                  />
                  <FolioFullscreenDialog
                    open={folioFullscreen}
                    onOpenChange={setFolioFullscreen}
                    content={DEMO_FOLIO_MARKDOWN}
                    meta={{ title: "二〇二六 · 十二月家庭财务复盘与现金流备忘（演示）", kind: "演示文档" }}
                    testId="objects-showcase-folio-dialog"
                  />
                </div>
              )}

              {view === "materials" && (
                <div className="flex min-w-0 flex-col gap-4" data-testid="objects-showcase-materials">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">
                      六种常用表面材质在浅色与深色模式下的呈现效果 · 演示
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <div role="group" aria-label="布纹封面色" className="inline-flex items-center gap-1">
                        <span className="text-2xs text-muted-foreground">封面</span>
                        {LINEN_TONES.map((t) => (
                          <Button
                            key={t.value}
                            type="button"
                            size="xs"
                            variant={linenTone === t.value ? "default" : "outline"}
                            aria-pressed={linenTone === t.value}
                            onClick={() => setLinenTone(t.value)}
                          >
                            {t.label}
                          </Button>
                        ))}
                      </div>
                      <div role="group" aria-label="卡片色相" className="inline-flex items-center gap-1">
                        <span className="text-2xs text-muted-foreground">卡片</span>
                        {ENAMEL_HUES.map((h) => (
                          <Button
                            key={h.hue}
                            type="button"
                            size="xs"
                            variant={enamelHue === h.hue ? "default" : "outline"}
                            aria-pressed={enamelHue === h.hue}
                            onClick={() => setEnamelHue(h.hue)}
                          >
                            {h.label}
                          </Button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {MATERIAL_SPECIMENS.map((spec) => (
                      <ObjectSurface
                        key={spec.material}
                        material={spec.material}
                        coverTone={spec.material === "linen" ? linenTone : undefined}
                        hue={spec.material === "enamel" ? enamelHue : undefined}
                        data-testid={`objects-showcase-mat-${spec.material}`}
                        className="flex min-h-36 flex-col justify-between p-4"
                      >
                        <div className="relative z-1 flex items-center justify-between gap-2">
                          <span className="text-2xs font-medium opacity-80">{spec.code}</span>
                          <span className="rounded-sm border border-current/25 px-1.5 py-0.5 text-2xs font-medium">
                            {spec.badge}
                          </span>
                        </div>
                        <div className="relative z-1 mt-4 space-y-1">
                          <p className="text-sm font-semibold">{spec.name}</p>
                          <p className="text-xs leading-relaxed opacity-85">{spec.usage}</p>
                        </div>
                      </ObjectSurface>
                    ))}
                  </div>
                </div>
              )}

              {view === "decks" && (
                <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                  <div className="flex min-w-0 flex-col gap-2">
                    <p className="text-xs text-muted-foreground">
                      账户卡片 · 支持拖放、滚轮或方向键左右切换 · 演示
                    </p>
                    <ObjectDeck
                      items={DEMO_CARDS}
                      getKey={(c) => c.key}
                      selected={cardSel}
                      channel={cardChannel}
                      onCommit={setCardSel}
                      shape="landscape"
                      centerLabel={(c) => `${c.bank}${c.kind}，演示`}
                      testIds={{ deck: "objects-showcase-wallet" }}
                      navLabels={{ prev: "上一张卡", next: "下一张卡" }}
                      renderFace={(c) => (
                        <ObjectSurface
                          material="enamel"
                          hue={c.hue}
                          className="flex size-full flex-col justify-between p-4 text-left"
                        >
                          <span className="relative z-1 flex items-center justify-between gap-2">
                            <span className="truncate text-sm font-semibold">{c.bank}</span>
                            <span className="shrink-0 text-2xs">{c.kind}</span>
                          </span>
                          <span className="num relative z-1 text-xl font-semibold tracking-tight">
                            {c.amount}
                          </span>
                          <span className="relative z-1 flex items-center justify-between text-2xs">
                            <span className="num tracking-widest">•••• {c.last4}</span>
                            <span>演示</span>
                          </span>
                        </ObjectSurface>
                      )}
                    />
                  </div>
                  <div className="flex min-w-0 flex-col gap-2">
                    <p className="text-xs text-muted-foreground">
                      持仓卡片 · 左右切换查看估值与涨跌 · 演示
                    </p>
                    <ObjectDeck
                      items={DEMO_HOLDINGS}
                      getKey={(h) => h.key}
                      selected={holdSel}
                      channel={holdChannel}
                      onCommit={setHoldSel}
                      shape="portrait"
                      centerLabel={(h) => `${h.name}持仓凭证，演示`}
                      testIds={{ deck: "objects-showcase-holdings" }}
                      navLabels={{ prev: "上一张凭证", next: "下一张凭证" }}
                      renderFace={(h) => (
                        <ObjectSurface material="paper" className="flex size-full flex-col p-5 text-left">
                          <span
                            className="relative z-1 text-2xs font-medium tracking-widest"
                            style={{ color: "var(--paper-ink-muted)" }}
                          >
                            持仓凭证 · 演示
                          </span>
                          <span className="relative z-1 mt-3 text-base font-semibold">{h.name}</span>
                          <span
                            className="num relative z-1 text-xs"
                            style={{ color: "var(--paper-ink-muted)" }}
                          >
                            {h.code}
                          </span>
                          <span
                            className="relative z-1 mt-auto flex flex-col gap-1 border-t border-dashed pt-3"
                            style={{ borderColor: "var(--perf-ink)" }}
                          >
                            <span className="num text-3xl font-semibold tracking-tight">{h.value}</span>
                            <span
                              className={
                                h.up
                                  ? "num text-xs font-medium text-positive"
                                  : "num text-xs font-medium text-negative"
                              }
                            >
                              浮动 {h.pnl}
                            </span>
                          </span>
                        </ObjectSurface>
                      )}
                    />
                  </div>
                </div>
              )}

              {view === "desk" && (
                <div className="flex flex-col gap-4">
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <GhostDeck
                      shape="portrait"
                      icon={Repeat}
                      objectLabel="订阅票根"
                      title="还没有订阅"
                      description="连续两期扣费后自动识别，也可以手动新建。"
                      actions={<Button size="sm">新建订阅</Button>}
                      testId="objects-showcase-ghost-portrait"
                    />
                    <GhostDeck
                      shape="landscape"
                      icon={CreditCard}
                      objectLabel="银行卡"
                      title="还没有账户"
                      description="添加第一张卡后，这里会变成可翻动的卡包。"
                      actions={
                        <Button size="sm" variant="outline">
                          添加账户
                        </Button>
                      }
                      testId="objects-showcase-ghost-landscape"
                    />
                  </div>

                  <Notice
                    tone="warning"
                    title="本月 17 天中 1 天未覆盖"
                    points={[
                      "12-17 未覆盖",
                      "上月同期 11-01–11-17 未覆盖",
                      "手工记账 20 天",
                      "支付宝至 12-10",
                    ]}
                    action={
                      <Button size="xs" variant="ghost">
                        看来源
                      </Button>
                    }
                    detail={
                      <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
                        <li>本月合计只算已覆盖的 16 天，缺口日不补 0。</li>
                        <li>上月同期 11-01–11-17 没有来源覆盖，所以「比上月同期」暂不可比。</li>
                        <li>手工记账按天建源，已合并为一个来源，不算滞后。</li>
                      </ul>
                    }
                    testId="objects-showcase-notice"
                  />

                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div className="flex flex-col items-start gap-3">
                      <p className="text-xs text-muted-foreground">翻面 · 正面金额 / 背面口径</p>
                      <FlipCard
                        flipped={flipped}
                        className="w-full max-w-xs"
                        front={
                          <ObjectSurface material="paper" className="flex h-44 flex-col p-4">
                            <span className="relative z-1 flex items-center gap-2 text-sm font-semibold">
                              <ScrollText className="size-4" strokeWidth={1.75} aria-hidden="true" />
                              楼下面馆
                            </span>
                            <span className="num relative z-1 mt-auto text-3xl font-semibold">−¥28.50</span>
                            <span
                              className="relative z-1 text-2xs"
                              style={{ color: "var(--paper-ink-muted)" }}
                            >
                              11-27 15:50 · 餐饮 · 演示
                            </span>
                          </ObjectSurface>
                        }
                        back={
                          <ObjectSurface material="porcelain" className="flex h-44 flex-col gap-1.5 p-4 text-xs">
                            <span className="flex items-center gap-2 text-sm font-semibold">
                              <Landmark className="size-4" strokeWidth={1.75} aria-hidden="true" />
                              来源与口径
                            </span>
                            <span>来源：招商银行储蓄卡 CSV（11-01 至 11-30）</span>
                            <span>状态：已确认，计入本月支出</span>
                            <span>业务日按北京时间切分</span>
                          </ObjectSurface>
                        }
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-pressed={flipped}
                        onClick={() => setFlipped((v) => !v)}
                      >
                        {flipped ? "翻回正面" : "翻面看口径"}
                      </Button>
                    </div>
                    <div className="flex flex-col gap-3">
                      <p className="text-xs text-muted-foreground">分页切换演示</p>
                      <SubNav
                        ariaLabel="演示分页切换"
                        value={view}
                        onChange={setView}
                        options={[
                          { value: "folio", label: "翻页" },
                          { value: "materials", label: "材质" },
                          { value: "decks", label: "卡片" },
                          { value: "desk", label: "拖放与面板", badge: 3 },
                        ]}
                      />
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

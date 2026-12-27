import { useLayoutEffect, useMemo, useState } from "react";
import { BookOpen, CreditCard, Landmark, LayoutGrid, Repeat, Layers } from "@/lib/ink-icons";
import { ScrollText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FolioBook, FolioFullscreenDialog } from "@/components/yunshu/folio";
import { Notice } from "@/components/yunshu/kit/Notice";
import { SubNav } from "@/components/yunshu/kit/SubNav";
import { FlipCard } from "./FlipCard";
import { GhostDeck } from "./GhostDeck";
import { ObjectDeck } from "./ObjectDeck";
import {
  ObjectSurface,
  type LinenCoverTone,
  type ObjectMaterial,
} from "./ObjectSurface";
import { createScrubChannel } from "./scrub-channel";

// 演示数据：只用于「动效预览 · 云枢 V4 六材器物馆」，界面上明确标注「演示」，绝不进入任何真实统计。
const DEMO_FOLIO_MARKDOWN = `---
title: 二〇二六 · 十二月家庭财务复盘与现金流备忘
kind: 演示样册
issue: DEMO VOL.12 · 2026.12.18
summary: 演示样本：展示精装对开书 3D 脊折翻页、电纸书暖前光、宋版三线表与离屏自动分页（仅作展示，不计入账本统计）。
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
把账本做成可翻阅的器物，不是为了粉饰数字，而是让每一次复盘都慢下来——看见钱流向何处，也看见生活留下的纹理。
:::

从日度分布看，支出高峰集中在周末聚餐与冬季居家采购两天，其余工作日均维持在百元上下。十二月十七日存在一日外部账单尚未导入的缺口，在日格中以斜纹诚实标示，不作补零处理。

## 卷二 · 核心分类结构与三线账册表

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
上表金额为 V4 器物馆离线演示数据，仅用于验证 Booktabs 三线表、等宽数值右对齐与自动续表能力，不读取亦不写入真实账本。
:::

## 卷三 · 订阅续费窗口与风险备忘

检视未来三十天周期性扣费票根，建议在扣费前七日完成使用频率复核：

- [x] **iCloud+ 2TB 家庭方案**：每月 12 日扣费 ¥68.00，本月已落印确认。
- [x] **宽带与移动话费套餐**：每月 15 日自动代扣 ¥169.00，口径一致。
- [ ] **Figma Professional 年付**：预计 01-03 扣费 USD 144，请确认是否继续保留席位。
- [ ] **音频播客年费会员**：预计 01-09 扣费 ¥248.00，近三月收听时长偏低。

> 经验法则：所有超过 ¥200 的年度订阅，建议提前开启「扣费前 7 日提醒」，并将停用决策记录到票根背面。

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
已确认 · 2026.12.18 | 云枢 V4 器物馆样册（演示）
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

const MATERIAL_SPECIMENS: readonly {
  material: ObjectMaterial;
  code: string;
  name: string;
  usage: string;
  badge: string;
}[] = [
  {
    material: "paper",
    code: "01 · PAPER",
    name: "宣纸",
    usage: "书册内页、齿孔小票、账页与持仓凭证（受纸感开关控制）",
    badge: "基础",
  },
  {
    material: "linen",
    code: "02 · LINEN",
    name: "麻布精装",
    usage: "正交经纬织纹与盲压内框，用于精装书封、线装脊边与愿景画框",
    badge: "V4 新增",
  },
  {
    material: "eink",
    code: "03 · E-INK",
    name: "墨水屏",
    usage: "哑光机壳内陷屏面与暖前光调节，窄屏与抽屉天然承接",
    badge: "V4 新增",
  },
  {
    material: "enamel",
    code: "04 · ENAMEL",
    name: "珐琅",
    usage: "品牌色相锁明度与斜光釉面，用于账户银行卡包与钥匙卡",
    badge: "基础",
  },
  {
    material: "porcelain",
    code: "05 · PORCELAIN",
    name: "瓷釉",
    usage: "总览日格与全部 FlipCard 背面来源口径层",
    badge: "基础",
  },
  {
    material: "brass",
    code: "06 · BRASS",
    name: "拉丝黄铜",
    usage: "预算信封绕线扣、凭证铭牌与装订夹金属细节",
    badge: "V4 新增",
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

/**
 * 「云枢 V4 六材器物馆」：在设置 → 动效预览里直接体验 UI-SYSTEM-V4 精装书册引擎、
 * 六材物理标本、器物卡组以及台面与幽灵态（全部使用演示数据）。
 */
export function ObjectsShowcase() {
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

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="objects-showcase">
      <SubNav
        ariaLabel="云枢 V4 六材器物馆切换"
        testId="objects-showcase-nav"
        value={view}
        onChange={setView}
        options={[
          { value: "folio", label: "精装书册样册", icon: BookOpen },
          { value: "materials", label: "六材标本台", icon: Layers },
          { value: "decks", label: "器物卡组", icon: CreditCard },
          { value: "desk", label: "台面与幽灵态", icon: LayoutGrid },
        ]}
      />

      {view === "folio" && (
        <div className="flex min-w-0 flex-col gap-3" data-testid="objects-showcase-folio">
          <p className="text-xs text-muted-foreground">
            精装对开书 / 墨水屏电纸书 / 长卷三介质实时翻阅（拖拽外侧页缘 3D 脊折翻页、点顶部朱砂丝带展开目录、正文原生可选复制）· 演示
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
            meta={{ title: "二〇二六 · 十二月家庭财务复盘与现金流备忘（演示）", kind: "演示样册" }}
            testId="objects-showcase-folio-dialog"
          />
        </div>
      )}

      {view === "materials" && (
        <div className="flex min-w-0 flex-col gap-4" data-testid="objects-showcase-materials">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              UI-SYSTEM-V4 六材物理表面标本（纸 / 麻布 / 墨水屏 / 珐琅 / 瓷 / 拉丝黄铜 · 亮暗双主题校准）· 演示
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <div role="group" aria-label="麻布布封演示色" className="inline-flex items-center gap-1">
                <span className="text-2xs text-muted-foreground">布封</span>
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
              <div role="group" aria-label="珐琅色相演示" className="inline-flex items-center gap-1">
                <span className="text-2xs text-muted-foreground">珐琅</span>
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
                  <span className="num text-2xs font-medium tracking-wider opacity-80">
                    {spec.code}
                  </span>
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
              卡包 · 横幅珐琅（拖动 / 滚轮 / ←→ 翻卡，静止 1.5 秒后轻浮动）· 演示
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
              持仓凭证 · 竖幅纸（与订阅票根同一套引擎）· 演示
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
              <p className="text-xs text-muted-foreground">翻面 · 正面器物 / 背面口径</p>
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
              <p className="text-xs text-muted-foreground">
                二级切换 · SubNav（顶栏与页内同一个控件）
              </p>
              <SubNav
                ariaLabel="演示二级切换"
                value={view}
                onChange={setView}
                options={[
                  { value: "folio", label: "精装书册样册" },
                  { value: "materials", label: "六材标本台" },
                  { value: "decks", label: "器物卡组" },
                  { value: "desk", label: "台面与幽灵态", badge: 3 },
                ]}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

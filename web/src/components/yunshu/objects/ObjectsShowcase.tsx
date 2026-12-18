import { useLayoutEffect, useMemo, useState } from "react";
import { CreditCard, Landmark, Repeat, ScrollText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/yunshu/kit/Notice";
import { SubNav } from "@/components/yunshu/kit/SubNav";
import { FlipCard } from "./FlipCard";
import { GhostDeck } from "./GhostDeck";
import { ObjectDeck } from "./ObjectDeck";
import { ObjectSurface } from "./ObjectSurface";
import { createScrubChannel } from "./scrub-channel";

// 演示数据：只用于「动效预览」，界面上明确标注「演示」，不进入任何统计。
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

type ShowcaseView = "decks" | "ghost" | "desk";

/**
 * 「动效预览 · 器物与台面」：在设置页里直接体验 UI-SYSTEM-V3 的器物引擎与台面组件（演示数据）。
 */
export function ObjectsShowcase() {
  const [view, setView] = useState<ShowcaseView>("decks");
  const [cardSel, setCardSel] = useState(0);
  const [holdSel, setHoldSel] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const cardChannel = useMemo(() => createScrubChannel(DEMO_CARDS.map((_, i) => i)), []);
  const holdChannel = useMemo(() => createScrubChannel(DEMO_HOLDINGS.map((_, i) => i)), []);
  useLayoutEffect(() => () => cardChannel.stop(), [cardChannel]);
  useLayoutEffect(() => () => holdChannel.stop(), [holdChannel]);

  return (
    <div className="flex flex-col gap-4" data-testid="objects-showcase">
      <SubNav
        ariaLabel="器物与台面演示"
        testId="objects-showcase-nav"
        value={view}
        onChange={setView}
        options={[
          { value: "decks", label: "器物卡组" },
          { value: "ghost", label: "幽灵器物" },
          { value: "desk", label: "台面组件" },
        ]}
      />

      {view === "decks" && (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-2">
            <p className="text-xs text-muted-foreground">卡包 · 横幅珐琅（拖动 / 滚轮 / ←→ 翻卡，静止 1.5 秒后轻浮动）· 演示</p>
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
                <ObjectSurface material="enamel" hue={c.hue} className="flex size-full flex-col justify-between p-4 text-left">
                  <span className="relative z-1 flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-semibold">{c.bank}</span>
                    <span className="shrink-0 text-2xs">{c.kind}</span>
                  </span>
                  <span className="num relative z-1 text-xl font-semibold tracking-tight">{c.amount}</span>
                  <span className="relative z-1 flex items-center justify-between text-2xs">
                    <span className="num tracking-widest">•••• {c.last4}</span>
                    <span>演示</span>
                  </span>
                </ObjectSurface>
              )}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <p className="text-xs text-muted-foreground">持仓凭证 · 竖幅纸（与订阅票根同一套引擎）· 演示</p>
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
                  <span className="relative z-1 text-2xs font-medium tracking-widest" style={{ color: "var(--paper-ink-muted)" }}>
                    持仓凭证 · 演示
                  </span>
                  <span className="relative z-1 mt-3 text-base font-semibold">{h.name}</span>
                  <span className="num relative z-1 text-xs" style={{ color: "var(--paper-ink-muted)" }}>
                    {h.code}
                  </span>
                  <span className="relative z-1 mt-auto flex flex-col gap-1 border-t border-dashed pt-3" style={{ borderColor: "var(--perf-ink)" }}>
                    <span className="num text-3xl font-semibold tracking-tight">{h.value}</span>
                    <span className={h.up ? "num text-xs font-medium text-positive" : "num text-xs font-medium text-negative"}>
                      浮动 {h.pnl}
                    </span>
                  </span>
                </ObjectSurface>
              )}
            />
          </div>
        </div>
      )}

      {view === "ghost" && (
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
            actions={<Button size="sm" variant="outline">添加账户</Button>}
            testId="objects-showcase-ghost-landscape"
          />
        </div>
      )}

      {view === "desk" && (
        <div className="flex flex-col gap-4">
          <Notice
            tone="warning"
            title="本月 17 天中 1 天未覆盖"
            points={["12-17 未覆盖", "上月同期 11-01–11-17 未覆盖", "手工记账 20 天", "支付宝至 12-10"]}
            action={<Button size="xs" variant="ghost">看来源</Button>}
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
                    <span className="relative z-1 text-2xs" style={{ color: "var(--paper-ink-muted)" }}>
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
              <Button type="button" size="sm" variant="outline" aria-pressed={flipped} onClick={() => setFlipped((v) => !v)}>
                {flipped ? "翻回正面" : "翻面看口径"}
              </Button>
            </div>
            <div className="flex flex-col gap-3">
              <p className="text-xs text-muted-foreground">二级切换 · SubNav（顶栏与页内同一个控件）</p>
              <SubNav
                ariaLabel="演示二级切换"
                value={view}
                onChange={setView}
                options={[
                  { value: "decks", label: "器物卡组" },
                  { value: "ghost", label: "幽灵器物" },
                  { value: "desk", label: "台面组件", badge: 3 },
                ]}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

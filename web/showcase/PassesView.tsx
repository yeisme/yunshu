import { useMemo, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { InteractiveCardWallet } from "@/components/yunshu/balance/InteractiveCardWallet";
import { DateRulerScrubber } from "@/components/yunshu/subscription/DateRulerScrubber";
import {
  SubscriptionTicketDeck,
  ticketAmount,
  type DeckTicketFace,
} from "@/components/yunshu/subscription/SubscriptionTicketDeck";
import { DeckPaginationDots } from "@/components/yunshu/subscription/SubscriptionTicketHero";
import { createScrubChannel, dateLabel } from "@/components/yunshu/subscription/scrub-channel";
import { resolveBrandCardTheme } from "@/lib/brand-cards";
import { formatCurrencyAmount } from "@/lib/fx";
import { usePrivacy } from "@/lib/privacy";
import type { AssetValuation } from "@/mygo";
import { asOf, subscriptions } from "./fixtures/subscriptions";
import { appearances, wallet } from "./fixtures/wallet";

export function TicketViewer({ tickets, ruler = false }: { tickets: DeckTicketFace[]; ruler?: boolean }) {
  const [selected, onCommit] = useState(0);
  const [detail, setDetail] = useState<DeckTicketFace | null>(null);
  const { masked } = usePrivacy();
  const channel = useMemo(() => createScrubChannel(tickets.map((t) => t.dayOffset)), [tickets]);
  const themes = useMemo(() => tickets.map((t) => resolveBrandCardTheme(t.merchant_name)), [tickets]);
  const control = { channel, selected, onCommit, tickets };
  return (
    <div className="ticket-viewer">
      <SubscriptionTicketDeck
        {...control}
        onOpen={(id) => setDetail(tickets.find((t) => t.subscription_id === id) ?? null)}
      />
      <DeckPaginationDots
        {...control}
        masked={masked}
        themes={themes}
        activeTheme={themes[selected] ?? null}
      />
      {ruler && <DateRulerScrubber {...control} asOf={asOf} />}
      <Dialog
        open={detail !== null}
        onOpenChange={(open) => {
          if (!open) setDetail(null);
        }}
      >
        {detail && (
          <DialogContent>
            <DialogTitle>{detail.merchant_name}</DialogTitle>
            <DialogDescription>
              {detail.plan_name} · {dateLabel(detail.date)}
            </DialogDescription>
            <p className="detail-amount">{masked ? "****" : ticketAmount(detail, false)}</p>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
export function PassesView() {
  const [asset, setAsset] = useState<AssetValuation | null>(null);
  const { masked } = usePrivacy();
  return (
    <>
      <header className="page-intro">
        <h1>票根与卡包</h1>
        <p>沿日期翻阅扣费，再打开一张账户卡对账。</p>
      </header>
      <section className="exhibit">
        <div>
          <h2>十二月扣费日历</h2>
          <p>拖动标尺或按方向键翻阅 12 张票根。再次点按同一天，可切换当日的订阅。</p>
        </div>
        <TicketViewer tickets={subscriptions} ruler />
      </section>
      <section className="exhibit">
        <div>
          <h2>随身卡包</h2>
          <p>点开卡片，查看本期账单、未出账金额与外币估值日期。</p>
        </div>
        <InteractiveCardWallet cards={wallet} appearances={appearances} onViewAsset={setAsset} />
      </section>
      <Dialog
        open={asset !== null}
        onOpenChange={(open) => {
          if (!open) setAsset(null);
        }}
      >
        {asset && (
          <DialogContent>
            <DialogTitle>{asset.name}</DialogTitle>
            <DialogDescription>{asset.valuation_at} · 对账单估值</DialogDescription>
            <p className="detail-amount">
              {masked
                ? "****"
                : formatCurrencyAmount(
                    asset.original_value_minor ?? asset.market_value_minor,
                    asset.currency,
                  )}
            </p>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

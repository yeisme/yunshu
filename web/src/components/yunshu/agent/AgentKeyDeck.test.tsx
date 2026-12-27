import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import {
  AgentKeyCardBack,
  AgentKeyCardFront,
  AgentKeyDeck,
  CREDENTIAL_KIND_HUE,
  computeQuotaScale,
  formatAuditActionBadge,
  formatExpiryNote,
  formatNetworkZones,
  formatPermissionBoundary,
  formatPermissionTokens,
  resolveCredentialHue,
  sanitizeDeckText,
  statusStampLabel,
  type AgentDeckCardItem,
} from "./AgentKeyDeck";

const NOW = new Date("2026-12-17T12:00:00Z");

const SAMPLE_CARDS: AgentDeckCardItem[] = [
  {
    id: "key-mcp-1",
    name: "Claude 桌面账本助手",
    kind: "mcp",
    keyPrefix: "ys_mcp_…7a9c",
    status: "active",
    scopes: ["R", "D"],
    online: true,
    quotaUsed: 42,
    quotaLimit: 200,
    expiresAt: "2026-12-31T12:00:00Z",
    allowedTools: [
      "yunshu.ledger.query",
      "yunshu.ledger.draft",
      "yunshu.reports.generate",
      "yunshu.subscriptions.list",
      "yunshu.cashflow.forecast",
    ],
    allowedAccounts: ["招行储蓄卡", "支付宝", "微信零钱", "中信信用卡"],
    allowedZones: ["lan", "tailscale"],
    recentAudit: [
      { id: "a1", action: "ledger.draft", summary: "创建草稿 · 楼下面馆", occurredAt: "2026-12-17T11:30:00Z" },
      { id: "a2", action: "ledger.query", summary: "查询 12 月账目", occurredAt: "2026-12-17T10:15:00Z" },
      { id: "a3", action: "reports.generate", summary: "生成月度支出报表", occurredAt: "2026-12-16T20:00:00Z" },
      { id: "a4", action: "extra.hidden", summary: "第 4 条不应在背面显示", occurredAt: "2026-12-15T18:00:00Z" },
    ],
  },
  {
    id: "key-cli-2",
    name: "个人终端脚本",
    kind: "cli",
    keyPrefix: "ys_cli_…21ef",
    status: "paused",
    scopes: ["R", "D", "C"],
    online: false,
    quotaUsed: 180,
    quotaLimit: 200,
    expiresAt: null,
    allowedCommands: ["status", "entries", "draft"],
    allowedZones: ["loopback"],
    stampedAt: "12.17",
  },
  {
    id: "key-both-3",
    name: "全通道工作流",
    kind: "both",
    status: "tripped",
    scopes: ["R", "D"],
    quotaUsed: 200,
    quotaLimit: 200,
    expiresAt: "2026-12-17T18:00:00Z",
    allowedZones: ["lan", "tailscale", "public"],
  },
  {
    id: "tok-ingress-4",
    name: "iOS 快捷指令收件",
    kind: "ingress",
    keyPrefix: "yst_…9b01",
    status: "revoked",
    scopes: ["D"],
    allowedAccounts: ["微信零钱"],
    allowedZones: ["public"],
  },
  {
    id: "pass-guest-5",
    name: "税务顾问只读",
    kind: "guest_pass",
    keyPrefix: "ysg_…44cd",
    status: "expired",
    scopes: ["R"],
    usesUsed: 5,
    maxUses: 5,
    expiresAt: "2026-12-10T00:00:00Z",
    allowedAccounts: ["招行储蓄卡"],
    allowedZones: ["public"],
  },
];

describe("AgentKeyDeck helpers", () => {
  test("assigns disciplined V3 enamel hues across all 5 credential kinds", () => {
    expect(CREDENTIAL_KIND_HUE).toEqual({
      mcp: 245,
      cli: 198,
      both: 278,
      ingress: 156,
      guest_pass: 38,
    });
    expect(resolveCredentialHue("mcp")).toBe(245);
    expect(resolveCredentialHue("cli")).toBe(198);
    expect(resolveCredentialHue("both")).toBe(278);
    expect(resolveCredentialHue("ingress")).toBe(156);
    expect(resolveCredentialHue("guest_pass")).toBe(38);
  });

  test("maps inactive statuses to cinnabar stamp labels and keeps active unstamped", () => {
    expect(statusStampLabel("active")).toBe(null);
    expect(statusStampLabel("paused")).toBe("已暂停");
    expect(statusStampLabel("revoked")).toBe("已吊销");
    expect(statusStampLabel("tripped")).toBe("已熔断");
    expect(statusStampLabel("expired")).toBe("已过期");
  });

  test("formats expiry notes, quota scales, network zones, and bounded formatList permissions", () => {
    expect(formatExpiryNote(null, NOW)).toBe("永不过期");
    expect(formatExpiryNote("2026-12-10T00:00:00Z", NOW)).toBe("已过期");
    expect(formatExpiryNote("2026-12-17T18:00:00Z", NOW)).toBe("6 小时后到期");
    expect(formatExpiryNote("2026-12-31T12:00:00Z", NOW)).toBe("14 天后到期");
    expect(formatExpiryNote("not-a-date", NOW)).toBe("到期未知");

    expect(computeQuotaScale(SAMPLE_CARDS[0]!)).toEqual({
      ratio: 0.21,
      bounded: true,
      label: "今日 42 / 200",
      tone: "normal",
    });
    expect(computeQuotaScale(SAMPLE_CARDS[1]!).tone).toBe("warning");
    expect(computeQuotaScale(SAMPLE_CARDS[2]!).tone).toBe("negative");
    expect(computeQuotaScale(SAMPLE_CARDS[4]!)).toEqual({
      ratio: 1,
      bounded: true,
      label: "访问 5 / 5 次",
      tone: "negative",
    });

    // Unlimited cards never show a fake fixed-ratio fill bar or mislabel cumulative uses as "今日"
    expect(
      computeQuotaScale({
        ...SAMPLE_CARDS[0]!,
        quotaUsed: undefined,
        quotaLimit: null,
        totalUses: 44,
      }),
    ).toEqual({
      ratio: 0,
      bounded: false,
      label: "累计 44 次 · 不限额",
      tone: "normal",
    });
    expect(
      computeQuotaScale({
        ...SAMPLE_CARDS[0]!,
        quotaUsed: undefined,
        quotaLimit: null,
        totalUses: undefined,
      }),
    ).toEqual({
      ratio: 0,
      bounded: false,
      label: "不限额",
      tone: "normal",
    });

    expect(formatNetworkZones(["lan", "tailscale", "public"])).toBe("局域网、Tailscale、公网");
    expect(formatNetworkZones([])).toBe("仅本机");

    const boundary = formatPermissionBoundary(SAMPLE_CARDS[0]!);
    expect(boundary.label).toBe("允许工具");
    expect(boundary.value).toBe("yunshu.ledger.query、yunshu.ledger.draft、yunshu.reports.generate 等 5 个工具");

    const tokens = formatPermissionTokens(SAMPLE_CARDS[0]!);
    expect(tokens.tokens).toEqual([
      "yunshu.ledger.query",
      "yunshu.ledger.draft",
      "yunshu.reports.generate",
    ]);
    expect(tokens.overflowCount).toBe(2);

    expect(formatAuditActionBadge("ledger.record")).toBe("写入草稿");
    expect(formatAuditActionBadge("ledger.draft")).toBe("提草稿");
    expect(formatAuditActionBadge("ledger.attach")).toBe("附凭证");
    expect(formatAuditActionBadge("ledger.query")).toBe("查询");
    expect(formatAuditActionBadge("reports.generate")).toBe("报表");
    expect(formatAuditActionBadge("unknown.custom_op")).toBe("操作");

    expect(sanitizeDeckText("名\u0000\u202e称\ufeff")).toBe("名称");
  });
});

describe("AgentKeyDeck rendering & V3 craft contracts", () => {
  test("permission, account and zone labels and up to three attributed events have compact ink icons", () => {
    const kinds = ["plug", "command", "key", "send-page", "wallet"];
    SAMPLE_CARDS.forEach((item, index) => {
      const html = renderToStaticMarkup(<AgentKeyCardBack item={item} center />);
      const icons = html.match(/<svg[^>]+data-ink="[^"]+"[^>]*>/g) ?? [];
      expect(icons.map(tag => tag.match(/data-ink="([^"]+)"/)?.[1])).toEqual([
        kinds[index], item.kind === "guest_pass" ? "ticket" : "wallet", "globe", "verified",
        ...(item.recentAudit?.length ? ["clock", "clock", "clock"] : ["history"]),
      ]);
      for (const icon of icons) {
        expect(icon.includes("size-3.5")).toBe(true);
        expect(icon.includes('stroke-width="1.75"')).toBe(true);
        expect(icon.includes('aria-hidden="true"')).toBe(true);
      }
      expect(html.includes("只读访客")).toBe(item.kind === "guest_pass");
      expect(html.includes('dir="rtl"')).toBe(item.kind === "mcp");
      expect(html.includes('title="yunshu.ledger.query"')).toBe(item.kind === "mcp");
      expect(html.includes("本卡暂无可归属记录")).toBe(!item.recentAudit?.length);
      expect(html.includes("第 4 条不应在背面显示")).toBe(false);
    });
  });

  test("renders landscape GhostDeck empty state when no keys exist", () => {
    const html = renderToStaticMarkup(
      <ThemeProvider>
        <AgentKeyDeck items={[]} onCreateKey={() => {}} onCreateGuestPass={() => {}} />
      </ThemeProvider>,
    );
    expect(html.includes('data-testid="agent-key-deck-empty"')).toBe(true);
    expect(html.includes('data-shape="landscape"')).toBe(true);
    expect(html.includes('data-artifact="ghost"')).toBe(true);
    expect(html.includes("还没有钥匙卡")).toBe(true);
    expect(html.includes('data-testid="agent-key-empty-create-btn"')).toBe(true);
    expect(html.includes('data-testid="agent-key-empty-guest-btn"')).toBe(true);
  });

  test("renders landscape ObjectDeck with enamel front face, FlipCard porcelain back face, and action toolbar", () => {
    const html = renderToStaticMarkup(
      <ThemeProvider>
        <AgentKeyDeck
          items={SAMPLE_CARDS}
          now={NOW}
          onCreateKey={() => {}}
          onCreateGuestPass={() => {}}
          onCopyConfig={() => {}}
          onToggleEnabled={() => {}}
          onRotate={() => {}}
          onRevoke={() => {}}
        />
      </ThemeProvider>,
    );

    expect(html.includes('data-testid="agent-key-deck-stage"')).toBe(true);
    expect(html.includes('data-shape="landscape"')).toBe(true);
    expect(html.includes('data-material="enamel"')).toBe(true);
    expect(html.includes('data-material="porcelain"')).toBe(true);
    expect(html.includes('data-back-kind="agent-key"')).toBe(true);
    expect(html.includes('data-print="key"')).toBe(true);
    expect(html.includes("--obj-hue:245")).toBe(true);
    expect(html.includes('data-testid="agent-key-flip-card"')).toBe(true);
    expect(html.includes('data-testid="agent-key-card-front"')).toBe(true);
    expect(html.includes('data-testid="agent-key-card-back"')).toBe(true);
    expect(html.includes('data-online="true"')).toBe(true);
    expect(html.includes('data-scope="R" data-granted="true"')).toBe(true);
    expect(html.includes('data-scope="C" data-granted="false"')).toBe(true);
    expect(html.includes("border-dashed")).toBe(true);
    expect(html.includes('x1="3" y1="19" x2="19" y2="3"')).toBe(true);
    expect(html.includes("今日 42 / 200")).toBe(true);
    expect(html.includes("14 天后到期")).toBe(true);
    expect(html.includes("等 5 个工具")).toBe(true);
    expect(html.includes("+2")).toBe(true);
    expect(html.includes("等 4 个账户")).toBe(true);
    expect(html.includes("局域网、Tailscale")).toBe(true);
    expect(html.includes("grid-cols-[auto_minmax(0,1fr)_auto]")).toBe(true);
    expect(html.includes("提草稿")).toBe(true);
    expect(html.includes("创建草稿 · 楼下面馆")).toBe(true);
    expect(html.includes("第 4 条不应在背面显示")).toBe(false);
    expect(html.includes('data-testid="agent-key-action-bar"')).toBe(true);
    expect(html.includes('data-testid="agent-key-flip-btn"')).toBe(true);
    expect(html.includes('data-testid="agent-key-copy-config-btn"')).toBe(true);
    expect(html.includes('data-testid="agent-key-toggle-btn"')).toBe(true);
    expect(html.includes('data-testid="agent-key-rotate-btn"')).toBe(true);
    expect(html.includes('data-testid="agent-key-revoke-btn"')).toBe(true);
  });

  test("stamps cinnabar seal on paused, revoked, tripped, and expired cards only", () => {
    for (const card of SAMPLE_CARDS) {
      const html = renderToStaticMarkup(
        <ThemeProvider>
          <AgentKeyCardFront item={card} center now={NOW} />
        </ThemeProvider>,
      );
      const expectedStamp = statusStampLabel(card.status);
      if (expectedStamp) {
        expect(html.includes('data-testid="agent-key-card-stamp"')).toBe(true);
        expect(html.includes(`>${expectedStamp}<`)).toBe(true);
        expect(html.includes("ys-stamp-wrap")).toBe(true);
      } else {
        expect(html.includes('data-testid="agent-key-card-stamp"')).toBe(false);
        expect(html.includes("ys-stamp-wrap")).toBe(false);
      }
    }
  });

  test("sanitizes untrusted card names and audit text and disables revoked actions", () => {
    const hostileCard: AgentDeckCardItem = {
      ...SAMPLE_CARDS[3]!,
      name: "恶意\u202e<script>x</script>",
      recentAudit: [
        { action: "ingress", summary: "备注\u0000<img onerror=1>", occurredAt: "2026-12-17T08:00:00Z" },
      ],
    };
    const backHtml = renderToStaticMarkup(
      <ThemeProvider>
        <AgentKeyCardBack item={hostileCard} center />
      </ThemeProvider>,
    );
    expect(backHtml.includes("<script>")).toBe(false);
    expect(backHtml.includes("&lt;script&gt;x&lt;/script&gt;")).toBe(true);
    expect(backHtml.includes("<bdi>")).toBe(true);

    const revokedDeck = renderToStaticMarkup(
      <ThemeProvider>
        <AgentKeyDeck
          items={[hostileCard]}
          onCopyConfig={() => {}}
          onToggleEnabled={() => {}}
          onRotate={() => {}}
          onRevoke={() => {}}
        />
      </ThemeProvider>,
    );
    expect(revokedDeck.includes('disabled="" data-testid="agent-key-revoke-btn"')).toBe(true);
    expect(revokedDeck.includes('disabled="" data-testid="agent-key-rotate-btn"')).toBe(true);
    expect(revokedDeck.includes('disabled="" data-testid="agent-key-copy-config-btn"')).toBe(true);

    // Guest pass hides rotate button and shows warm ochre hue 38
    const guestDeck = renderToStaticMarkup(
      <ThemeProvider>
        <AgentKeyDeck
          items={[SAMPLE_CARDS[4]!]}
          onRotate={() => {}}
          onRevoke={() => {}}
        />
      </ThemeProvider>,
    );
    expect(guestDeck.includes("--obj-hue:38")).toBe(true);
    expect(guestDeck.includes('data-testid="agent-key-rotate-btn"')).toBe(false);
  });

  test("renders key-tooth notch instead of fake fill bar for unlimited keys and honest empty state on unattributed back", () => {
    const unlimitedCard: AgentDeckCardItem = {
      ...SAMPLE_CARDS[0]!,
      quotaUsed: undefined,
      quotaLimit: null,
      totalUses: 44,
      recentAudit: [],
    };
    const frontHtml = renderToStaticMarkup(
      <ThemeProvider>
        <AgentKeyCardFront item={unlimitedCard} center now={NOW} />
      </ThemeProvider>,
    );
    expect(frontHtml.includes('data-testid="agent-key-unlimited-notch"')).toBe(true);
    expect(frontHtml.includes('<svg aria-hidden="true" viewBox="0 0 120 8"')).toBe(true);
    expect(frontHtml.includes("ys-key-quota-fill")).toBe(false);
    expect(frontHtml.includes("累计 44 次 · 不限额")).toBe(true);
    expect(frontHtml.includes("今日 44")).toBe(false);

    const backHtml = renderToStaticMarkup(
      <ThemeProvider>
        <AgentKeyCardBack item={unlimitedCard} center />
      </ThemeProvider>,
    );
    expect(backHtml.includes('data-back-kind="agent-key"')).toBe(true);
    expect(backHtml.includes('data-testid="agent-key-back-audit-empty"')).toBe(true);
    expect(backHtml.includes("本卡暂无可归属记录")).toBe(true);
    // Ungranted C tile on back face renders high-contrast dashed border + diagonal hatch SVG with aria-hidden
    expect(backHtml.includes('viewBox="0 0 16 16"')).toBe(true);
    expect(backHtml.includes('x1="2" y1="14" x2="14" y2="2"')).toBe(true);
    expect(backHtml.includes("overflow-hidden whitespace-nowrap")).toBe(true);
  });

  test("obeys strict UI-SYSTEM-V3 static craft contracts", () => {
    const src = readFileSync(
      fileURLToPath(new URL("./AgentKeyDeck.tsx", import.meta.url)),
      "utf8",
    );
    expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\brgba?\s*\(/i.test(src)).toBe(false);
    expect(/\bbg-gradient|linear-gradient\(|radial-gradient\(/i.test(src)).toBe(false);
    expect(new RegExp("animate-(?:spin|pulse|ping|bounce)|Loader" + "2|Sparkles").test(src)).toBe(false);
    expect(/rounded-\[/.test(src)).toBe(false);
    expect(/\.join\(\s*["'][、；]/.test(src)).toBe(false);
    const bareToken = ["outline", "none"].join("-");
    const bareLines = src
      .split(/\r?\n/)
      .filter((line) => line.includes(bareToken) && !line.includes("focus-visible:"));
    expect(bareLines).toEqual([]);
  });
});

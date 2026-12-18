import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { Dialog } from "@/components/ui/dialog";
import { ThemeProvider } from "@/lib/theme";
import {
  DEFAULT_GUEST_PASS_DRAFT,
  GuestPassDialogBody,
  buildGuestPassShareUrl,
  computeGuestPassExpiresAt,
  formatRedactionSummary,
  resolveGuestMaxUses,
  validateGuestPassDraft,
  type GuestPassAccountOption,
  type IssuedGuestPassResult,
} from "./GuestPassDialog";

const NOW = new Date("2026-12-17T12:00:00Z");

const ACCOUNTS: GuestPassAccountOption[] = [
  { account_id: "acc_cmb", name: "招商银行储蓄卡", status: "active" },
  { account_id: "acc_alipay", name: "支付宝", status: "active" },
  { account_id: "acc_old", name: "已归档旧卡", status: "archived" },
];

const ISSUED_PASS: IssuedGuestPassResult = {
  pass_id: "gp_01ab23cd",
  label: "税务顾问审阅\u202e<script>x</script>",
  token: "ysg_secret_token_9988",
  expires_at: "2026-12-24T12:00:00Z",
  max_uses: 20,
  account_ids: ["acc_cmb"],
  redaction: {
    redact_merchants: true,
    redact_notes: true,
    redact_card_digits: true,
  },
};

describe("GuestPassDialog helpers", () => {
  test("computes deterministic TTL expiry for 24h, 7d, and 30d presets", () => {
    expect(computeGuestPassExpiresAt("24h", NOW)).toBe("2026-12-18T12:00:00.000Z");
    expect(computeGuestPassExpiresAt("7d", NOW)).toBe("2026-12-24T12:00:00.000Z");
    expect(computeGuestPassExpiresAt("30d", NOW)).toBe("2027-01-16T12:00:00.000Z");
  });

  test("validates guest pass draft including custom max uses boundaries", () => {
    const emptyLabel = validateGuestPassDraft(DEFAULT_GUEST_PASS_DRAFT, NOW);
    expect(emptyLabel.input).toBe(null);
    expect(Boolean(emptyLabel.error?.includes("名称"))).toBe(true);

    const badZero = resolveGuestMaxUses({
      ...DEFAULT_GUEST_PASS_DRAFT,
      maxUsesMode: "custom",
      customMaxUses: "0",
    });
    expect(badZero.error !== null).toBe(true);

    const badText = resolveGuestMaxUses({
      ...DEFAULT_GUEST_PASS_DRAFT,
      maxUsesMode: "custom",
      customMaxUses: "abc",
    });
    expect(badText.error !== null).toBe(true);

    const badOverflow = resolveGuestMaxUses({
      ...DEFAULT_GUEST_PASS_DRAFT,
      maxUsesMode: "custom",
      customMaxUses: "1000",
    });
    expect(badOverflow.error !== null).toBe(true);

    const unlimited = validateGuestPassDraft(
      {
        ...DEFAULT_GUEST_PASS_DRAFT,
        label: "家人账单共享",
        ttlPreset: "30d",
        maxUsesMode: "unlimited",
        accountIds: ["acc_cmb", "acc_alipay"],
      },
      NOW,
    );
    expect(unlimited.error).toBe(null);
    expect(unlimited.input).toEqual({
      label: "家人账单共享",
      ttl_preset: "30d",
      expires_at: "2027-01-16T12:00:00.000Z",
      max_uses: null,
      account_ids: ["acc_cmb", "acc_alipay"],
      redaction: {
        redact_merchants: true,
        redact_notes: true,
        redact_card_digits: true,
      },
    });
  });

  test("builds safe share URLs and bounded redaction summaries", () => {
    expect(buildGuestPassShareUrl(ISSUED_PASS, "https://hub.example.test/")).toBe(
      "https://hub.example.test/guest?guest_pass=ysg_secret_token_9988",
    );
    expect(buildGuestPassShareUrl(ISSUED_PASS)).toBe("/guest?guest_pass=ysg_secret_token_9988");
    expect(
      buildGuestPassShareUrl({ ...ISSUED_PASS, share_url: "https://custom.example.test/g/1" }),
    ).toBe("https://custom.example.test/g/1");

    expect(formatRedactionSummary(ISSUED_PASS.redaction)).toBe("商户名脱敏、隐藏备注、隐藏卡号尾号");
    expect(
      formatRedactionSummary({ redact_merchants: false, redact_notes: false, redact_card_digits: false }),
    ).toBe("未启用字段脱敏");
  });
});

describe("GuestPassDialogBody rendering & V3 craft contracts", () => {
  test("renders Desk create form with TTL SubNav, max uses, active accounts only, and all 3 redaction switches", () => {
    const html = renderToStaticMarkup(
      <ThemeProvider>
        <Dialog open>
          <GuestPassDialogBody
            accounts={ACCOUNTS}
            now={NOW}
            onIssue={async () => ISSUED_PASS}
            onClose={() => {}}
          />
        </Dialog>
      </ThemeProvider>,
    );

    expect(html.includes('data-testid="guest-pass-form"')).toBe(true);
    expect(html.includes('data-testid="guest-pass-label-input"')).toBe(true);
    expect(html.includes('data-testid="guest-pass-ttl-nav"')).toBe(true);
    expect(html.includes("24 小时")).toBe(true);
    expect(html.includes("7 天")).toBe(true);
    expect(html.includes("30 天")).toBe(true);
    expect(html.includes('data-testid="guest-pass-uses-5"')).toBe(true);
    expect(html.includes('data-testid="guest-pass-uses-20"')).toBe(true);
    expect(html.includes('data-testid="guest-pass-uses-unlimited"')).toBe(true);
    expect(html.includes("招商银行储蓄卡")).toBe(true);
    expect(html.includes("支付宝")).toBe(true);
    expect(html.includes("已归档旧卡")).toBe(false);
    expect(html.includes('data-testid="guest-pass-redact-merchants"')).toBe(true);
    expect(html.includes('data-testid="guest-pass-redact-notes"')).toBe(true);
    expect(html.includes('data-testid="guest-pass-redact-card-digits"')).toBe(true);
    expect(html.includes('data-testid="guest-pass-readonly-notice"')).toBe(true);
    expect(html.includes('data-testid="guest-pass-submit-btn"')).toBe(true);
    expect(html.includes('data-slot="panel"')).toBe(false);
  });

  test("renders one-time warm-ochre reveal card with copy link, revoke notice, and sanitized label", () => {
    const html = renderToStaticMarkup(
      <ThemeProvider>
        <Dialog open>
          <GuestPassDialogBody
            accounts={ACCOUNTS}
            hubBaseUrl="https://yunshu.local:8787"
            initialIssued={ISSUED_PASS}
            now={NOW}
            onIssue={async () => ISSUED_PASS}
            onRevoke={async () => {}}
            onClose={() => {}}
          />
        </Dialog>
      </ThemeProvider>,
    );

    expect(html.includes('data-testid="guest-pass-reveal-panel"')).toBe(true);
    expect(html.includes('data-testid="guest-pass-revoke-notice"')).toBe(true);
    expect(html.includes("明文链接仅显示一次")).toBe(true);
    expect(html.includes("可在钥匙卡组随时吊销")).toBe(true);
    expect(html.includes('data-testid="guest-pass-reveal-card"')).toBe(true);
    expect(html.includes('data-material="enamel"')).toBe(true);
    expect(html.includes("--obj-hue:38")).toBe(true);
    expect(html.includes("https://yunshu.local:8787/guest?guest_pass=ysg_secret_token_9988")).toBe(true);
    expect(html.includes('data-testid="guest-pass-copy-link-btn"')).toBe(true);
    expect(html.includes('data-testid="guest-pass-copy-token-btn"')).toBe(true);
    expect(html.includes('data-testid="guest-pass-reveal-revoke-btn"')).toBe(true);
    expect(html.includes("<script>")).toBe(false);
    expect(html.includes("&lt;script&gt;x&lt;/script&gt;")).toBe(true);
  });

  test("obeys strict UI-SYSTEM-V3 static craft contracts", () => {
    const src = readFileSync(
      fileURLToPath(new URL("./GuestPassDialog.tsx", import.meta.url)),
      "utf8",
    );
    expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\brgba?\s*\(/i.test(src)).toBe(false);
    expect(/\bbg-gradient|linear-gradient\(|radial-gradient\(/i.test(src)).toBe(false);
    expect(new RegExp("animate-(?:spin|pulse|ping|bounce)|Loader" + "2|Sparkles").test(src)).toBe(false);
    expect(/rounded-\[/.test(src)).toBe(false);
    expect(/\.join\(\s*["'][、；]/.test(src)).toBe(false);
    expect(/<DialogContent[^>]*max-w-/.test(src)).toBe(false);
    const bareToken = ["outline", "none"].join("-");
    const bareLines = src
      .split(/\r?\n/)
      .filter((line) => line.includes(bareToken) && !line.includes("focus-visible:"));
    expect(bareLines).toEqual([]);
  });
});

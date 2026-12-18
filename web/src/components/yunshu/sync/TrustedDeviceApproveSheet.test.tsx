import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import {
  TrustedDeviceApproveVoucher,
  approvalStampLabel,
  computeRemainingSeconds,
  devicePlatformMeta,
  formatRemainingCountdown,
  formatUserCode,
  isUserCodeMatch,
  networkZoneDisplay,
  normalizeUserCode,
  sanitizeUntrustedText,
  type DeviceLoginRequestItem,
} from "./TrustedDeviceApproveSheet";

const NOW = new Date("2026-12-17T12:00:00Z");

const SAMPLE_REQUEST: DeviceLoginRequestItem = {
  requestId: "req_98ab12cd",
  deviceName: "MacBook Pro · 命令行",
  platform: "cli",
  networkZone: "tailscale",
  requestedScope: "读写账本",
  userCode: "482-917",
  clientIp: "100.64.12.8",
  userAgent: "yunshu-cli/3.0 (darwin; arm64)",
  createdAt: "2026-12-17T11:59:30Z",
  expiresAt: "2026-12-17T12:01:30Z",
};

describe("TrustedDeviceApproveSheet helpers", () => {
  test("normalizes, formats, and strictly matches 6-digit anti-phishing verification codes", () => {
    expect(normalizeUserCode("482-917")).toBe("482917");
    expect(normalizeUserCode("ab48 29-1799")).toBe("482917");
    expect(formatUserCode("482")).toBe("482");
    expect(formatUserCode("482917")).toBe("482-917");

    expect(isUserCodeMatch("482917", "482-917")).toBe(true);
    expect(isUserCodeMatch("482-917", "482917")).toBe(true);
    expect(isUserCodeMatch("482-918", "482-917")).toBe(false);
    expect(isUserCodeMatch("48291", "482-917")).toBe(false);
    expect(isUserCodeMatch("", "482-917")).toBe(false);
  });

  test("maps network zones, platforms, countdowns, and stamp labels", () => {
    expect(networkZoneDisplay("lan").label).toBe("局域网");
    expect(networkZoneDisplay("tailscale").label).toBe("Tailscale");
    expect(networkZoneDisplay("public").label).toBe("公网");
    expect(networkZoneDisplay("loopback").label).toBe("本机");

    expect(devicePlatformMeta("ios-pwa").label).toBe("iOS PWA");
    expect(devicePlatformMeta("cli").label).toBe("CLI 终端");
    expect(devicePlatformMeta("web").label).toBe("Web 浏览器");

    expect(computeRemainingSeconds("2026-12-17T12:01:30Z", NOW)).toBe(90);
    expect(computeRemainingSeconds("2026-12-17T11:59:00Z", NOW)).toBe(0);
    expect(formatRemainingCountdown(90)).toBe("1 分 30 秒");
    expect(formatRemainingCountdown(18)).toBe("18 秒");
    expect(formatRemainingCountdown(0)).toBe("已过期");

    expect(approvalStampLabel("approve")).toBe("已放行");
    expect(approvalStampLabel("reject")).toBe("已拒绝");
    expect(approvalStampLabel(null)).toBe(null);
  });

  test("strips control and bidi characters from untrusted strings", () => {
    expect(sanitizeUntrustedText("设备\u0000\u202e\u200b名称\ufeff")).toBe("设备名称");
  });
});

describe("TrustedDeviceApproveVoucher rendering & security", () => {
  test("renders paper authorization voucher with perforated edge, FlipCard back details, and disabled approve until code matches", () => {
    const html = renderToStaticMarkup(
      <ThemeProvider>
        <TrustedDeviceApproveVoucher
          request={SAMPLE_REQUEST}
          now={NOW}
          onDecide={async () => {}}
        />
      </ThemeProvider>,
    );

    expect(html.includes('data-testid="device-approve-voucher"')).toBe(true);
    expect(html.includes('data-testid="device-approve-front"')).toBe(true);
    expect(html.includes('data-material="paper"')).toBe(true);
    expect(html.includes("ys-voucher-perf")).toBe(true);
    expect(html.includes('data-testid="device-approve-flip-card"')).toBe(true);
    expect(html.includes('data-testid="device-approve-back"')).toBe(true);
    expect(html.includes('data-material="porcelain"')).toBe(true);

    expect(html.includes("MacBook Pro · 命令行")).toBe(true);
    expect(html.includes("CLI 终端")).toBe(true);
    expect(html.includes("Tailscale")).toBe(true);
    expect(html.includes("读写账本")).toBe(true);
    expect(html.includes("100.64.12.8")).toBe(true);
    expect(html.includes("yunshu-cli/3.0 (darwin; arm64)")).toBe(true);
    expect(html.includes("req_98ab12cd")).toBe(true);
    expect(html.includes("1 分 30 秒")).toBe(true);

    // Approve button must be disabled before 6-digit code matches; reject must remain enabled
    expect(/disabled=""[^>]*data-testid="device-approve-confirm-btn"/.test(html)).toBe(true);
    expect(/disabled=""[^>]*data-testid="device-approve-reject-btn"/.test(html)).toBe(false);
    expect(html.includes('data-testid="device-approve-stamp"')).toBe(false);
  });

  test("shows public-network warning notice, Passkey step-up label, and sanitizes hostile strings inside <bdi>", () => {
    const hostileRequest: DeviceLoginRequestItem = {
      ...SAMPLE_REQUEST,
      deviceName: "恶意设备\u202e<script>alert(1)</script>",
      networkZone: "public",
      clientIp: "203.0.113.9\u0007",
      userAgent: "<img src=x onerror=1>",
      requirePasskey: true,
    };
    const html = renderToStaticMarkup(
      <ThemeProvider>
        <TrustedDeviceApproveVoucher
          request={hostileRequest}
          now={NOW}
          onDecide={async () => {}}
        />
      </ThemeProvider>,
    );

    expect(html.includes('data-testid="device-approve-public-notice"')).toBe(true);
    expect(html.includes("公网")).toBe(true);
    expect(html.includes("验证并放行")).toBe(true);
    expect(html.includes("<script>")).toBe(false);
    expect(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;")).toBe(true);
    expect(html.includes("<bdi>")).toBe(true);
  });

  test("presses cinnabar Stamp for approved and rejected outcomes and blocks expired requests", () => {
    const approvedHtml = renderToStaticMarkup(
      <ThemeProvider>
        <TrustedDeviceApproveVoucher
          request={SAMPLE_REQUEST}
          initialOutcome="approve"
          now={NOW}
          onDecide={async () => {}}
        />
      </ThemeProvider>,
    );
    expect(approvedHtml.includes('data-testid="device-approve-stamp"')).toBe(true);
    expect(approvedHtml.includes(">已放行<")).toBe(true);
    expect(approvedHtml.includes("ys-stamp-wrap")).toBe(true);

    const rejectedHtml = renderToStaticMarkup(
      <ThemeProvider>
        <TrustedDeviceApproveVoucher
          request={SAMPLE_REQUEST}
          initialOutcome="reject"
          now={NOW}
          onDecide={async () => {}}
        />
      </ThemeProvider>,
    );
    expect(rejectedHtml.includes('data-testid="device-approve-stamp"')).toBe(true);
    expect(rejectedHtml.includes(">已拒绝<")).toBe(true);

    const expiredHtml = renderToStaticMarkup(
      <ThemeProvider>
        <TrustedDeviceApproveVoucher
          request={{ ...SAMPLE_REQUEST, expiresAt: "2026-12-17T11:00:00Z" }}
          now={NOW}
          onDecide={async () => {}}
        />
      </ThemeProvider>,
    );
    expect(expiredHtml.includes('data-testid="device-approve-expired-notice"')).toBe(true);
    expect(/disabled=""[^>]*data-testid="device-approve-confirm-btn"/.test(expiredHtml)).toBe(true);
  });

  test("obeys strict UI-SYSTEM-V3 static craft contracts", () => {
    const src = readFileSync(
      fileURLToPath(new URL("./TrustedDeviceApproveSheet.tsx", import.meta.url)),
      "utf8",
    );
    expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\brgba?\s*\(/i.test(src)).toBe(false);
    expect(/\bbg-gradient|linear-gradient\(|radial-gradient\(/i.test(src)).toBe(false);
    expect(new RegExp("animate-(?:spin|pulse|ping|bounce)|Loader" + "2|Sparkles").test(src)).toBe(false);
    expect(/rounded-\[/.test(src)).toBe(false);
    expect(/\.join\(\s*["'][、；]/.test(src)).toBe(false);
    expect(/<SheetContent[^>]*max-w-/.test(src)).toBe(false);
    const bareToken = ["outline", "none"].join("-");
    const bareLines = src
      .split(/\r?\n/)
      .filter((line) => line.includes(bareToken) && !line.includes("focus-visible:"));
    expect(bareLines).toEqual([]);
  });
});

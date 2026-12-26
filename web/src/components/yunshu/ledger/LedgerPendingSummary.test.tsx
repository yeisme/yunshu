import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PrivacyProvider } from "@/lib/privacy";
import { LedgerPendingSummary } from "./LedgerPendingSummary";

function render(count: number, amount: string | null, expanded = false) {
  return renderToStaticMarkup(
    <LedgerPendingSummary count={count} amount={amount} expanded={expanded} onToggle={() => {}} />,
  );
}

describe("流水核对条", () => {
  test("同口径统一使用待确认状态词与核对队列动词，可访问名称含笔数且通过 aria-describedby 关联金额", () => {
    const html = render(25, "¥5,913.93");
    expect(html.replace(/<[^>]+>/g, "")).toBe("待确认 25 笔 · ¥5,913.93 未计入");
    expect(html.includes('aria-expanded="false"')).toBe(true);
    expect(html.includes('aria-label="待确认 25 笔，展开核对队列"')).toBe(true);
    const descId = html.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(Boolean(descId)).toBe(true);
    expect(html.includes(`id="${descId}"`)).toBe(true);
    expect(html.match(new RegExp(`id="${descId}"[^>]*>([^<]+)<`))?.[1]).toBe(" · ¥5,913.93 未计入");
  });

  test("开启隐私遮罩后保留核对笔数，正文、无障碍名称与描述均不泄露原金额", () => {
    const g = globalThis as Record<string, unknown>;
    const previous = g.window;
    try {
      g.window = { localStorage: { getItem: (key: string) => key === "yunshu:privacy-mask" ? "1" : null } };
      const html = renderToStaticMarkup(<PrivacyProvider>
        <LedgerPendingSummary count={25} amount="¥5,913.93" expanded={false} onToggle={() => {}} />
      </PrivacyProvider>);
      expect(html.includes("5,913.93")).toBe(false);
      expect(html.includes("待确认 25 笔")).toBe(true);
      expect(html.includes("未计入")).toBe(true);
      expect(html.includes('aria-label="待确认 25 笔，展开核对队列"')).toBe(true);
      const descId = html.match(/aria-describedby="([^"]+)"/)?.[1];
      expect(Boolean(descId)).toBe(true);
      expect(html.match(new RegExp(`id="${descId}"[^>]*>([^<]+)<`))?.[1]).toBe(" · •••• 未计入");
    } finally {
      if (previous === undefined) delete g.window;
      else g.window = previous;
    }
  });

  test("单笔也能展开，混合币种或方向关联对应描述，空队列不提供无效入口", () => {
    const single = render(1, "JPY 2,000", true);
    expect(single.includes('aria-controls="ledger-pending-section"')).toBe(true);
    expect(single.includes('aria-label="待确认 1 笔，收起核对队列"')).toBe(true);
    expect(single.includes("JPY 2,000 未计入")).toBe(true);
    const mixed = render(2, null);
    expect(mixed.replace(/<[^>]+>/g, "")).toBe("待确认 2 笔 · 含不同币种或方向，分别核对");
    expect(mixed.includes('aria-label="待确认 2 笔，展开核对队列"')).toBe(true);
    const mixedDescId = mixed.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(mixed.match(new RegExp(`id="${mixedDescId}"[^>]*>([^<]+)<`))?.[1]).toBe(" · 含不同币种或方向，分别核对");
    const empty = render(0, null);
    expect(empty.includes("<button")).toBe(false);
    expect(empty.includes("暂无待确认账目")).toBe(true);
  });
});

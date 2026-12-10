import { describe, expect, test } from "bun:test";
import { Children, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReceiptText, Repeat, Settings2, Sun, Target } from "lucide-react";
import { MobileTabBar } from "./MobileNav";

const primary = ["today", "ledger", "goals", "subs"] as const;
const items = [
  { route: "today", label: "今日", icon: Sun, group: "核心" },
  { route: "ledger", label: "账本", icon: ReceiptText, group: "核心" },
  { route: "goals", label: "目标", icon: Target, group: "规划" },
  { route: "subs", label: "订阅", icon: Repeat, group: "分析" },
  { route: "settings", label: "设置", icon: Settings2, group: "系统" },
] as const;
const props = { items, primary, moreOpen: false, onNavigate() {}, onOpenMore() {}, onOpenSearch() {} };

describe("MobileTabBar", () => {
  test("four primary routes and More occupy the five thumb positions", () => {
    for (const [index, route] of [...primary, "settings" as const].entries()) {
      const html = renderToStaticMarkup(<MobileTabBar {...props} route={route} />);
      const tabs = [...html.matchAll(/<button\b[^>]*data-testid="mobile-tab-([^"]+)"[^>]*>/g)];
      expect(tabs.map((tab) => tab[1])).toEqual([...primary, "more"]);
      expect(html.includes(`--active-idx:${index}`)).toBe(true);
      expect(tabs.filter((tab) => tab[0].includes('aria-current="page"')).map((tab) => tab[1]))
        .toEqual(route === "settings" ? [] : [route]);
      expect(tabs[4]![0].includes(`data-active="${route === "settings"}"`)).toBe(true);
      expect(html.includes('data-moving="true"')).toBe(false);
    }
  });

  test("the detached search button calls onOpenSearch without navigating or opening More", () => {
    const calls: string[] = [];
    const nav = MobileTabBar({
      ...props, route: "today", onNavigate: (route) => calls.push(route),
      onOpenMore: () => calls.push("more"), onOpenSearch: () => calls.push("search"),
    });
    const orb = Children.toArray(nav.props.children).find((child) =>
      isValidElement<{ "data-testid"?: string }>(child) && child.props["data-testid"] === "mobile-search-orb",
    );
    if (!isValidElement<{ "aria-haspopup": string; onClick(): void }>(orb)) throw new Error("Missing search orb");
    expect(orb.type).toBe("button");
    expect(orb.props["aria-haspopup"]).toBe("dialog");
    orb.props.onClick();
    expect(calls).toEqual(["search"]);
  });

  test("More keeps its route, drawer state and full accessible unread count when the badge caps at 99+", () => {
    for (const [count, label] of [[0, ""], [1, "1"], [100, "99+"]] as const) {
      const html = renderToStaticMarkup(<MobileTabBar {...props} route="settings" moreOpen moreBadge={count} />);
      expect(/data-testid="mobile-tab-more-badge"[^>]*>([^<]+)</.exec(html)?.[1] ?? "").toBe(label);
      const more = html.match(/<button\b[^>]*data-testid="mobile-tab-more"[^>]*>/)![0];
      expect(more.includes('aria-expanded="true"')).toBe(true);
      expect(more.includes('aria-haspopup="dialog"')).toBe(true);
      const suffix = count ? `，${count} 条同步冲突未读` : "";
      expect(more.includes(`aria-label="更多页面（当前：设置）${suffix}"`)).toBe(true);
    }
  });

  test("dock markup has no nested buttons or literal colors", () => {
    const html = renderToStaticMarkup(<MobileTabBar {...props} route="today" moreBadge={3} />);
    expect(/<button\b(?:(?!<\/button>)[\s\S])*?<button\b/.test(html)).toBe(false);
    expect(/#[\da-f]{3,8}\b|\b(?:rgb|hsl)a?\s*\(/i.test(html)).toBe(false);
  });

  test("renders concise shortLabel visually while preserving full label in aria-label", () => {
    const longItems = [
      { route: "overview", label: "总览", shortLabel: "总览", icon: Sun, group: "主视图" },
      { route: "ledger", label: "流水", shortLabel: "流水", icon: ReceiptText, group: "主视图" },
      { route: "accounts", label: "账户与净值", shortLabel: "账户", icon: Target, group: "主视图" },
      { route: "recurring", label: "周期与目标", shortLabel: "周期", icon: Repeat, group: "主视图" },
    ] as const;
    const html = renderToStaticMarkup(
      <MobileTabBar
        items={longItems}
        primary={["overview", "ledger", "accounts", "recurring"] as const}
        route="accounts"
        moreOpen={false}
        onNavigate={() => {}}
        onOpenMore={() => {}}
        onOpenSearch={() => {}}
      />,
    );
    expect(html.includes(">账户<")).toBe(true);
    expect(html.includes(">周期<")).toBe(true);
    expect(html.includes(">账户与净值<")).toBe(false);
    expect(html.includes(">周期与目标<")).toBe(false);
    expect(html.includes('aria-label="账户与净值"')).toBe(true);
    expect(html.includes('aria-label="周期与目标"')).toBe(true);
  });
});

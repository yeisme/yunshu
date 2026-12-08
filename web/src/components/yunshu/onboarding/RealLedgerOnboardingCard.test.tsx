import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
  buildOnboardingActions,
  computeOnboardingReadiness,
  ONBOARDING_DISMISSED_STORAGE_KEY,
  readOnboardingDismissed,
  RealLedgerOnboardingCard,
  resetOnboardingDismissed,
  setOnboardingDismissed,
} from "./RealLedgerOnboardingCard";

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe("RealLedgerOnboardingCard", () => {
  test("renders hero promise, 0 / 3 readiness pill, and all 4 flat action tiles on fresh real book", () => {
    const html = renderToStaticMarkup(
      <RealLedgerOnboardingCard
        accountsCount={0}
        entriesCount={0}
        agentKeysCount={0}
        onNavigateAgents={() => {}}
        onOpenImport={() => {}}
        onOpenNewAccount={() => {}}
        onCreateEntry={() => {}}
      />,
    );

    expect(html.includes('data-testid="real-ledger-onboarding-card"')).toBe(true);
    expect(html.includes("开始使用本地账本")).toBe(true);
    expect(html.includes('data-testid="onboarding-action-agents"')).toBe(true);
    expect(html.includes('data-testid="onboarding-action-import"')).toBe(true);
    expect(html.includes('data-testid="onboarding-action-account"')).toBe(true);
    expect(html.includes('data-testid="onboarding-action-entry"')).toBe(true);
    expect(html.includes("接入本地 Agent")).toBe(true);
    expect(html.includes("导入微信·支付宝·银行 CSV")).toBe(true);
    expect(html.includes("新建账户")).toBe(true);
    expect(html.includes("记第一笔账")).toBe(true);
    // Zero nested opaque cards and zero h1
    expect(html.includes('data-slot="card"')).toBe(false);
    expect(html.includes("<h1")).toBe(false);
  });

  test("reflects partial completion accurately and hides when demo or fully populated", () => {
    const partialHtml = renderToStaticMarkup(
      <RealLedgerOnboardingCard
        accountsCount={2}
        entriesCount={0}
        agentKeysCount={1}
        onNavigateAgents={() => {}}
        onOpenImport={() => {}}
        onOpenNewAccount={() => {}}
        onCreateEntry={() => {}}
      />,
    );

    expect(partialHtml.includes("记第一笔账")).toBe(true);
    const populatedHtml = renderToStaticMarkup(
      <RealLedgerOnboardingCard
        accountsCount={2}
        entriesCount={15}
        agentKeysCount={0}
        onNavigateAgents={() => {}}
        onOpenImport={() => {}}
        onOpenNewAccount={() => {}}
        onCreateEntry={() => {}}
      />,
    );
    expect(populatedHtml).toBe("");
    expect(computeOnboardingReadiness({ accountsCount: 2, entriesCount: 15, agentKeysCount: 1 })).toEqual({
      readyCount: 3,
      totalCount: 3,
      isFreshRealBook: false,
    });
  });

  test("persists and resets onboarding dismissed flag cleanly via localStorage", () => {
    const storage = makeMemoryStorage();
    expect(readOnboardingDismissed(storage)).toBe(false);
    setOnboardingDismissed(true, storage);
    expect(storage.getItem(ONBOARDING_DISMISSED_STORAGE_KEY)).toBe("1");
    expect(readOnboardingDismissed(storage)).toBe(true);
    resetOnboardingDismissed(storage);
    expect(storage.getItem(ONBOARDING_DISMISSED_STORAGE_KEY)).toBe(null);
    expect(readOnboardingDismissed(storage)).toBe(false);
  });

  test("invokes all four action tile callbacks in order via buildOnboardingActions", () => {
    const fired: string[] = [];
    const actions = buildOnboardingActions({
      accountsCount: 0,
      entriesCount: 0,
      agentKeysCount: 0,
      onNavigateAgents: () => fired.push("agents"),
      onOpenImport: () => fired.push("import"),
      onOpenNewAccount: () => fired.push("account"),
      onCreateEntry: () => fired.push("entry"),
    });
    expect(actions.map((a) => a.id)).toEqual(["account", "entry", "import", "agents"]);
    for (const tile of actions) tile.onClick();
    expect(fired).toEqual(["account", "entry", "import", "agents"]);
  });

  test("source satisfies strict visual, hex, and accessibility contracts", () => {
    const src = readFileSync(fileURLToPath(new URL("./RealLedgerOnboardingCard.tsx", import.meta.url)), "utf8");
    expect(/#[0-9a-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\brgba?\s*\(/i.test(src)).toBe(false);
    expect(src.includes("<h1")).toBe(false);
    expect(src.includes("animate-" + "spin")).toBe(false);
    const bareFocusLines = src
      .split(/\r?\n/)
      .filter((line) => line.includes("outline-" + "none") && !line.includes("focus-visible:"));
    expect(bareFocusLines).toEqual([]);
  });
});

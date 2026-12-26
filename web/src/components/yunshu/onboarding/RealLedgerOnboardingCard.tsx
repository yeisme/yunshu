import { useState } from "react";
import { KeyRound, PenLine, Database, FileUp } from "@/lib/ink-icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const ONBOARDING_DISMISSED_STORAGE_KEY = "yunshu:onboarding-dismissed-v22";

type StorageReader = Pick<Storage, "getItem">;
type StorageWriter = Pick<Storage, "setItem" | "removeItem">;

function getBrowserStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readOnboardingDismissed(storage?: StorageReader | null): boolean {
  const store = storage !== undefined ? storage : getBrowserStorage();
  if (!store) return false;
  try {
    return store.getItem(ONBOARDING_DISMISSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function setOnboardingDismissed(dismissed: boolean, storage?: StorageWriter | null): void {
  const store = storage !== undefined ? storage : getBrowserStorage();
  if (!store) return;
  try {
    if (dismissed) store.setItem(ONBOARDING_DISMISSED_STORAGE_KEY, "1");
    else store.removeItem(ONBOARDING_DISMISSED_STORAGE_KEY);
  } catch {
    // 隐私模式或存储受限时静默降级
  }
}

export function resetOnboardingDismissed(storage?: StorageWriter | null): void {
  setOnboardingDismissed(false, storage);
}

export function computeOnboardingReadiness(input: {
  accountsCount: number;
  entriesCount: number;
  agentKeysCount: number;
}): { readyCount: number; totalCount: 3; isFreshRealBook: boolean } {
  const readyCount =
    (input.agentKeysCount > 0 ? 1 : 0) +
    (input.entriesCount > 0 ? 1 : 0) +
    (input.accountsCount > 0 ? 1 : 0);
  const isFreshRealBook = input.accountsCount === 0 || input.entriesCount === 0;
  return { readyCount, totalCount: 3, isFreshRealBook };
}

export interface RealLedgerOnboardingCardProps {
  accountsCount: number;
  entriesCount: number;
  agentKeysCount: number;
  onOpenNewAccount: () => void;
  onCreateEntry: () => void;
  onOpenImport: () => void;
  onNavigateAgents: () => void;
  className?: string;
}

export function buildOnboardingActions(props: RealLedgerOnboardingCardProps) {
  return [
    { id: "account", title: "新建账户", icon: Database, onClick: props.onOpenNewAccount },
    { id: "entry", title: "记第一笔账", icon: PenLine, onClick: props.onCreateEntry },
    { id: "import", title: "导入微信·支付宝·银行 CSV", icon: FileUp, onClick: props.onOpenImport },
    { id: "agents", title: "接入本地 Agent", icon: KeyRound, onClick: props.onNavigateAgents },
  ];
}

export function RealLedgerOnboardingCard(props: RealLedgerOnboardingCardProps) {
  const [dismissed, setDismissed] = useState(readOnboardingDismissed);
  if (dismissed || !computeOnboardingReadiness(props).isFreshRealBook) return null;
  return (
    <section data-testid="real-ledger-onboarding-card" className={cn("border-y border-border py-5", props.className)}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">开始使用本地账本</h2>
        <Button variant="ghost" size="sm" onClick={() => { setOnboardingDismissed(true); setDismissed(true); }}>稍后再说</Button>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {buildOnboardingActions(props).map(({ id, title, icon: Icon, onClick }) => (
          <Button key={id} variant="outline" data-testid={`onboarding-action-${id}`} onClick={onClick}>
            <Icon aria-hidden="true" className="size-4" />{title}
          </Button>
        ))}
      </div>
    </section>
  );
}

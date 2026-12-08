import { Button } from "@/components/ui/button";
import type { OnboardingModel } from "@/lib/onboarding";

export interface TodayOnboardingProps { model: OnboardingModel }

export function TodayOnboarding({ model }: TodayOnboardingProps) {
  if (!model.visible || model.pendingCount === 0) return null;
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 border-y border-border py-3">
      <p>有 {model.pendingCount} 笔账目待核对。确认后即可查看本月支出。</p>
      <Button variant="outline" onClick={() => { window.location.hash = "#/ledger"; }}>查看账目</Button>
    </section>
  );
}

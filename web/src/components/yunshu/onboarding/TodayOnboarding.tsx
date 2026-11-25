import { useState } from "react";
import { ArrowRight, Check, Database, FileUp, FlaskConical, ListChecks, Scale } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ImportWizard } from "@/components/yunshu/ImportWizard";
import { formatUserError } from "@/components/yunshu/EmptyState";
import { StatusBadge } from "@/components/yunshu/StatusBadge";
import type { OnboardingModel, OnboardingStepId } from "@/lib/onboarding";
import { cn } from "@/lib/utils";

export interface TodayOnboardingProps {
  model: OnboardingModel;
  onSwitchToDemo: () => Promise<void>;
  onImported: () => void;
}

/**
 * 真实数据冷启动引导卡：
 * - 空库时给出「导入第一份 CSV → 确认待处理 → 看到本月数字」三步及直达按钮
 * - 明确对比真实空库与仅供预览的演示数据集，并提供一键「先用演示数据看看」开关
 * - 导入进入待处理但尚未确认时显示「第 1 步完成 · 还剩 2 步」
 * - 真实账本产生已确认账目后由父级推导自动隐藏
 */
export function TodayOnboarding({ model, onSwitchToDemo, onImported }: TodayOnboardingProps) {
  const [importOpen, setImportOpen] = useState(false);
  const [switchingDemo, setSwitchingDemo] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);

  if (!model.visible) return null;

  const handleStepAction = (id: OnboardingStepId) => {
    if (id === "import_csv") {
      setImportOpen(true);
      return;
    }
    if (id === "confirm_pending") {
      location.hash = "/ledger";
      return;
    }
    location.hash = "/settings";
  };

  const handleSwitchDemo = async () => {
    if (switchingDemo) return;
    setSwitchingDemo(true);
    setSwitchError(null);
    try {
      await onSwitchToDemo();
    } catch (err) {
      setSwitchError(formatUserError(err, "切换演示数据").inlineText);
    } finally {
      setSwitchingDemo(false);
    }
  };

  return (
    <Card
      id="today-coverage-summary"
      size="sm"
      className="gap-4 border-border bg-card p-4"
      data-testid="today-onboarding-card"
      data-phase={model.phase}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/80 pb-3.5">
        {/* 手机上标题块独占一行（basis-full），演示按钮折到下一行，不再把标题挤成 ~140px 的窄柱 */}
        <div className="min-w-0 flex-1 max-md:basis-full">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              status={model.phase === "imported_pending" ? "pending" : "empty"}
              label={model.phase === "imported_pending" ? "第 1 步完成 · 还剩 2 步" : "真实账本空库"}
            />
            <span className="num text-xs font-medium text-muted-foreground" aria-live="polite">
              进度 {model.completedSteps}/{model.totalSteps}
            </span>
          </div>
          <h2 className="mt-2 text-base font-semibold text-foreground">{model.headline}</h2>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{model.summary}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="max-md:h-10"
            onClick={() => void handleSwitchDemo()}
            disabled={switchingDemo}
            aria-busy={switchingDemo || undefined}
            data-testid="onboarding-try-demo"
          >
            <FlaskConical className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            {switchingDemo ? "正在切换演示数据…" : "先用演示数据看看"}
          </Button>
        </div>
      </div>

      {switchError && (
        <div role="alert" className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative">
          {switchError}
        </div>
      )}

      <ol className="grid grid-cols-1 gap-3 md:grid-cols-3" aria-label="真实账本冷启动三步引导">
        {model.steps.map((step) => {
          const isDone = step.state === "done";
          const isCurrent = step.state === "current";
          const StepIcon = step.id === "import_csv" ? FileUp : step.id === "confirm_pending" ? ListChecks : Scale;
          return (
            <li
              key={step.id}
              data-step={step.id}
              data-step-state={step.state}
              className={cn(
                "flex flex-col justify-between gap-3 rounded-lg border p-3.5",
                isDone && "border-positive/35 bg-positive-bg/40",
                isCurrent && "border-info/50 bg-muted/35",
                !isDone && !isCurrent && "border-border/80 bg-background",
              )}
            >
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <span
                      className={cn(
                        "num grid size-5 shrink-0 place-items-center rounded-full border text-xs font-semibold",
                        isDone && "border-positive/40 bg-positive-bg text-positive",
                        isCurrent && "border-info/45 bg-info-bg text-info-text",
                        !isDone && !isCurrent && "border-border bg-muted text-muted-foreground",
                      )}
                      aria-hidden="true"
                    >
                      {isDone ? <Check className="size-3" strokeWidth={2.25} aria-hidden="true" /> : step.order}
                    </span>
                    <h3 className="text-sm font-semibold text-foreground">{step.title}</h3>
                  </span>
                  <span
                    className={cn(
                      "text-xs font-medium",
                      isDone ? "text-positive" : isCurrent ? "text-info-text" : "text-muted-foreground",
                    )}
                  >
                    {isDone ? "已完成" : isCurrent ? "当前" : "待完成"}
                  </span>
                </div>
                <p className="text-xs leading-5 text-muted-foreground">{step.description}</p>
              </div>
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant={isCurrent ? "default" : "outline"}
                  onClick={() => handleStepAction(step.id)}
                  className="w-full justify-between max-md:h-10"
                  aria-label={`第 ${step.order} 步：${step.actionLabel}`}
                >
                  <span className="flex items-center gap-1.5">
                    <StepIcon className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    {step.actionLabel}
                  </span>
                  <ArrowRight className="size-3" strokeWidth={1.75} aria-hidden="true" />
                </Button>
              </div>
            </li>
          );
        })}
      </ol>

      <div
        className="grid grid-cols-1 gap-2 rounded-lg border border-border/80 bg-muted/30 px-3.5 py-2.5 text-xs md:grid-cols-2"
        data-testid="onboarding-real-vs-demo"
        aria-live="polite"
      >
        <div className="flex items-start gap-2">
          <Database className="mt-0.5 size-3.5 shrink-0 text-foreground" strokeWidth={1.75} aria-hidden="true" />
          <div className="min-w-0">
            <span className="font-medium text-foreground">真实数据（当前）：</span>
            <span className="num text-muted-foreground">{model.realSummary}</span>
          </div>
        </div>
        <div className="flex items-start gap-2">
          <FlaskConical className="mt-0.5 size-3.5 shrink-0 text-warning" strokeWidth={1.75} aria-hidden="true" />
          <div className="min-w-0">
            <span className="font-medium text-warning">演示数据非真实：</span>
            <span className="num text-muted-foreground">{model.demoSummary}</span>
          </div>
        </div>
      </div>

      <ImportWizard
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={() => {
          setImportOpen(false);
          onImported();
        }}
      />
    </Card>
  );
}

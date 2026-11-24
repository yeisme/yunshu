export type TodayEnvelopeState = "complete" | "empty" | "partial" | "error";

export type OnboardingPhase = "hidden" | "empty" | "imported_pending" | "active";

export type OnboardingStepId = "import_csv" | "confirm_pending" | "view_monthly";

export type OnboardingStepState = "done" | "current" | "upcoming";

export interface OnboardingStep {
  id: OnboardingStepId;
  order: 1 | 2 | 3;
  title: string;
  description: string;
  actionLabel: string;
  state: OnboardingStepState;
}

export interface OnboardingInput {
  dataset: string | null | undefined;
  todayState: TodayEnvelopeState;
  confirmedCount: number;
  pendingCount: number;
  totalEntries: number;
  sourceCount: number;
  demoEntryCount: number | null | undefined;
  realEntryCount: number | null | undefined;
}

export interface OnboardingModel {
  visible: boolean;
  phase: OnboardingPhase;
  completedSteps: number;
  totalSteps: 3;
  remainingSteps: number;
  progressText: string;
  headline: string;
  summary: string;
  realSummary: string;
  demoSummary: string;
  steps: OnboardingStep[];
}

/**
 * 推导真实数据冷启动引导状态：
 * - demo 数据集、加载异常或数据集尚未就绪时隐藏
 * - 真实账本已有已确认记录（confirmedCount > 0）后自动消失，不重复打扰
 * - 已导入但尚未确认任何账目时展示「第 1 步完成 · 还剩 2 步」
 * - 真实空库时展示完整三步引导与真实 vs 演示对比说明
 */
export function deriveTodayOnboarding(input: OnboardingInput): OnboardingModel {
  const totalSteps = 3 as const;
  const demoText =
    input.demoEntryCount != null && Number.isFinite(input.demoEntryCount)
      ? `${input.demoEntryCount} 笔固定种子样例`
      : "—";

  if (!input.dataset || input.dataset === "demo" || input.todayState === "error") {
    return {
      visible: false,
      phase: "hidden",
      completedSteps: 0,
      totalSteps,
      remainingSteps: totalSteps,
      progressText: "—",
      headline: "",
      summary: "",
      realSummary: "—",
      demoSummary: demoText,
      steps: [],
    };
  }

  if (input.confirmedCount > 0) {
    return {
      visible: false,
      phase: "active",
      completedSteps: totalSteps,
      totalSteps,
      remainingSteps: 0,
      progressText: "全部 3 步已完成",
      headline: "",
      summary: "",
      realSummary: `已确认 ${input.confirmedCount} 笔`,
      demoSummary: demoText,
      steps: [],
    };
  }

  const importedCount = Math.max(input.totalEntries, input.pendingCount);
  const step1Done = importedCount > 0 || input.sourceCount > 0;

  if (step1Done) {
    const pendingLabel = input.pendingCount > 0 ? `${input.pendingCount} 笔` : `${importedCount} 笔`;
    const realText =
      input.pendingCount > 0
        ? `本地 SQLite · ${input.pendingCount} 笔待确认（0 笔已确认）`
        : `本地 SQLite · ${importedCount} 笔原始记录（0 笔已确认）`;

    return {
      visible: true,
      phase: "imported_pending",
      completedSteps: 1,
      totalSteps,
      remainingSteps: 2,
      progressText: "第 1 步完成 · 还剩 2 步",
      headline: "已导入第一份账单，还差确认入账",
      summary: `第 1 步完成 · 还剩 2 步：当前有 ${pendingLabel}待确认账目（不计入本月合计），确认后即可看到本月真实支出。`,
      realSummary: realText,
      demoSummary: `${demoText}（演示数据非真实）`,
      steps: [
        {
          id: "import_csv",
          order: 1,
          title: "导入第一份 CSV",
          description: `已导入 ${importedCount} 笔原始记录；可继续补充其他银行或钱包账单。`,
          actionLabel: "继续导入 CSV",
          state: "done",
        },
        {
          id: "confirm_pending",
          order: 2,
          title: "确认待处理",
          description: `当前有 ${pendingLabel}记录等待核对，确认商户与分类后才会计入合计。`,
          actionLabel: input.pendingCount > 0 ? `去确认待处理（${input.pendingCount} 笔）` : "去账本确认",
          state: "current",
        },
        {
          id: "view_monthly",
          order: 3,
          title: "看到本月数字",
          description: "确认首笔支出后回到今日页，本月已确认总额、日走势与来源覆盖将自动亮起。",
          actionLabel: "查看统计口径",
          state: "upcoming",
        },
      ],
    };
  }

  const realCountText =
    input.realEntryCount != null && Number.isFinite(input.realEntryCount)
      ? `${input.realEntryCount} 笔`
      : "—";

  return {
    visible: true,
    phase: "empty",
    completedSteps: 0,
    totalSteps,
    remainingSteps: 3,
    progressText: "尚未开始 · 还剩 3 步",
    headline: "真实账本为空，按 3 步开始记账与统计",
    summary: "真实账本为空，演示数据仅供预览。导入第一份 CSV 并确认待处理记录后，云枢只按真实确认账目计算本月数字。",
    realSummary: `本地 SQLite · ${realCountText} · 不填假数字`,
    demoSummary: `${demoText} · 演示数据非真实，仅供预览`,
    steps: [
      {
        id: "import_csv",
        order: 1,
        title: "导入第一份 CSV",
        description: "选择微信、支付宝或银行导出的 CSV 账单，先完成列映射与预览再提交。",
        actionLabel: "导入第一份 CSV",
        state: "current",
      },
      {
        id: "confirm_pending",
        order: 2,
        title: "确认待处理",
        description: "导入的账目先进入待处理队列；核对并确认后，才会进入本月已确认合计。",
        actionLabel: "打开待处理队列",
        state: "upcoming",
      },
      {
        id: "view_monthly",
        order: 3,
        title: "看到本月数字",
        description: "回到今日工作台查看本月已确认支出、每日趋势与来源覆盖状态。",
        actionLabel: "查看统计口径",
        state: "upcoming",
      },
    ],
  };
}

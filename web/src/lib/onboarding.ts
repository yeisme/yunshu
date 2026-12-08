export type TodayEnvelopeState = "complete" | "empty" | "partial" | "error";

export function deriveTodayOnboarding(input: {
  ready: boolean;
  todayState: TodayEnvelopeState;
  confirmedCount: number;
  pendingCount: number;
}) {
  const visible = input.ready && input.todayState !== "error" && input.confirmedCount === 0;
  return { visible, pendingCount: visible ? input.pendingCount : 0 };
}

export type OnboardingModel = ReturnType<typeof deriveTodayOnboarding>;

import type { BadgeStatus } from "@/components/yunshu/StatusBadge";
import type { ReimbursementClaimSnapshot } from "@/mygo";

export const CLAIM_STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  submitted: "已提交",
  partially_settled: "部分结清",
  settled: "已结清",
  rejected: "已驳回（回流个人支出）",
  written_off: "已核销（个人承担）",
};

export function claimStatusLabel(status: string): string {
  return CLAIM_STATUS_LABEL[status] ?? status;
}

export function claimStatusBadge(status: string): BadgeStatus {
  switch (status) {
    case "draft":
      return "pending";
    case "submitted":
      return "awaiting";
    case "partially_settled":
      return "partial";
    case "settled":
      return "confirmed";
    case "rejected":
    case "written_off":
      return "excluded";
    default:
      return "no_record";
  }
}

/** Integer-only settlement ratio percentage [0..100] with zero floating division. */
export function settlementPercentInt(claim: Pick<ReimbursementClaimSnapshot, "claimed_minor" | "settled_minor">): number {
  if (claim.claimed_minor <= 0 || claim.settled_minor <= 0) return 0;
  if (claim.settled_minor >= claim.claimed_minor) return 100;
  return Math.trunc((claim.settled_minor * 100) / claim.claimed_minor);
}

export function formatReimbursementError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  if (raw.includes("YUNSHU_REIMBURSEMENT_EXCEEDED")) {
    return "报销申领或结清金额超过允许上限，请核对已申领余额后再试。";
  }
  if (raw.includes("YUNSHU_CURRENCY_MIXED")) {
    return "报销单与账目币种不一致，跨币种关联须指定有效汇率快照。";
  }
  if (raw.includes("YUNSHU_REVISION_CONFLICT")) {
    return "报销单已被其他操作更新，请刷新列表后再提交。";
  }
  if (raw.includes("YUNSHU_PERMISSION_DENIED")) {
    return "当前为只读演示模式，切换到真实账本后可执行报销写入。";
  }
  return raw || "报销操作未完成，请重试。";
}

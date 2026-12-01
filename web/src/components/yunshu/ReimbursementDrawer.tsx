import { useCallback, useEffect, useState } from "react";
import { ArrowRightLeft, ChevronDown, Paperclip, Plus, ReceiptText, Send, ShieldCheck, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { StatusBadge } from "@/components/yunshu/StatusBadge";
import {
  EvidenceGallery,
  EvidencePasteDropzone,
  listEntityEvidence,
} from "@/components/yunshu/evidence";
import { claimStatusBadge, claimStatusLabel, formatReimbursementError, settlementPercentInt } from "@/lib/reimbursement";
import { resolveSettledCnyMinor } from "@/lib/derive/account-analytics";
import { hasCnySettlement } from "@/lib/fx";
import {
  Reimbursements,
  type AttachmentItem,
  type EntryRow,
  type EnvelopeReimbursementBasisResult,
  type ListReimbursementClaimsPayload,
} from "@/mygo";

export interface ReimbursementDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: EntryRow[];
  isDemo: boolean;
  period: string;
}

type ExpenseCandidate = EntryRow & { effective_cny_minor?: number | null };

function effectiveCnyMinor(entry: ExpenseCandidate): number | null {
  return resolveSettledCnyMinor(entry);
}

/** Ledger 报销闭环抽屉：展示 agg-v1 vs agg-net-reimb-v1 口径切换、独立在途应收与申领生命周期。 */
export function ReimbursementDrawer({ open, onOpenChange, entries, isDemo, period }: ReimbursementDrawerProps) {
  const [basis, setBasis] = useState<"gross" | "net_of_reimbursement">("net_of_reimbursement");
  const [claimsPayload, setClaimsPayload] = useState<ListReimbursementClaimsPayload | null>(null);
  const [basisEnvelope, setBasisEnvelope] = useState<EnvelopeReimbursementBasisResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [newCounterparty, setNewCounterparty] = useState("");
  const [expandedEvidenceClaimId, setExpandedEvidenceClaimId] = useState<string | null>(null);
  const [claimEvidence, setClaimEvidence] = useState<Record<string, AttachmentItem[]>>({});
  const dataset = isDemo ? "demo" : "real";

  const loadData = useCallback(async () => {
    setBusy(true);
    try {
      const [claims, summary] = await Promise.all([
        Reimbursements.listClaims({ status: "all", currency: "CNY", limit: 30 }),
        Reimbursements.basisSummary({ period, basis, currency: "CNY" }),
      ]);
      setClaimsPayload(claims);
      setBasisEnvelope(summary);
      if (claims?.items?.length) {
        const entries = await Promise.all(
          claims.items.map(async (claim) => {
            const items = await listEntityEvidence("reimbursement", claim.claim_id, dataset).catch(() => []);
            return [claim.claim_id, items] as const;
          }),
        );
        setClaimEvidence(Object.fromEntries(entries));
      }
    } catch (err) {
      setFeedback({ tone: "error", text: formatReimbursementError(err) });
    } finally {
      setBusy(false);
    }
  }, [period, basis, dataset]);

  useEffect(() => {
    if (open) {
      void loadData();
    }
  }, [open, loadData]);

  const handleCreateClaim = async () => {
    const title = newTitle.trim();
    if (!title) {
      setFeedback({ tone: "error", text: "请填写报销单标题，例如「11月上海差旅」。" });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await Reimbursements.createClaim({
        idempotency_key: `ui-rc-${title}`,
        title,
        counterparty: newCounterparty.trim() || undefined,
        currency: "CNY",
      });
      setNewTitle("");
      setNewCounterparty("");
      setFeedback({ tone: "success", text: `已创建报销草稿「${title}」` });
      await loadData();
    } catch (err) {
      setFeedback({ tone: "error", text: formatReimbursementError(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleAttachFirstExpense = async (claimId: string, revision: number) => {
    const candidate = (entries as ExpenseCandidate[]).find((e) => {
      if (e.direction !== "expense" || e.status !== "confirmed") return false;
      const cur = (e.currency || "CNY").trim().toUpperCase();
      if (cur !== "CNY" && !hasCnySettlement(e) && e.effective_cny_minor == null) return false;
      const settledMinor = effectiveCnyMinor(e);
      return settledMinor != null && settledMinor > 0;
    });
    const claimedMinor = candidate ? effectiveCnyMinor(candidate) : null;
    if (!candidate || claimedMinor == null || claimedMinor <= 0) {
      setFeedback({ tone: "error", text: "暂无可关联的已确认人民币或已结汇支出账目。" });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await Reimbursements.addItem(claimId, {
        idempotency_key: `ui-add-${claimId}-${candidate.entry_id}-${revision}`,
        expected_revision: revision,
        entry_id: candidate.entry_id,
        claimed_minor: claimedMinor,
      });
      setFeedback({ tone: "success", text: `已挂载支出 ${candidate.merchant_name ?? candidate.entry_id}` });
      await loadData();
    } catch (err) {
      setFeedback({ tone: "error", text: formatReimbursementError(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleTransition = async (claimId: string, revision: number, targetStatus: "submitted" | "rejected" | "written_off") => {
    setBusy(true);
    setFeedback(null);
    try {
      await Reimbursements.transitionClaim(claimId, {
        idempotency_key: `ui-trans-${claimId}-${targetStatus}-${revision}`,
        expected_revision: revision,
        target_status: targetStatus,
      });
      setFeedback({ tone: "success", text: `报销单状态已更新为「${claimStatusLabel(targetStatus)}」` });
      await loadData();
    } catch (err) {
      setFeedback({ tone: "error", text: formatReimbursementError(err) });
    } finally {
      setBusy(false);
    }
  };

  const summaryData = basisEnvelope?.data;
  const claims = claimsPayload?.items ?? [];

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent size="md" className="overflow-y-auto px-5 py-5" data-testid="ledger-reimbursement-drawer">
        <SheetHeader className="p-0">
          <div className="flex items-center gap-2">
            <ReceiptText className="size-4 text-muted-foreground" aria-hidden="true" />
            <SheetTitle className="text-base font-semibold">报销与垫付管理</SheetTitle>
          </div>
          <SheetDescription className="text-xs text-muted-foreground">
            原消费账目保持不变；尚未打款的待报销金额单列展示，不混入可用现金。
          </SheetDescription>
        </SheetHeader>

        <div className="mt-4 flex flex-col gap-4">
          <div className="flex items-center justify-between gap-2 border-y border-border py-2.5">
            <span className="text-xs font-medium text-muted-foreground">统计口径 · {period}</span>
            <div className="inline-flex items-center gap-1" role="group" aria-label="支出口径切换">
              <Button
                type="button"
                size="xs"
                variant={basis === "gross" ? "default" : "outline"}
                onClick={() => setBasis("gross")}
                title="agg-v1"
                data-testid="reimb-basis-gross"
              >
                含报销总支出
              </Button>
              <Button
                type="button"
                size="xs"
                variant={basis === "net_of_reimbursement" ? "default" : "outline"}
                onClick={() => setBasis("net_of_reimbursement")}
                title="agg-net-reimb-v1"
                data-testid="reimb-basis-net"
              >
                个人实际支出
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 border-b border-border pb-3">
            <div>
              <p className="text-xs text-muted-foreground">
                {basis === "net_of_reimbursement" ? "个人实际支出" : "含报销总支出"}
              </p>
              <p className="num mt-0.5 text-xl font-semibold text-foreground" data-testid="reimb-basis-spend">
                <MoneyCell
                  minor={
                    basis === "net_of_reimbursement"
                      ? summaryData?.net_personal_spend_minor
                      : summaryData?.gross_spend_minor
                  }
                  currency={summaryData?.currency || "CNY"}
                />
              </p>
            </div>
            <div className="text-right">
              <p className="text-xs text-muted-foreground">待报销回款</p>
              <p className="num mt-0.5 text-xl font-semibold text-warning" data-testid="reimb-in-transit">
                <MoneyCell
                  minor={claimsPayload?.in_transit_receivable_minor ?? summaryData?.in_transit_receivable_minor}
                  currency={claimsPayload?.currency || "CNY"}
                />
              </p>
            </div>
          </div>

          {summaryData && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                可报销抵扣：<MoneyCell minor={summaryData.reimbursable_minor} currency={summaryData.currency || "CNY"} />
              </span>
              <span>
                已冲抵回款：<MoneyCell minor={summaryData.settled_income_excluded_minor} currency={summaryData.currency || "CNY"} />
              </span>
            </div>
          )}

          {feedback && (
            <div
              role={feedback.tone === "error" ? "alert" : "status"}
              className="border-y border-border py-2 text-xs text-foreground"
            >
              {feedback.text}
            </div>
          )}

          <div className="flex flex-col gap-2 border-y border-border py-3">
            <p className="text-xs font-medium text-foreground">发起新报销申领单</p>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="标题，如 11月出差报销"
                aria-label="报销单标题"
                className="h-8 flex-1 text-xs"
              />
              <Input
                value={newCounterparty}
                onChange={(e) => setNewCounterparty(e.target.value)}
                placeholder="报销方（可选）"
                aria-label="报销方"
                className="h-8 w-32 text-xs"
              />
              <Button type="button" size="sm" disabled={busy || isDemo} onClick={() => void handleCreateClaim()}>
                <Plus className="size-3.5" aria-hidden="true" />
                新建草稿
              </Button>
            </div>
            {isDemo && (
              <p className="text-xs text-muted-foreground">当前为演示数据模式，报销列表可供查看与切换口径；写入操作需切换至真实账本。</p>
            )}
          </div>

          <div className="divide-y divide-border" data-testid="reimb-claims-list">
            {claims.length === 0 ? (
              <p className="py-4 text-xs text-muted-foreground">暂无报销单记录。</p>
            ) : (
              claims.map((claim) => {
                const pct = settlementPercentInt(claim);
                return (
                  <div key={claim.claim_id} className="flex flex-col gap-2 py-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-medium text-foreground">{claim.title}</span>
                          <StatusBadge status={claimStatusBadge(claim.status)} label={claimStatusLabel(claim.status)} />
                        </div>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {claim.counterparty ?? "未填报销方"} · {claim.items.length} 项明细 · 已结清 {pct}%
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="num text-sm font-medium text-foreground">
                          <MoneyCell minor={claim.claimed_minor} currency={claim.currency} />
                        </p>
                        <p className="num text-xs text-muted-foreground">
                          待收 <MoneyCell minor={claim.remaining_minor} currency={claim.currency} />
                        </p>
                      </div>
                    </div>

                    {!isDemo && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {claim.status === "draft" && (
                          <>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={busy}
                              onClick={() => void handleAttachFirstExpense(claim.claim_id, claim.revision)}
                            >
                              <ArrowRightLeft className="size-3.5" aria-hidden="true" />
                              关联最近支出
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              disabled={busy || claim.claimed_minor <= 0}
                              onClick={() => void handleTransition(claim.claim_id, claim.revision, "submitted")}
                            >
                              <Send className="size-3.5" aria-hidden="true" />
                              提交申领
                            </Button>
                          </>
                        )}
                        {(claim.status === "submitted" || claim.status === "partially_settled") && (
                          <>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={busy}
                              onClick={() => void handleTransition(claim.claim_id, claim.revision, "written_off")}
                            >
                              <ShieldCheck className="size-3.5" aria-hidden="true" />
                              核销回流
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={busy}
                              onClick={() => void handleTransition(claim.claim_id, claim.revision, "rejected")}
                            >
                              <XCircle className="size-3.5" aria-hidden="true" />
                              驳回
                            </Button>
                          </>
                        )}
                      </div>
                    )}

                    <div className="flex flex-col gap-2 pt-1">
                      <button
                        type="button"
                        aria-expanded={expandedEvidenceClaimId === claim.claim_id}
                        data-testid={`reimb-evidence-toggle-${claim.claim_id}`}
                        onClick={() =>
                          setExpandedEvidenceClaimId((cur) => (cur === claim.claim_id ? null : claim.claim_id))
                        }
                        className="inline-flex w-fit items-center gap-1.5 rounded-md py-1 text-xs text-muted-foreground transition-colors hover:text-foreground max-md:min-h-9"
                      >
                        <ChevronDown
                          className={
                            expandedEvidenceClaimId === claim.claim_id
                              ? "size-3.5 rotate-180 transition-transform"
                              : "size-3.5 transition-transform"
                          }
                          aria-hidden="true"
                        />
                        <Paperclip className="size-3.5" aria-hidden="true" />
                        <span>发票与回款凭证（{(claimEvidence[claim.claim_id] ?? []).length}）</span>
                      </button>

                      {expandedEvidenceClaimId === claim.claim_id && (
                        <div
                          data-testid={`reimb-evidence-panel-${claim.claim_id}`}
                          className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/20 p-2.5"
                        >
                          <EvidenceGallery
                            items={claimEvidence[claim.claim_id] ?? []}
                            dataset={dataset}
                            compact
                            emptyText="暂无发票或回款凭证，可粘贴或上传"
                            onRemoved={(removed) =>
                              setClaimEvidence((prev) => ({
                                ...prev,
                                [claim.claim_id]: (prev[claim.claim_id] ?? []).filter(
                                  (item) => item.link_id !== removed.link_id,
                                ),
                              }))
                            }
                          />
                          <EvidencePasteDropzone
                            entityType="reimbursement"
                            entityID={claim.claim_id}
                            dataset={dataset}
                            defaultRole="invoice"
                            roles={["invoice", "payment_proof", "receipt", "other"]}
                            compact
                            onAttached={(item) =>
                              setClaimEvidence((prev) => ({
                                ...prev,
                                [claim.claim_id]: [...(prev[claim.claim_id] ?? []), item],
                              }))
                            }
                          />
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

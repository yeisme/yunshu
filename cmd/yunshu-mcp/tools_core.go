package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/backup"
	"yunshu/internal/importsvc"
	"yunshu/internal/ledger"
	"yunshu/internal/model"
	"yunshu/internal/netproxy"
	"yunshu/internal/store"
)

const (
	toolLedgerQuery                 = "yunshu.ledger.query"
	toolLedgerDraft                 = "yunshu.ledger.draft"
	toolLedgerConfirm               = "yunshu.ledger.confirm"
	toolLedgerReverse               = "yunshu.ledger.reverse"
	toolSubscriptionsList           = "yunshu.subscriptions.list"
	toolSubscriptionsDraftChange    = "yunshu.subscriptions.draft_change"
	toolSubscriptionsConfirmChange  = "yunshu.subscriptions.confirm_change"
	toolAnomaliesList               = "yunshu.anomalies.list"
	toolAnomaliesTriageDraft        = "yunshu.anomalies.triage_draft"
	toolAnomaliesConfirmTriage      = "yunshu.anomalies.confirm_triage"
	toolAmortizationPreview         = "yunshu.amortization.preview"
	toolAmortizationDraftApply      = "yunshu.amortization.draft_apply"
	toolAmortizationConfirmApply    = "yunshu.amortization.confirm_apply"
	toolInvestmentsPositions        = "yunshu.investments.positions"
	toolInvestmentsReconcileDraft   = "yunshu.investments.reconcile_draft"
	toolInvestmentsConfirmReconcile = "yunshu.investments.confirm_reconcile"
	toolReportsGenerate             = "yunshu.reports.generate"
	toolAuditQuery                  = "yunshu.audit.query"
	toolBackupList                  = "yunshu.backup.list"
	toolBackupVerify                = "yunshu.backup.verify"
	toolBackupCreate                = "yunshu.backup.create"
	toolQuickCaptureDraft           = "yunshu.quick_capture.draft"
	toolFXList                      = "yunshu.fx.list"
	toolFXDraftSnapshot             = "yunshu.fx.draft_snapshot"
	toolFXConfirmSnapshot           = "yunshu.fx.confirm_snapshot"
	toolAttachmentsList             = "yunshu.attachments.list"
	toolAttachEvidenceURL           = "attach_evidence_url"
	toolArchiveCandidates           = "yunshu.archive.candidates"
	toolArchiveExport               = "yunshu.archive.export"

	v06DraftKindFX = "fx_snapshot"
)

// --- Embedded UntrustedText projections & DTOs ---

type mcpLineage struct {
	app.LineageSummary
	RawLabel *UntrustedText `json:"raw_label"`
}
type mcpLedgerEntry struct {
	EntryID        string         `json:"entry_id"`
	OccurredAt     string         `json:"occurred_at"`
	BusinessDate   string         `json:"business_date"`
	AmountMinor    int64          `json:"amount_minor"`
	Currency       string         `json:"currency"`
	Direction      string         `json:"direction"`
	Status         string         `json:"status"`
	AccountID      string         `json:"account_id"`
	CategoryID     *string        `json:"category_id"`
	Merchant       *UntrustedText `json:"merchant"`
	Note           *UntrustedText `json:"note"`
	NoteRedacted   bool           `json:"note_redacted"`
	PendingReason  *string        `json:"pending_reason"`
	ConfirmedAt    *string        `json:"confirmed_at"`
	ExcludedReason *string        `json:"excluded_reason"`
	VoidedAt       *string        `json:"voided_at"`
	VoidReason     *UntrustedText `json:"void_reason"`
	SourceRefs     []string       `json:"source_refs"`
	Revision       int            `json:"revision"`
	Lineage        *mcpLineage    `json:"lineage,omitempty"`
}
type mcpSubscription struct {
	SubscriptionID  string         `json:"subscription_id"`
	AccountID       *string        `json:"account_id"`
	SourceID        string         `json:"source_id"`
	Merchant        UntrustedText  `json:"merchant"`
	PlanName        *UntrustedText `json:"plan_name"`
	PriceMinor      *int64         `json:"price_minor"`
	Currency        string         `json:"currency"`
	BillingPeriod   string         `json:"billing_period"`
	NextRenewalAt   *string        `json:"next_renewal_at"`
	LifecycleStatus string         `json:"lifecycle_status"`
	SourceRefs      []string       `json:"source_refs"`
	Revision        int            `json:"revision"`
}
type mcpAnomaly struct {
	AnomalyID    string   `json:"anomaly_id"`
	CaseID       string   `json:"case_id"`
	Kind         string   `json:"kind"`
	Severity     string   `json:"severity"`
	Status       string   `json:"status"`
	ResourceRefs []string `json:"resource_refs"`
	DedupeKey    string   `json:"dedupe_key"`
	DetectedAt   string   `json:"detected_at"`
	Revision     int      `json:"revision"`
}
type mcpFXSnapshot struct {
	model.FXRateSnapshot
	RateRef              UntrustedText `json:"rate_ref"`
	RateTimestampEpochMS int64         `json:"rate_timestamp_epoch_ms"`
}
type mcpAttachmentItem struct {
	store.AttachmentItem
	Caption      UntrustedText `json:"caption"`
	OrigFilename UntrustedText `json:"orig_filename"`
}

// Shared arg & envelope data structs
type (
	confirmDraftArgs struct {
		DraftID           string `json:"draft_id"`
		ConfirmationToken string `json:"confirmation_token"`
		ExpectedRevision  int    `json:"expected_revision"`
		Reason            string `json:"reason,omitempty"`
	}
	ledgerQueryData       = pagedList[mcpLedgerEntry]
	subscriptionsListData = pagedList[mcpSubscription]
	anomaliesListData     = pagedList[mcpAnomaly]
	backupListData        = pagedList[backup.Manifest]
	fxListData            = plainList[mcpFXSnapshot]
	attachmentsListData   = plainList[mcpAttachmentItem]
	draftValidation       struct {
		Valid       bool     `json:"valid"`
		NeedsReview bool     `json:"needs_review"`
		Confidence  *float64 `json:"confidence,omitempty"`
		Checks      []string `json:"checks"`
	}
)
type ledgerDraftData struct {
	DraftID              string                       `json:"draft_id"`
	Entry                mcpLedgerEntry               `json:"entry"`
	Validation           draftValidation              `json:"validation"`
	RequiredConfirmation draftConfirmationRequirement `json:"required_confirmation"`
	Receipt              draftReceipt                 `json:"receipt"`
}
type ledgerConfirmData struct {
	EntryID  string         `json:"entry_id"`
	Status   string         `json:"status"`
	Revision int            `json:"revision"`
	Entry    mcpLedgerEntry `json:"entry"`
	Receipt  confirmReceipt `json:"receipt"`
}
type ledgerReverseData struct {
	ReversalDraftID      string                       `json:"reversal_draft_id"`
	ReversalEntryID      string                       `json:"reversal_entry_id"`
	OriginalEntryID      string                       `json:"original_entry_id"`
	OriginalEntry        mcpLedgerEntry               `json:"original_entry"`
	ReversalEntry        mcpLedgerEntry               `json:"reversal_entry"`
	RequiredConfirmation draftConfirmationRequirement `json:"required_confirmation"`
	Receipt              confirmReceipt               `json:"receipt"`
}
type subscriptionsDraftChangeData struct {
	ChangeDraftID        string                       `json:"change_draft_id"`
	SubscriptionID       string                       `json:"subscription_id"`
	Before               mcpSubscription              `json:"before"`
	After                mcpSubscription              `json:"after"`
	Impact               app.SubscriptionChangeImpact `json:"impact"`
	RequiredConfirmation draftConfirmationRequirement `json:"required_confirmation"`
	Receipt              draftReceipt                 `json:"receipt"`
}
type mcpSubscriptionLifecycleEvent struct {
	EventID        string          `json:"event_id"`
	SubscriptionID string          `json:"subscription_id"`
	ChangeDraftID  string          `json:"change_draft_id"`
	Operation      string          `json:"operation"`
	EffectiveAt    string          `json:"effective_at"`
	Reason         UntrustedText   `json:"reason"`
	Before         mcpSubscription `json:"before"`
	After          mcpSubscription `json:"after"`
	RevisionBefore int             `json:"revision_before"`
	RevisionAfter  int             `json:"revision_after"`
	AuditID        string          `json:"audit_id"`
	OccurredAt     string          `json:"occurred_at"`
}
type subscriptionsConfirmChangeData struct {
	SubscriptionID string                        `json:"subscription_id"`
	LifecycleEvent mcpSubscriptionLifecycleEvent `json:"lifecycle_event"`
	Revision       int                           `json:"revision"`
	Receipt        confirmReceipt                `json:"receipt"`
}
type anomaliesTriageDraftData struct {
	TriageDraftID        string                       `json:"triage_draft_id"`
	AnomalyID            string                       `json:"anomaly_id"`
	ProposedDisposition  string                       `json:"proposed_disposition"`
	TargetStatus         string                       `json:"target_status"`
	Links                []string                     `json:"links"`
	Note                 *UntrustedText               `json:"note"`
	Evidence             []string                     `json:"evidence"`
	RequiredConfirmation draftConfirmationRequirement `json:"required_confirmation"`
	Receipt              draftReceipt                 `json:"receipt"`
}
type anomaliesConfirmTriageData struct {
	AnomalyID      string         `json:"anomaly_id"`
	TriageRecordID string         `json:"triage_record_id"`
	Disposition    string         `json:"disposition"`
	Status         string         `json:"status"`
	Revision       int            `json:"revision"`
	Anomaly        mcpAnomaly     `json:"anomaly"`
	AuditReceipt   confirmReceipt `json:"audit_receipt"`
}
type amortizationSliceArg struct {
	Index          int    `json:"index,omitempty"`
	PeriodStart    string `json:"period_start"`
	PeriodEnd      string `json:"period_end"`
	AmountMinor    int64  `json:"amount_minor"`
	RemainderMinor *int64 `json:"remainder_minor,omitempty"`
	Currency       string `json:"currency,omitempty"`
	Status         string `json:"status,omitempty"`
}
type amortizationPreviewData struct {
	PreviewHash       string                  `json:"preview_hash"`
	SourceEntryID     string                  `json:"source_entry_id"`
	SourceRevision    int                     `json:"source_revision"`
	Method            string                  `json:"method"`
	Currency          string                  `json:"currency"`
	TotalAmountMinor  int64                   `json:"total_amount_minor"`
	Schedule          []app.AmortizationSlice `json:"schedule"`
	RoundingRemainder int64                   `json:"rounding_remainder"`
	RoundingMode      string                  `json:"rounding_mode"`
	SourceRefs        []string                `json:"source_refs"`
}
type amortizationDraftApplyData struct {
	DraftID              string                       `json:"draft_id"`
	SourceEntryID        string                       `json:"source_entry_id"`
	PreviewHash          string                       `json:"preview_hash"`
	RoundingRemainder    int64                        `json:"rounding_remainder"`
	CreatedSlices        []app.AmortizationSlice      `json:"created_slices"`
	RequiredConfirmation draftConfirmationRequirement `json:"required_confirmation"`
	Receipt              draftReceipt                 `json:"receipt"`
}
type amortizationConfirmApplyData struct {
	DraftID        string                  `json:"draft_id"`
	SourceEntryID  string                  `json:"source_entry_id"`
	SourceRevision int                     `json:"source_revision"`
	PreviewHash    string                  `json:"preview_hash"`
	Method         string                  `json:"method"`
	AppliedSlices  []app.AmortizationSlice `json:"applied_slices"`
	Receipt        confirmReceipt          `json:"receipt"`
}
type observedPositionArg struct {
	AssetID          string `json:"asset_id,omitempty"`
	Symbol           string `json:"symbol"`
	QuantityDecimal  string `json:"quantity_decimal"`
	MarketValueMinor *int64 `json:"market_value_minor,omitempty"`
	Currency         string `json:"currency"`
}
type investmentsPositionsData struct {
	Positions             []app.InvestmentPosition `json:"positions"`
	ValuationTime         *string                  `json:"valuation_time"`
	PriceSources          []string                 `json:"price_sources"`
	StaleAfter            string                   `json:"stale_after"`
	TradeExecutionAllowed bool                     `json:"trade_execution_allowed"`
}
type investmentsReconcileDraftData struct {
	DraftID               string                        `json:"draft_id"`
	AccountID             string                        `json:"account_id"`
	StatementRef          UntrustedText                 `json:"statement_ref"`
	Differences           []app.InvestmentReconcileDiff `json:"differences"`
	Evidence              []string                      `json:"evidence"`
	TradeExecutionAllowed bool                          `json:"trade_execution_allowed"`
	RequiredConfirmation  draftConfirmationRequirement  `json:"required_confirmation"`
	Receipt               draftReceipt                  `json:"receipt"`
}
type investmentsConfirmReconcileData struct {
	DraftID               string                        `json:"draft_id"`
	AccountID             string                        `json:"account_id"`
	StatementRef          UntrustedText                 `json:"statement_ref"`
	Differences           []app.InvestmentReconcileDiff `json:"differences"`
	UpdatedAssetIDs       []string                      `json:"updated_asset_ids"`
	ValuationIDs          []string                      `json:"valuation_ids"`
	TradeExecutionAllowed bool                          `json:"trade_execution_allowed"`
	Receipt               confirmReceipt                `json:"receipt"`
}
type mcpReportMerchantTotal struct {
	Merchant    UntrustedText `json:"merchant"`
	AmountMinor int64         `json:"amount_minor"`
	Currency    string        `json:"currency"`
	EntryCount  int           `json:"entry_count"`
}
type mcpReportJSONContent struct {
	Report                   string                    `json:"report"`
	Period                   string                    `json:"period"`
	Currency                 string                    `json:"currency,omitempty"`
	ConfirmedExpenseMinor    *int64                    `json:"confirmed_expense_minor"`
	ConfirmedIncomeMinor     *int64                    `json:"confirmed_income_minor"`
	ConfirmedCount           int                       `json:"confirmed_count"`
	PendingCount             int                       `json:"pending_count"`
	PendingAmountMinor       *int64                    `json:"pending_amount_minor"`
	MtdExpenseMinor          *int64                    `json:"mtd_expense_minor,omitempty"`
	MtdConfirmedCount        int                       `json:"mtd_confirmed_count,omitempty"`
	Categories               []app.ReportCategoryTotal `json:"categories,omitempty"`
	TopMerchants             []mcpReportMerchantTotal  `json:"top_merchants,omitempty"`
	Entries                  []mcpLedgerEntry          `json:"entries,omitempty"`
	Subscriptions            []mcpSubscription         `json:"subscriptions,omitempty"`
	ActiveSubTotalMinor      *int64                    `json:"active_subscription_known_total_minor,omitempty"`
	UnknownPriceSubCnt       int                       `json:"unknown_price_subscription_count,omitempty"`
	Anomalies                []model.EventCase         `json:"anomalies,omitempty"`
	PendingReviewCount       int                       `json:"pending_review_count,omitempty"`
	SecurityAssets           []model.Asset             `json:"security_assets,omitempty"`
	SecurityMarketTotalMinor *int64                    `json:"security_market_value_minor,omitempty"`
}
type reportsGenerateData struct {
	ReportID    string         `json:"report_id"`
	Report      string         `json:"report"`
	Period      string         `json:"period"`
	Format      string         `json:"format"`
	Status      string         `json:"status"`
	ArtifactRef string         `json:"artifact_ref"`
	Coverage    model.Coverage `json:"coverage"`
	Warnings    []string       `json:"warnings"`
	Content     any            `json:"content"`
}
type auditQueryData struct {
	Events     []app.AuditEntry `json:"events"`
	Total      int              `json:"total"`
	NextCursor *string          `json:"next_cursor"`
}
type backupCreateResult struct {
	Fingerprint string          `json:"-"`
	Manifest    backup.Manifest `json:"manifest"`
}
type backupVerifyData struct {
	BackupID         string `json:"backup_id"`
	Verified         bool   `json:"verified"`
	PlaintextChecked bool   `json:"plaintext_checked"`
}
type backupCreateData struct {
	Manifest backup.Manifest `json:"manifest"`
	Receipt  struct {
		IdempotencyKey string `json:"idempotency_key"`
		AuditID        string `json:"audit_id"`
	} `json:"receipt"`
}
type mcpQuickCaptureToken struct {
	Kind  string        `json:"kind"`
	Text  UntrustedText `json:"text"`
	Start int           `json:"start"`
	End   int           `json:"end"`
}
type quickCaptureDraftData struct {
	DraftID              string                       `json:"draft_id"`
	Status               string                       `json:"status"`
	Input                UntrustedText                `json:"input"`
	Tokens               []mcpQuickCaptureToken       `json:"tokens"`
	Entry                mcpLedgerEntry               `json:"entry"`
	Warnings             []string                     `json:"warnings"`
	RequiredConfirmation draftConfirmationRequirement `json:"required_confirmation"`
	Receipt              draftReceipt                 `json:"receipt"`
}
type fxDraftSnapshotData struct {
	FXDraftID            string                       `json:"fx_draft_id"`
	Status               string                       `json:"status"`
	BaseCurrency         string                       `json:"base_currency"`
	QuoteCurrency        string                       `json:"quote_currency"`
	RateNum              int64                        `json:"rate_num"`
	RateDen              int64                        `json:"rate_den"`
	RateRef              UntrustedText                `json:"rate_ref"`
	RateTimestamp        string                       `json:"rate_timestamp"`
	StaleAfterSeconds    int64                        `json:"stale_after_seconds"`
	RoundingMode         string                       `json:"rounding_mode"`
	RequiredConfirmation draftConfirmationRequirement `json:"required_confirmation"`
	Receipt              draftReceipt                 `json:"receipt"`
}
type fxConfirmSnapshotData struct {
	FXDraftID  string         `json:"fx_draft_id"`
	SnapshotID string         `json:"snapshot_id"`
	Snapshot   mcpFXSnapshot  `json:"snapshot"`
	Receipt    confirmReceipt `json:"receipt"`
}
type archiveCandidatesCounts struct {
	RemovedAttachmentLinks int `json:"removed_attachment_links"`
	VoidedEntries          int `json:"voided_entries"`
	ArchivedAssets         int `json:"archived_assets"`
	ArchivedLiabilities    int `json:"archived_liabilities"`
	EndedSubscriptions     int `json:"ended_subscriptions"`
	SettledReimbursements  int `json:"settled_reimbursements"`
	TerminalGoals          int `json:"terminal_goals"`
}
type archiveCandidatesData struct {
	ArchiveDir  string                  `json:"archive_dir"`
	Bundles     []store.ArchiveRecord   `json:"bundles"`
	Candidates  archiveCandidatesCounts `json:"candidates"`
	BundleCount int                     `json:"bundle_count"`
}
type archiveExportReceipt struct {
	IdempotencyKey   string `json:"idempotency_key"`
	IdempotentReplay bool   `json:"idempotent_replay"`
	AuditID          string `json:"audit_id"`
}
type archiveExportData struct {
	ArchiveFile     string               `json:"archive_file"`
	ArchivePath     string               `json:"archive_path"`
	CreatedAt       string               `json:"created_at"`
	ArchiveBytes    int64                `json:"archive_bytes"`
	ArchiveSHA256   string               `json:"archive_sha256"`
	DBBytes         int64                `json:"db_bytes"`
	DBSHA256        string               `json:"db_sha256"`
	SchemaVersion   int                  `json:"schema_version"`
	AttachmentCount int                  `json:"attachment_count"`
	RowCounts       map[string]int64     `json:"row_counts"`
	AuditHeadHash   string               `json:"audit_head_hash,omitempty"`
	Receipt         archiveExportReceipt `json:"receipt"`
}
type archiveExportResult struct {
	Fingerprint string            `json:"-"`
	Data        archiveExportData `json:"data"`
}

func projectLedgerEntry(snap app.EntrySnapshot, lin *app.LineageSummary, allowSensitive bool) mcpLedgerEntry {
	var note *UntrustedText
	redacted := false
	if snap.Note != nil {
		if allowSensitive {
			note = markUntrustedPtr("note", snap.Note)
		} else {
			redacted = true
		}
	}
	refs := snap.SourceRefs
	if refs == nil {
		refs = []string{}
	}
	out := mcpLedgerEntry{
		EntryID: snap.EntryID, OccurredAt: snap.OccurredAt, BusinessDate: snap.BusinessDate, AmountMinor: snap.AmountMinor,
		Currency: snap.Currency, Direction: snap.Direction, Status: snap.Status, AccountID: snap.AccountID, CategoryID: snap.CategoryID,
		Merchant: markUntrustedPtr("merchant", snap.MerchantName), Note: note, NoteRedacted: redacted, PendingReason: snap.PendingReason,
		ConfirmedAt: snap.ConfirmedAt, ExcludedReason: snap.ExcludedReason, VoidedAt: snap.VoidedAt, VoidReason: markUntrustedPtr("void_reason", snap.VoidReason),
		SourceRefs: refs, Revision: snap.Revision,
	}
	if lin != nil {
		out.Lineage = &mcpLineage{*lin, markUntrustedPtr("raw_label", lin.RawLabel)}
	}
	return out
}

func projectSubscription(sub model.Subscription) mcpSubscription {
	refs := []string{}
	if sub.SourceID != "" {
		refs = append(refs, sub.SourceID)
	}
	return mcpSubscription{sub.SubscriptionID, sub.AccountID, sub.SourceID, markUntrusted("merchant", sub.MerchantName), markUntrustedPtr("plan_name", sub.PlanName), sub.PriceMinor, sub.Currency, sub.BillingPeriod, sub.NextRenewalAt, sub.LifecycleStatus, refs, sub.Revision}
}

func projectSubscriptionSnapshot(s app.SubscriptionSnapshot) mcpSubscription {
	return projectSubscription(model.Subscription{SubscriptionID: s.SubscriptionID, AccountID: s.AccountID, SourceID: s.SourceID, MerchantName: s.MerchantName, PlanName: s.PlanName, PriceMinor: s.PriceMinor, Currency: s.Currency, BillingPeriod: s.BillingPeriod, NextRenewalAt: s.NextRenewalAt, LifecycleStatus: s.LifecycleStatus, Revision: s.Revision})
}

func projectAnomaly(c model.EventCase) mcpAnomaly {
	refs := c.ResourceRefs
	if refs == nil {
		refs = []string{}
	}
	return mcpAnomaly{c.CaseID, c.CaseID, c.Kind, c.Severity, c.Status, refs, c.DedupeKey, c.DetectedAt, c.Revision}
}

func projectFXSnapshot(snap model.FXRateSnapshot) mcpFXSnapshot {
	return mcpFXSnapshot{snap, markUntrusted("rate_ref", snap.RateRef), snap.RateTimestampEpochMS}
}

func projectStoreAttachment(it store.AttachmentItem) mcpAttachmentItem {
	return mcpAttachmentItem{it, markUntrusted("attachment_caption", it.Caption), markUntrusted("attachment_filename", it.OrigFilename)}
}

func convertRawSlices(raws []json.RawMessage) ([]app.AmortizationSlice, error) {
	if len(raws) == 0 {
		return nil, nil
	}
	out := make([]app.AmortizationSlice, len(raws))
	for i, raw := range raws {
		if err := validateStrictInt64Keys(raw, "amount_minor", "remainder_minor"); err != nil {
			return nil, err
		}
		var cs amortizationSliceArg
		if err := decodeStrictArgs(raw, &cs); err != nil {
			return nil, err
		}
		var rem int64
		overrideIf(&rem, cs.RemainderMinor)
		out[i] = app.AmortizationSlice{Index: i, PeriodStart: cs.PeriodStart, PeriodEnd: cs.PeriodEnd, AmountMinor: cs.AmountMinor, RemainderMinor: rem, Currency: cs.Currency}
	}
	return out, nil
}

func coreTools() []registeredTool {
	curPat, idemProp, tokProp := sPat("^[A-Z]{3}$"), sStrLen(1, 200), sStrLen(1, 0, "Single-use human-issued confirmation token")
	sliceItem := sNestedObj(M{"index": sIntMin(0), "period_start": sStr(), "period_end": sStr(), "amount_minor": sIntMin(0), "remainder_minor": sIntMin(0), "currency": curPat, "status": sStr()}, "period_start", "period_end", "amount_minor")
	confirmSchema := func(idKey string, withReason bool) M {
		p := M{idKey: sStrLen(1, 0), "confirmation_token": tokProp, "expected_revision": sIntMin(1)}
		if withReason {
			p["reason"] = sStrLen(0, 1024)
		}
		return objectSchema(p, idKey, "confirmation_token", "expected_revision")
	}

	return []registeredTool{
		// --- Ledger ---
		regTool(toolSpec{
			name: toolLedgerQuery, ann: readAnnotations("Query Ledger Entries"), scope: "ledger.query", formula: ledger.Formula,
			desc:   "Query ledger entries with date/account/category/status/keyword filters and cursor pagination. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"from": sStr(), "to": sStr(), "account_ids": sArr(sStr()), "category_ids": sArr(sStr()), "status": sEnum("all", "pending", "draft", "confirmed", "excluded", "voided"), "keyword": sStr(), "cursor": sStr(), "page_size": sInt(1, 100), "include_lineage": sBool()}),
		}, func(ctx context.Context, s *Server, a struct {
			From           string   `json:"from,omitempty"`
			To             string   `json:"to,omitempty"`
			AccountIDs     []string `json:"account_ids,omitempty"`
			CategoryIDs    []string `json:"category_ids,omitempty"`
			Status         string   `json:"status,omitempty"`
			Keyword        string   `json:"keyword,omitempty"`
			Cursor         string   `json:"cursor,omitempty"`
			PageSize       int      `json:"page_size,omitempty"`
			IncludeLineage bool     `json:"include_lineage,omitempty"`
		}, _ time.Time) (toolResult, error) {
			accts, err := s.intersectAccountScope(a.AccountIDs)
			if err != nil {
				return toolResult{}, err
			}
			res, err := s.app.QueryEntries(ctx, app.EntryQuery{From: a.From, To: a.To, AccountIDs: accts, CategoryIDs: a.CategoryIDs, Status: a.Status, Keyword: a.Keyword, SearchNotes: s.policy.AllowSensitive, Cursor: a.Cursor, PageSize: a.PageSize, IncludeLineage: a.IncludeLineage})
			if err != nil {
				return toolResult{}, err
			}
			items, refs := make([]mcpLedgerEntry, 0, len(res.Items)), make([]string, 0, len(res.Items))
			for _, it := range res.Items {
				items = append(items, projectLedgerEntry(it.EntrySnapshot, it.Lineage, s.policy.AllowSensitive))
				refs = append(refs, it.EntryID)
			}
			stLbl, sensLbl := a.Status, "redacted"
			if strings.TrimSpace(stLbl) == "" {
				stLbl = "all"
			}
			if s.policy.AllowSensitive {
				sensLbl = "allowed"
			}
			state, warns := stateOrEmpty(res.Total), []string{}
			if res.Total > 0 && len(res.Coverage.MissingRanges) > 0 {
				state, warns = model.StatePartial, append(warns, fmt.Sprintf("来源覆盖有缺口：%s 至 %s", res.Coverage.MissingRanges[0].From, res.Coverage.MissingRanges[0].To))
			}
			return toolResult{data: ledgerQueryData{items, res.Total, res.NextCursor}, state: state, asOf: res.AsOf, cov: &res.Coverage, scope: fmt.Sprintf("ledger.query; status=%s; from=%s; to=%s; sensitive=%s", stLbl, emptyDash(a.From), emptyDash(a.To), sensLbl), refs: refs, warnings: warns}, nil
		}),

		regTool(toolSpec{
			name: toolLedgerDraft, ann: writeDIdem("Create Ledger Draft"), scope: "ledger.draft; permission=D; status=pending", formula: "draft-v1", strictIntKeys: []string{"amount_minor"},
			desc:   "Create a pending ledger entry draft with idempotency key and hash-chained audit trail. Never writes confirmed entries. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"idempotency_key": idemProp, "occurred_at": M{"type": "string", "format": "date-time"}, "currency": curPat, "amount_minor": sIntMin(1), "direction": sEnum("expense", "income", "refund", "transfer"), "account_id": sStr(), "category_id": sStr(), "merchant": sStrLen(0, 512), "note": sStrLen(0, 4096), "source_ref": sStrLen(0, 512), "confidence": sNum(0, 1)}, "idempotency_key", "occurred_at", "currency", "amount_minor", "direction"),
		}, func(ctx context.Context, s *Server, a struct {
			IdempotencyKey string   `json:"idempotency_key"`
			OccurredAt     string   `json:"occurred_at"`
			Currency       string   `json:"currency"`
			AmountMinor    *int64   `json:"amount_minor"`
			Direction      string   `json:"direction"`
			AccountID      string   `json:"account_id,omitempty"`
			CategoryID     *string  `json:"category_id,omitempty"`
			Merchant       *string  `json:"merchant,omitempty"`
			Note           *string  `json:"note,omitempty"`
			SourceRef      string   `json:"source_ref,omitempty"`
			Confidence     *float64 `json:"confidence,omitempty"`
		}, _ time.Time) (toolResult, error) {
			occRaw, cur, dir := strings.TrimSpace(a.OccurredAt), strings.TrimSpace(a.Currency), strings.TrimSpace(a.Direction)
			if t, err := time.Parse(time.RFC3339Nano, occRaw); occRaw == "" || err != nil || t.Year() < 1 {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("occurred_at 必须是带明确 offset 的 RFC 3339 时间: %q", a.OccurredAt))
			}
			if a.AmountMinor == nil || *a.AmountMinor <= 0 {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "amount_minor 必填且必须为正整数（分）")
			}
			if len(cur) != 3 || cur != strings.ToUpper(cur) {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("currency 必须为大写 3 字母 ISO 4217 编码: %q", a.Currency))
			}
			if dir != "expense" && dir != "income" && dir != "refund" && dir != "transfer" {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("direction 必填且必须为 expense|income|refund|transfer，收到 %q", a.Direction))
			}
			if (a.Merchant != nil && len(*a.Merchant) > 512) || (a.Note != nil && len(*a.Note) > 4096) || len(a.SourceRef) > 512 || (a.Confidence != nil && (math.IsNaN(*a.Confidence) || math.IsInf(*a.Confidence, 0) || *a.Confidence < 0 || *a.Confidence > 1)) {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "参数超出允许范围")
			}
			targetAcct := resolveManualAccount(a.AccountID, cur)
			if !s.policy.ResourceScope.AllowsAccount(targetAcct) {
				return toolResult{}, app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s，拒绝写入草稿", targetAcct))
			}
			var evRefs []string
			if sr := strings.TrimSpace(a.SourceRef); sr != "" {
				evRefs = append(evRefs, sr)
			}
			res, err := s.app.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: a.IdempotencyKey, ActorType: "agent", ActorID: s.policy.ActorID, Entrypoint: "mcp", OccurredAt: occRaw, AmountMinor: *a.AmountMinor, Currency: cur, Direction: dir, AccountID: strings.TrimSpace(a.AccountID), CategoryID: a.CategoryID, MerchantName: a.Merchant, Note: a.Note, Status: "pending", PendingReason: "missing_evidence", EvidenceRefs: evRefs})
			if err != nil {
				return toolResult{}, err
			}
			needsReview, warns := false, []string{}
			if a.Confidence != nil && *a.Confidence < 0.5 {
				needsReview, warns = true, append(warns, fmt.Sprintf("confidence=%.2f 偏低，已标记 needs_review，待人工复核", *a.Confidence))
			}
			if res.IdempotentReplay {
				warns = append(warns, "idempotent_replay=true：复用既有草稿，未重复落库")
			}
			data := ledgerDraftData{
				DraftID: res.EntryID, Entry: projectLedgerEntry(res.Entry, nil, true),
				Validation:           draftValidation{true, needsReview, a.Confidence, []string{"idempotency_key_validated", "occurred_at_rfc3339_offset", "amount_minor_positive_int64", "currency_iso4217", "direction_valid", "status_enforced_pending"}},
				RequiredConfirmation: makeConfirmReq(app.BuildConfirmationEntryInfo(app.ActionConfirmLedger, res.EntryID, res.Revision), res.Revision),
				Receipt:              draftReceipt{res.AuditID, res.ChangeID, res.ChangeSeq, a.IdempotencyKey, res.IdempotentReplay, res.AfterHash, res.EventHash, res.OccurredAt},
			}
			return toolResult{data: data, refs: []string{res.EntryID, res.AuditID, res.ChangeID}, warnings: warns}, nil
		}),

		regTool(toolSpec{
			name: toolLedgerConfirm, ann: writeCAnnotations("Confirm Ledger Draft", false), scope: "ledger.confirm; permission=C", formula: "confirm-v1",
			desc:   "Confirm a pending ledger draft into confirmed state. Requires single-use confirmation_token and matching expected_revision. [permission_level=C; human_confirmation=true]",
			schema: confirmSchema("draft_id", true),
		}, func(ctx context.Context, s *Server, a confirmDraftArgs, _ time.Time) (toolResult, error) {
			if err := requireConfirmToken(app.ActionConfirmLedger, a.DraftID, a.ExpectedRevision, a.ConfirmationToken); err != nil {
				return toolResult{}, err
			}
			if err := s.checkEntryAccountScope(ctx, a.DraftID); err != nil {
				return toolResult{}, err
			}
			res, err := s.app.ConfirmLedgerDraft(ctx, app.ConfirmLedgerDraftRequest{DraftID: a.DraftID, ConfirmationToken: a.ConfirmationToken, ExpectedRevision: a.ExpectedRevision, Reason: a.Reason, ActorType: "agent", ActorID: s.policy.ActorID, Entrypoint: "mcp"})
			if err != nil {
				return toolResult{}, err
			}
			return toolResult{
				data: ledgerConfirmData{res.EntryID, res.Status, res.Revision, projectLedgerEntry(res.Entry, nil, s.policy.AllowSensitive), confirmReceipt{res.AuditID, res.ChangeID, res.ChangeSeq, res.TokenID, res.ConfirmedBy, res.BeforeHash, res.AfterHash, res.PrevEventHash, res.EventHash, res.OccurredAt}},
				refs: []string{res.EntryID, res.AuditID, res.ChangeID, res.TokenID},
			}, nil
		}),

		regTool(toolSpec{
			name: toolLedgerReverse, ann: writeCAnnotations("Reverse Confirmed Ledger Entry", true), scope: "ledger.reverse; permission=C; history_preserved=true", formula: "reverse-v1",
			desc:   "Reverse a confirmed ledger entry by creating a compensating reversal entry while preserving history. [permission_level=C; human_confirmation=true]",
			schema: objectSchema(M{"entry_id": sStrLen(1, 0), "idempotency_key": idemProp, "reason": sStrLen(1, 1024), "expected_revision": sIntMin(1), "confirmation_token": tokProp}, "entry_id", "idempotency_key", "reason", "expected_revision", "confirmation_token"),
		}, func(ctx context.Context, s *Server, a struct {
			EntryID           string `json:"entry_id"`
			IdempotencyKey    string `json:"idempotency_key"`
			Reason            string `json:"reason"`
			ExpectedRevision  int    `json:"expected_revision"`
			ConfirmationToken string `json:"confirmation_token"`
		}, _ time.Time) (toolResult, error) {
			if err := requireConfirmToken(app.ActionReverseLedger, a.EntryID, a.ExpectedRevision, a.ConfirmationToken); err != nil {
				return toolResult{}, err
			}
			if err := s.checkEntryAccountScope(ctx, a.EntryID); err != nil {
				return toolResult{}, err
			}
			res, err := s.app.ReverseLedgerEntry(ctx, app.ReverseLedgerEntryRequest{EntryID: a.EntryID, IdempotencyKey: a.IdempotencyKey, Reason: a.Reason, ExpectedRevision: a.ExpectedRevision, ConfirmationToken: a.ConfirmationToken, ActorType: "agent", ActorID: s.policy.ActorID, Entrypoint: "mcp"})
			if err != nil {
				return toolResult{}, err
			}
			return toolResult{
				data: ledgerReverseData{
					res.ReversalEntryID, res.ReversalEntryID, res.OriginalEntryID,
					projectLedgerEntry(res.OriginalEntry, nil, s.policy.AllowSensitive), projectLedgerEntry(res.ReversalEntry, nil, s.policy.AllowSensitive),
					draftConfirmationRequirement{false, "C", res.OriginalEntry.Revision, "ui://ledger/entry/" + res.OriginalEntryID, "", "已通过一次性人工确认令牌完成反向冲销，原记录完整保留"},
					confirmReceipt{res.AuditID, res.ChangeID, res.ChangeSeq, res.TokenID, res.ConfirmedBy, res.BeforeHash, res.AfterHash, res.PrevEventHash, res.EventHash, res.OccurredAt},
				},
				refs: []string{res.OriginalEntryID, res.ReversalEntryID, res.AuditID, res.TokenID},
			}, nil
		}),

		// --- Subscriptions ---
		regTool(toolSpec{
			name: toolSubscriptionsList, ann: readAnnotations("List Subscriptions"), scope: "subscriptions.list", formula: "subs-v1",
			desc:   "List persisted subscriptions with status, renewal deadline, merchant filter, and cursor pagination. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"status": sEnum("all", "trial", "active", "cancelled_pending_end", "suspected_stopped", "ended"), "renews_before": sStr(), "merchant": sStr(), "cursor": sStr(), "page_size": sInt(1, 100)}),
		}, func(ctx context.Context, s *Server, a struct {
			Status       string `json:"status,omitempty"`
			RenewsBefore string `json:"renews_before,omitempty"`
			Merchant     string `json:"merchant,omitempty"`
			Cursor       string `json:"cursor,omitempty"`
			PageSize     int    `json:"page_size,omitempty"`
		}, _ time.Time) (toolResult, error) {
			res, err := s.app.QuerySubscriptions(ctx, app.SubscriptionQuery{Status: a.Status, RenewsBefore: a.RenewsBefore, Merchant: a.Merchant, Cursor: a.Cursor, PageSize: a.PageSize})
			if err != nil {
				return toolResult{}, err
			}
			items, refs, unknownCnt := make([]mcpSubscription, 0, len(res.Items)), make([]string, 0, len(res.Items)), 0
			for _, sub := range res.Items {
				if !s.policy.ResourceScope.AllowsSubscription(sub.SubscriptionID) || (sub.AccountID != nil && !s.policy.ResourceScope.AllowsAccount(*sub.AccountID)) {
					continue
				}
				items = append(items, projectSubscription(sub))
				refs = append(refs, sub.SubscriptionID)
				if sub.PriceMinor == nil {
					unknownCnt++
				}
			}
			total, stLbl := res.Total, a.Status
			if len(s.policy.ResourceScope.SubscriptionIDs) > 0 || len(s.policy.ResourceScope.AccountIDs) > 0 {
				total = len(items)
			}
			if strings.TrimSpace(stLbl) == "" {
				stLbl = "all"
			}
			warns := []string{}
			if total > 0 && unknownCnt > 0 {
				warns = append(warns, fmt.Sprintf("有 %d 条订阅价格未知（price_minor=null，不代表 0）", unknownCnt))
			}
			return toolResult{data: subscriptionsListData{items, total, res.NextCursor}, state: stateOrEmpty(total), asOf: res.AsOf, cov: &res.Coverage, scope: fmt.Sprintf("subscriptions.list; status=%s; renews_before=%s", stLbl, emptyDash(a.RenewsBefore)), refs: refs, warnings: warns}, nil
		}),

		regTool(toolSpec{
			name: toolSubscriptionsDraftChange, ann: writeDIdem("Draft Subscription Change"), scope: "subscriptions.draft_change; permission=D; staged=true", formula: "subs-v1", strictIntKeys: []string{"price_minor"},
			desc:   "Create a D-level staged change draft for a subscription. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"subscription_id": sStrLen(1, 0), "operation": sEnum("pause", "cancel", "change_plan", "record_price"), "effective_at": sStr(), "reason": sStrLen(1, 1024), "idempotency_key": idemProp, "plan_name": sStrLen(0, 256), "price_minor": sIntMin(0), "billing_period": sEnum("weekly", "monthly", "quarterly", "half_yearly", "yearly", "irregular", "unknown"), "pending_end": sBool()}, "subscription_id", "operation", "effective_at", "reason", "idempotency_key"),
		}, func(ctx context.Context, s *Server, a struct {
			SubscriptionID string  `json:"subscription_id"`
			Operation      string  `json:"operation"`
			EffectiveAt    string  `json:"effective_at"`
			Reason         string  `json:"reason"`
			IdempotencyKey string  `json:"idempotency_key"`
			PlanName       *string `json:"plan_name,omitempty"`
			PriceMinor     *int64  `json:"price_minor,omitempty"`
			BillingPeriod  string  `json:"billing_period,omitempty"`
			PendingEnd     *bool   `json:"pending_end,omitempty"`
		}, _ time.Time) (toolResult, error) {
			if err := s.checkSubscriptionScope(ctx, a.SubscriptionID); err != nil {
				return toolResult{}, err
			}
			res, err := s.app.DraftSubscriptionChange(ctx, app.SubscriptionChangeDraftRequest{SubscriptionID: a.SubscriptionID, Operation: a.Operation, EffectiveAt: a.EffectiveAt, Reason: a.Reason, IdempotencyKey: a.IdempotencyKey, PlanName: a.PlanName, PriceMinor: a.PriceMinor, BillingPeriod: a.BillingPeriod, PendingEnd: a.PendingEnd, ActorType: "agent", ActorID: s.policy.ActorID, Entrypoint: "mcp"})
			if err != nil {
				return toolResult{}, err
			}
			warns := []string{}
			if res.IdempotentReplay {
				warns = append(warns, "idempotent_replay=true：复用既有订阅变更草稿")
			}
			return toolResult{
				data: subscriptionsDraftChangeData{res.ChangeDraftID, res.SubscriptionID, projectSubscriptionSnapshot(res.Before), projectSubscriptionSnapshot(res.After), res.Impact, makeConfirmReq(app.BuildConfirmationEntryInfo(app.ActionConfirmSubscriptionChange, res.ChangeDraftID, res.ExpectedRevision), res.ExpectedRevision), draftReceipt{AuditID: res.AuditID, IdempotencyKey: a.IdempotencyKey, IdempotentReplay: res.IdempotentReplay, AfterHash: res.AfterHash, EventHash: res.EventHash, OccurredAt: res.OccurredAt}},
				refs: []string{res.SubscriptionID, res.ChangeDraftID, res.AuditID}, warnings: warns,
			}, nil
		}),

		regTool(toolSpec{
			name: toolSubscriptionsConfirmChange, ann: writeCAnnotations("Confirm Subscription Change", true), scope: "subscriptions.confirm_change; permission=C; history_preserved=true", formula: "subs-v1",
			desc:   "Confirm and apply a staged subscription change draft. Requires single-use confirmation_token and expected_revision. [permission_level=C; human_confirmation=true]",
			schema: confirmSchema("change_draft_id", false),
		}, func(ctx context.Context, s *Server, a struct {
			ChangeDraftID     string `json:"change_draft_id"`
			ConfirmationToken string `json:"confirmation_token"`
			ExpectedRevision  int    `json:"expected_revision"`
		}, _ time.Time) (toolResult, error) {
			if err := requireConfirmToken(app.ActionConfirmSubscriptionChange, a.ChangeDraftID, a.ExpectedRevision, a.ConfirmationToken); err != nil {
				return toolResult{}, err
			}
			if (len(s.policy.ResourceScope.SubscriptionIDs) > 0 || len(s.policy.ResourceScope.AccountIDs) > 0) && strings.TrimSpace(a.ChangeDraftID) != "" {
				if subID, err := s.app.GetWorkflowDraftTarget(ctx, a.ChangeDraftID, "subscription_change"); err == nil {
					if err := s.checkSubscriptionScope(ctx, subID); err != nil {
						return toolResult{}, err
					}
				}
			}
			res, err := s.app.ConfirmSubscriptionChange(ctx, app.ConfirmSubscriptionChangeRequest{ChangeDraftID: a.ChangeDraftID, ConfirmationToken: a.ConfirmationToken, ExpectedRevision: a.ExpectedRevision, ActorType: "agent", ActorID: s.policy.ActorID, Entrypoint: "mcp"})
			if err != nil {
				return toolResult{}, err
			}
			ev := res.LifecycleEvent
			return toolResult{
				data: subscriptionsConfirmChangeData{res.SubscriptionID, mcpSubscriptionLifecycleEvent{ev.EventID, ev.SubscriptionID, ev.ChangeDraftID, ev.Operation, ev.EffectiveAt, markUntrusted("reason", ev.Reason), projectSubscriptionSnapshot(ev.Before), projectSubscriptionSnapshot(ev.After), ev.RevisionBefore, ev.RevisionAfter, ev.AuditID, ev.OccurredAt}, res.Revision, confirmReceipt{res.AuditID, res.ChangeID, res.ChangeSeq, res.TokenID, res.ConfirmedBy, res.BeforeHash, res.AfterHash, res.PrevEventHash, res.EventHash, res.OccurredAt}},
				refs: []string{res.SubscriptionID, ev.EventID, res.AuditID, res.TokenID},
			}, nil
		}),

		// --- Anomalies ---
		regTool(toolSpec{
			name: toolAnomaliesList, ann: readAnnotations("List Anomalies"), scope: "anomalies.list", formula: "review-v1",
			desc:   "List anomaly event cases with status, severity, kind, since filters and cursor pagination. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"status": sEnum("all", "detected", "open", "resolved", "ignored", "observing", "archived"), "severity": sEnum("all", "urgent", "attention", "notice"), "kind": sStr(), "since": sStr(), "cursor": sStr(), "page_size": sInt(1, 100)}),
		}, func(ctx context.Context, s *Server, a struct {
			Status   string `json:"status,omitempty"`
			Severity string `json:"severity,omitempty"`
			Kind     string `json:"kind,omitempty"`
			Since    string `json:"since,omitempty"`
			Cursor   string `json:"cursor,omitempty"`
			PageSize int    `json:"page_size,omitempty"`
		}, _ time.Time) (toolResult, error) {
			res, err := s.app.QueryAnomalies(ctx, app.AnomalyQuery{Status: a.Status, Severity: a.Severity, Kind: a.Kind, Since: a.Since, Cursor: a.Cursor, PageSize: a.PageSize})
			if err != nil {
				return toolResult{}, err
			}
			items, refs := make([]mcpAnomaly, 0, len(res.Items)), make([]string, 0, len(res.Items))
			for _, c := range res.Items {
				if s.policy.ResourceScope.AllowsAnomaly(c.CaseID) {
					items, refs = append(items, projectAnomaly(c)), append(refs, c.CaseID)
				}
			}
			total := res.Total
			if len(s.policy.ResourceScope.AnomalyIDs) > 0 {
				total = len(items)
			}
			return toolResult{data: anomaliesListData{items, total, res.NextCursor}, state: stateOrEmpty(total), asOf: res.AsOf, cov: &res.Coverage, scope: fmt.Sprintf("anomalies.list; status=%s; severity=%s; kind=%s", emptyDash(a.Status), emptyDash(a.Severity), emptyDash(a.Kind)), refs: refs}, nil
		}),

		regTool(toolSpec{
			name: toolAnomaliesTriageDraft, ann: writeDIdem("Create Anomaly Triage Draft"), scope: "anomalies.triage_draft; permission=D; staged=true", formula: "review-v1",
			desc:   "Create a D-level staged triage draft for an anomaly case. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"anomaly_id": sStrLen(1, 0), "disposition": sEnum("ignore", "link", "split", "request_review"), "links": sArr(sStr()), "note": sStrLen(0, 4096), "idempotency_key": idemProp}, "anomaly_id", "disposition", "idempotency_key"),
		}, func(ctx context.Context, s *Server, a struct {
			AnomalyID      string   `json:"anomaly_id"`
			Disposition    string   `json:"disposition"`
			Links          []string `json:"links,omitempty"`
			Note           string   `json:"note,omitempty"`
			IdempotencyKey string   `json:"idempotency_key"`
		}, _ time.Time) (toolResult, error) {
			if id := strings.TrimSpace(a.AnomalyID); id != "" && !s.policy.ResourceScope.AllowsAnomaly(id) {
				return toolResult{}, app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含异常 %s", id))
			}
			res, err := s.app.DraftAnomalyTriage(ctx, app.AnomalyTriageDraftRequest{AnomalyID: a.AnomalyID, Disposition: a.Disposition, Links: a.Links, Note: a.Note, IdempotencyKey: a.IdempotencyKey, ActorType: "agent", ActorID: s.policy.ActorID, Entrypoint: "mcp"})
			if err != nil {
				return toolResult{}, err
			}
			var noteUT *UntrustedText
			if res.Note != "" {
				u := markUntrusted("note", res.Note)
				noteUT = &u
			}
			warns := []string{}
			if res.IdempotentReplay {
				warns = append(warns, "idempotent_replay=true：复用既有异常分诊草稿")
			}
			return toolResult{
				data: anomaliesTriageDraftData{res.TriageDraftID, res.AnomalyID, res.ProposedDisposition, res.TargetStatus, res.Links, noteUT, res.Evidence, makeConfirmReq(app.BuildConfirmationEntryInfo(app.ActionConfirmAnomalyTriage, res.TriageDraftID, res.ExpectedRevision), res.ExpectedRevision), draftReceipt{AuditID: res.AuditID, IdempotencyKey: a.IdempotencyKey, IdempotentReplay: res.IdempotentReplay, AfterHash: res.AfterHash, EventHash: res.EventHash, OccurredAt: res.OccurredAt}},
				refs: []string{res.AnomalyID, res.TriageDraftID, res.AuditID}, warnings: warns,
			}, nil
		}),

		regTool(toolSpec{
			name: toolAnomaliesConfirmTriage, ann: writeCAnnotations("Confirm Anomaly Triage", false), scope: "anomalies.confirm_triage; permission=C; history_preserved=true", formula: "review-v1",
			desc:   "Confirm and apply a staged anomaly triage draft. Requires single-use confirmation_token and expected_revision. [permission_level=C; human_confirmation=true]",
			schema: confirmSchema("triage_draft_id", false),
		}, func(ctx context.Context, s *Server, a struct {
			TriageDraftID     string `json:"triage_draft_id"`
			ConfirmationToken string `json:"confirmation_token"`
			ExpectedRevision  int    `json:"expected_revision"`
		}, _ time.Time) (toolResult, error) {
			if err := requireConfirmToken(app.ActionConfirmAnomalyTriage, a.TriageDraftID, a.ExpectedRevision, a.ConfirmationToken); err != nil {
				return toolResult{}, err
			}
			if len(s.policy.ResourceScope.AnomalyIDs) > 0 && strings.TrimSpace(a.TriageDraftID) != "" {
				if anomID, err := s.app.GetWorkflowDraftTarget(ctx, a.TriageDraftID, "anomaly_triage"); err == nil && !s.policy.ResourceScope.AllowsAnomaly(anomID) {
					return toolResult{}, app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含异常 %s", anomID))
				}
			}
			res, err := s.app.ConfirmAnomalyTriage(ctx, app.ConfirmAnomalyTriageRequest{TriageDraftID: a.TriageDraftID, ConfirmationToken: a.ConfirmationToken, ExpectedRevision: a.ExpectedRevision, ActorType: "agent", ActorID: s.policy.ActorID, Entrypoint: "mcp"})
			if err != nil {
				return toolResult{}, err
			}
			return toolResult{
				data: anomaliesConfirmTriageData{res.AnomalyID, res.TriageRecordID, res.Disposition, res.Status, res.Revision, projectAnomaly(res.Anomaly), confirmReceipt{res.AuditID, res.ChangeID, res.ChangeSeq, res.TokenID, res.ConfirmedBy, res.BeforeHash, res.AfterHash, res.PrevEventHash, res.EventHash, res.OccurredAt}},
				refs: []string{res.AnomalyID, res.TriageRecordID, res.AuditID, res.TokenID},
			}, nil
		}),

		// --- Amortization ---
		regTool(toolSpec{
			name: toolAmortizationPreview, ann: readAnnotations("Preview Amortization Schedule"), scope: "amortization.preview", formula: "amort-v1",
			desc:   "Generate a read-only integer-exact amortization schedule for a confirmed entry. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"source_entry_id": sStrLen(1, 0), "method": sEnum("straight_line", "custom"), "start_date": sStr(), "end_date": sStr(), "currency": curPat, "custom_weights": sArr(sIntMin(1)), "custom_slices": sArr(sliceItem)}, "source_entry_id", "method", "start_date", "end_date"),
		}, func(ctx context.Context, s *Server, a struct {
			SourceEntryID string            `json:"source_entry_id"`
			Method        string            `json:"method"`
			StartDate     string            `json:"start_date"`
			EndDate       string            `json:"end_date"`
			Currency      string            `json:"currency,omitempty"`
			CustomWeights []json.RawMessage `json:"custom_weights,omitempty"`
			CustomSlices  []json.RawMessage `json:"custom_slices,omitempty"`
		}, _ time.Time) (toolResult, error) {
			if err := s.checkEntryAccountScope(ctx, a.SourceEntryID); err != nil {
				return toolResult{}, err
			}
			var weights []int64
			for _, raw := range a.CustomWeights {
				w, err := parseStrictInt64Token("custom_weights", raw)
				if err != nil {
					return toolResult{}, err
				}
				weights = append(weights, w)
			}
			slices, err := convertRawSlices(a.CustomSlices)
			if err != nil {
				return toolResult{}, err
			}
			res, err := s.app.PreviewAmortization(ctx, app.AmortizationPreviewRequest{SourceEntryID: a.SourceEntryID, Method: a.Method, StartDate: a.StartDate, EndDate: a.EndDate, Currency: a.Currency, CustomWeights: weights, CustomSlices: slices})
			if err != nil {
				return toolResult{}, err
			}
			return toolResult{data: amortizationPreviewData{res.PreviewHash, res.SourceEntryID, res.SourceRevision, res.Method, res.Currency, res.TotalAmountMinor, res.Schedule, res.RoundingRemainder, res.RoundingMode, res.SourceRefs}, asOf: res.AsOf, scope: fmt.Sprintf("amortization.preview; entry=%s; method=%s; currency=%s; read_only", res.SourceEntryID, res.Method, res.Currency), refs: res.SourceRefs}, nil
		}),

		regTool(toolSpec{
			name: toolAmortizationDraftApply, ann: writeDIdem("Create Amortization Apply Draft"), scope: "amortization.draft_apply; permission=D; status=preview", formula: "amort-v1",
			desc:   "Persist a D-level staged amortization schedule draft verified against preview_hash. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"preview_hash": sStrLen(1, 0), "source_entry_id": sStrLen(1, 0), "method": sEnum("straight_line", "custom"), "idempotency_key": idemProp, "schedule": sArr(sliceItem, 1)}, "preview_hash", "source_entry_id", "schedule", "idempotency_key"),
		}, func(ctx context.Context, s *Server, a struct {
			PreviewHash    string            `json:"preview_hash"`
			SourceEntryID  string            `json:"source_entry_id"`
			Schedule       []json.RawMessage `json:"schedule"`
			Method         string            `json:"method,omitempty"`
			IdempotencyKey string            `json:"idempotency_key"`
		}, _ time.Time) (toolResult, error) {
			if err := s.checkEntryAccountScope(ctx, a.SourceEntryID); err != nil {
				return toolResult{}, err
			}
			slices, err := convertRawSlices(a.Schedule)
			if err != nil {
				return toolResult{}, err
			}
			res, err := s.app.DraftApplyAmortization(ctx, app.AmortizationDraftApplyRequest{PreviewHash: a.PreviewHash, SourceEntryID: a.SourceEntryID, Schedule: slices, Method: a.Method, IdempotencyKey: a.IdempotencyKey, ActorType: "agent", ActorID: s.policy.ActorID, Entrypoint: "mcp"})
			if err != nil {
				return toolResult{}, err
			}
			warns, refs := []string{}, []string{res.SourceEntryID, res.DraftID, res.AuditID}
			if res.IdempotentReplay {
				warns = append(warns, "idempotent_replay=true：复用既有摊销应用草稿")
			}
			for _, sl := range res.CreatedSlices {
				refs = append(refs, sl.SliceID)
			}
			return toolResult{
				data: amortizationDraftApplyData{res.DraftID, res.SourceEntryID, res.PreviewHash, res.RoundingRemainder, res.CreatedSlices, draftConfirmationRequirement{true, "C", res.SourceRevision, "ui://amortization/draft/" + res.DraftID, fmt.Sprintf("yunshu amortization apply %s --confirm <token>", res.PreviewHash), "摊销切片已保存为 preview 草稿，不改变现金制已确认账目；需人工确认后生效"}, draftReceipt{AuditID: res.AuditID, IdempotencyKey: a.IdempotencyKey, IdempotentReplay: res.IdempotentReplay, AfterHash: res.AfterHash, EventHash: res.EventHash, OccurredAt: res.OccurredAt}},
				refs: refs, warnings: warns,
			}, nil
		}),

		regTool(toolSpec{
			name: toolAmortizationConfirmApply, ann: writeCAnnotations("Confirm Amortization Apply", false), scope: "amortization.confirm_apply; permission=C", formula: "amort-v1", strictIntKeys: []string{"expected_revision"},
			desc:   "Confirm and apply a staged amortization schedule draft. Requires single-use confirmation_token and expected_revision. [permission_level=C; human_confirmation=true]",
			schema: confirmSchema("draft_id", true),
		}, func(ctx context.Context, s *Server, a confirmDraftArgs, _ time.Time) (toolResult, error) {
			if err := requireConfirmToken(app.ActionConfirmAmortizationApply, a.DraftID, a.ExpectedRevision, a.ConfirmationToken); err != nil {
				return toolResult{}, err
			}
			if len(s.policy.ResourceScope.AccountIDs) > 0 && strings.TrimSpace(a.DraftID) != "" {
				if entryID, err := s.app.GetWorkflowDraftTarget(ctx, a.DraftID, "amortization_apply"); err == nil {
					if err := s.checkEntryAccountScope(ctx, entryID); err != nil {
						return toolResult{}, err
					}
				}
			}
			res, err := s.app.ConfirmAmortizationApply(ctx, app.ConfirmAmortizationApplyRequest{DraftID: a.DraftID, ConfirmationToken: a.ConfirmationToken, ExpectedRevision: a.ExpectedRevision, Reason: a.Reason, ActorType: "agent", ActorID: s.policy.ActorID, Entrypoint: "mcp"})
			if err != nil {
				return toolResult{}, err
			}
			refs := []string{res.SourceEntryID, res.DraftID, res.AuditID, res.TokenID}
			for _, sl := range res.AppliedSlices {
				refs = append(refs, sl.SliceID)
			}
			return toolResult{data: amortizationConfirmApplyData{res.DraftID, res.SourceEntryID, res.SourceRevision, res.PreviewHash, res.Method, res.AppliedSlices, confirmReceipt{res.AuditID, res.ChangeID, res.ChangeSeq, res.TokenID, res.ConfirmedBy, res.BeforeHash, res.AfterHash, res.PrevEventHash, res.EventHash, res.OccurredAt}}, refs: refs}, nil
		}),

		// --- Investments ---
		regTool(toolSpec{
			name: toolInvestmentsPositions, ann: readAnnotations("Query Investment Positions (Read-Only)"), scope: "investments.positions", formula: "balance-v1",
			desc:   "Read-only query of security positions with valuation timestamps and staleness flags. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"as_of": sStr(), "account_ids": sArr(sStr()), "symbol": sStr(), "include_lots": sBool()}),
		}, func(ctx context.Context, s *Server, a struct {
			AsOf        string   `json:"as_of,omitempty"`
			AccountIDs  []string `json:"account_ids,omitempty"`
			Symbol      string   `json:"symbol,omitempty"`
			IncludeLots bool     `json:"include_lots,omitempty"`
		}, _ time.Time) (toolResult, error) {
			accts, err := s.intersectAccountScope(a.AccountIDs)
			if err != nil {
				return toolResult{}, err
			}
			res, err := s.app.QueryInvestmentPositions(ctx, app.InvestmentPositionsQuery{AsOf: a.AsOf, AccountIDs: accts, Symbol: a.Symbol, IncludeLots: a.IncludeLots})
			if err != nil {
				return toolResult{}, err
			}
			refs := make([]string, 0, len(res.Positions))
			for _, p := range res.Positions {
				refs = append(refs, p.AssetID)
			}
			state, warns := model.StateComplete, []string{}
			if len(res.Positions) == 0 {
				state, warns = model.StateEmpty, append(warns, "尚未配置证券持仓数据源或无匹配持仓（未知 ≠ 0）")
			} else if res.StaleCount > 0 {
				state, warns = model.StatePartial, append(warns, fmt.Sprintf("有 %d 项持仓估值已过期或缺失（market_value_minor=null 或 stale=true，不伪装实时价）", res.StaleCount))
			}
			return toolResult{data: investmentsPositionsData{res.Positions, res.ValuationTime, res.PriceSources, res.StaleAfter, false}, state: state, asOf: res.AsOf, cov: &res.Coverage, scope: fmt.Sprintf("investments.positions; read_only=true; symbol=%s", emptyDash(a.Symbol)), refs: refs, warnings: warns}, nil
		}),

		regTool(toolSpec{
			name: toolInvestmentsReconcileDraft, ann: writeDIdem("Create Investment Reconcile Diff Draft"), scope: "investments.reconcile_draft; permission=D; diff_only=true; no_trade_execution=true", formula: "balance-v1",
			desc:   "Generate a D-level reconciliation diff draft comparing statement positions against stored holdings. NEVER executes trades. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"account_id": sStrLen(1, 0), "statement_ref": sStrLen(1, 512), "idempotency_key": idemProp, "observed_positions": sArr(sNestedObj(M{"asset_id": sStr(), "symbol": sStrLen(1, 64), "quantity_decimal": sStrLen(1, 0), "market_value_minor": sIntMin(0), "currency": curPat}, "symbol", "quantity_decimal", "currency"), 1)}, "account_id", "statement_ref", "observed_positions", "idempotency_key"),
		}, func(ctx context.Context, s *Server, a struct {
			AccountID         string            `json:"account_id"`
			StatementRef      string            `json:"statement_ref"`
			ObservedPositions []json.RawMessage `json:"observed_positions"`
			IdempotencyKey    string            `json:"idempotency_key"`
		}, _ time.Time) (toolResult, error) {
			if id := strings.TrimSpace(a.AccountID); id != "" && !s.policy.ResourceScope.AllowsAccount(id) {
				return toolResult{}, app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s", id))
			}
			obs := make([]app.ObservedPosition, len(a.ObservedPositions))
			for i, raw := range a.ObservedPositions {
				if err := validateStrictInt64Keys(raw, "market_value_minor"); err != nil {
					return toolResult{}, err
				}
				var op observedPositionArg
				if err := decodeStrictArgs(raw, &op); err != nil {
					return toolResult{}, err
				}
				obs[i] = app.ObservedPosition{AssetID: op.AssetID, Symbol: op.Symbol, QuantityDecimal: op.QuantityDecimal, MarketValueMinor: op.MarketValueMinor, Currency: op.Currency}
			}
			res, err := s.app.DraftInvestmentReconcile(ctx, app.InvestmentReconcileDraftRequest{AccountID: a.AccountID, StatementRef: a.StatementRef, ObservedPositions: obs, IdempotencyKey: a.IdempotencyKey, ActorType: "agent", ActorID: s.policy.ActorID, Entrypoint: "mcp"})
			if err != nil {
				return toolResult{}, err
			}
			warns := []string{}
			if res.IdempotentReplay {
				warns = append(warns, "idempotent_replay=true：复用既有投资对账差异草稿")
			}
			return toolResult{
				data: investmentsReconcileDraftData{res.DraftID, res.AccountID, markUntrusted("statement_ref", res.StatementRef), res.Differences, res.Evidence, false, draftConfirmationRequirement{true, "C", 1, "ui://investments/reconcile/" + res.DraftID, fmt.Sprintf("yunshu investment reconcile %s --dry-run", res.StatementRef), "仅生成投资持仓差异草稿，不修改资产且不执行任何证券买卖或转账"}, draftReceipt{AuditID: res.AuditID, IdempotencyKey: a.IdempotencyKey, IdempotentReplay: res.IdempotentReplay, AfterHash: res.AfterHash, EventHash: res.EventHash, OccurredAt: res.OccurredAt}},
				refs: []string{res.AccountID, res.DraftID, res.AuditID}, warnings: warns,
			}, nil
		}),

		regTool(toolSpec{
			name: toolInvestmentsConfirmReconcile, ann: writeCAnnotations("Confirm Investment Reconcile", false), scope: "investments.confirm_reconcile; permission=C; no_trade_execution=true", formula: "balance-v1", strictIntKeys: []string{"expected_revision"},
			desc:   "Confirm and apply a staged investment reconciliation diff draft. Requires single-use confirmation_token and expected_revision. [permission_level=C; human_confirmation=true]",
			schema: confirmSchema("draft_id", true),
		}, func(ctx context.Context, s *Server, a confirmDraftArgs, _ time.Time) (toolResult, error) {
			if err := requireConfirmToken(app.ActionConfirmInvestmentReconcile, a.DraftID, a.ExpectedRevision, a.ConfirmationToken); err != nil {
				return toolResult{}, err
			}
			if len(s.policy.ResourceScope.AccountIDs) > 0 && strings.TrimSpace(a.DraftID) != "" {
				if acctID, err := s.app.GetWorkflowDraftTarget(ctx, a.DraftID, "investment_reconcile"); err == nil && !s.policy.ResourceScope.AllowsAccount(acctID) {
					return toolResult{}, app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s", acctID))
				}
			}
			res, err := s.app.ConfirmInvestmentReconcile(ctx, app.ConfirmInvestmentReconcileRequest{DraftID: a.DraftID, ConfirmationToken: a.ConfirmationToken, ExpectedRevision: a.ExpectedRevision, Reason: a.Reason, ActorType: "agent", ActorID: s.policy.ActorID, Entrypoint: "mcp"})
			if err != nil {
				return toolResult{}, err
			}
			refs := append(append([]string{res.AccountID, res.DraftID, res.AuditID, res.TokenID}, res.UpdatedAssetIDs...), res.ValuationIDs...)
			return toolResult{data: investmentsConfirmReconcileData{res.DraftID, res.AccountID, markUntrusted("statement_ref", res.StatementRef), res.Differences, res.UpdatedAssetIDs, res.ValuationIDs, false, confirmReceipt{res.AuditID, res.ChangeID, res.ChangeSeq, res.TokenID, res.ConfirmedBy, res.BeforeHash, res.AfterHash, res.PrevEventHash, res.EventHash, res.OccurredAt}}, refs: refs}, nil
		}),

		// --- Reports & Audit ---
		regTool(toolSpec{
			name: toolReportsGenerate, ann: readAnnotations("Generate Financial Report"), scope: "reports.generate", formula: ledger.Formula,
			desc:   "Generate a read-only financial report (daily_check, monthly_review, subscription, anomaly, investment). [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"report": sEnum("daily_check", "monthly_review", "subscription", "anomaly", "investment"), "period": sStr(), "format": sEnum("json", "markdown", "csv"), "include_sensitive": sBool()}, "report"),
		}, func(ctx context.Context, s *Server, a struct {
			Report           string `json:"report"`
			Period           string `json:"period,omitempty"`
			Format           string `json:"format,omitempty"`
			IncludeSensitive bool   `json:"include_sensitive,omitempty"`
		}, _ time.Time) (toolResult, error) {
			if a.IncludeSensitive && !s.policy.AllowSensitive {
				return toolResult{}, app.NewError(app.CodePermissionDenied, false, "当前 MCP 会话禁止 include_sensitive=true（需启动时显式开启 --allow-sensitive）")
			}
			snap, err := s.app.GenerateReport(ctx, app.ReportQuery{Report: a.Report, Period: a.Period, Format: a.Format, IncludeSensitive: a.IncludeSensitive})
			if err != nil {
				return toolResult{}, err
			}
			ext, content := "json", any(nil)
			switch snap.Format {
			case "markdown":
				ext, content = "md", renderMarkdownReport(snap)
			case "csv":
				ext, content = "csv", renderCSVReport(snap)
			default:
				content = buildJSONReportContent(snap, a.IncludeSensitive)
			}
			warns := snap.Warnings
			if warns == nil {
				warns = []string{}
			}
			return toolResult{data: reportsGenerateData{snap.ReportID, snap.Report, snap.Period, snap.Format, snap.Status, fmt.Sprintf("inline://reports/%s.%s", snap.ReportID, ext), snap.Coverage, warns, content}, state: snap.Status, asOf: snap.AsOf, scope: snap.DataScope, formula: snap.Formula, cov: &snap.Coverage, refs: snap.Refs, warnings: warns}, nil
		}),

		regTool(toolSpec{
			name: toolAuditQuery, ann: readAnnotations("Query Audit Events"), scope: "audit.query", formula: "audit-v1", ownerOnly: true,
			desc:   "Query immutable hash-chained audit events (owner-only). [permission_level=R; human_confirmation=false; owner_only=true]",
			schema: objectSchema(M{"actor": sStr(), "action": sStr(), "from": sStr(), "to": sStr(), "resource_id": sStr(), "cursor": sStr(), "page_size": sInt(1, 100)}),
		}, func(ctx context.Context, s *Server, a struct {
			Actor      string `json:"actor,omitempty"`
			Action     string `json:"action,omitempty"`
			From       string `json:"from,omitempty"`
			To         string `json:"to,omitempty"`
			ResourceID string `json:"resource_id,omitempty"`
			Cursor     string `json:"cursor,omitempty"`
			PageSize   int    `json:"page_size,omitempty"`
		}, _ time.Time) (toolResult, error) {
			res, err := s.app.QueryAuditEvents(ctx, app.AuditQuery{Actor: a.Actor, Action: a.Action, From: a.From, To: a.To, ResourceID: a.ResourceID, Cursor: a.Cursor, PageSize: a.PageSize})
			if err != nil {
				return toolResult{}, err
			}
			refs := make([]string, 0, len(res.Events))
			for _, ev := range res.Events {
				refs = append(refs, ev.AuditID)
			}
			return toolResult{data: auditQueryData{res.Events, res.Total, res.NextCursor}, state: stateOrEmpty(res.Total), asOf: res.AsOf, scope: fmt.Sprintf("audit.query; order=newest_first; actor=%s; action=%s; resource=%s", emptyDash(a.Actor), emptyDash(a.Action), emptyDash(a.ResourceID)), refs: refs}, nil
		}),

		// --- Backup (list / verify / create; restore stays CLI-only) ---
		regTool(toolSpec{
			name: toolBackupList, ann: readAnnotations("List Backups"), scope: "backup.list", formula: "backup-v1",
			desc:   "List encrypted backup manifests from the configured object directory. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"object_dir": sStrLen(1, 0), "cursor": sStr(), "page_size": sInt(1, 100)}),
		}, func(ctx context.Context, s *Server, a struct {
			ObjectDir string `json:"object_dir,omitempty"`
			Cursor    string `json:"cursor,omitempty"`
			PageSize  int    `json:"page_size,omitempty"`
		}, _ time.Time) (toolResult, error) {
			m, err := s.openBackupManager(a.ObjectDir)
			if err != nil {
				return toolResult{}, err
			}
			items, err := m.List(ctx)
			if err != nil {
				return toolResult{}, app.NewError(app.CodeStorageUnavailable, true, err.Error())
			}
			offset, err := parseCursor(a.Cursor)
			if err != nil {
				return toolResult{}, err
			}
			ps := a.PageSize
			if ps <= 0 || ps > 100 {
				ps = 100
			}
			offset = min(offset, len(items))
			end := min(offset+ps, len(items))
			var next *string
			if end < len(items) {
				v := strconv.Itoa(end)
				next = &v
			}
			return toolResult{data: backupListData{items[offset:end], len(items), next}}, nil
		}),

		regTool(toolSpec{
			name: toolBackupVerify, ann: readAnnotations("Verify Backup"), scope: "backup.verify", formula: "backup-v1",
			desc:   "Verify backup ciphertext and optional plaintext checksum. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"backup_id": sStrLen(1, 0), "object_dir": sStrLen(1, 0), "mnemonic": sStr()}, "backup_id"),
		}, func(ctx context.Context, s *Server, a struct {
			BackupID  string `json:"backup_id"`
			ObjectDir string `json:"object_dir,omitempty"`
			Mnemonic  string `json:"mnemonic,omitempty"`
		}, _ time.Time) (toolResult, error) {
			if strings.TrimSpace(a.BackupID) == "" {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "backup_id 必填")
			}
			m, err := s.openBackupManager(a.ObjectDir)
			if err != nil {
				return toolResult{}, err
			}
			if err := m.Verify(ctx, a.BackupID, a.Mnemonic); err != nil {
				return toolResult{}, app.NewError(app.CodeStorageUnavailable, true, err.Error())
			}
			return toolResult{data: backupVerifyData{a.BackupID, true, strings.TrimSpace(a.Mnemonic) != ""}, refs: []string{a.BackupID}}, nil
		}),

		regTool(toolSpec{
			name: toolBackupCreate, ann: writeDIdem("Create Backup"), scope: "backup.create", formula: "backup-v1",
			desc:   "Create an encrypted full or incremental backup from the local SQLite snapshot. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"idempotency_key": idemProp, "object_dir": sStrLen(1, 0), "mnemonic": sStrLen(1, 0), "kind": sEnum(backup.KindFull, backup.KindIncremental), "base_id": sStr(), "schema_version": sIntMin(0), "chunk_size": sInt(1024, 64<<20)}, "idempotency_key", "mnemonic"),
		}, func(ctx context.Context, s *Server, a struct {
			IdempotencyKey string `json:"idempotency_key"`
			ObjectDir      string `json:"object_dir,omitempty"`
			Mnemonic       string `json:"mnemonic"`
			Kind           string `json:"kind,omitempty"`
			BaseID         string `json:"base_id,omitempty"`
			SchemaVersion  int    `json:"schema_version,omitempty"`
			ChunkSize      int    `json:"chunk_size,omitempty"`
		}, _ time.Time) (toolResult, error) {
			key := strings.TrimSpace(a.IdempotencyKey)
			if key == "" || strings.TrimSpace(a.Mnemonic) == "" {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "idempotency_key 与 mnemonic 必填")
			}
			dir, err := s.backupObjectDir(a.ObjectDir)
			if err != nil {
				return toolResult{}, err
			}
			fpRaw, _ := json.Marshal([]any{dir, a.Mnemonic, a.Kind, a.BaseID, a.SchemaVersion, a.ChunkSize})
			fp := fmt.Sprintf("%x", sha256.Sum256(fpRaw))
			s.backupMu.Lock()
			if prior, ok := s.backupIdempotency[key]; ok {
				s.backupMu.Unlock()
				if prior.Fingerprint != fp {
					return toolResult{}, app.NewError(app.CodeIdempotencyConflict, false, "idempotency_key 已绑定不同备份请求")
				}
				d := backupCreateData{Manifest: prior.Manifest}
				d.Receipt.IdempotencyKey, d.Receipt.AuditID = key, "idem_"+prior.Manifest.BackupID
				return toolResult{data: d, refs: []string{prior.Manifest.BackupID}, warnings: []string{"idempotent replay"}}, nil
			}
			s.backupMu.Unlock()
			if s.store == nil {
				return toolResult{}, app.NewError(app.CodeStorageUnavailable, true, "备份工具未绑定本地存储")
			}
			tmp, err := os.MkdirTemp("", "yunshu-mcp-backup-source-")
			if err != nil {
				return toolResult{}, app.NewError(app.CodeStorageUnavailable, true, err.Error())
			}
			defer os.RemoveAll(tmp)
			snap, err := s.store.Backup(tmp)
			if err != nil {
				return toolResult{}, app.NewError(app.CodeStorageUnavailable, true, err.Error())
			}
			m, err := s.openBackupManager(dir)
			if err != nil {
				return toolResult{}, err
			}
			created, err := m.CreateFromFile(ctx, snap.Path, backup.CreateOptions{Mnemonic: a.Mnemonic, Kind: a.Kind, BaseID: a.BaseID, SchemaVersion: a.SchemaVersion, ChunkSize: a.ChunkSize})
			if err != nil {
				return toolResult{}, app.NewError(app.CodeStorageUnavailable, true, err.Error())
			}
			s.backupMu.Lock()
			s.backupIdempotency[key] = backupCreateResult{fp, created}
			s.backupMu.Unlock()
			d := backupCreateData{Manifest: created}
			d.Receipt.IdempotencyKey, d.Receipt.AuditID = key, "audit_"+model.NewRequestID()
			return toolResult{data: d, refs: []string{created.BackupID, d.Receipt.AuditID}}, nil
		}),

		// --- Quick capture draft ---
		regTool(toolSpec{
			name: toolQuickCaptureDraft, ann: writeDIdem("Create Quick-Capture Pending Draft"), scope: "quick_capture.draft; permission=D; status=pending", formula: "quick-capture-v1",
			desc:   "Parse natural-language quick capture text and create a pending ledger draft. Never auto-confirms. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"text": sStrLen(1, 1000), "idempotency_key": idemProp, "as_of": sStr(), "account_id": sStr()}, "text", "idempotency_key"),
		}, func(ctx context.Context, s *Server, a struct {
			Text           string `json:"text"`
			IdempotencyKey string `json:"idempotency_key"`
			AsOf           string `json:"as_of,omitempty"`
			AccountID      string `json:"account_id,omitempty"`
		}, asOf time.Time) (toolResult, error) {
			if strings.TrimSpace(a.IdempotencyKey) == "" || len(a.IdempotencyKey) > 200 || strings.TrimSpace(a.Text) == "" || len(a.Text) > 1000 {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "text 与 idempotency_key 必填且不得超长")
			}
			parsedAsOf, err := parseAsOfTimestamp(a.AsOf, asOf)
			if err != nil {
				return toolResult{}, err
			}
			var parsed importsvc.QuickCaptureDraft
			if s.store != nil {
				parsed, err = importsvc.NewImporter(s.store).ParseQuickCapture(a.Text, parsedAsOf.Format(time.RFC3339))
			} else {
				parsed, err = importsvc.ParseQuickCapture(a.Text, parsedAsOf, nil, nil)
			}
			if err != nil {
				var se *importsvc.ServiceError
				if errors.As(err, &se) {
					return toolResult{}, app.NewError(se.Code, se.Retryable, se.Message)
				}
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, err.Error())
			}
			targetAcct := resolveManualAccount(a.AccountID, parsed.Currency)
			if !s.policy.ResourceScope.AllowsAccount(targetAcct) {
				return toolResult{}, app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s，拒绝创建快记草稿", targetAcct))
			}
			var notePtr *string
			if strings.TrimSpace(parsed.Note) != "" {
				n := parsed.Note
				notePtr = &n
			}
			res, err := s.app.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: a.IdempotencyKey, ActorType: "agent", ActorID: s.policy.ActorID, Entrypoint: "mcp", OccurredAt: parsed.OccurredAt, AmountMinor: parsed.AmountMinor, Currency: parsed.Currency, Direction: parsed.Direction, AccountID: strings.TrimSpace(a.AccountID), CategoryID: parsed.CategoryID, MerchantName: parsed.MerchantName, Note: notePtr, Status: "pending", PendingReason: "missing_evidence"})
			if err != nil {
				return toolResult{}, err
			}
			toks := make([]mcpQuickCaptureToken, 0, len(parsed.Tokens))
			for _, tok := range parsed.Tokens {
				toks = append(toks, mcpQuickCaptureToken{tok.Kind, markUntrusted("quick_capture_token", tok.Text), tok.Start, tok.End})
			}
			warns := append([]string{}, parsed.Warnings...)
			if res.IdempotentReplay {
				warns = append(warns, "idempotent_replay=true：复用既有快记草稿，未重复落库")
			}
			return toolResult{
				data: quickCaptureDraftData{res.EntryID, res.Entry.Status, markUntrusted("quick_capture_input", parsed.Input), toks, projectLedgerEntry(res.Entry, nil, true), warns, makeConfirmReq(app.BuildConfirmationEntryInfo(app.ActionConfirmLedger, res.EntryID, res.Revision), res.Revision), draftReceipt{res.AuditID, res.ChangeID, res.ChangeSeq, a.IdempotencyKey, res.IdempotentReplay, res.AfterHash, res.EventHash, res.OccurredAt}},
				refs: []string{res.EntryID, res.AuditID, res.ChangeID}, warnings: warns,
			}, nil
		}),

		// --- FX ---
		regTool(toolSpec{
			name: toolFXList, ann: readAnnotations("List FX Snapshots (Read-Only)"), scope: "fx.list", formula: "fx-v1",
			desc:   "Read-only list of immutable FX rate snapshots. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"base_currency": curPat, "quote_currency": curPat}),
		}, func(ctx context.Context, s *Server, a struct {
			BaseCurrency  string `json:"base_currency,omitempty"`
			QuoteCurrency string `json:"quote_currency,omitempty"`
		}, _ time.Time) (toolResult, error) {
			snaps, err := s.app.ListFXSnapshots(ctx, a.BaseCurrency, a.QuoteCurrency)
			if err != nil {
				return toolResult{}, err
			}
			items, refs := make([]mcpFXSnapshot, 0, len(snaps)), make([]string, 0, len(snaps))
			for _, sn := range snaps {
				items, refs = append(items, projectFXSnapshot(sn)), append(refs, sn.SnapshotID)
			}
			return toolResult{data: fxListData{items, len(items)}, state: stateOrEmpty(len(items)), refs: refs}, nil
		}),

		regTool(toolSpec{
			name: toolFXDraftSnapshot, ann: writeDIdem("Draft Immutable FX Snapshot"), scope: "fx.draft_snapshot; permission=D; status=pending", formula: "fx-draft-v1", strictIntKeys: []string{"rate_num", "rate_den", "stale_after_seconds"},
			desc:   "Create an immutable D-level FX rate snapshot draft with strict integer rational rate_num/rate_den. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"base_currency": curPat, "quote_currency": curPat, "rate_num": sIntMin(1), "rate_den": sIntMin(1), "rate_ref": sStrLen(1, 256), "rate_timestamp": M{"type": "string", "format": "date-time"}, "stale_after_seconds": sIntMin(1), "idempotency_key": idemProp, "reason": sStrLen(0, 512)}, "base_currency", "quote_currency", "rate_num", "rate_den", "rate_ref", "rate_timestamp", "stale_after_seconds", "idempotency_key"),
		}, func(ctx context.Context, s *Server, a struct {
			BaseCurrency      string `json:"base_currency"`
			QuoteCurrency     string `json:"quote_currency"`
			RateNum           *int64 `json:"rate_num"`
			RateDen           *int64 `json:"rate_den"`
			RateRef           string `json:"rate_ref"`
			RateTimestamp     string `json:"rate_timestamp"`
			StaleAfterSeconds *int64 `json:"stale_after_seconds"`
			IdempotencyKey    string `json:"idempotency_key"`
			Reason            string `json:"reason,omitempty"`
		}, asOf time.Time) (toolResult, error) {
			base, quote, rateRef, rateTS := strings.ToUpper(strings.TrimSpace(a.BaseCurrency)), strings.ToUpper(strings.TrimSpace(a.QuoteCurrency)), strings.TrimSpace(a.RateRef), strings.TrimSpace(a.RateTimestamp)
			_, okB := model.CurrencyExponent(base)
			_, okQ := model.CurrencyExponent(quote)
			if strings.TrimSpace(a.IdempotencyKey) == "" || len(a.IdempotencyKey) > 200 || !okB || !okQ || base == quote || a.RateNum == nil || *a.RateNum <= 0 || a.RateDen == nil || *a.RateDen <= 0 || a.StaleAfterSeconds == nil || *a.StaleAfterSeconds <= 0 || rateRef == "" {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "汇率草稿参数无效")
			}
			if _, err := time.Parse(time.RFC3339Nano, rateTS); err != nil {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "rate_timestamp 必须是带 offset 的 RFC 3339 时间")
			}
			if s.store == nil {
				return toolResult{}, app.NewError(app.CodeStorageUnavailable, true, "汇率草稿未绑定本地存储")
			}
			payload := M{"base_currency": base, "quote_currency": quote, "rate_num": *a.RateNum, "rate_den": *a.RateDen, "rate_ref": rateRef, "rate_timestamp": rateTS, "stale_after_seconds": *a.StaleAfterSeconds, "reason": strings.TrimSpace(a.Reason)}
			inputHash := app.HashSnapshot(M{"kind": v06DraftKindFX, "actor_id": s.policy.ActorID, "payload": payload})
			nowStr := asOf.In(model.Shanghai).Format(time.RFC3339Nano)
			var data fxDraftSnapshotData
			err := s.store.WithTx(ctx, func(tx *sql.Tx) error {
				if err := app.EnsureV06WorkflowDraftsTx(ctx, tx); err != nil {
					return err
				}
				var prevHash, prevResult string
				if rowErr := tx.QueryRowContext(ctx, `SELECT input_hash, result_json FROM v06_workflow_drafts WHERE kind = ? AND idempotency_key = ?`, v06DraftKindFX, a.IdempotencyKey).Scan(&prevHash, &prevResult); rowErr == nil {
					if prevHash != inputHash {
						return app.NewError(app.CodeIdempotencyConflict, false, "idempotency_key 已绑定不同的汇率草稿")
					}
					if err := json.Unmarshal([]byte(prevResult), &data); err != nil {
						return err
					}
					data.Receipt.IdempotentReplay = true
					return nil
				} else if !errors.Is(rowErr, sql.ErrNoRows) {
					return rowErr
				}
				draftID := "fxd_" + model.NewRequestID()
				aud, err := (&app.SQLAuditWriter{}).Append(ctx, tx, app.AuditRecord{TraceID: draftID, ActorID: s.policy.ActorID, ActorType: "agent", Entrypoint: "mcp", Action: "fx.draft_snapshot", PermissionUsed: "D", ResourceRefs: []string{draftID, base + "/" + quote}, IdempotencyKey: a.IdempotencyKey, AfterHash: app.HashSnapshot(payload), OccurredAt: nowStr})
				if err != nil {
					return err
				}
				data = fxDraftSnapshotData{draftID, "pending", base, quote, *a.RateNum, *a.RateDen, markUntrusted("rate_ref", rateRef), rateTS, *a.StaleAfterSeconds, "half_away_from_zero", draftConfirmationRequirement{true, "C", 1, "ui://fx/drafts/" + draftID, fmt.Sprintf("yunshu fx record --base %s --quote %s --rate-num %d --rate-den %d --rate-ref %q --rate-timestamp %s --stale-after %d --yes", base, quote, *a.RateNum, *a.RateDen, rateRef, rateTS, *a.StaleAfterSeconds), "汇率快照草稿禁止原地修改或自动生效，须人工确认后追加不可变汇率快照"}, draftReceipt{AuditID: aud.AuditID, IdempotencyKey: a.IdempotencyKey, AfterHash: aud.AfterHash, EventHash: aud.EventHash, OccurredAt: nowStr}}
				pb, _ := json.Marshal(payload)
				rb, _ := json.Marshal(data)
				_, err = tx.ExecContext(ctx, `INSERT INTO v06_workflow_drafts(draft_id, kind, target_id, base_revision, state, idempotency_key, input_hash, payload_json, result_json, audit_id, created_at, updated_at) VALUES (?, ?, ?, 1, 'pending', ?, ?, ?, ?, ?, ?, ?)`, draftID, v06DraftKindFX, base+"/"+quote, a.IdempotencyKey, inputHash, string(pb), string(rb), aud.AuditID, nowStr, nowStr)
				return err
			})
			if err != nil {
				return toolResult{}, app.MapError(err)
			}
			warns := []string{}
			if data.Receipt.IdempotentReplay {
				warns = append(warns, "idempotent_replay=true：复用既有汇率草稿，未重复落库")
			}
			return toolResult{data: data, refs: []string{data.FXDraftID, data.Receipt.AuditID}, warnings: warns}, nil
		}),

		regTool(toolSpec{
			name: toolFXConfirmSnapshot, ann: writeCAnnotations("Confirm FX Rate Snapshot", false), scope: "fx.confirm_snapshot; permission=C", formula: "fx-confirm-v1", strictIntKeys: []string{"expected_revision"},
			desc:   "Confirm and persist an immutable FX rate snapshot from a staged draft. Requires single-use confirmation_token and expected_revision. [permission_level=C; human_confirmation=true]",
			schema: confirmSchema("fx_draft_id", true),
		}, func(ctx context.Context, s *Server, a struct {
			FXDraftID         string `json:"fx_draft_id"`
			ConfirmationToken string `json:"confirmation_token"`
			ExpectedRevision  int    `json:"expected_revision"`
			Reason            string `json:"reason,omitempty"`
		}, _ time.Time) (toolResult, error) {
			if err := requireConfirmToken(app.ActionConfirmFXSnapshot, a.FXDraftID, a.ExpectedRevision, a.ConfirmationToken); err != nil {
				return toolResult{}, err
			}
			res, err := s.app.ConfirmFXSnapshot(ctx, app.ConfirmFXSnapshotRequest{FXDraftID: a.FXDraftID, ConfirmationToken: a.ConfirmationToken, ExpectedRevision: a.ExpectedRevision, Reason: a.Reason, ActorType: "agent", ActorID: s.policy.ActorID, Entrypoint: "mcp"})
			if err != nil {
				return toolResult{}, err
			}
			return toolResult{data: fxConfirmSnapshotData{res.FXDraftID, res.SnapshotID, projectFXSnapshot(res.Snapshot), confirmReceipt{res.AuditID, res.ChangeID, res.ChangeSeq, res.TokenID, res.ConfirmedBy, res.BeforeHash, res.AfterHash, res.PrevEventHash, res.EventHash, res.OccurredAt}}, refs: []string{res.SnapshotID, res.FXDraftID, res.AuditID, res.TokenID}}, nil
		}),

		// --- Attachments & Remote Evidence URL (v2.2) ---
		regTool(toolSpec{
			name: toolAttachmentsList, ann: readAnnotations("List Entity Attachments (Read-Only)"), scope: "attachments.list", formula: "attachments-v1",
			desc:   "Read-only list of attachment metadata linked to an entity (never exposes raw bytes). Includes remote URL evidence metadata. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"entity_type": sEnum("entry", "goal", "asset", "liability", "valuation", "account"), "entity_id": sStrLen(1, 0)}, "entity_type", "entity_id"),
		}, func(ctx context.Context, s *Server, a struct {
			EntityType string `json:"entity_type"`
			EntityID   string `json:"entity_id"`
		}, _ time.Time) (toolResult, error) {
			if err := s.checkAttachmentEntityScope(ctx, a.EntityType, a.EntityID); err != nil {
				return toolResult{}, err
			}
			var out []mcpAttachmentItem
			var refs []string
			if s.store != nil {
				items, err := s.store.ListAttachments(ctx, a.EntityType, a.EntityID)
				if err != nil {
					return toolResult{}, err
				}
				for _, it := range items {
					out, refs = append(out, projectStoreAttachment(it)), append(refs, it.LinkID)
				}
			} else {
				items, err := s.app.ListAttachments(ctx, a.EntityType, a.EntityID)
				if err != nil {
					return toolResult{}, err
				}
				for _, it := range items {
					out = append(out, projectStoreAttachment(store.AttachmentItem{LinkID: it.LinkID, BlobID: it.BlobID, EntityType: it.EntityType, EntityID: it.EntityID, Role: it.Role, Caption: it.Caption, SortOrder: it.SortOrder, CreatedAt: it.CreatedAt, SHA256: it.SHA256, MimeType: it.MimeType, Ext: it.Ext, ByteSize: it.ByteSize, Width: it.Width, Height: it.Height, OrigFilename: it.OrigFilename, ExifStripped: it.ExifStripped, HasThumb: it.HasThumb}))
					refs = append(refs, it.LinkID)
				}
			}
			if out == nil {
				out = []mcpAttachmentItem{}
			}
			return toolResult{data: attachmentsListData{out, len(out)}, state: stateOrEmpty(len(out)), refs: refs}, nil
		}),

		regTool(toolSpec{
			name: toolAttachEvidenceURL, ann: writeDAnnotations("Attach Remote Evidence URL", true), scope: "attachments.attach_url; permission=D", formula: "attachments-v2",
			desc:   "Attach remote http/https evidence URL to an entity in hybrid mode: archive (SSRF-safe download into local vault with EXIF strip & SHA-256 dedupe) or link (lightweight remote_link reference). [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"entity_type": sEnum("entry", "goal", "asset", "liability", "valuation", "account"), "entity_id": sStrLen(1, 0), "url": sStrLen(1, 2048), "mode": sEnum(store.RemoteAttachModeArchive, store.RemoteAttachModeLink), "role": sStrLen(1, 64), "provider": sStrLen(0, 64), "caption": sStrLen(0, 1024)}, "entity_id", "url"),
		}, func(ctx context.Context, s *Server, a struct {
			EntityType string `json:"entity_type,omitempty"`
			EntityID   string `json:"entity_id"`
			URL        string `json:"url"`
			Mode       string `json:"mode,omitempty"`
			Role       string `json:"role,omitempty"`
			Provider   string `json:"provider,omitempty"`
			Caption    string `json:"caption,omitempty"`
		}, _ time.Time) (toolResult, error) {
			if s.store == nil {
				return toolResult{}, app.NewError(app.CodeStorageUnavailable, true, "附件工具未绑定本地存储")
			}
			et := strings.TrimSpace(a.EntityType)
			if et == "" {
				et = "entry"
			}
			if err := s.checkAttachmentEntityScope(ctx, et, a.EntityID); err != nil {
				return toolResult{}, err
			}
			var proxyCfg *netproxy.ProxyConfig
			if dir, err := s.resolveProxyDir(); err == nil {
				if cfg, lErr := netproxy.NewStore(dir, s.clock).Load(); lErr == nil {
					proxyCfg = &cfg
				}
			}
			item, err := s.store.AttachRemoteURL(ctx, store.AttachRemoteURLInput{EntityType: et, EntityID: a.EntityID, Role: a.Role, URL: a.URL, Mode: a.Mode, Provider: a.Provider, Caption: a.Caption, Actor: store.AuditActor{ActorType: "agent", ActorID: s.policy.ActorID, Entrypoint: "mcp"}, ProxyConfig: proxyCfg})
			if err != nil {
				if errors.Is(err, store.ErrAttachmentInvalid) {
					return toolResult{}, app.NewError(app.CodeInvalidArgument, false, err.Error())
				}
				return toolResult{}, err
			}
			return toolResult{data: projectStoreAttachment(item), refs: []string{item.LinkID, item.BlobID, a.EntityID}}, nil
		}),

		// --- Archive ---
		regTool(toolSpec{
			name: toolArchiveCandidates, ann: readAnnotations("Inspect Archive Candidates (Read-Only)"), scope: "archive.candidates", formula: "archive-v1",
			desc:   "Read-only inspection of existing .ysarchive.zip bundles and archivable candidate counts. [permission_level=R; human_confirmation=false]",
			schema: objectSchema(M{"archive_dir": sStrLen(1, 0)}),
		}, func(ctx context.Context, s *Server, a struct {
			ArchiveDir string `json:"archive_dir,omitempty"`
		}, _ time.Time) (toolResult, error) {
			if s.store == nil {
				return toolResult{}, app.NewError(app.CodeStorageUnavailable, true, "归档工具未绑定本地存储")
			}
			targetDir, err := resolveSafeMCPArchiveDir(s, a.ArchiveDir)
			if err != nil {
				return toolResult{}, err
			}
			bundles, err := store.ListArchiveBundles(targetDir)
			if err != nil {
				return toolResult{}, app.NewError(app.CodeStorageUnavailable, true, err.Error())
			}
			if bundles == nil {
				bundles = []store.ArchiveRecord{}
			}
			var counts archiveCandidatesCounts
			err = s.store.WithReadTx(ctx, func(tx *sql.Tx) error {
				for _, q := range []struct {
					tbl, sql string
					dst      *int
				}{
					{"attachment_link", `SELECT COUNT(*) FROM attachment_link WHERE removed_at IS NOT NULL`, &counts.RemovedAttachmentLinks},
					{"ledger_entries", `SELECT COUNT(*) FROM ledger_entries WHERE status = 'voided'`, &counts.VoidedEntries},
					{"assets", `SELECT COUNT(*) FROM assets WHERE archived_at IS NOT NULL`, &counts.ArchivedAssets},
					{"liabilities", `SELECT COUNT(*) FROM liabilities WHERE archived_at IS NOT NULL`, &counts.ArchivedLiabilities},
					{"subscriptions", `SELECT COUNT(*) FROM subscriptions WHERE lifecycle_status = 'ended'`, &counts.EndedSubscriptions},
					{"reimbursement_claim", `SELECT COUNT(*) FROM reimbursement_claim WHERE status IN ('settled','rejected','written_off')`, &counts.SettledReimbursements},
					{"goals", `SELECT COUNT(*) FROM goals WHERE status IN ('achieved','cancelled','converted')`, &counts.TerminalGoals},
				} {
					var exists bool
					if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?)`, q.tbl).Scan(&exists); err != nil {
						return err
					}
					if exists {
						if err := tx.QueryRowContext(ctx, q.sql).Scan(q.dst); err != nil {
							return err
						}
					}
				}
				return nil
			})
			if err != nil {
				return toolResult{}, app.MapError(err)
			}
			refs := make([]string, 0, len(bundles))
			for _, b := range bundles {
				refs = append(refs, b.ArchiveFile)
			}
			return toolResult{data: archiveCandidatesData{targetDir, bundles, counts, len(bundles)}, refs: refs}, nil
		}),

		regTool(toolSpec{
			name: toolArchiveExport, ann: writeDIdem("Export Archive Bundle"), scope: "archive.export; permission=D", formula: "archive-v1",
			desc:   "Export a self-contained .ysarchive.zip bundle with idempotency_key. Archive restore remains strictly CLI-only. [permission_level=D; human_confirmation=true]",
			schema: objectSchema(M{"idempotency_key": idemProp, "dest_dir": sStrLen(1, 0)}, "idempotency_key"),
		}, func(ctx context.Context, s *Server, a struct {
			IdempotencyKey string `json:"idempotency_key"`
			DestDir        string `json:"dest_dir,omitempty"`
		}, _ time.Time) (toolResult, error) {
			key := strings.TrimSpace(a.IdempotencyKey)
			if key == "" || len(key) > 200 {
				return toolResult{}, app.NewError(app.CodeInvalidArgument, false, "idempotency_key 必填")
			}
			if s.store == nil {
				return toolResult{}, app.NewError(app.CodeStorageUnavailable, true, "归档导出未绑定本地存储")
			}
			targetDir, err := resolveSafeMCPArchiveDir(s, a.DestDir)
			if err != nil {
				return toolResult{}, err
			}
			fp := fmt.Sprintf("%x", sha256.Sum256([]byte(targetDir)))
			s.backupMu.Lock()
			if prior, ok := s.archiveIdempotency[key]; ok {
				s.backupMu.Unlock()
				if prior.Fingerprint != fp {
					return toolResult{}, app.NewError(app.CodeIdempotencyConflict, false, "idempotency_key 已绑定不同归档导出目录")
				}
				replay := prior.Data
				replay.Receipt.IdempotentReplay = true
				return toolResult{data: replay, refs: []string{replay.ArchiveFile, replay.Receipt.AuditID}, warnings: []string{"idempotent replay"}}, nil
			}
			s.backupMu.Unlock()
			m, err := s.store.ExportArchiveBundle(ctx, targetDir)
			if err != nil {
				return toolResult{}, app.NewError(app.CodeStorageUnavailable, true, err.Error())
			}
			f, err := os.Open(m.Path)
			if err != nil {
				return toolResult{}, app.NewError(app.CodeStorageUnavailable, true, err.Error())
			}
			h := sha256.New()
			n, copyErr := io.Copy(h, f)
			_ = f.Close()
			if copyErr != nil {
				return toolResult{}, app.NewError(app.CodeStorageUnavailable, true, copyErr.Error())
			}
			rc := m.RowCounts
			if rc == nil {
				rc = map[string]int64{}
			}
			auditID := "audit_" + model.NewRequestID()
			data := archiveExportData{filepath.Base(m.Path), m.Path, m.CreatedAt.In(model.Shanghai).Format(time.RFC3339), n, hex.EncodeToString(h.Sum(nil)), m.Bytes, m.SHA256, m.SchemaVersion, len(m.AttachmentHashes), rc, m.AuditHeadHash, archiveExportReceipt{key, false, auditID}}
			s.backupMu.Lock()
			s.archiveIdempotency[key] = archiveExportResult{fp, data}
			s.backupMu.Unlock()
			return toolResult{data: data, refs: []string{data.ArchiveFile, auditID}}, nil
		}),
	}
}

// --- Core helpers: backup, archive, attachment scope, reports ---

func (s *Server) checkAttachmentEntityScope(ctx context.Context, entityType, entityID string) error {
	if len(s.policy.ResourceScope.AccountIDs) == 0 {
		return nil
	}
	if entityType == "account" && !s.policy.ResourceScope.AllowsAccount(entityID) {
		return app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("当前会话资源范围不包含账户 %s", entityID))
	}
	if entityType == "entry" {
		return s.checkEntryAccountScope(ctx, entityID)
	}
	return nil
}

func (s *Server) backupObjectDir(raw string) (string, error) {
	dir := strings.TrimSpace(raw)
	if dir == "" {
		dir = strings.TrimSpace(s.backupDir)
	}
	if dir == "" {
		if env := strings.TrimSpace(os.Getenv("YUNSHU_BACKUP_DIR")); env != "" {
			dir = env
		} else if s.dbPath != "" {
			dir = filepath.Join(filepath.Dir(s.dbPath), "backups")
		}
	}
	if dir == "" {
		return "", app.NewError(app.CodeStorageUnavailable, true, "未配置备份对象目录")
	}
	return filepath.Clean(dir), nil
}

func (s *Server) openBackupManager(rawDir string) (*backup.Manager, error) {
	dir, err := s.backupObjectDir(rawDir)
	if err != nil {
		return nil, err
	}
	objects, err := backup.NewLocalObjectStore(dir)
	if err != nil {
		return nil, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("备份对象目录无效: %v", err))
	}
	m, err := backup.NewManager(objects)
	if err != nil {
		return nil, app.NewError(app.CodeStorageUnavailable, true, err.Error())
	}
	return m, nil
}

func parseCursor(raw string) (int, error) {
	if strings.TrimSpace(raw) == "" {
		return 0, nil
	}
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || n < 0 {
		return 0, app.NewError(app.CodeInvalidArgument, false, "cursor 必须是非负整数")
	}
	return n, nil
}

func resolveSafeMCPArchiveDir(s *Server, requested string) (string, error) {
	trimmed := strings.TrimSpace(requested)
	if trimmed == "" {
		if strings.TrimSpace(s.dbPath) != "" {
			return store.DefaultArchiveDir(s.dbPath), nil
		}
		if s.store != nil && strings.TrimSpace(s.store.Path()) != "" && s.store.Path() != ":memory:" {
			return store.DefaultArchiveDir(s.store.Path()), nil
		}
		return "", app.NewError(app.CodeStorageUnavailable, true, "未配置归档目录")
	}
	if strings.ContainsRune(trimmed, 0) {
		return "", app.NewError(app.CodeInvalidArgument, false, "归档目录路径无效")
	}
	for _, seg := range strings.Split(strings.ReplaceAll(trimmed, "\\", "/"), "/") {
		if seg == ".." {
			return "", app.NewError(app.CodeInvalidArgument, false, "归档目录不允许包含路径穿越片段")
		}
	}
	absDir, err := filepath.Abs(trimmed)
	if err != nil {
		return "", app.NewError(app.CodeInvalidArgument, false, err.Error())
	}
	if info, err := os.Lstat(absDir); err == nil {
		if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
			return "", app.NewError(app.CodeInvalidArgument, false, "归档目录不能是符号链接且必须为目录")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", app.NewError(app.CodeInvalidArgument, false, err.Error())
	}
	return absDir, nil
}

func buildJSONReportContent(snap app.ReportSnapshot, includeSensitive bool) mcpReportJSONContent {
	c := mcpReportJSONContent{Report: snap.Report, Period: snap.Period, Currency: snap.Currency, ConfirmedExpenseMinor: snap.ConfirmedExpense, ConfirmedIncomeMinor: snap.ConfirmedIncome, ConfirmedCount: snap.ConfirmedCount, PendingCount: snap.PendingCount, PendingAmountMinor: snap.PendingAmount, MtdExpenseMinor: snap.MtdExpense, MtdConfirmedCount: snap.MtdConfirmedCount, Categories: snap.Categories, ActiveSubTotalMinor: snap.ActiveSubTotal, UnknownPriceSubCnt: snap.UnknownPriceSubCnt, Anomalies: snap.Anomalies, PendingReviewCount: snap.PendingReviewCount, SecurityAssets: snap.SecurityAssets, SecurityMarketTotalMinor: snap.SecurityMarketTotal}
	for _, m := range snap.TopMerchants {
		c.TopMerchants = append(c.TopMerchants, mcpReportMerchantTotal{markUntrusted("merchant", m.MerchantName), m.AmountMinor, m.Currency, m.EntryCount})
	}
	for _, e := range snap.Entries {
		c.Entries = append(c.Entries, projectLedgerEntry(e, nil, includeSensitive))
	}
	for _, sub := range snap.Subscriptions {
		c.Subscriptions = append(c.Subscriptions, projectSubscription(sub))
	}
	return c
}

func sanitizeUntrustedInline(raw string) string {
	return "[untrusted_text: " + strings.TrimSpace(strings.NewReplacer("\r", " ", "\n", " ", "|", "\\|").Replace(raw)) + "]"
}

func sanitizeCSVCell(raw string) string {
	s := strings.NewReplacer("\r", " ", "\n", " ").Replace(raw)
	if len(s) > 0 && strings.ContainsRune("=+-@\t", rune(s[0])) {
		return "'" + s
	}
	return s
}

func formatMinor(minor int64, currency string) string {
	neg, abs := minor < 0, uint64(minor)
	if neg {
		abs = uint64(-(minor + 1)) + 1
	}
	prefix, sign := currency+" ", ""
	if currency == "CNY" || currency == "" {
		prefix = "¥"
	}
	if neg {
		sign = "-"
	}
	return fmt.Sprintf("%s%s%d.%02d", sign, prefix, abs/100, abs%100)
}

func formatOptionalMinor(minor *int64, currency string) string {
	if minor == nil {
		return "—"
	}
	return formatMinor(*minor, currency)
}

func renderMarkdownReport(snap app.ReportSnapshot) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# Yunshu Report: %s (%s)\n\n- Status: %s\n- AsOf: %s (Asia/Shanghai)\n- Formula: %s\n- Scope: %s\n- Covered Days: %d (missing ranges: %d)\n\n",
		snap.Report, snap.Period, snap.Status, snap.AsOf.In(model.Shanghai).Format(time.RFC3339), snap.Formula, snap.DataScope, snap.Coverage.CoveredDays, len(snap.Coverage.MissingRanges))
	switch snap.Report {
	case "daily_check", "monthly_review":
		fmt.Fprintf(&b, "## Summary\n\n- Confirmed Expense: %s (%d entries)\n- Confirmed Income: %s\n- Pending (excluded from confirmed): %d entries (%s)\n", formatOptionalMinor(snap.ConfirmedExpense, snap.Currency), snap.ConfirmedCount, formatOptionalMinor(snap.ConfirmedIncome, snap.Currency), snap.PendingCount, formatOptionalMinor(snap.PendingAmount, snap.Currency))
		if snap.MtdExpense != nil {
			fmt.Fprintf(&b, "- MTD Confirmed Expense: %s (%d entries)\n", formatOptionalMinor(snap.MtdExpense, snap.Currency), snap.MtdConfirmedCount)
		}
		if len(snap.TopMerchants) > 0 {
			fmt.Fprintf(&b, "\n## Top Merchants\n\n| Merchant | Amount | Count |\n|---|---:|---:|\n")
			for _, m := range snap.TopMerchants {
				fmt.Fprintf(&b, "| %s | %s | %d |\n", sanitizeUntrustedInline(m.MerchantName), formatMinor(m.AmountMinor, m.Currency), m.EntryCount)
			}
		}
	case "subscription":
		fmt.Fprintf(&b, "## Subscriptions (%d)\n\n- Known Active Total: %s (unknown price count: %d)\n\n", len(snap.Subscriptions), formatOptionalMinor(snap.ActiveSubTotal, snap.Currency), snap.UnknownPriceSubCnt)
		if len(snap.Subscriptions) > 0 {
			fmt.Fprintf(&b, "| ID | Merchant | Plan | Price | Period | Status | Next Renewal |\n|---|---|---|---:|---|---|---|\n")
			for _, sub := range snap.Subscriptions {
				plan := "—"
				if sub.PlanName != nil {
					plan = sanitizeUntrustedInline(*sub.PlanName)
				}
				fmt.Fprintf(&b, "| %s | %s | %s | %s | %s | %s | %s |\n", sub.SubscriptionID, sanitizeUntrustedInline(sub.MerchantName), plan, formatOptionalMinor(sub.PriceMinor, sub.Currency), sub.BillingPeriod, sub.LifecycleStatus, derefStr(sub.NextRenewalAt, "—"))
			}
		}
	case "anomaly":
		fmt.Fprintf(&b, "## Anomalies\n\n- Event Cases: %d\n- Pending Review Queue: %d\n", len(snap.Anomalies), snap.PendingReviewCount)
	case "investment":
		fmt.Fprintf(&b, "## Investments (Read-Only)\n\n- Security Assets: %d\n- Observed Market Value: %s\n", len(snap.SecurityAssets), formatOptionalMinor(snap.SecurityMarketTotal, snap.Currency))
	}
	if len(snap.Warnings) > 0 {
		fmt.Fprintf(&b, "\n## Warnings\n\n")
		for _, w := range snap.Warnings {
			fmt.Fprintf(&b, "- %s\n", w)
		}
	}
	return b.String()
}

func renderCSVReport(snap app.ReportSnapshot) string {
	var buf bytes.Buffer
	cw := csv.NewWriter(&buf)
	optInt := func(v *int64) string {
		if v == nil {
			return "—"
		}
		return strconv.FormatInt(*v, 10)
	}
	if snap.Report == "subscription" {
		_ = cw.Write([]string{"subscription_id", "merchant_untrusted_text", "plan_untrusted_text", "price_minor", "currency", "billing_period", "lifecycle_status", "next_renewal_at"})
		for _, sub := range snap.Subscriptions {
			plan := "—"
			if sub.PlanName != nil {
				plan = sanitizeCSVCell(*sub.PlanName)
			}
			_ = cw.Write([]string{sub.SubscriptionID, sanitizeCSVCell(sub.MerchantName), plan, optInt(sub.PriceMinor), sub.Currency, sub.BillingPeriod, sub.LifecycleStatus, derefStr(sub.NextRenewalAt, "—")})
		}
	} else {
		_ = cw.Write([]string{"report", "period", "status", "confirmed_expense_minor", "confirmed_income_minor", "confirmed_count", "pending_count", "pending_amount_minor", "currency"})
		_ = cw.Write([]string{snap.Report, snap.Period, snap.Status, optInt(snap.ConfirmedExpense), optInt(snap.ConfirmedIncome), strconv.Itoa(snap.ConfirmedCount), strconv.Itoa(snap.PendingCount), optInt(snap.PendingAmount), snap.Currency})
	}
	cw.Flush()
	return buf.String()
}

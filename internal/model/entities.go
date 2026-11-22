package model

import "encoding/json"

// These records describe persisted facts, not the legacy screens' derived
// projections. Pointers preserve unknown values at the JSON boundary.
type Subscription struct {
	SubscriptionID  string  `json:"subscription_id"`
	AccountID       *string `json:"account_id"`
	SourceID        string  `json:"source_id"`
	MerchantName    string  `json:"merchant_name"`
	PlanName        *string `json:"plan_name"`
	PriceMinor      *int64  `json:"price_minor"`
	Currency        string  `json:"currency"`
	BillingPeriod   string  `json:"billing_period"`
	NextRenewalAt   *string `json:"next_renewal_at"`
	LifecycleStatus string  `json:"lifecycle_status"`
	Revision        int     `json:"revision"`
}

type EventCase struct {
	CaseID       string   `json:"case_id"`
	Kind         string   `json:"kind"`
	Severity     string   `json:"severity"`
	Status       string   `json:"status"`
	ResourceRefs []string `json:"resource_refs"`
	DedupeKey    string   `json:"dedupe_key"`
	DetectedAt   string   `json:"detected_at"`
	Revision     int      `json:"revision"`
}

type HealthReading struct {
	ReadingID    string  `json:"reading_id"`
	SourceID     string  `json:"source_id"`
	Metric       string  `json:"metric"`
	ObservedAt   string  `json:"observed_at"`
	ValueDecimal *string `json:"value_decimal"`
	Unit         string  `json:"unit"`
	Quality      string  `json:"quality"`
	Status       string  `json:"status"`
}

type Asset struct {
	AssetID           string  `json:"asset_id"`
	AssetType         string  `json:"asset_type"`
	AccountID         string  `json:"account_id"`
	AssetClass        *string `json:"asset_class"`
	QuantityDecimal   *string `json:"quantity_decimal"`
	MarketValueMinor  *int64  `json:"market_value_minor"`
	Currency          string  `json:"currency"`
	ValuationStatus   string  `json:"valuation_status"`
	ValuationAt       *string `json:"valuation_at"`
	ValuationSourceID *string `json:"valuation_source_id"`
}

type Liability struct {
	LiabilityID    string          `json:"liability_id"`
	AccountID      *string         `json:"account_id"`
	LiabilityType  string          `json:"liability_type"`
	PrincipalMinor *int64          `json:"principal_minor"`
	BilledMinor    *int64          `json:"billed_minor"`
	UnbilledMinor  *int64          `json:"unbilled_minor"`
	UnbilledKnown  bool            `json:"unbilled_known"`
	Repayment      json.RawMessage `json:"repayment"`
	Currency       string          `json:"currency"`
	LinkStatus     string          `json:"link_status"`
	DueOn          *string         `json:"due_on"`
}

type AuditEvent struct {
	AuditID          string   `json:"audit_id"`
	TraceID          string   `json:"trace_id"`
	ActorID          string   `json:"actor_id"`
	ActorType        string   `json:"actor_type"`
	Entrypoint       string   `json:"entrypoint"`
	Action           string   `json:"action"`
	PermissionUsed   string   `json:"permission_used"`
	ResourceRefs     []string `json:"resource_refs"`
	EvidenceRefs     []string `json:"evidence_refs"`
	IdempotencyKey   *string  `json:"idempotency_key"`
	ExpectedRevision *int     `json:"expected_revision"`
	BeforeHash       *string  `json:"before_hash"`
	AfterHash        *string  `json:"after_hash"`
	PrevEventHash    *string  `json:"prev_event_hash"`
	EventHash        string   `json:"event_hash"`
	OccurredAt       string   `json:"occurred_at"`
}

package planning

import (
	"errors"
	"fmt"
	"math/big"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

// DefaultAssetAmortizationMonths follows Yunshu v10's 36-month straight-line
// equipment amortization convention when an asset does not carry an explicit schedule.
const DefaultAssetAmortizationMonths = 36

// BasisPointsFull represents 100.00% allocation (10000 bp).
const BasisPointsFull = 10000

var (
	ErrVentureNotFound      = store.ErrVentureNotFound
	ErrVentureInvalid       = store.ErrVentureInvalid
	ErrVentureShareExceeded = store.ErrVentureShareExceeded
	ErrVentureInvalidRange  = errors.New(model.CodeInvalidRange + ": invalid date range")
	ErrVentureCurrencyMixed = errors.New(model.CodeCurrencyMixed + ": mixed currencies across linked subjects")
)

// Venture represents a long-running income-oriented activity (spec/venture-pnl.md §2.2).
type Venture = store.VentureRecord

// VentureLink links an entry, subscription, or asset to a venture with explicit share_bp (§2.3).
type VentureLink = store.VentureLinkRecord

// VentureMonthlyOutput persists recorded creative/product output count per venture month.
type VentureMonthlyOutput = store.VentureMonthlyOutput

// VentureMonthlyPoint is a single calendar month inside a multi-month P&L series.
type VentureMonthlyPoint struct {
	Month              string `json:"month"`
	RevenueMinor       int64  `json:"revenue_minor"`
	CostMinor          int64  `json:"cost_minor"`
	NetMinor           int64  `json:"net_minor"`
	CumulativeNetMinor int64  `json:"cumulative_net_minor"`
	OutputCount        int    `json:"output_count"`
	UnitLabel          string `json:"unit_label"`
	CostPerOutputMinor *int64 `json:"cost_per_output_minor"`
}

// CreateVentureInput creates a new venture.
type CreateVentureInput struct {
	Name               string  `json:"name"`
	Kind               string  `json:"kind"` // content|service|product|other
	StartedOn          string  `json:"started_on"`
	EndedOn            *string `json:"ended_on"`
	Status             string  `json:"status"` // optional; defaults to active
	RevenueTargetMinor *int64  `json:"revenue_target_minor"`
	Notes              *string `json:"notes"`
}

// UpdateVentureInput updates mutable fields of an existing venture.
type UpdateVentureInput struct {
	VentureID          string  `json:"venture_id"`
	Name               string  `json:"name"`
	Kind               string  `json:"kind"`
	StartedOn          string  `json:"started_on"`
	EndedOn            *string `json:"ended_on"`
	Status             string  `json:"status"`
	RevenueTargetMinor *int64  `json:"revenue_target_minor"`
	Notes              *string `json:"notes"`
}

// LinkSubjectInput allows explicit attribution and note when linking a subject to a venture.
type LinkSubjectInput struct {
	VentureID   string  `json:"venture_id"`
	SubjectKind string  `json:"subject_kind"` // entry|subscription|asset
	SubjectID   string  `json:"subject_id"`
	Role        string  `json:"role"`        // cost|revenue|both|shared
	ShareBp     int     `json:"share_bp"`    // 0..10000
	Attribution string  `json:"attribution"` // direct|allocated
	Note        *string `json:"note"`
}

// VentureLinkItem exposes the explicit attribution and contribution of one linked subject.
type VentureLinkItem struct {
	LinkID            string  `json:"link_id"`
	SubjectKind       string  `json:"subject_kind"`
	SubjectID         string  `json:"subject_id"`
	Label             string  `json:"label"`
	Role              string  `json:"role"`
	ShareBp           int     `json:"share_bp"`
	Attribution       string  `json:"attribution"`
	SourceAmountMinor int64   `json:"source_amount_minor"`
	AllocatedMinor    int64   `json:"allocated_minor"`
	Contribution      string  `json:"contribution"` // revenue|cost|asset_amort|ignored
	Disclosure        string  `json:"disclosure"`
	Note              *string `json:"note"`
}

// VenturePnL is the honest P&L calculation for one venture over [From, To] (spec §3 & §6).
type VenturePnL struct {
	VentureID             string            `json:"venture_id"`
	VentureName           string            `json:"venture_name"`
	Kind                  string            `json:"kind"`
	Status                string            `json:"status"`
	From                  string            `json:"from"`
	To                    string            `json:"to"`
	Currency              string            `json:"currency"`
	RevenueMinor          int64             `json:"revenue_minor"`
	CostMinor             int64             `json:"cost_minor"`
	EntryCostMinor        int64             `json:"entry_cost_minor"`
	SubscriptionCostMinor int64             `json:"subscription_cost_minor"`
	AssetAmortMinor       int64             `json:"asset_amort_minor"`
	NetMinor              int64             `json:"net_minor"`
	PaybackBp             *int64            `json:"payback_bp"`
	RevenueTargetMinor    *int64            `json:"revenue_target_minor"`
	TargetProgressBp      *int64            `json:"target_progress_bp"`
	OutputCount           int               `json:"output_count"`
	UnitCostMinor         *int64            `json:"unit_cost_minor"`
	UnitRevenueMinor      *int64            `json:"unit_revenue_minor"`
	Links                 []VentureLinkItem `json:"links"`
	Assumptions           []string          `json:"assumptions"`
}

// VenturePnLSummary aggregates all ventures over [From, To].
type VenturePnLSummary struct {
	From          string       `json:"from"`
	To            string       `json:"to"`
	Currency      string       `json:"currency"`
	TotalRevenue  int64        `json:"total_revenue_minor"`
	TotalCost     int64        `json:"total_cost_minor"`
	TotalNet      int64        `json:"total_net_minor"`
	PaidBackCount int          `json:"paid_back_count"`
	VentureCount  int          `json:"venture_count"`
	Items         []VenturePnL `json:"items"`
}

// VentureService provides Venture CRUD, subject linking with cross-venture share validation,
// and Venture P&L calculation backed by SQLite Store.
type VentureService struct {
	store *store.Store
}

// NewVentureService creates a VentureService backed by the given SQLite store.
func NewVentureService(s *store.Store) *VentureService {
	return &VentureService{store: s}
}

func (vs *VentureService) ensureStore() error {
	if vs == nil || vs.store == nil {
		return errors.New(model.CodeStorageUnavailable + ": SQLite store is not ready")
	}
	return nil
}

// ListVentures returns all ventures.
func (vs *VentureService) ListVentures() ([]Venture, error) {
	if err := vs.ensureStore(); err != nil {
		return nil, err
	}
	return vs.store.ListVentures()
}

// CreateVenture persists a new venture with a vn_ ID.
func (vs *VentureService) CreateVenture(in CreateVentureInput) (Venture, error) {
	if err := vs.ensureStore(); err != nil {
		return Venture{}, err
	}
	return vs.store.CreateVenture(store.VentureRecord{
		Name:               in.Name,
		Kind:               in.Kind,
		StartedOn:          in.StartedOn,
		EndedOn:            in.EndedOn,
		Status:             in.Status,
		RevenueTargetMinor: in.RevenueTargetMinor,
		Notes:              in.Notes,
	})
}

// UpdateVenture modifies an existing venture.
func (vs *VentureService) UpdateVenture(in UpdateVentureInput) (Venture, error) {
	if err := vs.ensureStore(); err != nil {
		return Venture{}, err
	}
	return vs.store.UpdateVenture(store.VentureRecord{
		VentureID:          in.VentureID,
		Name:               in.Name,
		Kind:               in.Kind,
		StartedOn:          in.StartedOn,
		EndedOn:            in.EndedOn,
		Status:             in.Status,
		RevenueTargetMinor: in.RevenueTargetMinor,
		Notes:              in.Notes,
	})
}

// ArchiveVenture transitions a venture to ended and records ended_on if unset.
func (vs *VentureService) ArchiveVenture(ventureID string) (Venture, error) {
	if err := vs.ensureStore(); err != nil {
		return Venture{}, err
	}
	return vs.store.ArchiveVenture(ventureID)
}

// LinkSubject links an entry, subscription, or asset to a venture with explicit share_bp (0..10000).
// Rejects any write that would push cross-venture sum(share_bp) for (subjectKind, subjectID) above 10000.
func (vs *VentureService) LinkSubject(ventureID, subjectKind, subjectID, role string, shareBp int) (VentureLink, error) {
	if err := vs.ensureStore(); err != nil {
		return VentureLink{}, err
	}
	attribution := "direct"
	if shareBp < BasisPointsFull {
		attribution = "allocated"
	}
	return vs.store.LinkSubject(store.VentureLinkRecord{
		VentureID:   ventureID,
		SubjectKind: subjectKind,
		SubjectID:   subjectID,
		Role:        role,
		ShareBp:     shareBp,
		Attribution: attribution,
	})
}

// LinkSubjectDetail links a subject with explicit attribution and note.
func (vs *VentureService) LinkSubjectDetail(in LinkSubjectInput) (VentureLink, error) {
	if err := vs.ensureStore(); err != nil {
		return VentureLink{}, err
	}
	return vs.store.LinkSubject(store.VentureLinkRecord{
		VentureID:   in.VentureID,
		SubjectKind: in.SubjectKind,
		SubjectID:   in.SubjectID,
		Role:        in.Role,
		ShareBp:     in.ShareBp,
		Attribution: in.Attribution,
		Note:        in.Note,
	})
}

// UnlinkSubject removes a link between a venture and a subject.
func (vs *VentureService) UnlinkSubject(ventureID, subjectKind, subjectID string) error {
	if err := vs.ensureStore(); err != nil {
		return err
	}
	return vs.store.UnlinkSubject(ventureID, subjectKind, subjectID)
}

// ListVentureLinks lists all subjects linked to a venture.
func (vs *VentureService) ListVentureLinks(ventureID string) ([]VentureLink, error) {
	if err := vs.ensureStore(); err != nil {
		return nil, err
	}
	return vs.store.ListVentureLinks(ventureID)
}

// VenturePnLOf computes P&L for one venture across inclusive business dates [from, to].
// Because V1 does not auto-infer output counts, outputCount defaults to 0 and Assumptions
// explicitly declares that output count is unrecorded.
func (vs *VentureService) VenturePnLOf(ventureID, from, to string) (VenturePnL, error) {
	return vs.VenturePnLOfWithOutput(ventureID, from, to, 0)
}

// VenturePnLOfWithOutput computes P&L for one venture across [from, to] with an optional
// manually-recorded outputCount (> 0 enables unit cost & unit revenue; <= 0 leaves them null).
func (vs *VentureService) VenturePnLOfWithOutput(ventureID, from, to string, outputCount int) (VenturePnL, error) {
	if err := vs.ensureStore(); err != nil {
		return VenturePnL{}, err
	}
	fromDate, toDate, err := parseDateRange(from, to)
	if err != nil {
		return VenturePnL{}, err
	}
	facts, err := vs.store.VenturePnLSnapshot(ventureID)
	if err != nil {
		return VenturePnL{}, err
	}
	if len(facts.Ventures) == 0 {
		return VenturePnL{}, fmt.Errorf("%w: %s", ErrVentureNotFound, ventureID)
	}
	return computeVenturePnL(facts.Ventures[0], facts, fromDate, toDate, outputCount)
}

// VenturePnLAll computes P&L for every venture across inclusive business dates [from, to].
func (vs *VentureService) VenturePnLAll(from, to string) (VenturePnLSummary, error) {
	if err := vs.ensureStore(); err != nil {
		return VenturePnLSummary{}, err
	}
	fromDate, toDate, err := parseDateRange(from, to)
	if err != nil {
		return VenturePnLSummary{}, err
	}
	facts, err := vs.store.VenturePnLSnapshot("")
	if err != nil {
		return VenturePnLSummary{}, err
	}
	summary := VenturePnLSummary{
		From:         from,
		To:           to,
		Currency:     "CNY",
		VentureCount: len(facts.Ventures),
		Items:        make([]VenturePnL, 0, len(facts.Ventures)),
	}
	seenCurrency := ""
	for _, v := range facts.Ventures {
		pnl, err := computeVenturePnL(v, facts, fromDate, toDate, 0)
		if err != nil {
			return VenturePnLSummary{}, err
		}
		if len(pnl.Links) > 0 {
			if seenCurrency == "" {
				seenCurrency = pnl.Currency
			} else if seenCurrency != pnl.Currency {
				return VenturePnLSummary{}, fmt.Errorf("%w: %s vs %s", ErrVentureCurrencyMixed, seenCurrency, pnl.Currency)
			}
		}
		summary.Items = append(summary.Items, pnl)
		summary.TotalRevenue += pnl.RevenueMinor
		summary.TotalCost += pnl.CostMinor
		summary.TotalNet += pnl.NetMinor
		if pnl.PaybackBp != nil && *pnl.PaybackBp >= BasisPointsFull {
			summary.PaidBackCount++
		}
	}
	if seenCurrency != "" {
		summary.Currency = seenCurrency
	}
	return summary, nil
}

func parseDateRange(from, to string) (time.Time, time.Time, error) {
	f, err := time.Parse(time.DateOnly, from)
	if err != nil {
		return time.Time{}, time.Time{}, fmt.Errorf("%w: from=%q", ErrVentureInvalidRange, from)
	}
	t, err := time.Parse(time.DateOnly, to)
	if err != nil {
		return time.Time{}, time.Time{}, fmt.Errorf("%w: to=%q", ErrVentureInvalidRange, to)
	}
	if f.After(t) {
		return time.Time{}, time.Time{}, fmt.Errorf("%w: from %s is after to %s", ErrVentureInvalidRange, from, to)
	}
	return f, t, nil
}

func computeVenturePnL(v store.VentureRecord, facts store.VenturePnLFacts, fromDate, toDate time.Time, outputCount int) (VenturePnL, error) {
	fromStr := fromDate.Format(time.DateOnly)
	toStr := toDate.Format(time.DateOnly)
	startedOn, err := time.Parse(time.DateOnly, v.StartedOn)
	if err != nil {
		return VenturePnL{}, fmt.Errorf("%w: invalid started_on %q", ErrVentureInvalid, v.StartedOn)
	}
	var endedOn *time.Time
	if v.EndedOn != nil {
		e, err := time.Parse(time.DateOnly, *v.EndedOn)
		if err != nil {
			return VenturePnL{}, fmt.Errorf("%w: invalid ended_on %q", ErrVentureInvalid, *v.EndedOn)
		}
		endedOn = &e
	}

	res := VenturePnL{
		VentureID:          v.VentureID,
		VentureName:        v.Name,
		Kind:               v.Kind,
		Status:             v.Status,
		From:               fromStr,
		To:                 toStr,
		Currency:           "CNY",
		RevenueTargetMinor: v.RevenueTargetMinor,
		Links:              []VentureLinkItem{},
		Assumptions:        []string{},
	}

	links := facts.LinksByID[v.VentureID]
	currency := ""
	checkCurrency := func(c string) error {
		if c == "" {
			return nil
		}
		if currency == "" {
			currency = c
			return nil
		}
		if currency != c {
			return fmt.Errorf("%w: %s vs %s in venture %s", ErrVentureCurrencyMixed, currency, c, v.VentureID)
		}
		return nil
	}

	// Effective active window for recurring subscriptions and asset amortization.
	effFrom := maxTime(fromDate, startedOn)
	effTo := toDate
	if endedOn != nil {
		effTo = minTime(effTo, *endedOn)
	}

	for _, link := range links {
		pct := formatBpPercent(link.ShareBp)
		switch link.SubjectKind {
		case "entry":
			e, ok := facts.Entries[link.SubjectID]
			if !ok {
				res.Assumptions = append(res.Assumptions, fmt.Sprintf("关联账目 %s 不存在，未计入损益", link.SubjectID))
				continue
			}
			if e.Status != "confirmed" {
				res.Assumptions = append(res.Assumptions, fmt.Sprintf("关联账目 %s 状态为 %s（非已确认），未计入损益", link.SubjectID, e.Status))
				continue
			}
			if e.BusinessDate < fromStr || e.BusinessDate > toStr {
				continue
			}
			if err := checkCurrency(e.Currency); err != nil {
				return VenturePnL{}, err
			}
			alloc, err := applyShareBp(e.AmountMinor, link.ShareBp)
			if err != nil {
				return VenturePnL{}, err
			}
			label := e.EntryID
			if e.MerchantName != nil && *e.MerchantName != "" {
				label = *e.MerchantName
			}
			item := VentureLinkItem{
				LinkID:            link.LinkID,
				SubjectKind:       link.SubjectKind,
				SubjectID:         link.SubjectID,
				Label:             label,
				Role:              link.Role,
				ShareBp:           link.ShareBp,
				Attribution:       link.Attribution,
				SourceAmountMinor: e.AmountMinor,
				AllocatedMinor:    alloc,
				Contribution:      "ignored",
				Note:              link.Note,
			}
			switch e.Direction {
			case "income":
				if link.Role == "revenue" || link.Role == "both" {
					res.RevenueMinor += alloc
					item.Contribution = "revenue"
					item.Disclosure = fmt.Sprintf("按 %s 计入事业收入", pct)
				} else {
					item.Disclosure = fmt.Sprintf("收入账目以角色 %s 关联，未计入成本", link.Role)
					res.Assumptions = append(res.Assumptions, fmt.Sprintf("账目 %s 为 income 但关联角色为 %s，未计入损益", e.EntryID, link.Role))
				}
			case "expense":
				if isCostRole(link.Role) {
					res.EntryCostMinor += alloc
					item.Contribution = "cost"
					item.Disclosure = fmt.Sprintf("按 %s 计入事业成本", pct)
				} else {
					item.Disclosure = fmt.Sprintf("支出账目以角色 %s 关联，未计入收入", link.Role)
					res.Assumptions = append(res.Assumptions, fmt.Sprintf("账目 %s 为 expense 但关联角色为 %s，未计入损益", e.EntryID, link.Role))
				}
			case "refund":
				if isCostRole(link.Role) {
					res.EntryCostMinor -= alloc
					item.AllocatedMinor = -alloc
					item.Contribution = "cost"
					item.Disclosure = fmt.Sprintf("退款按 %s 冲减事业成本", pct)
				} else if link.Role == "revenue" {
					res.RevenueMinor -= alloc
					item.AllocatedMinor = -alloc
					item.Contribution = "revenue"
					item.Disclosure = fmt.Sprintf("退款按 %s 冲减事业收入", pct)
				}
			case "transfer":
				item.Disclosure = "内部转账不计入事业损益"
				res.Assumptions = append(res.Assumptions, fmt.Sprintf("账目 %s 为转账，未计入损益", e.EntryID))
			}
			if link.ShareBp < BasisPointsFull && item.Contribution != "ignored" {
				res.Assumptions = append(res.Assumptions, fmt.Sprintf("账目 %s（%s）%s", e.EntryID, label, item.Disclosure))
			}
			res.Links = append(res.Links, item)

		case "subscription":
			sub, ok := facts.Subscriptions[link.SubjectID]
			if !ok {
				res.Assumptions = append(res.Assumptions, fmt.Sprintf("关联订阅 %s 不存在，未计入成本", link.SubjectID))
				continue
			}
			if !isCostRole(link.Role) {
				res.Assumptions = append(res.Assumptions, fmt.Sprintf("订阅 %s 以角色 %s 关联，未计入成本", sub.SubscriptionID, link.Role))
				continue
			}
			if sub.LifecycleStatus == "ended" || sub.LifecycleStatus == "suspected_stopped" {
				res.Assumptions = append(res.Assumptions, fmt.Sprintf("订阅 %s（%s）状态为 %s，本期不计成本", sub.SubscriptionID, sub.MerchantName, sub.LifecycleStatus))
				continue
			}
			if sub.PriceMinor == nil {
				res.Assumptions = append(res.Assumptions, fmt.Sprintf("订阅 %s（%s）未填写金额，无法计入成本", sub.SubscriptionID, sub.MerchantName))
				continue
			}
			if effFrom.After(effTo) {
				continue
			}
			factor, ok := subscriptionPeriodFactor(sub.BillingPeriod, effFrom, effTo)
			if !ok {
				res.Assumptions = append(res.Assumptions, fmt.Sprintf("订阅 %s（%s）周期为 %s，无法按期间折算", sub.SubscriptionID, sub.MerchantName, sub.BillingPeriod))
				continue
			}
			if err := checkCurrency(sub.Currency); err != nil {
				return VenturePnL{}, err
			}
			sourceAmt, err := mulRatFloor(*sub.PriceMinor, factor)
			if err != nil {
				return VenturePnL{}, err
			}
			allocAmt, err := mulRatShareFloor(*sub.PriceMinor, factor, link.ShareBp)
			if err != nil {
				return VenturePnL{}, err
			}
			res.SubscriptionCostMinor += allocAmt
			disclosure := fmt.Sprintf("按 %s 计入事业成本（周期 %s 折算）", pct, sub.BillingPeriod)
			res.Links = append(res.Links, VentureLinkItem{
				LinkID:            link.LinkID,
				SubjectKind:       link.SubjectKind,
				SubjectID:         link.SubjectID,
				Label:             sub.MerchantName,
				Role:              link.Role,
				ShareBp:           link.ShareBp,
				Attribution:       link.Attribution,
				SourceAmountMinor: sourceAmt,
				AllocatedMinor:    allocAmt,
				Contribution:      "cost",
				Disclosure:        disclosure,
				Note:              link.Note,
			})
			res.Assumptions = append(res.Assumptions, fmt.Sprintf("订阅 %s（%s）%s", sub.SubscriptionID, sub.MerchantName, disclosure))

		case "asset":
			asset, ok := facts.Assets[link.SubjectID]
			if !ok {
				res.Assumptions = append(res.Assumptions, fmt.Sprintf("关联资产 %s 不存在，未计入摊销", link.SubjectID))
				continue
			}
			if !isCostRole(link.Role) {
				res.Assumptions = append(res.Assumptions, fmt.Sprintf("资产 %s 以角色 %s 关联，未计入摊销", asset.AssetID, link.Role))
				continue
			}
			if asset.MarketValueMinor == nil || asset.ValuationStatus == "unavailable" {
				res.Assumptions = append(res.Assumptions, fmt.Sprintf("资产 %s 估值缺失（%s），无法计算摊销", asset.AssetID, asset.ValuationStatus))
				continue
			}
			amortEnd := startedOn.AddDate(0, DefaultAssetAmortizationMonths, -1)
			aFrom := effFrom
			aTo := minTime(effTo, amortEnd)
			if aFrom.After(aTo) {
				if effFrom.After(amortEnd) {
					res.Assumptions = append(res.Assumptions, fmt.Sprintf("资产 %s 已超过默认 %d 个月摊销期，本期摊销为 0", asset.AssetID, DefaultAssetAmortizationMonths))
				}
				continue
			}
			if err := checkCurrency(asset.Currency); err != nil {
				return VenturePnL{}, err
			}
			months := calendarMonthFraction(aFrom, aTo)
			amortFactor := new(big.Rat).Quo(months, big.NewRat(DefaultAssetAmortizationMonths, 1))
			sourceAmt, err := mulRatFloor(*asset.MarketValueMinor, amortFactor)
			if err != nil {
				return VenturePnL{}, err
			}
			allocAmt, err := mulRatShareFloor(*asset.MarketValueMinor, amortFactor, link.ShareBp)
			if err != nil {
				return VenturePnL{}, err
			}
			res.AssetAmortMinor += allocAmt
			disclosure := fmt.Sprintf("按默认 %d 个月直线摊销并按 %s 计入事业成本", DefaultAssetAmortizationMonths, pct)
			res.Links = append(res.Links, VentureLinkItem{
				LinkID:            link.LinkID,
				SubjectKind:       link.SubjectKind,
				SubjectID:         link.SubjectID,
				Label:             asset.AssetID,
				Role:              link.Role,
				ShareBp:           link.ShareBp,
				Attribution:       link.Attribution,
				SourceAmountMinor: sourceAmt,
				AllocatedMinor:    allocAmt,
				Contribution:      "asset_amort",
				Disclosure:        disclosure,
				Note:              link.Note,
			})
			res.Assumptions = append(res.Assumptions, fmt.Sprintf("资产 %s %s", asset.AssetID, disclosure))
		}
	}

	if currency != "" {
		res.Currency = currency
	}

	// Core P&L formula (spec §3.1):
	// Cost = EntryCost + SubscriptionCost + AssetAmort
	// Net  = Revenue - Cost (negative values are preserved honestly, never clamped to 0)
	// PaybackBp = Revenue * 10000 / Cost when Cost > 0, else nil (never 999999)
	res.CostMinor = res.EntryCostMinor + res.SubscriptionCostMinor + res.AssetAmortMinor
	res.NetMinor = res.RevenueMinor - res.CostMinor

	if res.CostMinor > 0 {
		pb, err := ratioBp(res.RevenueMinor, res.CostMinor)
		if err != nil {
			return VenturePnL{}, err
		}
		res.PaybackBp = &pb
		if pb < BasisPointsFull {
			res.Assumptions = append(res.Assumptions, fmt.Sprintf("还在投入期，已回收 %s", formatBpPercent(int(pb))))
		}
	} else {
		res.PaybackBp = nil
		res.Assumptions = append(res.Assumptions, "本期事业成本为 0，回本进度不适用（null）")
	}

	if res.RevenueTargetMinor != nil && *res.RevenueTargetMinor > 0 {
		tp, err := ratioBp(res.RevenueMinor, *res.RevenueTargetMinor)
		if err != nil {
			return VenturePnL{}, err
		}
		res.TargetProgressBp = &tp
	}

	// Unit economics (spec §3.3 & hard honesty constraint #2):
	// Refuse to guess unit cost when output count is 0 or missing.
	if outputCount > 0 {
		res.OutputCount = outputCount
		uc := res.CostMinor / int64(outputCount)
		ur := res.RevenueMinor / int64(outputCount)
		res.UnitCostMinor = &uc
		res.UnitRevenueMinor = &ur
	} else {
		res.OutputCount = 0
		res.UnitCostMinor = nil
		res.UnitRevenueMinor = nil
		res.Assumptions = append(res.Assumptions, "未记录产出数，无法计算单期成本")
	}

	return res, nil
}

func isCostRole(role string) bool {
	return role == "cost" || role == "both" || role == "shared"
}

func formatBpPercent(bp int) string {
	return fmt.Sprintf("%.2f%%", float64(bp)/100.0)
}

func maxTime(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

func daysInclusive(from, to time.Time) int64 {
	f := time.Date(from.Year(), from.Month(), from.Day(), 0, 0, 0, 0, time.UTC)
	t := time.Date(to.Year(), to.Month(), to.Day(), 0, 0, 0, 0, time.UTC)
	return int64(t.Sub(f)/(24*time.Hour)) + 1
}

// calendarMonthFraction returns the exact rational number of calendar months
// covered by the inclusive interval [from, to].
// A full calendar month (e.g. 2026-11-01..2026-11-30) yields exactly 1.
func calendarMonthFraction(from, to time.Time) *big.Rat {
	total := new(big.Rat)
	cur := time.Date(from.Year(), from.Month(), 1, 0, 0, 0, 0, time.UTC)
	endMonth := time.Date(to.Year(), to.Month(), 1, 0, 0, 0, 0, time.UTC)
	fromUTC := time.Date(from.Year(), from.Month(), from.Day(), 0, 0, 0, 0, time.UTC)
	toUTC := time.Date(to.Year(), to.Month(), to.Day(), 0, 0, 0, 0, time.UTC)
	for !cur.After(endMonth) {
		monthEnd := cur.AddDate(0, 1, -1)
		daysInMonth := int64(monthEnd.Day())
		ovStart := maxTime(fromUTC, cur)
		ovEnd := minTime(toUTC, monthEnd)
		if !ovStart.After(ovEnd) {
			ovDays := daysInclusive(ovStart, ovEnd)
			total.Add(total, big.NewRat(ovDays, daysInMonth))
		}
		cur = cur.AddDate(0, 1, 0)
	}
	return total
}

func subscriptionPeriodFactor(billingPeriod string, from, to time.Time) (*big.Rat, bool) {
	switch billingPeriod {
	case "weekly":
		return big.NewRat(daysInclusive(from, to), 7), true
	case "monthly":
		return calendarMonthFraction(from, to), true
	case "quarterly":
		return new(big.Rat).Quo(calendarMonthFraction(from, to), big.NewRat(3, 1)), true
	case "half_yearly":
		return new(big.Rat).Quo(calendarMonthFraction(from, to), big.NewRat(6, 1)), true
	case "yearly":
		return new(big.Rat).Quo(calendarMonthFraction(from, to), big.NewRat(12, 1)), true
	default:
		return nil, false
	}
}

func applyShareBp(amountMinor int64, shareBp int) (int64, error) {
	num := new(big.Int).Mul(big.NewInt(amountMinor), big.NewInt(int64(shareBp)))
	q := new(big.Int).Quo(num, big.NewInt(BasisPointsFull))
	if !q.IsInt64() {
		return 0, errors.New("YUNSHU_AMOUNT_OVERFLOW")
	}
	return q.Int64(), nil
}

func mulRatFloor(amountMinor int64, factor *big.Rat) (int64, error) {
	prod := new(big.Rat).Mul(big.NewRat(amountMinor, 1), factor)
	q := new(big.Int).Quo(prod.Num(), prod.Denom())
	if !q.IsInt64() {
		return 0, errors.New("YUNSHU_AMOUNT_OVERFLOW")
	}
	return q.Int64(), nil
}

func mulRatShareFloor(amountMinor int64, factor *big.Rat, shareBp int) (int64, error) {
	share := big.NewRat(int64(shareBp), BasisPointsFull)
	prod := new(big.Rat).Mul(big.NewRat(amountMinor, 1), factor)
	prod.Mul(prod, share)
	q := new(big.Int).Quo(prod.Num(), prod.Denom())
	if !q.IsInt64() {
		return 0, errors.New("YUNSHU_AMOUNT_OVERFLOW")
	}
	return q.Int64(), nil
}

func ratioBp(numMinor, denMinor int64) (int64, error) {
	num := new(big.Int).Mul(big.NewInt(numMinor), big.NewInt(BasisPointsFull))
	q := new(big.Int).Quo(num, big.NewInt(denMinor))
	if !q.IsInt64() {
		return 0, errors.New("YUNSHU_AMOUNT_OVERFLOW")
	}
	return q.Int64(), nil
}

// SetMonthlyOutput persists recorded output counts for a venture and calendar month (YYYY-MM).
func (vs *VentureService) SetMonthlyOutput(ventureID, month string, outputCount int, unitLabel, note string) (VentureMonthlyOutput, error) {
	if err := vs.ensureStore(); err != nil {
		return VentureMonthlyOutput{}, err
	}
	if _, err := time.Parse("2006-01", month); err != nil {
		return VentureMonthlyOutput{}, fmt.Errorf("%w: invalid month %q", ErrVentureInvalid, month)
	}
	return vs.store.UpsertVentureMonthlyOutput(ventureID, month, outputCount, unitLabel, note)
}

// ListMonthlyOutputs returns persisted monthly outputs for one venture ordered chronologically.
func (vs *VentureService) ListMonthlyOutputs(ventureID string) ([]VentureMonthlyOutput, error) {
	if err := vs.ensureStore(); err != nil {
		return nil, err
	}
	return vs.store.ListVentureMonthlyOutputs(ventureID)
}

// VentureMonthlyPnL computes trailing N calendar months ending at anchorMonth (YYYY-MM),
// combining SQLite ledger/subscription/asset P&L with persisted monthly output counts.
func (vs *VentureService) VentureMonthlyPnL(ventureID string, months int, anchorMonth string) ([]VentureMonthlyPoint, error) {
	if err := vs.ensureStore(); err != nil {
		return nil, err
	}
	if months < 1 {
		months = 6
	}
	if months > 24 {
		months = 24
	}
	anchor, err := time.Parse("2006-01", anchorMonth)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid anchor_month %q", ErrVentureInvalid, anchorMonth)
	}
	facts, err := vs.store.VenturePnLSnapshot(ventureID)
	if err != nil {
		return nil, err
	}
	if len(facts.Ventures) == 0 {
		return nil, fmt.Errorf("%w: %s", ErrVentureNotFound, ventureID)
	}
	v := facts.Ventures[0]
	outputs, err := vs.store.ListVentureMonthlyOutputs(ventureID)
	if err != nil {
		return nil, err
	}
	outputByMonth := make(map[string]VentureMonthlyOutput, len(outputs))
	for _, o := range outputs {
		outputByMonth[o.Month] = o
	}

	out := make([]VentureMonthlyPoint, 0, months)
	var cumNet int64
	for i := months - 1; i >= 0; i-- {
		mDate := anchor.AddDate(0, -i, 0)
		fromDate := time.Date(mDate.Year(), mDate.Month(), 1, 0, 0, 0, 0, time.UTC)
		toDate := fromDate.AddDate(0, 1, -1)
		ym := fromDate.Format("2006-01")
		recOut := outputByMonth[ym]

		pnl, err := computeVenturePnL(v, facts, fromDate, toDate, recOut.OutputCount)
		if err != nil {
			return nil, err
		}
		cumNet += pnl.NetMinor
		out = append(out, VentureMonthlyPoint{
			Month:              ym,
			RevenueMinor:       pnl.RevenueMinor,
			CostMinor:          pnl.CostMinor,
			NetMinor:           pnl.NetMinor,
			CumulativeNetMinor: cumNet,
			OutputCount:        recOut.OutputCount,
			UnitLabel:          recOut.UnitLabel,
			CostPerOutputMinor: pnl.UnitCostMinor,
		})
	}
	return out, nil
}

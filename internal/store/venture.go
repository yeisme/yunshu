package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/model"
)

var (
	ErrVentureNotFound      = errors.New("YUNSHU_NOT_FOUND: venture or link not found")
	ErrVentureInvalid       = errors.New("YUNSHU_INVALID_ARGUMENT: invalid venture input")
	ErrVentureShareExceeded = errors.New("YUNSHU_VENTURE_SHARE_EXCEEDED: cross-venture share_bp sum exceeds 10000")
)

// VentureRecord mirrors the venture SQLite table (spec/venture-pnl.md §2.2).
type VentureRecord struct {
	VentureID          string  `json:"venture_id"`
	Name               string  `json:"name"`
	Kind               string  `json:"kind"` // content|service|product|other
	StartedOn          string  `json:"started_on"`
	EndedOn            *string `json:"ended_on"`
	Status             string  `json:"status"` // active|paused|ended
	RevenueTargetMinor *int64  `json:"revenue_target_minor"`
	Notes              *string `json:"notes"`
	CreatedAt          string  `json:"created_at"`
}

// VentureLinkRecord mirrors the venture_link SQLite table (spec/venture-pnl.md §2.3).
type VentureLinkRecord struct {
	LinkID      string  `json:"link_id"`
	VentureID   string  `json:"venture_id"`
	SubjectKind string  `json:"subject_kind"` // entry|subscription|asset
	SubjectID   string  `json:"subject_id"`
	Role        string  `json:"role"`        // cost|revenue|both|shared
	ShareBp     int     `json:"share_bp"`    // 0..10000
	Attribution string  `json:"attribution"` // direct|allocated
	Note        *string `json:"note"`
}

// VentureEntryFact holds the ledger_entries columns needed for Venture P&L.
type VentureEntryFact struct {
	EntryID               string
	BusinessDate          string
	AmountMinor           int64
	Currency              string
	Direction             string
	MerchantName          *string
	Note                  *string
	Status                string
	SettlementCurrency    *string
	SettlementAmountMinor *int64
}

// VenturePnLFacts is a single-transaction snapshot of ventures, links, and referenced subjects.
type VenturePnLFacts struct {
	Ventures       []VentureRecord
	LinksByID      map[string][]VentureLinkRecord
	Entries        map[string]VentureEntryFact
	Subscriptions  map[string]model.Subscription
	Assets         map[string]model.Asset
	FXSnapshots    map[string]model.FXRateSnapshot
	DefaultFXRates map[string]model.FXDefaultRate
	MonthlyOutputs map[string]map[string]VentureMonthlyOutput
}

func randomVentureID(prefix string) string {
	var b [6]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%s%d", prefix, time.Now().UnixNano())
	}
	return prefix + hex.EncodeToString(b[:])
}

func validVentureKind(k string) bool {
	switch k {
	case "content", "service", "product", "other":
		return true
	default:
		return false
	}
}

func validVentureStatus(s string) bool {
	switch s {
	case "active", "paused", "ended":
		return true
	default:
		return false
	}
}

func validSubjectKind(k string) bool {
	switch k {
	case "entry", "subscription", "asset":
		return true
	default:
		return false
	}
}

func validLinkRole(r string) bool {
	switch r {
	case "cost", "revenue", "both", "shared":
		return true
	default:
		return false
	}
}

func validAttribution(a string) bool {
	switch a {
	case "direct", "allocated":
		return true
	default:
		return false
	}
}

func validDateOnly(s string) bool {
	if len(s) != 10 {
		return false
	}
	_, err := time.Parse(time.DateOnly, s)
	return err == nil
}

func validateVentureRecord(v VentureRecord) error {
	if !strings.HasPrefix(v.VentureID, "vn_") || len(v.VentureID) <= 3 {
		return fmt.Errorf("%w: venture_id must have vn_ prefix", ErrVentureInvalid)
	}
	if strings.TrimSpace(v.Name) == "" {
		return fmt.Errorf("%w: name is required", ErrVentureInvalid)
	}
	if !validVentureKind(v.Kind) {
		return fmt.Errorf("%w: invalid kind %q", ErrVentureInvalid, v.Kind)
	}
	if !validDateOnly(v.StartedOn) {
		return fmt.Errorf("%w: started_on must be YYYY-MM-DD", ErrVentureInvalid)
	}
	if v.EndedOn != nil {
		if !validDateOnly(*v.EndedOn) {
			return fmt.Errorf("%w: ended_on must be YYYY-MM-DD", ErrVentureInvalid)
		}
		if *v.EndedOn < v.StartedOn {
			return fmt.Errorf("%w: ended_on cannot precede started_on", ErrVentureInvalid)
		}
	}
	if !validVentureStatus(v.Status) {
		return fmt.Errorf("%w: invalid status %q", ErrVentureInvalid, v.Status)
	}
	if v.RevenueTargetMinor != nil && *v.RevenueTargetMinor < 0 {
		return fmt.Errorf("%w: revenue_target_minor must be >= 0", ErrVentureInvalid)
	}
	return nil
}

func scanVentureRow(scan func(...any) error) (VentureRecord, error) {
	var v VentureRecord
	var endedOn, notes sql.NullString
	var target sql.NullInt64
	if err := scan(&v.VentureID, &v.Name, &v.Kind, &v.StartedOn, &endedOn, &v.Status, &target, &notes, &v.CreatedAt); err != nil {
		return VentureRecord{}, err
	}
	if endedOn.Valid {
		s := endedOn.String
		v.EndedOn = &s
	}
	if target.Valid {
		n := target.Int64
		v.RevenueTargetMinor = &n
	}
	if notes.Valid {
		s := notes.String
		v.Notes = &s
	}
	return v, nil
}

func scanVentureLinkRow(scan func(...any) error) (VentureLinkRecord, error) {
	var l VentureLinkRecord
	var note sql.NullString
	if err := scan(&l.LinkID, &l.VentureID, &l.SubjectKind, &l.SubjectID, &l.Role, &l.ShareBp, &l.Attribution, &note); err != nil {
		return VentureLinkRecord{}, err
	}
	if note.Valid {
		s := note.String
		l.Note = &s
	}
	return l, nil
}

func nullableInt64(v *int64) any {
	if v == nil {
		return nil
	}
	return *v
}

// ListVentures returns all ventures ordered by creation time and venture_id.
func (s *Store) ListVentures() ([]VentureRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(`SELECT venture_id,name,kind,started_on,ended_on,status,revenue_target_minor,notes,created_at FROM venture ORDER BY created_at,venture_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []VentureRecord{}
	for rows.Next() {
		v, err := scanVentureRow(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// GetVenture returns one venture by venture_id.
func (s *Store) GetVenture(ventureID string) (VentureRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v, err := scanVentureRow(s.db.QueryRow(`SELECT venture_id,name,kind,started_on,ended_on,status,revenue_target_minor,notes,created_at FROM venture WHERE venture_id=?`, ventureID).Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return VentureRecord{}, fmt.Errorf("%w: %s", ErrVentureNotFound, ventureID)
	}
	return v, err
}

// CreateVenture inserts a new venture row and returns the persisted record.
func (s *Store) CreateVenture(v VentureRecord) (VentureRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if v.VentureID == "" {
		v.VentureID = randomVentureID("vn_")
	}
	if v.Status == "" {
		v.Status = "active"
	}
	if v.CreatedAt == "" {
		v.CreatedAt = s.now().In(model.Shanghai).Format(time.RFC3339)
	}
	v.Name = strings.TrimSpace(v.Name)
	if err := validateVentureRecord(v); err != nil {
		return VentureRecord{}, err
	}
	_, err := s.db.Exec(
		`INSERT INTO venture(venture_id,name,kind,started_on,ended_on,status,revenue_target_minor,notes,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
		v.VentureID, v.Name, v.Kind, v.StartedOn, nullable(v.EndedOn), v.Status, nullableInt64(v.RevenueTargetMinor), nullable(v.Notes), v.CreatedAt,
	)
	if err != nil {
		return VentureRecord{}, err
	}
	s.bumpWriteEpochLocked()
	return v, nil
}

// UpdateVenture updates mutable fields of an existing venture.
func (s *Store) UpdateVenture(v VentureRecord) (VentureRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v.Name = strings.TrimSpace(v.Name)
	if err := validateVentureRecord(v); err != nil {
		return VentureRecord{}, err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return VentureRecord{}, err
	}
	defer tx.Rollback()
	res, err := tx.Exec(
		`UPDATE venture SET name=?,kind=?,started_on=?,ended_on=?,status=?,revenue_target_minor=?,notes=? WHERE venture_id=?`,
		v.Name, v.Kind, v.StartedOn, nullable(v.EndedOn), v.Status, nullableInt64(v.RevenueTargetMinor), nullable(v.Notes), v.VentureID,
	)
	if err != nil {
		return VentureRecord{}, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return VentureRecord{}, err
	}
	if n == 0 {
		return VentureRecord{}, fmt.Errorf("%w: %s", ErrVentureNotFound, v.VentureID)
	}
	updated, err := scanVentureRow(tx.QueryRow(`SELECT venture_id,name,kind,started_on,ended_on,status,revenue_target_minor,notes,created_at FROM venture WHERE venture_id=?`, v.VentureID).Scan)
	if err != nil {
		return VentureRecord{}, err
	}
	if err = tx.Commit(); err != nil {
		return VentureRecord{}, err
	}
	s.bumpWriteEpochLocked()
	return updated, nil
}

// ArchiveVenture marks a venture as ended and sets ended_on if unset.
func (s *Store) ArchiveVenture(ventureID string) (VentureRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return VentureRecord{}, err
	}
	defer tx.Rollback()
	existing, err := scanVentureRow(tx.QueryRow(`SELECT venture_id,name,kind,started_on,ended_on,status,revenue_target_minor,notes,created_at FROM venture WHERE venture_id=?`, ventureID).Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return VentureRecord{}, fmt.Errorf("%w: %s", ErrVentureNotFound, ventureID)
	}
	if err != nil {
		return VentureRecord{}, err
	}
	endedOn := existing.EndedOn
	if endedOn == nil {
		today := s.now().In(model.Shanghai).Format(time.DateOnly)
		if today < existing.StartedOn {
			today = existing.StartedOn
		}
		endedOn = &today
	}
	if _, err = tx.Exec(`UPDATE venture SET status='ended', ended_on=? WHERE venture_id=?`, *endedOn, ventureID); err != nil {
		return VentureRecord{}, err
	}
	existing.Status = "ended"
	existing.EndedOn = endedOn
	if err = tx.Commit(); err != nil {
		return VentureRecord{}, err
	}
	s.bumpWriteEpochLocked()
	return existing, nil
}

// LinkSubject creates or updates a link between a venture and a subject (entry|subscription|asset).
// Enforces cross-venture sum(share_bp) <= 10000 atomically inside an immediate SQLite transaction
// in addition to the database triggers.
func (s *Store) LinkSubject(link VentureLinkRecord) (VentureLinkRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if link.LinkID == "" {
		link.LinkID = randomVentureID("vln_")
	}
	link.SubjectID = strings.TrimSpace(link.SubjectID)
	if link.Attribution == "" {
		if link.ShareBp < 10000 {
			link.Attribution = "allocated"
		} else {
			link.Attribution = "direct"
		}
	}
	if !strings.HasPrefix(link.LinkID, "vln_") || len(link.LinkID) <= 4 {
		return VentureLinkRecord{}, fmt.Errorf("%w: link_id must have vln_ prefix", ErrVentureInvalid)
	}
	if !strings.HasPrefix(link.VentureID, "vn_") || len(link.VentureID) <= 3 {
		return VentureLinkRecord{}, fmt.Errorf("%w: invalid venture_id %q", ErrVentureInvalid, link.VentureID)
	}
	if !validSubjectKind(link.SubjectKind) {
		return VentureLinkRecord{}, fmt.Errorf("%w: invalid subject_kind %q", ErrVentureInvalid, link.SubjectKind)
	}
	if link.SubjectID == "" {
		return VentureLinkRecord{}, fmt.Errorf("%w: subject_id is required", ErrVentureInvalid)
	}
	if !validLinkRole(link.Role) {
		return VentureLinkRecord{}, fmt.Errorf("%w: invalid role %q", ErrVentureInvalid, link.Role)
	}
	if link.ShareBp < 0 || link.ShareBp > 10000 {
		return VentureLinkRecord{}, fmt.Errorf("%w: share_bp %d out of range [0, 10000]", ErrVentureInvalid, link.ShareBp)
	}
	if !validAttribution(link.Attribution) {
		return VentureLinkRecord{}, fmt.Errorf("%w: invalid attribution %q", ErrVentureInvalid, link.Attribution)
	}

	tx, err := s.db.Begin()
	if err != nil {
		return VentureLinkRecord{}, err
	}
	defer tx.Rollback()

	var ventureExists bool
	if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM venture WHERE venture_id=?)`, link.VentureID).Scan(&ventureExists); err != nil {
		return VentureLinkRecord{}, err
	}
	if !ventureExists {
		return VentureLinkRecord{}, fmt.Errorf("%w: venture %s", ErrVentureNotFound, link.VentureID)
	}

	var otherSum int
	if err := tx.QueryRow(
		`SELECT COALESCE(SUM(share_bp), 0) FROM venture_link WHERE subject_kind=? AND subject_id=? AND venture_id<>?`,
		link.SubjectKind, link.SubjectID, link.VentureID,
	).Scan(&otherSum); err != nil {
		return VentureLinkRecord{}, err
	}
	if otherSum+link.ShareBp > 10000 {
		return VentureLinkRecord{}, fmt.Errorf(
			"%w: subject %s/%s already allocated %d bp across other ventures, cannot add %d bp (total %d > 10000)",
			ErrVentureShareExceeded, link.SubjectKind, link.SubjectID, otherSum, link.ShareBp, otherSum+link.ShareBp,
		)
	}

	_, err = tx.Exec(
		`INSERT INTO venture_link(link_id,venture_id,subject_kind,subject_id,role,share_bp,attribution,note)
		 VALUES(?,?,?,?,?,?,?,?)
		 ON CONFLICT(venture_id,subject_kind,subject_id) DO UPDATE SET
		   role=excluded.role,
		   share_bp=excluded.share_bp,
		   attribution=excluded.attribution,
		   note=excluded.note`,
		link.LinkID, link.VentureID, link.SubjectKind, link.SubjectID, link.Role, link.ShareBp, link.Attribution, nullable(link.Note),
	)
	if err != nil {
		if strings.Contains(err.Error(), "YUNSHU_VENTURE_SHARE_EXCEEDED") {
			return VentureLinkRecord{}, fmt.Errorf("%w: %v", ErrVentureShareExceeded, err)
		}
		return VentureLinkRecord{}, err
	}

	saved, err := scanVentureLinkRow(tx.QueryRow(
		`SELECT link_id,venture_id,subject_kind,subject_id,role,share_bp,attribution,note
		 FROM venture_link WHERE venture_id=? AND subject_kind=? AND subject_id=?`,
		link.VentureID, link.SubjectKind, link.SubjectID,
	).Scan)
	if err != nil {
		return VentureLinkRecord{}, err
	}
	if err = tx.Commit(); err != nil {
		return VentureLinkRecord{}, err
	}
	s.bumpWriteEpochLocked()
	return saved, nil
}

// UnlinkSubject removes a subject link from a venture.
func (s *Store) UnlinkSubject(ventureID, subjectKind, subjectID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	res, err := s.db.Exec(
		`DELETE FROM venture_link WHERE venture_id=? AND subject_kind=? AND subject_id=?`,
		ventureID, subjectKind, subjectID,
	)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return fmt.Errorf("%w: link %s/%s/%s", ErrVentureNotFound, ventureID, subjectKind, subjectID)
	}
	s.bumpWriteEpochLocked()
	return nil
}

// ListVentureLinks lists all links belonging to a venture.
func (s *Store) ListVentureLinks(ventureID string) ([]VentureLinkRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(
		`SELECT link_id,venture_id,subject_kind,subject_id,role,share_bp,attribution,note
		 FROM venture_link WHERE venture_id=? ORDER BY subject_kind,subject_id,link_id`,
		ventureID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []VentureLinkRecord{}
	for rows.Next() {
		l, err := scanVentureLinkRow(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

// ListSubjectLinks lists all venture links pointing to a specific subject (for reverse lookup).
func (s *Store) ListSubjectLinks(subjectKind, subjectID string) ([]VentureLinkRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(
		`SELECT link_id,venture_id,subject_kind,subject_id,role,share_bp,attribution,note
		 FROM venture_link WHERE subject_kind=? AND subject_id=? ORDER BY venture_id,link_id`,
		subjectKind, subjectID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []VentureLinkRecord{}
	for rows.Next() {
		l, err := scanVentureLinkRow(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

// UpsertSubscription inserts or updates a subscription row in SQLite.
func (s *Store) UpsertSubscription(sub model.Subscription) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if sub.Revision <= 0 {
		sub.Revision = 1
	}
	_, err := s.db.Exec(
		`INSERT INTO subscriptions(subscription_id,account_id,source_id,merchant_name,plan_name,price_minor,currency,billing_period,next_renewal_at,lifecycle_status,revision)
		 VALUES(?,?,?,?,?,?,?,?,?,?,?)
		 ON CONFLICT(subscription_id) DO UPDATE SET
		   account_id=excluded.account_id,
		   source_id=excluded.source_id,
		   merchant_name=excluded.merchant_name,
		   plan_name=excluded.plan_name,
		   price_minor=excluded.price_minor,
		   currency=excluded.currency,
		   billing_period=excluded.billing_period,
		   next_renewal_at=excluded.next_renewal_at,
		   lifecycle_status=excluded.lifecycle_status,
		   revision=excluded.revision`,
		sub.SubscriptionID, nullable(sub.AccountID), sub.SourceID, sub.MerchantName, nullable(sub.PlanName),
		nullableInt64(sub.PriceMinor), sub.Currency, sub.BillingPeriod, nullable(sub.NextRenewalAt), sub.LifecycleStatus, sub.Revision,
	)
	if err != nil {
		return err
	}
	s.bumpWriteEpochLocked()
	return nil
}

// UpsertAsset inserts or updates an asset row in SQLite.
func (s *Store) UpsertAsset(asset model.Asset) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(
		`INSERT INTO assets(asset_id,asset_type,account_id,asset_class,quantity_decimal,market_value_minor,currency,valuation_status,valuation_at,valuation_source_id)
		 VALUES(?,?,?,?,?,?,?,?,?,?)
		 ON CONFLICT(asset_id) DO UPDATE SET
		   asset_type=excluded.asset_type,
		   account_id=excluded.account_id,
		   asset_class=excluded.asset_class,
		   quantity_decimal=excluded.quantity_decimal,
		   market_value_minor=excluded.market_value_minor,
		   currency=excluded.currency,
		   valuation_status=excluded.valuation_status,
		   valuation_at=excluded.valuation_at,
		   valuation_source_id=excluded.valuation_source_id`,
		asset.AssetID, asset.AssetType, asset.AccountID, nullable(asset.AssetClass), nullable(asset.QuantityDecimal),
		nullableInt64(asset.MarketValueMinor), asset.Currency, asset.ValuationStatus, nullable(asset.ValuationAt), nullable(asset.ValuationSourceID),
	)
	if err != nil {
		return err
	}
	s.bumpWriteEpochLocked()
	return nil
}

// VenturePnLSnapshot reads ventures, their links, and all referenced entries, subscriptions,
// and assets inside a single read-only SQLite transaction.
// When ventureID is empty, all ventures are loaded.
func (s *Store) VenturePnLSnapshot(ventureID string) (VenturePnLFacts, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(context.Background(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return VenturePnLFacts{}, err
	}
	defer tx.Rollback()

	facts := VenturePnLFacts{
		Ventures:       []VentureRecord{},
		LinksByID:      map[string][]VentureLinkRecord{},
		Entries:        map[string]VentureEntryFact{},
		Subscriptions:  map[string]model.Subscription{},
		Assets:         map[string]model.Asset{},
		FXSnapshots:    map[string]model.FXRateSnapshot{},
		DefaultFXRates: map[string]model.FXDefaultRate{},
		MonthlyOutputs: map[string]map[string]VentureMonthlyOutput{},
	}

	if ventureID != "" {
		v, err := scanVentureRow(tx.QueryRow(`SELECT venture_id,name,kind,started_on,ended_on,status,revenue_target_minor,notes,created_at FROM venture WHERE venture_id=?`, ventureID).Scan)
		if errors.Is(err, sql.ErrNoRows) {
			return VenturePnLFacts{}, fmt.Errorf("%w: %s", ErrVentureNotFound, ventureID)
		}
		if err != nil {
			return VenturePnLFacts{}, err
		}
		facts.Ventures = append(facts.Ventures, v)
	} else {
		rows, err := tx.Query(`SELECT venture_id,name,kind,started_on,ended_on,status,revenue_target_minor,notes,created_at FROM venture ORDER BY created_at,venture_id`)
		if err != nil {
			return VenturePnLFacts{}, err
		}
		for rows.Next() {
			v, err := scanVentureRow(rows.Scan)
			if err != nil {
				rows.Close()
				return VenturePnLFacts{}, err
			}
			facts.Ventures = append(facts.Ventures, v)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return VenturePnLFacts{}, err
		}
		rows.Close()
	}

	entryIDs := map[string]struct{}{}
	subIDs := map[string]struct{}{}
	assetIDs := map[string]struct{}{}

	for _, v := range facts.Ventures {
		rows, err := tx.Query(
			`SELECT link_id,venture_id,subject_kind,subject_id,role,share_bp,attribution,note
			 FROM venture_link WHERE venture_id=? ORDER BY subject_kind,subject_id,link_id`,
			v.VentureID,
		)
		if err != nil {
			return VenturePnLFacts{}, err
		}
		links := []VentureLinkRecord{}
		for rows.Next() {
			l, err := scanVentureLinkRow(rows.Scan)
			if err != nil {
				rows.Close()
				return VenturePnLFacts{}, err
			}
			links = append(links, l)
			switch l.SubjectKind {
			case "entry":
				entryIDs[l.SubjectID] = struct{}{}
			case "subscription":
				subIDs[l.SubjectID] = struct{}{}
			case "asset":
				assetIDs[l.SubjectID] = struct{}{}
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return VenturePnLFacts{}, err
		}
		rows.Close()
		facts.LinksByID[v.VentureID] = links
	}

	for id := range entryIDs {
		var f VentureEntryFact
		var merchant, note, settleCur sql.NullString
		var settleAmt sql.NullInt64
		err := tx.QueryRow(
			`SELECT le.entry_id,le.business_date,le.amount_minor,le.currency,le.direction,le.merchant_name,le.note,le.status,
			        es.settlement_currency,es.settlement_amount_minor
			 FROM ledger_entries le
			 LEFT JOIN entry_settlement es
			   ON es.entry_id = le.entry_id
			  AND es.superseded_at IS NULL
			  AND es.settlement_currency = 'CNY'
			 WHERE le.entry_id=?`,
			id,
		).Scan(&f.EntryID, &f.BusinessDate, &f.AmountMinor, &f.Currency, &f.Direction, &merchant, &note, &f.Status, &settleCur, &settleAmt)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return VenturePnLFacts{}, err
		}
		if merchant.Valid {
			s := merchant.String
			f.MerchantName = &s
		}
		if note.Valid {
			s := note.String
			f.Note = &s
		}
		if settleCur.Valid {
			s := settleCur.String
			f.SettlementCurrency = &s
		}
		if settleAmt.Valid {
			n := settleAmt.Int64
			f.SettlementAmountMinor = &n
		}
		facts.Entries[id] = f
	}

	for id := range subIDs {
		var sub model.Subscription
		var acct, plan, renewal sql.NullString
		var price sql.NullInt64
		err := tx.QueryRow(
			`SELECT subscription_id,account_id,source_id,merchant_name,plan_name,price_minor,currency,billing_period,next_renewal_at,lifecycle_status,revision FROM subscriptions WHERE subscription_id=?`,
			id,
		).Scan(&sub.SubscriptionID, &acct, &sub.SourceID, &sub.MerchantName, &plan, &price, &sub.Currency, &sub.BillingPeriod, &renewal, &sub.LifecycleStatus, &sub.Revision)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return VenturePnLFacts{}, err
		}
		if acct.Valid {
			s := acct.String
			sub.AccountID = &s
		}
		if plan.Valid {
			s := plan.String
			sub.PlanName = &s
		}
		if price.Valid {
			p := price.Int64
			sub.PriceMinor = &p
		}
		if renewal.Valid {
			s := renewal.String
			sub.NextRenewalAt = &s
		}
		facts.Subscriptions[id] = sub
	}

	for id := range assetIDs {
		var a model.Asset
		var class, qty, valAt, valSrc sql.NullString
		var mv sql.NullInt64
		err := tx.QueryRow(
			`SELECT asset_id,asset_type,account_id,asset_class,quantity_decimal,market_value_minor,currency,valuation_status,valuation_at,valuation_source_id FROM assets WHERE asset_id=?`,
			id,
		).Scan(&a.AssetID, &a.AssetType, &a.AccountID, &class, &qty, &mv, &a.Currency, &a.ValuationStatus, &valAt, &valSrc)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return VenturePnLFacts{}, err
		}
		if class.Valid {
			s := class.String
			a.AssetClass = &s
		}
		if qty.Valid {
			s := qty.String
			a.QuantityDecimal = &s
		}
		if mv.Valid {
			n := mv.Int64
			a.MarketValueMinor = &n
		}
		if valAt.Valid {
			s := valAt.String
			a.ValuationAt = &s
		}
		if valSrc.Valid {
			s := valSrc.String
			a.ValuationSourceID = &s
		}
		facts.Assets[id] = a
	}

	// Load latest confirmed FX snapshots (base -> CNY). Ordered oldest-first so newer snapshots overwrite older ones.
	fxRows, err := tx.Query(`
		SELECT snapshot_id, base_currency, quote_currency, rate_num, rate_den, rate_ref,
		       rate_timestamp, rate_timestamp_epoch_ms, stale_after_seconds, rounding_mode,
		       confirmed_by, audit_id, created_at
		FROM fx_rate_snapshot
		WHERE quote_currency = 'CNY'
		ORDER BY rate_timestamp_epoch_ms ASC, rowid ASC`)
	if err != nil {
		return VenturePnLFacts{}, err
	}
	for fxRows.Next() {
		var snap model.FXRateSnapshot
		if err := fxRows.Scan(
			&snap.SnapshotID, &snap.BaseCurrency, &snap.QuoteCurrency, &snap.RateNum, &snap.RateDen, &snap.RateRef,
			&snap.RateTimestamp, &snap.RateTimestampEpochMS, &snap.StaleAfterSeconds, &snap.RoundingMode,
			&snap.ConfirmedBy, &snap.AuditID, &snap.CreatedAt,
		); err != nil {
			fxRows.Close()
			return VenturePnLFacts{}, err
		}
		facts.FXSnapshots[snap.BaseCurrency] = snap
	}
	if err := fxRows.Err(); err != nil {
		fxRows.Close()
		return VenturePnLFacts{}, err
	}
	fxRows.Close()

	// Load enabled default fixed FX rates (base -> CNY).
	defRows, err := tx.Query(`
		SELECT base_currency, quote_currency, rate_num, rate_den, enabled, updated_at
		FROM fx_default_rates
		WHERE quote_currency = 'CNY' AND enabled = 1`)
	if err != nil {
		return VenturePnLFacts{}, err
	}
	for defRows.Next() {
		var r model.FXDefaultRate
		var enabledInt int
		if err := defRows.Scan(&r.BaseCurrency, &r.QuoteCurrency, &r.RateNum, &r.RateDen, &enabledInt, &r.UpdatedAt); err != nil {
			defRows.Close()
			return VenturePnLFacts{}, err
		}
		r.Enabled = enabledInt != 0
		facts.DefaultFXRates[r.BaseCurrency] = r
	}
	if err := defRows.Err(); err != nil {
		defRows.Close()
		return VenturePnLFacts{}, err
	}
	defRows.Close()

	// Load monthly outputs inside the same read-only snapshot.
	var outRows *sql.Rows
	if ventureID != "" {
		outRows, err = tx.Query(
			`SELECT venture_id, month, output_count, unit_label, note, updated_at
			 FROM venture_monthly_output WHERE venture_id=? ORDER BY month ASC`,
			ventureID,
		)
	} else {
		outRows, err = tx.Query(
			`SELECT venture_id, month, output_count, unit_label, note, updated_at
			 FROM venture_monthly_output ORDER BY venture_id ASC, month ASC`,
		)
	}
	if err != nil {
		return VenturePnLFacts{}, err
	}
	for outRows.Next() {
		var o VentureMonthlyOutput
		var note sql.NullString
		if err := outRows.Scan(&o.VentureID, &o.Month, &o.OutputCount, &o.UnitLabel, &note, &o.UpdatedAt); err != nil {
			outRows.Close()
			return VenturePnLFacts{}, err
		}
		if note.Valid {
			val := note.String
			o.Note = &val
		}
		if facts.MonthlyOutputs[o.VentureID] == nil {
			facts.MonthlyOutputs[o.VentureID] = map[string]VentureMonthlyOutput{}
		}
		facts.MonthlyOutputs[o.VentureID][o.Month] = o
	}
	if err := outRows.Err(); err != nil {
		outRows.Close()
		return VenturePnLFacts{}, err
	}
	outRows.Close()

	return facts, tx.Commit()
}

// VentureMonthlyOutput persists recorded creative/product output count per venture month.
type VentureMonthlyOutput struct {
	VentureID   string  `json:"venture_id"`
	Month       string  `json:"month"` // YYYY-MM
	OutputCount int     `json:"output_count"`
	UnitLabel   string  `json:"unit_label"`
	Note        *string `json:"note"`
	UpdatedAt   string  `json:"updated_at"`
}

// UpsertVentureMonthlyOutput creates or updates persisted monthly output count for one venture.
func (s *Store) UpsertVentureMonthlyOutput(ventureID, month string, outputCount int, unitLabel, note string) (VentureMonthlyOutput, error) {
	if !strings.HasPrefix(ventureID, "vn_") || len(month) != 7 || outputCount < 0 {
		return VentureMonthlyOutput{}, ErrVentureInvalid
	}
	nowStr := s.now().UTC().Format(time.RFC3339)
	trimmedUnit := strings.TrimSpace(unitLabel)
	var notePtr *string
	if trimmedNote := strings.TrimSpace(note); trimmedNote != "" {
		notePtr = &trimmedNote
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(
		`INSERT INTO venture_monthly_output(venture_id, month, output_count, unit_label, note, updated_at)
		 VALUES(?,?,?,?,?,?)
		 ON CONFLICT(venture_id, month) DO UPDATE SET
		   output_count=excluded.output_count,
		   unit_label=excluded.unit_label,
		   note=excluded.note,
		   updated_at=excluded.updated_at`,
		ventureID, month, outputCount, trimmedUnit, notePtr, nowStr,
	)
	if err != nil {
		return VentureMonthlyOutput{}, err
	}
	s.bumpWriteEpochLocked()
	return VentureMonthlyOutput{
		VentureID:   ventureID,
		Month:       month,
		OutputCount: outputCount,
		UnitLabel:   trimmedUnit,
		Note:        notePtr,
		UpdatedAt:   nowStr,
	}, nil
}

// ListVentureMonthlyOutputs returns all persisted monthly output rows for a venture ordered by month ASC.
func (s *Store) ListVentureMonthlyOutputs(ventureID string) ([]VentureMonthlyOutput, error) {
	rows, err := s.db.Query(
		`SELECT venture_id, month, output_count, unit_label, note, updated_at
		 FROM venture_monthly_output WHERE venture_id=? ORDER BY month ASC`,
		ventureID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]VentureMonthlyOutput, 0)
	for rows.Next() {
		var r VentureMonthlyOutput
		var note sql.NullString
		if err := rows.Scan(&r.VentureID, &r.Month, &r.OutputCount, &r.UnitLabel, &note, &r.UpdatedAt); err != nil {
			return nil, err
		}
		if note.Valid {
			val := note.String
			r.Note = &val
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

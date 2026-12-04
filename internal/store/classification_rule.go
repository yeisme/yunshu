package store

import (
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"golang.org/x/text/unicode/norm"
	"yunshu/internal/model"
)

const (
	MatcherMerchantExact    = "merchant_exact"
	MatcherMerchantContains = "merchant_contains"
	MatcherSourceExact      = "source_exact"
)

var (
	ErrClassificationRuleNotFound = errors.New("YUNSHU_NOT_FOUND: classification rule not found")
	ErrClassificationRuleInvalid  = errors.New("YUNSHU_INVALID_ARGUMENT: invalid classification rule input")
)

// ClassificationRuleRecord mirrors the classification_rule SQLite table (spec/domain-model.md §5).
type ClassificationRuleRecord struct {
	RuleID         string `json:"rule_id"`
	MatcherType    string `json:"matcher_type"`
	MatcherValue   string `json:"matcher_value"`
	CategoryID     string `json:"category_id"`
	Priority       int    `json:"priority"`
	Enabled        bool   `json:"enabled"`
	ConfirmedCount int    `json:"confirmed_count"`
	CreatedBy      string `json:"created_by"`
	Revision       int    `json:"revision"`
	CreatedAt      string `json:"created_at"`
	UpdatedAt      string `json:"updated_at"`
}

// RuleMatchResult captures the deterministic rule resolution result or explicit conflict.
type RuleMatchResult struct {
	Matched         bool                      `json:"matched"`
	Conflict        bool                      `json:"conflict"`
	Rule            *ClassificationRuleRecord `json:"rule,omitempty"`
	CategoryID      string                    `json:"category_id,omitempty"`
	ConflictRuleIDs []string                  `json:"conflict_rule_ids,omitempty"`
	MatchedRuleIDs  []string                  `json:"matched_rule_ids,omitempty"`
}

// ValidClassificationMatcherType reports whether matcherType is supported by domain-model §5.
func ValidClassificationMatcherType(matcherType string) bool {
	switch matcherType {
	case MatcherMerchantExact, MatcherMerchantContains, MatcherSourceExact:
		return true
	default:
		return false
	}
}

// ValidClassificationRuleCreator reports whether createdBy is a valid rule creator.
func ValidClassificationRuleCreator(createdBy string) bool {
	return createdBy == "user" || createdBy == "system"
}

// NormalizeClassificationMatcherValue applies NFKC and whitespace normalization to a matcher value.
func NormalizeClassificationMatcherValue(matcherType, raw string) string {
	nfkc := strings.TrimSpace(norm.NFKC.String(raw))
	if matcherType == MatcherMerchantExact || matcherType == MatcherMerchantContains {
		return strings.Join(strings.Fields(nfkc), " ")
	}
	return nfkc
}

// ClassificationMatcherSpecificity defines deterministic precedence at equal priority:
// merchant_exact (0) > source_exact (1) > merchant_contains (2).
func ClassificationMatcherSpecificity(matcherType string) int {
	switch matcherType {
	case MatcherMerchantExact:
		return 0
	case MatcherSourceExact:
		return 1
	case MatcherMerchantContains:
		return 2
	default:
		return 99
	}
}

// RuleMatchesEntry reports whether rule matches the entry's merchant and/or sourceID.
func RuleMatchesEntry(rule ClassificationRuleRecord, merchant, sourceID string) bool {
	switch rule.MatcherType {
	case MatcherMerchantExact:
		target := normalizeMerchant(merchant)
		val := normalizeMerchant(rule.MatcherValue)
		return target != "" && val != "" && target == val
	case MatcherMerchantContains:
		target := normalizeMerchant(merchant)
		val := normalizeMerchant(rule.MatcherValue)
		return target != "" && val != "" && strings.Contains(target, val)
	case MatcherSourceExact:
		target := strings.TrimSpace(norm.NFKC.String(sourceID))
		val := strings.TrimSpace(norm.NFKC.String(rule.MatcherValue))
		return target != "" && val != "" && target == val
	default:
		return false
	}
}

// MatchClassificationRule deterministically resolves enabled rules for (merchant, sourceID).
// Ordering: priority ASC -> specificity (merchant_exact > source_exact > merchant_contains) -> created_at ASC -> rule_id ASC.
// If multiple rules in the winning (priority, specificity) tier disagree on category_id,
// Conflict is set to true with ConflictRuleIDs and Matched stays false (never guesses).
func MatchClassificationRule(rules []ClassificationRuleRecord, merchant, sourceID string) RuleMatchResult {
	var matched []ClassificationRuleRecord
	for _, r := range rules {
		if !r.Enabled {
			continue
		}
		if RuleMatchesEntry(r, merchant, sourceID) {
			matched = append(matched, r)
		}
	}
	if len(matched) == 0 {
		return RuleMatchResult{}
	}

	slices.SortFunc(matched, func(a, b ClassificationRuleRecord) int {
		if a.Priority != b.Priority {
			return a.Priority - b.Priority
		}
		sa := ClassificationMatcherSpecificity(a.MatcherType)
		sb := ClassificationMatcherSpecificity(b.MatcherType)
		if sa != sb {
			return sa - sb
		}
		if a.CreatedAt != b.CreatedAt {
			return strings.Compare(a.CreatedAt, b.CreatedAt)
		}
		return strings.Compare(a.RuleID, b.RuleID)
	})

	matchedIDs := make([]string, len(matched))
	for i, r := range matched {
		matchedIDs[i] = r.RuleID
	}

	topPriority := matched[0].Priority
	topSpec := ClassificationMatcherSpecificity(matched[0].MatcherType)
	var topTierIDs []string
	categories := make(map[string]struct{})
	for _, r := range matched {
		if r.Priority != topPriority || ClassificationMatcherSpecificity(r.MatcherType) != topSpec {
			break
		}
		topTierIDs = append(topTierIDs, r.RuleID)
		categories[r.CategoryID] = struct{}{}
	}

	if len(categories) > 1 {
		return RuleMatchResult{
			Matched:         false,
			Conflict:        true,
			ConflictRuleIDs: topTierIDs,
			MatchedRuleIDs:  matchedIDs,
		}
	}

	winner := matched[0]
	return RuleMatchResult{
		Matched:        true,
		Conflict:       false,
		Rule:           &winner,
		CategoryID:     winner.CategoryID,
		MatchedRuleIDs: matchedIDs,
	}
}

func validateClassificationRuleRecord(r ClassificationRuleRecord) error {
	if !strings.HasPrefix(r.RuleID, "rule_") || len(r.RuleID) <= len("rule_") {
		return fmt.Errorf("%w: rule_id must have rule_ prefix", ErrClassificationRuleInvalid)
	}
	if !ValidClassificationMatcherType(r.MatcherType) {
		return fmt.Errorf("%w: invalid matcher_type %q", ErrClassificationRuleInvalid, r.MatcherType)
	}
	if strings.TrimSpace(r.MatcherValue) == "" {
		return fmt.Errorf("%w: matcher_value is required", ErrClassificationRuleInvalid)
	}
	if strings.TrimSpace(r.CategoryID) == "" {
		return fmt.Errorf("%w: category_id is required", ErrClassificationRuleInvalid)
	}
	if r.Priority < 0 {
		return fmt.Errorf("%w: priority must be >= 0", ErrClassificationRuleInvalid)
	}
	if r.ConfirmedCount < 0 {
		return fmt.Errorf("%w: confirmed_count must be >= 0", ErrClassificationRuleInvalid)
	}
	if !ValidClassificationRuleCreator(r.CreatedBy) {
		return fmt.Errorf("%w: invalid created_by %q", ErrClassificationRuleInvalid, r.CreatedBy)
	}
	if r.Revision <= 0 {
		return fmt.Errorf("%w: revision must be > 0", ErrClassificationRuleInvalid)
	}
	return nil
}

func scanClassificationRuleRow(scan func(...any) error) (ClassificationRuleRecord, error) {
	var r ClassificationRuleRecord
	var enabled int
	if err := scan(
		&r.RuleID, &r.MatcherType, &r.MatcherValue, &r.CategoryID,
		&r.Priority, &enabled, &r.ConfirmedCount, &r.CreatedBy,
		&r.Revision, &r.CreatedAt, &r.UpdatedAt,
	); err != nil {
		return ClassificationRuleRecord{}, err
	}
	r.Enabled = enabled != 0
	return r, nil
}

// ListClassificationRules lists persisted classification rules ordered deterministically.
func (s *Store) ListClassificationRules(includeDisabled bool) ([]ClassificationRuleRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	query := `
		SELECT rule_id, matcher_type, matcher_value, category_id, priority, enabled, confirmed_count, created_by, revision, created_at, updated_at
		FROM classification_rule`
	if !includeDisabled {
		query += ` WHERE enabled = 1`
	}
	query += `
		ORDER BY enabled DESC, priority ASC,
		         CASE matcher_type WHEN 'merchant_exact' THEN 0 WHEN 'source_exact' THEN 1 ELSE 2 END ASC,
		         created_at ASC, rule_id ASC`

	rows, err := s.db.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []ClassificationRuleRecord{}
	for rows.Next() {
		r, err := scanClassificationRuleRow(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// GetClassificationRule returns a single classification rule by rule_id.
func (s *Store) GetClassificationRule(ruleID string) (ClassificationRuleRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	r, err := scanClassificationRuleRow(s.db.QueryRow(`
		SELECT rule_id, matcher_type, matcher_value, category_id, priority, enabled, confirmed_count, created_by, revision, created_at, updated_at
		FROM classification_rule
		WHERE rule_id = ?`, strings.TrimSpace(ruleID),
	).Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return ClassificationRuleRecord{}, fmt.Errorf("%w: %s", ErrClassificationRuleNotFound, ruleID)
	}
	return r, err
}

// CreateClassificationRule persists a new classification rule row.
func (s *Store) CreateClassificationRule(r ClassificationRuleRecord) (ClassificationRuleRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	nowStr := s.now().In(model.Shanghai).Format(time.RFC3339Nano)
	if strings.TrimSpace(r.RuleID) == "" {
		r.RuleID = "rule_" + model.NewRequestID()
	}
	r.MatcherType = strings.TrimSpace(r.MatcherType)
	r.MatcherValue = NormalizeClassificationMatcherValue(r.MatcherType, r.MatcherValue)
	r.CategoryID = strings.TrimSpace(r.CategoryID)
	if r.CreatedBy == "" {
		r.CreatedBy = "user"
	}
	if r.Revision == 0 {
		r.Revision = 1
	}
	if r.CreatedAt == "" {
		r.CreatedAt = nowStr
	}
	if r.UpdatedAt == "" {
		r.UpdatedAt = r.CreatedAt
	}
	if err := validateClassificationRuleRecord(r); err != nil {
		return ClassificationRuleRecord{}, err
	}

	enabledInt := 0
	if r.Enabled {
		enabledInt = 1
	}
	if _, err := s.db.Exec(`
		INSERT INTO classification_rule(
			rule_id, matcher_type, matcher_value, category_id, priority, enabled, confirmed_count, created_by, revision, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		r.RuleID, r.MatcherType, r.MatcherValue, r.CategoryID, r.Priority, enabledInt, r.ConfirmedCount, r.CreatedBy, r.Revision, r.CreatedAt, r.UpdatedAt,
	); err != nil {
		return ClassificationRuleRecord{}, err
	}
	s.bumpWriteEpochLocked()
	return r, nil
}

// UpdateClassificationRule updates mutable fields of an existing classification rule with optimistic locking.
func (s *Store) UpdateClassificationRule(r ClassificationRuleRecord, expectedRevision int) (ClassificationRuleRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if expectedRevision <= 0 {
		return ClassificationRuleRecord{}, fmt.Errorf("%w: expected_revision must be > 0", ErrClassificationRuleInvalid)
	}

	r.RuleID = strings.TrimSpace(r.RuleID)
	r.MatcherType = strings.TrimSpace(r.MatcherType)
	r.MatcherValue = NormalizeClassificationMatcherValue(r.MatcherType, r.MatcherValue)
	r.CategoryID = strings.TrimSpace(r.CategoryID)
	if r.CreatedBy == "" {
		r.CreatedBy = "user"
	}
	r.Revision = expectedRevision + 1
	if err := validateClassificationRuleRecord(r); err != nil {
		return ClassificationRuleRecord{}, err
	}

	tx, err := s.db.Begin()
	if err != nil {
		return ClassificationRuleRecord{}, err
	}
	defer tx.Rollback()

	existing, err := scanClassificationRuleRow(tx.QueryRow(`
		SELECT rule_id, matcher_type, matcher_value, category_id, priority, enabled, confirmed_count, created_by, revision, created_at, updated_at
		FROM classification_rule
		WHERE rule_id = ?`, r.RuleID,
	).Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return ClassificationRuleRecord{}, fmt.Errorf("%w: %s", ErrClassificationRuleNotFound, r.RuleID)
	}
	if err != nil {
		return ClassificationRuleRecord{}, err
	}
	if existing.Revision != expectedRevision {
		return ClassificationRuleRecord{}, fmt.Errorf("%w: expected revision %d, got %d", ErrRevisionConflict, expectedRevision, existing.Revision)
	}

	nowStr := s.now().In(model.Shanghai).Format(time.RFC3339Nano)
	enabledInt := 0
	if r.Enabled {
		enabledInt = 1
	}
	res, err := tx.Exec(`
		UPDATE classification_rule
		SET matcher_type = ?, matcher_value = ?, category_id = ?, priority = ?, enabled = ?, revision = revision + 1, updated_at = ?
		WHERE rule_id = ? AND revision = ?`,
		r.MatcherType, r.MatcherValue, r.CategoryID, r.Priority, enabledInt, nowStr, r.RuleID, expectedRevision,
	)
	if err != nil {
		return ClassificationRuleRecord{}, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return ClassificationRuleRecord{}, err
	}
	if n != 1 {
		return ClassificationRuleRecord{}, fmt.Errorf("%w: concurrent rule update", ErrRevisionConflict)
	}

	updated, err := scanClassificationRuleRow(tx.QueryRow(`
		SELECT rule_id, matcher_type, matcher_value, category_id, priority, enabled, confirmed_count, created_by, revision, created_at, updated_at
		FROM classification_rule
		WHERE rule_id = ?`, r.RuleID,
	).Scan)
	if err != nil {
		return ClassificationRuleRecord{}, err
	}
	if err = tx.Commit(); err != nil {
		return ClassificationRuleRecord{}, err
	}
	s.bumpWriteEpochLocked()
	return updated, nil
}

// IncrementClassificationRuleHits adds delta (>= 0) to confirmed_count and returns the updated rule.
func (s *Store) IncrementClassificationRuleHits(ruleID string, delta int) (ClassificationRuleRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if delta < 0 {
		return ClassificationRuleRecord{}, fmt.Errorf("%w: delta must be >= 0", ErrClassificationRuleInvalid)
	}
	id := strings.TrimSpace(ruleID)
	if id == "" {
		return ClassificationRuleRecord{}, fmt.Errorf("%w: rule_id is required", ErrClassificationRuleInvalid)
	}

	tx, err := s.db.Begin()
	if err != nil {
		return ClassificationRuleRecord{}, err
	}
	defer tx.Rollback()

	if delta > 0 {
		nowStr := s.now().In(model.Shanghai).Format(time.RFC3339Nano)
		res, err := tx.Exec(`
			UPDATE classification_rule
			SET confirmed_count = confirmed_count + ?, updated_at = ?
			WHERE rule_id = ?`, delta, nowStr, id,
		)
		if err != nil {
			return ClassificationRuleRecord{}, err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return ClassificationRuleRecord{}, err
		}
		if n == 0 {
			return ClassificationRuleRecord{}, fmt.Errorf("%w: %s", ErrClassificationRuleNotFound, id)
		}
	}

	rec, err := scanClassificationRuleRow(tx.QueryRow(`
		SELECT rule_id, matcher_type, matcher_value, category_id, priority, enabled, confirmed_count, created_by, revision, created_at, updated_at
		FROM classification_rule
		WHERE rule_id = ?`, id,
	).Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return ClassificationRuleRecord{}, fmt.Errorf("%w: %s", ErrClassificationRuleNotFound, id)
	}
	if err != nil {
		return ClassificationRuleRecord{}, err
	}
	if err = tx.Commit(); err != nil {
		return ClassificationRuleRecord{}, err
	}
	if delta > 0 {
		s.bumpWriteEpochLocked()
	}
	return rec, nil
}

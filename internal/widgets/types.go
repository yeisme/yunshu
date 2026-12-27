package widgets

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
)

const (
	// SnapshotSchemaVersion is the current widget_snapshot.json schema version.
	// v2 extensions are additive and keep schema_version == 1 (design §5.3.1).
	SnapshotSchemaVersion = 1
	// DefaultStaleAfterSec marks snapshots older than 1 hour stale on OS widgets.
	DefaultStaleAfterSec = 3600
	// SnapshotTimezone is the only business calendar used by snapshot derivation.
	SnapshotTimezone = "Asia/Shanghai"
	// DefaultUpcomingHorizonDays is the v2 default billing window (7 or 14 allowed).
	DefaultUpcomingHorizonDays = 14
	// Producer values written into the snapshot for diagnostics.
	ProducerDesktop = "desktop"
	ProducerYunshud = "yunshud"
	ProducerCLI     = "cli"
	ProducerMobile  = "mobile"
)

// WidgetSnapshotV1 is the shared atomic JSON contract written to widget_snapshot.json
// and consumed by iOS WidgetKit, Android Jetpack Glance, and the in-app gallery preview.
//
// v2 fields are appended at the end of every object so v1 readers keep working
// (design §5.3.1 rule 3).
type WidgetSnapshotV1 struct {
	SchemaVersion int                  `json:"schema_version"`
	GeneratedAt   string               `json:"generated_at"`
	AsOfDate      string               `json:"as_of_date"`
	StaleAfterSec int                  `json:"stale_after_sec"`
	Currency      string               `json:"currency"`
	PrivacyMasked bool                 `json:"privacy_masked"`
	Today         WidgetTodayCard      `json:"today"`
	Plan          WidgetBudgetCard     `json:"-"` // Serialized under JSON key "budget".
	UpcomingBills []WidgetUpcomingItem `json:"upcoming_bills"`
	RecentEntries []WidgetEntryItem    `json:"recent_entries"`
	QuickPresets  []WidgetQuickPreset  `json:"quick_presets"`
	SyncSummary   WidgetSyncSummary    `json:"sync_summary"`

	// v2 additions.
	ContentRev          string `json:"content_rev"`
	Timezone            string `json:"timezone"`
	Producer            string `json:"producer"`
	UpcomingHorizonDays int    `json:"upcoming_horizon_days"`
}

// MarshalJSON produces exact field names including "budget" and appends v2 keys last.
func (s WidgetSnapshotV1) MarshalJSON() ([]byte, error) {
	upcoming := s.UpcomingBills
	if upcoming == nil {
		upcoming = []WidgetUpcomingItem{}
	}
	recent := s.RecentEntries
	if recent == nil {
		recent = []WidgetEntryItem{}
	}
	presets := s.QuickPresets
	if presets == nil {
		presets = []WidgetQuickPreset{}
	}
	timezone := s.Timezone
	if timezone == "" {
		timezone = SnapshotTimezone
	}
	horizon := s.UpcomingHorizonDays
	if horizon != 7 && horizon != 14 {
		horizon = DefaultUpcomingHorizonDays
	}
	producer := s.Producer
	if producer == "" {
		producer = ProducerDesktop
	}
	return marshalOrderedObject([]orderedField{
		{"schema_version", s.SchemaVersion},
		{"generated_at", s.GeneratedAt},
		{"as_of_date", s.AsOfDate},
		{"stale_after_sec", s.StaleAfterSec},
		{"currency", s.Currency},
		{"privacy_masked", s.PrivacyMasked},
		{"today", s.Today},
		{"budget", s.Plan},
		{"upcoming_bills", upcoming},
		{"recent_entries", recent},
		{"quick_presets", presets},
		{"sync_summary", s.SyncSummary},
		{"content_rev", s.ContentRev},
		{"timezone", timezone},
		{"producer", producer},
		{"upcoming_horizon_days", horizon},
	})
}

// UnmarshalJSON decodes widget_snapshot.json (v1 or v2) back into WidgetSnapshotV1.
func (s *WidgetSnapshotV1) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	*s = WidgetSnapshotV1{}
	for key, dst := range map[string]any{
		"schema_version":        &s.SchemaVersion,
		"generated_at":          &s.GeneratedAt,
		"as_of_date":            &s.AsOfDate,
		"stale_after_sec":       &s.StaleAfterSec,
		"currency":              &s.Currency,
		"privacy_masked":        &s.PrivacyMasked,
		"today":                 &s.Today,
		"budget":                &s.Plan,
		"upcoming_bills":        &s.UpcomingBills,
		"recent_entries":        &s.RecentEntries,
		"quick_presets":         &s.QuickPresets,
		"sync_summary":          &s.SyncSummary,
		"content_rev":           &s.ContentRev,
		"timezone":              &s.Timezone,
		"producer":              &s.Producer,
		"upcoming_horizon_days": &s.UpcomingHorizonDays,
	} {
		if err := decodeOptionalField(raw, key, dst); err != nil {
			return err
		}
	}
	return nil
}

// WidgetTodayCard summarizes current-month & today spend and safe-to-spend runway.
// All monetary integers use *int64 so unknown values and privacy-masked snapshots omit raw numbers.
type WidgetTodayCard struct {
	State             string `json:"state"` // empty | partial | complete
	MonthExpenseMinor *int64 `json:"month_expense_minor,omitempty"`
	MonthSpendText    string `json:"-"` // Serialized as "month_expense_text".
	TodayExpenseMinor *int64 `json:"today_expense_minor,omitempty"`
	TodaySpendText    string `json:"-"` // Serialized as "today_expense_text".
	SafeToSpendMinor  *int64 `json:"safe_to_spend_minor,omitempty"`
	SafeToSpendText   string `json:"safe_to_spend_text"`
	PendingCount      int    `json:"pending_count"`

	// v2 additions.
	DailyAllowanceMinor *int64 `json:"daily_allowance_minor,omitempty"`
	DailyAllowanceText  string `json:"daily_allowance_text"`
	DailySafeMinor      *int64 `json:"daily_safe_minor,omitempty"`
	DailySafeText       string `json:"daily_safe_text"`
	DailySafeState      string `json:"daily_safe_state"` // unknown | available | over_today | exhausted
	TodayEntryCount     int    `json:"today_entry_count"`
	ExcludedCount       int    `json:"excluded_count"`
	LastAccountID       string `json:"last_account_id"`
	LastAccountName     string `json:"last_account_name"`
}

func (c WidgetTodayCard) MarshalJSON() ([]byte, error) {
	fields := []orderedField{
		{"state", c.State},
	}
	if c.MonthExpenseMinor != nil {
		fields = append(fields, orderedField{"month_expense_minor", *c.MonthExpenseMinor})
	}
	fields = append(fields, orderedField{"month_expense_text", c.MonthSpendText})
	if c.TodayExpenseMinor != nil {
		fields = append(fields, orderedField{"today_expense_minor", *c.TodayExpenseMinor})
	}
	fields = append(fields, orderedField{"today_expense_text", c.TodaySpendText})
	if c.SafeToSpendMinor != nil {
		fields = append(fields, orderedField{"safe_to_spend_minor", *c.SafeToSpendMinor})
	}
	fields = append(fields,
		orderedField{"safe_to_spend_text", c.SafeToSpendText},
		orderedField{"pending_count", c.PendingCount},
	)
	if c.DailyAllowanceMinor != nil {
		fields = append(fields, orderedField{"daily_allowance_minor", *c.DailyAllowanceMinor})
	}
	fields = append(fields, orderedField{"daily_allowance_text", c.DailyAllowanceText})
	if c.DailySafeMinor != nil {
		fields = append(fields, orderedField{"daily_safe_minor", *c.DailySafeMinor})
	}
	fields = append(fields,
		orderedField{"daily_safe_text", c.DailySafeText},
		orderedField{"daily_safe_state", c.DailySafeState},
		orderedField{"today_entry_count", c.TodayEntryCount},
		orderedField{"excluded_count", c.ExcludedCount},
		orderedField{"last_account_id", c.LastAccountID},
		orderedField{"last_account_name", c.LastAccountName},
	)
	return marshalOrderedObject(fields)
}

func (c *WidgetTodayCard) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	*c = WidgetTodayCard{}
	for key, dst := range map[string]any{
		"state":                 &c.State,
		"month_expense_minor":   &c.MonthExpenseMinor,
		"month_expense_text":    &c.MonthSpendText,
		"today_expense_minor":   &c.TodayExpenseMinor,
		"today_expense_text":    &c.TodaySpendText,
		"safe_to_spend_minor":   &c.SafeToSpendMinor,
		"safe_to_spend_text":    &c.SafeToSpendText,
		"pending_count":         &c.PendingCount,
		"daily_allowance_minor": &c.DailyAllowanceMinor,
		"daily_allowance_text":  &c.DailyAllowanceText,
		"daily_safe_minor":      &c.DailySafeMinor,
		"daily_safe_text":       &c.DailySafeText,
		"daily_safe_state":      &c.DailySafeState,
		"today_entry_count":     &c.TodayEntryCount,
		"excluded_count":        &c.ExcludedCount,
		"last_account_id":       &c.LastAccountID,
		"last_account_name":     &c.LastAccountName,
	} {
		if err := decodeOptionalField(raw, key, dst); err != nil {
			return err
		}
	}
	return nil
}

// WidgetBudgetCard carries overall monthly limit usage and Top-3 category progress bars.
type WidgetBudgetCard struct {
	State         string                   `json:"state"` // empty | partial | complete
	LimitMinor    *int64                   `json:"limit_minor,omitempty"`
	SpentMinor    *int64                   `json:"spent_minor,omitempty"`
	UsedPercent   int                      `json:"used_percent"`
	RemainingText string                   `json:"remaining_text"`
	TopCategories []WidgetCategoryProgress `json:"top_categories"`

	// v2 additions.
	UsedBP          int    `json:"used_bp"`
	MonthElapsedBP  int    `json:"month_elapsed_bp"`
	MonthElapsedPct int    `json:"month_elapsed_pct"`
	DayOfMonth      int    `json:"day_of_month"`
	DaysInMonth     int    `json:"days_in_month"`
	DaysLeft        int    `json:"days_left"`
	Pace            string `json:"pace"` // unknown | under | on_track | ahead | over
	RemainingMinor  *int64 `json:"remaining_minor,omitempty"`
}

func (b WidgetBudgetCard) MarshalJSON() ([]byte, error) {
	fields := []orderedField{{"state", b.State}}
	if b.LimitMinor != nil {
		fields = append(fields, orderedField{"limit_minor", *b.LimitMinor})
	}
	if b.SpentMinor != nil {
		fields = append(fields, orderedField{"spent_minor", *b.SpentMinor})
	}
	cats := b.TopCategories
	if cats == nil {
		cats = []WidgetCategoryProgress{}
	}
	fields = append(fields,
		orderedField{"used_percent", b.UsedPercent},
		orderedField{"remaining_text", b.RemainingText},
		orderedField{"top_categories", cats},
		orderedField{"used_bp", b.UsedBP},
		orderedField{"month_elapsed_bp", b.MonthElapsedBP},
		orderedField{"month_elapsed_pct", b.MonthElapsedPct},
		orderedField{"day_of_month", b.DayOfMonth},
		orderedField{"days_in_month", b.DaysInMonth},
		orderedField{"days_left", b.DaysLeft},
		orderedField{"pace", b.Pace},
	)
	if b.RemainingMinor != nil {
		fields = append(fields, orderedField{"remaining_minor", *b.RemainingMinor})
	}
	return marshalOrderedObject(fields)
}

func (b *WidgetBudgetCard) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	*b = WidgetBudgetCard{}
	for key, dst := range map[string]any{
		"state":             &b.State,
		"limit_minor":       &b.LimitMinor,
		"spent_minor":       &b.SpentMinor,
		"used_percent":      &b.UsedPercent,
		"remaining_text":    &b.RemainingText,
		"top_categories":    &b.TopCategories,
		"used_bp":           &b.UsedBP,
		"month_elapsed_bp":  &b.MonthElapsedBP,
		"month_elapsed_pct": &b.MonthElapsedPct,
		"day_of_month":      &b.DayOfMonth,
		"days_in_month":     &b.DaysInMonth,
		"days_left":         &b.DaysLeft,
		"pace":              &b.Pace,
		"remaining_minor":   &b.RemainingMinor,
	} {
		if err := decodeOptionalField(raw, key, dst); err != nil {
			return err
		}
	}
	return nil
}

// WidgetCategoryProgress summarizes one category budget bar in the BudgetRunway widget.
type WidgetCategoryProgress struct {
	CategoryID  string `json:"category_id"`
	Name        string `json:"name"`
	UsedPercent int    `json:"used_percent"`
	SpentText   string `json:"spent_text"`
	Status      string `json:"status"` // ok | warning | exceeded

	// v2 additions.
	UsedBP       int `json:"used_bp"`
	CategoryTone int `json:"category_tone"` // -1..7
}

// WidgetUpcomingItem represents one upcoming subscription renewal or recurring bill within the horizon.
type WidgetUpcomingItem struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"` // subscription | recurring | liability
	Title       string `json:"title"`
	DueDate     string `json:"due_date"`
	DaysLeft    int    `json:"days_left"`
	AmountMinor *int64 `json:"amount_minor,omitempty"`
	DisplayText string `json:"-"` // Serialized as "amount_text".
	Currency    string `json:"currency"`

	// v2 additions.
	DeepLink string `json:"deep_link"`
	Urgency  string `json:"urgency"` // due_today | within_3d | later
}

func (u WidgetUpcomingItem) MarshalJSON() ([]byte, error) {
	fields := []orderedField{
		{"id", u.ID},
		{"kind", u.Kind},
		{"title", u.Title},
		{"due_date", u.DueDate},
		{"days_left", u.DaysLeft},
	}
	if u.AmountMinor != nil {
		fields = append(fields, orderedField{"amount_minor", *u.AmountMinor})
	}
	fields = append(fields,
		orderedField{"amount_text", u.DisplayText},
		orderedField{"currency", u.Currency},
		orderedField{"deep_link", u.DeepLink},
		orderedField{"urgency", u.Urgency},
	)
	return marshalOrderedObject(fields)
}

func (u *WidgetUpcomingItem) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	*u = WidgetUpcomingItem{}
	for key, dst := range map[string]any{
		"id":           &u.ID,
		"kind":         &u.Kind,
		"title":        &u.Title,
		"due_date":     &u.DueDate,
		"days_left":    &u.DaysLeft,
		"amount_minor": &u.AmountMinor,
		"amount_text":  &u.DisplayText,
		"currency":     &u.Currency,
		"deep_link":    &u.DeepLink,
		"urgency":      &u.Urgency,
	} {
		if err := decodeOptionalField(raw, key, dst); err != nil {
			return err
		}
	}
	return nil
}

// WidgetEntryItem summarizes one recent non-voided ledger entry for Large widgets.
type WidgetEntryItem struct {
	EntryID      string `json:"entry_id"`
	Merchant     string `json:"merchant"`
	CategoryName string `json:"category_name"`
	Direction    string `json:"direction"`
	AmountMinor  *int64 `json:"amount_minor,omitempty"`
	DisplayText  string `json:"-"` // Serialized as "amount_text".
	Status       string `json:"status"`
	BusinessDate string `json:"business_date"`

	// v2 additions.
	CategoryID   string `json:"category_id"`
	CategoryTone int    `json:"category_tone"` // -1..7
	OccurredAt   string `json:"occurred_at"`
}

func (e WidgetEntryItem) MarshalJSON() ([]byte, error) {
	fields := []orderedField{
		{"entry_id", e.EntryID},
		{"merchant", e.Merchant},
		{"category_name", e.CategoryName},
		{"direction", e.Direction},
	}
	if e.AmountMinor != nil {
		fields = append(fields, orderedField{"amount_minor", *e.AmountMinor})
	}
	fields = append(fields,
		orderedField{"amount_text", e.DisplayText},
		orderedField{"status", e.Status},
		orderedField{"business_date", e.BusinessDate},
		orderedField{"category_id", e.CategoryID},
		orderedField{"category_tone", e.CategoryTone},
		orderedField{"occurred_at", e.OccurredAt},
	)
	return marshalOrderedObject(fields)
}

func (e *WidgetEntryItem) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	*e = WidgetEntryItem{}
	for key, dst := range map[string]any{
		"entry_id":      &e.EntryID,
		"merchant":      &e.Merchant,
		"category_name": &e.CategoryName,
		"direction":     &e.Direction,
		"amount_minor":  &e.AmountMinor,
		"amount_text":   &e.DisplayText,
		"status":        &e.Status,
		"business_date": &e.BusinessDate,
		"category_id":   &e.CategoryID,
		"category_tone": &e.CategoryTone,
		"occurred_at":   &e.OccurredAt,
	} {
		if err := decodeOptionalField(raw, key, dst); err != nil {
			return err
		}
	}
	return nil
}

// WidgetQuickPreset defines one quick-entry deep-link button shown on home screen widgets.
// label must never contain an amount: the UI concatenates the amount itself.
type WidgetQuickPreset struct {
	ID         string `json:"id"`
	Label      string `json:"label"`
	Direction  string `json:"direction"`
	CategoryID string `json:"category_id"`
	DeepLink   string `json:"deep_link"`

	// v2 additions.
	AmountMinor  *int64 `json:"amount_minor,omitempty"`
	AccountID    string `json:"account_id"`
	Confirm      bool   `json:"confirm"`
	CategoryTone int    `json:"category_tone"` // -1..7
}

func (p WidgetQuickPreset) MarshalJSON() ([]byte, error) {
	fields := []orderedField{
		{"id", p.ID},
		{"label", p.Label},
		{"direction", p.Direction},
		{"category_id", p.CategoryID},
		{"deep_link", p.DeepLink},
	}
	if p.AmountMinor != nil {
		fields = append(fields, orderedField{"amount_minor", *p.AmountMinor})
	}
	fields = append(fields,
		orderedField{"account_id", p.AccountID},
		orderedField{"confirm", p.Confirm},
		orderedField{"category_tone", p.CategoryTone},
	)
	return marshalOrderedObject(fields)
}

func (p *WidgetQuickPreset) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	*p = WidgetQuickPreset{}
	for key, dst := range map[string]any{
		"id":            &p.ID,
		"label":         &p.Label,
		"direction":     &p.Direction,
		"category_id":   &p.CategoryID,
		"deep_link":     &p.DeepLink,
		"amount_minor":  &p.AmountMinor,
		"account_id":    &p.AccountID,
		"confirm":       &p.Confirm,
		"category_tone": &p.CategoryTone,
	} {
		if err := decodeOptionalField(raw, key, dst); err != nil {
			return err
		}
	}
	return nil
}

// WidgetSyncSummary surfaces sync status metadata without leaking credentials.
type WidgetSyncSummary struct {
	Mode               string `json:"mode"` // local_only | paired
	Status             string `json:"status"`
	LastSyncedAt       string `json:"last_synced_at"`
	PendingPushCount   int    `json:"pending_push_count"`
	OpenConflictsCount int    `json:"open_conflicts_count"`

	// v2 additions. HubReachable is nil (explicit JSON null) only for local_only.
	HubReachable *bool  `json:"hub_reachable"`
	Issue        string `json:"issue"` // none | conflict | revoked | error | disconnected
}

func (s WidgetSyncSummary) MarshalJSON() ([]byte, error) {
	return marshalOrderedObject([]orderedField{
		{"mode", s.Mode},
		{"status", s.Status},
		{"last_synced_at", s.LastSyncedAt},
		{"pending_push_count", s.PendingPushCount},
		{"open_conflicts_count", s.OpenConflictsCount},
		{"hub_reachable", s.HubReachable},
		{"issue", s.Issue},
	})
}

func (s *WidgetSyncSummary) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	*s = WidgetSyncSummary{}
	for key, dst := range map[string]any{
		"mode":                 &s.Mode,
		"status":               &s.Status,
		"last_synced_at":       &s.LastSyncedAt,
		"pending_push_count":   &s.PendingPushCount,
		"open_conflicts_count": &s.OpenConflictsCount,
		"hub_reachable":        &s.HubReachable,
		"issue":                &s.Issue,
	} {
		if err := decodeOptionalField(raw, key, dst); err != nil {
			return err
		}
	}
	return nil
}

// WidgetPrefs stores user-configurable widget settings (persisted to widget_prefs.json).
type WidgetPrefs struct {
	PrivacyMasked bool                `json:"privacy_masked"`
	Currency      string              `json:"currency,omitempty"`
	QuickPresets  []WidgetQuickPreset `json:"quick_presets"`

	// v2 additions (bound to the app layer by Lane 9).
	LockScreenAmounts   bool `json:"lock_screen_amounts"`
	UpcomingHorizonDays int  `json:"upcoming_horizon_days"` // 7 or 14
}

// DefaultQuickPresets returns the 4 standard quick-add presets matching the mobile widget gallery.
func DefaultQuickPresets() []WidgetQuickPreset {
	return []WidgetQuickPreset{
		{ID: "preset_food", Label: "餐饮", Direction: "expense", CategoryID: "cat_food", Confirm: true},
		{ID: "preset_transport", Label: "交通", Direction: "expense", CategoryID: "cat_transport", Confirm: true},
		{ID: "preset_shopping", Label: "购物", Direction: "expense", CategoryID: "cat_shopping", Confirm: true},
		{ID: "preset_income", Label: "记收入", Direction: "income", Confirm: true},
	}
}

// DefaultWidgetPrefs returns safe defaults for new profiles.
func DefaultWidgetPrefs() WidgetPrefs {
	return WidgetPrefs{
		PrivacyMasked:       false,
		Currency:            "CNY",
		QuickPresets:        DefaultQuickPresets(),
		LockScreenAmounts:   false,
		UpcomingHorizonDays: DefaultUpcomingHorizonDays,
	}
}

// NormalizeHorizonDays clamps the billing window to the only two legal values.
func NormalizeHorizonDays(days int) int {
	if days == 7 {
		return 7
	}
	return DefaultUpcomingHorizonDays
}

type orderedField struct {
	key string
	val any
}

func marshalOrderedObject(fields []orderedField) ([]byte, error) {
	var buf bytes.Buffer
	buf.WriteByte('{')
	for i, f := range fields {
		if i > 0 {
			buf.WriteByte(',')
		}
		kBytes, err := json.Marshal(f.key)
		if err != nil {
			return nil, err
		}
		vBytes, err := json.Marshal(f.val)
		if err != nil {
			return nil, fmt.Errorf("marshal %s: %w", f.key, err)
		}
		buf.Write(kBytes)
		buf.WriteByte(':')
		buf.Write(vBytes)
	}
	buf.WriteByte('}')
	return buf.Bytes(), nil
}

func decodeOptionalField(raw map[string]json.RawMessage, key string, dst any) error {
	val, ok := raw[key]
	if !ok || len(bytes.TrimSpace(val)) == 0 || strings.EqualFold(strings.TrimSpace(string(val)), "null") {
		return nil
	}
	return json.Unmarshal(val, dst)
}

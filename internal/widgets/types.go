package widgets

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
)

const (
	// SnapshotSchemaVersion is the current widget_snapshot.json schema version (CONTRACT.md §3).
	SnapshotSchemaVersion = 1
	// DefaultStaleAfterSec marks snapshots older than 1 hour stale on OS widgets.
	DefaultStaleAfterSec = 3600
)

// WidgetSnapshotV1 is the shared atomic JSON contract written to widget_snapshot.json
// and consumed by iOS WidgetKit, Android Jetpack Glance, and the in-app gallery preview (CONTRACT.md §3).
type WidgetSnapshotV1 struct {
	SchemaVersion int                  `json:"schema_version"`
	GeneratedAt   string               `json:"generated_at"`
	AsOfDate      string               `json:"as_of_date"`
	StaleAfterSec int                  `json:"stale_after_sec"`
	Currency      string               `json:"currency"`
	PrivacyMasked bool                 `json:"privacy_masked"`
	Today         WidgetTodayCard      `json:"today"`
	Plan          WidgetBudgetCard     `json:"-"` // Serialized under JSON key "budget" per CONTRACT.md §3.
	UpcomingBills []WidgetUpcomingItem `json:"upcoming_bills"`
	RecentEntries []WidgetEntryItem    `json:"recent_entries"`
	QuickPresets  []WidgetQuickPreset  `json:"quick_presets"`
	SyncSummary   WidgetSyncSummary    `json:"sync_summary"`
}

// MarshalJSON produces exact CONTRACT.md §3 field names including "budget".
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
	})
}

// UnmarshalJSON decodes CONTRACT.md §3 widget_snapshot.json back into WidgetSnapshotV1.
func (s *WidgetSnapshotV1) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	*s = WidgetSnapshotV1{}
	if err := decodeOptionalField(raw, "schema_version", &s.SchemaVersion); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "generated_at", &s.GeneratedAt); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "as_of_date", &s.AsOfDate); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "stale_after_sec", &s.StaleAfterSec); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "currency", &s.Currency); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "privacy_masked", &s.PrivacyMasked); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "today", &s.Today); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "budget", &s.Plan); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "upcoming_bills", &s.UpcomingBills); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "recent_entries", &s.RecentEntries); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "quick_presets", &s.QuickPresets); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "sync_summary", &s.SyncSummary); err != nil {
		return err
	}
	return nil
}

// WidgetTodayCard summarizes current-month & today spend and safe-to-spend runway.
// All monetary integers use *int64 so unknown values and privacy-masked snapshots omit raw numbers.
type WidgetTodayCard struct {
	State             string `json:"state"` // empty | partial | complete
	MonthExpenseMinor *int64 `json:"month_expense_minor,omitempty"`
	MonthSpendText    string `json:"-"` // Serialized as "month_expense_text" per CONTRACT.md §3.
	TodayExpenseMinor *int64 `json:"today_expense_minor,omitempty"`
	TodaySpendText    string `json:"-"` // Serialized as "today_expense_text" per CONTRACT.md §3.
	SafeToSpendMinor  *int64 `json:"safe_to_spend_minor,omitempty"`
	SafeToSpendText   string `json:"safe_to_spend_text"`
	PendingCount      int    `json:"pending_count"`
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
	return marshalOrderedObject(fields)
}

func (c *WidgetTodayCard) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	*c = WidgetTodayCard{}
	if err := decodeOptionalField(raw, "state", &c.State); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "month_expense_minor", &c.MonthExpenseMinor); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "month_expense_text", &c.MonthSpendText); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "today_expense_minor", &c.TodayExpenseMinor); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "today_expense_text", &c.TodaySpendText); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "safe_to_spend_minor", &c.SafeToSpendMinor); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "safe_to_spend_text", &c.SafeToSpendText); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "pending_count", &c.PendingCount); err != nil {
		return err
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
}

// WidgetCategoryProgress summarizes one category budget bar in the BudgetRunway widget.
type WidgetCategoryProgress struct {
	CategoryID  string `json:"category_id"`
	Name        string `json:"name"`
	UsedPercent int    `json:"used_percent"`
	SpentText   string `json:"spent_text"`
	Status      string `json:"status"` // ok | warning | exceeded
}

// WidgetUpcomingItem represents one upcoming subscription renewal or recurring bill within 14 days.
type WidgetUpcomingItem struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"` // subscription | recurring | liability
	Title       string `json:"title"`
	DueDate     string `json:"due_date"`
	DaysLeft    int    `json:"days_left"`
	AmountMinor *int64 `json:"amount_minor,omitempty"`
	DisplayText string `json:"-"` // Serialized as "amount_text" per CONTRACT.md §3.
	Currency    string `json:"currency"`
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
	)
	return marshalOrderedObject(fields)
}

func (u *WidgetUpcomingItem) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	*u = WidgetUpcomingItem{}
	if err := decodeOptionalField(raw, "id", &u.ID); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "kind", &u.Kind); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "title", &u.Title); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "due_date", &u.DueDate); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "days_left", &u.DaysLeft); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "amount_minor", &u.AmountMinor); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "amount_text", &u.DisplayText); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "currency", &u.Currency); err != nil {
		return err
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
	DisplayText  string `json:"-"` // Serialized as "amount_text" per CONTRACT.md §3.
	Status       string `json:"status"`
	BusinessDate string `json:"business_date"`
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
	)
	return marshalOrderedObject(fields)
}

func (e *WidgetEntryItem) UnmarshalJSON(data []byte) error {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	*e = WidgetEntryItem{}
	if err := decodeOptionalField(raw, "entry_id", &e.EntryID); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "merchant", &e.Merchant); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "category_name", &e.CategoryName); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "direction", &e.Direction); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "amount_minor", &e.AmountMinor); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "amount_text", &e.DisplayText); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "status", &e.Status); err != nil {
		return err
	}
	if err := decodeOptionalField(raw, "business_date", &e.BusinessDate); err != nil {
		return err
	}
	return nil
}

// WidgetQuickPreset defines one quick-entry deep-link button shown on home screen widgets.
type WidgetQuickPreset struct {
	ID         string `json:"id"`
	Label      string `json:"label"`
	Direction  string `json:"direction"`
	CategoryID string `json:"category_id"`
	DeepLink   string `json:"deep_link"`
}

// WidgetSyncSummary surfaces sync status metadata without leaking credentials.
type WidgetSyncSummary struct {
	Mode               string `json:"mode"` // local_only | paired
	Status             string `json:"status"`
	LastSyncedAt       string `json:"last_synced_at"`
	PendingPushCount   int    `json:"pending_push_count"`
	OpenConflictsCount int    `json:"open_conflicts_count"`
}

// WidgetPrefs stores user-configurable widget settings (persisted to widget_prefs.json).
type WidgetPrefs struct {
	PrivacyMasked bool                `json:"privacy_masked"`
	Currency      string              `json:"currency,omitempty"`
	QuickPresets  []WidgetQuickPreset `json:"quick_presets"`
}

// DefaultQuickPresets returns the 4 standard quick-add presets matching the mobile widget gallery.
func DefaultQuickPresets() []WidgetQuickPreset {
	return []WidgetQuickPreset{
		{
			ID:         "preset_food",
			Label:      "餐饮",
			Direction:  "expense",
			CategoryID: "cat_food",
			DeepLink:   "yunshu://quick-add?direction=expense&category=cat_food",
		},
		{
			ID:         "preset_transport",
			Label:      "交通",
			Direction:  "expense",
			CategoryID: "cat_transport",
			DeepLink:   "yunshu://quick-add?direction=expense&category=cat_transport",
		},
		{
			ID:         "preset_shopping",
			Label:      "购物",
			Direction:  "expense",
			CategoryID: "cat_shopping",
			DeepLink:   "yunshu://quick-add?direction=expense&category=cat_shopping",
		},
		{
			ID:         "preset_income",
			Label:      "记收入",
			Direction:  "income",
			CategoryID: "",
			DeepLink:   "yunshu://quick-add?direction=income",
		},
	}
}

// DefaultWidgetPrefs returns safe defaults for new profiles.
func DefaultWidgetPrefs() WidgetPrefs {
	return WidgetPrefs{
		PrivacyMasked: false,
		Currency:      "CNY",
		QuickPresets:  DefaultQuickPresets(),
	}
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

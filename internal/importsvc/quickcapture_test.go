package importsvc

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"yunshu/internal/store"
)

var quickCaptureAsOf = time.Date(2026, 11, 29, 9, 30, 0, 0, time.FixedZone("input", 8*3600))

type quickCaptureFixture struct {
	Input        string `json:"input"`
	BusinessDate string `json:"business_date"`
	AmountMinor  int64  `json:"amount_minor"`
	Currency     string `json:"currency"`
	Direction    string `json:"direction"`
	Merchant     string `json:"merchant,omitempty"`
	Note         string `json:"note,omitempty"`
	ErrorCode    string `json:"error_code,omitempty"`
}

func serviceCode(err error) string {
	var se *ServiceError
	if errors.As(err, &se) {
		return se.Code
	}
	return ""
}

func TestQuickCaptureGoldenVectors(t *testing.T) {
	paths, err := filepath.Glob(filepath.Join("testdata", "quickcapture", "*.json"))
	if err != nil || len(paths) != 10 {
		t.Fatalf("fixture discovery = %d, %v", len(paths), err)
	}
	for _, path := range paths {
		t.Run(filepath.Base(path), func(t *testing.T) {
			var f quickCaptureFixture
			b, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(b, &f); err != nil {
				t.Fatal(err)
			}
			draft, err := ParseQuickCapture(f.Input, quickCaptureAsOf, nil, nil)
			if f.ErrorCode != "" {
				if serviceCode(err) != f.ErrorCode {
					t.Fatalf("error code = %q, want %q (%v)", serviceCode(err), f.ErrorCode, err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if draft.BusinessDate != f.BusinessDate || draft.AmountMinor != f.AmountMinor || draft.Currency != f.Currency || draft.Direction != f.Direction || draft.Note != f.Note {
				t.Fatalf("draft = %+v, fixture = %+v", draft, f)
			}
			if f.Merchant != "" && (draft.MerchantName == nil || *draft.MerchantName != f.Merchant) {
				t.Fatalf("merchant = %v, want %q", draft.MerchantName, f.Merchant)
			}
		})
	}
}

func TestQuickCaptureRulesConflictAndCategoryFallback(t *testing.T) {
	rules := []store.ClassificationRuleRecord{
		{RuleID: "rule coffee", MatcherType: store.MatcherMerchantExact, MatcherValue: "瑞幸", CategoryID: "cat_food", Priority: 1, Enabled: true},
	}
	draft, err := ParseQuickCapture("昨天 瑞幸 18.5 咖啡", quickCaptureAsOf, rules, nil)
	if err != nil {
		t.Fatal(err)
	}
	if draft.CategoryID == nil || *draft.CategoryID != "cat_food" || draft.RuleID == nil || *draft.RuleID != "rule coffee" {
		t.Fatalf("rule match = %+v", draft)
	}

	conflictRules := append(rules, store.ClassificationRuleRecord{RuleID: "rule other", MatcherType: store.MatcherMerchantExact, MatcherValue: "瑞幸", CategoryID: "cat_other", Priority: 1, Enabled: true})
	draft, err = ParseQuickCapture("瑞幸 18", quickCaptureAsOf, conflictRules, nil)
	if err != nil {
		t.Fatal(err)
	}
	if draft.CategoryID != nil || draft.RuleID != nil || !contains(draft.Warnings, "rule_conflict") {
		t.Fatalf("conflict = %+v", draft)
	}

	categories := []CategoryName{{CategoryID: "cat_food", Name: "餐饮", Direction: "expense"}}
	draft, err = ParseQuickCapture("瑞幸 餐饮 18", quickCaptureAsOf, nil, categories)
	if err != nil {
		t.Fatal(err)
	}
	if draft.CategoryID == nil || *draft.CategoryID != "cat_food" || draft.Note != "" {
		t.Fatalf("category fallback = %+v", draft)
	}
	if len(draft.Tokens) != 3 || draft.Tokens[1].Kind != "category" {
		t.Fatalf("token kinds = %+v", draft.Tokens)
	}
}

func TestQuickCaptureValidationAndRuneOffsets(t *testing.T) {
	tests := []struct{ name, input, code string }{
		{"overflow", "92233720368547758.08 瑞幸", ErrorAmountOverflow},
		{"precision", "18.555 瑞幸", ErrorAmountPrecision},
		{"missing", "瑞幸 咖啡", ErrorInvalidArgument},
		{"empty", "", ErrorInvalidArgument},
		{"negative", "-50 瑞幸", ErrorInvalidArgument},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := ParseQuickCapture(tt.input, quickCaptureAsOf, nil, nil)
			if serviceCode(err) != tt.code {
				t.Fatalf("code = %q, err = %v", serviceCode(err), err)
			}
		})
	}

	draft, err := ParseQuickCapture("昨天，瑞幸 18.5", quickCaptureAsOf, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	want := []QuickCaptureToken{{Kind: "date", Text: "昨天", Start: 0, End: 2}, {Kind: "merchant", Text: "瑞幸", Start: 3, End: 5}, {Kind: "amount", Text: "18.5", Start: 6, End: 10}}
	if !reflect.DeepEqual(draft.Tokens, want) {
		t.Fatalf("tokens = %+v, want %+v", draft.Tokens, want)
	}
	if draft.OccurredAt != "2026-11-28T12:00:00.000+08:00" || !contains(draft.Warnings, "time_inferred=day") {
		t.Fatalf("time = %q warnings = %v", draft.OccurredAt, draft.Warnings)
	}
}

func TestQuickCaptureDateAndCurrencyEdges(t *testing.T) {
	tests := []struct {
		input, date, currency string
		amount                int64
	}{
		{"周五 打车 32", "2026-11-27", "CNY", 3200},
		{"上周五 打车 32", "2026-11-20", "CNY", 3200},
		{"上周日 打车 32", "2026-11-22", "CNY", 3200},
		{"11号 房租 20", "2026-11-11", "CNY", 2000},
		{"1号 房租 20", "2026-11-01", "CNY", 2000},
		{"11月3日 工资 12000", "2026-11-03", "CNY", 1200000},
		{"2026/11/28 瑞幸 1", "2026-11-28", "CNY", 100},
		{"￥18.5 瑞幸", "2026-11-29", "CNY", 1850},
		{"USD 20 Apple", "2026-11-29", "USD", 2000},
		{"$20 Apple", "2026-11-29", "USD", 2000},
		{"JPY 20 商品", "2026-11-29", "JPY", 20},
	}
	for _, tt := range tests {
		t.Run(tt.input, func(t *testing.T) {
			d, err := ParseQuickCapture(tt.input, quickCaptureAsOf, nil, nil)
			if err != nil {
				t.Fatal(err)
			}
			if d.BusinessDate != tt.date || d.Currency != tt.currency || d.AmountMinor != tt.amount {
				t.Fatalf("draft = %+v", d)
			}
		})
	}
	if _, err := ParseQuickCapture("明天 房租 3000", quickCaptureAsOf, nil, nil); serviceCode(err) != ErrorInvalidArgument {
		t.Fatalf("future error = %v", err)
	}
}

func TestQuickCaptureNoPanicOnArbitraryUTF8(t *testing.T) {
	inputs := []string{"\x00", "😀", "\\x00\\xff", "1e3", "0.1+0.2", "周", "月日", "￥", "-", "a\u0301"}
	for _, input := range inputs {
		func() {
			defer func() {
				if r := recover(); r != nil {
					t.Fatalf("panic for %q: %v", input, r)
				}
			}()
			_, _ = ParseQuickCapture(input, quickCaptureAsOf, nil, nil)
		}()
	}
}

func FuzzQuickCapture(f *testing.F) {
	for _, seed := range []string{"昨天 瑞幸 18.5", "USD 20 Apple", "１８．５ 瑞幸", "明天 房租 3000", "😀 0"} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, input string) { _, _ = ParseQuickCapture(input, quickCaptureAsOf, nil, nil) })
}

func TestImporterParseQuickCaptureBinding(t *testing.T) {
	imp := NewImporter(nil)
	draft, err := imp.ParseQuickCapture("昨天 瑞幸 18.5 咖啡", "2026-11-29T09:30:00+08:00")
	if err != nil {
		t.Fatal(err)
	}
	if draft.BusinessDate != "2026-11-28" || draft.AmountMinor != 1850 || draft.MerchantName == nil || *draft.MerchantName != "瑞幸" {
		t.Fatalf("unexpected draft: %+v", draft)
	}
	if _, err := imp.ParseQuickCapture("昨天 瑞幸 18.5", "bad-ts"); serviceCode(err) != ErrorInvalidArgument {
		t.Fatalf("expected invalid argument for bad asOf, got %v", err)
	}
}

func contains(values []string, want string) bool {
	return strings.Contains("|"+strings.Join(values, "|")+"|", "|"+want+"|")
}

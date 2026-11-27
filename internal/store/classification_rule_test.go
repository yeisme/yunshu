package store

import (
	"errors"
	"strings"
	"testing"
)

func TestClassificationRuleStoreCRUDAndHits(t *testing.T) {
	s := testStore(t)

	// Invalid inputs rejected.
	if _, err := s.CreateClassificationRule(ClassificationRuleRecord{
		MatcherType:  "regex_bogus",
		MatcherValue: "星巴克",
		CategoryID:   "cat_food",
		Priority:     100,
		Enabled:      true,
	}); !errors.Is(err, ErrClassificationRuleInvalid) {
		t.Fatalf("expected ErrClassificationRuleInvalid for bad matcher_type, got %v", err)
	}
	if _, err := s.CreateClassificationRule(ClassificationRuleRecord{
		MatcherType:  MatcherMerchantExact,
		MatcherValue: "   ",
		CategoryID:   "cat_food",
		Priority:     100,
		Enabled:      true,
	}); !errors.Is(err, ErrClassificationRuleInvalid) {
		t.Fatalf("expected ErrClassificationRuleInvalid for blank matcher_value, got %v", err)
	}

	created, err := s.CreateClassificationRule(ClassificationRuleRecord{
		MatcherType:  MatcherMerchantExact,
		MatcherValue: "  Ｓｔａｒｂｕｃｋｓ   星巴克 ",
		CategoryID:   "cat_food",
		Priority:     50,
		Enabled:      true,
		CreatedBy:    "user",
	})
	if err != nil {
		t.Fatalf("CreateClassificationRule failed: %v", err)
	}
	if !strings.HasPrefix(created.RuleID, "rule_") || created.Revision != 1 || created.MatcherValue != "Starbucks 星巴克" {
		t.Fatalf("unexpected created rule: %+v", created)
	}

	got, err := s.GetClassificationRule(created.RuleID)
	if err != nil || got.RuleID != created.RuleID || got.Priority != 50 {
		t.Fatalf("GetClassificationRule mismatch: %+v err=%v", got, err)
	}

	disabled, err := s.CreateClassificationRule(ClassificationRuleRecord{
		MatcherType:  MatcherMerchantContains,
		MatcherValue: "瑞幸",
		CategoryID:   "cat_food",
		Priority:     80,
		Enabled:      false,
	})
	if err != nil {
		t.Fatalf("create disabled rule failed: %v", err)
	}

	enabledOnly, err := s.ListClassificationRules(false)
	if err != nil || len(enabledOnly) != 1 || enabledOnly[0].RuleID != created.RuleID {
		t.Fatalf("ListClassificationRules(false) mismatch: %+v err=%v", enabledOnly, err)
	}
	allRules, err := s.ListClassificationRules(true)
	if err != nil || len(allRules) != 2 || allRules[1].RuleID != disabled.RuleID {
		t.Fatalf("ListClassificationRules(true) mismatch: %+v err=%v", allRules, err)
	}

	// Update with stale revision fails.
	if _, err := s.UpdateClassificationRule(ClassificationRuleRecord{
		RuleID:       created.RuleID,
		MatcherType:  MatcherMerchantExact,
		MatcherValue: "星巴克",
		CategoryID:   "cat_food",
		Priority:     20,
		Enabled:      true,
	}, 99); !errors.Is(err, ErrRevisionConflict) {
		t.Fatalf("expected ErrRevisionConflict, got %v", err)
	}

	updated, err := s.UpdateClassificationRule(ClassificationRuleRecord{
		RuleID:       created.RuleID,
		MatcherType:  MatcherMerchantExact,
		MatcherValue: "星巴克",
		CategoryID:   "cat_shopping",
		Priority:     20,
		Enabled:      true,
	}, 1)
	if err != nil || updated.Revision != 2 || updated.CategoryID != "cat_shopping" || updated.Priority != 20 {
		t.Fatalf("UpdateClassificationRule mismatch: %+v err=%v", updated, err)
	}

	// Increment hits.
	if _, err := s.IncrementClassificationRuleHits(created.RuleID, -1); !errors.Is(err, ErrClassificationRuleInvalid) {
		t.Fatalf("expected ErrClassificationRuleInvalid for negative delta, got %v", err)
	}
	if _, err := s.IncrementClassificationRuleHits("rule_missing", 1); !errors.Is(err, ErrClassificationRuleNotFound) {
		t.Fatalf("expected ErrClassificationRuleNotFound, got %v", err)
	}
	hit, err := s.IncrementClassificationRuleHits(created.RuleID, 3)
	if err != nil || hit.ConfirmedCount != 3 {
		t.Fatalf("IncrementClassificationRuleHits mismatch: %+v err=%v", hit, err)
	}
}

func TestMatchClassificationRuleDeterministicAndConflict(t *testing.T) {
	rules := []ClassificationRuleRecord{
		{
			RuleID:       "rule_disabled",
			MatcherType:  MatcherMerchantExact,
			MatcherValue: "星巴克",
			CategoryID:   "cat_other",
			Priority:     1,
			Enabled:      false,
			CreatedAt:    "2026-11-01T00:00:00+08:00",
		},
		{
			RuleID:       "rule_contains_high_prio",
			MatcherType:  MatcherMerchantContains,
			MatcherValue: "星巴克",
			CategoryID:   "cat_food",
			Priority:     10,
			Enabled:      true,
			CreatedAt:    "2026-11-02T00:00:00+08:00",
		},
		{
			RuleID:       "rule_exact_low_prio",
			MatcherType:  MatcherMerchantExact,
			MatcherValue: "星巴克甄选",
			CategoryID:   "cat_shopping",
			Priority:     50,
			Enabled:      true,
			CreatedAt:    "2026-11-01T00:00:00+08:00",
		},
	}

	// 1. Disabled ignored, higher priority (smaller number) wins over lower priority even if exact.
	res := MatchClassificationRule(rules, "星巴克甄选", "src_wx")
	if !res.Matched || res.Conflict || res.Rule == nil || res.Rule.RuleID != "rule_contains_high_prio" || res.CategoryID != "cat_food" {
		t.Fatalf("priority precedence mismatch: %+v", res)
	}

	// 2. Equal priority: specificity order is merchant_exact > source_exact > merchant_contains.
	specRules := []ClassificationRuleRecord{
		{
			RuleID:       "rule_contains",
			MatcherType:  MatcherMerchantContains,
			MatcherValue: "瑞幸",
			CategoryID:   "cat_other",
			Priority:     100,
			Enabled:      true,
			CreatedAt:    "2026-11-01T00:00:00+08:00",
		},
		{
			RuleID:       "rule_source",
			MatcherType:  MatcherSourceExact,
			MatcherValue: "src_wx_01",
			CategoryID:   "cat_shopping",
			Priority:     100,
			Enabled:      true,
			CreatedAt:    "2026-11-01T00:00:00+08:00",
		},
		{
			RuleID:       "rule_exact",
			MatcherType:  MatcherMerchantExact,
			MatcherValue: "瑞幸咖啡",
			CategoryID:   "cat_food",
			Priority:     100,
			Enabled:      true,
			CreatedAt:    "2026-11-05T00:00:00+08:00",
		},
	}
	resExact := MatchClassificationRule(specRules, "瑞幸咖啡", "src_wx_01")
	if !resExact.Matched || resExact.Conflict || resExact.Rule.RuleID != "rule_exact" || resExact.CategoryID != "cat_food" {
		t.Fatalf("merchant_exact should beat source_exact and merchant_contains: %+v", resExact)
	}
	resSource := MatchClassificationRule(specRules, "瑞幸外卖", "src_wx_01")
	if !resSource.Matched || resSource.Conflict || resSource.Rule.RuleID != "rule_source" || resSource.CategoryID != "cat_shopping" {
		t.Fatalf("source_exact should beat merchant_contains: %+v", resSource)
	}

	// 3. Same priority, same specificity, same category -> earliest created_at wins deterministically.
	sameCat := []ClassificationRuleRecord{
		{
			RuleID:       "rule_later",
			MatcherType:  MatcherMerchantContains,
			MatcherValue: "盒马",
			CategoryID:   "cat_food",
			Priority:     100,
			Enabled:      true,
			CreatedAt:    "2026-11-02T00:00:00+08:00",
		},
		{
			RuleID:       "rule_earlier",
			MatcherType:  MatcherMerchantContains,
			MatcherValue: "盒马鲜生",
			CategoryID:   "cat_food",
			Priority:     100,
			Enabled:      true,
			CreatedAt:    "2026-11-01T00:00:00+08:00",
		},
	}
	resSameCat := MatchClassificationRule(sameCat, "盒马鲜生门店", "")
	if !resSameCat.Matched || resSameCat.Conflict || resSameCat.Rule.RuleID != "rule_earlier" {
		t.Fatalf("expected earlier rule to win for same category, got %+v", resSameCat)
	}

	// 4. Same priority, same specificity, DIFFERENT categories -> explicit Conflict=true, Matched=false.
	conflictRules := []ClassificationRuleRecord{
		{
			RuleID:       "rule_c1",
			MatcherType:  MatcherMerchantContains,
			MatcherValue: "苹果",
			CategoryID:   "cat_food",
			Priority:     100,
			Enabled:      true,
			CreatedAt:    "2026-11-01T00:00:00+08:00",
		},
		{
			RuleID:       "rule_c2",
			MatcherType:  MatcherMerchantContains,
			MatcherValue: "商店",
			CategoryID:   "cat_software",
			Priority:     100,
			Enabled:      true,
			CreatedAt:    "2026-11-02T00:00:00+08:00",
		},
	}
	resConflict := MatchClassificationRule(conflictRules, "苹果应用商店", "")
	if resConflict.Matched || !resConflict.Conflict || resConflict.Rule != nil || len(resConflict.ConflictRuleIDs) != 2 {
		t.Fatalf("expected explicit conflict without guessing, got %+v", resConflict)
	}

	// 5. NFKC & whitespace folding.
	nfkcRules := []ClassificationRuleRecord{
		{
			RuleID:       "rule_nfkc",
			MatcherType:  MatcherMerchantExact,
			MatcherValue: "starbucks coffee",
			CategoryID:   "cat_food",
			Priority:     100,
			Enabled:      true,
			CreatedAt:    "2026-11-01T00:00:00+08:00",
		},
	}
	resNFKC := MatchClassificationRule(nfkcRules, "Ｓｔａｒｂｕｃｋｓ  Coffee", "")
	if !resNFKC.Matched || resNFKC.CategoryID != "cat_food" {
		t.Fatalf("expected NFKC match, got %+v", resNFKC)
	}
}

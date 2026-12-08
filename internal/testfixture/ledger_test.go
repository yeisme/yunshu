package testfixture

import "testing"

func TestDemoSameDayMultiCadenceSubscriptions(t *testing.T) {
	d := Ledger().SeedData()
	counts := map[string]int{}
	amounts := map[string]int64{}
	hasPreviewAnchor := false
	for _, e := range d.Entries {
		if e.EntryID == "led_demo_0460" {
			hasPreviewAnchor = true
		}
		if e.Status != "confirmed" || e.MerchantName == nil {
			continue
		}
		name := *e.MerchantName
		counts[name]++
		amounts[name] = e.AmountMinor
	}
	if !hasPreviewAnchor {
		t.Fatalf("demo dataset missing preview attachment anchor led_demo_0460")
	}
	wants := []struct {
		merchant string
		count    int
		minor    int64
	}{
		{"中国联通", 12, 5900},
		{"RackNerd VPS（洛杉矶）", 2, 13800},
		{"搬瓦工 VPS（CN2 GIA）", 4, 34800},
		{"Cloudflare Pro", 12, 14500},
	}
	for _, w := range wants {
		if counts[w.merchant] != w.count || amounts[w.merchant] != w.minor {
			t.Fatalf("demo %s: count=%d minor=%d, want count=%d minor=%d", w.merchant, counts[w.merchant], amounts[w.merchant], w.count, w.minor)
		}
	}
}

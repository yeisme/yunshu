package importsvc

import (
	"path/filepath"
	"strings"
	"testing"

	_ "modernc.org/sqlite"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

func TestDetectCSVFormatWeChatAlipayCMB(t *testing.T) {
	wechatRaw := "\ufeff微信支付账单明细,,,,,,,,\n" +
		"导出时间：2026-11-20,,,,,,,,\n" +
		"交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号\n" +
		"2026-11-18 12:30:00,商户消费,瑞幸咖啡,拿铁,支出,19.00,招商银行,支付成功,wx_001\n"

	res := DetectCSVFormat(wechatRaw)
	if res.Template != "wechat" || res.SkippedLines != 2 {
		t.Fatalf("wechat detect mismatch: %+v", res)
	}
	if res.SuggestedMapping.Amount != "金额(元)" || res.SuggestedMapping.Merchant != "交易对方" {
		t.Fatalf("wechat mapping mismatch: %+v", res.SuggestedMapping)
	}

	alipayRaw := "支付宝账户交易明细\n交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易订单号\n" +
		"2026-11-19 09:00:00,餐饮美食,星巴克,sbux,美式咖啡,支出,32.00,花呗,ali_001\n"
	aliRes := DetectCSVFormat(alipayRaw)
	if aliRes.Template != "alipay" || aliRes.SkippedLines != 1 {
		t.Fatalf("alipay detect mismatch: %+v", aliRes)
	}

	cmbRaw := "招商银行信用卡交易记录\n交易日,记账日,交易摘要,人民币金额,卡号末四位\n2026-11-15,2026-11-16,滴滴出行,-45.50,8899\n"
	cmbRes := DetectCSVFormat(cmbRaw)
	if cmbRes.Template != "cmb" || cmbRes.SkippedLines != 1 {
		t.Fatalf("cmb detect mismatch: %+v", cmbRes)
	}
}

func TestDetectCSVFormatICBC_CCB_BOCAndGenericEdgeCases(t *testing.T) {
	// 1. ICBC debit card export with BOM, CRLF, multi-line preamble, split income/expense columns.
	icbcRaw := "\ufeff中国工商银行借记卡账户历史明细\r\n" +
		"账号：6222020000001234\r\n" +
		"查询起止日期：2026-11-01 至 2026-11-28\r\n" +
		"交易日期,摘要,交易场所,交易国家或地区,钞/汇,交易金额(收入),交易金额(支出),交易币种,记账金额(收入),记账金额(支出),记账币种,余额,对方户名\r\n" +
		"2026-11-18,消费,星巴克上海店,CHN,钞,,38.00,CNY,,38.00,CNY,10240.00,星巴克\r\n"

	icbcRes := DetectCSVFormat(icbcRaw)
	if icbcRes.Template != "icbc" || icbcRes.SkippedLines != 3 || icbcRes.HeaderRowIndex != 3 {
		t.Fatalf("icbc detect mismatch: %+v", icbcRes)
	}
	if !strings.HasPrefix(icbcRes.CleanedCSV, "交易日期,摘要,交易场所") {
		t.Fatalf("icbc cleaned csv should start at header: %q", icbcRes.CleanedCSV)
	}
	if icbcRes.SuggestedMapping.Date != "交易日期" ||
		icbcRes.SuggestedMapping.Amount != "交易金额(支出)" ||
		icbcRes.SuggestedMapping.Merchant != "对方户名" ||
		icbcRes.SuggestedMapping.Currency != "交易币种" ||
		icbcRes.SuggestedMapping.Note != "交易场所" {
		t.Fatalf("icbc mapping mismatch: %+v", icbcRes.SuggestedMapping)
	}
	if icbcRes.SuggestedMapping.Account == "余额" || icbcRes.SuggestedMapping.Amount == "余额" {
		t.Fatalf("balance column must not be mapped as account or amount: %+v", icbcRes.SuggestedMapping)
	}

	// ICBC header-only without preamble (unified 记账金额 column).
	icbcHeaderOnly := "交易日期,摘要,交易场所,记账金额,记账币种,余额,对方户名\n2026-11-19,消费,盒马,-89.00,CNY,9000.00,盒马鲜生\n"
	icbcHeaderRes := DetectCSVFormat(icbcHeaderOnly)
	if icbcHeaderRes.Template != "icbc" || icbcHeaderRes.SkippedLines != 0 || icbcHeaderRes.SuggestedMapping.Amount != "记账金额" {
		t.Fatalf("icbc header-only mismatch: %+v", icbcHeaderRes)
	}

	// 2. CCB debit export with preamble and signature columns.
	ccbRaw := "中国建设银行个人活期账户交易明细\n" +
		"卡号：6217000011112222\n" +
		"序号,摘要,币别,钞汇,交易日期,交易金额,账户余额,交易地点/附言,对方账号与户名\n" +
		"1,POS消费,人民币,钞,2026-11-20,-128.00,8872.00,美团外卖,美团支付\n"
	ccbRes := DetectCSVFormat(ccbRaw)
	if ccbRes.Template != "ccb" || ccbRes.SkippedLines != 2 {
		t.Fatalf("ccb detect mismatch: %+v", ccbRes)
	}
	if ccbRes.SuggestedMapping.Date != "交易日期" ||
		ccbRes.SuggestedMapping.Amount != "交易金额" ||
		ccbRes.SuggestedMapping.Merchant != "对方账号与户名" ||
		ccbRes.SuggestedMapping.Currency != "币别" ||
		ccbRes.SuggestedMapping.Note != "交易地点/附言" ||
		ccbRes.SuggestedMapping.Account != "" {
		t.Fatalf("ccb mapping mismatch: %+v", ccbRes.SuggestedMapping)
	}

	// CCB credit card export recognized via preamble hint.
	ccbCredit := "中国建设银行龙卡信用卡对账单\n交易日,记账日,交易描述,交易币种,交易金额,卡号后四位\n2026-11-21,2026-11-22,滴滴快车,CNY,36.50,4321\n"
	ccbCreditRes := DetectCSVFormat(ccbCredit)
	if ccbCreditRes.Template != "ccb" || ccbCreditRes.SkippedLines != 1 || ccbCreditRes.SuggestedMapping.Account != "卡号后四位" {
		t.Fatalf("ccb credit card mismatch: %+v", ccbCreditRes)
	}

	// 3. BOC export with preamble and signature columns.
	bocRaw := "中国银行交易流水明细\n" +
		"账户：6216610000009999\n" +
		"交易日期,交易时间,业务摘要,币种,钞/汇,收入金额,支出金额,余额,交易渠道/场所,附言,对方账户名称,对方账号\n" +
		"2026-11-22,14:20:00,网上快捷支付,人民币,钞,,66.00,5400.00,手机银行,图书购买,京东商城,jd_acct\n"
	bocRes := DetectCSVFormat(bocRaw)
	if bocRes.Template != "boc" || bocRes.SkippedLines != 2 {
		t.Fatalf("boc detect mismatch: %+v", bocRes)
	}
	if bocRes.SuggestedMapping.Date != "交易日期" ||
		bocRes.SuggestedMapping.Amount != "支出金额" ||
		bocRes.SuggestedMapping.Merchant != "对方账户名称" ||
		bocRes.SuggestedMapping.Currency != "币种" ||
		bocRes.SuggestedMapping.Note != "附言" {
		t.Fatalf("boc mapping mismatch: %+v", bocRes.SuggestedMapping)
	}

	// 4. Generic & boundary counter-examples.
	genericRaw := "date,amount,merchant,note\n2026-11-20,18.00,Coffee,Latte\n"
	genRes := DetectCSVFormat(genericRaw)
	if genRes.Template != "generic" || genRes.SkippedLines != 0 || genRes.SuggestedMapping.Date != "date" || genRes.SuggestedMapping.Amount != "amount" {
		t.Fatalf("generic mismatch: %+v", genRes)
	}

	// Preamble mentioning a bank but followed by non-bank 2-column CSV must fall back to generic.
	nonBankWithHint := "来源备注：中国工商银行导出说明\nfoo,bar\n1,2\n"
	nonBankRes := DetectCSVFormat(nonBankWithHint)
	if nonBankRes.Template != "generic" {
		t.Fatalf("non-bank 2-col CSV should stay generic, got %+v", nonBankRes)
	}

	// Blank/empty CSV must not panic and returns generic.
	emptyRes := DetectCSVFormat("   \r\n\n")
	if emptyRes.Template != "generic" || emptyRes.HeaderRowIndex != 0 {
		t.Fatalf("empty CSV mismatch: %+v", emptyRes)
	}
}

func TestDetectPairSuggestions(t *testing.T) {
	mTransfer := "招商银行信用卡还款"
	mCoffee := "星巴克"
	drafts := []ImportDraft{
		{
			Row: 1,
			Entry: model.LedgerEntry{
				OccurredAt:   "2026-11-10T10:00:00+08:00",
				BusinessDate: "2026-11-10",
				AmountMinor:  500000,
				Direction:    "expense",
				AccountID:    "acct_cmb_debit",
				MerchantName: &mTransfer,
			},
		},
		{
			Row: 2,
			Entry: model.LedgerEntry{
				OccurredAt:   "2026-11-10T10:05:00+08:00",
				BusinessDate: "2026-11-10",
				AmountMinor:  500000,
				Direction:    "income",
				AccountID:    "acct_cmb_credit",
				MerchantName: &mTransfer,
			},
		},
		{
			Row: 3,
			Entry: model.LedgerEntry{
				OccurredAt:   "2026-11-11T09:00:00+08:00",
				BusinessDate: "2026-11-11",
				AmountMinor:  3500,
				Direction:    "expense",
				AccountID:    "acct_wechat",
				MerchantName: &mCoffee,
			},
		},
		{
			Row: 4,
			Entry: model.LedgerEntry{
				OccurredAt:   "2026-11-14T15:00:00+08:00",
				BusinessDate: "2026-11-14",
				AmountMinor:  3500,
				Direction:    "refund",
				AccountID:    "acct_wechat",
				MerchantName: &mCoffee,
			},
		},
	}

	pairs := DetectPairSuggestions(drafts)
	if len(pairs) != 2 {
		t.Fatalf("expected 2 pair suggestions, got %d: %+v", len(pairs), pairs)
	}
	if pairs[0].Kind != "internal_transfer" || pairs[1].Kind != "refund_pair" {
		t.Fatalf("unexpected pair kinds: %+v", pairs)
	}
}

func TestDetectCSVFormatInternationalTemplatesAndMultiCurrencyPreview(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "yunshu.db")
	s, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })

	t.Run("apple_card", func(t *testing.T) {
		raw := "\ufeffTransaction Date,Clearing Date,Description,Merchant,Category,Type,Amount (USD)\n" +
			"11/28/2026,11/29/2026,APPLE STORE #R001,Apple,Shopping,Purchase,99.00\n" +
			"11/27/2026,11/28/2026,REFUND APPLE,Apple,Shopping,Credit,-15.00\n" +
			"11/26/2026,11/27/2026,ACH DEPOSIT INTERNET TRANSFER,Apple Card,Payment,Payment,-500.00\n"
		det := DetectCSVFormat(raw)
		if det.Template != "apple_card" || det.Label != "Apple Card 账单 CSV" {
			t.Fatalf("apple_card detect mismatch: %+v", det)
		}
		if det.SuggestedMapping.Currency != "Currency" || det.SuggestedMapping.Amount != "Amount (USD)" || det.SuggestedMapping.Direction != "Type" {
			t.Fatalf("apple_card mapping mismatch: %+v", det.SuggestedMapping)
		}
		imp := NewImporter(s)
		imp.ConfigureMapping(det.SuggestedMapping)
		p, err := imp.PreviewCSV(det.CleanedCSV)
		if err != nil {
			t.Fatalf("apple_card PreviewCSV: %v", err)
		}
		if len(p.Drafts) != 3 || len(p.Failures) != 0 {
			t.Fatalf("apple_card drafts=%d failures=%+v", len(p.Drafts), p.Failures)
		}
		if p.Drafts[0].Entry.Currency != "USD" || p.Drafts[0].Entry.AmountMinor != 9900 || p.Drafts[0].Entry.Direction != "expense" {
			t.Fatalf("apple_card row0 mismatch: %+v", p.Drafts[0].Entry)
		}
		if p.Drafts[1].Entry.Currency != "USD" || p.Drafts[1].Entry.AmountMinor != 1500 || p.Drafts[1].Entry.Direction != "refund" {
			t.Fatalf("apple_card row1 mismatch: %+v", p.Drafts[1].Entry)
		}
		if p.Drafts[2].Entry.Currency != "USD" || p.Drafts[2].Entry.AmountMinor != 50000 || p.Drafts[2].Entry.Direction != "transfer" {
			t.Fatalf("apple_card row2 mismatch: %+v", p.Drafts[2].Entry)
		}
	})

	t.Run("wise", func(t *testing.T) {
		raw := "TransferWise ID,Date,Amount,Currency,Description,Payment Reference,Merchant\n" +
			"TRANSFER-101,28-11-2026,-12.50,EUR,Blue Bottle Berlin,,Blue Bottle\n" +
			"TRANSFER-102,2026-11-27,+100.00,GBP,Client Retainer,INV-2026,\n"
		det := DetectCSVFormat(raw)
		if det.Template != "wise" || det.Label != "Wise 多币种账单 CSV" {
			t.Fatalf("wise detect mismatch: %+v", det)
		}
		if det.SuggestedMapping.Currency != "Currency" || det.SuggestedMapping.ExternalRef != "TransferWise ID" {
			t.Fatalf("wise mapping mismatch: %+v", det.SuggestedMapping)
		}
		imp := NewImporter(s)
		imp.ConfigureMapping(det.SuggestedMapping)
		p, err := imp.PreviewCSV(det.CleanedCSV)
		if err != nil {
			t.Fatalf("wise PreviewCSV: %v", err)
		}
		if len(p.Drafts) != 2 || len(p.Failures) != 0 {
			t.Fatalf("wise drafts=%d failures=%+v", len(p.Drafts), p.Failures)
		}
		if p.Drafts[0].Entry.Currency != "EUR" || p.Drafts[0].Entry.AmountMinor != 1250 {
			t.Fatalf("wise row0 mismatch: %+v", p.Drafts[0].Entry)
		}
		if p.Drafts[1].Entry.Currency != "GBP" || p.Drafts[1].Entry.AmountMinor != 10000 || *p.Drafts[1].Entry.MerchantName != "Client Retainer" {
			t.Fatalf("wise row1 mismatch: %+v", p.Drafts[1].Entry)
		}
	})

	t.Run("stripe", func(t *testing.T) {
		raw := "id,Type,Created (UTC),Amount,Fee,Net,Currency,Description\n" +
			"txn_001,charge,2026-11-28 14:30,49.00,1.72,47.28,usd,Pro Plan Monthly\n" +
			"txn_002,payout,2026-11-29 08:00,200.00,0.00,200.00,eur,\n"
		det := DetectCSVFormat(raw)
		if det.Template != "stripe" || det.Label != "Stripe 收支明细 CSV" {
			t.Fatalf("stripe detect mismatch: %+v", det)
		}
		if det.SuggestedMapping.Date != "Created (UTC)" || det.SuggestedMapping.ExternalRef != "id" {
			t.Fatalf("stripe mapping mismatch: %+v", det.SuggestedMapping)
		}
		imp := NewImporter(s)
		imp.ConfigureMapping(det.SuggestedMapping)
		p, err := imp.PreviewCSV(det.CleanedCSV)
		if err != nil {
			t.Fatalf("stripe PreviewCSV: %v", err)
		}
		if len(p.Drafts) != 2 || len(p.Failures) != 0 {
			t.Fatalf("stripe drafts=%d failures=%+v", len(p.Drafts), p.Failures)
		}
		if p.Drafts[0].Entry.Currency != "USD" || p.Drafts[0].Entry.AmountMinor != 4900 || p.Drafts[0].Entry.Direction != "income" {
			t.Fatalf("stripe row0 mismatch: %+v", p.Drafts[0].Entry)
		}
		if p.Drafts[1].Entry.Currency != "EUR" || p.Drafts[1].Entry.AmountMinor != 20000 || p.Drafts[1].Entry.Direction != "transfer" {
			t.Fatalf("stripe row1 mismatch: %+v", p.Drafts[1].Entry)
		}
	})

	t.Run("wechat 2025/2026 fullwidth parens header alias", func(t *testing.T) {
		raw := "微信支付账单明细\n交易时间,交易类型,交易对方,商品,收/支,金额（元）,支付方式,当前状态,交易单号\n" +
			"2026-11-28 12:00:00,商户消费,瑞幸咖啡,拿铁,支出,19.00,零钱,支付成功,wx_fw_001\n"
		det := DetectCSVFormat(raw)
		if det.Template != "wechat" || det.SuggestedMapping.Amount != "金额(元)" {
			t.Fatalf("wechat fullwidth alias mismatch: %+v", det)
		}
	})
}

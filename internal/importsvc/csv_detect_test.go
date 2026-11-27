package importsvc

import (
	"testing"

	"yunshu/internal/model"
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

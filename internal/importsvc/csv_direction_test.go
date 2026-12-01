package importsvc

import (
	"database/sql"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	_ "modernc.org/sqlite"

	"yunshu/internal/store"
)

// TestCSVChineseDirection is the D7 regression: a detected WeChat/Alipay template maps
// direction to the 收/支 column, whose values are Chinese labels. Detection, mapping and
// drafting must agree end to end, exactly as the import wizard chains them.
func TestCSVChineseDirection(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "yunshu.db")
	s, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	imp := NewImporter(s)
	// commitAndVerify is the commit-level regression for the legacy account bug: the
	// detected template maps raw payment-method labels (零钱, 花呗, "/") to the account
	// column, but schema_v3 only accepts canonical acct_ ids, so the preview must never
	// carry a label into AccountID, and the raw label must survive in lineage.
	commitAndVerify := func(t *testing.T, p ImportPreview, wantLabels ...string) {
		t.Helper()
		if len(p.Drafts) == 0 {
			t.Fatal("no drafts to commit")
		}
		for _, d := range p.Drafts {
			if !strings.HasPrefix(d.Entry.AccountID, "acct_") || len(d.Entry.AccountID) <= len("acct_") {
				t.Fatalf("draft row %d carries non-canonical account %q", d.Row, d.Entry.AccountID)
			}
		}
		res, err := imp.CommitImport(p)
		if err != nil {
			t.Fatalf("CommitImport: %v", err)
		}
		if res.Imported != len(p.Drafts) || res.Duplicates != 0 {
			t.Fatalf("commit = %+v, want imported %d duplicates 0", res, len(p.Drafts))
		}
		replay, err := imp.CommitImport(p)
		if err != nil {
			t.Fatalf("replay CommitImport: %v", err)
		}
		if replay.Imported != 0 || replay.Duplicates != len(p.Drafts) {
			t.Fatalf("replay = %+v, want imported 0 duplicates %d", replay, len(p.Drafts))
		}
		entries, err := s.Entries()
		if err != nil {
			t.Fatal(err)
		}
		committed := map[string]bool{}
		for _, id := range res.EntryIDs {
			committed[id] = true
		}
		matched := 0
		for _, e := range entries {
			if !committed[e.EntryID] {
				continue
			}
			matched++
			if !strings.HasPrefix(e.AccountID, "acct_") || len(e.AccountID) <= len("acct_") {
				t.Fatalf("committed entry %s has non-canonical account %q", e.EntryID, e.AccountID)
			}
		}
		if matched != len(p.Drafts) {
			t.Fatalf("matched %d committed entries, want %d", matched, len(p.Drafts))
		}
		// Raw labels are preserved in lineage_records.raw_row (read through a second handle).
		db, err := sql.Open("sqlite", dbPath)
		if err != nil {
			t.Fatal(err)
		}
		defer db.Close()
		for _, label := range wantLabels {
			var n int
			if err := db.QueryRow(`SELECT count(*) FROM lineage_records WHERE source_id=? AND raw_row LIKE ?`, p.SourceID, "%"+label+"%").Scan(&n); err != nil {
				t.Fatal(err)
			}
			if n == 0 {
				t.Fatalf("lineage_records.raw_row lost raw label %q", label)
			}
		}
	}
	type draft struct {
		merchant, direction string
		minor               int64
	}
	preview := func(t *testing.T, raw, template, directionColumn string) ([]draft, []store.RowFailure, ImportPreview) {
		t.Helper()
		det := DetectCSVFormat(raw)
		if det.Template != template || det.SuggestedMapping.Direction != directionColumn {
			t.Fatalf("detected %q with direction column %q, want %q/%q", det.Template, det.SuggestedMapping.Direction, template, directionColumn)
		}
		imp.ConfigureMapping(det.SuggestedMapping)
		p, err := imp.PreviewCSV(det.CleanedCSV)
		if err != nil {
			t.Fatal(err)
		}
		report, err := imp.service.PreviewFailures(p.PreviewID)
		if err != nil {
			t.Fatal(err)
		}
		drafts := []draft{}
		for _, d := range p.Drafts {
			// Imported rows are drafts for review; a label never confirms anything.
			if d.Entry.Status != "pending" {
				t.Fatalf("imported row must stay pending: %+v", d.Entry)
			}
			drafts = append(drafts, draft{draftMerchant(d), d.Entry.Direction, d.Entry.AmountMinor})
		}
		return drafts, report, p
	}

	t.Run("wechat", func(t *testing.T) {
		raw := "微信支付账单明细,,,,,,,,,,\n" +
			"微信昵称：[云枢测试],,,,,,,,,,\n" +
			"起始时间：[2026-11-01 00:00:00] 终止时间：[2026-11-28 23:59:59],,,,,,,,,,\n" +
			"导出类型：[全部],,,,,,,,,,\n" +
			"导出时间：[2026-11-29 10:00:00],,,,,,,,,,\n" +
			",,,,,,,,,,\n" +
			"共6笔记录,,,,,,,,,,\n" +
			"收入：2笔 50.00元,,,,,,,,,,\n" +
			"支出：3笔 100.00元,,,,,,,,,,\n" +
			"中性交易：1笔 100.00元,,,,,,,,,,\n" +
			"注：,,,,,,,,,,\n" +
			"1. 充值/提现/理财通购买/零钱通存取/信用卡还款等交易，将计入中性交易,,,,,,,,,,\n" +
			"2. 本明细仅展示当前账单中的交易，不包括已删除的记录,,,,,,,,,,\n" +
			"3. 本明细仅供个人对账使用,,,,,,,,,,\n" +
			",,,,,,,,,,\n" +
			"----------------------微信支付账单明细列表--------------------,,,,,,,,,,\n" +
			"交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注\n" +
			"2026-11-28 12:30:00,商户消费,瑞幸咖啡,生椰拿铁,支出,¥19.00,零钱,支付成功,4200002026112801\t,M2026112801\t,/\n" +
			"2026-11-27 18:05:00,微信红包,张三,/,收入,¥20.00,/,已存入零钱,1000039501202611270001\t,10000395012026112700011\t,/\n" +
			"2026-11-26 09:10:00,零钱提现,招商银行(1234),/,/,¥100.00,招商银行(1234),提现已到账,1000050001202611260001\t,1000050001202611260001\t,服务费¥0.00\n" +
			"2026-11-25 20:00:00,转账,李四,/,支出,¥51.00,零钱,对方已收钱,1000050001202611250001\t,1000050001202611250001\t,/\n" +
			"2026-11-24 13:00:00,美团-退款,美团,美团订单,收入,¥30.00,招商银行(1234),已全额退款,4200002026112401\t,M2026112401\t,/\n" +
			"2026-11-20 12:00:00,商户消费,美团,美团订单,支出,¥30.00,招商银行(1234),已全额退款,4200002026112001\t,M2026112001\t,/\n"
		drafts, report, p := preview(t, raw, "wechat", "收/支")
		want := []draft{
			{"瑞幸咖啡", "expense", 1900},
			{"张三", "income", 2000},
			{"招商银行(1234)", "transfer", 10000}, // "/" is WeChat's neutral row: a withdrawal is not spend
			{"李四", "expense", 5100},
			{"美团", "income", 3000}, // WeChat books a refund as 收入; the pair below surfaces it
			{"美团", "expense", 3000},
		}
		if len(report) != 0 || !reflect.DeepEqual(drafts, want) {
			t.Fatalf("drafts = %+v failures = %+v", drafts, report)
		}
		pairs := imp.SuggestPairs(p.Drafts)
		if len(pairs) != 1 || pairs[0].Kind != "refund_pair" || pairs[0].Merchant != "美团" || pairs[0].AmountMinor != 3000 {
			t.Fatalf("pairs = %+v", pairs)
		}
		commitAndVerify(t, p, "零钱", "招商银行(1234)")
	})

	t.Run("alipay", func(t *testing.T) {
		raw := "------------------------------------------------------------------------------------\n" +
			"导出信息：\n" +
			"姓名：云枢测试\n" +
			"支付宝账户：a***@example.com\n" +
			"起始时间：[2026-11-01 00:00:00]    终止时间：[2026-11-28 23:59:59]\n" +
			"导出交易类型：[全部]\n" +
			"导出时间：[2026-11-29 10:00:00]\n" +
			"共4笔记录\n" +
			"收入：1笔 3000.00元\n" +
			"支出：1笔 32.00元\n" +
			"不计收支：2笔 1032.00元\n" +
			"\n" +
			"特别提示：\n" +
			"1.本回单内容可表明支付宝受理了此笔业务，不代表实际到账，实际到账请以收款方账户为准。\n" +
			"------------------------支付宝（中国）网络技术有限公司  电子客户回单------------------------\n" +
			"交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注,\n" +
			"2026-11-28 09:00:00,餐饮美食,星巴克,b***@example.com,美式咖啡,支出,32.00,花呗,交易成功,2026112822001400001\t,T2026112801\t,,\n" +
			"2026-11-27 10:00:00,转账红包,王五,c***@example.com,转账,收入,3000.00,余额,交易成功,2026112722001400002\t,,,\n" +
			"2026-11-26 15:00:00,信用借还,花呗,d***@example.com,花呗主动还款-2026年11月账单,不计收支,1000.00,招商银行储蓄卡(1234),还款成功,2026112622001400003\t,,,\n" +
			"2026-11-25 12:00:00,退款,星巴克,b***@example.com,退款-美式咖啡,不计收支,32.00,花呗,退款成功,2026112522001400004\t,T2026112501\t,,\n"
		drafts, report, p := preview(t, raw, "alipay", "收/支")
		want := []draft{
			{"星巴克", "expense", 3200},
			{"王五", "income", 300000},
			{"花呗", "transfer", 100000}, // 不计收支: a repayment moves money, it is not spend
			{"星巴克", "transfer", 3200},  // Alipay also books refunds as 不计收支; review reclassifies
		}
		if len(report) != 0 || !reflect.DeepEqual(drafts, want) {
			t.Fatalf("drafts = %+v failures = %+v", drafts, report)
		}
		commitAndVerify(t, p, "花呗", "余额", "招商银行储蓄卡(1234)")
	})

	// CMB credit card exports map 卡号末四位 to the account column; the bare digits are not
	// a canonical account id and must fall back to the default CSV account at commit.
	t.Run("cmb credit card", func(t *testing.T) {
		raw := "招商银行信用卡交易记录\n交易日,记账日,交易摘要,人民币金额,卡号末四位\n" +
			"2026-11-15,2026-11-16,滴滴出行,-45.50,8899\n" +
			"2026-11-16,2026-11-17,星巴克,-32.00,8899\n"
		_, report, p := preview(t, raw, "cmb", "")
		if len(report) != 0 || len(p.Drafts) != 2 {
			t.Fatalf("cmb drafts = %d failures = %+v", len(p.Drafts), report)
		}
		commitAndVerify(t, p, "8899")
	})

	// Bank templates map no direction column: the sign decides, and the draft stays pending
	// (spec/money-and-currency.md §2). Their behavior must not change with D7.
	t.Run("bank templates", func(t *testing.T) {
		icbc := "\ufeff中国工商银行借记卡账户历史明细\r\n" +
			"账号：6222020000001234\r\n" +
			"查询起止日期：2026-11-01 至 2026-11-28\r\n" +
			"交易日期,摘要,交易场所,交易国家或地区,钞/汇,交易金额(收入),交易金额(支出),交易币种,记账金额(收入),记账金额(支出),记账币种,余额,对方户名\r\n" +
			"2026-11-18,消费,星巴克上海店,CHN,钞,,38.00,CNY,,38.00,CNY,10240.00,星巴克\r\n"
		if drafts, report, _ := preview(t, icbc, "icbc", ""); len(report) != 0 || !reflect.DeepEqual(drafts, []draft{{"星巴克", "expense", 3800}}) {
			t.Fatalf("icbc drafts = %+v failures = %+v", drafts, report)
		}
		// A signed amount with no direction column only drafts a refund (§6 #1): never confirmed.
		icbcSigned := "交易日期,摘要,交易场所,记账金额,记账币种,余额,对方户名\n2026-11-19,消费,盒马,-89.00,CNY,9000.00,盒马鲜生\n"
		if drafts, report, _ := preview(t, icbcSigned, "icbc", ""); len(report) != 0 || !reflect.DeepEqual(drafts, []draft{{"盒马鲜生", "refund", 8900}}) {
			t.Fatalf("icbc signed drafts = %+v failures = %+v", drafts, report)
		}
		// CCB and BOC map currency to 币别/币种 = 人民币, which drafting rejects (ISO 4217 only).
		// That is a separate, documented follow-up; direction is never the failing field.
		for _, c := range []struct{ template, raw string }{
			{"ccb", "中国建设银行个人活期账户交易明细\n卡号：6217000011112222\n序号,摘要,币别,钞汇,交易日期,交易金额,账户余额,交易地点/附言,对方账号与户名\n1,POS消费,人民币,钞,2026-11-20,-128.00,8872.00,美团外卖,美团支付\n"},
			{"boc", "中国银行交易流水明细\n账户：6216610000009999\n交易日期,交易时间,业务摘要,币种,钞/汇,收入金额,支出金额,余额,交易渠道/场所,附言,对方账户名称,对方账号\n2026-11-22,14:20:00,网上快捷支付,人民币,钞,,66.00,5400.00,手机银行,图书购买,京东商城,jd_acct\n"},
		} {
			drafts, report, _ := preview(t, c.raw, c.template, "")
			if len(drafts) != 0 || len(report) != 1 || report[0].Field != "currency" || report[0].Code != "YUNSHU_INVALID_MAPPING" {
				t.Fatalf("%s drafts = %+v failures = %+v", c.template, drafts, report)
			}
		}
	})
}

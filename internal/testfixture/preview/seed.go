package previewfixture

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"sort"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/desktop"
	"yunshu/internal/model"
	"yunshu/internal/planning"
	"yunshu/internal/store"
	"yunshu/internal/testfixture"
)

const demoAgentVaultPassphrase = "yunshu-demo-sandbox-vault-2026"

const demoSamplePDFBytes = "%PDF-1.4\n1 0 obj\n<<\n/Type /Catalog\n>>\nendobj\ntrailer\n<<\n/Root 1 0 R\n>>\n"

// buildDemoReceiptPNG renders a crisp 360x480 visual order receipt PNG in pure Go
// so the isolated demo preview vault serves a genuine receipt thumbnail rather than
// a blank placeholder box.
func buildDemoReceiptPNG() ([]byte, error) {
	const w, h = 360, 480
	img := image.NewRGBA(image.Rect(0, 0, w, h))

	fillRect := func(x0, y0, x1, y1 int, c color.RGBA) {
		draw.Draw(img, image.Rect(x0, y0, x1, y1), image.NewUniform(c), image.Point{}, draw.Src)
	}
	fillCircle := func(cx, cy, r int, c color.RGBA) {
		r2 := r * r
		for y := cy - r; y <= cy+r; y++ {
			if y < 0 || y >= h {
				continue
			}
			dy := y - cy
			for x := cx - r; x <= cx+r; x++ {
				if x < 0 || x >= w {
					continue
				}
				dx := x - cx
				if dx*dx+dy*dy <= r2 {
					img.SetRGBA(x, y, c)
				}
			}
		}
	}
	drawRing := func(cx, cy, rOuter, rInner int, c color.RGBA) {
		o2, i2 := rOuter*rOuter, rInner*rInner
		for y := cy - rOuter; y <= cy+rOuter; y++ {
			if y < 0 || y >= h {
				continue
			}
			dy := y - cy
			for x := cx - rOuter; x <= cx+rOuter; x++ {
				if x < 0 || x >= w {
					continue
				}
				dx := x - cx
				d2 := dx*dx + dy*dy
				if d2 <= o2 && d2 >= i2 {
					img.SetRGBA(x, y, c)
				}
			}
		}
	}

	// Warm porcelain backdrop + soft elevated receipt paper card.
	backdrop := color.RGBA{244, 241, 235, 255}
	shadow := color.RGBA{222, 217, 209, 255}
	paper := color.RGBA{255, 254, 251, 255}
	border := color.RGBA{230, 224, 216, 255}
	fillRect(0, 0, w, h, backdrop)
	fillRect(24, 22, 342, 464, shadow)
	fillRect(19, 17, 341, 461, border)
	fillRect(20, 18, 340, 460, paper)

	// Taobao signature coral-orange gradient header banner.
	for y := 18; y < 108; y++ {
		t := y - 18
		r := uint8(255 - (19*t)/90)
		g := uint8(108 - (36*t)/90)
		b := uint8(42 - (16*t)/90)
		fillRect(20, y, 340, y+1, color.RGBA{r, g, b, 255})
	}

	// Brand emblem tile on header left (warm ivory square + coral shopping-bag glyph).
	ivory := color.RGBA{255, 250, 245, 255}
	coral := color.RGBA{238, 78, 28, 255}
	fillRect(38, 38, 84, 84, ivory)
	drawRing(61, 52, 9, 6, coral)
	fillRect(48, 53, 74, 75, coral)
	fillRect(54, 59, 68, 63, ivory)
	fillRect(59, 59, 63, 71, ivory)

	// Header title & subtitle bars + top-right paid pill.
	fillRect(98, 45, 214, 57, color.RGBA{255, 255, 255, 255})
	fillRect(98, 65, 178, 73, color.RGBA{255, 222, 206, 255})
	fillRect(256, 44, 322, 68, color.RGBA{255, 240, 232, 255})
	fillRect(268, 53, 310, 59, coral)

	// Order metadata strip.
	inkStrong := color.RGBA{41, 44, 52, 255}
	inkMuted := color.RGBA{160, 156, 148, 255}
	hairline := color.RGBA{235, 230, 223, 255}
	fillRect(38, 124, 156, 134, inkStrong)
	fillRect(236, 126, 322, 133, inkMuted)
	fillRect(38, 142, 204, 148, inkMuted)
	fillRect(38, 160, 322, 162, hairline)

	// Three structured receipt line items with tinted thumbnails and right-aligned amounts.
	itemTints := []color.RGBA{
		{254, 235, 222, 255},
		{226, 240, 252, 255},
		{231, 246, 235, 255},
	}
	itemAccents := []color.RGBA{
		{238, 102, 48, 255},
		{56, 132, 214, 255},
		{46, 160, 96, 255},
	}
	itemWidths := []int{124, 106, 136}
	priceWidths := []int{52, 44, 48}
	for i := 0; i < 3; i++ {
		ry := 176 + i*44
		fillRect(38, ry, 70, ry+32, itemTints[i])
		fillRect(46, ry+8, 62, ry+24, itemAccents[i])
		fillRect(82, ry+5, 82+itemWidths[i], ry+14, inkStrong)
		fillRect(82, ry+20, 82+itemWidths[i]-28, ry+26, inkMuted)
		fillRect(322-priceWidths[i], ry+10, 322, ry+19, inkStrong)
	}

	// Perforated ticket divider + side semicircular notches.
	for x := 38; x < 322; x += 14 {
		end := x + 8
		if end > 322 {
			end = 322
		}
		fillRect(x, 314, end, 316, color.RGBA{214, 208, 198, 255})
	}
	fillCircle(20, 315, 9, backdrop)
	fillCircle(340, 315, 9, backdrop)

	// Highlighted total payment summary strip.
	fillRect(38, 334, 322, 386, color.RGBA{255, 244, 236, 255})
	fillRect(54, 350, 128, 360, inkMuted)
	fillRect(54, 366, 108, 372, color.RGBA{196, 186, 176, 255})
	fillRect(216, 350, 306, 368, coral)

	// Barcode stripes on bottom-left.
	barcodePattern := []int{3, 1, 2, 4, 1, 2, 1, 3, 2, 1, 4, 2, 1, 2, 3, 1, 2, 2, 4, 1, 2, 3}
	bx := 42
	for i, widthPx := range barcodePattern {
		if bx+widthPx > 224 {
			break
		}
		if i%2 == 0 {
			fillRect(bx, 408, bx+widthPx, 440, color.RGBA{64, 68, 78, 255})
		}
		bx += widthPx + 2
	}

	// Verified emerald receipt seal with crisp checkmark on bottom-right.
	emerald := color.RGBA{22, 163, 74, 255}
	emeraldTint := color.RGBA{234, 250, 240, 255}
	fillCircle(292, 424, 22, emeraldTint)
	drawRing(292, 424, 22, 18, emerald)
	for step := 0; step <= 8; step++ {
		fillRect(281+step, 423+step, 284+step, 426+step, emerald)
	}
	for step := 0; step <= 14; step++ {
		fillRect(289+step, 431-step, 292+step, 434-step, emerald)
	}

	// Serrated receipt bottom edge.
	for x := 28; x < 332; x += 16 {
		fillCircle(x, 460, 5, backdrop)
	}

	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func SeedAttachments(st *store.Store) (receiptLinkID, invoiceLinkID string, err error) {
	ctx := context.Background()
	actor := store.AuditActor{
		ActorID:    "local-user",
		ActorType:  "user",
		Entrypoint: "webview",
	}
	pngBytes, err := buildDemoReceiptPNG()
	if err != nil {
		return "", "", fmt.Errorf("build demo receipt png: %w", err)
	}
	receipt, err := st.AttachFile(ctx, store.AttachFileInput{
		EntityType:   "entry",
		EntityID:     "led_demo_0460",
		Role:         "receipt",
		Caption:      "双十一订单截图",
		SortOrder:    0,
		OrigFilename: "taobao-order-receipt.png",
		MimeType:     "image/png",
		Data:         pngBytes,
		Actor:        actor,
	})
	if err != nil {
		return "", "", fmt.Errorf("seed demo receipt attachment: %w", err)
	}
	invoice, err := st.AttachFile(ctx, store.AttachFileInput{
		EntityType:   "entry",
		EntityID:     "led_demo_0460",
		Role:         "invoice",
		Caption:      "增值税电子普通发票",
		SortOrder:    1,
		OrigFilename: "electronic-invoice-20261127.pdf",
		MimeType:     "application/pdf",
		Data:         []byte(demoSamplePDFBytes),
		Actor:        actor,
	})
	if err != nil {
		return "", "", fmt.Errorf("seed demo invoice attachment: %w", err)
	}
	warranty := "2027-11-27"
	if _, err := st.UpsertEntityMemo(ctx, store.EntityMemoInput{
		EntityType:    "entry",
		EntityID:      "led_demo_0460",
		Tags:          []string{"双十一", "家用电器", "可质保"},
		OrderNo:       "TB2026112700891",
		WarrantyUntil: &warranty,
		Companion:     "家人",
		Location:      "上海",
		ExternalURL:   "https://www.taobao.com",
		MemoMarkdown:  "含一年官方延保凭证，保留电子发票以备售后。",
		Actor:         actor,
	}); err != nil {
		return "", "", fmt.Errorf("seed demo entity memo: %w", err)
	}
	return receipt.LinkID, invoice.LinkID, nil
}

type demoAgentAuditSeed struct {
	dayOffset   int
	hour        int
	minute      int
	useFeishu   bool
	action      string
	permission  string
	resourceRef string
	summary     string
}

func SeedAgentSandbox(st *store.Store, vaultDir string, asOf time.Time) error {
	base := asOf.In(model.Shanghai)
	today := time.Date(base.Year(), base.Month(), base.Day(), 0, 0, 0, 0, model.Shanghai)

	if _, err := agentauth.InitializeVault(vaultDir, demoAgentVaultPassphrase, agentauth.AgentAccessPolicy{
		RequireMCPKey: true,
		RequireCLIKey: false,
		KillSwitch:    false,
	}, today.AddDate(0, 0, -20).Add(10*time.Hour)); err != nil {
		return fmt.Errorf("seed demo agent vault: %w", err)
	}

	feishuKey, err := agentauth.CreateKey(vaultDir, demoAgentVaultPassphrase, agentauth.CreateKeyRequest{
		Name:            "飞书 · DeepSeek 记账助手 (dsh)",
		Channel:         agentauth.ChannelCLI,
		Scopes:          []string{agentauth.ScopeRead, agentauth.ScopeDraft},
		AllowedCommands: []string{"ledger.add", "ledger.list", "ledger.attach"},
		AllowSensitive:  false,
		AllowRender:     false,
	}, today.AddDate(0, 0, -18).Add(11*time.Hour+15*time.Minute))
	if err != nil {
		return fmt.Errorf("seed demo feishu agent key: %w", err)
	}

	claudeKey, err := agentauth.CreateKey(vaultDir, demoAgentVaultPassphrase, agentauth.CreateKeyRequest{
		Name:           "Claude Desktop · 财务分析 MCP",
		Channel:        agentauth.ChannelMCP,
		Scopes:         []string{agentauth.ScopeRead, agentauth.ScopeDraft},
		AllowedTools:   []string{"yunshu.ledger.query", "yunshu.cashflow.summary", "yunshu.subscription.inspect", "yunshu.budget.analyze"},
		AllowSensitive: false,
		AllowRender:    true,
	}, today.AddDate(0, 0, -16).Add(15*time.Hour+30*time.Minute))
	if err != nil {
		return fmt.Errorf("seed demo claude agent key: %w", err)
	}

	// Organic 14-day write cadence across day offsets -13..0 (peak = 6, min = 0, total = 41 writes).
	dailyWriteCounts := []int{2, 0, 3, 1, 4, 2, 5, 1, 3, 6, 2, 4, 3, 5}
	writeTemplates := []string{
		"飞书发票抽取 · 星巴克 ¥42.00（待审草稿）",
		"飞书消息抽取 · 地铁通勤 ¥6.00（待审草稿）",
		"飞书群账单 · 盒马鲜生 ¥128.50（待审草稿）",
		"飞书截图识别 · 滴滴出行 ¥36.80（待审草稿）",
		"飞书消息抽取 · 瑞幸咖啡 ¥19.90（待审草稿）",
		"飞书机器人 · 美团外卖 ¥58.00（待审草稿）",
		"飞书报销单 · 山姆会员店 ¥318.00（待审草稿）",
		"飞书发票抽取 · 全家便利店 ¥24.50（待审草稿）",
		"飞书群消息 · 京东超市 ¥169.00（待审草稿）",
		"飞书票据识别 · 喜茶 ¥29.00（待审草稿）",
		"飞书自动记账 · Apple iCloud+ ¥68.00（待审草稿）",
		"飞书发票抽取 · 太平洋咖啡 ¥38.00（待审草稿）",
		"飞书消息识别 · 顺丰同城急送 ¥26.00（待审草稿）",
		"飞书票据抽取 · 霸王茶姬 ¥22.00（待审草稿）",
		"飞书群账单 · 叮咚买菜 ¥86.40（待审草稿）",
		"飞书截图识别 · 高德打车 ¥44.20（待审草稿）",
		"飞书消息抽取 · 麦当劳 ¥46.50（待审草稿）",
		"飞书报销单 · 优衣库 ¥299.00（待审草稿）",
		"飞书发票抽取 · 网易严选 ¥139.00（待审草稿）",
		"飞书消息识别 · 菜鸟驿站 ¥12.00（待审草稿）",
		"飞书自动记账 · 中石化加油 ¥360.00（待审草稿）",
		"飞书票据抽取 · 好利来 ¥54.00（待审草稿）",
		"飞书群消息 · 永辉超市 ¥112.80（待审草稿）",
		"飞书截图识别 · 奈雪的茶 ¥31.00（待审草稿）",
	}

	events := make([]demoAgentAuditSeed, 0, 64)
	writeSeq := 0
	for i, writes := range dailyWriteCounts {
		dayOffset := -13 + i
		for w := 0; w < writes; w++ {
			writeSeq++
			hour := 9 + (w*2)%12
			minute := (12 + i*7 + w*11) % 60
			events = append(events, demoAgentAuditSeed{
				dayOffset:   dayOffset,
				hour:        hour,
				minute:      minute,
				useFeishu:   true,
				action:      app.ActionEntryRecord,
				permission:  "D",
				resourceRef: fmt.Sprintf("led_demo_ag_%02d", writeSeq),
				summary:     writeTemplates[(writeSeq-1)%len(writeTemplates)],
			})
		}
	}

	// Companion attachment archives and Claude Desktop MCP read/analysis queries across the 14-day window.
	events = append(events,
		demoAgentAuditSeed{-12, 14, 10, false, "ledger.query", "R", "ledger_2026_11", "查询近 30 日餐饮与通勤支出明细"},
		demoAgentAuditSeed{-11, 12, 36, true, "attachment.attach", "D", "att_demo_ag_02", "归档飞书电子小票至本地凭证库（已清 EXIF）"},
		demoAgentAuditSeed{-10, 19, 5, false, "subscription.inspect", "R", "sub_demo_icloud", "核对本月待续费订阅与周期账单"},
		demoAgentAuditSeed{-9, 20, 15, false, "budget.analyze", "R", "bud_demo_dining", "分析餐饮与咖啡月度预算消耗节奏"},
		demoAgentAuditSeed{-7, 17, 41, true, "attachment.attach", "D", "att_demo_ag_05", "抓取归档山姆电子发票原图"},
		demoAgentAuditSeed{-6, 11, 20, false, "cashflow.summary", "R", "cashflow_2026_11", "汇总本月现金流瀑布与自由结余"},
		demoAgentAuditSeed{-5, 21, 15, false, "ledger.query", "R", "ledger_pending", "检查待人工复核队列与缺凭证记录"},
		demoAgentAuditSeed{-4, 20, 40, false, "balance.snapshot", "R", "acc_demo_cmb", "读取多账户实时余额与净值结构"},
		demoAgentAuditSeed{-3, 14, 26, true, "attachment.attach", "D", "att_demo_ag_09", "归档飞书聊天小票截图（SHA-256 校验通过）"},
		demoAgentAuditSeed{-2, 10, 30, false, "budget.analyze", "R", "bud_demo_overall", "生成近 7 日预算偏差与异常消费摘要"},
		demoAgentAuditSeed{-1, 16, 20, false, "subscription.inspect", "R", "sub_demo_apple", "对比近两期固定订阅扣款波动"},
		demoAgentAuditSeed{0, 14, 30, false, "cashflow.summary", "R", "cashflow_mtd", "实时汇总本月已确认支出与储蓄率"},
	)

	sort.SliceStable(events, func(i, j int) bool {
		if events[i].dayOffset != events[j].dayOffset {
			return events[i].dayOffset < events[j].dayOffset
		}
		if events[i].hour != events[j].hour {
			return events[i].hour < events[j].hour
		}
		return events[i].minute < events[j].minute
	})

	ctx := context.Background()
	return st.WithTx(ctx, func(tx *sql.Tx) error {
		w := app.SQLAuditWriter{}
		hashOf := func(tag string) string {
			sum := sha256.Sum256([]byte(tag))
			return "sha256:" + hex.EncodeToString(sum[:])
		}
		vaultLifecycle := []app.AuditRecord{
			{
				ActorID:        "local-user",
				ActorType:      "user",
				Entrypoint:     "webview",
				Action:         desktop.AuditActionAgentAuthInit,
				PermissionUsed: "C",
				ResourceRefs:   []string{"agent_vault"},
				EvidenceRefs:   []string{"初始化演示沙盒加密保险箱"},
				AfterHash:      hashOf("demo-vault-init"),
				OccurredAt:     today.AddDate(0, 0, -20).Add(10 * time.Hour).Format(time.RFC3339),
			},
			{
				ActorID:        "local-user",
				ActorType:      "user",
				Entrypoint:     "webview",
				Action:         desktop.AuditActionAgentAuthKeyCreate,
				PermissionUsed: "C",
				ResourceRefs:   []string{"agent_key:" + feishuKey.Key.KeyID},
				EvidenceRefs:   []string{"签发飞书 · DeepSeek 记账助手 (dsh) 密钥"},
				AfterHash:      hashOf("demo-key-feishu"),
				OccurredAt:     today.AddDate(0, 0, -18).Add(11*time.Hour + 15*time.Minute).Format(time.RFC3339),
			},
			{
				ActorID:        "local-user",
				ActorType:      "user",
				Entrypoint:     "webview",
				Action:         desktop.AuditActionAgentAuthKeyCreate,
				PermissionUsed: "C",
				ResourceRefs:   []string{"agent_key:" + claudeKey.Key.KeyID},
				EvidenceRefs:   []string{"签发 Claude Desktop · 财务分析 MCP 密钥"},
				AfterHash:      hashOf("demo-key-claude"),
				OccurredAt:     today.AddDate(0, 0, -16).Add(15*time.Hour + 30*time.Minute).Format(time.RFC3339),
			},
		}
		for _, rec := range vaultLifecycle {
			if _, err := w.Append(ctx, tx, rec); err != nil {
				return err
			}
		}

		for i, ev := range events {
			actorID := claudeKey.Key.KeyID
			entrypoint := "mcp"
			if ev.useFeishu {
				actorID = feishuKey.Key.KeyID
				entrypoint = "cli"
			}
			ts := today.AddDate(0, 0, ev.dayOffset).Add(time.Duration(ev.hour)*time.Hour + time.Duration(ev.minute)*time.Minute)
			if _, err := w.Append(ctx, tx, app.AuditRecord{
				ActorID:        actorID,
				ActorType:      "agent",
				Entrypoint:     entrypoint,
				Action:         ev.action,
				PermissionUsed: ev.permission,
				ResourceRefs:   []string{ev.resourceRef},
				EvidenceRefs:   []string{ev.summary},
				AfterHash:      hashOf(fmt.Sprintf("demo-agent-event-%02d-%s", i, ev.resourceRef)),
				OccurredAt:     ts.Format(time.RFC3339),
			}); err != nil {
				return err
			}
		}
		return nil
	})
}

// SeedPlanning writes the reference goals and asset valuations into the isolated store.
func SeedPlanning(st *store.Store) error {
	var p struct {
		Goals  []planning.Goal
		Assets []planning.AssetValuation
	}
	if err := json.Unmarshal(testfixture.PlanJSON(), &p); err != nil {
		return err
	}
	return st.WithTx(context.Background(), func(tx *sql.Tx) error {
		for _, g := range p.Goals {
			if _, err := tx.Exec(`INSERT INTO goals(goal_id,name,currency,target_date,funds_needed_by,target_amount_minor,priority_rank,status) VALUES(?,?,?,?,?,?,?,'active')`, g.GoalID, g.Name, g.Currency, g.TargetDate, g.FundsNeededBy, g.Progress.NeedMinor, g.PriorityRank); err != nil {
				return err
			}
		}
		for _, a := range p.Assets {
			if _, err := tx.Exec(`INSERT INTO assets(asset_id,name,asset_type,account_id,asset_class,market_value_minor,currency,valuation_status,valuation_at) VALUES(?,?,'other','acct_cmb_debit',?,?,?,?,?)`, a.AssetID, a.Name, a.AssetClass, a.MarketValueMinor, "CNY", a.ValuationStatus, a.ValuationAt); err != nil {
				return err
			}
		}
		return nil
	})
}

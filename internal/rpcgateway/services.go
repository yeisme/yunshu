package rpcgateway

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"runtime"
	"sort"
	"strings"
	"time"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/desktop"
	"yunshu/internal/ledger"
	"yunshu/internal/model"
	"yunshu/internal/profiles"
	"yunshu/internal/store"
)

// serviceRoutes maps Service.Method -> target ("r:AppMethod", "w:AppMethod", or "DesktopMethod").
// Services in desktopFallbackServices also resolve Service.<Method> -> desktop.Service.<Method> directly.
var serviceRoutes = map[string]map[string]string{
	"Ledger":        {"CreateEntry": "w:RecordEntry", "CreateEntryConfirmed": "w:RecordAndConfirmEntry", "UpdateEntry": "w:EditEntry", "VoidEntry": "w:VoidEntry", "ConfirmEntries": "w:ConfirmEntries"},
	"Categories":    {"MonthlySummaryFast": "CategoriesMonthlySummaryFast", "ListCategories": "r:ListCategories", "GetCategory": "r:GetCategory", "CreateCategory": "w:CreateCategory", "UpdateCategory": "w:UpdateCategory", "ArchiveCategory": "w:ArchiveCategory", "RestoreCategory": "w:RestoreCategory", "MergeCategory": "w:MergeCategory", "ReorderCategories": "w:ReorderCategories"},
	"Category":      {"List": "r:ListCategories", "Get": "r:GetCategory", "Create": "w:CreateCategory", "Update": "w:UpdateCategory", "Archive": "w:ArchiveCategory", "Restore": "w:RestoreCategory", "Merge": "w:MergeCategory", "Reorder": "w:ReorderCategories"},
	"Subscriptions": {"ListSubscriptions": "r:ListSubscriptions", "GetSubscription": "r:GetSubscription", "CreateSubscription": "w:CreateSubscription", "UpdateSubscription": "w:EditSubscription", "PauseSubscription": "w:PauseSubscription", "CancelSubscription": "w:CancelSubscription", "ForecastFast": "SubscriptionsForecastFast"},
	"Goals":         {"ListGoals": "r:ListGoals", "GetGoal": "r:GetGoal", "CreateGoal": "w:CreateGoal", "UpdateGoal": "w:EditGoal", "ArchiveGoal": "w:ArchiveGoal"},
	"Accounts":      {"ListAccounts": "r:ListAccounts", "GetAccount": "r:GetAccount", "CreateAccount": "w:CreateAccount", "UpdateAccount": "w:EditAccount", "DisableAccount": "w:DisableAccount"},
	"Rules":         {"ListRules": "r:ListClassificationRules", "PreviewRule": "r:PreviewClassificationRule", "CreateRule": "w:CreateClassificationRule", "UpdateRule": "w:UpdateClassificationRule", "ApplyRule": "w:ApplyClassificationRule"},
	"FX":            {"ListSnapshots": "ListFXSnapshots", "RecordSnapshot": "RecordFXSnapshot", "ListDefaultRates": "ListDefaultFXRates", "UpsertDefaultRate": "UpsertDefaultFXRate", "SetDefaultRateEnabled": "SetDefaultFXRateEnabled"},
	"Attachments":   {"Attach": "AttachAttachment", "List": "ListAttachments", "ListEntitySummaries": "ListEntityAttachmentSummaries", "ReadDataURL": "ReadAttachmentDataURL", "Remove": "RemoveAttachment", "GetMemo": "GetEntityMemo", "UpsertMemo": "UpsertEntityMemo", "SearchMemos": "SearchEntityMemos"},
	"Appearance":    {"Get": "GetEntityAppearance", "List": "ListEntityAppearances", "Upsert": "UpsertEntityAppearance"},
	"AgentAuth":     {"Status": "AgentAuthStatus", "InitializeVault": "InitializeAgentVault", "UpdatePolicy": "UpdateAgentPolicy", "CreateKey": "CreateAgentKey", "SetKeyEnabled": "SetAgentKeyEnabled", "RotateKey": "RotateAgentKey", "RevokeKey": "RevokeAgentKey", "ListPendingConfirmations": "ListPendingAgentConfirmations", "RejectPendingConfirmation": "RejectPendingAgentConfirmation", "ApprovePendingConfirmation": "ApprovePendingAgentConfirmation", "ApproveLedgerEntry": "ApproveLedgerEntryDirect"},
	"AgentRuntime": {
		"Workspace":          "AgentWorkspace",
		"ListProviders":      "AgentListProviders",
		"SaveProvider":       "AgentSaveProvider",
		"DeleteProvider":     "AgentDeleteProvider",
		"TestProvider":       "AgentTestProvider",
		"ListProviderModels": "AgentListProviderModels",
		"ListSessions":       "AgentListSessions",
		"CreateSession":      "AgentCreateSession",
		"RenameSession":      "AgentRenameSession",
		"ArchiveSession":     "AgentArchiveSession",
		"GetSession":         "AgentGetSession",
		"StartRun":           "AgentStartRun",
		"GetRun":             "AgentGetRun",
		"PollRunEvents":      "AgentPollRunEvents",
		"CancelRun":          "AgentCancelRun",
		"RetryRun":           "AgentRetryRun",
		"ListArtifacts":      "AgentListArtifacts",
		"UpdateArtifact":     "AgentUpdateArtifact",
		"DeleteArtifact":     "AgentDeleteArtifact",
		"ListMemories":       "AgentListMemories",
		"UpsertMemory":       "AgentUpsertMemory",
		"DeleteMemory":       "AgentDeleteMemory",
	},
	"SyncProxy":   {"Config": "GetSyncProxyConfig", "UpdateSettings": "UpdateSyncProxySettings", "SaveProfile": "SaveSyncProxyProfile", "DeleteProfile": "DeleteSyncProxyProfile", "TestConnection": "TestSyncProxy", "PingAllProfiles": "PingAllProxyProfiles"},
	"SyncHost":    {"Status": "SyncHostStatus", "Start": "SyncHostStart", "Stop": "SyncHostStop", "SetPassword": "SyncHostSetPassword", "PairingInfo": "SyncHostPairingInfo", "ListDevices": "SyncHostListDevices", "RevokeDevice": "SyncHostRevokeDevice", "SetWebEnabled": "SyncHostSetWebEnabled"},
	"Sync":        {"Status": "SyncStatus", "ProbeHub": "SyncProbeHub", "ParsePairingURI": "SyncParsePairingURI", "Pair": "SyncPair", "PushPull": "SyncPushPull", "Disconnect": "SyncDisconnect", "ListDevices": "SyncListDevices", "RevokeDevice": "SyncRevokeDevice", "ListConflicts": "SyncListConflicts", "AcceptConflict": "SyncAcceptConflict", "OverrideConflict": "SyncOverrideConflict"},
	"Widgets":     {"GetSnapshot": "WidgetsGetSnapshot", "RefreshSnapshot": "WidgetsRefreshSnapshot", "GetPrefs": "WidgetsGetPrefs", "UpdatePrefs": "WidgetsUpdatePrefs", "ScanQRCode": "WidgetsScanQRCode"},
	"Audit":       {"ListEvents": "r:ListAuditEventsFiltered", "VerifyChain": "VerifyAuditChain"},
	"Diagnostics": {"GetStatus": "DiagnosticsStatus", "ExportBundle": "ExportDiagnostics"},
	"Planner":     {"Goals": "GoalsScreen", "Simulate": "SimulateGoal", "Coordinate": "CoordinateGoals", "PreviewShockRunway": "ShockRunway"},
	"PlannerEnvelope": {
		"Goals": "GoalsEnvelope", "Simulate": "SimulateEnvelope", "Coordinate": "CoordinateEnvelope", "PreviewShockRunway": "ShockRunwayEnvelope",
	},
	"BalanceSheet":         {"Snapshot": "BalanceSheetSnapshot", "RecordValuation": "RecordBalanceSheetValuation"},
	"BalanceSheetEnvelope": {"Snapshot": "BalanceSheetSnapshotEnvelope"},
}

var desktopFallbackServices = map[string]bool{
	"Ledger": true, "Subscriptions": true, "Accounts": true, "Transfers": true,
	"Cashflow": true, "Investments": true, "Tags": true, "FX": true,
	"Attachments": true, "Appearance": true, "AgentAuth": true, "AgentRuntime": true,
	"Budgets": true, "Tasks": true, "Planner": true, "BalanceSheet": true,
	"SyncProxy": true, "Diagnostics": true, "Store": true,
}

func isLedgerReadMethod(name string) bool {
	switch name {
	case "Today", "Entries", "MonthSpend", "Compare", "DailyExpense", "WeeklyExpense", "MonthlyTrend", "CategoryBreakdown", "PendingQueue":
		return true
	}
	return false
}

// WorkspaceInfo matches the frontend/preview Workspace.Info payload.
type WorkspaceInfo struct {
	Dataset   string              `json:"dataset"`
	Datasets  []model.DatasetInfo `json:"datasets"`
	AsOf      string              `json:"as_of"`
	Timezone  string              `json:"timezone"`
	GoVersion string              `json:"go_version"`
	Platform  string              `json:"platform"`
}

// PersonalBrief matches Workspace.PersonalBrief payload.
type PersonalBrief struct {
	Workspace      WorkspaceInfo     `json:"workspace"`
	Today          model.TodayScreen `json:"today"`
	ConfirmedSpend model.MtdExpense  `json:"confirmed_spend"`
	PendingCount   int               `json:"pending_count"`
	TopAttention   []string          `json:"top_attention"`
	Warnings       []string          `json:"warnings"`
	Refs           []string          `json:"refs"`
	Formula        string            `json:"formula"`
	DataScope      string            `json:"data_scope"`
}

type gatewayProfiles struct{ g *Gateway }

func (p gatewayProfiles) manager() *profiles.Manager {
	return profiles.NewManager(p.g.provider.ProfilesDir(), p.g.provider.DefaultDBPath(), p.g.provider.Clock())
}

func (p gatewayProfiles) ListProfiles() (profiles.ProfilesState, error) {
	return p.manager().List()
}

func (p gatewayProfiles) CreateProfile(name, icon string) (profiles.ProfileRecord, error) {
	return p.manager().Create(name, icon)
}

func (p gatewayProfiles) RenameProfile(profileID, name, icon string) (profiles.ProfileRecord, error) {
	return p.manager().Rename(profileID, name, icon)
}

func (p gatewayProfiles) ArchiveProfile(profileID string) (profiles.ProfileRecord, error) {
	return p.manager().Archive(profileID)
}

func (p gatewayProfiles) UpdateProfileSharing(id, shareMode, shareRole string) (profiles.ProfileRecord, error) {
	rec, err := p.manager().UpdateProfileSharing(id, shareMode, shareRole)
	if err != nil {
		return profiles.ProfileRecord{}, app.MapError(err)
	}
	return rec, nil
}

func (p gatewayProfiles) SwitchProfile(profileID string) (profiles.ProfileRecord, error) {
	return p.manager().SetActiveWith(profileID, func(rec profiles.ProfileRecord) error {
		if err := p.g.provider.ValidateDBPath(rec.DBPath); err != nil {
			return err
		}
		return p.g.provider.SwitchStore(rec.DBPath)
	})
}

type gatewayStore struct{ g *Gateway }

func (ps gatewayStore) ListBackups() ([]desktop.StoreBackupRecord, error) {
	st, err := ps.g.provider.Store()
	if err != nil || st == nil {
		return []desktop.StoreBackupRecord{}, nil
	}
	entries, err := store.ListBackups(st.Path())
	if err != nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
	out := make([]desktop.StoreBackupRecord, 0, len(entries))
	for _, entry := range entries {
		rowCounts := entry.RowCounts
		if rowCounts == nil {
			rowCounts = map[string]int64{}
		}
		out = append(out, desktop.StoreBackupRecord{
			File:          entry.File,
			Path:          entry.Path,
			CreatedAt:     entry.CreatedAt.In(model.Shanghai).Format(time.RFC3339),
			Bytes:         entry.Bytes,
			SchemaVersion: entry.SchemaVersion,
			SHA256:        entry.SHA256,
			AppVersion:    entry.AppVersion,
			Kind:          entry.Kind,
			RowCounts:     rowCounts,
			DomainCounts:  maps.Clone(entry.DomainCounts),
			AuditHeadHash: entry.AuditHeadHash,
		})
	}
	return out, nil
}

type gatewayAttachments struct{ g *Gateway }

func (pa gatewayAttachments) readApp() (*app.App, error) {
	st, err := pa.g.provider.Store()
	if err != nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
	if st == nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, "SQLite 账本尚未就绪")
	}
	return app.New(st, app.WithClock(pa.g.provider.Clock())), nil
}

func (pa gatewayAttachments) List(entityType, entityID string) ([]app.AttachmentItem, error) {
	a, err := pa.readApp()
	if err != nil {
		return nil, err
	}
	return a.ListAttachments(context.Background(), entityType, entityID)
}

func (pa gatewayAttachments) ListEntitySummaries(entityType string) (map[string]store.EntityAttachmentSummary, error) {
	st, err := pa.g.provider.Store()
	if err != nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
	if st == nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, "SQLite 账本尚未就绪")
	}
	summaries, err := st.ListEntityAttachmentSummaries(context.Background(), entityType)
	if err != nil {
		if errors.Is(err, store.ErrAttachmentInvalid) {
			return nil, app.NewError(model.CodeInvalidArgument, false, err.Error())
		}
		return nil, app.MapError(err)
	}
	if summaries == nil {
		return map[string]store.EntityAttachmentSummary{}, nil
	}
	return summaries, nil
}

func (pa gatewayAttachments) ReadDataURL(linkID string, thumb bool) (app.AttachmentDataURL, error) {
	resolvedID := strings.TrimSpace(linkID)
	a, err := pa.readApp()
	if err != nil {
		return app.AttachmentDataURL{}, err
	}
	return a.ReadAttachmentDataURL(context.Background(), resolvedID, thumb)
}

func (pa gatewayAttachments) GetMemo(entityType, entityID string) (*app.EntityMemo, error) {
	a, err := pa.readApp()
	if err != nil {
		return nil, err
	}
	return a.GetEntityMemo(context.Background(), entityType, entityID)
}

func (pa gatewayAttachments) SearchMemos(query string) ([]app.EntityMemo, error) {
	a, err := pa.readApp()
	if err != nil {
		return nil, err
	}
	return a.SearchEntityMemos(context.Background(), query)
}

type gatewayAgentAuth struct{ g *Gateway }

func (a gatewayAgentAuth) activeNow() time.Time {
	return a.g.provider.Clock()().In(model.Shanghai)
}

func (a gatewayAgentAuth) Status() (agentauth.VaultStatus, error) {
	dir := a.g.provider.AgentVaultDir()
	if dir == "" {
		return agentauth.VaultStatus{Keys: []agentauth.AgentKeySummary{}, IndexValid: true}, nil
	}
	st, err := agentauth.Status(dir, a.activeNow())
	if err != nil {
		return agentauth.VaultStatus{}, app.MapError(err)
	}
	if len(st.Keys) > 0 {
		if db, serr := a.g.provider.Store(); serr == nil && db != nil {
			type keyUsageAgg struct {
				calls      int64
				lastUsedAt string
			}
			agg := map[string]keyUsageAgg{}
			_ = db.WithReadTx(context.Background(), func(tx *sql.Tx) error {
				rows, qerr := tx.Query(`
					SELECT actor_id, COUNT(*), COALESCE(MAX(occurred_at), '')
					FROM audit_events
					WHERE actor_type = 'agent' OR entrypoint IN ('cli', 'mcp')
					GROUP BY actor_id`)
				if qerr != nil {
					return qerr
				}
				defer rows.Close()
				for rows.Next() {
					var actorID, lastUsed string
					var count int64
					if err := rows.Scan(&actorID, &count, &lastUsed); err == nil {
						agg[strings.TrimSpace(actorID)] = keyUsageAgg{calls: count, lastUsedAt: lastUsed}
					}
				}
				return rows.Err()
			})
			for i := range st.Keys {
				hit, ok := agg[st.Keys[i].KeyID]
				if !ok {
					hit, ok = agg[strings.TrimSpace(st.Keys[i].Name)]
				}
				if ok {
					if hit.calls > st.Keys[i].UseCount {
						st.Keys[i].UseCount = hit.calls
					}
					if hit.lastUsedAt != "" && (st.Keys[i].LastUsedAt == "" || hit.lastUsedAt > st.Keys[i].LastUsedAt) {
						st.Keys[i].LastUsedAt = hit.lastUsedAt
					}
				}
			}
		}
	}
	return st, nil
}

func (a gatewayAgentAuth) ListKeys() ([]agentauth.AgentKeySummary, error) {
	st, err := a.Status()
	if err != nil {
		return nil, err
	}
	return st.Keys, nil
}

func clampUsageDays(days int) int {
	if days == 0 {
		return 14
	}
	if days < 1 {
		return 1
	}
	if days > 90 {
		return 90
	}
	return days
}

func parseAuditTime(raw string) (time.Time, string) {
	s := strings.TrimSpace(raw)
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		sh := t.In(model.Shanghai)
		return sh, sh.Format(time.DateOnly)
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		sh := t.In(model.Shanghai)
		return sh, sh.Format(time.DateOnly)
	}
	if len(s) >= 10 {
		if t, err := time.ParseInLocation(time.DateOnly, s[:10], model.Shanghai); err == nil {
			return t, s[:10]
		}
	}
	return time.Time{}, ""
}

func inferAuditEntity(action, resourceRefsJSON string) (entityType, entityID string) {
	var refs []string
	if strings.TrimSpace(resourceRefsJSON) != "" {
		_ = json.Unmarshal([]byte(resourceRefsJSON), &refs)
	}
	if len(refs) > 0 {
		entityID = strings.TrimSpace(refs[0])
	}
	switch {
	case strings.HasPrefix(entityID, "led_"):
		entityType = "entry"
	case strings.HasPrefix(entityID, "sub_"):
		entityType = "subscription"
	case strings.HasPrefix(entityID, "acc_"):
		entityType = "account"
	case strings.HasPrefix(entityID, "att_"):
		entityType = "attachment"
	case strings.HasPrefix(entityID, "bud_"):
		entityType = "budget"
	default:
		if prefix, _, ok := strings.Cut(strings.TrimSpace(action), "."); ok && prefix != "" {
			entityType = prefix
		} else {
			entityType = "agent"
		}
	}
	return entityType, entityID
}

func isAgentWriteAction(action string) bool {
	switch strings.ToLower(strings.TrimSpace(action)) {
	case app.ActionEntryRecord, "entry.create", app.ActionEntryReverse:
		return true
	default:
		return false
	}
}

func (a gatewayAgentAuth) GetUsageStats(days int) (desktop.AgentUsageStats, error) {
	days = clampUsageDays(days)
	now := a.activeNow()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, model.Shanghai)

	series := make([]desktop.AgentDailyUsage, days)
	dateIndex := make(map[string]int, days)
	for i := 0; i < days; i++ {
		d := today.AddDate(0, 0, -(days - 1 - i)).Format(time.DateOnly)
		series[i] = desktop.AgentDailyUsage{Date: d}
		dateIndex[d] = i
	}

	out := desktop.AgentUsageStats{
		DailySeries:    series,
		ByKey:          []desktop.AgentKeyUsage{},
		RecentActivity: []desktop.AgentActivityItem{},
	}

	vaultStatus, err := a.Status()
	if err != nil {
		return desktop.AgentUsageStats{}, err
	}
	out.KillSwitch = vaultStatus.Policy.KillSwitch
	out.RequireMCPKey = vaultStatus.Policy.RequireMCPKey
	out.RequireCLIKey = vaultStatus.Policy.RequireCLIKey

	keyIndexByID := make(map[string]int, len(vaultStatus.Keys))
	keyIndexByName := make(map[string]int, len(vaultStatus.Keys))
	keyLastTime := make([]time.Time, len(vaultStatus.Keys))
	out.ByKey = make([]desktop.AgentKeyUsage, 0, len(vaultStatus.Keys))
	for i, k := range vaultStatus.Keys {
		switch k.Status {
		case agentauth.KeyStatusActive:
			out.ActiveKeys++
		case agentauth.KeyStatusPaused:
			out.PausedKeys++
		case agentauth.KeyStatusRevoked:
			out.RevokedKeys++
		}
		out.ByKey = append(out.ByKey, desktop.AgentKeyUsage{
			KeyID:      k.KeyID,
			Name:       k.Name,
			Channel:    k.Channel,
			Status:     k.Status,
			Calls:      k.UseCount,
			LastUsedAt: k.LastUsedAt,
		})
		keyIndexByID[k.KeyID] = i
		if name := strings.TrimSpace(k.Name); name != "" {
			if _, dup := keyIndexByName[name]; !dup {
				keyIndexByName[name] = i
			}
		}
		if t, _ := parseAuditTime(k.LastUsedAt); !t.IsZero() {
			keyLastTime[i] = t
		}
	}

	st, err := a.g.provider.Store()
	if err != nil || st == nil {
		return out, nil
	}

	type rawAuditRow struct {
		rowID        int64
		actorID      string
		actorType    string
		entrypoint   string
		action       string
		resourceRefs string
		evidenceRefs string
		occurredAt   string
		ts           time.Time
		day          string
	}
	var auditRows []rawAuditRow

	ctx := context.Background()
	if err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM ledger_entries WHERE status = 'pending'`).Scan(&out.PendingReviewCount); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `
			SELECT rowid, actor_id, actor_type, entrypoint, action, resource_refs, evidence_refs, occurred_at
			FROM audit_events
			WHERE actor_type = 'agent' OR entrypoint IN ('cli', 'mcp')
			ORDER BY rowid DESC`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var r rawAuditRow
			if err := rows.Scan(&r.rowID, &r.actorID, &r.actorType, &r.entrypoint, &r.action, &r.resourceRefs, &r.evidenceRefs, &r.occurredAt); err != nil {
				return err
			}
			r.ts, r.day = parseAuditTime(r.occurredAt)
			auditRows = append(auditRows, r)
		}
		return rows.Err()
	}); err != nil {
		return desktop.AgentUsageStats{}, app.MapError(err)
	}

	sort.Slice(auditRows, func(i, j int) bool {
		if !auditRows[i].ts.Equal(auditRows[j].ts) {
			return auditRows[i].ts.After(auditRows[j].ts)
		}
		return auditRows[i].rowID > auditRows[j].rowID
	})

	window7dStart := today.AddDate(0, 0, -6).Format(time.DateOnly)
	todayStr := today.Format(time.DateOnly)
	keyAuditCalls := make([]int64, len(out.ByKey))

	for _, r := range auditRows {
		isWrite := isAgentWriteAction(r.action)

		if r.day != "" {
			if idx, ok := dateIndex[r.day]; ok {
				out.DailySeries[idx].Calls++
				if isWrite {
					out.DailySeries[idx].EntriesWritten++
				}
			}
			if r.day >= window7dStart && r.day <= todayStr {
				out.TotalCalls7d++
				if isWrite {
					out.EntriesWritten7d++
				}
			}
		}

		trimmedActor := strings.TrimSpace(r.actorID)
		keyIdx, matched := keyIndexByID[trimmedActor]
		if !matched {
			keyIdx, matched = keyIndexByID[strings.TrimPrefix(trimmedActor, "agent_key:")]
		}
		if !matched {
			keyIdx, matched = keyIndexByName[trimmedActor]
		}
		actorLabel := trimmedActor
		if matched {
			actorLabel = out.ByKey[keyIdx].Name
			keyAuditCalls[keyIdx]++
			if isWrite {
				out.ByKey[keyIdx].EntriesWritten++
			}
			if !r.ts.IsZero() && (keyLastTime[keyIdx].IsZero() || r.ts.After(keyLastTime[keyIdx])) {
				keyLastTime[keyIdx] = r.ts
				out.ByKey[keyIdx].LastUsedAt = r.occurredAt
			}
		}

		if len(out.RecentActivity) < 25 {
			entityType, entityID := inferAuditEntity(r.action, r.resourceRefs)
			var evidence []string
			if strings.TrimSpace(r.evidenceRefs) != "" {
				_ = json.Unmarshal([]byte(r.evidenceRefs), &evidence)
			}
			summary := fmt.Sprintf("%s · %s (%s)", actorLabel, r.action, r.entrypoint)
			if len(evidence) > 0 && strings.TrimSpace(evidence[0]) != "" && evidence[0] != r.action {
				summary = fmt.Sprintf("%s · %s", actorLabel, strings.TrimSpace(evidence[0]))
			} else if entityID != "" {
				summary = fmt.Sprintf("%s · %s (%s/%s)", r.action, entityID, r.entrypoint, actorLabel)
			}
			out.RecentActivity = append(out.RecentActivity, desktop.AgentActivityItem{
				Action:     r.action,
				EntityType: entityType,
				EntityID:   entityID,
				CreatedAt:  r.occurredAt,
				Summary:    summary,
			})
		}
	}

	for i := range out.ByKey {
		if keyAuditCalls[i] > out.ByKey[i].Calls {
			out.ByKey[i].Calls = keyAuditCalls[i]
		}
	}

	return out, nil
}

type gatewayWorkspace struct{ g *Gateway }

func (w gatewayWorkspace) Info() (WorkspaceInfo, error) {
	st, _ := w.g.provider.Store()
	asOf := w.g.provider.Clock()().In(model.Shanghai)
	n := 0
	if st != nil {
		var err error
		if n, err = st.CountEntries(); err != nil {
			return WorkspaceInfo{}, err
		}
	}
	desc := w.g.provider.WorkspaceDescription()
	if desc == "" {
		desc = "SQLite 账本"
	}
	return WorkspaceInfo{
		Dataset:   desktop.DatasetReal,
		AsOf:      asOf.Format(time.RFC3339),
		Timezone:  "Asia/Shanghai",
		Datasets:  []model.DatasetInfo{{Key: "real", Label: "本地账本", Description: desc, EntryCount: n}},
		GoVersion: runtime.Version(),
		Platform:  runtime.GOOS + "/" + runtime.GOARCH,
	}, nil
}

func (w gatewayWorkspace) SetDataset(key string) (WorkspaceInfo, error) {
	if key != desktop.DatasetReal {
		return WorkspaceInfo{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("unknown dataset %q", key))
	}
	return w.Info()
}

func (w gatewayWorkspace) PersonalBrief() (PersonalBrief, error) {
	r, asOf := w.g.activeReader()
	d, err := r.Dataset(asOf)
	if err != nil {
		return PersonalBrief{}, err
	}
	info, err := w.Info()
	if err != nil {
		return PersonalBrief{}, err
	}
	today := d.Today()
	attention := make([]string, 0, 2)
	if today.Data.Pending.Count > 0 {
		attention = append(attention, "有待确认账目")
	}
	if len(today.Meta.Warnings) > 0 {
		attention = append(attention, today.Meta.Warnings[0])
	}
	return PersonalBrief{
		Workspace:      info,
		Today:          today,
		ConfirmedSpend: today.Data.Mtd,
		PendingCount:   today.Data.Pending.Count,
		TopAttention:   attention,
		Warnings:       append([]string(nil), today.Meta.Warnings...),
		Refs:           append([]string(nil), today.Meta.SourceRefs...),
		Formula:        today.Meta.FormulaID + "/" + today.Meta.FormulaVersion,
		DataScope:      today.Meta.DataScope,
	}, nil
}

type gatewayWorkspaceEnvelope struct{ g *Gateway }

func (w gatewayWorkspaceEnvelope) Info() model.Envelope[WorkspaceInfo] {
	info, err := (gatewayWorkspace{w.g}).Info()
	if err != nil {
		return ledger.ReadError[WorkspaceInfo](w.g.provider.Clock()(), "workspace", "workspace-v1", err)
	}
	return model.Envelope[WorkspaceInfo]{
		RequestID: model.NewRequestID(),
		State:     model.StateComplete,
		Data:      &info,
		AsOf:      info.AsOf,
		Timezone:  info.Timezone,
		DataScope: "workspace; dataset=" + info.Dataset,
		Coverage:  model.EmptyCoverage(),
		Formula:   "workspace-v1",
		Refs:      []string{},
		Warnings:  []string{},
	}
}

type gatewayLedgerEnvelope struct{ g *Gateway }

func (l gatewayLedgerEnvelope) Today() model.Envelope[model.LedgerTodayPayload] {
	r, asOf := l.g.activeReader()
	return ledger.TodayEnvelope(r, asOf)
}
func (l gatewayLedgerEnvelope) MonthSpend() model.Envelope[model.MtdPayload] {
	r, asOf := l.g.activeReader()
	return ledger.Query(r, asOf, ledger.ConfirmedScope, (*ledger.Dataset).ContractMonthSpend)
}
func (l gatewayLedgerEnvelope) MonthlyTrend() model.Envelope[[]model.MonthPoint] {
	r, asOf := l.g.activeReader()
	return ledger.Query(r, asOf, ledger.ConfirmedScope, (*ledger.Dataset).ContractMonthlyTrend)
}
func (l gatewayLedgerEnvelope) Compare() model.Envelope[model.Comparison] {
	r, asOf := l.g.activeReader()
	return ledger.Query(r, asOf, "ledger", (*ledger.Dataset).ContractComparison)
}
func (l gatewayLedgerEnvelope) DailyExpense() model.Envelope[[]model.DailyPoint] {
	r, asOf := l.g.activeReader()
	return ledger.Query(r, asOf, "ledger", (*ledger.Dataset).ContractDaily)
}
func (l gatewayLedgerEnvelope) WeeklyExpense() model.Envelope[[]model.WeekPoint] {
	r, asOf := l.g.activeReader()
	return ledger.Query(r, asOf, "ledger", (*ledger.Dataset).ContractWeekly)
}
func (l gatewayLedgerEnvelope) CategoryBreakdown() model.Envelope[[]model.CategoryShare] {
	r, asOf := l.g.activeReader()
	return ledger.Query(r, asOf, "ledger", (*ledger.Dataset).ContractCategories)
}
func (l gatewayLedgerEnvelope) PendingQueue() model.Envelope[model.ReviewPayload] {
	r, asOf := l.g.activeReader()
	return ledger.Query(r, asOf, "ledger", (*ledger.Dataset).ContractPending)
}
func (l gatewayLedgerEnvelope) Entries(from, to, status string, limit int) model.Envelope[model.LedgerEntriesPayload] {
	r, asOf := l.g.activeReader()
	return ledger.Query(r, asOf, "ledger", func(d *ledger.Dataset) model.Envelope[model.LedgerEntriesPayload] {
		return d.ContractEntries(from, to, status, limit)
	})
}

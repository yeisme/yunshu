package agentrt

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

type providerCredentials struct {
	Profile ProviderProfile
	APIKey  string
}

func nowStr(clock func() time.Time) string {
	return clock().In(model.Shanghai).Format(time.RFC3339Nano)
}

func listProviders(ctx context.Context, st *store.Store) ([]ProviderProfile, error) {
	items := []ProviderProfile{}
	err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT profile_id, name, provider, base_url, model, encrypted_key, key_hint,
			       is_default, enabled, max_steps, temperature_bp, created_at, updated_at
			FROM agent_provider_profiles
			WHERE archived_at IS NULL
			ORDER BY is_default DESC, updated_at DESC`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var p ProviderProfile
			var enc []byte
			var isDef, enabled int
			if err := rows.Scan(
				&p.ProfileID, &p.Name, &p.Provider, &p.BaseURL, &p.Model, &enc, &p.KeyHint,
				&isDef, &enabled, &p.MaxSteps, &p.TemperatureBP, &p.CreatedAt, &p.UpdatedAt,
			); err != nil {
				return err
			}
			p.HasAPIKey = len(enc) > 0
			p.IsDefault = isDef == 1
			p.Enabled = enabled == 1
			items = append(items, p)
		}
		return rows.Err()
	})
	return items, err
}

func loadProviderCredentials(ctx context.Context, st *store.Store, seal *keySeal, profileID string) (providerCredentials, error) {
	var out providerCredentials
	var enc []byte
	err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		var row *sql.Row
		if strings.TrimSpace(profileID) != "" {
			row = tx.QueryRowContext(ctx, `
				SELECT profile_id, name, provider, base_url, model, encrypted_key, key_hint,
				       is_default, enabled, max_steps, temperature_bp, created_at, updated_at
				FROM agent_provider_profiles WHERE profile_id = ? AND archived_at IS NULL`, strings.TrimSpace(profileID))
		} else {
			row = tx.QueryRowContext(ctx, `
				SELECT profile_id, name, provider, base_url, model, encrypted_key, key_hint,
				       is_default, enabled, max_steps, temperature_bp, created_at, updated_at
				FROM agent_provider_profiles WHERE enabled = 1 AND archived_at IS NULL
				ORDER BY is_default DESC, updated_at DESC LIMIT 1`)
		}
		var isDef, enabled int
		if err := row.Scan(
			&out.Profile.ProfileID, &out.Profile.Name, &out.Profile.Provider, &out.Profile.BaseURL,
			&out.Profile.Model, &enc, &out.Profile.KeyHint, &isDef, &enabled,
			&out.Profile.MaxSteps, &out.Profile.TemperatureBP, &out.Profile.CreatedAt, &out.Profile.UpdatedAt,
		); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return app.NewError(app.CodeNotFound, false, "尚未配置可用的 AI 模型服务，请先在「模型配置」中添加并启用一个模型")
			}
			return err
		}
		out.Profile.HasAPIKey = len(enc) > 0
		out.Profile.IsDefault = isDef == 1
		out.Profile.Enabled = enabled == 1
		return nil
	})
	if err != nil {
		return providerCredentials{}, err
	}
	if len(enc) > 0 {
		plain, err := seal.decrypt(enc)
		if err != nil {
			return providerCredentials{}, app.NewError(app.CodeInvalidArgument, false, err.Error())
		}
		out.APIKey = plain
	}
	return out, nil
}

func saveProviderProfile(ctx context.Context, st *store.Store, seal *keySeal, clock func() time.Time, req ProviderProfileSaveRequest) (ProviderProfile, error) {
	provider := strings.ToLower(strings.TrimSpace(req.Provider))
	switch provider {
	case "deepseek", "glm", "openai_compatible", "ollama", "gemini":
	default:
		return ProviderProfile{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("不支持的模型服务类型: %q", req.Provider))
	}
	baseURL, err := ValidateBaseURL(req.BaseURL)
	if err != nil {
		return ProviderProfile{}, app.NewError(app.CodeInvalidArgument, false, err.Error())
	}
	modelName := strings.TrimSpace(req.Model)
	if modelName == "" {
		return ProviderProfile{}, app.NewError(app.CodeInvalidArgument, false, "模型名称不能为空")
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = strings.ToUpper(provider) + " · " + modelName
	}
	maxSteps := req.MaxSteps
	if maxSteps <= 0 {
		maxSteps = 12
	}
	if maxSteps > 32 {
		maxSteps = 32
	}
	tempBP := req.TemperatureBP
	if tempBP < 0 {
		tempBP = 0
	}
	if tempBP > 2000 {
		tempBP = 2000
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}

	rawKey := strings.TrimSpace(req.APIKey)
	if req.UseEnvKey && rawKey == "" {
		rawKey = resolveEnvAPIKey(provider)
		if rawKey == "" && provider != "ollama" {
			return ProviderProfile{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("当前运行环境未检测到 %s 环境变量密钥", provider))
		}
	}

	ts := nowStr(clock)
	profileID := strings.TrimSpace(req.ProfileID)
	isNew := profileID == ""
	if isNew {
		profileID = "agp_" + model.NewRequestID()
	}

	var out ProviderProfile
	err = st.WithTx(ctx, func(tx *sql.Tx) error {
		var existingEnc []byte
		var existingHint string
		var createdAt string
		if !isNew {
			err := tx.QueryRowContext(ctx, `SELECT encrypted_key, key_hint, created_at FROM agent_provider_profiles WHERE profile_id = ?`, profileID).
				Scan(&existingEnc, &existingHint, &createdAt)
			if errors.Is(err, sql.ErrNoRows) {
				isNew = true
			} else if err != nil {
				return err
			}
		}
		if createdAt == "" {
			createdAt = ts
		}

		enc := existingEnc
		hint := existingHint
		if req.ClearAPIKey {
			enc = nil
			hint = ""
		} else if rawKey != "" {
			cipherBytes, err := seal.encrypt(rawKey)
			if err != nil {
				return err
			}
			enc = cipherBytes
			hint = MaskAPIKey(rawKey)
		}

		var existingCount int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM agent_provider_profiles WHERE archived_at IS NULL`).Scan(&existingCount); err != nil {
			return err
		}
		isDefault := req.IsDefault || (isNew && existingCount == 0)
		if isDefault {
			if _, err := tx.ExecContext(ctx, `UPDATE agent_provider_profiles SET is_default = 0`); err != nil {
				return err
			}
		}

		isDefInt := 0
		if isDefault {
			isDefInt = 1
		}
		enabledInt := 0
		if enabled {
			enabledInt = 1
		}

		if isNew {
			_, err = tx.ExecContext(ctx, `
				INSERT INTO agent_provider_profiles
				(profile_id, name, provider, base_url, model, encrypted_key, key_hint, is_default, enabled, max_steps, temperature_bp, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				profileID, name, provider, baseURL, modelName, enc, hint, isDefInt, enabledInt, maxSteps, tempBP, createdAt, ts)
		} else {
			_, err = tx.ExecContext(ctx, `
				UPDATE agent_provider_profiles
				SET name = ?, provider = ?, base_url = ?, model = ?, encrypted_key = ?, key_hint = ?,
				    is_default = ?, enabled = ?, max_steps = ?, temperature_bp = ?, updated_at = ?
				WHERE profile_id = ?`,
				name, provider, baseURL, modelName, enc, hint, isDefInt, enabledInt, maxSteps, tempBP, ts, profileID)
		}
		if err != nil {
			return err
		}
		out = ProviderProfile{
			ProfileID:     profileID,
			Name:          name,
			Provider:      provider,
			BaseURL:       baseURL,
			Model:         modelName,
			HasAPIKey:     len(enc) > 0,
			KeyHint:       hint,
			IsDefault:     isDefault,
			Enabled:       enabled,
			MaxSteps:      maxSteps,
			TemperatureBP: tempBP,
			CreatedAt:     createdAt,
			UpdatedAt:     ts,
		}
		return nil
	})
	return out, err
}

func deleteProviderProfile(ctx context.Context, st *store.Store, clock func() time.Time, profileID string) error {
	profileID = strings.TrimSpace(profileID)
	if profileID == "" {
		return app.NewError(app.CodeInvalidArgument, false, "profile_id 必填")
	}
	ts := nowStr(clock)
	return st.WithTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `
			UPDATE agent_provider_profiles
			SET enabled = 0, is_default = 0, encrypted_key = NULL, key_hint = '', archived_at = ?, updated_at = ?
			WHERE profile_id = ? AND archived_at IS NULL`, ts, ts, profileID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return app.NewError(app.CodeNotFound, false, "未找到该模型配置")
		}
		return nil
	})
}

func listSessions(ctx context.Context, st *store.Store, includeArchived bool) ([]SessionSummary, error) {
	items := []SessionSummary{}
	err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		q := `
			SELECT s.session_id, s.title, s.context_route, s.context_summary, s.status, s.created_at, s.updated_at,
			       (SELECT COUNT(*) FROM agent_runs r WHERE r.session_id = s.session_id) AS run_count,
			       COALESCE((SELECT r.status FROM agent_runs r WHERE r.session_id = s.session_id ORDER BY r.started_at DESC LIMIT 1), '') AS last_status
			FROM agent_sessions s`
		if !includeArchived {
			q += ` WHERE s.status = 'active'`
		}
		q += ` ORDER BY s.updated_at DESC, s.rowid DESC LIMIT 60`
		rows, err := tx.QueryContext(ctx, q)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var s SessionSummary
			if err := rows.Scan(
				&s.SessionID, &s.Title, &s.ContextRoute, &s.ContextSummary, &s.Status,
				&s.CreatedAt, &s.UpdatedAt, &s.RunCount, &s.LastRunStatus,
			); err != nil {
				return err
			}
			items = append(items, s)
		}
		return rows.Err()
	})
	return items, err
}

func createSession(ctx context.Context, st *store.Store, clock func() time.Time, req SessionCreateRequest) (SessionSummary, error) {
	title := strings.TrimSpace(req.Title)
	if title == "" {
		title = "新财务任务"
	}
	route := strings.TrimSpace(req.ContextRoute)
	if route == "" {
		route = "agents"
	}
	summary := strings.TrimSpace(req.ContextSummary)
	ts := nowStr(clock)
	id := "ags_" + model.NewRequestID()
	err := st.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO agent_sessions (session_id, title, context_route, context_summary, status, created_at, updated_at)
			VALUES (?, ?, ?, ?, 'active', ?, ?)`,
			id, title, route, summary, ts, ts)
		return err
	})
	if err != nil {
		return SessionSummary{}, err
	}
	return SessionSummary{
		SessionID:      id,
		Title:          title,
		ContextRoute:   route,
		ContextSummary: summary,
		Status:         "active",
		CreatedAt:      ts,
		UpdatedAt:      ts,
	}, nil
}

func renameSession(ctx context.Context, st *store.Store, clock func() time.Time, sessionID, title string) (SessionSummary, error) {
	sessionID = strings.TrimSpace(sessionID)
	title = strings.TrimSpace(title)
	if sessionID == "" || title == "" {
		return SessionSummary{}, app.NewError(app.CodeInvalidArgument, false, "session_id 与 title 不能为空")
	}
	ts := nowStr(clock)
	var out SessionSummary
	err := st.WithTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE agent_sessions SET title = ?, updated_at = ? WHERE session_id = ?`, title, ts, sessionID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return app.NewError(app.CodeNotFound, false, "未找到该会话")
		}
		return tx.QueryRowContext(ctx, `
			SELECT session_id, title, context_route, context_summary, status, created_at, updated_at
			FROM agent_sessions WHERE session_id = ?`, sessionID).
			Scan(&out.SessionID, &out.Title, &out.ContextRoute, &out.ContextSummary, &out.Status, &out.CreatedAt, &out.UpdatedAt)
	})
	return out, err
}

func archiveSession(ctx context.Context, st *store.Store, clock func() time.Time, sessionID string) error {
	sessionID = strings.TrimSpace(sessionID)
	if sessionID == "" {
		return app.NewError(app.CodeInvalidArgument, false, "session_id 必填")
	}
	ts := nowStr(clock)
	return st.WithTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE agent_sessions SET status = 'archived', updated_at = ? WHERE session_id = ?`, ts, sessionID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return app.NewError(app.CodeNotFound, false, "未找到该会话")
		}
		return nil
	})
}

func loadSessionDetail(ctx context.Context, st *store.Store, sessionID string) (SessionDetail, error) {
	var detail SessionDetail
	detail.Runs = []RunSnapshot{}
	detail.Artifacts = []ArtifactRecord{}
	err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, `
			SELECT session_id, title, context_route, context_summary, status, created_at, updated_at
			FROM agent_sessions WHERE session_id = ?`, strings.TrimSpace(sessionID)).
			Scan(&detail.Session.SessionID, &detail.Session.Title, &detail.Session.ContextRoute,
				&detail.Session.ContextSummary, &detail.Session.Status, &detail.Session.CreatedAt, &detail.Session.UpdatedAt)
		if errors.Is(err, sql.ErrNoRows) {
			return app.NewError(app.CodeNotFound, false, "未找到该 Agent 会话")
		}
		if err != nil {
			return err
		}

		rows, err := tx.QueryContext(ctx, `
			SELECT run_id FROM agent_runs WHERE session_id = ? ORDER BY started_at ASC`, detail.Session.SessionID)
		if err != nil {
			return err
		}
		var runIDs []string
		for rows.Next() {
			var rid string
			if err := rows.Scan(&rid); err != nil {
				rows.Close()
				return err
			}
			runIDs = append(runIDs, rid)
		}
		rows.Close()
		for _, rid := range runIDs {
			snap, err := loadRunSnapshotTx(ctx, tx, rid)
			if err != nil {
				return err
			}
			detail.Runs = append(detail.Runs, snap)
		}
		detail.Session.RunCount = len(detail.Runs)
		if len(detail.Runs) > 0 {
			detail.Session.LastRunStatus = detail.Runs[len(detail.Runs)-1].Status
		}

		arts, err := listArtifactsTx(ctx, tx, detail.Session.SessionID, 50)
		if err != nil {
			return err
		}
		detail.Artifacts = arts
		return nil
	})
	return detail, err
}

func loadRunSnapshot(ctx context.Context, st *store.Store, runID string) (RunSnapshot, error) {
	var snap RunSnapshot
	err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		snap, err = loadRunSnapshotTx(ctx, tx, runID)
		return err
	})
	return snap, err
}

func loadRunSnapshotTx(ctx context.Context, tx *sql.Tx, runID string) (RunSnapshot, error) {
	var snap RunSnapshot
	var ctxJSON, planJSON string
	var finishedAt sql.NullString
	err := tx.QueryRowContext(ctx, `
		SELECT run_id, session_id, prompt, context_json, provider, model, status, plan_json,
		       final_answer, error_code, error_message, tool_call_count, draft_count, artifact_count,
		       prompt_tokens, completion_tokens, started_at, finished_at, updated_at
		FROM agent_runs WHERE run_id = ?`, strings.TrimSpace(runID)).
		Scan(
			&snap.RunID, &snap.SessionID, &snap.Prompt, &ctxJSON, &snap.Provider, &snap.Model,
			&snap.Status, &planJSON, &snap.FinalAnswer, &snap.ErrorCode, &snap.ErrorMessage,
			&snap.ToolCallCount, &snap.DraftCount, &snap.ArtifactCount,
			&snap.PromptTokens, &snap.CompletionTokens, &snap.StartedAt, &finishedAt, &snap.UpdatedAt,
		)
	if errors.Is(err, sql.ErrNoRows) {
		return RunSnapshot{}, app.NewError(app.CodeNotFound, false, "未找到该 Agent 执行记录")
	}
	if err != nil {
		return RunSnapshot{}, err
	}
	if finishedAt.Valid {
		snap.FinishedAt = finishedAt.String
	}
	_ = json.Unmarshal([]byte(ctxJSON), &snap.Context)
	_ = json.Unmarshal([]byte(planJSON), &snap.Plan)
	if snap.Plan == nil {
		snap.Plan = []PlanStep{}
	}

	snap.Steps = []RunStep{}
	snap.Proposals = []AgentProposal{}
	rows, err := tx.QueryContext(ctx, `
		SELECT step_id, run_id, seq, kind, tool_name, title, status, input_json, output_json, refs_json, summary, duration_ms, created_at, updated_at
		FROM agent_run_steps WHERE run_id = ? ORDER BY seq ASC`, snap.RunID)
	if err != nil {
		return RunSnapshot{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var st RunStep
		var refsRaw string
		if err := rows.Scan(
			&st.StepID, &st.RunID, &st.Seq, &st.Kind, &st.ToolName, &st.Title, &st.Status,
			&st.InputJSON, &st.OutputJSON, &refsRaw, &st.Summary, &st.DurationMS, &st.CreatedAt, &st.UpdatedAt,
		); err != nil {
			return RunSnapshot{}, err
		}
		_ = json.Unmarshal([]byte(refsRaw), &st.Refs)
		if st.Refs == nil {
			st.Refs = []string{}
		}
		snap.Steps = append(snap.Steps, st)
		if st.Kind == "proposal" {
			var p AgentProposal
			if json.Unmarshal([]byte(st.OutputJSON), &p) == nil && p.TargetID != "" {
				if p.Refs == nil {
					p.Refs = []string{}
				}
				p.Status = resolveLiveProposalStatusTx(ctx, tx, p)
				snap.Proposals = append(snap.Proposals, p)
			}
		}
	}
	if err := rows.Err(); err != nil {
		return RunSnapshot{}, err
	}

	arts, err := listRunArtifactsTx(ctx, tx, snap.RunID)
	if err != nil {
		return RunSnapshot{}, err
	}
	snap.Artifacts = arts
	return snap, nil
}

// resolveLiveProposalStatusTx checks live SQLite state so proposal cards always
// reflect real approval/rejection/confirmation status even after page reload.
func resolveLiveProposalStatusTx(ctx context.Context, tx *sql.Tx, p AgentProposal) string {
	switch p.Kind {
	case "ledger_draft":
		var st string
		if err := tx.QueryRowContext(ctx, `SELECT status FROM ledger_entries WHERE entry_id = ?`, p.TargetID).Scan(&st); err == nil {
			switch st {
			case "confirmed":
				return "approved"
			case "voided", "excluded":
				return "rejected"
			default:
				return "pending"
			}
		}
	case "subscription_change", "anomaly_triage":
		var st string
		if err := tx.QueryRowContext(ctx, `SELECT state FROM app_workflow_drafts WHERE draft_id = ?`, p.TargetID).Scan(&st); err == nil {
			switch st {
			case "applied":
				return "approved"
			case "rejected", "expired":
				return "rejected"
			default:
				return "pending"
			}
		}
	}
	if p.Status == "" {
		return "applied"
	}
	return p.Status
}

func listArtifacts(ctx context.Context, st *store.Store, sessionID string, limit int) ([]ArtifactRecord, error) {
	var out []ArtifactRecord
	err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		out, err = listArtifactsTx(ctx, tx, sessionID, limit)
		return err
	})
	return out, err
}

func listArtifactsTx(ctx context.Context, tx *sql.Tx, sessionID string, limit int) ([]ArtifactRecord, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	items := []ArtifactRecord{}
	var rows *sql.Rows
	var err error
	if strings.TrimSpace(sessionID) != "" {
		rows, err = tx.QueryContext(ctx, `
			SELECT artifact_id, session_id, COALESCE(run_id,''), kind, title, summary, content_md, data_json, refs_json, pinned, created_at, updated_at
			FROM agent_artifacts WHERE session_id = ? AND archived_at IS NULL ORDER BY pinned DESC, updated_at DESC, rowid DESC LIMIT ?`, strings.TrimSpace(sessionID), limit)
	} else {
		rows, err = tx.QueryContext(ctx, `
			SELECT artifact_id, session_id, COALESCE(run_id,''), kind, title, summary, content_md, data_json, refs_json, pinned, created_at, updated_at
			FROM agent_artifacts WHERE archived_at IS NULL ORDER BY pinned DESC, updated_at DESC, rowid DESC LIMIT ?`, limit)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var a ArtifactRecord
		var refsRaw string
		var pinned int
		if err := rows.Scan(&a.ArtifactID, &a.SessionID, &a.RunID, &a.Kind, &a.Title, &a.Summary, &a.ContentMD, &a.DataJSON, &refsRaw, &pinned, &a.CreatedAt, &a.UpdatedAt); err != nil {
			return nil, err
		}
		a.Pinned = pinned == 1
		_ = json.Unmarshal([]byte(refsRaw), &a.Refs)
		if a.Refs == nil {
			a.Refs = []string{}
		}
		items = append(items, a)
	}
	return items, rows.Err()
}

func listRunArtifactsTx(ctx context.Context, tx *sql.Tx, runID string) ([]ArtifactRecord, error) {
	items := []ArtifactRecord{}
	rows, err := tx.QueryContext(ctx, `
		SELECT artifact_id, session_id, COALESCE(run_id,''), kind, title, summary, content_md, data_json, refs_json, pinned, created_at, updated_at
		FROM agent_artifacts WHERE run_id = ? AND archived_at IS NULL ORDER BY created_at ASC`, runID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var a ArtifactRecord
		var refsRaw string
		var pinned int
		if err := rows.Scan(&a.ArtifactID, &a.SessionID, &a.RunID, &a.Kind, &a.Title, &a.Summary, &a.ContentMD, &a.DataJSON, &refsRaw, &pinned, &a.CreatedAt, &a.UpdatedAt); err != nil {
			return nil, err
		}
		a.Pinned = pinned == 1
		_ = json.Unmarshal([]byte(refsRaw), &a.Refs)
		if a.Refs == nil {
			a.Refs = []string{}
		}
		items = append(items, a)
	}
	return items, rows.Err()
}

func updateArtifact(ctx context.Context, st *store.Store, clock func() time.Time, artifactID string, req ArtifactUpdateRequest) (ArtifactRecord, error) {
	artifactID = strings.TrimSpace(artifactID)
	if artifactID == "" {
		return ArtifactRecord{}, app.NewError(app.CodeInvalidArgument, false, "artifact_id 必填")
	}
	ts := nowStr(clock)
	var out ArtifactRecord
	err := st.WithTx(ctx, func(tx *sql.Tx) error {
		var refsRaw string
		var pinned int
		err := tx.QueryRowContext(ctx, `
			SELECT artifact_id, session_id, COALESCE(run_id,''), kind, title, summary, content_md, data_json, refs_json, pinned, created_at, updated_at
			FROM agent_artifacts WHERE artifact_id = ?`, artifactID).
			Scan(&out.ArtifactID, &out.SessionID, &out.RunID, &out.Kind, &out.Title, &out.Summary, &out.ContentMD, &out.DataJSON, &refsRaw, &pinned, &out.CreatedAt, &out.UpdatedAt)
		if errors.Is(err, sql.ErrNoRows) {
			return app.NewError(app.CodeNotFound, false, "未找到该成果文档")
		}
		if err != nil {
			return err
		}
		out.Pinned = pinned == 1
		_ = json.Unmarshal([]byte(refsRaw), &out.Refs)
		if out.Refs == nil {
			out.Refs = []string{}
		}
		if req.Title != nil && strings.TrimSpace(*req.Title) != "" {
			out.Title = strings.TrimSpace(*req.Title)
		}
		if req.Summary != nil {
			out.Summary = strings.TrimSpace(*req.Summary)
		}
		if req.ContentMD != nil {
			out.ContentMD = *req.ContentMD
		}
		if req.Pinned != nil {
			out.Pinned = *req.Pinned
		}
		pinnedInt := 0
		if out.Pinned {
			pinnedInt = 1
		}
		out.UpdatedAt = ts
		_, err = tx.ExecContext(ctx, `
			UPDATE agent_artifacts SET title = ?, summary = ?, content_md = ?, pinned = ?, updated_at = ?
			WHERE artifact_id = ?`, out.Title, out.Summary, out.ContentMD, pinnedInt, ts, artifactID)
		return err
	})
	return out, err
}

func deleteArtifact(ctx context.Context, st *store.Store, clock func() time.Time, artifactID string) error {
	artifactID = strings.TrimSpace(artifactID)
	if artifactID == "" {
		return app.NewError(app.CodeInvalidArgument, false, "artifact_id 必填")
	}
	ts := nowStr(clock)
	return st.WithTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE agent_artifacts SET archived_at = ?, updated_at = ? WHERE artifact_id = ? AND archived_at IS NULL`, ts, ts, artifactID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return app.NewError(app.CodeNotFound, false, "未找到该成果文档")
		}
		return nil
	})
}

func listMemories(ctx context.Context, st *store.Store, enabledOnly bool) ([]MemoryRecord, error) {
	items := []MemoryRecord{}
	err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		q := `SELECT memory_id, scope, title, content, COALESCE(source_run_id,''), confidence, enabled, created_at, updated_at FROM agent_memories WHERE archived_at IS NULL`
		if enabledOnly {
			q += ` AND enabled = 1`
		}
		q += ` ORDER BY enabled DESC, updated_at DESC, rowid DESC LIMIT 80`
		rows, err := tx.QueryContext(ctx, q)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var m MemoryRecord
			var enabled int
			if err := rows.Scan(&m.MemoryID, &m.Scope, &m.Title, &m.Content, &m.SourceRunID, &m.Confidence, &enabled, &m.CreatedAt, &m.UpdatedAt); err != nil {
				return err
			}
			m.Enabled = enabled == 1
			items = append(items, m)
		}
		return rows.Err()
	})
	return items, err
}

func upsertMemory(ctx context.Context, st *store.Store, clock func() time.Time, req MemoryUpsertRequest, sourceRunID string) (MemoryRecord, error) {
	title := strings.TrimSpace(req.Title)
	content := strings.TrimSpace(req.Content)
	if title == "" || content == "" {
		return MemoryRecord{}, app.NewError(app.CodeInvalidArgument, false, "记忆标题和内容不能为空")
	}
	scope := strings.ToLower(strings.TrimSpace(req.Scope))
	switch scope {
	case "ledger", "preference", "workflow", "lesson":
	case "":
		scope = "ledger"
	default:
		scope = "ledger"
	}
	conf := 0.9
	if req.Confidence != nil && *req.Confidence > 0 && *req.Confidence <= 1 {
		conf = *req.Confidence
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	enabledInt := 0
	if enabled {
		enabledInt = 1
	}
	ts := nowStr(clock)
	memID := strings.TrimSpace(req.MemoryID)
	isNew := memID == ""
	if isNew {
		memID = "agm_" + model.NewRequestID()
	}

	var out MemoryRecord
	err := st.WithTx(ctx, func(tx *sql.Tx) error {
		var createdAt string
		var srcRun sql.NullString
		if sourceRunID != "" {
			srcRun = sql.NullString{String: sourceRunID, Valid: true}
		}
		if !isNew {
			err := tx.QueryRowContext(ctx, `SELECT created_at, source_run_id FROM agent_memories WHERE memory_id = ?`, memID).Scan(&createdAt, &srcRun)
			if errors.Is(err, sql.ErrNoRows) {
				isNew = true
			} else if err != nil {
				return err
			}
		}
		if createdAt == "" {
			createdAt = ts
		}
		if isNew {
			_, err := tx.ExecContext(ctx, `
				INSERT INTO agent_memories (memory_id, scope, title, content, source_run_id, confidence, enabled, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				memID, scope, title, content, srcRun, conf, enabledInt, createdAt, ts)
			if err != nil {
				return err
			}
		} else {
			_, err := tx.ExecContext(ctx, `
				UPDATE agent_memories SET scope = ?, title = ?, content = ?, confidence = ?, enabled = ?, updated_at = ?
				WHERE memory_id = ?`,
				scope, title, content, conf, enabledInt, ts, memID)
			if err != nil {
				return err
			}
		}
		out = MemoryRecord{
			MemoryID:    memID,
			Scope:       scope,
			Title:       title,
			Content:     content,
			SourceRunID: srcRun.String,
			Confidence:  conf,
			Enabled:     enabled,
			CreatedAt:   createdAt,
			UpdatedAt:   ts,
		}
		return nil
	})
	return out, err
}

func deleteMemory(ctx context.Context, st *store.Store, clock func() time.Time, memoryID string) error {
	memoryID = strings.TrimSpace(memoryID)
	if memoryID == "" {
		return app.NewError(app.CodeInvalidArgument, false, "memory_id 必填")
	}
	ts := nowStr(clock)
	return st.WithTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE agent_memories SET enabled = 0, archived_at = ?, updated_at = ? WHERE memory_id = ? AND archived_at IS NULL`, ts, ts, memoryID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return app.NewError(app.CodeNotFound, false, "未找到该记忆条目")
		}
		return nil
	})
}

func appendRunEvent(ctx context.Context, st *store.Store, clock func() time.Time, runID, eventType string, payload any) (RunEvent, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		raw = []byte("{}")
	}
	ts := nowStr(clock)
	var ev RunEvent
	err = st.WithTx(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, `
			INSERT INTO agent_run_events (run_id, event_type, payload_json, created_at)
			VALUES (?, ?, ?, ?)`, runID, eventType, string(raw), ts)
		if err != nil {
			return err
		}
		id, err := res.LastInsertId()
		if err != nil {
			return err
		}
		ev = RunEvent{
			EventID:     id,
			RunID:       runID,
			EventType:   eventType,
			PayloadJSON: string(raw),
			CreatedAt:   ts,
		}
		return nil
	})
	return ev, err
}

func pollRunEvents(ctx context.Context, st *store.Store, runID string, afterEventID int64) (RunEventsPage, error) {
	var page RunEventsPage
	page.Events = []RunEvent{}
	err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		snap, err := loadRunSnapshotTx(ctx, tx, runID)
		if err != nil {
			return err
		}
		page.Run = snap
		page.Done = snap.Status == "completed" || snap.Status == "failed" || snap.Status == "cancelled"
		page.LastEventID = afterEventID

		rows, err := tx.QueryContext(ctx, `
			SELECT event_id, run_id, event_type, payload_json, created_at
			FROM agent_run_events
			WHERE run_id = ? AND event_id > ?
			ORDER BY event_id ASC LIMIT 200`, snap.RunID, afterEventID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var ev RunEvent
			if err := rows.Scan(&ev.EventID, &ev.RunID, &ev.EventType, &ev.PayloadJSON, &ev.CreatedAt); err != nil {
				return err
			}
			page.Events = append(page.Events, ev)
			if ev.EventID > page.LastEventID {
				page.LastEventID = ev.EventID
			}
		}
		return rows.Err()
	})
	return page, err
}

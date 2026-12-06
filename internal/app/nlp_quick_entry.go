package app

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"yunshu/internal/nlp"
	"yunshu/internal/store"
)

type NLPParseResult = nlp.Result
type NLPParseRequest struct {
	Text  string `json:"text"`
	UseAI bool   `json:"use_ai,omitempty"`
}
type AIConfigSaveRequest struct {
	IdempotencyKey string  `json:"idempotency_key"`
	Enabled        bool    `json:"enabled"`
	Provider       string  `json:"provider"`
	BaseURL        string  `json:"base_url"`
	Model          string  `json:"model"`
	APIKey         *string `json:"api_key,omitempty"`
}
type AIConfigView struct {
	MutationReceipt
	Enabled   bool   `json:"enabled"`
	Provider  string `json:"provider"`
	BaseURL   string `json:"base_url"`
	Model     string `json:"model"`
	HasAPIKey bool   `json:"has_api_key"`
}

func aiPreference(ctx context.Context, tx *sql.Tx) (AIConfigView, []byte, error) {
	var v AIConfigView
	var secret []byte
	err := tx.QueryRowContext(ctx, "SELECT enabled,provider,base_url,model,encrypted_key FROM local_ai_preferences WHERE singleton=1").Scan(&v.Enabled, &v.Provider, &v.BaseURL, &v.Model, &secret)
	if errors.Is(err, sql.ErrNoRows) {
		v.Provider = "none"
		err = nil
	}
	v.HasAPIKey = len(secret) > 0
	return v, secret, err
}
func (a *App) GetAIConfig(ctx context.Context) (AIConfigView, error) {
	if err := a.requireStore(); err != nil {
		return AIConfigView{}, err
	}
	var v AIConfigView
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error { var err error; v, _, err = aiPreference(ctx, tx); return err })
	return v, err
}

// The SQLite writer lock serializes the initial key creation. Publish the
// complete key atomically and never replace an existing ledger's key.
func (a *App) aiLedgerPath() string {
	s, ok := a.store.(interface{ Path() string })
	if !ok {
		return ""
	}
	return s.Path()
}
func aiCipher(path string, create bool) (cipher.AEAD, error) {
	if path == "" || path == ":memory:" {
		return nil, errors.New("AI credentials require a persistent ledger")
	}
	path += ".ai-key"
	key, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) && create {
		key = make([]byte, 32)
		if _, err = rand.Read(key); err != nil {
			return nil, err
		}
		f, err := os.CreateTemp(filepath.Dir(path), ".ai-key-*")
		if err != nil {
			return nil, err
		}
		defer os.Remove(f.Name())
		if _, err = f.Write(key); err == nil {
			err = f.Sync()
		}
		closeErr := f.Close()
		if err != nil {
			return nil, err
		}
		if closeErr != nil {
			return nil, closeErr
		}
		if err = os.Link(f.Name(), path); err != nil {
			return nil, err
		}
	} else if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}
func (a *App) SaveAIConfig(ctx context.Context, r AIConfigSaveRequest) (AIConfigView, error) {
	if err := a.requireStore(); err != nil {
		return AIConfigView{}, err
	}
	path := a.aiLedgerPath()
	return runAccountMutation(ctx, a, "entry.quick_ai_config_save", WriteRequest{IdempotencyKey: r.IdempotencyKey}, r, func(m accountMutation, out *AIConfigView) error {
		if r.Provider == "" {
			r.Provider = "none"
		}
		if r.Provider != "none" && r.Provider != "ollama" && r.Provider != "openai_compatible" {
			return invalidField("provider")
		}
		r.BaseURL = strings.TrimRight(strings.TrimSpace(r.BaseURL), "/")
		r.Model = strings.TrimSpace(r.Model)
		if (r.Enabled && (r.Provider == "none" || r.Model == "" || r.BaseURL == "")) || (r.BaseURL != "" && !nlp.ValidateEndpoint(r.BaseURL)) {
			return invalidField("provider/base_url/model")
		}
		before, secret, err := aiPreference(ctx, m.tx)
		if err != nil {
			return err
		}
		if before.Provider != r.Provider || before.BaseURL != r.BaseURL {
			secret = nil
		}
		if r.APIKey != nil {
			secret = nil
			if *r.APIKey != "" {
				c, err := aiCipher(path, true)
				if err != nil {
					return err
				}
				secret = c.Seal(nil, nil, []byte(*r.APIKey), []byte(r.Provider+" "+r.BaseURL))
			}
		}
		_, err = m.tx.ExecContext(ctx, "INSERT INTO local_ai_preferences VALUES(1,?,?,?,?,?) ON CONFLICT(singleton) DO UPDATE SET enabled=excluded.enabled,provider=excluded.provider,base_url=excluded.base_url,model=excluded.model,encrypted_key=excluded.encrypted_key", r.Enabled, r.Provider, r.BaseURL, r.Model, secret)
		if err != nil {
			return err
		}
		*out = AIConfigView{Enabled: r.Enabled, Provider: r.Provider, BaseURL: r.BaseURL, Model: r.Model, HasAPIKey: len(secret) > 0}
		rev, _, err := entityRevisionAndUpdated(ctx, m.tx, "local_ai_preferences", "local")
		if err != nil {
			return err
		}
		out.MutationReceipt, err = m.change(ctx, "local_ai_preferences", "local", "update", rev+1, before, *out)
		return err
	})
}
func readChoices(ctx context.Context, tx *sql.Tx, query string) ([]nlp.Choice, error) {
	rows, err := tx.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []nlp.Choice
	for rows.Next() {
		var c nlp.Choice
		if err := rows.Scan(&c.ID, &c.Name, &c.Kind); err != nil {
			return nil, err
		}
		items = append(items, c)
	}
	return items, rows.Err()
}
func (a *App) ParseQuickEntryText(ctx context.Context, r NLPParseRequest) (NLPParseResult, error) {
	if err := a.requireStore(); err != nil {
		return NLPParseResult{}, err
	}
	if len(r.Text) > 8192 {
		return NLPParseResult{}, invalidField("text")
	}
	var local *nlp.Result
	var cfg AIConfigView
	var secret []byte
	today := a.now()
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		accounts, err := readChoices(ctx, tx, "SELECT account_id,name,'' FROM account WHERE status='active' ORDER BY account_id")
		if err != nil {
			return err
		}
		categories, err := readChoices(ctx, tx, "SELECT category_id,name,kind FROM category WHERE status='active' ORDER BY category_id")
		if err != nil {
			return err
		}
		local = nlp.ParseLocal(r.Text, today, accounts, categories)
		if local != nil && local.MerchantName != nil {
			rows, err := tx.QueryContext(ctx, "SELECT r.rule_id,r.matcher_type,r.matcher_value,r.category_id,r.priority FROM classification_rule r JOIN category c USING(category_id) WHERE r.enabled=1 AND c.status='active' AND c.kind=? ORDER BY r.priority,r.rule_id", local.Direction)
			if err != nil {
				return err
			}
			defer rows.Close()
			var rules []store.ClassificationRuleRecord
			for rows.Next() {
				var rule store.ClassificationRuleRecord
				rule.Enabled = true
				if err := rows.Scan(&rule.RuleID, &rule.MatcherType, &rule.MatcherValue, &rule.CategoryID, &rule.Priority); err != nil {
					return err
				}
				rules = append(rules, rule)
			}
			if err := rows.Err(); err != nil {
				return err
			}
			match := store.MatchClassificationRule(rules, *local.MerchantName, "quick_capture")
			if match.Matched && !match.Conflict {
				local.CategoryID = &match.CategoryID
			}
		}
		if r.UseAI {
			cfg, secret, err = aiPreference(ctx, tx)
		}
		return err
	})
	if err != nil {
		return NLPParseResult{}, err
	}
	if r.UseAI && cfg.Enabled && cfg.Provider != "none" {
		var key []byte
		if cfg.HasAPIKey {
			var c cipher.AEAD
			c, err = aiCipher(a.aiLedgerPath(), false)
			if err == nil {
				key, err = c.Open(nil, nil, secret, []byte(cfg.Provider+" "+cfg.BaseURL))
			}
		}
		if err == nil {
			result, err := nlp.ParseAI(ctx, nlp.AISettings{Provider: cfg.Provider, BaseURL: cfg.BaseURL, Model: cfg.Model, APIKey: string(key)}, r.Text, today, local)
			if err == nil {
				return *result, nil
			}
		}
	}
	if local == nil {
		return NLPParseResult{Engine: "local"}, nil
	}
	return *local, nil
}

// scopedStore lets composed app writes share a transaction and its rollback.
type scopedStore struct {
	Store
	tx *sql.Tx
}

func (s scopedStore) WithTx(_ context.Context, f func(*sql.Tx) error) error     { return f(s.tx) }
func (s scopedStore) WithReadTx(_ context.Context, f func(*sql.Tx) error) error { return f(s.tx) }
func (a *App) inTransaction(tx *sql.Tx) *App {
	child := *a
	child.store = scopedStore{a.store, tx}
	return &child
}

type QuickBooking struct {
	MutationReceipt
	Entry  EntrySnapshot   `json:"entry"`
	Tags   []TagBrief      `json:"tags"`
	Splits []EntrySplitRow `json:"splits"`
}

func (a *App) BookQuickEntry(ctx context.Context, text, key string) (QuickBooking, error) {
	return runAccountMutation(ctx, a, "entry.quick_book", WriteRequest{IdempotencyKey: key}, text, func(m accountMutation, out *QuickBooking) error {
		child := a.inTransaction(m.tx)
		r, err := child.ParseQuickEntryText(ctx, NLPParseRequest{Text: text})
		if err != nil {
			return err
		}
		if r.AmountMinor == nil {
			return invalidField("amount_minor")
		}
		prefix := "quick-" + HashSnapshot(key)
		req := WriteRequest{IdempotencyKey: prefix, OccurredAt: r.BusinessDate + "T00:00:00+08:00", AmountMinor: *r.AmountMinor, Currency: r.Currency, Direction: r.Direction, CategoryID: r.CategoryID, MerchantName: r.MerchantName}
		if r.AccountID != nil {
			req.AccountID = *r.AccountID
		}
		entry, err := child.RecordEntry(ctx, req)
		if err != nil {
			return err
		}
		_, err = child.ConfirmEntries(ctx, []string{entry.EntryID}, WriteRequest{IdempotencyKey: prefix + "-confirm"})
		if err != nil {
			return err
		}
		var ids []string
		for _, name := range r.TagNames {
			t, err := child.UpsertTag(ctx, TagUpsertRequest{IdempotencyKey: prefix + HashSnapshot(name), Name: name})
			if err != nil {
				return err
			}
			ids = append(ids, t.TagID)
		}
		if len(ids) > 0 {
			out.Tags, err = child.SetEntryTags(ctx, entry.EntryID, ids, prefix+"-tags")
			if err != nil {
				return err
			}
		}
		if aa := r.AASplit; aa != nil && aa.ReceivableMinor > 0 {
			splits, err := child.SaveEntrySplits(ctx, entry.EntryID, EntrySplitsSaveRequest{IdempotencyKey: prefix + "-aa", Splits: []EntrySplitInput{{CategoryID: r.CategoryID, AmountMinor: aa.MyShareMinor}, {AmountMinor: aa.ReceivableMinor, IsAAReceivable: true}}})
			if err != nil {
				return err
			}
			out.Splits = splits.Splits
		}
		out.Entry, err = loadEntrySnapshot(ctx, m.tx, entry.EntryID)
		if err != nil {
			return err
		}
		out.MutationReceipt, err = m.change(ctx, "quick_booking", entry.EntryID, "create", 1, nil, out.Entry)
		return err
	})
}

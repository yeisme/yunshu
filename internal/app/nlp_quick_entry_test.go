package app_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
	"yunshu/internal/app"
)

func TestNLPExplicitProvider(t *testing.T) {
	a, st := openTestApp(t)
	ctx := context.Background()
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "Bearer test-secret" {
			t.Error("missing credential")
		}
		message := map[string]string{"content": `{"direction":"expense","amount_minor":1200,"business_date":"2026-11-24","currency":"CNY","merchant_name":"店铺"}`}
		switch r.URL.Path {
		case "/api/chat":
			json.NewEncoder(w).Encode(map[string]any{"message": message})
		case "/v1/chat/completions":
			json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": message}}})
		default:
			time.Sleep(110 * time.Millisecond)
		}
	}))
	defer srv.Close()
	key := "test-secret"
	req := app.AIConfigSaveRequest{Provider: "ollama", BaseURL: srv.URL, Model: "test", APIKey: &key}
	save := func(n int) {
		req.IdempotencyKey = fmt.Sprint("pref-", n)
		if _, err := a.SaveAIConfig(ctx, req); err != nil {
			t.Fatal(err)
		}
		v, err := a.GetAIConfig(ctx)
		b, _ := json.Marshal(v)
		if err != nil || !v.HasAPIKey || strings.Contains(string(b), key) {
			t.Fatal(v, err)
		}
	}
	parse := func(c context.Context, use bool, engine string) {
		r, err := a.ParseQuickEntryText(c, app.NLPParseRequest{Text: "今天 商店 12元", UseAI: use})
		if err != nil || r.Engine != engine || r.AmountMinor == nil || *r.AmountMinor != 1200 {
			t.Fatal(r, err)
		}
	}
	save(0)
	parse(ctx, true, "local")
	req.Enabled = true
	save(1)
	parse(ctx, false, "local")
	if calls.Load() != 0 {
		t.Fatal(calls.Load())
	}
	parse(ctx, true, "ai")
	req.Provider = "openai_compatible"
	req.BaseURL += "/v1"
	save(2)
	parse(ctx, true, "ai")
	req.BaseURL = srv.URL + "/slow"
	save(3)
	short, cancel := context.WithTimeout(ctx, 70*time.Millisecond)
	defer cancel()
	parse(short, true, "local")
	if calls.Load() != 3 {
		t.Fatal(calls.Load())
	}
	if err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		var leaked bool
		returnErr := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM changelog WHERE instr(payload_json,?)>0) OR EXISTS(SELECT 1 FROM local_ai_preferences WHERE instr(encrypted_key,?)>0)", key, key).Scan(&leaked)
		if leaked {
			t.Fatal("credential in ledger")
		}
		return returnErr
	}); err != nil {
		t.Fatal(err)
	}
}

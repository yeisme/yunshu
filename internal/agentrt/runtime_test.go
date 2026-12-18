package agentrt_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"yunshu/internal/agentrt"
	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
	"yunshu/internal/testfixture"
)

type testStoreProvider struct {
	st  *store.Store
	clk func() time.Time
}

func (p testStoreProvider) Store() (*store.Store, error) { return p.st, nil }
func (p testStoreProvider) Clock() func() time.Time      { return p.clk }

func TestNativeAgentRuntimeFullLoopAndDToCClosure(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "yunshu.db")
	st, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Seed(testfixture.Ledger().SeedData()); err != nil {
		t.Fatal(err)
	}
	now := testfixture.LedgerAsOf()
	clk := func() time.Time { return now }

	var turnCount atomic.Int32
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer sk-super-secret-test-key-9999" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		var req map[string]any
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		// Connectivity ping check (stream=false, no tools)
		if tools, ok := req["tools"]; !ok || tools == nil {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{{
					"finish_reason": "stop",
					"message":       map[string]any{"role": "assistant", "content": "OK"},
				}},
			})
			return
		}

		turn := turnCount.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		flusher, _ := w.(http.Flusher)
		writeChunk := func(payload any) {
			b, _ := json.Marshal(payload)
			_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
			if flusher != nil {
				flusher.Flush()
			}
		}

		switch turn {
		case 1:
			// Turn 1: publish plan + run two read tools in parallel
			writeChunk(map[string]any{
				"choices": []map[string]any{{
					"delta": map[string]any{
						"tool_calls": []map[string]any{
							{
								"index": 0, "id": "call_plan_1", "type": "function",
								"function": map[string]any{
									"name":      "plan_update",
									"arguments": `{"steps":[{"id":"s1","title":"读取账本概览与预算","status":"in_progress"},{"id":"s2","title":"起草记账与任务","status":"pending"},{"id":"s3","title":"发布复盘报告","status":"pending"}]}`,
								},
							},
							{
								"index": 1, "id": "call_ws", "type": "function",
								"function": map[string]any{"name": "workspace_overview", "arguments": `{}`},
							},
							{
								"index": 2, "id": "call_bdg", "type": "function",
								"function": map[string]any{"name": "budgets_status", "arguments": `{"month":"2026-11"}`},
							},
						},
					},
					"finish_reason": "tool_calls",
				}},
			})
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		case 2:
			// Turn 2: stage a pending ledger draft + create a budget + save memory + publish artifact
			writeChunk(map[string]any{
				"choices": []map[string]any{{
					"delta": map[string]any{
						"tool_calls": []map[string]any{
							{
								"index": 0, "id": "call_draft", "type": "function",
								"function": map[string]any{
									"name":      "ledger_create_draft",
									"arguments": `{"direction":"expense","amount_minor":6800,"currency":"CNY","merchant":"蓝瓶咖啡","note":"团队复盘咖啡"}`,
								},
							},
							{
								"index": 1, "id": "call_task", "type": "function",
								"function": map[string]any{
									"name":      "tasks_create",
									"arguments": `{"title":"核对11月待确认账目","priority":"high","due_date":"2026-12-03","subtasks":["核对微信账单缺口","确认团队咖啡草稿"]}`,
								},
							},
							{
								"index": 2, "id": "call_mem", "type": "function",
								"function": map[string]any{
									"name":      "memory_save",
									"arguments": `{"scope":"preference","title":"咖啡支出归类","content":"蓝瓶咖啡和星巴克归类为餐饮/饮品"}`,
								},
							},
							{
								"index": 3, "id": "call_art", "type": "function",
								"function": map[string]any{
									"name":      "artifact_publish",
									"arguments": `{"kind":"report","title":"2026年11月财务体检摘要","summary":"含待确认草稿与后续行动任务","content_md":"# 11月财务体检\n\n- 已核验账本真实数据\n- 已创建蓝瓶咖啡 ¥68.00 待确认草稿"}`,
								},
							},
						},
					},
					"finish_reason": "tool_calls",
				}},
			})
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		default:
			// Turn 3: final streaming text answer
			writeChunk(map[string]any{
				"choices": []map[string]any{{
					"delta": map[string]any{"content": "已完成 11 月财务巡检，"},
				}},
			})
			writeChunk(map[string]any{
				"choices": []map[string]any{{
					"delta":         map[string]any{"content": "已生成蓝瓶咖啡 ¥68.00 待确认草稿与复盘报告，请点击批准落印。"},
					"finish_reason": "stop",
				}},
				"usage": map[string]any{"prompt_tokens": 420, "completion_tokens": 96},
			})
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		}
	}))
	defer mockLLM.Close()

	var streamedEvents atomic.Int32
	mgr := agentrt.NewManager(testStoreProvider{st: st, clk: clk}, func(ev agentrt.RunEvent) {
		streamedEvents.Add(1)
	})
	defer mgr.Close()

	// 1. Save encrypted provider profile & verify key is masked, never returned plaintext.
	prof, err := mgr.SaveProvider(ctx, agentrt.ProviderProfileSaveRequest{
		Name:      "本地测试模型",
		Provider:  "openai_compatible",
		BaseURL:   mockLLM.URL + "/v1",
		Model:     "test-agent-model",
		APIKey:    "sk-super-secret-test-key-9999",
		IsDefault: true,
	})
	if err != nil {
		t.Fatalf("SaveProvider failed: %v", err)
	}
	if !prof.HasAPIKey || strings.Contains(prof.KeyHint, "super-secret") {
		t.Fatalf("unexpected provider key state: %+v", prof)
	}

	// 2. Test live connectivity check.
	testRes, err := mgr.TestProvider(ctx, agentrt.ProviderTestRequest{ProfileID: prof.ProfileID})
	if err != nil || !testRes.OK || testRes.SampleReply != "OK" {
		t.Fatalf("TestProvider failed: res=%+v err=%v", testRes, err)
	}

	// 3. Start autonomous multi-step run and wait for completion via PollRunEvents.
	started, err := mgr.StartRun(ctx, agentrt.RunStartRequest{
		Prompt: "帮我做11月财务巡检，顺便记一笔蓝瓶咖啡68元并生成报告",
		Context: agentrt.RunContext{
			Route: "overview",
			Month: "2026-11",
		},
	})
	if err != nil {
		t.Fatalf("StartRun failed: %v", err)
	}

	var page agentrt.RunEventsPage
	var lastEv int64
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		page, err = mgr.PollRunEvents(ctx, started.RunID, lastEv)
		if err != nil {
			t.Fatal(err)
		}
		lastEv = page.LastEventID
		if page.Done {
			break
		}
		time.Sleep(40 * time.Millisecond)
	}
	if !page.Done || page.Run.Status != "completed" {
		t.Fatalf("run did not complete cleanly: status=%s err=%s", page.Run.Status, page.Run.ErrorMessage)
	}
	if streamedEvents.Load() < 6 {
		t.Fatalf("expected live streaming events, got %d", streamedEvents.Load())
	}
	if len(page.Run.Plan) != 3 {
		t.Fatalf("expected 3 plan steps, got %+v", page.Run.Plan)
	}
	if page.Run.ToolCallCount < 7 {
		t.Fatalf("expected >=7 tool calls, got %d", page.Run.ToolCallCount)
	}
	if len(page.Run.Artifacts) != 1 || page.Run.Artifacts[0].Title != "2026年11月财务体检摘要" {
		t.Fatalf("expected 1 persisted artifact, got %+v", page.Run.Artifacts)
	}

	// 4. Verify ledger draft proposal is pending, then approve via human D→C pipeline and confirm live status flips to approved!
	var ledgerProp *agentrt.AgentProposal
	for i := range page.Run.Proposals {
		if page.Run.Proposals[i].Kind == "ledger_draft" {
			ledgerProp = &page.Run.Proposals[i]
			break
		}
	}
	if ledgerProp == nil || ledgerProp.Status != "pending" || !ledgerProp.NeedsApproval {
		t.Fatalf("expected pending ledger proposal, got %+v", page.Run.Proposals)
	}

	ownerApp := app.New(st, app.WithClock(clk), app.WithConfig(app.Config{
		DefaultActorType: "user",
		DefaultActorID:   "local-owner",
	}))
	approved, err := ownerApp.ApproveLedgerEntryDirect(ctx, ledgerProp.TargetID, "用户批准蓝瓶咖啡入账")
	if err != nil {
		t.Fatalf("ApproveLedgerEntryDirect failed: %v", err)
	}
	if approved.Status != "confirmed" {
		t.Fatalf("expected confirmed status, got %+v", approved)
	}

	// Reload run snapshot and verify proposal live-reflects "approved".
	reloaded, err := mgr.GetRun(ctx, started.RunID)
	if err != nil {
		t.Fatal(err)
	}
	foundApproved := false
	for _, p := range reloaded.Proposals {
		if p.TargetID == ledgerProp.TargetID && p.Status == "approved" {
			foundApproved = true
		}
	}
	if !foundApproved {
		t.Fatalf("expected proposal live status to reflect approved after D→C confirmation: %+v", reloaded.Proposals)
	}

	// 5. Verify editable artifact & memory persistence.
	pinned := true
	newTitle := "2026年11月财务体检摘要（已复核）"
	updatedArt, err := mgr.UpdateArtifact(ctx, page.Run.Artifacts[0].ArtifactID, agentrt.ArtifactUpdateRequest{
		Title:  &newTitle,
		Pinned: &pinned,
	})
	if err != nil || !updatedArt.Pinned || updatedArt.Title != newTitle {
		t.Fatalf("UpdateArtifact failed: %+v err=%v", updatedArt, err)
	}
	mems, err := mgr.ListMemories(ctx, true)
	if err != nil || len(mems) != 1 || mems[0].Title != "咖啡支出归类" {
		t.Fatalf("expected saved memory, got %+v err=%v", mems, err)
	}

	// 6. Verify hash-chained audit trail remained 100% intact!
	rep, err := ownerApp.VerifyAuditChain(ctx)
	if err != nil || !rep.Valid {
		t.Fatalf("audit chain verification failed: %+v err=%v", rep, err)
	}
}

func TestCancelRunMidFlight(t *testing.T) {
	ctx := context.Background()
	st, err := store.OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	slowLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
			return
		case <-time.After(10 * time.Second):
		}
	}))
	defer slowLLM.Close()
	defer slowLLM.CloseClientConnections()

	mgr := agentrt.NewManager(testStoreProvider{st: st, clk: func() time.Time {
		return time.Date(2026, 11, 30, 12, 0, 0, 0, model.Shanghai)
	}}, nil)
	defer mgr.Close()

	if _, err := mgr.SaveProvider(ctx, agentrt.ProviderProfileSaveRequest{
		Name:     "慢速测试",
		Provider: "openai_compatible",
		BaseURL:  slowLLM.URL + "/v1",
		Model:    "slow-model",
		APIKey:   "sk-cancel-test-0001",
	}); err != nil {
		t.Fatal(err)
	}
	run, err := mgr.StartRun(ctx, agentrt.RunStartRequest{Prompt: "执行长任务"})
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(60 * time.Millisecond)
	cancelled, err := mgr.CancelRun(ctx, run.RunID)
	if err != nil {
		t.Fatal(err)
	}
	if cancelled.Status != "cancelled" {
		t.Fatalf("expected cancelled status, got %s", cancelled.Status)
	}
}

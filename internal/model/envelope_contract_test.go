package model_test

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"yunshu/internal/model"
)

func TestEnvelopeFixtures(t *testing.T) {
	for _, tc := range []struct {
		path, state string
		minor       *int64
		covered     int
	}{
		{"../../design/contract/fixtures/complete.json", model.StateComplete, new(int64(119750)), 21},
		{"../../design/contract/fixtures/empty.json", model.StateEmpty, nil, 0},
		{"../../design/contract/fixtures/partial.json", model.StatePartial, new(int64(6000)), 18},
		{"../../design/contract/fixtures/error.json", model.StateError, nil, 0},
	} {
		t.Run(tc.state, func(t *testing.T) {
			raw, err := os.ReadFile(tc.path)
			if err != nil {
				t.Fatal(err)
			}
			var env model.Envelope[model.LedgerTodayPayload]
			read := json.NewDecoder(bytes.NewReader(raw))
			read.DisallowUnknownFields()
			if err := read.Decode(&env); err != nil {
				t.Fatal(err)
			}
			assertFixtureHeader(t, env)
			if env.State != tc.state || env.Coverage.CoveredDays != tc.covered {
				t.Fatalf("state/coverage mismatch: %+v", env)
			}
			switch tc.state {
			case model.StateError:
				if env.Data != nil || env.Error == nil || env.Error.Code != model.CodeStorageUnavailable || !env.Error.Retryable {
					t.Fatalf("expected storage error and null data: %+v", env)
				}
			default:
				if env.Data == nil || env.Error != nil || !reflect.DeepEqual(env.Data.Mtd.TotalMinor, tc.minor) {
					t.Fatalf("unexpected amount or error: %+v", env)
				}
			}
			if (len(env.Coverage.MissingRanges) > 0) != (env.State == model.StatePartial) ||
				(env.State == model.StatePartial && len(env.Warnings) == 0) {
				t.Fatalf("unexpected missing ranges or warnings: %+v", env)
			}
			// Exact JSON values after round trip also verify presence (including
			// explicit nulls and []) at every nesting level; key order is ignored.
			encoded, err := json.Marshal(env)
			if err != nil {
				t.Fatal(err)
			}
			if got, want := contractJSON(t, encoded), contractJSON(t, raw); !reflect.DeepEqual(got, want) {
				t.Fatalf("fixture round trip lost or changed a field\nencoded: %s\nfixture: %s", encoded, raw)
			}
			t.Logf("FIXTURE_DECODE_OK state=%s covered_days=%d full_json_round_trip=true", env.State, env.Coverage.CoveredDays)
		})
	}
}

func assertFixtureHeader(t *testing.T, env model.Envelope[model.LedgerTodayPayload]) {
	t.Helper()
	if _, err := time.Parse(time.RFC3339Nano, env.AsOf); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(env.RequestID, "req_") || env.Timezone != "Asia/Shanghai" || env.DataScope == "" || env.Formula != "agg-v1" ||
		env.Refs == nil || env.Warnings == nil || env.Coverage.MissingRanges == nil || env.Coverage.Sources == nil {
		t.Fatalf("incomplete fixture metadata: %+v", env)
	}
}

func contractJSON(t *testing.T, raw []byte) any {
	t.Helper()
	var v any
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	if err := d.Decode(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestErrorEnvelopeGolden(t *testing.T) {
	raw, err := os.ReadFile("testdata/error_envelopes.golden.json")
	if err != nil {
		t.Fatal(err)
	}
	var golden map[string]json.RawMessage
	if err := json.Unmarshal(raw, &golden); err != nil {
		t.Fatal(err)
	}
	problems := []model.Error{
		{Code: model.CodeInvalidArgument, Message: "查询参数无效"},
		{Code: model.CodeInvalidRange, Message: "开始日期不能晚于结束日期"},
		{Code: model.CodeNotFound, Message: "找不到记录"},
		{Code: model.CodePermissionDenied, Message: "没有操作权限"},
		{Code: model.CodeConfirmationRequired, Message: "需要人工确认"},
		{Code: model.CodeRevisionConflict, Message: "数据已变化，请重新打开"},
		{Code: model.CodeIdempotencyConflict, Message: "请求编号用于另一输入"},
		{Code: model.CodeIdempotencyInProgress, Message: "相同写请求处理中", Retryable: true},
		{Code: model.CodeAuthInvalidToken, Message: "令牌无效或已过期"},
		{Code: model.CodeCurrencyMixed, Message: "账期含其他币种，不能按 CNY 合计"},
		{Code: model.CodeDuplicate, Message: "发现重复，等待确认"},
		{Code: model.CodeStorageBusy, Message: "本地账本暂时被占用", Retryable: true},
		{Code: model.CodeStorageUnavailable, Message: "读取本地账本失败", Retryable: true},
		{Code: model.CodeImportRetryable, Message: "导入暂时失败，请重试", Retryable: true},
		{Code: model.CodeFormulaUnsupported, Message: "无法重放历史公式"},
	}
	if len(golden) != len(problems) {
		t.Fatalf("golden cases=%d want=%d", len(golden), len(problems))
	}
	for _, problem := range problems {
		t.Run(problem.Code, func(t *testing.T) {
			// Deliberately use UTC input; the shared constructor normalizes it.
			at := time.Date(2026, 11, 21, 7, 0, 0, 0, time.UTC)
			env := model.ErrorEnvelope[model.LedgerTodayPayload](at, "ledger; snapshot=test", "agg-v1", problem)
			if !strings.HasPrefix(env.RequestID, "req_") {
				t.Fatalf("invalid request ID: %q", env.RequestID)
			}
			env.RequestID = "req_golden"
			raw, err := json.Marshal(env)
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(contractJSON(t, raw), contractJSON(t, golden[problem.Code])) {
				t.Fatalf("error wire changed:\n got %s\nwant %s", raw, golden[problem.Code])
			}
		})
	}
	t.Logf("ERROR_GOLDEN_OK codes=%d", len(problems))
}

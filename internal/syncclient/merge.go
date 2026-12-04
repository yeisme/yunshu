package syncclient

import (
	"bytes"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"yunshu/internal/model"
)

// nonMergeableFields are bookkeeping / derived fields that are updated automatically
// rather than participating in field-level conflict detection.
var nonMergeableFields = map[string]bool{
	"revision":              true,
	"updated_at":            true,
	"dedupe_key":            true,
	"business_date":         true,
	"entry_count":           true,
	"confirmed_entry_count": true,
	"confirmed_total_minor": true,
	"audit_id":              true,
	"subtasks":              true,
	"category_name":         true,
	"category_kind":         true,
}

type mergeOutcome struct {
	MergedJSON         []byte
	ConflictingFields  []FieldConflict
	WinnerDeviceID     string
	MergedEqualsRemote bool
}

// mergeSnapshotsLWW performs a deterministic field-level 3-way merge using Last-Write-Wins (LWW)
// for any field modified concurrently by both local and remote to different values.
// Integer minor-unit amounts are decoded with json.Number so int64 precision is preserved.
func mergeSnapshotsLWW(
	entityType string,
	baseJSON, localJSON, remoteJSON []byte,
	localUpdatedAt, remoteUpdatedAt string,
	localDeviceID, remoteDeviceID string,
	resolvedRevision int64,
	nowStr string,
) (mergeOutcome, error) {
	baseMap, err := decodeJSONMap(baseJSON)
	if err != nil {
		baseMap = map[string]any{}
	}
	localMap, err := decodeJSONMap(localJSON)
	if err != nil {
		return mergeOutcome{}, fmt.Errorf("decode local snapshot: %w", err)
	}
	remoteMap, err := decodeJSONMap(remoteJSON)
	if err != nil {
		return mergeOutcome{}, fmt.Errorf("decode remote snapshot: %w", err)
	}

	localWins := compareLWW(localUpdatedAt, remoteUpdatedAt, localDeviceID, remoteDeviceID)
	winnerSide := "remote"
	winnerDevice := remoteDeviceID
	if localWins {
		winnerSide = "local"
		winnerDevice = localDeviceID
	}

	// Collect sorted union of all keys across base, local, and remote.
	keySet := make(map[string]struct{}, len(baseMap)+len(localMap)+len(remoteMap))
	for k := range baseMap {
		keySet[k] = struct{}{}
	}
	for k := range localMap {
		keySet[k] = struct{}{}
	}
	for k := range remoteMap {
		keySet[k] = struct{}{}
	}
	keys := make([]string, 0, len(keySet))
	for k := range keySet {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	merged := make(map[string]any, len(keys))
	conflicts := make([]FieldConflict, 0)

	for _, k := range keys {
		if nonMergeableFields[k] {
			continue
		}
		baseVal, hasBase := baseMap[k]
		localVal, hasLocal := localMap[k]
		remoteVal, hasRemote := remoteMap[k]

		if !hasBase {
			baseVal = nil
		}
		if !hasLocal {
			localVal = nil
		}
		if !hasRemote {
			remoteVal = nil
		}

		localChanged := !canonicalJSONEqual(baseVal, localVal)
		remoteChanged := !canonicalJSONEqual(baseVal, remoteVal)

		switch {
		case !localChanged && !remoteChanged:
			if hasRemote {
				merged[k] = remoteVal
			} else if hasLocal {
				merged[k] = localVal
			}
		case localChanged && !remoteChanged:
			merged[k] = localVal
		case !localChanged && remoteChanged:
			merged[k] = remoteVal
		default:
			// Both sides changed this field relative to base.
			if canonicalJSONEqual(localVal, remoteVal) {
				merged[k] = localVal
				continue
			}
			// True same-field conflict -> field-level LWW overwrite.
			var winVal, loseVal any
			if localWins {
				winVal = localVal
				loseVal = remoteVal
			} else {
				winVal = remoteVal
				loseVal = localVal
			}
			merged[k] = winVal
			conflicts = append(conflicts, FieldConflict{
				Field:        k,
				BaseValue:    normalizeForJSON(baseVal),
				LocalValue:   normalizeForJSON(localVal),
				RemoteValue:  normalizeForJSON(remoteVal),
				Winner:       winnerSide,
				WinningValue: normalizeForJSON(winVal),
				LosingValue:  normalizeForJSON(loseVal),
			})
		}
	}

	// Preserve entity-specific derived invariants so SQLite CHECK constraints always hold.
	switch entityType {
	case "ledger_entry":
		reconcileLedgerEntryInvariants(merged, localMap, remoteMap, localWins, nowStr)
	case "goal":
		reconcileGoalInvariants(merged)
	case "planning_task":
		reconcilePlanningTaskInvariants(merged, localMap, remoteMap, localWins, nowStr)
	case "entity_appearance":
		reconcileEntityAppearanceInvariants(merged)
	case "entity_memo":
		reconcileEntityMemoInvariants(merged)
	}

	// Compare semantic fields of merged vs remote BEFORE stamping bookkeeping revision/updated_at.
	mergedEqualsRemote := semanticMapsEqual(merged, remoteMap)

	merged["revision"] = resolvedRevision
	if _, hasUpd := localMap["updated_at"]; hasUpd || remoteMap["updated_at"] != nil {
		merged["updated_at"] = nowStr
	}

	rawMerged, err := json.Marshal(merged)
	if err != nil {
		return mergeOutcome{}, fmt.Errorf("marshal merged snapshot: %w", err)
	}

	return mergeOutcome{
		MergedJSON:         rawMerged,
		ConflictingFields:  conflicts,
		WinnerDeviceID:     winnerDevice,
		MergedEqualsRemote: mergedEqualsRemote,
	}, nil
}

func reconcileLedgerEntryInvariants(merged, localMap, remoteMap map[string]any, localWins bool, nowStr string) {
	// Recompute business_date from occurred_at in Asia/Shanghai.
	if occ, ok := merged["occurred_at"].(string); ok && strings.TrimSpace(occ) != "" {
		if t, err := parseTimestampFlexible(occ); err == nil {
			merged["business_date"] = t.In(model.Shanghai).Format(time.DateOnly)
		}
	}
	if merged["business_date"] == nil {
		if bd, ok := remoteMap["business_date"]; ok {
			merged["business_date"] = bd
		} else if bd, ok := localMap["business_date"]; ok {
			merged["business_date"] = bd
		}
	}
	if merged["dedupe_key"] == nil {
		if dk, ok := remoteMap["dedupe_key"]; ok {
			merged["dedupe_key"] = dk
		} else if dk, ok := localMap["dedupe_key"]; ok {
			merged["dedupe_key"] = dk
		}
	}

	// Enforce ledger_entries status CHECK constraint:
	//   pending   => pending_reason != NULL, confirmed_at == NULL, excluded_reason == NULL
	//   confirmed => confirmed_at != NULL,   pending_reason == NULL, excluded_reason == NULL
	//   excluded  => excluded_reason != NULL, pending_reason == NULL, confirmed_at == NULL
	//   voided    => pending_reason == NULL,  voided_at != NULL
	status, _ := merged["status"].(string)
	winnerMap := remoteMap
	if localWins {
		winnerMap = localMap
	}
	switch status {
	case "pending":
		if isNilOrEmptyStr(merged["pending_reason"]) {
			if !isNilOrEmptyStr(winnerMap["pending_reason"]) {
				merged["pending_reason"] = winnerMap["pending_reason"]
			} else {
				merged["pending_reason"] = "missing_evidence"
			}
		}
		merged["confirmed_at"] = nil
		merged["excluded_reason"] = nil
		merged["voided_at"] = nil
		merged["void_reason"] = nil
	case "confirmed":
		if isNilOrEmptyStr(merged["confirmed_at"]) {
			if !isNilOrEmptyStr(winnerMap["confirmed_at"]) {
				merged["confirmed_at"] = winnerMap["confirmed_at"]
			} else {
				merged["confirmed_at"] = nowStr
			}
		}
		merged["pending_reason"] = nil
		merged["excluded_reason"] = nil
		merged["voided_at"] = nil
		merged["void_reason"] = nil
	case "excluded":
		if isNilOrEmptyStr(merged["excluded_reason"]) {
			if !isNilOrEmptyStr(winnerMap["excluded_reason"]) {
				merged["excluded_reason"] = winnerMap["excluded_reason"]
			} else {
				merged["excluded_reason"] = "user_excluded"
			}
		}
		merged["pending_reason"] = nil
		merged["confirmed_at"] = nil
	case "voided":
		merged["pending_reason"] = nil
		if isNilOrEmptyStr(merged["voided_at"]) {
			if !isNilOrEmptyStr(winnerMap["voided_at"]) {
				merged["voided_at"] = winnerMap["voided_at"]
			} else {
				merged["voided_at"] = nowStr
			}
		}
	}
}

func reconcileGoalInvariants(merged map[string]any) {
	td, _ := merged["target_date"].(string)
	fnb, _ := merged["funds_needed_by"].(string)
	if td != "" && fnb != "" && fnb > td && isNilOrEmptyStr(merged["funds_needed_reason"]) {
		merged["funds_needed_by"] = td
	}
}

func reconcilePlanningTaskInvariants(merged, localMap, remoteMap map[string]any, localWins bool, nowStr string) {
	done, _ := merged["done"].(bool)
	if done {
		if isNilOrEmptyStr(merged["completed_at"]) {
			winnerMap := remoteMap
			if localWins {
				winnerMap = localMap
			}
			if !isNilOrEmptyStr(winnerMap["completed_at"]) {
				merged["completed_at"] = winnerMap["completed_at"]
			} else {
				merged["completed_at"] = nowStr
			}
		}
	} else {
		merged["completed_at"] = nil
	}
}

func reconcileEntityAppearanceInvariants(merged map[string]any) {
	mode, _ := merged["icon_mode"].(string)
	if mode == "auto" || mode == "none" {
		merged["icon_value"] = ""
	}
}

func reconcileEntityMemoInvariants(merged map[string]any) {
	if merged["tags"] == nil {
		merged["tags"] = []any{}
	}
}

func isNilOrEmptyStr(v any) bool {
	if v == nil {
		return true
	}
	s, ok := v.(string)
	return ok && strings.TrimSpace(s) == ""
}

// compareLWW returns true if local wins over remote.
// Primary key: RFC3339 timestamp (later write wins). Tie-breaker: device_id lexical order.
func compareLWW(localTS, remoteTS, localDev, remoteDev string) bool {
	lt, lerr := parseTimestampFlexible(localTS)
	rt, rerr := parseTimestampFlexible(remoteTS)
	if lerr == nil && rerr == nil {
		if lt.After(rt) {
			return true
		}
		if rt.After(lt) {
			return false
		}
	} else if localTS != remoteTS {
		return localTS > remoteTS
	}
	return localDev >= remoteDev
}

func parseTimestampFlexible(raw string) (time.Time, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Time{}, fmt.Errorf("empty timestamp")
	}
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t, nil
	}
	return time.Parse(time.RFC3339, s)
}

func decodeJSONMap(raw []byte) (map[string]any, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return map[string]any{}, nil
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	var m map[string]any
	if err := dec.Decode(&m); err != nil {
		return nil, err
	}
	if m == nil {
		return map[string]any{}, nil
	}
	return m, nil
}

func normalizeForJSON(v any) any {
	switch x := v.(type) {
	case json.Number:
		if i, err := x.Int64(); err == nil {
			return i
		}
		if f, err := x.Float64(); err == nil {
			return f
		}
		return x.String()
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			out[k] = normalizeForJSON(val)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, val := range x {
			out[i] = normalizeForJSON(val)
		}
		return out
	default:
		return v
	}
}

func canonicalJSONEqual(a, b any) bool {
	na := normalizeForJSON(a)
	nb := normalizeForJSON(b)
	ba, errA := json.Marshal(na)
	bb, errB := json.Marshal(nb)
	if errA != nil || errB != nil {
		return false
	}
	return bytes.Equal(ba, bb)
}

func semanticMapsEqual(a, b map[string]any) bool {
	keySet := make(map[string]struct{}, len(a)+len(b))
	for k := range a {
		if !nonMergeableFields[k] {
			keySet[k] = struct{}{}
		}
	}
	for k := range b {
		if !nonMergeableFields[k] {
			keySet[k] = struct{}{}
		}
	}
	for k := range keySet {
		if !canonicalJSONEqual(a[k], b[k]) {
			return false
		}
	}
	return true
}

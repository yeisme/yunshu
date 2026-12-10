package syncclient

import (
	"bytes"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
)

// MergeThreeWay performs deterministic field-level 3-way JSON merge across base, local, and remote snapshots.
//   - If only local changed a field relative to base, local wins cleanly (no conflict).
//   - If only remote changed a field relative to base, remote wins cleanly (no conflict).
//   - If both sides changed the field to the same value, no conflict.
//   - If both sides changed the field to different values, the key is appended to conflictFields
//     (sorted alphabetically) and remote wins as the LWW default in merged while full base/local/remote
//     remain persisted in sync_conflicts for explicit user override.
func MergeThreeWay(base, local, remote map[string]any) (merged map[string]any, conflictFields []string) {
	keys := make(map[string]struct{}, len(base)+len(local)+len(remote))
	for k := range base {
		if isInternalSyncMetaKey(k) {
			continue
		}
		keys[k] = struct{}{}
	}
	for k := range local {
		if isInternalSyncMetaKey(k) {
			continue
		}
		keys[k] = struct{}{}
	}
	for k := range remote {
		if isInternalSyncMetaKey(k) {
			continue
		}
		keys[k] = struct{}{}
	}

	ordered := make([]string, 0, len(keys))
	for k := range keys {
		ordered = append(ordered, k)
	}
	sort.Strings(ordered)

	merged = make(map[string]any, len(ordered))
	conflictFields = []string{}

	for _, k := range ordered {
		bv, hasBase := base[k]
		lv, hasLocal := local[k]
		rv, hasRemote := remote[k]

		localChanged := hasLocal != hasBase || (hasLocal && !jsonValueEqual(lv, bv))
		remoteChanged := hasRemote != hasBase || (hasRemote && !jsonValueEqual(rv, bv))

		switch {
		case !localChanged && !remoteChanged:
			if hasBase {
				merged[k] = cloneJSONValue(bv)
			}
		case localChanged && !remoteChanged:
			if hasLocal {
				merged[k] = cloneJSONValue(lv)
			}
		case !localChanged && remoteChanged:
			if hasRemote {
				merged[k] = cloneJSONValue(rv)
			}
		default:
			// Both changed relative to base.
			if hasLocal == hasRemote && (!hasLocal || jsonValueEqual(lv, rv)) {
				if hasRemote {
					merged[k] = cloneJSONValue(rv)
				}
			} else {
				conflictFields = append(conflictFields, k)
				if hasRemote {
					merged[k] = cloneJSONValue(rv)
				}
			}
		}
	}

	// Preserve helper metadata keys (e.g. _lineage, _metadata, _blob) from remote or local.
	for _, src := range []map[string]any{local, remote} {
		for k, v := range src {
			if isInternalSyncMetaKey(k) {
				merged[k] = cloneJSONValue(v)
			}
		}
	}

	return merged, conflictFields
}

// BuildOverrideSnapshot produces the final entity snapshot for OverrideConflict based on strategy.
func BuildOverrideSnapshot(base, local, remote, merged map[string]any, strategy string, chosenFields map[string]any) (map[string]any, error) {
	switch strings.ToLower(strings.TrimSpace(strategy)) {
	case "keep_local":
		if len(local) == 0 {
			return nil, fmt.Errorf("syncclient: local snapshot is empty")
		}
		return cloneJSONMap(local), nil
	case "keep_remote":
		if len(remote) == 0 {
			return nil, fmt.Errorf("syncclient: remote snapshot is empty")
		}
		return cloneJSONMap(remote), nil
	case "custom":
		if len(chosenFields) == 0 {
			return nil, fmt.Errorf("syncclient: custom override requires non-empty chosen_fields")
		}
		out := cloneJSONMap(merged)
		if len(out) == 0 {
			out = cloneJSONMap(remote)
		}
		if len(out) == 0 {
			out = cloneJSONMap(local)
		}
		for k, v := range chosenFields {
			if isInternalSyncMetaKey(k) {
				continue
			}
			out[k] = cloneJSONValue(v)
		}
		return out, nil
	default:
		return nil, fmt.Errorf("syncclient: unsupported conflict override strategy %q (want keep_local|keep_remote|custom)", strategy)
	}
}

func isInternalSyncMetaKey(k string) bool {
	return strings.HasPrefix(k, "_")
}

func jsonValueEqual(a, b any) bool {
	na, errA := canonicalJSONBytes(a)
	nb, errB := canonicalJSONBytes(b)
	if errA != nil || errB != nil {
		return false
	}
	return bytes.Equal(na, nb)
}

func canonicalJSONBytes(v any) ([]byte, error) {
	// Normalize integer-valued float64 / json.Number so 100 and 100.0 compare identically.
	norm := normalizeJSONValue(v)
	return json.Marshal(norm)
}

func normalizeJSONValue(v any) any {
	switch x := v.(type) {
	case json.Number:
		if i, err := x.Int64(); err == nil {
			return i
		}
		if f, err := x.Float64(); err == nil {
			return f
		}
		return string(x)
	case float64:
		if float64(int64(x)) == x {
			return int64(x)
		}
		return x
	case int:
		return int64(x)
	case int32:
		return int64(x)
	case uint64:
		return int64(x)
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			out[k] = normalizeJSONValue(val)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, val := range x {
			out[i] = normalizeJSONValue(val)
		}
		return out
	default:
		return v
	}
}

func cloneJSONMap(in map[string]any) map[string]any {
	if in == nil {
		return map[string]any{}
	}
	out := make(map[string]any, len(in))
	for k, v := range in {
		out[k] = cloneJSONValue(v)
	}
	return out
}

func cloneJSONValue(v any) any {
	switch x := v.(type) {
	case map[string]any:
		return cloneJSONMap(x)
	case []any:
		out := make([]any, len(x))
		for i, item := range x {
			out[i] = cloneJSONValue(item)
		}
		return out
	default:
		return v
	}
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
		m = map[string]any{}
	}
	return m, nil
}

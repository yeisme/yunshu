package obs

import (
	"strings"
	"sync"
)

const defaultRingSize = 500

// LogEntry is a structured, redacted log record exposed to Diagnostics & CLI.
type LogEntry struct {
	Timestamp  string         `json:"ts"`
	Level      string         `json:"level"`
	Component  string         `json:"component"`
	Event      string         `json:"event"`
	Message    string         `json:"msg"`
	TraceID    string         `json:"trace_id,omitempty"`
	AuditID    string         `json:"audit_id,omitempty"`
	DurationMs int64          `json:"duration_ms,omitempty"`
	ErrorCode  string         `json:"error_code,omitempty"`
	Attrs      map[string]any `json:"attrs,omitempty"`
}

// LogFilter controls querying recent logs from the in-memory RingBuffer.
type LogFilter struct {
	Level     string `json:"level,omitempty"`
	Component string `json:"component,omitempty"`
	Keyword   string `json:"keyword,omitempty"`
	Limit     int    `json:"limit,omitempty"`
}

// RingBuffer stores the most recent N structured logs in memory for fast UI diagnostics.
type RingBuffer struct {
	mu      sync.RWMutex
	entries []LogEntry
	cap     int
	next    int
	count   int
}

// NewRingBuffer creates a fixed-capacity ring buffer (default 500 entries).
func NewRingBuffer(capacity int) *RingBuffer {
	if capacity <= 0 {
		capacity = defaultRingSize
	}
	return &RingBuffer{
		entries: make([]LogEntry, capacity),
		cap:     capacity,
	}
}

// Append adds a redacted entry to the ring buffer, overwriting the oldest when full.
func (r *RingBuffer) Append(e LogEntry) {
	if r == nil {
		return
	}
	if len(e.Attrs) > 0 {
		e.Attrs = RedactMap(e.Attrs)
	}
	e.Message = RedactString(e.Message)

	r.mu.Lock()
	defer r.mu.Unlock()
	r.entries[r.next] = e
	r.next = (r.next + 1) % r.cap
	if r.count < r.cap {
		r.count++
	}
}

// Len returns the number of entries currently stored.
func (r *RingBuffer) Len() int {
	if r == nil {
		return 0
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.count
}

// Query returns matching entries ordered newest-first, plus total matched count.
func (r *RingBuffer) Query(f LogFilter) ([]LogEntry, int) {
	if r == nil {
		return []LogEntry{}, 0
	}
	lvlFilter := strings.ToUpper(strings.TrimSpace(f.Level))
	compFilter := strings.ToLower(strings.TrimSpace(f.Component))
	kw := strings.ToLower(strings.TrimSpace(f.Keyword))
	limit := f.Limit
	if limit <= 0 {
		limit = 200
	}

	r.mu.RLock()
	defer r.mu.RUnlock()

	out := make([]LogEntry, 0, min(limit, r.count))
	total := 0
	for i := 0; i < r.count; i++ {
		idx := (r.next - 1 - i + r.cap) % r.cap
		e := r.entries[idx]
		if lvlFilter != "" && lvlFilter != "ALL" && strings.ToUpper(e.Level) != lvlFilter {
			continue
		}
		if compFilter != "" && compFilter != "all" && strings.ToLower(e.Component) != compFilter {
			continue
		}
		if kw != "" && !matchesKeyword(e, kw) {
			continue
		}
		total++
		if len(out) < limit {
			out = append(out, e)
		}
	}
	return out, total
}

func matchesKeyword(e LogEntry, kw string) bool {
	if strings.Contains(strings.ToLower(e.Message), kw) ||
		strings.Contains(strings.ToLower(e.Event), kw) ||
		strings.Contains(strings.ToLower(e.Component), kw) ||
		strings.Contains(strings.ToLower(e.TraceID), kw) ||
		strings.Contains(strings.ToLower(e.AuditID), kw) ||
		strings.Contains(strings.ToLower(e.ErrorCode), kw) {
		return true
	}
	for k, v := range e.Attrs {
		if strings.Contains(strings.ToLower(k), kw) {
			return true
		}
		if s, ok := v.(string); ok && strings.Contains(strings.ToLower(s), kw) {
			return true
		}
	}
	return false
}

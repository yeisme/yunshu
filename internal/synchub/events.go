package synchub

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// SyncCursorEvent announces a committed account cursor without exposing envelope contents.
type SyncCursorEvent struct {
	AccountID string `json:"account_id"`
	Cursor    int64  `json:"cursor"`
	ByDevice  string `json:"by_device"`
	SentAt    string `json:"sent_at"`
}

// EventBroker fans out hints to active subscribers. Its zero value is ready to use.
type EventBroker struct {
	mu       sync.RWMutex
	accounts map[string]map[chan SyncCursorEvent]struct{}
}

func NewEventBroker() *EventBroker { return &EventBroker{} }

func (b *EventBroker) Subscribe(accountID string) (<-chan SyncCursorEvent, func()) {
	ch := make(chan SyncCursorEvent, 16)
	b.mu.Lock()
	if b.accounts == nil {
		b.accounts = make(map[string]map[chan SyncCursorEvent]struct{})
	}
	if b.accounts[accountID] == nil {
		b.accounts[accountID] = make(map[chan SyncCursorEvent]struct{})
	}
	b.accounts[accountID][ch] = struct{}{}
	b.mu.Unlock()
	return ch, func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		b.removeLocked(accountID, ch)
	}
}

func (b *EventBroker) removeLocked(accountID string, ch chan SyncCursorEvent) {
	subs := b.accounts[accountID]
	if _, ok := subs[ch]; ok {
		delete(subs, ch)
		close(ch)
		if len(subs) == 0 {
			delete(b.accounts, accountID)
		}
	}
}

// Publish disconnects a subscriber whose queue is full. The watcher catches up
// from its durable pull cursor when the stream reconnects.
func (b *EventBroker) Publish(ev SyncCursorEvent) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for ch := range b.accounts[ev.AccountID] {
		select {
		case ch <- ev:
		default:
			b.removeLocked(ev.AccountID, ch)
		}
	}
}

func (b *EventBroker) SubscriberCount(accountID string) int {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return len(b.accounts[accountID])
}

func (h *hubHandler) handleEvents(w http.ResponseWriter, r *http.Request, p principal) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "YUNSHU_METHOD_NOT_ALLOWED", "GET required", false)
		return
	}
	if _, ok := w.(http.Flusher); !ok {
		writeError(w, http.StatusInternalServerError, "YUNSHU_INTERNAL_ERROR", "streaming unavailable", false)
		return
	}
	if srv, ok := r.Context().Value(http.ServerContextKey).(*http.Server); ok {
		h.shutdownOnce.Do(func() { srv.RegisterOnShutdown(func() { close(h.shutdown) }) })
	}
	ch, cancel := h.broker.Subscribe(p.UserID)
	defer cancel()
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	// Limit each write separately so an idle SSE request outlives the Hub's WriteTimeout.
	rc := http.NewResponseController(w)
	writeFrame := func(frame string) error {
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		deadline, _ := ctx.Deadline()
		_ = rc.SetWriteDeadline(deadline)
		defer rc.SetWriteDeadline(time.Time{})
		if _, err := io.WriteString(w, frame); err != nil {
			return err
		}
		return rc.Flush()
	}
	if writeFrame(": connected\n\n") != nil {
		return
	}
	heartbeat := time.NewTicker(h.heartbeat)
	defer heartbeat.Stop()
	token := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(r.Header.Get("Authorization")), "Bearer "))
	for {
		var frame string
		select {
		case <-r.Context().Done():
			return
		case <-h.shutdown:
			return
		case <-heartbeat.C:
			frame = ": ping\n\n"
		case ev, ok := <-ch:
			if !ok {
				return
			}
			data, err := json.Marshal(ev)
			if err != nil {
				return
			}
			frame = "event: sync_cursor\ndata: " + string(data) + "\n\n"
		}
		// A stream can outlive its access token or a device revocation.
		if _, err := h.authenticateAccessToken(r.Context(), token); err != nil {
			return
		}
		if writeFrame(frame) != nil {
			return
		}
	}
}

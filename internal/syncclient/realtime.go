package syncclient

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// WatcherOptions configures SSE realtime watching behavior.
type WatcherOptions struct {
	Debounce       time.Duration
	InitialBackoff time.Duration
	MaxBackoff     time.Duration
	OnEvent        func(RealtimeEvent)
	OnSynced       func(SyncResult, error)
}

// RealtimeWatcher maintains a resilient SSE connection to GET /v1/sync/events,
// triggers debounced PushPull when sync_head advances, and handles device_revoked immediately.
type RealtimeWatcher struct {
	client *Client
	opts   WatcherOptions

	mu      sync.Mutex
	cancel  context.CancelFunc
	done    chan struct{}
	running bool
}

// NewRealtimeWatcher creates an SSE watcher bound to client.
func NewRealtimeWatcher(client *Client, opts WatcherOptions) *RealtimeWatcher {
	if opts.Debounce <= 0 {
		opts.Debounce = 250 * time.Millisecond
	}
	if opts.InitialBackoff <= 0 {
		opts.InitialBackoff = 1 * time.Second
	}
	if opts.MaxBackoff <= 0 {
		opts.MaxBackoff = 30 * time.Second
	}
	return &RealtimeWatcher{
		client: client,
		opts:   opts,
	}
}

// Start launches the SSE watch loop in a background goroutine. Idempotent if already running.
func (w *RealtimeWatcher) Start(ctx context.Context) error {
	if w.client == nil {
		return errors.New("syncclient: watcher requires non-nil client")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	w.mu.Lock()
	if w.running {
		w.mu.Unlock()
		return nil
	}
	runCtx, cancel := context.WithCancel(ctx)
	w.cancel = cancel
	w.done = make(chan struct{})
	w.running = true
	w.mu.Unlock()

	go w.loop(runCtx)
	return nil
}

// Stop cancels the SSE stream and waits for the background goroutine to exit.
func (w *RealtimeWatcher) Stop() {
	w.mu.Lock()
	if !w.running {
		w.mu.Unlock()
		return
	}
	cancel := w.cancel
	done := w.done
	w.mu.Unlock()

	cancel()
	<-done
}

func (w *RealtimeWatcher) emit(ev RealtimeEvent) {
	if ev.OccurredAt == "" && w.client != nil && w.client.clock != nil {
		ev.OccurredAt = w.client.nowShanghai().Format(time.RFC3339)
	}
	if w.opts.OnEvent != nil {
		w.opts.OnEvent(ev)
	}
}

func (w *RealtimeWatcher) loop(ctx context.Context) {
	defer func() {
		w.mu.Lock()
		w.running = false
		close(w.done)
		w.mu.Unlock()
	}()

	triggerCh := make(chan struct{}, 1)
	go w.debounceSyncWorker(ctx, triggerCh)

	backoff := w.opts.InitialBackoff
	for {
		if ctx.Err() != nil {
			return
		}
		state, err := w.client.loadSyncState(ctx)
		if err != nil || state.HubID == "" || state.HubURL == "" || state.Status == "disconnected" || state.Status == "revoked" {
			return
		}
		connected, revoked, err := w.streamOnce(ctx, state, triggerCh)
		if revoked {
			return
		}
		if connected {
			backoff = w.opts.InitialBackoff
		}
		if err != nil && ctx.Err() == nil {
			w.emit(RealtimeEvent{
				Type:      "error",
				ProfileID: w.client.profileID,
				Error:     err.Error(),
			})
		}
		timer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		backoff = min(backoff*2, w.opts.MaxBackoff)
	}
}

func (w *RealtimeWatcher) debounceSyncWorker(ctx context.Context, triggerCh <-chan struct{}) {
	var timer *time.Timer
	var timerC <-chan time.Time
	for {
		select {
		case <-ctx.Done():
			if timer != nil {
				timer.Stop()
			}
			return
		case <-triggerCh:
			if timer == nil {
				timer = time.NewTimer(w.opts.Debounce)
				timerC = timer.C
			} else {
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
				timer.Reset(w.opts.Debounce)
			}
		case <-timerC:
			timer = nil
			timerC = nil
			res, err := w.client.PushPull(ctx)
			if w.opts.OnSynced != nil {
				w.opts.OnSynced(res, err)
			}
		}
	}
}

func (w *RealtimeWatcher) streamOnce(ctx context.Context, state localSyncState, triggerCh chan<- struct{}) (connected bool, revoked bool, err error) {
	// Zero overall HTTP timeout so SSE stream stays open indefinitely until cancelled.
	httpClient, err := w.client.httpClientForState(state, 0)
	if err != nil {
		return false, false, err
	}
	token, err := w.client.currentAccessToken(ctx, state)
	if err != nil {
		if errors.Is(err, ErrDeviceRevoked) {
			w.handleRevoked(ctx, state)
			return false, true, err
		}
		return false, false, err
	}

	endpoint := fmt.Sprintf("%s/v1/sync/events?profile_id=%s", state.HubURL, url.QueryEscape(w.client.profileID))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return false, false, err
	}
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("Cache-Control", "no-cache")
	req.Header.Set("Authorization", "Bearer "+token)

	resp, err := httpClient.Do(req)
	if err != nil {
		return false, false, err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusUnauthorized {
		body, _ := readBoundedBody(resp.Body, 4096)
		apiErr := decodeAPIError(resp.StatusCode, body)
		if errors.Is(apiErr, ErrDeviceRevoked) {
			w.handleRevoked(ctx, state)
			return false, true, apiErr
		}
		// Refresh once for next attempt.
		if _, rerr := w.client.refreshAccessToken(ctx, state); errors.Is(rerr, ErrDeviceRevoked) {
			w.handleRevoked(ctx, state)
			return false, true, rerr
		}
		return false, false, apiErr
	}
	if resp.StatusCode != http.StatusOK {
		body, _ := readBoundedBody(resp.Body, 4096)
		return false, false, decodeAPIError(resp.StatusCode, body)
	}

	connected = true
	w.emit(RealtimeEvent{
		Type:      "connected",
		ProfileID: w.client.profileID,
		DeviceID:  state.DeviceID,
	})

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 16*1024), 1024*1024)
	var eventName string
	var dataLines []string

	dispatch := func() bool {
		if eventName == "" && len(dataLines) == 0 {
			return false
		}
		rawData := strings.Join(dataLines, "\n")
		evType := eventName
		if evType == "" {
			evType = "message"
		}
		eventName = ""
		dataLines = dataLines[:0]

		switch evType {
		case "sync_head":
			var payload struct {
				ProfileID string `json:"profile_id"`
				HeadSeq   int64  `json:"head_seq"`
				DeviceID  string `json:"device_id"`
			}
			if err := json.Unmarshal([]byte(rawData), &payload); err == nil {
				w.emit(RealtimeEvent{
					Type:      "sync_head",
					ProfileID: payload.ProfileID,
					HeadSeq:   payload.HeadSeq,
					DeviceID:  payload.DeviceID,
				})
				if payload.DeviceID == "" || payload.DeviceID != state.DeviceID {
					select {
					case triggerCh <- struct{}{}:
					default:
					}
				}
			}
		case "device_revoked":
			w.handleRevoked(ctx, state)
			return true
		}
		return false
	}

	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			if dispatch() {
				return connected, true, nil
			}
			continue
		}
		if strings.HasPrefix(line, ":") {
			// SSE keepalive comment (e.g. ": keepalive").
			continue
		}
		field, val, hasColon := strings.Cut(line, ":")
		if hasColon && strings.HasPrefix(val, " ") {
			val = val[1:]
		}
		switch field {
		case "event":
			eventName = strings.TrimSpace(val)
		case "data":
			dataLines = append(dataLines, val)
		}
	}
	if dispatch() {
		return connected, true, nil
	}
	return connected, false, scanner.Err()
}

func (w *RealtimeWatcher) handleRevoked(ctx context.Context, state localSyncState) {
	w.client.markRevoked(ctx, state)
	w.emit(RealtimeEvent{
		Type:      "device_revoked",
		ProfileID: w.client.profileID,
		DeviceID:  state.DeviceID,
	})
}

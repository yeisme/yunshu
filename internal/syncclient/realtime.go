package syncclient

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strings"
	"sync"
	"time"
)

type RealtimeStatus struct {
	Running           bool   `json:"running"`
	Connected         bool   `json:"connected"`
	LastEventAt       string `json:"last_event_at,omitempty"`
	LastCursor        int64  `json:"last_cursor"`
	LastError         string `json:"last_error,omitempty"`
	ReconnectAttempts int    `json:"reconnect_attempts"`
	AutoPushEnabled   bool   `json:"auto_push_enabled"`
}

// RealtimeWatcher uses SSE as a wakeup signal. PushPull owns the durable cursors.
type RealtimeWatcher struct {
	client *Client
	mu     sync.Mutex
	status RealtimeStatus
	cancel context.CancelFunc
	done   chan struct{}
	local  chan struct{}
}

func NewRealtimeWatcher(c *Client) *RealtimeWatcher { return &RealtimeWatcher{client: c} }

// Start is idempotent while the watcher is running.
func (w *RealtimeWatcher) Start(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.status.Running {
		return nil
	}
	ctx, w.cancel = context.WithCancel(ctx)
	w.done = make(chan struct{})
	w.local = make(chan struct{}, 1)
	w.status = RealtimeStatus{Running: true, AutoPushEnabled: true}
	go w.run(ctx, w.cancel, w.local)
	return nil
}

// Stop waits for the reader, any in-flight sync, and their timers to finish.
func (w *RealtimeWatcher) Stop() {
	w.mu.Lock()
	if w.cancel == nil {
		w.mu.Unlock()
		return
	}
	w.cancel()
	done := w.done
	w.mu.Unlock()
	<-done
}

func signalRealtime(ch chan<- struct{}) {
	select {
	case ch <- struct{}{}:
	default:
	}
}

// NotifyLocalWrite can be called after a commit, including while a sync is running.
func (w *RealtimeWatcher) NotifyLocalWrite() {
	w.mu.Lock()
	defer w.mu.Unlock()
	signalRealtime(w.local)
}

func (w *RealtimeWatcher) Status() RealtimeStatus {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.status
}

const (
	remoteDebounce = 150 * time.Millisecond
	localDebounce  = 500 * time.Millisecond
)

func (w *RealtimeWatcher) run(ctx context.Context, cancel context.CancelFunc, local <-chan struct{}) {
	remote := make(chan struct{}, 1)
	readerDone := make(chan struct{})
	go func() {
		defer close(readerDone)
		w.subscribe(ctx, remote)
	}()
	defer func() {
		cancel()
		<-readerDone
		w.mu.Lock()
		defer w.mu.Unlock()
		w.status.Running = false
		w.status.AutoPushEnabled = false
		w.status.Connected = false
		w.local, w.cancel = nil, nil
		close(w.done)
	}()

	// The Store also receives writes from callers without a notification hook.
	// Probe its indexed changelog head; sync metadata writes never schedule a push.
	poll := time.NewTicker(localDebounce)
	defer poll.Stop()
	var seen int64
	retry := 0
	var remoteDue, localDue <-chan time.Time
	for ctx.Err() == nil {
		select {
		case <-ctx.Done():
			return
		case <-local:
			localDue = time.After(localDebounce)
			continue
		case <-remote:
			remoteDue = time.After(remoteDebounce)
			continue
		case <-poll.C:
			cursor, err := w.client.pendingLocalCursor(ctx, seen)
			if err != nil {
				if ctx.Err() == nil {
					w.mu.Lock()
					w.status.LastError = err.Error()
					w.mu.Unlock()
				}
				// database/sql reports a closed DB without an exported sentinel.
				// A profile switch closes the previous store permanently.
				if strings.Contains(err.Error(), "database is closed") {
					return
				}
				continue
			}
			if cursor > seen {
				seen = cursor
				if localDue == nil {
					localDue = time.After(localDebounce)
				}
			}
			continue
		case <-localDue:
		case <-remoteDue:
		}
		localDue, remoteDue = nil, nil
		_, err := w.client.PushPull(ctx)
		w.mu.Lock()
		if err != nil && ctx.Err() == nil {
			w.status.LastError = err.Error()
			// Preserve the pending wake when the HTTP round trip fails while
			// the SSE stream is still healthy.
			localDue = time.After(reconnectBackoff[retry])
			retry = min(retry+1, len(reconnectBackoff)-1)
		} else if err == nil {
			retry = 0
			if w.status.Connected {
				w.status.LastError = ""
			}
		}
		w.mu.Unlock()
	}
}

var reconnectBackoff = [...]time.Duration{time.Second, 2 * time.Second, 5 * time.Second, 15 * time.Second, 30 * time.Second}

func (w *RealtimeWatcher) subscribe(ctx context.Context, remote chan<- struct{}) {
	retry := false
	step := 0
	for ctx.Err() == nil {
		healthy, err := w.readStream(ctx, remote, retry)
		if ctx.Err() != nil {
			return
		}
		w.mu.Lock()
		w.status.Connected = false
		w.status.ReconnectAttempts++
		w.status.LastError = err.Error()
		w.mu.Unlock()
		if healthy {
			step = 0
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(reconnectBackoff[step]):
		}
		step = min(step+1, len(reconnectBackoff)-1)
		retry = true
	}
}

func (w *RealtimeWatcher) readStream(ctx context.Context, remote chan<- struct{}, catchUp bool) (bool, error) {
	c := w.client
	c.mu.Lock()
	base := c.serverURL
	if base == "" {
		c.mu.Unlock()
		return false, errors.New("syncclient: server URL is not configured")
	}
	token, err := c.ensureAccessTokenLocked(ctx)
	account, device := c.userID, c.deviceID
	c.mu.Unlock()
	if err != nil {
		return false, err
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/v1/sync/events", nil)
	if err != nil {
		return false, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "text/event-stream")
	// Preserve proxy, TLS, cookies and redirect policy. The configured timeout
	// bounds the handshake only; a healthy response body can live indefinitely.
	configured := c.currentHTTPClient()
	stream := http.Client{Transport: configured.Transport, Jar: configured.Jar, CheckRedirect: configured.CheckRedirect}
	var timer *time.Timer
	if configured.Timeout > 0 {
		timer = time.AfterFunc(configured.Timeout, cancel)
	}
	resp, err := stream.Do(req)
	if timer != nil {
		timer.Stop()
	}
	if err != nil {
		return false, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized {
		// The next handshake goes through normal refresh rotation. A concurrent
		// PushPull may already have replaced the rejected access token.
		c.mu.Lock()
		if current, _ := c.custody.AccessToken(c.now()); c.serverURL == base && current == token {
			c.custody.ClearAccessToken()
		}
		c.mu.Unlock()
	}
	if resp.StatusCode != http.StatusOK {
		return false, fmt.Errorf("sync events: HTTP %d", resp.StatusCode)
	}
	if media, _, _ := mime.ParseMediaType(resp.Header.Get("Content-Type")); media != "text/event-stream" {
		return false, errors.New("sync events: expected text/event-stream")
	}
	w.mu.Lock()
	w.status.Connected = true
	w.status.LastError = ""
	w.mu.Unlock()
	if catchUp {
		signalRealtime(remote)
	}

	var event string
	var data strings.Builder
	healthy := false
	scanner := bufio.NewScanner(resp.Body)
	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			var ev struct {
				AccountID string `json:"account_id"`
				Cursor    int64  `json:"cursor"`
				ByDevice  string `json:"by_device"`
			}
			if event == "sync_cursor" && json.Unmarshal([]byte(data.String()), &ev) == nil && ev.Cursor > 0 && ev.AccountID == account && ev.ByDevice != "" && ev.ByDevice != device {
				w.mu.Lock()
				w.status.LastCursor = max(w.status.LastCursor, ev.Cursor)
				w.status.LastEventAt = c.nowRFC3339()
				w.mu.Unlock()
				signalRealtime(remote)
				healthy = true
			}
			event = ""
			data.Reset()
			continue
		}
		field, value, _ := strings.Cut(line, ":")
		value = strings.TrimPrefix(value, " ")
		switch field {
		case "event":
			event = value
		case "data":
			if data.Len()+len(value)+1 > bufio.MaxScanTokenSize {
				return healthy, errors.New("sync events: oversized frame")
			}
			data.WriteString(value)
			data.WriteByte('\n')
		case "":
			if value == "ping" {
				healthy = true
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return healthy, err
	}
	return healthy, io.EOF
}

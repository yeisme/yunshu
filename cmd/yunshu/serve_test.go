package main

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/synchub"
)

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestServeCommandJSONAndGracefulShutdown(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	var out, errOut syncBuffer
	hubDir := t.TempDir()

	done := make(chan int, 1)
	go func() {
		done <- runYunshu(ctx, []string{"serve", "--addr", "127.0.0.1:0", "--hub-dir", hubDir, "--json"}, cli.Options{
			Stdout: &out,
			Stderr: &errOut,
			Clock: func() time.Time {
				return time.Date(2026, 4, 15, 10, 30, 0, 0, model.Shanghai)
			},
		})
	}()

	// Wait briefly for the status JSON line to be emitted
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if strings.Contains(out.String(), "\n") {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	cancel()

	code := <-done
	if code != cli.ExitOK {
		t.Fatalf("serve exit code = %d, stderr=%q, stdout=%q", code, errOut.String(), out.String())
	}

	var st synchub.HubStatus
	if err := json.Unmarshal([]byte(strings.TrimSpace(out.String())), &st); err != nil {
		t.Fatalf("unmarshal serve status JSON: %v (raw=%q)", err, out.String())
	}
	if !st.Running || len(st.ReachableURLs) == 0 {
		t.Fatalf("unexpected serve HubStatus: %+v", st)
	}
}

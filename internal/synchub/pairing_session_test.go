package synchub

import (
	"regexp"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const pairingTestURL = "http://192.168.1.2:8787"

func TestPairingCodeLifecycle(t *testing.T) {
	now := time.Unix(1000, 123).UTC()
	c := NewPairingController(func() time.Time { return now })
	for _, state := range []string{"approved", "rejected"} {
		session, err := c.CreateCode(pairingTestURL, "sha256:test")
		if err != nil || !regexp.MustCompile(`^[0-9]{6}$`).MatchString(session.Code) || session.Formatted != session.Code[:3]+"-"+session.Code[3:] || session.Used || session.HubURL != pairingTestURL || session.CreatedAt != formatTime(now) || session.ExpiresAt != formatTime(now.Add(5*time.Minute)) {
			t.Fatalf("session = %+v, %v", session, err)
		}
		now = now.Add(time.Second)
		req, err := c.SubmitCode(session.Formatted, "phone", "10.1.1.1")
		if err != nil || req.RequestID == "" || req.State != "pending" || req.Code != session.Code || req.DeviceName != "phone" || req.ClientIP != "10.1.1.1" || req.Fingerprint != session.Fingerprint || req.CreatedAt != formatTime(now) || req.ExpiresAt != session.ExpiresAt {
			t.Fatalf("submitted = %+v, %v", req, err)
		}
		pending := c.ListPending()
		if len(pending) != 1 || pending[0] != req {
			t.Fatalf("pending = %+v", pending)
		}
		pending[0].RequestID = "mutable copy"
		decide := c.Approve
		if state == "rejected" {
			decide = c.Reject
		}
		got, err := decide(req.RequestID)
		req.State = state
		if err != nil || got != req || len(c.ListPending()) != 0 {
			t.Fatalf("decision = %+v, %v", got, err)
		}
		if _, err := c.SubmitCode(session.Code, "again", ""); err == nil {
			t.Fatal("accepted spent code")
		}
		if _, err := decide(req.RequestID); err == nil {
			t.Fatal("accepted second decision")
		}
	}
	for _, id := range []string{"", "unknown"} {
		if _, err := c.Approve(id); err == nil {
			t.Errorf("approved %q", id)
		}
		if _, err := c.Reject(id); err == nil {
			t.Errorf("rejected %q", id)
		}
	}
}

func TestPairingCodeExpiry(t *testing.T) {
	now := time.Unix(1000, 123).UTC()
	c := NewPairingController(func() time.Time { return now })
	create := func() PairingCodeSession {
		t.Helper()
		code, err := c.CreateCode(pairingTestURL, "")
		if err != nil {
			t.Fatal(err)
		}
		return code
	}
	unused, first, second := create(), create(), create()
	now = now.Add(5*time.Minute - time.Nanosecond)
	req, err := c.SubmitCode(first.Code, "one", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.SubmitCode(second.Code, "two", ""); err != nil {
		t.Fatal(err)
	}
	now = now.Add(time.Nanosecond)
	if _, err := c.SubmitCode(unused.Code, "late", ""); err == nil {
		t.Fatal("accepted expired code at deadline")
	}
	if got, err := c.Approve(req.RequestID); err == nil || got.State != "expired" {
		t.Fatalf("expired request: %+v, %v", got, err)
	}
	if pending := c.ListPending(); len(pending) != 0 {
		t.Fatalf("expired requests listed: %+v", pending)
	}
}

func TestPairingCodeCapacity(t *testing.T) {
	now := time.Unix(1000, 0).UTC()
	c := NewPairingController(func() time.Time { return now })
	var session PairingCodeSession
	for range 10 {
		var err error
		session, err = c.CreateCode(pairingTestURL, "")
		if err != nil {
			t.Fatal(err)
		}
	}
	if _, err := c.CreateCode(pairingTestURL, ""); err == nil {
		t.Fatal("issued an eleventh active code")
	}
	if _, err := c.SubmitCode(session.Code, "phone", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := c.CreateCode(pairingTestURL, ""); err != nil {
		t.Fatalf("used code retained an active slot: %v", err)
	}
	now = now.Add(5 * time.Minute)
	if _, err := c.CreateCode(pairingTestURL, ""); err != nil {
		t.Fatalf("expired codes retained active slots: %v", err)
	}
}

func TestPairingCodeRejectsCredentialBearingURLs(t *testing.T) {
	c := NewPairingController(func() time.Time { return time.Unix(1000, 0).UTC() })
	for _, u := range []string{"", "http://user@hub", pairingTestURL + "?token=x", pairingTestURL + "#fragment"} {
		if _, err := c.CreateCode(u, ""); err == nil {
			t.Errorf("accepted %q", u)
		}
	}
}

func TestPairingCodeConcurrentSubmissionAndDecision(t *testing.T) {
	c := NewPairingController(func() time.Time { return time.Unix(1000, 0).UTC() })
	code, err := c.CreateCode(pairingTestURL, "")
	if err != nil {
		t.Fatal(err)
	}
	var submitted, decided atomic.Int32
	var wg sync.WaitGroup
	for range 32 {
		wg.Go(func() {
			if _, err := c.SubmitCode(code.Code, "phone", ""); err == nil {
				submitted.Add(1)
			}
		})
	}
	wg.Wait()
	pending := c.ListPending()
	if submitted.Load() != 1 || len(pending) != 1 {
		t.Fatalf("%d submissions, queue = %v", submitted.Load(), pending)
	}
	for i := range 32 {
		wg.Go(func() {
			decide := c.Approve
			if i%2 == 0 {
				decide = c.Reject
			}
			if _, err := decide(pending[0].RequestID); err == nil {
				decided.Add(1)
			}
		})
	}
	wg.Wait()
	if decided.Load() != 1 || len(c.ListPending()) != 0 {
		t.Fatalf("%d decisions, queue = %v", decided.Load(), c.ListPending())
	}
}

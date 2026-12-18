package synchub

import (
	"testing"
	"time"
)

func TestRateLimitBucketCapacityAndRefill(t *testing.T) {
	clk := newFakeClock()
	limiter := newRequestRateLimiter(clk.Now)

	// Capacity is 6: six requests pass, the seventh is denied for ~10s.
	for i := 0; i < 6; i++ {
		if allowed, wait := limiter.Allow("tok:atk_1"); !allowed || wait != 0 {
			t.Fatalf("request %d allowed=%v wait=%v", i+1, allowed, wait)
		}
	}
	allowed, wait := limiter.Allow("tok:atk_1")
	if allowed {
		t.Fatal("7th request must be denied")
	}
	if wait < 9*time.Second || wait > 10*time.Second {
		t.Fatalf("wait = %v, want about 10s", wait)
	}

	// 10s refills exactly one token.
	clk.Advance(10 * time.Second)
	if allowed, _ := limiter.Allow("tok:atk_1"); !allowed {
		t.Fatal("expected one refilled token to be allowed")
	}
	if allowed, _ := limiter.Allow("tok:atk_1"); allowed {
		t.Fatal("only one token should have refilled")
	}

	// Keys are independent.
	if allowed, _ := limiter.Allow("tok:atk_2"); !allowed {
		t.Fatal("independent key must not share the bucket")
	}

	// Buckets cap at capacity after a long idle period.
	clk.Advance(time.Hour)
	for i := 0; i < 6; i++ {
		if allowed, _ := limiter.Allow("tok:atk_2"); !allowed {
			t.Fatalf("capped bucket request %d denied", i+1)
		}
	}
	if allowed, _ := limiter.Allow("tok:atk_2"); allowed {
		t.Fatal("bucket must not exceed capacity")
	}
}

func TestRateLimitBucketIdleReclaim(t *testing.T) {
	clk := newFakeClock()
	limiter := newRequestRateLimiter(clk.Now)

	if allowed, _ := limiter.Allow("dev:dev_1"); !allowed {
		t.Fatal("first request denied")
	}
	if len(limiter.byKey) != 1 {
		t.Fatalf("buckets = %d", len(limiter.byKey))
	}
	clk.Advance(11 * time.Minute)
	// Any call triggers the idle sweep for buckets seen >= 10 minutes ago.
	if allowed, _ := limiter.Allow("dev:dev_2"); !allowed {
		t.Fatal("second device denied")
	}
	if _, ok := limiter.byKey["dev:dev_1"]; ok {
		t.Fatal("idle bucket was not reclaimed")
	}
}

func TestRateLimitCustomCapacityAndRetryAfterRounding(t *testing.T) {
	clk := newFakeClock()
	custom := NewRequestRateLimiter(clk.Now, 2, 0.5)
	if ok, _ := custom.Allow("ip:1.2.3.4"); !ok {
		t.Fatal("1st request denied")
	}
	if ok, _ := custom.Allow("ip:1.2.3.4"); !ok {
		t.Fatal("2nd request denied")
	}
	if ok, wait := custom.Allow("ip:1.2.3.4"); ok || wait != 2*time.Second {
		t.Fatalf("3rd request = (%v, %v), want (false, 2s)", ok, wait)
	}

	cases := []struct {
		d    time.Duration
		want string
	}{
		{0, "1"},
		{500 * time.Millisecond, "1"},
		{1 * time.Second, "1"},
		{10 * time.Second, "10"},
		{10500 * time.Millisecond, "11"},
	}
	for _, tc := range cases {
		if got := RetryAfterSeconds(tc.d); got != tc.want {
			t.Fatalf("RetryAfterSeconds(%v) = %q, want %q", tc.d, got, tc.want)
		}
	}
}

package synchub

import (
	"math"
	"strconv"
	"sync"
	"time"
)

type tokenBucket struct {
	tokens float64
	last   time.Time
	seen   time.Time
}

// RequestRateLimiter is a keyed token-bucket rate limiter shared by login
// challenges, device login endpoints, quick capture, and Security Sentinel.
type RequestRateLimiter struct {
	mu               sync.Mutex
	clock            func() time.Time
	byKey            map[string]*tokenBucket
	capacity, refill float64
	idleTTL          time.Duration
}

// NewRequestRateLimiter constructs a token-bucket rate limiter with the given
// burst capacity and refill rate (tokens per second).
func NewRequestRateLimiter(clock func() time.Time, capacity, refillPerSec float64) *RequestRateLimiter {
	if capacity <= 0 {
		capacity = 6
	}
	if refillPerSec <= 0 {
		refillPerSec = 0.1
	}
	return &RequestRateLimiter{
		clock:    clock,
		byKey:    make(map[string]*tokenBucket),
		capacity: capacity,
		refill:   refillPerSec,
		idleTTL:  10 * time.Minute,
	}
}

type requestRateLimiter = RequestRateLimiter

func newRequestRateLimiter(clock func() time.Time) *requestRateLimiter {
	return NewRequestRateLimiter(clock, 6, 0.1)
}

// Allow consumes one token for key if available, or returns false along with
// the wait duration until the next token is ready.
func (l *RequestRateLimiter) Allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.clock()
	for k, b := range l.byKey {
		if now.Sub(b.seen) >= l.idleTTL {
			delete(l.byKey, k)
		}
	}
	b := l.byKey[key]
	if b == nil {
		b = &tokenBucket{tokens: l.capacity, last: now}
		l.byKey[key] = b
	}
	if d := now.Sub(b.last); d > 0 {
		b.tokens = math.Min(l.capacity, b.tokens+d.Seconds()*l.refill)
		b.last = now
	}
	b.seen = now
	if b.tokens >= 1 {
		b.tokens--
		return true, 0
	}
	wait := time.Duration(math.Ceil((1-b.tokens)/l.refill)) * time.Second
	return false, wait
}

// RetryAfterSeconds renders a duration as the smallest whole second >= d (min 1).
func RetryAfterSeconds(d time.Duration) string {
	n := int(d / time.Second)
	if d%time.Second != 0 {
		n++
	}
	if n < 1 {
		n = 1
	}
	return strconv.Itoa(n)
}

func retryAfterSeconds(d time.Duration) string {
	return RetryAfterSeconds(d)
}

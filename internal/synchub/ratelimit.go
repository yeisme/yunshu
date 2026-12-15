package synchub

import (
	"math"
	"sync"
	"time"
)

type tokenBucket struct {
	tokens float64
	last   time.Time
	seen   time.Time
}
type requestRateLimiter struct {
	mu               sync.Mutex
	clock            func() time.Time
	byKey            map[string]*tokenBucket
	capacity, refill float64
}

func newRequestRateLimiter(clock func() time.Time) *requestRateLimiter {
	return &requestRateLimiter{clock: clock, byKey: make(map[string]*tokenBucket), capacity: 6, refill: .1}
}
func (l *requestRateLimiter) Allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.clock()
	for k, b := range l.byKey {
		if now.Sub(b.seen) >= 10*time.Minute {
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

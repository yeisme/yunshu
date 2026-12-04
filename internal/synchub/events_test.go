package synchub

import (
	"sync"
	"testing"
	"time"
)

func TestEventBrokerDropsSlowSubscriberAndIsolatesAccounts(t *testing.T) {
	broker := NewEventBroker()
	slow, cancelSlow := broker.Subscribe("a")
	other, cancelOther := broker.Subscribe("b")
	defer cancelOther()
	if cap(slow) != 16 {
		t.Fatalf("queue capacity = %d", cap(slow))
	}
	for i := range cap(slow) {
		broker.Publish(SyncCursorEvent{AccountID: "a", Cursor: int64(i + 1)})
	}
	fast, cancelFast := broker.Subscribe("a")
	defer cancelFast()
	done := make(chan struct{})
	go func() {
		broker.Publish(SyncCursorEvent{AccountID: "a", Cursor: 17})
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(500 * time.Millisecond):
		t.Fatal("full subscriber blocked Publish")
	}
	if broker.SubscriberCount("a") != 1 || broker.SubscriberCount("b") != 1 {
		t.Fatal("expected only the slow subscriber to be dropped")
	}
	if ev := <-fast; ev.Cursor != 17 {
		t.Fatalf("active subscriber received %+v", ev)
	}
	select {
	case ev := <-other:
		t.Fatalf("wrong account received %+v", ev)
	default:
	}
	for i := range cap(slow) {
		if ev := <-slow; ev.Cursor != int64(i+1) {
			t.Fatalf("buffered event %d = %+v", i, ev)
		}
	}
	if _, ok := <-slow; ok {
		t.Fatal("evicted subscription still open")
	}
	cancelSlow()
	cancelSlow()
	cancelFast()
	if broker.SubscriberCount("a") != 0 {
		t.Fatal("canceled subscriber retained")
	}
}

func TestEventBrokerConcurrentPublishAndCancel(t *testing.T) {
	var broker EventBroker
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			for i := range 100 {
				_, cancel := broker.Subscribe("one")
				broker.Publish(SyncCursorEvent{AccountID: "one", Cursor: int64(i)})
				cancel()
			}
		})
	}
	wg.Wait()
	if broker.SubscriberCount("one") != 0 {
		t.Fatal("concurrent cancel retained subscribers")
	}
}

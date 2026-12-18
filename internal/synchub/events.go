package synchub

import (
	"sync"
)

// SSE event type names emitted by /v1/sync/events and /api/events.
const (
	EventSyncHead             = "sync_head"
	EventDeviceRevoked        = "device_revoked"
	EventWorkspaceChanged     = "workspace_changed"
	EventDeviceLoginRequested = "device_login_requested"
	EventApprovalRequested    = "approval_requested"
	EventApprovalDecided      = "approval_decided"
	EventAgentHeartbeat       = "agent_heartbeat"
	EventRoutineRunUpdated    = "routine_run_updated"
	EventSecurityAlert        = "security_alert"
)

// Event represents a real-time notification pushed over SSE.
type Event struct {
	Type      string `json:"type"`
	ProfileID string `json:"profile_id,omitempty"`
	DeviceID  string `json:"device_id,omitempty"`
	Payload   any    `json:"payload"`
}

type subscriber struct {
	id        uint64
	profileID string
	ch        chan Event
}

// EventBroker fans out sync and workspace mutation events to active SSE subscribers.
type EventBroker struct {
	mu     sync.RWMutex
	nextID uint64
	subs   map[uint64]*subscriber
	done   chan struct{}
	closed bool
}

// NewEventBroker creates a new SSE EventBroker.
func NewEventBroker() *EventBroker {
	return &EventBroker{
		subs: make(map[uint64]*subscriber),
		done: make(chan struct{}),
	}
}

// Subscribe registers a listener (filtering by profileID when non-empty).
func (b *EventBroker) Subscribe(profileID string) (<-chan Event, func()) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		ch := make(chan Event)
		close(ch)
		return ch, func() {}
	}
	b.nextID++
	id := b.nextID
	ch := make(chan Event, 32)
	b.subs[id] = &subscriber{id: id, profileID: profileID, ch: ch}
	return ch, func() {
		b.mu.Lock()
		defer b.mu.Unlock()
		if sub, ok := b.subs[id]; ok {
			delete(b.subs, id)
			close(sub.ch)
		}
	}
}

// Publish sends an event to all matching subscribers without blocking slow consumers.
func (b *EventBroker) Publish(ev Event) {
	b.mu.RLock()
	defer b.mu.RUnlock()
	if b.closed {
		return
	}
	for _, sub := range b.subs {
		if sub.profileID != "" && ev.ProfileID != "" && sub.profileID != ev.ProfileID {
			continue
		}
		select {
		case sub.ch <- ev:
		default:
			// Drop oldest queued event if subscriber buffer is saturated.
			select {
			case <-sub.ch:
			default:
			}
			select {
			case sub.ch <- ev:
			default:
			}
		}
	}
}

// Close closes the broker's shutdown channel and unregisters all subscribers.
func (b *EventBroker) Close() {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return
	}
	b.closed = true
	close(b.done)
	for id, sub := range b.subs {
		delete(b.subs, id)
		close(sub.ch)
	}
}

// Done returns a channel closed when the broker is shut down.
func (b *EventBroker) Done() <-chan struct{} {
	return b.done
}

// Package hub fans daemon events out to SSE subscribers.
package hub

import (
	"sync"
	"time"
)

type Event struct {
	Topic   string
	Payload any
	At      time.Time
}

type Subscription struct {
	Ch chan Event
}

type Hub struct {
	mu   sync.Mutex
	subs map[*Subscription]bool
}

func New() *Hub { return &Hub{subs: map[*Subscription]bool{}} }

func (h *Hub) Subscribe() *Subscription {
	s := &Subscription{Ch: make(chan Event, 64)}
	h.mu.Lock()
	h.subs[s] = true
	h.mu.Unlock()
	return s
}

func (h *Hub) Unsubscribe(s *Subscription) {
	h.mu.Lock()
	delete(h.subs, s)
	h.mu.Unlock()
	close(s.Ch)
}

func (h *Hub) Publish(topic string, payload any) {
	ev := Event{Topic: topic, Payload: payload, At: time.Now()}
	h.mu.Lock()
	defer h.mu.Unlock()
	for s := range h.subs {
		select {
		case s.Ch <- ev:
		default: // slow consumer: drop, client will resync on gap
		}
	}
}

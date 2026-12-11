package api

// Per-IP login throttle. The argon2id verification is deliberately expensive
// (~100 ms), which slows one honest client by nothing but multiplies under a
// brute-force fleet: N parallel guesses = N×CPU. This guard (a) serialises
// attempts per IP — one verification in flight, concurrent guesses get 429 —
// and (b) locks the IP for progressively longer after repeated failures,
// never for a first-timer typo. State is in-memory: a restart clearing it is
// acceptable (the attacker must still win argon2 races per boot).

import (
	"net"
	"net/http"
	"sync"
	"time"
)

type loginAttempt struct {
	failures int
	until    time.Time // lockout end
	busy     bool
	last     time.Time
}

type loginGuard struct {
	mu sync.Mutex
	m  map[string]*loginAttempt
}

func newLoginGuard() *loginGuard { return &loginGuard{m: map[string]*loginAttempt{}} }

func loginIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// acquire takes the per-IP slot. It reports how long the caller must wait
// (locked) or whether the slot is busy; nil = proceed and call release().
func (g *loginGuard) acquire(ip string) (release func(), wait time.Duration) {
	g.mu.Lock()
	defer g.mu.Unlock()
	a := g.m[ip]
	now := time.Now()
	if a == nil {
		a = &loginAttempt{}
		g.m[ip] = a
	}
	if now.Sub(a.last) > time.Hour { // forget stale history
		a.failures, a.until = 0, time.Time{}
	}
	if now.Before(a.until) {
		return nil, a.until.Sub(now)
	}
	if a.busy {
		return nil, 250 * time.Millisecond
	}
	a.busy = true
	return func() {
		g.mu.Lock()
		a.busy = false
		g.mu.Unlock()
	}, 0
}

// failure records a bad credential and extends the lockout.
func (g *loginGuard) failure(ip string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	a := g.m[ip]
	if a == nil {
		a = &loginAttempt{}
		g.m[ip] = a
	}
	a.failures++
	a.last = time.Now()
	switch {
	case a.failures >= 10:
		a.until = time.Now().Add(10 * time.Minute)
	case a.failures >= 6:
		a.until = time.Now().Add(2 * time.Minute)
	case a.failures >= 4:
		a.until = time.Now().Add(20 * time.Second)
	}
}

func (g *loginGuard) success(ip string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	delete(g.m, ip)
}

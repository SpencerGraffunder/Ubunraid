package auth

import (
	"encoding/base64"
	"strings"
	"testing"
)

func newStore(t *testing.T) *Store {
	t.Helper()
	dir := t.TempDir()
	a, err := Load(dir + "/passwd")
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if err := a.SetPassword("correct horse"); err != nil {
		t.Fatalf("SetPassword: %v", err)
	}
	return a
}

// Issue #19: sessions never expire. A freshly issued token validates, and
// its body carries no exp component at all.
func TestTokenHasNoExpiry(t *testing.T) {
	a := newStore(t)
	tok := a.IssueToken("root")

	user, ok := a.ValidUser(tok)
	if !ok || user != "root" {
		t.Fatalf("fresh token rejected: user=%q ok=%v", user, ok)
	}

	i := strings.LastIndex(tok, ".")
	body, err := base64.RawURLEncoding.DecodeString(tok[:i])
	if err != nil {
		t.Fatalf("token body not base64: %v", err)
	}
	if f := strings.Split(string(body), "|"); len(f) != 2 {
		t.Errorf("token body = %q, want user|nonce (no exp), got %d fields", body, len(f))
	}
}

// Acceptance from the issue: a token minted by 0.1.0 whose 30-day exp has
// long passed (the "move the clock 60 days" scenario) must still authenticate.
func TestLegacyExpiredTokenStillValid(t *testing.T) {
	a := newStore(t)
	body := "root|1|deadbeef" // exp=1 — expired in 1970
	tok := base64.RawURLEncoding.EncodeToString([]byte(body)) + "." + a.sign(body)

	user, ok := a.ValidUser(tok)
	if !ok || user != "root" {
		t.Errorf("legacy expired token rejected: user=%q ok=%v (must survive any clock)", user, ok)
	}
}

// Credential rotation is still a hard session cut (Unraid semantics, kept
// per the issue): the signing key mixes in the current hash.
func TestPasswordRotationInvalidatesSessions(t *testing.T) {
	a := newStore(t)
	tok := a.IssueToken("root")
	if _, ok := a.ValidUser(tok); !ok {
		t.Fatal("token rejected before rotation")
	}
	if err := a.SetPassword("battery staple"); err != nil {
		t.Fatalf("SetPassword: %v", err)
	}
	if _, ok := a.ValidUser(tok); ok {
		t.Error("token still valid after password rotation (must be revoked)")
	}
	if _, ok := a.ValidUser(a.IssueToken("root")); !ok {
		t.Error("freshly issued token rejected after rotation")
	}
}

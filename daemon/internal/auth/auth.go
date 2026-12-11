// Package auth: single admin ("root") credential (argon2id) + HMAC session
// cookies. Mirrors Unraid 7.4.1's bootstrap: with no password set the UI
// forces one (with an explicit run-unprotected opt-out).
package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/argon2"
)

const (
	CookieName   = "ubunraid_session"
	sessionTTL   = 30 * 24 * time.Hour
	argonTime    = 3
	argonMemory  = 64 * 1024
	argonThreads = 2
	keyLen       = 32
)

type Store struct {
	mu       sync.Mutex
	password []byte // argon2 hash (nil = unset)
	salt     []byte
	master   []byte // HMAC key for session tokens
	path     string
}

// Load reads the credential file; missing file = unset password.
func Load(path string) (*Store, error) {
	a := &Store{path: path}
	a.master = machineKey(path + ".hmac")
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return a, nil
	}
	if err != nil {
		return nil, err
	}
	parts := strings.Split(strings.TrimSpace(string(b)), ":")
	if len(parts) != 2 {
		return nil, errors.New("corrupt credential file")
	}
	if a.salt, err = hex.DecodeString(parts[0]); err != nil {
		return nil, err
	}
	if a.password, err = hex.DecodeString(parts[1]); err != nil {
		return nil, err
	}
	return a, nil
}

func (a *Store) IsSet() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.password != nil
}

func (a *Store) SetPassword(pw string) error {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return err
	}
	hash := argon2.IDKey([]byte(pw), salt, argonTime, argonMemory, argonThreads, keyLen)
	a.mu.Lock()
	a.password, a.salt = hash, salt
	a.mu.Unlock()
	content := hex.EncodeToString(salt) + ":" + hex.EncodeToString(hash) + "\n"
	tmp := a.path + ".tmp"
	if err := os.WriteFile(tmp, []byte(content), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, a.path)
}

func (a *Store) Check(user, pw string) bool {
	if user != "root" {
		return false
	}
	a.mu.Lock()
	stored, salt := a.password, a.salt
	a.mu.Unlock()
	if stored == nil {
		return false
	}
	got := argon2.IDKey([]byte(pw), salt, argonTime, argonMemory, argonThreads, keyLen)
	return subtle.ConstantTimeCompare(stored, got) == 1
}

// ---------- sessions ----------

func (a *Store) IssueToken(user string) string {
	exp := time.Now().Add(sessionTTL).Unix()
	body := user + "|" + itoa64(exp) + "|" + nonce()
	mac := a.sign(body)
	return base64.RawURLEncoding.EncodeToString([]byte(body)) + "." + mac
}

func (a *Store) ValidUser(token string) (string, bool) {
	i := strings.LastIndex(token, ".")
	if i <= 0 {
		return "", false
	}
	bodyB, err := base64.RawURLEncoding.DecodeString(token[:i])
	if err != nil {
		return "", false
	}
	body := string(bodyB)
	if !hmac.Equal([]byte(a.sign(body)), []byte(token[i+1:])) {
		return "", false
	}
	f := strings.Split(body, "|")
	if len(f) != 3 {
		return "", false
	}
	var exp int64
	for _, c := range f[1] {
		v := idx64(byte(c))
		if v < 0 { // not in the alphabet64 set — never a valid encoding
			return "", false
		}
		exp = exp*62 + v
	}
	if time.Now().Unix() > exp {
		return "", false
	}
	return f[0], true
}

func (a *Store) sign(body string) string {
	mac := hmac.New(sha256.New, a.key())
	mac.Write([]byte(body))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

// key derives the session-signing key from the machine secret AND the
// current credential: rotating the password invalidates every issued session
// (Unraid's "change password logs everyone out", without a revocation list).
// With no password set, the machine secret alone signs.
func (a *Store) key() []byte {
	a.mu.Lock()
	m, pw, salt := a.master, a.password, a.salt
	a.mu.Unlock()
	if pw == nil {
		return m
	}
	h := sha256.New()
	h.Write(m)
	h.Write([]byte("session-v1:"))
	h.Write(salt)
	h.Write(pw)
	return h.Sum(nil)
}

func SessionFromRequest(r *http.Request) string {
	c, err := r.Cookie(CookieName)
	if err != nil {
		return ""
	}
	return c.Value
}

func machineKey(hint string) []byte {
	// stable per install; 0600 side file created on first boot
	if b, err := os.ReadFile(hint); err == nil && len(b) >= 32 {
		return b[:32]
	}
	k := make([]byte, 32)
	if _, err := rand.Read(k); err == nil {
		_ = os.WriteFile(hint, k, 0o600)
	}
	return k
}

const alphabet64 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

func itoa64(v int64) string {
	if v == 0 {
		return "0"
	}
	var b [12]byte
	i := len(b)
	for v > 0 {
		i--
		b[i] = alphabet64[v%62]
		v /= 62
	}
	return string(b[i:])
}

func idx64(c byte) int64 {
	return int64(strings.IndexByte(alphabet64, c))
}

func nonce() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

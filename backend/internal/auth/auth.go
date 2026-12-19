package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/scrypt"

	"github.com/zongqir/deskflow/backend/internal/model"
)

const (
	CookieName      = "deskflow_session"
	DefaultTTLSec   = 30 * 24 * 60 * 60
	scryptN         = 16384
	scryptR         = 8
	scryptP         = 1
	scryptKeyLen    = 32
	dummyScryptHash = "scrypt$00000000000000000000000000000000$0000000000000000000000000000000000000000000000000000000000000000"
)

var UserIDRe = regexp.MustCompile(`^[a-z0-9_-]{1,32}$`)

type AuthUser struct {
	ID           string
	Label        string
	PasswordHash string
}

type Config struct {
	Enabled         bool
	Secret          string
	Users           []AuthUser
	APITokens       []APIToken
	SessionTTLSec   int
	DisableCFHeader bool
	TrustedProxies  []*net.IPNet
}

type SessionInfo = model.AuthUserInfo

func NormalizeUsername(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
}

func IsValidUsername(id string) bool {
	return UserIDRe.MatchString(id)
}

// HashPassword produces a Node-compatible salted scrypt$salt$hexhash string.
func HashPassword(password string) (string, error) {
	saltBytes := make([]byte, 16)
	if _, err := rand.Read(saltBytes); err != nil {
		return "", err
	}
	salt := hex.EncodeToString(saltBytes)
	derived, err := scrypt.Key([]byte(password), []byte(salt), scryptN, scryptR, scryptP, scryptKeyLen)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("scrypt$%s$%s", salt, hex.EncodeToString(derived)), nil
}

// VerifyPassword performs constant-time scrypt (or legacy raw string) verification.
func VerifyPassword(password, stored string) bool {
	if password == "" || stored == "" {
		return false
	}
	if strings.HasPrefix(stored, "scrypt$") {
		parts := strings.Split(stored, "$")
		if len(parts) != 3 || parts[1] == "" || parts[2] == "" {
			return false
		}
		expected, err := hex.DecodeString(parts[2])
		if err != nil || len(expected) == 0 {
			return false
		}
		actual, err := scrypt.Key([]byte(password), []byte(parts[1]), scryptN, scryptR, scryptP, len(expected))
		if err != nil || len(actual) != len(expected) {
			return false
		}
		return subtle.ConstantTimeCompare(actual, expected) == 1
	}
	a := sha256.Sum256([]byte(password))
	b := sha256.Sum256([]byte(stored))
	return subtle.ConstantTimeCompare(a[:], b[:]) == 1
}

// PasswordFingerprint returns a 12-char base64url prefix of SHA-256(storedHash) for instant session revocation on password change.
func PasswordFingerprint(storedHash string) string {
	sum := sha256.Sum256([]byte(storedHash))
	encoded := base64.RawURLEncoding.EncodeToString(sum[:])
	if len(encoded) > 12 {
		return encoded[:12]
	}
	return encoded
}

// ParseAuthUsers parses `id|label|scrypt$salt$hash,...` into structured AuthUser entries.
func ParseAuthUsers(rawUsers string) []AuthUser {
	trimmed := strings.TrimSpace(rawUsers)
	if len(trimmed) >= 2 &&
		((trimmed[0] == '"' && trimmed[len(trimmed)-1] == '"') ||
			(trimmed[0] == '\'' && trimmed[len(trimmed)-1] == '\'')) {
		trimmed = trimmed[1 : len(trimmed)-1]
	}
	var users []AuthUser
	seen := make(map[string]bool)
	for _, entry := range strings.Split(trimmed, ",") {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		parts := strings.Split(entry, "|")
		if len(parts) < 3 {
			continue
		}
		id := NormalizeUsername(parts[0])
		label := strings.TrimSpace(parts[1])
		if label == "" {
			label = id
		}
		hash := strings.TrimSpace(strings.Join(parts[2:], "|"))
		if !UserIDRe.MatchString(id) || hash == "" || seen[id] {
			continue
		}
		seen[id] = true
		users = append(users, AuthUser{ID: id, Label: label, PasswordHash: hash})
	}
	return users
}

func SerializeAuthUsers(users []AuthUser) string {
	parts := make([]string, 0, len(users))
	for _, u := range users {
		id := NormalizeUsername(u.ID)
		label := strings.TrimSpace(u.Label)
		if label == "" {
			label = id
		}
		parts = append(parts, fmt.Sprintf("%s|%s|%s", id, label, u.PasswordHash))
	}
	return strings.Join(parts, ",")
}

func LoadConfigFromEnv(lookup func(string) string) Config {
	if lookup == nil {
		lookup = os.Getenv
	}
	rawUsers := strings.TrimSpace(lookup("AUTH_USERS"))
	rawSingle := strings.TrimSpace(lookup("AUTH_PASSWORD"))
	var users []AuthUser
	if rawUsers != "" {
		users = ParseAuthUsers(rawUsers)
	} else if rawSingle != "" {
		users = append(users, AuthUser{ID: "default", Label: "个人空间", PasswordHash: rawSingle})
	}

	enabled := len(users) > 0
	secret := strings.TrimSpace(lookup("AUTH_SECRET"))
	if enabled && len(secret) < 16 {
		buf := make([]byte, 32)
		_, _ = rand.Read(buf)
		secret = hex.EncodeToString(buf)
		log.Println("[desk-flow] AUTH_SECRET missing or too short; using ephemeral boot secret.")
	}

	ttlSec := DefaultTTLSec
	if rawDays := strings.TrimSpace(lookup("AUTH_SESSION_DAYS")); rawDays != "" {
		if days, err := strconv.ParseFloat(rawDays, 64); err == nil && days > 0 {
			ttlSec = int(days * 86400)
		}
	}
	apiTokens := ParseAPITokens(lookup("AUTH_API_TOKENS"))
	rawTrustCF := strings.ToLower(strings.TrimSpace(lookup("AUTH_TRUST_CF_HEADER")))
	disableCF := rawTrustCF == "0" || rawTrustCF == "false" || rawTrustCF == "off"
	trustedProxies := ParseTrustedProxies(lookup("AUTH_TRUSTED_PROXIES"))
	return Config{
		Enabled:         enabled,
		Secret:          secret,
		Users:           users,
		APITokens:       apiTokens,
		SessionTTLSec:   ttlSec,
		DisableCFHeader: disableCF,
		TrustedProxies:  trustedProxies,
	}
}

// AuthenticateUser verifies username+password with equal-cost anti-enumeration dummy scrypt for unknown users.
func AuthenticateUser(cfg Config, username, password string) *SessionInfo {
	if !cfg.Enabled || password == "" {
		return nil
	}
	id := NormalizeUsername(username)
	if id == "" {
		return nil
	}
	for _, u := range cfg.Users {
		if u.ID == id {
			if VerifyPassword(password, u.PasswordHash) {
				return &SessionInfo{ID: u.ID, Label: u.Label}
			}
			return nil
		}
	}
	_ = VerifyPassword(password, dummyScryptHash)
	return nil
}

type tokenPayload struct {
	U   string `json:"u"`
	L   string `json:"l"`
	PV  string `json:"pv"`
	Exp int64  `json:"exp"`
}

func signPayload(payloadB64, secret string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(payloadB64))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func CreateSessionToken(cfg Config, user SessionInfo, now time.Time) string {
	pv := ""
	for _, u := range cfg.Users {
		if u.ID == user.ID {
			pv = PasswordFingerprint(u.PasswordHash)
			break
		}
	}
	payload := tokenPayload{
		U:   user.ID,
		L:   user.Label,
		PV:  pv,
		Exp: now.UnixMilli() + int64(cfg.SessionTTLSec)*1000,
	}
	raw, _ := json.Marshal(payload)
	payloadB64 := base64.RawURLEncoding.EncodeToString(raw)
	return payloadB64 + "." + signPayload(payloadB64, cfg.Secret)
}

func ParseCookieHeader(cookieHeader, name string) string {
	if cookieHeader == "" {
		return ""
	}
	for _, part := range strings.Split(cookieHeader, ";") {
		idx := strings.IndexByte(part, '=')
		if idx < 0 {
			continue
		}
		if strings.TrimSpace(part[:idx]) == name {
			val := strings.TrimSpace(part[idx+1:])
			decoded, err := url.PathUnescape(val)
			if err != nil {
				return ""
			}
			return decoded
		}
	}
	return ""
}

func VerifySessionCookie(cfg Config, cookieHeader string, now time.Time) *SessionInfo {
	if !cfg.Enabled {
		return nil
	}
	raw := ParseCookieHeader(cookieHeader, CookieName)
	if raw == "" {
		return nil
	}
	dot := strings.IndexByte(raw, '.')
	if dot <= 0 || dot == len(raw)-1 {
		return nil
	}
	payloadB64 := raw[:dot]
	sig := raw[dot+1:]
	expected := signPayload(payloadB64, cfg.Secret)
	if len(sig) != len(expected) || subtle.ConstantTimeCompare([]byte(sig), []byte(expected)) != 1 {
		return nil
	}
	decoded, err := base64.RawURLEncoding.DecodeString(payloadB64)
	if err != nil {
		return nil
	}
	var parsed tokenPayload
	if err := json.Unmarshal(decoded, &parsed); err != nil {
		return nil
	}
	if parsed.U == "" || parsed.Exp <= now.UnixMilli() {
		return nil
	}
	for _, u := range cfg.Users {
		if u.ID == parsed.U {
			if parsed.PV == "" || parsed.PV != PasswordFingerprint(u.PasswordHash) {
				return nil
			}
			return &SessionInfo{ID: u.ID, Label: u.Label}
		}
	}
	return nil
}

func BuildSetSessionCookie(token string, secure bool, maxAgeSec int) string {
	s := fmt.Sprintf("%s=%s; HttpOnly; SameSite=Lax; Path=/; Max-Age=%d", CookieName, url.PathEscape(token), maxAgeSec)
	if secure {
		s += "; Secure"
	}
	return s
}

func BuildClearSessionCookie(secure bool) string {
	s := fmt.Sprintf("%s=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0", CookieName)
	if secure {
		s += "; Secure"
	}
	return s
}

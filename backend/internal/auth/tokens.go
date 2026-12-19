package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"regexp"
	"strings"
)

var (
	TokenIDRe  = regexp.MustCompile(`^[a-z0-9_-]{1,32}$`)
	sha256Re   = regexp.MustCompile(`^[a-f0-9]{64}$`)
)

// APIToken binds a SHA-256 hashed Bearer token strictly to a single userId.
type APIToken struct {
	ID     string
	UserID string
	Label  string
	Hash   string
}

func HashAPIToken(rawToken string) string {
	sum := sha256.Sum256([]byte(rawToken))
	return hex.EncodeToString(sum[:])
}

// GenerateAPIToken creates a unique token id, a high-entropy raw Bearer secret (dfk_*), and its SHA-256 hex digest.
func GenerateAPIToken() (tokenID string, rawToken string, hash string, err error) {
	idBytes := make([]byte, 4)
	if _, err = rand.Read(idBytes); err != nil {
		return "", "", "", err
	}
	secretBytes := make([]byte, 24)
	if _, err = rand.Read(secretBytes); err != nil {
		return "", "", "", err
	}
	tokenID = "tok-" + hex.EncodeToString(idBytes)
	rawToken = "dfk_" + hex.EncodeToString(secretBytes)
	hash = HashAPIToken(rawToken)
	return tokenID, rawToken, hash, nil
}

// ParseAPITokens parses `tokId|userId|label|sha256hex,...` into structured APIToken entries.
func ParseAPITokens(raw string) []APIToken {
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) >= 2 &&
		((trimmed[0] == '"' && trimmed[len(trimmed)-1] == '"') ||
			(trimmed[0] == '\'' && trimmed[len(trimmed)-1] == '\'')) {
		trimmed = trimmed[1 : len(trimmed)-1]
	}
	var tokens []APIToken
	seen := make(map[string]bool)
	for _, entry := range strings.Split(trimmed, ",") {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		parts := strings.Split(entry, "|")
		if len(parts) != 4 {
			continue
		}
		id := strings.ToLower(strings.TrimSpace(parts[0]))
		userID := NormalizeUsername(parts[1])
		label := strings.TrimSpace(parts[2])
		if label == "" {
			label = id
		}
		hash := strings.ToLower(strings.TrimSpace(parts[3]))
		if !TokenIDRe.MatchString(id) || !UserIDRe.MatchString(userID) || !sha256Re.MatchString(hash) || seen[id] {
			continue
		}
		seen[id] = true
		tokens = append(tokens, APIToken{
			ID:     id,
			UserID: userID,
			Label:  label,
			Hash:   hash,
		})
	}
	return tokens
}

func SerializeAPITokens(tokens []APIToken) string {
	parts := make([]string, 0, len(tokens))
	for _, t := range tokens {
		id := strings.ToLower(strings.TrimSpace(t.ID))
		userID := NormalizeUsername(t.UserID)
		label := strings.TrimSpace(t.Label)
		if label == "" {
			label = id
		}
		parts = append(parts, fmt.Sprintf("%s|%s|%s|%s", id, userID, label, strings.ToLower(strings.TrimSpace(t.Hash))))
	}
	return strings.Join(parts, ",")
}

// VerifyBearerToken validates `Authorization: Bearer <token>` in constant time and resolves the bound existing user.
func VerifyBearerToken(cfg Config, authHeader string) *SessionInfo {
	if !cfg.Enabled || len(cfg.APITokens) == 0 {
		return nil
	}
	trimmed := strings.TrimSpace(authHeader)
	if len(trimmed) < 8 || !strings.EqualFold(trimmed[:7], "bearer ") {
		return nil
	}
	raw := strings.TrimSpace(trimmed[7:])
	if raw == "" || len(raw) > 256 {
		return nil
	}
	actualHash := HashAPIToken(raw)
	actualBytes := []byte(actualHash)

	var matchedUserID string
	for _, tok := range cfg.APITokens {
		expectedBytes := []byte(tok.Hash)
		if len(actualBytes) == len(expectedBytes) && subtle.ConstantTimeCompare(actualBytes, expectedBytes) == 1 {
			matchedUserID = tok.UserID
		}
	}
	if matchedUserID == "" {
		return nil
	}
	// Token is valid only if its bound user still exists in AUTH_USERS.
	for _, u := range cfg.Users {
		if u.ID == matchedUserID {
			return &SessionInfo{ID: u.ID, Label: u.Label}
		}
	}
	return nil
}

package storage

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/zongqir/deskflow/backend/internal/auth"
)

const (
	MaxTokensPerUser           = 10
	defaultLastUsedFlushWindow = 5 * time.Minute
)

type StoredToken struct {
	ID         string `json:"id"`
	Label      string `json:"label"`
	Prefix     string `json:"prefix"`
	Hash       string `json:"hash"`
	CreatedAt  string `json:"createdAt"`
	LastUsedAt string `json:"lastUsedAt,omitempty"`
}

type PublicTokenInfo struct {
	ID         string `json:"id"`
	Label      string `json:"label"`
	Prefix     string `json:"prefix"`
	CreatedAt  string `json:"createdAt"`
	LastUsedAt string `json:"lastUsedAt,omitempty"`
	Source     string `json:"source"`
}

type tokenFilePayload struct {
	Tokens []StoredToken `json:"tokens"`
}

// TokenStore manages per-user zero-restart API tokens in data/users/<userId>/tokens.json (0600, hash-only).
type TokenStore struct {
	dataDir       string
	mu            sync.RWMutex
	loaded        map[string]bool
	byUser        map[string][]StoredToken
	dirtyUsers    map[string]bool
	lastFlushAt   map[string]time.Time
	flushInterval time.Duration
}

func NewTokenStore(dataDir string) *TokenStore {
	return &TokenStore{
		dataDir:       dataDir,
		loaded:        make(map[string]bool),
		byUser:        make(map[string][]StoredToken),
		dirtyUsers:    make(map[string]bool),
		lastFlushAt:   make(map[string]time.Time),
		flushInterval: defaultLastUsedFlushWindow,
	}
}

// SetLastUsedFlushInterval overrides the throttled LastUsedAt disk-flush window (for tests).
func (ts *TokenStore) SetLastUsedFlushInterval(d time.Duration) {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	if d > 0 {
		ts.flushInterval = d
	}
}

// FlushLastUsed atomically persists any pending in-memory LastUsedAt timestamps to tokens.json (0600).
func (ts *TokenStore) FlushLastUsed() {
	if ts == nil {
		return
	}
	ts.mu.Lock()
	defer ts.mu.Unlock()
	now := time.Now().UTC()
	for userID, dirty := range ts.dirtyUsers {
		if !dirty || !ts.loaded[userID] {
			continue
		}
		if err := ts.saveUserTokensLocked(userID, ts.byUser[userID]); err != nil {
			log.Printf("[desk-flow] WARN: flush token lastUsedAt for %s failed: %v", userID, err)
			continue
		}
		delete(ts.dirtyUsers, userID)
		ts.lastFlushAt[userID] = now
	}
}

func (ts *TokenStore) userTokensPath(userID string) string {
	return filepath.Join(ts.dataDir, "users", userID, "tokens.json")
}

func atomicWriteFile0600(target string, data []byte) error {
	dir := filepath.Dir(target)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	rnd := make([]byte, 6)
	_, _ = rand.Read(rnd)
	tmp := fmt.Sprintf("%s.tmp.%d.%s", target, os.Getpid(), hex.EncodeToString(rnd))
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, target); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	syncDir(dir)
	return nil
}

func (ts *TokenStore) ensureLoadedLocked(userID string) error {
	if ts.loaded[userID] {
		return nil
	}
	p := ts.userTokensPath(userID)
	raw, err := os.ReadFile(p)
	if err != nil {
		if os.IsNotExist(err) {
			ts.byUser[userID] = nil
			ts.loaded[userID] = true
			return nil
		}
		return err
	}
	var payload tokenFilePayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		log.Printf("[desk-flow] ERROR: corrupt tokens file %s: %v", p, err)
		return &CorruptDataError{Path: p, Err: err}
	}
	ts.byUser[userID] = payload.Tokens
	ts.loaded[userID] = true
	return nil
}

func (ts *TokenStore) saveUserTokensLocked(userID string, tokens []StoredToken) error {
	data, err := json.MarshalIndent(tokenFilePayload{Tokens: tokens}, "", "  ")
	if err != nil {
		return err
	}
	if err := atomicWriteFile0600(ts.userTokensPath(userID), append(data, '\n')); err != nil {
		return err
	}
	ts.byUser[userID] = tokens
	ts.loaded[userID] = true
	return nil
}

func (ts *TokenStore) ListForUser(cfg auth.Config, userID string) ([]PublicTokenInfo, error) {
	if !auth.IsValidUsername(userID) {
		return nil, &ValidationError{Msg: "Invalid user id"}
	}
	ts.mu.RLock()
	isLoaded := ts.loaded[userID]
	ts.mu.RUnlock()
	if !isLoaded {
		ts.mu.Lock()
		err := ts.ensureLoadedLocked(userID)
		ts.mu.Unlock()
		if err != nil {
			return nil, err
		}
	}
	ts.mu.RLock()
	defer ts.mu.RUnlock()
	out := make([]PublicTokenInfo, 0, len(ts.byUser[userID])+len(cfg.APITokens))
	for _, t := range ts.byUser[userID] {
		out = append(out, PublicTokenInfo{
			ID:         t.ID,
			Label:      t.Label,
			Prefix:     t.Prefix,
			CreatedAt:  t.CreatedAt,
			LastUsedAt: t.LastUsedAt,
			Source:     "ui",
		})
	}
	for _, et := range cfg.APITokens {
		if et.UserID == userID {
			out = append(out, PublicTokenInfo{
				ID:     et.ID,
				Label:  et.Label,
				Prefix: "env",
				Source: "env",
			})
		}
	}
	return out, nil
}

func (ts *TokenStore) CreateForUser(userID, rawLabel string) (PublicTokenInfo, string, error) {
	if !auth.IsValidUsername(userID) {
		return PublicTokenInfo{}, "", &ValidationError{Msg: "Invalid user id"}
	}
	label := strings.TrimSpace(rawLabel)
	if label == "" {
		label = "desk-cli"
	}
	if len([]rune(label)) > 32 {
		return PublicTokenInfo{}, "", &ValidationError{Msg: "密钥备注最长 32 个字符"}
	}
	if strings.ContainsAny(label, "\r\n\x00") {
		return PublicTokenInfo{}, "", &ValidationError{Msg: "密钥备注包含非法字符"}
	}

	ts.mu.Lock()
	defer ts.mu.Unlock()
	if err := ts.ensureLoadedLocked(userID); err != nil {
		return PublicTokenInfo{}, "", err
	}
	existing := ts.byUser[userID]
	if len(existing) >= MaxTokensPerUser {
		return PublicTokenInfo{}, "", &ValidationError{Msg: fmt.Sprintf("每个空间最多同时启用 %d 枚密钥，请先吊销旧密钥", MaxTokensPerUser)}
	}

	tokID, rawToken, hash, err := auth.GenerateAPIToken()
	if err != nil {
		return PublicTokenInfo{}, "", err
	}
	prefix := rawToken
	if len(prefix) > 12 {
		prefix = prefix[:12] + "…"
	}
	nowISO := time.Now().UTC().Format(time.RFC3339)
	rec := StoredToken{
		ID:        tokID,
		Label:     label,
		Prefix:    prefix,
		Hash:      hash,
		CreatedAt: nowISO,
	}
	next := append([]StoredToken{rec}, existing...)
	if err := ts.saveUserTokensLocked(userID, next); err != nil {
		return PublicTokenInfo{}, "", err
	}
	return PublicTokenInfo{
		ID:        rec.ID,
		Label:     rec.Label,
		Prefix:    rec.Prefix,
		CreatedAt: rec.CreatedAt,
		Source:    "ui",
	}, rawToken, nil
}

func (ts *TokenStore) RevokeForUser(userID, rawTokenID string) (bool, error) {
	if !auth.IsValidUsername(userID) {
		return false, &ValidationError{Msg: "Invalid user id"}
	}
	tokID := strings.ToLower(strings.TrimSpace(rawTokenID))
	if !auth.TokenIDRe.MatchString(tokID) {
		return false, &ValidationError{Msg: "Invalid token id"}
	}

	ts.mu.Lock()
	defer ts.mu.Unlock()
	if err := ts.ensureLoadedLocked(userID); err != nil {
		return false, err
	}
	existing := ts.byUser[userID]
	remaining := make([]StoredToken, 0, len(existing))
	removed := false
	for _, t := range existing {
		if t.ID == tokID {
			removed = true
			continue
		}
		remaining = append(remaining, t)
	}
	if !removed {
		return false, nil
	}
	if err := ts.saveUserTokensLocked(userID, remaining); err != nil {
		return false, err
	}
	return true, nil
}

// VerifyBearer checks static env AUTH_API_TOKENS and per-user zero-restart tokens.json in constant time.
func (ts *TokenStore) VerifyBearer(cfg auth.Config, authHeader string) *auth.SessionInfo {
	if !cfg.Enabled {
		return nil
	}
	if envSess := auth.VerifyBearerToken(cfg, authHeader); envSess != nil {
		return envSess
	}
	trimmed := strings.TrimSpace(authHeader)
	if len(trimmed) < 8 || !strings.EqualFold(trimmed[:7], "bearer ") {
		return nil
	}
	raw := strings.TrimSpace(trimmed[7:])
	if raw == "" || len(raw) > 256 {
		return nil
	}
	actualBytes := []byte(auth.HashAPIToken(raw))

	// Fast path: check if all users are loaded under RLock before scanning in constant time.
	ts.mu.RLock()
	needLoad := false
	for _, u := range cfg.Users {
		if !ts.loaded[u.ID] {
			needLoad = true
			break
		}
	}
	ts.mu.RUnlock()
	if needLoad {
		ts.mu.Lock()
		for _, u := range cfg.Users {
			_ = ts.ensureLoadedLocked(u.ID)
		}
		ts.mu.Unlock()
	}

	ts.mu.RLock()
	var matched *auth.SessionInfo
	var matchedTokID string
	var prevLastUsed string
	for _, u := range cfg.Users {
		list := ts.byUser[u.ID]
		for i := range list {
			expectedBytes := []byte(list[i].Hash)
			if len(actualBytes) == len(expectedBytes) && subtle.ConstantTimeCompare(actualBytes, expectedBytes) == 1 {
				matched = &auth.SessionInfo{ID: u.ID, Label: u.Label}
				matchedTokID = list[i].ID
				prevLastUsed = list[i].LastUsedAt
			}
		}
	}
	ts.mu.RUnlock()

	if matched != nil && matchedTokID != "" {
		now := time.Now().UTC()
		shouldUpdate := prevLastUsed == ""
		if !shouldUpdate {
			if prevT, err := time.Parse(time.RFC3339, prevLastUsed); err != nil || now.Sub(prevT) >= time.Minute {
				shouldUpdate = true
			}
		}
		if shouldUpdate {
			ts.mu.Lock()
			list := ts.byUser[matched.ID]
			for i := range list {
				if list[i].ID == matchedTokID {
					list[i].LastUsedAt = now.Format(time.RFC3339)
					ts.dirtyUsers[matched.ID] = true
					break
				}
			}
			interval := ts.flushInterval
			if interval <= 0 {
				interval = defaultLastUsedFlushWindow
			}
			if ts.dirtyUsers[matched.ID] && now.Sub(ts.lastFlushAt[matched.ID]) >= interval {
				if err := ts.saveUserTokensLocked(matched.ID, ts.byUser[matched.ID]); err != nil {
					log.Printf("[desk-flow] WARN: persist token lastUsedAt for %s failed: %v", matched.ID, err)
				} else {
					delete(ts.dirtyUsers, matched.ID)
					ts.lastFlushAt[matched.ID] = now
				}
			}
			ts.mu.Unlock()
		}
	}
	return matched
}

package useradmin

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/zongqir/deskflow/backend/internal/auth"
)

const (
	DefaultEnvPath = "/data/desk-flow.env"
	MinPasswordLen = 8
)

// ResolveDefaultEnvPath selects the auth env file path in order:
// DESKFLOW_ENV_FILE -> DefaultEnvPath (if present or parent exists) -> <DESKFLOW_DATA_DIR>/desk-flow.env -> data/desk-flow.env.
func ResolveDefaultEnvPath() string {
	if p := strings.TrimSpace(os.Getenv("DESKFLOW_ENV_FILE")); p != "" {
		return p
	}
	if _, err := os.Stat(DefaultEnvPath); err == nil {
		return DefaultEnvPath
	}
	if st, err := os.Stat(filepath.Dir(DefaultEnvPath)); err == nil && st.IsDir() {
		return DefaultEnvPath
	}
	if dataDir := strings.TrimSpace(os.Getenv("DESKFLOW_DATA_DIR")); dataDir != "" {
		return filepath.Join(dataDir, "desk-flow.env")
	}
	return filepath.Join("data", "desk-flow.env")
}

var ErrUserAdmin = errors.New("useradmin error")

type AdminError struct {
	Msg string
}

func (e *AdminError) Error() string { return e.Msg }
func (e *AdminError) Unwrap() error { return ErrUserAdmin }

func newAdminErr(msg string) error { return &AdminError{Msg: msg} }

func ValidateUsername(raw string) (string, error) {
	id := auth.NormalizeUsername(raw)
	if !auth.IsValidUsername(id) {
		return "", newAdminErr("username must be 1-32 lowercase letters, digits, underscores, or hyphens")
	}
	return id, nil
}

func ValidateLabel(raw, fallbackID string) (string, error) {
	label := strings.TrimSpace(raw)
	if label == "" {
		label = fallbackID
	}
	if len([]rune(label)) > 32 {
		return "", newAdminErr("label must be at most 32 characters")
	}
	if strings.ContainsAny(label, ",|\r\n\"'\x00") {
		return "", newAdminErr("label cannot contain commas, pipes, quotes, or newlines")
	}
	return label, nil
}

func ValidatePassword(password string) (string, error) {
	if strings.ContainsAny(password, "\r\n\x00") {
		return "", newAdminErr("password cannot contain newlines or null bytes")
	}
	if len(password) < MinPasswordLen {
		return "", newAdminErr(fmt.Sprintf("password must be at least %d characters", MinPasswordLen))
	}
	return password, nil
}

func ExtractEnvValue(content, key string) (string, bool) {
	prefix := key + "="
	for _, line := range strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n") {
		trimmedLeft := strings.TrimLeft(line, " \t")
		if trimmedLeft == "" || strings.HasPrefix(trimmedLeft, "#") {
			continue
		}
		if strings.HasPrefix(line, prefix) {
			return line[len(prefix):], true
		}
	}
	return "", false
}

func ParseUsersFromEnvContent(content string) []auth.AuthUser {
	raw, ok := ExtractEnvValue(content, "AUTH_USERS")
	if !ok || raw == "" {
		return nil
	}
	return auth.ParseAuthUsers(raw)
}

func UpsertEnvKey(content, key, value string) string {
	normalized := strings.ReplaceAll(content, "\r\n", "\n")
	var lines []string
	if normalized != "" {
		lines = strings.Split(normalized, "\n")
		if len(lines) > 0 && lines[len(lines)-1] == "" {
			lines = lines[:len(lines)-1]
		}
	}
	prefix := key + "="
	replaced := false
	for i, line := range lines {
		trimmedLeft := strings.TrimLeft(line, " \t")
		if !replaced && !strings.HasPrefix(trimmedLeft, "#") && strings.HasPrefix(line, prefix) {
			lines[i] = prefix + value
			replaced = true
		}
	}
	if !replaced {
		lines = append(lines, prefix+value)
	}
	return strings.Join(lines, "\n") + "\n"
}

func readEnvOrEmpty(envPath string) (string, error) {
	b, err := os.ReadFile(envPath)
	if err != nil {
		if os.IsNotExist(err) {
			return "", nil
		}
		return "", err
	}
	return string(b), nil
}

// WriteEnvFileAtomic writes content atomically with strict 0600 permissions and fsync.
func WriteEnvFileAtomic(envPath, content string) error {
	if err := os.MkdirAll(filepath.Dir(envPath), 0o700); err != nil {
		return err
	}
	rnd := make([]byte, 6)
	_, _ = rand.Read(rnd)
	tmpPath := fmt.Sprintf("%s.tmp.%d.%s", envPath, os.Getpid(), hex.EncodeToString(rnd))
	f, err := os.OpenFile(tmpPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.WriteString(content); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Chmod(tmpPath, 0o600); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Rename(tmpPath, envPath); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}

func finalizeEnvContent(content string, users []auth.AuthUser) string {
	next := content
	if _, ok := ExtractEnvValue(next, "AUTH_SECRET"); !ok {
		buf := make([]byte, 32)
		_, _ = rand.Read(buf)
		next = UpsertEnvKey(next, "AUTH_SECRET", hex.EncodeToString(buf))
	}
	next = UpsertEnvKey(next, "AUTH_USERS", auth.SerializeAuthUsers(users))
	if _, ok := ExtractEnvValue(next, "AUTH_SESSION_DAYS"); !ok {
		next = UpsertEnvKey(next, "AUTH_SESSION_DAYS", "30")
	}
	return next
}

func ListEnvUsers(envPath string) ([]auth.SessionInfo, error) {
	if envPath == "" {
		envPath = ResolveDefaultEnvPath()
	}
	content, err := readEnvOrEmpty(envPath)
	if err != nil {
		return nil, err
	}
	rawUsers := ParseUsersFromEnvContent(content)
	out := make([]auth.SessionInfo, 0, len(rawUsers))
	for _, u := range rawUsers {
		out = append(out, auth.SessionInfo{ID: u.ID, Label: u.Label})
	}
	return out, nil
}

func AddEnvUser(envPath, username, label, password string) (auth.SessionInfo, error) {
	if envPath == "" {
		envPath = ResolveDefaultEnvPath()
	}
	id, err := ValidateUsername(username)
	if err != nil {
		return auth.SessionInfo{}, err
	}
	cleanLabel, err := ValidateLabel(label, id)
	if err != nil {
		return auth.SessionInfo{}, err
	}
	cleanPass, err := ValidatePassword(password)
	if err != nil {
		return auth.SessionInfo{}, err
	}
	content, err := readEnvOrEmpty(envPath)
	if err != nil {
		return auth.SessionInfo{}, err
	}
	users := ParseUsersFromEnvContent(content)
	for _, u := range users {
		if u.ID == id {
			return auth.SessionInfo{}, newAdminErr(fmt.Sprintf("user %q already exists; use passwd to rotate its password", id))
		}
	}
	hash, err := auth.HashPassword(cleanPass)
	if err != nil {
		return auth.SessionInfo{}, err
	}
	users = append(users, auth.AuthUser{ID: id, Label: cleanLabel, PasswordHash: hash})
	if err := WriteEnvFileAtomic(envPath, finalizeEnvContent(content, users)); err != nil {
		return auth.SessionInfo{}, err
	}
	return auth.SessionInfo{ID: id, Label: cleanLabel}, nil
}

func UpdateEnvUserPassword(envPath, username, password string) (auth.SessionInfo, error) {
	if envPath == "" {
		envPath = ResolveDefaultEnvPath()
	}
	id, err := ValidateUsername(username)
	if err != nil {
		return auth.SessionInfo{}, err
	}
	cleanPass, err := ValidatePassword(password)
	if err != nil {
		return auth.SessionInfo{}, err
	}
	content, err := readEnvOrEmpty(envPath)
	if err != nil {
		return auth.SessionInfo{}, err
	}
	users := ParseUsersFromEnvContent(content)
	idx := -1
	for i, u := range users {
		if u.ID == id {
			idx = i
			break
		}
	}
	if idx < 0 {
		return auth.SessionInfo{}, newAdminErr(fmt.Sprintf("user %q does not exist", id))
	}
	hash, err := auth.HashPassword(cleanPass)
	if err != nil {
		return auth.SessionInfo{}, err
	}
	users[idx].PasswordHash = hash
	if err := WriteEnvFileAtomic(envPath, finalizeEnvContent(content, users)); err != nil {
		return auth.SessionInfo{}, err
	}
	return auth.SessionInfo{ID: users[idx].ID, Label: users[idx].Label}, nil
}

func RenameEnvUserLabel(envPath, username, newLabel string) (auth.SessionInfo, error) {
	if envPath == "" {
		envPath = ResolveDefaultEnvPath()
	}
	id, err := ValidateUsername(username)
	if err != nil {
		return auth.SessionInfo{}, err
	}
	cleanLabel, err := ValidateLabel(newLabel, id)
	if err != nil {
		return auth.SessionInfo{}, err
	}
	content, err := readEnvOrEmpty(envPath)
	if err != nil {
		return auth.SessionInfo{}, err
	}
	users := ParseUsersFromEnvContent(content)
	idx := -1
	for i, u := range users {
		if u.ID == id {
			idx = i
			break
		}
	}
	if idx < 0 {
		return auth.SessionInfo{}, newAdminErr(fmt.Sprintf("user %q does not exist", id))
	}
	users[idx].Label = cleanLabel
	if err := WriteEnvFileAtomic(envPath, finalizeEnvContent(content, users)); err != nil {
		return auth.SessionInfo{}, err
	}
	return auth.SessionInfo{ID: id, Label: cleanLabel}, nil
}

func RemoveEnvUser(envPath, username string) (auth.SessionInfo, error) {
	if envPath == "" {
		envPath = ResolveDefaultEnvPath()
	}
	id, err := ValidateUsername(username)
	if err != nil {
		return auth.SessionInfo{}, err
	}
	content, err := readEnvOrEmpty(envPath)
	if err != nil {
		return auth.SessionInfo{}, err
	}
	users := ParseUsersFromEnvContent(content)
	var target *auth.AuthUser
	next := make([]auth.AuthUser, 0, len(users))
	for i := range users {
		if users[i].ID == id {
			u := users[i]
			target = &u
		} else {
			next = append(next, users[i])
		}
	}
	if target == nil {
		return auth.SessionInfo{}, newAdminErr(fmt.Sprintf("user %q does not exist", id))
	}
	if len(users) <= 1 {
		return auth.SessionInfo{}, newAdminErr("cannot remove the last remaining user: clearing AUTH_USERS would disable authentication")
	}
	tokens := ParseTokensFromEnvContent(content)
	if len(tokens) > 0 {
		keptTokens := make([]auth.APIToken, 0, len(tokens))
		for _, tok := range tokens {
			if tok.UserID != id {
				keptTokens = append(keptTokens, tok)
			}
		}
		if len(keptTokens) != len(tokens) {
			content = UpsertEnvKey(content, "AUTH_API_TOKENS", auth.SerializeAPITokens(keptTokens))
		}
	}
	if err := WriteEnvFileAtomic(envPath, finalizeEnvContent(content, next)); err != nil {
		return auth.SessionInfo{}, err
	}
	return auth.SessionInfo{ID: target.ID, Label: target.Label}, nil
}

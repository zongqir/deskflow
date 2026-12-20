package useradmin

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/zongqir/deskflow/backend/internal/auth"
)

func TestUserAdminLifecycleAnd0600Permissions(t *testing.T) {
	dir := t.TempDir()
	envPath := filepath.Join(dir, "desk-flow.env")

	u1, err := AddEnvUser(envPath, "Alice", "主空间", "Alpha-Pass-1!")
	if err != nil {
		t.Fatalf("add alice: %v", err)
	}
	if u1.ID != "alice" || u1.Label != "主空间" {
		t.Fatalf("unexpected user: %+v", u1)
	}

	st, err := os.Stat(envPath)
	if err != nil {
		t.Fatalf("stat env: %v", err)
	}
	if mode := st.Mode().Perm(); mode != 0o600 {
		t.Fatalf("expected 0600 permissions, got %o", mode)
	}

	if _, err := AddEnvUser(envPath, "bob", "伴侣空间", "Beta-Pass-2!!"); err != nil {
		t.Fatalf("add bob: %v", err)
	}
	if _, err := AddEnvUser(envPath, "alice", "重复", "Another-Pass-3!"); err == nil {
		t.Fatal("expected duplicate add to fail")
	}

	users, err := ListEnvUsers(envPath)
	if err != nil || len(users) != 2 {
		t.Fatalf("list users = %+v, err=%v", users, err)
	}

	if _, err := UpdateEnvUserPassword(envPath, "alice", "New-Alpha-Pass-9!"); err != nil {
		t.Fatalf("passwd alice: %v", err)
	}
	raw, _ := os.ReadFile(envPath)
	parsed := ParseUsersFromEnvContent(string(raw))
	if !auth.VerifyPassword("New-Alpha-Pass-9!", parsed[0].PasswordHash) {
		t.Fatal("updated password failed verification")
	}
	if auth.VerifyPassword("Alpha-Pass-1!", parsed[0].PasswordHash) {
		t.Fatal("old password should no longer verify")
	}

	if _, err := RenameEnvUserLabel(envPath, "bob", "新空间名"); err != nil {
		t.Fatalf("rename bob: %v", err)
	}
	if _, err := RemoveEnvUser(envPath, "bob"); err != nil {
		t.Fatalf("remove bob: %v", err)
	}
	// Refuses deleting the last remaining user
	if _, err := RemoveEnvUser(envPath, "alice"); err == nil || !strings.Contains(err.Error(), "last remaining") {
		t.Fatalf("expected last-user guard error, got: %v", err)
	}
}

func TestUserAdminValidationAndCLIEdgeCases(t *testing.T) {
	dir := t.TempDir()
	envPath := filepath.Join(dir, "desk-flow.env")

	// Reject invalid username & short password
	if _, err := AddEnvUser(envPath, "bad user!", "X", "StrongPass-2026!"); err == nil {
		t.Fatal("expected invalid username to fail")
	}
	if _, err := AddEnvUser(envPath, "alice", "Alice", "short"); err == nil {
		t.Fatal("expected short password to fail")
	}

	// Seed 2 users for CLI subcommand tests
	if _, err := AddEnvUser(envPath, "alice", "Alice", "StrongPass-2026!"); err != nil {
		t.Fatalf("seed alice: %v", err)
	}
	if _, err := AddEnvUser(envPath, "bob", "Bob", "StrongPass-2026!"); err != nil {
		t.Fatalf("seed bob: %v", err)
	}

	if code := RunCLI([]string{"list", "--env", envPath, "--json"}); code != 0 {
		t.Fatalf("RunCLI list --json exit=%d", code)
	}
	if code := RunCLI([]string{"list", "--env", envPath}); code != 0 {
		t.Fatalf("RunCLI list exit=%d", code)
	}
	if code := RunCLI([]string{"rename", "--env", envPath, "--no-restart", "bob", "BobSpace"}); code != 0 {
		t.Fatalf("RunCLI rename exit=%d", code)
	}
	if code := RunCLI([]string{"rm", "--env", envPath, "--no-restart", "bob"}); code != 0 {
		t.Fatalf("RunCLI rm exit=%d", code)
	}
	if code := RunCLI([]string{"rm", "--env", envPath, "--no-restart", "alice"}); code == 0 {
		t.Fatal("RunCLI rm last user should fail")
	}
	if code := RunCLI([]string{"unknown-cmd"}); code == 0 {
		t.Fatal("RunCLI unknown subcommand should return non-zero")
	}
	if code := RunCLI([]string{"--help"}); code == 0 {
		t.Fatal("RunCLI --help should return non-zero usage exit")
	}

	customEnv := filepath.Join(dir, "custom-default.env")
	t.Setenv("DESKFLOW_ENV_FILE", customEnv)
	if got := ResolveDefaultEnvPath(); got != customEnv {
		t.Fatalf("ResolveDefaultEnvPath() = %q, want %q", got, customEnv)
	}
}

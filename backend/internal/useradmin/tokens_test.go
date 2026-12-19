package useradmin

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTokenAdminLifecycleAndZeroPlaintextAtRest(t *testing.T) {
	dir := t.TempDir()
	envPath := filepath.Join(dir, "desk-flow.env")

	if _, err := AddEnvUser(envPath, "alice", "Alice", "StrongPass2026!"); err != nil {
		t.Fatalf("AddEnvUser failed: %v", err)
	}

	// Reject unknown user
	if _, _, err := AddEnvToken(envPath, "ghost", "cli"); err == nil {
		t.Fatalf("expected error for unknown user")
	}

	sum, rawToken, err := AddEnvToken(envPath, "alice", "laptop-cli")
	if err != nil {
		t.Fatalf("AddEnvToken failed: %v", err)
	}
	if sum.UserID != "alice" || sum.Label != "laptop-cli" || !strings.HasPrefix(rawToken, "dfk_") {
		t.Fatalf("unexpected token result: %+v raw=%q", sum, rawToken)
	}

	// Env file must be 0600 and NEVER store plaintext raw token
	info, err := os.Stat(envPath)
	if err != nil {
		t.Fatalf("stat failed: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("expected 0600 mode, got %o", info.Mode().Perm())
	}
	contentBytes, err := os.ReadFile(envPath)
	if err != nil {
		t.Fatalf("read env failed: %v", err)
	}
	if strings.Contains(string(contentBytes), rawToken) {
		t.Fatalf("env file must NOT contain plaintext token")
	}

	list, err := ListEnvTokens(envPath)
	if err != nil || len(list) != 1 || list[0].ID != sum.ID {
		t.Fatalf("unexpected token list: %+v err=%v", list, err)
	}

	removed, err := RevokeEnvToken(envPath, sum.ID)
	if err != nil || removed.ID != sum.ID {
		t.Fatalf("RevokeEnvToken failed: %+v err=%v", removed, err)
	}
	listAfter, err := ListEnvTokens(envPath)
	if err != nil || len(listAfter) != 0 {
		t.Fatalf("expected empty token list after revoke, got %+v err=%v", listAfter, err)
	}

	// Revoking nonexistent token returns error
	if _, err := RevokeEnvToken(envPath, "tok_missing"); err == nil {
		t.Fatal("expected error revoking nonexistent token")
	}

	// CLI subcommands: add, list --json, revoke, and error paths
	if code := RunTokenCLI([]string{"add", "--env", envPath, "--user", "alice", "--label", "ci-cli", "--no-restart", "--json"}); code != 0 {
		t.Fatalf("RunTokenCLI add exit=%d", code)
	}
	if code := RunTokenCLI([]string{"list", "--env", envPath, "--json"}); code != 0 {
		t.Fatalf("RunTokenCLI list --json exit=%d", code)
	}
	tokens, err := ListEnvTokens(envPath)
	if err != nil || len(tokens) != 1 {
		t.Fatalf("expected 1 token from CLI add, got %+v err=%v", tokens, err)
	}
	if code := RunTokenCLI([]string{"revoke", "--env", envPath, "--no-restart", tokens[0].ID}); code != 0 {
		t.Fatalf("RunTokenCLI revoke exit=%d", code)
	}
	if code := RunTokenCLI([]string{"add", "--env", envPath}); code == 0 {
		t.Fatal("RunTokenCLI add without --user should fail")
	}
	if code := RunTokenCLI([]string{"unknown"}); code == 0 {
		t.Fatal("RunTokenCLI unknown subcommand should fail")
	}
}

func TestRemoveEnvUserPurgesUserTokensAndPreservesOthers(t *testing.T) {
	dir := t.TempDir()
	envPath := filepath.Join(dir, "desk-flow.env")

	if _, err := AddEnvUser(envPath, "alice", "Alice", "StrongPass2026!"); err != nil {
		t.Fatalf("AddEnvUser alice: %v", err)
	}
	if _, err := AddEnvUser(envPath, "bob", "Bob", "StrongPass2026!"); err != nil {
		t.Fatalf("AddEnvUser bob: %v", err)
	}
	aliceTok, _, err := AddEnvToken(envPath, "alice", "alice-cli")
	if err != nil {
		t.Fatalf("AddEnvToken alice: %v", err)
	}
	bobTok, _, err := AddEnvToken(envPath, "bob", "bob-cli")
	if err != nil {
		t.Fatalf("AddEnvToken bob: %v", err)
	}

	if _, err := RemoveEnvUser(envPath, "alice"); err != nil {
		t.Fatalf("RemoveEnvUser alice: %v", err)
	}
	remaining, err := ListEnvTokens(envPath)
	if err != nil {
		t.Fatalf("ListEnvTokens: %v", err)
	}
	if len(remaining) != 1 || remaining[0].ID != bobTok.ID || remaining[0].UserID != "bob" {
		t.Fatalf("expected only bob token kept after removing alice, got %+v", remaining)
	}

	// Re-creating alice must not resurrect the purged token
	if _, err := AddEnvUser(envPath, "alice", "AliceNew", "StrongPass2027!"); err != nil {
		t.Fatalf("re-add alice: %v", err)
	}
	afterReadd, err := ListEnvTokens(envPath)
	if err != nil {
		t.Fatalf("ListEnvTokens after re-add: %v", err)
	}
	for _, tok := range afterReadd {
		if tok.ID == aliceTok.ID {
			t.Fatalf("purged token %s resurrected after re-adding alice", aliceTok.ID)
		}
	}
}

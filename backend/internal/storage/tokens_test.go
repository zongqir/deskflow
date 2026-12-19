package storage

import (
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/zongqir/deskflow/backend/internal/auth"
)

func TestTokenStoreReloadsExternalChangesAndProtectsFlushLastUsed(t *testing.T) {
	dir := t.TempDir()
	ts := NewTokenStore(dir)
	ts.SetLastUsedFlushInterval(time.Hour)

	cfg := auth.Config{
		Enabled: true,
		Secret:  "0123456789abcdef0123456789abcdef",
		Users:   []auth.AuthUser{{ID: "alice", Label: "Alice", PasswordHash: "dummy"}},
	}

	info, raw, err := ts.CreateForUser("alice", "cli-1")
	if err != nil {
		t.Fatalf("CreateForUser: %v", err)
	}
	if sess := ts.VerifyBearer(cfg, "Bearer "+raw); sess == nil || sess.ID != "alice" {
		t.Fatalf("expected initial token valid, got %+v", sess)
	}

	// External overwrite revoking the token (and replacing with a different token) must be picked up immediately
	// and FlushLastUsed must NOT resurrect the revoked token.
	tokID2, raw2, hash2, err := auth.GenerateAPIToken()
	if err != nil {
		t.Fatalf("GenerateAPIToken: %v", err)
	}
	payload := tokenFilePayload{
		Tokens: []StoredToken{{
			ID:        tokID2,
			Label:     "external-cli",
			Prefix:    raw2[:12] + "…",
			Hash:      hash2,
			CreatedAt: time.Now().UTC().Format(time.RFC3339),
		}},
	}
	extBytes, _ := json.MarshalIndent(payload, "", "  ")
	tokPath := ts.userTokensPath("alice")
	if err := os.WriteFile(tokPath, extBytes, 0o600); err != nil {
		t.Fatalf("write external tokens.json: %v", err)
	}
	future := time.Now().Add(2 * time.Second)
	_ = os.Chtimes(tokPath, future, future)

	// FlushLastUsed must detect external modification and skip overwriting with stale in-memory state.
	ts.FlushLastUsed()

	if ts.VerifyBearer(cfg, "Bearer "+raw) != nil {
		t.Fatal("revoked token survived external tokens.json rewrite")
	}
	if sess := ts.VerifyBearer(cfg, "Bearer "+raw2); sess == nil || sess.ID != "alice" {
		t.Fatalf("expected externally added token valid, got %+v", sess)
	}
	listed, err := ts.ListForUser(cfg, "alice")
	if err != nil || len(listed) != 1 || listed[0].ID != tokID2 || listed[0].ID == info.ID {
		t.Fatalf("unexpected token list after external rewrite: %+v err=%v", listed, err)
	}

	// Corrupting tokens.json fails closed (ListForUser returns error, VerifyBearer rejects cached token).
	if err := os.WriteFile(tokPath, []byte("{corrupt"), 0o600); err != nil {
		t.Fatalf("write corrupt tokens.json: %v", err)
	}
	future2 := future.Add(2 * time.Second)
	_ = os.Chtimes(tokPath, future2, future2)
	if ts.VerifyBearer(cfg, "Bearer "+raw2) != nil {
		t.Fatal("corrupt tokens.json must fail closed and reject cached token")
	}
	if _, err := ts.ListForUser(cfg, "alice"); err == nil {
		t.Fatal("ListForUser must return error on corrupt tokens.json")
	}

	// Deleting tokens.json removes all cached tokens immediately.
	if err := os.Remove(tokPath); err != nil {
		t.Fatalf("remove tokens.json: %v", err)
	}
	if ts.VerifyBearer(cfg, "Bearer "+raw2) != nil {
		t.Fatal("deleted tokens.json must invalidate token")
	}
	listedAfterDel, err := ts.ListForUser(cfg, "alice")
	if err != nil || len(listedAfterDel) != 0 {
		t.Fatalf("expected empty list after deleting tokens.json, got %+v err=%v", listedAfterDel, err)
	}
}

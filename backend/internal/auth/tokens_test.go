package auth

import (
	"testing"
)

func TestBearerTokenGenerateParseAndVerify(t *testing.T) {
	tokID, raw, hash, err := GenerateAPIToken()
	if err != nil {
		t.Fatalf("GenerateAPIToken failed: %v", err)
	}
	if !TokenIDRe.MatchString(tokID) {
		t.Fatalf("unexpected token id format: %q", tokID)
	}
	if len(raw) < 40 || raw[:4] != "dfk_" {
		t.Fatalf("unexpected raw token format: %q", raw)
	}
	if hash != HashAPIToken(raw) {
		t.Fatalf("hash mismatch")
	}

	serialized := SerializeAPITokens([]APIToken{{ID: tokID, UserID: "alice", Label: "cli", Hash: hash}})
	parsed := ParseAPITokens("'" + serialized + "'")
	if len(parsed) != 1 || parsed[0].ID != tokID || parsed[0].UserID != "alice" || parsed[0].Hash != hash {
		t.Fatalf("roundtrip parse mismatch: %+v", parsed)
	}

	cfg := Config{
		Enabled: true,
		Secret:  "0123456789abcdef0123456789abcdef",
		Users: []AuthUser{
			{ID: "alice", Label: "Alice", PasswordHash: "dummy"},
			{ID: "bob", Label: "Bob", PasswordHash: "dummy"},
		},
		APITokens: parsed,
	}

	sess := VerifyBearerToken(cfg, "Bearer "+raw)
	if sess == nil || sess.ID != "alice" || sess.Label != "Alice" {
		t.Fatalf("expected alice session, got %+v", sess)
	}
	if VerifyBearerToken(cfg, "bearer "+raw) == nil {
		t.Fatalf("case-insensitive Bearer scheme should pass")
	}
	if VerifyBearerToken(cfg, "Bearer "+raw+"x") != nil {
		t.Fatalf("tampered token must be rejected")
	}
	if VerifyBearerToken(cfg, "Basic "+raw) != nil {
		t.Fatalf("non-Bearer scheme must be rejected")
	}

	// Removing user from AUTH_USERS immediately invalidates bound token
	cfgRemoved := cfg
	cfgRemoved.Users = []AuthUser{{ID: "bob", Label: "Bob", PasswordHash: "dummy"}}
	if VerifyBearerToken(cfgRemoved, "Bearer "+raw) != nil {
		t.Fatalf("token bound to removed user must be rejected")
	}
}

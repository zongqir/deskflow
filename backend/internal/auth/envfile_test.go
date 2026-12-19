package auth

import (
	"os"
	"path/filepath"
	"testing"
)

func TestParseEnvContentAndLoadConfigFromEnvFile(t *testing.T) {
	dir := t.TempDir()
	envPath := filepath.Join(dir, "desk-flow.env")

	hash, err := HashPassword("File-Pass-2026!")
	if err != nil {
		t.Fatalf("HashPassword: %v", err)
	}
	content := "# comment line\n" +
		"export AUTH_SECRET=\"0123456789abcdef0123456789abcdef\"\n" +
		"AUTH_USERS='alice|Alice|" + hash + "'\n" +
		"AUTH_API_TOKENS=\n"
	if err := os.WriteFile(envPath, []byte(content), 0o600); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}

	// Present key in file (even empty AUTH_API_TOKENS=) must override fallback envLookup,
	// while absent keys (like AUTH_SESSION_DAYS) fall back to envLookup.
	cfg, err := LoadConfigFromEnvFile(envPath, func(k string) string {
		switch k {
		case "AUTH_API_TOKENS":
			return "tok-stale|alice|stale|" + HashAPIToken("dfk_stale")
		case "AUTH_SESSION_DAYS":
			return "14"
		default:
			return ""
		}
	})
	if err != nil {
		t.Fatalf("LoadConfigFromEnvFile: %v", err)
	}
	if !cfg.Enabled || len(cfg.Users) != 1 || cfg.Users[0].ID != "alice" {
		t.Fatalf("unexpected loaded users: %+v", cfg)
	}
	if len(cfg.APITokens) != 0 {
		t.Fatalf("empty AUTH_API_TOKENS= in file must override fallback env, got %+v", cfg.APITokens)
	}
	if cfg.SessionTTLSec != 14*86400 {
		t.Fatalf("expected SessionTTLSec=14d fallback, got %d", cfg.SessionTTLSec)
	}
	if AuthenticateUser(cfg, "alice", "File-Pass-2026!") == nil {
		t.Fatal("expected authentication against env file hash to succeed")
	}

	// Missing env file falls back cleanly without error
	missingPath := filepath.Join(dir, "missing.env")
	fallbackCfg, err := LoadConfigFromEnvFile(missingPath, func(k string) string {
		if k == "AUTH_USERS" {
			return "bob|Bob|" + hash
		}
		return ""
	})
	if err != nil {
		t.Fatalf("missing env file should not error: %v", err)
	}
	if !fallbackCfg.Enabled || len(fallbackCfg.Users) != 1 || fallbackCfg.Users[0].ID != "bob" {
		t.Fatalf("expected fallback config, got %+v", fallbackCfg)
	}
}

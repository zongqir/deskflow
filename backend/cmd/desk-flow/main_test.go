package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/zongqir/deskflow/backend/internal/auth"
)

func TestLoadStartupEnv(t *testing.T) {
	t.Run("missing env file falls back cleanly without strict flag", func(t *testing.T) {
		dir := t.TempDir()
		missing := filepath.Join(dir, "desk-flow.env")
		hash, err := auth.HashPassword("Fallback-Pass-2026!")
		if err != nil {
			t.Fatalf("HashPassword: %v", err)
		}
		vars, cfg, err := loadStartupEnv(missing, func(k string) string {
			if k == "AUTH_USERS" {
				return "alice|Alice|" + hash
			}
			return ""
		}, nil)
		if err != nil {
			t.Fatalf("expected missing env file without strict mode to succeed, got %v", err)
		}
		if vars != nil {
			t.Fatalf("expected nil file vars, got %v", vars)
		}
		if !cfg.Enabled || len(cfg.Users) != 1 || cfg.Users[0].ID != "alice" {
			t.Fatalf("expected fallback AUTH_USERS to load, got %+v", cfg)
		}

		_, cfgOff, err := loadStartupEnv(missing, func(string) string { return "" }, nil)
		if err != nil {
			t.Fatalf("expected missing env file with no AUTH_USERS to succeed, got %v", err)
		}
		if cfgOff.Enabled {
			t.Fatalf("expected auth off when no env file and no AUTH_USERS, got %+v", cfgOff)
		}
	})

	t.Run("missing env file fails closed with DESKFLOW_ENV_STRICT=1", func(t *testing.T) {
		dir := t.TempDir()
		missing := filepath.Join(dir, "desk-flow.env")
		if _, _, err := loadStartupEnv(missing, func(k string) string {
			if k == "DESKFLOW_ENV_STRICT" {
				return "1"
			}
			return ""
		}, nil); err == nil {
			t.Fatal("expected error when DESKFLOW_ENV_STRICT=1 and env file is missing")
		}
	})

	t.Run("corrupt AUTH_USERS fails closed", func(t *testing.T) {
		dir := t.TempDir()
		corrupt := filepath.Join(dir, "desk-flow.env")
		if err := os.WriteFile(corrupt, []byte("AUTH_USERS=bad_no_pipes\n"), 0o600); err != nil {
			t.Fatalf("WriteFile: %v", err)
		}
		if _, _, err := loadStartupEnv(corrupt, func(string) string { return "" }, nil); err == nil {
			t.Fatal("expected error on corrupt AUTH_USERS")
		}
	})

	t.Run("directory at env path fails closed", func(t *testing.T) {
		dir := t.TempDir()
		if _, _, err := loadStartupEnv(dir, func(string) string { return "" }, nil); err == nil {
			t.Fatal("expected error when env path is a directory")
		}
	})
}

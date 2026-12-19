package storage

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestBoardReadCacheIsolationAndExternalInvalidation(t *testing.T) {
	dir := t.TempDir()
	st := New(dir)
	created, err := st.CreateBoard("缓存盘面")
	if err != nil {
		t.Fatalf("CreateBoard: %v", err)
	}

	// First read populates cache; mutating the returned struct must NOT corrupt cached copy
	got1, err := st.GetBoard(created.ID)
	if err != nil || got1 == nil {
		t.Fatalf("GetBoard #1: %v", err)
	}
	got1.Name = "被外部篡改的副本"

	got2, err := st.GetBoard(created.ID)
	if err != nil || got2 == nil {
		t.Fatalf("GetBoard #2: %v", err)
	}
	if got2.Name != "缓存盘面" {
		t.Fatalf("cache was mutated by caller: got %q", got2.Name)
	}

	// External disk modification must invalidate cache via stat (mtime + size)
	jsonPath := filepath.Join(dir, "boards", created.ID+".json")
	raw, err := os.ReadFile(jsonPath)
	if err != nil {
		t.Fatalf("ReadFile: %v", err)
	}
	modified := strings.Replace(string(raw), "缓存盘面", "外部直改盘面名", 1)
	if err := os.WriteFile(jsonPath, []byte(modified), 0o644); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	future := time.Now().Add(2 * time.Second)
	_ = os.Chtimes(jsonPath, future, future)

	got3, err := st.GetBoard(created.ID)
	if err != nil || got3 == nil {
		t.Fatalf("GetBoard #3: %v", err)
	}
	if got3.Name != "外部直改盘面名" {
		t.Fatalf("expected external edit to invalidate cache, got %q", got3.Name)
	}
}

func TestDeleteBoardMovesFilesToTrashAndPrunesExpired(t *testing.T) {
	dir := t.TempDir()
	st := New(dir)
	created, err := st.CreateBoard("待软删盘面")
	if err != nil {
		t.Fatalf("CreateBoard: %v", err)
	}

	// Seed an expired trash entry (>14 days old) AND a companion orphan snapshot directory
	expiredDir := filepath.Join(dir, ".trash", "board-expired-1")
	if err := os.MkdirAll(expiredDir, 0o700); err != nil {
		t.Fatalf("MkdirAll expired trash: %v", err)
	}
	orphanSnapDir := filepath.Join(dir, ".snapshots", "board-expired")
	if err := os.MkdirAll(orphanSnapDir, 0o700); err != nil {
		t.Fatalf("MkdirAll orphan snapshot: %v", err)
	}
	if err := os.WriteFile(filepath.Join(orphanSnapDir, "1700000000000-r1-pre_delete.json"), []byte(`{}`), 0o600); err != nil {
		t.Fatalf("WriteFile orphan snapshot: %v", err)
	}
	oldTime := time.Now().Add(-16 * 24 * time.Hour)
	_ = os.Chtimes(expiredDir, oldTime, oldTime)

	if err := st.DeleteBoard(created.ID); err != nil {
		t.Fatalf("DeleteBoard: %v", err)
	}

	// Active board file removed from boards/
	if _, err := os.Stat(filepath.Join(dir, "boards", created.ID+".json")); !os.IsNotExist(err) {
		t.Fatalf("expected active board json to be removed, err=%v", err)
	}

	// Expired orphan snapshot directory must be reclaimed, while active trashed board's snapshot survives
	if _, err := os.Stat(orphanSnapDir); !os.IsNotExist(err) {
		t.Fatalf("expected orphan snapshot dir for expired trash board to be pruned, err=%v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, ".snapshots", created.ID)); err != nil {
		t.Fatalf("expected snapshot dir for non-expired trashed board to survive, err=%v", err)
	}

	// Expired trash pruned; newly deleted board preserved in .trash/<id>-<ts>/
	entries, err := os.ReadDir(filepath.Join(dir, ".trash"))
	if err != nil {
		t.Fatalf("ReadDir .trash: %v", err)
	}
	foundTrashed := false
	for _, e := range entries {
		if e.Name() == "board-expired-1" {
			t.Fatalf("expired trash directory was not pruned")
		}
		if strings.HasPrefix(e.Name(), created.ID+"-") {
			if _, err := os.Stat(filepath.Join(dir, ".trash", e.Name(), created.ID+".json")); err == nil {
				foundTrashed = true
			}
		}
	}
	if !foundTrashed {
		t.Fatalf("expected deleted board json to be preserved in .trash")
	}
}

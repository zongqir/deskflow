package storage

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/zongqir/deskflow/backend/internal/model"
)

type ValidationError struct {
	Msg string
}

func (e *ValidationError) Error() string { return e.Msg }

type ConflictError struct {
	Current model.Board
}

func (e *ConflictError) Error() string { return "Board has been modified on another device" }

// CorruptDataError signals malformed persisted JSON so callers refuse destructive overwrites.
type CorruptDataError struct {
	Path string
	Err  error
}

func (e *CorruptDataError) Error() string {
	return fmt.Sprintf("corrupt data file %s: %v", filepath.Base(e.Path), e.Err)
}

func (e *CorruptDataError) Unwrap() error { return e.Err }

type indexFile struct {
	ActiveBoardID *string  `json:"activeBoardId"`
	Order         []string `json:"order"`
}

func safeID(id string) (string, error) {
	if !model.BoardIDRe.MatchString(id) {
		return "", &ValidationError{Msg: "Invalid board id"}
	}
	return id, nil
}

func syncDir(dirPath string) {
	d, err := os.Open(dirPath)
	if err != nil {
		return
	}
	_ = d.Sync()
	_ = d.Close()
}

func atomicWriteFile(filePath string, data []byte) error {
	dirPath := filepath.Dir(filePath)
	if err := os.MkdirAll(dirPath, 0o700); err != nil {
		return err
	}
	rnd := make([]byte, 4)
	_, _ = rand.Read(rnd)
	tmpPath := fmt.Sprintf("%s.tmp.%d.%d.%s", filePath, os.Getpid(), time.Now().UnixNano(), hex.EncodeToString(rnd))
	f, err := os.OpenFile(tmpPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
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
	if err := os.Rename(tmpPath, filePath); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	syncDir(dirPath)
	return nil
}

func normalizeSweptLog(items []model.SweptItem) []model.SweptItem {
	if len(items) == 0 {
		return nil
	}
	limit := len(items)
	if limit > 200 {
		limit = 200
	}
	out := make([]model.SweptItem, 0, limit)
	for _, it := range items[:limit] {
		if it.Title == "" || it.SweptAt == "" {
			continue
		}
		w := 0
		if it.Weight == 1 || it.Weight == -1 {
			w = it.Weight
		}
		titleRunes := []rune(it.Title)
		if len(titleRunes) > 120 {
			it.Title = string(titleRunes[:120])
		}
		if r := []rune(it.SweptAt); len(r) > 64 {
			it.SweptAt = string(r[:64])
		}
		if r := []rune(it.Deadline); len(r) > 16 {
			it.Deadline = string(r[:16])
		}
		rawTrail := it.Path
		if rawTrail == nil {
			rawTrail = []string{}
		}
		if len(rawTrail) > 16 {
			rawTrail = rawTrail[:16]
		}
		trail := make([]string, len(rawTrail))
		for j, seg := range rawTrail {
			if sr := []rune(seg); len(sr) > 120 {
				trail[j] = string(sr[:120])
			} else {
				trail[j] = seg
			}
		}
		out = append(out, model.SweptItem{
			Title:    it.Title,
			Path:     trail,
			SweptAt:  it.SweptAt,
			Deadline: it.Deadline,
			Weight:   w,
		})
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// MigrateLegacyRootDataIfNeeded losslessly moves pre-multiuser root data into data/users/<primaryUserID>/.
func MigrateLegacyRootDataIfNeeded(dataDir, primaryUserID string) error {
	userDir := filepath.Join(dataDir, "users", primaryUserID)
	if _, err := os.Stat(userDir); err == nil {
		return nil
	}
	legacyBoards := filepath.Join(dataDir, "boards")
	legacyIndex := filepath.Join(dataDir, "index.json")
	_, errB := os.Stat(legacyBoards)
	_, errI := os.Stat(legacyIndex)
	hasBoards := errB == nil
	hasIndex := errI == nil
	if !hasBoards && !hasIndex {
		return nil
	}
	if err := os.MkdirAll(userDir, 0o700); err != nil {
		return err
	}
	if hasBoards {
		if err := os.Rename(legacyBoards, filepath.Join(userDir, "boards")); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	if hasIndex {
		if err := os.Rename(legacyIndex, filepath.Join(userDir, "index.json")); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

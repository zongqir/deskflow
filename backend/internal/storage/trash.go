package storage

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/model"
	"github.com/zongqir/deskflow/backend/internal/sanitize"
)

var trashIDRe = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,80}-[0-9]{10,16}$`)

// TrashBoardItem summarizes a soft-deleted board sitting in .trash/ within the 14-day retention window.
type TrashBoardItem struct {
	TrashID   string `json:"trashId"`
	BoardID   string `json:"boardId"`
	Name      string `json:"name"`
	CardCount int    `json:"cardCount"`
	DeletedAt string `json:"deletedAt"`
}

func findTrashBoardJSON(entryDir string) (boardPath string, board model.Board, ok bool) {
	files, err := os.ReadDir(entryDir)
	if err != nil {
		return "", model.Board{}, false
	}
	for _, f := range files {
		if f.IsDir() || !strings.HasSuffix(f.Name(), ".json") || strings.HasSuffix(f.Name(), ".sources.json") {
			continue
		}
		p := filepath.Join(entryDir, f.Name())
		raw, err := os.ReadFile(p)
		if err != nil {
			continue
		}
		var b model.Board
		if err := json.Unmarshal(raw, &b); err != nil || b.ID == "" {
			continue
		}
		return p, b, true
	}
	return "", model.Board{}, false
}

func (s *BoardStorage) ListTrashBoards() ([]TrashBoardItem, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureInitLocked(); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	s.pruneTrashLocked(now)
	entries, err := os.ReadDir(s.trashDir)
	if err != nil {
		if os.IsNotExist(err) {
			return []TrashBoardItem{}, nil
		}
		return nil, err
	}
	type trashWithTs struct {
		item TrashBoardItem
		tsMs int64
	}
	out := make([]trashWithTs, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() || !trashIDRe.MatchString(e.Name()) {
			continue
		}
		dir := filepath.Join(s.trashDir, e.Name())
		_, b, ok := findTrashBoardJSON(dir)
		if !ok {
			continue
		}
		lastDash := strings.LastIndexByte(e.Name(), '-')
		tsMs, _ := strconv.ParseInt(e.Name()[lastDash+1:], 10, 64)
		deletedAt := now.Format(time.RFC3339Nano)
		if tsMs > 0 {
			deletedAt = time.UnixMilli(tsMs).UTC().Format(time.RFC3339Nano)
		}
		sm := SummarizeBoard(b, now)
		out = append(out, trashWithTs{
			tsMs: tsMs,
			item: TrashBoardItem{
				TrashID:   e.Name(),
				BoardID:   b.ID,
				Name:      b.Name,
				CardCount: sm.CardCount,
				DeletedAt: deletedAt,
			},
		})
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].tsMs > out[j].tsMs
	})
	res := make([]TrashBoardItem, len(out))
	for i, it := range out {
		res[i] = it.item
	}
	return res, nil
}

func (s *BoardStorage) RestoreTrashBoard(trashID string) (model.Board, error) {
	if !trashIDRe.MatchString(trashID) {
		return model.Board{}, &ValidationError{Msg: "Invalid trash id"}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureInitLocked(); err != nil {
		return model.Board{}, err
	}
	entryDir := filepath.Join(s.trashDir, trashID)
	info, err := os.Stat(entryDir)
	if err != nil || !info.IsDir() {
		return model.Board{}, &NotFoundError{Msg: "Trash item not found"}
	}
	_, b, ok := findTrashBoardJSON(entryDir)
	if !ok {
		return model.Board{}, &NotFoundError{Msg: "Trash board data missing"}
	}
	if err := model.ValidateCanvasLayer(&b.Root, 0); err != nil {
		return model.Board{}, &ValidationError{Msg: "Trash board data invalid"}
	}
	targetID := b.ID
	if _, err := safeID(targetID); err != nil {
		targetID = ""
	}
	if targetID != "" {
		if _, err := os.Stat(s.boardJSONPath(targetID)); err == nil {
			targetID = ""
		}
	}
	now := time.Now().UTC()
	if targetID == "" {
		rnd := make([]byte, 2)
		_, _ = rand.Read(rnd)
		targetID = fmt.Sprintf("board-%s-%s", strconv.FormatInt(now.UnixMilli(), 36), hex.EncodeToString(rnd))
	}

	model.NormalizeCanvasLayer(&b.Root)
	sanitize.CanvasLayer(&b.Root)
	nowISO := now.Format(time.RFC3339Nano)
	schemaVer := b.SchemaVersion
	if schemaVer != 1 && schemaVer != 2 {
		schemaVer = 2
	}
	restored := model.Board{
		ID:            targetID,
		Name:          b.Name,
		Archived:      false,
		CreatedAt:     b.CreatedAt,
		UpdatedAt:     nowISO,
		Rev:           max(1, b.Rev+1),
		SchemaVersion: schemaVer,
		SweptLog:      normalizeSweptLog(b.SweptLog),
		Root:          b.Root,
	}
	if strings.TrimSpace(restored.Name) == "" {
		restored.Name = "还原的盘面"
	}
	if restored.CreatedAt == "" {
		restored.CreatedAt = nowISO
	}
	if err := s.writeBoardFilesLocked(restored); err != nil {
		return model.Board{}, err
	}

	// Restore companion .sources.json if present in the trash folder.
	srcFiles, _ := os.ReadDir(entryDir)
	for _, f := range srcFiles {
		if !f.IsDir() && strings.HasSuffix(f.Name(), ".sources.json") {
			if raw, err := os.ReadFile(filepath.Join(entryDir, f.Name())); err == nil {
				_ = atomicWriteFile(s.boardSourcesPath(targetID), raw)
			}
			break
		}
	}

	idx, err := s.readIndexLocked()
	if err != nil {
		return model.Board{}, err
	}
	nextOrder := []string{targetID}
	for _, existing := range idx.Order {
		if existing != targetID {
			nextOrder = append(nextOrder, existing)
		}
	}
	idx.Order = nextOrder
	idCopy := targetID
	idx.ActiveBoardID = &idCopy
	if err := s.writeIndexLocked(idx); err != nil {
		return model.Board{}, err
	}
	_ = os.RemoveAll(entryDir)
	return restored, nil
}

package storage

import (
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

const (
	defaultAutoSnapshotInterval = 10 * time.Minute
	maxSnapshotsPerBoard        = 15
)

var snapshotIDRe = regexp.MustCompile(`^[0-9]{10,16}-r[0-9]{1,9}-[a-z_]{2,24}$`)

type cachedSnapshotMeta struct {
	modTimeNano int64
	size        int64
	meta        BoardSnapshotMeta
}

// BoardSnapshotMeta summarizes a point-in-time recovery snapshot stored under .snapshots/<boardId>/.
type BoardSnapshotMeta struct {
	ID        string `json:"id"`
	BoardID   string `json:"boardId"`
	Rev       int    `json:"rev"`
	Name      string `json:"name"`
	CardCount int    `json:"cardCount"`
	Reason    string `json:"reason"`
	CreatedAt string `json:"createdAt"`
}

// SetSnapshotInterval overrides the automatic throttle interval (primarily for deterministic unit tests).
func (s *BoardStorage) SetSnapshotInterval(d time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.snapshotInterval = d
}

func (s *BoardStorage) boardSnapshotsDir(cleanID string) string {
	return filepath.Join(s.snapshotsDir, cleanID)
}

func parseSnapshotFilename(name string) (id string, tsMs int64, rev int, reason string, ok bool) {
	if !strings.HasSuffix(name, ".json") {
		return "", 0, 0, "", false
	}
	base := strings.TrimSuffix(name, ".json")
	if !snapshotIDRe.MatchString(base) {
		return "", 0, 0, "", false
	}
	parts := strings.SplitN(base, "-", 3)
	if len(parts) != 3 || !strings.HasPrefix(parts[1], "r") {
		return "", 0, 0, "", false
	}
	ms, err1 := strconv.ParseInt(parts[0], 10, 64)
	rv, err2 := strconv.Atoi(strings.TrimPrefix(parts[1], "r"))
	if err1 != nil || err2 != nil {
		return "", 0, 0, "", false
	}
	return base, ms, rv, parts[2], true
}

func (s *BoardStorage) maybeRecordSnapshotLocked(board model.Board, reason string, force bool) {
	if board.ID == "" {
		return
	}
	if reason == "" {
		reason = "auto"
	}
	dir := s.boardSnapshotsDir(board.ID)
	now := time.Now().UTC()

	if !force {
		interval := s.snapshotInterval
		if interval <= 0 {
			interval = defaultAutoSnapshotInterval
		}
		if entries, err := os.ReadDir(dir); err == nil {
			var latestMs int64
			for _, e := range entries {
				if e.IsDir() {
					continue
				}
				if _, ms, _, _, ok := parseSnapshotFilename(e.Name()); ok && ms > latestMs {
					latestMs = ms
				}
			}
			if latestMs > 0 && now.Sub(time.UnixMilli(latestMs)) < interval {
				return
			}
		}
	}

	if err := os.MkdirAll(dir, 0o700); err != nil {
		return
	}
	tsMs := now.UnixMilli()
	var filePath string
	for attempt := 0; attempt < 20; attempt++ {
		candidate := filepath.Join(dir, fmt.Sprintf("%d-r%d-%s.json", tsMs, board.Rev, reason))
		if _, err := os.Stat(candidate); os.IsNotExist(err) {
			filePath = candidate
			break
		}
		tsMs++
	}
	if filePath == "" {
		return
	}
	raw, err := json.Marshal(board)
	if err != nil {
		return
	}
	if err := atomicWriteFile(filePath, raw); err != nil {
		return
	}
	s.pruneBoardSnapshotsLocked(dir)
}

func (s *BoardStorage) pruneBoardSnapshotsLocked(dir string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	type snapFile struct {
		name string
		tsMs int64
	}
	files := make([]snapFile, 0, len(entries))
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		if _, ms, _, _, ok := parseSnapshotFilename(e.Name()); ok {
			files = append(files, snapFile{name: e.Name(), tsMs: ms})
		}
	}
	if len(files) <= maxSnapshotsPerBoard {
		return
	}
	sort.Slice(files, func(i, j int) bool {
		return files[i].tsMs > files[j].tsMs
	})
	for _, old := range files[maxSnapshotsPerBoard:] {
		_ = os.Remove(filepath.Join(dir, old.name))
	}
}

func (s *BoardStorage) ListBoardSnapshots(boardID string) ([]BoardSnapshotMeta, error) {
	cleanID, err := safeID(boardID)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureInitLocked(); err != nil {
		return nil, err
	}
	dir := s.boardSnapshotsDir(cleanID)
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return []BoardSnapshotMeta{}, nil
		}
		return nil, err
	}
	type metaWithTs struct {
		meta BoardSnapshotMeta
		tsMs int64
	}
	now := time.Now()
	items := make([]metaWithTs, 0, len(entries))
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		snapID, tsMs, rev, reason, ok := parseSnapshotFilename(e.Name())
		if !ok {
			continue
		}
		snapPath := filepath.Join(dir, e.Name())
		info, err := e.Info()
		if err != nil {
			continue
		}
		cacheKey := cleanID + "/" + e.Name()
		if cached, hit := s.snapshotCache[cacheKey]; hit && cached.modTimeNano == info.ModTime().UnixNano() && cached.size == info.Size() {
			items = append(items, metaWithTs{tsMs: tsMs, meta: cached.meta})
			continue
		}
		raw, err := os.ReadFile(snapPath)
		if err != nil {
			continue
		}
		var b model.Board
		if err := json.Unmarshal(raw, &b); err != nil {
			continue
		}
		sm := SummarizeBoard(b, now)
		meta := BoardSnapshotMeta{
			ID:        snapID,
			BoardID:   cleanID,
			Rev:       rev,
			Name:      b.Name,
			CardCount: sm.CardCount,
			Reason:    reason,
			CreatedAt: time.UnixMilli(tsMs).UTC().Format(time.RFC3339Nano),
		}
		if s.snapshotCache == nil {
			s.snapshotCache = make(map[string]cachedSnapshotMeta)
		}
		if len(s.snapshotCache) > 512 {
			clear(s.snapshotCache)
		}
		s.snapshotCache[cacheKey] = cachedSnapshotMeta{
			modTimeNano: info.ModTime().UnixNano(),
			size:        info.Size(),
			meta:        meta,
		}
		items = append(items, metaWithTs{
			tsMs: tsMs,
			meta: meta,
		})
	}
	sort.Slice(items, func(i, j int) bool {
		return items[i].tsMs > items[j].tsMs
	})
	out := make([]BoardSnapshotMeta, len(items))
	for i, it := range items {
		out[i] = it.meta
	}
	return out, nil
}

func (s *BoardStorage) GetBoardSnapshot(boardID, snapID string) (model.Board, error) {
	cleanID, err := safeID(boardID)
	if err != nil {
		return model.Board{}, err
	}
	if !snapshotIDRe.MatchString(snapID) {
		return model.Board{}, &ValidationError{Msg: "Invalid snapshot id"}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureInitLocked(); err != nil {
		return model.Board{}, err
	}
	snapPath := filepath.Join(s.boardSnapshotsDir(cleanID), snapID+".json")
	raw, err := os.ReadFile(snapPath)
	if err != nil {
		if os.IsNotExist(err) {
			return model.Board{}, &NotFoundError{Msg: "Snapshot not found"}
		}
		return model.Board{}, err
	}
	var snap model.Board
	if err := json.Unmarshal(raw, &snap); err != nil {
		return model.Board{}, &CorruptDataError{Path: snapPath, Err: err}
	}
	if err := model.ValidateCanvasLayer(&snap.Root, 0); err != nil {
		return model.Board{}, &ValidationError{Msg: "Invalid snapshot content"}
	}
	model.NormalizeCanvasLayer(&snap.Root)
	snap.ID = cleanID
	return snap, nil
}

func (s *BoardStorage) RestoreBoardSnapshot(boardID, snapID string) (model.Board, error) {
	cleanID, err := safeID(boardID)
	if err != nil {
		return model.Board{}, err
	}
	if !snapshotIDRe.MatchString(snapID) {
		return model.Board{}, &ValidationError{Msg: "Invalid snapshot id"}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureInitLocked(); err != nil {
		return model.Board{}, err
	}
	snapPath := filepath.Join(s.boardSnapshotsDir(cleanID), snapID+".json")
	raw, err := os.ReadFile(snapPath)
	if err != nil {
		if os.IsNotExist(err) {
			return model.Board{}, &NotFoundError{Msg: "Snapshot not found"}
		}
		return model.Board{}, err
	}
	var snap model.Board
	if err := json.Unmarshal(raw, &snap); err != nil {
		return model.Board{}, &CorruptDataError{Path: snapPath, Err: err}
	}
	if err := model.ValidateCanvasLayer(&snap.Root, 0); err != nil {
		return model.Board{}, &ValidationError{Msg: "Invalid snapshot content"}
	}

	existing, err := s.readBoardUnsafeLocked(cleanID)
	if err != nil {
		return model.Board{}, err
	}
	if existing != nil {
		// Always preserve the pre-restore state so every rollback is reversible.
		s.maybeRecordSnapshotLocked(*existing, "pre_restore", true)
	}

	model.NormalizeCanvasLayer(&snap.Root)
	sanitize.CanvasLayer(&snap.Root)
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	nextRev := 1
	createdAt := snap.CreatedAt
	if existing != nil {
		nextRev = existing.Rev + 1
		if existing.CreatedAt != "" {
			createdAt = existing.CreatedAt
		}
	}
	if createdAt == "" {
		createdAt = nowISO
	}
	schemaVer := snap.SchemaVersion
	if schemaVer != 1 && schemaVer != 2 {
		schemaVer = 2
	}
	restored := model.Board{
		ID:            cleanID,
		Name:          snap.Name,
		Archived:      snap.Archived,
		CreatedAt:     createdAt,
		UpdatedAt:     nowISO,
		Rev:           nextRev,
		SchemaVersion: schemaVer,
		SweptLog:      normalizeSweptLog(snap.SweptLog),
		Root:          snap.Root,
	}
	if strings.TrimSpace(restored.Name) == "" {
		restored.Name = "恢复的盘面"
	}
	if err := s.writeBoardFilesLocked(restored); err != nil {
		return model.Board{}, err
	}
	idx, err := s.readIndexLocked()
	if err != nil {
		return model.Board{}, err
	}
	found := false
	for _, x := range idx.Order {
		if x == cleanID {
			found = true
			break
		}
	}
	if !found {
		idx.Order = append([]string{cleanID}, idx.Order...)
		if err := s.writeIndexLocked(idx); err != nil {
			return model.Board{}, err
		}
	}
	return restored, nil
}

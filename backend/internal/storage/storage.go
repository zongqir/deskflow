package storage

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/zongqir/deskflow/backend/internal/model"
	"github.com/zongqir/deskflow/backend/internal/sanitize"
)

// BoardStorage serializes reads/writes per user directory with atomic temp-file writes, stat-verified read cache, and optimistic rev locks.
type BoardStorage struct {
	boardsDir        string
	indexPath        string
	trashDir         string
	snapshotsDir     string
	snapshotInterval time.Duration
	cache            map[string]cachedBoard
	corruptCache     map[string]corruptCacheEntry
	snapshotCache    map[string]cachedSnapshotMeta
	cacheSeq         uint64
	mu               sync.RWMutex
	inited           atomic.Bool
	initLocale       atomic.Value
}

func (s *BoardStorage) SetPreferredLocale(locale string) {
	if !s.inited.Load() {
		s.initLocale.Store(locale)
	}
}

func (s *BoardStorage) preferredLocale() string {
	if v := s.initLocale.Load(); v != nil {
		if str, ok := v.(string); ok {
			return str
		}
	}
	return ""
}

func New(dataDir string) *BoardStorage {
	return &BoardStorage{
		boardsDir:        filepath.Join(dataDir, "boards"),
		indexPath:        filepath.Join(dataDir, "index.json"),
		trashDir:         filepath.Join(dataDir, ".trash"),
		snapshotsDir:     filepath.Join(dataDir, ".snapshots"),
		snapshotInterval: defaultAutoSnapshotInterval,
		cache:            make(map[string]cachedBoard),
		corruptCache:     make(map[string]corruptCacheEntry),
		snapshotCache:    make(map[string]cachedSnapshotMeta),
	}
}

func buildBoardListResult(idx indexFile, entries []*cachedBoard) (*string, []model.BoardSummary) {
	now := time.Now()
	summaries := make([]model.BoardSummary, 0, len(entries))
	for _, ce := range entries {
		summaries = append(summaries, SummarizeBoard(ce.board, now))
	}
	attachBacklinksToSummaries(entries, summaries)
	activeID := idx.ActiveBoardID
	foundActive := false
	if activeID != nil {
		for _, sm := range summaries {
			if sm.ID == *activeID {
				foundActive = true
				break
			}
		}
	}
	if !foundActive {
		activeID = nil
		for i := range summaries {
			if !summaries[i].Archived {
				id := summaries[i].ID
				activeID = &id
				break
			}
		}
		if activeID == nil && len(summaries) > 0 {
			id := summaries[0].ID
			activeID = &id
		}
	}
	return activeID, summaries
}

func (s *BoardStorage) ListBoards() (*string, []model.BoardSummary, error) {
	s.mu.RLock()
	idx, entries, hit, err := s.tryLoadOrderedCachedEntriesRLocked()
	if hit && err == nil {
		activeID, summaries := buildBoardListResult(idx, entries)
		s.mu.RUnlock()
		return activeID, summaries, nil
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	idx, entries, err = s.loadOrderedCachedEntriesLocked()
	if err != nil {
		return nil, nil, err
	}
	activeID, summaries := buildBoardListResult(idx, entries)
	return activeID, summaries, nil
}

func (s *BoardStorage) GetBoard(id string) (*model.Board, error) {
	cleanID, err := safeID(id)
	if err != nil {
		return nil, err
	}
	s.mu.RLock()
	ce, hit, err := s.tryReadCachedEntryRLocked(cleanID)
	if hit && err == nil {
		if ce == nil {
			s.mu.RUnlock()
			return nil, nil
		}
		cloned := cloneBoard(ce.board)
		s.mu.RUnlock()
		return &cloned, nil
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureInitLocked(); err != nil {
		return nil, err
	}
	return s.readBoardUnsafeLocked(cleanID)
}

func (s *BoardStorage) CreateBoard(name string) (model.Board, error) {
	return s.CreateBoardForLocale(name, "")
}

func (s *BoardStorage) CreateBoardForLocale(name, locale string) (model.Board, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	idx, err := s.readIndexLocked()
	if err != nil {
		return model.Board{}, err
	}
	now := time.Now()
	nowISO := now.UTC().Format(time.RFC3339Nano)
	rnd := make([]byte, 2)
	_, _ = rand.Read(rnd)
	id := fmt.Sprintf("board-%s-%s", strconv.FormatInt(now.UnixMilli(), 36), hex.EncodeToString(rnd))
	cleanName := strings.TrimSpace(name)
	if cleanName == "" {
		if isZhLocale(locale) {
			cleanName = fmt.Sprintf("%d月%d日", int(now.Month()), now.Day())
		} else {
			cleanName = now.Format("Jan 2")
		}
	}
	board := model.Board{
		ID:            id,
		Name:          cleanName,
		Archived:      false,
		CreatedAt:     nowISO,
		UpdatedAt:     nowISO,
		Rev:           1,
		SchemaVersion: 2,
		Root: model.CanvasLayer{
			Nodes:    []model.CardNode{},
			Edges:    []model.EdgeItem{},
			Viewport: &model.ViewportState{X: 0, Y: 0, Scale: 1},
		},
	}
	if err := s.writeBoardFilesLocked(board); err != nil {
		return model.Board{}, err
	}
	nextOrder := []string{id}
	for _, existing := range idx.Order {
		if existing != id {
			nextOrder = append(nextOrder, existing)
		}
	}
	idx.Order = nextOrder
	idx.ActiveBoardID = &id
	if err := s.writeIndexLocked(idx); err != nil {
		return model.Board{}, err
	}
	return board, nil
}

func (s *BoardStorage) SaveBoard(id string, payload model.SaveBoardPayload) (model.Board, error) {
	cleanID, err := safeID(id)
	if err != nil {
		return model.Board{}, err
	}
	if payload.SchemaVersion != nil && *payload.SchemaVersion != 1 && *payload.SchemaVersion != 2 {
		return model.Board{}, &ValidationError{Msg: "Invalid board schemaVersion"}
	}
	var preparedRoot *model.CanvasLayer
	if payload.Root != nil {
		if err := model.ValidateCanvasLayer(payload.Root, 0); err != nil {
			return model.Board{}, &ValidationError{Msg: "Invalid board root payload"}
		}
		clonedRoot := cloneLayer(*payload.Root)
		model.NormalizeCanvasLayer(&clonedRoot)
		sanitize.CanvasLayer(&clonedRoot)
		preparedRoot = &clonedRoot
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureInitLocked(); err != nil {
		return model.Board{}, err
	}
	existing, err := s.readBoardUnsafeLocked(cleanID)
	if err != nil {
		return model.Board{}, err
	}

	if payload.Name != nil && len([]rune(strings.TrimSpace(*payload.Name))) > 160 {
		return model.Board{}, &ValidationError{Msg: "Board name exceeds 160 characters"}
	}
	if existing == nil && (payload.ExpectedRev != nil || payload.ExpectedUpdatedAt != nil) {
		return model.Board{}, &NotFoundError{Msg: "Board not found"}
	}
	if existing != nil {
		if payload.ExpectedRev != nil {
			if existing.Rev != *payload.ExpectedRev {
				return model.Board{}, &ConflictError{Current: *existing}
			}
		} else if payload.ExpectedUpdatedAt != nil {
			if existing.UpdatedAt != *payload.ExpectedUpdatedAt {
				return model.Board{}, &ConflictError{Current: *existing}
			}
		}
	}

	var nextRoot model.CanvasLayer
	if preparedRoot != nil {
		nextRoot = *preparedRoot
	} else if existing != nil {
		nextRoot = existing.Root
	} else {
		nextRoot = model.CanvasLayer{
			Nodes:    []model.CardNode{},
			Edges:    []model.EdgeItem{},
			Viewport: &model.ViewportState{X: 0, Y: 0, Scale: 1},
		}
	}

	var nextSwept []model.SweptItem
	if payload.SweptLog != nil {
		nextSwept = normalizeSweptLog(*payload.SweptLog)
	} else if existing != nil {
		nextSwept = existing.SweptLog
	}

	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	name := "未命名盘面"
	if existing != nil && existing.Name != "" {
		name = existing.Name
	}
	if payload.Name != nil && strings.TrimSpace(*payload.Name) != "" {
		name = strings.TrimSpace(*payload.Name)
	}

	archived := false
	if existing != nil {
		archived = existing.Archived
	}
	if payload.Archived != nil {
		archived = *payload.Archived
	}

	createdAt := nowISO
	rev := 1
	if existing != nil {
		if existing.CreatedAt != "" {
			createdAt = existing.CreatedAt
		}
		rev = existing.Rev + 1
	}

	schemaVersion := 2
	if existing != nil && existing.SchemaVersion > 0 {
		schemaVersion = existing.SchemaVersion
	}
	if payload.SchemaVersion != nil {
		schemaVersion = *payload.SchemaVersion
	}

	if existing != nil && payload.Root != nil {
		if payload.ExpectedRev == nil && payload.ExpectedUpdatedAt == nil && existing.Rev > 1 {
			s.maybeRecordSnapshotLocked(*existing, "force_overwrite", true)
		} else {
			s.maybeRecordSnapshotLocked(*existing, "auto", false)
		}
	}

	next := model.Board{
		ID:            cleanID,
		Name:          name,
		Archived:      archived,
		CreatedAt:     createdAt,
		UpdatedAt:     nowISO,
		Rev:           rev,
		SchemaVersion: schemaVersion,
		SweptLog:      nextSwept,
		Root:          nextRoot,
	}
	if err := s.writeBoardFilesLocked(next); err != nil {
		return model.Board{}, err
	}

	idx, err := s.readIndexLocked()
	if err != nil {
		return model.Board{}, err
	}
	found := false
	for _, x := range idx.Order {
		if x == next.ID {
			found = true
			break
		}
	}
	idxChanged := !found
	if !found {
		idx.Order = append([]string{next.ID}, idx.Order...)
	}
	if !next.Archived && (idx.ActiveBoardID == nil || *idx.ActiveBoardID != next.ID) {
		idCopy := next.ID
		idx.ActiveBoardID = &idCopy
		idxChanged = true
	}
	if idxChanged {
		if err := s.writeIndexLocked(idx); err != nil {
			return model.Board{}, err
		}
	}
	return next, nil
}

func (s *BoardStorage) SetActiveBoard(id string) error {
	cleanID, err := safeID(id)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	idx, err := s.readIndexLocked()
	if err != nil {
		return err
	}
	idx.ActiveBoardID = &cleanID
	return s.writeIndexLocked(idx)
}

func (s *BoardStorage) DeleteBoard(id string) error {
	cleanID, err := safeID(id)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	idx, err := s.readIndexLocked()
	if err != nil {
		return err
	}
	nextOrder := make([]string, 0, len(idx.Order))
	for _, x := range idx.Order {
		if x != cleanID {
			nextOrder = append(nextOrder, x)
		}
	}
	idx.Order = nextOrder
	if idx.ActiveBoardID != nil && *idx.ActiveBoardID == cleanID {
		if len(nextOrder) > 0 {
			first := nextOrder[0]
			idx.ActiveBoardID = &first
		} else {
			idx.ActiveBoardID = nil
		}
	}
	existing, _ := s.readBoardUnsafeLocked(cleanID)
	if existing != nil {
		s.maybeRecordSnapshotLocked(*existing, "pre_delete", true)
	}
	delete(s.cache, cleanID)
	delete(s.corruptCache, cleanID)
	prefix := cleanID + "/"
	for k := range s.snapshotCache {
		if strings.HasPrefix(k, prefix) {
			delete(s.snapshotCache, k)
		}
	}
	s.moveBoardFilesToTrashLocked(cleanID)
	return s.writeIndexLocked(idx)
}

func (s *BoardStorage) SearchAndTriage(query string, now time.Time) (string, []model.SearchHit, error) {
	s.mu.RLock()
	_, entries, hit, err := s.tryLoadOrderedCachedEntriesRLocked()
	if hit && err == nil {
		q, hits := runSearchOnCachedEntries(entries, query, now)
		s.mu.RUnlock()
		return q, hits, nil
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	_, entries, err = s.loadOrderedCachedEntriesLocked()
	if err != nil {
		return "", nil, err
	}
	q, hits := runSearchOnCachedEntries(entries, query, now)
	return q, hits, nil
}

func (s *BoardStorage) ToggleNodeDoneAtPath(boardID string, nodePath []string, nodeID string, targetDone *bool, expectedRev *int) (*model.Board, bool, error) {
	cleanID, err := safeID(boardID)
	if err != nil {
		return nil, false, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureInitLocked(); err != nil {
		return nil, false, err
	}
	existing, err := s.readBoardUnsafeLocked(cleanID)
	if err != nil || existing == nil {
		return nil, false, err
	}
	if expectedRev != nil && existing.Rev != *expectedRev {
		return nil, false, &ConflictError{Current: *existing}
	}

	curLayer := &existing.Root
	for _, seg := range nodePath {
		var nextLayer *model.CanvasLayer
		for i := range curLayer.Nodes {
			if curLayer.Nodes[i].ID == seg {
				nextLayer = &curLayer.Nodes[i].Children
				break
			}
		}
		if nextLayer == nil {
			return nil, false, nil
		}
		curLayer = nextLayer
	}
	for i := range curLayer.Nodes {
		if curLayer.Nodes[i].ID == nodeID {
			if targetDone != nil {
				curLayer.Nodes[i].Done = *targetDone
			} else {
				curLayer.Nodes[i].Done = !curLayer.Nodes[i].Done
			}
			done := curLayer.Nodes[i].Done
			existing.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
			existing.Rev++
			if err := s.writeBoardFilesLocked(*existing); err != nil {
				return nil, false, err
			}
			return existing, done, nil
		}
	}
	return nil, false, nil
}

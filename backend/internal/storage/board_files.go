package storage

import (
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/markdown"
	"github.com/zongqir/deskflow/backend/internal/model"
)

func (s *BoardStorage) boardJSONPath(id string) string {
	return filepath.Join(s.boardsDir, id+".json")
}

func (s *BoardStorage) boardMDPath(id string) string {
	return filepath.Join(s.boardsDir, id+".md")
}

func (s *BoardStorage) ensureInitLocked() error {
	if s.inited.Load() {
		return nil
	}
	if err := os.MkdirAll(s.boardsDir, 0o700); err != nil {
		return err
	}
	if _, err := os.Stat(s.indexPath); os.IsNotExist(err) {
		starterID := "board-" + strconv.FormatInt(time.Now().UnixMilli(), 36)
		starter := CreateStarterBoardForLocale(starterID, s.preferredLocale())
		if err := s.writeBoardFilesLocked(starter); err != nil {
			return err
		}
		idx := indexFile{ActiveBoardID: &starter.ID, Order: []string{starter.ID}}
		if err := s.writeIndexLocked(idx); err != nil {
			return err
		}
	}
	s.inited.Store(true)
	return nil
}

func (s *BoardStorage) readIndexLocked() (indexFile, error) {
	if err := s.ensureInitLocked(); err != nil {
		return indexFile{}, err
	}
	raw, err := os.ReadFile(s.indexPath)
	if err != nil {
		if os.IsNotExist(err) {
			return indexFile{Order: []string{}}, nil
		}
		return indexFile{}, err
	}
	var idx indexFile
	if err := json.Unmarshal(raw, &idx); err != nil {
		log.Printf("[desk-flow] ERROR: corrupt index file %s: %v", s.indexPath, err)
		return indexFile{}, &CorruptDataError{Path: s.indexPath, Err: err}
	}
	if idx.Order == nil {
		idx.Order = []string{}
	}
	return idx, nil
}

func (s *BoardStorage) writeIndexLocked(idx indexFile) error {
	if idx.Order == nil {
		idx.Order = []string{}
	}
	data, err := json.MarshalIndent(idx, "", "  ")
	if err != nil {
		return err
	}
	return atomicWriteFile(s.indexPath, data)
}

func (s *BoardStorage) writeBoardFilesLocked(board model.Board) error {
	model.NormalizeCanvasLayer(&board.Root)
	jsonBytes, err := json.MarshalIndent(board, "", "  ")
	if err != nil {
		return err
	}
	mdContent := markdown.BoardToMarkdownMirror(board)
	if err := atomicWriteFile(s.boardJSONPath(board.ID), jsonBytes); err != nil {
		return err
	}
	if err := atomicWriteFile(s.boardMDPath(board.ID), []byte(mdContent)); err != nil {
		return err
	}
	s.cacheBoardLocked(board)
	return nil
}

// readCachedEntryLocked returns a read-only pointer to the stat-verified cached entry
// without deep-cloning the board tree. Callers MUST NOT mutate the returned entry.
func (s *BoardStorage) readCachedEntryLocked(id string) (*cachedBoard, error) {
	p := s.boardJSONPath(id)
	info, err := os.Stat(p)
	if err != nil {
		if os.IsNotExist(err) {
			delete(s.cache, id)
			delete(s.corruptCache, id)
			return nil, nil
		}
		return nil, err
	}
	if entry, ok := s.cache[id]; ok && entry.modTimeNano == info.ModTime().UnixNano() && entry.size == info.Size() {
		s.cacheSeq++
		entry.lastAccess = s.cacheSeq
		s.cache[id] = entry
		return &entry, nil
	}
	if bad, ok := s.corruptCache[id]; ok && bad.modTimeNano == info.ModTime().UnixNano() && bad.size == info.Size() {
		return nil, bad.err
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		if os.IsNotExist(err) {
			delete(s.cache, id)
			delete(s.corruptCache, id)
			return nil, nil
		}
		return nil, err
	}
	var b model.Board
	if err := json.Unmarshal(raw, &b); err != nil {
		delete(s.cache, id)
		cerr := &CorruptDataError{Path: p, Err: err}
		if s.corruptCache == nil {
			s.corruptCache = make(map[string]corruptCacheEntry)
		}
		s.corruptCache[id] = corruptCacheEntry{
			modTimeNano: info.ModTime().UnixNano(),
			size:        info.Size(),
			err:         cerr,
		}
		log.Printf("[desk-flow] ERROR: corrupt board file %s: %v", p, err)
		return nil, cerr
	}
	delete(s.corruptCache, id)
	model.NormalizeCanvasLayer(&b.Root)
	if s.cache == nil {
		s.cache = make(map[string]cachedBoard)
	}
	s.cacheSeq++
	entry := cachedBoard{
		modTimeNano: info.ModTime().UnixNano(),
		size:        info.Size(),
		lastAccess:  s.cacheSeq,
		board:       b,
		searchDocs:  buildBoardSearchDocs(b),
	}
	s.cache[id] = entry
	s.evictCacheLocked()
	return &entry, nil
}

func (s *BoardStorage) readBoardUnsafeLocked(id string) (*model.Board, error) {
	entry, err := s.readCachedEntryLocked(id)
	if err != nil || entry == nil {
		return nil, err
	}
	cloned := cloneBoard(entry.board)
	return &cloned, nil
}

// loadOrderedCachedEntriesLocked loads stat-verified read-only entries without cloning board trees.
func (s *BoardStorage) loadOrderedCachedEntriesLocked() (indexFile, []*cachedBoard, error) {
	idx, err := s.readIndexLocked()
	if err != nil {
		return idx, nil, err
	}
	entries, err := os.ReadDir(s.boardsDir)
	if err != nil {
		return idx, nil, err
	}
	jsonIDSet := make(map[string]bool)
	var jsonIDs []string
	for _, e := range entries {
		name := e.Name()
		if !e.IsDir() &&
			strings.HasSuffix(name, ".json") &&
			!strings.HasSuffix(name, ".sources.json") &&
			!strings.Contains(name, ".tmp.") {
			id := strings.TrimSuffix(name, ".json")
			if model.BoardIDRe.MatchString(id) {
				jsonIDSet[id] = true
				jsonIDs = append(jsonIDs, id)
			}
		}
	}

	var ordered []string
	inOrder := make(map[string]bool)
	for _, id := range idx.Order {
		if jsonIDSet[id] && !inOrder[id] {
			ordered = append(ordered, id)
			inOrder[id] = true
		}
	}
	for _, id := range jsonIDs {
		if !inOrder[id] {
			ordered = append(ordered, id)
		}
	}

	out := make([]*cachedBoard, 0, len(ordered))
	for _, id := range ordered {
		ce, err := s.readCachedEntryLocked(id)
		if err != nil {
			// Isolate blast radius: skip the single corrupt file during workspace listings without overwriting it.
			log.Printf("[desk-flow] WARN: skipping unreadable board %s during list/search: %v", id, err)
			continue
		}
		if ce != nil {
			out = append(out, ce)
		}
	}
	return idx, out, nil
}

func (s *BoardStorage) loadOrderedBoardsLocked() (indexFile, []model.Board, error) {
	idx, entries, err := s.loadOrderedCachedEntriesLocked()
	if err != nil {
		return idx, nil, err
	}
	boards := make([]model.Board, len(entries))
	for i, ce := range entries {
		boards[i] = cloneBoard(ce.board)
	}
	return idx, boards, nil
}

// tryReadCachedEntryRLocked checks the stat-verified cache under RLock without mutating s.cache or disk.
func (s *BoardStorage) tryReadCachedEntryRLocked(id string) (*cachedBoard, bool, error) {
	if !s.inited.Load() {
		return nil, false, nil
	}
	p := s.boardJSONPath(id)
	info, err := os.Stat(p)
	if err != nil {
		if os.IsNotExist(err) {
			if _, exists := s.cache[id]; exists {
				return nil, false, nil
			}
			return nil, true, nil
		}
		return nil, false, err
	}
	if entry, ok := s.cache[id]; ok && entry.modTimeNano == info.ModTime().UnixNano() && entry.size == info.Size() {
		copyEntry := entry
		return &copyEntry, true, nil
	}
	if bad, ok := s.corruptCache[id]; ok && bad.modTimeNano == info.ModTime().UnixNano() && bad.size == info.Size() {
		return nil, true, bad.err
	}
	return nil, false, nil
}

// tryLoadOrderedCachedEntriesRLocked returns ordered cached entries under RLock, or hit=false on any miss.
func (s *BoardStorage) tryLoadOrderedCachedEntriesRLocked() (indexFile, []*cachedBoard, bool, error) {
	if !s.inited.Load() {
		return indexFile{}, nil, false, nil
	}
	raw, err := os.ReadFile(s.indexPath)
	if err != nil {
		if os.IsNotExist(err) {
			return indexFile{}, nil, false, nil
		}
		return indexFile{}, nil, false, err
	}
	var idx indexFile
	if err := json.Unmarshal(raw, &idx); err != nil {
		return indexFile{}, nil, false, err
	}
	if idx.Order == nil {
		idx.Order = []string{}
	}
	entries, err := os.ReadDir(s.boardsDir)
	if err != nil {
		return idx, nil, false, err
	}
	jsonIDSet := make(map[string]bool)
	var jsonIDs []string
	for _, e := range entries {
		name := e.Name()
		if !e.IsDir() &&
			strings.HasSuffix(name, ".json") &&
			!strings.HasSuffix(name, ".sources.json") &&
			!strings.Contains(name, ".tmp.") {
			id := strings.TrimSuffix(name, ".json")
			if model.BoardIDRe.MatchString(id) {
				jsonIDSet[id] = true
				jsonIDs = append(jsonIDs, id)
			}
		}
	}
	var ordered []string
	inOrder := make(map[string]bool)
	for _, id := range idx.Order {
		if jsonIDSet[id] && !inOrder[id] {
			ordered = append(ordered, id)
			inOrder[id] = true
		}
	}
	for _, id := range jsonIDs {
		if !inOrder[id] {
			ordered = append(ordered, id)
		}
	}
	out := make([]*cachedBoard, 0, len(ordered))
	for _, id := range ordered {
		ce, hit, err := s.tryReadCachedEntryRLocked(id)
		if err != nil {
			var corruptErr *CorruptDataError
			if errors.As(err, &corruptErr) {
				continue
			}
			return idx, nil, false, err
		}
		if !hit {
			return idx, nil, false, nil
		}
		if ce != nil {
			out = append(out, ce)
		}
	}
	return idx, out, true, nil
}

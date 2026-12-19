package storage

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/markdown"
	"github.com/zongqir/deskflow/backend/internal/model"
)

const (
	trashRetention  = 14 * 24 * time.Hour
	maxTrashEntries = 100
	maxCachedBoards = 64
)

type cachedSearchDoc struct {
	nodeID        string
	path          []string
	trail         []string
	title         string
	plain         string
	lowerTitle    string
	lowerBody     string
	lowerCombined string
	weight        int
	flow          string
	done          bool
	deadline      string
	triageHidden  bool
}

type cachedBoard struct {
	modTimeNano int64
	size        int64
	lastAccess  uint64
	board       model.Board
	searchDocs  []cachedSearchDoc
}

type corruptCacheEntry struct {
	modTimeNano int64
	size        int64
	err         error
}

func buildBoardSearchDocs(board model.Board) []cachedSearchDoc {
	var docs []cachedSearchDoc
	lowerBoard := strings.ToLower(board.Name)

	var walk func(layer model.CanvasLayer, idPath, titleTrail []string, hidden bool)
	walk = func(layer model.CanvasLayer, idPath, titleTrail []string, hidden bool) {
		for _, n := range layer.Nodes {
			plain := markdown.HTMLToPlainText(n.HTML)
			title := n.Title
			if title == "" {
				title = markdown.ExtractTitleFromHTML(n.HTML, "空白卡片")
			}
			pathCopy := make([]string, len(idPath))
			copy(pathCopy, idPath)
			trailCopy := make([]string, len(titleTrail))
			copy(trailCopy, titleTrail)

			hayTitle := strings.ToLower(title)
			hayBody := strings.ToLower(plain)
			hayTrail := strings.ToLower(strings.Join(trailCopy, " "))
			docs = append(docs, cachedSearchDoc{
				nodeID:        n.ID,
				path:          pathCopy,
				trail:         trailCopy,
				title:         title,
				plain:         plain,
				lowerTitle:    hayTitle,
				lowerBody:     hayBody,
				lowerCombined: hayTitle + "\n" + hayBody + "\n" + lowerBoard + "\n" + hayTrail,
				weight:        n.Weight,
				flow:          n.Flow,
				done:          n.Done,
				deadline:      n.Deadline,
				triageHidden:  hidden,
			})
			if len(n.Children.Nodes) > 0 {
				nextHidden := hidden || n.Done || n.Weight == -1
				walk(n.Children, append(pathCopy, n.ID), append(trailCopy, title), nextHidden)
			}
		}
	}
	walk(board.Root, []string{}, []string{}, false)
	return docs
}

func cloneLayer(layer model.CanvasLayer) model.CanvasLayer {
	out := model.CanvasLayer{
		Nodes: make([]model.CardNode, len(layer.Nodes)),
		Edges: make([]model.EdgeItem, len(layer.Edges)),
	}
	if layer.Viewport != nil {
		vp := *layer.Viewport
		out.Viewport = &vp
	}
	if len(layer.Frames) > 0 {
		out.Frames = make([]model.StageFrame, len(layer.Frames))
		copy(out.Frames, layer.Frames)
	}
	for i, e := range layer.Edges {
		if e.Bend != nil {
			b := *e.Bend
			e.Bend = &b
		}
		out.Edges[i] = e
	}
	for i, n := range layer.Nodes {
		if n.W != nil {
			w := *n.W
			n.W = &w
		}
		if n.H != nil {
			h := *n.H
			n.H = &h
		}
		if n.Portal != nil {
			p := *n.Portal
			n.Portal = &p
		}
		n.Children = cloneLayer(n.Children)
		out.Nodes[i] = n
	}
	return out
}

func cloneBoard(b model.Board) model.Board {
	out := b
	out.Root = cloneLayer(b.Root)
	if len(b.SweptLog) > 0 {
		out.SweptLog = make([]model.SweptItem, len(b.SweptLog))
		for i, item := range b.SweptLog {
			if len(item.Path) > 0 {
				p := make([]string, len(item.Path))
				copy(p, item.Path)
				item.Path = p
			}
			out.SweptLog[i] = item
		}
	}
	return out
}

func (s *BoardStorage) evictCacheLocked() {
	for len(s.cache) > maxCachedBoards {
		oldestID := ""
		var oldestAccess uint64
		first := true
		for id, entry := range s.cache {
			if first || entry.lastAccess < oldestAccess {
				oldestID = id
				oldestAccess = entry.lastAccess
				first = false
			}
		}
		if oldestID == "" {
			break
		}
		delete(s.cache, oldestID)
	}
}

func (s *BoardStorage) cacheBoardLocked(board model.Board) {
	if s.cache == nil {
		s.cache = make(map[string]cachedBoard)
	}
	info, err := os.Stat(s.boardJSONPath(board.ID))
	if err != nil {
		delete(s.cache, board.ID)
		return
	}
	if s.corruptCache != nil {
		delete(s.corruptCache, board.ID)
	}
	s.cacheSeq++
	cloned := cloneBoard(board)
	s.cache[board.ID] = cachedBoard{
		modTimeNano: info.ModTime().UnixNano(),
		size:        info.Size(),
		lastAccess:  s.cacheSeq,
		board:       cloned,
		searchDocs:  buildBoardSearchDocs(cloned),
	}
	s.evictCacheLocked()
}

func (s *BoardStorage) CachedBoardCount() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.cache)
}

func (s *BoardStorage) moveBoardFilesToTrashLocked(cleanID string) {
	sources := []string{
		s.boardJSONPath(cleanID),
		s.boardMDPath(cleanID),
		s.boardSourcesPath(cleanID),
	}
	hasAny := false
	for _, src := range sources {
		if _, err := os.Stat(src); err == nil {
			hasAny = true
			break
		}
	}
	if !hasAny {
		return
	}
	now := time.Now().UTC()
	entryDir := filepath.Join(s.trashDir, fmt.Sprintf("%s-%d", cleanID, now.UnixMilli()))
	if err := os.MkdirAll(entryDir, 0o700); err != nil {
		for _, src := range sources {
			_ = os.Remove(src)
		}
		return
	}
	for _, src := range sources {
		if _, err := os.Stat(src); err != nil {
			continue
		}
		dst := filepath.Join(entryDir, filepath.Base(src))
		if err := os.Rename(src, dst); err != nil {
			_ = os.Remove(src)
		}
	}
	s.pruneTrashLocked(now)
}

func (s *BoardStorage) pruneTrashLocked(now time.Time) {
	entries, err := os.ReadDir(s.trashDir)
	if err == nil {
		cutoff := now.Add(-trashRetention)
		type trashEntryMeta struct {
			name    string
			modTime time.Time
		}
		var remaining []trashEntryMeta
		for _, e := range entries {
			info, err := e.Info()
			if err != nil {
				continue
			}
			if info.ModTime().Before(cutoff) {
				_ = os.RemoveAll(filepath.Join(s.trashDir, e.Name()))
				continue
			}
			remaining = append(remaining, trashEntryMeta{name: e.Name(), modTime: info.ModTime()})
		}
		if len(remaining) > maxTrashEntries {
			sort.Slice(remaining, func(i, j int) bool {
				return remaining[i].modTime.After(remaining[j].modTime)
			})
			for _, old := range remaining[maxTrashEntries:] {
				_ = os.RemoveAll(filepath.Join(s.trashDir, old.name))
			}
		}
	}
	s.pruneOrphanSnapshotsLocked()
}

// pruneOrphanSnapshotsLocked deletes .snapshots/<boardId> directories whose board no longer exists
// in either boards/ or .trash/, preventing unbounded snapshot disk drift after trash expiration.
func (s *BoardStorage) pruneOrphanSnapshotsLocked() {
	snapDirs, err := os.ReadDir(s.snapshotsDir)
	if err != nil {
		return
	}
	keep := make(map[string]bool)
	if boardFiles, err := os.ReadDir(s.boardsDir); err == nil {
		for _, f := range boardFiles {
			if f.IsDir() || !strings.HasSuffix(f.Name(), ".json") || strings.HasSuffix(f.Name(), ".sources.json") {
				continue
			}
			keep[strings.TrimSuffix(f.Name(), ".json")] = true
		}
	}
	if trashEntries, err := os.ReadDir(s.trashDir); err == nil {
		for _, e := range trashEntries {
			if !e.IsDir() {
				continue
			}
			name := e.Name()
			if dash := strings.LastIndexByte(name, '-'); dash > 0 {
				keep[name[:dash]] = true
			}
		}
	}
	for _, sd := range snapDirs {
		if !sd.IsDir() {
			continue
		}
		if !keep[sd.Name()] {
			_ = os.RemoveAll(filepath.Join(s.snapshotsDir, sd.Name()))
		}
	}
}

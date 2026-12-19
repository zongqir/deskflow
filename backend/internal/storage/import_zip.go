package storage

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/model"
	"github.com/zongqir/deskflow/backend/internal/sanitize"
)

const (
	maxZipEntries                = 500
	maxZipSingleEntryBytes       = 4 * 1024 * 1024
	maxZipTotalUncompressedBytes = 32 * 1024 * 1024
	maxZipImportBoards           = 150
)

type ImportWorkspaceZipResult struct {
	ImportedCount int
	ActiveBoard   model.Board
	ActiveSummary model.BoardSummary
	Boards        []model.BoardSummary
}

func isSafeZipEntryPath(name string) bool {
	if name == "" || strings.HasPrefix(name, "/") || strings.ContainsRune(name, '\\') || strings.ContainsRune(name, '\x00') {
		return false
	}
	for _, seg := range strings.Split(name, "/") {
		if seg == ".." {
			return false
		}
	}
	return true
}

func readBoundedZipEntry(f *zip.File, remainingTotal *int64) ([]byte, error) {
	if *remainingTotal <= 0 {
		return nil, &ValidationError{Msg: "ZIP 解压总大小超过安全限制 (32MB)"}
	}
	limit := int64(maxZipSingleEntryBytes)
	if *remainingTotal < limit {
		limit = *remainingTotal
	}
	rc, err := f.Open()
	if err != nil {
		return nil, &ValidationError{Msg: "无法读取 ZIP 内部条目"}
	}
	defer rc.Close()
	data, err := io.ReadAll(io.LimitReader(rc, limit+1))
	if err != nil {
		return nil, &ValidationError{Msg: "读取 ZIP 条目失败"}
	}
	if int64(len(data)) > limit {
		return nil, &ValidationError{Msg: "ZIP 内部文件解压体积超过安全限制"}
	}
	*remainingTotal -= int64(len(data))
	return data, nil
}

func sanitizeImportedSources(raw []BoardSourceRecord, locale string) []BoardSourceRecord {
	if len(raw) == 0 {
		return nil
	}
	defaultTitle := "Source material"
	if isZhLocale(locale) {
		defaultTitle = "原文材料"
	}
	out := make([]BoardSourceRecord, 0, min(len(raw), MaxBoardSources))
	for _, item := range raw {
		if len(out) >= MaxBoardSources {
			break
		}
		content := strings.TrimSpace(item.Content)
		if content == "" {
			continue
		}
		mode := strings.TrimSpace(item.Mode)
		if mode != "board" && mode != "expand_node" && mode != "patch_layer" && mode != "note" {
			mode = "note"
		}
		title := trimRunes(strings.TrimSpace(item.Title), MaxBoardSourceTitle)
		if title == "" {
			title = defaultTitle
		}
		created := strings.TrimSpace(item.CreatedAt)
		if created == "" {
			created = time.Now().UTC().Format(time.RFC3339Nano)
		}
		out = append(out, BoardSourceRecord{
			ID:        newSourceID(),
			Mode:      mode,
			Title:     title,
			Content:   trimRunes(content, MaxBoardSourceRunes),
			Summary:   trimRunes(strings.TrimSpace(item.Summary), MaxBoardSourceSummary),
			Model:     trimRunes(strings.TrimSpace(item.Model), 80),
			CreatedAt: created,
		})
	}
	return out
}

func remapLayerPortalBoards(layer *model.CanvasLayer, idMap map[string]string) {
	for i := range layer.Nodes {
		if layer.Nodes[i].Portal != nil {
			if mapped, ok := idMap[layer.Nodes[i].Portal.BoardID]; ok {
				layer.Nodes[i].Portal.BoardID = mapped
			}
		}
		if len(layer.Nodes[i].Children.Nodes) > 0 {
			remapLayerPortalBoards(&layer.Nodes[i].Children, idMap)
		}
	}
}

// ImportWorkspaceZip safely restores a DeskFlow workspace ZIP archive as freshly minted boards
// (never overwriting existing live boards), enforcing Zip-Slip and decompression-bomb limits.
func (s *BoardStorage) ImportWorkspaceZip(raw []byte) (ImportWorkspaceZipResult, error) {
	return s.ImportWorkspaceZipForLocale(raw, "en")
}

// ImportWorkspaceZipForLocale restores a workspace ZIP with localized default board/source labels,
// remapping intra-archive portal targets and rolling back on partial write failures.
func (s *BoardStorage) ImportWorkspaceZipForLocale(raw []byte, locale string) (ImportWorkspaceZipResult, error) {
	if len(raw) == 0 {
		return ImportWorkspaceZipResult{}, &ValidationError{Msg: "ZIP 备份文件为空"}
	}
	zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return ImportWorkspaceZipResult{}, &ValidationError{Msg: "无效的 ZIP 备份文件"}
	}
	if len(zr.File) == 0 || len(zr.File) > maxZipEntries {
		return ImportWorkspaceZipResult{}, &ValidationError{Msg: "ZIP 条目数量超出安全限制"}
	}

	var manifest workspaceZipManifest
	boardsByOrigID := make(map[string]model.Board)
	sourcesByOrigID := make(map[string][]BoardSourceRecord)
	remainingTotal := int64(maxZipTotalUncompressedBytes)

	for _, f := range zr.File {
		if !isSafeZipEntryPath(f.Name) {
			return ImportWorkspaceZipResult{}, &ValidationError{Msg: "ZIP 包含非法路径条目"}
		}
		if f.FileInfo().IsDir() {
			continue
		}
		switch {
		case f.Name == "manifest.json":
			data, err := readBoundedZipEntry(f, &remainingTotal)
			if err != nil {
				return ImportWorkspaceZipResult{}, err
			}
			_ = json.Unmarshal(data, &manifest)

		case strings.HasPrefix(f.Name, "boards/") && strings.HasSuffix(f.Name, ".sources.json"):
			rel := strings.TrimPrefix(f.Name, "boards/")
			if strings.Contains(rel, "/") {
				continue
			}
			origID := strings.TrimSuffix(rel, ".sources.json")
			if _, err := safeID(origID); err != nil {
				continue
			}
			data, err := readBoundedZipEntry(f, &remainingTotal)
			if err != nil {
				return ImportWorkspaceZipResult{}, err
			}
			var srcs []BoardSourceRecord
			if err := json.Unmarshal(data, &srcs); err == nil {
				sourcesByOrigID[origID] = sanitizeImportedSources(srcs, locale)
			}

		case strings.HasPrefix(f.Name, "boards/") && strings.HasSuffix(f.Name, ".json"):
			rel := strings.TrimPrefix(f.Name, "boards/")
			if strings.Contains(rel, "/") {
				continue
			}
			origID := strings.TrimSuffix(rel, ".json")
			if _, err := safeID(origID); err != nil {
				continue
			}
			if len(boardsByOrigID) >= maxZipImportBoards {
				return ImportWorkspaceZipResult{}, &ValidationError{Msg: "单次 ZIP 恢复盘面数量超过上限 (150)"}
			}
			data, err := readBoundedZipEntry(f, &remainingTotal)
			if err != nil {
				return ImportWorkspaceZipResult{}, err
			}
			var b model.Board
			if err := json.Unmarshal(data, &b); err != nil {
				return ImportWorkspaceZipResult{}, &ValidationError{Msg: fmt.Sprintf("盘面 JSON 解析失败: %s", rel)}
			}
			if err := model.ValidateCanvasLayer(&b.Root, 0); err != nil {
				return ImportWorkspaceZipResult{}, &ValidationError{Msg: fmt.Sprintf("盘面结构非法: %s", rel)}
			}
			if b.SchemaVersion != 0 && b.SchemaVersion != 1 && b.SchemaVersion != 2 {
				return ImportWorkspaceZipResult{}, &ValidationError{Msg: fmt.Sprintf("盘面 schemaVersion 非法: %s", rel)}
			}
			boardsByOrigID[origID] = b
		}
	}

	if len(boardsByOrigID) == 0 {
		return ImportWorkspaceZipResult{}, &ValidationError{Msg: "ZIP 中未找到可导入的盘面 (boards/*.json)"}
	}

	orderedOrigIDs := make([]string, 0, len(boardsByOrigID))
	seen := make(map[string]bool, len(boardsByOrigID))
	for _, id := range manifest.Order {
		if _, ok := boardsByOrigID[id]; ok && !seen[id] {
			seen[id] = true
			orderedOrigIDs = append(orderedOrigIDs, id)
		}
	}
	var rest []string
	for id := range boardsByOrigID {
		if !seen[id] {
			rest = append(rest, id)
		}
	}
	sort.Strings(rest)
	orderedOrigIDs = append(orderedOrigIDs, rest...)

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureInitLocked(); err != nil {
		return ImportWorkspaceZipResult{}, err
	}

	now := time.Now().UTC()
	nowISO := now.Format(time.RFC3339Nano)
	origToNewID := make(map[string]string, len(orderedOrigIDs))
	newIDs := make([]string, 0, len(orderedOrigIDs))
	for i, origID := range orderedOrigIDs {
		newID := generateFreshBoardID(now.Add(time.Duration(i) * time.Millisecond))
		origToNewID[origID] = newID
		newIDs = append(newIDs, newID)
	}
	defaultBoardName := "Restored board"
	if isZhLocale(locale) {
		defaultBoardName = "恢复盘面"
	}

	var writtenIDs []string
	rollbackWritten := func() {
		for _, wid := range writtenIDs {
			_ = os.Remove(s.boardJSONPath(wid))
			_ = os.Remove(s.boardMDPath(wid))
			_ = os.Remove(s.boardSourcesPath(wid))
			delete(s.cache, wid)
		}
	}

	var firstBoard model.Board

	for i, origID := range orderedOrigIDs {
		payload := boardsByOrigID[origID]
		name := strings.TrimSpace(payload.Name)
		if name == "" {
			name = defaultBoardName
		}
		if runes := []rune(name); len(runes) > 160 {
			name = string(runes[:160])
		}
		root := cloneLayer(payload.Root)
		remapLayerPortalBoards(&root, origToNewID)
		model.NormalizeCanvasLayer(&root)
		sanitize.CanvasLayer(&root)
		schemaVer := payload.SchemaVersion
		if schemaVer != 1 && schemaVer != 2 {
			schemaVer = 2
		}
		newID := origToNewID[origID]
		imported := model.Board{
			ID:            newID,
			Name:          name,
			Archived:      payload.Archived,
			CreatedAt:     nowISO,
			UpdatedAt:     nowISO,
			Rev:           1,
			SchemaVersion: schemaVer,
			SweptLog:      normalizeSweptLog(payload.SweptLog),
			Root:          root,
		}
		if err := s.writeBoardFilesLocked(imported); err != nil {
			rollbackWritten()
			return ImportWorkspaceZipResult{}, err
		}
		writtenIDs = append(writtenIDs, newID)
		if srcs := sourcesByOrigID[origID]; len(srcs) > 0 {
			if err := s.writeSourcesLocked(newID, srcs); err != nil {
				rollbackWritten()
				return ImportWorkspaceZipResult{}, err
			}
		}
		if i == 0 {
			firstBoard = imported
		}
	}

	idx, err := s.readIndexLocked()
	if err != nil {
		rollbackWritten()
		return ImportWorkspaceZipResult{}, err
	}
	idx.Order = append(newIDs, idx.Order...)
	activeID := firstBoard.ID
	idx.ActiveBoardID = &activeID
	if err := s.writeIndexLocked(idx); err != nil {
		rollbackWritten()
		return ImportWorkspaceZipResult{}, err
	}

	_, entries, err := s.loadOrderedCachedEntriesLocked()
	if err != nil {
		return ImportWorkspaceZipResult{}, err
	}
	summaryNow := time.Now()
	allSummaries := make([]model.BoardSummary, 0, len(entries))
	for _, ce := range entries {
		allSummaries = append(allSummaries, SummarizeBoard(ce.board, summaryNow))
	}
	attachBacklinksToSummaries(entries, allSummaries)
	activeSummary := SummarizeBoard(firstBoard, summaryNow)
	for _, sm := range allSummaries {
		if sm.ID == firstBoard.ID {
			activeSummary = sm
			break
		}
	}
	return ImportWorkspaceZipResult{
		ImportedCount: len(newIDs),
		ActiveBoard:   firstBoard,
		ActiveSummary: activeSummary,
		Boards:        allSummaries,
	}, nil
}

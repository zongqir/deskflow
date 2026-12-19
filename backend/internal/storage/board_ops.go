package storage

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"strconv"
	"strings"
	"time"

	"golang.org/x/net/html"

	"github.com/zongqir/deskflow/backend/internal/model"
	"github.com/zongqir/deskflow/backend/internal/sanitize"
)

func generateFreshBoardID(now time.Time) string {
	rnd := make([]byte, 2)
	_, _ = rand.Read(rnd)
	return fmt.Sprintf("board-%s-%s", strconv.FormatInt(now.UnixMilli(), 36), hex.EncodeToString(rnd))
}

func (s *BoardStorage) ReorderBoards(order []string) ([]model.BoardSummary, error) {
	if len(order) == 0 {
		return nil, &ValidationError{Msg: "order must not be empty"}
	}
	if len(order) > 500 {
		return nil, &ValidationError{Msg: "order list too large"}
	}
	cleaned := make([]string, 0, len(order))
	seen := make(map[string]bool, len(order))
	for _, rawID := range order {
		id, err := safeID(rawID)
		if err != nil {
			return nil, err
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		cleaned = append(cleaned, id)
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	idx, entries, err := s.loadOrderedCachedEntriesLocked()
	if err != nil {
		return nil, err
	}
	byID := make(map[string]*cachedBoard, len(entries))
	for _, ce := range entries {
		byID[ce.board.ID] = ce
	}

	nextOrder := make([]string, 0, len(entries))
	inNext := make(map[string]bool, len(entries))
	for _, id := range cleaned {
		if _, ok := byID[id]; ok && !inNext[id] {
			nextOrder = append(nextOrder, id)
			inNext[id] = true
		}
	}
	for _, ce := range entries {
		if !inNext[ce.board.ID] {
			nextOrder = append(nextOrder, ce.board.ID)
			inNext[ce.board.ID] = true
		}
	}
	idx.Order = nextOrder
	if err := s.writeIndexLocked(idx); err != nil {
		return nil, err
	}
	now := time.Now()
	orderedEntries := make([]*cachedBoard, 0, len(nextOrder))
	summaries := make([]model.BoardSummary, 0, len(nextOrder))
	for _, id := range nextOrder {
		ce := byID[id]
		orderedEntries = append(orderedEntries, ce)
		summaries = append(summaries, SummarizeBoard(ce.board, now))
	}
	attachBacklinksToSummaries(orderedEntries, summaries)
	return summaries, nil
}

func uncheckTaskCheckboxesHTML(raw string) string {
	if !strings.Contains(raw, "checkbox") && !strings.Contains(raw, "data-checked") {
		return raw
	}
	doc, err := html.Parse(strings.NewReader("<body>" + raw + "</body>"))
	if err != nil {
		return raw
	}
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.ElementNode {
			switch n.Data {
			case "li":
				for i := range n.Attr {
					if n.Attr[i].Key == "data-checked" {
						n.Attr[i].Val = "false"
					}
				}
			case "input":
				filtered := n.Attr[:0]
				for _, a := range n.Attr {
					if a.Key == "checked" {
						continue
					}
					filtered = append(filtered, a)
				}
				n.Attr = filtered
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(doc)
	var body *html.Node
	var findBody func(*html.Node)
	findBody = func(n *html.Node) {
		if n.Type == html.ElementNode && n.Data == "body" {
			body = n
			return
		}
		for c := n.FirstChild; c != nil && body == nil; c = c.NextSibling {
			findBody(c)
		}
	}
	findBody(doc)
	if body == nil {
		return raw
	}
	var buf bytes.Buffer
	for c := body.FirstChild; c != nil; c = c.NextSibling {
		if err := html.Render(&buf, c); err != nil {
			return raw
		}
	}
	return buf.String()
}

func resetLayerForTemplate(layer *model.CanvasLayer) {
	for i := range layer.Nodes {
		n := &layer.Nodes[i]
		n.Done = false
		n.Flow = "none"
		n.Deadline = ""
		n.HTML = uncheckTaskCheckboxesHTML(n.HTML)
		if len(n.Children.Nodes) > 0 {
			resetLayerForTemplate(&n.Children)
		}
	}
}

func (s *BoardStorage) DuplicateBoard(id string, asTemplate bool) (model.Board, error) {
	return s.DuplicateBoardForLocale(id, asTemplate, "zh-CN")
}

func (s *BoardStorage) DuplicateBoardForLocale(id string, asTemplate bool, locale string) (model.Board, error) {
	cleanID, err := safeID(id)
	if err != nil {
		return model.Board{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureInitLocked(); err != nil {
		return model.Board{}, err
	}
	src, err := s.readBoardUnsafeLocked(cleanID)
	if err != nil {
		return model.Board{}, err
	}
	if src == nil {
		return model.Board{}, &NotFoundError{Msg: "Board not found"}
	}

	now := time.Now().UTC()
	nowISO := now.Format(time.RFC3339Nano)
	newID := generateFreshBoardID(now)
	baseName := strings.TrimSpace(src.Name)
	zh := isZhLocale(locale)
	if baseName == "" {
		if zh {
			baseName = "未命名盘面"
		} else {
			baseName = "Untitled board"
		}
	}
	suffix := " Copy"
	if asTemplate {
		suffix = " (Template)"
	}
	if zh {
		suffix = " 副本"
		if asTemplate {
			suffix = " 模板复用"
		}
	}
	name := baseName + suffix
	if runes := []rune(name); len(runes) > 120 {
		name = string(runes[:120])
	}

	clonedRoot := cloneLayer(src.Root)
	if asTemplate {
		resetLayerForTemplate(&clonedRoot)
	}
	model.NormalizeCanvasLayer(&clonedRoot)
	sanitize.CanvasLayer(&clonedRoot)

	schemaVer := src.SchemaVersion
	if schemaVer != 1 && schemaVer != 2 {
		schemaVer = 2
	}
	copyBoard := model.Board{
		ID:            newID,
		Name:          name,
		Archived:      false,
		CreatedAt:     nowISO,
		UpdatedAt:     nowISO,
		Rev:           1,
		SchemaVersion: schemaVer,
		Root:          clonedRoot,
	}
	if err := s.writeBoardFilesLocked(copyBoard); err != nil {
		return model.Board{}, err
	}
	idx, err := s.readIndexLocked()
	if err != nil {
		return model.Board{}, err
	}
	idx.Order = append([]string{newID}, idx.Order...)
	idCopy := newID
	idx.ActiveBoardID = &idCopy
	if err := s.writeIndexLocked(idx); err != nil {
		return model.Board{}, err
	}
	return copyBoard, nil
}

func (s *BoardStorage) ImportBoard(payload model.Board) (model.Board, error) {
	return s.ImportBoardForLocale(payload, "en")
}

func (s *BoardStorage) ImportBoardForLocale(payload model.Board, locale string) (model.Board, error) {
	if err := model.ValidateCanvasLayer(&payload.Root, 0); err != nil {
		return model.Board{}, &ValidationError{Msg: "Invalid imported board root"}
	}
	if payload.SchemaVersion != 0 && payload.SchemaVersion != 1 && payload.SchemaVersion != 2 {
		return model.Board{}, &ValidationError{Msg: "Invalid imported board schemaVersion"}
	}
	name := strings.TrimSpace(payload.Name)
	if name == "" {
		if isZhLocale(locale) {
			name = "导入盘面"
		} else {
			name = "Imported board"
		}
	}
	if runes := []rune(name); len(runes) > 120 {
		name = string(runes[:120])
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureInitLocked(); err != nil {
		return model.Board{}, err
	}
	now := time.Now().UTC()
	nowISO := now.Format(time.RFC3339Nano)
	newID := generateFreshBoardID(now)

	root := cloneLayer(payload.Root)
	model.NormalizeCanvasLayer(&root)
	sanitize.CanvasLayer(&root)

	schemaVer := payload.SchemaVersion
	if schemaVer == 0 {
		schemaVer = 2
	}
	imported := model.Board{
		ID:            newID,
		Name:          name,
		Archived:      false,
		CreatedAt:     nowISO,
		UpdatedAt:     nowISO,
		Rev:           1,
		SchemaVersion: schemaVer,
		SweptLog:      normalizeSweptLog(payload.SweptLog),
		Root:          root,
	}
	if err := s.writeBoardFilesLocked(imported); err != nil {
		return model.Board{}, err
	}
	idx, err := s.readIndexLocked()
	if err != nil {
		return model.Board{}, err
	}
	idx.Order = append([]string{newID}, idx.Order...)
	idCopy := newID
	idx.ActiveBoardID = &idCopy
	if err := s.writeIndexLocked(idx); err != nil {
		return model.Board{}, err
	}
	return imported, nil
}

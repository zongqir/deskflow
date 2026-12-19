package storage

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	MaxBoardSources      = 30
	MaxBoardSourceRunes  = 24000
	MaxBoardSourceTitle  = 120
	MaxBoardSourceSummary = 160
)

type BoardSourceRecord struct {
	ID        string `json:"id"`
	Mode      string `json:"mode"`
	Title     string `json:"title"`
	Content   string `json:"content"`
	Summary   string `json:"summary,omitempty"`
	Model     string `json:"model,omitempty"`
	CreatedAt string `json:"createdAt"`
}

type CreateBoardSourceInput struct {
	Mode    string `json:"mode"`
	Title   string `json:"title"`
	Content string `json:"content"`
	Summary string `json:"summary,omitempty"`
	Model   string `json:"model,omitempty"`
}

func (s *BoardStorage) boardSourcesPath(id string) string {
	return filepath.Join(s.boardsDir, id+".sources.json")
}

func trimRunes(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max])
}

func newSourceID() string {
	var b [6]byte
	_, _ = rand.Read(b[:])
	return "src-" + hex.EncodeToString(b[:])
}

func (s *BoardStorage) readSourcesLocked(boardID string) ([]BoardSourceRecord, error) {
	p := s.boardSourcesPath(boardID)
	raw, err := os.ReadFile(p)
	if err != nil {
		if os.IsNotExist(err) {
			return []BoardSourceRecord{}, nil
		}
		return nil, err
	}
	var list []BoardSourceRecord
	if err := json.Unmarshal(raw, &list); err != nil {
		log.Printf("[desk-flow] ERROR: corrupt sources file %s: %v", p, err)
		return nil, &CorruptDataError{Path: p, Err: err}
	}
	if list == nil {
		return []BoardSourceRecord{}, nil
	}
	return list, nil
}

func (s *BoardStorage) writeSourcesLocked(boardID string, list []BoardSourceRecord) error {
	if len(list) == 0 {
		err := os.Remove(s.boardSourcesPath(boardID))
		if err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	data, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	return atomicWriteFile(s.boardSourcesPath(boardID), data)
}

func (s *BoardStorage) boardExistsLocked(cleanID string) (bool, error) {
	_, err := os.Stat(s.boardJSONPath(cleanID))
	if err == nil {
		return true, nil
	}
	if os.IsNotExist(err) {
		return false, nil
	}
	return false, err
}

func (s *BoardStorage) ListBoardSources(boardID string) ([]BoardSourceRecord, error) {
	cleanID, err := safeID(boardID)
	if err != nil {
		return nil, err
	}
	s.mu.RLock()
	if s.inited.Load() {
		exists, statErr := s.boardExistsLocked(cleanID)
		if statErr == nil && exists {
			sources, readErr := s.readSourcesLocked(cleanID)
			s.mu.RUnlock()
			return sources, readErr
		}
		if statErr == nil && !exists {
			s.mu.RUnlock()
			return nil, &NotFoundError{Msg: "Board not found"}
		}
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureInitLocked(); err != nil {
		return nil, err
	}
	exists, err := s.boardExistsLocked(cleanID)
	if err != nil {
		return nil, err
	}
	if !exists {
		return nil, &NotFoundError{Msg: "Board not found"}
	}
	return s.readSourcesLocked(cleanID)
}

func (s *BoardStorage) AddBoardSource(boardID string, input CreateBoardSourceInput) (BoardSourceRecord, []BoardSourceRecord, error) {
	cleanID, err := safeID(boardID)
	if err != nil {
		return BoardSourceRecord{}, nil, err
	}
	content := strings.TrimSpace(input.Content)
	if content == "" {
		return BoardSourceRecord{}, nil, &ValidationError{Msg: "原文内容不能为空"}
	}
	if len([]rune(content)) > MaxBoardSourceRunes {
		return BoardSourceRecord{}, nil, &ValidationError{Msg: "原文内容过长"}
	}
	mode := strings.TrimSpace(input.Mode)
	if mode != "board" && mode != "expand_node" && mode != "patch_layer" && mode != "note" {
		mode = "note"
	}
	title := strings.TrimSpace(input.Title)
	if title == "" {
		title = "原文材料"
	}
	title = trimRunes(title, MaxBoardSourceTitle)
	summary := trimRunes(strings.TrimSpace(input.Summary), MaxBoardSourceSummary)
	modelName := trimRunes(strings.TrimSpace(input.Model), 80)

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureInitLocked(); err != nil {
		return BoardSourceRecord{}, nil, err
	}
	exists, err := s.boardExistsLocked(cleanID)
	if err != nil {
		return BoardSourceRecord{}, nil, err
	}
	if !exists {
		return BoardSourceRecord{}, nil, &NotFoundError{Msg: "Board not found"}
	}

	existing, err := s.readSourcesLocked(cleanID)
	if err != nil {
		return BoardSourceRecord{}, nil, err
	}
	// Deduplicate identical consecutive content to avoid duplicate entries on retries.
	if len(existing) > 0 && existing[0].Content == content && existing[0].Mode == mode {
		return existing[0], existing, nil
	}

	rec := BoardSourceRecord{
		ID:        newSourceID(),
		Mode:      mode,
		Title:     title,
		Content:   content,
		Summary:   summary,
		Model:     modelName,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	next := make([]BoardSourceRecord, 0, len(existing)+1)
	next = append(next, rec)
	next = append(next, existing...)
	if len(next) > MaxBoardSources {
		next = next[:MaxBoardSources]
	}
	if err := s.writeSourcesLocked(cleanID, next); err != nil {
		return BoardSourceRecord{}, nil, err
	}
	return rec, next, nil
}

func (s *BoardStorage) DeleteBoardSource(boardID, sourceID string) ([]BoardSourceRecord, error) {
	cleanID, err := safeID(boardID)
	if err != nil {
		return nil, err
	}
	cleanSrc := strings.TrimSpace(sourceID)
	if cleanSrc == "" {
		return nil, &ValidationError{Msg: "source id is required"}
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureInitLocked(); err != nil {
		return nil, err
	}
	exists, err := s.boardExistsLocked(cleanID)
	if err != nil {
		return nil, err
	}
	if !exists {
		return nil, &NotFoundError{Msg: "Board not found"}
	}

	existing, err := s.readSourcesLocked(cleanID)
	if err != nil {
		return nil, err
	}
	next := make([]BoardSourceRecord, 0, len(existing))
	found := false
	for _, r := range existing {
		if r.ID == cleanSrc {
			found = true
			continue
		}
		next = append(next, r)
	}
	if !found {
		return nil, &NotFoundError{Msg: "Source record not found"}
	}
	if err := s.writeSourcesLocked(cleanID, next); err != nil {
		return nil, err
	}
	return next, nil
}

package storage

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"time"

	"github.com/zongqir/deskflow/backend/internal/markdown"
)

type workspaceZipManifest struct {
	ExportedAt    string   `json:"exportedAt"`
	FormatVersion int      `json:"formatVersion"`
	BoardCount    int      `json:"boardCount"`
	ActiveBoardID *string  `json:"activeBoardId,omitempty"`
	Order         []string `json:"order"`
}

// WriteWorkspaceZip streams a clean ZIP archive of all active and archived boards
// (JSON + Markdown mirror + optional sources JSON) one board at a time directly into w,
// keeping heap memory O(single board) under tight NAS memory limits.
func (s *BoardStorage) WriteWorkspaceZip(w io.Writer) (int, error) {
	s.mu.Lock()
	idx, entries, err := s.loadOrderedCachedEntriesLocked()
	if err != nil {
		s.mu.Unlock()
		return 0, err
	}
	orderedIDs := make([]string, 0, len(entries))
	for _, ce := range entries {
		orderedIDs = append(orderedIDs, ce.board.ID)
	}
	var activeCopy *string
	if idx.ActiveBoardID != nil {
		v := *idx.ActiveBoardID
		activeCopy = &v
	}
	orderCopy := make([]string, len(idx.Order))
	copy(orderCopy, idx.Order)
	s.mu.Unlock()

	zw := zip.NewWriter(w)
	now := time.Now().UTC()

	writeZipEntry := func(name string, data []byte) error {
		hdr := &zip.FileHeader{
			Name:     name,
			Method:   zip.Deflate,
			Modified: now,
		}
		ew, err := zw.CreateHeader(hdr)
		if err != nil {
			return err
		}
		_, err = ew.Write(data)
		return err
	}

	manifest := workspaceZipManifest{
		ExportedAt:    now.Format(time.RFC3339),
		FormatVersion: 1,
		BoardCount:    len(orderedIDs),
		ActiveBoardID: activeCopy,
		Order:         orderCopy,
	}
	manifestBytes, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		_ = zw.Close()
		return 0, err
	}
	if err := writeZipEntry("manifest.json", manifestBytes); err != nil {
		_ = zw.Close()
		return 0, err
	}

	written := 0
	for _, id := range orderedIDs {
		s.mu.Lock()
		b, readErr := s.readBoardUnsafeLocked(id)
		var srcs []BoardSourceRecord
		if readErr == nil && b != nil {
			srcs, _ = s.readSourcesLocked(id)
		}
		s.mu.Unlock()
		if readErr != nil {
			_ = zw.Close()
			return written, readErr
		}
		if b == nil {
			continue
		}

		jsonBytes, err := json.MarshalIndent(b, "", "  ")
		if err != nil {
			_ = zw.Close()
			return written, fmt.Errorf("marshal board %s: %w", b.ID, err)
		}
		if err := writeZipEntry("boards/"+b.ID+".json", jsonBytes); err != nil {
			_ = zw.Close()
			return written, err
		}
		mdText := markdown.BoardToMarkdownMirror(*b)
		if err := writeZipEntry("boards/"+b.ID+".md", []byte(mdText)); err != nil {
			_ = zw.Close()
			return written, err
		}
		if len(srcs) > 0 {
			srcBytes, err := json.MarshalIndent(srcs, "", "  ")
			if err != nil {
				_ = zw.Close()
				return written, err
			}
			if err := writeZipEntry("boards/"+b.ID+".sources.json", srcBytes); err != nil {
				_ = zw.Close()
				return written, err
			}
		}
		written++
	}

	if err := zw.Close(); err != nil {
		return written, err
	}
	return written, nil
}

// ExportWorkspaceZip builds an in-memory ZIP archive (primarily kept for unit tests and direct callers).
func (s *BoardStorage) ExportWorkspaceZip() ([]byte, int, error) {
	var buf bytes.Buffer
	count, err := s.WriteWorkspaceZip(&buf)
	if err != nil {
		return nil, 0, err
	}
	return buf.Bytes(), count, nil
}

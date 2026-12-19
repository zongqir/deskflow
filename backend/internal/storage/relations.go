package storage

import (
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/markdown"
	"github.com/zongqir/deskflow/backend/internal/model"
)

func portalTargetKey(boardID, nodeID string) string {
	if nodeID == "" {
		return boardID
	}
	return boardID + ":" + nodeID
}

type portalOccurrence struct {
	ref       model.CardPortalRef
	fromPath  []string
	fromNode  string
	fromTitle string
}

func collectBoardPortals(board model.Board) []portalOccurrence {
	var out []portalOccurrence
	var walk func(layer model.CanvasLayer, path []string)
	walk = func(layer model.CanvasLayer, path []string) {
		for _, n := range layer.Nodes {
			if n.Portal != nil && n.Portal.BoardID != "" {
				pCopy := make([]string, len(path))
				copy(pCopy, path)
				title := strings.TrimSpace(n.Title)
				if title == "" {
					title = n.Portal.FallbackTitle
				}
				if title == "" {
					title = markdown.ExtractTitleFromHTML(n.HTML, "传送门")
				}
				out = append(out, portalOccurrence{
					ref:       *n.Portal,
					fromPath:  pCopy,
					fromNode:  n.ID,
					fromTitle: title,
				})
			}
			if len(n.Children.Nodes) > 0 {
				nextPath := make([]string, len(path)+1)
				copy(nextPath, path)
				nextPath[len(path)] = n.ID
				walk(n.Children, nextPath)
			}
		}
	}
	walk(board.Root, []string{})
	return out
}

// attachBacklinksToSummaries derives cross-board backlink counts & referencing board groups purely in memory.
func attachBacklinksToSummaries(entries []*cachedBoard, summaries []model.BoardSummary) {
	if len(entries) == 0 || len(summaries) == 0 {
		return
	}
	byTarget := make(map[string]map[string]model.BoardBacklinkGroup)
	for _, ce := range entries {
		portals := collectBoardPortals(ce.board)
		for _, occ := range portals {
			targetID := occ.ref.BoardID
			if targetID == "" || targetID == ce.board.ID {
				continue
			}
			groupMap := byTarget[targetID]
			if groupMap == nil {
				groupMap = make(map[string]model.BoardBacklinkGroup)
				byTarget[targetID] = groupMap
			}
			g := groupMap[ce.board.ID]
			g.BoardID = ce.board.ID
			g.BoardName = ce.board.Name
			g.Count++
			groupMap[ce.board.ID] = g
		}
	}
	for i := range summaries {
		groupMap := byTarget[summaries[i].ID]
		if len(groupMap) == 0 {
			continue
		}
		groups := make([]model.BoardBacklinkGroup, 0, len(groupMap))
		total := 0
		for _, g := range groupMap {
			groups = append(groups, g)
			total += g.Count
		}
		sort.Slice(groups, func(a, b int) bool {
			if groups[a].Count != groups[b].Count {
				return groups[a].Count > groups[b].Count
			}
			return groups[a].BoardName < groups[b].BoardName
		})
		summaries[i].BacklinkCount = total
		summaries[i].ReferencedBy = groups
	}
}

func findNodeInBoard(board model.Board, targetNodeID string) (node *model.CardNode, path []string, trail []string) {
	var walk func(layer model.CanvasLayer, curPath, curTrail []string) (*model.CardNode, []string, []string)
	walk = func(layer model.CanvasLayer, curPath, curTrail []string) (*model.CardNode, []string, []string) {
		for i := range layer.Nodes {
			n := &layer.Nodes[i]
			if n.ID == targetNodeID {
				pCopy := make([]string, len(curPath))
				copy(pCopy, curPath)
				tCopy := make([]string, len(curTrail))
				copy(tCopy, curTrail)
				return n, pCopy, tCopy
			}
			if len(n.Children.Nodes) > 0 {
				nextTitle := strings.TrimSpace(n.Title)
				if nextTitle == "" {
					nextTitle = markdown.ExtractTitleFromHTML(n.HTML, "卡片")
				}
				nextPath := append(append([]string{}, curPath...), n.ID)
				nextTrail := append(append([]string{}, curTrail...), nextTitle)
				if found, fp, ft := walk(n.Children, nextPath, nextTrail); found != nil {
					return found, fp, ft
				}
			}
		}
		return nil, nil, nil
	}
	return walk(board.Root, []string{}, []string{})
}

func (s *BoardStorage) scanTrashByBoardIDLocked() map[string]TrashBoardItem {
	out := make(map[string]TrashBoardItem)
	entries, err := os.ReadDir(s.trashDir)
	if err != nil {
		return out
	}
	for _, e := range entries {
		if !e.IsDir() || !trashIDRe.MatchString(e.Name()) {
			continue
		}
		dir := filepath.Join(s.trashDir, e.Name())
		_, b, ok := findTrashBoardJSON(dir)
		if !ok || b.ID == "" {
			continue
		}
		if prev, exists := out[b.ID]; !exists || e.Name() > prev.TrashID {
			out[b.ID] = TrashBoardItem{
				TrashID: e.Name(),
				BoardID: b.ID,
				Name:    b.Name,
			}
		}
	}
	return out
}

func buildBoardRelations(
	cleanID string,
	entries []*cachedBoard,
	trashByBoard map[string]TrashBoardItem,
	now time.Time,
) (model.BoardRelationsResponse, bool) {
	byID := make(map[string]*cachedBoard, len(entries))
	for _, ce := range entries {
		byID[ce.board.ID] = ce
	}
	targetEntry, exists := byID[cleanID]
	if !exists {
		return model.BoardRelationsResponse{}, false
	}

	backlinks := make([]model.BoardBacklink, 0)
	for _, ce := range entries {
		if ce.board.ID == cleanID {
			continue
		}
		for _, occ := range collectBoardPortals(ce.board) {
			if occ.ref.BoardID != cleanID {
				continue
			}
			backlinks = append(backlinks, model.BoardBacklink{
				FromBoardID:   ce.board.ID,
				FromBoardName: ce.board.Name,
				FromPath:      occ.fromPath,
				FromNodeID:    occ.fromNode,
				FromNodeTitle: occ.fromTitle,
				TargetNodeID:  occ.ref.NodeID,
			})
		}
	}

	portalTargets := make(map[string]model.PortalTargetState)
	for _, occ := range collectBoardPortals(targetEntry.board) {
		key := portalTargetKey(occ.ref.BoardID, occ.ref.NodeID)
		if _, seen := portalTargets[key]; seen {
			continue
		}
		dst := byID[occ.ref.BoardID]
		if dst == nil {
			state := model.PortalTargetState{
				Key:     key,
				BoardID: occ.ref.BoardID,
				NodeID:  occ.ref.NodeID,
				Status:  "missing",
			}
			if tr, inTrash := trashByBoard[occ.ref.BoardID]; inTrash {
				state.Status = "trashed"
				state.TrashID = tr.TrashID
				state.BoardName = tr.Name
			}
			portalTargets[key] = state
			continue
		}

		baseStatus := "live"
		if dst.board.Archived {
			baseStatus = "archived"
		}
		if occ.ref.NodeID == "" {
			sm := SummarizeBoard(dst.board, now)
			portalTargets[key] = model.PortalTargetState{
				Key:          key,
				BoardID:      dst.board.ID,
				Status:       baseStatus,
				BoardName:    dst.board.Name,
				CardCount:    sm.CardCount,
				DoneCount:    sm.DoneCount,
				CoreCount:    sm.CoreCount,
				ActiveCount:  sm.ActiveCount,
				WaitingCount: sm.WaitingCount,
				FuzzyCount:   sm.FuzzyCount,
				UrgentCount:  sm.UrgentCount,
			}
			continue
		}

		node, cardPath, cardTrail := findNodeInBoard(dst.board, occ.ref.NodeID)
		if node == nil {
			portalTargets[key] = model.PortalTargetState{
				Key:       key,
				BoardID:   dst.board.ID,
				NodeID:    occ.ref.NodeID,
				Status:    "missing",
				BoardName: dst.board.Name,
			}
			continue
		}
		cardTitle := strings.TrimSpace(node.Title)
		if cardTitle == "" {
			cardTitle = markdown.ExtractTitleFromHTML(node.HTML, "空白卡片")
		}
		portalTargets[key] = model.PortalTargetState{
			Key:          key,
			BoardID:      dst.board.ID,
			NodeID:       node.ID,
			Status:       baseStatus,
			BoardName:    dst.board.Name,
			CardTitle:    cardTitle,
			CardPath:     cardPath,
			CardTrail:    cardTrail,
			CardWeight:   node.Weight,
			CardFlow:     node.Flow,
			CardDone:     node.Done,
			CardDeadline: node.Deadline,
		}
	}

	return model.BoardRelationsResponse{
		BoardID:       cleanID,
		Backlinks:     backlinks,
		PortalTargets: portalTargets,
	}, true
}

func hasMissingPortalTarget(cleanID string, entries []*cachedBoard) bool {
	byID := make(map[string]bool, len(entries))
	var target *cachedBoard
	for _, ce := range entries {
		byID[ce.board.ID] = true
		if ce.board.ID == cleanID {
			target = ce
		}
	}
	if target == nil {
		return false
	}
	for _, occ := range collectBoardPortals(target.board) {
		if !byID[occ.ref.BoardID] {
			return true
		}
	}
	return false
}

// GetBoardRelations resolves live incoming backlinks and outgoing portal target states for a board.
func (s *BoardStorage) GetBoardRelations(boardID string) (*model.BoardRelationsResponse, error) {
	cleanID, err := safeID(boardID)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	s.mu.RLock()
	_, entries, hit, err := s.tryLoadOrderedCachedEntriesRLocked()
	if hit && err == nil {
		var trashByBoard map[string]TrashBoardItem
		if hasMissingPortalTarget(cleanID, entries) {
			trashByBoard = s.scanTrashByBoardIDLocked()
		}
		rel, ok := buildBoardRelations(cleanID, entries, trashByBoard, now)
		s.mu.RUnlock()
		if !ok {
			return nil, nil
		}
		return &rel, nil
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	_, entries, err = s.loadOrderedCachedEntriesLocked()
	if err != nil {
		return nil, err
	}
	var trashByBoard map[string]TrashBoardItem
	if hasMissingPortalTarget(cleanID, entries) {
		trashByBoard = s.scanTrashByBoardIDLocked()
	}
	rel, ok := buildBoardRelations(cleanID, entries, trashByBoard, now)
	if !ok {
		return nil, nil
	}
	return &rel, nil
}

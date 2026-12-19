package storage

import (
	"sort"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/markdown"
	"github.com/zongqir/deskflow/backend/internal/model"
)

const workspaceHighSignalHorizonDays = 7

func deadlineDiffDays(iso string, now time.Time) (int, bool) {
	if len(iso) != 10 {
		return 0, false
	}
	target, err := time.Parse("2006-01-02", iso)
	if err != nil {
		return 0, false
	}
	targetUTC := time.Date(target.Year(), target.Month(), target.Day(), 0, 0, 0, 0, time.UTC)
	todayUTC := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	diff := int(targetUTC.Sub(todayUTC) / (24 * time.Hour))
	return diff, true
}

func triageCardTitle(n model.CardNode, locale string) string {
	if t := strings.TrimSpace(n.Title); t != "" {
		return t
	}
	if t := strings.TrimSpace(markdown.ExtractTitleFromHTML(n.HTML, "")); t != "" {
		return t
	}
	if isZhLocale(locale) {
		return "未命名卡片"
	}
	return "Untitled card"
}

func isHighSignalWorkspaceItem(item model.WorkspaceTriageItem) bool {
	if item.Weight == 1 || item.IsBottleneck || item.Flow == "active" || item.Flow == "waiting" {
		return true
	}
	if item.DeadlineDiffDays != nil && *item.DeadlineDiffDays <= workspaceHighSignalHorizonDays {
		return true
	}
	return false
}

func compareOptionalIntPtr(a, b *int) int {
	if a != nil && b != nil {
		if *a < *b {
			return -1
		}
		if *a > *b {
			return 1
		}
		return 0
	}
	if a != nil {
		return -1
	}
	if b != nil {
		return 1
	}
	return 0
}

// RunWorkspaceTriage computes the cross-board Plan 3-A + Valve 3-V1 execution slice.
// Mirrors src/domain/boardExecution.ts (buildWorkspaceExecutionPlan) for strict Go/TS parity.
func RunWorkspaceTriage(boards []model.Board, now time.Time) model.WorkspaceTriage {
	return RunWorkspaceTriageForLocale(boards, now, "en")
}

// RunWorkspaceTriageForLocale computes the cross-board execution slice with localized fallback labels.
func RunWorkspaceTriageForLocale(boards []model.Board, now time.Time, locale string) model.WorkspaceTriage {
	if now.IsZero() {
		now = time.Now()
	}
	res := model.WorkspaceTriage{
		Clarify:    []model.WorkspaceTriageItem{},
		Urgent:     []model.WorkspaceTriageItem{},
		Actionable: []model.WorkspaceTriageItem{},
		Blocked:    []model.WorkspaceTriageItem{},
	}

	var walkLayer func(
		board model.Board,
		layer model.CanvasLayer,
		path []string,
		trail []string,
		ancestorBlocked bool,
		ancestorBlockerTitle string,
	) int

	walkLayer = func(
		board model.Board,
		layer model.CanvasLayer,
		path []string,
		trail []string,
		ancestorBlocked bool,
		ancestorBlockerTitle string,
	) int {
		topo := analyzeLayerTopologyGo(layer)
		nodeByID := make(map[string]model.CardNode, len(layer.Nodes))
		for _, n := range layer.Nodes {
			nodeByID[n.ID] = n
		}
		emitted := 0

		for _, n := range layer.Nodes {
			if n.Done || n.Weight == -1 {
				continue
			}
			info := topo.byID[n.ID]
			isContainer := info.role == "container"
			ownBlockerTitles := make([]string, 0, len(info.blockerIDs))
			for _, bid := range info.blockerIDs {
				if bn, ok := nodeByID[bid]; ok {
					ownBlockerTitles = append(ownBlockerTitles, triageCardTitle(bn, locale))
				}
			}
			isOwnBlocked := len(info.blockerIDs) > 0
			effectiveBlocked := ancestorBlocked || isOwnBlocked
			nextAncestorBlocker := ancestorBlockerTitle
			if isOwnBlocked {
				if len(ownBlockerTitles) > 0 {
					nextAncestorBlocker = ownBlockerTitles[0]
				} else {
					nextAncestorBlocker = triageCardTitle(n, locale)
				}
			}

			activeSubCount := 0
			if len(n.Children.Nodes) > 0 {
				nextPath := append(append([]string(nil), path...), n.ID)
				nextTrail := append(append([]string(nil), trail...), triageCardTitle(n, locale))
				activeSubCount = walkLayer(board, n.Children, nextPath, nextTrail, effectiveBlocked, nextAncestorBlocker)
			}

			if isContainer {
				emitted += activeSubCount
				continue
			}

			diff, hasDeadline := deadlineDiffDays(n.Deadline, now)
			var diffPtr *int
			if hasDeadline {
				d := diff
				diffPtr = &d
			}
			isUrgent := hasDeadline && diff <= 1
			isFuzzy := n.Flow == "fuzzy"
			isWaiting := n.Flow == "waiting"

			if activeSubCount > 0 && !isFuzzy && !isUrgent && !isWaiting {
				emitted += activeSubCount
				continue
			}

			bucket := "actionable"
			if isFuzzy {
				bucket = "clarify"
			} else if isUrgent {
				bucket = "urgent"
			} else if effectiveBlocked || isWaiting {
				bucket = "blocked"
			}

			blockerTitles := []string{}
			if len(ownBlockerTitles) > 0 {
				blockerTitles = ownBlockerTitles
			} else if ancestorBlocked && ancestorBlockerTitle != "" {
				blockerTitles = []string{ancestorBlockerTitle}
			} else if isWaiting {
				if isZhLocale(locale) {
					blockerTitles = []string{"外部阻塞"}
				} else {
					blockerTitles = []string{"External blocker"}
				}
			}

			pathCopy := append([]string{}, path...)
			trailCopy := append([]string{}, trail...)
			item := model.WorkspaceTriageItem{
				BoardID:           board.ID,
				BoardName:         board.Name,
				NodeID:            n.ID,
				Path:              pathCopy,
				Trail:             trailCopy,
				Title:             triageCardTitle(n, locale),
				Bucket:            bucket,
				Weight:            n.Weight,
				Flow:              n.Flow,
				Deadline:          n.Deadline,
				DeadlineDiffDays:  diffPtr,
				BlockedDownstream: info.blockedDownstream,
				IsBottleneck:      info.isBottleneck,
				BlockerTitles:     blockerTitles,
				BlockedByAncestor: !isOwnBlocked && ancestorBlocked,
				InDependencyFlow:  info.role == "actionable",
				ActiveSubCount:    activeSubCount,
			}

			emitted += activeSubCount + 1

			switch bucket {
			case "clarify":
				res.Clarify = append(res.Clarify, item)
			case "urgent":
				res.Urgent = append(res.Urgent, item)
			case "actionable":
				if isHighSignalWorkspaceItem(item) {
					res.Actionable = append(res.Actionable, item)
				} else {
					res.OmittedLowSignalCount++
				}
			case "blocked":
				if isHighSignalWorkspaceItem(item) {
					res.Blocked = append(res.Blocked, item)
				} else {
					res.OmittedLowSignalCount++
				}
			}
		}
		return emitted
	}

	for _, b := range boards {
		if b.Archived {
			continue
		}
		res.BoardCount++
		walkLayer(b, b.Root, []string{}, []string{}, false, "")
	}

	sort.SliceStable(res.Clarify, func(i, j int) bool {
		a, b := res.Clarify[i], res.Clarify[j]
		if a.BlockedDownstream != b.BlockedDownstream {
			return a.BlockedDownstream > b.BlockedDownstream
		}
		if d := compareOptionalIntPtr(a.DeadlineDiffDays, b.DeadlineDiffDays); d != 0 {
			return d < 0
		}
		if a.Weight != b.Weight {
			return a.Weight > b.Weight
		}
		return len(a.Path) < len(b.Path)
	})

	sort.SliceStable(res.Urgent, func(i, j int) bool {
		a, b := res.Urgent[i], res.Urgent[j]
		if d := compareOptionalIntPtr(a.DeadlineDiffDays, b.DeadlineDiffDays); d != 0 {
			return d < 0
		}
		if a.BlockedDownstream != b.BlockedDownstream {
			return a.BlockedDownstream > b.BlockedDownstream
		}
		if a.Weight != b.Weight {
			return a.Weight > b.Weight
		}
		return len(a.Path) < len(b.Path)
	})

	sort.SliceStable(res.Actionable, func(i, j int) bool {
		a, b := res.Actionable[i], res.Actionable[j]
		if a.BlockedDownstream != b.BlockedDownstream {
			return a.BlockedDownstream > b.BlockedDownstream
		}
		if a.Weight != b.Weight {
			return a.Weight > b.Weight
		}
		if d := compareOptionalIntPtr(a.DeadlineDiffDays, b.DeadlineDiffDays); d != 0 {
			return d < 0
		}
		ca, cb := 0, 0
		if a.Flow == "active" {
			ca = 1
		}
		if b.Flow == "active" {
			cb = 1
		}
		if ca != cb {
			return ca > cb
		}
		if a.InDependencyFlow != b.InDependencyFlow {
			return a.InDependencyFlow
		}
		return len(a.Path) < len(b.Path)
	})

	sort.SliceStable(res.Blocked, func(i, j int) bool {
		a, b := res.Blocked[i], res.Blocked[j]
		if a.Weight != b.Weight {
			return a.Weight > b.Weight
		}
		if a.BlockedDownstream != b.BlockedDownstream {
			return a.BlockedDownstream > b.BlockedDownstream
		}
		if d := compareOptionalIntPtr(a.DeadlineDiffDays, b.DeadlineDiffDays); d != 0 {
			return d < 0
		}
		return len(a.Path) < len(b.Path)
	})

	return res
}

func (s *BoardStorage) ComputeWorkspaceTriage(now time.Time) (model.WorkspaceTriage, error) {
	return s.ComputeWorkspaceTriageForLocale(now, "en")
}

func (s *BoardStorage) ComputeWorkspaceTriageForLocale(now time.Time, locale string) (model.WorkspaceTriage, error) {
	s.mu.RLock()
	_, entries, hit, err := s.tryLoadOrderedCachedEntriesRLocked()
	if hit && err == nil {
		boards := make([]model.Board, len(entries))
		for i, ce := range entries {
			boards[i] = ce.board
		}
		res := RunWorkspaceTriageForLocale(boards, now, locale)
		s.mu.RUnlock()
		return res, nil
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	_, entries, err = s.loadOrderedCachedEntriesLocked()
	if err != nil {
		return model.WorkspaceTriage{}, err
	}
	boards := make([]model.Board, len(entries))
	for i, ce := range entries {
		boards[i] = ce.board
	}
	return RunWorkspaceTriageForLocale(boards, now, locale), nil
}

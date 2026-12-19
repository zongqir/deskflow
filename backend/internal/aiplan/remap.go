package aiplan

import (
	"fmt"
	"strings"

	"github.com/zongqir/deskflow/backend/internal/model"
)

// RemapLayerIDs deterministically rewrites colliding or unprefixed node/edge/frame IDs across a layer tree
// so expanding a sub-canvas can never collide with existing IDs on the target board.
func RemapLayerIDs(layer *model.CanvasLayer, stageMembers map[string][]string, existingIDs map[string]bool, prefix string) map[string][]string {
	if layer == nil {
		return stageMembers
	}
	taken := make(map[string]bool, len(existingIDs))
	for id := range existingIDs {
		taken[id] = true
	}
	cleanPrefix := strings.TrimSpace(prefix)
	if cleanPrefix == "" {
		cleanPrefix = "ai"
	}
	nextUnique := func(raw string) string {
		cand := raw
		if taken[cand] {
			cand = fmt.Sprintf("%s-%s", cleanPrefix, raw)
		}
		if !taken[cand] && nodeIDRe.MatchString(cand) {
			taken[cand] = true
			if existingIDs != nil {
				existingIDs[cand] = true
			}
			return cand
		}
		for i := 1; ; i++ {
			c := fmt.Sprintf("%s-%d", cleanPrefix, i)
			if !taken[c] {
				taken[c] = true
				if existingIDs != nil {
					existingIDs[c] = true
				}
				return c
			}
		}
	}

	outStageMembers := make(map[string][]string, len(stageMembers))
	var walk func(l *model.CanvasLayer)
	walk = func(l *model.CanvasLayer) {
		nodeMap := make(map[string]string, len(l.Nodes))
		for i := range l.Nodes {
			oldID := l.Nodes[i].ID
			newID := nextUnique(oldID)
			nodeMap[oldID] = newID
			l.Nodes[i].ID = newID
		}
		usedEdgeIDs := make(map[string]bool, len(l.Edges))
		edgeSeq := 0
		for i := range l.Edges {
			if m, ok := nodeMap[l.Edges[i].From]; ok {
				l.Edges[i].From = m
			}
			if m, ok := nodeMap[l.Edges[i].To]; ok {
				l.Edges[i].To = m
			}
			eid := fmt.Sprintf("e-%s-%s-%d", l.Edges[i].From, l.Edges[i].To, i+1)
			if len(eid) > 128 || usedEdgeIDs[eid] {
				for {
					edgeSeq++
					cand := fmt.Sprintf("e-%s-%d", cleanPrefix, edgeSeq)
					if len(cand) <= 128 && !usedEdgeIDs[cand] {
						eid = cand
						break
					}
				}
			}
			usedEdgeIDs[eid] = true
			l.Edges[i].ID = eid
		}
		frameMap := make(map[string]string, len(l.Frames))
		for i := range l.Frames {
			oldFID := l.Frames[i].ID
			newFID := nextUnique(oldFID)
			frameMap[oldFID] = newFID
			l.Frames[i].ID = newFID
			if members, ok := stageMembers[oldFID]; ok {
				remapped := make([]string, 0, len(members))
				for _, mid := range members {
					if nm, ok2 := nodeMap[mid]; ok2 {
						remapped = append(remapped, nm)
					} else {
						remapped = append(remapped, mid)
					}
				}
				outStageMembers[newFID] = remapped
			}
		}
		for i := range l.Frames {
			if l.Frames[i].ParentFrameID != "" {
				if mp, ok := frameMap[l.Frames[i].ParentFrameID]; ok {
					l.Frames[i].ParentFrameID = mp
				}
			}
		}
		for i := range l.Nodes {
			if l.Nodes[i].FrameID != "" {
				if mf, ok := frameMap[l.Nodes[i].FrameID]; ok {
					l.Nodes[i].FrameID = mf
				}
			}
		}
		for i := range l.Nodes {
			if len(l.Nodes[i].Children.Nodes) > 0 || len(l.Nodes[i].Children.Frames) > 0 {
				walk(&l.Nodes[i].Children)
			}
		}
	}
	walk(layer)
	return outStageMembers
}

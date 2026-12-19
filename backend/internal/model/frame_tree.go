package model

import "errors"

// MaxStageFrameDepth caps same-layer StageFrame nesting (depth 1 = root zone, depth 2 = child stage).
const MaxStageFrameDepth = 2

func validateStageFrameHierarchy(frames []StageFrame) error {
	if len(frames) == 0 {
		return nil
	}
	parentByID := make(map[string]string, len(frames))
	for _, f := range frames {
		parentByID[f.ID] = f.ParentFrameID
	}
	for _, f := range frames {
		if f.ParentFrameID == "" {
			continue
		}
		if f.ParentFrameID == f.ID {
			return errors.New("stage frame cannot be its own parent")
		}
		if _, ok := parentByID[f.ParentFrameID]; !ok {
			return errors.New("stage frame parentFrameId references missing stage frame")
		}
		depth := 1
		seen := map[string]bool{f.ID: true}
		cur := f.ParentFrameID
		for cur != "" {
			if seen[cur] {
				return errors.New("stage frame hierarchy contains a cycle")
			}
			seen[cur] = true
			depth++
			if depth > MaxStageFrameDepth {
				return errors.New("stage frame nesting depth exceeds maximum")
			}
			next, ok := parentByID[cur]
			if !ok {
				return errors.New("stage frame parentFrameId references missing stage frame")
			}
			cur = next
		}
	}
	return nil
}

func sanitizeStageFrameHierarchy(frames []StageFrame) {
	if len(frames) == 0 {
		return
	}
	indexByID := make(map[string]int, len(frames))
	for i, f := range frames {
		indexByID[f.ID] = i
	}
	for i := range frames {
		pid := frames[i].ParentFrameID
		if pid == "" {
			continue
		}
		if pid == frames[i].ID {
			frames[i].ParentFrameID = ""
			continue
		}
		if _, ok := indexByID[pid]; !ok {
			frames[i].ParentFrameID = ""
			continue
		}
		depth := 1
		seen := map[string]bool{frames[i].ID: true}
		cur := pid
		valid := true
		for cur != "" {
			if seen[cur] {
				valid = false
				break
			}
			seen[cur] = true
			depth++
			if depth > MaxStageFrameDepth {
				valid = false
				break
			}
			idx, ok := indexByID[cur]
			if !ok {
				valid = false
				break
			}
			cur = frames[idx].ParentFrameID
		}
		if !valid {
			frames[i].ParentFrameID = ""
		}
	}
}

func validateCardPortal(p *CardPortalRef) error {
	if p == nil {
		return nil
	}
	if !BoardIDRe.MatchString(p.BoardID) {
		return errors.New("invalid card portal boardId")
	}
	if len(p.NodeID) > 128 {
		return errors.New("invalid card portal nodeId")
	}
	if len([]rune(p.FallbackTitle)) > 240 {
		return errors.New("card portal fallbackTitle too long")
	}
	return nil
}

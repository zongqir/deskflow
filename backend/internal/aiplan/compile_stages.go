package aiplan

import (
	"fmt"
	"math"
	"strings"

	"github.com/zongqir/deskflow/backend/internal/model"
)

type stageCompileState struct {
	usedFrameIDs map[string]bool
	stageMembers map[string][]string
	frameSeq     int
	errs         []Issue
}

type pendingStageParent struct {
	idx    int
	sp     string
	parent string
}

func compileLayerStages(
	stages []PlanStage,
	layerPath string,
	localIDs map[string]bool,
	nodeCoords map[string]Pos,
	out *model.CanvasLayer,
	state *stageCompileState,
) {
	childStageCount := make(map[string]int)
	rawStageParent := make(map[string]string)
	seenRawStageIDs := make(map[string]bool)
	for i, st := range stages {
		rawID := strings.TrimSpace(st.ID)
		rawParent := strings.TrimSpace(st.Parent)
		if rawID != "" {
			if seenRawStageIDs[rawID] {
				state.errs = append(state.errs, Issue{
					Severity: "error",
					Path:     fmt.Sprintf("%s.stages[%d].id", layerPath, i),
					Message:  fmt.Sprintf("duplicate stage id %q", rawID),
				})
			} else {
				seenRawStageIDs[rawID] = true
				rawStageParent[rawID] = rawParent
			}
		}
		if rawParent != "" {
			childStageCount[rawParent]++
		}
	}

	claimed := make(map[string]bool)
	rawToFinalStageID := make(map[string]string, len(stages))
	pendingParents := make([]pendingStageParent, 0)
	for i, st := range stages {
		sp := fmt.Sprintf("%s.stages[%d]", layerPath, i)
		if len([]rune(st.Title)) > 240 {
			state.errs = append(state.errs, Issue{Severity: "error", Path: sp + ".title", Message: "stage title exceeds 240 chars"})
			continue
		}
		if !isValidTint(st.Tint) {
			state.errs = append(state.errs, Issue{Severity: "error", Path: sp + ".tint", Message: fmt.Sprintf("invalid stage tint %q", st.Tint)})
			continue
		}
		rawID := strings.TrimSpace(st.ID)
		hasChildren := rawID != "" && childStageCount[rawID] > 0
		if len(st.Nodes) == 0 && !hasChildren {
			state.errs = append(state.errs, Issue{Severity: "error", Path: sp + ".nodes", Message: "stage requires at least one node id"})
			continue
		}
		stageOK := true
		for _, nid := range st.Nodes {
			if !localIDs[nid] {
				state.errs = append(state.errs, Issue{Severity: "error", Path: sp + ".nodes", Message: fmt.Sprintf("unknown stage node %q", nid)})
				stageOK = false
			} else if claimed[nid] {
				state.errs = append(state.errs, Issue{Severity: "error", Path: sp + ".nodes", Message: fmt.Sprintf("node %q is assigned to multiple stages", nid)})
				stageOK = false
			} else {
				claimed[nid] = true
			}
		}
		if !stageOK {
			continue
		}

		fid := rawID
		if fid == "" {
			for {
				state.frameSeq++
				cand := fmt.Sprintf("st-%d", state.frameSeq)
				if !state.usedFrameIDs[cand] {
					fid = cand
					break
				}
			}
		} else if !edgeIDRe.MatchString(fid) {
			state.errs = append(state.errs, Issue{Severity: "error", Path: sp + ".id", Message: fmt.Sprintf("invalid stage id %q", fid)})
			continue
		} else if state.usedFrameIDs[fid] {
			for {
				state.frameSeq++
				cand := fmt.Sprintf("%s-%d", fid, state.frameSeq)
				if !state.usedFrameIDs[cand] {
					fid = cand
					break
				}
			}
		}
		state.usedFrameIDs[fid] = true
		if rawID != "" {
			rawToFinalStageID[rawID] = fid
		}
		if len(st.Nodes) > 0 {
			state.stageMembers[fid] = append([]string(nil), st.Nodes...)
		}
		memberSet := make(map[string]bool, len(st.Nodes))
		for _, nid := range st.Nodes {
			memberSet[nid] = true
		}
		for ni := range out.Nodes {
			if memberSet[out.Nodes[ni].ID] {
				out.Nodes[ni].FrameID = fid
			}
		}

		var rect Rect
		if st.Rect != nil {
			if !isFinite(st.Rect.X) || !isFinite(st.Rect.Y) || !isFinite(st.Rect.W) || !isFinite(st.Rect.H) || st.Rect.W <= 0 || st.Rect.H <= 0 {
				state.errs = append(state.errs, Issue{Severity: "error", Path: sp + ".rect", Message: "invalid stage rect"})
				continue
			}
			rect = *st.Rect
		} else if len(st.Nodes) > 0 {
			minX, maxX := math.Inf(1), math.Inf(-1)
			minY, maxY := math.Inf(1), math.Inf(-1)
			for _, nid := range st.Nodes {
				p := nodeCoords[nid]
				minX = math.Min(minX, p.X)
				maxX = math.Max(maxX, p.X+220)
				minY = math.Min(minY, p.Y)
				maxY = math.Max(maxY, p.Y+80)
			}
			rect = Rect{
				X: math.Round(minX - 28),
				Y: math.Round(minY - 44),
				W: math.Max(180, math.Round(maxX-minX+56)),
				H: math.Max(110, math.Round(maxY-minY+68)),
			}
		} else {
			rect = Rect{X: 0, Y: 0, W: 240, H: 140}
		}

		frameIdx := len(out.Frames)
		out.Frames = append(out.Frames, model.StageFrame{
			ID:        fid,
			Title:     strings.TrimSpace(st.Title),
			X:         rect.X,
			Y:         rect.Y,
			W:         rect.W,
			H:         rect.H,
			Tint:      st.Tint,
			Collapsed: st.Collapsed,
		})
		if rawP := strings.TrimSpace(st.Parent); rawP != "" {
			pendingParents = append(pendingParents, pendingStageParent{idx: frameIdx, sp: sp, parent: rawP})
		}
	}

	for _, pp := range pendingParents {
		finalParent, ok := rawToFinalStageID[pp.parent]
		if !ok {
			state.errs = append(state.errs, Issue{Severity: "error", Path: pp.sp + ".parent", Message: fmt.Sprintf("unknown parent stage %q", pp.parent)})
			continue
		}
		if finalParent == out.Frames[pp.idx].ID {
			state.errs = append(state.errs, Issue{Severity: "error", Path: pp.sp + ".parent", Message: fmt.Sprintf("stage %q cannot parent itself", pp.parent)})
			continue
		}
		if rawStageParent[pp.parent] != "" {
			state.errs = append(state.errs, Issue{Severity: "error", Path: pp.sp + ".parent", Message: fmt.Sprintf("stage nesting exceeds max depth 2 (parent %q already nested)", pp.parent)})
			continue
		}
		out.Frames[pp.idx].ParentFrameID = finalParent
	}
}

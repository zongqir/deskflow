package aiplan

import (
	"fmt"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/markdown"
	"github.com/zongqir/deskflow/backend/internal/model"
)

// ValidateAndCompilePatch validates an LLM-produced incremental patch against the current canvas layer,
// remapping colliding new IDs deterministically while preserving all existing human node/frame IDs.
func ValidateAndCompilePatch(raw RawLayerPatch, ctx LayerContext, existingBoardIDs map[string]bool) (*PatchResult, []Issue, error) {
	var errs []Issue
	var warns []Issue

	existingLayerNodes := make(map[string]bool, len(ctx.Nodes))
	for _, n := range ctx.Nodes {
		existingLayerNodes[n.ID] = true
	}
	existingLayerFrames := make(map[string]bool, len(ctx.Frames))
	for _, f := range ctx.Frames {
		existingLayerFrames[f.ID] = true
	}

	takenIDs := make(map[string]bool, len(existingBoardIDs)+len(ctx.Nodes)+len(ctx.Frames))
	for id := range existingBoardIDs {
		takenIDs[id] = true
	}
	for id := range existingLayerNodes {
		takenIDs[id] = true
	}
	for id := range existingLayerFrames {
		takenIDs[id] = true
	}

	totalOps := len(raw.AddNodes) + len(raw.UpdateNodes) + len(raw.AddEdges) + len(raw.RemoveEdges) + len(raw.AddStages)
	if totalOps == 0 {
		return nil, nil, &ValidationError{
			Issues: []Issue{{Severity: "error", Path: "patch", Message: "patch must contain at least one addNodes, updateNodes, addEdges, removeEdges, or addStages operation"}},
		}
	}

	newNodeIDMap := make(map[string]string, len(raw.AddNodes))
	seenRawAddIDs := make(map[string]bool, len(raw.AddNodes))
	nextUniqueID := func(prefix, rawID string) string {
		cand := rawID
		if takenIDs[cand] || !nodeIDRe.MatchString(cand) {
			for i := 1; ; i++ {
				c := fmt.Sprintf("%s-%d", prefix, i)
				if !takenIDs[c] {
					cand = c
					break
				}
			}
		}
		takenIDs[cand] = true
		return cand
	}

	for i, an := range raw.AddNodes {
		ap := fmt.Sprintf("addNodes[%d]", i)
		id := strings.TrimSpace(an.ID)
		if !nodeIDRe.MatchString(id) {
			errs = append(errs, Issue{Severity: "error", Path: ap + ".id", Message: fmt.Sprintf("invalid node id %q", an.ID)})
			continue
		}
		if seenRawAddIDs[id] {
			errs = append(errs, Issue{Severity: "error", Path: ap + ".id", Message: fmt.Sprintf("duplicate addNodes id %q", id)})
			continue
		}
		seenRawAddIDs[id] = true
		newNodeIDMap[id] = nextUniqueID("p", id)
	}

	resolveNodeRef := func(id string) (string, bool) {
		if existingLayerNodes[id] {
			return id, true
		}
		if mapped, ok := newNodeIDMap[id]; ok {
			return mapped, true
		}
		return "", false
	}

	compiledAdds := make([]CompiledPatchAddNode, 0, len(raw.AddNodes))
	for i, an := range raw.AddNodes {
		ap := fmt.Sprintf("addNodes[%d]", i)
		mappedID, ok := newNodeIDMap[strings.TrimSpace(an.ID)]
		if !ok {
			continue
		}
		if strings.TrimSpace(an.MD) == "" {
			errs = append(errs, Issue{Severity: "error", Path: ap + ".md", Message: "addNodes md is required"})
			continue
		}
		if mdErr := ValidateLightMarkdown(an.MD); mdErr != "" {
			errs = append(errs, Issue{Severity: "error", Path: ap + ".md", Message: mdErr})
			continue
		}
		nodePlan := PlanNode{
			ID:        mappedID,
			MD:        an.MD,
			Orb:       an.Orb,
			Shape:     an.Shape,
			Deadline:  an.Deadline,
			Collapsed: an.Collapsed,
		}
		compiled, err := CompileNode(nodePlan, Pos{X: 0, Y: 0})
		if err != nil {
			errs = append(errs, Issue{Severity: "error", Path: ap, Message: err.Error()})
			continue
		}
		if an.Children != nil && len(an.Children.Nodes) > 0 {
			subRes, subErr := ValidateAndCompile(Plan{
				Name:   compiled.Title,
				Nodes:  an.Children.Nodes,
				Edges:  an.Children.Edges,
				Stages: an.Children.Stages,
			})
			if subErr != nil {
				errs = append(errs, Issue{Severity: "error", Path: ap + ".children", Message: subErr.Error()})
				continue
			}
			RemapLayerIDs(&subRes.Root, subRes.StageMembers, takenIDs, "psub")
			compiled.Children = subRes.Root
			warns = append(warns, subRes.Warnings...)
		}

		stageID := strings.TrimSpace(an.StageID)
		if stageID != "" && !existingLayerFrames[stageID] {
			// May reference a stage created in addStages; checked after stage map is built.
			foundInNewStages := false
			for _, st := range raw.AddStages {
				if st.ID == stageID {
					foundInNewStages = true
					break
				}
			}
			if !foundInNewStages {
				stageID = ""
			}
		}

		afterID := strings.TrimSpace(an.AfterNodeID)
		if afterID != "" {
			if resolvedAfter, ok := resolveNodeRef(afterID); ok && resolvedAfter != mappedID {
				afterID = resolvedAfter
			} else {
				afterID = ""
			}
		}

		compiledAdds = append(compiledAdds, CompiledPatchAddNode{
			Node:        compiled,
			StageID:     stageID,
			AfterNodeID: afterID,
		})
	}

	compiledUpdates := make([]CompiledPatchUpdateNode, 0, len(raw.UpdateNodes))
	seenUpdates := make(map[string]bool, len(raw.UpdateNodes))
	for i, un := range raw.UpdateNodes {
		up := fmt.Sprintf("updateNodes[%d]", i)
		id := strings.TrimSpace(un.ID)
		if !existingLayerNodes[id] {
			errs = append(errs, Issue{Severity: "error", Path: up + ".id", Message: fmt.Sprintf("cannot update unknown existing node %q", un.ID)})
			continue
		}
		if seenUpdates[id] {
			errs = append(errs, Issue{Severity: "error", Path: up + ".id", Message: fmt.Sprintf("duplicate update for node %q", id)})
			continue
		}
		seenUpdates[id] = true

		cu := CompiledPatchUpdateNode{ID: id}
		hasChange := false
		if un.MD != nil {
			if strings.TrimSpace(*un.MD) == "" {
				errs = append(errs, Issue{Severity: "error", Path: up + ".md", Message: "md cannot be empty"})
				continue
			}
			if mdErr := ValidateLightMarkdown(*un.MD); mdErr != "" {
				errs = append(errs, Issue{Severity: "error", Path: up + ".md", Message: mdErr})
				continue
			}
			htmlBody := MarkdownToCardHTML(*un.MD)
			title := markdown.ExtractTitleFromHTML(htmlBody, "未命名")
			cu.HTML = &htmlBody
			cu.Title = &title
			hasChange = true
		}
		if un.AppendMD != nil && strings.TrimSpace(*un.AppendMD) != "" {
			if mdErr := ValidateLightMarkdown(*un.AppendMD); mdErr != "" {
				errs = append(errs, Issue{Severity: "error", Path: up + ".appendMd", Message: mdErr})
				continue
			}
			addedHTML := MarkdownToCardHTML(*un.AppendMD)
			cu.AppendHTML = &addedHTML
			hasChange = true
		}
		if un.Orb != nil {
			w, f, d, ok := OrbToFlags(*un.Orb)
			if !ok {
				errs = append(errs, Issue{Severity: "error", Path: up + ".orb", Message: fmt.Sprintf("invalid orb %q", *un.Orb)})
				continue
			}
			cu.Weight = &w
			cu.Flow = &f
			cu.Done = &d
			hasChange = true
		}
		if un.Shape != nil {
			sh := strings.TrimSpace(*un.Shape)
			if !isValidShape(sh) {
				errs = append(errs, Issue{Severity: "error", Path: up + ".shape", Message: fmt.Sprintf("invalid shape %q", sh)})
				continue
			}
			cu.Shape = &sh
			hasChange = true
		}
		if un.Deadline != nil {
			dl := strings.TrimSpace(*un.Deadline)
			if dl != "" {
				if !isoDateRe.MatchString(dl) {
					errs = append(errs, Issue{Severity: "error", Path: up + ".deadline", Message: fmt.Sprintf("invalid deadline %q", dl)})
					continue
				}
				if _, err := time.Parse("2006-01-02", dl); err != nil {
					errs = append(errs, Issue{Severity: "error", Path: up + ".deadline", Message: fmt.Sprintf("invalid calendar deadline %q", dl)})
					continue
				}
			}
			cu.Deadline = &dl
			hasChange = true
		}
		if un.Collapsed != nil {
			v := *un.Collapsed
			cu.Collapsed = &v
			hasChange = true
		}
		if !hasChange {
			warns = append(warns, Issue{Severity: "warning", Path: up, Message: "updateNodes entry had no actionable fields"})
			continue
		}
		compiledUpdates = append(compiledUpdates, cu)
	}

	compiledEdges := make([]model.EdgeItem, 0, len(raw.AddEdges))
	for i, e := range raw.AddEdges {
		ep := fmt.Sprintf("addEdges[%d]", i)
		fromID, okFrom := resolveNodeRef(strings.TrimSpace(e.From))
		if !okFrom {
			errs = append(errs, Issue{Severity: "error", Path: ep + ".from", Message: fmt.Sprintf("unknown edge source %q", e.From)})
			continue
		}
		toID, okTo := resolveNodeRef(strings.TrimSpace(e.To))
		if !okTo {
			errs = append(errs, Issue{Severity: "error", Path: ep + ".to", Message: fmt.Sprintf("unknown edge target %q", e.To)})
			continue
		}
		if fromID == toID {
			errs = append(errs, Issue{Severity: "error", Path: ep, Message: "self-loop edge is not allowed"})
			continue
		}
		if !isValidRouting(e.Routing) {
			errs = append(errs, Issue{Severity: "error", Path: ep + ".routing", Message: fmt.Sprintf("invalid routing %q", e.Routing)})
			continue
		}
		if len([]rune(e.Label)) > 240 {
			errs = append(errs, Issue{Severity: "error", Path: ep + ".label", Message: "edge label exceeds 240 chars"})
			continue
		}
		compiledEdges = append(compiledEdges, model.EdgeItem{
			ID:      nextUniqueID("pe", fmt.Sprintf("e-%s-%s", fromID, toID)),
			From:    fromID,
			To:      toID,
			Label:   strings.TrimSpace(e.Label),
			Dashed:  e.Dashed,
			Routing: e.Routing,
		})
	}

	compiledRemovals := make([]PatchEdgeRef, 0, len(raw.RemoveEdges))
	for i, re := range raw.RemoveEdges {
		rp := fmt.Sprintf("removeEdges[%d]", i)
		if !existingLayerNodes[re.From] || !existingLayerNodes[re.To] {
			errs = append(errs, Issue{Severity: "error", Path: rp, Message: fmt.Sprintf("removeEdges must reference existing nodes (%q -> %q)", re.From, re.To)})
			continue
		}
		compiledRemovals = append(compiledRemovals, PatchEdgeRef{From: re.From, To: re.To})
	}

	stageIDMap := make(map[string]string, len(raw.AddStages))
	childStageCount := make(map[string]int)
	for _, st := range raw.AddStages {
		if rp := strings.TrimSpace(st.Parent); rp != "" {
			childStageCount[rp]++
		}
	}
	compiledStages := make([]CompiledPatchAddStage, 0, len(raw.AddStages))
	for i, st := range raw.AddStages {
		sp := fmt.Sprintf("addStages[%d]", i)
		title := strings.TrimSpace(st.Title)
		if len([]rune(title)) > 240 {
			errs = append(errs, Issue{Severity: "error", Path: sp + ".title", Message: "stage title exceeds 240 chars"})
			continue
		}
		if !isValidTint(st.Tint) {
			errs = append(errs, Issue{Severity: "error", Path: sp + ".tint", Message: fmt.Sprintf("invalid stage tint %q", st.Tint)})
			continue
		}
		rawStID := strings.TrimSpace(st.ID)
		if len(st.Nodes) == 0 && (rawStID == "" || childStageCount[rawStID] == 0) {
			errs = append(errs, Issue{Severity: "error", Path: sp + ".nodes", Message: "stage requires at least one node"})
			continue
		}
		resolvedNodes := make([]string, 0, len(st.Nodes))
		seenInStage := make(map[string]bool, len(st.Nodes))
		for _, nid := range st.Nodes {
			rn, ok := resolveNodeRef(strings.TrimSpace(nid))
			if !ok {
				errs = append(errs, Issue{Severity: "error", Path: sp + ".nodes", Message: fmt.Sprintf("unknown stage node %q", nid)})
				continue
			}
			if !seenInStage[rn] {
				seenInStage[rn] = true
				resolvedNodes = append(resolvedNodes, rn)
			}
		}
		newStID := nextUniqueID("pst", rawStID)
		if rawStID != "" {
			stageIDMap[rawStID] = newStID
		}
		compiledStages = append(compiledStages, CompiledPatchAddStage{
			ID:            newStID,
			Title:         title,
			Tint:          st.Tint,
			ParentFrameID: strings.TrimSpace(st.Parent),
			Collapsed:     st.Collapsed,
			Nodes:         resolvedNodes,
		})
	}
	existingFrameParent := make(map[string]string, len(ctx.Frames))
	for _, f := range ctx.Frames {
		existingFrameParent[f.ID] = strings.TrimSpace(f.ParentFrameID)
	}
	for i := range compiledStages {
		if pid := compiledStages[i].ParentFrameID; pid != "" {
			if mapped, ok := stageIDMap[pid]; ok {
				compiledStages[i].ParentFrameID = mapped
			} else if !existingLayerFrames[pid] {
				compiledStages[i].ParentFrameID = ""
			}
		}
	}
	compiledFrameParent := make(map[string]string, len(compiledStages))
	for _, st := range compiledStages {
		compiledFrameParent[st.ID] = st.ParentFrameID
	}
	for i := range compiledStages {
		pid := compiledStages[i].ParentFrameID
		if pid == "" {
			continue
		}
		if pid == compiledStages[i].ID {
			errs = append(errs, Issue{Severity: "error", Path: fmt.Sprintf("addStages[%d].parent", i), Message: fmt.Sprintf("stage %q cannot parent itself", compiledStages[i].ID)})
			continue
		}
		// Reject nesting depth > 2 or cycles across existing + newly added stages.
		if existingFrameParent[pid] != "" || compiledFrameParent[pid] != "" {
			errs = append(errs, Issue{Severity: "error", Path: fmt.Sprintf("addStages[%d].parent", i), Message: fmt.Sprintf("stage nesting exceeds max depth 2 or contains a cycle (parent %q)", pid)})
		}
	}

	// Remap StageID references in compiledAdds when pointing at newly created addStages
	for i := range compiledAdds {
		if sid := compiledAdds[i].StageID; sid != "" {
			if mapped, ok := stageIDMap[sid]; ok {
				compiledAdds[i].StageID = mapped
			}
		}
	}

	if len(errs) > 0 {
		return nil, warns, &ValidationError{Issues: errs}
	}

	summary := strings.TrimSpace(raw.Summary)
	if summary == "" {
		summary = fmt.Sprintf("融入 +%d 卡", len(compiledAdds))
	}

	return &PatchResult{
		Summary:     truncateRunes(summary, 60),
		AddNodes:    compiledAdds,
		UpdateNodes: compiledUpdates,
		AddEdges:    compiledEdges,
		RemoveEdges: compiledRemovals,
		AddStages:   compiledStages,
	}, warns, nil
}

package storage

import (
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/aiplan"
	"github.com/zongqir/deskflow/backend/internal/markdown"
	"github.com/zongqir/deskflow/backend/internal/model"
	"github.com/zongqir/deskflow/backend/internal/sanitize"
)

func resolveLayerByPath(root *model.CanvasLayer, path []string) (*model.CanvasLayer, error) {
	if len(path) > model.MaxLayerDepth {
		return nil, &ValidationError{Msg: "path exceeds maximum nesting depth"}
	}
	cur := root
	for _, seg := range path {
		var next *model.CanvasLayer
		for i := range cur.Nodes {
			if cur.Nodes[i].ID == seg {
				next = &cur.Nodes[i].Children
				break
			}
		}
		if next == nil {
			return nil, &NotFoundError{Msg: fmt.Sprintf("path segment %q not found", seg)}
		}
		cur = next
	}
	return cur, nil
}

func collectAllNodeIDs(layer *model.CanvasLayer, out map[string]bool) {
	for i := range layer.Nodes {
		out[layer.Nodes[i].ID] = true
		collectAllNodeIDs(&layer.Nodes[i].Children, out)
	}
}

func computeFallbackAppendPos(layer *model.CanvasLayer) aiplan.Pos {
	if len(layer.Nodes) == 0 {
		return aiplan.Pos{X: 0, Y: 0}
	}
	minX := math.Inf(1)
	maxY := math.Inf(-1)
	for _, n := range layer.Nodes {
		if n.X < minX {
			minX = n.X
		}
		if n.Y > maxY {
			maxY = n.Y
		}
	}
	return aiplan.Pos{X: math.Round(minX), Y: math.Round(maxY + 130)}
}

func compileNestedPlanNode(n aiplan.PlanNode, pos aiplan.Pos, depth int, existingIDs map[string]bool) (model.CardNode, error) {
	if depth > model.MaxLayerDepth {
		return model.CardNode{}, &ValidationError{Msg: "node nesting depth exceeds maximum"}
	}
	if existingIDs[n.ID] {
		return model.CardNode{}, &ValidationError{Msg: fmt.Sprintf("duplicate node id %q", n.ID)}
	}
	compiled, err := aiplan.CompileNode(n, pos)
	if err != nil {
		return model.CardNode{}, &ValidationError{Msg: err.Error()}
	}
	existingIDs[n.ID] = true
	if n.Children != nil && len(n.Children.Nodes) > 0 {
		subPlan := aiplan.Plan{
			Name:   compiled.Title,
			Nodes:  n.Children.Nodes,
			Edges:  n.Children.Edges,
			Stages: n.Children.Stages,
		}
		res, err := aiplan.ValidateAndCompile(subPlan)
		if err != nil {
			return model.CardNode{}, &ValidationError{Msg: err.Error()}
		}
		subIDs := make(map[string]bool)
		collectAllNodeIDs(&res.Root, subIDs)
		for sid := range subIDs {
			if existingIDs[sid] {
				return model.CardNode{}, &ValidationError{Msg: fmt.Sprintf("duplicate child node id %q", sid)}
			}
			existingIDs[sid] = true
		}
		compiled.Children = res.Root
	}
	return compiled, nil
}

func applySinglePatchOp(board *model.Board, allIDs map[string]bool, op PatchOp) error {
	switch op.Op {
	case "set_archived":
		if op.Archived == nil {
			return &ValidationError{Msg: "set_archived requires archived boolean"}
		}
		board.Archived = *op.Archived
		return nil

	case "update_node":
		return applyUpdateNodeOp(board, op)

	case "add_node":
		if op.Node == nil {
			return &ValidationError{Msg: "add_node requires node payload"}
		}
		layer, err := resolveLayerByPath(&board.Root, op.Path)
		if err != nil {
			return err
		}
		pos := computeFallbackAppendPos(layer)
		if op.Pos != nil {
			pos = *op.Pos
		} else if op.Node.Pos != nil {
			pos = *op.Node.Pos
		}
		compiled, err := compileNestedPlanNode(*op.Node, pos, len(op.Path)+1, allIDs)
		if err != nil {
			return err
		}
		layer.Nodes = append(layer.Nodes, compiled)
		return nil

	case "delete_node":
		layer, err := resolveLayerByPath(&board.Root, op.Path)
		if err != nil {
			return err
		}
		foundIdx := -1
		for i := range layer.Nodes {
			if layer.Nodes[i].ID == op.NodeID {
				foundIdx = i
				break
			}
		}
		if foundIdx < 0 {
			return &NotFoundError{Msg: fmt.Sprintf("node %q not found", op.NodeID)}
		}
		removedIDs := make(map[string]bool)
		removedIDs[layer.Nodes[foundIdx].ID] = true
		collectAllNodeIDs(&layer.Nodes[foundIdx].Children, removedIDs)
		for rid := range removedIDs {
			delete(allIDs, rid)
		}
		// Single-track edge splice: if deleted node had a single incoming parent P and outgoing children C...,
		// reconnect P -> C... cleanly so deleting a middle node never orphans its branch.
		var incomingParents []string
		var outgoingEdges []model.EdgeItem
		existingPairs := make(map[string]bool, len(layer.Edges))
		for _, e := range layer.Edges {
			existingPairs[e.From+"->"+e.To] = true
			if e.Dashed {
				continue
			}
			if e.To == op.NodeID && e.From != op.NodeID {
				incomingParents = append(incomingParents, e.From)
			}
			if e.From == op.NodeID && e.To != op.NodeID {
				outgoingEdges = append(outgoingEdges, e)
			}
		}
		layer.Nodes = append(layer.Nodes[:foundIdx], layer.Nodes[foundIdx+1:]...)
		keptEdges := make([]model.EdgeItem, 0, len(layer.Edges))
		for _, e := range layer.Edges {
			if e.From != op.NodeID && e.To != op.NodeID {
				keptEdges = append(keptEdges, e)
			}
		}
		if len(incomingParents) == 1 {
			parentID := incomingParents[0]
			for _, oe := range outgoingEdges {
				if oe.To == parentID {
					continue
				}
				key := parentID + "->" + oe.To
				if existingPairs[key] {
					continue
				}
				existingPairs[key] = true
				keptEdges = append(keptEdges, model.EdgeItem{
					ID:      oe.ID,
					From:    parentID,
					To:      oe.To,
					Label:   oe.Label,
					Dashed:  oe.Dashed,
					Routing: oe.Routing,
				})
			}
		}
		layer.Edges = keptEdges
		model.SanitizeLayerOwnership(layer)
		return nil

	case "upsert_edge":
		return applyUpsertEdgeOp(board, op)

	case "delete_edge":
		layer, err := resolveLayerByPath(&board.Root, op.Path)
		if err != nil {
			return err
		}
		kept := make([]model.EdgeItem, 0, len(layer.Edges))
		removed := false
		for _, e := range layer.Edges {
			matchID := op.EdgeID != "" && e.ID == op.EdgeID
			matchPair := op.From != "" && op.To != "" && e.From == op.From && e.To == op.To
			if matchID || matchPair {
				removed = true
				continue
			}
			kept = append(kept, e)
		}
		if !removed {
			return &NotFoundError{Msg: "edge not found"}
		}
		layer.Edges = kept
		return nil

	case "upsert_stage":
		return applyUpsertStageOp(board, op)

	case "delete_stage":
		layer, err := resolveLayerByPath(&board.Root, op.Path)
		if err != nil {
			return err
		}
		kept := make([]model.StageFrame, 0, len(layer.Frames))
		removed := false
		for _, f := range layer.Frames {
			if f.ID == op.StageID {
				removed = true
				continue
			}
			kept = append(kept, f)
		}
		if !removed {
			return &NotFoundError{Msg: fmt.Sprintf("stage %q not found", op.StageID)}
		}
		layer.Frames = kept
		model.SanitizeLayerOwnership(layer)
		return nil

	default:
		return &ValidationError{Msg: fmt.Sprintf("unsupported patch op %q", op.Op)}
	}
}

func applyUpdateNodeOp(board *model.Board, op PatchOp) error {
	layer, err := resolveLayerByPath(&board.Root, op.Path)
	if err != nil {
		return err
	}
	var target *model.CardNode
	for i := range layer.Nodes {
		if layer.Nodes[i].ID == op.NodeID {
			target = &layer.Nodes[i]
			break
		}
	}
	if target == nil {
		return &NotFoundError{Msg: fmt.Sprintf("node %q not found", op.NodeID)}
	}
	if op.MD != nil {
		if strings.TrimSpace(*op.MD) == "" {
			return &ValidationError{Msg: "md cannot be empty"}
		}
		if msg := aiplan.ValidateLightMarkdown(*op.MD); msg != "" {
			return &ValidationError{Msg: msg}
		}
		target.HTML = aiplan.MarkdownToCardHTML(*op.MD)
		target.Title = markdown.ExtractTitleFromHTML(target.HTML, "未命名")
	}
	if op.AppendMD != nil && strings.TrimSpace(*op.AppendMD) != "" {
		if msg := aiplan.ValidateLightMarkdown(*op.AppendMD); msg != "" {
			return &ValidationError{Msg: msg}
		}
		addedHTML := aiplan.MarkdownToCardHTML(*op.AppendMD)
		if strings.TrimSpace(target.HTML) == "" || target.HTML == "<p></p>" {
			target.HTML = addedHTML
		} else {
			target.HTML = sanitize.CardHTML(target.HTML + addedHTML)
		}
		target.Title = markdown.ExtractTitleFromHTML(target.HTML, target.Title)
	}
	if op.Orb != nil {
		orb := strings.TrimSpace(*op.Orb)
		switch orb {
		case "core":
			target.Weight = 1
			target.Done = false
		case "recede":
			target.Weight = -1
			if target.Flow == "active" {
				target.Flow = "none"
			}
			target.Done = false
		case "active":
			target.Flow = "active"
			if target.Weight == -1 {
				target.Weight = 0
			}
			target.Done = false
		case "fuzzy":
			target.Flow = "fuzzy"
			target.Done = false
		case "waiting":
			target.Flow = "waiting"
			target.Done = false
		case "done":
			target.Done = true
		case "", "none", "clear", "reset":
			target.Weight = 0
			target.Flow = "none"
			target.Done = false
		default:
			return &ValidationError{Msg: fmt.Sprintf("invalid orb %q", *op.Orb)}
		}
	}
	if op.FrameID != nil {
		fid := strings.TrimSpace(*op.FrameID)
		if fid != "" {
			foundFrame := false
			for _, f := range layer.Frames {
				if f.ID == fid {
					foundFrame = true
					break
				}
			}
			if !foundFrame {
				return &ValidationError{Msg: fmt.Sprintf("stage frame %q not found in target layer", fid)}
			}
		}
		target.FrameID = fid
	}
	if op.Portal != nil {
		bid := strings.TrimSpace(op.Portal.BoardID)
		nid := strings.TrimSpace(op.Portal.NodeID)
		ft := strings.TrimSpace(op.Portal.FallbackTitle)
		if bid == "" {
			target.Portal = nil
		} else {
			if !model.BoardIDRe.MatchString(bid) {
				return &ValidationError{Msg: fmt.Sprintf("invalid portal boardId %q", op.Portal.BoardID)}
			}
			if len(nid) > 128 {
				return &ValidationError{Msg: "portal nodeId too long"}
			}
			if len([]rune(ft)) > 240 {
				return &ValidationError{Msg: "portal fallbackTitle exceeds 240 chars"}
			}
			target.Portal = &model.CardPortalRef{BoardID: bid, NodeID: nid, FallbackTitle: ft}
		}
	}
	if op.Shape != nil {
		sh := *op.Shape
		if sh != "" && sh != "rect" && sh != "pill" && sh != "decision" {
			return &ValidationError{Msg: fmt.Sprintf("invalid shape %q", sh)}
		}
		target.Shape = sh
	}
	if op.Deadline != nil {
		dl := strings.TrimSpace(*op.Deadline)
		if dl != "" {
			if _, err := time.Parse("2006-01-02", dl); err != nil {
				return &ValidationError{Msg: fmt.Sprintf("invalid deadline %q (must be YYYY-MM-DD)", dl)}
			}
		}
		target.Deadline = dl
	}
	if op.W != nil {
		w := *op.W
		if w == 0 {
			target.W = nil
		} else if math.IsNaN(w) || math.IsInf(w, 0) || w < model.CardMinW || w > model.CardMaxW {
			return &ValidationError{Msg: fmt.Sprintf("invalid width %.0f (must be 0 or %d..%d)", w, model.CardMinW, model.CardMaxW)}
		} else {
			rounded := math.Round(w)
			target.W = &rounded
		}
	}
	if op.H != nil {
		h := *op.H
		if h == 0 {
			target.H = nil
		} else if math.IsNaN(h) || math.IsInf(h, 0) || h < model.CardMinH || h > model.CardMaxH {
			return &ValidationError{Msg: fmt.Sprintf("invalid height %.0f (must be 0 or %d..%d)", h, model.CardMinH, model.CardMaxH)}
		} else {
			rounded := math.Round(h)
			target.H = &rounded
		}
	}
	if op.Collapsed != nil {
		target.Collapsed = *op.Collapsed
	}
	return nil
}

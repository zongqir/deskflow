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
		w, f, d, ok := aiplan.OrbToFlags(*op.Orb)
		if !ok {
			return &ValidationError{Msg: fmt.Sprintf("invalid orb %q", *op.Orb)}
		}
		target.Weight, target.Flow, target.Done = w, f, d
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
	return nil
}

func applyUpsertEdgeOp(board *model.Board, op PatchOp) error {
	if op.Edge == nil {
		return &ValidationError{Msg: "upsert_edge requires edge payload"}
	}
	layer, err := resolveLayerByPath(&board.Root, op.Path)
	if err != nil {
		return err
	}
	if op.Edge.From == "" || op.Edge.To == "" || op.Edge.From == op.Edge.To {
		return &ValidationError{Msg: "invalid edge endpoints"}
	}
	hasFrom, hasTo := false, false
	for _, n := range layer.Nodes {
		if n.ID == op.Edge.From {
			hasFrom = true
		}
		if n.ID == op.Edge.To {
			hasTo = true
		}
	}
	if !hasFrom || !hasTo {
		return &ValidationError{Msg: "edge endpoints must exist in target layer"}
	}
	for i := range layer.Edges {
		e := &layer.Edges[i]
		if (op.Edge.ID != "" && e.ID == op.Edge.ID) || (e.From == op.Edge.From && e.To == op.Edge.To) {
			e.Label = strings.TrimSpace(op.Edge.Label)
			e.Dashed = op.Edge.Dashed
			e.Routing = op.Edge.Routing
			return nil
		}
	}
	eid := op.Edge.ID
	if eid == "" {
		eid = fmt.Sprintf("e-%s-%s-%d", op.Edge.From, op.Edge.To, len(layer.Edges)+1)
	}
	layer.Edges = append(layer.Edges, model.EdgeItem{
		ID:      eid,
		From:    op.Edge.From,
		To:      op.Edge.To,
		Label:   strings.TrimSpace(op.Edge.Label),
		Dashed:  op.Edge.Dashed,
		Routing: op.Edge.Routing,
	})
	return nil
}

func applyUpsertStageOp(board *model.Board, op PatchOp) error {
	if op.Stage == nil {
		return &ValidationError{Msg: "upsert_stage requires stage payload"}
	}
	layer, err := resolveLayerByPath(&board.Root, op.Path)
	if err != nil {
		return err
	}
	if op.Stage.Rect.W <= 0 || op.Stage.Rect.H <= 0 {
		return &ValidationError{Msg: "stage rect requires positive w and h"}
	}
	for i := range layer.Frames {
		if op.Stage.ID != "" && layer.Frames[i].ID == op.Stage.ID {
			layer.Frames[i].Title = strings.TrimSpace(op.Stage.Title)
			layer.Frames[i].Tint = op.Stage.Tint
			if op.Stage.ParentFrameID != nil {
				layer.Frames[i].ParentFrameID = strings.TrimSpace(*op.Stage.ParentFrameID)
			}
			if op.Stage.Collapsed != nil {
				layer.Frames[i].Collapsed = *op.Stage.Collapsed
			}
			layer.Frames[i].X = op.Stage.Rect.X
			layer.Frames[i].Y = op.Stage.Rect.Y
			layer.Frames[i].W = op.Stage.Rect.W
			layer.Frames[i].H = op.Stage.Rect.H
			return nil
		}
	}
	sid := op.Stage.ID
	if sid == "" {
		sid = fmt.Sprintf("st-%d", len(layer.Frames)+1)
	}
	parentFID := ""
	if op.Stage.ParentFrameID != nil {
		parentFID = strings.TrimSpace(*op.Stage.ParentFrameID)
	}
	collapsed := false
	if op.Stage.Collapsed != nil {
		collapsed = *op.Stage.Collapsed
	}
	layer.Frames = append(layer.Frames, model.StageFrame{
		ID:            sid,
		Title:         strings.TrimSpace(op.Stage.Title),
		Tint:          op.Stage.Tint,
		ParentFrameID: parentFID,
		Collapsed:     collapsed,
		X:             op.Stage.Rect.X,
		Y:             op.Stage.Rect.Y,
		W:             op.Stage.Rect.W,
		H:             op.Stage.Rect.H,
	})
	return nil
}

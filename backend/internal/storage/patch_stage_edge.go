package storage

import (
	"fmt"
	"math"
	"strings"

	"github.com/zongqir/deskflow/backend/internal/model"
)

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
	eid := strings.TrimSpace(op.Edge.ID)
	usedEdgeIDs := make(map[string]bool, len(layer.Edges))
	for _, e := range layer.Edges {
		usedEdgeIDs[e.ID] = true
	}
	if eid == "" {
		eid = fmt.Sprintf("e-%s-%s-%d", op.Edge.From, op.Edge.To, len(layer.Edges)+1)
		if len(eid) > 128 || usedEdgeIDs[eid] {
			for seq := len(layer.Edges) + 1; ; seq++ {
				cand := fmt.Sprintf("e-%d", seq)
				if !usedEdgeIDs[cand] {
					eid = cand
					break
				}
			}
		}
	} else if len(eid) > 128 {
		return &ValidationError{Msg: "edge id exceeds 128 chars"}
	} else if usedEdgeIDs[eid] {
		return &ValidationError{Msg: fmt.Sprintf("duplicate edge id %q", eid)}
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

func isValidStageTint(t string) bool {
	return t == "" || t == "none" || t == "sky" || t == "mint" || t == "amber" || t == "lavender"
}

func isFiniteFloat(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

func validateStageParent(frames []model.StageFrame, selfID, parentID string) error {
	if parentID == "" {
		return nil
	}
	if parentID == selfID {
		return &ValidationError{Msg: fmt.Sprintf("stage %q cannot parent itself", selfID)}
	}
	var parentFrame *model.StageFrame
	for i := range frames {
		if frames[i].ID == parentID {
			parentFrame = &frames[i]
			break
		}
	}
	if parentFrame == nil {
		return &ValidationError{Msg: fmt.Sprintf("parent stage %q not found", parentID)}
	}
	if strings.TrimSpace(parentFrame.ParentFrameID) != "" {
		return &ValidationError{Msg: fmt.Sprintf("stage nesting exceeds max depth 2 (parent %q already nested)", parentID)}
	}
	for i := range frames {
		if frames[i].ParentFrameID == selfID && selfID != "" {
			return &ValidationError{Msg: fmt.Sprintf("stage %q already has child frames and cannot be nested", selfID)}
		}
	}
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
	r := op.Stage.Rect
	if !isFiniteFloat(r.X) || !isFiniteFloat(r.Y) || !isFiniteFloat(r.W) || !isFiniteFloat(r.H) || r.W <= 0 || r.H <= 0 {
		return &ValidationError{Msg: "stage rect requires finite x, y and positive finite w, h"}
	}
	title := strings.TrimSpace(op.Stage.Title)
	if len([]rune(title)) > 240 {
		return &ValidationError{Msg: "stage title exceeds 240 chars"}
	}
	if !isValidStageTint(op.Stage.Tint) {
		return &ValidationError{Msg: fmt.Sprintf("invalid stage tint %q", op.Stage.Tint)}
	}
	parentPtr := op.Stage.ParentFrameID
	if parentPtr == nil {
		parentPtr = op.Stage.Parent
	}
	reqID := strings.TrimSpace(op.Stage.ID)
	if len(reqID) > 128 {
		return &ValidationError{Msg: "stage id exceeds 128 chars"}
	}
	for i := range layer.Frames {
		if reqID != "" && layer.Frames[i].ID == reqID {
			if parentPtr != nil {
				pfid := strings.TrimSpace(*parentPtr)
				if err := validateStageParent(layer.Frames, reqID, pfid); err != nil {
					return err
				}
				layer.Frames[i].ParentFrameID = pfid
			}
			layer.Frames[i].Title = title
			layer.Frames[i].Tint = op.Stage.Tint
			if op.Stage.Pinned != nil {
				layer.Frames[i].Pinned = *op.Stage.Pinned
			}
			if op.Stage.Collapsed != nil {
				layer.Frames[i].Collapsed = *op.Stage.Collapsed
			}
			layer.Frames[i].X = r.X
			layer.Frames[i].Y = r.Y
			layer.Frames[i].W = r.W
			layer.Frames[i].H = r.H
			return nil
		}
	}
	usedFrameIDs := make(map[string]bool, len(layer.Frames))
	for _, f := range layer.Frames {
		usedFrameIDs[f.ID] = true
	}
	sid := reqID
	if sid == "" {
		for seq := len(layer.Frames) + 1; ; seq++ {
			cand := fmt.Sprintf("st-%d", seq)
			if !usedFrameIDs[cand] {
				sid = cand
				break
			}
		}
	}
	parentFID := ""
	if parentPtr != nil {
		parentFID = strings.TrimSpace(*parentPtr)
		if err := validateStageParent(layer.Frames, sid, parentFID); err != nil {
			return err
		}
	}
	pinned := false
	if op.Stage.Pinned != nil {
		pinned = *op.Stage.Pinned
	}
	collapsed := false
	if op.Stage.Collapsed != nil {
		collapsed = *op.Stage.Collapsed
	}
	layer.Frames = append(layer.Frames, model.StageFrame{
		ID:            sid,
		Title:         title,
		Tint:          op.Stage.Tint,
		Pinned:        pinned,
		ParentFrameID: parentFID,
		Collapsed:     collapsed,
		X:             r.X,
		Y:             r.Y,
		W:             r.W,
		H:             r.H,
	})
	return nil
}

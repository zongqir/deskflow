package model

import (
	"errors"
	"math"
	"time"
)

func isFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

func isValidPortSide(s string) bool {
	return s == "" || s == "top" || s == "right" || s == "bottom" || s == "left"
}

func isValidShape(s string) bool {
	return s == "" || s == "rect" || s == "pill" || s == "decision"
}

func isValidRouting(s string) bool {
	return s == "" || s == "curve" || s == "ortho"
}

func isValidTint(s string) bool {
	return s == "" || s == "none" || s == "sky" || s == "mint" || s == "amber" || s == "lavender"
}

func isValidISODate(s string) bool {
	if s == "" {
		return true
	}
	if len(s) != 10 {
		return false
	}
	_, err := time.Parse("2006-01-02", s)
	return err == nil
}

func isValidOptionalTimestamp(s string) bool {
	if s == "" {
		return true
	}
	if len(s) > 64 {
		return false
	}
	if _, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return true
	}
	_, err := time.Parse(time.RFC3339, s)
	return err == nil
}

// ValidateCanvasLayer enforces structural invariants, resource ceilings, and recursion depth limit (<= 32).
func ValidateCanvasLayer(layer *CanvasLayer, depth int) error {
	totalNodes := 0
	return validateCanvasLayerWithBudget(layer, depth, &totalNodes)
}

func validateCanvasLayerWithBudget(layer *CanvasLayer, depth int, totalNodes *int) error {
	if layer == nil {
		return errors.New("canvas layer is required")
	}
	if depth > MaxLayerDepth {
		return errors.New("canvas nesting depth exceeds maximum")
	}
	if layer.Nodes == nil || layer.Edges == nil {
		return errors.New("canvas layer requires nodes and edges arrays")
	}
	if len(layer.Frames) > MaxLayerFrames {
		return errors.New("stage frame count exceeds maximum")
	}
	if len(layer.Edges) > MaxLayerEdges {
		return errors.New("edge count exceeds maximum")
	}
	*totalNodes += len(layer.Nodes)
	if *totalNodes > MaxTotalNodes {
		return errors.New("total card node count exceeds maximum")
	}
	if layer.Viewport != nil {
		if !isFinite(layer.Viewport.X) || !isFinite(layer.Viewport.Y) || !isFinite(layer.Viewport.Scale) || layer.Viewport.Scale <= 0 {
			return errors.New("invalid viewport state")
		}
	}
	nodeByID := make(map[string]*CardNode, len(layer.Nodes))
	for i := range layer.Nodes {
		n := &layer.Nodes[i]
		if n.ID == "" || len(n.ID) > 128 {
			return errors.New("invalid card node id")
		}
		if _, dup := nodeByID[n.ID]; dup {
			return errors.New("duplicate card node id")
		}
		nodeByID[n.ID] = n
	}
	frameIDs := make(map[string]bool, len(layer.Frames))
	for i := range layer.Frames {
		f := &layer.Frames[i]
		if f.ID == "" || len(f.ID) > 128 || len([]rune(f.Title)) > 240 {
			return errors.New("invalid stage frame metadata")
		}
		if frameIDs[f.ID] {
			return errors.New("duplicate stage frame id")
		}
		if !isFinite(f.X) || !isFinite(f.Y) || !isFinite(f.W) || !isFinite(f.H) {
			return errors.New("invalid stage frame geometry")
		}
		if !isValidTint(f.Tint) {
			return errors.New("invalid stage frame tint")
		}
		frameIDs[f.ID] = true
	}
	if err := validateStageFrameHierarchy(layer.Frames); err != nil {
		return err
	}
	for i := range layer.Nodes {
		n := &layer.Nodes[i]
		if !isFinite(n.X) || !isFinite(n.Y) {
			return errors.New("invalid card node coordinates")
		}
		if n.W != nil && (!isFinite(*n.W) || *n.W < CardMinW || *n.W > CardMaxW) {
			return errors.New("invalid card node width")
		}
		if n.H != nil && (!isFinite(*n.H) || *n.H < CardMinH || *n.H > CardMaxH) {
			return errors.New("invalid card node height")
		}
		if n.Weight != -1 && n.Weight != 0 && n.Weight != 1 {
			return errors.New("invalid card weight")
		}
		if n.Flow != "none" && n.Flow != "active" && n.Flow != "fuzzy" && n.Flow != "waiting" {
			return errors.New("invalid card flow")
		}
		if !isValidShape(n.Shape) {
			return errors.New("invalid card shape")
		}
		if !isValidISODate(n.Deadline) {
			return errors.New("invalid card deadline format")
		}
		if !isValidOptionalTimestamp(n.CreatedAt) {
			return errors.New("invalid card createdAt format")
		}
		if n.FrameID != "" && !frameIDs[n.FrameID] {
			return errors.New("card frameId references missing stage frame")
		}
		if err := validateCardPortal(n.Portal); err != nil {
			return err
		}
		if n.Children.Nodes != nil || n.Children.Edges != nil || len(n.Children.Frames) > 0 || n.Children.Viewport != nil {
			if n.Children.Nodes == nil {
				n.Children.Nodes = []CardNode{}
			}
			if n.Children.Edges == nil {
				n.Children.Edges = []EdgeItem{}
			}
			if err := validateCanvasLayerWithBudget(&n.Children, depth+1, totalNodes); err != nil {
				return err
			}
		} else {
			n.Children.Nodes = []CardNode{}
			n.Children.Edges = []EdgeItem{}
		}
	}
	edgeIDs := make(map[string]bool, len(layer.Edges))
	for i := range layer.Edges {
		e := &layer.Edges[i]
		if e.ID == "" || len(e.ID) > 128 {
			return errors.New("invalid edge id")
		}
		if edgeIDs[e.ID] {
			return errors.New("duplicate edge id")
		}
		edgeIDs[e.ID] = true
		if e.From == "" || e.To == "" || e.From == e.To {
			return errors.New("invalid edge endpoints")
		}
		if _, ok := nodeByID[e.From]; !ok {
			return errors.New("edge from references missing node")
		}
		if _, ok := nodeByID[e.To]; !ok {
			return errors.New("edge to references missing node")
		}
		if !isValidPortSide(e.FromSide) || !isValidPortSide(e.ToSide) || !isValidRouting(e.Routing) {
			return errors.New("invalid edge metadata")
		}
		if e.Bend != nil && (!isFinite(e.Bend.X) || !isFinite(e.Bend.Y)) {
			return errors.New("invalid edge bend")
		}
		if len([]rune(e.Label)) > 240 {
			return errors.New("edge label too long")
		}
	}
	return nil
}

// SanitizeLayerOwnership repairs dangling frameId references in-place.
func SanitizeLayerOwnership(layer *CanvasLayer) {
	if layer == nil {
		return
	}
	sanitizeStageFrameHierarchy(layer.Frames)
	frameIDs := make(map[string]bool, len(layer.Frames))
	for _, f := range layer.Frames {
		frameIDs[f.ID] = true
	}
	for i := range layer.Nodes {
		if layer.Nodes[i].FrameID != "" && !frameIDs[layer.Nodes[i].FrameID] {
			layer.Nodes[i].FrameID = ""
		}
	}
}

// NormalizeCanvasLayer guarantees non-nil slices and canonical flow invariants.
func NormalizeCanvasLayer(layer *CanvasLayer) {
	if layer.Nodes == nil {
		layer.Nodes = []CardNode{}
	}
	if layer.Edges == nil {
		layer.Edges = []EdgeItem{}
	}
	SanitizeLayerOwnership(layer)
	for i := range layer.Nodes {
		n := &layer.Nodes[i]
		if n.Flow == "" || n.Flow == "clear" {
			n.Flow = "none"
		}
		if n.Weight == -1 && n.Flow == "active" {
			n.Flow = "none"
		}
		NormalizeCanvasLayer(&n.Children)
	}
}

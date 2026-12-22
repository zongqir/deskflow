package model

import (
	"encoding/json"
	"testing"
)

func TestValidateStageFrameHierarchyAndPortal(t *testing.T) {
	validLayer := &CanvasLayer{
		Frames: []StageFrame{
			{ID: "z1", Title: "Q1 大区", X: 0, Y: 0, W: 800, H: 400, Tint: "sky"},
			{ID: "s1", Title: "阶段一", X: 40, Y: 60, W: 300, H: 200, Tint: "mint", ParentFrameID: "z1", Collapsed: true},
		},
		Nodes: []CardNode{
			{
				ID:       "n1",
				HTML:     "<p>传送门</p>",
				Title:    "支付重构",
				X:        60,
				Y:        100,
				FrameID:  "s1",
				Weight:   0,
				Flow:     "none",
				Portal:   &CardPortalRef{BoardID: "board-pay-1", NodeID: "n-api", FallbackTitle: "支付重构"},
				Children: CanvasLayer{Nodes: []CardNode{}, Edges: []EdgeItem{}},
			},
		},
		Edges: []EdgeItem{},
	}
	if err := ValidateCanvasLayer(validLayer, 0); err != nil {
		t.Fatalf("expected valid 2-layer nested frame + portal, got err=%v", err)
	}

	// Depth 3 must be rejected (MaxStageFrameDepth = 2)
	deepLayer := &CanvasLayer{
		Frames: []StageFrame{
			{ID: "f1", Title: "L1", X: 0, Y: 0, W: 800, H: 400},
			{ID: "f2", Title: "L2", X: 20, Y: 40, W: 500, H: 300, ParentFrameID: "f1"},
			{ID: "f3", Title: "L3", X: 40, Y: 80, W: 300, H: 180, ParentFrameID: "f2"},
		},
		Nodes: []CardNode{},
		Edges: []EdgeItem{},
	}
	if err := ValidateCanvasLayer(deepLayer, 0); err == nil {
		t.Fatal("expected depth-3 stage frame nesting to be rejected")
	}

	// Cycle must be rejected
	cycleLayer := &CanvasLayer{
		Frames: []StageFrame{
			{ID: "a", Title: "A", X: 0, Y: 0, W: 300, H: 200, ParentFrameID: "b"},
			{ID: "b", Title: "B", X: 0, Y: 0, W: 300, H: 200, ParentFrameID: "a"},
		},
		Nodes: []CardNode{},
		Edges: []EdgeItem{},
	}
	if err := ValidateCanvasLayer(cycleLayer, 0); err == nil {
		t.Fatal("expected cyclic stage frame parentFrameId to be rejected")
	}

	// Invalid portal boardId must be rejected
	badPortal := &CanvasLayer{
		Nodes: []CardNode{
			{
				ID:       "p1",
				HTML:     "<p>x</p>",
				Title:    "x",
				Weight:   0,
				Flow:     "none",
				Portal:   &CardPortalRef{BoardID: "../evil"},
				Children: CanvasLayer{Nodes: []CardNode{}, Edges: []EdgeItem{}},
			},
		},
		Edges: []EdgeItem{},
	}
	if err := ValidateCanvasLayer(badPortal, 0); err == nil {
		t.Fatal("expected invalid portal boardId to be rejected")
	}

	// SanitizeLayerOwnership clears cyclic/over-depth parentFrameId cleanly
	SanitizeLayerOwnership(deepLayer)
	if deepLayer.Frames[2].ParentFrameID != "" {
		t.Fatalf("expected depth-3 parentFrameId sanitized, got %q", deepLayer.Frames[2].ParentFrameID)
	}
	SanitizeLayerOwnership(cycleLayer)
	if cycleLayer.Frames[0].ParentFrameID != "" && cycleLayer.Frames[1].ParentFrameID != "" {
		t.Fatalf("expected cycle broken by sanitize, got %+v", cycleLayer.Frames)
	}
}

func TestCardNodeCollapsedJSONRoundTrip(t *testing.T) {
	layer := &CanvasLayer{
		Nodes: []CardNode{
			{
				ID:        "n-parent",
				HTML:      "<p>Parent</p>",
				Title:     "Parent",
				X:         0,
				Y:         0,
				Weight:    0,
				Flow:      "none",
				Collapsed: true,
				Children:  CanvasLayer{Nodes: []CardNode{}, Edges: []EdgeItem{}},
			},
			{
				ID:       "n-child",
				HTML:     "<p>Child</p>",
				Title:    "Child",
				X:        240,
				Y:        0,
				Weight:   0,
				Flow:     "none",
				Children: CanvasLayer{Nodes: []CardNode{}, Edges: []EdgeItem{}},
			},
		},
		Edges: []EdgeItem{{ID: "e1", From: "n-parent", To: "n-child"}},
	}
	if err := ValidateCanvasLayer(layer, 0); err != nil {
		t.Fatalf("expected valid layer with collapsed card node, got %v", err)
	}
	raw, err := json.Marshal(layer)
	if err != nil {
		t.Fatalf("marshal failed: %v", err)
	}
	var decoded CanvasLayer
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal failed: %v", err)
	}
	if !decoded.Nodes[0].Collapsed {
		t.Fatalf("expected n-parent.Collapsed=true after round-trip")
	}
	if decoded.Nodes[1].Collapsed {
		t.Fatalf("expected n-child.Collapsed=false after round-trip")
	}
}

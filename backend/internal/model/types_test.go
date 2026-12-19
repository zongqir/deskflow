package model

import (
	"encoding/json"
	"fmt"
	"testing"
)

func mkTestNode(id string) CardNode {
	return CardNode{
		ID:       id,
		HTML:     "<p>" + id + "</p>",
		Title:    id,
		X:        0,
		Y:        0,
		Weight:   0,
		Flow:     "none",
		Done:     false,
		Children: CanvasLayer{Nodes: []CardNode{}, Edges: []EdgeItem{}},
	}
}

func TestCardNodeLegacyClarityMigrationAndRecedeActiveInvariant(t *testing.T) {
	var clearNode CardNode
	if err := json.Unmarshal([]byte(`{"id":"a","html":"<p>A</p>","title":"A","x":0,"y":0,"weight":1,"clarity":"clear","done":false,"children":{"nodes":[],"edges":[]}}`), &clearNode); err != nil {
		t.Fatalf("unmarshal legacy clear failed: %v", err)
	}
	if clearNode.Flow != "none" {
		t.Fatalf("expected legacy clarity=clear to normalize to flow=none, got %q", clearNode.Flow)
	}

	var fuzzyNode CardNode
	if err := json.Unmarshal([]byte(`{"id":"b","html":"<p>B</p>","title":"B","x":0,"y":0,"weight":0,"clarity":"fuzzy","done":false,"children":{"nodes":[],"edges":[]}}`), &fuzzyNode); err != nil {
		t.Fatalf("unmarshal legacy fuzzy failed: %v", err)
	}
	if fuzzyNode.Flow != "fuzzy" {
		t.Fatalf("expected legacy clarity=fuzzy to migrate to flow=fuzzy, got %q", fuzzyNode.Flow)
	}

	layer := &CanvasLayer{
		Nodes: []CardNode{
			{ID: "r", HTML: "<p>R</p>", Title: "R", Weight: -1, Flow: "active"},
		},
		Edges: []EdgeItem{},
	}
	NormalizeCanvasLayer(layer)
	if layer.Nodes[0].Flow != "none" {
		t.Fatalf("expected recede + active normalized to flow=none, got %q", layer.Nodes[0].Flow)
	}
}

func TestValidateCanvasLayerOwnershipInvariants(t *testing.T) {
	root := mkTestNode("root")
	root.FrameID = "f1"
	child := mkTestNode("c1")
	grand := mkTestNode("g1")

	validLayer := &CanvasLayer{
		Nodes: []CardNode{root, child, grand},
		Edges: []EdgeItem{
			{ID: "e1", From: "root", To: "c1", Label: "分支", Routing: "curve"},
			{ID: "e2", From: "c1", To: "g1"},
		},
		Frames: []StageFrame{{ID: "f1", Title: "阶段一", X: -20, Y: -20, W: 300, H: 180, Pinned: true}},
	}
	if err := ValidateCanvasLayer(validLayer, 0); err != nil {
		t.Fatalf("expected valid ownership layer to pass, got %v", err)
	}
	rawFrame, err := json.Marshal(validLayer.Frames[0])
	if err != nil {
		t.Fatalf("marshal stage frame failed: %v", err)
	}
	var roundtripFrame StageFrame
	if err := json.Unmarshal(rawFrame, &roundtripFrame); err != nil || !roundtripFrame.Pinned {
		t.Fatalf("expected pinned stage frame roundtrip true, got %+v err=%v", roundtripFrame, err)
	}

	// Missing frameId rejected
	badFrame := mkTestNode("bf")
	badFrame.FrameID = "no-such-frame"
	if err := ValidateCanvasLayer(&CanvasLayer{Nodes: []CardNode{badFrame}, Edges: []EdgeItem{}}, 0); err == nil {
		t.Fatal("expected missing frameId to fail validation")
	}
}

func TestSanitizeLayerOwnershipClearsOrphanFrameIDs(t *testing.T) {
	a := mkTestNode("a")
	b := mkTestNode("b")
	b.FrameID = "deleted-frame"
	c := mkTestNode("c")
	c.FrameID = "f1"

	layer := &CanvasLayer{
		Nodes:  []CardNode{a, b, c},
		Edges:  []EdgeItem{{ID: "e1", From: "a", To: "b"}},
		Frames: []StageFrame{{ID: "f1", Title: "阶段一", X: 0, Y: 0, W: 200, H: 120}},
	}
	SanitizeLayerOwnership(layer)
	if err := ValidateCanvasLayer(layer, 0); err != nil {
		t.Fatalf("expected sanitized layer to pass validation, got %v", err)
	}
	if layer.Nodes[1].FrameID != "" {
		t.Fatalf("expected dangling frameId cleared, got %q", layer.Nodes[1].FrameID)
	}
	if layer.Nodes[2].FrameID != "f1" {
		t.Fatalf("expected valid frameId preserved, got %q", layer.Nodes[2].FrameID)
	}
}

func TestValidateCanvasLayerRejectsDanglingEdgesInvalidDeadlineAndNodeOverflow(t *testing.T) {
	a := mkTestNode("a")
	b := mkTestNode("b")

	// Dangling edge target rejected
	if err := ValidateCanvasLayer(&CanvasLayer{
		Nodes: []CardNode{a, b},
		Edges: []EdgeItem{{ID: "e1", From: "a", To: "missing"}},
	}, 0); err == nil {
		t.Fatal("expected dangling edge target to fail validation")
	}

	// Self-loop rejected
	if err := ValidateCanvasLayer(&CanvasLayer{
		Nodes: []CardNode{a},
		Edges: []EdgeItem{{ID: "e1", From: "a", To: "a"}},
	}, 0); err == nil {
		t.Fatal("expected self-loop edge to fail validation")
	}

	// Duplicate edge ID rejected
	if err := ValidateCanvasLayer(&CanvasLayer{
		Nodes: []CardNode{a, b},
		Edges: []EdgeItem{
			{ID: "dup", From: "a", To: "b"},
			{ID: "dup", From: "b", To: "a"},
		},
	}, 0); err == nil {
		t.Fatal("expected duplicate edge id to fail validation")
	}

	// Non-ISO deadline rejected
	badDate := mkTestNode("d1")
	badDate.Deadline = "明天"
	if err := ValidateCanvasLayer(&CanvasLayer{Nodes: []CardNode{badDate}, Edges: []EdgeItem{}}, 0); err == nil {
		t.Fatal("expected non-ISO deadline to fail validation")
	}

	// Exceeding MaxTotalNodes rejected
	tooMany := make([]CardNode, MaxTotalNodes+1)
	for i := range tooMany {
		tooMany[i] = mkTestNode(fmt.Sprintf("n-%d", i))
	}
	if err := ValidateCanvasLayer(&CanvasLayer{Nodes: tooMany, Edges: []EdgeItem{}}, 0); err == nil {
		t.Fatal("expected node count exceeding MaxTotalNodes to fail validation")
	}
}

func TestValidateCanvasLayerCardWidthBounds(t *testing.T) {
	validW := 420.0
	okNode := mkTestNode("w-ok")
	okNode.W = &validW
	if err := ValidateCanvasLayer(&CanvasLayer{Nodes: []CardNode{okNode}, Edges: []EdgeItem{}}, 0); err != nil {
		t.Fatalf("expected valid width 420 to pass, got %v", err)
	}

	raw, err := json.Marshal(okNode)
	if err != nil {
		t.Fatalf("marshal node with width failed: %v", err)
	}
	var roundtrip CardNode
	if err := json.Unmarshal(raw, &roundtrip); err != nil {
		t.Fatalf("unmarshal node with width failed: %v", err)
	}
	if roundtrip.W == nil || *roundtrip.W != validW {
		t.Fatalf("expected width %v preserved after roundtrip, got %v", validW, roundtrip.W)
	}

	for _, bad := range []float64{0, 119.5, 640.5, -10} {
		v := bad
		badNode := mkTestNode("w-bad")
		badNode.W = &v
		if err := ValidateCanvasLayer(&CanvasLayer{Nodes: []CardNode{badNode}, Edges: []EdgeItem{}}, 0); err == nil {
			t.Fatalf("expected invalid width %v to fail validation", bad)
		}
	}

	validH := 24.0
	okHNode := mkTestNode("h-ok")
	okHNode.H = &validH
	if err := ValidateCanvasLayer(&CanvasLayer{Nodes: []CardNode{okHNode}, Edges: []EdgeItem{}}, 0); err != nil {
		t.Fatalf("expected valid height 24 to pass, got %v", err)
	}
	rawH, err := json.Marshal(okHNode)
	if err != nil {
		t.Fatalf("marshal node with height failed: %v", err)
	}
	var roundtripH CardNode
	if err := json.Unmarshal(rawH, &roundtripH); err != nil {
		t.Fatalf("unmarshal node with height failed: %v", err)
	}
	if roundtripH.H == nil || *roundtripH.H != validH {
		t.Fatalf("expected height %v preserved after roundtrip, got %v", validH, roundtripH.H)
	}

	for _, bad := range []float64{0, 21.5, 560.5, -10} {
		v := bad
		badNode := mkTestNode("h-bad")
		badNode.H = &v
		if err := ValidateCanvasLayer(&CanvasLayer{Nodes: []CardNode{badNode}, Edges: []EdgeItem{}}, 0); err == nil {
			t.Fatalf("expected invalid height %v to fail validation", bad)
		}
	}
}

func TestValidateCanvasLayerCardCreatedAt(t *testing.T) {
	okNode := mkTestNode("ts-ok")
	okNode.CreatedAt = "2026-12-19T14:15:30.123Z"
	if err := ValidateCanvasLayer(&CanvasLayer{Nodes: []CardNode{okNode}, Edges: []EdgeItem{}}, 0); err != nil {
		t.Fatalf("expected valid RFC3339Nano createdAt to pass, got %v", err)
	}

	raw, err := json.Marshal(okNode)
	if err != nil {
		t.Fatalf("marshal node with createdAt failed: %v", err)
	}
	var roundtrip CardNode
	if err := json.Unmarshal(raw, &roundtrip); err != nil {
		t.Fatalf("unmarshal node with createdAt failed: %v", err)
	}
	if roundtrip.CreatedAt != okNode.CreatedAt {
		t.Fatalf("expected createdAt %q preserved, got %q", okNode.CreatedAt, roundtrip.CreatedAt)
	}

	// Legacy card without createdAt remains valid
	legacy := mkTestNode("ts-legacy")
	if err := ValidateCanvasLayer(&CanvasLayer{Nodes: []CardNode{legacy}, Edges: []EdgeItem{}}, 0); err != nil {
		t.Fatalf("expected legacy empty createdAt to pass, got %v", err)
	}

	// Malformed timestamp rejected
	badTs := mkTestNode("ts-bad")
	badTs.CreatedAt = "今天 21:40"
	if err := ValidateCanvasLayer(&CanvasLayer{Nodes: []CardNode{badTs}, Edges: []EdgeItem{}}, 0); err == nil {
		t.Fatal("expected non-RFC3339 createdAt to fail validation")
	}
}

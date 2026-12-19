package storage

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/zongqir/deskflow/backend/internal/model"
)

type triageFixture struct {
	Now      string        `json:"now"`
	Boards   []model.Board `json:"boards"`
	Expected struct {
		BoardCount            int      `json:"boardCount"`
		ClarifyIDs            []string `json:"clarifyIds"`
		UrgentIDs             []string `json:"urgentIds"`
		ActionableIDs         []string `json:"actionableIds"`
		BlockedIDs            []string `json:"blockedIds"`
		OmittedLowSignalCount int      `json:"omittedLowSignalCount"`
	} `json:"expected"`
}

func extractNodeIDs(items []model.WorkspaceTriageItem) []string {
	out := make([]string, 0, len(items))
	for _, it := range items {
		out = append(out, it.NodeID)
	}
	return out
}

func TestRunWorkspaceTriageContractFixture(t *testing.T) {
	fixturePath := filepath.Join("..", "..", "..", "contracts", "fixtures", "triage-cases.json")
	raw, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatalf("read triage fixture: %v", err)
	}
	var fx triageFixture
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatalf("unmarshal triage fixture: %v", err)
	}
	now, err := time.ParseInLocation("2006-01-02", fx.Now, time.Local)
	if err != nil {
		t.Fatalf("parse fixture now: %v", err)
	}

	got := RunWorkspaceTriage(fx.Boards, now)

	if got.BoardCount != fx.Expected.BoardCount {
		t.Fatalf("boardCount = %d, want %d", got.BoardCount, fx.Expected.BoardCount)
	}
	if !reflect.DeepEqual(extractNodeIDs(got.Clarify), fx.Expected.ClarifyIDs) {
		t.Fatalf("clarify = %v, want %v", extractNodeIDs(got.Clarify), fx.Expected.ClarifyIDs)
	}
	if !reflect.DeepEqual(extractNodeIDs(got.Urgent), fx.Expected.UrgentIDs) {
		t.Fatalf("urgent = %v, want %v", extractNodeIDs(got.Urgent), fx.Expected.UrgentIDs)
	}
	if !reflect.DeepEqual(extractNodeIDs(got.Actionable), fx.Expected.ActionableIDs) {
		t.Fatalf("actionable = %v, want %v", extractNodeIDs(got.Actionable), fx.Expected.ActionableIDs)
	}
	if !reflect.DeepEqual(extractNodeIDs(got.Blocked), fx.Expected.BlockedIDs) {
		t.Fatalf("blocked = %v, want %v", extractNodeIDs(got.Blocked), fx.Expected.BlockedIDs)
	}
	if got.OmittedLowSignalCount != fx.Expected.OmittedLowSignalCount {
		t.Fatalf("omittedLowSignalCount = %d, want %d", got.OmittedLowSignalCount, fx.Expected.OmittedLowSignalCount)
	}

	// Verify SearchAndTriage in empty-query triage mode also skips ghost subtrees under recede/done parents
	_, triageHits := RunSearchAndTriage(fx.Boards, "", now)
	for _, h := range triageHits {
		if h.NodeID == "ghost-leaf" || h.NodeID == "arch-core" {
			t.Fatalf("triage leaked ghost/archived node: %+v", h)
		}
	}
}

func TestCascadeCategoryContainersParity(t *testing.T) {
	now := time.Date(2026, 12, 19, 10, 0, 0, 0, time.Local)
	mk := func(id, title string, weight int) model.CardNode {
		return model.CardNode{
			ID:       id,
			Title:    title,
			HTML:     "<p>" + title + "</p>",
			Weight:   weight,
			Flow:     "none",
			Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
		}
	}
	baseLayer := model.CanvasLayer{
		Nodes: []model.CardNode{
			mk("root", "本周待办事项", 0),
			mk("c1", "工具效果提升", 0),
			mk("c2", "工作思考", 0),
			mk("c3", "人性思考", 0),
			mk("t1", "工具1", 1),
			mk("t2", "工具2", 1),
			mk("t3", "工具3", 1),
			mk("w1", "工作1", 1),
			mk("w2", "工作2", 1),
			mk("h1", "人性1", 1),
			mk("h2", "人性2", 1),
		},
		Edges: []model.EdgeItem{
			{ID: "e1", From: "root", To: "c1"},
			{ID: "e2", From: "root", To: "c2"},
			{ID: "e3", From: "root", To: "c3"},
			{ID: "e4", From: "c1", To: "t1"},
			{ID: "e5", From: "c1", To: "t2"},
			{ID: "e6", From: "c1", To: "t3"},
			{ID: "e7", From: "c2", To: "w1"},
			{ID: "e8", From: "c2", To: "w2"},
			{ID: "e9", From: "c3", To: "h1"},
			{ID: "e10", From: "c3", To: "h2"},
		},
	}

	topo := analyzeLayerTopologyGo(baseLayer)
	if topo.hasDependencyFlow {
		t.Fatalf("pure 3-level category mindmap should have hasDependencyFlow=false")
	}
	for _, cid := range []string{"root", "c1", "c2", "c3"} {
		if topo.byID[cid].role != "container" {
			t.Fatalf("expected %s role=container, got %s", cid, topo.byID[cid].role)
		}
	}
	got := RunWorkspaceTriage([]model.Board{{ID: "b1", Name: "本周作战桌", Root: baseLayer}}, now)
	if len(got.Actionable) != 7 || len(got.Blocked) != 0 {
		t.Fatalf("want 7 actionable / 0 blocked, got %d / %d", len(got.Actionable), len(got.Blocked))
	}

	// Marking a level-1 node active immediately blocks its children
	markedLayer := baseLayer
	markedLayer.Nodes = append([]model.CardNode(nil), baseLayer.Nodes...)
	markedLayer.Edges = append([]model.EdgeItem(nil), baseLayer.Edges...)
	markedLayer.Nodes[1].Flow = "active"
	gotMarked := RunWorkspaceTriage([]model.Board{{ID: "b1", Name: "本周作战桌", Root: markedLayer}}, now)
	if len(gotMarked.Blocked) != 3 {
		t.Fatalf("marking c1 active must block its 3 children, got %v", extractNodeIDs(gotMarked.Blocked))
	}

	// Labeling an edge root->c1 promotes BOTH endpoints out of containerSet, blocking the whole subtree (3 headers + 7 leaves)
	labeledRoot := baseLayer
	labeledRoot.Nodes = append([]model.CardNode(nil), baseLayer.Nodes...)
	labeledRoot.Edges = append([]model.EdgeItem(nil), baseLayer.Edges...)
	labeledRoot.Edges[0].Label = "阻塞"
	gotLabeledRoot := RunWorkspaceTriage([]model.Board{{ID: "b1", Name: "本周作战桌", Root: labeledRoot}}, now)
	if len(gotLabeledRoot.Blocked) != 10 {
		t.Fatalf("labeling edge root->c1 must block all 10 descendants, got %v", extractNodeIDs(gotLabeledRoot.Blocked))
	}

	// Labeling an edge c1->t1 promotes only c1 out of containerSet, blocking c1's 3 children while root/c2/c3 stay containers
	labeledSub := baseLayer
	labeledSub.Nodes = append([]model.CardNode(nil), baseLayer.Nodes...)
	labeledSub.Edges = append([]model.EdgeItem(nil), baseLayer.Edges...)
	labeledSub.Edges[3].Label = "阻塞"
	gotLabeledSub := RunWorkspaceTriage([]model.Board{{ID: "b1", Name: "本周作战桌", Root: labeledSub}}, now)
	if len(gotLabeledSub.Blocked) != 3 {
		t.Fatalf("labeling edge c1->t1 must block c1's 3 children, got %v", extractNodeIDs(gotLabeledSub.Blocked))
	}
}

package storage

import (
	"errors"
	"strings"
	"sync"
	"testing"

	"github.com/zongqir/deskflow/backend/internal/aiplan"
	"github.com/zongqir/deskflow/backend/internal/model"
)

func strPtr(s string) *string { return &s }
func boolPtr(b bool) *bool    { return &b }
func intPtr(i int) *int       { return &i }

func TestPatchBoardOpsPreservesCoordinatesAndAtomicRollback(t *testing.T) {
	st := New(t.TempDir())
	compiled, err := aiplan.ValidateAndCompile(aiplan.Plan{
		Name: "补丁测试盘",
		Nodes: []aiplan.PlanNode{
			{ID: "n1", MD: "步骤一", Orb: "core", Pos: &aiplan.Pos{X: 111, Y: 222}},
			{ID: "n2", MD: "步骤二", Orb: "fuzzy", Pos: &aiplan.Pos{X: 444, Y: 555}},
		},
		Edges: []aiplan.PlanEdge{{From: "n1", To: "n2", Label: "依赖"}},
	})
	if err != nil {
		t.Fatalf("compile failed: %v", err)
	}
	board, err := st.CreateBoardFromLayer(compiled.Name, compiled.Root, true)
	if err != nil {
		t.Fatalf("CreateBoardFromLayer failed: %v", err)
	}

	// Apply multi-op patch: update n1, append child under n2, upsert edge inside n2.children
	updated, applied, err := st.PatchBoardOps(board.ID, intPtr(1), []PatchOp{
		{
			Op:       "update_node",
			Path:     []string{},
			NodeID:   "n1",
			AppendMD: strPtr("已完成：[报告](https://docs.example.com/r)"),
			Orb:      strPtr("done"),
		},
		{
			Op:   "add_node",
			Path: []string{"n2"},
			Node: &aiplan.PlanNode{ID: "n2a", MD: "子任务 A", Orb: "active"},
			Pos:  &aiplan.Pos{X: 20, Y: 30},
		},
		{
			Op:   "add_node",
			Path: []string{"n2"},
			Node: &aiplan.PlanNode{ID: "n2b", MD: "子任务 B"},
			Pos:  &aiplan.Pos{X: 280, Y: 30},
		},
		{
			Op:   "upsert_edge",
			Path: []string{"n2"},
			Edge: &PatchEdgeInput{From: "n2a", To: "n2b", Label: "下一步"},
		},
	})
	if err != nil {
		t.Fatalf("PatchBoardOps failed: %v", err)
	}
	if applied != 4 || updated.Rev != 2 {
		t.Fatalf("unexpected patch result: applied=%d rev=%d", applied, updated.Rev)
	}
	// Verify coordinates 100% preserved
	if updated.Root.Nodes[0].X != 111 || updated.Root.Nodes[0].Y != 222 {
		t.Fatalf("n1 coordinates drifted: (%v, %v)", updated.Root.Nodes[0].X, updated.Root.Nodes[0].Y)
	}
	if updated.Root.Nodes[1].X != 444 || updated.Root.Nodes[1].Y != 555 {
		t.Fatalf("n2 coordinates drifted: (%v, %v)", updated.Root.Nodes[1].X, updated.Root.Nodes[1].Y)
	}
	if !updated.Root.Nodes[0].Done || !strings.Contains(updated.Root.Nodes[0].HTML, "https://docs.example.com/r") {
		t.Fatalf("n1 update not applied cleanly: %+v", updated.Root.Nodes[0])
	}
	if len(updated.Root.Nodes[1].Children.Nodes) != 2 || len(updated.Root.Nodes[1].Children.Edges) != 1 {
		t.Fatalf("nested child ops not applied: %+v", updated.Root.Nodes[1].Children)
	}

	// Verify optimistic lock 409 conflict
	_, _, err = st.PatchBoardOps(board.ID, intPtr(1), []PatchOp{{Op: "set_archived", Archived: boolPtr(true)}})
	var conflictErr *ConflictError
	if !errors.As(err, &conflictErr) {
		t.Fatalf("expected ConflictError on stale expectedRev, got %v", err)
	}

	// Verify atomic rollback when op[1] fails
	_, _, err = st.PatchBoardOps(board.ID, intPtr(2), []PatchOp{
		{Op: "set_archived", Archived: boolPtr(true)},
		{Op: "delete_node", Path: []string{}, NodeID: "nonexistent"},
	})
	if err == nil {
		t.Fatalf("expected error on missing delete target")
	}
	reloaded, err := st.GetBoard(board.ID)
	if err != nil || reloaded == nil || reloaded.Archived || reloaded.Rev != 2 {
		t.Fatalf("failed batch must not partially mutate disk: %+v err=%v", reloaded, err)
	}
}

func TestPatchBoardOpsConcurrentRaceSafety(t *testing.T) {
	st := New(t.TempDir())
	compiled, err := aiplan.ValidateAndCompile(aiplan.Plan{
		Name:  "并发压测",
		Nodes: []aiplan.PlanNode{{ID: "n1", MD: "根节点"}},
	})
	if err != nil {
		t.Fatalf("compile failed: %v", err)
	}
	board, err := st.CreateBoardFromLayer(compiled.Name, compiled.Root, true)
	if err != nil {
		t.Fatalf("create failed: %v", err)
	}

	var wg sync.WaitGroup
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			orb := "active"
			if idx%2 == 0 {
				orb = "core"
			}
			_, _, _ = st.PatchBoardOps(board.ID, nil, []PatchOp{
				{Op: "update_node", Path: []string{}, NodeID: "n1", Orb: &orb},
			})
		}(i)
	}
	wg.Wait()

	meta, err := st.GetBoardMeta(board.ID)
	if err != nil || meta == nil || meta.Rev != 13 {
		t.Fatalf("expected rev=13 after 12 serialized patches, got %+v err=%v", meta, err)
	}
}

func TestPatchDeleteMiddleNodeSplicesEdges(t *testing.T) {
	st := New(t.TempDir())
	board, err := st.CreateBoardFromLayer("删中间父节点接边测试", model.CanvasLayer{
		Nodes: []model.CardNode{
			{ID: "root", HTML: "<p>根</p>", Title: "根", Flow: "none", X: 0, Y: 0},
			{ID: "a", HTML: "<p>A</p>", Title: "A", Flow: "none", X: 180, Y: -60},
			{ID: "b", HTML: "<p>B</p>", Title: "B", Flow: "none", X: 180, Y: 0},
			{ID: "c", HTML: "<p>C</p>", Title: "C", Flow: "none", X: 180, Y: 60},
			{ID: "b1", HTML: "<p>B1</p>", Title: "B1", Flow: "none", X: 360, Y: -20},
			{ID: "b2", HTML: "<p>B2</p>", Title: "B2", Flow: "none", X: 360, Y: 20},
		},
		Edges: []model.EdgeItem{
			{ID: "e1", From: "root", To: "a"},
			{ID: "e2", From: "root", To: "b"},
			{ID: "e3", From: "root", To: "c"},
			{ID: "e4", From: "b", To: "b1"},
			{ID: "e5", From: "b", To: "b2"},
		},
	}, true)
	if err != nil {
		t.Fatalf("create failed: %v", err)
	}
	updated, _, err := st.PatchBoardOps(board.ID, &board.Rev, []PatchOp{
		{Op: "delete_node", Path: []string{}, NodeID: "b"},
	})
	if err != nil {
		t.Fatalf("delete_node failed: %v", err)
	}
	gotTargets := make(map[string]bool)
	for _, e := range updated.Root.Edges {
		if e.From == "root" {
			gotTargets[e.To] = true
		}
	}
	for _, want := range []string{"a", "b1", "b2", "c"} {
		if !gotTargets[want] {
			t.Fatalf("expected spliced edge root->%s, got edges=%+v", want, updated.Root.Edges)
		}
	}
}

func TestPatchUpdateNodeWidthSetAndReset(t *testing.T) {
	st := New(t.TempDir())
	board, err := st.CreateBoardFromLayer("宽度 Patch 测试", model.CanvasLayer{
		Nodes: []model.CardNode{
			{ID: "n1", HTML: "<p>卡一</p>", Title: "卡一", Flow: "none", X: 0, Y: 0},
		},
		Edges: []model.EdgeItem{},
	}, true)
	if err != nil {
		t.Fatalf("create failed: %v", err)
	}

	w420 := 420.4
	updated, _, err := st.PatchBoardOps(board.ID, &board.Rev, []PatchOp{
		{Op: "update_node", Path: []string{}, NodeID: "n1", W: &w420},
	})
	if err != nil {
		t.Fatalf("patch width 420 failed: %v", err)
	}
	if updated.Root.Nodes[0].W == nil || *updated.Root.Nodes[0].W != 420 {
		t.Fatalf("expected rounded width 420, got %v", updated.Root.Nodes[0].W)
	}

	wZero := 0.0
	reset, _, err := st.PatchBoardOps(board.ID, &updated.Rev, []PatchOp{
		{Op: "update_node", Path: []string{}, NodeID: "n1", W: &wZero},
	})
	if err != nil {
		t.Fatalf("reset width failed: %v", err)
	}
	if reset.Root.Nodes[0].W != nil {
		t.Fatalf("expected nil width after reset, got %v", *reset.Root.Nodes[0].W)
	}

	wBad := 90.0
	if _, _, err := st.PatchBoardOps(board.ID, &reset.Rev, []PatchOp{
		{Op: "update_node", Path: []string{}, NodeID: "n1", W: &wBad},
	}); err == nil {
		t.Fatal("expected out-of-range width 90 to fail patch validation")
	}

	h24 := 24.4
	updatedH, _, err := st.PatchBoardOps(board.ID, &reset.Rev, []PatchOp{
		{Op: "update_node", Path: []string{}, NodeID: "n1", H: &h24},
	})
	if err != nil {
		t.Fatalf("patch height 24 failed: %v", err)
	}
	if updatedH.Root.Nodes[0].H == nil || *updatedH.Root.Nodes[0].H != 24 {
		t.Fatalf("expected rounded height 24, got %v", updatedH.Root.Nodes[0].H)
	}

	hZero := 0.0
	resetH, _, err := st.PatchBoardOps(board.ID, &updatedH.Rev, []PatchOp{
		{Op: "update_node", Path: []string{}, NodeID: "n1", H: &hZero},
	})
	if err != nil {
		t.Fatalf("reset height failed: %v", err)
	}
	if resetH.Root.Nodes[0].H != nil {
		t.Fatalf("expected nil height after reset, got %v", *resetH.Root.Nodes[0].H)
	}

	hBad := 10.0
	if _, _, err := st.PatchBoardOps(board.ID, &resetH.Rev, []PatchOp{
		{Op: "update_node", Path: []string{}, NodeID: "n1", H: &hBad},
	}); err == nil {
		t.Fatal("expected out-of-range height 10 to fail patch validation")
	}
}

func TestPatchUpdateNodeCollapsed(t *testing.T) {
	st := New(t.TempDir())
	board, err := st.CreateBoardFromLayer("折叠 Patch 测试", model.CanvasLayer{
		Nodes: []model.CardNode{
			{ID: "p", HTML: "<p>父</p>", Title: "父", Flow: "none", X: 0, Y: 0},
			{ID: "c", HTML: "<p>子</p>", Title: "子", Flow: "none", X: 260, Y: 0},
		},
		Edges: []model.EdgeItem{{ID: "e1", From: "p", To: "c"}},
	}, true)
	if err != nil {
		t.Fatalf("create failed: %v", err)
	}

	folded, _, err := st.PatchBoardOps(board.ID, &board.Rev, []PatchOp{
		{Op: "update_node", Path: []string{}, NodeID: "p", Collapsed: boolPtr(true)},
	})
	if err != nil {
		t.Fatalf("patch collapsed=true failed: %v", err)
	}
	if !folded.Root.Nodes[0].Collapsed {
		t.Fatal("expected parent node collapsed=true after patch")
	}

	reloaded, err := st.GetBoard(board.ID)
	if err != nil || reloaded == nil || !reloaded.Root.Nodes[0].Collapsed {
		t.Fatalf("expected persisted collapsed=true on disk, got %+v err=%v", reloaded, err)
	}

	unfolded, _, err := st.PatchBoardOps(board.ID, &folded.Rev, []PatchOp{
		{Op: "update_node", Path: []string{}, NodeID: "p", Collapsed: boolPtr(false)},
	})
	if err != nil {
		t.Fatalf("patch collapsed=false failed: %v", err)
	}
	if unfolded.Root.Nodes[0].Collapsed {
		t.Fatal("expected parent node collapsed=false after unfold patch")
	}
}

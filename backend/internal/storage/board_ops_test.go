package storage

import (
	"errors"
	"strings"
	"testing"

	"github.com/zongqir/deskflow/backend/internal/model"
)

func TestReorderDuplicateAndImportBoard(t *testing.T) {
	store := New(t.TempDir())
	b1, err := store.CreateBoard("盘面 A")
	if err != nil {
		t.Fatalf("CreateBoard A: %v", err)
	}
	b2, err := store.CreateBoard("盘面 B")
	if err != nil {
		t.Fatalf("CreateBoard B: %v", err)
	}
	rev2 := b2.Rev
	root := model.CanvasLayer{
		Nodes: []model.CardNode{
			{
				ID:       "x1",
				Title:    "卡片",
				HTML:     `<p>卡片</p><ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked="checked"></label><div><p>已完成项</p></div></li></ul>`,
				Flow:     "active",
				Weight:   1,
				Done:     true,
				Deadline: "2026-12-31",
				Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
			},
		},
		Edges: []model.EdgeItem{},
	}
	if _, err := store.SaveBoard(b2.ID, model.SaveBoardPayload{ExpectedRev: &rev2, Root: &root}); err != nil {
		t.Fatalf("SaveBoard B: %v", err)
	}

	// Reorder [b1, b2] (b2 was prepended on creation)
	reordered, err := store.ReorderBoards([]string{b1.ID, b2.ID})
	if err != nil {
		t.Fatalf("ReorderBoards: %v", err)
	}
	if len(reordered) < 2 || reordered[0].ID != b1.ID || reordered[1].ID != b2.ID {
		t.Fatalf("unexpected order after ReorderBoards: %+v", reordered)
	}

	// Duplicate b2 -> gets new ID and preserves cards
	dup, err := store.DuplicateBoard(b2.ID, false)
	if err != nil {
		t.Fatalf("DuplicateBoard: %v", err)
	}
	if dup.ID == b2.ID || dup.Name != "盘面 B 副本" || len(dup.Root.Nodes) != 1 || dup.Root.Nodes[0].ID != "x1" || !dup.Root.Nodes[0].Done {
		t.Fatalf("unexpected duplicated board: %+v", dup)
	}

	// Template duplicate -> resets done/flow/deadline/checkboxes while keeping weight & structure
	tpl, err := store.DuplicateBoard(b2.ID, true)
	if err != nil {
		t.Fatalf("DuplicateBoard asTemplate: %v", err)
	}
	if tpl.Name != "盘面 B 模板复用" || len(tpl.Root.Nodes) != 1 {
		t.Fatalf("unexpected template board: %+v", tpl)
	}
	tn := tpl.Root.Nodes[0]
	if tn.Done || tn.Flow != "none" || tn.Deadline != "" || tn.Weight != 1 {
		t.Fatalf("template must reset progress/deadline while keeping weight: %+v", tn)
	}
	if strings.Contains(tn.HTML, `data-checked="true"`) || strings.Contains(tn.HTML, ` checked`) {
		t.Fatalf("template must uncheck task checkboxes, got: %s", tn.HTML)
	}

	// Import board with XSS payload -> must mint fresh ID and strip <script>
	imported, err := store.ImportBoard(model.Board{
		ID:   b1.ID, // must be ignored and replaced by fresh ID
		Name: "外部导入盘",
		Root: model.CanvasLayer{
			Nodes: []model.CardNode{
				{ID: "imp1", Title: "安全卡片", HTML: `<p>安全</p><script>alert(1)</script>`, Flow: "none", Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}}},
			},
			Edges: []model.EdgeItem{},
		},
	})
	if err != nil {
		t.Fatalf("ImportBoard: %v", err)
	}
	if imported.ID == b1.ID || imported.Name != "外部导入盘" {
		t.Fatalf("import must mint fresh ID, got %+v", imported)
	}
	if strings.Contains(imported.Root.Nodes[0].HTML, "<script") {
		t.Fatalf("import must sanitize HTML, got: %s", imported.Root.Nodes[0].HTML)
	}
	// Verify b1 was untouched!
	b1After, err := store.GetBoard(b1.ID)
	if err != nil || b1After == nil || b1After.Name != "盘面 A" {
		t.Fatalf("import must not overwrite existing board b1: %+v err=%v", b1After, err)
	}
}

func TestTransferCardsBetweenBoards(t *testing.T) {
	st := New(t.TempDir())
	src, err := st.CreateBoard("收件箱")
	if err != nil {
		t.Fatalf("create src: %v", err)
	}
	dst, err := st.CreateBoard("专题盘")
	if err != nil {
		t.Fatalf("create dst: %v", err)
	}
	srcRoot := model.CanvasLayer{
		Nodes: []model.CardNode{
			{
				ID: "a", Title: "卡片A", HTML: "<p>卡片A</p>", X: 0, Y: 0, Weight: 1, Flow: "active",
				Children: model.CanvasLayer{
					Nodes: []model.CardNode{{ID: "sub1", Title: "子任务", HTML: "<p>子任务</p>", X: 10, Y: 10, Flow: "none"}},
					Edges: []model.EdgeItem{},
				},
			},
			{ID: "b", Title: "卡片B", HTML: "<p>卡片B</p>", X: 300, Y: 0, Flow: "none"},
			{ID: "c", Title: "保留卡", HTML: "<p>保留卡</p>", X: 0, Y: 200, Flow: "none"},
		},
		Edges: []model.EdgeItem{
			{ID: "e1", From: "a", To: "b", Label: "推进"},
			{ID: "e2", From: "a", To: "c", Label: "断开"},
		},
	}
	savedSrc, err := st.SaveBoard(src.ID, model.SaveBoardPayload{Root: &srcRoot})
	if err != nil {
		t.Fatalf("seed src: %v", err)
	}

	// Stale sourceExpectedRev must fail with ConflictError before touching either board
	staleRev := savedSrc.Rev - 1
	if _, err := st.TransferCards(src.ID, nil, []string{"a"}, dst.ID, &staleRev); err == nil {
		t.Fatal("expected ConflictError on stale sourceExpectedRev")
	} else {
		var conflictErr *ConflictError
		if !errors.As(err, &conflictErr) {
			t.Fatalf("expected ConflictError, got %T: %v", err, err)
		}
	}

	// Seed destination with a wide card + far-right StageFrame to verify bounds-aware offset
	dstRoot := model.CanvasLayer{
		Nodes: []model.CardNode{
			{ID: "d1", Title: "宽卡片", HTML: "<p>" + strings.Repeat("宽", 40) + "</p>", X: 0, Y: 0, Flow: "none"},
		},
		Edges: []model.EdgeItem{},
		Frames: []model.StageFrame{
			{ID: "f1", Title: "右阶段框", X: 200, Y: -40, W: 500, H: 200, Tint: "sky"},
		},
	}
	if _, err := st.SaveBoard(dst.ID, model.SaveBoardPayload{Root: &dstRoot}); err != nil {
		t.Fatalf("seed dst: %v", err)
	}

	curRev := savedSrc.Rev
	res, err := st.TransferCards(src.ID, nil, []string{"a", "b"}, dst.ID, &curRev)
	if err != nil {
		t.Fatalf("TransferCards: %v", err)
	}
	if res.MovedCount != 2 {
		t.Fatalf("expected 2 moved cards, got %d", res.MovedCount)
	}
	if len(res.SourceBoard.Root.Nodes) != 1 || res.SourceBoard.Root.Nodes[0].ID != "c" || len(res.SourceBoard.Root.Edges) != 0 {
		t.Fatalf("unexpected source board after transfer: %+v", res.SourceBoard.Root)
	}
	if len(res.TargetBoard.Root.Nodes) != 3 || len(res.TargetBoard.Root.Edges) != 1 {
		t.Fatalf("unexpected target board after transfer: nodes=%d edges=%d", len(res.TargetBoard.Root.Nodes), len(res.TargetBoard.Root.Edges))
	}
	if res.TargetBoard.Root.Nodes[1].X < 790 || res.TargetBoard.Root.Nodes[1].Y != -40 {
		t.Fatalf("transferred card must clear destination StageFrame (right=700, top=-40), got x=%.0f y=%.0f", res.TargetBoard.Root.Nodes[1].X, res.TargetBoard.Root.Nodes[1].Y)
	}
	if res.TargetBoard.Root.Nodes[1].ID == "a" || len(res.TargetBoard.Root.Nodes[1].Children.Nodes) != 1 {
		t.Fatalf("expected fresh reminted ID & preserved nested children, got %+v", res.TargetBoard.Root.Nodes[1])
	}
	srcSnaps, err := st.ListBoardSnapshots(src.ID)
	if err != nil || len(srcSnaps) == 0 || srcSnaps[0].Reason != "pre_transfer" {
		t.Fatalf("expected forced pre_transfer snapshot on source board, got %+v err=%v", srcSnaps, err)
	}
	dstSnaps, err := st.ListBoardSnapshots(dst.ID)
	if err != nil || len(dstSnaps) == 0 || dstSnaps[0].Reason != "pre_transfer" {
		t.Fatalf("expected forced pre_transfer snapshot on target board, got %+v err=%v", dstSnaps, err)
	}
}

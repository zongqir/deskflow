package storage

import (
	"testing"

	"github.com/zongqir/deskflow/backend/internal/model"
)

func TestBoardRelationsBacklinksAndTrashHeal(t *testing.T) {
	dir := t.TempDir()
	store := New(dir)

	meta, err := store.CreateBoard("Q1 总控盘")
	if err != nil {
		t.Fatalf("create meta board: %v", err)
	}
	target, err := store.CreateBoard("支付重构")
	if err != nil {
		t.Fatalf("create target board: %v", err)
	}

	// Populate target board with nested sub-canvas card + various optical states
	targetRoot := model.CanvasLayer{
		Nodes: []model.CardNode{
			{
				ID:     "n-parent",
				HTML:   "<p>核心链路</p>",
				Title:  "核心链路",
				X:      0,
				Y:      0,
				Weight: 1,
				Flow:   "active",
				Done:   false,
				Children: model.CanvasLayer{
					Nodes: []model.CardNode{
						{
							ID:       "n-sub-block",
							HTML:     "<p>接口阻塞</p>",
							Title:    "接口阻塞",
							X:        20,
							Y:        20,
							Weight:   0,
							Flow:     "waiting",
							Done:     false,
							Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
						},
					},
					Edges: []model.EdgeItem{},
				},
			},
			{
				ID:       "n-done",
				HTML:     "<p>已完成项</p>",
				Title:    "已完成项",
				X:        240,
				Y:        0,
				Weight:   0,
				Flow:     "none",
				Done:     true,
				Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
			},
		},
		Edges: []model.EdgeItem{},
	}
	if _, err := store.SaveBoard(target.ID, model.SaveBoardPayload{Root: &targetRoot}); err != nil {
		t.Fatalf("save target board: %v", err)
	}

	// Add board portal + card portal inside meta board
	metaRoot := model.CanvasLayer{
		Nodes: []model.CardNode{
			{
				ID:       "p-board",
				HTML:     "<p>支付重构</p>",
				Title:    "支付重构",
				X:        0,
				Y:        0,
				Weight:   0,
				Flow:     "none",
				Portal:   &model.CardPortalRef{BoardID: target.ID, FallbackTitle: "支付重构"},
				Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
			},
			{
				ID:       "p-card",
				HTML:     "<p>接口阻塞</p>",
				Title:    "接口阻塞",
				X:        300,
				Y:        0,
				Weight:   0,
				Flow:     "none",
				Portal:   &model.CardPortalRef{BoardID: target.ID, NodeID: "n-sub-block", FallbackTitle: "接口阻塞"},
				Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
			},
		},
		Edges: []model.EdgeItem{},
	}
	if _, err := store.SaveBoard(meta.ID, model.SaveBoardPayload{Root: &metaRoot}); err != nil {
		t.Fatalf("save meta board: %v", err)
	}

	// 1. ListBoards summaries include extended optical counts + derived backlinks
	_, summaries, err := store.ListBoards()
	if err != nil {
		t.Fatalf("ListBoards: %v", err)
	}
	var targetSum *model.BoardSummary
	for i := range summaries {
		if summaries[i].ID == target.ID {
			targetSum = &summaries[i]
		}
	}
	if targetSum == nil {
		t.Fatal("target board missing from summary list")
	}
	if targetSum.CardCount != 2 || targetSum.DoneCount != 1 || targetSum.ActiveCount != 1 || targetSum.WaitingCount != 1 {
		t.Fatalf("unexpected target summary optical counts: %+v", *targetSum)
	}
	if targetSum.BacklinkCount != 2 || len(targetSum.ReferencedBy) != 1 || targetSum.ReferencedBy[0].BoardID != meta.ID {
		t.Fatalf("expected 2 backlinks from meta board, got %+v", *targetSum)
	}

	// 2. GetBoardRelations on meta resolves live board portal & nested card portal (including dynamic path)
	relMeta, err := store.GetBoardRelations(meta.ID)
	if err != nil || relMeta == nil {
		t.Fatalf("GetBoardRelations(meta): %v", err)
	}
	bp := relMeta.PortalTargets[target.ID]
	if bp.Status != "live" || bp.BoardName != "支付重构" || bp.DoneCount != 1 || bp.WaitingCount != 1 {
		t.Fatalf("unexpected board portal state: %+v", bp)
	}
	cp := relMeta.PortalTargets[target.ID+":n-sub-block"]
	if cp.Status != "live" || cp.CardTitle != "接口阻塞" || len(cp.CardPath) != 1 || cp.CardPath[0] != "n-parent" || cp.CardFlow != "waiting" {
		t.Fatalf("unexpected card portal state: %+v", cp)
	}

	// 3. GetBoardRelations on target returns 2 incoming backlinks from meta
	relTarget, err := store.GetBoardRelations(target.ID)
	if err != nil || relTarget == nil || len(relTarget.Backlinks) != 2 {
		t.Fatalf("expected 2 backlinks on target, got %+v err=%v", relTarget, err)
	}

	// 4. Deleting target board moves it to trash -> meta portal transitions to "trashed" with restorable trashId
	if err := store.DeleteBoard(target.ID); err != nil {
		t.Fatalf("DeleteBoard(target): %v", err)
	}
	relAfterDelete, err := store.GetBoardRelations(meta.ID)
	if err != nil || relAfterDelete == nil {
		t.Fatalf("GetBoardRelations after delete: %v", err)
	}
	trashedState := relAfterDelete.PortalTargets[target.ID]
	if trashedState.Status != "trashed" || trashedState.TrashID == "" {
		t.Fatalf("expected trashed state with trashId, got %+v", trashedState)
	}

	// 5. Restoring from trash automatically heals meta portals back to "live"
	if _, err := store.RestoreTrashBoard(trashedState.TrashID); err != nil {
		t.Fatalf("RestoreTrashBoard: %v", err)
	}
	relAfterRestore, err := store.GetBoardRelations(meta.ID)
	if err != nil || relAfterRestore == nil {
		t.Fatalf("GetBoardRelations after restore: %v", err)
	}
	if relAfterRestore.PortalTargets[target.ID].Status != "live" {
		t.Fatalf("expected healed live status after restore, got %+v", relAfterRestore.PortalTargets[target.ID])
	}
}

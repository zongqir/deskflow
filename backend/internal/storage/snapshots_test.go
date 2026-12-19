package storage

import (
	"fmt"
	"testing"
	"time"

	"github.com/zongqir/deskflow/backend/internal/model"
)

func TestSnapshotsAutoCapturePruneAndReversibleRestore(t *testing.T) {
	store := New(t.TempDir())
	store.SetSnapshotInterval(time.Millisecond)

	b, err := store.CreateBoard("时间机验证盘")
	if err != nil {
		t.Fatalf("CreateBoard: %v", err)
	}

	// Save v2 with 1 card -> captures rev 1 snapshot
	rev1 := b.Rev
	root1 := model.CanvasLayer{
		Nodes: []model.CardNode{
			{ID: "n1", Title: "初始卡片", HTML: "<p>初始卡片</p>", Flow: "none", Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}}},
		},
		Edges: []model.EdgeItem{},
	}
	b2, err := store.SaveBoard(b.ID, model.SaveBoardPayload{ExpectedRev: &rev1, Root: &root1})
	if err != nil {
		t.Fatalf("SaveBoard v2: %v", err)
	}

	time.Sleep(3 * time.Millisecond)

	// Force-overwrite save v3 with 2 cards -> captures force_overwrite snapshot of v2 (1 card)
	root2 := model.CanvasLayer{
		Nodes: []model.CardNode{
			{ID: "n1", Title: "初始卡片", HTML: "<p>初始卡片</p>", Flow: "none", Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}}},
			{ID: "n2", Title: "新增卡片", HTML: "<p>新增卡片</p>", Flow: "none", Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}}},
		},
		Edges: []model.EdgeItem{},
	}
	b3, err := store.SaveBoard(b.ID, model.SaveBoardPayload{Root: &root2})
	if err != nil {
		t.Fatalf("SaveBoard force v3: %v", err)
	}
	if b3.Rev != 3 || len(b3.Root.Nodes) != 2 {
		t.Fatalf("expected rev=3 with 2 nodes, got rev=%d nodes=%d", b3.Rev, len(b3.Root.Nodes))
	}

	snaps, err := store.ListBoardSnapshots(b.ID)
	if err != nil {
		t.Fatalf("ListBoardSnapshots: %v", err)
	}
	if len(snaps) < 2 {
		t.Fatalf("expected >=2 snapshots, got %+v", snaps)
	}
	if snaps[0].Reason != "force_overwrite" || snaps[0].Rev != b2.Rev || snaps[0].CardCount != 1 {
		t.Fatalf("expected newest snapshot to be force_overwrite rev=%d with 1 card, got %+v", b2.Rev, snaps[0])
	}

	// Restore back to v2 (1 card) -> must bump rev to 4 and record pre_restore snapshot of v3!
	restored, err := store.RestoreBoardSnapshot(b.ID, snaps[0].ID)
	if err != nil {
		t.Fatalf("RestoreBoardSnapshot: %v", err)
	}
	if restored.Rev != 4 || len(restored.Root.Nodes) != 1 || restored.Root.Nodes[0].ID != "n1" {
		t.Fatalf("unexpected restored board: rev=%d nodes=%d", restored.Rev, len(restored.Root.Nodes))
	}
	afterSnaps, err := store.ListBoardSnapshots(b.ID)
	if err != nil {
		t.Fatalf("ListBoardSnapshots after restore: %v", err)
	}
	if afterSnaps[0].Reason != "pre_restore" || afterSnaps[0].CardCount != 2 {
		t.Fatalf("expected pre_restore safety snapshot with 2 cards, got %+v", afterSnaps[0])
	}

	// Verify retention cap <= maxSnapshotsPerBoard
	curRev := restored.Rev
	for i := 0; i < 20; i++ {
		time.Sleep(2 * time.Millisecond)
		r := model.CanvasLayer{
			Nodes: []model.CardNode{
				{ID: fmt.Sprintf("k%d", i), Title: "bulk", HTML: "<p>bulk</p>", Flow: "none", Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}}},
			},
			Edges: []model.EdgeItem{},
		}
		saved, err := store.SaveBoard(b.ID, model.SaveBoardPayload{ExpectedRev: &curRev, Root: &r})
		if err != nil {
			t.Fatalf("bulk SaveBoard %d: %v", i, err)
		}
		curRev = saved.Rev
	}
	capped, err := store.ListBoardSnapshots(b.ID)
	if err != nil {
		t.Fatalf("ListBoardSnapshots capped: %v", err)
	}
	if len(capped) > maxSnapshotsPerBoard {
		t.Fatalf("expected snapshots capped at %d, got %d", maxSnapshotsPerBoard, len(capped))
	}
}

func TestTrashListAndRestorePreservesContentAndSources(t *testing.T) {
	store := New(t.TempDir())
	b, err := store.CreateBoard("待回收盘面")
	if err != nil {
		t.Fatalf("CreateBoard: %v", err)
	}
	rev := b.Rev
	root := model.CanvasLayer{
		Nodes: []model.CardNode{
			{ID: "t1", Title: "重要卡片", HTML: "<p>重要卡片</p>", Flow: "none", Children: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}}},
		},
		Edges: []model.EdgeItem{},
	}
	if _, err := store.SaveBoard(b.ID, model.SaveBoardPayload{ExpectedRev: &rev, Root: &root}); err != nil {
		t.Fatalf("SaveBoard: %v", err)
	}
	if _, _, err := store.AddBoardSource(b.ID, CreateBoardSourceInput{
		Mode: "board", Title: "来源记录", Content: "原始内容",
	}); err != nil {
		t.Fatalf("AddBoardSource: %v", err)
	}

	if err := store.DeleteBoard(b.ID); err != nil {
		t.Fatalf("DeleteBoard: %v", err)
	}

	trash, err := store.ListTrashBoards()
	if err != nil {
		t.Fatalf("ListTrashBoards: %v", err)
	}
	if len(trash) != 1 || trash[0].BoardID != b.ID || trash[0].Name != "待回收盘面" || trash[0].CardCount != 1 {
		t.Fatalf("unexpected trash list: %+v", trash)
	}

	restored, err := store.RestoreTrashBoard(trash[0].TrashID)
	if err != nil {
		t.Fatalf("RestoreTrashBoard: %v", err)
	}
	if restored.ID != b.ID || len(restored.Root.Nodes) != 1 || restored.Root.Nodes[0].Title != "重要卡片" {
		t.Fatalf("unexpected restored trash board: %+v", restored)
	}
	sources, err := store.ListBoardSources(restored.ID)
	if err != nil || len(sources) != 1 || sources[0].Title != "来源记录" {
		t.Fatalf("expected companion sources restored, got %+v err=%v", sources, err)
	}
	trashAfter, err := store.ListTrashBoards()
	if err != nil || len(trashAfter) != 0 {
		t.Fatalf("expected trash empty after restore, got %+v err=%v", trashAfter, err)
	}
}

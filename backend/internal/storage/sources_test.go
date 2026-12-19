package storage

import (
	"os"
	"testing"
)

func TestBoardSourcesLifecycleAndDeleteCleanup(t *testing.T) {
	st := New(t.TempDir())
	board, err := st.CreateBoard("测试原文溯源")
	if err != nil {
		t.Fatalf("create board: %v", err)
	}

	list, err := st.ListBoardSources(board.ID)
	if err != nil {
		t.Fatalf("list empty sources: %v", err)
	}
	if len(list) != 0 {
		t.Fatalf("expected empty sources, got %d", len(list))
	}

	rec1, after1, err := st.AddBoardSource(board.ID, CreateBoardSourceInput{
		Mode:    "board",
		Title:   "初次建盘",
		Content: "第一份长背景材料",
		Model:   "gemini-3-flash-preview",
	})
	if err != nil || rec1.ID == "" || len(after1) != 1 {
		t.Fatalf("add source 1 failed: rec=%+v len=%d err=%v", rec1, len(after1), err)
	}

	// Consecutive duplicate should deduplicate cleanly
	recDup, afterDup, err := st.AddBoardSource(board.ID, CreateBoardSourceInput{
		Mode:    "board",
		Title:   "初次建盘",
		Content: "第一份长背景材料",
	})
	if err != nil || recDup.ID != rec1.ID || len(afterDup) != 1 {
		t.Fatalf("expected consecutive duplicate to return existing record, got len=%d err=%v", len(afterDup), err)
	}

	rec2, after2, err := st.AddBoardSource(board.ID, CreateBoardSourceInput{
		Mode:    "patch_layer",
		Title:   "增量补充",
		Content: "第二份新需求补充",
		Summary: "融入 +2 卡",
	})
	if err != nil || len(after2) != 2 || after2[0].ID != rec2.ID {
		t.Fatalf("expected newest source first, got len=%d err=%v", len(after2), err)
	}

	afterDel, err := st.DeleteBoardSource(board.ID, rec1.ID)
	if err != nil || len(afterDel) != 1 || afterDel[0].ID != rec2.ID {
		t.Fatalf("delete source failed: len=%d err=%v", len(afterDel), err)
	}

	if _, err := os.Stat(st.boardSourcesPath(board.ID)); err != nil {
		t.Fatalf("expected sources file to exist before board delete: %v", err)
	}
	if err := st.DeleteBoard(board.ID); err != nil {
		t.Fatalf("delete board: %v", err)
	}
	if _, err := os.Stat(st.boardSourcesPath(board.ID)); !os.IsNotExist(err) {
		t.Fatalf("expected sources file removed on DeleteBoard, got err=%v", err)
	}
}

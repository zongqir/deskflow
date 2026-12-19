package storage

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/zongqir/deskflow/backend/internal/aiplan"
	"github.com/zongqir/deskflow/backend/internal/model"
)

func TestSaveBoardZombieExpectedRevAndNameLimit(t *testing.T) {
	st := New(t.TempDir())
	_, err := st.SaveBoard("missing-board-id", model.SaveBoardPayload{ExpectedRev: intPtr(1)})
	var notFound *NotFoundError
	if !errors.As(err, &notFound) {
		t.Fatalf("expected NotFoundError when expectedRev set for missing board, got %v", err)
	}
	tooLong := strings.Repeat("字", 161)
	_, err = st.SaveBoard("new-board-long", model.SaveBoardPayload{Name: &tooLong})
	var valErr *ValidationError
	if !errors.As(err, &valErr) {
		t.Fatalf("expected ValidationError for name > 160 runes, got %v", err)
	}
}

func TestCacheLRUCapAndCorruptNegativeCache(t *testing.T) {
	st := New(t.TempDir())
	for i := 0; i < maxCachedBoards+12; i++ {
		id := fmt.Sprintf("board-lru-%03d", i)
		if _, err := st.SaveBoard(id, model.SaveBoardPayload{Name: strPtr(id)}); err != nil {
			t.Fatalf("save %s failed: %v", id, err)
		}
	}
	if got := st.CachedBoardCount(); got > maxCachedBoards {
		t.Fatalf("expected cache bounded at %d, got %d", maxCachedBoards, got)
	}
	corruptID := "board-corrupt-1"
	corruptPath := st.boardJSONPath(corruptID)
	if err := os.WriteFile(corruptPath, []byte("{bad-json"), 0o600); err != nil {
		t.Fatalf("write corrupt file: %v", err)
	}
	if _, err := st.GetBoard(corruptID); err == nil {
		t.Fatal("expected error for corrupt board")
	}
	// Second read hits negative cache under RLock without failing open
	if _, err := st.GetBoard(corruptID); err == nil {
		t.Fatal("expected cached corrupt error on second read")
	}
}

func TestDeadlineDeltaDSTSpringForward(t *testing.T) {
	ny, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Skip("tzdata America/New_York unavailable")
	}
	now := time.Date(2026, 3, 8, 12, 0, 0, 0, ny) // 23-hour DST spring-forward day
	diff, ok := deadlineDiffDays("2026-03-09", now)
	if !ok || diff != 1 {
		t.Fatalf("expected diff=1 across DST spring-forward, got diff=%d ok=%v", diff, ok)
	}
	urgent, overdue := deadlineUrgency("2026-03-09", now)
	if !urgent || overdue {
		t.Fatalf("expected tomorrow across DST to be urgent && !overdue, got urgent=%v overdue=%v", urgent, overdue)
	}
}

func TestTransferCardsDepthAndValidation(t *testing.T) {
	st := New(t.TempDir())
	src, err := st.CreateBoard("src")
	if err != nil {
		t.Fatalf("create src: %v", err)
	}
	dst, err := st.CreateBoard("dst")
	if err != nil {
		t.Fatalf("create dst: %v", err)
	}
	deepPath := make([]string, model.MaxLayerDepth+1)
	for i := range deepPath {
		deepPath[i] = "seg"
	}
	_, err = st.TransferCards(src.ID, deepPath, []string{"n1"}, dst.ID, nil)
	var valErr *ValidationError
	if !errors.As(err, &valErr) {
		t.Fatalf("expected ValidationError for excessive transfer path depth, got %v", err)
	}
}

func TestPatchBoardOpsSingleAxisOrbFramePortalDashedAndStage(t *testing.T) {
	st := New(t.TempDir())
	b, err := st.CreateBoardFromLayer("ops-test", model.CanvasLayer{
		Nodes: []model.CardNode{
			{ID: "p", HTML: "<p>P</p>", Title: "P", Flow: "none", X: 0, Y: 0},
			{ID: "m", HTML: "<p>M</p>", Title: "M", Flow: "none", X: 200, Y: 0},
			{ID: "c", HTML: "<p>C</p>", Title: "C", Flow: "none", X: 400, Y: 0},
		},
		Edges: []model.EdgeItem{
			{ID: "e1", From: "p", To: "m"},
			{ID: "e2", From: "m", To: "c", Dashed: true},
		},
		Frames: []model.StageFrame{
			{ID: "f1", Title: "Outer", X: 0, Y: 0, W: 300, H: 200},
		},
	}, true)
	if err != nil {
		t.Fatalf("create board: %v", err)
	}

	pinned := true
	parent := "f1"
	fid := "f1"
	updated, _, err := st.PatchBoardOps(b.ID, intPtr(1), []PatchOp{
		{Op: "update_node", NodeID: "p", Orb: strPtr("active")},
		{Op: "update_node", NodeID: "p", Orb: strPtr("core")},
		{Op: "update_node", NodeID: "p", FrameID: &fid, Portal: &aiplan.PlanPortal{BoardID: b.ID, FallbackTitle: "Self"}},
		{Op: "upsert_stage", Stage: &PatchStageInput{ID: "f2", Title: "Inner", Tint: "sky", Pinned: &pinned, Parent: &parent, Rect: aiplan.Rect{X: 10, Y: 10, W: 120, H: 80}}},
		{Op: "delete_node", NodeID: "m"},
	})
	if err != nil {
		t.Fatalf("patch failed: %v", err)
	}
	var nodeP model.CardNode
	for _, n := range updated.Root.Nodes {
		if n.ID == "p" {
			nodeP = n
		}
	}
	if nodeP.Weight != 1 || nodeP.Flow != "active" || nodeP.FrameID != "f1" || nodeP.Portal == nil {
		t.Fatalf("single-axis orb/frame/portal not preserved: %+v", nodeP)
	}
	// Dashed edge m-.->c must NOT be spliced into p->c when deleting m
	for _, e := range updated.Root.Edges {
		if e.From == "p" && e.To == "c" {
			t.Fatalf("dashed edge should not have been spliced: %+v", updated.Root.Edges)
		}
	}
	if len(updated.Root.Frames) != 2 || !updated.Root.Frames[1].Pinned || updated.Root.Frames[1].ParentFrameID != "f1" {
		t.Fatalf("stage pinned/parent alias not saved: %+v", updated.Root.Frames)
	}
	// Reject NaN stage rect and depth > 2 parent
	if _, _, err := st.PatchBoardOps(b.ID, nil, []PatchOp{
		{Op: "upsert_stage", Stage: &PatchStageInput{Title: "Bad", Rect: aiplan.Rect{X: math.NaN(), Y: 0, W: 100, H: 100}}},
	}); err == nil {
		t.Fatal("expected NaN rect rejected")
	}
	deepParent := "f2"
	if _, _, err := st.PatchBoardOps(b.ID, nil, []PatchOp{
		{Op: "upsert_stage", Stage: &PatchStageInput{ID: "f3", Title: "TooDeep", Parent: &deepParent, Rect: aiplan.Rect{X: 0, Y: 0, W: 100, H: 100}}},
	}); err == nil {
		t.Fatal("expected depth > 2 stage rejected")
	}
	// Reject long edge ID
	longID := strings.Repeat("e", 130)
	if _, _, err := st.PatchBoardOps(b.ID, nil, []PatchOp{
		{Op: "upsert_edge", Edge: &PatchEdgeInput{ID: longID, From: "p", To: "c"}},
	}); err == nil {
		t.Fatal("expected >128 char edge ID rejected")
	}
}

func TestImportWorkspaceZipPortalRemapBacklinksAndReorder(t *testing.T) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	b1 := model.Board{
		ID: "orig-a",
		Name: "A",
		SchemaVersion: 2,
		Root: model.CanvasLayer{
			Nodes: []model.CardNode{
				{ID: "n1", HTML: "<p>link</p>", Title: "Link", Portal: &model.CardPortalRef{BoardID: "orig-b", FallbackTitle: "B"}},
			},
			Edges: []model.EdgeItem{},
		},
	}
	b2 := model.Board{
		ID: "orig-b",
		Name: "B",
		SchemaVersion: 2,
		Root: model.CanvasLayer{Nodes: []model.CardNode{}, Edges: []model.EdgeItem{}},
	}
	writeEntry := func(name string, val any) {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatalf("zip create %s: %v", name, err)
		}
		raw, _ := json.Marshal(val)
		_, _ = w.Write(raw)
	}
	writeEntry("manifest.json", workspaceZipManifest{Order: []string{"orig-a", "orig-b"}})
	writeEntry("boards/orig-a.json", b1)
	writeEntry("boards/orig-b.json", b2)
	_ = zw.Close()

	st := New(t.TempDir())
	res, err := st.ImportWorkspaceZipForLocale(buf.Bytes(), "en")
	if err != nil {
		t.Fatalf("import zip failed: %v", err)
	}
	if res.ImportedCount != 2 {
		t.Fatalf("expected 2 imported boards, got %d", res.ImportedCount)
	}
	if res.ActiveBoard.Root.Nodes[0].Portal == nil || res.ActiveBoard.Root.Nodes[0].Portal.BoardID == "orig-b" {
		t.Fatalf("expected portal boardId remapped, got %+v", res.ActiveBoard.Root.Nodes[0].Portal)
	}
	targetID := res.ActiveBoard.Root.Nodes[0].Portal.BoardID
	foundBacklink := false
	for _, sm := range res.Boards {
		if sm.ID == targetID && sm.BacklinkCount == 1 {
			foundBacklink = true
		}
	}
	if !foundBacklink {
		t.Fatalf("expected imported summary backlinks populated: %+v", res.Boards)
	}
	reordered, err := st.ReorderBoards([]string{targetID, res.ActiveBoard.ID})
	if err != nil {
		t.Fatalf("reorder failed: %v", err)
	}
	if reordered[0].ID != targetID || reordered[0].BacklinkCount != 1 {
		t.Fatalf("expected ReorderBoards to preserve backlinks, got %+v", reordered[0])
	}
	// ListBoardSnapshots caching sanity
	snaps1, err := st.ListBoardSnapshots(res.ActiveBoard.ID)
	if err != nil {
		t.Fatalf("list snapshots 1: %v", err)
	}
	snaps2, err := st.ListBoardSnapshots(res.ActiveBoard.ID)
	if err != nil || len(snaps1) != len(snaps2) {
		t.Fatalf("list snapshots 2 mismatch: %v", err)
	}
}

func FuzzImportWorkspaceZip(f *testing.F) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, _ := zw.Create("boards/demo.json")
	_, _ = w.Write([]byte(`{"id":"demo","name":"Demo","schemaVersion":2,"root":{"nodes":[],"edges":[]}}`))
	_ = zw.Close()
	f.Add(buf.Bytes())
	f.Add([]byte("not a zip"))
	f.Add([]byte{})
	f.Fuzz(func(t *testing.T, data []byte) {
		st := New(t.TempDir())
		_, _ = st.ImportWorkspaceZipForLocale(data, "en")
	})
}

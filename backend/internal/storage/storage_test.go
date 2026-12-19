package storage

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/zongqir/deskflow/backend/internal/auth"
	"github.com/zongqir/deskflow/backend/internal/model"
)

func TestCorruptBoardIsNeverSilentlyOverwrittenAndBlastRadiusIsolated(t *testing.T) {
	st := New(t.TempDir())
	healthy, err := st.CreateBoard("健康盘面")
	if err != nil {
		t.Fatalf("create healthy board: %v", err)
	}
	victim, err := st.CreateBoard("将被破坏的盘面")
	if err != nil {
		t.Fatalf("create victim board: %v", err)
	}

	// Corrupt victim JSON on disk
	corruptRaw := []byte(`{"id":"` + victim.ID + `", "broken": `)
	victimPath := st.boardJSONPath(victim.ID)
	if err := os.WriteFile(victimPath, corruptRaw, 0o644); err != nil {
		t.Fatalf("write corrupt board: %v", err)
	}

	// 1. GetBoard MUST return CorruptDataError (never silent nil/404)
	got, err := st.GetBoard(victim.ID)
	var corruptErr *CorruptDataError
	if err == nil || !errors.As(err, &corruptErr) || got != nil {
		t.Fatalf("expected CorruptDataError on GetBoard, got board=%v err=%v", got, err)
	}

	// 2. SaveBoard MUST refuse to overwrite corrupted file with rev=1
	newName := "试图覆盖"
	_, err = st.SaveBoard(victim.ID, model.SaveBoardPayload{Name: &newName})
	if err == nil || !errors.As(err, &corruptErr) {
		t.Fatalf("expected CorruptDataError on SaveBoard, got err=%v", err)
	}
	diskAfter, _ := os.ReadFile(victimPath)
	if string(diskAfter) != string(corruptRaw) {
		t.Fatalf("corrupt board file was modified/overwritten on disk!")
	}

	// 3. ListBoards isolates blast radius and still returns healthy boards
	_, summaries, err := st.ListBoards()
	if err != nil {
		t.Fatalf("ListBoards should isolate single corrupt board, got err=%v", err)
	}
	foundHealthy := false
	for _, sm := range summaries {
		if sm.ID == healthy.ID {
			foundHealthy = true
		}
		if sm.ID == victim.ID {
			t.Fatalf("corrupt board should not appear in healthy summaries")
		}
	}
	if !foundHealthy {
		t.Fatalf("healthy board missing from ListBoards after sibling corruption")
	}
}

func TestCorruptIndexSourcesAndTokensRefuseOverwrite(t *testing.T) {
	rootDir := t.TempDir()
	st := New(rootDir)
	board, err := st.CreateBoard("测试盘")
	if err != nil {
		t.Fatalf("create board: %v", err)
	}

	// Add valid sources -> .sources.json MUST NOT pollute ListBoards or cause false errors
	if _, _, err := st.AddBoardSource(board.ID, CreateBoardSourceInput{
		Mode:    "board",
		Title:   "背景材料",
		Content: "原始需求说明",
	}); err != nil {
		t.Fatalf("add source: %v", err)
	}
	_, listed, err := st.ListBoards()
	if err != nil {
		t.Fatalf("ListBoards failed with .sources.json present: %v", err)
	}
	for _, sm := range listed {
		if sm.ID == board.ID+".sources" {
			t.Fatalf(".sources.json leaked into board listing: %+v", sm)
		}
	}

	// Corrupt sources.json -> AddBoardSource refuses to overwrite
	srcPath := st.boardSourcesPath(board.ID)
	badSrc := []byte(`[{"id":"broken`)
	_ = os.WriteFile(srcPath, badSrc, 0o644)
	var corruptErr *CorruptDataError
	if _, _, err := st.AddBoardSource(board.ID, CreateBoardSourceInput{Content: "新材料"}); !errors.As(err, &corruptErr) {
		t.Fatalf("expected CorruptDataError on corrupt sources.json, got %v", err)
	}
	if raw, _ := os.ReadFile(srcPath); string(raw) != string(badSrc) {
		t.Fatalf("corrupt sources.json was overwritten!")
	}

	// Corrupt index.json -> CreateBoard refuses to overwrite
	badIdx := []byte(`{corrupt-index`)
	_ = os.WriteFile(st.indexPath, badIdx, 0o644)
	if _, err := st.CreateBoard("新盘"); !errors.As(err, &corruptErr) {
		t.Fatalf("expected CorruptDataError on corrupt index.json, got %v", err)
	}
	if raw, _ := os.ReadFile(st.indexPath); string(raw) != string(badIdx) {
		t.Fatalf("corrupt index.json was overwritten!")
	}

	// Corrupt tokens.json -> CreateForUser refuses to overwrite
	ts := NewTokenStore(rootDir)
	tokPath := ts.userTokensPath("alice")
	_ = os.MkdirAll(filepath.Dir(tokPath), 0o700)
	badTok := []byte(`{"tokens":[broken`)
	_ = os.WriteFile(tokPath, badTok, 0o600)
	if _, _, err := ts.CreateForUser("alice", "cli"); !errors.As(err, &corruptErr) {
		t.Fatalf("expected CorruptDataError on corrupt tokens.json, got %v", err)
	}
	if raw, _ := os.ReadFile(tokPath); string(raw) != string(badTok) {
		t.Fatalf("corrupt tokens.json was overwritten!")
	}
}

func TestToggleNodeDoneIdempotentAndOptimisticLock(t *testing.T) {
	st := New(t.TempDir())
	board, err := st.CreateBoardFromLayer("幂等打卡盘", model.CanvasLayer{
		Nodes: []model.CardNode{
			{ID: "n1", HTML: "<p>任务一</p>", Title: "任务一", Flow: "active", Done: false},
		},
		Edges: []model.EdgeItem{},
	}, true)
	if err != nil {
		t.Fatalf("create: %v", err)
	}

	// Explicit done=true with matching expectedRev=1
	doneTrue := true
	rev1 := 1
	updated, done, err := st.ToggleNodeDoneAtPath(board.ID, nil, "n1", &doneTrue, &rev1)
	if err != nil || updated == nil || !done || updated.Rev != 2 {
		t.Fatalf("first idempotent set failed: done=%v rev=%v err=%v", done, updated, err)
	}

	// Stale expectedRev=1 -> ConflictError
	_, _, err = st.ToggleNodeDoneAtPath(board.ID, nil, "n1", &doneTrue, &rev1)
	var conflictErr *ConflictError
	if !errors.As(err, &conflictErr) {
		t.Fatalf("expected ConflictError on stale quick-done rev, got %v", err)
	}

	// Repeating explicit done=true with rev=2 stays true (idempotent, not flipped back to false)
	rev2 := 2
	updated2, done2, err := st.ToggleNodeDoneAtPath(board.ID, nil, "n1", &doneTrue, &rev2)
	if err != nil || updated2 == nil || !done2 {
		t.Fatalf("idempotent repeat should remain done=true, got done=%v err=%v", done2, err)
	}
}

func TestTokenStoreVerifyBearerConcurrentRLock(t *testing.T) {
	ts := NewTokenStore(t.TempDir())
	meta, rawTok, err := ts.CreateForUser("alice", "cli-test")
	if err != nil {
		t.Fatalf("CreateForUser: %v", err)
	}
	cfg := auth.Config{
		Enabled: true,
		Secret:  "0123456789abcdef0123456789abcdef",
		Users:   []auth.AuthUser{{ID: "alice", Label: "Alice"}},
	}
	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 20; j++ {
				sess := ts.VerifyBearer(cfg, "Bearer "+rawTok)
				if sess == nil || sess.ID != "alice" {
					t.Errorf("VerifyBearer failed: %+v", sess)
				}
				if _, err := ts.ListForUser(cfg, "alice"); err != nil {
					t.Errorf("ListForUser failed: %v", err)
				}
			}
		}()
	}
	wg.Wait()
	list, err := ts.ListForUser(cfg, "alice")
	if err != nil || len(list) != 1 || list[0].ID != meta.ID || list[0].LastUsedAt == "" {
		t.Fatalf("unexpected token metadata after concurrent verify: %+v err=%v", list, err)
	}
}

func TestBoardFilePermissionsAndTokenLastUsedPersistence(t *testing.T) {
	dir := t.TempDir()
	st := New(dir)
	b, err := st.CreateBoard("隐私盘")
	if err != nil {
		t.Fatalf("create board: %v", err)
	}
	for _, p := range []string{st.boardsDir, st.boardJSONPath(b.ID), st.boardMDPath(b.ID), st.indexPath} {
		info, err := os.Stat(p)
		if err != nil {
			t.Fatalf("stat %s: %v", p, err)
		}
		if info.Mode().Perm()&0o077 != 0 {
			t.Fatalf("expected private perms (no group/other access) on %s, got %04o", p, info.Mode().Perm())
		}
	}

	ts := NewTokenStore(dir)
	meta, rawTok, err := ts.CreateForUser("alice", "persist-test")
	if err != nil {
		t.Fatalf("CreateForUser: %v", err)
	}
	cfg := auth.Config{
		Enabled: true,
		Secret:  "0123456789abcdef0123456789abcdef",
		Users:   []auth.AuthUser{{ID: "alice", Label: "Alice"}},
	}
	if sess := ts.VerifyBearer(cfg, "Bearer "+rawTok); sess == nil {
		t.Fatal("VerifyBearer failed")
	}
	ts.FlushLastUsed()

	reloaded := NewTokenStore(dir)
	list, err := reloaded.ListForUser(cfg, "alice")
	if err != nil || len(list) != 1 || list[0].ID != meta.ID || list[0].LastUsedAt == "" {
		t.Fatalf("LastUsedAt did not survive TokenStore reload: %+v err=%v", list, err)
	}
}

func TestMultiWordSearchAndAnchoredSnippet(t *testing.T) {
	longBody := "<p>支付架构评审</p><p>第一段背景说明不包含任何目标词汇，仅用于拉长卡片前面的铺垫内容，确保前两行不包含真正要找的关键词。</p><p>第二段讨论核心方案：网关层接入滑动窗口限流策略与熔断兜底机制，保障高峰期稳定性。</p>"
	boards := []model.Board{
		{
			ID:   "b-pay",
			Name: "Q4 支付稳定性",
			Root: model.CanvasLayer{
				Nodes: []model.CardNode{
					{
						ID:     "n-1",
						Title:  "支付架构评审",
						HTML:   longBody,
						Weight: 1,
						Flow:   "active",
					},
					{
						ID:    "n-2",
						Title: "支付监控面板",
						HTML:  "<p>支付监控面板</p><p>查看延迟与报错率</p>",
					},
				},
			},
		},
	}

	_, hits := RunSearchAndTriage(boards, "支付 限流", time.Now())
	if len(hits) != 1 || hits[0].NodeID != "n-1" {
		t.Fatalf("expected multi-word AND hit only n-1, got %+v", hits)
	}
	if !strings.Contains(hits[0].Snippet, "限流") {
		t.Fatalf("expected anchored snippet to contain matched token '限流', got %q", hits[0].Snippet)
	}

	// Cross-field AND: board name + body token
	_, crossHits := RunSearchAndTriage(boards, "Q4 熔断", time.Now())
	if len(crossHits) != 1 || crossHits[0].NodeID != "n-1" {
		t.Fatalf("expected cross-field board+body AND hit n-1, got %+v", crossHits)
	}

	// Missing one token -> zero hits
	_, miss := RunSearchAndTriage(boards, "支付 不存在的词", time.Now())
	if len(miss) != 0 {
		t.Fatalf("expected 0 hits when one token is missing, got %+v", miss)
	}

	// Root-level search & triage hits must serialize non-nil JSON arrays for path/trail (never null)
	_, triageHits := RunSearchAndTriage(boards, "", time.Now())
	for _, sample := range [][]model.SearchHit{hits, triageHits} {
		raw, err := json.Marshal(sample)
		if err != nil {
			t.Fatalf("marshal hits: %v", err)
		}
		if strings.Contains(string(raw), `"path":null`) || strings.Contains(string(raw), `"trail":null`) {
			t.Fatalf("root search/triage hit must serialize empty arrays, got %s", string(raw))
		}
	}
}

func TestBoardStorageConcurrentRWMutexReadsAndWrites(t *testing.T) {
	st := New(t.TempDir())
	b, err := st.CreateBoard("并发盘")
	if err != nil {
		t.Fatalf("create board: %v", err)
	}
	var wg sync.WaitGroup
	for g := 0; g < 6; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 20; i++ {
				_, _, _ = st.ListBoards()
				_, _ = st.GetBoard(b.ID)
				_, _ = st.GetBoardMeta(b.ID)
				_, _, _ = st.SearchAndTriage("并发", time.Now())
				_, _ = st.ComputeWorkspaceTriage(time.Now())
			}
		}()
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; i < 15; i++ {
			name := "并发盘"
			root := model.CanvasLayer{
				Nodes: []model.CardNode{{ID: "n1", Title: "节点", HTML: "<p>并发内容</p>"}},
			}
			_, _ = st.SaveBoard(b.ID, model.SaveBoardPayload{Name: &name, Root: &root})
		}
	}()
	wg.Wait()
}

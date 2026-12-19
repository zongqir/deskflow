package aiplan

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/zongqir/deskflow/backend/internal/model"
)

func newBatch4JobManager(limit int) *JobManager {
	gen := NewLLMGenerator(LLMConfig{APIBase: "http://127.0.0.1:9", APIKey: "test-key", Model: "test-model"})
	return NewJobManager(gen, JobManagerConfig{DailyLimit: limit})
}

func TestJobManagerStartCloseRaceAndMidnightRefund(t *testing.T) {
	jm := newBatch4JobManager(5)
	day1 := time.Date(2026, 12, 19, 23, 59, 0, 0, time.UTC)
	curNow := day1
	var nowMu sync.Mutex
	jm.nowFn = func() time.Time {
		nowMu.Lock()
		defer nowMu.Unlock()
		return curNow
	}

	started := make(chan struct{}, 1)
	release := make(chan struct{})
	jm.generateFn = func(ctx context.Context, input GenerateInput) (*GeneratedResult, error) {
		select {
		case started <- struct{}{}:
		default:
		}
		select {
		case <-release:
			return nil, errors.New("boom")
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}

	snap, err := jm.Start("alice", GenerateInput{Mode: "board", Prompt: "rollover"})
	if err != nil {
		t.Fatalf("start failed: %v", err)
	}
	<-started
	nowMu.Lock()
	curNow = time.Date(2026, 12, 20, 0, 5, 0, 0, time.UTC)
	nowMu.Unlock()
	jm.mu.Lock()
	jm.usageByUser["alice"] = dailyUsage{Day: "2026-12-20", Count: 2}
	jm.mu.Unlock()
	close(release)
	jm.Cancel("alice", snap.ID)
	jm.mu.Lock()
	day2Count := jm.usageByUser["alice"].Count
	jm.mu.Unlock()
	if day2Count != 2 {
		t.Fatalf("stale day1 job must not refund day2 quota: got %d want 2", day2Count)
	}

	// Panic recovery must emit terminal error SSE callback without deadlocking
	jm2 := newBatch4JobManager(5)
	defer jm2.Close()
	progressCh := make(chan string, 4)
	jm2.SetOnProgress(func(userID, jobID, status, stage string) {
		progressCh <- status + ":" + stage
	})
	jm2.generateFn = func(ctx context.Context, input GenerateInput) (*GeneratedResult, error) {
		panic("unexpected boom")
	}
	if _, err := jm2.Start("bob", GenerateInput{Mode: "board", Prompt: "panic"}); err != nil {
		t.Fatalf("panic start failed: %v", err)
	}
	select {
	case ev := <-progressCh:
		if ev != "error:error" {
			t.Fatalf("expected error:error progress event, got %q", ev)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for panic terminal SSE event")
	}

	// Concurrent Start + Close race safety
	jm3 := newBatch4JobManager(10)
	jm3.generateFn = func(ctx context.Context, input GenerateInput) (*GeneratedResult, error) {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			_, _ = jm3.Start("user"+string(rune('a'+idx)), GenerateInput{Mode: "board", Prompt: "race"})
		}(i)
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		jm3.Close()
	}()
	wg.Wait()
	if _, err := jm3.Start("after", GenerateInput{Mode: "board", Prompt: "closed"}); !errors.Is(err, ErrAINotEnabled) {
		t.Fatalf("expected ErrAINotEnabled after Close, got %v", err)
	}
}

func TestValidateAndCompileCalendarDeadlineMDLimitAndDupStageID(t *testing.T) {
	if _, err := CompileNode(PlanNode{ID: "n1", MD: "ok", Deadline: "2026-02-31"}, Pos{}); err == nil {
		t.Fatal("expected invalid calendar date 2026-02-31 rejected")
	}
	longMD := strings.Repeat("a", 8001)
	if _, err := CompileNode(PlanNode{ID: "n2", MD: longMD}, Pos{}); err == nil {
		t.Fatal("expected md > 8000 runes rejected")
	}
	_, err := ValidateAndCompile(Plan{
		Name: "dup stage",
		Nodes: []PlanNode{
			{ID: "a", MD: "A"},
			{ID: "b", MD: "B"},
		},
		Stages: []PlanStage{
			{ID: "s1", Title: "One", Nodes: []string{"a"}},
			{ID: "s1", Title: "Two", Nodes: []string{"b"}},
		},
	})
	if err == nil || !strings.Contains(err.Error(), "duplicate stage id") {
		t.Fatalf("expected duplicate stage id error, got %v", err)
	}
}

func TestPlanEdgeShorthandArrowAndFullWidthColon(t *testing.T) {
	var e PlanEdge
	if err := json.Unmarshal([]byte(`"alpha --> beta：依赖"`), &e); err != nil {
		t.Fatalf("unmarshal failed: %v", err)
	}
	if e.From != "alpha" || e.To != "beta" || e.Label != "依赖" || e.Dashed {
		t.Fatalf("unexpected parsed edge: %+v", e)
	}
	var d PlanEdge
	if err := json.Unmarshal([]byte(`"x -.-> y : wait"`), &d); err != nil {
		t.Fatalf("unmarshal dashed failed: %v", err)
	}
	if d.From != "x" || d.To != "y" || d.Label != "wait" || !d.Dashed {
		t.Fatalf("unexpected dashed edge: %+v", d)
	}
}

func TestRemapLayerIDsWritesBackTakenIDs(t *testing.T) {
	taken := map[string]bool{"n1": true}
	layer1 := model.CanvasLayer{Nodes: []model.CardNode{{ID: "n1"}}}
	layer2 := model.CanvasLayer{Nodes: []model.CardNode{{ID: "n1"}}}
	RemapLayerIDs(&layer1, nil, taken, "psub")
	RemapLayerIDs(&layer2, nil, taken, "psub")
	if layer1.Nodes[0].ID == layer2.Nodes[0].ID {
		t.Fatalf("expected unique remapped IDs across calls, both got %q", layer1.Nodes[0].ID)
	}
	if !taken[layer1.Nodes[0].ID] || !taken[layer2.Nodes[0].ID] {
		t.Fatalf("expected taken map updated with minted IDs: %+v", taken)
	}
}

func TestValidateAndCompilePatchStageCycleAndDepth(t *testing.T) {
	ctx := LayerContext{
		Nodes:  []LayerNodeSummary{{ID: "n1", Title: "One"}},
		Frames: []LayerFrameSummary{{ID: "outer", Title: "Outer"}, {ID: "inner", Title: "Inner", ParentFrameID: "outer"}},
	}
	_, _, err := ValidateAndCompilePatch(RawLayerPatch{
		AddStages: []PlanStage{{ID: "deep", Title: "Too deep", Parent: "inner", Nodes: []string{"n1"}}},
	}, ctx, nil)
	if err == nil {
		t.Fatal("expected depth > 2 stage error")
	}
	_, _, err = ValidateAndCompilePatch(RawLayerPatch{
		AddStages: []PlanStage{
			{ID: "s1", Title: "S1", Parent: "s2", Nodes: []string{"n1"}},
			{ID: "s2", Title: "S2", Parent: "s1", Nodes: []string{"n1"}},
		},
	}, ctx, nil)
	if err == nil {
		t.Fatal("expected stage cycle error")
	}
}

func FuzzExtractJSONObject(f *testing.F) {
	seeds := []string{
		"",
		`{"name":"demo","nodes":[]}`,
		"```json\n{\"a\": \"{\\\"b\\\":1}\"}\n```",
		`prefix {"nested":{"arr":[1,2,3]}} suffix`,
		`{{{unbalanced`,
		`"string with } brace"`,
	}
	for _, s := range seeds {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, raw string) {
		out, err := extractJSONObject(raw)
		if err == nil {
			if !strings.HasPrefix(out, "{") || !strings.HasSuffix(out, "}") {
				t.Fatalf("extractJSONObject returned non-object %q", out)
			}
		}
	})
}

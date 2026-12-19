package aiplan

import (
	"context"
	"errors"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func newTestJobManager(limit int, fn func(context.Context, GenerateInput) (*GeneratedResult, error)) *JobManager {
	gen := NewLLMGenerator(LLMConfig{
		APIBase: "http://127.0.0.1:1/v1",
		APIKey:  "test-key",
		Model:   "test-model",
		Timeout: 5 * time.Second,
	})
	mgr := NewJobManager(gen, JobManagerConfig{DailyLimit: limit})
	mgr.generateFn = fn
	return mgr
}

func waitJobDone(t *testing.T, mgr *JobManager, userID, jobID string) *JobSnapshot {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		snap, ok := mgr.Get(userID, jobID)
		if ok && snap.Status != "pending" && snap.Status != "running" {
			return snap
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for job %s to finish", jobID)
	return nil
}

func TestJobManagerRefundsQuotaOnErrorCancelAndPanic(t *testing.T) {
	// 1. Upstream LLM error refunds quota
	mgrErr := newTestJobManager(3, func(ctx context.Context, in GenerateInput) (*GeneratedResult, error) {
		return nil, errors.New("upstream 500")
	})
	defer mgrErr.Close()

	snap, err := mgrErr.Start("alice", GenerateInput{Mode: "board", Prompt: "plan A"})
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	if snap.QuotaRemaining != 2 {
		t.Fatalf("expected 2 remaining while running, got %d", snap.QuotaRemaining)
	}
	finalSnap := waitJobDone(t, mgrErr, "alice", snap.ID)
	if finalSnap.Status != "error" || finalSnap.QuotaRemaining != 3 {
		t.Fatalf("expected error + refunded quota 3, got status=%s rem=%d", finalSnap.Status, finalSnap.QuotaRemaining)
	}

	// 2. Cancel refunds quota exactly once (no double refund when goroutine exits)
	started := make(chan struct{})
	release := make(chan struct{})
	mgrCancel := newTestJobManager(3, func(ctx context.Context, in GenerateInput) (*GeneratedResult, error) {
		close(started)
		select {
		case <-ctx.Done():
		case <-release:
		}
		return nil, ctx.Err()
	})
	defer mgrCancel.Close()

	// Consume 1 successful job first so remaining is 2 before the canceled job
	mgrCancel.usageByUser["alice"] = dailyUsage{Day: mgrCancel.dayKey(time.Now()), Count: 1}
	snapC, err := mgrCancel.Start("alice", GenerateInput{Mode: "board", Prompt: "plan B"})
	if err != nil {
		t.Fatalf("Start cancel job failed: %v", err)
	}
	<-started
	if !mgrCancel.Cancel("alice", snapC.ID) {
		t.Fatal("Cancel returned false")
	}
	close(release)
	mgrCancel.wg.Wait()
	st := mgrCancel.StatusForUser("alice")
	if st.Remaining != 2 {
		t.Fatalf("expected remaining=2 (exactly one refund, not double), got %d", st.Remaining)
	}

	// 3. Panic inside generator is recovered, releases active lock, and refunds quota
	var calls atomic.Int32
	mgrPanic := newTestJobManager(3, func(ctx context.Context, in GenerateInput) (*GeneratedResult, error) {
		if calls.Add(1) == 1 {
			panic("boom inside llm")
		}
		return &GeneratedResult{Model: "test-model"}, nil
	})
	defer mgrPanic.Close()

	snapP, err := mgrPanic.Start("alice", GenerateInput{Mode: "board", Prompt: "plan panic"})
	if err != nil {
		t.Fatalf("Start panic job failed: %v", err)
	}
	finalP := waitJobDone(t, mgrPanic, "alice", snapP.ID)
	if finalP.Status != "error" || finalP.QuotaRemaining != 3 {
		t.Fatalf("expected recovered error + refunded quota 3, got status=%s rem=%d", finalP.Status, finalP.QuotaRemaining)
	}
	// Active lock must have been released so a follow-up job succeeds immediately
	snapNext, err := mgrPanic.Start("alice", GenerateInput{Mode: "board", Prompt: "plan next"})
	if err != nil {
		t.Fatalf("follow-up Start after panic failed: %v", err)
	}
	finalNext := waitJobDone(t, mgrPanic, "alice", snapNext.ID)
	if finalNext.Status != "done" || finalNext.QuotaRemaining != 2 {
		t.Fatalf("expected follow-up done + remaining 2, got status=%s rem=%d", finalNext.Status, finalNext.QuotaRemaining)
	}
}

func TestJobManagerCloseDrainsInFlightJobs(t *testing.T) {
	started := make(chan struct{})
	var exited atomic.Bool
	mgr := newTestJobManager(5, func(ctx context.Context, in GenerateInput) (*GeneratedResult, error) {
		close(started)
		<-ctx.Done()
		time.Sleep(30 * time.Millisecond)
		exited.Store(true)
		return nil, ctx.Err()
	})
	if _, err := mgr.Start("alice", GenerateInput{Mode: "board", Prompt: "plan drain"}); err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	<-started
	mgr.Close()
	if !exited.Load() {
		t.Fatal("Close() returned before in-flight job goroutine exited")
	}
}

func TestJobManagerPersistedUsageAndStageCallbacks(t *testing.T) {
	usagePath := filepath.Join(t.TempDir(), ".ai-usage.json")
	gen := NewLLMGenerator(LLMConfig{
		APIBase: "http://127.0.0.1:1/v1",
		APIKey:  "test-key",
		Model:   "test-model",
		Timeout: 5 * time.Second,
	})
	mgr1 := NewJobManager(gen, JobManagerConfig{DailyLimit: 5, UsageFile: usagePath})
	mgr1.generateFn = func(ctx context.Context, in GenerateInput) (*GeneratedResult, error) {
		emitStage(ctx, "generating")
		emitStage(ctx, "compiling")
		return &GeneratedResult{Name: "OK", Model: "test-model"}, nil
	}
	var mu sync.Mutex
	var stages []string
	mgr1.SetOnProgress(func(userID, jobID, status, stage string) {
		mu.Lock()
		stages = append(stages, stage)
		mu.Unlock()
	})
	snap, err := mgr1.Start("alice", GenerateInput{Mode: "board", Prompt: "stage test"})
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	final := waitJobDone(t, mgr1, "alice", snap.ID)
	mgr1.Close()
	if final.Status != "done" || final.QuotaRemaining != 4 {
		t.Fatalf("expected done & rem=4, got status=%s rem=%d", final.Status, final.QuotaRemaining)
	}
	mu.Lock()
	gotStages := append([]string(nil), stages...)
	mu.Unlock()
	if len(gotStages) < 3 || gotStages[0] != "generating" || gotStages[1] != "compiling" || gotStages[len(gotStages)-1] != "done" {
		t.Fatalf("expected generating->compiling->done stages, got %+v", gotStages)
	}

	// Simulate server restart: new JobManager loads persisted usage file
	mgr2 := NewJobManager(gen, JobManagerConfig{DailyLimit: 5, UsageFile: usagePath})
	defer mgr2.Close()
	st := mgr2.StatusForUser("alice")
	if st.Remaining != 4 {
		t.Fatalf("expected persisted remaining=4 after restart, got %d", st.Remaining)
	}
}

func TestJobManagerPersistsUnclaimedDoneJobsAcrossRestart(t *testing.T) {
	jobsDir := filepath.Join(t.TempDir(), ".ai-jobs")
	gen := NewLLMGenerator(LLMConfig{
		APIBase: "http://127.0.0.1:1/v1",
		APIKey:  "test-key",
		Model:   "test-model",
		Timeout: 5 * time.Second,
	})
	mgr1 := NewJobManager(gen, JobManagerConfig{DailyLimit: 5, JobsDir: jobsDir})
	mgr1.generateFn = func(ctx context.Context, in GenerateInput) (*GeneratedResult, error) {
		return &GeneratedResult{Name: "重启可取回", Model: "test-model"}, nil
	}
	snap, err := mgr1.Start("alice", GenerateInput{Mode: "board", Prompt: "persist job"})
	if err != nil {
		t.Fatalf("Start failed: %v", err)
	}
	waitJobDone(t, mgr1, "alice", snap.ID)
	mgr1.Close()

	mgr2 := NewJobManager(gen, JobManagerConfig{DailyLimit: 5, JobsDir: jobsDir})
	st := mgr2.StatusForUser("alice")
	if len(st.PendingJobs) != 1 || st.PendingJobs[0].ID != snap.ID {
		t.Fatalf("expected unclaimed done job recovered on restart, got %+v", st.PendingJobs)
	}
	got, ok := mgr2.Get("alice", snap.ID)
	if !ok || got.Result == nil || got.Result.Name != "重启可取回" {
		t.Fatalf("expected full result recovered, got ok=%v job=%+v", ok, got)
	}
	if !mgr2.Ack("alice", snap.ID) {
		t.Fatal("Ack returned false")
	}
	mgr2.Close()

	mgr3 := NewJobManager(gen, JobManagerConfig{DailyLimit: 5, JobsDir: jobsDir})
	defer mgr3.Close()
	if st3 := mgr3.StatusForUser("alice"); len(st3.PendingJobs) != 0 {
		t.Fatalf("acked job must be deleted from disk, got %+v", st3.PendingJobs)
	}
}

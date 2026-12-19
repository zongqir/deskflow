package aiplan

import (
	"context"
	"errors"
	"log"
	"runtime/debug"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	DefaultDailyLimit  = 30
	DefaultJobTTL      = 30 * time.Minute
	DefaultMaxRetained = 200
)

type JobManagerConfig struct {
	DailyLimit   int
	JobTTL       time.Duration
	MaxRetained  int
	AllowedUsers []string
	UsageFile    string
	JobsDir      string
}

type AIStatus struct {
	Enabled     bool          `json:"enabled"`
	Model       string        `json:"model,omitempty"`
	DailyLimit  int           `json:"dailyLimit"`
	Remaining   int           `json:"remaining"`
	PendingJobs []JobSnapshot `json:"pendingJobs,omitempty"`
}

type JobSnapshot struct {
	ID             string           `json:"id"`
	Status         string           `json:"status"` // pending | running | done | error | canceled
	Stage          string           `json:"stage,omitempty"`
	Mode           string           `json:"mode"`
	TargetBoardID  string           `json:"targetBoardId,omitempty"`
	TargetPath     []string         `json:"targetPath,omitempty"`
	PromptPreview  string           `json:"promptPreview,omitempty"`
	SourcePrompt   string           `json:"sourcePrompt,omitempty"`
	Claimed        bool             `json:"claimed,omitempty"`
	Model          string           `json:"model,omitempty"`
	Error          string           `json:"error,omitempty"`
	Result         *GeneratedResult `json:"result,omitempty"`
	CreatedAt      string           `json:"createdAt"`
	UpdatedAt      string           `json:"updatedAt"`
	QuotaLimit     int              `json:"quotaLimit"`
	QuotaRemaining int              `json:"quotaRemaining"`
}

type managedJob struct {
	userID       string
	locale       string
	sourcePrompt string
	usageDay     string
	refunded     bool
	snapshot     JobSnapshot
	updatedAt    time.Time
	cancel       context.CancelFunc
}

type JobManager struct {
	gen         *LLMGenerator
	dailyLimit  int
	jobTTL      time.Duration
	maxRetained int
	allowed     map[string]bool
	usageFile   string
	jobsDir     string

	baseCtx    context.Context
	baseCancel context.CancelFunc
	wg         sync.WaitGroup
	closeOnce  sync.Once

	mu           sync.Mutex
	closed       bool
	jobs         map[string]*managedJob
	activeByUser map[string]string
	usageByUser  map[string]dailyUsage
	onProgress   func(userID, jobID, status, stage string)
	nowFn        func() time.Time
	generateFn   func(context.Context, GenerateInput) (*GeneratedResult, error)
}

func NewJobManager(gen *LLMGenerator, cfg JobManagerConfig) *JobManager {
	daily := cfg.DailyLimit
	if daily <= 0 {
		daily = DefaultDailyLimit
	}
	ttl := cfg.JobTTL
	if ttl <= 0 {
		ttl = DefaultJobTTL
	}
	maxRet := cfg.MaxRetained
	if maxRet <= 0 {
		maxRet = DefaultMaxRetained
	}
	allowed := make(map[string]bool)
	for _, u := range cfg.AllowedUsers {
		u = strings.TrimSpace(u)
		if u != "" {
			allowed[u] = true
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	var genFn func(context.Context, GenerateInput) (*GeneratedResult, error)
	if gen != nil {
		genFn = gen.Generate
	}
	nowFn := time.Now
	return &JobManager{
		gen:          gen,
		dailyLimit:   daily,
		jobTTL:       ttl,
		maxRetained:  maxRet,
		allowed:      allowed,
		usageFile:    cfg.UsageFile,
		jobsDir:      cfg.JobsDir,
		baseCtx:      ctx,
		baseCancel:   cancel,
		jobs:         loadPersistedJobs(cfg.JobsDir, ttl, nowFn()),
		activeByUser: make(map[string]string),
		usageByUser:  loadPersistedUsage(cfg.UsageFile),
		nowFn:        nowFn,
		generateFn:   genFn,
	}
}

func (m *JobManager) SetOnProgress(fn func(userID, jobID, status, stage string)) {
	if m == nil {
		return
	}
	m.mu.Lock()
	m.onProgress = fn
	m.mu.Unlock()
}

func (m *JobManager) notifyProgress(userID, jobID, status, stage string) {
	m.mu.Lock()
	cb := m.onProgress
	m.mu.Unlock()
	if cb != nil {
		cb(userID, jobID, status, stage)
	}
}

func (m *JobManager) Close() {
	if m == nil {
		return
	}
	m.closeOnce.Do(func() {
		m.mu.Lock()
		m.closed = true
		m.mu.Unlock()
		m.baseCancel()
		done := make(chan struct{})
		go func() {
			m.wg.Wait()
			close(done)
		}()
		select {
		case <-done:
		case <-time.After(4 * time.Second):
		}
	})
}

func (m *JobManager) refundQuotaLocked(mj *managedJob, now time.Time) {
	if mj == nil || mj.refunded || mj.usageDay == "" {
		return
	}
	mj.refunded = true
	curDay := m.dayKey(now)
	if mj.usageDay != curDay {
		return
	}
	u := m.usageByUser[mj.userID]
	if u.Day == curDay && u.Count > 0 {
		u.Count--
		m.usageByUser[mj.userID] = u
		savePersistedUsage(m.usageFile, curDay, m.usageByUser)
	}
}

func (m *JobManager) EnabledForUser(userID string) bool {
	if m == nil || m.gen == nil || !m.gen.Config().Enabled() {
		return false
	}
	if len(m.allowed) > 0 && !m.allowed[userID] {
		return false
	}
	return true
}

func (m *JobManager) dayKey(t time.Time) string {
	return t.Format("2006-01-02")
}

func (m *JobManager) remainingLocked(userID string, now time.Time) int {
	day := m.dayKey(now)
	u := m.usageByUser[userID]
	used := 0
	if u.Day == day {
		used = u.Count
	}
	rem := m.dailyLimit - used
	if rem < 0 {
		return 0
	}
	return rem
}

func (m *JobManager) StatusForUser(userID string) AIStatus {
	if !m.EnabledForUser(userID) {
		return AIStatus{Enabled: false}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.nowFn()
	m.pruneLocked(now)
	rem := m.remainingLocked(userID, now)

	var pending []JobSnapshot
	for _, mj := range m.jobs {
		if mj.userID != userID || mj.snapshot.Claimed {
			continue
		}
		if mj.snapshot.Status == "pending" || mj.snapshot.Status == "running" || mj.snapshot.Status == "done" {
			summary := mj.snapshot
			summary.Result = nil
			summary.SourcePrompt = ""
			summary.QuotaRemaining = rem
			pending = append(pending, summary)
		}
	}
	sort.Slice(pending, func(i, j int) bool {
		return pending[i].CreatedAt < pending[j].CreatedAt
	})

	return AIStatus{
		Enabled:     true,
		Model:       m.gen.Config().Model,
		DailyLimit:  m.dailyLimit,
		Remaining:   rem,
		PendingJobs: pending,
	}
}

func (m *JobManager) Start(userID string, input GenerateInput) (*JobSnapshot, error) {
	if m == nil || m.gen == nil || !m.gen.Config().Enabled() {
		return nil, ErrAINotEnabled
	}
	if len(m.allowed) > 0 && !m.allowed[userID] {
		return nil, ErrAIUserForbidden
	}
	if err := validateGenerateInput(&input); err != nil {
		return nil, err
	}

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil, ErrAINotEnabled
	}
	now := m.nowFn()
	m.pruneLocked(now)

	if activeID, ok := m.activeByUser[userID]; ok {
		if existing, exists := m.jobs[activeID]; exists && (existing.snapshot.Status == "pending" || existing.snapshot.Status == "running") {
			m.mu.Unlock()
			return nil, ErrJobAlreadyRunning
		}
		delete(m.activeByUser, userID)
	}

	day := m.dayKey(now)
	u := m.usageByUser[userID]
	if u.Day != day {
		u = dailyUsage{Day: day, Count: 0}
	}
	if u.Count >= m.dailyLimit {
		m.mu.Unlock()
		return nil, ErrDailyQuotaExceeded
	}
	u.Count++
	m.usageByUser[userID] = u
	savePersistedUsage(m.usageFile, day, m.usageByUser)
	rem := m.dailyLimit - u.Count

	jobID := newJobID()
	jobCtx, cancel := context.WithTimeout(m.baseCtx, m.gen.Config().Timeout)
	nowISO := now.UTC().Format(time.RFC3339)
	snap := JobSnapshot{
		ID:             jobID,
		Status:         "running",
		Stage:          "generating",
		Mode:           input.Mode,
		TargetBoardID:  input.TargetBoardID,
		TargetPath:     append([]string(nil), input.TargetPath...),
		PromptPreview:  truncateRunes(input.Prompt, 60),
		Model:          m.gen.Config().Model,
		CreatedAt:      nowISO,
		UpdatedAt:      nowISO,
		QuotaLimit:     m.dailyLimit,
		QuotaRemaining: rem,
	}
	mj := &managedJob{
		userID:       userID,
		locale:       input.Locale,
		sourcePrompt: input.Prompt,
		usageDay:     day,
		snapshot:     snap,
		updatedAt:    now,
		cancel:       cancel,
	}
	m.jobs[jobID] = mj
	m.activeByUser[userID] = jobID
	m.wg.Add(1)
	m.mu.Unlock()

	go m.runJob(jobCtx, cancel, userID, jobID, input)

	cp := snap
	return &cp, nil
}

func (m *JobManager) runJob(ctx context.Context, cancel context.CancelFunc, userID, jobID string, input GenerateInput) {
	defer m.wg.Done()
	defer cancel()
	defer func() {
		if r := recover(); r != nil {
			log.Printf("[desk-flow] ERROR: panic in AI job %s: %v\n%s", jobID, r, string(debug.Stack()))
			m.mu.Lock()
			now := m.nowFn()
			if m.activeByUser[userID] == jobID {
				delete(m.activeByUser, userID)
			}
			if mj, ok := m.jobs[jobID]; ok {
				m.refundQuotaLocked(mj, now)
				mj.updatedAt = now
				mj.snapshot.UpdatedAt = now.UTC().Format(time.RFC3339)
				mj.snapshot.Status = "error"
				mj.snapshot.Error = aiMsg(mj.locale, "Internal AI job error—please try again", "AI 生成任务内部异常，请稍后重试")
				mj.snapshot.QuotaRemaining = m.remainingLocked(userID, now)
			}
			m.mu.Unlock()
			m.notifyProgress(userID, jobID, "error", "error")
		}
	}()

	stageCtx := WithStageCallback(ctx, func(stage string) {
		m.mu.Lock()
		if mj, ok := m.jobs[jobID]; ok && mj.snapshot.Status == "running" {
			mj.snapshot.Stage = stage
			now := m.nowFn()
			mj.updatedAt = now
			mj.snapshot.UpdatedAt = now.UTC().Format(time.RFC3339)
		}
		m.mu.Unlock()
		m.notifyProgress(userID, jobID, "running", stage)
	})
	res, err := m.generateFn(stageCtx, input)

	var finalStatus string
	m.mu.Lock()
	now := m.nowFn()
	if m.activeByUser[userID] == jobID {
		delete(m.activeByUser, userID)
	}
	mj, ok := m.jobs[jobID]
	if !ok {
		m.mu.Unlock()
		return
	}
	mj.updatedAt = now
	mj.snapshot.UpdatedAt = now.UTC().Format(time.RFC3339)

	if mj.snapshot.Status == "canceled" {
		m.refundQuotaLocked(mj, now)
		mj.snapshot.QuotaRemaining = m.remainingLocked(userID, now)
		finalStatus = "canceled"
	} else if err != nil {
		m.refundQuotaLocked(mj, now)
		mj.snapshot.QuotaRemaining = m.remainingLocked(userID, now)
		if errors.Is(ctx.Err(), context.Canceled) {
			mj.snapshot.Status = "canceled"
			mj.snapshot.Error = aiMsg(mj.locale, "Generation cancelled", "已取消生成")
			finalStatus = "canceled"
		} else {
			mj.snapshot.Status = "error"
			mj.snapshot.Error = err.Error()
			finalStatus = "error"
		}
	} else {
		mj.snapshot.QuotaRemaining = m.remainingLocked(userID, now)
		mj.snapshot.Status = "done"
		mj.snapshot.Stage = "done"
		mj.snapshot.Model = res.Model
		mj.snapshot.Result = res
		mj.snapshot.SourcePrompt = mj.sourcePrompt
		savePersistedJob(m.jobsDir, mj)
		finalStatus = "done"
	}
	m.mu.Unlock()
	m.notifyProgress(userID, jobID, finalStatus, finalStatus)
}

func (m *JobManager) Ack(userID, jobID string) bool {
	if m == nil {
		return false
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	mj, ok := m.jobs[jobID]
	if !ok || mj.userID != userID {
		return false
	}
	mj.snapshot.Claimed = true
	now := m.nowFn()
	mj.updatedAt = now
	mj.snapshot.UpdatedAt = now.UTC().Format(time.RFC3339)
	deletePersistedJob(m.jobsDir, jobID)
	return true
}

func (m *JobManager) Get(userID, jobID string) (*JobSnapshot, bool) {
	if m == nil {
		return nil, false
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.nowFn()
	m.pruneLocked(now)
	mj, ok := m.jobs[jobID]
	if !ok || mj.userID != userID {
		return nil, false
	}
	cp := mj.snapshot
	cp.QuotaRemaining = m.remainingLocked(userID, now)
	return &cp, true
}

func (m *JobManager) Cancel(userID, jobID string) bool {
	if m == nil {
		return false
	}
	m.mu.Lock()
	mj, ok := m.jobs[jobID]
	if !ok || mj.userID != userID {
		m.mu.Unlock()
		return false
	}
	cancel := mj.cancel
	if mj.snapshot.Status == "pending" || mj.snapshot.Status == "running" {
		now := m.nowFn()
		m.refundQuotaLocked(mj, now)
		mj.snapshot.Status = "canceled"
		mj.snapshot.Error = aiMsg(mj.locale, "Generation cancelled", "已取消生成")
		mj.updatedAt = now
		mj.snapshot.UpdatedAt = now.UTC().Format(time.RFC3339)
		mj.snapshot.QuotaRemaining = m.remainingLocked(userID, now)
		if m.activeByUser[userID] == jobID {
			delete(m.activeByUser, userID)
		}
	}
	m.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	return true
}

package aiplan

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"time"
)

type dailyUsage struct {
	Day   string `json:"day"`
	Count int    `json:"count"`
}

func newJobID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return "aij-" + hex.EncodeToString(b[:])
}

func (m *JobManager) pruneLocked(now time.Time) {
	for id, mj := range m.jobs {
		if mj.snapshot.Status == "pending" || mj.snapshot.Status == "running" {
			continue
		}
		if now.Sub(mj.updatedAt) > m.jobTTL {
			delete(m.jobs, id)
			deletePersistedJob(m.jobsDir, id)
		}
	}
	if len(m.jobs) <= m.maxRetained {
		return
	}
	type pair struct {
		id string
		at time.Time
	}
	finished := make([]pair, 0, len(m.jobs))
	for id, mj := range m.jobs {
		if mj.snapshot.Status == "pending" || mj.snapshot.Status == "running" {
			continue
		}
		finished = append(finished, pair{id: id, at: mj.updatedAt})
	}
	sort.Slice(finished, func(i, j int) bool { return finished[i].at.Before(finished[j].at) })
	overflow := len(m.jobs) - m.maxRetained
	for i := 0; i < len(finished) && i < overflow; i++ {
		delete(m.jobs, finished[i].id)
		deletePersistedJob(m.jobsDir, finished[i].id)
	}
}

type stageCtxKey struct{}

// WithStageCallback attaches a progress stage observer to an AI generation context.
func WithStageCallback(ctx context.Context, fn func(stage string)) context.Context {
	if fn == nil {
		return ctx
	}
	return context.WithValue(ctx, stageCtxKey{}, fn)
}

func emitStage(ctx context.Context, stage string) {
	if fn, ok := ctx.Value(stageCtxKey{}).(func(string)); ok && fn != nil {
		fn(stage)
	}
}

type persistedUsageFile struct {
	Users map[string]dailyUsage `json:"users"`
}

func loadPersistedUsage(path string) map[string]dailyUsage {
	out := make(map[string]dailyUsage)
	if path == "" {
		return out
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return out
	}
	var doc persistedUsageFile
	if err := json.Unmarshal(raw, &doc); err != nil || doc.Users == nil {
		return out
	}
	for k, v := range doc.Users {
		if v.Day != "" && v.Count > 0 {
			out[k] = v
		}
	}
	return out
}

func savePersistedUsage(path string, today string, usage map[string]dailyUsage) {
	if path == "" {
		return
	}
	pruned := make(map[string]dailyUsage)
	for k, v := range usage {
		if v.Day == today && v.Count > 0 {
			pruned[k] = v
		}
	}
	raw, err := json.MarshalIndent(persistedUsageFile{Users: pruned}, "", "  ")
	if err != nil {
		return
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return
	}
	tmp := path + ".tmp." + strconv.Itoa(os.Getpid())
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return
	}
	_ = os.Rename(tmp, path)
}

package aiplan

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var safeJobFileIDRe = regexp.MustCompile(`^aij-[a-f0-9]{16}$`)

type persistedJobRecord struct {
	UserID       string      `json:"userId"`
	SourcePrompt string      `json:"sourcePrompt,omitempty"`
	UpdatedAt    time.Time   `json:"updatedAt"`
	Snapshot     JobSnapshot `json:"snapshot"`
}

func persistedJobPath(jobsDir, jobID string) (string, bool) {
	if jobsDir == "" || !safeJobFileIDRe.MatchString(jobID) {
		return "", false
	}
	return filepath.Join(jobsDir, jobID+".json"), true
}

func savePersistedJob(jobsDir string, mj *managedJob) {
	if mj == nil || mj.snapshot.Status != "done" || mj.snapshot.Claimed {
		return
	}
	path, ok := persistedJobPath(jobsDir, mj.snapshot.ID)
	if !ok {
		return
	}
	if err := os.MkdirAll(jobsDir, 0o700); err != nil {
		return
	}
	rec := persistedJobRecord{
		UserID:       mj.userID,
		SourcePrompt: mj.sourcePrompt,
		UpdatedAt:    mj.updatedAt,
		Snapshot:     mj.snapshot,
	}
	raw, err := json.Marshal(rec)
	if err != nil {
		return
	}
	tmp := path + ".tmp." + strconv.Itoa(os.Getpid())
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return
	}
	_ = os.Chmod(tmp, 0o600)
	if err := os.Rename(tmp, path); err != nil {
		_ = os.Remove(tmp)
	}
}

func deletePersistedJob(jobsDir, jobID string) {
	path, ok := persistedJobPath(jobsDir, jobID)
	if !ok {
		return
	}
	_ = os.Remove(path)
}

func loadPersistedJobs(jobsDir string, ttl time.Duration, now time.Time) map[string]*managedJob {
	out := make(map[string]*managedJob)
	if jobsDir == "" {
		return out
	}
	entries, err := os.ReadDir(jobsDir)
	if err != nil {
		return out
	}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		full := filepath.Join(jobsDir, entry.Name())
		jobID := strings.TrimSuffix(entry.Name(), ".json")
		if !safeJobFileIDRe.MatchString(jobID) {
			_ = os.Remove(full)
			continue
		}
		raw, err := os.ReadFile(full)
		if err != nil {
			continue
		}
		var rec persistedJobRecord
		if err := json.Unmarshal(raw, &rec); err != nil ||
			rec.Snapshot.ID != jobID ||
			rec.Snapshot.Status != "done" ||
			rec.Snapshot.Claimed ||
			now.Sub(rec.UpdatedAt) > ttl {
			_ = os.Remove(full)
			continue
		}
		out[jobID] = &managedJob{
			userID:       rec.UserID,
			sourcePrompt: rec.SourcePrompt,
			updatedAt:    rec.UpdatedAt,
			snapshot:     rec.Snapshot,
		}
	}
	return out
}

package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/zongqir/deskflow/backend/internal/aiplan"
	"github.com/zongqir/deskflow/backend/internal/auth"
)

func buildTestAuthWithTwoUsers(t *testing.T) (auth.Config, string, string) {
	t.Helper()
	hashA, err := auth.HashPassword("pass-a")
	if err != nil {
		t.Fatalf("hash a: %v", err)
	}
	hashB, err := auth.HashPassword("pass-b")
	if err != nil {
		t.Fatalf("hash b: %v", err)
	}
	cfg := auth.Config{
		Enabled:       true,
		Secret:        "0123456789abcdef0123456789abcdef",
		SessionTTLSec: 3600,
		Users: []auth.AuthUser{
			{ID: "alice", Label: "Alice", PasswordHash: hashA},
			{ID: "mi", Label: "Mi", PasswordHash: hashB},
		},
	}
	now := time.Now()
	tokA := auth.CreateSessionToken(cfg, auth.SessionInfo{ID: "alice", Label: "Alice"}, now)
	tokB := auth.CreateSessionToken(cfg, auth.SessionInfo{ID: "mi", Label: "Mi"}, now)
	return cfg, auth.CookieName + "=" + tokA, auth.CookieName + "=" + tokB
}

func TestAIJobsCookieOnlyLifecycleQuotaAndIsolation(t *testing.T) {
	gate := make(chan struct{})
	llmSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-gate:
		case <-r.Context().Done():
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{
				{"message": map[string]string{
					"content": `{"name":"周末京都行程","nodes":[{"id":"s1","md":"### Day 1 伏见稻荷\n- [ ] 预约早班车","orb":"core"},{"id":"s2","md":"### Day 2 岚山\n<script>alert(1)</script>竹林","orb":"clear"}],"edges":[{"from":"s1","to":"s2","label":"次日"}],"stages":[{"id":"st1","title":"行程主线","tint":"sky","nodes":["s1","s2"]}]}`,
				}},
			},
		})
	}))
	defer llmSrv.Close()

	cfg, cookieA, cookieB := buildTestAuthWithTwoUsers(t)
	gen := aiplan.NewLLMGenerator(aiplan.LLMConfig{
		APIBase:    llmSrv.URL,
		APIKey:     "sk-mock",
		Model:      "mock-fast",
		HTTPClient: llmSrv.Client(),
	})
	jobs := aiplan.NewJobManager(gen, aiplan.JobManagerConfig{DailyLimit: 2})
	app := NewApp(t.TempDir(), Options{Auth: &cfg, AIJobs: jobs})
	defer app.Close()

	// 1. Bearer token must be rejected with 403
	req := httptest.NewRequest(http.MethodPost, "/api/ai/jobs", bytes.NewBufferString(`{"mode":"board","prompt":"规划旅行"}`))
	req.Header.Set("Authorization", "Bearer dfk_some_token")
	req.Header.Set("Content-Type", "application/json")
	rr := httptest.NewRecorder()
	app.ServeHTTP(rr, req)
	if rr.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for Bearer token, got %d (%s)", rr.Code, rr.Body.String())
	}

	// 2. Status check with Cookie
	req = httptest.NewRequest(http.MethodGet, "/api/ai/status", nil)
	req.Header.Set("Cookie", cookieA)
	rr = httptest.NewRecorder()
	app.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("status failed: %d", rr.Code)
	}
	var st aiplan.AIStatus
	_ = json.Unmarshal(rr.Body.Bytes(), &st)
	if !st.Enabled || st.Remaining != 2 || st.DailyLimit != 2 {
		t.Fatalf("unexpected status: %+v", st)
	}

	// 3. Start job for user A -> 202
	req = httptest.NewRequest(http.MethodPost, "/api/ai/jobs", bytes.NewBufferString(`{"mode":"board","prompt":"规划周末京都行程"}`))
	req.Header.Set("Cookie", cookieA)
	req.Header.Set("Content-Type", "application/json")
	rr = httptest.NewRecorder()
	app.ServeHTTP(rr, req)
	if rr.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d (%s)", rr.Code, rr.Body.String())
	}
	var started struct {
		Job aiplan.JobSnapshot `json:"job"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &started)
	if started.Job.ID == "" || started.Job.Status != "running" {
		t.Fatalf("unexpected started job: %+v", started.Job)
	}

	// 4. Second concurrent job for same user A -> 429
	req = httptest.NewRequest(http.MethodPost, "/api/ai/jobs", bytes.NewBufferString(`{"mode":"board","prompt":"另一个任务"}`))
	req.Header.Set("Cookie", cookieA)
	req.Header.Set("Content-Type", "application/json")
	rr = httptest.NewRecorder()
	app.ServeHTTP(rr, req)
	if rr.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 for concurrent job, got %d", rr.Code)
	}

	// 5. Cross-user isolation: user B cannot poll user A's job -> 404
	req = httptest.NewRequest(http.MethodGet, "/api/ai/jobs/"+started.Job.ID, nil)
	req.Header.Set("Cookie", cookieB)
	rr = httptest.NewRecorder()
	app.ServeHTTP(rr, req)
	if rr.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for cross-user job access, got %d", rr.Code)
	}

	// 6. Release mock LLM and poll until done
	close(gate)
	var finalJob aiplan.JobSnapshot
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		req = httptest.NewRequest(http.MethodGet, "/api/ai/jobs/"+started.Job.ID, nil)
		req.Header.Set("Cookie", cookieA)
		rr = httptest.NewRecorder()
		app.ServeHTTP(rr, req)
		var polled struct {
			Job aiplan.JobSnapshot `json:"job"`
		}
		_ = json.Unmarshal(rr.Body.Bytes(), &polled)
		finalJob = polled.Job
		if finalJob.Status == "done" || finalJob.Status == "error" {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if finalJob.Status != "done" || finalJob.Result == nil {
		t.Fatalf("expected done job with result, got: %+v", finalJob)
	}
	if len(finalJob.Result.Layer.Nodes) != 2 || len(finalJob.Result.StageMembers["st1"]) != 2 {
		t.Fatalf("unexpected generated layer: %+v", finalJob.Result)
	}
	// Verify script tag was sanitized out
	if bytes.Contains([]byte(finalJob.Result.Layer.Nodes[1].HTML), []byte("<script")) {
		t.Fatalf("expected script tag sanitized, got %q", finalJob.Result.Layer.Nodes[1].HTML)
	}

	// 7. Exhaust remaining quota (1 left -> 2nd succeeds, 3rd -> 429)
	req = httptest.NewRequest(http.MethodPost, "/api/ai/jobs", bytes.NewBufferString(`{"mode":"board","prompt":"第二次生成"}`))
	req.Header.Set("Cookie", cookieA)
	req.Header.Set("Content-Type", "application/json")
	rr = httptest.NewRecorder()
	app.ServeHTTP(rr, req)
	if rr.Code != http.StatusAccepted {
		t.Fatalf("expected 2nd job 202, got %d", rr.Code)
	}
	var second struct {
		Job aiplan.JobSnapshot `json:"job"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &second)
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		req = httptest.NewRequest(http.MethodGet, "/api/ai/jobs/"+second.Job.ID, nil)
		req.Header.Set("Cookie", cookieA)
		rr = httptest.NewRecorder()
		app.ServeHTTP(rr, req)
		var polled struct {
			Job aiplan.JobSnapshot `json:"job"`
		}
		_ = json.Unmarshal(rr.Body.Bytes(), &polled)
		if polled.Job.Status == "done" {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}

	req = httptest.NewRequest(http.MethodPost, "/api/ai/jobs", bytes.NewBufferString(`{"mode":"board","prompt":"超出额度"}`))
	req.Header.Set("Cookie", cookieA)
	req.Header.Set("Content-Type", "application/json")
	rr = httptest.NewRecorder()
	app.ServeHTTP(rr, req)
	if rr.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 when daily quota exceeded, got %d (%s)", rr.Code, rr.Body.String())
	}
}

func TestAIJobsDisabledReturnsCleanStatusAnd503(t *testing.T) {
	app := NewApp(t.TempDir(), Options{})
	defer app.Close()

	req := httptest.NewRequest(http.MethodGet, "/api/ai/status", nil)
	rr := httptest.NewRecorder()
	app.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rr.Code)
	}
	var st aiplan.AIStatus
	_ = json.Unmarshal(rr.Body.Bytes(), &st)
	if st.Enabled {
		t.Fatalf("expected enabled=false when AIJobs not configured")
	}

	req = httptest.NewRequest(http.MethodPost, "/api/ai/jobs", bytes.NewBufferString(`{"mode":"board","prompt":"测试"}`))
	req.Header.Set("Content-Type", "application/json")
	rr = httptest.NewRecorder()
	app.ServeHTTP(rr, req)
	if rr.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when disabled, got %d", rr.Code)
	}
}

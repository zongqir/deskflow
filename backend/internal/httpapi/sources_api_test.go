package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/zongqir/deskflow/backend/internal/aiplan"
)

func TestPendingJobsRecoveryAckAndSourcesAPI(t *testing.T) {
	llmSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{
				{"message": map[string]string{
					"content": `{"name":"跨页恢复测试","nodes":[{"id":"s1","md":"### 核心任务\n- [ ] 验证恢复","orb":"core"}]}`,
				}},
			},
		})
	}))
	defer llmSrv.Close()

	cfg, cookieA, _ := buildTestAuthWithTwoUsers(t)
	gen := aiplan.NewLLMGenerator(aiplan.LLMConfig{
		APIBase:    llmSrv.URL,
		APIKey:     "sk-mock",
		Model:      "mock-fast",
		HTTPClient: llmSrv.Client(),
	})
	jobs := aiplan.NewJobManager(gen, aiplan.JobManagerConfig{DailyLimit: 5})
	app := NewApp(t.TempDir(), Options{Auth: &cfg, AIJobs: jobs})
	defer app.Close()

	// Create target board first
	req := httptest.NewRequest(http.MethodPost, "/api/boards", bytes.NewBufferString(`{"name":"空白桌"}`))
	req.Header.Set("Cookie", cookieA)
	req.Header.Set("Content-Type", "application/json")
	rr := httptest.NewRecorder()
	app.ServeHTTP(rr, req)
	if rr.Code != http.StatusCreated {
		t.Fatalf("create board failed: %d", rr.Code)
	}
	var created struct {
		Board struct {
			ID string `json:"id"`
		} `json:"board"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &created)
	boardID := created.Board.ID

	// Start AI job bound to targetBoardId
	startBody, _ := json.Marshal(map[string]any{
		"mode":          "board",
		"prompt":        "这是一段需要持久恢复的复杂背景材料",
		"targetBoardId": boardID,
	})
	req = httptest.NewRequest(http.MethodPost, "/api/ai/jobs", bytes.NewReader(startBody))
	req.Header.Set("Cookie", cookieA)
	req.Header.Set("Content-Type", "application/json")
	rr = httptest.NewRecorder()
	app.ServeHTTP(rr, req)
	if rr.Code != http.StatusAccepted {
		t.Fatalf("start job failed: %d (%s)", rr.Code, rr.Body.String())
	}
	var started struct {
		Job aiplan.JobSnapshot `json:"job"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &started)

	// Wait for completion
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		req = httptest.NewRequest(http.MethodGet, "/api/ai/status", nil)
		req.Header.Set("Cookie", cookieA)
		rr = httptest.NewRecorder()
		app.ServeHTTP(rr, req)
		var st aiplan.AIStatus
		_ = json.Unmarshal(rr.Body.Bytes(), &st)
		if len(st.PendingJobs) == 1 && st.PendingJobs[0].Status == "done" {
			if st.PendingJobs[0].TargetBoardID != boardID {
				t.Fatalf("expected targetBoardId %q, got %q", boardID, st.PendingJobs[0].TargetBoardID)
			}
			break
		}
		time.Sleep(30 * time.Millisecond)
	}

	// Claim full result and verify sourcePrompt is preserved for recovery
	req = httptest.NewRequest(http.MethodGet, "/api/ai/jobs/"+started.Job.ID, nil)
	req.Header.Set("Cookie", cookieA)
	rr = httptest.NewRecorder()
	app.ServeHTTP(rr, req)
	var fetched struct {
		Job aiplan.JobSnapshot `json:"job"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &fetched)
	if fetched.Job.SourcePrompt != "这是一段需要持久恢复的复杂背景材料" {
		t.Fatalf("expected SourcePrompt preserved, got %q", fetched.Job.SourcePrompt)
	}

	// Ack job -> no longer returned in status pendingJobs
	req = httptest.NewRequest(http.MethodPost, "/api/ai/jobs/"+started.Job.ID+"/ack", nil)
	req.Header.Set("Cookie", cookieA)
	rr = httptest.NewRecorder()
	app.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("ack job failed: %d", rr.Code)
	}

	req = httptest.NewRequest(http.MethodGet, "/api/ai/status", nil)
	req.Header.Set("Cookie", cookieA)
	rr = httptest.NewRecorder()
	app.ServeHTTP(rr, req)
	var stAfter aiplan.AIStatus
	_ = json.Unmarshal(rr.Body.Bytes(), &stAfter)
	if len(stAfter.PendingJobs) != 0 {
		t.Fatalf("expected 0 pendingJobs after ack, got %d", len(stAfter.PendingJobs))
	}

	// Save source record to board sources endpoint and verify list/delete
	req = httptest.NewRequest(http.MethodPost, "/api/boards/"+boardID+"/sources", bytes.NewBufferString(`{"mode":"board","title":"初稿生成","content":"这是一段需要持久恢复的复杂背景材料"}`))
	req.Header.Set("Cookie", cookieA)
	req.Header.Set("Content-Type", "application/json")
	rr = httptest.NewRecorder()
	app.ServeHTTP(rr, req)
	if rr.Code != http.StatusCreated {
		t.Fatalf("add board source failed: %d (%s)", rr.Code, rr.Body.String())
	}

	req = httptest.NewRequest(http.MethodGet, "/api/boards/"+boardID+"/sources", nil)
	req.Header.Set("Cookie", cookieA)
	rr = httptest.NewRecorder()
	app.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("list sources failed: %d", rr.Code)
	}
	var listed struct {
		Sources []struct {
			ID string `json:"id"`
		} `json:"sources"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &listed)
	if len(listed.Sources) != 1 {
		t.Fatalf("expected 1 source, got %d", len(listed.Sources))
	}

	req = httptest.NewRequest(http.MethodDelete, "/api/boards/"+boardID+"/sources/"+listed.Sources[0].ID, nil)
	req.Header.Set("Cookie", cookieA)
	rr = httptest.NewRecorder()
	app.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("delete source failed: %d", rr.Code)
	}
}

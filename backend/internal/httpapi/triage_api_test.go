package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/zongqir/deskflow/backend/internal/auth"
	"github.com/zongqir/deskflow/backend/internal/model"
)

func TestWorkspaceTriageAPI(t *testing.T) {
	dir := t.TempDir()
	app := NewApp(dir, Options{Auth: &auth.Config{Enabled: false}})
	defer app.Close()

	req := httptest.NewRequest(http.MethodGet, "/api/triage", nil)
	rec := httptest.NewRecorder()
	app.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/triage status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
	}
	var got model.WorkspaceTriage
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode triage response: %v", err)
	}
	if got.BoardCount < 1 {
		t.Fatalf("expected starter board in workspace triage, got boardCount=%d", got.BoardCount)
	}
	if got.Clarify == nil || got.Urgent == nil || got.Actionable == nil || got.Blocked == nil {
		t.Fatalf("expected non-nil bucket arrays in JSON payload: %+v", got)
	}
}

package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/zongqir/deskflow/backend/internal/aiplan"
	"github.com/zongqir/deskflow/backend/internal/auth"
)

func TestBootstrapAPIUnauthAndKnownRevAndBearerIsolation(t *testing.T) {
	distDir := t.TempDir()
	_ = os.WriteFile(filepath.Join(distDir, "index.html"), []byte(`<script type="module" src="/assets/index-boot123.js"></script>`), 0o644)

	// 1. Auth disabled bootstrap returns boards, board, sources, aiStatus, and X-DeskFlow-Build
	gen := aiplan.NewLLMGenerator(aiplan.LLMConfig{
		APIBase: "http://127.0.0.1:9/v1",
		APIKey:  "sk-mock",
		Model:   "mock-boot",
	})
	jobs := aiplan.NewJobManager(gen, aiplan.JobManagerConfig{DailyLimit: 5})
	localApp := NewApp(t.TempDir(), Options{Auth: &auth.Config{Enabled: false}, DistDir: distDir, AIJobs: jobs})
	defer localApp.Close()

	// Create two boards so we can verify ?board=<id> selection
	createBoard := func(app *App, cookie, name string) (string, int) {
		req := httptest.NewRequest(http.MethodPost, "/api/boards", bytes.NewBufferString(`{"name":"`+name+`"}`))
		req.Header.Set("Content-Type", "application/json")
		if cookie != "" {
			req.Header.Set("Cookie", cookie)
		}
		rr := httptest.NewRecorder()
		app.ServeHTTP(rr, req)
		if rr.Code != http.StatusCreated {
			t.Fatalf("create board %s failed: %d %s", name, rr.Code, rr.Body.String())
		}
		var out struct {
			Board struct {
				ID  string `json:"id"`
				Rev int    `json:"rev"`
			} `json:"board"`
		}
		if err := json.Unmarshal(rr.Body.Bytes(), &out); err != nil {
			t.Fatalf("decode create board: %v", err)
		}
		return out.Board.ID, out.Board.Rev
	}

	id1, rev1 := createBoard(localApp, "", "盘面一")
	id2, _ := createBoard(localApp, "", "盘面二")

	req := httptest.NewRequest(http.MethodGet, "/api/bootstrap", nil)
	rr := httptest.NewRecorder()
	localApp.ServeHTTP(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("bootstrap local expected 200, got %d: %s", rr.Code, rr.Body.String())
	}
	if gotTag := rr.Header().Get("X-DeskFlow-Build"); gotTag != "boot123" {
		t.Fatalf("expected X-DeskFlow-Build=boot123, got %q", gotTag)
	}
	var boot struct {
		AuthEnabled    bool              `json:"authEnabled"`
		Authenticated  bool              `json:"authenticated"`
		ActiveBoardID  *string           `json:"activeBoardId"`
		Boards         []json.RawMessage `json:"boards"`
		BoardID        *string           `json:"boardId"`
		Board          *json.RawMessage  `json:"board"`
		BoardUnchanged bool              `json:"boardUnchanged"`
		Sources        []json.RawMessage `json:"sources"`
		AIStatus       struct {
			Enabled bool   `json:"enabled"`
			Model   string `json:"model"`
		} `json:"aiStatus"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &boot); err != nil {
		t.Fatalf("decode bootstrap: %v", err)
	}
	if boot.AuthEnabled || !boot.Authenticated {
		t.Fatalf("unexpected auth flags: %+v", boot)
	}
	if len(boot.Boards) < 2 || boot.BoardID == nil || *boot.BoardID != id2 || boot.Board == nil || boot.BoardUnchanged {
		t.Fatalf("expected active board %s with full payload, got boardId=%v boards=%d unchanged=%v", id2, boot.BoardID, len(boot.Boards), boot.BoardUnchanged)
	}
	if boot.Sources == nil || !boot.AIStatus.Enabled || boot.AIStatus.Model != "mock-boot" {
		t.Fatalf("expected sources slice and enabled aiStatus, got sourcesNil=%v ai=%+v", boot.Sources == nil, boot.AIStatus)
	}

	// 2. ?board=<id> + matching knownBoardId/knownRev omits board payload
	reqMatch := httptest.NewRequest(http.MethodGet, "/api/bootstrap?board="+id1+"&knownBoardId="+id1+"&knownRev="+jsonNumber(rev1), nil)
	rrMatch := httptest.NewRecorder()
	localApp.ServeHTTP(rrMatch, reqMatch)
	if rrMatch.Code != http.StatusOK {
		t.Fatalf("bootstrap match expected 200, got %d", rrMatch.Code)
	}
	var bootMatch struct {
		BoardID        string           `json:"boardId"`
		Board          *json.RawMessage `json:"board"`
		BoardUnchanged bool             `json:"boardUnchanged"`
	}
	_ = json.Unmarshal(rrMatch.Body.Bytes(), &bootMatch)
	if bootMatch.BoardID != id1 || !bootMatch.BoardUnchanged || bootMatch.Board != nil {
		t.Fatalf("expected boardUnchanged=true with nil board for %s, got %+v", id1, bootMatch)
	}

	// Mismatched knownRev returns full board
	reqMismatch := httptest.NewRequest(http.MethodGet, "/api/bootstrap?board="+id1+"&knownBoardId="+id1+"&knownRev="+jsonNumber(rev1+99), nil)
	rrMismatch := httptest.NewRecorder()
	localApp.ServeHTTP(rrMismatch, reqMismatch)
	var bootMismatch struct {
		Board          *json.RawMessage `json:"board"`
		BoardUnchanged bool             `json:"boardUnchanged"`
	}
	_ = json.Unmarshal(rrMismatch.Body.Bytes(), &bootMismatch)
	if bootMismatch.BoardUnchanged || bootMismatch.Board == nil {
		t.Fatalf("expected full board on mismatched rev, got unchanged=%v boardNil=%v", bootMismatch.BoardUnchanged, bootMismatch.Board == nil)
	}

	// 3. Auth-enabled: unauthenticated returns 200 authenticated=false with no boards/board
	cfg, cookieA, _ := buildTestAuthWithTwoUsers(t)
	authApp := NewApp(t.TempDir(), Options{Auth: &cfg, DistDir: distDir, AIJobs: jobs})
	defer authApp.Close()

	reqUnauth := httptest.NewRequest(http.MethodGet, "/api/bootstrap", nil)
	rrUnauth := httptest.NewRecorder()
	authApp.ServeHTTP(rrUnauth, reqUnauth)
	if rrUnauth.Code != http.StatusOK {
		t.Fatalf("unauth bootstrap expected 200, got %d", rrUnauth.Code)
	}
	var unauthBody map[string]any
	_ = json.Unmarshal(rrUnauth.Body.Bytes(), &unauthBody)
	if unauthBody["authenticated"] != false || unauthBody["authEnabled"] != true {
		t.Fatalf("expected unauthenticated response, got %+v", unauthBody)
	}
	if _, hasBoards := unauthBody["boards"]; hasBoards {
		t.Fatalf("unauthenticated bootstrap must not include boards: %+v", unauthBody)
	}

	// 4. Auth-enabled: Cookie session exposes aiStatus.enabled=true; Bearer-only token gets aiStatus.enabled=false
	reqTok := httptest.NewRequest(http.MethodPost, "/api/auth/tokens", bytes.NewBufferString(`{"label":"cli"}`))
	reqTok.Header.Set("Cookie", cookieA)
	reqTok.Header.Set("Content-Type", "application/json")
	rrTok := httptest.NewRecorder()
	authApp.ServeHTTP(rrTok, reqTok)
	if rrTok.Code != http.StatusCreated {
		t.Fatalf("create token failed: %d", rrTok.Code)
	}
	var tokResp struct {
		Secret string `json:"secret"`
	}
	_ = json.Unmarshal(rrTok.Body.Bytes(), &tokResp)

	reqCookie := httptest.NewRequest(http.MethodGet, "/api/bootstrap", nil)
	reqCookie.Header.Set("Cookie", cookieA)
	rrCookie := httptest.NewRecorder()
	authApp.ServeHTTP(rrCookie, reqCookie)
	var cookieBoot struct {
		Authenticated bool `json:"authenticated"`
		AIStatus      struct {
			Enabled bool `json:"enabled"`
		} `json:"aiStatus"`
	}
	_ = json.Unmarshal(rrCookie.Body.Bytes(), &cookieBoot)
	if !cookieBoot.Authenticated || !cookieBoot.AIStatus.Enabled {
		t.Fatalf("cookie bootstrap expected authenticated + AI enabled, got %+v", cookieBoot)
	}

	reqBearer := httptest.NewRequest(http.MethodGet, "/api/bootstrap", nil)
	reqBearer.Header.Set("Authorization", "Bearer "+tokResp.Secret)
	rrBearer := httptest.NewRecorder()
	authApp.ServeHTTP(rrBearer, reqBearer)
	var bearerBoot struct {
		Authenticated bool `json:"authenticated"`
		AIStatus      struct {
			Enabled bool `json:"enabled"`
		} `json:"aiStatus"`
	}
	_ = json.Unmarshal(rrBearer.Body.Bytes(), &bearerBoot)
	if !bearerBoot.Authenticated || bearerBoot.AIStatus.Enabled {
		t.Fatalf("bearer bootstrap expected authenticated + AI disabled, got %+v", bearerBoot)
	}
}

func jsonNumber(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}

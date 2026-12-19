package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/zongqir/deskflow/backend/internal/auth"
)

func TestBearerAuthUserIsolationAndAIEndpoints(t *testing.T) {
	hashAlice, _ := auth.HashPassword("Alice-Pass-2026!")
	hashBob, _ := auth.HashPassword("Bob-Pass-2026!")
	tokAliceID, rawAlice, tokAliceHash, _ := auth.GenerateAPIToken()
	tokBobID, rawBob, tokBobHash, _ := auth.GenerateAPIToken()

	cfg := auth.Config{
		Enabled:       true,
		Secret:        "0123456789abcdef0123456789abcdef",
		SessionTTLSec: 3600,
		Users: []auth.AuthUser{
			{ID: "alice", Label: "Alice", PasswordHash: hashAlice},
			{ID: "bob", Label: "Bob", PasswordHash: hashBob},
		},
		APITokens: []auth.APIToken{
			{ID: tokAliceID, UserID: "alice", Label: "cli", Hash: tokAliceHash},
			{ID: tokBobID, UserID: "bob", Label: "cli", Hash: tokBobHash},
		},
	}

	app := NewApp(t.TempDir(), Options{Auth: &cfg})
	srv := httptest.NewServer(app)
	defer srv.Close()

	// 1. Create board via Alice's Bearer token
	planPayload := `{
		"activate": true,
		"plan": {
			"name": "Alice AI 作战盘",
			"stages": [{ "id": "st-1", "title": "第一阶段", "tint": "sky", "nodes": ["a1", "a2"] }],
			"nodes": [
				{ "id": "a1", "md": "### 启动任务", "orb": "core", "pos": { "x": 100, "y": 100 } },
				{ "id": "a2", "md": "核对风险", "orb": "fuzzy", "pos": { "x": 380, "y": 100 } }
			],
			"edges": [{ "from": "a1", "to": "a2", "label": "流转" }]
		}
	}`
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/boards/from-plan", bytes.NewBufferString(planPayload))
	req.Header.Set("Authorization", "Bearer "+rawAlice)
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("from-plan request failed: %v", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201, got %d", res.StatusCode)
	}
	var created struct {
		Board struct {
			ID  string `json:"id"`
			Rev int    `json:"rev"`
		} `json:"board"`
	}
	if err := json.NewDecoder(res.Body).Decode(&created); err != nil {
		t.Fatalf("decode created: %v", err)
	}
	if created.Board.ID == "" || created.Board.Rev != 1 {
		t.Fatalf("unexpected created board: %+v", created.Board)
	}

	// 2. Bob's Bearer token MUST NOT see or patch Alice's board (physical user isolation)
	reqBobMeta, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/boards/"+created.Board.ID+"/meta", nil)
	reqBobMeta.Header.Set("Authorization", "Bearer "+rawBob)
	resBob, err := http.DefaultClient.Do(reqBobMeta)
	if err != nil {
		t.Fatalf("bob meta failed: %v", err)
	}
	resBob.Body.Close()
	if resBob.StatusCode != http.StatusNotFound {
		t.Fatalf("cross-user isolation breach: expected 404 for Bob on Alice board, got %d", resBob.StatusCode)
	}

	// 3. Alice GET /meta succeeds
	reqAliceMeta, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/boards/"+created.Board.ID+"/meta", nil)
	reqAliceMeta.Header.Set("Authorization", "Bearer "+rawAlice)
	resMeta, err := http.DefaultClient.Do(reqAliceMeta)
	if err != nil {
		t.Fatalf("alice meta failed: %v", err)
	}
	var meta struct {
		Rev int `json:"rev"`
	}
	_ = json.NewDecoder(resMeta.Body).Decode(&meta)
	resMeta.Body.Close()
	if resMeta.StatusCode != http.StatusOK || meta.Rev != 1 {
		t.Fatalf("unexpected meta: status=%d rev=%d", resMeta.StatusCode, meta.Rev)
	}

	// 4. Alice PATCH /ops succeeds and increments rev; stale expectedRev returns 409
	patchBody := `{"expectedRev":1,"ops":[{"op":"update_node","path":[],"nodeId":"a1","orb":"done"}]}`
	reqPatch, _ := http.NewRequest(http.MethodPatch, srv.URL+"/api/boards/"+created.Board.ID+"/ops", bytes.NewBufferString(patchBody))
	reqPatch.Header.Set("Authorization", "Bearer "+rawAlice)
	reqPatch.Header.Set("Content-Type", "application/json")
	resPatch, err := http.DefaultClient.Do(reqPatch)
	if err != nil {
		t.Fatalf("patch failed: %v", err)
	}
	resPatch.Body.Close()
	if resPatch.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on patch, got %d", resPatch.StatusCode)
	}

	reqStale, _ := http.NewRequest(http.MethodPatch, srv.URL+"/api/boards/"+created.Board.ID+"/ops", bytes.NewBufferString(patchBody))
	reqStale.Header.Set("Authorization", "Bearer "+rawAlice)
	reqStale.Header.Set("Content-Type", "application/json")
	resStale, err := http.DefaultClient.Do(reqStale)
	if err != nil {
		t.Fatalf("stale patch failed: %v", err)
	}
	resStale.Body.Close()
	if resStale.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 on stale patch, got %d", resStale.StatusCode)
	}

	// 5. Forbidden Markdown table rejected with 400
	badPlan := `{"plan":{"name":"非法表格","nodes":[{"id":"x1","md":"| a | b |\n| --- | --- |\n| 1 | 2 |"}]}}`
	reqBad, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/boards/from-plan", bytes.NewBufferString(badPlan))
	reqBad.Header.Set("Authorization", "Bearer "+rawAlice)
	reqBad.Header.Set("Content-Type", "application/json")
	resBad, err := http.DefaultClient.Do(reqBad)
	if err != nil {
		t.Fatalf("bad plan failed: %v", err)
	}
	resBad.Body.Close()
	if resBad.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 on forbidden markdown table, got %d", resBad.StatusCode)
	}
}

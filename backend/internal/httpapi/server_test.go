package httpapi

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/zongqir/deskflow/backend/internal/auth"
	"github.com/zongqir/deskflow/backend/internal/model"
	"github.com/zongqir/deskflow/backend/internal/storage"
)

func doJSON(t *testing.T, client *http.Client, method, url, cookie string, body any, headers map[string]string) (*http.Response, []byte) {
	t.Helper()
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		r = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, url, r)
	if err != nil {
		t.Fatalf("new req: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if cookie != "" {
		req.Header.Set("Cookie", cookie)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	res, err := client.Do(req)
	if err != nil {
		t.Fatalf("do %s %s: %v", method, url, err)
	}
	defer res.Body.Close()
	out, _ := io.ReadAll(res.Body)
	return res, out
}

func TestMultiAccountAuthIsolationAndRateLimit(t *testing.T) {
	dataDir := t.TempDir()
	distDir := t.TempDir()
	_ = os.WriteFile(filepath.Join(distDir, "index.html"), []byte(`<script src="/assets/index-GOTEST1.js"></script>`), 0o644)
	_ = os.WriteFile(filepath.Join(distDir, "sw.js"), []byte(`const CACHE="deskflow-shell-GOTEST1";`), 0o644)

	// Seed legacy pre-auth board to prove lossless migration to primary account
	legacy := storage.New(dataDir)
	if _, err := legacy.CreateBoard("旧盘面资产"); err != nil {
		t.Fatalf("seed legacy: %v", err)
	}

	hashA, _ := auth.HashPassword("Alpha-Pass-1!")
	hashB, _ := auth.HashPassword("Beta-Pass-2!!")
	cfg := auth.LoadConfigFromEnv(func(k string) string {
		switch k {
		case "AUTH_SECRET":
			return "0123456789abcdef0123456789abcdef"
		case "AUTH_USERS":
			return "alice|主空间|" + hashA + ",bob|伴侣空间|" + hashB
		default:
			return ""
		}
	})
	limiter := auth.NewLoginRateLimiter(3, time.Minute, time.Minute)
	app := NewApp(dataDir, Options{Auth: &cfg, RateLimiter: limiter, DistDir: distDir})
	srv := httptest.NewServer(app)
	defer srv.Close()
	client := srv.Client()

	// Unauthenticated /api/boards -> 401
	res, _ := doJSON(t, client, http.MethodGet, srv.URL+"/api/boards", "", nil, nil)
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", res.StatusCode)
	}

	// GET and HEAD /api/health -> 200 + X-DeskFlow-Build
	res, body := doJSON(t, client, http.MethodGet, srv.URL+"/api/health", "", nil, nil)
	if res.StatusCode != 200 || res.Header.Get("X-DeskFlow-Build") != "GOTEST1" || strings.TrimSpace(string(body)) != `{"ok":true}` {
		t.Fatalf("unexpected health: status=%d build=%q body=%q", res.StatusCode, res.Header.Get("X-DeskFlow-Build"), string(body))
	}
	res, _ = doJSON(t, client, http.MethodHead, srv.URL+"/api/health", "", nil, nil)
	if res.StatusCode != 200 || res.Header.Get("X-DeskFlow-Build") != "GOTEST1" {
		t.Fatalf("HEAD /api/health failed: status=%d", res.StatusCode)
	}

	// Missing username -> 400 (isolated client IP so it does not consume Alice's 3-attempt lockout budget below)
	res, _ = doJSON(t, client, http.MethodPost, srv.URL+"/api/auth/login", "", map[string]string{"password": "Alpha-Pass-1!"}, map[string]string{"CF-Connecting-IP": "198.51.100.11"})
	if res.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 on missing username, got %d", res.StatusCode)
	}

	// Unknown user -> 401 generic error (English by default, Chinese when requested)
	res, body = doJSON(t, client, http.MethodPost, srv.URL+"/api/auth/login", "", map[string]string{"username": "nobody", "password": "Alpha-Pass-1!"}, nil)
	if res.StatusCode != http.StatusUnauthorized || !strings.Contains(string(body), "Invalid username or password") {
		t.Fatalf("unexpected ghost login (en): %d %s", res.StatusCode, string(body))
	}
	res, body = doJSON(t, client, http.MethodPost, srv.URL+"/api/auth/login", "", map[string]string{"username": "nobody", "password": "Alpha-Pass-1!"}, map[string]string{"X-DeskFlow-Locale": "zh-CN"})
	if res.StatusCode != http.StatusUnauthorized || !strings.Contains(string(body), "账号或密码不正确") {
		t.Fatalf("unexpected ghost login (zh-CN): %d %s", res.StatusCode, string(body))
	}

	// Login alice with X-Forwarded-Proto: https
	res, _ = doJSON(t, client, http.MethodPost, srv.URL+"/api/auth/login", "",
		map[string]string{"username": "Alice", "password": "Alpha-Pass-1!"},
		map[string]string{"X-Forwarded-Proto": "https"})
	if res.StatusCode != 200 {
		t.Fatalf("alice login failed: %d", res.StatusCode)
	}
	setCookie := res.Header.Get("Set-Cookie")
	if !strings.Contains(setCookie, "HttpOnly") || !strings.Contains(setCookie, "Secure") {
		t.Fatalf("missing cookie flags: %q", setCookie)
	}
	cookieA := strings.SplitN(setCookie, ";", 2)[0]

	// Alice inherits legacy root board
	res, body = doJSON(t, client, http.MethodGet, srv.URL+"/api/boards", cookieA, nil, nil)
	if res.StatusCode != 200 || !strings.Contains(string(body), "旧盘面资产") {
		t.Fatalf("alice did not inherit legacy board: %d %s", res.StatusCode, string(body))
	}

	// Login bob -> isolated
	res, _ = doJSON(t, client, http.MethodPost, srv.URL+"/api/auth/login", "", map[string]string{"username": "bob", "password": "Beta-Pass-2!!"}, nil)
	cookieB := strings.SplitN(res.Header.Get("Set-Cookie"), ";", 2)[0]
	res, body = doJSON(t, client, http.MethodGet, srv.URL+"/api/boards", cookieB, nil, nil)
	if res.StatusCode != 200 || strings.Contains(string(body), "旧盘面资产") {
		t.Fatalf("bob saw alice's board: %s", string(body))
	}

	// CF-Connecting-IP rate limit after 3 failures
	for i := 0; i < 3; i++ {
		res, _ = doJSON(t, client, http.MethodPost, srv.URL+"/api/auth/login", "",
			map[string]string{"username": "alice", "password": "wrong"},
			map[string]string{"CF-Connecting-IP": "198.51.100.77", "X-Forwarded-For": "203.0.113.10"})
		if res.StatusCode != 401 {
			t.Fatalf("expected 401 on bad pass, got %d", res.StatusCode)
		}
	}
	res, _ = doJSON(t, client, http.MethodPost, srv.URL+"/api/auth/login", "",
		map[string]string{"username": "alice", "password": "Alpha-Pass-1!"},
		map[string]string{"CF-Connecting-IP": "198.51.100.77", "X-Forwarded-For": "203.0.113.99"})
	if res.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("expected 429 lockout, got %d", res.StatusCode)
	}
}

func TestSecurityTraversalConcurrencyOptimisticLockAndSearch(t *testing.T) {
	dataDir := t.TempDir()
	distDir := t.TempDir()
	_ = os.WriteFile(filepath.Join(distDir, "index.html"), []byte(`<script src="/assets/index-SEC1.js"></script>`), 0o644)
	_ = os.WriteFile(filepath.Join(distDir, "sw.js"), []byte(`const CACHE="deskflow-shell-SEC1";`), 0o644)

	noAuth := auth.Config{Enabled: false}
	app := NewApp(dataDir, Options{Auth: &noAuth, DistDir: distDir})
	srv := httptest.NewServer(app)
	defer srv.Close()
	client := srv.Client()

	// 1. Path traversal blocked with 403 (never 301 redirect)
	clientNoRedirect := &http.Client{
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	for _, bad := range []string{"/..%2fdist-server/server/auth.js", "/%2e%2e%2fdist-server/server/index.js"} {
		res, _ := doJSON(t, clientNoRedirect, http.MethodGet, srv.URL+bad, "", nil, nil)
		if res.StatusCode != http.StatusForbidden {
			t.Fatalf("traversal %q returned %d, want 403", bad, res.StatusCode)
		}
	}

	// 2. Anti-cache headers on / and /sw.js
	for _, p := range []string{"/", "/sw.js"} {
		res, _ := doJSON(t, client, http.MethodGet, srv.URL+p, "", nil, nil)
		if res.StatusCode != 200 || !strings.Contains(res.Header.Get("Cache-Control"), "no-store") || res.Header.Get("Cloudflare-CDN-Cache-Control") != "no-store" {
			t.Fatalf("missing anti-cache headers on %s: %v", p, res.Header)
		}
	}

	// 3. Malformed cookie does not crash /api/auth/me
	res, _ := doJSON(t, client, http.MethodGet, srv.URL+"/api/auth/me", "deskflow_session=%E0%A4%A", nil, nil)
	if res.StatusCode != 200 {
		t.Fatalf("malformed cookie returned %d", res.StatusCode)
	}

	// 4. 6 concurrent POST /api/boards under -race
	var wg sync.WaitGroup
	createdIDs := make([]string, 6)
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			r, b := doJSON(t, client, http.MethodPost, srv.URL+"/api/boards", "", map[string]string{"name": "并发盘"}, nil)
			if r.StatusCode != http.StatusCreated {
				t.Errorf("concurrent create %d returned %d: %s", idx, r.StatusCode, string(b))
				return
			}
			var parsed struct {
				Board model.Board `json:"board"`
			}
			_ = json.Unmarshal(b, &parsed)
			createdIDs[idx] = parsed.Board.ID
		}(i)
	}
	wg.Wait()

	res, body := doJSON(t, client, http.MethodGet, srv.URL+"/api/boards", "", nil, nil)
	if res.StatusCode != 200 {
		t.Fatalf("list boards failed: %d", res.StatusCode)
	}
	for _, id := range createdIDs {
		if id == "" || !strings.Contains(string(body), id) {
			t.Fatalf("lost board %q after concurrent create", id)
		}
	}

	// 5. Invalid root -> 400; XSS payload -> sanitized + rev incremented; stale expectedRev -> 409
	targetID := createdIDs[0]
	res, _ = doJSON(t, client, http.MethodPut, srv.URL+"/api/boards/"+targetID, "",
		map[string]any{"root": map[string]any{"nodes": "bad", "edges": []any{}}}, nil)
	if res.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 on bad root, got %d", res.StatusCode)
	}

	res, body = doJSON(t, client, http.MethodPut, srv.URL+"/api/boards/"+targetID, "", map[string]any{
		"name":        "设备A修改",
		"expectedRev": 1,
		"root": map[string]any{
			"nodes": []map[string]any{{
				"id": "n-xss", "html": `<p>正常</p><img src=x onerror=alert(1)><a href="javascript:evil()">bad</a>`,
				"title": "正常", "x": 0, "y": 0, "weight": 0, "flow": "none", "done": false,
				"children": map[string]any{"nodes": []any{}, "edges": []any{}},
			}},
			"edges": []any{},
		},
	}, nil)
	if res.StatusCode != 200 {
		t.Fatalf("save 1 failed: %d %s", res.StatusCode, string(body))
	}
	if strings.Contains(string(body), "<img") || strings.Contains(string(body), "javascript:") {
		t.Fatalf("XSS was not sanitized: %s", string(body))
	}

	res, body = doJSON(t, client, http.MethodPut, srv.URL+"/api/boards/"+targetID, "", map[string]any{
		"name": "设备B覆盖", "expectedRev": 1,
	}, nil)
	if res.StatusCode != http.StatusConflict || !strings.Contains(string(body), `"conflict":true`) {
		t.Fatalf("expected 409 conflict, got %d %s", res.StatusCode, string(body))
	}

	// 6. Cross-board search & quick-done toggle (default starter board is English)
	res, body = doJSON(t, client, http.MethodGet, srv.URL+"/api/search?q=breadcrumbs", "", nil, nil)
	if res.StatusCode != 200 {
		t.Fatalf("search failed: %d", res.StatusCode)
	}
	var sr struct {
		Hits []model.SearchHit `json:"hits"`
	}
	_ = json.Unmarshal(body, &sr)
	if len(sr.Hits) < 1 || sr.Hits[0].NodeID != "n-sub-2" {
		t.Fatalf("unexpected search hits: %+v", sr.Hits)
	}
	res, body = doJSON(t, client, http.MethodPost, srv.URL+"/api/boards/"+sr.Hits[0].BoardID+"/quick-done", "",
		map[string]any{"path": sr.Hits[0].Path, "nodeId": sr.Hits[0].NodeID}, nil)
	if res.StatusCode != 200 || !strings.Contains(string(body), `"done":true`) {
		t.Fatalf("quick-done failed: %d %s", res.StatusCode, string(body))
	}
}

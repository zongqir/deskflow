package httpapi

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/zongqir/deskflow/backend/internal/auth"
)

func TestSecurityHeadersSubdomainCSRFAndStrictJSON(t *testing.T) {
	dataDir := t.TempDir()
	distDir := t.TempDir()
	_ = os.WriteFile(filepath.Join(distDir, "index.html"), []byte(`<script src="/assets/index-SEC2.js"></script>`), 0o644)

	hashA, _ := auth.HashPassword("Alpha-Pass-2026!")
	cfg := auth.Config{
		Enabled:       true,
		Secret:        "0123456789abcdef0123456789abcdef",
		SessionTTLSec: 3600,
		Users:         []auth.AuthUser{{ID: "alice", Label: "Alice", PasswordHash: hashA}},
	}
	limiter := auth.NewLoginRateLimiter(3, time.Minute, time.Minute)
	app := NewApp(dataDir, Options{Auth: &cfg, RateLimiter: limiter, DistDir: distDir})

	cookieA := auth.CookieName + "=" + auth.CreateSessionToken(cfg, auth.SessionInfo{ID: "alice", Label: "Alice"}, time.Now())

	// 1. Security headers on HTML page (includes CSP) and API (nosniff / DENY / Referrer-Policy)
	reqHTML := httptest.NewRequest(http.MethodGet, "https://desk.example.com/", nil)
	reqHTML.RemoteAddr = "127.0.0.1:43210"
	reqHTML.Header.Set("X-Forwarded-Proto", "https")
	rrHTML := httptest.NewRecorder()
	app.ServeHTTP(rrHTML, reqHTML)
	if rrHTML.Code != http.StatusOK {
		t.Fatalf("GET / failed: %d", rrHTML.Code)
	}
	if rrHTML.Header().Get("X-Content-Type-Options") != "nosniff" ||
		rrHTML.Header().Get("X-Frame-Options") != "DENY" ||
		!strings.Contains(rrHTML.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") {
		t.Fatalf("missing security headers on /: %v", rrHTML.Header())
	}

	// 2. Sibling-subdomain CSRF via Origin / Sec-Fetch-Site / Referer MUST be blocked with 403
	csrfCases := []struct {
		name    string
		headers map[string]string
	}{
		{
			name: "sibling subdomain Origin",
			headers: map[string]string{
				"Origin":            "https://docs.example.com",
				"X-Forwarded-Proto": "https",
			},
		},
		{
			name: "Sec-Fetch-Site same-site (sibling subdomain)",
			headers: map[string]string{
				"Sec-Fetch-Site":    "same-site",
				"X-Forwarded-Proto": "https",
			},
		},
		{
			name: "Origin null (sandboxed iframe)",
			headers: map[string]string{
				"Origin":            "null",
				"X-Forwarded-Proto": "https",
			},
		},
		{
			name: "cross-subdomain Referer fallback without Origin",
			headers: map[string]string{
				"Referer":           "https://docs.example.com/xss.html",
				"X-Forwarded-Proto": "https",
			},
		},
	}
	for _, tc := range csrfCases {
		req := httptest.NewRequest(http.MethodPost, "https://desk.example.com/api/auth/tokens", bytes.NewBufferString(`{"label":"stolen"}`))
		req.RemoteAddr = "127.0.0.1:43210"
		req.Header.Set("Cookie", cookieA)
		req.Header.Set("Content-Type", "application/json")
		for k, v := range tc.headers {
			req.Header.Set(k, v)
		}
		rr := httptest.NewRecorder()
		app.ServeHTTP(rr, req)
		if rr.Code != http.StatusForbidden {
			t.Fatalf("CSRF case %q returned %d, want 403 (body=%s)", tc.name, rr.Code, rr.Body.String())
		}
	}

	// 3. Same-origin browser request succeeds
	reqOK := httptest.NewRequest(http.MethodPost, "https://desk.example.com/api/auth/tokens", bytes.NewBufferString(`{"label":"legit"}`))
	reqOK.RemoteAddr = "127.0.0.1:43210"
	reqOK.Header.Set("Cookie", cookieA)
	reqOK.Header.Set("Content-Type", "application/json")
	reqOK.Header.Set("Origin", "https://desk.example.com")
	reqOK.Header.Set("Sec-Fetch-Site", "same-origin")
	reqOK.Header.Set("X-Forwarded-Proto", "https")
	rrOK := httptest.NewRecorder()
	app.ServeHTTP(rrOK, reqOK)
	if rrOK.Code != http.StatusCreated {
		t.Fatalf("same-origin token create returned %d, want 201 (%s)", rrOK.Code, rrOK.Body.String())
	}

	// 4. Non-JSON Content-Type rejected with 415 (blocks form-based CSRF even on bodyless POST)
	for _, ct := range []string{"text/plain", "application/x-www-form-urlencoded"} {
		reqForm := httptest.NewRequest(http.MethodPost, "https://desk.example.com/api/auth/logout", bytes.NewBufferString(`x=1`))
		reqForm.RemoteAddr = "127.0.0.1:43210"
		reqForm.Header.Set("Cookie", cookieA)
		reqForm.Header.Set("Content-Type", ct)
		reqForm.Header.Set("X-Forwarded-Proto", "https")
		rrForm := httptest.NewRecorder()
		app.ServeHTTP(rrForm, reqForm)
		if rrForm.Code != http.StatusUnsupportedMediaType {
			t.Fatalf("Content-Type %q returned %d, want 415", ct, rrForm.Code)
		}
	}

	// 5. Empty body on required-body endpoint & trailing JSON garbage rejected with 400
	reqEmpty := httptest.NewRequest(http.MethodPost, "https://desk.example.com/api/auth/login", nil)
	reqEmpty.RemoteAddr = "127.0.0.1:43210"
	reqEmpty.Header.Set("Content-Type", "application/json")
	rrEmpty := httptest.NewRecorder()
	app.ServeHTTP(rrEmpty, reqEmpty)
	if rrEmpty.Code != http.StatusBadRequest {
		t.Fatalf("empty login body returned %d, want 400", rrEmpty.Code)
	}

	reqTrail := httptest.NewRequest(http.MethodPost, "https://desk.example.com/api/auth/login", bytes.NewBufferString(`{"username":"alice","password":"x"}{"junk":1}`))
	reqTrail.RemoteAddr = "127.0.0.1:43210"
	reqTrail.Header.Set("Content-Type", "application/json")
	rrTrail := httptest.NewRecorder()
	app.ServeHTTP(rrTrail, reqTrail)
	if rrTrail.Code != http.StatusBadRequest {
		t.Fatalf("trailing JSON garbage returned %d, want 400", rrTrail.Code)
	}

	// 6. Caddy bridge IP (192.168.96.2) rotating forged CF-Connecting-IP cannot bypass login lockout
	for i := 0; i < 3; i++ {
		req := httptest.NewRequest(http.MethodPost, "https://alt.example.com:14321/api/auth/login", bytes.NewBufferString(`{"username":"alice","password":"wrong"}`))
		req.RemoteAddr = "192.168.96.2:55000"
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Forwarded-Proto", "https")
		req.Header.Set("X-Forwarded-For", "203.0.113.77")
		req.Header.Set("CF-Connecting-IP", "198.51.100."+string(rune('1'+i)))
		req.Header.Set("X-Real-IP", "198.51.100."+string(rune('5'+i)))
		rr := httptest.NewRecorder()
		app.ServeHTTP(rr, req)
		if rr.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d returned %d, want 401", i, rr.Code)
		}
	}
	reqLocked := httptest.NewRequest(http.MethodPost, "https://alt.example.com:14321/api/auth/login", bytes.NewBufferString(`{"username":"alice","password":"Alpha-Pass-2026!"}`))
	reqLocked.RemoteAddr = "192.168.96.2:55001"
	reqLocked.Header.Set("Content-Type", "application/json")
	reqLocked.Header.Set("X-Forwarded-Proto", "https")
	reqLocked.Header.Set("X-Forwarded-For", "203.0.113.77")
	reqLocked.Header.Set("CF-Connecting-IP", "198.51.100.99")
	rrLocked := httptest.NewRecorder()
	app.ServeHTTP(rrLocked, reqLocked)
	if rrLocked.Code != http.StatusTooManyRequests {
		t.Fatalf("forged CF-Connecting-IP bypassed Caddy rate limit! status=%d want 429", rrLocked.Code)
	}
}

func TestLoginBodyLimitRateLimitOnMalformedAndChunkedMissingContentType(t *testing.T) {
	dataDir := t.TempDir()
	hashA, _ := auth.HashPassword("Alpha-Pass-2026!")
	cfg := auth.Config{
		Enabled:       true,
		Secret:        "0123456789abcdef0123456789abcdef",
		SessionTTLSec: 3600,
		Users:         []auth.AuthUser{{ID: "alice", Label: "Alice", PasswordHash: hashA}},
	}
	limiter := auth.NewLoginRateLimiter(3, time.Minute, time.Minute)
	app := NewApp(dataDir, Options{Auth: &cfg, RateLimiter: limiter})
	defer app.Close()

	cookieA := auth.CookieName + "=" + auth.CreateSessionToken(cfg, auth.SessionInfo{ID: "alice", Label: "Alice"}, time.Now())

	// 1. Oversized login body (>4KB) returns 413 and counts toward rate limit
	bigBody := `{"username":"alice","password":"` + strings.Repeat("a", 5000) + `"}`
	reqBig := httptest.NewRequest(http.MethodPost, "https://desk.example.com/api/auth/login", bytes.NewBufferString(bigBody))
	reqBig.RemoteAddr = "127.0.0.1:43210"
	reqBig.Header.Set("CF-Connecting-IP", "198.51.100.20")
	reqBig.Header.Set("Content-Type", "application/json")
	rrBig := httptest.NewRecorder()
	app.ServeHTTP(rrBig, reqBig)
	if rrBig.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized login body returned %d, want 413", rrBig.Code)
	}

	// 2. Two more malformed/missing-field login attempts lock out the IP (429 on 4th)
	for _, body := range []string{`{invalid`, `{"username":"alice"}`} {
		req := httptest.NewRequest(http.MethodPost, "https://desk.example.com/api/auth/login", bytes.NewBufferString(body))
		req.RemoteAddr = "127.0.0.1:43210"
		req.Header.Set("CF-Connecting-IP", "198.51.100.20")
		req.Header.Set("Content-Type", "application/json")
		rr := httptest.NewRecorder()
		app.ServeHTTP(rr, req)
		if rr.Code != http.StatusBadRequest {
			t.Fatalf("malformed login %q returned %d, want 400", body, rr.Code)
		}
	}
	reqBlocked := httptest.NewRequest(http.MethodPost, "https://desk.example.com/api/auth/login", bytes.NewBufferString(`{"username":"alice","password":"Alpha-Pass-2026!"}`))
	reqBlocked.RemoteAddr = "127.0.0.1:43210"
	reqBlocked.Header.Set("CF-Connecting-IP", "198.51.100.20")
	reqBlocked.Header.Set("Content-Type", "application/json")
	rrBlocked := httptest.NewRecorder()
	app.ServeHTTP(rrBlocked, reqBlocked)
	if rrBlocked.Code != http.StatusTooManyRequests {
		t.Fatalf("malformed login attempts failed to trigger 429 lockout, got %d", rrBlocked.Code)
	}

	// 3. Chunked (ContentLength = -1) non-empty body without Content-Type returns 415 on allowEmpty endpoints
	for _, ep := range []string{"/api/auth/tokens", "/api/boards"} {
		reqChunk := httptest.NewRequest(http.MethodPost, "https://desk.example.com"+ep, bytes.NewBufferString(`{"label":"x"}`))
		reqChunk.RemoteAddr = "127.0.0.1:43210"
		reqChunk.ContentLength = -1
		reqChunk.Header.Set("Cookie", cookieA)
		reqChunk.Header.Set("X-Forwarded-Proto", "https")
		rrChunk := httptest.NewRecorder()
		app.ServeHTTP(rrChunk, reqChunk)
		if rrChunk.Code != http.StatusUnsupportedMediaType {
			t.Fatalf("chunked missing Content-Type on %s returned %d, want 415", ep, rrChunk.Code)
		}
	}

	// 4. Empty chunked body without Content-Type still succeeds on allowEmpty endpoints
	reqEmptyChunk := httptest.NewRequest(http.MethodPost, "https://desk.example.com/api/auth/tokens", bytes.NewReader(nil))
	reqEmptyChunk.RemoteAddr = "127.0.0.1:43210"
	reqEmptyChunk.ContentLength = -1
	reqEmptyChunk.Header.Set("Cookie", cookieA)
	reqEmptyChunk.Header.Set("X-Forwarded-Proto", "https")
	rrEmptyChunk := httptest.NewRecorder()
	app.ServeHTTP(rrEmptyChunk, reqEmptyChunk)
	if rrEmptyChunk.Code != http.StatusCreated {
		t.Fatalf("empty chunked body on /api/auth/tokens returned %d, want 201 (%s)", rrEmptyChunk.Code, rrEmptyChunk.Body.String())
	}
}

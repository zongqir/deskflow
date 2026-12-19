package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/zongqir/deskflow/backend/internal/auth"
)

func TestRequestLocaleRejectsZeroNaNInfQ(t *testing.T) {
	for _, tc := range []struct {
		header string
		want   string
	}{
		{"zh-CN;q=0", localeEn},
		{"zh-CN;q=NaN", localeEn},
		{"zh-CN;q=Inf", localeEn},
		{"en;q=0, zh-CN;q=0.5", localeZhCN},
		{"zh-CN;q=0.4, en;q=0.8", localeEn},
	} {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.Header.Set("Accept-Language", tc.header)
		if got := requestLocale(req); got != tc.want {
			t.Fatalf("Accept-Language %q: got %q want %q", tc.header, got, tc.want)
		}
	}
}

func TestCanonicalHostPortIPv6Bracketed(t *testing.T) {
	if got := canonicalHostPort("http", "[::1]:80"); got != "[::1]" {
		t.Fatalf("expected [::1], got %q", got)
	}
	if got := canonicalHostPort("https", "[::1]:443"); got != "[::1]" {
		t.Fatalf("expected [::1], got %q", got)
	}
	if got := canonicalHostPort("http", "[::1]"); got != "[::1]" {
		t.Fatalf("expected [::1], got %q", got)
	}
	req := httptest.NewRequest(http.MethodPost, "http://[::1]/api/boards", nil)
	req.Host = "[::1]:80"
	if !isSameOriginHeader("http://[::1]", req, false) {
		t.Fatal("expected [::1] and [::1]:80 to match same-origin")
	}
}

func TestHandleEvents429ReturnsJSONContentType(t *testing.T) {
	app := NewApp(t.TempDir(), Options{})
	defer app.Close()
	for i := 0; i < maxSSEClientsPerUser; i++ {
		if _, _, ok := app.events.Subscribe("__root__"); !ok {
			t.Fatalf("subscribe %d failed", i)
		}
	}
	rec := httptest.NewRecorder()
	app.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/events", nil))
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429, got %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "application/json") {
		t.Fatalf("expected application/json Content-Type on 429, got %q", ct)
	}
}

func TestBootstrapKnownRevFastPathAndSourcesSSE(t *testing.T) {
	app := NewApp(t.TempDir(), Options{})
	defer app.Close()
	ch, unsub, ok := app.events.Subscribe("__root__")
	if !ok {
		t.Fatal("subscribe failed")
	}
	defer unsub()

	rec1 := httptest.NewRecorder()
	app.ServeHTTP(rec1, httptest.NewRequest(http.MethodGet, "/api/bootstrap", nil))
	var boot1 struct {
		Board struct {
			ID  string `json:"id"`
			Rev int    `json:"rev"`
		} `json:"board"`
	}
	if err := json.Unmarshal(rec1.Body.Bytes(), &boot1); err != nil {
		t.Fatalf("unmarshal boot1: %v", err)
	}

	rec2 := httptest.NewRecorder()
	req2 := httptest.NewRequest(http.MethodGet, "/api/bootstrap?knownBoardId="+boot1.Board.ID+"&knownRev=1", nil)
	app.ServeHTTP(rec2, req2)
	var boot2 struct {
		BoardUnchanged bool `json:"boardUnchanged"`
		Board          any  `json:"board"`
	}
	if err := json.Unmarshal(rec2.Body.Bytes(), &boot2); err != nil {
		t.Fatalf("unmarshal boot2: %v", err)
	}
	if !boot2.BoardUnchanged || boot2.Board != nil {
		t.Fatalf("expected unchanged fast-path, got %+v", boot2)
	}

	srcReq := httptest.NewRequest(http.MethodPost, "/api/boards/"+boot1.Board.ID+"/sources", bytes.NewBufferString(`{"content":"hello source","mode":"note"}`))
	srcReq.Header.Set("Content-Type", "application/json")
	recSrc := httptest.NewRecorder()
	app.ServeHTTP(recSrc, srcReq)
	if recSrc.Code != http.StatusCreated {
		t.Fatalf("add source failed: %d %s", recSrc.Code, recSrc.Body.String())
	}
	select {
	case ev := <-ch:
		if ev.Type != "board_updated" || ev.BoardID != boot1.Board.ID {
			t.Fatalf("unexpected source SSE event: %+v", ev)
		}
	case <-time.After(time.Second):
		t.Fatal("expected SSE event on board source add")
	}
}

func TestDiagnosticsPerUserIsolation(t *testing.T) {
	hash, err := auth.HashPassword("pw-123456")
	if err != nil {
		t.Fatalf("hash: %v", err)
	}
	cfg := auth.Config{
		Enabled:       true,
		Secret:        "0123456789abcdef0123456789abcdef",
		SessionTTLSec: 3600,
		Users: []auth.AuthUser{
			{ID: "alice", Label: "Alice", PasswordHash: hash},
			{ID: "bob", Label: "Bob", PasswordHash: hash},
		},
	}
	app := NewApp(t.TempDir(), Options{Auth: &cfg})
	defer app.Close()
	_, _ = app.getStorageForUser("bob")
	_, _, _ = app.events.Subscribe("bob")

	sess := auth.AuthenticateUser(cfg, "alice", "pw-123456")
	tok := auth.CreateSessionToken(cfg, *sess, time.Now())
	req := httptest.NewRequest(http.MethodGet, "/api/diagnostics", nil)
	req.Header.Set("Cookie", auth.CookieName+"="+tok)
	rec := httptest.NewRecorder()
	app.ServeHTTP(rec, req)
	var diag struct {
		SSEClients   int `json:"sseClients"`
		StoragePools int `json:"storagePools"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &diag); err != nil {
		t.Fatalf("unmarshal diag: %v", err)
	}
	if diag.SSEClients != 0 || diag.StoragePools != 1 {
		t.Fatalf("diagnostics leaked cross-user metrics: %+v", diag)
	}
}

func TestTruncateStrRuneSafe(t *testing.T) {
	s := "你好世界abc"
	got := truncateStr(s, 3)
	if got != "你好世" || !utf8.ValidString(got) {
		t.Fatalf("expected valid rune-truncated string, got %q", got)
	}
}

func FuzzRequestLocale(f *testing.F) {
	seeds := []string{
		"",
		"zh-CN,zh;q=0.9,en;q=0.8",
		"zh-CN;q=0, en;q=NaN",
		"fr-FR;q=1.0, en-US;q=0.5",
		"en;q=Inf",
	}
	for _, s := range seeds {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, raw string) {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.Header.Set("Accept-Language", raw)
		got := requestLocale(req)
		if got != localeEn && got != localeZhCN {
			t.Fatalf("unexpected locale %q for %q", got, raw)
		}
	})
}

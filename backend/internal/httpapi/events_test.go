package httpapi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/zongqir/deskflow/backend/internal/auth"
)

func TestEventsSSEBroadcastIsolationAndShutdown(t *testing.T) {
	hashA, _ := auth.HashPassword("pass-a")
	hashB, _ := auth.HashPassword("pass-b")
	cfg := auth.Config{
		Enabled: true,
		Secret:  "test-sse-secret-0123456789abcdef",
		Users: []auth.AuthUser{
			{ID: "alice", Label: "Alice", PasswordHash: hashA},
			{ID: "bob", Label: "Bob", PasswordHash: hashB},
		},
		SessionTTLSec: 3600,
	}
	app := NewApp(t.TempDir(), Options{Auth: &cfg})
	ts := httptest.NewServer(app)
	defer ts.Close()
	defer app.Close()

	// Unauthenticated SSE must be rejected with 401
	unauthResp, err := http.Get(ts.URL + "/api/events")
	if err != nil {
		t.Fatalf("unauth GET /api/events: %v", err)
	}
	unauthResp.Body.Close()
	if unauthResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth SSE, got %d", unauthResp.StatusCode)
	}

	cookieAlice := auth.CookieName + "=" + auth.CreateSessionToken(cfg, auth.SessionInfo{ID: "alice", Label: "Alice"}, time.Now())
	cookieBob := auth.CookieName + "=" + auth.CreateSessionToken(cfg, auth.SessionInfo{ID: "bob", Label: "Bob"}, time.Now())

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/events", nil)
	req.Header.Set("Cookie", cookieAlice)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("connect SSE: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 SSE, got %d", resp.StatusCode)
	}
	if !strings.Contains(resp.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("unexpected Content-Type: %s", resp.Header.Get("Content-Type"))
	}

	lines := make(chan string, 16)
	go func() {
		sc := bufio.NewScanner(resp.Body)
		for sc.Scan() {
			line := sc.Text()
			if line != "" {
				lines <- line
			}
		}
		close(lines)
	}()

	// Wait for initial connected comment
	select {
	case line := <-lines:
		if line != ": connected" {
			t.Fatalf("expected : connected, got %q", line)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for SSE connected handshake")
	}

	// Bob's board creation MUST NOT leak into Alice's SSE stream
	bobReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/boards", bytes.NewBufferString(`{"name":"BobBoard"}`))
	bobReq.Header.Set("Content-Type", "application/json")
	bobReq.Header.Set("Cookie", cookieBob)
	bobResp, err := http.DefaultClient.Do(bobReq)
	if err != nil || bobResp.StatusCode != http.StatusCreated {
		t.Fatalf("Bob create board failed: err=%v resp=%v", err, bobResp)
	}
	bobResp.Body.Close()

	// Alice's board creation MUST arrive on Alice's SSE stream
	aliceReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/boards", bytes.NewBufferString(`{"name":"AliceBoard"}`))
	aliceReq.Header.Set("Content-Type", "application/json")
	aliceReq.Header.Set("Cookie", cookieAlice)
	aliceResp, err := http.DefaultClient.Do(aliceReq)
	if err != nil || aliceResp.StatusCode != http.StatusCreated {
		t.Fatalf("Alice create board failed: err=%v resp=%v", err, aliceResp)
	}
	var created struct {
		Board struct {
			ID string `json:"id"`
		} `json:"board"`
	}
	_ = json.NewDecoder(aliceResp.Body).Decode(&created)
	aliceResp.Body.Close()

	select {
	case line := <-lines:
		if !strings.HasPrefix(line, "data: ") {
			t.Fatalf("expected SSE data line, got %q", line)
		}
		var ev BoardEvent
		if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &ev); err != nil {
			t.Fatalf("unmarshal event: %v", err)
		}
		if ev.Type != "boards_changed" || ev.BoardID != created.Board.ID {
			t.Fatalf("unexpected SSE event (possible cross-user leak?): %+v (want board %s)", ev, created.Board.ID)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for Alice SSE event")
	}

	// Closing app must immediately terminate active SSE stream
	app.Close()
	select {
	case _, open := <-lines:
		if open {
			// drain any remaining close
		}
	case <-time.After(2 * time.Second):
		t.Fatal("SSE stream did not close promptly on app.Close()")
	}
}

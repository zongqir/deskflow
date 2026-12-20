package httpapi

import (
	"bytes"
	"compress/gzip"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func makeGzipBytes(t *testing.T, raw []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	gw := gzip.NewWriter(&buf)
	if _, err := gw.Write(raw); err != nil {
		t.Fatalf("gzip write: %v", err)
	}
	if err := gw.Close(); err != nil {
		t.Fatalf("gzip close: %v", err)
	}
	return buf.Bytes()
}

func TestStaticHandlerEmbedFS(t *testing.T) {
	jsBody := []byte(`console.log("deskflow-embedded");`)
	jsGz := makeGzipBytes(t, jsBody)
	efs := fstest.MapFS{
		"index.html":            &fstest.MapFile{Data: []byte(`<!doctype html><script src="/assets/index-EMB123.js"></script>`)},
		"sw.js":                 &fstest.MapFile{Data: []byte(`const CACHE="deskflow-shell-EMB123";`)},
		"assets/index-EMB123.js":    &fstest.MapFile{Data: jsBody},
		"assets/index-EMB123.js.gz": &fstest.MapFile{Data: jsGz},
		"assets/index-EMB123.js.map": &fstest.MapFile{Data: []byte(`{}`)},
	}

	h := NewStaticHandlerWithFS("/nonexistent-dist-dir", efs)
	if tag := h.GetBuildTag(); tag != "EMB123" {
		t.Fatalf("GetBuildTag() = %q, want EMB123", tag)
	}

	// 1. Shell & SW return 200 with full anti-cache headers
	for _, p := range []string{"/", "/sw.js", "/some/spa/route"} {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		rr := httptest.NewRecorder()
		h.ServeStatic(rr, req, p)
		if rr.Code != http.StatusOK {
			t.Fatalf("%s returned %d, want 200", p, rr.Code)
		}
		if !strings.Contains(rr.Header().Get("Cache-Control"), "no-store") {
			t.Fatalf("%s Cache-Control missing no-store: %q", p, rr.Header().Get("Cache-Control"))
		}
		if rr.Header().Get("CDN-Cache-Control") != "no-store" || rr.Header().Get("Cloudflare-CDN-Cache-Control") != "no-store" {
			t.Fatalf("%s missing CDN anti-cache headers", p)
		}
	}

	// 2. Hashed asset serves precompressed gzip + immutable + ETag/304
	reqGz := httptest.NewRequest(http.MethodGet, "/assets/index-EMB123.js", nil)
	reqGz.Header.Set("Accept-Encoding", "gzip")
	rrGz := httptest.NewRecorder()
	h.ServeStatic(rrGz, reqGz, "/assets/index-EMB123.js")
	if rrGz.Code != http.StatusOK {
		t.Fatalf("asset gz returned %d, want 200", rrGz.Code)
	}
	if rrGz.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected Content-Encoding gzip, got %q", rrGz.Header().Get("Content-Encoding"))
	}
	if !strings.Contains(rrGz.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("expected immutable Cache-Control, got %q", rrGz.Header().Get("Cache-Control"))
	}
	etag := rrGz.Header().Get("ETag")
	if etag == "" {
		t.Fatal("expected ETag on hashed asset")
	}

	req304 := httptest.NewRequest(http.MethodGet, "/assets/index-EMB123.js", nil)
	req304.Header.Set("Accept-Encoding", "gzip")
	req304.Header.Set("If-None-Match", etag)
	rr304 := httptest.NewRecorder()
	h.ServeStatic(rr304, req304, "/assets/index-EMB123.js")
	if rr304.Code != http.StatusNotModified {
		t.Fatalf("expected 304 on matching ETag, got %d", rr304.Code)
	}

	// 3. Source maps rejected with 404
	reqMap := httptest.NewRequest(http.MethodGet, "/assets/index-EMB123.js.map", nil)
	rrMap := httptest.NewRecorder()
	h.ServeStatic(rrMap, reqMap, "/assets/index-EMB123.js.map")
	if rrMap.Code != http.StatusNotFound {
		t.Fatalf(".map returned %d, want 404", rrMap.Code)
	}

	// 4. Path traversal rejected with 403
	for _, bad := range []string{"/../../etc/passwd", "/a\\b", "/a\x00b"} {
		reqBad := httptest.NewRequest(http.MethodGet, "/", nil)
		rrBad := httptest.NewRecorder()
		h.ServeStatic(rrBad, reqBad, bad)
		if rrBad.Code != http.StatusForbidden {
			t.Fatalf("bad path %q returned %d, want 403", bad, rrBad.Code)
		}
	}
}

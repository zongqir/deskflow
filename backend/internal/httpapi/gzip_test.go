package httpapi

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHTTPGzipCompressionPolicy(t *testing.T) {
	distDir := t.TempDir()
	assetsDir := filepath.Join(distDir, "assets")
	if err := os.MkdirAll(assetsDir, 0o755); err != nil {
		t.Fatalf("mkdir assets: %v", err)
	}
	largeJS := strings.Repeat("export const deskflowSamplePayload = 'compressible-text-segment';\n", 80)
	if err := os.WriteFile(filepath.Join(assetsDir, "index-testgzip1.js"), []byte(largeJS), 0o644); err != nil {
		t.Fatalf("write js: %v", err)
	}
	if err := os.WriteFile(filepath.Join(distDir, "index.html"), []byte(`<script type="module" src="/assets/index-testgzip1.js"></script>`), 0o644); err != nil {
		t.Fatalf("write html: %v", err)
	}

	app := NewApp(t.TempDir(), Options{DistDir: distDir})
	defer app.Close()

	// 1. Large JS asset with Accept-Encoding: gzip -> compressed & decodable
	reqJS := httptest.NewRequest(http.MethodGet, "/assets/index-testgzip1.js", nil)
	reqJS.Header.Set("Accept-Encoding", "gzip, deflate")
	recJS := httptest.NewRecorder()
	app.ServeHTTP(recJS, reqJS)
	if recJS.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", recJS.Code)
	}
	if recJS.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected Content-Encoding: gzip, got %q", recJS.Header().Get("Content-Encoding"))
	}
	if !strings.HasPrefix(recJS.Header().Get("ETag"), "W/") {
		t.Fatalf("dynamic gzip must weaken strong ETag, got %q", recJS.Header().Get("ETag"))
	}
	if !strings.Contains(recJS.Header().Get("Vary"), "Accept-Encoding") {
		t.Fatalf("expected Vary: Accept-Encoding, got %q", recJS.Header().Get("Vary"))
	}
	gr, err := gzip.NewReader(bytes.NewReader(recJS.Body.Bytes()))
	if err != nil {
		t.Fatalf("gzip reader: %v", err)
	}
	decoded, err := io.ReadAll(gr)
	_ = gr.Close()
	if err != nil || string(decoded) != largeJS {
		t.Fatalf("decoded gzip asset mismatch (err=%v, len=%d vs %d)", err, len(decoded), len(largeJS))
	}

	// 2. Conditional 304 on hashed asset still returns 304 without gzip encoding
	etag := recJS.Header().Get("ETag")
	req304 := httptest.NewRequest(http.MethodGet, "/assets/index-testgzip1.js", nil)
	req304.Header.Set("Accept-Encoding", "gzip")
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	app.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified {
		t.Fatalf("expected 304 Not Modified, got %d", rec304.Code)
	}
	if rec304.Header().Get("Content-Encoding") != "" {
		t.Fatalf("304 must not carry Content-Encoding, got %q", rec304.Header().Get("Content-Encoding"))
	}

	// 3. Small JSON (/api/health) stays uncompressed
	reqSmall := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	reqSmall.Header.Set("Accept-Encoding", "gzip")
	recSmall := httptest.NewRecorder()
	app.ServeHTTP(recSmall, reqSmall)
	if recSmall.Header().Get("Content-Encoding") != "" {
		t.Fatalf("small response should not be gzipped, got %q", recSmall.Header().Get("Content-Encoding"))
	}

	// 4. Large API JSON response compresses cleanly
	reqCreate := httptest.NewRequest(http.MethodPost, "/api/boards", bytes.NewBufferString(`{"name":"大盘压缩测试"}`))
	reqCreate.Header.Set("Content-Type", "application/json")
	recCreate := httptest.NewRecorder()
	app.ServeHTTP(recCreate, reqCreate)
	var created struct {
		Board struct {
			ID string `json:"id"`
		} `json:"board"`
	}
	_ = json.Unmarshal(recCreate.Body.Bytes(), &created)
	bigPayload := `{"name":"大盘压缩测试","root":{"nodes":[`
	for i := 0; i < 20; i++ {
		if i > 0 {
			bigPayload += ","
		}
		bigPayload += `{"id":"n` + string(rune('a'+i)) + `","title":"节点标题","html":"<p>这是一段重复用于测试 HTTP gzip 响应压缩的卡片内容文本</p>","x":0,"y":0,"weight":0,"flow":"none","done":false}`
	}
	bigPayload += `],"edges":[]}}`
	reqSave := httptest.NewRequest(http.MethodPut, "/api/boards/"+created.Board.ID, bytes.NewBufferString(bigPayload))
	reqSave.Header.Set("Content-Type", "application/json")
	recSave := httptest.NewRecorder()
	app.ServeHTTP(recSave, reqSave)
	if recSave.Code != http.StatusOK {
		t.Fatalf("save large board: %d %s", recSave.Code, recSave.Body.String())
	}

	reqGet := httptest.NewRequest(http.MethodGet, "/api/boards/"+created.Board.ID, nil)
	reqGet.Header.Set("Accept-Encoding", "gzip")
	recGet := httptest.NewRecorder()
	app.ServeHTTP(recGet, reqGet)
	if recGet.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("large board JSON should be gzipped, got %q", recGet.Header().Get("Content-Encoding"))
	}

	// 5. /api/export.zip must NEVER be double-compressed
	reqZip := httptest.NewRequest(http.MethodGet, "/api/export.zip", nil)
	reqZip.Header.Set("Accept-Encoding", "gzip")
	recZip := httptest.NewRecorder()
	app.ServeHTTP(recZip, reqZip)
	if recZip.Code != http.StatusOK || recZip.Header().Get("Content-Encoding") != "" {
		t.Fatalf("export.zip must not be double gzipped: code=%d enc=%q", recZip.Code, recZip.Header().Get("Content-Encoding"))
	}

	// 6. Pre-compressed .gz asset is streamed directly, 304 omits Content-Encoding, direct .gz URL returns 404
	var gzBuf bytes.Buffer
	zw := gzip.NewWriter(&gzBuf)
	_, _ = zw.Write([]byte(largeJS))
	_ = zw.Close()
	if err := os.WriteFile(filepath.Join(assetsDir, "precomp-abc123.js"), []byte(largeJS), 0o644); err != nil {
		t.Fatalf("write precomp js: %v", err)
	}
	if err := os.WriteFile(filepath.Join(assetsDir, "precomp-abc123.js.gz"), gzBuf.Bytes(), 0o644); err != nil {
		t.Fatalf("write precomp gz: %v", err)
	}

	reqPre := httptest.NewRequest(http.MethodGet, "/assets/precomp-abc123.js", nil)
	reqPre.Header.Set("Accept-Encoding", "gzip")
	recPre := httptest.NewRecorder()
	app.ServeHTTP(recPre, reqPre)
	if recPre.Code != http.StatusOK {
		t.Fatalf("precomp 200 expected, got %d", recPre.Code)
	}
	if recPre.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("precomp expected gzip encoding, got %q", recPre.Header().Get("Content-Encoding"))
	}
	if recPre.Header().Get("ETag") != `"df-precomp-abc123.js-gz"` {
		t.Fatalf("precomp unexpected ETag: %q", recPre.Header().Get("ETag"))
	}
	if !bytes.Equal(recPre.Body.Bytes(), gzBuf.Bytes()) {
		t.Fatalf("expected precompressed bytes to be streamed verbatim")
	}

	reqPre304 := httptest.NewRequest(http.MethodGet, "/assets/precomp-abc123.js", nil)
	reqPre304.Header.Set("Accept-Encoding", "gzip")
	reqPre304.Header.Set("If-None-Match", recPre.Header().Get("ETag"))
	recPre304 := httptest.NewRecorder()
	app.ServeHTTP(recPre304, reqPre304)
	if recPre304.Code != http.StatusNotModified || recPre304.Header().Get("Content-Encoding") != "" {
		t.Fatalf("precomp 304 expected without Content-Encoding, got %d enc=%q", recPre304.Code, recPre304.Header().Get("Content-Encoding"))
	}

	reqDirectGz := httptest.NewRequest(http.MethodGet, "/assets/precomp-abc123.js.gz", nil)
	recDirectGz := httptest.NewRecorder()
	app.ServeHTTP(recDirectGz, reqDirectGz)
	if recDirectGz.Code != http.StatusNotFound {
		t.Fatalf("direct .gz request must return 404, got %d", recDirectGz.Code)
	}

	// 7. Pre-compressed .br asset takes precedence over .gz, supports 304, falls back to gzip, and blocks direct .br
	brPayload := []byte("fake-brotli-stream-for-static-serving-test")
	if err := os.WriteFile(filepath.Join(assetsDir, "precomp-abc123.js.br"), brPayload, 0o644); err != nil {
		t.Fatalf("write precomp br: %v", err)
	}
	reqBr := httptest.NewRequest(http.MethodGet, "/assets/precomp-abc123.js", nil)
	reqBr.Header.Set("Accept-Encoding", "gzip, deflate, br")
	recBr := httptest.NewRecorder()
	app.ServeHTTP(recBr, reqBr)
	if recBr.Code != http.StatusOK || recBr.Header().Get("Content-Encoding") != "br" {
		t.Fatalf("expected 200 Content-Encoding: br, got %d enc=%q", recBr.Code, recBr.Header().Get("Content-Encoding"))
	}
	if recBr.Header().Get("ETag") != `"df-precomp-abc123.js-br"` || !bytes.Equal(recBr.Body.Bytes(), brPayload) {
		t.Fatalf("unexpected brotli ETag=%q or body mismatch", recBr.Header().Get("ETag"))
	}
	reqBr304 := httptest.NewRequest(http.MethodGet, "/assets/precomp-abc123.js", nil)
	reqBr304.Header.Set("Accept-Encoding", "br")
	reqBr304.Header.Set("If-None-Match", `"df-precomp-abc123.js-br"`)
	recBr304 := httptest.NewRecorder()
	app.ServeHTTP(recBr304, reqBr304)
	if recBr304.Code != http.StatusNotModified || recBr304.Header().Get("Content-Encoding") != "" {
		t.Fatalf("expected brotli 304 without Content-Encoding, got %d enc=%q", recBr304.Code, recBr304.Header().Get("Content-Encoding"))
	}
	reqBrFallback := httptest.NewRequest(http.MethodGet, "/assets/precomp-abc123.js", nil)
	reqBrFallback.Header.Set("Accept-Encoding", "gzip")
	recBrFallback := httptest.NewRecorder()
	app.ServeHTTP(recBrFallback, reqBrFallback)
	if recBrFallback.Code != http.StatusOK || recBrFallback.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip fallback, got %d enc=%q", recBrFallback.Code, recBrFallback.Header().Get("Content-Encoding"))
	}
	reqDirectBr := httptest.NewRequest(http.MethodGet, "/assets/precomp-abc123.js.br", nil)
	recDirectBr := httptest.NewRecorder()
	app.ServeHTTP(recDirectBr, reqDirectBr)
	if recDirectBr.Code != http.StatusNotFound {
		t.Fatalf("direct .br request must return 404, got %d", recDirectBr.Code)
	}
}

package httpapi

import (
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

var (
	indexBundleRe = regexp.MustCompile(`assets/index-([A-Za-z0-9_-]+)\.js`)
	mimeTypes     = map[string]string{
		".html":        "text/html; charset=utf-8",
		".js":          "application/javascript; charset=utf-8",
		".css":         "text/css; charset=utf-8",
		".svg":         "image/svg+xml",
		".json":        "application/json; charset=utf-8",
		".png":         "image/png",
		".ico":         "image/x-icon",
		".woff2":       "font/woff2",
		".webmanifest": "application/manifest+json; charset=utf-8",
	}
)

type StaticHandler struct {
	distDir      string
	distPrefix   string
	assetsPrefix string
	embedFS      fs.FS
	mu           sync.Mutex
	cachedTag    string
	tagCheckedAt time.Time
}

func NewStaticHandler(distDir string) *StaticHandler {
	return NewStaticHandlerWithFS(distDir, nil)
}

func NewStaticHandlerWithFS(distDir string, embedFS fs.FS) *StaticHandler {
	if distDir == "" && embedFS == nil {
		return nil
	}
	var abs, prefix, assetsPrefix string
	if distDir != "" {
		var err error
		abs, err = filepath.Abs(distDir)
		if err != nil {
			abs = filepath.Clean(distDir)
		}
		prefix = abs
		if !strings.HasSuffix(prefix, string(filepath.Separator)) {
			prefix += string(filepath.Separator)
		}
		assetsPrefix = filepath.Join(abs, "assets") + string(filepath.Separator)
	}
	return &StaticHandler{
		distDir:      abs,
		distPrefix:   prefix,
		assetsPrefix: assetsPrefix,
		embedFS:      embedFS,
	}
}

func (s *StaticHandler) hasDiskIndex() bool {
	if s.distDir == "" {
		return false
	}
	st, err := os.Stat(filepath.Join(s.distDir, "index.html"))
	return err == nil && !st.IsDir()
}

func (s *StaticHandler) GetBuildTag() string {
	if s == nil {
		return "dev"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cachedTag != "" && time.Since(s.tagCheckedAt) < 10*time.Second {
		return s.cachedTag
	}
	s.tagCheckedAt = time.Now()
	var raw []byte
	var err error
	if s.hasDiskIndex() {
		raw, err = os.ReadFile(filepath.Join(s.distDir, "index.html"))
	} else if s.embedFS != nil {
		raw, err = fs.ReadFile(s.embedFS, "index.html")
	} else {
		raw, err = os.ReadFile(filepath.Join(s.distDir, "index.html"))
	}
	if err != nil {
		s.cachedTag = "dev"
		return s.cachedTag
	}
	if m := indexBundleRe.FindSubmatch(raw); len(m) == 2 {
		s.cachedTag = string(m[1])
	} else {
		s.cachedTag = "dev"
	}
	return s.cachedTag
}

func (s *StaticHandler) ServeStatic(w http.ResponseWriter, r *http.Request, decodedPath string) {
	if s == nil {
		http.Error(w, "API-only mode (no static distDir mounted).", http.StatusNotFound)
		return
	}
	if strings.ContainsRune(decodedPath, '\x00') || strings.ContainsRune(decodedPath, '\\') {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	if s.embedFS != nil && !s.hasDiskIndex() {
		s.serveEmbed(w, r, decodedPath)
		return
	}
	if s.distDir == "" {
		http.Error(w, "API-only mode (no static distDir mounted).", http.StatusNotFound)
		return
	}

	rel := strings.TrimLeft(decodedPath, "/")
	if rel == "" {
		rel = "index.html"
	}
	lowerRel := strings.ToLower(rel)
	if strings.HasSuffix(lowerRel, ".map") || strings.HasSuffix(lowerRel, ".gz") || strings.HasSuffix(lowerRel, ".br") {
		http.NotFound(w, r)
		return
	}
	resolved := filepath.Clean(filepath.Join(s.distDir, rel))
	if resolved != s.distDir && !strings.HasPrefix(resolved, s.distPrefix) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	target := resolved
	if st, err := os.Stat(target); err == nil {
		if st.IsDir() {
			target = filepath.Join(target, "index.html")
		}
	} else {
		target = filepath.Join(s.distDir, "index.html")
	}

	f, err := os.Open(target)
	if err != nil {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte("Frontend not built yet. Run `npm run build` or `npm run dev`."))
		return
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil || fi.IsDir() {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte("Frontend not built yet. Run `npm run build` or `npm run dev`."))
		return
	}

	ext := strings.ToLower(filepath.Ext(target))
	ct := mimeTypes[ext]
	if ct == "" {
		ct = "application/octet-stream"
	}
	isSW := filepath.Base(target) == "sw.js"
	isHashedAsset := strings.HasPrefix(target, s.assetsPrefix)
	noStore := ext == ".html" || ext == ".webmanifest" || isSW

	w.Header().Set("Content-Type", ct)
	if noStore {
		w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
		w.Header().Set("CDN-Cache-Control", "no-store")
		w.Header().Set("Cloudflare-CDN-Cache-Control", "no-store")
		w.Header().Set("Pragma", "no-cache")
		// Zero modtime prevents 304 conditional cache reuse on shell/SW entrypoints.
		http.ServeContent(w, r, filepath.Base(target), time.Time{}, f)
		return
	}
	if isHashedAsset {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		if r.Method != http.MethodHead && r.Header.Get("Range") == "" {
			for _, candidate := range []struct {
				enc    string
				ext    string
				suffix string
			}{
				{enc: "br", ext: ".br", suffix: "br"},
				{enc: "gzip", ext: ".gz", suffix: "gz"},
			} {
				if !clientAcceptsEncoding(r, candidate.enc) {
					continue
				}
				prePath := target + candidate.ext
				preFile, err := os.Open(prePath)
				if err != nil {
					continue
				}
				preInfo, statErr := preFile.Stat()
				if statErr != nil || preInfo.IsDir() {
					_ = preFile.Close()
					continue
				}
				defer preFile.Close()
				preEtag := fmt.Sprintf(`"df-%s-%s"`, filepath.Base(target), candidate.suffix)
				w.Header().Set("ETag", preEtag)
				w.Header().Add("Vary", "Accept-Encoding")
				if etagMatches(r.Header.Get("If-None-Match"), preEtag) {
					w.WriteHeader(http.StatusNotModified)
					return
				}
				w.Header().Set("Content-Encoding", candidate.enc)
				http.ServeContent(w, r, filepath.Base(target), preInfo.ModTime(), preFile)
				return
			}
		}
		w.Header().Set("ETag", fmt.Sprintf(`"df-%s"`, filepath.Base(target)))
	} else {
		w.Header().Set("Cache-Control", "public, max-age=3600")
		w.Header().Set("ETag", fmt.Sprintf(`"df-%x-%x"`, fi.Size(), fi.ModTime().UnixNano()))
	}
	http.ServeContent(w, r, filepath.Base(target), fi.ModTime(), f)
}

func etagMatches(ifNoneMatch, etag string) bool {
	if ifNoneMatch == "" || etag == "" {
		return false
	}
	norm := strings.TrimPrefix(etag, "W/")
	for _, part := range strings.Split(ifNoneMatch, ",") {
		cand := strings.TrimSpace(part)
		if cand == "*" || strings.TrimPrefix(cand, "W/") == norm {
			return true
		}
	}
	return false
}

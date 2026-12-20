package httpapi

import (
	"bytes"
	"fmt"
	"io/fs"
	"net/http"
	"path"
	"strings"
	"time"
)

func (s *StaticHandler) serveEmbed(w http.ResponseWriter, r *http.Request, decodedPath string) {
	rel := strings.TrimLeft(decodedPath, "/")
	if rel == "" {
		rel = "index.html"
	}
	lowerRel := strings.ToLower(rel)
	if strings.HasSuffix(lowerRel, ".map") || strings.HasSuffix(lowerRel, ".gz") || strings.HasSuffix(lowerRel, ".br") {
		http.NotFound(w, r)
		return
	}

	const sentinel = "/__deskflow_root__"
	joined := path.Clean(sentinel + "/" + rel)
	if joined != sentinel && !strings.HasPrefix(joined, sentinel+"/") {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	cleanRel := strings.TrimPrefix(joined, sentinel)
	cleanRel = strings.TrimLeft(cleanRel, "/")
	if cleanRel == "" {
		cleanRel = "index.html"
	}

	target := cleanRel
	if st, err := fs.Stat(s.embedFS, target); err == nil {
		if st.IsDir() {
			target = path.Join(target, "index.html")
		}
	} else {
		target = "index.html"
	}

	data, err := fs.ReadFile(s.embedFS, target)
	if err != nil {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte("Frontend not embedded or built yet."))
		return
	}

	baseName := path.Base(target)
	ext := strings.ToLower(path.Ext(target))
	ct := mimeTypes[ext]
	if ct == "" {
		ct = "application/octet-stream"
	}
	isSW := baseName == "sw.js"
	isHashedAsset := strings.HasPrefix(target, "assets/")
	noStore := ext == ".html" || ext == ".webmanifest" || isSW

	w.Header().Set("Content-Type", ct)
	if noStore {
		w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
		w.Header().Set("CDN-Cache-Control", "no-store")
		w.Header().Set("Cloudflare-CDN-Cache-Control", "no-store")
		w.Header().Set("Pragma", "no-cache")
		http.ServeContent(w, r, baseName, time.Time{}, bytes.NewReader(data))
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
				preData, preErr := fs.ReadFile(s.embedFS, target+candidate.ext)
				if preErr != nil {
					continue
				}
				preEtag := fmt.Sprintf(`"df-%s-%s"`, baseName, candidate.suffix)
				w.Header().Set("ETag", preEtag)
				w.Header().Add("Vary", "Accept-Encoding")
				if etagMatches(r.Header.Get("If-None-Match"), preEtag) {
					w.WriteHeader(http.StatusNotModified)
					return
				}
				w.Header().Set("Content-Encoding", candidate.enc)
				http.ServeContent(w, r, baseName, time.Time{}, bytes.NewReader(preData))
				return
			}
		}
		etag := fmt.Sprintf(`"df-%s"`, baseName)
		w.Header().Set("ETag", etag)
		if etagMatches(r.Header.Get("If-None-Match"), etag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		http.ServeContent(w, r, baseName, time.Time{}, bytes.NewReader(data))
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=3600")
	etag := fmt.Sprintf(`"df-emb-%x-%s"`, len(data), baseName)
	w.Header().Set("ETag", etag)
	if etagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	http.ServeContent(w, r, baseName, time.Time{}, bytes.NewReader(data))
}

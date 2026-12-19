package httpapi

import (
	"compress/gzip"
	"io"
	"mime"
	"net/http"
	"strings"
	"sync"
)

const gzipMinBytes = 1024

var gzipWriterPool = sync.Pool{
	New: func() any {
		w, _ := gzip.NewWriterLevel(io.Discard, gzip.DefaultCompression)
		return w
	},
}

func clientAcceptsEncoding(r *http.Request, target string) bool {
	ae := r.Header.Get("Accept-Encoding")
	if ae == "" {
		return false
	}
	for _, part := range strings.Split(ae, ",") {
		p := strings.TrimSpace(part)
		if p == "" {
			continue
		}
		segs := strings.Split(p, ";")
		enc := strings.ToLower(strings.TrimSpace(segs[0]))
		if enc != target {
			continue
		}
		rejected := false
		for _, param := range segs[1:] {
			kv := strings.SplitN(strings.TrimSpace(param), "=", 2)
			if len(kv) == 2 && strings.EqualFold(strings.TrimSpace(kv[0]), "q") {
				q := strings.TrimSpace(kv[1])
				if q == "0" || q == "0.0" || q == "0.00" || q == "0.000" {
					rejected = true
				}
			}
		}
		if !rejected {
			return true
		}
	}
	return false
}

func clientAcceptsGzip(r *http.Request) bool {
	return clientAcceptsEncoding(r, "gzip")
}

func isCompressibleContentType(ct string) bool {
	if ct == "" {
		return false
	}
	mt, _, err := mime.ParseMediaType(ct)
	if err != nil {
		mt = strings.ToLower(strings.TrimSpace(strings.SplitN(ct, ";", 2)[0]))
	} else {
		mt = strings.ToLower(mt)
	}
	if strings.HasPrefix(mt, "text/") && mt != "text/event-stream" {
		return true
	}
	switch mt {
	case "application/json",
		"application/javascript",
		"application/manifest+json",
		"image/svg+xml":
		return true
	default:
		return false
	}
}

func shouldBypassGzip(r *http.Request) bool {
	if r.Method == http.MethodHead || r.Method == http.MethodOptions {
		return true
	}
	if r.Header.Get("Range") != "" || r.Header.Get("Upgrade") != "" {
		return true
	}
	p := r.URL.Path
	if p == "/api/events" || p == "/api/export.zip" {
		return true
	}
	return !clientAcceptsGzip(r)
}

type gzipResponseWriter struct {
	http.ResponseWriter
	status      int
	wroteHeader bool
	decided     bool
	useGzip     bool
	buf         []byte
	gz          *gzip.Writer
}

func (g *gzipResponseWriter) WriteHeader(code int) {
	if g.wroteHeader {
		return
	}
	g.status = code
	g.wroteHeader = true

	// Status codes with no body or existing encoding bypass buffering immediately.
	if code < 200 || code == http.StatusNoContent || code == http.StatusNotModified ||
		g.Header().Get("Content-Encoding") != "" {
		g.decided = true
		g.useGzip = false
		g.ResponseWriter.WriteHeader(code)
		return
	}
	if !isCompressibleContentType(g.Header().Get("Content-Type")) {
		g.decided = true
		g.useGzip = false
		g.ResponseWriter.WriteHeader(code)
		return
	}
	g.Header().Add("Vary", "Accept-Encoding")
}

func (g *gzipResponseWriter) startGzip() error {
	g.decided = true
	g.useGzip = true
	h := g.Header()
	h.Del("Content-Length")
	if etag := h.Get("ETag"); etag != "" && !strings.HasPrefix(etag, "W/") {
		h.Set("ETag", "W/"+etag)
	}
	h.Set("Content-Encoding", "gzip")
	if !g.wroteHeader {
		g.status = http.StatusOK
		g.wroteHeader = true
	}
	g.ResponseWriter.WriteHeader(g.status)
	zw := gzipWriterPool.Get().(*gzip.Writer)
	zw.Reset(g.ResponseWriter)
	g.gz = zw
	if len(g.buf) > 0 {
		_, err := g.gz.Write(g.buf)
		g.buf = nil
		return err
	}
	return nil
}

func (g *gzipResponseWriter) Write(p []byte) (int, error) {
	if !g.wroteHeader {
		if g.Header().Get("Content-Type") == "" {
			g.Header().Set("Content-Type", http.DetectContentType(p))
		}
		g.WriteHeader(http.StatusOK)
	}
	if g.decided {
		if g.useGzip {
			return g.gz.Write(p)
		}
		return g.ResponseWriter.Write(p)
	}
	g.buf = append(g.buf, p...)
	if len(g.buf) >= gzipMinBytes {
		if err := g.startGzip(); err != nil {
			return 0, err
		}
	}
	return len(p), nil
}

func (g *gzipResponseWriter) Close() {
	if g.gz != nil {
		_ = g.gz.Close()
		g.gz.Reset(io.Discard)
		gzipWriterPool.Put(g.gz)
		g.gz = nil
		return
	}
	if !g.decided && g.wroteHeader {
		g.decided = true
		g.useGzip = false
		g.ResponseWriter.WriteHeader(g.status)
		if len(g.buf) > 0 {
			_, _ = g.ResponseWriter.Write(g.buf)
			g.buf = nil
		}
	}
}

func (g *gzipResponseWriter) Unwrap() http.ResponseWriter {
	return g.ResponseWriter
}

func serveWithGzip(w http.ResponseWriter, r *http.Request, next func(http.ResponseWriter, *http.Request)) {
	if shouldBypassGzip(r) {
		next(w, r)
		return
	}
	gw := &gzipResponseWriter{ResponseWriter: w, status: http.StatusOK}
	defer gw.Close()
	next(gw, r)
}

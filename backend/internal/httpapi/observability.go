package httpapi

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"runtime/debug"
	"time"
)

type reqIDCtxKey struct{}

func newRequestID() string {
	var b [6]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func withRequestID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, reqIDCtxKey{}, id)
}

func requestIDFromContext(ctx context.Context) string {
	if id, ok := ctx.Value(reqIDCtxKey{}).(string); ok {
		return id
	}
	return ""
}

func defaultLogger() *slog.Logger {
	return slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
}

type statusRecorder struct {
	http.ResponseWriter
	status int
	bytes  int
	wrote  bool
}

func (sr *statusRecorder) WriteHeader(code int) {
	if !sr.wrote {
		sr.status = code
		sr.wrote = true
		sr.ResponseWriter.WriteHeader(code)
	}
}

func (sr *statusRecorder) Write(p []byte) (int, error) {
	if !sr.wrote {
		sr.WriteHeader(http.StatusOK)
	}
	n, err := sr.ResponseWriter.Write(p)
	sr.bytes += n
	return n, err
}

func (sr *statusRecorder) Unwrap() http.ResponseWriter {
	return sr.ResponseWriter
}

func (a *App) serveWithObservability(w http.ResponseWriter, r *http.Request, next func(http.ResponseWriter, *http.Request)) {
	start := time.Now()
	reqID := newRequestID()
	w.Header().Set("X-Request-Id", reqID)
	r = r.WithContext(withRequestID(r.Context(), reqID))
	rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}

	defer func() {
		if panicVal := recover(); panicVal != nil {
			a.logger.Error("http handler panic recovered",
				"req_id", reqID,
				"method", r.Method,
				"path", r.URL.Path,
				"client_ip", a.clientIP(r),
				"panic", panicVal,
				"stack", string(debug.Stack()),
			)
			if !rec.wrote {
				writeJSON(rec, r, http.StatusInternalServerError, map[string]string{
					"error":     localizedMsg(r, "Internal server error—please try again later", "服务器内部错误，请稍后重试"),
					"requestId": reqID,
				})
			}
			return
		}
		durMs := time.Since(start).Milliseconds()
		isHealthOK := r.URL.Path == "/api/health" && rec.status < 400 && durMs < 200
		if isHealthOK {
			return
		}
		isAPI := len(r.URL.Path) >= 4 && r.URL.Path[:4] == "/api"
		if !isAPI && rec.status < 400 && durMs < 500 {
			return
		}
		level := slog.LevelInfo
		if rec.status >= 500 {
			level = slog.LevelError
		} else if rec.status >= 400 || (durMs >= 1000 && r.URL.Path != "/api/events") {
			level = slog.LevelWarn
		}
		a.logger.Log(r.Context(), level, "http_request",
			"req_id", reqID,
			"method", r.Method,
			"path", r.URL.Path,
			"status", rec.status,
			"bytes", rec.bytes,
			"duration_ms", durMs,
			"client_ip", a.clientIP(r),
		)
	}()

	next(rec, r)
}

type clientErrorReport struct {
	Scope    string `json:"scope"`
	Message  string `json:"message"`
	Stack    string `json:"stack"`
	BuildTag string `json:"buildTag"`
	Route    string `json:"route"`
}

func truncateStr(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max])
}

func (a *App) handleClientError(w http.ResponseWriter, r *http.Request) {
	if a.requireStorage(w, r) == nil {
		return
	}
	ip := a.clientIP(r)
	now := time.Now()
	if allowed, retrySec := a.clientErrLimiter.Check(ip, now); !allowed {
		w.Header().Set("Retry-After", fmt.Sprintf("%d", retrySec))
		writeJSON(w, r, http.StatusTooManyRequests, map[string]string{"error": "Too many error reports"})
		return
	}
	a.clientErrLimiter.RecordFailure(ip, now)

	r.Body = http.MaxBytesReader(w, r.Body, 8*1024)
	var body clientErrorReport
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(&body); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeJSON(w, r, http.StatusRequestEntityTooLarge, map[string]string{"error": "Payload too large"})
			return
		}
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": "Invalid JSON"})
		return
	}
	a.logger.Error("client_runtime_error",
		"req_id", requestIDFromContext(r.Context()),
		"client_ip", ip,
		"scope", truncateStr(body.Scope, 64),
		"message", truncateStr(body.Message, 512),
		"stack", truncateStr(body.Stack, 4096),
		"build_tag", truncateStr(body.BuildTag, 64),
		"route", truncateStr(body.Route, 256),
	)
	w.WriteHeader(http.StatusNoContent)
}

package httpapi

import (
	"fmt"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/auth"
)

func (a *App) handleHealth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-DeskFlow-Build", a.getBuildTag())
	writeJSON(w, r, http.StatusOK, map[string]bool{"ok": true})
}

func (a *App) handleAuthMe(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-DeskFlow-Build", a.getBuildTag())
	cfg := a.currentAuthCfg()
	if !cfg.Enabled {
		writeJSON(w, r, http.StatusOK, map[string]any{
			"authEnabled":   false,
			"authenticated": true,
			"user":          nil,
		})
		return
	}
	session, blocked := a.authenticateRequest(w, r)
	if blocked {
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{
		"authEnabled":   true,
		"authenticated": session != nil,
		"user":          session,
	})
}

type loginReq struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func (a *App) handleAuthLogin(w http.ResponseWriter, r *http.Request) {
	cfg := a.currentAuthCfg()
	if !cfg.Enabled {
		writeJSON(w, r, http.StatusOK, map[string]any{"ok": true, "user": nil})
		return
	}

	ip := a.clientIP(r)
	now := time.Now()
	if allowed, retrySec := a.rateLimiter.Check(ip, now); !allowed {
		mins := int(math.Max(1, math.Ceil(float64(retrySec)/60.0)))
		w.Header().Set("Retry-After", fmt.Sprintf("%d", retrySec))
		writeJSON(w, r, http.StatusTooManyRequests, map[string]any{
			"error": localizedMsg(
				r,
				fmt.Sprintf("Too many attempts—try again in %d min", mins),
				fmt.Sprintf("尝试次数过多，请 %d 分钟后再试", mins),
			),
			"retryAfterSec": retrySec,
		})
		return
	}

	var body loginReq
	if status, msg := decodeJSONBodyWithLimit(w, r, &body, false, false, maxLoginBodyBytes); status != 0 {
		a.rateLimiter.RecordFailure(ip, time.Now())
		writeJSON(w, r, status, map[string]string{"error": msg})
		return
	}

	username := strings.TrimSpace(body.Username)
	if username == "" || body.Password == "" || len(username) > 64 || len(body.Password) > 256 {
		a.rateLimiter.RecordFailure(ip, time.Now())
		writeJSON(w, r, http.StatusBadRequest, map[string]string{
			"error": localizedMsg(r, "Enter your username and password", "请输入账号和密码"),
		})
		return
	}

	matched := auth.AuthenticateUser(cfg, username, body.Password)
	if matched == nil {
		a.rateLimiter.RecordFailure(ip, time.Now())
		writeJSON(w, r, http.StatusUnauthorized, map[string]string{
			"error": localizedMsg(r, "Invalid username or password", "账号或密码不正确"),
		})
		return
	}

	a.rateLimiter.Clear(ip)
	token := auth.CreateSessionToken(cfg, *matched, time.Now())
	cookie := auth.BuildSetSessionCookie(token, a.isSecureRequest(r), cfg.SessionTTLSec)
	w.Header().Set("Set-Cookie", cookie)
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true, "user": matched})
}

func (a *App) handleAuthLogout(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Set-Cookie", auth.BuildClearSessionCookie(a.isSecureRequest(r)))
	writeJSON(w, r, http.StatusOK, map[string]bool{"ok": true})
}

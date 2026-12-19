package httpapi

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/aiplan"
	"github.com/zongqir/deskflow/backend/internal/auth"
)

// requireWebSession enforces browser Cookie auth when authentication is enabled (rejecting Bearer API tokens
// so external scripts cannot abuse Web UI LLM quotas), while allowing local dev / UI tests when auth is off.
func (a *App) requireWebSession(w http.ResponseWriter, r *http.Request) *auth.SessionInfo {
	cfg := a.currentAuthCfg()
	if !cfg.Enabled {
		return &auth.SessionInfo{ID: "local", Label: "Local"}
	}
	session := auth.VerifySessionCookie(cfg, r.Header.Get("Cookie"), time.Now())
	if session != nil {
		return session
	}
	if strings.TrimSpace(r.Header.Get("Authorization")) != "" {
		writeJSON(w, r, http.StatusForbidden, map[string]string{
			"error": localizedMsg(r, "Web AI canvas generation requires a browser login session", "网页 AI 生图仅限浏览器登录会话触发"),
		})
		return nil
	}
	writeJSON(w, r, http.StatusUnauthorized, map[string]string{"error": "Unauthorized"})
	return nil
}

func (a *App) handleAIStatus(w http.ResponseWriter, r *http.Request) {
	session := a.requireWebSession(w, r)
	if session == nil {
		return
	}
	if a.aiJobs == nil {
		writeJSON(w, r, http.StatusOK, aiplan.AIStatus{Enabled: false})
		return
	}
	writeJSON(w, r, http.StatusOK, a.aiJobs.StatusForUser(session.ID))
}

func (a *App) handleStartAIJob(w http.ResponseWriter, r *http.Request) {
	session := a.requireWebSession(w, r)
	if session == nil {
		return
	}
	if a.aiJobs == nil {
		writeJSON(w, r, http.StatusServiceUnavailable, map[string]string{"error": localizeAIError(r, aiplan.ErrAINotEnabled)})
		return
	}
	var input aiplan.GenerateInput
	if status, msg := decodeJSONBody(w, r, &input, true, false); status != 0 {
		writeJSON(w, r, status, map[string]string{"error": msg})
		return
	}
	if strings.TrimSpace(input.Locale) == "" {
		input.Locale = requestLocale(r)
	}
	snap, err := a.aiJobs.Start(session.ID, input)
	if err != nil {
		msg := localizeAIError(r, err)
		switch {
		case errors.Is(err, aiplan.ErrAINotEnabled):
			writeJSON(w, r, http.StatusServiceUnavailable, map[string]string{"error": msg})
		case errors.Is(err, aiplan.ErrAIUserForbidden):
			writeJSON(w, r, http.StatusForbidden, map[string]string{"error": msg})
		case errors.Is(err, aiplan.ErrInvalidJobInput):
			writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": msg})
		case errors.Is(err, aiplan.ErrJobAlreadyRunning), errors.Is(err, aiplan.ErrDailyQuotaExceeded):
			writeJSON(w, r, http.StatusTooManyRequests, map[string]string{"error": msg})
		default:
			writeJSON(w, r, http.StatusInternalServerError, map[string]string{"error": msg})
		}
		return
	}
	writeJSON(w, r, http.StatusAccepted, map[string]any{"job": snap})
}

func (a *App) handleGetAIJob(w http.ResponseWriter, r *http.Request) {
	session := a.requireWebSession(w, r)
	if session == nil {
		return
	}
	if a.aiJobs == nil {
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": localizedMsg(r, "Job not found", "任务不存在")})
		return
	}
	jobID := strings.TrimSpace(r.PathValue("id"))
	snap, ok := a.aiJobs.Get(session.ID, jobID)
	if !ok {
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": localizedMsg(r, "Job not found or expired", "任务不存在或已过期")})
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"job": snap})
}

func (a *App) handleCancelAIJob(w http.ResponseWriter, r *http.Request) {
	session := a.requireWebSession(w, r)
	if session == nil {
		return
	}
	if a.aiJobs == nil {
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": localizedMsg(r, "Job not found", "任务不存在")})
		return
	}
	jobID := strings.TrimSpace(r.PathValue("id"))
	if !a.aiJobs.Cancel(session.ID, jobID) {
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": localizedMsg(r, "Job not found or expired", "任务不存在或已过期")})
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]bool{"ok": true})
}

func (a *App) handleAckAIJob(w http.ResponseWriter, r *http.Request) {
	session := a.requireWebSession(w, r)
	if session == nil {
		return
	}
	if a.aiJobs == nil {
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": localizedMsg(r, "Job not found", "任务不存在")})
		return
	}
	jobID := strings.TrimSpace(r.PathValue("id"))
	if !a.aiJobs.Ack(session.ID, jobID) {
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": localizedMsg(r, "Job not found or expired", "任务不存在或已过期")})
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]bool{"ok": true})
}

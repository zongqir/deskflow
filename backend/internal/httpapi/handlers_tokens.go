package httpapi

import (
	"net/http"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/auth"
)

// requireCookieSession strictly requires a browser deskflow_session Cookie (Bearer tokens are forbidden from managing tokens).
func (a *App) requireCookieSession(w http.ResponseWriter, r *http.Request) *auth.SessionInfo {
	cfg := a.currentAuthCfg()
	if !cfg.Enabled {
		writeJSON(w, r, http.StatusBadRequest, map[string]string{
			"error": localizedMsg(r, "API tokens are not needed in local dev mode without authentication", "本地开发无鉴权模式不需要 API 密钥"),
		})
		return nil
	}
	session := auth.VerifySessionCookie(cfg, r.Header.Get("Cookie"), time.Now())
	if session != nil {
		return session
	}
	if strings.TrimSpace(r.Header.Get("Authorization")) != "" {
		writeJSON(w, r, http.StatusForbidden, map[string]string{
			"error": localizedMsg(r, "API token management requires a browser login session", "API 密钥管理仅限浏览器登录会话操作"),
		})
		return nil
	}
	writeJSON(w, r, http.StatusUnauthorized, map[string]string{"error": "Unauthorized"})
	return nil
}

func (a *App) handleListTokens(w http.ResponseWriter, r *http.Request) {
	session := a.requireCookieSession(w, r)
	if session == nil {
		return
	}
	tokens, err := a.tokenStore.ListForUser(a.currentAuthCfg(), session.ID)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{
		"tokens": tokens,
	})
}

type createTokenReq struct {
	Label string `json:"label"`
}

func (a *App) handleCreateToken(w http.ResponseWriter, r *http.Request) {
	session := a.requireCookieSession(w, r)
	if session == nil {
		return
	}
	var body createTokenReq
	if status, msg := decodeJSONBody(w, r, &body, true, true); status != 0 {
		writeJSON(w, r, status, map[string]string{"error": msg})
		return
	}
	info, secret, err := a.tokenStore.CreateForUser(session.ID, body.Label)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusCreated, map[string]any{
		"token":  info,
		"secret": secret,
	})
}

func (a *App) handleRevokeToken(w http.ResponseWriter, r *http.Request) {
	session := a.requireCookieSession(w, r)
	if session == nil {
		return
	}
	tokID := r.PathValue("id")
	removed, err := a.tokenStore.RevokeForUser(session.ID, tokID)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	if !removed {
		writeJSON(w, r, http.StatusNotFound, map[string]string{
			"error": localizedMsg(r, "Revocable token not found (environment tokens must be managed via CLI)", "未找到可吊销的密钥（环境变量配置的密钥请用终端管理）"),
		})
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]bool{"ok": true})
}

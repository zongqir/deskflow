package httpapi

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/auth"
	"github.com/zongqir/deskflow/backend/internal/model"
	"github.com/zongqir/deskflow/backend/internal/storage"
)

func (a *App) authenticateRequest(w http.ResponseWriter, r *http.Request) (*auth.SessionInfo, bool) {
	now := time.Now()
	cfg := a.currentAuthCfg()
	if session := auth.VerifySessionCookie(cfg, r.Header.Get("Cookie"), now); session != nil {
		return session, false
	}
	authHeader := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(authHeader) >= 7 && strings.EqualFold(authHeader[:7], "Bearer ") {
		ip := a.clientIP(r)
		if allowed, retrySec := a.bearerLimiter.Check(ip, now); !allowed {
			a.logger.Warn("bearer_auth_rate_limited", "client_ip", ip, "path", r.URL.Path, "retry_after_sec", retrySec)
			w.Header().Set("Retry-After", fmt.Sprintf("%d", retrySec))
			writeJSON(w, r, http.StatusTooManyRequests, map[string]any{
				"error":         localizedMsg(r, "Too many failed API token attempts—please try again later", "API Token 验证失败次数过多，请稍后重试"),
				"retryAfterSec": retrySec,
			})
			return nil, true
		}
		if session := a.tokenStore.VerifyBearer(cfg, authHeader); session != nil {
			a.bearerLimiter.Clear(ip)
			return session, false
		}
		a.bearerLimiter.RecordFailure(ip, now)
	}
	return nil, false
}

func (a *App) requireStorageWithUser(w http.ResponseWriter, r *http.Request) (string, *storage.BoardStorage) {
	userID := ""
	if a.currentAuthCfg().Enabled {
		session, blocked := a.authenticateRequest(w, r)
		if blocked {
			return "", nil
		}
		if session == nil {
			writeJSON(w, r, http.StatusUnauthorized, map[string]string{"error": localizedMsg(r, "Unauthorized", "未登录或登录已过期")})
			return "", nil
		}
		userID = session.ID
	}
	store, err := a.getStorageForUser(userID)
	if err != nil {
		a.writeStorageError(w, r, err)
		return "", nil
	}
	store.SetPreferredLocale(requestLocale(r))
	userKey := userID
	if userKey == "" {
		userKey = "__root__"
	}
	return userKey, store
}

func (a *App) requireStorage(w http.ResponseWriter, r *http.Request) *storage.BoardStorage {
	_, store := a.requireStorageWithUser(w, r)
	return store
}

func (a *App) handleListBoards(w http.ResponseWriter, r *http.Request) {
	store := a.requireStorage(w, r)
	if store == nil {
		return
	}
	activeID, boards, err := store.ListBoards()
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{
		"activeBoardId": activeID,
		"boards":        boards,
	})
}

type createBoardReq struct {
	Name string `json:"name"`
}

func (a *App) handleCreateBoard(w http.ResponseWriter, r *http.Request) {
	userKey, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	var body createBoardReq
	if status, msg := decodeJSONBody(w, r, &body, false, true); status != 0 {
		writeJSON(w, r, status, map[string]string{"error": msg})
		return
	}
	if len([]rune(body.Name)) > 160 {
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": localizedMsg(r, "Board name exceeds 160 characters", "盘面名称不能超过 160 个字符")})
		return
	}
	board, err := store.CreateBoardForLocale(body.Name, requestLocale(r))
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	a.publishBoardEvent(userKey, BoardEvent{Type: "boards_changed", BoardID: board.ID, Rev: board.Rev})
	writeJSON(w, r, http.StatusCreated, map[string]any{
		"board":   board,
		"summary": storage.SummarizeBoard(board, time.Now()),
	})
}

type setActiveReq struct {
	ID string `json:"id"`
}

func (a *App) handleSetActiveBoard(w http.ResponseWriter, r *http.Request) {
	store := a.requireStorage(w, r)
	if store == nil {
		return
	}
	var body setActiveReq
	if status, msg := decodeJSONBody(w, r, &body, false, false); status != 0 {
		writeJSON(w, r, status, map[string]string{"error": msg})
		return
	}
	if body.ID == "" {
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": localizedMsg(r, "Missing board id", "缺少盘面 ID")})
		return
	}
	if err := store.SetActiveBoard(body.ID); err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]bool{"ok": true})
}

func (a *App) handleSearch(w http.ResponseWriter, r *http.Request) {
	store := a.requireStorage(w, r)
	if store == nil {
		return
	}
	q := r.URL.Query().Get("q")
	query, hits, err := store.SearchAndTriage(q, time.Now())
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{
		"query": query,
		"hits":  hits,
	})
}

func (a *App) handleWorkspaceTriage(w http.ResponseWriter, r *http.Request) {
	store := a.requireStorage(w, r)
	if store == nil {
		return
	}
	triage, err := store.ComputeWorkspaceTriageForLocale(time.Now(), requestLocale(r))
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, triage)
}

type quickDoneReq struct {
	Path        []string `json:"path"`
	NodeID      string   `json:"nodeId"`
	Done        *bool    `json:"done,omitempty"`
	ExpectedRev *int     `json:"expectedRev,omitempty"`
}

func (a *App) handleQuickDone(w http.ResponseWriter, r *http.Request) {
	userKey, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	id := r.PathValue("id")
	if !model.BoardIDRe.MatchString(id) {
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": localizedMsg(r, "Invalid board id", "盘面 ID 格式非法")})
		return
	}
	var body quickDoneReq
	if status, msg := decodeJSONBody(w, r, &body, false, false); status != 0 {
		writeJSON(w, r, status, map[string]string{"error": msg})
		return
	}
	if body.NodeID == "" || len(body.Path) > model.MaxLayerDepth {
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": localizedMsg(r, "Missing nodeId", "缺少目标卡片 ID")})
		return
	}
	updated, done, err := store.ToggleNodeDoneAtPath(id, body.Path, body.NodeID, body.Done, body.ExpectedRev)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	if updated == nil {
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": localizedMsg(r, "Target card not found", "目标卡片不存在")})
		return
	}
	a.publishBoardEvent(userKey, BoardEvent{Type: "board_updated", BoardID: updated.ID, Rev: updated.Rev})
	writeJSON(w, r, http.StatusOK, map[string]any{
		"board":   updated,
		"summary": storage.SummarizeBoard(*updated, time.Now()),
		"done":    done,
	})
}

func (a *App) handleGetBoard(w http.ResponseWriter, r *http.Request) {
	store := a.requireStorage(w, r)
	if store == nil {
		return
	}
	id := r.PathValue("id")
	if !model.BoardIDRe.MatchString(id) {
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": localizedMsg(r, "Invalid board id", "盘面 ID 格式非法")})
		return
	}
	board, err := store.GetBoard(id)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	if board == nil {
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": localizedMsg(r, "Board not found", "盘面不存在")})
		return
	}
	writeJSON(w, r, http.StatusOK, board)
}

func (a *App) handleGetBoardRelations(w http.ResponseWriter, r *http.Request) {
	store := a.requireStorage(w, r)
	if store == nil {
		return
	}
	id := r.PathValue("id")
	if !model.BoardIDRe.MatchString(id) {
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": localizedMsg(r, "Invalid board id", "盘面 ID 格式非法")})
		return
	}
	rel, err := store.GetBoardRelations(id)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	if rel == nil {
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": localizedMsg(r, "Board not found", "盘面不存在")})
		return
	}
	writeJSON(w, r, http.StatusOK, rel)
}

func (a *App) handleSaveBoard(w http.ResponseWriter, r *http.Request) {
	userKey, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	id := r.PathValue("id")
	if !model.BoardIDRe.MatchString(id) {
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": localizedMsg(r, "Invalid board id", "盘面 ID 格式非法")})
		return
	}
	var payload model.SaveBoardPayload
	if status, msg := decodeJSONBody(w, r, &payload, true, false); status != 0 {
		writeJSON(w, r, status, map[string]string{"error": msg})
		return
	}
	saved, err := store.SaveBoard(id, payload)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	a.publishBoardEvent(userKey, BoardEvent{Type: "board_updated", BoardID: saved.ID, Rev: saved.Rev})
	writeJSON(w, r, http.StatusOK, map[string]any{
		"board":   saved,
		"summary": storage.SummarizeBoard(saved, time.Now()),
	})
}

func (a *App) handleDeleteBoard(w http.ResponseWriter, r *http.Request) {
	userKey, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	id := r.PathValue("id")
	if !model.BoardIDRe.MatchString(id) {
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": localizedMsg(r, "Invalid board id", "盘面 ID 格式非法")})
		return
	}
	if err := store.DeleteBoard(id); err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	a.publishBoardEvent(userKey, BoardEvent{Type: "boards_changed", BoardID: id})
	writeJSON(w, r, http.StatusOK, map[string]bool{"ok": true})
}

func (a *App) writeStorageError(w http.ResponseWriter, r *http.Request, err error) {
	var conflictErr *storage.ConflictError
	if errors.As(err, &conflictErr) {
		writeJSON(w, r, http.StatusConflict, map[string]any{
			"error":    localizedMsg(r, "Board was updated on another device (version conflict)", "盘面已在其他设备更新，存在版本冲突"),
			"conflict": true,
			"board":    conflictErr.Current,
			"summary":  storage.SummarizeBoard(conflictErr.Current, time.Now()),
		})
		return
	}
	var notFoundErr *storage.NotFoundError
	if errors.As(err, &notFoundErr) {
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": localizeStorageMsg(r, notFoundErr.Msg)})
		return
	}
	var valErr *storage.ValidationError
	if errors.As(err, &valErr) {
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": localizeStorageMsg(r, valErr.Msg)})
		return
	}
	reqID := requestIDFromContext(r.Context())
	a.logger.Error("storage error",
		"req_id", reqID,
		"method", r.Method,
		"path", r.URL.Path,
		"err", err,
	)
	var corruptErr *storage.CorruptDataError
	if errors.As(err, &corruptErr) {
		writeJSON(w, r, http.StatusInternalServerError, map[string]string{
			"error":     localizedMsg(r, "Board data file is corrupted; writes paused to protect original file", "盘面数据文件损坏，已停止写入保护原文件"),
			"requestId": reqID,
		})
		return
	}
	writeJSON(w, r, http.StatusInternalServerError, map[string]string{
		"error":     localizedMsg(r, "Internal server error—please try again later", "服务器内部错误，请稍后重试"),
		"requestId": reqID,
	})
}

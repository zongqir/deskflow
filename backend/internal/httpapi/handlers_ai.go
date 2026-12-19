package httpapi

import (
	"errors"
	"net/http"
	"time"

	"github.com/zongqir/deskflow/backend/internal/aiplan"
	"github.com/zongqir/deskflow/backend/internal/model"
	"github.com/zongqir/deskflow/backend/internal/storage"
)

type createFromPlanReq struct {
	Plan     aiplan.Plan `json:"plan"`
	Activate bool        `json:"activate"`
}

type patchBoardOpsReq struct {
	ExpectedRev *int              `json:"expectedRev,omitempty"`
	Ops         []storage.PatchOp `json:"ops"`
}

func (a *App) handleGetBoardMeta(w http.ResponseWriter, r *http.Request) {
	store := a.requireStorage(w, r)
	if store == nil {
		return
	}
	id := r.PathValue("id")
	if !model.BoardIDRe.MatchString(id) {
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": localizedMsg(r, "Invalid board id", "盘面 ID 格式非法")})
		return
	}
	meta, err := store.GetBoardMeta(id)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	if meta == nil {
		writeJSON(w, r, http.StatusNotFound, map[string]string{"error": localizedMsg(r, "Board not found", "盘面不存在")})
		return
	}
	writeJSON(w, r, http.StatusOK, meta)
}

func (a *App) handleCreateBoardFromPlan(w http.ResponseWriter, r *http.Request) {
	userKey, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	var body createFromPlanReq
	if status, msg := decodeJSONBody(w, r, &body, true, false); status != 0 {
		writeJSON(w, r, status, map[string]string{"error": msg})
		return
	}
	compiled, err := aiplan.ValidateAndCompile(body.Plan)
	if err != nil {
		var valErr *aiplan.ValidationError
		if errors.As(err, &valErr) {
			writeJSON(w, r, http.StatusBadRequest, map[string]any{
				"error":  valErr.Error(),
				"issues": valErr.Issues,
			})
			return
		}
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	board, err := store.CreateBoardFromLayer(compiled.Name, compiled.Root, body.Activate)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	a.publishBoardEvent(userKey, BoardEvent{Type: "boards_changed", BoardID: board.ID, Rev: board.Rev})
	resp := map[string]any{
		"board":   board,
		"summary": storage.SummarizeBoard(board, time.Now()),
	}
	if len(compiled.Warnings) > 0 {
		resp["warnings"] = compiled.Warnings
	}
	writeJSON(w, r, http.StatusCreated, resp)
}

func (a *App) handlePatchBoardOps(w http.ResponseWriter, r *http.Request) {
	userKey, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	id := r.PathValue("id")
	if !model.BoardIDRe.MatchString(id) {
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": localizedMsg(r, "Invalid board id", "盘面 ID 格式非法")})
		return
	}
	var body patchBoardOpsReq
	if status, msg := decodeJSONBody(w, r, &body, true, false); status != 0 {
		writeJSON(w, r, status, map[string]string{"error": msg})
		return
	}
	updated, applied, err := store.PatchBoardOps(id, body.ExpectedRev, body.Ops)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	a.publishBoardEvent(userKey, BoardEvent{Type: "board_updated", BoardID: updated.ID, Rev: updated.Rev})
	writeJSON(w, r, http.StatusOK, map[string]any{
		"board":   updated,
		"summary": storage.SummarizeBoard(updated, time.Now()),
		"applied": applied,
	})
}

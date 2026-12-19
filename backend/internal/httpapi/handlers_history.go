package httpapi

import (
	"errors"
	"io"
	"net/http"
	"os"
	"strconv"
	"time"

	"github.com/zongqir/deskflow/backend/internal/model"
	"github.com/zongqir/deskflow/backend/internal/storage"
)

func (a *App) handleListBoardSnapshots(w http.ResponseWriter, r *http.Request) {
	store := a.requireStorage(w, r)
	if store == nil {
		return
	}
	id := r.PathValue("id")
	if !model.BoardIDRe.MatchString(id) {
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": "Invalid board id"})
		return
	}
	snapshots, err := store.ListBoardSnapshots(id)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"snapshots": snapshots})
}

func (a *App) handleGetBoardSnapshot(w http.ResponseWriter, r *http.Request) {
	store := a.requireStorage(w, r)
	if store == nil {
		return
	}
	id := r.PathValue("id")
	snapID := r.PathValue("snapId")
	if !model.BoardIDRe.MatchString(id) {
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": "Invalid board id"})
		return
	}
	snap, err := store.GetBoardSnapshot(id, snapID)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"board": snap})
}

func (a *App) handleRestoreBoardSnapshot(w http.ResponseWriter, r *http.Request) {
	userKey, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	id := r.PathValue("id")
	snapID := r.PathValue("snapId")
	if !model.BoardIDRe.MatchString(id) {
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": "Invalid board id"})
		return
	}
	restored, err := store.RestoreBoardSnapshot(id, snapID)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	a.publishBoardEvent(userKey, BoardEvent{Type: "board_updated", BoardID: restored.ID, Rev: restored.Rev})
	writeJSON(w, r, http.StatusOK, map[string]any{
		"board":   restored,
		"summary": storage.SummarizeBoard(restored, time.Now()),
	})
}

func (a *App) handleListTrash(w http.ResponseWriter, r *http.Request) {
	store := a.requireStorage(w, r)
	if store == nil {
		return
	}
	items, err := store.ListTrashBoards()
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"items": items})
}

func (a *App) handleRestoreTrash(w http.ResponseWriter, r *http.Request) {
	userKey, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	trashID := r.PathValue("trashId")
	restored, err := store.RestoreTrashBoard(trashID)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	a.publishBoardEvent(userKey, BoardEvent{Type: "boards_changed", BoardID: restored.ID, Rev: restored.Rev})
	writeJSON(w, r, http.StatusOK, map[string]any{
		"board":   restored,
		"summary": storage.SummarizeBoard(restored, time.Now()),
	})
}

type reorderBoardsReq struct {
	Order []string `json:"order"`
}

func (a *App) handleReorderBoards(w http.ResponseWriter, r *http.Request) {
	userKey, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	var body reorderBoardsReq
	if status, msg := decodeJSONBody(w, r, &body, false, false); status != 0 {
		writeJSON(w, r, status, map[string]string{"error": msg})
		return
	}
	boards, err := store.ReorderBoards(body.Order)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	a.publishBoardEvent(userKey, BoardEvent{Type: "boards_changed"})
	writeJSON(w, r, http.StatusOK, map[string]any{
		"ok":     true,
		"boards": boards,
	})
}

type duplicateBoardReq struct {
	AsTemplate bool `json:"asTemplate"`
}

func (a *App) handleDuplicateBoard(w http.ResponseWriter, r *http.Request) {
	userKey, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	id := r.PathValue("id")
	if !model.BoardIDRe.MatchString(id) {
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": "Invalid board id"})
		return
	}
	var body duplicateBoardReq
	if status, msg := decodeJSONBody(w, r, &body, false, true); status != 0 {
		writeJSON(w, r, status, map[string]string{"error": msg})
		return
	}
	duplicated, err := store.DuplicateBoardForLocale(id, body.AsTemplate, requestLocale(r))
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	a.publishBoardEvent(userKey, BoardEvent{Type: "boards_changed", BoardID: duplicated.ID, Rev: duplicated.Rev})
	writeJSON(w, r, http.StatusCreated, map[string]any{
		"board":   duplicated,
		"summary": storage.SummarizeBoard(duplicated, time.Now()),
	})
}

func (a *App) handleImportBoard(w http.ResponseWriter, r *http.Request) {
	userKey, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	release, ok := a.heavyGate.TryAcquire(userKey)
	if !ok {
		w.Header().Set("Retry-After", "2")
		writeJSON(w, r, http.StatusTooManyRequests, map[string]string{
			"error": localizedMsg(r, "Another import or export is in progress—please retry shortly", "正在处理导入或打包任务，请稍后重试"),
		})
		return
	}
	defer release()
	var body model.Board
	if status, msg := decodeJSONBody(w, r, &body, true, false); status != 0 {
		writeJSON(w, r, status, map[string]string{"error": msg})
		return
	}
	imported, err := store.ImportBoardForLocale(body, requestLocale(r))
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	a.publishBoardEvent(userKey, BoardEvent{Type: "boards_changed", BoardID: imported.ID, Rev: imported.Rev})
	writeJSON(w, r, http.StatusCreated, map[string]any{
		"board":   imported,
		"summary": storage.SummarizeBoard(imported, time.Now()),
	})
}

func (a *App) handleImportWorkspaceZip(w http.ResponseWriter, r *http.Request) {
	userKey, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	release, ok := a.heavyGate.TryAcquire(userKey)
	if !ok {
		w.Header().Set("Retry-After", "2")
		writeJSON(w, r, http.StatusTooManyRequests, map[string]string{
			"error": localizedMsg(r, "Another import or export is in progress—please retry shortly", "正在处理导入或打包任务，请稍后重试"),
		})
		return
	}
	defer release()

	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeJSON(w, r, http.StatusRequestEntityTooLarge, map[string]string{
				"error": localizedMsg(r, "ZIP backup file exceeds the 8MB limit", "ZIP 备份文件超过 8MB 上限"),
			})
			return
		}
		writeJSON(w, r, http.StatusBadRequest, map[string]string{
			"error": localizedMsg(r, "Failed to read uploaded ZIP content", "读取 ZIP 上传内容失败"),
		})
		return
	}
	res, err := store.ImportWorkspaceZipForLocale(raw, requestLocale(r))
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	a.publishBoardEvent(userKey, BoardEvent{Type: "boards_changed", BoardID: res.ActiveBoard.ID, Rev: res.ActiveBoard.Rev})
	writeJSON(w, r, http.StatusCreated, map[string]any{
		"importedCount": res.ImportedCount,
		"activeBoard":   res.ActiveBoard,
		"activeSummary": res.ActiveSummary,
		"boards":        res.Boards,
	})
}

func (a *App) handleExportWorkspaceZip(w http.ResponseWriter, r *http.Request) {
	userKey, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	release, ok := a.heavyGate.TryAcquire(userKey)
	if !ok {
		w.Header().Set("Retry-After", "2")
		writeJSON(w, r, http.StatusTooManyRequests, map[string]string{
			"error": localizedMsg(r, "Workspace export is already in progress—please retry shortly", "正在打包导出中，请稍后重试"),
		})
		return
	}
	defer release()

	tmp, err := os.CreateTemp("", "deskflow-export-*.zip")
	if err != nil {
		writeJSON(w, r, http.StatusInternalServerError, map[string]string{
			"error": localizedMsg(r, "Failed to create temporary export file", "创建临时导出文件失败"),
		})
		return
	}
	tmpPath := tmp.Name()
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmpPath)
	}()

	if _, err := store.WriteWorkspaceZip(tmp); err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	info, err := tmp.Stat()
	if err != nil {
		writeJSON(w, r, http.StatusInternalServerError, map[string]string{
			"error": localizedMsg(r, "Failed to read export file metadata", "读取导出文件元信息失败"),
		})
		return
	}
	if _, err := tmp.Seek(0, io.SeekStart); err != nil {
		writeJSON(w, r, http.StatusInternalServerError, map[string]string{
			"error": localizedMsg(r, "Failed to reset export file stream", "重置导出文件流失败"),
		})
		return
	}

	filename := "deskflow-workspace-" + time.Now().Format("2006-01-02") + ".zip"
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="`+filename+`"`)
	w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	_, _ = io.Copy(w, tmp)
}

type transferCardsReq struct {
	Path              []string `json:"path"`
	NodeIDs           []string `json:"nodeIds"`
	TargetBoardID     string   `json:"targetBoardId"`
	SourceExpectedRev *int     `json:"sourceExpectedRev,omitempty"`
}

func (a *App) handleTransferCards(w http.ResponseWriter, r *http.Request) {
	userKey, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	srcID := r.PathValue("id")
	if !model.BoardIDRe.MatchString(srcID) {
		writeJSON(w, r, http.StatusBadRequest, map[string]string{"error": "Invalid board id"})
		return
	}
	var body transferCardsReq
	if status, msg := decodeJSONBody(w, r, &body, false, false); status != 0 {
		writeJSON(w, r, status, map[string]string{"error": msg})
		return
	}
	res, err := store.TransferCards(srcID, body.Path, body.NodeIDs, body.TargetBoardID, body.SourceExpectedRev)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	a.publishBoardEvent(userKey, BoardEvent{Type: "board_updated", BoardID: res.TargetBoard.ID, Rev: res.TargetBoard.Rev})
	a.publishBoardEvent(userKey, BoardEvent{Type: "board_updated", BoardID: res.SourceBoard.ID, Rev: res.SourceBoard.Rev})
	a.publishBoardEvent(userKey, BoardEvent{Type: "boards_changed"})
	now := time.Now()
	writeJSON(w, r, http.StatusOK, map[string]any{
		"sourceBoard":   res.SourceBoard,
		"targetBoard":   res.TargetBoard,
		"sourceSummary": storage.SummarizeBoard(res.SourceBoard, now),
		"targetSummary": storage.SummarizeBoard(res.TargetBoard, now),
		"movedCount":    res.MovedCount,
	})
}

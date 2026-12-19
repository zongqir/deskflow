package httpapi

import (
	"net/http"

	"github.com/zongqir/deskflow/backend/internal/storage"
)

func (a *App) handleListBoardSources(w http.ResponseWriter, r *http.Request) {
	store := a.requireStorage(w, r)
	if store == nil {
		return
	}
	boardID := r.PathValue("id")
	sources, err := store.ListBoardSources(boardID)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"sources": sources})
}

func (a *App) handleAddBoardSource(w http.ResponseWriter, r *http.Request) {
	userKey, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	boardID := r.PathValue("id")
	var body storage.CreateBoardSourceInput
	if status, msg := decodeJSONBody(w, r, &body, true, false); status != 0 {
		writeJSON(w, r, status, map[string]string{"error": msg})
		return
	}
	rec, sources, err := store.AddBoardSource(boardID, body)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	a.publishBoardEvent(userKey, BoardEvent{Type: "board_updated", BoardID: boardID})
	writeJSON(w, r, http.StatusCreated, map[string]any{
		"source":  rec,
		"sources": sources,
	})
}

func (a *App) handleDeleteBoardSource(w http.ResponseWriter, r *http.Request) {
	userKey, store := a.requireStorageWithUser(w, r)
	if store == nil {
		return
	}
	boardID := r.PathValue("id")
	sourceID := r.PathValue("sourceId")
	sources, err := store.DeleteBoardSource(boardID, sourceID)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	a.publishBoardEvent(userKey, BoardEvent{Type: "board_updated", BoardID: boardID})
	writeJSON(w, r, http.StatusOK, map[string]any{"sources": sources})
}

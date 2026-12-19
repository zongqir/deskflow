package httpapi

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/aiplan"
	"github.com/zongqir/deskflow/backend/internal/auth"
	"github.com/zongqir/deskflow/backend/internal/model"
	"github.com/zongqir/deskflow/backend/internal/storage"
)

func (a *App) handleBootstrap(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-DeskFlow-Build", a.getBuildTag())

	cfg := a.currentAuthCfg()
	var session *auth.SessionInfo
	isWebSession := !cfg.Enabled
	if cfg.Enabled {
		var blocked bool
		session, blocked = a.authenticateRequest(w, r)
		if blocked {
			return
		}
		if session == nil {
			writeJSON(w, r, http.StatusOK, map[string]any{
				"authEnabled":   true,
				"authenticated": false,
				"user":          nil,
			})
			return
		}
		isWebSession = auth.VerifySessionCookie(cfg, r.Header.Get("Cookie"), time.Now()) != nil
	}

	userID := ""
	if session != nil {
		userID = session.ID
	}
	store, err := a.getStorageForUser(userID)
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}
	store.SetPreferredLocale(requestLocale(r))

	reqBoard := strings.TrimSpace(r.URL.Query().Get("board"))
	knownBoardID := strings.TrimSpace(r.URL.Query().Get("knownBoardId"))
	knownRev, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("knownRev")))

	activeID, boards, err := store.ListBoards()
	if err != nil {
		a.writeStorageError(w, r, err)
		return
	}

	targetID := ""
	if reqBoard != "" && model.BoardIDRe.MatchString(reqBoard) {
		for _, b := range boards {
			if b.ID == reqBoard {
				targetID = reqBoard
				break
			}
		}
	}
	if targetID == "" && activeID != nil && *activeID != "" {
		targetID = *activeID
	}
	if targetID == "" && len(boards) > 0 {
		targetID = boards[0].ID
	}

	var board *model.Board
	boardUnchanged := false
	sources := []storage.BoardSourceRecord{}

	if targetID != "" {
		meta, metaErr := store.GetBoardMeta(targetID)
		if metaErr != nil {
			a.writeStorageError(w, r, metaErr)
			return
		}
		if meta == nil && len(boards) > 0 && targetID != boards[0].ID {
			targetID = boards[0].ID
			meta, metaErr = store.GetBoardMeta(targetID)
			if metaErr != nil {
				a.writeStorageError(w, r, metaErr)
				return
			}
		}
		if meta != nil {
			if knownBoardID == meta.ID && knownRev > 0 && meta.Rev == knownRev {
				boardUnchanged = true
			} else {
				board, err = store.GetBoard(targetID)
				if err != nil {
					a.writeStorageError(w, r, err)
					return
				}
				if board != nil && knownBoardID == board.ID && knownRev > 0 && board.Rev == knownRev {
					boardUnchanged = true
					board = nil
				}
			}
		}
		if srcList, srcErr := store.ListBoardSources(targetID); srcErr == nil && srcList != nil {
			sources = srcList
		}
	}

	aiStatus := aiplan.AIStatus{Enabled: false}
	if isWebSession && a.aiJobs != nil {
		aiUserID := "local"
		if session != nil {
			aiUserID = session.ID
		}
		aiStatus = a.aiJobs.StatusForUser(aiUserID)
	}

	resp := map[string]any{
		"authEnabled":   cfg.Enabled,
		"authenticated": true,
		"user":          session,
		"activeBoardId": activeID,
		"boards":        boards,
		"boardId":       nil,
		"sources":       sources,
		"aiStatus":      aiStatus,
	}
	if targetID != "" {
		resp["boardId"] = targetID
	}
	if board != nil {
		resp["board"] = board
	}
	if boardUnchanged {
		resp["boardUnchanged"] = true
	}
	writeJSON(w, r, http.StatusOK, resp)
}

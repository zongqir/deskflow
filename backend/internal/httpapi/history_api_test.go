package httpapi

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSnapshotsAndTrashHTTPHandlers(t *testing.T) {
	app := NewApp(t.TempDir(), Options{})
	defer app.Close()

	// Create board
	reqCreate := httptest.NewRequest(http.MethodPost, "/api/boards", bytes.NewBufferString(`{"name":"历史测试盘"}`))
	reqCreate.Header.Set("Content-Type", "application/json")
	recCreate := httptest.NewRecorder()
	app.ServeHTTP(recCreate, reqCreate)
	if recCreate.Code != http.StatusCreated {
		t.Fatalf("create expected 201, got %d: %s", recCreate.Code, recCreate.Body.String())
	}
	var created struct {
		Board struct {
			ID  string `json:"id"`
			Rev int    `json:"rev"`
		} `json:"board"`
	}
	if err := json.Unmarshal(recCreate.Body.Bytes(), &created); err != nil {
		t.Fatalf("unmarshal create: %v", err)
	}

	// Save v2, then force-overwrite save v3 to guarantee snapshot creation without sleeping 10m
	saveBody := func(title string, expectedRev *int) {
		payload := map[string]any{
			"root": map[string]any{
				"nodes": []map[string]any{
					{"id": "n1", "title": title, "html": "<p>" + title + "</p>", "x": 0, "y": 0, "weight": 0, "flow": "none", "done": false, "children": map[string]any{"nodes": []any{}, "edges": []any{}}},
				},
				"edges": []any{},
			},
		}
		if expectedRev != nil {
			payload["expectedRev"] = *expectedRev
		}
		raw, _ := json.Marshal(payload)
		req := httptest.NewRequest(http.MethodPut, "/api/boards/"+created.Board.ID, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		app.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("save expected 200, got %d: %s", rec.Code, rec.Body.String())
		}
	}
	rev1 := created.Board.Rev
	saveBody("第一版内容", &rev1)
	saveBody("覆盖后的新版内容", nil)

	// List snapshots
	recList := httptest.NewRecorder()
	app.ServeHTTP(recList, httptest.NewRequest(http.MethodGet, "/api/boards/"+created.Board.ID+"/snapshots", nil))
	if recList.Code != http.StatusOK {
		t.Fatalf("list snapshots expected 200, got %d", recList.Code)
	}
	var snapResp struct {
		Snapshots []struct {
			ID     string `json:"id"`
			Reason string `json:"reason"`
		} `json:"snapshots"`
	}
	if err := json.Unmarshal(recList.Body.Bytes(), &snapResp); err != nil {
		t.Fatalf("unmarshal snapshots: %v", err)
	}
	if len(snapResp.Snapshots) == 0 {
		t.Fatalf("expected >=1 snapshot, got empty")
	}

	// Preview snapshot via read-only GET /api/boards/{id}/snapshots/{snapId}
	recGetSnap := httptest.NewRecorder()
	app.ServeHTTP(recGetSnap, httptest.NewRequest(http.MethodGet, "/api/boards/"+created.Board.ID+"/snapshots/"+snapResp.Snapshots[0].ID, nil))
	if recGetSnap.Code != http.StatusOK {
		t.Fatalf("get snapshot expected 200, got %d: %s", recGetSnap.Code, recGetSnap.Body.String())
	}
	var previewResp struct {
		Board struct {
			Root struct {
				Nodes []struct {
					Title string `json:"title"`
				} `json:"nodes"`
			} `json:"root"`
		} `json:"board"`
	}
	if err := json.Unmarshal(recGetSnap.Body.Bytes(), &previewResp); err != nil {
		t.Fatalf("unmarshal snapshot preview: %v", err)
	}
	if len(previewResp.Board.Root.Nodes) != 1 || previewResp.Board.Root.Nodes[0].Title != "第一版内容" {
		t.Fatalf("expected preview title 第一版内容, got %+v", previewResp.Board.Root.Nodes)
	}

	// Restore snapshot via HTTP
	recRestore := httptest.NewRecorder()
	app.ServeHTTP(recRestore, httptest.NewRequest(http.MethodPost, "/api/boards/"+created.Board.ID+"/snapshots/"+snapResp.Snapshots[0].ID+"/restore", nil))
	if recRestore.Code != http.StatusOK {
		t.Fatalf("restore snapshot expected 200, got %d: %s", recRestore.Code, recRestore.Body.String())
	}
	var restoredResp struct {
		Board struct {
			Root struct {
				Nodes []struct {
					Title string `json:"title"`
				} `json:"nodes"`
			} `json:"root"`
		} `json:"board"`
	}
	if err := json.Unmarshal(recRestore.Body.Bytes(), &restoredResp); err != nil {
		t.Fatalf("unmarshal restore: %v", err)
	}
	if len(restoredResp.Board.Root.Nodes) != 1 || restoredResp.Board.Root.Nodes[0].Title != "第一版内容" {
		t.Fatalf("expected restored title 第一版内容, got %+v", restoredResp.Board.Root.Nodes)
	}

	// Delete board -> appears in /api/trash -> restore via /api/trash/{id}/restore
	recDel := httptest.NewRecorder()
	app.ServeHTTP(recDel, httptest.NewRequest(http.MethodDelete, "/api/boards/"+created.Board.ID, nil))
	if recDel.Code != http.StatusOK {
		t.Fatalf("delete expected 200, got %d", recDel.Code)
	}
	recTrash := httptest.NewRecorder()
	app.ServeHTTP(recTrash, httptest.NewRequest(http.MethodGet, "/api/trash", nil))
	if recTrash.Code != http.StatusOK {
		t.Fatalf("list trash expected 200, got %d", recTrash.Code)
	}
	var trashResp struct {
		Items []struct {
			TrashID string `json:"trashId"`
			Name    string `json:"name"`
		} `json:"items"`
	}
	if err := json.Unmarshal(recTrash.Body.Bytes(), &trashResp); err != nil {
		t.Fatalf("unmarshal trash: %v", err)
	}
	if len(trashResp.Items) != 1 || trashResp.Items[0].Name != "历史测试盘" {
		t.Fatalf("expected 1 trashed board, got %+v", trashResp.Items)
	}
	recTrashRestore := httptest.NewRecorder()
	app.ServeHTTP(recTrashRestore, httptest.NewRequest(http.MethodPost, "/api/trash/"+trashResp.Items[0].TrashID+"/restore", nil))
	if recTrashRestore.Code != http.StatusOK {
		t.Fatalf("restore trash expected 200, got %d: %s", recTrashRestore.Code, recTrashRestore.Body.String())
	}

	// Export entire workspace ZIP -> must include manifest.json, board json/md, and zero .trash/.snapshots
	recZip := httptest.NewRecorder()
	app.ServeHTTP(recZip, httptest.NewRequest(http.MethodGet, "/api/export.zip", nil))
	if recZip.Code != http.StatusOK {
		t.Fatalf("export zip expected 200, got %d", recZip.Code)
	}
	if ct := recZip.Header().Get("Content-Type"); ct != "application/zip" {
		t.Fatalf("expected application/zip, got %q", ct)
	}
	zr, err := zip.NewReader(bytes.NewReader(recZip.Body.Bytes()), int64(recZip.Body.Len()))
	if err != nil {
		t.Fatalf("invalid zip payload: %v", err)
	}
	names := make(map[string]bool)
	for _, f := range zr.File {
		names[f.Name] = true
		if strings.Contains(f.Name, ".trash") || strings.Contains(f.Name, ".snapshots") {
			t.Fatalf("zip must not include history/trash entry: %s", f.Name)
		}
	}
	if !names["manifest.json"] || !names["boards/"+created.Board.ID+".json"] || !names["boards/"+created.Board.ID+".md"] {
		t.Fatalf("missing expected entries in workspace zip: %+v", names)
	}
	if recZip.Header().Get("Content-Length") == "" {
		t.Fatalf("expected streaming temp-file export to include Content-Length header")
	}

	// Re-import the exported workspace ZIP via POST /api/boards/import-zip (must mint fresh IDs & never overwrite)
	reqImportZip := httptest.NewRequest(http.MethodPost, "/api/boards/import-zip", bytes.NewReader(recZip.Body.Bytes()))
	reqImportZip.Header.Set("Content-Type", "application/zip")
	recImportZip := httptest.NewRecorder()
	app.ServeHTTP(recImportZip, reqImportZip)
	if recImportZip.Code != http.StatusCreated {
		t.Fatalf("import-zip expected 201, got %d: %s", recImportZip.Code, recImportZip.Body.String())
	}
	var importZipResp struct {
		ImportedCount int `json:"importedCount"`
		ActiveBoard   struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"activeBoard"`
	}
	if err := json.Unmarshal(recImportZip.Body.Bytes(), &importZipResp); err != nil {
		t.Fatalf("unmarshal import-zip: %v", err)
	}
	if importZipResp.ImportedCount < 1 || importZipResp.ActiveBoard.ID == "" || importZipResp.ActiveBoard.ID == created.Board.ID {
		t.Fatalf("expected >=1 imported board with fresh ID, got %+v", importZipResp)
	}

	// Zip-Slip payload must be rejected with 400
	var evilBuf bytes.Buffer
	evilZip := zip.NewWriter(&evilBuf)
	fw, _ := evilZip.Create("../evil.json")
	_, _ = fw.Write([]byte(`{}`))
	_ = evilZip.Close()
	reqEvil := httptest.NewRequest(http.MethodPost, "/api/boards/import-zip", bytes.NewReader(evilBuf.Bytes()))
	reqEvil.Header.Set("Content-Type", "application/zip")
	recEvil := httptest.NewRecorder()
	app.ServeHTTP(recEvil, reqEvil)
	if recEvil.Code != http.StatusBadRequest {
		t.Fatalf("zip-slip payload must return 400, got %d: %s", recEvil.Code, recEvil.Body.String())
	}
}

func TestTransferCardsHTTPStaleRevReturns409(t *testing.T) {
	app := NewApp(t.TempDir(), Options{})
	defer app.Close()

	create := func(name string) (string, int) {
		req := httptest.NewRequest(http.MethodPost, "/api/boards", bytes.NewBufferString(`{"name":"`+name+`"}`))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		app.ServeHTTP(rec, req)
		var out struct {
			Board struct {
				ID  string `json:"id"`
				Rev int    `json:"rev"`
			} `json:"board"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return out.Board.ID, out.Board.Rev
	}
	srcID, srcRev := create("源盘")
	dstID, _ := create("目标盘")

	saveBody := `{"expectedRev":1,"root":{"nodes":[{"id":"n1","title":"卡","html":"<p>卡</p>","x":0,"y":0,"weight":0,"flow":"none","done":false}],"edges":[]}}`
	reqSave := httptest.NewRequest(http.MethodPut, "/api/boards/"+srcID, bytes.NewBufferString(saveBody))
	reqSave.Header.Set("Content-Type", "application/json")
	recSave := httptest.NewRecorder()
	app.ServeHTTP(recSave, reqSave)
	if recSave.Code != http.StatusOK {
		t.Fatalf("seed src failed: %d %s", recSave.Code, recSave.Body.String())
	}

	reqStale := httptest.NewRequest(
		http.MethodPost,
		"/api/boards/"+srcID+"/transfer",
		bytes.NewBufferString(`{"path":[],"nodeIds":["n1"],"targetBoardId":"`+dstID+`","sourceExpectedRev":`+string(rune('0'+srcRev))+`}`),
	)
	reqStale.Header.Set("Content-Type", "application/json")
	recStale := httptest.NewRecorder()
	app.ServeHTTP(recStale, reqStale)
	if recStale.Code != http.StatusConflict {
		t.Fatalf("stale sourceExpectedRev must return 409, got %d body=%s", recStale.Code, recStale.Body.String())
	}
}

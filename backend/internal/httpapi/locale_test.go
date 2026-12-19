package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/zongqir/deskflow/backend/internal/auth"
	"github.com/zongqir/deskflow/backend/internal/model"
)

func TestRequestLocaleResolution(t *testing.T) {
	cases := []struct {
		name     string
		explicit string
		accept   string
		want     string
	}{
		{name: "empty defaults to en", want: localeEn},
		{name: "explicit zh-CN overrides en accept", explicit: "zh-CN", accept: "en-US,en;q=0.9", want: localeZhCN},
		{name: "explicit en overrides zh accept", explicit: "en", accept: "zh-CN,zh;q=0.9", want: localeEn},
		{name: "accept zh-Hans wins over lower q en", accept: "en-US;q=0.7,zh-Hans-CN;q=0.9", want: localeZhCN},
		{name: "accept en wins over lower q zh", accept: "zh-CN;q=0.5,en-GB;q=0.9", want: localeEn},
		{name: "other language falls back to en", accept: "fr-FR,ja;q=0.8", want: localeEn},
	}
	for _, tc := range cases {
		req := httptest.NewRequest(http.MethodGet, "/api/boards", nil)
		if tc.explicit != "" {
			req.Header.Set("X-DeskFlow-Locale", tc.explicit)
		}
		if tc.accept != "" {
			req.Header.Set("Accept-Language", tc.accept)
		}
		if got := requestLocale(req); got != tc.want {
			t.Fatalf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestBilingualStarterBoardAndErrors(t *testing.T) {
	enApp := NewApp(t.TempDir(), Options{Auth: &auth.Config{Enabled: false}})
	defer enApp.Close()
	reqEn := httptest.NewRequest(http.MethodGet, "/api/bootstrap", nil)
	reqEn.Header.Set("Accept-Language", "en-US,en;q=0.9")
	recEn := httptest.NewRecorder()
	enApp.ServeHTTP(recEn, reqEn)
	if recEn.Code != http.StatusOK {
		t.Fatalf("en bootstrap status = %d", recEn.Code)
	}
	var bootEn struct {
		Board model.Board `json:"board"`
	}
	if err := json.Unmarshal(recEn.Body.Bytes(), &bootEn); err != nil {
		t.Fatalf("decode en bootstrap: %v", err)
	}
	if bootEn.Board.Name != "Quick Start" {
		t.Fatalf("en starter name = %q, want Quick Start", bootEn.Board.Name)
	}

	zhApp := NewApp(t.TempDir(), Options{Auth: &auth.Config{Enabled: false}})
	defer zhApp.Close()
	reqZh := httptest.NewRequest(http.MethodGet, "/api/bootstrap", nil)
	reqZh.Header.Set("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8")
	recZh := httptest.NewRecorder()
	zhApp.ServeHTTP(recZh, reqZh)
	if recZh.Code != http.StatusOK {
		t.Fatalf("zh bootstrap status = %d", recZh.Code)
	}
	var bootZh struct {
		Board model.Board `json:"board"`
	}
	if err := json.Unmarshal(recZh.Body.Bytes(), &bootZh); err != nil {
		t.Fatalf("decode zh bootstrap: %v", err)
	}
	if bootZh.Board.Name != "上手试试看" {
		t.Fatalf("zh starter name = %q, want 上手试试看", bootZh.Board.Name)
	}

	// Duplicate board respects X-DeskFlow-Locale
	dupEnReq := httptest.NewRequest(http.MethodPost, "/api/boards/"+bootEn.Board.ID+"/duplicate", strings.NewReader(`{"asTemplate":true}`))
	dupEnReq.Header.Set("Content-Type", "application/json")
	dupEnReq.Header.Set("X-DeskFlow-Locale", "en")
	dupEnRec := httptest.NewRecorder()
	enApp.ServeHTTP(dupEnRec, dupEnReq)
	if dupEnRec.Code != http.StatusCreated || !strings.Contains(dupEnRec.Body.String(), "Quick Start (Template)") {
		t.Fatalf("en duplicate template unexpected: %d %s", dupEnRec.Code, dupEnRec.Body.String())
	}

	// Token endpoint error in no-auth mode is localized
	tokEnReq := httptest.NewRequest(http.MethodGet, "/api/auth/tokens", nil)
	tokEnReq.Header.Set("X-DeskFlow-Locale", "en")
	tokEnRec := httptest.NewRecorder()
	enApp.ServeHTTP(tokEnRec, tokEnReq)
	if tokEnRec.Code != http.StatusBadRequest || !strings.Contains(tokEnRec.Body.String(), "local dev mode") {
		t.Fatalf("en token error unexpected: %d %s", tokEnRec.Code, tokEnRec.Body.String())
	}

	tokZhReq := httptest.NewRequest(http.MethodGet, "/api/auth/tokens", nil)
	tokZhReq.Header.Set("X-DeskFlow-Locale", "zh-CN")
	tokZhRec := httptest.NewRecorder()
	zhApp.ServeHTTP(tokZhRec, tokZhReq)
	if tokZhRec.Code != http.StatusBadRequest || !strings.Contains(tokZhRec.Body.String(), "本地开发无鉴权模式") {
		t.Fatalf("zh token error unexpected: %d %s", tokZhRec.Code, tokZhRec.Body.String())
	}
}

package sanitize

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type xssFixture struct {
	HTMLCases []struct {
		Name           string   `json:"name"`
		Input          string   `json:"input"`
		MustContain    []string `json:"mustContain"`
		MustNotContain []string `json:"mustNotContain"`
	} `json:"htmlCases"`
	URLCases []struct {
		URL  string `json:"url"`
		Safe bool   `json:"safe"`
	} `json:"urlCases"`
}

func TestSharedXSSFixtures(t *testing.T) {
	fixturePath := filepath.Join("..", "..", "..", "contracts", "fixtures", "xss-cases.json")
	raw, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var fx xssFixture
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatalf("unmarshal fixture: %v", err)
	}

	for _, tc := range fx.HTMLCases {
		t.Run(tc.Name, func(t *testing.T) {
			out := CardHTML(tc.Input)
			for _, want := range tc.MustContain {
				if !strings.Contains(out, want) {
					t.Errorf("expected sanitized HTML to contain %q, got:\n%s", want, out)
				}
			}
			for _, forbid := range tc.MustNotContain {
				if strings.Contains(strings.ToLower(out), strings.ToLower(forbid)) {
					t.Errorf("expected sanitized HTML NOT to contain %q, got:\n%s", forbid, out)
				}
			}
		})
	}

	for _, u := range fx.URLCases {
		if got := IsSafeURL(u.URL); got != u.Safe {
			t.Errorf("IsSafeURL(%q) = %v, want %v", u.URL, got, u.Safe)
		}
	}
}

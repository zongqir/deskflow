package storage

import (
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/zongqir/deskflow/backend/internal/model"
)

func TestStarterBoardValidAndExplicitFrames(t *testing.T) {
	fixed := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	for _, locale := range []string{"en", "zh-CN"} {
		b := CreateStarterBoardAt("starter-check", locale, fixed)
		if b.SchemaVersion != 2 {
			t.Fatalf("%s: expected schemaVersion 2, got %d", locale, b.SchemaVersion)
		}
		if err := model.ValidateCanvasLayer(&b.Root, 0); err != nil {
			t.Fatalf("%s: invalid starter board: %v", locale, err)
		}
		if len(b.Root.Frames) != 1 || b.Root.Frames[0].ID != "f-selfhost" || b.Root.Frames[0].Tint != "none" {
			t.Fatalf("%s: unexpected starter frames: %+v", locale, b.Root.Frames)
		}
		for _, n := range b.Root.Nodes {
			if n.Title == "" || n.HTML == "" {
				t.Fatalf("%s: node %s missing title or html", locale, n.ID)
			}
		}
	}
}

func TestStarterBoardParityDump(t *testing.T) {
	if os.Getenv("DESKFLOW_STARTER_PARITY") != "1" {
		t.Skip("set DESKFLOW_STARTER_PARITY=1 to emit JSON snapshot for cross-language parity check")
	}
	fixed := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	payload := map[string]model.Board{
		"en":    CreateStarterBoardAt("starter-parity", "en", fixed),
		"zh-CN": CreateStarterBoardAt("starter-parity", "zh-CN", fixed),
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal starter parity payload: %v", err)
	}
	t.Logf("STARTER_PARITY_JSON:%s", raw)
}

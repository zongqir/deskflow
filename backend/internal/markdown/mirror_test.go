package markdown

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/zongqir/deskflow/backend/internal/model"
)

type goldenFixture struct {
	ExpectedContains []string `json:"expectedContains"`
}

func TestSharedBoardRoundtripAndMarkdownGolden(t *testing.T) {
	boardPath := filepath.Join("..", "..", "..", "contracts", "fixtures", "board-roundtrip.json")
	goldenPath := filepath.Join("..", "..", "..", "contracts", "fixtures", "markdown-golden.json")

	boardRaw, err := os.ReadFile(boardPath)
	if err != nil {
		t.Fatalf("read board fixture: %v", err)
	}
	var board model.Board
	if err := json.Unmarshal(boardRaw, &board); err != nil {
		t.Fatalf("unmarshal board: %v", err)
	}
	if err := model.ValidateCanvasLayer(&board.Root, 0); err != nil {
		t.Fatalf("ValidateCanvasLayer failed: %v", err)
	}

	goldenRaw, err := os.ReadFile(goldenPath)
	if err != nil {
		t.Fatalf("read golden fixture: %v", err)
	}
	var golden goldenFixture
	if err := json.Unmarshal(goldenRaw, &golden); err != nil {
		t.Fatalf("unmarshal golden: %v", err)
	}

	md := BoardToMarkdownMirror(board)
	for _, want := range golden.ExpectedContains {
		if !strings.Contains(md, want) {
			t.Errorf("expected Markdown mirror to contain %q\nfull output:\n%s", want, md)
		}
	}

	// Verify inline HTML helpers
	if got := HTMLToMarkdown("<p><strong>核心任务</strong> 处理 <code>p99</code> <mark>重点</mark></p>"); got != "**核心任务** 处理 `p99` ==重点==" {
		t.Errorf("HTMLToMarkdown mismatch: got %q", got)
	}
	if got := ExtractTitleFromHTML("<h1>架构评审</h1><p>补齐降级方案</p>", "未命名"); got != "架构评审" {
		t.Errorf("ExtractTitleFromHTML mismatch: got %q", got)
	}

	// Verify 2-layer nested StageFrame path and cross-board portal annotations
	nestedBoard := model.Board{
		ID:   "b-nested-md",
		Name: "嵌套与传送门镜像",
		Root: model.CanvasLayer{
			Frames: []model.StageFrame{
				{ID: "z1", Title: "研发交付域", X: 0, Y: 0, W: 500, H: 300},
				{ID: "s1", Title: "阶段一", ParentFrameID: "z1", X: 20, Y: 50, W: 220, H: 140},
			},
			Nodes: []model.CardNode{
				{ID: "n1", Title: "接口改造", HTML: "<p>接口改造</p>", FrameID: "s1"},
				{ID: "p1", Title: "Q4 增长子盘", HTML: "<p>Q4 增长子盘</p>", FrameID: "s1", Portal: &model.CardPortalRef{BoardID: "board-q4", NodeID: "t1"}},
			},
		},
	}
	nestedMD := BoardToMarkdownMirror(nestedBoard)
	for _, want := range []string{"阶段:研发交付域 / 阶段一", "传送门:board-q4#t1"} {
		if !strings.Contains(nestedMD, want) {
			t.Errorf("expected nested Markdown mirror to contain %q\nfull output:\n%s", want, nestedMD)
		}
	}
}

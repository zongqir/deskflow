package aiplan

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/zongqir/deskflow/backend/internal/markdown"
)

type aiPlanCasesFixture struct {
	MDToHTMLCases []struct {
		Name                      string   `json:"name"`
		MD                        string   `json:"md"`
		ExpectedHTMLContains      []string `json:"expectedHtmlContains"`
		ExpectedTitle             string   `json:"expectedTitle"`
		ExpectedRoundtripContains []string `json:"expectedRoundtripContains"`
	} `json:"mdToHtmlCases"`
	InvalidMDCases []struct {
		Name                string `json:"name"`
		MD                  string `json:"md"`
		ExpectedErrorSubstr string `json:"expectedErrorSubstr"`
	} `json:"invalidMdCases"`
	InvalidPlanCases []struct {
		Name                string `json:"name"`
		Plan                Plan   `json:"plan"`
		ExpectedErrorSubstr string `json:"expectedErrorSubstr"`
	} `json:"invalidPlanCases"`
}

func fixturesDir(t *testing.T) string {
	t.Helper()
	return filepath.Join("..", "..", "..", "contracts", "fixtures")
}

func TestAIPlanGoldenValidAndCrossLanguageCases(t *testing.T) {
	validRaw, err := os.ReadFile(filepath.Join(fixturesDir(t), "ai-plan-valid.json"))
	if err != nil {
		t.Fatalf("read ai-plan-valid.json: %v", err)
	}
	var validPlan Plan
	if err := json.Unmarshal(validRaw, &validPlan); err != nil {
		t.Fatalf("unmarshal ai-plan-valid.json: %v", err)
	}
	compiled, err := ValidateAndCompile(validPlan)
	if err != nil {
		t.Fatalf("ValidateAndCompile valid fixture failed: %v", err)
	}
	if compiled.Name != "排查线上内存泄漏" || len(compiled.Root.Nodes) != 4 || len(compiled.Root.Frames) != 2 || len(compiled.Root.Edges) != 3 {
		t.Fatalf("unexpected compiled structure: name=%q nodes=%d frames=%d edges=%d", compiled.Name, len(compiled.Root.Nodes), len(compiled.Root.Frames), len(compiled.Root.Edges))
	}
	// Verify nested children depth 2 preserved and explicit FrameID stamped
	if len(compiled.Root.Nodes[1].Children.Nodes) != 2 || len(compiled.Root.Nodes[1].Children.Nodes[1].Children.Nodes) != 1 {
		t.Fatalf("expected 2-level nested children preserved")
	}
	if compiled.Root.Nodes[0].CreatedAt == "" || compiled.Root.Nodes[1].Children.Nodes[0].CreatedAt == "" {
		t.Fatalf("expected compiled AI plan nodes to carry createdAt timestamps")
	}
	for fid, members := range compiled.StageMembers {
		for _, mid := range members {
			found := false
			for _, n := range compiled.Root.Nodes {
				if n.ID == mid {
					found = true
					if n.FrameID != fid {
						t.Fatalf("expected node %q to have explicit FrameID %q, got %q", mid, fid, n.FrameID)
					}
				}
			}
			if !found {
				t.Fatalf("stage member %q not found in root nodes", mid)
			}
		}
	}

	casesRaw, err := os.ReadFile(filepath.Join(fixturesDir(t), "ai-plan-cases.json"))
	if err != nil {
		t.Fatalf("read ai-plan-cases.json: %v", err)
	}
	var fx aiPlanCasesFixture
	if err := json.Unmarshal(casesRaw, &fx); err != nil {
		t.Fatalf("unmarshal ai-plan-cases.json: %v", err)
	}

	for _, tc := range fx.MDToHTMLCases {
		t.Run("md/"+tc.Name, func(t *testing.T) {
			if msg := ValidateLightMarkdown(tc.MD); msg != "" {
				t.Fatalf("expected valid light md, got error: %s", msg)
			}
			htmlOut := MarkdownToCardHTML(tc.MD)
			for _, frag := range tc.ExpectedHTMLContains {
				if !strings.Contains(htmlOut, frag) {
					t.Errorf("html %q missing fragment %q", htmlOut, frag)
				}
			}
			title := markdown.ExtractTitleFromHTML(htmlOut, "未命名")
			if title != tc.ExpectedTitle {
				t.Errorf("title mismatch: got %q want %q", title, tc.ExpectedTitle)
			}
			rt := markdown.HTMLToMarkdown(htmlOut)
			for _, frag := range tc.ExpectedRoundtripContains {
				if !strings.Contains(rt, frag) {
					t.Errorf("roundtrip md %q missing fragment %q", rt, frag)
				}
			}
		})
	}

	for _, tc := range fx.InvalidMDCases {
		t.Run("invalid-md/"+tc.Name, func(t *testing.T) {
			msg := ValidateLightMarkdown(tc.MD)
			if msg == "" || !strings.Contains(strings.ToLower(msg), strings.ToLower(tc.ExpectedErrorSubstr)) {
				t.Errorf("expected error containing %q, got %q", tc.ExpectedErrorSubstr, msg)
			}
		})
	}

	for _, tc := range fx.InvalidPlanCases {
		t.Run("invalid-plan/"+tc.Name, func(t *testing.T) {
			_, err := ValidateAndCompile(tc.Plan)
			if err == nil || !strings.Contains(strings.ToLower(err.Error()), strings.ToLower(tc.ExpectedErrorSubstr)) {
				t.Errorf("expected error containing %q, got %v", tc.ExpectedErrorSubstr, err)
			}
		})
	}
}

func TestAIPlanNestedStagesCollapsedAndPortals(t *testing.T) {
	plan := Plan{
		Name: "嵌套与传送门测试盘",
		Stages: []PlanStage{
			{ID: "z1", Title: "战略域", Tint: "mint"},
			{ID: "s1", Title: "前置调研", Tint: "sky", Parent: "z1", Collapsed: true, Nodes: []string{"n1"}},
			{ID: "s2", Title: "落地阶段", Tint: "amber", Parent: "z1", Nodes: []string{"n2"}},
		},
		Nodes: []PlanNode{
			{ID: "n1", MD: "收集历史数据"},
			{ID: "n2", Portal: &PlanPortal{BoardID: "board-week-1", FallbackTitle: "本周作战桌"}},
		},
		Edges: []PlanEdge{{From: "n1", To: "n2"}},
	}
	res, err := ValidateAndCompile(plan)
	if err != nil {
		t.Fatalf("expected nested + collapsed + portal plan to compile, got %v", err)
	}
	if len(res.Root.Frames) != 3 {
		t.Fatalf("expected 3 frames, got %d", len(res.Root.Frames))
	}
	if res.Root.Frames[1].ParentFrameID != "z1" || !res.Root.Frames[1].Collapsed {
		t.Fatalf("expected s1 parentFrameId=z1 collapsed=true, got %+v", res.Root.Frames[1])
	}
	if res.Root.Nodes[1].Portal == nil || res.Root.Nodes[1].Portal.BoardID != "board-week-1" || res.Root.Nodes[1].Title != "本周作战桌" {
		t.Fatalf("expected portal node compiled cleanly, got %+v", res.Root.Nodes[1])
	}

	// Verify RemapLayerIDs remaps ParentFrameID when IDs collide
	RemapLayerIDs(&res.Root, res.StageMembers, map[string]bool{"z1": true, "s1": true, "n1": true}, "sub")
	if res.Root.Frames[0].ID == "z1" || res.Root.Frames[1].ParentFrameID != res.Root.Frames[0].ID {
		t.Fatalf("expected RemapLayerIDs to remap parentFrameId, got z=%s s1.parent=%s", res.Root.Frames[0].ID, res.Root.Frames[1].ParentFrameID)
	}

	// Depth-3 nesting must be rejected
	deepPlan := Plan{
		Name: "三层嵌套拒绝",
		Stages: []PlanStage{
			{ID: "z1", Title: "域"},
			{ID: "s1", Title: "阶段", Parent: "z1"},
			{ID: "s2", Title: "子子阶段", Parent: "s1", Nodes: []string{"n1"}},
		},
		Nodes: []PlanNode{{ID: "n1", MD: "卡"}},
	}
	if _, err := ValidateAndCompile(deepPlan); err == nil || !strings.Contains(err.Error(), "depth 2") {
		t.Fatalf("expected depth-3 plan error, got %v", err)
	}
}

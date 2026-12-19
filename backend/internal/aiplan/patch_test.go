package aiplan

import (
	"strings"
	"testing"
)

func TestValidateAndCompilePatchRemapsCollisionsAndSanitizes(t *testing.T) {
	ctx := LayerContext{
		Nodes: []LayerNodeSummary{
			{ID: "n1", Title: "现状梳理", Orb: "active"},
			{ID: "n2", Title: "瓶颈分析", Orb: "core", FrameID: "st1"},
		},
		Frames: []LayerFrameSummary{
			{ID: "st1", Title: "第一阶段", Tint: "sky"},
		},
	}
	existingBoardIDs := map[string]bool{
		"n1":  true,
		"n2":  true,
		"st1": true,
		"sub": true, // intentionally collide with candidate new node ID
	}

	appendText := "- [ ] 新增核查项"
	newOrb := "fuzzy"
	raw := RawLayerPatch{
		Summary: "补充两张卡并更新瓶颈",
		AddNodes: []RawPatchAddNode{
			{
				ID:          "sub", // collides with existingBoardIDs["sub"] -> must remap cleanly
				MD:          "### 方案评估\n<script>alert(1)</script>补充要点",
				Orb:         "fuzzy",
				StageID:     "st_new",
				AfterNodeID: "n2",
			},
			{
				ID:      "p2",
				MD:      "### 风险兜底",
				Orb:     "waiting",
				StageID: "st1",
			},
		},
		UpdateNodes: []RawPatchUpdateNode{
			{
				ID:       "n2",
				AppendMD: &appendText,
				Orb:      &newOrb,
			},
		},
		AddEdges: []PlanEdge{
			{From: "n2", To: "sub", Label: "推导"},
			{From: "sub", To: "p2", Dashed: true},
		},
		AddStages: []PlanStage{
			{ID: "st_new", Title: "二期扩展", Tint: "mint", Nodes: []string{"sub"}},
		},
	}

	res, _, err := ValidateAndCompilePatch(raw, ctx, existingBoardIDs)
	if err != nil {
		t.Fatalf("unexpected compile error: %v", err)
	}
	if len(res.AddNodes) != 2 {
		t.Fatalf("expected 2 addNodes, got %d", len(res.AddNodes))
	}
	remappedID := res.AddNodes[0].Node.ID
	if remappedID == "sub" {
		t.Fatalf("expected colliding id 'sub' to be remapped")
	}
	if strings.Contains(res.AddNodes[0].Node.HTML, "<script>") {
		t.Fatalf("expected XSS script tag stripped, got %q", res.AddNodes[0].Node.HTML)
	}
	if len(res.AddEdges) != 2 || res.AddEdges[0].To != remappedID || res.AddEdges[1].From != remappedID {
		t.Fatalf("expected addEdges references updated to %q, got %+v", remappedID, res.AddEdges)
	}
	if len(res.AddStages) != 1 || len(res.AddStages[0].Nodes) != 1 || res.AddStages[0].Nodes[0] != remappedID {
		t.Fatalf("expected addStages node ref updated to %q, got %+v", remappedID, res.AddStages)
	}
	if res.AddNodes[0].StageID != res.AddStages[0].ID {
		t.Fatalf("expected addNode StageID %q to match stage ID %q", res.AddNodes[0].StageID, res.AddStages[0].ID)
	}
}

func TestValidateAndCompilePatchRejectsUnknownUpdateTarget(t *testing.T) {
	ctx := LayerContext{
		Nodes: []LayerNodeSummary{{ID: "n1", Title: "唯一节点"}},
	}
	txt := "更新"
	_, _, err := ValidateAndCompilePatch(RawLayerPatch{
		UpdateNodes: []RawPatchUpdateNode{{ID: "missing", AppendMD: &txt}},
	}, ctx, map[string]bool{"n1": true})
	if err == nil {
		t.Fatalf("expected validation error for unknown update target")
	}
}

func TestValidateGenerateInputNoSilentTruncationLimit(t *testing.T) {
	longPrompt := strings.Repeat("甲", 5000)
	in := GenerateInput{Mode: "board", Prompt: longPrompt}
	if err := validateGenerateInput(&in); err != nil {
		t.Fatalf("expected 5000 rune prompt accepted without truncation, got %v", err)
	}
	built := buildUserPrompt(in)
	if !strings.Contains(built, longPrompt) {
		t.Fatalf("expected buildUserPrompt to preserve full 5000 rune prompt without silent truncation")
	}

	tooLong := GenerateInput{Mode: "board", Prompt: strings.Repeat("乙", MaxPromptRunes+1)}
	if err := validateGenerateInput(&tooLong); err == nil {
		t.Fatalf("expected explicit error above MaxPromptRunes")
	}
}

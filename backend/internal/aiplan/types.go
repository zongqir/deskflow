package aiplan

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/zongqir/deskflow/backend/internal/model"
)

const (
	MaxPromptRunes       = 20000
	MaxExpandPromptRunes = 12000
)

var (
	ErrAINotEnabled       = errors.New("AI 生图功能尚未启用")
	ErrAIUserForbidden    = errors.New("当前账号未开通 AI 生图权限")
	ErrInvalidJobInput    = errors.New("请求参数无效")
	ErrJobAlreadyRunning  = errors.New("已有正在生成的任务，请稍候完成后再试")
	ErrDailyQuotaExceeded = errors.New("今日 AI 生成次数已达上限，明天会自动重置")
)

type Pos struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

type Rect struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	W float64 `json:"w"`
	H float64 `json:"h"`
}

type PlanEdge struct {
	ID      string `json:"id,omitempty"`
	From    string `json:"from"`
	To      string `json:"to"`
	Label   string `json:"label,omitempty"`
	Dashed  bool   `json:"dashed,omitempty"`
	Routing string `json:"routing,omitempty"`
}

// UnmarshalJSON accepts both standard edge objects and shorthand strings ("a -> b : label" or "a -.-> b : label").
func (e *PlanEdge) UnmarshalJSON(data []byte) error {
	var raw string
	if err := json.Unmarshal(data, &raw); err == nil {
		raw = strings.TrimSpace(raw)
		dashed := false
		sep := "->"
		if strings.Contains(raw, "-.->") {
			dashed = true
			sep = "-.->"
		} else if strings.Contains(raw, "-->") {
			sep = "-->"
		}
		parts := strings.SplitN(raw, sep, 2)
		if len(parts) == 2 {
			from := strings.TrimSpace(parts[0])
			right := strings.TrimSpace(parts[1])
			to := right
			label := ""
			idx := strings.Index(right, ":")
			sepLen := 1
			if fullIdx := strings.Index(right, "："); fullIdx >= 0 && (idx < 0 || fullIdx < idx) {
				idx = fullIdx
				sepLen = len("：")
			}
			if idx >= 0 {
				to = strings.TrimSpace(right[:idx])
				label = strings.TrimSpace(right[idx+sepLen:])
			}
			*e = PlanEdge{From: from, To: to, Label: label, Dashed: dashed}
			return nil
		}
	}
	type edgeAlias PlanEdge
	var alias edgeAlias
	if err := json.Unmarshal(data, &alias); err != nil {
		return err
	}
	*e = PlanEdge(alias)
	return nil
}

type PlanPortal struct {
	BoardID       string `json:"boardId"`
	NodeID        string `json:"nodeId,omitempty"`
	FallbackTitle string `json:"fallbackTitle,omitempty"`
}

type PlanStage struct {
	ID        string   `json:"id,omitempty"`
	Title     string   `json:"title"`
	Tint      string   `json:"tint,omitempty"`
	Parent    string   `json:"parent,omitempty"`
	Collapsed bool     `json:"collapsed,omitempty"`
	Nodes     []string `json:"nodes,omitempty"`
	Rect      *Rect    `json:"rect,omitempty"`
}

type PlanLayer struct {
	Nodes  []PlanNode  `json:"nodes"`
	Edges  []PlanEdge  `json:"edges,omitempty"`
	Stages []PlanStage `json:"stages,omitempty"`
}

type PlanNode struct {
	ID        string      `json:"id"`
	MD        string      `json:"md,omitempty"`
	Orb       string      `json:"orb,omitempty"`
	Shape     string      `json:"shape,omitempty"`
	Deadline  string      `json:"deadline,omitempty"`
	Collapsed bool        `json:"collapsed,omitempty"`
	Pos       *Pos        `json:"pos,omitempty"`
	Portal    *PlanPortal `json:"portal,omitempty"`
	Children  *PlanLayer  `json:"children,omitempty"`
}

type Plan struct {
	Name   string      `json:"name"`
	Nodes  []PlanNode  `json:"nodes"`
	Edges  []PlanEdge  `json:"edges,omitempty"`
	Stages []PlanStage `json:"stages,omitempty"`
}

type Issue struct {
	Severity string `json:"severity"`
	Path     string `json:"path"`
	Message  string `json:"message"`
}

type CompileResult struct {
	Name         string
	Root         model.CanvasLayer
	StageMembers map[string][]string
	Warnings     []Issue
}

// LayerNodeSummary provides compact existing-card context for incremental patch_layer prompts.
type LayerNodeSummary struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Text      string `json:"text,omitempty"`
	Orb       string `json:"orb,omitempty"`
	Shape     string `json:"shape,omitempty"`
	FrameID   string `json:"frameId,omitempty"`
	Collapsed bool   `json:"collapsed,omitempty"`
}

type LayerEdgeSummary struct {
	From   string `json:"from"`
	To     string `json:"to"`
	Label  string `json:"label,omitempty"`
	Dashed bool   `json:"dashed,omitempty"`
}

type LayerFrameSummary struct {
	ID            string `json:"id"`
	Title         string `json:"title"`
	Tint          string `json:"tint,omitempty"`
	ParentFrameID string `json:"parentFrameId,omitempty"`
	Collapsed     bool   `json:"collapsed,omitempty"`
}

type LayerContext struct {
	Nodes       []LayerNodeSummary  `json:"nodes"`
	Edges       []LayerEdgeSummary  `json:"edges,omitempty"`
	Frames      []LayerFrameSummary `json:"frames,omitempty"`
	SelectedIDs []string            `json:"selectedIds,omitempty"`
}

type RawPatchAddNode struct {
	ID          string     `json:"id"`
	MD          string     `json:"md"`
	Orb         string     `json:"orb,omitempty"`
	Shape       string     `json:"shape,omitempty"`
	Deadline    string     `json:"deadline,omitempty"`
	Collapsed   bool       `json:"collapsed,omitempty"`
	StageID     string     `json:"stageId,omitempty"`
	AfterNodeID string     `json:"afterNodeId,omitempty"`
	Children    *PlanLayer `json:"children,omitempty"`
}

type RawPatchUpdateNode struct {
	ID        string  `json:"id"`
	MD        *string `json:"md,omitempty"`
	AppendMD  *string `json:"appendMd,omitempty"`
	Orb       *string `json:"orb,omitempty"`
	Shape     *string `json:"shape,omitempty"`
	Deadline  *string `json:"deadline,omitempty"`
	Collapsed *bool   `json:"collapsed,omitempty"`
}

type PatchEdgeRef struct {
	From string `json:"from"`
	To   string `json:"to"`
}

type RawLayerPatch struct {
	Summary     string               `json:"summary"`
	AddNodes    []RawPatchAddNode    `json:"addNodes,omitempty"`
	UpdateNodes []RawPatchUpdateNode `json:"updateNodes,omitempty"`
	AddEdges    []PlanEdge           `json:"addEdges,omitempty"`
	RemoveEdges []PatchEdgeRef       `json:"removeEdges,omitempty"`
	AddStages   []PlanStage          `json:"addStages,omitempty"`
}

type CompiledPatchAddNode struct {
	Node        model.CardNode `json:"node"`
	StageID     string         `json:"stageId,omitempty"`
	AfterNodeID string         `json:"afterNodeId,omitempty"`
}

type CompiledPatchUpdateNode struct {
	ID         string  `json:"id"`
	HTML       *string `json:"html,omitempty"`
	Title      *string `json:"title,omitempty"`
	AppendHTML *string `json:"appendHtml,omitempty"`
	Weight     *int    `json:"weight,omitempty"`
	Flow       *string `json:"flow,omitempty"`
	Done       *bool   `json:"done,omitempty"`
	Shape      *string `json:"shape,omitempty"`
	Deadline   *string `json:"deadline,omitempty"`
	Collapsed  *bool   `json:"collapsed,omitempty"`
}

type CompiledPatchAddStage struct {
	ID            string   `json:"id"`
	Title         string   `json:"title"`
	Tint          string   `json:"tint,omitempty"`
	ParentFrameID string   `json:"parentFrameId,omitempty"`
	Collapsed     bool     `json:"collapsed,omitempty"`
	Nodes         []string `json:"nodes"`
}

type PatchResult struct {
	Summary     string                    `json:"summary"`
	AddNodes    []CompiledPatchAddNode    `json:"addNodes"`
	UpdateNodes []CompiledPatchUpdateNode `json:"updateNodes"`
	AddEdges    []model.EdgeItem          `json:"addEdges"`
	RemoveEdges []PatchEdgeRef            `json:"removeEdges"`
	AddStages   []CompiledPatchAddStage   `json:"addStages"`
}

// OrbToFlags maps a semantic DeskFlow orb name to canonical (weight, flow, done) flags.
// Legacy "clear" is accepted and normalized to "none".
func OrbToFlags(orb string) (weight int, flow string, done bool, ok bool) {
	switch orb {
	case "", "none", "clear":
		return 0, "none", false, true
	case "core":
		return 1, "none", false, true
	case "recede":
		return -1, "none", false, true
	case "active":
		return 0, "active", false, true
	case "fuzzy":
		return 0, "fuzzy", false, true
	case "waiting":
		return 0, "waiting", false, true
	case "done":
		return 0, "none", true, true
	default:
		return 0, "none", false, false
	}
}

// FlagsToOrb maps canonical node flags back to a single semantic DeskFlow orb label.
func FlagsToOrb(weight int, flow string, done bool) string {
	if done {
		return "done"
	}
	if flow == "fuzzy" {
		return "fuzzy"
	}
	if flow == "waiting" {
		return "waiting"
	}
	if weight == 1 {
		return "core"
	}
	if flow == "active" {
		return "active"
	}
	if weight == -1 {
		return "recede"
	}
	return "none"
}

func isZhLocale(locale string) bool {
	return strings.HasPrefix(strings.ToLower(strings.TrimSpace(locale)), "zh")
}

func aiMsg(locale, en, zh string) string {
	if isZhLocale(locale) {
		return zh
	}
	return en
}

func validateGenerateInput(input *GenerateInput) error {
	loc := input.Locale
	input.Mode = strings.TrimSpace(input.Mode)
	if input.Mode == "" {
		input.Mode = "board"
	}
	if input.Mode != "board" && input.Mode != "expand_node" && input.Mode != "patch_layer" {
		return fmt.Errorf("%w: %s", ErrInvalidJobInput, aiMsg(loc, "unsupported generation mode", "不支持的生成模式"))
	}
	input.Prompt = strings.TrimSpace(input.Prompt)
	input.TargetBoardID = strings.TrimSpace(input.TargetBoardID)
	input.ParentNodeTitle = strings.TrimSpace(input.ParentNodeTitle)
	input.ParentNodeText = strings.TrimSpace(input.ParentNodeText)

	maxLen := MaxPromptRunes
	if input.Mode == "expand_node" {
		maxLen = MaxExpandPromptRunes
	}
	if len([]rune(input.Prompt)) > maxLen {
		return fmt.Errorf("%w: %s", ErrInvalidJobInput, aiMsg(loc, fmt.Sprintf("input cannot exceed %d characters", maxLen), fmt.Sprintf("输入内容不能超过 %d 字", maxLen)))
	}
	if input.Mode == "board" && input.Prompt == "" {
		return fmt.Errorf("%w: %s", ErrInvalidJobInput, aiMsg(loc, "please enter a topic to plan", "请输入你想规划的主题"))
	}
	if input.Mode == "expand_node" && input.Prompt == "" && input.ParentNodeTitle == "" && input.ParentNodeText == "" {
		return fmt.Errorf("%w: %s", ErrInvalidJobInput, aiMsg(loc, "missing card content to expand", "缺少要拆解的卡片内容"))
	}
	if input.Mode == "patch_layer" {
		if input.Prompt == "" {
			return fmt.Errorf("%w: %s", ErrInvalidJobInput, aiMsg(loc, "please enter new content to merge into this canvas", "请输入要融入当前画布的新内容"))
		}
		if len(input.LayerContext.Nodes) == 0 {
			return fmt.Errorf("%w: %s", ErrInvalidJobInput, aiMsg(loc, "current canvas is empty; use full board generation instead", "当前画布为空，请使用全盘生成"))
		}
	}
	if len(input.LayerContext.Nodes) > 400 {
		input.LayerContext.Nodes = input.LayerContext.Nodes[:400]
	}
	for i := range input.LayerContext.Nodes {
		input.LayerContext.Nodes[i].Title = truncateRunes(input.LayerContext.Nodes[i].Title, 160)
		input.LayerContext.Nodes[i].Text = truncateRunes(input.LayerContext.Nodes[i].Text, 400)
	}
	if len(input.LayerContext.Edges) > 800 {
		input.LayerContext.Edges = input.LayerContext.Edges[:800]
	}
	if len(input.LayerContext.Frames) > 200 {
		input.LayerContext.Frames = input.LayerContext.Frames[:200]
	}
	if len(input.LayerContext.SelectedIDs) > 200 {
		input.LayerContext.SelectedIDs = input.LayerContext.SelectedIDs[:200]
	}
	if len(input.ExistingIDs) > 4000 {
		input.ExistingIDs = input.ExistingIDs[:4000]
	}
	if len(input.Siblings) > 20 {
		input.Siblings = input.Siblings[:20]
	}
	return nil
}

package aiplan

import (
	"fmt"
	"math"
	"regexp"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/markdown"
	"github.com/zongqir/deskflow/backend/internal/model"
)

var (
	nodeIDRe   = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)
	edgeIDRe   = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)
	isoDateRe  = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
)

type ValidationError struct {
	Issues []Issue
}

func (e *ValidationError) Error() string {
	if len(e.Issues) == 0 {
		return "invalid AI plan"
	}
	parts := make([]string, 0, len(e.Issues))
	for _, iss := range e.Issues {
		parts = append(parts, fmt.Sprintf("%s: %s", iss.Path, iss.Message))
	}
	return strings.Join(parts, "; ")
}

func isFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

func isValidShape(s string) bool {
	return s == "" || s == "rect" || s == "pill" || s == "decision"
}

func isValidRouting(s string) bool {
	return s == "" || s == "curve" || s == "ortho"
}

func isValidTint(s string) bool {
	return s == "" || s == "none" || s == "sky" || s == "mint" || s == "amber" || s == "lavender"
}

// CompileNode converts a validated single PlanNode (without recursing children) into a sanitized model.CardNode.
func CompileNode(n PlanNode, fallbackPos Pos) (model.CardNode, error) {
	if !nodeIDRe.MatchString(n.ID) {
		return model.CardNode{}, fmt.Errorf("invalid node id %q", n.ID)
	}
	var portal *model.CardPortalRef
	if n.Portal != nil {
		bid := strings.TrimSpace(n.Portal.BoardID)
		nid := strings.TrimSpace(n.Portal.NodeID)
		ft := strings.TrimSpace(n.Portal.FallbackTitle)
		if !model.BoardIDRe.MatchString(bid) {
			return model.CardNode{}, fmt.Errorf("node %q: invalid portal boardId %q", n.ID, n.Portal.BoardID)
		}
		if nid != "" && !nodeIDRe.MatchString(nid) {
			return model.CardNode{}, fmt.Errorf("node %q: invalid portal nodeId %q", n.ID, n.Portal.NodeID)
		}
		if len([]rune(ft)) > 240 {
			return model.CardNode{}, fmt.Errorf("node %q: portal fallbackTitle exceeds 240 chars", n.ID)
		}
		portal = &model.CardPortalRef{BoardID: bid, NodeID: nid, FallbackTitle: ft}
	}
	mdText := n.MD
	if strings.TrimSpace(mdText) == "" {
		if portal == nil {
			return model.CardNode{}, fmt.Errorf("node %q md content is required", n.ID)
		}
		if portal.FallbackTitle != "" {
			mdText = portal.FallbackTitle
		} else {
			mdText = portal.BoardID
		}
	}
	if mdErr := ValidateLightMarkdown(mdText); mdErr != "" {
		return model.CardNode{}, fmt.Errorf("node %q: %s", n.ID, mdErr)
	}
	weight, flow, done, ok := OrbToFlags(n.Orb)
	if !ok {
		return model.CardNode{}, fmt.Errorf("node %q: invalid orb %q", n.ID, n.Orb)
	}
	if !isValidShape(n.Shape) {
		return model.CardNode{}, fmt.Errorf("node %q: invalid shape %q", n.ID, n.Shape)
	}
	if n.Deadline != "" {
		if !isoDateRe.MatchString(n.Deadline) {
			return model.CardNode{}, fmt.Errorf("node %q: invalid deadline %q", n.ID, n.Deadline)
		}
		if _, err := time.Parse("2006-01-02", n.Deadline); err != nil {
			return model.CardNode{}, fmt.Errorf("node %q: invalid calendar deadline %q", n.ID, n.Deadline)
		}
	}
	if len([]rune(mdText)) > 8000 {
		return model.CardNode{}, fmt.Errorf("node %q: md content exceeds 8000 chars", n.ID)
	}
	x, y := fallbackPos.X, fallbackPos.Y
	if n.Pos != nil {
		if !isFinite(n.Pos.X) || !isFinite(n.Pos.Y) {
			return model.CardNode{}, fmt.Errorf("node %q: invalid pos coordinates", n.ID)
		}
		x, y = n.Pos.X, n.Pos.Y
	}

	htmlBody := MarkdownToCardHTML(mdText)
	title := markdown.ExtractTitleFromHTML(htmlBody, "未命名")
	return model.CardNode{
		ID:        n.ID,
		HTML:      htmlBody,
		Title:     title,
		X:         x,
		Y:         y,
		Weight:    weight,
		Flow:      flow,
		Done:      done,
		Shape:     n.Shape,
		Deadline:  n.Deadline,
		Collapsed: n.Collapsed,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
		Portal:    portal,
		Children: model.CanvasLayer{
			Nodes: []model.CardNode{},
			Edges: []model.EdgeItem{},
		},
	}, nil
}

// ValidateAndCompile validates a full Plan tree and compiles it into a bluemonday-sanitized model.CanvasLayer.
func ValidateAndCompile(plan Plan) (*CompileResult, error) {
	var errs []Issue
	var warns []Issue

	name := strings.TrimSpace(plan.Name)
	if name == "" {
		errs = append(errs, Issue{Severity: "error", Path: "name", Message: "board name is required"})
	} else if len([]rune(name)) > 160 {
		errs = append(errs, Issue{Severity: "error", Path: "name", Message: "board name exceeds 160 characters"})
	}

	globalIDs := make(map[string]bool)
	stageState := &stageCompileState{
		usedFrameIDs: make(map[string]bool),
		stageMembers: make(map[string][]string),
	}

	var compileLayer func(layer PlanLayer, layerPath string, depth int) model.CanvasLayer
	compileLayer = func(layer PlanLayer, layerPath string, depth int) model.CanvasLayer {
		out := model.CanvasLayer{
			Nodes: []model.CardNode{},
			Edges: []model.EdgeItem{},
		}
		if depth > model.MaxLayerDepth {
			errs = append(errs, Issue{
				Severity: "error",
				Path:     layerPath,
				Message:  fmt.Sprintf("nesting depth exceeds maximum (%d)", model.MaxLayerDepth),
			})
			return out
		}

		if len(layer.Nodes) > 12 && len(layer.Stages) == 0 {
			warns = append(warns, Issue{
				Severity: "warning",
				Path:     layerPath,
				Message:  fmt.Sprintf("layer has %d cards without stages; consider grouping or nesting into children", len(layer.Nodes)),
			})
		}

		localIDs := make(map[string]bool, len(layer.Nodes))
		nodeCoords := make(map[string]Pos, len(layer.Nodes))
		var decisionIDs []string

		for i, n := range layer.Nodes {
			np := fmt.Sprintf("%s.nodes[%d]", layerPath, i)
			if !nodeIDRe.MatchString(n.ID) {
				errs = append(errs, Issue{Severity: "error", Path: np + ".id", Message: fmt.Sprintf("invalid node id %q", n.ID)})
				continue
			}
			if globalIDs[n.ID] {
				errs = append(errs, Issue{Severity: "error", Path: np + ".id", Message: fmt.Sprintf("duplicate node id %q", n.ID)})
				continue
			}
			globalIDs[n.ID] = true
			localIDs[n.ID] = true

			trimmedMD := strings.TrimSpace(n.MD)
			if trimmedMD == "" && n.Portal == nil {
				errs = append(errs, Issue{Severity: "error", Path: np + ".md", Message: "node md content is required"})
				continue
			}
			if trimmedMD != "" {
				if mdErr := ValidateLightMarkdown(n.MD); mdErr != "" {
					errs = append(errs, Issue{Severity: "error", Path: np + ".md", Message: mdErr})
					continue
				}
				lineCount := len(strings.Split(strings.ReplaceAll(trimmedMD, "\r\n", "\n"), "\n"))
				if len([]rune(trimmedMD)) > 160 || lineCount > 5 {
					warns = append(warns, Issue{
						Severity: "warning",
						Path:     np + ".md",
						Message:  fmt.Sprintf("card %q has %d chars / %d lines; keep cards crisp and move detail into children", n.ID, len([]rune(trimmedMD)), lineCount),
					})
				}
			}

			seed := Pos{X: float64(i%4) * 260, Y: float64(i/4) * 140}
			compiled, err := CompileNode(n, seed)
			if err != nil {
				errs = append(errs, Issue{Severity: "error", Path: np, Message: err.Error()})
				continue
			}
			if n.Shape == "decision" {
				decisionIDs = append(decisionIDs, n.ID)
			}
			if n.Children != nil {
				compiled.Children = compileLayer(*n.Children, np+".children", depth+1)
			}
			nodeCoords[compiled.ID] = Pos{X: compiled.X, Y: compiled.Y}
			out.Nodes = append(out.Nodes, compiled)
		}

		outEdges := make(map[string][]PlanEdge)
		usedEdgeIDs := make(map[string]bool, len(layer.Edges))
		edgeSeq := 0
		for i, e := range layer.Edges {
			ep := fmt.Sprintf("%s.edges[%d]", layerPath, i)
			if !localIDs[e.From] {
				errs = append(errs, Issue{Severity: "error", Path: ep + ".from", Message: fmt.Sprintf("unknown edge source %q", e.From)})
				continue
			}
			if !localIDs[e.To] {
				errs = append(errs, Issue{Severity: "error", Path: ep + ".to", Message: fmt.Sprintf("unknown edge target %q", e.To)})
				continue
			}
			if e.From == e.To {
				errs = append(errs, Issue{Severity: "error", Path: ep, Message: fmt.Sprintf("self-loop edge on %q is not allowed", e.From)})
				continue
			}
			if !isValidRouting(e.Routing) {
				errs = append(errs, Issue{Severity: "error", Path: ep + ".routing", Message: fmt.Sprintf("invalid routing %q", e.Routing)})
				continue
			}
			if len([]rune(e.Label)) > 240 {
				errs = append(errs, Issue{Severity: "error", Path: ep + ".label", Message: "edge label exceeds 240 chars"})
				continue
			}
			eid := e.ID
			if eid == "" {
				cand := fmt.Sprintf("e-%s-%s-%d", e.From, e.To, i+1)
				if len(cand) > 128 || usedEdgeIDs[cand] {
					for {
						edgeSeq++
						c := fmt.Sprintf("e-%d", edgeSeq)
						if !usedEdgeIDs[c] {
							cand = c
							break
						}
					}
				}
				eid = cand
			} else if !edgeIDRe.MatchString(eid) {
				errs = append(errs, Issue{Severity: "error", Path: ep + ".id", Message: fmt.Sprintf("invalid edge id %q", eid)})
				continue
			} else if usedEdgeIDs[eid] {
				errs = append(errs, Issue{Severity: "error", Path: ep + ".id", Message: fmt.Sprintf("duplicate edge id %q", eid)})
				continue
			}
			usedEdgeIDs[eid] = true
			outEdges[e.From] = append(outEdges[e.From], e)
			out.Edges = append(out.Edges, model.EdgeItem{
				ID:      eid,
				From:    e.From,
				To:      e.To,
				Label:   strings.TrimSpace(e.Label),
				Dashed:  e.Dashed,
				Routing: e.Routing,
			})
		}

		for _, decID := range decisionIDs {
			outs := outEdges[decID]
			if len(outs) < 2 {
				warns = append(warns, Issue{
					Severity: "warning",
					Path:     layerPath,
					Message:  fmt.Sprintf("decision node %q has %d outgoing edge(s); expected >= 2 labeled branches", decID, len(outs)),
				})
			} else {
				for _, oe := range outs {
					if strings.TrimSpace(oe.Label) == "" {
						warns = append(warns, Issue{
							Severity: "warning",
							Path:     layerPath,
							Message:  fmt.Sprintf("decision node %q has unlabeled branch edge(s)", decID),
						})
						break
					}
				}
			}
		}

		compileLayerStages(layer.Stages, layerPath, localIDs, nodeCoords, &out, stageState)

		return out
	}

	root := compileLayer(PlanLayer{
		Nodes:  plan.Nodes,
		Edges:  plan.Edges,
		Stages: plan.Stages,
	}, "root", 0)
	errs = append(errs, stageState.errs...)

	if len(errs) > 0 {
		return nil, &ValidationError{Issues: errs}
	}
	model.NormalizeCanvasLayer(&root)
	if err := model.ValidateCanvasLayer(&root, 0); err != nil {
		return nil, &ValidationError{Issues: []Issue{{Severity: "error", Path: "root", Message: err.Error()}}}
	}
	return &CompileResult{
		Name:         name,
		Root:         root,
		StageMembers: stageState.stageMembers,
		Warnings:     warns,
	}, nil
}

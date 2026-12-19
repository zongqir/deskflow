package model

import (
	"encoding/json"
	"errors"
	"math"
	"regexp"
	"time"
)

const (
	MaxLayerDepth  = 32
	MaxTotalNodes  = 2500
	MaxLayerEdges  = 5000
	MaxLayerFrames = 200
	CardMinW       = 120
	CardMaxW       = 640
	CardMinH       = 22
	CardMaxH       = 560
)

var BoardIDRe = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)

type ViewportState struct {
	X     float64 `json:"x"`
	Y     float64 `json:"y"`
	Scale float64 `json:"scale"`
}

type Point struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

type EdgeItem struct {
	ID       string `json:"id"`
	From     string `json:"from"`
	To       string `json:"to"`
	FromSide string `json:"fromSide,omitempty"`
	ToSide   string `json:"toSide,omitempty"`
	Bend     *Point `json:"bend,omitempty"`
	Label    string `json:"label,omitempty"`
	Dashed   bool   `json:"dashed,omitempty"`
	Routing  string `json:"routing,omitempty"`
}

type StageFrame struct {
	ID            string  `json:"id"`
	Title         string  `json:"title"`
	X             float64 `json:"x"`
	Y             float64 `json:"y"`
	W             float64 `json:"w"`
	H             float64 `json:"h"`
	Tint          string  `json:"tint,omitempty"`
	Pinned        bool    `json:"pinned,omitempty"`
	ParentFrameID string  `json:"parentFrameId,omitempty"`
	Collapsed     bool    `json:"collapsed,omitempty"`
}

type CardPortalRef struct {
	BoardID       string `json:"boardId"`
	NodeID        string `json:"nodeId,omitempty"`
	FallbackTitle string `json:"fallbackTitle,omitempty"`
}

type BoardBacklinkGroup struct {
	BoardID   string `json:"boardId"`
	BoardName string `json:"boardName"`
	Count     int    `json:"count"`
}

type BoardBacklink struct {
	FromBoardID   string   `json:"fromBoardId"`
	FromBoardName string   `json:"fromBoardName"`
	FromPath      []string `json:"fromPath"`
	FromNodeID    string   `json:"fromNodeId"`
	FromNodeTitle string   `json:"fromNodeTitle"`
	TargetNodeID  string   `json:"targetNodeId,omitempty"`
}

type PortalTargetState struct {
	Key          string   `json:"key"`
	BoardID      string   `json:"boardId"`
	NodeID       string   `json:"nodeId,omitempty"`
	Status       string   `json:"status"`
	BoardName    string   `json:"boardName,omitempty"`
	TrashID      string   `json:"trashId,omitempty"`
	CardCount    int      `json:"cardCount,omitempty"`
	DoneCount    int      `json:"doneCount,omitempty"`
	CoreCount    int      `json:"coreCount,omitempty"`
	ActiveCount  int      `json:"activeCount,omitempty"`
	WaitingCount int      `json:"waitingCount,omitempty"`
	FuzzyCount   int      `json:"fuzzyCount,omitempty"`
	UrgentCount  int      `json:"urgentCount,omitempty"`
	CardTitle    string   `json:"cardTitle,omitempty"`
	CardPath     []string `json:"cardPath,omitempty"`
	CardTrail    []string `json:"cardTrail,omitempty"`
	CardWeight   int      `json:"cardWeight,omitempty"`
	CardFlow     string   `json:"cardFlow,omitempty"`
	CardDone     bool     `json:"cardDone,omitempty"`
	CardDeadline string   `json:"cardDeadline,omitempty"`
}

type BoardRelationsResponse struct {
	BoardID       string                       `json:"boardId"`
	Backlinks     []BoardBacklink              `json:"backlinks"`
	PortalTargets map[string]PortalTargetState `json:"portalTargets"`
}

type CanvasLayer struct {
	Nodes    []CardNode     `json:"nodes"`
	Edges    []EdgeItem     `json:"edges"`
	Frames   []StageFrame   `json:"frames,omitempty"`
	Viewport *ViewportState `json:"viewport,omitempty"`
}

type CardNode struct {
	ID       string      `json:"id"`
	HTML     string      `json:"html"`
	Title    string      `json:"title"`
	X        float64     `json:"x"`
	Y        float64     `json:"y"`
	W        *float64    `json:"w,omitempty"`
	H        *float64    `json:"h,omitempty"`
	FrameID  string      `json:"frameId,omitempty"`
	Weight   int         `json:"weight"`
	Flow     string      `json:"flow"`
	Done     bool        `json:"done"`
	Shape     string         `json:"shape,omitempty"`
	Deadline  string         `json:"deadline,omitempty"`
	CreatedAt string         `json:"createdAt,omitempty"`
	Portal    *CardPortalRef `json:"portal,omitempty"`
	Children CanvasLayer    `json:"children"`
}

// UnmarshalJSON transparently migrates legacy "clarity" ("clear" -> "none", "fuzzy" -> "fuzzy") into "flow".
func (n *CardNode) UnmarshalJSON(data []byte) error {
	type cardNodeAlias CardNode
	var aux struct {
		cardNodeAlias
		LegacyClarity string `json:"clarity"`
	}
	if err := json.Unmarshal(data, &aux); err != nil {
		return err
	}
	*n = CardNode(aux.cardNodeAlias)
	if n.Flow == "" {
		if aux.LegacyClarity != "" {
			if aux.LegacyClarity == "clear" {
				n.Flow = "none"
			} else {
				n.Flow = aux.LegacyClarity
			}
		} else {
			n.Flow = "none"
		}
	} else if n.Flow == "clear" {
		n.Flow = "none"
	}
	return nil
}

type SweptItem struct {
	Title    string   `json:"title"`
	Path     []string `json:"path"`
	SweptAt  string   `json:"sweptAt"`
	Deadline string   `json:"deadline,omitempty"`
	Weight   int      `json:"weight"`
}

type Board struct {
	ID        string      `json:"id"`
	Name      string      `json:"name"`
	Archived  bool        `json:"archived"`
	CreatedAt string      `json:"createdAt"`
	UpdatedAt string      `json:"updatedAt"`
	Rev           int         `json:"rev,omitempty"`
	SchemaVersion int         `json:"schemaVersion,omitempty"`
	SweptLog      []SweptItem `json:"sweptLog,omitempty"`
	Root          CanvasLayer `json:"root"`
}

type SaveBoardPayload struct {
	ID                *string      `json:"id,omitempty"`
	Name              *string      `json:"name,omitempty"`
	Archived          *bool        `json:"archived,omitempty"`
	CreatedAt         *string      `json:"createdAt,omitempty"`
	UpdatedAt         *string      `json:"updatedAt,omitempty"`
	Rev               *int         `json:"rev,omitempty"`
	SchemaVersion     *int         `json:"schemaVersion,omitempty"`
	ExpectedRev       *int         `json:"expectedRev,omitempty"`
	ExpectedUpdatedAt *string      `json:"expectedUpdatedAt,omitempty"`
	SweptLog          *[]SweptItem `json:"sweptLog,omitempty"`
	Root              *CanvasLayer `json:"root,omitempty"`
}

type BoardSummary struct {
	ID            string               `json:"id"`
	Name          string               `json:"name"`
	Archived      bool                 `json:"archived"`
	CreatedAt     string               `json:"createdAt"`
	UpdatedAt     string               `json:"updatedAt"`
	CardCount     int                  `json:"cardCount"`
	DoneCount     int                  `json:"doneCount,omitempty"`
	CoreCount     int                  `json:"coreCount"`
	ActiveCount   int                  `json:"activeCount,omitempty"`
	WaitingCount  int                  `json:"waitingCount,omitempty"`
	FuzzyCount    int                  `json:"fuzzyCount"`
	UrgentCount   int                  `json:"urgentCount"`
	BacklinkCount int                  `json:"backlinkCount,omitempty"`
	ReferencedBy  []BoardBacklinkGroup `json:"referencedBy,omitempty"`
}

type SearchHit struct {
	BoardID   string   `json:"boardId"`
	BoardName string   `json:"boardName"`
	Archived  bool     `json:"archived"`
	NodeID    string   `json:"nodeId"`
	Path      []string `json:"path"`
	Trail     []string `json:"trail"`
	Title     string   `json:"title"`
	Snippet   string   `json:"snippet"`
	Weight    int      `json:"weight"`
	Flow      string   `json:"flow"`
	Done      bool     `json:"done"`
	Deadline  string   `json:"deadline,omitempty"`
	Urgent    bool     `json:"urgent"`
	Overdue   bool     `json:"overdue"`
}

type WorkspaceTriageItem struct {
	BoardID           string   `json:"boardId"`
	BoardName         string   `json:"boardName"`
	NodeID            string   `json:"nodeId"`
	Path              []string `json:"path"`
	Trail             []string `json:"trail"`
	Title             string   `json:"title"`
	Bucket            string   `json:"bucket"`
	Weight            int      `json:"weight"`
	Flow              string   `json:"flow"`
	Deadline          string   `json:"deadline,omitempty"`
	DeadlineDiffDays  *int     `json:"deadlineDiffDays,omitempty"`
	BlockedDownstream int      `json:"blockedDownstream"`
	IsBottleneck      bool     `json:"isBottleneck"`
	BlockerTitles     []string `json:"blockerTitles"`
	BlockedByAncestor bool     `json:"blockedByAncestor"`
	InDependencyFlow  bool     `json:"inDependencyFlow"`
	ActiveSubCount    int      `json:"activeSubCount"`
}

type WorkspaceTriage struct {
	Clarify               []WorkspaceTriageItem `json:"clarify"`
	Urgent                []WorkspaceTriageItem `json:"urgent"`
	Actionable            []WorkspaceTriageItem `json:"actionable"`
	Blocked               []WorkspaceTriageItem `json:"blocked"`
	BoardCount            int                   `json:"boardCount"`
	OmittedLowSignalCount int                   `json:"omittedLowSignalCount"`
}

type AuthUserInfo struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

func isFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

func isValidPortSide(s string) bool {
	return s == "" || s == "top" || s == "right" || s == "bottom" || s == "left"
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

func isValidISODate(s string) bool {
	if s == "" {
		return true
	}
	if len(s) != 10 {
		return false
	}
	_, err := time.Parse("2006-01-02", s)
	return err == nil
}

func isValidOptionalTimestamp(s string) bool {
	if s == "" {
		return true
	}
	if len(s) > 64 {
		return false
	}
	if _, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return true
	}
	_, err := time.Parse(time.RFC3339, s)
	return err == nil
}

// ValidateCanvasLayer enforces structural invariants, resource ceilings, and recursion depth limit (<= 32).
func ValidateCanvasLayer(layer *CanvasLayer, depth int) error {
	totalNodes := 0
	return validateCanvasLayerWithBudget(layer, depth, &totalNodes)
}

func validateCanvasLayerWithBudget(layer *CanvasLayer, depth int, totalNodes *int) error {
	if layer == nil {
		return errors.New("canvas layer is required")
	}
	if depth > MaxLayerDepth {
		return errors.New("canvas nesting depth exceeds maximum")
	}
	if layer.Nodes == nil || layer.Edges == nil {
		return errors.New("canvas layer requires nodes and edges arrays")
	}
	if len(layer.Frames) > MaxLayerFrames {
		return errors.New("stage frame count exceeds maximum")
	}
	if len(layer.Edges) > MaxLayerEdges {
		return errors.New("edge count exceeds maximum")
	}
	*totalNodes += len(layer.Nodes)
	if *totalNodes > MaxTotalNodes {
		return errors.New("total card node count exceeds maximum")
	}
	if layer.Viewport != nil {
		if !isFinite(layer.Viewport.X) || !isFinite(layer.Viewport.Y) || !isFinite(layer.Viewport.Scale) || layer.Viewport.Scale <= 0 {
			return errors.New("invalid viewport state")
		}
	}
	nodeByID := make(map[string]*CardNode, len(layer.Nodes))
	for i := range layer.Nodes {
		n := &layer.Nodes[i]
		if n.ID == "" || len(n.ID) > 128 {
			return errors.New("invalid card node id")
		}
		if _, dup := nodeByID[n.ID]; dup {
			return errors.New("duplicate card node id")
		}
		nodeByID[n.ID] = n
	}
	frameIDs := make(map[string]bool, len(layer.Frames))
	for i := range layer.Frames {
		f := &layer.Frames[i]
		if f.ID == "" || len(f.ID) > 128 || len([]rune(f.Title)) > 240 {
			return errors.New("invalid stage frame metadata")
		}
		if frameIDs[f.ID] {
			return errors.New("duplicate stage frame id")
		}
		if !isFinite(f.X) || !isFinite(f.Y) || !isFinite(f.W) || !isFinite(f.H) {
			return errors.New("invalid stage frame geometry")
		}
		if !isValidTint(f.Tint) {
			return errors.New("invalid stage frame tint")
		}
		frameIDs[f.ID] = true
	}
	if err := validateStageFrameHierarchy(layer.Frames); err != nil {
		return err
	}
	for i := range layer.Nodes {
		n := &layer.Nodes[i]
		if !isFinite(n.X) || !isFinite(n.Y) {
			return errors.New("invalid card node coordinates")
		}
		if n.W != nil && (!isFinite(*n.W) || *n.W < CardMinW || *n.W > CardMaxW) {
			return errors.New("invalid card node width")
		}
		if n.H != nil && (!isFinite(*n.H) || *n.H < CardMinH || *n.H > CardMaxH) {
			return errors.New("invalid card node height")
		}
		if n.Weight != -1 && n.Weight != 0 && n.Weight != 1 {
			return errors.New("invalid card weight")
		}
		if n.Flow != "none" && n.Flow != "active" && n.Flow != "fuzzy" && n.Flow != "waiting" {
			return errors.New("invalid card flow")
		}
		if !isValidShape(n.Shape) {
			return errors.New("invalid card shape")
		}
		if !isValidISODate(n.Deadline) {
			return errors.New("invalid card deadline format")
		}
		if !isValidOptionalTimestamp(n.CreatedAt) {
			return errors.New("invalid card createdAt format")
		}
		if n.FrameID != "" && !frameIDs[n.FrameID] {
			return errors.New("card frameId references missing stage frame")
		}
		if err := validateCardPortal(n.Portal); err != nil {
			return err
		}
		if n.Children.Nodes != nil || n.Children.Edges != nil || len(n.Children.Frames) > 0 || n.Children.Viewport != nil {
			if n.Children.Nodes == nil {
				n.Children.Nodes = []CardNode{}
			}
			if n.Children.Edges == nil {
				n.Children.Edges = []EdgeItem{}
			}
			if err := validateCanvasLayerWithBudget(&n.Children, depth+1, totalNodes); err != nil {
				return err
			}
		} else {
			n.Children.Nodes = []CardNode{}
			n.Children.Edges = []EdgeItem{}
		}
	}
	edgeIDs := make(map[string]bool, len(layer.Edges))
	for i := range layer.Edges {
		e := &layer.Edges[i]
		if e.ID == "" || len(e.ID) > 128 {
			return errors.New("invalid edge id")
		}
		if edgeIDs[e.ID] {
			return errors.New("duplicate edge id")
		}
		edgeIDs[e.ID] = true
		if e.From == "" || e.To == "" || e.From == e.To {
			return errors.New("invalid edge endpoints")
		}
		if _, ok := nodeByID[e.From]; !ok {
			return errors.New("edge from references missing node")
		}
		if _, ok := nodeByID[e.To]; !ok {
			return errors.New("edge to references missing node")
		}
		if !isValidPortSide(e.FromSide) || !isValidPortSide(e.ToSide) || !isValidRouting(e.Routing) {
			return errors.New("invalid edge metadata")
		}
		if e.Bend != nil && (!isFinite(e.Bend.X) || !isFinite(e.Bend.Y)) {
			return errors.New("invalid edge bend")
		}
		if len([]rune(e.Label)) > 240 {
			return errors.New("edge label too long")
		}
	}
	return nil
}

// SanitizeLayerOwnership repairs dangling frameId references in-place.
func SanitizeLayerOwnership(layer *CanvasLayer) {
	if layer == nil {
		return
	}
	sanitizeStageFrameHierarchy(layer.Frames)
	frameIDs := make(map[string]bool, len(layer.Frames))
	for _, f := range layer.Frames {
		frameIDs[f.ID] = true
	}
	for i := range layer.Nodes {
		if layer.Nodes[i].FrameID != "" && !frameIDs[layer.Nodes[i].FrameID] {
			layer.Nodes[i].FrameID = ""
		}
	}
}

// NormalizeCanvasLayer guarantees non-nil slices and canonical flow invariants.
func NormalizeCanvasLayer(layer *CanvasLayer) {
	if layer.Nodes == nil {
		layer.Nodes = []CardNode{}
	}
	if layer.Edges == nil {
		layer.Edges = []EdgeItem{}
	}
	SanitizeLayerOwnership(layer)
	for i := range layer.Nodes {
		n := &layer.Nodes[i]
		if n.Flow == "" || n.Flow == "clear" {
			n.Flow = "none"
		}
		if n.Weight == -1 && n.Flow == "active" {
			n.Flow = "none"
		}
		NormalizeCanvasLayer(&n.Children)
	}
}

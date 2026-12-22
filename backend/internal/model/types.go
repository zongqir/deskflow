package model

import (
	"encoding/json"
	"regexp"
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
	Collapsed bool           `json:"collapsed,omitempty"`
	Children  CanvasLayer    `json:"children"`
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

package storage

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/markdown"
	"github.com/zongqir/deskflow/backend/internal/model"
)

type TransferResult struct {
	SourceBoard model.Board
	TargetBoard model.Board
	MovedCount  int
}

func mintFreshTransferID(prefix string) string {
	b := make([]byte, 5)
	_, _ = rand.Read(b)
	return prefix + "-" + hex.EncodeToString(b)
}

func remapLayerIDsRecursive(layer *model.CanvasLayer) {
	idMap := make(map[string]string, len(layer.Nodes))
	for i := range layer.Nodes {
		oldID := layer.Nodes[i].ID
		newID := mintFreshTransferID("n")
		idMap[oldID] = newID
		layer.Nodes[i].ID = newID
		if len(layer.Nodes[i].Children.Nodes) > 0 {
			remapLayerIDsRecursive(&layer.Nodes[i].Children)
		}
	}
	nextEdges := make([]model.EdgeItem, 0, len(layer.Edges))
	for _, e := range layer.Edges {
		nf, okF := idMap[e.From]
		nt, okT := idMap[e.To]
		if !okF || !okT || nf == nt {
			continue
		}
		e.ID = mintFreshTransferID("e")
		e.From = nf
		e.To = nt
		nextEdges = append(nextEdges, e)
	}
	layer.Edges = nextEdges

	if len(layer.Frames) > 0 {
		frameMap := make(map[string]string, len(layer.Frames))
		for i := range layer.Frames {
			newFID := mintFreshTransferID("f")
			frameMap[layer.Frames[i].ID] = newFID
			layer.Frames[i].ID = newFID
		}
		for i := range layer.Frames {
			if layer.Frames[i].ParentFrameID != "" {
				layer.Frames[i].ParentFrameID = frameMap[layer.Frames[i].ParentFrameID]
			}
		}
		for i := range layer.Nodes {
			if layer.Nodes[i].FrameID != "" {
				layer.Nodes[i].FrameID = frameMap[layer.Nodes[i].FrameID]
			}
		}
	}
}

func estimateTransferCardWidth(n model.CardNode) float64 {
	plain := markdown.HTMLToPlainText(n.HTML)
	if plain == "" {
		plain = n.Title
	}
	maxCols := 0.0
	for _, line := range strings.Split(plain, "\n") {
		cols := 0.0
		for _, r := range line {
			if r > 0x7f {
				cols += 2
			} else {
				cols += 1
			}
		}
		if cols > maxCols {
			maxCols = cols
		}
	}
	w := math.Round(maxCols*7.5 + 36)
	if w < 160 {
		return 160
	}
	if w > 340 {
		return 340
	}
	return w
}

func computeTransferOffset(existing []model.CardNode, existingFrames []model.StageFrame, incoming []model.CardNode) (float64, float64) {
	if len(incoming) == 0 {
		return 0, 0
	}
	minInX := math.Inf(1)
	minInY := math.Inf(1)
	for _, n := range incoming {
		if n.X < minInX {
			minInX = n.X
		}
		if n.Y < minInY {
			minInY = n.Y
		}
	}
	if len(existing) == 0 && len(existingFrames) == 0 {
		return math.Round(-minInX), math.Round(-minInY)
	}
	maxExistRight := math.Inf(-1)
	minExistY := math.Inf(1)
	for _, n := range existing {
		right := n.X + estimateTransferCardWidth(n)
		if right > maxExistRight {
			maxExistRight = right
		}
		if n.Y < minExistY {
			minExistY = n.Y
		}
	}
	for _, f := range existingFrames {
		if right := f.X + f.W; right > maxExistRight {
			maxExistRight = right
		}
		if f.Y < minExistY {
			minExistY = f.Y
		}
	}
	targetX := math.Round(maxExistRight + 90)
	targetY := math.Round(minExistY)
	return targetX - minInX, targetY - minInY
}

// TransferCards atomically moves selected cards (with nested children & internal edges)
// from srcBoardID@srcPath into dstBoardID's root layer under a single per-user lock.
func (s *BoardStorage) TransferCards(
	srcBoardID string,
	srcPath []string,
	nodeIDs []string,
	dstBoardID string,
	sourceExpectedRev *int,
) (TransferResult, error) {
	cleanSrc, err := safeID(srcBoardID)
	if err != nil {
		return TransferResult{}, err
	}
	cleanDst, err := safeID(dstBoardID)
	if err != nil {
		return TransferResult{}, err
	}
	if cleanSrc == cleanDst {
		return TransferResult{}, &ValidationError{Msg: "目标盘面不能与当前盘面相同"}
	}
	if len(nodeIDs) == 0 || len(nodeIDs) > 200 {
		return TransferResult{}, &ValidationError{Msg: "请选择 1~200 张要移动的卡片"}
	}

	moveSet := make(map[string]bool, len(nodeIDs))
	for _, id := range nodeIDs {
		if id != "" {
			moveSet[id] = true
		}
	}
	if len(moveSet) == 0 {
		return TransferResult{}, &ValidationError{Msg: "未指定有效卡片"}
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.ensureInitLocked(); err != nil {
		return TransferResult{}, err
	}

	srcBoard, err := s.readBoardUnsafeLocked(cleanSrc)
	if err != nil {
		return TransferResult{}, err
	}
	if srcBoard == nil {
		return TransferResult{}, &NotFoundError{Msg: "源盘面不存在"}
	}
	if sourceExpectedRev != nil && srcBoard.Rev != *sourceExpectedRev {
		return TransferResult{}, &ConflictError{Current: *srcBoard}
	}
	dstBoard, err := s.readBoardUnsafeLocked(cleanDst)
	if err != nil {
		return TransferResult{}, err
	}
	if dstBoard == nil {
		return TransferResult{}, &NotFoundError{Msg: "目标盘面不存在"}
	}

	if len(srcPath) > model.MaxLayerDepth {
		return TransferResult{}, &ValidationError{Msg: "源子画布路径超过最大层级深度"}
	}
	srcLayer := &srcBoard.Root
	for _, seg := range srcPath {
		var next *model.CanvasLayer
		for i := range srcLayer.Nodes {
			if srcLayer.Nodes[i].ID == seg {
				next = &srcLayer.Nodes[i].Children
				break
			}
		}
		if next == nil {
			return TransferResult{}, &NotFoundError{Msg: "源子画布路径不存在"}
		}
		srcLayer = next
	}

	var movedNodes []model.CardNode
	remainingNodes := make([]model.CardNode, 0, len(srcLayer.Nodes))
	actuallyMoved := make(map[string]bool, len(moveSet))
	for _, n := range srcLayer.Nodes {
		if moveSet[n.ID] {
			actuallyMoved[n.ID] = true
			copied := n
			copied.FrameID = ""
			copied.Children = cloneLayer(n.Children)
			movedNodes = append(movedNodes, copied)
		} else {
			remainingNodes = append(remainingNodes, n)
		}
	}
	if len(movedNodes) == 0 {
		return TransferResult{}, &NotFoundError{Msg: "未在当前层找到选中的卡片"}
	}

	var movedEdges []model.EdgeItem
	remainingEdges := make([]model.EdgeItem, 0, len(srcLayer.Edges))
	for _, e := range srcLayer.Edges {
		fromMoved := actuallyMoved[e.From]
		toMoved := actuallyMoved[e.To]
		if fromMoved && toMoved {
			if e.Bend != nil {
				b := *e.Bend
				e.Bend = &b
			}
			movedEdges = append(movedEdges, e)
		} else if !fromMoved && !toMoved {
			remainingEdges = append(remainingEdges, e)
		}
	}

	// Re-mint globally fresh IDs for transferred subgraph and place without overlapping destination root.
	bundle := model.CanvasLayer{Nodes: movedNodes, Edges: movedEdges}
	remapLayerIDsRecursive(&bundle)
	dx, dy := computeTransferOffset(dstBoard.Root.Nodes, dstBoard.Root.Frames, bundle.Nodes)
	for i := range bundle.Nodes {
		bundle.Nodes[i].X = math.Round(bundle.Nodes[i].X + dx)
		bundle.Nodes[i].Y = math.Round(bundle.Nodes[i].Y + dy)
	}
	for i := range bundle.Edges {
		if bundle.Edges[i].Bend != nil {
			bundle.Edges[i].Bend.X = math.Round(bundle.Edges[i].Bend.X + dx)
			bundle.Edges[i].Bend.Y = math.Round(bundle.Edges[i].Bend.Y + dy)
		}
	}

	nowISO := time.Now().UTC().Format(time.RFC3339Nano)

	// Write destination board FIRST so a sudden I/O failure can never lose cards.
	s.maybeRecordSnapshotLocked(*dstBoard, "pre_transfer", true)
	dstBoard.Root.Nodes = append(dstBoard.Root.Nodes, bundle.Nodes...)
	dstBoard.Root.Edges = append(dstBoard.Root.Edges, bundle.Edges...)
	if err := model.ValidateCanvasLayer(&dstBoard.Root, 0); err != nil {
		return TransferResult{}, &ValidationError{Msg: "目标盘面结构超出限制: " + err.Error()}
	}
	dstBoard.Rev++
	dstBoard.UpdatedAt = nowISO
	if err := s.writeBoardFilesLocked(*dstBoard); err != nil {
		return TransferResult{}, fmt.Errorf("write target board: %w", err)
	}

	// Update source board next.
	s.maybeRecordSnapshotLocked(*srcBoard, "pre_transfer", true)
	srcLayer.Nodes = remainingNodes
	srcLayer.Edges = remainingEdges
	srcBoard.Rev++
	srcBoard.UpdatedAt = nowISO
	if err := s.writeBoardFilesLocked(*srcBoard); err != nil {
		return TransferResult{}, fmt.Errorf("write source board: %w", err)
	}

	return TransferResult{
		SourceBoard: *srcBoard,
		TargetBoard: *dstBoard,
		MovedCount:  len(bundle.Nodes),
	}, nil
}

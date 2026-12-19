package storage

import (
	"strings"

	"github.com/zongqir/deskflow/backend/internal/model"
)

type layerNodeTopo struct {
	role              string
	blockedDownstream int
	isBottleneck      bool
	blockerIDs        []string
}

type layerTopoResult struct {
	hasDependencyFlow bool
	byID              map[string]layerNodeTopo
}

func isUnmarkedContainerCandidate(n model.CardNode, hasLabeledIn, hasLabeledOut bool) bool {
	return !n.Done &&
		n.Weight == 0 &&
		n.Flow == "none" &&
		n.Deadline == "" &&
		(n.Shape == "" || n.Shape == "rect") &&
		!hasLabeledIn &&
		!hasLabeledOut
}

// analyzeLayerTopologyGo mirrors src/domain/topology.ts (single-track solid edges, Scheme C cascading container exemption, cycle-safe BFS).
func analyzeLayerTopologyGo(layer model.CanvasLayer) layerTopoResult {
	nodeByID := make(map[string]model.CardNode, len(layer.Nodes))
	solidOut := make(map[string][]string, len(layer.Nodes))
	solidIn := make(map[string][]string, len(layer.Nodes))
	hasLabeledOut := make(map[string]bool)
	hasLabeledIn := make(map[string]bool)
	for _, n := range layer.Nodes {
		nodeByID[n.ID] = n
	}

	seenPair := make(map[string]struct{}, len(layer.Edges))
	for _, e := range layer.Edges {
		if e.Dashed || e.From == e.To {
			continue
		}
		if _, ok := nodeByID[e.From]; !ok {
			continue
		}
		if _, ok := nodeByID[e.To]; !ok {
			continue
		}
		if strings.TrimSpace(e.Label) != "" {
			hasLabeledOut[e.From] = true
			hasLabeledIn[e.To] = true
		}
		key := e.From + "->" + e.To
		if _, dup := seenPair[key]; dup {
			continue
		}
		seenPair[key] = struct{}{}
		solidOut[e.From] = append(solidOut[e.From], e.To)
		solidIn[e.To] = append(solidIn[e.To], e.From)
	}

	containers := make(map[string]bool)
	var queue []string
	for _, n := range layer.Nodes {
		if len(solidIn[n.ID]) == 0 &&
			len(solidOut[n.ID]) >= 2 &&
			isUnmarkedContainerCandidate(n, hasLabeledIn[n.ID], hasLabeledOut[n.ID]) {
			containers[n.ID] = true
			queue = append(queue, n.ID)
		}
	}
	for len(queue) > 0 {
		parentID := queue[0]
		queue = queue[1:]
		for _, childID := range solidOut[parentID] {
			if containers[childID] {
				continue
			}
			child, ok := nodeByID[childID]
			parents := solidIn[childID]
			if ok &&
				len(parents) == 1 &&
				parents[0] == parentID &&
				len(solidOut[childID]) >= 2 &&
				isUnmarkedContainerCandidate(child, hasLabeledIn[childID], hasLabeledOut[childID]) {
				containers[childID] = true
				queue = append(queue, childID)
			}
		}
	}

	isActiveWork := func(n model.CardNode) bool {
		return !n.Done && n.Weight != -1 && !containers[n.ID]
	}

	inConnectedSolid := make(map[string]bool)
	hasRealDependencyEdge := false
	for _, e := range layer.Edges {
		if e.Dashed || e.From == e.To {
			continue
		}
		if _, ok := nodeByID[e.From]; !ok {
			continue
		}
		if _, ok := nodeByID[e.To]; !ok {
			continue
		}
		inConnectedSolid[e.From] = true
		inConnectedSolid[e.To] = true
		if !containers[e.From] && !containers[e.To] {
			hasRealDependencyEdge = true
		}
	}

	countReachableDownstream := func(startID string) int {
		visited := map[string]bool{startID: true}
		q := append([]string(nil), solidOut[startID]...)
		count := 0
		for len(q) > 0 {
			cur := q[0]
			q = q[1:]
			if visited[cur] {
				continue
			}
			visited[cur] = true
			node, ok := nodeByID[cur]
			if !ok {
				continue
			}
			if isActiveWork(node) {
				count++
			}
			if node.Weight != -1 {
				for _, nxt := range solidOut[cur] {
					if !visited[nxt] {
						q = append(q, nxt)
					}
				}
			}
		}
		return count
	}

	byID := make(map[string]layerNodeTopo, len(layer.Nodes))
	for _, n := range layer.Nodes {
		if n.Done {
			byID[n.ID] = layerNodeTopo{role: "done"}
			continue
		}
		if n.Weight == -1 {
			byID[n.ID] = layerNodeTopo{role: "recede"}
			continue
		}
		if containers[n.ID] {
			byID[n.ID] = layerNodeTopo{role: "container"}
			continue
		}
		var blockerIDs []string
		for _, upID := range solidIn[n.ID] {
			if up, ok := nodeByID[upID]; ok && isActiveWork(up) {
				blockerIDs = append(blockerIDs, upID)
			}
		}
		down := countReachableDownstream(n.ID)
		isBN := down >= 2 || ((n.Flow == "fuzzy" || n.Flow == "waiting") && down >= 1)
		role := "standalone"
		if n.Flow == "fuzzy" {
			role = "clarify"
		} else if n.Flow == "waiting" {
			role = "waiting"
		} else if len(blockerIDs) > 0 {
			role = "blocked"
		} else if hasRealDependencyEdge && inConnectedSolid[n.ID] {
			role = "actionable"
		}
		byID[n.ID] = layerNodeTopo{
			role:              role,
			blockedDownstream: down,
			isBottleneck:      isBN,
			blockerIDs:        blockerIDs,
		}
	}

	return layerTopoResult{
		hasDependencyFlow: hasRealDependencyEdge,
		byID:              byID,
	}
}

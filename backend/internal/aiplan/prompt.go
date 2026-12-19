package aiplan

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

func buildSystemPrompt(mode string) string {
	if mode == "patch_layer" {
		return `You are the incremental canvas merge engine for DeskFlow, a spatial workspace. The user is pasting new notes or ideas onto an existing canvas with cards and edges. Integrate the new information precisely into the existing canvas—never wipe or rebuild the canvas, and never delete existing user cards.

Output strictly a single pure JSON object (NO markdown code fences, NO comments, NO extra prose) matching this schema:
{
  "summary": "Brief summary of changes (4-15 words)",
  "addNodes": [
    {
      "id": "Short unique ASCII ID such as p1, p2 (must not collide with existing node/stage IDs)",
      "md": "Light Markdown body: first line ### Short title (or a plain sentence), up to 1-3 concise lines or - [ ] checklist items",
      "orb": "Optional: core | recede | active | fuzzy | waiting | done",
      "shape": "Optional: rect (default) | pill | decision",
      "deadline": "Optional: YYYY-MM-DD only when an explicit date is mentioned",
      "stageId": "Optional: existing stageId or a newly created id from addStages below",
      "afterNodeId": "Optional: existing node ID this new card logically follows",
      "children": { "nodes": [], "edges": [], "stages": [] }
    }
  ],
  "updateNodes": [
    {
      "id": "Must be an existing node ID",
      "appendMd": "1-2 concise lines appended to the card (prefer appendMd to preserve original phrasing)",
      "md": "Only provide when the original wording is completely obsolete and must be replaced",
      "orb": "Optional: only set when new info changes status (core | recede | active | fuzzy | waiting | done)",
      "deadline": "Optional: YYYY-MM-DD or empty string to clear"
    }
  ],
  "addEdges": [
    { "from": "existing or new ID", "to": "existing or new ID", "label": "Short verb/condition (<=16 chars)", "dashed": false }
  ],
  "removeEdges": [
    { "from": "existing ID", "to": "existing ID" }
  ],
  "addStages": [
    { "id": "st_new1", "title": "New stage name", "tint": "sky|mint|amber|lavender", "nodes": ["p1", "p2"] }
  ]
}

Hard rules (violations fail schema validation):
1. Card md / appendMd MUST NOT contain Markdown tables (|...|), fenced code blocks (` + "```" + `), images (![...]), or raw HTML tags.
2. Allowed & encouraged formatting: ### compact heading, **bold**, ==highlight==, ` + "`inline code`" + `, - [ ] micro-checklist.
3. Stay incremental and restrained: prefer updating existing cards (updateNodes.appendMd) or adding 1–6 focused atomic cards; if the user selected specific cards, focus additions/updates around them.
4. No fake causality: do not chain independent items into a long line; use removeEdges only when genuinely disconnecting an edge.
5. Language matching (CRITICAL): Write all user-facing text (summary, md, appendMd, edge labels, stage titles) in the EXACT same language as the user's input (e.g., English input → natural English; Chinese input → natural Simplified Chinese; match any other language accordingly). Keep code identifiers and proper nouns verbatim.`
	}

	var scope string
	if mode == "expand_node" {
		scope = `You are breaking down a single existing DeskFlow card into its next-level execution sub-canvas (children).
- Stay strictly grounded in the target card body and any additional notes from the user. Produce 4–7 concrete, actionable atomic child cards covering real steps, unresolved questions (fuzzy), or decision branches (decision).
- Never invent generic filler meetings (e.g., "Monday sync", "Friday retro", "Kickoff meeting", "Status report") unless the user mentioned them.
- If the sub-steps naturally form 2 phases, add 2 stages; otherwise omit stages and keep a clean causal graph.
- Do not nest a 3rd level of children unless truly necessary (at most 1 node).`
	} else {
		scope = `You are turning a user's one-line goal or detailed background notes into a structured, visual, editable DeskFlow spatial canvas.
- High-fidelity first: preserve every concrete person, constraint, number, risk, and open trade-off mentioned by the user as cards and causal edges. Never dilute specifics into a generic "Kickoff / Execute / Review" template.
- If the input is a brief one-liner, enrich it with key decision paths, real risks (fuzzy), and concrete choice branches (decision). If the input is dense notes, distill and structure it faithfully, highlighting true bottlenecks (core) and open questions (fuzzy) without chaining unrelated parallel items into a fake linear sequence.
- Keep the root canvas focused at 6–12 cards grouped into 2–4 logical stages; do not build a dense wall of text.
- When a core card has 3–5 concrete sub-steps, tuck them into that card's children sub-canvas (at most 1 level deep, for 1–2 key cards).`
	}

	return `You are the structural planning engine for DeskFlow, a spatial workspace. ` + scope + `

Output strictly a single pure JSON object (NO markdown code fences, NO comments, NO extra prose) matching this schema:
{
  "name": "Short board title (3-8 words or 6-18 CJK chars)",
  "nodes": [
    {
      "id": "Short ASCII ID such as s1, s2 (globally unique; letters, digits, underscores, hyphens only)",
      "md": "Light Markdown body: first line ### Short title (or plain sentence), up to 1-3 concise lines or - [ ] checklist items",
      "orb": "Optional: core (only 1-3 key bottlenecks/goals) | recede (secondary) | active (in progress) | fuzzy (unclear/needs decision) | waiting (blocked externally) | done",
      "shape": "Optional: rect (default) | pill (ONLY single-line ultra-short milestone, never multi-line or checklists) | decision (branch point with >=2 labeled outgoing edges)",
      "deadline": "Optional: YYYY-MM-DD only when the user mentions an explicit date",
      "children": { "nodes": [], "edges": [], "stages": [] }
    }
  ],
  "edges": [
    { "from": "s1", "to": "s2", "label": "Short verb/condition (<=16 chars)", "dashed": false }
  ],
  "stages": [
    { "id": "st1", "title": "Stage title", "tint": "sky|mint|amber|lavender", "parent": "Optional: parent stage ID (max 2 levels)", "collapsed": false, "nodes": ["s1", "s2"] }
  ]
}

Hard rules (violations fail schema validation):
1. Card md MUST NOT contain Markdown tables (|...|), fenced code blocks (` + "```" + `), images (![...]), or raw HTML tags.
2. Allowed & encouraged formatting: ### compact heading, **bold**, ==highlight==, ` + "`inline code`" + `, - [ ] micro-checklist (max 3 items per card).
3. Every node.id must be globally unique across the entire tree (including children); edges and stage.nodes may only reference node.ids in the same layer; each node belongs to at most 1 stage; no self-loops.
4. Language matching (CRITICAL): Write all user-facing text (name, md, edge labels, stage titles) in the EXACT same language as the user's input (e.g., English input → natural English; Chinese input → natural Simplified Chinese; match any other language accordingly). Keep code identifiers and proper nouns verbatim. Cut filler and focus on concrete actions, criteria, and trade-offs.`
}

func buildUserPrompt(input GenerateInput) string {
	var b strings.Builder
	if input.Mode == "patch_layer" {
		b.WriteString("Merge the following new information incrementally into the current DeskFlow canvas:\n")
		if strings.TrimSpace(input.BoardName) != "" {
			b.WriteString("Board: ")
			b.WriteString(truncateRunes(strings.TrimSpace(input.BoardName), 80))
			b.WriteString("\n")
		}
		if ctxBytes, err := json.Marshal(input.LayerContext); err == nil {
			b.WriteString("Current canvas context (JSON):\n")
			b.Write(ctxBytes)
			b.WriteString("\n")
		}
		if len(input.LayerContext.SelectedIDs) > 0 {
			b.WriteString(fmt.Sprintf("Currently selected node IDs: %s\n", strings.Join(input.LayerContext.SelectedIDs, ", ")))
		}
		b.WriteString("\nNew notes & instructions:\n")
		b.WriteString(strings.TrimSpace(input.Prompt))
		b.WriteString("\n\nOutput strictly pure JSON matching the incremental patch schema, in the same language as the notes/canvas above.")
		return b.String()
	}

	if input.Mode == "expand_node" {
		b.WriteString("Break down the following card into a next-level execution sub-canvas:\n")
		if strings.TrimSpace(input.BoardName) != "" {
			b.WriteString("Board: ")
			b.WriteString(truncateRunes(strings.TrimSpace(input.BoardName), 80))
			b.WriteString("\n")
		}
		if strings.TrimSpace(input.ParentNodeTitle) != "" {
			b.WriteString("Target card title: ")
			b.WriteString(truncateRunes(strings.TrimSpace(input.ParentNodeTitle), 120))
			b.WriteString("\n")
		}
		if strings.TrimSpace(input.ParentNodeText) != "" {
			b.WriteString("Target card content:\n")
			b.WriteString(truncateRunes(strings.TrimSpace(input.ParentNodeText), 1000))
			b.WriteString("\n")
		}
		if len(input.Siblings) > 0 {
			limit := len(input.Siblings)
			if limit > 10 {
				limit = 10
			}
			b.WriteString("Sibling cards in same layer (maintain context, do not duplicate): ")
			b.WriteString(strings.Join(input.Siblings[:limit], " / "))
			b.WriteString("\n")
		}
		if strings.TrimSpace(input.Prompt) != "" {
			b.WriteString("Additional breakdown notes:\n")
			b.WriteString(strings.TrimSpace(input.Prompt))
			b.WriteString("\n")
		} else {
			b.WriteString("Break down the target card into a clear, actionable sub-canvas.\n")
		}
		b.WriteString("\nOutput strictly pure JSON matching the DeskFlow schema, in the same language as the target card and notes above.")
		return b.String()
	}

	b.WriteString("User goal and background notes:\n")
	b.WriteString(strings.TrimSpace(input.Prompt))
	b.WriteString("\n\nDistill the input faithfully and output strictly pure JSON matching the DeskFlow schema, in the exact same language as the user input above.")
	return b.String()
}

// extractJSONObject strips optional <think> blocks or markdown fences and returns the outermost balanced JSON object.
func extractJSONObject(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	for {
		startTag := strings.Index(s, "<think>")
		endTag := strings.Index(s, "</think>")
		if startTag >= 0 && endTag > startTag {
			s = strings.TrimSpace(s[:startTag] + s[endTag+len("</think>"):])
			continue
		}
		break
	}
	if strings.HasPrefix(s, "```") {
		if nl := strings.IndexByte(s, '\n'); nl >= 0 {
			s = s[nl+1:]
		}
		if end := strings.LastIndex(s, "```"); end >= 0 {
			s = s[:end]
		}
		s = strings.TrimSpace(s)
	}

	start := strings.IndexByte(s, '{')
	if start < 0 {
		return "", errors.New("no JSON object found")
	}
	depth := 0
	inString := false
	escaped := false
	for i := start; i < len(s); i++ {
		ch := s[i]
		if inString {
			if escaped {
				escaped = false
				continue
			}
			if ch == '\\' {
				escaped = true
				continue
			}
			if ch == '"' {
				inString = false
			}
			continue
		}
		switch ch {
		case '"':
			inString = true
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return s[start : i+1], nil
			}
		}
	}
	return "", errors.New("unclosed JSON object")
}

func truncateRunes(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max]) + "…"
}

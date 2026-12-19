package storage

import (
	"sort"
	"strings"
	"time"

	"github.com/zongqir/deskflow/backend/internal/model"
)

// deadlineUrgency classifies an ISO YYYY-MM-DD deadline strictly by calendar day delta (no Chinese NLP duplication).
func deadlineUrgency(iso string, now time.Time) (urgent bool, overdue bool) {
	if len(iso) != 10 {
		return false, false
	}
	target, err := time.Parse("2006-01-02", iso)
	if err != nil {
		return false, false
	}
	targetUTC := time.Date(target.Year(), target.Month(), target.Day(), 0, 0, 0, 0, time.UTC)
	todayUTC := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	diffDays := int(targetUTC.Sub(todayUTC) / (24 * time.Hour))
	if diffDays < 0 {
		return true, true
	}
	if diffDays <= 1 {
		return true, false
	}
	return false, false
}

type layerStats struct {
	cardCount    int
	doneCount    int
	coreCount    int
	activeCount  int
	waitingCount int
	fuzzyCount   int
	urgentCount  int
}

func countLayerStats(layer model.CanvasLayer, now time.Time) layerStats {
	var st layerStats
	for _, n := range layer.Nodes {
		if n.Done {
			st.doneCount++
		} else {
			st.cardCount++
			if n.Portal == nil {
				if n.Weight == 1 {
					st.coreCount++
				}
				switch n.Flow {
				case "active":
					st.activeCount++
				case "waiting":
					st.waitingCount++
				case "fuzzy":
					st.fuzzyCount++
				}
				if urgent, _ := deadlineUrgency(n.Deadline, now); urgent {
					st.urgentCount++
				}
			}
		}
		if len(n.Children.Nodes) > 0 {
			sub := countLayerStats(n.Children, now)
			st.cardCount += sub.cardCount
			st.doneCount += sub.doneCount
			st.coreCount += sub.coreCount
			st.activeCount += sub.activeCount
			st.waitingCount += sub.waitingCount
			st.fuzzyCount += sub.fuzzyCount
			st.urgentCount += sub.urgentCount
		}
	}
	return st
}

func SummarizeBoard(board model.Board, now time.Time) model.BoardSummary {
	if now.IsZero() {
		now = time.Now()
	}
	st := countLayerStats(board.Root, now)
	return model.BoardSummary{
		ID:           board.ID,
		Name:         board.Name,
		Archived:     board.Archived,
		CreatedAt:    board.CreatedAt,
		UpdatedAt:    board.UpdatedAt,
		CardCount:    st.cardCount,
		DoneCount:    st.doneCount,
		CoreCount:    st.coreCount,
		ActiveCount:  st.activeCount,
		WaitingCount: st.waitingCount,
		FuzzyCount:   st.fuzzyCount,
		UrgentCount:  st.urgentCount,
	}
}

type scoredHit struct {
	hit   model.SearchHit
	score int
}

func truncateRunes(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max]) + "…"
}

func nonEmptyLines(plain string) []string {
	var out []string
	for _, l := range strings.Split(plain, "\n") {
		if t := strings.TrimSpace(l); t != "" {
			out = append(out, t)
		}
	}
	return out
}

func indexRunes(hay, needle []rune) int {
	if len(needle) == 0 || len(needle) > len(hay) {
		return -1
	}
	limit := len(hay) - len(needle)
	for i := 0; i <= limit; i++ {
		matched := true
		for j := range needle {
			if hay[i+j] != needle[j] {
				matched = false
				break
			}
		}
		if matched {
			return i
		}
	}
	return -1
}

func extractAnchoredSnippet(plain, title string, tokens []string, maxRunes int) string {
	lines := nonEmptyLines(plain)
	if len(lines) == 0 {
		return ""
	}
	bestIdx := -1
	bestHits := 0
	for i, line := range lines {
		low := strings.ToLower(line)
		hits := 0
		for _, tok := range tokens {
			if strings.Contains(low, tok) {
				hits++
			}
		}
		if hits > bestHits || (hits > 0 && hits == bestHits && bestIdx == 0 && strings.EqualFold(lines[0], title)) {
			bestHits = hits
			bestIdx = i
		}
	}
	if bestIdx < 0 {
		if len(lines) > 2 {
			lines = lines[:2]
		}
		return truncateRunes(strings.Join(lines, " · "), maxRunes)
	}
	line := lines[bestIdx]
	runes := []rune(line)
	if len(runes) <= maxRunes {
		return line
	}
	lowRunes := []rune(strings.ToLower(line))
	earliest := len(lowRunes)
	for _, tok := range tokens {
		if idx := indexRunes(lowRunes, []rune(tok)); idx >= 0 && idx < earliest {
			earliest = idx
		}
	}
	start := 0
	if earliest < len(runes) && earliest > 20 {
		start = earliest - 20
	}
	end := start + maxRunes
	if end > len(runes) {
		end = len(runes)
		start = max(0, end-maxRunes)
	}
	prefix := ""
	suffix := ""
	if start > 0 {
		prefix = "…"
	}
	if end < len(runes) {
		suffix = "…"
	}
	return prefix + string(runes[start:end]) + suffix
}

func cloneNonNilStrings(in []string) []string {
	out := make([]string, len(in))
	copy(out, in)
	return out
}

func scoreBoardSearchDocs(
	boardID, boardName string,
	archived bool,
	docs []cachedSearchDoc,
	q string,
	tokens []string,
	now time.Time,
	hits *[]scoredHit,
) {
	for i := range docs {
		d := &docs[i]
		urgent, overdue := deadlineUrgency(d.deadline, now)
		if len(tokens) > 0 {
			allMatched := true
			titleHits := 0
			for _, tok := range tokens {
				if !strings.Contains(d.lowerCombined, tok) {
					allMatched = false
					break
				}
				if strings.Contains(d.lowerTitle, tok) {
					titleHits++
				}
			}
			if !allMatched {
				continue
			}
			score := 0
			if !archived {
				score += 20
			}
			if !d.done {
				score += 15
			}
			if titleHits == len(tokens) {
				score += 35
			} else if titleHits > 0 {
				score += 18
			}
			if len(tokens) > 1 && (strings.Contains(d.lowerTitle, q) || strings.Contains(d.lowerBody, q)) {
				score += 12
			}
			if overdue {
				score += 12
			} else if urgent {
				score += 8
			}
			if d.weight == 1 {
				score += 6
			}
			*hits = append(*hits, scoredHit{
				score: score,
				hit: model.SearchHit{
					BoardID:   boardID,
					BoardName: boardName,
					Archived:  archived,
					NodeID:    d.nodeID,
					Path:      cloneNonNilStrings(d.path),
					Trail:     cloneNonNilStrings(d.trail),
					Title:     d.title,
					Snippet:   extractAnchoredSnippet(d.plain, d.title, tokens, 96),
					Weight:    d.weight,
					Flow:      d.flow,
					Done:      d.done,
					Deadline:  d.deadline,
					Urgent:    urgent,
					Overdue:   overdue,
				},
			})
		} else if !archived && !d.triageHidden && !d.done && d.weight != -1 {
			if urgent || d.weight == 1 || d.flow == "active" || d.flow == "fuzzy" || d.flow == "waiting" {
				score := 0
				if overdue {
					score += 100
				} else if urgent {
					score += 80
				}
				if d.weight == 1 {
					score += 40
				}
				if d.flow == "active" {
					score += 35
				} else if d.flow == "fuzzy" {
					score += 20
				} else if d.flow == "waiting" {
					score += 15
				}
				lines := nonEmptyLines(d.plain)
				snippet := ""
				if len(lines) >= 2 {
					snippet = truncateRunes(lines[1], 80)
				}
				*hits = append(*hits, scoredHit{
					score: score,
					hit: model.SearchHit{
						BoardID:   boardID,
						BoardName: boardName,
						Archived:  archived,
						NodeID:    d.nodeID,
						Path:      cloneNonNilStrings(d.path),
						Trail:     cloneNonNilStrings(d.trail),
						Title:     d.title,
						Snippet:   snippet,
						Weight:    d.weight,
						Flow:      d.flow,
						Done:      d.done,
						Deadline:  d.deadline,
						Urgent:    urgent,
						Overdue:   overdue,
					},
				})
			}
		}
	}
}

func finalizeSearchHits(trimmedQ string, hits []scoredHit) (string, []model.SearchHit) {
	sort.SliceStable(hits, func(i, j int) bool {
		return hits[i].score > hits[j].score
	})
	if len(hits) > 50 {
		hits = hits[:50]
	}
	out := make([]model.SearchHit, 0, len(hits))
	for _, h := range hits {
		out = append(out, h.hit)
	}
	return trimmedQ, out
}

func runSearchOnCachedEntries(entries []*cachedBoard, query string, now time.Time) (string, []model.SearchHit) {
	if now.IsZero() {
		now = time.Now()
	}
	trimmedQ := strings.TrimSpace(query)
	q := strings.ToLower(trimmedQ)
	tokens := strings.Fields(q)
	var hits []scoredHit
	for _, ce := range entries {
		scoreBoardSearchDocs(ce.board.ID, ce.board.Name, ce.board.Archived, ce.searchDocs, q, tokens, now, &hits)
	}
	return finalizeSearchHits(trimmedQ, hits)
}

func RunSearchAndTriage(boards []model.Board, query string, now time.Time) (string, []model.SearchHit) {
	if now.IsZero() {
		now = time.Now()
	}
	trimmedQ := strings.TrimSpace(query)
	q := strings.ToLower(trimmedQ)
	tokens := strings.Fields(q)
	var hits []scoredHit
	for _, b := range boards {
		docs := buildBoardSearchDocs(b)
		scoreBoardSearchDocs(b.ID, b.Name, b.Archived, docs, q, tokens, now, &hits)
	}
	return finalizeSearchHits(trimmedQ, hits)
}

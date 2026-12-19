package markdown

import (
	"fmt"
	"sort"
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"

	"github.com/zongqir/deskflow/backend/internal/model"
)

func parseFragment(raw string) []*html.Node {
	ctx := &html.Node{Type: html.ElementNode, DataAtom: atom.Body, Data: "body"}
	nodes, err := html.ParseFragment(strings.NewReader(raw), ctx)
	if err != nil {
		return nil
	}
	return nodes
}

func getAttr(n *html.Node, key string) string {
	for _, a := range n.Attr {
		if strings.EqualFold(a.Key, key) {
			return a.Val
		}
	}
	return ""
}

// HTMLToPlainText extracts readable plain-text lines from card HTML using an HTML5 parser.
func HTMLToPlainText(raw string) string {
	if raw == "" {
		return ""
	}
	var b strings.Builder
	var walk func(n *html.Node)
	walk = func(n *html.Node) {
		switch n.Type {
		case html.TextNode:
			b.WriteString(strings.ReplaceAll(n.Data, "\u00a0", " "))
		case html.ElementNode:
			tag := strings.ToLower(n.Data)
			switch tag {
			case "br":
				b.WriteByte('\n')
				return
			case "li":
				checked := getAttr(n, "data-checked")
				switch checked {
				case "true":
					b.WriteString("\n[x] ")
				case "false":
					b.WriteString("\n[ ] ")
				default:
					b.WriteString("\n- ")
				}
			}
			for c := n.FirstChild; c != nil; c = c.NextSibling {
				walk(c)
			}
			switch tag {
			case "p", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote":
				b.WriteByte('\n')
			}
		}
	}
	for _, n := range parseFragment(raw) {
		walk(n)
	}
	res := b.String()
	for strings.Contains(res, "\n\n\n") {
		res = strings.ReplaceAll(res, "\n\n\n", "\n\n")
	}
	return strings.TrimSpace(res)
}

// ExtractTitleFromHTML extracts a concise single-line title from card HTML.
func ExtractTitleFromHTML(raw string, fallback string) string {
	if fallback == "" {
		fallback = "未命名"
	}
	plain := HTMLToPlainText(raw)
	for _, line := range strings.Split(plain, "\n") {
		s := strings.TrimSpace(line)
		if strings.HasPrefix(s, "[x] ") || strings.HasPrefix(s, "[X] ") || strings.HasPrefix(s, "[ ] ") {
			s = strings.TrimSpace(s[4:])
		} else if strings.HasPrefix(s, "- ") {
			s = strings.TrimSpace(s[2:])
		}
		if s == "" {
			continue
		}
		runes := []rune(s)
		if len(runes) > 48 {
			return string(runes[:48]) + "…"
		}
		return s
	}
	return fallback
}

// HTMLToMarkdown renders DeskFlow's light-Markdown HTML subset into Markdown lines.
func HTMLToMarkdown(raw string) string {
	if raw == "" {
		return ""
	}
	var renderChildren func(n *html.Node) string
	var renderNode func(n *html.Node) string

	renderChildren = func(n *html.Node) string {
		var sb strings.Builder
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			sb.WriteString(renderNode(c))
		}
		return sb.String()
	}

	renderNode = func(n *html.Node) string {
		switch n.Type {
		case html.TextNode:
			return strings.ReplaceAll(n.Data, "\u00a0", " ")
		case html.ElementNode:
			tag := strings.ToLower(n.Data)
			switch tag {
			case "br":
				return "\n"
			case "h1":
				return "# " + strings.TrimSpace(renderChildren(n)) + "\n"
			case "h2":
				return "## " + strings.TrimSpace(renderChildren(n)) + "\n"
			case "h3":
				return "### " + strings.TrimSpace(renderChildren(n)) + "\n"
			case "blockquote":
				return "> " + strings.TrimSpace(renderChildren(n)) + "\n"
			case "strong", "b":
				return "**" + renderChildren(n) + "**"
			case "em", "i":
				return "*" + renderChildren(n) + "*"
			case "s", "del":
				return "~~" + renderChildren(n) + "~~"
			case "mark":
				return "==" + renderChildren(n) + "=="
			case "code":
				return "`" + renderChildren(n) + "`"
			case "a":
				href := getAttr(n, "href")
				text := renderChildren(n)
				if href != "" {
					return "[" + text + "](" + href + ")"
				}
				return text
			case "li":
				body := strings.TrimSpace(renderChildren(n))
				switch getAttr(n, "data-checked") {
				case "true":
					return "\n- [x] " + body
				case "false":
					return "\n- [ ] " + body
				default:
					return "\n- " + body
				}
			case "p":
				return renderChildren(n) + "\n"
			case "input":
				return ""
			default:
				return renderChildren(n)
			}
		default:
			return ""
		}
	}

	var rawOut strings.Builder
	for _, n := range parseFragment(raw) {
		rawOut.WriteString(renderNode(n))
	}

	rawLines := strings.Split(rawOut.String(), "\n")
	cleaned := make([]string, 0, len(rawLines))
	for _, line := range rawLines {
		trimmedRight := strings.TrimRight(line, " \t\r")
		if len(trimmedRight) > 0 || (len(cleaned) > 0 && len(cleaned[len(cleaned)-1]) > 0) {
			cleaned = append(cleaned, trimmedRight)
		}
	}
	return strings.TrimSpace(strings.Join(cleaned, "\n"))
}

func formatStageFramePath(frame model.StageFrame, frames []model.StageFrame) string {
	label := strings.TrimSpace(frame.Title)
	if label == "" {
		label = "未命名阶段"
	}
	if frame.ParentFrameID != "" {
		for _, pf := range frames {
			if pf.ID == frame.ParentFrameID {
				parentLabel := strings.TrimSpace(pf.Title)
				if parentLabel != "" {
					return parentLabel + " / " + label
				}
				break
			}
		}
	}
	return label
}

func findContainingFrameTitle(node model.CardNode, layer model.CanvasLayer) string {
	if node.FrameID != "" {
		for _, f := range layer.Frames {
			if f.ID == node.FrameID {
				return formatStageFramePath(f, layer.Frames)
			}
		}
	}
	for _, f := range layer.Frames {
		if node.X >= f.X && node.X <= f.X+f.W && node.Y >= f.Y && node.Y <= f.Y+f.H {
			return formatStageFramePath(f, layer.Frames)
		}
	}
	return ""
}

func formatNodeFlags(node model.CardNode, frameTitle string) string {
	var tags []string
	if frameTitle != "" {
		tags = append(tags, "阶段:"+frameTitle)
	}
	if node.Portal != nil && node.Portal.BoardID != "" {
		ref := node.Portal.BoardID
		if node.Portal.NodeID != "" {
			ref += "#" + node.Portal.NodeID
		}
		tags = append(tags, "传送门:"+ref)
	}
	if node.Weight == 1 {
		tags = append(tags, "核心")
	} else if node.Weight == -1 {
		tags = append(tags, "弱化")
	}
	switch node.Flow {
	case "active":
		tags = append(tags, "在推")
	case "fuzzy":
		tags = append(tags, "模糊")
	case "waiting":
		tags = append(tags, "阻塞")
	}
	if node.Deadline != "" {
		tags = append(tags, "截止 "+node.Deadline)
	}
	if len(tags) == 0 {
		return ""
	}
	return " (" + strings.Join(tags, " · ") + ")"
}

func renderLayerMarkdown(layer model.CanvasLayer, depth int, lines *[]string) {
	indent := strings.Repeat("  ", depth)
	sorted := make([]model.CardNode, len(layer.Nodes))
	copy(sorted, layer.Nodes)
	sort.SliceStable(sorted, func(i, j int) bool {
		if sorted[i].Done != sorted[j].Done {
			return !sorted[i].Done
		}
		if sorted[i].Weight != sorted[j].Weight {
			return sorted[i].Weight > sorted[j].Weight
		}
		return sorted[i].Y < sorted[j].Y
	})

	for _, node := range sorted {
		check := " "
		if node.Done {
			check = "x"
		}
		mdBody := HTMLToMarkdown(node.HTML)
		if mdBody == "" {
			mdBody = node.Title
		}
		if mdBody == "" {
			mdBody = "未命名"
		}
		bodyLines := strings.Split(mdBody, "\n")
		frameTitle := findContainingFrameTitle(node, layer)
		*lines = append(*lines, fmt.Sprintf("%s- [%s] %s%s", indent, check, bodyLines[0], formatNodeFlags(node, frameTitle)))
		for i := 1; i < len(bodyLines); i++ {
			*lines = append(*lines, indent+"  "+bodyLines[i])
		}
		if len(node.Children.Nodes) > 0 {
			renderLayerMarkdown(node.Children, depth+1, lines)
		}
	}

	if len(layer.Edges) > 0 {
		nodeTitles := make(map[string]string, len(layer.Nodes))
		for _, n := range layer.Nodes {
			t := n.Title
			if t == "" {
				t = ExtractTitleFromHTML(n.HTML, "未命名")
			}
			nodeTitles[n.ID] = t
		}
		var rels []string
		for _, e := range layer.Edges {
			from, ok1 := nodeTitles[e.From]
			to, ok2 := nodeTitles[e.To]
			if !ok1 || !ok2 {
				continue
			}
			if e.Dashed {
				if e.Label != "" {
					rels = append(rels, fmt.Sprintf("%s -.-[%s].-> %s", from, e.Label, to))
				} else {
					rels = append(rels, fmt.Sprintf("%s -.-> %s", from, to))
				}
			} else {
				if e.Label != "" {
					rels = append(rels, fmt.Sprintf("%s --[%s]--> %s", from, e.Label, to))
				} else {
					rels = append(rels, fmt.Sprintf("%s --> %s", from, to))
				}
			}
		}
		if len(rels) > 0 {
			*lines = append(*lines, fmt.Sprintf("%s<!-- 关联关系: %s -->", indent, strings.Join(rels, " ; ")))
		}
	}
}

// BoardToMarkdownMirror renders the full readable Markdown mirror saved alongside board JSON.
func BoardToMarkdownMirror(board model.Board) string {
	archivedNote := ""
	if board.Archived {
		archivedNote = " · 已归档"
	}
	lines := []string{
		"# " + board.Name,
		"",
		fmt.Sprintf("> 更新时间: %s%s", board.UpdatedAt, archivedNote),
		"",
	}
	if len(board.Root.Nodes) == 0 {
		lines = append(lines, "_空白盘面_")
	} else {
		renderLayerMarkdown(board.Root, 0, &lines)
	}
	if len(board.SweptLog) > 0 {
		lines = append(lines, "", "## 已完成归档日志", "")
		for _, item := range board.SweptLog {
			dateStr := item.SweptAt
			if len(dateStr) >= 10 {
				dateStr = dateStr[:10]
			}
			scope := ""
			if len(item.Path) > 0 {
				scope = "[" + strings.Join(item.Path, " / ") + "] "
			}
			star := ""
			if item.Weight == 1 {
				star = "★ "
			}
			due := ""
			if item.Deadline != "" {
				due = fmt.Sprintf(" (原截止 %s)", item.Deadline)
			}
			lines = append(lines, fmt.Sprintf("- [x] %s · %s%s%s%s", dateStr, star, scope, item.Title, due))
		}
	}
	lines = append(lines, "")
	return strings.Join(lines, "\n")
}

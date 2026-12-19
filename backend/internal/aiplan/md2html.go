package aiplan

import (
	"fmt"
	stdhtml "html"
	"regexp"
	"strings"

	"github.com/zongqir/deskflow/backend/internal/sanitize"
)

var (
	fenceRe      = regexp.MustCompile("^\\s*(`{3,}|~{3,})")
	tableSepRe   = regexp.MustCompile(`^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$`)
	inlineCodeRe = regexp.MustCompile("`[^`]+`")
	imageMdRe    = regexp.MustCompile(`!\[[^\]]*\]\([^)]+\)`)
	linkMdRe     = regexp.MustCompile(`\[([^\]]+)\]\(([^)\s]+)\)`)
	headingRe    = regexp.MustCompile(`^(#{1,3})\s+(.+)$`)
	quoteRe      = regexp.MustCompile(`^>\s?`)
	taskItemRe   = regexp.MustCompile(`^[-*]\s+\[([ xX])\]\s+(.+)$`)
	bulletItemRe = regexp.MustCompile(`^[-*]\s+(.+)$`)
)

// ValidateLightMarkdown rejects forbidden constructs (fenced code blocks, tables, images, unsafe link protocols).
func ValidateLightMarkdown(md string) string {
	normalized := strings.ReplaceAll(md, "\r\n", "\n")
	lines := strings.Split(normalized, "\n")
	for i, line := range lines {
		if fenceRe.MatchString(line) {
			return fmt.Sprintf("multi-line fenced code block is forbidden in DeskFlow cards (line %d)", i+1)
		}
		if i > 0 && tableSepRe.MatchString(line) && strings.Contains(lines[i-1], "|") {
			return fmt.Sprintf("markdown table is forbidden in DeskFlow cards (line %d)", i+1)
		}
		withoutCode := inlineCodeRe.ReplaceAllString(line, "")
		if imageMdRe.MatchString(withoutCode) {
			return fmt.Sprintf("markdown image is forbidden in DeskFlow cards (line %d)", i+1)
		}
		for _, m := range linkMdRe.FindAllStringSubmatch(withoutCode, -1) {
			if len(m) >= 3 && !sanitize.IsSafeURL(m[2]) {
				return fmt.Sprintf("unsafe link protocol %q (only http/https/mailto allowed, line %d)", m[2], i+1)
			}
		}
	}
	return ""
}

func escapeText(s string) string {
	s = strings.ReplaceAll(s, "&", "&amp;")
	s = strings.ReplaceAll(s, "<", "&lt;")
	s = strings.ReplaceAll(s, ">", "&gt;")
	return s
}

func renderSimpleMarks(escaped string) string {
	var b strings.Builder
	b.Grow(len(escaped) + 16)
	for i := 0; i < len(escaped); {
		// **bold**
		if i+3 < len(escaped) && escaped[i] == '*' && escaped[i+1] == '*' {
			if end := strings.Index(escaped[i+2:], "**"); end > 0 && !strings.ContainsRune(escaped[i+2:i+2+end], '\n') {
				b.WriteString("<strong>")
				b.WriteString(escaped[i+2 : i+2+end])
				b.WriteString("</strong>")
				i += 2 + end + 2
				continue
			}
		}
		// ==mark==
		if i+3 < len(escaped) && escaped[i] == '=' && escaped[i+1] == '=' {
			if end := strings.Index(escaped[i+2:], "=="); end > 0 && !strings.ContainsRune(escaped[i+2:i+2+end], '\n') {
				b.WriteString("<mark>")
				b.WriteString(escaped[i+2 : i+2+end])
				b.WriteString("</mark>")
				i += 2 + end + 2
				continue
			}
		}
		// ~~del~~
		if i+3 < len(escaped) && escaped[i] == '~' && escaped[i+1] == '~' {
			if end := strings.Index(escaped[i+2:], "~~"); end > 0 && !strings.ContainsRune(escaped[i+2:i+2+end], '\n') {
				b.WriteString("<s>")
				b.WriteString(escaped[i+2 : i+2+end])
				b.WriteString("</s>")
				i += 2 + end + 2
				continue
			}
		}
		// *italic* (single asterisk)
		if escaped[i] == '*' && (i+1 >= len(escaped) || escaped[i+1] != '*') {
			if end := strings.IndexByte(escaped[i+1:], '*'); end > 0 && !strings.ContainsRune(escaped[i+1:i+1+end], '\n') {
				b.WriteString("<em>")
				b.WriteString(escaped[i+1 : i+1+end])
				b.WriteString("</em>")
				i += 1 + end + 1
				continue
			}
		}
		b.WriteByte(escaped[i])
		i++
	}
	return b.String()
}

func renderInlineMarkdown(raw string) string {
	var placeholders []string
	stash := func(h string) string {
		idx := len(placeholders)
		placeholders = append(placeholders, h)
		return fmt.Sprintf("\x00PH%d\x00", idx)
	}

	// 1. Protect inline code spans
	s := inlineCodeRe.ReplaceAllStringFunc(raw, func(match string) string {
		inner := match[1 : len(match)-1]
		return stash("<code>" + escapeText(inner) + "</code>")
	})

	// 2. Protect safe links
	s = linkMdRe.ReplaceAllStringFunc(s, func(match string) string {
		sub := linkMdRe.FindStringSubmatch(match)
		if len(sub) < 3 {
			return escapeText(match)
		}
		label, href := sub[1], strings.TrimSpace(sub[2])
		if !sanitize.IsSafeURL(href) {
			return escapeText(label)
		}
		safeHref := stdhtml.EscapeString(href)
		safeLabel := renderSimpleMarks(escapeText(label))
		return stash(fmt.Sprintf(`<a href="%s" target="_blank" rel="noopener noreferrer">%s</a>`, safeHref, safeLabel))
	})

	// 3. Escape raw HTML and render marks
	s = renderSimpleMarks(escapeText(s))

	// 4. Restore protected spans
	for idx, h := range placeholders {
		s = strings.ReplaceAll(s, fmt.Sprintf("\x00PH%d\x00", idx), h)
	}
	return s
}

// MarkdownToCardHTML compiles DeskFlow's light-Markdown subset into bluemonday-sanitized Tiptap HTML.
func MarkdownToCardHTML(md string) string {
	lines := strings.Split(strings.ReplaceAll(md, "\r\n", "\n"), "\n")
	var blocks []string
	i := 0

	for i < len(lines) {
		trimmed := strings.TrimSpace(lines[i])
		if trimmed == "" {
			i++
			continue
		}

		if m := headingRe.FindStringSubmatch(trimmed); len(m) == 3 {
			level := len(m[1])
			blocks = append(blocks, fmt.Sprintf("<h%d>%s</h%d>", level, renderInlineMarkdown(strings.TrimSpace(m[2])), level))
			i++
			continue
		}

		if quoteRe.MatchString(trimmed) {
			var qLines []string
			for i < len(lines) && quoteRe.MatchString(strings.TrimSpace(lines[i])) {
				qText := quoteRe.ReplaceAllString(strings.TrimSpace(lines[i]), "")
				qLines = append(qLines, renderInlineMarkdown(qText))
				i++
			}
			blocks = append(blocks, "<blockquote><p>"+strings.Join(qLines, "<br>")+"</p></blockquote>")
			continue
		}

		if taskItemRe.MatchString(trimmed) {
			var items []string
			for i < len(lines) {
				cur := strings.TrimSpace(lines[i])
				m := taskItemRe.FindStringSubmatch(cur)
				if len(m) != 3 {
					break
				}
				checked := strings.EqualFold(m[1], "x")
				body := renderInlineMarkdown(strings.TrimSpace(m[2]))
				if checked {
					items = append(items, fmt.Sprintf(`<li data-type="taskItem" data-checked="true"><label><input type="checkbox" checked="checked"></label><div><p>%s</p></div></li>`, body))
				} else {
					items = append(items, fmt.Sprintf(`<li data-type="taskItem" data-checked="false"><label><input type="checkbox"></label><div><p>%s</p></div></li>`, body))
				}
				i++
			}
			blocks = append(blocks, `<ul data-type="taskList">`+strings.Join(items, "")+`</ul>`)
			continue
		}

		if bulletItemRe.MatchString(trimmed) {
			var items []string
			for i < len(lines) {
				cur := strings.TrimSpace(lines[i])
				if taskItemRe.MatchString(cur) {
					break
				}
				m := bulletItemRe.FindStringSubmatch(cur)
				if len(m) != 2 {
					break
				}
				items = append(items, fmt.Sprintf("<li><p>%s</p></li>", renderInlineMarkdown(strings.TrimSpace(m[1]))))
				i++
			}
			blocks = append(blocks, "<ul>"+strings.Join(items, "")+"</ul>")
			continue
		}

		blocks = append(blocks, "<p>"+renderInlineMarkdown(trimmed)+"</p>")
		i++
	}

	if len(blocks) == 0 {
		return "<p></p>"
	}
	return sanitize.CardHTML(strings.Join(blocks, ""))
}

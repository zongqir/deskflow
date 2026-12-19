package sanitize

import (
	"bytes"
	stdhtml "html"
	"strings"
	"unicode"

	"github.com/microcosm-cc/bluemonday"
	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"

	"github.com/zongqir/deskflow/backend/internal/model"
)

var cardPolicy = buildCardPolicy()

func buildCardPolicy() *bluemonday.Policy {
	p := bluemonday.NewPolicy()
	p.AllowElements(
		"p", "h1", "h2", "h3",
		"strong", "b", "em", "i", "s", "del", "mark", "code", "blockquote",
		"ul", "ol", "li", "a", "br", "label", "span", "div", "input",
	)
	p.AllowURLSchemes("http", "https", "mailto")
	p.AllowAttrs("href").OnElements("a")
	p.AllowAttrs("data-type").OnElements("ul", "li")
	p.AllowAttrs("data-checked").OnElements("li")
	p.AllowAttrs("type", "checked").OnElements("input")
	return p
}

// IsSafeURL strictly allows http:, https:, or mailto: while rejecting ASCII control chars before and after entity decoding.
func IsSafeURL(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	for _, r := range trimmed {
		if r <= 0x1f || r == 0x7f {
			return false
		}
	}
	decoded := stdhtml.UnescapeString(trimmed)
	var b strings.Builder
	b.Grow(len(decoded))
	for _, r := range decoded {
		if r <= 0x1f || r == 0x7f {
			return false
		}
		if unicode.IsSpace(r) {
			continue
		}
		b.WriteRune(unicode.ToLower(r))
	}
	norm := b.String()
	return strings.HasPrefix(norm, "http://") ||
		strings.HasPrefix(norm, "https://") ||
		strings.HasPrefix(norm, "mailto:")
}

// CardHTML sanitizes DeskFlow's restricted light-Markdown HTML using bluemonday + x/net/html AST enforcement.
func CardHTML(raw string) string {
	if strings.TrimSpace(raw) == "" {
		return "<p></p>"
	}
	pre := cardPolicy.Sanitize(raw)
	if strings.TrimSpace(pre) == "" {
		return "<p></p>"
	}

	ctx := &html.Node{Type: html.ElementNode, DataAtom: atom.Body, Data: "body"}
	nodes, err := html.ParseFragment(strings.NewReader(pre), ctx)
	if err != nil {
		return "<p></p>"
	}

	wrapper := &html.Node{Type: html.ElementNode, DataAtom: atom.Div, Data: "div"}
	for _, n := range nodes {
		wrapper.AppendChild(n)
	}
	enforceNodeRules(wrapper)

	var out bytes.Buffer
	for c := wrapper.FirstChild; c != nil; c = c.NextSibling {
		if err := html.Render(&out, c); err != nil {
			return "<p></p>"
		}
	}
	cleaned := strings.TrimSpace(out.String())
	if cleaned == "" {
		return "<p></p>"
	}
	return cleaned
}

var allowedCardTags = map[string]bool{
	"p": true, "h1": true, "h2": true, "h3": true,
	"strong": true, "b": true, "em": true, "i": true,
	"s": true, "del": true, "mark": true, "code": true, "blockquote": true,
	"ul": true, "ol": true, "li": true, "a": true, "br": true,
	"label": true, "span": true, "div": true, "input": true,
}

func enforceNodeRules(parent *html.Node) {
	for n := parent.FirstChild; n != nil; {
		next := n.NextSibling
		if n.Type == html.CommentNode {
			parent.RemoveChild(n)
			n = next
			continue
		}
		if n.Type == html.ElementNode {
			tag := strings.ToLower(n.Data)
			if !allowedCardTags[tag] || !filterElementAttrs(n, tag) {
				parent.RemoveChild(n)
				n = next
				continue
			}
			enforceNodeRules(n)
		}
		n = next
	}
}

// filterElementAttrs rewrites element attributes strictly per tag; returns false if the node must be removed.
func filterElementAttrs(n *html.Node, tag string) bool {
	attrs := make(map[string]string, len(n.Attr))
	hasAttr := make(map[string]bool, len(n.Attr))
	for _, a := range n.Attr {
		k := strings.ToLower(a.Key)
		attrs[k] = a.Val
		hasAttr[k] = true
	}

	switch tag {
	case "a":
		href := strings.TrimSpace(attrs["href"])
		if href != "" && IsSafeURL(href) {
			n.Attr = []html.Attribute{
				{Key: "href", Val: href},
				{Key: "target", Val: "_blank"},
				{Key: "rel", Val: "noopener noreferrer"},
			}
		} else {
			n.Attr = nil
		}
	case "ul":
		if attrs["data-type"] == "taskList" {
			n.Attr = []html.Attribute{{Key: "data-type", Val: "taskList"}}
		} else {
			n.Attr = nil
		}
	case "li":
		var kept []html.Attribute
		if attrs["data-type"] == "taskItem" {
			kept = append(kept, html.Attribute{Key: "data-type", Val: "taskItem"})
		}
		if attrs["data-checked"] == "true" || attrs["data-checked"] == "false" {
			kept = append(kept, html.Attribute{Key: "data-checked", Val: attrs["data-checked"]})
		}
		n.Attr = kept
	case "input":
		if strings.ToLower(attrs["type"]) != "checkbox" {
			return false
		}
		kept := []html.Attribute{{Key: "type", Val: "checkbox"}}
		if hasAttr["checked"] && strings.ToLower(attrs["checked"]) != "false" {
			kept = append(kept, html.Attribute{Key: "checked", Val: "checked"})
		}
		n.Attr = kept
	default:
		n.Attr = nil
	}
	return true
}

// CanvasLayer recursively sanitizes every card's HTML across nested sub-canvases.
func CanvasLayer(layer *model.CanvasLayer) {
	if layer == nil {
		return
	}
	for i := range layer.Nodes {
		layer.Nodes[i].HTML = CardHTML(layer.Nodes[i].HTML)
		CanvasLayer(&layer.Nodes[i].Children)
	}
}

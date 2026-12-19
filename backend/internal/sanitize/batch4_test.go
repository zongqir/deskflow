package sanitize

import (
	"strings"
	"testing"

	"golang.org/x/net/html"
)

func TestCardHTMLStripsCommentsAndDisallowedTags(t *testing.T) {
	in := `<p>ok<!-- secret comment --><script>alert(1)</script><iframe src="https://x"></iframe><style>body{}</style><svg onload=alert(1)></svg></p>`
	out := CardHTML(in)
	for _, banned := range []string{"<!--", "secret comment", "<script", "<iframe", "<style", "<svg", "onload", "alert(1)"} {
		if strings.Contains(strings.ToLower(out), strings.ToLower(banned)) {
			t.Fatalf("CardHTML leaked %q in output %q", banned, out)
		}
	}
	if !strings.Contains(out, "<p>ok</p>") {
		t.Fatalf("expected safe paragraph preserved, got %q", out)
	}
}

func FuzzCardHTML(f *testing.F) {
	seeds := []string{
		"",
		"<p>hello <strong>world</strong></p>",
		`<a href="javascript:alert(1)">x</a>`,
		`<!-- comment --><img src=x onerror=alert(1)>`,
		`<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><label><input type="checkbox" checked="false"></label><div><p>t</p></div></li></ul>`,
		"中文内容 `code` <svg/onload=alert(1)>",
	}
	for _, s := range seeds {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, raw string) {
		out := CardHTML(raw)
		doc, err := html.Parse(strings.NewReader("<body>" + out + "</body>"))
		if err != nil {
			t.Fatalf("sanitized output failed to parse: %v (%q)", err, out)
		}
		var walk func(*html.Node)
		walk = func(n *html.Node) {
			if n.Type == html.CommentNode {
				t.Fatalf("sanitized output kept comment node: %q", out)
			}
			if n.Type == html.ElementNode && n.Data != "html" && n.Data != "head" && n.Data != "body" {
				if !allowedCardTags[strings.ToLower(n.Data)] {
					t.Fatalf("sanitized output kept disallowed tag %q: %q", n.Data, out)
				}
				if n.Data == "a" {
					for _, a := range n.Attr {
						if strings.EqualFold(a.Key, "href") && !IsSafeURL(a.Val) {
							t.Fatalf("sanitized output kept unsafe href %q: %q", a.Val, out)
						}
					}
				}
				if n.Data == "input" {
					isCheckbox := false
					for _, a := range n.Attr {
						if strings.EqualFold(a.Key, "type") && strings.EqualFold(a.Val, "checkbox") {
							isCheckbox = true
						}
					}
					if !isCheckbox {
						t.Fatalf("sanitized output kept non-checkbox input: %q", out)
					}
				}
			}
			for c := n.FirstChild; c != nil; c = c.NextSibling {
				walk(c)
			}
		}
		walk(doc)
	})
}

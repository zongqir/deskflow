import { escapeHtmlText, isSafeUrl } from "./sanitize.js";
import { extractTitleFromHtml } from "./markdown.js";

const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const IMAGE_MD_RE = /!\[[^\]]*\]\([^)]+\)/;
const LINK_MD_RE = /\[([^\]]+)\]\(([^)\s]+)\)/g;

/** Enforce DeskFlow light-Markdown subset (forbids fenced code blocks, tables, images, unsafe URLs). */
export function validateLightMarkdownSubset(md: string): string | null {
  const normalized = md.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      return `multi-line fenced code block is forbidden in DeskFlow cards (line ${i + 1})`;
    }
    if (i > 0 && TABLE_SEP_RE.test(line) && lines[i - 1].includes("|")) {
      return `markdown table is forbidden in DeskFlow cards (line ${i + 1})`;
    }
    const withoutCode = line.replace(/`[^`]+`/g, "");
    if (IMAGE_MD_RE.test(withoutCode)) {
      return `markdown image is forbidden in DeskFlow cards (line ${i + 1})`;
    }
    LINK_MD_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = LINK_MD_RE.exec(withoutCode)) !== null) {
      if (!isSafeUrl(m[2])) {
        return `unsafe link protocol "${m[2]}" (only http/https/mailto allowed, line ${i + 1})`;
      }
    }
  }
  return null;
}

function escapeHtmlAttr(value: string): string {
  return escapeHtmlText(value).replace(/"/g, "&quot;");
}

function renderSimpleMarks(escaped: string): string {
  return escaped
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/==([^=\n]+)==/g, "<mark>$1</mark>")
    .replace(/~~([^~\n]+)~~/g, "<s>$1</s>")
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
}

function renderInlineMarkdown(raw: string): string {
  const placeholders: string[] = [];
  const stash = (html: string): string => {
    const idx = placeholders.length;
    placeholders.push(html);
    return `\u0000PH${idx}\u0000`;
  };

  // 1. Protect inline code spans first
  let s = raw.replace(/`([^`\n]+)`/g, (_, code: string) =>
    stash(`<code>${escapeHtmlText(code)}</code>`)
  );

  // 2. Protect safe Markdown links
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, href: string) => {
    if (!isSafeUrl(href)) {
      return escapeHtmlText(label);
    }
    const safeHref = escapeHtmlAttr(href.trim());
    const safeLabel = renderSimpleMarks(escapeHtmlText(label));
    return stash(`<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${safeLabel}</a>`);
  });

  // 3. Escape remaining raw HTML & apply inline emphasis marks
  s = renderSimpleMarks(escapeHtmlText(s));

  // 4. Restore protected placeholders
  return s.replace(/\u0000PH(\d+)\u0000/g, (_, idx: string) => placeholders[Number(idx)] ?? "");
}

/** Deterministic light-Markdown -> canonical DeskFlow Tiptap HTML compiler. */
export function markdownToCardHtml(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      blocks.push(`<h${level}>${renderInlineMarkdown(headingMatch[2].trim())}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(renderInlineMarkdown(lines[i].trim().replace(/^>\s?/, "")));
        i += 1;
      }
      blocks.push(`<blockquote><p>${quoteLines.join("<br>")}</p></blockquote>`);
      continue;
    }

    if (/^[-*]\s+\[[ xX]\]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+\[[ xX]\]\s+/.test(lines[i].trim())) {
        const tm = lines[i].trim().match(/^[-*]\s+\[([ xX])\]\s+(.+)$/)!;
        const checked = tm[1].toLowerCase() === "x";
        const body = renderInlineMarkdown(tm[2].trim());
        const inputAttr = checked ? ' checked="checked"' : "";
        items.push(
          `<li data-type="taskItem" data-checked="${checked ? "true" : "false"}"><label><input type="checkbox"${inputAttr}></label><div><p>${body}</p></div></li>`
        );
        i += 1;
      }
      blocks.push(`<ul data-type="taskList">${items.join("")}</ul>`);
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        if (!/^[-*]\s+/.test(cur) || /^[-*]\s+\[[ xX]\]\s+/.test(cur)) break;
        items.push(`<li><p>${renderInlineMarkdown(cur.replace(/^[-*]\s+/, "").trim())}</p></li>`);
        i += 1;
      }
      blocks.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    blocks.push(`<p>${renderInlineMarkdown(trimmed)}</p>`);
    i += 1;
  }

  return blocks.length > 0 ? blocks.join("") : "<p></p>";
}

export function extractTitleFromMarkdown(md: string, fallback = "未命名"): string {
  return extractTitleFromHtml(markdownToCardHtml(md), fallback);
}

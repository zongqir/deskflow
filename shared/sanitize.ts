/** Shared DeskFlow light-Markdown tag allowlist aligned between dompurify (client) and Go bluemonday (server) */
export const ALLOWED_HTML_TAGS = [
  "p",
  "h1",
  "h2",
  "h3",
  "strong",
  "b",
  "em",
  "i",
  "s",
  "del",
  "mark",
  "code",
  "blockquote",
  "ul",
  "ol",
  "li",
  "a",
  "br",
  "label",
  "span",
  "div",
  "input",
] as const;

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function decodeEntitiesForProtocolCheck(raw: string): string {
  return raw
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#([0-9]+);?/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&colon;/gi, ":")
    .replace(/&tab;/gi, "\t")
    .replace(/&newline;/gi, "\n");
}

/** Validate href/URL strictly to http:, https:, or mailto: */
export function isSafeUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return false;
  const decoded = decodeEntitiesForProtocolCheck(trimmed);
  if (CONTROL_CHAR_RE.test(decoded)) return false;
  const normalized = decoded.replace(/\s+/g, "").toLowerCase();
  return (
    normalized.startsWith("http://") ||
    normalized.startsWith("https://") ||
    normalized.startsWith("mailto:")
  );
}

export function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Replace only the first headline/paragraph text of a card's HTML while preserving
 * all subsequent paragraphs, lists, checkboxes, and formatting.
 */
export function replaceCardHeadlineHtml(existingHtml: string, nextTitle: string): string {
  const safeText = escapeHtmlText(nextTitle.trim());
  const raw = (existingHtml || "").trim();
  const firstBlockRe = /^(\s*<(p|h[1-3])\b[^>]*>)[\s\S]*?(<\/\2>)/i;
  if (firstBlockRe.test(raw)) {
    return raw.replace(firstBlockRe, `$1${safeText}$3`);
  }
  if (!raw || raw === "<p></p>") {
    return `<p>${safeText}</p>`;
  }
  return `<p>${safeText}</p>${raw}`;
}

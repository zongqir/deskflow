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

function decodeEntitiesForProtocolCheck(raw: string): string {
  return raw
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#([0-9]+);?/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&colon;/gi, ":")
    .replace(/&tab;/gi, "\t")
    .replace(/&newline;/gi, "\n")
    .replace(/[\u0000-\u001f\u007f\s]+/g, "");
}

/** Validate href/URL strictly to http:, https:, or mailto: */
export function isSafeUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  const normalized = decodeEntitiesForProtocolCheck(trimmed).toLowerCase();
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

import { findInlineTagSpans } from "../../shared/cardMeta.js";
import { getLocale, t } from "../../shared/i18n/index.js";

const DECORATE_CACHE_LIMIT = 600;
const decorateCache = new Map<string, string>();
const SKIP_ANCESTOR_SELECTOR = "a, code, pre, h1, h2, h3, button, input, .df-inline-tag";

/**
 * Decorates already-sanitized read-mode HTML by wrapping flomo-style `#tag` tokens in pure text nodes.
 * Uses a real DOM TreeWalker (zero regex over HTML strings) and never mutates stored card HTML.
 */
export function decorateInlineTagsInHtml(safeHtml: string): string {
  if (!safeHtml || !safeHtml.includes("#")) return safeHtml;
  if (typeof window === "undefined" || typeof DOMParser === "undefined") {
    return safeHtml;
  }

  const locale = getLocale();
  const cacheKey = `${locale}|${safeHtml}`;
  const cached = decorateCache.get(cacheKey);
  if (cached !== undefined) {
    decorateCache.delete(cacheKey);
    decorateCache.set(cacheKey, cached);
    return cached;
  }

  const doc = new DOMParser().parseFromString(safeHtml, "text/html");
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const parentEl = textNode.parentElement;
    if (
      textNode.nodeValue &&
      textNode.nodeValue.includes("#") &&
      parentEl &&
      !parentEl.closest(SKIP_ANCESTOR_SELECTOR)
    ) {
      targets.push(textNode);
    }
    current = walker.nextNode();
  }

  let mutated = false;
  for (const textNode of targets) {
    const raw = textNode.nodeValue ?? "";
    const spans = findInlineTagSpans(raw);
    if (spans.length === 0) continue;

    const frag = doc.createDocumentFragment();
    let cursor = 0;
    for (const span of spans) {
      if (span.start > cursor) {
        frag.appendChild(doc.createTextNode(raw.slice(cursor, span.start)));
      }
      const el = doc.createElement("span");
      el.className = "df-inline-tag";
      el.setAttribute("role", "button");
      el.setAttribute("tabindex", "0");
      el.setAttribute("data-inline-tag", span.tag);
      el.setAttribute("title", t("editor.searchTag", { tag: span.tag }, locale));
      el.textContent = span.tag;
      frag.appendChild(el);
      cursor = span.end;
    }
    if (cursor < raw.length) {
      frag.appendChild(doc.createTextNode(raw.slice(cursor)));
    }
    textNode.parentNode?.replaceChild(frag, textNode);
    mutated = true;
  }

  const out = mutated ? doc.body.innerHTML : safeHtml;
  if (decorateCache.size >= DECORATE_CACHE_LIMIT) {
    const oldest = decorateCache.keys().next().value;
    if (oldest !== undefined) decorateCache.delete(oldest);
  }
  decorateCache.set(cacheKey, out);
  return out;
}

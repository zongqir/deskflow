import DOMPurify from "dompurify";
import { ALLOWED_HTML_TAGS, isSafeUrl } from "../../shared/sanitize.js";
import { registerBrowserSanitizer } from "./sanitizeBridge.js";

const ALLOWED_TAG_LIST = [...ALLOWED_HTML_TAGS];
const SANITIZE_CACHE_LIMIT = 600;
const sanitizeCache = new Map<string, string>();

/**
 * Browser-side HTML sanitizer powered by DOMPurify (real HTML parser, zero regex sanitization).
 * Enforces DeskFlow's light-Markdown tag/attribute allowlist, checkbox-only inputs, and safe URL protocols.
 */
export function sanitizeHtmlInBrowser(rawHtml: string | null | undefined): string {
  if (!rawHtml || typeof rawHtml !== "string") return "<p></p>";
  if (typeof window === "undefined" || typeof DOMParser === "undefined") {
    return rawHtml;
  }
  const cached = sanitizeCache.get(rawHtml);
  if (cached !== undefined) {
    sanitizeCache.delete(rawHtml);
    sanitizeCache.set(rawHtml, cached);
    return cached;
  }

  const fragment = DOMPurify.sanitize(rawHtml, {
    ALLOWED_TAGS: ALLOWED_TAG_LIST,
    ALLOWED_ATTR: ["href", "target", "rel", "type", "checked", "data-type", "data-checked"],
    ALLOW_DATA_ATTR: false,
    RETURN_DOM: true,
  }) as HTMLElement;

  fragment.querySelectorAll("*").forEach((el) => {
    const tag = el.tagName.toLowerCase();
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (tag === "a" && name === "href") {
        if (!isSafeUrl(attr.value)) {
          el.removeAttribute("href");
          el.removeAttribute("target");
          el.removeAttribute("rel");
        } else {
          el.setAttribute("href", attr.value.trim());
          el.setAttribute("rel", "noopener noreferrer");
          el.setAttribute("target", "_blank");
        }
      } else if (tag === "a" && (name === "rel" || name === "target")) {
        if (!el.hasAttribute("href")) el.removeAttribute(attr.name);
      } else if (tag === "ul" && name === "data-type" && attr.value === "taskList") {
        // allowed
      } else if (
        tag === "li" &&
        ((name === "data-type" && attr.value === "taskItem") ||
          (name === "data-checked" && (attr.value === "true" || attr.value === "false")))
      ) {
        // allowed
      } else if (tag === "input" && name === "type" && attr.value.toLowerCase() === "checkbox") {
        // allowed
      } else if (tag === "input" && name === "checked") {
        if (attr.value.trim().toLowerCase() === "false") {
          el.removeAttribute(attr.name);
        } else {
          el.setAttribute("checked", "checked");
        }
      } else {
        el.removeAttribute(attr.name);
      }
    }
    if (tag === "input" && el.getAttribute("type")?.toLowerCase() !== "checkbox") {
      el.remove();
    }
  });

  const out = fragment.innerHTML || "<p></p>";
  if (sanitizeCache.size >= SANITIZE_CACHE_LIMIT) {
    const oldest = sanitizeCache.keys().next().value;
    if (oldest !== undefined) sanitizeCache.delete(oldest);
  }
  sanitizeCache.set(rawHtml, out);
  return out;
}

registerBrowserSanitizer(sanitizeHtmlInBrowser);

/**
 * Toggle nth task-list checkbox inside read-only rendered HTML without mounting ProseMirror
 */
export function toggleCheckboxInHtml(rawHtml: string, checkboxIndex: number): string {
  const doc = new DOMParser().parseFromString(rawHtml || "", "text/html");
  const items = doc.querySelectorAll('ul[data-type="taskList"] > li');
  const target = items[checkboxIndex];
  if (!target) return rawHtml;
  const checked = target.getAttribute("data-checked") === "true";
  target.setAttribute("data-checked", checked ? "false" : "true");
  const inp = target.querySelector('input[type="checkbox"]');
  if (inp) {
    if (checked) inp.removeAttribute("checked");
    else inp.setAttribute("checked", "checked");
  }
  return sanitizeHtmlInBrowser(doc.body.innerHTML);
}

import { htmlToPlainText } from "../../shared/markdown.js";
import { escapeHtmlText } from "../../shared/sanitize.js";

type SanitizerFn = (rawHtml: string | null | undefined) => string;

let registeredSanitizer: SanitizerFn | null = null;

/** Register the full DOMPurify-backed sanitizer once the lazy editor/viewer chunk initializes. */
export function registerBrowserSanitizer(fn: SanitizerFn): void {
  registeredSanitizer = fn;
}

/**
 * Synchronous sanitizer bridge that keeps DOMPurify out of the initial entry bundle.
 * Falls back fail-closed to plain-text escaping if invoked before DOMPurify registers.
 */
export function sanitizeHtmlSync(rawHtml: string | null | undefined): string {
  if (!rawHtml || typeof rawHtml !== "string") return "<p></p>";
  if (registeredSanitizer) return registeredSanitizer(rawHtml);
  const plain = htmlToPlainText(rawHtml).trim();
  return plain ? `<p>${escapeHtmlText(plain)}</p>` : "<p></p>";
}

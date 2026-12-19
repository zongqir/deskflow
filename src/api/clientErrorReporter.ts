import { isDemoMode } from "./demoState.js";

const DEDUPE_WINDOW_MS = 30_000;
const MAX_REPORTS_PER_SESSION = 5;

let sentCount = 0;
const recentKeys = new Map<string, number>();

function getBuildTagFromDom(): string {
  if (typeof document === "undefined") return "dev";
  const meta = document.querySelector<HTMLMetaElement>('meta[name="deskflow-build"]');
  if (meta?.content && meta.content !== "__DESKFLOW_BUILD__") {
    return meta.content;
  }
  return "dev";
}

export function reportClientError(params: {
  scope: string;
  message: string;
  stack?: string;
}): void {
  try {
    if (isDemoMode() || typeof window === "undefined" || typeof fetch !== "function") return;
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    if (sentCount >= MAX_REPORTS_PER_SESSION) return;

    const scope = params.scope.slice(0, 64);
    const message = params.message.slice(0, 512);
    if (!message) return;
    const key = `${scope}:${message}`;
    const now = Date.now();
    const prev = recentKeys.get(key);
    if (prev !== undefined && now - prev < DEDUPE_WINDOW_MS) return;

    recentKeys.set(key, now);
    sentCount += 1;
    const payload = JSON.stringify({
      scope,
      message,
      stack: (params.stack ?? "").slice(0, 4096),
      buildTag: getBuildTagFromDom(),
      route: window.location.pathname.slice(0, 256),
    });
    void fetch("/api/client-errors", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Telemetry must never throw or disrupt rendering.
  }
}

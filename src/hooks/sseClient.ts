export interface BoardSseMessage {
  type?: string;
  boardId?: string;
  rev?: number;
  jobId?: string;
  status?: string;
  stage?: string;
}

export interface EventSourceLike {
  onopen: ((ev: Event) => unknown) | null;
  onmessage: ((ev: MessageEvent) => unknown) | null;
  onerror: ((ev: Event) => unknown) | null;
  close(): void;
}

export interface ConnectBoardEventsOptions {
  url?: string;
  createEventSource?: (url: string) => EventSourceLike;
  probeAuth: () => Promise<{ authEnabled: boolean; authenticated: boolean }>;
  isOnline?: () => boolean;
  probeCooldownMs?: number;
  onMessage: (msg: BoardSseMessage) => void;
  onReconnect: () => void;
  onUnauthorized: () => void;
}

/**
 * Manages a resilient EventSource subscription to `/api/events`:
 * - Triggers catch-up reconciliation whenever an existing stream reconnects (`onopen` after initial open).
 * - Probes `/api/auth/me` (throttled) on stream error and immediately terminates the stream on 401/unauthenticated
 *   so expired sessions never spin in an infinite browser EventSource reconnect loop.
 */
export function connectBoardEvents({
  url = "/api/events",
  createEventSource,
  probeAuth,
  isOnline = () => (typeof navigator === "undefined" ? true : navigator.onLine !== false),
  probeCooldownMs = 4000,
  onMessage,
  onReconnect,
  onUnauthorized,
}: ConnectBoardEventsOptions): () => void {
  const factory =
    createEventSource ??
    ((u: string) => {
      if (typeof EventSource === "undefined") return null;
      return new EventSource(u) as unknown as EventSourceLike;
    });

  let es: EventSourceLike | null = null;
  let closed = false;
  let hasConnectedOnce = false;
  let probingAuth = false;
  let lastProbeAt = 0;

  const closeActive = () => {
    if (!es) return;
    const cur = es;
    es = null;
    cur.onopen = null;
    cur.onmessage = null;
    cur.onerror = null;
    cur.close();
  };

  const openStream = () => {
    if (closed || es) return;
    const next = factory(url);
    if (!next) return;
    es = next;

    next.onopen = () => {
      if (closed || es !== next) return;
      if (hasConnectedOnce) {
        onReconnect();
      } else {
        hasConnectedOnce = true;
      }
    };

    next.onmessage = (event) => {
      if (closed || es !== next) return;
      try {
        const msg = JSON.parse(String(event.data)) as BoardSseMessage;
        onMessage(msg);
      } catch {
        // ignore malformed SSE payloads
      }
    };

    next.onerror = () => {
      if (closed || es !== next || probingAuth || !isOnline()) return;
      const now = Date.now();
      if (now - lastProbeAt < probeCooldownMs) return;
      lastProbeAt = now;
      probingAuth = true;
      void probeAuth()
        .then((me) => {
          if (closed || es !== next) return;
          if (me.authEnabled && !me.authenticated) {
            closed = true;
            closeActive();
            onUnauthorized();
          }
        })
        .catch(() => {
          // transient network error while offline or server restarting; let browser reconnect
        })
        .finally(() => {
          probingAuth = false;
        });
    };
  };

  openStream();
  if (!es) return () => {};

  const onPageHide = () => {
    closeActive();
  };
  const onPageShow = () => {
    if (closed) return;
    if (!es) {
      openStream();
    }
  };
  const onVisibility = () => {
    if (closed || typeof document === "undefined") return;
    if (document.visibilityState === "visible" && !es) {
      openStream();
    }
  };

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", onVisibility);
  }

  return () => {
    closed = true;
    closeActive();
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    }
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", onVisibility);
    }
  };
}

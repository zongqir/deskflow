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

  const es = factory(url);
  if (!es) return () => {};

  let closed = false;
  let hasConnectedOnce = false;
  let probingAuth = false;
  let lastProbeAt = 0;

  es.onopen = () => {
    if (closed) return;
    if (hasConnectedOnce) {
      onReconnect();
    } else {
      hasConnectedOnce = true;
    }
  };

  es.onmessage = (event) => {
    if (closed) return;
    try {
      const msg = JSON.parse(String(event.data)) as BoardSseMessage;
      onMessage(msg);
    } catch {
      // ignore malformed SSE payloads
    }
  };

  es.onerror = () => {
    if (closed || probingAuth || !isOnline()) return;
    const now = Date.now();
    if (now - lastProbeAt < probeCooldownMs) return;
    lastProbeAt = now;
    probingAuth = true;
    void probeAuth()
      .then((me) => {
        if (closed) return;
        if (me.authEnabled && !me.authenticated) {
          closed = true;
          es.close();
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

  return () => {
    closed = true;
    es.close();
  };
}

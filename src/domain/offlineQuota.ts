export const OFFLINE_QUOTA_WARNING_EVENT = "deskflow:offline-quota-warning";

export function notifyQuotaWarning(): void {
  try {
    if (typeof window !== "undefined" && typeof CustomEvent !== "undefined") {
      window.dispatchEvent(new CustomEvent(OFFLINE_QUOTA_WARNING_EVENT));
    }
  } catch {
    // ignore in non-browser environments
  }
}

export function evictOneColdBoard(
  st: Storage,
  boardPrefix: string,
  protectedIds: Set<string>
): boolean {
  let oldestKey: string | null = null;
  let oldestTs = Infinity;
  for (let i = 0; i < st.length; i += 1) {
    const k = st.key(i);
    if (!k || !k.startsWith(boardPrefix)) continue;
    const id = k.slice(boardPrefix.length);
    if (protectedIds.has(id)) continue;
    let ts = 0;
    try {
      const raw = st.getItem(k);
      if (raw) {
        const parsed = JSON.parse(raw) as { updatedAt?: string };
        const parsedMs = parsed.updatedAt ? Date.parse(parsed.updatedAt) : 0;
        if (Number.isFinite(parsedMs)) ts = parsedMs;
      }
    } catch {
      ts = 0;
    }
    if (ts < oldestTs) {
      oldestTs = ts;
      oldestKey = k;
    }
  }
  if (!oldestKey) return false;
  st.removeItem(oldestKey);
  return true;
}

export function setItemWithQuotaEviction(
  st: Storage,
  key: string,
  value: string,
  boardPrefix: string,
  protectedIds: Set<string>,
  suppressWarningIfIdb = false
): boolean {
  try {
    st.setItem(key, value);
    return true;
  } catch {
    for (let attempt = 0; attempt < 16; attempt += 1) {
      if (!evictOneColdBoard(st, boardPrefix, protectedIds)) break;
      try {
        st.setItem(key, value);
        return true;
      } catch {
        // continue evicting older cold cached boards
      }
    }
    if (!suppressWarningIfIdb) notifyQuotaWarning();
    return false;
  }
}

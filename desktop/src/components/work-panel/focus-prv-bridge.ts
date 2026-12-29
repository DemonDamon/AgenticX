export type FocusNarrationEntry = {
  sessionId: string;
  text: string;
  atMs: number;
};

type FocusNarrationListener = (entry: FocusNarrationEntry) => void;

const latestBySession = new Map<string, FocusNarrationEntry>();
const listenersBySession = new Map<string, Set<FocusNarrationListener>>();

function normalizeSessionId(sessionId: string): string {
  return sessionId.trim();
}

export function publishFocusNarration(sessionId: string, text: string, nowMs?: number): void {
  const sid = normalizeSessionId(sessionId);
  const content = text.trim();
  if (!sid || !content) return;
  const entry: FocusNarrationEntry = {
    sessionId: sid,
    text: content,
    atMs: typeof nowMs === "number" ? nowMs : Date.now(),
  };
  latestBySession.set(sid, entry);
  const bucket = listenersBySession.get(sid);
  if (!bucket) return;
  for (const listener of bucket) listener(entry);
}

export function subscribeFocusNarration(
  sessionId: string,
  listener: FocusNarrationListener,
): () => void {
  const sid = normalizeSessionId(sessionId);
  const bucket = listenersBySession.get(sid) ?? new Set<FocusNarrationListener>();
  bucket.add(listener);
  listenersBySession.set(sid, bucket);
  return () => {
    const current = listenersBySession.get(sid);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) listenersBySession.delete(sid);
  };
}

export function getLatestFocusNarration(sessionId: string): FocusNarrationEntry | null {
  return latestBySession.get(normalizeSessionId(sessionId)) ?? null;
}

export function _resetFocusPrvBridgeForTests(): void {
  latestBySession.clear();
  listenersBySession.clear();
}

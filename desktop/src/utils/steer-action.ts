/** Decide when a send during generation is a steer, and when a returned steer refills the composer. */

export function shouldPostSteerWhileStreaming(input: {
  streamActive: boolean;
  text: string;
  attachmentCount: number;
  continuation: boolean;
  queueDrain?: boolean;
  forceSend?: boolean;
}): boolean {
  return Boolean(
    input.streamActive &&
      input.text &&
      input.attachmentCount === 0 &&
      !input.continuation &&
      !input.queueDrain &&
      !input.forceSend,
  );
}

/** A follow-up posted as a steer whose terminal outcome the UI has not seen yet. */
export type PendingSteer = { sessionId: string; turnId: string; text: string };

const MAX_PENDING_STEERS = 5;

export function addPendingSteer(list: PendingSteer[], steer: PendingSteer): PendingSteer[] {
  const deduped = list.filter(
    (s) => !(s.sessionId === steer.sessionId && s.turnId === steer.turnId && s.text === steer.text),
  );
  return [...deduped, steer].slice(-MAX_PENDING_STEERS);
}

export function removePendingSteer(
  list: PendingSteer[],
  sessionId: string,
  turnId: string,
  text: string,
): PendingSteer[] {
  return list.filter(
    (s) => !(s.sessionId === sessionId && s.turnId === turnId && s.text === text),
  );
}

export function takePendingSteers(
  list: PendingSteer[],
  sessionId: string,
): { remaining: PendingSteer[]; texts: string[] } {
  return {
    remaining: list.filter((s) => s.sessionId !== sessionId),
    texts: list.filter((s) => s.sessionId === sessionId).map((s) => s.text),
  };
}

export function composerTextAfterReturnedSteer(current: string, returned: string): string | null {
  const text = returned.trim();
  if (!text || `\n${current.trim()}\n`.includes(`\n${text}\n`)) return null;
  return current.trim() ? `${current.trimEnd()}\n${text}` : text;
}

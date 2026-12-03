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

export function composerTextAfterReturnedSteer(current: string, returned: string): string | null {
  const text = returned.trim();
  if (!text || `\n${current.trim()}\n`.includes(`\n${text}\n`)) return null;
  return current.trim() ? `${current.trimEnd()}\n${text}` : text;
}

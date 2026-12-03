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
  if (!returned || current.trim()) return null;
  return returned;
}

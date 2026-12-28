/** A task is fresh until the user or the assistant has spoken in it. */
export function isFreshTask(messages: ReadonlyArray<{ role?: string }>): boolean {
  return !messages.some((message) => message.role === "user" || message.role === "assistant");
}

/**
 * A settled empty task. A session that is still hydrating its history is not
 * fresh — its message list is empty only until the load finishes.
 */
export function freshTaskOpensBrowserOnly(
  loadingMessages: boolean,
  messages: ReadonlyArray<{ role?: string }>,
): boolean {
  return !loadingMessages && isFreshTask(messages);
}

/** On a fresh task the workbench opens the browser only. Other tools need a started task. */
export function workspaceToolLocked(kind: string, freshTask: boolean): boolean {
  return freshTask && kind !== "browser";
}

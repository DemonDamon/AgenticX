import type { Message } from "../store";

/**
 * Request-failure rows are appended to the pane message list when a chat
 * request throws (e.g. an HTTP 409 from the upstream gateway). They only
 * exist in frontend memory — the server never persisted them — so they
 * must not linger into later turns. Marked rows are stripped at the next
 * send; the real (persisted) history is unaffected.
 */
export function isRequestFailureNotice(
  message: Pick<Message, "role" | "noticeKind">,
): boolean {
  return message.role === "tool" && message.noticeKind === "request_failed";
}

export function stripRequestFailureNotices<T extends Pick<Message, "role" | "noticeKind">>(
  messages: readonly T[] | undefined | null,
): T[] {
  if (!messages) return [];
  return messages.filter((m) => !isRequestFailureNotice(m));
}

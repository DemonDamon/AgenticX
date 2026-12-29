/**
 * Group non-blocking send predicates and status copy (agc-03, FR-1/FR-2).
 * Pure helpers extracted from ChatPane so the group async-dispatch gate and
 * the running-status label can be unit-tested without rendering the pane.
 * Author: Damon Li
 */

export function shouldUseGroupAsyncDispatch(params: {
  isGroupPane: boolean;
  sessionId: string;
  isStreamRunActive: boolean;
  isContinuation: boolean;
  suppressUserEcho: boolean;
  skipUserHistory: boolean;
  forceSend: boolean;
  queueDrain: boolean;
}): boolean {
  return (
    params.isGroupPane &&
    Boolean(params.sessionId.trim()) &&
    params.isStreamRunActive &&
    !params.isContinuation &&
    !params.suppressUserEcho &&
    !params.skipUserHistory &&
    !params.forceSend &&
    !params.queueDrain
  );
}

export function extractGroupRunningAgentCount(params: {
  groupTyping: Record<string, string>;
  groupExpertActivities: Record<string, { phase?: string }>;
}): number {
  const agentIds = new Set<string>(Object.keys(params.groupTyping));
  for (const [agentId, activity] of Object.entries(params.groupExpertActivities)) {
    if (activity.phase !== "waiting") {
      agentIds.add(agentId);
    }
  }
  return agentIds.size;
}

export function formatGroupRunningStatusLabel(params: {
  activeAgentCount: number;
  hasLiveLocalSse: boolean;
}): string {
  if (params.activeAgentCount > 0) {
    return `${params.activeAgentCount} 位成员处理中 · 可随时继续发言`;
  }
  return "群成员处理中 · 可随时继续发言";
}

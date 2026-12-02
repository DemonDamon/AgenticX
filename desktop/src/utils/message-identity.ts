/** Pick the newest assistant revision when the same message id appears twice. */

type IdentityRow = {
  role?: string;
  message_id?: string;
  attempt?: number;
  revision?: number;
  metadata?: {
    message_id?: string;
    attempt?: number;
    revision?: number;
  } | null;
};

function identityOf(row: IdentityRow): { id: string; attempt: number; revision: number } | null {
  if (row.role !== "assistant") return null;
  const id = String(row.message_id || row.metadata?.message_id || "").trim();
  if (!id) return null;
  const attempt = Number(row.attempt ?? row.metadata?.attempt ?? 0);
  const revision = Number(row.revision ?? row.metadata?.revision ?? 0);
  return {
    id,
    attempt: Number.isFinite(attempt) ? attempt : 0,
    revision: Number.isFinite(revision) ? revision : 0,
  };
}

export function collapseAssistantRevisions<T extends IdentityRow>(rows: T[]): T[] {
  const best = new Map<string, { index: number; attempt: number; revision: number }>();
  rows.forEach((row, index) => {
    const identity = identityOf(row);
    if (!identity) return;
    const prev = best.get(identity.id);
    if (
      !prev ||
      identity.attempt > prev.attempt ||
      (identity.attempt === prev.attempt && identity.revision >= prev.revision)
    ) {
      best.set(identity.id, { index, attempt: identity.attempt, revision: identity.revision });
    }
  });
  if (best.size === 0) return rows;
  const keep = new Set([...best.values()].map((item) => item.index));
  return rows.filter((row, index) => identityOf(row) == null || keep.has(index));
}

export function assistantMessageId(row: IdentityRow): string {
  return identityOf(row)?.id ?? "";
}

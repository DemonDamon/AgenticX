import { enterpriseApprovalTickets } from "@agenticx/db-schema";
import { getIamDb, resolveDatabaseConfig } from "@agenticx/iam-core";
import { and, desc, eq } from "drizzle-orm";

export type ApprovalTicketRecord = {
  id: string;
  tenantId: string;
  requesterId: string;
  resourceType: string;
  resourceValue: string;
  paramsSha256: string;
  status: string;
  allowSelfApprove: boolean;
  expiresAt: string;
};

function toRecord(row: typeof enterpriseApprovalTickets.$inferSelect): ApprovalTicketRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    requesterId: row.requesterId,
    resourceType: row.resourceType,
    resourceValue: row.resourceValue,
    paramsSha256: row.paramsSha256,
    status: row.status,
    allowSelfApprove: Boolean(row.allowSelfApprove),
    expiresAt: row.expiresAt instanceof Date ? row.expiresAt.toISOString() : String(row.expiresAt),
  };
}

export function ticketVisibleToDesktopUser(
  ticket: ApprovalTicketRecord,
  userId: string,
  canApprove: boolean,
): boolean {
  if (ticket.requesterId === userId) return true;
  return canApprove && ticket.status === "pending";
}

export async function listDesktopApprovalTickets(
  tenantId: string,
  userId: string,
  canApprove: boolean,
): Promise<ApprovalTicketRecord[]> {
  const tickets = await listApprovalTickets(tenantId);
  return tickets.filter((ticket) => ticketVisibleToDesktopUser(ticket, userId, canApprove));
}

export async function listApprovalTickets(tenantId: string): Promise<ApprovalTicketRecord[]> {
  resolveDatabaseConfig();
  const db = getIamDb();
  const rows = await db
    .select()
    .from(enterpriseApprovalTickets)
    .where(eq(enterpriseApprovalTickets.tenantId, tenantId))
    .orderBy(desc(enterpriseApprovalTickets.createdAt));
  return rows.map(toRecord);
}

export async function decideApprovalTicket(
  tenantId: string,
  id: string,
  approverId: string,
  decision: "approve" | "reject",
): Promise<ApprovalTicketRecord> {
  const db = getIamDb();
  const [existing] = await db
    .select()
    .from(enterpriseApprovalTickets)
    .where(and(eq(enterpriseApprovalTickets.tenantId, tenantId), eq(enterpriseApprovalTickets.id, id)))
    .limit(1);
  if (!existing) throw new Error("审批单不存在");
  if (existing.status !== "pending") throw new Error("审批单不是待批准状态");
  if (existing.expiresAt instanceof Date && existing.expiresAt.getTime() < Date.now()) {
    throw new Error("审批单已过期");
  }
  if (decision === "approve" && approverId === existing.requesterId && !existing.allowSelfApprove) {
    throw new Error("不能批准自己发起的请求");
  }
  const now = new Date();
  await db
    .update(enterpriseApprovalTickets)
    .set({
      status: decision === "approve" ? "approved" : "rejected",
      approverId,
      decidedAt: now,
      updatedAt: now,
    })
    .where(and(eq(enterpriseApprovalTickets.id, id), eq(enterpriseApprovalTickets.status, "pending")));
  const [updated] = await db
    .select()
    .from(enterpriseApprovalTickets)
    .where(eq(enterpriseApprovalTickets.id, id))
    .limit(1);
  if (!updated) throw new Error("审批单不存在");
  return toRecord(updated);
}

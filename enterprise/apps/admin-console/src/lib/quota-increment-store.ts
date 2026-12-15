import { resolveDatabaseConfig } from "@agenticx/iam-core";
import * as mysql from "./db-stores/mysql/quota-increment-store";
import * as postgresql from "./db-stores/postgresql/quota-increment-store";

export type * from "./db-stores/postgresql/quota-increment-store";

function implementation(): typeof postgresql {
  const config = resolveDatabaseConfig();
  return config.dialect === "mysql" ? mysql : postgresql;
}

export const createQuotaIncrementRequest: typeof postgresql.createQuotaIncrementRequest = (
  ...args: Parameters<typeof postgresql.createQuotaIncrementRequest>
) => implementation().createQuotaIncrementRequest(...args);

export const getQuotaIncrementRequest: typeof postgresql.getQuotaIncrementRequest = (
  ...args: Parameters<typeof postgresql.getQuotaIncrementRequest>
) => implementation().getQuotaIncrementRequest(...args);

export const listQuotaIncrementRequests: typeof postgresql.listQuotaIncrementRequests = (
  ...args: Parameters<typeof postgresql.listQuotaIncrementRequests>
) => implementation().listQuotaIncrementRequests(...args);

export const listActiveQuotaIncrements: typeof postgresql.listActiveQuotaIncrements = (
  ...args: Parameters<typeof postgresql.listActiveQuotaIncrements>
) => implementation().listActiveQuotaIncrements(...args);

export const attachApprovalRequest: typeof postgresql.attachApprovalRequest = (
  ...args: Parameters<typeof postgresql.attachApprovalRequest>
) => implementation().attachApprovalRequest(...args);

export const markQuotaIncrementActive: typeof postgresql.markQuotaIncrementActive = (
  ...args: Parameters<typeof postgresql.markQuotaIncrementActive>
) => implementation().markQuotaIncrementActive(...args);

export const markQuotaIncrementRejected: typeof postgresql.markQuotaIncrementRejected = (
  ...args: Parameters<typeof postgresql.markQuotaIncrementRejected>
) => implementation().markQuotaIncrementRejected(...args);

export const updateQuotaIncrementBase: typeof postgresql.updateQuotaIncrementBase = (
  ...args: Parameters<typeof postgresql.updateQuotaIncrementBase>
) => implementation().updateQuotaIncrementBase(...args);

export const applyActiveQuotaIncrementsToConfig: typeof postgresql.applyActiveQuotaIncrementsToConfig =
  (...args: Parameters<typeof postgresql.applyActiveQuotaIncrementsToConfig>) =>
    implementation().applyActiveQuotaIncrementsToConfig(...args);

export const reclaimExpiredQuotaIncrements: typeof postgresql.reclaimExpiredQuotaIncrements = (
  ...args: Parameters<typeof postgresql.reclaimExpiredQuotaIncrements>
) => implementation().reclaimExpiredQuotaIncrements(...args);

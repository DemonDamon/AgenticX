import { resolveDatabaseConfig } from "@agenticx/iam-core";

import * as mysql from "./db-stores/mysql/access-rules-store";
import * as postgresql from "./db-stores/postgresql/access-rules-store";

export type { AccessRuleInput, AccessRuleRecord } from "./access-rules-shared";
export { applyTemplate, validateAccessRuleInput } from "./access-rules-shared";

function implementation(): typeof postgresql {
  return resolveDatabaseConfig().dialect === "mysql" ? mysql : postgresql;
}

export const listAccessRules: typeof postgresql.listAccessRules = (...args) => implementation().listAccessRules(...args);
export const listPublishedAccessRules: typeof postgresql.listPublishedAccessRules = (...args) =>
  implementation().listPublishedAccessRules(...args);
export const createAccessRule: typeof postgresql.createAccessRule = (...args) => implementation().createAccessRule(...args);
export const updateAccessRule: typeof postgresql.updateAccessRule = (...args) => implementation().updateAccessRule(...args);
export const deleteAccessRule: typeof postgresql.deleteAccessRule = (...args) => implementation().deleteAccessRule(...args);
export const publishAccessRules: typeof postgresql.publishAccessRules = (...args) =>
  implementation().publishAccessRules(...args);

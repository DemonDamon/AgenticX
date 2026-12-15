/**
 * admin-console · ED-091 企业租户技能版本记录分发器（按 dialect 选 PG/MySQL）。
 */
import { resolveDatabaseConfig } from "@agenticx/iam-core";

import * as mysql from "./db-stores/mysql/skill-versions-store";
import * as postgresql from "./db-stores/postgresql/skill-versions-store";

export type * from "./db-stores/postgresql/skill-versions-store";
export { SkillVersionPlatformCopyBlockedError } from "./db-stores/skill-versions-logic";
export { SkillVersionConflictError, SkillVersionError } from "@agenticx/config";

function implementation(): typeof postgresql {
  const config = resolveDatabaseConfig();
  return config.dialect === "mysql" ? (mysql as unknown as typeof postgresql) : postgresql;
}

export const listSkillVersions: typeof postgresql.listSkillVersions = (...args) =>
  implementation().listSkillVersions(...args);
export const appendSkillVersion: typeof postgresql.appendSkillVersion = (...args) =>
  implementation().appendSkillVersion(...args);
export const rollbackSkillVersion: typeof postgresql.rollbackSkillVersion = (...args) =>
  implementation().rollbackSkillVersion(...args);

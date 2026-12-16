import { resolveDatabaseConfig } from "@agenticx/iam-core";
import * as mysql from "./db-stores/mysql/workflows-store";
import * as postgresql from "./db-stores/postgresql/workflows-store";

export type * from "./db-stores/postgresql/workflows-store";

function implementation(): typeof postgresql {
  const config = resolveDatabaseConfig();
  return config.dialect === "mysql" ? mysql : postgresql;
}

export const listWorkflows: typeof postgresql.listWorkflows = (...args) =>
  implementation().listWorkflows(...args);
export const getWorkflow: typeof postgresql.getWorkflow = (...args) =>
  implementation().getWorkflow(...args);
export const createWorkflow: typeof postgresql.createWorkflow = (...args) =>
  implementation().createWorkflow(...args);
export const updateWorkflow: typeof postgresql.updateWorkflow = (...args) =>
  implementation().updateWorkflow(...args);

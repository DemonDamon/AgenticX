import { resolveDatabaseConfig } from "@agenticx/iam-core";

import * as mysql from "./db-stores/mysql/mcp-toolsets-store";
import * as postgresql from "./db-stores/postgresql/mcp-toolsets-store";

export type { SourceToolCandidate, ToolsetItemRecord, ToolsetRecord } from "./db-stores/postgresql/mcp-toolsets-store";
export type { ToolsetSaveInput } from "./mcp-toolsets-shared";

function implementation(): typeof postgresql {
  return resolveDatabaseConfig().dialect === "mysql" ? mysql : postgresql;
}

export const listMcpToolsets: typeof postgresql.listMcpToolsets = (...args) => implementation().listMcpToolsets(...args);
export const getMcpToolset: typeof postgresql.getMcpToolset = (...args) => implementation().getMcpToolset(...args);
export const listToolsetSourceCandidates: typeof postgresql.listToolsetSourceCandidates = (...args) =>
  implementation().listToolsetSourceCandidates(...args);
export const saveMcpToolset: typeof postgresql.saveMcpToolset = (...args) => implementation().saveMcpToolset(...args);
export const setMcpToolsetStatus: typeof postgresql.setMcpToolsetStatus = (...args) =>
  implementation().setMcpToolsetStatus(...args);

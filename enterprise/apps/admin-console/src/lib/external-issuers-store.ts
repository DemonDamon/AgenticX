import { resolveDatabaseConfig } from "@agenticx/iam-core";

import * as mysql from "./db-stores/mysql/external-issuers-store";
import * as postgresql from "./db-stores/postgresql/external-issuers-store";

export type { ExternalIssuerInput, ExternalIssuerRecord } from "./external-issuers-shared";
export { validateExternalIssuerInput } from "./external-issuers-shared";

function implementation(): typeof postgresql {
  return resolveDatabaseConfig().dialect === "mysql" ? mysql : postgresql;
}

export const listExternalIssuers: typeof postgresql.listExternalIssuers = (...args) =>
  implementation().listExternalIssuers(...args);
export const listEnabledExternalIssuersInternal: typeof postgresql.listEnabledExternalIssuersInternal = (...args) =>
  implementation().listEnabledExternalIssuersInternal(...args);
export const createExternalIssuer: typeof postgresql.createExternalIssuer = (...args) =>
  implementation().createExternalIssuer(...args);
export const updateExternalIssuer: typeof postgresql.updateExternalIssuer = (...args) =>
  implementation().updateExternalIssuer(...args);
export const deleteExternalIssuer: typeof postgresql.deleteExternalIssuer = (...args) =>
  implementation().deleteExternalIssuer(...args);

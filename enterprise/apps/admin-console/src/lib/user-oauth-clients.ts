import { mcpUserOauthClients as pgClients } from "@agenticx/db-schema";
import { mcpUserOauthClients as mysqlClients } from "@agenticx/db-schema/mysql";
import { createMysqlDb, getIamDb, resolveDatabaseConfig } from "@agenticx/iam-core";
import { encryptProviderApiKey } from "@agenticx/iam-core/provider-api-key-crypto";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";

export type UserOauthClientView = {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  clientId: string;
  scopes: string;
  hasClientSecret: boolean;
};

async function dialectDb() {
  const config = resolveDatabaseConfig();
  if (config.dialect === "mysql") {
    const { raw } = await createMysqlDb(config);
    return { dialect: "mysql" as const, db: raw };
  }
  return { dialect: "postgresql" as const, db: getIamDb() };
}

export async function getUserOauthClient(tenantId: string, serverId: string): Promise<UserOauthClientView | null> {
  const { dialect, db } = await dialectDb();
  if (dialect === "mysql") {
    const rows = await db
      .select()
      .from(mysqlClients)
      .where(and(eq(mysqlClients.tenantId, tenantId), eq(mysqlClients.serverId, serverId)))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      authorizationEndpoint: row.authorizationEndpoint,
      tokenEndpoint: row.tokenEndpoint,
      clientId: row.clientId,
      scopes: row.scopes,
      hasClientSecret: Boolean(row.clientSecretCipher),
    };
  }
  const rows = await db
    .select()
    .from(pgClients)
    .where(and(eq(pgClients.tenantId, tenantId), eq(pgClients.serverId, serverId)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    authorizationEndpoint: row.authorizationEndpoint,
    tokenEndpoint: row.tokenEndpoint,
    clientId: row.clientId,
    scopes: row.scopes,
    hasClientSecret: Boolean(row.clientSecretCipher),
  };
}

export async function upsertUserOauthClient(input: {
  tenantId: string;
  serverId: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  scopes: string;
}): Promise<void> {
  const { dialect, db } = await dialectDb();
  const secretCipher =
    typeof input.clientSecret === "string" && input.clientSecret.trim()
      ? encryptProviderApiKey(input.clientSecret.trim())
      : undefined;
  if (dialect === "mysql") {
    const existing = await db
      .select()
      .from(mysqlClients)
      .where(and(eq(mysqlClients.tenantId, input.tenantId), eq(mysqlClients.serverId, input.serverId)))
      .limit(1);
    if (existing[0]) {
      await db
        .update(mysqlClients)
        .set({
          authorizationEndpoint: input.authorizationEndpoint,
          tokenEndpoint: input.tokenEndpoint,
          clientId: input.clientId,
          scopes: input.scopes,
          status: "active",
          updatedAt: new Date(),
          ...(secretCipher ? { clientSecretCipher: secretCipher } : {}),
        })
        .where(eq(mysqlClients.id, existing[0].id));
      return;
    }
    await db.insert(mysqlClients).values({
      id: ulid(),
      tenantId: input.tenantId,
      serverId: input.serverId,
      authorizationEndpoint: input.authorizationEndpoint,
      tokenEndpoint: input.tokenEndpoint,
      clientId: input.clientId,
      clientSecretCipher: secretCipher ?? null,
      scopes: input.scopes,
      status: "active",
    });
    return;
  }
  const existing = await db
    .select()
    .from(pgClients)
    .where(and(eq(pgClients.tenantId, input.tenantId), eq(pgClients.serverId, input.serverId)))
    .limit(1);
  if (existing[0]) {
    await db
      .update(pgClients)
      .set({
        authorizationEndpoint: input.authorizationEndpoint,
        tokenEndpoint: input.tokenEndpoint,
        clientId: input.clientId,
        scopes: input.scopes,
        status: "active",
        updatedAt: new Date(),
        ...(secretCipher ? { clientSecretCipher: secretCipher } : {}),
      })
      .where(eq(pgClients.id, existing[0].id));
    return;
  }
  await db.insert(pgClients).values({
    id: ulid(),
    tenantId: input.tenantId,
    serverId: input.serverId,
    authorizationEndpoint: input.authorizationEndpoint,
    tokenEndpoint: input.tokenEndpoint,
    clientId: input.clientId,
    clientSecretCipher: secretCipher ?? null,
    scopes: input.scopes,
    status: "active",
  });
}

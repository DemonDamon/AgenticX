import { mcpServers as pgServers, mcpUserOauthClients as pgClients, mcpUserOauthGrants as pgGrants, mcpUserOauthStates as pgStates } from "@agenticx/db-schema";
import {
  mcpServers as mysqlServers,
  mcpUserOauthClients as mysqlClients,
  mcpUserOauthGrants as mysqlGrants,
  mcpUserOauthStates as mysqlStates,
} from "@agenticx/db-schema/mysql";
import { createMysqlDb, getIamDb, resolveDatabaseConfig } from "@agenticx/iam-core";
import { decryptProviderApiKey, encryptProviderApiKey } from "@agenticx/iam-core/provider-api-key-crypto";
import { and, eq, isNull } from "drizzle-orm";
import { ulid } from "ulid";

export type UserOauthClientRecord = {
  serverId: string;
  serverName: string;
  displayName: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret: string;
  scopes: string;
};

export type UserGrantView = {
  server: string;
  displayName: string;
  expiresAt: string | null;
  scopes: string;
};

async function dialectDb() {
  const config = resolveDatabaseConfig();
  if (config.dialect === "mysql") {
    const { raw } = await createMysqlDb(config);
    return { dialect: "mysql" as const, db: raw };
  }
  return { dialect: "postgresql" as const, db: getIamDb() };
}

export async function findDelegationClient(tenantId: string, serverName: string): Promise<UserOauthClientRecord | null> {
  const { dialect, db } = await dialectDb();
  if (dialect === "mysql") {
    const servers = await db
      .select()
      .from(mysqlServers)
      .where(and(eq(mysqlServers.tenantId, tenantId), eq(mysqlServers.name, serverName)))
      .limit(1);
    const server = servers[0];
    if (!server) return null;
    const rows = await db
      .select()
      .from(mysqlClients)
      .where(and(eq(mysqlClients.tenantId, tenantId), eq(mysqlClients.serverId, server.id), eq(mysqlClients.status, "active")))
      .limit(1);
    const client = rows[0];
    if (!client) return null;
    return {
      serverId: server.id,
      serverName: server.name,
      displayName: server.displayName || server.name,
      authorizationEndpoint: client.authorizationEndpoint,
      tokenEndpoint: client.tokenEndpoint,
      clientId: client.clientId,
      clientSecret: decryptProviderApiKey(client.clientSecretCipher ?? ""),
      scopes: client.scopes,
    };
  }
  const servers = await db
    .select()
    .from(pgServers)
    .where(and(eq(pgServers.tenantId, tenantId), eq(pgServers.name, serverName)))
    .limit(1);
  const server = servers[0];
  if (!server) return null;
  const rows = await db
    .select()
    .from(pgClients)
    .where(and(eq(pgClients.tenantId, tenantId), eq(pgClients.serverId, server.id), eq(pgClients.status, "active")))
    .limit(1);
  const client = rows[0];
  if (!client) return null;
  return {
    serverId: server.id,
    serverName: server.name,
    displayName: server.displayName || server.name,
    authorizationEndpoint: client.authorizationEndpoint,
    tokenEndpoint: client.tokenEndpoint,
    clientId: client.clientId,
    clientSecret: decryptProviderApiKey(client.clientSecretCipher ?? ""),
    scopes: client.scopes,
  };
}

export async function insertOauthState(input: {
  stateHash: string;
  tenantId: string;
  userId: string;
  serverId: string;
  verifier: string;
  expiresAt: Date;
}): Promise<void> {
  const cipher = encryptProviderApiKey(input.verifier);
  const { dialect, db } = await dialectDb();
  const row = {
    stateHash: input.stateHash,
    tenantId: input.tenantId,
    userId: input.userId,
    serverId: input.serverId,
    verifierCipher: cipher,
    expiresAt: input.expiresAt,
    consumedAt: null,
    createdAt: new Date(),
  };
  if (dialect === "mysql") {
    await db.insert(mysqlStates).values(row);
    return;
  }
  await db.insert(pgStates).values(row);
}

export async function consumeOauthState(stateHash: string): Promise<{
  tenantId: string;
  userId: string;
  serverId: string;
  verifier: string;
} | null> {
  const { dialect, db } = await dialectDb();
  const now = new Date();
  if (dialect === "mysql") {
    const rows = await db.select().from(mysqlStates).where(eq(mysqlStates.stateHash, stateHash)).limit(1);
    const row = rows[0];
    if (!row || row.consumedAt || row.expiresAt.getTime() <= now.getTime()) return null;
    // 条件更新保证同一 state 只有一个并发回调能消费成功。
    const updated: unknown = await db
      .update(mysqlStates)
      .set({ consumedAt: now })
      .where(and(eq(mysqlStates.stateHash, stateHash), isNull(mysqlStates.consumedAt)));
    const affected = Array.isArray(updated)
      ? ((updated[0] as { affectedRows?: number } | undefined)?.affectedRows ?? 0)
      : ((updated as { affectedRows?: number }).affectedRows ?? 0);
    if (affected === 0) return null;
    return {
      tenantId: row.tenantId,
      userId: row.userId,
      serverId: row.serverId,
      verifier: decryptProviderApiKey(row.verifierCipher),
    };
  }
  const rows = await db.select().from(pgStates).where(eq(pgStates.stateHash, stateHash)).limit(1);
  const row = rows[0];
  if (!row || row.consumedAt || row.expiresAt.getTime() <= now.getTime()) return null;
  const updated = await db
    .update(pgStates)
    .set({ consumedAt: now })
    .where(and(eq(pgStates.stateHash, stateHash), isNull(pgStates.consumedAt)))
    .returning({ stateHash: pgStates.stateHash });
  if (updated.length === 0) return null;
  return {
    tenantId: row.tenantId,
    userId: row.userId,
    serverId: row.serverId,
    verifier: decryptProviderApiKey(row.verifierCipher),
  };
}

export async function saveUserGrant(input: {
  tenantId: string;
  userId: string;
  serverId: string;
  accessToken: string;
  refreshToken: string;
  scopes: string;
  expiresAt: Date | null;
}): Promise<void> {
  const cipher = encryptProviderApiKey(
    JSON.stringify({
      access_token: input.accessToken,
      refresh_token: input.refreshToken,
      token_type: "Bearer",
    }),
  );
  const { dialect, db } = await dialectDb();
  if (dialect === "mysql") {
    const existing = await db
      .select()
      .from(mysqlGrants)
      .where(
        and(
          eq(mysqlGrants.tenantId, input.tenantId),
          eq(mysqlGrants.userId, input.userId),
          eq(mysqlGrants.serverId, input.serverId),
        ),
      )
      .limit(1);
    if (existing[0]) {
      await db
        .update(mysqlGrants)
        .set({
          tokenCipher: cipher,
          scopes: input.scopes,
          expiresAt: input.expiresAt,
          status: "active",
          revokedAt: null,
          updatedAt: new Date(),
        })
        .where(eq(mysqlGrants.id, existing[0].id));
      return;
    }
    await db.insert(mysqlGrants).values({
      id: ulid(),
      tenantId: input.tenantId,
      userId: input.userId,
      serverId: input.serverId,
      tokenCipher: cipher,
      scopes: input.scopes,
      expiresAt: input.expiresAt,
      status: "active",
    });
    return;
  }
  const existing = await db
    .select()
    .from(pgGrants)
    .where(
      and(eq(pgGrants.tenantId, input.tenantId), eq(pgGrants.userId, input.userId), eq(pgGrants.serverId, input.serverId)),
    )
    .limit(1);
  if (existing[0]) {
    await db
      .update(pgGrants)
      .set({
        tokenCipher: cipher,
        scopes: input.scopes,
        expiresAt: input.expiresAt,
        status: "active",
        revokedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(pgGrants.id, existing[0].id));
    return;
  }
  await db.insert(pgGrants).values({
    id: ulid(),
    tenantId: input.tenantId,
    userId: input.userId,
    serverId: input.serverId,
    tokenCipher: cipher,
    scopes: input.scopes,
    expiresAt: input.expiresAt,
    status: "active",
  });
}

export async function listUserGrants(tenantId: string, userId: string): Promise<UserGrantView[]> {
  const { dialect, db } = await dialectDb();
  if (dialect === "mysql") {
    const grants = await db
      .select()
      .from(mysqlGrants)
      .where(and(eq(mysqlGrants.tenantId, tenantId), eq(mysqlGrants.userId, userId), eq(mysqlGrants.status, "active")));
    const out: UserGrantView[] = [];
    for (const grant of grants) {
      const servers = await db.select().from(mysqlServers).where(eq(mysqlServers.id, grant.serverId)).limit(1);
      const server = servers[0];
      if (!server) continue;
      out.push({
        server: server.name,
        displayName: server.displayName || server.name,
        expiresAt: grant.expiresAt ? grant.expiresAt.toISOString() : null,
        scopes: grant.scopes,
      });
    }
    return out;
  }
  const grants = await db
    .select()
    .from(pgGrants)
    .where(and(eq(pgGrants.tenantId, tenantId), eq(pgGrants.userId, userId), eq(pgGrants.status, "active")));
  const out: UserGrantView[] = [];
  for (const grant of grants) {
    const servers = await db.select().from(pgServers).where(eq(pgServers.id, grant.serverId)).limit(1);
    const server = servers[0];
    if (!server) continue;
    out.push({
      server: server.name,
      displayName: server.displayName || server.name,
      expiresAt: grant.expiresAt ? grant.expiresAt.toISOString() : null,
      scopes: grant.scopes,
    });
  }
  return out;
}

export async function revokeUserGrant(tenantId: string, userId: string, serverName: string): Promise<boolean> {
  const client = await findDelegationClient(tenantId, serverName);
  if (!client) return false;
  const { dialect, db } = await dialectDb();
  const now = new Date();
  if (dialect === "mysql") {
    await db
      .update(mysqlGrants)
      .set({ status: "revoked", tokenCipher: "", revokedAt: now, updatedAt: now })
      .where(
        and(eq(mysqlGrants.tenantId, tenantId), eq(mysqlGrants.userId, userId), eq(mysqlGrants.serverId, client.serverId)),
      );
    return true;
  }
  await db
    .update(pgGrants)
    .set({ status: "revoked", tokenCipher: "", revokedAt: now, updatedAt: now })
    .where(and(eq(pgGrants.tenantId, tenantId), eq(pgGrants.userId, userId), eq(pgGrants.serverId, client.serverId)));
  return true;
}

export async function findClientByServerId(tenantId: string, serverId: string): Promise<UserOauthClientRecord | null> {
  const { dialect, db } = await dialectDb();
  if (dialect === "mysql") {
    const servers = await db.select().from(mysqlServers).where(eq(mysqlServers.id, serverId)).limit(1);
    const server = servers[0];
    if (!server || server.tenantId !== tenantId) return null;
    return findDelegationClient(tenantId, server.name);
  }
  const servers = await db.select().from(pgServers).where(eq(pgServers.id, serverId)).limit(1);
  const server = servers[0];
  if (!server || server.tenantId !== tenantId) return null;
  return findDelegationClient(tenantId, server.name);
}

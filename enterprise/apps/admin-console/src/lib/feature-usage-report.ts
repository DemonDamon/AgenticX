/**
 * Search and deep-research usage over a date range, read from the same daily
 * counters the ceilings are enforced against.
 */

import {
  agentTokenTraces as pgTracesTable,
  chatMessages as pgChatMessagesTable,
  enterpriseFeatureUsageDaily as pgTable,
  users as pgUsersTable,
} from "@agenticx/db-schema";
import {
  agentTokenTraces as mysqlTracesTable,
  chatMessages as mysqlChatMessagesTable,
  enterpriseFeatureUsageDaily as mysqlTable,
  users as mysqlUsersTable,
} from "@agenticx/db-schema/mysql";
import { METERED_FEATURES, utcUsageDay, type MeteredFeature } from "@agenticx/config";
import { getIamDb, resolveDatabaseConfig } from "@agenticx/iam-core";
import { and, eq, gte, inArray, lt, lte, sql } from "drizzle-orm";

import { getAdminMysqlDb } from "./db-stores/mysql/database";

export type FeatureUsageTrendPoint = {
  day: string;
  searchCalls: number;
  researchRuns: number;
  searchUsers: number;
  researchUsers: number;
};

export type FeatureUsageTrendResult = {
  points: FeatureUsageTrendPoint[];
  totals: {
    searchCalls: number;
    researchRuns: number;
    searchUsers: number;
    researchUsers: number;
    qaRounds: number | null;
    deepResearchRounds: number | null;
    historicalUnclassified: number | null;
    unknownSource: number | null;
    qaUnavailableReason: string | null;
    skillCalls: number | null;
    skillFailures: number | null;
    skillCancelled: number | null;
    skillUnattributed: number | null;
    skillUnavailableReason: string | null;
  };
};

export interface SkillTraceRowLike {
  tenantId?: unknown;
  traceId?: unknown;
  trace_id?: unknown;
  stepNo?: unknown;
  step_no?: unknown;
  stepKind?: unknown;
  step_kind?: unknown;
  status?: unknown;
  createdAt?: unknown;
  created_at?: unknown;
  metadata?: Record<string, unknown> | null;
}

export interface QaMessageRowLike {
  id?: unknown;
  tenantId?: unknown;
  tenant_id?: unknown;
  userId?: unknown;
  user_id?: unknown;
  sessionId?: unknown;
  session_id?: unknown;
  role?: unknown;
  createdAt?: unknown;
  created_at?: unknown;
  source?: unknown;
  control?: unknown;
}

function rowDay(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "string" && value.length >= 10) return value.slice(0, 10);
  return null;
}

export function foldSkillUsageRows(
  rows: readonly SkillTraceRowLike[],
  input: { fromDay: string; toDay: string; userIds?: string[] },
): {
  skillCalls: number;
  skillFailures: number;
  skillCancelled: number;
  skillUnattributed: number;
  otherToolSteps: number;
  duplicateDropped: number;
} {
  let skillCalls = 0;
  let skillFailures = 0;
  let skillCancelled = 0;
  let skillUnattributed = 0;
  let otherToolSteps = 0;
  let duplicateDropped = 0;
  const seen = new Set<string>();
  const userFilter = input.userIds && input.userIds.length > 0 ? new Set(input.userIds) : null;
  rows.forEach((row, index) => {
    const kind = String(row.stepKind ?? row.step_kind ?? "");
    if (kind !== "tool") return;
    const day = rowDay(row.createdAt ?? row.created_at);
    if (!day || day < input.fromDay || day > input.toDay) return;
    const meta = row.metadata ?? {};
    const traceId = String(row.traceId ?? row.trace_id ?? "");
    const stepNo = row.stepNo ?? row.step_no;
    const dedupKey =
      traceId && stepNo !== undefined && stepNo !== null
        ? `${String(row.tenantId ?? "")}|${traceId}|${String(stepNo)}`
        : `row:${index}`;
    if (seen.has(dedupKey)) {
      duplicateDropped += 1;
      return;
    }
    seen.add(dedupKey);
    if (meta.source !== "near") return;
    const userId = typeof meta.user_id === "string" ? meta.user_id : null;
    if (userFilter && (!userId || !userFilter.has(userId))) return;
    const toolName = typeof meta.tool_name === "string" ? meta.tool_name : null;
    if (!toolName) {
      skillUnattributed += 1;
      return;
    }
    if (toolName !== "skill_use") {
      otherToolSteps += 1;
      return;
    }
    if (row.status === "ok") skillCalls += 1;
    else if (row.status === "error") skillFailures += 1;
    else if (row.status === "cancelled") skillCancelled += 1;
    else skillUnattributed += 1;
  });
  return { skillCalls, skillFailures, skillCancelled, skillUnattributed, otherToolSteps, duplicateDropped };
}

export function foldQaMessageRows(
  rows: readonly QaMessageRowLike[],
  input: { fromDay: string; toDay: string },
): {
  qaRounds: number;
  deepResearchRounds: number;
  historicalUnclassified: number;
  unknownSource: number;
  unattributed: number;
  controlExcluded: number;
  duplicateDropped: number;
} {
  let qaRounds = 0;
  let deepResearchRounds = 0;
  let historicalUnclassified = 0;
  let unknownSource = 0;
  let unattributed = 0;
  let controlExcluded = 0;
  let duplicateDropped = 0;
  const seen = new Set<string>();
  for (const row of rows) {
    if (String(row.role ?? "") !== "user") continue;
    const day = rowDay(row.createdAt ?? row.created_at);
    if (!day || day < input.fromDay || day > input.toDay) continue;
    const id = typeof row.id === "string" ? row.id : "";
    if (!id) {
      unattributed += 1;
      continue;
    }
    const dedupKey = `${String(row.tenantId ?? row.tenant_id ?? "")}|${id}`;
    if (seen.has(dedupKey)) {
      duplicateDropped += 1;
      continue;
    }
    seen.add(dedupKey);
    if (row.control === "continue_report") {
      controlExcluded += 1;
      continue;
    }
    const sessionId = row.sessionId ?? row.session_id;
    if (typeof sessionId !== "string" || !sessionId.trim()) {
      unattributed += 1;
      continue;
    }
    if (row.source === "ordinary_chat") qaRounds += 1;
    else if (row.source === "deep_research") deepResearchRounds += 1;
    else if (row.source === "unknown") unknownSource += 1;
    else historicalUnclassified += 1;
  }
  return { qaRounds, deepResearchRounds, historicalUnclassified, unknownSource, unattributed, controlExcluded, duplicateDropped };
}

type RawRow = {
  day: string;
  feature: string;
  used: number;
  users: number;
};

type TrendQueryInput = {
  tenantId: string;
  fromDay: string;
  toDay: string;
  deptIds: string[];
  userIds: string[];
};

function emptyPoint(day: string): FeatureUsageTrendPoint {
  return { day, searchCalls: 0, researchRuns: 0, searchUsers: 0, researchUsers: 0 };
}

export function usageDaysBetween(startDay: string, endDay: string, limit = 400): string[] {
  const days: string[] = [];
  const cursor = new Date(`${startDay}T00:00:00.000Z`);
  const end = new Date(`${endDay}T00:00:00.000Z`);
  if (Number.isNaN(cursor.getTime()) || Number.isNaN(end.getTime())) return days;
  while (cursor <= end && days.length < limit) {
    days.push(utcUsageDay(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

export function foldFeatureUsageRows(
  rows: readonly RawRow[],
  days: readonly string[],
): FeatureUsageTrendPoint[] {
  const byDay = new Map(days.map((day) => [day, emptyPoint(day)]));
  for (const row of rows) {
    const point = byDay.get(row.day);
    if (!point) continue;
    if (row.feature === "search_provider_calls") {
      point.searchCalls += Number(row.used ?? 0);
      point.searchUsers += Number(row.users ?? 0);
    } else if (row.feature === "deep_research_runs") {
      point.researchRuns += Number(row.used ?? 0);
      point.researchUsers += Number(row.users ?? 0);
    }
  }
  return days.map((day) => byDay.get(day) ?? emptyPoint(day));
}

function toRawRow(row: { day: unknown; feature: unknown; used: unknown; users: unknown }): RawRow {
  return {
    day: String(row.day),
    feature: String(row.feature),
    used: Number(row.used ?? 0),
    users: Number(row.users ?? 0),
  };
}

function filters(table: typeof pgTable | typeof mysqlTable, input: TrendQueryInput, feature?: MeteredFeature) {
  return and(
    eq(table.tenantId, input.tenantId),
    feature ? eq(table.feature, feature) : inArray(table.feature, [...METERED_FEATURES]),
    gte(table.usageDay, input.fromDay),
    lte(table.usageDay, input.toDay),
    ...(input.deptIds.length > 0 ? [inArray(table.deptId, input.deptIds)] : []),
    ...(input.userIds.length > 0 ? [inArray(table.userId, input.userIds)] : []),
  );
}

async function pgDailyRows(input: TrendQueryInput): Promise<RawRow[]> {
  const rows = await getIamDb()
    .select({
      day: pgTable.usageDay,
      feature: pgTable.feature,
      used: sql<number>`coalesce(sum(${pgTable.used}), 0)`,
      users: sql<number>`count(distinct ${pgTable.userId})`,
    })
    .from(pgTable)
    .where(filters(pgTable, input))
    .groupBy(pgTable.usageDay, pgTable.feature);
  return rows.map(toRawRow);
}

async function mysqlDailyRows(input: TrendQueryInput): Promise<RawRow[]> {
  const rows = await getAdminMysqlDb()
    .select({
      day: mysqlTable.usageDay,
      feature: mysqlTable.feature,
      used: sql<number>`coalesce(sum(${mysqlTable.used}), 0)`,
      users: sql<number>`count(distinct ${mysqlTable.userId})`,
    })
    .from(mysqlTable)
    .where(filters(mysqlTable, input))
    .groupBy(mysqlTable.usageDay, mysqlTable.feature);
  return rows.map(toRawRow);
}

async function pgDistinctUsers(input: TrendQueryInput & { feature: MeteredFeature }): Promise<number> {
  const rows = await getIamDb()
    .select({ users: sql<number>`count(distinct ${pgTable.userId})` })
    .from(pgTable)
    .where(filters(pgTable, input, input.feature));
  return Number(rows[0]?.users ?? 0);
}

async function mysqlDistinctUsers(input: TrendQueryInput & { feature: MeteredFeature }): Promise<number> {
  const rows = await getAdminMysqlDb()
    .select({ users: sql<number>`count(distinct ${mysqlTable.userId})` })
    .from(mysqlTable)
    .where(filters(mysqlTable, input, input.feature));
  return Number(rows[0]?.users ?? 0);
}

function onMysql(): boolean {
  return resolveDatabaseConfig().dialect === "mysql";
}

export async function readFeatureUsageTrend(input: {
  tenantId: string;
  fromDay: string;
  toDay: string;
  deptIds?: string[];
  userIds?: string[];
}): Promise<FeatureUsageTrendResult> {
  const query: TrendQueryInput = {
    tenantId: input.tenantId,
    fromDay: input.fromDay,
    toDay: input.toDay,
    deptIds: (input.deptIds ?? []).filter(Boolean),
    userIds: (input.userIds ?? []).filter(Boolean),
  };
  const days = usageDaysBetween(query.fromDay, query.toDay);
  const readRows = onMysql() ? mysqlDailyRows : pgDailyRows;
  const readUsers = onMysql() ? mysqlDistinctUsers : pgDistinctUsers;
  const [rows, searchUsers, researchUsers] = await Promise.all([
    readRows(query),
    readUsers({ ...query, feature: "search_provider_calls" }),
    readUsers({ ...query, feature: "deep_research_runs" }),
  ]);
  const points = foldFeatureUsageRows(rows, days);

  let skillCalls: number | null = null;
  let skillFailures: number | null = null;
  let skillCancelled: number | null = null;
  let skillUnattributed: number | null = null;
  let skillUnavailableReason: string | null = null;
  if (query.deptIds.length > 0) {
    skillUnavailableReason = "dept_filter_unsupported";
  } else {
    try {
      const skillRows = await readSkillRows(query);
      const folded = foldSkillUsageRows(skillRows, {
        fromDay: query.fromDay,
        toDay: query.toDay,
        userIds: query.userIds,
      });
      skillCalls = folded.skillCalls;
      skillFailures = folded.skillFailures;
      skillCancelled = folded.skillCancelled;
      skillUnattributed = folded.skillUnattributed;
    } catch {
      skillUnavailableReason = "skill_source_unavailable";
    }
  }

  let qaRounds: number | null = null;
  let deepResearchRounds: number | null = null;
  let historicalUnclassified: number | null = null;
  let unknownSource: number | null = null;
  let qaUnavailableReason: string | null = null;
  try {
    const qaRows = await readQaRows(query);
    const foldedQa = foldQaMessageRows(qaRows, { fromDay: query.fromDay, toDay: query.toDay });
    qaRounds = foldedQa.qaRounds;
    deepResearchRounds = foldedQa.deepResearchRounds;
    historicalUnclassified = foldedQa.historicalUnclassified;
    unknownSource = foldedQa.unknownSource;
  } catch {
    qaUnavailableReason = "qa_source_unavailable";
  }

  return {
    points,
    totals: {
      searchCalls: points.reduce((sum, point) => sum + point.searchCalls, 0),
      researchRuns: points.reduce((sum, point) => sum + point.researchRuns, 0),
      searchUsers,
      researchUsers,
      qaRounds,
      deepResearchRounds,
      historicalUnclassified,
      unknownSource,
      qaUnavailableReason,
      skillCalls,
      skillFailures,
      skillCancelled,
      skillUnattributed,
      skillUnavailableReason,
    },
  };
}

export function windowBounds(input: TrendQueryInput): { from: Date; toExclusive: Date } {
  const to = new Date(`${input.toDay}T00:00:00.000Z`);
  to.setUTCDate(to.getUTCDate() + 1);
  return {
    from: new Date(`${input.fromDay}T00:00:00.000Z`),
    toExclusive: to,
  };
}

export async function readSkillRows(input: TrendQueryInput, dbOverride?: unknown): Promise<SkillTraceRowLike[]> {
  const { from, toExclusive } = windowBounds(input);
  if (!dbOverride && onMysql()) {
    const db = await getAdminMysqlDb();
    const rows = await db
      .select({
        tenantId: mysqlTracesTable.tenantId,
        traceId: mysqlTracesTable.traceId,
        stepNo: mysqlTracesTable.stepNo,
        stepKind: mysqlTracesTable.stepKind,
        status: mysqlTracesTable.status,
        createdAt: mysqlTracesTable.createdAt,
        metadata: mysqlTracesTable.metadata,
      })
      .from(mysqlTracesTable)
      .where(
        and(
          eq(mysqlTracesTable.tenantId, input.tenantId),
          eq(mysqlTracesTable.stepKind, "tool"),
          gte(mysqlTracesTable.createdAt, from),
          lt(mysqlTracesTable.createdAt, toExclusive),
        ),
      );
    return rows as unknown as SkillTraceRowLike[];
  }
  const db = (dbOverride ?? getIamDb()) as ReturnType<typeof getIamDb>;
  const rows = await db
    .select({
      tenantId: pgTracesTable.tenantId,
      traceId: pgTracesTable.traceId,
      stepNo: pgTracesTable.stepNo,
      stepKind: pgTracesTable.stepKind,
      status: pgTracesTable.status,
      createdAt: pgTracesTable.createdAt,
      metadata: pgTracesTable.metadata,
    })
    .from(pgTracesTable)
    .where(
      and(
        eq(pgTracesTable.tenantId, input.tenantId),
        eq(pgTracesTable.stepKind, "tool"),
        gte(pgTracesTable.createdAt, from),
        lt(pgTracesTable.createdAt, toExclusive),
      ),
    );
  return rows as unknown as SkillTraceRowLike[];
}

export async function readQaRows(input: TrendQueryInput, dbOverride?: unknown): Promise<QaMessageRowLike[]> {
  const { from, toExclusive } = windowBounds(input);
  if (!dbOverride && onMysql()) {
    const db = await getAdminMysqlDb();
    const conditions = [
      eq(mysqlChatMessagesTable.tenantId, input.tenantId),
      eq(mysqlChatMessagesTable.role, "user"),
      gte(mysqlChatMessagesTable.createdAt, from),
      lt(mysqlChatMessagesTable.createdAt, toExclusive),
      ...(input.deptIds.length > 0 ? [inArray(mysqlUsersTable.deptId, input.deptIds)] : []),
      ...(input.userIds.length > 0 ? [inArray(mysqlChatMessagesTable.userId, input.userIds)] : []),
    ];
    const rows = await db
      .select({
        id: mysqlChatMessagesTable.id,
        tenantId: mysqlChatMessagesTable.tenantId,
        userId: mysqlChatMessagesTable.userId,
        sessionId: mysqlChatMessagesTable.sessionId,
        role: mysqlChatMessagesTable.role,
        createdAt: mysqlChatMessagesTable.createdAt,
        metadata: mysqlChatMessagesTable.metadata,
        deptId: mysqlUsersTable.deptId,
      })
      .from(mysqlChatMessagesTable)
      .leftJoin(
        mysqlUsersTable,
        and(eq(mysqlUsersTable.id, mysqlChatMessagesTable.userId), eq(mysqlUsersTable.tenantId, mysqlChatMessagesTable.tenantId)),
      )
      .where(and(...conditions));
    return rows.map((r) => ({ ...r, source: (r.metadata as { source?: unknown } | null)?.source })) as unknown as QaMessageRowLike[];
  }
  const db = (dbOverride ?? getIamDb()) as ReturnType<typeof getIamDb>;
  const conditions = [
    eq(pgChatMessagesTable.tenantId, input.tenantId),
    eq(pgChatMessagesTable.role, "user"),
    gte(pgChatMessagesTable.createdAt, from),
    lt(pgChatMessagesTable.createdAt, toExclusive),
    ...(input.deptIds.length > 0 ? [inArray(pgUsersTable.deptId, input.deptIds)] : []),
    ...(input.userIds.length > 0 ? [inArray(pgChatMessagesTable.userId, input.userIds)] : []),
  ];
  const rows = await db
    .select({
      id: pgChatMessagesTable.id,
      tenantId: pgChatMessagesTable.tenantId,
      userId: pgChatMessagesTable.userId,
      sessionId: pgChatMessagesTable.sessionId,
      role: pgChatMessagesTable.role,
      createdAt: pgChatMessagesTable.createdAt,
      metadata: pgChatMessagesTable.metadata,
      deptId: pgUsersTable.deptId,
    })
    .from(pgChatMessagesTable)
    .leftJoin(
      pgUsersTable,
      and(eq(pgUsersTable.id, pgChatMessagesTable.userId), eq(pgUsersTable.tenantId, pgChatMessagesTable.tenantId)),
    )
    .where(and(...conditions));
  return rows.map((r) => ({ ...r, source: (r.metadata as { source?: unknown } | null)?.source })) as unknown as QaMessageRowLike[];
}

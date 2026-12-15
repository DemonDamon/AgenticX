import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getTableName } from "drizzle-orm";
import { getTableConfig as getPgTableConfig } from "drizzle-orm/pg-core";
import { getTableConfig as getMysqlTableConfig } from "drizzle-orm/mysql-core";
import { describe, expect, it } from "vitest";
import {
  taskArtifactOperations as pgOperations,
  taskArtifacts as pgTaskArtifacts,
} from "../schema/task-artifacts";
import {
  taskArtifactOperations as mysqlOperations,
  taskArtifacts as mysqlTaskArtifacts,
} from "../mysql-schema/task-artifacts";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

const VERSION_COLUMNS = [
  "id", "tenant_id", "session_id", "user_id", "artifact_id", "version", "task_ref",
  "file_name", "mime_type", "byte_size", "sha256", "blob_attachment_id",
  "base_sha256", "operation_id", "fingerprint", "edit_operation_id",
  "edit_fingerprint", "created_at", "updated_at",
];
const OPERATION_COLUMNS = [
  "id", "tenant_id", "session_id", "user_id", "artifact_id", "operation_id",
  "request_fingerprint", "result_version", "result_sha256", "created_at", "updated_at",
];
const VERSION_NULLABLE = new Set([
  "base_sha256", "operation_id", "fingerprint", "edit_operation_id", "edit_fingerprint",
]);
// Expected physical SQL type token per column, per dialect (independent of schema files).
const PG_TYPES: Record<string, string> = {
  id: "varchar(26)", tenant_id: "varchar(26)", session_id: "varchar(26)", user_id: "varchar(26)",
  artifact_id: "varchar(26)", version: "integer", task_ref: "varchar(26)", file_name: "text",
  mime_type: "varchar(128)", byte_size: "bigint", sha256: "varchar(64)",
  blob_attachment_id: "varchar(26)", base_sha256: "varchar(64)", operation_id: "varchar(26)",
  fingerprint: "varchar(64)", edit_operation_id: "varchar(26)", edit_fingerprint: "varchar(64)",
  request_fingerprint: "varchar(64)", result_version: "integer", result_sha256: "varchar(64)",
  created_at: "timestamp with time zone", updated_at: "timestamp with time zone",
};
const MYSQL_TYPES: Record<string, string> = {
  ...PG_TYPES,
  version: "int",
  result_version: "int",
  created_at: "datetime(6)",
  updated_at: "datetime(6)",
};
// Expected drizzle columnType fragment per column (dialect-neutral substrings).
const COLUMN_TYPE_FRAGMENTS: Record<string, { pg: string; mysql: string }> = {
  id: { pg: "PgVarchar", mysql: "MySqlVarChar" },
  tenant_id: { pg: "PgVarchar", mysql: "MySqlVarChar" },
  session_id: { pg: "PgVarchar", mysql: "MySqlVarChar" },
  user_id: { pg: "PgVarchar", mysql: "MySqlVarChar" },
  artifact_id: { pg: "PgVarchar", mysql: "MySqlVarChar" },
  version: { pg: "PgInteger", mysql: "MySqlInt" },
  task_ref: { pg: "PgVarchar", mysql: "MySqlVarChar" },
  file_name: { pg: "PgText", mysql: "MySqlText" },
  mime_type: { pg: "PgVarchar", mysql: "MySqlVarChar" },
  byte_size: { pg: "PgBigInt", mysql: "MySqlBigInt" },
  sha256: { pg: "PgVarchar", mysql: "MySqlVarChar" },
  blob_attachment_id: { pg: "PgVarchar", mysql: "MySqlVarChar" },
  base_sha256: { pg: "PgVarchar", mysql: "MySqlVarChar" },
  operation_id: { pg: "PgVarchar", mysql: "MySqlVarChar" },
  fingerprint: { pg: "PgVarchar", mysql: "MySqlVarChar" },
  edit_operation_id: { pg: "PgVarchar", mysql: "MySqlVarChar" },
  edit_fingerprint: { pg: "PgVarchar", mysql: "MySqlVarChar" },
  request_fingerprint: { pg: "PgVarchar", mysql: "MySqlVarChar" },
  result_version: { pg: "PgInteger", mysql: "MySqlInt" },
  result_sha256: { pg: "PgVarchar", mysql: "MySqlVarChar" },
  created_at: { pg: "PgTimestamp", mysql: "MySqlDateTime" },
  updated_at: { pg: "PgTimestamp", mysql: "MySqlDateTime" },
};

type AnyTable = Parameters<typeof getPgTableConfig>[0] | Parameters<typeof getMysqlTableConfig>[0];

function configOf(table: AnyTable, dialect: "pg" | "mysql") {
  return dialect === "pg"
    ? getPgTableConfig(table as never)
    : getMysqlTableConfig(table as never);
}

function uniqueColumnSets(config: {
  indexes: Array<{ config: { unique: boolean; columns: Array<{ name: string }> } }>;
}): string[][] {
  return config.indexes
    .filter((i) => i.config.unique)
    .map((i) => i.config.columns.map((c) => c.name))
    .sort((a, b) => a.join(",").localeCompare(b.join(",")));
}

function expectTableShape(
  table: AnyTable,
  dialect: "pg" | "mysql",
  expectedColumns: string[],
  expectedNullable: Set<string>,
  expectedUniques: string[][],
) {
  const config = configOf(table, dialect);
  expect(config.columns.map((c) => c.name)).toEqual(expectedColumns);
  for (const column of config.columns) {
    expect(column.notNull, `${column.name} notNull`).toBe(!expectedNullable.has(column.name));
    const fragment = COLUMN_TYPE_FRAGMENTS[column.name]?.[dialect];
    expect(fragment, `type expectation for ${column.name}`).toBeDefined();
    expect(
      (column as unknown as { columnType: string }).columnType,
      `${column.name} columnType`,
    ).toContain(fragment);
    const typeToken = (dialect === "pg" ? PG_TYPES : MYSQL_TYPES)[column.name];
    if (typeToken?.startsWith("varchar")) {
      const len = Number(typeToken.match(/\((\d+)\)/)![1]);
      expect((column as unknown as { length?: number }).length, `${column.name} length`).toBe(len);
    }
  }
  expect(uniqueColumnSets(config as never)).toEqual(
    [...expectedUniques].sort((a, b) => a.join(",").localeCompare(b.join(","))),
  );
  const primaryColumns = config.columns
    .filter((c) => (c as unknown as { primary?: boolean }).primary)
    .map((c) => c.name);
  expect(primaryColumns, `${getTableName(table as never)} primary key`).toEqual(["id"]);
  return config;
}

function sqlTableBlock(sql: string, tableName: string, dialect: "pg" | "mysql"): string {
  const quote = dialect === "pg" ? '"' : "`";
  const start = sql.indexOf(`CREATE TABLE IF NOT EXISTS ${quote}${tableName}${quote}`);
  expect(start, `CREATE TABLE ${tableName}`).toBeGreaterThanOrEqual(0);
  const end = sql.indexOf(");", start);
  return sql.slice(start, end);
}

function parseSqlTableColumns(
  sql: string,
  tableName: string,
  dialect: "pg" | "mysql",
): Map<string, string> {
  const block = sqlTableBlock(sql, tableName, dialect);
  const columns = new Map<string, string>();
  for (const rawLine of block.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("CONSTRAINT") || line.startsWith("PRIMARY KEY")) continue;
    const m = line.match(dialect === "pg" ? /^"([^"]+)"\s+(.+?),?$/ : /^`([^`]+)`\s+(.+?),?$/);
    if (m) columns.set(m[1]!, line);
  }
  return columns;
}

function expectSqlColumnType(line: string, column: string, expectedType: string) {
  const stripped = line.trim().replace(new RegExp(`^["\`]${column}["\`]\\s+`), "");
  const escaped = expectedType.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  expect(stripped, `${column} exact type`).toMatch(new RegExp(`^${escaped}(\\s|,|$)`));
}

type SqlForeignKey = {
  column: string;
  refTable: string;
  refColumn: string;
  onDelete: string;
};

function parseSqlForeignKeys(block: string, dialect: "pg" | "mysql"): SqlForeignKey[] {
  const q = dialect === "pg" ? '"' : "`";
  const re = new RegExp(
    `FOREIGN KEY \\(${q}([^${q}]+)${q}\\)\\s*REFERENCES ${q}([^${q}]+)${q}\\s*\\(${q}([^${q}]+)${q}\\)\\s*ON DELETE (\\w+)`,
    "g",
  );
  const out: SqlForeignKey[] = [];
  for (const m of block.matchAll(re)) {
    out.push({ column: m[1]!, refTable: m[2]!, refColumn: m[3]!, onDelete: m[4]!.toLowerCase() });
  }
  return out;
}

const EXPECTED_VERSION_FKS: SqlForeignKey[] = [
  { column: "session_id", refTable: "ma_sessions", refColumn: "id", onDelete: "restrict" },
  {
    column: "blob_attachment_id",
    refTable: "enterprise_chat_attachments",
    refColumn: "id",
    onDelete: "restrict",
  },
];
const EXPECTED_OPERATION_FKS: SqlForeignKey[] = [
  { column: "session_id", refTable: "ma_sessions", refColumn: "id", onDelete: "restrict" },
];

describe("ED-082 task artifact tables (static shape only, no database)", () => {
  it("mirrors version and operation tables in both dialects with exact types and nullability", () => {
    for (const dialect of ["pg", "mysql"] as const) {
      const versionTable = dialect === "pg" ? pgTaskArtifacts : mysqlTaskArtifacts;
      const operationsTable = dialect === "pg" ? pgOperations : mysqlOperations;
      expectTableShape(versionTable, dialect, VERSION_COLUMNS, VERSION_NULLABLE, [
        ["tenant_id", "session_id", "operation_id"],
        ["tenant_id", "session_id", "artifact_id", "version"],
        ["tenant_id", "artifact_id", "edit_operation_id"],
      ]);
      expectTableShape(operationsTable, dialect, OPERATION_COLUMNS, new Set(), [
        ["tenant_id", "artifact_id", "operation_id"],
      ]);
    }
  });

  it("declares restrict foreign keys from both tables in both dialects", () => {
    const cases: Array<{
      dialect: "pg" | "mysql";
      versionTable: AnyTable;
      operationsTable: AnyTable;
    }> = [
      { dialect: "pg", versionTable: pgTaskArtifacts, operationsTable: pgOperations },
      { dialect: "mysql", versionTable: mysqlTaskArtifacts, operationsTable: mysqlOperations },
    ];
    for (const { dialect, versionTable, operationsTable } of cases) {
      const versionFks = configOf(versionTable, dialect).foreignKeys.map((fk) => {
        const ref = fk.reference();
        return {
          columns: ref.columns.map((c) => c.name),
          foreignTable: getTableName(ref.foreignTable),
          foreignColumns: ref.foreignColumns.map((c) => c.name),
          onDelete: (fk as unknown as { onDelete?: string }).onDelete,
        };
      });
      expect(versionFks, `${dialect} version fks`).toEqual(
        expect.arrayContaining([
          { columns: ["session_id"], foreignTable: "ma_sessions", foreignColumns: ["id"], onDelete: "restrict" },
          {
            columns: ["blob_attachment_id"],
            foreignTable: "enterprise_chat_attachments",
            foreignColumns: ["id"],
            onDelete: "restrict",
          },
        ]),
      );
      expect(versionFks).toHaveLength(2);

      const opsFks = configOf(operationsTable, dialect).foreignKeys.map((fk) => {
        const ref = fk.reference();
        return {
          columns: ref.columns.map((c) => c.name),
          foreignTable: getTableName(ref.foreignTable),
          foreignColumns: ref.foreignColumns.map((c) => c.name),
          onDelete: (fk as unknown as { onDelete?: string }).onDelete,
        };
      });
      expect(opsFks, `${dialect} operations fks`).toEqual([
        { columns: ["session_id"], foreignTable: "ma_sessions", foreignColumns: ["id"], onDelete: "restrict" },
      ]);
    }
  });

  it("declares the tenant/session/created index with exact name and column order", () => {
    for (const config of [getPgTableConfig(pgTaskArtifacts), getMysqlTableConfig(mysqlTaskArtifacts)]) {
      const found = config.indexes.find((i) => i.config.name === "task_artifacts_tenant_session_created_idx");
      expect(found, "created index missing").toBeTruthy();
      expect(found!.config.unique).toBe(false);
      expect(found!.config.columns.map((c) => (c as unknown as { name: string }).name)).toEqual([
        "tenant_id",
        "session_id",
        "created_at",
      ]);
    }
  });

  it("matches both migration SQL files per-table and per-column with the drizzle schemas", () => {
    const pgSql = readFileSync(join(packageRoot, "drizzle/0082_task_artifact_versions.sql"), "utf8");
    const mysqlSql = readFileSync(
      join(packageRoot, "drizzle-mysql/0056_task_artifact_versions.sql"),
      "utf8",
    );
    const tables: Array<{
      name: string;
      columns: string[];
      nullable: Set<string>;
      pgTypes: Record<string, string>;
      mysqlTypes: Record<string, string>;
    }> = [
      { name: "task_artifacts", columns: VERSION_COLUMNS, nullable: VERSION_NULLABLE, pgTypes: PG_TYPES, mysqlTypes: MYSQL_TYPES },
      { name: "task_artifact_operations", columns: OPERATION_COLUMNS, nullable: new Set(), pgTypes: PG_TYPES, mysqlTypes: MYSQL_TYPES },
    ];
    for (const { name, columns, nullable, pgTypes, mysqlTypes } of tables) {
      const pgCols = parseSqlTableColumns(pgSql, name, "pg");
      expect([...pgCols.keys()], `pg ${name} column set`).toEqual(columns);
      for (const col of columns) {
        expectSqlColumnType(pgCols.get(col)!, col, pgTypes[col]!);
        expect(pgCols.get(col)!.includes("NOT NULL"), `pg ${name}.${col} notNull`).toBe(!nullable.has(col));
      }
      for (const tcol of ["created_at", "updated_at"]) {
        expect(pgCols.get(tcol), `pg ${name}.${tcol} default`).toContain("DEFAULT now()");
      }
      expect(pgCols.get("id"), `pg ${name} primary key`).toContain("PRIMARY KEY");

      const myCols = parseSqlTableColumns(mysqlSql, name, "mysql");
      expect([...myCols.keys()], `mysql ${name} column set`).toEqual(columns);
      for (const col of columns) {
        expectSqlColumnType(myCols.get(col)!, col, mysqlTypes[col]!);
        expect(myCols.get(col)!.includes("NOT NULL"), `mysql ${name}.${col} notNull`).toBe(!nullable.has(col));
      }
      for (const tcol of ["created_at", "updated_at"]) {
        const line = myCols.get(tcol)!;
        expect(line, `mysql ${name}.${tcol} default`).toContain("DEFAULT (UTC_TIMESTAMP(6))");
        expect(line, `mysql ${name}.${tcol} no on-update`).not.toContain("ON UPDATE");
        expect(line, `mysql ${name}.${tcol} no current_timestamp`).not.toContain("CURRENT_TIMESTAMP");
      }
      expect(sqlTableBlock(mysqlSql, name, "mysql"), `mysql ${name} primary key`).toContain("PRIMARY KEY (`id`)");
    }

    // Audit defaults follow the dialect convention exactly; no extra ON UPDATE in MySQL.
    expect(mysqlSql).not.toContain("CURRENT_TIMESTAMP");
    expect(mysqlSql).not.toContain("ON UPDATE");
    expect(mysqlSql.match(/DEFAULT \(UTC_TIMESTAMP\(6\)\)/g)).toHaveLength(4);
    expect(pgSql.match(/DEFAULT now\(\)/g)).toHaveLength(4);

    // All four unique keys and the plain index appear with exact names and column order.
    const pgCompact = pgSql.replace(/\s+/g, " ");
    for (const ddl of [
      'CREATE UNIQUE INDEX IF NOT EXISTS "task_artifacts_tenant_session_operation_uq" ON "task_artifacts" ("tenant_id", "session_id", "operation_id")',
      'CREATE UNIQUE INDEX IF NOT EXISTS "task_artifacts_tenant_session_artifact_version_uq" ON "task_artifacts" ("tenant_id", "session_id", "artifact_id", "version")',
      'CREATE UNIQUE INDEX IF NOT EXISTS "task_artifacts_tenant_artifact_edit_operation_uq" ON "task_artifacts" ("tenant_id", "artifact_id", "edit_operation_id")',
      'CREATE UNIQUE INDEX IF NOT EXISTS "task_artifact_operations_tenant_artifact_operation_uq" ON "task_artifact_operations" ("tenant_id", "artifact_id", "operation_id")',
      'CREATE INDEX IF NOT EXISTS "task_artifacts_tenant_session_created_idx" ON "task_artifacts" ("tenant_id", "session_id", "created_at")',
    ]) {
      expect(pgCompact).toContain(ddl);
    }
    const myCompact = mysqlSql.replace(/\s+/g, " ");
    for (const ddl of [
      "CREATE UNIQUE INDEX `task_artifacts_tenant_session_operation_uq` ON `task_artifacts` (`tenant_id`, `session_id`, `operation_id`)",
      "CREATE UNIQUE INDEX `task_artifacts_tenant_session_artifact_version_uq` ON `task_artifacts` (`tenant_id`, `session_id`, `artifact_id`, `version`)",
      "CREATE UNIQUE INDEX `task_artifacts_tenant_artifact_edit_operation_uq` ON `task_artifacts` (`tenant_id`, `artifact_id`, `edit_operation_id`)",
      "CREATE UNIQUE INDEX `task_artifact_operations_tenant_artifact_operation_uq` ON `task_artifact_operations` (`tenant_id`, `artifact_id`, `operation_id`)",
      "CREATE INDEX `task_artifacts_tenant_session_created_idx` ON `task_artifacts` (`tenant_id`, `session_id`, `created_at`)",
    ]) {
      expect(myCompact).toContain(ddl);
    }
    for (const [sql, dialect] of [
      [pgSql, "pg"],
      [mysqlSql, "mysql"],
    ] as const) {
      expect(
        parseSqlForeignKeys(sqlTableBlock(sql, "task_artifacts", dialect), dialect),
        `${dialect} task_artifacts fks`,
      ).toEqual(EXPECTED_VERSION_FKS);
      expect(
        parseSqlForeignKeys(sqlTableBlock(sql, "task_artifact_operations", dialect), dialect),
        `${dialect} task_artifact_operations fks`,
      ).toEqual(EXPECTED_OPERATION_FKS);
    }

    const statements = mysqlSql.match(/CREATE (TABLE|UNIQUE INDEX|INDEX)/g) ?? [];
    const breakpoints = mysqlSql.split("--> statement-breakpoint").length - 1;
    expect(breakpoints).toBe(statements.length - 1);
  });

  it("rejects a single mutated foreign key target in memory (assertion sensitivity)", () => {
    const pgSql = readFileSync(join(packageRoot, "drizzle/0082_task_artifact_versions.sql"), "utf8");
    expect(parseSqlForeignKeys(sqlTableBlock(pgSql, "task_artifacts", "pg"), "pg")).toEqual(
      EXPECTED_VERSION_FKS,
    );
    const mutated = pgSql.replace(
      '"enterprise_chat_attachments"("id")',
      '"ma_sessions"("id")',
    );
    expect(mutated).not.toBe(pgSql);
    expect(parseSqlForeignKeys(sqlTableBlock(mutated, "task_artifacts", "pg"), "pg")).not.toEqual(
      EXPECTED_VERSION_FKS,
    );
  });
});

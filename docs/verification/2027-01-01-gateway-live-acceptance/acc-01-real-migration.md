# ACC-01 真实库迁移与契约套件验证记录

- 日期时刻：2027-01-01 09:40:49 +0800 开始，验证命令于 09:42:57 +0800 前后完成
- 工作区：`/Users/damon/myWork/agx-acc1-migrate`
- 分支：`feat/acc01-real-migration`
- 提交号：`58c03208c83cec9fce50d7df1445e2a683074b68`
- 子规划：`.cursor/plans/2027-01-01-acc-01-real-migration.plan.md`

## 1. 环境

| 项 | 实测值 |
| --- | --- |
| 主机 | darwin 24.6.0 |
| Node | v25.8.0（CI 工作流写 Node 20；本机无 Node 20，按实测版本执行） |
| pnpm | 10.33.2（CI 工作流写 9.12.0；本机按实测版本执行） |
| Docker Engine | 28.4.0 |
| PostgreSQL 镜像 | `postgres:16`，Id `sha256:1f0a7ec61eae4d7253841c565818342b6b7c181f3336b66f4cf77de0bf52e0a7`，Digest `postgres@sha256:8c56a5f8982cf54400049fdfa1887ac6c3894f9a3c2e1c96646a69a7b9751084`。本机原先没有该 tag，本轮只拉取了这一枚指定镜像 |
| MySQL 镜像 | `mysql:8.0.36`，Id `sha256:8aca36d040eba3cfafcd3b6cec800214e89f3789921bdcb3b967e8844145c27f`，Digest `mysql@sha256:a532724022429812ec797c285c1b540a644c15e248579c6bfdf12a8fbaab4964`。本机已有，未重复拉取 |
| PG 容器 | 名 `agw-acc-pg`，宿主端口 15432，库 `agenticx`，用户 `postgres` |
| MySQL 容器 | 名 `agw-acc-mysql`，宿主端口 13306，库 `agenticx`，用户 `agenticx` |
| PG URL | `postgresql://postgres:postgres@127.0.0.1:15432/agenticx` |
| MySQL URL | `mysql://agenticx:agenticx@127.0.0.1:13306/agenticx` |
| 磁盘 | 验证开始时 `/` 可用约 12Gi |

未改默认开关。未触碰其它验收包容器。

## 2. 逐条命令与退出码

下列退出码均来自本轮真实运行。日志副本在本机 `/tmp/acc01-logs/`。

| 编号 | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| S0 | 环境核对：`git rev-parse HEAD`、镜像 inspect、端口检查 | 0 | 通过。15432/13306 空闲 |
| S0b | `docker pull postgres:16` | 0 | 通过。仅补齐缺失的指定 tag |
| S1 | `docker run` 启动 `agw-acc-pg` 与 `agw-acc-mysql` | 0 | 通过 |
| S2 | `pg_isready` 与 `mysqladmin ping` | 0 | 通过。打印 `READY` |
| S3 | `pnpm install --no-frozen-lockfile`（`enterprise/`） | 0 | 通过。`Packages: +775`，`Done in 24.1s` |
| S4a | `pnpm db:compat:test` | 0 | 通过。2 files / 15 tests |
| S4b | `pnpm --filter @agenticx/db-schema test` | 0 | 通过。8 files / 50 tests |
| S4c | `pnpm db:portability:test` | 0 | 通过。1 file / 11 tests |
| S5a | PG `pnpm --filter @agenticx/db-schema db:migrate` | 0 | 通过。`[db:migrate] dialect=postgresql`，`migrations applied successfully` |
| S5b | PG `pnpm --filter @agenticx/db-schema db:seed` | 0 | 通过。`Seed complete: default tenant + admin + super_admin.` |
| S5c | `SELECT COUNT(*) FROM drizzle.__drizzle_migrations` | 0 | 通过。计数 102 |
| S6 | PG `bash scripts/ci/run-db-contract-suite.sh` | 0 | 通过。`[ci] dialect=postgresql`，iam-core 231 passed / 29 skipped，portability 11 passed，`[ci] ok` |
| S7 | PG IAM 真实库 vitest 三文件 | 0 | 通过。20 passed / 9 skipped（MySQL 用例因未设 `SSO_TEST_MYSQL_URL` 跳过，符合本步只跑 PG） |
| S8 | PG 真实 SQL 断言脚本 | 0 | 通过。见第 3 节 |
| S9 | MySQL `ALTER USER ... mysql_native_password` | 0 | 通过。`[{"user":"agenticx","host":"%","plugin":"mysql_native_password"}]` |
| S10a | MySQL `db:migrate` | 0 | 通过。`[db:migrate] dialect=mysql`，`migrations applied successfully` |
| S10b | MySQL `db:seed` | 0 | 通过。`Seed complete (mysql): default tenant + admin + super_admin.` |
| S10c | `SELECT COUNT(*) FROM __drizzle_migrations` | 0 | 通过。计数 77 |
| S11a | MySQL `bash scripts/ci/run-db-contract-suite.sh` | 0 | 通过。`[ci] dialect=mysql`，iam-core 231 passed / 29 skipped，`[ci] ok` |
| S11b | MySQL IAM 真实库 vitest 三文件 | 0 | 通过。20 passed / 9 skipped（PG SSO 用例因未设 `SSO_TEST_POSTGRES_URL` 跳过） |
| S12 | MySQL 真实 SQL 断言脚本 | 0 | 通过。见第 3 节 |
| CI-IAM-unit | `env -u DATABASE_DIALECT -u DATABASE_URL pnpm --filter @agenticx/iam-core test` | 0 | 通过。35 passed / 3 skipped files，231 passed / 29 skipped tests |
| CI-auth-portal | 工作流列出的 12 个 auth/portal 回归文件 | 0 | 通过。12 files / 99 tests |

契约项对照：

| 契约项 | 判定 | 证据 |
| --- | --- | --- |
| C-01 容器名与端口 | 通过 | `agw-acc-pg` 映射 `0.0.0.0:15432->5432`；`agw-acc-mysql` 映射 `0.0.0.0:13306->3306` |
| C-02 证据格式 | 通过 | 本文件含环境、命令、退出码、SQL 摘要、通过/失败、清理结果 |
| C-03 缺陷边界 | 通过 | 本轮未发现需修复缺陷，无代码改动 |
| PG 空库迁移到 0102 | 通过 | journal 计数 102 |
| MySQL 空库迁移到 0076 | 通过 | journal 计数 77 |
| 新增表可读写 | 通过 | 第 3 节 SQL |
| `gateway_audit_events` 新列 | 通过 | 第 3 节 SQL |

## 3. 真实 SQL 断言摘要

不以迁移退出码代替。下列输出摘自 S8 / S12 的真实查询。

### 3.1 PostgreSQL（S8，退出码 0）

九张新表均存在：

```
enterprise_access_rules
enterprise_approval_tickets
enterprise_edge_nodes
enterprise_edge_shares
mcp_toolset_items
mcp_toolsets
mcp_user_oauth_clients
mcp_user_oauth_grants
mcp_user_oauth_states
(9 rows)
```

`gateway_audit_events` 六列均存在：`call_id`、`decision_version`、`key_id`、`parent_call_id`、`rule_version`、`task_id`。

`enterprise_access_rules.effect` 长度为 32；`allow_self_approve` 列存在。

读写读回：

| 对象 | 写入键 | 读回 |
| --- | --- | --- |
| `enterprise_access_rules` | `01JACC01000000000000000001` | `require_approval` / `allow_self_approve=f`，随后 DELETE 1 |
| `mcp_toolsets` | `01JACC01000000000000000011` | `acc01-set` |
| `mcp_toolset_items` | `01JACC01000000000000000012` | `echo` |
| `enterprise_approval_tickets` | `01JACC01000000000000000013` | `pending` |
| `enterprise_edge_nodes` | `01JACC01000000000000000014` | `dev-acc01` |
| `enterprise_edge_shares` | `01JACC01000000000000000015` | `hosted-acc01` |
| `mcp_user_oauth_clients` | `01JACC01000000000000000016` | `client-acc01` |
| `mcp_user_oauth_grants` | `01JACC01000000000000000017` | `active` |
| `mcp_user_oauth_states` | 64 个 `a` 的 state_hash | 原值读回 |
| `gateway_audit_events` | `01JACC01000000000000000018` | `task-acc01` / `call-acc01` / `parent-acc01` / `rv1` / `dv1` / `key-acc01` |

断言行随后全部 DELETE，退出码 0。种子后 `tenants` 计数为 1。

### 3.2 MySQL（S12，退出码 0）

九张新表均存在，列名与上表相同。六列均存在。`effect_len=32`，`allow_self_approve` 存在。

读写读回与 PG 相同键值；`allow_self_approve` 读回为 `0`。种子后 `tenants` 计数为 1。

## 4. 缺陷与修复

未发现需修复缺陷。无修复提交。未改 `enterprise/packages/db-schema/**` 与 `enterprise/scripts/**`。

历史迁移（PG 0092 及以前、MySQL 0066 及以前）在本轮空库全量迁移中一并成功执行，没有单独失败项需要按 C-03 只记录不修。

## 5. 未跑项

无。本包任务列出的步骤以及工作流中的 IAM 真实库回归、IAM 单测、scoped auth/portal 回归均已实跑。

说明：IAM 真实库步骤在单一方言下会 skip 另一方言的 SSO 用例，这是测试文件自身的 `skipIf`，不是未跑。双方言各自跑过一轮后，PG 与 MySQL 用例都实际执行并通过。

## 6. 容器清理

时间：2027-01-01 09:43:25 +0800

```bash
docker rm -f agw-acc-pg agw-acc-mysql
```

- 退出码：0
- 删除结果：`agw-acc-pg`、`agw-acc-mysql` 已从 `docker ps -a` 消失
- 镜像保留：`postgres:16`（`sha256:1f0a7ec61eae4d7253841c565818342b6b7c181f3336b66f4cf77de0bf52e0a7`）与 `mysql:8.0.36`（`sha256:8aca36d040eba3cfafcd3b6cec800214e89f3789921bdcb3b967e8844145c27f`）inspect 退出码均为 0
- 未删除用户原有容器（如 `agenticx-postgres-dev`、`agenticx-mysql-dev`、`finnews_*`）
- 未删除其它验收包容器（清理后仍可见 `agw-acc-pg3`）

## 7. ACC-01 结论

ACC-01 结论：通过。真实 PostgreSQL 16 与 MySQL 8.0.36 空库迁移、种子、契约套件、IAM 真实库回归，以及新增表/列的 SQL 读写断言全部通过。

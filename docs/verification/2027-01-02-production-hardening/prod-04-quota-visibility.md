# PROD-04 额度周期重置、用量独立权限与 JWT 可见性验证记录

- 日期时刻：2027-01-01 15:11–15:15 +0800
- 工作区：`/Users/damon/myWork/agx-prod4-gateway`
- 分支：`feat/prod04-quota-visibility`
- 基线提交：`a53dd8f03`
- 子规划：`.cursor/plans/2027-01-01-prod-04-quota-visibility.plan.md`

## 1. 环境

| 项 | 实测值 |
| --- | --- |
| 主机 | darwin 24.6.0 |
| PostgreSQL 镜像 | 本机已有 `postgres:16`，Id `1f0a7ec61eae`，未重新拉取 |
| PG 容器 | 名 `agw-prod-pg4`，宿主端口 15644，库 `agenticx`，用户 `postgres` |
| PG URL | `postgresql://postgres:postgres@127.0.0.1:15644/agenticx` |
| 网关进程 | `127.0.0.1:18088` |
| 可见性快照夹具 | `127.0.0.1:18084` |
| 数据库账本开关 | `GATEWAY_QUOTA_POOL=on`，`GATEWAY_QUOTA_POOL_BACKEND=pg`，`GATEWAY_BUDGET_BACKEND=database` |
| JWT 可见性开关 | 先 `GATEWAY_JWT_MODEL_VISIBILITY_MODE=observe`，再改为 `enforce` |
| 用量权限开关 | `GATEWAY_USAGE_SCOPE_MODE=observe`（缺省，未改为强制） |

未触碰其它验收包容器。验证结束后已删除 `agw-prod-pg4`。

## 2. 自动化命令与退出码

| 编号 | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| G1 | `go test ./internal/quota/ ./internal/modelaccess/ ./internal/modelvisibility/ ./internal/server/ ./internal/configstatus/` | 0 | 通过。真实库用例在未设置测试库 URL 时跳过 |
| G2 | `go vet ./internal/quota/ ./internal/modelaccess/ ./internal/modelvisibility/ ./internal/server/ ./internal/configstatus/` | 0 | 通过 |
| G3 | 设置测试库 URL 后 `go test ./internal/quota/ -run 'TestResetTenantPoolDatabaseLedger\|TestResetDuringDatabaseReservationDoesNotSkew' -v` | 0 | 两项均 PASS |
| A1 | admin-console 相关 vitest 五文件 | 0 | 5 files / 22 tests |
| A2 | `pnpm typecheck`（admin-console） | 2 | 仍为基线 8 条，无本包新增错误。逐项见第 5 节 |
| I1 | `pnpm --filter @agenticx/iam-core test` | 0 | 35 files passed / 3 skipped，231 tests passed / 29 skipped |

完成判定命令退出码 0。

## 3. 真实 PG：造用量 → 重置 → 回零 → 审计

自动化（G3）：

- `TestResetTenantPoolDatabaseLedger`：租户池写入 40，重置后 `used_total=0`，ledger 保留旧行并新增 `reset`。
- `TestResetDuringDatabaseReservationDoesNotSkew`：预留 60，重置，再预留 60 允许，结算第一笔 actual=40 后计数仍为 60。

进程级（网关连同一 PG）：

1. 插入 `tenant-live / tenant / tenant-live / 2027-01`，`used_total=40`。
2. 观察模式下一笔 JWT 调用把池用量加到 53。
3. `POST /internal/quota/reset`，主体 `tenant/tenant-live`，操作人 `admin-live`，HTTP 200。
4. 再查 `used_total=0`。
5. ledger 含 `reserve 1`、`settle 12`、`reset -53`。
6. 审计文件出现 `event_type=quota_period_reset`，`user_id=admin-live`，`attempts.before.monthly_tokens=53`。

## 4. 网关进程级 JWT 可见性

快照夹具在加载成功后，`GET /internal/config-status` 中 `model_visibility` 的 `version=live-1`，`lastError` 为空。用户 `U1` 有效模型仅为 `acme/visible`。

| 模式 | 请求 | HTTP | 结果 |
| --- | --- | --- | --- |
| `observe` | `GET /v1/models` | 200 | 只返回 `acme/visible`，不含 `acme/hidden` |
| `observe` | `POST /v1/chat/completions` model=`acme/hidden` | 200 | 调用放行（开发 mock 回复） |
| `enforce` | `POST /v1/chat/completions` model=`acme/hidden` | 403 | `message=model not allowed` |
| `enforce` | `POST /v1/chat/completions` model=`acme/visible` | 200 | 可见模型放行 |

缺省仍为观察，本记录只证明开关可切到强制。未把代码缺省改为 enforce。

## 5. admin-console typecheck 基线 8 条

以下 8 条在本包改动前后均存在，不是本包引入：

1. `src/app/api/admin/iam/bulk-import/__tests__/route.test.ts(77,24)` TS2532
2. `src/app/api/admin/iam/bulk-import/__tests__/route.test.ts(83,25)` TS2532
3. `src/app/api/admin/iam/bulk-import/__tests__/route.test.ts(88,24)` TS2532
4. `src/app/api/admin/users/[id]/__tests__/route.test.ts(56,22)` TS2532
5. `src/app/api/admin/users/[id]/__tests__/route.test.ts(58,12)` TS2532
6. `src/app/api/admin/users/[id]/__tests__/route.test.ts(64,24)` TS2532
7. `src/app/api/admin/users/[id]/__tests__/route.test.ts(69,12)` TS2532
8. `src/app/api/admin/users/[id]/__tests__/route.test.ts(73,12)` TS2532

本包新增测试文件 typecheck 通过。

## 6. 清理

- 网关进程与快照夹具已停止。
- `docker rm -f agw-prod-pg4` 已执行，随后 `docker ps -a --filter name=agw-prod-pg4` 无输出。
- 镜像 `postgres:16` 保留。

## 7. 偏离与遗留

- 个人月度计数两种模式都只存在 JSON 文件，没有对应 PG 表。
- MySQL 方言 SQL 已按现有 Handle 编写，本轮未起 MySQL 容器。
- 管理台重置入口与 PAT 勾选未做浏览器点选截图；接口与单测已覆盖守卫和签发。
- `role` / `model` 不是重置主体。

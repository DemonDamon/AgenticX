# PROD-01 管理台三处界面补齐验证记录

- 日期时刻：2027-01-01 15:04 +0800 开始环境准备，点选于 15:16–15:17 +0800 通过
- 工作区：`/Users/damon/myWork/agx-prod1-admin`
- 分支：`feat/prod01-admin-ui`
- 基线提交：`a53dd8f03`
- 子规划：`.cursor/plans/2027-01-01-prod-01-admin-ui.plan.md`

## 1. 环境

| 项 | 实测值 |
| --- | --- |
| 主机 | darwin 24.6.0 |
| Node | v25.8.0 |
| pnpm | 10.33.2 |
| Go | 1.26.1 |
| PostgreSQL 镜像 | `postgres:16`（本机已有） |
| PG 容器 | 名 `agw-prod-pg1`，宿主端口 15611，库 `agenticx`，用户 `postgres` |
| PG URL | `postgresql://postgres:postgres@127.0.0.1:15611/agenticx` |
| 管理台 | `http://127.0.0.1:3001` |
| 门户 | `http://127.0.0.1:3000` |
| 网关 | `http://127.0.0.1:8088/healthz` 返回 200 |
| 登录 | 开发态账号 `admin@agenticx.local`，密码来自本 worktree `enterprise/.env.local` 的开发态机制（与 `enterprise/scripts` 一致） |

未改默认产品开关。未触碰其它 worktree。未 push。

## 2. 命令与退出码

| 编号 | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| S0 | `docker run ... -p 15611:5432 --name agw-prod-pg1 postgres:16` | 0 | 容器起来，宿主 15611 可连 |
| S1 | `bash scripts/bootstrap.sh --skip-docker --db=postgresql`（DATABASE_URL 指向 15611） | 0 | migrate + seed 完成；`enterprise_external_issuers` 表已存在 |
| S2 | `bash scripts/start-dev.sh --ui=stream` | 运行中 | admin `:3001`、portal `:3000`、gateway `:8088` 就绪 |
| T1 | `cd enterprise/packages/db-schema && pnpm test` | 0 | 8 files / 51 tests |
| T2 | `cd enterprise/apps/admin-console && pnpm exec vitest run src/app/api/internal/external-issuers-snapshot src/lib/__tests__/external-issuers-validate.test.ts src/lib/__tests__/admin-platform-sections.test.ts src/components/__tests__/nav-groups-messages.test.ts` | 0 | 4 files / 8 tests |
| T3 | `cd enterprise/apps/admin-console && pnpm test` | 1 | 208 files passed，5 条失败均在 `skill-publish-version-wiring.test.ts`，错误为 `MySQL admin store cannot use postgresql`。与本次界面改动无关 |
| T4 | `cd enterprise/features/policy && pnpm exec vitest run tests/rule-classification.test.ts tests/rule-category.test.ts` | 0 | 9 tests |
| T5 | `cd enterprise/features/audit && pnpm test` | 0 | 4 files / 20 tests |
| T6 | `cd enterprise/apps/gateway && go test ./internal/identity/ ./internal/configstatus/ ./internal/server/ -count=1`（实施后、拉起 admin 前） | 0 | 三包通过 |
| T6b | 同上，但本机 admin 已在 `:3001` 监听且 shell 残留远程配额地址时 | 1 | 失败用例：`TestMAProxySSECancelsUpstreamOnClientClose`、`TestMAProxyRateLimitUserRPM`、`TestSettleInterruptedStreamUsageRecordsPartialUsageAndSettlesBudget`。日志显示请求打到 `http://127.0.0.1:3001/api/internal/quotas` 得 401。清空远程 URL 后重跑 `go test ./internal/server/ -count=1` 退出码 0 |
| T7 | `cd enterprise/apps/admin-console && pnpm typecheck` | 2 | 8 条错误，全部位于 `src/app/api/admin/iam/bulk-import/__tests__/route.test.ts` 与 `src/app/api/admin/users/[id]/__tests__/route.test.ts` 的 `TS2532 Object is possibly 'undefined'`。与任务说明中的 IAM 基线一致，本次未引入新的 typecheck 错误 |
| T8 | `node docs/verification/2027-01-02-production-hardening/prod-01-click.mjs` | 0 | 打印 `PROD-01 click-through passed` |

`features/policy` 全量 `pnpm test` 未作为本包完成条件：在未指向可用库时 `snapshot-writer.test.ts` 会连默认 `127.0.0.1:5432` 失败；本包只改了 `normalizeRulePayload`，对应单测已通过。

## 3. 三处界面操作与结果

### 3.1 信任来源

1. 登录管理台。
2. 打开 `/admin/external-issuers`。
3. 点击「新建签发方」，填写名称、签发方、JWKS 地址、受众，保持 RS256 与启用。
4. 保存后列表出现该名称，状态为「启用」，并出现「已保存」。

结果：通过。内部快照 `GET /api/internal/external-issuers-snapshot` 在内部令牌下返回 `issuers[].jwks_url` 等网关字段，不含 `enabled`/`name`。

截图：`prod-01-evidence/01-external-issuers.png`

### 3.2 审计选模决策

1. 向 `gateway_audit_events` 插入一条 v2 事件，`checksum_payload` 含 `routing_policy`（`route_rule=weight`、`filtered=["capability_tools"]`、`source=rule`、`switch_count=0` 等）。查询接口返回的 `routing_policy` 与插入一致。
2. 打开 `/ops/logs?tab=audit`，点击 `chat_call` 行，进入「选模决策」。

结果：通过。详情展示路由规则 `weight`、过滤原因 `capability_tools`、最终来源 `rule`、切换次数 `0`、候选数量 `2`、积分估计 `1200`、请求模型 `team-default`。缺字段时界面逻辑显示「—」，本次夹具字段齐全。

截图：`prod-01-evidence/02-audit-routing.png`

说明：PG 表没有独立 `routing_policy` 列；字段来自 v2 `checksum_payload`。这是查询映射补齐，不是前端编造。

### 3.3 策略密级

1. 打开 `/policy`，点击「新建规则」。
2. 选择密级「机密」，填写编码与关键词，保存草稿。
3. 列表出现新规则，适用范围一行显示「密级：机密」。

结果：通过。库中该规则 `payload` 为 `{"keywords": ["prod01-secret"], "classification": "confidential"}`。发布链路仍走既有 snapshot writer，把 `payload` 原样写入快照；网关继续读 `payload.classification`。

截图：`prod-01-evidence/03-policy-classification.png`

点选脚本同时断言三页可见正文不含 `.runtime`、`GATEWAY_`、`external-issuers.json`。

## 4. 截图索引

| 文件 | 界面 | 同轮次 |
| --- | --- | --- |
| `docs/verification/2027-01-02-production-hardening/prod-01-evidence/01-external-issuers.png` | 信任来源列表，新建条目已启用 | 是 |
| `docs/verification/2027-01-02-production-hardening/prod-01-evidence/02-audit-routing.png` | 审计详情「选模决策」 | 是 |
| `docs/verification/2027-01-02-production-hardening/prod-01-evidence/03-policy-classification.png` | 策略规则列表，草稿显示密级机密 | 是 |

点选脚本：`docs/verification/2027-01-02-production-hardening/prod-01-click.mjs`

## 5. 未做项

- 未在浏览器里再跑一遍「停用签发方后快照不再包含该行」；该行为由 store 过滤 `enabled=true` 与快照路由测试覆盖。
- 未做 MySQL 实库迁移与点选；双方言 schema/SQL/inventory 测试已跑。
- 未改网关选模求值与外部令牌校验语义。
- 未给 `gateway_audit_events` 增加 `routing_policy` 列，也未改 `pg_writer.go`。
- 未把 JWT 可见性、用量独立权限、额度重置纳入本包。
- 未宣称 admin-console 全量 vitest 全绿：5 条 MySQL 方言用例在当前 postgresql 环境下失败，与本次改动无关。
- 未宣称 admin-console typecheck 退出码为 0：仍为基线 8 条 IAM 测试文件错误。

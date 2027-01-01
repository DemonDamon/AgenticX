# ACC-01 real PostgreSQL and MySQL migration acceptance

Planned-with: grok-4.7-xhigh
Suggested-Impl-Model: grok-4.7-xhigh
Plan-Kind: sub
Parent-Plan: 2027-01-01-enterprise-gateway-live-acceptance
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/acc01-real-migration`，提交 `58c03208c83cec9fce50d7df1445e2a683074b68`，2027-01-01。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

在隔离的真实 PostgreSQL 16 与 MySQL 8.0.36 空库上，按 `.github/workflows/enterprise-db-compat.yml` 的顺序跑通安装、方言契约、迁移、种子、契约套件与 IAM 真实库回归，并用真实 SQL 断言本轮新增表和 `gateway_audit_events` 新列可读写，留下可复现验证记录。

## 2. 根因与证据

对应主规划差距 **G-01**：迁移未在真实数据库执行过。上一轮完成记录声明未跑真实库。本包只验证，不新增产品功能。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| CI 镜像钉死 `postgres:16` 与 `mysql:8.0.36` | `.github/workflows/enterprise-db-compat.yml` `matrix.include` | 23–28 |
| 步骤顺序：Install → Dialect contract + schema parity → MySQL 用户认证 → Migrate + seed → Contract suite → IAM real database regressions | 同文件 `steps` | 71–143 |
| MySQL 认证改为 `mysql_native_password`，CI 端口 3306；本包按 C-01 改连 13306 | 同文件 `Configure MySQL test user auth for mysql2` | 81–102 |
| 契约套件要求 `DATABASE_DIALECT` 与 `DATABASE_URL`，先跑 `scripts/ci/seed-db-compat-fixture.ts`，再隔离环境跑 iam-core 与 portability | `enterprise/scripts/ci/run-db-contract-suite.sh` | 1–26 |
| 迁移入口按方言选 drizzle 配置 | `enterprise/packages/db-schema/scripts/db-migrate.mjs` `resolveDialect` | 11–32 |
| 种子入口按方言分发 | `enterprise/packages/db-schema/scripts/db-seed-dispatch.mjs` `resolveDialect` | 10–30 |
| PG journal 末条 `0102_mcp_user_oauth`，共 102 条 | `enterprise/packages/db-schema/drizzle/meta/_journal.json` 与 `src/__tests__/migration-inventory.test.ts` | journal 713–717；测试 16–35 |
| MySQL journal 末条 `0076_mcp_user_oauth`，共 77 条 | `enterprise/packages/db-schema/drizzle-mysql/meta/_journal.json` | 534–542 |
| 本轮新增 PG 迁移 0093–0102；MySQL 对应 0067–0076 | `drizzle/0093_*.sql` 至 `0102_*.sql`；`drizzle-mysql/0067_*.sql` 至 `0076_*.sql` | 各文件全文 |
| 种子默认租户 id `01J00000000000000000000001` | `enterprise/packages/db-schema/scripts/db-seed.mjs` `ids.tenant` | 7–8 |
| IAM 真实库回归三份候选文件均存在 | `privilege-guard-user-writes.real-db.test.ts`、`pat-grant-boundaries.real-db.test.ts`、`sso-identity-links.db.test.ts` | 各文件头部 skipIf |

本机起草时：`mysql:8.0.36` 已在本地；`postgres:16` 本地原先没有，执行前允许只拉取这一枚缺失的指定 tag。Node 实测 `v25.8.0`、pnpm 实测 `10.33.2`，与 CI 的 Node 20 / pnpm 9.12.0 不一致，记录里写实测版本，不为此改工作流。

## 3. In scope / Out of scope

### In scope

- 在本 worktree 起草并激活本子规划。
- 用容器 `agw-acc-pg`（15432）与 `agw-acc-mysql`（13306）跑双方言空库迁移与契约。
- 用真实 SQL 断言：`enterprise_access_rules`、`mcp_toolsets`、`mcp_toolset_items`、`enterprise_approval_tickets`、`enterprise_edge_nodes`、`enterprise_edge_shares`、`mcp_user_oauth_clients`、`mcp_user_oauth_grants`、`mcp_user_oauth_states` 存在且可读写；`gateway_audit_events` 含 `task_id`、`call_id`、`parent_call_id`、`rule_version`、`decision_version`、`key_id` 且可写入读出。
- 仅当失败属于 PG `0093` 及以后、MySQL `0067` 及以后，或契约脚本时，做最小修复并补回归测试。
- 写 `docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md`。
- 验证结束后删除本次两个容器，保留镜像。

### Out of scope

- 不新增产品功能，不改已冻结的产品契约语义。
- 不改网关业务逻辑、桌面、运行器容器包。
- 不改主规划 `.cursor/plans/2027-01-01-enterprise-gateway-live-acceptance.plan.md`。
- 历史迁移（PG `0092` 及以前、MySQL `0066` 及以前）失败只记录不修（C-03）。
- 不做生产部署、容量压测、第三方 OAuth 真实服务商互通。
- 不改默认开关缺省值。
- 不碰其它 worktree，不切分支，不 push。
- CI 工作流后半段的 IAM 单测与门户回归不是本包必跑项；若时间允许可跑并记入记录，跑不了写原因。

## 4. 契约引用

### C-01 并行隔离

- 迁移包容器名 `agw-acc-pg` / `agw-acc-mysql`，端口 15432 / 13306。
- 桌面包依赖的 PG 容器名 `agw-acc-pg3`，端口 15433。
- 运行器包容器与网络名一律以 `agw-acc-runner` 为前缀，端口从 18080 起自选并写进记录。
- 归属差距：G-01、G-02、G-03。
- 回滚开关：无（验证包无产品行为）。

本包只使用 `agw-acc-pg` / `agw-acc-mysql` 与 15432 / 13306。执行前检查这两端口未被占用。不创建、不停止、不删除其它容器。

### C-02 证据格式

- 每包一份记录：`docs/verification/2027-01-01-gateway-live-acceptance/<包名>.md`，含环境版本（镜像 tag、提交号）、逐条命令、退出码、关键输出摘要、通过/失败判定、缺陷与修复提交号。
- 没有跑过的项写「未跑」并说明原因；不得把替身测试结果写成实机结论。
- 归属差距：G-01、G-02、G-03。
- 回滚开关：无。

本包记录文件固定为 `docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md`。

### C-03 缺陷修复边界

- 只修验证暴露的缺陷：最小 diff、带回归测试、单独提交并引用本子规划。
- 历史迁移文件（本轮之前已发布的迁移）只报告问题不顺手改；本轮新增迁移（0093 及以后）有错可以修正，但必须保留 journal 编号可续跑（改内容时同步更新其测试期望，不改编号）。
- 归属差距：G-01、G-02、G-03。
- 回滚开关：无。

MySQL 本轮新增迁移编号是 `0067`–`0076`，与 PG `0093`–`0102` 对应；修 MySQL 时同样不改 journal 编号。

### 关键决策与不变量

- 镜像只用 `postgres:16` 与 `mysql:8.0.36`。已有则复用，不重复拉取。缺 `postgres:16` 时只拉这一枚 tag。磁盘不足时只清理本轮产生的悬空镜像。
- 连接串：PG `postgresql://postgres:postgres@127.0.0.1:15432/agenticx`；MySQL `mysql://agenticx:agenticx@127.0.0.1:13306/agenticx`。
- 通过判定必须同时有命令退出码 0 与 SQL 查询结果，不能只看迁移退出码。
- 种子租户 id 固定 `01J00000000000000000000001`，SQL 读写断言使用该租户。

## 5. 改动清单

默认不改产品代码。下列 T-1 至 T-8 是验证步骤。只有实测失败且根因落在本轮新增迁移或契约脚本时，才执行 T-9。

### T-1 核对环境并启动隔离容器

- 位置：Docker 引擎；镜像 tag `postgres:16`、`mysql:8.0.36`。
- 改之前：无本包容器。
- 改之后：两容器健康。命令见第 7 节步骤 S0–S3。失败判据：`docker info` 非 0；指定端口已被占用；健康检查在 120 秒内未就绪。

### T-2 安装依赖并跑方言契约与单测

- 位置：`enterprise/package.json` 脚本 `db:compat:test`（第 23 行）、`db:portability:test`（第 30 行）；`enterprise/packages/db-schema/package.json` 脚本 `test`（第 8 行）。
- 改之前：worktree 无 `enterprise/node_modules`。
- 改之后：`pnpm install --no-frozen-lockfile`、`pnpm db:compat:test`、`pnpm --filter @agenticx/db-schema test`、`pnpm db:portability:test` 退出码均为 0。失败判据：任一命令非 0。

### T-3 PostgreSQL 空库迁移、种子、契约套件与 IAM 真实库回归

- 位置：`db-migrate.mjs`、`db-seed-dispatch.mjs`、`run-db-contract-suite.sh`；IAM 三份真实库测试。
- 改之前：空库 `agenticx`。
- 改之后：迁移日志含 `[db:migrate] dialect=postgresql`；种子退出 0；契约套件打印 `[ci] ok`；IAM 真实库 vitest 退出 0。失败判据：任一命令非 0，或迁移 journal 未应用到 `0102_mcp_user_oauth`。

### T-4 PostgreSQL 真实 SQL 断言新增对象可读写

- 位置：容器 `agw-acc-pg` 内 `psql`。完整 SQL 见第 7 节 S8。
- 改之前：仅迁移退出码。
- 改之后：九张新表 `SELECT` 成功；插入后读回再删除成功；`gateway_audit_events` 六列存在且插入读回成功。失败判据：缺表、缺列、INSERT/SELECT 报错、读回值不匹配。

### T-5 MySQL 用户认证、空库迁移、种子、契约套件与 IAM 真实库回归

- 位置：CI 同款 `ALTER USER 'agenticx'@'%' IDENTIFIED WITH mysql_native_password BY 'agenticx'`，连接 `127.0.0.1:13306`。
- 改之前：MySQL 容器刚起来，用户可能仍是 caching_sha2_password。
- 改之后：认证 SQL 成功；`[db:migrate] dialect=mysql`；种子与契约套件退出 0；IAM 真实库 vitest 退出 0。失败判据：认证失败、`ER_NOT_SUPPORTED_AUTH_MODE`、迁移或套件非 0。

### T-6 MySQL 真实 SQL 断言新增对象可读写

- 位置：容器 `agw-acc-mysql` 内 `mysql` 客户端。完整 SQL 见第 7 节 S12。
- 改之前：仅迁移退出码。
- 改之后：与 T-4 相同的表、列、读写断言在 MySQL 成立。失败判据：与 T-4 相同。

### T-7 写验证记录

- 位置：新建 `docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md`。
- 改之前：该路径不存在。
- 改之后：记录含日期时刻、提交号、镜像 tag 与 digest、逐条命令与退出码、关键输出摘要、每项通过/失败/未跑、缺陷与修复提交号、容器清理结果。失败判据：缺任一必填字段，或把未跑项写成通过。

### T-8 删除本次容器并保留镜像

- 位置：`docker rm -f agw-acc-pg agw-acc-mysql`。
- 改之前：两容器在跑或已退出。
- 改之后：`docker ps -a` 不再出现这两个名字；`docker images postgres:16` 与 `mysql:8.0.36` 仍在。失败判据：容器仍在，或误删用户原有容器。

### T-9 本轮迁移或契约脚本缺陷的最小修复

- 位置：仅 `enterprise/packages/db-schema/**` 或确需时的 `enterprise/scripts/**`。
- 改之前：以实测失败日志与 SQL 报错为锚点，不预先改文件。
- 改之后：最小 diff + 回归测试；journal 编号不变。历史迁移失败则本任务不改代码，只在记录中写「历史迁移问题，按 C-03 不修」。

## 6. FR / NFR / AC

- **FR-1**：WHEN 使用 `postgres:16` 与 `mysql:8.0.36` 启动 `agw-acc-pg:15432` 与 `agw-acc-mysql:13306`，THEN 两库在 120 秒内通过健康检查且本机可连。
  - AC-1.1 [normal]：`docker exec agw-acc-pg pg_isready -U postgres -d agenticx` 与 `docker exec agw-acc-mysql mysqladmin ping -h 127.0.0.1 -uroot -proot` 均成功，记录文件写明容器名与端口。
- **FR-2**：WHEN 在 `enterprise/` 执行依赖安装与 `db:compat:test`、db-schema 单测、`db:portability:test`，THEN 四条命令退出码均为 0。
  - AC-2.1 [normal]：`pnpm install --no-frozen-lockfile` 退出 0，且随后三条测试命令退出 0。
- **FR-3**：WHEN 对空 PostgreSQL 库设置 `DATABASE_DIALECT=postgresql` 与对应 `DATABASE_URL` 后执行 `db:migrate`、`db:seed`、`run-db-contract-suite.sh`，THEN 三条命令退出 0，迁移日志含 `dialect=postgresql`，套件打印 `[ci] ok`。
  - AC-3.1 [normal]：上述三条命令退出 0，且 `drizzle.__drizzle_migrations` 行数等于 102。
- **FR-4**：WHEN PostgreSQL 迁移完成后执行第 7 节 S8 的 SQL，THEN 九张新表存在，插入读回删除成功，`gateway_audit_events` 六列存在且插入读回成功。
  - AC-4.1 [normal]：S8 查询退出 0，记录中粘贴关键 SELECT 结果，断言表名、列名与读回值。
- **FR-5**：WHEN 将 MySQL 用户改为 `mysql_native_password` 后对空库执行迁移、种子与契约套件，THEN 认证与后续命令退出 0，迁移日志含 `dialect=mysql`。
  - AC-5.1 [normal]：ALTER USER 成功，migrate/seed/suite 退出 0，`__drizzle_migrations` 行数等于 77。
- **FR-6**：WHEN MySQL 迁移完成后执行第 7 节 S12 的 SQL，THEN 与 FR-4 相同的表、列、读写断言成立。
  - AC-6.1 [normal]：S12 查询退出 0，记录中粘贴关键 SELECT 结果。
- **FR-7**：WHEN 设置对应方言的 `IAM_PRIVILEGE_TEST_DATABASE_URL` 以及 `SSO_TEST_POSTGRES_URL` 或 `SSO_TEST_MYSQL_URL` 后运行三份 IAM 真实库测试，THEN vitest 退出 0；若文件缺失或环境无法启动则记未跑及原因。
  - AC-7.1 [pg]：PostgreSQL 方言下三份 IAM 真实库 vitest 退出 0，或记录未跑原因且不宣称通过。
  - AC-7.2 [mysql]：MySQL 方言下三份 IAM 真实库 vitest 退出 0，或记录未跑原因且不宣称通过。
- **FR-8**：WHEN 验证结束，THEN 记录文件符合 C-02，本次两容器已删除，指定镜像仍保留。
  - AC-8.1 [record]：记录文件存在且含环境、命令、退出码、SQL 摘要。
  - AC-8.2 [cleanup]：`docker ps -a` 无 `agw-acc-pg` 与 `agw-acc-mysql`，且 `postgres:16` 与 `mysql:8.0.36` 镜像仍在。
- **FR-9**：WHEN 某步失败，THEN 先定位根因；仅本轮新增迁移或契约脚本问题做最小修复并补回归测试；历史迁移问题只记录。
  - AC-9.1 [normal]：无本轮缺陷则记录「未发现需修复缺陷」；有修复则记录提交号与回归命令退出 0；历史问题记录文件路径与报错且无对应代码改动。
- **NFR-1**：验证过程不占用 15433 与 18080 段端口，不停止用户已有容器，不拉取 `postgres:16` 与 `mysql:8.0.36` 以外的新基础镜像。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | normal | REQ | T-1 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md | 记录含 agw-acc-pg/15432 与 agw-acc-mysql/13306 健康检查成功 |
| AC-2.1 | normal | REQ | T-2 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md | 安装与三条测试命令退出码均为 0 |
| AC-3.1 | normal | REQ | T-3 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md | PG migrate/seed/suite 退出 0 且迁移表 102 行 |
| AC-4.1 | normal | REQ | T-4 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md | PG SQL 列出九表六列且读写读回匹配 |
| AC-5.1 | normal | REQ | T-5 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md | MySQL 认证与 migrate/seed/suite 退出 0 且迁移表 77 行 |
| AC-6.1 | normal | REQ | T-6 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md | MySQL SQL 列出九表六列且读写读回匹配 |
| AC-7.1 | pg | REQ | T-3 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md | PostgreSQL IAM 真实库 vitest 通过或写明未跑原因 |
| AC-7.2 | mysql | REQ | T-5 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md | MySQL IAM 真实库 vitest 通过或写明未跑原因 |
| AC-8.1 | record | REQ | T-7 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md | 记录含环境、逐条命令、退出码与 SQL 摘要 |
| AC-8.2 | cleanup | REQ | T-8 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md | 两容器已删除且指定镜像仍保留 |
| AC-9.1 | normal | REQ | T-9 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md | 无缺陷则写未发现；有修复则写提交号；历史问题只记录 |

## 7. 测试命令

工作目录一律先 `cd /Users/damon/myWork/agx-acc1-migrate`。每条命令后立刻 `echo EXIT:$?`。超时：健康检查最多 120 秒；`pnpm install` 最多 15 分钟；单条测试或迁移最多 10 分钟。超时视为失败。

### S0 环境核对

```bash
date '+%Y-%m-%d %H:%M:%S %z'
git rev-parse HEAD
git branch --show-current
node -v
pnpm -v
docker info >/dev/null
docker image inspect postgres:16 --format '{{.RepoTags}} {{.Id}} {{.RepoDigests}}'
docker image inspect mysql:8.0.36 --format '{{.RepoTags}} {{.Id}} {{.RepoDigests}}'
lsof -nP -iTCP:15432 -sTCP:LISTEN || true
lsof -nP -iTCP:13306 -sTCP:LISTEN || true
df -h /
```

期望：当前分支 `feat/acc01-real-migration`；两镜像 inspect 退出 0；15432 与 13306 无监听。失败：Docker 不可用；端口被占用（停止并记录，不改其它容器）；镜像缺失且拉取失败。

若 `postgres:16` 不存在：

```bash
docker pull postgres:16
```

禁止拉取其它基础镜像。`mysql:8.0.36` 已存在则不要 `docker pull mysql:8.0.36`。

### S1 启动容器

```bash
docker rm -f agw-acc-pg agw-acc-mysql >/dev/null 2>&1 || true
docker run -d --name agw-acc-pg \
  -e POSTGRES_USER=postgres \
  -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=agenticx \
  -p 15432:5432 \
  postgres:16
docker run -d --name agw-acc-mysql \
  -e MYSQL_ROOT_PASSWORD=root \
  -e MYSQL_DATABASE=agenticx \
  -e MYSQL_USER=agenticx \
  -e MYSQL_PASSWORD=agenticx \
  -p 13306:3306 \
  mysql:8.0.36
```

期望：两条 `docker run` 打印容器 id，退出 0。失败：名字冲突且不是本包残留、端口绑定失败、镜像不存在。

### S2 等待健康

```bash
for i in $(seq 1 60); do
  if docker exec agw-acc-pg pg_isready -U postgres -d agenticx >/dev/null 2>&1 \
     && docker exec agw-acc-mysql mysqladmin ping -h 127.0.0.1 -uroot -proot --silent >/dev/null 2>&1; then
    echo READY
    break
  fi
  sleep 2
done
docker exec agw-acc-pg pg_isready -U postgres -d agenticx
docker exec agw-acc-mysql mysqladmin ping -h 127.0.0.1 -uroot -proot
```

期望：打印 `READY`，两条探测退出 0。失败：循环结束仍无 `READY`。

### S3 安装依赖

```bash
cd /Users/damon/myWork/agx-acc1-migrate/enterprise
pnpm install --no-frozen-lockfile
```

期望：退出 0。失败：网络或引擎不满足导致非 0。

### S4 方言契约与单测

```bash
cd /Users/damon/myWork/agx-acc1-migrate/enterprise
pnpm db:compat:test
pnpm --filter @agenticx/db-schema test
pnpm db:portability:test
```

期望：三条均退出 0。`db:compat:test` 含 `migration-inventory.test.ts`，断言 PG journal 102 条且末 10 条为 0093–0102。失败：任一非 0。

### S5 PostgreSQL 迁移与种子

```bash
cd /Users/damon/myWork/agx-acc1-migrate/enterprise
export DATABASE_DIALECT=postgresql
export DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:15432/agenticx'
pnpm --filter @agenticx/db-schema db:migrate
pnpm --filter @agenticx/db-schema db:seed
docker exec agw-acc-pg psql -U postgres -d agenticx -c "SELECT COUNT(*) AS n FROM drizzle.__drizzle_migrations;"
```

期望：migrate 打印 `[db:migrate] dialect=postgresql config=drizzle.pg.config.ts` 且退出 0；seed 打印 `[db:seed] dialect=postgresql` 且退出 0；计数为 102。失败：非 0，或计数不是 102。

### S6 PostgreSQL 契约套件

```bash
cd /Users/damon/myWork/agx-acc1-migrate/enterprise
export DATABASE_DIALECT=postgresql
export DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:15432/agenticx'
bash scripts/ci/run-db-contract-suite.sh
```

期望：打印 `[ci] dialect=postgresql` 与 `[ci] ok`，退出 0。失败：非 0。

### S7 PostgreSQL IAM 真实库回归

```bash
cd /Users/damon/myWork/agx-acc1-migrate/enterprise
export DATABASE_DIALECT=postgresql
export DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:15432/agenticx'
export IAM_PRIVILEGE_TEST_DATABASE_URL="$DATABASE_URL"
export SSO_TEST_POSTGRES_URL="$DATABASE_URL"
unset SSO_TEST_MYSQL_URL
pnpm exec vitest run --reporter=verbose \
  packages/iam-core/src/repos/__tests__/privilege-guard-user-writes.real-db.test.ts \
  packages/iam-core/src/repos/__tests__/pat-grant-boundaries.real-db.test.ts \
  packages/iam-core/src/repos/__tests__/sso-identity-links.db.test.ts
```

期望：退出 0，且用例不是全部 skip。失败：非 0。若 vitest 无法启动，记未跑及原因。

### S8 PostgreSQL 真实 SQL 断言

```bash
docker exec -i agw-acc-pg psql -U postgres -d agenticx -v ON_ERROR_STOP=1 <<'SQL'
SELECT tablename FROM pg_tables
 WHERE schemaname='public'
   AND tablename IN (
     'enterprise_access_rules','mcp_toolsets','mcp_toolset_items',
     'enterprise_approval_tickets','enterprise_edge_nodes','enterprise_edge_shares',
     'mcp_user_oauth_clients','mcp_user_oauth_grants','mcp_user_oauth_states'
   )
 ORDER BY 1;

SELECT column_name FROM information_schema.columns
 WHERE table_schema='public' AND table_name='gateway_audit_events'
   AND column_name IN ('task_id','call_id','parent_call_id','rule_version','decision_version','key_id')
 ORDER BY 1;

SELECT character_maximum_length AS effect_len
  FROM information_schema.columns
 WHERE table_name='enterprise_access_rules' AND column_name='effect';

SELECT column_name FROM information_schema.columns
 WHERE table_name='enterprise_access_rules' AND column_name='allow_self_approve';

INSERT INTO enterprise_access_rules (
  id, tenant_id, name, template, subject_kind, subject_value, resource_type, resource_value, effect
) VALUES (
  '01JACC01000000000000000001','01J00000000000000000000001','acc01-rule','custom','user','u1','model','m1','require_approval'
);
SELECT id, effect, allow_self_approve FROM enterprise_access_rules WHERE id='01JACC01000000000000000001';
DELETE FROM enterprise_access_rules WHERE id='01JACC01000000000000000001';

INSERT INTO mcp_servers (id, tenant_id, name, backend_type)
VALUES ('01JACC01000000000000000010','01J00000000000000000000001','acc01-mcp','stdio');

INSERT INTO mcp_toolsets (id, tenant_id, name, return_tags, required_scopes, rate_limit)
VALUES ('01JACC01000000000000000011','01J00000000000000000000001','acc01-set','[]'::jsonb,'[]'::jsonb,'{}'::jsonb);
SELECT id, name FROM mcp_toolsets WHERE id='01JACC01000000000000000011';

INSERT INTO mcp_toolset_items (
  id, toolset_id, tenant_id, source_server_id, source_server_name, source_tool_name, public_name, source_fingerprint
) VALUES (
  '01JACC01000000000000000012','01JACC01000000000000000011','01J00000000000000000000001',
  '01JACC01000000000000000010','acc01-mcp','echo','echo','fp-acc01'
);
SELECT id, public_name FROM mcp_toolset_items WHERE id='01JACC01000000000000000012';

INSERT INTO enterprise_approval_tickets (
  id, tenant_id, kind, requester_id, resource_type, resource_value, params_sha256, rule_id, expires_at
) VALUES (
  '01JACC01000000000000000013','01J00000000000000000000001','tool','01J00000000000000000000004',
  'mcp','echo','0','01JACC01000000000000000001', now() + interval '1 hour'
);
SELECT id, status FROM enterprise_approval_tickets WHERE id='01JACC01000000000000000013';

INSERT INTO enterprise_edge_nodes (
  id, tenant_id, user_id, device_id, display_name, last_seen_at
) VALUES (
  '01JACC01000000000000000014','01J00000000000000000000001','01J00000000000000000000004',
  'dev-acc01','ACC01 Node', now()
);
SELECT id, device_id FROM enterprise_edge_nodes WHERE id='01JACC01000000000000000014';

INSERT INTO enterprise_edge_shares (
  id, tenant_id, node_id, owner_user_id, hosted_name, local_name, expires_at
) VALUES (
  '01JACC01000000000000000015','01J00000000000000000000001','01JACC01000000000000000014',
  '01J00000000000000000000004','hosted-acc01','local-acc01', now() + interval '1 hour'
);
SELECT id, hosted_name FROM enterprise_edge_shares WHERE id='01JACC01000000000000000015';

INSERT INTO mcp_user_oauth_clients (
  id, tenant_id, server_id, authorization_endpoint, token_endpoint, client_id
) VALUES (
  '01JACC01000000000000000016','01J00000000000000000000001','01JACC01000000000000000010',
  'https://auth.example.test/authorize','https://auth.example.test/token','client-acc01'
);
SELECT id, client_id FROM mcp_user_oauth_clients WHERE id='01JACC01000000000000000016';

INSERT INTO mcp_user_oauth_grants (
  id, tenant_id, user_id, server_id, token_cipher
) VALUES (
  '01JACC01000000000000000017','01J00000000000000000000001','01J00000000000000000000004',
  '01JACC01000000000000000010','cipher-acc01'
);
SELECT id, status FROM mcp_user_oauth_grants WHERE id='01JACC01000000000000000017';

INSERT INTO mcp_user_oauth_states (
  state_hash, tenant_id, user_id, server_id, verifier_cipher, expires_at
) VALUES (
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  '01J00000000000000000000001','01J00000000000000000000004',
  '01JACC01000000000000000010','verifier-acc01', now() + interval '10 minutes'
);
SELECT state_hash FROM mcp_user_oauth_states
 WHERE state_hash='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

INSERT INTO gateway_audit_events (
  id, tenant_id, event_time, event_type, route, prev_checksum, checksum,
  task_id, call_id, parent_call_id, rule_version, decision_version, key_id
) VALUES (
  '01JACC01000000000000000018','01J00000000000000000000001', now(), 'acc01.test', 'chat',
  'prev','sum','task-acc01','call-acc01','parent-acc01','rv1','dv1','key-acc01'
);
SELECT id, task_id, call_id, parent_call_id, rule_version, decision_version, key_id
  FROM gateway_audit_events WHERE id='01JACC01000000000000000018';

DELETE FROM mcp_user_oauth_states WHERE state_hash='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
DELETE FROM mcp_user_oauth_grants WHERE id='01JACC01000000000000000017';
DELETE FROM mcp_user_oauth_clients WHERE id='01JACC01000000000000000016';
DELETE FROM enterprise_edge_shares WHERE id='01JACC01000000000000000015';
DELETE FROM enterprise_edge_nodes WHERE id='01JACC01000000000000000014';
DELETE FROM enterprise_approval_tickets WHERE id='01JACC01000000000000000013';
DELETE FROM mcp_toolset_items WHERE id='01JACC01000000000000000012';
DELETE FROM mcp_toolsets WHERE id='01JACC01000000000000000011';
DELETE FROM mcp_servers WHERE id='01JACC01000000000000000010';
DELETE FROM gateway_audit_events WHERE id='01JACC01000000000000000018';
SQL
```

期望：退出 0；九表查询返回 9 行；六列查询返回 6 行；`effect_len` 为 32；`allow_self_approve` 存在；各 INSERT 后 SELECT 读回插入值。失败：`ON_ERROR_STOP` 导致非 0，或行数/读回值不符。

### S9 MySQL 用户认证

```bash
cd /Users/damon/myWork/agx-acc1-migrate/enterprise
pnpm --filter @agenticx/db-schema exec node -e '
  import("mysql2/promise")
    .then(async ({ default: mysql }) => {
      const conn = await mysql.createConnection({
        host: "127.0.0.1",
        port: 13306,
        user: "root",
        password: "root",
        allowPublicKeyRetrieval: true,
      });
      await conn.query("ALTER USER '\''agenticx'\''@'\''%'\'' IDENTIFIED WITH mysql_native_password BY '\''agenticx'\''");
      await conn.query("FLUSH PRIVILEGES");
      const [rows] = await conn.query("SELECT user, host, plugin FROM mysql.user WHERE user='\''agenticx'\''");
      console.log(JSON.stringify(rows));
      await conn.end();
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
'
```

期望：退出 0，输出含 `mysql_native_password`。失败：非 0，或 plugin 仍是 `caching_sha2_password`。

### S10 MySQL 迁移与种子

```bash
cd /Users/damon/myWork/agx-acc1-migrate/enterprise
export DATABASE_DIALECT=mysql
export DATABASE_URL='mysql://agenticx:agenticx@127.0.0.1:13306/agenticx'
pnpm --filter @agenticx/db-schema db:migrate
pnpm --filter @agenticx/db-schema db:seed
docker exec agw-acc-mysql mysql -uagenticx -pagenticx agenticx -e "SELECT COUNT(*) AS n FROM __drizzle_migrations;"
```

期望：migrate 打印 `[db:migrate] dialect=mysql config=drizzle.mysql.config.ts` 且退出 0；seed 退出 0；计数为 77。失败：非 0，或计数不是 77。

### S11 MySQL 契约套件与 IAM 真实库回归

```bash
cd /Users/damon/myWork/agx-acc1-migrate/enterprise
export DATABASE_DIALECT=mysql
export DATABASE_URL='mysql://agenticx:agenticx@127.0.0.1:13306/agenticx'
bash scripts/ci/run-db-contract-suite.sh

export IAM_PRIVILEGE_TEST_DATABASE_URL="$DATABASE_URL"
export SSO_TEST_MYSQL_URL="$DATABASE_URL"
unset SSO_TEST_POSTGRES_URL
pnpm exec vitest run --reporter=verbose \
  packages/iam-core/src/repos/__tests__/privilege-guard-user-writes.real-db.test.ts \
  packages/iam-core/src/repos/__tests__/pat-grant-boundaries.real-db.test.ts \
  packages/iam-core/src/repos/__tests__/sso-identity-links.db.test.ts
```

期望：套件打印 `[ci] dialect=mysql` 与 `[ci] ok`；vitest 退出 0。失败：任一非 0。

### S12 MySQL 真实 SQL 断言

```bash
docker exec -i agw-acc-mysql mysql -uagenticx -pagenticx agenticx <<'SQL'
SELECT table_name FROM information_schema.tables
 WHERE table_schema='agenticx'
   AND table_name IN (
     'enterprise_access_rules','mcp_toolsets','mcp_toolset_items',
     'enterprise_approval_tickets','enterprise_edge_nodes','enterprise_edge_shares',
     'mcp_user_oauth_clients','mcp_user_oauth_grants','mcp_user_oauth_states'
   )
 ORDER BY 1;

SELECT column_name FROM information_schema.columns
 WHERE table_schema='agenticx' AND table_name='gateway_audit_events'
   AND column_name IN ('task_id','call_id','parent_call_id','rule_version','decision_version','key_id')
 ORDER BY 1;

SELECT character_maximum_length AS effect_len
  FROM information_schema.columns
 WHERE table_schema='agenticx' AND table_name='enterprise_access_rules' AND column_name='effect';

SELECT column_name FROM information_schema.columns
 WHERE table_schema='agenticx' AND table_name='enterprise_access_rules' AND column_name='allow_self_approve';

INSERT INTO enterprise_access_rules (
  id, tenant_id, name, template, subject_kind, subject_value, agent_chain, resource_type, resource_value, effect
) VALUES (
  '01JACC01000000000000000001','01J00000000000000000000001','acc01-rule','custom','user','u1', CAST('[]' AS JSON),'model','m1','require_approval'
);
SELECT id, effect, allow_self_approve FROM enterprise_access_rules WHERE id='01JACC01000000000000000001';
DELETE FROM enterprise_access_rules WHERE id='01JACC01000000000000000001';

INSERT INTO mcp_servers (id, tenant_id, name, backend_type, backend_config, required_scopes, rate_limit)
VALUES ('01JACC01000000000000000010','01J00000000000000000000001','acc01-mcp','stdio', CAST('{}' AS JSON), CAST('[]' AS JSON), CAST('{}' AS JSON));

INSERT INTO mcp_toolsets (id, tenant_id, name, return_tags, required_scopes, rate_limit)
VALUES ('01JACC01000000000000000011','01J00000000000000000000001','acc01-set', CAST('[]' AS JSON), CAST('[]' AS JSON), CAST('{}' AS JSON));
SELECT id, name FROM mcp_toolsets WHERE id='01JACC01000000000000000011';

INSERT INTO mcp_toolset_items (
  id, toolset_id, tenant_id, source_server_id, source_server_name, source_tool_name, public_name, input_schema, tags, source_fingerprint
) VALUES (
  '01JACC01000000000000000012','01JACC01000000000000000011','01J00000000000000000000001',
  '01JACC01000000000000000010','acc01-mcp','echo','echo', CAST('{}' AS JSON), CAST('[]' AS JSON), 'fp-acc01'
);
SELECT id, public_name FROM mcp_toolset_items WHERE id='01JACC01000000000000000012';

INSERT INTO enterprise_approval_tickets (
  id, tenant_id, kind, requester_id, agent_chain, resource_type, resource_value, params_sha256, rule_id, expires_at
) VALUES (
  '01JACC01000000000000000013','01J00000000000000000000001','tool','01J00000000000000000000004',
  CAST('[]' AS JSON),'mcp','echo','0','01JACC01000000000000000001', UTC_TIMESTAMP(6) + INTERVAL 1 HOUR
);
SELECT id, status FROM enterprise_approval_tickets WHERE id='01JACC01000000000000000013';

INSERT INTO enterprise_edge_nodes (
  id, tenant_id, user_id, device_id, display_name, last_seen_at
) VALUES (
  '01JACC01000000000000000014','01J00000000000000000000001','01J00000000000000000000004',
  'dev-acc01','ACC01 Node', UTC_TIMESTAMP(6)
);
SELECT id, device_id FROM enterprise_edge_nodes WHERE id='01JACC01000000000000000014';

INSERT INTO enterprise_edge_shares (
  id, tenant_id, node_id, owner_user_id, hosted_name, local_name, tools_json, expires_at
) VALUES (
  '01JACC01000000000000000015','01J00000000000000000000001','01JACC01000000000000000014',
  '01J00000000000000000000004','hosted-acc01','local-acc01', CAST('[]' AS JSON), UTC_TIMESTAMP(6) + INTERVAL 1 HOUR
);
SELECT id, hosted_name FROM enterprise_edge_shares WHERE id='01JACC01000000000000000015';

INSERT INTO mcp_user_oauth_clients (
  id, tenant_id, server_id, authorization_endpoint, token_endpoint, client_id
) VALUES (
  '01JACC01000000000000000016','01J00000000000000000000001','01JACC01000000000000000010',
  'https://auth.example.test/authorize','https://auth.example.test/token','client-acc01'
);
SELECT id, client_id FROM mcp_user_oauth_clients WHERE id='01JACC01000000000000000016';

INSERT INTO mcp_user_oauth_grants (
  id, tenant_id, user_id, server_id, token_cipher
) VALUES (
  '01JACC01000000000000000017','01J00000000000000000000001','01J00000000000000000000004',
  '01JACC01000000000000000010','cipher-acc01'
);
SELECT id, status FROM mcp_user_oauth_grants WHERE id='01JACC01000000000000000017';

INSERT INTO mcp_user_oauth_states (
  state_hash, tenant_id, user_id, server_id, verifier_cipher, expires_at, created_at
) VALUES (
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  '01J00000000000000000000001','01J00000000000000000000004',
  '01JACC01000000000000000010','verifier-acc01', UTC_TIMESTAMP(6) + INTERVAL 10 MINUTE, UTC_TIMESTAMP(6)
);
SELECT state_hash FROM mcp_user_oauth_states
 WHERE state_hash='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

INSERT INTO gateway_audit_events (
  id, tenant_id, event_time, event_type, route, prev_checksum, checksum,
  task_id, call_id, parent_call_id, rule_version, decision_version, key_id
) VALUES (
  '01JACC01000000000000000018','01J00000000000000000000001', UTC_TIMESTAMP(6), 'acc01.test', 'chat',
  'prev','sum','task-acc01','call-acc01','parent-acc01','rv1','dv1','key-acc01'
);
SELECT id, task_id, call_id, parent_call_id, rule_version, decision_version, key_id
  FROM gateway_audit_events WHERE id='01JACC01000000000000000018';

DELETE FROM mcp_user_oauth_states WHERE state_hash='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
DELETE FROM mcp_user_oauth_grants WHERE id='01JACC01000000000000000017';
DELETE FROM mcp_user_oauth_clients WHERE id='01JACC01000000000000000016';
DELETE FROM enterprise_edge_shares WHERE id='01JACC01000000000000000015';
DELETE FROM enterprise_edge_nodes WHERE id='01JACC01000000000000000014';
DELETE FROM enterprise_approval_tickets WHERE id='01JACC01000000000000000013';
DELETE FROM mcp_toolset_items WHERE id='01JACC01000000000000000012';
DELETE FROM mcp_toolsets WHERE id='01JACC01000000000000000011';
DELETE FROM mcp_servers WHERE id='01JACC01000000000000000010';
DELETE FROM gateway_audit_events WHERE id='01JACC01000000000000000018';
SQL
```

期望：退出 0；九表 9 行；六列 6 行；`effect_len` 为 32；读写读回匹配。失败：客户端非 0，或行数/读回值不符。

### S13 写记录并清理容器

记录写入 `docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md` 后执行：

```bash
docker rm -f agw-acc-pg agw-acc-mysql
docker ps -a --format '{{.Names}}' | grep -E '^agw-acc-(pg|mysql)$' || echo 'ACC01_CONTAINERS_REMOVED'
docker image inspect postgres:16 --format '{{.RepoTags}}'
docker image inspect mysql:8.0.36 --format '{{.RepoTags}}'
docker ps -a --format '{{.Names}} {{.Status}}'
```

期望：打印 `ACC01_CONTAINERS_REMOVED`；两镜像仍在；用户原有容器仍在列表中。失败：本包容器仍在，或原有容器消失。

### 失败处理

任一步失败：保存完整 stdout/stderr，定位到迁移文件或脚本。PG `0093`–`0102`、MySQL `0067`–`0076`、或 `enterprise/scripts/ci/run-db-contract-suite.sh` / `seed-db-compat-fixture.ts` 的问题，做最小修复并补回归测试后从失败步重跑。更早迁移失败只写入记录，不改那些 SQL 文件。

### 7.1 完成判定

- 判定命令：`test -f docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md && grep -q 'ACC-01 结论' docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md`

退出码 0 表示记录已落盘。是否通过以记录中的实测结论为准：S0–S12 必跑项全部通过，或本轮缺陷已修复并回归通过。未跑项必须在记录中标明原因。

## 8. 回滚方式

```bash
docker rm -f agw-acc-pg agw-acc-mysql
```

不删除 `postgres:16` 与 `mysql:8.0.36` 镜像。若本包产生了代码修复提交，回滚该提交即可；验证记录与子规划随该提交一并回退。不回滚用户原有容器与镜像。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围：

```text
enterprise/packages/db-schema/**
enterprise/scripts/**
docs/verification/2027-01-01-gateway-live-acceptance/acc-01-real-migration.md
```

- 不得碰的文件或函数：`.cursor/plans/2027-01-01-enterprise-gateway-live-acceptance.plan.md`；`enterprise/apps/gateway/**`；`enterprise/apps/mcp-runner/**`；`desktop/**`；`agenticx/**`；PG `drizzle/0092` 及以前与 MySQL `drizzle-mysql/0066` 及以前的迁移 SQL；其它 worktree 内任何文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

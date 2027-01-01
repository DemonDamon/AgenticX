# ACC-03 真实网关与桌面边节点联调

核对日期：2027-01-01。分支 `feat/acc03-desktop-linkage`。起点提交 `58c03208c83cec9fce50d7df1445e2a683074b68`。缺陷修复提交 `43507bdd93afe3e7bdc268ea3f64bfab05cdfcc1`。

真实 PostgreSQL、真实网关进程、真实 Python 边节点客户端和真实 stdio MCP 子进程已经跑通：同事在 `department` 范围能调用 `echo`，在 `self` 范围被拒绝；写工具在 confirm 前不执行；断开后主人得到 `edge:device_offline`，同事得到 `mcp:server_not_found`；重复回执返回 409。桌面开发版窗口能打开，但企业账号未登录，边节点设置页没有出现，GUI 点选未完成。vitest 只证明解析与面板单测，不代替 GUI 实机联调。

## 结论表

| 项 | 结果 | 证据摘要 |
| --- | --- | --- |
| T-1 PG 与迁移 | 通过 | 容器 `agw-acc-pg3`，端口 15433，镜像 `postgres:16-alpine`（本机无 `postgres:16`，未拉新镜像）。`db:migrate` 退出码 0，`drizzle.__drizzle_migrations` 102 行。`api_tokens`、`enterprise_edge_nodes`、`enterprise_edge_shares` 存在。 |
| T-2 网关健康 | 通过 | 监听 `127.0.0.1:18093`。`GET /healthz` HTTP 200，`data.status=healthy`。`GET /readyz` HTTP 200，`database.status=ok`，`dialect=postgresql`。 |
| T-3 PAT 夹具 | 通过 | 员工 connect：HTTP 200，`Content-Type: text/event-stream`，首包 `type=hello` 且含 `session_nonce`。同事 connect：HTTP 403，`desktop:managed required`。记录只保留哈希前缀。 |
| T-4 连接与登记 | 通过（修复后） | Python `EnterpriseEdgeNode` 连上后 `connected=true`。`hosted_name=edg-24efb7f5654ba1b9`。修复前 `enterprise_edge_shares` 0 行；修复后 1 行，`node_id` 长度 26，等于 nodes 主键，`caller_scope=department`，`expires_at=2027-01-01 03:42:44+00` 与登记值 `2027-01-01T03:42:44Z` 一致，`status=active`。 |
| T-5 `self` 越权 | 通过 | 同事 registry 无 `edg-` 服务。`tools/call` HTTP 200，JSON-RPC error `mcp:server_not_found`。 |
| T-5 `department` 授权 | 通过 | 同事 registry 出现 `edg-24efb7f5654ba1b9`，`backend_type=edge`。`echo` 返回文本含 `acc03-ping`。 |
| T-5 写确认 | 通过（需 Idempotency-Key） | 无 `Idempotency-Key` 时 JSON-RPC error `mcp:idempotency_key_required`，stdio 日志无 `write_echo`。带键后 pending `request_id=JF4ACW5CJQSYA72B2ZMTWCNW27`，confirm 前日志仍无 `write_echo`；`resolve_confirm(..., true)` 后返回含 `wrote:acc03-write`，日志出现 `write_echo acc03-write`。 |
| T-6 断开离线 | 通过 | 同事断开后 `tools/call` 为 `mcp:server_not_found`，registry 不再列出该 `edg-`。主人断开后 `tools/call` 为 `edge:device_offline`。进程内只有这一台 device，未见改派。 |
| T-6 重复回执 | 通过 | 同一 `request_id` 第二次 `POST /edge/v1/result`：HTTP 409，`error=edge:duplicate_result`。 |
| T-7 桌面 vitest | 通过 | `npx vitest run` 两个定向文件：2 files / 5 tests passed。 |
| T-7 GUI 点选 | 未完成 | 开发版窗口已打开并能进入设置。企业账号未登录，侧栏无企业 Worker / 边节点页。共享开关、有效期、写确认、一键断开均未点选。 |
| T-9 落库缺陷 | 已修复 | 见下文「缺陷与修复」。 |

未把替身单测写成实机结论。

## 拓扑与端口

```mermaid
flowchart LR
  pg["agw-acc-pg3<br/>127.0.0.1:15433"]
  gw["gateway<br/>127.0.0.1:18093"]
  py["EnterpriseEdgeNode<br/>AGX_HOME=/tmp/agx-acc03-home"]
  mcp["stdio edge-echo"]
  peer["同事 PAT"]
  pg --> gw
  py -->|"GET /edge/v1/connect"| gw
  py --> mcp
  peer -->|"POST /mcp/edg-.../streamable-http"| gw
```

| 角色 | 值 |
| --- | --- |
| 工作目录 | `/Users/damon/myWork/agx-acc3-desktop` |
| PG 容器 / 端口 | `agw-acc-pg3` / 15433 |
| 镜像 | `postgres:16-alpine`，服务端版本 PostgreSQL 16.14 |
| 网关 | `127.0.0.1:18093` |
| 非缺省开关 | `GATEWAY_MCP_HOSTING=on`，`GATEWAY_EDGE_NODE=enforce`，`GATEWAY_HTTP_ADDR=127.0.0.1:18093` |
| 隔离目录 | `/tmp/agx-acc03-home`、`/tmp/agx-acc03-secrets`、`/tmp/agx-acc03-audit` |
| Python | `/opt/miniconda3/bin/python` 3.13.1 |
| Go | go1.26.1 darwin/arm64 |
| 设备 id | `near-acc03edgefixture000000000001` |
| hosted_name | `edg-24efb7f5654ba1b9` |

迁移命令复用 CI / ACC-01 入口，只跑 PostgreSQL 全 journal `0000` 至 `0102`。本包断言依赖 `0013_api_tokens`、`0093_api_token_allowed_models`、`0099_enterprise_edge_nodes`。未跑 MySQL，未跑 `db:seed`，未跑契约套件。worktree 无依赖目录时临时软链了主仓 `enterprise/node_modules`、`enterprise/packages/db-schema/node_modules`、`desktop/node_modules`。

本机访问 `127.0.0.1` 必须 `curl --noproxy '*'`，否则请求会进本机代理。

## 身份夹具

明文令牌只放在 `/tmp/agx-acc03-secrets/`，不入库、不写入本记录。生成方式：`secrets.token_hex(16)` 拼 `agx-pat-` 前缀；哈希与网关 `hashPAT` 相同，对完整明文做 SHA256 再 hex。

| 角色 | user_id | dept_id | scopes | token_hash 前 12 位 |
| --- | --- | --- | --- | --- |
| 员工本人 | `01ACC03OWNER0000000000001` | `01ACC03DEPT00000000000001` | 初值 `workspace:chat`、`desktop:managed`；核对主人离线错误前补了 `mcp:*` | `73d1df49da04` |
| 同事 | `01ACC03COLLEG000000000001` | 同上 | `workspace:chat`、`mcp:*` | `e687e7ad30a9` |

同事必须带 `mcp:*`，否则 MCP 入口会在共享判定之前返回缺少 invoke scope。员工 PAT 初值不含 `mcp:*`，只用于 `/edge/v1/*`。

INSERT 列：`tenant_id, user_id, dept_id, name, token_hash, token_prefix, scopes, status, created_by`。租户行 `01ACC03TENANT000000000001` 在第二轮联调前补入，避免审计双写撞 `gateway_audit_events` 外键。审计失败不影响本包 MCP 调用结果。

## 逐条命令与结果

### T-1 起库并迁移

```bash
docker run -d --name agw-acc-pg3 -e POSTGRES_PASSWORD=postgres -e POSTGRES_USER=postgres -e POSTGRES_DB=agenticx -p 15433:5432 postgres:16-alpine
docker exec agw-acc-pg3 pg_isready -U postgres -d agenticx
cd enterprise && DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:15433/agenticx' DATABASE_DIALECT=postgresql pnpm --filter @agenticx/db-schema db:migrate
```

- `pg_isready`：退出码 0，`accepting connections`
- `db:migrate`：退出码 0，`migrations applied successfully`
- `SELECT to_regclass(...)`：三张目标表均非空
- journal 行数：102

### T-2 构建并启动网关

第一次从 `/tmp/agx-acc03-gw` 启动失败：`load policy manifests: no manifest matched: ../../plugins/moderation-*/manifest.yaml`。改为在 `enterprise/apps/gateway` 下启动，并用 `/tmp/agx-acc03-gw/config.yaml` 把 `audit_dir` 指到 `/tmp`。

```bash
cd enterprise/apps/gateway && go build -o /tmp/agx-acc03-gateway ./cmd/gateway
# DATABASE_URL / GATEWAY_CONFIG_PATH / GATEWAY_MCP_HOSTING=on / GATEWAY_EDGE_NODE=enforce
curl --noproxy '*' http://127.0.0.1:18093/healthz
curl --noproxy '*' http://127.0.0.1:18093/readyz
```

- `go build` 退出码 0
- `/healthz` HTTP 200，`{"data":{"service":"agenticx-gateway","status":"healthy",...}}`
- `/readyz` HTTP 200，`status=ready`，`database.status=ok`

### T-3 连接鉴权

```bash
curl --noproxy '*' --max-time 3 -H "Authorization: Bearer <owner>" \
  -H "Accept: text/event-stream" \
  "http://127.0.0.1:18093/edge/v1/connect?device_id=near-acc03edgefixture000000000001"
```

- 员工：HTTP 200，`Content-Type: text/event-stream`，body `data: {"type":"hello","session_nonce":"...","heartbeat_s":15}`
- 同事：HTTP 403，`{"error":"desktop:managed required"}`

### T-4 / T-5 / T-6 客户端联调

夹具：`docs/verification/2027-01-01-gateway-live-acceptance/fixtures/edge-echo/server.py`，工具 `echo` 与 `write_echo`。驱动脚本在 `/tmp`，不入库。`AGX_HOME=/tmp/agx-acc03-home`，不读写操作者真实配置目录。

第一轮（修复前）内存路径已能调用，但：

```text
SELECT ... FROM enterprise_edge_shares;
(0 rows)
```

手工插入把 `device_id` 写入 `node_id`：

```text
ERROR:  value too long for type character varying(26)
```

第二轮（修复后，登记 `expires_at=2027-01-01T03:42:44Z`）：

| 步骤 | HTTP / RPC | 关键字段 |
| --- | --- | --- |
| 客户端 status | 进程内 | `connected=true`，`caller_scope=self`，`expires_at=2027-01-01T03:42:44Z` |
| 同事 registry，`self` | 200 | servers 只有 `demo`、`catalog` |
| 同事 `echo`，`self` | 200 | `error.message=mcp:server_not_found` |
| 同事 registry，`department` | 200 | 出现 `edg-24efb7f5654ba1b9` |
| 同事 `echo`，`department` | 200 | result 文本含 `acc03-ping` |
| 同事 `write_echo` 无幂等键 | 200 | `mcp:idempotency_key_required` |
| 同事 `write_echo` 带 `Idempotency-Key` | 进行中 | pending 非空；夹具日志无 `write_echo` |
| confirm 之后 | 200 | result 文本含 `wrote:acc03-write`；日志有 `write_echo` |
| 重复 `/edge/v1/result` | 409 | `edge:duplicate_result` |
| 断开后同事 `echo` | 200 | `mcp:server_not_found`；registry 无该 `edg-` |
| 断开后主人 `echo` | 200 | `edge:device_offline` |

库内核对（修复后）：

```text
node_id=N8F2Z2E4KZ2PRZPA5RZJFJYM3F
share.node_id=N8F2Z2E4KZ2PRZPA5RZJFJYM3F
length(node_id)=26
hosted_name=edg-24efb7f5654ba1b9
caller_scope=department
expires_at=2027-01-01 03:42:44+00
status=active
```

stdio 日志：

```text
2027-01-01T01:42:57.257961+00:00 echo acc03-ping
2027-01-01T01:42:57.536910+00:00 write_echo acc03-write
```

MCP 返回文本是 `CallToolResult` 的字符串形式，但仍包含工具原文，本包按「结果含约定子串」判定。

### T-7 桌面 vitest 与 GUI

```bash
cd desktop && npx vitest run src/components/settings/enterprise/enterprise-edge-status.test.ts src/components/settings/enterprise/EnterpriseWorkerPanel.test.tsx
```

退出码 0，2 files，5 tests passed。`npm test -- <files>` 会跑完整 `vitest run src tests`，不能当作定向命令。

GUI：

- 本机有图形会话，显示器 2560 x 1664。
- `desktop` 下 `npm run dev` 后 Electron 窗口标题为 Near，页面来自 `http://localhost:5713/`。
- 点「设置」能打开设置面板；「用户账号」显示企业账号未登录，按钮为「登录企业账号」。
- `SettingsPanel` 在未登录企业时隐藏 `enterprise_worker` 页，因此看不到共享开关、caller_scope、有效期、待确认和断开按钮。
- 未对企业门户做登录，也未改操作者本机企业会话。
- 无头模式未单独验证：本次是有界面的开发版窗口，不是无头。

## GUI 未验项与人工点选清单

GUI 实机点选：**未完成**。已做：启动桌面开发版、打开设置、确认企业未登录。未做：边节点页点选与写确认。

人工步骤：

1. 启动本 worktree 的桌面开发版，并保证 Studio 后端可用。
2. 设置 → 用户账号 → 登录企业账号，门户指向本次验收环境。
3. 打开「企业 Worker」页，确认出现边节点开关、允许调用的人、有效期、共享列表、断开按钮。
4. 打开边节点，勾选本机 stdio 服务，分别保存 `self` 与 `department`，核对有效期展示。
5. 由同事经网关 MCP 入口调用只读工具，确认成功或按范围拒绝。
6. 调用写工具，确认出现待确认条；点批准后工具才执行，点拒绝则不执行。
7. 点一键断开，再调用应得到离线或不可发现。
8. 不要用 vitest 结果代替以上点选。

## 缺陷与修复

### 已修：共享行把 device_id 写入 node_id

- 现象：真实库上 register 后 `enterprise_edge_nodes` 有行，`enterprise_edge_shares` 无行。`node_id` 列为 varchar(26)，`near-` 设备 id 长度为 37。`persistShareLocked` 忽略了 Exec 错误，内存调用仍成功。
- 修复：`lookupNodeIDLocked` 读取 `enterprise_edge_nodes.id`，`sharePersistNodeID` 拒绝空值和长度大于 26 的值。
- 回归：`TestSharePersistNodeIDRejectsDeviceID`。
- 提交：`43507bdd93afe3e7bdc268ea3f64bfab05cdfcc1` `fix(gateway): persist edge share node_id from device registry`
- 复测：`go test ./internal/edge/... ./internal/server/... ./internal/mcphost/... -count=1` 退出码 0；第二轮实机 shares 落库成功。

### 记录但不改契约

- 写工具在进入 edge backend 之前，托管层要求 `Idempotency-Key`。这是既有 MCP 写门，不是这次新引入。桌面逐次确认仍要在客户端完成。本包用带键请求验证了 pending→confirm。
- 断开后若 `run_forever` 仍在跑且 `enterprise.edge.enabled` 仍为 true，客户端会重连。验收离线时先关开关再断开。产品一键断开路径会把开关写成 false，本次未在 GUI 上点到。
- 关闭 stdio 客户端时出现 `Attempted to exit cancel scope in a different task` 日志。调用结果已返回，未再展开修。

## 回归命令

```bash
cd enterprise/apps/gateway && go test ./internal/edge/... ./internal/server/... ./internal/mcphost/... -count=1
cd desktop && npx vitest run src/components/settings/enterprise/enterprise-edge-status.test.ts src/components/settings/enterprise/EnterpriseWorkerPanel.test.tsx
```

两条均已在本机跑过，退出码 0。

## 清理

2027-01-01 验收结束后已执行：

- 网关进程已停，`lsof` 显示 18093 空闲。
- `docker rm -f agw-acc-pg3`，随后 `docker ps -a` 无该容器名；15433 空闲。
- 桌面开发版与 Vite 已停，5713 空闲。
- 已删除 `/tmp/agx-acc03-*` 临时目录与驱动脚本。
- 已删除三处临时软链：`desktop/node_modules`、`enterprise/node_modules`、`enterprise/packages/db-schema/node_modules`。

## 遗留

- GUI 边节点页点选未跑，原因是开发版已启动但企业账号未登录。
- 无头启动未单独验证。
- 员工 PAT 在未补 `mcp:*` 时，主人自己走 MCP 入口会先撞缺少 invoke scope，到不了 `edge:device_offline`。
- 多副本会话亲和不在本包范围。

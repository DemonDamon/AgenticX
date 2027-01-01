# ACC-03 真实网关与桌面边节点客户端联调

Planned-with: grok-4.7-xhigh
Suggested-Impl-Model: grok-4.7-xhigh
Plan-Kind: sub
Parent-Plan: 2027-01-01-enterprise-gateway-live-acceptance
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/acc03-desktop-linkage`，提交 `58c03208c`，2027-01-01。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

**文档类型：** 实机验收子规划。代码已合入主线。本文件只规定怎么跑真实进程、每步断言什么、GUI 不可达时怎么降级。发现缺陷时做最小修复并补回归测试；要改产品契约时停下写进验证记录。

---

## 1. Goal

在真实 PostgreSQL、真实网关进程、真实 Python 边节点客户端和真实 stdio MCP 子进程上，把桌面共享登记、同事授权调用、越权拒绝、写确认、离线与重复回执跑通，并把 GUI 实机结论如实写入验证记录。

## 2. 根因与证据

对应主规划差距 **G-03**：桌面共享未做真实联调。AGW-40 完成记录声明未做真实桌面联调。主规划第 4 节桌面链路层负责「网关进程、边节点客户端、stdio 工具子进程、调用与回执全链」；Electron 图形界面点选如不可实机完成则如实记录。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 桌面包 PG 容器名与端口写死 | 主规划 C-01：容器 `agw-acc-pg3`，端口 `15433` | 主规划 70 |
| 网关默认监听 `:8088`，可用 `GATEWAY_HTTP_ADDR` 覆盖 | `enterprise/apps/gateway/internal/config/config.go` `defaultConfig`、`Load` | 30、49 |
| 健康检查 `GET /healthz`，就绪 `GET /readyz` | `enterprise/apps/gateway/internal/server/server.go` 路由注册 | 816 至 817 |
| PAT 校验读 `api_tokens.token_hash`，算法为 SHA256(明文) 的 hex | `enterprise/apps/gateway/internal/auth/pat.go` `hashPAT`、`Verify` | 106 至 157、213 至 216 |
| IAM 侧同样 `createHash("sha256").update(plain, "utf8").digest("hex")` | `enterprise/packages/iam-core/src/pat-service.ts` | 67 |
| 桌面设备 PAT 范围为 `workspace:chat` 与 `desktop:managed` | `enterprise/apps/web-portal/src/lib/desktop-auth.ts` `DESKTOP_MANAGED_PAT_SCOPES` | 4 |
| `/edge/v1/connect` 要求 PAT 且 scope 含 `desktop:managed` | `enterprise/apps/gateway/internal/server/edge_handlers.go` `requireEdgePAT` | 38 至 48 |
| MCP `tools/list` / `tools/call` 要求 `mcp:*` 或 `mcp:server:<name>:read/invoke` | `enterprise/apps/gateway/internal/mcphost/scopes.go` `CanListTools`、`CanInvokeTool` | 44 至 59 |
| MCP 托管入口在 `GATEWAY_MCP_HOSTING` 为 on/1/true 时注册 | `enterprise/apps/gateway/internal/mcphost/host.go` `HostingEnabled`；`mcp_handlers.go` `registerMCPRoutes` | 625 至 628；24 至 32 |
| edge 路由始终注册；`GATEWAY_EDGE_NODE=off` 时处理函数返回 404 | `server.go` `registerEdgeRoutes`；`edge_handlers.go` `edgeModeOrHide` | 858；30 至 36 |
| 共享范围 `self` / `department` / `tenant` 由 `callerAllowed` 判定 | `enterprise/apps/gateway/internal/edge/manager.go` `callerAllowed` | 375 至 384 |
| 越权 `tools/call` 返回 `mcp:server_not_found` | `manager.go` `Call` | 286 至 288 |
| 设备离线时主人得到 `edge:device_offline`，非主人得到 `mcp:server_not_found` | `manager.go` `Call` | 290 至 297 |
| 重复回执返回 `edge:duplicate_result`，HTTP 409 | `manager.go` `SubmitResult`；`edge_handlers.go` `handleEdgeResult` | 253 至 254；201 至 202 |
| 登记落库把 `node_id` 写成 `rec.DeviceID`，而 `enterprise_edge_shares.node_id` 为 varchar(26)，Worker `device_id` 形如 `near-` 加 32 位 hex | `manager.go` `persistShareLocked`；`drizzle/0099_enterprise_edge_nodes.sql`；`enterprise_edge_node.py` `_device_id` | 508 至 517；20 至 26；115 |
| Python 客户端在 `enterprise.edge.enabled==true` 时出站 SSE，hello 后 register | `agenticx/runtime/enterprise_edge_node.py` `edge_enabled`、`_connect_once`、`_register` | 52 至 63、269 至 297、327 至 364 |
| 写工具或 `always_ask` 必须 `resolve_confirm` 后才 `call_tool` | `enterprise_edge_node.py` `handle_tool_call` | 225 至 256 |
| 写工具名启发式含 token `write` | `agenticx/managed/templates/data_suite/write_guards.py` `_WRITE_TOOL_TOKENS`、`tool_requires_write_enable` | 22 至 24、123 至 127 |
| 桌面设置页解析 `/api/enterprise-edge/status` | `desktop/src/components/settings/enterprise/enterprise-edge-status.ts` `parseEnterpriseEdgeStatus`；`EnterpriseWorkerPanel.tsx` 共享区 | 44 至 79；265 至 322 |
| PG 迁移 journal 末项为 `0102_mcp_user_oauth`；edge 表在 `0099_enterprise_edge_nodes`；`api_tokens.allowed_models` 在 `0093_api_token_allowed_models` | `enterprise/packages/db-schema/drizzle/meta/_journal.json` | 695 至 718 |
| CI 迁移命令为 `pnpm --filter @agenticx/db-schema db:migrate` | `.github/workflows/enterprise-db-compat.yml` Migrate + seed 步 | 103 至 106 |
| 本机已有镜像 `postgres:16-alpine`，没有 `postgres:16`；主规划禁止拉新基础镜像 | 本机 `docker images`；主规划第 7 节 | 风险表 |
| worktree 无 `desktop/node_modules` 与 `enterprise/node_modules`；主仓对应目录存在 | 本 worktree 与 `/Users/damon/myWork/AgenticX` | 目录核对 |
| 边节点 Python 依赖 `httpx` 与 `mcp`；`/opt/miniconda3/bin/python` 二者可用 | 本机解释器探测 | 解释器核对 |

结论：G-03 只能靠真实进程联调关闭。替身单测与 vitest 只作回归，不得写成实机通过。

## 3. In scope / Out of scope

### In scope

- 在本 worktree 起容器 `agw-acc-pg3`（端口 15433），跑网关所需 PG 迁移，构建并启动真实网关进程。
- 直写两个 PAT 夹具（员工本人、同事），哈希按 `pat.go` 的 `hashPAT` 生成。
- 用 `agenticx.runtime.enterprise_edge_node.EnterpriseEdgeNode` 托管真实 stdio MCP 子进程（夹具目录 `docs/verification/2027-01-01-gateway-live-acceptance/fixtures/edge-echo/`）。
- 完成连接、`self` 与 `department` 两种共享登记、有效期字段核对、同事授权调用、越权拒绝、写工具 pending→confirm、断开后离线且不改派、重复回执拒绝。
- 核对本机能否无头或本机图形会话启动桌面开发版并点选；不能则写未验项与人工点选清单。
- 跑桌面定向 vitest。
- 验证暴露的缺陷做最小修复并补回归测试，单独提交。
- 写验证记录 `docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md`。

### Out of scope

- 不新增产品功能，不改已冻结契约语义（主规划第 3.2 节）。
- 不改桌面个人模式行为，不改 `enterprise.edge.enabled` 缺省 false。
- 不改 AGW-22 的 `GATEWAY_MCP_TOOL_EGRESS` / `MA_RUNTIME_MCP_TOOL_EGRESS` 矩阵。
- 不跑 MySQL，不跑 ACC-01 契约套件全量，不跑 ACC-02 容器运行器。
- 不把明文 PAT、数据库口令以外的密钥写入仓库或验证记录；记录只写令牌指纹前缀。
- 不以 vitest 或 Go 单测结果冒充 GUI 实机联调。
- 不改 `desktop_device_auth`、不改 `invokeTool` 内访问规则/配额/入参策略顺序。
- 不 push、不切分支、不改其它 worktree。

## 4. 契约引用

实现主规划 **C-01 并行隔离**，原文相关句：

- 桌面包依赖的 PG 容器名 `agw-acc-pg3`，端口 15433。
- 运行器包容器与网络名一律以 `agw-acc-runner` 为前缀，端口从 18080 起自选并写进记录。本包不是运行器包；本包网关端口自选为 **18093**，写入验证记录。执行前用 `lsof` 确认 15433 与 18093 空闲。

实现主规划 **C-02 证据格式**，原文：

- 每包一份记录：`docs/verification/2027-01-01-gateway-live-acceptance/<包名>.md`，含环境版本（镜像 tag、提交号）、逐条命令、退出码、关键输出摘要、通过/失败判定、缺陷与修复提交号。
- 没有跑过的项写「未跑」并说明原因；不得把替身测试结果写成实机结论。

本包记录文件名：`acc-03-desktop-linkage.md`。

实现主规划 **C-03 缺陷修复边界**，原文：

- 只修验证暴露的缺陷：最小 diff、带回归测试、单独提交并引用本子规划。
- 历史迁移文件（本轮之前已发布的迁移）只报告问题不顺手改；本轮新增迁移（0093 及以后）有错可以修正，但必须保留 journal 编号可续跑（改内容时同步更新其测试期望，不改编号）。

沿用 AGW-40 已冻结、本包只验证不改名的字段与错误码：

- 路径：`GET /edge/v1/connect`、`POST /edge/v1/register`、`POST /edge/v1/result`、`POST /edge/v1/disconnect`、`POST /mcp/{server}/streamable-http`、`GET /mcp/registry`。
- 共享字段：`caller_scope` 取值 `self` | `department` | `tenant`；`expires_at`；`hosted_name` 形如 `edg-` 加 16 位 hex。
- 错误码：`mcp:server_not_found`、`edge:device_offline`、`edge:duplicate_result`、`edge:nonce_mismatch`、`edge:confirm_timeout`。
- 开关：本包进程设置 `GATEWAY_MCP_HOSTING=on`、`GATEWAY_EDGE_NODE=enforce`。不改这两个开关的缺省值。

### 4.1 联调拓扑

```mermaid
flowchart LR
  pg["PG 容器 agw-acc-pg3<br/>127.0.0.1:15433"]
  gw["真实网关进程<br/>127.0.0.1:18093"]
  owner["员工本人 PAT<br/>desktop:managed"]
  peer["同事 PAT<br/>mcp:*"]
  py["EnterpriseEdgeNode<br/>隔离 AGX_HOME"]
  mcp["stdio MCP 子进程<br/>edge-echo"]
  caller["curl JSON-RPC<br/>MCP 入口"]
  pg --> gw
  owner -->|"GET /edge/v1/connect"| gw
  py --> owner
  py --> mcp
  peer --> caller
  caller -->|"POST /mcp/edg-.../streamable-http"| gw
  gw -->|"SSE tool_call"| py
  py -->|"POST /edge/v1/result"| gw
```

隔离目录：`AGX_HOME=/tmp/agx-acc03-home`。不读写操作者真实 `~/.agenticx`。明文 PAT 只放 `/tmp/agx-acc03-secrets/`，权限 0700，验证结束后删除。

身份夹具（id 长度均为 26）：

| 角色 | tenant_id | user_id | dept_id | PAT scopes |
| --- | --- | --- | --- | --- |
| 员工本人 | `01ACC03TENANT000000000001` | `01ACC03OWNER0000000000001` | `01ACC03DEPT00000000000001` | `workspace:chat`、`desktop:managed` |
| 同事 | 同上 | `01ACC03COLLEG000000000001` | 同上（同部门，用于 department 授权） | `workspace:chat`、`mcp:*` |

同事 PAT 必须含 `mcp:*`：MCP 入口的 `CanListTools` / `CanInvokeTool` 不接受仅有 `workspace:chat` 的令牌。员工本人 PAT 只用于 `/edge/v1/*`。

设备 id 使用 `near-acc03edgefixture000000000001`（符合 `^[A-Za-z0-9._-]{8,64}$`）。

### 4.2 迁移 subset

复用 ACC-01 / CI 的 PG 迁移入口：`pnpm --filter @agenticx/db-schema db:migrate`（`enterprise/packages/db-schema/scripts/db-migrate.mjs` → `drizzle-kit migrate --config drizzle.pg.config.ts`）。

本包需要的表与迁移：

| 需要 | 迁移 tag | 原因 |
| --- | --- | --- |
| `api_tokens` | `0013_api_tokens` 及之后改表 | PAT 校验 |
| `api_tokens.allowed_models` | `0093_api_token_allowed_models` | `pat.go` `Verify` SELECT 该列 |
| `enterprise_edge_nodes`、`enterprise_edge_shares` | `0099_enterprise_edge_nodes` | 登记落库核对 |
| 审计双写可能碰到的后续表 | `0100` 至 `0102` | 网关 `New` 在有 DATABASE_URL 时初始化审计与 MCP 托管 |

执行口径：对空库跑 **完整 PG journal `0000_friendly_rictor` 至 `0102_mcp_user_oauth`**。原因：drizzle-kit migrate 按 journal 顺序执行，不能只挑中间编号；上表是本包断言依赖的最小集合。不跑 MySQL journal，不跑 `db:seed`，不跑契约套件。

worktree 若无 `enterprise/packages/db-schema/node_modules`，临时软链主仓 `/Users/damon/myWork/AgenticX/enterprise/packages/db-schema/node_modules` 与 `/Users/damon/myWork/AgenticX/enterprise/node_modules`，提交前删除软链。

镜像：本机无 `postgres:16`，使用已有 `postgres:16-alpine`，禁止 `docker pull`。记录里写明实际 tag。

### 4.3 PAT 哈希生成（不把明文写入仓库与记录）

```bash
python3 - <<'PY'
import hashlib, secrets, os, pathlib
out = pathlib.Path("/tmp/agx-acc03-secrets")
out.mkdir(mode=0o700, exist_ok=True)
for name in ("owner", "colleague"):
    plain = "agx-pat-" + secrets.token_hex(16)
    digest = hashlib.sha256(plain.encode("utf-8")).hexdigest()
    (out / f"{name}.token").write_text(plain, encoding="utf-8")
    (out / f"{name}.sha256").write_text(digest, encoding="utf-8")
    (out / f"{name}.token").chmod(0o600)
    print(name, "fingerprint_prefix", digest[:12], "token_prefix", plain[:12])
PY
```

`hashPAT` 对完整明文（含 `agx-pat-` 前缀）做 SHA256。`token_prefix` 列写入明文前 12 个字符（`agx-pat-` 加 4 位），记录只写 `token_hash` 的前 12 位 hex。INSERT 列：`tenant_id, user_id, dept_id, name, token_hash, token_prefix, scopes, status, created_by`。`scopes` 为 jsonb 数组。

### 4.4 GUI 不可达时的降级口径

按下面顺序判定，结论必须写进记录第「GUI」节：

1. 本机有图形会话（`launchctl print gui/<uid>` 成功且显示器分辨率可读）时，允许尝试启动桌面开发版。
2. 启动前：worktree 无 `desktop/node_modules` 则临时软链主仓 `desktop/node_modules`；提交前删除。
3. 「无头启动」判定：设置 `ELECTRON_DISABLE_GPU=1` 或等价，进程能起来且能打开设置区。当前验收代理若没有 Computer Use / 浏览器点选通道，即使窗口能创建，也把点选标为未验。
4. 不能完成点选时：记录写「GUI 实机点选：未跑」，列出人工步骤（打开设置 → 企业 Worker → 打开边节点开关 → 选择共享 → 选 caller_scope 与有效期 → 看连接状态 → 写确认批准/拒绝 → 一键断开）。不得用 vitest 通过代替这一节。
5. 桌面定向 vitest 无论 GUI 是否跑通都必须执行：`enterprise-edge-status.test.ts` 与 `EnterpriseWorkerPanel.test.tsx`。

### 关键决策与不变量

- 网关进程不向桌面发起 TCP。
- 离线不改派其它 `device_id`。
- 回执一次性。
- 明文令牌不进仓库、不进记录。
- 验证用非缺省开关必须写进记录：`GATEWAY_MCP_HOSTING=on`、`GATEWAY_EDGE_NODE=enforce`、`GATEWAY_HTTP_ADDR=127.0.0.1:18093`。
- 需要改产品契约时停下，把现象写进记录，不擅自改语义。

## 5. 改动清单

本包默认不改产品代码。下列 T-1 至 T-8 是验证步骤。T-9 只在实机暴露缺陷时执行。

### T-1 起 PG 并迁移

- 位置：Docker 容器 `agw-acc-pg3`；迁移入口 `enterprise/packages/db-schema/scripts/db-migrate.mjs`。
- 改之前：端口 15433 无监听；无本包容器。
- 改之后：容器 healthy；`\dt enterprise_edge_nodes` 与 `\dt api_tokens` 存在；journal 已应用到 `0102_mcp_user_oauth`。

命令骨架：

```bash
docker run -d --name agw-acc-pg3 -e POSTGRES_PASSWORD=postgres -e POSTGRES_USER=postgres -e POSTGRES_DB=agenticx -p 15433:5432 postgres:16-alpine
# 等待 pg_isready
export DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:15433/agenticx'
export DATABASE_DIALECT=postgresql
# 在 enterprise/ 下执行 pnpm --filter @agenticx/db-schema db:migrate
```

断言：`docker exec agw-acc-pg3 pg_isready -U postgres -d agenticx` 退出码 0；迁移命令退出码 0；`SELECT to_regclass('enterprise_edge_shares');` 非空。

### T-2 构建并启动真实网关

- 位置：`enterprise/apps/gateway/cmd/gateway/main.go` `main`。
- 改之前：18093 无监听。
- 改之后：进程监听 18093；`GET /healthz` HTTP 200 且 `data.status=healthy`；`GET /readyz` 在 DATABASE_URL 已配时 database 检查不是 failed。

```bash
cd enterprise/apps/gateway && go build -o /tmp/agx-acc03-gateway ./cmd/gateway
DATABASE_URL=... DATABASE_DIALECT=postgresql \
GATEWAY_HTTP_ADDR=127.0.0.1:18093 \
GATEWAY_MCP_HOSTING=on \
GATEWAY_EDGE_NODE=enforce \
GATEWAY_AUDIT_DIR=/tmp/agx-acc03-audit \
/tmp/agx-acc03-gateway
```

工作目录用 `/tmp/agx-acc03-gw`，避免把 `.runtime` 写进仓库。

断言：`curl -sS -o /tmp/agx-acc03-health.json -w '%{http_code}' http://127.0.0.1:18093/healthz` 为 200。

### T-3 写入两个 PAT 夹具

- 位置：表 `api_tokens`；哈希算法 `hashPAT`。
- 改之前：表空或无本包 user_id。
- 改之后：两行 `status=active`；用员工令牌 `GET /edge/v1/connect?device_id=near-acc03edgefixture000000000001` 得到 SSE hello；用不含 `desktop:managed` 的同事令牌连同一路径得到 403。

断言：connect 响应 `Content-Type` 含 `text/event-stream`；首条 `data:` JSON 含 `session_nonce` 与 `type=hello`。记录只写 hash 前 12 位。

### T-4 放置 stdio echo 夹具并启动 Python 边节点

- 位置：新建夹具（不是产品代码）：
  - `docs/verification/2027-01-01-gateway-live-acceptance/fixtures/edge-echo/server.py`：stdio MCP，工具 `echo`（参数 `text`，原样返回）与 `write_echo`（参数 `text`，返回 `wrote:` 加原文）。
  - 同目录 `README.md`：如何用 `/opt/miniconda3/bin/python` 拉起。
- Python 客户端：`EnterpriseEdgeNode.run_forever`；配置写入隔离 `AGX_HOME` 的 `config.yaml` 与 `mcp.json`。
- 改之前：无 SSE 会话，registry 无 `edg-`。
- 改之后：hello 后自动 register；`GET /mcp/registry` 在对应 caller_scope 下出现 `edg-` 服务。

`mcp.json` 只放在隔离 `AGX_HOME`，内容指向夹具 `server.py`，不把本机路径写进验证记录以外的仓库文件。夹具 README 可用相对路径说明。

登记两轮（同一设备，重新 register 覆盖 shares）：

1. `caller_scope=self`，`expires_at` 为当前 UTC 加 2 小时，工具 `echo`（`write=false`）与 `write_echo`（`write=true`）。
2. `caller_scope=department`，同样工具与有效期。

有效期核对：

- register 响应 `hosted_names` 非空。
- `docker exec agw-acc-pg3 psql ... -c "SELECT hosted_name, caller_scope, expires_at, status FROM enterprise_edge_shares"`：若落库失败，记为缺陷，进入 T-9；内存路径仍继续后续调用断言。
- 若落库成功：`caller_scope` 与请求一致；`expires_at` 与登记值相差不超过 2 秒；`status=active`。

Python 启动用 `/opt/miniconda3/bin/python`，`PYTHONPATH` 指向本 worktree 根，避免导入主仓 `agenticx`。

### T-5 同事授权调用与越权调用

MCP JSON-RPC（legacy initialize 可省略，直接 `tools/call`；若网关要求 initialize，则先 POST initialize）：

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"echo","arguments":{"text":"acc03-ping"}}}
```

步骤与断言：

1. **self + 同事调用**：员工登记 `self` 后，同事 `POST /mcp/<hosted>/streamable-http` 调用 `echo`。期望 HTTP 404 且 body `message` 为 `mcp:server_not_found`，或 JSON-RPC error 文本含 `mcp:server_not_found`。`GET /mcp/registry` 同事身份下列表不含该 `edg-` 名。
2. **department + 同事调用**：改登记为 `department` 后，同事再次 `tools/call` `echo`，参数 `text=acc03-ping`。期望 HTTP 200，result 文本含 `acc03-ping`，`isError` 不为 true。
3. **department + 主人自己调用**：员工 PAT 若无 `mcp:*`，本步改用给主人另发的调用令牌不做；主人调用不是本包必选项。授权调用以同事身份为准。

写类工具确认（department 登记保持有效、设备在线）：

1. 后台已运行的 `EnterpriseEdgeNode` 收到 `write_echo` 后进入 pending。
2. 在 confirm 之前，stdio 不得执行：夹具把每次真实 `tools/call` 追加写到隔离目录 `mcp-calls.log`；confirm 前该文件不含 `write_echo`。
3. 调用进程 `resolve_confirm(request_id, True)` 之后，MCP 返回含 `wrote:`。
4. 记录 pending 出现与 confirm 后成功的时间顺序。

实现手法：验收驱动脚本放 `/tmp/agx-acc03-driver.py`（不入库）。脚本在同一事件循环跑 `run_forever`，另起任务发 MCP HTTP，轮询 `node.pending_confirms()`，再 `resolve_confirm`。

### T-6 断开、离线、不改派、重复回执

1. 调用 `node.disconnect()` 或 `POST /edge/v1/disconnect`。
2. 主人若用带 `mcp:*` 的令牌调用离线设备，期望错误文本含 `edge:device_offline`。同事调用期望 `mcp:server_not_found`（契约：非主人不暴露设备是否存在）。
3. 不改派：进程内只有这一台 `device_id`；断开后再次 tools/call 仍失败，registry 对同事不再列出该服务。
4. 重复回执：在一次成功的 `echo` 调用期间，从网关侧无法直接拿到 `request_id` 时，用员工 PAT 再 POST `/edge/v1/result`，body 使用驱动脚本从 SSE 或 pending 记下的 `request_id`、当前 `session_nonce`、同一 `device_id`。第二次期望 HTTP 409 且 `error=edge:duplicate_result`。若驱动脚本在第一次回执完成后立刻重放，同样断言 409。构造失败则记录「未构造」及原因，不得写成通过。

### T-7 GUI 核对与桌面 vitest

- 按第 4.4 节执行。
- vitest 命令见第 7 节。软链在 vitest 与 GUI 尝试结束后、提交前删除。

### T-8 写验证记录并清理

- 记录路径：`docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md`。
- 读者：主代理与后续复现的人。结论在前，然后拓扑与端口、逐条命令与退出码、每步断言证据（状态码与关键字段）、GUI 未验项、缺陷与修复提交号。
- 清理：停网关进程；`docker rm -f agw-acc-pg3`；删除 `/tmp/agx-acc03-*`；删除全部临时软链；确认 `git status` 无 `node_modules` 软链。

### T-9 缺陷最小修复（仅当实机失败）

起草时已观察到、必须在 T-4 用真实库核对的疑点：

- 位置：`enterprise/apps/gateway/internal/edge/manager.go` `persistShareLocked`。
- 锚点：

```go
INSERT INTO enterprise_edge_shares (id, tenant_id, node_id, owner_user_id, hosted_name, local_name, kind, caller_scope, tools_json, expires_at, status)
VALUES (?, ?, ?, ?, ?, ?, 'mcp', ?, ?, ?, ?)
`, newULIDLike(), rec.TenantID, rec.DeviceID, rec.OwnerUserID, rec.HostedName, rec.LocalName, rec.CallerScope, tools, rec.ExpiresAt.UTC(), rec.Status)
```

- 改之前：第三个绑定值是 `rec.DeviceID`。`device_id` 最长 64，`node_id` 列是 varchar(26)，真实 `near-` 设备 id 长度为 37，INSERT 失败且错误被 `_, _ =` 丢弃。
- 改之后（仅当 T-4 证实落库失败）：`node_id` 改为该 `(tenant_id, device_id)` 在 `enterprise_edge_nodes.id` 中的值；查不到则跳过 share 落库并打日志。补回归测试：`manager.go` 同包测试或带 `DATABASE_URL` 的测试，插入长度大于 26 的 `device_id` 后 `enterprise_edge_shares.node_id` 等于 nodes 表主键且长度为 26。无真实库时，至少用能编译的单测锁住「写入 share 的 node_id 取自 node 主键、不得取 device_id」。
- 验收场景：AC-12.1 [persist-node-id]。
- 其它实机失败：同样只改暴露问题的函数，补一条回归测试，单独提交。要改 C-01/C-02/C-03 或 AGW-40 错误码语义时停下，只写记录。

允许修改的产品路径仅第 9 节所列。夹具、记录、本子规划按越界边界提交。

## 6. FR / NFR / AC

- **FR-1**：WHEN 容器 `agw-acc-pg3` 在端口 15433 就绪并完成 PG journal 迁移，THEN `api_tokens`、`enterprise_edge_nodes`、`enterprise_edge_shares` 存在。
  - AC-1.1 [pg-migrate]：验证记录章节「T-1」，`pg_isready` 退出码 0，迁移命令退出码 0，`to_regclass('enterprise_edge_shares')` 非空。
- **FR-2**：WHEN 以第 4.1 节环境变量启动本包构建的网关进程，THEN `GET /healthz` 返回 HTTP 200 且 `data.status` 为 `healthy`。
  - AC-2.1 [gateway-health]：验证记录章节「T-2」，记录监听地址 `127.0.0.1:18093`、HTTP 状态码与 `data.status`。
- **FR-3**：WHEN 两个 PAT 的 SHA256 哈希写入 `api_tokens`，THEN 员工令牌可建立 `/edge/v1/connect` SSE，同事令牌因缺少 `desktop:managed` 得到 403。
  - AC-3.1 [pat-fixture]：验证记录章节「T-3」，员工 connect 的 Content-Type 含 `text/event-stream` 且 hello 含 `session_nonce`；同事 connect HTTP 403。记录只有 hash 前 12 位。
- **FR-4**：WHEN Python 边节点用真实 stdio MCP 连接并分别以 `self` 与 `department` 登记，THEN register 返回 `hosted_names`，有效期字段与登记值一致或落库失败被记为缺陷。
  - AC-4.1 [register-self]：验证记录章节「T-4」，`caller_scope=self` 时 `hosted_names` 含 `edg-` 前缀。
  - AC-4.2 [register-department]：验证记录章节「T-4」，第二次 register 后内存或数据库中该 hosted_name 的 `caller_scope` 为 `department`。
  - AC-4.3 [expires-at]：验证记录章节「T-4」，登记请求的 `expires_at` 与核对来源（数据库行或 register 请求体）一致；数据库无行则写明 persist 失败证据。
- **FR-5**：WHEN 共享为 `department` 且设备在线，THEN 同事经 `/mcp/<hosted>/streamable-http` 调用 `echo` 得到原文；WHEN 共享为 `self`，THEN 同事同一调用被拒绝且错误含 `mcp:server_not_found`。
  - AC-5.1 [peer-allow-department]：验证记录章节「T-5」，HTTP 200 且 result 含 `acc03-ping`。
  - AC-5.2 [peer-deny-self]：验证记录章节「T-5」，拒绝响应含 `mcp:server_not_found`。
- **FR-6**：WHEN 同事调用 `write_echo`，THEN 客户端进入 pending 且 confirm 之前夹具日志无该次执行；`resolve_confirm(..., true)` 之后返回含 `wrote:`。
  - AC-6.1 [write-confirm]：验证记录章节「T-5 写确认」，pending 非空、confirm 前日志无 `write_echo`、confirm 后结果含 `wrote:`。
- **FR-7**：WHEN 边节点断开，THEN 后续调用失败且不出现其它 device 的成功结果；同事看到 `mcp:server_not_found`。
  - AC-7.1 [offline-no-failover]：验证记录章节「T-6」，断开后 tools/call 失败，registry 不再向同事列出该 `edg-` 服务。
- **FR-8**：WHEN 同一 `request_id` 的 `/edge/v1/result` 提交第二次，THEN HTTP 409 且 `error` 为 `edge:duplicate_result`。
  - AC-8.1 [duplicate-result]：验证记录章节「T-6」，第二次回执状态码 409 与错误码；若未能构造则写「未跑」与原因。
- **FR-9**：WHEN 桌面定向 vitest 运行，THEN `enterprise-edge-status.test.ts` 与 `EnterpriseWorkerPanel.test.tsx` 退出码 0。
  - AC-9.1 [desktop-vitest]：`desktop/src/components/settings/enterprise/enterprise-edge-status.test.ts::parses default disabled share state` 与 `desktop/src/components/settings/enterprise/EnterpriseWorkerPanel.test.tsx`，命令退出码 0。
- **FR-10**：WHEN GUI 点选未能实机完成，THEN 记录列出未验项与人工步骤，且不把 vitest 写成 GUI 通过。
  - AC-10.1 [gui-downgrade]：验证记录章节「GUI」，含做了/没做、原因、人工点选清单。
- **FR-11**：WHEN 验证结束，THEN 网关进程已停、容器 `agw-acc-pg3` 已删、临时软链已删。
  - AC-11.1 [cleanup]：验证记录章节「清理」，`docker ps -a` 无 `agw-acc-pg3`，`lsof` 无 18093，worktree 无 `desktop/node_modules` 软链。
- **FR-12**：WHEN T-4 证实 `persistShareLocked` 把长度大于 26 的 `device_id` 写入 `node_id` 导致落库失败，THEN 改为写入 `enterprise_edge_nodes.id`，并补回归测试；若落库成功则本条记为未触发。
  - AC-12.1 [persist-node-id]：`manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md`，触发时记录修复提交与 `go test ./internal/edge/... -count=1` 退出码 0；未触发时记录写明未触发。

- **NFR-1**：验证记录与仓库文件不含 PAT 明文；只出现 hash 前 12 位。
- **NFR-2**：不改桌面个人模式与 AGW-22 开关语义。
- **NFR-3**：缺陷修复必须带回归测试并单独提交。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | pg-migrate | REQ | T-1 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md | 15433 上 PG 就绪且 edge 表存在 |
| AC-2.1 | gateway-health | REQ | T-2 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md | `/healthz` 200 且 healthy |
| AC-3.1 | pat-fixture | REQ | T-3 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md | 员工 SSE hello；同事 connect 403 |
| AC-4.1 | register-self | REQ | T-4 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md | hosted_names 含 edg- |
| AC-4.2 | register-department | REQ | T-4 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md | caller_scope 变为 department |
| AC-4.3 | expires-at | REQ | T-4 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md | 有效期字段可核对或 persist 失败被记录 |
| AC-5.1 | peer-allow-department | REQ | T-5 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md | 同事 echo 返回 acc03-ping |
| AC-5.2 | peer-deny-self | REQ | T-5 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md | 同事调用被拒且 mcp:server_not_found |
| AC-6.1 | write-confirm | REQ | T-5 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md | pending 后 confirm 才执行 write_echo |
| AC-7.1 | offline-no-failover | REQ | T-6 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md | 断开后调用失败且不改派 |
| AC-8.1 | duplicate-result | REQ | T-6 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md | 第二次回执 409 duplicate_result |
| AC-9.1 | desktop-vitest | REQ | T-7 | desktop/src/components/settings/enterprise/enterprise-edge-status.test.ts::parses default disabled share state | 定向 vitest 退出码 0 |
| AC-10.1 | gui-downgrade | REQ | T-7 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md | GUI 做了或未验清单完整 |
| AC-11.1 | cleanup | REQ | T-8 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md | 容器、进程、软链已清除 |
| AC-12.1 | persist-node-id | REQ | T-9 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md | 落库失败则修复后 node_id 取自 nodes 主键；未失败则记录未触发 |

## 7. 测试命令

运行前：工作目录为本 worktree 根 `/Users/damon/myWork/agx-acc3-desktop`。确认 `lsof -nP -iTCP:15433 -sTCP:LISTEN` 与 `lsof -nP -iTCP:18093 -sTCP:LISTEN` 无输出。Docker 使用已有 `postgres:16-alpine`。Python 使用 `/opt/miniconda3/bin/python`。

```bash
# T-1
docker rm -f agw-acc-pg3 >/dev/null 2>&1 || true
docker run -d --name agw-acc-pg3 -e POSTGRES_PASSWORD=postgres -e POSTGRES_USER=postgres -e POSTGRES_DB=agenticx -p 15433:5432 postgres:16-alpine
for i in $(seq 1 30); do docker exec agw-acc-pg3 pg_isready -U postgres -d agenticx && break; sleep 1; done
# 如 worktree 无 node_modules：
# ln -s /Users/damon/myWork/AgenticX/enterprise/node_modules enterprise/node_modules
# ln -s /Users/damon/myWork/AgenticX/enterprise/packages/db-schema/node_modules enterprise/packages/db-schema/node_modules
cd enterprise && DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:15433/agenticx' DATABASE_DIALECT=postgresql pnpm --filter @agenticx/db-schema db:migrate

# T-2
mkdir -p /tmp/agx-acc03-gw /tmp/agx-acc03-audit
cd /Users/damon/myWork/agx-acc3-desktop/enterprise/apps/gateway && go build -o /tmp/agx-acc03-gateway ./cmd/gateway
# 启动命令见 T-2，随后：
curl -sS -D - http://127.0.0.1:18093/healthz

# T-7 桌面 vitest（可临时软链 desktop/node_modules）
cd /Users/damon/myWork/agx-acc3-desktop/desktop && npm test -- src/components/settings/enterprise/enterprise-edge-status.test.ts src/components/settings/enterprise/EnterpriseWorkerPanel.test.tsx

# 缺陷修复后的回归（若改了 edge 包）
cd /Users/damon/myWork/agx-acc3-desktop/enterprise/apps/gateway && go test ./internal/edge/... ./internal/server/... ./internal/mcphost/... -count=1
```

超时：PG 等待 30 秒；网关 health 等待 20 秒；单次 MCP 调用 70 秒（大于网关 60 秒回执超时）；写确认等待 30 秒。

联调驱动脚本放 `/tmp`，不入库。夹具 `server.py` 入库。

### 7.1 完成判定

- 判定命令：`test -f docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md && grep -q 'ACC-03' docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md && grep -q '127.0.0.1:18093' docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md && grep -q 'agw-acc-pg3' docs/verification/2027-01-01-gateway-live-acceptance/acc-03-desktop-linkage.md`

退出码 0 只说明记录已落盘且含端口与容器名。实测项是否通过以记录正文逐条判定为准；有失败项则本包不得宣称通过。

## 8. 回滚方式

停掉 `/tmp/agx-acc03-gateway` 进程。执行 `docker rm -f agw-acc-pg3`。删除 `/tmp/agx-acc03-home`、`/tmp/agx-acc03-secrets`、`/tmp/agx-acc03-gw`、`/tmp/agx-acc03-audit`、`/tmp/agx-acc03-gateway`。删除本包创建的 `node_modules` 软链。若有缺陷修复提交，回退那些提交。验证记录可保留。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/edge/**
enterprise/apps/gateway/internal/server/edge_handlers.go
enterprise/apps/gateway/internal/server/edge_handlers_test.go
agenticx/runtime/enterprise_edge_node.py
agenticx/runtime/enterprise_worker.py
tests/test_enterprise_edge_node.py
desktop/src/components/settings/enterprise/**
docs/verification/**
.cursor/plans/2027-01-01-acc-03-desktop-linkage.plan.md
.cursor/plans/pending/2027-01-01-acc-03-desktop-linkage.plan.md
.cursor/plans/2027-01-01-enterprise-gateway-live-acceptance.plan.md
```

- 不得碰的文件或函数：桌面个人模式 MCP 对话路径；`GATEWAY_MCP_TOOL_EGRESS` / `MA_RUNTIME_MCP_TOOL_EGRESS`；`desktop_device_auth`；`invokeTool` 内访问规则、配额、入参策略顺序；`agenticx/studio/server.py` 顶层 import 区；其它 worktree。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。
- `enterprise/apps/gateway/internal/mcphost/backend_edge.go` 仅当缺陷落在 edge 后端转发时才允许改；默认不改。若必须改，先停下来记入验证记录并视为越界，除非用户确认。

## 10. 观察到但未处理

- `GATEWAY_EDGE_NODE` 的 observe 与 enforce 在 `ModeFromEnv` 有定义，但 `manager.Call` 未见按 observe 放行的分支；本包固定 `enforce`，不在验收中改开关语义。
- persist 错误被忽略，内存路径仍可调用；落库失败必须在记录中单列，不得因调用成功而写成落库成功。
- 网关多副本会话亲和仍不在本包范围。

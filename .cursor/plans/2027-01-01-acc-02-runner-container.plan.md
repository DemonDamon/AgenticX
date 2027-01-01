# ACC-02 mcp-runner 真实容器部署与调用冒烟

Planned-with: grok-4.7-xhigh
Suggested-Impl-Model: grok-4.7-xhigh
Plan-Kind: sub
Parent-Plan: 2027-01-01-enterprise-gateway-live-acceptance
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/acc02-runner-container`，提交 `58c03208c83cec9fce50d7df1445e2a683074b68`，2027-01-01。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

在真实容器引擎上构建运行器镜像与最小 stdio 示例包，经运行器规格接口部署后完成 tools/list 与 tools/call，并用 docker inspect 核对容器约束；发现缺陷只做最小修复并留下验证记录。

## 2. 根因与证据

对应主规划差距 G-02：托管工具未在真实容器跑通过。AGW-25 完成记录写明单测全走假执行器，真容器验收延期。本包只做实机验证，不新增产品功能。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 运行器默认假执行器，只有 `MCP_RUNNER_EXECUTOR=compose` 才走本机容器命令 | `enterprise/apps/mcp-runner/cmd/mcp-runner/main.go` `main`，锚点 `cfg.Executor == "compose"` | 16 至 18 |
| 默认监听 `:8093`，本包改用 `MCP_RUNNER_ADDR=:18080` | `enterprise/apps/mcp-runner/internal/config/config.go` `Load`，锚点 `addr = ":8093"` | 16 至 19 |
| 允许前缀来自 `MCP_RUNNER_ALLOWED_IMAGE_PREFIXES`，空列表拒绝全部部署 | 同上 `Load`；`internal/source/allow.go` `AllowImage`，锚点 `mcp-runner:source_denied` | config 20 至 27；allow 11 至 28 |
| 规格强制 User `65532:65532`、只读根、内存 268435456、NanoCPUs 500000000、PidsLimit 128、NetworkMode `none`、Privileged false、CapDrop ALL、SecurityOpt `no-new-privileges:true` | `enterprise/apps/mcp-runner/internal/runtime/spec.go` `BuildSpec` | 101 至 186 |
| compose 执行器把规格译成 `docker create` 参数，含 `--read-only`、`--cap-drop ALL`、`--network` | `enterprise/apps/mcp-runner/internal/runtime/compose.go` `ComposeArgs`，锚点 `"--cap-drop", "ALL"` | 13 至 41 |
| `Stop` 只执行 `docker stop`，不执行 `docker rm` | 同上 `ComposeExecutor.Stop`，锚点 `c.run(ctx, "stop", runtimeID)` | 76 至 78 |
| 控制面要 `Authorization: Bearer`；`POST /v1/instances/{id}/mcp` 在非 running 返回 409 | `enterprise/apps/mcp-runner/internal/httpapi/server.go` `authorized`、`handleInstance`，锚点 `mcp-runner:not_running` | 36 至 39、119 至 136 |
| 日志接口对 env 值做精确替换为 `***`；GET 实例 JSON 不含 env | `enterprise/apps/mcp-runner/internal/instance/manager.go` `Logs`、`View` | 17 至 24、138 至 151 |
| stdio 桥每次 MCP 请求新 attach，写一行 JSON-RPC 再读一行 | `enterprise/apps/mcp-runner/internal/bridge/stdio.go` `RoundTrip` | 11 至 31 |
| 运行器镜像最终阶段是 distroless，镜像内没有容器引擎命令 | `enterprise/apps/mcp-runner/Dockerfile`，锚点 `gcr.io/distroless/static-debian12:nonroot` | 1 至 11 |
| 生产编排给运行器挂引擎套接字并设 `MCP_RUNNER_EXECUTOR=compose` | `enterprise/deploy/docker-compose/prod.yml` `mcp-runner` | 93 至 105 |
| 网关 `NewHost` 仅在数据库句柄非空时注册 remote-mcp | `enterprise/apps/gateway/internal/mcphost/host.go` `NewHost`，锚点 `h.backends[BackendRemoteMCP]` | 122 至 128 |
| 无数据库时 `lookupMCPServer` 直接 `mcp:server_not_found` | `enterprise/apps/gateway/internal/mcphost/registry.go` `lookupMCPServer`，锚点 `r.database == nil` | 56 至 59 |
| 文件注册表 `GATEWAY_MCP_SERVERS_FILE` 只服务 `/v1/mcp/{server_id}/*` 代理，不是托管入口 `/mcp/{server}/streamable-http` | `enterprise/apps/gateway/internal/mcp/loader.go` `NewLoader`；`internal/server/mcp_handlers.go` `registerMCPRoutes` | loader 49 至 51；handlers 28 至 31 |
| 内部鉴权要求 `MCP_RUNNER_URL_PREFIX` 与 URL 前缀匹配 | `enterprise/apps/gateway/internal/mcphost/backend_remote_mcp.go` `runnerURLAllowed` | 132 至 139 |

## 3. In scope / Out of scope

### In scope

- 写本子规划并激活。
- 构建运行器镜像 tag `agw-acc-runner/mcp-runner:acc02`。
- 在 `docs/verification/2027-01-01-gateway-live-acceptance/fixtures/sample-echo/` 新增最小 stdio MCP 示例（`initialize` / `tools/list` / `tools/call` 名为 `echo` 且回显参数）及其 Dockerfile，构建本地镜像 `agw-acc-runner/sample-echo:acc02`。
- 以允许前缀 `agw-acc-runner/` 启动运行器进程，部署该镜像，经运行器 `/v1/instances/{id}/mcp` 完成 initialize、tools/list、tools/call。
- 用 `docker inspect` 核对 User、ReadonlyRootfs、NetworkMode、Memory、NanoCpus、PidsLimit、Privileged、CapDrop、SecurityOpt。
- 注入运行时哨兵环境变量，触发会把该值写到容器日志的错误路径，检查 HTTP 响应与运行器日志接口均不出现哨兵原文。
- 停机后再调 MCP，确认明确失败；记录停机后容器是否仍存在。
- 时间允许时走网关托管入口 `/mcp/{server}/streamable-http` 做一次 tools/call；做不到则在记录写明缺口。
- 实机暴露的运行器缺陷做最小修复并补回归测试，单独提交。
- 写验证记录 `docs/verification/2027-01-01-gateway-live-acceptance/acc-02-runner-container.md`。
- 结束时删除本次容器与网络。

### Out of scope

- 不新增产品功能，不改已冻结的产品契约语义。
- 不改网关策略、配额、审计顺序，不改 `enterprise/apps/gateway/internal/mcphost/host.go`。
- 不做生产部署、容量压测、多副本。
- 不改任何默认开关缺省值；本包使用非缺省的执行器、监听地址与允许前缀，写入验证记录。
- 不占用迁移包端口 15432 / 13306，不占用桌面包端口 15433，不使用容器名 `agw-acc-pg` / `agw-acc-mysql` / `agw-acc-pg3`。
- 不把替身测试结果写成实机结论。
- 不把运行器直连 tools/call 写成网关全链已通过。
- 契约级问题只写入记录，不擅自改语义。停机是否删除容器以 AGW-25 的 `status=stopped` 与 MCP 409 为准；若容器仍在，记入偏离，不把 `Stop` 改成 `docker rm`。

## 4. 契约引用

实现主规划 C-01、C-02、C-03 中与本包相关的条目，原文照抄：

### C-01 并行隔离

- 迁移包容器名 `agw-acc-pg` / `agw-acc-mysql`，端口 15432 / 13306。
- 桌面包依赖的 PG 容器名 `agw-acc-pg3`，端口 15433。
- 运行器包容器与网络名一律以 `agw-acc-runner` 为前缀，端口从 18080 起自选并写进记录。
- 归属差距：G-01、G-02、G-03。
- 回滚开关：无（验证包无产品行为）。

本包自选：

| 用途 | 名称或端口 |
| --- | --- |
| 运行器监听 | `127.0.0.1:18080` |
| 网关监听（仅当走全链） | `127.0.0.1:18081` |
| 本包专用数据库（仅当走全链且需要库） | 容器名 `agw-acc-runner-pg`，端口 `18082` |
| 本包网络 | `agw-acc-runner-net` |
| 运行器镜像 | `agw-acc-runner/mcp-runner:acc02` |
| 示例镜像 | `agw-acc-runner/sample-echo:acc02` |
| 允许前缀 | `agw-acc-runner/` |
| 实例容器名 | 产品 `BuildSpec` 生成 `mcp-<instance_id>`。运行器后续 `start`/`inspect`/`attach` 使用该 runtimeID，因此本包不 rename。记录写明产品容器名；本包自建网络与额外容器一律带 `agw-acc-runner` 前缀 |

执行前检查 `18080`、`18081`、`18082` 未被占用。实例 `name` 字段用 `agw-acc-runner-echo`。

### C-02 证据格式

- 每包一份记录：`docs/verification/2027-01-01-gateway-live-acceptance/<包名>.md`，含环境版本（镜像 tag、提交号）、逐条命令、退出码、关键输出摘要、通过/失败判定、缺陷与修复提交号。
- 没有跑过的项写「未跑」并说明原因；不得把替身测试结果写成实机结论。
- 归属差距：G-01、G-02、G-03。
- 回滚开关：无。

本包记录文件名：`docs/verification/2027-01-01-gateway-live-acceptance/acc-02-runner-container.md`。哨兵原文不写入记录，只写「已检查不存在」。

### C-03 缺陷修复边界

- 只修验证暴露的缺陷：最小 diff、带回归测试、单独提交并引用本子规划。
- 历史迁移文件（本轮之前已发布的迁移）只报告问题不顺手改；本轮新增迁移（0093 及以后）有错可以修正，但必须保留 journal 编号可续跑（改内容时同步更新其测试期望，不改编号）。
- 归属差距：G-01、G-02、G-03。
- 回滚开关：无。

本包不碰迁移文件。运行器缺陷修复范围仅 `enterprise/apps/mcp-runner/**`。

### 关键决策与不变量

- 运行器以本机进程启动，环境变量 `MCP_RUNNER_EXECUTOR=compose`，这样进程能调用本机容器引擎。构建出的运行器镜像仍要 `docker run` 探测镜像内是否存在容器引擎命令；若生产编排路径因此无法创建工作负载，记为缺陷。
- 示例服务必须在 User `65532:65532`、只读根文件系统、`NetworkMode=none` 下仍能完成 stdio JSON-RPC。
- 网关全链只承认 `POST /mcp/<登记名>/streamable-http` 的 tools/call。`GATEWAY_MCP_SERVERS_FILE` 不能登记托管 remote-mcp。无数据库时 `NewHost` 不注册 remote-mcp，全链必须使用带库的真实网关进程，或在记录写明该缺口。
- 发现契约级问题停止改语义。

## 5. 改动清单

### T-1 构建运行器镜像与示例包

- 位置：新建 `docs/verification/2027-01-01-gateway-live-acceptance/fixtures/sample-echo/server.py`、同目录 `Dockerfile`；构建上下文为仓库根的运行器 Dockerfile `enterprise/apps/mcp-runner/Dockerfile`。
- 改之前：验证目录与示例夹具不存在。本机 `docker images` 无 `python:3.12-slim`、`golang:1.22-bookworm`、`gcr.io/distroless/static-debian12:nonroot`。
- 改之后：示例服务从 stdin 读换行 JSON-RPC，对 `initialize` 返回 protocolVersion `2024-11-05`，对 `tools/list` 返回工具名 `echo`，对 `tools/call` 且 `params.name=echo` 时把 `arguments` 原文放进 `content[0].text`。启动时若环境变量 `ACC02_SENTINEL` 非空，向 stderr 写一行包含该值的日志。Dockerfile 基础镜像优先 `python:3.12-slim`，缺失则拉取并在记录写明。设置 `PYTHONDONTWRITEBYTECODE=1`，`USER` 不强制（运行器会覆盖为 `65532:65532`）。构建命令：

```bash
docker build -f enterprise/apps/mcp-runner/Dockerfile -t agw-acc-runner/mcp-runner:acc02 .
docker build -t agw-acc-runner/sample-echo:acc02 docs/verification/2027-01-01-gateway-live-acceptance/fixtures/sample-echo
```

### T-2 按规格部署并桥接 MCP

- 位置：运行器 `POST /v1/instances`、`POST /v1/instances/{id}/start`、`POST /v1/instances/{id}/mcp`。部署体使用镜像 `agw-acc-runner/sample-echo:acc02`，`name` 为 `agw-acc-runner-echo`，`env` 含哨兵键。允许前缀只放行 `agw-acc-runner/`。
- 改之前：没有真实容器实例。
- 改之后：创建返回 201 且正文无 env 值；start 后 `status=running`；依次 POST initialize、notifications/initialized、tools/list、tools/call。tools/list 的 result.tools 含 `echo`；tools/call 的 text 含调用参数 `acc02-echo-probe`。外部镜像 `ubuntu:24.04` 部署返回 400 且错误含 `mcp-runner:source_denied`。

运行器启动命令：

```bash
MCP_RUNNER_ADDR=127.0.0.1:18080 \
MCP_RUNNER_EXECUTOR=compose \
MCP_RUNNER_ALLOWED_IMAGE_PREFIXES=agw-acc-runner/ \
MCP_RUNNER_INTERNAL_TOKEN="\$ACC02_RUNNER_TOKEN" \
go run ./cmd/mcp-runner
```

工作目录 `enterprise/apps/mcp-runner`。内部令牌只放进程环境，不写进仓库与记录。

### T-3 用 docker inspect 核对容器约束

- 位置：实例启动后执行 `docker inspect`。产品容器名锚点 `specName = "mcp-" + id`（`spec.go` `BuildSpec`）。
- 改之前：约束只在假执行器与 `ComposeArgs` 单测中断言。
- 改之后：对运行中容器断言：
  - `.Config.User` 等于 `65532:65532`
  - `.HostConfig.ReadonlyRootfs` 等于 `true`
  - `.HostConfig.NetworkMode` 等于 `none`
  - `.HostConfig.Memory` 等于 `268435456`
  - `.HostConfig.NanoCpus` 等于 `500000000`
  - `.HostConfig.PidsLimit` 等于 `128`
  - `.HostConfig.Privileged` 等于 `false`
  - `.HostConfig.CapDrop` 含 `ALL`
  - `.HostConfig.SecurityOpt` 含 `no-new-privileges:true`
  任一不符即缺陷。

### T-4 哨兵脱敏

- 位置：部署 `env.ACC02_SENTINEL`；示例进程把该值写到 stderr；`GET /v1/instances/{id}`、`GET /v1/instances/{id}/logs`、部署响应、MCP 响应。
- 改之前：脱敏只在假执行器日志用例覆盖。
- 改之后：上述 HTTP 正文均不得出现哨兵原文；日志接口若含该行则原文被替换为 `***`。记录只写「已检查不存在」。

### T-5 停机后 MCP 明确失败并清理

- 位置：`POST /v1/instances/{id}/stop` 之后再次 `POST /v1/instances/{id}/mcp`。
- 改之前：假执行器测试 `TestMCPRejectedWhenStopped` 断言 409。
- 改之后：停机接口 200 且 `status=stopped`；再次 MCP 返回 409 且错误含 `mcp-runner:not_running`，不得返回 echo 成功正文。随后 `docker inspect` 记录容器是否仍存在。结束时 `docker rm -f` 本次实例容器、删除 `agw-acc-runner-net` 以及本包拉起的其它 `agw-acc-runner*` 容器。示例镜像可保留，记录写明保留的 tag。

### T-6 网关托管入口全链

- 位置：网关 `POST /mcp/{server}/streamable-http`。登记 `backend_type=remote-mcp`，`backend_config.url=http://127.0.0.1:18080/v1/instances/<id>/mcp`，`transport=streamable-http`，`auth_mode=internal`。网关环境 `GATEWAY_MCP_HOSTING=on`、`MCP_RUNNER_URL_PREFIX=http://127.0.0.1:18080`、`GATEWAY_EGRESS_ALLOWLIST=127.0.0.1`、`MCP_RUNNER_INTERNAL_TOKEN` 与运行器相同。
- 改之前：全链未在真实容器实例上跑过。文件注册表不能写入 `mcp_servers`。
- 改之后：若能拉起带库网关并完成 JWT 调用，则 tools/call 返回含 `acc02-echo-probe` 的结果。若缺库、缺迁移或缺签名密钥导致无法登记，记录写「未跑」和具体缺口，不得用运行器直连结果代替。

### T-7 缺陷最小修复、回归与记录

- 位置：仅当 T-1 至 T-6 暴露运行器缺陷时修改 `enterprise/apps/mcp-runner/**`，并在对应 `*_test.go` 增加回归。验证记录写到 `docs/verification/2027-01-01-gateway-live-acceptance/acc-02-runner-container.md`。
- 改之前：无本包验证记录。
- 改之后：记录含镜像 tag、命令与退出码、inspect 关键字段、哨兵检查「已检查不存在」、逐项通过或失败、修复提交号。运行器单测 `go test ./... -count=1` 保持通过。

预判但须实机确认的缺陷候选（确认前不改代码）：

1. `compose.go` `AttachStdio` 使用 `docker attach`，且 `manager.go` `MCP` 每次请求 `defer stdio.Close()`。若第一次 initialize 后容器 stdio 断开，后续 tools/list 失败，则属缺陷。
2. 运行器最终镜像无容器引擎命令，而生产编排设置 compose 执行器并挂引擎套接字。若镜像内无法执行创建命令，则属缺陷。
3. 示例进程在只读根或非 root 下无法启动，先修示例夹具，不改运行器契约。

## 6. FR / NFR / AC

- FR-1：WHEN 运行器镜像与示例镜像按本包 tag 构建完成，THEN 两条 `docker build` 退出码为 0，且 `docker image inspect` 能读到对应 tag。
  - AC-1.1 [build-runner-image]：`manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-02-runner-container.md` 记录运行器镜像构建命令、退出码与 tag `agw-acc-runner/mcp-runner:acc02`。
  - AC-1.2 [build-sample-image]：同一记录文件另起一行场景 `build-sample-image`，记录示例镜像构建命令、退出码、tag `agw-acc-runner/sample-echo:acc02`，以及基础镜像是否拉取。
- FR-2：WHEN 运行器以允许前缀 `agw-acc-runner/` 部署示例镜像并 start，THEN 经 `/mcp` 完成 tools/list 与 tools/call，返回工具名 `echo` 且 call 结果含参数 `acc02-echo-probe`。
  - AC-2.1 [deploy-and-list]：记录文件场景 `deploy-and-list`，断言创建 201、start 后 running、tools/list 含 `echo`。
  - AC-2.2 [tools-call-echo]：记录文件场景 `tools-call-echo`，断言 tools/call 正文含 `acc02-echo-probe`。
  - AC-2.3 [deny-foreign-image]：记录文件场景 `deny-foreign-image`，断言部署 `ubuntu:24.04` 返回 400 且正文含 `mcp-runner:source_denied`。
- FR-3：WHEN 对运行中实例容器执行 docker inspect，THEN User、只读根、网络 none、内存、CPU、pids、privileged、cap drop、security opt 全部符合 AGW-25 规格表。
  - AC-3.1 [inspect-user-readonly]：记录文件场景 `inspect-user-readonly`，断言 User=`65532:65532` 且 ReadonlyRootfs=`true`。
  - AC-3.2 [inspect-network-priv-caps]：记录文件场景 `inspect-network-priv-caps`，断言 NetworkMode=`none`、Privileged=`false`、CapDrop 含 ALL、SecurityOpt 含 `no-new-privileges:true`。
  - AC-3.3 [inspect-resource-limits]：记录文件场景 `inspect-resource-limits`，断言 Memory=`268435456`、NanoCpus=`500000000`、PidsLimit=`128`。
- FR-4：WHEN 部署注入哨兵环境变量并触发容器日志写出该值，THEN 部署响应、实例查询、MCP 响应与日志接口正文均不出现哨兵原文。
  - AC-4.1 [sentinel-absent]：记录文件场景 `sentinel-absent`，只写「已检查不存在」，不写哨兵原文。
- FR-5：WHEN 实例 stop 之后再次调用 `/mcp`，THEN 返回 409 且错误含 `mcp-runner:not_running`，响应不是 echo 成功正文。
  - AC-5.1 [stop-then-mcp-fails]：记录文件场景 `stop-then-mcp-fails`，断言停机后 MCP 明确失败，并记录容器是否仍存在。
- FR-6：WHEN 网关把该运行器实例登记为 remote-mcp 且请求托管入口 tools/call，THEN 返回含 `acc02-echo-probe` 的结果；若前置条件不具备，THEN 记录写未跑与缺口。
  - AC-6.1 [gateway-tools-call]：记录文件场景 `gateway-tools-call`，写明走了网关入口或未跑原因。
- FR-7：WHEN 实机步骤结束，THEN 验证记录存在，本次 `agw-acc-runner` 容器与网络已删除，运行器单测退出码为 0。
  - AC-7.1 [record-and-cleanup]：记录文件场景 `record-and-cleanup`，断言记录文件存在、清理命令已执行、`go test ./... -count=1` 在 `enterprise/apps/mcp-runner` 退出码 0。
- NFR-1：本包容器与网络名以 `agw-acc-runner` 为前缀，运行器端口 18080；不改网关策略、配额、审计顺序。
- NFR-2：哨兵原文不进入仓库文件与验证记录。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | build-runner-image | REQ | T-1 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-02-runner-container.md | 运行器镜像构建退出码 0 且 tag 可 inspect |
| AC-1.2 | build-sample-image | REQ | T-1 | manual:docs/verification/2027-01-01-gateway-live-acceptance/fixtures/sample-echo/Dockerfile | 示例镜像构建退出码 0 且 tag 为 agw-acc-runner/sample-echo:acc02 |
| AC-2.1 | deploy-and-list | REQ | T-2 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-02-runner-container.md | 创建 201 且 tools/list 含 echo |
| AC-2.2 | tools-call-echo | REQ | T-2 | manual:docs/verification/2027-01-01-gateway-live-acceptance/fixtures/sample-echo/server.py | tools/call 回显参数 acc02-echo-probe |
| AC-2.3 | deny-foreign-image | REQ | T-2 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-02-runner-container.md | 外部镜像部署 400 且 source_denied |
| AC-3.1 | inspect-user-readonly | REQ | T-3 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-02-runner-container.md | User 为 65532:65532 且只读根为 true |
| AC-3.2 | inspect-network-priv-caps | REQ | T-3 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-02-runner-container.md | 网络 none、非 privileged、CapDrop ALL、no-new-privileges |
| AC-3.3 | inspect-resource-limits | REQ | T-3 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-02-runner-container.md | 内存 268435456、NanoCpus 500000000、PidsLimit 128 |
| AC-4.1 | sentinel-absent | REQ | T-4 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-02-runner-container.md | 响应与日志已检查不存在哨兵原文 |
| AC-5.1 | stop-then-mcp-fails | REQ | T-5 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-02-runner-container.md | 停机后 MCP 返回 409 且非假成功 |
| AC-6.1 | gateway-tools-call | REQ | T-6 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-02-runner-container.md | 网关入口 tools/call 成功或写明未跑缺口 |
| AC-7.1 | record-and-cleanup | REQ | T-7 | manual:docs/verification/2027-01-01-gateway-live-acceptance/acc-02-runner-container.md | 记录齐全、容器网络已删、运行器单测通过 |

## 7. 测试命令

准备：确认 Docker 可用；确认端口 18080 空闲；内部令牌与哨兵只放当前 shell 环境。

```bash
# 端口占用检查，有输出则先停手并改记录
lsof -nP -iTCP:18080 -sTCP:LISTEN || true
docker info >/dev/null

# 构建
docker build -f enterprise/apps/mcp-runner/Dockerfile -t agw-acc-runner/mcp-runner:acc02 .
docker build -t agw-acc-runner/sample-echo:acc02 docs/verification/2027-01-01-gateway-live-acceptance/fixtures/sample-echo

# 运行器单测（替身层，不得写成实机结论）
cd enterprise/apps/mcp-runner && go test ./... -count=1 && go vet ./...
```

实机步骤的 curl 与 inspect 命令以验证记录逐条抄录为准，超时 30 秒。

### 7.1 完成判定

- 判定命令：`test -f docs/verification/2027-01-01-gateway-live-acceptance/acc-02-runner-container.md && grep -q '判定：通过' docs/verification/2027-01-01-gateway-live-acceptance/acc-02-runner-container.md && cd enterprise/apps/mcp-runner && go test ./... -count=1`

退出码 0 表示记录文件存在、文内实测项判定为通过、运行器单测通过。任一项失败则退出码非 0。网关全链若未跑，记录必须写「未跑」及原因，且不得因此把整包标成通过，除非记录明确写「运行器实机项通过，网关全链未跑」。此时完成判定改为记录含「运行器实机项通过」且单测退出码 0。

## 8. 回滚方式

停止本包运行器进程。删除容器与网络：

```bash
docker rm -f agw-acc-runner agw-acc-runner-pg agw-acc-runner-gw || true
docker rm -f "mcp-<本次 instance_id>" || true
docker network rm agw-acc-runner-net || true
```

只删除本次记录里写下的实例容器名。若本包做过运行器缺陷修复，回退对应提交。示例镜像 `agw-acc-runner/sample-echo:acc02` 与运行器镜像 `agw-acc-runner/mcp-runner:acc02` 可保留。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/mcp-runner/**
docs/verification/**
.cursor/plans/2027-01-01-acc-02-runner-container.plan.md
.cursor/plans/pending/2027-01-01-acc-02-runner-container.plan.md
```

- 不得碰的文件或函数：`enterprise/apps/gateway/internal/mcphost/host.go` 的配额、策略、审计顺序；`enterprise/apps/gateway/internal/relay/**`；`enterprise/packages/db-schema/**`；其它 worktree。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

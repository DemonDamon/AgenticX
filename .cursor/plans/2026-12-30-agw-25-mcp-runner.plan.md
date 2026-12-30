# AGW-25 把本地 MCP 包托管成远程服务

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw25-mcp-runner`，提交 `269faa96d`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

管理员把允许来源内的本地工具包交给独立运行器拉起为隔离容器；网关只把已登记实例当作现有远程工具后端转发，策略、配额、审计仍走现有托管链路。

## 2. 根因与证据

对应主规划 B-07、AGW-25。现状能托管远程 HTTP 工具服务和 OpenAPI 后端，不能把本地包变成远程服务。网关进程不得执行第三方代码。

主规划 AGW-25 原文要点：

- 落点：独立的 MCP 运行器服务；管理台部署表单；网关注册为远程后端。不在网关进程内执行第三方代码。
- FR-1 支持镜像和 JSON 启动配置（`command` + `args`）。包来源限于管理员允许的仓库，离线环境可用内部镜像源。
- FR-2 每个服务独立容器、非 root、只读根文件系统、资源上限、出站允许列表；密钥运行时注入。
- FR-3 提供启动、停止、版本、健康状态和日志；日志脱敏。
- AC：恶意样例包不能读其他服务密钥、访问元数据地址或突破资源上限；断外网时从内部镜像源部署成功。
- 规划要求：需要安全复核。第一版只支持 compose 和 K8s，不做缩容到零。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 托管后端只有 echo / openapi / remote-mcp；未知类型直接报错 | `enterprise/apps/gateway/internal/mcphost/backend.go` `NewBackend`，锚点 `mcphost: unsupported backend_type` | 15 至 25 |
| 有数据库时 Host 注册 remote-mcp，HTTP 客户端走出站守护 | `enterprise/apps/gateway/internal/mcphost/host.go` `NewHost`，锚点 `h.backends[BackendRemoteMCP] = NewRemoteMCPBackend` | 62 至 66 |
| remote-mcp 解析四键，缺 `connection_id` 即失败 | `enterprise/apps/gateway/internal/mcphost/backend_remote_mcp.go` `remoteConfig`，锚点 `connection_id missing` | 89 至 113 |
| remote-mcp 解析凭据必须走连接器 OAuth 定义 | 同上 `resolve`，锚点 `def.Auth.Type != connectorapi.AuthType("oauth2")` | 128 至 149 |
| 上游 RPC 固定带 `Authorization: Bearer` | 同上 `doRPC`，锚点 `req.Header.Set("Authorization", "Bearer "+token)` | 588 至 593 |
| 网关只从 `mcp_servers` 按租户+名称解析已启用服务 | `enterprise/apps/gateway/internal/mcphost/registry.go` `GetByName`，锚点 `WHERE tenant_id = ? AND name = ? AND status = 'active'` | 26 至 48 |
| 注册表列表同样只读 `mcp_servers` | 同上 `ListActive` | 67 至 75 |
| 工具调用在 `invokeTool` 内走配额、策略后再进 backend，成功失败都写审计 | `enterprise/apps/gateway/internal/mcphost/host.go` `invokeTool` | 200 至 233 |
| `mcp_servers.backend_type` / `backend_config` 已能登记远程后端，无需新主表 | `enterprise/packages/db-schema/src/schema/mcp-servers.ts` `mcpServers` | 16 至 17 |
| 网关只认 `published_version_id` 指向的已发布版本 | `enterprise/packages/db-schema/src/schema/mcp-server-versions.ts` 注释 | 6 |
| 管理台创建接口接受 `backendType` 与 `backendConfig` | `enterprise/apps/admin-console/src/app/api/admin/mcp-servers/route.ts` POST | 20 至 46 |
| 管理台新建表单目前只提交 name 与 backendType，默认 openapi | `enterprise/apps/admin-console/src/app/admin/_sections/mcp-servers.tsx` `createServer`，锚点 `backendType, displayName` | 307 至 325 |
| 出站守护默认 audit；元数据地址一律拦截 | `enterprise/apps/gateway/internal/egress/guard.go` `ModeFromEnv`、`Decide` | 47 至 68 |
| 企业 Go 服务惯例是独立 module：gateway 与 edge-agent 各自 `go.mod` | `enterprise/apps/gateway/go.mod`、`enterprise/apps/edge-agent/go.mod` | 1 |
| 生产编排以 compose 服务块加入 backbone 网络；集群清单按 Deployment + ClusterIP | `enterprise/deploy/docker-compose/prod.yml` `gateway-a`；`enterprise/deploy/gateway/deployment.yaml` | prod 27 至 51；deployment 1 至 31 |
| 仓库没有 `enterprise/apps/mcp-runner/` | 目录不存在 | 起草时核对 |

因此：运行器必须是独立进程；网关继续只认 `backend_type=remote-mcp`；现有 remote-mcp 强制 OAuth `connection_id`，托管实例没有连接器凭据，必须增加内部鉴权分支，且仅当 URL 落在运行器允许前缀内才走该分支。

## 3. In scope / Out of scope

### In scope

- 新建独立 Go module `enterprise/apps/mcp-runner/`：控制面 HTTP、数据面 Streamable HTTP 转发、stdio 桥、来源校验、容器规格、可注入执行器、假执行器、脱敏。
- 网关 `backend_remote_mcp.go` 增加 `auth_mode=internal`：跳过连接器 OAuth，改用进程环境中的内部令牌；URL 必须匹配运行器前缀。
- 管理台 MCP 托管页最小表单：镜像或 JSON 启动配置、启动、停止、状态；中文文案；管理台服务端转发到运行器，浏览器不持有内部令牌。
- compose 与集群清单增加运行器服务；网关出站允许列表加入运行器主机名。
- 单测全部使用假执行器，禁止真的创建容器。

### Out of scope

- 在网关进程内拉起第三方进程、解释器或容器。
- 修改 `host.go` 的配额、策略、审计顺序与 `invokeTool`。
- 新建第二套 MCP 主表（主规划 K-6）。
- 缩容到零、按调用拉起、多副本会话粘滞。
- 管理台日志检索页、资源滑条、出站允许列表可视化编辑、版本对比。这些延期，运行器接口仍提供脱敏日志。
- 把 remote-mcp 存量 OAuth 路径改成内部令牌。
- AGW-22 凭据不回运行时、AGW-24 工具集、AGW-26 用户委托。
- 主规划第 9 节非目标：不增加第二套数据面网关，不做缩容到零。

### 第一版收窄（相对主规划 AGW-25）

| 主规划条目 | 第一版做法 | 原因 |
| --- | --- | --- |
| 独立运行器 + 网关远程后端 | 运行器独立进程；网关只登记 `remote-mcp`，URL 指向运行器转发口 | 与现有托管链路一致，网关不执行包代码 |
| FR-1 镜像与 JSON 启动配置 | 两种都收；JSON 必须同时给出允许前缀内的 `image`，`command`+`args` 覆盖镜像默认入口 | 没有镜像就无法构造隔离容器 |
| FR-1 允许仓库 / 内部镜像源 | 运行器启动时读取允许前缀列表；空列表拒绝全部部署 | 失败关闭，避免任意来源拉取 |
| FR-2 容器约束 | 规格生成器强制非 root、只读根、CPU/内存上限、默认无出站网络、丢弃全部能力；假执行器断言规格 | 单测不起真容器 |
| FR-2 出站允许列表 | 默认 `NetworkMode=none`；仅当部署请求给出允许主机且运行器配置了隔离网络名时改挂该内部网络 | 无网络时 stdio 桥仍可工作 |
| FR-3 启动停止版本健康日志 | 运行器控制面全部提供；管理台只做启停与状态 | 用户要求管理台最小表单 |
| 主规划 AC 恶意包与断外网 | 用假执行器与来源前缀测试覆盖密钥隔离、元数据地址、资源上限、内部源前缀；真容器与真断网验收延期 | 本环境不做真容器验收 |
| 第一版只支持 compose 和集群 | 同时提供 compose 服务块与集群 Deployment/Service 清单；执行器接口可注入，生产默认 compose 命令执行器 | 与主规划部署面一致 |
| 安全复核 | 本子规划把安全边界写成 FR/AC；独立人工复核另排 | 实施模型不能兼任验收人 |

### 运行器边界

- 运行器是独立服务进程，监听控制口与转发口。默认控制口 `:8093`。
- 网关只把运行器实例登记为 `backend_type=remote-mcp`，`backend_config.url` 指向 `http://<runner-host>:8093/v1/instances/<id>/mcp`。
- 网关进程不创建容器、不执行 `command`、不挂载容器运行时套接字。
- 管理台浏览器只打管理台自己的 `/api/admin/mcp-hosted/*`；内部令牌只存在于管理台与运行器、网关与运行器的服务端环境。
- 未写入 `mcp_servers` 且 `status=active` 的运行器实例，网关 `GetByName` / `ListActive` 都不可见。

### 包来源限制

- 允许前缀来自运行器环境变量，逗号分隔，例如 `registry.internal/`。
- 镜像引用去掉空白后必须以前缀之一开头；大小写敏感；禁止 `://`、禁止 `@` 以外的额外协议。
- 允许列表为空：任何部署返回 `mcp-runner:source_denied`。
- JSON 启动配置里的 `image` 走同一套前缀校验。
- `command` 必须是不含空白、不含 `..`、不含 shell 元字符的单一可执行名或绝对路径；`args` 为字符串数组。禁止把整段 shell 脚本塞进 `command`。

### 容器约束

每个实例一份 `ContainerSpec`，由 `BuildSpec` 生成，执行器只消费该结构：

| 字段 | 固定值或规则 |
| --- | --- |
| User | `65532:65532` |
| ReadonlyRootfs | `true` |
| MemoryBytes | 默认 `268435456`，请求可下调，不可为 0，不可超过运行器上限 `536870912` |
| NanoCPUs | 默认 `500000000`，不可为 0，不可超过 `1000000000` |
| PidsLimit | `128` |
| NetworkMode | 默认 `none`；禁止 `host` |
| Privileged | `false` |
| CapDrop | `ALL` |
| SecurityOpt | `no-new-privileges:true` |
| Binds | 默认空；仅当 `writable_work=true` 时增加一块实例专用工作卷，挂到 `/work` |
| Env | 仅部署请求给出的密钥键值，启动时注入；Inspect/日志/HTTP 响应不得回传值 |
| ExtraHosts | 空；禁止写入元数据地址 |

生产 compose 执行器把上述字段译成创建参数；单测只断言假执行器收到的 `ContainerSpec` 与译出的参数切片，不调用真实容器引擎。

### 安全边界对照主规划 FR

| 主规划 | 本规划落点 | 拒绝或保护行为 |
| --- | --- | --- |
| FR-1 来源限制 | FR-2、AC-2.1、AC-2.2 | 非允许前缀与空允许列表一律拒绝 |
| FR-1 内部镜像源 | FR-2、AC-2.3 | `registry.internal/` 前缀在允许列表内则接受，不访问公网源 |
| FR-2 独立容器 | FR-3、AC-3.1 | 每个实例独立 `ContainerSpec.Name` |
| FR-2 非 root | FR-3、AC-3.2 | User 固定 `65532:65532` |
| FR-2 只读根 | FR-3、AC-3.3 | ReadonlyRootfs 为 true；可写时仅 `/work` 卷 |
| FR-2 资源上限 | FR-3、AC-3.4 | 内存或 CPU 为 0、超上限则拒绝 |
| FR-2 出站允许列表 | FR-3、AC-3.5、AC-3.6 | 默认无网络；`host` 网络与元数据 ExtraHosts 拒绝 |
| FR-2 密钥运行时注入 | FR-4、AC-4.1、AC-4.2 | 响应与日志无密钥明文 |
| FR-3 生命周期与日志脱敏 | FR-5 | 启停状态健康日志接口；日志替换密钥 |
| 不在网关内执行第三方代码 | FR-6、NFR-1 | 网关只 HTTP 转发到运行器 |
| 未登记不可发现 | FR-7 | 网关注册表查不到未写入的名称 |
| 管理台最小表单 | FR-8 | 中文；不出现内部路径与环境变量名 |

## 4. 契约引用

本子规划不改主规划第 5 节 C-01 至 C-06 的字段名。K-6：继续复用 `mcp_servers` / `mcp_server_versions`，不新建 MCP 主表。运行器实例状态留在运行器进程内。K-4 的 `off|observe|enforce` 不适用于本条：来源不在允许列表、容器规格非法、内部令牌缺失都直接拒绝。

实现主规划 AGW-25 的 FR-1 至 FR-3。网关发现与调用继续走现有 `ResolveServer` → `invokeTool` → `backend.CallTool`，不绕过策略、配额、审计。

### 4.1 运行器 HTTP 契约

控制面均要求头 `Authorization: Bearer <内部令牌>`。令牌来自运行器环境，不写进响应。

| 方法 | 路径 | 请求体要点 | 成功 | 失败 |
| --- | --- | --- | --- | --- |
| POST | `/v1/instances` | `name`，`image` 或 `launch.image`+`launch.command`+`launch.args`，可选 `env` 对象、`memory_bytes`、`nano_cpus`、`writable_work`、`egress_allow` 字符串数组 | 201，`{id,name,status,image,version}`，不含 env 值 | 400 来源或规格非法；401 无令牌 |
| POST | `/v1/instances/{id}/start` | 空 | 200，`status=running` | 404 |
| POST | `/v1/instances/{id}/stop` | 空 | 200，`status=stopped` | 404 |
| GET | `/v1/instances/{id}` | 无 | 200，状态与版本，不含 env 值 | 404 |
| GET | `/v1/instances/{id}/health` | 无 | 200，`{healthy:true\|false,status}` | 404 |
| GET | `/v1/instances/{id}/logs` | 无 | 200，`{lines:[...]}` 已脱敏 | 404 |
| POST | `/v1/instances/{id}/mcp` | MCP JSON-RPC | 200，JSON-RPC 结果 | 401/404/409 未运行 |
| GET | `/healthz` | 无 | 200 | 无 |

`version` 取镜像引用字符串。实例 `id` 为 26 位 Crockford 标识。

部署请求 JSON 形状：

```json
{
  "name": "echo-pack",
  "image": "registry.internal/mcp/echo:1",
  "launch": {
    "image": "registry.internal/mcp/echo:1",
    "command": "mcp-echo",
    "args": ["--stdio"]
  },
  "env": {"PACK_VALUE": "fixture-pack-value"},
  "memory_bytes": 268435456,
  "nano_cpus": 500000000,
  "writable_work": false,
  "egress_allow": []
}
```

`image` 与 `launch` 至少出现一个。两者都出现时以 `launch.image` 为准，且必须与顶层 `image` 相同或顶层省略。

### 4.2 网关 remote-mcp 内部鉴权契约

`backend_config` 新增可选键，不改存量四键语义：

| 键 | 内部模式取值 | 存量 OAuth 模式 |
| --- | --- | --- |
| `url` | 运行器转发口，必须匹配网关环境中的运行器 URL 前缀 | 上游 MCP URL |
| `transport` | `streamable-http` | 同左 |
| `auth_mode` | `internal` | 缺省或 `oauth` |
| `connection_id` | 内部模式必须为空 | 必填 |
| `connector_id` | 内部模式忽略 | 缺省沿用现逻辑 |

内部模式：

- `remoteConfig` 在 `auth_mode=internal` 时不要求 `connection_id`。
- `resolve` 不访问连接器存储；令牌取网关进程环境中的运行器内部令牌；令牌为空则返回现有「连接凭据不可用」。
- `url` 的 scheme+host+端口前缀必须等于配置的运行器前缀，否则 `remote-mcp backend: invalid url`。
- 会话键在内部模式使用 `tenant|name|internal`。
- 存量带 `connection_id` 的用例不得改断言。

网关出站仍使用 `NewHost` 已装配的出站守护客户端。运行器主机名必须出现在网关出站允许列表中，本规划把该主机名写入 compose 与集群环境样例，不关闭出站守护。

### 4.3 管理台登记契约

管理台 `POST /api/admin/mcp-hosted`：

1. 校验管理员 `provider:update`。
2. 把镜像或 JSON 启动配置转发给运行器 `POST /v1/instances`。
3. 成功后 `createMcpServer`：`backendType=remote-mcp`，`backendConfig={url, transport:"streamable-http", auth_mode:"internal"}`，`name` 用表单名称。
4. 响应只返回服务 id、名称、运行状态，不返回 env、内部令牌、运行器磁盘路径。

`POST /api/admin/mcp-hosted/{id}/start|stop` 与 `GET .../status` 只转发运行器，不改 `host.go`。

界面文案使用「镜像地址」「启动配置」「启动」「停止」「运行状态」。禁止在标签、占位符、toast 中写出环境变量名、套接字路径、内部 URL。

### 关键决策与不变量

- 独立 module，路径 `enterprise/apps/mcp-runner/go.mod`，module 名 `github.com/agenticx/enterprise/mcp-runner`。不把运行器做成 gateway 子命令，避免与「网关不执行第三方代码」冲突，也避免 gateway module 引入容器客户端。
- 容器内工具进程走标准输入输出上的换行 JSON-RPC；运行器做 HTTP 与 stdio 桥。容器内自带 HTTP 端口的镜像本期不做端口映射。
- 执行器接口：

```go
type Executor interface {
    Create(ctx context.Context, spec ContainerSpec) (runtimeID string, err error)
    Start(ctx context.Context, runtimeID string) error
    Stop(ctx context.Context, runtimeID string) error
    Inspect(ctx context.Context, runtimeID string) (InstanceStatus, error)
    Logs(ctx context.Context, runtimeID string) ([]string, error)
    AttachStdio(ctx context.Context, runtimeID string) (io.ReadWriteCloser, error)
}
```

- 单测注入 `FakeExecutor`。`FakeExecutor` 记录最后一次 `ContainerSpec` 与译码参数，用内存管道模拟 stdio。任何测试文件不得出现真实容器引擎客户端调用。
- 不改 `host.go`。
- 存量 remote-mcp OAuth 测试保持通过。

## 5. 改动清单

### T-1 运行器骨架、来源校验与部署拒绝

- 位置：新建 `enterprise/apps/mcp-runner/go.mod`、`cmd/mcp-runner/main.go`、`internal/source/allow.go`、`internal/httpapi/server.go`、`internal/config/config.go`。
- 改之前：目录不存在。
- 改之后：`AllowImage(ref string, prefixes []string) error`：空前缀或非匹配返回 `mcp-runner:source_denied`。`POST /v1/instances` 先校验来源再进入创建。无内部令牌返回 401。

### T-2 容器规格与假执行器

- 位置：新建 `internal/runtime/spec.go`、`internal/runtime/fake.go`、`internal/runtime/compose.go`、`internal/runtime/cluster.go`。
- 改之前：无规格生成。
- 改之后：`BuildSpec(req DeployRequest, limits Limits) (ContainerSpec, error)` 落实第 3 节容器约束表。`ComposeArgs(spec)` 产出参数切片供断言。`ClusterPod(spec)` 产出同等约束的 Pod 字段。`FakeExecutor` 实现 `Executor`。

### T-3 生命周期、stdio 桥、脱敏

- 位置：新建 `internal/instance/manager.go`、`internal/bridge/stdio.go`、`internal/redact/redact.go`。
- 改之前：无实例状态机。
- 改之后：创建成功后状态 `created`；start 后 `running`；stop 后 `stopped`。`/mcp` 在非 running 返回 409。日志接口对 `env` 的每个值做精确替换为 `***`。GET 实例 JSON 不含 `env` 键。

### T-4 网关内部鉴权转发

- 位置：`enterprise/apps/gateway/internal/mcphost/backend_remote_mcp.go` 的 `remoteMCPConfig`、`remoteConfig`（锚点 `connection_id missing`）、`resolve`（锚点 `b.store == nil`）、`sessionKey`。
- 改之前：一律要求 `connection_id` 与 OAuth 连接器。
- 改之后：`auth_mode=internal` 时校验 URL 前缀、读取内部令牌、跳过连接器。OAuth 路径保持原样。不改 `host.go`。

### T-5 未登记不可发现

- 位置：不改 `registry.go` 查询条件。新建网关测试：注册表无该名称时 `GetByName` 失败；运行器即使已有实例也不能让网关列出该名称。
- 改之前：发现只读 `mcp_servers`，但缺少钉住「运行器实例不等于已登记服务」的测试。
- 改之后：测试用假库或直接构造 `ServerRecord` 缺失场景，断言 `mcp:server_not_found`。

### T-6 管理台最小表单与转发接口

- 位置：新建 `enterprise/apps/admin-console/src/app/api/admin/mcp-hosted/route.ts`、`.../mcp-hosted/[id]/start/route.ts`、`.../stop/route.ts`、`.../status/route.ts`、`src/lib/mcp-hosted.ts`；修改 `src/app/admin/_sections/mcp-servers.tsx` 在创建区下方增加托管卡片；`messages/zh.json` 与 `messages/en.json` 的 `pages.admin.mcpServers` 增加中英键，中文为界面主文案。
- 改之前：创建只提交 name 与 backendType。
- 改之后：托管卡片含名称、镜像地址、启动配置文本框、创建并启动、停止、状态。失败 toast 用中文原因，不含内部路径。

### T-7 编排清单

- 位置：`enterprise/deploy/docker-compose/prod.yml` 增加 `mcp-runner` 服务；新建 `enterprise/deploy/gateway/mcp-runner.deployment.yaml` 与 `mcp-runner.service.yaml`；`enterprise/apps/mcp-runner/Dockerfile`。
- 改之前：无运行器服务。
- 改之后：运行器加入 `agenticx-backbone`；网关环境增加运行器 URL 前缀与出站允许主机名。运行器如需调用容器引擎，仅运行器容器挂载引擎套接字，网关容器不挂载。

## 6. FR / NFR / AC

- **FR-1**：WHEN 部署请求提供允许前缀内的镜像，或提供含允许镜像与 `command`+`args` 的 JSON 启动配置，THEN 运行器创建实例并返回 id 与 `created` 或随后 `running` 状态。
  - AC-1.1 [deploy-image]：`enterprise/apps/mcp-runner/internal/httpapi/server_test.go::TestDeployImageAccepted`，允许前缀 `registry.internal/`，POST 镜像 `registry.internal/mcp/echo:1`，断言 201 且 body 含 id、不含 env。
  - AC-1.2 [deploy-launch-json]：同文件 `TestDeployLaunchJSONAccepted`，POST `launch.command=mcp-echo` 与 `args=["--stdio"]` 及允许镜像，断言 201。
- **FR-2**：WHEN 镜像引用不匹配任何允许前缀，或允许列表为空，THEN 返回 400 且错误码 `mcp-runner:source_denied`，假执行器 Create 次数为 0。
  - AC-2.1 [deny-foreign-source]：`enterprise/apps/mcp-runner/internal/source/allow_test.go::TestRejectForeignImagePrefix`，前缀仅 `registry.internal/`，引用 `evil.example/malware:latest`，断言错误含 `mcp-runner:source_denied`。
  - AC-2.2 [deny-empty-allowlist]：同文件 `TestRejectWhenAllowlistEmpty`，前缀空切片，任意镜像均拒绝。
  - AC-2.3 [allow-internal-registry]：同文件 `TestAllowInternalRegistryPrefix`，引用 `registry.internal/mcp/echo:1` 返回 nil。
  - AC-2.4 [http-deny-foreign-source]：`enterprise/apps/mcp-runner/internal/httpapi/server_test.go::TestDeployRejectsForeignImage`，HTTP 部署外部镜像断言 400 且 FakeExecutor.Creates 为 0。
- **FR-3**：WHEN 运行器为实例生成容器规格，THEN 规格为非 root、只读根、内存与 CPU 为正且不超过上限、默认 NetworkMode 为 none、非 privileged、CapDrop 含 ALL；请求 host 网络或把元数据地址写入 ExtraHosts 时拒绝。
  - AC-3.1 [spec-isolated-name]：`enterprise/apps/mcp-runner/internal/runtime/spec_test.go::TestBuildSpecUsesUniqueName`，两个实例名不同则 `ContainerSpec.Name` 不同。
  - AC-3.2 [spec-nonroot]：同文件 `TestBuildSpecNonRoot`，断言 User 等于 `65532:65532`。
  - AC-3.3 [spec-readonly-root]：同文件 `TestBuildSpecReadOnlyRoot`，断言 ReadonlyRootfs 为 true；`writable_work=true` 时仅多一块 `/work` 卷。
  - AC-3.4 [spec-resource-limits]：同文件 `TestBuildSpecRejectsZeroOrOverLimitResources`，memory_bytes=0 或超过上限时返回错误。
  - AC-3.5 [spec-default-no-egress]：同文件 `TestBuildSpecDefaultNetworkNone`，断言 NetworkMode 为 `none`。
  - AC-3.6 [spec-reject-host-network-and-metadata]：同文件 `TestBuildSpecRejectsHostNetworkAndMetadataHost`，请求 NetworkMode host 或 ExtraHosts 含 `169.254.169.254` 时失败。
  - AC-3.7 [fake-executor-records-spec]：`enterprise/apps/mcp-runner/internal/runtime/fake_test.go::TestFakeExecutorRecordsSafeSpec`，部署后假执行器最后规格满足 AC-3.2 至 AC-3.5，且测试过程不启动真实容器。
- **FR-4**：WHEN 部署请求携带环境密钥，THEN 假执行器收到的规格 Env 含该键值，但 GET 实例、健康、日志与部署响应正文都不出现该密钥原文。
  - AC-4.1 [secret-absent-from-response]：`enterprise/apps/mcp-runner/internal/httpapi/server_test.go::TestDeployResponseOmitsSecret`，env `PACK_VALUE=fixture-pack-value`，断言响应不含 `fixture-pack-value`。
  - AC-4.2 [secret-redacted-in-logs]：同文件 `TestLogsRedactSecret`，假执行器日志行含 `fixture-pack-value`，GET logs 断言行内为 `***` 且不含原文。
  - AC-4.3 [secret-not-shared-across-instances]：`enterprise/apps/mcp-runner/internal/instance/manager_test.go::TestInstanceEnvIsolated`，实例 A 的密钥不出现在实例 B 的 Inspect 与日志接口。
- **FR-5**：WHEN 对已创建实例调用启动、停止、状态、健康、日志接口，THEN 状态按 created→running→stopped 变化，健康在 running 时为 true，日志已脱敏。
  - AC-5.1 [lifecycle-start-stop]：`enterprise/apps/mcp-runner/internal/httpapi/server_test.go::TestStartStopStatusHealth`，start 后 status=running 且 healthy=true，stop 后 status=stopped。
  - AC-5.2 [mcp-requires-running]：同文件 `TestMCPRejectedWhenStopped`，stopped 时 POST `/mcp` 返回 409。
- **FR-6**：WHEN 网关 `backend_config.auth_mode=internal` 且 URL 匹配运行器前缀，THEN remote-mcp 不要求 `connection_id`，用内部令牌访问假运行器完成 `tools/list`。
  - AC-6.1 [gateway-internal-list]：`enterprise/apps/gateway/internal/mcphost/backend_remote_mcp_internal_test.go::TestInternalAuthListsToolsWithoutConnectionID`，假运行器校验 Bearer 令牌后返回工具 `pack_echo`，断言 ListTools 含该名。
  - AC-6.2 [gateway-internal-rejects-foreign-url]：同文件 `TestInternalAuthRejectsURLOutsideRunnerPrefix`，URL 主机不是运行器前缀，断言错误含 `invalid url`。
  - AC-6.3 [oauth-path-unchanged]：`enterprise/apps/gateway/internal/mcphost/backend_remote_mcp_test.go::TestRemoteMCPListToolsDiscovery`，存量 OAuth 发现用例保持通过。
- **FR-7**：WHEN 运行器已创建实例但 `mcp_servers` 没有对应 active 行，THEN 网关按名称解析失败。
  - AC-7.1 [unregistered-not-found]：`enterprise/apps/gateway/internal/mcphost/runner_registry_test.go::TestUnregisteredRunnerNameNotFound`，Registry 在空库或无该行时 `GetByName` 返回 `mcp:server_not_found`。
- **FR-8**：WHEN 管理员打开 MCP 托管页，THEN 能看到中文「镜像地址」「启动配置」「启动」「停止」「运行状态」，页面源码与文案不含运行器环境变量名和套接字路径。
  - AC-8.1 [admin-copy-chinese]：`enterprise/apps/admin-console/src/lib/__tests__/mcp-hosted-copy.test.ts::TestHostedFormCopyIsChineseAndSafe`，读取 `messages/zh.json` 的托管键，断言含上述中文且不含内部路径片段与环境变量名。
  - AC-8.2 [admin-payload-omits-secrets]：同目录 `mcp-hosted.test.ts::TestHostedCreateResponseOmitsSecrets`，对响应整形函数输入含 env 的运行器 JSON，断言输出无 env 值。
- **FR-9**：WHEN 读取本仓库生产编排与集群清单，THEN 存在运行器服务，且网关服务定义不挂载容器引擎套接字。
  - AC-9.1 [compose-runner-present]：`enterprise/apps/mcp-runner/internal/runtime/deploy_manifest_test.go::TestProdComposeDeclaresRunnerWithoutGatewayEngineSocket`，读取 `enterprise/deploy/docker-compose/prod.yml`，断言含 `mcp-runner` 服务，且 `gateway-a` 段不含引擎套接字路径。
  - AC-9.2 [cluster-runner-present]：同文件 `TestClusterManifestDeclaresRunner`，读取 `enterprise/deploy/gateway/mcp-runner.deployment.yaml`，断言含运行器容器且 User 约束字段存在。
- **NFR-1**：不改 `host.go`；网关单测与运行器单测都不创建真实容器；存量 remote-mcp OAuth 与 demo echo 测试保持通过。
- **NFR-2**：管理台新增接口继续走 `requireAdminScope`；浏览器响应不含内部令牌。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | deploy-image | REQ | T-1 | enterprise/apps/mcp-runner/internal/httpapi/server_test.go::TestDeployImageAccepted | 允许镜像部署返回 201 且无 env |
| AC-1.2 | deploy-launch-json | REQ | T-1 | enterprise/apps/mcp-runner/internal/httpapi/server_test.go::TestDeployLaunchJSONAccepted | JSON 启动配置部署返回 201 |
| AC-2.1 | deny-foreign-source | REQ | T-1 | enterprise/apps/mcp-runner/internal/source/allow_test.go::TestRejectForeignImagePrefix | 外部镜像前缀被拒绝 |
| AC-2.2 | deny-empty-allowlist | REQ | T-1 | enterprise/apps/mcp-runner/internal/source/allow_test.go::TestRejectWhenAllowlistEmpty | 空允许列表拒绝任意镜像 |
| AC-2.3 | allow-internal-registry | REQ | T-1 | enterprise/apps/mcp-runner/internal/source/allow_test.go::TestAllowInternalRegistryPrefix | 内部镜像源前缀被接受 |
| AC-2.4 | http-deny-foreign-source | REQ | T-1 | enterprise/apps/mcp-runner/internal/httpapi/server_test.go::TestDeployRejectsForeignImage | HTTP 部署外部镜像 400 且未 Create |
| AC-3.1 | spec-isolated-name | REQ | T-2 | enterprise/apps/mcp-runner/internal/runtime/spec_test.go::TestBuildSpecUsesUniqueName | 不同实例规格名不同 |
| AC-3.2 | spec-nonroot | REQ | T-2 | enterprise/apps/mcp-runner/internal/runtime/spec_test.go::TestBuildSpecNonRoot | User 为 65532:65532 |
| AC-3.3 | spec-readonly-root | REQ | T-2 | enterprise/apps/mcp-runner/internal/runtime/spec_test.go::TestBuildSpecReadOnlyRoot | 只读根；可写时仅 /work 卷 |
| AC-3.4 | spec-resource-limits | REQ | T-2 | enterprise/apps/mcp-runner/internal/runtime/spec_test.go::TestBuildSpecRejectsZeroOrOverLimitResources | 零或超上限资源被拒绝 |
| AC-3.5 | spec-default-no-egress | REQ | T-2 | enterprise/apps/mcp-runner/internal/runtime/spec_test.go::TestBuildSpecDefaultNetworkNone | 默认 NetworkMode 为 none |
| AC-3.6 | spec-reject-host-network-and-metadata | REQ | T-2 | enterprise/apps/mcp-runner/internal/runtime/spec_test.go::TestBuildSpecRejectsHostNetworkAndMetadataHost | host 网络与元数据 ExtraHosts 被拒绝 |
| AC-3.7 | fake-executor-records-spec | REQ | T-2 | enterprise/apps/mcp-runner/internal/runtime/fake_test.go::TestFakeExecutorRecordsSafeSpec | 假执行器记录到安全规格 |
| AC-4.1 | secret-absent-from-response | REQ | T-3 | enterprise/apps/mcp-runner/internal/httpapi/server_test.go::TestDeployResponseOmitsSecret | 部署响应不含密钥原文 |
| AC-4.2 | secret-redacted-in-logs | REQ | T-3 | enterprise/apps/mcp-runner/internal/httpapi/server_test.go::TestLogsRedactSecret | 日志接口脱敏密钥 |
| AC-4.3 | secret-not-shared-across-instances | REQ | T-3 | enterprise/apps/mcp-runner/internal/instance/manager_test.go::TestInstanceEnvIsolated | 实例之间密钥不交叉出现 |
| AC-5.1 | lifecycle-start-stop | REQ | T-3 | enterprise/apps/mcp-runner/internal/httpapi/server_test.go::TestStartStopStatusHealth | 启停后状态与健康正确 |
| AC-5.2 | mcp-requires-running | REQ | T-3 | enterprise/apps/mcp-runner/internal/httpapi/server_test.go::TestMCPRejectedWhenStopped | 停止后转发口返回 409 |
| AC-6.1 | gateway-internal-list | REQ | T-4 | enterprise/apps/gateway/internal/mcphost/backend_remote_mcp_internal_test.go::TestInternalAuthListsToolsWithoutConnectionID | 内部模式无 connection_id 仍能列出工具 |
| AC-6.2 | gateway-internal-rejects-foreign-url | REQ | T-4 | enterprise/apps/gateway/internal/mcphost/backend_remote_mcp_internal_test.go::TestInternalAuthRejectsURLOutsideRunnerPrefix | 非运行器前缀 URL 被拒绝 |
| AC-6.3 | oauth-path-unchanged | REQ | T-4 | enterprise/apps/gateway/internal/mcphost/backend_remote_mcp_test.go::TestRemoteMCPListToolsDiscovery | 存量 OAuth 发现仍成功 |
| AC-7.1 | unregistered-not-found | REQ | T-5 | enterprise/apps/gateway/internal/mcphost/runner_registry_test.go::TestUnregisteredRunnerNameNotFound | 未登记名称解析失败 |
| AC-8.1 | admin-copy-chinese | REQ | T-6 | enterprise/apps/admin-console/src/lib/__tests__/mcp-hosted-copy.test.ts::TestHostedFormCopyIsChineseAndSafe | 中文文案且无内部路径与环境变量名 |
| AC-8.2 | admin-payload-omits-secrets | REQ | T-6 | enterprise/apps/admin-console/src/lib/__tests__/mcp-hosted.test.ts::TestHostedCreateResponseOmitsSecrets | 管理台整形结果不含密钥 |
| AC-9.1 | compose-runner-present | REQ | T-7 | enterprise/apps/mcp-runner/internal/runtime/deploy_manifest_test.go::TestProdComposeDeclaresRunnerWithoutGatewayEngineSocket | 生产编排含运行器且网关不挂引擎套接字 |
| AC-9.2 | cluster-runner-present | REQ | T-7 | enterprise/apps/mcp-runner/internal/runtime/deploy_manifest_test.go::TestClusterManifestDeclaresRunner | 集群清单含运行器容器 |

## 7. 测试命令

先写失败测试，确认红灯后再改生产代码。全量验收：

```bash
cd enterprise/apps/mcp-runner && go test ./... -count=1 && go vet ./...
cd enterprise/apps/gateway && go test ./internal/mcphost/... -count=1 && go vet ./internal/mcphost/...
pnpm -C enterprise --filter @agenticx/app-admin-console test -- src/lib/__tests__/mcp-hosted-copy.test.ts src/lib/__tests__/mcp-hosted.test.ts
pnpm -C enterprise --filter @agenticx/app-admin-console typecheck
```

分项命令：

```bash
cd enterprise/apps/mcp-runner && go test ./internal/source/... ./internal/runtime/... ./internal/httpapi/... ./internal/instance/... -count=1
cd enterprise/apps/gateway && go test ./internal/mcphost/... -run 'TestInternalAuth|TestUnregisteredRunnerNameNotFound|TestRemoteMCPBackendListAndCall|TestStreamableHTTPDemoEcho' -count=1
```

真容器与断外网部署不在本命令范围内。没有容器引擎时不得把未跑的真容器步骤写成已通过。

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/mcp-runner && go test ./... -count=1 && go vet ./... && cd ../gateway && go test ./internal/mcphost/... -count=1 && go vet ./internal/mcphost/...`

## 8. 回滚方式

回退本子规划对应提交，删除 `enterprise/apps/mcp-runner/` 与编排中的运行器服务，并恢复 `backend_remote_mcp.go` 的 OAuth 必填 `connection_id` 行为。无数据库迁移。已写入的 `auth_mode=internal` 登记行在回滚后将无法被旧网关解析，回滚前先停用这些 `mcp_servers` 行。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/mcp-runner/**
enterprise/apps/gateway/internal/mcphost/**
enterprise/apps/admin-console/src/app/admin/_sections/mcp-servers.tsx
enterprise/apps/admin-console/src/app/api/admin/mcp-hosted/**
enterprise/apps/admin-console/src/lib/mcp-hosted.ts
enterprise/apps/admin-console/src/lib/__tests__/mcp-hosted.test.ts
enterprise/apps/admin-console/src/lib/__tests__/mcp-hosted-copy.test.ts
enterprise/apps/admin-console/messages/zh.json
enterprise/apps/admin-console/messages/en.json
enterprise/deploy/docker-compose/prod.yml
enterprise/deploy/gateway/mcp-runner.deployment.yaml
enterprise/deploy/gateway/mcp-runner.service.yaml
```

- 不得碰：`enterprise/apps/gateway/internal/mcphost/host.go` 的配额、策略、审计顺序；`internal/relay/**`；`internal/virtualmodel/**`；`packages/db-schema/**`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

## 10. 观察到但未处理

- 管理台日志页、资源与出站允许列表的可视化配置延期。
- 真容器、元数据地址探测、资源上限突破与断外网拉取，需在有容器引擎的环境另做安全复核。
- 容器内自带 HTTP 端口、不走 stdio 的镜像本期不映射端口。
- 运行器多副本与实例状态共享未做；第一版单副本。
- 存量 remote-mcp 仍走连接器 OAuth，与内部模式并存。

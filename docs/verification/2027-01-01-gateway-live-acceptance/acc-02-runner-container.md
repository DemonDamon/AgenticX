# ACC-02 mcp-runner 真实容器冒烟

核对日期：2027-01-01  
分支：`feat/acc02-runner-container`  
基线提交：`58c03208c83cec9fce50d7df1445e2a683074b68`  
修复提交：`479578d18793a2c128b16c917fd20fadc8aa251a`  
规划：`.cursor/plans/2027-01-01-acc-02-runner-container.plan.md`

判定：通过

运行器实机项通过。网关托管入口全链已跑通。停机后容器按 AGW-25 保持 exited，不删除；再次 MCP 返回 409。容器化运行器以镜像默认 nonroot 访问引擎套接字失败，记为遗留，不改集群用户契约。

## 环境

| 项 | 值 |
| --- | --- |
| 容器引擎 | Docker Engine 28.4.0 / Client 28.4.0 |
| 运行器监听 | `127.0.0.1:18080` |
| 网关监听 | `127.0.0.1:18081` |
| 本包数据库 | 容器 `agw-acc-runner-pg`，端口 `18082`，镜像 `postgres:16-alpine`（本机已缓存） |
| 本包网络 | `agw-acc-runner-net` |
| 运行器镜像 | `agw-acc-runner/mcp-runner:acc02` `sha256:537d95aa4b95fadaa2be8da51851148c56b74312c54422abce1d0444d5a39a5f` |
| 示例镜像 | `agw-acc-runner/sample-echo:acc02` `sha256:78ea05a1df0ffef332c88f86879cece5229e4fec9d8a3875a65791a7fd9ff587` |
| 允许前缀 | `agw-acc-runner/` |
| 执行器 | `MCP_RUNNER_EXECUTOR=compose`（非缺省 `fake`） |
| 实例容器名 | 产品规格生成 `mcp-<instance_id>`，本包未 rename |

本机原先没有 `python:3.12-slim`、`golang:1.22-bookworm`。已拉取并记录：

- `python:3.12-slim` digest `sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76`，`docker pull` 退出码 0
- `golang:1.22-bookworm` digest `sha256:3d699e4d15d0f8f13c9195c0632a16702b8cbdece2955af1c23b37ae5d55a253`，退出码 0
- `gcr.io/distroless/static-debian12:nonroot` digest `sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab`，退出码 0
- 修复后构建运行器镜像另拉 `docker:27-cli` digest `sha256:851f91d241214e7c6db86513b270d58776379aacc5eb9c4a87e5b47115e3065c`，退出码 0

本机 HTTP 代理会把未绕过的 `127.0.0.1` 请求打成 502。后续 curl 一律 `--noproxy '*'`。

## 逐项结果

| 编号 | 项 | 结果 |
| --- | --- | --- |
| AC-1.1 | 构建运行器镜像 | 通过，退出码 0 |
| AC-1.2 | 构建示例镜像 | 通过，退出码 0 |
| AC-2.1 | 部署并 tools/list | 通过 |
| AC-2.2 | tools/call 回显参数 | 通过 |
| AC-2.3 | 拒绝外部镜像 | 通过，HTTP 400，`mcp-runner:source_denied` |
| AC-3.1 | inspect User / 只读根 | 通过 |
| AC-3.2 | inspect 网络 / privileged / cap / security opt | 通过 |
| AC-3.3 | inspect 内存 / CPU / pids | 通过 |
| AC-4.1 | 哨兵不出现在响应与日志接口 | 通过，已检查不存在 |
| AC-5.1 | 停机后再调 MCP | 通过，HTTP 409，`mcp-runner:not_running` |
| AC-6.1 | 网关 `/mcp/hosted-echo/streamable-http` tools/call | 通过 |
| AC-7.1 | 记录、清理、运行器单测 | 通过，`go test ./... -count=1` 退出码 0 |

## 命令与退出码

### 构建

```bash
docker build -f enterprise/apps/mcp-runner/Dockerfile -t agw-acc-runner/mcp-runner:acc02 .
# 首次退出码 0；修复 Dockerfile 后再次构建退出码 0

docker build -t agw-acc-runner/sample-echo:acc02 docs/verification/2027-01-01-gateway-live-acceptance/fixtures/sample-echo
# 退出码 0
```

夹具：`docs/verification/2027-01-01-gateway-live-acceptance/fixtures/sample-echo/server.py` 与同目录 `Dockerfile`。示例进程处理 `initialize`、`tools/list`、`tools/call`，工具名 `echo`，回显 `arguments`。

### 运行器进程

宿主机二进制监听 `127.0.0.1:18080`，`MCP_RUNNER_EXECUTOR=compose`。`GET /healthz` 退出码 0，正文 `ok`。

无令牌 `POST /v1/instances`：HTTP 401，`mcp-runner:unauthorized`。  
部署 `ubuntu:24.04`：HTTP 400，`mcp-runner:source_denied`。  
部署 `agw-acc-runner/sample-echo:acc02`：HTTP 201，正文含 id，不含 env。实例 id `1d78c8a2cb1667bb5a9b7e83e1`，容器名 `mcp-1d78c8a2cb1667bb5a9b7e83e1`。  
`POST .../start`：HTTP 200，`status=running`。  
`GET .../health`：HTTP 200，`healthy=true`。

### 修复前缺陷（已修）

第一次实机：`initialize` HTTP 200 后，容器变为 `Exited (0)`，随后 `tools/list` HTTP 400，`mcp-runner:empty_stdio`。根因是每次 MCP 请求重新 `docker attach` 并在返回时关闭 stdio，容器内 stdio 服务收到 EOF 后退出。

同时，修复前运行器镜像文件系统没有引擎 CLI。生产编排把运行器设为 compose 执行器并挂引擎套接字，镜像内无法创建工作负载。

修复提交 `479578d18793a2c128b16c917fd20fadc8aa251a`：启动后保持一条 stdio 会话；附着参数固定 `--sig-proxy=false`；运行器镜像复制静态引擎 CLI。回归测试：

- `internal/instance/manager_test.go::TestMCPSequentialCallsReuseStdio`
- `internal/httpapi/server_test.go::TestMCPSequentialListAndCall`
- `internal/bridge/stdio_test.go::TestSessionRoundTripSequential`
- `internal/runtime/attach_args_test.go::TestAttachArgsKeepStdinAndDisableSigProxy`
- `internal/runtime/deploy_manifest_test.go::TestRunnerDockerfileCopiesEngineCLI`

修复后复测：

- `initialize` HTTP 200
- `notifications/initialized` HTTP 200
- `tools/list` HTTP 200，工具名 `echo`
- `tools/call` HTTP 200，正文含 `acc02-echo-probe`
- 容器保持 `Up`

### inspect 关键字段

对运行中容器 `mcp-1d78c8a2cb1667bb5a9b7e83e1` 执行 `docker inspect`，退出码 0：

| 字段 | 实测值 | 规格 |
| --- | --- | --- |
| `Config.User` | `65532:65532` | `65532:65532` |
| `HostConfig.ReadonlyRootfs` | `true` | `true` |
| `HostConfig.NetworkMode` | `none` | `none` |
| `HostConfig.Memory` | `268435456` | `268435456` |
| `HostConfig.NanoCpus` | `500000000` | `500000000` |
| `HostConfig.PidsLimit` | `128` | `128` |
| `HostConfig.Privileged` | `false` | `false` |
| `HostConfig.CapDrop` | `["ALL"]` | `ALL` |
| `HostConfig.SecurityOpt` | `["no-new-privileges:true"]` | `no-new-privileges:true` |

九项全部符合。任一不符即缺陷；本次无 inspect 缺陷。

### 哨兵

部署时注入哨兵环境变量。示例进程启动与失败路径把该值写到容器日志。检查部署响应、实例查询、健康、initialize、tools/list、tools/call、失败 tools/call、日志接口：哨兵原文已检查不存在。日志接口对应行出现 `***`。

### 停机

`POST .../stop` HTTP 200，`status=stopped`。  
`docker inspect`：`Status=exited`，`Running=false`。容器未删除。  
再次 `POST .../mcp`：HTTP 409，`mcp-runner:not_running`，正文不含 `acc02-echo-probe`。

AGW-25 约定 stop 后状态为 `stopped`、MCP 返回 409，没有要求 `docker rm`。本包不改该语义。验收指令中的“容器消失”记为偏离：停机后容器仍在，状态 exited。

### 网关全链

文件注册表 `GATEWAY_MCP_SERVERS_FILE` 只服务 `/v1/mcp/{server_id}/*`，不能登记托管 `remote-mcp`。无数据库时网关不注册 remote-mcp。本包另起 `agw-acc-runner-pg:18082`，按 journal 顺序执行 102 个 PG 迁移文件，退出码 0。写入租户与 `mcp_servers` 行：`name=hosted-echo`，`backend_type=remote-mcp`，`auth_mode=internal`，URL 指向运行器 `/v1/instances/<id>/mcp`。

真实网关进程监听 `127.0.0.1:18081`，`GATEWAY_MCP_HOSTING=on`。  
`GET /mcp/registry` HTTP 200，列表含 `hosted-echo`。  
`POST /mcp/hosted-echo/streamable-http`：

- initialize HTTP 200
- tools/list HTTP 200，工具名 `echo`
- tools/call HTTP 200，正文含 `acc02-echo-probe`

未改网关策略、配额、审计顺序。

### 容器化运行器探测

修复后的运行器镜像以默认 `nonroot` 启动并挂载引擎套接字：`GET /healthz` HTTP 200。部署返回 HTTP 400，`mcp-runner:create_failed`，原因是套接字 permission denied。集群清单把运行器 `runAsUser` 固定为 65532，本包不改该契约。宿主机进程跑 compose 执行器的主路径已通过。

### 单测

```bash
cd enterprise/apps/mcp-runner && go test ./... -count=1
```

退出码 0。这是替身层回归，不代替上文实机结论。

## 缺陷与修复

| 缺陷 | 修复提交 |
| --- | --- |
| 每次 MCP 请求新建并关闭 attach，initialize 后容器退出，后续 tools/list 空 stdio | `479578d18793a2c128b16c917fd20fadc8aa251a` |
| 运行器镜像缺少 compose 执行器所需的引擎 CLI | 同上 |

## 清理与保留

结束时删除：

- 实例容器 `mcp-1d78c8a2cb1667bb5a9b7e83e1` 与修复前实例容器
- `agw-acc-runner`、`agw-acc-runner-pg`
- 网络 `agw-acc-runner-net`
- 宿主机运行器与网关进程

保留镜像（未删）：

- `agw-acc-runner/mcp-runner:acc02`
- `agw-acc-runner/sample-echo:acc02`
- 本次拉取的基础镜像：`python:3.12-slim`、`golang:1.22-bookworm`、`gcr.io/distroless/static-debian12:nonroot`、`docker:27-cli`

## 偏离与遗留

1. 停机后容器保持 exited，不消失。与 AGW-25 `Stop` 只执行 stop 一致。
2. 产品实例容器名是 `mcp-<id>`，不是 `agw-acc-runner` 前缀。本包自建网络、数据库与探测容器使用该前缀。
3. 容器化运行器以 nonroot 访问引擎套接字失败。主路径用宿主机运行器进程完成。
4. 本机访问 loopback 必须绕过 HTTP 代理，否则得到 502。

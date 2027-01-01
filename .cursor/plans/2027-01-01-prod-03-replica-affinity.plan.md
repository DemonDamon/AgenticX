# PROD-03 运行时多副本会话亲和

Planned-with: grok-4.7-xhigh
Suggested-Impl-Model: grok-4.7-xhigh
Plan-Kind: sub
Parent-Plan: 2027-01-01-enterprise-gateway-production-hardening
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/prod03-replica-affinity`，提交 `a53dd8f03`，2027-01-01。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

网关 `/ma/v1` 运行时入口按会话 id 把同一会话的后续请求（含 SSE）固定打到同一运行时副本；副本健康检查失败后绑定失效并改路由到健康副本；虚拟模型 sticky 的共享存储路径在真实容器上由两个 store 实例读写同一亲和键。

## 2. 根因与证据

对应主规划差距 G-03。AGW-32 只留下按 session id 选上游的接口，默认 picker 忽略 session id，始终返回单一 `GATEWAY_MA_RUNTIME_URL`。运行时会话状态机、事件广播在进程内；事件与会话行写入共享库。主规划要求双进程同库可用，恢复语义以实测为准。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| picker 接口已留，默认实现忽略 session id | `enterprise/apps/gateway/internal/server/ma_proxy.go` `MARuntimePicker`、`singleRuntimePicker.RuntimeBaseURL` | 60 至 70 |
| session id 只从路径 `/ma/v1/sessions/{id}` 抽取 | 同文件 `maSessionID` | 108 至 119 |
| 运行时上游只读 `GATEWAY_MA_RUNTIME_URL` | 同文件 `maRuntimeURL`；`handleMAProxy` 在 kind 为 runtime 时调用 picker | 76 至 78、220 至 229 |
| `Server.New` 装配 `singleRuntimePicker{}` | `enterprise/apps/gateway/internal/server/server.go` `New` | 287 |
| 创建会话成功响应 JSON 含 `id` | `agenticx/managed/host/routes.py` `create_session` 返回 `session_to_wire(record)` | 145 至 150 |
| 无 session 的路径包括 `POST /ma/v1/sessions`、`GET /ma/v1/sessions`、`GET /ma/v1/health`、Worker 路径 | `ma_proxy.go` `classifyMAPath`、`maSessionID` | 89 至 119 |
| 运行时进程启动时对库内全部 unsettled 会话执行 `recover_after_restart` | `agenticx/managed/host/service.py` `SessionService.startup` | 142 至 189 |
| 请求到达时 `actor_for` 从共享库加载会话行并在本进程建 actor | 同文件 `actor_for` | 542 至 599 |
| 云端默认不启 desktop worker，因此 `enqueue_resumed_sessions` 在默认装配下不会跑 | `agenticx/managed/host/app.py` `MAHostState.startup`；`enterprise/apps/agent-runtime/ma_agent_runtime/app.py` `build_app` 仅在 `desktop_worker_enabled` 时 `wire_worker_plane` | 56 至 63；202 至 204 |
| 企业运行时提供无 PAT 的 `GET /healthz` 与查库的 `GET /readyz` | `enterprise/apps/agent-runtime/ma_agent_runtime/app.py` `healthz`、`readyz` | 178 至 190 |
| sticky Redis 键前缀 `agx:vmsticky:`，URL 来自 `GATEWAY_REDIS_URL` 否则 `REDIS_URL` | `enterprise/apps/gateway/internal/virtualmodel/sticky_redis.go` `NewStickyStoreFromEnv` | 12、45 至 66 |
| 真实 Redis 测试惯例：环境变量为空则 `t.Skip` | `enterprise/apps/gateway/internal/quota/concurrency_real_redis_test.go` `TestSharedConcurrencyRealRedis` | 12 至 16 |
| 运行时 README 仍写部署固定 1 个副本 | `enterprise/apps/agent-runtime/README.md` 「单副本」 | 129 至 131 |

## 3. In scope / Out of scope

### In scope

- 网关运行时副本列表解析、健康检查、会话亲和绑定、创建会话后按响应 `id` 写绑定。
- 保留 `GATEWAY_MA_RUNTIME_URL` 单上游语义；新增 `GATEWAY_MA_RUNTIME_URLS` 列表变量。
- 亲和 TTL 环境变量；绑定默认进程内存储。
- 既有 `/ma/v1` 路径表、PAT 鉴权、scope、限流、SSE flush 行为保持不变。
- 运行时：默认不改生产装配。先用双实例共享库测试与实机验证核对「另一副本接管同 session」。仅当空闲会话无法被另一副本加载时，才在 `enterprise/apps/agent-runtime` 增加最小接线，且不改 `recover_after_restart` 语义。
- 虚拟模型 sticky：新增真实 Redis 容器门控测试；不改 `sticky.go` / `sticky_redis.go` 生产路径，除非实测证明共享读写失败。
- 验证记录 `docs/verification/2027-01-02-production-hardening/prod-03-replica-affinity.md`。

### Out of scope

- 改已冻结契约：访问规则求值语义、工具出口开关矩阵、链预算口径、审批单状态模型。
- 生产部署、容量压测、多可用区；多副本只验到双进程同库可用。
- 跨副本强一致、会话状态机语义变更、SSE 帧格式变更。
- 改 `/ma/v1` 路径表与鉴权语义；改管理台 `/api/ma/v1`。
- A2A 入口 `forwardA2AHosted` 仍只读 `GATEWAY_MA_RUNTIME_URL`。
- 多网关进程共享 MA 亲和表（本包实测一个网关进程；sticky 的 Redis 共享另测）。
- 宣称运行时高可用或滚动升级期间进行中回合可无缝续跑。

## 4. 契约引用

### C-01 并行隔离

- 数据库容器端口段 156xx；运行时进程端口 181xx；Redis 容器端口 16379；OAuth 夹具端口 182xx。容器名统一前缀 `agw-prod`。
- 归属差距：G-01、G-02、G-03、G-04、G-05。回滚开关：无（验证环境约定）。

本包取值：PostgreSQL 容器 `agw-prod-pg3` 端口 `15633`；Redis 容器 `agw-prod-redis` 端口 `16379`；运行时 `127.0.0.1:18101` 与 `127.0.0.1:18102`；网关端口本包选用 `18180`。

### C-03 证据标准

- 每包在 `docs/verification/2027-01-02-production-hardening/` 下留记录：环境、命令、退出码、关键输出、截图（如适用）。界面结论必须有同轮次截图；接口结果不能冒充界面结果。
- 归属差距：G-01、G-02、G-03、G-04、G-05。回滚开关：无。

本包无界面结论。记录文件：`docs/verification/2027-01-02-production-hardening/prod-03-replica-affinity.md`。

### 亲和键、副本列表、故障行为（本包冻结）

**亲和键来源**

1. 路径 session id：`maSessionID(path)`。规则保持 AGW-32：前缀 `/ma/v1/sessions/`，取其后第一段；空段视为无 session id。覆盖 `/ma/v1/sessions/{id}` 与 `/ma/v1/sessions/{id}/...`（含 `/events`、`/events/stream`）。
2. 创建会话：`POST /ma/v1/sessions` 入站时尚无 session id。picker 按无 session 策略选副本并转发。上游返回 HTTP 201 且 JSON 对象字段 `id` 为非空字符串时，把该 `id` 绑定到本次实际转发的副本 URL。
3. 请求头 `X-AgenticX-Session-Id` 不作为亲和键。
4. 绑定存储：本包网关为单进程，默认进程内 `map`。不把 MA 亲和写入 Redis。进程重启后绑定丢失，下一次带 session id 的请求按未绑定路径重新选择并写回。
5. TTL：`GATEWAY_MA_AFFINITY_TTL_SECONDS`。空或非法或 `<=0` 时用 `3600`。每次命中绑定且目标健康时刷新过期时刻为 now+TTL。过期后视为未绑定。

**副本列表配置**

| 变量 | 语义 |
| --- | --- |
| `GATEWAY_MA_RUNTIME_URL` | 旧变量。去掉尾部 `/`。当 `GATEWAY_MA_RUNTIME_URLS` 去掉空白后为空时，副本列表等于这一个 URL（可为空，空则沿用现有 503 `ma_upstream_unconfigured`）。 |
| `GATEWAY_MA_RUNTIME_URLS` | 新变量。逗号分隔的 `http`/`https` 根 URL。逐项 trim、去掉尾部 `/`、丢弃空项、按出现顺序去重。非空时**只使用该列表**，忽略 `GATEWAY_MA_RUNTIME_URL`。 |
| `GATEWAY_MA_AFFINITY_TTL_SECONDS` | 亲和绑定存活秒数，默认 3600。 |
| `GATEWAY_MA_RUNTIME_HEALTH_PATH` | 健康检查路径，默认 `/healthz`。必须以 `/` 开头。 |
| `GATEWAY_MA_RUNTIME_HEALTH_TIMEOUT_MS` | 单次健康检查超时毫秒，默认 500。 |
| `GATEWAY_MA_RUNTIME_HEALTH_CACHE_MS` | 健康结果缓存毫秒，默认 2000。 |

列表长度为 1 时：不发起健康检查，行为与现在单上游一致（连接失败仍 502 `ma_upstream_unavailable`）。

列表长度 `>=2` 时：选路前对候选副本 `GET {base}{healthPath}`，HTTP 200 视为健康。结果按 URL 缓存 `HEALTH_CACHE_MS`。

**无 session id 的请求**

`POST /ma/v1/sessions`、`GET /ma/v1/sessions`、`GET /ma/v1/health`、`/ma/v1/work*`、`/ma/v1/environments/{id}/work*`：在当前健康副本上做 round-robin（原子计数器对健康列表取模）。健康列表为空时：返回列表中第一个 URL，让反向代理按现有路径给出 502。

**有 session id 的请求**

1. 绑定存在、未过期、目标仍在列表中且健康：转发到该副本，并刷新 TTL。
2. 否则视为绑定失效：在健康副本上 round-robin 选出新副本，写入新绑定，再转发。
3. 已建立的 SSE 连接在目标副本进程退出后断开。这是既定行为。客户端重新发起的新请求走第 2 步。

**创建会话绑定失败**

上游非 201、正文不是 JSON、或 `id` 为空：不写绑定。后续带 session id 的请求按未绑定处理。

### 关键决策与不变量

- 路径表、scope、PAT 校验顺序、20MiB 上限、SSE `FlushInterval=-1` 不改。
- 管理台 kind=`admin` 的请求不走运行时 picker。
- 单副本部署不设置 `GATEWAY_MA_RUNTIME_URLS`，继续只配 `GATEWAY_MA_RUNTIME_URL`。
- 运行时 `SessionService.startup` 会回收库内全部 `running`/`rescheduling` 会话。两个副本必须先于业务流量启动。后启动的副本会把另一副本上仍为 running 的会话按现有重启恢复语义改写。本包不改该语义；验证记录必须写明这一层。
- 空闲会话的事件与状态在共享库中。另一副本通过 `actor_for` 加载后续聊，不依赖原进程内存 actor。
- 两个运行时进程使用隔离的 `MA_RUNTIME_HOME`。会话工作目录不跨副本共享。本包续聊验收以事件与回复文本为准，不以工作目录文件为准。

## 5. 改动清单

### T-1 副本列表解析与 picker 装配

- 位置：新建 `enterprise/apps/gateway/internal/server/ma_affinity.go`。`ma_proxy.go` 的 `maRuntimeURL` 保留。`server.go` `New` 锚点：`maRuntimePicker:      singleRuntimePicker{},`（起草时第 287 行）。
- 改之前：picker 恒返回 `GATEWAY_MA_RUNTIME_URL`。
- 改之后：
  - `parseMARuntimeReplicas() []string` 实现第 4 节列表规则。
  - `affinityRuntimePicker` 实现 `MARuntimePicker`，并提供 `BindSession(sessionID, runtimeURL string)`。
  - `singleRuntimePicker` 增加空操作 `BindSession`，避免测试注入失败。
  - `New` 在副本列表长度 `>=2` 时装配 `newAffinityRuntimePickerFromEnv()`，否则仍装配 `singleRuntimePicker{}`。
  - `handleMAProxy` 继续 `picker.RuntimeBaseURL(sessionID)`。

### T-2 创建会话后绑定与后续命中

- 位置：`ma_proxy.go` `handleMAProxy` 的 `proxy.ModifyResponse`（起草时第 268 至 271 行，锚点 `filterMAResponseHeaders(resp.Header)`）。
- 改之前：只过滤响应头。
- 改之后：当 `r.Method==POST` 且 `r.URL.Path=="/ma/v1/sessions"` 且状态码 201 时，读取响应体（上限 1MiB），解析 JSON `id`，调用 `BindSession`，再把原体写回 `resp.Body` 并更新 `Content-Length`。过滤响应头仍执行。
- `RuntimeBaseURL`：session id 非空时先查绑定；命中且健康则刷新 TTL 并返回；否则 round-robin 健康副本并写入绑定。

### T-3 健康检查与绑定失效

- 位置：`ma_affinity.go` 健康缓存与 `RuntimeBaseURL`。
- 改之前：无运行时健康检查。
- 改之后：列表长度 `>=2` 时按第 4 节探测。绑定目标不健康则删除该绑定并改选。已建立的 SSE 不迁移。

网关单测文件：新建 `enterprise/apps/gateway/internal/server/ma_affinity_test.go`；`ma_proxy_test.go` 的 `recordingPicker` 补 `BindSession`。用两个 `httptest.Server` 覆盖列表解析、创建绑定、同 session 命中、SSE 命中、无 session round-robin、TTL 过期、健康失败改路由、旧变量单上游。这些测试分别挂在 T-1、T-2、T-3 的 AC 上。

### T-4 运行时双实例接管测试

- 位置：新建 `enterprise/apps/agent-runtime/tests/test_replica_takeover.py`。
- 改之前：没有两个 `build_app` 共享同一库的接管用例。
- 改之后：同一 SQLite 文件上先后装配两个 app（各自 `HOME`/`MA_RUNTIME_HOME`）。app A 创建会话并完成一轮到 idle 后关闭 A 的进程内 actor（调用 `shutdown` 但不删库）。app B `startup` 后 `GET` 同一 session 为 idle，再 `POST` 用户消息能到 idle 且事件含第二轮回复。若该测试失败，再按第 4 节做最小运行时接线并补测试；通过则不改运行时生产代码。
- 另写测试记录：app B 在 app A 仍持有 `running` 会话时执行 `startup`，会按现有 `recover_after_restart` 改写该会话。此测试断言现状，不改状态机。

### T-5 sticky 真实 Redis 共享测试

- 位置：新建 `enterprise/apps/gateway/internal/virtualmodel/sticky_redis_real_test.go`。
- 改之前：sticky Redis 路径无真实容器测试。
- 改之后：读取 `GATEWAY_STICKY_TEST_REDIS_URL`，空则 `t.Skip("requires disposable Redis service")`。设置 `GATEWAY_REDIS_URL` 为该值后构造两个 `NewStickyStoreFromEnv()`。实例 A `Set("prod03-sticky", "model-a", 30s, now)`，实例 B `Get` 得到 `model-a`。测试结束删除键 `agx:vmsticky:prod03-sticky`。

### T-6 实机验证记录

- 位置：新建 `docs/verification/2027-01-02-production-hardening/prod-03-replica-affinity.md`。
- 步骤：起 `agw-prod-pg3:15633` 与 `agw-prod-redis:16379`；迁移或建表；插入 PAT；起控制面与模型夹具进程；起运行时 18101/18102（隔离数据目录、同一 `DATABASE_URL`）；起网关 18180，配置 `GATEWAY_MA_RUNTIME_URLS=http://127.0.0.1:18101,http://127.0.0.1:18102`。经网关创建会话并发送一轮，用两个运行时访问日志中的路径与 session id 判定落点；同 session 再请求仍只出现在原副本日志；杀掉该副本后同 session 新请求出现在另一副本日志并能继续对话。Redis：两个 sticky store 实例读写同一键。结束删除容器与本包进程，记录清理命令与结果。

## 6. FR / NFR / AC

- **FR-1**：WHEN `GATEWAY_MA_RUNTIME_URLS` 为空且 `GATEWAY_MA_RUNTIME_URL` 为单一合法 URL，THEN 运行时请求仍全部到达该 URL，语义与改前一致。
  - AC-1.1 [legacy-single]：`enterprise/apps/gateway/internal/server/ma_affinity_test.go::TestMAAffinityLegacySingleURL`，只设置 `GATEWAY_MA_RUNTIME_URL` 指向假运行时，`GET /ma/v1/sessions` 状态 200 且假运行时收到该请求。
- **FR-2**：WHEN `GATEWAY_MA_RUNTIME_URLS` 含两个健康副本，且客户端 `POST /ma/v1/sessions` 得到 201 与 `id`，THEN 随后 `GET /ma/v1/sessions/{id}` 到达创建时的同一副本。
  - AC-2.1 [create-bind]：`enterprise/apps/gateway/internal/server/ma_affinity_test.go::TestMAAffinityCreateBindsAndFollows`，两个假运行时都能创建并返回不同标记；创建响应的 `id` 随后续 GET 只打到创建副本。
- **FR-3**：WHEN 同一 session id 的 SSE 请求到达网关，THEN 该流打到绑定副本。
  - AC-3.1 [sse-affinity]：`enterprise/apps/gateway/internal/server/ma_affinity_test.go::TestMAAffinitySSEStaysOnBoundReplica`，创建并绑定后请求 `/ma/v1/sessions/{id}/events/stream`，只有绑定副本写出 SSE 帧。
- **FR-4**：WHEN 请求路径不含 session id，THEN 网关在健康副本上 round-robin。
  - AC-4.1 [no-session-rr]：`enterprise/apps/gateway/internal/server/ma_affinity_test.go::TestMAAffinityNoSessionRoundRobin`，连续两次 `GET /ma/v1/sessions` 分别到达两个假运行时。
- **FR-5**：WHEN 亲和绑定超过 `GATEWAY_MA_AFFINITY_TTL_SECONDS`，THEN 下一次同 session 请求重新选择并写回绑定。
  - AC-5.1 [ttl-expire]：`enterprise/apps/gateway/internal/server/ma_affinity_test.go::TestMAAffinityTTLExpiryRebinds`，TTL 设为 1 秒，绑定后等待超过 1 秒，再次 GET 允许落到另一副本，且随后请求跟随新绑定。
- **FR-6**：WHEN 绑定副本健康检查失败，THEN 该绑定失效，同 session 新请求改路由到健康副本；已建立的 SSE 在目标退出后断开。
  - AC-6.1 [unhealthy-reroute]：`enterprise/apps/gateway/internal/server/ma_affinity_test.go::TestMAAffinityUnhealthyReplicaReroutes`，绑定后关闭该假运行时，同 session GET 到达另一副本且状态 200。
  - AC-6.2 [sse-drop]：`enterprise/apps/gateway/internal/server/ma_affinity_test.go::TestMAAffinitySSEDropsWhenReplicaDies`，SSE 建立后关闭绑定副本，客户端读流结束或出错。
- **FR-7**：WHEN 会话在副本 A 上已 idle，副本 B 连接同一库，THEN B 能读取该会话并接受新的用户消息。
  - AC-7.1 [idle-takeover]：`enterprise/apps/agent-runtime/tests/test_replica_takeover.py::test_idle_session_continues_on_second_runtime`，A 完成一轮后关闭，B 上 GET 为 idle，再发一轮后事件含第二轮回复文本。
- **FR-8**：WHEN 第二个运行时在第一个运行时仍有 `running` 会话时执行 `startup`，THEN 该会话按现有 `recover_after_restart` 被改写。
  - AC-8.1 [startup-sweeps-running]：`enterprise/apps/agent-runtime/tests/test_replica_takeover.py::test_second_startup_recovers_running_session`，库中会话 status 为 `running`，第二实例 `startup` 后该会话不再保持 `running`。
- **FR-9**：WHEN `GATEWAY_STICKY_TEST_REDIS_URL` 指向可连通的 Redis，THEN 两个 `NewStickyStoreFromEnv` 实例共享同一 sticky 键。
  - AC-9.1 [redis-share]：`enterprise/apps/gateway/internal/virtualmodel/sticky_redis_real_test.go::TestStickyRedisSharedAcrossStores`，实例 A 写入后实例 B 读到相同模型名。
- **FR-10**：WHEN 实机双运行时加单网关按 C-01 端口启动，THEN 创建会话、同副本跟随、杀副本后改路由与续聊、Redis 共享、清理结果全部写入验证记录。
  - AC-10.1 [live-record]：`manual:docs/verification/2027-01-02-production-hardening/prod-03-replica-affinity.md`，记录含环境、命令、退出码、落点证据、杀副本后的恢复结论、Redis 命令与输出、清理结果。

- **NFR-1**：多副本健康检查单次超时默认 500ms，结果缓存默认 2000ms。
- **NFR-2**：`go test` 覆盖 `./internal/server/` 与 sticky Redis 门控测试；`go vet ./...` 在 `enterprise/apps/gateway` 退出码 0。运行时测试命令见第 7 节。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | legacy-single | REQ | T-1 | enterprise/apps/gateway/internal/server/ma_affinity_test.go::TestMAAffinityLegacySingleURL | 只配旧变量时请求到达该单一假运行时且 HTTP 200 |
| AC-2.1 | create-bind | REQ | T-2 | enterprise/apps/gateway/internal/server/ma_affinity_test.go::TestMAAffinityCreateBindsAndFollows | 创建返回的 id 随后续 GET 只到达创建副本 |
| AC-3.1 | sse-affinity | REQ | T-2 | enterprise/apps/gateway/internal/server/ma_affinity_test.go::TestMAAffinitySSEStaysOnBoundReplica | SSE 只由绑定副本写出 |
| AC-4.1 | no-session-rr | REQ | T-1 | enterprise/apps/gateway/internal/server/ma_affinity_test.go::TestMAAffinityNoSessionRoundRobin | 两次无 session 的 GET 分别到达两个副本 |
| AC-5.1 | ttl-expire | REQ | T-2 | enterprise/apps/gateway/internal/server/ma_affinity_test.go::TestMAAffinityTTLExpiryRebinds | TTL 过期后重新选择，随后请求跟随新绑定 |
| AC-6.1 | unhealthy-reroute | REQ | T-3 | enterprise/apps/gateway/internal/server/ma_affinity_test.go::TestMAAffinityUnhealthyReplicaReroutes | 绑定副本关闭后同 session GET 到达另一副本且 200 |
| AC-6.2 | sse-drop | REQ | T-3 | enterprise/apps/gateway/internal/server/ma_affinity_test.go::TestMAAffinitySSEDropsWhenReplicaDies | 绑定副本退出后已建立 SSE 结束或读失败 |
| AC-7.1 | idle-takeover | REQ | T-4 | enterprise/apps/agent-runtime/tests/test_replica_takeover.py::test_idle_session_continues_on_second_runtime | 第二实例读取 idle 会话并完成第二轮 |
| AC-8.1 | startup-sweeps-running | REQ | T-4 | enterprise/apps/agent-runtime/tests/test_replica_takeover.py::test_second_startup_recovers_running_session | 第二实例 startup 后原 running 会话不再保持 running |
| AC-9.1 | redis-share | REQ | T-5 | enterprise/apps/gateway/internal/virtualmodel/sticky_redis_real_test.go::TestStickyRedisSharedAcrossStores | 两个 store 实例读到同一模型名 |
| AC-10.1 | live-record | REQ | T-6 | manual:docs/verification/2027-01-02-production-hardening/prod-03-replica-affinity.md | 记录含双进程落点、杀副本后续聊结论、Redis 共享、清理 |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/server/ ./internal/virtualmodel/ -count=1 && go vet ./...
```

```bash
cd /Users/damon/myWork/agx-prod3-replica && /opt/miniconda3/bin/python -m pytest -o addopts="" -o asyncio_mode=auto enterprise/apps/agent-runtime/tests/test_replica_takeover.py enterprise/apps/agent-runtime/tests/test_app_e2e.py -q
```

真实 Redis（容器已在 `127.0.0.1:16379` 时）：

```bash
cd enterprise/apps/gateway && GATEWAY_STICKY_TEST_REDIS_URL='redis://127.0.0.1:16379/0' go test ./internal/virtualmodel/ -count=1 -run TestStickyRedisSharedAcrossStores
```

运行前：工作目录为仓库根或上述 `cd` 目标。Go 单测用 `httptest`，不依赖真运行时。Python 测试把 `enterprise/apps/agent-runtime` 与仓库根加入路径（`tests/conftest.py` 已处理）。本机访问 `127.0.0.1` 使用 `curl --noproxy '*'`。

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/server/ ./internal/virtualmodel/ -count=1 && go vet ./... && cd /Users/damon/myWork/agx-prod3-replica && /opt/miniconda3/bin/python -m pytest -o addopts="" -o asyncio_mode=auto enterprise/apps/agent-runtime/tests/test_replica_takeover.py -q`

实机项以验证记录为准，不纳入上面这一条命令的退出码。未跑的实机项不得写成通过。

## 8. 回滚方式

1. 去掉 `GATEWAY_MA_RUNTIME_URLS`，只保留 `GATEWAY_MA_RUNTIME_URL`，重启网关。新请求回到单上游。
2. 设置 `GATEWAY_MA_PROXY=off` 关闭 `/ma/v1` 代理。
3. 回退本包提交。

已建立的 SSE 在网关重启后断开。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/server/ma_proxy.go
enterprise/apps/gateway/internal/server/ma_proxy_test.go
enterprise/apps/gateway/internal/server/ma_affinity.go
enterprise/apps/gateway/internal/server/ma_affinity_test.go
enterprise/apps/gateway/internal/server/server.go
enterprise/apps/gateway/internal/virtualmodel/sticky_redis_real_test.go
enterprise/apps/agent-runtime/ma_agent_runtime/*.py
enterprise/apps/agent-runtime/tests/test_replica_takeover.py
docs/verification/2027-01-02-production-hardening/prod-03-replica-affinity.md
```

- 不得碰的文件或函数：`classifyMAPath` 的路径表分支与返回值；`identityFromRequest`；`hasEffectiveScope`；`CheckMAProxyLimits`；`agenticx/managed/events/state_machine.py` 的 `recover_after_restart`；`agenticx/managed/host/service.py` 的状态机调用语义；`internal/virtualmodel/sticky.go` 与 `sticky_redis.go` 生产代码（实测失败除外）；`a2a_handlers.go`；`desktop/`；`enterprise/apps/admin-console/`；`enterprise/apps/web-portal/`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

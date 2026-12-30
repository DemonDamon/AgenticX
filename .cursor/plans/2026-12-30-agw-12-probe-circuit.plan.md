# AGW-12 周期探测与共享熔断

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw10-12-meta-probe`，提交 `fd1ca9318`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

渠道健康从「失败后进程内冷却 30 秒」扩展为可共享的正常、熔断、半开状态机；周期探测默认关闭，且不写入业务用户账单。

## 2. 根因与证据

对应主规划 E-10 与 AGW-12。渠道时延和冷却只存在本进程；探测只由内部接口手动触发。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 失败后写入 `CooldownUntil = now+cooldown`，默认 30 秒 | `enterprise/apps/gateway/internal/relay/executor.go` `cooldown`；`internal/channel/picker.go` `RecordFailure` | executor 41、183；picker 338 至 347 |
| 选渠跳过冷却中的渠道；全部冷却时回退到候选全集 | `picker.go` `filterHealthy` | 122 至 151 |
| `HasRoutableChannel` 不使用该回退 | 同上 | 42 至 56 |
| 探测只列模型和检查密钥 HTTP 状态，不发起推理 | `internal/channel/probe.go` `Probe`、`listModels`、`probeKey` | 38 至 86、154 至 173 |
| 手动探测入口受内部令牌保护，不调用 metering | `internal/server/plugin_handlers.go` `handleInternalChannelProbe` | 128 至 146 |
| Redis 装配读取 `GATEWAY_REDIS_URL`，其次 `REDIS_URL`；失败退回进程内 | `internal/quota/limiter_redis.go` `redisURLFromEnv`、`buildSharedRateLimiter` | 164 至 193 |
| 测试用 miniredis，不依赖真实 Redis | `internal/quota/limiter_redis_test.go` | 10 至 21 |
| 网关启动时创建进程内 `StatsStore` | `internal/server/channel_relay.go` `initChannelRelay` | 132 至 142 |

## 3. In scope / Out of scope

### In scope

- 渠道状态：`closed`（正常）、`open`（熔断）、`half_open`（半开）。
- 被动失败：共享模式下连续失败达到 3 次进入熔断；无共享存储时保持「一次失败冷却 30 秒」。
- 主动探测失败也可进入熔断。
- 熔断持续 30 秒后进入半开；半开同时只放行 1 个请求；成功回到正常，失败回到熔断。
- 共享存储接口；Redis 可用时多副本共享状态；Redis 未配置或运行失败时退回进程内，选渠行为与升级前冷却一致。
- 周期探测由 `GATEWAY_CHANNEL_PROBE_ENABLED` 控制，缺省关闭。探测复用现有 `Prober.Probe`（列模型，不推理）。
- 有 Redis 时用 `SET NX EX` 租约保证同一渠道同一时刻只有一个副本探测；无 Redis 时各副本独立探测。
- 测试使用假时钟与假存储或 miniredis，不连真实 Redis。

### Out of scope

- 时延规则、会话保持、五种路由（AGW-11）。
- 管理台探测开关界面与费用提示页（本任务边界不含 admin-console）。费用风险写在代码注释与本规划。
- 真实推理探测。若后续增加，必须单独记账并提示费用；本期不做。
- 改 `filterHealthy` 在全部熔断时的回退语义。
- 改 `internal/quota` 的 Redis 限流实现。

## 4. 契约引用

实现 C-04：周期探测默认关闭，关闭时与升级前一致。C-05：不新增配置快照源。不改 K-2 选模顺序。

### 关键决策与不变量

- 状态名固定为 `closed`、`open`、`half_open`。
- 无 Redis：`RecordFailure` 仍立即冷却 30 秒；`InCooldown` 语义与现有 `TestStatsCooldown` 一致。
- 有 Redis：连续失败计数达到 3 才 `open`；单次失败不熔断。探测失败视为一次足以熔断的失败。
- 半开放行上限 1。第二个并发半开请求视为仍不可选。
- 探测默认关闭。开启后调用现有列模型探测，不调用 `metering.ReportAsync`，不写 `usage_records`。
- 列模型探测不产生推理费用。代码注释写明：若改成真实推理探测会产生上游费用。
- 探测租约键 `agx-gateway-probe:{channelID}`，TTL 20 秒。拿不到租约的副本跳过该渠道本轮探测。
- 无 Redis 时没有跨副本租约，每个副本都会探测；这是明确退化。
- Redis 键前缀 `agx-gateway-cb:`。运行中 Redis 出错时该次操作退回本地 StatsStore。

## 5. 改动清单

### T-1 状态机与共享存储

- 位置：新建 `internal/channel/circuit.go`、`circuit_store.go`；扩展 `picker.go` 的 `StatsStore`。
- 改之前：只有 `CooldownUntil`。
- 改之后：`StatsStore` 增加可选 `CircuitBackend` 与 `now func() time.Time`。`InCooldown`、`RecordFailure`、`RecordSuccess` 在 backend 可用时走共享状态机，否则走原冷却。`SetClock` 供测试注入假时钟。

### T-2 选渠接入半开

- 位置：`picker.go` `filterHealthy`、`HasRoutableChannel`。
- 改之前：只看 `InCooldown`。
- 改之后：继续调用 `InCooldown`；半开且本进程已放出 1 个请求时视为冷却。`HasRoutableChannel` 同样遵守半开上限。全部不可选时仍走现有回退。

### T-3 周期探测与租约

- 位置：新建 `internal/channel/probe_loop.go`；`initChannelRelay` 在开关打开时启动循环；`plugin_handlers.go` 手动探测失败时调用 `RecordFailure`。
- 改之前：只有手动探测，结果不写入熔断。
- 改之后：默认不启动循环。开启后按间隔探测活跃渠道；有 Redis 先抢租约。探测失败记入熔断。循环不接触 metering。

## 6. FR / NFR / AC

- **FR-1**：WHEN 共享存储下同一渠道连续失败 3 次，THEN 状态变为熔断，另一实例不再选中该渠道；半开只放行 1 个请求。
  - AC-1.1 [shared-open]：`enterprise/apps/gateway/internal/channel/circuit_test.go::TestSharedCircuitHidesChannelFromSecondRegistry`，两个 StatsStore 共用 miniredis，第一实例连续失败 3 次后，第二实例 `Pick` 不再选中该渠道。
  - AC-1.2 [half-open-one]：同文件 `TestHalfOpenAllowsSingleRequest`，假时钟把熔断推进到半开，第一次 `InCooldown` 为假，第二次为真。
- **FR-2**：WHEN 未配置 Redis，THEN 失败后冷却行为与现有 30 秒冷却一致。
  - AC-2.1 [local-cooldown]：`enterprise/apps/gateway/internal/channel/picker_test.go::TestStatsCooldown`，失败后立即冷却，31 秒后恢复（已有用例，保持通过）。
- **FR-3**：WHEN 周期探测默认关闭，THEN 不启动探测循环；WHEN 探测执行，THEN 不写入业务用量。
  - AC-3.1 [probe-default-off]：`enterprise/apps/gateway/internal/channel/probe_loop_test.go::TestPeriodicProbeDisabledByDefault`，未设环境变量时 `ProbeLoopEnabled` 为假。
  - AC-3.2 [probe-no-bill]：同文件 `TestProbeDoesNotWriteUsage`，对假上游执行 `Prober.Probe`，断言用量记录次数为 0。
- **FR-4**：WHEN 两个副本同时探测同一渠道且 Redis 可用，THEN 只有一个获得租约。
  - AC-4.1 [probe-lease]：`enterprise/apps/gateway/internal/channel/probe_loop_test.go::TestProbeLeaseSingleOwner`，两个 lease 客户端对同一 channelID，只有一个 `TryAcquire` 成功。
- **NFR-1**：熔断与租约测试不连接真实 Redis。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | shared-open | REQ | T-1 | enterprise/apps/gateway/internal/channel/circuit_test.go::TestSharedCircuitHidesChannelFromSecondRegistry | 第二实例选不中已熔断渠道 |
| AC-1.2 | half-open-one | REQ | T-2 | enterprise/apps/gateway/internal/channel/circuit_test.go::TestHalfOpenAllowsSingleRequest | 半开第二次请求不可选 |
| AC-2.1 | local-cooldown | REQ | T-1 | enterprise/apps/gateway/internal/channel/picker_test.go::TestStatsCooldown | 无 Redis 时 30 秒冷却不变 |
| AC-3.1 | probe-default-off | REQ | T-3 | enterprise/apps/gateway/internal/channel/probe_loop_test.go::TestPeriodicProbeDisabledByDefault | 默认不开启周期探测 |
| AC-3.2 | probe-no-bill | REQ | T-3 | enterprise/apps/gateway/internal/channel/probe_loop_test.go::TestProbeDoesNotWriteUsage | 探测不写用量 |
| AC-4.1 | probe-lease | REQ | T-3 | enterprise/apps/gateway/internal/channel/probe_loop_test.go::TestProbeLeaseSingleOwner | 同一渠道只有一个租约持有者 |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/channel/... ./internal/server/... ./internal/metering/... ./internal/quota/... -count=1 && go vet ./...
```

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/channel/... -run 'TestSharedCircuit|TestHalfOpen|TestStatsCooldown|TestPeriodicProbe|TestProbeDoesNotWriteUsage|TestProbeLease' -count=1`

## 8. 回滚方式

不设 `GATEWAY_CHANNEL_PROBE_ENABLED` 即不跑周期探测。去掉 `GATEWAY_REDIS_URL` 与 `REDIS_URL` 后退回进程内冷却。完整回滚回退本提交。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/channel/**
enterprise/apps/gateway/internal/server/channel_relay.go
enterprise/apps/gateway/internal/server/plugin_handlers.go
.cursor/plans/2026-12-30-agw-12-probe-circuit.plan.md
.cursor/plans/pending/2026-12-30-agw-12-probe-circuit.plan.md
```

- 不得碰：`internal/quota` 限流实现、`internal/relay` 冷却时长常量以外的重试语义、`admin-console`、`desktop/`、Python 框架。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

## 10. 观察到但未处理

- 管理台尚无周期探测开关与费用提示；本期只用环境变量。

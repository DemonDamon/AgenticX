# AGW-03 同一请求内跨模型切换

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `main`，提交 `94e0a1ed3`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

虚拟模型在首选目标的上游故障（429、5xx、连接失败、首字前超时）时，同一请求内换下一个目标完成，而不是把错误直接返回给客户端。

## 2. 根因与证据

对应主规划 E-03。切换条件只认无可用渠道，上游真实失败不会触发。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 非流式只在 `isNoChannel` 时换目标 | `enterprise/apps/gateway/internal/relay/executor.go` `completeVirtual` | 101 至 124 |
| 流式同样只认 `isNoChannel`，且已输出后不换 | 同上 `streamVirtual`，`emitted` 守卫 | 263 至 297 |
| `isNoChannel` 只匹配固定前缀 | 同上 `isNoChannel` | 295 至 297 |
| 已有可重试分类可复用 | 同上 `IsChannelRetryable`（429、5xx、net.Error、连接拒绝与 timeout；排除客户端取消与 deadline） | 504 至 534 |
| 无渠道错误由 `completeOne`/`streamOne` 产生 | 同上两函数在 `PickWithPrefix` 未命中时 | 143、334 |

## 3. In scope / Out of scope

### In scope

- `completeVirtual` 与 `streamVirtual` 的切换判定改为：无渠道，或 `IsChannelRetryable(err)` 为真。
- 切换次数上限：缺省最多切换 2 次（即最多尝试 3 个目标），可由环境变量覆盖。
- 对应回归测试扩展现有虚拟模型测试文件。

### Out of scope

- 普通（非虚拟）模型的渠道重试逻辑与 `IsChannelRetryable` 的分类本身。
- 流式已输出后的任何切换（现有 `emitted` 与 `committed` 语义保持）。
- 选择下一种目标的排序规则（归 AGW-11）、备用模型组。

## 4. 契约引用

实现 C-02 的失败路径部分（能力过滤在 AGW-11，本期只做换模型）、C-04（上限用环境变量，设为 0 表示不切换）。

### 关键决策与不变量

- 可切换的错误集合定义死：`isNoChannel(err)` 为真，或 `IsChannelRetryable(err)` 为真。其余一律不切换（包括其余 4xx、策略拦截、客户端取消、`context.DeadlineExceeded`）。
- 流式在守卫处已置 `emitted=true` 时不切换，沿用现有条件顺序。
- 每次切换沿用现有 attempts 累加与 `ResolvedModel` 覆写语义；最终结果的 `Attempts` 包含全部尝试。
- 达到上限后返回当前错误，不再尝试剩余目标。
- 切换上限从环境变量 `GATEWAY_VIRTUAL_MAX_MODEL_SWITCHES` 读取，缺省 2，负数按 0 处理；在 `Executor` 构建时读一次。

## 5. 改动清单

### T-1 切换判定与上限

- 位置：`enterprise/apps/gateway/internal/relay/executor.go` 的 `completeVirtual`（101 行）、`streamVirtual`（263 行）、`Executor` 结构体与构建函数。
- 改之前：两处循环以 `err == nil || !isNoChannel(err) || i == len(order)-1` 决定返回。
- 改之后：新增纯函数 `switchableVirtual(err error) bool { return isNoChannel(err) || IsChannelRetryable(err) }`，循环条件改为先判 `err == nil` 返回成功；`!switchableVirtual(err)` 返回；已切换次数达到上限返回；到最后一个目标返回。其余逻辑（attempts 累加、`lastErr` 记录）不变。流式保持 `emitted` 在最前判断。

## 6. FR / NFR / AC

- **FR-1**：WHEN 虚拟模型首选目标返回 503，THEN 同一请求由下一个目标完成，响应模型为第二目标。
  - AC-1.1 [switch-on-503]：`enterprise/apps/gateway/internal/relay/virtual_model_test.go::TestVirtualModelSwitchesOnUpstream503`，假选择器让首目标渠道的上游返回 503，第二目标返回 200，断言请求成功且 `ResolvedModel` 为第二目标（先写失败测试复现当前不切换行为）。
- **FR-2**：WHEN 上游返回 400 或客户端取消，THEN 不切换，错误原样返回。
  - AC-2.1 [no-switch-on-400]：同文件 `TestVirtualModelDoesNotSwitchOn400`，断言只有一次上游调用且错误为上游 400。
- **FR-3**：WHEN 流式已向客户端写出内容后再失败，THEN 不切换；首字前失败则切换。
  - AC-3.1 [stream-no-switch-after-output]：同文件 `TestStreamDoesNotSwitchVirtualTargetAfterOutput`（已有近似用例者扩展之），第一个 chunk 成功推送后上游报错，断言无第二次目标调用。
  - AC-3.2 [stream-switch-before-output]：同文件 `TestStreamSwitchesBeforeOutput`，首目标未输出即 503，断言切到第二目标完成。
- **FR-4**：WHEN 连续失败次数达到上限，THEN 停止切换并返回错误。
  - AC-4.1 [switch-limit]：同文件 `TestVirtualModelSwitchLimit`，三个目标全 503、上限为 1，断言上游调用目标数为 2。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | switch-on-503 | REQ | T-1 | enterprise/apps/gateway/internal/relay/virtual_model_test.go::TestVirtualModelSwitchesOnUpstream503 | 成功且 ResolvedModel 为第二目标 |
| AC-2.1 | no-switch-on-400 | REQ | T-1 | enterprise/apps/gateway/internal/relay/virtual_model_test.go::TestVirtualModelDoesNotSwitchOn400 | 上游只调用一次 |
| AC-3.1 | stream-no-switch-after-output | REQ | T-1 | enterprise/apps/gateway/internal/relay/virtual_model_test.go::TestStreamDoesNotSwitchVirtualTargetAfterOutput | 无第二次目标调用 |
| AC-3.2 | stream-switch-before-output | REQ | T-1 | enterprise/apps/gateway/internal/relay/virtual_model_test.go::TestStreamSwitchesBeforeOutput | 切到第二目标完成 |
| AC-4.1 | switch-limit | REQ | T-1 | enterprise/apps/gateway/internal/relay/virtual_model_test.go::TestVirtualModelSwitchLimit | 只尝试上限加一 |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/relay/... -count=1 && go vet ./...
```

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/relay/... -run 'TestVirtualModel|TestStream' -count=1`

## 8. 回滚方式

`GATEWAY_VIRTUAL_MAX_MODEL_SWITCHES=0` 恢复不切换行为（等价于升级前，只有无渠道时是否切换以本期实现为准；需要完全回旧行为时回退该提交）。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/relay/executor.go
enterprise/apps/gateway/internal/relay/virtual_model_test.go
```

- 不得碰：`completeOne`/`streamOne` 的渠道重试与提交语义、`IsChannelRetryable` 的分类、安全策略与配额代码。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

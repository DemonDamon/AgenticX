# AGW-04 外部 Wasm 加载如实失败

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `main`，提交 `94e0a1ed3`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

外部 Wasm 插件不能再被静默当作已加载：加载失败要显式记录并出现在插件列表响应中，真正的执行能力留待 AGW-27。

## 2. 根因与证据

对应主规划 E-04。能加载、实际不执行、失败不留痕，三件事叠在一起。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| `NewWazeroPlugin` 只检查文件存在，不加载模块 | `enterprise/apps/gateway/internal/wasmhost/manager.go` `NewWazeroPlugin` | 237 至 243 |
| `WazeroPlugin` 全部钩子固定返回继续 | 同上 `WazeroPlugin.OnRequestHeaders` 等 | 249 至 260 |
| 加载失败在 `Reload` 里被 `continue` 静默跳过 | 同上 `Manager.Reload`（manifest 解析、buildPlugin、Start 三处失败） | 47 至 82 |
| 插件列表响应没有失败信息 | `enterprise/apps/gateway/internal/server/plugin_handlers.go` `handleInternalPluginsList`；`Manager.List()` 只返回已加载的 manifest | plugin_handlers.go 18 至 32；manager.go 125 起 |

## 3. In scope / Out of scope

### In scope

- 外部（非 `builtin:`）Wasm 在构建阶段返回明确错误，不再生成空转插件。
- `Manager` 记录最近一次加载失败的插件名与原因，并随插件列表响应返回。
- 回归测试断言外部模块不进入已生效列表、失败信息可见。

### Out of scope

- Wasm 真正执行、签名校验、健康检查降级：归 AGW-27 与其后续。
- 4 个内置插件的行为与清单文件。
- 管理台插件页面的失败展示（数据通路已通，界面另行排期）。

## 4. 契约引用

实现 C-04 失败模式部分：不支持时显式失败，不静默放行。与 AGW-27 的契约在本期只锁定错误形态。

### 关键决策与不变量

- 外部 Wasm 的错误信息固定以 `external wasm execution is not supported yet` 开头并带插件名；`builtin:` 前缀仍走内置实现。
- 失败记录保留最近一次 `Reload` 的全部失败项，结构为 `{name, reason}`；`Reload` 成功后列表被本次结果整体替换（沿用现有原子替换语义）。
- 任何插件构建或启动失败在 `Reload` 中以 error 级日志记录插件名与原因，禁止再无声 `continue`。
- 内置插件加载路径与钩子行为零变化。

## 5. 改动清单

### T-1 构建阶段拒绝外部 Wasm

- 位置：`enterprise/apps/gateway/internal/wasmhost/manager.go` 的 `NewWazeroPlugin`（237 行）与 `WazeroPlugin` 类型各方法（245 至 260 行）；同包引用一并核对。
- 改之前：检查文件存在后返回一个钩子全放行的 `WazeroPlugin`。
- 改之后：文件不存在仍返回现有的缺失错误；存在则返回带插件名与固定错误前缀的错误。同时删除不再被任何代码引用的 `WazeroPlugin` 类型及其钩子方法（若还有引用，先在子规划实施记录里写明并扩大边界），`runtime.go` 中仅剩的共享运行时若无引用一并删除。

### T-2 失败记录与列表响应

- 位置：`manager.go` 的 `Manager` 结构体与 `Reload`（47 行）；`plugin_handlers.go` 的 `handleInternalPluginsList`（18 行）。
- 改之前：`Manager` 只有已加载列表；三处失败直接 `continue`。
- 改之后：`Manager` 增加 `failed []PluginFailure` 与 `Failed()` 只读访问；`Reload` 每次重载收集失败项（manifest 解析失败以文件名目录名为插件名，原因用底层错误文本），成功加载逻辑不变。列表响应 `data` 增加 `failed` 数组，元素含 `name`、`reason`。内部接口响应是加字段，旧调用方不受影响。

## 6. FR / NFR / AC

- **FR-1**：WHEN 启用外部 Wasm 清单存在，THEN 该插件不进入已加载列表且失败列表含其名称与不支持原因。
  - AC-1.1 [external-wasm-failed]：`enterprise/apps/gateway/internal/wasmhost/runtime_test.go::TestExternalWasmIsRecordedAsFailed`，在临时插件目录放入启用状态的外部 Wasm 清单（写一个最小合法的 wasm 二进制文件）后调用 `Reload`，断言 `List()` 不含该插件且 `Failed()` 含同名项与固定错误前缀。
- **FR-2**：WHEN 插件列表接口被调用且有失败项，THEN 响应 `data.failed` 含失败项。
  - AC-2.1 [failed-in-list-response]：`enterprise/apps/gateway/internal/server/plugin_handlers_test.go::TestPluginsListIncludesFailed`（文件不存在则新建），构造带失败项的管理器后调用 `handleInternalPluginsList`，断言响应含 `failed` 且元素名正确。
- **FR-3**：WHEN 内置插件加载，THEN 行为与升级前一致。
  - AC-3.1 [builtin-unaffected]：`wasmhost` 包既有测试全量通过（`go test ./internal/wasmhost/...`），另加 `TestBuiltinPluginStillLoads` 断言 `builtin:` 清单进入已加载列表。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | external-wasm-failed | REQ | T-1 | enterprise/apps/gateway/internal/wasmhost/runtime_test.go::TestExternalWasmIsRecordedAsFailed | 已加载列表无此插件且失败列表含固定前缀原因 |
| AC-2.1 | failed-in-list-response | REQ | T-2 | enterprise/apps/gateway/internal/server/plugin_handlers_test.go::TestPluginsListIncludesFailed | 响应 data.failed 含同名项 |
| AC-3.1 | builtin-unaffected | REQ | T-1 | enterprise/apps/gateway/internal/wasmhost/runtime_test.go::TestBuiltinPluginStillLoads | 内置清单进入已加载列表 |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/wasmhost/... ./internal/server/... -count=1 && go vet ./...
```

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/wasmhost/... -run 'TestExternalWasm|TestBuiltinPlugin' -count=1 && go test ./internal/server/... -run TestPluginsListIncludesFailed -count=1`

## 8. 回滚方式

回退该提交即恢复原构造（外部 Wasm 重新空转放行）；失败记录字段为加性接口，无数据迁移。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/wasmhost/**
enterprise/apps/gateway/internal/server/plugin_handlers.go
enterprise/apps/gateway/internal/server/plugin_handlers_test.go
```

- 不得碰：内置插件实现 `builtin.go` 的钩子逻辑、插件清单文件、网关钩子调用顺序。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

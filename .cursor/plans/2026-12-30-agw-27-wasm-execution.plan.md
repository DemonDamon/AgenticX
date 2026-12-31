# AGW-27 外部插件真正执行

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw27-wasm-exec`，提交 `41d8a3172`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

外部 Wasm 插件按 ABI v1 在沙箱里真正执行五个钩子；加载失败、摘要不符、超时、崩溃、超内存和畸形返回都留下失败记录或按失败策略处理，不再静默放行。

## 2. 根因与证据

对应主规划 E-04 与 AGW-27。AGW-04 已把外部模块改成构建阶段明确失败；本规划把执行做实。

主规划 AGW-27 原文要点：

- 依赖 AGW-04。
- 主规划要求 1：定义稳定的插件接口版本，执行请求头、请求体、响应头、响应体、流式块五个钩子，限制内存、时间和宿主函数。
- 主规划要求 2：每个插件选择失败时放行或拒绝；安全类缺省拒绝。
- 主规划要求 3：插件包需签名或摘要登记，先草稿再发布。
- 主规划要求 4：首批补齐凭据位置转换、外部 HTTP 扩展回调、请求签名、IP 名单、请求与响应变换。
- 主规划验收：死循环、超内存、崩溃、畸形返回各有测试且不影响其他请求。按能力覆盖验收，不以插件数量为目标。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 外部 Wasm 在构建阶段固定返回不支持 | `enterprise/apps/gateway/internal/wasmhost/manager.go` `NewWazeroPlugin` | 258 至 265 |
| `Reload` 把构建/启动失败写入 `Failed()` | 同上 `Manager.Reload`、`recordFailure` | 56 至 104 |
| 清单 `WasmSpec` 只有 binary / config_schema / host_capabilities，没有 sha256 | `enterprise/apps/gateway/internal/wasmhost/loader.go` `WasmSpec` | 32 至 36 |
| `Plugin` 五钩子与 `HookContext` 已是宿主语义 | `enterprise/apps/gateway/internal/wasmhost/types.go` `Plugin`、`HookContext` | 17 至 52 |
| 请求体钩子只返回 `Action`，不能改写请求体 | 同上 `OnRequestBody` | 47 |
| 网关请求链只处理 `ErrStopped`，其它 error 被忽略 | `enterprise/apps/gateway/internal/server/plugin_chain.go` `runWasmRequestHooks` | 57 至 73 |
| 网关当前不调用 `OnResponseHeaders` | 同上 `runWasmRequestHooks` / `applyWasmResponseBody` | 57 至 116 |
| 网关把请求头拷进 `HookContext.Headers`，请求结束后不写回 `http.Request` | 同上 `newPluginHookContext` | 31 至 46 |
| 响应体与流式块出错时网关回退原文 | 同上 `applyWasmResponseBody`、`applyWasmStreamChunk` | 97 至 116 |
| 模块依赖已声明沙箱运行时 v1.9.0，源码尚未 import | `enterprise/apps/gateway/go.mod` | 16 |
| 本机无 `wat2wasm` / `tinygo`；Go 1.26.1 可编 wasm，但 wasip1 产物依赖 WASI 导入 | 本机 `which wat2wasm`、`go version` | 起草时实测 |
| AGW-04 测试用仅含 magic 的最小二进制，断言不支持前缀 | `runtime_test.go` `TestExternalWasmIsRecordedAsFailed`；`plugin_handlers_test.go` `TestPluginsListIncludesFailed` | runtime_test.go 32 至 68；plugin_handlers_test.go 14 至 54 |

沙箱运行时 v1.9.0 已核对的 API（以本地模块缓存为准）：

- `wazero.NewRuntimeConfig().WithMemoryLimitPages(uint32).WithCloseOnContextDone(true)`
- `wazero.NewRuntimeWithConfig`、`CompileModule`、`InstantiateModule`
- `CompiledModule.ImportedFunctions()`
- `wazero.NewModuleConfig().WithName(...).WithStartFunctions()`（空参数表示不跑 `_start`）
- `api.Module.ExportedMemory("memory")`、`ExportedFunction`、`Close`、`IsClosed`
- `api.Function.Call(ctx, params ...uint64)`
- `api.Memory.Read` / `Write` / `Size` / `Grow`
- 超时关闭后 `Call` 返回错误且模块 `IsClosed()==true`

## 3. In scope / Out of scope

### In scope

- ABI v1：guest 导出 `memory` 与五个钩子；数据走线性内存；宿主不注册任何 host 函数，不实例化 WASI。
- `NewWazeroPlugin` 真正编译、校验摘要、实例化并绑定钩子。
- 清单新增可选 `wasm.sha256`、`wasm.timeout_ms`、`wasm.memory_limit_pages`，以及顶层 `fail_policy`。
- 每次钩子调用带超时 context 与内存页上限；超时、崩溃、畸形返回按失败策略处理。
- `Manager.RunResponseHeaders`：让响应头钩子能在 wasmhost 层被调用；不改网关调用顺序。
- 内置纯变换插件：`credential-relocate`（凭据位置转换）、`request-sign`（请求签名）。
- 示例清单放在 `enterprise/plugins/`，默认 `enabled: false`。
- 更新 AGW-04 的外部模块失败测试：不完整二进制仍不得进入已加载列表，失败原因改为编译/实例化/导出错误。
- 测试用手工按 Wasm 二进制格式编码的最小模块做端到端 guest 调用。

### Out of scope

- 管理台插件页、草稿/发布工作流、非对称签名校验（主规划 FR-3 的签名与发布流）。
- 外部 HTTP 扩展回调（宿主不给网络能力）、IP 名单、通用请求体改写。
- 把 `HookContext.Headers` 写回 `http.Request`，以及网关开始调用 `OnResponseHeaders`（会改 `plugin_chain.go` 调用顺序）。
- 改内置 4 插件的钩子语义、改网关钩子调用顺序、改 `plugin_handlers.go` 响应字段。
- 用 wasip1 / WASI 编译的 guest（与「宿主不给文件/环境/网络」冲突）。

### 第一版收窄（相对主规划 AGW-27）

| 主规划条目 | 第一版做法 | 原因 |
| --- | --- | --- |
| FR-3 签名或摘要登记，先草稿再发布 | 只做可选 sha256 摘要；声明了就必须一致。不做签名、不做草稿态 | 发布流在管理台，超出本子规划边界 |
| FR-4 五类能力插件 | 落地凭据位置转换与请求签名两个内置纯变换插件 | HTTP 回调需要宿主网络；IP 名单与通用变换可后续用 ABI guest 或再加内置 |
| 管理台插件页 | 不做 | 用户边界不含管理台 |
| 请求体改写 | 请求体钩子只能继续或拒绝 | 现有 `OnRequestBody` 不返回新 body |
| 网关侧改请求头 / 调响应头 | wasmhost 与 `HookContext` 上可改、可测；网关本期不写回头、不调响应头 | 禁止改网关调用顺序 |
| 响应路径 fail_closed 拒绝已生成响应 | Manager 返回 error；网关现有逻辑回退原文 | 禁止改 `plugin_chain.go` |

## 4. 契约引用

主规划第 5 节冻结契约 C-01 至 C-06 不覆盖插件 ABI。本规划新增并冻结 **插件 ABI v1**（仅 wasmhost 内部契约，不改主规划 C-编号）。失败记录继续沿用 AGW-04：`PluginFailure{name, reason}` 出现在 `Failed()` 与列表 `data.failed`。

实现主规划 AGW-27 FR-1 / FR-2 / FR-3（摘要部分）/ FR-4（两类纯变换）。

### ABI v1（写入 `abi.go` 包注释）

版本号：`1`。Guest 必须导出名为 `memory` 的线性内存，以及下列五个函数，签名一律为 `(param i32 i32) (result i32)`：

| 导出名 | 对应 Plugin 方法 | hook_id |
| --- | --- | --- |
| `agx_on_request_headers` | `OnRequestHeaders` | 1 |
| `agx_on_request_body` | `OnRequestBody` | 2 |
| `agx_on_response_headers` | `OnResponseHeaders` | 3 |
| `agx_on_response_body` | `OnResponseBody` | 4 |
| `agx_on_stream_chunk` | `OnStreamChunk` | 5 |

可选导出：

- `agx_abi_version`：`() -> i32`，若存在则必须返回 `1`，否则加载失败。
- `agx_alloc`：`(i32) -> i32`，按字节数分配；返回 `0` 视为分配失败。

钩子参数：`in_ptr`、`in_len`，指向宿主写入的输入块。

钩子返回值：

- `0` = `ActionContinue`
- `1` = `ActionStop`
- 其它任何值 = 畸形返回

内存布局（小端）：

1. 偏移 `0..3`：`out_ptr` u32
2. 偏移 `4..7`：`out_len` u32
3. 输入块：若导出 `agx_alloc`，宿主先调用它再写入返回指针；否则写到偏移 `16`。guest 必须保证内存在调用前已足够大。

输入块：

```text
u32 magic = 0x31584741   // ASCII "AGX1" 小端
u32 abi_version = 1
u32 hook_id              // 1..5
u32 flags                // bit0 = end_of_stream；请求头/响应头钩子 flags=0
string tenant_id
string user_id
string route
string method
string client_ip
map headers
map properties
bytes body               // 请求头/响应头钩子 body 长度为 0
```

编码：`string` / `bytes` = `u32 len` + 原始字节；`map` = `u32 count` + `count` 组 `(string key, string value)`。键按字典序写入，保证稳定。

输出块（钩子返回后宿主读取偏移 0 的 `out_ptr/out_len`）：

- `out_len == 0`：不改 headers / properties / body / stop 字段。
- `out_len > 0`：解析下列结构，magic 必须是 `0x31584741`：

```text
u32 magic
u32 stop_status
bytes stop_body
map headers        // count=0 表示不改；count>0 表示按 key 覆盖写入（overlay）
map properties     // 同上，overlay 进 HookContext.Properties
u32 body_flag      // 0=不改 body；1=用后面的 bytes 替换
bytes body
```

所有权：

- 输入块由宿主写入，guest 只在本次钩子调用期间读取，返回后宿主不再保证内容。
- 输出块由 guest 写在自己的线性内存里，宿主在钩子返回后立即拷贝。
- 线性内存归 guest 实例所有；宿主不把宿主指针交给 guest。
- 同一插件实例的钩子调用串行（实例级 mutex）。`Call` 非并发安全。

宿主能力：

- 不注册 host module，不实例化 WASI。
- 编译后若 `ImportedFunctions()` 非空，加载失败，原因含 `host imports are not allowed`。
- `ModuleConfig` 不调用 `WithEnv` / `WithFS` / `WithArgs` / `WithStdin`。
- `WithStartFunctions()` 不传名字，跳过 `_start`。

### 资源限制

| 项 | 清单字段 | 缺省 | 合法范围 |
| --- | --- | --- | --- |
| 单次钩子超时 | `wasm.timeout_ms` | 100 | 1 至 5000；0 或缺省用 100 |
| 内存页上限 | `wasm.memory_limit_pages` | 16（1 MiB） | 1 至 256；0 或缺省用 16 |

每个外部插件自建独立 Runtime：`WithMemoryLimitPages(limit)` + `WithCloseOnContextDone(true)`。钩子调用使用 `context.WithTimeout`。超时后运行时关闭该模块；下一次钩子调用若发现 `IsClosed()`，按同一份已校验字节重新实例化。重实例化失败则按失败策略处理。

模块声明的最小内存页数大于上限时，实例化失败，进入 `Failed()`。

### 失败策略

清单顶层字段 `fail_policy`：`fail_open` 或 `fail_closed`。

缺省判定（按顺序）：

1. `fail_policy` 显式为 `fail_open` 或 `fail_closed` 时用该值。
2. 否则若 `type` 等于 `security`（大小写不敏感），用 `fail_closed`。
3. 否则若插件 `name` 含 `waf` 或 `security`（大小写不敏感），用 `fail_closed`。
4. 否则 `fail_open`。

运行期失败包括：超时、trap/崩溃、模块已关闭且无法重建、返回值不是 0/1、输出块截断或 magic 不符、内存读写越界、`agx_alloc` 失败。

- `fail_open`：该钩子视为未执行，返回 `ActionContinue` 与 nil error；不改 `HookContext`。
- `fail_closed`：请求头/请求体/响应头钩子设置 `StopStatus=503`、`StopBody={"code":"50301","message":"plugin failed"}`，返回 `ActionStop` 与 nil error（网关只把 `ErrStopped` 当成拒绝）。响应体/流式块钩子返回 `ActionContinue`、原始 body、以及 non-nil error，让 Manager 记下失败；网关现有逻辑回退原文。

加载期失败（缺文件、sha256 不符、编译失败、存在 import、缺 `memory` 或五个钩子、`agx_abi_version` 不是 1、实例化失败）一律进入 `Failed()`，插件不进入 `List()`。加载失败不走 fail_open。

### 摘要校验

- 字段：`wasm.sha256`，可选，小写或大写十六进制，长度 64。
- 未声明：仍允许加载（第一版）。
- 已声明：读取二进制后计算 SHA-256，与声明值做大小写不敏感比较；不一致则失败，原因含 `sha256 mismatch`。
- 声明值不是 64 位十六进制：失败，原因含 `invalid sha256`。

### 关键决策与不变量

- 内置 `builtin:` 路径不走沙箱，4 个现有内置插件行为不变。
- 外部模块任何加载失败都不得进入已加载列表。
- 一个插件钩子失败不得让其它已加载插件从 `List()` 消失。
- 不把第三方运行时名字写进提交说明。

## 5. 改动清单

### T-1 ABI 编解码与包注释

- 位置：新建 `enterprise/apps/gateway/internal/wasmhost/abi.go`。
- 改之前：无 ABI 文件。
- 改之后：导出常量 `ABIVersion=1`、`abiMagic=0x31584741`、五个导出名、输入/输出编解码函数 `encodeHookInput` / `decodeHookOutput`。包注释写全第 4 节 ABI。解码失败返回 error，供畸形返回判定。

### T-2 清单字段

- 位置：`loader.go` `Manifest`、`WasmSpec`（约 13 至 36 行）。
- 改之前：无 `fail_policy`、`sha256`、`timeout_ms`、`memory_limit_pages`。
- 改之后：

```go
type Manifest struct {
    // 现有字段保持
    FailPolicy string `yaml:"fail_policy"`
}
type WasmSpec struct {
    Binary           string   `yaml:"binary"`
    ConfigSchema     string   `yaml:"config_schema"`
    HostCapabilities []string `yaml:"host_capabilities"`
    SHA256           string   `yaml:"sha256"`
    TimeoutMS        int      `yaml:"timeout_ms"`
    MemoryLimitPages uint32   `yaml:"memory_limit_pages"`
}
```

增加 `func (m Manifest) resolvedFailPolicy() string`、`func (m Manifest) hookTimeout() time.Duration`、`func (m Manifest) memoryLimitPages() uint32`，规则见第 4 节。

### T-3 外部模块加载与执行

- 位置：`manager.go` `NewWazeroPlugin`（258 至 265 行）；新建 `wazero_plugin.go`。
- 改之前：文件存在即返回 `external wasm execution is not supported yet`。
- 改之后：`NewWazeroPlugin` 调用 `loadExternalPlugin(m)`：
  1. `os.ReadFile`；失败则 `wasm binary missing`。
  2. 若声明 sha256，校验摘要。
  3. 建 Runtime，CompileModule；有 import 则失败。
  4. 检查导出：`memory` + 五钩子；可选 `agx_abi_version`。
  5. Instantiate；失败则返回 error。
  6. 返回 `*ExternalPlugin`，实现 `Plugin` 全部方法。
- `Start` 保存 config，不向 guest 注入 env。
- 每个钩子：加锁 → 确保实例存活 → 编码输入 → 写内存 → `Call` → 解码输出 → 应用到 `HookContext` → `ctx.record(name)`。
- `OnResponseBody` / `OnStreamChunk`：`body_flag==1` 时返回新 body，否则返回入参 body。
- `OnRequestBody`：忽略输出 body（接口不能改写请求体），仍应用 headers/properties overlay 与 Stop。
- `Close`：关闭 module 与 Runtime。
- 删除「不支持」错误前缀。`runtime.go` 若仍不存在则不新建空文件。

### T-4 Manager 响应头钩子

- 位置：`manager.go`，在 `RunRequestBody` 之后新增 `RunResponseHeaders`。
- 改之前：Manager 没有响应头入口。
- 改之后：与 `RunRequestHeaders` 相同的 `runHooks` + `safeHook` 模式，调用 `p.OnResponseHeaders`。不改 `plugin_chain.go`。

### T-5 内置凭据位置转换与请求签名

- 位置：`builtin.go` `newBuiltinPlugin`（8 至 22 行）增加两个名字；文件末尾追加实现。
- `credential-relocate` / `wasm-credential-relocate`：
  - `config.from` 缺省 `Authorization`
  - `config.to` 缺省 `X-Api-Key`
  - `config.strip_bearer` 缺省 true：若值以 `Bearer `（大小写不敏感）开头则去掉前缀和空白
  - `config.remove_source` 缺省 false
  - `OnRequestHeaders`：源 header 非空时写入目标 header；`remove_source` 为 true 时删除源 header
- `request-sign` / `wasm-request-sign`：
  - `config.secret` 必须非空，否则 `Start` 失败
  - `config.header` 缺省 `X-Agx-Signature`
  - `OnRequestBody`：`HMAC-SHA256(secret, body)` 的小写十六进制写入目标 header
- 两个插件其余钩子返回 Continue，body 原样返回。

### T-6 示例清单

- 新建 `enterprise/plugins/wasm-credential-relocate/manifest.yaml` 与 `enterprise/plugins/wasm-request-sign/manifest.yaml`。
- `runtime: wasm`，`binary: builtin:credential-relocate` / `builtin:request-sign`，`enabled: false`。
- 不把真实密钥写入仓库；request-sign 示例清单只放本地演示用占位值，测试里用独立的短字符串。

### T-7 测试夹具与用例

- 新建 `wasm_encode_test.go`：按 Wasm 二进制格式编码最小模块（magic/version/type/function/memory/export/code）。文件头注释写明：本机无 wat2wasm；编码器直接产出 `.wasm` 字节；不经过 wasip1。
- 夹具至少包括：五钩子均返回 0 的空操作模块；请求头 overlay 写入 `X-Agx-Demo=1`；请求体含 `deny-me` 则返回 1 并写 Stop；响应头 overlay；响应体把 `aaa` 换成 `bbb`；流式块同样替换；请求头钩子死循环；响应体钩子 `unreachable`；声明 1 页内存且钩子内 `memory.grow` 增长 32 页；返回 99；输出 magic 错误；缺少某一个钩子导出；带 `env.noop` import。
- 新建 `abi_v1_test.go`、`external_exec_test.go`、`fail_policy_test.go`、`builtin_transform_test.go`。
- 修改 `runtime_test.go` `TestExternalWasmIsRecordedAsFailed`：仍断言不进入 `List()` 且 `Failed()` 含 `ext-demo`；原因改为编译或校验失败，不再断言 `external wasm execution is not supported yet`。仅 magic 的二进制应编译失败。
- `plugin_handlers_test.go` 继续用仅 magic 二进制；加载失败后 `data.failed` 仍应有 `ext-demo`，该文件不必改。若实测失败再改断言，且只改测试。

## 6. FR / NFR / AC

- **FR-1**：WHEN 启用的外部清单指向合法 ABI v1 模块且摘要未声明或一致，THEN 插件进入已加载列表，五个钩子按第 4 节语义执行。
  - AC-1.1 [abi-load]：合法模块 `Reload` 后出现在 `List()`，`Failed()` 为空。
  - AC-1.7 [abi-codec]：输入块编码后再按同一布局解码，字段与写入值一致。
  - AC-1.2 [hook-request-headers]：请求头钩子 overlay 后 `HookContext.Headers` 含 guest 写入的键。
  - AC-1.3 [hook-request-body-stop]：请求体钩子返回拒绝后 Manager 返回 `ErrStopped`，`StopStatus` 与 `StopBody` 来自输出块。
  - AC-1.4 [hook-response-headers]：`RunResponseHeaders` 后响应头 overlay 生效。
  - AC-1.5 [hook-response-body]：响应体钩子替换 body。
  - AC-1.6 [hook-stream-chunk]：流式块钩子替换 chunk。
- **FR-2**：WHEN 二进制缺失、sha256 不符、存在 host import、缺少必要导出或实例化失败，THEN 插件不进入已加载列表，`Failed()` 含名称与原因。
  - AC-2.1 [missing-binary]：清单指向不存在的文件，失败原因含 `wasm binary missing`。
  - AC-2.2 [sha256-mismatch]：声明错误摘要，失败原因含 `sha256 mismatch`。
  - AC-2.3 [missing-export]：缺少一个钩子导出，失败原因含该导出名。
  - AC-2.4 [host-import-rejected]：模块带 import，失败原因含 `host imports are not allowed`。
  - AC-2.5 [invalid-magic-still-failed]：仅 magic 的二进制不得进入已加载列表。
- **FR-3**：WHEN 钩子超时、崩溃、超内存或畸形返回，THEN 按该插件失败策略处理，其它请求与其它插件不受牵连。
  - AC-3.1 [timeout-fail-open]：死循环 guest + `fail_open`，钩子在超时后返回 Continue，随后另一次空操作调用仍成功。
  - AC-3.2 [crash-fail-closed]：`unreachable` + 安全类缺省或显式 `fail_closed`，请求体钩子返回 `ActionStop` 且 `StopStatus=503`。
  - AC-3.3 [memory-limit]：内存上限 1 页且 guest `memory.grow` 超出，按失败策略处理。
  - AC-3.4 [malformed-return]：返回 99 或输出 magic 错误，按失败策略处理。
  - AC-3.5 [default-fail-open]：未声明 `fail_policy` 且非安全类，畸形返回后 Continue。
- **FR-4**：WHEN 加载凭据位置转换或请求签名内置插件，THEN 请求头或请求体阶段完成纯变换。
  - AC-4.1 [credential-relocate]：`Authorization: Bearer abc` 转到 `X-Api-Key: abc`。
  - AC-4.2 [request-sign]：请求体钩子写入 `X-Agx-Signature`，值等于 HMAC-SHA256 十六进制。
  - AC-4.3 [example-manifests]：两份示例清单能被 `LoadManifest` 解析，且 `enabled` 为 false。
- **FR-5**：WHEN 加载现有四个内置插件，THEN 行为与升级前一致。
  - AC-5.1 [builtin-unaffected]：`builtin:keyword-rewrite` 仍进入已加载列表；包内既有 keyword / WAF 测试继续通过。
- **NFR-1**：宿主不向 guest 提供网络、文件、环境变量；超时后模块可被关闭并在后续调用中重建。对应验收见 AC-2.4 与 AC-3.1。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | abi-load | REQ | T-3 | enterprise/apps/gateway/internal/wasmhost/external_exec_test.go::TestExternalABIModuleLoads | List 含插件名且 Failed 为空 |
| AC-1.7 | abi-codec | REQ | T-1 | enterprise/apps/gateway/internal/wasmhost/abi_v1_test.go::TestABIRoundTripInput | 解码后的 tenant/route/body 与编码前一致 |
| AC-1.2 | hook-request-headers | REQ | T-3 | enterprise/apps/gateway/internal/wasmhost/external_exec_test.go::TestExternalHookRequestHeadersOverlay | Headers 含 guest 写入键值 |
| AC-1.3 | hook-request-body-stop | REQ | T-3 | enterprise/apps/gateway/internal/wasmhost/external_exec_test.go::TestExternalHookRequestBodyStop | 返回 ErrStopped 且 StopStatus/StopBody 匹配 |
| AC-1.4 | hook-response-headers | REQ | T-4 | enterprise/apps/gateway/internal/wasmhost/external_exec_test.go::TestExternalHookResponseHeadersOverlay | RunResponseHeaders 后 Headers 被 overlay |
| AC-1.5 | hook-response-body | REQ | T-3 | enterprise/apps/gateway/internal/wasmhost/external_exec_test.go::TestExternalHookResponseBodyRewrite | 返回 body 被替换 |
| AC-1.6 | hook-stream-chunk | REQ | T-3 | enterprise/apps/gateway/internal/wasmhost/external_exec_test.go::TestExternalHookStreamChunkRewrite | 返回 chunk 被替换 |
| AC-2.1 | missing-binary | REQ | T-3 | enterprise/apps/gateway/internal/wasmhost/external_exec_test.go::TestExternalMissingBinaryRecorded | Failed 原因含 wasm binary missing |
| AC-2.2 | sha256-mismatch | REQ | T-3 | enterprise/apps/gateway/internal/wasmhost/external_exec_test.go::TestExternalSHA256MismatchRecorded | Failed 原因含 sha256 mismatch |
| AC-2.3 | missing-export | REQ | T-3 | enterprise/apps/gateway/internal/wasmhost/external_exec_test.go::TestExternalMissingExportRecorded | Failed 原因含缺失的导出名 |
| AC-2.4 | host-import-rejected | REQ | T-3 | enterprise/apps/gateway/internal/wasmhost/external_exec_test.go::TestExternalHostImportRejected | Failed 原因含 host imports are not allowed |
| AC-2.5 | invalid-magic-still-failed | REQ | T-7 | enterprise/apps/gateway/internal/wasmhost/runtime_test.go::TestExternalWasmIsRecordedAsFailed | 不进入 List 且 Failed 含 ext-demo |
| AC-3.1 | timeout-fail-open | REQ | T-3 | enterprise/apps/gateway/internal/wasmhost/fail_policy_test.go::TestExternalTimeoutFailOpen | 超时后 Continue，后续空操作钩子仍成功 |
| AC-3.2 | crash-fail-closed | REQ | T-3 | enterprise/apps/gateway/internal/wasmhost/fail_policy_test.go::TestExternalCrashFailClosed | ActionStop 且 StopStatus 为 503 |
| AC-3.3 | memory-limit | REQ | T-3 | enterprise/apps/gateway/internal/wasmhost/fail_policy_test.go::TestExternalMemoryLimitFailOpen | 超页后按 fail_open 继续且不 panic |
| AC-3.4 | malformed-return | REQ | T-3 | enterprise/apps/gateway/internal/wasmhost/fail_policy_test.go::TestExternalMalformedReturnFailClosed | 畸形返回触发 fail_closed 的 Stop |
| AC-3.5 | default-fail-open | REQ | T-2 | enterprise/apps/gateway/internal/wasmhost/fail_policy_test.go::TestExternalDefaultFailOpen | 非安全类缺省 Continue |
| AC-4.1 | credential-relocate | REQ | T-5 | enterprise/apps/gateway/internal/wasmhost/builtin_transform_test.go::TestCredentialRelocateMovesBearer | X-Api-Key 得到去掉 Bearer 的值 |
| AC-4.2 | request-sign | REQ | T-5 | enterprise/apps/gateway/internal/wasmhost/builtin_transform_test.go::TestRequestSignWritesHMAC | 签名头等于 HMAC-SHA256 十六进制 |
| AC-4.3 | example-manifests | REQ | T-6 | enterprise/apps/gateway/internal/wasmhost/builtin_transform_test.go::TestExampleTransformManifestsParse | 两份示例清单 enabled 为 false 且 binary 指向对应 builtin |
| AC-5.1 | builtin-unaffected | REQ | T-7 | enterprise/apps/gateway/internal/wasmhost/runtime_test.go::TestBuiltinPluginStillLoads | 内置清单进入已加载列表 |

## 7. 测试命令

运行前不需要安装 wat2wasm。测试夹具由 `wasm_encode_test.go` 生成。

```bash
cd enterprise/apps/gateway && go test ./internal/wasmhost/... ./internal/server/... -count=1 && go vet ./...
```

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/wasmhost/... ./internal/server/... -count=1 && go vet ./...`

## 8. 回滚方式

回退该提交即恢复 AGW-04 行为：外部 Wasm 再次在构建阶段返回不支持。清单新字段为加性，旧清单可继续加载。`GATEWAY_WASM_PLUGINS=off` 仍可关闭整个插件宿主。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/wasmhost/**
enterprise/plugins/**
enterprise/apps/gateway/internal/server/plugin_handlers_test.go
```

- 不得碰：`builtin.go` 里现有 4 个插件的钩子函数体、`plugin_chain.go`、`server.go` 调用顺序、管理台、主规划冻结契约。
- 允许在 `builtin.go` 追加新插件类型与 `newBuiltinPlugin` 分支。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

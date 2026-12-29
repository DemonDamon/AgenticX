# SP-06a: 独立权限隔离本地 CUA Helper 守护进程、跨平台驱动抽象与逐应用信任门禁

Planned-with: Gemini 4 Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-29-near-live-prv-master
Trace: 1

**起草时核对过的仓库状态：** `main@d0e265aca`，2026-12-29。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

在 `agenticx/tools/live_cua/` 下落地独立权限隔离的本地 CUA Helper 守护进程（UDS/loopback NDJSON + 一次性 token 鉴权）、逐应用信任白名单门禁（`AppTrustPolicy`）、跨平台原生驱动抽象（macOS / Windows / Linux + DryRun 内存驱动）及优雅降级客户端，使动作在到达 OS 驱动前强制经过鉴权、应用信任、代际栅栏、安全门禁与动作后校验。

## 2. 根因与证据

对应主规划 `G-06`（`research/near-live-prv/brief.md`）。Wave 1 已落地 `GenerationFence`、`ActionRiskGate`、`PostActionVerifier`（`f39b61038`），但桌面端缺乏独立进程边界、跨平台驱动抽象和逐应用信任控制。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| Wave 1 协议底座已提供 `GenerationFence` 与 `ActionRiskGate` | `agenticx/tools/live_cua/protocol.py` (`GenerationFence`, `ActionRiskGate`) | 1-180 |
| Wave 1 动作后校验器已提供 `PostActionVerifier` | `agenticx/tools/live_cua/verifier.py` (`PostActionVerifier`) | 1-120 |
| `agenticx/tools/live_cua/__init__.py` 为包统一导出入口 | `agenticx/tools/live_cua/__init__.py` | 1-45 |

## 3. In scope / Out of scope

### In scope

- 新增 `agenticx/tools/live_cua/helper_protocol.py`（`AppTrustPolicy`、`HelperRequest`、`HelperResponse`、NDJSON 编解码、错误码常量、`endpoint`/`token` 读写辅助）
- 新增 `agenticx/tools/live_cua/drivers.py`（`DriverCapabilities`、`DriverFrame`、`CuaPlatformDriver` Protocol、`DryRunMemoryDriver`、`MacOSAxDriver`、`WindowsUiaDriver`、`LinuxAtSpiDriver`、`select_platform_driver`）
- 新增 `agenticx/tools/live_cua/helper_server.py`（`CuaHelperServer`：支持 UDS `0o600` 与 loopback TCP 监听、恒定时间 token 校验、集成 `AppTrustPolicy` + `GenerationFence` + `ActionRiskGate` + `PostActionVerifier`、支持 `ping`/`capabilities`/`execute_action`/`preempt`/`clear_preempt`/`trust_app`/`revoke_app`/`list_trusted_apps`）
- 新增 `agenticx/tools/live_cua/helper_client.py`（`CuaHelperClient`：通过发现文件或显式地址连接 Helper，未启动或连接失败时返回 `{ok: False, error: "helper_unavailable", degraded: True}`）
- 更新 `agenticx/tools/live_cua/__init__.py` 追加导出新公共符号
- 新增单元测试与真实本地套接字端到端测试 `tests/test_live_cua_helper.py`

### Out of scope

- 不修改 `desktop/**`、`enterprise/**`、`agenticx/studio/server.py`、`agenticx/cli/agent_tools.py`、`agenticx/tools/prv/**`。
- 不在测试中对宿主真实桌面发起鼠标点击或键盘输入（所有端到端守护进程测试使用 `DryRunMemoryDriver`）。
- 不新增任何第三方 Python 依赖，仅使用 Python 标准库（`asyncio`/`socket`/`threading`/`hmac`/`secrets`/`json`/`pathlib`/`sys`）。

## 4. 契约引用

完整实现主规划 `C-06` Python 侧契约：

- 发现文件：`cua_helper.endpoint`（JSON：`{"transport": "unix"|"tcp", "socket_path"?: str, "host"?: str, "port"?: int, "pid": int}`）与 `cua_helper.token`（`0o600`）。
- NDJSON 协议：
  - 请求：`{"id": str, "token": str, "method": str, "params": dict}\n`
  - 响应：`{"id": str, "ok": bool, "result"?: dict, "error"?: str, "detail"?: str, "degraded"?: bool}\n`
- 统一错误码：`auth_failed`、`app_consent_required`、`app_denied`、`stale_generation`、`human_preempted`、`risk_denied`、`risk_confirm_required`、`helper_unavailable`、`unknown_method`。
- `AppTrustPolicy`：
  - 默认拒绝凭据管理器集合：`{"keychain access", "1password", "bitwarden", "keepassxc"}`（大小写不敏感匹配）；
  - 评估顺序：`denied_apps` → `("deny", "app_denied")`；`trusted_apps` → `("allow", "app_trusted")`；其余 → `("confirm", "app_consent_required")`。
- `execute_action` 强制校验顺序：
  1. 一次性 `token` 恒定时间校验（失败 → `auth_failed`）；
  2. 人工抢占态检查（`risk_gate.preempted` → `human_preempted`）；
  3. 逐应用信任检查（`active_app` → `app_denied` / `app_consent_required`）；
  4. `GenerationFence` 代际检查（如提供 `expected_generation` 且不匹配 → `stale_generation`）；
  5. `ActionRiskGate` 风险评估（`deny` → `risk_denied`；`confirm` 且未传 `confirmed=True` → `risk_confirm_required`）；
  6. 驱动执行动作并执行 `PostActionVerifier` 回看校验，返回 `{executed: True, generation_id, verify: {...}}`。

### 关键决策与不变量

- Python 编码规范铁律：所有文件顶部带 `Author: Damon Li` docstring，全英文注释与 docstring，严禁相对导入，严禁代码内 emoji。
- 套接字安全不变量：UDS 文件权限强制 `0o600`，TCP 监听严格绑定 `127.0.0.1`，token 使用 `hmac.compare_digest` 校验。
- 优雅降级不变量：无 Helper 运行、连接被拒或 `AGX_CUA_HELPER_ENABLED=0` 时，`CuaHelperClient` 必须返回 `{"ok": False, "error": "helper_unavailable", "degraded": True}`，不抛出未捕获异常。

## 5. 改动清单

### T-1 新增 `helper_protocol.py` 与 `drivers.py`

- 位置：新建 `agenticx/tools/live_cua/helper_protocol.py` 和 `agenticx/tools/live_cua/drivers.py`。
- 改之前：无此文件。
- 改之后：实现 `AppTrustPolicy`、NDJSON 编解码、发现文件原子写入与权限设置，以及 `CuaPlatformDriver`、`DryRunMemoryDriver`、`MacOSAxDriver`、`WindowsUiaDriver`、`LinuxAtSpiDriver`、`select_platform_driver`。

### T-2 新增 `helper_server.py`、`helper_client.py`、更新 `__init__.py` 及端到端测试

- 位置：新建 `agenticx/tools/live_cua/helper_server.py`、`agenticx/tools/live_cua/helper_client.py`，更新 `agenticx/tools/live_cua/__init__.py`，新建 `tests/test_live_cua_helper.py`。
- 改之前：无独立 Helper 服务端与客户端。
- 改之后：实现真实 UDS/TCP NDJSON 多线程或异步本地守护进程及客户端，集成 6 步安全流水线，并在 `tests/test_live_cua_helper.py` 实测握手鉴权、应用信任门禁、代际/风险/抢占拦截、跨平台驱动探针和无 Helper 降级。

## 6. FR / NFR / AC

- **FR-1**：WHEN 客户端通过 UDS 或 loopback TCP 向 `CuaHelperServer` 发起 NDJSON 请求，THEN 错误/缺失 token 一律返回 `auth_failed`，合法 token 完成 `ping` 与 `capabilities` 握手。
  - AC-1.1 [auth_handshake]：启动真实本地 Helper（`tmp_path`），断言错误 token 被拒 `auth_failed`，正确 token 握手成功返回驱动能力。
- **FR-2**：WHEN 对不同应用执行 `execute_action`，THEN 凭据类应用返回 `app_denied`，未信任应用返回 `app_consent_required`，调用 `trust_app` 授权后正常执行并返回 `PostActionVerifier` 结果。
  - AC-2.1 [app_trust_gate]：实测 `1Password` 返回 `app_denied`、未信任 `Notes` 返回 `app_consent_required`、`trust_app("Notes")` 后点击执行成功且 `verify.status == "confirmed"`。
- **FR-3**：WHEN 传入过期代际、不可逆动作或触发人工抢占，THEN Helper 在驱动执行前拦截并返回对应错误码（`stale_generation`、`risk_confirm_required`、`human_preempted`），且驱动调用计数为 0。
  - AC-3.1 [fence_risk_preempt]：验证三类拦截均阻止驱动执行，且 `clear_preempt` 后恢复。
- **FR-4**：WHEN Helper 未启动、端口不可达或 `AGX_CUA_HELPER_ENABLED=0`，THEN `CuaHelperClient` 返回 `ok=False, error="helper_unavailable", degraded=True` 且平台驱动选择器返回合理能力探针不崩溃。
  - AC-4.1 [graceful_degrade, platform_drivers]：验证无 Helper 优雅降级与三大平台驱动能力探针结构完整。
- **NFR-1**：全套测试仅在 `tmp_path` 与 loopback/UDS 运行，总耗时低于 5 秒且测试结束无残留后台线程或套接字文件。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | auth_handshake | Q-3 | T-2 | `tests/test_live_cua_helper.py::test_helper_server_enforces_token_handshake` | 错误 token 返回 `ok=False, error="auth_failed"`；正确 token 调 `ping` 与 `capabilities` 返回 `ok=True` |
| AC-2.1 | app_trust_gate | Q-3 | T-1 | `tests/test_live_cua_helper.py::test_helper_enforces_per_app_trust_policy` | `1Password` 返回 `app_denied`；未信任 `Notes` 返回 `app_consent_required`；`trust_app("Notes")` 后 `execute_action` 返回 `ok=True` 且 `verify.status == "confirmed"` |
| AC-3.1 | fence_risk_preempt | Q-1 | T-2 | `tests/test_live_cua_helper.py::test_helper_blocks_stale_generation_risk_and_preempt` | 过期 `expected_generation` 返回 `stale_generation`；未确认删除动作返回 `risk_confirm_required`；`preempt` 后返回 `human_preempted` 且驱动不执行 |
| AC-4.1 | graceful_degrade | Q-1,Q-2 | T-2 | `tests/test_live_cua_helper.py::test_helper_client_degrades_gracefully_when_unavailable` | 无运行中 Helper 或 `AGX_CUA_HELPER_ENABLED=0` 时返回 `ok=False, error="helper_unavailable", degraded=True` |
| AC-4.1 | platform_drivers | Q-1 | T-1 | `tests/test_live_cua_helper.py::test_platform_driver_probes_and_selector` | 验证 `MacOSAxDriver`、`WindowsUiaDriver`、`LinuxAtSpiDriver`、`DryRunMemoryDriver` 的 `capabilities()` 字段完整且 `select_platform_driver` 返回有效驱动 |

## 7. 测试命令

```bash
/opt/miniconda3/bin/python3.13 -m pytest -o addopts="" tests/test_live_cua_helper.py tests/test_live_cua_protocol.py tests/test_live_cua_stream.py -v
```

### 7.1 完成判定

- 判定命令：`/opt/miniconda3/bin/python3.13 -m pytest -o addopts="" tests/test_live_cua_helper.py tests/test_live_cua_protocol.py tests/test_live_cua_stream.py -q`

## 8. 回滚方式

运行时设置 `AGX_CUA_HELPER_ENABLED=0` 即禁用 Helper 客户端连接；代码层面回退本子规划提交即可移除新增文件。

## 9. 越界边界（no-scope-creep）

```text
agenticx/tools/live_cua/*.py
tests/test_live_cua_*.py
```

- 不得碰的文件或函数：`agenticx/studio/**`、`agenticx/cli/**`、`agenticx/tools/prv/**`、`desktop/**`、`enterprise/**`。
- 清单以外的改动一律先问用户。

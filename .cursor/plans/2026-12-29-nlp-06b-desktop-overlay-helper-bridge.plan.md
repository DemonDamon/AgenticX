# SP-06b: Electron 全屏透明点击穿透圈注 Overlay 与主进程 CUA Helper 桥接

Planned-with: Gemini 4 Neon
Suggested-Impl-Model: Grok 4.7
Plan-Kind: sub
Parent-Plan: 2026-12-29-near-live-prv-master
Trace: 1

**起草时核对过的仓库状态：** `main@d0e265aca`，2026-12-29。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

在 `desktop/electron/` 中落地全屏透明点击穿透圈注 Overlay 窗口管理器（`cua-overlay.ts`）与主进程 CUA Helper NDJSON 桥接及 IPC 处理器（`cua-helper-bridge.ts`），并以最小侵入方式挂载至 `main.ts`、`preload.ts` 和 `src/global.d.ts`，做到无 Helper 时优雅降级、主进程构建 `tsc -p electron/tsconfig.json` 零错误。

## 2. 根因与证据

对应主规划 `G-06`（`research/near-live-prv/brief.md`）。Electron 主进程目前通过 `registerEarlyIpc()` 集中注册早期 IPC，尚无跨应用屏幕透明圈注层与本地 CUA Helper 进程通信桥。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 主进程早期 IPC 在 `registerEarlyIpc()` 注册 | `desktop/electron/main.ts` (`registerEarlyIpc`, `registerChromeCookieImportIpc()`) | 8006-8009 |
| Preload 在 `contextBridge.exposeInMainWorld` 末尾暴露 Near 浏览器与扩展 IPC | `desktop/electron/preload.ts` (`saveNearBrowserScreenshot`, `importChromeCookies`) | 1384-1393 |
| 渲染层全局类型声明位于 `desktop/src/global.d.ts` | `desktop/src/global.d.ts` (`saveNearBrowserScreenshot`) | 2122-2130 |
| Electron 编译配置独立且当前 0 错误 | `desktop/electron/tsconfig.json` | 1-12 |

## 3. In scope / Out of scope

### In scope

- 新增 `desktop/electron/cua-overlay.ts`（`OverlayAnnotationKind`、`OverlayAnnotation`、`escapeOverlayHtml`、`buildOverlayHtml`、`CuaOverlayManager`：支持懒创建透明置顶点击穿透窗口、`showAnnotation`、`clearAll`、`destroy`、`getActiveAnnotations`、纯逻辑可无 Electron GUI 单测）
- 新增 `desktop/electron/cua-helper-bridge.ts`（`CuaHelperEndpoint`、`CuaHelperResponse`、`readCuaHelperDiscovery`、`sendCuaHelperRequest`、`CuaHelperBridge`、`registerCuaIpcHandlers`：严格实现 `C-06` NDJSON UDS/loopback TCP 协议，无 Helper 或 `AGX_CUA_HELPER_ENABLED=0` 返回 `{ ok: false, error: "helper_unavailable", degraded: true }`，抢占时联动清空 Overlay）
- 最小侵入修改 `desktop/electron/main.ts`（顶部导入 `registerCuaIpcHandlers` 并在 `registerEarlyIpc()` 首部追加 1 行调用）
- 最小侵入修改 `desktop/electron/preload.ts`（暴露 `cuaHelperStatus`、`cuaHelperAction`、`cuaHelperPreempt`、`cuaHelperTrustApp`、`cuaOverlayShow`、`cuaOverlayClear`）
- 最小侵入修改 `desktop/src/global.d.ts`（补齐上述 6 个方法的 TypeScript 声明）
- 新增 Vitest 测试 `desktop/tests/cua-overlay-and-helper.test.ts`

### Out of scope

- 不修改 `agenticx/**`、`enterprise/**`、`desktop/src/components/**`、`desktop/locales/**`。
- 不在应用启动时预创建或显示 Overlay 窗口（必须懒创建，零启动开销）。
- 不新增任何 npm 依赖。

## 4. 契约引用

完整实现主规划 `C-06` Electron 侧契约（与 `SP-06a` 协议逐字互通）：

- 发现文件：`cua_helper.endpoint`（JSON：`{transport: "unix"|"tcp", socket_path?, host?, port?, pid}`）与 `cua_helper.token`（纯文本 token）。
- NDJSON 请求：`{"id": string, "token": string, "method": string, "params": Record<string, unknown>}\n`。
- NDJSON 响应：`{"id"?: string, "ok": boolean, "result"?: Record<string, unknown>, "error"?: string, "detail"?: string, "degraded"?: boolean}\n`。
- 6 个 IPC 通道：
  - `cua-helper:status`
  - `cua-helper:action`
  - `cua-helper:preempt`（触发抢占时同步调用 `overlayManager.clearAll()`）
  - `cua-helper:trust-app`
  - `cua-overlay:show`
  - `cua-overlay:clear`
- `OverlayAnnotation`: `{ id?: string; kind: "ring" | "box" | "callout"; bbox: { x: number; y: number; width: number; height: number }; stepIndex?: number; label: string; color?: string; durationMs?: number }`。

### 关键决策与不变量

- TypeScript 编码规范：全部 import 置于顶部（无 inline import）；对 `OverlayAnnotationKind` 与 `transport` 联合类型使用 exhaustive `switch` + `never` 检查。
- 窗口穿透不变量：创建 Electron `BrowserWindow` 时必须配置 `transparent: true, frame: false, alwaysOnTop: true, focusable: false, skipTaskbar: true, hasShadow: false, show: false`，并调用 `setIgnoreMouseEvents(true, { forward: true })`。
- 安全不变量：`buildOverlayHtml` 必须对 `label`、`color` 做转义/白名单校验，禁止未转义 `<script>` 或事件属性注入。

## 5. 改动清单

### T-1 新增 `desktop/electron/cua-overlay.ts`

- 位置：新建文件，导出 `OverlayAnnotationKind`、`OverlayAnnotation`、`escapeOverlayHtml`、`buildOverlayHtml`、`CuaOverlayManager`。
- 改之前：无此文件。
- 改之后：实现纯 HTML 渲染（`ring`/`box`/`callout` exhaustive switch + XSS 转义）与可注入窗口工厂的 `CuaOverlayManager`（默认懒创建真实 Electron 透明穿透窗口，测试可注入 mock 窗口验证生命周期与穿透调用）。

### T-2 新增 `desktop/electron/cua-helper-bridge.ts` 并挂载到 `main.ts`、`preload.ts`、`global.d.ts`

- 位置：新建 `desktop/electron/cua-helper-bridge.ts`；最小修改 `desktop/electron/main.ts`（`registerEarlyIpc` 约 8007 行）、`desktop/electron/preload.ts`（约 1392 行）、`desktop/src/global.d.ts`（约 2130 行）；新建 `desktop/tests/cua-overlay-and-helper.test.ts`。
- 改之前：主进程无 Helper NDJSON 通信与 Overlay IPC 通道。
- 改之后：实现基于 `node:net` 的 UDS/TCP NDJSON 客户端与优雅降级（无 Helper 时返回 `helper_unavailable` + `degraded: true`），注册 6 个 IPC 并在 `preempt` 时联动清除 Overlay；测试中启动真实本地 `node:net` mock Helper 服务器验证握手、错误码透传、降级与 Overlay 联动清屏。

## 6. FR / NFR / AC

- **FR-1**：WHEN 通过 `CuaOverlayManager` 展示 `ring` / `box` / `callout` 标注并清除，THEN 懒创建透明点击穿透窗口、HTML 正确转义恶意标签，调用 `clearAll()` 清空所有活动标注。
  - AC-1.1 [overlay_render_and_xss, overlay_lifecycle]：验证三种标注样式渲染、XSS 转义、窗口懒创建、穿透配置及 `clearAll()` 清屏。
- **FR-2**：WHEN `CuaHelperBridge` 发现并连接本地 NDJSON Helper 服务器，THEN 携带 token 完成 `ping`、`execute_action`、`trust_app` 往返；当无 Helper 运行或 `AGX_CUA_HELPER_ENABLED=0` 时返回 `ok: false, error: "helper_unavailable", degraded: true`。
  - AC-2.1 [ndjson_roundtrip, graceful_degrade]：用真实 `node:net` 本地套接字验证 NDJSON token 通信与无 Helper 优雅降级。
- **FR-3**：WHEN 通过 `cua-helper:preempt` IPC 触发抢占，THEN 不仅向 Helper 发送 `preempt` 请求，还立即调用 `CuaOverlayManager.clearAll()` 清除屏幕残留圈注。
  - AC-3.1 [ipc_preempt_clears_overlay]：验证注册的 6 个 IPC 通道及 `preempt` 联动清屏。
- **NFR-1**：`cd desktop && npx tsc -p electron/tsconfig.json --noEmit` 退出码为 0，Vitest 测试在 5 秒内全绿。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | overlay_render_and_xss | Q-3 | T-1 | `desktop/tests/cua-overlay-and-helper.test.ts::buildOverlayHtml renders ring box callout and escapes script tags` | 验证三种类型标注输出正确且 `<script>alert(1)</script>` 被安全转义 |
| AC-1.1 | overlay_lifecycle | Q-1 | T-1 | `desktop/tests/cua-overlay-and-helper.test.ts::CuaOverlayManager lazily creates click-through window and clears cleanly` | 初始化不创建窗口；`showAnnotation` 创建窗口并调用 `setIgnoreMouseEvents(true, { forward: true })`；`clearAll()` 后活动标注数为 0 |
| AC-2.1 | ndjson_roundtrip | Q-1,Q-2 | T-2 | `desktop/tests/cua-overlay-and-helper.test.ts::CuaHelperBridge communicates over local NDJSON socket with token auth` | 启动临时本地 TCP/UDS mock Helper，写发现文件与 token，断言 `ping` 与 `execute_action` 返回 `ok: true` 且错误 token 返回 `auth_failed` |
| AC-2.1 | graceful_degrade | Q-1 | T-2 | `desktop/tests/cua-overlay-and-helper.test.ts::CuaHelperBridge degrades gracefully when helper is absent or disabled` | 空目录或 `AGX_CUA_HELPER_ENABLED=0` 下调用 `status`/`executeAction` 返回 `{ ok: false, error: "helper_unavailable", degraded: true }` |
| AC-3.1 | ipc_preempt_clears_overlay | Q-3 | T-2 | `desktop/tests/cua-overlay-and-helper.test.ts::registerCuaIpcHandlers wires all 6 channels and clears overlay on preempt` | 断言 6 个 IPC 通道全部注册；先 show 标注再触发 `cua-helper:preempt` 后活动标注归零 |

## 7. 测试命令

```bash
cd desktop && npx vitest run tests/cua-overlay-and-helper.test.ts && npx tsc -p electron/tsconfig.json --noEmit
```

### 7.1 完成判定

- 判定命令：`cd desktop && npx vitest run tests/cua-overlay-and-helper.test.ts && npx tsc -p electron/tsconfig.json --noEmit`

## 8. 回滚方式

运行时设置 `AGX_CUA_HELPER_ENABLED=0` 关闭 Helper 桥接；代码层面回退本子规划对应提交即可移除 Electron 挂载与新增模块。

## 9. 越界边界（no-scope-creep）

```text
desktop/electron/cua-overlay.ts
desktop/electron/cua-helper-bridge.ts
desktop/electron/main.ts
desktop/electron/preload.ts
desktop/src/global.d.ts
desktop/tests/cua-overlay-and-helper.test.ts
```

- 不得碰的文件或函数：`desktop/src/components/**`、`desktop/locales/**`、`desktop/package.json`、`agenticx/**`、`enterprise/**`。
- 清单以外的改动一律先问用户。

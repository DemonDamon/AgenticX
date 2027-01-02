# Studio 鉴权 fail-closed 与 OpenAPI 路径参数编码（GHSA-mpcw / rcp5）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1

## 根因（`63ed81862` 实测）

1. mpcw — `agenticx/studio/server.py create_studio_app()`: `desktop_token` 为空时全局中间件 `_desktop_auth_guard` 与 `_check_token()` 双双放行（实测无 token `GET /api/avatars` → 200）。默认 `agx serve`（`cli/main.py:922-925` 自动生成 token 写 `serve.token`）与桌面端（Electron 注入）不受影响，但：① 库式嵌入 `create_studio_app()` 静默裸奔；② 打包入口 `packaging/pyinstaller/agx_serve_entry.py` 直接调用它且从不生成 token，是真实存活的无鉴权路径（仅靠默认绑 127.0.0.1 兜底）。
2. rcp5 — `agenticx/tools/openapi_toolset.py` 的 `_run`（L95）与 `_arun`（L148）用 `str.replace` 把路径参数原文拼进 URL；实测 `user_id="../admin/keys"`（spec 声明 integer 也被当 str）打到同主机 `/api/v1/admin/keys` 并带操作方默认头，绕过 `get_tools(operations=[...])` 与 `ToolPolicyStack` 的按名管控。

## FR

- FR-1（mpcw 工厂守卫）: `create_studio_app()` 在读完 `desktop_token` 后，若 token 为空且 `AGX_STUDIO_ALLOW_UNAUTHENTICATED != "1"`，抛 `RuntimeError` 说明修复方式（设置 `AGX_DESKTOP_TOKEN` 或显式开启无鉴权 — 测试/本地嵌入专用）。不改变已设 token 时的任何行为。
- FR-2（mpcw 打包入口）: `packaging/pyinstaller/agx_serve_entry.py` 在 `create_studio_app()` 前补齐与 `cli/main.py` 一致的 token 生成：环境未设时 `secrets.token_urlsafe(32)` 生成、写 `~/.agenticx/serve.port` 与 `serve.token`（0600）。
- FR-3（mpcw 测试迁移）: `tests/conftest.py` 的 autouse fixture 增设 `AGX_STUDIO_ALLOW_UNAUTHENTICATED=1`（仅测试进程），使 55+ 处无 token 构造的既有测试继续工作；`tests/test_studio_auth_guard.py` 保持 token 已设置的断言路径。
- FR-4（rcp5）: `_run` 与 `_arun` 替换路径参数前对值做 `urllib.parse.quote(str(v), safe="")`；值恰为 `.` 或 `..` 时抛 `ToolError`（quote 不转义这两者，httpx 会归一化掉段）。

## AC

- AC-1: 清除 token 且无 opt-out 环境变量时 `create_studio_app()` 抛 `RuntimeError`；带 `AGX_DESKTOP_TOKEN=t` 或 opt-out=1 时正常。
- AC-2: 新增用例：OpenAPI 工具以 `MockTransport` 断言 `../admin/keys` 请求到 `..%2Fadmin%2Fkeys` 的单段路径、`42?x=1` 的 `?` 被编码、`..` 直接抛 `ToolError` 且不发请求。
- AC-3: `tests/test_studio_auth_guard.py`、OpenAPI 相关测试与 `tests/conftest.py` fixture 全量回归通过；`python -c "import agenticx.cli.main"` 烟测不受影响。

## In scope

`server.py`（守卫一处）、`agx_serve_entry.py`、`openapi_toolset.py`、`tests/conftest.py`、新增测试。

## Out of scope

CORS 策略、`/api/health` 豁免、事件触发 webhook 的独立密钥逻辑、类型化路径参数（spec schema → pydantic 类型）作为可选增强不在本批。

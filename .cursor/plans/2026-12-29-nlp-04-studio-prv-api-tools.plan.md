# SP-04: Studio 独立 PRV REST Router 与 Meta-Agent PRV 工具接入

Planned-with: Gemini 4 Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-29-near-live-prv-master
Trace: 1

**起草时核对过的仓库状态：** `main@379217589`，2026-12-29。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

在 `agenticx/studio/prv_routes.py` 和 `agenticx/tools/prv/tools.py` 中落地 Studio `/api/prv/*` REST 接口与 Meta-Agent PRV 四工具，并以最小侵入方式挂载至 `agenticx/studio/server.py` 与 `agenticx/cli/agent_tools.py`，通过 `AGX_PRV_ENABLED=0` 支持一键回滚。

## 2. 根因与证据

对应主规划 `G-05`（`research/near-live-prv/brief.md`）。Wave 1 已在 `agenticx/tools/prv/`（`6f7e6b446`）落地 `PrvRunStore`、`PrvComposer` 与 `PrvAcceptanceComparator`，但尚未通过 Studio REST API 或 Meta-Agent 工具暴露。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| Studio 路由采用独立模块延迟导入并传入 `_check_token` 的模式 | `agenticx/studio/server.py` (`register_delivery_routes(app, _check_token)`) | 11449-11453 |
| 独立路由注册函数签名为 `register_*_routes(app: Any, check_token: Callable[[str | None], None])` | `agenticx/studio/delivery_api.py` (`register_delivery_routes`) | 29-55 |
| Meta-Agent 工具列表通过 `merge_*_tools_into` 注入并在异步分发处委托子模块 | `agenticx/cli/agent_tools.py` (`studio_tools_for_session`, `dispatch_project_state_tool`) | 3737-3744, 14431-14443 |

## 3. In scope / Out of scope

### In scope

- 新增 `agenticx/studio/prv_routes.py`（`register_prv_routes(app, check_token, store_root=None)`）
- 新增 `agenticx/tools/prv/tools.py`（`PRV_TOOL_NAMES`、`PRV_TOOLS`、`prv_tools_enabled`、`merge_prv_tools_into`、`dispatch_prv_tool`）
- 最小侵入修改 `agenticx/studio/server.py`（仅在 `register_delivery_routes(app, _check_token)` 之后、`return app` 之前追加 2 行注册 `register_prv_routes(app, _check_token)`；不改动文件顶部任何 import 块）
- 最小侵入修改 `agenticx/cli/agent_tools.py`（仅在 `studio_tools_for_session` 追加 `merge_prv_tools_into`，在工具分发处委托 `dispatch_prv_tool`）
- 新增测试 `tests/test_prv_api_and_tools.py`

### Out of scope

- 不修改 `desktop/**` 或 `enterprise/**`。
- 不修改 `agenticx/studio/server.py` 顶部导入区或其他无关路由。
- 不修改 Wave 1 已通过验证的 `agenticx/tools/prv/{models,store,composer,comparator}.py` 核心契约。

## 4. 契约引用

完整实现主规划 `C-05` 并严格复用 `C-03`：

- REST 端点（全部校验 `x-agx-desktop-token`）：
  - `POST /api/prv/runs`：body `{session_id, kind, title, run_id?, baseline_run_id?}` → `{ok: true, manifest}`；非法 `session_id`/`run_id`/`kind` 返回 HTTP 400。
  - `GET /api/prv/runs`：可选 query `session_id` → `{ok: true, runs: [...], count: int}`。
  - `GET /api/prv/runs/{run_id}`：可选 query `session_id`（缺省时跨 session 查找）→ `{ok: true, manifest, steps}`；未找到返回 HTTP 404。
  - `POST /api/prv/runs/{run_id}/steps`：body `{session_id?, action, target_label?, selector_hint?, bbox?, narration?, caption?, verify_status?, generation_id?, duration_ms?, frame_b64?}`（支持裸 base64 或 `data:image/png;base64,...` 前缀）→ `{ok: true, step, manifest}`。
  - `POST /api/prv/runs/{run_id}/stop`：body `{session_id?}` → `{ok: true, manifest}`。
  - `POST /api/prv/runs/{run_id}/compose`：body `{session_id?, prefer_ffmpeg?: true}` → `{ok: true, result, manifest}`（若 0 步返回 HTTP 400 且 `detail="no_steps"`）。
  - `POST /api/prv/compare`：body `{prv_run_id, acceptance_run_id, session_id?, prv_session_id?, acceptance_session_id?, visual_diff_threshold?: 0.15}` → `{ok: true, report, compare_json_path, compare_html_path}`。
  - `GET /api/prv/runs/{run_id}/artifact/{kind}`：`kind` 取值 `video | replay | compare_html | compare_json`，返回对应文件内容（`FileResponse`），不存在返回 HTTP 404，未知 `kind` 返回 HTTP 400。
- Meta-Agent 工具（`PRV_TOOL_NAMES`）：
  - `prv_start_recording`
  - `prv_record_step`
  - `prv_compose_video`
  - `prv_compare_acceptance`
  - 环境变量回滚开关：`AGX_PRV_ENABLED=0` 时 `prv_tools_enabled()` 返回 `False`，`merge_prv_tools_into` 原样返回不注册，且 `dispatch_prv_tool` 返回 `{"ok": false, "error": "prv_disabled"}`。

### 关键决策与不变量

- `agenticx/studio/server.py` 修改铁律：绝不整块替换顶部 import，只在 `create_studio_app()` 结尾 `register_delivery_routes(app, _check_token)` 之后做局部导入并调用 `register_prv_routes(app, _check_token)`，修改完成后必须跑 `agx serve --host 127.0.0.1 --port <temp_port>` 冷启动冒烟并验证 `/api/session`、`/api/avatars`、`/api/sessions`、`/api/prv/runs` 均返回 HTTP 200。
- Python 编码规范铁律：所有新增文件顶部带 `Author: Damon Li` docstring，全英文注释/docstring，无 emoji，无相对导入。
- 安全不变量：所有 `run_id`/`session_id` 经 `PrvRunStore` 路径校验，任何非法输入映射为 HTTP 400；未带合法 token 时 `check_token` 抛 401/403。

## 5. 改动清单

### T-1 新增 `agenticx/studio/prv_routes.py` 并在 `agenticx/studio/server.py` 挂载

- 位置：新建 `agenticx/studio/prv_routes.py`；修改 `agenticx/studio/server.py` 锚点：
  ```python
      from agenticx.studio.delivery_api import register_delivery_routes

      register_delivery_routes(app, _check_token)

      return app
  ```
- 改之前：`create_studio_app()` 未注册 `/api/prv/*` 路由。
- 改之后：在 `prv_routes.py` 实现 `register_prv_routes(app, check_token, store_root=None)` 全部 8 个端点（含 base64 PNG 解码、跨 session `run_id` 查找、`FileResponse` 产物下载），在 `server.py` `return app` 前追加 2 行挂载；在 `tests/test_prv_api_and_tools.py` 中用 FastAPI `TestClient` 验证鉴权、CRUD、真实 MP4 合成与对比。

### T-2 新增 `agenticx/tools/prv/tools.py` 并在 `agenticx/cli/agent_tools.py` 注册与分发

- 位置：新建 `agenticx/tools/prv/tools.py`；修改 `agenticx/cli/agent_tools.py` 两处锚点：
  - 注册锚点（约 3741 行）：
    ```python
    from agenticx.ops.tools import merge_ops_tools_into

    tools = merge_ops_tools_into(tools)
    ```
  - 分发锚点（约 14431 行）：
    ```python
    if name in {
        "project_init",
        "project_status",
        ...
    }:
    ```
- 改之前：Meta-Agent 无 PRV 工具定义与分发入口。
- 改之后：实现 4 个工具 OpenAI Function Schema、`prv_tools_enabled()`、`merge_prv_tools_into()`、`dispatch_prv_tool()`；在 `agent_tools.py` 中做局部导入接线；在 `tests/test_prv_api_and_tools.py` 中验证工具注册、回滚开关 `AGX_PRV_ENABLED=0` 及四工具完整闭环调用。

## 6. FR / NFR / AC

- **FR-1**：WHEN 客户端携带合法 `x-agx-desktop-token` 调用 `/api/prv/runs*` 与 `/api/prv/compare`，THEN 完成运行创建、步骤与 base64 帧追加、停止、MP4/HTML 合成、产物下载与 PRV-验收对比；未鉴权请求被拒绝，非法路径参数返回 HTTP 400。
  - AC-1.1 [normal, auth_and_validation, compare_and_artifact]：验证 REST API 完整生命周期、鉴权拦截、路径穿越 400、对比报告与产物下载。
- **FR-2**：WHEN Meta-Agent 会话构建工具列表并调用 `prv_*` 四工具，THEN 默认注入 4 个 PRV 工具并完成录屏/合成/对比闭环；当 `AGX_PRV_ENABLED=0` 时不注册且调用返回 `prv_disabled`。
  - AC-2.1 [tool_lifecycle, env_rollback]：验证工具列表注入、四工具串联调用及环境变量关闭开关。
- **NFR-1**：`create_studio_app()` 与 `agx serve` 冷启动健康，不破坏任何既有 `/api/session`、`/api/avatars`、`/api/sessions` 路由。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | normal | Q-1 | T-1 | `tests/test_prv_api_and_tools.py::test_prv_routes_create_step_stop_and_compose` | 通过 TestClient 创建运行、追加含 base64 PNG 的 2 步、stop、compose，断言返回 200、`manifest.status == "composed"` 且 `output.mp4` 落盘 |
| AC-1.1 | auth_and_validation | Q-3 | T-1 | `tests/test_prv_api_and_tools.py::test_prv_routes_enforce_auth_and_reject_invalid_ids` | 缺失/错误 token 返回 401/403；`session_id="../bad"` 返回 400；未知 `run_id` 返回 404 |
| AC-1.1 | compare_and_artifact | Q-1 | T-1 | `tests/test_prv_api_and_tools.py::test_prv_routes_compare_and_download_artifacts` | 对比 `prv` 与 `acceptance` 返回 `overall_status == "passed"`，并通过 `/api/prv/runs/{id}/artifact/replay` 与 `compare_html` 取回 HTTP 200 HTML |
| AC-2.1 | tool_lifecycle | Q-1,Q-2 | T-2 | `tests/test_prv_api_and_tools.py::test_prv_tools_merge_and_end_to_end_dispatch` | `merge_prv_tools_into` 注入 4 个不重复工具；顺序调用 `prv_start_recording` → `prv_record_step` → `prv_compose_video` → `prv_compare_acceptance` 全部 `ok=True` |
| AC-2.1 | env_rollback | Q-3 | T-2 | `tests/test_prv_api_and_tools.py::test_prv_tools_respect_env_disable_switch` | 设置 `AGX_PRV_ENABLED=0` 后 `merge_prv_tools_into` 不增加工具且 `dispatch_prv_tool` 返回 `error == "prv_disabled"` |

## 7. 测试命令

```bash
/opt/miniconda3/bin/python3.13 -m pytest -o addopts="" tests/test_prv_api_and_tools.py tests/test_prv_engine.py -v
```

### 7.1 完成判定

- 判定命令：`/opt/miniconda3/bin/python3.13 -m pytest -o addopts="" tests/test_prv_api_and_tools.py tests/test_prv_engine.py -q`

## 8. 回滚方式

运行时设置 `AGX_PRV_ENABLED=0` 关闭 Meta-Agent PRV 工具；代码层面回退本子规划对应提交即可移除 `/api/prv/*` 路由。

## 9. 越界边界（no-scope-creep）

```text
agenticx/studio/prv_routes.py
agenticx/studio/server.py
agenticx/tools/prv/tools.py
agenticx/cli/agent_tools.py
tests/test_prv_api_and_tools.py
```

- 不得碰的文件或函数：`agenticx/studio/server.py` 顶部导入区块及其他既有路由函数；`agenticx/tools/live_cua/**`；`desktop/**`；`enterprise/**`。
- 清单以外的改动一律先问用户。

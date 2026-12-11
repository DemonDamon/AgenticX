---
module_id: skills-hooks
module_name: 技能、钩子与扩展
roots:
  - agenticx/skills
  - agenticx/hooks
  - agenticx/extensions
summary_schema: code-module-summaries/v1
---

# 技能、钩子与扩展

## Responsibility
- Skills：发现、守卫扫描、版本与模糊补丁、分身级启停过滤。
- Hooks：声明式钩子加载与事件桥接（runtime 事件→钩子）。
- Extensions：扩展包的发现、安装与注册中心对接。
- 明确不负责：技能自进化观测（属 `memory-learning` 的 learning 子包）、工具实现本身（属 `cli`）。

## Entry points and public interfaces
- `agenticx/skills/guard.py` — `scan_skill` / `should_allow` 安全扫描。
- `agenticx/skills/fuzzy_patch.py`、`versioning.py` — 补丁与版本管理。
- `agenticx/hooks/loader.py` — `GET /api/hooks` 的声明加载（`agenticx/hooks/bundled/*/HOOK.yaml`）。
- `agenticx/runtime/hooks/legacy_event_bridge_hook.py`（runtime 模块内）— 桥接 `agent:start/stop`、`tool:before_call/after_call` 到 runtime。
- `agenticx/extensions/`（`bundle.py`、`installer.py`、`registry_hub.py`）— 扩展发现与安装。

## Core execution path
1. 启动时扫描 `~/.agenticx/skills/` 与配置的 preset/custom 路径，经全局 `skills.disabled` 与分身 `skills_enabled` 过滤后注入可用列表。
2. 安装前过 guard 扫描，失败透出可读原因。
3. Hooks 在 runtime 事件点触发（拦截/观察）。

## Data and configuration
- 全局与分身两级启停（`skills.disabled` / `skills_enabled`）；开关样式在桌面端统一。

## Dependencies
- 上游：runtime 提示构建与工具分发、studio 设置 API。
- 下游：文件系统（技能目录）、扩展注册中心（clawhub 等外部源，见 cli 工具层）。

## Tests and operations
- 技能守卫与 hooks 以 `tests/` 相关文件为准；`liteparse` 工具必须走 `LiteParseAdapter`（仓库约定，见 AGENTS.md），不得回退二进制直读。

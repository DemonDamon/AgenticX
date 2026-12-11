---
module_id: memory-learning
module_name: 记忆与学习
roots:
  - agenticx/memory
  - agenticx/learning
summary_schema: code-module-summaries/v1
---

# 记忆与学习

## Responsibility
- 工作区长期记忆（`MEMORY.md`、`memory/*.md`）与跨会话消息检索（FTS5）。
- 技能自进化观测：工具调用轨迹记录、会话复盘、质量门、弃用与条件过滤。
- 明确不负责：会话运行时状态（属 `studio`）、技能本体与安装（属 `skills-hooks`）。

## Entry points and public interfaces
- `agenticx/memory/session_store.py` — SQLite FTS5 索引（`~/.agenticx/memory/sessions.sqlite`，`AGX_SESSION_FTS=1` 默认开）。
- `agenticx/memory/` 其余 — 工作区记忆存储与召回注入（runtime 经 meta_agent 提示构建消费）。
- `agenticx/learning/observer.py` — 工具调用观测写入 `tool_call_observations.json`。
- `agenticx/learning/session_review_hook.py`、`skill_quality_gate.py`、`skill_usage_tracker.py`、`skill_deprecation.py`、`skill_condition_filter.py` — 复盘与技能治理；总开关 `AGX_LEARNING_ENABLED` 同时控制观测与复盘。

## Core execution path
1. 对话轮次结束写轨迹与消息索引。
2. 新会话提示构建时按相关度召回记忆片段注入系统提示。
3. 学习钩子按门禁决定技能保留/弃用/条件过滤。

## Data and configuration
- 身份与长期记忆在 `~/.agenticx/workspace`；会话索引在 `~/.agenticx/memory/sessions.sqlite`（不要与 workspace 的 session_store.db 混淆，見 AGENTS.md）。

## Dependencies
- 上游：runtime 提示构建与轮次钩子。
- 下游：SQLite（fts5）。

## Tests and operations
- 记忆/学习专项测试以 `tests/` 下 memory/learning 相关文件为准（核对确切文件名后运行）。

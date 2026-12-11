---
module_id: avatar
module_name: 分身与群聊
roots:
  - agenticx/avatar
summary_schema: code-module-summaries/v1
---

# 分身与群聊

## Responsibility
- 分身（avatar）注册表与群聊数据、成员与路由器（智能路由/候选集）。
- 明确不负责：子智能体运行时调度（属 `runtime` 的 team_manager）、会话存储（属 `studio`）。

## Entry points and public interfaces
- `agenticx/avatar/registry.py` — 分身注册、默认模型与技能开关等配置的权威读取。
- `agenticx/avatar/group_chat.py` — 群聊实体与消息结构（@提及、多选合并转发等底层数据）。
- `agenticx/avatar/group_router.py` — 群聊路由（显式 @ 指定、职责匹配、Meta 兜底）。
- `agenticx/avatar/group_members.py` — 群成员管理。

## Core execution path
1. Studio API 在保存/读取分身与群聊时经 registry 校验（含未知 avatar_id 的错误透出）。
2. 群聊消息经 router 决定应答者；被 @ 分身进入其真实 session 执行（委派语义在 runtime.meta_tools）。
3. 分身工具/文件路径以会话工作区根解析，不回退到分身私有 workspace（AGENTS.md 约束）。

## Data and configuration
- 分身配置（默认模型、`skills_enabled`、人设 SOUL）在 `~/.agenticx` 下持久化；群聊会话以 avatar_id 维度隔离。

## Dependencies
- 上游：studio API、runtime 的 team_manager 与 meta_tools。
- 下游：工作区文件系统。

## Tests and operations
- 分身/群聊相关测试以 `tests/` 下 avatar 相关文件为准（核对确切文件名后运行）。

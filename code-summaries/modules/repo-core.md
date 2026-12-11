---
module_id: repo-core
module_name: 仓库胶水兜底
roots:
  - .
summary_schema: code-module-summaries/v1
---

# 仓库胶水兜底

## Responsibility
- 承接所有未被深层模块认领的已跟踪路径：仓库根配置、`agenticx` 其余小包（core/managed/cases/delivery/project_state/integrations/collaboration/knowledge/brain/agents/code_index/connectors/data_sources/data_suite/deploy/embeddings/embodiment/evaluation/flow/harness/longrun/observability/ops/planner/protocols/reliability/retrieval/rl/rules/safety/sandbox/security_eval/server/sessions/storage/tools/trainer/utils/wb_bridge/workspace/configs 等）、`docs`、`connector-runtime`、`harness-lab`、`mobile`、`assets`、`datasets` 顶层目录。
- 深层模块优先匹配：本模块只拥有未命中更深 roots 的路径（reference 规则 2）。
- 明确不负责：已被 runtime/cli/studio/llms/memory-learning/avatar/gateway/skills-hooks/desktop/enterprise/packaging/tests 认领的路径。

## Entry points and public interfaces
- `pyproject.toml` — 项目元数据与测试配置（各模块共享，见 registry 的 shared_paths）。
- `AGENTS.md` — 仓库级工程红线（子模块/顶层导入/冷启动冒烟/分层隔离）。
- `agenticx/agents/`、`agenticx/core/`、`agenticx/managed/` 等包各自入口以包内文件为准。

## Core execution path
- 无统一主路径；各小包按其职责被上层模块import。新增顶层包应尽快归属到具体模块而非长期留在本兜底（见 reference 的发现项）。

## Data and configuration
- 根级配置（`.gitignore`、`.gitleaks.toml`、`.gitmodules`）在此模块。
- `examples/` 与 `.cursor/` 已列入 registry 的 exclude_paths，不在此模块归属内。

## Dependencies
- 被各模块 import；本模块不主动依赖业务模块。

## Tests and operations
- 小包测试以 `tests/` 对应文件为准（归属 tests 模块）。

## Unverified or ambiguous
- `agenticx/server/`、`agenticx/sessions/` 与 studio 的边界尚未展开（第一版兜底，后续可拆分并走 mapping-refresh）。

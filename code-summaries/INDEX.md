# 模块总结索引

由 rd-full-cycle 阶段 8 维护。更新流程见技能目录 `references/08-knowledge.md`；检查点在 `state/`，不要手工改本文件来推断增量基线。

| 模块 ID | 显示名 | Roots | Shared | 总结 | 职责（一句） |
|---|---|---|---|---|---|
| avatar | 分身与群聊 | `agenticx/avatar` | — | [avatar.md](modules/avatar.md) | 分身注册表、群聊与路由。 |
| cli | CLI 与内置工具 | `agenticx/cli` | `pyproject.toml`、`AGENTS.md` | [cli.md](modules/cli.md) | `agx` 命令行入口与内置工具定义/分发。 |
| desktop | Desktop 应用 | `desktop` | — | [desktop.md](modules/desktop.md) | Electron+React 桌面应用（Near）。 |
| enterprise | 企业端 | `enterprise` | — | [enterprise.md](modules/enterprise.md) | 企业端 Web 门户、管理台与网关（pnpm workspace）。 |
| gateway | 网关与 IM 桥 | `agenticx/gateway`、`agenticx/cc_bridge` | — | [gateway.md](modules/gateway.md) | 飞书/微信长连接与本地 CC 桥。 |
| llms | 模型供应商 | `agenticx/llms` | `pyproject.toml` | [llms.md](modules/llms.md) | 各模型供应商适配（OpenAI 兼容等）。 |
| memory-learning | 记忆与学习 | `agenticx/memory`、`agenticx/learning` | — | [memory-learning.md](modules/memory-learning.md) | 工作区记忆、跨会话检索与技能自进化。 |
| packaging | 打包与发布 | `packaging` | — | [packaging.md](modules/packaging.md) | PyInstaller 后端、DMG/NSIS 与 sidescar 构建。 |
| repo-core | 仓库胶水兜底 | `.` | — | [repo-core.md](modules/repo-core.md) | 兜底未被深层模块认领的路径（根配置、agenticx 其余小包、docs 等）。 |
| runtime | 运行时核心 | `agenticx/runtime` | `pyproject.toml`、`AGENTS.md` | [runtime.md](modules/runtime.md) | Agent 主循环、工具编排、团队调度、异步任务。 |
| skills-hooks | 技能、钩子与扩展 | `agenticx/skills`、`agenticx/hooks`、`agenticx/extensions` | — | [skills-hooks.md](modules/skills-hooks.md) | Skills 扫描/守卫、Hooks 桥接、扩展安装。 |
| studio | Studio 服务端 | `agenticx/studio` | `pyproject.toml`、`AGENTS.md` | [studio.md](modules/studio.md) | 本地 REST+SSE 后端、会话与知识库。 |
| tests | 测试套件 | `tests` | — | [tests.md](modules/tests.md) | 仓库级测试（runtime/cli/studio 等）。 |

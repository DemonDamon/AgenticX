# Near 第三方插件包接入 Master Plan（整包导入 + 按范围常驻生效）

Planned-with: Claude Opus 4.5
Suggested-Impl-Model: 见「子规划 → 推荐模型」表；最终 `Impl-Model` trailer 以实际使用为准，由用户确认。

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 用户在插件市场填一个 GitHub `owner/repo`（或选一个本地目录），Near 识别 Cursor / Claude / Codex 插件清单，把里面的技能和指令整包装进来，可整包卸载；并能把某个技能设为「常驻」，按全局或单个分身生效，让 Superpowers 这类「启动即注入方法论」的插件在 Near 里真正起作用。

**Architecture:** 不新建插件运行时，不执行第三方 hook 脚本。安装 = 静态解析清单 → 技能走既有安全扫描后落盘到独立目录 → 指令写入既有指令库 → 记录到 `~/.agenticx/plugins.json`。常驻 = 在系统提示的稳定段落追加选中技能全文，外加一段 Near 工具名对照。

**Tech Stack:** FastAPI 路由模块、纯 Python 解析器、React + Zustand、pytest / Vitest。

---

## 0. 判断：有没有必要做

### 0.1 先排除已经做完的

2026-09 讨论的出发点是「Near 也要有 `/add-plugin`、输入框要有斜杠命令」。这部分已落地，**不要重做**：

| 原诉求 | 现状 | 证据 |
|---|---|---|
| Pro 输入框 `/` 菜单 | 已上线（指令 + 内置 `perf`） | commit `5a8875e2`、`02e22ecd`；`.cursor/plans/2026-09-23-composer-commands.plan.md` |
| 自定义指令按全局 / 分身 / 群 / 云房间管理 | 已上线 | `agenticx/studio/command_store.py`、`command_resolve.py`、设置页「指令」 |
| 插件市场统一呈现 MCP / 技能 / 专家 / 指令 | 已上线 | commit `62485c0a`；`.cursor/plans/2026-10-05-unified-plugin-marketplace.md` |
| 连接器网关入口 | 已上线 | commit `af2965d4` |
| `2026-09-02-composer-slash-commands.plan.md` | 已作废，被 09-23 plan 取代 | commit `a5c20599` 说明 |

### 0.2 还剩什么缺口（已逐项核实）

1. **装不了一个「插件包」。** 现有三条安装路径都不是整包：
   - `POST /api/registry/install-repo-skill`（`agenticx/studio/server.py` 约 L10545）：一次只装 repo 里**指定名字的一个**技能。
   - `POST /api/bundles/install`（约 L10284）：只认本地目录 + `agx-bundle.yaml`，Cursor / Claude 插件没有这个文件。
   - `skill_import_repo` 工具：默认关闭（需 `AGX_SKILL_MANAGE=1`），只导技能、无整包记录、无法整包卸载。
   结果：装 Superpowers 要么一个个技能手装，要么手改扫描路径。
2. **插件里的 `commands/*.md` 进不了 Near 的指令库。**
3. **没有「常驻技能」。** Superpowers 的核心是会话开始时把 `using-superpowers` 全文塞进上下文（其 `hooks/session-start` 只是 `cat` 这个 SKILL.md 再按各 IDE 的 JSON 格式输出）。Near 侧：
   - `agenticx/hooks/declarative.py` 的 `DeclarativeAgentHook` 只实现 `before_tool_call` / `after_tool_call` / `on_agent_end`，没有会话开始注入；
   - `agenticx/runtime/prompts/meta_agent.py` L1132 `MetaSkillInjector().inject(..., include_catalog=False)` 只注入一小段通用协议；
   - `agenticx/tools/skill_bundle.py` L1401 起有 `active_skill` 注入，但只在单次 tool_context 里用，不是按分身常驻。
   技能装进来也只是「目录里多一条」，模型可以不理。
4. **没有工具名对照。** Superpowers 正文写的是 `Skill` / `Task` / `TodoWrite`，Near 对应 `skill_use` / `spawn_subagent`·`delegate_to_avatar` / `todo_write`。不给对照，模型会去找不存在的工具。

### 0.3 结论：做，但收窄

**值得做，价值较高。** 理由：

- 一条通用的「插件包导入」打通的是 Cursor / Claude / Codex 插件生态，不是只为 Superpowers 一个仓库。
- 「常驻技能」是 Near 自身缺的通用能力：编码分身常驻开发规范、写作分身常驻文风规范，都靠它。Superpowers 只是第一个验证用例。
- 改动面集中在扩展安装与系统提示拼装，两处都有现成模块可挂，不动对话主链路。

**必须收窄的三点（这是与「直接照搬 Superpowers」的关键区别）：**

1. **常驻默认关闭，且推荐按分身开启，不推荐全局开。** Near 是通用工作台，Meta 要处理写日报、回 IM、查资料。Superpowers 的「1% 规则」会让「帮我写个日报」也先走 brainstorming，体验会很差。全局开启要有明确提示。
2. **绝不执行第三方 hook 脚本。** 每次会话跑一段第三方 shell 等于给插件作者开了任意命令执行。我们只静态识别「这个插件有会话开始注入」，并把对应技能作为常驻候选交给用户勾选。
3. **常驻内容要过安全扫描、有长度上限。** 常驻技能每轮进入系统提示，是提示注入面。安装时已有 `scan_skill` + `should_allow`；常驻再加单条 12,000 字符、总计 24,000 字符上限。

---

## 1. 子规划 → 推荐模型

| 子规划 | 内容 | 优先级 | Suggested-Impl-Model | 理由 |
|---|---|---|---|---|
| SP-01 | 插件包解析与安装（后端 + 路由） | P0 | 代码专精中档（如 Codex 系列 / Grok 4.6） | 文件系统 + 安全扫描 + 路由，契约已写全 |
| SP-02 | 市场「导入插件包」入口 + 管理页插件行 | P0 | Composer 2.5 | 复用既有弹窗与安装确认条 |
| SP-03 | 常驻技能（配置、系统提示注入、设置 UI） | P0 | 强推理档（如 GPT-5.x） | 动系统提示拼装，涉及 prompt cache 与分身隔离，回归面大 |
| SP-04 | 工具名对照块 | P0 | Composer 2.5 | 固定文本 + 条件注入 |
| SP-05 | 插件指令导入 | P1 | Composer 2.5 | 写入既有指令库 |
| SP-06 | 验收：fixture 插件 + 实机触发测试 | P0 | 与 SP-03 同一模型 | 需要判断模型行为是否符合预期 |

实施顺序：SP-01 → SP-04 → SP-03 → SP-02 → SP-06 → SP-05。SP-05 可延后，Superpowers 本身没有 `commands/` 目录（已核实本机 6.1.1 版本只有 `skills/` 与 `hooks/`）。

```mermaid
flowchart LR
  A[用户填 owner/repo 或本地目录] --> B[SP-01 解析清单]
  B --> C[安全扫描技能]
  C --> D[技能落盘 skills/plugins]
  B --> E[SP-05 指令写入指令库]
  B --> F[识别常驻候选]
  F --> G[SP-03 用户按分身勾选常驻]
  G --> H[系统提示稳定段注入全文]
  H --> I[SP-04 附工具名对照]
```

---

## 2. 全局 In scope / Out of scope

**In scope**
- 识别 `.cursor-plugin/plugin.json`、`.claude-plugin/plugin.json`、`.codex-plugin/plugin.json`、根目录 `plugin.json`
- 来源：GitHub `owner/repo` 或 `owner/repo@ref`、本机绝对路径
- 插件技能整包安装、整包卸载、列表
- 插件 `commands/*.md` 导入为全局指令（SP-05）
- 常驻技能：全局 / 单分身两档
- Near 工具名对照块

**Out of scope（严禁顺手做）**
- 执行插件的任何 hook 脚本（`hooks/*`、`run-hook.cmd`、`session-start`）
- 导入 Rules（`.mdc`）、Agents 目录、Extensions、MCP 以外的组件；插件里若带 MCP 配置，本期只记录不安装
- 插件自动更新、版本比对、发布 Near 自己的插件到外部市场
- 群聊 / 云房间维度的常驻（群聊仍走默认智能路由，不加编排前缀）
- 改动 `MetaSkillInjector` 现有协议文本
- 改动已上线的 `/` 指令菜单、`perf`、技能单装链路、`agx-bundle.yaml` 安装链路

---

## SP-01 插件包解析与安装

Suggested-Impl-Model: 代码专精中档

### 新文件 `agenticx/extensions/plugin_package.py`

文件头遵循仓库 Python 规范（英文注释、`Author: Damon Li`、绝对导入）。

**数据结构**

```python
@dataclass
class PluginManifest:
    name: str                 # 规范化后：小写，匹配 ^[a-z0-9]+(?:-[a-z0-9]+)*$
    display_name: str
    version: str
    description: str
    author: str
    license: str
    homepage: str
    format: str               # "cursor" | "claude" | "codex" | "agent-plugins"
    skills_dir: str           # 相对插件根，默认 "skills"
    commands_dir: str         # 相对插件根，默认 "commands"
    has_session_start_hook: bool


@dataclass
class PluginImportPlan:
    manifest: PluginManifest
    skills: list[str]             # 技能目录名（含 SKILL.md 的直接子目录）
    commands: list[str]           # commands_dir 下的 .md 文件名（不含扩展名）
    bootstrap_candidate: str | None
    warnings: list[str]
```

**`detect_plugin_manifest(root: Path) -> PluginManifest | None`**

按顺序找第一个存在的清单：`.cursor-plugin/plugin.json` → `.claude-plugin/plugin.json` → `.codex-plugin/plugin.json` → `plugin.json`。都没有返回 `None`。

字段读取规则：
- `name`：必填；小写，把空格与 `_` 换成 `-`；不匹配 `^[a-z0-9]+(?:-[a-z0-9]+)*$` 则抛 `PluginParseError("invalid plugin name")`
- `displayName` 缺省用 `name`
- `author` 可能是字符串或 `{"name": ...}`，统一取字符串
- `skills` 字段若存在，形如 `"./skills/"`，去掉 `./` 与尾部 `/`；缺省 `"skills"`
- `commands` 字段同理，缺省 `"commands"`
- `has_session_start_hook`：满足任一即为 True
  - 清单 `hooks` 字段指向的 JSON 里有 `sessionStart` 或 `SessionStart` 键
  - 插件根存在 `hooks/hooks.json` 或 `hooks/hooks-cursor.json` 且含上述键
- 拒绝 `skills` / `commands` 字段中含 `..` 或绝对路径（`PluginParseError`）

**`plan_import(root: Path, manifest: PluginManifest) -> PluginImportPlan`**

- `skills`：`root / skills_dir` 的直接子目录中含 `SKILL.md` 的目录名，排序
- `commands`：`root / commands_dir` 下 `*.md` 的文件名（stem），排序；目录不存在为空
- `bootstrap_candidate`：当 `has_session_start_hook` 为 True 且 `skills` 中存在 `using-<manifest.name>` 时取该名；否则若 `skills` 中恰有一个以 `using-` 开头的，取它；否则 `None`
- `warnings`：插件里出现 `.mcp.json` / `mcp` 字段时追加「插件包含 MCP 配置，本版本未安装」；有 hook 时追加「插件包含会话钩子，Near 不会执行脚本」

**`resolve_source(source: str) -> tuple[Path, Callable[[], None]]`**

- 以 `/` 或 `~` 开头：视为本地路径，`expanduser().resolve()`，必须是目录；清理函数为空操作
- 否则按 `owner/repo` 或 `owner/repo@ref` 解析（正则 `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(@[A-Za-z0-9_./-]+)?$`），`ref` 缺省 `main`
- 下载**复用** `agenticx/skills/import_repo.py` 已有的 `_download_tarball(owner, name, branch)`（L233）与 `_strip_tarball_root`（L246），解压到 `tempfile.mkdtemp(prefix="agx-plugin-")`；解压时逐个成员校验相对路径不越界、跳过符号链接与设备文件。清理函数删除临时目录
- **不要**另写下载逻辑

**`install_plugin_package(source: str, *, acknowledge_high_risk=False, confirm_non_high_risk=False, auto_non_high=False, import_commands=True) -> PluginInstallResult`**

1. `resolve_source` → `detect_plugin_manifest`（`None` 则返回 `error_code="manifest_not_found"`）→ `plan_import`
2. 技能为空且指令为空：`error_code="empty_plugin"`
3. 目标根 `~/.agenticx/skills/plugins/<name>/`。若 `~/.agenticx/plugins.json` 已有同名记录：返回 `error_code="already_installed"`（本期不做覆盖升级）
4. 对每个技能目录调用 `agenticx.skills.guard.scan_skill(dir, source="community")`，汇总裁决；用与 `agenticx/extensions/installer.py` `install_bundle` **相同**的两态确认语义（`high_risk_confirm_required` / `non_high_risk_confirm_required`，参数名与 `auto_non_high` 保持一致）。实施前先读 `installer.py` L223–L390 照抄判定分支，不要另起一套
5. 通过后复制技能目录到 `~/.agenticx/skills/plugins/<name>/<skill>/`（`shutil.copytree`，`symlinks=False`）
6. `import_commands=True` 时调用 SP-05 的 `import_plugin_commands`；SP-05 未实施前此步跳过并在结果里给 `commands_imported=[]`
7. 写 `~/.agenticx/plugins.json`（结构见下），原子写：临时文件 + `os.replace`
8. 调用 `agenticx.studio.skills_list_api.invalidate_skills_list_cache()`
9. 返回结果；`finally` 执行清理函数

`plugins.json`：

```json
{
  "version": 1,
  "plugins": {
    "superpowers": {
      "name": "superpowers",
      "display_name": "Superpowers",
      "version": "6.1.1",
      "format": "cursor",
      "source": "obra/superpowers@main",
      "installed_at": "2026-11-17T07:00:00+00:00",
      "skills": ["brainstorming", "using-superpowers"],
      "commands": [],
      "has_session_start_hook": true,
      "bootstrap_candidate": "using-superpowers",
      "warnings": ["插件包含会话钩子，Near 不会执行脚本"]
    }
  }
}
```

**`uninstall_plugin_package(name: str) -> bool`**：删除 `~/.agenticx/skills/plugins/<name>/`、删除 SP-05 写入的该插件指令、移除 SP-03 中引用该插件技能的常驻项、更新 `plugins.json`、失效技能缓存。不存在返回 False。

**`list_plugin_packages() -> list[dict]`**：读 `plugins.json`。

### 让技能扫描找到插件技能

文件 `agenticx/tools/skill_bundle.py`：

- `_SKILL_SOURCE_FRAGMENTS`（约 L214）在 `(".agenticx/skills/bundles", "bundle")` 之后插入 `(".agenticx/skills/plugins", "plugin")`
- `_SKILL_SOURCE_PRIORITY`（约 L193）新增 `"plugin": 52`
- `build_skill_search_paths()`（约 L504）在 `core` 列表构建后、`extra` 合并前追加：

```python
    plugins_root = Path.home() / ".agenticx" / "skills" / "plugins"
    if plugins_root.is_dir():
        core.extend(sorted(p for p in plugins_root.iterdir() if p.is_dir()))
```

实施时必须先读 `SkillBundleLoader.scan()`（约 L691）的目录遍历深度，确认 `~/.agenticx/skills` 根的两级遍历**不会**把 `plugins/<name>/<skill>` 重复扫一次；若会重复，靠现有按 resolve 路径去重即可，但需用测试证明不出现重复条目（AC-1.4）。

前端来源 badge：`desktop/src/components/SettingsPanel.tsx` 约 L431–L437 的路径推断函数，在 `bundles` 判断之前加 `if (p.includes("/.agenticx/skills/plugins/")) return "plugin";`，并给 `plugin` 一个中文标签「插件包」（与现有 badge 写法一致）。

### 路由 `agenticx/studio/plugin_routes.py`

`register_plugin_routes(app, check_token)`，鉴权同其他 Desktop API（Header `x-agx-desktop-token`）。

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| POST | `/api/plugins/preview` | `{ "source": str }` | `{ ok, manifest, skills, commands, bootstrap_candidate, warnings, scan: { overall, skills: [...] } }`；不写目标目录 |
| POST | `/api/plugins/install` | `{ source, acknowledge_high_risk?, confirm_non_high_risk?, import_commands? }` | `{ ok, name, skills_installed, commands_imported, bootstrap_candidate }` 或 `{ ok: false, error, error_code, scan_summary? }` |
| GET | `/api/plugins` | — | `{ ok, items }` |
| DELETE | `/api/plugins/{name}` | — | `{ ok, name }`；不存在 404 |

下载与扫描放进 `asyncio.to_thread`。

**接入 `server.py`**：在 `create_studio_app` 内 `register_command_routes(app, _check_token)`（约 L2346）**之后**追加两行局部 import 与调用。**禁止触碰文件顶部 import 区，禁止整段替换相邻代码。** 改完后必须冷启动验收（AC-1.6）。

### 测试与验收

Fixture：`tests/fixtures/plugins/mini-power/`

```
mini-power/
├── .claude-plugin/plugin.json      # {"name":"mini-power","version":"0.1.0","description":"fixture"}
├── hooks/hooks.json                # {"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"echo hi"}]}]}}
├── skills/using-mini-power/SKILL.md
├── skills/brainstorming/SKILL.md
└── commands/review-diff.md         # frontmatter description + 正文
```

SKILL.md 带合法 frontmatter（`name` / `description`），正文为无害文本。

- **AC-1.1** `tests/test_plugin_package.py::test_detects_claude_manifest_and_session_hook`：`format == "claude"`，`has_session_start_hook is True`
- **AC-1.2** `::test_plan_lists_skills_commands_and_bootstrap`：`skills == ["brainstorming", "using-mini-power"]`，`commands == ["review-diff"]`，`bootstrap_candidate == "using-mini-power"`
- **AC-1.3** `::test_rejects_path_escape_in_manifest`：清单 `skills: "../x"` 抛 `PluginParseError`
- **AC-1.4** `::test_install_then_scan_finds_plugin_skills_once`：用 `monkeypatch` 把 `Path.home()` 指到 `tmp_path`，安装后 `SkillBundleLoader().scan()` 中 `brainstorming` 恰出现一次，`source == "plugin"`
- **AC-1.5** `::test_uninstall_removes_files_and_record`
- **AC-1.6** 冷启动：`agx serve --host 127.0.0.1 --port <临时端口>`，`GET /api/session`、`GET /api/plugins`、`GET /api/avatars` 均 200
- **AC-1.7** `tests/test_plugin_routes.py`：TestClient 覆盖 preview（不落盘）、install 成功、重复 install 返回 `already_installed`、DELETE 404

---

## SP-02 市场「导入插件包」与管理页

Suggested-Impl-Model: Composer 2.5

### 入口

`desktop/src/components/marketplace/NewMcpButton.tsx` 所在的「新建」菜单（测试 `new-menus.test.tsx`）新增一项「导入插件包」。点击打开新组件 `desktop/src/components/marketplace/PluginPackageImportModal.tsx`。

### 弹窗

遮罩与容器样式对齐 `GatewayInstallModal.tsx`（同目录），不得半透明到主体发暗；主按钮用 `--ui-btn-primary-*` 主题变量；底部「取消」紧靠「导入」左侧。

1. **来源输入**：单输入框，placeholder「GitHub 仓库（如 obra/superpowers）或本机文件夹路径」；右侧「选择文件夹」按钮调用现有 Electron 目录选择 IPC（实施时在 `desktop/electron/preload.ts` 搜 `showOpenDialog` / 选目录的既有方法复用，不新增 IPC；若确无，则本期只支持手填路径）
2. **预览**（调用 `/api/plugins/preview`）：显示名称、版本、作者、许可证；「技能 N 个」可展开列表；「指令 N 个」；`warnings` 逐条黄色提示；有 `bootstrap_candidate` 时显示一行说明：「该插件建议常驻技能 `<name>`。安装后可在分身设置里为指定分身开启。」**不在导入弹窗里直接开启常驻**
3. **安全确认**：复用 `InstallConfirmBar.tsx` 的两态确认文案与交互
4. **安装中**：按钮显示阶段文字「下载中 / 扫描中 / 安装中」，不得只有 spinner
5. **失败**：弹窗不关，就近显示 `error` 原文与 `error_code`
6. **成功**：toast「已导入插件 <display_name>，新增 N 个技能」，关闭弹窗，刷新市场数据

API 封装：新建 `desktop/src/services/pluginsApi.ts`，风格对齐 `desktop/src/services/commandsApi.ts`。

### 管理页

`desktop/src/components/marketplace/ManageView.tsx` 与 `manage-model.ts` 新增「插件包」分组：每行显示名称、版本、技能数、来源；操作「移除」，走应用内确认弹窗（禁用 `window.confirm`），文案「移除插件会同时移除它带来的技能和指令。」

### 验收

- **AC-2.1** `PluginPackageImportModal.test.tsx`：预览返回 `warnings` 时渲染黄色提示；`error_code` 时弹窗保持打开并显示错误
- **AC-2.2** `manage-model.test.ts` 新增：插件包行由 `GET /api/plugins` 构造
- **AC-2.3** `new-menus.test.tsx` 新增「导入插件包」菜单项断言
- **AC-2.4** i18n：中英文 key 同步，`message-parity` 测试通过

---

## SP-03 常驻技能

Suggested-Impl-Model: 强推理档

### 数据

- **全局**：`~/.agenticx/config.yaml` 新增 `skills.resident: []`（技能名列表），默认空
- **分身**：`agenticx/avatar/registry.py` 的 `AvatarConfig`（约 L128 `skills_enabled` 旁）新增 `resident_skills: Optional[List[str]] = None`；`to_dict` 仅在非空时输出；创建/更新接口（约 L301 起）同 `skills_enabled` 的写法透传

### 读取函数

新文件 `agenticx/skills/resident.py`：

```python
MAX_RESIDENT_CHARS_PER_SKILL = 12_000
MAX_RESIDENT_CHARS_TOTAL = 24_000

def resolve_resident_skill_names(*, bound_avatar_id: str | None) -> list[str]:
    """Global list first, then avatar list; dedupe keeping first; drop globally disabled skills
    and skills the avatar has explicitly disabled in skills_enabled."""

def build_resident_skills_block(names: list[str]) -> tuple[str, list[str]]:
    """Return (prompt_block, truncated_or_missing_names).

    Each skill renders as:
    <resident_skill name="NAME">
    ...SKILL.md body without frontmatter...
    </resident_skill>
    Skills over the per-skill cap are truncated with a trailing note; once the total cap is hit,
    remaining skills are skipped and reported.
    """
```

内容读取复用 `SkillBundleLoader.get_skill_content`（`agenticx/tools/skill_bundle.py` 内已有，L1420 有调用示例）。块前加一句中文前言：「以下技能由用户设为常驻，本会话每轮生效。用户的直接指令优先于这些技能。」

### 注入位置（关键）

`agenticx/runtime/prompts/meta_agent.py` 的 `build_meta_agent_system_prompt`：在 L1132 `return MetaSkillInjector().inject(base_prompt, skill_summaries, include_catalog=False)` **之前**，把常驻块追加到 `base_prompt` 末尾。

```python
    resident_names = resolve_resident_skill_names(bound_avatar_id=bound_skill)
    if resident_names:
        resident_block, _dropped = build_resident_skills_block(resident_names)
        if resident_block:
            base_prompt = f"{base_prompt}\n\n{resident_block}"
            base_prompt = f"{base_prompt}\n\n{build_tool_vocabulary_block()}"  # SP-04
    return MetaSkillInjector().inject(base_prompt, skill_summaries, include_catalog=False)
```

约束：
- 放在**稳定段**，不要放进 `build_meta_agent_volatile_sections`（约 L1135）。常驻内容不随轮次变化，放稳定段才能命中 prompt cache（见 `.cursor/plans/2026-08-21-kimi-prompt-cache-and-token-cost.plan.md` 的稳定/易变分离）
- `bound_skill` 即该函数开头已有的 `bound_avatar_id` 取值（约 L862），直接复用
- 委派到分身的会话（`delegate_to_avatar` → `_run_delegation_in_avatar_session`）走同一个 prompt 构建，自然使用**该分身**的常驻列表；`spawn_subagent` 的子智能体**不注入**常驻（与 Superpowers「子智能体忽略引导」一致）。实施时确认子智能体的提示构建路径不经过上述函数；若经过，加参数 `include_resident=False` 并在子智能体调用处传入
- 自动化会话（`avatar_id` 以 `automation:` 开头）只用全局常驻，不读分身
- 仅修改这一处与新增导入，函数其他部分不动

### 设置 UI

1. **分身**：`AvatarSettingsPanel` 的「技能」区，每个已启用技能行右侧加「常驻」开关（视觉复用同区既有开关组件）。打开时下方一行灰字：「每轮注入全文，会增加 token 消耗。」保存走现有分身保存接口，失败保留弹层并透出错误
2. **全局**：设置 → 技能列表每行加「常驻」开关，首次打开时弹应用内确认：「全局常驻会影响元智能体与所有分身的每一轮对话。只想在编码场景使用，建议改在对应分身里开启。」确认后写 `skills.resident`。读写走现有 `GET/PUT /api/skills/settings`（新增 `resident_skills` 字段，与 `disabled_skills` 同一写法）
3. 已导入插件且有 `bootstrap_candidate` 时，管理页该插件行显示一个文本按钮「为分身设为常驻」，打开分身选择后直接写入该分身 `resident_skills`

### 验收

- **AC-3.1** `tests/test_resident_skills.py::test_resolve_order_and_disabled_filter`：全局 `[a]` + 分身 `[b, a]` → `[a, b]`；`a` 全局禁用 → `[b]`
- **AC-3.2** `::test_block_caps_and_reports_dropped`：构造超长技能，单条截断、超总量跳过并在返回值中列出
- **AC-3.3** `tests/test_meta_prompt_resident.py::test_resident_only_for_bound_avatar`：分身 X 常驻 `brainstorming`，为 X 构建提示含 `<resident_skill name="brainstorming">`；为 Meta（无绑定）构建不含
- **AC-3.4** `::test_resident_in_stable_section`：`include_volatile=False` 构建的提示同样包含常驻块
- **AC-3.5** `::test_subagent_prompt_excludes_resident`
- **AC-3.6** 前端：`AvatarSettingsPanel` 相关测试新增「常驻开关保存后 payload 含 `resident_skills`」

---

## SP-04 工具名对照块

Suggested-Impl-Model: Composer 2.5

在 `agenticx/skills/resident.py` 新增 `build_tool_vocabulary_block() -> str`，返回固定中文文本（仅在存在常驻技能时注入，见 SP-03 代码）。工具名已在仓库核实存在：

```
<tool_vocabulary>
常驻技能可能沿用其他编码助手的工具名。在 Near 中请按下表对应：
- Skill 工具 / invoke a skill → skill_use（先用 skill_list 查名称）
- Task / dispatch a subagent → spawn_subagent；目标是已注册分身时用 delegate_to_avatar
- TodoWrite / todo list → todo_write
- Read → file_read；Write → file_write；Edit → file_edit
- Bash / run a shell command → bash_exec
- git worktree 等 git 操作 → 通过 bash_exec 执行
- EnterPlanMode / plan mode → 直接以文字给出计划并请用户确认，不要寻找该工具
表中没有的工具不要臆造，按动作含义选用现有工具或说明缺失。
</tool_vocabulary>
```

工具名来源（供核对）：`agenticx/cli/agent_tools.py` L1055 `bash_exec`、L1152 `file_read`、L1249 `file_write`、L1272 `file_edit`、L1772 `skill_use`、L1790 `skill_list`；`agenticx/runtime/meta_tools.py` L160 `todo_write`、L252 `spawn_subagent`、L600 `delegate_to_avatar`。

- **AC-4.1** `tests/test_resident_skills.py::test_vocabulary_names_exist`：解析块中所有 Near 工具名，断言每个都出现在 `STUDIO_TOOLS` 或 Meta 工具定义的 `name` 集合里（防止日后改名失配）

---

## SP-05 插件指令导入（P1）

Suggested-Impl-Model: Composer 2.5

在 `agenticx/extensions/plugin_package.py` 新增 `import_plugin_commands(root, manifest, store: CommandStore) -> tuple[list[str], list[dict]]`（成功名单，跳过明细）。

- 每个 `commands/*.md`：解析 YAML frontmatter（取 `description`），正文为 `instructions`
- 名称：文件 stem 小写，空格与 `_` 换成 `-`，须满足 `command_store.py` 的既有命名规则；不满足、为保留名 `perf`、或全局已存在同名 → 跳过并记原因，**不覆盖用户已有指令**
- 写入 `store.add_command(scope="global", ...)`（签名以 `command_store.py` L76 为准）
- 记录来源：在 `command_store.py` 的记录上新增可选字段 `source`（如 `"plugin:mini-power"`），读写时保留；校验函数允许该字段。卸载插件时删除 `source == "plugin:<name>"` 的全局指令
- `instructions` 超过既有 8000 字上限 → 跳过

- **AC-5.1** `tests/test_plugin_package.py::test_imports_commands_without_overwriting`：预置全局 `review-diff`，导入后保持原内容，跳过明细含该名
- **AC-5.2** `::test_uninstall_removes_plugin_commands_only`

---

## SP-06 端到端验收

Suggested-Impl-Model: 与 SP-03 相同

1. **自动化**：`tests/test_plugin_bootstrap_e2e.py` 用 fixture 插件走完「install → 为分身设常驻 → 构建提示」，断言提示同时含常驻块与 `<tool_vocabulary>`，Meta 提示两者都不含
2. **实机（必须保留记录）**：
   - 起 `npm run dev`，市场导入 `obra/superpowers`
   - 新建分身「编码助手」，在其技能区把 `using-superpowers` 设为常驻
   - 在该分身窗格发送：「我们来做一个 react todo list」
   - **期望**：第一个工具调用是 `skill_use`，目标为 `brainstorming`；在用户确认设计前没有任何 `file_write` / `file_edit`
   - 在 Meta 窗格发送同一句：**期望**行为与改动前一致（不强制 brainstorming）
   - 在该分身发送「帮我写一句生日祝福」：记录是否被过度流程化，作为是否需要后续调整的观察项（不作为失败判据）
   - 截图与关键工具调用序列存到 `research/plugin-adoption/acceptance-2026-11/`

---

## 3. 风险与对策

| 风险 | 对策 |
|---|---|
| 常驻内容是提示注入面 | 安装时安全扫描；常驻有长度上限；默认关闭；全局开启需确认 |
| 每轮 token 上涨 | 放稳定段命中 prompt cache；设置处明示代价；推荐按分身开 |
| 通用场景被「1% 规则」流程化 | 不全局默认；SP-06 观察项跟踪；用户指令优先写进前言 |
| `server.py` 误删相邻行导致服务起不来 | 只追加两行；冷启动 AC-1.6 为硬门槛 |
| 插件格式变化 | 解析器只依赖 `name/version/skills/commands/hooks` 少数字段，其余忽略 |
| 技能重复扫描 | AC-1.4 显式断言 |

## 4. 提交约定

- 实施前把本文件移到 `.cursor/plans/2026-11-17-near-plugin-package-adoption-master.plan.md`
- 按子规划分 commit；每个 commit 只 `git add` 该子规划直接改动的文件
- Trailer 顺序：`Plan-Id: 2026-11-17-near-plugin-package-adoption-master` → `Plan-File` → `Plan-Model: Claude Opus 4.5` → `Impl-Model`（由用户确认，未确认先问）→ `Made-with: Damon Li`
- commit / PR 文案不写第三方产品名或「对标」措辞，只描述本产品行为，例如「支持从仓库导入插件包」「技能可设为常驻」

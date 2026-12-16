# ED-055 工作空间重命名、删除、打开续用

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，源码树 `03-desktop` 分支 `feat/ed-desktop`，起草前已在 `03-desktop` 执行 `git merge --ff-only integration/enterprise-delivery` 快进成功，两边提交都是 `8a19d53cdbf6eb68684c586bbe6a45a8c24fe389`，2026-12-16。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本文件只起草，不激活；实施树是 `03-desktop`，不是规划树。

---

## 1. Goal

把清单第 55 项「工作空间重命名、删除、打开续用」在桌面端拆成三件可分别判定的事，用一条不连网、不启 Electron 的合成测试钉死其中已经成立的两件，并把缺失的一件按现状钉住、记为 blocked，不为它发明工作区管理器：删除已成立——桌面工作区（下称 taskspace，即绑定到 Studio 会话的本地文件夹）可以解绑，默认工作区与未知 id 有守卫，解绑不删磁盘文件；打开续用已成立——同一路径重复添加返回既有行、会话状态落盘后冷恢复仍列出同一行、解绑后按同一路径重新添加能续用同一磁盘目录；重命名缺失——标签（label）只能在添加时设定，添加后没有任何改名入口，换标签重新添加只返回旧行。本条预期零生产改动。清单原文「工作空间重命名、删除、打开续用」保持黄色，本条离线通过也不能把它划掉（见第 4 节）。

## 2. 根因与证据

对应主规划 G-03（ED-055 在主规划第 8 节 W2 的 WT04 队列 `026、053–056、073–074、080` 内）。本条只处理该队列里 055 一行在桌面端的对应面。

先说口径来源，因为三份波次文件对这一行的写法不一致，按时间顺序读：

- `../wave0/02.md` 第 1 行的范围是 ED-031~049 与 ED-103，全文没有 ED-055 行；`../wave0/02-review.md` 也没有点名 ED-055（它点名的是 031、032、033、035、036、037、103、043、044、049，并给出第 13 行「原依赖列按联验处理，不作为开工条件」）。起草任务里「读 02.md 的 ED-055 行」一句与文件实际不符，本条如实记录这个错位，不虚构 02.md 行号。
- 真正给 ED-055 定口径的是 `../wave0/04.md` 第 6 行与 `../wave0/04-review.md` 第 9 行，两者冲突时以后者为准（04-review 第 5 行声明其修正优先于原判断）：04.md 把 ED-055 映射为门户聊天会话的改标题、软删与（缺失的）恢复；04-review 第 9 行明确纠偏——「055 不是会话删除恢复」，同属 053–056 的口径是「按空间验证……空间改名后重开续用及删除」。清单表内原文是「工作空间重命名、删除、打开续用」，与复核后的口径一致，与 04.md 的会话映射不一致。本条据此不做门户会话的改名/删除/恢复。
- 「空间」在仓库里有两个不同对象，起草时已核对，不可混用：其一是门户 collab 项目空间（`createProject`、`listProjects`、`getProject`、`addProjectMember`，见 `enterprise/apps/web-portal/src/lib/collab-room/index.ts` 132、146、150、154 行；该面没有改名也没有删除函数）；其二是桌面 Studio 会话绑定的本地文件夹 taskspace（`{id, label, path}`，挂在会话的 `taskspaces` 列表上）。本条按起草任务与清单字面把对象定在桌面 taskspace，实施树为 `03-desktop`。门户 collab 空间的改名/删除若才是清单本意，属门户树另一条的实现缺口，记为第 10 节开放决策，不在本条发明。
- ED-080（工作空间隔离展示）是门户 collab 空间键过滤普通会话列表的条目，其规划把「空间改名与删除」明文划给 ED-053/054/055/056，只引用结论。本条不重审 ED-080、不恢复它、也不碰它的文件；桌面 taskspace 的按会话隔离（既有测试 `test_taskspaces_are_isolated_per_session`）是本地绑定语义，与 ED-080 的门户成员门不是一回事，本条只在删除断言里顺带钉「兄弟会话不受影响」这一既有语义。
- ED-042（会话数据边界）管的是 `~/.agenticx/sessions/<会话>/work` 根下的跨会话文件拒绝，与本条的任意已解析文件夹路径无关。本条测试用 `tmp_path` 外部目录，不触发也不改动 `foreign_session_denial`。
- ED-063（桌面波次里的工作区绑定行）管「添加本地文件夹→重启→同分身新会话仍能引用、跨分身不串台」；现状代码是按会话隔离（既有测试 `test_taskspaces_are_isolated_even_for_same_avatar` 断言同分身的另一会话看不到本会话添加的文件夹）。本条的「打开续用」只钉同会话口径（重复添加幂等、落盘冷恢复、解绑后按路径重加），不宣称跨会话继承，跨会话继承仍归 ED-063 的口径处理。

```mermaid
flowchart LR
  panel["WorkspacePanel / TaskspacePanel"] --> preload["preload addTaskspace / removeTaskspace"]
  preload --> route["POST / DELETE /api/taskspace/workspaces"]
  route --> mgr["SessionManager add_taskspace / remove_taskspace / list_taskspaces"]
  mgr -->|"label 只在添加时写入"| row["{id, label, path}"]
  mgr --> persist["_persist_session_state 落会话元数据"]
  persist --> restore["冷恢复 _sanitize_taskspaces 后 list_taskspaces"]
  mgr -.->|"无 rename_taskspace、无 PATCH 路由"| missing["重命名：不存在"]
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 会话模型：`ManagedSession.taskspaces` 是 `list[dict[str, str]]`，每行是 `{id, label, path}`（可带 `mount_mode`/`source_path`）。桌面侧类型 `Taskspace` 同形 | `agenticx/studio/session_manager.py` 类 `ManagedSession`；`desktop/src/store.ts` 类型 `Taskspace` | session_manager.py 451 至 454；store.ts 177 至 186 |
| `list_taskspaces`：会话不存在返回 `[]`；先 `_ensure_default_taskspace`；逐行补 `mount_mode`（缺省 `link`） | 同文件方法 `list_taskspaces` | 2484 至 2495 |
| `add_taskspace`：路径经 `_resolve_taskspace_path` 解析（`expanduser` + `resolve(strict=False)` + `mkdir(parents=True, exist_ok=True)`，4234 至 4238）。**路径已绑定时直接返回既有行，传入的新 label 被丢弃**（2521 至 2523）。非 default 行数到上限抛 `ValueError: taskspace limit reached ({limit})`。新建行 `id` 为 `ts-` 加 8 位 uuid.hex，`label` 为传入label去空白，空则取目录名，再空取 `taskspace`。写入后 `_persist_session_state`，且有意不推 `updated_at` | 同文件方法 `add_taskspace`、`_resolve_taskspace_path` | 2497 至 2537；4234 至 4238 |
| `remove_taskspace`：docstring 明文「Detach a folder from this session's visible workspace only」（2540）。`taskspace_id == "default"` 直接返回 `False`（2545 至 2546）；会话不存在返回 `False`；id 不在列表里返回 `False`（2549 至 2550）；成功时只从本会话列表摘行并 `_persist_session_state`，**不删磁盘上的文件夹或文件** | 同文件方法 `remove_taskspace` | 2539 至 2552 |
| 默认行：`_ensure_default_taskspace` 保证恰有一行 `id="default"`、`label="默认工作区"`，排在首位，路径缺失时按会话根懒建并 `mkdir`。记录恢复时 `taskspaces` 元数据经 `_sanitize_taskspaces` 清洗（去空白、按路径去重、到上限截断、label 空则取目录名） | 同文件 `_ensure_default_taskspace`、`_restore_managed_metadata` 里对 `taskspaces` 的赋值、`_sanitize_taskspaces` 方法 | 4075 至 4093；2929；4325 至 4378 |
| 服务端只有列、加、删三条路由，没有改名（PATCH/PUT 或 rename 端点在该文件不存在）：`GET` 列（含会话不存在 404）；`POST` 调 `add_taskspace`（`ValueError`→400、`KeyError`→404）；`DELETE` 调 `remove_taskspace`，返回 `False` 一律回 404 `taskspace not found`——所以对 `default` 发删除在 HTTP 面表现为 404，不是成功 | `agenticx/studio/server.py` 函数 `list_taskspace_workspaces`、`add_taskspace_workspace`、`remove_taskspace_workspace` | 8132 至 8180（DELETE 在 8167 至 8180） |
| Electron 桥面同理只有三件：`listTaskspaces`/`addTaskspace`/`removeTaskspace`，无 rename 方法；类型声明亦只有这三个 | `desktop/electron/preload.ts`；`desktop/src/global.d.ts` | preload.ts 466 至 485；global.d.ts 1068 至 1070 |
| 桌面 UI 的删除入口存在且带破坏性确认：`WorkspacePanel.removeTaskspace` 与 `TaskspacePanel.removeTaskspace` 都先弹 `confirmDialog`（`destructive: true`，标题/正文用 `panel.removeTitle`/`taskspace.removeTitle` 等既有 i18n 键），确认后调桥面删除，成功后重列；右键菜单项为 `panel.removeWorkspace` | `desktop/src/components/WorkspacePanel.tsx` 函数 `removeTaskspace`、右键菜单项；`desktop/src/components/TaskspacePanel.tsx` 函数 `removeTaskspace`、标签右键 | WorkspacePanel.tsx 879 至 900、1912 至 1915；TaskspacePanel.tsx 204 至 225、374 至 377 |
| 桌面 UI 的添加入口带标签字段，但只在添加时用：`TaskspacePanel` 添加表单有可选显示名输入（`taskspace.displayNameOptional`）与目录选择器；`WorkspacePanel` 的 `addTaskspace` 已退化为打开挂载模式选择器。面板里没有任何对既有行编辑 label 的输入框或菜单项（起草时在两个面板内搜 rename/重命名无命中） | `desktop/src/components/TaskspacePanel.tsx` 添加表单；`desktop/src/components/WorkspacePanel.tsx` 函数 `addTaskspace` | TaskspacePanel.tsx 185 至 201、424 至 428；WorkspacePanel.tsx 869 至 877 |
| `WorkspacePanel` 当前是扁平视图：`visibleTaskspaces` 只露 `default` 一行（336 至 339），附加文件夹以挂载条目出现在默认根下；右键菜单的代码仍保留 `kind === "taskspace"` 分支（含删除项）。本条不评价该分支当前的可达性，只引用其删除调用与本条要钉的后端守卫之间的关系：菜单对 `default` 行发出删除时，后端守卫返回 `False`，路由回 404，面板走 `panel.removeFailed` 错误文案 | `desktop/src/components/WorkspacePanel.tsx` 的 `visibleTaskspaces`、`loadTaskspaces` 里激活行回落首行、右键菜单 | 336 至 339；476 至 487；1886 至 1917 |
| 输入区文件夹选择器是另一删除/续用面：`unbindFolder` 对非 default 行先调 `removeTaskspace`，再调 `unlinkFromSessionWorkspace`，且若删的是当前激活行则把激活清为 `null`；`registerTaskspaces` 按路径逐个 `addTaskspace` 并记最近目录——路径已绑定时靠后端幂等返回既有行 | `desktop/src/components/composer/WorkspaceFolderPicker.tsx` 函数 `registerTaskspaces`、`unbindFolder` | 158 至 174；240 至 260 |
| 智能体侧的 `set_taskspace` 也不能改名：路径已在列表里时置 `exists=True` 后直接跳过（3199 至 3210），不更新既有行的 label；仅在新路径时追加一行（`hint-` 时间戳 id、`mount_mode="reference"`），还会写 scratchpad 提示，由桌面端落盘环节再登记 | `agenticx/runtime/meta_tools.py` 工具名 `set_taskspace` 的分发段 | 3180 至 3219（schema 在 482 至 491） |
| 重命名面在起草时全仓搜索不存在：`rename_taskspace`、`update_taskspace` 在 `session_manager.py`、`server.py`、`desktop/electron`、`desktop/src` 均无命中；带 taskspace/workspace 上下文的「重命名」在 `desktop/src` 亦无命中。这是本次考证的搜索结论，不是代码行。换标签的唯一现行路径是「解绑后按同路径重新添加」：新行拿到新 `ts-` id 与新 label，磁盘文件不受影响（见第 5.1 节测试三的后半程） | 上述四个目录的搜索结果（2026-12-16，提交 `8a19d53cd`） | 见左列 |
| 既有覆盖已钉持久化与隔离，但没钉本条三件事的边界：懒恢复列出 default（`test_taskspace_apis_can_lazy_restore_session`，367 至 387）；自动化会话冷恢复保留路径（390 至 427）；按会话隔离的添加/删除/再添加且兄弟会话干净（430 至 474）；同分身另一会话看不到（477 起）；不推 `updated_at`（872）；上限（1266 至 1286）。无人断言：对 default 发删除返回 `False`、未知 id 返回 `False`、会话不存在返回 `False`、解绑不删磁盘文件、同路径换 label 再添加返回旧行 | `tests/test_session_manager_persistence.py` 上列用例 | 367、390、430、477、872、1266 |
| 桌面 UI 层没有工作区删除/改名的组件测试：起草时在 `desktop/src` 的 `*.test.*` 中搜 `removeTaskspace` 无命中；`desktop/package.json` 的 `test` 是 `vitest run src tests`，离线可跑，但本条不在本轮新增 UI 测试（现行确认弹窗与菜单不在离线判定内，见第 7 节说明） | `desktop/src` 测试文件搜索；`desktop/package.json` 的 `scripts.test` | 见左列 |

结论：删除（解绑）与打开续用（幂等再添加、落盘冷恢复、解绑后按路径重加）在桌面 taskspace 上已经成立，缺的是把「守卫 + 不删盘 + 续用三段」放在同一条 ED-055 离线用例里钉住。重命名在管理层、服务端、桥面、UI、智能体工具五面全部缺失，只能钉现状并记 blocked。本条只新增一个离线合成测试文件，生产代码保持不动。

## 3. In scope / Out of scope

### In scope

- 在 `03-desktop` 仓库根新增 `tests/ed055_workspace_lifecycle.check.py`。它用与既有持久化测试相同的构造（`SessionStore(tmp_path/"sessions.sqlite")` + 覆写 `SessionManager` 的 `_session_store`/`_sessions_root`/`_taskspaces_root` 三根，见 5.1）经真实 `add_taskspace`/`remove_taskspace`/`list_taskspaces`/`persist` 做三组断言：改名缺失的现状钉（FR-1）、删除解绑与守卫（FR-2）、打开续用的三段（FR-3）。
- 交付记录把三件分开记：删除与续用两段在离线命令通过时记 `passed`，重命名段在任何情况下都记 `blocked`，整条 `status` 记 `blocked`，`sheet` 保持 `yellow`（见第 4 节）。本条不新增改名 API、路由、桥面方法或 UI 菜单。

### Out of scope

- 发明重命名：不给 `SessionManager` 加 rename 方法，不加 PATCH 路由，不加 `preload`/类型里的 renameTaskspace，不加面板菜单项或编辑输入框。重命名需要新立项时，先定 label 是否可与路径重复、改名是否改 id、删除默认行是否允许，再另行起草。
- 把「删除」做成删磁盘文件：现有语义是解绑（detach），本条钉住该语义。删除会话时删默认任务目录的磁盘清理（`session_manager.py` 4043 至 4051 一带）是会话删除的副作用，不是工作区删除，本条不碰。
- 门户 collab 项目空间的改名/删除（`lib/collab-room` 面），门户普通会话的改标题/软删/恢复（`chat-history.ts` 面，即 04.md 第 6 行的旧映射），以及 ED-080 的空间键过滤与成员门。本条不恢复、不重审、不编辑 ED-080 的规划或代码。
- 跨会话/跨分身继承：同分身新会话看不见本会话添加的文件夹是现状（见第 2 节 ED-063 段），本条的续用只限同会话，不改 `_sync_taskspaces_with_global`、`global_workspaces.json` 老同步路径，也不改 `apply_avatar_binding` 的不拉全局口径。
- `default` 行的删除放行、删除确认弹窗文案、右键菜单对内部行的可达性调整（第 2 节 WorkspacePanel 段记的 404 表现只钉现状，不修）。
- `set_taskspace` 智能体提示面的任何改动；`WorkspaceFolderPicker` 的解绑（`unbindFolder`、联 unlink）与最近目录语义。
- 真实 Electron 启动、真实用户目录、真实文件夹选择器、网络、多机同步。本地 UI 检查会额外证明什么，写在第 7 节末尾，不进完成判定。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不写 C-01 的 `result.json` 文件本身，不在本条里激活本计划；实施只发生在 `03-desktop`，规划树 `07-integration` 不新增测试文件。

## 4. 契约引用

本条只实现 C-01 的记账口径。C-02、C-03 不在本条：没有跨端任务，也没有目标环境样本。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-055`。`plan` 为 `2026-12-16-ed-055-workspace-lifecycle`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「工作空间重命名、删除、打开续用」整行，不是离线命令本身。本条整行保持 `blocked`。第 7.1 节命令退出码为 0、输出为 3 通过且无跳过、第 9 节以外没有生产改动时，也不得把 `status` 写成 `passed`，因为三件里有一件（重命名）尚不存在。解释器、pytest 或收集失败同样是 `blocked`。任一断言不符是 `failed`（含 FR-1 的现状钉断言失败——那表示行为已变，须停工回报，不得改本条断言凑绿）。
- `reason` 固定四段，分号连接，顺序不变：`rename=blocked`（本条永远是这个值，第一段测试的通过只证明现状被钉住，不把此段改成 passed）；`delete_detach=passed|failed|blocked`；`reopen_reuse=passed|failed|blocked`；`sheet=yellow`（本条永远是这个值）。后两段的 `passed` 只允许在第 7.1 节退出码为 0 且对应测试通过时写。谁把 `status` 写成 `passed`，或把 `sheet` 写成已划掉，这条记录就不合格。

清单项不能由本条离线测试划掉，原因有三条：

1. 重命名这件在产品里根本不存在（第 2 节已逐面核对）。测试钉住的是「换 label 再添加返回旧行」这一现状事实；现状被钉住不等于需求被满足。
2. 删除与续用的离线证据走的是 `SessionManager` 进程内调用，没有证明桌面 UI 的确认弹窗、右键菜单与文件夹选择器解绑在真实窗口里可用。
3. 主规划第 3.2 节禁止以替身冒充实测。本地 UI 检查怎么做、证据怎么留，未在本条判定内定死（见第 7 节末尾）。

本条沿用的既有字符串，不新造同义名：

- 默认行 id：`default`；新建行 id 前缀：`ts-`
- 上限错误：`taskspace limit reached ({limit})`
- 路由 404 文案：`taskspace not found`（本条 Python 层测试只断言 `remove_taskspace` 返回 `False`，不经 HTTP）
- 测试标记：`ED055-OLD`、`ED055-NEW`、`ED055-DELETE-ME`、`ED055-FIRST`、`ED055-SECOND`、`ED055-KEEP-BODY`、`ED055-REOPEN-BODY`
- 会话 id：`ed055-rename-session`、`ed055-delete-session`、`ed055-delete-sibling`、`ed055-reopen-session`

## 5. 改动清单

### 5.1 新增离线合成测试（预期零生产改动）

- 位置：只在 `03-desktop` 仓库根新建 `tests/ed055_workspace_lifecycle.check.py`。文件名不是 `test_*.py`，默认套件不会收它；显式路径运行时会加载 `tests/conftest.py` 的 autouse 隔离（`HOME` 指到临时目录），与既有持久化测试同环境。文件头模块说明写明三件的判定，并写 `Author: Damon Li`。导入全部放在文件顶部。不放进 `desktop/`，不在 `07-integration` 建同名文件。
- 改之前：无此文件。删除守卫、解绑不删盘、换 label 再添加、续用三段没有放在同一条 ED-055 用例里；`tests/test_session_manager_persistence.py` 保持原样。
- 改之后：写入下面这个文件。构造手法逐项镜像该既有测试（`test_taskspaces_are_isolated_per_session`，430 至 474）：`SessionStore` 落 `tmp_path`，`SessionManager` 构造后覆写三根；冷恢复用同一 `store` 与三根新建一个 `SessionManager`。期望值全部是独立字面量；新建行 id 只断言前缀 `ts-` 与等/不等关系（uuid 后缀不可预测），不断言具体值。若任一断言不符，停工回报第一个不符点；禁止为凑绿改生产代码，禁止改名把文件变成 `test_*.py`，禁止改 `pyproject.toml` 的 `python_files`。

```python
#!/usr/bin/env python3
"""ED-055 desktop taskspace: rename missing, detach delete, reopen reuse.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path

from agenticx.memory.session_store import SessionStore
from agenticx.studio.session_manager import SessionManager

_OLD_LABEL = "ED055-OLD"
_NEW_LABEL = "ED055-NEW"
_DELETE_LABEL = "ED055-DELETE-ME"
_FIRST_LABEL = "ED055-FIRST"
_SECOND_LABEL = "ED055-SECOND"
_KEEP_BODY = "ED055-KEEP-BODY"
_REOPEN_BODY = "ED055-REOPEN-BODY"


def _manager_on(store: SessionStore, tmp_path: Path) -> SessionManager:
    manager = SessionManager()
    manager._session_store = store
    manager._sessions_root = str(tmp_path / "sessions")
    manager._taskspaces_root = str(tmp_path / "taskspaces")
    return manager


def _setup(tmp_path: Path) -> tuple[SessionStore, SessionManager]:
    store = SessionStore(tmp_path / "sessions.sqlite")
    return store, _manager_on(store, tmp_path)


def _by_id(rows: list[dict[str, str]], taskspace_id: str) -> dict[str, str] | None:
    for row in rows:
        if row.get("id") == taskspace_id:
            return row
    return None


def test_rename_missing_readding_with_new_label_keeps_old_row(tmp_path: Path) -> None:
    _store, manager = _setup(tmp_path)
    sid = "ed055-rename-session"
    manager.create(session_id=sid)

    ws = tmp_path / "ws-rename"
    ws.mkdir()
    created = manager.add_taskspace(sid, path=str(ws), label=_OLD_LABEL)
    assert created["id"].startswith("ts-")
    assert created["label"] == _OLD_LABEL
    assert created["path"] == str(ws.resolve())

    again = manager.add_taskspace(sid, path=str(ws), label=_NEW_LABEL)
    assert again["id"] == created["id"]
    assert again["label"] == _OLD_LABEL

    rows = manager.list_taskspaces(sid)
    non_default = [row for row in rows if row["id"] != "default"]
    assert len(non_default) == 1
    assert non_default[0]["label"] == _OLD_LABEL
    assert non_default[0]["path"] == str(ws.resolve())

    assert not hasattr(manager, "rename_taskspace")
    assert not hasattr(manager, "update_taskspace")


def test_delete_detaches_preserves_files_and_guards(tmp_path: Path) -> None:
    _store, manager = _setup(tmp_path)
    sid = "ed055-delete-session"
    sibling = "ed055-delete-sibling"
    manager.create(session_id=sid)
    manager.create(session_id=sibling)

    ws = tmp_path / "ws-delete"
    ws.mkdir()
    keep = ws / "keep.txt"
    keep.write_text(_KEEP_BODY, encoding="utf-8")
    created = manager.add_taskspace(sid, path=str(ws), label=_DELETE_LABEL)

    assert manager.remove_taskspace(sid, "default") is False
    assert manager.remove_taskspace(sid, "ts-missing") is False
    assert manager.remove_taskspace("ed055-no-such-session", created["id"]) is False

    assert manager.remove_taskspace(sid, created["id"]) is True
    rows = manager.list_taskspaces(sid)
    assert [row["id"] for row in rows] == ["default"]
    assert keep.read_text(encoding="utf-8") == _KEEP_BODY
    assert manager.remove_taskspace(sid, created["id"]) is False

    sibling_rows = manager.list_taskspaces(sibling)
    assert all(row["path"] != str(ws.resolve()) for row in sibling_rows)


def test_reopen_reuse_idempotent_cold_restore_and_reattach(tmp_path: Path) -> None:
    store, manager = _setup(tmp_path)
    sid = "ed055-reopen-session"
    manager.create(session_id=sid)

    ws = tmp_path / "ws-reopen"
    ws.mkdir()
    (ws / "note.txt").write_text(_REOPEN_BODY, encoding="utf-8")
    first = manager.add_taskspace(sid, path=str(ws), label=_FIRST_LABEL)
    assert first["id"].startswith("ts-")
    assert first["label"] == _FIRST_LABEL

    same = manager.add_taskspace(sid, path=str(ws), label=_FIRST_LABEL)
    assert same["id"] == first["id"]
    assert manager.persist(sid) is True

    fresh = _manager_on(store, tmp_path)
    rows = fresh.list_taskspaces(sid)
    restored = _by_id(rows, first["id"])
    assert restored is not None
    assert restored["path"] == str(ws.resolve())
    assert restored["label"] == _FIRST_LABEL

    assert fresh.remove_taskspace(sid, first["id"]) is True
    second = fresh.add_taskspace(sid, path=str(ws), label=_SECOND_LABEL)
    assert second["id"] != first["id"]
    assert second["id"].startswith("ts-")
    assert second["label"] == _SECOND_LABEL
    assert (ws / "note.txt").read_text(encoding="utf-8") == _REOPEN_BODY
    assert fresh.persist(sid) is True

    fresh2 = _manager_on(store, tmp_path)
    rows2 = fresh2.list_taskspaces(sid)
    assert _by_id(rows2, first["id"]) is None
    reattached = _by_id(rows2, second["id"])
    assert reattached is not None
    assert reattached["path"] == str(ws.resolve())
    assert reattached["label"] == _SECOND_LABEL
```

### 5.2 生产路径保持原样（零生产改动）

- 位置：不修改 `agenticx/studio/session_manager.py` 的 `add_taskspace`/`remove_taskspace`/`list_taskspaces`，不修改 `agenticx/studio/server.py` 的三条 taskspace 路由，不修改 `desktop/electron/preload.ts`、`desktop/src/global.d.ts` 的桥面，不修改 `WorkspacePanel.tsx`、`TaskspacePanel.tsx`、`WorkspaceFolderPicker.tsx`、`desktop/src/store.ts`，不修改 `agenticx/runtime/meta_tools.py` 的 `set_taskspace`。
- 改之前：添加时写入 label，已绑定路径再添加返回旧行；删除只解绑本会话并拒绝 default 与未知 id；列表经落盘后可冷恢复。
- 改之后：仍是这样。本条不增加改名参数、不增加路由、不放行默认行删除、不给删除加删盘动作。

## 6. FR / NFR / AC

- **FR-1（重命名缺失，现状钉）**：WHEN 已添加 `ED055-OLD` 标签的同一路径再次以 `ED055-NEW` 标签调用 `add_taskspace`，THEN 返回行 id 不变、label 仍为 `ED055-OLD`，`list_taskspaces` 里非 default 行恰有一行且 label 与 path 不变；`SessionManager` 没有 `rename_taskspace` 与 `update_taskspace` 属性。本条把「改名不存在」钉为现状，子结论记 `blocked`（见第 4 节填法），不把本条测试通过写成重命名已实现。
  - AC-1.1：`tests/ed055_workspace_lifecycle.check.py::test_rename_missing_readding_with_new_label_keeps_old_row` 按第 5.1 节字面断言：`created` 的 id 以 `ts-` 开头、label 为 `ED055-OLD`、path 为解析后路径；`again` 与 `created` 同 id 且 label 仍为旧值；非 default 行恰一行；两个 `hasattr` 断言均为假。
- **FR-2（删除解绑与守卫）**：WHEN 对已添加行调用 `remove_taskspace`，THEN 对 `"default"`、未知 id `"ts-missing"`、不存在会话、已删 id 四种调用都返回 `False`，对有效 id 返回 `True` 一次；删除后本会话只剩 `default` 一行，磁盘文件 `keep.txt` 内容仍为 `ED055-KEEP-BODY`，兄弟会话列表里没有该路径。
  - AC-2.1：`tests/ed055_workspace_lifecycle.check.py::test_delete_detaches_preserves_files_and_guards` 按第 5.1 节顺序断言四个 `False`、一次 `True`、行 id 列表等于 `["default"]`、磁盘正文不变、兄弟会话无该 path。
- **FR-3（打开续用三段）**：WHEN 同一路径在已绑定时再次添加，THEN 返回既有 id（幂等续用）；WHEN 会话落盘后换新 `SessionManager` 实例列取，THEN 同一 id、label `ED055-FIRST` 与解析后 path 仍在；WHEN 解绑后按同一路径以新标签重新添加并再次落盘换新实例，THEN 旧 id 消失、新 id 为另一个 `ts-` 行、label 为 `ED055-SECOND`、磁盘 `note.txt` 仍为 `ED055-REOPEN-BODY`。
  - AC-3.1：`tests/ed055_workspace_lifecycle.check.py::test_reopen_reuse_idempotent_cold_restore_and_reattach` 按第 5.1 节三段顺序断言上述 id 等/不等、label、path 与磁盘正文；冷恢复段用同一 `SessionStore` 与同一三根新建-manager，不写真实用户目录。
- **NFR-1**：全程离线合成。不跳过、不预期失败、不连网、不启 Electron、不弹真实目录选择器、不写真实 home；隔离靠 `tmp_path` 三根覆写与 `tests/conftest.py` 的既有 HOME 夹具。
  - AC-NFR1.1：在 `03-desktop` 根目录执行 `rg -n "skip|xfail|socket|httpx|electron|create_ma_app" tests/ed055_workspace_lifecycle.check.py`，退出码为 1。完成判定命令输出含 `3 passed`，且不含 `skipped`。
- **NFR-2**：差异只允许出现第 9 节那一个新文件，并且该文件只加在 `03-desktop`。生产模块与既有测试保持不动。
  - AC-NFR2.1：在 `03-desktop` 执行 `git diff --name-only` 与 `git status --short`，由本条引入的产品改动只有 `tests/ed055_workspace_lifecycle.check.py`，没有依赖清单变更；规划树除本规划文件外没有本条改动。

## 7. 测试命令

运行前准备：在 `03-desktop` 仓库根目录执行。需要能导入该仓库的 Python 3.12 以及 pytest。不需要网络、模型凭据、Docker、Electron 或真实用户目录。显式给出测试文件路径时会加载 `tests/conftest.py`。

```bash
python3.12 -m pytest tests/ed055_workspace_lifecycle.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib
rg -n "skip|xfail|socket|httpx|electron|create_ma_app" tests/ed055_workspace_lifecycle.check.py
python3.12 -m pytest tests/test_session_manager_persistence.py -q --no-cov -p no:cacheprovider -k taskspace
```

第一条期望退出码 0，输出含 `3 passed`，不含 `skipped`。第二条期望退出码 1。第三条是回归检查，期望退出码 0、无失败（用例数以现行筛选结果为准，不在完成判定里写死）。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed055_workspace_lifecycle.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib`
- 说明：在 `03-desktop` 仓库根目录执行。退出码为 0、输出为 3 通过且无跳过，表示离线钉子成立：FR-2 与 FR-3 两段记 `passed`，FR-1 的现状钉通过但重命名子结论仍记 `blocked`。同一份记录的 `status` 必须仍是 `blocked`，`reason` 必须仍含 `rename=blocked` 与 `sheet=yellow`（见第 4 节）。退出码 0 不表示清单项可以划掉。收集到的用例不是 3 个，或输出含 `skipped`，记 `delete_detach=blocked;reopen_reuse=blocked`（FR-1 现状钉同为 blocked，表示本条未完成钉住）。断言不符记 `failed`，并按 5.1 节停工，不改生产代码。验收人运行的就是这一条命令。

本地 UI 检查（不进完成判定，日后留证时另行执行并记录）：在本机以 `desktop/` 的 `npm run dev` 启动 Near（Vite 端口 5713，以仓库现行为准）后，依次在工作区面板添加一个测试文件夹（带测试标签），右键确认出现删除入口与破坏性确认、确认后该行消失而磁盘文件还在，再按同一路径重新添加并确认能列出其文件；同时确认面板里没有任何编辑标签/重命名的入口。这能额外证明确认弹窗、菜单可达性与桥面接线在真实窗口里成立——离线层证明不了这三样。不进第 7.1 节判定的原因：启 Electron 依赖本机图形与登录态，且重命名缺失已使整行保持 blocked，UI 检查不改变本条结论，只补证据层级。

## 8. 回滚方式

删除 `03-desktop` 的 `tests/ed055_workspace_lifecycle.check.py` 即回到本条实施前。本条预期没有生产代码、接口、配置键或数据变更。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。没有开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 `03-desktop`，路径相对该仓库根：

```text
tests/ed055_workspace_lifecycle.check.py
```

- 不得碰的文件或函数：`agenticx/studio/session_manager.py` 的 `add_taskspace`、`remove_taskspace`、`list_taskspaces`、`_ensure_default_taskspace`、`_sanitize_taskspaces`、`_persist_session_state`、`_sync_taskspaces_with_global`、`_save_global_taskspaces`；`agenticx/studio/server.py` 的 `list_taskspace_workspaces`、`add_taskspace_workspace`、`remove_taskspace_workspace`；`desktop/electron/preload.ts` 的 `listTaskspaces`/`addTaskspace`/`removeTaskspace`；`desktop/src/global.d.ts` 的 taskspace 桥面声明；`desktop/src/components/WorkspacePanel.tsx`、`desktop/src/components/TaskspacePanel.tsx`、`desktop/src/components/composer/WorkspaceFolderPicker.tsx`、`desktop/src/store.ts`；`agenticx/runtime/meta_tools.py` 的 `set_taskspace`；`agenticx/runtime/session_boundary.py`（ED-042 面）；`agenticx/cli/agent_tools.py` 的文件工具；`enterprise/apps/web-portal/src/lib/collab-room/`（含 `index.ts` 的项目四函数）、`enterprise/apps/web-portal/src/lib/chat-history.ts` 与 `app/api/chat/sessions/`（门户面与 ED-080 面）；`tests/test_session_manager_persistence.py`；`tests/conftest.py`；`pyproject.toml`；`desktop/package.json`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 开放决策

- D1（对象归属）：清单第 55 项若最终认定指门户 collab 项目空间而非桌面 taskspace，本条的离线结论不覆盖它；门户面现状是只有建/列/取/加成员、没有改名与删除。该认定须由主规划侧确认后另立门户条，本条不预埋门户实现。
- D2（重命名语义）：真做重命名时先定 label 唯一性（现行添加不查 label 重复，只查 path 重复）、改名是否保持 id（现行解绑重加会换 id）、默认行是否可改名（新建默认行时 label 写 `默认工作区`，既有默认行的 label 在确保时保留）。三项未定前不实施。
- D3（ED-063 跨会话继承）：同分身新会话是否应续用本会话添加的文件夹，与现行按会话隔离冲突。该口径归 ED-063，本条只钉同会话续用，不替它裁决。

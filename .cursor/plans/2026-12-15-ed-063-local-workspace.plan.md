# ED-063 本地工作目录与任务产物落盘

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 桌面树分支 `feat/ed-desktop`，提交 `75a8051fcab822e7fb05a009f04c6adb6b3f13ed`，2026-12-15。下文行号是核对时的行号，实施时以锚点符号为准。本次仅只读核对源码与既有测试：未启桌面/后端、未联网、未读真实配置、账号或用户文件。

---

## 1. Goal

证明真实任务的产物确实写入本地工作目录并能独立回读内容一致，且分身作用域的继承与隔离语义可查、重启后可恢复；仅添加目录或仅列出目录名不算通过。

## 2. 根因与证据

对应总规划 G-02（产品执行与恢复待实证）；复核口径优先于 `03.md` 原条目：`../wave0/03-review.md` 第 10 行要求 ED-063/064/065 分别检查「本地产物落盘、批量读取整理改写后的文件内容、终端工作目录及执行结果」——本规划只取第一项（产物落盘与回读），064 的批量读取整理改写、065 的终端不收。

**既有证据分层（静态核对结论）：**

| 能力 | 现有证据 | 判定 |
| --- | --- | --- |
| 工作区绑定（加目录） | 后端按会话添加/列出/移除任务空间，桌面桥与主进程文件列表桥齐备 | 已有 |
| 产物落盘 + 独立回读 | 后端按相对路径解析并回读文件内容（文本预览截断有界）；产物快照按大小与修改时间指纹识别新增文件 | 代码路径已有，端到端「写后回读一致」无现成用例，须补离线用例 |
| 同分身不同会话隔离 | 既有测试断言同分身第二会话看不到第一会话手动添加的目录（`test_taskspaces_are_isolated_even_for_same_avatar`），且跨分身同样不可见 | 已有（按会话隔离） |
| 同分身跨会话继承 | 作用域全局同步的辅助函数存在但生产路径无调用方（见下）；桌面端文件夹列表按作用域本地存储是另一层（界面层） | **缺失/未接线**，不得冒充已有 |
| 重启恢复 | 冷恢复相关三例存在（懒恢复、自动化会话冷恢复、隔离在新管理器下保持） | 已有（离线可验） |

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 添加任务空间的语义明文为按会话可见、不得变更同分身兄弟会话 | `agenticx/studio/session_manager.py` 的 `SessionManager.add_taskspace` 文档字符串 | 2497 |
| 全局作用域同步存在但无生产调用：`_save_global_taskspaces` 仅测试直调，`_sync_taskspaces_with_global` 仅经无生产调用方的 `_sync_all_sessions_from_global` 间接存在 | `agenticx/studio/session_manager.py` 的 `_sync_taskspaces_with_global`、`_sync_all_sessions_from_global`、`_save_global_taskspaces`；全仓调用方检索结果 | 4095、4131、4220 |
| 作用域键：元智能体一个作用域、分身按 `avatar:<id>` 分作用域；全局登记落任务空间根下的登记文件 | `agenticx/studio/session_manager.py` 的 `_taskspace_scope_key_from_avatar_id`、`_global_taskspaces_path` | 4145、4141 |
| 会话任务空间默认目录自动创建并持久化，冷恢复后仍可列出 | `agenticx/studio/session_manager.py` 的 `_ensure_default_taskspace`、`list_taskspaces`；`tests/test_session_manager_persistence.py` 的 `test_taskspace_apis_can_lazy_restore_session`、`test_automation_taskspaces_survive_cold_restore`、`test_taskspaces_are_isolated_per_session` | 4080、2484；363、387、427 |
| 同分身隔离既有用例与全局登记不被隐式拉入的既有用例 | `tests/test_session_manager_persistence.py` 的 `test_taskspaces_are_isolated_even_for_same_avatar`、`test_apply_avatar_binding_does_not_pull_global_taskspaces` | 474、506 |
| 文件回读路径：列表给条目元数据（含符号链接失效标记），回读按任务空间根解析相对路径并返回内容 | `agenticx/studio/session_manager.py` 的 `list_taskspace_files`、`read_taskspace_file`（含引用挂载分支） | 2559、2692 |
| 桌面桥：任务空间增删查与文件列表/回读均已桥接 | `desktop/electron/preload.ts` 的 `listTaskspaces`、`addTaskspace`、`listTaskspaceFiles`、`readTaskspaceFile`；`desktop/electron/main.ts` 的 `list-taskspace-files`、`read-taskspace-file` 处理器 | 466、468、497、501；10810、10830 |
| 桌面端文件夹列表按作用域本地存储（界面层持久化，与后端任务空间是两层） | `desktop/src/App.tsx` 的 `WORKSPACE_STATE_STORAGE_KEY` 与作用域读写；新建话题/切换会话不继承已打开面板的既有断言在 `desktop/src/utils/workspace-session-visibility.test.ts` | 82、861、1310 |
| 产物快照指纹（大小+修改时间）与变更检测，只认任务空间内真实文件 | `agenticx/runtime/group_facts.py` 的 `scan_artifact_snapshot`、`changed_artifact_paths`、`collect_artifact_paths`；`tests/test_group_shared_artifact_delivery.py` 对应快照用例 | 91、111、126；129 |

**架构决策阻塞：**

- **B-1 同分身跨会话继承是否必选、走哪一层**：`03.md` 原验收条目要求「同一分身新会话仍能引用该目录文件」，但后端现行语义是按会话隔离，全局同步辅助函数未接线。路线甲（最小）：`add_taskspace` 时同时登记作用域全局并同步同作用域既有会话，新会话经既有 `_sync_taskspaces_with_global` 拉入——只改会话管理器内三处接线，不改协议。路线乙：维持按会话隔离，桌面端在新建同分身会话时把界面层文件夹再次调 `addTaskspace` 补挂。两条路线对「移除目录时兄弟会话是否同步消失、默认目录是否参与继承」的语义不同，必须拍板后才能实施继承部分；未拍板前本规划只锁现有隔离与全局辅助函数的离线语义，不宣称继承已实现。

## 3. In scope / Out of scope

### In scope

- 离线验证（隔离临时目录 + 既有产品路径，不启桌面/后端服务进程）：在临时目录中以会话管理器真实接口完成「添加目录 → 写入产物文件 → 独立回读内容逐字节一致 → 冷恢复后仍可回读」全链；同分身兄弟会话与跨分身会话的不可见断言；全局作用域辅助函数的继承语义断言（显式调用辅助函数时的行为，作为 B-1 路线甲的地基证据）。
- B-1 拍板后的最小接线（仅路线甲）：`add_taskspace` 登记作用域全局并同步同作用域会话；`remove_taskspace` 同步移除登记。验收以新增离线用例锁定。
- 现场阶段清单（第 5.2 节）：桌面真实任务产物落盘、重启恢复、同分身新会话引用、跨分身不可见的现场复验步骤与留证口径。

### Out of scope

- 不扩到 064（多文件批量读取、整理、改写与逐项汇总）、065（内嵌终端工作目录与执行结果）、018（办公执行环境的文件生成能力）。
- 不改任务空间协议、路径解析规则与桌面桥接口；不新增工作区类型。
- 不把界面层文件夹列表的持久化冒充后端继承证据；两层分开记录、分开判定。
- 总规划第 3.2 节非目标同样适用：不以替身冒充实测（离线临时目录用例只证明产品路径，现场产物须真实任务产生）、不改无关默认值、不自动提交推送。

## 4. 契约引用

继承总规划 C-01 与 C-03 的记录规约（字段与状态枚举照抄）；本项不涉及跨端任务标识，不产生 C-02 记录。

- C-01：记录落 `.rdflow/local/enterprise-delivery/ED-063/<完整提交 SHA>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`status` 取 `blocked|failed|passed`。离线阶段通过只记离线段，现场阶段未完成整项记 `blocked`。
- C-03：同目录 `environment.json` 的 `capabilities` 离线段最多列 `taskspace-offline`，现场段完成后才可列 `local-artifact-real`。
- 现行接口名照抄、不新增：后端任务空间管理与文件读写以会话管理器方法 `add_taskspace`、`list_taskspaces`、`remove_taskspace`、`list_taskspace_files`、`read_taskspace_file` 为准，桌面桥通道名不变。

## 5. 改动清单

生产代码的唯一可能改动点是 B-1 路线甲的接线（未拍板前不实施）；离线验证全部落在既有测试文件追加用例，不新增产品路径。

### 5.1 `tests/test_session_manager_persistence.py`（追加离线用例）

- 位置：任务空间相关用例区（既有 `tmp_path` + 内存会话存储 + 临时任务空间根的装配风格照旧：`SessionStore`、`SessionManager`、`_sessions_root`、`_taskspaces_root` 覆写）。
- 改之前：已有懒恢复、冷恢复、按会话隔离、同分身隔离、全局登记不被隐式拉入等用例；缺「写入产物后独立回读一致」与「显式全局同步后同作用域新会话继承」的直接断言。
- 改之后：新增两条用例（伪代码）。写入必须走既有产品工具链，测试不得用 `Path.write_text` 代写产物——会话管理器只有任务空间的列出/回读接口，没有产物写入接口，用测试直写会把「任务是否真能写」测成假象：

```python
def test_taskspace_artifact_write_then_independent_readback(tmp_path, monkeypatch):
    # HOME/AGX_HOME 先指到 tmp 隔离根（策略与配置读取不得触真实用户目录）；
    # 装配 sid_a（绑到 avatar-a）经 add_taskspace 绑定 tmp 外部目录，
    # 并把 managed.taskspaces 同步到 studio_session（与服务端既有同步点一致）；
    # 经 dispatch_tool_async("file_write", {path: <外部目录>/output/report.txt,
    #   content: <中文多行合成样本>}, studio_session,
    #   confirm_gate=AutoApproveConfirmGate()) 写入；
    # 接口只回路径文本（如 OK: wrote <path>）——内容正确性不得以返回值冒充，
    # 必须以磁盘原始字节独立核对：Path(外部目录/output/report.txt).read_bytes()
    # 与样本 utf-8 编码逐字节一致；
    # 再经 list_taskspace_files 列出、read_taskspace_file 回读内容一致，
    # 新建 SessionManager（同存储与根）模拟重启后再次回读一致；
    # 兄弟会话（同分身）与跨分身会话列表不含该路径且回读抛错。
    ...

def test_global_taskspace_scope_sync_inherits_within_same_avatar_only(tmp_path):
    # _save_global_taskspaces 登记 avatar-a 作用域目录后，
    # 只对同分身新会话显式调用 _sync_taskspaces_with_global：继承该目录；
    # 对异分身会话调用同方法：不继承；对元作用域调用：不继承分身目录。
    # 本用例只验证显式辅助调用，不启用任何自动继承，不改变现有按会话隔离行为。
    ...
```

为什么这样写：第一条用产品真实写入链（`dispatch_tool_async` 的 `file_write` 分支经 `agent_tools.py:14187` 进入 `_tool_file_write`，真实绑定会话任务空间并过确认门）锁产物产生，再以磁盘原始字节独立核对、任务空间列表与回读、冷恢复回读交叉验证；接口仅返回路径这一边界决定了不得以工具返回文本代替字节核对。第二条把未接线的全局同步辅助语义钉住，为 B-1 路线甲提供地基证据，同时锁定「未显式同步不自动继承」的现状；两条都不启服务进程。

### 5.2 `agenticx/studio/session_manager.py`（仅 B-1 路线甲拍板后允许的三处接线）

- `add_taskspace` 末尾：登记当前会话作用域全局（`_save_global_taskspaces` 按作用域键写入含新项的列表）并对同作用域既有会话调用 `_sync_all_sessions_from_global(scope_key)`；`remove_taskspace` 对称移除登记。
- 改之前：只写本会话列表；改之后：本会话行为不变，新增同作用域新会话经既有同步逻辑拉取。
- 未拍板前本节不实施；拍板记录写入总规划变更记录后再动此文件。

### 5.3 现场阶段操作清单（无代码）

在一次性图形环境备齐同提交代码后，由用户在本机临时测试文件夹（自建，非用户既有目录）完成：添加该文件夹到某分身会话 → 让该分身任务写入一份确定性产物 → 在文件夹内独立核对文件存在且内容与任务回显一致 → 重启应用后同分身新会话引用回读 → 切到另一分身确认不可见。产品路径失效提示（如目录被删后回读的界面表现）只记录现状，不作通过条件。

## 6. FR / NFR / AC

- **FR-1**：产物经产品写入链落盘并可独立回读（硬指标）。WHEN 经 `dispatch_tool_async` 的 `file_write`（`agenticx/cli/agent_tools.py:14187`）向已绑定工作目录写入中文多行样本，THEN 接口允许只回路径文本，故内容正确性以磁盘原始字节独立核对为准（与样本 utf-8 编码逐字节一致），且任务空间列表能列出该文件、任务空间回读内容一致；测试不得以 `Path.write_text` 等直写手段代写产物。
  - AC-1.1：`tests/test_session_manager_persistence.py::test_taskspace_artifact_write_then_independent_readback`（第 5.1 节新增）必须通过，断言四点：①写入经 `dispatch_tool_async("file_write", …)` 与测试确认门完成且返回值仅作路径存在性线索；②磁盘原始字节与样本一致；③`list_taskspace_files` 列出且 `read_taskspace_file` 回读走产品路径一致；④冷恢复后回读仍一致。任一点以测试直写或工具返回文本冒充即判失败。
- **FR-2**：跨会话与跨分身隔离（硬指标，按会话层）。WHEN 同分身兄弟会话或异分身会话访问该目录，THEN 列表不含该路径、回读被拒；既有按会话隔离语义不得因全局登记被无意拉入。
  - AC-2.1：`tests/test_session_manager_persistence.py::test_taskspace_artifact_write_then_independent_readback` 内隔离段与既有 `test_taskspaces_are_isolated_even_for_same_avatar`、`test_apply_avatar_binding_does_not_pull_global_taskspaces` 复跑通过。
- **FR-3**：重启恢复（硬指标）。WHEN 以新会话管理器实例对同一存储与任务空间根访问已持久化会话，THEN 绑定与产物回读仍成立。
  - AC-3.1：AC-1.1 用例内的冷恢复段与既有 `test_taskspace_apis_can_lazy_restore_session`、`test_automation_taskspaces_survive_cold_restore` 复跑通过。
- **FR-4**：同分身继承（条件指标，B-1 拍板后生效）。WHEN 路线甲接线完成，THEN 同作用域新会话经全局同步继承已登记目录、异作用域不继承；未拍板前只锁辅助函数语义（`tests/test_session_manager_persistence.py::test_global_taskspace_scope_sync_inherits_within_same_avatar_only`），不得宣称继承已实现。
  - AC-4.1：`tests/test_session_manager_persistence.py::test_global_taskspace_scope_sync_inherits_within_same_avatar_only`（第 5.1 节新增）必须通过。
  - AC-4.2：WHEN B-1 路线甲接线落地，THEN 同一用例加测生产路径（经 `add_taskspace` 后同分身新建会话无需显式同步即继承、异分身不继承）并通过；路线乙拍板时本条改为桌面层补挂用例，两者未定时本条记 `blocked`。
- **FR-5**：界面层文件夹列表与后端任务空间分开判定（既有证据复核）。WHEN 只核桌面文件夹列表跨重启存储，THEN 只证明界面层恢复，不证明后端产物可达；新话题/换会话时已打开面板不继承的既有断言保持不变。
  - AC-5.1：`desktop/src/utils/workspace-session-visibility.test.ts` 既有用例复跑通过，且验收记录中界面层与后端层分列、不互充。
- **NFR-1**：离线验证只用隔离临时目录与合成内容；回读不得越出任务空间根（既有相对路径归一化与根内约束保持）；不读真实配置与用户文件。
  - AC-NFR1.1：`tests/test_session_manager_persistence.py` 新增用例全程只写 `tmp_path`，且既有越界路径用例（如有）复跑通过。

## 7. 测试命令

离线阶段（隔离临时目录、本机可执行，不启桌面/后端服务进程；依赖缺失记 `blocked`）：

```bash
(cd ../03-desktop && python3 -m pytest tests/test_session_manager_persistence.py -k taskspace -q)
```

判定命令在集成树执行时按相对路径调整为该树根目录执行同一命令。现场阶段为人工操作（第 5.3 节），不在判定命令内。

### 7.1 完成判定

- 判定命令：`(cd ../03-desktop && python3 -m pytest tests/test_session_manager_persistence.py -k taskspace -q)`
- 判定标准：退出码为 0 只代表离线段通过（FR-1/2/3/4.1/NFR-1）；整项 `passed` 另须现场阶段产物落盘与回读留证（FR-1 现场段）、B-1 拍板结论落盘总规划变更记录。隔离临时目录的离线通过不得冒充现场真实任务产物证据。

## 8. 回滚方式

删除第 5.1 节新增的两条用例即恢复测试文件原样；第 5.2 节若已接线则还原 `add_taskspace`/`remove_taskspace` 三处改动并删除接线用例。离线用例只写临时目录，无数据清理；现场阶段不删除用户自建测试文件夹内任何文件，联验记录按总规划规约保留。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
tests/test_session_manager_persistence.py
agenticx/studio/session_manager.py
```

- 不得碰的文件或函数：桌面端组件与桥（`desktop/src/**`、`desktop/electron/main.ts` 的任务空间处理器）、`agenticx/runtime/group_facts.py` 产物快照逻辑、任务空间协议与路径解析规则、064 的批量文件面与 065 的终端面、018 的办公生成面。`session_manager.py` 只允许第 5.2 节三处接线且以 B-1 拍板为前置。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

# ED-064 工作区文件批量读取整理与改写

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 桌面树分支 `feat/ed-desktop`，提交 `2044ff558a9f87eeb02610475cbe8b3367b1c794`，2026-12-15。下文行号是核对时的行号，实施时以锚点符号为准。本次仅只读核对源码：未启桌面/后端、未联网、未读真实配置、账号或用户文件。

---

## 1. Goal

证明智能体经既有产品工具链批量读取多个工作区文件、整理后逐文件改写，并以磁盘字节独立核对每份改写结果、未选文件保持不变；多选上传本身不算批处理通过。

## 2. 根因与证据

对应总规划 G-02（产品执行与恢复待实证）与交付用例 TC-06（063/064/065 文件操作组）。`../wave0/03-review.md` 第 10 行优先于原条目：ED-064 查「批量读取整理改写后的文件内容」，且明示「多选上传不足以证明 064，转内部补证」。`../wave0/03.md` 原条目则把多选/拖放逐文件解析（`parseLocalFile`、`multiple`、`onDrop`）当现状——多选上传只是附件入口，与「读取→整理→改写→回读核对」的任务执行不是同一件事。

**三者区别（核对结论，验收时不得混同）：**

| 层次 | 实际代码形态 | 能证明什么 | 不能证明什么 |
| --- | --- | --- | --- |
| 多选上传（前端附件入口） | 拖放/选择后前端逐个调用同一解析函数，逐个置解析中/就绪/错误状态 | 附件逐项进上下文、单项失败不阻塞其余项 | 智能体是否真读了内容、是否会整理与改写、改写是否落对文件 |
| 测试自行循环（外部驱动） | 测试代码写 `for` 循环逐个调工具函数 | 驱动层编排、样本搬运 | 产品批处理能力；若循环里直调内部函数绕过工具分发，连工具链都未证明 |
| 产品实际批处理能力（本项取证对象） | 智能体在一次任务中多次发出单文件读取/写入工具调用（读工具可同批并行），逐个过路径解析与确认门并写回工作区 | 智能体多文件任务的执行闭环：读到、整理、改写、落盘 | 不存在专用批量工具接口——「批处理」是多工具调用编排的结果，不是单接口语义 |

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 前端逐个解析文件并按项置就绪/错误（图片、文本、文档引用三分支，单项失败只标该项） | `desktop/src/components/ChatPane.tsx` 的 `parseLocalFile`；附件项状态类型 `AttachedFileStatus` | 10318；3077 |
| 拖放与粘贴入口对文件列表逐个调用解析函数 | `desktop/src/components/ChatPane.tsx` 的 `onDrop`、`onPaste` 中 `for (const file of files)` 循环 | 16244、16262 |
| 文本附件在前端按上限截断后进上下文 | `desktop/src/components/ChatPane.tsx` 中 `content: text.slice(0, TEXT_ATTACHMENT_LIMIT)` | 10383 |
| 工具层无批量读写接口：`file_read` 单路径参数，整文件读取有预算降级与字符上限，分段读取按行号范围 | `agenticx/cli/agent_tools.py` 的工具定义 `file_read` 与 `_tool_file_read` | 1163；7072 |
| 读类工具可同批次并行，写类工具不在并发安全集合内（须逐个确认写入） | `agenticx/cli/agent_tools.py` 的 `_CONCURRENCY_SAFE_STUDIO_TOOLS`（含 `file_read`、`list_files`、`liteparse`）与 `studio_tool_is_concurrency_safe` | 196、296 |
| 写入走 `file_write` 分支进入 `_tool_file_write`，经确认门后写盘，工具返回仅路径确认文本 | `agenticx/cli/agent_tools.py` 的分发中 `file_write` 分支、`_tool_file_write` | 14187；7274 |
| 任务空间绑定的前置契约已由 ED-063 落盘（添加目录、按会话隔离、冷恢复、经产品链路写后回读） | ED-063 已合入的离线基线（会话管理器任务空间用例）与本项复用同一装配形态 | — |
| 路径约束：读写须落在会话工作根内，引用挂载为只读根 | `agenticx/cli/agent_tools.py` 的 `_resolve_workspace_path`、`_session_workspace_root_sets` | 5355、334 |

**架构决策阻塞（未拍板不扩范围）：**

- **B-1 「产品批处理」的定义**：以智能体多次单文件工具调用编排为批处理能力（现状，本规划的取证口径），还是要求新增专用批量接口（如批量读/批量写工具或前端统一队列进度）。后者涉及工具协议面与桌面附件队列两端，属跨线改动，须另行决策立项；本规划只按前一口径离线取证并在报告中把口径写明，不以专用接口缺失判失败，也不以多选上传冒充。
- **B-2 大文件批量语义**：整文件读取在超过会话预算占比时被降级为预览、分段读另走行号范围。批量任务遇大文件时应逐文件分段读还是允许截断预览混入整理结果，须在真实任务口径里先定；离线样本一律用预算内小文件，截断预览不进本项通过条件。

## 3. In scope / Out of scope

### In scope

- 离线验证（隔离临时目录、合成样本、不启桌面/后端服务进程）：经 ED-063 同款装配绑定临时工作目录，用产品工具分发逐个 `file_read` 读入 ≥5 个合成文件，由测试驱动按确定性规则整理（如统一标题前缀与行序），再逐个经 `file_write` 改写选中文件，最后以磁盘原始字节逐文件独立核对，并断言未选文件字节不变、单项失败不影响其余项。
- 区分三层证据的记录口径：离线报告逐层标注（上传层不取证、驱动层只是编排、工具链层为取证对象）。

### Out of scope

- 不扩到 063 的单文件落盘/继承结论本身（只复用其装配）、065 的终端、018 的办公生成、066 的浏览器读取。
- 不新增批量工具接口、不改前端附件流程、不改工具协议与确认门；专用批量能力按 B-1 另行决策。
- 不以多选/拖放上传成功、附件区状态全绿冒充批量读取整理改写完成。
- 不发真实模型任务做整理决策：整理规则由测试驱动以确定性规则给出（等价于智能体的一次编排），真实模型编排质量属现场阶段（第 7 节），其结论另行记录、不得以离线规则代冒充。

## 4. 契约引用

继承总规划 C-01 与 C-03 的记录规约（字段与状态枚举照抄）；本项不涉及跨端任务标识，不产生 C-02 记录。

- C-01：记录落 `.rdflow/local/enterprise-delivery/ED-064/<完整提交 SHA>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`status` 取 `blocked|failed|passed`。离线段与真实端到端段分别留痕，桌面端真实多选与真实模型整理未取证时整项记 `blocked`。
- C-03：同目录 `environment.json` 的 `capabilities` 离线段最多列 `batch-workspace-offline`；`desktop-e2e-real` 仅在真实桌面端多选与真实任务改写留证后列入。
- 现行工具名与参数照抄、不新增：`file_read`（`path`，可选 `start_line`/`end_line`）、`file_write`（`path`、`content` 或 `from_path`），分发入口 `dispatch_tool_async`；写入确认门沿用既有测试确认门形态。

## 5. 改动清单

生产代码零改动；仅新增一个离线测试文件承载批量全链用例。

### 5.1 `tests/test_ed064_batch_workspace_files.py`（新建，唯一允许新增逻辑的文件）

- 位置：新文件。顶部写明用途；只导入既有产品路径：会话存储与会话管理器（任务空间装配）、`dispatch_tool_async` 与 `AutoApproveConfirmGate`（测试确认门）。
- 改之前：无此文件；ED-063 已有单文件写后回读用例，但无多文件批量改写与未选不变的连续断言。
- 改之后：一条全链用例 `test_batch_read_organize_rewrite_and_verify_each_file`（伪代码）：

```python
@pytest.fixture
def bound_session(tmp_path, monkeypatch):
    # HOME/AGX_HOME 指 tmp 隔离根；装配会话管理器（临时存储与根），
    # 建会话并 add_taskspace 绑定 tmp 工作目录，同步 taskspaces 到 studio_session。
    ...

def test_batch_read_organize_rewrite_and_verify_each_file(bound_session, tmp_path):
    # 输入夹具由测试写入（仅夹具，不是被测写入动作）：
    #   ws/a.txt、ws/b.txt、ws/c.txt、ws/d.txt、ws/e.txt（中文多行合成样本）
    #   ws/keep.txt（未选文件，记录其原始字节指纹）
    # 读取：for path in 五文件: text = dispatch file_read -> 断言与夹具内容一致
    #   （驱动循环仅为编排，单次调用全部经 dispatch_tool_async 产品链路）
    # 整理（确定性规则）：每份内容加统一前缀行「[已整理]\n」并按原序保留
    # 改写：for path in 五文件: dispatch file_write(content=整理后文本)
    #   逐个断言返回文本含目标路径；另插入一次对根外路径的 file_write，
    #   断言返回以 ERROR 开头且其余文件改写不受影响
    # 独立核对：逐文件 Path.read_bytes() == 整理后期望字节；
    #   keep.txt 字节与改写前完全一致（未选不变）；
    #   再以 read_taskspace_file 抽查两份与磁盘一致。
    ...
```

为什么这样写：读与写都经产品工具分发（与 ED-063 单文件用例同一写入纪律），逐文件字节核对把「改写真落对文件、未选文件真未动、单项失败不连坐」三件事钉死；整理规则确定性给出，使离线结论不依赖模型随机性。

### 5.2 真实桌面端到端清单（无代码文件，人工执行）

- 在一次性图形环境备齐同提交代码与依赖、用户本人在桌面端多选 ≥5 个临时合成文件（文本与文档引用混合，含一份故意超限或不可读文件），以自然语言下达「读取并整理改写这批文件」的真实任务；记录附件区逐项状态（只作上传层证据）、智能体工具调用逐项轨迹、改写后逐文件独立打开核对内容、未选文件不变、失败项原因可读且不阻塞其余。任一环缺失即停并在 C-01 记录中注明缺口层级，不以离线结论填充。

## 6. FR / NFR / AC

- **FR-1**：批量读取（离线）。WHEN 五个已绑定工作区文件被逐个经 `file_read` 读取，THEN 每份返回内容与夹具字节一致（含中文多行），单项失败不回滚已读项。
  - AC-1.1：`tests/test_ed064_batch_workspace_files.py::test_batch_read_organize_rewrite_and_verify_each_file` 的读取段断言五份内容逐份一致（用例名见第 5.1 节）。
- **FR-2**：批量改写与逐文件独立核对。WHEN 整理后的五份文本经 `file_write` 逐个写回，THEN 磁盘原始字节逐文件等于期望整理文本；写入接口只有路径返回文本，字节核对是唯一内容证据。
  - AC-2.1：`tests/test_ed064_batch_workspace_files.py::test_batch_read_organize_rewrite_and_verify_each_file` 的改写核对段断言五份磁盘字节全等、无一份缺失或串文件（内容互不相同以便检出串写）。
- **FR-3**：未选文件不变。WHEN 本批只选中五份改写，THEN 同目录未选文件 `keep.txt` 的字节在改写前后完全一致。
  - AC-3.1：`tests/test_ed064_batch_workspace_files.py::test_batch_read_organize_rewrite_and_verify_each_file` 的未选段断言改写前后指纹与字节均未变。
- **FR-4**：单项失败不连坐。WHEN 批处理中一项目标路径在工作根外被拒，THEN 该项返回错误文本、其余四份读写照常完成且字节不受影响。
  - AC-4.1：`tests/test_ed064_batch_workspace_files.py::test_batch_read_organize_rewrite_and_verify_each_file` 的失败隔离段断言根外写入返回错误前缀、其余五份最终字节正确。
- **FR-5**：桌面多选上传不冒充批处理（真实端到端）。WHEN 用户在桌面端多选文件，THEN 上传层逐项状态仅记录为入口证据，整项通过另须真实任务的读取—整理—改写轨迹与逐文件核对留证（第 5.2 节）；无真实环境记 `blocked`。
  - AC-5.1：真实端到端记录中三层分列（附件状态、工具轨迹、逐文件核对结果），缺任一层不得记 `passed`；离线通过在 C-01 中注明仅为工具链段。
- **NFR-1**：样本与工作目录全程隔离在临时根；夹具写入只属输入准备，被测写入一律走产品链路；不读真实用户文件与配置。
  - AC-NFR1.1：`tests/test_ed064_batch_workspace_files.py` 全文件只写 `tmp_path`，且代码中对产物的写操作只出现在 `dispatch_tool_async("file_write", …)` 调用处（以源码检索断言覆盖，命令见第 7 节）。

## 7. 测试命令

离线阶段（隔离临时目录、无需账号与网络；依赖缺失记 `blocked`）：

```bash
(cd ../03-desktop && python3 -m pytest tests/test_ed064_batch_workspace_files.py -q)
rg -n "write_text|write_bytes" ../03-desktop/tests/test_ed064_batch_workspace_files.py
```

第二条检索用于核对夹具与被测写入的界限：命中只允许出现在夹具准备段，产物写入点须为 `dispatch_tool_async` 调用。真实桌面端阶段见第 5.2 节，不在本判定命令内。

### 7.1 完成判定

- 判定命令：`(cd ../03-desktop && python3 -m pytest tests/test_ed064_batch_workspace_files.py -q)`
- 判定标准：退出码为 0 只代表离线工具链段通过（FR-1 至 FR-4、NFR-1）；整项 `passed` 另须 FR-5 真实端到端三层留证，缺真实环境记 `blocked`。多选上传成功、测试循环搬运成功均不得单独作为整项通过依据。

## 8. 回滚方式

删除新建测试文件 `tests/test_ed064_batch_workspace_files.py` 即恢复原状；生产代码无改动，无配置迁移。离线用例只写临时目录；真实阶段产生的样本文件由执行者按现场清单自行清理，不由规划删除既有文件。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
tests/test_ed064_batch_workspace_files.py
```

- 不得碰的文件或函数：`desktop/src/components/ChatPane.tsx` 附件与解析流程、`agenticx/cli/agent_tools.py` 的 `dispatch_tool_async` 与 `_tool_file_read`/`_tool_file_write`、`agenticx/studio/session_manager.py` 任务空间装配、063 已合入的用例文件、064/065/018 各自规划范围内的实现面。专用批量接口（B-1）未决策前不得新建。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

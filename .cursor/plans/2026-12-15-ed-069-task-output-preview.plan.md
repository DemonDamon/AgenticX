# ED-069 桌面任务过程、工具记录与产出预览

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 桌面树分支 `feat/ed-desktop`，提交 `44e3bbe6791f29d08e7e1f483e8160eb21b675a8`，2026-12-15。下文行号是核对时的行号，实施时以锚点符号为准。本次仅只读核对源码与既有测试，未启桌面、未联网、未读真实账号或用户文件。

---

## 1. Goal

同一次桌面任务的过程可折叠查看、每次工具调用记录可展开核对、五类产物能在预览中真渲染并下载逐字节一致，且全程锚定同一会话与同一任务文件集。

## 2. 根因与证据

对应总规划 G-03（同任务跨端关联）、G-04（目标环境产物待实证），交付用例 TC-03（017/018/019/021/069/081/082）。复核口径优先：`../wave0/03-review.md` 第 11 行要求 069「补验真实任务的过程展示、工具记录与产出预览」；`03.md` 原条目锁定三锚点（`ToolCallCard:291`、`WorkspaceFilePreview:917`、`openWorkspaceFilePreview:6699` 在旧基线的行号）并点名流式折叠、工具错误合并、大文件预览降级未验。依赖关系：018 产五类真实文件并给清单哈希，019 已以离线渲染库复现证明五类渲染内容但把「桌面应用内真实渲染、网页下载字节」留给 069 与 082；082 另核门户侧字节通道。

**本机与托管分层（静态核对结论）：**

| 面 | 过程与工具记录来源 | 产物字节位置 | 预览/下载取证口径 |
| --- | --- | --- | --- |
| 本机任务（桌面本地执行） | 本地会话消息流中的工具消息，`ToolCallCard` 按运行状态折叠、展开显示参数与结果 | 本地任务空间文件 | 本规划离线段与现场段主对象；预览走本地文件数据网址，下载走本地文件复制另存 |
| 托管任务（云端执行） | 托管事件流归约出的行（含工具使用行与工具索引） | 云端环境，本地未必有字节副本 | 过程可见性可离线锁归约层；产物的本地预览/下载依赖 082 的字节通道结论，通道缺失记 `blocked`，不得以本机文件冒充 |

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 工具卡状态机：运行/待处理显运行文案与计时，完成后默认折叠为标题行，展开才显示细节体，高亮命中或待授权地址时强制展开 | `desktop/src/components/messages/ToolCallCard.tsx` 的 `ToolCallCard`、`toolIsActive`、`expanded` 状态与展开细节块 | 291、404、322、666 |
| 工具错误合并既有覆盖仅限 bash 信封：失败只显真实 stderr、空输出给短注 | `desktop/src/components/messages/bash-exec-card.test.tsx` 的三条用例 | 29 |
| 托管工具行由事件归约产生并带工具索引，拒绝/确认结果就地回写同一行 | `desktop/src/utils/ma-event-adapter.ts` 的 `agent.tool_use`、`agent.mcp_tool_use` 归约与 `toolIndex` | 199、37 |
| 预览打开链：先按当前会话任务空间把产物路径规范化，文件不存在时不打开预览页，再以绝对路径开预览标签 | `desktop/src/components/ChatPane.tsx` 的 `openWorkspaceFilePreview`（规范化加存在性门控段） | 6699 |
| 路径规范化既有离线测试 | `desktop/src/utils/workspace-file-path.test.ts` | 全文 |
| 预览按类型分发：图片、PDF、视频、办公（docx/xlsx/pptx）、二进制占位、文本类各走专用体，类型标签穷举校验 | `desktop/src/components/workspace/WorkspaceFilePreview.tsx` 的 `previewKindLabel` 与按 `preview.kind` 分发段 | 133、1671 |
| 办公预览内层按后缀分 docx/xlsx/pptx 三渲染器加其他占位（分类层，非内容层校验） | `desktop/src/components/workspace/office-preview-kind.ts` 的 `officePreviewKind` | 3 |
| 桌面下载：保存按钮以预览绝对路径调本地文件复制另存（用户选定目标路径后整文件复制） | `desktop/src/components/workspace/WorkspaceFilePreview.tsx` 的保存按钮；`desktop/electron/main.ts` 的 `copy-local-file-as` 处理器 | 1538；12442 |
| 五类离线渲染复现已有（mammoth 转 HTML、SheetJS 读表、pdfjs 取文、PptxViewer 打开均断言标记与中文），但那是渲染库层、不等于应用内预览组件渲染 | `desktop/src/components/workspace/ed019-preview-render.test.ts` 四条用例 | 148、161、186、206 |
| 同任务产物卡入口：回合产物卡可触发本地文件复制与打开预览，路径同走预览绝对路径 | `desktop/src/components/messages/TurnArtifactCard.tsx` 的本地复制/打开调用 | 全文 |

**未验缺口（本规划的离线补测对象）：**

- 工具卡过程语义只有 bash 信封三条：运行中折叠态文案、完成折叠、展开后参数与结果可见、错误行不整段重复——无组件级用例锁定。
- 同一任务标识链只有部件证据（路径规范化、存在性门控、预览分发、复制另存各有其一），无一条「同一会话 → 工具行出的产物路径 → 规范化 → 打开预览 → 下载副本字节一致」的连续离线断言；大文件预览降级行为只在分类层描述（019 已定调分类不等于预览），无降级形态断言。

## 3. In scope / Out of scope

### In scope

- 复用既有测试为基线：工具卡 bash 信封、路径规范化、ED-019 五类离线渲染复现，作为过程/预览两段的离线下界，不新造镜像自证工具（不另写一份「验证脚本」绕过产品组件自证）。
- 最小补测（仅两处真实缺口）：工具卡过程状态组件用例；同一任务标识链的连续离线用例（规范化→存在性→分发类型→以产品预览数据路径取数→复制另存副本字节比对，副本在临时目录）。
- 现场段清单（第 5.2 节）：真实任务过程折叠与展开、工具错误合并形态、五类产物应用内预览渲染与下载逐字节、大文件降级现状记录。

### Out of scope

- 不扩到 018 的生成器实现、019 的清单/分类/内容嗅探校验、082 的门户字节通道；托管任务的产物预览/下载在本规划内只记通道结论（见第 6 节 FR-4），通道实现与愿景不在本项。
- 不改工具卡、预览组件、下载链路的生产逻辑；离线补测若复现真实缺陷，停报不顺手修。
- 不以渲染库复现（019 的库层证据）冒充应用内预览渲染通过，不以分类函数命中冒充预览内容正确。
- 总规划第 3.2 节非目标同样适用：不以替身冒充实测（现场段须真实任务），不自动提交推送。

## 4. 契约引用

继承总规划 C-01 与 C-03 的记录规约（字段与状态枚举照抄）；本项为桌面单端取证，不产生 C-02 跨端记录（与 062 的跨端任务记录分开），同一任务标识在本项内以会话标识加产物相对路径锚定。

- C-01：记录落 `.rdflow/local/enterprise-delivery/ED-069/<完整提交 SHA>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`status` 取 `blocked|failed|passed`。离线段与现场段分别留痕；托管产物字节通道未通时对应分项记 `blocked`，不掩盖。
- C-03：同目录 `environment.json` 的 `capabilities` 离线段最多列 `toolcard-process-offline`、`preview-chain-offline`；现场段完成后才可列 `task-preview-real`。
- 现行类型名照抄、不新增：预览类型 `markdown|code|text|image|pdf|office|video|binary`，办公内层 `docx|xlsx|pptx|other`，五类验收产物为 docx、xlsx、pptx、pdf、png（图片类）。

## 5. 改动清单

生产代码零改动；只在下表两个既有/新建测试面补最小用例。已有仓库的预览渲染库复现用例（ED-019）直接复用、不复制一份。

### 5.1 `desktop/src/components/messages/tool-call-card-process.test.tsx`（新建，唯一新增组件用例文件）

- 位置：新文件，沿用同目录 `bash-exec-card.test.tsx` 的消息构造与渲染风格。
- 改之前：只有 bash 信封三条（空成功不倾倒、失败只显真实 stderr、双空给短注）；工具过程本身的折叠/展开与错误合并无锁定。
- 改之后：新增用例 `folds running tool calls and expands to args and result` 等两条（伪代码）：

```tsx
// 运行中：标题行为运行文案、无细节体；完成后可展开见参数与结果文本；
// 错误结果行只渲染合并后错误短注（含真实 stderr），不重复整段原始输出。
const running = render(<ToolCallCard message={toolMsg({ toolStatus: "running", content: "", toolArgs: ARGS })} />);
expect(screen.getByText(/运行中|running/)).toBeTruthy();
fireEvent.click(screen.getByRole("button")); // 展开
expect(screen.getByText(/ARGS-MARKER/)).toBeTruthy();
```

为什么这样写：只锁组件层过程语义（状态文案、折叠默认、展开见参数结果），不改组件实现，真实任务的流式到达由现场段补。

### 5.2 `desktop/src/utils/workspace-file-path.test.ts`（追加同任务标识链用例）

- 位置：既有路径规范化测试文件尾部。
- 改之前：规范化单点断言已有；无「会话绑定 → 产物路径规范化 → 存在性 → 预览分发类型 → 下载副本字节」连续链断言。
- 改之后：新增用例 `same-task artifact path resolves gates and copies byte-identical`：以临时任务空间根与合成五类文件（真实由 ED-018 生成器或既有夹具提供的字节为准，测试只读打开不改写），断言五类路径经规范化后仍在根内、类型落到 `office/pdf/image` 对应分发、存在性门控通过；并以与产品下载同语义的复制方式把副本落临时目录，逐类断言副本字节与源文件完全一致。任一类型分发落入 `binary` 占位即失败（五类不得降级为占位）。
- 同一任务标识口径：链上每一步都带同一会话标识与同一任务空间根，记录中以「会话标识别名 + 相对路径」锚定，不新造任务编号。

### 5.3 现场段操作清单（无代码文件，人工执行）

一次性图形环境、同一真实任务（ED-018 同批产物）：

1. 触发会调用文件读写与命令工具的真实任务，全程录屏式记录：工具卡先运行态后折叠、展开见参数与结果、错误工具行只显合并短注不刷屏重复。
2. 逐一点开任务消息中的五份产物路径：预览标签打开且内容含验收标记与中文；大文件样本记录降级形态（截断/占位/滚动策略的实际呈现，只记录不判失败等级）。
3. 每类以保存按钮另存到临时目录，与源文件做字节哈希比对并记录五份结果。
4. 托管面同一任务重复第 1–3 步中可达的部分：过程行与工具行在托管转录中的呈现单独记录；产物无本地字节或预览打不开时按 082 通道结论记 `blocked` 分项，不借本机文件冒充。

## 6. FR / NFR / AC

- **FR-1**：工具过程可见且可折叠。WHEN 工具调用运行中，THEN 显示运行状态文案与已过时长且不展开细节体；完成/失败后默认折叠为标题行，展开可见参数与结果。
  - AC-1.1：`desktop/src/components/messages/tool-call-card-process.test.tsx::folds running tool calls and expands to args and result`（第 5.1 节新增）必须通过。
- **FR-2**：工具错误合并。WHEN 工具调用失败且输出含真实错误文本，THEN 卡内只显合并后的错误短注与真实 stderr，不整段重复原始协议输出。
  - AC-2.1：`desktop/src/components/messages/tool-call-card-process.test.tsx::merges tool errors without dumping the raw envelope`（第 5.1 节新增）与既有 `bash-exec-card.test.tsx` 三条复跑通过。
- **FR-3**：同任务标识链完整。WHEN 从同一会话的产物路径出发，THEN 路径经任务空间规范化仍在根内、存在性门控通过、以同一绝对路径打开对应类型预览；换会话或根外路径不得冒充同任务。
  - AC-3.1：`desktop/src/utils/workspace-file-path.test.ts::same-task artifact path resolves gates and copies byte-identical`（第 5.2 节新增）必须通过，五类逐一断言。
- **FR-4**：本机托管分开判定。WHEN 任务为托管执行，THEN 过程行以托管归约为据单独记录，产物预览/下载无本地字节时记 `blocked` 并引用 082 通道结论，不以本机同名文件替代。
  - AC-4.1：`desktop/src/utils/ma-event-adapter.test.ts` 既有工具行归约用例复跑通过，且现场记录中托管段与本机段分列、通道缺失项明确标 `blocked`。
- **FR-5**：五类真预览与真下载（现场段）。WHEN 用户在应用内打开五类产物并保存副本，THEN 预览渲染含验收标记内容、副本字节与源逐字节一致；大文件降级形态如实记录。
  - AC-5.1：`desktop/src/components/workspace/ed019-preview-render.test.ts` 四条渲染库用例复跑通过仅作离线下界；现场五类应用内渲染与下载哈希记录齐全才可满足本条，无现场环境记 `blocked`。
- **NFR-1**：不新增镜像自证工具；离线用例只用合成样本与既有产品路径取数/复制语义，副本只落临时目录，不改源文件。
  - AC-NFR1.1：`desktop/src/utils/workspace-file-path.test.ts` 新增用例执行前后源文件字节不变（用例内断言），且第 9 节范围外文件无变更（以 `git status` 核对）。

## 7. 测试命令

离线阶段（本机可执行、无需图形环境；依赖缺失记 `blocked`）：

```bash
(cd ../03-desktop && npx vitest run desktop/src/components/messages/tool-call-card-process.test.tsx desktop/src/components/messages/bash-exec-card.test.tsx desktop/src/utils/workspace-file-path.test.ts desktop/src/components/workspace/ed019-preview-render.test.ts desktop/src/utils/ma-event-adapter.test.ts)
```

现场阶段见第 5.3 节，不在本判定命令内。

### 7.1 完成判定

- 判定命令：`(cd ../03-desktop && npx vitest run desktop/src/components/messages/tool-call-card-process.test.tsx desktop/src/components/messages/bash-exec-card.test.tsx desktop/src/utils/workspace-file-path.test.ts desktop/src/components/workspace/ed019-preview-render.test.ts desktop/src/utils/ma-event-adapter.test.ts)`
- 判定标准：退出码为 0 只代表离线段通过（FR-1/2/3/4.1/NFR-1）；整项 `passed` 另须现场段五类应用内真预览、真下载哈希与托管分项结论齐全，缺任一记 `blocked`。

## 8. 回滚方式

删除新建测试文件并还原 `workspace-file-path.test.ts` 的追加用例即恢复原状；生产代码无改动。现场段产生的副本只在临时目录，由执行者按清单自行清理，不删除任务源文件。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
desktop/src/components/messages/tool-call-card-process.test.tsx
desktop/src/utils/workspace-file-path.test.ts
```

- 不得碰的文件或函数：`ToolCallCard.tsx` 与 `WorkspaceFilePreview.tsx` 的生产组件、`office-preview-kind.ts` 分类逻辑、下载处理器 `copy-local-file-as` 的实现、ED-018 生成器与 ED-019 核验模块、082 的门户字节通道。离线补测若复现生产缺陷只停报不修。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

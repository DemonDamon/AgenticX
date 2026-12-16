# ED-023 多文件工程源码导出（zip）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 产品代码考证于 05-capabilities 工作树分支 `feat/ed-capabilities`、提交 `f4e15bda6577a6c4336b9fd79d06d016caf14fc0`（2026-12-15）；总规划为 07-integration 树 `.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`；需求口径优先序为 `../wave0/05-review.md`（未单列 023）、`../wave0/05.md` 第 11 行 ED-023 条、总规划队列条款（见第 0 节 D0）。下文行号是起草时的行号；实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。产品代码路径均以 05-capabilities 工作树根目录为基准书写。本计划仅起草，不激活不实施；真实导出、真实工程打包解包与独立运行联验在条件就位前恒为 `blocked`。

---

## 0. 重大决策清单（先列；未批不实施）

以下每项须在实施（离开 pending）前回填结论；「提案」是推荐默认，裁决可改选，改选只允许按注明的接缝调整。

- D0 队列准入（总规划硬门）：总规划第 8 节明示 ED-023 属「中标后处理」项、不进入当前开发队列（与 016、030、050、067、071、098、099、116、117 同列）。本计划起草不改变该状态；离开 pending 进入实施前须先取得队列准入结论（master 修订或用户书面确认提前），无准入不得实施。
- D1 导出范围来源（用户明确选择的范围）：提案为「范围根目录」二选一——(A) 用户经系统文件夹对话框明确选定的工程文件夹；(B) 当前会话已绑定的任务工作区根目录中用户确认的工程子目录。两者都不得默认整盘、家目录或工作区外路径；范围外文件不枚举。可选第三形态「用户在文件树勾选的文件清单」仅当文件树已有勾选模型时才可采用（现行工作区界面未见多选勾选面，见证据表），不为本项新建多选模型。
- D2 新 IPC 形态与目录遍历位置：提案为新增主进程 IPC（工作名 `export-source-zip`）在主进程内遍历范围根、按排除策略生成条目并经既有 `writeStoreZip` 落盘，渲染层只传范围根与策略选项、不传逐文件字节；备选为复用既有 `export-canvas-zip` 的「渲染层传显式条目清单」形态（渲染层先枚举文件再传清单）。选备选须另答渲染层枚举目录的能力来源（既有任务空间列表只覆盖工作区内相对路径）。新 IPC 须同步改 `preload.ts` 与 `global.d.ts` 桥签名。
- D3 排除策略（逐项可勾选与默认）：提案默认排除 `node_modules/`、`.git/`、版本库与系统元数据（`.svn/`、`.DS_Store`、`Thumbs.db`）、构建与生成目录（`dist/`、`build/`、`out/`、`.next/`、`__pycache__/`、`*.tsbuildinfo`）、个人配置与凭据类（`.env` 及 `.env.*`、`.agenticx/` 下本地配置、任何含密钥文件名的项），且排除是逐项原因上报（`dependency`、`vcs`、`build-output`、`personal-config`、`symlink`、`too-large`），不得静默吞没。是否允许用户在确认界面逐项放行被排除项须裁决；提案为不允许放行凭据类，其余可逐项放行并在回执中标记。
- D4 权限与 confined 校验：提案为双重约束——范围根须由用户经对话框选定或由当前会话工作区绑定派生，主进程遍历时逐项解析真实路径并要求位于根内，逃逸符号链接整项跳过并上报；保存位置走既有保存对话框；单文件与总大小、文件数上限须在裁决中定值（提案：单文件 100MB、单次包总计 500MB、文件数 10000，超限整单拒绝并报告首个超限项）。既有 `export-canvas-zip` 对缺失/非文件条目静默跳过的语义不得平移为本项默认（本项须返回跳过清单）。
- D5 包格式与元数据：提案复用既有 STORE zip 写面（`writeStoreZip`，零新增依赖）且不加 `agx-view-package/1` 清单（那是画布视图包契约，与源码包无关）；是否在包内附一份导出清单（条目相对路径、大小、SHA-256、跳过原因）须裁决，提案为附 `export-manifest.json`（仅相对路径与哈希，不含本机绝对路径）。
- D6「独立运行」判据：原始场景为「解压后可独立运行」。提案把判据收敛为可离线复现的合成口径：仅对静态合成工程（入口 HTML 加相对引用资源）要求解压后以本地静态服务请求入口与引用资源均成功且字节与源一致；需要构建或安装依赖才能运行的工程不在本项判据内（解包内容完整不等于可构建运行），文案不得宣称可构建。是否纳入某类构建工程的验证命令须另行裁决并单独评估安全面（执行不可信构建脚本），提案为不纳入。

## 1. Goal

用户明确选定一个工程范围后，应用按可预见的排除策略把它打包为 zip 并在保存对话框落盘，合成工程解压后条目集合与字节可核对、静态入口可独立打开，无依赖目录、版本库元数据与个人配置混入。

## 2. 根因与证据

对应主规划 G-03 的交付侧延伸（产物可带离桌面环境核验），需求场景定调在 `../wave0/05.md` 第 11 行 ED-023 条：「仅视图包 zip（html 与 image 条目）与技能包下载，未见工程源码包导出接口，node_modules、.git、构建产物排除规则需另定」；`../wave0/05-review.md` 未改写该条。逐项事实如下（05-capabilities 工作树，只读考证）：

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 视图包是画布契约而非源码包：`planViewPackage` 只把画布帧来源（html/image）按共同目录规划为条目并产出 `agx-view-package/1` 清单，含重名去重；其调用方是用户在画布上明确放置的帧 | `desktop/src/utils/view-package.ts` 的 `planViewPackage`、`ViewPackageSource`；`desktop/src/components/work-panel/DesignCanvasPanel.tsx` 的两处规划调用 | view-package 114–158；Panel 1108、1222 |
| 已有 zip 写面可复用：主进程 `writeStoreZip` 为零依赖 STORE 写入（UTF-8 文件名、条目 mtime），`readStoreZip` 拒绝压缩条目与不安全路径（`..`、绝对路径） | `desktop/electron/zip-store.ts` 的 `writeStoreZip`、`readStoreZip` | 全文 120 行 |
| 已有导出 IPC 是「显式条目清单」形态：`export-canvas-zip` 接收渲染层传入的 `{path, zipName}` 清单与文本附件，经保存对话框落盘，对不存在/非文件条目静默跳过、重名自动加后缀；桥签名在 `preload.ts` 与 `global.d.ts` | `desktop/electron/main.ts` 的 `export-canvas-zip` 处理器；`desktop/electron/preload.ts` 的 `exportCanvasZip` | main 13619–13695；preload 975–980 |
| 案例提交是同形态的另一消费者：`submit-enterprise-case` 同样按显式条目清单读文件组包并附加 `manifest.json` 上传——证明「清单进、zip 出」是既有导出范式，但两处都无目录遍历、无排除策略、无范围根 confined 校验 | `desktop/electron/main.ts` 的 `submit-enterprise-case` 处理器 | 13757 起 |
| 未见工程源码包导出接口：桌面与主进程检索无目录遍历打包、无排除策略常量；工作区文件面未见用户多选勾选模型（`selectedFiles` 类状态零命中），用户明确的范围现只有两类既有面——画布帧选择（视图包）与会话任务/工作区绑定目录 | `desktop/src`、`desktop/electron` 的遍历导出与多选状态检索 | 零命中（目录遍历导出、多选勾选状态） |
| 既有测试覆盖：`view-package.test.ts` 覆盖规划（共同目录保持、重名改名）与清单解析（路径逃逸拒绝、未知格式拒绝）；zip 存储层无独立测试文件，导出 IPC 无组件级测试 | `desktop/src/utils/view-package.test.ts` 的 `planViewPackage` 与 `parseViewPackageManifest` 两组 | 10–96 |

结论：本项缺口是「范围根 + 排除策略 + 主进程遍历打包 + 跳过上报 + 合成解包运行判据」整条面，不是对视图包的扩展；视图包与案例提交的清单形态只作实现参照。

## 3. In scope / Out of scope

### In scope（本轮仅起草计划；D0–D6 裁决后实施）

- 范围规划纯函数：以范围根与条目描述（相对路径、类型、大小、符号链接标记由调用方采集）为输入，按 D3 策略输出确定性条目清单与逐项跳过原因，含 confined（相对路径不逃逸根）判定。
- 主进程导出通道（依 D2）：遍历范围根、逐项 confined 复核、经既有 `writeStoreZip` 写 zip 到用户保存对话框选定位置，返回导出清单（条目数、总大小、跳过清单）与包 SHA-256。
- 离线合成判据测试：内存合成多文件静态工程（含应排除目录与文件）打包后解包，条目集合、字节哈希与静态入口可达性逐项核对（第 6 节）。

### Out of scope

- 真实用户项目的一次性导出与任何落盘到用户目录的动作（本轮计划阶段禁止；实施阶段真实导出须用户当面触发并走保存对话框）。
- 构建、安装依赖或执行被导出工程的任何脚本（含合成工程的构建命令）；「独立运行」只按 D6 的静态合成判据认定。
- 视图包、画布 Design ZIP 与企业案例提交的语义变更；技能包下载管线。
- 门户端打包下载、云端工作区导出、ED-082 归档通道改造。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以合成判据冒充真实工程可运行、不预建原生应用。

## 4. 契约引用

总规划第 5 节冻结契约原样照抄字段，本项实现 C-01，并按合成证据口径登记 C-02 的文件级记录：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-023`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 须分段写明（规划纯函数、打包解包合成段、静态独立运行段、真实导出段），真实段未取证时上限 `blocked`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名。本项默认不发生跨端联验；合成证据以相对条目路径加逐文件完整哈希登记在留痕中，绝不写入本机绝对路径、私有配置内容或凭据值。
- C-03：环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 `blocked`。不得存凭据或原始业务数据。
- 需求口径：`../wave0/05.md` 第 11 行 ED-023 条（场景：多文件工程导出源码 zip，解压后可独立运行且无依赖目录与仓库元数据）；排除类别以本条明示的三类（依赖目录、仓库元数据、构建产物）为下限，D3 在其上补齐个人配置类。

## 5. 改动清单

实施树为 05-capabilities 工作树。D0 未准入前只允许做 5.1 的规划纯函数与其测试；5.2–5.4 在 D0–D6 回填后实施。每处写明改之前与改之后，锚点以函数或类名为准。

### 5.1 范围规划纯函数（新文件，D0 准入后可先行）

- 位置：新建 `desktop/src/utils/source-export-plan.ts`，形态参照 `view-package.ts` 的 `planViewPackage`（纯规划、确定性输出、不读写文件系统）。
- 改之前：无范围规划面；视图包规划只认画布帧的绝对路径清单。
- 改之后导出：`planSourceExport(input: { rootLabel: string; entries: SourceExportEntryInput[]; limits: SourceExportLimits }): SourceExportPlan`，其中 `SourceExportEntryInput` 为 `{ relativePath: string; kind: "file" | "dir" | "symlink"; sizeBytes?: number; linkTarget?: string }`（由主进程采集的纯描述）。输出 `{ included: {zipName, relativePath, sizeBytes}[]; skipped: {relativePath, reason}[]; totalBytes }`，`reason` 取 D3/D4 定版枚举。判定序固定：相对路径归一化与逃逸拒绝（`..`、绝对路径记 `outside-root`）→ 目录项不入包（仅作遍历结构，最终只包含文件）→ 排除策略逐项匹配（按路径段精确匹配目录名与文件名模式，`.env` 类按文件名匹配）→ 符号链接（链接目标解析后在根内者按文件计、逃逸者记 `symlink-escape`，解析由主进程完成、规划函数只见标记与归一化目标）→ 上限校验（文件数与总大小，超限整单抛错并给出首超限相对路径，不做部分截断）。输出排序按相对路径字典序，`zipName` 等于相对路径（斜杠归一），重名在归一化后不可能出现（文件系统内唯一），不沿用视图包的重命名规则。

### 5.2 主进程导出通道（新增 IPC，复用既有写面）

- 位置：`desktop/electron/main.ts` 在 `export-canvas-zip` 处理器（13619 起）同区新增 `export-source-zip` 处理器；`desktop/electron/preload.ts` 的 `exportCanvasZip`（975–980 行）邻域新增桥方法，`desktop/src/global.d.ts` 同步签名。写面只调用既有 `writeStoreZip`（同文件 55 行已导入），不改 `zip-store.ts`。
- 改之前：主进程只有清单式导出（画布条目与案例条目），无按根遍历的源码打包。
- 改之后处理序固定（依 D2 定版后回填）：确认范围根（对话框选定或会话工作区派生，拒绝空与根外）→ 主进程递归遍历并采集条目描述（跳过不可读项并记原因）→ 逐文件解析真实路径做 confined 复核（逃逸符号链接记 `symlink-escape` 跳过）→ 调 5.1 规划得最终清单与跳过表 → 上限复核 → 保存对话框定位目标 → 按清单读字节并经 `writeStoreZip` 落盘（条目 mtime 取源文件 mtime）→ 计算包完整 SHA-256 并连同清单与跳过表返回渲染层。任一步失败返回 `{ok:false, error}` 且不留半成品文件（写失败删除目标或写临时文件后改名，原子性细节实施时定死并补测试）。可选的 `export-manifest.json` 依 D5 裁决作为额外文本条目加入。

### 5.3 用户确认与入口（工作区界面，仅追加）

- 位置：`desktop/src/components/work-panel/WorkPanel.tsx` 的工作区文件夹工具栏区（实施时以其既有打开/管理文件夹入口为锚回填确切行号），形态参照 `DesignCanvasPanel` 的导出按钮与失败态写法。
- 改之前：工作区面无源码导出入口；画布导出是帧级 Design ZIP。
- 改之后：入口动作只做三步——选择范围（依 D1：文件夹对话框或当前任务工作区子目录确认）→ 展示规划摘要（纳入计数、总大小、跳过分组原因，用户可取消；D3 放行项依裁决展示）→ 确认后调主进程通道，保存对话框与结果回执沿既有导出交互。摘要中的路径一律展示相对路径，不展示本机绝对根路径。

### 5.4 合成打包解包与独立运行判据（离线测试面）

- 位置：新建 `desktop/tests/zip-store.test.ts`（存储层既有面补测）与在 5.1 测试内合成工程用例（见第 6 节）。
- 改之前：`writeStoreZip/readStoreZip` 无独立测试，视图包测试只验规划与清单解析。
- 改之后：以测试内临时目录合成静态工程（入口 HTML、CSS、JS、子目录图片字节、应排除的 `node_modules/`、`.git/`、`dist/` 文件与 `.env`），经规划与写面打包、读面解包，逐项核对条目集合、无排除项混入、逐文件字节全等；另以测试内本地静态服务（仅回环、随机端口、用后关闭）对解包目录请求入口与引用资源断言状态与字节。

## 6. FR / NFR / AC

测试文件均在实施时新建或追加（见第 9 节白名单）；合成段通过不等于整条 `passed`，真实导出段以 C-01 分段记录为准。

- **FR-1 显式范围与 confined**：WHEN 用户选定范围根，THEN 规划只纳入根内文件，根外、`..` 与逃逸符号链接逐项记原因跳过，空范围整单拒绝。
  - AC-1.1：`desktop/src/utils/source-export-plan.test.ts::test_plan_confines_to_root`：描述表含根内文件、根外绝对项、含 `..` 项与逃逸链接项，断言 `included` 只含根内常规文件、`skipped` 原因码逐项正确；空描述表断言抛整单错误。
- **FR-2 排除策略默认生效**：WHEN 条目落在依赖目录、版本库元数据、构建生成目录或个人配置类，THEN 默认跳过并按类别上报，不进入包体。
  - AC-2.1：`source-export-plan.test.ts::test_plan_excludes_dependencies_vcs_build_and_personal_config`：合成描述表逐项断言 `node_modules/`、`.git/`、`dist/`、`.env`、`.env.local`、`.agenticx/config.yaml` 六类被跳过且原因码分别为裁决枚举，正常源码文件全数纳入。
- **FR-3 打包解包字节一致**：WHEN 按规划清单经既有写面打包再解包，THEN 条目集合与规划一致、逐文件字节与源逐字节全等、包可被既有读面拒绝不安全路径条目。
  - AC-3.1：`desktop/tests/zip-store.test.ts::test_store_zip_roundtrips_entries_and_rejects_unsafe_paths`：含中文文件名与子目录条目往返断言全等；手工拼入 `../evil` 条目断言读面抛错。
- **FR-4 静态合成工程独立可达**：WHEN 合成静态工程解包到全新目录，THEN 入口与相对引用资源经本地静态服务可达且字节与源一致（D6 口径，不含构建执行）。
  - AC-4.1：`source-export-plan.test.ts::test_synthetic_static_project_serves_after_unpack`：合成树打包解包到临时目录后以回环静态服务请求 `/` 与引用 CSS，断言状态 200 且字节等于源文件；服务在用例后关闭。该 AC 只在 5.2 通道与 5.3 入口不参与时以规划清单加写面组合驱动，通道未实施前记 `blocked`。
- **FR-5 上限与跳过上报**：WHEN 文件数或总大小超过裁决上限，THEN 整单拒绝并报告首个超限相对路径与限值；正常情况下跳过清单随回执返回，不静默丢弃。
  - AC-5.1：`source-export-plan.test.ts::test_plan_enforces_limits`：以小限值断言超文件数与超总大小两路均整单抛错且报错保留限值信息。
- **NFR-1 凭据与个人配置零混入**：包体与回执不含 `.env*`、本地配置与任何密钥值路径；回执只含相对路径与哈希。
  - AC-NFR1.1：AC-2.1 同表断言外加 `rg -n "process\\.env|readFileSync.*config" desktop/src/utils/source-export-plan.ts` 零命中（规划面不读环境与文件）。
- **NFR-2 零新增依赖**：实现只复用既有 `writeStoreZip` 与既有保存对话框，不新增 npm 依赖、不改视图包与案例提交语义。
  - AC-NFR2.1：以 `git diff --name-only` 核对变更全部落在第 9 节白名单内，且 `desktop/package.json` 不在变更列表。

## 7. 测试命令

实施时在 05-capabilities 工作树根目录执行；全部为离线合成测试，不触发真实导出与真实工程读取：

```bash
npm --prefix desktop run test -- src/utils/view-package.test.ts src/utils/source-export-plan.test.ts tests/zip-store.test.ts
```

### 7.1 完成判定

- 判定命令：`test -s ".rdflow/local/enterprise-delivery/ED-023/$(git rev-parse HEAD)/result.json" && grep -q '"status": "passed"' ".rdflow/local/enterprise-delivery/ED-023/$(git rev-parse HEAD)/result.json" && cd desktop && npm run test -- src/utils/source-export-plan.test.ts tests/zip-store.test.ts src/utils/view-package.test.ts`

说明：退出码为 0 只证明合成段全绿且记录在位；整条 `passed` 还须 D0 准入、D1–D6 回填、真实用户选定合成工程的导出与解包运行人工留痕、无必测跳过且独立验收人实际核对。本轮仅起草计划，执行判定命令必然失败，属预期行为。

## 8. 回滚方式

本轮只动本计划文件，删除或回退本计划文件即回滚，无产品改动、无数据变更。实施阶段的回退为删除第 9 节白名单内的新建文件并还原主进程、桥与界面三处追加段；已导出的用户 zip 不删除（归用户所有），视图包与案例提交链路不受回退影响。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，均为 05-capabilities 工作树根目录下的路径（`WorkPanel.tsx` 一项以 D1/D2 裁决包含界面入口为生效条件，未批准前不列入实施）：

```text
desktop/src/utils/source-export-plan.ts
desktop/src/utils/source-export-plan.test.ts
desktop/electron/main.ts
desktop/electron/preload.ts
desktop/src/global.d.ts
desktop/tests/zip-store.test.ts
desktop/src/components/work-panel/WorkPanel.tsx
```

- 不得碰的文件或函数（只读复用）：`desktop/src/utils/view-package.ts` 与 `DesignCanvasPanel.tsx` 的视图包语义、`desktop/electron/zip-store.ts` 写读面本体、`submit-enterprise-case` 与技能包下载管线、`enterprise/` 全部代码、`desktop/package.json` 依赖面，以及 07 树中除本计划外的任何文件与 `.rdflow` 台账（C-01 记录按总规划在实施取证时另行落盘，不属本节改码范围）。
- 重大变化待裁决：D0 总规划队列准入、D1 范围来源、D2 新 IPC 与遍历位置、D3 排除策略与放行、D4 权限/confined 与限额定值、D5 包内清单、D6 独立运行判据口径——逐项列于第 0 节；裁决落地前禁止先建 IPC、界面入口或排除策略的任何一项。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 实施前置与阻塞条件

- 队列准入（D0）：总规划将 023 列为中标后处理项，当前开发队列外；无准入结论时本计划恒为待决草案，5.1 纯函数亦不得先行实施（与依赖 082 的前置口径不同，本项门槛是总规划队列本身）。
- 真实导出联验：须在用户当面选定合成工程并经保存对话框触发后留痕（导出清单、包哈希、解包条目数、静态请求结果）；无应用内条件时该段记 `blocked`，不得以合成测试冒充真实导出已验。
- 构建型工程验证缺口：D6 裁决前不对需构建或装依赖的工程作任何「可独立运行」主张，现有合成静态判据不得外推。

## 决策记录（第三批 B）

- 决策记录（2026-12-15 第三批B用户确认）：D0 队列准入：已准入（第三批B用户确认全部准入），本项离开 pending 进入实施队列；D1-D6 细则待第三批B2裁决，裁决前仍不得先行实施 5.1 纯函数/IPC/入口。

## 协调方定版（ED-023，2026-12-16）

- D1：范围根二选一按提案——系统文件夹对话框选定工程文件夹，或当前会话工作区根内用户确认的子目录；不默认整盘/家目录；不新建文件树多选模型。
- D2：新增主进程 IPC（export-source-zip），主进程内遍历并按排除策略生成条目，经既有 writeStoreZip 落盘；渲染层只传范围根与策略选项。
- D3：默认排除依赖/版本库/系统元数据/构建生成/个人配置凭据类，逐项原因上报不得静默吞没；凭据类不允许放行，其余可在确认界面逐项放行并在回执标记。
- D4：双重 confined（对话框选定或工作区派生 + 逐项真实路径根内复核，逃逸符号链接整项跳过上报）；上限单文件 100MB、单次总计 500MB、文件数 10000，超限整单拒绝并报首超限项；保存走既有保存对话框。
- D5：复用 writeStoreZip 零新增依赖，不加 agx-view-package 清单；包内附 export-manifest.json（相对路径/大小/SHA-256/跳过原因，不含本机绝对路径）。
- D6：独立运行只认静态合成判据（入口与相对引用字节一致且本地静态服务可达）；需构建/装依赖的工程不纳入判据，文案不宣称可构建。

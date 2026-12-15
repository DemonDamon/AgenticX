# ED-072 手机网页任务访问

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划基线分支 `integration/enterprise-delivery`，提交 `f4e1037b99d2b07b453dd0e0b9b4520f8f723386`；源码考证于 04 树 `453e79af5`（ED-078/081 已合入，ED-082 已核准归档契约待实施），2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

同一企业账号在手机浏览器（同一门户窄屏）能打开会话与历史、访问托管任务、预览并下载产物，与电脑网页看到同一数据；真实手机与登录方式分别留证，缺条件如实 blocked。

## 2. 根因与证据

对应主规划 G-03（子规划清单 ED-072；主规划第 8 节定 ED-019 后联 069、072、082，072 在 W2 的 WT04 队列内）。口径以 `../wave0/04-review.md`（优先于 `04.md`）为准：072–074 的目标是**手机网页**而非原生客户端，`WorkspaceShell.tsx:393-402` 已有窄屏抽屉，`mobile/` 原生客户端不是手机网页；顺序定死为先在同一门户的手机浏览器验证会话、历史、产出查看下载，再分别验证单点登录与飞书免登；已有浏览器会话续期不证明飞书免登。ED-078/081 已在 04 基线合入（托管会话本人视图与实时进度面已在门户），ED-082（统一归档）已核准契约待实施——本条的办公产物跨端下载段依赖 082 落地，深度调研文本产物段可先行离线回归。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 窄屏形态是同一外壳的抽屉式侧栏：紧凑视口下侧栏绝对定位移出屏外，`openMenu` 按钮在主区左上，遮罩点击关闭；展开态下历史分组、托管任务分段同在一侧栏内 | `enterprise/apps/web-portal/src/components/WorkspaceShell.tsx` 的 `useUsableViewport`、`data-mobile-open` 侧栏、`openMenu` 按钮与遮罩段；历史分组与托管任务分段（ED-078 增补） | 193、438 至 460、803 至 819、593 起 |
| 历史面板在窄屏为全宽抽屉（`w-full sm:max-w-xl`），与会话切换共用同一选择回调，选中后回调内收起抽屉 | `enterprise/apps/web-portal/src/components/HistorySessionsPanel.tsx` 的面板容器；外壳的选择回调（ED-078 已补 peek 清除与面板模式复位） | 121；`onSelectSession` |
| 产物面板窄屏为 overlay 形态（全幅对话框、关闭可达），预览与下载共用同一数据面；既有布局测试已覆盖 overlay 与关闭动作 | `enterprise/features/chat/src/components/molecules/DeepResearchFilesPanel.tsx` 的 `usePreviewPanelLayout`、`data-layout` 渲染段；`DeepResearchFilesPanel.layout.test.tsx` 的 overlay 用例 | 526、885 至 900；测试全文 |
| 托管任务只读/实时视图在窄屏与宽屏是同一组件、同一数据：peek 整幅替换主区内容，不依赖桌面在线，切换会话以 key 重挂载防旧转录闪现 | `enterprise/apps/web-portal/src/components/WorkspaceShell.tsx` 的 peek 挂载点；`enterprise/apps/web-portal/src/components/MaSessionPeek.tsx`（ED-078/081 合入面） | 主区条件渲染段；全文 |
| 深度调研下载现状：单文件与 ZIP 均取详情信封文本经展示变换后成 Blob，限文本类；办公二进制产物在门户无字节通道（归 ED-082），窄屏下载结论必须按类分开 | 面板 `fetchArtifactText`/`downloadOneById`/`downloadAllAsZip`（ED-082 计划已考证段）；`04.md` ED-072 行 | 767、786、814 |
| 既有离线回归面完整可复用：外壳模式测试含窄视口抽屉用例，面板布局测试含 overlay 用例，企业根视口专用测试配置固定收录这两份文件（jsdom 环境） | `enterprise/apps/web-portal/src/components/WorkspaceShell.modes.test.tsx`；`enterprise/features/chat/src/components/molecules/DeepResearchFilesPanel.layout.test.tsx`；`enterprise/vitest.portal-viewport.config.mts` 的 include 清单 | 见左列 |
| 单点登录与会话续期面在 073 已有实现（returnTo 与可见期续期），但续期成功不证明飞书免登首跳成立，两条验证必须分开取证 | 复核文件第 4 行；`enterprise/apps/web-portal/src/lib/session-keepalive.ts` 的 `shouldRenewVisibleSession`（ED-073 面，只读引用） | 26 |

结论：本条不是新建移动端，而是把已合入的外壳窄屏、托管视图与产物面板在**手机浏览器等价环境**下逐项钉死，并把真实手机、单点登录、飞书免登三项现场证据单独记账。离线可证的部分（抽屉导航、历史选择收起抽屉、托管分段可达、peek 窄屏、面板 overlay 预览与下载字节）可先行以既有测试工具补齐断言；真实设备与登录方式未验前整条上限 `blocked`，办公产物下载另受 ED-082 落地门槛约束（见第 3 节与第 4 节）。

## 3. In scope / Out of scope

### In scope

- 窄屏导航回归补强（仅测试面）：抽屉打开后普通历史选择收起抽屉并切换会话、托管任务分段在抽屉内可达且点击进入主区 peek、设置面点击托管项切回聊天面板（见 5.1）。
- 产物面板窄屏预览与下载回归补强：overlay 下预览单文件、单下与 ZIP 的 Blob 内容断言（深研文本链口径，深研生产语义冻结，见 5.2）。
- 真实手机浏览器现场协议：会话/历史/托管访问、深研产物预览下载、单点登录、飞书免登四段分别留证（见 5.4），缺条件记 blocked。
- 与 ED-082 的依赖门：办公产物手机下载以 082 归档与下载面落地为前置，落地前只记 blocked 分项（见 5.3）。

### Out of scope

- 原生移动客户端（`mobile/` 目录）的一切形态、构建与上架（075 澄清后另行立项）；专门为手机另建一套页面或数据面。
- 单点登录与飞书免登的实现变更（ED-073 面，只验证不改造；发现缺口停工单列）。
- ED-082 的归档存储与下载协议实现本身（本条消费其已冻结契约）；深研下载语义、展示过滤与截断策略的任何改动。
- 关页/后台推送与完成通知（ED-074）；桌面端与管理员端。
- 主规划第 3.2 节非目标：不预建原生应用、不以模拟器冒充真机、不以键盘会话续期冒充飞书免登成立。

## 4. 契约引用

实现 C-01（交付记录）与 C-02（对齐任务，跨端同次运行），字段原样照抄；真实手机与各登录方式的分项结论只进 C-01 `reason` 分段，不混写：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-072`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。无新开关；回滚同 C-01。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。本条的同一映射指：同账号在电脑网页与手机浏览器打开同一会话与同一产物时，三端引用同一 `session_ref`/`task_ref` 与同一组 `artifact_refs`（含各自下载副本的哈希前缀），办公类未取得字节的条目按 ED-082 口径只记 blocked 分项、不填伪造哈希。
- 既有面原样沿用：窄屏判定以既有可见视口钩子为准（紧凑态数据属性与抽屉开合状态同现行实现）；历史与托管列表、产物列表/详情/下载、登录回跳与续期均消费既有接口与字段，不新增移动专用字段名。本条 `passed` 还须：现场证据位于当前完整提交 SHA 目录（`.rdflow/local/enterprise-delivery/ED-072/<SHA>/`）、含 5.4 机检标记、独立验收人实际核对；离线组件全绿不等于 `passed`，缺真实手机或缺任一登录方式证据时上限 `blocked`。

## 5. 改动清单

### 5.1 窄屏导航与历史/托管访问回归（补测试，代码仅在缺口实证时最小改）

- 位置：`enterprise/apps/web-portal/src/components/WorkspaceShell.modes.test.tsx` 的窄视口既有挂载工具（`viewport-test-utils` 的 `setViewport(390)`）；被测面为 `enterprise/apps/web-portal/src/components/WorkspaceShell.tsx` 的抽屉侧栏、历史分组与托管任务分段。
- 改之前：既有窄屏用例只断言折叠段与抽屉开合本身，未覆盖「抽屉内历史选择后收起并切换」「抽屉内托管分段可达并打开 peek」「设置面点托管项切回聊天面」三条真实路径。
- 改之后：新增三例并与既有用例同文件共存：其一，390px 视口下点 `openMenu` 断言抽屉打开（`data-mobile-open`），点普通历史条目断言切换会话回调被调用、抽屉收起、聊天面可见；其二，抽屉内断言托管分段与刷新入口可见，点击条目断言主区出现 peek、抽屉收起；其三，设置面下点击同一托管条目断言回到聊天面板且 peek 可见（与 ED-078 修复口径一致）。三例均以既有 fetch 桩与托管列表桩驱动，不连真实接口。若任一例在现行实现下失败，先按失败点做最小外壳修复（限第 9 节文件），不以放宽断言结案。

### 5.2 产物面板窄屏预览与下载回归（补测试，深研语义冻结）

- 位置：`enterprise/features/chat/src/components/molecules/DeepResearchFilesPanel.layout.test.tsx`；被测面为面板 overlay 预览与单下/ZIP 路径（`fetchArtifactText`、`downloadOneById`、`downloadAllAsZip`）。
- 改之前：布局测试只覆盖 overlay 布局与关闭/拖拽，无预览内容与下载字节断言。
- 改之后：新增两例（390px 与 1200px 参数化各一遍下载路径）：其一，桩详情返回含展示变换痕迹样本内容，点击条目进入预览后触发单文件下载，拦截 `URL.createObjectURL` 入参 Blob 并断言文本等于现行下载口径的变换后内容（与存储原文逐字相等的样本除外），同时断言 overlay 下预览区与下载入口同时可见可达；其二，触发全部 ZIP 下载，解开 Blob 内 ZIP 后断言条目名与各文本等于逐项单下口径。深研生产与下载语义在两例中均不变更，断言只钉现状不改口径。

### 5.3 办公产物的 ED-082 依赖门（不实施，只定判定）

- 位置：依赖面为 ED-082 的归档摄入/查询/下载契约（其第 4 节已核准）；本条不新增任何办公字节通道代码。
- 改之后：判定口径定死——ED-082 的归档与流式下载面在当前基线合入并通过其离线验收之前，手机网页办公产物只允许记「列表可见性以 ED-078 托管视图为准、字节下载 blocked」；合入后按 ED-082 的三方哈希协议在手机浏览器复验下载（源文件、电脑、手机三方全等才记通过），预览按类以 ED-082 第 5.4 节的逐类裁决为准，未裁决类只记不可预览。本条不以深研面板的文本下载能力推及办公类。

### 5.4 真实手机现场协议（人工证据，与离线回归分开记账）

- 位置：证据目录 `.rdflow/local/enterprise-delivery/ED-072/<当前完整提交SHA>/`（含 `task.json`、`onsite-evidence.md` 与双端截图），不新增仓库文件。
- 改之后：按序执行并逐项留痕，顺序不可交换：先在真实手机浏览器以账号密码登录同一门户，打开工作台抽屉核对会话列表与历史（选一条普通会话进入并发送一轮）、打开托管任务 peek 核对与电脑网页同一会话数据、打开深度调研产物面板完成预览/单下/ZIP 下载（副本留存哈希）；再分别验证单点登录（手机浏览器经身份提供方回跳落点正确、深链会话不丢失）与飞书免登（飞书客户端内打开链接免登直达，两者分开记结论，密码登录与续期证据不得顶替免登结论）；办公产物段在 ED-082 落地前只记 blocked 分项，落地后按其三方哈希协议补验。证据文件正文须逐字包含机检标记 `ED-072`、`手机网页` 与 `terminal_state` 各至少一次；独立验收人实际打开截图与哈希清单核对后方可在 C-01 留分段结论。无真实手机、缺任一登录方式条件或缺截图时对应分项记 `blocked`，离线结果保留但不冒充现场通过。

### 5.5 失败即停工门

- 位置：流程约束，无对应代码文件。
- 改之后：任一离线回归在现行实现下失败、或现场发现窄屏结构性缺口（如选择后抽屉不收起、peek 被设置面遮蔽、面板下载在窄屏不可达）时，立即按缺口落点做最小修复（仅限第 9 节文件）并重跑全套；缺口落在既有契约面外（独立移动页面、新数据接口形态、原生端）时停工修订计划并取得授权，不得以视口参数冒充真机验收通过。

## 6. FR / NFR / AC

- **FR-1**：WHEN 手机浏览器窄视口打开抽屉并选择一条普通历史会话，THEN 会话切换完成且抽屉收起、聊天面可见可输入。
  - AC-1.1：`WorkspaceShell.modes.test.tsx` 的窄屏历史用例在 390px 视口下点击历史条目，断言切换回调入参为该会话 id、抽屉开合标记消失、聊天面挂载。
- **FR-2**：WHEN 在抽屉内点击托管任务条目（设置面同样），THEN 主区进入该任务只读/实时视图、抽屉收起、设置面让位，与电脑宽屏看到同一会话数据。
  - AC-2.1：`WorkspaceShell.modes.test.tsx` 的窄屏托管用例断言两条路径（抽屉内点击、设置面点击）后 peek 可见且设置面不可见；与 ED-078 既有宽屏用例共同复跑全绿。
- **FR-3**：WHEN 在窄视口打开深度调研产物面板预览并下载，THEN 预览与下载入口同时可达，单下与 ZIP 字节等于现行下载口径内容，关闭后回到会话面。
  - AC-3.1：`DeepResearchFilesPanel.layout.test.tsx` 的窄屏下载用例拦截 Blob 断言文本等式、ZIP 条目集与内容一致，overlay 关闭路径保持既有用例全绿。
- **FR-4**：WHEN ED-082 归档与下载面落地后在手机浏览器打开同任务办公产物，THEN 预览按类结论与下载字节三方哈希全等；落地前该分项恒为 blocked 且不出现伪造入口。
  - AC-4.1：以命令 `test -s ".rdflow/local/enterprise-delivery/ED-072/$(git rev-parse HEAD)/task.json" && grep -q '"terminal_state"' ".rdflow/local/enterprise-delivery/ED-072/$(git rev-parse HEAD)/task.json"` 判定对齐记录在位，并由验收人核对其中办公条目在无字节时确无伪造哈希、状态分项标 blocked 后方可在 C-01 分段记录（落地后补验全等再改判）。
- **FR-5**：WHEN 以单点登录从手机浏览器进入门户深链，THEN 回跳落在目标会话且登录态建立；以飞书免登进入时单独验证直达，两者结论分开记录。
  - AC-5.1：现场分项以 `onsite-evidence.md` 中的机检命令 `test -s ".rdflow/local/enterprise-delivery/ED-072/$(git rev-parse HEAD)/onsite-evidence.md" && grep -q "手机网页" ".rdflow/local/enterprise-delivery/ED-072/$(git rev-parse HEAD)/onsite-evidence.md"` 判定证据存在且含手机网页标记，并由验收人实际打开截图逐项核对两条登录路径各自成立（任一缺失即记 blocked）。
- **NFR-1**：形态门：交付面全部落在既有门户组件与测试内，无原生移动工程、无移动专用数据面；以 `git diff --name-only` 核对变更文件全部落在第 9 节允许范围内。
  - AC-NFR1.1：验收时以差异清单断言无 `mobile/`、无新页面路由文件混入，且既有宽屏用例（模式与布局两文件原有用例）保持全绿。
- **NFR-2**：分账门：离线组件证据与真实手机证据分段记账，模拟器视口结果不得标记为真机通过（AC-5.1 的截图核对即此门）。

## 7. 测试命令

运行前准备：离线部分需 `enterprise/` 已装依赖（工作目录 `enterprise/`，企业根视口配置入口）；现场部分另需真实手机浏览器、同一企业账号与深研任务样本，登录凭据只经运维侧提供、不写进仓库或证据明文。

```bash
pnpm exec vitest run --config vitest.portal-viewport.config.mts apps/web-portal/src/components/WorkspaceShell.modes.test.tsx
pnpm exec vitest run --config vitest.portal-viewport.config.mts features/chat/src/components/molecules/DeepResearchFilesPanel.layout.test.tsx
```

现场部分（环境就位后）：按 5.4 顺序在真实手机浏览器执行会话、托管、产物三段操作并各留下载副本哈希；单点登录与飞书免登分开操作分开留证；办公段在 ED-082 落地前只记 blocked 分项。无真实手机或缺任一登录条件时对应分项记 blocked，不进入本命令。

### 7.1 完成判定

- 判定命令：`EVID=".rdflow/local/enterprise-delivery/ED-072/$(git rev-parse HEAD)/onsite-evidence.md" && test -s "$EVID" && grep -q "ED-072" "$EVID" && grep -q "手机网页" "$EVID" && test -s ".rdflow/local/enterprise-delivery/ED-072/$(git rev-parse HEAD)/task.json" && cd enterprise && pnpm exec vitest run --config vitest.portal-viewport.config.mts apps/web-portal/src/components/WorkspaceShell.modes.test.tsx features/chat/src/components/molecules/DeepResearchFilesPanel.layout.test.tsx`
- 说明：本命令在仓库根目录执行，先验当前提交 SHA 目录下的现场证据与对齐记录，再跑离线视口回归。退出码为 0 且独立验收人实际核对真机截图后才可按 C-01 记 `passed`；缺真实手机、缺任一登录路径证据或 ED-082 办公段未落地时上限 `blocked` 并分段记账，离线全绿不等于整项完成。

## 8. 回滚方式

删除本条新增测试用例并回退第 9 节文件中可能发生的最小修复即完成回滚；不涉及任何数据面与既有接口变更。现场证据与 C-01/C-02 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符：

```text
enterprise/apps/web-portal/src/components/WorkspaceShell.modes.test.tsx
enterprise/apps/web-portal/src/components/WorkspaceShell.tsx
enterprise/apps/web-portal/src/components/MaSessionPeek.tsx
enterprise/features/chat/src/components/molecules/DeepResearchFilesPanel.layout.test.tsx
enterprise/features/chat/src/components/molecules/DeepResearchFilesPanel.tsx
```

- 不得碰的文件或函数：原生移动端 `mobile/` 全部、桌面端全部、托管会话三条只读路由与流路由（ED-078/081 已合入面，只读消费）、深研存储与下载语义实现（`fetchArtifactText` 的变换口径与截断现状冻结，只许在真实窄屏缺口实证后做最小可达性修复并单列）、登录与续期实现（ED-073 面，只验证不改造）、ED-082 归档面文件（依赖未落地前不预实现其办公下载面）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

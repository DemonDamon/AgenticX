# ED-082 门户任务产物展示预览与下载

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划基线分支 `integration/enterprise-delivery`，提交 `f4e1037b99d2b07b453dd0e0b9b3520f8f723386`；源码考证于 04 树 `453e79af5`（ED-078/081 已合入），2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。2026-12-15 三审退修：版本落库改为单事务比较追加（暂存行由既有 `put` 生成、绑定只在同事务内以守卫更新完成），生产端逻辑/操作标识明确为待接线项（服务端不冒充现成签发），ED-020 冲突键同步为基础版本加完整基础哈希。本轮双入口分层：原始摄入同字节重发与编辑追加六元组去重分立（编辑指纹按 ED-020 第 4.1 节逐字、绝不含重打包哈希），操作查询三态补齐。2026-12-15 用户新裁决：仅批准在本地编写本条归档版本与编辑操作记录的结构和迁移文件（第 5.2 节结构实施轮），ED-021 分享表等审计与保留规则确定后再做；执行迁移到任何数据库、连库验证与运行时存储层均不在本轮批准内。

**裁决记录（2026-12-15，用户确认）：** 企业门户统一归档**已关联的企业任务产物**，按版本保存并提供下载，个人文件留本机；ED-020 首期在网页编辑 Word 段落，保存为同一产物的新版本，冲突拒绝覆盖。ED-021 分享面已确认口径：固定快照（明确的产物版本）默认仅预览，可单独授权下载，独立只读消费，不改变本人查询。任务终态（执行结果）与本条验收状态（C-01）严格分开，互不冒充。

---

## 1. Goal

已绑定企业任务的办公产物由门户按稳定标识与版本统一归档（每版完整 SHA-256）并由本人下载，网页编辑保存产生绑定基础版本的新版本且冲突不覆盖；无可靠任务绑定的文件不归档。

## 2. 根因与证据

对应主规划 G-03、G-04；口径合并：`../wave0/04-review.md` 第 10 行（082 联验 018、019、072 核真实办公产物）、ED-019 计划对跨端下载端点的预留、2026-12-15 用户裁决（抬头）。ED-081 已合入 04 基线，本条在其后串行。上一版计划有四处不实，本版逐项纠偏并以本节证据为准：任务绑定不能由会话本人匹配冒充、版本写入不能只靠界面校验、单条失败不能用整会话删除补偿、整批 base64 不能无总上限。

真实链路考证（04 树只读，逐段）：

| 段 | 事实与锚点 | 行号 |
| --- | --- | --- |
| 生产 | 办公生成工具仅注册于桌面 Studio（`office_generate`，同型登记于 `STUDIO_TOOLS`/`dispatch_tool_async`，走工作区写根与写前确认）；托管运行时平台工具无办公生成注册 | ED-018；`agenticx/managed/host/platform_tools.py` |
| 稳定任务来源 | 托管运行时的工作项是服务端可核验的任务单元：`ma_work_items` 行含 `id`（ULID）、`tenant_id`、`session_id`（外键会话）、状态与完成时刻；按租户加会话列举工作项的只读仓储已存在 | `enterprise/packages/db-schema/src/schema/ma-sessions.ts` 的 `maWorkItems`；`enterprise/packages/iam-core/src/repos/ma-sessions-read.ts` 的 `listMaWorkItems` |
| 会话归属 | 桌面创建的会话行确落租户与创建人（服务层记录构造 + 存储插入），桌面访问中间件按创建人限定——但这只证明「会话是本人的」，同一会话可含多个工作项/多轮执行，故**不能**证明某本地清单属于其中任何一个任务 | `agenticx/managed/host/service.py` 的 `create_session`；`pg_event_store.py` 插入段；`desktop_access.py` 本人校验段（ED-078 已考证） |
| 事件落盘 | 事件经 `append_events` 落 `ma_session_events` 同仓储（租户加会话加序号），iam-core 读同一逻辑表 | `pg_event_store.py` 的 `append_events`/`list_events`；`ma-sessions.ts` 的 `maSessionEvents` |
| 字节存储既有面 | 附件原件存储：`put`（服务端算 SHA-256 并写 blob 与元数据行，含 24h 孤儿过期标记）→ `bindSession(tenantId, ids, sessionId)` 三参绑定并清除过期 → `getMeta/openStream` 流式读回；已绑定行不被孤儿清理触及 | `enterprise/apps/web-portal/src/lib/attachments/original-store.ts` 的 `put`、`bindSession`、`openStream`、`purgeExpiredOrphans` |
| 删除面危险点 | `deleteBySession(tenantId, sessionId)` 删除的是**该会话全部**已绑定附件行及其 blob（现网仅聊天批量删除在用），拿它做单条归档补偿会误删同会话其它业务文件；原件存储无单条删除导出，本条不新增、不改用此面 | `original-store.ts` 的 `deleteBySession`；调用方 `src/app/api/chat/sessions/batch-delete/route.ts` |
| 方言现状 | 原件存储运行时按部署配置单方言分支（PG 或 MySQL 二选一建店面），非双写；版本表应同构遵守此口径 | `original-store.ts` 的 `createSqlStore`/`createOriginalStore` |
| 桌面本地面 | 任务空间单文件响应对二进制类不回 `content`（只有元数据与 `absolute_path`），该端点只在桌面本机 – 不能冒充跨端通道，也不能成为门户下载的实现依赖 | `agenticx/studio/server.py` 的 `/api/taskspace/file`；`session_manager.py` 的 `read_taskspace_file` |
| 深研展示语义 | 存储内容是助手原始文本，预览/下载经 `parseAssistantContent` 剥离思考与工具标记（HTML 直返）；取消过滤会把内部标记写进下载文件——深研链保持原样，只作回归 | `enterprise/features/chat/src/assistant-content.ts` 的 `parseAssistantContent`（149 起）、`displayContentFromRawAssistantText` |
| 截断现状 | 深研超限静默截断并尾加标记、无标志字段；该标记只是字面后缀，合法正文可天然同名结尾，不得据此断言截断 | `enterprise/apps/web-portal/src/lib/deep-research/artifact-store.ts` 的 `truncateContent` |
| 双言 schema 与迁移现状（04 树 `1efd4567f` 复核） | PG 与 MySQL 两套 schema 目录同构（`src/schema/` 与 `src/mysql-schema/` 各一份、经各自 `index.ts` 逐文件 `export *` 注册）；列与类型约定走 `_shared.ts` 的 `ulid`（varchar 26）与 `auditColumns`；PG 迁移在 `drizzle/`（journal 81 条 idx 0–80、盘上 83 个 SQL 含 2 个已知孤儿），MySQL 在 `drizzle-mysql/`（journal 56 条 idx 0–55、盘上 56 个）；近期迁移（如 `0081_ma_session_resume_attempts`/`0055_…`）为手写 SQL 仅追加 journal、meta 快照停留在 0000–0009 不再新增；静态无库测试已覆盖双言镜像（`schema-parity.test.ts` 硬编码 116 表）与迁移清单（`migration-inventory.test.ts` 硬编码 PG journal 81 条、盘上 83 文件与末十标签） | `enterprise/packages/db-schema/src/schema/_shared.ts`、`schema/index.ts`、`mysql-schema/index.ts`；`drizzle/0081_ma_session_resume_attempts.sql`；`src/__tests__/schema-parity.test.ts`、`migration-inventory.test.ts` |

结论：可靠绑定必须同时钉住三样——**稳定任务标识**（`ma_work_items.id`，服务端可核验其属于该会话与租户）、**与文件名无关的逻辑产物标识**（生产方生成的 ULID，服务端只做唯一性与归属校验）、**单调版本写入**（服务端原子比较后追加，见第 4 节）。三样缺一即不归档：没有工作项的执行（纯本地 Studio 会话、直连聊天轮次）按未绑定处理，个人文件留本机正是此意。

## 3. In scope / Out of scope

### In scope

- 门户归档服务端面：单条摄入路由（逐条独立请求，无整批 base64）、版本元数据存储（复用附件原件 blob 面）、本人列表/版本查询、流式下载、基础版本冲突语义与存储层原子比较追加（见 5.1-5.3）。
- 为 ED-020 落地存储层版本契约（基础版本校验、冲突不覆盖、新版本创建）与为 ED-021 落地固定快照的只读取数面（版本快照定位与本人/被授权预览读取的边界定义见第 4 节，分享授予本身不在本条）。
- 五类预览逐项处置：pdf/image 复用既有能力；docx/xlsx 基于既有依赖给出最小预览面；pptx 待依赖裁决（见 5.4）。
- 同任务三方哈希现场协议（5.5）与深研既有回归（5.6，只跑不改）。

### Out of scope

- 桌面端上传实现本身（跨树跟进项，见第 5 节末职责单列；本条只定义门户接受面契约且不依赖桌面在线）。
- 网页编辑器 UI（ED-020）、分享授予/撤销/审计流程实现（ED-021，仅预留固定快照读取口径）、关页推送。
- 深研文本链任何改造：展示过滤冻结、下载口径不动、截断策略与提示不动（该链在本条仅作回归面）。
- 未经裁决的扩项：迁移执行与连库验证（结构文件已批、执行未批，见第 4 节 D4 修订）、pptx 渲染新依赖或 LibreOffice 部署（D3）、云环境执行的上传来源认定（见职责单列待确认项）、ED-021 分享表（其审计与保留规则待 021 自身裁决）。
- 主规划第 3.2 节非目标：不以文件名、元数据、URL、离线复制或测试替身冒充字节/预览已验；不预建原生应用。

## 4. 契约引用

实现 C-01（交付记录）与 C-02（对齐任务），字段原样照抄；任务终态与验收状态严格分开：前者是执行面状态（工作项/会话状态），后者是本条 C-01 的 `status`，任何文案不得混用。

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-082`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 分段写明归档面、预览面与跨端证据各自结论。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。其中 `task_ref` 须为真实工作项标识的脱敏别名（与摄入时的任务绑定严格对应），`terminal_state` 只填该任务执行终态，验收结论只进 C-01 不进本文件；`artifact_refs` 每项为 `<artifactId>#v<版本>#sha256:<64位小写十六进制>`。
- 已决 D1（归属与存储）：门户统一归档已关联企业任务产物并按版本保存提供下载；字节本体复用附件原件 blob 面（既有 `put/getMeta/openStream`；绑定不走其独立 `bindSession`，改归档事务内守卫更新，不改造其删除面），版本事实存于归档元数据层（落点裁决见 D4）。个人文件永不上传、不扫描。
- 已决 D2（下载协议）：门户同源流式下载，本人限定、桌面在线不作前置；响应头沿附件下载先例（长度、RFC 5987 文件名、`nosniff`，危险 mime 强制附件）。
- 待决策 D3（预览依赖，逐类）：pdf 复用既有查看组件、image 原生展示、docx 复用既有 `mammoth`、xlsx 复用既有 SheetJS（组件面为新写但无新依赖）；pptx 二选一待裁决（引入与桌面同款渲染库，或服务端 LibreOffice 转码，后者含部署面）。未裁决类只允许下载、明示不可预览。
- 结构已批 D4（2026-12-15 用户裁决修订）：批准仅在本地编写归档版本表与编辑操作记录表的 schema 定义与迁移文件（第 5.2 节结构实施轮，PG/MySQL 按部署方言各一份产物、运行时只用其一、非双写）；**执行迁移到任何数据库、连接数据库验证均未批准**，运行时存储层（第 5.1 节）待结构落位后另轮。批准前已决逻辑可用内存实现先行离线测试，不得以内存冒充落地；ED-021 分享表等审计与保留规则待其自身裁决，本轮不建。

归档契约（本条定死，与第 5 节伪代码同源，冲突以本节为准）：

- 三标识分离：**任务标识** `taskRef` = 工作项 ULID（服务端以工作项行核验其 `tenantId`、`sessionId` 与归属一致）；**逻辑产物标识** `logicalArtifactId` = 生产方生成的 ULID，与文件名无关、不从文件名派生，服务端校验其格式与租户内唯一性；**操作标识** `operationId` = 生产方为每次写操作生成的 ULID，每次新写必须新值（编辑保存亦然）。
- 一致性谓词（服务端强制，任一不满足整条拒绝 `40401` 或逐条拒绝，零落库）：会话行存在且租户一致；会话创建者与上传者一致且非空；任务行存在、属同一会话与租户、且上传者为该任务创建人（工作项创建人经会话行核验，不取客户端自填的创建者字段）；终态门：工作项状态须恰为成功终态 `completed`（状态字段直判；完成时刻在失败与停止收尾时同样回填，仅凭时刻非空会误放行失败任务，见第 2 节证据）才允许归档其产物；逻辑产物若已存在，其首次绑定的任务标识须与本次一致（同一逻辑产物不许跨任务续写）。
- 版本与原子性：已有逻辑产物的写入**必须**同时携带 `baseVersion` 与完整 `baseSha256`（64 位小写十六进制），二者须同时等于现行最新版本的版本号与哈希，否则 `40901`（响应带 `currentVersion` 与 `currentSha256`）；缺任一按参数错误拒绝，校验仅认服务端事务内判定，客户端/UI 校验不构成依据。首次建档要求二者皆缺省（`baseVersion` 与 `baseSha256` 均不得显式出现；显式 `baseVersion: 0` 按参数错误拒绝，不与缺省混同，指纹规范串对缺省字段用空串哨兵）。落库走单事务（见第 5 节）：归属谓词通过后先按操作标识预查已成功操作，命中直接返回原结果且不写暂存行；事务外仅以既有 `put` 生成未绑定、带过期标记的暂存行；同一事务/连接内以事务连接重新读取会话行与工作项行复核归属（不复用事务外传入的会话对象），依次做操作仲裁、版本比较、守卫绑定（更新须命中本次暂存行恰一行并清过期）、插入版本行，提交前回读刚写入的版本行作为结果来源（不取插入执行回执），后提交。任一步失败整事务回滚，暂存行退回未绑定待过期状态。唯一约束冲突才算并发仲裁事件并回读收敛；非唯一错误（绑定零行、连接或约束外失败）一律回滚并返回 `50001`，不得误报为并发冲突。
- 幂等与重放：每笔写操作记录 `operationId` 与请求指纹，指纹规范串字段顺序定死为 `operationId|logicalArtifactId|taskRef|baseVersion|baseSha256|newSha256|fileName|mimeType`（文件名字段与服务端按种类派生的类型一并入指纹，改名或改类型即异指纹）。重放查找的次序必须在归属谓词之后：先以当前操作者身份校验会话与任务归属，谓词不通过直接按不存在拒绝（不得借操作标识探得他人结果）；谓词通过后按操作标识+指纹命中记录返回原结果且现行版本不变——含「已升至 v2 后重放当初的 v1 操作」场景，不得按内容哈希再升一版。明确恢复旧内容是新操作：新 `operationId` + 现行 `baseVersion`/`baseSha256` + 内容等于某旧版哈希 → 追加为新的当前版本（可审计的新写，不是对历史的回写）。响应码映射定死：新建成功 `201`、去重命中 `200`、陈旧基版本冲突 `40901`、同操作异指纹的操作冲突 `40902`、参数与完整性错误 `40001`、未绑定与不存在 `40401`、内部与绑定零行错误 `50001`；去重与新建的结果体均取自已落库版本行（`artifactId`/`version`/`sha256`），不取插入执行回执。双入口分层定死（两入口独立方法、独立幂等键、互不顶替）：(a) 原始摄入（桌面/运行时生产方）：字节指纹即上规范串，同一字节同一操作重发才去重，字节变化即新操作、不依赖重打包确定性。(b) 编辑追加（ED-020 网页编辑）：独立存储方法 `appendEditVersion`，其请求指纹按 ED-020 第 4.1 节六元组逐字计算——`artifactId, baseVersion, baseSha256, paragraphIndex, paragraphTextSha256, newText` 六字段（键按字母序的规范 JSON 文本、UTF-8 字节算完整 SHA-256），**绝不含重打包后的输出字节哈希**（客户端只送文本、服务器重打包，六元组无此项），由门户编辑路由计算后传入，存储层不重算段落语义。编辑幂等键为 `(tenantId, artifactId, operationId)`：归属校验后先查已成功编辑操作——同编辑指纹直接返回原创建版本（即使第二次重打包的 ZIP 哈希因条目时间戳等不同而变化，也不可换操作、不可报冲突、不可新增版本）、异编辑指纹整单拒绝 `40902`；未命中才在同一事务内以双基版本仲裁追加并记录操作（被拒绝的操作不写入记录）。
- 操作结果查询（ED-020 消费面）：以（产物，操作）定位返回三态——已创建（结果版本号与该版完整哈希）、未记录（该操作从未成功追加）、不存在或非本人（`40401`，不区分）；查询本身只读且须先过归属谓词（会话与产物归属校验在查记录之前），结果未确认态的收敛只认此查询或追加响应，不以重新读取最新版猜测是否已写入。
- ED-020 §4.1 已同步：原始摄入按租户、会话和操作标识去重；编辑追加按租户、产物和操作标识去重。
- 并发：首次建档并发时唯一约束只许第一个建档者成功，其余以冲突规则收敛（同指纹为幂等去重返回 200、异指纹为操作冲突 40902）；续写并发时以基础版本加基础哈希原子比较保证只有一个成功，失败方收 `40901 + currentVersion + currentSha256`。失败补偿只清本次未引用字节：事务回滚后暂存行保持未绑定（带既有过期标记），不做任何已绑定行的删除；禁止调用整会话删除面做单条补偿。孤儿过期回收的调度现状未实证（第 2 节），本条不承诺自动清理时点，只承诺未绑定行永不被误绑占用。
- 逻辑/操作标识的来源（待接线，不冒充现成）：核实工作项记录与运行时均无逻辑产物标识与操作标识字段，生产端必须在执行记录中新建签发（桌面线在工具完成点生成并随清单上传，云环境来源见跨树待确认）。服务端只校验格式、唯一性与归属一致性，不替生产端编造标识；生产端接线未落地前本条摄入面只能以受控合成样本离线测试，不得宣称真实任务已可归档。
- 大小界：单文件端点、单条上限沿既有环境变量口径（附件保留上限，默认 50MiB），超限整条拒绝；无批次总载荷概念（客户端逐条顺序提交）。
- 本人面与分享面（ED-021 预留）：本人列表/版本/下载以会话归属校验；固定快照 = (`artifactId`, `version`) 二元组，分享读取只允许命中快照对应版本、默认仅预览、下载须另行授权位——授权存储与授予流程归 ED-021，本条路由不接受任何分享令牌参数，跨用户访问本人面恒 `40401`。
- 旧版本保留：已落库版本行与绑定字节按保留策略长期保留，本条不设定永久承诺；保留期与清理策略列入待确认（见第 5 节末），在本条存续期内不做任何自动删除。

## 5. 改动清单

### 5.1 摄入存储层（新增归档存储，复用附件原件面）

- 位置：新文件 `enterprise/apps/web-portal/src/lib/task-artifact-store.ts`；复用的既有面全部在 `enterprise/apps/web-portal/src/lib/attachments/original-store.ts`（`put`、`getMeta`、`openStream` 三项只读借用，绑定更新不走其 `bindSession` 而在归档事务内对附件表做守卫更新），该文件只读不改。
- 改之前：无版本归档层；附件行无逻辑分组与版本概念。
- 改之后：存储层以单条目为事务单位，顺序写死（伪代码即第 4 节契约的唯一实现蓝本，与 §4 不一致处以 §4 为准）：

```ts
async function ingestOne(ctx, session, item) {
  // 1) 绑定谓词（服务端强制，事务外先行、事务内复核）：会话行 + 工作项行同属该会话与租户、
  //    创建者一致、工作项状态恰为成功终态 completed（completed_at 在 failed/stopped 时同样回填，不能替代状态判定）
  const work = await findWorkItem(ctx.tenantId, session.id, item.taskRef);
  if (!work || work.status !== "completed" || session.createdByUserId !== ctx.userId) return reject("unbound_task");
  // 2) 完整性：解码后先算哈希再比对声明值，不一致整条拒绝（此时尚未写 blob）
  const bytes = decodeBase64(item.contentBase64);
  const sha = sha256Hex(bytes);
  if (sha !== item.sha256 || bytes.length !== item.size || bytes.length > MAX_ITEM_BYTES) return reject("integrity");
  // 3) 指纹（规范串含文件名与服务端派生类型；缺省基础字段用空串哨兵，显式 0 不归一化）
  const fingerprint = sha256Hex([item.operationId, item.logicalArtifactId, item.taskRef, item.baseVersion ?? "", item.baseSha256 ?? "", sha, item.fileName, mimeForKind(item.kind)].join("|"));
  // 3b) 重放预查（归属谓词已通过后、put 之前）：命中同指纹直接返回原结果、零暂存行；异指纹即操作冲突 40902
  const prior = await findByOperation(ctx.tenantId, session.id, item.operationId);
  if (prior) return prior.fingerprint === fingerprint
    ? { outcome: "deduplicated", status: 200, artifactId: prior.artifactId, version: prior.version, sha256: prior.sha256 }
    : conflict40902();
  // 4) 暂存：既有 put 只生成未绑定、带过期标记的暂存行——此处不调用 bindSession（其独立更新会先行清过期，破坏失败可回收性）
  const blob = await originalStore.put({ tenantId: ctx.tenantId, userId: ctx.userId, fileName: item.fileName, mimeType: mimeForKind(item.kind), kind: "task-artifact", buffer: bytes });
  // 5) 单事务（同一 DB 连接）：重读会话行与工作项行复核 → 操作再查（并发窗口）→ 双基版本比对 → 守卫绑定 → 插版本行 → 回读版本行
  try {
    const outcome = await db.transaction(async (tx) => {
      const session2 = await findSession(tx, ctx.tenantId, session.id);
      const work2 = await findWorkItem(tx, ctx.tenantId, session.id, item.taskRef);
      if (!session2 || session2.createdByUserId !== ctx.userId || !work2 || work2.status !== "completed") throw UnboundTask.INSTANCE;
      const prior2 = await findByOperation(tx, ctx.tenantId, session.id, item.operationId);
      if (prior2) return prior2.fingerprint === fingerprint ? { kind: "deduplicated", row: prior2 } : throwConflict("operation_conflict");
      const logical = await findLogical(tx, ctx.tenantId, session.id, item.logicalArtifactId);
      if (logical) {
        if (logical.taskRef !== item.taskRef) throw Conflict40901.INSTANCE;
        if (item.baseVersion === undefined || item.baseSha256 === undefined) throw Reject.INSTANCE;
        if (logical.latestVersion !== item.baseVersion || logical.latestSha !== item.baseSha256) throw Conflict40901.INSTANCE;
      } else if (item.baseVersion !== undefined || item.baseSha256 !== undefined) {
        throw RejectFirstBase.INSTANCE; // 首建显式基版本（含显式 0）→ 40001，不与缺省混同
      }
      const bound = await tx.update(chatAttachments)
        .set({ sessionId: session.id, expiresAt: null })
        .where(and(eq(chatAttachments.id, blob.id), eq(chatAttachments.tenantId, ctx.tenantId),
                   eq(chatAttachments.userId, ctx.userId), isNull(chatAttachments.sessionId)));
      if (bound.rowCount !== 1) throw BindZeroRows.INSTANCE; // 非唯一错误：整事务回滚，暂存行退回未绑定
      await tx.insert(taskArtifacts).values({ tenantId: ctx.tenantId, sessionId: session.id, userId: ctx.userId, artifactId: item.logicalArtifactId, version: (logical?.latestVersion ?? 0) + 1, operationId: item.operationId, fingerprint, baseSha256: item.baseSha256 ?? null, taskRef: item.taskRef, fileName: item.fileName, mimeType: mimeForKind(item.kind), byteSize: bytes.length, blobAttachmentId: blob.id, sha256: sha });
      const row = await findVersionRow(tx, ctx.tenantId, item.logicalArtifactId, (logical?.latestVersion ?? 0) + 1);
      return { kind: "created", row };
    });
    return outcome.kind === "created"
      ? { outcome: "created", status: 201, artifactId: outcome.row.artifactId, version: outcome.row.version, sha256: outcome.row.sha256 }
      : { outcome: "deduplicated", status: 200, artifactId: outcome.row.artifactId, version: outcome.row.version, sha256: outcome.row.sha256 };
  } catch (e) {
    // 仅唯一约束冲突回读仲裁（同指纹→deduplicated 200 / 异指纹→40902 / 陈旧基版本→40901）；
    // 绑定零行、谓词复核失败与连接/约束外错误一律回滚并返回 50001，不得误报为并发冲突；
    // 暂存行保持未绑定待既有过期回收（调度待确认，见第 2 节），不调用整会话删除、不触碰已绑定行；
    // 并发败方至多留一行未绑定暂存行（put 已执行不可避免），胜方结果以回读行计。
    return resolveTxOutcome(ctx.tenantId, session.id, item, fingerprint, e);
  }
}

// 编辑追加（ED-020 消费面）：不重打包、不算段落语义；requestFingerprint 为六元组指纹（见 §4），
// 由门户编辑路由在重打包之前先以 queryEditOperation 命中返回，本方法只负责事务内再仲裁与落盘。
async function appendEditVersion(ctx, session, edit) {
  // edit: { artifactId, baseVersion, baseSha256, operationId, requestFingerprint, bytes, fileName }
  const mimeType = mimeForKind("docx");
  const blob = await originalStore.put({ tenantId: ctx.tenantId, userId: ctx.userId, fileName: edit.fileName, mimeType, kind: "task-artifact", buffer: edit.bytes });
  try {
    const outcome = await db.transaction(async (tx) => {
      const session2 = await findSession(tx, ctx.tenantId, session.id);
      const art = await findArtifactHead(tx, ctx.tenantId, session.id, edit.artifactId);
      if (!session2 || session2.createdByUserId !== ctx.userId || !art) throw UnboundArtifact.INSTANCE;
      const prior = await findEditOperation(tx, ctx.tenantId, edit.artifactId, edit.operationId);
      if (prior) return prior.requestFingerprint === edit.requestFingerprint
        ? { kind: "deduplicated", version: prior.resultVersion, sha256: prior.resultSha256 }
        : throwConflict("operation_conflict"); // 40902
      if (art.latestVersion !== edit.baseVersion || art.latestSha !== edit.baseSha256) throw Conflict40901.INSTANCE;
      const bound = await tx.update(chatAttachments)
        .set({ sessionId: session.id, expiresAt: null })
        .where(and(eq(chatAttachments.id, blob.id), eq(chatAttachments.tenantId, ctx.tenantId),
                   eq(chatAttachments.userId, ctx.userId), isNull(chatAttachments.sessionId)));
      if (bound.rowCount !== 1) throw BindZeroRows.INSTANCE;
      const sha = sha256Hex(edit.bytes);
      await tx.insert(taskArtifacts).values({ tenantId: ctx.tenantId, sessionId: session2.id, userId: ctx.userId, fileName: edit.fileName, mimeType, artifactId: edit.artifactId, version: art.latestVersion + 1, operationId: null, editOperationId: edit.operationId, editFingerprint: edit.requestFingerprint, baseSha256: edit.baseSha256, taskRef: art.taskRef, blobAttachmentId: blob.id, sha256: sha, byteSize: edit.bytes.length });
      await tx.insert(taskArtifactOperations).values({ tenantId: ctx.tenantId, sessionId: session2.id, userId: ctx.userId, artifactId: edit.artifactId, operationId: edit.operationId, requestFingerprint: edit.requestFingerprint, resultVersion: art.latestVersion + 1, resultSha256: sha });
      const row = await findVersionRow(tx, ctx.tenantId, edit.artifactId, art.latestVersion + 1);
      return { kind: "created", row };
    });
    return outcome.kind === "created"
      ? { outcome: "created", status: 201, artifactId: edit.artifactId, version: outcome.row.version, sha256: outcome.row.sha256 }
      : { outcome: "deduplicated", status: 200, artifactId: edit.artifactId, version: outcome.version, sha256: outcome.sha256 };
  } catch (e) {
    return resolveEditTxOutcome(ctx.tenantId, session.id, edit, e); // 唯一冲突回读仲裁；绑定零行/非唯一 → 50001
  }
}
```

要点同 §4：重放命中在 `put` 之前返回（零暂存行）是主路径；事务内复查只兜底并发窗口（败方至多一暂存行）。绑定只在第 5 步事务内的守卫更新完成（命中恰一行并清过期），事务外 `put` 只产生带过期标记的暂存行且不调用 `bindSession`——其独立更新无「仍未绑定」守卫与行数核验，先行调用会使后续失败的暂存行永久脱离过期回收。成功与去重的结果版本和哈希一律取自回读的版本行，不取插入执行回执（各方言回执形状不一致）。生产端的逻辑标识、任务标识与操作标识均无现成签发点（工作项记录已核实无此二字段），须由桌面/运行时线在执行记录中新建接线后随清单上传；接线未落地前本面只能以合成样本离线测试。

### 5.2 版本表结构（结构与迁移文件已批本地编写；执行迁移未批）

本节为下一轮结构实施的唯一蓝本（04 树 `1efd4567f` 惯例逐项核实于第 2 节新增行）：只写 schema 定义与迁移 SQL 文件，不写运行时存储代码、不连数据库、不执行迁移。

- 位置：PG 定义 `enterprise/packages/db-schema/src/schema/task-artifacts.ts`、MySQL 对应 `enterprise/packages/db-schema/src/mysql-schema/task-artifacts.ts`，两文件各在同目录 `index.ts` 末尾追加一行 `export * from "./task-artifacts";` 注册（与既有逐文件导出先例一致）；迁移 PG `enterprise/packages/db-schema/drizzle/0082_task_artifact_versions.sql`、MySQL `enterprise/packages/db-schema/drizzle-mysql/0056_task_artifact_versions.sql`；两份 `meta/_journal.json` 各追加一条（PG idx 81、MySQL idx 56，tag 与文件名同名去扩展），不新增快照文件（盘上快照停留在 0000–0009、近期 `0081`/`0055` 先例均为手写 SQL 只追加 journal；禁用 `db:generate` 产生与仓库现状不一致的快照，手写 SQL 须与 drizzle schema 逐字对应并由静态测试锁定）。
- 列约定（两方言同构，类型经 parity 归一化比对）：标识列走 `_shared.ts` 的 `ulid`（varchar 26）；时间列走 `auditColumns`；哈希列为 `varchar(64)`；`version`/`result_version` 为 integer 非空；`byte_size` 为 bigint 非空；`file_name` 为 `text` 非空、`mime_type` 为 `varchar(128)` 非空（与既有双言 `chat-attachments.ts` 的同名字段类型逐字对齐）；可空列仅 `task_artifacts` 的五列——`base_sha256` 与入口四列 `operation_id`/`fingerprint`/`edit_operation_id`/`edit_fingerprint`（首建行 `base_sha256` 亦为空属预期，其余业务列一律非空；`task_artifact_operations` 全列非空）。外键逐表定死：`task_artifacts.session_id → ma_sessions.id`、`task_artifacts.blob_attachment_id → enterprise_chat_attachments.id`；`task_artifact_operations.session_id → ma_sessions.id`（操作表无 blob 外键）；三条外键均 `onDelete: "restrict"`（已落库版本不随父行删除消失，与第 8 节保留口径一致）。
- 表 `task_artifacts`（版本行）全列：`id`（版本行 ULID，主键）、`tenant_id`（ULID 非空）、`session_id`（ULID 非空）、`user_id`（ULID 非空，所有者）、`artifact_id`（ULID 非空，逻辑产物标识）、`version`（integer 非空，自 1 递增）、`task_ref`（ULID 非空，工作项标识）、`file_name`（text 非空）、`mime_type`（varchar 128 非空）、`byte_size`（bigint 非空）、`sha256`（varchar 64 非空，本版完整哈希）、`blob_attachment_id`（ULID 非空）、`base_sha256`（varchar 64，可空）、入口分流四列：`operation_id`（ULID，可空）、`fingerprint`（varchar 64，可空）、`edit_operation_id`（ULID，可空）、`edit_fingerprint`（varchar 64，可空）、`created_at`/`updated_at`（auditColumns）、`created_at` 索引 `(tenant_id, session_id, created_at)` 命名 `task_artifacts_tenant_session_created_idx`（与本表三条唯一键共同构成索引面，不另加普通索引；两表唯一键合计四条，见下条与操作表条）。
- 空值策略（双入口逐行定死，与第 5.1 节两条插入路径同源，实施静态测试按此断言）：首建摄入行——`base_sha256` 空、`operation_id`/`fingerprint` 非空、`edit_operation_id`/`edit_fingerprint` 空；续写摄入行——`base_sha256` 非空为基版本哈希、摄入两列非空、编辑两列空；编辑追加行——`operation_id`/`fingerprint` 空、`edit_operation_id`/`edit_fingerprint` 非空、`base_sha256` 非空为编辑基版本哈希。两入口靠列组互斥区分、互不冒充，存储层写入路径是空值策略的唯一执行者（不加跨方言不一致的 CHECK 约束）。
- 唯一键（与第 4 节作用域逐字对应，稳定作用域为租户加会话加逻辑产物；两表合计 4 条，版本表 3 条加操作表 1 条，列序即下述顺序、静态测试按序断言）：版本行三键——`(tenant_id, session_id, operation_id)`（摄入幂等，编辑行该列为 NULL 不冲突）、`(tenant_id, session_id, artifact_id, version)`（版本单调占用）、`(tenant_id, artifact_id, edit_operation_id)`（编辑幂等键，与第 4 节编辑幂等键 `(tenantId, artifactId, operationId)` 同形；编辑行该列非空、摄入行为 NULL）。注意 MySQL 与 PG 唯一索引均允许多行 NULL 并存，空值策略与唯一键不打架。逻辑产物首次绑定兜底不变：以先成功版本行任务归属为准（存储层回读判定，见 5.1），唯一键只保证版本与操作不重复、不替代归属谓词。
- 表 `task_artifact_operations`（编辑操作记录，仅编辑路径写、摄入路径不写此表，其幂等事实在版本行摄入两列）：`id`（ULID 主键）、`tenant_id`/`session_id`/`user_id`（非空，作用域与第 5.1 节编辑插入字段对齐）、`artifact_id`（ULID 非空）、`operation_id`（ULID 非空）、`request_fingerprint`（varchar 64 非空，ED-020 六元组指纹）、`result_version`（integer 非空）、`result_sha256`（varchar 64 非空）、`created_at`/`updated_at`（auditColumns）；唯一键 `(tenant_id, artifact_id, operation_id)`，与第 4 节编辑幂等键逐字一致；索引仅唯一键自带，不另加。
- 计数同步（结构轮必带，否则静态测试红）：`src/__tests__/schema-parity.test.ts` 的 116 表断言改为 118（新增两表）；同文件 MySQL 迁移清单（`contains the baseline plus incremental migrations` 用例，约 224 行的期望文件列表）追加 `0056_task_artifact_versions.sql`、`tracks MySQL migrations…` 用例的 journal 期望追加 `expect.objectContaining({ idx: 56, tag: "0056_task_artifact_versions" })`（约 297 行）；`migration-inventory.test.ts` 的 PG journal 条数 81→82、盘上 SQL 数 83→84、末十标签列表同步滚动追加 `0082_task_artifact_versions`；MySQL journal 条数本身无计数断言先例，仅追加条目（盘上 56→57）。
- 迁移 SQL 写法：PG 用双引号标识符与 `CREATE TABLE IF NOT EXISTS` 逐表建（两表+四唯一键+一索引一次性建齐，不做 ALTER 增量）；MySQL 用反引号同构，且多语句必须以 `-->` statement-breakpoint 分隔（parity 既有用例对 0020 号之后 MySQL 文件强制此约定，新文件 0056 命中该检查）。两份 SQL 的表、列名、列类型与长度、可空性、键、索引、外键必须与各自 drizzle schema 逐表逐列对应，结构静态测试（下一轮新增 `task-artifacts-schema.test.ts`，见 FR-9）以字段级断言锁定，不以文件存在冒充结构正确；静态门只证明结构形状与可空性，不证明双入口运行时互斥（无 CHECK、唯一键靠 NULL 并存语义），互斥由存储层写入路径在 AC-8.x 运行时用例证明。

### 5.3 摄入与本人查询/下载路由（新增）

- 位置：`enterprise/apps/web-portal/src/app/api/ma-sessions/[sessionId]/artifacts/route.ts`（`GET` 列表 + `POST` 单条摄入）、`.../artifacts/[artifactId]/route.ts`（版本列表 `GET`）、`.../artifacts/[artifactId]/download/route.ts`（流式下载 `GET`）；共用身份守卫 `enterprise/apps/web-portal/src/lib/ma-archive-auth.ts`（新增）：依次接受门户 Cookie 会话或桌面 PAT（复用 `resolveDesktopIdentity`），归一化 `{tenantId, userId}`，任一为空返回 `40101`。
- 改之前：托管会话面只有列表/详情/事件三只读路由（ED-078 已合入），无产物面。
- 改之后：四面顺序与拒绝口径定死：摄入先验身份非空→会话绑定谓词（不满足整请求 `40401` 零落库）→逐条完整性/幂等/冲突判定（5.1，`created` 返回 201、`deduplicated` 返回 200，冲突类按第 4 节码映射）→逐条结果数组；列表与版本面恒本人限定；下载面在输出字节前以行内哈希复核（不一致 `50001` 且零字节输出），版本参数非法 `40001`、未知产物 `40401`，响应头沿附件先例。ED-020 的编辑保存走独立的编辑追加面（不走摄入 HTTP）：门户编辑路由在重打包之前先以操作查询面（下条）命中已成功编辑操作，同指纹直接回原结果（不重打包、不换操作、不报冲突），未命中才改字节并调用存储层 `appendEditVersion`，其 `baseVersion` 与完整 `baseSha256` 均必填且由服务端在事务内双比对，界面校验不构成依据；ED-021 的快照读取以 (`artifactId`,`version`) 为定位键，本条只保证该二元组可被稳定引用，不实现授权面。
- 操作结果查询面：`GET …/artifacts/[artifactId]/route.ts` 带 `operationId` 时先核归属，再以 `(tenantId, artifactId, operationId)` 查编辑操作记录。断网后查询只需产物和操作标识，返回已创建版本与哈希、未记录或 `40401`，不要求浏览器生成指纹。不带 `operationId` 时仍为版本列表面。编辑保存路由在重打包前调用同一 `queryEditOperation`，额外传入服务端按六元组计算的指纹，已记录操作指纹不同返回 `40902`，相同则直接回原结果。事务内仍须再次仲裁。

### 5.4 五类预览逐项处置（独立判分）

- 位置：消费面 `enterprise/apps/web-portal/src/components/MaSessionPeek.tsx` 的产物区（ED-078 文件，本条修改）；服务端预览派生如需新增则另行列文件并受 D3 门槛约束。
- 改之后：逐类定死展示口径，预览结论永远与下载结论分开记录：
  - `pdf`：复用既有 PDF 查看能力（`pdfjs-dist` 已在门户依赖内）——可交付预览，验收以提取文本含清单 `marker` 为准。
  - `image`：原生图片在本人下载流基础上展示——可交付，验收以像素非空且尺寸与源一致为准。
  - `docx`：依赖面已有 `mammoth`（门户既有依赖），预览组件为新写面；富格式 HTML 须经净化后才渲染，净化方案随实施计划单列——未定前只做纯文本段落预览（服务端既有解析路径），富预览记待确认。
  - `xlsx`：依赖面已有 SheetJS，矩阵渲染组件为新写面；只展示存储值不重算公式——组件落地与否按实施计划确认，不默认打包进归档首版。
  - `pptx`：门户无渲染依赖——引入 `@aiden0z/pptx-renderer` 或服务端 LibreOffice 转码二选一待裁决（D3），裁决前只允许下载并明示不可预览，禁止以文件存在冒充可预览。
- 深研文本预览保持其既有展示变换原样（不在本节范围）。

### 5.5 测试（新增三文件，离线合成样本）

- 位置：`enterprise/apps/web-portal/src/lib/__tests__/task-artifact-store.test.ts`、`enterprise/apps/web-portal/src/app/api/ma-sessions/__tests__/artifacts-routes.test.ts`，预览面交互沿用其既有组件测试文件补断言（如 peek 文件在允许范围内）。
- 改之后：存储层以内存版附件存储 + 内存版本索引（与 5.2 同语义的测试实现，唯一约束行为等价模拟）覆盖：首建与稳定标识、步骤次序（v1 A→v2 B 后重放操作一返回原结果且现行仍 v2）、显式恢复（新操作以旧哈希加现行基版本追加为新版本）、已有产物缺基版本拒绝、基版本陈旧冲突、并发首建双写只有一个成功且败方按指纹收敛（胜负由唯一约束模拟器保证）、单条超限拒绝、单条失败不影响同会话既有附件行（补偿不经整会话删除）、异事务逻辑标识借用拒绝。路由层复用 ED-078 的 mock 身份范式增：绑定谓词四分支（会话不存在/非本人/任务不属本会话/任务未终结）的零落库断言、下载头与字节全等、哈希复核失败零字节输出。另增事务语义四组断言：工作项为失败/停止终态（时刻已回填）时整条拒绝；暂存行预置为已绑定他会话时守卫绑定命中零行触发整事务回滚（无版本行、暂存行绑定不变、结果为 50001 而非冲突码）；以他人身份重放已记录操作标识时谓词先行拒绝不回原结果、同操作标识改文件名或类型时指纹不符收口为冲突 40902；注入非唯一错误（模拟版本行插入连接失败）断言回滚后无新版本行且暂存行恢复未绑定。编辑追加组（存储层）：以同六元组指纹两次追加但第二次重打包字节不同（条目时间戳差异），断言第二次为去重返回首版结果且版本总数仍为一、结果哈希等于首版落盘哈希；同操作改文本致指纹变化断言 40902 且无新增行；陈旧基版本断言 40901 且操作查询为未记录（拒绝不落操作记录）。全部样本为合成字节（构造最小合法文件头+哨兵内容并自算哈希），不取真实任务文件冒充。

### 5.6 现场协议与深研回归

- 现场（环境就位后）：以 ED-018 同任务清单锁定五类源文件（源哈希以清单+落盘复算为准），任务终态后由生产方按清单逐条上传（桌面线）→ 门户列表/版本核对 → 电脑与手机网页各下载指定版本并复算哈希与清单三方对齐；预览按 5.4 逐类另验并与下载分开判分；深研文本链只复跑既有回归（存储往返、面板布局）确认零回归。证据目录 `.rdflow/local/enterprise-delivery/ED-082/<SHA>/`，`task.json` 的 `artifact_refs` 只填实际取得字节的条目，`terminal_state` 只记任务执行终态。
- 深研回归：既有深研与面板测试原样复跑（见第 7 节），其展示过滤、下载变换与截断现状保持不动；回归失败若非本条引入，分账记录不扩大范围。

跨树写入职责与待确认项（单列）：

- 门户线（本条服务端面）：归档存储层、摄入/查询/下载路由、预览已裁决类。
- 桌面线（跟进项）：托管会话任务终态后按显式清单逐条上传（必须携带真实工作项标识、逻辑产物标识与独立操作标识；纯本地会话不触发）。桌面线未落地前，现场段的门户字节只能经受控测试摄入取得，桌面真实上传链单项记 blocked。
- 云环境执行：谁负责其产物上传（运行时侧或桌面 worker）待确认；确认前云任务产物不宣称已归档。
- 待确认清单：保留期与容量口径（是否与附件共用上限）、D3 中 pptx 路线与 docx 富预览净化、D4 迁移批准、工作项是否覆盖全部企业执行路径（直连轮次无工作项时是否允许以事件锚点替代任务绑定，见第 4 节谓词的严格口径）。

## 6. FR / NFR / AC

- **FR-1**：WHEN 上传者提交带真实工作项标识与自签逻辑标识的清单条目且会话归属谓词全部成立，THEN 门户为该逻辑产物签发/解析稳定 `artifactId` 并落版本 1 与完整 SHA-256；谓词任一项不成立（会话不存在、非本人、工作项不属本会话或未终结）整条拒绝且零落库。
  - AC-1.1：`enterprise/apps/web-portal/src/lib/__tests__/task-artifact-store.test.ts` 的绑定用例以合成清单覆盖四种失败分支，断言零版本行且原件存储中无新增 blob 行；终态门用例以同属本会话但状态为失败/停止且完成时刻非空的工作项摄入，断言同样整条拒绝（只认 `completed` 状态值）；成功分支断言版本 1 与行内哈希等于服务端复算值。
- **FR-2**：WHEN 同一写操作被原样重放（含其后已追加新版本），THEN 返回原操作结果且现行版本与字节不变；以新操作显式恢复旧内容时才在现行版本后追加新版本。
  - AC-2.1：`task-artifact-store.test.ts` 的次序用例执行 v1(A)→v2(B) 后重放操作一，断言返回版本仍为 1 的结果、现行仍为 2；再以新操作（基版本 2 与其完整哈希、内容 A）断言追加 v3 且哈希等于 A。
  - AC-2.2：`task-artifact-store.test.ts` 的重放守卫用例以另一操作者身份重放已记录操作标识，断言先被归属谓词拒绝（40401、不回原结果）；再以原操作者改文件名或改类型后重放同操作标识，断言指纹不符收口为操作冲突 40902 且现行版本不变。
  - AC-2.3：`task-artifact-store.test.ts` 的预查用例在摄入成功后以原操作原样重放，断言原件存储 `put` 调用次数不增加（预查命中零暂存行）、结果为 `deduplicated` 且版本与哈希等于原记录行；以显式 `baseVersion: 0` 对已存在产物摄入，断言按参数错误拒绝且无新增行。
- **FR-3**：WHEN 两笔写并发基于同一现行版本（如首建或续写），THEN 只有一个成功追加，另一笔按指纹与基版本分路收敛：同指纹去重返回胜方结果、异指纹操作冲突 `40902`、陈旧基版本 `40901`（带现行版本与哈希）且均无新增行，败方 blob 行保持未绑定待过期回收且不影响会话内其它附件。
  - AC-3.1：`task-artifact-store.test.ts` 的并发用例以双写模拟唯一约束胜负，断言恰一 `created`(201)，另一笔按指纹分路：同指纹收 `deduplicated`(200) 且版本与哈希等于胜方回读行、异指纹收 `40902`、陈旧基版本收 `40901` 并带现行版本与哈希；存储中败方 blob 行无绑定且同会话既有附件行数不变（断言删除面未被调用）。
  - AC-3.2：`task-artifact-store.test.ts` 的回滚用例分两路断言：暂存行预置为已绑定他会话时守卫更新命中零行，整事务回滚后无新版本行、暂存行绑定与过期标记不变、结果为 50001 而非冲突码；注入非唯一插入错误时同样断言回滚后现行版本不变且暂存行恢复未绑定待过期状态。
  - AC-3.3：`task-artifact-store.test.ts` 的回执用例令插入执行返回与回读行不一致的伪造回执，断言成功结果的版本与哈希等于事务内回读行而非回执值。
  - AC-3.2：`task-artifact-store.test.ts` 的回滚用例分两路断言：暂存行预置为已绑定他会话时守卫更新命中零行，整事务回滚后无新版本行、暂存行绑定与过期标记不变、结果为 50001 而非冲突码；注入非唯一插入错误时同样断言回滚后现行版本不变且暂存行恢复未绑定待过期状态。
- **FR-4**：WHEN 已有逻辑产物缺少 `baseVersion` 或完整 `baseSha256` 摄入，THEN 服务端拒绝整条（不是仅界面提示）；二者任一与现行版本不符同样拒绝覆盖。
  - AC-4.1：`enterprise/apps/web-portal/src/app/api/ma-sessions/__tests__/artifacts-routes.test.ts` 的基版本用例分别以缺失与陈旧基版本请求，断言状态分别为 40001 与 40901（含 `currentVersion`）且版本查询无新增。
- **FR-5**：WHEN 本人查询列表与各版本，THEN 只见本人已归档逻辑产物（稳定标识、逐版完整哈希与大小），无字节本体与存储内部键；跨用户与未绑定会话恒 40401。
  - AC-5.1：同路由测试的查询用例断言响应键白名单、跨用户 40401、同会话多任务条目按各自 `taskRef` 独立成行（断言任务隔离：异任务误绑被拒见 AC-1.1）。
- **FR-6**：WHEN 本人下载指定版本或缺省最新版，THEN 流式返回该版字节且复算哈希与行内 SHA-256 全等，响应头完整；哈希复核不符时零字节输出并返回 50001。
  - AC-6.1：`artifacts-routes.test.ts` 的下载用例以合成字节走双版本下载，逐版断言字节全等与头字段，另以被篡改的存储行断言 50001 且输出为空。
- **FR-7**：WHEN 按类打开预览，THEN pdf/image/docx/xlsx（各自裁决范围内）渲染结果含清单标记、pptx 未裁决时明示不可预览；预览结论与下载结论分别记录。
  - AC-7.1：以 `pnpm --filter @agenticx/app-web-portal exec vitest run src/app/api/ma-sessions/__tests__/artifacts-routes.test.ts` 的预览分项断言为离线门（pptx 未裁决时断言明示不可预览且下载入口可用），现场分项以渲染结果含标记逐类判定（pdf 文本、xlsx 单元格、image 尺寸、docx 段落），两面结论分开记录。
- **FR-8**：WHEN ED-020 以同一操作与同一六元组编辑指纹请求追加（含结果未确认后的查询确认与重发），THEN 存储层返回首次创建的版本与哈希且不新增版本，即使重打包字节哈希不同；同操作异指纹返回 40902，陈旧基版本返回 40901 且不记录该操作。
  - AC-8.1：`task-artifact-store.test.ts` 以已归档 v1 为基版，用同一操作、同六元组指纹、不同打包字节（ZIP 条目时间戳差异）并发调用 `appendEditVersion` 两次，断言一次 201、一次 200，均返回胜方 v2 及其哈希，仅新增一个版本且 v1 不变。
  - AC-8.2：`artifacts-routes.test.ts` 仅传产物和操作标识查询，分别断言已创建版本、未记录、非本人 `40401`。编辑保存路由重放同一请求返回原版，改文本复用原操作返回 `40902`，两者均不重新打包、不调用 `put`。
- **NFR-1**：无猜测绑定门：文件名、路径、会话本人匹配均不单独构成归属；无工作项匹配的清单整条不归档（AC-1.1 的未绑定分支即此门）。
- **NFR-2**：单条边界门：超单条上限的摄入整条拒绝且无版本行；无整批载荷面（单条端点），不存在整批 base64 累积风险。
  - AC-NFR2.1：存储层用例以超上限合成条目断言拒绝码与零行落库，且同批其余条目经各自独立请求仍可成功（单条独立语义）。
- **NFR-3**：裁决门：D3 未裁决类不落地渲染实现、D4 未批准不建表；以 `git diff --name-only` 核对无越界文件与无依赖清单变更（pptx 段以 AC-7.1 的不可预览断言佐证）。
- **NFR-4**：保留门：已落库版本在本条范围内不被任何删除面触及（单条补偿只弃未绑定 blob、不调用整会话删除）；保留期数值待确认前不设自动清理（见第 4 节）。
- **FR-9 结构静态门（本轮批准范围）**：WHEN 结构实施轮落位两方言 schema、迁移 SQL 与 journal，THEN 无库静态测试可独立证明双言同构、列与唯一键完整、双入口空值策略落地、计数断言已同步，且全程不连接任何数据库。
  - AC-9.1：`enterprise/packages/db-schema/src/__tests__/task-artifacts-schema.test.ts::task artifact tables mirror entry columns and uniques`（结构轮新建）：以 schema-parity 同款内省方式逐言逐列断言——列名集合、每列逻辑类型与长度（`file_name` text、`mime_type` varchar 128、哈希列 varchar 64、标识列 varchar 26、`byte_size` bigint）、可空性精确到列（`task_artifacts` 可空集恰为 `base_sha256` 与入口四列五列，其余全列非空；`task_artifact_operations` 全列非空）、四条唯一键的列序（版本表 `(tenant_id, session_id, operation_id)`、`(tenant_id, session_id, artifact_id, version)`、`(tenant_id, artifact_id, edit_operation_id)` 与操作表 `(tenant_id, artifact_id, operation_id)`）、三条外键的目标表与 `restrict` 语义、索引 `(tenant_id, session_id, created_at)` 的列序与命名。明确静态门边界：本用例只证明 schema 形状与可空性，不证明双入口运行时互斥（互斥由 AC-8.x 运行时写路径用例证明，结构层无号称）。
  - AC-9.2：`enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts` 与 `migration-inventory.test.ts` 的既有断言在四处同步后全绿——118 表计数、MySQL 期望文件列表追加 `0056_task_artifact_versions.sql`（约 224 行）、MySQL journal 期望追加 idx 56 与 tag `0056_task_artifact_versions`（约 297 行）、PG journal 82 条与末十标签含 `0082_task_artifact_versions` 且盘上 84 文件、孤儿集不变；并以 `task-artifacts-schema.test.ts` 逐表断言两份迁移 SQL 与各自 schema 逐列一致（列名、类型长度、可空性、四条唯一键列序、外键目标、索引列序），MySQL 文件的 statement-breakpoint 分隔同时由 parity 既有用例（≥0020 号检查）自动覆盖（不跑迁移执行）。

## 7. 测试命令

运行前准备：离线部分需 `enterprise/` 已装依赖（`pnpm install`，工作目录 `enterprise/`）；D4 迁移批准后测试库由操作者在准备步骤建表，测试自身不跑迁移，内存实现路径不依赖真库。现场部分另需 ED-017 passed 证据、ED-018 同任务清单与源文件、桌面与门户双端登录态，连接值只放环境变量不写进仓库。

```bash
pnpm --filter @agenticx/db-schema exec vitest run src/__tests__/task-artifacts-schema.test.ts src/__tests__/schema-parity.test.ts src/__tests__/migration-inventory.test.ts
pnpm --filter @agenticx/db-schema typecheck
pnpm --filter @agenticx/app-web-portal exec vitest run src/lib/__tests__/task-artifact-store.test.ts src/app/api/ma-sessions/__tests__/artifacts-routes.test.ts
pnpm --filter @agenticx/app-web-portal exec vitest run src/lib/deep-research/artifact-store.test.ts
pnpm exec vitest run --config vitest.portal-viewport.config.mts apps/web-portal/src/components/WorkspaceShell.modes.test.tsx
```

跨端字节协议（环境就位后）：任务终态后生产方逐条上传清单（桌面线），桌面副本、电脑网页下载、手机网页下载三方以 `shasum -a 256` 复算并与清单及版本行哈希逐项比对；预览按 5.4 逐类另验，均写入本地证据目录，缺任一类通道即按分项记 blocked。

### 7.1 完成判定

- 判定命令：`EVID=".rdflow/local/enterprise-delivery/ED-082/$(git rev-parse HEAD)/onsite-evidence.md" && test -s "$EVID" && grep -q "ED-082" "$EVID" && test -s ".rdflow/local/enterprise-delivery/ED-082/$(git rev-parse HEAD)/task.json" && cd enterprise && pnpm --filter @agenticx/app-web-portal exec vitest run src/lib/__tests__/task-artifact-store.test.ts src/app/api/ma-sessions/__tests__/artifacts-routes.test.ts`
- 说明：本命令在仓库根目录执行。退出码为 0 只证明现场证据在位与离线面成立；整条 `passed` 还须桌面真实上传链落地、三方哈希全等、D3 待裁决项有结论且独立验收人实际核对，任务终态与验收状态分开记录（见第 4 节），任一门槛未达即按 C-01 分段记 `blocked`。结构实施轮（下一轮按用户批准执行）单独验收：仅跑上节 db-schema 三测试加 typecheck 全绿即证明结构面成立，不连库、不执行迁移，该轮结论不替代整条 passed。

## 8. 回滚方式

删除本计划新增的路由、存储层与测试文件并回退 peek 产物区改动即完成回滚；已落库的版本行与字节按保留原则不删（回滚后只读面随代码下线，重新上线可续读）。结构轮文件（schema、迁移 SQL、journal 条目与计数测试更新）回滚即删除对应文件并同步还原两份 journal、两个 index 导出与两份计数断言；迁移若在后续轮次另获批准并执行，保留表结构不做降级删除。现场证据与 C-01/C-02 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符：

```text
enterprise/apps/web-portal/src/lib/task-artifact-store.ts
enterprise/apps/web-portal/src/lib/ma-archive-auth.ts
enterprise/apps/web-portal/src/app/api/ma-sessions/[sessionId]/artifacts/route.ts
enterprise/apps/web-portal/src/app/api/ma-sessions/[sessionId]/artifacts/[artifactId]/route.ts
enterprise/apps/web-portal/src/app/api/ma-sessions/[sessionId]/artifacts/[artifactId]/download/route.ts
enterprise/apps/web-portal/src/lib/__tests__/task-artifact-store.test.ts
enterprise/apps/web-portal/src/app/api/ma-sessions/__tests__/artifacts-routes.test.ts
enterprise/apps/web-portal/src/components/MaSessionPeek.tsx
enterprise/packages/db-schema/src/schema/task-artifacts.ts
enterprise/packages/db-schema/src/mysql-schema/task-artifacts.ts
enterprise/packages/db-schema/src/schema/index.ts
enterprise/packages/db-schema/src/mysql-schema/index.ts
enterprise/packages/db-schema/drizzle/0082_task_artifact_versions.sql
enterprise/packages/db-schema/drizzle/meta/_journal.json
enterprise/packages/db-schema/drizzle-mysql/0056_task_artifact_versions.sql
enterprise/packages/db-schema/drizzle-mysql/meta/_journal.json
enterprise/packages/db-schema/src/__tests__/task-artifacts-schema.test.ts
enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts
enterprise/packages/db-schema/src/__tests__/migration-inventory.test.ts
```

本轮批准范围（下一轮结构实施专用，超出即未批）：上列 db-schema 范围内仅限两份 schema 定义、两个 index 导出条目、两份手写迁移 SQL、两份 journal 追加条目、三份静态测试的计数与新增断言；不新增 meta 快照文件（先例停留在 0000–0009，`0081`/`0055` 均无快照），不运行 `db:generate`/`db:migrate`，不连任何数据库。下一轮结构实施完成后由独立验收复跑第 7 节 db-schema 命令集核对计数与镜像（118 表、PG journal 82、盘上 84），未执行迁移不得宣称结构已在任何环境中生效。

- 不得碰的文件或函数：桌面端全部（含上传触发实现，属桌面线跟进项）、托管运行时与协议面、附件原件存储 `original-store.ts`（只读复用 `put/getMeta/openStream` 导出面；尤其禁止以 `deleteBySession` 做单条补偿，禁止以其独立 `bindSession` 更新充当归档事务的绑定步骤——绑定只允许在归档事务内以守卫更新完成）、深研存储与面板生产代码（展示过滤、下载语义、截断策略冻结，只运行既有测试）、ED-078 三条只读路由与 `ma-public-dto.ts`（只读引用）、ED-020 编辑器面与 ED-021 分享面（只按第 4 节契约预留，不预实现）、`package.json` 依赖面（D3 裁决前禁止新增依赖）。
- 迁移与部署门（2026-12-15 修订）：结构与迁移文件本身已批在本地编写（下一轮结构实施仅限上列 db-schema 文件）；执行迁移到任何数据库仍未批，验收以 `git diff` 文件集与本节清单逐字一致、无快照新增、无其他迁移文件为准（AC-NFR3.1、AC-9.2）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

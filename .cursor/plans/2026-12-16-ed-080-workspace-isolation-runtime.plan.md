# ED-080 工作空间隔离展示会话（运行时跟进）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery` 与源码树 `04-portal` 分支 `feat/ed-portal` 同为提交 `83ef89811a056dfaccfb8cdef1c93047755cd077`（04 树起草前已执行 `git merge --ff-only integration/enterprise-delivery`，结果 `Already up to date`，工作区干净），2026-12-16。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

本计划是已激活原计划 `2026-12-15-ed-080-workspace-isolation.plan.md`（ED-080，2026-12-15 第三批 B 已确认键语义：工作空间 = collab 项目）的运行时跟进：原计划范围、冻结口径与现场留证要求全部继承，本计划只做三件事——(1) 把原计划的迁移号从已消耗的 PG `0086` / MySQL `0060` 更正为经核对空闲的 PG `0089` / MySQL `0063`；(2) 在当前 HEAD 上用假客户端探针复核隔离现状，把结论逐条钉在本计划第 2 节，实施者不需要回看任何旧对话；(3) 补记两处原计划未覆盖的考证面（分享读路径、前端历史客户端现状）与一处基线红灯（PG 迁移清单期望过期）。原实施者曾被用户中止、本条已由用户明确恢复实施；恢复时以本计划为准，不以原计划的旧迁移号为准。

---

## 1. Goal

同一企业账号下，普通聊天会话按工作空间（collab 项目）三面隔离展示：不带项目键的列表只回个人会话（`project_id` 为空的行），带某一项目键的列表只回该项目行且调用者必须是该项目成员，个人面与两个项目面两两不交、并集等于该用户全部未删且有消息的会话。实现方式只有一条最小链：给 `chat_sessions` 加可空 `project_id` 列（PG `0089` / MySQL `0063`），存储层两条列表签名加可选项目过滤、创建落键，路由在带键时先过既有 collab `getProject` 成员门。缺省（无键）行为与现状逐行一致，对外 `ChatSession` 形状不回显该键。离线以假 `SqlClient` 与路由 mock 合成数据钉死三面互不串台、成员拒绝、分页带键、创建落键；真实账号的 API 级切换留现场证据，未留证时整条结论上限 `blocked`，离线绿不得冒充工作空间切换已在 UI 落地（前端传参不在本条，见第 3 节 Out of scope）。

## 2. 根因与证据

对应主规划 G-03（ED-080 在 W2 的 WT04 队列）。口径以 `../wave0/04-review.md` 第 8 行为准并优先于 `../wave0/04.md` 第 16 行的 ED-080 行：原行按租户加用户上下文判 A 级「已有待验」，复核纠偏为「需同一账号切换两个工作空间验证会话列表归属，不能按用户隔离推定已满足」。清单条目为 sheet seq 80「按工作空间隔离展示会话」（generic，`必须完成`）。

起草时另做了一次假客户端探针（内存假 `SqlClient`，只按 SQL 文本中实际出现的谓词过滤合成行，不连数据库、不连网络，探针文件跑完即删、未进仓库）：同一租户 `T1`、用户 A 名下备个人行 `01SESSPERSONAL0000000001`（`project_id=null`）、项目甲行 `01SESSPROJA0000000000001`、项目乙行 `01SESSPROJB0000000000001`，另备他用户行、他租户行、已删行与零消息行各一行。探针逐字结果（HEAD `83ef898`）：

- `listChatSessions(ctxA)` 返回 `[个人, 甲, 乙]` 三行一并展出（无任何工作空间分离），SQL 不含 `project_id` 字样，参数只有 `[T1, UA]`，返回行无 `project_id` 键。
- `listChatSessions(ctxA, { projectId: PA })` 与 `listChatSessionsPage(ctxA, { limit: 10, cursor: null, projectId: PA })` 返回与缺省完全相同的三行——项目参数被当前签名直接忽略。
- `listChatSessions(ctxB)`（同租户另一用户）只回 B 自己的行，他租户行在 A 的列表中不出现，已删行与零消息行不出现——租户加用户隔离今天真实成立。
- `getChatSession(ctxA, 乙行 id)` 按 id 直读成功返回乙行——直达访问面只认租户加用户所有权，与「切换工作空间后能读自己会话」的既有语义一致，本条不改（见 Out of scope）。
- `createChatSession(ctxA, { title, projectId: PA })` 的插入语句只有 10 列、无 `project_id`，绑定参数不含 PA——项目键被直接丢弃。
- `listSharesForGrantee(ctxB)` 返回一条来源为甲行会话的分享——分享读路径只认租户加受授人，无工作空间门（设计使然，见下行）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 身份上下文只有租户与用户：`toChatHistoryContext` 只取 `tenantId` 与 `userId`，`AuthContext.deptId` 在此被丢弃；`ChatHistoryContext` 类型本就只有这两维 | `lib/chat-history-http.ts` 的 `toChatHistoryContext`；`packages/auth/src/types.ts` 的 `AuthContext`；`lib/chat-history/types.ts` 的 `ChatHistoryContext` | chat-history-http.ts 5 至 7；auth types.ts 15 至 23（`deptId` 在 18）；chat-history types.ts 4 至 7 |
| 普通会话存储没有工作空间键：对外 `ChatSession` 无项目字段；PG 与 MySQL 的 `chat_sessions` 列只有租户、用户、标题、模型、计数与时间类列；索引全为租户加用户组合 | `packages/core-api/src/chat.ts` 的 `ChatSession`；`packages/db-schema/src/schema/chat-sessions.ts`；`packages/db-schema/src/mysql-schema/chat-sessions.ts` | chat.ts 228 至 242；schema 9 至 24、索引块 28 至 44；mysql-schema 同面同行号（30 行 `tenantUserUpdatedIdx`、45 行 `userTenantFk`） |
| 列表、分页、创建签名没有过滤键，存储层谓词只有租户加用户：`listChatSessions` 参数固定 `[tenantId, userId]`；分页版内层子查询 `where` 只有租户、用户、未删、消息数与游标条件；创建插入 10 列无项目列；行映射 `mapSession` 是字段白名单、无项目字段 | `lib/chat-history/types.ts` 的 `ChatHistoryStore` 三签名；`lib/chat-history/sql-store.ts` 的 `listChatSessions`、`listChatSessionsPage`、`createChatSession`、`mapSession`；门面 `lib/chat-history.ts` 同名转发 | types.ts 137 至 145；sql-store.ts 297 至 310、328 至 377（内层 `where` 在 359 至 360）、379 至 404（插入列在 385 至 387）、103 至 118；chat-history.ts 50 至 66 |
| 路由没有工作空间参数：`GET /api/chat/sessions` 只读 `limit` 与 `cursor` 且计数校验在存储调用之前；`POST` 只收标题与默认模型；两个分支都以 cookie 会话身份构造上下文 | `app/api/chat/sessions/route.ts` 的 `GET` 与 `POST` | 21 至 23（参数读取）、27 至 35（分页校验与调用）、50（全量调用）、66 至 75（POST 体与创建调用） |
| 工作空间成员门已成立且可复用：项目列表只回「同租户且调用者在该项目任一房间为在册人类成员」的项目；`getProject` 先按租户加项目 id 加载（他租户项目回未找到），再查在册人类成员（非成员抛禁用错误）；房间自带 `project_id` 归属列；上下文与错误类均已导出 | `lib/collab-room/sql-store.ts` 的 `listProjects`、`getProject`、`loadProject`；`lib/collab-room/types.ts` 的 `CollabRoomContext`、`CollabRoom`、`CollabRoomForbiddenError`、`CollabRoomNotFoundError`；`lib/collab-room/index.ts` 的同名导出与 `getProject` 转发 | sql-store.ts 1136 至 1154、1155 至 1170、893 至 910；types.ts 1 至 4、55、92 至 104；index.ts 19 至 24、150 至 152 |
| ED-054 已用内存假客户端按真实谓词验证过上述成员门：成员列表含该项目、非成员列表为空、详情对非成员抛禁用错误、对他租户抛未找到 | `lib/collab-room/sql-store.test.ts` 的 `project visibility follows membership and tenant at the store layer` | 776 至 793（以用例名为锚） |
| 个人面与房间面只有一条分离单例：只断言个人列表响应不含 `rooms` 字段；没有「同账号、两个工作空间、个人面」三面列表互不串台的用例 | `app/api/rooms/sessions-isolation.test.ts` 的 `personal chat sessions stay isolated from rooms` | 18 至 49 |
| 探针结论（见本节开头）：无键列表把个人、甲、乙三行一并展出；带键列表与分页带键返回与缺省相同三行；创建带键时项目键被丢弃；直读按 id 只认租户加用户所有权；他用户、他租户、已删、零消息行均被正确过滤 | `lib/chat-history/sql-store.ts` 现行三签名与谓词（探针假客户端按 SQL 文本实际谓词过滤，2026-12-16 在 04 树临时运行后删除） | sql-store.ts 297 至 310、328 至 404 |
| 服务端不存在会话正文搜索接口：会话路由只读 `limit`、`cursor`（本条新增 `project_id` 后仍无搜索参数）；`features/chat/src` 内以 search 命中的全是网页搜索与深度调研，与会话列表无关。前端历史列表只消费全量或分页两条路径，客户端过滤只能作用于已返回的行 | `app/api/chat/sessions/route.ts` 的 `GET`；`features/chat/src/history-client.ts` 的 `listSessions`、`listSessionsPage` | route.ts 21 至 23；history-client.ts 184 至 203 |
| 前端历史客户端不传项目键：`listSessions` 直接请求基址，`listSessionsPage` 只拼 `limit` 与 `cursor`。本条落地后缺省列表即个人面，门户 UI 在前端跟进条完成前只展示个人面，这是已知的展示缺口而非泄漏 | `features/chat/src/history-client.ts` 的 `createPortalChatHistoryClient` | 184 至 203（基址常量在 4） |
| 分享读路径无工作空间门且系显式授权设计：创建分享时服务层校验受授人在同租户、冻结正文并双重摘要复核后才落库；读与列表只按租户加受授人过滤且只回未撤销未到期记录。探针中受授人 B 拿到了来源为甲项目行会话的分享。分享表没有项目键，本条不给它加门 | `lib/chat-history/sharing.ts` 的 `createShare`；`lib/chat-history/sql-store.ts` 的 `readShareForGrantee`、`listSharesForGrantee` | sharing.ts 458 至 529；sql-store.ts 1024 至 1041、1044 至 1066 |
| 用户级锚点仍成立但不证明工作空间级：额度摘要服务端取租户、用户与部门并忽略客户端身份；产出读取以租户与用户为键 | `app/api/workspace/quota/summary/route.ts` 的 `GET`（含 `void request` 忽略客户端身份）；`app/api/chat/artifacts/[id]/route.ts` 的 `GET` | quota route.ts 14 至 21；artifacts route.ts 23；额度用例 `app/api/workspace/quota/summary/__tests__/route.test.ts` 第 26 行 `ignores query overrides and uses session identity (AC-3)` |
| 迁移尾号已于 2026-12-16 在 HEAD `83ef898` 逐项核对：PG journal 共 88 条（idx 0 至 87 连续），末条 idx 87 标签 `0088_organization_sync`（ED-088 占用 `0088`/`0062`）；MySQL journal 共 63 条（idx 0 至 62 连续），末条 idx 62 标签 `0062_organization_sync`。`0089_*.sql` 与 `0063_*.sql` 文件均不存在，裸数字检索会命中 PG 历史标签 `0063_ma_vaults`（idx 62），与 MySQL 下一号无关，不得据此误判占用 | `enterprise/packages/db-schema/drizzle/meta/_journal.json`、`drizzle-mysql/meta/_journal.json` 及两目录文件清单 | PG 末条 idx 87；MySQL 末条 idx 62 |
| 迁移号消耗史（原计划 `0086`/`0060` 已失效的原因）：ED-091 占用 PG `0086` / MySQL `0060`（`skill_versions`），ED-084 占用 PG `0087` / MySQL `0061`（`device_auth_channel`），ED-088 占用 PG `0088` / MySQL `0062`（`organization_sync`） | `drizzle/0086_skill_versions.sql`、`0087_device_auth_channel.sql`、`0088_organization_sync.sql`；`drizzle-mysql/0060_skill_versions.sql`、`0061_device_auth_channel.sql`、`0062_organization_sync.sql` | 各文件首行注释含 ED 编号 |
| 基线红灯（与本条无关、实施时必须顺手修正期望值）：PG 迁移清单测试期望 86 条 journal 与 88 个 SQL 文件、末尾止于 `0086_skill_versions`，HEAD 实际为 88 条与 90 个文件（含两个已知孤儿 `0016_mcp_hosting.sql`、`0025_enterprise_runtime_mcp_servers.sql`），故 ED-084 与 ED-088 合入后该测试已有 2 条失败；MySQL 侧的 `schema-parity` 清单已同步到 `0062` 且整文件在 HEAD 通过 | `packages/db-schema/src/__tests__/migration-inventory.test.ts` 的 `journal has exactly 86 entries` 与 `disk has 88 SQL files`；`schema-parity.test.ts` 的 MySQL 文件与 journal 清单 | migration-inventory.test.ts 16 至 52（期望 86 在 21、文件 88 在 37）；起草时实跑基线：`schema-parity.test.ts` 全过，`migration-inventory.test.ts` 2 failed / 3 passed，失败信息为 journal 长度 88 与期望 86、文件长度 90 与期望 88 |
| 既有分页假客户端按参数位置解码游标（第 3 个参数起依次为置顶时间、创建时间、id，limit 在最后），且断言首条调用参数逐字等于 `[tenant-a, user-a, 3]`；本条缺省（无项目键）时不得新增任何绑定参数，否则这两处既有断言会被打破 | `lib/chat-history/sql-store-page.test.ts` 的 `createPagingClient` 及两条分页用例 | 50 至 88、99 至 124 |
| 路由测试以独立字面量断言调用参数：无参数时期望列表 mock 以单参数 `(identity)` 被调用、分页期望 `(identity, { limit: 40, cursor: null })`；本条给两条调用各加 `projectId` 字段后，这两处期望必须同步改字面量，断言语义不变 | `app/api/chat/sessions/route.test.ts` 的 hoisted `mocks` 与两条断言 | 6 至 22（mock 定义）、49、70 至 73 |

结论：工作空间一面（项目与房间）的列表隔离已经成立，本条只引用 ED-054 结论并复用同一成员门；普通会话一面存在真实过滤缺口——无键、无签名、无参数，探针已实测三面一并展出且带键无任何效果。最小修复是给 `chat_sessions` 加可空项目键（PG `0089` / MySQL `0063`）：缺省列表只回个人面（键为空），带键列表只回该项目且必须通过既有成员门，创建带键时落键。存量行全部为空、新键不回显到对外类型，缺省行为与现状逐行一致。搜索面无服务端泄漏点（无搜索接口）；分享面是显式授权的冻结副本通道（ED-021），不属于列表展示面，本条只记录、不动它。

## 3. In scope / Out of scope

### In scope

- 存储键：`chat_sessions` 加可空 `project_id`（PG 与 MySQL 双 schema 与双迁移 `0089_chat_sessions_project` / `0063_chat_sessions_project`），空值即个人会话，存量行不搬迁（见 5.1）。
- 存储层过滤与落键：两条列表签名加可选项目过滤（缺省只回个人面且不新增绑定参数），创建加可选项目键并写入插入列（见 5.2）。
- 路由成员门：`GET` 与 `POST` 接受可选 `project_id`，带键时先经 collab 既有 `getProject` 成员校验再放行（见 5.3）。
- 离线验证：同账号双工作空间加个人三面互不串台、成员拒绝、分页带键、创建落键，以假 `SqlClient` 与路由 mock 合成数据钉死（见 5.4）；同时把已过期的 PG 迁移清单期望修正到含 `0087`、`0088` 与本条 `0089`（见 5.1）。
- 现场留证：真实企业账号经 API 级三面切换（甲、乙、个人）留 `task.json` 与证据正文（见 5.5）。

### Out of scope

- 单会话按 id 读取、改标题、置顶与软删的归属语义：仍按租户加用户所有权判定（探针已证直读只认这两维），切换工作空间后直达链接能读自己的会话是既有语义，本条只管列表展示面，不改访问面。若产品要求直读也按工作空间隔离，另立条目，不在本条偷偷加门。
- collab 成员与权限模型本身、技能与连接器共享、记忆继承、空间改名与删除：各归 ED-053/054/055/056，只引用其结论。
- 对外 `ChatSession` 类型加字段、`features/chat` 历史客户端与商店的传参接线：键只作服务端落键与过滤，不回显；本条落地后门户 UI 缺省只展示个人面，带键传参的 UI 接线另立跟进条（这是已登记的展示缺口，不阻塞本条 API 契约面验收，但阻塞「UI 里切换工作空间」的现场演示，现场改走 API 级证据，见 5.5）。
- 分享的空间门：`chat_session_shares` 无项目键，创建与读取是 ED-021 的显式授权冻结通道（探针已证受授人可读甲来源分享）。是否要给分享加项目成员复核另立条目；本条不碰 `sharing.ts` 与分享路由、不给分享表加列。
- 会话正文搜索接口：服务端今天不存在该接口（第 2 节已证），本条不新造；客户端对已返回列表的过滤自动继承服务端过滤结果。
- 部门维度：不引入 `dept_id` 键；部门不可由用户切换，与「同一账号切换两个工作空间」场景不符，且 `AuthContext.deptId` 在会话上下文被丢弃的现状不变。2026-12-15 第三批 B 已确认工作空间 = collab 项目，实施中若产品口径改变必须停工回报改键，不得自行换键。
- 真实租户与真实账号的浏览器切换验证与生产发版：现场证据按 5.5 留档，本条离线不执行任何真实数据库迁移、不声称真实租户证据。

## 4. 契约引用

实现 C-01（交付记录）与 C-02（对齐任务），以主规划 `2026-12-15-enterprise-delivery-master` 第 5 节原文为准（起草时已逐字核对）：

- C-01：仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。本条填法：`id` 为 `ED-080`，`plan` 为 `2026-12-16-ed-080-workspace-isolation-runtime`（本跟进计划，不再用原计划名，防止台账串到旧迁移号）；`reason` 分段固定顺序写明五项：`personal_default`（个人面兼容）、`workspace_filter`（双空间过滤）、`member_gate`（成员门拒绝与放行）、`create_key`（创建落键）、`onsite_switch`（现场切换）；现场分项未验时整条上限 `blocked`。迁移号更正事实写进 `reason` 末段明文 `migration=0089/0063`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。现场验证时 `account_ref` 记录同一账号别名，`task_ref` 为工作空间别名（两个工作空间各一个），`event_refs` 按序记录切工作空间甲列表、切工作空间乙列表、回个人列表三步证据引用；`session_ref` 为个人面会话别名。
- 现状与验收分账口径：现状只记录代码事实——普通会话按租户加用户隔离、项目按成员隔离、普通会话在 HEAD 无工作空间键（探针已实测三面一并展出）。验收要求另行判定——工作空间展示隔离成立须以「同一账号在两个工作空间下列表各自只含本空间键的会话、个人面只含空键会话」的判定证据本身为准；用户隔离绿、ED-054 成员门绿、个人与房间分离单例绿均不单独构成成立证明。任何分项的通过结论必须出现其判定证据本身。
- 键语义冻结（本条内生效，实施者不得另行发明）：`project_id` 是可空字符串，取 collab 项目 id，空值即个人面；无参数列表等于只回空键行；带键列表只回该键行且先过成员门；创建带键须过成员门后落键。空字符串在路由层与存储层都按无键处理（真值判断）。成员校验统一走 collab 的 `getProject` 既有语义。项目 id 不做 ULID 强校验，最终裁决权在 `getProject`。
- 错误码与文案冻结（沿用既有字符串，不新造同义名）：超长项目键回 `40001`（`chatHistoryBadRequest`），文案固定 `invalid project_id`；同租户非成员回 `40301`（`chatHistoryForbidden()`）；项目不存在或他租户回 `40401`（`chatHistoryNotFound()`）；三者均定义在 `lib/chat-history-http.ts` 第 9 至 23 行，实施者只调用现成函数，不得新写错误形状。

## 5. 改动清单

### 5.1 存储键（双 dialect schema 与迁移，迁移号已更正）

- 位置：`enterprise/packages/db-schema/src/schema/chat-sessions.ts` 的表定义与索引块；`enterprise/packages/db-schema/src/mysql-schema/chat-sessions.ts` 同面镜像（两文件起草时行号一致：列在 9 至 24、索引块在 28 至 44）。
- 改之前：两表列止于 `deletedAt` 后直接展开 `...auditColumns`，索引只有 `idTenantUserUq`、`tenantUserUpdatedIdx`、`tenantUserDeletedIdx`、`tenantUserPinnedIdx` 与 `userTenantFk`。
- 改之后：两表在 `deletedAt` 之后、`...auditColumns` 之前各加一行可空列，索引块在 `tenantUserPinnedIdx` 之后、`userTenantFk` 之前各加一项，写法照现有索引条的风格：

```ts
projectId: varchar("project_id", { length: 64 }),
// 索引块内：
tenantUserProjectIdx: index("chat_sessions_tenant_user_project_idx").on(
  table.tenantId,
  table.userId,
  table.projectId
),
```

索引名在本跟进计划中冻结为 `chat_sessions_tenant_user_project_idx`（与同表现有索引的 `chat_sessions_` 前缀风格一致；原计划的简写名以此为准）。PG 与 MySQL 均用 `varchar(64)`：PG 侧 `varchar` 即现有导入名的列构造，MySQL 侧同名导入已存在。
- 迁移文件（起草时核对的尾号，开工前实施者必须再核一遍，见下）：

```sql
-- PG: enterprise/packages/db-schema/drizzle/0089_chat_sessions_project.sql
-- ED-080: workspace (collab project) isolation key for ordinary chat sessions (nullable; null = personal).
ALTER TABLE "chat_sessions" ADD COLUMN IF NOT EXISTS "project_id" varchar(64);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "chat_sessions_tenant_user_project_idx" ON "chat_sessions" ("tenant_id", "user_id", "project_id");
```

```sql
-- MySQL: enterprise/packages/db-schema/drizzle-mysql/0063_chat_sessions_project.sql
-- ED-080: workspace (collab project) isolation key for ordinary chat sessions (nullable; null = personal).
ALTER TABLE `chat_sessions` ADD COLUMN `project_id` varchar(64) NULL;
--> statement-breakpoint
CREATE INDEX `chat_sessions_tenant_user_project_idx` ON `chat_sessions` (`tenant_id`, `user_id`, `project_id`);
```

MySQL 侧不写 `IF NOT EXISTS`：仓库现有 MySQL 增量迁移（例 `0054_gateway_quota_ledger_request_index.sql` 的 `CREATE INDEX`）即无此子句，照此镜像。两份文件都必须以 `-->` statement-breakpoint 分隔两条语句（`schema-parity.test.ts` 的 Phase 1+ 语句切分用例对全部增量文件强制此标记）。
- journal 同步（在各自 `_journal.json` 的 `entries` 末尾追加一条，不改任何既有条目）：PG 追加 `{ "idx": 88, "version": "7", "when": 1793868010000, "tag": "0089_chat_sessions_project", "breakpoints": true }`；MySQL 追加 `{ "idx": 63, "version": "5", "when": 1793868010001, "tag": "0063_chat_sessions_project", "breakpoints": true }`。`when` 取值大于现末条 PG `1793868009000`、MySQL `1793868009001` 即可，上面两值照抄使用。
- 开工前尾号复核（硬门槛）：实施第一步先数两份 journal 的末条 idx 与标签。若 PG 末条 idx 大于 87 或 MySQL 末条 idx 大于 62，说明 `0089`/`0063` 已被并行条目消耗——停工回报协调方顺延新号并同步改本计划，不得自行占用已发行号、不得复用已被任何条目使用的 `0086`/`0060`、`0087`/`0061`、`0088`/`0062`。
- 连带测试期望（只改期望清单，不改断言语义）：
  - `packages/db-schema/src/__tests__/schema-parity.test.ts`：MySQL SQL 文件清单在 `0062_organization_sync.sql` 后追加 `0063_chat_sessions_project.sql`；MySQL journal 清单在 idx 62 后追加 `expect.objectContaining({ idx: 63, tag: "0063_chat_sessions_project" })`；并新增一条与 ED-091/ED-088 用例同形的断言，标题冻结为 `creates ED-080 chat_sessions workspace key in both dialects`，内容为两 dialect 的 `chat_sessions` 表均含 `project_id` 列。
  - `packages/db-schema/src/__tests__/migration-inventory.test.ts`：PG journal 期望条数 `86` 改为 `89`，idx 连续断言改为 `[...Array(89).keys()]`，末 10 条标签清单整体右移三位为 `0080_gateway_quota_ledger_request_index`、`0081_ma_session_resume_attempts`、`0082_task_artifact_versions`、`0083_chat_session_shares`、`0084_quota_increment_requests`、`0085_agent_publish_preset`、`0086_skill_versions`、`0087_device_auth_channel`、`0088_organization_sync`、`0089_chat_sessions_project`；磁盘 SQL 文件期望 `88` 改为 `91`（89 条 journal 加 2 个已知孤儿）。字面量里必须同时出现 `0087` 与 `0088`——这是补齐 ED-084/ED-088 合入时漏改的期望，基线已红的 2 条用例在本条改完后必须转绿，若仍红则停工核对，不得改回 86/88 蒙混。
- 对外 `ChatSession` 类型（`packages/core-api`）与行映射白名单 `mapSession` 都不加该字段，键不回显。

### 5.2 存储层过滤与落键（签名与谓词冻结）

- 位置：`enterprise/apps/web-portal/src/lib/chat-history/types.ts` 的 `ChatHistoryStore` 三签名；门面 `lib/chat-history.ts` 的同名转发（第 50 至 66 行）；实现 `lib/chat-history/sql-store.ts` 的 `listChatSessions`（297 至 310）、`listChatSessionsPage`（328 至 377）、`createChatSession`（379 至 404）。
- 改之后：
  - `listChatSessions(ctx, input?: { projectId?: string | null })`：`input?.projectId` 为真值时谓词加 `and s.project_id = <param>` 并把项目 id 作为第三个绑定参数；否则谓词加 `and s.project_id is null` 且不新增任何绑定参数（保持探针与既有测试的单参形）。不设「全量」档。实施时对全仓调用点复核一遍（起草时点生产调用点只有会话列表路由两处，测试调用点建的都是个人行，缺省个人面不改变其可见集），复核结论写进 C-01 的 `reason`。
  - `listChatSessionsPage(ctx, { limit, cursor, projectId? })`：项目谓词并入现有内层子查询的 `where`（第 359 至 360 行那组条件），与游标条件同层；项目参数必须用现有 `param()` 助手在租户、用户参数之后、游标参数之前分配，无键时用字面量 `and s.project_id is null` 且不调用 `param()`——这样无键调用的绑定序列与现状逐字一致（`[tenant, user, limit+1]` 的既有断言不破）。计数、排序与游标编解码逻辑零改动。
  - `createChatSession(ctx, { title, activeModel?, projectId? })`：插入列在现 10 列末尾（`updated_at` 之后）追加 `project_id` 共 11 列，`placeholders(11)`，绑定值末位为 `input.projectId ? input.projectId : null`。
  - 空字符串口径：路由层先归一（见 5.3），存储层再以真值判断兜底，两层一致按无键（个人面）处理。
  - 两 dialect 共用同一 `sql-store.ts` 实现，占位符风格沿用现有 `param()` 与方言三元写法，不得为 MySQL 分叉第二份过滤逻辑。`ownedSession`、`getChatSession`、`patchChatSession`、软删与消息读写全部不动。

### 5.3 路由成员门（GET 与 POST）

- 位置：`enterprise/apps/web-portal/src/app/api/chat/sessions/route.ts` 的 `GET`（17 至 58）与 `POST`（61 至 84）；新增对 `lib/collab-room/index.ts` 的导入（相对路径照本文件既有导入深度 `../../../../lib/collab-room`）：`getProject`、`CollabRoomForbiddenError`、`CollabRoomNotFoundError`。只调公开门面，不进 collab 的 sql-store。
- 成员门辅助函数（写在路由文件内、两个 handler 共用，行为冻结如下，函数名自定但语义不得变）：

```ts
async function requireProjectMembership(
  session: { tenantId: string; userId: string },
  projectId: string | null,
): Promise<NextResponse | null> {
  if (!projectId) return null;
  try {
    await getProject({ tenantId: session.tenantId, userId: session.userId }, projectId);
    return null;
  } catch (error) {
    if (error instanceof CollabRoomForbiddenError) return chatHistoryForbidden();
    if (error instanceof CollabRoomNotFoundError) return chatHistoryNotFound();
    throw error;
  }
}
```

未知错误向上抛，由 handler 既有的 `chatHistoryServerError` 兜底，不得吞错。`CollabRoomContext` 本就只有 `tenantId` 与 `userId` 两维（collab types.ts 第 1 至 4 行），直接传该二元组。
- `GET` 改法：参数读取段新增 `const rawProjectId = searchParams.get("project_id"); const projectId = rawProjectId ? rawProjectId : null;`。顺序冻结为——先按现状校验 `limit` 与 `cursor`（非法仍先回 `40001` 的既有文案，不调 `getProject`、不调存储层），再校验项目键长度（`projectId && projectId.length > 64` 回 `chatHistoryBadRequest("invalid project_id")`），再执行成员门，最后进既有分页或全量分支，调用改为 `listChatSessionsPage(ctx, { limit, cursor, projectId })` 与 `listChatSessions(ctx, { projectId })`。响应形状、`next_cursor` 编解码与会话 cookie 取身份的行为全部不变；客户端传入的任何用户或租户字段继续被忽略。
- `POST` 改法：请求体类型加可选 `project_id?: unknown`；归一为 `typeof body.project_id === "string" && body.project_id ? body.project_id : null`；非字符串按缺省个人创建处理（与 `title`、`active_model` 的既有容错同形），长度超 64 先于成员门回 `40001 invalid project_id`；非空先过同一成员门（映射同上），通过后调用 `createChatSession(ctx, { title, activeModel, projectId })`。标题缺省与模型缺省行为不变。

### 5.4 离线验证用例（假存储缝，合成数据）

新建 `enterprise/apps/web-portal/src/lib/chat-history/sql-store-workspace.test.ts`，假客户端形态照 `sql-store-page.test.ts` 的 `createPagingClient` 改，但必须按 SQL 文本分支、不得按参数位置硬编码游标：文本含 `s.project_id is null` 时只回空键行，文本含 `s.project_id =` 时在参数数组中找出项目 id 值（等于甲或乙的合成 id 的那个参数）后只回该键行；分页的 limit 取「SQL 含 limit 占位符时最后一个参数」，游标的创建时间与 id 按「在参数数组中定位游标 id 字符串、其前最近的 Date 参数」解码。合成行冻结为九行（表 `chat_sessions` 语义，租户 `tenant-a`、用户 `user-a` 为主）：

| 行 | id | project_id | 其他 |
| --- | --- | --- | --- |
| 个人行 | `01J00000000000000000000011` | null | created `2026-09-03T00:00:00.000Z`，消息数 1 |
| 甲行 1 | `01J00000000000000000000012` | `01JPROJECT0000000000000A` | created `2026-09-02T00:00:00.000Z`，消息数 1 |
| 甲行 2 | `01J00000000000000000000013` | `01JPROJECT0000000000000A` | created `2026-09-01T00:00:00.000Z`，消息数 1 |
| 甲行 3 | `01J00000000000000000000014` | `01JPROJECT0000000000000A` | created `2026-08-31T00:00:00.000Z`，消息数 1 |
| 乙行 | `01J00000000000000000000015` | `01JPROJECT0000000000000B` | created `2026-09-04T00:00:00.000Z`（最新，探针里它排第一正是无隔离的证据） |
| 他租户甲行 | `01J00000000000000000000016` | 甲 | tenant `tenant-b` |
| 他用户甲行 | `01J00000000000000000000017` | 甲 | user `user-b` |
| 已删甲行 | `01J00000000000000000000018` | 甲 | `deleted_at` 非空 |
| 零消息个人行 | `01J00000000000000000000019` | null | 消息数 0 |

全部行置顶时间为空。甲、乙项目 id 字面量在测试文件内以常量冻结（`PROJECT_A = "01JPROJECT0000000000000A"`、`PROJECT_B = "01JPROJECT0000000000000B"`，均为 26 字符）。用 `describe.each(["postgresql", "mysql"])` 双 dialect 跑同一套断言（照分页测试的形态）。断言冻结：

- 断言一（个人面）：缺省 `listChatSessions(ctx)` 只回 `[个人行 id]`；显式 `{ projectId: null }` 与 `{ projectId: "" }` 结果相同；每行对象不含 `project_id` 键、也不含 `projectId` 键。
- 断言二（三面互不串台）：`{ projectId: PROJECT_A }` 只回 `[甲行1, 甲行2, 甲行3]`（创建时间倒序），`{ projectId: PROJECT_B }` 只回 `[乙行 id]`；三集两两不交，并集等于该用户全部未删且消息数大于 0 的行（5 行）；他租户行、他用户行、已删行、零消息行在任何一面都不出现。
- 断言三（分页带键）：`listChatSessionsPage(ctx, { limit: 2, cursor: null, projectId: PROJECT_A })` 第一页回 `[甲行1, 甲行2]` 且 `nextCursor` 非空，第二页以该游标回 `[甲行3]` 且 `nextCursor` 为空；拼接结果无重复、无遗漏、只含甲行。另断言无键分页第一页仍为个人面（`[个人行]`）且首条调用的绑定参数等于现状的 `[tenant-a, user-a, 3]`（limit+1=3），证明无键时没有多绑参数。
- 断言四（创建落键）：捕获插入调用，SQL 文本含 `project_id` 列；带 `projectId: PROJECT_A` 时绑定参数末位等于甲 id；缺省创建时绑定参数末位为 `null`；两种创建的返回行对象都不含 `project_id` 键。假客户端实现插入时按列名映射绑定值存行，后续 `ownedSession` 的按 id 查询按列名回行（照探针假客户端的列映射写法），不得按行 id 硬编码返回值。

扩既有 `enterprise/apps/web-portal/src/app/api/chat/sessions/route.test.ts`：

- mock 增补：hoisted `mocks` 对象加 `getProject` 与 `create` 两个 `vi.fn()`；`lib/chat-history` 的 mock 工厂把 `createChatSession` 改指 `mocks.create`（现状是行内 `vi.fn()`，无法断言调用）；新增对 `../../../../lib/collab-room` 的 mock，工厂内自带 `CollabRoomForbiddenError` 与 `CollabRoomNotFoundError` 两个错误类并原样导出，测试在用例里从该被 mock 模块导入同两个类构造拒绝值，保证路由的 `instanceof` 判断与测试构造的是同一批类。
- 既有断言同步：第 49 行期望改字面量为 `expect(mocks.listPage).toHaveBeenCalledWith(identity, { limit: 40, cursor: null, projectId: null })`；第 70 至 73 行的无参数用例期望改字面量为 `expect(mocks.list).toHaveBeenCalledWith(identity, { projectId: null })`，响应形状断言（第 71、72 行）不动。
- 新增断言一（带键透传与门序）：`?project_id=<甲 id>` 的分页与全量两次请求都断言 `mocks.getProject` 以 `({ tenantId: "tenant-a", userId: "user-a" }, 甲 id)` 被调用、且在列表 mock 之前（用 `mock.invocationCallOrder` 比较序位）、列表 mock 收到 `projectId` 甲 id。
- 新增断言二（成员拒绝）：`getProject` 分别以两个错误类拒绝时，响应状态与 body 的 `error.code` 分别为 `403`/`"40301"` 与 `404`/`"40401"`，且列表与分页 mock 均未被调用。
- 新增断言三（键校验与校验优先级）：`project_id` 为 65 字符时回 `400` 且 `error.code` 为 `"40001"`、`error.message` 为 `"invalid project_id"`，`getProject` 与列表 mock 均未被调用；`?limit=0&project_id=<甲 id>` 时仍先回 `400`（既有的 `invalid history page limit` 文案）且 `getProject` 未被调用。
- 新增断言四（POST 落键面）：无项目键的 POST 断言 `mocks.create` 以 `(identity, { title: "New chat", activeModel: undefined, projectId: null })` 被调用（请求体为空对象时）；带成员项目键的 POST 断言透传甲 id；禁用拒绝时回 `403`/`40301` 且创建 mock 未被调用；超长项目键回 `400`/`40001` 且创建与 `getProject` 均未被调用。POST 的会话 mock 沿用既有 `mocks.getSession`（`identity` 已含 `tenantId` 与 `userId`）。

`app/api/rooms/sessions-isolation.test.ts` 的既有单例不改断言；它只 mock 了会话与历史模块、未 mock collab 模块，而路由新增了对 collab 门面的顶层导入——实施时必须把该文件纳入离线命令实跑（见第 7 节），若因真实 collab 导入链失败，只允许给该文件补 `lib/collab-room` 的 mock（`getProject` 解析成功即可），补 mock 属于本条允许文件，改其原有断言不允许。

调用点复核（实施者在改签名后执行的记账动作，不新增测试）：`rg -n "listChatSessions\(|listChatSessionsPage\(|createChatSession\(" enterprise/apps/web-portal/src enterprise/features/chat/src`，逐一确认生产调用点只有 `app/api/chat/sessions/route.ts` 两处加门面转发，测试与集成用例的既有单参调用因参数可选而保持兼容（`sharing.test.ts`、`contract.test.ts`、`ordinary-multiturn-persistence.ed079.integration.ts` 均属此类）。同时确认唯一实现类仍是 `SqlChatHistoryStore`（PG 与 MySQL 实例均由它构造），没有第二份手写 `ChatHistoryStore` 实现需要跟改。

### 5.5 现场留证（实施后执行，不进离线命令）

- 位置：证据目录 `.rdflow/local/enterprise-delivery/ED-080/<当前完整提交SHA>/`（含 `task.json`、`onsite-evidence.md` 与三面切换的请求与响应留档），不新增仓库文件。
- 方法冻结为 API 级切换（门户 UI 尚不发送 `project_id`，见第 3 节）：以一个同时属于两个工作空间的企业账号，在真实或准生产门户环境依次以同一登录态请求 `GET /api/chat/sessions?project_id=<甲>`、`GET /api/chat/sessions?project_id=<乙>`、`GET /api/chat/sessions`（个人面），三份响应留档为 `event_refs` 并截图或存档 HTTP 响应体；另以同账号对甲项目执行一次带 `project_id` 的 `POST /api/chat/sessions` 并回读甲列表确认新行只出现在甲面，留档引用计入同一 `task.json`。证据正文须逐字包含机检标记 `ED-080` 与 `terminal_state` 各至少一次；`task.json` 按 C-02 以脱敏别名填写（同一账号、两工作空间、个人会话）。完成前整条结论上限 `blocked`，离线绿不得替代此分项。现场分项的账号与环境由协调方在实施后另行安排，不在本计划内预定。

## 6. FR / NFR / AC

- **FR-1**：WHEN 无项目键被列举（缺省、显式 `null` 或空串），THEN 只回空键的个人会话、与现状逐行一致且键不出现在对外行形状中，绑定参数序列不新增元素。
  - AC-1.1：`app/api/chat/sessions/route.test.ts` 的「无参数全量与分页」用例断言 `projectId: null` 字面量调用与既有响应形状；`lib/chat-history/sql-store-workspace.test.ts` 的断言一断言只回个人行且行对象无 `project_id`、`projectId` 键；命令 `python3.12 ../ed078-local-check.py 080`。
- **FR-2**：WHEN 同一账号分别带两个工作空间键列举，THEN 各只回本键会话且与个人面两两不交，带键分页翻页无重复、无遗漏。
  - AC-2.1：`lib/chat-history/sql-store-workspace.test.ts` 的断言二与断言三以九行合成数据断言三集不交、并集 5 行、甲分页两页拼接等于甲三行；`app/api/chat/sessions/route.test.ts` 的带键透传用例断言成员门先行于列表调用。
- **FR-3**：WHEN 调用者不是项目成员或项目在他租户，THEN 带键列举与带键创建分别回 `40301` 与 `40401` 并拒绝放行，成员放行；超长项目键回 `40001` 且不触达成员门与存储层；`limit`/`cursor` 非法仍最先回 `40001`。
  - AC-3.1：`app/api/chat/sessions/route.test.ts` 的成员拒绝、超长键、校验优先级与 POST 四组用例断言状态码、错误码字面量与各 mock 未被调用的负断言，期望独立于实现自产。
- **FR-4**：WHEN 成员在项目上下文中创建会话，THEN 新行落该项目键且此后仅该键列表可见；缺省创建落空键。
  - AC-4.1：`lib/chat-history/sql-store-workspace.test.ts` 的断言四捕获插入 SQL 与绑定参数末位断言甲 id 与 `null` 两态；`app/api/chat/sessions/route.test.ts` 的 POST 用例断言透传与拒绝两态。
- **FR-5**：WHEN 真实企业账号经 API 级切换两个工作空间，THEN 甲、乙、个人三面列表归属各自正确，且带键创建的新行只在甲面出现。
  - AC-5.1：按 5.5 留 `task.json`（C-02 填充）与三面响应留档，正文逐字含 `ED-080` 与 `terminal_state`；离线阶段本分项记 `blocked`，不得计入通过。
- **NFR-1**：不冒充面：用户隔离、成员门存量用例与个人房间分离单例均不得记为工作空间展示成立；真实租户证据离线不得声称；探针结论只记现状、不作通过证据。
  - AC-NFR1.1：验收逐分项核对判定证据层级（键落位、过滤、成员门、现场切换），越级表述的证据记该分项 `blocked` 并写入 C-01 `reason`。
- **NFR-2**：不造面门：不改对外类型形状、不改单会话直读语义、不碰 collab 成员模型、分享链与前端历史客户端；无键路径的绑定参数与响应形状逐字不变；PG 迁移清单基线红灯在本条内修正后全绿。
  - AC-NFR2.1：以 `git diff --name-only` 核对变更文件集与第 9 节逐字一致且无依赖清单变更；命令 `python3.12 ../ed078-local-check.py 080` 的输出中 `migration-inventory.test.ts` 须为全过（基线 2 条失败已消除）。

## 7. 测试命令

运行前准备：工作目录为 04 树根目录；离线部分需 `enterprise/` 已装依赖（验证脚本头部的软链方式与 `082` 分支同形：从主仓 `enterprise/node_modules` 软链各包依赖、剥离 `*DATABASE_URL` 环境变量）。全程假 `SqlClient`、路由 mock 与合成行数据，不连真实库、不启服务。实施时在仓库外的 `/Users/damon/myWork/agx-ed/ed078-local-check.py` 新增 `080` 分支（写法镜像现行 `082` 段：同一套软链前导代码，`vitest run --no-cache --maxWorkers=1`，在 `apps/web-portal` 下跑 `src/lib/chat-history/sql-store-workspace.test.ts`、`src/lib/chat-history/sql-store-page.test.ts`、`src/app/api/chat/sessions/route.test.ts`、`src/app/api/rooms/sessions-isolation.test.ts`，再在 `packages/db-schema` 下跑 `src/__tests__/schema-parity.test.ts` 与 `src/__tests__/migration-inventory.test.ts`，每一步 `check=True`）。该脚本在仓库外，不计入第 9 节文件清单，新增分支是本条实施的一部分、不是越界改动。

```bash
python3.12 ../ed078-local-check.py 080
```

### 7.1 完成判定

- 判定命令：`python3.12 ../ed078-local-check.py 080`
- 说明：本命令在 04 树根目录执行。退出码为 0 只证明离线分项成立（个人面兼容、双空间过滤、成员门拒绝与放行、创建落键、双 dialect 迁移清单含基线红灯修正、个人房间分离单例不回归）；FR-5 现场分项未留证时整条结论上限 `blocked` 并在 C-01 `reason` 分段记账，直至 5.5 的 API 级双工作空间切换核对完成才可按 C-01 记 `passed`。离线阶段不得声称真实租户证据，不得声称门户 UI 已能切换工作空间（前端传参不在本条）。sheet seq 80 的划线口径随 C-01：离线绿时 `status` 保持 `blocked`、清单保持未划；现场 API 级证据齐全且 C-01 可记 `passed` 时方可划线，划线结论以协调方复核现场留档为准。

## 8. 回滚方式

代码面：还原第 9 节文件至基线即完成回滚；本条无新增接口路径，只给既有列表与创建加可选参数，无键调用在旧代码下行为不变。数据面：新列可空且存量全空，回滚后已落键的行在旧代码下按个人面展示，键被忽略，无数据丢失面；迁移 `0089` 与 `0063` 的生产回滚须在发版窗口另行执行删列删索引（删列语句只记于此、本条离线不落地）：PG 为 `DROP INDEX IF EXISTS "chat_sessions_tenant_user_project_idx"; ALTER TABLE "chat_sessions" DROP COLUMN IF EXISTS "project_id";`，MySQL 为在同一发版窗口先删索引再删列。注意发版窗口执行回滚时若尾号已顺延，以实施时实际落地的迁移号为准并同步改本节。现场证据与 C-01/C-02 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符（实施发生在 04 树，路径相对该仓库根）：

```text
enterprise/packages/db-schema/src/schema/chat-sessions.ts
enterprise/packages/db-schema/src/mysql-schema/chat-sessions.ts
enterprise/packages/db-schema/drizzle/0089_chat_sessions_project.sql
enterprise/packages/db-schema/drizzle/meta/_journal.json
enterprise/packages/db-schema/drizzle-mysql/0063_chat_sessions_project.sql
enterprise/packages/db-schema/drizzle-mysql/meta/_journal.json
enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts
enterprise/packages/db-schema/src/__tests__/migration-inventory.test.ts
enterprise/apps/web-portal/src/lib/chat-history/types.ts
enterprise/apps/web-portal/src/lib/chat-history/sql-store.ts
enterprise/apps/web-portal/src/lib/chat-history.ts
enterprise/apps/web-portal/src/lib/chat-history/sql-store-workspace.test.ts
enterprise/apps/web-portal/src/app/api/chat/sessions/route.ts
enterprise/apps/web-portal/src/app/api/chat/sessions/route.test.ts
enterprise/apps/web-portal/src/app/api/rooms/sessions-isolation.test.ts
```

- `sessions-isolation.test.ts` 只允许在真实 collab 导入链确实使该文件失败时补 `lib/collab-room` 的 mock（`getProject` 解析成功），其原有断言逐字不动；若不需要补，文件中不得出现任何改动。
- 不得碰的文件或函数：全部 collab-room 生产代码（只导入复用 `getProject` 与两个错误类）；`packages/core-api` 的 `ChatSession` 类型（键不回显）；`features/chat` 历史客户端与商店（前端传参另立条）；`lib/chat-history/sharing.ts`、`lib/chat-history/sql-store.ts` 的分享段（`createShare`/`readShareForGrantee`/`listSharesForGrantee`/`revokeShare`，分享无空间门系 ED-021 设计）；`app/api/chat/sessions/[sessionId]` 全部路由与 `app/api/chat/shares` 全部路由；`lib/chat-history/sql-store-page.test.ts` 与 `lib/chat-history/contract.test.ts`（无键参数序列与门面形状由 5.2 的不新增绑定参数保证，其断言不得修改）；`lib/collab-room/sql-store.test.ts`（只引用 ED-054 结论）；`ordinary-client-chain.ed079.integration.ts` 与 `ordinary-history-http.ed079.integration.ts`（依赖真实库的集成链，本条不跑也不改；若路由的 collab 顶层导入使其实测导入失败，停工回报协调方，不得顺手改这两个文件的 mock 面）；`desktop/` 与 `admin-console` 任何文件；任何依赖清单（`package.json`、`pnpm-lock.yaml`）。
- 仓库外唯一允许的新增是验证脚本 `ed078-local-check.py` 的 `080` 分支（见第 7 节），它不在本仓、不进 `git status`，不得把该脚本复制进仓库冒充产品代码。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 协调方定版（ED-080 跟进，2026-12-16）

- D1 前端 history-client 传参另立跟进，不阻塞本条 API 契约划线。D2 分享空间门、D3 直读收紧不在本条。
- D4 键语义 = 项目（已确认）。D5 尾号开工复核：PG 0089 / MySQL 0063 已确认空位后使用。
- 划线口径：离线三面（列表/分页/创建）+ 成员门 + 双库迁移实测成立即划线；API 级现场三面证据单列缺口。

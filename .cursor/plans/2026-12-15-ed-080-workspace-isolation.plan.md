# ED-080 工作空间隔离展示会话

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划基线分支 `integration/enterprise-delivery`，提交 `5a11a104a8f188a1b542a713388a261ed0b32800`；源码考证于 04 树 `feat/ed-portal` 快进至同一提交后核对，2026-12-15。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

同一企业账号切换两个工作空间（下文「工作空间」即 collab 项目空间，与 ED-053/054「空间」同义）时，会话列表各自只展示本空间的会话，个人会话单列一面、三面互不串台。现状：租户加用户隔离与项目成员门都真实存在，但普通聊天会话的存储、身份上下文与列表接口全程没有工作空间键——本条只补这条最小链（可空项目键落位、按键过滤列表、带键时复用既有成员门校验），并以「同账号双工作空间加个人」合成场景离线钉死；真实租户双账号切换留现场证据，离线结论不冒充真实租户证据。

## 2. 根因与证据

对应主规划 G-03（ED-080 在 W2 的 WT04 队列）。口径以 `../wave0/04-review.md` 第 9 行为准并优先于 `../wave0/04.md` 的 ED-080 行：原行按租户加用户上下文判 A 级「已有待验」，复核纠偏为「需同一账号切换两个工作空间验证会话列表归属，不能按用户隔离推定已满足」。静态考证结论：用户级隔离与项目成员门两面都已成立且可复用；缺口只在普通会话侧没有键可滤，切换工作空间不可能改变普通会话列表。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 身份上下文只剩租户与用户：`toChatHistoryContext` 只取会话的 `tenantId` 与 `userId`；`AuthContext` 的 `deptId` 在此被丢弃；上下文类型本就只有这两维 | `lib/chat-history-http.ts` 的 `toChatHistoryContext`；`packages/auth/src/types.ts` 的 `AuthContext`；`lib/chat-history/types.ts` 的 `ChatHistoryContext` | 5 至 6；15 至 23；5 至 8 |
| 普通会话存储没有工作空间键：对外 `ChatSession` 类型无项目或工作空间字段；PG 与 MySQL 的 `chat_sessions` 列只有租户、用户、标题、模型、计数与时间类列；索引全为租户加用户组合 | `packages/core-api/src/chat.ts` 的 `ChatSession`；`packages/db-schema/src/schema/chat-sessions.ts`；`packages/db-schema/src/mysql-schema/chat-sessions.ts` | 228 至 242；7 至 40；7 至 40 |
| 列表、分页与创建签名没有过滤键，存储层谓词只有租户加用户：`listChatSessions` 与分页版的内层查询都只按租户、用户、未删与消息数过滤；创建插入列没有项目列；行映射 `mapSession` 是字段白名单，没有项目字段 | `lib/chat-history/types.ts` 的 `ChatHistoryStore` 三签名；`lib/chat-history/sql-store.ts` 的 `listChatSessions`、`listChatSessionsPage`、`createChatSession`、`mapSession` | 135 至 139；297 至 310、328 至 378、379 至 404；103 至 118 |
| 路由与客户端没有工作空间参数：`GET /api/chat/sessions` 只读 `limit` 与 `cursor` 且计数校验在前；`POST` 只收标题与默认模型；前端历史客户端基址无项目参数面 | `app/api/chat/sessions/route.ts` 的 `GET` 与 `POST`；`features/chat/src/history-client.ts` | 17 至 56、61 至 75；4 |
| 工作空间成员门已成立且 ED-054 已用内存假客户端按真实谓词验证：列表只回「同租户且调用者是该项目任一房间在册人类成员」的项目；详情对成员放行、同租户非成员抛禁用错误、他租户抛未找到；房间自带 `project_id` 归属列 | `lib/collab-room/sql-store.ts` 的 `listProjects` 与 `getProject`；`lib/collab-room/types.ts` 的 `CollabRoom`；`lib/collab-room/sql-store.test.ts` 的项目可见性用例 | 1106 至 1123、1125 至 1170；56；691 至 732 |
| 个人面与房间面只有一条分离单例：只断言个人列表响应不含房间字段；没有「同账号、两个工作空间、个人面」三面列表互不串台的用例 | `app/api/rooms/sessions-isolation.test.ts` 的 `personal chat sessions stay isolated from rooms` | 22 至 49 |
| 原 04.md 引用的用户级锚点仍成立但不证明工作空间级：额度摘要服务端取租户、用户与部门并忽略客户端身份；产出读取以租户与用户为键 | `app/api/workspace/quota/summary/route.ts`；`app/api/chat/artifacts/[id]/route.ts` | 19 至 21；23 |

结论：工作空间一面（项目与房间）的列表隔离已经成立，本条只引用 ED-054 结论并复用同一成员门；普通会话一面存在真实过滤缺口——无键、无签名、无参数。最小修复是给 `chat_sessions` 加可空项目键：缺省列表只回个人面（键为空），带键列表只回该项目且必须通过既有成员门，创建带键时落键。存量行全部为空、新键不回显到对外类型，缺省行为与现状逐行一致。

## 3. In scope / Out of scope

### In scope

- 存储键：`chat_sessions` 加可空 `project_id`（PG 与 MySQL 双 schema 与双迁移），空值即个人会话，存量行不搬迁（见 5.1）。
- 存储层过滤与落键：两条列表签名加可选项目过滤（缺省只回个人面），创建加可选项目键并写入插入列（见 5.2）。
- 路由成员门：`GET` 与 `POST` 接受可选 `project_id`，带键时先经 collab 既有 `getProject` 成员校验再放行（见 5.3）。
- 离线验证：同账号双工作空间加个人三面互不串台、成员拒绝、分页带键、创建落键，以假 `SqlClient` 与路由 mock 合成数据钉死（见 5.4）。

### Out of scope

- 单会话按 id 读取、改标题、置顶与软删的归属语义：仍按租户加用户所有权判定，切换工作空间后直达链接能读自己的会话是既有语义，本条只管列表展示面，不改访问面。
- collab 成员与权限模型本身、技能与连接器共享、记忆继承、空间改名与删除：各归 ED-053/054/055/056，只引用其结论。
- 对外 `ChatSession` 类型加字段、`features/chat` 历史客户端传参接线：键只作服务端落键与过滤，不回显；前端带键传参另立跟进条，本条验收止于路由契约面。
- 部门维度：不引入 `dept_id` 键；部门不可由用户切换，与「同一账号切换两个工作空间」场景不符，且 `AuthContext.deptId` 在会话上下文被丢弃的现状不变。
- 真实租户与真实账号的浏览器切换验证：现场留证（见 5.5），离线不声称。

## 4. 契约引用

实现 C-01（交付记录）与 C-02（对齐任务），字段原样照抄；跨端映射只用脱敏别名，不回写线上数据：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-080/<commit>/result.json`，本条编号为 `ED-080`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 分段写明个人面兼容、双空间过滤、成员门拒绝、现场切换四项结论；现场分项未验时整条上限 `blocked`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。现场验证时 `account_ref` 记录同一账号别名，`task_ref` 为工作空间别名（两个工作空间各一个），`event_refs` 按序记录切工作空间甲列表、切工作空间乙列表、回个人列表三步证据引用；`session_ref` 为个人面会话别名。
- 现状与验收分账口径：现状只记录代码事实——普通会话按租户加用户隔离、项目按成员隔离、普通会话无工作空间键。验收要求另行判定——工作空间展示隔离成立须以「同一账号在两个工作空间下列表各自只含本空间键的会话、个人面只含空键会话」的判定证据本身为准；用户隔离绿、ED-054 成员门绿、个人与房间分离单例绿均不单独构成成立证明。任何分项的通过结论必须出现其判定证据本身。
- 键语义冻结（本条内生效，实施者不得另行发明）：`project_id` 是可空字符串，取 collab 项目 id，空值即个人面；无参数列表等于只回空键行；带键列表只回该键行且先过成员门；创建带键须过成员门后落键。成员校验统一走 collab 的 `getProject` 既有语义，错误映射见 5.3。若产品口径最终认定工作空间指部门而非项目，须停工回报用户改键后再实施，不得自行换键。

## 5. 改动清单

### 5.1 存储键（双 dialect schema 与迁移）

- 位置：`enterprise/packages/db-schema/src/schema/chat-sessions.ts` 的表定义与索引块；`enterprise/packages/db-schema/src/mysql-schema/chat-sessions.ts` 同面镜像。
- 改之后：两表在审计列之前加可空列 `projectId: varchar("project_id", { length: 64 })`，并加组合索引 `tenant_user_project_idx`（租户、用户、项目三列），与现有租户加用户索引块同风格。迁移文件按各 `_journal.json` 末条续编（考证时点 PG 末条为 idx 82 标签 `0083_chat_session_shares`、MySQL 末条为 idx 57 标签 `0057_chat_session_shares`），故本条预期新文件为 `drizzle/0086_chat_sessions_project.sql` 与 `drizzle-mysql/0060_chat_sessions_project.sql`，SQL 内容镜像 `0083` 文件写法：加列语句加建索引语句各一条，并同步两份 `_journal.json` 各加一条。对外 `ChatSession` 类型与行映射白名单不加该字段，键不回显。
  - 验收连带：`packages/db-schema/src/__tests__/schema-parity.test.ts` 与 `migration-inventory.test.ts` 须随新列与新迁移通过；若其期望值需要更新，只改期望清单，不改其断言语义。

### 5.2 存储层过滤与落键

- 位置：`enterprise/apps/web-portal/src/lib/chat-history/types.ts` 的 `ChatHistoryStore` 三签名；`lib/chat-history/sql-store.ts` 的 `listChatSessions`、`listChatSessionsPage`、`createChatSession`；门面 `lib/chat-history.ts` 的同名转发函数签名同步放宽。
- 改之后（签名与谓词照此冻结）：
  - `listChatSessions(ctx, input?: { projectId?: string | null })`：`input` 缺省或 `projectId` 为空值时只回空键行（谓词加 `and s.project_id is null`）；`projectId` 为非空字符串时只回该键行（谓词加参数化等值）。不设「全量」档：考证时点生产调用点只有会话列表路由一处，测试调用点建的都是个人行，缺省个人面不改变其可见集；实施时对全仓调用点复核一遍并把结论写进 C-01 的 `reason`。
  - `listChatSessionsPage(ctx, { limit, cursor, projectId? })`：过滤条件并入现有内层子查询 `where`，与游标条件同层；计数、排序与游标编解码逻辑零改动。
  - `createChatSession(ctx, { title, activeModel?, projectId? })`：插入列加 `project_id`，绑定值为 `projectId ?? null`，占位符随参数表同步加一位。
  - 两 dialect 共用同一 `sql-store.ts` 实现，占位符风格沿用现有 `param()` 助手，不得为 MySQL 分叉第二份过滤逻辑。

### 5.3 路由成员门

- 位置：`enterprise/apps/web-portal/src/app/api/chat/sessions/route.ts` 的 `GET`（读参数段）与 `POST`（读请求体段）；导入 collab 门面 `lib/collab-room/index.ts` 的 `getProject` 与两个错误类。
- 改之后：
  - `GET`：读 `searchParams.get("project_id")`。为空时按现状走个人面，调用参数带 `projectId: null`；非空时先以 `{ tenantId: session.tenantId, userId: session.userId }` 调 `getProject` 校验，抛 `CollabRoomForbiddenError` 映射 `chatHistoryForbidden()`（40301），抛 `CollabRoomNotFoundError` 映射 `chatHistoryNotFound()`（40401），通过后带键调列表或分页。用 `project_id` 超过 64 字符直接回 `chatHistoryBadRequest("invalid project_id")`（40001），不调存储层。项目 id 格式不做 ULID 强校验，最终裁决权在 `getProject` 的既有语义。
  - `POST`：请求体加可选 `project_id` 字段；非字符串按缺省个人创建处理，长度超限回 40001；非空字符串先过同一成员校验（映射同上），通过后透传 `projectId` 给 `createChatSession`。
  - 无 `project_id` 时响应形状、`limit` 与 `cursor` 校验、会话 cookie 取身份的行为全部不变；客户端传入的任何用户或租户字段继续被忽略。

### 5.4 离线验证用例（假存储缝，合成数据）

- 位置（新建）：`enterprise/apps/web-portal/src/lib/chat-history/sql-store-workspace.test.ts`，假客户端形态照 `sql-store-page.test.ts` 的 `createPagingClient` 改：按 SQL 文本中的谓词分支（`s.project_id is null` 或等值参数）过滤内存行，不得按测试行 id 硬编码返回值。
  - 断言一：同一租户同一用户备三组合成行（个人空键、项目甲、项目乙）加一行他租户同用户行；缺省列表只回个人行，带甲只回甲行，带乙只回乙行，甲乙个人三集两两不交。
  - 断言二：分页版带项目甲参数翻两页，拼接结果只含甲行且无重复、无遗漏（甲行备三行、页长取二，合成游标走既有编解码面）。
  - 断言三：创建带 `projectId` 时捕获插入语句的绑定参数含该项目 id；缺省创建绑定为空值。
- 位置（扩既有）：`enterprise/apps/web-portal/src/app/api/chat/sessions/route.test.ts`，mock 对象增补 collab `getProject` 假实现（形态照既有 `mocks` 提升写法），期望一律独立字面量。
  - 断言一：无参数 `GET` 以 `projectId: null` 调列表，响应形状与既有断言一致。
  - 断言二：带成员项目 `project_id` 的 `GET` 透传该键调列表；`getProject` 抛禁用与未找到两分支分别回 40301 与 40401 且列表 mock 未被调用。
  - 断言三：带键 `POST` 在成员分支把 `projectId` 透传给创建 mock；非成员分支回 40301 且创建 mock 未被调用。

### 5.5 现场留证（实施后执行，不进离线命令）

- 位置：证据目录 `.rdflow/local/enterprise-delivery/ED-080/<当前完整提交SHA>/`（含 `task.json`、`onsite-evidence.md` 与双工作空间切换截图），不新增仓库文件。
- 改之后：以一个同时属于两个工作空间的企业账号，在门户依次切换工作空间甲、乙与个人面，各截一图证明列表归属；证据正文须逐字包含机检标记 `ED-080` 与 `terminal_state` 各至少一次。完成前整条结论上限 `blocked`，离线绿不得替代此分项。

## 6. FR / NFR / AC

- **FR-1**：WHEN 存量空键会话被列举，THEN 个人面列表与现状一致且键不出现在对外行形状中。
  - AC-1.1：`lib/chat-history/sql-store-workspace.test.ts` 断言缺省列表只回空键行且行对象无 `project_id` 键；命令 `python3.12 ../ed078-local-check.py 080`。
- **FR-2**：WHEN 同一账号分别带两个工作空间键列举，THEN 各只回本键会话且与个人面两两不交，分页版带键翻页无重复无遗漏。
  - AC-2.1：`sql-store-workspace.test.ts` 以三组合成行断言三集不交且并集等于该用户全部行，并断言带键分页两页拼接结果；`app/api/chat/sessions/route.test.ts` 断言路由透传项目键。
- **FR-3**：WHEN 非成员或他租户用户带项目键列举或创建，THEN 分别回 40301 与 40401 并拒绝放行，成员放行。
  - AC-3.1：`route.test.ts` 以 `getProject` 两类错误假实现断言状态码与列表、创建 mock 未被调用，期望独立于实现自产。
- **FR-4**：WHEN 成员在项目上下文中创建会话，THEN 新行落该项目键且此后仅该键列表可见。
  - AC-4.1：`sql-store-workspace.test.ts` 断言创建插入绑定含项目键且缺省绑定为空；`route.test.ts` 断言带键创建透传。
- **FR-5**：WHEN 真实账号在门户切换两个工作空间，THEN 三面列表归属各自正确。
  - AC-5.1：按 5.5 留 `task.json`（C-02）与切换截图；离线阶段本分项记 `blocked`，不得计入通过。
- **NFR-1**：不冒充面：用户隔离、成员门存量用例与个人房间分离单例均不得记为工作空间展示成立；真实租户证据离线不得声称。
  - AC-NFR1.1：验收逐分项核对判定证据层级（键落位、过滤、成员门、现场切换），越级表述的证据记该分项 `blocked` 并写入 `reason`。
- **NFR-2**：不造面门：不改对外类型形状、不改单会话所有权语义、不碰 collab 成员模型与前端历史客户端；差异清单全部落在第 9 节允许范围内。
  - AC-NFR2.1：以 `git diff --name-only` 核对变更文件集与第 9 节逐字一致且无依赖清单变更。

## 7. 测试命令

运行前准备：离线部分需 `enterprise/` 已装依赖（验证脚本头部的软链方式与 `054` 分支同形），工作目录为 04 树根目录；全程假 `SqlClient`、路由 mock 与合成行数据，不连真实库、不启服务。实施时在仓库外的 `/Users/damon/myWork/agx-ed/ed078-local-check.py` 新增 `080` 分支（写法镜像现行 `054` 段：临时 `HOME`、剥离数据库环境变量、`vitest run --no-cache --maxWorkers=1`、`check=True` 后退出），纳入下列文件：`apps/web-portal` 的 `src/lib/chat-history/sql-store-workspace.test.ts`、`src/lib/chat-history/sql-store-page.test.ts`、`src/app/api/chat/sessions/route.test.ts`，以及 `packages/db-schema` 的 `src/__tests__/schema-parity.test.ts` 与 `src/__tests__/migration-inventory.test.ts`。该脚本在仓库外，不计入第 9 节文件清单。

```bash
python3.12 ../ed078-local-check.py 080
```

### 7.1 完成判定

- 判定命令：`python3.12 ../ed078-local-check.py 080`
- 说明：本命令在 04 树根目录执行 `python3.12 ../ed078-local-check.py 080`。退出码为 0 只证明离线分项（个人面兼容、双空间过滤、成员门拒绝、创建落键、双 dialect 迁移清单）成立；FR-5 现场分项未留证时整条结论上限 `blocked` 并分段记账，直至 5.5 双工作空间现场切换核对完成才可按 C-01 记 `passed`。离线阶段不得声称真实租户证据。

## 8. 回滚方式

代码面：还原第 9 节文件至基线即完成回滚；本条无新增接口路径，只给既有列表与创建加可选参数。数据面：新列可空且存量全空，回滚后已落键的行在旧代码下按个人面展示，键被忽略，无数据丢失面；迁移 `0086` 与 `0060` 的生产回滚须在发版窗口另行执行删列删索引，本条离线不执行任何真实迁移，删列语句只记于此不落地。现场证据与 C-01/C-02 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符：

```text
enterprise/packages/db-schema/src/schema/chat-sessions.ts
enterprise/packages/db-schema/src/mysql-schema/chat-sessions.ts
enterprise/packages/db-schema/drizzle/0086_chat_sessions_project.sql
enterprise/packages/db-schema/drizzle/meta/_journal.json
enterprise/packages/db-schema/drizzle-mysql/0060_chat_sessions_project.sql
enterprise/packages/db-schema/drizzle-mysql/meta/_journal.json
enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts
enterprise/packages/db-schema/src/__tests__/migration-inventory.test.ts
enterprise/apps/web-portal/src/lib/chat-history/types.ts
enterprise/apps/web-portal/src/lib/chat-history/sql-store.ts
enterprise/apps/web-portal/src/lib/chat-history.ts
enterprise/apps/web-portal/src/lib/chat-history/sql-store-workspace.test.ts
enterprise/apps/web-portal/src/app/api/chat/sessions/route.ts
enterprise/apps/web-portal/src/app/api/chat/sessions/route.test.ts
```

- 不得碰的文件或函数：全部 collab-room 生产代码（只导入复用 `getProject` 与两个错误类）、`packages/core-api` 与 db-schema contracts 的 `ChatSession` 类型（键不回显）、`features/chat` 历史客户端与单会话 `[sessionId]` 路由、`lib/chat-history/sharing.ts`、ED-054 的 `collab-room/sql-store.test.ts`（只引用其结论）、`desktop/` 与 `admin-console` 任何文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 协调方顺延注记

- 协调方注记（2026-12-15）：PG 0084 / MySQL 0058 已被 ED-111 占用，本计划迁移顺延为 0085/0059；journal idx/when 实施时按届时末条顺延，本条其余范围不变。
- 协调方注记（2026-12-15 再）:0085/0059 已被 ED-115 占用，本计划迁移再次顺延为 0086/0060。

## 决策记录（第三批 B）

- 决策记录（2026-12-15 第三批B用户确认）：键语义确认：工作空间 = collab 项目（按计划 §4 冻结口径执行，不改键）。

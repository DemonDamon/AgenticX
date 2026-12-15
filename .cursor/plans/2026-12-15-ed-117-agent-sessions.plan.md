# ED-117 按智能体管理用户会话（增删改查、收藏、分享）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**准入闸门（起草时必须先读）：** ED-117 属主规划「中标后」集合（主规划第 119 行：中标后 016、023、030、050、067、071、098、099、116、117 不进入当前开发队列），本计划仅为起草（draft），保持 pending，不 activate、不实施。实施启动以协调方（coordinator）将 ED-117 准入当前开发队列为前置条件；准入前第 5 节任何改动一律不动工，本计划内的结论上限即「已起草、待准入」。`../wave0/06-review.md` 末行同口径：「116、117 中标后再做；分别核智能体用量与调用次数，以及按智能体管理会话的增删改查、收藏、分享，不能只验列表与事件流」。

**起草时核对过的仓库状态：** 源码考证于 06-platform 工作树（分支 `feat/ed-platform`），已先快进合并 `integration/enterprise-delivery` 至 `b8c7c8ef0e330ccecf25ff315ebe9cde162c7a63`（仅带入 ED-129 离线包计划一文件，无冲突），2026-12-15。下文行号是考证时的行号；实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

管理台以单个智能体为维度完整管理其托管会话的生命周期：按智能体与用户检索会话（查）、改标题（改）、归档删除（删）、收藏标记与收藏过滤、并明确「新建」与「分享」两条动词的权威路径不另造面——增与分享的规范入口分别归运行时写入与 ED-021 门户分享，本条只钉死边界证据，不在管理台伪造会话行或分享链接。整条结论上限 blocked：真实租户数据面证据离线不可取，须待准入后按第 5.5 节现场协议取证。

## 2. 根因与证据

对应主规划 G-03 的中标后集合（ED-117，sheet seq117「按智能体管理用户会话：增删改查、收藏、分享」）；盘点口径为 `../wave0/06.md` ED-117 行（A 已有待验）并以 `../wave0/06-review.md` 末行修正为准：不能只验列表与事件流，须逐动词核增删改查、收藏、分享。静态考证结论：两套会话存储并存、动词落点各不同——托管会话（MA，带 agentId）只有只读查询与管理台列表面，普通门户聊天会话（不带 agentId）已有属主 CRUD 与置顶、分享已由 ED-021 落门户面；本条在 06 平台面内只补管理台的改/删/收藏三个只读面之外的动词，增与分享如实记边界 blocked，不得以门户聊天属主 CRUD 冒充按智能体管理。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 管理台托管会话为纯只读三段：列表（可按 agentId、用户邮箱、状态、来源、时间窗过滤，强制 `audit:read:all`，租户取守卫会话）、详情（含工作项）、事件流（`after_seq` 游标）；智能体下拉源单独一段 | `enterprise/apps/admin-console/src/app/api/admin/ma-sessions/route.ts` 的 `GET`；`[sessionId]/route.ts` 的 `GET`；`[sessionId]/events/route.ts` 的 `GET` 与 `parseEventsQuery`；`agents/route.ts` 的 `GET` | 10（过滤 25 至 30）；16（404 门 21）；9、34 至 47；8 |
| 列表响应已按智能体与用户富集：智能体名映射失败回落空表不抛错，用户简表逐条降级收集，公开投影含 `agentId/agentName/agentVersion/title/usage/status/source`；错误码固定四值且内部错误只回通用文案 | `ma-sessions/shared.ts` 的 `loadAgentNames`、`loadUserBriefs`、`toPublicSession`、`toPublicDetail`、`maSessionErrorResponse`、`SESSION_SOURCES` | 75 至 88、49 至 73、107 至 131、133 至 143、27 至 40、4 至 6 |
| iam-core 托管会话仓储只有读投影四函数（列表按 id 倒序、详情、事件、work items），`ListMaSessionsFilter` 已含 `agentId/userId/status/source/beforeId/时间窗`，PG 分支对 agentId 走等值过滤；行映射从 `usage_totals` 派生 `usage`、从 `metadata` 回读整表 | `enterprise/packages/iam-core/src/repos/ma-sessions-read.ts` 的 `ListMaSessionsFilter`、`listMaSessions`、`getMaSession`、`listMaSessionEvents`、`mapSessionRow` | 66 至 77、259、298、312、174 至 199 |
| 托管会话表头注定性：整表「只由 agent-runtime 写入；iam-core 只提供只读查询」，且带 `agent_id` 外键（restrict）与 `(tenant_id, agent_id, created_at)` 索引、`archived_at` 列已存在但读仓储无写入函数使用它；用量独立表以 (tenant, agent, user) 组合键计量 | `enterprise/packages/db-schema/src/schema/ma-sessions.ts` 顶部注释与 `maSessions`、`maSessionUsage` 定义 | 1、10 至 40、82 至 107 |
| 管理台面板已能按智能体筛选（下拉源自 agents 段）、列表行展示标题回落、智能体名与版本、查询串拼 `agent_id`；但无改名、归档、收藏、分享任何写动作 | `enterprise/apps/admin-console/src/components/managed-sessions/ManagedSessionsPanel.tsx` 的智能体筛选段与行渲染段、`buildListParams` | 166 至 178、95 至 99、290 至 296、344 |
| 现有离线测试已覆盖只读面：mock 仓储形态下钉死权限门、租户与时间窗透传、用户邮箱解析、智能体与用户富集、非法过滤 400、详情 404、事件游标转发、缺表 503、内部错误不外泄；纯函数面钉死列表查询解析与回放时间线 | `enterprise/apps/admin-console/src/app/api/admin/ma-sessions/__tests__/routes.test.ts`（顶部 `vi.mock` 仓储）；`enterprise/apps/admin-console/src/lib/__tests__/ma-session-console.test.ts` | 顶部 1 至 32、`describe` 65 至 220；`parseListQuery` 39 起 |
| 门户侧普通聊天会话已有属主全动词：`patchChatSession` 支持 title/activeModel/pinned，`renameChatSession` 与单条/批量 `softDeleteChatSession(s)` 均在存储层按 tenant+user 圈定；但其表无 `agent_id` 列，按智能体分组在这一存储上无字段可依 | `enterprise/apps/web-portal/src/lib/chat-history/types.ts` 的 `ChatHistoryStore`；`sql-store.ts` 的 `patchChatSession`、`renameChatSession`、`softDeleteChatSessions`；`enterprise/packages/db-schema/src/schema/chat-sessions.ts` | types 156、158 至 166；sql-store 850、886、895；schema 12 至 22 |
| 分享权威面已由 ED-021 落在门户：所有者授权、冻结快照、撤销与审计在聊天历史存储层（`createShare` 等），分享创建路由为门户面；管理台无任何分享端点，ED-021 明文禁止匿名链接与自造版本身份 | `enterprise/apps/web-portal/src/lib/chat-history/sql-store.ts` 的 ED-021 存储段（`createShare` 起）；`enterprise/apps/web-portal/src/app/api/chat/sessions/[sessionId]/shares/route.ts` 的 `POST`；本计划 §4 与 ED-021 计划的职责划分 | sql-store 920 起；shares route 110 |
| 门户托管会话读面是属主圈定的只读投影：列表强制 `userId=当前会话用户`、详情再验 `createdByUserId` 一致否则 404，事件经公共 DTO 白名单投影；它不是管理台面，动词不得跨面挪用证据 | `enterprise/apps/web-portal/src/app/api/ma-sessions/route.ts` 的 `GET`；`[sessionId]/route.ts` 的 `GET`；`[sessionId]/events/route.ts` 的 `GET` | 20；17；30 |
| 计量与归属连接点：单会话 `usage` 来自会话行 `usage_totals` 投影而非网关流水；`ma_session_usage` 按 (tenant, agent, user, created_at) 记账可支撑按智能聚合的原料；网关 `agent_token_traces` 入库列只有 trace/step/model/tenant 与 token 诸列，无 `agent_id`/`session_id` 列，与会话的连接只能经 trace_id（ED-105 面），不得直连当按智能体用量 | `ma-sessions-read.ts` 的 `mapSessionRow.mapUsage` 段；`ma-sessions.ts` 的 `maSessionUsage`；`enterprise/apps/gateway/internal/metering/trace_reporter.go` 的写库段 | 174 至 199；82 至 107；90 至 107 |

结论：本条在现有只读查面之上只补三件事——管理台改标题、归档式删除（软删，不碰事件与工作项）、会话级收藏标记与过滤；增与分享不新造权威面，分别记「运行时写入面」「ED-021 门户分享面」的边界 blocked 分项。ED-079 的门户历史续聊持久化链与 ED-021 的冻结分享均已合入，本条只引用其结论、不重复验其链路，也不把门户属主证据挪用到管理台按智能体结论上。

## 3. In scope / Out of scope

### In scope（准入后实施，本轮只起草）

- 管理台改名：详情段新增 `PATCH`，仅允许改 `title`（或收藏标记，见下条），经 iam-core 新增窄写缝落库并回读公开投影（见 5.1、5.2）。
- 管理台删除即归档：详情段新增 `DELETE`，只写 `archived_at` 与 `status` 的归档态，不删行、不碰事件与工作项，运行中会话拒绝归档（见 5.1、5.2）。
- 会话级收藏：以会话 `metadata` 合并键记录收藏标记（不新增列、不动运行时字段），列表支持收藏过滤串（见 5.1、5.3）。
- 只读查面补验：按智能体过滤的精确性、跨来源（portal/desktop/api/schedule/channel/eval）过滤、租户隔离与权限门在写端点上的同等约束（见 5.4）。
- 增与分享的边界登记：管理台不新建会话行、不自创分享链接的考证结论与权威路径指向（见 5.5）。

### Out of scope

- 管理台新建托管会话（增）：会话行属运行时写入面（schema 头注），管理台伪造行会断裂事件序、用量与工作项连接，另行决策后才可立项。
- 管理台自创分享（链接、授权、冻结快照）：唯一权威面是 ED-021 门户分享，本条不复制其存储、不新造匿名或免登访问。
- 门户普通聊天会话的属主 CRUD、置顶与多轮续聊（ED-079）、门户分享冻结语义（ED-021）：只引用结论，不重复实现或复验。
- 取消归档（unarchive）、批量归档、硬删除、编辑事件正文、改智能体绑定：均不在本条；归档后恢复另行立项。
- 按智能体聚合报表（计数、token 总量出报表面）：原料连接点已登记（第 2 节），报表面归 ED-116 本条与 06 线报表项，本条只验单会话列表投影中的 usage。
- 真实租户数据读写、真实管理员与真实用户账号：本条离线全程合成数据，真实面证据按 5.5 记 blocked。
- 任何生产默认配置、迁移与依赖清单变更：收藏走 `metadata` 合并键，零迁移；如准入裁定收藏须独立表或独立列，按第 4 节待决项另行修订本计划后再动工。

## 4. 契约引用

实现主规划 C-01（交付记录），字段与取值原样照抄；不实现 C-02 跨端对齐旁文件与 C-03 目标环境旁文件（本条离线合成面不产生跨端任务标识，真实租户联验不在本轮）：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-117`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 分段写明查、改、删、收藏四项离线结论与增、分享、真实数据面三项 blocked 分项；任一分项未验时整条上限 `blocked`。
- 复用现有接口与错误码（原样，不新造）：列表 `GET /api/admin/ma-sessions`（`agent_id`、`user_email`、`status`、`source`、`before_id`、`limit` 与时间窗参数原样）、详情 `GET /api/admin/ma-sessions/:sessionId`（含 work items）、事件 `GET /api/admin/ma-sessions/:sessionId/events`（`after_seq`、`limit` 上限 500）、智能体源 `GET /api/admin/ma-sessions/agents`；成功体 `{code:"00000",message:"ok",data}`；错误沿用现行四值——参数错误 `40000`、会话不存在 `40400`「会话不存在」、缺表未迁移 `50301`、服务端错误 `50001`「internal error」，权限错误沿用守卫既有响应。新增写端点不得引入第五种错误码：运行中拒绝归档与未知字段拒绝均走 `40000` 并给出可读消息。
- 收藏标记键（本条唯一新增数据约定，零迁移）：会话 `metadata` 内的布尔键 `adminFavorite` 与可选时间键 `adminFavoriteAt`（ISO 字符串）；置真写两键，置假删除两键；合并时保留 `metadata` 其余键逐字不变。列表过滤参数新增 `favorite=1`（仅 `1` 合法，其余值走 `40000`），仓储过滤谓词在 PG 为 `metadata` 的 JSONB 包含判断、在 MySQL 为对应 JSON 提取判断，两方言均须实现才可宣称过滤成立（见待决项 D2）。
- 改与删的字段白名单（写端点唯一可写面）：改名只写 `title`（去空白后 1 至 255 字符）；收藏只写上述两键；删除只写 `archived_at` 与 `status="archived"`。`agent_id`、`agent_version`、`tenant_id`、`created_by_user_id`、`usage_totals`、`last_seq`、事件与工作项表一律不可经管理台写端点触达，请求体出现白名单外键整单 `40000`。
- 与邻面的分账：ED-079 管门户普通会话的多轮持久化与重开续聊（本条不复验）；ED-021 管门户双来源冻结分享与撤销（本条的分享分项只指向该权威面）；ED-105 管 trace_id 调用链（本条用量只认会话行投影与 `ma_session_usage` 原料，不直连网关流水）；ED-116 管用量报表（本条不做聚合报表面）；ED-114 管渠道会话回流（来源过滤里 `channel` 值只按既有枚举消费）。
- 待决项（准入时须裁定并回填本节；未裁定项在结果中记 blocked 分项，不阻塞其他分项）：
  - D1 增的归属：维持「运行时写入面唯一权威、管理台无新建」还是允许管理台经运行时入口代建会话——本计划默认前者，增分项按 blocked 记账；若裁定后者，须先写明运行时入口、幂等与用量连接语义并修订第 5、6 节。
  - D2 收藏语义与方言：默认「租户内会话级单标记」（不区分标记人）存 `metadata`；若裁定须按管理员个人收藏或须独立列，尾方言谓词与存储须按新裁定重写后才可实施。MySQL 方言谓词未实现期间，收藏过滤分项记 blocked。
  - D3 分享在管理台的呈现：默认管理台不提供任何分享动作，仅在详情面以只读指向门户分享入口的文案（或不呈现）；若裁定管理台需展示「已分享」状态，须先定跨面读取授权存储的口径，不得直读门户分享表冒充。
  - D4 写端点权限：默认与读端点同用现行守卫范围 `audit:read:all`（不新造权限名）；若裁定写操作须独立范围，须在准入时给出权限名与分配面并修订第 5.2 节。
  - D5 归档后恢复：默认无恢复端点，归档即终态（可查、不可逆于本条）；若裁定需恢复，另立项补 `status` 回滚语义与运行中会话的并发窗口规则。

## 5. 改动清单

### 5.1 iam-core 窄写缝（新增文件，先纯函数后仓储）

- 位置：新文件 `enterprise/packages/iam-core/src/repos/ma-sessions-admin-write.ts`；导出在 `enterprise/packages/iam-core/src/index.ts` 第 20 行现有 `ma-sessions-read` 导出之后新增一行 `export * from "./repos/ma-sessions-admin-write";`，不改读仓储导出面。
- 改之前：`ma-sessions-read.ts` 只有四个读函数，`maSessions.archived_at` 与 `metadata` 无任何写入口，管理台写动词无缝可依。
- 改之后：只导出四组能力，禁止顺手导出通用更新器：
  1. 纯函数 `mergeAdminFavorite(metadata: Record<string, unknown>, favorite: boolean, atIso: string): Record<string, unknown>`：置真返回 `{...metadata, adminFavorite: true, adminFavoriteAt: atIso}`；置假复制后删除 `adminFavorite` 与 `adminFavoriteAt` 两键、其余键逐字保留；入参对象不得被修改（测试以冻结输入断言）。
  2. `updateMaSessionTitle(tenantId, id, title): Promise<MaSessionDetail | null>`：按 `(tenant_id, id)` 更新 `title` 与 `updated_at`，无行返回 `null`；不写任何其他列。
  3. `setMaSessionFavorite(tenantId, id, favorite): Promise<MaSessionDetail | null>`：先按 `(tenant_id, id)` 读现行 `metadata`，以纯函数 1 合并后整值写回 `metadata` 并刷新 `updated_at`，返回回读投影；无行返回 `null`。本函数以「读-合并-写」实现单标记语义，不承诺多管理员并发合并（D2 已登记）。
  4. `archiveMaSession(tenantId, id): Promise<{ kind: "archived"; session: MaSessionDetail } | { kind: "running" } | { kind: "missing" }>`：单条件更新仅在 `status not in ("running", "rescheduling")` 时写 `archived_at=now`、`status="archived"`；已归档再调返回 `archived` 与现行行（幂等）；运行中返回 `running` 不写；无行返回 `missing`。两方言（PG/MySQL）分支均须实现同一三态语义，未实现的方言分支抛错由路由层落 `50001`，禁止静默退化为无条件更新。
- 列表过滤扩展（同节内改读仓储）：`ListMaSessionsFilter` 新增 `favorite?: boolean`；`listMaSessions` 的 PG 分支在 `favorite` 为真时追加 JSONB 包含谓词，为假时追加「不含真标记」谓词；MySQL 分支用对应 JSON 提取谓词实现同义。谓词细节以两方言现行查询拼装风格为准，不得在取回页后内存过滤冒充仓储过滤（分页会错位）。

### 5.2 管理台详情段写端点（改既有文件，预期零新路由文件）

- 位置：`enterprise/apps/admin-console/src/app/api/admin/ma-sessions/[sessionId]/route.ts`（现只有 `GET`，第 16 行起），在 `GET` 之后新增 `PATCH` 与 `DELETE`；守卫、ULID 门、缺行 404 与错误映射全部复用同文件既有段与 `../shared.ts` 的 `maSessionErrorResponse`、`sessionNotFoundResponse`。
- 改之后：
  1. `PATCH`：先 `requireAdminScope(["audit:read:all"])`，再验 ULID（不合走 40400）；请求体只接受 `{"title": string}` 或 `{"favorite": boolean}` 二选一——双键同现、未知键、空体、title 去空白后为空或超 255 字符、favorite 非布尔，一律以 `MaConsoleRequestError` 落 `40000` 并给可读消息（消息文本实施时定稿写回本节，须为中文可读短句）；合法则分别调第 5.1 节第 2、3 项缝，返回 `null` 走 40400，命中后以同文件 `GET` 的富集口径（`loadAgentNames`、`loadUserBriefs`、`toPublicDetail`）回读拼响应，响应体 `data` 为公开详情对象。
  2. `DELETE`：同守卫与 ULID 门；调第 5.1 节第 4 项缝，三态映射——`archived` 回 200 公开详情对象（已归档重调幂等同此）、`running` 回 `40000`「会话运行中，无法归档」、 `missing` 回 40400。删除端点不接受请求体（有体忽略，不解析），且永不调用任何删行或事件表写路径。
  3. 两端点的仓储调用都必须带守卫会话的 `tenantId`，禁止从请求参数、查询串或体中读取任何租户或用户标识。

### 5.3 列表收藏过滤与面板动作（改既有文件）

- 位置：`enterprise/apps/admin-console/src/lib/ma-session-console.ts` 的 `parseListQuery` 与其解析类型；`enterprise/apps/admin-console/src/app/api/admin/ma-sessions/route.ts` 的 `GET` 过滤拼装段（现第 25 至 30 行）；`enterprise/apps/admin-console/src/components/managed-sessions/ManagedSessionsPanel.tsx` 的过滤区与行渲染段；`ManagedSessionDetail.tsx` 的详情动作区。
- 改之后：
  1. `parseListQuery` 新增 `favorite?: boolean` 解析：`favorite=1` 为真、无此参数为未定义、`favorite=0` 为假、其余值抛既有参数错误（走 `40000`）；与现行 `agent_id`、时间窗、`user_email` 归一化同段实现，不改动既有非法值拒绝语义。
  2. 列表路由把解析出的 `favorite` 原样放入 `ListMaSessionsFilter`（在 `agentId` 透传的同段），不做页内过滤；未知邮箱短路空列表等既有语义保持不变。
  3. 面板过滤区（与智能体下拉同排）加收藏开关（全部/仅收藏），行内加收藏切换动作与归档动作，详情区加改名入口；三者都走第 5.2 节端点，成功后刷新列表与详情，失败把后端可读消息就近展示在触发区（不另造全局提示通道）。公开投影须新增两字段才可驱动收藏态：`shared.ts` 的 `PublicSession` 加 `favorite: boolean`（自 `metadata.adminFavorite === true` 派生）与 `archivedAt: string | null`（现行投影未暴露该列，归档态在列表只读识别需要它）；字段加法为纯增量，不改既有字段名与语义。
  4. 本节不新增搜索框、不改分页游标、不改来源与状态下拉的既有选项面；面板状态文案沿用现行 i18n 键风格，新增键文本由实施时按现行语言文件风格定稿。

### 5.4 只读查面补验与写端点合成测试（扩既有测试，预期零生产改动之外的行为面）

- 位置：`enterprise/apps/admin-console/src/app/api/admin/ma-sessions/__tests__/routes.test.ts` 现有 `describe` 块（顶部已 `vi.mock` 仓储层与守卫）内追加用例组；`enterprise/apps/admin-console/src/lib/__tests__/ma-session-console.test.ts` 的 `parseListQuery` 描述块内追加收藏解析用例；新文件 `enterprise/packages/iam-core/src/repos/__tests__/ma-sessions-admin-write.test.ts` 只测第 5.1 节第 1 项纯函数与第 4 项三态判定中可纯函数化的部分（运行中状态集合判定抽为纯函数 `isArchivableStatus(status)` 时一并钉死，拒绝归档的状态集合以 `shared.ts` 现行 `SESSION_STATUSES` 的运行态两值为准）。
- 改之后断言面（合成本条全部离线验收面）：
  1. 查：列表带 `agent_id` 时仓储调用参数逐字含该智能体标识与守卫租户，不含时不带该键；`source=channel` 与 `source=portal` 两值各透传一次；富集继续断言智能体名与用户简表拼接、智能体名缺失回落 null。
  2. 改：`PATCH` 合法 title 调用写缝一次且参数为去空白后文本、响应 `data.title` 等于期望字面量；双键体、未知键（如 `agentId`、`usage`）、超长 title 各回 `40000` 且写缝零调用；收藏置真/置假各调用写缝一次且响应 `favorite` 派生值与期望一致。
  3. 删：`DELETE` 在写缝回 `archived` 时回 200 且响应 `archivedAt` 非空、`status` 为 `archived`；回 `running` 时回 `40000` 且可读消息命中「运行中」字样；回 `missing` 与非法 ULID 均回 40400；守卫拒绝时三端点均短路且仓储零调用。
  4. 纯函数：`mergeAdminFavorite` 置真保留既有键与入参不变、置假仅删两键；`isArchivableStatus` 对运行态两值回假、其余现行状态回真。
- 禁止：mock 管理台路由本身取证、直连真实库、在测试里拼真实租户标识。本节全部替身为仓储层 mock 与合成行数据，期望值独立字面量自产，不得抄实现返回值。

### 5.5 增与分享的边界证据及现场协议（决策后执行）

- 位置：证据目录 `.rdflow/local/enterprise-delivery/ED-117/<当前完整提交SHA>/`（含 `onsite-evidence.md` 与双端截图），不新增仓库文件。
- 改之后：当前结论为 blocked，如实记录考证——增：托管会话表头注「只由 agent-runtime 写入」，管理台建行无入口且无合法入口可测，禁止以门户普通聊天建会话（ED-079 面）或伪造 `ma_sessions` 行冒充按智能体新增；分享：权威面为 ED-021 门户冻结分享（其计划已定所有者授权、只读、撤销与不匿名语义），管理台自创链接即是另造权威面，禁止以地址拼接、消息转发或内部导出冒充分享。准入且 D1/D3 裁定落地后才执行现场协议：真实租户内以管理员账号按智能体检索三来源（portal/desktop/channel）会话齐全 → 改名回读一致 → 归档后列表归档态可见且事件流仍可回放 → 收藏过滤仅命中已标记会话 → 所有者经 ED-021 路径分享后受授人只读打开、撤销后失效。证据正文须逐字包含机检标记 `ED-117` 与 `terminal_state` 各至少一次；`terminal_state` 按 C-01 口径在证据内记录终态结论。

## 6. FR / NFR / AC

- **FR-1**：WHEN 管理员以 `audit:read:all` 按智能体标识列出会话，THEN 仓储以守卫租户与该智能体标识精确过滤、响应富集智能体名/版本、用户简表与单会话 usage，跨来源过滤各值可达。
  - AC-1.1：`enterprise/apps/admin-console/src/app/api/admin/ma-sessions/__tests__/routes.test.ts` 以仓储 mock 断言 `agent_id` 透传逐字、租户取守卫值、`source` 两值各一次透传、富集拼接与缺失回落；期望独立于实现自产。
- **FR-2**：WHEN 管理员提交仅含合法 `title` 的 `PATCH`，THEN 只改该会话标题并回读公开详情，任何白名单外键在场时整单被拒且零写入。
  - AC-2.1：同测试文件断言合法改名调用写缝参数与响应标题、双键/未知键/超长各回 `40000` 且写缝零调用、缺行与非法 ULID 回 40400。
- **FR-3**：WHEN 管理员归档非运行中会话（`DELETE`），THEN 会话进入归档态（`archivedAt` 非空、`status="archived"`）且事件与工作项不被删改；运行中会话归档被拒。
  - AC-3.1：同测试文件以写缝三态 mock 断言 `archived` 回 200 归档态、`running` 回 `40000` 可读消息、`missing` 回 40400，并断言无任何删行写缝被调用面出现（路由模块只导入归档缝）。
- **FR-4**：WHEN 管理员切换收藏标记，THEN 会话 `metadata` 只增删 `adminFavorite/adminFavoriteAt` 两键并保留其余键，列表公开投影派生出 `favorite` 布尔。
  - AC-4.1：`enterprise/packages/iam-core/src/repos/__tests__/ma-sessions-admin-write.test.ts` 断言 `mergeAdminFavorite` 两方向与入参不可变；路由测试断言置真/置假响应 `favorite` 派生值。
- **FR-5**：WHEN 列表查询带 `favorite=1`，THEN 仓储过滤只返回已收藏会话；参数非法值整单 `40000`。
  - AC-5.1：`ma-session-console.test.ts` 断言 `favorite=1/0` 归一与非法值抛错；路由测试断言解析值逐字透传进 `ListMaSessionsFilter`；方言谓词真实命中在 D2 裁定前记 blocked 分项（离线 mock 不证明谓词）。
- **FR-6**：WHEN 判定「增」动词，THEN 结论为运行时写入面唯一权威、管理台无新建入口（当前 blocked：D1 待裁定）。
  - AC-6.1：证据记 `enterprise/packages/db-schema/src/schema/ma-sessions.ts` 头注与管理台路由只有 GET/PATCH/DELETE 导出面（以路由模块导出键断言钉死集合读面之外仅 PATCH/DELETE，无 POST）；D1 裁定「允许代建」前本分项恒为 blocked。
- **FR-7**：WHEN 判定「分享」动词，THEN 结论为 ED-021 门户分享唯一权威、管理台不自创授权或链接（当前 blocked：D3 待裁定）。
  - AC-7.1：证据记 ED-021 存储段与分享创建路由锚点（第 2 节），并以 `enterprise/apps/admin-console/src/app/api/admin/ma-sessions/__tests__/routes.test.ts` 断言管理台会话路由无分享端点导出（与 FR-6 的导出面断言同组执行）；真实分享-撤销链证据归 ED-021 与 5.5 现场协议，不在本条离线面冒充。
- **NFR-1**：租户与权限不放松：三个端点（含新增两写端点）全部先过现行守卫并以守卫租户为唯一租户来源，非授权请求仓储零调用、响应不泄露他租户存在性。
  - AC-NFR1.1：路由测试对 LIST/详情/PATCH/DELETE 各设守卫拒绝用例，断言短路响应与仓储 mock 零调用。
- **NFR-2**：不造面门：零迁移、零新错误码、零新权限名、零依赖变更；运行时字段与事件/工作项表零写入面；差异清单全部落在第 9 节允许范围内。
  - AC-NFR2.1：以 `git diff --name-only` 核对变更文件集与第 9 节逐字一致且无依赖清单变更；路由测试以未知键用例佐证白名单（见 FR-2 的 AC）。
- **NFR-3**：不冒充面：门户属主 CRUD（ED-079）、门户冻结分享（ED-021）、网关流水（ED-105）与未实现的方言谓词证据不得挪用为管理台按智能体结论；真实租户分项未取证时整条上限 blocked。
  - AC-NFR3.1：验收逐分项核对证据层级（路由合成面/纯函数面/方言谓词/真实租户面），越级表述的证据记该分项 blocked。

## 7. 测试命令

运行前准备：离线部分需 `enterprise/` 已装依赖（工作目录 `enterprise/`），全程仓储 mock 与合成行数据，不连真实库、不启服务。现场部分（5.5，D1/D3 裁定后）另需真实租户管理员账号与三来源测试会话，凭据只经运维侧提供不写进仓库。

```bash
pnpm --filter @agenticx/app-admin-console exec vitest run src/app/api/admin/ma-sessions/__tests__/routes.test.ts src/lib/__tests__/ma-session-console.test.ts && pnpm --filter @agenticx/iam-core exec vitest run src/repos/__tests__/ma-sessions-admin-write.test.ts
```

### 7.1 完成判定

- 判定命令：`pnpm --filter @agenticx/app-admin-console exec vitest run src/app/api/admin/ma-sessions/__tests__/routes.test.ts src/lib/__tests__/ma-session-console.test.ts && pnpm --filter @agenticx/iam-core exec vitest run src/repos/__tests__/ma-sessions-admin-write.test.ts`
- 说明：本命令在仓库根目录的 `enterprise/` 子目录下执行（`pnpm --filter` 的解析以工作区根为准，实施时先核对输出路径再运行）。退出码为 0 只证明离线合成面六项分项（查、改、删、收藏标记、收藏解析与透传、边界导出面）成立；因增、分享、方言谓词真实命中与真实租户面仍 blocked，整条结论上限 `blocked` 并分段记账，直至准入裁定（D1 至 D5）、方言谓词落地并完成 5.5 现场核对后才可按 C-01 记 `passed`。

## 8. 回滚方式

删除新增写缝文件、新导出行、两写端点导出、收藏解析与面板动作、公开投影两字段及对应测试追加即完成代码回滚；本条零迁移、无新表与新列，回滚无数据面负担，但已归档会话的 `archived_at/status` 与已写收藏键不会随代码回滚自动还原——回滚记录须列出受影响的合成会话标识并以受控数据修正处置（真实环境须另行审批），代码回滚声明中不得声称数据已还原。现场证据与 C-01 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，全部限于 06-platform（WT06）面：

```text
enterprise/packages/iam-core/src/repos/ma-sessions-admin-write.ts
enterprise/packages/iam-core/src/repos/__tests__/ma-sessions-admin-write.test.ts
enterprise/packages/iam-core/src/repos/ma-sessions-read.ts
enterprise/packages/iam-core/src/index.ts
enterprise/apps/admin-console/src/app/api/admin/ma-sessions/[sessionId]/route.ts
enterprise/apps/admin-console/src/app/api/admin/ma-sessions/route.ts
enterprise/apps/admin-console/src/app/api/admin/ma-sessions/shared.ts
enterprise/apps/admin-console/src/app/api/admin/ma-sessions/__tests__/routes.test.ts
enterprise/apps/admin-console/src/lib/ma-session-console.ts
enterprise/apps/admin-console/src/lib/__tests__/ma-session-console.test.ts
enterprise/apps/admin-console/src/components/managed-sessions/ManagedSessionsPanel.tsx
enterprise/apps/admin-console/src/components/managed-sessions/ManagedSessionDetail.tsx
```

- 不得碰的文件或函数：全部读投影语义（`listMaSessions/getMaSession/listMaSessionEvents/listMaWorkItems` 的既有过滤与投影口径，只允许第 5.1 节的 `favorite` 过滤增量）、运行时写入面（agent-runtime 与 `ma_sessions` 表结构、迁移与索引）、门户面全部文件（ED-079 历史链、ED-021 分享存储与路由只读引用）、网关计量面（ED-105 trace 链路）、事件与工作项表的一切写路径、`ManagedSessionsPanel` 的分页/来源/状态既有面。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录（第三批 B）

- 决策记录（2026-12-15 第三批B用户确认）：队列准入通过（中标后9项全部提前准入），本计划头部准入闸门解除；D1 增默认禁管理台代建（blocked）、D2 收藏默认租户内单标记存 metadata、D3 分享默认不提供管理台动作、D4 写端点复用 audit:read:all、D5 归档后默认无恢复端点，按计划提案口径实施，如需变更另行裁决。

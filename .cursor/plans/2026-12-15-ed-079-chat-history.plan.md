# ed-079-chat-history

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `cb6470cbeb5b18e0a12b88bb4426c420a6430a28`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。2026-12-15 独立审查退修：本版补上显式 opt-in 隔离、真实客户端链、专用一次性库三项强制设计，并取消对未知根因的生产修复的预授权。2026-12-15 二审：隔离收敛为仅一份专用配置加非默认后缀文件（不新增或修改任何默认配置），现场证据按 C-01 绑定当前完整提交 SHA 并须独立验收人实际核对。

---

## 1. Goal

普通网页用户在真实浏览器中完成两轮对话后，刷新页面并从历史列表重开同一会话、继续第三轮，第三轮发出的请求携带前两轮上下文且结果落回同一会话；整条链在进程重启后仍成立。

## 2. 根因与证据

对应主规划 G-03（子规划清单中 ED-079「WT04 多轮历史续聊」，W1a，无前置依赖）；网页线复核文件 `../wave0/04-review.md`（相对本工作目录，即 `agx-ed/wave0/04-review.md`）第 7 行明确：079 以普通多轮会话、历史重开及续聊为准，深度调研续写不足以替代。主规划第 7 节「风险与对策」定下验证型条目的口径：只补可维护的回归测试，不制造空提交。当前缺口有三层：真实持久化没有真实证据、网页客户端重开续聊没有端到端证据、集成测试若放进默认测试入口会污染日常套件：

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 普通会话链路已存在：建会话、追加消息、按序读回、列表分页均有实现 | `enterprise/apps/web-portal/src/lib/chat-history.ts` 的 `store()`、`createChatSession`、`getChatSessionMessages`、`appendChatMessages`、`listChatSessionsPage` | 26、60、69、75、54 |
| 存储层按租户加用户限定归属，列表只返回已有消息的会话，消息按创建时间再按 id 升序返回 | `enterprise/apps/web-portal/src/lib/chat-history/sql-store.ts` 的 `ownedSession`、`listChatSessions`、`getChatSessionMessages`、`appendChatMessages`、`syncAuthUser`（连接串为空时直接返回，不写用户行） | 210、235、344、553、813 |
| Web 端历史选中入口是 `WorkspaceShell` 的 `onSelectSession`，它调用 store 的 `switchSession`；后者先要求已完成水合，再拉远端消息，未水合时只改当前会话不发请求 | `enterprise/apps/web-portal/src/components/WorkspaceShell.tsx` 的 `onSelectSession`；`enterprise/features/chat/src/store.ts` 的 `switchSession` 与内部 `portalHistory.getMessages(sessionId)` 调用 | 238；1902、1937 附近 |
| `sendMessage` 在草稿会话上先建真实会话，出站请求由 `toSdkRequest` 以本会话已有消息加本轮新消息构成，落盘走同一 `portalHistory` 单例的 `appendMessages` | `enterprise/features/chat/src/store.ts` 的 `sendMessage`、`toSdkRequest`、`persistAppendMessages`、`portalHistory` 常量；`enterprise/packages/sdk-ts/src/chat/client.ts` 的 `ChatClient` 接口（仅 `sendMessage`、`stream`、`cancel`） | 2127、429、861、802；全文 8 行 |
| 现有客户端测试已有可复用的模型桩形态：记录 `ChatRequest` 并逐块 yield 文本再以 `done` 收尾；但其历史通道仍是假 HTTP，未连真实数据库 | `enterprise/features/chat/src/store.history.test.ts` 的 `HistoryTestClient` 与 `okSessions`、`okMessages` | 38、63 |
| 现有存储层与 HTTP 路由测试均为替身，不证明真实落盘 | `enterprise/apps/web-portal/src/lib/chat-history/append-idempotent.test.ts` 的 `createFakeClient`；`enterprise/apps/web-portal/src/app/api/chat/sessions/route.test.ts` 对存储门面的 `vi.mock` | 9；17 |
| web-portal 无任何 vitest 配置文件，`package.json` 的 `test` 脚本直接跑裸 `vitest run`；Vitest 默认包含规则只收集 `.test.` 或 `.spec.` 后缀文件，故日常套件的收集与超时行为完全由平台默认决定，任何新增默认配置都会改变全部日常测试的运行参数 | `enterprise/apps/web-portal/package.json` 的 `scripts.test` 与 `devDependencies.vitest`；目录内无 vitest 配置文件（已核对） | 13、56 |
| 非生产环境缺连接串时配置解析会回落到本机默认 PostgreSQL（5432 端口、名为 agenticx 的库，见 `config.ts` 第 19 行常量），测试不设防会误连开发库 | `enterprise/packages/iam-core/src/database/config.ts` 的 `DEFAULT_PG_URL`、`resolveDatabaseConfig` | 19、26 |
| 表结构与种子顺序：会话与用户均外键到租户；租户必填 `id`、`code`、`name`，`plan` 与时间戳有默认值；用户经 `syncAuthUser` 只写 `id`、`tenant_id`、`dept_id`、`email`、`display_name`、`password_hash`、`status` 七列，其余列有默认值 | `enterprise/packages/db-schema/src/schema/tenants.ts`、`users.ts`、`chat-sessions.ts`；`enterprise/packages/db-schema/src/schema/_shared.ts` 的 `auditColumns`；`sql-store.ts` 的 `syncAuthUser` | 4、7、7；5；813 |
| web-portal 已声明 `pg` 驱动依赖，测试可直接以显式连接串构造 `pg.Pool`，与门面共用同一方言适配器入口（`postgresql.ts` 亦从 `pg` 导入 `Pool`） | `enterprise/apps/web-portal/package.json` 的 `dependencies.pg`；`enterprise/apps/web-portal/src/lib/chat-history/postgresql.ts` 的 `pool()` | 依赖段；13 |

结论：本条为验证型实施，只做三件可核验的事。第一，用一份专用 vitest 配置配合非默认后缀文件名把集成测试隔离到显式专用命令，不新增或修改任何默认配置，日常裸 `vitest run` 永不收集它们。第二，在一次性专用测试库上分两层取证：存储层与 HTTP 层证明真实落盘；新增一层经真实产品客户端代码（`hydrateSessions`、`switchSession`、`sendMessage`、真实 history-client）以网页用户路径完成两轮、状态重置后重开、第三轮续聊。第三，真实浏览器现场检查（含开发服务器进程重启）单独留证，与自动测试分开记账，证据按 C-01 规则绑定当前完整提交 SHA；缺当前提交的现场证据、证据为空占位或未经独立验收人实际核对，均不得报通过。连接池重置只证明新连接能读到已提交数据，不等价于进程外重启，本计划任何一处不得把池重置表述为进程重启。

## 3. In scope / Out of scope

### In scope

- 新增唯一一份专用配置 `enterprise/apps/web-portal/vitest.integration.config.ts`：`include` 精确列出三个非默认后缀的集成测试文件，只在显式 `--config` 调用时生效；不新增、不修改任何默认 vitest 配置，日常收集与超时行为零改动（见 5.1）。
- 新增共享种子与环境门助手 `enterprise/apps/web-portal/src/lib/chat-history/ed079-integration-helper.ts`：环境变量守卫（强制专用库名、防误连默认库）、以显式连接串建池、租户与用户种子、按本轮记录清理（见 5.2）。
- 新增存储层集成测试 `enterprise/apps/web-portal/src/lib/chat-history/ordinary-multiturn-persistence.ed079.integration.ts`：只证明门面层真实落盘与新连接读回、幂等重放、异用户不可见，不再冒充网页重开（见 5.3）。
- 新增 HTTP 层集成测试 `enterprise/apps/web-portal/src/app/api/chat/sessions/ordinary-history-http.ed079.integration.ts`：只模拟登录会话来源，经真实路由与真实存储完成建会话、两轮追加、列表与消息读回、异用户 404（见 5.4）。
- 新增客户端链集成测试 `enterprise/apps/web-portal/src/lib/chat-history/ordinary-client-chain.ed079.integration.ts`：以真实 store 与真实 history-client 经 fetch 分发到真实路由、真实数据库，完成两轮发送、客户端状态重置、水合后历史选中重开、第三轮发送且出站携带前文、落回同一会话（见 5.5）。
- 真实网页现场检查一份：按 5.6 的手工步骤在真实浏览器与真实开发服务器进程上操作，证据存 `.rdflow/local/enterprise-delivery/ED-079/<当前完整提交SHA>/onsite-evidence.md` 及同目录截图，不进仓库代码（见 5.6）。

### Out of scope

- 一切生产代码修复：本版不预授权任何未知根因的生产改动。集成测试在基线复现失败时立即停工，按 5.7 修订计划（写清根因文件、改法与新验收项），用户确认后再实施；在此之前下列生产文件全部只读：`sql-store.ts`、`chat-history.ts`、两处 sessions 路由、`chat-history-http.ts`、`enterprise/features/chat/src/store.ts`、`enterprise/features/chat/src/history-client.ts`。
- 桌面端与 Electron（`desktop/` 全部）、跨端同一任务联验、手机网页与原生客户端验证；归 ED-078、ED-081、ED-062、ED-072 至 ED-074 的后续波次。
- 深度调研续写：不使用深度调研的续写、恢复、继续接口，不以深度调研消息代替普通多轮会话证据。
- 自动测试层面的真实模型生成：客户端链测试中模型流以记录型桩代替（形态复用现有 `HistoryTestClient`），只验证出站上下文与落盘，不验证模型回复质量；真实模型的一轮回复只在 5.6 现场检查中发生。
- 工作空间切换下的会话归属：异用户不可见在本计划内验证；同一账号切换两个工作空间的列表归属归 ED-080。
- 分身、群聊与项目房间会话、MySQL 真实库联验、会话删除与恢复、置顶、重命名、消息反馈保留：均不在本计划验收内，生产代码不得借本计划改动。
- 主规划第 3.2 节非目标继续有效：不改无关默认值、不复制客户资产、不以替身冒充实测（三个新集成测试中，除登录会话来源与客户端链的模型桩外不得模拟存储层、history-client、store 与路由）、不预建原生应用。

## 4. 契约引用

实现主规划冻结契约 C-01（交付记录），字段与取值原样照抄，不新增任何线上字段或接口：

- 记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-079`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。
- 本条的 `passed` 还必须同时满足：现场证据位于与本条记录同规的 `.rdflow/local/enterprise-delivery/ED-079/<当前完整提交SHA>/` 目录（SHA 为验收时当前 HEAD 的完整值，旧 SHA 目录下的证据不得计入本轮）、证据非空且含 5.6 规定的机检标记、独立验收人已实际打开证据与截图逐项核对。自动测试可以先单独运行，但自动测试全绿不等于 `passed`；缺当前 SHA 证据、证据为空占位或未经独立核对时只能记 `blocked`，`reason` 写明所缺项，不得报 `passed`。
- 本子规划不实现 C-02（跨端对齐任务旁文件）与 C-03（目标环境旁文件）：跨端比对留待 W1b，不在本计划内生成 `task.json` 或 `environment.json`。

复用现有接口与错误码（原样，不新造）：

- `GET /api/chat/sessions`（可带 `limit` 与 `cursor` 分页参数）、`POST /api/chat/sessions`、`GET /api/chat/sessions/:sessionId/messages`、`POST /api/chat/sessions/:sessionId/messages`；成功响应体含 `code: "00000"` 与 `data`，列表分页含 `next_cursor`。
- 错误码沿用 `chat-history-http.ts` 现有取值：未登录 `40101`、无权限 `40301`、不存在 `40401`、参数错误 `40001`、冲突 `40901`、服务端错误 `50001`。
- 消息追加幂等字段沿用现有约定：`operation_id` 必须为 ULID、`payload_hash` 必须为 64 位十六进制 SHA-256、`replace_all` 为布尔量，见消息路由 `POST` 的校验段。

## 5. 改动清单

### 5.1 专用 vitest 配置（新增，仅一份）

- 位置：`enterprise/apps/web-portal/vitest.integration.config.ts`（全计划唯一新增的配置文件）。
- 改之前：web-portal 无任何 vitest 配置，裸 `vitest run` 按平台默认包含规则只收集 `.test.` 或 `.spec.` 后缀文件，超时与收集行为均为默认。
- 改之后：不新增、不修改任何默认配置（不创建 `vitest.config.ts`，不改他人包内既有配置），隔离只靠「非默认后缀文件名 + 一份专用配置」：
  1. 三个集成测试文件统一使用不含 `.test` 与 `.spec` 的后缀 `.ed079.integration.ts`，因此不匹配 Vitest 默认包含规则，日常裸 `vitest run` 永不收集它们，日常测试的超时与发现行为保持现状零改动。具体文件见 5.3、5.4、5.5 标题路径，实施时文件名逐字照抄，禁止改回 `.integration.test.ts`。
  2. 唯一专用配置写为 `defineConfig({ test: { environment: "node", testTimeout: 60000, hookTimeout: 60000, include: ["src/lib/chat-history/ordinary-multiturn-persistence.ed079.integration.ts", "src/app/api/chat/sessions/ordinary-history-http.ed079.integration.ts", "src/lib/chat-history/ordinary-client-chain.ed079.integration.ts"] } })`，即 `include` 精确列出上述三个文件、不使用通配符扩大范围。`environment: "node"` 与 feature-chat 既有 store 测试的运行环境一致；60000ms 超时只作用于专用运行，日常运行的默认超时不受任何影响。
  3. 只有显式带 `--config vitest.integration.config.ts` 时本配置生效；include 中任一文件被改名或删除、或命令行另给不匹配的过滤词时，vitest 以「无测试文件」非零退出，该行为在第 6 节 NFR-2 中作为必测断言，不得用 `passWithNoTests` 放行。
  4. 三个文件每个都必须有实际执行的断言：各自至少一组 `describe`/`it` 用例，在专用配置下真实运行环境门与 5.3、5.4、5.5 规定的期望断言链；禁止空文件、只有 `describe` 没有 `it`、或全程 `skip` 的文件。专用命令运行输出须逐个列出三个文件名并汇总为三个测试文件全部通过，缺任一文件或其断言未执行都按下节判定记失败。
  5. 工作目录：一切 vitest 命令均从 `enterprise/` 目录出发，以 `pnpm --filter @agenticx/app-web-portal exec vitest run ...` 执行；`pnpm exec` 的进程工作目录是包目录 `enterprise/apps/web-portal`，专用配置与三份测试均以包目录为根解析相对路径。实施时先在准备步骤运行 `pnpm --filter @agenticx/app-web-portal exec pwd` 核对输出为该包目录再继续。

### 5.2 `enterprise/apps/web-portal/src/lib/chat-history/ed079-integration-helper.ts`（新增，共享助手）

- 位置：新文件全文，静态导入 `pg` 的 `Pool` 类型与构造器（web-portal 已声明 `pg` 依赖）、`ulid` 包；助手内对存储门面一律动态导入，保证文件被 import 时不触发任何数据库连接。
- 改之前：无共享种子逻辑；三份集成测试若各写一遍环境门，必然漂移。
- 改之后：助手只导出以下四组能力，三份集成测试共同使用，禁止在用例内另行拼连接串：
  1. `requireEd079DatabaseUrl()`：读取 `process.env.ED079_DATABASE_URL` 并去空白；为空、无法解析为 URL、协议不是 `postgresql:` 或 `postgres:`、库名不以 `ed079_test` 结尾（正则 `ed079_test$`）、或解析结果与默认库三元组完全相同（主机为 `127.0.0.1` 或 `localhost`、端口为空或 `5432`、库名为 `agenticx`）时一律 `throw new Error("ED079_DATABASE_URL 未设置或不合规：ED-079 集成测试必须指向库名以 ed079_test 结尾的一次性专用测试库，拒绝连接默认库")`。库名后缀与默认库元组双重守卫缺一不可，前者防误填任意其他库，后者防误填默认库别名。
  2. `applyEd079Env(url)`：执行 `process.env.DATABASE_URL = url; process.env.DATABASE_DIALECT = "postgresql";` 后返回该连接串。此步必须发生在任何门面查询之前；理由是 `syncAuthUser` 在连接串为空时直接返回（`sql-store.ts:814`），且门面每次调用都会经 `resolveDatabaseConfig()` 重新读取环境变量，所以先设环境后首次查询即可生效。
  3. `seedEd079Run(url)`：用显式连接串建 `pg.Pool`；生成本轮专用 `tenantId`、`userId`、`otherUserId` 三个 ULID；先查 `select id from tenants where id = $1` 断言无行（防碰撞），再执行 `insert into tenants (id, code, name) values ($1, $2, $3)`，`code` 取 `ed079-` 加 `tenantId` 后 10 位，`name` 取 `ED-079 integration`——`plan`、`created_at`、`updated_at` 由表默认值填充（`tenants.ts` 与 `_shared.ts` 的 `auditColumns`）；随后动态导入门面并调用 `syncAuthUserToDatabase` 写入主用户与异用户两行（完整 `AuthUser` 字段：`email` 为 `ed079-<id 后 10 位>@example.invalid`、`displayName` 为 `ED-079 user`、`passwordHash` 为固定假哈希 `ed079-test-hash`、`mustChangePassword` 为 `false`、`status` 为 `active`、`failedLoginCount` 为 0、`scopes` 为空数组）；返回 `{ pool, tenantId, userId, otherUserId, ctx, otherCtx }`，其中 `ctx` 与 `otherCtx` 为 `{ tenantId, userId }` 形态。
  4. `cleanupEd079Run(pool, tenantId, userIds, sessionIds)`：严格按外键方向删且每条删除都带本轮限定条件：`delete from chat_history_operations where tenant_id = $1 and session_id = any($3::text[])`、`delete from chat_messages where tenant_id = $1 and session_id = any($3::text[])`、`delete from chat_sessions where tenant_id = $1 and id = any($3::text[])`、`delete from users where tenant_id = $1 and id = any($2::text[])`、`delete from tenants where id = $1`（前三条参数顺序固定为租户、用户数组、会话数组，实施时以同一次调用内部的绑定为准）；最后 `select count(*) from tenants where id = $1` 断言为 0 后才算清理完成。禁止无条件全表删除，禁止按用户名或时间范围删除；`sessionIds` 为空数组时跳过前三条（仍执行 users 与 tenants 删除），数组元素由各用例把本轮经任意路径创建的会话 id 逐个登记传入。
  5. 一次性专用库与迁移边界：助手与三份用例内禁止出现任何迁移或 DDL（不执行 drizzle-kit、不发 `create table`/`alter table`）；目标库须由操作者在准备步骤就位并完成迁移（见第 7 节），其库名必须以 `ed079_test` 结尾。目标库缺少表时首次查询即以数据库错误非零退出，按 C-01 记失败并停工处理，不得在测试内自动补迁移放行。

### 5.3 `enterprise/apps/web-portal/src/lib/chat-history/ordinary-multiturn-persistence.ed079.integration.ts`（新增，存储层）

- 位置：新文件全文；被测锚点为 `enterprise/apps/web-portal/src/lib/chat-history.ts` 的 `createChatSession`、`appendChatMessages`、`getChatSessionMessages`、`listChatSessions` 与助手 5.2。
- 改之前：无真实数据库的普通多轮测试；重开只能靠内存假客户端，不构成证据。
- 改之后：`beforeAll` 第一步调用助手 `requireEd079DatabaseUrl()` 与 `applyEd079Env(url)`，再 `seedEd079Run(url)` 取种子并动态导入门面；任何守卫抛错即整文件失败（退出码非 0），禁用 `describe.skipIf` 与 `test.skip`。用例只证明存储层四件事，不宣称网页重开：
  1. `createChatSession(ctx, { title: "New chat" })` 建会话并把 id 登记进本轮 `sessionIds`；本地工厂造两轮四条消息（id 为新 ULID，`created_at` 固定递增 `2026-12-15T01:00:00.000Z` 至 `01:00:03.000Z`，内容依次为 `ED079 第一轮问题`、`ED079 第一轮回答`、`ED079 第二轮问题`、`ED079 第二轮回答`，assistant 的 `model` 写 `ed079-stub-model`），每轮一次 `appendChatMessages` 并传本轮 `operationId`（新 ULID）与 `payloadHash`（对该轮两条消息的 `id+role+content+created_at` 拼接串做 SHA-256）。
  2. 调用 `__resetChatHistoryDbForTests()` 结束连接池后，以全新查询调用 `listChatSessions(ctx)` 断言存在该会话且 `message_count` 为 4，再调用 `getChatSessionMessages` 断言 4 条顺序与内容逐条一致。池重置在此只证明已提交行可被新连接读回，文案上禁止称其为进程重启或页面重开。
  3. 以第二轮相同 `operationId` 与 `payloadHash` 重放一次，断言仍为 4 条且 id 集合不变。
  4. 以异用户 ctx 断言 `getChatSessionMessages` 抛门面导出的 `ChatHistoryNotFoundError` 且列表不含该 id。`afterAll` 把 `sessionIds` 与两个 userId 交给助手 `cleanupEd079Run`，失败抛错不吞。

### 5.4 `enterprise/apps/web-portal/src/app/api/chat/sessions/ordinary-history-http.ed079.integration.ts`（新增，HTTP 层）

- 位置：新文件全文；被测锚点为本目录 `route.ts` 的 `GET`、`POST` 与 `../[sessionId]/messages/route.ts`、`../[sessionId]/route.ts` 的 `GET`、`POST`。
- 改之前：HTTP 层只有整体模拟存储门面的分页测试，没有经真实存储的完整链路。
- 改之后：`vi.mock` 只允许 `../../../../lib/session` 的 `getSessionFromCookies` 与 `passwordChangeRequiredResponse` 两项（经 `vi.hoisted` 持可变返回值，默认返回 5.2 种子主用户的 `{ tenantId, userId, mustChangePassword: false }`）；严禁 mock `../../../../lib/chat-history`。`beforeAll` 顺序固定为先助手环境门与设环境、再种子、最后校准会话桩为本轮用户。主链经真实路由函数逐步断言：
  1. `POST /api/chat/sessions` 请求体 `{ title: "New chat" }`，断言 200 且 `data.session.id` 符合 ULID 正则 `^[0-7][0-9A-HJKMNP-TV-Z]{25}$`，id 登记入本轮 `sessionIds`。
  2. 两轮 `POST /api/chat/sessions/:sessionId/messages`，请求体 `{ messages: [userMsg, assistantMsg], replace_all: false, operation_id, payload_hash }`，字段与时间同 5.3 第 1 步、内容换为 `ED079 HTTP 第一轮问题` 起的四条，断言每次 200 且 `code` 为 `00000`。
  3. `GET /api/chat/sessions?limit=40` 断言 `data.sessions` 含该 id 且 `message_count` 为 4；`GET /api/chat/sessions/:sessionId/messages` 断言 `data.messages` 4 条的角色与内容序列一致。此步是以新 HTTP 请求读回存储层结果，不冒充浏览器页面重开。
  4. 会话桩切异用户再读消息，断言 404 且 `error.code` 为 `40401`；切回主用户复读断言仍为 4 条。`afterAll` 经助手清理本轮记录。

### 5.5 `enterprise/apps/web-portal/src/lib/chat-history/ordinary-client-chain.ed079.integration.ts`（新增，客户端链）

- 位置：新文件全文；被测的是产品客户端原路径：`enterprise/features/chat/src/store.ts` 的 `hydrateSessions`、`switchSession`（1902 行，内部在约 1937 行调用 `portalHistory.getMessages`）、`sendMessage`（2127 行，内经 `toSdkRequest` 构建出站请求）；历史通道使用该包真实的 `createPortalChatHistoryClient`（`enterprise/features/chat/src/history-client.ts:182`），不直接调用门面的 `appendChatMessages` 冒充发送。
- 改之前：客户端的发送、重开、续聊只被假 HTTP 测试驱动过（`store.history.test.ts`），与真实存储从未在一条链上会合。
- 改之后：本文件是本条的核心验收，结构与禁令写死如下，任何一步偷换成直塞消息即视为造假、验收不通过：
  1. 允许的替身只有两处：登录会话来源（同 5.4 的 `vi.mock`，路由函数与客户端 fetch 都经它取本轮用户）；模型流桩（形态逐字复用 `store.history.test.ts:38` 的 `HistoryTestClient`：`sendMessage` 记录 `ChatRequest` 并按调用次序返回预置回复标记、`stream` 逐块 yield `{ requestId, done: false, delta }` 后以 `{ requestId, done: true }` 收尾、`cancel` 为空实现；三轮预置 delta 依次为 `ED079 客户端第一轮回答`、`ED079 客户端第二轮回答`、`ED079 客户端第三轮回答`）。禁止 mock：store、history-client、门面、路由函数、`fetch` 的响应内容（fetch 只做转发，见下）。
  2. fetch 转发：`beforeAll` 环境门与种子完成后，把 `globalThis.fetch` 替换为转发函数并保存原值供 `afterAll` 还原。转发函数按请求路径分发到已直接导入的真实路由函数并返回其 `Response`：`GET`/`POST /api/chat/sessions` 到本目录同级会话集合路由，`GET`/`PATCH`/`DELETE /api/chat/sessions/:sessionId` 到单会话路由，`GET`/`POST /api/chat/sessions/:sessionId/messages` 到消息路由；路由参数以 `Promise.resolve({ sessionId })` 传入；未命中路径返回 404 的 JSON 响应。客户端发出的相对路径在转发内拼 `http://localhost` 前缀构成完整请求。门面只允许在最后的落盘核对与清理登记中以只读 `GET` 语义使用（经转发后的消息 `GET`），用例中途禁止以门面写接口代替任何一轮发送。
  3. 新客户端状态重置：文件内写 `resetChatStoreToFreshClient()` 助手，以 `useChatStore.setState` 按 `store.history.test.ts` 的 beforeEach 初始键集（约第 71 行起）逐键写回空状态：`sessions`、`messages` 为空数组，`activeSessionId`、`draftSessionId` 为空，`hydrated`、`historyListLoaded` 为 `false`，游标为空，流状态为 `idle`。该重置只清空内存状态，模拟新进程页面的首次装载；它不等价于操作系统进程重启，进程级证据只认 5.6。
  4. 第一、第二轮真实发送：重置后先 `await useChatStore.getState().hydrateSessions()`（`switchSession` 未水合分支只改当前会话、不拉消息，故必须先水合），断言 `hydrated` 为真且会话列表为空；再以同一模型桩实例先后两次 `sendMessage(stub, { content: <轮次问题>, tenantId, userId })`。首轮走草稿认领自动建真实会话的既有路径。第二轮前不重置状态。每次发送后用 `vi.waitFor`（超时 15000ms）轮询经转发 fetch 的消息 `GET`，直至该会话消息数分别达到 2 与 4；轮询读函数必须走转发 fetch 调真实消息路由，不查库内表、不调门面写接口。
  5. 重开段：取第一轮实际落成的真实 `sessionId` 登记入本轮列表；再次 `resetChatStoreToFreshClient()` 并 `hydrateSessions()`，断言会话列表中出现该 id（列表是经真实 history-client 分页拉取、真实路由查真实库得到的）；随后执行与历史面板选中同路的动作 `await useChatStore.getState().switchSession(sessionId)`——该调用正是 `WorkspaceShell.tsx:238` 的 `onSelectSession` 与历史面板行按钮最终落到的 store 动作。断言 `activeSessionId` 等于该 id，且 store 中该会话消息为 4 条、角色与内容序列与第二轮结束时一致。
  6. 第三轮续聊与出站上下文：以同一模型桩 `sendMessage(stub, { content: "ED079 客户端第三轮问题", tenantId, userId })`；断言桩记录的第三个 `ChatRequest` 的 `sessionId` 等于同一真实会话 id，且其 `messages` 内容序列恰为 `[第一轮问题, 第一轮回答, 第二轮问题, 第二轮回答, 第三轮问题]` 五项（出站由 `toSdkRequest` 以本会话已有消息加新消息构成，见 `store.ts:429` 与 `sendMessage` 内 `nextSessionMessages` 拼装）；随后轮询消息 `GET` 至 6 条，断言顺序正确、仍是同一 `sessionId`，且门面列表中该用户会话总数仍为 1（未另建会话）。`afterAll` 还原 fetch 并经助手清理本轮记录。

### 5.6 真实网页现场检查（人工证据，与自动测试分开记账）

- 位置：证据文件 `.rdflow/local/enterprise-delivery/ED-079/<当前完整提交SHA>/onsite-evidence.md` 与同目录截图文件，不新增任何仓库文件。`<当前完整提交SHA>` 为留证当时 `git rev-parse HEAD` 的完整值（40 位十六进制），与 C-01 记录目录的绑定规则一致；旧提交 SHA 目录下先已留存的同名证据不得复制或改名计入本轮，本轮必须在新 SHA 目录下重新留证。
- 改之前：没有任何真实浏览器与真实进程参与的证据；池重置与内存状态重置都曾被误述为重启。
- 改之后：操作者（验证人安排，非实施者本人单独勾选）按以下顺序在一次性专用库的真实门户上操作并逐项留痕；前置条件是该一次性环境已配好可用的模型提供方与本轮测试账号，缺一即在本项记 `blocked` 并停止报结论，不得用假模型顶替现场轮次：
  1. 启动专用库与迁移好的门户开发服务（`pnpm --filter @agenticx/app-web-portal dev`，端口 3000），以本轮测试账号登录普通聊天页，记启动时间与进程标识摘要。
  2. 连续发送两轮真实问题并收到真实回复（文案用 `ED079 现场第一轮问题`、`ED079 现场第二轮问题`，回复内容不预设、只记录已收到回复的事实）。
  3. 整页硬刷新浏览器，从历史列表选中该会话重开，确认页面显示前两轮的四个气泡，截图存证并在证据文件登记文件名；随后发送第三轮 `ED079 现场第三轮问题（续聊）`，确认回复出现且出站上下文在服务端按同一会话续接（以页面会话标识未变、历史中仍为同一条记录为准）。
  4. 完全停止开发服务进程并重新启动（进程级重启，禁止以池重置或页面刷新代替），再次登录、硬刷新、从历史重开同一会话，确认六个气泡齐全，截图存证。
  5. 证据文件逐行对应 1 至 4 登记：每步时间、会话 id（完整 ULID，可公开于本地证据）、截图文件名、结果勾选；不写任何凭据、连接串或业务数据。证据文件正文必须逐字包含机检标记 `ED079 现场第三轮问题（续聊）` 与 `进程重启` 各至少一次（对应第 3、4 步的登记行），仅有标题或空占位段落的文件不算完成。操作者自填记录不直接生效：独立验收人（主规划 W1a 验收门指定者）必须实际打开证据文件与全部截图逐项核对步骤 1 至 4 的时间顺序、会话标识一致性与进程重启记录，并在 C-01 记录中留核对结论。缺任一步骤、缺截图、缺重启记录、缺机检标记或未经验收人实际核对时，本节视为未完成，ED-079 结论上限为 `blocked`。

### 5.7 失败即停工修订（取代原条件性修复条款）

- 位置：本节为流程约束，无对应代码文件。
- 改之前：旧版计划预授权「复现失败可改六个生产文件」。
- 改之后：本版删除该预授权。任何集成测试或现场检查在基线 `cb6470cbe` 上失败时，实施者立即停止、保留脱敏失败输出，并修订本计划：写清失败断言、定位到具体生产文件与函数、拟改行为与新增验收项，经用户确认后才允许动生产代码。未修订前，第 9 节允许范围之外的生产文件一律不得修改，已在允许范围内的配置文件与测试文件也不得借机夹带生产逻辑变更。

## 6. FR / NFR / AC

- **FR-1**：WHEN 以门面在同一上下文连续追加两轮共四条普通消息，THEN 结束连接池后以新查询经 `listChatSessions` 找到该会话（`message_count` 为 4）并经 `getChatSessionMessages` 读回四条，顺序、角色、内容与写入一致。
  - AC-1.1：`enterprise/apps/web-portal/src/lib/chat-history/ordinary-multiturn-persistence.ed079.integration.ts` 的存储层用例在 `__resetChatHistoryDbForTests()` 后断言列表条目与四条消息的 `role`、`content`、`created_at` 递增关系。
- **FR-2**：WHEN 以相同 `operation_id` 与相同 `payload_hash` 重放已成功的第二轮追加，THEN 消息总数仍为四条且 id 集合不变。
  - AC-2.1：`enterprise/apps/web-portal/src/lib/chat-history/ordinary-multiturn-persistence.ed079.integration.ts` 的幂等段重放后断言长度为 4 且 id 集合与重放前相等。
- **FR-3**：WHEN 网页用户在客户端内完成两轮真实发送，随后客户端状态被重置为全新装载并从历史选中同一会话（`hydrateSessions` 后 `switchSession`），THEN 在发送第三轮之前页面 store 中该会话已恢复四条历史消息。
  - AC-3.1：`enterprise/apps/web-portal/src/lib/chat-history/ordinary-client-chain.ed079.integration.ts` 的重开段在重置与 `switchSession(sessionId)` 后断言 `activeSessionId` 等于目标会话且该会话消息为四条、内容序列与落盘一致。
- **FR-4**：WHEN 已重开历史会话并由真实客户端 `sendMessage` 发出第三轮，THEN 模型桩收到的 `ChatRequest.sessionId` 仍是同一会话、`messages` 内容序列为前四条历史加第三轮问题，落盘后该会话共六条且全程未新建第二个会话。
  - AC-4.1：`enterprise/apps/web-portal/src/lib/chat-history/ordinary-client-chain.ed079.integration.ts` 的续聊段断言第三个被记录请求的 `sessionId` 与五项内容序列，并以轮询读断言最终六条与列表会话总数为 1。
- **FR-5**：WHEN 经会话与消息 HTTP 接口建会话、追加两轮、再以新请求读列表与消息，THEN 响应形状与现有契约一致（`code` 为 `00000`、`message_count` 为 4、四条顺序一致）；异用户读取同一会话返回 40401，存储层异用户读取抛 `ChatHistoryNotFoundError`。
  - AC-5.1：`enterprise/apps/web-portal/src/app/api/chat/sessions/ordinary-history-http.ed079.integration.ts` 主链用例逐步断言上述响应体、接口状态与异用户 40401。
  - AC-5.2：`enterprise/apps/web-portal/src/lib/chat-history/ordinary-multiturn-persistence.ed079.integration.ts` 的隔离段断言异用户抛错类型与列表不含该 id。
- **FR-6**：WHEN 操作者在真实浏览器对真实开发服务完成两轮发送、硬刷新后从历史重开并发送第三轮、再经开发服务进程完全重启后重开同一会话，THEN 页面每次重开均显示齐全的历史气泡且会话标识不变，证据登记在当前完整提交 SHA 对应目录并经独立验收人实际核对。
  - AC-6.1：在仓库根目录以命令 `EVID=".rdflow/local/enterprise-delivery/ED-079/$(git rev-parse HEAD)/onsite-evidence.md"; test -s "$EVID" && grep -q "ED079 现场第三轮问题（续聊）" "$EVID" && grep -q "进程重启" "$EVID"` 判定当前 SHA 证据存在、非空且含两枚机检标记，退出码须为 0；旧 SHA 目录下的同名文件不参与此判定。
  - AC-6.2：独立验收人以命令 `ls ".rdflow/local/enterprise-delivery/ED-079/$(git rev-parse HEAD)/"` 核对同目录截图文件齐全，并实际打开证据文件与截图逐项核对步骤 1 至 4 的记录含开发服务进程重启条目、会话标识前后一致，把核对结论写入 C-01 记录；未经实际核对或任一项缺失即按下节判定记 `blocked` 而非 `passed`。
- **NFR-1**：隔离门：三个集成测试只允许模拟登录会话来源与客户端链的模型桩，存储门面、history-client、store、路由、fetch 响应一律真实；`ED079_DATABASE_URL` 未设置、不合规或指向不可达库时专用命令必须非零退出，禁止跳过用例换绿。
  - AC-NFR1.1：以 `env -u ED079_DATABASE_URL pnpm --filter @agenticx/app-web-portal exec vitest run --config vitest.integration.config.ts` 运行，断言退出码非 0。
  - AC-NFR1.2：以库名不以 `ed079_test` 结尾的连接串（如默认库名）赋值 `ED079_DATABASE_URL` 后运行同一专用命令，断言退出码非 0 且失败原因为守卫抛错而非用例跳过。
  - AC-NFR1.3：以 `pnpm --filter @agenticx/app-web-portal exec vitest run --config vitest.integration.config.ts` 运行专用命令，断言退出码为 0 且输出文本同时列出 `ordinary-multiturn-persistence.ed079.integration.ts`、`ordinary-history-http.ed079.integration.ts`、`ordinary-client-chain.ed079.integration.ts` 三个文件名并汇总为三个测试文件全部通过（证明三份文件均被实际执行而非空跑或被跳过）。
- **NFR-2**：日常隔离门：三个集成文件一律用不含 `.test` 与 `.spec` 的 `.ed079.integration.ts` 后缀，不新增或修改任何默认配置，日常裸 `vitest run` 不收集它们且超时等默认行为不变；专用配置无匹配文件时同样非零退出，不以空跑冒充通过。
  - AC-NFR2.1：以 `env -u ED079_DATABASE_URL pnpm --filter @agenticx/app-web-portal exec vitest run src/lib/chat-history/append-idempotent.test.ts src/app/api/chat/sessions/route.test.ts src/lib/chat-history-http.test.ts` 运行，断言退出码为 0 且输出文本不出现 `ed079.integration` 字样。
  - AC-NFR2.2：以 `pnpm --filter @agenticx/app-web-portal exec vitest run --config vitest.integration.config.ts src/lib/chat-history/no-such-file.ed079.integration.ts` 运行，断言退出码非 0。
  - AC-NFR2.3：以 `env -u ED079_DATABASE_URL pnpm --filter @agenticx/app-web-portal exec vitest run ordinary-client-chain` 运行（默认配置下按文件名过滤），断言退出码非 0 且输出含无测试文件，证明该后缀在日常默认收集下确实不被匹配。
- **NFR-3**：专用库与清理门：集成测试只连库名以 `ed079_test` 结尾的一次性库、从不执行迁移，清理只删除本轮生成的租户与用户范围内的记录并断言租户行已消失。
  - AC-NFR3.1：三份集成测试的 `afterAll` 在清理后以 `select count(*) from tenants where id = $1` 复查本轮租户计数为 0，该复查失败即整文件失败；连续运行两遍第 7.1 节自动测试部分均退出码为 0 且第二遍仍按本轮 id 断言，证明不依赖上一轮残留。

## 7. 测试命令

运行前准备（操作者一次性完成，连接值只放环境变量，不写进仓库文件；集成测试自身不执行任何迁移）：

```bash
cd enterprise
pnpm install
pnpm --filter @agenticx/app-web-portal exec pwd
createdb agenticx_ed079_test
export DATABASE_URL="postgresql://<一次性专用库用户>@<一次性专用库主机>:<端口>/agenticx_ed079_test"
pnpm --filter @agenticx/db-schema db:migrate:pg
export ED079_DATABASE_URL="$DATABASE_URL"
```

专用集成测试（显式配置才收集，缺环境时助手守卫抛错非零退出）：

```bash
pnpm --filter @agenticx/app-web-portal exec vitest run --config vitest.integration.config.ts
```

上方专用命令即自动测试的单独运行方式：实施阶段可先行单独运行它并据此调试，自动测试全绿只代表本计划的自动部分成立；第 7.1 节在其之上再叠加当前 SHA 现场证据门与独立核对，两者不得互相替代。

日常隔离与回归命令（前两条刻意不设环境变量，证明非默认后缀文件不进入默认收集、日常行为不变）：

```bash
env -u ED079_DATABASE_URL pnpm --filter @agenticx/app-web-portal exec vitest run src/lib/chat-history/append-idempotent.test.ts src/app/api/chat/sessions/route.test.ts src/lib/chat-history-http.test.ts
env -u ED079_DATABASE_URL pnpm --filter @agenticx/app-web-portal exec vitest run ordinary-client-chain
env -u ED079_DATABASE_URL pnpm --filter @agenticx/app-web-portal test
pnpm --filter @agenticx/feature-chat exec vitest run src/store.history.test.ts src/store.multi-session.test.ts src/history-client.test.ts src/history-outbox.test.ts
pnpm --filter @agenticx/app-web-portal run typecheck
```

无匹配必须非零的核对命令：

```bash
pnpm --filter @agenticx/app-web-portal exec vitest run --config vitest.integration.config.ts src/lib/chat-history/no-such-file.ed079.integration.ts
```

### 7.1 完成判定

- 判定命令：`EVID=".rdflow/local/enterprise-delivery/ED-079/$(git rev-parse HEAD)/onsite-evidence.md" && test -s "$EVID" && grep -q "ED079 现场第三轮问题（续聊）" "$EVID" && grep -q "进程重启" "$EVID" && cd enterprise && : "${ED079_DATABASE_URL:?ED079_DATABASE_URL 未设置，ED-079 真实持久化判定拒绝执行}" && pnpm --filter @agenticx/app-web-portal exec vitest run --config vitest.integration.config.ts`
- 说明：本命令在仓库根目录执行，证据路径中的 SHA 由命令当场以 `git rev-parse HEAD` 现算，因此只有当前完整提交对应的证据目录能通过，旧提交目录的同名证据、空文件或缺机检标记的占位文件都会非零退出。退出码为 0 之外还须独立验收人已按 AC-6.2 实际打开证据与截图完成核对并留痕，二者齐备才可按 C-01 记 `passed`；缺当前 SHA 证据、缺环境变量、证据为空占位或未经核对记 `blocked`，断言不符记 `failed`。自动测试可按第 7 节专用命令单独先行运行，但其通过不构成正式判定结论。

## 8. 回滚方式

删除本计划新增的五个文件即完成回滚：`vitest.integration.config.ts`、助手文件与三份集成测试（配置一个、助手一个、测试三个，共五个新增文件）；本计划未新增或修改任何默认配置，删除后日常裸 `vitest run` 的收集与超时行为与今日完全一致，`package.json` 未改动故无需还原。回滚删除的只有上述五个代码文件。现场证据目录 `.rdflow/local/enterprise-delivery/ED-079/<SHA>/` 按主规划 C-01 按提交保留，永不删除：同一 SHA 重测时在原目录下追加新的记录文件而不覆盖既有 `result.json` 与 `onsite-evidence.md`（由 C-01 的 `stdout_file` 与时间戳区分版本），新提交则使用新 SHA 目录另行留证，历史证据不因代码回滚或重测被删除。数据清理只限本轮测试实际创建的记录——即第 5.2 节助手 `cleanupEd079Run` 按本轮租户与已登记会话标识执行的限定删除；禁止整库销毁与删库操作，禁止执行或回滚任何迁移，禁止删除本轮之外创建的任何其他数据，回滚本身不触碰专用测试库。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符：

```text
enterprise/apps/web-portal/vitest.integration.config.ts
enterprise/apps/web-portal/src/lib/chat-history/ed079-integration-helper.ts
enterprise/apps/web-portal/src/lib/chat-history/ordinary-multiturn-persistence.ed079.integration.ts
enterprise/apps/web-portal/src/app/api/chat/sessions/ordinary-history-http.ed079.integration.ts
enterprise/apps/web-portal/src/lib/chat-history/ordinary-client-chain.ed079.integration.ts
```

- 不得碰的文件或函数：全部生产代码只读——`enterprise/apps/web-portal/src/lib/chat-history/sql-store.ts`、`enterprise/apps/web-portal/src/lib/chat-history.ts`、两处 sessions 路由、`enterprise/apps/web-portal/src/lib/chat-history-http.ts`、`enterprise/features/chat/src/store.ts`、`enterprise/features/chat/src/history-client.ts`、模块（schema）文件与迁移文件、`enterprise/apps/web-portal/package.json`（`test` 脚本不得改）、任何默认 vitest 配置（web-portal 默认配置保持不存在，不得新建或修改 `vitest.config.*`，日常超时与收集行为不得改动，隔离仅靠 `.ed079.integration.ts` 非默认后缀与唯一专用配置实现）、`desktop/` 全部、IAM 与鉴权实现、管理员后台。发现生产缺口时按 5.7 停工修订本计划，禁止在本版范围内顺手修复。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

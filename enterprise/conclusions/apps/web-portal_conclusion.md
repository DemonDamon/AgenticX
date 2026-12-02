# AgenticX Enterprise web-portal 模块总结

> 结论生成时间：2026-12-02（基于目标提交 `cd5471bb`）

> 说明：本文档描述 **员工前台**（Next.js 15 App Router 实现的消费端入口）。与 `apps/admin-console`（管理员后台）是**两个独立的 Next.js app**，部署端口默认 `:3000`。

## 模块概述

`apps/web-portal` 是 AgenticX Enterprise 面向员工（end-user）的前台 Web 应用，Next.js 15 + React 19 + App Router + Turbopack。它的角色是**消费端入口**：员工在这里与 LLM 对话、管理个人设置、查看配额、通过本地账密 / OIDC / SAML SSO 登录；同时承载协作房间智能体回复、Desktop 员工分身发布、运行时消歧、数据查询 ACL 等服务端适配。共享认证、IAM、模型与 Agent 版本能力仍由 `@agenticx/auth`、`@agenticx/iam-core` 和 workspace feature 包提供，Portal 负责把这些能力装配到页面、session cookie 与 Next.js API Route。

## 定位 / 栈 / 端口

- **定位**：员工前台消费端入口（chat + 设置 + 配额 + 历史侧栏）；与 admin-console 共享 PG/MySQL 数据但只读 admin 写入的运行时配置表。
- **栈**：Next.js `^15.1.0`（App Router + Turbopack dev）+ React `^19.0.0` + TypeScript + Tailwind `^4.2.4` + `next-intl ^3`（zh/en，默认 zh）+ `@agenticx/ui` 设计系统。
- **端口**：`next dev --turbopack --port 3000`（`package.json` scripts.dev）；`next start -p 3000`（生产）。本地开发默认经 `enterprise/scripts/start-dev.sh` 拉起。
- **数据**：`drizzle-orm ^0.45.2` + `pg ^8.20.0`（PostgreSQL）+ `mysql2 ^3.14.1`（MySQL）；方言由 `@agenticx/iam-core` 的 `resolveDatabaseConfig()` 决定（`DATABASE_DIALECT`）。
- **Auth cookies**：`agenticx_access_token`（httpOnly，access TTL 1h）+ `agenticx_refresh_token`（httpOnly，refresh TTL 7d）。

## 目录结构

```
apps/web-portal/
├── next.config.ts              # transpilePackages @agenticx/*；next-intl plugin
├── package.json                # @agenticx/app-web-portal
├── vercel.json
├── messages/                   # i18n 字典：zh.json, en.json
├── public/
└── src/
    ├── app/                    # Next.js App Router（页面 + API 路由）
    │   ├── layout.tsx              # 根布局：theme bootstrap、i18n/providers、全页合规水印
    │   ├── page.tsx                # 根：有 session 跳 /workspace，否则跳 /auth
    │   ├── globals.css
    │   ├── auth/page.tsx           # 登录 / 注册 / SSO 入口（client component，410 行）
    │   ├── workspace/page.tsx      # 服务端 auth gate，渲染 <WorkspaceShell/>
    │   ├── workspace/
    │   │   ├── citations/page.tsx     # 引用证据脱敏 fixture 展示
    │   │   └── disambiguation/page.tsx # 运行时消歧选择面板
    │   └── api/                    # 所有后端端点（见路由表）
    ├── components/             # portal 专属 React UI（shell + chat 视图 + 设置）
    │   ├── WorkspaceShell.tsx      # 三栏 workspace 主壳（555 行）
    │   ├── WorkspaceClient.tsx     # 备用 ChatWorkspace 包装（31 行，当前未被任何页面引用）
    │   ├── MachiChatView.tsx       # "Machi" 品牌化对话界面（722 行）
    │   ├── QuotaCard.tsx           # 用户 / 部门配额进度卡（184 行）
    │   ├── SessionGeneratingDots.tsx # 会话生成中的动态三点动画（37 行）
    │   ├── PageWatermark.tsx       # 非交互式对角线页面水印
    │   ├── disambiguation/DisambiguationChoicePanel.tsx # 三种消歧模式交互
    │   └── settings/SettingsPanel.tsx # 分 tab 设置面板
    ├── lib/                    # 服务端辅助（API 路由共用）
    │   ├── session.ts              # getSessionFromCookies() —— access 校验 + refresh 自动刷新 + PG hydrate
    │   ├── auth-runtime.ts         # AuthService 装配 + IAM repos + 审计 + dev 引导 + SSO 身份绑定/JIT 登录
    │   ├── auth-scopes.ts          # DEFAULT_WEB_PORTAL_SCOPES + getEffectiveUserScopes() 回退
    │   ├── chat-history.ts         # chat-history 门面：按方言分发到 postgresql / mysql store
    │   ├── chat-history/            # 跨方言 chat-history 持久化抽象
    │   │   ├── types.ts                # ChatHistoryStore 接口 + ChatHistoryNotFoundError
    │   │   ├── sql-store.ts            # SqlChatHistoryStore（原始 SQL，方言参数化占位符）
    │   │   ├── postgresql.ts           # pg Pool 适配 SqlClient
    │   │   ├── mysql.ts                # mysql2 Pool 适配 SqlClient
    │   │   └── contract.test.ts        # 两种方言的契约测试
    │   ├── chat-history-http.ts    # 共享 NextResponse 辅助（unauthorized/forbidden/not_found/bad_request/server_error）
    │   ├── chat-message-order.ts   # normalizeChatMessageOrder —— 修正同轮 user/assistant 时间戳倒挂
    │   ├── chat-message-sanitize.ts # sanitizeInboundMessages —— 入站消息角色/长度/附件校验
    │   ├── admin-providers-reader.ts # 只读 admin 配置的 providers + 用户可见性（PG/MySQL 双方言）
    │   ├── desktop-agent-catalog.ts # Desktop Agent 卡片与安全 manifest 摘要
    │   ├── desktop-agent-publish.ts # 员工分身建档、版本追加与并发冲突处理
    │   ├── disambiguation-runtime-store.ts # runtime sessions.json 存储与响应校验
    │   ├── data-query-acl.ts       # 示例取数 ACL 与强制字段脱敏
    │   ├── effective-models.ts    # 可见模型级联收窄纯函数（部门祖先链 → 用户级）
    │   ├── provider-api-key-crypto.ts # 重导出 iam-core 的 decryptProviderApiKey（server-only）
    │   ├── admin-console-url.ts    # 管理台入口：NEXT_PUBLIC 显式地址或按部署端口推导
    │   ├── sso-runtime.ts          # OIDC/SAML 客户端 service（server-only）+ provider 配置加载
    │   ├── enterprise-skill-bundle.ts # 企业 Skill 正文加载、摘要校验与 frontmatter 剥离
    │   ├── skill-bundle-transport.ts # HTTPS 下载、DNS 固定、SSRF/体积/超时防护
    │   ├── enterprise-skill-context.ts # 用户能力视图 → 聚焦 Skill prompt 注入
    │   ├── sso-provider-options.ts # 解析 NEXT_PUBLIC_SSO_PROVIDERS（id:name:protocol）
    │   ├── sso-return-to.ts       # 安全 returnTo 解析（SSO_RETURN_TO_ALLOWLIST）
    │   ├── portal-copy.ts          # 已废弃 usePortalCopy() shim
    │   └── __tests__/              # vitest 单元测试
    ├── providers/AppProviders.tsx # client LocaleProvider 包装
    └── i18n/                   # next-intl 配置（locales: zh, en；默认 zh）
        ├── routing.ts
        └── request.ts          # 从 cookie 或 Accept-Language 解析 locale
```

## 路由表

### 页面路由

| 路由 | 用途 |
|---|---|
| `/` | 服务端 redirect —— 有 session 跳 `/workspace`，否则跳 `/auth`（`src/app/page.tsx`）|
| `/auth` | 登录 + 注册表单 + WeChat / 企业 SSO / GitHub 按钮；读 `?sso_error=` 和 `?returnTo=`（`src/app/auth/page.tsx`，410 行）|
| `/workspace` | 鉴权后的员工 workspace —— 服务端 `getSessionFromCookies()` gate，渲染 `<WorkspaceShell userEmail userScopes/>` |
| `/workspace/citations` | 鉴权后的引用证据 fixture 页，使用 `CitationEvidencePanel` 展示脱敏出处 |
| `/workspace/disambiguation` | 鉴权后的运行时消歧面板，处理候选选择、信息补充与冲突裁决 |
| `/projects` | 协作项目列表 —— `getWorkspaceSessionFromCookies()` gate，未登录跳 `/auth`，须改密跳 `/auth/change-password`，渲染 `<ProjectListView/>` |
| `/projects/[projectId]` | 单项目详情 —— 同上 gate，渲染 `<ProjectDetailView/>` |

### API 路由（`src/app/api/**/route.ts`）

**Auth（`/api/auth/*`）**
- `login` —— 邮箱 + 密码 → `loginWithPassword()` → 设置 `agenticx_access_token` & `agenticx_refresh_token` cookie；错误码 `40100/50300`
- `register` —— 自助注册
- `logout` —— 清 cookie + 吊销 refresh token
- `refresh` —— GET（`format=json`）用 refresh cookie 换新 access/refresh 并回写 cookie；供 `session-keepalive.ts` 在 access 临期时主动续签
- `session` —— 当前 session 探测（GET）
- `sso/oidc/start` & `sso/oidc/callback` —— OIDC PKCE 流程（state cookie `agenticx_oidc_state_portal`，含审计 + provider-disabled / fallback 测试）
- `sso/saml/start` & `sso/saml/callback` —— SAML SP 流程（cookie policy + 失败审计测试）
- 两套 SSO start/callback 在读取 provider 前均经 `assertPortalSsoStrategyProtocol()` 校验 `AuthStrategyRegistry` 解析结果，策略不存在或协议错配统一按 provider 未配置拒绝。

**Chat（`/api/chat/*`）**
- `completions` —— 转发 chat 流式响应到 gateway；含 session 归属校验 + 实时模型可见性收窄 + `provider/model` 拆分到 `x-agenticx-provider` 头；联网搜索 / 深度研究走能力包开关 + `feature-usage/gate` 计量（429/503 用户可读文案）；可注入 enterprise skill 提示与历史 feedback 召回
- `feedback` —— GET / PUT / DELETE 单条 assistant 消息 like/dislike（`lib/chat-feedback.ts`，归属与会话校验）
- `deep-research/cancel` · `deep-research/continue` —— 取消运行中的研究任务 / 澄清后继续（配合 `run-store`）
- `sessions` —— GET 全量列表或 `limit`+`cursor` 分页（`session-list-cursor.ts`）；POST 创建会话（ULID）
- `sessions/[sessionId]` —— PATCH（title / active_model）/ DELETE（软删）
- `sessions/[sessionId]/messages` —— GET 取消息 / POST 追加或全量替换（经 `sanitizeInboundMessages` 校验）

**Me（`/api/me/*`）**
- `models` —— 可见模型子集（部门 + 用户级联收窄）+ 可见 target 全部满足的已启用虚拟模型 + `deptDefaultModelId`（`readDeptDefaultModelForUser`）
- `agents` —— 当前用户 assignment keys 下可见的企业 Agent 列表（iam-core `listAgentsVisibleToKeys`）
- `skills` —— 能力包视图中 `kind=skill` 且扫描为 safe、state=on 的可选技能（供会话侧选用）
- `api-tokens` —— 个人访问令牌（PAT）CRUD，委托 iam-core `createPat` / `listPats` / `revokePat`；创建时显式传递当前用户 actor 上下文
- `ecp/platform-introduce` —— 登录用户提交平台目录引入审批，复用 admin-console 的 `submitPlatformIntroduceRequest()`。

**Desktop Agent（`/api/desktop/agents/*`）**
- 列表与详情返回 MA 版本、路由、默认环境、执行目标、归属标记及不含 MCP URL 的 manifest 摘要；详情仍受 assignment keys 可见性约束。
- `drafts` / `drafts/[agentId]` 仅列出和读取当前用户拥有的 employee Agent 及指定版本。
- `publish` 将本机分身发布为 employee Agent：首次建档，后续按 manifest hash 幂等追加版本；已发布且 follow-latest 时先 pin 当前生效版本，并对并发版本冲突重读后重试一次。

**运行时消歧与数据查询**
- `/api/disambiguation/sessions*` 提供会话列表、创建、详情、回答；`/api/disambiguation/seed` 重置脱敏样例，文件存储与 admin 消歧目录隔离。
- `/api/data-suite/query` 是带 session gate 的最小自助取数入口；`checkQueryAccess()` 按角色、数据集、看板和字段拒绝越权，`secureQueryRows()` 对 phone/email 强制脱敏。

**Projects（`/api/projects/*`）**
- `projects` —— GET 列出当前用户可见协作项目（`collab-room` `listProjects`）
- `projects/[projectId]` —— GET 单项目详情（`getProject`：project + 关联 rooms）

**Workspace（`/api/workspace/*`）**
- `quota/summary` —— 用户 + 部门 token 配额剩余，委托 iam-core `getQuotaSummaryForSession()`（含单元测试）
- `feature-usage` —— GET `@agenticx/config` 的 `METERED_FEATURES`（联网搜索、深度研究等）剩余额度摘要（`feature-usage/gate` + `featureUsageSubject`）

**Admin（`/api/admin/*`）**
- `users` —— admin 创建用户（注册表单在 caller 是 admin 时回退到这里，走 `provisionUserFromAdmin`）

## 关键 UI 模块

### 1. Auth (`src/app/auth/page.tsx`，410 行)

两栏 hero + tab 切换的登录/注册卡。通过 `getPortalSsoProviderOptions()` 读 SSO providers，`pickPreferredSsoProvider()` 偏好 OIDC，跳到 `/api/auth/sso/{oidc,saml}/start?provider=…&returnTo=…`。处理 `sso_error` query → 从 `@agenticx/auth/src/services/oidc-error-codes` 本地化错误（`getPortalSsoErrorMessageZh/En`）。语言切换器用 `@agenticx/ui` 的 `useLocale()`。默认登录卡预填 `admin@agenticx.local`。

### 2. Workspace Shell (`src/components/WorkspaceShell.tsx`)

可折叠左侧栏：chat 历史按日期分组（今日 / 昨日 / 本周 / 本月 / 更早，按 `createdAt` 排序避免切换 session 时 updated_at 跳动）、new-chat 按钮、用户下拉菜单（主题切换 sun/moon/monitor、语言切换、登出）。`useUsableViewport(workspaceRef)` + `usableViewportStyle` 统一处理 `visualViewport`、折叠屏 segment 和安全区：紧凑模式由实际可用宽度决定而非仅靠媒体查询，并通过 `data-compact` 在窄 segment 中切换绝对定位侧栏/遮罩/菜单按钮。根据 `PanelMode` 挂载 `MachiChatView` 或 `SettingsPanel`，侧栏底部挂 `QuotaCard`；有 `admin:enter` scope 时通过 `resolveAdminConsoleUrl()` 进入管理台，优先使用构建期 `NEXT_PUBLIC_ADMIN_CONSOLE_URL`，否则按本地 `3000→3001`、生产 HTTP `8081` / HTTPS `8443` 推导。新建会话时按 `/api/me/models` 的 `deptDefaultModelId` 与当前 picker 可见列表选默认模型。可见页在 access 临期（10 分钟内）调用 `/api/auth/refresh`（`session-keepalive.ts`）。用 `@agenticx/feature-chat` 的 `useChatStore` 管 session 状态，用 `@agenticx/sdk-ts` 的 `HttpChatClient` / `MockChatClient`（`NEXT_PUBLIC_CHAT_CLIENT_MODE=mock` 时用 Mock）。折叠状态持久化到 `agenticx-portal-sidebar-collapsed`。

### 3. Chat (`src/components/MachiChatView.tsx`)

品牌化"Machi"对话界面，包裹 `feature-chat` 的 `MessageList` + `InputArea` + `MessageQueuePanel`，空会话复用 `EmptyChatPane`。动态 model picker 拉 `/api/me/models`（admin 分配的模型，含 provider/route 元数据：`local` / `private-cloud` / `third-party`，含 `capabilities` 视觉能力位）；菜单用 `resolveUsableViewport()`、`intersectViewportRects()`、`placeMenuAboveTrigger()` 在可用视口与主区交集中定位，并监听 visual viewport、滚动、尺寸和紧凑模式变化，避免折叠屏/软键盘下溢出。无可见模型时 fallback formatter 提示「请联系管理员分配模型」。工具栏：web 搜索、附件（`extractClipboardImageFiles` / `withClipboardImageNames`，视觉模型校验 `modelSupportsVision`）、deep research、分享、重试、历史版本切换（`showPrevious/NextResponseVersion`、`showPrevious/NextRetryVersion`）。`FeatureUsageNotice` + `useFeatureUsage()` 展示联网搜索 / 深度研究剩余次数并在发送结束后刷新；消息 like/dislike 走 `/api/chat/feedback`（`createPortalChatFeedbackClient`）。合规错误（`isComplianceError`）与 Gateway 错误分别展示（`chat-error-i18n.ts`）。

### 4. Settings (`src/components/settings/SettingsPanel.tsx`，605 行)

分 tab 面板：`general` / `model-service`（provider 配置）/ `defaults` / `web-search` / `parser` / `chat`（style 变体：`im` | `terminal` | `clean`，存 `agx-enterprise-chat-style`）。含 PAT 管理（拉 `/api/me/api-tokens`，创建后展示明文一次），General 区提供 `/workspace/disambiguation` 入口。
> **诚实标注**：此面板的 provider 配置（deepseek 等列表）目前是**前端本地 state + localStorage**，并未真正写库 —— 真正的 provider 配置由 admin-console 写 `enterprise_runtime_*` 表，portal 侧只读。portal 设置面板的 provider tab 偏「用户偏好」展示，不是写入入口。

### 5. Quota (`src/components/QuotaCard.tsx`，184 行)

渲染用户 + 部门 token 配额（拉 `/api/workspace/quota/summary`），处理 unlimited，K/M 数字格式化。

### 6. SessionGeneratingDots (`src/components/SessionGeneratingDots.tsx`，37 行)

会话生成中的动态三点动画（对齐豆包式），用于流式输出等待态。

### 7. WorkspaceClient (`src/components/WorkspaceClient.tsx`，31 行)

> **诚实标注**：此组件是 `feature-chat` 的 `ChatWorkspace` 简单包装，当前**未被任何页面引用**（`workspace/page.tsx` 走的是 `WorkspaceShell`）。属遗留/备用组件，未删除但不在主链路上。

## 共享 lib (`src/lib`)

| 文件 | 用途 |
|---|---|
| `session.ts` | `getSessionFromCookies()` —— 校验 access_token，refresh_token 过期则自动刷新并回写 cookie；从 PG hydrate（`loadAuthUserByEmail`），尊重 `disabled/locked/lockedUntil` 状态；`DATABASE_URL` 缺失时信任 JWT context |
| `auth-runtime.ts` | 装配 `@agenticx/auth` AuthService（JWT issuer `agenticx-enterprise-web-portal`、refresh token store —— 有 `DATABASE_URL` 用 `PgRefreshTokenStore`，否则 `InMemoryRefreshTokenStore`）+ IAM repos + 审计事件 + dev 引导。OIDC `loginWithOidcClaims()` 先按 `(providerId, issuer, subject)` 查持久身份链接；已有链接只按绑定 user id 登录，不因邮箱声明变化改绑；首次关联必须 `emailVerified === true`，随后在租户 IAM 事务内关联已有邮箱账号或并发安全 JIT 建号/绑定，禁用、锁定、已删除绑定用户均拒绝。SAML 保留原邮箱信任/同步路径。|
| `auth-scopes.ts` | `DEFAULT_WEB_PORTAL_SCOPES = ["workspace:chat", "user:read"]`；`getEffectiveUserScopes()` 回退（10 行）|
| `chat-history.ts` | chat-history 门面：`isValidUlid()` + `store()` 按 `resolveDatabaseConfig().dialect` 分发到 `postgresqlChatHistoryStore` / `mysqlChatHistoryStore`；导出 list/create/get/append/replace/patch/rename/softDelete + `syncAuthUserToDatabase`（旧名 `syncAuthUserToPostgres` 保留一个兼容周期）|
| `chat-history/types.ts` | `ChatHistoryContext = { tenantId, userId }`、`ChatHistoryNotFoundError`、`ChatHistoryStore` 接口（含 `resetForTests`）|
| `chat-history/sql-store.ts` | `SqlChatHistoryStore` —— 跨方言原始 SQL 实现（`placeholders()` 按方言生成 `$1`/`?`），role 白名单校验，首条 user message 自动生成标题，`normalizeChatMessageOrder` 修正时间戳倒挂（388 行）|
| `chat-history/postgresql.ts` | `pg.Pool`（max 5，全局 `__agenticxPortalChatPgPool`）适配 `SqlClient`，`begin/commit/rollback` 事务 |
| `chat-history/mysql.ts` | `mysql2/promise.Pool`（connectionLimit 5，timezone Z，charset utf8mb4）适配 `SqlClient`，`beginTransaction/commit/rollback` |
| `chat-history/contract.test.ts` | 两种方言的契约测试 |
| `chat-history-http.ts` | 共享 NextResponse 辅助：`chatHistoryUnauthorized/Forbidden/NotFound/BadRequest/ServerError`、`toChatHistoryContext` |
| `chat-message-order.ts` | `normalizeChatMessageOrder` —— 修正同轮 assistant 排在 user 之前的倒挂；`pairedMessageTimestamps` —— user 时间戳在前、assistant 严格晚 1ms |
| `chat-message-sanitize.ts` | `sanitizeInboundMessages` —— 入站消息 role 白名单、内容长度（128k）、附件数量（≤4）/ mime（image/*）/ data URL 大小（≤8MB）校验 |
| `admin-providers-reader.ts` | 只读 admin 配置的 model providers + per-user 可见性表（PG/MySQL 双方言，`migrateLegacyUserVisibleModelsIfNeeded`），`listAvailableModelsForUser()` 做部门祖先链 + 用户级级联收窄，含 legacy admin email → user_id 映射兜底 |
| `desktop-agent-catalog.ts` | `toDesktopAgentCard()` 合并企业 Agent、MA 版本和 active environment；`buildManifestSummary()` 容错提取模型、工具策略、技能、轮次和欢迎信息，刻意不复制 MCP URL |
| `desktop-agent-publish.ts` | `publishEmployeeAgentVersion()` 以 owner + `localAvatarId` 定位员工 Agent，负责 slug 生成、manifest 校验、hash 幂等、路由 pin 与乐观并发重试 |
| `disambiguation-runtime-store.ts` | runtime `sessions.json` 的 seed/list/get/create/respond；`validateRequest()` / `validateResponse()` 校验三种交互模式并把结果写入 slots |
| `data-query-acl.ts` | `checkQueryAccess()` 与 `secureQueryRows()` 实现示例数据集的 default-deny ACL 和 phone/email 强制 masking；当前返回的是 `SAMPLE_QUERY_ROWS`，不是通用数据查询引擎 |
| `effective-models.ts` | 可见模型级联收窄纯函数（`computeEffectiveDeptAllowed` / `mergeUserStoredSet` / `computeEffectiveUserAllowed` / `collectUserAssignmentKeys`），与 admin-console 同名文件语义一致（92 行）|
| `provider-api-key-crypto.ts` | 从 `@agenticx/iam-core` 重导出 `decryptProviderApiKey`（仅服务端，2 行）|
| `admin-console-url.ts` | `resolveAdminConsoleUrl()`：优先构建期 `NEXT_PUBLIC_ADMIN_CONSOLE_URL`，否则按浏览器协议/端口推导独立管理台端口，非浏览器回落 `http://localhost:3001` |
| `sso-runtime.ts` | OIDC/SAML 客户端 service（`server-only`）、`AuthStrategyRegistry` 协议门禁与策略 endpoint 解析、discovery 降级上报、provider 配置加载（含可配置 `emailVerified` claim）、`decryptSecret`、重导出 `resolveReturnToOrDefault` |
| `enterprise-skill-bundle.ts` / `skill-bundle-transport.ts` | `loadSkillBody()` 仅接受 allowlist 内无凭据/fragment 的 HTTPS URL；`downloadSkillBytes()` 单次解析并固定 DNS、保留原 hostname 的 TLS/Host 校验，默认拒绝私网/保留/metadata 地址（可显式放行普通私网但仍禁 metadata），拒绝重定向/压缩/非 2xx/不完整响应，2.5s 超时、24KB 上限，并在原始字节上校验 SHA-256 后剥离 frontmatter |
| `enterprise-skill-context.ts` | `applyAssignedSkillPrompt()` 从用户能力视图构造 Skill catalog，仅为安全且未 opt-out 的聚焦 Skill 下载正文；正文缺失/校验失败时不注入 focused body |
| `sso-return-to.ts` | 安全的 `returnTo` 解析（带 `SSO_RETURN_TO_ALLOWLIST` env）（12 行）|
| `sso-provider-options.ts` | 解析 `NEXT_PUBLIC_SSO_PROVIDERS`（`id:name:protocol` 格式，protocol ∈ oidc/saml，默认 oidc）；`pickPreferredSsoProvider()` 偏好 OIDC（39 行）|
| `portal-copy.ts` | 已废弃 `usePortalCopy()` shim（包 `useTranslations("portal")`，6 行）|
| `__tests__/` | vitest 单元测试（admin-providers-reader / auth-scopes / sso-provider-options / sso-runtime）|

## 技术栈

- **框架**：Next.js `^15.1.0`（App Router + Turbopack dev）+ React `^19.0.0` + TypeScript
- **样式**：Tailwind CSS `^4.2.4` + `@tailwindcss/postcss` + 根布局内联主题 bootstrap 脚本（`agenticx-ui-theme` localStorage key，dark/light/system，防 FOUC）
- **i18n**：`next-intl ^4`（默认 `zh` + `en`，cookie `NEXT_LOCALE` 或 `Accept-Language` 解析）
- **UI**：`@agenticx/ui`（共享设计系统：Cards / Tabs / DropdownMenu / MachiAvatar / GridBackdrop / LocaleProvider / useUiTheme / Toaster / Tooltip）+ `lucide-react ^1.76.0` 图标
- **workspace 包依赖**：`@agenticx/auth` · `iam-core` · `core-api` · `db-schema` · `feature-chat` · `feature-settings` · `feature-model-service` · `feature-knowledge-base` · `sdk-ts` · `branding` · `config`（`next.config.ts` 还 transpile 了 `feature-iam` / `feature-metering` / `feature-audit` / `feature-policy` / `feature-tools-mcp` / `feature-agents`，为后续接入预留）
- **数据**：`drizzle-orm ^0.45.2` · `pg ^8.20.0`（PostgreSQL）· `mysql2 ^3.14.1`（MySQL）—— 双方言由 `resolveDatabaseConfig()` 决定
- **SSO**：`openid-client ^6.0.0`（OIDC PKCE）；SAML 走 `@agenticx/auth`
- **ID**：`ulid ^2.3.0` for chat sessions
- **服务端边界**：`server-only` 防止 secret 泄漏到 client bundle
- **测试**：`vitest ^4.1.5`（chat-history 契约 + SSO 策略协议门禁 + Desktop Agent 发布/目录 + MA runtime + 消歧 + data-query ACL + quota + admin-providers-reader）
- **Lint**：`eslint-config-next` + `eslint-plugin-i18next`（强制使用 t() 而非硬编码字符串）
- **部署**：`vercel.json`

## 关键流

### 登录流
1. `/auth` 页面 POST `/api/auth/login`（邮箱 + 密码）
2. `login/route.ts` → `auth-runtime.loginWithPassword()` → `AuthService.loginWithPassword()`（`@agenticx/auth` 校验密码哈希）→ `repo.findByEmail()` → `syncAuthUserToPostgres()` 同步到 chat-history 库
3. 成功后 `response.cookies.set(ACCESS_COOKIE, ...)` + `REFRESH_COOKIE`（httpOnly，prod secure）
4. 后续请求 `getSessionFromCookies()`：access 有效则 hydrate；access 过期则用 refresh 自动续签并回写 cookie

### Chat API 流
1. 浏览器 `HttpChatClient` POST `/api/chat/completions`，带 `x-chat-session-id` 头
2. `completions/route.ts`：`getSessionFromCookies()` 鉴权（须改密则 `passwordChangeRequiredResponse`）→ `isChatSessionOwned()` 校验会话归属 → 解析 body.model（`provider/model`）→ `listAvailableModelsForUser()` 实时收窄可见性（不可见则 403）→ 能力包拒绝未开通的 `web_search` / `deep_research` → 联网搜索 provider 调用前 `admitFeatureUsage` / `reserveMemberSearchProviderCall`；深度研究 run 写入 `researchUsagePolicy` → 可选 `applyAssignedSkillPrompt` + `recallFeedbackMessages` → 拆 provider 到 `x-agenticx-provider` 头
3. 长研究任务可能在转发前 `refreshTokens` 并 `withRotatedAuthCookies`；本地 thinking 预算经 `local-thinking-budget` / `local-thinking-fetch` 约束
4. 转发到 `GATEWAY_COMPLETIONS_URL`（默认 `http://127.0.0.1:8088/v1/chat/completions`），带 `authorization: Bearer <accessToken>` + 四主体头 + `x-session-id`
5. 上游响应原样透传（SSE）；gateway 不可达时 503；功能额度用尽 429（`42904`），计量配置不可用 503（`50305`）

### 设置流
- `SettingsPanel` 各 tab 多为前端本地 state + localStorage（chat style、provider 偏好、web-search/streaming/auto-title 开关）
- PAT 管理走真实 API：GET `/api/me/api-tokens` 列表、POST 创建（iam-core `createPat`，明文只展示一次）、DELETE 吊销（`revokePat`）

### 配额流
- `QuotaCard` GET `/api/workspace/quota/summary` → `getQuotaSummaryForSession({ tenantId, userId, deptId })`（iam-core，PG/MySQL）→ 返回用户 + 部门 token 配额剩余，处理 unlimited 与 K/M 格式化

## 关键跨切关注点

- **鉴权 gate 仍在服务端 page / API**（`getSessionFromCookies()` / `getWorkspaceSessionFromCookies()` → `redirect()`）；`src/middleware.ts` 仅按请求注入 HSTS（`PORTAL_HSTS_MAX_AGE` / `PORTAL_HSTS_DEFAULT_MAX_AGE` → `lib/hsts.ts`），不做登录拦截。静态安全头（CSP `frame-ancestors`、X-Frame-Options、nosniff、Referrer-Policy）在 `next.config.ts` `headers()` 全局下发
- **Chat 数据流**：浏览器 → `/api/chat/*` → `chat-history.ts` 门面 → `SqlChatHistoryStore`（PG 或 MySQL 原始 SQL）+ ULID session ID；`normalizeChatMessageOrder` 修正同轮时间戳倒挂
- **模型可见性**：admin-console 写 `enterprise_runtime_model_providers` + `enterprise_runtime_user_visible_models`；portal 通过 `admin-providers-reader.ts` 读 → `effective-models.ts` 做部门祖先链 + 用户级级联收窄 → `/api/me/models` → MachiChatView picker；`completions` 路由还会**实时**复算可见性，防止客户端未刷新时仍转发已失效模型
- **SSO**：portal 拥有 `start` / `callback` 路由 + `returnTo` 安全 + state cookie，并通过 `getPortalAuthStrategy()` / `assertPortalSsoStrategyProtocol()` 把 provider 的 `STRATEGY` 与请求协议对齐；OIDC PKCE / SAML SP 协议实现委托 `@agenticx/auth`，JIT 创建用户走 `loginWithOidcClaims` + 角色允许列表（`SSO_JIT_ROLE_ALLOWLIST` / `SSO_DEFAULT_ROLE_CODES`）
- **协作 Agent**：`agent-reply.ts` 优先把 cloud / desktop_worker Agent 交给 MA runtime；`runManagedAgentReply()` / `runManagedDesktopReply()` 负责建 session、投递上下文事件、SSE 断线续读、超时/中断、工具步骤聚合与系统提示，配置不可用或建会话/投递失败才回退原有 cloud loop / worker queue。
- **技能完整性**：`loadSkillBody()` 仅访问 HTTPS allowlist，限制下载体积并校验可选 SHA-256 digest；能力读取只下发 active + published skill，prompt 注入也经 `skillShelfAllowsBootstrap()` 再过滤。
- **构建边界**：`next.config.ts` 设置 `output: "standalone"` 供 `Dockerfile.next` 只复制 `.next/standalone`；仍保留 `eslint.ignoreDuringBuilds`，但已移除 `typescript.ignoreBuildErrors`，因此 TypeScript 错误会阻断生产构建。`vercel.json` 以 `git.deploymentEnabled=false` 禁止 Git 自动触发 Vercel 部署。
- **dev 引导**：`ENABLE_DEV_BOOTSTRAP=true` 时创建 `admin@agenticx.local`（强密码 ≥14 位含大小写数字符号），并迁移 legacy `owner@agenticx.local`；旧 owner 密码 hash 不自动迁移
- **服务端边界**：`sso-runtime.ts` 用 `server-only` 防止 secret 泄漏到 client bundle；`provider-api-key-crypto.ts` 仅服务端重导出解密函数

## 与 Enterprise 其他模块的关系

| 关联 | 形态 | 说明 |
|---|---|---|
| `apps/admin-console` | 共享 PG/MySQL 数据 | portal 只读 admin 写入的 `enterprise_runtime_*` 表（providers / user_visible_models）；`effective-models.ts` 与 admin-console 同名文件语义一致 |
| `apps/gateway` | 出站 chat API | portal `completions/route.ts` 通过 `fetch(GATEWAY_COMPLETIONS_URL)` 调 gateway 的 `/v1/chat/completions`，透传四主体头 + `x-agenticx-provider` |
| `packages/auth` | 直接依赖 | OIDC/SAML 协议实现 + JWT 签发（`JwtService` / `AuthService`）+ refresh token store + `OidcConfigError` 错误码 + `oidc-error-codes` 本地化 |
| `packages/iam-core` | 直接依赖 | user / role / tenant repo（`PgAuthUserRepository`）+ refresh token store（`PgRefreshTokenStore`）+ SSO 身份链接/租户事务（`findSsoIdentityLink` / `bindSsoIdentityLink` / `withTenantIamTransaction`）+ 审计写入 + 配额 + 带 actor 的 PAT 创建 + 部门祖先链 + provider key 解密 + `resolveDatabaseConfig()` 方言分发 |
| `packages/feature-chat` | 直接依赖 | 提供 `ChatWorkspace`、`useChatStore`、`MessageList`、`InputArea`、`MessageQueuePanel`、`useComposerAttachments`、`modelSupportsVision` 等 |
| `packages/feature-settings` / `feature-model-service` / `feature-knowledge-base` | 直接依赖 | 设置面板的核心 tab（feature-chat 已接入主链路；其余 feature 包已 transpile 但实际 UI 多为 portal 本地实现）|
| `packages/sdk-ts` | 直接依赖 | `HttpChatClient` / `MockChatClient`（chat API 客户端，endpoint `/api/chat/completions`）|
| `packages/ui` | 直接依赖 | 整个设计系统（Cards / Tabs / DropdownMenu / MachiAvatar / GridBackdrop / LocaleProvider / useUiTheme / Toaster / Tooltip）|
| `packages/db-schema` | 直接依赖 | drizzle schema（`enterpriseRuntimeModelProviders` / `enterpriseRuntimeUserVisibleModels`，PG + MySQL 两套表定义）|
| `packages/branding` | 直接依赖 | 白标资产 + `getEnterpriseVersionLabel()` |
| `packages/config` | 直接依赖 | `DEFAULT_BRAND_CONFIG` / `DEFAULT_FEATURE_FLAGS`（`WorkspaceClient` 使用）|

## 已实现 vs stub 诚实标注

**真实落库 / 真实链路（可现场演示）**：
- 账密登录 / 注册 / 登出 / session 探测（PG/MySQL，JWT + refresh token）
- GET `/api/auth/refresh` 主动续签 cookie（与 `session-keepalive` 配合）
- OIDC PKCE SSO `start`/`callback` + SAML SP `start`/`callback`（含 state cookie、审计、OIDC 不可变外部身份绑定、verified-email 首次关联、并发安全 JIT 创建、provider-disabled / fallback 测试）
- Chat 会话 CRUD + 消息追加 / 全量替换 / 软删（`SqlChatHistoryStore`，PG + MySQL 双方言，ULID，归属校验，入站 sanitize）；会话列表 cursor 分页
- 消息 feedback like/dislike（`/api/chat/feedback`）
- Chat completions 转发到 gateway（能力包 + 功能计量 gate、skill/feedback 上下文、实时模型可见性、provider 拆头、SSE 透传）
- `/api/me/models`（含 `deptDefaultModelId`）、`/api/me/agents`、`/api/me/skills`
- Desktop employee Agent 的目录、详情、草稿版本读取与发布版本链路（`/api/desktop/agents*`）
- MA runtime 驱动的协作房间 cloud / desktop_worker Agent 回复（带 SSE 续读、超时和原链路 fallback）
- 运行时消歧会话 API + `/workspace/disambiguation` 交互面板；全页可配置合规水印
- `/api/data-suite/query` 的示例 ACL + 强制脱敏链路，以及 `/workspace/citations` 脱敏 fixture 展示
- `/api/workspace/feature-usage` 与 UI `FeatureUsageNotice` 展示计量剩余
- PAT CRUD（iam-core `createPat` / `listPats` / `revokePat`）
- `/api/workspace/quota/summary`（iam-core `getQuotaSummaryForSession`）
- `/api/admin/users`（`provisionUserFromAdmin` + 角色分配）
- 协作项目 `/projects` 页 + `/api/projects*`；collab 房间 @ Agent 时云端 loop（`agent-executor`）或 Desktop worker 队列（`worker-tasks` + `/api/desktop/worker/*`）
- Desktop 侧案例库 `/api/desktop/cases*`（iam-core `enterprise_cases`，发布态列表 + 我的提交 + 包上传）

**偏 stub / 本地态 / 未上链**：
- `/api/data-suite/query` 只查询 `SAMPLE_QUERY_ROWS`；`/workspace/citations` 只展示 `buildBrandACitationFixture()`，两者都是契约/演示入口，不是生产数据源。
- runtime 消歧默认落本地 `.runtime/disambiguation/sessions.json` 并自动 seed 示例化工厂数据，不是 admin-console 的消歧存储，也不是数据库持久化。
- `SettingsPanel` 的 provider 配置 tab：前端本地 state + localStorage，未真正写库（真实 provider 配置由 admin-console 负责）
- `WorkspaceClient.tsx`：遗留 `ChatWorkspace` 包装，**未被任何页面引用**，不在主链路
- `feature-settings` / `feature-model-service` / `feature-knowledge-base` / `feature-iam` / `feature-metering` / `feature-audit` / `feature-policy` / `feature-tools-mcp` / `feature-agents`：已在 `next.config.ts` transpile，但 portal UI 侧多由本地组件实现，这些包尚未在 portal 主链路全面接入（为后续接入预留）
- `portal-copy.ts`：已废弃 shim




## 增量（8ebec3b5 → 30e57496）

员工前台从「薄适配器」扩成多条真实服务端能力（约 +257 路径）：

- **协作房间**：`/api/rooms/**`、`/rooms` 页、`components/rooms/*`、`lib/collab-room/*`（PG/MySQL）。桌面经 `/api/desktop/rooms/**` 同源。
- **桌面设备登录**：`/api/desktop/auth/device/{init,poll,approve,cancel}` + `/auth/desktop`；`desktop-device-auth.ts`、`desktop-token-policy.ts`。
- **桌面 bootstrap / capabilities**：`/api/desktop/bootstrap`、`/api/desktop/capabilities`；`capability-packs-reader` / `capability-opt-outs-store`。bootstrap 经 `desktop-agent-policy-reader` 下发 `policy.agentActions`（含 `traceContent`，读取失败或缺省为 `false`）。
- **Deep Research**：`src/lib/deep-research/*` 编排器 + `/api/chat/deep-research/runs/**`（stream/export/resume）。
- **Web Search**：`src/lib/web-search/*` 工具循环、page-fetch、providers、tenant-config；`/api/me/web-search`。
- **附件 / 产物**：parse、original-store、`/api/chat/attachments/**`、`/api/chat/artifacts/**`、会话 artifacts、batch-delete。
- **改密**：`/api/auth/change-password` + `/auth/change-password`。
- **可观测**：`instrumentation.ts`、`lib/observability/*`（portal_request_logs）。
- Workspace UI：`HistorySessionsPanel`、`ComposerPlusMenu`、`NearEmptyWordmark`；completions 补 platform-features / sanitize / current-time。

旧「portal 故意做得很薄」需修正：会话与登录仍薄，但 web-search / deep-research / collab / desktop-auth 已是本 app 内的一等实现。

## 增量（30e57496 → 22d051f5）

- **安全头**：`next.config.ts` 全局 CSP/XFO/nosniff/Referrer-Policy；`middleware.ts` + `lib/hsts.ts` 按 env 可选 HSTS。
- **Session 续签**：`/api/auth/refresh`；`WorkspaceShell` 可见时临期 refresh（`session-keepalive.ts`）。
- **功能计量**：`lib/feature-usage/*`（gate/counters/config-reader）；completions 对搜索 provider 与 deep-research run 计数；`/api/workspace/feature-usage` + `FeatureUsageNotice` / `use-feature-usage.ts`。
- **Chat 体验**：`/api/chat/feedback` + 上下文召回；会话 GET 分页 cursor；deep-research `cancel`/`continue`、报告 checkpoint / 取消态；completions 注入 enterprise skill（`enterprise-skill-*`）与 local thinking 预算。
- **模型默认**：`/api/me/models` 返回 `deptDefaultModelId`；`admin-providers-reader` / `dept-default-model.ts`。
- **协作项目 UI**：`/projects`、`/projects/[projectId]`、`components/projects/*`、REST `/api/projects*`；Desktop 镜像 `/api/desktop/projects*`（成员、直聊 room）。
- **Collab Agent**：`collab-room/agent-reply.ts` — 有在线 Desktop worker 则 `enqueueAgentTask`，否则 `runCloudAgentLoop`（MCP 经 `gateway-mcp-client`）。
- **Desktop 扩展**：worker claim/complete/fail + heartbeat；`agent-traces`（入库时按租户当前 `traceContent` 策略决定是否保留 metadata 中的 `user_text` / `reply` / `thought`，策略读取失败按不保留处理，旧客户端上传的摘录同样过滤）、`action-audit`；目录 `/api/desktop/directory/users`；房间 merge/sub-rooms/summarize；agents register 列表。
- **品牌资源**：`public/favicon.ico`、`near-logo.png`、`near-mark.png`。

## 增量（d01aba3a → cd5471bb）

- **OIDC 外部身份不可变绑定**：callback 用 `resolveOidcIdentitySubject()` 取得 subject，并传入映射后的 `emailVerified`；`loginWithOidcClaims()` 优先查 `(providerId, issuer, subject)` 持久链接。已绑定身份不再随后续 email claim 漂移；首次关联必须是已验证邮箱，关联/JIT 在租户 IAM 事务内完成，JIT 密码哈希移出锁区，并避免旧快照覆盖并发管理员禁用或改密。SAML 沿用原邮箱信任路径。
- **企业 Skill 下载收紧**：新增 `skill-bundle-transport.ts`，把正文下载从通用 fetch 改为 HTTPS 原生请求 + allowlist + DNS 单次解析/固定 + TLS hostname 校验 + SSRF 地址策略；禁止重定向、压缩、超限/截断响应，下载上限由 256KB 收紧为 24KB，2.5 秒截止。`loadSkillBody()` 先校验原始字节 SHA-256，再剥 frontmatter；缺失/非法 digest 保留兼容但记录告警，`applyAssignedSkillPrompt()` 改用 options 传递 `expectedDigest`。
- **可用视口适配**：`WorkspaceShell` 改用 `useUsableViewport()` / `usableViewportStyle`，折叠屏窄 segment 即使显示器整体很宽也进入 compact 模式；`globals.css` 按 `data-compact` 调整 header/composer 安全间距。`MachiChatView` 的标题栏可换行/截断，空态复用 `EmptyChatPane`，模型菜单在实际可用视口内动态重定位。
- **管理台地址**：新增 `resolveAdminConsoleUrl()`，支持构建期 `NEXT_PUBLIC_ADMIN_CONSOLE_URL`；未设置时按开发端口或 nginx 独立生产端口推导，并由 `WorkspaceShell` 的 admin 入口统一调用。
- **构建 / 部署**：`next.config.ts` 新增 `output: "standalone"`，移除 `typescript.ignoreBuildErrors`；`vercel.json` 关闭 Git 自动部署。依赖升级为 `next-intl ^4`、`lucide-react ^1.76.0`、`unpdf ^2.2.1`、`@types/react 19.3.1`。
- **委托权限上下文**：个人 PAT、Desktop 密码换 token、Desktop 设备轮询签发 PAT 均向 `createPat()` 显式传递用户 actor；dev bootstrap / admin provision / SSO JIT 角色分配显式传递 system actor。
- **兼容性修正**：平台引入 API 修正深层相对 import；PPTX 解析适配 `@xmldom/xmldom` 的 `XmlElement` / `onError` API；video probe 依赖类型兼容 string/Buffer；Deep Research `Citation` 改为直接 type re-export。其余测试改动用于适配新增必填字段与更严格 TypeScript 推断，不改变运行时能力。

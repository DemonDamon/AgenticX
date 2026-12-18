# 飞书用户 OAuth 授权流与轮换持久化（序号11 收尾立项）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，HEAD `b135553ba`，2026-12-18。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

**状态：仅立项设计，未激活实施——真实租户联调需外部凭据（见 §3 Out 与 §6）。**

---

## 1. Goal

企业网关飞书连接器支持「用户身份」OAuth（authorization_code + refresh_token 轮换持久化），管理员在管理台完成浏览器授权后，连接以该飞书用户身份读取其有权数据（私信/邮箱/文档），补齐序号 11 细项 1/2/5 的用户级授权语义。

## 2. 根因与证据

对应主规划 `2026-12-15-enterprise-delivery-master`；服务序号 11（飞书连接器）收尾。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 现飞书定义为应用级 `client_credentials`（tenant_access_token），动作 7 个已齐 | `enterprise/apps/gateway/internal/connectorstore/definitions/feishu.json` `auth.oauth2` | — |
| 连接器执行层已支持 `authorization_code`（refresh_token 换发 + 轮换回写回调），存储 `Secret.RefreshToken` 字段已存在 | `connector-runtime/internal/executor/auth.go`（grant 分支、SecretUpdater 回写）；`connector-runtime/internal/connection/connection.go` Secret | auth.go 168-228；connection.go 29 |
| 网关装配 Executor 未接 SecretUpdater——轮换后的新 refresh_token 不落库，授权代码模式下必断 | `enterprise/apps/gateway/internal/mcphost/backend_connector.go` `NewConnectorBackend` 的 `connectorapi.NewExecutor(ExecOptions{...})` | 38-45 |
| 网关连接创建入参无 RefreshToken，企业侧用户令牌无入口落库 | `enterprise/apps/gateway/internal/connectorstore/connections.go` `CreateConnectionInput` 与 oauth2 分支 | 25-32, 176-186 |
| 管理台无 OAuth 授权发起/回调路由（内部路由仅 pat-introspect 等） | `enterprise/apps/admin-console/src/app/api/internal/ma/` 目录、`src/app/api/admin/` 连接器管理面 | — |
| 桌面本地链路已有 authorize_oauth（PKCE）成熟实现可参考形态，但其存储面是本地 connector server，非网关 PG | `connector-runtime/internal/server/server.go` 连接 CRUD（RefreshToken merge）；桌面 `connector_manage.authorize_oauth` 工具描述 | server.go 259-362 |

## 3. In scope / Out of scope

### In scope（激活后实施）

- **FR-1 定义变体**：新增 `feishu-user` 连接器定义（动作集与现飞书一致），`auth.oauth2.grant=authorization_code`、`tokenUrl=https://open.feishu.cn/open-apis/authen/v2/oauth/token`、`authorizeUrl=https://open.feishu.cn/open-apis/authen/v1/authorize`（字段名以 connectorapi Auth.OAuth2 结构为准，实现时核对）。
- **FR-2 入参落库**：`CreateConnectionInput` 增 `RefreshToken`；oauth2 分支在 grant=authorization_code 时必填 refresh_token 并写入 `ConnectionSecret.RefreshToken`（加密格式不变）；client_credentials 分支保持现状。
- **FR-3 轮换持久化**：网关 `NewConnectorBackend` 装配 `SecretUpdater`，把执行层轮换出的新 refresh_token 回写连接行（新增 store 方法 `UpdateConnectionRefreshToken`，仅 status=active 行）。
- **FR-4 管理台授权流**：`POST /api/admin/connectors/oauth/authorize-url`（管理员 scope）：入参 {connectorId, name, grantedScopes, clientId, clientSecret} → 加密草稿行（新表 `connector_oauth_drafts`：nonce、tenant、payload 密文、10 分钟过期）落库，返回飞书 authorize URL（state=nonce）；`GET /api/admin/connectors/oauth/callback?code&state`：管理员会话校验 → 按 nonce 取草稿并删除 → 以 client_id/secret+code 调 tokenUrl 换取 refresh_token（form 编码）→ `CreateConnection` 落库 → 跳回连接器管理页成功态。失败分支一律回明确错误页（不回显 code/secret）。
- **测试面**：网关 mcphost 假上游补 authorization_code 换发用例（参考 backend_connector_feishu_test.go）；connectorstore 连接创建 RefreshToken 持久化用例；管理台路由测试（authorize-url 生成、回调换发桩、过期 nonce 拒绝）；含 secret 的日志断言（错误文案不含 code/refresh）。

### Out of scope

- 真实租户联调：需要真实飞书企业自建应用凭据（app_id/app_secret）+ 测试用户同意 + 在飞书应用控制台登记回调域名的可达 HTTPS 地址——外部阻塞，凭据到位后另行实测，不在本计划代码验收内。
- 桌面本地连接器 authorize_oauth 的任何改动（本地链路已通）。
- 用户级连接的按用户隔离多份授权（同一连接器多飞书用户各一份）：本期每租户每连接器至多一份用户授权（与现连接模型一致），多用户矩阵留后续。
- 结构化引用字段的协议扩展（已由提示侧结构化引用规则覆盖，见 commit `b135553ba`）。

## 4. 契约引用

- 定义字段以 `connectorapi` Auth/OAuth2 结构为准（实现时逐字抄来源结构，不新发明键名）。
- 草稿表 `connector_oauth_drafts`：`nonce`（ULID 主键）、`tenant_id`、`payload_enc`（AES-GCM，复用连接器存储加密口）、`expires_at`、`created_at`。回调单次消费（删除后不可重放）。
- state 即 nonce 明文回跳；服务端不信任回调回传的任何身份字段，以草稿密文为准。

## 5. 改动清单（激活后按此实施，锚点已核）

### 5.1 新定义 `enterprise/apps/gateway/internal/connectorstore/definitions/feishu-user.json`

- 复制现 `feishu.json` 动作集，改 `id=feishu-user`、auth.oauth2.grant=`authorization_code`、tokenUrl/authorizeUrl 按 §3。导入路径与现定义同（启动时入 PG 的既有装载链）。

### 5.2 `enterprise/apps/gateway/internal/connectorstore/connections.go`

- `CreateConnectionInput` 增 `RefreshToken string`；oauth2 分支按 `def.Auth.OAuth2.Grant` 分流：`client_credentials` 保持 ClientID/Secret 必填；`authorization_code` 要求 ClientID/Secret/RefreshToken 三必填，加密写入 `ConnectionSecret{ClientID, ClientSecret, RefreshToken}`。
- 新增 `UpdateConnectionRefreshToken(ctx, tenantID, connectionID, refreshToken) error`：UPDATE encrypted_secret 时需解密-合并-回加密（store 已有加解密 apparent 路径，实现时复用）；仅 status='active'。

### 5.3 `enterprise/apps/gateway/internal/mcphost/backend_connector.go`

- `NewConnectorBackend` 给 Executor 装配 `SecretUpdater`（connectorapi.ExecOptions 的回写回调字段，实现时核对结构名），回调到 §5.2 的 store 方法；连接 id 取自执行上下文既有标识（实现时对齐 ExecuteConn 入参）。

### 5.4 管理台路由（admin-console）

- 新增 `src/app/api/admin/connectors/oauth/authorize-url/route.ts` 与 `.../callback/route.ts`，鉴权照抄连接器管理既有端点；草稿表迁移 PG+MySQL 双份（编号顺延）。

## 6. FR / NFR / AC

- **FR-1**：WHEN 管理员以 `feishu-user` 定义建连并完成授权，THEN 连接以用户身份存有 refresh_token 且可用。
  - AC-1.1：`go test ./internal/mcphost/ -run FeishuUserOAuth` 假上游换发+轮换回写用例通过。
- **FR-2**：WHEN 执行层轮换 refresh_token，THEN 新值经 SecretUpdater 回写 PG，后续调用使用新值。
  - AC-2.1：同上用例断言 store 中 refresh_token 已更新为 `rt-new`。
- **FR-3**：WHEN 管理员打开 authorize-url，THEN 跳转飞书授权页（state=nonce）；回调成功建连，失败/过期明确报错且草稿已消费。
  - AC-3.1：admin 路由测试三例（生成 URL 含 state、回调换发桩建连、过期/重放 nonce 拒绝）通过。
- **FR-4**：WHEN 撤销连接，THEN 既有 RevokeConnection 路径生效，token 不再被执行层使用（现状语义不变）。
  - AC-4.1：既有 connectorstore 撤销测试保持全绿。
- **NFR-1**：code/refresh_token/secret 永不进日志与错误文案（沿用执行层只回错误码+截断描述的既有纪律）；草稿密文 10 分钟过期且单次消费。

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/mcphost/ ./internal/connectorstore/
pnpm -C enterprise --filter @agenticx/app-admin-console exec vitest run src/app/api/admin/connectors/oauth
```

### 7.1 完成判定

- 判定命令：`cd /Users/damon/myWork/AgenticX/enterprise/apps/gateway && go test ./internal/mcphost/ ./internal/connectorstore/ && pnpm -C enterprise --filter @agenticx/app-admin-console exec vitest run src/app/api/admin/connectors/oauth`

## 8. 回滚方式

删 `feishu-user` 定义、回退 connections 入参/回写装配、管理台两路由与草稿表（迁移回滚删表）。无既有连接数据变更。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
enterprise/apps/gateway/internal/connectorstore/definitions/feishu-user.json
enterprise/apps/gateway/internal/connectorstore/connections.go
enterprise/apps/gateway/internal/mcphost/backend_connector.go
enterprise/apps/admin-console/src/app/api/admin/connectors/oauth/authorize-url/route.ts
enterprise/apps/admin-console/src/app/api/admin/connectors/oauth/callback/route.ts
enterprise/packages/db-schema/drizzle/*.sql
enterprise/packages/db-schema/drizzle/meta/_journal.json
enterprise/packages/db-schema/drizzle-mysql/*.sql
enterprise/packages/db-schema/drizzle-mysql/meta/_journal.json
```

- 不得碰的文件或函数：`connector-runtime/`（执行层已支持，不改）、桌面本地连接器授权流、飞书现定义 `feishu.json`（应用级连接保持可用）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

# ED-083 飞书免登（门户通用 OIDC 提供方）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划基线分支 `integration/enterprise-delivery`，提交 `b8c7c8ef0e330ccecf25ff315ebe9cde162c7a63`；源码考证于 04 树 `feat/ed-portal` 同一提交（04 树先以 `git merge --ff-only integration/enterprise-delivery` 快进成功，再逐锚点静态核对），2026-12-15。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。用户决策（第二批）：飞书免登走路线甲——通用 OIDC 提供方配置接入，不建专用策略、不建飞书 JSAPI 授权码链；真实飞书租户应用与回调登记属 onsite 证据，本条离线只验 portal 侧配置缝。

---

## 1. Goal

运维把飞书登记为一条通用 OIDC 提供方（客户端清单条目加服务端提供方行或环境变量）后，门户登录页既有的企业单点登录按钮即以该提供方发起标准 OIDC 授权，用户在飞书侧已登录态下完成授权、回跳本门户回调并进入工作区、首次登录建号绑定与重复登录命中同一账号幂等成立；本条以假飞书提供方钉死配置解析、发起路径与身份幂等三条 portal 侧缝，真实租户免登在 onsite 取证前整条记 blocked，不以路线甲解析断言或桌面飞书连接器证据冒充。

## 2. 根因与证据

对应主规划第 8 节 W2 的 WT05 队列（含 083–097，见主规划第 8 节队列行）。范围出处须先纠偏：ED-083 不在 `wave0/04.md`（该文件只有 072–082 共 16 行、以 082 收尾，无 083 行），其唯一波次行在 `../wave0/05.md` 第 16 行的 ED-083 条（B 需补，锚点为门户 OIDC 回调的 `loginWithOidcClaims`，验收场景是以飞书为 IdP 完成门户免登并验首次建号与重复登录幂等）；`../wave0/05-review.md` 第 8 行定口径「在网页中验证飞书免登后获得登录会话，桌面设备配对或机器人绑定不能证明网页登录，与 061、073 联验」，第 9 行定组织同步（ED-088）单验、不作首波前置。`../wave0/04-review.md` 的手机网页口径同样适用：已有浏览器会话续期不证明飞书免登。源码考证结论：路线甲的通用链（清单解析、发起、回调、身份落账）真实存在且大部已被 ED-073 离线钉死；门户内无任何飞书专用入口、JSAPI 或授权码缝（检索零命中，见下行），本条只补 ED-073 未以具名飞书提供方钉死的服务端配置缝、发起路径与「首次建号加重复登录」连续幂等三面，预期零生产改动。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 登录页入口只有既有企业单点登录按钮：以客户端清单解析提供方、无提供方时禁用，点击先经回跳校验再拼发起路径；页内无飞书按钮（微信按钮为占位提示、第三格为禁用地球按钮）。路线甲下飞书入口即此按钮择优命中的那条 OIDC 条目，不新增按钮 | `enterprise/apps/web-portal/src/app/auth/page.tsx` 的 `ssoProviders`、`enterpriseSso` 按钮 `onClick`（`resolveReturnToOrDefault` 加 `buildSsoStartPath(pickPreferredSsoProvider(...))`） | 61、365 至 379（微信占位 357 至 364） |
| 客户端清单缝：条目格式 `id:Label[:oidc\|saml]`，后缀非 `saml`/`oidc` 时按 `oidc`；择优取首个 `oidc` 条目、无则取首个；发起路径按协议拼 `/api/auth/sso/oidc/start` 或 `saml/start` 并编码 `provider` 与 `returnTo` | `enterprise/apps/web-portal/src/lib/sso-provider-options.ts` 的 `pickPreferredSsoProvider`、`buildSsoStartPath`、`parseSsoProviders`、`getPortalSsoProviderOptions` | 8 至 11、13 至 24、26 至 47、49 至 51 |
| 服务端提供方配置缝（本条补钉面）：先查库内提供方行（启用与协议不符、发行方/客户端/回调缺失、示例发行方皆拒绝），无行回落环境变量 `SSO_OIDC_` 加规范化提供方标识（大写、非字母数字转下划线）加 `ISSUER`/`CLIENT_ID`/`REDIRECT_URI` 等后缀；缺省作用域 `openid,profile,email`，缺省索赔映射 `email`、`name`、`department`、`roles`、`sub`，索赔名可经 `CLAIM_*` 后缀覆盖；协议断言只接受 `oidc` 策略 | `enterprise/apps/web-portal/src/lib/sso-runtime.ts` 的 `envKey`、`assertPortalSsoStrategyProtocol`、`getPortalSsoProviderConfig`、`getPortalSsoProviderConfigServer` | 46 至 48、85 至 100、110 至 148、150 至 190 |
| 通用回调链（ED-073 已覆盖、本条不重造）：验 state Cookie、断言 `oidc` 协议、取服务端提供方配置、交换授权码、解析身份主题后经 `loginWithOidcClaims` 落账，向经校验回跳重定向并写 access/refresh 双 Cookie 并清 state Cookie；失败重定向登录页带错误码且不发会话 | `enterprise/apps/web-portal/src/app/api/auth/sso/oidc/callback/route.ts` 的 `GET` 与 `mapCallbackError`（`loginWithOidcClaims` 调用、写 Cookie 段） | 65 至 148；92 至 126 |
| 身份落账与幂等核心：身份键为提供方加发行方加主题；已绑定走只读快路径直取原用户且不回退断言邮箱；未绑定首次关联须邮箱已验证才绑既有账号或哈希后 JIT 建号并赋白名单角色再绑定；停用/锁定拒绝发证 | `enterprise/apps/web-portal/src/lib/auth-runtime.ts` 的 `loginWithOidcClaims`（身份键、邮箱验证门、JIT 建号、绑定、快路径） | 353 至 506；364 至 366、380、396 至 416、423 至 429 |
| ED-073 路线甲已整合面（本条只回归、不重复）：合成飞书条目 `feishu-synthetic:Feishu Synthetic:oidc` 在解析层得 `oidc` 协议且在无其他 `oidc` 条目时被择优选中（提交 `a0bd56f29`）；手机深链回调三例（登记深链重定向加双 Cookie、未登记回落、state 失败不发会话）以假 `corp-oidc` 提供方驱动真实回调路由（提交 `75bd17ae9`）；发起路径的手机深链拼装与整串白名单用例在既有 start-path 测试 | `enterprise/apps/web-portal/src/lib/__tests__/sso-provider-options.test.ts` 路线甲用例；`src/app/api/auth/sso/oidc/__tests__/mobile-callback.test.ts`；`src/lib/__tests__/sso-start-path.test.ts` 的 ED-073 用例 | provider-options 测试 17 至 31；mobile-callback 全文 1 至 220；start-path 测试 40 至 58 |
| ED-073 未钉的具名缝（本条真实增量）：服务端配置解析既有测试只用 `default` 与 `keycloak` 策略提供方，示例发行方两例皆拒、无具名飞书条目的环境变量回落与库行命中成功例；发起路径测试只用 `corp-oidc`，无具名飞书条目的拼装例；身份测试有 JIT 建号单例与已绑定保留单例，但无「同一具名提供方首次建号后紧接重复登录命中同号且不再建号」的连续序列例（波次场景原文即要求此序列） | `enterprise/apps/web-portal/src/lib/__tests__/sso-runtime.test.ts`；`src/lib/__tests__/sso-start-path.test.ts`；`src/lib/__tests__/sso-identity-login.test.ts` 的 JIT 与保留用例 | sso-runtime 测试 57 至 119；start-path 测试 12 至 27；identity 测试 67 至 75、48 至 55 |
| 门户飞书专用缝零命中（如实登记，不假装存在）：对 `enterprise/apps/web-portal/src` 检索 `feishu` 仅命中 ED-073 路线甲测试夹具三行（`feishu-synthetic`）；检索 `jsapi`、`authcode`、`js_code`、`tenant_access_token` 与词界 `oauth` 皆零命中（退出码 1）。即无飞书 OAuth 应用配置、无 JSAPI 授权码交换、无专用按钮/路由/策略/索赔预置，路线甲之外的一切飞书专有面皆不存在 | 门户 `src` 全域检索（命令见第 6 节 AC-4.1）；命中面为 `lib/__tests__/sso-provider-options.test.ts` | 20、25、29 |
| 桌面面对照（负面证据）：ED-061 已定设备授权不能证明单点登录、飞书免登、扫码登录三条须分别取证，其 B-2 即路线甲（通用 OIDC 提供方、仅环境变量加条目）与路线乙（专用策略）之分，本条按已拍板路线甲执行、路线乙作废；桌面飞书长连接与连接器授权是机器人/连接器面不是企业登录。起草时对 `desktop/src/components/AccountTab.tsx` 与 `desktop/electron/enterprise-device-login.ts` 检索 `feishu` 零命中，两面不得互证 | ED-061 计划第 2 节总览与阻塞 B-2、第 5.3 节；桌面两文件检索零命中 | 见左列 |

结论：与 ED-073 的分界精确如下——ED-073A 已证明「一条合成为 OIDC 条目的提供方能被解析择优、通用回调能以手机深链落双 Cookie」；ED-083 只补「该具名条目能被服务端配置缝解析（环境回落与库行两路）、能拼出指向标准 OIDC 发起路由的入口路径、其身份在首次建号后重复登录幂等」三件 portal 侧证据，生产代码预期零改动。若实施中发现具名配置解析或索赔映射缺口需动生产代码，立即按第 5.4 节停工门单列报告，不在本条内扩范围。真实飞书租户（应用注册、回调登记、索赔是否含已验证邮箱）无 onsite 证据时整条上限 blocked。

## 3. In scope / Out of scope

### In scope（本条离线全程合成数据，不连真实提供方、不启服务，预期零生产改动）

- 服务端配置缝回归（扩展既有配置测试）：以假具名提供方 `feishu-synthetic` 验环境变量回落解析（发行方、客户端、回调、缺省作用域与索赔映射、索赔覆盖）与库行命中解析，并验示例发行方与缺客户端仍被拒绝（见 5.1）。
- 发起路径入口回归（扩展既有 start-path 测试）：具名飞书条目经解析择优后拼出的标准 OIDC 发起路径逐字相等（见 5.2）。
- 身份幂等连续序列回归（扩展既有身份登录测试）：同一具名提供方与主题首次已验证登录 JIT 建号绑定、紧接重复登录命中同一用户且不再哈希建号或重复绑定（见 5.3）。
- 无专用面门：门户生产代码无飞书按钮/路由/策略、JSAPI 与授权码检索零命中（见 5.3）；真实租户 onsite 协议与停工门（见 5.4、5.5）。

### Out of scope

- ED-073 已整合面的一切重复造例：路线甲解析择优断言、手机深链回调三例、深链白名单回落、会话直达与可见期续期（只在第 7 节作回归复跑，结论引用 ED-073 两提交，不新造、不改其断言语义）。
- 飞书路线乙专用策略（`@agenticx/auth` 专用策略）、飞书 JSAPI 网页应用授权码（`authcode`/`js_code`）换身份、飞书应用内静默免登的任何实现；新增飞书登录按钮、文案或专有路由。
- 桌面飞书长连接、连接器 device flow 授权与 IM 绑定面（ED-061 面，机器人/连接器语义，不得改造冒充门户免登）；桌面登录改造与管理员端提供方管理界面改造。
- 组织与用户自飞书/IdP 同步（ED-088，05-review 已定单验不作前置）、部门映射与离职禁用的任何同步逻辑；放宽邮箱已验证门、回跳白名单、示例发行方拒绝或身份绑定语义。
- 把真实飞书应用凭据、客户端密钥或真实索赔样例写进仓库、测试或证据明文；修改任何环境变量默认值或部署配置样例。

## 4. 契约引用

实现 C-01（交付记录）与 C-02（对齐任务），字段原样照抄；跨端映射只用脱敏别名，不回写线上数据：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-083`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 分段写明配置缝、发起路径、身份幂等、真实租户四项结论；真实租户分项未验时整条上限 `blocked`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。本条同一映射指：同一企业账号经飞书提供方首次登录建号与重复登录两次落同一 `account_ref`，登录步骤只进 `event_refs` 的脱敏别名（如 `feishu-login-first`、`feishu-login-repeat`），不写真实提供方标识、主题或凭据。
- 现行接口与状态名原样照抄，不新增：发起路径 `/api/auth/sso/oidc/start`，参数名 `provider`、`returnTo`；回调路径 `/api/auth/sso/oidc/callback`；客户端清单环境变量 `NEXT_PUBLIC_SSO_PROVIDERS` 格式 `id:Label[:oidc|saml]`；服务端环境变量前缀 `SSO_OIDC_` 加规范化标识加 `ISSUER`、`CLIENT_ID`、`CLIENT_SECRET`、`REDIRECT_URI`、`SCOPES`、`CLAIM_EMAIL`、`CLAIM_EMAIL_VERIFIED`、`CLAIM_NAME`、`CLAIM_DEPT`、`CLAIM_ROLES`、`CLAIM_EXTERNAL_ID`；库行提供方字段沿用既有行形（`providerId`、`protocol`、`enabled`、`issuer`、`clientId`、`redirectUri`、`clientSecretEncrypted`、`scopes`、`claimMapping`）；Cookie 名 `agenticx_access_token`、`agenticx_refresh_token`、`agenticx_oidc_state_portal`；错误码沿用 `oidc.provider_not_configured`、`oidc.provider_disabled`、`oidc.email_unverified`、`oidc.user_not_found`、`oidc.account_disabled`、`oidc.invalid_state`。
- 现状与验收分账口径：配置缝与幂等离线全绿只证明 portal 代码路径以假提供方合成成立，不证明真实飞书租户应用存在、回调已登记或其索赔含已验证邮箱；ED-073 回调与续期证据不顶替本条配置与幂等结论。任何分项的通过结论必须出现其判定证据本身。

## 5. 改动清单

### 5.1 服务端配置缝（扩展既有测试，预期零生产改动）

- 位置：`enterprise/apps/web-portal/src/lib/__tests__/sso-runtime.test.ts` 的 `getPortalSsoProviderConfigServer` 描述块之后追加 ED-083 具名提供方用例组；假件沿用该文件既有约定（`@agenticx/iam-core` 模块替身 `getSsoProviderByProviderIdMock` 缺省返回空、环境逐例恢复）。
- 改之后：三例合成用例，期望均为独立字面量。一例环境回落：设合成租户环境与 `SSO_OIDC_FEISHU_SYNTHETIC_ISSUER`（合成发行方 `https://identity.example.test/feishu`）、`SSO_OIDC_FEISHU_SYNTHETIC_CLIENT_ID`（合成客户端）、`SSO_OIDC_FEISHU_SYNTHETIC_REDIRECT_URI`（合成回调 `https://portal.example.com/api/auth/sso/oidc/callback`），库行替身返回空时断言解析结果的提供方标识、发行方、客户端、回调逐项相等，作用域为缺省 `openid,profile,email`，索赔映射为缺省 `email`、`name`、`department`、`roles`、`sub` 且已验证邮箱键为未定义。二例索赔覆盖与库行命中：库行替身返回一例启用的 `oidc` 具名行（发行方/客户端/回调为上例同一合成值、作用域合成单值、索赔映射含合成已验证邮箱键名），断言库行值优先于环境缺省且该键透传。三例拒绝：发行方为既有示例域名形态（`idp.example.com` 主机）时断言以 `oidc.provider_not_configured` 拒绝。不断言密钥解密结果（无密钥时为未定义系既有语义）。本节只证明服务端配置解析，不连库、不启服务。

### 5.2 发起路径入口（扩展既有测试，预期零生产改动）

- 位置：`enterprise/apps/web-portal/src/lib/__tests__/sso-start-path.test.ts` 追加一例；被测纯函数为 `buildSsoStartPath` 与 `pickPreferredSsoProvider`（`lib/sso-provider-options.ts`，真实函数，不替换）。登录页按钮的组合调用（回跳校验后拼路径）为既有静态锚点（`app/auth/page.tsx` 369 至 376），本条不新造页面组件测试、不改页面。
- 改之后：以解析结果 `corp-saml:Corp SAML:saml,feishu-synthetic:Feishu Synthetic:oidc`（与 ED-073 路线甲同一合成清单）经 `pickPreferredSsoProvider` 择优，断言拼出路径逐字等于标准发起路径 `/api/auth/sso/oidc/start?provider=feishu-synthetic&returnTo=%2Fworkspace`（回跳为合成 `/workspace` 经编码）。期望为独立字面量，不由实现常量推导。本例与 ED-073 解析择优例分工：ED-073 证条目被选中，本例证选中后拼出的入口路径正确。

### 5.3 身份幂等连续序列与无专用面门（扩展既有测试，预期零生产改动）

- 位置：`enterprise/apps/web-portal/src/lib/__tests__/sso-identity-login.test.ts` 追加一例，假件沿用该文件既有内存替身约定（身份链接表、用户表、哈希/绑定/角色计数替身，不连真实库）。
- 改之后：以具名合成输入（提供方 `feishu-synthetic`、发行方 `https://identity.example.test/feishu`、合成主题、已验证合成邮箱）在空用户表下连续调用 `loginWithOidcClaims` 两次。第一次断言 `jitCreated` 为真且哈希、角色各恰一次、绑定恰一次；第二次紧接断言返回同一用户标识、`jitCreated` 为假，且哈希、角色、绑定计数仍各保持第一次的次数（不再建号、不再重复绑定）。既有「未验证拒绝」「已绑定保留原用户」用例不改、只回归。本节同时登记无专用面结论：门户生产代码无飞书专有入口面（检索口径见第 6 节 AC-4.1），桌面连接器与 IM 绑定证据一律不计入本分项。

### 5.4 真实租户 onsite 协议（人工证据，与离线回归分开记账）

- 位置：证据目录 `.rdflow/local/enterprise-delivery/ED-083/<当前完整提交SHA>/`（含 `task.json`、`onsite-evidence.md` 与登录截图），不新增仓库文件。
- 改之后：运维侧先行动作（不入仓、不进证据明文）：在真实飞书租户建应用并登记门户回调地址为标准 OIDC 回调路径，在提供方清单登记该提供方为 `oidc` 条目，在服务端提供方行或环境变量填发行方、客户端与回调并按该租户实际索赔名设索赔映射，回跳落点整串登记进回跳白名单。现场按序分段留痕、顺序不可交换：在飞书内打开同一门户、点企业单点登录、经飞书授权回跳工作区并核对落点无门户密码输入；核对首次登录的账号绑定与重复登录命中同一账号（两次 `account_ref` 一致、第二次无新建号迹象）；若该租户索赔不含已验证邮箱导致首次关联被拒，如实记为该分项失败结论、不放宽该门。证据正文须逐字包含机检标记 `ED-083` 与 `terminal_state` 各至少一次；无真实租户应用、回调未登记或缺截图时对应分项记 `blocked`，离线结果保留但不冒充现场通过。

### 5.5 失败即停工门

- 位置：流程约束，无对应代码文件。
- 改之后：任一新增合成用例在现行实现下失败、或现场发现具名配置解析或索赔映射的结构性缺口（如飞书索赔名无法经既有 `CLAIM_*` 覆盖表达、已验证邮箱在该租户恒缺失）时，立即停工并把失败用例与缺口落点单列报告；缺口修复须另行取得授权并修订本计划扩大第 9 节范围，不得以放宽断言、放宽已验证邮箱门或虚构索赔名结案。

## 6. FR / NFR / AC

- **FR-1**：WHEN 具名飞书提供方在服务端以库行或环境变量完整登记（合成值），THEN 配置解析出的发行方、客户端、回调、作用域与索赔映射与登记值及既有缺省逐项一致；WHEN 发行方为示例域名，THEN 以未配置错误拒绝。
  - AC-1.1：`lib/__tests__/sso-runtime.test.ts` 新增具名提供方三例断言环境回落解析、库行命中与索赔覆盖、示例发行方拒绝；期望独立于实现自产。
- **FR-2**：WHEN 清单内仅 SAML 条目与具名飞书 OIDC 条目并存，THEN 择优选中飞书条目且拼出标准 OIDC 发起路径（提供方为具名条目、回跳编码正确）。
  - AC-2.1：`lib/__tests__/sso-start-path.test.ts` 新增一例以解析加择优加拼装断言逐字路径；ED-073 的 `sso-provider-options.test.ts` 路线甲用例复跑全绿。
- **FR-3**：WHEN 同一具名提供方、发行方与主题以已验证邮箱首次登录且无既有账号，THEN JIT 建号并绑定恰各一次；WHEN 同一输入紧接重复登录，THEN 命中同一用户、`jitCreated` 为假且哈希/角色/绑定计数不再增加。
  - AC-3.1：`lib/__tests__/sso-identity-login.test.ts` 新增连续两调一例断言两次用户标识相等与三项计数不变；既有未验证拒绝与已绑定保留两例复跑全绿。
- **FR-4**：WHEN 检索门户生产源码，THEN 不存在飞书专用按钮、路由、策略、JSAPI 或授权码面，飞书字样仅出现在合成测试夹具中，整条不以桌面连接器或 IM 绑定证据计登录。
  - AC-4.1：执行 `rg -n "jsapi|authcode|js_code|tenant_access_token" enterprise/apps/web-portal/src` 退出码为 1；执行 `rg -n -i "feishu" enterprise/apps/web-portal/src` 的命中行全部落在 `__tests__` 测试文件内（生产文件零命中）。
- **FR-5**：WHEN 真实飞书租户应用、回调登记与索赔映射就位并在飞书内打开门户，THEN 经既有企业单点登录完成授权回跳工作区，首次与重复登录两次同一账号别名一致，缺任一条件记 blocked。
  - AC-5.1：以命令 `test -s ".rdflow/local/enterprise-delivery/ED-083/$(git rev-parse HEAD)/onsite-evidence.md" && grep -q "ED-083" ".rdflow/local/enterprise-delivery/ED-083/$(git rev-parse HEAD)/onsite-evidence.md"` 判定现场证据存在，并由验收人实际打开截图逐项核对两次登录与落点（任一缺失即记 blocked）。
- **NFR-1**：不造面门：本条零生产改动、不新增飞书入口面、不改身份与回跳语义；以 `git diff --name-only` 核对变更文件集与第 9 节逐字一致且无依赖清单变更。
  - AC-NFR1.1：验收时以差异清单断言全部落在第 9 节允许范围内，且第 7 节命令中的 ED-073 回归文件（解析择优、手机回调）保持全绿、结论未被改写。
- **NFR-2**：不放宽门：邮箱已验证门、示例发行方拒绝、回跳整串白名单与身份绑定语义一律不变；失败不得以放宽断言结案（第 5.5 节停工门即此门）。
  - AC-NFR2.1：`sso-identity-login.test.ts` 的未验证拒绝用例与 `sso-runtime.test.ts` 的示例发行方用例复跑全绿，且差异清单中无第 9 节外生产文件改动。

## 7. 测试命令

运行前准备：离线部分需 `enterprise/` 已装依赖（工作目录 `enterprise/apps/web-portal`），全程内存假件与合成提供方值，不连真实提供方、不连真实库、不启服务。命令含本条三组新增断言与 ED-073 两组回归断言（解析择优、手机回调），后者只复跑不改写。现场部分（5.4）另需真实飞书租户应用、回调登记与索赔映射，凭据只经运维侧提供、不写进仓库或证据明文。

```bash
(cd enterprise/apps/web-portal && npx vitest run src/lib/__tests__/sso-runtime.test.ts src/lib/__tests__/sso-start-path.test.ts src/lib/__tests__/sso-identity-login.test.ts src/lib/__tests__/sso-provider-options.test.ts src/app/api/auth/sso/oidc/__tests__/mobile-callback.test.ts)
```

现场部分（环境就位后）：按 5.4 顺序在飞书内执行打开门户、授权回跳、首次与重复两次登录并分段留证；无真实租户或缺任一条件时对应分项记 blocked，不进入本命令。

### 7.1 完成判定

- 判定命令：`(cd enterprise/apps/web-portal && npx vitest run src/lib/__tests__/sso-runtime.test.ts src/lib/__tests__/sso-start-path.test.ts src/lib/__tests__/sso-identity-login.test.ts src/lib/__tests__/sso-provider-options.test.ts src/app/api/auth/sso/oidc/__tests__/mobile-callback.test.ts)`
- 说明：本命令在仓库根目录执行。退出码为 0 只证明离线合成段（具名配置缝、发起路径、身份幂等连续序列，及 ED-073 解析择优与手机回调回归）成立；因真实飞书租户分项在 onsite 证据齐备前恒为 blocked，整条结论上限 `blocked` 并分段记账，直至 5.4 现场核对完成后才可按 C-01 记 `passed`。

## 8. 回滚方式

删除本条在三个测试文件中新增的用例块即完成回滚；本条预期零生产改动，无接口、配置与数据面变更可回退（运维侧真实提供方登记属部署动作、回滚为删除该登记，不在本条代码回滚内）。现场证据与 C-01/C-02 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，均为门户应用内既有测试文件：

```text
enterprise/apps/web-portal/src/lib/__tests__/sso-runtime.test.ts
enterprise/apps/web-portal/src/lib/__tests__/sso-start-path.test.ts
enterprise/apps/web-portal/src/lib/__tests__/sso-identity-login.test.ts
```

- 不得碰的文件或函数：全部生产代码（登录页 `app/auth/page.tsx`、发起与回调路由、`lib/sso-runtime.ts` 与 `lib/sso-provider-options.ts` 实现、`lib/sso-return-to.ts`、`lib/auth-runtime.ts`、`lib/session.ts` 与会话续期面）、ED-073 已整合的两个测试文件（`sso-provider-options.test.ts` 的路线甲断言与 `mobile-callback.test.ts` 手机回调三例，只回归不改写）、认证与身份包（`@agenticx/auth`、`@agenticx/iam-core` 全部）、ED-061 桌面登录与设备流文件、桌面飞书长连接与连接器文件、原生移动端 `mobile/` 全部、部署配置与环境样例文件。
- 飞书路线乙与 JSAPI 授权码面未立项前不得实施：不新增飞书入口、按钮、路由或专用策略，不放宽已验证邮箱、示例发行方与回跳白名单门。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

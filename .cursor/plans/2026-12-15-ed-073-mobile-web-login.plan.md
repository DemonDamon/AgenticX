# ED-073 手机网页登录（SSO 与飞书免登）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划基线分支 `integration/enterprise-delivery`，提交 `922059ad72313befee50ee471089099cff7957f2`；源码考证于 04 树 `feat/ed-portal` 同一提交（04 树先以 `git merge --ff-only integration/enterprise-delivery` 快进成功，再逐锚点静态核对），2026-12-15。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。用户决策（2026-12-15）：手机网页是手机访问的已接受交付形态，原生 iOS/Android/Harmony 应用作为独立序列项剥离，不在本条内；本条范围是手机浏览器登录（SSO + 飞书免登）进入同一账号/会话体系。

---

## 1. Goal

手机浏览器打开同一门户，经 SSO（OIDC/SAML）进入同一企业账号会话并直达原目标页（深链回跳不丢），已登录 Cookie 在手机浏览器重开工作区时直达、页面可见期自动续期不反复跳登录；飞书免登在路线拍板与真实租户应用就位前如实记 blocked，不以 SSO 或续期证据冒充，窄屏工作面复用 ED-072 已合入外壳。

## 2. 根因与证据

对应主规划 G-03 手机网页面（主规划第 8 节 W2 的 WT04 队列含 073；ED-072 手机网页任务访问、ED-074 手机进度与本条构成手机网页三段）。口径以 `../wave0/04-review.md` 优先于 `04.md`：072–074 的目标是手机网页而非原生客户端，`mobile/` 原生客户端不是手机网页；顺序定死为先验证会话/历史/产出，再分别验证单点登录与飞书免登；已有浏览器会话续期不证明飞书免登。源码考证结论：SSO 进入链（发起、回调、身份落账、双 Cookie、回跳校验、工作区门、可见期续期）真实存在且可离线钉死；飞书免登在门户无入口、无路由，整分项当前无实现可验。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| OIDC 发起：按请求提供方加已配置候选逐个解析（不可用者跳过、首个错误留存），断言协议后取服务端提供方配置，生成 PKCE 并写签名 state Cookie（10 分钟），重定向至授权地址 | `enterprise/apps/web-portal/src/app/api/auth/sso/oidc/start/route.ts` 的 `GET` 与 `resolveProviderCandidates` | 30 至 112 |
| OIDC 回调：验 state Cookie 后交换授权码，解析身份主题并经 `loginWithOidcClaims` 落账，向原目标重定向并写 access/refresh 双 Cookie（httpOnly、sameSite lax、path `/`），清 state Cookie；失败重定向登录页并带错误码、记登录失败审计 | `enterprise/apps/web-portal/src/app/api/auth/sso/oidc/callback/route.ts` 的 `GET`、`mapCallbackError`、`recordPortalSsoLoginFailed` | 65 至 148；`loginWithOidcClaims` 调用 92 至 101；写 Cookie 108 至 126 |
| 身份落账核心（ED-061/ED-092 共用的登录缝）：按提供方加发行方加主题查身份绑定，已绑定直接取原用户且不回退邮箱断言账号，未绑定须邮箱已验证才绑定既有账号、无账号则哈希后 JIT 建号并赋白名单角色；停用/锁定拒绝发证；成功记登录审计 | `enterprise/apps/web-portal/src/lib/auth-runtime.ts` 的 `loginWithOidcClaims`、`issueTokensForUser`；文件头自 `@agenticx/iam-core` 引入的绑定/建号/审计缝 | 353 至 503；导入 9 至 24 |
| 提供方配置与协议门：服务端配置先查库内提供方行（启用与协议不符即拒绝）后回落环境变量；策略协议只接受 `oidc` 或 `saml` 两类，其余在解析层按 `oidc` | `enterprise/apps/web-portal/src/lib/sso-runtime.ts` 的 `getPortalSsoProviderConfigServer`、`assertPortalSsoStrategyProtocol`；`lib/sso-provider-options.ts` 的 `parseSsoProviders`、`pickPreferredSsoProvider`、`buildSsoStartPath` | sso-runtime 85 至 100、150 至 190；provider-options 全文 1 至 52 |
| 登录页企业 SSO 入口：无提供方时按钮禁用；点击先经既有回跳校验再拼发起路径；密码登录同样只接受本站相对回跳。页面内无飞书登录按钮（微信按钮为占位提示） | `enterprise/apps/web-portal/src/app/auth/page.tsx` 的 `ssoProviders`、SSO 按钮 `onClick`、`handleSignIn` 回跳段 | 62、354 至 380、100 至 108 |
| 回跳校验是整串精确匹配白名单：非本站相对路径、双斜杠开头、未登记整串一律回落 `/workspace`——带查询的手机深链只有整串登记才不丢，严格白名单下未登记查询串必然回落（ED-061 AC-2.2 已记同一限制，本条不放宽） | `enterprise/apps/web-portal/src/lib/sso-return-to.ts` 的 `resolveReturnToOrDefault`；`lib/__tests__/sso-start-path.test.ts` 的回落用例 | 1 至 11；测试 28 至 39 |
| 会话与 Cookie：access 与 refresh Cookie 名为 `agenticx_access_token` 与 `agenticx_refresh_token`，Secure 由 `AUTH_COOKIE_SECURE` 覆盖或生产环境决定；工作区服务端以 Cookie 解析会话（验签加库内状态水合，停用/锁定拒绝，失败以 refresh 轮换兜底），无会话不进工作区 | `enterprise/apps/web-portal/src/lib/session.ts` 的 `ACCESS_COOKIE`、`REFRESH_COOKIE`、`isAuthCookieSecure`、`getSessionAuthFromCookies`、`getWorkspaceSessionFromCookies`；`app/workspace/page.tsx` 的工作区门 | 6 至 20、88 至 142；workspace page 3 至 6 |
| 可见期续期：仅页面可见且临近过期（10 分钟窗口）或过期时刻未知时续期；续期响应租户/用户与本页主体不一致时不替换本地态并提示重登；外壳以 60 秒定时加聚焦加可见性变化三路触发 | `enterprise/apps/web-portal/src/lib/session-keepalive.ts` 的 `shouldRenewVisibleSession`、`refreshSessionKeepalive`；`components/WorkspaceShell.tsx` 的续期效果段 | keepalive 1、26 至 69；外壳 374 至 410；续期路由 `app/api/auth/refresh/route.ts` 的 `GET` 58 至 87 |
| 飞书免登当前不存在：门户源码检索飞书登录入口零命中，提供方协议仅 `oidc` 与 `saml`；ED-061 已记路线甲（通用 OIDC 提供方配置）与路线乙（专用策略）未拍板，且桌面飞书长连接与连接器授权是机器人/连接器面、不是企业登录 | 门户 `src` 内飞书检索零命中；`sso-runtime.ts` 协议断言段；ED-061 计划第 2 节总览与阻塞 B-2 | 见左列 |
| ED-072 窄屏面已合入（外壳窄屏抽屉、历史与托管访问、产物面板 overlay 均在同一门户），本条登录成功落点 `/workspace` 后即由该外壳承接；本条不改造外壳 | `components/WorkspaceShell.tsx` 的窄屏侧栏段；04 树集成提交 `53ff828da`、`9257228ba` | 外壳 440 起 |

结论：本条只补两件事——把 SSO 进入链在手机浏览器等价路径上以假提供方、假身份缝离线钉死（深链回跳、双 Cookie、已登录直达、可见期续期、主体不一致拒绝），并把飞书免登定为路线拍板门：拍板前零入口、整分项 blocked；拍板甲（通用 OIDC 提供方）时只剩运维配置与一条合成断言；拍板乙时停工另立子规划。真实手机、真实身份提供方、真实飞书租户应用三项现场证据各自单独记账，任一缺失时整条上限 blocked。

## 3. In scope / Out of scope

### In scope（本条离线全程合成数据，不连真实提供方、不启服务）

- SSO 手机链离线回归（新建回调测试）：假 state 校验、假授权码交换、假身份落账三缝驱动真实回调路由，断言深链重定向、双 Cookie 属性与 state 清除，及失败路径不发会话（见 5.1）。
- 手机深链拼装与回落回归（扩展既有 start-path 测试）：手机工作区深链经 `buildSsoStartPath` 拼装后，被发起路由与回调消费的回跳取值与登记结果一致（见 5.1）。
- 已登录直达与移动可见期续期回归（扩展既有会话与续期测试）：有效 Cookie 解析出同一主体会话、隐藏不可见时不续期、回到可见且临期时续期、主体不一致时拒绝替换（见 5.2）。
- 飞书免登分界与条件门：拍板前无入口证据、拍板甲后的配置断言、拍板乙的停工条件（见 5.3）；真实手机与真实提供方现场协议（见 5.4，缺条件记 blocked）。

### Out of scope

- 原生移动应用的一切：`mobile/` 目录的 Expo 工程、EAS 构建、上架配置与鸿蒙工程（用户决策剥离为独立序列项 ED-075/076/077，本条不验证、不上架、不以模拟器冒充真机）。
- 为手机另建页面、路由、数据面或专用登录接口；ED-072 外壳与产物面板的改造（只消费其已合入面）。
- 飞书乙路线（`@agenticx/auth` 专用策略）的实现与任何飞书入口代码（ED-061 阻塞 B-2 未拍板前）；桌面飞书长连接、连接器授权与 IM 绑定面（不是企业登录，不得改造冒充）。
- 放宽回跳白名单校验、修改 Cookie 策略、放宽身份绑定或邮箱验证门（发现缺口停工单列，不在本条内改语义）。
- 关页/后台推送（ED-074）、三端会话存储统一（ED-078）、跨端额度与配置同步（ED-026）、桌面端与管理员端登录改造（ED-061 面）。

## 4. 契约引用

实现 C-01（交付记录）与 C-02（对齐任务），字段原样照抄；跨端映射只用脱敏别名，不回写线上数据：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-073`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 分段写明 SSO 离线链、已登录直达与续期、飞书免登、真实环境四项结论；飞书或真实环境任一分项未验时整条上限 `blocked`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。本条同一映射指：同一企业账号在电脑浏览器与手机浏览器登录后打开同一工作区会话时，三端引用同一 `account_ref` 与同一 `session_ref`；登录方式只进 `event_refs` 的脱敏步骤别名（如 `sso-login`、`feishu-login`），不写真实提供方标识与凭据。
- 现行接口与状态名原样照抄，不新增：发起路径 `/api/auth/sso/oidc/start` 与 `/api/auth/sso/saml/start`，参数名 `provider`、`returnTo`；Cookie 名 `agenticx_access_token`、`agenticx_refresh_token`、`agenticx_oidc_state_portal`；提供方环境变量 `NEXT_PUBLIC_SSO_PROVIDERS` 格式 `id:Label[:oidc|saml]`；回跳白名单环境变量 `SSO_RETURN_TO_ALLOWLIST`；Cookie 安全开关 `AUTH_COOKIE_SECURE`；错误码沿用回调映射的 `oidc.invalid_state`、`oidc.email_unverified`、`oidc.user_not_found`、`oidc.account_disabled`、`oidc.provider_not_configured`、`oidc.provider_disabled`；续期端点 `/api/auth/refresh?format=json` 返回字段 `tenantId`、`userId`、`expiresAt`。
- 现状与验收分账口径：SSO 离线全绿只证明代码路径合成成立，不证明真实身份提供方联通；续期成功不证明飞书免登成立；已登录直达不证明首次登录成立。任何分项的通过结论必须出现其判定证据本身。

## 5. 改动清单

### 5.1 SSO 手机链离线回归（新建回调测试，预期零生产改动）

- 位置：新建 `enterprise/apps/web-portal/src/app/api/auth/sso/oidc/__tests__/mobile-callback.test.ts`；被测面为回调路由 `GET` 与登录页拼装纯函数 `buildSsoStartPath`（`lib/sso-provider-options.ts`）、回跳校验 `resolveReturnToOrDefault`（`lib/sso-return-to.ts`，真实函数，不替换）。
- 改之前：既有回调测试只覆盖 state 不匹配一例与失败审计、提供方禁用、协议断言；成功路径的深链重定向与双 Cookie 写入、未登记深链回落工作区均无断言。假件模式沿用既有审计测试约定（模块替身三缝：`next/headers` Cookie 读、SSO 运行时配置与客户端、`auth-runtime` 落账）。
- 改之后：三例合成用例。第一例成功链：state 替身返回含手机深链回跳（合成 `/workspace?session=synthetic-session`，预先以整串登记进替身环境 `SSO_RETURN_TO_ALLOWLIST`），交换替身返回合成声明与映射，落账替身返回合成双令牌；断言响应为重定向且落点等于该深链、access 与 refresh 两 Cookie 均写入且属性为 httpOnly、`sameSite=lax`、`path=/`、state Cookie 被清（maxAge 为 0），落账替身被以该提供方与主题调用一次。第二例回落链：同一深链不登记进白名单时，断言已登录但落点回落 `/workspace`（只钉现状，登记要求写进第 7 节现场前置，不放宽校验）。第三例失败链：state 替身抛 `oidc.invalid_state` 时断言落点为登录页带该错误码、落账替身零调用、无会话 Cookie 写入。期望均为独立字面量，不由实现常量推导。

### 5.2 已登录直达与移动可见期续期回归（扩展既有测试，预期零生产改动）

- 位置：`enterprise/apps/web-portal/src/lib/__tests__/session-disabled.test.ts` 追加直达用例（沿用其合成 Cookie 替身与公共入口 `getSessionAuthFromCookies`）；`enterprise/apps/web-portal/src/lib/session-keepalive.test.ts` 追加两例；续期路由以既有 `app/api/auth/refresh/__tests__/route.test.ts` 复跑锁定 Cookie 轮换，不新造路由替身。
- 改之后：直达用例断言合成有效 Cookie 解析出同一合成主体（用户、租户、作用域）且透传同一 access 值，停用账号仍为无会话（既有用例不改）。续期两例：其一，过期时刻远在窗口外且可见时 `shouldRenewVisibleSession` 为假、切回不可见时恒假、时刻未知且可见时为真（手机浏览器切后台再回前台的合成时序）；其二，续期响应主体用户与本页不一致时 `refreshSessionKeepalive` 只触发主体不一致回调、绝不触发已续期回调（既有租户不一致用例保留）。假件仅为内存合成值，不连库、不启服务。

### 5.3 飞书免登分界门（无生产改动，拍板后条件实施）

- 位置：证据面为门户登录入口检索与 `lib/__tests__/sso-provider-options.test.ts`（拍板甲时追加）；本节不新增飞书路由、按钮或策略代码。
- 改之后：ED-061 阻塞 B-2 未拍板前，判定为：登录页与门户源码无飞书登录入口（以第 6 节检索命令的零命中为据）、IM 绑定与连接器授权不计登录证据、整分项记 blocked。拍板为路线甲（飞书作为通用 OIDC 提供方）后，本节实施只剩两步：运维侧把该提供方以 `oidc` 协议登记进提供方清单与服务端提供方行（配置不入仓）、并在本条测试文件追加一条断言（该条目解析出 `oidc` 协议且被 `pickPreferredSsoProvider` 在无其他 `oidc` 条目时选中）；真实租户免登仍须第 5.4 节现场证据。拍板为路线乙时停工，本节作废并另立子规划，不在本文件扩写专用策略。

### 5.4 真实环境现场协议（人工证据，与离线回归分开记账）

- 位置：证据目录 `.rdflow/local/enterprise-delivery/ED-073/<当前完整提交SHA>/`（含 `task.json` 与 `onsite-evidence.md` 及登录截图），不新增仓库文件。
- 改之后：按序分段执行并逐项留痕，顺序不可交换：先在真实手机浏览器以企业 SSO 登录同一门户深链，核对落点为原深链且工作区可达；再在已登录手机浏览器关闭重开工作区核对直达与会话列表；再核对页面切后台回前台后自动续期不跳登录。飞书段在 B-2 拍板甲且真实租户应用、回调登记与用户属性映射就位后单独执行，证据中两条登录路径结论分开写，SSO 与续期证据不得顶替飞书结论。证据文件正文须逐字包含机检标记 `ED-073`、`手机网页` 与 `terminal_state` 各至少一次；无真实手机、缺任一登录条件或缺截图时对应分项记 `blocked`，离线结果保留但不冒充现场通过。

### 5.5 失败即停工门

- 位置：流程约束，无对应代码文件。
- 改之后：任一新增合成用例在现行实现下失败、或现场发现手机浏览器结构性缺口（如深链在登记白名单后仍丢失、Cookie 策略在真实手机域下被拒、可见性回前台不触发续期）时，立即停工并把失败用例与缺口落点单列报告；缺口修复须另行取得授权并修订本计划扩大第 9 节范围，不以放宽断言、放宽白名单或改写校验语义结案。

## 6. FR / NFR / AC

- **FR-1**：WHEN 手机浏览器以已登记整串深链回跳发起 OIDC 登录且提供方交换成功，THEN 回跳落点为原深链、双会话 Cookie 写入、state Cookie 清除，落账以该提供方与主题调用一次。
  - AC-1.1：`app/api/auth/sso/oidc/__tests__/mobile-callback.test.ts` 成功链用例断言重定向落点、两 Cookie 属性、state 清除与落账调用入参；命令 `npx vitest run src/app/api/auth/sso/oidc/__tests__/mobile-callback.test.ts src/lib/__tests__/sso-start-path.test.ts`。
- **FR-2**：WHEN 深链整串未登记或回跳非法（双斜杠开头、缺失），THEN 成功登录落点回落 `/workspace`，state 失败时不发会话 Cookie 且不调用落账。
  - AC-2.1：同一回调测试的回落与失败两例断言落点与零调用；既有 `lib/__tests__/sso-start-path.test.ts` 回落用例复跑全绿，期望独立于实现自产。
- **FR-3**：WHEN 手机浏览器重开工作区且 Cookie 有效，THEN 解析出同一主体会话直达；WHEN 页面由不可见回到可见且临近过期，THEN 触发续期并仅在主体一致时更新本地态。
  - AC-3.1：`lib/__tests__/session-disabled.test.ts` 直达用例与 `lib/session-keepalive.test.ts` 两例断言主体一致才续期、用户不一致只触发不一致回调；既有续期路由测试复跑断言双 Cookie 轮换与主体字段。
- **FR-4**：WHEN ED-061 阻塞 B-2 未拍板，THEN 门户不存在飞书登录入口，真实环境记录中不存在飞书免登通过项，整分项记 blocked。
  - AC-4.1：执行 `rg -n "feishu" enterprise/apps/web-portal/src/app/auth/` 退出码为 1 且验收记录的 `reason` 飞书分项为 blocked；拍板甲后追加 `lib/__tests__/sso-provider-options.test.ts` 的合成提供方解析断言并复跑。
- **FR-5**：WHEN 真实手机、真实身份提供方与真实飞书租户应用就位，THEN 三段现场操作各自留证且结论分开记录，缺任一段记 blocked。
  - AC-5.1：以命令 `test -s ".rdflow/local/enterprise-delivery/ED-073/$(git rev-parse HEAD)/onsite-evidence.md" && grep -q "手机网页" ".rdflow/local/enterprise-delivery/ED-073/$(git rev-parse HEAD)/onsite-evidence.md"` 判定现场证据存在，并由验收人实际打开截图逐项核对三段各自成立（任一缺失即记 blocked）。
- **NFR-1**：形态门：交付面全部落在既有门户测试文件内，无原生移动工程、无移动专用页面与登录路由；以 `git diff --name-only` 核对变更文件全部落在第 9 节允许范围内。
  - AC-NFR1.1：验收时以差异清单断言无 `mobile/`、无新页面路由文件混入，且既有 SSO 与会话用例（身份落账、续期路由、会话停用三文件）保持全绿。
- **NFR-2**：不放宽门：回跳校验、state 校验、邮箱验证与身份绑定、Cookie 安全属性一律不变，失败不得以放宽断言结案（第 5.5 节停工门即此门）。
  - AC-NFR2.1：`app/api/auth/sso/oidc/__tests__/mobile-callback.test.ts` 三例含拒绝路径断言全绿，且差异清单中无第 9 节外生产文件改动。

## 7. 测试命令

运行前准备：离线部分需 `enterprise/` 已装依赖（工作目录 `enterprise/apps/web-portal`），全程合成假件与内存值，不连真实身份提供方、不启服务。现场部分（5.4）另需真实手机浏览器、真实身份提供方配置与（拍板后）真实飞书租户应用，凭据只经运维侧提供、不写进仓库或证据明文；深链现场验证前须由部署侧把深链整串登记进 `SSO_RETURN_TO_ALLOWLIST`，未登记时只允许记回落结论、不允许改校验。

```bash
(cd enterprise/apps/web-portal && npx vitest run src/app/api/auth/sso/oidc/__tests__/mobile-callback.test.ts src/lib/session-keepalive.test.ts src/lib/__tests__/session-disabled.test.ts src/lib/__tests__/sso-start-path.test.ts src/lib/__tests__/sso-identity-login.test.ts src/app/api/auth/refresh/__tests__/route.test.ts)
```

现场部分（环境就位后）：按 5.4 顺序在真实手机浏览器执行 SSO 登录、已登录直达续期、飞书免登（如拍板）三段并分段留证；无真实手机或缺任一登录条件时对应分项记 blocked，不进入本命令。

### 7.1 完成判定

- 判定命令：`(cd enterprise/apps/web-portal && npx vitest run src/app/api/auth/sso/oidc/__tests__/mobile-callback.test.ts src/lib/session-keepalive.test.ts src/lib/__tests__/session-disabled.test.ts src/lib/__tests__/sso-start-path.test.ts src/lib/__tests__/sso-identity-login.test.ts src/app/api/auth/refresh/__tests__/route.test.ts)`
- 说明：本命令在仓库根目录执行。退出码为 0 只证明离线合成段（SSO 手机链、已登录直达、移动可见期续期）成立；因飞书免登分项在拍板与真实租户证据齐备前恒为 blocked、真实手机段未取证时整条上限 blocked 并分段记账，直至 5.4 三段现场核对完成后才可按 C-01 记 `passed`。

## 8. 回滚方式

删除新建测试文件 `enterprise/apps/web-portal/src/app/api/auth/sso/oidc/__tests__/mobile-callback.test.ts` 并还原 `lib/session-keepalive.test.ts`、`lib/__tests__/session-disabled.test.ts`、`lib/__tests__/sso-start-path.test.ts` 的追加用例即完成回滚；本条预期零生产改动，无接口、配置与数据面变更可回退。现场证据与 C-01/C-02 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，均为 04 树根目录下的路径：

```text
enterprise/apps/web-portal/src/app/api/auth/sso/oidc/__tests__/mobile-callback.test.ts
enterprise/apps/web-portal/src/lib/session-keepalive.test.ts
enterprise/apps/web-portal/src/lib/__tests__/session-disabled.test.ts
enterprise/apps/web-portal/src/lib/__tests__/sso-start-path.test.ts
enterprise/apps/web-portal/src/lib/__tests__/sso-provider-options.test.ts
```
- 协调方补登（2026-12-15）：路线甲断言落点 `sso-provider-options.test.ts`，依据 §5.3/AC-4.1（原 §9 清单遗漏），仅补登测试文件，不扩大生产范围。


- 不得碰的文件或函数：全部生产代码（登录页 `app/auth/page.tsx`、发起与回调路由、`sso-runtime.ts`、`sso-provider-options.ts` 实现、`sso-return-to.ts`、`session.ts` 与 `session-keepalive.ts` 实现、`auth-runtime.ts`、续期与登录路由）、认证与身份包（`@agenticx/auth`、`@agenticx/iam-core` 全部）、ED-072 外壳与产物面板文件（只消费已合入面）、ED-061 设备流与桌面登录文件、原生移动端 `mobile/` 全部。
- 飞书路线（ED-061 阻塞 B-2）未拍板前不得实施对应分支：不新增飞书入口、按钮、路由或专用策略；拍板乙时停工另立子规划。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录（第二批）

- 决策记录（2026-12-15 第二批用户确认）：飞书免登采用路线甲：通用 OIDC 提供方配置接入（仅剩配置 + 断言面）；路线乙专用策略不立项。真实租户应用与回调登记仍属 onsite 证据。

# ED-073 手机网页登录跟进（移动 SSO 整链、飞书路线甲呈现与视口离线闭环）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，源码树 `04-portal` 分支 `feat/ed-portal`，两边提交都是 `45587190c`（起草时在 04 树先 `git merge --ff-only integration/enterprise-delivery` 自 `c5eaa4c7f` 快进成功，再逐锚点静态核对加两轮 transient 进程内探针，探针文件已删除、04 树 `git status --porcelain` 为空，2026-12-17）。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本计划是已合入的 `2026-12-15-ed-073-mobile-web-login.plan.md`（ED-073 原计划，两提交 `75bd17ae9` 等）与 `2026-12-16-ed-083-feishu-portal-login-runtime.plan.md`（ED-083 跟进，提交 `76ae5a65c`、`8d34b2901`）的跟进：原计划与 ED-083 的全部范围原样继承、不重做、不改其断言语义；本跟进只把「手机 UA + 飞书合成提供方 + 真实签名状态 + 登录页窄视口」这条从未被任何单测组合过的整链离线钉死。无对话上下文的实施者只需本文件加上述两份原计划即可落地。

---

## 1. Goal

用户已确认清单第 73 行「手机网页版登录：单点登录、飞书免登」（must-complete）必须完成。起草探针已证：手机 UA（含飞书 WebView 形态 UA 字面量）下，以合成飞书提供方 `feishu-synthetic` 发起标准 OIDC、`returnTo=/workspace` 经真实签名 state 往返、回调发双会话 Cookie 并落 `/workspace`，全链无 UA 分支、无代码级阻断；登录页在 390px 视口下企业 SSO 按钮在场、启用且点击拼出同一标准发起路径。本条实施只补两件永久测试（整链组合用例 + 登录页窄视口用例）与一处视口测试配置接线（include 加一行、别名数组顺序修正），预期零生产改动。实施完成且第 7.1 节判定命令全绿后，清单第 73 行可按「离线合成闭环」口径划线（口径与剩余项见第 5.5 节、结尾协调方口径）；真实飞书租户与真机证据单列缺口，不冒充已验。

## 2. 根因与证据

对应主规划 G-03 手机网页面（主规划第 8 节 W2 的 WT04 队列含 073；ED-072 手机网页任务访问、ED-074 手机进度与本条构成手机网页三段）。口径继承 ED-073 原计划：手机网页是手机访问的已接受交付形态，原生移动应用剥离为独立序列项；顺序为先会话/历史/产出、再单点登录与飞书免登；已有浏览器会话续期不证明飞书免登。路线甲已两度拍板（ED-073 第二批决策 + ED-083 跟进）：飞书免登 = 把飞书登记为一条通用 OIDC 提供方，走既有企业 SSO 按钮与标准授权链，不建专用策略、不建 JSAPI 授权码链，本跟进不重开路线乙。

考证结论分三层，如实分账：

- **通用链与 ED-073/083 既有钉死真实存在且在当前 HEAD 全绿**（起草复跑：门户八文件 43 例 + 认证包索赔测试 20 例全过，命令见探针行 P0）。但既有钉死是碎片化的：手机回调用例用 `corp-oidc` 且 mock 掉状态校验、发起回落用例 mock 掉签名生成并用假回跳解析、飞书形态用例只测纯函数与直调落账——没有任何一例把「移动 UA + 具名飞书合成提供方 + 真实签名 state + 回调发证 + `/workspace` 落点」串成整链，也没有任何登录页组件测试（门户 `src/app/auth` 下测试文件为零，全仓仅 `WorkspaceShell.modes.test.tsx` 与 `chat-error-i18n.test.tsx` 两个 tsx 测试）。
- **起草探针判定：整链与窄视口在现行实现下均成立，无需改生产代码**（探针 P1/P2，全文见下表）。探针同时发现两个接线级事实：真实状态签名拒绝低熵密钥（既有测试因全程 mock 签名层从未触达），永久用例必须用高熵合成密钥；登录页组件测试要进既有视口测试配置，必须给 `oidc-error-codes` 子路径加一条前置别名，否则解析失败（既有配置的别名构造过滤了通配路径、精确别名前缀误配）。
- **真实世界剩余项与代码阻断无关**：飞书应用注册、回调登记、提供方行配置、索赔形态盘点、真机 WebView Cookie 行为五项只能在目标环境观察，逐项列在第 5.5 节（R1–R4），引用 ED-083 第 5.5/5.6/5.7 节，不在本条重造。探针未发现任何「需要租户侧数据才能写代码」的阻断项，因此本条不设条件实施分支。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| HEAD 与既有钉死复跑（探针 P0，起草时在 04 树进程内执行、未写仓库文件）：`45587190c` 下门户八文件（手机回调、发起回落、提供方解析、发起路径、身份登录、配置解析、会话停用、续期纯函数）43 例全绿，认证包 `oidc-claims.test.ts` 20 例全绿。ED-083 连续幂等例（`feishu-synthetic` + 主题 `union-synth-1` 连续两调）与 V1–V6 索赔形态例都在 HEAD 且为绿，本条只回归不重写 | `enterprise/apps/web-portal/src/app/api/auth/sso/oidc/__tests__/mobile-callback.test.ts`；`src/lib/__tests__/sso-identity-login.test.ts` 97 至 104（连续两调）；`enterprise/packages/auth/src/services/__tests__/oidc-claims.test.ts` 79 至 122（V1–V6） | 见左列 |
| OIDC 发起路由：只读 URL 的 `provider` 与 `returnTo` 参数（回跳经真实 `resolveReturnToOrDefault` 校验），按候选逐个取服务端提供方配置，`buildStateCookieValue` 生成签名 state Cookie 后重定向授权地址；全路由无请求头读取（UA 不参与任何分支，探针 P1 第二例为动态印证） | `enterprise/apps/web-portal/src/app/api/auth/sso/oidc/start/route.ts` 的 `GET`、`resolveProviderCandidates`、写 state Cookie 段（`httpOnly`、`secure: isAuthCookieSecure()`、`sameSite: "lax"`、`path: "/api/auth/sso/oidc"`、`maxAge: 600`） | 48、50、51、82 至 107（写 Cookie 100 至 107） |
| OIDC 回调路由：验 state Cookie 后交换授权码，索赔主题经 `resolveOidcIdentitySubject` 解析、`loginWithOidcClaims` 落账，向经校验 `returnTo` 重定向并写双会话 Cookie（`httpOnly`、`sameSite: "lax"`、`secure: isAuthCookieSecure()`、`path: "/"`，access 时长为令牌过期秒数、refresh 为 7 天）并清 state Cookie；失败重定向登录页带错误码且不发会话 | `enterprise/apps/web-portal/src/app/api/auth/sso/oidc/callback/route.ts` 的 `GET`、`mapCallbackError`（交换 83 至 89、主题 90、登录调用 92 至 103、回跳 104、写 Cookie 105 至 127） | 65 至 148 |
| 真实签名层（既有测试全程 mock、从未触达）：`buildStateCookieValue` 把提供方、回跳、随机 state/nonce/verifier 与过期时刻签名编码进 Cookie 值，`validateStateFromCookie` 验签并比对 state。起草探针实测：密钥为 `"x"×32` 时真实签名抛低熵拒绝并被发起路由收成 `oidc.start_failed`；换高熵合成密钥后直调与整链均成功。永久用例零 mock 本层，密钥字面量见 5.1 | `enterprise/packages/auth/src/services/oidc-state.ts` 的 `buildStateCookieValue`、`validateStateFromCookie`、`encodeSignedState` | 41 至 62、64 至 77 |
| 登录页 SSO 入口（移动端唯一入口）：提供方清单经 `getPortalSsoProviderOptions` 解析（`useMemo`），无提供方时按钮禁用；点击先经 `resolveReturnToOrDefault(searchParams.get("returnTo"))` 再 `buildSsoStartPath(pickPreferredSsoProvider(...))` 拼标准发起路径并赋值 `window.location.href`。页内无飞书专有按钮、无 UA 读取（探针 P2 为 390px 动态印证） | `enterprise/apps/web-portal/src/app/auth/page.tsx` 的 `ssoProviders`（62）、企业 SSO 按钮（`disabled={ssoProviders.length === 0}` 488、`onClick` 490 至 495、`enterpriseSso` 标签 497） | 62、488 至 497 |
| 窄视口布局面（静态锚点）：页级 viewport 为 `device-width`、`initialScale: 1`、`viewportFit: "cover"`、`interactiveWidget: "resizes-content"`；登录页网格单列起步、品牌区 `hidden ... lg:flex` 只在宽屏显示、登录卡 `w-full max-w-md`、底部三按钮 `grid-cols-3`；SSO 按钮为设计系统 `sm` 尺寸（`h-8` 即 32px 高、标签为短文案「企业 SSO」/「Enterprise SSO」）。jsdom 无布局引擎，本条组件用例只钉「在场、启用、点击拼路径」，不钉像素高度（高度口径见结尾开放决策 D2） | `enterprise/apps/web-portal/src/app/layout.tsx` 的 `viewport`（49 至 54）；`app/auth/page.tsx` 网格 270、品牌区 272、卡片 311、三按钮 475；`enterprise/packages/ui/src/components/ui/button.tsx` 的 `sm` 尺寸 21 | 见左列 |
| 提供方呈现纯函数与回跳校验（ED-073/083 已钉、本条只回归）：清单条目 `id:Label[:oidc\|saml]`、择优取首个 `oidc`、按协议拼发起路径并编码参数；回跳为整串精确白名单，`/workspace` 在登记与未登记两种情形下落点都是 `/workspace` 本身（登记命中或回落同一值），`returnTo=/workspace` 的往返保存在探针 P1 已动态确认 | `enterprise/apps/web-portal/src/lib/sso-provider-options.ts` 的 `pickPreferredSsoProvider`（8 至 11）、`buildSsoStartPath`（13 至 24）、`parseSsoProviders`（26 至 47）；`lib/sso-return-to.ts` 的 `resolveReturnToOrDefault` 全文 | 1 至 51；return-to 1 至 11 |
| 会话 Cookie 共享面（恒定属性来源）：`setPortalSessionCookies` 与回调内联写 Cookie 同形——`httpOnly`、`sameSite: "lax"`、`secure` 由 `AUTH_COOKIE_SECURE` 显式值或生产环境决定、`path: "/"`。移动浏览器与飞书 WebView 的标准整页重定向（门户 → IdP → 门户）是顶层 GET 导航，`Lax` 属性允许此种发送；WebView 内的实际持久化行为只能真机观察（R3） | `enterprise/apps/web-portal/src/lib/session.ts` 的 `setPortalSessionCookies`（36 至 54）、`isAuthCookieSecure`（56 至 60）；回调内联写 Cookie 段见回调路由行 | 见左列 |
| 飞书 WebView 专有面不存在（路线甲的预期结论，两探针复核）：门户生产代码检索 `jsapi\|authcode\|js_code\|tenant_access_token` 在 `web-portal/src` 退出码 1；`feishu` 命中全部落在 `__tests__` 测试夹具；`union_id`/`open_id` 生产代码零命中、只在索赔与身份测试的合成字面量（ED-083 V1–V6）中。飞书内打开门户时用户点同一企业 SSO 按钮走标准授权，并在飞书侧完成授权，代码侧零专有分支 | 门户 `src` 全域检索（起草时实测，AC-5.1 复跑同口径）；ED-083 索赔形态行 | 见左列 |
    30|| 既有测试的碎片化缺口（本条实施增量）：手机回调三例替身用 `corp-oidc` 且 `validateStateFromCookie` 被替身、发起回落两例替身 `buildStateCookieValue` 且替身回跳解析为「原样或 `/workspace`」的假实现、两文件均从不设置 UA 请求头；登录页在任何视口下无组件用例；视口配置（含 jsdom 环境与自动 JSX 运行时）只收 8 个文件，登录页文件不在其中且 `oidc-error-codes` 子路径无法解析（探针 P2 实测失败形态） | `mobile-callback.test.ts`（替身约定 4 至 68、三例 133 至 219）；`start-fallback.test.ts`（替身 7 至 31、两例 49 至 98）；`enterprise/vitest.portal-viewport.config.mts`（别名构造与 include 全文） | 见左列 |
| 起草探针 P1·移动 UA 整链（transient vitest，进程内执行、文件已删、树干净）：以合成 UA（iPhone Safari 形态加 `Lark` 字面量）请求 `start?provider=feishu-synthetic&returnTo=%2Fworkspace`，响应为 3xx 跳合成授权地址（提供方与 state 在参数中）、state Cookie 含 `httpOnly`/`sameSite=lax`/`secure`/`path=/api/auth/sso/oidc`/`max-age=600`；把该真实签名 Cookie 值与授权地址中的 state 原样喂回调（UA 同样在场），响应 307 落点逐字 `https://portal.example.com/workspace`，双会话 Cookie 写入且属性齐（`secure` 分支由替身 `isAuthCookieSecure() ⇒ true` 钉住），清 state Cookie，落账替身以 `feishu-synthetic` + 主题 `union-synth-1` + 已验证合成邮箱恰调用一次。无 UA 的同一发起请求落点主机、提供方与回跳与上行逐字相同（UA 不变性）。2 例全绿 | 被测为真实发起与回调路由加真实签名层；替身仅四缝：`next/headers` Cookie 读、`sso-runtime` 的配置/客户端三方法（回跳解析用真实函数）、`auth-runtime` 落账、`session.ts` 常量与安全开关替身 | 见左列 |
| 起草探针 P2·登录页 390px 视口（transient tsx 测试加 transient 视口配置副本，进程内执行、文件已删、树干净）：在既有视口配置模式下以 `setViewport(390, 844)` 挂载真实 `AuthPage`（替身仅五缝：路由参数、国际化文案函数返回键名、二维码库、错误码文案模块、UI 组件套件的透传替身；提供方解析与拼路径为真实函数），设合成清单 `feishu-synthetic:Feishu Synthetic:oidc` 后企业 SSO 按钮在场且未禁用，点击后被替身的 `location.href` 逐字等于 `/api/auth/sso/oidc/start?provider=feishu-synthetic&returnTo=%2Fworkspace`。探针同时实测：不加别名修正时该子路径导入解析失败（失败形态为 `oidc-error-codes` 无法解析），别名数组前置精确条目后通过——这正是 5.3 的配置改动内容 | `app/auth/page.tsx` 的 `AuthPageInner` 与 SSO 按钮段；`enterprise/features/chat/src/__tests__/viewport-test-utils` 的 `mount`/`click`/`setViewport`；`enterprise/vitest.portal-viewport.config.mts` | 见左列 |

结论：移动 SSO 整链、飞书路线甲呈现、回跳与 Cookie 属性、登录页窄视口四面在现行代码下全部成立，缺口只有两处永久测试与一处配置接线。本条零生产改动预期不靠乐观假设：P1/P2 已在当前 HEAD 动态跑绿，实施时若任一例失败，按 5.5 停工报告、把失败点单列，禁止在本条内改生产代码或放宽断言圆场。真实租户与真机四项剩余（R1–R4）与代码无关，单列在 5.5；除 R2 盘点为拒绝形态时按 ED-083 第 5.7 节重开决策外，不阻断本条离线划线口径（结尾协调方口径）。

## 3. In scope / Out of scope

### In scope（本条离线全程合成数据，不连真实提供方、不启服务，预期零生产改动）

- 移动整链组合回归（新建回调测试）：真实签名层 + 合成飞书提供方 + 移动/飞书 WebView 形态 UA + `returnTo=/workspace`，断言发起重定向、state Cookie 属性、回调落点、双会话 Cookie 属性（`secure=true` 分支）、state 清除与落账入参；加一例无 UA 不变性对照（见 5.1）。
- 登录页窄视口回归（新建组件测试）：390px 视口下企业 SSO 按钮在场、合成飞书条目登记时启用、未登记时禁用、点击拼出标准发起路径（见 5.2）。
- 视口测试配置接线（改既有配置两处）：include 加登录页测试文件一行；别名改为前置精确条目的数组形式，使 `oidc-error-codes` 子路径可解析（见 5.3）。
- 真实世界剩余项成文（只写进本计划 5.5，不进仓库）：R1 应用注册与配置登记、R2 索赔形态盘点、R3 真机 WebView 行为、R4 零触达免登需求判定。

### Out of scope

- ED-073/083 已整合面的一切重复造例与改写：手机深链白名单三例、发起回落两例、提供方解析择优、ED-083 具名配置/连续幂等/V1–V6 索赔形态、会话直达与可见期续期（只在第 7 节回归复跑，结论引用原提交，不新造、不改断言语义）。
- 飞书路线乙、JSAPI 网页应用授权码（`authcode`/`js_code`）换身份、飞书应用内静默零触达免登的任何实现；新增飞书按钮、文案、路由或 UA 分支；桌面飞书长连接、连接器授权与 IM 绑定面（不是企业登录）。
    40|- 任何生产行为变更：回跳白名单语义、Cookie 属性与安全开关语义、状态签名与密钥要求、身份主题只认 `sub`、已验证邮箱门、登录页布局与设计系统按钮尺寸（`h-8` 口径见结尾 D2，未授权不动）。
- 原生移动应用（`mobile/` Expo 工程、EAS、上架）、ED-072 外壳改造、ED-074 推送、真实手机与真实租户联调的执行本身（只登记为 R1–R4 缺口）、把真实应用凭据或真实索赔写进仓库/测试/证据明文、修改依赖清单与部署配置样例。

## 4. 契约引用

实现 C-01（交付记录）与 C-02（对齐任务），字段原样照抄；跨端映射只用脱敏别名，不回写线上数据：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-073`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`plan` 为 `2026-12-17-ed-073-mobile-web-login`。本跟进 `reason` 分段写明四项离线结论与真实租户一段，固定顺序：`mobile_sso_roundtrip=passed|failed|blocked;viewport_login=passed|failed|blocked;feishu_webview_entry=passed(route-a)|blocked;real_tenant=blocked`。第三段在路线甲口径下离线恒可记 `passed(route-a)`（探针 P1/P2 已证无专有面需求）；第四段无 onsite 证据时恒 `blocked`。清单划线口径与 `status` 分账：离线四段结论与结尾协调方口径成立时清单第 73 行可划线，`status` 本身在 R1–R3 证据齐备前仍上限 `blocked` 并分段记账，两者互不冒充。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。本条同一映射指：同一企业账号在电脑浏览器与手机浏览器经同一提供方登录后打开同一工作区会话时引用同一 `account_ref` 与同一 `session_ref`；登录步骤只进 `event_refs` 的脱敏别名（如 `sso-login-desktop`、`sso-login-mobile-feishu`），不写真实提供方标识、主题或凭据。离线条不产出 C-02 记录（无真实跨端任务），R3 现场时按此口径补记。
- 现行接口与状态名原样照抄，不新增：发起路径 `/api/auth/sso/oidc/start`，参数名 `provider`、`returnTo`；回调路径 `/api/auth/sso/oidc/callback`；客户端清单环境变量 `NEXT_PUBLIC_SSO_PROVIDERS` 格式 `id:Label[:oidc|saml]`；回跳白名单环境变量 `SSO_RETURN_TO_ALLOWLIST`；Cookie 安全开关 `AUTH_COOKIE_SECURE`；状态签名密钥环境变量 `SSO_STATE_SIGNING_SECRET`（真实签名层拒绝低熵值，探针实测 `WeakSecretKeyError`，部署密钥须为高熵随机值，测试用合成高熵字面量见 5.1）；Cookie 名 `agenticx_access_token`、`agenticx_refresh_token`、`agenticx_oidc_state_portal`，其路径分别为 `/`、`/api/auth/sso/oidc`；错误码沿用 `oidc.invalid_state`、`oidc.start_failed`、`oidc.provider_not_configured`、`oidc.provider_disabled`。
    50|- 现状与验收分账口径：整链、视口、呈现任一分项的通过结论必须出现其判定证据本身；ED-073 深链与续期证据不顶替本条整链与视口结论，本条证据也不证明真实飞书租户存在、回调已登记或真机 WebView 持久化成立。

## 5. 改动清单

### 5.1 移动整链组合测试（新建，预期零生产改动）

- 位置：新建 `enterprise/apps/web-portal/src/app/api/auth/sso/oidc/__tests__/mobile-feishu-roundtrip.test.ts`，被测为真实发起路由 `GET`（`../start/route`）与真实回调路由 `GET`（`../callback/route`）串行调用，加真实 `@agenticx/auth` 签名层（`buildStateCookieValue`/`validateStateFromCookie`/`resolveOidcIdentitySubject`，不 mock）。导入全部放文件顶部；模块替身工厂内的动态导入只允许两处真实模块引入（`importOriginal` 取 `@agenticx/auth` 全貌、`sso-return-to` 真实回跳函数），与 `mobile-callback.test.ts` 既有约定同形。
- 替身四缝（与探针 P1 逐字同形，实施时照此）：`next/headers` 的 `cookies()` 读替身；`lib/sso-runtime` 替身须同时满足两路由的全部导入——`assertPortalSsoStrategyProtocol` 返回合成 oidc 断言、`resolveReturnToOrDefault` 用真实函数、`getPortalSsoProviderOptions` 返回单条 `{ id: "feishu-synthetic", name: "Feishu Synthetic", protocol: "oidc" }`、`getPortalSsoProviderConfigServer` 返回合成配置（提供方 `feishu-synthetic`、发行方 `https://identity.example.test/feishu`、客户端 `feishu-synthetic-client`、回调 `https://portal.example.com/api/auth/sso/oidc/callback`、作用域 `openid profile email`）、`getOidcClientService()` 返回三方法替身（`createCodeVerifier` 返合成验证器字面量、`buildAuthorizationUrl` 按入参拼合成授权地址并带 `provider`/`state`/`returnTo`、`exchangeCallback` 返合成索赔 `{ sub: "union-synth-1" }` 与已验证映射）；`lib/auth-runtime` 的 `loginWithOidcClaims` 替身返合成双令牌（值面量 `synthetic-access-value`/`synthetic-refresh-value`）与合成用户/租户；`lib/session` 替身只导常量与 `isAuthCookieSecure: () => true`（本条钉 `secure=true` 分支，与 ED-073 的 false 分支互补）；`@agenticx/iam-core` 只替审计插入与脱敏直通。所有替身实现必须在 `beforeEach` 内重设（`vi.clearAllMocks()` 会清挂载期实现，探针已踩此坑后校正）。
- 环境：`vi.stubEnv("SSO_STATE_SIGNING_SECRET", "SyntheticStateSecret-0123456789-AbCdEfGhIjKlMnOp")`（高熵合成字面量，禁止用 `"x"×32` 形态——真实签名层会拒）；`vi.stubEnv("SSO_RETURN_TO_ALLOWLIST", "/workspace")`；删除 `DATABASE_URL`、`DEFAULT_TENANT_ID` 保证审计替身零副作用。
- 改之后两例。第一例整链：以移动 UA 字面量 `Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Lark/7.0 feishu-synthetic-webview`（仅作不透明请求头注入，代码不解析它）请求 `https://portal.example.com/api/auth/sso/oidc/start?provider=feishu-synthetic&returnTo=%2Fworkspace`，断言：响应 3xx、落点主机与路径为合成授权地址且 `provider=feishu-synthetic`、`returnTo=/workspace`、state 参数非空（捕获其值供回调用，不比对值本身）；state Cookie 在场且小写后含 `httponly`、`samesite=lax`、`secure`、`path=/api/auth/sso/oidc`、`max-age=600`。把该 Cookie 的值装进 `next/headers` 替身后，以同一 UA 请求回调 URL（`state` 为捕获值、`code=synthetic-code`），断言：307 且落点逐字 `https://portal.example.com/workspace`；access/refresh 两 Cookie 首段逐字为合成值且小写后各含 `httponly`、`samesite=lax`、`secure`、`path=/`；state Cookie 首段为 `agenticx_oidc_state_portal=` 且含 `max-age=0`；落账替身恰调用一次且入参含 `providerId: "feishu-synthetic"`、`subject: "union-synth-1"`、`email: "feishu.user@example.test"`、`emailVerified: true`、`protocol: "oidc"`（`expect.objectContaining`）。第二例 UA 不变性：同一发起 URL 不带任何 UA 头，断言落点的主机加路径、提供方与回跳参数与第一例逐字相同（state 值随机、不参与相等比较）。期望全部独立字面量，不由实现常量推导。

### 5.2 登录页窄视口测试（新建，预期零生产改动）

- 位置：新建 `enterprise/apps/web-portal/src/app/auth/__tests__/mobile-viewport.test.tsx`，被测为真实 `AuthPage` 默认导出（`../page`，含 `Suspense` 外壳）；挂载工具沿用既有视口套件的 `../../../../../../features/chat/src/__tests__/viewport-test-utils`（从本文件位置出发六级上行到 `enterprise/` 再进 `features/chat`，探针 P2 已按此路径跑通）。
- 替身五缝（与探针 P2 逐字同形）：`next/navigation` 的 `useSearchParams` 返 `new URLSearchParams("returnTo=%2Fworkspace")`；`next-intl` 的 `useTranslations` 返键名函数 `(k) => k`（故企业 SSO 按钮文本即字面量 `enterpriseSso`）；`qrcode` 默认导出的 `toDataURL` 返合成 data URL；`@agenticx/auth/src/services/oidc-error-codes` 两函数返空串固定字面量；`@agenticx/ui` 套件替身——`Button` 必须真实转发 `type`/`disabled`/`onClick`/`className` 到原生 `<button>`（其余入参丢弃），`Alert`/`AlertDescription`/`Badge`/`Card`/`CardContent`/`CardDescription`/`CardHeader`/`CardTitle`/`GridBackdrop`/`Label`/`MachiAvatar`/`Separator`/`Tabs`/`TabsContent`/`TabsList`/`TabsTrigger` 为透传子节点的 `<div>` 替身，`Input` 为原生 `<input>` 替身，`useLocale` 返 `{ locale: "zh", setLocale: vi.fn() }`。提供方解析（`getPortalSsoProviderOptions`）、回跳校验与拼路径均为真实函数，不替换。`beforeEach`：`setViewport(390, 844)`；`fetch` 全局替身返 `{ ok: false, status: 500, json: async () => ({}) }`（二维码登录初始化走过期分支、不起轮询）；把 `window.location` 以 `Object.defineProperty(..., { configurable: true, writable: true })` 换成 `{ href: "https://portal.example.com/auth?returnTo=%2Fworkspace", assign: vi.fn() }` 的普通对象（探针实测可行；页面只有 SSO 按钮在用例路径上写 `location.href`）。`afterEach` 卸载挂载并 `vi.unstubAllEnvs()`、`vi.unstubAllGlobals()`。
- 改之后两例。第一例：设 `NEXT_PUBLIC_SSO_PROVIDERS` 为 `feishu-synthetic:Feishu Synthetic:oidc` 后 `390×844` 挂载，在容器内找到文本含 `enterpriseSso` 的按钮，断言存在且 `disabled` 为假；以挂载工具的 `click` 点击，断言替身 `location.href` 逐字等于 `/api/auth/sso/oidc/start?provider=feishu-synthetic&returnTo=%2Fworkspace`。第二例：删除 `NEXT_PUBLIC_SSO_PROVIDERS` 后同样挂载，断言同一按钮存在且 `disabled` 为真（无提供方不可达，钉住移动端不会误点空发起）。二进制 `390` 宽度只用于钉住窄屏渲染路径（品牌区隐藏断点在 `lg`，卡片单列），不做像素断言。

### 5.3 视口配置接线（改既有配置，预期零生产改动）

- 位置：`enterprise/vitest.portal-viewport.config.mts` 的 `test.include` 数组末尾（`scroll-near-bottom.test.ts` 一行之后）加一行 `"apps/web-portal/src/app/auth/__tests__/mobile-viewport.test.tsx",`；同文件 `resolve.alias` 由对象形式改为数组形式：第一项为精确条目 `{ find: "@agenticx/auth/src/services/oidc-error-codes", replacement: fileURLToPath(new URL("./packages/auth/src/services/oidc-error-codes.ts", import.meta.url)) }`，其后为既有别名对象逐项映射的 `{ find, replacement }` 数组。改之前：别名对象由 tsconfig 路径构造时过滤了通配条目，`@agenticx/auth` 精确别名按前缀误配子路径导入，登录页文件一旦进 include 即在导入期解析失败（探针 P2 实测）；改之后：精确条目优先命中，既有 8 个套件文件不受影响（第 7 节命令包含 `WorkspaceShell.modes.test.tsx` 回归复跑为此）。`enterprise/tsconfig.portal-viewport-contracts.json` 不加本测试文件（既有 `WorkspaceShell.modes.test.tsx` 同样不在其 include 中，保持同构），`.github/workflows/portal-viewport-regressions.yml` 不改（其触发路径已含本配置文件，配置变更即触发该工作流）。
    60|
### 5.4 生产路径保持原样（零生产改动）

- 位置：不修改 `app/auth/page.tsx`、`app/api/auth/sso/oidc/start/route.ts` 与 `callback/route.ts`、`lib/sso-runtime.ts`、`lib/sso-provider-options.ts`、`lib/sso-return-to.ts`、`lib/session.ts`、`lib/auth-runtime.ts`、`enterprise/packages/auth/src/**`、`enterprise/packages/ui/src/**`、`app/layout.tsx`。
- 改之前：整链与窄视口在生产代码上已成立（探针 P1/P2），只是无永久组合用例。改之后：仍是这样；本条不增加 UA 判断、不加移动专用分支、不调 Cookie 属性、不动按钮尺寸。

### 5.5 停工门与真实世界剩余项（流程约束，无对应代码文件）

- 停工门：任一新增用例在现行实现下失败、或第 7 节回归文件转红、或配置改动使既有视口套件转红时，立即停工并把失败用例与落点单列报告。禁止以改生产代码、放宽回跳/验签/邮箱门或改写既有断言结案；缺口修复须另行授权并修订本计划扩大第 9 节范围（探针已在当前 HEAD 跑绿，失败意味着环境漂移，先报证据再谈归因）。
- 剩余项 R1（应用与登记，运维动作）：在目标飞书租户建应用、登记门户标准回调、把提供方以 `oidc` 协议登记进客户端清单与服务端提供方行或环境变量、部署侧把深链整串登记进回跳白名单——填法逐字继承 ED-083 第 5.5 节五步，本条不重复成文、不写任何真实值进仓。
  70|- 剩余项 R2（索赔盘点）：按 ED-083 第 5.6 节先盘点 ID 令牌索赔名目在场情况；覆盖形态（稳定 `sub` + 邮箱 + 已验证可经缺省或既有旋钮命中）按序继续，拒绝形态停在 ED-083 第 5.7 节决策单（主题兜底 / 用户信息取数 / 合成邮箱三候选均无授权），本条离线结论不因盘点结果改写、清单划线在盘点为拒绝形态时须重开评审（见结尾口径）。
- 剩余项 R3（真机行为）：真实手机浏览器与飞书 WebView 内各走一遍「打开门户 → 点企业 SSO → 授权回跳工作区 → 关页重开直达」，观察 Cookie 在 WebView 存储分区下的实际持久化与整链落点；离线已钉 `SameSite=Lax` 顶层 GET 发送面与全部属性，真机结论单列记录（C-02 口径），缺真机时 R3 记 `blocked`。
- 剩余项 R4（零触达判定）：若客户验收口径要求「飞书内打开即静默登录、零点击」，那是 JSAPI 授权码路线的新决策（锚点为新增专有面，ED-083 已明确不立项），须单列拍板另立子规划，不在本条以「已完成」名义夹带。

## 6. FR / NFR / AC

- **FR-1**：WHEN 以移动/飞书 WebView 形态 UA 请求 `provider=feishu-synthetic&returnTo=/workspace` 的发起路径，THEN 响应 3xx 跳合成授权地址（提供方与回跳参数齐、state 非空）并下发属性齐全的 state Cookie；WHEN 以发起下发的真实签名 state Cookie 请求回调且交换与落账替身成功，THEN 307 落点逐字为门户 `/workspace`、双会话 Cookie 写入、state Cookie 被清、落账以该提供方与主题调用恰一次。
  - AC-1.1：`app/api/auth/sso/oidc/__tests__/mobile-feishu-roundtrip.test.ts` 第一例逐项断言上述落点、两 Cookie 首段与小写属性子串（`httponly`、`samesite=lax`、`secure`、`path=/`）、state 清除与落账入参；期望独立字面量。
- **FR-2**：WHEN 同一发起请求不带 UA 头，THEN 其授权落点的主机路径、提供方与回跳参数与移动 UA 请求逐字相同（仅随机 state 值不同，不参与比较）。
  - AC-2.1：同一文件第二例断言两落点的 origin+pathname、`provider`、`returnTo` 参数三项相等且为独立字面量期望值。
- **FR-3**：WHEN 视口为 `390×844` 且合成飞书条目已登记进客户端清单，THEN 登录页企业 SSO 按钮在场、未禁用，点击后导航地址逐字为标准发起路径（提供方为合成条目、回跳为 `/workspace` 编码形）；WHEN 清单未登记任何提供方，THEN 同一按钮禁用。
  - AC-3.1：`app/auth/__tests__/mobile-viewport.test.tsx` 两例以挂载工具在 390px 下断言按钮存在性、`disabled` 两态与点击后替身 `location.href` 逐字相等；经 `enterprise/vitest.portal-viewport.config.mts` 运行（include 与别名接线后）。
- **FR-4**：WHEN 门户生产代码被检索专有免登面，THEN 无 JSAPI 授权码面、无 UA 分支——飞书在应用内打开门户经同一通用按钮完成登录（路线甲），飞书专有词只允许出现在测试文件。
  - AC-4.1：执行 `rg -n "jsapi|authcode|js_code|tenant_access_token" enterprise/apps/web-portal/src` 退出码为 1；执行 `rg -n -i "feishu" enterprise/apps/web-portal/src` 的命中行全部落在 `__tests__` 路径内。
- **FR-5**：WHEN 真实飞书租户应用、回调登记、索赔盘点与真机就位（R1–R3），THEN 现场按 ED-083 第 5.6 节顺序留痕且离线结论不被引用冒充，缺任一条件对应分项记 `blocked`。本条实施不执行 FR-5 现场段，只登记缺口。
  - AC-5.1：以命令 `test -s ".rdflow/local/enterprise-delivery/ED-073/$(git rev-parse HEAD)/onsite-evidence.md" && grep -q "ED-073" ".rdflow/local/enterprise-delivery/ED-073/$(git rev-parse HEAD)/onsite-evidence.md"` 判定现场证据存在（本条离线验收时此命令预期失败并如实记 R1–R3 `blocked`，不以失败改写 FR-1–FR-4 结论）。
- **NFR-1**：零生产改动门：变更文件集恰为第 9 节三文件，无生产代码、无既有测试文件、无依赖清单变更。
  - AC-NFR1.1：验收时以 04 树 `git diff --name-only` 加 `git status --short` 断言产品改动只有第 9 节三文件，且第 7 节命令所含 ED-073/083 回归文件保持全绿、其文件内容未被本条改动。
    80|- **NFR-2**：不放宽门：签名低熵拒绝、回跳整串白名单、Cookie 属性、主题只认 `sub`、已验证邮箱门一律不变；失败不得以放宽断言或改生产语义结案（第 5.5 节停工门即此门）。
  - AC-NFR2.1：整链用例的 `secure=true` 属性断言与 state 清除断言、`oidc-claims.test.ts` 的 V2/V3 拒绝例、`mobile-callback.test.ts` 的回落与失败例复跑全绿，且差异清单中无第 9 节外生产文件。

## 7. 测试命令

运行前准备：在 04 树 `04-portal` 仓库根目录执行（实施树为该树 `feat/ed-portal`），`enterprise/` 工作区依赖已装（门户、`packages/auth` 与企业根三处 `node_modules` 均在位，起草时已按此复跑）。全程合成提供方、合成索赔与替身缝，不连真实提供方、不连真实库、不启服务、不需要网络、真实手机或飞书租户。视口组件用例必须经企业根的视口配置运行（该配置设定 jsdom 环境与自动 JSX 运行时；直接在门户包内跑 `.tsx` 会因其 tsconfig 的 JSX 处理方式解析失败，探针已踩）。

```bash
(cd enterprise/apps/web-portal && npx vitest run src/app/api/auth/sso/oidc/__tests__/mobile-feishu-roundtrip.test.ts src/app/api/auth/sso/oidc/__tests__/mobile-callback.test.ts src/app/api/auth/sso/oidc/__tests__/start-fallback.test.ts src/lib/__tests__/sso-provider-options.test.ts src/lib/__tests__/sso-start-path.test.ts src/lib/__tests__/sso-identity-login.test.ts src/lib/__tests__/sso-runtime.test.ts) && (cd enterprise/packages/auth && npx vitest run src/services/__tests__/oidc-claims.test.ts) && (cd enterprise && npx vitest run --config vitest.portal-viewport.config.mts apps/web-portal/src/app/auth/__tests__/mobile-viewport.test.tsx apps/web-portal/src/components/WorkspaceShell.modes.test.tsx)
```

现场部分（R1–R3 环境就位后）：按 ED-083 第 5.6 节先盘点索赔、覆盖形态时再在真机与飞书 WebView 内执行打开、授权、落点、重开直达并分段留证；无真实租户、盘点为拒绝形态或缺任一条件时对应分项记 `blocked`，不进入本命令。

### 7.1 完成判定

- 判定命令：`(cd enterprise/apps/web-portal && npx vitest run src/app/api/auth/sso/oidc/__tests__/mobile-feishu-roundtrip.test.ts src/app/api/auth/sso/oidc/__tests__/mobile-callback.test.ts src/app/api/auth/sso/oidc/__tests__/start-fallback.test.ts src/lib/__tests__/sso-provider-options.test.ts src/lib/__tests__/sso-start-path.test.ts src/lib/__tests__/sso-identity-login.test.ts src/lib/__tests__/sso-runtime.test.ts) && (cd enterprise/packages/auth && npx vitest run src/services/__tests__/oidc-claims.test.ts) && (cd enterprise && npx vitest run --config vitest.portal-viewport.config.mts apps/web-portal/src/app/auth/__tests__/mobile-viewport.test.tsx apps/web-portal/src/components/WorkspaceShell.modes.test.tsx)`
- 说明：在 04 树 `04-portal` 仓库根目录执行。退出码为 0 表示离线合成段成立：移动整链两例、登录页视口两例，及 ED-073/083 回归（手机回调、发起回落、解析择优、发起路径、身份连续幂等、具名配置、索赔 V1–V6）与既有视口套件 `WorkspaceShell.modes` 一并全绿、无跳过。此时 C-01 `reason` 前三段可记 `passed`（第三段为 `passed(route-a)`），第四段 `real_tenant=blocked` 保持不变，`status` 上限 `blocked`；清单第 73 行划线按结尾协调方口径执行，与 `status` 分账。任一子命令非零退出、输出含 `skipped` 或用例数少于预期（整链 2 + 视口 2 为本条新增必测）时，离线段记 `blocked`；断言不符记 `failed` 并按 5.5 停工。
    90|
## 8. 回滚方式

删除新建的两个测试文件（`mobile-feishu-roundtrip.test.ts` 与 `mobile-viewport.test.tsx`，后者所在 `__tests__` 目录一并删除）并还原 `enterprise/vitest.portal-viewport.config.mts` 的 include 一行与别名数组改动即完成回滚；本条零生产改动，无接口、配置键、部署与数据面变更可回退（运维侧真实提供方登记属部署动作、回滚为删登记，不在本条代码回滚内）。现场证据与 C-01/C-02 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，均为 04 树 `04-portal` 根目录下的路径：

```text
enterprise/apps/web-portal/src/app/api/auth/sso/oidc/__tests__/mobile-feishu-roundtrip.test.ts
enterprise/apps/web-portal/src/app/auth/__tests__/mobile-viewport.test.tsx
enterprise/vitest.portal-viewport.config.mts
```

- 不得碰的文件或函数：全部生产代码（登录页 `app/auth/page.tsx`、发起与回调路由、`lib/sso-runtime.ts`、`lib/sso-provider-options.ts` 实现、`lib/sso-return-to.ts`、`lib/session.ts`、`lib/auth-runtime.ts`、`lib/session-keepalive.ts`、`app/layout.tsx`）、认证与 UI 包实现（`enterprise/packages/auth/src/**`、`enterprise/packages/ui/src/**`）、ED-073/083 已合入的全部测试文件（只回归不改写：`mobile-callback.test.ts`、`start-fallback.test.ts`、`sso-provider-options.test.ts`、`sso-start-path.test.ts`、`sso-identity-login.test.ts`、`sso-runtime.test.ts`、`session-disabled.test.ts`、`session-keepalive.test.ts`、`enterprise/packages/auth/src/services/__tests__/oidc-claims.test.ts`）、`enterprise/tsconfig.portal-viewport-contracts.json`、`.github/workflows/portal-viewport-regressions.yml`、ED-072 外壳文件、原生移动端 `mobile/` 全部、部署配置与环境样例、依赖清单。
- 路线乙与 JSAPI 面未立项前不得实施：不新增飞书入口、按钮、路由、UA 分支或设计系统尺寸改动，不以 `union_id`/`open_id` 兜底主题，不放宽已验证邮箱、回跳白名单与签名密钥要求。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 结尾协调方口径（ED-073 跟进，起草时按用户「必须完成」指示拟定，实施验收时由当次验收人复核）

- 离线闭环口径：移动 SSO 整链（真实签名往返 + `/workspace` 落点 + 双 Cookie 属性）、登录页 390px 呈现、飞书路线甲入口三面离线钉死成立即清单第 73 行划线（删除线、去黄底），与 ED-083 跟进「覆盖形态离线钉死成立即划线」同构。
- 划线不冒充现场：R1–R3（租户登记、索赔盘点、真机 WebView）证据单列缺口继续跟踪，C-01 `status` 在证据齐备前仍上限 `blocked`；R2 盘点若为拒绝形态，按 ED-083 第 5.7 节重开决策评审，评审结论出来前该行现场口径不得宣称「真实租户已验」。
- 开放决策 D1：零触达静默免登（R4）是否属于客户验收口径——若是，另立 JSAPI 子规划；若否，本条路线甲一次到位。开放决策 D2：设计系统 `sm` 按钮在 32px 高是否满足客户移动端触达验收——本条只钉在场/启用/可点，不改尺寸；如需放宽到 44px 量级，另立仅限登录页按钮 `className` 一行的微改并扩大本节范围。两项均不阻断离线划线。

## 协调方口径（ED-073 跟进，2026-12-16）

- 路线甲通用按钮即飞书免登形态；零触达静默免登不属本条验收口径，单列新决策。
- 按钮高度 32px 本条不改（只钉在场/启用/可点）。
- 离线整链成立即划线；真实租户登记、索赔盘点、真机 WebView Cookie 单列缺口。

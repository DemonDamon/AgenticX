# ED-083 飞书免登运行态跟进（通用 OIDC 预置与索赔形态钉死）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`；源码考证于 04 树 `04-portal` 分支 `feat/ed-portal`，提交 `83ef89811`（起草时在该树先 `git merge --ff-only integration/enterprise-delivery` 自 `dbbb80232` 快进成功，再逐锚点静态核对，2026-12-16）。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

本计划是已激活的 `2026-12-15-ed-083-feishu-portal-login.plan.md`（下称「ED-083 原计划」）的运行态跟进，实施 RESUME 已由用户明确恢复。两份计划的关系：ED-083 原计划的全部范围（具名提供方配置缝、发起路径、首次建号加重复登录连续幂等、无专用面门、真实租户 onsite 协议）原样继承、不缩水；本跟进计划只在其上追加一件事——以飞书形态合成索赔（`union_id`/`open_id`/邮箱缺失变体）探针判定通用 OIDC 链的建号、关联与拒绝边界，并据此把「覆盖形态」的预置与钉死测试、以及「拒绝形态」的预期拒绝写成可执行用例。无对话上下文的实施者只需本文件加 ED-083 原计划即可落地，不需要回看旧会话。

---

## 1. Goal

运维按预置把飞书登记为一条通用 OIDC 提供方（客户端清单条目加服务端提供方行或环境变量）后，门户登录页既有的企业单点登录按钮即以该提供方发起标准 OIDC 授权；当飞书 ID 令牌索赔为覆盖形态（稳定主题在场、邮箱在场且已验证）时，首次登录建号绑定、重复登录命中同一账号幂等成立；索赔为拒绝形态（无主题、邮箱缺失、邮箱未验证）时在发证前被通用链拒绝且不建号。本条以合成索赔钉死预置、呈现、建号关联、幂等与拒绝五面，预期零生产改动；真实飞书租户的索赔形态与在飞书内打开即登录整条记 blocked，不以合成结论冒充。

## 2. 根因与证据

对应主规划第 8 节 W2 的 WT05 队列（`2026-12-15-enterprise-delivery-master.plan.md` 第 118 行 WT05 含 083–097）。范围出处与 ED-083 原计划一致，不重复纠偏：唯一波次行在 `../wave0/05.md` 的 ED-083 条（B 需补，锚点为门户 OIDC 回调的 `loginWithOidcClaims`，验收场景是以飞书为 IdP 完成门户免登并验首次建号与重复登录幂等，原文「企业门户仅通用 OIDC 与 SAML 登录，无飞书免登预置、身份映射与测试」）；`../wave0/05-review.md` 第 8 行定口径「在网页中验证飞书免登后获得登录会话，桌面设备配对或机器人绑定不能证明网页登录，与 061、073 联验」，组织同步（ED-088）单验、不作前置。路线甲已由 ED-073 拍板并落地（通用 OIDC 提供方、仅环境变量加条目，不建专用策略、不建飞书 JSAPI 授权码链），本跟进计划在路线甲内收口，不重开路线乙。

考证结论分三层，如实分账：

- **通用链真实存在且大部已被 ED-073 离线钉死**：清单解析择优、标准发起路径、通用回调落双 Cookie、身份落账与幂等核心、手机深链回调三例，证据见下表与 ED-083 原计划第 2 节（两提交 `a0bd56f29`、`75bd17ae9`）。
- **探针判定（起草时进程内观测，合成索赔、无网络、无真实租户、未写仓库文件；脚本仅活在起草进程后删除，下表为观测结论而非仓库资产）**：覆盖形态与拒绝形态在现行实现下边界清晰，见探针行。关键分水岭有二——身份主题只认 ID 令牌的 `sub`（`union_id`/`open_id` 即使经 `CLAIM_EXTERNAL_ID` 映射成功，也不参与身份键），邮箱必须以字符串索赔在场（缺失即拒），已验证标记必须能被命中（标准 `email_verified` 或经 `CLAIM_EMAIL_VERIFIED` 显式映射）。飞书租户真实 ID 令牌落在哪一侧，离线不可知，属 onsite 待验（见 5.6），不得在计划里预设真实索赔名或发行方。
- **ED-083 原计划三缝尚未钉死**：具名飞书提供方的服务端配置解析成功例、具名条目发起路径拼装例、同一具名提供方首次建号后紧接重复登录的连续幂等例，都只有原计划的纸面用例、仓库内无断言。本跟进计划把这三例与探针的索赔形态例一并列为实施增量。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 登录页入口只有既有企业单点登录按钮：以客户端清单解析提供方、无提供方时禁用，点击先经回跳校验再拼发起路径；页内无飞书按钮（微信按钮为占位提示、第三格为禁用地球按钮）。路线甲下飞书入口即此按钮择优命中的那条 OIDC 条目，不新增按钮 | `enterprise/apps/web-portal/src/app/auth/page.tsx` 的 `ssoProviders`（`useMemo` 调 `getPortalSsoProviderOptions`）、企业单点登录按钮（`disabled={ssoProviders.length === 0}`，`onClick` 为 `resolveReturnToOrDefault` 加 `buildSsoStartPath(pickPreferredSsoProvider(...))`） | 62、488 至 497 |
| 客户端清单缝：条目格式 `id:Label[:oidc\|saml]`，后缀非 `saml`/`oidc` 时按 `oidc`（探针 P4：无后缀的具名飞书条目同样得 `oidc`）；择优取首个 `oidc` 条目、无则取首个；发起路径按协议拼 `/api/auth/sso/oidc/start` 或 `saml/start` 并编码 `provider` 与 `returnTo`；空清单择优得未定义、按钮禁用（探针 P5） | `enterprise/apps/web-portal/src/lib/sso-provider-options.ts` 的 `pickPreferredSsoProvider`、`buildSsoStartPath`、`parseSsoProviders`、`getPortalSsoProviderOptions` | 8 至 11、13 至 24、26 至 47、49 至 51 |
| 服务端提供方配置缝：先查库内提供方行（启用与协议不符、发行方/客户端/回调缺失、示例发行方皆拒绝），无行回落环境变量 `SSO_OIDC_` 加规范化提供方标识（大写、非字母数字转下划线）加 `ISSUER`/`CLIENT_ID`/`REDIRECT_URI` 等后缀；缺省作用域 `openid,profile,email`，索赔映射缺省为 `email`、`name`、`department`、`roles` 与外部标识 `sub`，已验证邮箱键缺省未定义，索赔名可经 `CLAIM_*` 后缀覆盖；库行索赔映射同形透传。飞书预置只能使用这组既有旋钮，不得新造同义配置键 | `enterprise/apps/web-portal/src/lib/sso-runtime.ts` 的 `envKey`、`assertPortalSsoStrategyProtocol`、`getPortalSsoProviderConfig`（索赔映射构造）、`getPortalSsoProviderConfigServer`（库行分支） | 46 至 48、110 至 148（139 至 146 为索赔映射）、150 至 190（179 至 186 为库行索赔映射） |
| 通用回调链：验 state Cookie、断言 `oidc` 协议、取服务端提供方配置、交换授权码，索赔全部来自经校验的 ID 令牌（授权码换取后只调 `getValidatedIdTokenClaims` 取令牌索赔做映射，无用户信息端点二次取数），解析身份主题后经 `loginWithOidcClaims` 落账，向经校验回跳重定向并写 access/refresh 双 Cookie 并清 state Cookie；失败重定向登录页带错误码且不发会话 | `enterprise/apps/web-portal/src/app/api/auth/sso/oidc/callback/route.ts` 的 `GET` 与 `mapCallbackError`（身份主题与登录调用段、写 Cookie 段）；`enterprise/packages/auth/src/services/oidc-client.ts` 的 `exchangeCallback`（`getValidatedIdTokenClaims` 后调 `mapClaimsToAuthUser`） | 回调路由 65 至 148（90 至 105 为主题加登录调用、107 至 127 为写 Cookie）；oidc-client 266 至 303（280 至 285 为取索赔加映射） |
| 身份主题只认 `sub`（探针 V3/V6）：注释明言稳定身份永远来自经校验令牌、绝不取可配置业务索赔；`sub` 缺失、非字符串、带首尾空白或超长即以 `oidc.invalid_subject` 拒绝。与之相对，外部标识映射只是映射结果的一个字段（探针 V3：`CLAIM_EXTERNAL_ID=union_id` 时映射结果外部标识等于合成 `union_id` 值，但主题解析照样拒绝）——即 `union_id`/`open_id` 现行路径不参与身份键，回调用的主题与映射里的外部标识可以不是同一个值 | `enterprise/packages/auth/src/services/oidc-claims.ts` 的 `resolveOidcIdentitySubject`（含第 62 行注释）、`mapClaimsToAuthUser` 的外部标识段；既有安全钉死用例「主题独立于外部标识映射」 | oidc-claims.ts 62 至 69、100 至 101；`enterprise/packages/auth/src/services/__tests__/oidc-claims.test.ts` 69 至 76 |
| 邮箱与已验证语义（探针 V1/V2/V4/V5）：邮箱索赔缺失或非字符串即以 `oidc.claim.email_missing` 拒绝（这一层在映射阶段、先于任何建号，探针 V2 为邮箱缺失但 `union_id` 在场的合成索赔，结果即此拒绝）；已验证标记仅当映射路径命中布尔或 `true`/`false` 字符串时成立，自定义邮箱路径不套用标准 `email_verified`、必须显式映射已验证索赔名，否则为未定义（探针 V4），显式映射后成立（探针 V5） | `enterprise/packages/auth/src/services/oidc-claims.ts` 的 `verifiedEmail`、`mapClaimsToAuthUser` 邮箱段；`enterprise/apps/web-portal/src/lib/auth-runtime.ts` 的 `loginWithOidcClaims` 已验证门（未关联且非已验证即拒，已关联快路径豁免） | oidc-claims.ts 71 至 82、84 至 116（90 至 95 为邮箱缺失拒绝）；auth-runtime.ts 414；既有钉死见 oidc-claims.test.ts 57 至 68 |
| 身份落账与幂等核心：身份键为提供方加发行方加主题；已绑定走只读快路径直取原用户且不回退断言邮箱；未绑定首次关联须邮箱已验证才绑既有账号或哈希后 JIT 建号并赋白名单角色再绑定；停用/锁定拒绝发证。探针覆盖形态（`sub` 在场且承载稳定标识值、邮箱已验证）下首次必走建号或绑既有、重复必走快路径（V1 映射结果已验证为真、主题可解析）；但「同一具名提供方连续两次调用」的回归断言仓库内尚不存在（既有身份测试只有单次建号、已绑定保留、未验证拒绝三类单例） | `enterprise/apps/web-portal/src/lib/auth-runtime.ts` 的 `OidcLoginInput`、`loginWithOidcClaims`（身份键、邮箱空值拒绝、已验证门、JIT 建号、绑定、快路径）；`src/lib/__tests__/sso-identity-login.test.ts` 既有单例 | auth-runtime.ts 276 至 288、387 至 540（390 至 392 邮箱空值、398 至 400 身份键、414 已验证门、416 至 450 建号绑定、459 至 467 快路径）；identity 测试 41 至 95（单次建号 67 至 75、已绑定保留 48 至 55、未验证拒绝 41 至 44） |
| 起草探针·提供方呈现（进程内观测）：单一具名飞书条目（`feishu-synthetic:Feishu Synthetic:oidc`）解析得 `oidc` 协议（P1）；单独存在时即被择优且拼出路径逐字等于标准发起路径加编码回跳 `/workspace`（P2）；与 SAML 条目并存时仍被择优（P3，与 ED-073 解析择优例同形）；无协议后缀时按 `oidc`（P4）；空清单择优未定义、页面按钮禁用（P5）。呈现侧覆盖形态成立，缺口只剩服务端配置成功例与具名发起路径例未钉 | `sso-provider-options.ts` 三函数加 `app/auth/page.tsx` 按钮（起草时以进程内脚本直调纯函数观测，未落仓库文件） | 纯函数起草行号见上行；观测结论见左列 |
| 起草探针·索赔形态判定（进程内观测，合成值 `union-synth-1`/`ou-synth-1`）：V1 `sub` 在场（值即稳定标识）加邮箱加已验证 → 主题可解析、映射已验证为真（覆盖）；V2 邮箱缺失加 `union_id` 在场 → `oidc.claim.email_missing`（拒绝）；V3 `sub` 缺失加 `union_id` 在场 → 主题 `oidc.invalid_subject`，而外部标识映射可取到该值（拒绝、且与主题无关）；V4 自定义邮箱索赔名无已验证映射 → 已验证未定义（首次关联拒绝）；V5 同 V4 加显式已验证映射 → 已验证为真（覆盖）；V6 仅 `open_id` 无 `sub` → 主题拒绝。现行通用链无「以 union_id/open_id 兜底主题」「邮箱缺失时合成邮箱」「用户信息端点取数」三面，检索 `union_id`/`open_id` 在门户与认证包生产代码零命中 | `oidc-claims.ts` 的 `resolveOidcIdentitySubject`、`mapClaimsToAuthUser`（直调观测）；门户与认证包 `src` 全域检索 `union_id\|open_id` 零命中（`feishu` 在门户仅命中 ED-073 路线甲测试夹具，`jsapi`/`authcode`/`js_code`/`tenant_access_token` 零命中，沿 ED-083 原计划 AC-4.1 口径） | oidc-claims.ts 62 至 116；观测结论见左列 |
| ED-073 路线甲已整合面（本条只回归、不重复）：合成飞书条目在解析层得 `oidc` 协议且在无其他 `oidc` 条目时被择优选中（提交 `a0bd56f29`）；手机深链回调三例以假 `corp-oidc` 提供方驱动真实回调路由（提交 `75bd17ae9`）；发起路径的手机深链拼装与整串白名单用例在既有 start-path 测试。起草复跑：门户五文件 28 例、认证包索赔测试 15 例在 `83ef89811` 全绿 | `enterprise/apps/web-portal/src/lib/__tests__/sso-provider-options.test.ts` 路线甲用例；`src/app/api/auth/sso/oidc/__tests__/mobile-callback.test.ts`；`src/lib/__tests__/sso-start-path.test.ts` 的 ED-073 用例；`enterprise/packages/auth/src/services/__tests__/oidc-claims.test.ts` | provider-options 测试 17 至 31；start-path 测试 40 至 58；oidc-claims 测试全文 1 至 77 |
| ED-083 原计划未钉的具名缝（本条实施增量，与原计划第 5.1 至 5.3 节逐字继承）：服务端配置解析既有测试只用 `default` 与 `keycloak` 策略提供方，示例发行方两例皆拒、无具名飞书条目的环境变量回落与库行命中成功例；发起路径测试只用 `corp-oidc`，无具名飞书条目的拼装例；身份测试无连续两调幂等例。本跟进在此之上追加索赔形态例（V1 至 V6）与单一飞书条目呈现例（P2） | `enterprise/apps/web-portal/src/lib/__tests__/sso-runtime.test.ts`；`src/lib/__tests__/sso-start-path.test.ts`；`src/lib/__tests__/sso-identity-login.test.ts`；`enterprise/packages/auth/src/services/__tests__/oidc-claims.test.ts` | sso-runtime 测试 57 至 119；start-path 测试 12 至 27；identity 测试 67 至 75；oidc-claims 测试 37 至 76 |

结论：飞书标识形态在现行通用链下没有第三种结局——带稳定 `sub` 与已验证邮箱的覆盖形态走预置即可全绿（零生产改动），缺主题或缺邮箱的拒绝形态在主题解析、索赔映射或已验证门三处之一被拒且不建号。若 onsite 盘点发现真实租户 ID 令牌落在拒绝形态，正确动作是停工记 blocked 并单列决策（见 5.7），不擅自给主题加业务索赔兜底、不放宽邮箱门——主题独立于外部标识映射是既有安全钉死语义，反转它须另行取得用户授权并修订本计划扩大第 9 节范围。真实飞书租户（应用注册、回调登记、令牌索赔形态）无 onsite 证据时整条上限 blocked。

## 3. In scope / Out of scope

### In scope（本条离线全程合成数据，不连真实提供方、不启服务，除 5.5 外预期零生产改动）

- 服务端配置缝回归（扩展既有配置测试，继承 ED-083 原计划 5.1）：以假具名提供方 `feishu-synthetic` 验环境变量回落解析、库行命中解析、索赔覆盖透传与示例发行方拒绝。
- 提供方呈现与发起路径回归（扩展既有 start-path 测试，继承 ED-083 原计划 5.2 并加单一入口例）：具名飞书条目单独存在、与 SAML 并存两种清单下经解析择优拼出的标准 OIDC 发起路径逐字相等。
- 身份建号关联与连续幂等回归（扩展既有身份登录测试，继承 ED-083 原计划 5.3）：以承载稳定标识值的 `sub` 为主题、已验证合成邮箱连续调用两次，第一次建号绑定恰各一次、第二次命中同一用户且计数不变。
- 索赔形态钉死（扩展认证包索赔测试）：覆盖形态 V1/V5 的主题与映射成立、拒绝形态 V2（邮箱缺失）、V3/V6（仅 `union_id`/`open_id` 无 `sub`）的拒绝码逐字成立、V4 自定义邮箱无已验证映射的未定义成立（见 5.4）。
- 飞书预置口径成文（只写进本计划 5.5 与 onsite 清单，不进仓库配置样例）：提供方标识、清单条目形、服务端环境变量名形与索赔映射旋钮的填法，真实值由运维侧在部署环境填写。
- 真实租户 onsite 协议（人工证据，与离线回归分开记账，见 5.6）；拒绝形态停工门与决策单（见 5.7）。

### Out of scope

- ED-073 已整合面的一切重复造例：路线甲解析择优断言、手机深链回调三例、深链白名单回落、会话直达与可见期续期（只在第 7 节作回归复跑，结论引用 ED-073 两提交，不新造、不改其断言语义）。
- 以 `union_id`/`open_id` 兜底身份主题、令牌交换时二次取用户信息、邮箱缺失时合成邮箱建号三者中任何一项的生产实现（决策未拍板前一律不做，见 5.7）；飞书路线乙专用策略（`@agenticx/auth` 专用策略）、飞书 JSAPI 网页应用授权码（`authcode`/`js_code`）换身份、飞书应用内静默免登的任何实现；新增飞书登录按钮、文案或专有路由。
- 桌面飞书长连接、连接器 device flow 授权与 IM 绑定面（ED-061 面，机器人/连接器语义，不得改造冒充门户免登）；桌面登录改造与管理员端提供方管理界面改造。
- 组织与用户自飞书/IdP 同步（ED-088，05-review 已定单验不作前置）、部门映射与离职禁用的任何同步逻辑；放宽邮箱已验证门、回跳白名单、示例发行方拒绝、主题只认 `sub` 或身份绑定语义。
- 把真实飞书应用凭据、客户端密钥、发行方地址或真实索赔样例写进仓库、测试或证据明文；修改任何环境变量默认值、部署配置样例或依赖清单。

## 4. 契约引用

实现 C-01（交付记录）与 C-02（对齐任务），字段原样照抄；跨端映射只用脱敏别名，不回写线上数据：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-083`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 分段写明配置缝、发起路径、身份幂等、索赔形态、真实租户五项结论；真实租户分项未验时整条上限 `blocked`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。本条同一映射指：同一企业账号经飞书提供方首次登录建号与重复登录两次落同一 `account_ref`，登录步骤只进 `event_refs` 的脱敏别名（如 `feishu-login-first`、`feishu-login-repeat`），不写真实提供方标识、主题或凭据。
- 现行接口与状态名原样照抄，不新增：发起路径 `/api/auth/sso/oidc/start`，参数名 `provider`、`returnTo`；回调路径 `/api/auth/sso/oidc/callback`；客户端清单环境变量 `NEXT_PUBLIC_SSO_PROVIDERS` 格式 `id:Label[:oidc|saml]`；服务端环境变量前缀 `SSO_OIDC_` 加规范化标识加 `ISSUER`、`CLIENT_ID`、`CLIENT_SECRET`、`REDIRECT_URI`、`SCOPES`、`CLAIM_EMAIL`、`CLAIM_EMAIL_VERIFIED`、`CLAIM_NAME`、`CLAIM_DEPT`、`CLAIM_ROLES`、`CLAIM_EXTERNAL_ID`；库行提供方字段沿用既有行形（`providerId`、`protocol`、`enabled`、`issuer`、`clientId`、`redirectUri`、`clientSecretEncrypted`、`scopes`、`claimMapping`）；Cookie 名 `agenticx_access_token`、`agenticx_refresh_token`、`agenticx_oidc_state_portal`；错误码沿用 `oidc.provider_not_configured`、`oidc.provider_disabled`、`oidc.email_unverified`、`oidc.user_not_found`、`oidc.account_disabled`、`oidc.invalid_state`、`oidc.invalid_subject`、`oidc.claim.email_missing`。
- 现状与验收分账口径：配置缝、呈现、幂等与索赔形态离线全绿只证明 portal 代码路径以合成提供方与合成索赔成立，不证明真实飞书租户应用存在、回调已登记或其 ID 令牌索赔形态；ED-073 回调与续期证据不顶替本条配置、呈现、幂等与索赔形态结论。任何分项的通过结论必须出现其判定证据本身。

## 5. 改动清单

### 5.1 服务端配置缝（扩展既有测试，预期零生产改动，继承 ED-083 原计划 5.1）

- 位置：`enterprise/apps/web-portal/src/lib/__tests__/sso-runtime.test.ts` 的 `getPortalSsoProviderConfigServer` 描述块之后追加 ED-083 具名提供方用例组；假件沿用该文件既有约定（`@agenticx/iam-core` 模块替身 `getSsoProviderByProviderIdMock` 缺省返回空、环境逐例恢复）。
- 改之后：三例合成用例，期望均为独立字面量。一例环境回落：设合成租户环境与 `SSO_OIDC_FEISHU_SYNTHETIC_ISSUER`（合成发行方 `https://identity.example.test/feishu`）、`SSO_OIDC_FEISHU_SYNTHETIC_CLIENT_ID`（合成客户端）、`SSO_OIDC_FEISHU_SYNTHETIC_REDIRECT_URI`（合成回调 `https://portal.example.com/api/auth/sso/oidc/callback`），库行替身返回空时断言解析结果的提供方标识、发行方、客户端、回调逐项相等，作用域为缺省 `openid,profile,email`，索赔映射为缺省 `email`、`name`、`department`、`roles`、`sub` 且已验证邮箱键为未定义。二例索赔覆盖与库行命中：库行替身返回一例启用的 `oidc` 具名行（发行方/客户端/回调为上例同一合成值、作用域合成单值、索赔映射含合成已验证邮箱键名），断言库行值优先于环境缺省且该键透传。三例拒绝：发行方为既有示例域名形态（`idp.example.com` 主机）时断言以 `oidc.provider_not_configured` 拒绝。不断言密钥解密结果（无密钥时为未定义系既有语义）。本节只证明服务端配置解析，不连库、不启服务。

### 5.2 提供方呈现与发起路径（扩展既有测试，预期零生产改动）

- 位置：`enterprise/apps/web-portal/src/lib/__tests__/sso-start-path.test.ts` 追加两例；被测纯函数为 `buildSsoStartPath` 与 `pickPreferredSsoProvider`（`lib/sso-provider-options.ts`，真实函数，不替换）。登录页按钮的组合调用（回跳校验后拼路径、空清单禁用）为既有静态锚点（`app/auth/page.tsx` 62、488 至 497），本条不新造页面组件测试、不改页面。
- 改之后：一例并存拼装（继承 ED-083 原计划 5.2）：以解析结果 `corp-saml:Corp SAML:saml,feishu-synthetic:Feishu Synthetic:oidc` 经 `pickPreferredSsoProvider` 择优，断言拼出路径逐字等于 `/api/auth/sso/oidc/start?provider=feishu-synthetic&returnTo=%2Fworkspace`（回跳为合成 `/workspace` 经编码）。一例单一呈现（探针 P2）：以清单 `feishu-synthetic:Feishu Synthetic:oidc` 单独存在时同样断言同一逐字路径，证明飞书条目单独登记时按钮可达且指向标准发起路由。期望为独立字面量，不由实现常量推导。

### 5.3 身份建号关联与连续幂等（扩展既有测试，预期零生产改动，继承 ED-083 原计划 5.3 并以稳定标识值作主题）

- 位置：`enterprise/apps/web-portal/src/lib/__tests__/sso-identity-login.test.ts` 追加一例，假件沿用该文件既有内存替身约定（身份链接表、用户表、哈希/绑定/角色计数替身，不连真实库）。
- 改之后：以具名合成输入（提供方 `feishu-synthetic`、发行方 `https://identity.example.test/feishu`、主题为合成稳定标识值 `union-synth-1`、已验证合成邮箱 `feishu.user@example.test`）在空用户表下连续调用 `loginWithOidcClaims` 两次。第一次断言 `jitCreated` 为真且哈希、角色各恰一次、绑定恰一次；第二次紧接断言返回同一用户标识、`jitCreated` 为假，且哈希、角色、绑定计数仍各保持第一次的次数（不再建号、不再重复绑定）。既有「未验证拒绝」「已绑定保留原用户」用例不改、只回归。本节同时登记无专用面结论：门户生产代码无飞书专有入口面（检索口径见第 6 节 AC-4.1），桌面连接器与 IM 绑定证据一律不计入本分项。

### 5.4 索赔形态钉死（扩展认证包测试，预期零生产改动）

- 位置：`enterprise/packages/auth/src/services/__tests__/oidc-claims.test.ts` 追加 ED-083 索赔形态用例组；被测为真实纯函数 `mapClaimsToAuthUser` 与 `resolveOidcIdentitySubject`（`enterprise/packages/auth/src/services/oidc-claims.ts`），不替换。合成索赔字面量如下，期望全部独立字面量。
- 改之后：五例。一例覆盖形态（探针 V1）：索赔 `{ sub: "union-synth-1", union_id: "union-synth-1", email: "feishu.user@example.test", email_verified: true, name: "Feishu User" }` 按缺省映射断言主题等于 `union-synth-1`、映射邮箱等于该合成邮箱、已验证为真、外部标识等于 `sub` 值（缺省外部标识仍是 `sub`，不自动取 `union_id`）。一例邮箱缺失拒绝（探针 V2）：索赔去掉邮箱、保留 `union_id` 与 `sub`，断言映射以 `oidc.claim.email_missing` 拒绝。一例无主题拒绝（探针 V3/V6）：索赔 `{ union_id: "union-synth-1", email: "feishu.user@example.test", email_verified: true }` 在外部标识映射为 `union_id` 时断言映射外部标识等于该值、但主题解析以 `oidc.invalid_subject` 拒绝（两断言同例并存，钉死「映射成功也不救主题」）；同形再以仅 `open_id: "ou-synth-1"` 无 `sub` 断言主题拒绝。一例自定义邮箱未验证（探针 V4）：索赔 `{ sub: "union-synth-1", enterprise_email: "feishu.user@example.test", email_verified: true }` 按邮箱映射 `enterprise_email` 无已验证映射时断言已验证为未定义。一例自定义邮箱已验证（探针 V5）：同索赔改用合成名 `enterprise_email_verified: true` 并映射邮箱与已验证索赔名，断言已验证为真（此例即预置 `CLAIM_EMAIL`/`CLAIM_EMAIL_VERIFIED` 旋钮的离线对应面）。既有「主题独立于外部标识映射」「自定义邮箱不套标准已验证」两例不改、只回归；若新例与既有例冲突，以既有安全语义为准并停工报告，不改既有断言。

### 5.5 飞书预置口径（成文，不落仓库样例，预期零生产改动）

- 位置：本计划本节与 5.6 onsite 清单；部署时由运维在目标环境填写，不写进任何仓库内环境样例、部署清单或测试字面量（测试一律用 `example.test` 合成域名与合成标识）。
- 改之后：预置五步，顺序不可交换。第一步在服务端提供方行或环境变量登记具名提供方（标识由运维选定，离线测试用的 `feishu-synthetic` 不得直接当生产标识；环境变量形为 `SSO_OIDC_` 加规范化标识加 `ISSUER`/`CLIENT_ID`/`CLIENT_SECRET`/`REDIRECT_URI`，作用域缺省 `openid,profile,email`）。第二步在客户端清单登记该提供方为 `oidc` 条目（`NEXT_PUBLIC_SSO_PROVIDERS` 加一条 `id:Label:oidc`，后缀可省但推荐写全）。第三步按 onsite 盘点到的真实索赔名设索赔映射旋钮（`CLAIM_EMAIL`、`CLAIM_EMAIL_VERIFIED`、`CLAIM_NAME`、必要时 `CLAIM_EXTERNAL_ID`）；标准名在场时一律不设、走缺省。第四步把门户回跳落点整串登记进回跳白名单。第五步在飞书侧建应用并把门户标准 OIDC 回调路径登记为回调地址。任一步缺失则登录页按钮禁用或发起/回调以未配置错误拒绝，此为预期行为、不改代码绕行。

### 5.6 真实租户 onsite 协议（人工证据，与离线回归分开记账，继承并扩展 ED-083 原计划 5.4）

- 位置：证据目录 `.rdflow/local/enterprise-delivery/ED-083/<当前完整提交SHA>/`（含 `task.json`、`onsite-evidence.md` 与登录截图），不新增仓库文件。
- 改之后：运维侧先行动作（不入仓、不进证据明文）：按 5.5 建飞书应用、登记回调、登记提供方与索赔映射、登记回跳白名单。现场第一步先盘点索赔形态、再谈登录：由验收人记录该租户 ID 令牌索赔名的在场/缺失清单（只记名目在场与否、不记索赔值与凭据），逐项核对 `sub` 是否稳定在场、邮箱索赔以何名在场、已验证标记以何名在场、是否只有 `union_id`/`open_id` 而无 `sub` 或无邮箱。盘点结论落三类之一：覆盖形态（`sub` 加邮箱加已验证可经缺省或既有旋钮命中）按序继续；拒绝形态停在 5.7、不试登录、不放宽任何门。覆盖形态时现场按序分段留痕、顺序不可交换：在飞书内打开同一门户、点企业单点登录、经飞书授权回跳工作区并核对落点无门户密码输入；核对首次登录的账号绑定与重复登录命中同一账号（两次 `account_ref` 一致、第二次无新建号迹象）。证据正文须逐字包含机检标记 `ED-083` 与 `terminal_state` 各至少一次；无真实租户应用、回调未登记、缺盘点或缺截图时对应分项记 `blocked`，离线结果保留但不冒充现场通过。

### 5.7 失败即停工门与拒绝形态决策单

- 位置：流程约束，无对应代码文件。
- 改之后：任一新增合成用例在现行实现下失败、或 onsite 盘点为拒绝形态（ID 令牌无 `sub` 只有 `union_id`/`open_id`、或邮箱恒缺失、或已验证标记恒不可命中）时，立即停工并把失败用例、盘点名目与缺口落点单列报告。决策单只列三条候选及代价、不在本条内实施：甲为主题兜底（授权码链在主题缺失时以经映射验证的外部标识作身份键，锚点 `oidc-claims.ts` 的 `resolveOidcIdentitySubject` 与回调路由主题调用段，须反转既有「主题独立于外部标识映射」安全钉死用例，须安全侧明确同意并同步改该用例）；乙为用户信息端点取数（锚点 `oidc-client.ts` 的 `exchangeCallback`，须新增取数与索赔合并语义）；丙为邮箱缺失合成邮箱建号（锚点 `mapClaimsToAuthUser` 邮箱段与 `loginWithOidcClaims` 邮箱空值段，改变 JIT 身份语义）。任一候选获批后须修订本计划扩大第 9 节范围、另排实施，不得锁死在本条以放宽断言、放宽已验证邮箱门或虚构索赔名结案。

## 6. FR / NFR / AC

- **FR-1**：WHEN 具名飞书提供方在服务端以库行或环境变量完整登记（合成值），THEN 配置解析出的发行方、客户端、回调、作用域与索赔映射与登记值及既有缺省逐项一致；WHEN 发行方为示例域名，THEN 以未配置错误拒绝。
  - AC-1.1：`web-portal/src/lib/__tests__/sso-runtime.test.ts` 新增具名提供方三例断言环境回落解析、库行命中与索赔覆盖、示例发行方拒绝；期望独立于实现自产。
- **FR-2**：WHEN 清单内仅具名飞书 OIDC 条目单独存在、或与 SAML 条目并存，THEN 择优选中飞书条目且拼出标准 OIDC 发起路径（提供方为具名条目、回跳编码正确）。
  - AC-2.1：`web-portal/src/lib/__tests__/sso-start-path.test.ts` 新增两例以解析加择优加拼装断言逐字路径；ED-073 的 `sso-provider-options.test.ts` 路线甲用例复跑全绿。
- **FR-3**：WHEN 同一具名提供方、发行方与主题（承载合成稳定标识值）以已验证邮箱首次登录且无既有账号，THEN JIT 建号并绑定恰各一次；WHEN 同一输入紧接重复登录，THEN 命中同一用户、`jitCreated` 为假且哈希/角色/绑定计数不再增加。
  - AC-3.1：`web-portal/src/lib/__tests__/sso-identity-login.test.ts` 新增连续两调一例断言两次用户标识相等与三项计数不变；既有未验证拒绝与已绑定保留两例复跑全绿。
- **FR-4**：WHEN 合成索赔为覆盖形态（`sub` 加邮箱加已验证、或自定义邮箱加显式已验证映射），THEN 主题与映射成立；WHEN 邮箱缺失、或仅有 `union_id`/`open_id` 而无 `sub`、或自定义邮箱无已验证映射，THEN 在映射、主题或已验证门处以既有错误码拒绝且不进入建号。
  - AC-4.1：`packages/auth/src/services/__tests__/oidc-claims.test.ts` 新增五例断言覆盖成立、邮箱缺失以 `oidc.claim.email_missing` 拒绝、无主题以 `oidc.invalid_subject` 拒绝且映射外部标识不救主题、自定义邮箱两态；既有主题独立性与自定义邮箱两例复跑全绿。另执行 `rg -n "jsapi|authcode|js_code|tenant_access_token" enterprise/apps/web-portal/src` 退出码为 1；执行 `rg -n -i "feishu" enterprise/apps/web-portal/src` 的命中行全部落在 `__tests__` 测试文件内（生产文件零命中）。
- **FR-5**：WHEN 真实飞书租户应用、回调登记、索赔盘点为覆盖形态并在飞书内打开门户，THEN 经既有企业单点登录完成授权回跳工作区，首次与重复登录两次同一账号别名一致，缺任一条件记 blocked。
  - AC-5.1：以命令 `test -s ".rdflow/local/enterprise-delivery/ED-083/$(git rev-parse HEAD)/onsite-evidence.md" && grep -q "ED-083" ".rdflow/local/enterprise-delivery/ED-083/$(git rev-parse HEAD)/onsite-evidence.md"` 判定现场证据存在，并由验收人实际打开截图与盘点清单逐项核对两次登录与落点（任一缺失即记 blocked）。
- **NFR-1**：不造面门：本条除新增测试用例与本计划成文外零生产改动、不新增飞书入口面、不改身份与回跳语义；以 `git diff --name-only` 核对变更文件集与第 9 节逐字一致且无依赖清单变更。
  - AC-NFR1.1：验收时以差异清单断言全部落在第 9 节允许范围内，且第 7 节命令中的 ED-073 回归文件（解析择优、手机回调）保持全绿、结论未被改写。
- **NFR-2**：不放宽门：邮箱已验证门、示例发行方拒绝、回跳整串白名单、主题只认 `sub` 与身份绑定语义一律不变；失败不得以放宽断言结案（第 5.7 节停工门即此门）。
  - AC-NFR2.1：`sso-identity-login.test.ts` 的未验证拒绝用例、`sso-runtime.test.ts` 的示例发行方用例与 `oidc-claims.test.ts` 的主题独立性用例复跑全绿，且差异清单中无第 9 节外生产文件改动。

## 7. 测试命令

运行前准备：离线部分需 `enterprise/` 已装依赖（工作目录在 04 树 `04-portal` 仓库根执行，实施树为该树 `feat/ed-portal`），全程内存假件与合成提供方值和合成索赔，不连真实提供方、不连真实库、不启服务。命令含本条新增断言与 ED-073 两组回归断言（解析择优、手机回调），后者只复跑不改写。现场部分（5.6）另需真实飞书租户应用、回调登记与索赔盘点，凭据只经运维侧提供、不写进仓库或证据明文。

```bash
(cd enterprise/apps/web-portal && npx vitest run src/lib/__tests__/sso-runtime.test.ts src/lib/__tests__/sso-start-path.test.ts src/lib/__tests__/sso-identity-login.test.ts src/lib/__tests__/sso-provider-options.test.ts src/app/api/auth/sso/oidc/__tests__/mobile-callback.test.ts) && (cd enterprise/packages/auth && npx vitest run src/services/__tests__/oidc-claims.test.ts)
```

现场部分（环境就位后）：按 5.6 先盘点索赔名目、覆盖形态时再在飞书内执行打开门户、授权回跳、首次与重复两次登录并分段留证；无真实租户、盘点为拒绝形态或缺任一条件时对应分项记 blocked，不进入本命令。

### 7.1 完成判定

- 判定命令：`(cd enterprise/apps/web-portal && npx vitest run src/lib/__tests__/sso-runtime.test.ts src/lib/__tests__/sso-start-path.test.ts src/lib/__tests__/sso-identity-login.test.ts src/lib/__tests__/sso-provider-options.test.ts src/app/api/auth/sso/oidc/__tests__/mobile-callback.test.ts) && (cd enterprise/packages/auth && npx vitest run src/services/__tests__/oidc-claims.test.ts)`
- 说明：在 04 树 `04-portal` 仓库根目录执行。退出码为 0 只证明离线合成段（具名配置缝、呈现与发起路径、身份幂等连续序列、索赔形态五例，及 ED-073 解析择优与手机回调回归）成立；因真实飞书租户分项在 onsite 证据齐备前恒为 blocked，整条结论上限 `blocked` 并分段记账，直至 5.6 现场核对完成后才可按 C-01 记 `passed`。

## 8. 回滚方式

删除本条在四个测试文件中新增的用例块即完成回滚；本条预期零生产改动，无接口、配置与数据面变更可回退（运维侧真实提供方登记属部署动作、回滚为删除该登记，不在本条代码回滚内）。现场证据与 C-01/C-02 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，均为 04 树 `04-portal` 内既有测试文件（实施发生在该树 `feat/ed-portal`）：

```text
enterprise/apps/web-portal/src/lib/__tests__/sso-runtime.test.ts
enterprise/apps/web-portal/src/lib/__tests__/sso-start-path.test.ts
enterprise/apps/web-portal/src/lib/__tests__/sso-identity-login.test.ts
enterprise/packages/auth/src/services/__tests__/oidc-claims.test.ts
```

- 不得碰的文件或函数：全部生产代码（登录页 `app/auth/page.tsx`、发起与回调路由、`lib/sso-runtime.ts` 与 `lib/sso-provider-options.ts` 实现、`lib/sso-return-to.ts`、`lib/auth-runtime.ts`、`lib/session.ts` 与会话续期面、`enterprise/packages/auth/src/services/oidc-claims.ts` 与 `oidc-client.ts` 实现）、ED-073 已整合的两个测试文件（`sso-provider-options.test.ts` 的路线甲断言与 `mobile-callback.test.ts` 手机回调三例，只回归不改写）、认证与身份包其余实现（`@agenticx/auth`、`@agenticx/iam-core` 全部）、ED-061 桌面登录与设备流文件、桌面飞书长连接与连接器文件、原生移动端 `mobile/` 全部、部署配置与环境样例文件、依赖清单。
- 飞书路线乙与 JSAPI 授权码面未立项前不得实施：不新增飞书入口、按钮、路由或专用策略，不以 `union_id`/`open_id` 兜底主题，不放宽已验证邮箱、示例发行方与回跳白名单门。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 协调方口径（ED-083 跟进，2026-12-16）

- 覆盖形态（主题稳定标识 + 已验证邮箱，含自定义邮箱声明加显式已验证映射）离线钉死成立即划线；拒绝形态三候选（主题兜底/用户信息取数/合成邮箱）不授权，保持既有安全语义钉死。
- 真实租户声明盘点与双登录同账号现场证据单列缺口，不随本条划线关闭。

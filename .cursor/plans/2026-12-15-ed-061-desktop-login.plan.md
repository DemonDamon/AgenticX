# ed-061-desktop-login

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `f4e1037b99d2b07b453dd0e0b9b3520f8f723386`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本规划只做静态核对与最小产品方案设计：不使用任何账号、凭据、令牌，不做会话重放，不联网、不启动桌面端；真实环境中的正常授权流程由用户本人操作并提供证据，缺真实环境记 `blocked`。

---

## 1. Goal

让用户在桌面端能以三种可区分的正常方式完成企业登录——浏览器单点登录回跳续办设备批准、手机扫码后在移动端批准、飞书免登入口状态明确（未决策前不冒充可用）——且现有设备授权主链不变。

## 2. 根因与证据

对应总规划 G-03 的桌面侧前置（第 8 节：ED-057 后 061，061 与 078 就绪后联 062、008；W1b 验收门验证人 `GPT-6.3 Astra`）。`../wave0/03-review.md` 第 6 行明确：设备授权不能单独证明单点登录、飞书免登、扫码登录，三条分别取证，并与 083、084 共用门户验证，不限定二维码必须在桌面内绘制。

**已有与缺失总览（静态核对结论）：**

| 登录路径 | 已有 | 缺失 |
| --- | --- | --- |
| 设备授权主链（三种方式最终都落到它） | 桌面端发起、门户批准页、轮询完成全链代码与离线单测齐备 | 无真实环境端到端证据（本规划的真实环境阶段补） |
| 单点登录 | 门户侧 OIDC/SAML 发起路由、提供方解析、登录页企业单点登录按钮均已存在 | 登录页按钮把回跳地址写死为 `/workspace`，从设备批准页跳登录的用户在单点登录完成后落不到批准页，批准上下文丢失 |
| 飞书免登 | 无门户飞书登录入口；提供方解析仅 `oidc|saml` 两种协议 | 飞书作为登录方式整体缺失，且实现路线未决策（见阻塞 B-2）；桌面端的飞书长连接与连接器授权是机器人/连接器面，与企业登录无关，不得冒充免登 |
| 扫码登录 | 设备流的批准网址由桌面端用系统浏览器打开；桌面已有二维码生成组件模式（手机配对/IM 绑定用） | 设备批准网址未在桌面端渲染为二维码，手机扫码直接批准这一步不成立；现有 `QrConnectModal` 服务于配对与 IM 绑定，不是登录 |

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 桌面设备流客户端：发起、轮询、取消三函数，纯 HTTP 客户端可注入假抓取实现单测 | `desktop/electron/enterprise-device-login.ts` 的 `startEnterpriseDeviceAuth`、`pollEnterpriseDeviceAuth`、`cancelEnterpriseDeviceAuth` | 57、95、146 |
| 主进程登录编排：发起后系统浏览器打开批准网址、定时轮询、完成事件与失败/超时事件；令牌写入企业配置段 | `desktop/electron/main.ts` 的 `enterprise-login-start` / `enterprise-login-cancel` / `enterprise-logout` 处理器，`shell.openExternal(verificationUrl)` | 9230、9249、9321 |
| 预加载桥暴露登录发起、取消、登出与三类事件监听 | `desktop/electron/preload.ts` 的 `enterpriseLoginStart`、`enterpriseLoginCancel`、`onEnterpriseLoginFailed`、`onEnterpriseLoginTimeout` | 1230、1236、1253、1258 |
| 桌面登录入口 UI：企业区等待状态已保存批准网址并展示可点击链接与取消按钮，尚无二维码 | `desktop/src/components/AccountTab.tsx` 的 `onEnterpriseLogin`、`entWaiting` 等待块、`entVerifyUrl` 链接 | 208、213、398、404 |
| 门户设备批准页无会话时重定向到登录页并带回跳地址；有会话才允许批准 | `enterprise/apps/web-portal/src/app/auth/desktop/page.tsx` 的会话检查、`returnTo` 构造、`onApprove` | 36、45、48、76、147 |
| 门户设备流服务端：发起、批准、取消、轮询四路由及各自测试 | `enterprise/apps/web-portal/src/app/api/desktop/auth/device/init/route.ts`、`approve`、`poll`、`cancel` 及同目录 `__tests__` | 全文 |
| 门户登录页企业单点登录按钮：无提供方时禁用；点击时目标回跳被写死为工作区 | `enterprise/apps/web-portal/src/app/auth/page.tsx` 的 `ssoProviders` 与按钮 `onClick` | 56、364、366、371 |
| 回跳地址校验辅助已存在且服务端两条单点登录发起路由都在用，页面端未使用它 | `enterprise/apps/web-portal/src/lib/sso-return-to.ts` 的 `resolveReturnToOrDefault`；`enterprise/apps/web-portal/src/lib/sso-runtime.ts` 转出；`sso/oidc/start` 与 `sso/saml/start` 路由调用 | 1；14；51；42 |
| 提供方解析格式与首选提供方选择：协议仅识别 `oidc|saml`，其余按 `oidc` | `enterprise/apps/web-portal/src/lib/sso-provider-options.ts` 的 `pickPreferredSsoProvider`、`parseSsoProviders`、`getPortalSsoProviderOptions` | 8、12、38 |
| 桌面二维码生成既有模式（配对/绑定面，非登录面）：`qrcode` 库生成数据网址、轮询会话状态 | `desktop/src/components/QrConnectModal.tsx` 的导入与组件；文案视角注释 | 4、7 |
| 既有离线测试基线 | `desktop/tests/enterprise-device-login.test.ts`、`enterprise/apps/web-portal/src/lib/__tests__/sso-provider-options.test.ts`、`sso-runtime.test.ts`、`sso-identity-login.test.ts`、设备流四路由 `__tests__` | 全文 |

**架构决策阻塞（未决策前对应部分不得实施）：**

- **B-1 单点登录在桌面的落点**：现状是浏览器链（设备批准页 → 门户登录页 → 单点登录 → 回批准页）。是否接受「桌面零新增 OAuth 客户端、只修门户回跳连续性」为最小方案，决定 FR-2 的最终形态。未拍板前按本规划的最小方案起草，拍板改走桌面原生授权码加 PKCE 式流程则本规划作废重写该节。
- **B-2 飞书免登的实现路线**：路线甲是把飞书当作一个通用 OIDC 提供方配置接入（仅环境变量加提供方条目，零新协议代码）；路线乙是在 `@agenticx/auth` 新增飞书专用策略。两条路线的安全评审、回调登记与用户属性映射不同，必须由平台线负责人拍板后才能动 FR-4；未拍板前飞书入口保持不存在、不得用 IM 绑定或连接器授权冒充。
- **B-3 扫码的批准面**：批准网址用手机浏览器打开（桌面内画二维码即可，扫码应用不限）还是必须由某个手机应用扫码并走其应用内授权页。前者零后端改动即可成立；后者涉及应用侧配合，属新决策。未拍板前按前者起草，且在真实环境阶段分别留证，不得混为一条。

## 3. In scope / Out of scope

### In scope

- 门户登录页单点登录回跳连续性：新增纯函数拼装单点登录发起路径并在页面中使用既有回跳校验，替换写死的工作区回跳；不新增路由、不改协议处理。
- 桌面等待态扫码：企业登录等待块内渲染批准网址二维码，沿用现有 `qrcode` 依赖与组件模式；原有浏览器链接与取消等待保留。
- 三条路径的离线单测与既有基线回归；真实环境阶段的操作清单（用户本人正常授权、独立取证）写入第 7 节，与离线阶段严格分开。

### Out of scope

- 不改设备授权主链：桌面端设备流客户端、主进程登录编排、门户设备流四路由、批准页会话逻辑一律不动。
- 不做飞书免登的任何实现（B-2 未拍板前），不触碰桌面飞书长连接、飞书连接器登录与 IM 绑定二维码。
- 不引入桌面原生 OAuth 客户端、深链回调或自定义协议注册（B-1 未拍板前）。
- 不发送真实聊天消息、不调用模型服务、不读取或记录任何账号、凭据、令牌；不做会话重放、不导出或复制现成登录态。
- 总规划第 3.2 节非目标同样适用：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测（离线单测只证明代码路径，真实环境三条须分别真实取证）。

## 4. 契约引用

实现总规划 C-01 与 C-03（字段原样照抄）；C-02 仅在后续 062 联验时由其自身规划引用，本规划不产生任务记录。

- C-01：记录文件为本地 `.rdflow/local/enterprise-delivery/ED-061/<完整提交 SHA>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`status` 取 `blocked|failed|passed`；与 ED-057 同规：离线阶段与真实环境阶段分别留痕，真实环境缺失记 `blocked`。落盘由独立验收人按 ED-057 的四步执行，本规划不重复展开步骤，仅把 `command` 换成第 7.1 节判定命令、`id` 换成 `ED-061`。
- C-03：同目录 `environment.json`，字段为字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref`；`capabilities` 在离线阶段只可列 `device-flow-offline`、`sso-return-offline`、`qr-waiting-offline`，真实环境三项 `sso-real`、`feishu-real`、`qr-real` 只有在用户本人真实授权留证后才可列入。
- 现行接口与状态名照抄，不新增：设备流四路由 `/api/desktop/auth/device/init|poll|approve|cancel`；单点登录发起 `/api/auth/sso/oidc/start` 与 `/api/auth/sso/saml/start`，参数名 `provider`、`returnTo`；提供方环境变量 `NEXT_PUBLIC_SSO_PROVIDERS` 格式 `id:Label[:oidc|saml]`；回跳白名单环境变量 `SSO_RETURN_TO_ALLOWLIST`；桌面桥 `enterpriseLoginStart`、`enterpriseLoginCancel`、`enterpriseLogout` 与事件 `enterprise-account-changed`、`enterprise-login-failed`、`enterprise-login-timeout`。

## 5. 改动清单

两个生产文件、两个新建测试文件；设备流与单点登录服务端逻辑零改动。

### 5.1 `enterprise/apps/web-portal/src/lib/sso-provider-options.ts` 与 `enterprise/apps/web-portal/src/app/auth/page.tsx`

- 位置：提供方解析文件尾部新增纯函数；登录页按钮点击处理。
- 改之前：登录页在点击时自行拼路径且回跳写死为 `/workspace`，页面从未读取当前网址的 `returnTo` 参数，因而从设备批准页跳转过来的用户单点登录完成后回不到批准页。
- 改之后：

```ts
// sso-provider-options.ts 新增（协议选择逻辑与现有 pickPreferredSsoProvider 一致）
export function buildSsoStartPath(
  provider: SsoProviderOption | undefined,
  returnTo: string,
): string {
  const providerId = provider?.id ?? "default";
  const startPath =
    provider?.protocol === "saml"
      ? "/api/auth/sso/saml/start"
      : "/api/auth/sso/oidc/start";
  return `${startPath}?provider=${encodeURIComponent(providerId)}&returnTo=${encodeURIComponent(returnTo)}`;
}
```

```tsx
// auth/page.tsx 按钮 onClick 改为：回跳先过既有服务端同款校验再拼路径
const returnTo = resolveReturnToOrDefault(searchParams.get("returnTo"));
window.location.href = buildSsoStartPath(pickPreferredSsoProvider(ssoProviders), returnTo);
```

其中 `resolveReturnToOrDefault` 从 `../../lib/sso-return-to` 直接引入（该文件已由 `sso-runtime.ts:14` 转出，页面也可以从运行时模块引入，二选一保持页面现有导入风格）；校验规则不新写：非本站相对路径或未在 `SSO_RETURN_TO_ALLOWLIST` allowlist 内一律回落 `/workspace`，与两条服务端发起路由的既有行为一致。为什么这样改：回跳连续性是单点登录在桌面链上的唯一真实缺口，纯函数化后可离线单测，服务端校验不变，失败模式与现状一致（回工作区）。

### 5.2 `desktop/src/components/AccountTab.tsx`

- 位置：企业登录等待块（`entWaiting` 为真分支，现有批准链接附近）。
- 改之前：等待块只有一行可点击的批准网址文本，手机扫码无法直接打开批准页。
- 改之后：

```tsx
import QRCode from "qrcode";
// 新增状态与副作用（沿用 QrConnectModal.tsx 的 qrcode 生成模式）
const [entQrDataUrl, setEntQrDataUrl] = useState("");
useEffect(() => {
  if (!entWaiting || !entVerifyUrl) { setEntQrDataUrl(""); return; }
  let cancelled = false;
  QRCode.toDataURL(entVerifyUrl, { width: 160, margin: 1 })
    .then((url) => { if (!cancelled) setEntQrDataUrl(url); })
    .catch(() => { if (!cancelled) setEntQrDataUrl(""); });
  return () => { cancelled = true; };
}, [entWaiting, entVerifyUrl]);
```

在等待块的批准链接上方渲染 `{entQrDataUrl ? <img src={entQrDataUrl} alt={t("account.scanQrHint")} /> : null}` 并加同一句扫码提示文案；链接、取消按钮、失败与超时事件处理保持原样，二维码生成失败时只省略图片不阻断原有浏览器路径。为什么这样改：二维码编码的正是浏览器已经打开的同一批准网址，不新增任何协议、接口或存储，手机浏览器扫码即可打开批准页完成批准（B-3 的前一路线），与复核结论「不限定二维码必须在桌面内绘制」兼容——桌面内绘制是最小落点，网址本身在门户页同样可扫。

### 5.3 飞书免登（无代码改动，阻塞项）

- 位置：无文件改动。
- 改之前：门户无飞书登录入口，提供方协议仅 `oidc|saml`。
- 改之后：B-2 拍板前保持不存在。拍板路线甲（通用 OIDC 提供方）时，本节实施只剩运维配置（`NEXT_PUBLIC_SSO_PROVIDERS` 增加该提供方条目）与真实环境取证，代码侧仅需第 5.1 节已规划的纯函数测试补一条该提供方拼路径断言；拍板路线乙（专用策略）时另立子规划，不在本规划文件范围内扩写。桌面等待块不得出现飞书登录按钮或文案，直到拍板。

## 6. FR / NFR / AC

- **FR-1**：设备授权主链离线行为不变。WHEN 以假抓取实现调用发起、轮询、取消三函数（含限流当等待、失效当终止的既有语义），THEN 结果与现状逐字段一致；门户设备流四路由既有单测全过。
  - AC-1.1：`desktop/tests/enterprise-device-login.test.ts::startEnterpriseDeviceAuth posts the device name to the portal` 等既有全部用例复跑通过（该文件不改，仅回归）。

  60|  - AC-1.2：`enterprise/apps/web-portal/src/app/api/desktop/auth/device/init/__tests__/route.test.ts`、`approve/__tests__/route.test.ts`、`poll/__tests__/route.test.ts`、`cancel/__tests__/route.test.ts` 四个既有测试文件在离线环境执行（完整命令见第 7 节分段命令第 2 条），THEN 全部通过、结果不变。
- **FR-2**：单点登录回跳连续性。WHEN 用户从设备批准页跳转登录页且网址带既有回跳参数、再点企业单点登录，THEN 发起路径携带经既有校验的回跳地址（批准页地址被白名单允许时原样透传，不在白名单或参数非法时回落工作区）；无回跳参数时行为与现状一致（回落工作区）。该结论在 B-1 未拍板前以本规划最小方案为准。
  - AC-2.1：`enterprise/apps/web-portal/src/lib/__tests__/sso-start-path.test.ts::buildSsoStartPath keeps validated returnTo for oidc and saml` 必须通过，构造数据为批准页相对地址与两类提供方，断言拼出路径的协议段与编码后回跳参数。
  - AC-2.2：同一测试文件的 `resolveReturnToOrDefault` 既有行为断言：批准页地址在白名单内时透传、双斜杠开头与不在白名单时回落工作区（校验逻辑在 `sso-return-to.ts`，不改该文件）。严格白名单只登记不带查询的批准页路径时，带查询的回跳整串不命中白名单会回落工作区，此限制不通过放宽白名单或改校验语义消除，只能由授权真实环境按实际部署配置实测留证；离线通过不代表该配置下单点登录回跳已解决。
- **FR-3**：桌面等待态扫码展示。WHEN 企业登录处于等待状态且批准网址非空，THEN 等待块展示该网址的二维码图片与扫码提示，原浏览器链接与取消按钮同时保留；二维码生成失败时仅省略图片、登录流程不中断；网址为空或退出等待时不展示二维码。
  - AC-3.1：`desktop/src/components/AccountTab.test.tsx::shows qr code of verification url while enterprise login waits` 必须通过，断言二维码图片存在且提示文案可见、原批准链接仍在。
  - AC-3.2：同一测试文件的 `hides qr code when enterprise login is not waiting` 必须通过，断言初始与取消等待两种状态下无二维码图片。
- **FR-4**：飞书免登不冒充。WHEN B-2 未拍板，THEN 门户与桌面均不存在飞书登录入口或相关文案，IM 绑定与连接器授权入口保持原语义且不被标注为登录；拍板后按第 5.3 节在同批变更中补入口与取证。
  - AC-4.1：WHEN 离线检索登录入口文件对配对/绑定二维码组件的引用，THEN 第 7 节分段命令第三条的检索退出码为 1（`AccountTab.tsx` 与登录页均无该引用），且第 9 节负向清单保证该组件文件只读不改。
  70|  - AC-4.2：WHEN 在真实环境阶段未取得飞书路线拍板记录，THEN 验收记录中不得出现 `feishu-real` 能力项，缺失记 `blocked` 而非通过（第 4 节 C-03 口径）。
- **FR-5**：三条路径真实环境分别取证。WHEN 依赖与一次性图形虚拟机就绪、由用户本人在真实环境分别走完单点登录、飞书免登（如已拍板）、扫码批准的正常授权，THEN 每条路径独立留证：桌面端账号区显示已登录用户、批准页完成态、失败与超时路径各留一例；无真实环境时该条记 `blocked`，不得以离线结果替代。
  - AC-5.1：真实环境阶段完成后，验收人按第 4 节落盘的记录中 `capabilities` 逐项对应三条路径的实际完成情况，未走完的路径不在数组中且 `status` 不得为 `passed`。
  - AC-5.2：WHEN 真实环境不可用，THEN 完成判定命令的离线部分仍可独立通过，而整项结论按 C-01 记 `blocked` 并写明缺失项（三条分别列明，不合并为一条原因）。
- **NFR-1**：安全与凭据边界。回跳地址必须继续经既有白名单校验服务端不放宽；二维码只编码已在浏览器打开过的批准网址本身；桌面与门户日志、证据中不得出现令牌、会话内容或账号凭据；桌面端不新增令牌存储位置。
  - AC-NFR1.1：`enterprise/apps/web-portal/src/lib/__tests__/sso-start-path.test.ts` 的回跳校验断言（AC-2.2）覆盖非法回跳回落，且第 5.2 节实现不新增任何配置写入（以文件范围负向清单核对 `AccountTab` 不触碰企业配置段）。
- **NFR-2**：不扩大信任面。桌面端不新增对外回调、不监听新端口、不持久化扫码会话；门户不新增登录路由。

  80|  - AC-NFR2.1：`desktop/src/components/AccountTab.test.tsx` 两条用例通过的同时，第 9 节文件范围外的设备流与主进程文件保持未改动（以 `git status` 范围核对覆盖）。

## 7. 测试命令

离线阶段（本次规划的判定范围，无需账号、无需网络）：先在各应用目录装齐既有依赖（`desktop` 下 `npm ci`、企业仓根的 `pnpm install`，均为环境搭建，失败记 `blocked`；离线执行时依赖须已在本地树内可用，任一目录缺依赖即该段记 `blocked`、不联网补装），再从仓库根在各自子壳中执行（每段 `cd` 只作用于该子壳，段间互不污染工作目录）：

```bash
(cd desktop && npx vitest run tests/enterprise-device-login.test.ts src/components/AccountTab.test.tsx)
(cd enterprise/apps/web-portal && npx vitest run src/lib/__tests__/sso-start-path.test.ts src/lib/__tests__/sso-provider-options.test.ts src/lib/__tests__/sso-runtime.test.ts src/app/api/desktop/auth/device/init/__tests__/route.test.ts src/app/api/desktop/auth/device/approve/__tests__/route.test.ts src/app/api/desktop/auth/device/poll/__tests__/route.test.ts src/app/api/desktop/auth/device/cancel/__tests__/route.test.ts)
rg -n "QrConnectModal" desktop/src/components/AccountTab.tsx enterprise/apps/web-portal/src/app/auth/page.tsx; test $? -eq 1
```

回跳白名单 caveat：现有 `resolveReturnToOrDefault` 对白名单采用整串精确匹配。严格白名单部署下，若白名单只登记 `/auth/desktop` 而设备批准回跳是带查询串的 `/auth/desktop?device=…`，整串不命中即回落 `/workspace`——本规划不允许放宽白名单或改校验语义绕过这一限制，单点登录回批准页在该配置下可能仍然失败。是否在目标部署配置里把带查询的批准页地址纳入白名单，必须在授权真实环境按实际配置实测确认（见第 7 节真实环境阶段），离线通过不得宣称该问题已全部解决、不得宣称单点登录链在所有部署配置下都通。

真实环境阶段（与离线阶段分开执行，不在本判定命令内）：在一次性图形虚拟机中备齐同一提交代码、门户地址与单点登录提供方配置（及 B-2 拍板后的飞书配置），由用户本人依次完成三条正常授权并截图留证；单点登录一条须在部署方实际白名单配置下实测带查询回跳是否被回落（见上 caveat），结果只记录实测落点，不得为通过而放宽白名单；无此环境时该阶段记 `blocked`，执行方不输入、不保存、不重放任何凭据与会话。

### 7.1 完成判定

- 判定命令：`(cd desktop && npx vitest run tests/enterprise-device-login.test.ts src/components/AccountTab.test.tsx) && (cd enterprise/apps/web-portal && npx vitest run src/lib/__tests__/sso-start-path.test.ts src/lib/__tests__/sso-provider-options.test.ts src/lib/__tests__/sso-runtime.test.ts)`
- 判定标准：退出码为 0 只代表离线阶段完成（FR-1 至 FR-4 的离线断言）；整项 `passed` 还需 FR-5 真实环境三条分别留证，缺任一条记 `blocked` 写进 C-01 记录。范围说明：真实环境与 ED-062 联验以本规划为前置，ED-062 不得据本规划的离线通过宣称登录已真实可用。

## 8. 回滚方式

回滚即还原三个生产文件的改动并删除两个新建测试文件：`enterprise/apps/web-portal/src/lib/sso-provider-options.ts` 删除新增纯函数、`enterprise/apps/web-portal/src/app/auth/page.tsx` 登录页恢复写死回跳（或保留纯函数但不调用则等同现状）、`desktop/src/components/AccountTab.tsx` 删除二维码状态、副作用与图片渲染块；删除新建测试文件 `enterprise/apps/web-portal/src/lib/__tests__/sso-start-path.test.ts` 与 `desktop/src/components/AccountTab.test.tsx`。无配置迁移、无数据清理：回跳白名单与提供方环境变量均沿用既有配置，二维码没有持久化会话。退回后设备授权主链与现状逐字节一致。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
enterprise/apps/web-portal/src/lib/sso-provider-options.ts
enterprise/apps/web-portal/src/app/auth/page.tsx
enterprise/apps/web-portal/src/lib/__tests__/sso-start-path.test.ts
desktop/src/components/AccountTab.tsx
desktop/src/components/AccountTab.test.tsx
```

- 不得碰的文件或函数：`desktop/electron/enterprise-device-login.ts` 全文、`desktop/electron/main.ts` 的 `enterprise-login-start|enterprise-login-cancel|enterprise-logout` 处理器（9230–9340 行段）、`desktop/electron/preload.ts` 企业登录桥段、`enterprise/apps/web-portal/src/app/api/desktop/auth/device/**` 四路由、`enterprise/apps/web-portal/src/app/auth/desktop/page.tsx` 批准页、`enterprise/apps/web-portal/src/lib/sso-return-to.ts` 与 `sso-runtime.ts`、`desktop/src/components/QrConnectModal.tsx`、认证包 `enterprise/packages/auth/**`（B-2 乙路线若拍板须另立子规划再扩范围）。
- B-1、B-2、B-3 未拍板前不得实施对应分支：不新增桌面 OAuth 客户端、不新增飞书策略、不把 IM 绑定二维码改标为登录。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

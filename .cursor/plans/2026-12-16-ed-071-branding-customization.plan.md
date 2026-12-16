# ED-071 桌面端企业品牌定制（名称、标识）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，源码树 `03-desktop` 分支 `feat/ed-desktop`，两边提交都是 `1bcb66253`，2026-12-16。起草时先在 03-desktop 执行 `git merge --ff-only integration/enterprise-delivery`（`ab041b75f` 快进到 `1bcb66253`，仅带入 ED-067 计划文件、无合并提交、快进后工作区干净）再只读核对，未改该树任何文件，未启动 Electron，未跑打包构建。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

`Planned-with` 按本次 `new-plan --plan-model` 命令填写（`Muse Ember 1.1`），与实际起草本文件的会话模型同名，本条不换名留痕。

---

## 1. Goal

给桌面端加一个最小的显示名接缝，钉死其余品牌面为「固定、无配置入口」：渲染层与主进程共用同一个环境变量名 `VITE_AGX_DISPLAY_NAME` 解析显示名，未设置、为空或纯空白时回落到现行品牌名 `Near` 且默认行为字节级不变；打包面（`productName`、图标、DMG 背景、安装包命名）只以结构测试钉住既有单点编辑传播路径，不冒充已交付客户化定制。清单原文「桌面端企业品牌定制（名称、标识）」保持黄色，中标后打包实证保持 blocked。

```mermaid
flowchart LR
  env["VITE_AGX_DISPLAY_NAME<br/>未设置/空白 → Near"] --> resolve["resolveBrandingDisplayName（纯函数）"]
  resolve --> app["APP_DISPLAY_NAME / META_AGENT_DISPLAY_NAME<br/>desktop/src/constants/branding.ts"]
  env --> main["DESKTOP_DISPLAY_NAME<br/>electron/main.ts 进程 env"]
  main --> chrome["窗口标题 / app.setName / 托盘提示 /<br/>macOS_app 菜单 / 加载失败页标题"]
  app --> ui["侧栏品牌位 / 粒子字标 / 分享图 /<br/>Meta 标签与语音 bot 名"]
  yml["electron-builder 双 yml<br/>productName 字面量 Near"] -.->|"改一处经 ${productName} 传播"| artifact["artifactName / DMG 标题"]
  icons["icons:sync 脚本<br/>icon-master.png 单源"] -.->|"替换母版后手工重生成"| files["icon.icns / icon.ico / icon.png"]
```

---

## 2. 根因与证据

对应主规划 G-03（桌面端侧，WT03）。主规划第 8 节 W2 队列枚举 WT03 为 024–025、058–060、063–066、068、070，未列 071；本条 ED-071 经用户 3B 批次提前 admitted（sheet seq 71，清单原文「桌面端企业品牌定制（名称、标识）」，通用描述、可中标后做），不在 W2 必测队列内，本条只补「名称」接缝与品牌面结构钉死，不做打包实证。

复核文件 `../wave0/03-review.md` 已通读。第 11 行对本条的裁定只有一句：「ED-071：固定品牌资源不证明可定制，转内部补证，维持中标后优先级」。本计划服从该裁定：固定品牌资源（现行 `Near` 名与图标）只证明默认品牌成立，不证明客户可定制（名称、标识）；本条范围是内部补证——把一个诚实存在的名称接缝接通并钉死，把标识的打包期路径登记为记录，不宣称白标系统已交付、不把清单项划掉。`../wave0/03.md` 第 21 行把 ED-071 记为 A 已有待验，证据列 `branding.ts:2 APP_DISPLAY_NAME`、`electron-builder.yml:2 productName:Near`、`assets/icon.icns`；缺口列明说「客户品牌的可配置替换（名称/logo/关于页）未见证据，代码仍保留 Machi legacy 名」；期望场景是「核对窗口标题、托盘、安装包、DMG 背景与关于页品牌一致；客户化替换范围需另行澄清后复验」。本计划按代码事实回答：逐面均为固定常量（见下表），无一项可配置；一致性核对由结构钉死测试承载，客户化替换范围留第 10 节待决，不在本条自定。

| # | 品牌面 | 现状裁定：固定还是可配置（锚点） | 固定点 |
| --- | --- | --- | --- |
| S1 | 渲染层显示名常量 `APP_DISPLAY_NAME`、`META_AGENT_DISPLAY_NAME`、`APP_TAGLINE`、`APP_DESCRIPTION`、`APP_VERSION`、`LEGACY_META_DISPLAY_NAMES` | 全部固定字面量（`const = "Near"` 等），无 env/config 读取。`APP_DISPLAY_NAME` 消费点：侧栏品牌位 `AvatarSidebar.tsx:270,286`、粒子字标 `ParticleWordmark.tsx:330`、分享图 `ShareImagePreviewModal.tsx:286`；`META_AGENT_DISPLAY_NAME` 被约 20 处消费（`ChatPane.tsx:519`、`App.tsx:53`、`store.ts:9`、语音 `doubao-realtime.ts:13`、`VoiceSettingsPanel.tsx:6` 等）；`APP_TAGLINE` 被字标/hero/分享图消费；`APP_DESCRIPTION` 在 `desktop/src` 内无消费命中。既有测试 `branding.test.ts` 只钉 `APP_VERSION` 与 `package.json` 版本一致，不断言品牌名、无任何覆盖入口测试 | `desktop/src/constants/branding.ts:2-10` |
| S2 | 主窗口标题 | 固定字面量 `title: "Near"`，不引用 S1 常量 | `desktop/electron/main.ts` `new BrowserWindow` 处，第 7704 行 |
| S3 | 应用名 `app.setName`（决定 macOS 默认应用菜单名与原生 About 面板名称） | 固定字面量 `app.setName("Near")` | 同上，第 14779 行 |
| S4 | 托盘提示与托盘图标 | 提示固定 `tray.setToolTip("Near")`；图标按平台选 `trayTemplate.png`（mac）/`icon.ico`（win）/`icon.png`，路径相对 `assets/`；托盘菜单三项为通用文案无品牌（`trayLabels`/`applyTrayMenu`） | 同上，第 7909、7932 行及 `trayLabels` 函数 |
| S5 | macOS 应用菜单与 About | 无自定义 About 页组件（`desktop/src` 内无 About 界面，搜索仅命中无关「关于」文案）；`buildMenuTemplate` 的 darwin 首菜单标签固定为第三个品牌名 `"AgenticX"`，其下 `role: "about"` 打开原生 About（名称走 S3）。非 darwin 无此菜单 | 同上，`buildMenuTemplate` 函数第 2875 行起、标签约第 2882 行 |
| S6 | 加载失败页标题 | 固定文案「无法加载 Near 界面」（模板字符串内嵌） | 同上，第 7806 行 |
| S7 | 启动画面 splash | 静态 HTML：`<title>Near</title>`、`aria-label="Near"`、标语硬编码 `Near, Always Near.`、方块图为相对路径 `../assets/near-box-logo-face.png`；`splash.ts` 的 `createSplashWindow` 只经 query 传 `theme`，无品牌参数 | `desktop/electron/splash.html:6,356,370,402`；`desktop/electron/splash.ts` `createSplashWindow` |
| S8 | renderer 入口标题 | 静态 `<title>Near</title>`，无注入点 | `desktop/index.html:8` |
| S9 | 打包 `productName` | 双 yml 均为字面量 `productName: Near`，`desktop/package.json` 同有 `"productName": "Near"`；两份 yml 均未使用 electron-builder 的 `${env.*}` 宏（全仓 yml 与工作流搜索零命中） | `desktop/electron-builder.yml:2`、`desktop/electron-builder.signing.yml:4`、`desktop/package.json:7` |
| S10 | 安装包命名与 DMG 标题 | 两处均用 `${productName}` 宏：mac `artifactName`、win `artifactName`、`dmg.title`。即打包期单点改 `productName`，产物名（预期 `Near-<version>-<arch>.dmg`、`Near-<version>-win-x64.exe`）与 DMG 标题自动跟随；但改名会同时打断 CI 工作流里写死的产物 glob，须同步改工作流（见 S13） | 两份 yml 的 `dmg.title`、`mac.artifactName`、`win.artifactName` |
| S11 | 应用图标 | 固定文件：mac `assets/icon.icns`、win `assets/icon.ico`、dev/dock `assets/icon.png`。已有手工替换路径：`npm run icons:sync`（`scripts/sync-icons.sh`）以 `assets/icon-master.png` 为单源，用 `sips`/`iconutil`（及有 `magick` 时）重生成三文件——这是现成的打包期手工接缝，未接任何配置/环境变量，托盘图标、DMG 背景、splash 图不在其同步范围 | 两份 yml 的 `mac.icon`/`win.icon`；`desktop/scripts/sync-icons.sh`；`desktop/package.json:12` |
| S12 | DMG 背景 | 固定文件 `assets/dmg-background.png`（另有 `@2x`），双 yml 同一引用，无配置替换入口 | 两份 yml 的 `dmg.background` |
| S13 | CI 产物路径耦合 | 工作流以字面量 glob `desktop/release/Near-*-win-x64.exe` 收集 Windows 产物（两处），且无签名时用默认 yml、注入 `CSC_LINK` 时切换 signing yml——`productName` 改名必须连带改这两处 glob，本条不改（默认名不变） | `.github/workflows/build-desktop.yml:109,200,276,367`（签名前缀 105/272 行附近） |
| S14 | Meta 智能体头像 | 固定打包资源 `assets/export_embedded.png`（`new URL("../../assets/export_embedded.png", import.meta.url)`），仅文件名模式识别旧品牌图回落逻辑，无客户图入口 | `desktop/src/constants/meta-avatar.ts:2` `DEFAULT_META_AVATAR_URL` |
| S15 | 后端品牌常量与会话级标签缝 | Python 侧固定 `APP_DISPLAY_NAME = "Near"`、`DEFAULT_META_PRODUCT_LABEL = "Near"`、`LEGACY_META_LABELS = {"Machi","machi"}`。Studio 仅在请求未带 `meta_leader_display_name` 时回落该常量；renderer 每轮发送由 S1 解析出的 Meta 名，故 S1 接缝一旦生效，后端标签自动跟随——这是既存的会话级传递缝，不是产品级品牌配置。`agenticx/` 内无 `config.yaml` branding 节证据 | `agenticx/branding.py:7-9`；`agenticx/studio/server.py:46,4577,5179`；`agenticx/runtime/meta_tools.py:24` |
| S16 | 企业 `@agenticx/branding` 包 | 空壳：仅导出 `packageName` 与 `getEnterpriseVersionLabel()`（读 `NEXT_PUBLIC_ENTERPRISE_VERSION`，默认 `v0.0.0`），README 自称「logo/色系/文案动态注入」与实现不符。消费方仅企业 web 门户与管理台壳层（版本标签）；桌面端 `package.json` 无此依赖、完全不消费。ED-100 已另行立计划覆盖企业 web 侧 yaml loader（`enterprise/packages/config` 的 `loadBrand`/`loadFeatures` 与 `NEXT_PUBLIC_BRAND_CONFIG`），桌面端无法复用该 Next 工作区机制，本条不碰 | `enterprise/packages/branding/src/index.ts:1-5`、`src/version.ts`；`enterprise/apps/web-portal/src/components/WorkspaceShell.tsx:27`、`enterprise/apps/admin-console/src/components/AppShell.tsx:33` |
| S17 | 既存品牌覆盖配置总查 | 无：`desktop/` 内无 `VITE_*BRAND`/`AGX_*BRAND` 环境变量消费，`vite.config.mts` 无 `define` 品牌注入（仅 dev 端口与 `/api` 代理），`config.yaml` 无 branding 节调用证据。结论：桌面端今天不存在任何品牌覆盖入口 | `desktop/vite.config.mts` 全文；上述搜索 |

结论：十七个面里只有 S15 的会话级标签传递是「可变」，其余全为固定常量或固定文件；标识类（图标、DMG 背景、splash、托盘图、Meta 头像）与安装包命名都没有配置入口，只有打包期手工路径（改 yml 字面量 + 换母版跑 `icons:sync` + 换背景图文件 + 改 CI glob）。按本条任务口径「缺打包期机制的范围只记录接缝、不自造白标系统」，本条只做两件事：(1) 接通名称接缝（S1+S2–S6 共用单一 env 名，默认字节级不变）；(2) 其余面以结构钉死测试记录现状与单点传播点。标识替换留到中标后按第 10 节待决执行打包实证。

## 3. In scope / Out of scope

### In scope

- `desktop/src/constants/branding.ts`：新增纯函数 `resolveBrandingDisplayName(raw)`，`APP_DISPLAY_NAME` 与 `META_AGENT_DISPLAY_NAME` 改由它解析（单一 env 名 `VITE_AGX_DISPLAY_NAME`，未设置/空/纯空白回落 `"Near"`，其余值 trim 后返回）；`APP_TAGLINE`、`APP_DESCRIPTION`、`APP_VERSION`、`LEGACY_META_DISPLAY_NAMES` 保持原字面量与原值。
- `desktop/electron/main.ts`：在 `buildMenuTemplate` 函数上方新增单点常量 `DESKTOP_DISPLAY_NAME`（读 `process.env.VITE_AGX_DISPLAY_NAME`，同一回落规则），把 S2/S3/S4/S5/S6 五处字面量品牌改为引用该常量。
- `desktop/src/constants/branding.test.ts`：扩充 ED-071 测试组——解析器语义（四组输入）、默认常量字节级钉死、legacy 集合不变、打包面结构钉死（双 yml `productName`/宏/图标/背景引用、图标文件存在、静态 HTML 标题、主进程五处引用单点常量）。只断结构与解析语义，不以真实打包产物冒充客户化验收。
- 本条交付记录把离线钉死和清单项分开写：离线命令通过只更新 `offline_pin`；`target_capture` 保持 `blocked`，`sheet` 保持 `yellow`（见第 4 节）。

### Out of scope

- 改 `productName`/`appId`、图标文件、DMG 背景图、安装包命名、CI glob、`package.json` 品牌字段。本条不执行任何 electron-builder 打包，不替换任何客户资产（仓库无客户资产可替换，复制客户资产亦在主规划禁止项内）。
- electron-builder `${env.*}` 宏接线。双 yml 当前零使用该宏，其未设置变量时的行为未经本仓验证（见第 10 节 D1），本条不假设、不接线，只把「改 yml 字面量、经 `${productName}` 自动传播到产物名与 DMG 标题（S10）」记为打包期手工接缝。
- 运行时品牌配置、租户级品牌、`config.yaml` branding 节、设置界面的品牌编辑入口、`@agenticx/branding` 包改造、ED-100 的 yaml loader 复用。ED-100 归 WT06 企业 web 侧（见 S16），桌面端不消费该包。
- splash.html、index.html、托盘图标、Meta 头像、DMG 背景内容的客户化。本条只以测试钉死其现行固定状态（标题字面量、文件存在性、引用路径）。
- Python `agenticx/branding.py` 常量与 Studio 回落逻辑（S15）。renderer 发出的 `meta_leader_display_name` 已是传递缝，本条不改后端默认名。
- 扫除 `main.ts` 其余 `"Near"` 字面量（错误弹窗正文、日志、下载默认文件名、`TMEET_AGENT`、`User-Agent` 等）。本条只改 S 表列明的五处用户可见 chrome 面，其余逐字保留并在第 10 节登记残余（D3）。
- 删除或改动 Machi legacy 解析（`LEGACY_META_DISPLAY_NAMES`、ChatPane 的 @ 别名数组）。改名后旧 `Machi` 输入仍须解析到现行 Meta 名，语义不变。
- 真实启动 Electron 目检、真实打包、目标机安装。验证只到配置与纯函数层（见第 7 节）。

## 4. 契约引用

本条只实现 C-01（主规划 G-01）的记账口径。C-02、C-03 不在本条：没有跨端任务，也没有目标环境样本。名称接缝不新造接口字段，只复用既存名字符串与既存会话字段。

C-01 原样如下（抄自主规划第 70 节附近，与 ED-038/ED-067 同文）：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-071`。`plan` 为 `2026-12-16-ed-071-branding-customization`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「桌面端企业品牌定制（名称、标识）」，不是离线命令本身。本条这项保持 `blocked`。完成判定退出码为 0、输出为 10 通过（既有版本一致性 1 条 + ED-071 新增 9 条）且无跳过、第 9 节以外没有生产改动时，仍不得把 `status` 写成 `passed`。依赖未装、命令失败同样是 `blocked`。断言不符是 `failed`（解析器或钉死面已经漂移，先停工回报，不改断言凑绿）。
- `reason` 固定三段，分号连接，顺序不变：`offline_pin=passed` 或 `offline_pin=failed` 或 `offline_pin=blocked`；`target_capture=blocked`；`sheet=yellow`。后两段在本条永远是这两个值。退出码 0 只允许把第一段写成 `offline_pin=passed`。谁把 `status` 写成 `passed`，或把 `sheet` 写成已划掉，这条记录就不合格。

清单项不能由本条划掉，原因有四条：

1. 表内验收要的是可配置替换实证，03.md 期望场景含窗口/托盘/安装包/DMG/关于页一致与客户化替换复验；本条只接通名称 env 接缝并以配置层测试钉死，未做任何打包、未换任何标识资产。
2. 主规划第 3.2 节禁止以替身冒充实测；`03-review.md` 第 1 行说明 02/03 系基线仅静态核对，新的配置层测试仍是内部补证。
3. `03-review.md` 第 11 行已裁定 ED-071 维持中标后优先级，内部补证不改变该优先级。
4. 标识面（S11/S12/S14）与安装包命名（S9/S10/S13）的客户化路径未经打包执行验证，留第 10 节中标后打包实证。

本条沿用与钉死的既有字符串，不新造同义名：

- 默认品牌名：`Near`
- 接缝环境变量名：`VITE_AGX_DISPLAY_NAME`（renderer 读 `import.meta.env`，主进程读 `process.env`，同名同回落）
- 标语：`Near, Always Near.`；描述：`Near — AgenticX Desktop`（本条不接线，保持字面量）
- legacy 名集合：`Machi`、`machi`、`meta`
- 打包宏：`${productName}`（产物名与 DMG 标题的既存传播点）

## 5. 改动清单

实施发生在 03-desktop 树（下文路径均相对该仓库根）。允许改动的文件以第 9 节为准，本节之外不得直接改动。

### 5.1 渲染层解析器：`desktop/src/constants/branding.ts`

- 位置：文件头注释之后、现有常量之前新增解析器；`APP_DISPLAY_NAME`、`META_AGENT_DISPLAY_NAME` 两行改为经解析器取值。锚点：现文件第 1 至 10 行。解析器保持纯函数（不直接读全局 env），env 读取留在调用点，方便测试以字面量覆盖四组输入，也避免 electron 侧被动引入 Vite 专属全局（electron 的 tsconfig 只收录 `electron/*.ts` 且不引用 `src/constants`，两边各读同一 env 名、各守回落规则，由同组钉死测试保证语义一致）。
- 改之前：

```ts
/** User-visible product / meta-agent display name. */
export const APP_DISPLAY_NAME = "Near";
export const META_AGENT_DISPLAY_NAME = "Near";
export const APP_DESCRIPTION = "Near — AgenticX Desktop";
export const APP_TAGLINE = "Near, Always Near.";
/** Keep in sync with desktop/package.json `version`. */
export const APP_VERSION = "v0.6.5";

/** Legacy product names that should still resolve to the current brand. */
export const LEGACY_META_DISPLAY_NAMES = new Set<string>(["Machi", "machi", "meta"]);
```

- 改之后：

```ts
/** User-visible product / meta-agent display name. */
export const DEFAULT_APP_DISPLAY_NAME = "Near";

/**
 * ED-071: single display-name knob shared with the Electron main process,
 * which reads the same variable name from process.env. Unset, empty, or
 * whitespace-only values fall back to the default brand name.
 */
export function resolveBrandingDisplayName(
  raw: string | null | undefined,
): string {
  const trimmed = String(raw ?? "").trim();
  return trimmed || DEFAULT_APP_DISPLAY_NAME;
}

export const APP_DISPLAY_NAME = resolveBrandingDisplayName(
  import.meta.env?.VITE_AGX_DISPLAY_NAME as string | undefined,
);
export const META_AGENT_DISPLAY_NAME = APP_DISPLAY_NAME;
export const APP_DESCRIPTION = "Near — AgenticX Desktop";
export const APP_TAGLINE = "Near, Always Near.";
/** Keep in sync with desktop/package.json `version`. */
export const APP_VERSION = "v0.6.5";

/** Legacy product names that should still resolve to the current brand. */
export const LEGACY_META_DISPLAY_NAMES = new Set<string>(["Machi", "machi", "meta"]);
```

- 为什么这样改：`APP_DISPLAY_NAME` 的下标消费点（侧栏品牌位、粒子字标默认标题、分享图）与 `META_AGENT_DISPLAY_NAME` 的会话标签消费点共用同一解析值，默认时两值仍逐字等于 `"Near"`，所有既有消费者（含别名解析、语音 `bot_name` 默认、Studio 每轮标签发送）行为不变。`DEFAULT_APP_DISPLAY_NAME` 是新增导出名仅供测试与文档指认回落值，不改变任何字符串值。注意 `import.meta.env?.` 已有在仓先例（`ChatPane.tsx:11032` 用 `import.meta.env?.DEV`），类型面无新增声明文件需求；若实施时该处类型报错，停工回报，不在 `branding.ts` 之外另造声明文件。`APP_TAGLINE`/`APP_DESCRIPTION` 故意不接线：标语与描述是主品牌文案资产的一部分（splash 亦硬编码同一标语，S7），只改名不改标语会产生新组合文案，属客户化资产决策，留第 10 节 D2。
- 断言先行边界：实施时先跑第 7.1 节命令确认现有 1 条用例（`APP_VERSION`）仍绿，再落本节改动。改动后默认值断言（未设置 env 时两常量等于 `"Near"`）必须成立；不成立即说明测试环境被外部 env 污染，停工回报并在记录中写明，不得改回落规则凑绿。

### 5.2 主进程单点常量：`desktop/electron/main.ts`

- 位置：`buildMenuTemplate` 函数定义正上方插入常量（该函数第 2875 行，全部调用点都在模块求值之后执行，无初始化顺序问题）。锚点代码：`function buildMenuTemplate(locale?: AppLocale): MenuItemConstructorOptions[] {`。
- 改之前：无此常量，五处字面量各自写死品牌名（S2 第 7704 行 `title: "Near"`、S3 第 14779 行 `app.setName("Near")`、S4 第 7932 行 `tray.setToolTip("Near")`、S5 `buildMenuTemplate` 内 darwin 首菜单 `label: "AgenticX"`、S6 第 7806 行加载失败页标题「无法加载 Near 界面」）。
- 改之后：

```ts
/**
 * ED-071: display name shared with the renderer (same env var name, same
 * unset/empty fallback). Renderer resolves it in src/constants/branding.ts.
 */
const DESKTOP_DISPLAY_NAME =
  String(process.env.VITE_AGX_DISPLAY_NAME ?? "").trim() || "Near";

function buildMenuTemplate(locale?: AppLocale): MenuItemConstructorOptions[] {
```

五处调用点逐一改为引用 `DESKTOP_DISPLAY_NAME`：darwin 菜单 `label`、`new BrowserWindow` 的 `title`、加载失败页模板字符串中的标题文案（该处本就是模板字面量，改 `${DESKTOP_DISPLAY_NAME}` 插值）、`tray.setToolTip(...)`、`app.setName(...)`。其余 `"Near"` 字面量（第 10 节 D3 登记）逐字不动。禁止为此文件引入 `src/constants/branding` 导入：electron tsconfig（`desktop/electron/tsconfig.json`）为 CommonJS 且 `include` 只有 `electron/*.ts`，跨目录导入会改变产物路径布局，属越界重构（见第 9 节禁碰清单）；两点各自解析同一 env 名的语义一致性由 5.3 的钉死测试与第 7.1 节的 `tsc --noEmit` 共同守住。

### 5.3 扩充既有测试：`desktop/src/constants/branding.test.ts`

- 位置：仓库根相对路径 `desktop/src/constants/branding.test.ts`。现文件共 17 行（`APP_VERSION` 对 `package.json` 一致性 1 条）。在本文件尾追加 ED-071 测试组，不另建文件、不改既有用例；文件已有的 `readFileSync(new URL(..., import.meta.url))` 读仓内文件的模式（第 8 行）直接复用。桌面根目录相对本文件为 `../../`（`src/constants` 上两级即 `desktop/`）。
- 改之前：无解析器用例、无品牌面结构钉死，`branding.test.ts` 只覆盖版本一致性。
- 改之后：在文件尾追加下述测试组（导入行同步补 `APP_DISPLAY_NAME`、`META_AGENT_DISPLAY_NAME`、`LEGACY_META_DISPLAY_NAMES`、`resolveBrandingDisplayName` 与 `existsSync`；导入全部置于文件顶部）：

```ts
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  APP_DISPLAY_NAME,
  APP_VERSION,
  LEGACY_META_DISPLAY_NAMES,
  META_AGENT_DISPLAY_NAME,
  resolveBrandingDisplayName,
} from "./branding";
import { currentAppVersion } from "../update/version-check";

function desktopRootFile(...parts: string[]): string {
  return readFileSync(
    new URL(["../..", ...parts].join("/"), import.meta.url),
    "utf8",
  );
}

describe("ED-071 display name resolver", () => {
  it("falls back to Near when the env value is unset", () => {
    expect(resolveBrandingDisplayName(undefined)).toBe("Near");
  });

  it("falls back to Near for null, empty, and whitespace-only values", () => {
    expect(resolveBrandingDisplayName(null)).toBe("Near");
    expect(resolveBrandingDisplayName("")).toBe("Near");
    expect(resolveBrandingDisplayName("   ")).toBe("Near");
  });

  it("trims a provided display name", () => {
    expect(resolveBrandingDisplayName("  Acme Corp  ")).toBe("Acme Corp");
  });

  it("defaults both display constants to Near byte-identically", () => {
    expect(APP_DISPLAY_NAME).toBe("Near");
    expect(META_AGENT_DISPLAY_NAME).toBe("Near");
  });

  it("keeps the legacy Machi/meta alias set unchanged", () => {
    expect([...LEGACY_META_DISPLAY_NAMES].sort()).toEqual([
      "Machi",
      "machi",
      "meta",
    ]);
  });
});

describe("ED-071 packaging brand surface pins (structure only)", () => {
  it("pins productName and the artifact/Dmg macro propagation points", () => {
    expect(desktopRootFile("package.json")).toContain('"productName": "Near"');
    for (const yml of ["electron-builder.yml", "electron-builder.signing.yml"]) {
      const text = desktopRootFile(yml);
      expect(text).toContain("productName: Near");
      expect(text).toContain('title: "${productName}"');
      expect(text).toContain("${productName}-${version}-${arch}.${ext}");
      expect(text).toContain("${productName}-${version}-win-x64.${ext}");
      expect(text).toContain("icon: assets/icon.icns");
      expect(text).toContain("icon: assets/icon.ico");
      expect(text).toContain("background: assets/dmg-background.png");
    }
  });

  it("pins the bundled brand asset files on disk", () => {
    for (const asset of [
      "assets/icon.icns",
      "assets/icon.ico",
      "assets/icon.png",
      "assets/dmg-background.png",
      "assets/trayTemplate.png",
    ]) {
      expect(
        existsSync(new URL(["../..", asset].join("/"), import.meta.url)),
        asset,
      ).toBe(true);
    }
  });

  it("pins the static html titles as fixed surfaces", () => {
    expect(desktopRootFile("index.html")).toContain("<title>Near</title>");
    expect(desktopRootFile("electron/splash.html")).toContain(
      "<title>Near</title>",
    );
  });

  it("pins main-process chrome surfaces to the single display-name const", () => {
    const main = desktopRootFile("electron/main.ts");
    expect(main).toContain("app.setName(DESKTOP_DISPLAY_NAME)");
    expect(main).toContain("title: DESKTOP_DISPLAY_NAME");
    expect(main).toContain("tray.setToolTip(DESKTOP_DISPLAY_NAME)");
    expect(main).not.toContain('app.setName("Near")');
    expect(main).not.toContain('label: "AgenticX"');
  });
});
```

- 口径说明：本组测试共新增 9 条，加上既有版本一致性 1 条，合计 10 条——注意与第 6 节计数对齐：解析器 5 条 + 打包面结构 4 条 + 既有 1 条 = 10 条通过（第 4 节与第 7.1 节的完成判定以实际输出条数为准，写作时计数若与实跑不符以实跑为准并在交付记录中写明实测条数，不改断言凑数）。结构钉死只证明「传播点与固定面现状未漂移」，不证明任何客户化运行时生效；`desktopRootFile` 用 `path.join` 语义的 URL 拼接读文件，Windows 下 `new URL` 对反斜杠的行为以测试实跑为准，失败先回报不改读法。

### 5.4 保持原样的面（零改动，只钉死不接线）

- `desktop/electron-builder.yml`、`desktop/electron-builder.signing.yml`、`desktop/package.json`：S9–S11 的字面量与宏保持逐字不变。理由：本条默认品牌仍是 `Near`，改 yml 只增加漂移面；打包期接缝是「中标后改这一处字面量」，现在要钉的是它还没被改动过。
- `desktop/assets/` 全部文件、`desktop/scripts/sync-icons.sh`：单源重生成脚本是现成手工接缝，本条不执行它、不改它。
- `desktop/index.html`、`desktop/electron/splash.html`、`desktop/electron/splash.ts`：静态固定面（S7/S8），本条连标题字面量都不改，只由 5.3 钉死。
- `desktop/src/constants/meta-avatar.ts`、`agenticx/branding.py`、`enterprise/packages/branding/**`：S14/S15/S16 均不动。Meta 头像与后端默认标签是标识资产与服务端回落，客户化须打包/部署实证，留第 10 节。

## 6. FR / NFR / AC

- **FR-1**：WHEN 以四组输入调用 `resolveBrandingDisplayName`（`undefined`、`null`/空串/纯空白、`"  Acme Corp  "`、以及模块在未设置 env 下的常量值），THEN 前两组返回 `"Near"`，第三组返回 `"Acme Corp"`，第四组 `APP_DISPLAY_NAME` 与 `META_AGENT_DISPLAY_NAME` 均等于 `"Near"`。这是「名称」面唯一新增的可变点。
  - AC-1.1：`branding.test.ts` 的「ED-071 display name resolver」组 5 条用例（5.3 代码）逐项断言上述四组。
- **FR-2**：WHEN 品牌面结构被无意改动（双 yml 的 `productName` 字面量、`${productName}` 宏传播点、图标与 DMG 背景引用、图标文件存在性、静态 HTML 标题），THEN 对应钉死用例失败，迫使改动者显式更新本计划与记录，而不是静默漂移。本条不断言任何运行时客户化生效。
  - AC-2.1：`branding.test.ts` 的「ED-071 packaging brand surface pins」组前 3 条（5.3 代码）断言上述结构行与文件存在性。
- **FR-3**：WHEN 主进程五处 chrome 品牌面（S2/S3/S4/S5/S6）被引用，THEN 源码只经 `DESKTOP_DISPLAY_NAME` 单点常量取值，且 electron 侧 TypeScript 编译通过；不存在 `app.setName("Near")` 字面量残留与 darwin 菜单 `"AgenticX"` 标签残留。
  - AC-3.1：同组第 4 条源码钉死用例断言 `app.setName(DESKTOP_DISPLAY_NAME)`、`title: DESKTOP_DISPLAY_NAME`、`tray.setToolTip(DESKTOP_DISPLAY_NAME)` 存在且两处残留字面量不存在；完成判定命令第二段 `tsc --noEmit` 退出码为 0。
- **NFR-1**：全程配置层离线验证。不启动 Electron、不跑 electron-builder、不连网、不读写 `~/.agenticx` 真实配置；测试只读仓内文件并调用纯函数。
  - AC-NFR1.1：完成判定命令输出含全部用例通过且不含 `skipped`；在 03-desktop 执行 `git diff --name-only` 不出现产物目录（`desktop/release/`、`desktop/dist/`、`desktop/dist-electron/`）。
- **NFR-2**：默认行为字节级不变。env 未设置时，构建产物中品牌字符串集合与改动前一致：两常量等于 `"Near"`、双 yml 与 `package.json` 零改动、资产文件零改动、legacy 集合不变。
  - AC-NFR2.1：`branding.test.ts` 默认常量与 legacy 两条用例通过；`git diff --stat` 仅含第 9 节允许的 3 个文件。

## 7. 测试命令

运行前准备：在 03-desktop 源码树执行。需要 `desktop/node_modules` 已安装（缺则先在 `desktop/` 执行 `npm ci`，该步不计入本条改动）、Node 与现行 `vitest`/`typescript` 以 `package.json` 声明版本为准。不需要网络下载模型、不需要 Electron、不需要打包工具链。未设置 `VITE_AGX_DISPLAY_NAME` 是本条默认口径（完成判定命令以 `env -u` 显式清除外层环境污染）。

```bash
cd desktop && env -u VITE_AGX_DISPLAY_NAME npx vitest run src/constants/branding.test.ts && npx tsc -p electron/tsconfig.json --noEmit
```

期望：第一段退出码为 0、输出含全部用例通过（既有 1 条 + ED-071 新增 9 条，写作时计数为 10 条，见 5.3 口径说明）且不含 `skipped`；第二段退出码为 0、无输出。

### 7.1 完成判定

- 判定命令：`cd desktop && env -u VITE_AGX_DISPLAY_NAME npx vitest run src/constants/branding.test.ts && npx tsc -p electron/tsconfig.json --noEmit`
- 说明：在 03-desktop 仓库执行。退出码为 0 表示离线钉死成立，C-01 的 `reason` 第一段记 `offline_pin=passed`。同一份 `reason` 的后两段必须仍是 `target_capture=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。退出码 0 不表示清单项「桌面端企业品牌定制（名称、标识）」可以划掉：名称接缝只证明 env 未设置时默认不变、设置时常量可解析，打包期标识替换（S9–S13）未执行任何实证。收集到的用例不是预期条数，或输出含 `skipped`，记 `offline_pin=blocked`。断言不符记 `offline_pin=failed`，同时 `status=failed`，按 5.1 节停工，不改生产代码凑绿、不改断言绕过。验收人运行的就是这一条命令。

## 8. 回滚方式

删除 `VITE_AGX_DISPLAY_NAME` 的一切设置即回落默认品牌，行为与实施前一致。代码回滚：还原 `desktop/src/constants/branding.ts`、`desktop/electron/main.ts`、`desktop/src/constants/branding.test.ts` 三文件到实施前版本即回到本条实施前。本条无配置迁移、无数据迁移、无开关状态：没有新增落盘键，`~/.agenticx/config.yaml` 与会话存储均不涉及，旧版应用打开含新常量构建的会话数据无兼容问题（Meta 显示名为展示字符串，legacy 解析集合未变）。C-01 记录按提交保留，重测追加新记录不覆盖旧文件。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 03-desktop，路径相对该仓库根：

```text
desktop/src/constants/branding.ts
desktop/src/constants/branding.test.ts
desktop/electron/main.ts
```

- 不得碰的文件或函数：`desktop/electron-builder.yml`、`desktop/electron-builder.signing.yml`、`desktop/package.json`、`desktop/assets/**`、`desktop/scripts/sync-icons.sh`、`desktop/index.html`、`desktop/electron/splash.html`、`desktop/electron/splash.ts`、`desktop/src/constants/meta-avatar.ts`、`desktop/electron/tsconfig.json`（禁止为跨目录导入改其结构）、`agenticx/branding.py`、`agenticx/studio/server.py`、`enterprise/packages/branding/**`、`enterprise/packages/config/**`、`.github/workflows/build-desktop.yml`；`desktop/src/constants/branding.ts` 内 `APP_TAGLINE`、`APP_DESCRIPTION`、`APP_VERSION`、`LEGACY_META_DISPLAY_NAMES` 四行逐字保留；`desktop/electron/main.ts` 内第 10 节 D3 登记之外的 `"Near"` 字面量（日志、注释、用户-Agent、错误弹窗正文、默认文件名）逐字保留。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 待决事项（不擅定，留中标后打包实证）

| 编号 | 事项 | 本条立场 |
| --- | --- | --- |
| D1 | electron-builder `${env.*}` 宏未设置时的确切行为未经本仓验证（当前双 yml 零使用，S9） | 本条只记录「改 yml 字面量经 `${productName}` 传播」的人工路径（S10），不接线 env 宏；中标后以实际打包验证宏行为再决定是否接线 |
| D2 | `APP_TAGLINE`/`APP_DESCRIPTION` 与 Python 默认标签仍含 `Near` 字面量（S1/S15）；仅改名不改文案时会出现客户名 + Near 标语的组合 | 本条保持字面量并以测试钉死；文案资产是否随客户改名待客户化口径确认 |
| D3 | `main.ts` 其余 `"Near"` 字面量（错误弹窗正文「Near 需要本地 agx CLI」、启动失败标题、默认导出文件名「Near对话.pdf」、`TMEET_AGENT`、`User-Agent`、大量注释/日志）中，哪些属用户可见品牌面须随改名 | 本条只改 S2–S6 五处 chrome 面；其余是否纳入待目检清单确认后另立切片，不在本条顺手扫除 |
| D4 | 改名后已持久化会话中 `avatarName` 仍为旧 `Near` 字面量（legacy 集合只含 `Machi`/`machi`/`meta`，不含回落名） | 展示层残余旧名，本条只登记；是否把回落名加入 legacy 解析待改名实测后决定 |
| D5 | 标识面客户化验收形态：换 `icon-master.png` 跑 `icons:sync`、换 DMG 背景文件、改双 yml 与 `package.json` 的 `productName`、同步 CI 两处产物 glob（S13）后打包冒烟的证据口径 | 本条立场：清单划线须以中标后真实打包产物（安装包文件名、DMG 内图标与背景、安装后窗口/托盘/关于页名）取证，离线钉死不替代；具体证据清单中标后另立子计划 |
| D6 | Meta 头像（S14）与 splash 方块图（S7）是否随客户标识替换、由谁提供资产 | 本条只钉死现行资源存在；资产提供与替换口径待决，不自造图、不复制客户资产 |

## 决策记录（ED-071，协调方 2026-12-16 确认）

- D1 builder env 宏不接线，零打包接线，只钉结构。D2 TAGLINE/DESCRIPTION 与后端标签 Near 字面量维持。D3 其余 main.ts 字面量分级另立切片。D4 持久化 avatarName 残留名维持。D5 标识打包证据单列后续子计划。D6 Meta 头像/splash 资产替换由客户提供方决定。
- 划线口径：名称缝 + 结构钉死成立即划线，标识与打包命名单列缺口。

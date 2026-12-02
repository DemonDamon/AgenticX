# Desktop UI Craft Overhaul（桌面端原生质感系统性升级）

Planned-with: Gemini 4 Neon
Suggested-Impl-Model: Gemini 4 Neon（Phase 1–3 视觉原语与标杆页面精修）；后续 Phase 4 与其余设置 Tab 推广可用 Composer 2.5 / Sonnet 档按原语照单迁移。

| 子阶段 | 内容 | 推荐实施模型 | 理由 |
|---|---|---|---|
| Phase 1 | DS 原语底座 + 三态主题 Token（`IconButton` / `Switch` / `HoverTip` / `SettingsGroup` / `Input`） | 强视觉审美档（如 Gemini 4 Neon / Opus） | 决定全端视觉基调、间距刻度、描边与内阴影细腻度 |
| Phase 2 | 全局顶栏与侧栏 Chrome 精修（红绿灯行、图标尺寸与字重、Tooltip、品牌行） | 中高档 / 视觉档 | 跨 `AvatarSidebar` / `TopbarLeftControls` / `GlobalSearchTrigger` / `base.css` 统一节奏 |
| Phase 3 | 设置中心标杆重构（「模型服务」详情页：头部对齐、分组卡片、去方框模型列表） | 视觉审美档 | 首战样板页，奠定设置页布局、表单与列表交互范式 |
| Phase 4（后续） | 其余设置 Tab 与主对话区/工作区按 Phase 1 原语收口 | Composer 2.5 / 代码专精中档 | 遵循既定原语机械替换，性价比最高 |

---

## 1. 背景与根因证据链

当前 Near Desktop 界面在观感上显得“零碎、偏旧、布局不够均匀”，核心问题来自五处可精确复现的代码证据：

1. **满屏“方框按钮”（Boxitis）**：
   - 证据：`desktop/src/components/SettingsPanel.tsx:8302, 8313, 8328, 8425, 8436`（以及 `8203` 删除按钮）为每个 16px 工具图标都套了独立实线描边方框（`inline-flex h-8 w-8 rounded-lg border border-border`），工具栏与列表行密集排列大量小方盒，呈传统 Web 后台观感。
2. **模型列表单行视觉语言混杂且挤压名称**：
   - 证据：`SettingsPanel.tsx:8361` 行网格为 `grid-cols-[2rem_minmax(0,1fr)_minmax(6.5rem,auto)_2rem_2rem]`，`SettingsPanel.tsx:1112, 1121` 的 `ModelCapabilityBadges` 使用 `min-w-8`（32px 宽）带边框大椭圆胶囊，再叠加星标、默认 badge、纯文字「检测」、两枚带框图标，导致模型名称被严重截断且视觉噪音高。
3. **表单间距粘连、开关肥厚且与操作按钮中轴失齐**：
   - 证据：`SettingsPanel.tsx:8132–8210` 中「启用」「设为默认」采用 `flex-col` 把 `10px` 文本叠在 `h-[22px] w-[38px]` 橙色胶囊上方，使开关视觉过重且与右侧 `h-8 w-8` 红框删除按钮基线错位。
   - 证据：`SettingsPanel.tsx:8092` 整个详情页使用扁平 `space-y-3`，`SETTINGS_LABEL_CLASS`（`desktop/src/components/ds/settings-typography.ts:13`）采用 `text-sm font-semibold`（14px 粗黑），导致「API 密钥」「API 地址」「预览」「模型列表」垂直呼吸感不足、字段标题喧宾夺主。
4. **顶栏同排图标尺寸与提示方式不统一**：
   - 证据：同一行并列的三个按钮存在三种图标规格与两种提示机制：
     - `desktop/src/components/quick-compose/SidebarCreateButton.tsx:98`：`<Plus className="h-3.5 w-3.5" strokeWidth={1.8} />`（14px，走 `HoverTip`）；
     - `desktop/src/components/global-search/GlobalSearchTrigger.tsx:16`：`<Search className="h-[17px] w-[17px]" strokeWidth={1.75} />`（17px，走原生 `title`）；
     - `desktop/src/components/TopbarLeftControls.tsx:48`：`<PanelLeft className="h-[18px] w-[18px]" strokeWidth={1.8} />`（18px，走原生 `title`）。
5. **Tooltip 过重遮挡内容**：
   - 证据：`desktop/src/components/ds/HoverTip.tsx:112–116` 默认 `tone="surface"` 在浅色主题下渲染为白底 + 边框 + `shadow-lg` + `px-2.5 py-1.5` 的大浮层卡片，且偏移 `8px`，悬停顶栏 `+` 时像一张浮空小卡片遮住下方品牌名。

---

## 2. 目标视觉语言（macOS Native Craft · 苹果原生精致风）

面向 `light` / `dark` / `dim` 三态主题统一落地以下视觉原则（严格遵循 `desktop/tailwind.config.ts` 规定：不在 `var(--...)` token 上拼接 Tailwind `/opacity` 后缀）：

- **表面层次（Grouped Surface）**：设置内容按语义归入圆角分组卡片（`rounded-xl`），浅色采用纯白卡面 + 极轻 `1px` 边框 + `0 1px 2px rgba(15,23,42,0.04)` 托底阴影；深色/暗灰采用微抬升卡面 + `inset 0 1px 0 rgba(255,255,255,0.04)` 顶部微光；列表项放入单一分组卡片内部，用 `divide-y divide-border-muted` 极细分割线分隔，不再逐行叠孤立边框盒。
- **去边框图标按钮（Ghost-First Icon Chrome）**：工具栏与行内操作默认无边框透明底（`28×28px`、`rounded-lg`），仅在 hover 时呈现柔和底色与平滑色阶变化；图标统一 `15–16px`、`strokeWidth={1.65}`；高危操作默认低调中性灰，hover 才透出柔红底+红字。
- **精致 macOS 控件比例**：
  - `Switch`：收敛为 `32×18px` 轨道 + `14×14px` 纯白微阴影滑块，标签与开关同行水平居中对齐；
  - `Input`：统一 `h-8`（32px）高度、`rounded-lg`、浅色带极淡内嵌阴影（`--ds-input-shadow`）、细腻 2px 柔光 focus ring；
  - `Tooltip`（`HoverTip`）：默认升级为高对比紧凑深色微胶囊（`px-2 py-1 rounded-md text-[11px] font-medium`），偏移收紧至 `6px`，浅/深主题下都清晰利落不抢戏。
- **清晰排版与呼吸节奏**：区块间距 `16–20px`（`space-y-5`），卡片内字段间距 `14px`，标签与控件间距 `6px`；字段标签收敛为 `text-[12.5px] font-medium text-text-muted`（不再用 14px 粗黑抢主体）。

---

## 3. 范围界定（In Scope / Out of Scope）

### In Scope（本轮实施 Phase 1 – Phase 3）
- **Phase 1（设计原语与三态 Token）**：
  - `desktop/src/styles/tokens.css`、`desktop/src/styles/themes/light.css`、`desktop/src/styles/themes/dark.css`、`desktop/src/styles/themes/dim.css`
  - `desktop/src/components/ds/IconButton.tsx`（新建）+ `desktop/src/components/ds/IconButton.test.tsx`（新建）
  - `desktop/src/components/ds/Switch.tsx`（新建）+ `desktop/src/components/ds/Switch.test.tsx`（新建）
  - `desktop/src/components/ds/SettingsGroup.tsx`（新建：`SettingsGroupCard` / `SettingsGroupHeader`）
  - `desktop/src/components/ds/HoverTip.tsx`（升级默认视觉为高对比紧凑胶囊，保持全部既有 props 与导出函数向后兼容）
  - `desktop/src/components/ds/settings-typography.ts`（收敛表单标签与分组标题视觉层级）
- **Phase 2（全局顶栏与侧栏 Chrome）**：
  - `desktop/src/styles/base.css`（`.agx-topbar-btn`、`--agx-topbar-icon-gap`、`.agx-sidebar-topbar` 尺寸与过渡精修）
  - `desktop/src/components/quick-compose/SidebarCreateButton.tsx`（图标尺寸与 `strokeWidth` 对齐）
  - `desktop/src/components/global-search/GlobalSearchTrigger.tsx`（图标尺寸对齐并改用 `HoverTip`）
  - `desktop/src/components/TopbarLeftControls.tsx`（`PanelLeft` 与 `Sun`/`Moon` 图标尺寸对齐并改用 `HoverTip`）
- **Phase 3（设置中心标杆重构：模型服务详情页）**：
  - `desktop/src/components/SettingsPanel.tsx`：
    - `ModelCapabilityBadges`（`~1079–1128`）：改用无框 20×20 柔和图标徽章，释放模型名水平空间；
    - 模型供应商详情区（`~8092–8446`）：头部水平对齐的纤细 `Switch` + 无框危险 `IconButton`；凭据区装入 `SettingsGroupCard` + 统一样式 `h-8` 输入框与等高「检测」按钮；模型列表改为 `SettingsGroupCard` 内的 `divide-y` 分组列表，头部工具栏与行内编辑/移除全部切换为无框 `IconButton`。

### Out of Scope（严格遵守 no-scope-creep）
- 不改动任何后端接口、Zustand store 状态逻辑、IPC 协议、模型检测/拉取业务逻辑。
- 本轮不触碰 `SettingsPanel.tsx` 中除「模型服务」详情页与 `ModelCapabilityBadges` 之外的其余设置 Tab（留作 Phase 4 独立推进）。
- 本轮不触碰 `ChatPane`、`Composer`、`WorkPanel` 的业务结构（留作 Phase 4）。
- 不改动 `enterprise/`、`mobile/`、`agenticx/` 下任何文件。

---

## 4. 详细改动设计与需求（FR / AC）

### FR-1：三态主题表面与控件质感 Token
- **落点**：
  - `desktop/src/styles/tokens.css`
  - `desktop/src/styles/themes/light.css`
  - `desktop/src/styles/themes/dark.css`
  - `desktop/src/styles/themes/dim.css`
- **改动意图**：新增语义化 macOS 原生质感变量，全部三态定义完整：
  - `--ds-group-bg` / `--ds-group-border` / `--ds-group-shadow`（分组卡片背景、细腻边框、浅色柔和托底阴影 / 深色顶沿内高光）
  - `--ds-input-bg` / `--ds-input-border` / `--ds-input-border-hover` / `--ds-input-shadow` / `--ds-input-focus-ring`
  - `--ds-tooltip-bg` / `--ds-tooltip-text` / `--ds-tooltip-border` / `--ds-tooltip-shadow`（高对比紧凑胶囊，浅色为 `rgba(24, 24, 27, 0.94)` + `#ffffff`，深/暗灰为 `rgba(34, 34, 38, 0.96)` + `#f4f4f5` + `rgba(255, 255, 255, 0.12)`）
  - `--ds-icon-btn-hover` / `--ds-icon-btn-active` / `--ds-danger-hover-bg` / `--ds-danger-fg`
- **AC-1**：三态主题 CSS 文件均完整声明上述 token，且无任何 Tailwind `/opacity` 用在 `var(--...)` 上；`npm run build` 样式编译零错误。

### FR-2：Desktop 设计系统原子原语（`IconButton`、`Switch`、`SettingsGroup`、`HoverTip`）
- **落点**：
  - `desktop/src/components/ds/IconButton.tsx`
    - 支持 `variant`: `"ghost" | "subtle" | "danger-ghost"`（默认 `"ghost"`），`size`: `"sm" | "md"`（`sm = h-7 w-7` 28px，`md = h-8 w-8` 32px），`active?: boolean`；
    - 统一 `rounded-lg`、`transition-colors duration-fast ease-out`、清晰 `focus-visible` 焦点环、`disabled:pointer-events-none disabled:opacity-40`。
  - `desktop/src/components/ds/Switch.tsx`
    - 精致 macOS 比例：`h-[18px] w-[32px]` 轨道 + `h-[14px] w-[14px]` 纯白滑块（`translate-x-[2px]` / `translate-x-[16px]`、`shadow-sm`）；
    - 支持可选同行 `label`（`labelPosition?: "left" | "right"`，默认 `"left"`），保证文字与开关垂直绝对居中；严格保持 `role="switch"`、`aria-checked`、`aria-label`。
  - `desktop/src/components/ds/SettingsGroup.tsx`
    - `SettingsGroupCard`：封装分组卡片容器（`rounded-xl border border-[var(--ds-group-border)] bg-[var(--ds-group-bg)] [box-shadow:var(--ds-group-shadow)]`），支持 `padded`（默认 `true`）与 `divided`（列表分组模式）。
  - `desktop/src/components/ds/HoverTip.tsx`
    - 升级默认 `tone="surface"` 为高对比紧凑胶囊：`rounded-md px-2 py-1 text-[11px] font-medium leading-tight tracking-[0.005em]`，消费 `--ds-tooltip-*` 变量，偏移距离由 `8px` 收紧为 `6px`，保持 `pickHoverTipPlacement` 与 `clampHoverTipLeft` 导出与既有行为不变。
  - `desktop/src/components/ds/settings-typography.ts`
    - `SETTINGS_LABEL_CLASS` 调整为 `"text-[12.5px] font-medium text-text-muted"`（更克制优雅，不再与主标题抢视觉重心）。
- **AC-2**：
  - `desktop/src/components/ds/HoverTip.test.ts`、`desktop/src/components/ds/IconButton.test.tsx`、`desktop/src/components/ds/Switch.test.tsx` 全部通过（vitest）。
  - `Switch` 渲染 `role="switch"` 并响应点击切换 `aria-checked`，`IconButton` 三种 variant 与 `disabled` 行为验证通过。

### FR-3：全局顶栏与侧栏 Chrome 视觉统一（修复截图 1）
- **落点**：
  - `desktop/src/styles/base.css:24, 198–260`
    - `--agx-topbar-icon-gap: 4px`（更紧凑均匀的 macOS 工具栏节奏）；
    - `.agx-topbar-btn` 高度收紧为 `28px`（`width: 28px; min-width: 28px` icon-only）、`border-radius: 7px`、平滑颜色与背景过渡（`transition: background-color var(--ds-dur-fast) var(--ds-ease-out), color var(--ds-dur-fast) var(--ds-ease-out)`）。
  - `desktop/src/components/quick-compose/SidebarCreateButton.tsx:98`
    - `<Plus className="h-4 w-4" strokeWidth={1.7} />`（从 14px 统一至 16px）。
  - `desktop/src/components/global-search/GlobalSearchTrigger.tsx:9–18`
    - `<Search className="h-[15px] w-[15px]" strokeWidth={1.7} />`，改用 `<HoverTip label={t("search.title")}>` 替代原生 `title`，消除延迟与样式割裂。
  - `desktop/src/components/TopbarLeftControls.tsx:19–50`
    - `<PanelLeft className="h-4 w-4" strokeWidth={1.65} />`、`Sun`/`Moon` 统一 `h-4 w-4 strokeWidth={1.65}`，统一包裹 `<HoverTip>` 替代原生 `title`。
- **AC-3**：顶栏左集群（`+` / 搜索 / 侧栏折叠）热区全部 `28×28px`、间距 `4px`、图标视觉尺寸与线宽协调统一，全部使用一致的紧凑 `HoverTip` 提示，TypeScript 编译与单测通过。

### FR-4：设置中心「模型服务」详情页标杆重构（修复截图 2 & 3）
- **落点**：`desktop/src/components/SettingsPanel.tsx`
- **Before → After 意图**：
  1. **供应商头部（`~8092–8214`）**：
     - Before：`flex-col` 小字叠在 `38×22px` 大橙色开关上 + `h-8 w-8 border-rose-500/30` 红色方框删除键，中轴不齐。
     - After：顶部紧凑身份栏（`ProviderAvatar size={36}` + 供应商名与内联重命名）+ 右侧水平对齐操作组：两个同行标签的 `<Switch>`（`启用`、`设为默认`）+ 可选竖向细分隔线 + 无框 `<IconButton variant="danger-ghost">` 删除按钮（包 `HoverTip`）。
  2. **连接配置分组卡片（`~8215–8287`）**：
     - Before：裸 `label` + 简陋 `py-1.5` 输入框 + 生硬描边「检测」按钮，上下与头部和模型列表几乎粘连。
     - After：装入 `<SettingsGroupCard>`（`p-4 space-y-3.5`）；输入框统一 `h-8 rounded-lg border border-[var(--ds-input-border)] bg-[var(--ds-input-bg)] [box-shadow:var(--ds-input-shadow)] px-2.5 text-[13px]`，悬停/聚焦反馈细腻；眼睛按钮为 `h-7 w-7` 贴合输入框内侧；右侧「检测」按钮升级为等高 `h-8 rounded-lg px-3 text-xs font-medium whitespace-nowrap` 精致次级按钮；URL 预览改为单行等宽微字 `font-mono text-[11.5px]` 放在柔和提示行中。
  3. **模型列表区块（`~8288–8446`）**：
     - Before：右侧 3 个 `border` 方框紧贴；每条模型各自独立 `rounded-lg border`；行内塞满 32px 宽描边能力胶囊 + 方框编辑 + 方框红圆减号，挤压模型名。
     - After：
       - 区块头在卡片外部上方（类似 macOS Settings 分组标题行）：左侧「模型列表」+ 数量微胶囊 + 轻量提示，右侧 3 个操作改为**无框 `<IconButton variant="ghost" size="sm">`**（`15px strokeWidth={1.65}`，配 `HoverTip`），彻底消除 3 个并排方盒。
       - 列表主体使用 `<SettingsGroupCard padded={false} divided>` 统一包裹，行间用 `divide-y divide-border-muted` 分隔；每行 `flex items-center gap-2.5 px-3.5 py-2.5 transition-colors hover:bg-surface-hover`：
         - 左侧：无框星标按钮（`h-6 w-6`）+ 模型名（`flex-1 min-w-0 truncate text-[13px] font-medium`）+ 精巧「默认」小胶囊；
         - 右侧：克制的无框 `20×20` `ModelCapabilityBadges` + 紧凑健康状态/「检测」微按钮 + 2 枚无框 `<IconButton size="sm">`（`SquarePen` `ghost` + `CircleMinus` `danger-ghost`），在 `group-hover` 时提升对比度，平时清雅克制，绝不抢戏。
- **AC-4**：
  - `npx tsc --noEmit` 与 `npm run test` 在 `desktop/` 下全绿（无新增报错）。
  - 既有功能（启用/关闭、设为默认、密钥显隐、校验密钥、URL 预览、批量测活、从 API 拉取模型、添加/编辑/移除模型、设为渠道默认模型）行为与事件处理 100% 保持原样。

### FR-5：Jev 决策引擎配置页同步升级
- **落点**：`desktop/src/components/settings/typesafe/TypesafeConfigSection.tsx`
- **改动意图**：替换旧版粗开关与散落布局，接入 `SettingsGroupCard`、`Switch`、`IconButton` 与 `SETTINGS_INPUT_CLASS`，与模型服务详情页保持完全一致的头部对齐、密钥输入与分组开关视觉。

### FR-6：启动 Splash 画面重塑
- **落点**：`desktop/electron/splash.ts`、`desktop/electron/splash.html`
- **改动意图**：移除在暗色/花色桌面上易发灰发脏的 `vibrancy` 叠底与像素颗粒 canvas；收敛窗口尺寸为紧凑的 `460×312`，提供深色黑曜石渐变与浅色纯净瓷白两套高对比度主题卡面、居中矢量品牌标志与精简 `3.5px` 进度条，完整保留 `window.nearSplash.onStage` 阶段事件协议。

### FR-7：左侧边栏导航、空间/任务布局与底栏审批入口精修
- **落点**：
  - `desktop/src/components/AvatarSidebar.tsx`：将「新建任务」升级为顶部轻质感描边按钮卡片；修复选中态类名拼写（`bg-surface-card-strong` → `bg-surface-cardStrong`）；统一 15px 细线图标并消除与空间项目的图标重复。
  - `desktop/src/components/sidebar/SidebarSessionHistory.tsx` & `desktop/src/components/sidebar/SidebarSpaces.tsx`：调换为「空间在上、任务在下」布局；统一前置折叠三角与无括号等宽数字计数；为子分组补计数并柔化「显示更多」；为空间子会话增加左侧树形引导线。
  - `desktop/src/components/ApprovalInbox.tsx` & `desktop/src/components/SidebarAccountBar.tsx`：无待审批项时自动隐藏盾牌入口（后台轮询照常运行，有待审批项时立即出现并支持错误态保留）；统一底栏图标为 `16px` + `HoverTip`。

### FR-8：专家画廊卡片、市场分类卡悬浮态与全站单选框质感统一
- **落点**：
  - `desktop/src/components/gallery/AvatarGalleryView.tsx`：专家卡片升级为纯实底 `bg-surface-cardSolid` + `rounded-2xl` + `h-full`/`mt-auto` 底栏严格齐平；更多/设置操作移至右上角无框 `IconButton`；标签收敛为 1px 细边框轻量胶囊（最多 4 个 + `+N`）；底部采用紧凑「立即对话 →」动作按钮。
  - `desktop/src/components/marketplace/FeaturedCategoryCards.tsx`：对齐 `UnifiedGrid` 使用 `agx-market-card` 悬浮柔影抬升，消除悬停发灰。
  - `desktop/src/index.css`：重写 `input[type="radio"]:not(.sr-only)` 为实心主题色圆 + 居中纯白圆点样式，消除高亮主题色下的深色内环瑕疵。

---

## 5. 验证计划

1. `cd desktop && npx vitest run src/components/ds/ src/components/ApprovalInbox.test.tsx tests/splash-window-layer.test.ts src/components/AvatarSidebar.test.tsx src/components/SidebarAccountBar.test.tsx src/components/sidebar/SidebarSpaces.test.tsx src/components/marketplace/MarketplaceView.test.tsx src/components/gallery/EnterpriseAgentSection.test.tsx`
2. `cd desktop && npm run build`（验证 Vite 渲染构建 + Electron 主进程 `tsc` + 复制 `splash.html` 零错误）

# Near 团队能力补齐 03：桌面团队空间与角色卡片

Planned-with: GLM-5.4
Suggested-Impl-Model: GLM-5.4
Plan-Kind: sub
Parent-Plan: 2026-12-18-near-agent-team-master

**起草时核对过的仓库状态：** 分支 `feat/near-agent-team`，HEAD `d228b876d`（nat-01、nat-02 已落地），2026-12-18。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

在 Near Desktop 侧边栏新增「团队空间」主视图（`mainView === "teams"`）：用户在这里完成团队的增删改查、成员的添加 / 指定导师 / 移除，并对数字专家成员的角色工牌完成「改卡前 diff 预览 → 发布新版本 → 查看版本历史 → 回滚到指定版本」；全部操作通过现有 `studioFetch` 调用已落地的 `/api/teams*` 接口（C-01 / C-02），团队接口缺失（404）时侧边栏入口置灰并说明原因、视图内给出不可用说明，接口返回 403 `mentor_permission_denied` 时界面呈只读态；旧群聊、旧专家面板与其余导航项的行为不变。

## 2. 根因与证据

对应主规划差距 G1（没有以团队为主键的对象与空间入口）与 G2（角色配置没有导师归属，也没有版本与回滚）。团队对象、成员、工牌版本与 `/api/teams*` 接口已由 nat-01 落地，工牌发布 / 回滚同步到 `AvatarConfig` 已由 nat-02 落地；桌面端没有任何界面调用这些接口，用户感知不到团队能力。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 主视图路由：`MainView` 联合类型决定有哪些落地视图，`setMainView` 负责切换；没有任何 `Record<MainView, …>` 穷举映射，给联合类型加一个值不会引起类型错误 | `desktop/src/store.ts`：`export type MainView =`、`setMainView: (view) =>` | 196-203；1454-1484 |
| 视图渲染入口：`App.tsx` 按 `mainView` 条件渲染各落地视图，`PaneManager` 在落地视图下保持挂载（只隐藏） | `desktop/src/App.tsx`：`import { AutomationView }`、`{mainView === "automation" ? <AutomationView /> : null}` | 22；2816-2821 |
| 侧边栏导航入口：`NAV_ENTRY_DEFS` 定义导航项，`NAV_LABEL_KEY` 把导航项映射到 `sidebar` 命名空间的文案键，渲染循环里 `entry.id === "collab"` 走 `openProject(null)`，其余走 `setMainView(entry.id)` | `desktop/src/components/AvatarSidebar.tsx`：`type SidebarView`、`NAV_ENTRY_DEFS`、`NAV_LABEL_KEY`、导航渲染循环 | 44；50-57；59-66；295-339 |
| 导航文案在 `sidebar` 命名空间 `nav` 块，中英两份文件各有一个 `nav` 对象 | `desktop/locales/zh/sidebar.json`、`desktop/locales/en/sidebar.json`：`"nav": { … }` | 2-11；2-11 |
| 现有侧边栏导航测试用 `renderToStaticMarkup` 断言导航文案（「项目协作」存在、「专家群聊」不存在） | `desktop/src/components/AvatarSidebar.test.tsx`：`shows project collaboration and hides the expert-group nav entry` | 47-57 |
| 桌面端调用 Studio 接口的统一封装：`studioFetch(path, { apiToken, headers, … })` 先等待 Studio 就绪、解析接口基址，并在 `apiToken` 非空时写入请求头 `x-agx-desktop-token` | `desktop/src/utils/studio-fetch.ts`：`studioFetch`、`resolveStudioApiBase`、`STUDIO_FETCH_TIMEOUT_MS` | 24-41；5-13；3 |
| 令牌来源：`App.tsx` 启动时把 `window.agenticxDesktop.getApiAuthToken()` 写入 store 的 `apiToken`；设置页接口模块用 `apiToken || await window.agenticxDesktop.getApiAuthToken()` 作为兜底 | `desktop/src/App.tsx`：`setApiToken(token)`；`desktop/src/store.ts`：`apiToken: string`；`desktop/src/components/settings/credentials/api.ts`：`authHeaders` | 662-664；680；18-23 |
| 现成接口模块范例（照抄其调用方式）：`studioFetch` + `authHeaders` + `readError`，`resp.ok` 为假时抛 `Error(detail)` | `desktop/src/components/settings/credentials/api.ts`：`listCredentials`、`upsertCredential`、`deleteCredential`、`readError` | 75-108；25-46 |
| 现成「列表 + 弹窗表单 + 删除确认 + 提示」范例：`CredentialsTab` 用 `Modal` 两次（编辑、删除确认）、`Toast`、`items === null` 表示加载中、`loadError` 触发重试按钮 | `desktop/src/components/settings/credentials/CredentialsTab.tsx`：`CredentialsTab` | 59-405 |
| 可复用基础组件：`MainViewShell`（落地视图滚动容器）、`Modal`、`Toast`、`Panel`、`Button`、`SettingsDropdown` | `desktop/src/components/ds/MainViewShell.tsx`、`Modal.tsx`、`Toast.tsx`、`Panel.tsx`、`Button.tsx`、`SettingsDropdown.tsx` | 10-16；18-40；26-74；20-64；15-23；48-225 |
| 落地视图范例：`MainViewShell` + `useTranslation("workspace")`，`workspace.json` 里以 `automation` 为顶层键存放该视图全部文案 | `desktop/src/components/automation/AutomationView.tsx`：`AutomationView`；`desktop/locales/zh/workspace.json`：`"automation": {` | 6-16；529 |
| 国际化：`i18n.ts` 注册命名空间 `common/settings/chat/sidebar/workspace/marketplace/projects`，界面文案一律走 `useTranslation`，不直接写中文 | `desktop/src/i18n/i18n.ts`：`ns: [...]` | 37 |
| 中英键对齐由 `message-parity.test.ts` 守护；该测试在当前 HEAD 上已经是红的：`projects` 命名空间里 zh 是单键 `memberCount`，en 是 `memberCount_one` / `memberCount_other`（与本规划无关，本规划不修、不把它放进完成判定） | `desktop/src/i18n/message-parity.test.ts`：`NAMESPACES`、`expect(mismatches).toEqual([])`；`desktop/locales/zh/projects.json`、`desktop/locales/en/projects.json` | 20-29；46；14；14-15 |
| 前端入口开关先例：布尔常量控制入口是否渲染 | `desktop/src/voice/focus-mode-ui.ts`：`VOICE_FOCUS_ENTRY_ENABLED` | 7 |
| 测试框架：vitest + `@testing-library/react`；没有独立的 vitest 配置文件，DOM 测试在文件首行写 `/** @vitest-environment jsdom */`；接口调用用 `vi.hoisted` + `vi.mock("../src/utils/studio-fetch")` 替换 `studioFetch`，用 `useAppStore.setState({ apiBase, apiToken })` 注入令牌 | `desktop/vite.config.mts`（无 `test` 段）；`desktop/package.json`：`"test": "vitest run src tests"`；`desktop/tests/credentials-tab.test.tsx`：文件首行、`studioFetchMock`、`okJson`、`beforeEach` | 4-19；12；1；8-14；18-26；41-66 |
| 测试文件位置：`desktop/tests/*.test.ts(x)` 与组件同目录的 `desktop/src/**/*.test.ts(x)` 两种并存，`npm test` 两者都跑 | `desktop/package.json`：`"test"` | 12 |
| 类型检查配置：渲染层 `tsconfig.json` 为 `noEmit` 且 `include: ["src"]`；`npm run build` 只对 `electron/` 跑 `tsc`，不检查 `src/` | `desktop/tsconfig.json`：`"include": ["src"]`；`desktop/package.json`：`"build"` | 14；15 |
| 整仓渲染层类型检查在当前 HEAD 上已经是红的：`npx tsc --noEmit -p tsconfig.json` 退出码为 2，共 107 条诊断（分布在 `src/voice/`、若干以 `.ts` 后缀导入的测试文件，以及 `src/App.tsx` 第 813、816、817、2416 行等），不能直接放进完成判定；起草时用 TypeScript API 以指定文件加 `src/global.d.ts` 为根文件做范围内检查，`AvatarSidebar.tsx` 与 `store.ts` 为 0 条诊断 | `desktop/src/App.tsx`：第 813、816、817 行的 `setGlobalSearchToastMessage` / `setGlobalSearchToastVariant` / `setGlobalSearchToastOpen` 未定义，第 2416 行的函数类型不匹配；`desktop/src/voice/*` | 813；816-817；2416 |
| 后端已落地（nat-01）：`/api/teams*` 全部路由、请求体字段、`actor` 解析（请求体优先于 query，缺省 `"local-owner"`）、错误码映射 | `agenticx/studio/team_routes.py`：`team_space_enabled`、`_resolve_actor`、`_team_http_error`、`list_teams` 至 `delete_team_member` | 32-34；37-44；47-64；75-258 |
| 后端已落地（nat-01）：工牌版本语义——`update_member` 带 `card` 一律追加新版本；`diff_card` 按 `prompt/tools/skills/brains` 顺序只输出不相等字段，`before` 为当前值、`after` 为目标版本值；`rollback_card` 追加新版本、不删历史；`is_mentor` 判断导师 | `agenticx/team/registry.py`：`_CARD_FIELD_ORDER`、`update_member`、`diff_card`、`rollback_card`、`is_mentor` | 30；534-598；600-623；625-667；681-685 |
| 后端已落地（nat-02）：带 `card` 的成员 `PATCH` 与 `card/rollback` 成功响应多一个顶层 `avatar_sync`，`status` 取值 `applied` / `skipped` / `disabled` / `avatar_not_found`；写入失败返回 500 `avatar_sync_failed` | `agenticx/team/avatar_sync.py`：`sync_member_card_to_avatar`、`publish_member_card`、`rollback_member_card` | 88-117；164；183 |
| 实测（起草时用 `AGX_TEAM_SPACE=0` 构造 Studio 应用）：未注册路由返回 `404` 且响应体为 `{"detail":"Not Found"}`，与团队数据不存在时的 `team_not_found` 可以区分 | `agenticx/studio/team_routes.py`：`team_space_enabled`（返回 False 时不注册路由） | 32-34 |

根因：后端的团队对象、工牌版本与接口都已具备，但桌面端没有调用它们的界面代码，也没有以团队为主键的入口；用户只能通过接口工具操作团队，无法在 Near Desktop 里建队、指定导师、预览差异、发布或回滚工牌。

## 3. In scope / Out of scope

### In scope

- 新增目录 `desktop/src/components/teams/`，包含接口模块 `api.ts`、纯函数模块 `card-utils.ts` 与 `permissions.ts`、入口开关 `team-space-flags.ts`、可用性探测 hook `use-team-space-availability.ts`、组件 `CardDiffTable.tsx` / `MemberCardPanel.tsx` / `TeamMembersPanel.tsx` / `TeamSpaceView.tsx`，以及同目录的测试文件（含范围内的类型检查测试 `typecheck.test.ts`）。
- 修改 `desktop/src/store.ts`：`MainView` 联合类型增加 `"teams"`。
- 修改 `desktop/src/components/AvatarSidebar.tsx`：增加「团队空间」导航项，接口缺失时置灰并给出原因，入口开关关闭时不渲染。
- 修改 `desktop/src/App.tsx`：`mainView === "teams"` 时渲染 `TeamSpaceView`。
- 修改四个文案文件 `desktop/locales/zh/workspace.json`、`desktop/locales/en/workspace.json`（新增顶层键 `teams`）、`desktop/locales/zh/sidebar.json`、`desktop/locales/en/sidebar.json`（新增 `nav.teams`、`nav.teamsUnavailable`）。

### Out of scope

- 不改 `agenticx/`、`enterprise/`、`desktop/electron/` 下的任何文件；不新增 `window.agenticxDesktop` 桥接方法（现有 `getApiBase`、`getApiAuthToken`、`waitForStudio` 已够用）。
- 不改既有群聊与专家面板：`desktop/src/components/ChatPane.tsx`、`AvatarSettingsPanel.tsx`、`AvatarSidebar.tsx` 中现有六个导航项的顺序与行为、`groups/ProjectsView.tsx`、`groups/GroupEditorInline.tsx`、`SettingsPanel.tsx`、`settings-tab.ts`。
- 不提供 `repo_bindings` 与 `cloud_env` 的编辑界面（详情区只读展示）；不提供团队 `scope` 的切换。
- 不提供「当前操作者」切换界面：操作者固定为 `"local-owner"`（见 D3）。
- 不做 TeamAssistant、Flow、产物空间、邀请与能力包、飞书绑定（属 `nat-04` 及之后的子规划）。
- 不修改既有测试文件；不修 `projects.memberCount` 造成的既有中英键不齐（见第 2 节）；不修整仓既有的类型错误（见第 2 节）；不新增 i18n 命名空间，不改 `desktop/src/i18n/`。
- 不新增第三方依赖，不改 `desktop/package.json`、`desktop/package-lock.json`。

## 4. 契约引用

- master plan `C-01 Team 对象`：
  - Team 字段：`id`、`scope`（`"local"` | `"tenant"`）、`name`、`description`、`norms`、`repo_bindings`（list，元素 `{path, kind}`）、`cloud_env`（对象，可为空）、`created_by`、`created_at`、`updated_at`。
  - 路由：`GET /api/teams` → `{teams: [...]}`；`POST /api/teams`（body `name`，可选 `description/norms/repo_bindings/cloud_env`）→ `{team: {...}}`；`GET /api/teams/{team_id}` → `{team: {...}, members: [...]}`；`PATCH /api/teams/{team_id}`（可改 `name/description/norms/repo_bindings/cloud_env`）→ `{team: {...}}`；`DELETE /api/teams/{team_id}` → `{ok: true}`。
  - 错误码：不存在 404 `detail="team_not_found"`；重名 409 `detail="team_name_conflict"`；非法字段 422。
  - 开关：`AGX_TEAM_SPACE` 默认开启；关闭时 `/api/teams*` 返回 404，旧群聊与专家行为不变。
- master plan `C-02 TeamMember 与导师制 / 工牌版本`：
  - 成员字段：`team_id`、`member_id`、`member_kind`（`"agent"` | `"human"`）、`avatar_id`（agent 必填）、`user_id`（human 必填）、`role_key`、`role_name`、`mentor_user_id`、`co_mentors`（list[str]）、`card_version`（int，从 1 起）、`card`（`{prompt, tools, skills, brains}`）、`card_history`（list，元素 `{version, card, updated_by, updated_at}`）。
  - 路由：`GET /api/teams/{team_id}/members` → `{members: [...]}`；`POST /api/teams/{team_id}/members`（`member_kind` + 对应 id，可选 `role_key/role_name/mentor_user_id/co_mentors/card`）→ `{member: {...}}`；`PATCH /api/teams/{team_id}/members/{member_id}`（改 `card` / 导师）→ `{member: {...}}`；`GET /api/teams/{team_id}/members/{member_id}/card/diff?version=N` → `{from_version, to_version, changes: [{field, before, after}]}`；`POST /api/teams/{team_id}/members/{member_id}/card/rollback`（body `version`）→ `{member: {...}}`；`DELETE /api/teams/{team_id}/members/{member_id}` → `{ok: true}`。
  - 错误码：团队不存在 404 `team_not_found`；成员不存在 404 `team_member_not_found`；版本不存在 404 `card_version_not_found`；无权限 403 `mentor_permission_denied`。
  - 权限语义：`mentor_user_id` 或 `co_mentors` 包含当前操作者可改该成员工牌；团队管理员（本地为团队创建者）可改成员与团队设置；普通成员只读。本地模式操作者由请求体或 query 的 `actor` 传入，缺省 `"local-owner"`。
- nat-02 落地的扩展：带 `card` 的成员 `PATCH` 与 `card/rollback` 成功响应为 `{member: {...}, avatar_sync: {status, avatar_id, card_version}}`，`status` 取值 `applied` | `skipped` | `disabled` | `avatar_not_found`；不带 `card` 的成员 `PATCH` 响应为 `{member: {...}}`；同步写入失败返回 500 `detail="avatar_sync_failed"`（此时成员文件已恢复，没有发布新版本）。
- nat-01 落地的 actor 规则：`actor = 请求体中的非空字符串 actor`，否则 `query 参数 actor`，否则 `"local-owner"`；`GET` 类接口不校验 actor。本规划所有带请求体的变更请求在请求体里带 `actor`，两个 `DELETE`（无请求体）在 query 里带 `actor`。
- master plan 验收门波 2（本子规划承担的部分）：桌面 `npm run build` / 相关 vitest 通过；团队空间可建队、指定导师、卡片 diff 预览与回滚。
- master plan 非目标（本规划遵守）：不替换数字专家与专家群聊；不新建权限体系，沿用 Studio API 边界。

### 设计决定

#### D1 入口位置：新增主视图与侧边栏导航项

- **选择**：`MainView` 增加 `"teams"`，`AvatarSidebar` 的 `NAV_ENTRY_DEFS` 在 `collab` 之后插入 `{ kind: "view", id: "teams", icon: Users }`（导航顺序变为：新建任务、数字专家、项目协作、团队空间、定时任务、Wiki、插件市场），`App.tsx` 在 `mainView === "teams"` 时渲染 `TeamSpaceView`。
- **理由**：主规划把团队定义为 Near Desktop 的一等对象（G1 指出缺「以团队为主键的对象与空间入口」），团队空间是工作区而不是设置项，因此与数字专家、项目协作、定时任务并列做落地视图；`MainView` 没有穷举映射，新增一个值不影响其它视图。
- **备选（放弃）**：做成设置页的一个 Tab（`SETTINGS_TAB_IDS`）。设置页是配置入口，团队空间需要列表 + 详情 + 多个弹窗，且主规划 G1 明确要求「空间入口」。

#### D2 接口调用方式：照 `credentials/api.ts`，错误带状态码

- 新模块 `desktop/src/components/teams/api.ts` 只通过 `studioFetch` 发请求，令牌读取方式与 `authHeaders` 一致（`apiToken` 为空时回落到 `window.agenticxDesktop.getApiAuthToken()`），请求头名 `x-agx-desktop-token`。
- 与凭据模块的唯一差别：`resp.ok` 为假时不抛普通 `Error`，而是抛 `TeamApiError`（带 `status` 与 `detail` 两个属性），因为界面必须按状态码与 `detail` 区分「接口缺失」「没有权限」「重名」「数据不存在」四种表现。
- 路径里的 `team_id`、`member_id` 一律经 `encodeURIComponent` 编码。

#### D3 操作者固定为 `"local-owner"`

- `api.ts` 导出常量 `TEAM_SPACE_ACTOR = "local-owner"`，与后端 `DEFAULT_ACTOR` 相同；所有变更请求都显式带上它。
- 界面用同一个常量在本地预判权限：`isAdmin(team)` 即 `team.created_by === TEAM_SPACE_ACTOR`；`isMentor(member)` 即 `member.mentor_user_id === TEAM_SPACE_ACTOR` 或 `member.co_mentors` 包含它。预判结果决定是否渲染编辑类按钮；接口返回 403 时再做一次兜底处理（见 D5）。
- 后果：团队创建者把某成员的导师改成别的操作者后，本机对该成员工牌变为只读，这与 C-02 的权限语义一致；界面在导师输入框下方写明这条规则。

#### D4 「改卡前 diff 预览」在客户端计算，「版本历史差异」用后端接口

- 后端 `card/diff?version=N` 只能比较「当前生效版本」与「一个已存在的历史版本」，草稿没有落盘，无法交给后端比较。因此发布前的差异预览由客户端纯函数 `diffCards(currentCard, draftCard)` 计算，字段顺序与输出形状与后端 `diff_card` 完全一致（`prompt`、`tools`、`skills`、`brains`，只输出不相等的字段，`before` 为当前值、`after` 为草稿值，列表按顺序逐项比较）。
- 版本历史里「查看差异」与「回滚前预览」调用后端 `card/diff?version=N`，结果原样交给同一个 `CardDiffTable` 渲染。
- 「发布新版本」按钮只在「已对当前草稿生成过预览，且预览里有至少一条差异」时可用；草稿一经修改，预览清空，按钮回到不可用。这样落实主规划风险表里的「工牌发布先 diff 预览再落新版本」，也避免误发布没有变化的版本。

#### D5 接口缺失（404）与只读态（403）的界面规则

| 情形 | 判定 | 界面表现 |
| --- | --- | --- |
| 团队接口未注册（`AGX_TEAM_SPACE` 关闭或 Studio 版本不含团队接口） | `TeamApiError.status === 404` 且 `detail` 不是 `team_not_found`、`team_member_not_found`、`card_version_not_found` 之一（实测此时响应体为 `{"detail":"Not Found"}`） | 侧边栏「团队空间」入口置灰（`aria-disabled="true"`、`title` 写明原因、点击无效）；`TeamSpaceView` 显示不可用说明（提到开关 `AGX_TEAM_SPACE`）与「重试」按钮，不显示团队列表与「新建团队」 |
| 团队数据不存在 | 404 且 `detail` 为 `team_not_found` | 详情区显示「该团队已不存在」与「返回团队列表」，同时刷新团队列表 |
| 成员不存在 | 404 且 `detail` 为 `team_member_not_found` | 从本地成员列表移除该成员并重新拉取团队详情 |
| 工牌版本不存在 | 404 且 `detail` 为 `card_version_not_found` | 历史差异区显示该错误文案，并重新拉取团队详情 |
| 当前操作者不是团队创建者 | 本地预判 `isAdmin` 为假，或变更请求返回 403 `mentor_permission_denied` | 不渲染「编辑团队」「删除团队」「添加成员」「导师与角色」「移除成员」；显示只读说明；若 403 来自弹窗内的提交，弹窗保持打开并显示无权限文案，本地数据不变，随后重新拉取团队详情 |
| 当前操作者不是该成员的导师 | 本地预判 `canEditCard` 为假，或工牌变更请求返回 403 `mentor_permission_denied` | 工牌输入框为禁用态，不渲染「预览改动」「发布新版本」「查看差异」「回滚到此版本」；显示只读说明；若 403 来自提交，显示无权限文案并重新拉取团队详情 |
| 重名 | 409 `detail="team_name_conflict"` | 团队表单弹窗保持打开，名称下方显示重名文案 |
| 字段非法 | 422 | 在触发该请求的弹窗或面板内显示后端返回的 `detail` 文本 |
| 同步到数字专家失败 | 500 `detail="avatar_sync_failed"` | 工牌面板显示「同步失败，本次没有发布新版本」，重新拉取团队详情 |

#### D6 入口开关

- 新增 `desktop/src/components/teams/team-space-flags.ts`，导出 `TEAM_SPACE_ENTRY_ENABLED = true`（写法与 `VOICE_FOCUS_ENTRY_ENABLED` 相同）。为 `false` 时：侧边栏不渲染「团队空间」导航项且不发起可用性探测，`App.tsx` 不渲染 `TeamSpaceView`。

#### D7 国际化

- 视图文案放在 `workspace` 命名空间的新顶层键 `teams` 下（与 `automation` 的做法一致）；导航文案放在 `sidebar` 命名空间的 `nav` 块（`nav.teams`、`nav.teamsUnavailable`）。
- 不新增命名空间，因此不改 `i18n.ts`。新增的测试 `team-space-i18n.test.ts` 只校验本规划新增的键（中英对齐、英文无中文、代码里引用的键都存在），不依赖已失败的 `message-parity.test.ts`。
- 不使用以 `_one`、`_other` 结尾的键名。

#### D8 角色工牌面板只对数字专家成员开放

- `MemberCardPanel` 只在 `member.member_kind === "agent"` 时渲染。真人成员的 `card` 不提供编辑界面（nat-02 对真人成员的同步结果固定为 `skipped`，工牌对真人成员没有运行时意义）。

## 5. 改动清单

### 5.1 新增 `desktop/src/components/teams/api.ts`

- 位置：新文件。
- 改之前：无此文件，桌面端没有任何调用 `/api/teams*` 的代码。
- 改之后：
  - 导出常量 `TEAM_SPACE_ACTOR = "local-owner"`。
  - 导出类型（字段名与 C-01 / C-02 原样一致）：`Team`、`RoleCard`（`{prompt: string; tools: string[]; skills: string[]; brains: string[]}`）、`CardHistoryEntry`（`{version: number; card: RoleCard; updated_by: string; updated_at: string}`）、`TeamMember`、`CardDiffChange`（`{field: "prompt" | "tools" | "skills" | "brains"; before: unknown; after: unknown}`）、`CardDiff`（`{from_version: number; to_version: number; changes: CardDiffChange[]}`）、`AvatarSync`（`{status: "applied" | "skipped" | "disabled" | "avatar_not_found"; avatar_id: string; card_version: number}`）、`TeamDetail`（`{team: Team; members: TeamMember[]}`）。
  - 导出错误类型 `class TeamApiError extends Error`，属性 `status: number`、`detail: string`，`name = "TeamApiError"`。
  - 导出判定函数：`isTeamApiError(x)`、`isTeamForbidden(x)`（`status === 403` 且 `detail === "mentor_permission_denied"`）、`isTeamRouteMissing(x)`（`TeamApiError` 且 `status === 404` 且 `detail` 不属于 `{"team_not_found", "team_member_not_found", "card_version_not_found"}`）、`isTeamNotFound(x)`（`detail === "team_not_found"`）、`isMemberNotFound(x)`（`detail === "team_member_not_found"`）、`isCardVersionNotFound(x)`（`detail === "card_version_not_found"`）、`isTeamNameConflict(x)`（`status === 409` 且 `detail === "team_name_conflict"`）。
  - 内部函数 `authHeaders(apiToken)` 与 `readErrorDetail(resp)`：前者与 `credentials/api.ts` 的 `authHeaders` 逐行相同；后者与它的 `readError` 相同，只是返回字符串 `detail`（字符串直接返回；数组则取每项的 `msg` 用「；」拼接；响应体不是 JSON 时返回 `resp.statusText || "HTTP <status>"`）。
  - 内部函数 `request<T>(apiToken, path, init)`：`studioFetch(path, { ...init, apiToken, headers: await authHeaders(apiToken) })`；`resp.ok` 为假时 `throw new TeamApiError(resp.status, await readErrorDetail(resp))`；否则返回 `(await resp.json()) as T`。
  - 导出接口函数（路径、方法、请求体严格如下）：

| 函数 | 方法与路径 | 请求体 | 返回 |
| --- | --- | --- | --- |
| `listTeams(apiToken)` | `GET /api/teams` | 无 | `Team[]`（取响应的 `teams`） |
| `createTeam(apiToken, body)` | `POST /api/teams` | `{...body, actor: TEAM_SPACE_ACTOR}` | `Team`（取响应的 `team`） |
| `getTeam(apiToken, teamId)` | `GET /api/teams/{teamId}` | 无 | `TeamDetail` |
| `updateTeam(apiToken, teamId, patch)` | `PATCH /api/teams/{teamId}` | `{...patch, actor: TEAM_SPACE_ACTOR}` | `Team` |
| `deleteTeam(apiToken, teamId)` | `DELETE /api/teams/{teamId}?actor=local-owner` | 无 | `void` |
| `createMember(apiToken, teamId, body)` | `POST /api/teams/{teamId}/members` | `{...body, actor: TEAM_SPACE_ACTOR}` | `TeamMember` |
| `updateMember(apiToken, teamId, memberId, patch)` | `PATCH /api/teams/{teamId}/members/{memberId}` | `{...patch, actor: TEAM_SPACE_ACTOR}` | `{member: TeamMember; avatar_sync?: AvatarSync}` |
| `diffMemberCard(apiToken, teamId, memberId, version)` | `GET /api/teams/{teamId}/members/{memberId}/card/diff?version={version}` | 无 | `CardDiff` |
| `rollbackMemberCard(apiToken, teamId, memberId, version)` | `POST /api/teams/{teamId}/members/{memberId}/card/rollback` | `{version, actor: TEAM_SPACE_ACTOR}` | `{member: TeamMember; avatar_sync: AvatarSync}` |
| `deleteMember(apiToken, teamId, memberId)` | `DELETE /api/teams/{teamId}/members/{memberId}?actor=local-owner` | 无 | `void` |

### 5.2 新增 `desktop/src/components/teams/card-utils.ts`

- 位置：新文件，纯函数，不依赖 React 与 store。
- 改之前：无此文件。
- 改之后，导出：
  - `CARD_FIELD_ORDER = ["prompt", "tools", "skills", "brains"] as const`。
  - `diffCards(current: RoleCard, target: RoleCard): CardDiffChange[]`：按 `CARD_FIELD_ORDER` 逐字段比较，`prompt` 比较字符串，三个列表按长度与逐项顺序比较；不相等时输出 `{field, before: current[field], after: target[field]}`。
  - `previewCardDiff(current: RoleCard, currentVersion: number, draft: RoleCard): CardDiff`：返回 `{from_version: currentVersion, to_version: currentVersion + 1, changes: diffCards(current, draft)}`。
  - `parseNameList(text: string): string[]`：按英文逗号、中文逗号、英文分号、中文分号、换行切分，逐项去首尾空白、丢弃空串、按首次出现顺序去重。
  - `formatNameList(list: string[]): string`：用 `", "` 连接。
  - `formatCardValue(value: unknown): string`：字符串原样返回；数组用 `", "` 连接；空数组返回空串（由组件替换为「（空）」）。
  - `formatTimestamp(iso: string, locale: string): string`：非法日期返回原串；否则用 `Intl.DateTimeFormat(locale === "en" ? "en-US" : "zh-CN", {year, month, day, hour, minute, hour12: false})`。

### 5.3 新增 `desktop/src/components/teams/permissions.ts`

- 位置：新文件，纯函数。
- 改之前：无此文件。
- 改之后，导出 `isAdmin(team, actor)`（`team.created_by === actor`）、`isMentor(member, actor)`（`member.mentor_user_id === actor` 或 `member.co_mentors.includes(actor)`）、`canEditCard(member, actor)`（`member.member_kind === "agent" && isMentor(member, actor)`）。

### 5.4 新增 `desktop/src/components/teams/team-space-flags.ts`

- 位置：新文件。
- 改之前：无此文件。
- 改之后：`export const TEAM_SPACE_ENTRY_ENABLED = true;`，文件头注释写明「团队空间入口开关：为 false 时不渲染侧边栏入口与团队空间视图，实现保留」。

### 5.5 新增 `desktop/src/components/teams/use-team-space-availability.ts`

- 位置：新文件。
- 改之前：无此文件。
- 改之后：导出 `type TeamSpaceAvailability = "unknown" | "available" | "unavailable"` 与 `useTeamSpaceAvailability(enabled: boolean): TeamSpaceAvailability`。
  - 从 store 读取 `apiToken`；`enabled` 为真时在挂载后与 `apiToken` 变化时调用一次 `listTeams(apiToken)`：成功置 `"available"`，任何异常置 `"unavailable"`；组件卸载或依赖变化时用 `cancelled` 标志丢弃过期结果。
  - `enabled` 为假时不发请求，返回 `"unknown"`。
  - 初值 `"unknown"`，此时入口按可用渲染（视图内部另有接口缺失的处理）。

### 5.6 新增 `desktop/src/components/teams/CardDiffTable.tsx`

- 位置：新文件，纯展示组件。
- 改之前：无此文件。
- 改之后：`export function CardDiffTable({ diff, beforeLabel, afterLabel }: { diff: CardDiff; beforeLabel: string; afterLabel: string })`。
  - 渲染一个三列表格：表头为空、`beforeLabel`、`afterLabel`；每个 `changes` 元素一行，第一列为 `t("teams.card.field.<field>")`，后两列为 `formatCardValue(before)` / `formatCardValue(after)`，空串替换为 `t("teams.card.emptyValue")`。
  - `changes` 为空时只显示一行提示，文案由调用方通过 `emptyText` 属性传入（属性加进同一个 props 类型）。

### 5.7 新增 `desktop/src/components/teams/MemberCardPanel.tsx`

- 位置：新文件。
- 改之前：无此文件。
- 改之后：`export function MemberCardPanel({ teamId, member, canEdit, onMemberUpdated, onError }: Props)`，其中 `Props` 为：
  - `teamId: string`；`member: TeamMember`（调用方保证 `member_kind === "agent"`）；`canEdit: boolean`；`onMemberUpdated: (member: TeamMember, avatarSync?: AvatarSync) => void`；`onError: (err: unknown) => void`。
  - 状态：`draft: RoleCard`、`preview: CardDiff | null`、`publishing: boolean`、`publishError: string`、`historyDiff: { version: number; diff: CardDiff | null; error: string } | null`、`rollbackTarget: number | null`、`rollbackDiff: CardDiff | null`、`rollbackError: string`、`rollingBack: boolean`。
  - `useEffect` 在 `[member.member_id, member.card_version]` 变化时把 `draft` 重置为 `member.card` 并清空 `preview`、`publishError`、`historyDiff`、`rollbackTarget`。
  - 编辑区：`prompt` 文本域、`tools` / `skills` / `brains` 三个单行输入（显示值为 `formatNameList(draft.<field>)`，输入时经 `parseNameList` 写回 `draft`）。`canEdit` 为假时全部 `disabled` 并显示 `teams.card.readOnly`。
  - 每次修改草稿都执行 `setPreview(null)`。
  - 「预览改动」按钮（仅 `canEdit`）：`setPreview(previewCardDiff(member.card, member.card_version, draft))`。
  - 「发布新版本」按钮（仅 `canEdit`）：`disabled` 当 `preview === null || preview.changes.length === 0 || publishing`；按钮下方在 `preview` 存在且无差异时显示 `teams.card.noChanges`，在没有预览时显示 `teams.card.publishHint`。
  - 发布：`updateMember(apiToken, teamId, member.member_id, { card: draft })`；成功后 `onMemberUpdated(response.member, response.avatar_sync)`；失败时 `isTeamForbidden(err)` 或 `err.detail === "avatar_sync_failed"` 则设置错误文案并调用 `onError(err)`，其余错误只显示 `err.detail`。
  - 版本历史：把 `member.card_history` 按版本号从新到旧排列，每行显示 `v<version>`、`updated_by`、`formatTimestamp(updated_at, i18n.language)`；`version === member.card_version` 的行显示 `teams.card.currentVersion` 且没有操作按钮；其余行在 `canEdit` 时显示「查看差异」与「回滚到此版本」。
  - 「查看差异」：`diffMemberCard(apiToken, teamId, member.member_id, version)`，结果存入 `historyDiff`，在该行下方渲染 `CardDiffTable`（列为「当前 v{from_version}」与「目标 v{to_version}」）。
  - 「回滚到此版本」：`setRollbackTarget(version)`，弹窗内先请求同一个 diff 接口并展示 `CardDiffTable`，「确认回滚」执行 `rollbackMemberCard(apiToken, teamId, member.member_id, version)`；成功后 `onMemberUpdated(response.member, response.avatar_sync)` 并关闭弹窗；失败处理与发布相同，另外 `isCardVersionNotFound(err)` 时显示 `teams.error.cardVersionNotFound` 并调用 `onError(err)`。

### 5.8 新增 `desktop/src/components/teams/TeamMembersPanel.tsx`

- 位置：新文件。
- 改之前：无此文件。
- 改之后：`export function TeamMembersPanel({ team, members, onChanged, onError, onNotice }: Props)`，`Props` 为：
  - `team: Team`；`members: TeamMember[]`；`onChanged: () => Promise<void>`（重新拉取团队详情）；`onError: (err: unknown) => void`；`onNotice: (notice: { kind: "ok" | "warn" | "error"; text: string }) => void`。
  - 内部读取 store 的 `apiToken` 与 `avatars`；`isAdmin(team, TEAM_SPACE_ACTOR)` 为假时不渲染任何编辑类按钮，并显示 `teams.readOnlyTeam`。
  - 成员行：角色名称（为空时显示 `teams.members.unnamed`）、类型（数字专家成员显示 store 里对应 `avatar_id` 的名称，找不到时显示 `avatar_id`；真人成员显示 `user_id`）、导师、共同导师、数字专家成员的 `v<card_version>`。
  - 每行按钮：「角色工牌」（仅数字专家成员；展开 / 收起该成员的 `MemberCardPanel`，同一时间只展开一个成员，`canEdit` 取 `canEditCard(member, TEAM_SPACE_ACTOR)`）；`isAdmin` 时另有「导师与角色」「移除成员」。
  - 「添加成员」弹窗（仅 `isAdmin`）：成员类型两个单选（`agent` / `human`）；`agent` 时用 `SettingsDropdown` 从 store 的 `avatars` 选择（选项值为 `id`，显示为 `name` 加 `role`），`human` 时填写 `user_id`；另有 `role_key`、`role_name`、`mentor_user_id`（初值 `TEAM_SPACE_ACTOR`）、`co_mentors`（逗号分隔文本）。`avatars` 为空且类型为 `agent` 时保存按钮禁用并显示 `teams.members.noAvatars`。
  - 保存新成员的请求体：`{ member_kind, avatar_id 或 user_id, role_key, role_name, mentor_user_id, co_mentors }`（不带 `card`）；成功后关闭弹窗、`onNotice({kind: "ok", text: t("teams.members.saved")})`、`await onChanged()`。
  - 「导师与角色」弹窗：修改 `role_key`、`role_name`、`mentor_user_id`、`co_mentors`，保存时 `updateMember(apiToken, team.id, member.member_id, { role_key, role_name, mentor_user_id, co_mentors })`。
  - 「移除成员」确认弹窗：`deleteMember(apiToken, team.id, member.member_id)`，成功后 `onNotice({kind: "ok", text: t("teams.members.removed")})`、`await onChanged()`。
  - 任何请求返回 403 时：弹窗保持打开并显示 `teams.error.forbidden`，随后调用 `onError(err)`；返回 `isMemberNotFound(err)` 时关闭弹窗并调用 `onError(err)`。

### 5.9 新增 `desktop/src/components/teams/TeamSpaceView.tsx`

- 位置：新文件。
- 改之前：无此文件。
- 改之后：`export function TeamSpaceView()`，外层为 `MainViewShell`。
  - 状态：`listStatus: "loading" | "ready" | "unavailable" | "error"`、`teams: Team[]`、`selectedTeamId: string | null`、`detail: TeamDetail | null`、`detailStatus: "idle" | "loading" | "ready" | "missing"`、`teamForm: { mode: "create" } | { mode: "edit"; team: Team } | null`、`pendingDeleteTeam: Team | null`、`notice: { kind: "ok" | "warn" | "error"; text: string } | null`。
  - 加载列表：`listTeams(apiToken)`；`isTeamRouteMissing(err)` 置 `"unavailable"`，其余异常置 `"error"`。
  - 布局：标题与说明、右上角「新建团队」（`listStatus === "ready"` 时显示）；`"unavailable"` 显示不可用说明与「重试」；`"error"` 显示 `teams.error.loadFailed` 与「重试」；`"ready"` 时左侧为团队列表（每项显示 `name`、`description`，点击后选中并加载详情），右侧为详情区；没有选中团队时显示 `teams.selectPrompt`。
  - 加载详情：`getTeam(apiToken, teamId)`；`isTeamNotFound(err)` 置 `"missing"`（显示 `teams.teamMissing` 与「返回团队列表」，并重新加载列表），其余异常显示错误文案与「重试」。
  - 详情区：团队名称、描述、团队规范；`repo_bindings` 非空时以「`path` · `kind`」逐行只读展示，`cloud_env` 非空时以 JSON 文本只读展示；`isAdmin(team, TEAM_SPACE_ACTOR)` 为真时显示「编辑团队」「删除团队」；下方渲染 `TeamMembersPanel`。
  - 新建 / 编辑团队弹窗：字段为名称（必填）、描述、团队规范；保存调用 `createTeam(apiToken, { name, description, norms })` 或 `updateTeam(apiToken, team.id, { name, description, norms })`。名称为空时保存按钮禁用。`isTeamNameConflict(err)` 显示 `teams.error.nameConflict`，其余错误显示 `err.detail`；成功后关闭弹窗并重新加载列表，新建成功后同时选中新建的团队。
  - 删除团队：确认弹窗调用 `deleteTeam(apiToken, team.id)`，成功后清空选中项并重新加载列表。
  - `notice` 非空时用 `Toast` 显示；`onNotice` 把 `avatar_sync` 的三种可达结果映射为文案（`applied` → `teams.card.syncApplied`，`avatar_not_found` → `teams.card.syncAvatarNotFound`，`disabled` → `teams.card.syncDisabled`；`skipped` 只出现在真人成员上，本规划不渲染真人的工牌面板）。
  - `onError` 的处理：显示 `teams.error.forbidden`（403）或对应错误文案，并重新拉取当前团队详情。

### 5.10 修改 `desktop/src/store.ts`

- 位置：类型 `MainView`。
- 锚点代码（改之前，`store.ts:196-203`）：

```ts
export type MainView =
  | "chat"
  | "avatars"
  | "groups"
  | "collab"
  | "automation"
  | "wiki"
  | "market";
```

- 改之前：联合类型里没有 `"teams"`。
- 改之后：

```ts
export type MainView =
  | "chat"
  | "avatars"
  | "groups"
  | "collab"
  | "teams"
  | "automation"
  | "wiki"
  | "market";
```

- 原因：团队空间是一个新的落地视图；`setMainView` 的现有逻辑对 `"teams"` 与其它落地视图一视同仁，不需要改动。

### 5.11 修改 `desktop/src/components/AvatarSidebar.tsx`

- 位置一：图标导入（第 4 行）。锚点代码（改之前）：`import { Blocks, BookOpen, Clock, FolderKanban, Sparkles, SquarePen } from "lucide-react";`
- 改之后：`import { Blocks, BookOpen, Clock, FolderKanban, Sparkles, SquarePen, Users } from "lucide-react";`
- 位置二：`NavEntry` 类型、`NAV_ENTRY_DEFS`、`NAV_LABEL_KEY`（`AvatarSidebar.tsx:46-66`）。锚点代码（改之前）：

```ts
type NavEntry =
  | { kind: "action"; id: "new-task"; label: string; icon: LucideIcon }
  | { kind: "view"; id: SidebarView; label: string; icon: LucideIcon };

const NAV_ENTRY_DEFS = [
  { kind: "action" as const, id: "new-task" as const, icon: SquarePen },
  { kind: "view" as const, id: "avatars" as const, icon: Sparkles },
  { kind: "view" as const, id: "collab" as const, icon: FolderKanban },
  { kind: "view" as const, id: "automation" as const, icon: Clock },
```

- 改之后：

```ts
type NavEntry =
  | { kind: "action"; id: "new-task"; label: string; icon: LucideIcon }
  | { kind: "view"; id: SidebarView; label: string; icon: LucideIcon; disabledReason?: string };

const NAV_ITEM_LOCKED = "cursor-default text-text-faint";

const NAV_ENTRY_DEFS = [
  { kind: "action" as const, id: "new-task" as const, icon: SquarePen },
  { kind: "view" as const, id: "avatars" as const, icon: Sparkles },
  { kind: "view" as const, id: "collab" as const, icon: FolderKanban },
  { kind: "view" as const, id: "teams" as const, icon: Users },
  { kind: "view" as const, id: "automation" as const, icon: Clock },
```

  并在 `NAV_LABEL_KEY` 的 `collab: "nav.collab",` 之后增加一行 `teams: "nav.teams",`。
- 位置三：组件内的 hook 调用与 `navEntries` 计算（`AvatarSidebar.tsx:71-81`）。锚点代码（改之前）：`const navEntries = useMemo<NavEntry[]>(`。
- 改之前：`navEntries` 直接映射 `NAV_ENTRY_DEFS`，视图项没有禁用状态。
- 改之后：在 `const { t: tCommon } = useTranslation("common");` 之后加入 `const teamSpaceAvailability = useTeamSpaceAvailability(TEAM_SPACE_ENTRY_ENABLED);`，并把映射改为：

```ts
  const navEntries = useMemo<NavEntry[]>(
    () =>
      NAV_ENTRY_DEFS.filter((entry) => entry.id !== "teams" || TEAM_SPACE_ENTRY_ENABLED).map((entry): NavEntry => {
        const label = t(NAV_LABEL_KEY[entry.id]);
        if (entry.kind === "action") {
          return { kind: "action", id: entry.id, icon: entry.icon, label };
        }
        const disabledReason =
          entry.id === "teams" && teamSpaceAvailability === "unavailable" ? t("nav.teamsUnavailable") : undefined;
        return { kind: "view", id: entry.id, icon: entry.icon, label, disabledReason };
      }),
    [t, teamSpaceAvailability],
  );
```

- 位置四：视图项按钮（`AvatarSidebar.tsx:316-337`）。锚点代码（改之前）：

```tsx
            const active = mainView === entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                className={`${NAV_ITEM_BASE} ${active ? NAV_ITEM_ACTIVE : NAV_ITEM_IDLE}`}
                aria-current={active ? "page" : undefined}
                onClick={() => {
                  if (entry.id === "collab") openProject(null);
                  else setMainView(entry.id);
                }}
```

- 改之后：

```tsx
            const active = mainView === entry.id;
            const disabledReason = entry.disabledReason;
            return (
              <button
                key={entry.id}
                type="button"
                className={`${NAV_ITEM_BASE} ${disabledReason ? NAV_ITEM_LOCKED : active ? NAV_ITEM_ACTIVE : NAV_ITEM_IDLE}`}
                aria-current={active ? "page" : undefined}
                aria-disabled={disabledReason ? true : undefined}
                title={disabledReason}
                onClick={() => {
                  if (disabledReason) return;
                  if (entry.id === "collab") openProject(null);
                  else setMainView(entry.id);
                }}
```

- 同时在文件顶部增加两行导入：`import { TEAM_SPACE_ENTRY_ENABLED } from "./teams/team-space-flags";` 与 `import { useTeamSpaceAvailability } from "./teams/use-team-space-availability";`。
- 原因：新增入口；接口缺失时置灰并用 `title` 说明原因（`title` 是现有导航与任务列表提示锁定项的既有做法）；入口开关关闭时整项不渲染。其它六个导航项的渲染与点击行为不变。

### 5.12 修改 `desktop/src/App.tsx`

- 位置一：落地视图导入（`App.tsx:22`）。锚点代码（改之前）：`import { AutomationView } from "./components/automation/AutomationView";`
- 改之后：在其后增加 `import { TeamSpaceView } from "./components/teams/TeamSpaceView";` 与 `import { TEAM_SPACE_ENTRY_ENABLED } from "./components/teams/team-space-flags";`。
- 位置二：视图条件渲染（`App.tsx:2818-2819`）。锚点代码（改之前）：

```tsx
                        {mainView === "collab" ? <ProjectCollabView /> : null}
                        {mainView === "automation" ? <AutomationView /> : null}
```

- 改之后：

```tsx
                        {mainView === "collab" ? <ProjectCollabView /> : null}
                        {mainView === "teams" && TEAM_SPACE_ENTRY_ENABLED ? <TeamSpaceView /> : null}
                        {mainView === "automation" ? <AutomationView /> : null}
```

- 原因：与其它落地视图相同的挂载方式；`PaneManager` 仍按现有方式保持挂载。

### 5.13 修改四个文案文件

- 位置：`desktop/locales/zh/sidebar.json` 与 `desktop/locales/en/sidebar.json` 的 `"nav"` 块（第 2-11 行），在 `"collab"` 行之后各增加两行：

| 键 | zh | en |
| --- | --- | --- |
| `nav.teams` | 团队空间 | Teams |
| `nav.teamsUnavailable` | 团队空间不可用：Studio 没有提供团队接口（团队空间开关 AGX_TEAM_SPACE 已关闭，或当前 Studio 版本不包含团队接口）。 | Teams is unavailable: Studio does not expose the team API (the AGX_TEAM_SPACE switch is off, or this Studio build has no team API). |

- 位置：`desktop/locales/zh/workspace.json` 与 `desktop/locales/en/workspace.json`，在顶层 `"automation"` 对象之前各增加一个顶层键 `"teams"`，两份文件的键集合必须完全一致：

| 键 | zh | en |
| --- | --- | --- |
| `teams.title` | 团队空间 | Teams |
| `teams.subtitle` | 以团队为单位管理成员、导师与角色工牌；修改工牌先预览差异，再发布新版本。 | Manage members, mentors and role cards per team; preview the diff before publishing a new card version. |
| `teams.unavailable` | 团队接口不可用：Studio 没有提供团队接口（团队空间开关 AGX_TEAM_SPACE 已关闭，或当前 Studio 版本不包含团队接口）。群聊与数字专家不受影响。 | Teams is unavailable: Studio does not expose the team API (the AGX_TEAM_SPACE switch is off, or this Studio build has no team API). Chats and experts are not affected. |
| `teams.loading` | 正在加载团队… | Loading teams… |
| `teams.listTitle` | 团队列表 | Teams |
| `teams.empty` | 还没有团队。新建一个团队，再把数字专家或真人加进来。 | No teams yet. Create a team, then add experts or people to it. |
| `teams.selectPrompt` | 在左侧选择一个团队，或新建团队。 | Select a team on the left, or create one. |
| `teams.newTeam` | 新建团队 | New team |
| `teams.editTeam` | 编辑团队 | Edit team |
| `teams.deleteTeam` | 删除团队 | Delete team |
| `teams.deleteBody` | 删除团队「{{name}}」后，其成员与角色工牌历史会一并删除，无法恢复。 | Deleting “{{name}}” also deletes its members and role card history. This cannot be undone. |
| `teams.teamMissing` | 该团队已不存在。 | This team no longer exists. |
| `teams.backToList` | 返回团队列表 | Back to team list |
| `teams.readOnlyTeam` | 当前操作者不是团队创建者，团队设置与成员为只读。 | The current operator is not the team creator; team settings and members are read-only. |
| `teams.repoBindings` | 关联仓库 | Repositories |
| `teams.cloudEnv` | 云环境 | Cloud environment |
| `teams.form.name` | 名称 | Name |
| `teams.form.namePlaceholder` | 例如：产品研发组 | e.g. Product R&D |
| `teams.form.description` | 描述 | Description |
| `teams.form.norms` | 团队规范 | Team norms |
| `teams.error.nameRequired` | 请输入团队名称 | Enter a team name |
| `teams.error.nameConflict` | 团队名称已存在，请换一个名称。 | That team name already exists. Choose another. |
| `teams.error.forbidden` | 当前操作者没有权限执行此操作（需要团队创建者或导师身份）。 | The current operator is not allowed to do this (team creator or mentor role required). |
| `teams.error.loadFailed` | 团队数据加载失败 | Failed to load team data |
| `teams.error.deleteFailed` | 删除失败 | Delete failed |
| `teams.error.cardVersionNotFound` | 该工牌版本不存在。 | This card version does not exist. |
| `teams.members.title` | 成员 | Members |
| `teams.members.add` | 添加成员 | Add member |
| `teams.members.empty` | 还没有成员。 | No members yet. |
| `teams.members.kind` | 成员类型 | Member type |
| `teams.members.kindAgent` | 数字专家成员 | Expert member |
| `teams.members.kindHuman` | 真人成员 | Human member |
| `teams.members.avatar` | 数字专家 | Expert |
| `teams.members.user` | 用户标识 | User ID |
| `teams.members.roleKey` | 角色标识 | Role key |
| `teams.members.roleName` | 角色名称 | Role name |
| `teams.members.mentor` | 导师 | Mentor |
| `teams.members.coMentors` | 共同导师 | Co-mentors |
| `teams.members.mentorHint` | 导师或共同导师可以修改该成员的角色工牌；多个共同导师用逗号分隔。 | The mentor or any co-mentor can edit this member's role card; separate co-mentors with commas. |
| `teams.members.editRole` | 导师与角色 | Mentor & role |
| `teams.members.remove` | 移除成员 | Remove member |
| `teams.members.removeTitle` | 移除成员 | Remove member |
| `teams.members.removeBody` | 从团队移除「{{name}}」？该成员的角色工牌历史会一并删除，无法恢复。 | Remove “{{name}}” from the team? Its role card history is deleted as well and cannot be recovered. |
| `teams.members.unnamed` | 未命名成员 | Unnamed member |
| `teams.members.cardButton` | 角色工牌 | Role card |
| `teams.members.noAvatars` | 还没有可选的数字专家，请先在「数字专家」中创建。 | No experts to choose from. Create one under Experts first. |
| `teams.members.saved` | 成员已保存 | Member saved |
| `teams.members.removed` | 成员已移除 | Member removed |
| `teams.card.title` | 角色工牌 | Role card |
| `teams.card.currentVersion` | 当前版本 | Current |
| `teams.card.readOnly` | 当前操作者不是该成员的导师，角色工牌为只读。 | The current operator is not this member's mentor; the role card is read-only. |
| `teams.card.prompt` | 提示词 | Prompt |
| `teams.card.tools` | 工具 | Tools |
| `teams.card.skills` | 技能 | Skills |
| `teams.card.brains` | 知识库 | Brains |
| `teams.card.listHint` | 多个名称用逗号分隔。 | Separate names with commas. |
| `teams.card.preview` | 预览改动 | Preview changes |
| `teams.card.publish` | 发布新版本 | Publish new version |
| `teams.card.publishing` | 正在发布… | Publishing… |
| `teams.card.previewTitle` | 发布前差异 | Changes before publishing |
| `teams.card.noChanges` | 内容没有变化，不会产生新版本。 | Nothing changed; no new version would be created. |
| `teams.card.publishHint` | 先预览改动，确认有差异后才能发布新版本。 | Preview the changes first; publishing unlocks once there is a difference. |
| `teams.card.historyTitle` | 版本历史 | Version history |
| `teams.card.viewDiff` | 查看差异 | View diff |
| `teams.card.rollbackTo` | 回滚到此版本 | Roll back to this version |
| `teams.card.rollbackTitle` | 回滚角色工牌 | Roll back role card |
| `teams.card.rollbackBody` | 把工牌回滚到 v{{version}}：会追加一个新版本（内容等于 v{{version}}），历史版本全部保留。 | Roll the card back to v{{version}}: a new version is appended (same content as v{{version}}) and all history is kept. |
| `teams.card.rollbackConfirm` | 确认回滚 | Confirm rollback |
| `teams.card.rollingBack` | 正在回滚… | Rolling back… |
| `teams.card.diffFrom` | 当前 v{{from}} | Current v{{from}} |
| `teams.card.publishTo` | 发布后 v{{to}} | After publishing v{{to}} |
| `teams.card.targetTo` | 目标 v{{to}} | Target v{{to}} |
| `teams.card.emptyValue` | （空） | (empty) |
| `teams.card.syncApplied` | 工牌已保存为新版本，并已同步到对应数字专家。 | The card was saved as a new version and synced to its expert. |
| `teams.card.syncAvatarNotFound` | 工牌已保存为新版本，但没有找到对应的数字专家，未同步。 | The card was saved as a new version, but its expert was not found; nothing was synced. |
| `teams.card.syncDisabled` | 工牌已保存为新版本；同步到数字专家的开关已关闭，未同步。 | The card was saved as a new version; syncing to experts is switched off, so nothing was synced. |
| `teams.card.syncFailed` | 同步到数字专家失败，本次没有发布新版本。 | Syncing to the expert failed; no new version was published. |
| `teams.card.field.prompt` | 提示词 | Prompt |
| `teams.card.field.tools` | 工具 | Tools |
| `teams.card.field.skills` | 技能 | Skills |
| `teams.card.field.brains` | 知识库 | Brains |

### 5.14 新增测试文件

- `desktop/src/components/teams/api.test.ts`：用 `vi.hoisted` + `vi.mock("../../utils/studio-fetch")` 替换 `studioFetch`，逐个断言 `5.1` 表中的方法、路径、请求体与返回值解析，以及 `TeamApiError` 的构造和各判定函数。
- `desktop/src/components/teams/card-utils.test.ts`、`desktop/src/components/teams/permissions.test.ts`：纯函数测试，默认 node 环境，不需要 jsdom。
- `desktop/src/components/teams/team-space-i18n.test.ts`：读取四个文案文件，校验本规划新增键的中英对齐、英文无中文，以及 `desktop/src/components/teams/*.tsx` 中 `t("teams.…")` 引用的键都存在。
- `desktop/src/components/teams/typecheck.test.ts`：node 环境；用 `createRequire(import.meta.url)` 引入已在 devDependencies 里的 `typescript`，`ts.readConfigFile` 读取 `desktop/tsconfig.json` 并 `ts.parseJsonConfigFileContent` 得到编译选项与 `fileNames`；以「`desktop/src/components/teams/` 下全部 `.ts` / `.tsx` 文件 + `desktop/src/components/AvatarSidebar.tsx` + `desktop/src/store.ts` + `fileNames` 中全部 `.d.ts` 文件」为 `rootNames` 调用 `ts.createProgram`，把 `ts.getPreEmitDiagnostics(program)` 过滤到上述 `.ts` / `.tsx` 根文件（不含 `.d.ts`），断言结果为空数组，并输出每条诊断的「相对路径(行,列): TS<编号> <消息>」；`it` 的超时设为 `180_000` 毫秒（起草时实测整程序约 13 秒）。`App.tsx` 因基线上已有 4 条既有错误不纳入这个检查，它的改动由 AC-1.5 的源码断言覆盖。
- `desktop/src/components/teams/team-space-sidebar-entry.test.tsx`：jsdom；用 `vi.mock("./api")` 替换 `listTeams`，像 `AvatarSidebar.test.tsx` 那样替换 `SidebarSessionHistory`、`SidebarAccountBar`、`AvatarSettingsPanel`、`TopbarLeftControls`、`SidebarCreateButton`、`usePaneNavigation`，用 `Object.defineProperty(window, "agenticxDesktop", { configurable: true, value: { listAvatars: async () => ({ ok: true, avatars: [] }), listGroups: async () => ({ ok: true, groups: [] }) } })` 提供侧边栏挂载时要调用的两个桥接方法，用 `@testing-library/react` 的 `render` 让副作用执行。
- `desktop/src/components/teams/team-space-view.test.tsx`、`desktop/src/components/teams/member-card-panel.test.tsx`：jsdom；写法照 `desktop/tests/credentials-tab.test.tsx`（文件首行环境注释、`vi.hoisted` + `vi.mock` 替换 `studioFetch`、`okJson` 与错误响应工厂、`beforeEach` 里 `await i18n.changeLanguage("zh")` 与 `useAppStore.setState({ apiBase: "http://studio.test", apiToken: "tok" })`、`afterEach(() => cleanup())`）。
- 公共构造数据（两个组件测试文件各自在文件内定义，字段名与 C-01 / C-02 一致）：
  - `teamA`：`{ id: "t1", scope: "local", name: "研发组", description: "负责交付", norms: "先写测试", repo_bindings: [], cloud_env: {}, created_by: "local-owner", created_at: "2026-12-18T08:00:00+00:00", updated_at: "2026-12-18T08:00:00+00:00" }`。
  - `memberA`：`{ team_id: "t1", member_id: "m1", member_kind: "agent", avatar_id: "av-1", user_id: "", role_key: "dev", role_name: "开发", mentor_user_id: "local-owner", co_mentors: [], card_version: 2, card: { prompt: "v2", tools: ["a"], skills: [], brains: [] }, card_history: [{ version: 1, card: { prompt: "v1", tools: [], skills: [], brains: [] }, updated_by: "local-owner", updated_at: "2026-12-18T08:00:00+00:00" }, { version: 2, card: { prompt: "v2", tools: ["a"], skills: [], brains: [] }, updated_by: "local-owner", updated_at: "2026-12-18T09:00:00+00:00" }] }`。
  - `avatarA`：`{ id: "av-1", name: "研发一号", role: "工程师", avatarUrl: "", pinned: false, createdBy: "manual" }`。

## 6. FR / NFR / AC

下文测试函数名均为 `it("<名称>")` 中的名称，测试文件路径写在反引号里。

- **FR-1**：WHEN 用户打开 Near Desktop，THEN 侧边栏在「项目协作」之后出现「团队空间」入口，点击后 `mainView` 变为 `"teams"` 并显示团队空间视图；WHEN `GET /api/teams` 返回接口缺失（404 且 `detail` 为 `Not Found`）或请求异常，THEN 入口置灰、`title` 写明原因、点击无效；WHEN `TEAM_SPACE_ENTRY_ENABLED` 为 `false`，THEN 入口不渲染且不发起探测；其它导航项保持不变。
  - AC-1.1：`desktop/src/components/teams/team-space-sidebar-entry.test.tsx` 的 `sidebarShowsTeamsEntryWhenTeamApiIsAvailable`。构造数据：`listTeams` 解析为 `[]`。断言：`await screen.findByRole("button", { name: "团队空间" })` 存在且 `getAttribute("aria-disabled")` 为 `null`；点击后 `useAppStore.getState().mainView === "teams"`；按钮「数字专家」「项目协作」「定时任务」「Wiki」「插件市场」都存在，「专家群聊」不存在。
  - AC-1.2：同文件的 `sidebarGreysOutTeamsEntryWhenTeamApiIsMissing`。构造数据：`listTeams` 拒绝并抛出 `new TeamApiError(404, "Not Found")`。断言：`await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("true"))`；`button.getAttribute("title")` 等于 `团队空间不可用：Studio 没有提供团队接口（团队空间开关 AGX_TEAM_SPACE 已关闭，或当前 Studio 版本不包含团队接口）。`；点击后 `useAppStore.getState().mainView` 仍为 `"chat"`。
  - AC-1.3：同文件的 `sidebarHidesTeamsEntryWhenEntryFlagIsOff`。构造数据：`vi.mock("./team-space-flags", () => ({ TEAM_SPACE_ENTRY_ENABLED: false }))`，`listTeams` 为 `vi.fn()`。断言：`screen.queryByRole("button", { name: "团队空间" })` 为 `null`；`listTeams` 的调用次数为 0。
  - AC-1.4：同文件的 `wiresTeamsMainViewIntoStoreAndApp`。构造数据：用 `readFileSync(new URL("../../store.ts", import.meta.url), "utf8")` 与 `readFileSync(new URL("../../App.tsx", import.meta.url), "utf8")` 读取源码。断言：`store.ts` 源码包含 `  | "teams"`，且出现在 `  | "collab"` 之后、`  | "automation"` 之前；`App.tsx` 源码包含 `import { TeamSpaceView } from "./components/teams/TeamSpaceView";`、`import { TEAM_SPACE_ENTRY_ENABLED } from "./components/teams/team-space-flags";` 与 `{mainView === "teams" && TEAM_SPACE_ENTRY_ENABLED ? <TeamSpaceView /> : null}`；`App.tsx` 中 `{mainView === "automation" ? <AutomationView /> : null}` 仍然存在。
  - AC-1.5：`desktop/src/components/teams/api.test.ts` 的 `teamApiSendsTokenAndActorOnEveryMutation`。构造数据：`studioFetchMock` 对所有请求返回 `okJson(响应体)`（响应体按函数分别为 `{ teams: [teamA] }`、`{ team: teamA }`、`{ team: teamA, members: [memberA] }`、`{ ok: true }`、`{ member: memberA }`、`{ member: memberA, avatar_sync: { status: "applied", avatar_id: "av-1", card_version: 3 } }`、`{ from_version: 2, to_version: 1, changes: [] }`）。依次调用 `5.1` 表中的十个函数（令牌传 `"tok"`，`teamId` 传 `"t1"`，`memberId` 传 `"m1"`，`version` 传 `1`，`createTeam` 的 body 传 `{ name: "研发组", description: "负责交付", norms: "先写测试" }`，`updateTeam` 的 patch 传 `{ name: "研发组" }`，`createMember` 的 body 传 `{ member_kind: "agent", avatar_id: "av-1" }`，`updateMember` 的 patch 传 `{ card: memberA.card }`）。断言：`studioFetchMock.mock.calls` 的路径与方法依次为 `("/api/teams", GET)`、`("/api/teams", POST)`、`("/api/teams/t1", GET)`、`("/api/teams/t1", PATCH)`、`("/api/teams/t1?actor=local-owner", DELETE)`、`("/api/teams/t1/members", POST)`、`("/api/teams/t1/members/m1", PATCH)`、`("/api/teams/t1/members/m1/card/diff?version=1", GET)`、`("/api/teams/t1/members/m1/card/rollback", POST)`、`("/api/teams/t1/members/m1?actor=local-owner", DELETE)`；每次调用的第二个参数都含 `apiToken: "tok"` 且 `headers["x-agx-desktop-token"] === "tok"`；四个带请求体的调用的 `JSON.parse(init.body)` 分别等于 `{ name: "研发组", description: "负责交付", norms: "先写测试", actor: "local-owner" }`、`{ name: "研发组", actor: "local-owner" }`、`{ member_kind: "agent", avatar_id: "av-1", actor: "local-owner" }`、`{ card: memberA.card, actor: "local-owner" }`；回滚请求体等于 `{ version: 1, actor: "local-owner" }`；返回值分别为团队数组、`teamA`、`{ team: teamA, members: [memberA] }`、`teamA`、`undefined`、`memberA`、`{ member: memberA, avatar_sync: { status: "applied", avatar_id: "av-1", card_version: 3 } }`、`{ from_version: 2, to_version: 1, changes: [] }`、同前一个带 `avatar_sync` 的对象、`undefined`。

- **FR-2**：WHEN 用户在团队空间里新建、编辑、删除团队，THEN 界面分别调用 `POST /api/teams`、`PATCH /api/teams/{team_id}`、`DELETE /api/teams/{team_id}`，请求字段为 `name`、`description`、`norms`；WHEN 团队列表为空 THEN 显示空状态；WHEN 重名 THEN 弹窗保持打开并显示重名提示；WHEN 当前操作者不是团队创建者 THEN 不显示「编辑团队」「删除团队」。
  - AC-2.1：`desktop/src/components/teams/team-space-view.test.tsx` 的 `listsTeamsAndOpensTeamDetail`。构造数据：`GET /api/teams` 返回 `{ teams: [{ ...teamA, created_by: "alice" }] }`；`GET /api/teams/t1` 返回 `{ team: { ...teamA, created_by: "alice" }, members: [memberA] }`。操作：等待 `await screen.findByText("研发组")` 后点击该文本所在的列表项。断言：出现文本「负责交付」「先写测试」「开发」「当前操作者不是团队创建者，团队设置与成员为只读。」；`screen.queryByRole("button", { name: "编辑团队" })` 与 `queryByRole("button", { name: "删除团队" })`、`queryByRole("button", { name: "添加成员" })` 均为 `null`。
  - AC-2.2：同文件的 `createsTeamWithPostAndSelectsIt`。构造数据：`GET /api/teams` 第一次返回 `{ teams: [] }`，第二次返回 `{ teams: [teamB] }`（`teamB` 即 `{ ...teamA, id: "t2", name: "质量保障组" }`）；`POST /api/teams` 返回 `{ team: teamB }`；`GET /api/teams/t2` 返回 `{ team: teamB, members: [] }`。操作：在空状态页点击「新建团队」，在「名称」输入 `质量保障组`、「描述」输入 `保障质量`、「团队规范」输入 `先评审`，点击「保存」。断言：出现请求 `("/api/teams", POST)` 且请求体等于 `{ name: "质量保障组", description: "保障质量", norms: "先评审", actor: "local-owner" }`；`GET /api/teams` 共被请求 2 次；随后出现请求 `("/api/teams/t2", GET)`；标题为「新建团队」的弹窗消失；界面出现 `质量保障组` 与 `成员`。
  - AC-2.3：同文件的 `keepsCreateDialogOpenOnNameConflict`。构造数据：`POST /api/teams` 返回 409、响应体 `{ detail: "team_name_conflict" }`。操作：新建团队填入名称后点击「保存」。断言：界面出现 `团队名称已存在，请换一个名称。`；`screen.getByRole("heading", { name: "新建团队" })` 仍存在；`GET /api/teams` 只被请求 1 次（列表未刷新）。
  - AC-2.4：同文件的 `editsTeamWithPatchAndDeletesWithConfirm`。构造数据：`GET /api/teams` 返回 `{ teams: [teamA] }`；`GET /api/teams/t1` 返回 `{ team: teamA, members: [] }`；`PATCH /api/teams/t1` 返回 `{ team: { ...teamA, description: "新描述" } }`；`DELETE /api/teams/t1` 返回 `{ ok: true }`，删除后的列表请求返回 `{ teams: [] }`。操作：选中「研发组」，点击「编辑团队」，把「描述」改为 `新描述` 后点击「保存」；再点击「删除团队」，在确认弹窗中点击「删除」。断言：出现请求 `("/api/teams/t1", PATCH)` 且请求体等于 `{ name: "研发组", description: "新描述", norms: "先写测试", actor: "local-owner" }`；出现请求 `("/api/teams/t1?actor=local-owner", DELETE)`；删除后界面出现 `还没有团队。新建一个团队，再把数字专家或真人加进来。`。
  - AC-2.5：同文件的 `disablesSaveWhenTeamNameIsBlank`。操作：点击「新建团队」后不填名称直接查看「保存」按钮。断言：`save.disabled === true`；填入名称 `   `（全为空白）后仍为 `true`；填入 `研发组` 后为 `false`。

- **FR-3**：WHEN 团队创建者添加成员，THEN 界面调用 `POST /api/teams/{team_id}/members`，`member_kind` 为 `agent` 时带 `avatar_id`、为 `human` 时带 `user_id`，并可同时指定 `role_key`、`role_name`、`mentor_user_id`、`co_mentors`；WHEN 修改导师或角色 THEN 调用 `PATCH /api/teams/{team_id}/members/{member_id}`；WHEN 移除成员 THEN 调用 `DELETE /api/teams/{team_id}/members/{member_id}`；WHEN 没有可选数字专家 THEN 保存按钮禁用并说明原因。
  - AC-3.1：`desktop/src/components/teams/team-space-view.test.tsx` 的 `addsAgentMemberWithMentorAndCoMentors`。构造数据：store 设 `avatars: [avatarA]`；`GET /api/teams` 返回 `{ teams: [teamA] }`；`GET /api/teams/t1` 返回 `{ team: teamA, members: [] }`；`POST /api/teams/t1/members` 返回 `{ member: { ...memberA, member_id: "m2", card_version: 1 } }`。操作：选中「研发组」，点击「添加成员」，选择「数字专家成员」，在下拉框里选择「研发一号 · 工程师」，「角色标识」输入 `dev`、「角色名称」输入 `开发`、导师保持默认值、「共同导师」输入 `alice, bob，alice`，点击「保存」。断言：出现请求 `("/api/teams/t1/members", POST)` 且请求体等于 `{ member_kind: "agent", avatar_id: "av-1", role_key: "dev", role_name: "开发", mentor_user_id: "local-owner", co_mentors: ["alice", "bob"], actor: "local-owner" }`（不含 `card` 键，也不含 `user_id` 键）；界面出现 `成员已保存`。
  - AC-3.2：同文件的 `addsHumanMemberWithUserId`。操作：在「添加成员」弹窗选择「真人成员」，「用户标识」输入 `u-1`，「角色名称」输入 `评审`，点击「保存」。断言：请求体等于 `{ member_kind: "human", user_id: "u-1", role_key: "", role_name: "评审", mentor_user_id: "local-owner", co_mentors: [], actor: "local-owner" }`，不含 `avatar_id` 键。
  - AC-3.3：同文件的 `editsMentorAndRoleWithMemberPatch`。构造数据：`GET /api/teams/t1` 返回 `{ team: teamA, members: [memberA] }`；`PATCH /api/teams/t1/members/m1` 返回 `{ member: { ...memberA, mentor_user_id: "erin", co_mentors: ["carol"] } }`，之后重新拉取详情返回的成员 `mentor_user_id` 为 `erin`。操作：选中「研发组」，在成员「开发」所在行点击「导师与角色」，把「导师」改为 `erin`、「共同导师」改为 `carol`，点击「保存」。断言：出现请求 `("/api/teams/t1/members/m1", PATCH)` 且请求体等于 `{ role_key: "dev", role_name: "开发", mentor_user_id: "erin", co_mentors: ["carol"], actor: "local-owner" }`；弹窗关闭后点击该行的「角色工牌」，界面出现 `当前操作者不是该成员的导师，角色工牌为只读。`。
  - AC-3.4：同文件的 `removesMemberWithConfirm`。构造数据：`DELETE /api/teams/t1/members/m1` 返回 `{ ok: true }`，之后的详情请求返回 `members: []`。操作：在成员「开发」所在行点击「移除成员」，在确认弹窗中点击「移除」。断言：出现请求 `("/api/teams/t1/members/m1?actor=local-owner", DELETE)`；界面出现 `成员已移除` 与 `还没有成员。`。
  - AC-3.5：同文件的 `disablesAgentMemberSaveWhenNoAvatarsExist`。构造数据：store 设 `avatars: []`。操作：打开「添加成员」并选择「数字专家成员」。断言：界面出现 `还没有可选的数字专家，请先在「数字专家」中创建。`；「保存」按钮 `disabled === true`；不产生任何 `POST` 请求。

- **FR-4**：WHEN 有导师权限的用户修改数字专家成员的角色工牌并点击「预览改动」，THEN 界面按后端 `diff_card` 的形状显示当前值与草稿值的差异，此时不发出任何请求；WHEN 点击「发布新版本」，THEN 调用 `PATCH /api/teams/{team_id}/members/{member_id}`（请求体只含 `card` 与 `actor`），成功后显示新版本号与 `avatar_sync` 的结果；WHEN 没有预览或预览没有差异，THEN 「发布新版本」不可用。
  - AC-4.1：`desktop/src/components/teams/member-card-panel.test.tsx` 的 `previewsDraftDiffWithoutSendingRequests`。构造数据：渲染 `<MemberCardPanel teamId="t1" member={memberA} canEdit={true} onMemberUpdated={onMemberUpdated} onError={onError} />`（`onMemberUpdated`、`onError` 为 `vi.fn()`）。操作：把「提示词」改为 `v3`、「工具」输入框改为 `a, b`，点击「预览改动」。断言：`studioFetchMock` 调用次数为 0；界面出现 `发布前差异`、`发布后 v3`、`当前 v2`；差异表（`screen.getByRole("table")`）内用 `within` 断言：存在 `提示词` 行，其两列值为 `v2` 与 `v3`；存在 `工具` 行，其两列值为 `a` 与 `a, b`；不存在 `技能`、`知识库` 行，表格的数据行数为 2；「发布新版本」按钮 `disabled === false`。
  - AC-4.2：同文件的 `publishesNewVersionWithPatchAndReportsAvatarSync`。接 AC-4.1 的操作，`PATCH /api/teams/t1/members/m1` 返回 `{ member: publishedMember, avatar_sync: { status: "applied", avatar_id: "av-1", card_version: 3 } }`，其中 `publishedMember` 为 `{ ...memberA, card_version: 3, card: { prompt: "v3", tools: ["a", "b"], skills: [], brains: [] } }`。操作：点击「发布新版本」。断言：`studioFetchMock.mock.calls` 中只有一个调用，路径 `/api/teams/t1/members/m1`、方法 `PATCH`，`JSON.parse(init.body)` 等于 `{ card: { prompt: "v3", tools: ["a", "b"], skills: [], brains: [] }, actor: "local-owner" }`；`onMemberUpdated` 被调用 1 次，第一个参数为 `publishedMember`，第二个参数等于上述 `avatar_sync` 对象。
  - AC-4.3：同文件的 `keepsPublishDisabledWithoutAChangedPreview`。断言：初始状态「发布新版本」的 `disabled === true` 且界面出现 `先预览改动，确认有差异后才能发布新版本。`；把「提示词」改为 `v3` 后（未点预览）按钮仍为 `disabled`；先预览出差异再把「提示词」改回 `v2` 后按钮重新变为 `disabled`；此时点击「预览改动」，界面出现 `内容没有变化，不会产生新版本。` 且按钮仍为 `disabled`；全过程 `studioFetchMock` 调用次数为 0。
  - AC-4.4：`desktop/src/components/teams/card-utils.test.ts` 的 `diffCardsMatchesBackendFieldOrderAndShape`。构造数据：`current = { prompt: "v2", tools: ["a", "b"], skills: ["s"], brains: [] }`，`target = { prompt: "v1", tools: ["a"], skills: [], brains: [] }`。断言：`diffCards(current, target)` 等于 `[{ field: "prompt", before: "v2", after: "v1" }, { field: "tools", before: ["a", "b"], after: ["a"] }, { field: "skills", before: ["s"], after: [] }]`；`diffCards(current, current)` 等于 `[]`；`diffCards({ prompt: "", tools: ["a", "b"], skills: [], brains: [] }, { prompt: "", tools: ["b", "a"], skills: [], brains: [] })` 等于 `[{ field: "tools", before: ["a", "b"], after: ["b", "a"] }]`；`previewCardDiff(current, 7, target)` 等于 `{ from_version: 7, to_version: 8, changes: diffCards(current, target) }`。
  - AC-4.5：同文件的 `parsesAndFormatsNameLists`。断言：`parseNameList("a, b，a;;c\nd")` 等于 `["a", "b", "c", "d"]`；`parseNameList("  ")` 等于 `[]`；`formatNameList(["a", "b"])` 等于 `"a, b"`；`formatCardValue([])` 等于空串；`formatCardValue(["a", "b"])` 等于 `"a, b"`；`formatCardValue("v1")` 等于 `"v1"`；`formatTimestamp("2026-12-18T12:00:00Z", "zh")` 包含 `2026`；`formatTimestamp("not-a-date", "zh")` 等于 `"not-a-date"`。

- **FR-5**：WHEN 用户展开数字专家成员的工牌面板，THEN 版本历史按版本号从新到旧显示 `version`、`updated_by`、`updated_at`，当前版本带标记且没有操作按钮；WHEN 点击历史版本的「查看差异」，THEN 调用 `GET /api/teams/{team_id}/members/{member_id}/card/diff?version=N` 并显示返回的差异；WHEN 点击「回滚到此版本」并确认，THEN 调用 `POST /api/teams/{team_id}/members/{member_id}/card/rollback`（请求体 `{version, actor}`），成功后显示新版本号与 `avatar_sync` 的结果。
  - AC-5.1：`desktop/src/components/teams/member-card-panel.test.tsx` 的 `listsVersionHistoryNewestFirst`。构造数据：`memberA` 的 `card_history` 增加一条 `{ version: 3, card: { prompt: "v3", tools: ["a"], skills: [], brains: [] }, updated_by: "carol", updated_at: "2026-12-18T10:00:00+00:00" }`，且 `card_version: 3`。操作：渲染面板。断言：文本 `v3`、`v2`、`v1` 在 `document.body.textContent` 中的位置依次增大；`v3` 所在行包含 `当前版本` 与 `carol`；名为「查看差异」与「回滚到此版本」的按钮各只有 2 个（对应 `v2` 与 `v1`）。
  - AC-5.2：同文件的 `loadsBackendDiffForHistoricalVersion`。构造数据：`GET /api/teams/t1/members/m1/card/diff?version=1` 返回 `{ from_version: 2, to_version: 1, changes: [{ field: "prompt", before: "v2", after: "v1" }] }`。操作：在 `v1` 行点击「查看差异」。断言：`studioFetchMock.mock.calls[0][0]` 等于 `/api/teams/t1/members/m1/card/diff?version=1`，方法为 `GET`；界面出现 `当前 v2`、`目标 v1` 以及 `提示词` 行的值 `v2` 与 `v1`。
  - AC-5.3：同文件的 `rollsBackToVersionAfterConfirm`。构造数据：diff 接口同 AC-5.2；`POST /api/teams/t1/members/m1/card/rollback` 返回 `{ member: rolledMember, avatar_sync: { status: "applied", avatar_id: "av-1", card_version: 3 } }`，其中 `rolledMember` 为 `{ ...memberA, card_version: 3, card: { prompt: "v1", tools: [], skills: [], brains: [] } }`。操作：在 `v1` 行点击「回滚到此版本」，在确认弹窗中点击「确认回滚」。断言：确认前弹窗内显示 `当前 v2` 与 `目标 v1`；弹窗标题为「回滚角色工牌」且正文包含 `回滚到 v1`；`studioFetchMock.mock.calls` 中存在 `("/api/teams/t1/members/m1/card/rollback", POST)`，其请求体等于 `{ version: 1, actor: "local-owner" }`；`onMemberUpdated` 被调用 1 次，第一个参数为 `rolledMember`，第二个参数为上述 `avatar_sync`；弹窗关闭。
  - AC-5.4：同文件的 `showsAvatarSyncOutcomeAfterPublish`。构造数据：与 AC-4.1 相同的修改与预览；`PATCH /api/teams/t1/members/m1` 依次返回三种响应：`avatar_sync.status` 为 `avatar_not_found`、`disabled`、`applied`（分三次渲染与发布）。断言：三种情况下分别出现 `工牌已保存为新版本，但没有找到对应的数字专家，未同步。`、`工牌已保存为新版本；同步到数字专家的开关已关闭，未同步。`、`工牌已保存为新版本，并已同步到对应数字专家。`。
  - AC-5.5：同文件的 `surfacesAvatarSyncFailureWithoutPublishing`。构造数据：`PATCH /api/teams/t1/members/m1` 返回 500、响应体 `{ detail: "avatar_sync_failed" }`。操作：修改、预览并点击「发布新版本」。断言：界面出现 `同步到数字专家失败，本次没有发布新版本。`；`onMemberUpdated` 调用次数为 0；`onError` 被调用 1 次，其参数满足 `isTeamApiError(err) && err.status === 500 && err.detail === "avatar_sync_failed"`。

- **FR-6**：WHEN 当前操作者不是团队创建者或不是该成员的导师，THEN 界面为只读态（不显示编辑类按钮，工牌输入框禁用）；WHEN 某个变更请求返回 403 `mentor_permission_denied`，THEN 界面显示无权限说明、保留用户已填内容、不修改本地数据，并重新拉取团队详情。
  - AC-6.1：`desktop/src/components/teams/member-card-panel.test.tsx` 的 `rendersReadOnlyCardWhenNotMentor`。构造数据：`canEdit={false}`。断言：「提示词」文本域与「工具」「技能」「知识库」输入框的 `disabled === true`；界面出现 `当前操作者不是该成员的导师，角色工牌为只读。`；`screen.queryByRole("button", { name: "预览改动" })`、`{ name: "发布新版本" }`、`{ name: "查看差异" }`、`{ name: "回滚到此版本" }` 均为 `null`。
  - AC-6.2：同文件的 `showsForbiddenAndReportsErrorOn403`。构造数据：`canEdit={true}`；`PATCH /api/teams/t1/members/m1` 返回 403、响应体 `{ detail: "mentor_permission_denied" }`。操作：修改「提示词」为 `v3`、预览、点击「发布新版本」。断言：界面出现 `当前操作者没有权限执行此操作（需要团队创建者或导师身份）。`；「提示词」文本域的值仍为 `v3`；`onMemberUpdated` 调用次数为 0；`onError` 被调用 1 次，其参数满足 `isTeamForbidden(err) === true`。
  - AC-6.3：`desktop/src/components/teams/team-space-view.test.tsx` 的 `showsForbiddenNoticeAndReloadsDetailOn403`。构造数据：`GET /api/teams` 返回 `{ teams: [teamA] }`；`GET /api/teams/t1` 返回 `{ team: teamA, members: [memberA] }`；`PATCH /api/teams/t1` 返回 403、响应体 `{ detail: "mentor_permission_denied" }`。操作：选中「研发组」，点击「编辑团队」，把「描述」改为 `新描述` 后点击「保存」。断言：弹窗仍存在且其中出现 `当前操作者没有权限执行此操作（需要团队创建者或导师身份）。`；「描述」输入框的值仍为 `新描述`；`GET /api/teams/t1` 共被请求 2 次（初次加载与 403 后的重新拉取）。
  - AC-6.4：`desktop/src/components/teams/permissions.test.ts` 的 `derivesAdminAndMentorPermissionsFromActor`。断言：`isAdmin({ created_by: "local-owner" }, "local-owner")` 为 `true`，`isAdmin({ created_by: "alice" }, "local-owner")` 为 `false`；`isMentor({ mentor_user_id: "alice", co_mentors: ["carol"] }, "carol")` 为 `true`，`isMentor({ mentor_user_id: "alice", co_mentors: ["carol"] }, "bob")` 为 `false`；`canEditCard(memberA, "local-owner")` 为 `true`；`canEditCard({ ...memberA, mentor_user_id: "alice" }, "local-owner")` 为 `false`；`canEditCard({ ...memberA, member_kind: "human" }, "local-owner")` 为 `false`。

- **FR-7**：WHEN `GET /api/teams` 返回接口缺失（404 且 `detail` 为 `Not Found`），THEN 团队空间视图显示不可用说明与「重试」，不显示团队列表与「新建团队」，点击「重试」重新请求；WHEN 选中的团队已不存在（404 `team_not_found`），THEN 显示「该团队已不存在」并可返回列表。
  - AC-7.1：`desktop/src/components/teams/team-space-view.test.tsx` 的 `showsUnavailableStateWhenTeamRouteIsMissing`。构造数据：`GET /api/teams` 返回 404、响应体 `{ detail: "Not Found" }`。断言：界面出现 `团队接口不可用：Studio 没有提供团队接口（团队空间开关 AGX_TEAM_SPACE 已关闭，或当前 Studio 版本不包含团队接口）。群聊与数字专家不受影响。`；`screen.queryByRole("button", { name: "新建团队" })` 为 `null`；点击「重试」后 `/api/teams` 共被请求 2 次。
  - AC-7.2：同文件的 `showsMissingTeamAndReturnsToList`。构造数据：`GET /api/teams` 返回 `{ teams: [teamA] }`；`GET /api/teams/t1` 返回 404、响应体 `{ detail: "team_not_found" }`。操作：点击「研发组」后，再点击「返回团队列表」。断言：界面出现 `该团队已不存在。` 与 `返回团队列表`；返回后界面出现 `在左侧选择一个团队，或新建团队。`，`GET /api/teams` 共被请求 2 次。
  - AC-7.3：`desktop/src/components/teams/api.test.ts` 的 `teamApiClassifiesNotFoundVariants`。构造数据：`studioFetchMock` 分别返回 404 `Not Found`、404 `team_not_found`、404 `team_member_not_found`、404 `card_version_not_found`、403 `mentor_permission_denied`、409 `team_name_conflict`、422 响应体 `{ detail: [{ msg: "name must be a non-empty string" }, { msg: "second" }] }`、400 响应体 `not json`。断言：调用 `listTeams` 抛出的都是 `TeamApiError`；`status` 与 `detail` 依次为 `(404, "Not Found")`、`(404, "team_not_found")`、`(404, "team_member_not_found")`、`(404, "card_version_not_found")`、`(403, "mentor_permission_denied")`、`(409, "team_name_conflict")`、`(422, "name must be a non-empty string；second")`、`(400, "Bad Request")`（最后一个响应的 `statusText` 设为 `Bad Request`）；`isTeamRouteMissing` 只对第一个为 `true`；`isTeamNotFound`、`isMemberNotFound`、`isCardVersionNotFound`、`isTeamForbidden`、`isTeamNameConflict` 分别只对第二、三、四、五、六个为 `true`。

- **FR-8**：WHEN 本子规划改动落地，THEN 侧边栏其余导航项、团队空间用到的文案键与类型检查保持正常：既有侧边栏测试与主视图返回导航测试继续通过；本规划新增的中英文案键一一对齐、英文文案不含中文、代码引用的键都存在；本规划新增目录与两个基线上没有类型错误的被修改文件（`AvatarSidebar.tsx`、`store.ts`）范围内类型检查为 0 条诊断（整仓类型检查在基线上已有 107 条既有错误，不作为判定）。
  - AC-8.1：`desktop/src/components/teams/team-space-sidebar-entry.test.tsx` 的 `sidebarKeepsExistingNavEntriesInOrder`。断言：在侧边栏 `<nav>` 内，按钮「新建任务」「数字专家」「项目协作」「团队空间」「定时任务」「Wiki」「插件市场」依次出现（按 `querySelectorAll("nav button")` 的顺序取文本），且不存在「专家群聊」。
  - AC-8.2：`desktop/src/components/teams/team-space-i18n.test.ts` 的 `teamsKeysAlignBetweenZhAndEn`。断言：`flattenMessageKeys(zhWorkspace.teams)` 与 `flattenMessageKeys(enWorkspace.teams)` 排序后相等；`zhSidebar.nav` 与 `enSidebar.nav` 的键集合相等且都包含 `teams` 与 `teamsUnavailable`；`flattenMessageKeys` 取自 `desktop/src/i18n/flatten-messages.ts`。
  - AC-8.3：同文件的 `englishTeamsStringsContainNoChinese`。断言：遍历 `enWorkspace.teams` 与 `enSidebar.nav.teams`、`enSidebar.nav.teamsUnavailable` 的所有字符串值，均不匹配 `/[\u4e00-\u9fff]/`。
  - AC-8.4：同文件的 `everyTeamsKeyUsedInCodeExistsInBothLocales`。断言：用正则 `/\bt\(\s*"(teams\.[A-Za-z0-9_.]+)"/g` 扫描 `desktop/src/components/teams/` 下全部 `.tsx` 文件，对匹配到的每个键，按 `.` 逐级取值在 `zhWorkspace` 与 `enWorkspace` 中都能得到字符串；匹配到的键数量大于 0。
  - AC-8.5：`desktop/src/components/teams/typecheck.test.ts` 的 `teamSpaceFilesPassTypeCheck`。构造数据：根文件为 `desktop/src/components/teams/` 下全部 `.ts` / `.tsx` 文件、`desktop/src/components/AvatarSidebar.tsx`、`desktop/src/store.ts`，以及 `tsconfig.json` 解析出的全部 `.d.ts` 文件（起草时只有 `src/global.d.ts`）。断言：`ts.getPreEmitDiagnostics(program)` 中 `d.file` 的规范化路径属于上述 `.ts` / `.tsx` 根文件的诊断数量为 0（断言失败时把每条诊断格式化为「相对路径(行,列): TS<编号> <消息>」输出）。
  - AC-8.6：既有测试 `desktop/src/components/AvatarSidebar.test.tsx` 与 `desktop/src/store.navigation-back.test.ts` 继续通过（两者列入第 7.1 节的判定命令）。
- **NFR-1 依赖与范围**：不新增 npm 依赖，不改 `desktop/electron/`、`agenticx/`、`enterprise/`；团队接口调用只经过 `desktop/src/utils/studio-fetch.ts` 的 `studioFetch`。
- **NFR-2 令牌与日志**：令牌只通过 `studioFetch` 的 `apiToken` 与请求头 `x-agx-desktop-token` 传递，不写入日志、不拼进界面文案；团队空间代码不调用 `console.log` 输出请求体。
- **NFR-3 默认体验不变**：`TEAM_SPACE_ENTRY_ENABLED` 默认为 `true` 时，除侧边栏多一个入口外，`AvatarSidebar.tsx` 中其余导航项的渲染顺序、样式类与点击行为与改前一致；开关为 `false` 时界面与改前一致。
- **NFR-4 接口缺失不影响其它功能**：团队接口缺失时只影响「团队空间」入口与视图，不向 store 写入任何全局错误状态，不触发全局提示。

## 7. 测试命令

以下命令均在仓库根目录 `/Users/damonli/myWork/AgenticX` 下执行；桌面端依赖已安装在 `desktop/node_modules`，运行前不需要额外准备。起草时的实测结果：把 `src/components/AvatarSidebar.test.tsx`、`src/store.navigation-back.test.ts`、`tests/credentials-tab.test.tsx` 与 `src/i18n/message-parity.test.ts` 放在一次 `npx vitest run` 里执行，前三个文件通过（分别为 1、4、6 个用例），`message-parity.test.ts` 失败（在 HEAD `d228b876d` 上即已失败，原因见第 2 节），本规划不修复它，也不把它放进完成判定。整仓类型检查 `npx tsc --noEmit -p tsconfig.json` 在 HEAD 上退出码为 2（同样见第 2 节），因此类型检查以范围内的 `typecheck.test.ts` 的形式随下面的新增测试一起运行。

新增测试（实施时先写这些文件，此时被测模块尚不存在，测试应当先失败；其中的 `typecheck.test.ts` 是范围内的类型检查，约 13 秒）：

```bash
cd /Users/damonli/myWork/AgenticX/desktop && npx vitest run src/components/teams
```

跑单个测试文件（以接口模块测试为例，其它文件替换路径即可）：

```bash
cd /Users/damonli/myWork/AgenticX/desktop && npx vitest run src/components/teams/api.test.ts
```

现有相关测试基线：

```bash
cd /Users/damonli/myWork/AgenticX/desktop && npx vitest run src/components/AvatarSidebar.test.tsx src/store.navigation-back.test.ts
```

```bash
cd /Users/damonli/myWork/AgenticX/desktop && npx vitest run tests/credentials-tab.test.tsx
```

桌面完整构建（主规划验收门波 2 的验收项，由验收人执行，不属于完成判定）：

```bash
cd /Users/damonli/myWork/AgenticX/desktop && npm run build
```

人工核对项（评审时执行）：启动桌面端后，侧边栏出现「团队空间」；设置环境变量 `AGX_TEAM_SPACE=0` 重启 Studio 后入口置灰且悬停能看到原因；其它导航项的顺序与行为不变。

### 7.1 完成判定

- 判定命令：`cd /Users/damonli/myWork/AgenticX/desktop && npx vitest run src/components/teams src/components/AvatarSidebar.test.tsx src/store.navigation-back.test.ts`（其中 `src/components/teams/typecheck.test.ts` 承担类型检查）

## 8. 回滚方式

- **前端开关回滚**：把 `desktop/src/components/teams/team-space-flags.ts` 的 `TEAM_SPACE_ENTRY_ENABLED` 改为 `false` 并重新构建，侧边栏不再渲染「团队空间」入口，也不发起团队接口探测，`App.tsx` 不渲染 `TeamSpaceView`；界面回到改动前的导航。这是不需要回退提交的回滚方式。
- **后端联动回滚**：Studio 侧设置 `AGX_TEAM_SPACE=0` 后，`/api/teams*` 返回 404，入口自动置灰，视图显示不可用说明（nat-01 的回滚开关仍然有效）。
- **代码回滚**：回退本子规划对应的提交，删除 `desktop/src/components/teams/` 目录，还原 `desktop/src/store.ts`、`desktop/src/components/AvatarSidebar.tsx`、`desktop/src/App.tsx` 与四个文案文件即可。本规划不改任何持久化数据格式，已写入 `~/.agenticx/teams/` 的团队数据由 nat-01 管理，回滚后无需迁移。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
desktop/src/components/teams/*.ts
desktop/src/components/teams/*.tsx
desktop/src/components/AvatarSidebar.tsx
desktop/src/App.tsx
desktop/src/store.ts
desktop/locales/zh/sidebar.json
desktop/locales/en/sidebar.json
desktop/locales/zh/workspace.json
desktop/locales/en/workspace.json
```

- 不得碰的文件或函数：`desktop/electron/` 下全部文件（含 `desktop/electron/main.ts`、预加载脚本、`proxy-fetch.ts`）；`desktop/src/global.d.ts`；`desktop/src/utils/studio-fetch.ts`（只调用，不修改）；`desktop/src/i18n/` 下全部文件（含 `i18n.ts`、`message-parity.test.ts`）；`desktop/locales/` 下除上列四个文件外的全部文案文件；`desktop/package.json`、`desktop/package-lock.json`、`desktop/vite.config.mts`、`desktop/tsconfig.json`；`desktop/src/components/ChatPane.tsx`、`AvatarSettingsPanel.tsx`、`SettingsPanel.tsx`、`AvatarSidebar.tsx` 中除「改动清单 5.11」列出的四处之外的代码（特别是 `refreshAvatars`、`refreshGroups`、两个 `useEffect` 刷新循环与 `<SidebarSessionHistory />`、`<SidebarAccountBar />` 的挂载）；`desktop/src/components/groups/`、`desktop/src/components/automation/`、`desktop/src/components/gallery/`、`desktop/src/components/settings/` 下全部文件；`desktop/src/settings-tab.ts`；既有测试文件（`desktop/src/components/AvatarSidebar.test.tsx`、`desktop/src/store.navigation-back.test.ts`、`desktop/tests/credentials-tab.test.tsx` 等）；`agenticx/`、`enterprise/`、`packaging/`、`pyproject.toml`；master plan 文件 `.cursor/plans/2026-12-18-near-agent-team-master.plan.md` 及其它子规划文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 实施记录（实施时与起草稿的差异，行为与设计决定一致）

- 新增 `desktop/src/components/teams/styles.ts`：只放团队空间内共用的按钮与输入框类名（在越界边界的通配符范围内）。
- `TeamMembersPanel` 的 Props 增加回调 `onMemberUpdated(member)`：发布新版本或回滚后把成员数据传回视图，否则视图无法刷新。
- 视图详情区的状态增加 `"error"`：对应 5.9 要求的「加载失败时显示文案与重试」。
- 状态到同步结果文案键的映射放在 `card-utils.ts`，供视图显示同步结果。
- 测试写法上的调整（断言内容不变）：开关相关用例用可变的 hoisted 对象而不是对整个文件生效的 `vi.mock`；读源码的断言按路径字符串读取而不是 `new URL(...)`；版本历史顺序在历史列表文本内比较；`typecheck.test.ts` 的根文件额外加入 `@types/node` 入口，因为测试文件用到了 `node:fs` 与 `node:module`。
- 评审修复（2026-12-18）：回滚预览丢弃与当前目标版本不一致的过期响应；成员不存在时先从本地列表移除再重新拉取详情；删除团队遇 403 时保持弹窗并重新拉取详情；重名文案显示在名称输入框下方；只读态下不显示发布前的差异表。以上各有一条用例。
- 已知未做：工牌面板内的请求遇到「成员不存在」时只显示后端返回的错误文本，不做本地移除；删除团队返回 404 时提示留在弹窗内，不切换到「团队已不存在」并刷新列表。

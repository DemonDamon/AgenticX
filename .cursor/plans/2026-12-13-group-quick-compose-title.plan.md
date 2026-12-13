# 群聊自动短群名与快捷创建栏体验收敛

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1

## 背景与根因

多智能体群聊在两个界面出现挤压与错位：

1. 已创建群聊：新建群聊的群名由全量成员名拼接生成并落库，打开窗格时再拼
   `群聊 · {全名}`；窗格工具栏高度固定，标题为不可收缩 + 容器可换行，
   长标题把 sessionId 与状态 chip 挤到第二行。页签条与项目卡已有 truncate，
   三处不一致。
2. 创建半途：收件人栏以流布局插在窗格上方，chips 换行会持续撑高并顶动下方
   消息；栏下方仍是可交互的旧窗格（或过期预览窗格），用户无法区分"正在
   编辑的草稿"与"当前会话"；提交只能靠回车或下拉底部小字按钮；无群名输入
   位，最终群名被动接受全量拼接（即问题 1 的成因）；点「新建群聊」只选 1 人
   回车会打开单聊，意图错位。

用户在方案确认时选择全量范围（群名规则 + 创建栏改造），备选的「只修标题」
与「改为居中弹窗」未采用：后者会丢掉 hover 实时预览现有专家对话的能力。

## In scope

- FR-1 自动群名：`formatGroupAutoTitle` 在 `desktop/src/utils/quick-compose.ts`。
  ≤3 名全量join；≥4 名取前三短名 + ` 等N人`。新建群聊默认持久化短名；
  `resolveGroupTitle` 通过 `isAutoGroupTitle`（每个列表 token 均属于当前成员
  的短名或全名集合，含成员增减后 token 为子集的情形）识别存量自动名并重算，
  自定义名保持不变。完整成员名单仍由工作区成员区与项目卡副标题承载。
- FR-2 窗格工具栏兜底：`desktop/src/components/ChatPane.tsx` 标题 span 改
  `min-w-0 truncate` + `title` 全名 tooltip，容器 `flex-nowrap`；
  sessionId/状态 chip 保留，标题优先省略。
- FR-3 收件人栏定高单行：`desktop/src/components/quick-compose/QuickComposeOverlay.tsx`
  chips 改横向滚动（隐藏滚动条，纵滚转横滚），栏高不随成员数增长；
  下拉建议列表以栏体外层为 top 锚、chips 行为 left/width 锚。
- FR-4 常驻主按钮：栏右侧主题色主按钮（`--ui-btn-primary-*`）与回车共用
  `resolveEnterCommit` 判定，标签随 commit 变化（创建群聊（n）/创建/打开）；
  「新建群聊」意图下 commit 非 create-group/open-group 时按钮禁用并提示
  还差几位专家；下拉底部小字提交按钮移除。
- FR-5 群名行：chips ≥2 时显示群名输入，placeholder 预填自动短名，
  回车提交，留空则落库自动名，非空则用自定义名（经 `persistGroup` 传入）。
- FR-6 底层隔离：`desktop/src/App.tsx` 在 quick-compose 打开且无活跃预览窗格时，
  给 PaneManager 包裹层加 `pointer-events-none opacity-60 inert`；
  hover 预览窗格不弱化，栏内显示「预览：X」；
  `applyChips` 时若预览窗格对应专家已不在 chips 中则清除该过期预览。

## Out of scope

- 存量 session 的历史 `session_name` 不回写（仅新打开窗格/项目卡按
  `resolveGroupTitle` 显示短名）。
- 群模板创建、群编辑器、转发选择器等其它群名入口不改。
- 不把创建改为居中弹窗；不改变 `composeEnterHint` 等既有提交语义之外的行为：
  单 chip 打开单聊、group 行打开群聊、逗号分词等保持原样（仅群意图下
  主按钮/回车对「只选 1 人」收敛为待补齐状态）。

## Acceptance criteria

- AC-1 `desktop/src/utils/quick-compose.test.ts` 全绿：新增自动标题用例
  （0/1/2/3 名全量、4/5 名截断、角色·名字短名）、存量自动名重算用例
  （短名拼接、全名拼接、`等N人` 存量在成员增加后重算）、自定义名保留用例。
  实施结果：20 passed（2 个新增用例组）。
- AC-2 `npx vite build`（desktop/）成功。
- AC-3 改动文件 tsc 无新增报错（`npx tsc --noEmit` 筛
  quick-compose/QuickComposeOverlay 无本次引入错误；全仓存在存量错误基线）。
- AC-4 全量 `npm test`（desktop/）：2690 passed / 24 failed，失败全部位于
  未触及文件（HarnessPicker、InlineImageBlock、browser-bridge 等存量基线，
  i18n parity 仅缺 `projects.memberCount` 复数键，与本次新增的
  `sidebar.compose` 键无关）。
- AC-5 手工验收：+ 新建群聊加 4–5 位专家，栏体保持单行、群名行出现且预填
  「前三 等N人」、底层变暗不可交互；hover 列表行见预览且栏内有预览提示；
  建群后窗格头为短名单行；存量自定义名群聊标题不变。

## 文件落点

- `desktop/src/utils/quick-compose.ts` / `.test.ts`
- `desktop/src/components/quick-compose/QuickComposeOverlay.tsx`
- `desktop/src/components/ChatPane.tsx`（工具栏标题行）
- `desktop/src/App.tsx`（underlay 隔离）
- `desktop/locales/zh/sidebar.json` / `en/sidebar.json`（compose 新键）

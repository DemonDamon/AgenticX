# Near 团队能力补齐 07：流程画布与试跑

Planned-with: GLM-5.4
Suggested-Impl-Model: GLM-5.4
Plan-Kind: sub
Parent-Plan: 2026-12-18-near-agent-team-master

**起草时核对过的仓库状态：** 分支 `feat/near-agent-team`，HEAD `fe0a67347`，2026-12-18。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。`fe0a67347`（`fix(desktop): align team space error handling with its spec`）已经提交，`desktop/src/components/teams/` 目录在工作区里没有未提交的改动，本规划的行号按这个提交下的文件内容记录。起草时工作区里另有 5 个不属于本规划的未提交改动文件（`desktop/electron/main.ts`、`desktop/src/components/automation/TaskFormPanel.tsx`、`desktop/src/components/automation/types.ts`、`desktop/src/global.d.ts`、`desktop/tests/automation-task-list.test.tsx`），不要去改它们。后端流程接口（`nat-06`）起草时还在实施：`agenticx/flow/definition.py` 与 `predicate.py` 已落盘，`store.py`、`runner.py`、`executor.py` 与 `agenticx/studio/flow_routes.py` 还没有；本规划只对接 `2026-12-18-nat-06-flow-runner.plan.md` 第 4.1、4.2 节写下的契约，不依赖尚未落盘的实现细节。

---

## 1. Goal

在 Near Desktop 的团队空间里，每个团队多出一个「流程」区域：可以新建、打开、删除流程，用一句话目标生成流程草稿，在画布上查看流程并从侧边表单增删节点与边，保存时以后端校验为准并逐条显示错误，还能启动一次试运行、在画布上看到各节点的状态、在人工确认处批准或拒绝、取消运行并列出产物。

## 2. 根因与证据

对应主规划差距 G4（协作步骤不能沉淀为多角色流程，没有画布），实现主规划验收门波 4 里属于本规划的一句：桌面画布 / 试跑构建通过。流程定义的校验规则（`nat-05`）与流程运行的接口（`nat-06`）都已由前序子规划定下，本子规划只做桌面入口层。

### 2.1 现状事实

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 画布组件的位置与入参：`type Props = { state: PaneGraphState; preferAgentView: boolean; onSelectIds: (ids: string[]) => void; onIntervene: (body: InterveneRequest) => Promise<{ ok: boolean; warnings: string[] }>; onRequestForceReassign: (body: InterveneRequest) => void; };`，导出写法 `export function RunGraphCanvas(props: Props)`（内部包一层 `ReactFlowProvider`） | `desktop/src/components/graph/RunGraphCanvas.tsx`：`Props`、`RunGraphCanvas` | 74-80、322-328 |
| 画布只负责展示：图数据全部来自 `state`，由 `function toFlow(nodes: GraphNodeSnapshot[], edges: GraphEdgeSnapshot[], pulseEdges: Record<string, number>): { nodes: Node[]; edges: Edge[] }` 转成 React Flow 的节点与边；节点渲染类型固定为 `const nodeTypes = { graphNode: GraphNodeView };` | 同上：`toFlow`、`nodeTypes` | 82-120、38 |
| 布局规则：`const positions = layoutGraphNodes(nodes);`；`layoutGraphNodes` 按 `status` 分列（`pending` 第 0 列，`ready` 第 1 列，`running`、`blocked`、`paused` 第 2 列，`done`、`failed`、`cancelled`、`skipped` 第 3 列），同列自上而下排列，坐标 `out[n.id] = { x: col * 220 + 24, y: row * 96 + 24 };` | 同上：`toFlow`；`desktop/src/components/graph/graph-types.ts`：`layoutGraphNodes` | 87；282-306 |
| 位置只在节点第一次出现时取布局结果：同步 effect 里 `return { ...n, position: old.position, selected: old.selected };`，已存在的节点保留原位置，新节点才用布局位置 | `RunGraphCanvas.tsx`：`CanvasInner` 里的同步 effect | 163-179 |
| 连线与右键菜单做的是「运行干预」，不是编辑定义：`onConnect` 里 `const result = await onIntervene(body);`，只有 `if (result.ok)` 才 `setEdges((eds) => addEdge(connection, eds));`；右键菜单的 `pause`、`resume`、`cancel_node` 三个按钮都调用 `void onIntervene(buildInterveneBody(op, state.version, {...}))` | 同上：`onConnect`、`onNodeContextMenu` 对应的菜单 | 192-225、277-317 |
| 节点卡片的样子：标题显示 `{node.label \|\| node.id}`，副标题显示 `{isAgent ? t("graph.kindExpert") : t("graph.kindTask")} · {status}`；`statusClasses(status)` 的取色：`running` 高亮并闪烁，`ready` 加粗边框，`blocked` 琥珀色边框并显示 `t("graph.awaitingYou")`，`paused` 变淡，`done` 绿色边框，`failed` 红色边框，`cancelled` 与 `skipped` 变淡，其余为普通边框 | `desktop/src/components/graph/GraphNodeView.tsx`：`statusClasses`、`GraphNodeView` | 12-32、34-75 |
| 图数据类型：`export type GraphNodeStatus = "pending" \| "ready" \| "running" \| "blocked" \| "paused" \| "done" \| "failed" \| "cancelled" \| "skipped";`；`GraphNodeSnapshot` 的键为 `id`、`kind`、`label`、`status`、`agent_id?`、`task_text?`、`directives?`、`view_role?`、`task_ids?`、`meta?`；`GraphEdgeSnapshot` 的键为 `id`、`kind`、`source`、`target`、`label?`、`meta?`；`PaneGraphState` 的键为 `runId`、`version`、`status`、`nodes`、`edges`、`projection`、`pulseEdges`、`selectedNodeIds`、`lastError`、`toolStepsByNode` | `graph-types.ts`：`GraphNodeStatus`、`GraphNodeSnapshot`、`GraphEdgeSnapshot`、`PaneGraphState` | 3-12、16-27、29-36、94-107 |
| 懒加载与轮询的现成写法：`const RunGraphCanvas = lazy(() => import("./RunGraphCanvas").then((m) => ({ default: m.RunGraphCanvas })));`；定时刷新 `const t = window.setInterval(() => void refresh(), 4000); return () => window.clearInterval(t);` | `desktop/src/components/graph/RunGraphPanel.tsx` | 31-33、161-165 |
| 团队空间视图里适合插入「流程」区域的位置：成员面板之后，即 `<TeamMembersPanel` 到 `onMemberRemoved={handleMemberRemoved}` 再到 `/>` 这一段的后面；import 块里成员面板的引入是 `import { TeamMembersPanel, type TeamNotice } from "./TeamMembersPanel";` | `desktop/src/components/teams/TeamSpaceView.tsx` | 394-404、29 |
| 权限判定与操作者：`export function isAdmin(team: Pick<Team, "created_by">, actor: string): boolean { return team.created_by === actor; }`；`export const TEAM_SPACE_ACTOR = "local-owner";` | `desktop/src/components/teams/permissions.ts`：`isAdmin`；`desktop/src/components/teams/api.ts`：`TEAM_SPACE_ACTOR` | 3-5；4 |
| 请求封装的写法：`async function request<T>(apiToken: string, path: string, init: RequestInit = {})` 的函数体是 `const resp = await studioFetch(path, { ...init, apiToken, headers: await authHeaders(apiToken) });` 与 `if (!resp.ok) throw new TeamApiError(resp.status, await readErrorDetail(resp));` | `api.ts`：`request` | 136-140 |
| `authHeaders` 与 `readErrorDetail` 都没有导出；`readErrorDetail` 只处理字符串 `detail` 与数组 `detail`（取每一项的 `msg` 后用「；」拼接），`detail` 是对象时落到 `return resp.statusText \|\| \`HTTP ${resp.status}\`;` | `api.ts`：`authHeaders`、`readErrorDetail` | 106-111、113-134 |
| `TeamApiError` 只带 `readonly status: number;` 与 `readonly detail: string;`；`isTeamForbidden` 等判定都是 `x instanceof TeamApiError`，对其它错误类的实例一律返回 `false` | `api.ts`：`TeamApiError`、`isTeamApiError`、`isTeamForbidden` | 57-67、69-71、92-94 |
| 团队空间的入口开关：`export const TEAM_SPACE_ENTRY_ENABLED = true;` | `desktop/src/components/teams/team-space-flags.ts` | 5 |
| 视图测试的写法：用路由表拦截请求 `routes.set(\`${method} ${path}\`, handler);`，例如 `route("GET", "/api/teams/t1", () => okJson({ team: teamA, members: [memberA] }));`；没有登记的路径返回 `errJson(500, "Error", { detail: \`unexpected ${path}\` })` | `desktop/src/components/teams/team-space-view.test.tsx`：`route`、`beforeEach` 里的 `mockImplementation` | 70-74、135-138 |
| 既有的类型检查只覆盖 `teams/` 目录第一层的文件：`...readdirSync(teamsDir).filter((name) => /\.tsx?$/.test(name) && !name.endsWith(".d.ts"))` | `desktop/src/components/teams/typecheck.test.ts` | 25-27 |
| 既有的文案键检查同样只扫第一层：`const tsxFiles = readdirSync(teamsDir).filter((name) => name.endsWith(".tsx"));`；通过查表得到的键要登记在 `LOOKUP_TABLE_KEYS` 里才会被检查 | `desktop/src/components/teams/team-space-i18n.test.ts` | 32-43、72-75 |
| 文案位置：`"teams": {` 在 `desktop/locales/zh/workspace.json` 与 `desktop/locales/en/workspace.json` 的同一行；`teams` 对象的结尾三行依次是 `    }`（关闭 `card`）、`  },`（关闭 `teams`）、`  "automation": {` | 两份 `workspace.json` | 529；620-622 |
| Studio 现有的一次性模型调用只有一处 HTTP 接口：`@app.post("/api/avatars/generate")`，请求体 `{description}`，响应 `{ok, avatar}`；提示词写死为 `Based on the following user description, generate a digital avatar configuration.`，调用 `llm.invoke([{"role": "user", "content": prompt}], temperature=0.3, max_tokens=512)` 之后执行 `config = avatar_registry.create_avatar(...)`，一定会新建一个数字专家 | `agenticx/studio/server.py`：`generate_avatar` | 8366-8405 |
| 其余相近接口都不能当作一次性模型调用：`@app.post("/api/session/summary")` 不调用模型，只拼接会话历史（`def _build_session_summary(self, session: StudioSession) -> str:`）；`@app.post("/api/brains/{brain_id}/wiki/purpose/draft")` 的提示词写死为改写知识库写作说明（`instruction = ("把下面的写作说明改写成更具体的 2 到 4 句中文，保留原意。"`），返回散文而不是 JSON；`@app.post("/api/loop")` 与 `/api/chat` 是带工具的完整对话轮次并以 SSE 流式返回；会话标题生成 `async def _llm_suggest_session_title_job(manager: SessionManager, session_id: str)` 是后台任务，没有对应的 HTTP 接口 | `server.py`：`get_session_summary`、`run_loop`、`_llm_suggest_session_title_job`；`agenticx/studio/session_manager.py`：`_build_session_summary`；`agenticx/brain/routes.py`：`brain_wiki_purpose_draft`；`agenticx/brain/wiki_ops.py`：`draft_writing_brief` | 3710-3723、6116、1629；3786-3802；541-552；109-153 |
| `desktop` 包不能直接复用 `enterprise/packages/config` 的校验器：`desktop/package.json` 没有 `workspaces` 字段，`dependencies` 里没有 `@agenticx/config`，`desktop/node_modules/@agenticx` 不存在；`desktop/tsconfig.json` 的 `include` 只有 `["src"]`；`desktop/src` 下没有任何一条跨出 `src/` 目录的相对导入；仓库根目录没有 `package.json` 与 `pnpm-workspace.yaml`，`enterprise/` 是另一个 pnpm 工作区 | `desktop/package.json`、`desktop/tsconfig.json`、`enterprise/pnpm-workspace.yaml` | 全文、14、全文 |
| 校验器文件本身没有依赖（`enterprise/packages/config/src/workflow-definition.ts` 里没有任何 `import`），不能复用的原因只是两个包之间没有声明依赖，不是代码上做不到 | `enterprise/packages/config/src/workflow-definition.ts` | 全文 |
| 规则草稿参照的岗位目录：`GOAL_KEYWORDS: Dict[str, List[str]]`、`ROLE_CATALOGUE: Dict[str, Dict[str, Any]]`；关键词匹配 `def _match_keyword(keyword: str, goal_lower: str) -> bool:`（纯 ASCII 关键词按单词边界匹配，写法 `pattern = rf"(?<![a-z0-9]){re.escape(keyword)}(?![a-z0-9])"`，其余按子串匹配）；`def select_roles(goal: str, signals: Dict[str, bool]) -> List[str]:` 固定包含 `tech-lead`，结果按 `ROLE_CATALOGUE` 的顺序输出 | `agenticx/team/assistant.py`：`GOAL_KEYWORDS`、`ROLE_CATALOGUE`、`_match_keyword`、`select_roles` | 62-70、81-122、168-171、175-186 |

### 2.2 起草时的基线

| 检查 | 基线结果 |
| --- | --- |
| `cd desktop && npx vitest run src/components/teams` | 在 HEAD `fe0a67347` 上：8 个测试文件、46 个用例全部通过（5.30 秒） |
| `ls desktop/src/components/teams/flows` | 目录不存在，本规划的文件全部是新增 |
| 在 `desktop/src` 下搜索 `RunGraphCanvas` | 只有两个文件：`graph/RunGraphPanel.tsx` 与 `graph/RunGraphCanvas.tsx`；没有任何测试渲染过它 |
| 在 `agenticx/` 下搜索 `llm.invoke(`、`llm.ainvoke(` 与 `@app.post("/api/...")` | 结论见 2.1 的两行「一次性模型调用」：没有可以带入自定义提示词、不带副作用的接口 |

### 2.3 三个必须先说清的结论

1. **画布怎么复用。** `RunGraphCanvas` 只做展示：它的连线与右键菜单调用的是运行干预接口，改不了流程定义。所以本规划让它只负责展示与选中，所有编辑都走右侧表单；在画布上拖出连线、点右键菜单的按钮时，传给它的 `onIntervene` 固定返回 `{ ok: false, warnings: [] }`，定义不变，也不发请求。节点第一次出现时按状态分列，未运行时所有节点都是 `pending`，会排成第一列的一竖列；用户可以拖动节点，之后刷新位置保持不变。这是沿用现有组件的结果，本规划不改 `RunGraphCanvas.tsx`。
2. **草稿怎么生成。** 起草时在 Studio 里没有找到「可以带入自定义提示词的一次性模型调用」接口（逐个接口的排除理由见 2.1）。所以本规划只实现确定性的规则草稿，不调用模型；以后后端提供了专门的生成接口，由后续子规划接入，本规划在 3 的 Out of scope 里记下这一条。
3. **校验在哪里做。** `desktop` 包与 `enterprise/packages/config` 之间没有依赖关系（见 2.1），跨包相对导入 `enterprise/` 的源码等于绕过包管理，不在本规划的文件范围内。所以校验以后端为准：前端只做三项本地检查（节点非空、有且只有一个没有入边的起点、没有悬空的边），本地检查通过后才发请求，后端返回 422 时把 `detail.errors` 逐条显示在画布旁边。

## 3. In scope / Out of scope

### In scope

- 新增目录 `desktop/src/components/teams/flows/`，共 11 个实现文件：`flow-flags.ts`、`flow-types.ts`、`api.ts`、`flow-editor.ts`、`flow-draft.ts`、`flow-graph.ts`、`run-poller.ts`、`useFlowRun.ts`、`NodeConfigFields.tsx`、`FlowCanvas.tsx`、`TeamFlowsPanel.tsx`（其中 `FlowCanvas.tsx` 与 `TeamFlowsPanel.tsx` 是组件）。
- 新增测试文件 9 个，全部在 `desktop/src/components/teams/flows/` 下：`api.test.ts`、`flow-editor.test.ts`、`flow-draft.test.ts`、`flow-graph.test.ts`、`run-poller.test.ts`、`flow-canvas.test.tsx`、`team-flows-panel.test.tsx`、`flows-i18n.test.ts`、`typecheck.test.ts`。
- 修改 `desktop/src/components/teams/TeamSpaceView.tsx`：只加两行 import 与一处 JSX 插入（见 5.1）。
- 修改 `desktop/locales/zh/workspace.json` 与 `desktop/locales/en/workspace.json`：只在 `teams` 对象里新增 `flows` 子对象（见 4.1）。

### Out of scope

- 不改 `desktop/src/components/graph/` 下的任何文件（包括 `RunGraphCanvas.tsx`、`GraphNodeView.tsx`、`graph-types.ts`），不从零实现拖拽连线。
- 不调用模型生成草稿，不新增后端生成接口：起草时 Studio 没有可用的一次性模型调用接口（见 2.1），本规划只做规则草稿。
- 不在前端复刻 `validateWorkflowDefinition` 的完整规则，也不把 `enterprise/packages/config` 接进 `desktop` 包（不新增依赖、不改 `package.json`、`tsconfig.json`）。
- 不做定时运行（`nat-08`）；不做产物空间的列表、上传、下载与打开（`nat-09`），运行结束后只列出 `artifact_refs` 里的 `artifact_id`、`title`、`path`。
- 不把 `waiting_human` 的运行汇入审批收件箱，不新增审批界面；人工确认只在流程画布里处理。
- 不重新接管离开画布前的运行：用户切到别的流程或团队后轮询停止，回来时不自动恢复对旧运行的跟踪；后端的运行不受影响。
- 不展示历史运行列表（`GET /api/flows/{flow_id}/runs` 与 `GET /api/flows/runs` 本规划不调用）。
- 不改 `desktop/electron/`、`desktop/src/i18n/`、`desktop/src/App.tsx`、`desktop/src/components/AvatarSidebar.tsx`、`desktop/src/components/teams/` 第一层已有的文件（含 `api.ts`、`permissions.ts`、`team-space-flags.ts`、既有测试）；不改后端 `agenticx/` 与 `enterprise/`。
- 不新增侧边栏主导航入口：入口只在团队空间视图内部。
- 不替换数字专家、专家群聊、子智能体与企业房间（主规划非目标）；不新建网关、权限体系或团队平台服务。

## 4. 契约引用

实现主规划 `C-04 工作流定义 v1.1` 的桌面侧，原样照抄：

- v1.1 节点类型：`prompt`（沿用）、`role_step`（`config: {agent_id, instruction, input_refs?, output_contract?}`）、`human_confirm`（`config: {approver, summary?, allow_return?, on_timeout?}`）、`condition`（`config: {predicate, true_target, false_target}`）、`artifact_out`（`config: {title_template, path_template, source_node}`）。
- 边：`prompt` / `role_step` / `artifact_out` 的出边沿用线性约束；`condition` 必须有两条带 `branch: "true" | "false"` 的出边指向 `true_target` / `false_target`，`branch` 字段仅 `condition` 节点出边允许；`human_confirm` 最多一条默认出边 + 可选 `branch: "return"` 退回边。
- 节点上限 `WORKFLOW_NODE_MAX = 20`；`WORKFLOW_INSTRUCTION_MAX = 4000` 沿用。

实现主规划 `C-05 FlowRun 状态机` 的桌面侧，原样照抄：

- 状态：`running` | `waiting_human` | `succeeded` | `failed` | `returned` | `cancelled`。
- `human_confirm` 节点必须挂起为 `waiting_human`，不存在跳过配置；决策接口：`POST /api/flows/runs/{run_id}/decision`（body `{approved: bool, comment?}`），未挂起或重复决策 → 409 `flow_run_not_waiting`。
- `condition` 判定为假时触发 `return` 分支并记录退回节点，不重跑其他已通过分支。
- `artifact_out` 汇总节点产物写入产物空间并回填 `artifact_refs`。

从前序子规划照抄、本规划要用到的规则：

- 定义层（`nat-05` 第 4.1 节与 5.2 节）：节点 id 必须匹配 `NODE_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/`；`human_confirm` 规范化后 `allow_return` 缺省 `true`、`on_timeout` 缺省 `"wait"`（取值 `"wait" | "fail" | "return"`）；`artifact_out.path_template` 必须是相对路径；前进边（不带 `branch` 的边与 `branch: "true"` 的边）构成的子图必须无环，环路只能经 `branch: "false"` 或 `branch: "return"` 的边闭合。
- 运行层（`nat-06` 第 4.2 节）：D3 `role_step.agent_id` 的含义是团队成员的 `member_id`，且该成员必须是 agent 成员；D5 `predicate` 的写法是 `<引用> <操作符> <字面量>` 或 `<引用> non_empty`，引用只允许 `last.output` 与 `<节点 id>.output`，操作符只允许 `contains`、`not_contains`、`==`、`!=`、`non_empty`，字面量只允许不带转义的双引号字符串；D7 批准沿默认出边继续，拒绝且有 `branch: "return"` 的边时沿退回边回到目标节点，拒绝且没有退回边时运行以 `returned` 结束；D8 `on_timeout` 的三个取值都不改变行为，运行一直等到有人决策或被取消；D11 运行在后台线程里执行，启动接口立即返回；D12 单个节点执行超时 600 秒、同一节点在一次运行里的尝试次数上限 5；D14 产物模板的占位符写成 `{{name}}`，`name` 只允许 `run_id`、`flow_id`、`date`。
- 接口（`nat-06` 第 4.1 节），本规划只调用下面这 7 个，路径、入参、响应原样照抄：

| 方法与路径 | 入参 | 成功响应 |
| --- | --- | --- |
| `GET /api/flows` | 查询参数 `team_id`（必填） | `{flows: [...]}` |
| `POST /api/flows` | 请求体 `{team_id, name, definition, description?, actor?}` | `{flow: {...}}` |
| `PATCH /api/flows/{flow_id}` | 请求体 `{team_id, name?, description?, definition?, actor?}`，`name`、`description`、`definition` 至少一项 | `{flow: {...}}` |
| `DELETE /api/flows/{flow_id}` | 查询参数 `team_id`（必填）、`actor?` | `{ok: true}` |
| `POST /api/flows/{flow_id}/runs` | 请求体 `{team_id, actor?}` | `{run: {...}}`，`status` 为 `running` |
| `GET /api/flows/runs/{run_id}` | 无 | `{run: {...}}` |
| `POST /api/flows/runs/{run_id}/decision` | 请求体 `{approved, comment?, actor?}` | `{run: {...}}` |
| `POST /api/flows/runs/{run_id}/cancel` | 请求体 `{actor?}` | `{run: {...}}`，`status` 为 `cancelled` |

- Flow 对象的键与顺序（共 8 个）：`flow_id, team_id, name, description, definition, created_by, created_at, updated_at`，其中 `definition` 是规范化后的定义（`version`、`nodes`、`edges`）。
- 运行记录对象（接口响应里的 `run`）的键与顺序（共 14 个）：`run_id`、`team_id`、`flow_id`、`flow_version`、`status`、`current_node_id`、`definition`、`node_runs`、`artifact_refs`、`returns`、`error`、`created_by`、`created_at`、`updated_at`。
  - `node_runs` 以节点 id 为键，每个值是 `{status, attempts, output_summary, started_at, ended_at, decision}`；`status` 取 `running` | `succeeded` | `rejected` | `failed` | `cancelled`；`decision` 只对 `human_confirm` 节点有值，形状 `{approved, comment, actor, at}`，其余为 `null`。
  - `artifact_refs` 是列表，元素形状 `{artifact_id, node_id, path, title}`。
  - `returns` 是列表，元素形状 `{from_node_id, to_node_id, reason, comment, at}`；`reason` 取 `"rejected"` 或 `"condition_false"`。
  - `error`：成功、退回、取消时为 `null`；失败时为 `{code, message, node_id}`。
  - `current_node_id`：`waiting_human` 时是该人工确认节点；`succeeded` 与 `returned` 时为 `null`；`failed` 与 `cancelled` 时是出事或被取消时所在的节点。
- 错误码（`nat-06` 第 4.1 节）原样照抄：

| HTTP | `detail` | 触发条件 |
| --- | --- | --- |
| 404 | `team_not_found` | 团队不存在 |
| 404 | `flow_not_found` | flow 不存在 |
| 404 | `flow_run_not_found` | 运行不存在 |
| 403 | `mentor_permission_denied` | 无权限 |
| 409 | `flow_run_not_waiting` | 对非 `waiting_human` 的运行决策，或重复决策 |
| 409 | `flow_run_not_active` | 取消已经结束的运行（`succeeded`、`failed`、`returned`、`cancelled`） |
| 409 | `flow_run_limit_reached` | 同时执行的运行数已到上限 8 |
| 422 | 对象 `{"code": <错误码>, "errors": [<消息>, ...]}` | 请求或定义不合法；`code` 取 `invalid_flow_payload`、`invalid_flow_definition`、`invalid_flow_predicate`、`invalid_flow_template`、`flow_agent_member_not_found` |
| 500 | `flow_storage_corrupt` | flow 文件或运行记录文件读不出来 |

### 4.1 本子规划定下的约定

以下约定都没有写在主规划或前序子规划里，由本规划定下，实施时照此写死。

**（1）前端开关。** 新增常量 `FLOW_CANVAS_ENTRY_ENABLED = true`，放在 `desktop/src/components/teams/flows/flow-flags.ts`。它与现有的 `TEAM_SPACE_ENTRY_ENABLED`（`desktop/src/components/teams/team-space-flags.ts`）是两个独立的常量：`TeamSpaceView` 本身只在 `TEAM_SPACE_ENTRY_ENABLED` 为 `true` 时被渲染（`desktop/src/App.tsx` 里的 `{mainView === "teams" && TEAM_SPACE_ENTRY_ENABLED ? <TeamSpaceView /> : null}`），所以视图里只判断 `FLOW_CANVAS_ENTRY_ENABLED`；它为 `false` 时不渲染「流程」区域，也不发任何 `/api/flows` 请求。

**（2）操作者与权限。** 所有带 `actor` 的请求都沿用团队空间的做法：请求体或查询参数里的 `actor` 固定取 `TEAM_SPACE_ACTOR`（即 `"local-owner"`，从 `../api` 引入）。编辑类控件（新建、保存、删除、添加或删除节点与边、试运行、取消运行）只在 `isAdmin(team, TEAM_SPACE_ACTOR)` 为 `true` 时显示；批准与拒绝按钮在运行进入 `waiting_human` 时显示，不另做权限判断，无权限时由后端返回 403，界面显示 `teams.error.forbidden`。

**（3）写出的定义。** 本规划写出的 `definition` 一律是 `{ version: "1.1.0", nodes, edges }`；节点写成 `{ id, type, name?, config }`，`name` 为空白时不输出这个键；边写成 `{ source, target }`，带分支时多一个 `branch` 键（取值 `"true"`、`"false"`、`"return"`）。`config` 里没有值的可选字段不输出。

**（4）新建流程时的初始定义。** 后端要求节点数为 1 至 20，所以新建流程必须带一个节点。新建表单里「一句话目标」留空时，定义为 `{"version":"1.1.0","nodes":[{"id":"start","type":"prompt","config":{"instruction":<teams.flows.starter.instruction 的文案>}}],"edges":[]}`；填了一句话目标时，定义取 `buildDraftDefinition` 的结果（见第（6）条）。

**（5）保存前的本地检查。** 只做三项，结果用 `{ key, count }` 表示，由界面翻译成文案：`emptyNodes`（`nodes.length === 0`）、`entryCount`（没有任何边以之为终点的节点数量不等于 1 时报出，`count` 为实际数量）、`danglingEdge`（`source` 或 `target` 不在节点 id 集合里的边，`count` 为这些边的数量）。三项全部通过才发 `POST` 或 `PATCH`；本地检查的错误与后端 422 的 `errors` 显示在同一个错误列表里，本地错误在前。

**（6）规则草稿的骨架（`buildDraftDefinition`，不调用模型）。**

- 输入：`goal`（去首尾空白后非空的一句话目标）、`agentMembers`（团队里 `member_kind === "agent"` 的成员）、`texts`（界面翻译后的文案）。
- 选岗位：照抄 `agenticx/team/assistant.py` 的 `select_roles` 在「仓库信号全部为假」时的结果：先放入 `tech-lead`，再对下表每个岗位，只要目标里命中它的任意一个关键词就放入；输出按表中从上到下的顺序。

| 岗位标识 | 关键词 |
| --- | --- |
| `product-manager` | 产品、需求、prd、用户故事、原型 |
| `tech-lead` | （固定入选） |
| `frontend-engineer` | 前端、页面、界面、ui、交互、组件、小程序、桌面端 |
| `backend-engineer` | 后端、服务端、接口、api、数据库、微服务、sdk、插件 |
| `api-designer` | 接口定义、openapi、swagger、契约、协议、graphql、proto |
| `test-engineer` | 测试、质量、用例、回归、缺陷、bug、验收 |
| `data-analyst` | 数据、指标、报表、统计、数仓、etl、看板、dashboard |
| `tech-writer` | 文档、手册、教程、知识库、faq、wiki |

- 关键词匹配照抄 `_match_keyword`：关键词只含 ASCII 字符时，在小写化后的目标上按 `(?<![a-z0-9])<关键词>(?![a-z0-9])` 匹配；否则按子串匹配。
- 选起草人：按上面选出的岗位顺序，找到第一个 `role_key` 等于该岗位标识的 agent 成员，记为「命中成员」，岗位名称取 `texts.roles[岗位标识]`；一个都没有命中时取 `agentMembers[0]`，岗位名称取它的 `role_name`，`role_name` 为空白时取 `texts.defaultRoleName`；团队里没有 agent 成员时没有起草人。
- 骨架固定为 4 个节点、4 条边：
  1. `collect`：`prompt`，`name` 取 `texts.collectName`，`config` 为 `{"instruction": <texts.collectInstruction 里的 {{goal}} 换成目标>}`。
  2. `draft`：有起草人时是 `role_step`，`config` 为 `{"agent_id": <起草人的 member_id>, "instruction": <texts.draftRoleInstruction 里的 {{role}} 换成岗位名称、{{goal}} 换成目标>, "output_contract": <texts.outputContract>}`；没有起草人时是 `prompt`，`config` 为 `{"instruction": <texts.draftPromptInstruction 里的 {{goal}} 换成目标>}`；两种情况的 `name` 都取 `texts.draftName`。
  3. `confirm`：`human_confirm`，`name` 取 `texts.confirmName`，`config` 为 `{"approver": "local-owner", "summary": <texts.confirmSummary>, "allow_return": true, "on_timeout": "wait"}`。
  4. `artifact`：`artifact_out`，`name` 取 `texts.artifactName`，`config` 为 `{"title_template": <texts.artifactTitle>, "path_template": "drafts/{{date}}/{{flow_id}}.md", "source_node": "draft"}`。
  5. 边依次为 `collect -> draft`（默认）、`draft -> confirm`（默认）、`confirm -> artifact`（默认）、`confirm -> draft`（`branch: "return"`）。
- 草稿生成后直接作为 `POST /api/flows` 的 `definition`；后端返回 422 时把 `detail.errors` 逐条显示在新建表单里，表单不关闭。

**（7）轮询。** 间隔 `FLOW_RUN_POLL_INTERVAL_MS = 1500`。启动运行、提交决策、取消运行这三个接口的响应都带 `run`，界面先用响应里的 `run` 更新画布，再从这一刻开始计时；每次到点调用 `GET /api/flows/runs/{run_id}`；上一次请求还没有返回时跳过这一次；`run.status` 进入 `succeeded`、`failed`、`returned`、`cancelled` 之一时停止计时；请求返回 404 `flow_run_not_found` 时停止计时并显示 `teams.flows.error.runMissing`；其它请求错误显示 `teams.flows.loadFailed` 并继续轮询。停止计时后到达的响应一律丢弃，不再更新界面。轮询在组件卸载时停止。

**（8）画布上的状态映射。** 没有运行记录时所有节点是 `pending`。有运行记录时：运行处于 `waiting_human` 且 `current_node_id` 等于该节点时是 `blocked`；否则看 `node_runs[节点 id].status`，`running` 对应 `running`，`succeeded` 对应 `done`，`rejected` 与 `failed` 对应 `failed`，`cancelled` 对应 `cancelled`，`node_runs` 里没有该节点时是 `pending`。

**（9）边的标识。** `flowEdgeKey(edge)` 返回 `${source}->${target}`，带 `branch` 时在后面加 `#${branch}`，与定义校验里判断重复边的写法一致；画布上边的 `id`、边列表里「移除这条边」按钮定位的键都用它。

**（10）文案键。** 全部放在 `workspace` 命名空间的 `teams.flows` 下，中英文各一份，键完全一致。键与文案见下面两个代码块，实施时原样写入 `desktop/locales/zh/workspace.json` 与 `desktop/locales/en/workspace.json`。

中文（`desktop/locales/zh/workspace.json`，`teams` 对象内，放在 `card` 之后）：

```json
"flows": {
  "title": "流程",
  "subtitle": "把团队的固定协作步骤画成流程：先在画布上编辑并试运行，运行到人工确认时会停下来等待决定。",
  "listTitle": "流程列表",
  "empty": "还没有流程。新建流程时填写一句话目标，会自动生成一份流程草稿。",
  "loadFailed": "流程数据加载失败",
  "reload": "重新加载",
  "unavailable": "流程接口不可用：Studio 没有提供流程接口（团队空间开关 AGX_TEAM_SPACE 已关闭，或当前 Studio 版本不包含流程接口）。团队空间的其它功能不受影响。",
  "readOnly": "当前操作者不是团队创建者，流程为只读。",
  "newFlow": "新建流程",
  "open": "打开",
  "delete": "删除流程",
  "deleteBody": "删除流程「{{name}}」？此操作无法撤销。",
  "created": "流程已创建",
  "deleted": "流程已删除",
  "form": {
    "name": "流程名称",
    "namePlaceholder": "例如：需求评审流程",
    "description": "描述",
    "goal": "一句话目标",
    "goalPlaceholder": "例如：为一个登录页面写需求说明并评审",
    "goalHint": "填写后会按目标里的关键词挑选岗位，生成「收集输入 → 起草 → 人工确认 → 产物」的草稿；留空则只创建一个起始节点。",
    "nameRequired": "请输入流程名称",
    "saving": "正在保存…"
  },
  "validationTitle": "流程定义未通过校验：",
  "saveFailed": "流程保存失败",
  "deleteFailed": "流程删除失败",
  "canvas": {
    "back": "返回流程列表",
    "save": "保存流程",
    "saved": "流程已保存",
    "dirty": "有未保存的修改",
    "startRun": "试运行",
    "cancelRun": "取消运行",
    "readOnlyHint": "当前为只读：可以查看流程与运行状态，不能修改，也不能启动运行。",
    "interveneUnsupported": "流程画布只用于查看与试运行：暂停、恢复、改派等运行干预操作在这里不可用。",
    "legend": "节点边框：灰色未开始，高亮执行中，琥珀色等待确认，绿色成功，红色失败或被拒绝，变浅已取消。"
  },
  "localError": {
    "emptyNodes": "至少需要一个节点。",
    "entryCount": "有且只能有一个没有入边的起点节点，实际有 {{count}} 个。",
    "danglingEdge": "有 {{count}} 条边的起点或终点不是现有节点，请先移除这些边。"
  },
  "starter": {
    "instruction": "描述这一步要做什么"
  },
  "draft": {
    "collectName": "收集输入",
    "collectInstruction": "围绕目标收集必要的输入与上下文：{{goal}}",
    "draftName": "起草",
    "draftRoleInstruction": "以{{role}}的身份，按目标起草一份可评审的草稿：{{goal}}",
    "draftPromptInstruction": "按目标起草一份可评审的草稿：{{goal}}",
    "outputContract": "一份可直接评审的草稿，区分事实、假设、风险与待确认项",
    "confirmName": "人工确认",
    "confirmSummary": "请确认草稿是否可以整理成产物。",
    "artifactName": "产物",
    "artifactTitle": "草稿 {{date}}",
    "defaultRoleName": "团队成员",
    "roles": {
      "product-manager": "产品经理",
      "tech-lead": "技术负责人",
      "frontend-engineer": "前端工程师",
      "backend-engineer": "后端工程师",
      "api-designer": "接口设计师",
      "test-engineer": "测试工程师",
      "data-analyst": "数据分析师",
      "tech-writer": "文档工程师"
    }
  },
  "node": {
    "addTitle": "添加节点",
    "editTitle": "节点配置",
    "selectPrompt": "在画布上点击一个节点，查看或修改它的配置。",
    "type": "节点类型",
    "id": "节点 ID",
    "idHint": "小写字母开头，只能包含小写字母、数字、下划线和连字符，最长 64 个字符。",
    "name": "节点名称",
    "instruction": "指令",
    "agentId": "负责成员",
    "agentNone": "团队里还没有数字专家成员，不能添加角色步骤。",
    "inputRefs": "输入引用",
    "inputRefsHint": "填节点 ID，多个用逗号分隔，可以留空。",
    "outputContract": "输出约定",
    "approver": "确认人",
    "summary": "确认说明",
    "allowReturn": "拒绝时允许退回",
    "onTimeout": "等待超时后的行为",
    "predicate": "判断条件",
    "predicateHint": "写成「引用 操作符 值」，例如 last.output contains \"ready\"；引用可用 last.output 或某个节点 ID 加 .output。",
    "trueTarget": "条件为真时走向",
    "falseTarget": "条件为假时走向",
    "titleTemplate": "产物标题模板",
    "pathTemplate": "产物路径模板",
    "templateHint": "占位符只能用 {{run_id}}、{{flow_id}}、{{date}}；路径必须是相对路径。",
    "sourceNode": "产物来源节点",
    "add": "添加",
    "apply": "应用修改",
    "delete": "删除节点",
    "idRequired": "节点 ID 不能为空，且要符合格式要求。",
    "idTaken": "节点 ID「{{id}}」已被使用。",
    "pickNode": "选择节点",
    "typeNames": { "prompt": "模型步骤", "role_step": "角色步骤", "human_confirm": "人工确认", "condition": "条件判断", "artifact_out": "产物输出" },
    "timeoutNames": { "wait": "继续等待", "fail": "运行失败", "return": "退回" }
  },
  "edge": {
    "title": "边",
    "none": "还没有边。",
    "addTitle": "添加边",
    "source": "起点",
    "target": "终点",
    "branch": "分支",
    "add": "添加",
    "remove": "移除这条边",
    "pickNode": "选择节点",
    "branchNames": { "default": "默认", "true": "真", "false": "假", "return": "退回" }
  },
  "run": {
    "title": "试运行",
    "idle": "还没有运行记录。点击「试运行」会按已保存的流程启动一次运行。",
    "status": "状态",
    "currentNode": "当前节点",
    "statusNames": { "running": "执行中", "waiting_human": "等待确认", "succeeded": "已成功", "failed": "已失败", "returned": "已退回", "cancelled": "已取消" },
    "nodeStatusNames": { "running": "执行中", "succeeded": "成功", "rejected": "被拒绝", "failed": "失败", "cancelled": "已取消" },
    "nodeTitle": "节点结果",
    "attempts": "第 {{count}} 次执行",
    "decisionTitle": "需要人工确认",
    "decisionBody": "节点「{{node}}」在等待你的决定。",
    "decisionOpen": "去确认",
    "approve": "批准",
    "reject": "拒绝",
    "later": "稍后处理",
    "comment": "备注",
    "commentPlaceholder": "可选",
    "artifacts": "产物",
    "noArtifacts": "这次运行没有产生产物。",
    "returns": "退回记录",
    "returnsNone": "没有退回记录。",
    "failed": "运行失败：{{message}}",
    "startFailed": "启动运行失败",
    "cancelFailed": "取消运行失败",
    "decisionFailed": "提交决定失败"
  },
  "error": {
    "flowMissing": "该流程已不存在。",
    "runMissing": "这次运行已不存在。",
    "notWaiting": "这次运行已不在等待确认的状态，可能已被处理；已刷新运行状态。",
    "notActive": "这次运行已经结束，无法取消。",
    "limitReached": "同时运行的流程已到上限（8 个），请等其它运行结束后再试。",
    "storage": "流程数据文件损坏，无法读取。"
  }
}
```

英文（`desktop/locales/en/workspace.json`，同样的位置，键与上面逐一对应）：

```json
"flows": {
  "title": "Flows",
  "subtitle": "Turn the team's repeatable collaboration steps into a flow: edit it on the canvas and try a run; the run pauses at each human confirmation.",
  "listTitle": "Flow list",
  "empty": "No flows yet. Fill in a one-sentence goal when creating a flow and a draft flow is generated for you.",
  "loadFailed": "Failed to load flow data",
  "reload": "Reload",
  "unavailable": "Flow API unavailable: Studio does not expose the flow API (the team space switch AGX_TEAM_SPACE is off, or this Studio version has no flow API). Other team space features are not affected.",
  "readOnly": "You are not the team creator, so flows are read-only.",
  "newFlow": "New flow",
  "open": "Open",
  "delete": "Delete flow",
  "deleteBody": "Delete the flow \"{{name}}\"? This cannot be undone.",
  "created": "Flow created",
  "deleted": "Flow deleted",
  "form": {
    "name": "Flow name",
    "namePlaceholder": "For example: Requirement review flow",
    "description": "Description",
    "goal": "One-sentence goal",
    "goalPlaceholder": "For example: Write and review a requirement note for a login page",
    "goalHint": "When filled in, roles are picked by the keywords in the goal and a draft is generated as: collect inputs, draft, human confirmation, artifact. Leave it empty to create a single start node.",
    "nameRequired": "Enter a flow name",
    "saving": "Saving…"
  },
  "validationTitle": "The flow definition failed validation:",
  "saveFailed": "Failed to save the flow",
  "deleteFailed": "Failed to delete the flow",
  "canvas": {
    "back": "Back to flow list",
    "save": "Save flow",
    "saved": "Flow saved",
    "dirty": "Unsaved changes",
    "startRun": "Try run",
    "cancelRun": "Cancel run",
    "readOnlyHint": "Read-only: you can view the flow and run status, but cannot edit it or start a run.",
    "interveneUnsupported": "The flow canvas is for viewing and trial runs only: run interventions such as pause, resume and reassign are not available here.",
    "legend": "Node border: grey not started, highlighted running, amber waiting for confirmation, green succeeded, red failed or rejected, faded cancelled."
  },
  "localError": {
    "emptyNodes": "At least one node is required.",
    "entryCount": "There must be exactly one start node with no incoming edge; found {{count}}.",
    "danglingEdge": "{{count}} edges start or end at a node that does not exist. Remove them first."
  },
  "starter": {
    "instruction": "Describe what this step does"
  },
  "draft": {
    "collectName": "Collect inputs",
    "collectInstruction": "Gather the inputs and context needed for this goal: {{goal}}",
    "draftName": "Draft",
    "draftRoleInstruction": "As the {{role}}, write a reviewable draft for this goal: {{goal}}",
    "draftPromptInstruction": "Write a reviewable draft for this goal: {{goal}}",
    "outputContract": "A reviewable draft that separates facts, assumptions, risks and open questions",
    "confirmName": "Human confirmation",
    "confirmSummary": "Confirm whether the draft can be turned into an artifact.",
    "artifactName": "Artifact",
    "artifactTitle": "Draft {{date}}",
    "defaultRoleName": "Team member",
    "roles": {
      "product-manager": "Product Manager",
      "tech-lead": "Tech Lead",
      "frontend-engineer": "Frontend Engineer",
      "backend-engineer": "Backend Engineer",
      "api-designer": "API Designer",
      "test-engineer": "Test Engineer",
      "data-analyst": "Data Analyst",
      "tech-writer": "Technical Writer"
    }
  },
  "node": {
    "addTitle": "Add node",
    "editTitle": "Node settings",
    "selectPrompt": "Click a node on the canvas to view or edit its settings.",
    "type": "Node type",
    "id": "Node ID",
    "idHint": "Starts with a lowercase letter; lowercase letters, digits, underscores and hyphens only; up to 64 characters.",
    "name": "Node name",
    "instruction": "Instruction",
    "agentId": "Owner member",
    "agentNone": "The team has no digital expert member yet, so a role step cannot be added.",
    "inputRefs": "Input references",
    "inputRefsHint": "Node IDs separated by commas; may be empty.",
    "outputContract": "Output contract",
    "approver": "Approver",
    "summary": "Confirmation note",
    "allowReturn": "Allow return on rejection",
    "onTimeout": "Behavior after waiting times out",
    "predicate": "Condition",
    "predicateHint": "Write it as: reference operator value, for example last.output contains \"ready\". The reference is last.output or a node ID followed by .output.",
    "trueTarget": "Go to when true",
    "falseTarget": "Go to when false",
    "titleTemplate": "Artifact title template",
    "pathTemplate": "Artifact path template",
    "templateHint": "Placeholders may only be {{run_id}}, {{flow_id}} and {{date}}; the path must be relative.",
    "sourceNode": "Artifact source node",
    "add": "Add",
    "apply": "Apply changes",
    "delete": "Delete node",
    "idRequired": "The node ID cannot be empty and must follow the required format.",
    "idTaken": "The node ID \"{{id}}\" is already in use.",
    "pickNode": "Select a node",
    "typeNames": { "prompt": "Model step", "role_step": "Role step", "human_confirm": "Human confirmation", "condition": "Condition", "artifact_out": "Artifact output" },
    "timeoutNames": { "wait": "Keep waiting", "fail": "Fail the run", "return": "Return" }
  },
  "edge": {
    "title": "Edges",
    "none": "No edges yet.",
    "addTitle": "Add edge",
    "source": "Source",
    "target": "Target",
    "branch": "Branch",
    "add": "Add",
    "remove": "Remove this edge",
    "pickNode": "Select a node",
    "branchNames": { "default": "Default", "true": "True", "false": "False", "return": "Return" }
  },
  "run": {
    "title": "Trial run",
    "idle": "No run yet. Click \"Try run\" to start a run from the saved flow.",
    "status": "Status",
    "currentNode": "Current node",
    "statusNames": { "running": "Running", "waiting_human": "Waiting for confirmation", "succeeded": "Succeeded", "failed": "Failed", "returned": "Returned", "cancelled": "Cancelled" },
    "nodeStatusNames": { "running": "Running", "succeeded": "Succeeded", "rejected": "Rejected", "failed": "Failed", "cancelled": "Cancelled" },
    "nodeTitle": "Node results",
    "attempts": "Attempt {{count}}",
    "decisionTitle": "Human confirmation needed",
    "decisionBody": "Node \"{{node}}\" is waiting for your decision.",
    "decisionOpen": "Review",
    "approve": "Approve",
    "reject": "Reject",
    "later": "Decide later",
    "comment": "Comment",
    "commentPlaceholder": "Optional",
    "artifacts": "Artifacts",
    "noArtifacts": "This run produced no artifacts.",
    "returns": "Returns",
    "returnsNone": "No returns.",
    "failed": "Run failed: {{message}}",
    "startFailed": "Failed to start the run",
    "cancelFailed": "Failed to cancel the run",
    "decisionFailed": "Failed to submit the decision"
  },
  "error": {
    "flowMissing": "This flow no longer exists.",
    "runMissing": "This run no longer exists.",
    "notWaiting": "This run is no longer waiting for confirmation and may already have been handled; the run status has been refreshed.",
    "notActive": "This run has already ended and cannot be cancelled.",
    "limitReached": "The limit of concurrent flows (8) has been reached. Wait for other runs to end and try again.",
    "storage": "The flow data file is corrupted and cannot be read."
  }
}
```

通过查表得到的键（代码里不会出现完整的 `t("teams.flows.…")` 字面量），与上面两张表一一对应：`teams.flows.draft.roles.<岗位标识>`（8 个）、`teams.flows.node.typeNames.<节点类型>`（5 个）、`teams.flows.node.timeoutNames.<取值>`（3 个）、`teams.flows.edge.branchNames.<取值>`（4 个）、`teams.flows.run.statusNames.<状态>`（6 个）、`teams.flows.run.nodeStatusNames.<状态>`（5 个）、`teams.flows.localError.<key>`（3 个）。这些键登记在 `flows-i18n.test.ts` 的 `LOOKUP_TABLE_KEYS` 里检查。

## 5. 改动清单

除 5.1 与 5.2 是修改既有文件外，其余都是新文件，「改之前」为空。新文件的骨架只列出导出的符号、签名与关键语句，界面部分用伪代码表示，类名沿用 `desktop/src/components/teams/styles.ts` 里导出的 `PRIMARY_BUTTON_CLASS`、`SECONDARY_BUTTON_CLASS`、`DANGER_BUTTON_CLASS`、`SMALL_BUTTON_CLASS`、`FIELD_CLASS`、`MODAL_PANEL_CLASS`，弹窗用 `desktop/src/components/ds/Modal.tsx` 的 `Modal`，区块用 `desktop/src/components/ds/Panel.tsx` 的 `Panel`。

### 5.1 `desktop/src/components/teams/TeamSpaceView.tsx`（唯一的既有代码改动）

- 位置：import 块里成员面板那一行，锚点 `import { TeamMembersPanel, type TeamNotice } from "./TeamMembersPanel";`（起草时第 29 行）。
- 改之前：这一行之后直接是 `import {` 引入 `./styles` 的那一组。
- 改之后：在锚点行后面加两行（原因：流程区域是 `TeamMembersPanel` 之后的一个同级区块，开关常量放在新目录里，不改动 `team-space-flags.ts`）：
  ```ts
  import { TeamFlowsPanel } from "./flows/TeamFlowsPanel";
  import { FLOW_CANVAS_ENTRY_ENABLED } from "./flows/flow-flags";
  ```
- 位置：团队详情区块里成员面板的结尾，锚点是从 `<TeamMembersPanel` 开始到 `onMemberRemoved={handleMemberRemoved}` 再到 `/>` 的这一段（起草时第 394-404 行），它的后面紧跟 `</div>` 与 `) : null}`。
- 改之前：
  ```tsx
                    onMemberRemoved={handleMemberRemoved}
                  />
                </div>
              ) : null}
  ```
- 改之后（原因：入口放在已有的团队空间视图里，不新增侧边栏主导航；开关关闭时不渲染组件，也就不会发请求）：
  ```tsx
                    onMemberRemoved={handleMemberRemoved}
                  />
                  {FLOW_CANVAS_ENTRY_ENABLED ? (
                    <TeamFlowsPanel
                      key={currentTeam.id}
                      team={currentTeam}
                      members={detail.members}
                      onNotice={setNotice}
                    />
                  ) : null}
                </div>
              ) : null}
  ```
- `TeamSpaceView` 的其它代码一行不改：不新增状态，不改 `handleError`、`refreshDetail`、`setNotice` 的定义。

### 5.2 `desktop/locales/zh/workspace.json` 与 `desktop/locales/en/workspace.json`

- 位置：`teams` 对象的结尾，锚点是 `card` 对象里 `"field": {` 这一小块的收尾：`"brains": "知识库"`（英文是 `"brains": "Brains"`）、`      }`、`    }`，紧接着的下一行是 `  },`，再下一行是 `  "automation": {`（起草时第 618-622 行）。
- 改之前：`    }` 之后直接是 `  },`，`teams` 对象里没有 `flows`。
- 改之后：把关闭 `card` 的 `    }` 改成 `    },`，在它与 `  },` 之间插入 4.1 第（10）条给出的 `flows` 对象（中文文件用中文那份，英文文件用英文那份）。原因：文案全部放在 `teams` 下，既有的 `teamsKeysAlignBetweenZhAndEn`（`team-space-i18n.test.ts`）与 `keeps zh and en keys aligned for every namespace`（`desktop/src/i18n/message-parity.test.ts`）要求两份文件的键一致。
- 两份文件里 `flows` 之外的任何键都不改。

### 5.3 `desktop/src/components/teams/flows/flow-flags.ts`（新文件）

```ts
/** 流程区域开关：为 false 时不渲染团队空间里的「流程」区域，也不发 /api/flows 请求。 */
export const FLOW_CANVAS_ENTRY_ENABLED = true;
```

### 5.4 `desktop/src/components/teams/flows/flow-types.ts`（新文件）

```ts
export type FlowNodeType = "prompt" | "role_step" | "human_confirm" | "condition" | "artifact_out";
export type FlowEdgeBranch = "true" | "false" | "return";
export type FlowNode = { id: string; type: FlowNodeType; name?: string; config: Record<string, unknown> };
export type FlowEdge = { source: string; target: string; branch?: FlowEdgeBranch };
export type FlowDefinition = { version: "1.1.0"; nodes: FlowNode[]; edges: FlowEdge[] };
export type Flow = { flow_id: string; team_id: string; name: string; description: string; definition: FlowDefinition; created_by: string; created_at: string; updated_at: string };
export type FlowRunStatus = "running" | "waiting_human" | "succeeded" | "failed" | "returned" | "cancelled";
export type FlowNodeRunStatus = "running" | "succeeded" | "rejected" | "failed" | "cancelled";
export type FlowDecision = { approved: boolean; comment: string; actor: string; at: string };
export type FlowNodeRun = { status: FlowNodeRunStatus; attempts: number; output_summary: string | null; started_at: string | null; ended_at: string | null; decision: FlowDecision | null };
export type FlowArtifactRef = { artifact_id: string; node_id: string; path: string; title: string };
export type FlowReturn = { from_node_id: string; to_node_id: string | null; reason: "rejected" | "condition_false"; comment: string; at: string };
export type FlowRunError = { code: string; message: string; node_id: string | null };
export type FlowRun = { run_id: string; team_id: string; flow_id: string; flow_version: string; status: FlowRunStatus; current_node_id: string | null; definition: FlowDefinition; node_runs: Record<string, FlowNodeRun>; artifact_refs: FlowArtifactRef[]; returns: FlowReturn[]; error: FlowRunError | null; created_by: string; created_at: string; updated_at: string };
```

### 5.5 `desktop/src/components/teams/flows/api.ts`（新文件）

请求封装照 `../api.ts` 的 `request` 写法重写一份，不复用它没有导出的 `authHeaders` 与 `readErrorDetail`；原因是 422 的 `detail` 是对象 `{code, errors}`，`TeamApiError` 只有一个字符串 `detail`，装不下逐条的错误。

```ts
import { studioFetch } from "../../../utils/studio-fetch";
import { TEAM_SPACE_ACTOR } from "../api";
import type { Flow, FlowRun } from "./flow-types";

export class FlowApiError extends Error {
  readonly status: number;
  /** 字符串 detail；detail 是对象时取它的 code。 */
  readonly detail: string;
  /** 422 对象 detail 里的 code，其它情况为 null。 */
  readonly code: string | null;
  /** 422 对象 detail 里的 errors，或 FastAPI 数组 detail 里的 msg；其它情况为空数组。 */
  readonly errors: string[];
  constructor(status: number, detail: string, code: string | null, errors: string[]) { /* super(`HTTP ${status}: ${detail}`); this.name = "FlowApiError"; 逐个赋值 */ }
}
export function isFlowApiError(x: unknown): x is FlowApiError { return x instanceof FlowApiError; }
const DATA_NOT_FOUND = new Set(["team_not_found", "flow_not_found", "flow_run_not_found"]);
export function isFlowRouteMissing(x: unknown): boolean { return isFlowApiError(x) && x.status === 404 && !DATA_NOT_FOUND.has(x.detail); }
export function isFlowForbidden(x: unknown): boolean { return isFlowApiError(x) && x.status === 403 && x.detail === "mentor_permission_denied"; }
export function isTeamNotFound(x: unknown): boolean { return isFlowApiError(x) && x.detail === "team_not_found"; }
export function isFlowNotFound(x: unknown): boolean { return isFlowApiError(x) && x.detail === "flow_not_found"; }
export function isFlowRunNotFound(x: unknown): boolean { return isFlowApiError(x) && x.detail === "flow_run_not_found"; }
export function isFlowRunNotWaiting(x: unknown): boolean { return isFlowApiError(x) && x.status === 409 && x.detail === "flow_run_not_waiting"; }
export function isFlowRunNotActive(x: unknown): boolean { return isFlowApiError(x) && x.status === 409 && x.detail === "flow_run_not_active"; }
export function isFlowRunLimitReached(x: unknown): boolean { return isFlowApiError(x) && x.status === 409 && x.detail === "flow_run_limit_reached"; }

async function authHeaders(apiToken: string): Promise<HeadersInit> { /* 与 ../api.ts 的 authHeaders 相同：有 apiToken 用它，否则 await window.agenticxDesktop.getApiAuthToken()，放进 x-agx-desktop-token */ }
async function readError(resp: Response): Promise<FlowApiError> {
  // 读 resp.json()，取 detail：
  // 1) detail 是对象且带 code 字段 → new FlowApiError(resp.status, String(detail.code), String(detail.code), detail.errors 逐项转字符串)
  // 2) detail 是非空字符串 → new FlowApiError(resp.status, detail.trim(), null, [])
  // 3) detail 是数组 → 每项取字符串或它的 msg，用「；」拼接成 detail，同时作为 errors
  // 4) 其它 → new FlowApiError(resp.status, resp.statusText || `HTTP ${resp.status}`, null, [])
}
async function request<T>(apiToken: string, path: string, init: RequestInit = {}): Promise<T> {
  const resp = await studioFetch(path, { ...init, apiToken, headers: await authHeaders(apiToken) });
  if (!resp.ok) throw await readError(resp);
  return (await resp.json()) as T;
}
function flowPath(flowId: string): string { return `/api/flows/${encodeURIComponent(flowId)}`; }

export async function listFlows(apiToken: string, teamId: string): Promise<Flow[]> { /* GET `/api/flows?team_id=${encodeURIComponent(teamId)}`，返回 body.flows ?? [] */ }
export async function createFlow(apiToken: string, body: { team_id: string; name: string; description?: string; definition: FlowDefinition }): Promise<Flow> { /* POST `/api/flows`，body 为 { ...body, actor: TEAM_SPACE_ACTOR }，返回 response.flow */ }
export async function updateFlow(apiToken: string, flowId: string, patch: { team_id: string; definition: FlowDefinition }): Promise<Flow> { /* PATCH flowPath(flowId)，body 为 { ...patch, actor: TEAM_SPACE_ACTOR }，返回 response.flow */ }
export async function deleteFlow(apiToken: string, teamId: string, flowId: string): Promise<void> { /* DELETE `${flowPath(flowId)}?team_id=${encodeURIComponent(teamId)}&actor=${TEAM_SPACE_ACTOR}` */ }
export async function startFlowRun(apiToken: string, teamId: string, flowId: string): Promise<FlowRun> { /* POST `${flowPath(flowId)}/runs`，body 为 { team_id, actor: TEAM_SPACE_ACTOR }，返回 response.run */ }
export async function getFlowRun(apiToken: string, runId: string): Promise<FlowRun> { /* GET `/api/flows/runs/${encodeURIComponent(runId)}`，返回 response.run */ }
export async function decideFlowRun(apiToken: string, runId: string, body: { approved: boolean; comment?: string }): Promise<FlowRun> { /* POST `/api/flows/runs/${encodeURIComponent(runId)}/decision`，body 为 { approved, comment?, actor: TEAM_SPACE_ACTOR }（comment 为空白时不带这个键），返回 response.run */ }
export async function cancelFlowRun(apiToken: string, runId: string): Promise<FlowRun> { /* POST `/api/flows/runs/${encodeURIComponent(runId)}/cancel`，body 为 { actor: TEAM_SPACE_ACTOR }，返回 response.run */ }

/** 把接口错误翻译成界面文案，顺序固定：权限 → 数据不存在 → 运行状态冲突 → 数据损坏 → 其它接口错误 → 非接口错误。 */
export function flowErrorText(err: unknown, t: (key: string, options?: Record<string, unknown>) => string): string {
  if (isFlowForbidden(err)) return t("teams.error.forbidden");
  if (isTeamNotFound(err)) return t("teams.teamMissing");
  if (isFlowNotFound(err)) return t("teams.flows.error.flowMissing");
  if (isFlowRunNotFound(err)) return t("teams.flows.error.runMissing");
  if (isFlowRunNotWaiting(err)) return t("teams.flows.error.notWaiting");
  if (isFlowRunNotActive(err)) return t("teams.flows.error.notActive");
  if (isFlowRunLimitReached(err)) return t("teams.flows.error.limitReached");
  if (isFlowApiError(err) && err.detail === "flow_storage_corrupt") return t("teams.flows.error.storage");
  if (isFlowApiError(err)) return err.detail;
  return err instanceof Error ? err.message : String(err);
}
```

### 5.6 `desktop/src/components/teams/flows/flow-editor.ts`（新文件，纯函数）

```ts
import type { FlowDefinition, FlowEdge, FlowEdgeBranch, FlowNode, FlowNodeType } from "./flow-types";

export const NODE_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;
export const FLOW_NODE_TYPES: readonly FlowNodeType[] = ["prompt", "role_step", "human_confirm", "condition", "artifact_out"];

/** 添加节点与编辑节点共用的表单状态：所有字段都是字符串或布尔值，便于受控输入。 */
export type NodeFormState = {
  id: string; type: FlowNodeType; name: string;
  instruction: string; agentId: string; inputRefs: string; outputContract: string;
  approver: string; summary: string; allowReturn: boolean; onTimeout: "wait" | "fail" | "return";
  predicate: string; trueTarget: string; falseTarget: string;
  titleTemplate: string; pathTemplate: string; sourceNode: string;
};
export function emptyNodeForm(type: FlowNodeType): NodeFormState { /* 除 approver 为 "local-owner"、allowReturn 为 true、onTimeout 为 "wait" 外，其余都是空字符串或传入的 type */ }
export function nodeToForm(node: FlowNode): NodeFormState { /* 从 node.config 读回各字段；inputRefs 用逗号加空格连接；config 里没有的键取 emptyNodeForm 的缺省值 */ }
/** 按节点类型生成 config，可选项为空白时不输出这个键；name 为空白时节点不带 name。 */
export function formToNode(form: NodeFormState): FlowNode {
  // prompt        → { instruction }
  // role_step     → { agent_id, instruction, input_refs?（按逗号切开、去首尾空白、去掉空项）, output_contract? }
  // human_confirm → { approver, summary?, allow_return: form.allowReturn, on_timeout: form.onTimeout }
  // condition     → { predicate, true_target, false_target }
  // artifact_out  → { title_template, path_template, source_node }
}
export function nextNodeId(definition: FlowDefinition): string { /* 从 node_1 起找第一个没被占用的 id */ }
export function addNode(definition: FlowDefinition, node: FlowNode): FlowDefinition { /* nodes 末尾追加 */ }
export function updateNode(definition: FlowDefinition, nodeId: string, node: FlowNode): FlowDefinition { /* 用 node 替换 id 等于 nodeId 的节点，顺序不变；返回新的 FlowDefinition */ }
export function removeNode(definition: FlowDefinition, nodeId: string): FlowDefinition { /* 去掉该节点，同时去掉 source 或 target 等于它的边 */ }
export function flowEdgeKey(edge: FlowEdge): string { /* `${edge.source}->${edge.target}`，带 branch 时加 `#${edge.branch}` */ }
export type EdgeFormState = { source: string; target: string; branch: "" | FlowEdgeBranch };
export function formToEdge(form: EdgeFormState): FlowEdge { /* branch 为空串时不带 branch 键 */ }
export function addEdge(definition: FlowDefinition, edge: FlowEdge): FlowDefinition { /* edges 末尾追加 */ }
export function removeEdge(definition: FlowDefinition, edgeKey: string): FlowDefinition { /* 去掉 flowEdgeKey(edge) === edgeKey 的边 */ }
export type LocalError = { key: "emptyNodes" | "entryCount" | "danglingEdge"; count: number };
export function validateLocal(definition: FlowDefinition): LocalError[] { /* 4.1 第（5）条的三项检查，顺序固定 */ }
export function definitionEquals(a: FlowDefinition, b: FlowDefinition): boolean { /* JSON.stringify(a) === JSON.stringify(b) */ }
```

### 5.7 `desktop/src/components/teams/flows/flow-draft.ts`（新文件，纯函数，规则草稿）

```ts
import type { FlowDefinition } from "./flow-types";

export const DRAFT_ROLE_KEYWORDS: ReadonlyArray<{ role_key: string; keywords: readonly string[] }> = [
  { role_key: "product-manager", keywords: ["产品", "需求", "prd", "用户故事", "原型"] },
  { role_key: "tech-lead", keywords: [] },
  { role_key: "frontend-engineer", keywords: ["前端", "页面", "界面", "ui", "交互", "组件", "小程序", "桌面端"] },
  { role_key: "backend-engineer", keywords: ["后端", "服务端", "接口", "api", "数据库", "微服务", "sdk", "插件"] },
  { role_key: "api-designer", keywords: ["接口定义", "openapi", "swagger", "契约", "协议", "graphql", "proto"] },
  { role_key: "test-engineer", keywords: ["测试", "质量", "用例", "回归", "缺陷", "bug", "验收"] },
  { role_key: "data-analyst", keywords: ["数据", "指标", "报表", "统计", "数仓", "etl", "看板", "dashboard"] },
  { role_key: "tech-writer", keywords: ["文档", "手册", "教程", "知识库", "faq", "wiki"] },
];
export function matchDraftKeyword(keyword: string, goalLower: string): boolean { /* 与 assistant._match_keyword 相同：ASCII 关键词用 (?<![a-z0-9])kw(?![a-z0-9])，否则子串 */ }
export function selectDraftRoles(goal: string): string[] { /* tech-lead 固定入选，其余按关键词；按 DRAFT_ROLE_KEYWORDS 的顺序输出 */ }
export type DraftTexts = {
  collectName: string; collectInstruction: string; draftName: string; draftRoleInstruction: string;
  draftPromptInstruction: string; outputContract: string; confirmName: string; confirmSummary: string;
  artifactName: string; artifactTitle: string; defaultRoleName: string; roles: Record<string, string>;
};
export function buildDraftDefinition(args: {
  goal: string;
  agentMembers: ReadonlyArray<{ member_id: string; role_key: string; role_name: string }>;
  texts: DraftTexts;
}): FlowDefinition { /* 4.1 第（6）条的 4 个节点与 4 条边；goal 去首尾空白后为空时抛出 RangeError("goal is required") */ }
```

`{{goal}}` 与 `{{role}}` 的替换写成一个小函数 `fill(text, values)`：把 `{{key}}` 换成 `values[key]`，不做 HTML 转义。

### 5.8 `desktop/src/components/teams/flows/flow-graph.ts`（新文件，纯函数，定义到画布数据的映射）

```ts
import type { GraphEdgeSnapshot, GraphNodeSnapshot, GraphNodeStatus, PaneGraphState } from "../../graph/graph-types";
import { flowEdgeKey } from "./flow-editor";
import type { FlowDefinition, FlowNode, FlowRun } from "./flow-types";

/** 4.1 第（8）条。 */
export function flowNodeStatus(run: FlowRun | null, nodeId: string): GraphNodeStatus { /* pending / blocked / running / done / failed / cancelled */ }
/** 画布卡片标题：「节点名称或 id · 节点类型」，例如「起草 · role_step」。 */
export function flowNodeLabel(node: FlowNode): string { /* `${node.name?.trim() || node.id} · ${node.type}` */ }
export function toPaneGraphState(args: { definition: FlowDefinition; run: FlowRun | null; selectedNodeId: string | null }): PaneGraphState {
  // nodes：以节点 id 为键，值为 { id, kind: node.type, label: flowNodeLabel(node), status: flowNodeStatus(run, node.id), view_role: "task", meta: { name: node.name ?? "" } }
  // edges：每条边为 { id: flowEdgeKey(edge), kind: 终点节点类型是 artifact_out 时为 "artifact"，否则为 "depends", source, target, label: edge.branch ?? undefined, meta: {} }
  // 其余键：runId: run?.run_id ?? null，version: 0，status: run?.status ?? ""，projection: null，pulseEdges: {}，
  //         selectedNodeIds: selectedNodeId ? [selectedNodeId] : []，lastError: null，toolStepsByNode: {}
}
```

### 5.9 `desktop/src/components/teams/flows/run-poller.ts`（新文件，轮询器）

```ts
import type { FlowRun, FlowRunStatus } from "./flow-types";

export const FLOW_RUN_POLL_INTERVAL_MS = 1500;
export const FLOW_RUN_TERMINAL_STATUSES: ReadonlySet<FlowRunStatus> = new Set(["succeeded", "failed", "returned", "cancelled"]);
export function isFlowRunTerminal(run: FlowRun): boolean { return FLOW_RUN_TERMINAL_STATUSES.has(run.status); }

export type RunPollerOptions = {
  fetchRun: (runId: string) => Promise<FlowRun>;
  onRun: (run: FlowRun) => void;
  onError: (err: unknown) => void;
  intervalMs?: number;
  setInterval?: (handler: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
};
export type RunPoller = { start: (run: FlowRun) => void; stop: () => void; isActive: () => boolean };
export function createRunPoller(options: RunPollerOptions): RunPoller {
  // 内部状态：handle（定时器句柄，初始 null）、generation（整数，初始 0）、inFlight（布尔，初始 false）、runId（字符串）
  // start(run)：先调 stop()；runId = run.run_id；记下当前 generation；调用 options.onRun(run)；
  //            isFlowRunTerminal(run) 为真时直接返回；否则 handle = setInterval(tick, intervalMs)
  // tick：inFlight 为真时直接返回；inFlight = true；记下当前 generation；
  //       成功：generation 没变才调用 options.onRun(run)，随后 run 是终态时调用 stop()
  //       失败：generation 没变才调用 options.onError(err)，err 满足「404 且 detail 为 flow_run_not_found」时调用 stop()
  //       finally：inFlight = false
  // stop()：generation 加 1；handle 不为 null 时调 clearInterval(handle)，handle 置回 null
  // isActive()：handle !== null
}
```

定时器通过参数注入（缺省用 `window.setInterval` 与 `window.clearInterval`），测试里用自己写的假时钟，不依赖 vitest 的假定时器。

### 5.10 `desktop/src/components/teams/flows/useFlowRun.ts`（新文件，Hook）

```ts
import { useEffect, useRef, useState } from "react";
import { getFlowRun, isFlowRunNotFound } from "./api";
import { createRunPoller, type RunPoller } from "./run-poller";
import type { FlowRun } from "./flow-types";

export type FlowRunErrorKey = "runMissing" | "loadFailed";
export type FlowRunState = {
  run: FlowRun | null;
  /** 轮询出错时的文案键：runMissing 对应 teams.flows.error.runMissing，loadFailed 对应 teams.flows.loadFailed。 */
  errorKey: FlowRunErrorKey | null;
  /** 用接口返回的 run 更新界面并重新开始计时；run 是终态时只更新界面。 */
  track: (run: FlowRun) => void;
  /** 停止计时并清空运行记录（切换流程或返回列表时调用）。 */
  reset: () => void;
};
export function useFlowRun(apiToken: string): FlowRunState {
  // state：run（初值 null）、errorKey（初值 null）
  // useRef 保存 pollerRef（初值 null）；第一次渲染时为 null 就创建：
  //   createRunPoller({ fetchRun: (runId) => getFlowRun(apiToken, runId),
  //                     onRun: (next) => { setRun(next); setErrorKey(null); },
  //                     onError: (err) => setErrorKey(isFlowRunNotFound(err) ? "runMissing" : "loadFailed") })
  // useEffect(() => () => pollerRef.current?.stop(), [])   // 卸载时停止计时
  // track：setErrorKey(null) 后调 poller.start(run)
  // reset：poller.stop()，setRun(null)，setErrorKey(null)
}
```

### 5.11 `desktop/src/components/teams/flows/NodeConfigFields.tsx`（新文件，组件）

添加节点与编辑节点共用的一组表单字段，只负责展示与回传，不做校验。

```tsx
type Props = {
  type: FlowNodeType;
  form: NodeFormState;
  onChange: (next: NodeFormState) => void;
  /** 为 false 时「节点 ID」输入框只读（编辑已有节点时）。 */
  idEditable: boolean;
  /** 供「负责成员」下拉框使用的 agent 成员，以及供三个「选择节点」下拉框使用的全部节点。 */
  agentMembers: TeamMember[];
  nodes: FlowNode[];
};
export function NodeConfigFields({ type, form, onChange, idEditable, agentMembers, nodes }: Props) {
  // 每个字段都用 <label className="block text-sm text-text-muted"> 包住输入框，输入框用 FIELD_CLASS，
  // 文案键依次为：teams.flows.node.id（后面跟 idHint）、node.name，然后按 type 显示：
  //   prompt        → node.instruction（textarea）
  //   role_step     → node.agentId（下拉框，选项为 agentMembers，显示 role_name，值为 member_id；
  //                    agentMembers 为空时显示 node.agentNone 且下拉框禁用）、node.instruction、
  //                    node.inputRefs（后面跟 inputRefsHint）、node.outputContract
  //   human_confirm → node.approver、node.summary、node.allowReturn（复选框）、node.onTimeout（下拉框，三个选项的文案取 node.timeoutNames.<取值>）
  //   condition     → node.predicate（后面跟 predicateHint）、node.trueTarget（下拉框，选项为 nodes，取值为节点 id）、node.falseTarget（同上）
  //   artifact_out  → node.titleTemplate、node.pathTemplate（后面跟 templateHint）、node.sourceNode（下拉框，选项为 nodes）
  // 下拉框的空选项文案为 teams.flows.node.pickNode，值为空串。
}
```

### 5.12 `desktop/src/components/teams/flows/FlowCanvas.tsx`（新文件，组件）

```tsx
const RunGraphCanvas = lazy(() => import("../../graph/RunGraphCanvas").then((m) => ({ default: m.RunGraphCanvas })));

type Props = {
  flow: Flow;
  members: TeamMember[];
  canEdit: boolean;
  onBack: () => void;
  /** 流程被删除后通知父组件回到列表。 */
  onDeleted: () => void;
  onNotice: (notice: TeamNotice) => void;
};
export function FlowCanvas({ flow, members, canEdit, onBack, onDeleted, onNotice }: Props) {
  // 常量与派生值
  //   const agentMembers = members.filter((member) => member.member_kind === "agent");
  //   const flowRun = useFlowRun(apiToken);
  // 状态
  //   definition（工作副本，初值 flow.definition）、saved（最近一次保存成功的定义，初值 flow.definition）
  //   dirty = !definitionEquals(definition, saved)
  //   selectedNodeId（string | null）、addForm（NodeFormState，初值 emptyNodeForm("prompt")）、
  //   editForm（NodeFormState | null，选中节点时由 nodeToForm 生成）、edgeForm（初值 { source: "", target: "", branch: "" }）
  //   errors（string[]，校验错误）、actionError（string，保存、删除、试运行、取消、决策的错误）、saving、busy
  //   decisionOpen（布尔）、decisionComment（字符串）
  // 画布数据
  //   const graphState = useMemo(() => toPaneGraphState({ definition, run: flowRun.run, selectedNodeId }), [definition, flowRun.run, selectedNodeId]);
  //   const onIntervene = useCallback(async () => {
  //     // 右键菜单与拖线一律不生效、不发请求，只提示一次
  //     onNotice({ kind: "warn", text: t("teams.flows.canvas.interveneUnsupported") });
  //     return { ok: false, warnings: [] as string[] };
  //   }, [onNotice, t]);
  //   const onSelectIds = (ids: string[]) => { setSelectedNodeId(ids[0] ?? null); setEditForm(节点存在 ? nodeToForm(节点) : null); };
  // 编辑动作（只在 canEdit 时挂到按钮上）
  //   submitAdd：id 不匹配 NODE_ID_RE → errors 置 [t("teams.flows.node.idRequired")]；id 已被占用 → [t("teams.flows.node.idTaken", { id })]；
  //             type 为 role_step 且 agentMembers 为空 → [t("teams.flows.node.agentNone")]；否则 setDefinition(addNode(definition, formToNode(addForm)))，
  //             选中新节点，addForm 重置为 emptyNodeForm(addForm.type)，errors 置空
  //   applyEdit：setDefinition(updateNode(definition, selectedNodeId, formToNode(editForm)))，errors 置空
  //   deleteNode：setDefinition(removeNode(definition, selectedNodeId))，取消选中，errors 置空
  //   submitEdge：起点或终点为空时不处理；否则 setDefinition(addEdge(definition, formToEdge(edgeForm)))，edgeForm 重置
  //   removeEdgeByKey：setDefinition(removeEdge(definition, key))
  // 保存
  //   save：localErrors = validateLocal(definition)；不为空时 setErrors(翻译后的文案) 并返回；
  //         否则 setSaving(true)，调 updateFlow(apiToken, flow.flow_id, { team_id: flow.team_id, definition })；
  //         成功：setDefinition(response.definition)、setSaved(response.definition)、setErrors([])、onNotice({ kind: "ok", text: t("teams.flows.canvas.saved") })；
  //         失败：isFlowApiError(err) && err.errors.length > 0 时 setErrors(err.errors)；
  //               isFlowApiError(err) 但没有 errors 时 setErrors([flowErrorText(err, t)])；不是接口错误时 setErrors([t("teams.flows.saveFailed")])
  //   removeFlow：调 deleteFlow(apiToken, flow.team_id, flow.flow_id)，成功后 onNotice({ kind: "ok", text: t("teams.flows.deleted") }) 并调 onDeleted()；
  //               失败时 isFlowNotFound(err) 视为已删除，同样调 onDeleted()；其它接口错误显示 flowErrorText(err, t)；不是接口错误时显示 t("teams.flows.deleteFailed")
  // 试运行
  //   startRun：调 startFlowRun(apiToken, flow.team_id, flow.flow_id)，成功后 flowRun.track(response)，actionError 置空；
  //             失败 setActionError(isFlowApiError(err) ? flowErrorText(err, t) : t("teams.flows.run.startFailed"))
  //   cancelRun：调 cancelFlowRun(apiToken, flowRun.run.run_id)，成功后 flowRun.track(response)；
  //             失败时 isFlowApiError(err) 显示 flowErrorText(err, t)，否则显示 t("teams.flows.run.cancelFailed")
  //   decide(approved)：调 decideFlowRun(apiToken, flowRun.run.run_id, { approved, comment: decisionComment.trim() })，
  //             成功后 flowRun.track(response)、setDecisionOpen(false)、setDecisionComment("")；
  //             失败：isFlowRunNotWaiting(err) 时 setActionError(flowErrorText(err, t)) 并调 getFlowRun 取一次最新记录后 flowRun.track；
  //                   isFlowRunNotFound(err) 时 flowRun.reset()；其它接口错误显示 flowErrorText(err, t)；不是接口错误时显示 t("teams.flows.run.decisionFailed")
  // 界面结构
  //   <div className="space-y-3">
  //     标题行：<h4>{flow.name}</h4>，有描述时在其下显示；右侧按钮依次为 canvas.back、
  //            dirty && canEdit 时显示 canvas.save、canEdit 时显示「删除流程」按钮（文案 teams.flows.delete，点击后弹出删除确认框）、
  //            canEdit 且没有进行中的运行时显示「试运行」（canvas.startRun），有进行中的运行时显示「取消运行」（canvas.cancelRun）
  //     dirty 时显示 canvas.dirty；!canEdit 时显示 canvas.readOnlyHint
  //     errors 不为空时显示 <p>{t("teams.flows.validationTitle")}</p> 与 <ul><li>每条错误</li></ul>
  //     actionError 不为空时用 <p className="text-[11px] text-rose-400"> 显示
  //     <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
  //       左：<div className="h-[420px] rounded-lg border border-border"> 里放
  //           <Suspense fallback={<p>{t("graph.loadingCanvas")}</p>}><RunGraphCanvas state={graphState} preferAgentView={false}
  //                onSelectIds={onSelectIds} onIntervene={onIntervene} onRequestForceReassign={() => undefined} /></Suspense>
  //       右（canEdit 时才有）：<aside className="space-y-3"> 三个区块：
  //           「节点配置」（node.editTitle）：没有选中节点时显示 node.selectPrompt；选中时显示 NodeConfigFields（idEditable 为 false）、
  //               「应用修改」（node.apply）与「删除节点」（node.delete）
  //           「添加节点」（node.addTitle）：节点类型下拉框（五个选项，文案 node.typeNames.<类型>，切换类型时 addForm 重置为该类型的空表单）、
  //               NodeConfigFields（idEditable 为 true）、「添加」（node.add）
  //           「边」（edge.title）：没有边时显示 edge.none；否则每条边一行，文字为「起点 → 终点」加分支名（edge.branchNames.<取值>），
  //               后跟「移除这条边」按钮（edge.remove）；下面是「添加边」（edge.addTitle）表单：起点、终点（下拉框，选项为节点）、分支（下拉框）、「添加」（edge.add）
  //     </div>
  //     <p className="text-[11px] text-text-faint">{t("teams.flows.canvas.legend")}</p>
  //     <Panel title={t("teams.flows.run.title")}>：flowRun.run 为 null 时显示 run.idle；否则显示状态（run.statusNames.<状态>）、当前节点、
  //           run.error 时的 run.failed、节点结果列表（run.nodeTitle；每个节点一行：节点名称、run.nodeStatusNames.<状态>、run.attempts）、
  //           退回记录（run.returns；为空时 run.returnsNone）、产物（run.artifacts；为空时 run.noArtifacts；否则每项显示 title 与 path）；
  //           flowRun.errorKey 不为空时显示对应文案；运行处于 waiting_human 且确认框未打开时显示「去确认」（run.decisionOpen）
  //   </div>
  //   确认框 <Modal>：标题 run.decisionTitle；正文 run.decisionBody（{{node}} 为节点名称或 id）；节点 config.summary 有值时显示它；
  //          「备注」输入框（run.comment，占位 run.commentPlaceholder）；底部按钮 run.later（只关闭确认框）、run.reject、run.approve
}
```

### 5.13 `desktop/src/components/teams/flows/TeamFlowsPanel.tsx`（新文件，组件）

```tsx
type Props = { team: Team; members: TeamMember[]; onNotice: (notice: TeamNotice) => void };
type ListStatus = "loading" | "ready" | "unavailable" | "error";
export function TeamFlowsPanel({ team, members, onNotice }: Props) {
  // const admin = isAdmin(team, TEAM_SPACE_ACTOR);
  // 状态：listStatus（初值 "loading"）、flows（Flow[]）、openFlow（Flow | null）、
  //       createForm（{ name, description, goal } | null）、createErrors（string[]）、creating、
  //       pendingDelete（Flow | null）、deleteError（string）、deleting、requestSeq（useRef(0)）
  // loadFlows = useCallback(async () => { const seq = ++requestSeq.current; try { const items = await listFlows(apiToken, team.id);
  //            if (seq !== requestSeq.current) return; setFlows(items); setListStatus("ready"); }
  //            catch (err) { if (seq !== requestSeq.current) return; setListStatus(isFlowRouteMissing(err) ? "unavailable" : "error"); } }, [apiToken, team.id]);
  // useEffect(() => { void loadFlows(); }, [loadFlows]);
  // createFlow 提交（canCreate = createForm 非空、name 去首尾空白后非空、!creating）：
  //   definition = goal 去首尾空白后非空
  //     ? buildDraftDefinition({ goal, agentMembers: members 里 member_kind 为 agent 的成员, texts: draftTexts(t) })
  //     : starterDefinition(t);
  //   调 createFlow(apiToken, { team_id: team.id, name, description: 空白时不带, definition })；
  //   成功：setCreateForm(null)、setCreateErrors([])、onNotice({ kind: "ok", text: t("teams.flows.created") })、setOpenFlow(created)、void loadFlows()；
  //   失败：isFlowApiError(err) && err.errors.length > 0 时 setCreateErrors(err.errors)，否则 setCreateErrors([flowErrorText(err, t)])
  // 删除：调 deleteFlow(apiToken, team.id, pendingDelete.flow_id)，成功后 onNotice({ kind: "ok", text: t("teams.flows.deleted") }) 并 void loadFlows()；
  //       失败时 setDeleteError(isFlowNotFound(err) ? t("teams.flows.error.flowMissing") : isFlowApiError(err) ? flowErrorText(err, t) : t("teams.flows.deleteFailed"))
  // 界面结构
  //   openFlow 不为 null 时直接返回 <FlowCanvas key={openFlow.flow_id} flow={openFlow} members={members} canEdit={admin}
  //       onBack={() => { setOpenFlow(null); void loadFlows(); }} onDeleted={() => setOpenFlow(null)} onNotice={onNotice} />
  //   否则返回 <Panel title={t("teams.flows.title")} actions={admin ? <button className={SMALL_BUTTON_CLASS}>{t("teams.flows.newFlow")}</button> : null}>
  //     面板正文第一行显示 teams.flows.subtitle；!admin 时显示 teams.flows.readOnly
  //     listStatus 为 loading 时显示 common.loading（第二个 useTranslation 取 "common" 命名空间，写法同团队视图里「取消」「保存」「删除」三个按钮）；为 unavailable 时显示 teams.flows.unavailable；
  //       为 error 时显示 teams.flows.loadFailed 与「重新加载」（teams.flows.reload）按钮；
  //       为 ready 且 flows 为空时显示 teams.flows.empty；为 ready 且不为空时渲染 <ul aria-label={t("teams.flows.listTitle")}>，每条流程一个 <li>：
  //         显示名称、描述，「打开」（teams.flows.open）按钮，admin 时再有「删除流程」（teams.flows.delete）按钮
  //     新建弹窗 <Modal title={t("teams.flows.newFlow")}>：字段 teams.flows.form.name、form.description、form.goal（后面跟 form.goalHint）；
  //       name 为空白时显示 form.nameRequired；createErrors 逐条显示；底部为「取消」「保存」（common 命名空间），保存按钮在 canCreate 为 false 时禁用
  //     删除确认弹窗 <Modal title={t("teams.flows.delete")}>：正文 teams.flows.deleteBody（{{name}} 为流程名称）；deleteError 有值时显示；底部为「取消」「删除」
}
```

`draftTexts(t)` 与 `starterDefinition(t)` 是 `TeamFlowsPanel.tsx` 模块里的两个小函数：前者按 4.1 第（10）条列出 `teams.flows.draft` 下的全部文案，其中 `roles` 以 8 个岗位标识为键；后者返回 4.1 第（4）条的起始定义。

### 5.14 测试文件（全部是新文件，都在 `desktop/src/components/teams/flows/` 下）

| 文件 | 覆盖内容 |
| --- | --- |
| `api.test.ts` | 8 个请求函数的路径、方法、请求体与请求头；`FlowApiError` 对 422 对象 `detail`、字符串 `detail`、数组 `detail`、非 JSON 响应的解析；全部判定函数；`flowErrorText` 的翻译顺序 |
| `flow-editor.test.ts` | `formToNode` 对五种节点类型的输出；`nodeToForm` 与 `formToNode` 互逆；`nextNodeId`、`addNode`、`updateNode`、`removeNode`、`addEdge`、`removeEdge`、`flowEdgeKey`；`validateLocal` 的三项检查 |
| `flow-draft.test.ts` | 关键词匹配、岗位选择、起草人选择、骨架的节点与边、没有 agent 成员时的降级 |
| `flow-graph.test.ts` | 状态映射；定义到 `PaneGraphState` 的节点与边 |
| `run-poller.test.ts` | 轮询间隔、终态停止、`stop` 之后到达的响应被丢弃、请求重叠时跳过、404 停止、其它错误继续 |
| `flow-canvas.test.tsx` | 画布组件：保存、校验错误显示、试运行与着色、人工确认、取消、卸载停止、只读 |
| `team-flows-panel.test.tsx` | 列表、新建（留空目标与填写目标两种）、规则草稿进入请求体、删除、接口缺失、开关关闭、非创建者只读；渲染的是 `TeamSpaceView` |
| `flows-i18n.test.ts` | `teams.flows` 中英文键一致、英文不含中文、代码里用到的键与查表的键在两份文案里都存在 |
| `typecheck.test.ts` | `flows/` 目录下全部 `.ts`、`.tsx` 文件的类型检查（照抄 `../typecheck.test.ts` 的做法，把扫描目录换成 `flows/`） |

## 6. FR / NFR / AC

测试文件简称：`接口测试文件` 指 `desktop/src/components/teams/flows/api.test.ts`；`编辑器测试文件` 指 `flow-editor.test.ts`；`草稿测试文件` 指 `flow-draft.test.ts`；`图映射测试文件` 指 `flow-graph.test.ts`；`轮询测试文件` 指 `run-poller.test.ts`；`画布测试文件` 指 `flow-canvas.test.tsx`；`面板测试文件` 指 `team-flows-panel.test.tsx`。除特别说明外，文件都在 `desktop/src/components/teams/flows/` 下。

共用构造数据（每个测试文件各写一份，内容相同）：

- 团队 `teamA` 与成员 `memberA`：照抄 `desktop/src/components/teams/team-space-view.test.tsx` 第 17-56 行的定义（`teamA.id` 为 `"t1"`、`created_by` 为 `"local-owner"`；`memberA.member_id` 为 `"m1"`、`member_kind` 为 `"agent"`、`role_key` 为 `"dev"`、`role_name` 为 `"开发"`）。成员 `reviewer`：`{ ...memberA, member_id: "m2", role_key: "test-engineer", role_name: "测试" }`。
- 节点 `node(id)`：`{ id, type: "prompt", config: { instruction: "做点事" } }`。
- 起始定义 `STARTER`：`{"version":"1.1.0","nodes":[{"id":"start","type":"prompt","config":{"instruction":"描述这一步要做什么"}}],"edges":[]}`。
- 流程 `flowA`：`{ flow_id: "f1", team_id: "t1", name: "评审流程", description: "", definition: STARTER, created_by: "local-owner", created_at: "2026-12-18T08:00:00+00:00", updated_at: "2026-12-18T08:00:00+00:00" }`。
- 草稿定义 `DRAFT`：即 4.1 第（6）条的骨架在「目标为『写一份登录页面的测试用例』、成员为 `memberA` 与 `reviewer`、文案为中文」时的结果：节点 `collect`（`prompt`，`name` 为 `"收集输入"`，`instruction` 为 `"围绕目标收集必要的输入与上下文：写一份登录页面的测试用例"`）、`draft`（`role_step`，`name` 为 `"起草"`，`config` 为 `{"agent_id":"m2","instruction":"以测试工程师的身份，按目标起草一份可评审的草稿：写一份登录页面的测试用例","output_contract":"一份可直接评审的草稿，区分事实、假设、风险与待确认项"}`）、`confirm`（`human_confirm`，`name` 为 `"人工确认"`，`config` 为 `{"approver":"local-owner","summary":"请确认草稿是否可以整理成产物。","allow_return":true,"on_timeout":"wait"}`）、`artifact`（`artifact_out`，`name` 为 `"产物"`，`config` 为 `{"title_template":"草稿 {{date}}","path_template":"drafts/{{date}}/{{flow_id}}.md","source_node":"draft"}`）；边依次为 `{"source":"collect","target":"draft"}`、`{"source":"draft","target":"confirm"}`、`{"source":"confirm","target":"artifact"}`、`{"source":"confirm","target":"draft","branch":"return"}`。草稿测试文件里的 `texts` 直接从 `desktop/locales/zh/workspace.json` 的 `teams.flows.draft` 读出。
- 运行记录的公共部分 `RUN_BASE`：`{ run_id: "r1", team_id: "t1", flow_id: "f1", flow_version: "1.1.0", definition: DRAFT, artifact_refs: [], returns: [], error: null, created_by: "local-owner", created_at: "2026-12-18T08:00:00+00:00", updated_at: "2026-12-18T08:00:01+00:00" }`；节点记录 `nr(status, attempts = 1)`：`{ status, attempts, output_summary: null, started_at: "2026-12-18T08:00:00+00:00", ended_at: status === "running" ? null : "2026-12-18T08:00:01+00:00", decision: null }`。
- `runRunning`：`{ ...RUN_BASE, status: "running", current_node_id: "collect", node_runs: { collect: nr("running") } }`。
- `runWaiting`：`{ ...RUN_BASE, status: "waiting_human", current_node_id: "confirm", node_runs: { collect: nr("succeeded"), draft: nr("succeeded"), confirm: nr("running") } }`。
- `runSucceeded`：`{ ...RUN_BASE, status: "succeeded", current_node_id: null, node_runs: { collect: nr("succeeded"), draft: nr("succeeded"), confirm: { ...nr("succeeded"), decision: { approved: true, comment: "可以", actor: "local-owner", at: "2026-12-18T08:00:02+00:00" } }, artifact: nr("succeeded") }, artifact_refs: [{ artifact_id: "a1", node_id: "artifact", path: "drafts/2026-12-18/f1.md", title: "草稿 2026-12-18" }] }`。
- `runCancelled`：`{ ...RUN_BASE, status: "cancelled", current_node_id: "collect", node_runs: { collect: nr("cancelled") } }`。
- `runFailed`：`{ ...RUN_BASE, status: "failed", current_node_id: "draft", node_runs: { collect: nr("succeeded"), draft: nr("failed") }, error: { code: "node_failed", message: "模型调用失败", node_id: "draft" } }`。
- 校验失败响应 `errValidation(...errors)`：`errJson(422, "Unprocessable Entity", { detail: { code: "invalid_flow_definition", errors } })`。
- 画布测试文件与面板测试文件都像 `team-space-view.test.tsx` 那样用 `vi.hoisted` 加 `vi.mock("../../utils/studio-fetch", ...)` 拦截请求，路由表、`okJson`、`errJson`、`callsTo`、`waitForCall`、`bodyOf`、`modalOf` 照抄该文件第 70-127 行；`beforeEach` 里执行 `await i18n.changeLanguage("zh")` 与 `useAppStore.setState({ apiBase: "http://studio.test", apiToken: "tok", avatars: [] })`。
- 画布测试文件固定写这两条 mock，写法照抄 `team-space-sidebar-entry.test.tsx` 第 12-23 行的 `vi.hoisted` 加 `vi.mock`：
  - `vi.mock("../../graph/RunGraphCanvas", ...)`：把 `RunGraphCanvas` 换成一个只渲染 `<div data-testid="flow-canvas" />` 的组件，并把每次收到的 props 存进 `canvasProps`（`vi.hoisted` 里的可变对象）。
  - `vi.mock("./run-poller", ...)`：`createRunPoller` 返回一个假轮询器 `fakePoller`，它记录传入的 `options`，`start` 与 `stop` 只计数并转发到 `options.onRun(run)`；测试里用 `fakePoller.options.onRun(记录)` 模拟一次轮询结果，用 `fakePoller.options.fetchRun("r1")` 驱动真实的 `getFlowRun`。
- 轮询测试文件用自己写的假时钟驱动 `createRunPoller`：`manualClock()` 返回 `{ setInterval, clearInterval, fire, hasTimer }`，`fire()` 执行登记的回调，`hasTimer()` 表示定时器是否还在；`fetchRun` 用 `deferred()`（照抄 `team-space-view.test.tsx` 第 112-118 行）控制返回时机。

- **FR-1**：WHEN 团队详情处于就绪状态且 `FLOW_CANVAS_ENTRY_ENABLED` 为 `true`，THEN 在成员面板下方渲染标题为「流程」的区域，并发送一次 `GET /api/flows?team_id=<团队 id>`；THEN 每条流程一行，显示名称与描述，带「打开」按钮，团队创建者另有「删除流程」按钮；WHEN 该请求返回路由不存在的 404，THEN 区域内显示不可用文案且不显示「新建流程」按钮；WHEN 当前操作者不是团队创建者，THEN 显示只读提示，不显示「新建流程」与「删除流程」按钮。
  - AC-1.1：`面板测试文件` 的 `listsFlowsUnderTeamDetailAndOpensOne`：路由 `GET /api/teams` 返回 `{ teams: [teamA] }`、`GET /api/teams/t1` 返回 `{ team: teamA, members: [memberA] }`、`GET /api/flows?team_id=t1` 返回 `{ flows: [flowA] }`；渲染 `TeamSpaceView` 并点击「研发组」；断言标题「流程」存在且排在标题「成员」之后（`compareDocumentPosition` 与 `DOCUMENT_POSITION_FOLLOWING`），出现文字「评审流程」与按钮「打开」，`callsTo("GET", "/api/flows?team_id=t1")` 长度为 1；点击「打开」后出现按钮「返回流程列表」。
  - AC-1.2：`面板测试文件` 的 `showsUnavailableWhenFlowRouteIsMissing`：同 AC-1.1 的团队路由，`GET /api/flows?team_id=t1` 返回 `errJson(404, "Not Found", { detail: "Not Found" })`；断言出现「流程接口不可用：Studio 没有提供流程接口（团队空间开关 AGX_TEAM_SPACE 已关闭，或当前 Studio 版本不包含流程接口）。团队空间的其它功能不受影响。」，没有按钮「新建流程」，团队标题「研发组」仍在。
  - AC-1.3：`面板测试文件` 的 `showsReadOnlyFlowsForNonCreator`：`teamA` 的 `created_by` 改为 `"alice"`，其余同 AC-1.1；断言出现「当前操作者不是团队创建者，流程为只读。」，没有按钮「新建流程」与「删除流程」，有按钮「打开」。

- **FR-2**：WHEN 团队创建者在新建表单里填写名称并点击保存，THEN 发送 `POST /api/flows`，请求体为 `{team_id, name, description?, definition, actor: "local-owner"}`，其中一句话目标留空时 `definition` 为 `STARTER` 的形状（`instruction` 取 `teams.flows.starter.instruction` 的文案），描述为空白时不带 `description` 键；WHEN 后端返回 422，THEN 把 `detail.errors` 逐条显示在表单里，表单不关闭，已填写的内容保留；WHEN 创建成功，THEN 关闭表单、提示「流程已创建」、重新请求列表，并在画布里打开新流程。
  - AC-2.1：`面板测试文件` 的 `createsBlankFlowWithStarterDefinition`：团队路由同 AC-1.1，`POST /api/flows` 返回 `{ flow: { ...flowA, flow_id: "f2", name: "空流程" } }`，`GET /api/flows?team_id=t1` 每次返回 `{ flows: [] }`；点击「新建流程」，在「流程名称」里填「空流程」，在「描述」里填三个空格，点击「保存」；断言 `waitForCall("POST", "/api/flows")` 的请求体等于 `{ team_id: "t1", name: "空流程", definition: STARTER, actor: "local-owner" }`，`callsTo("GET", "/api/flows?team_id=t1")` 长度为 2，出现文字「流程已创建」与按钮「返回流程列表」。
  - AC-2.2：`面板测试文件` 的 `keepsCreateDialogOpenAndListsValidationErrors`：`POST /api/flows` 返回 `errValidation("工作流须恰有一个入口节点，实际 2 个", "节点 b 的 agent_id 须为字符串")`；填名称「坏流程」后保存；断言 `modalOf("新建流程")` 内出现「流程定义未通过校验：」以及两条错误各占一个列表项，`modalOf("新建流程")` 仍存在，「流程名称」输入框的值仍为「坏流程」，`callsTo("GET", "/api/flows?team_id=t1")` 长度为 1。
  - AC-2.3：`接口测试文件` 的 `flowApiSendsTokenAndActorOnEveryMutation`：`studioFetchMock` 按 `api.test.ts` 的 `teamApiSendsTokenAndActorOnEveryMutation` 写法逐路径返回；依次调用 8 个请求函数；断言 `studioFetchMock.mock.calls` 的「路径 + 方法」序列依次为 `["/api/flows?team_id=t1","GET"]`、`["/api/flows","POST"]`、`["/api/flows/f1","PATCH"]`、`["/api/flows/f1?team_id=t1&actor=local-owner","DELETE"]`、`["/api/flows/f1/runs","POST"]`、`["/api/flows/runs/r1","GET"]`、`["/api/flows/runs/r1/decision","POST"]`、`["/api/flows/runs/r1/cancel","POST"]`；带请求体的五次调用，`JSON.parse` 后依次等于 `{ team_id: "t1", name: "评审流程", definition: STARTER, actor: "local-owner" }`、`{ team_id: "t1", definition: DRAFT, actor: "local-owner" }`、`{ team_id: "t1", actor: "local-owner" }`、`{ approved: true, comment: "可以", actor: "local-owner" }`、`{ actor: "local-owner" }`；每次调用的 `init.apiToken` 为 `"tok"` 且 `init.headers["x-agx-desktop-token"]` 为 `"tok"`。
  - AC-2.4：`接口测试文件` 的 `flowApiParsesEveryErrorDetailShape`：对 `createFlow` 依次返回四种响应并捕获异常：`errValidation("第一条", "第二条")`、`errJson(404, "Not Found", { detail: "flow_not_found" })`、`errJson(422, "Unprocessable Entity", { detail: [{ msg: "name must be a string" }, "second"] })`、`notJson(500, "Server Error")`（`notJson` 照抄 `api.test.ts` 第 100-110 行）；断言四个异常都是 `FlowApiError`，`[status, detail, code, errors]` 依次为 `[422, "invalid_flow_definition", "invalid_flow_definition", ["第一条", "第二条"]]`、`[404, "flow_not_found", null, []]`、`[422, "name must be a string；second", null, ["name must be a string", "second"]]`、`[500, "Server Error", null, []]`。
  - AC-2.5：`接口测试文件` 的 `flowApiPredicatesRecognizeDocumentedCodes`：对下表每个 `new FlowApiError(status, detail, code, errors)` 断言只有列「为真的判定」里的函数返回 `true`，其余判定函数返回 `false`：`[403, "mentor_permission_denied"]` 对应 `isFlowForbidden`；`[404, "team_not_found"]` 对应 `isTeamNotFound`；`[404, "flow_not_found"]` 对应 `isFlowNotFound`；`[404, "flow_run_not_found"]` 对应 `isFlowRunNotFound`；`[404, "Not Found"]` 对应 `isFlowRouteMissing`；`[409, "flow_run_not_waiting"]` 对应 `isFlowRunNotWaiting`；`[409, "flow_run_not_active"]` 对应 `isFlowRunNotActive`；`[409, "flow_run_limit_reached"]` 对应 `isFlowRunLimitReached`；再断言 `isFlowApiError(new Error("x"))` 与 `isFlowApiError(null)` 都为 `false`。

- **FR-3**：WHEN 新建流程时填写了一句话目标，THEN 用 4.1 第（6）条的规则生成草稿并作为 `definition` 发送：按关键词挑选岗位，按岗位在团队 agent 成员里找起草人，骨架固定为「收集输入 → 起草 → 人工确认 → 产物」四个节点与四条边（含一条 `branch: "return"` 的退回边），团队没有 agent 成员时起草节点改为 `prompt`；THEN 生成的草稿通过 5.6 的三项本地检查；WHEN 后端对草稿返回 422，THEN 错误逐条显示在表单里（同 FR-2）。
  - AC-3.1：`草稿测试文件` 的 `selectsRolesByKeywordInCatalogueOrder`：断言 `selectDraftRoles("写一份登录页面的测试用例")` 等于 `["tech-lead", "frontend-engineer", "test-engineer"]`，`selectDraftRoles("整理接口文档")` 等于 `["tech-lead", "backend-engineer", "tech-writer"]`，`selectDraftRoles("做个东西")` 等于 `["tech-lead"]`；`matchDraftKeyword("api", "call the api")` 为 `true`，`matchDraftKeyword("api", "calling capitalize")` 为 `false`，`matchDraftKeyword("页面", "登录页面")` 为 `true`，`matchDraftKeyword("页面", "登录")` 为 `false`。
  - AC-3.2：`草稿测试文件` 的 `buildsFourNodeDraftWithMatchedMemberAsDrafter`：调用 `buildDraftDefinition({ goal: "写一份登录页面的测试用例", agentMembers: [memberA, reviewer], texts })`；断言返回值 `toEqual` 共用构造数据里的 `DRAFT`，`validateLocal(返回值)` 等于 `[]`。
  - AC-3.3：`草稿测试文件` 的 `fallsBackToFirstMemberThenPromptNodeWithoutMembers`：`agentMembers` 为 `[memberA]` 时，`draft` 节点的 `config.agent_id` 为 `"m1"`，`config.instruction` 等于 `"以开发的身份，按目标起草一份可评审的草稿：写一份登录页面的测试用例"`；`agentMembers` 为 `[{ ...memberA, role_name: " " }]` 时 `instruction` 以「以团队成员的身份」开头；`agentMembers` 为 `[]` 时，`draft` 节点的 `type` 为 `"prompt"`、`config` 等于 `{ instruction: "按目标起草一份可评审的草稿：写一份登录页面的测试用例" }`，其余三个节点与四条边不变；`goal` 为 `"  "` 时抛出 `RangeError`。
  - AC-3.4：`面板测试文件` 的 `sendsRuleDraftWhenGoalIsFilled`：团队路由返回成员 `[memberA, reviewer]`，`POST /api/flows` 返回 `{ flow: { ...flowA, flow_id: "f3", name: "登录页测试", definition: DRAFT } }`；点击「新建流程」，填写「流程名称」为「登录页测试」、「一句话目标」为「写一份登录页面的测试用例」，点击「保存」；断言 `POST /api/flows` 的请求体等于 `{ team_id: "t1", name: "登录页测试", definition: DRAFT, actor: "local-owner" }`。

- **FR-4**：WHEN 打开一个流程，THEN 画布组件收到由该流程定义转换出的图数据：每个节点一条记录（`id` 为节点 id，`kind` 为节点类型，`label` 为「节点名称或 id · 节点类型」，`status` 按 FR-8 取值，`view_role` 为 `"task"`），每条边一条记录（`id` 为 `flowEdgeKey` 的结果，`label` 为分支名，终点是 `artifact_out` 节点时 `kind` 为 `"artifact"`，否则为 `"depends"`），`preferAgentView` 为 `false`；WHEN 用户在画布上点选一个节点，THEN 右侧「节点配置」表单显示该节点的配置；WHEN 用户在画布上拖出连线或点击右键菜单里的按钮，THEN 流程定义不变，不发送任何请求，只通过 `onNotice` 显示一条「运行干预操作在这里不可用」的提示。
  - AC-4.1：`图映射测试文件` 的 `mapsDefinitionToPaneGraphState`：调用 `toPaneGraphState({ definition: DRAFT, run: null, selectedNodeId: "draft" })`；断言 `Object.keys(result.nodes)` 等于 `["collect", "draft", "confirm", "artifact"]`，`result.nodes.draft` 等于 `{ id: "draft", kind: "role_step", label: "起草 · role_step", status: "pending", view_role: "task", meta: { name: "起草" } }`，`result.nodes.collect.label` 等于 `"收集输入 · prompt"`；`result.edges` 的 `id` 依次为 `["collect->draft", "draft->confirm", "confirm->artifact", "confirm->draft#return"]`，`label` 依次为 `[undefined, undefined, undefined, "return"]`，`kind` 依次为 `["depends", "depends", "artifact", "depends"]`，`source` 与 `target` 与 `DRAFT.edges` 逐项相同；`result.runId` 为 `null`，`result.projection` 为 `null`，`result.selectedNodeIds` 等于 `["draft"]`。
  - AC-4.2：`画布测试文件` 的 `passesDefinitionToCanvasAndOpensSelectedNodeInEditor`：渲染 `<FlowCanvas flow={{ ...flowA, definition: DRAFT }} members={[memberA, reviewer]} canEdit onBack={() => undefined} onDeleted={() => undefined} onNotice={() => undefined} />`；断言 `canvasProps.state.nodes` 有 4 个键，`canvasProps.state.edges` 长度为 4，`canvasProps.preferAgentView` 为 `false`；在 `act` 里调用 `canvasProps.onSelectIds(["draft"])`；断言出现标题「节点配置」，「节点 ID」输入框的值为 `"draft"` 且带 `readOnly`，「负责成员」下拉框的值为 `"m2"`，「指令」输入框的值为 `DRAFT` 里 `draft` 节点的 `instruction`。

- **FR-5**：WHEN 团队创建者在右侧表单里操作，THEN 只修改界面上的工作副本，不发送请求：填写「添加节点」表单并点击「添加」时追加一个节点，节点 id 不符合格式或已被占用时显示对应错误；在「节点配置」里点击「应用修改」时替换该节点的配置；点击「删除节点」时移除该节点以及以它为起点或终点的边；填写「添加边」表单（起点、终点、分支）并点击「添加」时追加一条边；点击某条边旁的「移除这条边」时移除这条边。
  - AC-5.1：`编辑器测试文件` 的 `formToNodeBuildsConfigPerType`：断言 `formToNode` 的五组结果：`prompt` 表单 → `config` 为 `{ instruction: "做点事" }`；`role_step` 表单（`inputRefs` 为 `" a, b ,, "`、`outputContract` 为空）→ `{ agent_id: "m1", instruction: "审一遍", input_refs: ["a", "b"] }`；`human_confirm` 表单（`summary` 为空、`allowReturn` 为 `false`、`onTimeout` 为 `"fail"`）→ `{ approver: "local-owner", allow_return: false, on_timeout: "fail" }`；`condition` 表单 → `{ predicate: "last.output contains \"ready\"", true_target: "write", false_target: "collect" }`；`artifact_out` 表单 → `{ title_template: "报告", path_template: "reports/{{run_id}}.md", source_node: "write" }`；`name` 为空白的表单生成的节点没有 `name` 键；对 `DRAFT` 的四个节点，`formToNode(nodeToForm(node))` 逐个 `toEqual` 原节点。
  - AC-5.2：`编辑器测试文件` 的 `editorOperationsAddUpdateRemoveNodesAndEdges`：以 `STARTER` 为起点：`nextNodeId(STARTER)` 为 `"node_1"`；`addNode(STARTER, node("node_1"))` 的节点 id 为 `["start", "node_1"]`；`updateNode` 把 `start` 的 `instruction` 改为 `"新指令"` 后其它节点不变；`flowEdgeKey({ source: "a", target: "b" })` 为 `"a->b"`，`flowEdgeKey({ source: "a", target: "b", branch: "return" })` 为 `"a->b#return"`；`addEdge` 追加后边长为 1；`removeEdge` 之后边长为 0；对 `DRAFT` 执行 `removeNode(DRAFT, "draft")` 后节点 id 为 `["collect", "confirm", "artifact"]`，边只剩 `{"source":"confirm","target":"artifact"}`。
  - AC-5.3：`画布测试文件` 的 `addsConditionNodeFromFormAndRemovesIt`：渲染 `<FlowCanvas flow={flowA} members={[memberA]} canEdit ...>`；在「添加节点」里把「节点类型」选为「条件判断」，「节点 ID」填 `"check"`，「判断条件」填 `last.output contains "ready"`，「条件为真时走向」选 `start`，「条件为假时走向」选 `start`，点击「添加」表单里的「添加」；断言 `canvasProps.state.nodes.check` 的 `kind` 为 `"condition"`，且没有发出 `PATCH /api/flows/f1`；在 `act` 里调用 `canvasProps.onSelectIds(["check"])` 后点击「删除节点」；断言 `canvasProps.state.nodes` 没有 `check` 键。
  - AC-5.4：`画布测试文件` 的 `rejectsMalformedOrTakenNodeIdWithText`：同 AC-5.3 的渲染；「节点 ID」填 `"Bad ID"` 后点击「添加」，断言出现「节点 ID 不能为空，且要符合格式要求。」；改填 `"start"` 后点击「添加」，断言出现「节点 ID「start」已被使用。」；两次之后 `canvasProps.state.nodes` 都只有 `start` 一个键。
  - AC-5.5：`画布测试文件` 的 `addsAndRemovesEdgeFromForm`：渲染 `<FlowCanvas flow={{ ...flowA, definition: { version: "1.1.0", nodes: [node("start"), node("node_1")], edges: [] } }} ...>`；在「添加边」里「起点」选 `start`、「终点」选 `node_1`、「分支」选「真」，点击「添加边」表单里的「添加」；断言 `canvasProps.state.edges[0]` 的 `id` 为 `"start->node_1#true"` 且 `label` 为 `"true"`；点击该行的「移除这条边」；断言 `canvasProps.state.edges` 长度为 0。
  - AC-5.6：`画布测试文件` 的 `canvasInterventionsNeverChangeDefinitionOrSendRequests`：按 AC-4.2 的参数渲染，但 `onNotice` 换成 `vi.fn()`；在 `act` 里调用 `await canvasProps.onIntervene({ op: "pause", version: 0, payload: {} })` 与 `canvasProps.onRequestForceReassign({ op: "edge_reassign", version: 0, payload: {} })`；断言 `onIntervene` 的返回值等于 `{ ok: false, warnings: [] }`，调用前后 `canvasProps.state.nodes` 的键集合相同，`studioFetchMock.mock.calls` 里没有任何一个路径以 `/api/graph/` 开头，`onNotice` 被调用 1 次且入参为 `{ kind: "warn", text: "流程画布只用于查看与试运行：暂停、恢复、改派等运行干预操作在这里不可用。" }`。

- **FR-6**：WHEN 团队创建者点击「保存流程」，THEN 先做 4.1 第（5）条的三项本地检查，有不通过项时把错误显示在画布旁边且不发送请求；全部通过时发送 `PATCH /api/flows/{flow_id}`，请求体为 `{team_id, definition, actor: "local-owner"}`；WHEN 后端返回 422，THEN 把 `detail.errors` 逐条显示在画布旁边，工作副本保留；WHEN 保存成功，THEN 用响应里规范化后的定义替换工作副本，提示「流程已保存」；WHEN 点击「删除流程」并确认，THEN 发送 `DELETE /api/flows/{flow_id}?team_id=<团队 id>&actor=local-owner`，成功或后端返回 `flow_not_found` 时回到流程列表。
  - AC-6.1：`编辑器测试文件` 的 `validateLocalReportsThreeChecks`：断言 `validateLocal({ version: "1.1.0", nodes: [], edges: [] })` 等于 `[{ key: "emptyNodes", count: 0 }]`；两个互不相连的 `prompt` 节点得到 `[{ key: "entryCount", count: 2 }]`；`a -> b` 加 `b -> a` 得到 `[{ key: "entryCount", count: 0 }]`；`STARTER` 加一条指向 `ghost` 的边得到 `[{ key: "entryCount", count: 0 }, { key: "danglingEdge", count: 1 }]`；`STARTER` 与 `DRAFT` 都得到 `[]`。
  - AC-6.2：`画布测试文件` 的 `blocksSaveOnLocalErrorsAndSendsPatchWhenTheyPass`：渲染 `<FlowCanvas flow={{ ...flowA, definition: { version: "1.1.0", nodes: [node("start"), node("start2")], edges: [] } }} ...>`，`PATCH /api/flows/f1` 返回 `{ flow: { ...flowA, definition: STARTER } }`；点击「保存流程」；断言 `callsTo("PATCH", "/api/flows/f1")` 长度为 0，出现「流程定义未通过校验：」与「有且只能有一个没有入边的起点节点，实际有 2 个。」；在 `act` 里调用 `canvasProps.onSelectIds(["start2"])` 后点击「删除节点」，再点击「保存流程」；断言 `bodyOf(await waitForCall("PATCH", "/api/flows/f1"))` 等于 `{ team_id: "t1", definition: { version: "1.1.0", nodes: [node("start")], edges: [] }, actor: "local-owner" }`，出现「流程已保存」，「有未保存的修改」消失。
  - AC-6.3：`画布测试文件` 的 `listsBackendValidationErrorsBesideCanvas`：渲染 `<FlowCanvas flow={{ ...flowA, definition: DRAFT }} ...>`，`PATCH /api/flows/f1` 返回 `errValidation("节点 draft 的 agent_id 不存在于团队", "节点 confirm 最多只能有一条默认出边，实际 2 条")`；点击「保存流程」；断言出现「流程定义未通过校验：」，其后紧跟一个含两个列表项的列表，两项文字与两条错误依次相同；断言 `canvasProps.state.nodes` 仍有 4 个键，没有出现「流程已保存」，「有未保存的修改」仍在。
  - AC-6.4：`画布测试文件` 的 `deletesFlowWithConfirmAndReturnsOnNotFound`：渲染 `<FlowCanvas flow={flowA} ... onDeleted={onDeleted} />`（`onDeleted` 为 `vi.fn()`），`DELETE /api/flows/f1?team_id=t1&actor=local-owner` 第一次返回 `errJson(404, "Not Found", { detail: "flow_not_found" })`，第二次返回 `{ ok: true }`；点击「删除流程」，断言 `modalOf("删除流程")` 内出现「删除流程「评审流程」？此操作无法撤销。」，点击「删除」；断言 `waitForCall("DELETE", "/api/flows/f1?team_id=t1&actor=local-owner")` 存在且 `onDeleted` 被调用 1 次；再次渲染并执行同样的操作，断言 `onDeleted` 被调用 1 次（第二次走成功分支）。

- **FR-7**：WHEN 团队创建者点击「试运行」且没有进行中的运行，THEN 发送 `POST /api/flows/{flow_id}/runs`，请求体为 `{team_id, actor: "local-owner"}`，用响应里的 `run` 更新界面并开始轮询；THEN 每隔 `FLOW_RUN_POLL_INTERVAL_MS`（1500 毫秒）调用一次 `GET /api/flows/runs/{run_id}`，上一次请求未返回时跳过这一次；WHEN 运行进入 `succeeded`、`failed`、`returned`、`cancelled` 之一，或轮询请求返回 404 `flow_run_not_found`，THEN 停止轮询；WHEN 轮询遇到其它请求错误，THEN 显示「流程数据加载失败」并继续轮询；WHEN 轮询被停止或画布被卸载，THEN 之后到达的响应不再更新界面，也不再发起新的请求。
  - AC-7.1：`画布测试文件` 的 `startsRunWithTeamIdAndActorThenTracksResponse`：渲染 `<FlowCanvas flow={{ ...flowA, definition: DRAFT }} members={[memberA, reviewer]} canEdit ...>`，`POST /api/flows/f1/runs` 返回 `{ run: runRunning }`；点击「试运行」；断言 `bodyOf(await waitForCall("POST", "/api/flows/f1/runs"))` 等于 `{ team_id: "t1", actor: "local-owner" }`，`fakePoller.startCalls[0]` 的 `run_id` 为 `"r1"`，出现按钮「取消运行」且按钮「试运行」消失，`findAllByText("执行中")` 的长度大于 0，`canvasProps.state.nodes.collect.status` 为 `"running"`。
  - AC-7.2：`画布测试文件` 的 `pollsRunThroughGetFlowRunWithApiToken`：同 AC-7.1 的渲染与启动；`GET /api/flows/runs/r1` 返回 `{ run: runWaiting }`；在 `act` 里执行 `await fakePoller.options.fetchRun("r1")`；断言返回值的 `status` 为 `"waiting_human"`，`callsTo("GET", "/api/flows/runs/r1")` 长度为 1，且该次调用的 `headers["x-agx-desktop-token"]` 为 `"tok"`。
  - AC-7.3：`画布测试文件` 的 `stopsPollingWhenLeavingCanvasOrUnmounting`：同 AC-7.1 启动运行后记录 `fakePoller.stopCount`，点击「返回流程列表」，断言 `fakePoller.stopCount` 增加了 1；再渲染并启动一次运行后调用 `unmount()`，断言 `fakePoller.stopCount` 又增加了 1；启动运行后点击「取消运行」（`POST /api/flows/runs/r1/cancel` 返回 `{ run: runCancelled }`），断言 `findAllByText("已取消")` 的长度大于 0。
  - AC-7.4：`轮询测试文件` 的 `pollsEveryIntervalAndStopsOnTerminalStatus`：`const clock = manualClock(); const fetchRun = vi.fn().mockResolvedValueOnce(runRunning).mockResolvedValueOnce(runSucceeded);` 以 `intervalMs: 1500` 与 `clock.setInterval`、`clock.clearInterval` 创建轮询器，`onRun` 为 `vi.fn()`；`poller.start(runRunning)` 后断言 `onRun` 只被调用 1 次、`fetchRun` 未被调用、`poller.isActive()` 为 `true`；`clock.fire()` 后 `await flush()`，断言 `fetchRun` 被调用 1 次且入参为 `"r1"`，`onRun` 被调用 2 次；再 `clock.fire()` 并 `await flush()`，断言 `onRun` 第 3 次的入参为 `runSucceeded`，`poller.isActive()` 为 `false`，`clock.hasTimer()` 为 `false`；第三次 `clock.fire()` 后 `fetchRun` 仍只被调用 2 次。`flush()` 为 `async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); }`。
  - AC-7.5：`轮询测试文件` 的 `dropsInFlightResponseAfterStop`：`fetchRun` 返回一个由 `deferred()` 控制的 Promise；`poller.start(runRunning)` 后 `clock.fire()`，再 `poller.stop()`，然后 `resolve(runSucceeded)` 并 `await flush()`；断言 `onRun` 只被调用 1 次（只有 `start` 时的那一次），`poller.isActive()` 为 `false`。
  - AC-7.6：`轮询测试文件` 的 `skipsOverlappingTicksAndHandlesErrors`：`fetchRun` 返回 `deferred()` 的 Promise；`clock.fire()` 两次后断言 `fetchRun` 只被调用 1 次；让这个 Promise 以 `new Error("network")` 拒绝并 `await flush()`，断言 `onError` 被调用 1 次、`poller.isActive()` 为 `true`；再次 `clock.fire()` 并让请求以 `runRunning` 完成，断言 `onRun` 被调用 2 次；最后让请求以 `new FlowApiError(404, "flow_run_not_found", null, [])` 拒绝，断言 `onError` 被调用 2 次且 `poller.isActive()` 为 `false`。`start(runSucceeded)` 时断言 `isActive()` 为 `false` 且 `clock.hasTimer()` 为 `false`（终态不开始计时）。

- **FR-8**：WHEN 画布有运行记录，THEN 每个节点的状态按 4.1 第（8）条映射后着色：运行处于 `waiting_human` 且 `current_node_id` 等于该节点时为 `blocked`，`node_runs` 里的 `running`、`succeeded`、`rejected`、`failed`、`cancelled` 依次映射为 `running`、`done`、`failed`、`failed`、`cancelled`，其余为 `pending`；WHEN 新的运行记录到达，THEN 节点状态随之更新。
  - AC-8.1：`图映射测试文件` 的 `mapsRunNodeStatusToCanvasStatus`：断言 `flowNodeStatus(null, "collect")` 为 `"pending"`；对 `runRunning`，`flowNodeStatus(runRunning, "collect")` 为 `"running"`，`flowNodeStatus(runRunning, "draft")` 为 `"pending"`；对 `runWaiting`，四个节点 `collect`、`draft`、`confirm`、`artifact` 依次为 `["done", "done", "blocked", "pending"]`；把 `runRunning` 的 `node_runs` 换成 `{ a: nr("rejected"), b: nr("failed"), c: nr("cancelled"), d: { ...nr("succeeded") } }` 时，`a`、`b`、`c`、`d` 依次为 `["failed", "failed", "cancelled", "done"]`。
  - AC-8.2：`画布测试文件` 的 `recolorsNodesAsRunRecordsArrive`：同 AC-7.1 启动运行后，断言 `canvasProps.state.nodes.collect.status` 为 `"running"`、`canvasProps.state.nodes.confirm.status` 为 `"pending"`；在 `act` 里调用 `fakePoller.options.onRun(runWaiting)`，断言 `canvasProps.state.nodes.confirm.status` 为 `"blocked"`、`canvasProps.state.nodes.draft.status` 为 `"done"`、`canvasProps.state.nodes.collect.status` 为 `"done"`，`canvasProps.state.runId` 为 `"r1"`。

- **FR-9**：WHEN 运行处于 `waiting_human`，THEN 弹出标题为「需要人工确认」的确认框，显示等待确认的节点与该节点的 `config.summary`；WHEN 用户点击「批准」或「拒绝」，THEN 发送 `POST /api/flows/runs/{run_id}/decision`，请求体为 `{approved, comment?, actor: "local-owner"}`（备注为空白时不带 `comment` 键），用响应里的 `run` 更新界面并关闭确认框；WHEN 后端返回 409 `flow_run_not_waiting`，THEN 显示对应文案，重新请求一次 `GET /api/flows/runs/{run_id}` 并用结果更新界面；WHEN 用户点击「稍后处理」，THEN 只关闭确认框，不发送请求，并显示「去确认」按钮。
  - AC-9.1：`画布测试文件` 的 `approvesWithCommentAndTracksReturnedRun`：渲染同 AC-7.1，在 `act` 里调用 `fakePoller.options.onRun(runWaiting)`；断言出现标题「需要人工确认」、文字「节点「人工确认」在等待你的决定。」与「请确认草稿是否可以整理成产物。」；在「备注」里填「可以」，`POST /api/flows/runs/r1/decision` 返回 `{ run: runSucceeded }`，点击「批准」；断言 `bodyOf(await waitForCall("POST", "/api/flows/runs/r1/decision"))` 等于 `{ approved: true, comment: "可以", actor: "local-owner" }`，标题「需要人工确认」消失，出现「已成功」。
  - AC-9.2：`画布测试文件` 的 `rejectsWithoutCommentWhenBlank`：同 AC-9.1 进入等待确认，备注留空，点击「拒绝」；断言 `POST /api/flows/runs/r1/decision` 的请求体等于 `{ approved: false, actor: "local-owner" }`。
  - AC-9.3：`画布测试文件` 的 `showsNotWaitingErrorAndRefreshesRun`：同 AC-9.1 进入等待确认；`POST /api/flows/runs/r1/decision` 返回 `errJson(409, "Conflict", { detail: "flow_run_not_waiting" })`，`GET /api/flows/runs/r1` 返回 `{ run: runSucceeded }`；点击「批准」；断言出现「这次运行已不在等待确认的状态，可能已被处理；已刷新运行状态。」，`callsTo("GET", "/api/flows/runs/r1")` 长度为 1，出现「已成功」。
  - AC-9.4：`画布测试文件` 的 `laterOnlyClosesDialogAndKeepsRunWaiting`：同 AC-9.1 进入等待确认后点击「稍后处理」；断言标题「需要人工确认」消失，`callsTo("POST", "/api/flows/runs/r1/decision")` 长度为 0，`canvasProps.state.nodes.confirm.status` 仍为 `"blocked"`，出现按钮「去确认」；点击「去确认」，断言标题「需要人工确认」重新出现。

- **FR-10**：WHEN 用户点击「取消运行」，THEN 发送 `POST /api/flows/runs/{run_id}/cancel`，请求体为 `{actor: "local-owner"}`，用响应里的 `run` 更新界面；WHEN 运行结束后，THEN 运行面板列出 `artifact_refs` 里每个产物的 `title` 与 `path`，没有产物时显示「这次运行没有产生产物。」；WHEN `run.error` 不为空，THEN 显示「运行失败：<message>」；WHEN 启动运行或取消运行时后端返回 409，THEN 显示 `flow_run_limit_reached` 或 `flow_run_not_active` 对应的文案。
  - AC-10.1：`画布测试文件` 的 `cancelsRunWithActorAndShowsReturnedStatus`：同 AC-7.1 启动运行；`POST /api/flows/runs/r1/cancel` 返回 `{ run: runCancelled }`，点击「取消运行」；断言请求体等于 `{ actor: "local-owner" }`，`findAllByText("已取消")` 的长度大于 0，按钮「取消运行」消失、按钮「试运行」重新出现。
  - AC-10.2：`画布测试文件` 的 `listsArtifactsAndRunErrorAfterRunEnds`：同 AC-7.1 启动运行后，在 `act` 里调用 `fakePoller.options.onRun(runSucceeded)`；断言出现「草稿 2026-12-18」与「drafts/2026-12-18/f1.md」；再在 `act` 里调用 `fakePoller.options.onRun(runFailed)`；断言出现「运行失败：模型调用失败」，「草稿 2026-12-18」消失，并出现「这次运行没有产生产物。」。
  - AC-10.3：`画布测试文件` 的 `showsLimitReachedAndNotActiveErrors`：`POST /api/flows/f1/runs` 返回 `errJson(409, "Conflict", { detail: "flow_run_limit_reached" })`，点击「试运行」，断言出现「同时运行的流程已到上限（8 个），请等其它运行结束后再试。」且 `fakePoller.startCalls` 长度为 0；把路由改为返回 `{ run: runRunning }` 并启动运行后，让 `POST /api/flows/runs/r1/cancel` 返回 `errJson(409, "Conflict", { detail: "flow_run_not_active" })`，点击「取消运行」，断言出现「这次运行已经结束，无法取消。」。

- **FR-11**：WHEN `FLOW_CANVAS_ENTRY_ENABLED` 为 `false`，THEN 团队空间里不渲染「流程」区域，也不发送任何 `/api/flows` 请求；WHEN 当前操作者不是团队创建者，THEN 画布只读：不显示保存、删除、试运行与右侧编辑表单，并显示只读提示；WHEN 接口返回 403 `mentor_permission_denied`，THEN 显示 `teams.error.forbidden` 的文案；THEN 中英文案键一致。
  - AC-11.1：`面板测试文件` 的 `hidesFlowSectionAndSendsNoRequestWhenFlagIsOff`：把 `vi.hoisted` 里 `FLOW_CANVAS_ENTRY_ENABLED` 的值设为 `false`（面板测试文件用 `vi.mock("./flows/flow-flags", () => flowFlags)` 把它换成可变对象，写法照抄 `team-space-sidebar-entry.test.tsx` 第 12-23 行，其它用例里保持 `true`），渲染 `TeamSpaceView` 并点击「研发组」；断言等团队详情出现后（「先写测试」可见）没有标题「流程」，`studioFetchMock.mock.calls` 里没有任何一个路径以 `/api/flows` 开头。
  - AC-11.2：`画布测试文件` 的 `rendersReadOnlyCanvasWithoutEditingControls`：渲染 `<FlowCanvas flow={{ ...flowA, definition: DRAFT }} members={[memberA]} canEdit={false} ...>`；断言出现「当前为只读：可以查看流程与运行状态，不能修改，也不能启动运行。」，没有按钮「保存流程」「删除流程」「试运行」「添加节点」，`canvasProps.state.nodes` 有 4 个键。
  - AC-11.3：`画布测试文件` 的 `showsForbiddenTextWhenServerReturns403`：`PATCH /api/flows/f1` 返回 `errJson(403, "Forbidden", { detail: "mentor_permission_denied" })`，`POST /api/flows/f1/runs` 返回同样的 403；在 `act` 里调用 `canvasProps.onSelectIds(["start"])` 后点击「应用修改」，再点击「保存流程」；断言出现「当前操作者没有权限执行此操作（需要团队创建者或导师身份）。」；点击「试运行」，断言 `callsTo("POST", "/api/flows/f1/runs")` 长度为 1，同一段文案仍在，`fakePoller.startCalls` 长度为 0。
  - AC-11.4：`接口测试文件` 的 `flowErrorTextMapsEveryDocumentedError`：以 `t = (key) => key` 调用 `flowErrorText`；断言 `new FlowApiError(403, "mentor_permission_denied", null, [])` 得到 `"teams.error.forbidden"`，`[404, "team_not_found"]` 得到 `"teams.teamMissing"`，`[404, "flow_not_found"]` 得到 `"teams.flows.error.flowMissing"`，`[404, "flow_run_not_found"]` 得到 `"teams.flows.error.runMissing"`，`[409, "flow_run_not_waiting"]` 得到 `"teams.flows.error.notWaiting"`，`[409, "flow_run_not_active"]` 得到 `"teams.flows.error.notActive"`，`[409, "flow_run_limit_reached"]` 得到 `"teams.flows.error.limitReached"`，`[500, "flow_storage_corrupt"]` 得到 `"teams.flows.error.storage"`，`[400, "Bad Request"]` 得到 `"Bad Request"`；`new Error("boom")` 得到 `"boom"`，`"plain"` 得到 `"plain"`。
  - AC-11.5：`desktop/src/components/teams/flows/flows-i18n.test.ts` 的 `flowsKeysAlignAndEveryUsedKeyExistsInBothLocales`：`flattenMessageKeys(zhWorkspace.teams.flows)` 排序后等于 `flattenMessageKeys(enWorkspace.teams.flows)` 排序后的结果；4.1 第（10）条列出的全部查表键（岗位 8 个、节点类型 5 个、超时取值 3 个、分支取值 4 个、运行状态 6 个、节点状态 5 个、本地错误 3 个，共 34 个）在两份文案里都是字符串；用 `/\bt\(\s*"(teams\.flows\.[A-Za-z0-9_.]+)"/g` 扫描 `flows/` 目录下全部 `.tsx` 文件与 `TeamSpaceView.tsx` 得到的键，在两份文案里都是字符串；英文 `teams.flows` 下的字符串都不含中日韩文字（`/[\u4e00-\u9fff]/`）。

- **NFR-1**：画布组件 `RunGraphCanvas` 只通过 `lazy` 加载，团队空间首屏不加载 `@xyflow/react`；轮询请求同一时刻最多一个在途，停止后不再发起请求；所有新增界面文案走 `workspace` 命名空间，不出现硬编码的中文或英文句子。

## 7. 测试命令

运行前只需要 `desktop/node_modules` 已安装（起草时的环境：vitest 4.1.12）。新增的测试全部通过拦截 `studioFetch` 或纯函数运行，不需要启动 Studio，也不需要后端的流程接口已经落盘。

本次改动新增的测试（9 个文件，45 个用例）：

```bash
cd /Users/damonli/myWork/AgenticX/desktop && npx vitest run src/components/teams/flows
```

团队空间既有测试、新增测试与范围内的类型检查（`teams/typecheck.test.ts` 与 `flows/typecheck.test.ts` 各一个用例）：

```bash
cd /Users/damonli/myWork/AgenticX/desktop && npx vitest run src/components/teams
```

起草时在未改动的代码上运行过第二条命令：8 个测试文件、46 个用例全部通过。实施完成后应为 17 个测试文件、91 个用例。

构建验收（主规划验收门波 4 里「桌面画布 / 试跑构建通过」对应的检查，不放进完成判定）：

```bash
cd /Users/damonli/myWork/AgenticX/desktop && npm run build
```

### 7.1 完成判定

- 判定命令：`cd /Users/damonli/myWork/AgenticX/desktop && npx vitest run src/components/teams`

实施第一步先新增 9 个测试文件并写入第 6 节的用例。此时 `desktop/src/components/teams/flows/` 下还没有实现文件，除 `flows-i18n.test.ts` 与两个 `typecheck.test.ts` 之外的新用例会因为导入失败而失败，属于预期的先失败；`flows-i18n.test.ts` 因为两份文案里还没有 `teams.flows` 而失败。实现文件与文案落地后全部转为通过。

## 8. 回滚方式

- 开关：把 `desktop/src/components/teams/flows/flow-flags.ts` 里的 `FLOW_CANVAS_ENTRY_ENABLED` 改为 `false`，团队空间里不再渲染「流程」区域，也不再发送 `/api/flows` 请求；团队空间的其它功能、侧边栏导航、群聊与数字专家都不受影响。
- 提交范围：本规划对应一个提交，用 `git revert` 回退，共 23 个文件——`desktop/src/components/teams/flows/` 下的 20 个新文件被删除；`desktop/src/components/teams/TeamSpaceView.tsx` 回退两行 import 与一处 JSX 插入；`desktop/locales/zh/workspace.json` 与 `desktop/locales/en/workspace.json` 回退 `teams.flows` 这一个对象。
- 回滚后没有数据迁移：本规划只改桌面端，已经保存在团队目录下的 flow 与运行记录原样保留，重新打开开关后继续可用。
- 新能力默认不改变现有体验：开关缺省为 `true`，但「流程」区域只是团队详情里新增的一个区块，不改已有的团队、成员与工牌操作；既有 46 个用例的断言一条不改，它们在新增了「流程」区域后仍然通过（这些用例只按精确文字或指定路径的请求计数断言，「流程」区域默认状态的文字与按钮名称都不与它们冲突，未登记的 `/api/flows` 请求返回 500 时区域只显示加载失败文案）。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
desktop/src/components/teams/flows/**
desktop/src/components/teams/TeamSpaceView.tsx
desktop/locales/zh/workspace.json
desktop/locales/en/workspace.json
```

- 不得碰的文件或函数：
  - `desktop/src/components/graph/` 下的全部文件：`RunGraphCanvas.tsx`、`GraphNodeView.tsx`、`graph-types.ts`、`RunGraphPanel.tsx`、`GraphInterveneDock.tsx`、`useGraphRun.ts` 等（只允许从 `flows/` 里 import `RunGraphCanvas` 与 `graph-types` 的类型，不修改它们）。
  - `desktop/src/components/teams/` 第一层的全部既有文件：`api.ts`、`permissions.ts`、`team-space-flags.ts`、`styles.ts`、`card-utils.ts`、`TeamMembersPanel.tsx`、`MemberCardPanel.tsx`、`CardDiffTable.tsx`、`use-team-space-availability.ts` 以及那里的 8 个既有测试文件（只允许 import `api.ts` 的 `TEAM_SPACE_ACTOR`、`TeamMember`、`Team` 类型，`permissions.ts` 的 `isAdmin`，`TeamMembersPanel.tsx` 的 `TeamNotice` 类型，`styles.ts` 的样式常量，不修改它们）。
  - `desktop/src/components/teams/TeamSpaceView.tsx` 里除 5.1 列出的两行 import 与一处 JSX 插入之外的任何代码，特别是 `handleError`、`refreshDetail`、`setNotice`、`loadDetail` 与三个表单的状态定义。
  - `desktop/src/components/ds/` 下的 `Modal.tsx`、`Panel.tsx`、`Toast.tsx`；`desktop/src/utils/studio-fetch.ts`。
  - `desktop/src/App.tsx`、`desktop/src/components/AvatarSidebar.tsx`、`desktop/src/store.ts`、`desktop/src/i18n/`。
  - `desktop/locales/` 下除两份 `workspace.json` 的 `teams.flows` 之外的全部文案，包括 `teams` 下其它键、`graph`、`common`、`sidebar`。
  - `desktop/electron/`、`desktop/package.json`、`desktop/package-lock.json`、`desktop/tsconfig.json`、`desktop/vite.config.mts`、`desktop/tests/`、`desktop/e2e/`。
  - 后端 `agenticx/` 与 `enterprise/` 下的全部文件，`tests/` 下的全部文件；主规划 `.cursor/plans/2026-12-18-near-agent-team-master.plan.md` 与其它子规划。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 11. 实施记录（实施时与起草稿的差异，行为与设计决定一致）

- 节点排布：`RunGraphCanvas` 的节点快照没有可由调用方指定的位置字段，位置只按节点状态在组件内部计算。因此未运行时节点按定义顺序排成一列；带分支的流程不能分列展示。要做到按拓扑深度分列，需要改 `desktop/src/components/graph/` 下的文件，本版不改。
- `FlowCanvas`、`TeamFlowsPanel`、`useFlowRun` 增加卸载标记，卸载后不再更新状态；离开画布前先停止轮询。
- 测试写法上的调整（断言内容不变）：AC-6.1 的悬空边写成 `ghost -> start`；AC-6.2、AC-6.3、AC-11.3 在保存前先修改一个节点字段（「保存流程」按钮只在有未保存修改时出现）；面板测试同样把 `RunGraphCanvas` 换成空组件，避免在 jsdom 里加载真实的画布库。
- 已知限制：一句话生成草稿只用固定规则（仓库里没有可带自定义提示词的一次性模型调用接口）；前端只做三项本地检查，完整校验以后端为准。

# Near 团队能力补齐 08：流程定时运行

Planned-with: GLM-5.4
Suggested-Impl-Model: GLM-5.4
Plan-Kind: sub
Parent-Plan: 2026-12-18-near-agent-team-master

**起草时核对过的仓库状态：** 分支 `feat/near-agent-team`，HEAD `3e854f3a0`，2026-12-18。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

定时任务可以选「运行某个团队流程」：到点或点「立即执行」时不再发送提示词，而是向 Studio 的 `POST /api/flows/{flow_id}/runs` 启动一次流程运行；任务上记录最近一次运行的 `run_id` 和触发失败的原因，任务列表里能看到最近一次运行的状态与时间并打开运行详情。不带流程动作的现有任务行为一字不变。

## 2. 根因与证据

对应主规划差距 G4（`desktop/src/components/automation/types.ts` 的 `AutomationTask` 为单条 prompt，不能跑多角色 Flow），实现主规划验收门波 4 的一句「定时触发能产生 FlowRun 并落产物」里「定时触发能产生 FlowRun」的部分；「落产物」由 `nat-06` 的 `artifact_out` 节点负责，本规划不碰。接口全部取自 `2026-12-18-nat-06-flow-runner.plan.md` 第 4.1 节。

### 2.1 现状事实

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 渲染层的任务类型：`export interface AutomationTask {`，最后一个字段 `fromTemplate?: string;`；没有动作字段 | `desktop/src/components/automation/types.ts` | 6-29 |
| 调度与触发不在 `desktop/src/components/automation/`，而在主进程：`class AutomationScheduler {`、`private tick(): void`（每 30 秒一次，同一分钟只检查一次）、`private shouldRun(task: AutomationTaskData, currentTime: string, currentDate: string, dayOfWeek: number): boolean`、`private async executeTask(task: AutomationTaskData): Promise<void>`；`executeTask` 内调用 `const result = await runAutomationTaskHttp(task, {` | `desktop/electron/main.ts` | 1344-1501、1376-1411、1421-1436、1438-1500、1441 |
| 到点后的执行：`async function runAutomationTaskHttp(` 读 `configPath("serve.port")`、`configPath("serve.token")`，`const base = \`http://127.0.0.1:${port}\`;`，先建专属会话，再 `fetch(\`${base}/api/chat\`, {`；令牌写法 `if (token) headers["x-agx-desktop-token"] = token;` | `desktop/electron/main.ts`：`runAutomationTaskHttp`、`invokeAutomationUserTurnWithSignal` | 1207-1342、1216-1223、1042、1079-1084 |
| 「立即执行」走同一个函数：`ipcMain.handle("run-automation-task-now", async (_event, payload: unknown) => {` 内 `const result = await runAutomationTaskHttp(task, {` | `desktop/electron/main.ts` | 11953-12039、11977 |
| 存储：`function loadAutomationTasks(): AutomationTaskData[]` 读 `configPath("automation_tasks.json")` 并 `JSON.parse`，不是数组时返回 `[]`；`function saveAutomationTasks(tasks: AutomationTaskData[]): void` 写 `JSON.stringify(tasks, null, 2)`；保存接口 `ipcMain.handle("save-automation-task", async (_event, payload: unknown) => {` 把载荷直接 `tasks.unshift(task)` 或 `tasks[idx] = applyUserEnableToggle(tasks[idx], task);`，不按字段白名单过滤 | `desktop/electron/main.ts` | 915-929、11831-11871 |
| 主进程里可以单测的纯函数层：`export function applyRunOutcome<T extends RunHealthFields>(`（写 `lastRunAt`、`lastRunStatus`、`lastRunError`，定时触发连续失败 3 次自动暂停）、`export function markRunStarted<T extends RunHealthFields>(`、`export function matchNeedsUserAction(error: string \| undefined): string \| null`、`export const NEEDS_USER_ACTION_MARKERS` | `desktop/electron/automation-run-health.ts` | 16-23、36-43、45-47、49-91 |
| 任务落盘时带会话回写的先例：`function persistAutomationTaskSession(taskId: string, sessionId: string): void`（重新读盘、找到任务、改字段、写盘） | `desktop/electron/main.ts` | 1141-1150 |
| 渲染层列表：`export function TaskList({ tasks, onToggle, onEdit, onDelete, onRunNow, onOpenRunSession }: Props)`；展开区第一行 `<span className="text-text-faint">{t("automation.promptLabel")}</span>{task.prompt}`；上次执行块从 `{task.lastRunAt && (` 开始 | `desktop/src/components/automation/TaskList.tsx` | 109、220-224、234-276 |
| 表单：`const handleSave = useCallback(async () => {` 第一句 `if (!name.trim() \|\| !prompt.trim()) return;`；保存按钮 `disabled={!name.trim() \|\| !prompt.trim() \|\| saving}` | `desktop/src/components/automation/TaskFormPanel.tsx` | 124-160、125、387 |
| 「立即执行」后的提示：`text: i18n.t("automation.runTriggered", { ns: "workspace" }),`，文案里写的是「已在新会话中触发执行」 | `desktop/src/components/automation/AutomationTab.tsx` | 240-251、246 |
| 渲染层调用 Studio 的封装：`async function request<T>(apiToken: string, path: string, init: RequestInit = {})` 内 `const resp = await studioFetch(path, { ...init, apiToken, headers: await authHeaders(apiToken) });`、`if (!resp.ok) throw new TeamApiError(resp.status, await readErrorDetail(resp));`；`export class TeamApiError extends Error`；`export function isTeamRouteMissing(x: unknown): boolean`；`export const TEAM_SPACE_ACTOR = "local-owner";` | `desktop/src/components/teams/api.ts` | 4、57-67、73-78、106-111、136-140 |
| `studioFetch` 自动带 `x-agx-desktop-token` 与 20 秒超时：`export async function studioFetch(path: string, init: RequestInit & { apiToken?: string; storeBase?: string } = {}): Promise<Response>` | `desktop/src/utils/studio-fetch.ts` | 24-40 |
| 进度事件的消费方在没有 `sessionId` 时不做任何事：`const ensureAutomationPane = (payload: {` 内 `if (!sid) return null;`，随后 `if (!sid) return;` | `desktop/src/App.tsx` | 2523-2529、2584 |
| IPC 类型声明：`type AutomationTaskData = {`；预加载层 `saveAutomationTask: async (task: Record<string, unknown>) =>`，载荷原样透传 | `desktop/src/global.d.ts`、`desktop/electron/preload.ts` | 166-183、648-649 |
| 运行详情界面：`2026-12-18-nat-07-flow-canvas-ui.plan.md` 起草时只有章节骨架，没有定义运行详情界面 | `.cursor/plans/pending/2026-12-18-nat-07-flow-canvas-ui.plan.md` | 全文 |
| `nat-06` 的 Studio 代码尚未落盘，`agenticx/studio/flow_routes.py` 不存在 | `agenticx/studio/` | — |

### 2.2 云端定时的现状（只读核查，结论见第 3 节）

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 管理台的定时界面文件叫 `agent-schedules.tsx`，调用的是 `/api/admin/ma-schedules`：`adminFetch("/api/admin/ma-schedules", { cache: "no-store" })`；保存时的负载是 `agent_id: editor.agentId,`、`input_template: editor.inputTemplate,` | `enterprise/apps/admin-console/src/app/admin/_sections/agent-schedules.tsx` | 163、260-270 |
| 云端定时记录绑定的是智能体，没有流程字段：`agentId: ulid("agent_id").notNull()`；`const SCHEDULE_KEYS = [` 里没有任何 workflow 键，`function assertKnownKeys(body: Record<string, unknown>): void` 对白名单之外的键抛 `MaScheduleValidationError`；`agent_id` 与 `input_template` 都是必填 | `enterprise/packages/db-schema/src/schema/ma-schedules.ts`；`enterprise/packages/iam-core/src/repos/ma-schedules.ts`：`normalizeScheduleInput` | 18；29-43、284-291、407、437 |
| 到点后做的事：`async def _fire(self, schedule: RuntimeSchedule, row: Mapping[str, Any], now: datetime) -> None:` 用 `agent_id=schedule.agent_id,`、`source="schedule",` 创建一个智能体会话，再把 `text = render_template(` 渲染出的 `input_template` 作为一条 `user.message` 发进会话 | `enterprise/apps/agent-runtime/ma_agent_runtime/scheduler.py` | 401-479、413-421、446-457 |
| 运行时拿到的定时快照里也没有流程字段：`async def list_runtime_schedules(self) -> dict[str, Any]:`；下发记录 `export function toMaScheduleRuntimeRecord(schedule: MaSchedule): Record<string, unknown>` | `enterprise/apps/agent-runtime/ma_agent_runtime/control_plane.py`；`enterprise/apps/admin-console/src/lib/ma/schedule-records.ts` | 185-187；100-123 |
| 工作流的执行路径不在这条链路上：`enterprise/apps/agent-runtime` 下搜索 `workflow` 没有任何结果；工作流只在门户的房间回复里执行：`export async function loadAgentWorkflow(`，调用点 `if (workflowLoad.state === "ready") {` | `enterprise/apps/web-portal/src/lib/collab-room/agent-workflows.ts`；`enterprise/apps/web-portal/src/lib/collab-room/agent-reply.ts` | 38-70；313-317、349-351 |
| 那条路径对 v1.1 定义返回不可用：`if (!validation.ok \|\| validation.definition.version !== "1.0.0") {` 之后 `return { state: "unavailable", workflowId };`；现有用例 `it("returns unavailable when the stored definition is version 1.1.0", async () => {` | `enterprise/apps/web-portal/src/lib/collab-room/agent-workflows.ts`；`enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-workflows.test.ts` | 61-65；114-131 |

### 2.3 起草时的基线

| 检查 | 基线结果 |
| --- | --- |
| `cd desktop && npx vitest run tests/automation-run-health.test.ts tests/automation-task-list.test.tsx` | 2 个文件、20 个用例全部通过 |
| `cd desktop && npx tsc --noEmit -p electron/tsconfig.json` | 退出码 0，无输出 |
| `cd desktop && npx tsc --noEmit -p tsconfig.json` | 184 条既有错误，全部在 `desktop/src/components/automation/` 之外（`src/global.d.ts` 第 42-43 行两条，其余在 `src/utils/*.test.ts`、`src/voice/`）；整仓渲染层类型检查不作为本规划的门 |
| `cd desktop && npx vitest run src/i18n/message-parity.test.ts` | 1 条失败，原因是 `projects.memberCount` 的中英文键不一致，与本规划无关；文案对齐改由本规划新增的 `tests/automation-flow-i18n.test.ts` 把关 |
| `cd desktop && npx vitest run src/components/teams/typecheck.test.ts` | 1 个用例通过；它的写法是「只对指定目录做类型检查」，本规划照抄这个写法 |

## 3. In scope / Out of scope

### In scope

- `desktop/src/components/automation/types.ts`：`AutomationTask` 增加三个可选字段 `action`、`lastFlowRun`、`lastFlowFailure`。
- 新增 `desktop/src/components/automation/flow-api.ts`：`listFlows`、`getFlowRun` 与运行记录类型。
- 新增 `desktop/src/components/automation/flow-task.ts`：`isFlowTask`、`runNowHintKey`、`flowFailureTextKey` 三个纯函数。
- `desktop/src/components/automation/TaskFormPanel.tsx`：增加「执行内容」选择器与团队、流程下拉。
- `desktop/src/components/automation/TaskList.tsx`：流程任务显示流程名、触发失败原因、最近一次运行的状态与时间、运行详情。
- `desktop/src/components/automation/AutomationTab.tsx`：`handleRunNow` 对流程任务换一条提示文案。
- `desktop/locales/zh/workspace.json`、`desktop/locales/en/workspace.json`：`automation.flow` 下的文案键。
- `desktop/src/global.d.ts`：`AutomationTaskData` 增加同样的三个可选字段。
- 新增 `desktop/electron/automation-flow-run.ts`：读取动作、归类失败、写入运行引用、发起请求的纯函数。
- `desktop/electron/main.ts`：只改五处——第 99 行新增一行 import、`interface AutomationTaskData` 的字段、`runAutomationTaskHttp` 开头的一个分支、新增 `runAutomationFlowTaskHttp` 与 `persistAutomationFlowFields` 两个函数、`save-automation-task` 处理函数里的两行。
- 新增测试：`desktop/tests/automation-flow-run.test.ts`、`desktop/tests/automation-flow-api.test.ts`、`desktop/tests/automation-task-form.test.tsx`、`desktop/tests/automation-flow-i18n.test.ts`、`desktop/src/components/automation/typecheck.test.ts`；扩充 `desktop/tests/automation-task-list.test.tsx`。

**范围说明（需要用户确认）：** 调度循环、到点执行、任务落盘都在 `desktop/electron/main.ts`，不在 `desktop/src/components/automation/`。不改主进程，「到点触发」这一步仍然会把任务当成提示词任务去调用 `/api/chat`，本规划的主要目标无法实现。因此本规划把 `desktop/electron/main.ts` 的改动收敛为上面列出的五处，其余函数一律不碰（见第 9 节）。用户不同意改主进程时，这份规划不实施，不要只做渲染层。

### Out of scope

- 云端定时（`ma-schedules`）本规划不覆盖。原因：云端定时记录绑定的是智能体且 `agent_id` 必填，到点后由 `enterprise/apps/agent-runtime/ma_agent_runtime/scheduler.py` 的 `_fire` 创建一个智能体会话并发一条消息，整条链路上没有流程字段，也不经过工作流执行路径；工作流只在门户房间回复（`agent-reply.ts` 调 `loadAgentWorkflow`）里执行，而且那条路径对 v1.1 定义返回 `unavailable`（既有行为，本规划不改）。要把云端定时接到工作流，至少要改两种数据库的表结构与迁移脚本、`iam-core` 的两份仓库实现、下发给运行时的记录、Python 运行时的 `_fire`、管理台界面与中英文案，远超三个文件并带回归风险。
- 不改 `agenticx/` 下任何文件；流程接口由 `nat-06` 提供，本规划只调用。
- 不做独立的运行详情页面、不对运行做批准、拒绝、取消操作（决策接口属于 `nat-07`）；本规划的运行详情是任务行内的只读面板，数据来自 `GET /api/flows/runs/{run_id}`。
- 不改调度规则：`tick`、`shouldRun`、`isWithinDateRange`、生效日期、自动暂停阈值（连续失败 3 次）都沿用。
- 流程任务触发完成后不发系统通知：通知只在进度事件带 `sessionId` 时发出（`App.tsx` 第 2584 行），流程任务没有会话，这一条不改。
- 不改 `desktop/electron/preload.ts`：`saveAutomationTask` 的载荷原样透传，新增字段随载荷过桥。
- 不替换数字专家、专家群聊、子智能体与企业房间；不新建网关、权限体系或团队平台服务（主规划非目标）。

## 4. 契约引用

接口全部原样照抄 `2026-12-18-nat-06-flow-runner.plan.md` 第 4.1 节：

| 方法与路径 | 入参 | 成功响应 |
| --- | --- | --- |
| `POST /api/flows/{flow_id}/runs` | 请求体 `{team_id, actor?}` | `{run: {...}}`，`status` 为 `running` |
| `GET /api/flows/runs/{run_id}` | 无 | `{run: {...}}` |
| `GET /api/flows` | 查询参数 `team_id`（必填） | `{flows: [...]}` |

- Flow 对象的键与顺序：`flow_id, team_id, name, description, definition, created_by, created_at, updated_at`。
- 运行记录的键与顺序：`run_id`、`team_id`、`flow_id`、`flow_version`、`status`、`current_node_id`、`definition`、`node_runs`、`artifact_refs`、`returns`、`error`、`created_by`、`created_at`、`updated_at`。
- `node_runs` 以节点 id 为键，每个值是 `{status, attempts, output_summary, started_at, ended_at, decision}`，节点 `status` 取 `running` | `succeeded` | `rejected` | `failed` | `cancelled`。
- `error` 成功时为 `null`，失败时为 `{code, message, node_id}`；`artifact_refs` 是列表，元素形状 `{artifact_id, node_id, path, title}`。
- 运行状态（主规划 `C-05`）：`running` | `waiting_human` | `succeeded` | `failed` | `returned` | `cancelled`。
- 错误码：404 `team_not_found`；404 `flow_not_found`；404 `flow_run_not_found`；403 `mentor_permission_denied`；409 `flow_run_limit_reached`（同时执行的运行数已到上限 8）；422 对象 `{"code": <错误码>, "errors": [<消息>, ...]}`；500 `flow_storage_corrupt`。
- 操作者沿用 `C-02`：请求体 `actor` 传入，桌面端固定传 `"local-owner"`。

### 4.1 本子规划定下的约定

**任务记录新增的三个可选字段**（JSON 文件 `automation_tasks.json` 里的键名）：

```ts
// 运行团队流程。没有 action 的任务 = 发送提示词的普通任务，行为与改动前完全一致。
// 字段缺失或形状不对（type 不是 "run_flow"、team_id 或 flow_id 不是非空字符串）都按「不带流程动作」处理。
action?: { type: "run_flow"; team_id: string; flow_id: string; flow_name?: string };
// flow_name 是保存时记下的流程名，只用于界面显示，请求里不带它。

// 最近一次成功启动的运行；started_at 是桌面端收到成功响应的时刻（ISO 8601）。
lastFlowRun?: { run_id: string; status: string; started_at: string };

// 最近一次触发失败的原因；detail 是原始错误摘要，at 是失败时刻（ISO 8601）。
lastFlowFailure?: { code: AutomationFlowFailureCode; detail: string; at: string };
```

**失败原因 `AutomationFlowFailureCode` 的取值与归类规则**（按顺序判断，先命中先得）：

| 取值 | 命中条件 |
| --- | --- |
| `network_error` | 请求抛出异常（连接失败、超时、被中止） |
| `flow_api_unavailable` | HTTP 404 且 `detail` 不是 `team_not_found`、`flow_not_found`、`flow_run_not_found`（流程接口未注册：`AGX_TEAM_SPACE` 关闭或 Studio 版本不含流程接口） |
| `team_not_found` | HTTP 404 且 `detail` 为 `team_not_found` |
| `flow_not_found` | HTTP 404 且 `detail` 为 `flow_not_found` |
| `flow_forbidden` | HTTP 403 |
| `flow_run_limit_reached` | HTTP 409 |
| `flow_invalid_request` | HTTP 422 |
| `flow_storage_error` | HTTP 500 且 `detail` 为 `flow_storage_corrupt` |
| `flow_api_error` | 其余非 2xx 响应 |
| `bad_response` | 2xx 但响应体读不出 `run.run_id` |

- 写进 `lastRunError` 的文本（主进程生成，中文，与现有主进程报错一致）：HTTP 类为 `流程触发失败：<取值>（HTTP <状态码> <detail>）`，`network_error` 为 `流程触发失败：network_error（<异常信息>）`，`bad_response` 为 `流程触发失败：bad_response（响应里没有 run_id）`。`detail` 取响应体的 `detail`：是字符串就用它，是带 `code` 的对象用 `code`，是数组用 `；` 连接各项的 `msg`，都没有就用状态文本。
- `matchNeedsUserAction` 的既有匹配对这些文本仍然生效：HTTP 403 与 HTTP 401 会命中「没有权限」「鉴权失败」并立即自动暂停；其余失败按既有规则连续 3 次后自动暂停。这是沿用，不是新规则。
- 触发请求超时 15 秒（`FLOW_TRIGGER_TIMEOUT_MS = 15_000`），超时按 `network_error` 记录。

**界面文案键**（`workspace` 命名空间，前缀 `automation.flow`，中英文各一份，键集合完全相同）：

| 键 | 中文 |
| --- | --- |
| `modeLabel`、`modePrompt`、`modeFlow` | 执行内容、发送提示词、运行团队流程 |
| `teamLabel`、`teamPlaceholder`、`flowLabel`、`flowPlaceholder`、`pickTeamFirst` | 团队、选择团队…、流程、选择流程…、请先选择团队 |
| `noTeams`、`noFlows`、`loadFailed` | 还没有团队，请先在团队空间创建团队和流程。、该团队下还没有流程。、读取团队或流程失败：{{error}} |
| `target` | 流程：{{name}} |
| `lastRun`、`neverStarted`、`runId` | 最近一次运行：、尚未启动过运行、运行 ID：{{id}} |
| `viewRun`、`hideRun`、`refreshRun`、`runLoadFailed` | 查看运行详情、收起运行详情、刷新运行状态、读取运行状态失败：{{error}} |
| `nodes`、`artifacts`、`runError` | 节点、产物（{{n}}）、运行错误：{{code}} · {{message}} |
| `triggerFailed`、`runTriggered` | 最近一次触发失败：、已启动流程运行。展开该任务可查看运行状态。 |
| `runStatus.running`、`runStatus.waiting_human`、`runStatus.succeeded`、`runStatus.failed`、`runStatus.returned`、`runStatus.cancelled` | 运行中、等待人工确认、已成功、已失败、已退回、已取消 |
| `nodeStatus.running`、`nodeStatus.succeeded`、`nodeStatus.rejected`、`nodeStatus.failed`、`nodeStatus.cancelled` | 运行中、成功、已拒绝、失败、已取消 |
| `failureReason.<取值>`，共 10 个，键名与 `AutomationFlowFailureCode` 的取值一一对应 | 见 5.9 |

**其它约定：**

- 请求地址 `${base}/api/flows/${encodeURIComponent(flow_id)}/runs`，请求体固定为 `{team_id, actor: "local-owner"}`，请求头 `Content-Type: application/json`，令牌非空时加 `x-agx-desktop-token`。`base` 与令牌的取法与 `runAutomationTaskHttp` 现有写法相同（`serve.port`、`serve.token`）。
- 触发成功后：写 `lastFlowRun = {run_id, status: run.status, started_at}`，删除 `lastFlowFailure`；`lastRunStatus` 为 `success`，表示「运行已启动」，不表示运行已结束。触发失败后：写 `lastFlowFailure = {code, detail, at}`，保留上一次的 `lastFlowRun`；`lastRunStatus` 为 `error`，`lastRunError` 为上面的文本。
- 列表里「最近一次运行」的状态是实时值：任务行展开时请求一次 `GET /api/flows/runs/{run_id}`，点「刷新运行状态」再请求一次；时间取实时记录的 `updated_at`。请求失败时显示 `runLoadFailed` 文案，状态文字退回 `lastFlowRun.status`，时间取 `lastFlowRun.started_at`。
- 编辑保存时：任务仍带 `action` 的，`lastFlowRun` 与 `lastFlowFailure` 原样带回；不带 `action` 的保存不写这两个字段。
- 流程任务保存时不改写 `prompt`、`provider`、`model`、`workspace`，沿用编辑前的值；新建的流程任务 `prompt` 为空串。

## 5. 改动清单

### 5.1 `desktop/electron/automation-flow-run.ts`（新文件）

- 位置：新文件，放在 `desktop/electron/automation-run-health.ts` 旁边；不 import `electron` 模块，不引用 `main.ts`。
- 改之前：不存在。
- 改之后（导出的全部符号）：

```ts
export const FLOW_TRIGGER_TIMEOUT_MS = 15_000;
export const FLOW_FAILURE_CODES = [
  "flow_api_unavailable", "team_not_found", "flow_not_found", "flow_forbidden", "flow_run_limit_reached",
  "flow_invalid_request", "flow_storage_error", "flow_api_error", "network_error", "bad_response",
] as const;
export type AutomationFlowFailureCode = (typeof FLOW_FAILURE_CODES)[number];
export type AutomationFlowAction = { type: "run_flow"; team_id: string; flow_id: string; flow_name?: string };
export type AutomationFlowRunRef = { run_id: string; status: string; started_at: string };
export type AutomationFlowFailure = { code: AutomationFlowFailureCode; detail: string; at: string };
type FlowTaskFields = { action?: unknown; lastFlowRun?: AutomationFlowRunRef; lastFlowFailure?: AutomationFlowFailure };
export type FlowTriggerResult =
  | { ok: true; run: AutomationFlowRunRef }
  | { ok: false; error: string; failure: AutomationFlowFailure };

export function readAutomationFlowAction(raw: unknown): AutomationFlowAction | undefined;   // 形状不对返回 undefined
export function classifyFlowTriggerFailure(status: number, detail: string): AutomationFlowFailureCode;
export function applyFlowTriggerStarted<T extends FlowTaskFields>(task: T, ref: AutomationFlowRunRef): T;   // 返回新对象，删除 lastFlowFailure
export function applyFlowTriggerFailed<T extends FlowTaskFields>(task: T, failure: AutomationFlowFailure): T; // 返回新对象，保留 lastFlowRun
export function flowTriggerErrorText(failure: AutomationFlowFailure): string;               // 4.1 约定的文本
export async function triggerAutomationFlowRun(
  task: { id: string; action: AutomationFlowAction },
  opts: { base: string; token: string; fetchImpl?: typeof fetch; timeoutMs?: number; nowIso?: string },
): Promise<FlowTriggerResult>;                                                                // 永不 reject
```

- `triggerAutomationFlowRun` 的步骤：`const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), timeoutMs);` → `fetchImpl(url, { method: "POST", headers, body: JSON.stringify({ team_id, actor: "local-owner" }), signal: ac.signal })` → `finally { clearTimeout(timer); }`。`resp.ok` 为假：读出 `detail`（按 4.1 的取法），`classifyFlowTriggerFailure(resp.status, detail)`；`resp.ok` 为真：`run_id` 为空则 `bad_response`，否则返回 `{ ok: true, run: { run_id, status: String(run.status ?? "running"), started_at: nowIso } }`。`fetch` 抛出任何值（不限于 `Error`）都归为 `network_error`。
- 原因：主进程的可执行文件 `main.ts` 不能在测试里 import；把全部判断放进这个纯模块，`main.ts` 只留调用。

### 5.2 `desktop/electron/main.ts`：`interface AutomationTaskData`

- 位置：`interface AutomationTaskData {`，锚点 `  fromTemplate?: string;`（第 894 行）。
- 改之前：`fromTemplate?: string;` 是最后一个字段。
- 改之后：在其后追加三行

```ts
  fromTemplate?: string;
  /** 运行团队流程；缺省 = 发送提示词的普通任务 */
  action?: AutomationFlowAction;
  lastFlowRun?: AutomationFlowRunRef;
  lastFlowFailure?: AutomationFlowFailure;
```

- 同文件第 99 行现有的 `import { applyRunOutcome, applyUserEnableToggle, markInterruptedOnStartup, markRunStarted } from "./automation-run-health";` 保持不动，在它下面新增一行 `import { applyFlowTriggerFailed, applyFlowTriggerStarted, readAutomationFlowAction, triggerAutomationFlowRun, type AutomationFlowAction, type AutomationFlowFailure, type AutomationFlowRunRef } from "./automation-flow-run";`。
- 原因：三个字段都是可选的，旧数据没有它们时读出来就是普通任务。

### 5.3 `desktop/electron/main.ts`：`runAutomationTaskHttp` 开头的分支

- 位置：`async function runAutomationTaskHttp(` 内，锚点

```ts
  const base = `http://127.0.0.1:${port}`;
  const override = String(options?.sessionIdOverride ?? "").trim();
```

- 改之前：算出 `base` 后直接进入会话创建与 `/api/chat` 的流程。
- 改之后：在两行之间插入

```ts
  const base = `http://127.0.0.1:${port}`;
  const flowAction = readAutomationFlowAction(task.action);
  if (flowAction) return runAutomationFlowTaskHttp(task, base, token, flowAction);
  const override = String(options?.sessionIdOverride ?? "").trim();
```

- 原因：`executeTask`（定时触发）与 `run-automation-task-now`（立即执行）都调用这个函数，分支放在这里，两条入口一次覆盖，两个调用方的结果记录（`applyRunOutcome`、写盘、进度事件）一行不改。`flowAction` 为 `undefined` 时走原路径，普通任务的行为不变。

### 5.4 `desktop/electron/main.ts`：新增 `runAutomationFlowTaskHttp` 与 `persistAutomationFlowFields`

- 位置：放在 `function persistAutomationTaskSession(taskId: string, sessionId: string): void {`（第 1141-1150 行）之后、`type AutomationSessionBindCheck =`（第 1152 行）之前。
- 改之前：这两个位置之间只有 `persistAutomationTaskSession`。
- 改之后：

```ts
/** 把流程运行引用与触发失败原因写回磁盘上的任务记录（写法与 persistAutomationTaskSession 相同）。 */
function persistAutomationFlowFields(task: AutomationTaskData): void {
  const tid = String(task.id ?? "").trim();
  if (!tid) return;
  const tasks = loadAutomationTasks();
  const found = tasks.find((t) => t.id === tid);
  if (!found) return;
  found.lastFlowRun = task.lastFlowRun;
  found.lastFlowFailure = task.lastFlowFailure;
  saveAutomationTasks(tasks);
}

/** 流程任务的触发：不建会话、不调用 /api/chat，只启动一次流程运行。 */
async function runAutomationFlowTaskHttp(
  task: AutomationTaskData,
  base: string,
  token: string,
  action: AutomationFlowAction,
): Promise<{ ok: boolean; error?: string }> {
  const tid = String(task.id ?? "").trim();
  appendAutomationLog(tid, `[flow.run.begin] task=${task.name} team=${action.team_id} flow=${action.flow_id}`);
  const outcome = await triggerAutomationFlowRun(task, { base, token });
  Object.assign(
    task,
    outcome.ok ? applyFlowTriggerStarted(task, outcome.run) : applyFlowTriggerFailed(task, outcome.failure),
  );
  persistAutomationFlowFields(task);
  automationRunUserCancelled.delete(tid);
  appendAutomationLog(tid, `[flow.run.end] ok=${outcome.ok}${outcome.ok ? "" : ` code=${outcome.failure.code}`}`);
  return { ok: outcome.ok, error: outcome.ok ? undefined : outcome.error };
}
```

- `JSON.stringify` 会丢掉值为 `undefined` 的键，所以 `found.lastFlowRun = task.lastFlowRun` 在成功时等于把磁盘上的 `lastFlowFailure` 删掉。
- 原因：`executeTask` 在触发结束后会重新读盘并保存读到的那个对象，只改内存里的 `task` 会丢字段，所以必须单独写盘；「立即执行」保存的是调用方手里的 `task` 对象，所以同时也要改它。

### 5.5 `desktop/electron/main.ts`：`save-automation-task` 处理函数

- 位置：`ipcMain.handle("save-automation-task", async (_event, payload: unknown) => {` 内，锚点 `    task.name = name;`（第 11838 行）。
- 改之前：`task.id = id;`、`task.name = name;` 之后直接处理 `workspace`。
- 改之后：在 `task.name = name;` 之后追加

```ts
    const flowAction = readAutomationFlowAction(task.action);
    if (flowAction) task.action = flowAction;
    else delete task.action;
```

- 原因：落盘的 `action` 一定是形状正确的；形状不对的不会留在磁盘上。普通任务的载荷没有 `action`，`delete` 什么都不做。

### 5.6 `desktop/src/components/automation/types.ts`

- 位置：`export interface AutomationTask {`，锚点 `  fromTemplate?: string;`（第 28 行）。
- 改之前：`fromTemplate?: string;` 是最后一个字段。
- 改之后：在文件顶部 `AutomationFrequency` 之后增加 4.1 约定的四个类型（`AutomationFlowFailureCode`、`AutomationFlowAction`、`AutomationFlowRunRef`、`AutomationFlowFailure`），并在 `AutomationTask` 末尾追加 `action?: AutomationFlowAction;`、`lastFlowRun?: AutomationFlowRunRef;`、`lastFlowFailure?: AutomationFlowFailure;`。
- `desktop/src/global.d.ts` 的 `type AutomationTaskData = {`（第 166-183 行）在 `fromTemplate?: string;` 之后追加同样三行，类型写成内联对象形状（该文件不能 import `types.ts`）。
- 原因：渲染层、IPC 声明、主进程三处的字段名与可选性一致。

### 5.7 新增 `desktop/src/components/automation/flow-api.ts` 与 `flow-task.ts`

- 位置：新文件。
- 改之后：

```ts
// flow-api.ts —— 写法照抄 desktop/src/components/teams/api.ts
import { TEAM_SPACE_ACTOR, TeamApiError, isTeamApiError } from "../teams/api";
import { studioFetch } from "../../utils/studio-fetch";
export type FlowRecord = { flow_id: string; team_id: string; name: string; description: string; created_at: string; updated_at: string };
export type FlowSummary = Pick<FlowRecord, "flow_id" | "team_id" | "name" | "description">;
export type FlowRunRecord = {
  run_id: string; team_id: string; flow_id: string; status: string; current_node_id: string | null;
  node_runs: Record<string, { status: string; attempts: number; output_summary: string }>;
  artifact_refs: Array<{ artifact_id: string; node_id: string; path: string; title: string }>;
  error: { code: string; message: string; node_id: string | null } | null;
  created_at: string; updated_at: string;
};
export async function listFlows(apiToken: string, teamId: string): Promise<FlowSummary[]>;   // GET /api/flows?team_id=<encodeURIComponent(teamId)>
export async function getFlowRun(apiToken: string, runId: string): Promise<FlowRunRecord>;   // GET /api/flows/runs/<encodeURIComponent(runId)>
// 两者都复用 teams/api.ts 的 request 写法：非 2xx 抛 TeamApiError(status, detail)。
// 团队列表直接调用 teams/api.ts 现成的 listTeams(apiToken)，本文件不重复实现。
```

```ts
// flow-task.ts —— 三个纯函数
export function isFlowTask(task: { action?: unknown }): boolean;                 // readAutomationFlowAction 同样的形状判断，为 true 当且仅当 action 可用
export function runNowHintKey(task: { action?: unknown }): string;               // 流程任务 "automation.flow.runTriggered"，其余 "automation.runTriggered"
export function flowFailureTextKey(code: string): string;                        // `automation.flow.failureReason.${code}`
```

- `flow-task.ts` 里的形状判断与 5.1 的 `readAutomationFlowAction` 是同一条规则的两份实现（主进程与渲染层不互相 import）；两边的测试用同一组构造数据（5.1 的三个用例）。
- 原因：渲染层通过 `studioFetch` 与 `TeamApiError` 调 Studio，与团队空间一致；令牌、超时、错误读取不再写第二遍。

### 5.8 `desktop/src/components/automation/TaskFormPanel.tsx`

- 位置：组件函数 `export function TaskFormPanel({ initial, onSave, onCancel, onAfterDelete }: Props) {`。
- 改之前：表单只有「名称、工作空间、执行模型、提示词、执行频率、生效日期」；保存条件是名称与提示词都非空。
- 改之后：
  1. 新增状态：`const [mode, setMode] = useState<"prompt" | "flow">(isFlowTask(initial ?? {}) ? "flow" : "prompt");`、`flowTeamId`（初值 `initial?.action?.team_id ?? ""`）、`flowId`（初值 `initial?.action?.flow_id ?? ""`）、`flowName`（初值 `initial?.action?.flow_name ?? ""`）、`teams`、`flows`、`flowLoadError`。进入流程模式时调用 `listTeams("")`，选定团队后调用 `listFlows("", teamId)`；两步任一失败把 `errorDetail(err)` 写进 `flowLoadError`。
  2. 在「名称」输入框之后、`{/* Workspace */}` 之前插入「执行内容」两段式选择器（两个按钮，`aria-pressed` 标记当前项），默认选中「发送提示词」。
  3. 提示词模式下，其余表单项的 JSX 一行不改。流程模式下：不渲染「工作空间」「执行模型」「提示词」三项，改为渲染团队下拉与流程下拉；团队列表为空显示 `noTeams`，流程列表为空显示 `noFlows`。
  4. `handleSave`：首句改为 `if (!name.trim()) return;` 加 `if (mode === "prompt" && !prompt.trim()) return;` 加 `if (mode === "flow" && (!flowTeamId || !flowId)) return;`。组装任务对象时，流程模式追加 `action: { type: "run_flow", team_id: flowTeamId, flow_id: flowId, flow_name: flowName }`、`prompt: initial?.prompt ?? ""`，并把 `provider`、`model`、`workspace` 设为 `initial` 上的原值；提示词模式不写 `action` 键，`prompt` 取输入框的值（与现在相同）。两种模式都按 4.1 的约定决定是否带回 `lastFlowRun`、`lastFlowFailure`。
  5. 保存按钮：`disabled={!name.trim() || (mode === "prompt" ? !prompt.trim() : !flowTeamId || !flowId) || saving}`。
- 原因：默认模式下表单只多出一个选择器，默认值仍是「发送提示词」；提示词任务保存出的对象没有 `action` 键。

### 5.9 `desktop/src/components/automation/TaskList.tsx`、`AutomationTab.tsx` 与文案

- 位置：`TaskList` 的展开区，锚点

```tsx
              <div className="border-t border-border px-3 py-2 text-xs text-text-muted space-y-1">
                <div className="line-clamp-3">
                  <span className="text-text-faint">{t("automation.promptLabel")}</span>{task.prompt}
                </div>
```

- 改之前：展开区依次是提示词、工作空间、模型、上次执行、日志按钮。
- 改之后：
  1. 展开区第一行按 `isFlowTask(task)` 分支：流程任务渲染 `<span className="text-text-faint">{t("automation.flow.target", { name: task.action.flow_name || task.action.flow_id })}</span>`，并且不渲染工作空间与模型两行；其余任务保持原来的三段 JSX。
  2. 新增状态 `flowRunByTask`（键是任务 id，值是 `{ run?: FlowRunRecord; error?: string }`）。`useEffect` 的依赖是 `expandedId`：`expandedId` 对应的流程任务带 `lastFlowRun` 时调用一次 `getFlowRun("", task.lastFlowRun.run_id)`。
  3. 「上次执行」块之后、日志按钮之前插入流程块（仅 `isFlowTask(task)` 时渲染）：
     - `task.lastFlowFailure` 存在：一行红字，`{t("automation.flow.triggerFailed")}` 加 `{t(flowFailureTextKey(code))}`。
     - `task.lastFlowRun` 不存在：`{t("automation.flow.neverStarted")}`。
     - `task.lastFlowRun` 存在：`{t("automation.flow.lastRun")}` 加状态文字（优先 `flowRunByTask[id].run.status`，其次 `lastFlowRun.status`，文字取 `t(\`automation.flow.runStatus.${status}\`)`）加 `relativeTime(updated_at)` 加 `{t("automation.flow.runId", { id: run_id })}`；加载失败时追加 `t("automation.flow.runLoadFailed", { error })`。
     - 两个按钮：「刷新运行状态」重新调用 `getFlowRun`；「查看运行详情」切换 `runDetailOpen`，打开时按 `node_runs` 的键顺序列出每个节点的 id、`nodeStatus.<status>` 与 `output_summary`（截前 200 个字符），有 `error` 时显示 `t("automation.flow.runError", { code, message })`，`artifact_refs` 非空时显示 `t("automation.flow.artifacts", { n })`。
  4. `AutomationTab.tsx` 的 `handleRunNow`：把 `text: i18n.t("automation.runTriggered", { ns: "workspace" }),` 换成 `text: i18n.t(runNowHintKey(task), { ns: "workspace" }),`，并 import `runNowHintKey`。
- 文案：在 `desktop/locales/zh/workspace.json` 与 `desktop/locales/en/workspace.json` 的 `"automation": {` 对象内、`"rerunAfterReview": …,` 之后插入 `"flow": { … }`，键集合见 4.1。`failureReason` 的 10 条中文依次是：Studio 没有提供流程接口（团队空间已关闭或 Studio 版本过旧）。、团队不存在，可能已被删除。、流程不存在，可能已被删除。、没有权限启动这个流程。、同时运行的流程已到上限（8 个），本次没有启动。、启动请求不合法。、流程数据读取失败。、流程接口返回错误。、无法连接 Studio，请确认本机 agx serve 已启动。、流程接口的响应里没有运行编号，无法确认是否已启动。
- 原因：流程任务没有会话，也没有工作空间与模型可显示；状态要实时读，因为触发成功那一刻的状态永远是 `running`。

### 5.10 测试文件

| 文件 | 状态 | 内容 |
| --- | --- | --- |
| `desktop/tests/automation-flow-run.test.ts` | 新增 | 5.1 纯模块的用例，加一条读 `desktop/electron/main.ts` 源码的接线断言 |
| `desktop/tests/automation-flow-api.test.ts` | 新增 | `flow-api.ts` 与 `flow-task.ts` 的用例，`vi.mock("../src/utils/studio-fetch")` 的写法照抄 `desktop/src/components/teams/api.test.ts` 第 27-33 行 |
| `desktop/tests/automation-task-form.test.tsx` | 新增，首行 `// @vitest-environment jsdom` | 挂载 `TaskFormPanel`；`window.agenticxDesktop` 只提供 `getApiBase`、`getApiAuthToken`（都返回空串）与 `chooseDirectory`；`fetch` 用 `vi.stubGlobal` 替换 |
| `desktop/tests/automation-flow-i18n.test.ts` | 新增 | 写法照抄 `desktop/src/components/teams/team-space-i18n.test.ts`，范围换成 `automation.flow` |
| `desktop/src/components/automation/typecheck.test.ts` | 新增 | 写法照抄 `desktop/src/components/teams/typecheck.test.ts`，根文件换成 `automation/` 目录下的 `.ts`、`.tsx` |
| `desktop/tests/automation-task-list.test.tsx` | 扩充 | 追加流程任务的四个用例；文件顶部增加 `vi.mock("../src/utils/studio-fetch", …)` |

## 6. FR / NFR / AC

- **FR-1**：WHEN 任务记录里没有 `action`（改动前落盘的全部任务）或 `action` 形状不对，THEN 该任务按普通提示词任务处理：调度、建会话、`/api/chat`、结果记录、列表显示与改动前一致，保存出的任务对象里没有 `action` 键。
  - AC-1.1：`desktop/tests/automation-flow-run.test.ts` :: `legacyTaskWithoutActionIsTreatedAsPromptTask` — 断言 `readAutomationFlowAction(undefined)`、`readAutomationFlowAction(null)`、`readAutomationFlowAction({ type: "run_flow" })`、`readAutomationFlowAction({ type: "run_flow", team_id: "t1", flow_id: "" })` 都返回 `undefined`；对构造数据 `{ id: "t1", name: "旧任务", prompt: "p", frequency: { type: "daily", time: "09:00", days: [1] }, enabled: true, createdAt: "2026-01-01T00:00:00.000Z" }` 执行 `applyRunOutcome(task, { ok: true }, { trigger: "schedule", nowIso: "2026-01-02T09:00:00.000Z" })`，结果里没有 `action`、`lastFlowRun`、`lastFlowFailure` 三个键。
  - AC-1.2：`desktop/tests/automation-task-list.test.tsx` :: `promptTaskRowsRenderWithoutFlowSection` — 用现有 `ROWS`（三条任务都不带 `action`）依次展开，断言每行文本不含「流程：」「最近一次运行」「最近一次触发失败」「查看运行详情」，展开后 `studioFetchMock` 的调用次数为 0。
  - AC-1.3：`desktop/tests/automation-task-form.test.tsx` :: `defaultFormSavesPromptTaskWithoutActionKey` — `initial` 为 `null` 挂载表单，断言「发送提示词」按钮 `aria-pressed` 为 `true`；填入名称「日报」与提示词「总结今天」后点保存，`onSave` 收到的对象满足 `"action" in task === false`、`task.prompt === "总结今天"`。
  - AC-1.4：`desktop/tests/automation-flow-run.test.ts` :: `mainProcessGuardsFlowBranchInsideRunAutomationTaskHttp` — 读取 `desktop/electron/main.ts` 源码，断言 `runAutomationTaskHttp` 函数体内先出现 ``const base = `http://127.0.0.1:${port}`;``，其后 3 行之内出现 `readAutomationFlowAction(task.action)`，再其后出现 `if (flowAction) return runAutomationFlowTaskHttp(task, base, token, flowAction);`；并断言源码里 `triggerAutomationFlowRun(` 只出现在 `runAutomationFlowTaskHttp` 一个函数里。
- **FR-2**：WHEN 用户在任务表单里把「执行内容」选为「运行团队流程」并选定团队与流程后保存，THEN 任务带有 `action: { type: "run_flow", team_id, flow_id, flow_name }`；团队与流程列表来自 `GET /api/teams` 与 `GET /api/flows?team_id=`。
  - AC-2.1：`desktop/tests/automation-task-form.test.tsx` :: `flowModeSavesRunFlowAction` — `studioFetchMock` 对 `GET /api/teams` 返回 `{ teams: [{ id: "t1", name: "一组" }] }`，对 `GET /api/flows?team_id=t1` 返回 `{ flows: [{ flow_id: "f1", team_id: "t1", name: "周报流程", description: "" }] }`；切到「运行团队流程」后断言不出现提示词输入框，保存按钮为 disabled；选团队「一组」与流程「周报流程」、填名称后保存，`onSave` 收到的 `task.action` 等于 `{ type: "run_flow", team_id: "t1", flow_id: "f1", flow_name: "周报流程" }`，`task.prompt === ""`。
  - AC-2.2：`desktop/tests/automation-task-form.test.tsx` :: `editingLegacyTaskOpensInPromptMode` — `initial` 为 AC-1.1 的构造数据加 `id: "t1"`，断言「发送提示词」为选中状态，提示词输入框的值为「p」。
  - AC-2.3：`desktop/tests/automation-flow-api.test.ts` :: `listFlowsAndTeamsFollowStudioContract` — `listFlows("tok", "t1")` 断言 `studioFetchMock` 收到的路径是 `/api/flows?team_id=t1`、方法为 GET、`apiToken` 为 `"tok"`，返回值等于响应里的 `flows`；`studioFetchMock` 返回 404 `{"detail":"Not Found"}` 时 `await expect(listFlows("tok", "t1")).rejects.toMatchObject({ status: 404, detail: "Not Found" })`，且 `isTeamRouteMissing(err)` 为 `true`。
- **FR-3**：WHEN 带流程动作的任务到点触发，THEN 不创建会话、不调用 `/api/chat`，而是向 `${base}/api/flows/${encodeURIComponent(flow_id)}/runs` 发 `POST`，请求体 `{team_id, actor: "local-owner"}`；成功后任务记录写入 `lastFlowRun`，`lastRunStatus` 为 `success`。
  - AC-3.1：`desktop/tests/automation-flow-run.test.ts` :: `triggerPostsFlowRunWithTeamAndActor` — 构造任务 `{ id: "t1", action: { type: "run_flow", team_id: "t1", flow_id: "f1" } }`，`fetchImpl` 返回 `new Response(JSON.stringify({ run: { run_id: "r1", status: "running", created_at: "2026-12-18T01:00:00.000Z" } }), { status: 200 })`，`nowIso: "2026-12-18T01:00:01.000Z"`；断言 `fetchImpl` 只被调用一次，参数为 `http://127.0.0.1:8000/api/flows/f1/runs` 与 `{ method: "POST", headers: { "Content-Type": "application/json", "x-agx-desktop-token": "tok" }, body: JSON.stringify({ team_id: "t1", actor: "local-owner" }) }`；返回值等于 `{ ok: true, run: { run_id: "r1", status: "running", started_at: "2026-12-18T01:00:01.000Z" } }`。
  - AC-3.2：`desktop/tests/automation-flow-run.test.ts` :: `flowBranchNeverCallsChatOrSessionEndpoints` — 同上调用一次，断言 `fetchImpl` 收到的 URL 不含 `/api/chat`、`/api/sessions`，且不调用 `/api/taskspace/workspaces`。
  - AC-3.3：`desktop/tests/automation-flow-run.test.ts` :: `applyFlowTriggerStartedRecordsRunRef` — 构造任务 `{ id: "t1", lastFlowFailure: { code: "network_error", detail: "d", at: "a" } }`，执行 `applyFlowTriggerStarted(task, { run_id: "r1", status: "running", started_at: "s" })`；断言结果的 `lastFlowRun` 等于传入的引用、`"lastFlowFailure" in result === false`、原对象未被修改（`task.lastFlowFailure` 仍在）。
- **FR-4**：WHEN 用户对流程任务点「立即执行」，THEN 走与到点触发相同的流程分支，并把结果记在任务上；提示文案换成流程任务的文案。
  - AC-4.1：`desktop/tests/automation-flow-api.test.ts` :: `runNowHintSelectsFlowCopyForFlowTasks` — 断言 `runNowHintKey({ action: { type: "run_flow", team_id: "t1", flow_id: "f1" } })` 等于 `"automation.flow.runTriggered"`，`runNowHintKey({})` 与 `runNowHintKey({ action: { type: "other" } })` 等于 `"automation.runTriggered"`。
  - AC-4.2：`desktop/tests/automation-flow-run.test.ts` :: `runNowHandlerSharesRunAutomationTaskHttp` — 读取 `desktop/electron/main.ts` 源码，在 `ipcMain.handle("run-automation-task-now"` 与下一个 `ipcMain.handle("` 之间的片段里断言出现 `const result = await runAutomationTaskHttp(task, {`；在 `private async executeTask(task: AutomationTaskData): Promise<void> {` 之后的 10 行之内断言出现同一个调用。
- **FR-5**：WHEN 触发请求失败（流程接口未注册、`team_not_found`、`flow_not_found`、`flow_forbidden`、`flow_run_limit_reached`、请求不合法、存储损坏、其它非 2xx、网络失败或超时、响应缺 `run_id`），THEN 任务记录写入 `lastFlowFailure`（含取值与摘要）且 `lastRunStatus` 为 `error`；一次触发失败不抛出异常，不影响同一时刻触发的其它任务。
  - AC-5.1：`desktop/tests/automation-flow-run.test.ts` :: `triggerFailuresAreClassifiedAndNeverThrown` — `it.each` 十行构造数据：`fetchImpl` 抛出 `new TypeError("fetch failed")` 期望 `network_error`；返回 404 `{"detail":"Not Found"}` 期望 `flow_api_unavailable`；404 `{"detail":"team_not_found"}` 期望 `team_not_found`；404 `{"detail":"flow_not_found"}` 期望 `flow_not_found`；403 `{"detail":"mentor_permission_denied"}` 期望 `flow_forbidden`；409 `{"detail":"flow_run_limit_reached"}` 期望 `flow_run_limit_reached`；422 `{"detail":{"code":"invalid_flow_payload","errors":["team_id is required"]}}` 期望 `flow_invalid_request`；500 `{"detail":"flow_storage_corrupt"}` 期望 `flow_storage_error`；503 `{}` 期望 `flow_api_error`；200 `{"run":{}}` 期望 `bad_response`。每行断言：`await expect(...).resolves` 不抛出，结果的 `ok === false`、`failure.code` 等于期望值、`failure.detail` 非空、`failure.at` 等于传入的 `nowIso`、`error` 是非空字符串。
  - AC-5.2：`desktop/tests/automation-flow-run.test.ts` :: `triggerTimesOutAsNetworkError` — `fetchImpl` 返回一个只在 `signal` 触发 `abort` 时拒绝的 Promise，`timeoutMs: 20`；断言 1 秒内得到 `{ ok: false, failure: { code: "network_error" } }`。
  - AC-5.3：`desktop/tests/automation-flow-run.test.ts` :: `applyFlowTriggerFailedRecordsReason` — 构造任务 `{ id: "t1", lastFlowRun: { run_id: "r0", status: "succeeded", started_at: "s0" } }`，执行 `applyFlowTriggerFailed(task, { code: "flow_run_limit_reached", detail: "HTTP 409", at: "a1" })`；断言结果的 `lastFlowFailure` 等于传入值、`lastFlowRun.run_id === "r0"`、原对象未被修改。
  - AC-5.4：`desktop/tests/automation-flow-run.test.ts` :: `failingTriggerDoesNotAffectConcurrentTriggerOfAnotherTask` — `fetchImpl` 对 URL 以 `/f_missing/runs` 结尾的调用返回 404 `{"detail":"flow_not_found"}`，其余返回 200 `{ run: { run_id: "r_ok", status: "running" } }`；`await Promise.all([triggerAutomationFlowRun(taskA, opts), triggerAutomationFlowRun(taskB, opts)])`，任务 A 的 `flow_id` 为 `f_missing`、任务 B 为 `f_ok`；断言 A 的结果 `ok === false` 且 `failure.code === "flow_not_found"`，B 的结果 `ok === true` 且 `run.run_id === "r_ok"`。
  - AC-5.5：`desktop/tests/automation-task-list.test.tsx` :: `flowTaskShowsTriggerFailureReason` — 任务 `{ id: "task_flow_err", name: "Synth Flow Error", prompt: "", action: { type: "run_flow", team_id: "t1", flow_id: "f1" }, lastRunAt: isoAgo(60_000), lastRunStatus: "error", lastRunError: "流程触发失败：flow_run_limit_reached（HTTP 409 flow_run_limit_reached）", lastFlowFailure: { code: "flow_run_limit_reached", detail: "HTTP 409", at: isoAgo(60_000) } }`；展开后断言行内文本含「最近一次触发失败：」与「同时运行的流程已到上限（8 个），本次没有启动。」，且含「尚未启动过运行」。
- **FR-6**：WHEN 流程任务已有 `lastFlowRun` 且用户展开该任务行，THEN 列表请求 `GET /api/flows/runs/{run_id}` 并显示最近一次运行的状态、更新时间与运行 ID；用户点「查看运行详情」后在行内看到每个节点的状态与输出摘要、运行错误与产物数量。
  - AC-6.1：`desktop/tests/automation-flow-api.test.ts` :: `getFlowRunReadsRunRecord` — `studioFetchMock` 返回 `{ run: RUN }`（`RUN` 为 `{ run_id: "r1", team_id: "t1", flow_id: "f1", status: "waiting_human", current_node_id: "n2", node_runs: { n1: { status: "succeeded", attempts: 1, output_summary: "草稿" }, n2: { status: "running", attempts: 1, output_summary: "" } }, artifact_refs: [], error: null, created_at: "2026-12-18T01:00:00.000Z", updated_at: "2026-12-18T01:05:00.000Z" }`）；断言 `getFlowRun("tok", "r1")` 的调用路径是 `/api/flows/runs/r1`、方法 GET、`apiToken` 为 `"tok"`，返回值等于 `RUN`。
  - AC-6.2：`desktop/tests/automation-task-list.test.tsx` :: `flowTaskShowsLiveRunStatusAndOpensRunDetail` — 任务 `{ id: "task_flow", name: "Synth Flow Task", prompt: "", action: { type: "run_flow", team_id: "t1", flow_id: "f1", flow_name: "周报流程" }, lastRunAt: isoAgo(5 * 60_000), lastRunStatus: "success", lastFlowRun: { run_id: "r1", status: "running", started_at: isoAgo(5 * 60_000) } }`，`studioFetchMock` 返回 `{ run: { ...RUN, updated_at: isoAgo(5 * 60_000) } }`；断言未展开时 `studioFetchMock` 调用次数为 0；展开后断言调用一次且路径为 `/api/flows/runs/r1`，行内文本含「流程：周报流程」「最近一次运行：」「等待人工确认」「5 分钟前」「运行 ID：r1」，不含「提示词：」；点「查看运行详情」后文本含「n1」「成功」「草稿」「n2」「运行中」。
  - AC-6.3：`desktop/tests/automation-task-list.test.tsx` :: `flowTaskWithoutRunShowsNotStarted` — 任务带 `action` 但没有 `lastFlowRun`（AC-5.5 的任务去掉 `lastFlowFailure`，`lastRunStatus` 为 `success`）；展开后断言文本含「尚未启动过运行」，`studioFetchMock` 调用次数为 0。
  - AC-6.4：`desktop/tests/automation-task-list.test.tsx` :: `runStatusLoadFailureIsReported` — AC-6.2 的任务，`studioFetchMock` 返回 404 `{"detail":"flow_run_not_found"}`；展开后断言文本含「读取运行状态失败：flow_run_not_found」「运行中」与「5 分钟前」（时间取 `lastFlowRun.started_at`）。
- **FR-7**：WHEN 本规划新增的界面在中文或英文下显示，THEN `automation.flow` 下的文案键在中英文文件里一一对应，英文文案不含中文字符。
  - AC-7.1：`desktop/tests/automation-flow-i18n.test.ts` :: `flowKeysAlignBetweenZhAndEn` — 断言 `flattenMessageKeys(zhWorkspace.automation.flow).sort()` 等于 `flattenMessageKeys(enWorkspace.automation.flow).sort()`，并断言键集合包含 `failureReason` 下 10 个取值与 `runStatus` 下 6 个取值。
  - AC-7.2：`desktop/tests/automation-flow-i18n.test.ts` :: `everyFlowKeyUsedInCodeExistsInBothLocales` — 用正则 `/\bt\(\s*"(automation\.flow\.[A-Za-z0-9_.]+)"/g` 扫描 `desktop/src/components/automation/*.tsx` 里写死的键，连同表驱动用到的 21 个键（`failureReason.*` 10 个、`runStatus.*` 6 个、`nodeStatus.*` 5 个），逐个断言中英文都是字符串。
  - AC-7.3：`desktop/tests/automation-flow-i18n.test.ts` :: `englishFlowStringsContainNoChinese` — 断言 `enWorkspace.automation.flow` 下所有字符串都不匹配 `/[\u4e00-\u9fff]/`。
- **NFR-1**：WHEN 本规划改动的文件做类型检查，THEN `desktop/src/components/automation/` 下的文件与主进程全部文件没有类型错误。
  - AC-N1.1：`desktop/src/components/automation/typecheck.test.ts` :: `automationFilesPassTypeCheck` — 以 `desktop/src/components/automation/` 下的 `.ts`、`.tsx` 文件为根文件创建 TS 程序，只保留这些根文件上的诊断，断言为空数组。
  - AC-N1.2：`cd desktop && npx tsc --noEmit -p electron/tsconfig.json` 退出码为 0（命令见第 7 节，`desktop/electron/automation-flow-run.ts` 在 `electron/tsconfig.json` 的 `include: ["*.ts"]` 范围内）。
- **NFR-2**：触发请求不长时间占用进程：请求有 15 秒超时，定时器在请求结束后清掉（AC-5.2 覆盖超时；`clearTimeout(timer)` 写在 `finally` 里）。

## 7. 测试命令

运行前不需要启动 Studio：全部用例用假的 `fetch` 与 `studioFetch` 替身。主进程纯模块的用例同时覆盖「旧数据可读」与「普通任务行为不变」。

```bash
cd desktop && npx vitest run tests/automation-run-health.test.ts tests/automation-task-list.test.tsx tests/automation-task-form.test.tsx tests/automation-flow-run.test.ts tests/automation-flow-api.test.ts tests/automation-flow-i18n.test.ts src/components/automation/typecheck.test.ts
```

```bash
cd desktop && npx tsc --noEmit -p electron/tsconfig.json
```

验收项（不进入完成判定，由验收人手动执行；前提是 `nat-06` 已合入且 `AGX_TEAM_SPACE` 处于开启状态）：

```bash
cd desktop && npm run build
```

1. 启动 Near，在「定时任务」里点「添加任务」，把「执行内容」切到「运行团队流程」，选一个团队和一个流程，保存后点「立即执行」；展开该任务，看到「最近一次运行：运行中」，随后状态随流程推进变化。
2. 在 Studio 侧调用 `GET /api/flows/runs?team_id=<团队 id>`，能看到 `created_by` 为 `local-owner` 的运行记录。
3. 把该任务的 `flow_id` 改成不存在的值（编辑任务后无法保存时，直接改 `automation_tasks.json` 里该任务的 `action.flow_id`），再点「立即执行」；展开任务，看到「最近一次触发失败：流程不存在，可能已被删除。」。
4. 关闭 `AGX_TEAM_SPACE` 后重启 Studio，点「立即执行」；展开任务，看到「最近一次触发失败：Studio 没有提供流程接口…」。

### 7.1 完成判定

- 判定命令：`cd /Users/damonli/myWork/AgenticX/desktop && npx vitest run tests/automation-run-health.test.ts tests/automation-task-list.test.tsx tests/automation-task-form.test.tsx tests/automation-flow-run.test.ts tests/automation-flow-api.test.ts tests/automation-flow-i18n.test.ts src/components/automation/typecheck.test.ts && npx tsc --noEmit -p electron/tsconfig.json`

## 8. 回滚方式

- 没有配置开关：新行为只对带 `action` 字段的任务生效，普通任务不经过新代码。
- 回退方式：`git revert` 本规划名下的那一个提交。回退后 `automation_tasks.json` 里带 `action` 的任务会被旧代码当成提示词任务，到点后因提示词为空而失败（「任务提示词为空」），定时触发连续失败 3 次后自动暂停。回退前先在任务列表里停用或删除名称下带「流程：」字样的任务。
- 不需要数据迁移：三个新字段都是可选的，新旧代码读写同一个文件互不报错（旧代码会原样保留它不认识的键）。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
desktop/src/components/automation/**
desktop/tests/automation-task-list.test.tsx
desktop/tests/automation-task-form.test.tsx
desktop/tests/automation-flow-run.test.ts
desktop/tests/automation-flow-api.test.ts
desktop/tests/automation-flow-i18n.test.ts
desktop/locales/zh/workspace.json
desktop/locales/en/workspace.json
desktop/src/global.d.ts
desktop/electron/automation-flow-run.ts
desktop/electron/main.ts
```

- 不得碰的文件或函数：
  - `desktop/electron/main.ts` 只允许改第 5 节列出的五处：第 99 行的 import、`interface AutomationTaskData`、`runAutomationTaskHttp` 开头的分支、新增的 `runAutomationFlowTaskHttp` 与 `persistAutomationFlowFields`、`save-automation-task` 处理函数里的两行。`AutomationScheduler` 的 `start`、`stop`、`reload`、`tick`、`isWithinDateRange`、`shouldRun`、`executeTask`，`invokeAutomationUserTurnWithSignal`、`drainSseChatResponse`、`createAutomationTaskSession`、`persistAutomationTaskSession`、`checkAutomationSessionBinding`、`cancel-automation-task-run` 处理函数、`run-automation-task-now` 处理函数都不得修改。
  - `desktop/electron/automation-run-health.ts`、`desktop/electron/preload.ts`、`desktop/electron/` 下的其它文件。
  - `desktop/src/App.tsx`、`desktop/src/store.ts`、`desktop/src/components/teams/`（只 import `TEAM_SPACE_ACTOR`、`TeamApiError`、`isTeamApiError`、`listTeams`、`errorDetail`，不改文件）、`desktop/src/utils/studio-fetch.ts`、`desktop/src/components/SettingsPanel.tsx`。
  - `desktop/tests/automation-run-health.test.ts` 与 `desktop/tests/fixtures/automation_run_health_cases.json`。
  - `agenticx/` 全部、`enterprise/` 全部。
  - `desktop/locales/*/workspace.json` 里 `automation.flow` 之外的键，以及其它命名空间的文案文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

# ED-074 手机网页任务进度与完成通知

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划基线分支 `integration/enterprise-delivery`，提交 `f4e1037b99d2b07b453dd0e0b9b3520f8f723386`；源码考证于 04 树 `453e79af5`（ED-078/081 已合入），2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

**激活范围裁决（优先于后文提案）**：`agenticx/managed/events/adapter.py:314–325` 对中断与普通结束均可返回 `end_turn`，故 `idle + end_turn` 不能证明任务成功。§5.2、FR-2 及下文全部完成信号、DTO、停订变更冻结，不实施；待能区分中断、失败与成功后重新规划。仅允许修改 `enterprise/apps/web-portal/src/components/WorkspaceShell.modes.test.tsx` 补验 FR-1 和 FR-3 的进度部分。断流用例从非终态运行中历史开始，关闭流后按真实游标轮询，核对重叠帧去重、合并工具行翻转及新文本；不得预置历史 idle 期待继续订阅，不断言任务完成。FR-4 仅复跑。待人工恢复、完成通知、后台和关页送达、真机均未验。

手机网页在页面停留时能实时看到普通任务与深度调研任务的执行进度、页面内以明确终态信号知晓完成；关页推送未获批准前不作硬性要求，分项如实 blocked。

## 2. 根因与证据

对应主规划 G-03（子规划清单 ED-074 与 ED-081 相邻，主规划 W2 的 WT04 队列；ED-081 实时通道已合入，本条在其上分验提醒与通知两个子项）。口径以 `../wave0/04-review.md`（优先于 `04.md`）为准：072–074 目标是手机网页，先验同一门户的会话/历史/产出，再分验登录；074 分验进度和完成通知，未指定必须关页推送——原判断「关闭页面或切后台后应收到通知」不被采纳为本条硬性要求。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 普通托管任务进度通道已在基线：门户流代理按序号产出白名单 DTO 行，视图侧历史拉齐后接流、去重补齐、终态停订（ED-081 已合入面） | `enterprise/apps/web-portal/src/app/api/ma-sessions/[sessionId]/events/stream/route.ts`；`enterprise/apps/web-portal/src/components/MaSessionPeek.tsx` 的订阅/轮询段；`enterprise/features/chat/src/ma-transcript.ts` 的序号单调应用 | 见 ED-081 合入面 |
| 深度调研进度通道既存：运行流路由把运行事件以 SSE 帧下发，面板按事件渲染进度与产物 | `enterprise/apps/web-portal/src/app/api/chat/deep-research/runs/[runId]/stream/route.ts` 的 `GET` 与流构造段；`enterprise/features/chat/src/components/molecules/DeepResearchFilesPanel.tsx` | 35、74、149 |
| idle 不是完成：状态机把 idle 且 `stop_reason.type == "requires_action"` 定义为待人工（挂起动作），其余 idle 才是正常停止；该停止原因在会话行与 idle 事件载荷中保留，但现行状态 DTO 只下发状态行文本、不下发停止原因类型 | `agenticx/managed/events/state_machine.py` 的 `_requires_action` 与会话状态机；`enterprise/apps/agent-runtime/ma_agent_runtime/pg_event_store.py` 的停止原因落库段；`enterprise/apps/web-portal/src/lib/ma-public-dto.ts` 的状态行映射 | 140；490、536；159 |
| 现行终态判定过宽：适配器的终态判定把任意 idle（不看停止原因）当终态并据此停订，新一轮运行前会误截断；桌面适配器对 idle 已按停止原因区分待处理与空闲 | `enterprise/features/chat/src/ma-transcript.ts` 的 `isMaTerminalState`；`desktop/src/utils/ma-event-adapter.ts` 的 idle 处理（停止原因分支） | 64 至 80；applyIdle 段 |
| 可见性监听与补齐无关：外壳的 `visibilitychange` 只触发登录续期，peek 无任何可见性监听；补齐来自流关闭后轮询与序号去重，不来自切前台事件 | `enterprise/apps/web-portal/src/components/WorkspaceShell.tsx` 的续期效果段；`enterprise/apps/web-portal/src/components/MaSessionPeek.tsx`（全文无 `visibility` 命中，已核对） | 403；全文 |
| 门户与 feature-chat 内无 Web Push / Service Worker / Notification API 的任何实现（已检索：无 `sw.js`、无 manifest、无 `PushManager`/`Notification` 调用），关页推送能力确不存在 | 门户与 feature-chat 源码检索（`Notification`/`PushManager`/`serviceWorker`/`VAPID` 零命中，仅历史同步协调器的 `visibilitychange` 监听存在） | 见左列 |
| 可见性变化的既有处理只有历史同步一处：页面回到可见时触发待同步历史的冲刷，任务流式订阅不依赖该面、靠自身序号补齐 | `enterprise/features/chat/src/history-outbox.ts` 的可见性处理段 | 583 至 602 |
| 窄屏挂载面已合入：同一外壳抽屉、托管 peek 整幅主区、面板 overlay 三者均已在 ED-072 离线回归覆盖（390px） | ED-072 已合入的模式与布局测试面（04 基线）；外壳窄屏段见 ED-072 计划证据表 | 见 ED-072 |
| 当前终态呈现缺口：peek 在终态时仅靠状态行文本（已映射为中文状态）表达结束，无独立于行内文本的完成信号行——页面停留的完成感知只剩逐行阅读 | `enterprise/apps/web-portal/src/components/MaSessionPeek.tsx` 的行渲染段（ED-081 合入面） | 行渲染段 |

结论：本条拆成三项分验，严禁合并冒充。进度项可离线以合成流在真实组件上证明（工具行按标识合并后的状态翻转、真实断流后的轮询补齐去重）；完成信号项必须先解决语义可靠性——idle 仅在停止原因类型为正常停止（`end_turn`）时才是成功终态，`requires_action` 的 idle 是待人工、缺失或未知停止原因不作任何完成宣称，此可靠语义落地（DTO 增带停止原因类型、适配层三态判定分离）之前该分项保持 blocked、不得添加会误报的完成通知；关页推送项在无 Service Worker/Push 基建且未经批准前保持 blocked 分项，不得以页内信号冒充关页送达。深度调研进度只作同口径回归，不借其专项完成通知冒充普通任务结论。

## 3. In scope / Out of scope

### In scope

- 手机网页（390px 等价视口）托管任务实时进度的组件级合成验证：流帧逐条到达的工具行与状态行在终态前可见（见 5.1）。
- 页内完成信号最小实现：终态到达时在 peek 内渲染明确完成/终止信号行（仅此一处生产改动，见 5.2）。
- 切后台再回前台的补齐一致性验证：可见性切换不丢不重（见 5.1 同组用例）。
- 深度调研面板窄屏进度回归复跑（只跑不改，见 5.3）与真实手机现场协议（5.4）。

### Out of scope

- 关页/后台推送（Web Push、Service Worker、VAPID、订阅管理、权限弹层）：未获批准不实施，本条只记录其缺失分项与待批面（见第 4 节）。
- 原生移动端（`mobile/`）轮询与通知实现、桌面端通知面。
- 深度调研运行协议与面板语义变更；托管流协议本身（ED-081 已冻结面只消费不改）。
- 以静态状态行、完成态整拉或深研专项冒充执行中进度。

## 4. 契约引用

实现 C-01（交付记录）与 C-02（对齐任务，跨端同次运行），字段原样照抄；进度分项与通知分项在证据中分开记账，任一分项未验时整条上限 blocked：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-074`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。无新开关；回滚同 C-01。`reason` 须分段写明进度分项、页内完成信号分项与关页推送分项现状。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。本条的 `event_refs` 只填执行中实际观察到的序号引用（`seq:<n>`），关页推送分项不进终态依据。
- 终态语义（本条定死）：状态 DTO 行新增可选字段 `stopReasonType`，仅 `session.status_idle` 行可带，取值仅当原事件载荷 `stop_reason.type` 为字符串时透传该枚举值（不翻译、不追加任何内部字段，缺失即整字段省略）。完成判定三态分离：idle 且 `stopReasonType` 为 `end_turn` → 成功终态（允许「任务已完成」信号）；idle 且为 `requires_action` → 待人工处理（状态行显示该口径、不显示完成信号、继续轮询等待恢复）；idle 其余（含缺失/未知停止原因）→ 未知（不显示完成信号、继续轮询）；`terminated` → 已终止（非成功）。流关闭、报错或轮询耗尽永不构成终态，历史重开与实时到达共用同一判定（均按最新有效状态取舍，旧 idle 后跟新行即非终态）。
- 待批面（不在本条实施）：关页推送需要 Service Worker 注册面、Push 订阅存储、VAPID 密钥与权限告知 UX 及部署侧配置，全部属新面建设；本条只记录「未批准、未实施」，不得以页内信号或轮询冒充关页送达。页内完成信号的文案与角色定死：仅成功终态渲染「任务已完成」、终止渲染「任务已终止」两类信号行（`role="status"`，与状态行文本分开存在）；待人工与未知态无信号行、只以状态行口径呈现。

## 5. 改动清单

### 5.1 手机网页实时进度与补齐回归（补测试，预期零生产改动）

- 位置：`enterprise/apps/web-portal/src/components/WorkspaceShell.modes.test.tsx` 的窄屏既有用例同文件（ED-072 已合入）；被测真实面为 `MaSessionPeek` 的流订阅段。
- 改之前：窄屏用例只覆盖开抽屉、历史切换与托管静态打开，无「执行中帧逐条到达」与「真实断流后轮询补齐」的断言；流消费只在适配器层被测。
- 改之后：新增两例，均以 390px 视口真实挂载外壳并打开 peek：
  1. 流帧推进用例：fetch 桩对流端点返回受控 `ReadableStream`（测试侧逐帧喂入白名单 DTO 行：工具运行中、工具完成、助手文本、终态状态），断言以 `toolUseId` 合并出的工具行在终态帧喂入前已以运行中状态可见、结果帧到达后同行翻转（渲染行是合并行，绝不以渲染行序号集等于原始帧序号集作为断言）；流端点之外的历史端点按 ED-078 口径返回拉齐页（流消费路径真实驱动）。
  2. 断流轮询补齐用例：历史先行喂入含旧 idle 的页（停止原因为 `requires_action`），断言 peek 不显示完成信号且仍会订阅/轮询（不以历史 idle 截断后续）；随后令流端点直接关闭（无终态帧），断言 peek 转入轮询并以历史端点再次拉取（不派发任何 `visibilitychange`、不切换 `visibilityState`——peek 本无可见性监听，外壳的该监听只续登录，与补齐无关）；补拉页喂入与历史重叠的旧序号行加新行时，断言行序列无缺口、无重复行；喂入 idle 加 `end_turn` 停止原因后断言完成信号恰出现一次。两例的流桩均只做传输层喂帧，不在桩内模拟外壳或 peek 的内部状态。

### 5.2 页内完成信号（最小生产改动）

- 位置：`enterprise/apps/web-portal/src/components/MaSessionPeek.tsx` 的行渲染段、`enterprise/apps/web-portal/src/lib/ma-public-dto.ts` 的状态行映射（增带停止原因类型）、`enterprise/features/chat/src/ma-transcript.ts` 的终态判定（拆三态）。
- 改之前：终态仅以行内状态文本（已映射状态名）表达，无独立信号行；完成与否需逐行阅读末行确认。
- 改之后：终态判定在适配层拆为三态并由 DTO 停止原因类型驱动：适配器新增 `maLiveVerdict(rows)`（最新状态行决定：idle+`end_turn` 为完成、idle+`requires_action` 为待人工、terminated 为终止、其余 idle/无状态/运行中为未终结），原 `isMaTerminalState` 收敛为「完成或终止」才停订（待人工与未知继续轮询）；peek 仅在完成/终止两态时才在行列表末尾渲染信号行（完成「任务已完成」、终止「任务已终止」），待人工态状态行显示「待人工处理」、未知态只显既有状态口径，均不渲染完成信号。信号行不进入适配器的行模型（仅渲染层派生），不新增任何通知 API 调用、不新增计时器。DTO 侧仅在 `session.status_idle` 行透传原始事件的停止原因类型字符串（缺失整字段省略），其余行不带该字段。

```tsx
// MaSessionPeek 渲染段（终态信号派生，不写入 transcript 行；判定见适配层 maLiveVerdict）
{verdict === "completed" || verdict === "terminated" ? (
  <div role="status" className="...">
    {verdict === "terminated" ? "任务已终止" : "任务已完成"}
  </div>
) : null}
```

### 5.3 深度调研窄屏回归（只跑不改）

- 位置：`enterprise/features/chat/src/components/molecules/DeepResearchFilesPanel.layout.test.tsx` 既有用例与深研运行流既有测试（复跑对象）。
- 改之后：原样复跑并记录结果，确认窄屏 overlay 预览与既有下载路径不因本条改动回退；深研事件面不在本条修改范围，任何发现的窄屏缺口只记录不顺手改（单列待办）。

### 5.4 真实手机现场协议（人工证据，环境就位后执行）

- 位置：证据目录 `.rdflow/local/enterprise-delivery/ED-074/<当前完整提交SHA>/`（含 `task.json`、`onsite-evidence.md` 与双端截图），不新增仓库文件。
- 改之后：按序取证——真实手机浏览器打开同一门户任务并停留页面，截图须拍在终态之前（工具行运行中）与终态信号出现后各一张；断开页面连接停留后再恢复连接，确认轮询补齐后行序列与桌面端最终序列按序号一致且无重复行（渲染行按工具标识合并，不以渲染序号集冒充原始帧全集）；终态画面须连同状态行与信号行一同入镜，`requires_action` 时应为待人工处理口径而非完成信号；关页场景只记录「页面关闭后无通知面」事实并标注待批分项，不以任何页内手段冒充送达。`task.json` 按第 4 节填写，`event_refs` 只填执行中实际观察到的序号引用。证据正文须逐字包含机检标记 `ED-074`、`手机网页` 与 `terminal_state` 各至少一次；独立验收人实际打开截图核对后方可在 C-01 分项记结论，缺真实手机时进度现场分项记 `blocked`，离线结果保留但不顶替。

## 6. FR / NFR / AC

- **FR-1**：WHEN 手机网页窄屏打开执行中的托管任务且流帧逐条到达，THEN 工具行在终态前以运行中可见、结果帧到达后同行翻转，文本与状态行按序到达而不必等整表终态。
  - AC-1.1：`WorkspaceShell.modes.test.tsx` 的流帧用例在 390px 下断言工具合并行在运行中帧后已出现运行中状态、结果帧到达后同行翻转（按工具标识合并核对，不以渲染行序号集等于原始帧集为断言），且未消费终态整表响应。
- **FR-2**：WHEN 最新状态行满足可靠成功语义（idle 且停止原因为正常停止）或终止终态，THEN peek 显示对应唯一信号行；idle 为待人工（`requires_action`）或停止原因缺失/未知时绝不显示完成信号。
  - AC-2.1：`WorkspaceShell.modes.test.tsx` 的信号用例分别喂入 `end_turn` 与 `terminated` 终态帧，断言信号行恰出现一次且文案对应、重复喂同一终态帧不产生第二行信号。
  - AC-2.2：`enterprise/features/chat/src/ma-transcript.test.ts` 的三态用例覆盖：idle+`end_turn` 为完成、idle+`requires_action` 为待人工且不终结、idle 无停止原因为未知、旧 idle 后跟新行为运行中（历史重开与实时共用同一判定）。
- **FR-3**：WHEN 流被关闭或出错且任务未终结，THEN peek 转入按原始游标的轮询补齐：新行按序号追加、重叠帧不重复、补齐后判定与最新状态一致；可见性切换不参与该路径。
  - AC-3.1：`WorkspaceShell.modes.test.tsx` 的断流用例先以历史喂入旧 idle 的 `requires_action` 行并断言无完成信号，再令流关闭并断言轮询历史端点被再次拉取、重叠序号行不复制、随后状态行转为正常完成时信号行恰出现一次。
- **FR-4**：WHEN 深度调研面板在窄屏打开运行中任务，THEN 既有 overlay 预览与进度呈现保持可用（回归确认，不新造断言口径）。
  - AC-4.1：以第 7 节布局测试命令复跑 `DeepResearchFilesPanel.layout.test.tsx` 全绿为离线门，该分项结论只记回归通过、不推及普通任务。
- **FR-5**：WHEN 复验关页推送分项，THEN 在未批准基建时如实记 blocked 且无任何冒充送达的界面或文案；批准后另行立项，不在本条以页内信号顶替。
  - AC-5.1：以 `test -s ".rdflow/local/enterprise-delivery/ED-074/$(git rev-parse HEAD)/task.json" && grep -q '"terminal_state"' ".rdflow/local/enterprise-delivery/ED-074/$(git rev-parse HEAD)/task.json"` 判定对齐记录在位，并由验收人核对其中推送分项确标 blocked（路径以仓库根的 `.rdflow` 目录为准，见第 4 节）。
- **NFR-1**：形态门：交付面不新增原生端代码、不新增推送基建文件与外部依赖；以 `git diff --name-only` 核对变更全部落在第 9 节允许范围内。
  - AC-NFR1.1：验收时以差异清单断言无 `mobile/`、无 service worker 与推送相关新文件混入，且模式与布局既有用例保持全绿。

## 7. 测试命令

运行前准备：离线部分需 `enterprise/` 已装依赖（工作目录 `enterprise/`，企业根视口专用配置入口、jsdom 环境）；现场部分另需真实手机浏览器与同一企业账号（凭据只经运维侧提供，不写入仓库或证据明文），缺任一条件时对应分项记 blocked，不以模拟器或桌面剪贴板结果顶替真机结论。

```bash
pnpm exec vitest run --config vitest.portal-viewport.config.mts apps/web-portal/src/components/WorkspaceShell.modes.test.tsx features/chat/src/components/molecules/DeepResearchFilesPanel.layout.test.tsx
```

现场部分（环境就位后）：按 5.4 在真实手机浏览器执行停留观察、切后台返回、终态确认三段并留截图与序号清单，关页推送只记录缺失事实不实施。

### 7.1 完成判定

- 判定命令：`EVID=".rdflow/local/enterprise-delivery/ED-074/$(git rev-parse HEAD)/onsite-evidence.md" && test -s "$EVID" && grep -q "ED-074" "$EVID" && grep -q "手机网页" "$EVID" && test -s ".rdflow/local/enterprise-delivery/ED-074/$(git rev-parse HEAD)/task.json" && cd enterprise && pnpm exec vitest run --config vitest.portal-viewport.config.mts apps/web-portal/src/components/WorkspaceShell.modes.test.tsx features/chat/src/components/molecules/DeepResearchFilesPanel.layout.test.tsx`
- 说明：本命令在仓库根目录执行，先验当前完整提交 SHA 目录下的现场证据与对齐记录，再跑离线视口回归。退出码为 0 且独立验收人实际核对真机截图后才可按 C-01 分项记结论；缺真实手机、缺终态或关页推送分项未获批时整条上限 `blocked` 并分段记账，离线全绿不等于整项完成。

## 8. 回滚方式

删除 peek 的终态信号行渲染与本条新增测试用例即完成回滚；不涉及任何接口、存储与数据变更。现场证据与 C-01/C-02 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符：

```text
enterprise/apps/web-portal/src/components/MaSessionPeek.tsx
enterprise/apps/web-portal/src/components/WorkspaceShell.modes.test.tsx
enterprise/features/chat/src/components/molecules/DeepResearchFilesPanel.layout.test.tsx
enterprise/apps/web-portal/src/lib/ma-public-dto.ts
enterprise/features/chat/src/ma-transcript.ts
enterprise/features/chat/src/ma-transcript.test.ts
```

- 不得碰的文件或函数：原生移动端 `mobile/` 全部、桌面端全部、托管流路由（ED-081 已合入面，只消费不改）；适配器仅允许本条的终态判定拆分（verdict 与停止原因透传）改动，其余行模型与序号语义冻结、深研运行流路由与面板生产语义（只运行既有测试）、登录与续期实现（ED-073 面）、任何推送基建（service worker、PushManager、VAPID 配置与订阅存储，待批另行立项）、ED-082 归档面文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

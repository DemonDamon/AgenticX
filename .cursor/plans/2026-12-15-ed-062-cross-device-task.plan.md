# ed-062-cross-device-task

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 桌面树分支 `feat/ed-desktop`，提交 `91f3a154bc157e4c28771bdd781c19ac55c38e6f`（基线 `cb6470cbe` 后续提交，登录最小改动已合入该树），2026-12-15。下文行号是核对时的行号；实施时以锚点符号为准，行号移动不按旧行整段替换。本次规划只读核对桌面代码，未联网、未启动桌面、未接触任何真实账号或凭据。

---

## 1. Goal

证明桌面端能以托管会话发起真实云端任务、桌面断开后任务继续在服务端执行、同一账号在网页端能找到并读到最终结果；无同源或无环境时整项记 `blocked`，不臆造标识映射。

## 2. 根因与证据

对应总规划 G-03 与冻结契约 C-02；`../wave0/03-review.md` 第 7 行优先于原盘点：ED-062 由内部联验承担（不等待客户确认）；`useManagedSession.ts:118、177` 只证明桌面本端按会话标识回放事件与续订订阅，不证明门户同源；桌面发起云任务后按账号、任务、会话标识落 C-02 记录，网页端在同账号历史中找到该任务，核对进度、断开后最终结果与刷新后记录；关联 078、079、081 与用例 TC-01（登录/构建/安装前置链）、TC-02（任务结果可见性）；深链、网页续发、双向回显不作为本项前置。总规划第 8 节定序：ED-057 与 ED-061 就绪后联 062、008。

**路径区分（静态核对结论）：**

| 面 | 发起与发送 | 读取与续订 | 归属 |
| --- | --- | --- | --- |
| 托管（云）会话，本规划唯一取证对象 | 桌面托管窗格首次发送时先建云端会话，再以用户消息事件发送 | 先分页回放历史事件，再按最后序号续订实时流；重挂载时重新回放 | 企业账号令牌门控的托管服务，执行在云端环境 |
| 普通本地聊天（不得取证） | 本地后端聊天接口与本地会话存储 | 本地服务流 | 本机进程；其结果不进企业历史，误用会产生假通过 |

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 托管端点门控：企业开关开启、集成访问令牌带约定前缀且有门户地址（优先工作进程地址）才返回托管端点，否则未登录 | `desktop/electron/ma-session-client.ts` 的 `resolveMaEndpoint` | 28 |
| 建会话请求体：含智能体标识、来源固定为桌面，标题与环境标识可选；标识格式非法直接拒绝 | `desktop/electron/ma-session-client.ts` 的 `buildCreateSessionBody`；主进程 `ma-create-session` | 57；9042 |
| 托管请求统一走门户托管接口前缀并带令牌头，错误响应不回泄令牌 | `desktop/electron/ma-session-client.ts` 的 `maRequest` | 76 |
| 会话读取面五件套：获取会话、分页列事件（游标与上限钳制）、发事件（1–10 条）、开流（按游标续订）、关流、建会话 | `desktop/electron/main.ts` 的 `registerManagedSessionIpc` 内 `ma-get-session`、`ma-list-events`、`ma-post-events`、`ma-stream-open`、`ma-stream-close`、`ma-create-session` | 8974、8975、8983、8995、9005、9042 |
| 桌面窗格形态：窗格标识带托管前缀并以智能体标识结尾，会话标识须为 26 位标准标识；本地只记忆最近会话标识列表供恢复 | `desktop/src/utils/ma-pane.ts` 的 `MANAGED_PANE_PREFIX`、`isManagedPane`、`rememberManagedSession`、`forgetManagedSession` | 3、85、319、331 |
| 首次发送即建云端会话；过期记忆会话在服务端不存在时丢弃并重建；执行环境需先注册为可交互环境 | `desktop/src/components/managed/ManagedChatPane.tsx` 创建会话与交互环境注册逻辑；`ManagedChatPane.test.tsx` 的 `creates a cloud session on first send`、`drops a stale remembered session` | 全文；237、304 |
| 发送即乐观上屏并以用户消息事件提交；提交失败回滚乐观行；需人工确认时阻断继续发送 | `desktop/src/hooks/useManagedSession.ts` 的 `sendMessage`（约 229 行，事件提交约 242 行）、中断与人工确认提交 | 229、242 |
| 读取面：先循环分页回放至无更多，再按回放得到的最后序号开流续订；流关闭仅本地退订，不触碰服务端任务 | `desktop/src/hooks/useManagedSession.ts` 的回放循环与 `maStreamOpen(streamId, sid, next.lastSeq)`；复核已确认两锚点 118、177 只证明本端订阅 | 118、177 |
| 事件归约维护最后序号与停止原因：序号不递增的重复事件丢弃；停止原因决定空闲或待确认终态 | `desktop/src/utils/ma-event-adapter.ts` 的序号单调校验、`stopReason` 归约 | 86、260、263 |
| 既有离线基线（可直接复跑） | `desktop/tests/ma-session-client.test.ts`（端点门控、建会话体、流断线续订与退避、错误不泄令牌）、`desktop/src/hooks/useManagedSession.test.tsx`（分页回放后按最后序号开流、发送乐观回滚、卸载关流）、`ManagedChatPane.test.tsx`（首发建会话、记忆会话失效丢弃） | 全文 |
| 普通聊天对照面：本地服务聊天流与本地会话列表，不属于托管接口 | `desktop/src/components/ChatPane.tsx` 与主进程本地会话接口（`/api/chat` 系） | 全文对照 |

**必须保留为未知的事项（不得在离线阶段臆造）：**

- 门户网页历史是否同源：网页端历史（078/079）读取的数据面是否包含托管会话、是否与桌面会话标识同值，静态代码不能证明，必须在真实环境以同一账号实测；未见同源证据前 C-02 中的 `session_ref` 跨端映射只可记为桌面侧标识加「网页侧未见」状态，不得编造对应值。
- 任务标识的独立性：桌面代码中可核的执行单元是托管会话本身（事件以序号递增、停止原因收尾），未见独立于会话的任务标识字段。真实环境若服务端事件另有任务标识字段则按实测记录到 `task_ref`；若无，则 `task_ref` 的别名在记录中指向同一会话别名并注明「无独立任务标识」，不新造协议字段。
- 断开后执行的归属证据：桌面关窗仅关本地流（`ma-stream-close` 与卸载清理），任务继续执行的证据只能来自服务端事件在断开期间继续推进序号，必须以回放对比证明，不能以桌面重新打开时能看到结果倒推全程。

## 3. In scope / Out of scope

### In scope

- 离线阶段（本机可验，不联网）：复跑托管链既有离线基线，并新增一条「卸载后以同一会话标识重挂载、回放重建同一转录与最后序号、再按新序号续订」的离线用例，锁死断开—重连的本端语义。
- 真实环境阶段的联验脚本与判据（第 5.2 节）：同账号桌面发起、断开、服务端继续、网页端找到并读终态、刷新后仍在的逐步操作与 C-02 落盘步骤；无同源或无环境记 `blocked`。
- 关联项边界锁定：078（跨端历史）提供网页侧历史读面，079（多轮历史续聊）提供同账号网页续聊读面，081（任务进度）提供执行中进度读面；本规划只消费其读面证据，不替其实现。

### Out of scope

- 不改托管协议与生产逻辑：主进程托管接口处理、托管客户端、事件归约、托管窗格创建与发送逻辑一律只读；离线用例若复现缺陷，记 `failed` 并停止，不在本规划内修生产代码。
- 不做深链跳转、网页续发消息、桌面与网页双向实时回显（复核已定为非前置）。
- 不把普通本地聊天当托管任务取证，不用本地会话历史冒充跨端结果。
- 不新建标识映射表、不发明任务标识字段、不改 C-02 字段定义；跨端对应关系只能来自真实环境实测记录。
- 不使用真实账号凭据：登录由用户在真实环境本人完成（前置为 ED-061 的登录链），执行方不输入、不保存、不重放任何凭据与会话；总规划第 3.2 节非目标（不以替身冒充实测、不自动提交推送）同样生效。

## 4. 契约引用

实现总规划 C-02（跨端对齐），并继承 C-01 与 C-03 的落盘规约：

- C-02 字段原样照抄：旁文件 `task.json` 的 `account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组且按发生顺序，标识只用脱敏别名且跨端保持同一映射（映射成立的前提是真实环境实测到同源标识，见第 2 节未知事项）；终态 `terminal_state` 取 `completed|failed|cancelled`，无终态不得报成功。`kernel` 记录实际执行内核的名称字符串（由真实环境事件中可核的执行环境或内核字段取值，不得臆造）。`event_refs` 记事件序号引用（形如序号数组的字符串化或事件标识，择一并在记录中注明口径），`artifact_refs` 记结果产物引用；无产物时填空数组不填假值。
- C-01 同规：记录落 `.rdflow/local/enterprise-delivery/ED-062/<完整提交 SHA>/result.json`，字段与状态枚举照抄总规划；离线通过只记离线段，真实段未完成整项记 `blocked`。
- C-03 同规：同目录 `environment.json` 的 `capabilities` 在真实段未完成前不得出现跨端项；离线段最多声明托管离线用例已执行。
- 现行接口名照抄、不新增：桌面桥 `maCreateSession`、`maPostEvents`、`maListEvents`、`maGetSession`、`maStreamOpen`、`maStreamClose`；主进程通道 `ma-create-session`、`ma-post-events`、`ma-list-events`、`ma-get-session`、`ma-stream-open`、`ma-stream-close`；托管服务路径前缀 `/ma/v1` 下的 `/sessions`、`/sessions/<id>`、`/sessions/<id>/events`；事件类型 `user.message`、`user.interrupt`、`user.tool_confirmation`。普通聊天的本地接口不进入本记录。

## 5. 改动清单

本项主体是验证规划：生产代码零改动，仅允许在既有测试文件追加一条离线用例；真实联验为人工操作与记录落盘，不产生代码文件。

### 5.1 `desktop/src/hooks/useManagedSession.test.tsx`（唯一允许新增用例的文件）

- 位置：`useManagedSession` 描述块内，沿用既有假桥工厂与分页回放断言风格。
- 改之前：已有「分页回放后按最后序号开流」「发送乐观回滚」「卸载关流」三例（另人工确认一例），缺少同一会话卸载后重挂载的回放收敛断言——断开—重连语义无离线锁。
- 改之后：新增用例 `replays the same session after remount and resumes from last seq after disconnect`。首程与二程共用同一服务端事件列表（以函数间共享数组建模远端状态）：首程挂载回放后捕获首程流标识、转录行前缀与最后序号并卸载，断言关流恰好以该首程流标识调用（仅断言「曾被调用」不够，必须核对流标识相等）；断开期间向服务端列表追加恰好一条新公开消息事件；二程以同一会话标识重挂载，断言回放首调用游标为 0、读到该新增消息且仅出现一次、首程转录行是二程转录的前缀（逐行相等）、最后序号已推进；再取第二次开流调用的实参断言其流标识为新标识（不等于首程）、会话标识不变、续订游标等于推进后的最后序号——用第二次调用序号与游标核验确实续订，不得用可能只命中首程的整体调用匹配代替；最后经第二程流注入一条更新事件，断言转录继续推进。伪代码：

```ts
const serverEvents = [wire(1, USER_ID, "user.message", { content: [{ type: "text", text: "hi" }] }),
                      wire(2, AGENT_ID, "agent.message", { content: [{ type: "text", text: "ok" }] })];
maListEvents.mockImplementation(async (_sid, afterSeq = 0) =>
  page(serverEvents.filter((e) => e.seq > afterSeq), false, serverEvents.at(-1).seq));

const first = renderHook(() => useManagedSession(SID, { assistantName: "报告助手" }));
await waitFor(() => expect(first.result.current.ready).toBe(true));
const firstStreamId = String(maStreamOpen.mock.calls[0]?.[0]);
const firstRows = [...first.result.current.transcript.rows];
const firstSeq = first.result.current.transcript.lastSeq;
first.unmount();
expect(maStreamClose).toHaveBeenCalledWith(firstStreamId);

// 断开期间服务端新增一条公开消息，本地未参与。
serverEvents.push(wire(3, AGENT_ID_2, "agent.message", { content: [{ type: "text", text: "while away" }] }));

const second = renderHook(() => useManagedSession(SID, { assistantName: "报告助手" }));
await waitFor(() => expect(second.result.current.ready).toBe(true));
const secondRows = second.result.current.transcript.rows;
expect(secondRows.slice(0, firstRows.length)).toEqual(firstRows);
expect(secondRows).toHaveLength(firstRows.length + 1);
expect(second.result.current.messages.filter((m) => m.content === "while away")).toHaveLength(1);
expect(second.result.current.transcript.lastSeq).toBe(firstSeq + 1);
const secondOpen = maStreamOpen.mock.calls[1];
expect(secondOpen?.[0]).not.toBe(firstStreamId);
expect(secondOpen?.[1]).toBe(SID);
expect(secondOpen?.[2]).toBe(firstSeq + 1);
// 经第二程流注入更新事件后继续推进（按既有发帧方式驱动 frames 回调）。
```

为什么这样改：断开后执行与结果读取的本端语义就是「关流不删任务、重挂载全量回放再按序号续订」，这条离线用例是真实联验在桌面侧的最小前置锁；网页同源不在本文件范围。

### 5.2 真实环境联验操作清单（无代码文件，人工执行）

- 位置：一次性图形环境中同提交代码与 ED-061 登录链可用时执行。
- 改之前/之后：无代码改动；按以下顺序执行并逐步留证，任一步缺同源或缺环境立即停并记 `blocked`：
  1. 用户本人在桌面端完成企业登录，在托管窗格发送一条确定性小任务，记录桌面侧会话标识并生成 C-02 别名映射；核对发送确走托管事件提交而非本地聊天（以桌面网络面或界面托管标识为据，二者皆无则停）。
  2. 任务执行中关闭桌面托管窗格并退出桌面端，等待一段大于本地流空窗的时间，期间桌面不参与。
  3. 同一账号登录网页端，在历史列表与会话详情中查找该任务：记录网页侧是否出现、其标识与桌面标识的关系（同值、仅标题/时间可对应、或未见）。未见即停，`session_ref` 映射记未成立，结论 `blocked`。
  4. 桌面端重新打开同一托管会话回放，记录断开期间事件序号如何推进、最终停止原因与终态；网页端刷新后再次打开同一记录，核对进度展示（关联 081）与最终结果、产物引用一致。
  5. 按第 4 节口径落盘 `task.json`：别名在此刻才由实测标识生成，三端标识口径（同值或仅桌面侧可见）写进记录备注字段所属的交付记录 `reason` 中说明，不新造映射。

## 6. FR / NFR / AC

- **FR-1**：托管会话发起与归属门控不变。WHEN 企业登录态缺失或令牌形态不符，THEN 建会话与发事件均被拒且不产生本地会话冒充；登录态就绪时首次发送先建托管会话再发用户消息事件。
  - AC-1.1：`desktop/tests/ma-session-client.test.ts::requires an enabled agx-pat and a base url` 与 `desktop/src/components/managed/ManagedChatPane.test.tsx::creates a cloud session on first send` 必须通过。
  - AC-1.2：`desktop/src/components/managed/ManagedChatPane.test.tsx::drops a stale remembered session` 必须通过，断言记忆会话失效后丢弃重建，不沿用旧标识冒充现任务。
- **FR-2**：回放与续订语义离线锁定。WHEN 托管会话挂载，THEN 先分页回放至无更多事件，再以回放得到的最后序号开流；序号不递增的重复事件被丢弃；卸载只关本地流。
  - AC-2.1：`desktop/src/hooks/useManagedSession.test.tsx::loads paged history then opens stream at lastSeq` 必须通过。
  - AC-2.2：`desktop/src/hooks/useManagedSession.test.tsx::unmount closes stream and clears approvals` 必须通过。
  - AC-2.3：`desktop/src/hooks/useManagedSession.test.tsx::replays the same session after remount and resumes from last seq after disconnect`（第 5.1 节新增）必须通过，且断言强度须同时满足五点：①关流调用以首程实际流标识核对相等（取开流首次调用的流标识比对，不用无参「曾被调用」）；②断开期间服务端新增的恰好一条消息在二程回放中仅出现一次；③首程转录行为二程转录的前缀且逐行相等、二程比首程多一行；④最后序号已推进；⑤第二次开流调用的流标识异于首程、会话标识不变、游标等于推进后的最后序号，并经第二程流注入后续事件验证继续推进。仅两次挂载数据相同或仅用整体匹配只命中首程的断言，不构成对断开期间补齐的证明。
- **FR-3**：断开后执行与终态读取（真实环境）。WHEN 桌面在任务执行中退出、任务在服务端继续，THEN 重开桌面回放能读到断开期间推进的事件与最终停止原因，终态可归入 `completed|failed|cancelled` 之一；桌面侧证据只认托管回放面，本地聊天历史不计。
  - AC-3.1：真实环境留证中回放事件序号在断开前后严格递增且终态事件可定位，记录中 `terminal_state` 与回放停止原因口径一致；无终端事件不得记成功。
  - AC-3.2：WHEN 真实环境不可用或桌面侧无法以托管面重开该会话，THEN 本条记 `blocked`，不以离线用例（AC-2.3）替代真实证据。
- **FR-4**：同账号跨端同源（真实环境）。WHEN 用户在网页端以同一账号打开历史，THEN 能找到该托管任务并读到与桌面回放一致的进度与最终结果（关联 078 历史、079 续聊、081 进度）；找不到或标识不可对应即整项 `blocked`。
  - AC-4.1：网页侧留证中任务的出现位置、标识口径与刷新后仍在的截图或导出记录齐全，且与桌面侧 `session_ref` 的映射关系按实测记入 C-02，不一致即停。
  - AC-4.2：WHEN 网页历史未包含托管会话（同源不成立），THEN C-02 记录中跨端映射标记未成立、整项结论 `blocked`，并把该事实回写给 078/079 而非在本规划内修网页读面。
- **NFR-1**：标识与凭据卫生。C-01/C-02/C-03 记录只含脱敏别名、序号与产物引用，不含令牌、账号凭据、会话内容全文；执行方不接触真实登录凭据。
  - AC-NFR1.1：`desktop/tests/ma-session-client.test.ts::maps errors without leaking the token` 必须通过，且落盘前对三份记录做令牌形态字符串检索无命中（检索式写入联验清单第 5 步执行记录）。

## 7. 测试命令

离线阶段（本机可执行、无需账号与网络；依赖缺失记 `blocked`，不靠联网补装宣称通过）：

```bash
(cd desktop && npx vitest run tests/ma-session-client.test.ts src/hooks/useManagedSession.test.tsx src/components/managed/ManagedChatPane.test.tsx src/utils/ma-event-adapter.test.ts src/components/managed/ManagedTranscript.test.tsx)
```

真实环境阶段不在判定命令内，执行方按第 5.2 节逐步操作；无同源或无环境时该阶段不执行、不以离线结果填充。

### 7.1 完成判定

- 判定命令：`(cd desktop && npx vitest run tests/ma-session-client.test.ts src/hooks/useManagedSession.test.tsx src/components/managed/ManagedChatPane.test.tsx src/utils/ma-event-adapter.test.ts src/components/managed/ManagedTranscript.test.tsx)`
- 判定标准：退出码为 0 只代表离线阶段（FR-1、FR-2、NFR-1 离线断言）通过；整项 `passed` 另须 FR-3、FR-4 真实环境分别留证并落 C-02 记录，缺任一记 `blocked`。TC-01 的登录与构建前置、TC-02 的结果可见性须在真实阶段一并对应记录，不得用离线通过冒充 TC-02 完成。

## 8. 回滚方式

本规划不修改生产代码。回滚只需删除第 5.1 节新增的那一条离线用例（恢复 `useManagedSession.test.tsx` 至实施前），删除联验产生的本地记录草稿；`.rdflow` 下已落盘的 C-01/C-02 记录按总规划「重测保留旧记录」保留不删。真实环境中已发起的任务不在回滚范围（不代用户删除服务端任务），仅停止后续联验步骤。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
desktop/src/hooks/useManagedSession.test.tsx
```

- 不得碰的文件或函数：`desktop/electron/main.ts` 的 `registerManagedSessionIpc` 与 `ma-*` 处理器、`desktop/electron/ma-session-client.ts` 全文、`desktop/src/hooks/useManagedSession.ts`、`desktop/src/utils/ma-event-adapter.ts`、`desktop/src/utils/ma-pane.ts`、`desktop/src/components/managed/**` 生产文件、`desktop/src/components/ChatPane.tsx` 普通聊天面，以及 078/079/081 三项的各自实现文件。
- 不得新造跨端标识映射、不新增任务概念字段、不改托管协议参数名与事件名；同源结论只能来自真实环境实测。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

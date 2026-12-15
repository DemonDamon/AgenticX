# ED-011 澄清补充后的任务重入

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `43c1d5ece7906f113aaad65c62a983253a09eda3`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

### 2026-12-15 补充授权（优先于下文条件范围）

独立复现专项 3 过 1 失败：`test_route_clarify_answer_resumes_and_persists` 同回合报告收到了随机标记，但冷读已答行数为 0。`post_clarify` 成功分支使用不存在的 `managed.session` 导致 AttributeError 被捕获，路由仍返回成功。下文所称已答落盘是设计意图，不是修复前的实测结果。

仅允许在 `agenticx/studio/server.py` 的 `post_clarify` 成功回写块改用 `managed.studio_session` 和现有会话持久化方法。保留原展示用答复、失败分支与 404，不修改 `clarify.py`，不新增存储，不实施 D1。第四例须按请求标识冷读唯一澄清行并核对已答标志和答复正文。专项四例与原两套件全绿后，另在临时工作目录和隔离 HOME、AGX_HOME 中用本机临时回环端口冷启动 Studio，确认 `/api/session`、`/api/avatars`、`/api/sessions` 均返回 200 且进程健康，随后关闭。禁用真实配置与账号。回滚仅撤销本次成功回写变更与新增测试。

同一正常合成任务在澄清挂起后得到结构化补充输入时，补充内容真实进入后续产出且可关联到原任务；同进程同回合续跑与重启后续接两种语义分开证明，重启路径未决前不冒充同回合恢复。

## 2. 根因与证据

对应主规划 G-02，波次 W2。口径以 `../wave0/01-review.md` 对 011 的修正为准：**验授权或补充信息后重入**，与 007 的交叉场景另记、互为不设开工条件。`../wave0/01.md` 第 15 行的原场景（澄清挂起→重启→人工答复→同一 turn 续行）是期望缺口而非已声明的产品语义，本规划按下列分层核对后立项，不把期望当现状。四条相邻语义必须分开：ED-006 是布尔权限审批的主动暂停/人工介入（`ParkedApprovalConfirmGate`）；ED-007 是执行节点跨节点接管（检查点/选主）；ED-008 是节点存活时客户端断开（澄清 pending 的 future 仍在服务端进程内，重连答复属于该层）；本规划 ED-011 只处理澄清类补充输入后的重入关联，重启维度按第 5.3 节决策收敛。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 澄清门有三态：交互门在进程内以 future 阻塞等待结构化答复并支持超时哨兵，无人值守门立即返回 suspended 哨兵；澄清与 ED-006 的布尔确认门是两个不同的门类（开放式问题 vs 权限二值） | `agenticx/runtime/clarify.py` `ClarifyGate`、`AsyncClarifyGate`（_pending future 表 + resolve）、`AutoSuspendClarifyGate` | 40-215 区段（AsyncClarifyGate 68-140 区段） |
| 运行时把澄清门注入每个回合的工具分发上下文，工具返回结构化答复文本后同一回合继续——同进程同回合续跑是现有设计 RSC（tool result 即答复） | `agenticx/runtime/agent_runtime.py` 构造参数 `clarify_gate` 与分发处传参 | 3645、3662、8328 |
| 无人值守路径不阻塞：立即走 suspended 分支收尾并把问题持久化为待办/可见行，回合在哨兵处结束 | `agenticx/cli/agent_tools.py` `_request_clarification`、`_await_clarification_answer` 的 suspended 分支 | 5148-5235 区段 |
| 答复入口已存在：`POST /api/clarify` 以 request_id 向进程内门 future 投递答复，成功后把 answered 状态与答复写回澄清行并持久化（防重载后问题复活）；门无此 pending 时返回 404 | `agenticx/studio/server.py` `post_clarify`，resolve 后回写 `clarification_answered/clarification_answer` 并 persist | 3785-3875 区段 |
| 重启即失联的确切点：进程重启后 `_pending` future 表为空，同 request_id 的 `resolve()` 返回 False → 路由 404；已落盘的澄清行与答复展示态是唯一存续物，没有任何“重启后答复→续接任务”的代码路径 | `agenticx/runtime/clarify.py` `AsyncClarifyGate.resolve`；`agenticx/studio/server.py` `post_clarify` 的 404 分支 | clarify.py 126-140 区段；server.py 3853-3857 区段 |
| 监督器对挂起澄清的尊重只存在进程内：会话被澄清挂住时不自动续跑、不触发墙钟失败，重启后该内存态同样消失 | `agenticx/studio/supervisor.py` `_has_pending_clarification` 分支 | 279-283 区段 |
| 既有离线覆盖的边界：澄清工具级往返、超时/哨兵文本构建、门 resolve 幂等已有用例；**没有回合级用例证明“答复进入后续产出”**（哨兵文本测试只证明挂起收尾，复核要求不得以仅挂起哨兵证明恢复） | `tests/test_request_clarification.py`（227 正常往返、121 哨兵、126 门 resolve）、`tests/test_parked_approval_gate.py`（59 区段的并非 ED-011 面） | 见左 |
| 回合级假模型范式已存在（ED-009 已合入）：脚本化假 LLM 按真实 tool 返回分支、报告内容从返回中抽取、tmp 工作区真实分发——本规划的同进程重入与重启续接都沿用该范式钉住“补充输入→后续产出”关联，假模型决策不冒充产品自主性 | `tests/test_ed009_goal_autonomy.py` 动态分支假模型与 `_collect(run_turn)` | 全文件 |

## 3. In scope / Out of scope

### In scope

- 离线合成层（无需授权）：在单个正常合成任务上钉住“澄清输入进入后续产出”的关联（同进程同回合路径），以及悬挂收尾不被误报为恢复的对照口径（见 5.1）。
- 条件范围（须先过 5.3 决策）：若决策选定“重启后续接”语义，仅允许在 `server.py` 的答复入口与 `clarify.py` 的 pending 查询两处做最小改动（锚点见 5.2），且必须先以红测证明现行 404 失联行为再改。

### Out of scope

- 不做审批挂起（ED-006 的布尔确认门与 parked 审批表）、不做跨节点接管（ED-007 的检查点/选主/任务迁移）、不做客户端断开续跑本身（ED-008 已证明的进程存活语义）；三者的交叉场景只在证据中标注层级，不在本规划立项。
- 不以 `__suspended__`/超时哨兵文本、澄清行已落盘、监督器不自动续跑中的任一项冒充恢复完成；未取得“补充内容进入后续产出”的关联证据前，重启维度一律记未覆盖。
- 不新增事件总线唤醒通道（ED-016）、不改检查点语义（ED-005）；重启后续接若选新回合模式，不触碰原回合的检查点状态。
- 不改门超时默认值与哨兵语义本身；不做真实对话界面验收（桌面渲染归 WT03 取证）。

## 4. 契约引用

实现主规划 **C-01** 的证据侧要求（字段与状态原样照抄）：记录 `.rdflow/local/enterprise-delivery/ED-011/<commit>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`status` 取 `blocked|failed|passed`，仅独立复跑退出 0、无必测跳过且证据齐全可记 `passed`；本规划无现场层时以离线三例全绿为完成上限，真实入口的补充输入往返归现场规程留证（不新增脚本文件）。

只读引用既有字段与状态名，不新增：澄清请求 `request_id`、答复结构 `answer_text`/`selected_options`、门哨兵键 `__timeout__`/`__suspended__`、澄清行元数据 `kind=clarification` 的 `clarification_answered`/`clarification_answer`、答复入口 `POST /api/clarify`（参数 `session_id`/`request_id`/`agent_id` 及可选 `panel_id`/`option_id`）。**C-02、C-03 不在本规划**（跨端可见性归 062/078，环境清单归 ED-017/051）。

## 5. 改动清单

### 5.1 离线合成层：新增 `tests/test_ed011_clarification_resume.py`

- 位置：新文件。范式复用 ED-009 的动态假模型（按真实 tool 返回分支、随机标记从答复返回中抽取、tmp 工作区真实分发）；门经 `AgentRuntime(..., clarify_gate=...)` 注入（锚点 agent_runtime.py:3645），答复由测试在观察到 pending 后经 `gate.resolve(request_id, answer)` 投递（进程内等价于答复入口的投递动作，路由层 404/持久化语义由用例三覆盖）。
- 用例一 `test_clarification_answer_enters_same_turn_output`（同进程同回合重入）：假模型第 1 次响应为 `request_clarification` 工具调用（prompt 询问报告口径，options 含两项），第 2 次起按真实 tool 返回分支：返回文本中抽取答复标记行→`file_write(outputs/report.md)`（内容由运行时从答复返回拼装，禁止预填常量）→纯文本收尾。测试侧在 `gate.last_request` 出现后投递含随机标记的答复。断言：报告文件存在且含该随机标记原文；澄清工具调用恰 1 次、LLM 调用恰 2 次（答复后无第二次澄清）；收尾文本不参与判定。注释声明本例决策由脚本预写，只证关联接线。
- 用例二 `test_suspended_wrapup_is_not_recovery`（对照口径锁）：同一任务改用 `AutoSuspendClarifyGate`，假模型第 1 次同样发 `request_clarification`，工具返回哨兵文本后模型收尾。断言：回合在哨兵处收尾且无报告产出文件、澄清行以待答状态落盘（若会话层有落盘断言点则以之为据，没有则以返回文本含 suspended 指引为据并注释层级）——本例的通过只证明“悬挂收尾不被误报为恢复”，不得被引用为恢复证据。
- 用例三 `test_restart_answer_currently_misses_pending_gate`（重启语义的现行行为钉子，先红后改的基线）：以全新的门实例（模拟重启后内存态清空）对已落盘澄清行的同一 `request_id` 调用 `resolve()`，断言返回 False（即现行路由 404 的根因）；同时断言澄清行本身可经会话重载读到且未 answered。若 5.3 决策选定续接语义，本例改写为续接成功断言并保留“旧门实例 resolve 为 False”的前置事实记录；若选定不做重启续接，本例即为该决策的常驻证据。
- 路由级（可选，随用例一同文件）：以 TestClient 调 `POST /api/clarify` 投递答复代替 `gate.resolve` 直调一例，断言答复后回合续跑产出与用例一同口径，且澄清行被回写 `clarification_answered=true` 并落盘（重载新会话行可见已答状态）。

### 5.2 条件修复（仅当 5.3 决策选“重启后续接”且红测成立时实施）

- 位置：`agenticx/studio/server.py` `post_clarify` 的 resolve 失败分支（锚点 3853-3857 区段）与 `agenticx/runtime/clarify.py` 的 pending 查询面。
- 改之前：门无 pending → 直接 404，答复丢失，任务无人续接。
- 改之后（伪代码，决策前不实施）：

```python
ok = gate.resolve(payload.request_id, answer)
if not ok:
    # Restart fallback (decision-gated): locate the persisted
    # unanswered clarification row for this session/request.
    row = find_unanswered_clarification_row(managed.session, payload.request_id)
    if row is None:
        raise HTTPException(404, ...)
    persist_answer_on_row(row, persisted_answer)  # answered state on disk
    await enqueue_continuation_turn(managed, row, answer)  # new turn, see D1
    return {"ok": True, "resumed": "continuation"}
# existing same-process path unchanged
```

  续接回合的输入组装须包含原问题、已选/自由答复与原任务上下文引用，产出仍以文件判定（见用例一口径）；原回合在重启点已结束的事实必须在证据中如实标注，不冒充同一回合内部恢复。

### 5.3 决策门（大架构与持久化语义未定，先列决策）

- **D1 重启语义**：(推荐) 答复后新回合续接——重启后答复落盘到既有澄清行，系统以新回合携答复上下文继续原任务，产出关联可验；实现面仅答复入口兜底 + 一次续接投递。(备选不做) 维持现行 404 失联，只发布“待答问题重载可见”口径。(不建议) 同回合真恢复：需把回合中途状态（消息、工具上下文、门 future）整体检查点化，依赖 ED-005 的检查点语义，工作量与风险远超本规划。
- **D2 持久化载体**：复用既有会话澄清行（`kind=clarification` + `clarification_answered` 已有落盘路径）即可表达“待答/已答”；不新造独立 pending 记录文件，除非实施时发现行形态不足以定位（则停报另议）。ED-006 与 ED-007 的进程内表均不参与重启语义。
- **D3 触发面**：无人值守 suspended 与交互超时两条悬挂路径都产生待答澄清行；重启续接（若立项）两者同口径，离线用例以 suspended 路径为代表。

## 6. FR / NFR / AC

- **FR-1**：WHEN 同一回合中模型发出澄清请求且结构化答复随后到达，THEN 答复真实返回为该工具的结果、模型据此继续同回合且后续产出文件含答复中的本轮标记。
  - AC-1.1：`tests/test_ed011_clarification_resume.py` `test_clarification_answer_enters_same_turn_output`：断言点为报告文件含随机标记原文、澄清调用恰 1 次；构造数据为动态分支假模型 + `AsyncClarifyGate` + tmp 工作区。
- **FR-2**：WHEN 无人值守门立即返回 suspended 哨兵，THEN 回合收尾且无产出文件、澄清行以待答状态落盘，该结果只计悬挂收尾、不计恢复。
  - AC-2.1：`tests/test_ed011_clarification_resume.py` `test_suspended_wrapup_is_not_recovery`：断言点为无报告文件、收尾文本含 suspended 指引、澄清待答状态可见；构造数据为 `AutoSuspendClarifyGate` 注入的同款假模型序列。
- **FR-3**：WHEN 进程重启后对同一 request_id 投递答复，THEN 现行行为（新门实例 resolve 为 False）被钉住作为基线；若 D1 选定续接语义，THEN 答复落盘到原澄清行且续接回合产出含答复标记，行为变更以用例改写留痕。
  - AC-3.1：`tests/test_ed011_clarification_resume.py` `test_restart_answer_currently_misses_pending_gate`：断言点为重启模拟（全新门实例）resolve 返回 False 且澄清行重载可见未答（选续接后改为续接成功的产出断言）；构造数据为预置澄清行的 tmp 会话与新门实例。
- **FR-4**：WHEN 经答复入口投递取得答复，THEN 澄清行被回写已答状态（含答复）并持久化，重载会话后可见已答而非问题复活。
  - AC-4.1：`tests/test_ed011_clarification_resume.py` 路由级用例（TestClient 调 `POST /api/clarify`）：断言点为答复后行元数据 `clarification_answered=true` 且答复标记在内、新实例重载行仍为已答；构造数据为进程内应用 + 挂起中的真实门 future。
- **NFR-1**：离线层零真实调用（假模型动态分支、真实门与工具分发、tmp 工作区）；监督器对挂起澄清的豁免语义（不自动续跑、不墙钟失败）只引用不修改。
- **NFR-2**：不宣称跨节点唤醒：续接（若立项）只在原会话进程重建后成立，进程外答复到达的唤醒通道归 ED-016 面，不在本规划新造。
- **NFR-3**：重启维度未决期间，任何用例通过都不得被表述为“重启后同回合恢复”；证据措辞以用例名与注释中的层级声明为准。

## 7. 测试命令

离线层（可先行，无需授权；隔离临时根前置 + 本机完整依赖解释器 + 当前树 PYTHONPATH，避免读真实用户目录或命中全局旧包；文件避开基线既存失败的 store 用例文件）：

```bash
TMPHOME=$(mktemp -d) || exit 2; TMPAGX=$(mktemp -d) || { rm -rf -- "$TMPHOME"; exit 2; }; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi; if [ -n "$TMPAGX" ]; then rm -rf -- "$TMPAGX"; fi' EXIT; test -d "$TMPHOME" && test -d "$TMPAGX" || exit 2; HOME="$TMPHOME" AGX_HOME="$TMPAGX" PYTHONPATH="$PWD" /opt/miniconda3/bin/python -m pytest -o addopts='' tests/test_ed011_clarification_resume.py tests/test_request_clarification.py tests/test_parked_approval_gate.py -q -p no:cacheprovider
```

### 7.1 完成判定

- 判定命令：`TMPHOME=$(mktemp -d) || exit 2; TMPAGX=$(mktemp -d) || { rm -rf -- "$TMPHOME"; exit 2; }; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi; if [ -n "$TMPAGX" ]; then rm -rf -- "$TMPAGX"; fi' EXIT; test -d "$TMPHOME" && test -d "$TMPAGX" || exit 2; HOME="$TMPHOME" AGX_HOME="$TMPAGX" PYTHONPATH="$PWD" /opt/miniconda3/bin/python -m pytest -o addopts='' tests/test_ed011_clarification_resume.py tests/test_request_clarification.py tests/test_parked_approval_gate.py -q -p no:cacheprovider`
- 通过标准：离线三例 + 既有澄清两套件全绿（失败以原退出码停报）；重启维度按 D1 的决策结果计入结论——选续接则用例三改写后全绿，选不做则用例三的现行行为钉子全绿且结论明示“重启同回合恢复未覆盖、上限 blocked”。禁止以哨兵文本、监督器豁免或进程内续跑中的任一项冒充重启恢复。

## 8. 回滚方式

- 离线层整笔撤销即恢复（新增测试文件删除）；条件修复若已实施，整笔回退 `server.py`/`clarify.py` 该提交，答复入口恢复为 resolve 失败即 404 的原语义，不保留部分改动。
- 决策未定时无任何生产改动需要回滚；已落盘的澄清行与答复字段（既有语义）不受影响。

## 9. 越界边界（no-scope-creep）

```text
tests/test_ed011_clarification_resume.py
agenticx/studio/server.py
agenticx/runtime/clarify.py
```

- 后两文件为条件范围：仅当 D1 选定续接语义且用例三红测成立时才允许在各自锚点做最小修复（答复入口兜底 + pending 查询面），且修复前先停报红测证据；选不做则两文件零改动。
- 不得碰的文件或函数：`agenticx/runtime/confirm.py` 与 `parked_approvals.py`（ED-006 审批面）、`agenticx/studio/supervisor.py` 的续跑/墙钟语义、`agenticx/runtime/checkpoint.py`（ED-005 面）、`agenticx/studio/session_event_hub.py` 与 `session_event_log.py`（ED-008 面）、`tests/test_request_clarification.py` 与 `tests/test_parked_approval_gate.py`（只读引用，不改期望），以及 `.rdflow/` 台账与 `desktop/`、`enterprise/` 全部文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。本规划起草阶段只改本文件，不激活、不实施、不调用真实模型、不启动应用、不提交。

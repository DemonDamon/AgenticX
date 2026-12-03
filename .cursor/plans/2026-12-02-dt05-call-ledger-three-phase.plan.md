# DT-05 CallLedger 三段状态、ToolRecoveryCaps、resolve_dispatched_call、applied 写入点

Planned-with: Grok 4.7
Suggested-Impl-Model: Grok 4.7
Parent-Plan: 2026-12-02-durable-turn-master

**文档类型：** 子规划。只实现父计划冻结契约 C-04 与本文件写明的接线。不改父计划第 5 节。
**实施前：** 把本文件从 `.cursor/plans/pending/` 移到 `.cursor/plans/` 根目录再开分支。commit trailer 的 `Plan-File` 用移动后的路径。本规划回合不改代码、不提交。

---

## 2. Goal

给每次已派发的工具调用补上「结果无法确认（`unknown`）」和「结果已进入模型上下文并落盘（`applied`）」两笔账，并提供与执行器能力位绑定的恢复决策函数；`EffectGuard.before_dispatch` 仍是外部效果的第一道门。

---

## 3. 根因与证据

父计划差距 **G-03**：账本只有 `dispatched / completed / failed`。崩溃前已派发、没有结果的调用只能整笔判成 `AMBIGUOUS`，或在恢复时被合成「结果未知」。没有执行器能力位，不能按原身份决定「查询 / 重启 / 标未知」。

下列行号是 2026-12-02 在本仓库读文件核对过的。实施时若行号因无关提交漂移，以锚点代码为准，禁止改到别的函数。

| 事实 | 位置 |
|---|---|
| `CallState` 只有三态 | `agenticx/reliability/call_ledger.py` L29：`Literal["dispatched", "completed", "failed"]` |
| `CallRecord` 没有 `applied` | 同文件 L40-52 |
| `reconcile`：有 payload 的 `completed` → `REPLAY_SKIP`；`failed` → `FRESH`；其余 → `AMBIGUOUS` | 同文件 L211-231 |
| 未知 op 被忽略且不抛 | `_apply_line` L345-387，最后一行 L387 `return False`；`_replay_existing` L310-343 对 `False` 不抛 |
| 孤儿拦截只认 `state == "dispatched"` | `agenticx/runtime/effect_guard.py` L165-176，文案常量 `ORPHAN_TEXT` / `REUSED_PREFIX` / `LEDGER_FAIL_TEXT` 在 L33-42 |
| 账本 `call_id` 带随机后缀 | 同文件 L196-198：`f"{tool_call_id or 'call'}:{uuid.uuid4().hex[:8]}"` |
| strict 姿态 | `before_dispatch` 写账失败走 `_decision_after_ledger_error` L127-137，读 `agenticx/runtime/harden_flags.py` `reliability_posture()` L108-124，默认 `"strict"` |
| 派发前先落盘 | `AgentRuntime._persist_or_abort`，`agenticx/runtime/agent_runtime.py` L3789-3804 |
| 守卫调用点 | 同文件 `run_turn`（定义 L4090）内 L7814-7826 `before_dispatch`，L7918-7924 `after_result` |
| 工具结果写入模型上下文 | 同函数 L8100-8127：先 `messages.append`，再 `session.agent_messages.append`，再 `session.chat_history.append`；L8136-8137 才 `_tools_since_persist += 1` 与 `_maybe_mid_turn_persist()` |
| `_maybe_mid_turn_persist` 不是每条都落盘 | L3744-3763，受间隔和工具次数阈值控制；回调本身在 `agenticx/studio/server.py` L4786-4787，调用 `SessionManager.incremental_persist`（`session_manager.py` L1333-1344） |
| checkpoint 记下尚未回答的 tool call | `run_turn` L6574-6580，`_write_run_checkpoint` L3817-3862；字段 `AgentCheckpoint.pending_tool_calls` 在 `agenticx/runtime/checkpoint.py` L53 |
| 恢复时合成 closer，不读账本 | `SessionManager._resume_single_session` L1203-1259；L1227-1239 把 checkpoint 的 id 交给 `close_interrupted_tool_calls`。文案在 `agenticx/runtime/interrupted_closers.py` L14-24（`NOT_STARTED_CONTENT` / `OUTCOME_UNKNOWN_CONTENT`），L89-103 按 id 是否在 `dispatched_call_ids` 二选一 |
| SDK 另用同一账本，但是 provider id，没有随机后缀 | `agenticx/agents/react_agent_async.py` L532-570 活循环；L695-791 `_resume_pending_tools`；L52-55 引用 `KIND_OUTCOME_UNKNOWN`。裁决表在 `agenticx/reliability/replay_policy.py` `decide_replay` L51-121 |
| 故障基准不走 `EffectGuard` | `agenticx/evaluation/reliability_runner.py` L220-316；套件 `agenticx/evaluation/benchmarks/reliability_v1.json` 共 12 个 case id（见 AC-8） |

内部对照（只用于理解语义，**commit / PR 不得出现第三方产品名**）：`research/codedeepresearch/agentscope-java/agentscope-java_source_notes.md` 第 5–6 节。可内化的语义是：派发标记先于外部效果落盘；结果「已接受」和「已写入上下文」分开；接受了但还没应用的结果由接管方消费，不再启动；不能查询就标未知，未知不是「没发生」；查询得到不存在且声明了幂等启动才允许再启动；查询或启动抛错一律未知。本子规划不复制对方的 schema、类名或源码。

### 3.1 与 C-04 的差异（不改契约；按本节落地）

实施者不要回头改父计划，也不要「修正」这些差异：

1. **账本 `call_id` ≠ `execution_id` ≠ provider `tool_call_id`。** C-04 已声明 `execution_id` 不替换带随机后缀的账本 id。现有行没有 `execution_id` 字段。新 dispatch 行把 `execution_id` 和 provider `tool_call_id` 做成**可选** JSON 字段；缺省表示旧行。`v` 仍为 1。这不是 schema 升级。
2. **超大结果今天就不复用 payload。** `_store_result`（`call_ledger.py` L292-298）超过 `max_inline_result_bytes` 时 `result_payload is None`，`reconcile` 落到 `AMBIGUOUS`（`tests/test_reliability_ledger.py` `test_large_result_not_inlined`）。C-04 写的是「复用 `result_payload`（与现行一致）」。保持 `result_payload is not None` 这个条件。不要用 digest 反推正文。
3. **C-04 没有新的 `Verdict`。** `completed && applied`「不允许再次应用」不新增枚举值。见第 6 节 `mark_applied` / `may_apply` / `reconcile` 分支。
4. **`unknown` 是非终态，但 `pending_call_ids()` 继续只返回 `dispatched`。** 不要把 `unknown` 算进 `pending_call_ids()`。现有 `test_pending_call_ids` 依赖这一点。后续 `record_result` / `record_failure` 仍允许把 `unknown` 收成 `completed` / `failed`。
5. **产品恢复的用户可见句不改。** `unknown` op 只写账本。`close_interrupted_tool_calls` 的输入 id 集合和两句中文保持现状。不要在 resume 时把 `result_payload` 插进 `agent_messages`（那会把「结果未知」换成正文）。`REPLAY_SKIP` 只通过 `reconcile()` 交给调用方；本子规划的产品路径不消费它来改消息。
6. **`EffectGuard` 完成结果的复用分支不要加 `applied` 判断。** L177-195 在「启动时被标记中断 + `completed` + 有 payload」时返回 `REUSED_PREFIX + payload`。这是「不要再执行一次外部效果」，不是「把同一条 tool 消息再追加一次」。加上 `not applied` 会让已完成的外部写入被再次执行，并改掉用户可见文案。
7. **写了 `unknown` 之后，孤儿判断必须把 `unknown` 和 `dispatched` 同等对待。** 否则 resume 把 `dispatched` 改成 `unknown` 后，`find_prior_by_canonical_key` 若仍只收录 `dispatched`/`completed`，下一次相同参数会真正再执行。这是本子规划必须改的守卫条件，文案常量一个字都不改。

---

## 4. In scope / Out of scope

### In scope

- `CallLedger` 增加 op `unknown`、`applied`；`CallState` 增加 `unknown`；`CallRecord.applied`。
- 新文件 `agenticx/reliability/recovery_caps.py`：`ToolRecoveryCaps`、注册表、`resolve_dispatched_call`、`execution_id_for`、resume 时只给「已派发且没有结果」写 `unknown` 的函数。
- `EffectGuard.before_dispatch` 把 `execution_id` 写入 dispatch 行；孤儿条件纳入 `unknown`；新增 `mark_applied` 转发。
- `AgentRuntime.run_turn` 在工具结果进入上下文且本次落盘成功之后写 `applied`。
- `SessionManager._resume_single_session` 在 closer 之前调用恢复函数。
- `agenticx/reliability/__init__.py` 只追加导出。
- 本文件点名的三个新测试文件。

### Out of scope

父计划 3.2 中与本子规划相关的条目全部不做：

- 不移植外部 Durable 实现，不引入消息队列，不在 Studio 增加 Session / Thread / Turn / Run 四层资源。
- 不改「停止」语义，不让模型从半个 token 续写。
- 不默认开启跨副本接管，不改 Enterprise Go 网关，不改 admin-console / web-portal。
- 不重做群聊路由、分身委派、`durable_jobs` 公共 API、`replay_ledger` 分支。

本子规划额外排除：

- 后台命令与沙箱 journal（DT-06）。生产代码不得调用 `register_tool_recovery_caps`。`cancellation` / `output` 只放在数据类上，`resolve_dispatched_call` 不读它们。
- 托管面续跑（DT-07）。
- 任何 UI、Desktop、设置项、新的配置开关。
- 不把账本 `v` 改成 2，不改旧 op 的字段名。
- 不改 `ORPHAN_TEXT`、`REUSED_PREFIX`、`LEDGER_FAIL_TEXT`、`NOT_STARTED_CONTENT`、`OUTCOME_UNKNOWN_CONTENT`、`RESUME_SYSTEM_HINT`。
- 不改 `agenticx/studio/server.py`。落盘回调今天丢掉 `incremental_persist` 的 bool（`server.py` L4786-4787）。本子规划用「回调未抛异常」当作落盘成功。会话已不在内存时返回 `False` 的情况不在本子规划处理；不要为此去改 `server.py`。
- 不改 `react_agent_async.py`、`replay_policy.py`、`reliability_runner.py`、`reliability_v1.json`、`interrupted_closers.py`、`checkpoint.py`、`harden_flags.py`。

---

## 5. 契约引用

实现父计划 **C-04**，字段名保持原样：

- 新 op，旧 op 不变，`v` 仍为 1。未知 op 对旧读取器可忽略；`_apply_line` 对不认识的 op 名返回 `False`（现行 L387，必须保留这条 fall-through）。
  - `{"op":"unknown","call_id":...,"reason":str}`：已派发、结果无法确认。状态 `unknown`，非终态。
  - `{"op":"applied","call_id":...,"round_idx":int}`：结果已写入模型上下文并持久化。
- `CallState` 扩为 `"dispatched" | "completed" | "failed" | "unknown"`，另加布尔 `applied`。
- `reconcile` 新增规则：`unknown` 返回 `Verdict.AMBIGUOUS`；`completed` 且 `applied=False` 返回 `REPLAY_SKIP` 并复用 `result_payload`（与现行一致，因此仍要求 `result_payload is not None`）；`completed` 且 `applied=True` 不允许再次应用。
- 新数据类 `ToolRecoveryCaps(idempotent_start: bool=False, lookup_by_id: bool=False, cancellation: bool=False, output: bool=False)`，文件 `agenticx/reliability/recovery_caps.py`。未声明即全 `False`。
- `resolve_dispatched_call(caps, record, query_fn, start_fn) -> ResolveOutcome`：
  - 已终态直接返回；
  - `lookup_by_id` 为真则查询；查询得 `not_found` 且 `idempotent_start` 为真才允许重新启动；
  - 都不满足返回 `unknown`；
  - 查询或启动抛异常一律返回 `unknown`，绝不推断「没发生」。
- `execution_id = "exec_" + sha256(session_id + "\x00" + turn_id + "\x00" + tool_call_id)[:32]`。这是给可查询执行器用的外部身份，不替换 `EffectGuard` 现有带随机后缀的账本 `call_id`。

线级 JSON 在契约字段之外，与现有行一样带 `"v":1` 和 `"ts"`（float，`time.time()`）。`_append` 继续用 `json.dumps(..., ensure_ascii=False, separators=(",", ":"))` 加换行再 fsync。不要另写一套写入器。

---

## 6. 改动清单

### 6.1 执行顺序（必须按这个顺序，不要并成一道检查）

```mermaid
sequenceDiagram
  participant RT as AgentRuntime.run_turn
  participant Disk as mid_turn_persist
  participant EG as EffectGuard
  participant LD as CallLedger
  RT->>Disk: _persist_or_abort（已有，L7757）
  RT->>EG: before_dispatch（第一道门）
  alt 未守护或预填文案
    EG-->>RT: dispatch 且无 ledger id，或 prefilled
  else 守护且允许执行
    EG->>LD: op dispatch（含可选 execution_id）
  end
  RT->>RT: 真正执行工具
  RT->>EG: after_result
  EG->>LD: op result 或 failure（接受，还不是 applied）
  RT->>RT: 追加 tool 消息到 messages、agent_messages、chat_history
  RT->>Disk: 有 ledger id 时强制调用回调
  alt 回调未抛
    RT->>EG: mark_applied
    EG->>LD: op applied
  else 回调抛异常或回调为 None
    RT-->>RT: 不写 applied
  end
```

恢复顺序，在 `_resume_single_session` 里、closer 之前：

```mermaid
sequenceDiagram
  participant SM as _resume_single_session
  participant RC as recover_dispatched_on_resume
  participant LD as CallLedger
  participant CL as close_interrupted_tool_calls
  SM->>RC: checkpoint.pending_tool_calls
  RC->>LD: 仅 state==dispatched 且决策为 unknown 时追加 op unknown
  SM->>CL: 仍然传入原来的 checkpoint id 列表
  Note over CL: 文案仍是未开始或结果未知
```

`before_dispatch` 内部顺序保持今天的样子，只改孤儿条件：先 `is_guarded_call`，再 `find_prior_by_canonical_key`，命中未收口的 `dispatched` **或** `unknown` 则 `mark_reconciled(..., "orphan_intercepted")` 并返回 `ORPHAN_TEXT`，然后才是完成结果复用，最后才 `record_dispatch`。写账失败仍走现有 strict / legacy 分支。

### 6.2 `agenticx/reliability/call_ledger.py`

**`CallState`（L29）改为：**

```python
CallState = Literal["dispatched", "completed", "failed", "unknown"]
```

**`CallRecord`（L40-52）只在末尾追加带默认值的字段**，以免 `lookup` 的 `CallRecord(**record.__dict__)`（L115）和现有关键字构造失败：

```python
applied: bool = False
applied_round: int | None = None
execution_id: str | None = None
tool_call_id: str | None = None
unknown_reason: str | None = None
```

`applied_round` / `tool_call_id` / `unknown_reason` 是重放所需的记录字段，线上 op 名仍是契约里的 `applied`、`unknown`、`round_idx`。不要把 `applied_round` 写进 JSON。

**`record_dispatch`（L125）** 增加仅关键字参数，默认 `None`，现有位置参数调用（SDK、`tests/test_call_ledger_prior_lookup.py` 的 `_dispatch_at`）保持合法：

```python
def record_dispatch(..., *, replay_safety: str = "unknown",
                   execution_id: str | None = None,
                   tool_call_id: str | None = None) -> CallRecord:
```

空字符串视为缺省，**不要**把空字符串写进 JSON。非空才放入 dispatch 对象，键名就是 `execution_id`、`tool_call_id`。内存 `CallRecord` 同步这两个字段。其它键的顺序保持今天 L143-154 的顺序，新键加在 `arguments` 之后。

**`_apply_line` 的 `op == "dispatch"` 分支（L350-360）** 读取这两个可选键：缺省或空则字段为 `None`。不要因为缺键而拒绝整行。

**`record_result` / `record_failure` 更新内存记录时**（L177-186、L202-209）把 `unknown_reason = None`。`_apply_line` 的 `result` / `failure` 分支同样清掉 `unknown_reason`。不要改它们的 verdict 语义，不要阻止从 `unknown` 收到 `completed` / `failed`。

**新方法 `record_unknown`：**

```python
def record_unknown(self, call_id: str, reason: str) -> bool:
    """Append an unknown op once. Return True only when a line was written."""
```

- `reason` 必须是非空 `str`。`strip()` 后为空则 `raise ValueError`。截断到 500 个字符再写入。
- 没有该 `call_id` 的记录：返回 `False`，**不要**追加行（比 `record_result` 更严；不要抄它「先 append 再发现没有记录」的行为）。
- `state == "unknown"`：返回 `False`，不追加（幂等）。
- `state` 不是 `"dispatched"`：返回 `False`，不追加，不得把 `completed` / `failed` 降级。
- 否则追加并在成功后把内存态改为 `unknown`，写入 `unknown_reason`：

```python
{"v": 1, "op": "unknown", "ts": <float>, "call_id": call_id,
 "reason": reason, "state": "unknown"}
```

`_append` 若抛异常，异常继续抛出，内存态不要先改。先 `_append` 成功再改内存，与 `mark_reconciled`（L276-290）一致。

**新方法 `mark_applied`：**

```python
def mark_applied(self, call_id: str, round_idx: int) -> bool:
    """Append applied once. Idempotent. True only when this call wrote the line."""
```

全部满足才写入，否则返回 `False` 且不追加：

- 记录存在；
- `state` 是 `"completed"` 或 `"failed"`（结果已经接受；`dispatched` / `unknown` 不能标 applied）；
- `applied` 仍为 `False`；
- `round_idx` 是 `int`、不是 `bool`、且 `>= 0`。

写入：

```python
{"v": 1, "op": "applied", "ts": <float>, "call_id": call_id, "round_idx": round_idx}
```

成功后 `applied = True`，`applied_round = round_idx`。第二次调用返回 `False`，文件行数不变，`applied_round` 保持第一次的值。

**新方法 `may_apply`：**

```python
def may_apply(self, call_id: str) -> bool:
    rec = self.lookup(call_id)
    return bool(
        rec is not None
        and rec.state == "completed"
        and rec.result_payload is not None
        and not rec.applied
    )
```

这是「允许把已接受的 payload 应用进上下文」的守卫。`failed` 即使 `applied=False` 也返回 `False`。`applied=True` 返回 `False`。

**`reconcile`（L211-231）在身份校验之后、现有 completed 判断处改成：**

```python
if rec.state == "unknown":
    return Reconciliation(verdict=Verdict.AMBIGUOUS, record=rec)
if rec.state == "completed" and rec.result_payload is not None:
    if rec.applied:
        return Reconciliation(verdict=Verdict.AMBIGUOUS, record=rec, replay_result=None)
    return Reconciliation(
        verdict=Verdict.REPLAY_SKIP, record=rec, replay_result=rec.result_payload,
    )
if rec.state == "failed":
    return Reconciliation(verdict=Verdict.FRESH, record=rec)
return Reconciliation(verdict=Verdict.AMBIGUOUS, record=rec)
```

`failed` 且 `applied=True` 仍返回 `FRESH`（现行 L229-230，不要改）。身份冲突仍在状态判断之前抛 `ToolCallIdentityError`。`reconcile_safe` 函数体不动。

**`find_prior_by_canonical_key`（L266）** 把条件从 `("dispatched", "completed")` 改为 `("dispatched", "completed", "unknown")`。`failed` 与 `reconciled=True` 仍然排除。更新 L255-257 的 docstring，写明 `unknown` 与 `dispatched` 一样算未收口的前次调用。

**`_apply_line` 在 `reconciled` 分支之后、L387 `return False` 之前** 增加：

- `op == "unknown"`：仅当当前 `state` 是 `dispatched` 或已经是 `unknown` 时，把 `state` 设为 `unknown`，`unknown_reason` 设为 `str(data.get("reason") or "")`。若当前已是 `completed` 或 `failed`，不改状态。两种情况都 `return True`（这行是已知 op，不是损坏行）。
- `op == "applied"`：`record.applied = True`。仅当 `applied_round is None` 时，若 `round_idx` 是非 bool 的 int，写入 `applied_round`；已有 `applied_round` 不被后一条覆盖。`return True`。
- 其它 op 名：仍然落到 L387 `return False`。不要删除这行。

`pending_call_ids`（L117-123）保持只收集 `state == "dispatched"`。

**新方法 `find_for_tool_call`：**

```python
def find_for_tool_call(self, *, execution_id: str, tool_call_id: str) -> CallRecord | None:
    """Return a copy of the newest matching record, or None."""
```

匹配规则，持锁扫描：

1. `execution_id` 非空时，收集 `record.execution_id == execution_id` 的行。有则取 `dispatched_at` 最大者，返回副本。
2. 否则用 legacy 后缀：`tool_call_id` 非空，且（`call_id == tool_call_id`，或 `call_id` 等于 `tool_call_id + ":" + 恰好 8 位小写十六进制`）。这与 `effect_guard.py` L198 的后缀格式一致。`call_0` 不得匹配 `call_0_extra:abcd1234`。多条取 `dispatched_at` 最大者。
3. 都没有则 `None`。

模块级私有函数即可，正则 `^[0-9a-f]{8}$` 只作用在冒号后的后缀上。`import re` 放在文件顶部已有 import 区，不要写进函数体。

### 6.3 新文件 `agenticx/reliability/recovery_caps.py`

文件头：

```python
#!/usr/bin/env python3
"""Recovery capability bits and the dispatched-call decision.

Author: Damon Li
"""
```

英文 docstring。绝对导入。禁止函数体内 import。禁止 import `agenticx.studio`、`agenticx.cli`、`agenticx.runtime`。

骨架（按此签名实现，不要改名）：

```python
@dataclass(frozen=True)
class ToolRecoveryCaps:
    idempotent_start: bool = False
    lookup_by_id: bool = False
    cancellation: bool = False
    output: bool = False

@dataclass(frozen=True)
class QueryView:
    """What query_fn returns. status not_found ignores state."""
    status: Literal["found", "not_found"]
    state: Literal["completed", "failed", "running"] | None = None
    result_payload: str | None = None
    error: str | None = None

@dataclass(frozen=True)
class ResolveOutcome:
    kind: Literal["completed", "failed", "running", "unknown", "started"]
    reason: str
    result_payload: str | None = None

def execution_id_for(session_id: str, turn_id: str, tool_call_id: str) -> str:
    """exec_ + first 32 hex chars of sha256(utf-8 of the three strings joined by NUL)."""

def register_tool_recovery_caps(tool_name: str, caps: ToolRecoveryCaps) -> None: ...
def get_tool_recovery_caps(tool_name: str) -> ToolRecoveryCaps: ...
def reset_tool_recovery_caps_for_tests() -> None: ...

def resolve_dispatched_call(
    caps: ToolRecoveryCaps,
    record: CallRecord,
    query_fn: Callable[[CallRecord], QueryView],
    start_fn: Callable[[CallRecord], None],
) -> ResolveOutcome: ...

def recover_dispatched_on_resume(
    *,
    session_id: str,
    turn_id: str,
    pending_tool_calls: list[dict[str, Any]],
    ledger_root: str | Path | None = None,
) -> int: ...
```

`execution_id_for`：不对入参 `strip`。`hashlib.sha256(f"{session_id}\x00{turn_id}\x00{tool_call_id}".encode("utf-8")).hexdigest()[:32]`，前面加 `"exec_"`。结果长度 37。空字符串也参与哈希。

注册表：模块级 `dict` + `threading.Lock`。`register` 拒绝空 `tool_name`（`ValueError`）和非 `ToolRecoveryCaps`（`TypeError`）。`get` 未注册时返回**新的** `ToolRecoveryCaps()`，不要返回可被调用方改掉的共享默认对象（对象是 frozen 的，仍要每次构造，避免以后有人去掉 frozen）。`reset_tool_recovery_caps_for_tests` 清空字典。生产路径禁止调用 `register_tool_recovery_caps` 和这个 reset。

`resolve_dispatched_call` 自己不写账本、不抛异常。决策表（上一条命中就返回，禁止向下掉）：

| 条件 | 结果 | 是否调用 query_fn / start_fn |
|---|---|---|
| `record.state == "completed"` | `kind="completed"`，`reason="terminal"`，`result_payload=record.result_payload` | 都不调用 |
| `record.state == "failed"` | `kind="failed"`，`reason=record.error or "terminal"` | 都不调用 |
| `caps.lookup_by_id` 为真 | 调用 `query_fn(record)` | 见下一表 |
| `lookup_by_id` 为假 | `kind="unknown"`，`reason="not_queryable"` | 都不调用 |

`idempotent_start=True` 但 `lookup_by_id=False` 时**仍然** `not_queryable`，不得启动。契约要求的是「查询得到 `not_found` **并且** `idempotent_start`」。没查询就没有 `not_found`。`cancellation` / `output` 不参与本函数。

`query_fn` 被调用时：

| query 结果 | 下一步 |
|---|---|
| 抛任何 `Exception` | `kind="unknown"`，`reason="query_error:{异常类名}"`，不调用 `start_fn` |
| 返回值不是 `QueryView` | `kind="unknown"`，`reason="query_invalid"`，不调用 `start_fn` |
| `status == "found"` 且 `state == "completed"` | `kind="completed"`，`reason="query"`，payload 用 `QueryView.result_payload` |
| `found` 且 `state == "failed"` | `kind="failed"`，`reason=error or "query"` |
| `found` 且 `state == "running"` | `kind="running"`，`reason="query"` |
| `found` 但 `state` 不是这三者 | `kind="unknown"`，`reason="query_invalid"` |
| `status == "not_found"` 且 `caps.idempotent_start` | 调用 `start_fn(record)`；成功则 `kind="started"`，`reason="restarted"`；`start_fn` 抛异常则 `kind="unknown"`，`reason="start_error:{异常类名}"` |
| `status == "not_found"` 且不是幂等启动 | `kind="unknown"`，`reason="not_found"`，不调用 `start_fn` |
| `status` 不是 `found` / `not_found` | `kind="unknown"`，`reason="query_invalid"` |

`BaseException` 里不是 `Exception` 的（如 `KeyboardInterrupt`）不要吞。

`recover_dispatched_on_resume` 返回实际写下的 `unknown` 行数。

- 打开账本：`CallLedger(session_id, root=ledger_root)`。`ledger_root=None` 时就是 `CallLedger` 的默认根 `agx_home() / "sessions"`，与 `EffectGuard(session_id)`（`effect_guard.py` L143-144，`root` 默认 `None`）读写的是同一个文件。生产调用方**不传** `ledger_root`；只有测试传 `tmp_path`。不要按「哪个目录里有文件」去猜根目录，也不要传 `SessionManager._sessions_root`（L674 写死 `~/.agenticx/sessions`，与 `agx_home()` 在设置了 HOME 覆盖时可能不同；不要「顺手」统一它）。文件不存在时 `CallLedger` 不会创建文件（`_replay_existing` L310-312；`mkdir` 只在 `_append`），没有匹配的 `dispatched` 行就不 append。
- 对 `pending_tool_calls` 里每个 `dict`：`tool_call_id = str(item.get("id") or "").strip()`，空则跳过。`execution_id = execution_id_for(session_id, turn_id, tool_call_id)`。`record = ledger.find_for_tool_call(...)`。
- 只处理 `record is not None and record.state == "dispatched"`。`completed` / `failed` / `unknown` 跳过。
- `caps = get_tool_recovery_caps(record.tool_name)`。`query_fn` / `start_fn` 使用会抛 `RuntimeError("recovery query is not wired")` 与 `RuntimeError("recovery start is not wired")` 的局部函数。DT-05 没有任何生产工具注册能力位，所以默认 caps 不会调用它们。测试若注册了 `lookup_by_id` 再调用本函数，查询异常会变成 `unknown` / `query_error:RuntimeError`，这是本子规划的安全方向；真正的查询留给 DT-06，不要在这里接 bash 或沙箱。
- `outcome.kind == "unknown"` 时调用 `ledger.record_unknown(record.call_id, outcome.reason)`。其它 kind 不写账本。
- 单条 `record_unknown` 或查找抛异常：记 logger，继续下一条，不要让 resume 失败。
- 函数结束时 `ledger.close()`（用 `try/finally`）。

### 6.4 `agenticx/reliability/__init__.py`

在现有 import 与 `__all__` **末尾追加**，不要重排、不要删除已有名字：

`ToolRecoveryCaps`、`QueryView`、`ResolveOutcome`、`execution_id_for`、`register_tool_recovery_caps`、`get_tool_recovery_caps`、`resolve_dispatched_call`、`recover_dispatched_on_resume`。

不要导出 `reset_tool_recovery_caps_for_tests`。

### 6.5 `agenticx/runtime/effect_guard.py`

`before_dispatch`（L148）签名在末尾加仅关键字参数 `execution_id: str | None = None`。现有调用全是关键字参数，测试不用改。

`record_dispatch` 调用（L200-205）增加：

```python
execution_id=(execution_id or None),
tool_call_id=str(tool_call_id or "") or None,
```

空 `execution_id` 传 `None`。

**L165 只改条件：**

```python
# before
if prior is not None and prior.state == "dispatched":
# after
if prior is not None and prior.state in ("dispatched", "unknown"):
```

同一分支的 `mark_reconciled(..., "orphan_intercepted")`、`ORPHAN_TEXT`、audit outcome `"orphan_blocked"` 全部不动。L177-195 的完成结果复用条件一个谓词都不要加。

**新方法：**

```python
def mark_applied(self, ledger_call_id: str, round_idx: int) -> bool:
    try:
        return self._ledger.mark_applied(str(ledger_call_id), round_idx)
    except Exception:
        logger.warning(
            "effect guard failed to mark applied call_id=%s",
            ledger_call_id,
            exc_info=True,
        )
        return False
```

与 `after_result`（L222-227）一样吞掉账本异常，避免写 applied 失败把已经执行完的回合打成崩溃。

### 6.6 `agenticx/runtime/agent_runtime.py`

**Import：** 在 L65 `from agenticx.runtime.confirm import ConfirmGate` 之后**单独插入一行**，不要替换周围 import 块：

```python
from agenticx.reliability.recovery_caps import execution_id_for
```

**新方法**放在 `_maybe_mid_turn_persist`（L3744-3763）之后：

```python
def _commit_applied_after_persist(
    self,
    session: Any,
    ledger_call_id: str | None,
    round_idx: int,
) -> bool:
    """Persist the tool row already appended to context, then mark it applied.

    Returns True only when the applied op was written.
    No callback, or a callback that raises: do not mark applied.
    """
    if not ledger_call_id:
        return False
    persist = self._mid_turn_persist
    if persist is None:
        return False
    try:
        persisted = persist()
    except Exception:
        logger.exception("persist before applied mark failed")
        return False
    if persisted is False:
        return False
    self._last_persist_time = time.time()
    self._tools_since_persist = 0
    guard = self._get_effect_guard(session)
    if guard is None:
        return False
    return bool(guard.mark_applied(str(ledger_call_id), int(round_idx)))
```

成功标准是：回调没抛，且返回值不是 `False`。今天回调返回 `None`（`server.py` L4786-4787 丢掉了 `incremental_persist` 的 bool），按成功处理。同一波的 DT-01（`2026-12-02-dt01-steer-backend.plan.md` 第 5.4 节）会把 Studio 与续跑两处回调改成返回 `incremental_persist` 的 bool；无论 DT-01 与本子规划谁先合入，`is False` 判断都成立，本子规划自己仍不改 `server.py`。不要改 `_persist_or_abort` 的 fail-closed 语义。

AC-8a 追加一条：`mid_turn_persist` 返回 `False`（不抛）时，`_commit_applied_after_persist` 返回 `False`，账本里没有该记录的 `op=="applied"`。

**`before_dispatch` 调用点（L7818-7822）改为：**

```python
_exec_id = execution_id_for(
    _effect_guard.session_id,
    str(self._current_turn_id or ""),
    str(tool_call_id or ""),
)
_effect_decision = _effect_guard.before_dispatch(
    tool_call_id=tool_call_id,
    tool_name=tool_name,
    arguments=arguments,
    execution_id=_exec_id,
)
```

用守卫上的 `session_id`（`effect_guard.py` L145），不要再解析一遍。`turn_id` 为空也要哈希。未守护的调用仍会进入 `before_dispatch`，守卫在 `is_guarded_call` 为假时直接返回，不会写行；多算一次哈希可以接受。

**applied 写入点：替换 L8136-8137。** 此刻 tool 消息已经写入 `messages`（L8100-8107）、`session.agent_messages`（L8108-8115）、以及非系统触发时的 `session.chat_history`（L8117-8127）。

before：

```python
self._tools_since_persist += 1
self._maybe_mid_turn_persist()
```

after：

```python
self._tools_since_persist += 1
# DT-05: applied only after this tool message is in context and persist succeeds.
if _effect_ledger_id:
    self._commit_applied_after_persist(session, _effect_ledger_id, round_idx)
else:
    self._maybe_mid_turn_persist()
```

`round_idx` 用这个循环里已经传给 `_prepare_tool_result_for_context` 的那个局部变量（L7952）。不要写成 `round_idx - 1`（减一只出现在 checkpoint 写入 L6578）。

不要在这些路径写 applied：限流提前返回（约 L7698-7739，发生在 `before_dispatch` 之前）、`_persist_or_abort` 失败的跳过文本（L7757-7811）、循环停机时给尚未执行的后续调用填的 filler（L8178-8196，那些调用没有 `_effect_ledger_id`）。预填的 `ORPHAN_TEXT` / `REUSED_PREFIX` / `LEDGER_FAIL_TEXT` 走 `_effect_prefilled`，`_effect_ledger_id` 保持 `None`（L7823-7826），因此落到 `else` 的阈值落盘，不会 `mark_applied`。

有 ledger id 时用强制落盘代替这一轮的阈值落盘，并在成功时把 `_tools_since_persist` 清零，避免下一次阈值立刻再刷一遍。

### 6.7 `agenticx/studio/session_manager.py`

在 L31 `from agenticx.runtime.usage_metadata import hydrate_legacy_message_usage` 之后**单独插入一行**：

```python
from agenticx.reliability.recovery_caps import recover_dispatched_on_resume
```

在 `_resume_single_session` 的现有 `try`（L1227）里，`raw = getattr(session, "agent_messages", None) or []`（L1232）之后、`if interrupted_closers_enabled():`（L1233）之前插入：

```python
recover_dispatched_on_resume(
    session_id=session_id,
    turn_id=str(getattr(checkpoint, "turn_id", "") or ""),
    pending_tool_calls=list(getattr(checkpoint, "pending_tool_calls", None) or []),
)
```

不传 `ledger_root`，与 `EffectGuard` 使用同一账本根目录。

放在 `if interrupted_closers_enabled()` **外面**，这样 closer 开关关掉时账本仍会记 `unknown`。仍放在这个 `try` 里面，异常由现有 `except`（L1241-1242）记日志并继续，resume 不因此失败。

紧接着的 `dispatched = [...]` 与 `close_interrupted_tool_calls(raw, dispatched_call_ids=dispatched)` **原样保留**。不要根据账本状态删 id，否则未命中账本的调用会从「结果未知」变成「未开始」。

不要改这个 `try` 里已有的三行 import（L1228-1230）。不要整段替换该 `try`。

---

## 7. FR / NFR / AC

### FR-1 新 op 与旧文件兼容

旧账本（只有 `dispatch` / `result` / `failure` / `reconciled`）加载后的 `state`、payload、`reconciled` 与今天一致，`applied is False`，`execution_id is None`。不认识的 op 名仍返回 `False`，重放不抛。

- **AC-1a** `tests/test_call_ledger_three_phase.py::test_legacy_fixture_loads_identically`
  - 不调用 `record_*`。用与 `_append` 相同的 `json.dumps(..., ensure_ascii=False, separators=(",", ":"))` 写四行到 `tmp_path/<sid>/call_ledger.jsonl`：`dispatch`+`result`（payload `"OK"`，digest 为 `sha256("OK")`）、`dispatch`+`failure` `"boom"`、以及对失败那条的 `reconciled` note `"consumed"`。`canonical_key` 用 `canonical_call_key("echo", {"text": "hi"})`。
  - `CallLedger.load` 后：成功那条 `state=="completed"`、`result_payload=="OK"`、`applied is False`、`applied_round is None`、`execution_id is None`、`tool_call_id is None`、`unknown_reason is None`；`reconcile` 为 `Verdict.REPLAY_SKIP` 且 `replay_result=="OK"`。失败那条 `state=="failed"`、`reconciled is True`、`reconcile` 为 `Verdict.FRESH`。
  - 加载前后文件字节相同。
- **AC-1b** `test_unknown_op_name_is_ignored_and_replay_does_not_raise`
  - 先 `record_dispatch("c1", ...)`，关掉句柄，在文件末尾追加一行 `{"v":1,"op":"future_op","call_id":"c1","extra":1}`。
  - `CallLedger.load` 不抛；`lookup("c1").state=="dispatched"`；`applied is False`。
  - 直接调用 `_apply_line({"op":"future_op","call_id":"c1"})` 返回 `False`。
- **AC-1c** `test_new_ops_roundtrip_and_do_not_bump_schema`
  - `record_dispatch` → `record_result` → `mark_applied(call_id, 4)` → `close` → `load`。
  - 重放后 `applied is True`、`applied_round==4`、`reconcile` 为 `AMBIGUOUS` 且 `replay_result is None`、`may_apply` 为 `False`。
  - 文件里每行 `json.loads` 的 `v==1`。applied 行含 `op=="applied"`、`round_idx==4`，不含 `applied_round`。

### FR-2 unknown 非终态，且不能降级已终态

- **AC-2a** `test_unknown_reconcile_is_ambiguous_until_result`
  - `record_dispatch` 后 `record_unknown(id, "not_queryable")` 返回 `True`；`state=="unknown"`；`pending_call_ids()` 不含该 id；`reconcile` 为 `AMBIGUOUS`。
  - 再 `record_unknown` 返回 `False`，文件行数不增加。
  - 再 `record_result(id, "later")` 后 `state=="completed"`、`unknown_reason is None`、`applied is False`、`reconcile` 为 `REPLAY_SKIP`。
- **AC-2b** `test_unknown_does_not_downgrade_completed`
  - 手工追加一条 `op=unknown` 到已经 `result` 的 call 上，重放后仍是 `completed`，`result_payload` 还在。
- **AC-2c** `test_record_unknown_rejects_empty_reason`
  - `pytest.raises(ValueError)`。

### FR-3 completed 且已应用不得再次应用

- **AC-3a** `test_mark_applied_is_idempotent_and_blocks_replay_skip`
  - `completed` + payload + 未应用：`may_apply` 为 `True`，`reconcile` 为 `REPLAY_SKIP`。
  - `mark_applied(id, 2)` 为 `True`；再 `mark_applied(id, 9)` 为 `False`；重放后 `applied_round==2`；`may_apply` 为 `False`；`reconcile` 为 `AMBIGUOUS`，`replay_result is None`。
  - `mark_applied(id, True)` 在尚未 applied 的另一条记录上返回 `False`（`bool` 不是合法 round）。
  - `dispatched` 上 `mark_applied` 返回 `False`，状态仍是 `dispatched`。
- **AC-3b** `test_failed_stays_fresh_even_if_applied`
  - `record_failure` 后 `mark_applied(id, 1)` 为 `True`，`reconcile` 仍是 `Verdict.FRESH`，`may_apply` 为 `False`。

### FR-4 超大结果行为不变

- **AC-4** `test_oversized_completed_stays_ambiguous`
  - `max_inline_result_bytes=8`，结果 `"x"*100`。`reconcile` 为 `AMBIGUOUS`，`result_payload is None`。与 `tests/test_reliability_ledger.py::test_large_result_not_inlined` 同一断言。不要在本子规划里改那个旧测试。

### FR-5 能力位默认全关，决策表与契约一致

文件 `tests/test_recovery_caps.py`。每个用例 `try/finally` 调用 `reset_tool_recovery_caps_for_tests()`。

- **AC-5a** `test_unregistered_caps_are_all_false`：`get_tool_recovery_caps("bash_bg_start")` 四个字段全 `False`。`register_tool_recovery_caps("", ...)` 抛 `ValueError`。
- **AC-5b** `test_production_tree_does_not_register_caps`：读取 `agenticx/` 下全部 `.py`，`register_tool_recovery_caps(` 只允许出现在 `agenticx/reliability/recovery_caps.py` 的定义处。断言命中次数等于 1。这条只锁本子规划的范围：DT-06 注册 `bash_bg_start` 与沙箱 `exec` 的能力位时，由 DT-06 把本测试改成白名单（允许的文件与工具名列表），本子规划实施时不要预先放宽。
- **AC-5c** `test_resolve_decision_table`，用 `CallRecord` 直接构造，`query_fn` / `start_fn` 用计数器；断言调用次数：
  - `completed`：kind `completed`，两个函数 0 次。
  - `failed`：kind `failed`，0 次。
  - 全 `False` 的 caps + `dispatched`：kind `unknown`，reason `"not_queryable"`，0 次。即使把 `idempotent_start=True` 且 `lookup_by_id=False`，仍是 `not_queryable`，`start_fn` 0 次。
  - `lookup_by_id=True`，`query_fn` 返回 `QueryView(status="not_found")`，`idempotent_start=False`：reason `"not_found"`，`start_fn` 0 次。
  - 同上但 `idempotent_start=True`：kind `"started"`，reason `"restarted"`，`start_fn` 1 次。
  - `query_fn` 抛 `OSError`：reason 以 `"query_error:OSError"` 开头，`start_fn` 0 次。
  - `not_found` + `idempotent_start=True` 且 `start_fn` 抛 `OSError`：reason 以 `"start_error:OSError"` 开头。
  - `QueryView(status="found", state="running")`：kind `"running"`，`start_fn` 0 次。
  - `QueryView(status="found", state="completed", result_payload="ok")`：kind `completed`，payload `"ok"`。
  - `cancellation=True` 其余 `False`：仍是 `not_queryable`，0 次调用。
- **AC-5d** `test_execution_id_is_stable_and_not_the_ledger_id`
  - `execution_id_for("sess", "turn", "call_0")` 两次相等；改 `turn_id` 或 `tool_call_id` 就不等。
  - 等于 `"exec_" + hashlib.sha256("sess\x00turn\x00call_0".encode()).hexdigest()[:32]`。
  - 长度 37，前缀 `exec_`。
  - `execution_id_for("a", "b", "c")` 不等于 `execution_id_for("a\x00b", "", "c")` 这一条不用写；要写的是 NUL 拼接与「先拼接再哈希」一致，上面的字面量断言已经覆盖。

### FR-6 resume 只给无法查询的已派发行写 unknown

- **AC-6a** `tests/test_recovery_caps.py::test_resume_marks_unqueryable_dispatch_unknown`
  - 在 `tmp_path` 用旧式 `record_dispatch("call_0:ab12cd34", "bash_exec", {"command": "echo hi"})`，不传 `execution_id`。
  - `recover_dispatched_on_resume(session_id=..., turn_id="t1", pending_tool_calls=[{"id": "call_0", "type": "function", "function": {"name": "bash_exec"}}], ledger_root=tmp_path)` 返回 1。
  - 重载后该行 `state=="unknown"`，`unknown_reason=="not_queryable"`。再调用一次返回 0，unknown 行仍然只有一条。
  - `pending` 里另有一个没有账本行的 id `"call_9"`：不创建新 dispatch。
- **AC-6b** `test_resume_prefers_execution_id_and_skips_terminal`
  - 同一 provider id 两行：旧后缀行是 `dispatched`，另一行 `execution_id` 等于 `execution_id_for(session, turn, tool_call_id)` 且已经 `record_result`。resume 后完成那条仍是 `completed` 且没有 unknown；不要把旧的 `dispatched` 行误改掉（`find_for_tool_call` 先命中 execution_id）。
  - 只有旧后缀、状态已是 `completed`：resume 返回 0，状态不变。
- **AC-6c** `test_resume_without_ledger_file_does_not_create_one`
  - `ledger_root=tmp_path` 下没有 `call_ledger.jsonl`，pending 非空。返回 0，且 `tmp_path/<sid>/call_ledger.jsonl` 不存在。
- **AC-6d** `test_resume_default_root_matches_effect_guard`
  - `monkeypatch` 让 `agx_home()` 指向 `tmp_path`（照仓库既有测试设置 HOME 或 `AGX_HOME` 的方式；实施时先 `rg -n "agx_home" tests | head` 找现成写法）。用 `EffectGuard(sid)`（不传 `root`）派发一次守护调用，不写结果；再调用 `recover_dispatched_on_resume(session_id=sid, turn_id=..., pending_tool_calls=[{"id": <该 tool_call_id>}])`（不传 `ledger_root`）返回 1，`EffectGuard` 新实例读到的同一记录 `state=="unknown"`。

### FR-7 EffectGuard 仍是第一道门，未知与已派发同样拦截

- **AC-7** `tests/test_call_ledger_three_phase.py::test_unknown_prior_uses_same_orphan_text`
  - 仿 `tests/test_effect_guard.py::test_ac9_orphan_intercepted_once`：第一进程 `before_dispatch` 得到 `ledger_call_id`；把该记录 `record_unknown`；`monkeypatch` 推进 `PROCESS_START_TS`（照抄测试文件里的 `_advance_process_start`）；新 `EffectGuard` 对相同 canonical 参数 `before_dispatch`。
  - `action=="prefilled"`，`text==ORPHAN_TEXT`（用常量相等，不要复制字符串）。
  - 再调用一次为 `action=="dispatch"` 且有新的 `ledger_call_id`（已被 `mark_reconciled` 消费）。
  - `execution_id_for(...)` 传入 `before_dispatch(..., execution_id=...)` 后，dispatch 行的 `execution_id` 等于传入值，`call_id` 仍以 `tool_call_id + ":"` 开头，且 `call_id != execution_id`。
  - 不修改 `tests/test_effect_guard.py` 里已有断言。`test_ac9` 到 `test_ac16` 必须继续通过，用来证明 `ORPHAN_TEXT` / `REUSED_PREFIX` / `LEDGER_FAIL_TEXT` 没变。

### FR-8 applied 只在上下文已追加且落盘成功后写入

文件 `tests/test_runtime_ledger_applied.py`。

- **AC-8a** `test_commit_applied_requires_successful_persist`
  - `EffectGuard(sid, root=tmp_path)` 先 `before_dispatch` + `after_result(..., is_error=False)`，得到 `completed`。
  - `AgentRuntime(object(), object(), mid_turn_persist=good)`，`good` 记录调用次数。把守卫放进 `runtime.__dict__["_effect_guards"][guard.session_id]`。
  - `_commit_applied_after_persist(session, ledger_call_id, 3)` 为 `True`；`good` 调用 1 次；重载账本 `applied is True` 且 `applied_round==3`。
  - 再调用一次返回 `False`，applied 行仍是 1 条。
  - 另一条记录：`mid_turn_persist` 抛 `OSError`。返回 `False`，该行 `applied is False`，文件中没有它的 `op=="applied"`。
  - `ledger_call_id=None` 或 `mid_turn_persist=None`：返回 `False`，且抛错版回调不被调用（None 那次）。
- **AC-8b** `test_run_turn_call_site_is_after_context_append`
  - 读 `agenticx/runtime/agent_runtime.py` 文本。定位唯一注释 `DT-05: applied only after this tool message is in context and persist succeeds.`
  - 该注释之前 40 行内同时出现 `messages.append`、`session.agent_messages.append`、`session.chat_history.append`。
  - 注释之后 12 行内出现 `if _effect_ledger_id:`、`_commit_applied_after_persist(`、`else:`、`_maybe_mid_turn_persist()`。
  - `_commit_applied_after_persist(` 在本文件只出现两处：定义与这一处调用。

### FR-9 产品 resume 写 unknown，但不改 closer 文本

- **AC-9** `tests/test_recovery_caps.py::test_resume_helper_does_not_touch_closer_module`
  - `agenticx/runtime/interrupted_closers.py` 与 `agenticx/runtime/effect_guard.py` 里三个常量的源码字符串保持与本规划写作时一致。测试直接 import 常量并断言：
    - `ORPHAN_TEXT.startswith("未执行：同一操作在上次运行中已发出")`
    - `REUSED_PREFIX == "[已复用中断前完成的结果，本次未重复执行]\n"`
    - `LEDGER_FAIL_TEXT.startswith("未执行：执行外部操作前写入副作用账本失败")`
    - `OUTCOME_UNKNOWN_CONTENT.startswith("[中断] 该工具调用已经发出")`
    - `NOT_STARTED_CONTENT.startswith("[中断] 该工具调用在运行时中断前尚未开始执行")`
  - 这是锁文案，不是重写文案。
- 既有 `tests/test_ha_checkpoint_resume.py::test_resume_from_checkpoint` 必须继续通过：无账本文件时 resume 不创建 `call_ledger.jsonl`，closer 仍补上悬空 tool 行，假 runner 仍从 `round_idx + 1` 进入。不要改这个测试。

### NFR-1

新 op 仍走现有 `_append` 的 flush + `os.fsync`。不引入依赖。注册表加锁。`resolve_dispatched_call` 不把 `Exception` 抛给调用方。只有带 `ledger_call_id` 的守护调用才在结果后强制再落盘一次；只读未守护调用仍走 `_maybe_mid_turn_persist`。

### NFR-2 可靠性基准场景不退化

- **AC-10** `tests/test_reliability_bench.py` 中下列函数保持今天的断言，且本子规划不修改 `reliability_runner.py` 与 `reliability_v1.json`：
  - `test_bench_runs_offline`：`total_cases >= 12`
  - `test_zero_duplicate_side_effects`：`duplicate_side_effect_rate == 0.0`
  - `test_full_crash_recovery`：`crash_recovery_success_rate == 1.0`
  - `test_full_history_consistency`：`history_consistency_rate == 1.0`
  - `test_full_error_diagnosability`：`error_diagnosability_rate == 1.0`
- 套件 12 个 id 必须仍在：`kill-before-external`、`kill-before-read`、`kill-before-unknown`、`kill-before-local`、`kill-after-external`、`kill-after-local`、`persist-failure-read`、`llm-timeout-external`、`llm-timeout-read`、`duplicate-id-external`、`changed-args-same-id`、`kill-after-second-of-two`。
- SDK 不写 `applied`（本子规划不改 `react_agent_async.py`），因此这些 case 的 `reconcile` 仍走 `applied=False` 的旧分支。

### 提交信息（实施时用，本规划回合不提交）

实施前先移动 plan 文件。commit 不得出现第三方产品名或客户名。trailer 顺序固定：

```
feat(reliability): record accepted tool results separately from applied context

## What & Why
工具账本原先只有已派发和已接受。崩溃后无法区分「结果还没进上下文」和「结果无法确认」，也不能按执行器能力决定查询还是标未知。

## Requirements
- FR-1: 旧账本加载结果不变，未知 op 名被忽略
- AC-1: tests/test_call_ledger_three_phase.py::test_legacy_fixture_loads_identically
- FR-5: 未注册工具的恢复能力位全为假，查询失败不得当成没发生
- AC-5: tests/test_recovery_caps.py::test_resolve_decision_table
- FR-8: applied 仅在工具消息入上下文且落盘成功后写入
- AC-8: tests/test_runtime_ledger_applied.py::test_commit_applied_requires_successful_persist

Plan-Id: 2026-12-02-dt05-call-ledger-three-phase
Plan-File: .cursor/plans/2026-12-02-dt05-call-ledger-three-phase.plan.md
Plan-Model: Grok 4.7
Impl-Model: <实施时由用户确认，禁止编造>
Made-with: Damon Li
```

---

## 8. 测试命令

在仓库根目录执行：

```bash
pytest tests/test_call_ledger_three_phase.py tests/test_recovery_caps.py tests/test_runtime_ledger_applied.py tests/test_reliability_ledger.py tests/test_call_ledger_prior_lookup.py tests/test_effect_guard.py tests/test_reliability_replay_policy.py tests/test_react_agent_resume.py tests/test_ha_checkpoint_resume.py tests/test_reliability_bench.py -q
```

可靠性基准场景不退化的单独命令（AC-10）：

```bash
pytest tests/test_reliability_bench.py::test_bench_runs_offline tests/test_reliability_bench.py::test_zero_duplicate_side_effects tests/test_reliability_bench.py::test_full_crash_recovery tests/test_reliability_bench.py::test_full_history_consistency tests/test_reliability_bench.py::test_full_error_diagnosability -q
```

没有 `python -m agenticx.evaluation.reliability_runner` 入口。不要新写 CLI。基准就是上面的 pytest。

本子规划不改 `server.py`，不要求 `agx serve` 冷启动。若实施时发现必须改 `server.py`，停下来，不要自行加一行：那会触发「只精确增删目标行、禁止整段替换 import」以及冷启动 smoke（`/api/session`、`/api/avatars`、`/api/sessions` 均 200）。当前设计不需要。

---

## 9. 回滚方式

没有新的配置开关。默认行为对单机用户的可见文案不变：孤儿仍是 `ORPHAN_TEXT`，完成结果复用仍是 `REUSED_PREFIX`，恢复 closer 的两句中文不变。

回滚就是 revert 本子规划的提交。旧读取器忽略 `unknown` 与 `applied` 行（`_apply_line` 返回 `False`），所以新写出的账本文件在回滚后的进程里仍能加载，只是不再理解这两笔账。不要写迁移脚本，不要把 `v` 改成 2。

---

## 10. no-scope-creep 边界

可以改的文件只有：

- `agenticx/reliability/call_ledger.py`
- `agenticx/reliability/recovery_caps.py`（新建）
- `agenticx/reliability/__init__.py`（只追加导出）
- `agenticx/runtime/effect_guard.py`（第 6.5 节列的三处）
- `agenticx/runtime/agent_runtime.py`（一行 import、一个新方法、L7818 调用、L8136-8137 替换）
- `agenticx/studio/session_manager.py`（一行 import、`_resume_single_session` 里一次调用）
- `tests/test_call_ledger_three_phase.py`
- `tests/test_recovery_caps.py`
- `tests/test_runtime_ledger_applied.py`

明确不要碰：

- `agenticx/studio/server.py`
- `agenticx/runtime/interrupted_closers.py`
- `agenticx/runtime/checkpoint.py`
- `agenticx/runtime/harden_flags.py`
- `agenticx/runtime/replay_ledger/`
- `agenticx/agents/react_agent_async.py`
- `agenticx/reliability/replay_policy.py`
- `agenticx/reliability/run_state.py`
- `agenticx/reliability/call_identity.py`（`execution_id_for` 放在 `recovery_caps.py`，不要塞进 `stable_call_id`）
- `agenticx/reliability/errors.py`
- `agenticx/evaluation/reliability_runner.py` 与 `agenticx/evaluation/benchmarks/reliability_v1.json`
- `agenticx/cli/agent_tools.py` 里的后台作业表
- `agenticx/sandbox/`
- `agenticx/managed/`
- `enterprise/`
- `desktop/`
- 已有测试文件（只允许它们继续通过，不要为了新语义去改旧断言）

不要重构 `run_turn`，不要把 `_commit_applied_after_persist` 用到 filler、限流或 persist-or-abort 失败路径，不要给 `bash_bg_start` 注册能力位，不要新增 `Verdict` 成员，不要改 `pending_call_ids` 的过滤条件。

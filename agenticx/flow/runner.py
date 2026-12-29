"""FlowRun state machine.

The run record on disk is the source of truth; worker threads only advance it.
Every node state change is saved before the next step starts, so a run stopped at
``waiting_human`` survives a process restart and a run cut by a crash is marked
``failed`` on the next startup.

Author: Damon Li
"""

from __future__ import annotations

import logging
import threading
import time
from typing import Any, Dict, Iterable, Optional, Tuple

from agenticx.flow.definition import expand_template
from agenticx.flow.executor import NodeExecutionError, NodeExecutionRequest, NodeExecutor
from agenticx.flow.predicate import PredicateReferenceError, evaluate_predicate, parse_predicate
from agenticx.flow.store import (
    FlowRun,
    FlowRunLimitError,
    FlowRunNotActiveError,
    FlowRunNotWaitingError,
    FlowPermissionDeniedError,
    FlowStorageCorruptError,
    FlowStore,
    NodeRun,
    TriggerType,
)
from agenticx.team.artifacts import ArtifactPathError, ArtifactRegistry, ArtifactStorageCorruptError
from agenticx.team.registry import _now_iso

logger = logging.getLogger(__name__)

FLOW_NODE_TIMEOUT_SECONDS = 600
FLOW_NODE_MAX_ATTEMPTS = 5
FLOW_MAX_ACTIVE_RUNS = 8
OUTPUT_SUMMARY_MAX = 500
ERROR_MESSAGE_MAX = 500
POLL_INTERVAL_SECONDS = 0.25
STATUS_POLL_INTERVAL_SECONDS = 0.05
ACTIVE_STATUSES = frozenset({"running", "waiting_human"})
TERMINAL_STATUSES = frozenset({"succeeded", "failed", "returned", "cancelled"})
TEXT_NODE_TYPES = frozenset({"prompt", "role_step"})
NODE_TYPE = Dict[str, Any]


def _node_of(run: FlowRun, node_id: Optional[str]) -> Optional[NODE_TYPE]:
    if node_id is None:
        return None
    for node in run.definition["nodes"]:
        if node["id"] == node_id:
            return node
    return None


def _failure_of(exc: Exception, node_id: str) -> Tuple[str, str]:
    if isinstance(exc, (NodeExecutionError, PredicateReferenceError, ArtifactPathError)):
        return exc.code, str(exc)
    if isinstance(exc, (ArtifactStorageCorruptError, OSError)):
        return "flow_artifact_write_failed", f"节点 {node_id} 的产物写入失败：{str(exc)[:ERROR_MESSAGE_MAX]}"
    return "flow_node_failed", f"节点 {node_id} 执行失败：{str(exc)[:ERROR_MESSAGE_MAX]}"


class FlowRunner:
    """Drives runs of a :class:`FlowStore` through the node executor."""

    def __init__(
        self,
        store: FlowStore,
        executor: NodeExecutor,
        artifacts: ArtifactRegistry,
        *,
        node_timeout_seconds: float = FLOW_NODE_TIMEOUT_SECONDS,
        node_max_attempts: int = FLOW_NODE_MAX_ATTEMPTS,
        max_active_runs: int = FLOW_MAX_ACTIVE_RUNS,
    ) -> None:
        self.store = store
        self.executor = executor
        self.artifacts = artifacts
        self.node_timeout_seconds = node_timeout_seconds
        self.node_max_attempts = node_max_attempts
        self.max_active_runs = max_active_runs
        # _state_lock protects the four dictionaries below.
        # 加锁顺序固定为「先 run 锁、后 _state_lock」，任何代码路径都不得反过来。
        self._state_lock = threading.Lock()
        self._workers: Dict[str, threading.Thread] = {}
        self._run_locks: Dict[str, threading.RLock] = {}
        self._cancel_events: Dict[str, threading.Event] = {}
        self._outputs: Dict[str, Dict[str, Any]] = {}  # run_id -> {"texts": {节点 id: 文本}, "last": 节点 id 或 ""}

    # ---- public API ----

    def start(
        self, *, team_id: str, flow_id: str, actor: str,
        trigger_type: TriggerType = "manual", event_context: Optional[str] = None,
        github_number: Optional[int] = None,
    ) -> FlowRun:
        # 上限判断、创建记录与登记线程在同一把锁内完成，并发启动时才不会越过上限。
        with self._state_lock:
            if len(self._workers) >= self.max_active_runs:
                raise FlowRunLimitError("flow_run_limit_reached")
            run = self.store.create_run(
                team_id, flow_id, actor=actor, trigger_type=trigger_type,
                event_context=event_context, github_number=github_number,
            )
            self._start_worker_locked(run.run_id)
        return run

    def decide(self, run_id: str, *, approved: bool, comment: str, actor: str) -> FlowRun:
        with self._run_lock(run_id):
            run = self.store.get_run(run_id)
            node = _node_of(run, run.current_node_id)
            team = self.store.registry.get_team(run.team_id)
            # 运行已结束且没有当前节点时无从核对 approver，直接交给后面的状态检查。
            approver = node["config"].get("approver") if node is not None else None
            if node is not None and actor != approver and (team is None or actor != team.created_by):
                raise FlowPermissionDeniedError
            if run.status != "waiting_human":
                raise FlowRunNotWaitingError

            node_id = node["id"]
            node_run = run.node_runs[node_id]
            now = _now_iso()
            node_run.decision = {"approved": approved, "comment": comment, "actor": actor, "at": now}
            node_run.ended_at = now
            node_run.output_summary = "approved" if approved else "rejected"
            if approved:
                node_run.status = "succeeded"
                run.status = "running"
                run.current_node_id = self._next_node_id(run, node_id, None)
                if run.current_node_id is None:
                    run.status = "succeeded"
            else:
                node_run.status = "rejected"
                target = self._next_node_id(run, node_id, "return")
                run.returns.append(
                    {
                        "from_node_id": node_id,
                        "to_node_id": target,
                        "reason": "rejected",
                        "comment": comment,
                        "at": now,
                    }
                )
                if target is None:
                    run.status = "returned"
                    run.current_node_id = None
                else:
                    run.status = "running"
                    run.current_node_id = target

            with self._state_lock:
                # 容量已满时不落盘，运行保持 waiting_human，稍后可重新决策。
                if run.status == "running" and len(self._workers) >= self.max_active_runs:
                    raise FlowRunLimitError("flow_run_limit_reached")
                self.store.save_run(run)
                if run.status == "running":
                    self._start_worker_locked(run_id)
            if run.status in TERMINAL_STATUSES:
                self._cleanup_outputs(run_id)
        return run

    def cancel(self, run_id: str) -> FlowRun:
        with self._run_lock(run_id):
            run = self.store.get_run(run_id)
            if run.status in TERMINAL_STATUSES:
                raise FlowRunNotActiveError("flow_run_not_active")
            with self._state_lock:
                self._cancel_events.setdefault(run_id, threading.Event()).set()
            run.status = "cancelled"
            node_run = run.node_runs.get(run.current_node_id)
            if node_run is not None and node_run.status == "running":
                node_run.status = "cancelled"
            self.store.save_run(run)
            self._cleanup_outputs(run_id)
        return run

    def recover_interrupted_runs(self) -> int:
        recovered = 0
        for _team_id, path in self.store.iter_run_files():
            try:
                run = self.store.read_run(path)
            except (FlowStorageCorruptError, OSError) as exc:
                logger.warning("skipped unreadable flow run file %s: %s", path, exc)
                continue
            if run.status not in ACTIVE_STATUSES:
                continue
            run.status = "failed"
            run.error = {
                "code": "flow_run_interrupted",
                "message": "进程中断，运行未完成",
                "node_id": run.current_node_id,
            }
            self.store.save_run(run)
            recovered += 1
        return recovered

    def active_count(self) -> int:
        with self._state_lock:
            return len(self._workers)

    def wait_for_status(self, run_id: str, statuses: Iterable[str], timeout: float = 5.0) -> FlowRun:
        deadline = time.monotonic() + timeout
        while True:
            run = self.store.get_run(run_id)
            if run.status in statuses:
                return run
            if time.monotonic() > deadline:
                raise AssertionError(f"flow run {run_id} did not reach {sorted(statuses)}: {run.status}")
            time.sleep(STATUS_POLL_INTERVAL_SECONDS)

    # ---- worker threads ----

    def _run_lock(self, run_id: str) -> threading.RLock:
        with self._state_lock:
            return self._run_locks.setdefault(run_id, threading.RLock())

    def _cancel_event(self, run_id: str) -> threading.Event:
        with self._state_lock:
            return self._cancel_events.setdefault(run_id, threading.Event())

    def _spawn(self, run_id: str) -> bool:
        """Start the worker of ``run_id``; ``False`` when one is already registered."""
        with self._state_lock:
            return self._start_worker_locked(run_id)

    def _start_worker_locked(self, run_id: str) -> bool:
        # 调用方已持有 _state_lock。
        if run_id in self._workers:
            return False
        thread = threading.Thread(target=self._execute, args=(run_id,), name=f"flow-run-{run_id}", daemon=True)
        self._workers[run_id] = thread
        thread.start()
        return True

    def _release_worker(self, run_id: str) -> None:
        # 只摘掉当前线程自己的登记：决策接口可能已经为同一次运行启动了新的线程。
        with self._state_lock:
            if self._workers.get(run_id) is threading.current_thread():
                self._workers.pop(run_id, None)

    def _execute(self, run_id: str) -> None:
        try:
            while True:
                with self._run_lock(run_id):
                    run = self.store.get_run(run_id)
                    if run.status != "running":
                        return
                    if self._cancel_event(run_id).is_set():
                        run.status = "cancelled"
                        self._cleanup_outputs(run_id)
                        self.store.save_run(run)
                        return
                    node = _node_of(run, run.current_node_id)
                    node_id = node["id"]
                    node_run = run.node_runs.setdefault(node_id, NodeRun())
                    if node_run.attempts >= self.node_max_attempts:
                        self._fail(
                            run,
                            "flow_node_attempts_exceeded",
                            f"节点 {node_id} 的尝试次数超过上限 {self.node_max_attempts}",
                            node_id,
                        )
                        self._cleanup_outputs(run_id)
                        self.store.save_run(run)
                        return
                    node_run.attempts += 1
                    node_run.status = "running"
                    node_run.started_at = _now_iso()
                    node_run.ended_at = ""
                    self.store.save_run(run)

                outcome = self._run_node(run, node)

                with self._run_lock(run_id):
                    run = self.store.get_run(run_id)
                    if run.status != "running":
                        # 执行期间被取消：丢弃本次结果。
                        return
                    self._apply(run, node_id, outcome)
                    if run.status != "running":
                        # 先于落盘摘掉登记，决策接口在这次落盘之后才能为新状态启动线程。
                        self._release_worker(run_id)
                        if run.status in TERMINAL_STATUSES:
                            self._cleanup_outputs(run_id)
                    self.store.save_run(run)
                    if run.status != "running":
                        return
        except Exception:
            logger.exception("flow_run worker failed run_id=%s", run_id)
        finally:
            self._release_worker(run_id)

    # ---- node execution ----

    def _run_node(self, run: FlowRun, node: NODE_TYPE) -> Dict[str, Any]:
        """Execute one node outside the run lock and describe its effect as an outcome."""
        node_id = node["id"]
        node_type = node["type"]
        outcome: Dict[str, Any] = {
            "node_status": "succeeded",
            "output_summary": "",
            "ended_at": "",
            "next": None,
            "stop": False,
            "error": None,
            "returns": [],
            "artifact_refs": [],
            "text": None,
        }
        try:
            if node_type in TEXT_NODE_TYPES:
                text = self._call_executor(run, node)
                outcome["output_summary"] = text[:OUTPUT_SUMMARY_MAX]
                outcome["text"] = (node_id, text)
                outcome["next"] = self._next_node_id(run, node_id, None)
            elif node_type == "human_confirm":
                outcome["stop"] = True
            elif node_type == "condition":
                predicate = parse_predicate(node["config"]["predicate"])
                value = evaluate_predicate(predicate, lambda ref: self._resolve_ref(run.run_id, ref))
                outcome["output_summary"] = "true" if value else "false"
                if value:
                    outcome["next"] = self._next_node_id(run, node_id, "true")
                else:
                    outcome["returns"].append(
                        {
                            "from_node_id": node_id,
                            "to_node_id": node["config"]["false_target"],
                            "reason": "condition_false",
                            "comment": "",
                            "at": _now_iso(),
                        }
                    )
                    outcome["next"] = self._next_node_id(run, node_id, "false")
            else:
                ref = self._register_artifact(run, node)
                outcome["artifact_refs"].append(ref)
                outcome["output_summary"] = ref["artifact_id"]
                outcome["next"] = self._next_node_id(run, node_id, None)
        except Exception as exc:
            code, message = _failure_of(exc, node_id)
            outcome["node_status"] = "failed"
            outcome["error"] = (code, message)
        outcome["ended_at"] = _now_iso()
        return outcome

    def _apply(self, run: FlowRun, node_id: str, outcome: Dict[str, Any]) -> None:
        node_run = run.node_runs[node_id]
        run.returns.extend(outcome["returns"])
        run.artifact_refs.extend(outcome["artifact_refs"])
        if outcome["error"] is not None:
            node_run.status = "failed"
            node_run.ended_at = outcome["ended_at"]
            self._fail(run, outcome["error"][0], outcome["error"][1], node_id)
            return
        if outcome["stop"]:
            # 人工确认门：节点保持 running，直到有人决策。
            run.status = "waiting_human"
            # 被拒绝后沿退回边再次进入时，上一轮的决策已过期；那一轮的退回记录保留在 returns 里。
            node_run.decision = None
            return
        node_run.status = "succeeded"
        node_run.output_summary = outcome["output_summary"]
        node_run.ended_at = outcome["ended_at"]
        if outcome["text"] is not None:
            self._record_output(run.run_id, outcome["text"])
        if outcome["next"] is None:
            run.status = "succeeded"
            run.current_node_id = None
        else:
            run.current_node_id = outcome["next"]

    def _build_request(self, run: FlowRun, node: NODE_TYPE) -> NodeExecutionRequest:
        config = node["config"]
        outputs = self._outputs_of(run.run_id)
        texts = outputs["texts"]
        input_refs = config.get("input_refs", [])
        input_texts = [(ref, texts.get(ref, "")) for ref in input_refs]
        if run.trigger_type == "github" and run.event_context and not outputs["last"]:
            input_texts.append(("github", run.event_context))
        if outputs["last"] and outputs["last"] not in input_refs:
            input_texts.append(("last", texts[outputs["last"]]))
        return NodeExecutionRequest(
            team_id=run.team_id,
            run_id=run.run_id,
            flow_id=run.flow_id,
            node_id=node["id"],
            node_type=node["type"],
            instruction=config["instruction"],
            input_texts=tuple(input_texts),
            agent_id=config.get("agent_id", ""),
            output_contract=config.get("output_contract", ""),
        )

    def _call_executor(self, run: FlowRun, node: NODE_TYPE) -> str:
        node_id = node["id"]
        request = self._build_request(run, node)
        result: Dict[str, Any] = {}

        def invoke() -> None:
            try:
                result["text"] = self.executor.execute(request)
            except BaseException as exc:  # noqa: BLE001 - 带回调用线程重新抛出
                result["error"] = exc

        worker = threading.Thread(target=invoke, name=f"flow-node-{run.run_id}-{node_id}", daemon=True)
        worker.start()
        cancel_event = self._cancel_event(run.run_id)
        deadline = time.monotonic() + self.node_timeout_seconds
        while True:
            if cancel_event.is_set():
                raise NodeExecutionError("flow_run_cancelled", "运行已取消")
            if time.monotonic() > deadline:
                raise NodeExecutionError(
                    "flow_node_timeout", f"节点 {node_id} 执行超时（>{int(self.node_timeout_seconds)}s）"
                )
            worker.join(POLL_INTERVAL_SECONDS)
            if not worker.is_alive():
                break
        if "error" in result:
            raise result["error"]
        return str(result["text"])

    def _resolve_ref(self, run_id: str, ref: str) -> str:
        outputs = self._outputs_of(run_id)
        texts = outputs["texts"]
        node_id = outputs["last"] if ref == "last.output" else ref[: -len(".output")]
        if not node_id or node_id not in texts:
            raise PredicateReferenceError(f"predicate 引用的输出不存在：{ref}")
        return texts[node_id]

    def _next_node_id(self, run: FlowRun, node_id: str, branch: Optional[str]) -> Optional[str]:
        for out_edge in run.definition["edges"]:
            if out_edge["source"] == node_id and out_edge.get("branch") == branch:
                return out_edge["target"]
        return None

    def _register_artifact(self, run: FlowRun, node: NODE_TYPE) -> Dict[str, Any]:
        node_id = node["id"]
        source = node["config"]["source_node"]
        text = self._outputs_of(run.run_id)["texts"].get(source)
        if text is None:
            raise NodeExecutionError(
                "flow_artifact_source_missing", f"节点 {node_id} 的 source_node 还没有输出：{source}"
            )
        values = {"run_id": run.run_id, "flow_id": run.flow_id, "date": run.created_at[:10]}
        path = expand_template(node["config"]["path_template"], values)
        title = expand_template(node["config"]["title_template"], values)
        source_node = _node_of(run, source)
        is_role_step = source_node is not None and source_node["type"] == "role_step"
        source_member = source_node["config"].get("agent_id", "") if is_role_step else ""
        record = self.artifacts.register_artifact(
            team_id=run.team_id,
            path=path,
            title=title,
            content=text,
            source_kind="flow_run",
            source_run=run.run_id,
            source_member=source_member,
        )
        return {"artifact_id": record.artifact_id, "node_id": node_id, "path": record.path, "title": record.title}

    # ---- in-memory state ----

    def _outputs_of(self, run_id: str) -> Dict[str, Any]:
        with self._state_lock:
            return self._outputs.get(run_id) or {"texts": {}, "last": ""}

    def _record_output(self, run_id: str, text_output: Tuple[str, str]) -> None:
        node_id, text = text_output
        with self._state_lock:
            outputs = self._outputs.setdefault(run_id, {"texts": {}, "last": ""})
            outputs["texts"][node_id] = text
            outputs["last"] = node_id

    def _cleanup_outputs(self, run_id: str) -> None:
        with self._state_lock:
            self._outputs.pop(run_id, None)

    def _fail(self, run: FlowRun, code: str, message: str, node_id: str) -> None:
        run.status = "failed"
        run.current_node_id = node_id
        run.error = {"code": code, "message": message, "node_id": node_id}

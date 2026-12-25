"""Team-scoped storage for flows and flow runs.

A flow is saved as ``<teams root>/<team_id>/flows/<flow_id>.yaml`` and holds the
normalized definition only; a run is saved as ``<teams root>/<team_id>/flow_runs/
<run_id>.json`` and is the single source of truth for the state machine. Writes
go through ``registry._atomic_write_text`` (temporary file plus ``os.replace``).

Author: Damon Li
"""

from __future__ import annotations

import copy
import json
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, Iterator, List, Literal, Optional

import yaml

from agenticx.flow.definition import check_team_flow, validate_workflow_definition
from agenticx.team.registry import (
    DEFAULT_ACTOR,
    TeamRegistry,
    _SAFE_ID_RE,
    _atomic_write_text,
    _normalize_actor,
    _now_iso,
)

FLOWS_DIR_NAME = "flows"
FLOW_RUNS_DIR_NAME = "flow_runs"
FLOW_NAME_MAX = 64
FLOW_COMMENT_MAX = 2000
TriggerType = Literal["manual", "schedule", "github"]


class FlowError(Exception):
    code = "flow_error"

    def __init__(self, message: str = "") -> None:
        super().__init__(message or self.code)


class FlowValidationError(FlowError):
    def __init__(self, code: str, errors: List[str]) -> None:
        super().__init__(code)
        self.code = code
        self.errors = errors


class FlowNotFoundError(FlowError):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class FlowPermissionDeniedError(FlowError):
    code = "mentor_permission_denied"


class FlowRunNotWaitingError(FlowError):
    code = "flow_run_not_waiting"


class FlowRunNotActiveError(FlowError):
    code = "flow_run_not_active"


class FlowRunLimitError(FlowError):
    code = "flow_run_limit_reached"


class GitHubRunExists(FlowError):
    code = "github_run_exists"


class FlowStorageCorruptError(FlowError):
    code = "flow_storage_corrupt"


@dataclass
class FlowRecord:
    flow_id: str
    team_id: str
    name: str
    description: str
    definition: Dict[str, Any]
    created_by: str
    created_at: str
    updated_at: str
    github: Optional[Dict[str, str]] = None
    github_baseline: Optional[int] = None

    def to_dict(self) -> Dict[str, Any]:
        record = asdict(self)
        record.pop("github_baseline")
        if self.github is None:
            record.pop("github")
        return record


@dataclass
class NodeRun:
    status: str = "running"
    attempts: int = 0
    output_summary: str = ""
    started_at: str = ""
    ended_at: str = ""
    decision: Optional[Dict[str, Any]] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class FlowRun:
    run_id: str
    team_id: str
    flow_id: str
    flow_version: str
    status: str
    current_node_id: Optional[str]
    definition: Dict[str, Any]
    node_runs: Dict[str, NodeRun] = field(default_factory=dict)
    artifact_refs: List[Dict[str, Any]] = field(default_factory=list)
    returns: List[Dict[str, Any]] = field(default_factory=list)
    error: Optional[Dict[str, Any]] = None
    created_by: str = DEFAULT_ACTOR
    created_at: str = ""
    updated_at: str = ""
    trigger_type: Optional[TriggerType] = None
    event_context: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        record = asdict(self)
        if self.trigger_type is None:
            record.pop("trigger_type")
        if self.event_context is None:
            record.pop("event_context")
        return record

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "FlowRun":
        missing = [key for key in ("run_id", "status", "team_id", "definition") if key not in data]
        raw_node_runs = data.get("node_runs", {})
        if missing or not isinstance(raw_node_runs, dict):
            raise FlowStorageCorruptError("运行记录缺少必需字段")
        try:
            node_runs = {node_id: NodeRun(**item) for node_id, item in raw_node_runs.items()}
        except TypeError as exc:
            raise FlowStorageCorruptError("运行记录的 node_runs 不合法") from exc
        return cls(
            run_id=data["run_id"],
            team_id=data["team_id"],
            flow_id=data.get("flow_id", ""),
            flow_version=data.get("flow_version", ""),
            status=data["status"],
            current_node_id=data.get("current_node_id"),
            definition=data["definition"],
            node_runs=node_runs,
            artifact_refs=data.get("artifact_refs", []),
            returns=data.get("returns", []),
            error=data.get("error"),
            created_by=data.get("created_by", DEFAULT_ACTOR),
            created_at=data.get("created_at", ""),
            updated_at=data.get("updated_at", ""),
            trigger_type=data.get("trigger_type"),
            event_context=data.get("event_context"),
        )


class FlowStore:
    """Reads and writes flows and runs inside the team directory of ``registry``."""

    def __init__(self, registry: TeamRegistry) -> None:
        self.registry = registry
        self.root = registry.root

    # ---- flows ----

    def list_flows(self, team_id: str) -> List[FlowRecord]:
        self.registry._require_team(team_id)
        flows = [self._read_flow(path) for path in self._flow_paths(team_id)]
        flows.sort(key=lambda flow: (flow.created_at, flow.flow_id))
        return flows

    def create_flow(
        self,
        team_id: str,
        *,
        name: Any,
        definition: Any,
        description: Any = "",
        actor: str = DEFAULT_ACTOR,
        github: Optional[Dict[str, str]] = None,
        github_baseline: Optional[int] = None,
    ) -> FlowRecord:
        team = self.registry._require_team(team_id)
        actor = _normalize_actor(actor)
        if actor != team.created_by:
            raise FlowPermissionDeniedError
        name = _clean_name(name)
        if not isinstance(description, str):
            raise FlowValidationError("invalid_flow_payload", ["description must be a string"])
        definition = self._validate_and_check(team_id, definition)
        now = _now_iso()
        record = FlowRecord(
            flow_id=uuid.uuid4().hex[:12],
            team_id=team_id,
            name=name,
            description=description,
            definition=definition,
            created_by=actor,
            created_at=now,
            updated_at=now,
            github=github,
            github_baseline=github_baseline,
        )
        self._write_flow(team_id, record)
        return record

    def get_flow(self, team_id: str, flow_id: str) -> FlowRecord:
        self.registry._require_team(team_id)
        path = self._flow_path(team_id, flow_id)
        if not path.exists():
            raise FlowNotFoundError("flow_not_found")
        return self._read_flow(path)

    def update_flow(
        self, team_id: str, flow_id: str, patch: Dict[str, Any], *, actor: str = DEFAULT_ACTOR
    ) -> FlowRecord:
        team = self.registry._require_team(team_id)
        actor = _normalize_actor(actor)
        if actor != team.created_by:
            raise FlowPermissionDeniedError
        unknown = sorted(key for key in patch if key not in ("name", "description", "definition"))
        if unknown:
            raise FlowValidationError("invalid_flow_payload", [f"unknown field: {unknown[0]}"])
        if not patch:
            raise FlowValidationError("invalid_flow_payload", ["no fields to update"])
        record = self.get_flow(team_id, flow_id)
        if "name" in patch:
            record.name = _clean_name(patch["name"])
        if "description" in patch:
            if not isinstance(patch["description"], str):
                raise FlowValidationError("invalid_flow_payload", ["description must be a string"])
            record.description = patch["description"]
        if "definition" in patch:
            record.definition = self._validate_and_check(team_id, patch["definition"])
        record.updated_at = _now_iso()
        self._write_flow(team_id, record)
        return record

    def delete_flow(self, team_id: str, flow_id: str, *, actor: str = DEFAULT_ACTOR) -> None:
        team = self.registry._require_team(team_id)
        actor = _normalize_actor(actor)
        if actor != team.created_by:
            raise FlowPermissionDeniedError
        path = self._flow_path(team_id, flow_id)
        if not path.exists():
            raise FlowNotFoundError("flow_not_found")
        path.unlink()

    # ---- runs ----

    def create_run(
        self, team_id: str, flow_id: str, *, actor: str = DEFAULT_ACTOR,
        trigger_type: TriggerType = "manual", event_context: Optional[str] = None,
        github_number: Optional[int] = None,
    ) -> FlowRun:
        team = self.registry._require_team(team_id)
        actor = _normalize_actor(actor)
        if actor != team.created_by:
            raise FlowPermissionDeniedError
        flow = self.get_flow(team_id, flow_id)
        if github_number is not None:
            # The run itself is the durable receipt, including after a crash before dispatch.
            run_id = f"gh-{flow_id}-{github_number:d}"
            if (self.root / team_id / FLOW_RUNS_DIR_NAME / f"{run_id}.json").exists():
                raise GitHubRunExists
        else:
            run_id = uuid.uuid4().hex[:12]
        definition = self._validate_and_check(team_id, flow.definition)
        now = _now_iso()
        run = FlowRun(
            run_id=run_id,
            team_id=team_id,
            flow_id=flow_id,
            flow_version=definition["version"],
            status="running",
            current_node_id=definition["nodes"][0]["id"],
            definition=copy.deepcopy(definition),
            created_by=actor,
            created_at=now,
            updated_at=now,
            trigger_type=trigger_type,
            event_context=event_context,
        )
        self._write_run(run)
        return run

    def list_runs(self, team_id: str, flow_id: Optional[str] = None) -> List[FlowRun]:
        self.registry._require_team(team_id)
        runs = [self.read_run(path) for _team_id, path in self._run_paths(team_id)]
        if flow_id is not None:
            runs = [run for run in runs if run.flow_id == flow_id]
        # 稳定排序：先按 run_id 升序，再按 created_at 倒序。
        runs.sort(key=lambda run: run.run_id)
        runs.sort(key=lambda run: run.created_at, reverse=True)
        return runs

    def get_run(self, run_id: str) -> FlowRun:
        if not _is_safe_id(run_id):
            raise FlowNotFoundError("flow_run_not_found")
        for team_dir in self._team_dirs():
            path = team_dir / FLOW_RUNS_DIR_NAME / f"{run_id}.json"
            if path.exists():
                return self.read_run(path)
        raise FlowNotFoundError("flow_run_not_found")

    def save_run(self, run: FlowRun) -> None:
        run.updated_at = _now_iso()
        self._write_run(run)

    def iter_run_files(self) -> Iterator[tuple[str, Path]]:
        """Yield ``(team_id, file path)`` of every run file, for interruption recovery."""
        for team_dir in self._team_dirs():
            yield from self._run_paths(team_dir.name)

    def read_run(self, path: Path) -> FlowRun:
        """Parse one run file; raises :class:`FlowStorageCorruptError` when it is unreadable."""
        try:
            data = json.loads(Path(path).read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise FlowStorageCorruptError(f"运行记录文件无法读取：{path}") from exc
        if not isinstance(data, dict):
            raise FlowStorageCorruptError(f"运行记录文件无法读取：{path}")
        return FlowRun.from_dict(data)

    # ---- internal helpers ----

    def _validate_and_check(self, team_id: str, definition: Any) -> Dict[str, Any]:
        result = validate_workflow_definition(definition)
        if not result["ok"]:
            raise FlowValidationError("invalid_flow_definition", result["errors"])
        problems = check_team_flow(result["definition"], self.registry.list_members(team_id))
        if problems:
            raise FlowValidationError(problems[0][0], [message for _code, message in problems])
        return result["definition"]

    def _team_dirs(self) -> List[Path]:
        if not self.root.exists():
            return []
        return [child for child in sorted(self.root.iterdir()) if child.is_dir()]

    def _flow_path(self, team_id: str, flow_id: str) -> Path:
        if not _is_safe_id(flow_id):
            raise FlowNotFoundError("flow_not_found")
        return self.root / team_id / FLOWS_DIR_NAME / f"{flow_id}.yaml"

    def _flow_paths(self, team_id: str) -> List[Path]:
        flows_dir = self.root / team_id / FLOWS_DIR_NAME
        if not flows_dir.is_dir():
            return []
        return [path for path in sorted(flows_dir.glob("*.yaml")) if _is_safe_id(path.stem)]

    def _run_paths(self, team_id: str) -> Iterator[tuple[str, Path]]:
        runs_dir = self.root / team_id / FLOW_RUNS_DIR_NAME
        if not runs_dir.is_dir():
            return
        for path in sorted(runs_dir.glob("*.json")):
            if _is_safe_id(path.stem):
                yield team_id, path

    def _read_flow(self, path: Path) -> FlowRecord:
        try:
            data = yaml.safe_load(path.read_text(encoding="utf-8"))
        except (OSError, yaml.YAMLError) as exc:
            raise FlowStorageCorruptError(f"flow 文件无法读取：{path}") from exc
        keys = set(FlowRecord.__dataclass_fields__)
        required = keys - {"github", "github_baseline"}
        if not isinstance(data, dict) or not required <= set(data):
            raise FlowStorageCorruptError(f"flow 文件无法读取：{path}")
        return FlowRecord(**{key: data[key] for key in keys if key in data})

    def _write_flow(self, team_id: str, record: FlowRecord) -> None:
        data = record.to_dict()
        if record.github is not None:
            data["github_baseline"] = record.github_baseline
        _write_text(
            self._flow_path(team_id, record.flow_id),
            yaml.safe_dump(data, sort_keys=False, allow_unicode=True),
        )

    def _write_run(self, run: FlowRun) -> None:
        path = self.root / run.team_id / FLOW_RUNS_DIR_NAME / f"{run.run_id}.json"
        _write_text(path, json.dumps(run.to_dict(), ensure_ascii=False, indent=2))


def _write_text(path: Path, text: str) -> None:
    # registry._atomic_write_text 不建父目录，首次写入 flows/ 或 flow_runs/ 前先补上。
    path.parent.mkdir(parents=True, exist_ok=True)
    _atomic_write_text(path, text)


def _is_safe_id(value: Any) -> bool:
    return isinstance(value, str) and _SAFE_ID_RE.fullmatch(value) is not None


def _clean_name(value: Any) -> str:
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= FLOW_NAME_MAX:
        raise FlowValidationError(
            "invalid_flow_payload", [f"name must be a non-empty string of at most {FLOW_NAME_MAX} characters"]
        )
    return value.strip()

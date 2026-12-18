"""Workflow definition validation and normalization.

``validate_workflow_definition`` is a pure-function port of
``enterprise/packages/config/src/workflow-definition.ts`` (``validateWorkflowDefinition``)
so the Python side reaches the same accept-or-reject verdict as the TypeScript
validator. ``check_team_flow`` is the second, Python-only layer that checks the
rules needing the team directory: predicate grammar, template placeholders and
member references.

Author: Damon Li
"""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Tuple

from agenticx.flow.predicate import PredicateSyntaxError, parse_predicate

WORKFLOW_NODE_MAX = 20
WORKFLOW_INSTRUCTION_MAX = 4000
WORKFLOW_CONFIG_TEXT_MAX = 2000
NODE_NAME_MAX = 64
ACTOR_TEXT_MAX = 64
# JS 的 `$` 只匹配字符串末尾，Python 的 `$` 还会匹配末尾换行符之前；用 `\Z` 才能得出同样的结论。
NODE_ID_RE = re.compile(r"^[a-z][a-z0-9_-]{0,63}\Z")
V11_NODE_TYPES = frozenset({"prompt", "role_step", "human_confirm", "condition", "artifact_out"})
HUMAN_CONFIRM_TIMEOUTS = frozenset({"wait", "fail", "return"})
EDGE_BRANCH_RANK = {"true": 1, "false": 2, "return": 3}
LINEAR_NODE_TYPES = frozenset({"prompt", "role_step", "artifact_out"})
OUTPUT_NODE_TYPES = frozenset({"prompt", "role_step"})
TEMPLATE_NAMES = frozenset({"run_id", "flow_id", "date"})
PLACEHOLDER_RE = re.compile(r"\{\{([a-z_]+)\}\}")
# 与 JS trim() 同一份空白字符集合。
_JS_WS = "\t\n\x0b\x0c\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
_UNDEFINED = object()

NodeRef = Tuple[str, str, str, str]  # (label, key, ref, owner)


def validate_workflow_definition(input: Any) -> Dict[str, Any]:
    """Return ``{"ok": True, "definition": {...}}`` or ``{"ok": False, "errors": [...]}``; never raises."""
    if not _is_record(input):
        return {"ok": False, "errors": ["工作流定义须为对象"]}
    if input.get("version") == "1.1.0":
        return _validate_v11(input)
    return _validate_v10(input)


def _is_record(value: Any) -> bool:
    return isinstance(value, dict)


def _js_trim(text: str) -> str:
    return text.strip(_JS_WS)


def _js_len(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def _js_string(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def _label(node_id: str, index: int) -> str:
    return node_id or f"#{index}"


def _edge_rank(branch: Optional[str]) -> int:
    return 0 if branch is None else EDGE_BRANCH_RANK[branch]


def _read_instruction(config: Dict[str, Any], label: str, errors: List[str]) -> Optional[str]:
    if not isinstance(config.get("instruction"), str):
        errors.append(f"节点 {label} 的指令须为字符串")
        return None
    instruction = _js_trim(config["instruction"])
    length = _js_len(instruction)
    if length < 1 or length > WORKFLOW_INSTRUCTION_MAX:
        errors.append(f"节点 {label} 的指令长度须为 1 至 {WORKFLOW_INSTRUCTION_MAX} 字，实际 {length} 字")
        return None
    return instruction


def _read_required_text(
    config: Dict[str, Any], key: str, label: str, max_len: int, errors: List[str]
) -> Optional[str]:
    raw = config.get(key)
    if not isinstance(raw, str):
        errors.append(f"节点 {label} 的 {key} 须为字符串")
        return None
    text = _js_trim(raw)
    length = _js_len(text)
    if length < 1 or length > max_len:
        errors.append(f"节点 {label} 的 {key} 长度须为 1 至 {max_len} 字，实际 {length} 字")
        return None
    return text


def _read_optional_text(
    config: Dict[str, Any], key: str, label: str, max_len: int, errors: List[str]
) -> Optional[str]:
    if config.get(key, _UNDEFINED) is _UNDEFINED:
        return None
    return _read_required_text(config, key, label, max_len, errors)


def _read_node_ref(config: Dict[str, Any], key: str, label: str, errors: List[str]) -> Optional[str]:
    ref = config.get(key)
    if not isinstance(ref, str) or NODE_ID_RE.match(ref) is None:
        errors.append(f"节点 {label} 的 {key} 须为合法的节点 id")
        return None
    return ref


def _is_safe_path_template(value: str) -> bool:
    if value.startswith("/") or "\\" in value:
        return False
    return all(segment not in ("", ".", "..") for segment in value.split("/"))


def _node_base(node_id: str, node_type: str, name: Any) -> Dict[str, Any]:
    node: Dict[str, Any] = {"id": node_id, "type": node_type}
    if name is not _UNDEFINED:
        node["name"] = name
    return node


def _read_name(raw_node: Dict[str, Any], label: str, errors: List[str]) -> Any:
    if "name" not in raw_node:
        return _UNDEFINED
    raw_name = raw_node["name"]
    if not isinstance(raw_name, str) or _js_len(raw_name) > NODE_NAME_MAX:
        errors.append(f"节点 {label} 的名称须为不超过 {NODE_NAME_MAX} 字的字符串")
        return _UNDEFINED
    return raw_name


def _read_node_id(raw_node: Dict[str, Any]) -> str:
    return raw_node["id"] if isinstance(raw_node.get("id"), str) else ""


def _read_endpoints(raw_edge: Dict[str, Any]) -> Tuple[str, str]:
    source = raw_edge["source"] if isinstance(raw_edge.get("source"), str) else ""
    target = raw_edge["target"] if isinstance(raw_edge.get("target"), str) else ""
    return source, target


def _validate_v10(input: Dict[str, Any]) -> Dict[str, Any]:
    errors: List[str] = []
    if input.get("version") != "1.0.0":
        errors.append("工作流定义版本不合法")

    raw_nodes = input.get("nodes")
    if not isinstance(raw_nodes, list):
        return {"ok": False, "errors": errors + ["工作流节点须为数组"]}
    if len(raw_nodes) < 1 or len(raw_nodes) > WORKFLOW_NODE_MAX:
        errors.append(f"工作流节点数量须为 1 至 {WORKFLOW_NODE_MAX} 个，实际 {len(raw_nodes)} 个")

    declared_ids: Dict[str, None] = {}
    nodes_by_id: Dict[str, Dict[str, Any]] = {}
    for index, raw_node in enumerate(raw_nodes):
        if not _is_record(raw_node):
            errors.append(f"工作流节点[{index}]须为对象")
            continue
        node_id = _read_node_id(raw_node)
        label = _label(node_id, index)
        if NODE_ID_RE.match(node_id) is None:
            errors.append(f"节点 {label} 的 id 不合法")
        elif node_id in declared_ids:
            errors.append(f"节点 id 重复：{node_id}")
        else:
            declared_ids[node_id] = None

        if raw_node.get("type") != "prompt":
            errors.append(f"节点 {label} 的类型 {_js_string(raw_node.get('type'))} 不被支持")

        instruction: Optional[str] = None
        config = raw_node.get("config")
        if not _is_record(config):
            errors.append(f"节点 {label} 的 config 须为对象")
        else:
            instruction = _read_instruction(config, label, errors)

        name = _read_name(raw_node, label, errors)
        if node_id and instruction is not None and raw_node.get("type") == "prompt":
            normalized = _node_base(node_id, "prompt", name)
            normalized["config"] = {"instruction": instruction}
            nodes_by_id.setdefault(node_id, normalized)

    raw_edges = input["edges"] if "edges" in input else []
    if not isinstance(raw_edges, list):
        return {"ok": False, "errors": errors + ["工作流边须为数组"]}
    seen_edges: set = set()
    out_by_source: Dict[str, str] = {}
    in_degree: Dict[str, int] = {node_id: 0 for node_id in declared_ids}
    for index, raw_edge in enumerate(raw_edges):
        if not _is_record(raw_edge):
            errors.append(f"工作流边[{index}]须为对象")
            continue
        source, target = _read_endpoints(raw_edge)
        if "condition" in raw_edge:
            errors.append(f"边 {source} -> {target} 不支持 condition")
        if "branch" in raw_edge:
            errors.append(f"边 {source} -> {target} 不支持 branch")
        if source not in declared_ids or target not in declared_ids:
            errors.append(f"边 {source} -> {target} 指向未声明的节点")
            continue
        if source == target:
            errors.append(f"边 {source} -> {target} 不允许自边")
            continue
        key = f"{source}->{target}"
        if key in seen_edges:
            errors.append(f"边 {source} -> {target} 重复")
            continue
        seen_edges.add(key)
        in_degree[target] += 1
        if source in out_by_source:
            errors.append(f"节点 {source} 有多条出边，不支持分支")
        else:
            out_by_source[source] = target

    for node_id, degree in in_degree.items():
        if degree > 1:
            errors.append(f"节点 {node_id} 有多条入边，不支持汇合")

    entries = [node_id for node_id in declared_ids if in_degree[node_id] == 0]
    if len(declared_ids) > 0 and len(entries) != 1:
        errors.append(f"工作流须恰有一个入口节点，实际 {len(entries)} 个")

    chain_order: List[str] = []
    if len(entries) == 1:
        visited: set = set()
        cursor: Optional[str] = entries[0]
        while cursor is not None and cursor not in visited:
            visited.add(cursor)
            chain_order.append(cursor)
            cursor = out_by_source.get(cursor)
        if len(chain_order) != len(declared_ids):
            errors.append(f"工作流不是单条完整链：沿入口只能遍历 {len(chain_order)}/{len(declared_ids)} 个节点")

    if errors:
        return {"ok": False, "errors": errors}
    normalized_edges = [
        {"source": chain_order[i], "target": chain_order[i + 1]} for i in range(len(chain_order) - 1)
    ]
    return {
        "ok": True,
        "definition": {
            "version": "1.0.0",
            "nodes": [nodes_by_id[node_id] for node_id in chain_order],
            "edges": normalized_edges,
        },
    }


def _read_role_step_config(
    config: Dict[str, Any], node_id: str, label: str, errors: List[str], node_refs: List[NodeRef]
) -> Optional[Dict[str, Any]]:
    agent_id = _read_required_text(config, "agent_id", label, ACTOR_TEXT_MAX, errors)
    instruction = _read_instruction(config, label, errors)
    input_refs: Any = _UNDEFINED
    raw_input_refs = config.get("input_refs", _UNDEFINED)
    if raw_input_refs is not _UNDEFINED:
        if not isinstance(raw_input_refs, list):
            errors.append(f"节点 {label} 的 input_refs 须为数组")
        else:
            input_refs = []
            seen_refs: set = set()
            for position, ref in enumerate(raw_input_refs):
                if not isinstance(ref, str) or NODE_ID_RE.match(ref) is None:
                    errors.append(f"节点 {label} 的 input_refs[{position}] 须为合法的节点 id")
                elif ref in seen_refs:
                    errors.append(f"节点 {label} 的 input_refs 重复引用：{ref}")
                else:
                    seen_refs.add(ref)
                    input_refs.append(ref)
                    node_refs.append((label, "input_refs", ref, node_id))
    output_contract = _read_optional_text(config, "output_contract", label, WORKFLOW_CONFIG_TEXT_MAX, errors)
    if agent_id is None or instruction is None:
        return None
    normalized: Dict[str, Any] = {"agent_id": agent_id, "instruction": instruction}
    if input_refs is not _UNDEFINED:
        normalized["input_refs"] = input_refs
    if output_contract is not None:
        normalized["output_contract"] = output_contract
    return normalized


def _read_human_confirm_config(config: Dict[str, Any], label: str, errors: List[str]) -> Optional[Dict[str, Any]]:
    approver = _read_required_text(config, "approver", label, ACTOR_TEXT_MAX, errors)
    summary = _read_optional_text(config, "summary", label, WORKFLOW_CONFIG_TEXT_MAX, errors)
    allow_return = True
    raw_allow_return = config.get("allow_return", _UNDEFINED)
    if raw_allow_return is not _UNDEFINED:
        if isinstance(raw_allow_return, bool):
            allow_return = raw_allow_return
        else:
            errors.append(f"节点 {label} 的 allow_return 须为布尔值")
    on_timeout = "wait"
    raw_on_timeout = config.get("on_timeout", _UNDEFINED)
    if raw_on_timeout is not _UNDEFINED:
        if isinstance(raw_on_timeout, str) and raw_on_timeout in HUMAN_CONFIRM_TIMEOUTS:
            on_timeout = raw_on_timeout
        else:
            errors.append(f"节点 {label} 的 on_timeout 取值 {_js_string(raw_on_timeout)} 不被支持")
    # 两者互相矛盾：有退回边违反 allow_return=false，没有退回边违反 on_timeout=return。
    if not allow_return and on_timeout == "return":
        errors.append(f"节点 {label} 的 allow_return=false 与 on_timeout=return 不能同时配置")
    if approver is None:
        return None
    normalized: Dict[str, Any] = {"approver": approver}
    if summary is not None:
        normalized["summary"] = summary
    normalized["allow_return"] = allow_return
    normalized["on_timeout"] = on_timeout
    return normalized


def _read_condition_config(
    config: Dict[str, Any], node_id: str, label: str, errors: List[str], node_refs: List[NodeRef]
) -> Optional[Dict[str, Any]]:
    predicate = _read_required_text(config, "predicate", label, WORKFLOW_CONFIG_TEXT_MAX, errors)
    true_target = _read_node_ref(config, "true_target", label, errors)
    false_target = _read_node_ref(config, "false_target", label, errors)
    # 引用登记与 config 是否整体通过无关：存在性统一在后面核对。
    if true_target is not None:
        node_refs.append((label, "true_target", true_target, node_id))
    if false_target is not None:
        node_refs.append((label, "false_target", false_target, node_id))
    if predicate is None or true_target is None or false_target is None:
        return None
    return {"predicate": predicate, "true_target": true_target, "false_target": false_target}


def _read_artifact_out_config(
    config: Dict[str, Any], node_id: str, label: str, errors: List[str], node_refs: List[NodeRef]
) -> Optional[Dict[str, Any]]:
    title_template = _read_required_text(config, "title_template", label, WORKFLOW_CONFIG_TEXT_MAX, errors)
    path_template = _read_required_text(config, "path_template", label, WORKFLOW_CONFIG_TEXT_MAX, errors)
    if path_template is not None and not _is_safe_path_template(path_template):
        errors.append(f"节点 {label} 的 path_template 只能是相对路径，路径段不得为空、\".\" 或 \"..\"，不得含反斜杠")
    source_node = _read_node_ref(config, "source_node", label, errors)
    if source_node is not None:
        node_refs.append((label, "source_node", source_node, node_id))
    if title_template is None or path_template is None or source_node is None:
        return None
    return {"title_template": title_template, "path_template": path_template, "source_node": source_node}


def _v11_out_edges(raw_edges: List[Any], declared_ids: Dict[str, None], errors: List[str]) -> Dict[str, List[Dict[str, Any]]]:
    seen_edges: set = set()
    # 每个起点的出边按 edgeRank 升序，遍历与规范化都用这个次序。
    out_by_source: Dict[str, List[Dict[str, Any]]] = {}
    for index, raw_edge in enumerate(raw_edges):
        if not _is_record(raw_edge):
            errors.append(f"工作流边[{index}]须为对象")
            continue
        source, target = _read_endpoints(raw_edge)
        if "condition" in raw_edge:
            errors.append(f"边 {source} -> {target} 不支持 condition")
        branch: Optional[str] = None
        raw_branch = raw_edge.get("branch", _UNDEFINED)
        if raw_branch is not _UNDEFINED:
            if isinstance(raw_branch, str) and raw_branch in EDGE_BRANCH_RANK:
                branch = raw_branch
            else:
                errors.append(f"边 {source} -> {target} 的 branch 取值 {_js_string(raw_branch)} 不被支持")
        if source not in declared_ids or target not in declared_ids:
            errors.append(f"边 {source} -> {target} 指向未声明的节点")
            continue
        if source == target:
            errors.append(f"边 {source} -> {target} 不允许自边")
            continue
        key = f"{source}->{target}#{branch or ''}"
        if key in seen_edges:
            errors.append(f"边 {source} -> {target} 重复")
            continue
        seen_edges.add(key)
        out_by_source.setdefault(source, []).append({"source": source, "target": target, "branch": branch})
    for out_edges in out_by_source.values():
        out_edges.sort(key=lambda out_edge: _edge_rank(out_edge["branch"]))
    return out_by_source


def _check_out_edges(source: str, node: Dict[str, Any], out_edges: List[Dict[str, Any]], errors: List[str]) -> None:
    node_type = node["type"]
    if node_type in LINEAR_NODE_TYPES:
        for out_edge in out_edges:
            if out_edge["branch"] is not None:
                errors.append(f"边 {source} -> {out_edge['target']} 不允许带 branch")
        if len(out_edges) > 1:
            errors.append(f"节点 {source} 最多只能有一条出边，实际 {len(out_edges)} 条")
    elif node_type == "condition":
        true_edges = [out_edge for out_edge in out_edges if out_edge["branch"] == "true"]
        false_edges = [out_edge for out_edge in out_edges if out_edge["branch"] == "false"]
        for out_edge in out_edges:
            if out_edge["branch"] not in ("true", "false"):
                errors.append(f"边 {source} -> {out_edge['target']} 的 branch 须为 true 或 false")
        if len(true_edges) != 1 or len(false_edges) != 1:
            errors.append(
                f"节点 {source} 须恰有一条 branch 为 true 的出边和一条 branch 为 false 的出边，"
                f"实际 true {len(true_edges)} 条、false {len(false_edges)} 条"
            )
        if len(true_edges) == 1 and true_edges[0]["target"] != node["config"]["true_target"]:
            errors.append(
                f"节点 {source} 的 branch 为 true 的出边指向 {true_edges[0]['target']}，"
                f"与 true_target {node['config']['true_target']} 不一致"
            )
        if len(false_edges) == 1 and false_edges[0]["target"] != node["config"]["false_target"]:
            errors.append(
                f"节点 {source} 的 branch 为 false 的出边指向 {false_edges[0]['target']}，"
                f"与 false_target {node['config']['false_target']} 不一致"
            )
    else:
        default_count = 0
        return_count = 0
        for out_edge in out_edges:
            if out_edge["branch"] is None:
                default_count += 1
            elif out_edge["branch"] == "return":
                return_count += 1
            else:
                errors.append(f"边 {source} -> {out_edge['target']} 的 branch 须为 return")
        if default_count > 1:
            errors.append(f"节点 {source} 最多只能有一条默认出边，实际 {default_count} 条")
        if return_count > 1:
            errors.append(f"节点 {source} 最多只能有一条退回边，实际 {return_count} 条")
        if not node["config"]["allow_return"] and return_count > 0:
            errors.append(f"节点 {source} 配置了 allow_return=false，不允许退回边")
        if node["config"]["on_timeout"] == "return" and return_count == 0:
            errors.append(f"节点 {source} 配置了 on_timeout=return，必须有一条 branch 为 return 的退回边")


def _reachable_from(start: str, out_by_source: Dict[str, List[Dict[str, Any]]]) -> set:
    # 沿任意边（含 false 与 return 边）能到达的全部节点，含起点自身。
    reachable = {start}
    pending = [start]
    while pending:
        current = pending.pop()
        for out_edge in out_by_source.get(current, []):
            if out_edge["target"] not in reachable:
                reachable.add(out_edge["target"])
                pending.append(out_edge["target"])
    return reachable


def _find_forward_cycles(
    entry: str, declared_ids: Dict[str, None], out_by_source: Dict[str, List[Dict[str, Any]]], errors: List[str]
) -> None:
    # 显式栈加三态标记：0 未访问、1 遍历中、2 已完成。
    state: Dict[str, int] = {node_id: 0 for node_id in declared_ids}
    # 入口先遍历；只能经 false 或 return 边到达的区域里也可能有纯前进边环路，
    # 所以再对每个遍历状态仍为未访问的节点各做一遍同样的遍历。
    for start in [entry, *declared_ids]:
        if state[start] != 0:
            continue
        path: List[str] = []
        frames: List[Tuple[str, bool]] = [(start, False)]
        while frames:
            frame_id, leaving = frames.pop()
            if leaving:
                state[frame_id] = 2
                path.pop()
                continue
            if state[frame_id] != 0:
                continue
            state[frame_id] = 1
            path.append(frame_id)
            frames.append((frame_id, True))
            forward_targets = [
                out_edge["target"]
                for out_edge in out_by_source.get(frame_id, [])
                if out_edge["branch"] is None or out_edge["branch"] == "true"
            ]
            for target in reversed(forward_targets):
                if state[target] == 1:
                    cycle = path[path.index(target):] + [target]
                    errors.append(f"工作流存在只由默认边或 branch 为 true 的边闭合的环路：{' -> '.join(cycle)}")
                elif state[target] == 0:
                    frames.append((target, False))


def _normalize_v11(
    entry: str,
    nodes_by_id: Dict[str, Dict[str, Any]],
    out_by_source: Dict[str, List[Dict[str, Any]]],
) -> Dict[str, Any]:
    # 先序深度优先：从入口出发，出边按 edgeRank 升序依次访问。
    order: List[str] = []
    visited: set = set()
    pending = [entry]
    while pending:
        current = pending.pop()
        if current in visited:
            continue
        visited.add(current)
        order.append(current)
        targets = [out_edge["target"] for out_edge in out_by_source.get(current, [])]
        pending.extend(reversed(targets))
    normalized_edges: List[Dict[str, Any]] = []
    for node_id in order:
        for out_edge in out_by_source.get(node_id, []):
            normalized: Dict[str, Any] = {"source": out_edge["source"], "target": out_edge["target"]}
            if out_edge["branch"] is not None:
                normalized["branch"] = out_edge["branch"]
            normalized_edges.append(normalized)
    return {
        "version": "1.1.0",
        "nodes": [nodes_by_id[node_id] for node_id in order],
        "edges": normalized_edges,
    }


def _validate_v11(input: Dict[str, Any]) -> Dict[str, Any]:
    errors: List[str] = []
    raw_nodes = input.get("nodes")
    if not isinstance(raw_nodes, list):
        return {"ok": False, "errors": ["工作流节点须为数组"]}
    if len(raw_nodes) < 1 or len(raw_nodes) > WORKFLOW_NODE_MAX:
        errors.append(f"工作流节点数量须为 1 至 {WORKFLOW_NODE_MAX} 个，实际 {len(raw_nodes)} 个")

    declared_ids: Dict[str, None] = {}
    nodes_by_id: Dict[str, Dict[str, Any]] = {}
    node_refs: List[NodeRef] = []

    for index, raw_node in enumerate(raw_nodes):
        if not _is_record(raw_node):
            errors.append(f"工作流节点[{index}]须为对象")
            continue
        node_id = _read_node_id(raw_node)
        label = _label(node_id, index)
        id_accepted = False
        if NODE_ID_RE.match(node_id) is None:
            errors.append(f"节点 {label} 的 id 不合法")
        elif node_id in declared_ids:
            errors.append(f"节点 id 重复：{node_id}")
        else:
            declared_ids[node_id] = None
            id_accepted = True

        node_type = raw_node.get("type")
        type_known = isinstance(node_type, str) and node_type in V11_NODE_TYPES
        if not type_known:
            errors.append(f"节点 {label} 的类型 {_js_string(node_type)} 不被支持")
        name = _read_name(raw_node, label, errors)
        # config 的字段含义取决于类型，类型未知时无从校验。
        if not type_known:
            continue
        config = raw_node.get("config")
        if not _is_record(config):
            errors.append(f"节点 {label} 的 config 须为对象")
            continue

        config_start = len(errors)
        config_out: Optional[Dict[str, Any]] = None
        if node_type == "prompt":
            instruction = _read_instruction(config, label, errors)
            if instruction is not None:
                config_out = {"instruction": instruction}
        elif node_type == "role_step":
            config_out = _read_role_step_config(config, node_id, label, errors, node_refs)
        elif node_type == "human_confirm":
            config_out = _read_human_confirm_config(config, label, errors)
        elif node_type == "condition":
            config_out = _read_condition_config(config, node_id, label, errors, node_refs)
        else:
            config_out = _read_artifact_out_config(config, node_id, label, errors, node_refs)

        if config_out is not None and id_accepted and len(errors) == config_start:
            normalized = _node_base(node_id, node_type, name)
            normalized["config"] = config_out
            nodes_by_id[node_id] = normalized

    for label, key, ref, owner in node_refs:
        if ref not in declared_ids:
            errors.append(f"节点 {label} 的 {key} 引用了未声明的节点：{ref}")
        elif ref == owner:
            errors.append(f"节点 {label} 的 {key} 不得引用节点自身：{ref}")

    raw_edges = input["edges"] if "edges" in input else []
    if not isinstance(raw_edges, list):
        return {"ok": False, "errors": errors + ["工作流边须为数组"]}
    out_by_source = _v11_out_edges(raw_edges, declared_ids, errors)

    # 对全部节点执行，没有出边时按空出边列表检查；config 有错误的节点不登记在 nodesById 里。
    for source, node in nodes_by_id.items():
        _check_out_edges(source, node, out_by_source.get(source, []), errors)

    forward_in_degree: Dict[str, int] = {node_id: 0 for node_id in declared_ids}
    for out_edges in out_by_source.values():
        for out_edge in out_edges:
            if out_edge["branch"] is None or out_edge["branch"] == "true":
                forward_in_degree[out_edge["target"]] += 1

    # 判定边可以指回更早的节点，只按前进入度会多出入口候选；真正的入口须能到达全部候选。
    entry_candidates = [node_id for node_id in declared_ids if forward_in_degree[node_id] == 0]
    entries = [
        node_id
        for node_id in entry_candidates
        if all(candidate in _reachable_from(node_id, out_by_source) for candidate in entry_candidates)
    ]
    if len(declared_ids) > 0 and len(entries) != 1:
        errors.append(f"工作流须恰有一个入口节点，实际 {len(entry_candidates)} 个")

    if len(entries) != 1:
        return {"ok": False, "errors": errors}
    entry = entries[0]
    _find_forward_cycles(entry, declared_ids, out_by_source, errors)
    unreachable = [node_id for node_id in declared_ids if node_id not in _reachable_from(entry, out_by_source)]
    if unreachable:
        errors.append(f"工作流有 {len(unreachable)} 个节点从入口不可达：{'、'.join(unreachable)}")
    if errors:
        return {"ok": False, "errors": errors}
    return {"ok": True, "definition": _normalize_v11(entry, nodes_by_id, out_by_source)}


def check_template(value: str, label: str) -> List[str]:
    """Return the problems of a ``{{name}}`` template; an empty list means it is valid."""
    messages: List[str] = []
    for name in PLACEHOLDER_RE.findall(value):
        if name not in TEMPLATE_NAMES:
            messages.append(f"{label} 含白名单之外的占位符：{{{{{name}}}}}")
    leftover = PLACEHOLDER_RE.sub("", value)
    if "{{" in leftover or "}}" in leftover:
        messages.append(f"{label} 有未闭合的占位符")
    return messages


def expand_template(value: str, values: Dict[str, str]) -> str:
    """Expand ``{{name}}`` placeholders; the caller must have run :func:`check_template` first."""
    return PLACEHOLDER_RE.sub(lambda match: values[match.group(1)], value)


def check_team_flow(definition: Dict[str, Any], members: List[Any]) -> List[Tuple[str, str]]:
    """Python-only second layer: return ``(code, message)`` pairs; an empty list means the flow passes."""
    problems: List[Tuple[str, str]] = []
    nodes: List[Dict[str, Any]] = definition.get("nodes", [])
    nodes_by_id = {node["id"]: node for node in nodes}

    for node in nodes:
        if node["type"] != "condition":
            continue
        node_id = node["id"]
        try:
            predicate = parse_predicate(node["config"]["predicate"])
        except PredicateSyntaxError:
            problems.append((
                "invalid_flow_predicate",
                f"节点 {node_id} 的 predicate 不符合文法，应形如 <引用> <操作符> <字面量>，"
                "操作符只能是 contains、not_contains、==、!=、non_empty",
            ))
            continue
        if predicate.ref == "last.output":
            continue
        referenced_id = predicate.ref[: -len(".output")]
        if nodes_by_id.get(referenced_id, {}).get("type") not in OUTPUT_NODE_TYPES:
            problems.append((
                "invalid_flow_predicate",
                f"节点 {node_id} 的 predicate 引用了非 prompt 或 role_step 节点的输出：{referenced_id}",
            ))

    for node in nodes:
        if node["type"] != "artifact_out":
            continue
        for key in ("title_template", "path_template"):
            for message in check_template(node["config"][key], key):
                problems.append(("invalid_flow_template", message))

    for node in nodes:
        if node["type"] != "role_step":
            continue
        agent_id = node["config"]["agent_id"]
        if not any(member.member_id == agent_id and member.member_kind == "agent" for member in members):
            problems.append((
                "flow_agent_member_not_found",
                f"节点 {node['id']} 的 agent_id 引用了团队里不存在的数字专家成员：{agent_id}",
            ))
    return problems

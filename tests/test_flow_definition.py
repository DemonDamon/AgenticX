#!/usr/bin/env python3
"""Tests for the Python port of the workflow definition validator.

Covers FR-1 (accept / reject parity with ``workflow-definition.ts``) and FR-2
(predicate grammar, templates, team-level checks) of the flow runner plan.

Author: Damon Li
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, List, Optional, Tuple

import pytest

from agenticx.flow.definition import (
    WORKFLOW_INSTRUCTION_MAX,
    WORKFLOW_NODE_MAX,
    check_team_flow,
    check_template,
    expand_template,
    validate_workflow_definition,
)
from agenticx.flow.predicate import (
    Predicate,
    PredicateReferenceError,
    PredicateSyntaxError,
    evaluate_predicate,
    parse_predicate,
)

REPO_ROOT = Path(__file__).resolve().parents[1]
CONFIG_PACKAGE_DIR = REPO_ROOT / "enterprise" / "packages" / "config"
LINEAR_NODE_TYPES = ("prompt", "role_step", "artifact_out")
CONDITION_EDGE_COUNT_ERROR = "节点 c 须恰有一条 branch 为 true 的出边和一条 branch 为 false 的出边"
RETURN_EDGE_REQUIRED_ERROR = "节点 g 配置了 on_timeout=return，必须有一条 branch 为 return 的退回边"
CONTRADICTORY_ERROR = "节点 g 的 allow_return=false 与 on_timeout=return 不能同时配置"
PATH_TEMPLATE_ERROR = '节点 save 的 path_template 只能是相对路径，路径段不得为空、"." 或 ".."，不得含反斜杠'
CYCLE_ERROR = "工作流存在只由默认边或 branch 为 true 的边闭合的环路"

# ---- 构造函数（与 nat-05 的 v11 测试文件一致） ----


def prompt(node_id: str, instruction: str = "做点事", name: Optional[str] = None) -> Dict[str, Any]:
    node: Dict[str, Any] = {"id": node_id, "type": "prompt", "config": {"instruction": instruction}}
    if name is not None:
        node["name"] = name
    return node


def role_step(node_id: str, config: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    merged: Dict[str, Any] = {"agent_id": "reviewer", "instruction": "审一遍"}
    merged.update(config or {})
    return {"id": node_id, "type": "role_step", "config": merged}


def human_confirm(node_id: str, config: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    merged: Dict[str, Any] = {"approver": "mentor"}
    merged.update(config or {})
    return {"id": node_id, "type": "human_confirm", "config": merged}


def condition(
    node_id: str, true_target: str, false_target: str, predicate: str = "ok"
) -> Dict[str, Any]:
    return {
        "id": node_id,
        "type": "condition",
        "config": {
            "predicate": predicate,
            "true_target": true_target,
            "false_target": false_target,
        },
    }


def artifact_out(node_id: str, source_node: str) -> Dict[str, Any]:
    return {
        "id": node_id,
        "type": "artifact_out",
        "config": {"title_template": "报告", "path_template": "reports/out.md", "source_node": source_node},
    }


def edge(source: str, target: str, branch: Optional[str] = None) -> Dict[str, Any]:
    result: Dict[str, Any] = {"source": source, "target": target}
    if branch is not None:
        result["branch"] = branch
    return result


def v11(nodes: List[Any], edges: Optional[List[Any]] = None) -> Dict[str, Any]:
    return {"version": "1.1.0", "nodes": nodes, "edges": edges if edges is not None else []}


def errors_of(case_input: Any) -> str:
    result = validate_workflow_definition(case_input)
    assert result["ok"] is False
    return ";".join(result["errors"])


def chain(count: int) -> Dict[str, Any]:
    nodes = [prompt(f"step_{i}") for i in range(count)]
    edges = [edge(nodes[i]["id"], nodes[i + 1]["id"]) for i in range(count - 1)]
    return v11(nodes, edges)


def report_flow_nodes() -> List[Dict[str, Any]]:
    return [
        prompt("collect"),
        condition("check", "write", "collect"),
        role_step("write"),
        human_confirm("gate"),
        artifact_out("save", "write"),
    ]


def report_flow_edges() -> List[Dict[str, Any]]:
    return [
        edge("collect", "check"),
        edge("check", "write", "true"),
        edge("check", "collect", "false"),
        edge("write", "gate"),
        edge("gate", "save"),
        edge("gate", "write", "return"),
    ]


# ---- 各 AC 的输入表：(输入, 期望包含的文案)；文案为 None 表示期望通过 ----

AC_1_1_INPUT = {
    "version": "1.1.0",
    "nodes": [
        artifact_out("save", "write"),
        human_confirm("gate", {"summary": " 请确认 "}),
        role_step("write", {"instruction": " 撰写 ", "input_refs": ["collect"], "output_contract": "markdown"}),
        condition("check", "write", "collect"),
        prompt("collect", " 收集资料 ", name="收集"),
    ],
    "edges": list(reversed(report_flow_edges())),
}

AC_1_2_INPUTS = [
    v11(report_flow_nodes(), report_flow_edges()),
    v11(list(reversed(report_flow_nodes())), list(reversed(report_flow_edges()))),
]

AC_1_3_LINEAR_CHAIN = v11(
    [prompt("a"), role_step("b"), artifact_out("c", "b")], [edge("b", "c"), edge("a", "b")]
)

AC_1_3_REJECTED_VERSIONS = ["2.0.0", "1.1", "1.0", "1.1.0 ", 1, None]

AC_1_4_CASES: List[Tuple[Any, Optional[str]]] = [
    (v11([]), "工作流节点数量须为 1 至 20 个，实际 0 个"),
    (chain(WORKFLOW_NODE_MAX + 1), "实际 21 个"),
    (chain(WORKFLOW_NODE_MAX), None),
    *[(v11([prompt(bad_id)]), f"节点 {bad_id or '#0'} 的 id 不合法") for bad_id in ["Collect", "1abc", "", "a b", "-abc"]],
    (v11([human_confirm("a"), human_confirm("a")]), "节点 id 重复：a"),
    ({"version": "1.1.0", "nodes": "x"}, "工作流节点须为数组"),
    *[(v11([{"id": "a", "type": node_type, "config": {}}]), f"节点 a 的类型 {node_type} 不被支持") for node_type in ["tool", "agent", "human_approval", "approve"]],
]

AC_1_5_CASES: List[Tuple[Any, Optional[str]]] = [
    (v11([{"id": "a", "type": "prompt"}]), "节点 a 的 config 须为对象"),
    (v11([{"id": "a", "type": "prompt", "config": {}}]), "节点 a 的指令须为字符串"),
    (v11([prompt("a", "   ")]), "节点 a 的指令长度须为 1 至 4000 字，实际 0 字"),
    (v11([prompt("a", "x" * WORKFLOW_INSTRUCTION_MAX)]), None),
    (v11([{"id": "a", "type": "role_step", "config": {"instruction": "审一遍"}}]), "节点 a 的 agent_id 须为字符串"),
    (v11([role_step("a", {"agent_id": "  "})]), "节点 a 的 agent_id 长度须为 1 至 64 字，实际 0 字"),
    (v11([role_step("a", {"instruction": "x" * (WORKFLOW_INSTRUCTION_MAX + 1)})]), "节点 a 的指令长度须为 1 至 4000 字，实际 4001 字"),
    (v11([role_step("a", {"input_refs": "b"})]), "节点 a 的 input_refs 须为数组"),
    (v11([role_step("a", {"input_refs": ["Ghost"]})]), "节点 a 的 input_refs[0] 须为合法的节点 id"),
    (v11([prompt("b"), role_step("a", {"input_refs": ["b", "b"]})]), "节点 a 的 input_refs 重复引用：b"),
    (v11([role_step("a", {"output_contract": " "})]), "节点 a 的 output_contract 长度须为 1 至 2000 字，实际 0 字"),
    (v11([{**prompt("a"), "name": 42}]), "节点 a 的名称须为不超过 64 字的字符串"),
    (v11([{**prompt("a"), "name": "n" * 65}]), "节点 a 的名称须为不超过 64 字的字符串"),
]

AC_1_6_CASES: List[Tuple[Any, Optional[str]]] = [
    (v11([human_confirm("gate", {"approver": None})]), "节点 gate 的 approver 须为字符串"),
    (v11([human_confirm("gate", {"approver": ""})]), "节点 gate 的 approver 长度须为 1 至 64 字，实际 0 字"),
    (v11([human_confirm("gate", {"allow_return": "true"})]), "节点 gate 的 allow_return 须为布尔值"),
    (v11([human_confirm("gate", {"on_timeout": "approve"})]), "节点 gate 的 on_timeout 取值 approve 不被支持"),
    (v11([human_confirm("gate", {"summary": "s" * 2001})]), "节点 gate 的 summary 长度须为 1 至 2000 字，实际 2001 字"),
    (v11([human_confirm("gate")]), None),
    (v11([human_confirm("gate", {"allow_return": False, "on_timeout": "fail"})]), None),
]

def artifact_with(config: Dict[str, Any]) -> Dict[str, Any]:
    return {"id": "save", "type": "artifact_out", "config": config}


AC_1_7_CASES: List[Tuple[Any, Optional[str]]] = [
    (v11([{"id": "c", "type": "condition", "config": {"true_target": "y", "false_target": "z"}}]), "节点 c 的 predicate 须为字符串"),
    (v11([condition("c", "Y", "z")]), "节点 c 的 true_target 须为合法的节点 id"),
    (v11([artifact_with({"path_template": "out.md", "source_node": "write"})]), "节点 save 的 title_template 须为字符串"),
    (v11([artifact_with({"title_template": "报告", "source_node": "write"})]), "节点 save 的 path_template 须为字符串"),
    *[
        (
            v11([artifact_with({"title_template": "报告", "path_template": path, "source_node": "write"})]),
            PATH_TEMPLATE_ERROR,
        )
        for path in ["/abs/out.md", "reports//out.md", "reports/./out.md", "reports/../out.md", "reports\\out.md", "."]
    ],
]

AC_1_8_BASE = [prompt("a"), prompt("b")]

AC_1_8_CASES: List[Tuple[Any, Optional[str]]] = [
    ({"version": "1.1.0", "nodes": AC_1_8_BASE, "edges": "x"}, "工作流边须为数组"),
    (v11(AC_1_8_BASE, [None]), "工作流边[0]须为对象"),
    (v11(AC_1_8_BASE, [{"source": "a", "target": "b", "condition": "result_equals"}]), "边 a -> b 不支持 condition"),
    (v11(AC_1_8_BASE, [{"source": "a", "target": "b", "branch": "maybe"}]), "边 a -> b 的 branch 取值 maybe 不被支持"),
    (v11(AC_1_8_BASE, [edge("a", "ghost")]), "边 a -> ghost 指向未声明的节点"),
    (v11(AC_1_8_BASE, [edge("a", "a")]), "边 a -> a 不允许自边"),
    (v11(AC_1_8_BASE, [edge("a", "b"), edge("a", "b")]), "边 a -> b 重复"),
    (v11([prompt("s"), human_confirm("g"), prompt("a")], [edge("s", "g"), edge("g", "a"), edge("g", "a", "return")]), None),
]

AC_1_8_V10_BRANCH_INPUTS = [
    {"version": "1.0.0", "nodes": [prompt("a"), prompt("b")], "edges": [{"source": "a", "target": "b", "branch": branch}]}
    for branch in ["true", "false", "return"]
]

AC_1_9_LINEAR_SOURCES = [prompt("a"), role_step("a"), artifact_out("a", "b")]

AC_1_9_CASES: List[Tuple[Any, Optional[str]]] = [
    *[
        (v11([source, prompt("b"), prompt("c")], [edge("a", "b"), edge("a", "c")]), "节点 a 最多只能有一条出边，实际 2 条")
        for source in AC_1_9_LINEAR_SOURCES
    ],
    *[
        (v11([source, human_confirm("b")], [edge("a", "b", branch)]), "边 a -> b 不允许带 branch")
        for source in AC_1_9_LINEAR_SOURCES
        for branch in ["true", "false", "return"]
    ],
    (v11([condition("c", "x", "y"), prompt("x"), prompt("y")], [edge("c", "x", "true")]), f"{CONDITION_EDGE_COUNT_ERROR}，实际 true 1 条、false 0 条"),
    (v11([condition("c", "x", "y"), prompt("x"), prompt("y")], [edge("c", "x")]), "边 c -> x 的 branch 须为 true 或 false"),
    (v11([condition("c", "x", "y"), prompt("x"), prompt("y")], [edge("c", "y", "return")]), "边 c -> y 的 branch 须为 true 或 false"),
    (v11([condition("c", "y", "x"), prompt("x"), prompt("y")], [edge("c", "x", "true"), edge("c", "x", "false")]), "节点 c 的 branch 为 true 的出边指向 x，与 true_target y 不一致"),
    (v11([condition("c", "y", "x"), prompt("x"), prompt("y")], [edge("c", "y", "true"), edge("c", "y", "false")]), "节点 c 的 branch 为 false 的出边指向 y，与 false_target x 不一致"),
    (v11([human_confirm("g"), prompt("b"), prompt("c")], [edge("g", "b"), edge("g", "c")]), "节点 g 最多只能有一条默认出边，实际 2 条"),
    (v11([human_confirm("g"), prompt("b"), prompt("c")], [edge("g", "b", "return"), edge("g", "c", "return")]), "节点 g 最多只能有一条退回边，实际 2 条"),
    (v11([human_confirm("g"), prompt("b")], [edge("g", "b", "true")]), "边 g -> b 的 branch 须为 return"),
    (v11([human_confirm("g", {"allow_return": False}), prompt("b")], [edge("g", "b", "return")]), "节点 g 配置了 allow_return=false，不允许退回边"),
    (v11([human_confirm("g", {"on_timeout": "return"}), prompt("b")], [edge("g", "b")]), RETURN_EDGE_REQUIRED_ERROR),
    (v11([human_confirm("g")]), None),
    (v11([human_confirm("g"), prompt("b")], [edge("g", "b", "return")]), None),
]

AC_1_10_CASES: List[Tuple[Any, str]] = [
    (v11([role_step("r", {"input_refs": ["ghost"]})]), "节点 r 的 input_refs 引用了未声明的节点：ghost"),
    (v11([artifact_out("s", "ghost")]), "节点 s 的 source_node 引用了未声明的节点：ghost"),
    (v11([condition("c", "ghost", "z")]), "节点 c 的 true_target 引用了未声明的节点：ghost"),
    (v11([role_step("r", {"input_refs": ["r"]})]), "节点 r 的 input_refs 不得引用节点自身：r"),
    (v11([artifact_out("s", "s")]), "节点 s 的 source_node 不得引用节点自身：s"),
    (v11([condition("c", "y", "c")]), "节点 c 的 false_target 不得引用节点自身：c"),
]

AC_1_11_CASES: List[Tuple[Any, Optional[str]]] = [
    (v11([prompt("a"), prompt("b")]), "工作流须恰有一个入口节点，实际 2 个"),
    (v11([prompt("a"), prompt("b"), prompt("c")], [edge("a", "b")]), "工作流须恰有一个入口节点，实际 2 个"),
    (v11([human_confirm("g"), human_confirm("h")], [edge("g", "h", "return"), edge("h", "g", "return")]), "工作流须恰有一个入口节点，实际 2 个"),
    (v11([prompt("a"), prompt("x"), prompt("y")], [edge("x", "y"), edge("y", "x")]), "工作流有 2 个节点从入口不可达：x、y"),
    (v11([prompt("a"), human_confirm("g")], [edge("a", "g"), edge("g", "a", "return")]), None),
    (v11([prompt("a"), condition("c", "b", "a"), prompt("b")], [edge("a", "c"), edge("c", "b", "true"), edge("c", "a", "false")]), None),
    (
        v11(
            [condition("q", "b", "c"), prompt("b"), prompt("c"), prompt("t")],
            [edge("q", "b", "true"), edge("q", "c", "false"), edge("b", "t"), edge("c", "t")],
        ),
        None,
    ),
    (v11([prompt("draft"), human_confirm("gate"), prompt("fix")], [edge("draft", "gate"), edge("gate", "fix", "return"), edge("fix", "gate")]), None),
    (v11([prompt("a"), prompt("b"), prompt("c")], [edge("a", "b"), edge("b", "c"), edge("c", "b")]), f"{CYCLE_ERROR}：b -> c -> b"),
    (v11([prompt("s"), prompt("a"), human_confirm("g")], [edge("s", "a"), edge("a", "g"), edge("g", "a")]), f"{CYCLE_ERROR}：a -> g -> a"),
    (v11([prompt("a"), prompt("b")], [edge("a", "b"), edge("b", "a")]), "工作流须恰有一个入口节点，实际 0 个"),
    (v11(report_flow_nodes(), report_flow_edges()), None),
]

AC_1_13_CASES: List[Tuple[Any, str]] = [
    (
        v11(
            [prompt("a"), condition("c", "end", "x"), prompt("end"), prompt("x"), prompt("y")],
            [edge("a", "c"), edge("c", "end", "true"), edge("c", "x", "false"), edge("x", "y"), edge("y", "x")],
        ),
        f"{CYCLE_ERROR}：x -> y -> x",
    ),
    (
        v11(
            [prompt("a"), human_confirm("g"), prompt("t"), prompt("x"), prompt("y")],
            [edge("a", "g"), edge("g", "t"), edge("g", "x", "return"), edge("x", "y"), edge("y", "x")],
        ),
        f"{CYCLE_ERROR}：x -> y -> x",
    ),
    (v11([human_confirm("h"), prompt("p"), condition("c", "h", "p")], [edge("h", "p"), edge("p", "c")]), f"{CONDITION_EDGE_COUNT_ERROR}，实际 true 0 条、false 0 条"),
    (v11([human_confirm("g", {"on_timeout": "return"})]), RETURN_EDGE_REQUIRED_ERROR),
    (v11([human_confirm("g", {"allow_return": False, "on_timeout": "return"})]), CONTRADICTORY_ERROR),
    (v11([human_confirm("g", {"allow_return": False, "on_timeout": "return"}), prompt("b")], [edge("g", "b", "return")]), CONTRADICTORY_ERROR),
]

# 两份实现语义最容易走样的边界：正则末尾换行、undefined 与 null、UTF-16 长度。
PARITY_EDGE_CASES: List[Any] = [
    v11([prompt("a\n")]),
    v11([prompt("a" * 64)]),
    v11([prompt("a" * 65)]),
    v11([{**prompt("a"), "name": None}]),
    v11([human_confirm("g", {"on_timeout": None})]),
    v11([prompt("a"), prompt("b")], [{"source": "a", "target": "b", "branch": None}]),
    {"version": "1.1.0", "nodes": [prompt("a")], "edges": None},
    {"version": "1.1.0", "nodes": [prompt("a")]},
    {"version": "1.1.0", "nodes": [prompt("a")], "edges": [{"source": "a", "target": "a", "condition": None}]},
    v11([{"id": "a", "type": 42, "config": {}}]),
    v11([{"id": "a", "type": None, "config": {}}]),
    v11([{"id": "a", "type": ["prompt"], "config": {}}]),
    v11([prompt("a", "  " + "x" * WORKFLOW_INSTRUCTION_MAX + "  ")]),
    v11([prompt("a", "\U0001F600" * 2000)]),
    v11([prompt("a", "\U0001F600" * 2001)]),
    v11([prompt("a"), human_confirm("g")], [edge("a", "g"), edge("g", "b")]),
    v11([condition("c", "x", "x"), prompt("x")], [edge("c", "x", "true"), edge("c", "x", "false")]),
    v11([prompt("a"), human_confirm("g"), prompt("b")], [edge("a", "g"), edge("g", "b"), edge("g", "b", "return")]),
    {"version": "1.0.0", "nodes": [prompt("collect", "  收集资料  "), prompt("summarize", "总结资料")], "edges": [{"source": "collect", "target": "summarize"}]},
    {"version": "1.0.0", "nodes": [prompt("a")], "edges": [{"source": "a", "target": "a", "branch": None}]},
]

PARITY_INPUTS: List[Any] = [
    AC_1_1_INPUT,
    *AC_1_2_INPUTS,
    AC_1_3_LINEAR_CHAIN,
    *[{**AC_1_1_INPUT, "version": version} for version in AC_1_3_REJECTED_VERSIONS],
    {key: value for key, value in AC_1_1_INPUT.items() if key != "version"},
    [],
    "x",
    *[case_input for case_input, _ in AC_1_4_CASES],
    *[case_input for case_input, _ in AC_1_5_CASES],
    *[case_input for case_input, _ in AC_1_6_CASES],
    *[case_input for case_input, _ in AC_1_7_CASES],
    *[case_input for case_input, _ in AC_1_8_CASES],
    *AC_1_8_V10_BRANCH_INPUTS,
    *[case_input for case_input, _ in AC_1_9_CASES],
    *[case_input for case_input, _ in AC_1_10_CASES],
    *[case_input for case_input, _ in AC_1_11_CASES],
    *[case_input for case_input, _ in AC_1_13_CASES],
    *PARITY_EDGE_CASES,
]


# ---- FR-1 ----


def test_accepts_v11_graph_and_normalizes_defaults_and_order() -> None:
    result = validate_workflow_definition(AC_1_1_INPUT)
    assert result == {
        "ok": True,
        "definition": {
            "version": "1.1.0",
            "nodes": [
                {"id": "collect", "type": "prompt", "name": "收集", "config": {"instruction": "收集资料"}},
                {"id": "check", "type": "condition", "config": {"predicate": "ok", "true_target": "write", "false_target": "collect"}},
                {"id": "write", "type": "role_step", "config": {"agent_id": "reviewer", "instruction": "撰写", "input_refs": ["collect"], "output_contract": "markdown"}},
                {"id": "gate", "type": "human_confirm", "config": {"approver": "mentor", "summary": "请确认", "allow_return": True, "on_timeout": "wait"}},
                {"id": "save", "type": "artifact_out", "config": {"title_template": "报告", "path_template": "reports/out.md", "source_node": "write"}},
            ],
            "edges": [
                {"source": "collect", "target": "check"},
                {"source": "check", "target": "write", "branch": "true"},
                {"source": "check", "target": "collect", "branch": "false"},
                {"source": "write", "target": "gate"},
                {"source": "gate", "target": "save"},
                {"source": "gate", "target": "write", "branch": "return"},
            ],
        },
    }


def test_normalizes_order_deterministically() -> None:
    first = validate_workflow_definition(AC_1_2_INPUTS[0])
    second = validate_workflow_definition(AC_1_2_INPUTS[1])
    assert first["ok"] is True
    assert second["ok"] is True
    assert first == second
    assert json.dumps(first, ensure_ascii=False) == json.dumps(second, ensure_ascii=False)
    assert [node["id"] for node in first["definition"]["nodes"]] == ["collect", "check", "write", "gate", "save"]
    assert first["definition"]["edges"] == [
        {"source": "collect", "target": "check"},
        {"source": "check", "target": "write", "branch": "true"},
        {"source": "check", "target": "collect", "branch": "false"},
        {"source": "write", "target": "gate"},
        {"source": "gate", "target": "save"},
        {"source": "gate", "target": "write", "branch": "return"},
    ]

    linear = validate_workflow_definition(AC_1_3_LINEAR_CHAIN)
    assert linear["ok"] is True
    assert [node["id"] for node in linear["definition"]["nodes"]] == ["a", "b", "c"]
    assert linear["definition"]["edges"] == [{"source": "a", "target": "b"}, {"source": "b", "target": "c"}]


def test_rejects_versions_other_than_1_0_0_and_1_1_0() -> None:
    for version in AC_1_3_REJECTED_VERSIONS:
        assert "工作流定义版本不合法" in errors_of({**AC_1_1_INPUT, "version": version}), version
    without_version = {key: value for key, value in AC_1_1_INPUT.items() if key != "version"}
    assert "工作流定义版本不合法" in errors_of(without_version)
    assert validate_workflow_definition([]) == {"ok": False, "errors": ["工作流定义须为对象"]}
    assert validate_workflow_definition("x") == {"ok": False, "errors": ["工作流定义须为对象"]}


def test_rejects_wrong_node_counts_malformed_ids_and_types() -> None:
    for case_input, expected in AC_1_4_CASES:
        if expected is None:
            assert validate_workflow_definition(case_input)["ok"] is True
        else:
            assert expected in errors_of(case_input), expected


def test_validates_prompt_and_role_step_config() -> None:
    for case_input, expected in AC_1_5_CASES:
        if expected is None:
            assert validate_workflow_definition(case_input)["ok"] is True
        else:
            assert expected in errors_of(case_input), expected


def test_validates_human_confirm_config_and_fills_defaults() -> None:
    for case_input, expected in AC_1_6_CASES:
        if expected is None:
            assert validate_workflow_definition(case_input)["ok"] is True
        else:
            assert expected in errors_of(case_input), expected
    defaulted = validate_workflow_definition(v11([human_confirm("gate")]))
    assert defaulted["definition"]["nodes"][0]["config"] == {"approver": "mentor", "allow_return": True, "on_timeout": "wait"}
    explicit = validate_workflow_definition(v11([human_confirm("gate", {"allow_return": False, "on_timeout": "fail"})]))
    assert explicit["definition"]["nodes"][0]["config"] == {"approver": "mentor", "allow_return": False, "on_timeout": "fail"}


def test_validates_condition_and_artifact_out_config() -> None:
    for case_input, expected in AC_1_7_CASES:
        assert expected is not None
        assert expected in errors_of(case_input), expected


def test_rejects_malformed_edges() -> None:
    for case_input, expected in AC_1_8_CASES:
        if expected is None:
            assert validate_workflow_definition(case_input)["ok"] is True
        else:
            assert expected in errors_of(case_input), expected
    for case_input in AC_1_8_V10_BRANCH_INPUTS:
        assert validate_workflow_definition(case_input) == {"ok": False, "errors": ["边 a -> b 不支持 branch"]}


def test_validates_out_edges_by_node_type() -> None:
    assert [node["type"] for node in AC_1_9_LINEAR_SOURCES] == list(LINEAR_NODE_TYPES)
    for case_input, expected in AC_1_9_CASES:
        if expected is None:
            assert validate_workflow_definition(case_input)["ok"] is True
        else:
            assert expected in errors_of(case_input), expected


def test_requires_references_to_declared_nodes() -> None:
    for case_input, expected in AC_1_10_CASES:
        assert expected in errors_of(case_input), expected


def test_requires_one_entry_reachability_and_no_forward_cycle() -> None:
    for case_input, expected in AC_1_11_CASES:
        if expected is None:
            assert validate_workflow_definition(case_input)["ok"] is True
        else:
            assert expected in errors_of(case_input), expected
    diamond = validate_workflow_definition(AC_1_11_CASES[6][0])
    assert [node["id"] for node in diamond["definition"]["nodes"]] == ["q", "b", "t", "c"]


def test_rejects_cases_closed_by_nat05_review() -> None:
    for case_input, expected in AC_1_13_CASES:
        assert expected in errors_of(case_input), expected
    contradictory = errors_of(AC_1_13_CASES[4][0])
    assert "必须有一条 branch 为 return 的退回边" not in contradictory
    contradictory_with_return_edge = errors_of(AC_1_13_CASES[5][0])
    assert "不允许退回边" not in contradictory_with_return_edge


def test_parity_with_typescript_validator_when_node_available(tmp_path: Path) -> None:
    if shutil.which("node") is None:
        pytest.skip("node is not installed")
    assert len(PARITY_INPUTS) >= 60
    payload = tmp_path / "parity-inputs.json"
    payload.write_text(json.dumps(PARITY_INPUTS, ensure_ascii=False), encoding="utf-8")
    script = (
        'import { readFileSync } from "node:fs";\n'
        'import { validateWorkflowDefinition } from "./src/workflow-definition.ts";\n'
        "const cases = JSON.parse(readFileSync(process.argv[1], 'utf8'));\n"
        "console.log(JSON.stringify(cases.map((item) => validateWorkflowDefinition(item).ok)));\n"
    )
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", script, str(payload)],
        cwd=CONFIG_PACKAGE_DIR,
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    typescript_ok = json.loads(proc.stdout.strip().splitlines()[-1])
    python_ok = [validate_workflow_definition(item)["ok"] for item in PARITY_INPUTS]
    assert len(typescript_ok) == len(PARITY_INPUTS)
    assert typescript_ok == python_ok, [
        (index, item, typescript_ok[index], python_ok[index])
        for index, item in enumerate(PARITY_INPUTS)
        if typescript_ok[index] != python_ok[index]
    ]


# ---- FR-2 ----


def test_parse_predicate_accepts_grammar_and_rejects_other_forms() -> None:
    accepted = [
        ("last.output contains \"x\"", ("last.output", "contains", "x")),
        ("last.output not_contains \"x\"", ("last.output", "not_contains", "x")),
        ("last.output == \"x\"", ("last.output", "==", "x")),
        ("last.output != \"x\"", ("last.output", "!=", "x")),
        ("last.output non_empty", ("last.output", "non_empty", "")),
        ("a.output contains \"x\"", ("a.output", "contains", "x")),
        ("a-b_1.output non_empty", ("a-b_1.output", "non_empty", "")),
        ("  last.output  contains  \"x\"  ", ("last.output", "contains", "x")),
    ]
    for text, expected in accepted:
        parsed = parse_predicate(text)
        assert (parsed.ref, parsed.operator, parsed.literal) == expected, text
        assert isinstance(parsed, Predicate)
    rejected = [
        'last.output includes "x"',
        "last.output contains x",
        "last.output contains 'x'",
        "last.output contains",
        '"x" contains last.output',
        'last.output contains "a"b"',
        'last.output contains "a\nb"',
        'last.output == "x" and 1',
        'last.outputs contains "x"',
        'Ghost.output contains "x"',
        'A.output contains "x"',
        'last.output\tcontains "x"',
        'last.output non_empty "x"',
        "",
    ]
    for text in rejected:
        with pytest.raises(PredicateSyntaxError):
            parse_predicate(text)
        assert PredicateSyntaxError("x").code == "invalid_flow_predicate"


def test_evaluate_predicate_operators() -> None:
    def resolve_ref(ref: str) -> str:
        assert ref == "last.output"
        return "draft ready v1"

    def check(text: str) -> bool:
        return evaluate_predicate(parse_predicate(text), resolve_ref)

    assert check('last.output contains "ready"') is True
    assert check('last.output contains "Ready"') is False
    assert check('last.output not_contains "ready"') is False
    assert check('last.output == "draft ready v1"') is True
    assert check('last.output == "draft ready v1 "') is False
    assert check('last.output != "x"') is True
    assert check("last.output non_empty") is True
    assert evaluate_predicate(parse_predicate("last.output non_empty"), lambda ref: "   ") is False

    def unresolved(ref: str) -> str:
        raise PredicateReferenceError(f"predicate 引用的输出不存在：{ref}")

    with pytest.raises(PredicateReferenceError):
        evaluate_predicate(parse_predicate('last.output contains "x"'), unresolved)
    assert PredicateReferenceError("x").code == "flow_predicate_reference_unresolved"


def test_template_placeholders_whitelist() -> None:
    assert check_template("报告 {{date}}", "title_template") == []
    assert check_template("reports/{{run_id}}/{{flow_id}}.md", "path_template") == []
    assert check_template("reports/{{title}}.md", "path_template") == ["path_template 含白名单之外的占位符：{{title}}"]
    assert check_template("reports/{{run_id.md", "path_template") == ["path_template 有未闭合的占位符"]
    assert check_template("a}}b", "title_template") == ["title_template 有未闭合的占位符"]
    assert expand_template("{{run_id}}-{{date}}.md", {"run_id": "r1", "date": "2026-12-18"}) == "r1-2026-12-18.md"


def test_check_team_flow_reports_predicate_template_and_member_problems() -> None:
    def team_flow(
        check_predicate: str = "collect.output non_empty", agent_id: str = "m-1", path_template: str = "reports/out.md"
    ) -> Dict[str, Any]:
        nodes = report_flow_nodes()
        nodes[1]["config"]["predicate"] = check_predicate
        nodes[2]["config"]["agent_id"] = agent_id
        nodes[4]["config"]["path_template"] = path_template
        return validate_workflow_definition(v11(nodes, report_flow_edges()))["definition"]

    agent_member = SimpleNamespace(member_id="m-1", member_kind="agent")
    human_member = SimpleNamespace(member_id="m-2", member_kind="human")

    problems = check_team_flow(
        team_flow(check_predicate="ok", agent_id="reviewer", path_template="reports/{{title}}.md"),
        [agent_member, human_member],
    )
    assert problems == [
        (
            "invalid_flow_predicate",
            "节点 check 的 predicate 不符合文法，应形如 <引用> <操作符> <字面量>，操作符只能是 contains、not_contains、==、!=、non_empty",
        ),
        ("invalid_flow_template", "path_template 含白名单之外的占位符：{{title}}"),
        ("flow_agent_member_not_found", "节点 write 的 agent_id 引用了团队里不存在的数字专家成员：reviewer"),
    ]

    assert check_team_flow(team_flow(path_template="reports/{{title}}.md"), [agent_member]) == [
        ("invalid_flow_template", "path_template 含白名单之外的占位符：{{title}}")
    ]
    assert check_team_flow(team_flow(path_template="reports/{{run_id.md"), [agent_member]) == [
        ("invalid_flow_template", "path_template 有未闭合的占位符")
    ]
    assert check_team_flow(team_flow(agent_id="m-2"), [human_member]) == [
        ("flow_agent_member_not_found", "节点 write 的 agent_id 引用了团队里不存在的数字专家成员：m-2")
    ]
    assert check_team_flow(team_flow(check_predicate="save.output contains \"x\""), [agent_member]) == [
        ("invalid_flow_predicate", "节点 check 的 predicate 引用了非 prompt 或 role_step 节点的输出：save")
    ]
    assert check_team_flow(team_flow(check_predicate="last.output contains \"x\""), [agent_member]) == []
    assert check_team_flow(team_flow(check_predicate="write.output contains \"x\""), [agent_member]) == []
    assert check_team_flow(team_flow(), [agent_member]) == []

"""Seq4 guard：多步执行任务的 todo 规划触发指引必须留在提示与工具描述中。

背景（ED 序号4 实测）：无提示多步任务下模型曾跳过 todo_write 直接执行，
规划链条对用户不可见（投标细项1）。修复为双保险：
1) meta 系统提示的「先判类型」决策规则；
2) todo_write 工具描述的 FIRST 指引。
本测试只守文案存在性；行为证据来自真栈复测（2026-12-18）。
"""
from __future__ import annotations

from agenticx.cli.agent_tools import STUDIO_TOOLS


def _resident_text() -> str:
    # build_meta_system_prompt 需要 session 等入参较重；直接读模块源码常量段更稳。
    import pathlib

    src = pathlib.Path(
        "agenticx/runtime/prompts/meta_agent.py"
    ).read_text(encoding="utf-8")
    return src


def test_meta_prompt_has_type_first_planning_rule():
    src = _resident_text()
    assert "先判任务类型再决定是否规划" in src
    assert "第一动作先 `todo_write` 建计划" in src
    # 纯文字任务仍禁止（反向门槛不能丢）
    assert "仅单轮文字回答" in src and "禁止" in src


def test_meta_prompt_has_structured_citation_rule():
    # ED 序号11 结构化引用：连接器数据引用须带标题/rev/群名时间，缺失不臆造。
    src = _resident_text()
    assert "结构化标注来源" in src
    assert "禁止臆造标题/版本/时间" in src


def test_todo_write_description_carries_first_action_guidance():
    entry = next(
        t for t in STUDIO_TOOLS
        if isinstance(t, dict)
        and isinstance(t.get("function"), dict)
        and t["function"].get("name") == "todo_write"
    )
    desc = entry["function"]["description"]
    assert "FIRST" in desc
    assert "multi-step" in desc.lower()

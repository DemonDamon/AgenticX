#!/usr/bin/env python3
"""Tests for the pure member-card overlay helper.

Covers prompt replacement, tool filtering and fallback, and unchanged
inputs for empty or non-dict cards.

Author: Damon Li
"""

from __future__ import annotations

from agenticx.runtime.group_router import apply_member_card_overlay


def _tool(name: str) -> dict:
    return {"type": "function", "function": {"name": name}}


def test_prompt_replaced_when_card_prompt_non_empty() -> None:
    prompt, tools = apply_member_card_overlay(
        base_prompt="base prompt",
        tools=[_tool("a")],
        card={"prompt": "project prompt"},
    )
    assert prompt == "project prompt"
    assert tools == [_tool("a")]


def test_prompt_kept_when_card_prompt_empty_or_non_string() -> None:
    for card_prompt in ("", "   ", 7, None):
        prompt, _tools = apply_member_card_overlay(
            base_prompt="base prompt",
            tools=[_tool("a")],
            card={"prompt": card_prompt},
        )
        assert prompt == "base prompt"


def test_tools_filtered_by_name_keeping_unnamed_entries() -> None:
    unnamed = {"type": "function", "function": {}}
    str_tool = "bash_exec"
    no_function = {"type": "function"}
    tools = [_tool("a"), _tool("b"), unnamed, str_tool, no_function]
    _prompt, filtered = apply_member_card_overlay(
        base_prompt="base",
        tools=tools,
        card={"tools": ["b", "bash_exec"]},
    )
    assert filtered == [_tool("b"), unnamed, "bash_exec", no_function]


def test_tools_fall_back_to_original_when_filter_result_empty() -> None:
    tools = [_tool("a"), _tool("b")]
    _prompt, effective = apply_member_card_overlay(
        base_prompt="base",
        tools=tools,
        card={"tools": ["missing_tool"]},
    )
    assert effective == tools


def test_empty_or_missing_card_tools_keep_original_list() -> None:
    tools = [_tool("a")]
    for card in ({}, {"tools": []}, {"tools": "a"}, {"tools": [1, None]}):
        _prompt, effective = apply_member_card_overlay(
            base_prompt="base", tools=tools, card=card
        )
        assert effective == tools


def test_non_dict_and_empty_cards_return_inputs_unchanged() -> None:
    tools = [_tool("a"), "str_tool"]
    for card in (None, "card", 7, [], {}):
        prompt, effective = apply_member_card_overlay(
            base_prompt="base prompt", tools=tools, card=card
        )
        assert prompt == "base prompt"
        assert effective == tools
        assert effective is tools

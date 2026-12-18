#!/usr/bin/env python3
"""Child spawn routing must inherit the parent's working model.

Author: Damon Li
"""

from types import SimpleNamespace

import pytest

from agenticx.runtime.meta_tools import _resolve_model_for_category


class _Cfg:
    providers = {
        "minimax": {"enabled": True, "api_key": "k1", "model": "MiniMax-M4"},
        "deepseek": {
            "enabled": True,
            "api_key": "k2",
            "model": "deepseek-v4-flash",
        },
    }


def _patch_config(monkeypatch, active_provider="minimax"):
    monkeypatch.setattr(
        "agenticx.runtime.meta_tools.ConfigManager.load", lambda: _Cfg())
    monkeypatch.setattr(
        "agenticx.runtime.meta_tools.ConfigManager.get_value",
        lambda key: active_provider if key == "active_provider" else None,
    )


def test_resolve_prefers_parent_session_model_over_category_hint(monkeypatch):
    _patch_config(monkeypatch)
    session = SimpleNamespace(
        provider_name="minimax", model_name="MiniMax-M4")
    selected = _resolve_model_for_category(category="deep", session=session)
    assert selected == {"provider": "minimax", "model": "MiniMax-M4"}


def test_resolve_prefers_active_provider_when_session_empty(monkeypatch):
    _patch_config(monkeypatch)
    session = SimpleNamespace(provider_name="", model_name="")
    selected = _resolve_model_for_category(category="deep", session=session)
    assert selected == {"provider": "minimax", "model": "MiniMax-M4"}


def test_resolve_falls_back_to_hint_when_no_inheritable_model(monkeypatch):
    _patch_config(monkeypatch, active_provider="")
    session = SimpleNamespace(provider_name="", model_name="")
    selected = _resolve_model_for_category(category="deep", session=session)
    assert selected == {
        "provider": "deepseek", "model": "deepseek-v4-flash"}

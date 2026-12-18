"""Harbor Bench 适配器包（ED-130）。

`AgenticXAgent` 惰性导出：Harbor 以 `agenticx.harbor_adapter:AgenticXAgent`
加载时触发模块级 `__getattr__`；`_common`/`runner` 的单测无需 harbor 依赖。
执行路径是 Studio serve（`agx serve` 会话），不是旧 ACP 执行器（见 ED-130 §2）。
"""
from __future__ import annotations

from typing import Any

__all__ = ["AgenticXAgent"]


def __getattr__(name: str) -> Any:
    if name == "AgenticXAgent":
        from .agent import AgenticXAgent

        return AgenticXAgent
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")

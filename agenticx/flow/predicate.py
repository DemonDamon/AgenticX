"""Deterministic grammar and evaluation for ``condition.predicate``.

A predicate is either ``<ref> <operator> <literal>`` or ``<ref> non_empty``.
``<ref>`` is ``last.output`` or ``<node id>.output``; the operator is one of
``contains``, ``not_contains``, ``==``, ``!=``; a literal is a double-quoted
string without escapes. Evaluation never calls a model.

Author: Damon Li
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Callable

# not_contains 必须排在 contains 之前，否则 not_contains 会被拆成别的记号。
PREDICATE_RE = re.compile(
    r'(?P<ref>last\.output|[a-z][a-z0-9_-]{0,63}\.output)'
    r'(?: +(?P<op>not_contains|contains|==|!=) +(?P<literal>"[^"\n]*")'
    r'| +(?P<unary>non_empty))'
)
ALLOWED_OPERATORS = ("contains", "not_contains", "==", "!=", "non_empty")


class PredicateSyntaxError(ValueError):
    code = "invalid_flow_predicate"


class PredicateReferenceError(ValueError):
    code = "flow_predicate_reference_unresolved"


@dataclass(frozen=True)
class Predicate:
    """``literal`` is the unquoted text; it is empty for ``non_empty``."""

    ref: str
    operator: str
    literal: str


def parse_predicate(predicate: str) -> Predicate:
    """Parse a predicate; raise :class:`PredicateSyntaxError` when it is not in the grammar."""
    match = PREDICATE_RE.fullmatch(predicate.strip())
    if match is None:
        raise PredicateSyntaxError("predicate 不符合文法，应形如 <引用> <操作符> <字面量>")
    if match.group("unary"):
        return Predicate(ref=match.group("ref"), operator="non_empty", literal="")
    return Predicate(
        ref=match.group("ref"),
        operator=match.group("op"),
        literal=match.group("literal")[1:-1],
    )


def evaluate_predicate(predicate: Predicate, resolve_ref: Callable[[str], str]) -> bool:
    """Evaluate a parsed predicate.

    ``resolve_ref`` returns the latest text output of the referenced node and
    raises :class:`PredicateReferenceError` when there is none.
    """
    value = resolve_ref(predicate.ref)
    operator = predicate.operator
    if operator == "contains":
        return predicate.literal in value
    if operator == "not_contains":
        return predicate.literal not in value
    if operator == "==":
        return value == predicate.literal
    if operator == "!=":
        return value != predicate.literal
    return value.strip() != ""

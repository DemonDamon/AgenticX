#!/usr/bin/env python3
"""Restricted interpreter for SandboxEnvironment.

In-process exec() does not confine Python. An allowlisted module is still a
live object, and attribute traversal can reach the host interpreter. This
module parses a small statement subset and evaluates it without exec or eval.
User code never receives a module, class, or function object.

Author: Damon Li
"""

from __future__ import annotations

import ast
import datetime
import json
import math
import operator
import random
import re
import string
import types
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple


class SandboxRejected(ValueError):
    """Raised when code is outside the restricted interpreter policy."""


class _BreakSignal(Exception):
    """Internal loop control. Not a user-visible error."""


class _ContinueSignal(Exception):
    """Internal loop control. Not a user-visible error."""


class _Missing:
    """Sentinel for omitted min/max default."""


_MISSING = _Missing()

_MAX_STEPS = 100_000
_MAX_DEPTH = 100
_MAX_SOURCE = 200_000
_MAX_COLLECTION = 100_000
_MAX_STR = 1_000_000
_MAX_EXPONENT = 10_000
_MAX_SHIFT = 10_000
_MAX_INT_BITS = 100_000

_FORBIDDEN_NAMES = frozenset({
    "__builtins__",
    "__import__",
    "exec",
    "eval",
    "open",
    "globals",
    "locals",
    "getattr",
    "setattr",
    "delattr",
    "compile",
    "input",
    "breakpoint",
    "help",
    "vars",
    "dir",
    "memoryview",
    "classmethod",
    "staticmethod",
    "super",
    "object",
    "type",
    "raw_input",
    "reload",
    "exit",
    "quit",
})

_DENIED_CALL_MODULES = frozenset({
    "os",
    "posix",
    "nt",
    "subprocess",
    "sys",
    "builtins",
    "shutil",
    "pathlib",
    "socket",
    "importlib",
    "ctypes",
    "pickle",
    "marshal",
    "pty",
    "signal",
    "multiprocessing",
    "threading",
})

_BINOPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow,
    ast.LShift: operator.lshift,
    ast.RShift: operator.rshift,
    ast.BitOr: operator.or_,
    ast.BitXor: operator.xor,
    ast.BitAnd: operator.and_,
    ast.MatMult: operator.matmul,
}

_UNARY = {
    ast.UAdd: operator.pos,
    ast.USub: operator.neg,
    ast.Not: operator.not_,
    ast.Invert: operator.invert,
}

_CMPS = {
    ast.Eq: operator.eq,
    ast.NotEq: operator.ne,
    ast.Lt: operator.lt,
    ast.LtE: operator.le,
    ast.Gt: operator.gt,
    ast.GtE: operator.ge,
    ast.Is: operator.is_,
    ast.IsNot: operator.is_not,
    ast.In: lambda left, right: left in right,
    ast.NotIn: lambda left, right: left not in right,
}

_ALLOWED_NODES = frozenset({
    ast.Module,
    ast.Expr,
    ast.Assign,
    ast.AugAssign,
    ast.If,
    ast.For,
    ast.While,
    ast.Break,
    ast.Continue,
    ast.Pass,
    ast.Import,
    ast.ImportFrom,
    ast.alias,
    ast.BoolOp,
    ast.BinOp,
    ast.UnaryOp,
    ast.Compare,
    ast.IfExp,
    ast.Constant,
    ast.Name,
    ast.Attribute,
    ast.Call,
    ast.keyword,
    ast.List,
    ast.Tuple,
    ast.Dict,
    ast.Set,
    ast.Subscript,
    ast.Slice,
    ast.Load,
    ast.Store,
    ast.JoinedStr,
    ast.FormattedValue,
    ast.Add,
    ast.Sub,
    ast.Mult,
    ast.MatMult,
    ast.Div,
    ast.Mod,
    ast.Pow,
    ast.LShift,
    ast.RShift,
    ast.BitOr,
    ast.BitXor,
    ast.BitAnd,
    ast.FloorDiv,
    ast.And,
    ast.Or,
    ast.Invert,
    ast.Not,
    ast.UAdd,
    ast.USub,
    ast.Eq,
    ast.NotEq,
    ast.Lt,
    ast.LtE,
    ast.Gt,
    ast.GtE,
    ast.Is,
    ast.IsNot,
    ast.In,
    ast.NotIn,
})

_SAFE_METHODS = {
    str: frozenset({
        "upper", "lower", "strip", "lstrip", "rstrip", "split", "rsplit",
        "join", "replace", "startswith", "endswith", "find", "rfind", "count",
        "isdigit", "isalpha", "isalnum", "isspace", "title", "capitalize",
        "partition",
    }),
    list: frozenset({
        "append", "extend", "pop", "insert", "sort", "reverse", "count",
        "index", "copy", "clear", "remove",
    }),
    dict: frozenset({
        "get", "keys", "items", "values", "update", "pop", "setdefault",
        "copy", "clear",
    }),
    set: frozenset({
        "add", "remove", "discard", "union", "intersection", "difference",
        "copy", "clear",
    }),
    tuple: frozenset({"count", "index"}),
    datetime.datetime: frozenset({
        "isoformat", "date", "time", "timestamp", "strftime",
    }),
    datetime.date: frozenset({"isoformat", "strftime"}),
    datetime.timedelta: frozenset({"total_seconds"}),
    re.Pattern: frozenset({
        "search", "match", "fullmatch", "findall", "finditer", "sub", "subn",
        "split",
    }),
    re.Match: frozenset({
        "group", "groups", "groupdict", "start", "end", "span",
    }),
}

_SAFE_DATA_ATTRS = {
    datetime.datetime: frozenset({
        "year", "month", "day", "hour", "minute", "second", "microsecond",
    }),
    datetime.date: frozenset({"year", "month", "day"}),
    datetime.time: frozenset({"hour", "minute", "second", "microsecond"}),
    datetime.timedelta: frozenset({"days", "seconds", "microseconds"}),
}

_MATERIALIZE_METHODS = frozenset({
    (dict, "keys"),
    (dict, "items"),
    (dict, "values"),
    (re.Pattern, "finditer"),
})


class _CallHandle:
    """Callable visible to the interpreter, not to user attribute access."""

    __slots__ = ("fn", "container")

    def __init__(self, fn: Callable[..., Any], container: Any = None):
        self.fn = fn
        self.container = container


class _Namespace:
    """Allowlisted module surface. Attribute lookup stays inside exports."""

    __slots__ = ("exports", "call")

    def __init__(
        self,
        exports: Dict[str, Any],
        call: Optional[_CallHandle] = None,
    ):
        self.exports = exports
        self.call = call


def _reject(message: str) -> None:
    raise SandboxRejected(f"Sandbox rejected: {message}")


def _check_int_size(value: Any) -> None:
    if isinstance(value, int) and not isinstance(value, bool):
        if value.bit_length() > _MAX_INT_BITS:
            _reject("integer is too large")


def _check_seq_size(value: Any) -> None:
    if isinstance(value, (str, bytes)) and len(value) > _MAX_STR:
        _reject("result is too large")
    if isinstance(value, (list, tuple, set, dict)) and len(value) > _MAX_COLLECTION:
        _reject("collection is too large")


def _guard_iterable(obj: Any) -> Any:
    if isinstance(obj, (_CallHandle, _Namespace)):
        _reject("cannot iterate a function or module")
    if isinstance(obj, range):
        if len(obj) > _MAX_COLLECTION:
            _reject("range is too large")
        return obj
    if isinstance(obj, (list, tuple, set, dict)):
        if len(obj) > _MAX_COLLECTION:
            _reject("collection is too large")
        return obj
    if isinstance(obj, (str, bytes)):
        if len(obj) > _MAX_STR:
            _reject("result is too large")
        return obj
    _reject(f"cannot iterate {type(obj).__name__}")
    return obj


def _assert_data(value: Any, depth: int = 0) -> None:
    if depth > 32:
        _reject("result is too deep")
    if isinstance(value, (_CallHandle, _Namespace, types.ModuleType, type)):
        _reject("cannot return a function or module")
    if isinstance(value, re.Pattern):
        return
    if callable(value):
        _reject("cannot return a function or module")
    if isinstance(value, (list, tuple)):
        _check_seq_size(value)
        for item in value:
            _assert_data(item, depth + 1)
        return
    if isinstance(value, dict):
        _check_seq_size(value)
        for key, item in value.items():
            _assert_data(key, depth + 1)
            _assert_data(item, depth + 1)
        return
    if isinstance(value, set):
        _check_seq_size(value)
        for item in value:
            _assert_data(item, depth + 1)
        return
    if value is None or isinstance(
        value,
        (
            bool,
            int,
            float,
            complex,
            str,
            bytes,
            range,
            datetime.datetime,
            datetime.date,
            datetime.time,
            datetime.timedelta,
            datetime.timezone,
            re.Match,
        ),
    ):
        _check_int_size(value)
        _check_seq_size(value)
        return
    _reject(f"value of type {type(value).__name__} is not allowed")


def _materialize(value: Any) -> List[Any]:
    items = list(value)
    if len(items) > _MAX_COLLECTION:
        _reject("result is too large")
    return items


def _safe_int(value: Any = 0, base: Optional[int] = None) -> int:
    if isinstance(value, str) and len(value.strip()) > 10_000:
        _reject("integer literal is too large")
    if base is None:
        return int(value)
    return int(value, base)


def _safe_float(value: Any = 0.0) -> float:
    if isinstance(value, str) and len(value) > 10_000:
        _reject("float literal is too large")
    return float(value)


def _safe_bool(value: Any = False) -> bool:
    return bool(value)


def _safe_str(value: Any = "") -> str:
    text = str(value)
    if len(text) > _MAX_STR:
        _reject("result is too large")
    return text


def _safe_list(*args: Any) -> list:
    if not args:
        return []
    if len(args) != 1:
        _reject("list takes at most one argument")
    _guard_iterable(args[0])
    return list(args[0])


def _safe_tuple(*args: Any) -> tuple:
    if not args:
        return ()
    if len(args) != 1:
        _reject("tuple takes at most one argument")
    _guard_iterable(args[0])
    return tuple(args[0])


def _safe_set(*args: Any) -> set:
    if not args:
        return set()
    if len(args) != 1:
        _reject("set takes at most one argument")
    _guard_iterable(args[0])
    return set(args[0])


def _safe_dict(*args: Any, **kwargs: Any) -> dict:
    if len(args) > 1:
        _reject("dict takes at most one argument")
    if args:
        _guard_iterable(args[0])
    return dict(*args, **kwargs)


def _safe_sum(iterable: Any, start: Any = 0) -> Any:
    _guard_iterable(iterable)
    return sum(iterable, start)


def _safe_enumerate(iterable: Any, start: int = 0) -> List[Tuple[int, Any]]:
    _guard_iterable(iterable)
    return list(enumerate(iterable, start))


def _safe_zip(*iterables: Any) -> List[tuple]:
    for iterable in iterables:
        _guard_iterable(iterable)
    return list(zip(*iterables))


def _safe_reversed(iterable: Any) -> list:
    _guard_iterable(iterable)
    return list(reversed(iterable))


def _safe_map(function: Any, *iterables: Any) -> list:
    if not isinstance(function, _CallHandle):
        _reject("map requires an allowed function")
    if not iterables:
        _reject("map requires an iterable")
    for iterable in iterables:
        _guard_iterable(iterable)
    results = []
    for items in zip(*iterables):
        results.append(function.fn(*items))
        if len(results) > _MAX_COLLECTION:
            _reject("result is too large")
    return results


def _safe_filter(function: Any, iterable: Any) -> list:
    _guard_iterable(iterable)
    results = []
    for item in iterable:
        if function is None:
            keep = bool(item)
        elif isinstance(function, _CallHandle):
            keep = bool(function.fn(item))
        else:
            _reject("filter requires an allowed function")
            keep = False
        if keep:
            results.append(item)
            if len(results) > _MAX_COLLECTION:
                _reject("result is too large")
    return results


def _safe_minmax(fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
    key = kwargs.pop("key", None)
    default = kwargs.pop("default", _MISSING)
    if kwargs:
        _reject("unsupported keyword")
    guarded = []
    for arg in args:
        if isinstance(arg, (list, tuple, set, dict, range, str, bytes)):
            _guard_iterable(arg)
        guarded.append(arg)
    call_kwargs: Dict[str, Any] = {}
    if key is not None:
        if not isinstance(key, _CallHandle):
            _reject("key must be an allowed function")
        call_kwargs["key"] = key.fn
    if default is not _MISSING:
        call_kwargs["default"] = default
    return fn(*guarded, **call_kwargs)


def _safe_min(*args: Any, **kwargs: Any) -> Any:
    return _safe_minmax(min, *args, **kwargs)


def _safe_max(*args: Any, **kwargs: Any) -> Any:
    return _safe_minmax(max, *args, **kwargs)


def _safe_sorted(*args: Any, **kwargs: Any) -> list:
    if len(args) != 1:
        _reject("sorted takes one sequence")
    _guard_iterable(args[0])
    key = kwargs.pop("key", None)
    reverse = kwargs.pop("reverse", False)
    if kwargs:
        _reject("unsupported keyword")
    if key is None:
        return sorted(args[0], reverse=bool(reverse))
    if not isinstance(key, _CallHandle):
        _reject("key must be an allowed function")
    return sorted(args[0], key=key.fn, reverse=bool(reverse))


def _safe_print(*args: Any, **kwargs: Any) -> None:
    allowed = {"sep", "end"}
    if set(kwargs) - allowed:
        _reject("unsupported keyword")
    text = kwargs.get("sep", " ").join(str(arg) for arg in args)
    if len(text) > _MAX_STR:
        _reject("result is too large")
    print(*args, **kwargs)


def _re_finditer(pattern: Any, text: Any, flags: int = 0) -> List[Any]:
    return _materialize(re.finditer(pattern, text, flags))


def _random_namespace(rng: random.Random) -> _Namespace:
    names = (
        "random", "randint", "randrange", "choice", "choices",
        "uniform", "seed", "shuffle", "sample", "gauss",
    )
    return _Namespace({
        name: _CallHandle(getattr(rng, name)) for name in names
    })


def _math_namespace() -> _Namespace:
    exports: Dict[str, Any] = {}
    for name in dir(math):
        if name.startswith("_"):
            continue
        obj = getattr(math, name)
        if isinstance(obj, (int, float, complex)) and not isinstance(obj, bool):
            exports[name] = obj
        elif callable(obj) and not isinstance(obj, type):
            exports[name] = _CallHandle(obj)
    return _Namespace(exports)


def _string_namespace() -> _Namespace:
    names = (
        "ascii_letters", "ascii_lowercase", "ascii_uppercase", "digits",
        "hexdigits", "octdigits", "punctuation", "printable", "whitespace",
    )
    exports: Dict[str, Any] = {name: getattr(string, name) for name in names}
    exports["capwords"] = _CallHandle(string.capwords)
    return _Namespace(exports)


def _datetime_namespace() -> _Namespace:
    dt = datetime.datetime
    day = datetime.date
    clock = datetime.time
    delta = datetime.timedelta
    zone = datetime.timezone
    return _Namespace({
        "datetime": _Namespace(
            {
                "now": _CallHandle(dt.now),
                "fromtimestamp": _CallHandle(dt.fromtimestamp),
                "fromisoformat": _CallHandle(dt.fromisoformat),
                "strptime": _CallHandle(dt.strptime),
            },
            call=_CallHandle(dt),
        ),
        "date": _Namespace(
            {
                "today": _CallHandle(day.today),
                "fromisoformat": _CallHandle(day.fromisoformat),
                "fromtimestamp": _CallHandle(day.fromtimestamp),
            },
            call=_CallHandle(day),
        ),
        "time": _Namespace(
            {"fromisoformat": _CallHandle(clock.fromisoformat)},
            call=_CallHandle(clock),
        ),
        "timedelta": _Namespace({}, call=_CallHandle(delta)),
        "timezone": _Namespace(
            {"utc": datetime.timezone.utc},
            call=_CallHandle(zone),
        ),
    })


def _re_namespace() -> _Namespace:
    exports: Dict[str, Any] = {
        "search": _CallHandle(re.search),
        "match": _CallHandle(re.match),
        "fullmatch": _CallHandle(re.fullmatch),
        "findall": _CallHandle(re.findall),
        "finditer": _CallHandle(_re_finditer),
        "sub": _CallHandle(re.sub),
        "subn": _CallHandle(re.subn),
        "split": _CallHandle(re.split),
        "compile": _CallHandle(re.compile),
        "escape": _CallHandle(re.escape),
    }
    for name in (
        "IGNORECASE", "MULTILINE", "DOTALL", "VERBOSE", "ASCII",
        "I", "M", "S", "X", "A",
    ):
        exports[name] = getattr(re, name)
    return _Namespace(exports)


def _json_namespace() -> _Namespace:
    return _Namespace({
        "loads": _CallHandle(json.loads),
        "dumps": _CallHandle(json.dumps),
    })


def _static_modules() -> Dict[str, _Namespace]:
    return {
        "math": _math_namespace(),
        "json": _json_namespace(),
        "datetime": _datetime_namespace(),
        "random": _random_namespace(random.Random(0)),
        "string": _string_namespace(),
        "re": _re_namespace(),
    }


_STATIC_MODULES = _static_modules()


def _collect_attr_names() -> frozenset:
    names = set()

    def walk(obj: Any) -> None:
        if isinstance(obj, _Namespace):
            for key, value in obj.exports.items():
                names.add(key)
                walk(value)

    for module in _STATIC_MODULES.values():
        walk(module)
    for mapping in (_SAFE_METHODS, _SAFE_DATA_ATTRS):
        for attrs in mapping.values():
            names.update(attrs)
    return frozenset(names)


_ALLOWED_ATTRS = _collect_attr_names()


def _select_modules(
    allowed_modules: Optional[Sequence[str]],
    modules: Mapping[str, _Namespace],
) -> Dict[str, _Namespace]:
    """Keep only safe modules. Names such as os are ignored, not imported."""
    if allowed_modules is None:
        return dict(modules)
    return {
        name: modules[name]
        for name in allowed_modules
        if name in modules
    }


def _runtime_modules(allowed_modules: Optional[Sequence[str]]) -> Dict[str, _Namespace]:
    selected = _select_modules(allowed_modules, _STATIC_MODULES)
    if "random" in selected:
        selected["random"] = _random_namespace(random.Random())
    return selected


def _bind_name(name: str) -> None:
    if name.startswith("__") or name in _FORBIDDEN_NAMES:
        _reject(f"name {name!r} is not allowed")


class _PolicyWalker(ast.NodeVisitor):
    """Side-effect free syntax and import policy. Execution is separate."""

    def __init__(self, allowed_modules: Optional[Sequence[str]]):
        self.modules = _select_modules(allowed_modules, _STATIC_MODULES)

    def generic_visit(self, node: ast.AST) -> None:
        if type(node) not in _ALLOWED_NODES:
            _reject(f"syntax {type(node).__name__} is not allowed")
        super().generic_visit(node)

    def visit_Import(self, node: ast.Import) -> None:
        self.generic_visit(node)
        for alias in node.names:
            if "." in alias.name or alias.name not in self.modules:
                _reject(f"import of {alias.name!r} is not allowed")
            _bind_name(alias.asname or alias.name)

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        self.generic_visit(node)
        if node.level or node.module not in self.modules:
            _reject("import is not allowed")
        exports = self.modules[node.module].exports
        for alias in node.names:
            if alias.name == "*" or alias.name not in exports:
                _reject(f"import of {alias.name!r} is not allowed")
            _bind_name(alias.asname or alias.name)

    def visit_Attribute(self, node: ast.Attribute) -> None:
        if isinstance(node.ctx, ast.Store):
            _reject("attribute assignment is not allowed")
        if node.attr.startswith("_") or node.attr not in _ALLOWED_ATTRS:
            _reject(f"attribute {node.attr!r} is not allowed")
        self.generic_visit(node)

    def visit_Name(self, node: ast.Name) -> None:
        if node.id.startswith("__") or node.id in _FORBIDDEN_NAMES:
            _reject(f"name {node.id!r} is not allowed")
        self.generic_visit(node)

    def visit_Constant(self, node: ast.Constant) -> None:
        if node.value is Ellipsis:
            _reject("constant is not allowed")
        self.generic_visit(node)


class _Evaluator:
    """Evaluate an already accepted AST without exec or eval."""

    def __init__(
        self,
        allowed_modules: Optional[Sequence[str]],
        extra_globals: Optional[Mapping[str, Any]],
        max_steps: int,
    ):
        self.modules = _runtime_modules(allowed_modules)
        self.builtins = _builtin_handles()
        self.env: Dict[str, Any] = {}
        self.max_steps = max_steps
        self.steps = 0
        self.depth = 0
        if extra_globals:
            for key, value in extra_globals.items():
                _bind_name(key)
                self.env[key] = _coerce_global(value)

    def run(self, tree: ast.Module) -> None:
        try:
            self._block(tree.body)
        except _BreakSignal:
            _reject("break outside loop")
        except _ContinueSignal:
            _reject("continue outside loop")

    def _tick(self) -> None:
        self.steps += 1
        if self.steps > self.max_steps:
            _reject("execution step limit exceeded")

    def _block(self, statements: Sequence[ast.stmt]) -> None:
        for statement in statements:
            self._stmt(statement)

    def _stmt(self, node: ast.stmt) -> None:
        self._tick()
        if isinstance(node, ast.Pass):
            return
        if isinstance(node, ast.Break):
            raise _BreakSignal()
        if isinstance(node, ast.Continue):
            raise _ContinueSignal()
        if isinstance(node, ast.Expr):
            self._expr(node.value)
            return
        if isinstance(node, ast.Assign):
            value = self._expr(node.value)
            for target in node.targets:
                self._assign(target, value)
            return
        if isinstance(node, ast.AugAssign):
            self._aug_assign(node)
            return
        if isinstance(node, ast.If):
            if self._expr(node.test):
                self._block(node.body)
            else:
                self._block(node.orelse)
            return
        if isinstance(node, ast.While):
            self._while(node)
            return
        if isinstance(node, ast.For):
            self._for(node)
            return
        if isinstance(node, ast.Import):
            self._import(node)
            return
        if isinstance(node, ast.ImportFrom):
            self._import_from(node)
            return
        _reject(f"syntax {type(node).__name__} is not allowed")

    def _while(self, node: ast.While) -> None:
        broken = False
        while self._expr(node.test):
            try:
                self._block(node.body)
            except _ContinueSignal:
                continue
            except _BreakSignal:
                broken = True
                break
        if not broken:
            self._block(node.orelse)

    def _for(self, node: ast.For) -> None:
        iterable = self._expr(node.iter)
        _guard_iterable(iterable)
        broken = False
        for item in iterable:
            self._tick()
            self._assign(node.target, item)
            try:
                self._block(node.body)
            except _ContinueSignal:
                continue
            except _BreakSignal:
                broken = True
                break
        if not broken:
            self._block(node.orelse)

    def _import(self, node: ast.Import) -> None:
        for alias in node.names:
            if "." in alias.name or alias.name not in self.modules:
                _reject(f"import of {alias.name!r} is not allowed")
            bind = alias.asname or alias.name
            _bind_name(bind)
            self.env[bind] = self.modules[alias.name]

    def _import_from(self, node: ast.ImportFrom) -> None:
        if node.level or node.module not in self.modules:
            _reject("import is not allowed")
        exports = self.modules[node.module].exports
        for alias in node.names:
            if alias.name == "*" or alias.name not in exports:
                _reject(f"import of {alias.name!r} is not allowed")
            bind = alias.asname or alias.name
            _bind_name(bind)
            self.env[bind] = exports[alias.name]

    def _assign(self, target: ast.AST, value: Any) -> None:
        if isinstance(target, ast.Name):
            self._store_name(target.id, value)
            return
        if isinstance(target, ast.Subscript):
            container = self._expr(target.value)
            self._reject_handles(container)
            key = self._key(target.slice)
            self._store_item(container, key, value)
            return
        if isinstance(target, (ast.Tuple, ast.List)):
            seq = list(_guard_iterable(value))
            if len(target.elts) != len(seq):
                raise ValueError(
                    f"expected {len(target.elts)} values, got {len(seq)}"
                )
            for elt, item in zip(target.elts, seq):
                self._assign(elt, item)
            return
        _reject(f"assignment target {type(target).__name__} is not allowed")

    def _aug_assign(self, node: ast.AugAssign) -> None:
        if isinstance(node.target, ast.Name):
            current = self._load_name(node.target.id)
            updated = self._apply_binop(node.op, current, self._expr(node.value))
            self._store_name(node.target.id, updated)
            return
        if isinstance(node.target, ast.Subscript):
            container = self._expr(node.target.value)
            self._reject_handles(container)
            key = self._key(node.target.slice)
            updated = self._apply_binop(node.op, container[key], self._expr(node.value))
            self._store_item(container, key, updated)
            return
        _reject("assignment target is not allowed")

    def _store_name(self, name: str, value: Any) -> None:
        _bind_name(name)
        self.env[name] = value

    def _store_item(self, container: Any, key: Any, value: Any) -> None:
        self._reject_handles(value)
        container[key] = value
        _check_seq_size(container)

    def _expr(self, node: ast.AST) -> Any:
        self._tick()
        self.depth += 1
        if self.depth > _MAX_DEPTH:
            _reject("expression is too deep")
        try:
            return self._eval_expr(node)
        finally:
            self.depth -= 1

    def _eval_expr(self, node: ast.AST) -> Any:
        if isinstance(node, ast.Constant):
            return self._constant(node)
        if isinstance(node, ast.Name):
            return self._load_name(node.id)
        if isinstance(node, ast.Attribute):
            return self._lookup_attr(self._expr(node.value), node.attr)
        if isinstance(node, ast.Call):
            return self._call(node)
        if isinstance(node, ast.BinOp):
            return self._apply_binop(node.op, self._expr(node.left), self._expr(node.right))
        if isinstance(node, ast.UnaryOp):
            fn = _UNARY.get(type(node.op))
            if fn is None:
                _reject("operator is not allowed")
            operand = self._expr(node.operand)
            self._reject_handles(operand)
            return fn(operand)
        if isinstance(node, ast.BoolOp):
            return self._boolop(node)
        if isinstance(node, ast.Compare):
            return self._compare(node)
        if isinstance(node, ast.IfExp):
            if self._expr(node.test):
                return self._expr(node.body)
            return self._expr(node.orelse)
        if isinstance(node, ast.List):
            return [self._as_element(self._expr(elt)) for elt in node.elts]
        if isinstance(node, ast.Tuple):
            return tuple(self._as_element(self._expr(elt)) for elt in node.elts)
        if isinstance(node, ast.Set):
            return {self._as_element(self._expr(elt)) for elt in node.elts}
        if isinstance(node, ast.Dict):
            result = {}
            for key, value in zip(node.keys, node.values):
                if key is None:
                    _reject("dict unpacking is not allowed")
                result[self._as_element(self._expr(key))] = self._as_element(
                    self._expr(value)
                )
            return result
        if isinstance(node, ast.Subscript):
            container = self._expr(node.value)
            self._reject_handles(container)
            return container[self._key(node.slice)]
        if isinstance(node, ast.JoinedStr):
            return self._joined(node)
        _reject(f"syntax {type(node).__name__} is not allowed")
        return None

    def _constant(self, node: ast.Constant) -> Any:
        value = node.value
        if isinstance(value, (int, float, complex, str, bytes, bool, type(None))):
            _check_int_size(value)
            _check_seq_size(value)
            return value
        _reject("constant is not allowed")
        return None

    def _load_name(self, name: str) -> Any:
        _bind_name(name)
        if name in self.env:
            return self.env[name]
        if name in self.builtins:
            return self.builtins[name]
        raise NameError(name)

    def _lookup_attr(self, value: Any, name: str) -> Any:
        if not isinstance(name, str) or name.startswith("_") or name not in _ALLOWED_ATTRS:
            _reject(f"attribute {name!r} is not allowed")
        if isinstance(value, _Namespace):
            if name not in value.exports:
                _reject(f"attribute {name!r} is not allowed")
            return value.exports[name]
        methods = _SAFE_METHODS.get(type(value))
        if methods and name in methods:
            method = getattr(value, name)
            if (type(value), name) in _MATERIALIZE_METHODS:
                return _CallHandle(lambda *args, **kwargs: _materialize(method(*args, **kwargs)))
            container = value if isinstance(value, (list, dict, set)) else None
            return _CallHandle(method, container=container)
        data_attrs = _SAFE_DATA_ATTRS.get(type(value))
        if data_attrs and name in data_attrs:
            return getattr(value, name)
        _reject(f"attribute {name!r} is not allowed")
        return None

    def _call(self, node: ast.Call) -> Any:
        func = self._expr(node.func)
        args = []
        for arg in node.args:
            if isinstance(arg, ast.Starred):
                _reject("*args unpacking is not allowed")
            args.append(self._expr(arg))
        kwargs = {}
        for keyword in node.keywords:
            if keyword.arg is None:
                _reject("**kwargs unpacking is not allowed")
            kwargs[keyword.arg] = self._expr(keyword.value)
        return self._dispatch(func, args, kwargs)

    def _dispatch(self, func: Any, args: List[Any], kwargs: Dict[str, Any]) -> Any:
        if isinstance(func, _Namespace):
            if func.call is None:
                _reject("value is not callable")
            func = func.call
        if not isinstance(func, _CallHandle):
            _reject("value is not callable")
        target = func.fn
        if target is _safe_map:
            result = _safe_map(*args)
        elif target is _safe_filter:
            result = _safe_filter(*args)
        elif target in (_safe_sorted, _safe_min, _safe_max):
            clean_args, clean_kwargs = self._clean_call(args, kwargs, allow_key=True)
            result = target(*clean_args, **clean_kwargs)
        else:
            clean_args, clean_kwargs = self._clean_call(args, kwargs, allow_key=False)
            result = target(*clean_args, **clean_kwargs)
        if isinstance(func.container, (list, dict, set)):
            _check_seq_size(func.container)
        _assert_data(result)
        return result

    def _clean_call(
        self,
        args: Sequence[Any],
        kwargs: Mapping[str, Any],
        *,
        allow_key: bool,
    ) -> Tuple[List[Any], Dict[str, Any]]:
        clean_args = [self._as_argument(arg) for arg in args]
        clean_kwargs: Dict[str, Any] = {}
        for key, value in kwargs.items():
            if (
                allow_key
                and key == "key"
                and isinstance(value, _CallHandle)
            ):
                clean_kwargs[key] = value
                continue
            clean_kwargs[key] = self._as_argument(value)
        return clean_args, clean_kwargs

    def _as_argument(self, value: Any) -> Any:
        self._reject_handles(value)
        return value

    def _as_element(self, value: Any) -> Any:
        self._reject_handles(value)
        return value

    def _reject_handles(self, value: Any) -> None:
        if isinstance(value, (_CallHandle, _Namespace)):
            _reject("cannot pass a function or module as a value")

    def _boolop(self, node: ast.BoolOp) -> Any:
        if isinstance(node.op, ast.And):
            value: Any = True
            for item in node.values:
                value = self._expr(item)
                self._reject_handles(value)
                if not value:
                    return value
            return value
        if isinstance(node.op, ast.Or):
            value = False
            for item in node.values:
                value = self._expr(item)
                self._reject_handles(value)
                if value:
                    return value
            return value
        _reject("operator is not allowed")
        return None

    def _compare(self, node: ast.Compare) -> bool:
        left = self._expr(node.left)
        self._reject_handles(left)
        for op, comparator in zip(node.ops, node.comparators):
            right = self._expr(comparator)
            self._reject_handles(right)
            fn = _CMPS.get(type(op))
            if fn is None:
                _reject("comparison is not allowed")
            if not fn(left, right):
                return False
            left = right
        return True

    def _apply_binop(self, op: ast.operator, left: Any, right: Any) -> Any:
        self._reject_handles(left)
        self._reject_handles(right)
        if isinstance(op, ast.Pow):
            self._check_pow(left, right)
        elif isinstance(op, (ast.LShift, ast.RShift)):
            self._check_shift(right)
        elif isinstance(op, ast.Mult):
            self._check_repeat(left, right)
        elif isinstance(op, ast.Add):
            self._check_add(left, right)
        fn = _BINOPS.get(type(op))
        if fn is None:
            _reject("operator is not allowed")
        result = fn(left, right)
        _check_int_size(result)
        _check_seq_size(result)
        return result

    def _check_pow(self, left: Any, right: Any) -> None:
        del left
        if isinstance(right, bool) or not isinstance(right, (int, float)):
            return
        if isinstance(right, float) and abs(right) > 1_000:
            _reject("exponent is too large")
        if isinstance(right, int) and abs(right) > _MAX_EXPONENT:
            _reject("exponent is too large")

    def _check_shift(self, right: Any) -> None:
        if isinstance(right, bool) or not isinstance(right, int) or abs(right) > _MAX_SHIFT:
            _reject("shift is too large")

    def _check_repeat(self, left: Any, right: Any) -> None:
        seq, count = self._repeat_pair(left, right)
        if seq is None or count is None:
            return
        if count < 0:
            return
        if count > _MAX_COLLECTION:
            _reject("result is too large")
        if len(seq) > 0 and count > _MAX_STR // len(seq):
            _reject("result is too large")

    def _repeat_pair(self, left: Any, right: Any) -> Tuple[Optional[Any], Optional[int]]:
        if (
            isinstance(left, (str, bytes, list, tuple))
            and isinstance(right, int)
            and not isinstance(right, bool)
        ):
            return left, right
        if (
            isinstance(right, (str, bytes, list, tuple))
            and isinstance(left, int)
            and not isinstance(left, bool)
        ):
            return right, left
        return None, None

    def _check_add(self, left: Any, right: Any) -> None:
        if isinstance(left, str) and isinstance(right, str):
            if len(left) + len(right) > _MAX_STR:
                _reject("result is too large")
        if isinstance(left, (list, tuple)) and isinstance(right, type(left)):
            if len(left) + len(right) > _MAX_COLLECTION:
                _reject("collection is too large")

    def _key(self, node: ast.AST) -> Any:
        if isinstance(node, ast.Slice):
            return slice(
                self._expr(node.lower) if node.lower is not None else None,
                self._expr(node.upper) if node.upper is not None else None,
                self._expr(node.step) if node.step is not None else None,
            )
        return self._expr(node)

    def _joined(self, node: ast.JoinedStr) -> str:
        parts: List[str] = []
        for value in node.values:
            if isinstance(value, ast.Constant) and isinstance(value.value, str):
                parts.append(value.value)
                continue
            if isinstance(value, ast.FormattedValue):
                obj = self._expr(value.value)
                self._reject_handles(obj)
                parts.append(self._format_value(obj, value.conversion, value.format_spec))
                continue
            _reject("syntax JoinedStr is not allowed")
        text = "".join(parts)
        if len(text) > _MAX_STR:
            _reject("result is too large")
        return text

    def _format_value(
        self,
        obj: Any,
        conversion: int,
        format_spec: Optional[ast.AST],
    ) -> str:
        if conversion == 114:
            text = repr(obj)
        elif conversion == 97:
            text = ascii(obj)
        elif conversion in (-1, 115):
            text = str(obj)
        else:
            _reject("format conversion is not allowed")
            text = ""
        if format_spec is not None:
            spec = self._expr(format_spec)
            if not isinstance(spec, str) or len(spec) > 100:
                _reject("format spec is not allowed")
            if not isinstance(obj, (type(None), bool, int, float, str, datetime.datetime, datetime.date, datetime.timedelta)):
                _reject("format spec is not allowed")
            text = format(obj, spec)
        if len(text) > _MAX_STR:
            _reject("result is too large")
        return text


def _builtin_handles() -> Dict[str, _CallHandle]:
    return {
        "len": _CallHandle(len),
        "str": _CallHandle(_safe_str),
        "int": _CallHandle(_safe_int),
        "float": _CallHandle(_safe_float),
        "bool": _CallHandle(_safe_bool),
        "list": _CallHandle(_safe_list),
        "dict": _CallHandle(_safe_dict),
        "tuple": _CallHandle(_safe_tuple),
        "set": _CallHandle(_safe_set),
        "range": _CallHandle(range),
        "enumerate": _CallHandle(_safe_enumerate),
        "zip": _CallHandle(_safe_zip),
        "map": _CallHandle(_safe_map),
        "filter": _CallHandle(_safe_filter),
        "sum": _CallHandle(_safe_sum),
        "min": _CallHandle(_safe_min),
        "max": _CallHandle(_safe_max),
        "abs": _CallHandle(abs),
        "round": _CallHandle(round),
        "sorted": _CallHandle(_safe_sorted),
        "reversed": _CallHandle(_safe_reversed),
        "print": _CallHandle(_safe_print),
    }


def _coerce_global(value: Any) -> Any:
    if isinstance(value, re.Pattern):
        return value
    if isinstance(value, types.ModuleType):
        _reject("modules cannot be injected")
    if isinstance(value, type):
        _reject("types cannot be injected")
    if callable(value):
        module_name = getattr(value, "__module__", "") or ""
        if module_name.split(".")[0] in _DENIED_CALL_MODULES:
            _reject("injected callable is not allowed")
        return _CallHandle(value)
    _assert_data(value)
    return value


def validate_restricted(
    code: str,
    allowed_modules: Optional[Sequence[str]] = None,
) -> None:
    """Parse code and reject policy violations without executing it."""
    if not isinstance(code, str):
        _reject("code must be a string")
    if len(code) > _MAX_SOURCE:
        _reject("code is too large")
    tree = ast.parse(code, mode="exec")
    _PolicyWalker(allowed_modules).visit(tree)


def evaluate_restricted(
    code: str,
    allowed_modules: Optional[Sequence[str]] = None,
    extra_globals: Optional[Mapping[str, Any]] = None,
    max_steps: int = _MAX_STEPS,
) -> Any:
    """Execute restricted code and return the local name ``result`` when set."""
    validate_restricted(code, allowed_modules)
    tree = ast.parse(code, mode="exec")
    evaluator = _Evaluator(allowed_modules, extra_globals, max_steps)
    evaluator.run(tree)
    if "result" not in evaluator.env:
        return None
    result = evaluator.env["result"]
    if isinstance(result, (_CallHandle, _Namespace)):
        _reject("cannot return a function or module")
    _assert_data(result)
    return result

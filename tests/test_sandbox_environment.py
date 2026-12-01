#!/usr/bin/env python3
"""Regression tests for the restricted SandboxEnvironment interpreter.

Author: Damon Li
"""

import json
import os

import pytest

from agenticx.tools.builtin import CodeInterpreterTool
from agenticx.tools.executor import SandboxEnvironment


def test_arithmetic_result():
    assert SandboxEnvironment().execute_code("result = 10 + 20") == 30


def test_missing_result_is_none():
    assert SandboxEnvironment().execute_code("x = 1 + 1") is None


def test_math_allowlist_matches_existing_tool_behavior():
    code = "import math\nresult = math.sqrt(16) + math.pow(2, 3)"
    assert SandboxEnvironment().execute_code(code) == 12
    tool_result = CodeInterpreterTool().run(code=code)
    assert "Result: 12" in tool_result


def test_from_import_calls_allowlisted_function():
    code = "from math import sqrt\nresult = sqrt(16)"
    assert SandboxEnvironment().execute_code(code) == 4


def test_json_decoding_still_works_when_text_contains_blocked_words():
    code = (
        "import json\n"
        "result = json.loads('{\"note\": \"open eval exec import os\"}')['note']"
    )
    assert (
        SandboxEnvironment().execute_code(code)
        == "open eval exec import os"
    )


def test_json_dumps_still_works():
    code = 'import json\nresult = json.dumps({"a": 1})'
    assert json.loads(SandboxEnvironment().execute_code(code)) == {"a": 1}


@pytest.mark.parametrize("assign_result", [False, True])
def test_allowed_module_cannot_launch_a_process(tmp_path, assign_result):
    marker = tmp_path / "marker"
    lines = [
        "import json",
        "m = json.codecs.sys.modules['os']",
        f"r = m.system('id > {marker}')",
    ]
    if assign_result:
        lines.append("result = r")
    with pytest.raises(ValueError):
        SandboxEnvironment().execute_code("\n".join(lines))
    assert not marker.exists()


def test_allowed_module_cannot_read_a_file(tmp_path):
    secret = tmp_path / "secret.txt"
    secret.write_text("SENTINEL-SECRET", encoding="utf-8")
    code = (
        "import json\n"
        "bi = json.codecs.sys.modules['builtins']\n"
        "g = bi.__dict__['getattr']\n"
        f"f = g(bi, 'op'+'en')({str(secret)!r})\n"
        "result = f.read()\n"
    )
    with pytest.raises(ValueError):
        SandboxEnvironment().execute_code(code)


def test_function_globals_are_not_reachable():
    code = "import math\nresult = math.sqrt.__globals__"
    with pytest.raises(ValueError):
        SandboxEnvironment().execute_code(code)


def test_injected_callable_globals_are_not_reachable():
    code = "result = loads.__globals__['codecs'].sys.modules['os'].getcwd()"
    with pytest.raises(ValueError):
        SandboxEnvironment().execute_code(code, {"loads": json.loads})


def test_injected_json_loads_still_decodes():
    code = "result = loads('{\"a\": 1}')['a']"
    assert SandboxEnvironment().execute_code(code, {"loads": json.loads}) == 1


def test_injected_os_callable_is_rejected(tmp_path):
    marker = tmp_path / "marker"
    with pytest.raises(ValueError):
        SandboxEnvironment().execute_code(
            f"result = system('id > {marker}')",
            {"system": os.system},
        )
    assert not marker.exists()


def test_os_cannot_be_enabled_through_the_allowlist():
    sandbox = SandboxEnvironment(allowed_modules=["os", "json"])
    with pytest.raises(ValueError):
        sandbox.execute_code("import os\nresult = 1")
    assert sandbox.execute_code("import json\nresult = json.loads('1')") == 1


def test_custom_allowlist_drops_other_safe_modules():
    sandbox = SandboxEnvironment(allowed_modules=["math"])
    with pytest.raises(ValueError):
        sandbox.execute_code("import json\nresult = 1")
    assert sandbox.execute_code("import math\nresult = math.sqrt(9)") == 3


def test_dunder_attribute_on_a_literal_is_rejected():
    with pytest.raises(ValueError):
        SandboxEnvironment().execute_code("result = ().__class__")


def test_returning_a_function_object_is_rejected():
    with pytest.raises(ValueError):
        SandboxEnvironment().execute_code("import math\nresult = math.sqrt")


def test_unbounded_range_reduction_is_rejected():
    with pytest.raises(ValueError, match="too large"):
        SandboxEnvironment().execute_code("result = sum(range(10 ** 12))")


def test_infinite_loop_hits_step_limit():
    with pytest.raises(ValueError, match="step limit"):
        SandboxEnvironment().execute_code("while True:\n    pass")


def test_is_safe_code_rejects_the_module_escape_without_running_it(tmp_path):
    marker = tmp_path / "marker"
    code = (
        "import json\n"
        "m = json.codecs.sys.modules['os']\n"
        f"r = m.system('id > {marker}')\n"
    )
    sandbox = SandboxEnvironment()
    assert sandbox.is_safe_code(code) is False
    assert not marker.exists()
    assert sandbox.is_safe_code("import math\nresult = math.sqrt(4)") is True


def test_code_interpreter_reports_security_failure(tmp_path):
    marker = tmp_path / "marker"
    code = (
        "import json\n"
        "m = json.codecs.sys.modules['os']\n"
        f"result = m.system('id > {marker}')\n"
    )
    result = CodeInterpreterTool().run(code=code)
    assert result.startswith("Security check failed:")
    assert not marker.exists()

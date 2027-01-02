#!/usr/bin/env python3
"""Sandbox file operations must not let a path break out of its own command.

The Docker backend builds ``sh -c`` strings for its four file operations, and
the subprocess backend joins the caller's path onto its working directory. A
model that was prompt-injected controls that path, so a quote or a ``..`` in it
must not become shell syntax or reach outside the working directory.

Author: Damon Li
"""

from __future__ import annotations

import shlex
from pathlib import Path

import pytest

from agenticx.sandbox.backends import docker as docker_backend
from agenticx.sandbox.backends.docker import DockerSandbox
from agenticx.sandbox.backends.subprocess import SubprocessSandbox
from agenticx.sandbox.types import ExecutionResult, SandboxStatus

_INJECTION = "notes.txt'; id; echo '"


def _record_commands(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    commands: list[str] = []

    async def fake_execute(
        self: DockerSandbox,
        code: str,
        language: str = "python",
        timeout: int | None = None,
        **kwargs: object,
    ) -> ExecutionResult:
        del self, language, timeout, kwargs
        commands.append(code)
        return ExecutionResult(
            stdout="",
            stderr="",
            exit_code=0,
            success=True,
            duration_ms=0.0,
            language="shell",
        )

    monkeypatch.setattr(docker_backend, "DOCKER_CLI_AVAILABLE", True)
    monkeypatch.setattr(DockerSandbox, "execute", fake_execute)
    return commands


def _running_docker() -> DockerSandbox:
    sandbox = DockerSandbox(sandbox_id="injection")
    sandbox._status = SandboxStatus.RUNNING
    return sandbox


def _assert_single_word(command: str, path: str) -> None:
    tokens = shlex.split(command)
    assert path in tokens, f"path must survive as one word: {command}"
    assert ";" not in tokens, f"path introduced a command separator: {command}"
    assert "id" not in tokens, f"path introduced a second command: {command}"


async def test_docker_read_file_keeps_the_path_as_one_word(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    commands = _record_commands(monkeypatch)
    await _running_docker().read_file(_INJECTION)
    _assert_single_word(commands[0], _INJECTION)


async def test_docker_write_file_keeps_the_path_as_one_word(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    commands = _record_commands(monkeypatch)
    await _running_docker().write_file(_INJECTION, "data")
    _assert_single_word(commands[0], _INJECTION)


async def test_docker_list_directory_keeps_the_path_as_one_word(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    commands = _record_commands(monkeypatch)
    await _running_docker().list_directory(_INJECTION)
    _assert_single_word(commands[0], _INJECTION)


async def test_docker_delete_file_keeps_the_path_as_one_word(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    commands = _record_commands(monkeypatch)
    await _running_docker().delete_file(_INJECTION)
    _assert_single_word(commands[0], _INJECTION)


@pytest.mark.parametrize(
    "escape",
    [
        "../secret.txt",
        "../../../../etc/passwd",
        "nested/../../escape.txt",
        "nested/../..",
    ],
)
async def test_subprocess_file_operations_stay_inside_the_working_dir(
    tmp_path: Path, escape: str
) -> None:
    sandbox = SubprocessSandbox(working_dir=str(tmp_path))
    with pytest.raises(ValueError, match="escapes"):
        await sandbox.read_file(escape)
    with pytest.raises(ValueError, match="escapes"):
        await sandbox.write_file(escape, "x")
    with pytest.raises(ValueError, match="escapes"):
        await sandbox.delete_file(escape)
    with pytest.raises(ValueError, match="escapes"):
        await sandbox.list_directory(escape)


async def test_sandbox_file_tool_mkdir_keeps_the_path_as_one_word() -> None:
    # GHSA-cxx9 residual: the mkdir fallback built ``mkdir -p '<path>'``
    # without quoting, unlike the four backend operations fixed earlier.
    from types import SimpleNamespace

    from agenticx.tools.sandbox_tools import SandboxFileTool

    commands: list[str] = []

    class _FakeSandbox:
        async def run_command(self, command: str):
            commands.append(command)
            return SimpleNamespace(success=True, stderr="")

    tool = SandboxFileTool(sandbox=_FakeSandbox())
    result = await tool._arun(path=_INJECTION, operation="mkdir")
    assert result["success"] is True
    _assert_single_word(commands[0], _INJECTION)


async def test_subprocess_file_operations_keep_working_inside_the_working_dir(
    tmp_path: Path,
) -> None:
    sandbox = SubprocessSandbox(working_dir=str(tmp_path))
    await sandbox.write_file("nested/note.txt", "hello")
    assert await sandbox.read_file("nested/note.txt") == "hello"
    names = sorted(Path(f.path).name for f in await sandbox.list_directory("nested"))
    assert names == ["note.txt"]
    await sandbox.delete_file("nested/note.txt")
    assert not (tmp_path / "nested" / "note.txt").exists()

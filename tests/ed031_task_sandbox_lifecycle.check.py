"""ED-031 component evidence only: subprocess sandbox instance lifecycle.

Product-level local regression lives in
tests/managed/ed031_session_task_instances.check.py; passing this file
alone never satisfies ED-031, and passing that file locally still
requires delivery-environment evidence for whole-item sign-off.
Run explicitly by path only; not part of default collection.
"""

from pathlib import Path

import pytest

from agenticx.sandbox import Sandbox, SandboxType
from agenticx.sandbox.types import SandboxStatus


@pytest.mark.asyncio
async def test_component_instance_recycled_after_normal_completion():
    records = []
    for marker in ("ed031-first", "ed031-second"):
        sandbox = Sandbox.create(
            type=SandboxType.CODE_INTERPRETER, backend="subprocess"
        )
        async with sandbox:
            assert sandbox.status == SandboxStatus.RUNNING
            working_dir = Path(sandbox.working_dir)
            assert working_dir.exists()
            result = await sandbox.execute(f"print('{marker}')")
            assert result.success is True
            records.append((sandbox.sandbox_id, working_dir, sandbox))
        assert records[-1][2].status == SandboxStatus.STOPPED
        assert not records[-1][1].exists()
    assert records[0][0] != records[1][0]
    assert records[0][1] != records[1][1]


@pytest.mark.asyncio
async def test_component_instance_recycled_after_code_failure():
    sandbox = Sandbox.create(type=SandboxType.CODE_INTERPRETER, backend="subprocess")
    async with sandbox:
        working_dir = Path(sandbox.working_dir)
        result = await sandbox.execute("raise ValueError('ed031-boom')")
        assert result.success is False
        assert result.exit_code != 0
    assert sandbox.status == SandboxStatus.STOPPED
    assert not working_dir.exists()

import asyncio
import sys

import pytest

from agenticx.tools.base import ToolError
from agenticx.tools import remote


SERVER = """
import signal
import sys

if sys.argv[1] == "ignore":
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
sys.stdin.readline()
sys.stdout.write("not json\\n")
sys.stdout.flush()
sys.stdin.read()
"""


@pytest.mark.skipif(sys.platform == "win32", reason="uses POSIX SIGTERM behavior")
@pytest.mark.parametrize("behavior", ["ignore", "terminate"])
def test_remote_tool_cleans_up_server_after_initialization_failure(monkeypatch, behavior):
    async def run():
        processes = []
        create_subprocess = asyncio.create_subprocess_exec

        async def capture_process(*args, **kwargs):
            process = await create_subprocess(*args, **kwargs)
            processes.append(process)
            return process

        original_wait_for = asyncio.wait_for

        async def shorter_wait_for(awaitable, timeout):
            if timeout == 5.0:
                timeout = 0.2
            return await original_wait_for(awaitable, timeout)

        monkeypatch.setattr(remote.asyncio, "create_subprocess_exec", capture_process)
        monkeypatch.setattr(remote.asyncio, "wait_for", shorter_wait_for)

        config = remote.MCPServerConfig(
            name="cleanup",
            command=sys.executable,
            args=["-c", SERVER, behavior],
            env={},
        )
        tool = remote.RemoteTool(config, tool_name="example")
        try:
            with pytest.raises(ToolError, match="Invalid JSON response during initialization"):
                await tool._communicate_with_server(remote.MCPToolCall(method="example"))
            process = processes[0]
            # Reap the process if the fix sent a kill signal; bound the wait so a
            # leaked process fails the test instead of hanging it.
            try:
                await original_wait_for(process.wait(), timeout=1.0)
            except asyncio.TimeoutError:
                pass
            assert process.returncode is not None, "MCP server process is still running"
        finally:
            for process in processes:
                if process.returncode is None:
                    process.kill()
                await process.wait()

    asyncio.run(run())

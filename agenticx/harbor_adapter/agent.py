"""Harbor Installed agent（ED-130）：容器内 pip 装 AgenticX，经 ACP 跑一轮任务。"""
from __future__ import annotations

import shlex
from pathlib import Path
from typing import Any

from harbor.agents.agent_auth_resolution import ModelConnectionSpec, ProviderAccess
from harbor.agents.installed.base import BaseInstalledAgent
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext
from harbor.models.model_api_format import ModelApiFormat

from ._common import (
    AGX_CONTAINER_HOME,
    DEFAULT_VERSION,
    INSTRUCTION_PATH,
    RUNNER_PATH,
    bootstrap_command,
    install_command,
    parse_model_name,
    render_config_yaml,
)


def _return_code(result: Any) -> int:
    return int(getattr(result, "return_code", 0) or 0)


def _output_tail(result: Any, limit: int = 2000) -> str:
    parts = []
    for name in ("stdout", "stderr"):
        value = getattr(result, name, "") or ""
        if value:
            parts.append(f"[{name}] {str(value)[-limit:]}")
    return "\n".join(parts)


class AgenticXAgent(BaseInstalledAgent):
    """在任务容器内安装 AgenticX 并以 ACP 一轮执行任务指令。"""

    MODEL_CONNECTION = ModelConnectionSpec(
        default_provider="openai",
        agent_provider_access=ProviderAccess(
            api_key_candidate_names=["AGENTICX_API_KEY", "OPENAI_API_KEY"],
            base_url_candidate_names=["AGENTICX_BASE_URL", "OPENAI_BASE_URL"],
        ),
        supported_api_formats=[ModelApiFormat.OPENAI_CHAT_COMPLETIONS],
        api_key_destination_names={"default": "AGENTICX_API_KEY"},
        base_url_destination_names={"default": "AGENTICX_BASE_URL"},
        default_api_format_by_provider={
            "default": ModelApiFormat.OPENAI_CHAT_COMPLETIONS,
        },
    )

    def __init__(self, *args: Any, version: str = DEFAULT_VERSION, **kwargs: Any) -> None:
        self._agx_version = str(version or DEFAULT_VERSION)
        super().__init__(*args, **kwargs)

    @classmethod
    def name(cls) -> str:
        return "agenticx"

    # ------------------------------------------------------------ 凭据解析

    def _connection_values(self) -> tuple[str, str, str, str]:
        provider, model = parse_model_name(self.model_name or "")
        api_key = ""
        base_url = ""
        try:
            conn = self.model_connection
            if conn.provider:
                provider = conn.provider
            api_key = conn.api_key or ""
            base_url = conn.resolved_base_url or conn.user_supplied_base_url or ""
        except Exception:  # noqa: BLE001 - 连接未解析时回落环境候选
            pass
        if not api_key:
            resolved = self._resolve_env("AGENTICX_API_KEY", "OPENAI_API_KEY")
            api_key = resolved[1] if resolved else ""
        if not base_url:
            resolved = self._resolve_env("AGENTICX_BASE_URL", "OPENAI_BASE_URL")
            base_url = resolved[1] if resolved else ""
        return provider, model, api_key, base_url

    # ------------------------------------------------------------ 生命周期

    async def install(self, environment: BaseEnvironment) -> None:
        # 裸镜像可能没有 python3（如官方 hello-workdir），先引导再 pip 安装。
        await self.exec_as_root(environment, command=bootstrap_command())
        result = await self.exec_as_root(
            environment, command=install_command(self._agx_version))
        if _return_code(result) != 0:
            raise RuntimeError(
                f"agenticx pip install failed (version={self._agx_version}):\n"
                f"{_output_tail(result)}")

    async def configure(self, environment: BaseEnvironment) -> None:
        await self.exec_as_root(
            environment,
            command=f"mkdir -p {shlex.quote(AGX_CONTAINER_HOME)} /installed-agent",
        )
        await environment.upload_file(
            Path(__file__).with_name("runner.py"), RUNNER_PATH)
        provider, model, api_key, base_url = self._connection_values()
        await self._upload_config_text(
            environment,
            content=render_config_yaml(
                provider, model, api_key=api_key, base_url=base_url),
            remote_path=f"{AGX_CONTAINER_HOME}/config.yaml",
            filename="config.yaml",
        )

    async def run(
        self,
        instruction: str,
        environment: BaseEnvironment,
        context: AgentContext,
    ) -> None:
        await self._upload_config_text(
            environment,
            content=instruction,
            remote_path=INSTRUCTION_PATH,
            filename="instruction.txt",
        )
        provider, model, _api_key, _base_url = self._connection_values()
        workdir = getattr(
            getattr(environment, "task_env_config", None), "workdir", None) or None
        env = {
            "AGX_HOME": AGX_CONTAINER_HOME,
            "AGENTICX_INSTRUCTION_FILE": INSTRUCTION_PATH,
            "AGENTICX_PROVIDER": provider,
            "AGENTICX_MODEL": model,
        }
        command = f"python3 {RUNNER_PATH}"
        if workdir:
            command += f" --workdir {shlex.quote(str(workdir))}"
        result = await self.exec_as_root(
            environment, command=command, env=env,
            cwd=str(workdir) if workdir else None)
        if _return_code(result) != 0:
            raise RuntimeError(
                f"agenticx ACP runner failed (rc={_return_code(result)}):\n"
                f"{_output_tail(result)}")

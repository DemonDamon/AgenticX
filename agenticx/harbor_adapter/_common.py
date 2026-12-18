"""Harbor adapter 共享纯函数（无 harbor 依赖，可独立单测）。

配置键名与本机 ``~/.agenticx/config.yaml`` 实测结构一致（ED-130 子规划 §2/§4）。
"""
from __future__ import annotations

AGX_CONTAINER_HOME = "/opt/agenticx-home"
RUNNER_PATH = "/installed-agent/runner.py"
INSTRUCTION_PATH = "/installed-agent/instruction.txt"
DEFAULT_VERSION = "0.7.2"


def parse_model_name(model: str) -> tuple[str, str]:
    """``provider/model`` 拆分；无前缀时 provider 回落 ``openai``。"""
    model = (model or "").strip()
    if not model:
        raise ValueError("model name is empty")
    provider, sep, rest = model.partition("/")
    if sep and provider and rest:
        return provider, rest
    return "openai", model


def bootstrap_command() -> str:
    """裸镜像引导：任务镜像可能连 python3 都没有（官方 hello-workdir 即裸 ubuntu:24.04）。"""
    return (
        "apt-get update && apt-get install -y --no-install-recommends "
        "python3 python3-pip"
    )


def install_command(version: str) -> str:
    """容器内 pip 安装命令（ubuntu:24.04 的 PEP 668 需要 externally-managed 旗标）。"""
    return f'python3 -m pip install --break-system-packages "agenticx[document,data]=={version}"'


def render_config_yaml(
    provider: str,
    model: str,
    *,
    api_key: str = "",
    base_url: str = "",
) -> str:
    """渲染容器内 ``$AGX_HOME/config.yaml``；空凭据/空端点不写键（走官方缺省）。

    ``run_mode: auto`` + ``permissions.mode: auto``：Bench 无头环境必须自动放行，
    否则工具审批门会把回合暂停成假成功（hello-workdir 实证，ED-130 §2）。
    """
    lines = [
        f"default_provider: {provider}",
        f"active_provider: {provider}",
        f"active_model: {model}",
        "run_mode: auto",
        "permissions:",
        "  mode: auto",
        "providers:",
        f"  {provider}:",
    ]
    if api_key:
        lines.append(f"    api_key: {api_key}")
    if base_url:
        lines.append(f"    base_url: {base_url}")
    lines.append("    enabled: true")
    lines.append(f"    model: {model}")
    return "\n".join(lines) + "\n"

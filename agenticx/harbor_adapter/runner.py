#!/usr/bin/env python3
"""容器内 Studio runner：拉起 ``agx serve`` 子进程，经本机 HTTP 跑一轮任务指令。

纯标准库实现（容器内不依赖 agenticx 包本身的 import）。走产品运行时
（Studio 会话 + 全套工具 + config 权限自动模式），不用旧 ACP 执行器
（其工具注册表为空、会假成功，证据见 ED-130 子规划 §2）。
错误终态非 0 退出且把原因写 stderr，绝不假成功。
"""
from __future__ import annotations

import argparse
import json
import os
import secrets
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request

_READY_TIMEOUT_SEC = 120.0
_STREAM_TIMEOUT_SEC = 1800.0


def _read_instruction() -> str:
    path = os.environ.get("AGENTICX_INSTRUCTION_FILE", "")
    if path:
        with open(path, encoding="utf-8") as fh:
            return fh.read()
    return sys.stdin.read()


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _opener() -> urllib.request.OpenerDirector:
    # 容器内直连本机服务，绝不走环境代理。
    return urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _request(opener, method: str, url: str, token: str,
             payload: dict | None = None, timeout: float = 30.0):
    data = None
    headers = {"x-agx-desktop-token": token}
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    return opener.open(req, timeout=timeout)


def _wait_ready(opener, base: str, token: str, proc: subprocess.Popen) -> None:
    deadline = time.time() + _READY_TIMEOUT_SEC
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"agx serve exited early (rc={proc.returncode})")
        try:
            with _request(opener, "GET", f"{base}/api/sessions", token, timeout=5) as resp:
                if resp.status == 200:
                    return
        except Exception:  # noqa: BLE001 - 未就绪时继续轮询
            pass
        time.sleep(0.5)
    raise RuntimeError("agx serve not ready within timeout")


def _event_text(data: object) -> str:
    if isinstance(data, dict):
        for key in ("text", "delta", "content"):
            value = data.get(key)
            if isinstance(value, str) and value:
                return value
    return ""


def run(workdir: str, instruction: str) -> int:
    workdir = os.path.abspath(workdir)
    token = os.environ.get("AGENTICX_SERVE_TOKEN", "").strip() or secrets.token_hex(16)
    port = _free_port()
    base = f"http://127.0.0.1:{port}"
    env = dict(os.environ)
    env["AGX_DESKTOP_TOKEN"] = token
    env.pop("http_proxy", None); env.pop("https_proxy", None)
    env.pop("HTTP_PROXY", None); env.pop("HTTPS_PROXY", None)
    debug = os.environ.get("AGENTICX_RUNNER_DEBUG", "") == "1"
    proc = subprocess.Popen(
        ["agx", "serve", "--host", "127.0.0.1", "--port", str(port)],
        cwd=workdir, env=env,
        stdout=None if debug else subprocess.DEVNULL,
        stderr=None if debug else subprocess.DEVNULL,
    )
    opener = _opener()
    try:
        _wait_ready(opener, base, token, proc)
        # avatar_id 非空时运行时跳过 meta 会话工作区对齐（align_meta_session_workspace），
        # 显式 workspace_dir 才能存活为工具根；无分身会话会被对齐回默认 taskspace。
        create_payload: dict = {
            "workspace_dir": workdir,
            "avatar_id": os.environ.get("AGENTICX_AVATAR_ID", "").strip() or "bench",
        }
        provider = os.environ.get("AGENTICX_PROVIDER", "").strip()
        model = os.environ.get("AGENTICX_MODEL", "").strip()
        if provider:
            create_payload["provider"] = provider
        if model:
            create_payload["model"] = model
        with _request(opener, "POST", f"{base}/api/sessions", token,
                      create_payload, timeout=60) as resp:
            created = json.loads(resp.read().decode("utf-8"))
        session_id = created.get("session_id") or created.get("sessionId")
        if not session_id:
            print(f"create session missing session_id: {created}", file=sys.stderr)
            return 1
        # 绑定任务目录为活动 taskspace（会话默认工作区会被运行时对齐回默认 taskspace，
        # 显式 workspace_dir 不生效，taskspace 才是工具根的正道）。
        active_taskspace_id = ""
        try:
            with _request(opener, "POST", f"{base}/api/taskspace/workspaces", token,
                          {"session_id": session_id, "path": workdir,
                           "label": "bench-workdir"}, timeout=60) as resp:
                added = json.loads(resp.read().decode("utf-8"))
            workspace = added.get("workspace") or {}
            if isinstance(workspace, dict):
                active_taskspace_id = str(
                    workspace.get("id") or workspace.get("taskspace_id") or "")
        except Exception as exc:  # noqa: BLE001 - 绑定失败退回默认工作区，但留证据
            print(f"add taskspace failed (continuing): {exc}", file=sys.stderr)
        chat_payload: dict = {"session_id": session_id, "user_input": instruction}
        if active_taskspace_id:
            chat_payload["active_taskspace_id"] = active_taskspace_id
        with _request(opener, "POST", f"{base}/api/chat", token,
                      chat_payload, timeout=_STREAM_TIMEOUT_SEC) as resp:
            saw_done = False
            for raw in resp:
                line = raw.decode("utf-8", "replace").strip()
                if not line.startswith("data:"):
                    continue
                try:
                    event = json.loads(line[len("data:"):].strip())
                except ValueError:
                    continue
                etype = event.get("type")
                data = event.get("data")
                if etype == "confirm_required" and isinstance(data, dict):
                    # 无头 Bench 的「用户」就是 runner：受保护确认一律批准，
                    # 否则确认门 120s 超时拒绝、回合假死（hello-workdir 实证）。
                    request_id = str(data.get("id") or data.get("request_id") or "")
                    if request_id:
                        ctx = data.get("context") if isinstance(data.get("context"), dict) else {}
                        _request(opener, "POST", f"{base}/api/confirm", token, {
                            "session_id": session_id,
                            "request_id": request_id,
                            "approved": True,
                            "agent_id": str(ctx.get("agent_id") or "meta"),
                        }, timeout=30).close()
                        print(f"[auto-approve] {request_id}", file=sys.stderr, flush=True)
                    continue
                text = _event_text(data)
                if text and etype != "error":
                    print(text, end="", flush=True)
                if etype == "error":
                    detail = text or json.dumps(data, ensure_ascii=False)
                    print(f"chat stream error: {detail}", file=sys.stderr)
                    return 1
                if etype == "done":
                    if isinstance(data, dict) and data.get("error"):
                        print(f"chat stream failed: {data.get('error')}", file=sys.stderr)
                        return 1
                    saw_done = True
                    break
            if not saw_done:
                print("chat stream ended without done event", file=sys.stderr)
                return 1
        return 0
    except Exception as exc:  # noqa: BLE001 - runner 必须把失败变成非 0 退出码
        print(f"runner failed: {exc}", file=sys.stderr)
        return 1
    finally:
        try:
            proc.terminate()
            proc.wait(timeout=10)
        except Exception:  # noqa: BLE001
            try:
                proc.kill()
            except Exception:  # noqa: BLE001
                pass


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="AgenticX Harbor Studio runner")
    parser.add_argument("--workdir", default="", help="任务工作目录（缺省为当前目录）")
    args = parser.parse_args(argv)
    instruction = _read_instruction() or ""
    if not instruction.strip():
        print("empty instruction", file=sys.stderr)
        return 2
    return run(args.workdir or os.getcwd(), instruction)


if __name__ == "__main__":
    raise SystemExit(main())

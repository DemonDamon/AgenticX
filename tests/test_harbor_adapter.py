"""Harbor adapter（ED-130）单元测试：_common 纯函数 + runner 假 serve 协议 + agent 类。"""
from __future__ import annotations

import json
import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest

from agenticx.harbor_adapter._common import (
    AGX_CONTAINER_HOME,
    bootstrap_command,
    install_command,
    parse_model_name,
    render_config_yaml,
)

REPO_ROOT = Path(__file__).resolve().parent.parent


# ---------------------------------------------------------------- _common

def test_parse_model_name_splits_provider():
    assert parse_model_name("deepseek/deepseek-v4-flash") == (
        "deepseek", "deepseek-v4-flash")


def test_parse_model_name_no_prefix_defaults_openai():
    assert parse_model_name("gpt-5") == ("openai", "gpt-5")


def test_parse_model_name_empty_raises():
    with pytest.raises(ValueError):
        parse_model_name("")


def test_bootstrap_command_installs_python3_and_pip():
    cmd = bootstrap_command()
    assert "apt-get install" in cmd
    assert "python3" in cmd
    assert "python3-pip" in cmd


def test_install_command_pins_document_and_data_extras():
    cmd = install_command("0.7.2")
    assert "pip install" in cmd
    assert "agenticx[document,data]==0.7.2" in cmd
    assert "--break-system-packages" in cmd


def test_render_config_yaml_full_entry():
    import yaml

    text = render_config_yaml(
        "deepseek", "deepseek-v4-flash", api_key="sk-test", base_url="https://x/v1")
    cfg = yaml.safe_load(text)
    assert cfg["default_provider"] == "deepseek"
    assert cfg["active_provider"] == "deepseek"
    assert cfg["active_model"] == "deepseek-v4-flash"
    entry = cfg["providers"]["deepseek"]
    assert entry["api_key"] == "sk-test"
    assert entry["base_url"] == "https://x/v1"
    assert entry["enabled"] is True
    assert entry["model"] == "deepseek-v4-flash"
    # 无头 Bench 必须自动放行审批，否则回合被暂停成假成功
    assert cfg["run_mode"] == "auto"
    assert cfg["permissions"]["mode"] == "auto"


def test_render_config_yaml_omits_empty_key_and_base():
    import yaml

    cfg = yaml.safe_load(render_config_yaml("openai", "gpt-5", api_key="", base_url=""))
    entry = cfg["providers"]["openai"]
    assert "api_key" not in entry
    assert "base_url" not in entry


# ---------------------------------------------------------------- runner

FAKE_SERVE = '''
import argparse, json, os
from http.server import BaseHTTPRequestHandler, HTTPServer

p = argparse.ArgumentParser()
p.add_argument("--host", default="127.0.0.1")
p.add_argument("--port", type=int, required=True)
p.add_argument("--reload", action="store_true")
p.add_argument("--token", default="")
p.add_argument("--gateway", action="store_true")
args, _unknown = p.parse_known_args()

LOG = os.environ["FAKE_AGX_LOG"]
MODE = os.environ.get("FAKE_AGX_MODE", "ok")

def _rec(obj):
    with open(LOG, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(obj) + "\\n")

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        _rec({"method": "GET", "path": self.path})
        self._send(200, b'{"ok": true}')

    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0) or 0)
        raw = self.rfile.read(n) if n else b"{}"
        payload = json.loads(raw or b"{}")
        _rec({"method": "POST", "path": self.path, "body": payload})
        if self.path == "/api/sessions":
            self._send(200, json.dumps(
                {"ok": True, "session_id": "fake-session-1"}).encode())
        elif self.path == "/api/taskspace/workspaces":
            self._send(200, json.dumps(
                {"ok": True, "workspace": {"id": "fake-ts-1",
                                            "path": payload.get("path")}}).encode())
        elif self.path == "/api/confirm":
            self._send(200, b'{"ok": true}')
        elif self.path == "/api/chat":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            if MODE == "error":
                self.wfile.write(
                    b'data: {"type":"error","data":{"text":"boom"}}\\n\\n')
            else:
                self.wfile.write(
                    b'data: {"type":"confirm_required","data":{"id":"req-1","question":"approve?"}}\\n\\n')
                self.wfile.write(
                    b'data: {"type":"token","data":{"text":"working"}}\\n\\n')
                self.wfile.write(b'data: {"type":"done","data":{}}\\n\\n')
            self.wfile.flush()
        else:
            self._send(404, b'{"detail": "not found"}')

HTTPServer((args.host, args.port), Handler).serve_forever()
'''


def _run_runner(tmp_path, mode="ok"):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    fake = bin_dir / "agx"
    fake.write_text("#!" + sys.executable + "\n" + FAKE_SERVE, encoding="utf-8")
    fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
    workdir = tmp_path / "work"
    workdir.mkdir(exist_ok=True)
    instruction = tmp_path / "instruction.txt"
    instruction.write_text("Run pwd and write its output to workdir.txt", encoding="utf-8")
    log = tmp_path / "requests.jsonl"
    env = dict(os.environ)
    env["PATH"] = str(bin_dir) + os.pathsep + env.get("PATH", "")
    env["FAKE_AGX_LOG"] = str(log)
    env["FAKE_AGX_MODE"] = mode
    env["AGENTICX_INSTRUCTION_FILE"] = str(instruction)
    env.pop("AGENTICX_PROVIDER", None)
    env.pop("AGENTICX_MODEL", None)
    env["AGX_HOME"] = str(tmp_path / "agx-home")
    proc = subprocess.run(
        [sys.executable, "-m", "agenticx.harbor_adapter.runner",
         "--workdir", str(workdir)],
        cwd=str(REPO_ROOT), env=env, capture_output=True, text=True, timeout=120,
    )
    requests = [json.loads(x) for x in log.read_text(encoding="utf-8").splitlines() if x.strip()] \
        if log.exists() else []
    return proc, requests, workdir


def test_runner_drives_fake_serve(tmp_path):
    proc, requests, workdir = _run_runner(tmp_path)
    assert proc.returncode == 0, proc.stderr
    posts = [r for r in requests if r["method"] == "POST"]
    assert [r["path"] for r in posts] == [
        "/api/sessions", "/api/taskspace/workspaces", "/api/chat", "/api/confirm"]
    assert posts[0]["body"]["workspace_dir"] == str(workdir)
    assert posts[0]["body"]["avatar_id"] == "bench"
    assert posts[1]["body"]["path"] == str(workdir)
    assert posts[2]["body"]["session_id"] == "fake-session-1"
    assert posts[2]["body"]["active_taskspace_id"] == "fake-ts-1"
    assert "workdir.txt" in posts[2]["body"]["user_input"]
    assert posts[3]["body"]["request_id"] == "req-1"
    assert posts[3]["body"]["approved"] is True
    assert "working" in proc.stdout
    assert "[auto-approve] req-1" in proc.stderr


def test_runner_fails_on_serve_error(tmp_path):
    proc, _requests, _wd = _run_runner(tmp_path, mode="error")
    assert proc.returncode != 0
    assert "boom" in proc.stderr


# ---------------------------------------------------------------- agent class

def test_agent_class(tmp_path):
    pytest.importorskip("harbor")
    from agenticx.harbor_adapter import AgenticXAgent

    assert AgenticXAgent.name() == "agenticx"
    conn = AgenticXAgent.MODEL_CONNECTION
    assert conn is not None
    assert conn.api_key_destination_names["default"] == "AGENTICX_API_KEY"
    assert "AGENTICX_API_KEY" in conn.agent_provider_access.api_key_candidate_names
    assert "OPENAI_API_KEY" in conn.agent_provider_access.api_key_candidate_names
    agent = AgenticXAgent(logs_dir=tmp_path, model_name="deepseek/deepseek-v4-flash")
    assert agent.name() == "agenticx"

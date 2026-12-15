#!/usr/bin/env python3
"""ED-057 offline/VM verification harness for the current worktree.

Host stage runs only build + unit tests. Real-start stages (backend/window)
require the isolated graphical VM gate and are never launched on the host
by this script without it. Standard library only; never imports agenticx.

Author: Damon Li
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

BUILD_TIMEOUT_S = 600
SCRIPT_TEST_TIMEOUT_S = 600
DESKTOP_TEST_TIMEOUT_S = 1200
BACKEND_READY_TIMEOUT_S = 60
VITE_READY_TIMEOUT_S = 60
CDP_CONNECT_TIMEOUT_S = 10
WINDOW_READY_TIMEOUT_S = 120
POLL_INTERVAL_S = 0.5
NODE_MIN_MAJOR = 22
PYTHON_MIN = (3, 10)
ERROR_PAGE_TEXTS = ("无法加载 Near 界面", "无法连接到开发服务器")
IMPORT_CHECK_CODE = (
    "import sys, agenticx; "
    "print(sys.version.split()[0]); print(agenticx.__file__)"
)
BUSINESS_UI_EXPR = (
    "(()=>{const q=s=>document.querySelector(s);"
    "const markers=[...document.querySelectorAll("
    "'.agx-sidebar-shell,.agx-pane-composer-placeholder,[contenteditable=\"true\"]'"
    ")].length;"
    "const txt=document.body?document.body.innerText:'';"
    "const bad=txt.includes('无法加载 Near 界面')"
    "||txt.includes('无法连接到开发服务器')?'ERR':'OK';"
    "return [document.title,document.readyState,"
    "q('.agx-app')?'1':'0',q('.agx-main-shell')?'1':'0',"
    "markers>0?'1':'0',document.visibilityState,bad].join('|')})()"
)
CDP_EVAL_SCRIPT = """
const ws = new WebSocket(process.env.ED057_CDP_WS);
const expr = process.env.ED057_CDP_EXPR;
ws.onopen = () => ws.send(JSON.stringify({
  id: 1, method: "Runtime.evaluate",
  params: { expression: expr, returnByValue: true }
}));
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id !== 1) return;
  const value = msg.result && msg.result.result && msg.result.result.value;
  console.log(typeof value === "string" ? value : "");
  ws.close();
  process.exit(typeof value === "string" ? 0 : 1);
};
setTimeout(() => process.exit(1), 10000);
"""


class BlockedError(Exception):
    """Environment/VM missing -> exit 2."""


class StageFailedError(Exception):
    """Assertion mismatch or timeout -> exit 1."""


class ImportCheckError(Exception):
    """Isolated import check could not run or could not be parsed."""


def log(message: str) -> None:
    print(f"[ed057] {message}", flush=True)


def current_system(system: str | None = None) -> str:
    return system or sys.platform


def venv_layout(repo_root: Path, system: str | None = None) -> tuple[Path, Path, Path]:
    if current_system(system).startswith("win"):
        bin_dir = repo_root / ".venv" / "Scripts"
        return bin_dir / "python.exe", bin_dir / "agx.exe", bin_dir
    bin_dir = repo_root / ".venv" / "bin"
    return bin_dir / "python", bin_dir / "agx", bin_dir


def resolve_worktree_backend(
    repo_root: Path, system: str | None = None
) -> tuple[Path, Path]:
    python_path, agx_path, _bin_dir = venv_layout(repo_root, system)
    missing = [
        str(p) for p in (python_path, agx_path)
        if not p.is_file() or (current_system(system) != "win32" and not os.access(p, os.X_OK))
    ]
    if missing:
        raise BlockedError(
            "worktree venv backend missing: "
            + ", ".join(missing)
            + "; create .venv in the current worktree and install this repo "
            "into it (never falls back to a globally installed agx)"
        )
    return python_path, agx_path


def run_import_check(python_path: Path, cwd: Path, env: dict[str, str]) -> tuple[str, str]:
    child_env = dict(env)
    child_env.pop("PYTHONPATH", None)
    child_env.pop("PYTHONHOME", None)
    proc = subprocess.run(
        [str(python_path), "-I", "-c", IMPORT_CHECK_CODE],
        cwd=str(cwd),
        env=child_env,
        capture_output=True,
        text=True,
        timeout=60,
    )
    if proc.returncode != 0:
        raise ImportCheckError(proc.stderr.strip()[-1200:])
    lines = [line.strip() for line in proc.stdout.splitlines() if line.strip()]
    if len(lines) < 2:
        raise ImportCheckError(f"import check output malformed: {proc.stdout!r}")
    return lines[0], lines[1]


def path_is_within(path: Path, root: Path) -> bool:
    return Path(path).resolve().is_relative_to(Path(root).resolve())


def parse_major(version_text: str) -> int | None:
    match = re.search(r"v?(\d+)", version_text or "")
    return int(match.group(1)) if match else None


def find_missing_node_tools(repo_root: Path, system: str | None = None) -> list[str]:
    suffix = ".cmd" if current_system(system).startswith("win") else ""
    bin_dir = repo_root / "desktop" / "node_modules" / ".bin"
    missing = []
    for tool in ("vitest", "vite", "electron", "tsc"):
        if not (bin_dir / f"{tool}{suffix}").exists():
            missing.append(
                f"missing desktop tool {tool} under desktop/node_modules/.bin; "
                "run `cd desktop && npm ci` first"
            )
    return missing


def make_stage_env(
    repo_root: Path,
    run_root: Path,
    stage: str,
    base_env: dict[str, str] | None = None,
    system: str | None = None,
) -> dict[str, str]:
    home = run_root / stage / "home"
    (home / ".agenticx").mkdir(parents=True, exist_ok=True)
    env = dict(os.environ if base_env is None else base_env)
    env["HOME"] = str(home)
    env["AGX_HOME"] = str(home / ".agenticx")
    env["AGENTICX_HOME"] = str(home / ".agenticx")
    if current_system(system).startswith("win"):
        env["USERPROFILE"] = str(home)
        env["APPDATA"] = str(home / "AppData" / "Roaming")
        env["LOCALAPPDATA"] = str(home / "AppData" / "Local")
    _py, _agx, bin_dir = venv_layout(repo_root, system)
    sep = os.pathsep
    env["PATH"] = str(bin_dir) + (sep + env["PATH"] if env.get("PATH") else "")
    return env


def pick_free_port() -> int:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])
    finally:
        sock.close()


def port_is_free(port: int) -> bool:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.bind(("127.0.0.1", port))
        return True
    except OSError:
        return False
    finally:
        sock.close()


def build_window_params(
    window_home: Path, vite_port: int, debug_port: int, electron_bin: str
) -> dict:
    return {
        "vite_env": {"AGX_DEV_PORT": str(vite_port)},
        "electron_env": {
            "AGX_DEV_PORT": str(vite_port),
            "VITE_DEV_SERVER_URL": f"http://localhost:{vite_port}",
        },
        "electron_args": [
            electron_bin,
            ".",
            f"--remote-debugging-port={debug_port}",
            f"--user-data-dir={window_home / 'user-data'}",
        ],
    }


def graphical_session_present(system: str | None = None) -> bool:
    sys_name = current_system(system)
    if sys_name == "darwin":
        return shutil.which("pgrep") is not None and (
            subprocess.run(
                ["pgrep", "-x", "WindowServer"], capture_output=True, timeout=10
            ).returncode
            == 0
        )
    if sys_name.startswith("win"):
        return "Console" in os.environ.get("SESSIONNAME", "")
    return bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))


def check_vm_gate(env: dict[str, str], graphical_ok: bool) -> tuple[bool, list[str]]:
    missing: list[str] = []
    if (env.get("ED057_ISOLATED_VM") or "").strip() != "1":
        missing.append("ED057_ISOLATED_VM is not 1")
    sentinel = (env.get("ED057_VM_SENTINEL") or "").strip()
    run_id = (env.get("ED057_VM_RUN_ID") or "").strip()
    if not sentinel or not run_id:
        missing.append("ED057_VM_SENTINEL/ED057_VM_RUN_ID not set")
    elif not Path(sentinel).is_file() or Path(sentinel).read_text(
        encoding="utf-8", errors="replace"
    ).strip() != run_id:
        missing.append("VM sentinel missing or run id mismatch")
    if not graphical_ok:
        missing.append("no graphical session present")
    return (not missing, missing)


def require_vm(env: dict[str, str] | None = None, system: str | None = None) -> None:
    env = os.environ if env is None else env
    ok, missing = check_vm_gate(env, graphical_session_present(system))
    if not ok:
        raise BlockedError(
            "real-start stages require an isolated graphical VM: " + "; ".join(missing)
        )


def read_stage_token(stage_home: Path) -> str:
    token_path = stage_home / ".agenticx" / "serve.token"
    if not token_path.is_file() or not token_path.read_text(encoding="utf-8").strip():
        raise FileNotFoundError(f"stage serve.token missing or empty: {token_path}")
    return token_path.read_text(encoding="utf-8").strip()


def read_stage_port(stage_home: Path, expected: int | None = None) -> int:
    port_path = stage_home / ".agenticx" / "serve.port"
    if not port_path.is_file():
        raise FileNotFoundError(f"stage serve.port missing: {port_path}")
    port = int(port_path.read_text(encoding="utf-8").strip())
    if expected is not None and port != expected:
        raise ValueError(f"stage port {port} != expected {expected} ({port_path})")
    return port


def build_cleanup_plan(pgids: list[int], ports: list[int]) -> dict:
    return {"pgids": list(pgids), "ports": list(ports)}


def validate_run_root(run_root: Path, tmp_base: Path, repo_root: Path) -> None:
    run_resolved = run_root.resolve()
    base_resolved = tmp_base.resolve()
    repo_resolved = repo_root.resolve()
    if run_resolved == repo_resolved or repo_resolved in run_resolved.parents:
        raise ValueError(f"run root must not be inside the worktree: {run_resolved}")
    if base_resolved not in run_resolved.parents:
        raise ValueError(f"run root must be under temp base {base_resolved}: {run_resolved}")
    if not run_resolved.name.startswith("agx-ed057-"):
        raise ValueError(f"run root name must start with agx-ed057-: {run_resolved}")


def terminate_stage(procs: list[subprocess.Popen], ports: list[int]) -> None:
    for proc in procs:
        if proc.poll() is not None:
            continue
        try:
            if os.name == "posix":
                os.killpg(proc.pid, signal.SIGTERM)
            else:
                proc.terminate()
        except (ProcessLookupError, PermissionError, OSError):
            pass
    deadline = time.time() + 10
    for proc in procs:
        remaining = max(0.0, deadline - time.time())
        try:
            proc.wait(timeout=remaining)
        except subprocess.TimeoutExpired:
            try:
                if os.name == "posix":
                    os.killpg(proc.pid, signal.SIGKILL)
                else:
                    proc.kill()
            except (ProcessLookupError, PermissionError, OSError):
                pass
            proc.wait(timeout=10)
    for port in ports:
        if not port_is_free(port):
            raise StageFailedError(f"port still occupied after cleanup: {port}")
        log(f"cleanup port released: {port}")


def run_logged(
    cmd: list[str],
    cwd: Path,
    env: dict[str, str] | None = None,
    timeout: int = 600,
    stage: str = "",
) -> subprocess.CompletedProcess:
    log(f"stage={stage} run: {' '.join(cmd)} (cwd={cwd})")
    proc = subprocess.run(
        cmd, cwd=str(cwd), env=env, capture_output=True, text=True, timeout=timeout
    )
    log(f"stage={stage} exit={proc.returncode}")
    if proc.returncode != 0:
        tail = (proc.stderr or proc.stdout or "").strip()[-2000:]
        raise StageFailedError(f"command failed ({proc.returncode}): {' '.join(cmd)}\n{tail}")
    return proc


def http_get(url: str, headers: dict[str, str] | None = None, timeout: float = 2.0):
    request = urllib.request.Request(url, headers=headers or {})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.status, response.read().decode("utf-8", errors="replace")


def wait_for_health(base_url: str, timeout_s: int, token: str | None = None) -> None:
    deadline = time.time() + timeout_s
    headers = {"x-agx-desktop-token": token} if token else {}
    while time.time() < deadline:
        try:
            status, body = http_get(f"{base_url}/api/health", timeout=2.0)
            if status == 200 and json.loads(body).get("status") == "ok":
                for path, key in (
                    ("/api/session", None),
                    ("/api/avatars", "avatars"),
                    ("/api/sessions", "sessions"),
                ):
                    st, payload = http_get(f"{base_url}{path}", headers=headers, timeout=5.0)
                    if st != 200:
                        raise StageFailedError(f"{path} returned {st}")
                    data = json.loads(payload)
                    if key is not None and not isinstance(data.get(key), list):
                        raise StageFailedError(f"{path} missing list field {key}")
                    log(f"probe ok: GET {path} -> 200")
                return
        except StageFailedError:
            raise
        except Exception:
            time.sleep(POLL_INTERVAL_S)
    raise StageFailedError(f"backend not ready within {timeout_s}s: {base_url}")


def preflight(
    repo_root: Path, run_root: Path, system: str | None = None
) -> tuple[Path, Path, dict[str, str]]:
    problems = find_missing_node_tools(repo_root, system)
    node = shutil.which("node")
    if node is None:
        problems.append("node not found on PATH; install Node >=22 in this worktree environment")
    else:
        out = subprocess.run([node, "--version"], capture_output=True, text=True, timeout=30)
        major = parse_major(out.stdout)
        if major is None or major < NODE_MIN_MAJOR:
            problems.append(f"node major {out.stdout.strip()!r} < {NODE_MIN_MAJOR}")
    python_path = agx_path = None
    try:
        python_path, agx_path = resolve_worktree_backend(repo_root, system)
    except BlockedError as exc:
        problems.append(str(exc))
    if problems:
        raise BlockedError("\n".join(problems))
    assert python_path is not None and agx_path is not None
    neutral_env = make_stage_env(repo_root, run_root, "preflight")
    neutral_cwd = Path(neutral_env["HOME"])
    try:
        version, file = run_import_check(python_path, neutral_cwd, neutral_env)
    except (ImportCheckError, subprocess.TimeoutExpired) as exc:
        raise BlockedError(f"isolated import check failed: {exc}") from exc
    ver = tuple(int(p) for p in version.split(".")[:2] if p.isdigit())
    if ver < PYTHON_MIN:
        raise BlockedError(f"venv python {version} < {PYTHON_MIN}")
    if not path_is_within(Path(file), repo_root):
        raise BlockedError(
            f"agenticx.__file__ outside worktree: {file} (worktree={repo_root.resolve()})"
        )
    log(f"preflight ok: python={version} agenticx={file}")
    return python_path, agx_path, neutral_env


def stage_host(repo_root: Path, run_root: Path, python_path: Path, capabilities: list[str]) -> None:
    system = "win32" if sys.platform.startswith("win") else sys.platform
    suffix = ".cmd" if system.startswith("win") else ""
    desktop = repo_root / "desktop"
    host_env = make_stage_env(repo_root, run_root, "host")
    run_logged(["npm", "run", "build"], cwd=desktop, env=host_env, timeout=BUILD_TIMEOUT_S, stage="build")
    for rel in (
        "dist/index.html",
        "dist-electron/main.js",
        "dist-electron/preload.js",
        "dist-electron/splash.html",
    ):
        artifact = desktop / rel
        if not artifact.is_file() or artifact.stat().st_size == 0:
            raise StageFailedError(f"build artifact missing/empty: {artifact}")
    log("stage=build artifacts ok")
    capabilities.append("build")

    run_logged(
        [str(python_path), "-m", "pytest",
         "tests/test_ed057_desktop_harness.py", "tests/utils/test_agx_home.py", "-q"],
        cwd=repo_root, env=host_env, timeout=SCRIPT_TEST_TIMEOUT_S, stage="script-tests",
    )
    capabilities.append("script-tests")

    proc = run_logged(["npm", "test"], cwd=desktop, env=host_env, timeout=DESKTOP_TEST_TIMEOUT_S, stage="desktop-tests")
    summary = [ln for ln in (proc.stdout or "").splitlines() if "Test Files" in ln]
    if not summary or "passed" not in summary[-1] or "failed" in summary[-1]:
        raise StageFailedError(f"vitest summary not clean: {summary[-1:]!r}")
    run_logged(
        ["npx", "vitest", "run", "tests/agx-home.test.ts", "tests/local-backend-startup.test.ts"],
        cwd=desktop, env=host_env, timeout=DESKTOP_TEST_TIMEOUT_S, stage="desktop-tests",
    )
    log(f"vitest marker: {desktop / 'node_modules' / '.bin' / ('vitest' + suffix)}")
    capabilities.append("desktop-tests")


def probe_backend_direct(
    repo_root: Path, run_root: Path, agx_path: Path, capabilities: list[str]
) -> int:
    require_vm()
    env = make_stage_env(repo_root, run_root, "backend")
    home = Path(env["HOME"])
    for name in ("serve.port", "serve.token"):
        if (home / ".agenticx" / name).exists():
            raise StageFailedError(f"stale {name} in fresh backend stage home: {home}")
    port = pick_free_port()
    log_path = run_root / "backend-serve.log"
    proc = None
    with open(log_path, "wb") as log_file:
        proc = subprocess.Popen(
            [str(agx_path), "serve", "--host", "127.0.0.1", "--port", str(port)],
            cwd=str(repo_root), env=env, stdout=log_file, stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        try:
            token = None
            deadline = time.time() + BACKEND_READY_TIMEOUT_S
            while time.time() < deadline and token is None:
                try:
                    token = read_stage_token(home)
                except FileNotFoundError:
                    time.sleep(POLL_INTERVAL_S)
            if token is None:
                raise StageFailedError("backend serve.token never appeared in stage home")
            recorded = read_stage_port(home, expected=port)
            log(f"backend-direct port file matches: {recorded}")
            wait_for_health(f"http://127.0.0.1:{port}", BACKEND_READY_TIMEOUT_S, token=token)
        finally:
            terminate_stage([proc], [port])
    capabilities.append("backend-http")
    log(f"backend-direct stage done, port recorded: {port}")
    return port


def _cdp_evaluate(ws_url: str, expr: str) -> str:
    node = shutil.which("node")
    if node is None:
        raise StageFailedError("node not found for CDP evaluate")
    env = dict(os.environ)
    env["ED057_CDP_WS"] = ws_url
    env["ED057_CDP_EXPR"] = expr
    proc = subprocess.run(
        [node, "--input-type=module", "-e", CDP_EVAL_SCRIPT],
        env=env, capture_output=True, text=True, timeout=30,
    )
    if proc.returncode != 0:
        raise StageFailedError(f"CDP evaluate failed: {proc.stderr.strip()[-1000:]}")
    return proc.stdout.strip()


def _business_ready(value: str) -> bool:
    parts = value.split("|")
    if len(parts) != 7:
        return False
    title, ready, has_app, has_shell, has_marker, visibility, err = parts
    return (
        title == "Near"
        and ready == "complete"
        and has_app == "1"
        and has_shell == "1"
        and has_marker == "1"
        and visibility == "visible"
        and err == "OK"
    )


def probe_window(
    repo_root: Path, run_root: Path, capabilities: list[str], direct_port: int | None
) -> None:
    require_vm()
    env = make_stage_env(repo_root, run_root, "window")
    home = Path(env["HOME"])
    for name in ("serve.port", "serve.token"):
        if (home / ".agenticx" / name).exists():
            raise StageFailedError(f"stale {name} in fresh window stage home: {home}")
    vite_port = pick_free_port()
    debug_port = pick_free_port()
    while debug_port == vite_port:
        debug_port = pick_free_port()
    desktop = repo_root / "desktop"
    suffix = ".cmd" if sys.platform.startswith("win") else ""
    vite_bin = str(desktop / "node_modules" / ".bin" / f"vite{suffix}")
    electron_bin = str(desktop / "node_modules" / ".bin" / f"electron{suffix}")
    params = build_window_params(home, vite_port, debug_port, electron_bin)
    (home / "user-data").mkdir(parents=True, exist_ok=True)
    vite_env = dict(env)
    vite_env.pop("VITE_DEV_SERVER_URL", None)
    vite_env.update(params["vite_env"])
    electron_env = dict(env)
    electron_env.update(params["electron_env"])

    vite_proc = subprocess.Popen(
        [vite_bin, "--port", str(vite_port), "--strictPort"],
        cwd=str(desktop), env=vite_env,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
    )
    electron_proc = None
    backend_port: int | None = None
    try:
        deadline = time.time() + VITE_READY_TIMEOUT_S
        while True:
            try:
                status, body = http_get(f"http://localhost:{vite_port}/", timeout=2.0)
                if status == 200 and "<title>Near</title>" in body and 'id="root"' in body:
                    break
            except Exception:
                pass
            if time.time() >= deadline:
                raise StageFailedError("vite not ready in time")
            time.sleep(POLL_INTERVAL_S)

        electron_proc = subprocess.Popen(
            params["electron_args"], cwd=str(desktop), env=electron_env,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
        )
        cdp_deadline = time.time() + CDP_CONNECT_TIMEOUT_S
        targets = None
        while time.time() < cdp_deadline:
            try:
                _st, payload = http_get(f"http://127.0.0.1:{debug_port}/json/list", timeout=2.0)
                targets = json.loads(payload)
                break
            except Exception:
                time.sleep(POLL_INTERVAL_S)
        if targets is None:
            raise StageFailedError("CDP endpoint never responded")
        expected_prefix = f"http://localhost:{vite_port}"
        deadline = time.time() + WINDOW_READY_TIMEOUT_S
        ready_count = 0
        while time.time() < deadline:
            _st, payload = http_get(f"http://127.0.0.1:{debug_port}/json/list", timeout=2.0)
            target = next(
                (t for t in json.loads(payload)
                 if t.get("type") == "page" and t.get("title") == "Near"
                 and str(t.get("url", "")).startswith(expected_prefix)),
                None,
            )
            if target is not None:
                value = _cdp_evaluate(str(target["webSocketDebuggerUrl"]), BUSINESS_UI_EXPR)
                if _business_ready(value):
                    ready_count += 1
                    log(f"window business-ui ready ({ready_count}/2): {value}")
                    if ready_count >= 2:
                        break
                else:
                    ready_count = 0
                    log(f"window not ready yet: {value}")
            time.sleep(1.0)
        else:
            raise StageFailedError("window business UI not ready in time")

        token = read_stage_token(home)
        backend_port = read_stage_port(home)
        port = backend_port
        if direct_port is not None and port == direct_port:
            log("window port equals direct port by coincidence; evidence stays stage-local")
        log(f"window backend port from stage home: {port}")
        wait_for_health(f"http://127.0.0.1:{port}", BACKEND_READY_TIMEOUT_S, token=token)
    finally:
        procs = [p for p in (electron_proc, vite_proc) if p is not None]
        # Backend port is only verified released; processes are stopped
        # solely via the recorded Popen objects above, never by port.
        cleanup_ports = [vite_port, debug_port]
        if backend_port is not None and backend_port not in cleanup_ports:
            cleanup_ports.append(backend_port)
        terminate_stage(procs, cleanup_ports)
    capabilities.append("electron-window")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="ED-057 desktop verification harness")
    parser.add_argument("--stage", choices=["host", "backend", "window", "all"], default="all")
    parser.add_argument("--impl", default="待用户指定")
    parser.add_argument("--verifier", default="待用户指定")
    args = parser.parse_args(argv)

    requested_stage = args.stage
    actual_command = f"python3 scripts/verify-ed057-desktop.py --stage {requested_stage}"
    repo_root = Path.cwd().resolve()
    capabilities: list[str] = []
    completed_stages: list[str] = []
    status = "blocked"
    overall_status = "blocked"
    stage_status = "blocked"
    reason = "not run"
    exit_code = 2
    commit = ""
    runtime_ref = ""
    direct_port: int | None = None
    run_root: Path | None = None
    try:
        run_root = Path(tempfile.mkdtemp(prefix="agx-ed057-"))
        validate_run_root(run_root, Path(tempfile.gettempdir()), repo_root)
        commit = subprocess.run(
            ["git", "rev-parse", "HEAD"], cwd=str(repo_root),
            capture_output=True, text=True, timeout=30,
        ).stdout.strip()
        python_path, agx_path, neutral_env = preflight(repo_root, run_root)
        version_out = subprocess.run(
            [str(agx_path), "--version"], cwd=str(run_root), env=neutral_env,
            capture_output=True, text=True, timeout=60,
        ).stdout.strip().splitlines()
        runtime_ref = version_out[0] if version_out else ""
        if requested_stage in ("host", "all"):
            stage_host(repo_root, run_root, python_path, capabilities)
            completed_stages.append("host")
        if requested_stage in ("backend", "all"):
            direct_port = probe_backend_direct(repo_root, run_root, agx_path, capabilities)
            completed_stages.append("backend")
        if requested_stage in ("window", "all"):
            probe_window(repo_root, run_root, capabilities, direct_port)
            completed_stages.append("window")
        stage_status = "passed"
        if requested_stage == "all" and completed_stages == ["host", "backend", "window"]:
            status = "passed"
            overall_status = "passed"
            reason = "all stages passed"
            exit_code = 0
        else:
            # A single requested stage may succeed locally (exit 0) but it
            # never satisfies the whole ED-057 item.
            status = "blocked"
            overall_status = "blocked"
            reason = (
                f"partial stage '{requested_stage}' completed; "
                "overall ED-057 requires --stage all"
            )
            exit_code = 0
    except BlockedError as exc:
        status = overall_status = stage_status = "blocked"
        reason, exit_code = str(exc).splitlines()[0], 2
        log(f"BLOCKED: {exc}")
    except (StageFailedError, subprocess.TimeoutExpired) as exc:
        status = overall_status = stage_status = "failed"
        reason, exit_code = str(exc).splitlines()[0], 1
        log(f"FAILED: {exc}")
    except Exception as exc:  # noqa: BLE001 - evidence line must still be emitted
        status = overall_status = stage_status = "failed"
        reason, exit_code = f"{type(exc).__name__}: {exc}", 1
        log(f"FAILED (unexpected): {exc!r}")
    finally:
        if run_root is not None:
            try:
                validate_run_root(run_root, Path(tempfile.gettempdir()), repo_root)
                shutil.rmtree(run_root)
            except Exception as exc:  # noqa: BLE001 - cleanup failure must surface in evidence
                log(f"cleanup of run root failed: {exc}")
                if exit_code == 0:
                    status = overall_status = stage_status = "failed"
                    reason, exit_code = f"cleanup failed: {exc}", 1
    evidence = {
        "id": "ED-057",
        "commit": commit,
        "plan": "2026-12-15-ed-057-desktop-build.plan.md",
        "impl": args.impl,
        "verifier": args.verifier,
        "command": actual_command,
        "stage": requested_stage,
        "completed_stages": completed_stages,
        "stage_status": stage_status,
        "overall_status": overall_status,
        "stdout_file": "stdout.log",
        "status": status,
        "reason": reason,
        "runtime_ref": runtime_ref,
        "version": commit,
        "platform": sys.platform,
        "capabilities": capabilities,
        "sample_ref": "stdout.log",
    }
    print(json.dumps(evidence, ensure_ascii=False), flush=True)
    return exit_code


if __name__ == "__main__":
    sys.exit(main())

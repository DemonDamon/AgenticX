#!/usr/bin/env python3
"""ED-058 offline packaging-config verification (batch-1 offline slice).

Verifies, from config/code text only: the electron-builder Windows/NSIS
shape actually written in the default and signing configs (artifact
name, NSIS target, install-mode keys that are literally set, backend
extraResources), and that nothing wires electron-updater auto-install.
Standard library only; never builds, installs, uninstalls, or touches
the network.

Install-mode keys are electron-builder NsisOptions names. Only keys
present in the config text are reported. Absent keys are not filled
with builder defaults — those modes stay an onsite observation.

A passing run is NOT an ED-058 pass: onsite clean install / overwrite
upgrade / uninstall evidence (plan sections 5.1/6) stays blocked pending
a Windows environment. Overall status therefore always reports blocked;
exit 0 means only that the offline config assertions held. An offline
NSIS build that cannot run is reported under build_feasibility, not as
an onsite pass.

Author: Damon Li
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

EXPECTED_ARTIFACT = "${productName}-${version}-win-x64.${ext}"
# Real NsisOptions install-mode fields. Do not invent aliases
# (perUser, assisted, uninstallDeletesData, ...).
INSTALL_MODE_KEYS = (
    "oneClick",
    "perMachine",
    "selectPerMachineByDefault",
    "allowElevation",
    "allowToChangeInstallationDirectory",
    "deleteAppDataOnUninstall",
)
MANUAL_NOTICE_TEXT = "请手动下载并安装，不会自动替换当前版本"
NETWORK_STEPS = [
    "packaging/build_windows_installer.ps1 runs `npm ci` (registry/cache dependent)",
    "packaging/build_windows_installer.ps1 pip-installs pyinstaller and the project "
    "[desktop-runtime] extras (network dependent)",
    "packaging/build_windows_installer.ps1 runs `go build` for the wechat sidecar "
    "(module download possible)",
]
_CI_FORBIDDEN = ("msiexec", "electron-updater", "autoUpdater", "uninstall")


def log(message: str) -> None:
    print(f"[ed058] {message}", flush=True)


def _check(check_id: str, ok: bool, detail: str) -> dict:
    return {"id": check_id, "ok": bool(ok), "detail": detail}


def _top_level_section(text: str, name: str) -> str:
    """Return the body lines under a top-level YAML key (text-level)."""
    out: list[str] = []
    collecting = False
    for line in text.splitlines():
        if re.match(rf"^{re.escape(name)}:\s*(#.*)?$", line):
            collecting = True
            continue
        if collecting and re.match(r"^[A-Za-z][\w-]*:\s*(#.*)?$", line):
            break
        if collecting:
            out.append(line)
    return "\n".join(out)


def _job_section(text: str, name: str) -> str:
    """Return a GitHub Actions job body (two-space job key, text-level)."""
    out: list[str] = []
    collecting = False
    for line in text.splitlines():
        if re.match(rf"^  {re.escape(name)}:\s*(#.*)?$", line):
            collecting = True
            continue
        if collecting and re.match(r"^  [A-Za-z][\w-]*:\s*", line):
            break
        if collecting:
            out.append(line)
    return "\n".join(out)


def _section_value(section: str, key: str) -> str | None:
    match = re.search(rf"(?m)^\s*{re.escape(key)}:\s*([^#\n]*?)\s*$", section)
    if match is None:
        return None
    value = match.group(1).strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        value = value[1:-1]
    return value


def _assigned_keys(section: str, keys: tuple[str, ...]) -> dict[str, str]:
    found: dict[str, str] = {}
    for key in keys:
        value = _section_value(section, key)
        if value is not None:
            found[key] = value
    return found


def present_install_mode_keys(text: str) -> dict[str, str]:
    """Install-mode keys literally set under top-level nsis: or win:.

    Keys that are absent are omitted. Builder defaults are never inserted.
    """
    found: dict[str, str] = {}
    for section_name in ("nsis", "win"):
        found.update(_assigned_keys(_top_level_section(text, section_name), INSTALL_MODE_KEYS))
    return found


def _has_nsis_target(win: str) -> bool:
    if re.search(r"(?m)^\s*-\s*nsis\s*(#.*)?$", win):
        return True
    return _section_value(win, "target") == "nsis"


def _has_backend_extra_resource(win: str) -> bool:
    return "bundled-backend/win-amd64" in win and "to: backend" in win


def _has_sidecar_extra_resource(win: str) -> bool:
    return "bundled-sidecar/win-amd64" in win and "to: sidecar" in win


def _has_publish_key(text: str) -> bool:
    return re.search(r"(?m)^[ \t]*publish:\s*", text) is not None


def _no_auto_install(text: str) -> bool:
    return (
        "electron-updater" not in text
        and "autoUpdater" not in text
        and not _has_publish_key(text)
    )


def _install_mode_detail(present: dict[str, str]) -> str:
    looked = ", ".join(INSTALL_MODE_KEYS)
    if not present:
        return (
            "no explicit NsisOptions install-mode keys "
            f"({looked}); absent keys are not defaulted — onsite must observe"
        )
    shown = ", ".join(f"{key}={value}" for key, value in present.items())
    return f"explicit install-mode keys present: {shown}"


def verify_default_config(text: str) -> list[dict]:
    win = _top_level_section(text, "win")
    nsis = _top_level_section(text, "nsis")
    present = present_install_mode_keys(text)
    return [
        _check(
            "W-artifact-name",
            _section_value(win, "artifactName") == EXPECTED_ARTIFACT,
            f"win.artifactName must be {EXPECTED_ARTIFACT}",
        ),
        _check(
            "W-target-nsis",
            _has_nsis_target(win),
            "win target must be nsis",
        ),
        _check(
            "W-backend-extraresource",
            _has_backend_extra_resource(win),
            "win.extraResources must stage bundled-backend/win-amd64 as backend",
        ),
        _check(
            "W-sidecar-extraresource",
            _has_sidecar_extra_resource(win),
            "default win.extraResources must stage bundled-sidecar/win-amd64 as sidecar",
        ),
        _check(
            "W-no-nsis-section",
            nsis.strip() == "",
            "default config must not add an explicit nsis: block (install mode is unset)",
        ),
        _check(
            "W-install-mode-unset",
            present == {},
            _install_mode_detail(present),
        ),
        _check(
            "W-no-publish-or-updater",
            _no_auto_install(text),
            "default builder config must not set publish: or electron-updater/autoUpdater",
        ),
    ]


def verify_signing_config(text: str) -> list[dict]:
    win = _top_level_section(text, "win")
    nsis = _top_level_section(text, "nsis")
    present = present_install_mode_keys(text)
    return [
        _check(
            "S-artifact-name",
            _section_value(win, "artifactName") == EXPECTED_ARTIFACT,
            f"signing win.artifactName must be {EXPECTED_ARTIFACT}",
        ),
        _check(
            "S-target-nsis",
            _has_nsis_target(win),
            "signing win target must be nsis",
        ),
        _check(
            "S-backend-extraresource",
            _has_backend_extra_resource(win),
            "signing win.extraResources must stage bundled-backend/win-amd64 as backend",
        ),
        _check(
            "S-sidecar-not-configured",
            "bundled-sidecar/" not in win,
            "signing yml win block does not map bundled-sidecar "
            "(Windows packager selects the default yml, not this file)",
        ),
        _check(
            "S-no-nsis-section",
            nsis.strip() == "",
            "signing config must not add an explicit nsis: block",
        ),
        _check(
            "S-install-mode-unset",
            present == {},
            _install_mode_detail(present),
        ),
        _check(
            "S-no-publish-or-updater",
            _no_auto_install(text),
            "signing builder config must not set publish: or electron-updater/autoUpdater",
        ),
    ]


def verify_package_json(package_json: Path) -> list[dict]:
    if not package_json.is_file():
        return [_check("R-package-json", False, f"missing: {package_json}")]
    try:
        data = json.loads(package_json.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return [_check("R-package-json", False, f"unreadable package.json: {exc}")]
    deps: dict = {}
    for field in ("dependencies", "devDependencies"):
        value = data.get(field)
        if isinstance(value, dict):
            deps.update(value)
    scripts = data.get("scripts") if isinstance(data.get("scripts"), dict) else {}
    build_win = str(scripts.get("build:win", ""))
    build_bundled = str(scripts.get("build:win:bundled", ""))
    return [
        _check(
            "R-package-name-version",
            data.get("productName") == "Near" and bool(data.get("version")),
            "package.json productName must be Near with a version (artifact naming input)",
        ),
        _check(
            "R-win-build-scripts",
            "electron-builder" in build_win
            and "--win" in build_win
            and "build_windows_installer.ps1" in build_bundled,
            "build:win must call electron-builder --win and "
            "build:win:bundled must call build_windows_installer.ps1",
        ),
        _check(
            "R-no-auto-updater-dep",
            "electron-updater" not in deps,
            "no electron-updater dependency: Windows upgrade is a manual NSIS overwrite (ED-060 seam)",
        ),
    ]


def _read(log_missing: list[dict], check_id: str, path: Path) -> str:
    if not path.is_file():
        log_missing.append(_check(check_id, False, f"missing: {path}"))
        return ""
    return path.read_text(encoding="utf-8", errors="replace")


def _windows_ci_ok(workflow: str) -> bool:
    if not workflow:
        return False
    for job_name in ("build-tag-windows", "build-dispatch-windows"):
        body = _job_section(workflow, job_name)
        if "windows-2022" not in body:
            return False
        if "build_windows_installer.ps1" not in body:
            return False
        if "Near-*-win-x64.exe" not in body:
            return False
        if "win-unpacked/resources/backend/agx-server.exe" not in body:
            return False
        if "agx-wechat-sidecar.exe" not in body:
            return False
        if "_internal" not in body:
            return False
        if any(token in body for token in _CI_FORBIDDEN):
            return False
    return True


def verify_repo(repo_root: Path) -> dict:
    desktop = repo_root / "desktop"
    missing: list[dict] = []
    default_text = _read(missing, "W-config-readable", desktop / "electron-builder.yml")
    signing_text = _read(
        missing, "S-config-readable", desktop / "electron-builder.signing.yml"
    )
    checks: list[dict] = []
    if default_text:
        checks.extend(verify_default_config(default_text))
    if signing_text:
        checks.extend(verify_signing_config(signing_text))
    checks.extend(missing)
    checks.extend(verify_package_json(desktop / "package.json"))

    version_check = desktop / "src" / "update" / "version-check.ts"
    vc_text = (
        version_check.read_text(encoding="utf-8", errors="replace")
        if version_check.is_file()
        else ""
    )
    checks.append(
        _check(
            "R-manual-download-notice",
            "MANUAL_DOWNLOAD_ONLY_NOTICE" in vc_text and MANUAL_NOTICE_TEXT in vc_text,
            "version-check must state manual-download-only updates (no auto-replace)",
        )
    )

    after_pack = desktop / "scripts" / "after-pack.js"
    ap_text = after_pack.read_text(encoding="utf-8", errors="replace") if after_pack.is_file() else ""
    checks.append(
        _check(
            "R-afterpack-backend-guard",
            "verify-bundled-backend" in ap_text,
            "afterPack must run the bundled-backend verifier (no backend-less NSIS pack)",
        )
    )

    backend_verifier = desktop / "scripts" / "verify-bundled-backend.js"
    bv_text = (
        backend_verifier.read_text(encoding="utf-8", errors="replace")
        if backend_verifier.is_file()
        else ""
    )
    checks.append(
        _check(
            "R-win-backend-verifier",
            'platform === "win32"' in bv_text
            and "agx-server.exe" in bv_text
            and "_internal" in bv_text,
            "verify-bundled-backend.js must require agx-server.exe and _internal on win32",
        )
    )

    build_ps1 = repo_root / "packaging" / "build_windows_installer.ps1"
    ps1_text = (
        build_ps1.read_text(encoding="utf-8", errors="replace") if build_ps1.is_file() else ""
    )
    checks.append(
        _check(
            "R-win-packager-script",
            "SKIP_BACKEND" in ps1_text
            and "bundled-backend" in ps1_text
            and "win-amd64" in ps1_text
            and "npm ci" in ps1_text
            and "--win" in ps1_text
            and "--x64" in ps1_text
            and "--publish never" in ps1_text
            and "CSC_IDENTITY_AUTO_DISCOVERY" in ps1_text
            and "electron-builder.signing.yml" not in ps1_text
            and "electron-updater" not in ps1_text,
            "build_windows_installer.ps1 must build NSIS via the default config "
            "with --publish never and no signing-yml switch",
        )
    )

    workflow = repo_root / ".github" / "workflows" / "build-desktop.yml"
    wf_text = workflow.read_text(encoding="utf-8", errors="replace") if workflow.is_file() else ""
    checks.append(
        _check(
            "R-ci-windows-build-only",
            _windows_ci_ok(wf_text),
            "CI windows-2022 jobs must build and upload the NSIS exe and contain no install/uninstall steps",
        )
    )

    config_status = (
        "passed"
        if checks and all(c["ok"] for c in checks)
        else "failed"
    )
    return {"checks": checks, "config_status": config_status}


def _dir_has_payload(path: Path) -> bool:
    if not path.is_dir():
        return False
    return any(child.name != ".gitkeep" for child in path.iterdir())


def _syntax_ok(path: Path, argv: list[str]) -> bool | None:
    if shutil.which(argv[0]) is None:
        return None
    proc = subprocess.run(
        [*argv, str(path)], capture_output=True, text=True, timeout=60
    )
    return proc.returncode == 0


def _ps1_syntax_ok(path: Path) -> bool | None:
    """Parse-only. Does not execute build_windows_installer.ps1."""
    if shutil.which("pwsh") is None:
        return None
    quoted = str(path).replace("'", "''")
    command = (
        "$errs=$null; $tokens=$null; "
        f"[void][System.Management.Automation.Language.Parser]::ParseFile('{quoted}', [ref]$tokens, [ref]$errs); "
        "if ($errs -and @($errs).Count -gt 0) { exit 1 } else { exit 0 }"
    )
    proc = subprocess.run(
        ["pwsh", "-NoProfile", "-NonInteractive", "-Command", command],
        capture_output=True,
        text=True,
        timeout=60,
        env=os.environ.copy(),
    )
    return proc.returncode == 0


def probe_build_feasibility(repo_root: Path) -> dict:
    desktop = repo_root / "desktop"
    present: list[str] = []
    missing: list[str] = []
    if sys.platform != "win32":
        missing.append(
            f"host platform is {sys.platform}, not win32; "
            "build_windows_installer.ps1 requires a Windows host with vswhere.exe and cl.exe (MSVC)"
        )
    else:
        present.append("Windows host")
    if shutil.which("node"):
        present.append("node on PATH")
    else:
        missing.append("node not on PATH")
    if shutil.which("pwsh"):
        present.append("pwsh on PATH")
    else:
        missing.append("pwsh not on PATH (build_windows_installer.ps1 is the packager entry)")
    if shutil.which("go"):
        present.append("go on PATH")
    else:
        missing.append("go not on PATH (script builds agx-wechat-sidecar.exe)")
    builder_bin = desktop / "node_modules" / ".bin" / "electron-builder"
    if builder_bin.exists():
        present.append("desktop/node_modules/.bin/electron-builder")
    else:
        missing.append(
            "electron-builder bin missing (desktop/node_modules absent; "
            "build_windows_installer.ps1 Step 4 runs `npm ci`)"
        )
    backend_exe = desktop / "bundled-backend" / "win-amd64" / "agx-server.exe"
    backend_internal = desktop / "bundled-backend" / "win-amd64" / "_internal"
    if backend_exe.is_file() and backend_internal.is_dir():
        present.append("staged win-amd64 bundled backend (agx-server.exe + _internal)")
    else:
        missing.append(
            "staged win-amd64 bundled backend missing (bundled-backend/win-amd64 "
            "agx-server.exe/_internal; afterPack verifier would fail the pack)"
        )
    sidecar_stage = desktop / "bundled-sidecar" / "win-amd64"
    if _dir_has_payload(sidecar_stage):
        present.append("staged bundled-sidecar/win-amd64")
    else:
        missing.append(
            "desktop/bundled-sidecar/win-amd64 has no payload "
            "(only missing or .gitkeep; default electron-builder.yml "
            "win.extraResources maps it to sidecar)"
        )
    dist_exe = repo_root / "packaging" / "dist" / "win-amd64" / "agx-server" / "agx-server.exe"
    if dist_exe.is_file():
        present.append("packaging/dist/win-amd64 backend (SKIP_BACKEND reuse possible)")
    else:
        missing.append(
            "packaging/dist/win-amd64 agx-server.exe missing (SKIP_BACKEND=1 path unusable)"
        )
    venv_python = repo_root / "packaging" / ".venv-packaging" / "Scripts" / "python.exe"
    if venv_python.is_file():
        present.append("Windows packaging venv (Scripts/python.exe)")
    else:
        missing.append(
            "Windows packaging venv missing (build_windows_installer.ps1 expects "
            "packaging/.venv-packaging/Scripts/python.exe and would pip-install "
            "pyinstaller + [desktop-runtime] from the network)"
        )
    syntax: dict[str, bool | None] = {}
    ps1 = repo_root / "packaging" / "build_windows_installer.ps1"
    if ps1.is_file():
        syntax["packaging/build_windows_installer.ps1"] = _ps1_syntax_ok(ps1)
    for rel in (
        "desktop/scripts/after-pack.js",
        "desktop/scripts/verify-bundled-backend.js",
    ):
        target = repo_root / rel
        if target.is_file():
            syntax[rel] = _syntax_ok(target, ["node", "--check"])
    return {
        "feasible": not missing,
        "present": present,
        "missing": missing,
        "syntax": syntax,
        "network_steps": list(NETWORK_STEPS),
        "note": "read-only probe; no NSIS build attempted in the offline slice",
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="ED-058 offline Windows/NSIS packaging-config verification"
    )
    parser.add_argument("--repo-root", default=".")
    parser.add_argument("--impl", default="待用户指定")
    parser.add_argument("--verifier", default="待用户指定")
    args = parser.parse_args(argv)

    repo_root = Path(args.repo_root).resolve()
    actual_command = (
        f"python3 scripts/verify-ed058-windows-packaging.py --repo-root {args.repo_root}"
    )
    commit = ""
    proc = subprocess.run(
        ["git", "rev-parse", "HEAD"],
        cwd=str(repo_root),
        capture_output=True,
        text=True,
        timeout=30,
    )
    if proc.returncode == 0:
        commit = proc.stdout.strip()

    report = verify_repo(repo_root)
    feasibility = probe_build_feasibility(repo_root)
    config_status = report["config_status"]

    required_missing = any(
        (not c["ok"]) and c["detail"].startswith("missing:")
        for c in report["checks"]
    )
    if config_status == "passed":
        exit_code = 0
        if feasibility["feasible"]:
            reason = (
                "offline packaging-config verification passed; onsite clean "
                "install/overwrite-upgrade/uninstall remains blocked pending a "
                "Windows environment (windows-env-missing signing-unobserved)"
            )
        else:
            reason = (
                "offline packaging-config verification passed; offline NSIS build "
                "blocked (see build_feasibility.missing); onsite clean install/"
                "overwrite-upgrade/uninstall remains blocked pending a Windows "
                "environment (windows-env-missing signing-unobserved)"
            )
    elif required_missing:
        exit_code = 2
        reason = "required packaging files missing; see checks (offline slice blocked)"
    else:
        exit_code = 1
        reason = "offline packaging-config assertion failed; see checks"

    for failed in (c for c in report["checks"] if not c["ok"]):
        log(f"FAIL {failed['id']}: {failed['detail']}")
    log(f"config_status={config_status} build_feasible={feasibility['feasible']}")

    evidence = {
        "id": "ED-058",
        "commit": commit,
        "plan": "2026-12-15-ed-058-windows-install.plan.md",
        "impl": args.impl,
        "verifier": args.verifier,
        "command": actual_command,
        "scope": "offline-config-only",
        "config_status": config_status,
        "checks": report["checks"],
        "build_feasibility": feasibility,
        "overall_status": "blocked",
        "status": "blocked",
        "reason": reason,
        "platform": sys.platform,
        "sample_ref": "none-offline-slice",
    }
    print(json.dumps(evidence, ensure_ascii=False), flush=True)
    return exit_code


if __name__ == "__main__":
    sys.exit(main())

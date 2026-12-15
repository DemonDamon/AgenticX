#!/usr/bin/env python3
"""ED-059 offline packaging-config verification (batch-1 offline slice).

Verifies, from config/code text only: the default unsigned and the
CI-selected signed electron-builder macOS shapes (artifact naming with
arch, DMG drag-to-/Applications install form, identity/notarize
settings), the manual-download-only upgrade procedure evidence, and a
read-only offline-build feasibility probe. Standard library only;
never builds, mounts, installs, launches, or touches the network.

A passing run is NOT an ED-059 pass: onsite per-arch install /
overwrite-upgrade / uninstall evidence (plan sections 5.1/6) stays
blocked pending a coordinator-supervised onsite window. Overall
status therefore always reports blocked; exit 0 means only that the
offline config assertions held.

Author: Damon Li
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

EXPECTED_ARTIFACT = "${productName}-${version}-${arch}.${ext}"
EXPECTED_ENTITLEMENTS = "scripts/mac/entitlements.mac.plist"
MANUAL_NOTICE_TEXT = "请手动下载并安装，不会自动替换当前版本"
NETWORK_STEPS = [
    "packaging/build_dmg.sh runs `npm ci` (registry/cache dependent)",
    "packaging/build_backend.sh pip-installs pyinstaller and the project "
    "[desktop-runtime] extras (network dependent)",
]


def log(message: str) -> None:
    print(f"[ed059] {message}", flush=True)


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
        if collecting and re.match(r"^[A-Za-z][\w-]*:\s", line):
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


def _has_applications_link(text: str) -> bool:
    dmg = _top_level_section(text, "dmg")
    return "type: link" in dmg and "path: /Applications" in dmg


def _has_backend_extra_resource(text: str) -> bool:
    mac = _top_level_section(text, "mac")
    return "bundled-backend/${arch}" in mac and "to: backend" in mac


def verify_default_config(text: str) -> list[dict]:
    mac = _top_level_section(text, "mac")
    return [
        _check(
            "D-identity-null",
            _section_value(mac, "identity") == "null",
            "default mac.identity must be null (unsigned default shape)",
        ),
        _check(
            "D-gatekeeper-assess-false",
            _section_value(mac, "gatekeeperAssess") == "false",
            "default mac.gatekeeperAssess must be false",
        ),
        _check(
            "D-artifact-name-arch",
            _section_value(mac, "artifactName") == EXPECTED_ARTIFACT,
            f"mac.artifactName must be {EXPECTED_ARTIFACT} (arch in filename)",
        ),
        _check(
            "D-target-dmg",
            "target: dmg" in mac,
            "mac target must include dmg",
        ),
        _check(
            "D-applications-link",
            _has_applications_link(text),
            "DMG contents must carry a link to /Applications (drag install)",
        ),
        _check(
            "D-backend-extraresource",
            _has_backend_extra_resource(text),
            "mac.extraResources must stage bundled-backend/${arch} as backend",
        ),
    ]


def verify_signing_config(text: str) -> list[dict]:
    mac = _top_level_section(text, "mac")
    return [
        _check(
            "S-after-sign-notarize",
            _section_value(text, "afterSign") == "scripts/mac/notarize.js",
            "signing config must hook afterSign to scripts/mac/notarize.js",
        ),
        _check(
            "S-no-identity-null",
            _section_value(mac, "identity") != "null",
            "signing config must NOT set mac.identity: null (skips signing)",
        ),
        _check(
            "S-type-distribution",
            _section_value(mac, "type") == "distribution",
            "signing config mac.type must be distribution",
        ),
        _check(
            "S-hardened-runtime",
            _section_value(mac, "hardenedRuntime") == "true",
            "signing config must enable hardenedRuntime",
        ),
        _check(
            "S-entitlements",
            _section_value(mac, "entitlements") == EXPECTED_ENTITLEMENTS
            and _section_value(mac, "entitlementsInherit") == EXPECTED_ENTITLEMENTS,
            "entitlements and entitlementsInherit must point at scripts/mac/entitlements.mac.plist",
        ),
        _check(
            "S-notarize-false",
            _section_value(mac, "notarize") == "false",
            "built-in notarize must stay false (custom afterSign hook owns it)",
        ),
        _check(
            "S-gatekeeper-assess-false",
            _section_value(mac, "gatekeeperAssess") == "false",
            "signing config mac.gatekeeperAssess must be false",
        ),
        _check(
            "S-artifact-name-arch",
            _section_value(mac, "artifactName") == EXPECTED_ARTIFACT,
            f"mac.artifactName must be {EXPECTED_ARTIFACT} (arch in filename)",
        ),
        _check(
            "S-applications-link",
            _has_applications_link(text),
            "DMG contents must carry a link to /Applications (drag install)",
        ),
    ]


def verify_package_json(package_json: Path) -> list[dict]:
    if not package_json.is_file():
        return [_check("R-package-json", False, f"missing: {package_json}")]
    try:
        data = json.loads(package_json.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return [_check("R-package-json", False, f"unreadable package.json: {exc}")]
    deps = {}
    for field in ("dependencies", "devDependencies"):
        value = data.get(field)
        if isinstance(value, dict):
            deps.update(value)
    scripts = data.get("scripts") if isinstance(data.get("scripts"), dict) else {}
    arm = str(scripts.get("build:mac:arm64", ""))
    x64 = str(scripts.get("build:mac:x64", ""))
    return [
        _check(
            "R-package-name-version",
            data.get("productName") == "Near" and bool(data.get("version")),
            "package.json productName must be Near with a version (artifact naming input)",
        ),
        _check(
            "R-mac-build-scripts",
            "--arm64" in arm and "--x64" in x64,
            "build:mac:arm64 / build:mac:x64 scripts must exist per-arch",
        ),
        _check(
            "R-no-auto-updater-dep",
            "electron-updater" not in deps,
            "no electron-updater dependency: upgrade is manual DMG overwrite (ED-060 seam)",
        ),
    ]


def _read(log_missing: list[dict], check_id: str, path: Path) -> str:
    if not path.is_file():
        log_missing.append(_check(check_id, False, f"missing: {path}"))
        return ""
    return path.read_text(encoding="utf-8", errors="replace")


def verify_repo(repo_root: Path) -> dict:
    desktop = repo_root / "desktop"
    missing: list[dict] = []
    default_text = _read(missing, "D-config-readable", desktop / "electron-builder.yml")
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

    notarize = desktop / "scripts" / "mac" / "notarize.js"
    nt_text = notarize.read_text(encoding="utf-8", errors="replace") if notarize.is_file() else ""
    checks.append(
        _check(
            "R-notarize-guard",
            "Signature=adhoc" in nt_text
            and "TeamIdentifier=not set" in nt_text
            and "Skipping notarization" in nt_text,
            "notarize.js must guard adhoc/no-team signatures and skip without APPLE_* env",
        )
    )

    ci_pkg = desktop / "scripts" / "mac" / "ci-package-mac.sh"
    ci_text = ci_pkg.read_text(encoding="utf-8", errors="replace") if ci_pkg.is_file() else ""
    checks.append(
        _check(
            "R-ci-package-selects-signing",
            "electron-builder.signing.yml" in ci_text
            and "CSC_LINK" in ci_text
            and "CSC_IDENTITY_AUTO_DISCOVERY=false" in ci_text,
            "ci-package-mac.sh must select signing config only when CSC_LINK is set",
        )
    )

    after_pack = desktop / "scripts" / "after-pack.js"
    ap_text = after_pack.read_text(encoding="utf-8", errors="replace") if after_pack.is_file() else ""
    checks.append(
        _check(
            "R-afterpack-backend-guard",
            "verify-bundled-backend" in ap_text,
            "afterPack must run the bundled-backend verifier (no backend-less DMG)",
        )
    )

    build_dmg = repo_root / "packaging" / "build_dmg.sh"
    bd_text = build_dmg.read_text(encoding="utf-8", errors="replace") if build_dmg.is_file() else ""
    checks.append(
        _check(
            "R-build-dmg-arches",
            "arm64|x64|universal" in bd_text
            and "SKIP_BACKEND" in bd_text
            and "electron-builder" in bd_text,
            "build_dmg.sh must accept arm64|x64|universal with SKIP_BACKEND reuse",
        )
    )

    workflow = repo_root / ".github" / "workflows" / "build-desktop.yml"
    wf_text = workflow.read_text(encoding="utf-8", errors="replace") if workflow.is_file() else ""
    checks.append(
        _check(
            "R-ci-dual-arch",
            "macos-15-intel" in wf_text
            and "macos-15" in wf_text
            and "desktop/release/*-" in wf_text
            and "/Applications" not in wf_text,
            "CI must build arm64+x64 DMGs and contain no mount/install steps",
        )
    )

    config_status = (
        "passed"
        if checks and all(c["ok"] for c in checks)
        else "failed"
    )
    return {"checks": checks, "config_status": config_status}


def _syntax_ok(path: Path, argv: list[str]) -> bool | None:
    if shutil.which(argv[0]) is None:
        return None
    proc = subprocess.run(
        [*argv, str(path)], capture_output=True, text=True, timeout=60
    )
    return proc.returncode == 0


def probe_build_feasibility(repo_root: Path) -> dict:
    desktop = repo_root / "desktop"
    present: list[str] = []
    missing: list[str] = []
    if shutil.which("node"):
        present.append("node on PATH")
    else:
        missing.append("node not on PATH")
    builder_bin = desktop / "node_modules" / ".bin" / "electron-builder"
    if builder_bin.exists():
        present.append("desktop/node_modules/.bin/electron-builder")
    else:
        missing.append(
            "electron-builder bin missing (desktop/node_modules absent; "
            "build_dmg.sh Step 3 runs `npm ci`)"
        )
    backend_exe = desktop / "bundled-backend" / "arm64" / "agx-server"
    backend_internal = desktop / "bundled-backend" / "arm64" / "_internal"
    if backend_exe.is_file() and backend_internal.is_dir():
        present.append("staged arm64 bundled backend (agx-server + _internal)")
    else:
        missing.append(
            "staged arm64 bundled backend missing (bundled-backend/arm64 "
            "agx-server/_internal; afterPack verifier would fail the pack)"
        )
    dist_exe = repo_root / "packaging" / "dist" / "arm64" / "agx-server" / "agx-server"
    if dist_exe.is_file():
        present.append("packaging/dist/arm64 backend (SKIP_BACKEND reuse possible)")
    else:
        missing.append(
            "packaging/dist/arm64 agx-server missing (SKIP_BACKEND=1 path unusable)"
        )
    if not (repo_root / "packaging" / ".venv-packaging" / "bin" / "python").exists():
        missing.append(
            "packaging venv missing (build_backend.sh would create it and "
            "pip-install pyinstaller + [desktop-runtime] from the network)"
        )
    else:
        present.append("packaging venv present")
    syntax: dict[str, bool | None] = {}
    for rel in (
        "packaging/build_dmg.sh",
        "packaging/build_backend.sh",
        "desktop/scripts/mac/ci-package-mac.sh",
    ):
        target = repo_root / rel
        if target.is_file():
            syntax[rel] = _syntax_ok(target, ["bash", "-n"])
    for rel in (
        "desktop/scripts/mac/notarize.js",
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
        "note": "read-only probe; no build attempted in the offline slice",
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="ED-059 offline macOS packaging-config verification"
    )
    parser.add_argument("--repo-root", default=".")
    parser.add_argument("--impl", default="待用户指定")
    parser.add_argument("--verifier", default="待用户指定")
    args = parser.parse_args(argv)

    repo_root = Path(args.repo_root).resolve()
    actual_command = f"python3 scripts/verify-ed059-macos-packaging.py --repo-root {args.repo_root}"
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
        reason = (
            "offline packaging-config verification passed; onsite per-arch "
            "install/overwrite-upgrade/uninstall remains blocked pending a "
            "coordinator-supervised onsite window (arm64 + x64 legs)"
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
        "id": "ED-059",
        "commit": commit,
        "plan": "2026-12-15-ed-059-macos-install.plan.md",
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

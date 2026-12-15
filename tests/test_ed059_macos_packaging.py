"""Unit tests for scripts/verify-ed059-macos-packaging.py (ED-059 offline slice).

Offline only: pure text/config assertions over electron-builder configs,
packaging scripts and CI workflow. No DMG build, no mount/install, no
network, no real user data. Onsite install/upgrade/uninstall stays
blocked regardless of these results (plan ED-059 sections 5.1/6).
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
HARNESS_PATH = REPO_ROOT / "scripts" / "verify-ed059-macos-packaging.py"


def _load_harness():
    spec = importlib.util.spec_from_file_location("verify_ed059_macos", HARNESS_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


harness = _load_harness()

GOOD_DEFAULT = """\
appId: com.agenticx.desktop
productName: Near
dmg:
  contents:
    - x: 160
      y: 258
      type: file
    - x: 480
      y: 258
      type: link
      path: /Applications
mac:
  artifactName: "${productName}-${version}-${arch}.${ext}"
  target:
    - target: dmg
  identity: null
  gatekeeperAssess: false
  extraResources:
    - from: bundled-backend/${arch}
      to: backend
"""

GOOD_SIGNING = """\
appId: com.agenticx.desktop
productName: Near
afterSign: scripts/mac/notarize.js
dmg:
  contents:
    - x: 480
      y: 258
      type: link
      path: /Applications
mac:
  artifactName: "${productName}-${version}-${arch}.${ext}"
  target:
    - target: dmg
  type: distribution
  hardenedRuntime: true
  entitlements: scripts/mac/entitlements.mac.plist
  entitlementsInherit: scripts/mac/entitlements.mac.plist
  gatekeeperAssess: false
  notarize: false
  extraResources:
    - from: bundled-backend/${arch}
      to: backend
"""


def _by_id(checks):
    return {c["id"]: c for c in checks}


def test_default_config_good_passes_all_checks():
    checks = harness.verify_default_config(GOOD_DEFAULT)
    assert checks, "expected default-config checks"
    failed = [c for c in checks if not c["ok"]]
    assert failed == [], failed


def test_default_config_without_identity_null_fails():
    text = GOOD_DEFAULT.replace("  identity: null\n", "")
    failed = _by_id(harness.verify_default_config(text))
    assert failed["D-identity-null"]["ok"] is False


def test_signing_config_good_passes_all_checks():
    checks = harness.verify_signing_config(GOOD_SIGNING)
    failed = [c for c in checks if not c["ok"]]
    assert failed == [], failed


def test_signing_config_with_identity_null_fails():
    text = GOOD_SIGNING.replace(
        "  type: distribution\n", "  type: distribution\n  identity: null\n"
    )
    failed = _by_id(harness.verify_signing_config(text))
    assert failed["S-no-identity-null"]["ok"] is False


def test_missing_applications_link_fails_both_configs():
    broken_default = GOOD_DEFAULT.replace("      path: /Applications\n", "")
    assert _by_id(harness.verify_default_config(broken_default))["D-applications-link"]["ok"] is False
    broken_signing = GOOD_SIGNING.replace("      path: /Applications\n", "")
    assert _by_id(harness.verify_signing_config(broken_signing))["S-applications-link"]["ok"] is False


def test_artifact_name_without_arch_fails():
    text = GOOD_DEFAULT.replace(
        '"${productName}-${version}-${arch}.${ext}"', '"${productName}-${version}.${ext}"'
    )
    assert _by_id(harness.verify_default_config(text))["D-artifact-name-arch"]["ok"] is False


def test_real_repo_config_passes():
    report = harness.verify_repo(REPO_ROOT)
    failed = [c for c in report["checks"] if not c["ok"]]
    assert failed == [], failed
    ids = {c["id"] for c in report["checks"]}
    for expected in (
        "D-identity-null",
        "D-applications-link",
        "S-no-identity-null",
        "S-after-sign-notarize",
        "R-no-auto-updater-dep",
        "R-manual-download-notice",
        "R-ci-dual-arch",
    ):
        assert expected in ids, expected


def test_updater_dependency_fails_procedure_check(tmp_path: Path):
    desktop = tmp_path / "desktop"
    desktop.mkdir()
    scripts = desktop / "scripts" / "mac"
    scripts.mkdir(parents=True)
    (desktop / "package.json").write_text(
        json.dumps(
            {
                "productName": "Near",
                "version": "0.0.0",
                "scripts": {
                    "build:mac:arm64": "electron-builder --mac --arm64",
                    "build:mac:x64": "electron-builder --mac --x64",
                },
                "dependencies": {"electron-updater": "^6.0.0"},
            }
        ),
        encoding="utf-8",
    )
    checks = _by_id(harness.verify_package_json(tmp_path / "desktop" / "package.json"))
    assert checks["R-no-auto-updater-dep"]["ok"] is False


def test_missing_files_are_reported_not_raised(tmp_path: Path):
    report = harness.verify_repo(tmp_path)
    assert report["config_status"] == "failed"
    assert any(not c["ok"] and "missing" in c["detail"] for c in report["checks"])


def test_build_feasibility_empty_tree_is_blocked():
    probe = harness.probe_build_feasibility(REPO_ROOT.parent / "no-such-ed059-tree")
    assert probe["feasible"] is False
    joined = "\n".join(probe["missing"])
    assert "electron-builder" in joined
    assert "bundled backend" in joined
    assert probe["network_steps"], "build scripts must surface their network steps"


def test_main_config_pass_is_not_overall_pass(capsys):
    exit_code = harness.main(["--repo-root", str(REPO_ROOT)])
    evidence = _last_evidence(capsys)
    assert exit_code == 0
    assert evidence["config_status"] == "passed"
    # Offline config verification never satisfies the onsite item.
    assert evidence["overall_status"] == "blocked"
    assert evidence["status"] == "blocked"
    assert "onsite" in evidence["reason"]


def test_main_missing_config_exit2(tmp_path: Path, capsys):
    exit_code = harness.main(["--repo-root", str(tmp_path)])
    evidence = _last_evidence(capsys)
    assert exit_code == 2
    assert evidence["overall_status"] == "blocked"
    assert evidence["config_status"] == "failed"


def _last_evidence(capsys) -> dict:
    lines = [ln for ln in capsys.readouterr().out.splitlines() if ln.strip()]
    return json.loads(lines[-1])

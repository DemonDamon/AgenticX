"""Unit tests for scripts/verify-ed058-windows-packaging.py (ED-058 offline slice).

Offline only: pure text/config assertions over electron-builder configs,
the Windows packager script, and the CI workflow. No NSIS build, no
install/uninstall, no network, no real user data. Onsite clean install /
overwrite upgrade / uninstall stays blocked regardless of these results
(plan ED-058 sections 5.1/6).
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
HARNESS_PATH = REPO_ROOT / "scripts" / "verify-ed058-windows-packaging.py"


def _load_harness():
    spec = importlib.util.spec_from_file_location("verify_ed058_windows", HARNESS_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


harness = _load_harness()

GOOD_DEFAULT = """\
appId: com.agenticx.desktop
productName: Near
win:
  artifactName: "${productName}-${version}-win-x64.${ext}"
  target:
    - nsis
  icon: assets/icon.ico
  extraResources:
    - from: bundled-backend/win-amd64
      to: backend
      filter:
        - "**/*"
    - from: bundled-sidecar/win-amd64
      to: sidecar
      filter:
        - "**/*"
"""

GOOD_SIGNING = """\
appId: com.agenticx.desktop
productName: Near
afterSign: scripts/mac/notarize.js
win:
  artifactName: "${productName}-${version}-win-x64.${ext}"
  target:
    - nsis
  icon: assets/icon.ico
  extraResources:
    - from: bundled-backend/win-amd64
      to: backend
      filter:
        - "**/*"
"""


def _by_id(checks):
    return {c["id"]: c for c in checks}


def test_default_config_good_passes_all_checks():
    checks = harness.verify_default_config(GOOD_DEFAULT)
    assert checks, "expected default-config checks"
    failed = [c for c in checks if not c["ok"]]
    assert failed == [], failed
    assert harness.present_install_mode_keys(GOOD_DEFAULT) == {}


def test_artifact_name_without_win_x64_fails():
    text = GOOD_DEFAULT.replace(
        '"${productName}-${version}-win-x64.${ext}"',
        '"${productName}-${version}-${arch}.${ext}"',
    )
    assert _by_id(harness.verify_default_config(text))["W-artifact-name"]["ok"] is False


def test_missing_backend_extraresource_fails():
    text = GOOD_DEFAULT.replace("    - from: bundled-backend/win-amd64\n", "")
    failed = _by_id(harness.verify_default_config(text))
    assert failed["W-backend-extraresource"]["ok"] is False


def test_explicit_install_mode_key_is_reported_not_defaulted():
    text = GOOD_DEFAULT + "nsis:\n  oneClick: false\n  perMachine: true\n"
    found = harness.present_install_mode_keys(text)
    assert found == {"oneClick": "false", "perMachine": "true"}
    assert "deleteAppDataOnUninstall" not in found
    assert "allowToChangeInstallationDirectory" not in found
    checks = _by_id(harness.verify_default_config(text))
    assert checks["W-no-nsis-section"]["ok"] is False
    assert checks["W-install-mode-unset"]["ok"] is False


def test_unknown_install_mode_key_is_not_treated_as_real():
    text = GOOD_DEFAULT + "nsis:\n  perUser: true\n  uninstallDeletesData: true\n"
    assert harness.present_install_mode_keys(text) == {}
    checks = _by_id(harness.verify_default_config(text))
    assert checks["W-no-nsis-section"]["ok"] is False
    assert checks["W-install-mode-unset"]["ok"] is True


def test_signing_config_good_passes_all_checks():
    checks = harness.verify_signing_config(GOOD_SIGNING)
    failed = [c for c in checks if not c["ok"]]
    assert failed == [], failed


def test_signing_config_with_sidecar_extraresource_fails():
    text = GOOD_SIGNING.replace(
        "    - from: bundled-backend/win-amd64\n",
        "    - from: bundled-sidecar/win-amd64\n"
        "      to: sidecar\n"
        "    - from: bundled-backend/win-amd64\n",
    )
    checks = _by_id(harness.verify_signing_config(text))
    assert checks["S-backend-extraresource"]["ok"] is True
    assert checks["S-sidecar-not-configured"]["ok"] is False


def test_publish_key_fails_auto_install_check():
    text = "publish:\n  provider: generic\n" + GOOD_DEFAULT
    assert _by_id(harness.verify_default_config(text))["W-no-publish-or-updater"]["ok"] is False


def test_real_repo_config_passes():
    report = harness.verify_repo(REPO_ROOT)
    failed = [c for c in report["checks"] if not c["ok"]]
    assert failed == [], failed
    ids = {c["id"] for c in report["checks"]}
    for expected in (
        "W-artifact-name",
        "W-target-nsis",
        "W-backend-extraresource",
        "W-install-mode-unset",
        "W-no-publish-or-updater",
        "S-backend-extraresource",
        "S-sidecar-not-configured",
        "R-no-auto-updater-dep",
        "R-manual-download-notice",
        "R-win-packager-script",
        "R-ci-windows-build-only",
    ):
        assert expected in ids, expected
    assert harness.present_install_mode_keys(
        (REPO_ROOT / "desktop" / "electron-builder.yml").read_text(encoding="utf-8")
    ) == {}


def test_updater_dependency_fails_procedure_check(tmp_path: Path):
    desktop = tmp_path / "desktop"
    desktop.mkdir()
    (desktop / "package.json").write_text(
        json.dumps(
            {
                "productName": "Near",
                "version": "0.0.0",
                "scripts": {
                    "build:win": "npm run build && electron-builder --win",
                    "build:win:bundled": "pwsh -NoProfile -File ../packaging/build_windows_installer.ps1",
                },
                "dependencies": {"electron-updater": "^6.0.0"},
            }
        ),
        encoding="utf-8",
    )
    checks = _by_id(harness.verify_package_json(desktop / "package.json"))
    assert checks["R-no-auto-updater-dep"]["ok"] is False


def test_missing_files_are_reported_not_raised(tmp_path: Path):
    report = harness.verify_repo(tmp_path)
    assert report["config_status"] == "failed"
    assert any(not c["ok"] and "missing" in c["detail"] for c in report["checks"])


def test_gitkeep_only_sidecar_is_not_staged_payload(tmp_path: Path):
    sidecar = tmp_path / "desktop" / "bundled-sidecar" / "win-amd64"
    sidecar.mkdir(parents=True)
    (sidecar / ".gitkeep").write_text("", encoding="utf-8")
    probe = harness.probe_build_feasibility(tmp_path)
    joined = "\n".join(probe["missing"])
    assert "bundled-sidecar/win-amd64 has no payload" in joined
    assert probe["feasible"] is False


def test_build_feasibility_empty_tree_is_blocked():
    probe = harness.probe_build_feasibility(REPO_ROOT.parent / "no-such-ed058-tree")
    assert probe["feasible"] is False
    joined = "\n".join(probe["missing"])
    assert "electron-builder" in joined
    assert "bundled backend" in joined
    assert probe["network_steps"], "build script must surface its network steps"


def test_main_config_pass_is_not_overall_pass(capsys):
    exit_code = harness.main(["--repo-root", str(REPO_ROOT)])
    evidence = _last_evidence(capsys)
    assert exit_code == 0
    assert evidence["config_status"] == "passed"
    # Offline config verification never satisfies the onsite item.
    assert evidence["overall_status"] == "blocked"
    assert evidence["status"] == "blocked"
    assert evidence["build_feasibility"]["feasible"] is False
    assert evidence["build_feasibility"]["missing"]
    assert "onsite" in evidence["reason"]
    assert "NSIS build" in evidence["reason"] or "build_feasibility" in evidence["reason"]


def test_main_missing_config_exit2(tmp_path: Path, capsys):
    exit_code = harness.main(["--repo-root", str(tmp_path)])
    evidence = _last_evidence(capsys)
    assert exit_code == 2
    assert evidence["overall_status"] == "blocked"
    assert evidence["config_status"] == "failed"


def _last_evidence(capsys) -> dict:
    lines = [ln for ln in capsys.readouterr().out.splitlines() if ln.strip()]
    return json.loads(lines[-1])

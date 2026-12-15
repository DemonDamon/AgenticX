# ED-129 offline tests: the real prod.yml is a read-only input and
# synthetic bundles live only in tmp_path; a synthetic pass never
# counts as a real export or an air-gapped installation.
import copy
import hashlib
import importlib.util
import json
import shutil
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
REAL_PROD = REPO_ROOT / "enterprise" / "deploy" / "docker-compose" / "prod.yml"
CHECKER_PATH = REPO_ROOT / "enterprise" / "deploy" / "offline" / "check_offline_bundle.py"

REQUIRED_FILES = (
    "enterprise/deploy/docker-compose/prod.yml",
    "enterprise/deploy/nginx/gateway.conf",
    "enterprise/deploy/nginx/includes/admin-locations.conf",
    "enterprise/deploy/nginx/includes/portal-locations.conf",
    "enterprise/deploy/config/policies.yaml",
)
ALLOWED_OPTIONAL_FILE = "enterprise/deploy/nginx/gateway.tls.conf"

# Synthetic sample commit only (forty "1" digits); never a real export.
FAKE_COMMIT = "1" * 40
PREFIX = "ghcr.io/demondamon"
TAG = "2026.07.16-test"


def _load_checker_module():
    spec = importlib.util.spec_from_file_location("ed129_checker", CHECKER_PATH)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


checker = _load_checker_module()


def make_manifest(**overrides):
    manifest = {
        "bundle_ref": "ed129-offline-bundle-01",
        "source": "authorized-export",
        "commit": FAKE_COMMIT,
        "created_at": "2026-12-15T08:00:00+08:00",
        "provenance": {
            "exporter_ref": "ed129-authorized-exporter-01",
            "register_ref": "ed129-bundle-register-01",
        },
        "enterprise_image_prefix": PREFIX,
        "enterprise_image_tag": TAG,
        "agent_runtime_included": True,
        "entries": [],
    }
    manifest.update(overrides)
    return manifest


def _entry_bytes(data):
    return hashlib.sha256(data).hexdigest(), len(data)


def make_fake_bundle(tmp_path, name="bundle"):
    bundle = tmp_path / name
    bundle.mkdir(parents=True)
    manifest = make_manifest()
    prod = checker.load_prod_images(REAL_PROD)
    entries = []
    for ref in sorted(checker.required_images(prod, manifest)):
        repo = ref.rsplit("/", 1)[-1].split(":", 1)[0]
        data = ("fake-image-tar:" + repo).encode("utf-8")
        rel = "images/" + repo + ".tar"
        target = bundle / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        sha256, size = _entry_bytes(data)
        entries.append(
            {"kind": "image", "ref": ref, "path": rel, "sha256": sha256, "size_bytes": size}
        )
    for rel in REQUIRED_FILES + (ALLOWED_OPTIONAL_FILE,):
        data = (REPO_ROOT / rel).read_bytes()
        target = bundle / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        sha256, size = _entry_bytes(data)
        entries.append(
            {"kind": "file", "path": rel, "sha256": sha256, "size_bytes": size}
        )
    plugin = bundle / "enterprise/plugins/moderation-pii-baseline/manifest.yaml"
    plugin.parent.mkdir(parents=True, exist_ok=True)
    plugin.write_text("synthetic-plugin-manifest\n", encoding="utf-8")
    manifest["entries"] = entries
    _rewrite_manifest(bundle, manifest)
    return bundle, manifest


def _rewrite_manifest(bundle, manifest):
    (bundle / "manifest.json").write_text(
        json.dumps(manifest, sort_keys=True), encoding="utf-8"
    )


def _prod():
    return checker.load_prod_images(REAL_PROD)


def _eval(bundle, manifest):
    return checker.evaluate(bundle, manifest, _prod(), FAKE_COMMIT)


def _find_entry(manifest, kind=None, path=None, ref_suffix=None):
    for entry in manifest["entries"]:
        if kind is not None and entry.get("kind") != kind:
            continue
        if path is not None and entry.get("path") != path:
            continue
        if ref_suffix is not None and not str(entry.get("ref", "")).endswith(ref_suffix):
            continue
        return entry
    raise AssertionError("entry not found")


def test_required_images_derived_from_real_prod():
    manifest = make_manifest()
    expected = {
        "nginx:1.27-alpine",
        "postgres:16-alpine",
        "redis:7-alpine",
        "ghcr.io/demondamon/enterprise-gateway:2026.07.16-test",
        "ghcr.io/demondamon/enterprise-web-portal:2026.07.16-test",
        "ghcr.io/demondamon/enterprise-admin-console:2026.07.16-test",
        "ghcr.io/demondamon/enterprise-agent-runtime:2026.07.16-test",
    }
    required = checker.required_images(_prod(), manifest)
    assert required == expected
    assert len(required) == 7

    without_runtime = make_manifest(agent_runtime_included=False)
    required_without = checker.required_images(_prod(), without_runtime)
    assert required_without == expected - {
        "ghcr.io/demondamon/enterprise-agent-runtime:2026.07.16-test"
    }
    assert len(required_without) == 6


def test_malformed_manifest_shape_is_blocked(tmp_path):
    bundle, manifest = make_fake_bundle(tmp_path)

    variants = []

    variant = copy.deepcopy(manifest)
    variant["source"] = "manual-fill"
    variants.append((variant, "manifest-shape:source"))

    variant = copy.deepcopy(manifest)
    variant["enterprise_image_tag"] = "latest"
    variants.append((variant, "manifest-shape:enterprise_image_tag"))

    variant = copy.deepcopy(manifest)
    del variant["agent_runtime_included"]
    variants.append((variant, "manifest-shape:agent_runtime_included"))

    variant = copy.deepcopy(manifest)
    variant["commit"] = "1" * 12
    variants.append((variant, "manifest-shape:commit"))

    variant = copy.deepcopy(manifest)
    variant["entries"][0]["path"] = "../escape.tar"
    variants.append((variant, "manifest-shape:entries[0].path"))

    variant = copy.deepcopy(manifest)
    variant["entries"][0]["sha256"] = "A" * 64
    variants.append((variant, "manifest-shape:entries[0].sha256"))

    variant = copy.deepcopy(manifest)
    file_index = next(
        i for i, entry in enumerate(variant["entries"]) if entry["kind"] == "file"
    )
    variant["entries"][file_index]["ref"] = "unexpected-ref"
    variants.append((variant, f"manifest-shape:entries[{file_index}].ref"))

    for variant, phrase in variants:
        result = _eval(bundle, variant)
        assert result["manifest_status"] == "blocked", result
        assert phrase in result["reasons"], result["reasons"]


def test_missing_or_mismatched_expected_commit_is_blocked(tmp_path, capsys):
    bundle, manifest = make_fake_bundle(tmp_path)

    assert checker.main(["--bundle-dir", str(bundle)]) == 2
    capsys.readouterr()

    result = checker.evaluate(bundle, manifest, _prod(), "2" * 40)
    assert result["manifest_status"] == "blocked"
    assert any(r.startswith("commit-mismatch:") for r in result["reasons"])

    missing = tmp_path / "does-not-exist"
    assert (
        checker.main(
            ["--bundle-dir", str(missing), "--expected-commit", FAKE_COMMIT]
        )
        == 2
    )
    capsys.readouterr()


def test_fake_bundle_roundtrip_passes(tmp_path, capsys):
    bundle, _manifest = make_fake_bundle(tmp_path)
    code = checker.main(
        ["--bundle-dir", str(bundle), "--expected-commit", FAKE_COMMIT]
    )
    assert code == 0
    payload = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert payload["manifest_status"] == "passed"
    assert payload["onsite_install_status"] == "blocked-not-verified-on-airgap-machine"
    assert payload["agent_runtime_included"] is True


def test_missing_image_entry_fails(tmp_path):
    bundle, manifest = make_fake_bundle(tmp_path)

    variant = copy.deepcopy(manifest)
    gateway = next(
        entry
        for entry in variant["entries"]
        if entry.get("ref", "").endswith("/enterprise-gateway:2026.07.16-test")
    )
    variant["entries"].remove(gateway)
    result = _eval(bundle, variant)
    assert result["manifest_status"] == "failed"
    assert any(r.startswith("missing-image-entry:") for r in result["reasons"])
    assert (
        "missing-image-entry:ghcr.io/demondamon/enterprise-gateway:2026.07.16-test"
        in result["reasons"]
    )

    variant = copy.deepcopy(manifest)
    policies = _find_entry(
        variant, kind="file", path="enterprise/deploy/config/policies.yaml"
    )
    variant["entries"].remove(policies)
    result = _eval(bundle, variant)
    assert result["manifest_status"] == "failed"
    assert (
        "missing-file-entry:enterprise/deploy/config/policies.yaml"
        in result["reasons"]
    )


def test_tampered_bundle_content_fails(tmp_path):
    # One-byte rewrite: same size, so only the sha256 mismatch fires.
    bundle, manifest = make_fake_bundle(tmp_path, "tamper-sha")
    gateway = next(
        entry
        for entry in manifest["entries"]
        if entry["kind"] == "image"
        and entry["ref"].endswith("/enterprise-gateway:2026.07.16-test")
    )
    tar = bundle / gateway["path"]
    data = bytearray(tar.read_bytes())
    data[0] ^= 0xFF
    tar.write_bytes(bytes(data))
    result = _eval(bundle, manifest)
    assert result["manifest_status"] == "failed"
    assert any(r.startswith("sha256-mismatch:") for r in result["reasons"])

    # Truncation: assert either size or sha mismatch (both may fire).
    bundle, manifest = make_fake_bundle(tmp_path, "tamper-truncate")
    tar = bundle / "images/redis.tar"
    data = tar.read_bytes()
    tar.write_bytes(data[: max(1, len(data) // 2)])
    result = _eval(bundle, manifest)
    assert result["manifest_status"] == "failed"
    assert any(
        r.startswith("size-mismatch:") or r.startswith("sha256-mismatch:")
        for r in result["reasons"]
    )

    bundle, manifest = make_fake_bundle(tmp_path, "tamper-ref")
    gateway = next(
        entry
        for entry in manifest["entries"]
        if entry["kind"] == "image"
        and entry["ref"].endswith("/enterprise-gateway:2026.07.16-test")
    )
    gateway["ref"] = "ghcr.io/demondamon/enterprise-gateway:latest"
    _rewrite_manifest(bundle, manifest)
    result = _eval(bundle, manifest)
    assert result["manifest_status"] == "failed"
    assert any(r.startswith("unexpected-image-entry:") for r in result["reasons"])

    bundle, manifest = make_fake_bundle(tmp_path, "tamper-delete")
    (bundle / "images/redis.tar").unlink()
    result = _eval(bundle, manifest)
    assert result["manifest_status"] == "failed"
    assert any(r.startswith("bundle-file-missing:") for r in result["reasons"])


def test_forbidden_entries_fail_even_when_absent(tmp_path):
    bundle, manifest = make_fake_bundle(tmp_path, "forbidden-entry")
    variant = copy.deepcopy(manifest)
    variant["entries"].append(
        {
            "kind": "file",
            "path": "enterprise/deploy/nginx/certs/privkey.pem",
            "sha256": "a" * 64,
            "size_bytes": 1,
        }
    )
    result = _eval(bundle, variant)
    assert result["manifest_status"] == "failed"
    assert (
        "forbidden-entry:enterprise/deploy/nginx/certs/privkey.pem"
        in result["reasons"]
    )

    bundle, manifest = make_fake_bundle(tmp_path, "forbidden-plugin")
    (bundle / "enterprise/plugins/evil.key").write_text("synthetic\n", encoding="utf-8")
    result = _eval(bundle, manifest)
    assert result["manifest_status"] == "failed"
    assert "forbidden-entry:enterprise/plugins/evil.key" in result["reasons"]


def test_plugins_layout_incomplete_is_blocked(tmp_path):
    bundle, manifest = make_fake_bundle(tmp_path)
    shutil.rmtree(bundle / "enterprise/plugins")
    result = _eval(bundle, manifest)
    assert result["manifest_status"] == "blocked"
    assert "plugins-layout-incomplete" in result["reasons"]


def test_onsite_status_never_claims_install(tmp_path):
    bundle, manifest = make_fake_bundle(tmp_path)
    positive = _eval(bundle, manifest)
    assert positive["onsite_install_status"] == "blocked-not-verified-on-airgap-machine"
    assert positive["agent_runtime_included"] is True

    variant = copy.deepcopy(manifest)
    gateway = next(
        entry
        for entry in variant["entries"]
        if entry["kind"] == "image"
        and entry["ref"].endswith("/enterprise-gateway:2026.07.16-test")
    )
    variant["entries"].remove(gateway)
    missing = _eval(bundle, variant)
    assert missing["onsite_install_status"] == "blocked-not-verified-on-airgap-machine"
    assert missing["agent_runtime_included"] is True

    variant = copy.deepcopy(manifest)
    del variant["agent_runtime_included"]
    malformed = _eval(bundle, variant)
    assert malformed["onsite_install_status"] == "blocked-not-verified-on-airgap-machine"
    assert malformed["agent_runtime_included"] is None


def test_checker_source_has_no_network_or_external_calls():
    source = CHECKER_PATH.read_text(encoding="utf-8")
    for token in (
        "subprocess",
        "socket",
        "urllib",
        "requests.",
        "kubectl",
        "docker",
        "os.system",
        "Popen",
    ):
        assert token not in source, token


def test_missing_yaml_is_blocked_not_passed(tmp_path, monkeypatch, capsys):
    bundle, _manifest = make_fake_bundle(tmp_path)
    monkeypatch.setitem(sys.modules, "yaml", None)
    try:
        fresh = _load_checker_module()
        code = fresh.main(
            ["--bundle-dir", str(bundle), "--expected-commit", FAKE_COMMIT]
        )
        assert code == 2
        assert "blocked" in capsys.readouterr().out
    finally:
        monkeypatch.undo()
        _load_checker_module()


def test_checker_is_deterministic_and_read_only(tmp_path):
    bundle, manifest = make_fake_bundle(tmp_path)
    prod_before = REAL_PROD.read_bytes()
    manifest_before = (bundle / "manifest.json").read_bytes()
    first = _eval(bundle, manifest)
    second = _eval(bundle, manifest)
    assert first == second
    assert REAL_PROD.read_bytes() == prod_before
    assert (bundle / "manifest.json").read_bytes() == manifest_before

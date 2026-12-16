# ED-129 airgap follow-up inventory tests: the real prod.yml is a
# read-only input; inspect results come from a table-driven fake
# runner, so the suite needs no daemon and no network.
import importlib.util
import json
import sys
from pathlib import Path

import yaml

REPO_ROOT = Path(__file__).resolve().parents[1]
REAL_PROD = REPO_ROOT / "enterprise" / "deploy" / "docker-compose" / "prod.yml"
CHECKER_PATH = REPO_ROOT / "enterprise" / "deploy" / "offline" / "check_offline_bundle.py"
INVENTORY_PATH = (
    REPO_ROOT / "enterprise" / "deploy" / "offline" / "inventory_local_images.py"
)
OVERLAY_PATH = (
    REPO_ROOT / "enterprise" / "deploy" / "offline" / "compose.airgap.yml"
)
MIGRATE_SCRIPT_PATH = (
    REPO_ROOT / "enterprise" / "deploy" / "offline" / "run_db_migrations.sh"
)

PREFIX = "ghcr.io/demondamon"
TAG = "2026.07.16-test"

POSTGRES_SIZE = 271670042
REDIS_SIZE = 39500988
# Literal known-size arithmetic (values measured at plan drafting).
KNOWN_SUM = 311171030


def _load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


checker = _load_module("ed129_checker", CHECKER_PATH)
inventory = _load_module("ed129_inventory", INVENTORY_PATH)


def _fake_runner(table):
    """table: ref -> inspect payload dict, or None for missing."""

    def runner(argv):
        assert argv[0] == "docker", argv
        if argv[:3] == ["docker", "compose", "version"]:
            return 0, "Docker Compose version v2.39.2", ""
        if argv[:3] == ["docker", "image", "inspect"]:
            ref = argv[-1]
            payload = table.get(ref)
            if payload is None:
                return 1, "", "No such image"
            return 0, json.dumps([payload]), ""
        raise AssertionError(f"unexpected command: {argv}")

    return runner


def _present_payload(size, arch="arm64", marker="a"):
    return {
        "Id": "sha256:" + marker * 64,
        "Os": "linux",
        "Architecture": arch,
        "Size": size,
    }


def test_required_refs_match_checker():
    expected = {
        "nginx:1.27-alpine",
        "postgres:16-alpine",
        "redis:7-alpine",
        "ghcr.io/demondamon/enterprise-gateway:2026.07.16-test",
        "ghcr.io/demondamon/enterprise-web-portal:2026.07.16-test",
        "ghcr.io/demondamon/enterprise-admin-console:2026.07.16-test",
    }
    refs = inventory.required_refs(REAL_PROD, PREFIX, TAG, False)
    assert set(refs) == expected
    assert len(refs) == 6
    manifest = {
        "enterprise_image_prefix": PREFIX,
        "enterprise_image_tag": TAG,
        "agent_runtime_included": False,
    }
    checker_required = checker.required_images(
        checker.load_prod_images(REAL_PROD), manifest
    )
    assert set(refs) == checker_required


def test_inspect_one_present_and_missing():
    runner = _fake_runner(
        {"postgres:16-alpine": _present_payload(POSTGRES_SIZE)}
    )
    present = inventory.inspect_one("postgres:16-alpine", runner)
    assert present["ref"] == "postgres:16-alpine"
    assert present["present"] is True
    assert present["id"] == "sha256:" + "a" * 64
    assert present["platform"] == "linux/arm64"
    assert present["size_bytes"] == POSTGRES_SIZE
    assert isinstance(present["size_bytes"], int)

    missing = inventory.inspect_one("nginx:1.27-alpine", runner)
    assert missing["ref"] == "nginx:1.27-alpine"
    assert missing["present"] is False
    assert missing["id"] is None
    assert missing["platform"] is None
    assert missing["size_bytes"] is None
    assert missing["disposition"] == "export-pull-then-save"


def test_disk_gate_blocks_unknown_sizes(capsys):
    assert POSTGRES_SIZE + REDIS_SIZE == KNOWN_SUM

    runner = _fake_runner(
        {
            "postgres:16-alpine": _present_payload(POSTGRES_SIZE),
            "redis:7-alpine": _present_payload(REDIS_SIZE, marker="b"),
        }
    )
    sizes = {
        "postgres:16-alpine": POSTGRES_SIZE,
        "redis:7-alpine": REDIS_SIZE,
        "nginx:1.27-alpine": None,
    }
    ok, reasons = inventory.disk_gate(sizes, 10**12)
    assert ok is False
    assert "unknown-image-size:nginx:1.27-alpine" in reasons

    known_only = {
        "postgres:16-alpine": POSTGRES_SIZE,
        "redis:7-alpine": REDIS_SIZE,
    }
    # 311171030 * 2 = 622342060; 70% of 1000000000 = 700000000 (pass),
    # 70% of 800000000 = 560000000 (fail).
    ok_pass, _ = inventory.disk_gate(known_only, 1000000000)
    assert ok_pass is True
    ok_fail, _ = inventory.disk_gate(known_only, 800000000)
    assert ok_fail is False

    code = inventory.main(
        ["--prefix", PREFIX, "--tag", TAG],
        runner=runner,
        disk_free_fn=lambda _path: 10**12,
    )
    assert code == 0
    payload = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert payload["status"] == "inventory-incomplete"
    assert "nginx:1.27-alpine" in payload["missing"]
    assert payload["known_size_bytes"] == KNOWN_SUM
    assert payload["on_disk_gate"] is False
    assert "unknown-image-size:nginx:1.27-alpine" in payload["reasons"]
    assert payload["disk_free_bytes"] == 10**12


def test_migrate_service_wired_in_prod_and_airgap_overlay():
    prod = yaml.safe_load(REAL_PROD.read_text(encoding="utf-8"))
    svc = prod["services"]["db-migrate"]
    assert svc["profiles"] == ["migrate"]
    # Reuses an image already in the 6-ref offline set: the required
    # image closure (and therefore the checker contract) is unchanged.
    assert svc["image"] == "postgres:16-alpine"
    assert svc["depends_on"]["postgres-primary"]["condition"] == "service_healthy"
    entrypoint = " ".join(svc["entrypoint"])
    assert "run_db_migrations.sh" in entrypoint
    volumes = [str(v) for v in svc["volumes"]]
    assert any("packages/db-schema/drizzle" in v for v in volumes), volumes
    assert any("run_db_migrations.sh" in v for v in volumes), volumes

    overlay = yaml.safe_load(OVERLAY_PATH.read_text(encoding="utf-8"))
    assert overlay["services"]["db-migrate"]["pull_policy"] == "never"
    assert overlay["networks"]["agenticx-backbone"]["internal"] is True

    script = MIGRATE_SCRIPT_PATH.read_text(encoding="utf-8")
    assert "_journal.json" in script
    assert "ON_ERROR_STOP=1" in script

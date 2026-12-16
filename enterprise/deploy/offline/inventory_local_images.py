#!/usr/bin/env python3.12
"""ED-129 read-only local image inventory for offline bundle assembly.

只读探测，永不 pull/load/run: the default runner may only issue
`docker image inspect` and `docker compose version`. The required
image set is derived by reusing the offline checker's own template
evaluation (load_prod_images / required_images), never by copying
the image list into this file. Output is a single-line JSON summary
suitable as assembly evidence; missing images are reported with a
disposition, never fetched here.
Exit codes: 0 inventory reported (complete or incomplete),
2 blocked evidence (environment unavailable).
"""

import argparse
import importlib.util
import json
import shutil
import subprocess
import sys
from pathlib import Path

EXIT_OK = 0
EXIT_BLOCKED = 2

_ALLOWED_COMMANDS = (
    ("docker", "image", "inspect"),
    ("docker", "compose", "version"),
)


def _load_checker_module():
    checker_path = Path(__file__).resolve().with_name("check_offline_bundle.py")
    spec = importlib.util.spec_from_file_location(
        "ed129_offline_checker_for_inventory", checker_path
    )
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _default_runner(argv):
    if tuple(argv[:3]) not in _ALLOWED_COMMANDS:
        raise ValueError(f"forbidden-command:{argv[0] if argv else ''}")
    completed = subprocess.run(argv, capture_output=True, text=True, check=False)
    return completed.returncode, completed.stdout, completed.stderr


def required_refs(prod_path, prefix, tag, agent_runtime_included):
    checker = _load_checker_module()
    prod = checker.load_prod_images(prod_path)
    manifest = {
        "enterprise_image_prefix": prefix,
        "enterprise_image_tag": tag,
        "agent_runtime_included": agent_runtime_included,
    }
    return sorted(checker.required_images(prod, manifest))


def _missing(ref):
    return {
        "ref": ref,
        "present": False,
        "id": None,
        "platform": None,
        "size_bytes": None,
        "disposition": "export-pull-then-save",
    }


def inspect_one(ref, runner):
    try:
        returncode, stdout, _stderr = runner(["docker", "image", "inspect", ref])
    except Exception:
        return _missing(ref)
    if returncode != 0:
        return _missing(ref)
    try:
        parsed = json.loads(stdout)
    except (TypeError, ValueError):
        return _missing(ref)
    item = parsed
    if isinstance(parsed, list):
        item = parsed[0] if parsed else {}
    if not isinstance(item, dict):
        return _missing(ref)
    size = item.get("Size")
    os_name = item.get("Os")
    arch = item.get("Architecture")
    if (
        not isinstance(size, int)
        or isinstance(size, bool)
        or size < 0
        or not isinstance(os_name, str)
        or not os_name
        or not isinstance(arch, str)
        or not arch
    ):
        return _missing(ref)
    return {
        "ref": ref,
        "present": True,
        "id": item.get("Id"),
        "platform": f"{os_name}/{arch}",
        "size_bytes": size,
    }


def disk_gate(sizes_by_ref, free_bytes):
    """Gate: known sizes * 2 must fit in 70% of free bytes.

    Any unknown size (image not yet pulled/inspected and entered into
    the ledger) fails the gate and is named in the reasons.
    Returns (ok, reasons).
    """
    if hasattr(sizes_by_ref, "items"):
        items = list(sizes_by_ref.items())
    else:
        items = list(sizes_by_ref)
    reasons = []
    known_size = 0
    for ref, size in items:
        if size is None:
            reasons.append(f"unknown-image-size:{ref}")
        else:
            known_size += int(size)
    if reasons:
        return False, sorted(reasons)
    if free_bytes is None:
        return False, ["disk-free-unknown"]
    free_bytes = int(free_bytes)
    # Integer form of known_size * 2 <= free_bytes * 70 / 100.
    if known_size * 20 > free_bytes * 7:
        return False, [
            f"disk-gate-insufficient-space:need={known_size * 2}:"
            f"limit={free_bytes * 70 // 100}"
        ]
    return True, []


def _blocked_payload(reasons, disk_path, disk_free_fn):
    try:
        free_bytes = disk_free_fn(disk_path)
    except Exception:
        free_bytes = None
    return {
        "required": [],
        "images": [],
        "missing": [],
        "known_size_bytes": None,
        "disk_free_bytes": free_bytes,
        "on_disk_gate": False,
        "status": "blocked",
        "reasons": reasons,
    }


def main(argv=None, runner=None, disk_free_fn=None):
    script_dir = Path(__file__).resolve().parent
    repo_root = script_dir.parents[2]
    parser = argparse.ArgumentParser(
        description="ED-129 read-only local image inventory"
    )
    parser.add_argument(
        "--prod-file",
        default=str(script_dir.parent / "docker-compose" / "prod.yml"),
    )
    parser.add_argument("--prefix", default="ghcr.io/demondamon")
    parser.add_argument("--tag", required=True)
    parser.add_argument(
        "--agent-runtime-included",
        action=argparse.BooleanOptionalAction,
        default=False,
    )
    parser.add_argument("--disk-path", default=str(repo_root))
    args = parser.parse_args(argv)

    effective_runner = runner if runner is not None else _default_runner
    if disk_free_fn is None:
        disk_free_fn = lambda path: shutil.disk_usage(path).free

    try:
        refs = required_refs(
            args.prod_file, args.prefix, args.tag, args.agent_runtime_included
        )
    except Exception as exc:
        reason = str(exc) or exc.__class__.__name__
        payload = _blocked_payload([reason], args.disk_path, disk_free_fn)
        print(json.dumps(payload, sort_keys=True))
        return EXIT_BLOCKED

    try:
        returncode, _out, _err = effective_runner(["docker", "compose", "version"])
        if returncode != 0:
            raise RuntimeError("docker-unavailable")
    except Exception:
        payload = _blocked_payload(
            ["docker-unavailable"], args.disk_path, disk_free_fn
        )
        print(json.dumps(payload, sort_keys=True))
        return EXIT_BLOCKED

    images = [inspect_one(ref, effective_runner) for ref in refs]
    missing = [img["ref"] for img in images if not img["present"]]
    sizes_by_ref = {img["ref"]: img["size_bytes"] for img in images}
    known_size_bytes = sum(
        size for size in sizes_by_ref.values() if size is not None
    )
    try:
        free_bytes = disk_free_fn(args.disk_path)
    except Exception:
        free_bytes = None
    gate_ok, gate_reasons = disk_gate(sizes_by_ref, free_bytes)
    payload = {
        "required": refs,
        "images": images,
        "missing": missing,
        "known_size_bytes": known_size_bytes,
        "disk_free_bytes": free_bytes,
        "on_disk_gate": gate_ok,
        "status": "inventory-ok" if not missing else "inventory-incomplete",
        "reasons": gate_reasons,
    }
    print(json.dumps(payload, sort_keys=True))
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())

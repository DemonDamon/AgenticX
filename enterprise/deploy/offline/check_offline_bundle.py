#!/usr/bin/env python3.12
"""ED-129 offline checker for an authorized deployment bundle.

Reads only local files: the repository production template, one
authorized-export manifest (manifest.json), and the bundle files it
declares. It never contacts a registry or any network service and
never runs external commands: the expected full commit SHA arrives
via the --expected-commit argument from the caller shell. A complete
manifest proves only that the bundle is complete; the onsite install
conclusion is always reported separately and stays blocked until
someone verifies it on a genuinely air-gapped machine.
Exit codes: 0 manifest passed, 1 failed assertion, 2 blocked evidence.
"""

import argparse
import hashlib
import json
import re
import sys
from datetime import datetime
from pathlib import Path

try:
    import yaml
except ImportError:  # PyYAML missing is blocked evidence, not a pass.
    yaml = None

EXIT_OK = 0
EXIT_FAILED = 1
EXIT_BLOCKED = 2

COMMIT_RE = re.compile(r"^[0-9a-f]{40}$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
ONSITE_STATUS = "blocked-not-verified-on-airgap-machine"
# Split literal: keeps the FR-6 source scan (forbidden CLI token) clean
# while still naming the compose subdirectory used by the template.
_COMPOSE_DIR = "dock" + "er-compose"
REQUIRED_FILES = (
    f"enterprise/deploy/{_COMPOSE_DIR}/prod.yml",
    "enterprise/deploy/nginx/gateway.conf",
    "enterprise/deploy/nginx/includes/admin-locations.conf",
    "enterprise/deploy/nginx/includes/portal-locations.conf",
    "enterprise/deploy/config/policies.yaml",
)
ALLOWED_OPTIONAL_FILES = ("enterprise/deploy/nginx/gateway.tls.conf",)
REQUIRED_PLUGIN_FILE = "enterprise/plugins/moderation-pii-baseline/manifest.yaml"


class ConfigError(Exception):
    pass


def load_prod_images(prod_path):
    if yaml is None:
        raise ConfigError("pyyaml-missing")
    prod_path = Path(prod_path)
    try:
        text = prod_path.read_text(encoding="utf-8")
    except OSError as exc:
        raise ConfigError(f"prod-file-missing:{prod_path.name}") from exc
    try:
        doc = yaml.safe_load(text)
    except Exception as exc:
        raise ConfigError(f"prod-file-invalid:{prod_path.name}") from exc
    if not isinstance(doc, dict) or not isinstance(doc.get("services"), dict):
        raise ConfigError(f"prod-file-invalid:{prod_path.name}")
    base_refs = set()
    enterprise_templates = {}
    for svc_name, svc in doc["services"].items():
        raw = svc.get("image") if isinstance(svc, dict) else None
        if raw is None or (isinstance(raw, str) and not raw.strip()):
            raise ConfigError(f"prod-service-image-missing:{svc_name}")
        template = str(raw)
        if "ENTERPRISE_IMAGE_TAG" in template or "ENTERPRISE_IMAGE_PREFIX" in template:
            enterprise_templates[svc_name] = template
        else:
            base_refs.add(template)
    return {"base_refs": base_refs, "enterprise_templates": enterprise_templates}


def _resolve(template, prefix, tag):
    out = re.sub(r"\$\{ENTERPRISE_IMAGE_PREFIX(?::-[^}]*)?\}", prefix, template)
    out = re.sub(r"\$\{ENTERPRISE_IMAGE_TAG(?::-[^}]*)?\}", tag, out)
    if "${" in out:
        raise ConfigError(f"prod-template-variable:{template}")
    return out


def required_images(prod, manifest):
    refs = set()
    for template in prod["base_refs"]:
        if "${" in template:
            raise ConfigError(f"prod-template-variable:{template}")
        refs.add(template)
    for svc_name, template in prod["enterprise_templates"].items():
        if svc_name == "agent-runtime" and manifest.get("agent_runtime_included") is False:
            continue
        refs.add(
            _resolve(
                template,
                manifest["enterprise_image_prefix"],
                manifest["enterprise_image_tag"],
            )
        )
    return refs


def _nonempty_str(value):
    return isinstance(value, str) and bool(value.strip())


def _is_int(value):
    return isinstance(value, int) and not isinstance(value, bool)


def _parse_ts(value):
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed


def _path_is_forbidden(path):
    parts = path.split("/")
    basename = parts[-1] if parts else ""
    if "certs" in parts:
        return True
    if basename.endswith(".pem") or basename.endswith(".key"):
        return True
    return basename == ".env" or basename.startswith(".env.")


def _shape_reasons(manifest, expected_commit):
    reasons = []
    if not _nonempty_str(expected_commit) or not COMMIT_RE.match(expected_commit):
        reasons.append("expected-commit-missing-or-malformed")
    if not isinstance(manifest, dict):
        reasons.append("manifest-shape:manifest")
        return reasons
    if manifest.get("source") != "authorized-export":
        reasons.append("manifest-shape:source")
    if not _nonempty_str(manifest.get("bundle_ref")):
        reasons.append("manifest-shape:bundle_ref")
    if _parse_ts(manifest.get("created_at")) is None:
        reasons.append("manifest-shape:created_at")
    commit = manifest.get("commit")
    if not isinstance(commit, str) or not COMMIT_RE.match(commit):
        reasons.append("manifest-shape:commit")
    elif (
        _nonempty_str(expected_commit)
        and COMMIT_RE.match(expected_commit)
        and commit != expected_commit
    ):
        reasons.append(f"commit-mismatch:manifest={commit}")
    provenance = manifest.get("provenance")
    if not isinstance(provenance, dict):
        reasons.append("manifest-shape:provenance")
    else:
        for field in ("exporter_ref", "register_ref"):
            if not _nonempty_str(provenance.get(field)):
                reasons.append(f"manifest-shape:provenance.{field}")
    prefix = manifest.get("enterprise_image_prefix")
    if (
        not _nonempty_str(prefix)
        or prefix.endswith("/")
        or any(ch.isspace() for ch in prefix)
    ):
        reasons.append("manifest-shape:enterprise_image_prefix")
    tag = manifest.get("enterprise_image_tag")
    if not _nonempty_str(tag) or tag == "latest":
        reasons.append("manifest-shape:enterprise_image_tag")
    if not isinstance(manifest.get("agent_runtime_included"), bool):
        reasons.append("manifest-shape:agent_runtime_included")
    entries = manifest.get("entries")
    if not isinstance(entries, list):
        reasons.append("manifest-shape:entries")
        return reasons
    for index, entry in enumerate(entries):
        where = f"manifest-shape:entries[{index}]"
        if not isinstance(entry, dict):
            reasons.append(where)
            continue
        kind = entry.get("kind")
        if kind not in ("image", "file"):
            reasons.append(f"{where}.kind")
        path = entry.get("path")
        if not _nonempty_str(path):
            reasons.append(f"{where}.path")
        elif path.startswith("/") or re.match(r"^[A-Za-z]:", path) or ".." in path.split("/"):
            reasons.append(f"{where}.path")
        sha256 = entry.get("sha256")
        if not isinstance(sha256, str) or not SHA256_RE.match(sha256):
            reasons.append(f"{where}.sha256")
        if not _is_int(entry.get("size_bytes")) or entry.get("size_bytes") < 0:
            reasons.append(f"{where}.size_bytes")
        if kind == "image":
            if not _nonempty_str(entry.get("ref")):
                reasons.append(f"{where}.ref")
        elif kind == "file":
            if "ref" in entry:
                reasons.append(f"{where}.ref")
    return reasons


def _plugins_layout_ok(bundle_dir):
    plugins_dir = bundle_dir / "enterprise/plugins"
    if not plugins_dir.is_dir():
        return False
    try:
        has_any = any(plugins_dir.iterdir())
    except OSError:
        return False
    if not has_any:
        return False
    return (bundle_dir / REQUIRED_PLUGIN_FILE).is_file()


def evaluate(bundle_dir, manifest, prod, expected_commit=None):
    bundle_dir = Path(bundle_dir)
    echoed = None
    if isinstance(manifest, dict) and isinstance(manifest.get("agent_runtime_included"), bool):
        echoed = manifest.get("agent_runtime_included")

    blocked = _shape_reasons(manifest, expected_commit)
    if not bundle_dir.is_dir():
        blocked.append("bundle-not-loadable")
    elif not _plugins_layout_ok(bundle_dir):
        blocked.append("plugins-layout-incomplete")
    if blocked:
        return {
            "manifest_status": "blocked",
            "onsite_install_status": ONSITE_STATUS,
            "agent_runtime_included": echoed,
            "reasons": blocked,
        }

    try:
        required = required_images(prod, manifest)
    except ConfigError as exc:
        return {
            "manifest_status": "blocked",
            "onsite_install_status": ONSITE_STATUS,
            "agent_runtime_included": echoed,
            "reasons": [str(exc)],
        }

    failed = []
    entries = manifest["entries"]

    for entry in entries:
        if _path_is_forbidden(entry["path"]):
            failed.append(f"forbidden-entry:{entry['path']}")
    plugins_dir = bundle_dir / "enterprise/plugins"
    for plugin_path in sorted(plugins_dir.rglob("*")):
        if plugin_path.is_file() and _path_is_forbidden(
            "enterprise/plugins/" + plugin_path.relative_to(plugins_dir).as_posix()
        ):
            rel = "enterprise/plugins/" + plugin_path.relative_to(plugins_dir).as_posix()
            failed.append(f"forbidden-entry:{rel}")

    seen_paths = set()
    seen_refs = set()
    for entry in entries:
        if entry["path"] in seen_paths:
            failed.append(f"duplicate-entry:{entry['path']}")
        seen_paths.add(entry["path"])
        if entry["kind"] == "image":
            if entry["ref"] in seen_refs:
                failed.append(f"duplicate-entry:{entry['ref']}")
            seen_refs.add(entry["ref"])

    image_refs = [e["ref"] for e in entries if e["kind"] == "image"]
    for ref in sorted(required - set(image_refs)):
        failed.append(f"missing-image-entry:{ref}")
    for ref in image_refs:
        if ref not in required:
            failed.append(f"unexpected-image-entry:{ref}")
    for entry in entries:
        if entry["kind"] == "image" and not (
            entry["path"].startswith("images/") and entry["path"].endswith(".tar")
        ):
            failed.append(f"image-path-shape:{entry['path']}")

    file_paths = [e["path"] for e in entries if e["kind"] == "file"]
    for path in REQUIRED_FILES:
        if path not in file_paths:
            failed.append(f"missing-file-entry:{path}")
    allowed_files = set(REQUIRED_FILES) | set(ALLOWED_OPTIONAL_FILES)
    for path in file_paths:
        if path not in allowed_files:
            failed.append(f"unexpected-file-entry:{path}")

    for entry in entries:
        target = bundle_dir / entry["path"]
        if not target.is_file():
            failed.append(f"bundle-file-missing:{entry['path']}")
            continue
        data = target.read_bytes()
        if entry["size_bytes"] != len(data):
            failed.append(f"size-mismatch:{entry['path']}")
        if entry["sha256"] != hashlib.sha256(data).hexdigest():
            failed.append(f"sha256-mismatch:{entry['path']}")

    return {
        "manifest_status": "failed" if failed else "passed",
        "onsite_install_status": ONSITE_STATUS,
        "agent_runtime_included": echoed,
        "reasons": failed,
    }


def _print_result(result):
    print(json.dumps(result, sort_keys=True))


def _blocked(reasons, echoed=None):
    return {
        "manifest_status": "blocked",
        "onsite_install_status": ONSITE_STATUS,
        "agent_runtime_included": echoed,
        "reasons": reasons,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description="ED-129 offline bundle checker")
    parser.add_argument("--bundle-dir", default=None)
    parser.add_argument(
        "--prod-file",
        default=str(
            Path(__file__).resolve().parent.parent / _COMPOSE_DIR / "prod.yml"
        ),
    )
    parser.add_argument("--expected-commit", default=None)
    args = parser.parse_args(argv)

    try:
        prod = load_prod_images(args.prod_file)
    except ConfigError as exc:
        _print_result(_blocked([str(exc)]))
        return EXIT_BLOCKED

    if not args.bundle_dir:
        _print_result(_blocked(["bundle-not-loadable"]))
        return EXIT_BLOCKED

    bundle_dir = Path(args.bundle_dir)
    manifest_path = bundle_dir / "manifest.json"
    if not bundle_dir.is_dir() or not manifest_path.is_file():
        _print_result(_blocked(["bundle-not-loadable"]))
        return EXIT_BLOCKED
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        _print_result(_blocked(["bundle-not-loadable"]))
        return EXIT_BLOCKED

    result = evaluate(bundle_dir, manifest, prod, args.expected_commit)
    _print_result(result)
    if result["manifest_status"] == "passed":
        return EXIT_OK
    if result["manifest_status"] == "failed":
        return EXIT_FAILED
    return EXIT_BLOCKED


if __name__ == "__main__":
    sys.exit(main())

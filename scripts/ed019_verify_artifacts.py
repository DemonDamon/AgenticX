#!/usr/bin/env python3
"""ED-019 acceptance CLI: verify ED-018 artifacts offline in the task environment.

Identity guard copies the ED-017/018口径 (``validate_identity``): four ED017_*
variables, absolute executable interpreter, 40-char lowercase hex commit SHA
matching the output directory basename. ED-017 pass evidence is read from its
C-01 result.json only (environment.json has no status field and never counts
as a pass on its own).

This script proves the offline layers (classify / content sniff / independent
copy read-back / image four-checks). The in-application desktop render and
the actual download channel belong to ED-069/082, so ``app_render`` and
``app_download`` are always ``blocked`` here and the exit code is 2 whenever
the offline layers pass. Exit codes: 1 = an offline assertion failed,
2 = identity/evidence/manifest/library blocked (or app layers blocked).
"""

from __future__ import annotations

import argparse
import importlib
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from agenticx.tools import office_generation, office_preview_verify

_IDENTITY_VARS = ("ED017_PYTHON", "ED017_RUNTIME_REF", "ED017_COMMIT_SHA", "ED017_SOURCE_REF")
_SHA_RE = re.compile(r"^[0-9a-f]{40}$")


def validate_identity(env, output_dir):
    problems = []
    for var in _IDENTITY_VARS:
        if not env.get(var):
            problems.append(f"missing:{var}")
    python_path = env.get("ED017_PYTHON", "")
    if python_path:
        path = Path(python_path)
        if not path.is_absolute():
            problems.append("python-not-absolute")
        elif not path.is_file():
            problems.append("python-not-a-file")
        elif not os.access(python_path, os.X_OK):
            problems.append("python-not-executable")
    sha = env.get("ED017_COMMIT_SHA", "")
    if sha and not _SHA_RE.match(sha):
        problems.append("sha-not-40-lower-hex")
    if sha and Path(output_dir).name != sha:
        problems.append("output-dir-sha-mismatch")
    return problems


def _evidence_problems(env):
    sha = env.get("ED017_COMMIT_SHA", "")
    root = Path(env.get("ED019_ED017_EVIDENCE_DIR") or ".rdflow/local/enterprise-delivery/ED-017")
    evidence_dir = root / sha
    result_path = evidence_dir / "result.json"
    if not result_path.is_file():
        return [f"missing C-01 result.json for ED-017 at {sha}"]
    try:
        result = json.loads(result_path.read_text(encoding="utf-8"))
        environment = json.loads(
            (evidence_dir / "environment.json").read_text(encoding="utf-8")
        )
    except Exception as exc:
        # Stable reason only: exception text may embed absolute paths.
        return [f"unreadable ED-017 evidence ({type(exc).__name__})"]
    if not isinstance(result, dict):
        return ["ED-017 result.json is not an object"]
    if not isinstance(environment, dict):
        return ["ED-017 environment.json is not an object"]
    problems = []
    if result.get("id") != "ED-017":
        problems.append("result id is not ED-017")
    if result.get("status") != "passed":
        problems.append("result status is not passed")
    if result.get("commit") != sha:
        problems.append("result commit does not match candidate SHA")
    if environment.get("runtime_ref") != env.get("ED017_RUNTIME_REF", ""):
        problems.append("environment runtime_ref mismatch")
    return problems


def _expected_from_spec(spec):
    width = max(len(row) for row in spec["rows"])
    matrix = [list(row) + [""] * (width - len(row)) for row in spec["rows"]]
    matrix.append([spec["marker"]] + [""] * (width - 1))
    return {
        "art-docx-1": {"paragraphs": [spec["title"], *spec["paragraphs"], spec["marker"]]},
        "art-xlsx-1": {"matrix": matrix},
        "art-pptx-1": {"titles": [f"{spec['slides'][0]} {spec['marker']}", *spec["slides"][1:]]},
        "art-pdf-1": {"lines": [spec["title"], *spec["lines"], spec["marker"]]},
        "art-image-1": {"image_size": spec["image_size"], "image_color": spec["image_color"]},
    }


def _write_result(output_dir: Path, result):
    output_dir.mkdir(parents=True, exist_ok=True)
    existing = output_dir / "verify-result.json"
    if existing.is_file():
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        existing.rename(output_dir / f"verify-result.prev-{stamp}.json")
    existing.write_text(
        json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def _base_result(env, task_ref=None):
    return {
        "task_ref": task_ref,
        "commit": env.get("ED017_COMMIT_SHA", ""),
        "status": "blocked",
        "app_render": "blocked",
        "app_download": "blocked",
        "rows": [],
        "errors": [],
    }


def main(argv=None, env=None, import_module=None) -> int:
    env = dict(os.environ if env is None else env)
    import_module = import_module or importlib.import_module
    parser = argparse.ArgumentParser(description="ED-019 verify office artifacts")
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--task-json", default="")
    args = parser.parse_args(argv)
    output_dir = Path(args.output_dir)
    manifest_path = Path(args.manifest)

    problems = validate_identity(env, output_dir)
    if problems:
        print(f"blocked:identity reasons={','.join(problems)}")
        return 2

    evidence_problems = _evidence_problems(env)
    if evidence_problems:
        result = _base_result(env)
        result["errors"] = evidence_problems
        _write_result(output_dir, result)
        print(f"blocked:evidence reasons={','.join(evidence_problems)}")
        return 2

    # Without a spec the verifier still checks format/path layers, but every
    # row is blocked:missing-expectation instead of passing on marker-only.
    expected_by_ref = {}
    spec = None
    spec_rel = env.get("ED019_SPEC_JSON", "")
    if spec_rel:
        try:
            raw_spec = json.loads(Path(spec_rel).read_text(encoding="utf-8"))
            spec = office_generation.normalize_spec(raw_spec)
            expected_by_ref = _expected_from_spec(spec)
        except Exception:
            result = _base_result(env)
            result["errors"] = ["blocked:spec-unreadable"]
            _write_result(output_dir, result)
            print("blocked:spec reasons=spec-unreadable")
            return 2

    task_json = None
    if args.task_json:
        try:
            task_json = json.loads(Path(args.task_json).read_text(encoding="utf-8"))
        except Exception:
            result = _base_result(env)
            result["errors"] = ["blocked:task-json-unreadable"]
            _write_result(output_dir, result)
            print("blocked:task-json reasons=task-json-unreadable")
            return 2
    if spec is not None:
        # The spec is bound to the manifest by task_ref and the fixed
        # artifact_refs; a renamed ref cannot recombine expectations.
        spec_task_json = {
            "task_ref": spec["task_ref"],
            "artifact_refs": [f"art-{kind}-1" for kind in office_preview_verify.KIND_ORDER],
        }
        if task_json is None:
            task_json = spec_task_json
        elif not isinstance(task_json, dict) or task_json.get("task_ref") != spec["task_ref"]:
            result = _base_result(env)
            result["errors"] = ["blocked:spec-task-mismatch"]
            _write_result(output_dir, result)
            print("blocked:spec reasons=spec-task-mismatch")
            return 2

    result = office_preview_verify.verify_artifacts(
        manifest_path,
        manifest_path.parent,
        expected_by_ref,
        task_json=task_json,
        import_module=import_module,
    )
    result["commit"] = env.get("ED017_COMMIT_SHA", "")
    if result.get("errors"):
        # Manifest/task binding problems are prerequisite failures: blocked.
        result["status"] = "blocked"
        _write_result(output_dir, result)
        print(f"blocked:manifest reasons={','.join(result['errors'])}")
        return 2
    _write_result(output_dir, result)
    for row in result["rows"]:
        print(
            f"kind={row['kind']} preview_kind={row['preview_route']} route={row['preview_route']} "
            f"render_ok={str(row['render_ok']).lower()} download_ok={str(row['download_ok']).lower()} "
            f"content_ok={str(row['content_ok']).lower()}"
        )
    if result["status"] == "failed":
        return 1
    # Offline layers passed but app_render/app_download remain blocked.
    return 2


if __name__ == "__main__":
    raise SystemExit(main())

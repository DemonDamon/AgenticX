#!/usr/bin/env python3
"""ED-018 acceptance CLI: generate five artifacts in the verified task environment.

Identity guard copies the ED-017 probe口径 (scripts/ed017_office_runtime_probe.py
``validate_identity``): four ED017_* variables, absolute executable interpreter,
40-char lowercase hex commit SHA matching the output directory basename.
The ED-017 pass evidence is read from its C-01 result.json (status field);
environment.json alone never counts as a pass.
"""

from __future__ import annotations

import argparse
import importlib
import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from agenticx.tools import office_generation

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
    root = Path(env.get("ED018_ED017_EVIDENCE_DIR") or ".rdflow/local/enterprise-delivery/ED-017")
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
        return [f"unreadable ED-017 evidence: {exc}"]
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


def main(argv=None, env=None, import_module=None) -> int:
    env = dict(os.environ if env is None else env)
    import_module = import_module or importlib.import_module
    parser = argparse.ArgumentParser(description="ED-018 generate office artifacts")
    parser.add_argument("--spec-json", required=True)
    parser.add_argument("--output-dir", required=True)
    args = parser.parse_args(argv)
    output_dir = Path(args.output_dir)

    problems = validate_identity(env, output_dir)
    if not env.get("ED018_SPEC_JSON"):
        problems.append("missing:ED018_SPEC_JSON")
    if problems:
        print(f"blocked:identity reasons={','.join(problems)}")
        return 2
    evidence_problems = _evidence_problems(env)
    if evidence_problems:
        print(f"blocked:evidence reasons={','.join(evidence_problems)}")
        return 2
    try:
        raw_spec = json.loads(Path(args.spec_json).read_text(encoding="utf-8"))
        spec = office_generation.normalize_spec(raw_spec)
    except Exception as exc:
        print(f"blocked:spec {exc}")
        return 2
    try:
        manifest = office_generation.generate_artifacts(
            spec, output_dir, import_module=import_module
        )
    except FileExistsError as exc:
        print(f"blocked:output-exists {exc}")
        return 2
    except office_generation.GenerationBlocked as exc:
        print(f"blocked:generation {exc}")
        return 2
    except office_generation.GenerationFailed as exc:
        print(f"failed:generation {exc}")
        return 1
    for entry in manifest["artifacts"]:
        print(f"kind={entry['kind']} ok=true detail={entry['library']}")
    print(f"manifest={output_dir / 'manifest.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

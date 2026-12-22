"""Packaging check: files read at runtime must be part of the built package.

`agx volcengine init` renders the `.tmpl` files under agenticx/cli/templates
with Path(__file__), so an installed wheel that omits them fails with
FileNotFoundError even though a source checkout works.
"""

import subprocess
import sys
import zipfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]

# Same entry point pip uses; stale egg-info would make setuptools reuse an old file list
_BUILD_WHEEL = (
    "import sys; from setuptools import build_meta; "
    "print(build_meta.build_wheel(sys.argv[1]))"
)


def test_wheel_ships_volcengine_templates(tmp_path):
    out = subprocess.run(
        [sys.executable, "-c", _BUILD_WHEEL, str(tmp_path)],
        cwd=REPO_ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    wheel = tmp_path / out.stdout.strip().splitlines()[-1]
    prefix = "agenticx/cli/templates/volcengine/common/"
    shipped = sorted(
        n[len(prefix):]
        for n in zipfile.ZipFile(wheel).namelist()
        if n.startswith(prefix) and n.endswith(".tmpl")
    )
    assert shipped == [
        "Dockerfile.tmpl",
        "agentkit.yaml.tmpl",
        "wrapper_basic.py.tmpl",
        "wrapper_stream.py.tmpl",
    ]

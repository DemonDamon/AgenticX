# ED-019 offline regression tests for the artifact preview/download verifier.
# Synthetic/minimal-writer samples here exercise verification logic only;
# they are NOT section 7.1 delivery evidence. The real-library batch test at
# the bottom uses ED-018's real generate_artifacts output in a temp dir.
import hashlib
import importlib
import importlib.util
import json
import sys
import zipfile
from pathlib import Path

import pytest

from agenticx.studio.session_manager import SessionManager, classify_taskspace_file
from agenticx.memory.session_store import SessionStore
from agenticx.tools import office_generation as gen018
from agenticx.tools import office_preview_verify as verify

_FIXTURES_PATH = Path(__file__).parent / "test_ed018_office_generation.py"
_spec = importlib.util.spec_from_file_location("ed018_fake_fixtures", _FIXTURES_PATH)
_fixtures = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_fixtures)

SPEC = _fixtures.SPEC
MARKER = _fixtures.MARKER
SHA = "a" * 40
RUNTIME_REF = "agent-runtime@sha256:" + "b" * 64


def _expected_by_ref(spec):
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


def _fake_batch(parent: Path, name="batch"):
    out_dir = parent / name
    manifest = gen018.generate_artifacts(
        dict(SPEC), out_dir, import_module=_fixtures.make_importer(_fixtures.all_fake_modules())
    )
    # The ED-018 fake pptx zip omits ppt/presentation.xml; real pptx files
    # always carry it and ED-019's content sniff requires it. Add the entry
    # and refresh the manifest so the synthetic batch has real zip shape.
    with zipfile.ZipFile(out_dir / "report.pptx", "a") as zf:
        zf.writestr("ppt/presentation.xml", "<p:presentation/>")
    manifest = _refresh_entry_hashes(out_dir, manifest)
    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return out_dir, manifest


def _snapshot(folder: Path):
    return {
        p.name: hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(folder.iterdir())
        if p.is_file()
    }


def _refresh_entry_hashes(base_dir: Path, manifest):
    for entry in manifest["artifacts"]:
        data = (base_dir / entry["path_ref"]).read_bytes()
        entry["sha256"] = hashlib.sha256(data).hexdigest()
        entry["size"] = len(data)
    return manifest


@pytest.fixture()
def preview_manager(tmp_path: Path):
    manager = SessionManager()
    manager._session_store = SessionStore(tmp_path / "sessions.sqlite")
    manager._sessions_root = str(tmp_path / "sessions")
    manager._taskspaces_root = str(tmp_path / "taskspaces")
    sid = "preview-session"
    manager.create(session_id=sid)
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    taskspace = manager.add_taskspace(sid, path=str(workspace), label="ws")
    return manager, sid, taskspace["id"], workspace


def test_misnamed_file_rejected_at_content_layer(tmp_path):
    base_dir, manifest = _fake_batch(tmp_path)
    (base_dir / "report.docx").write_text("plain text, not a docx", encoding="utf-8")
    with zipfile.ZipFile(base_dir / "report.pptx", "w"):
        pass  # empty zip
    manifest = _refresh_entry_hashes(base_dir, manifest)
    manifest_path = base_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")

    # Classification is suffix-only: it still calls these office documents.
    assert classify_taskspace_file(base_dir / "report.docx")["preview_kind"] == "office"
    assert classify_taskspace_file(base_dir / "report.pptx")["preview_kind"] == "office"

    result = verify.verify_artifacts(
        manifest_path,
        base_dir,
        _expected_by_ref(SPEC),
        import_module=_fixtures.make_importer(_fixtures.all_fake_modules()),
    )
    rows = {row["kind"]: row for row in result["rows"]}
    assert rows["docx"]["content_ok"] is False
    assert "failed:content-format" in rows["docx"]["errors"]
    assert rows["pptx"]["content_ok"] is False
    assert "failed:content-format" in rows["pptx"]["errors"]
    assert result["status"] == "failed"


def test_independent_copy_matches_expected_content(tmp_path, preview_manager):
    manager, sid, taskspace_id, workspace = preview_manager
    base_dir, manifest = _fake_batch(workspace)
    before = _snapshot(base_dir)

    payload = manager.read_taskspace_file(sid, taskspace_id, "batch/report.docx")
    assert payload["preview_kind"] == "office"
    assert payload["is_binary"] is True
    assert "content" not in payload
    assert Path(payload["absolute_path"]) == (base_dir / "report.docx").resolve()

    result = verify.verify_artifacts(
        base_dir / "manifest.json",
        base_dir,
        _expected_by_ref(SPEC),
        import_module=_fixtures.make_importer(_fixtures.all_fake_modules()),
    )
    assert len(result["rows"]) == 5
    for row in result["rows"]:
        assert row["content_ok"] is True, row
        assert row["render_ok"] is True, row
        assert row["download_ok"] is True, row
        assert row["download_layer"] == "offline_replay"
    image_row = next(r for r in result["rows"] if r["kind"] == "image")
    assert image_row["image_format_ok"] is True
    assert image_row["image_size_ok"] is True
    assert image_row["image_color_ok"] is True
    assert image_row["image_marker_ok"] is True
    assert _snapshot(base_dir) == before


def test_copy_missing_or_truncated_fails(tmp_path, monkeypatch):
    base_dir, _manifest = _fake_batch(tmp_path)
    real_copyfile = verify.shutil.copyfile

    def _truncating_copyfile(src, dst):
        real_copyfile(src, dst)
        if Path(dst).name == "report.docx":
            data = Path(dst).read_bytes()
            Path(dst).write_bytes(data[: max(1, len(data) // 2)])

    monkeypatch.setattr(verify.shutil, "copyfile", _truncating_copyfile)
    result = verify.verify_artifacts(
        base_dir / "manifest.json",
        base_dir,
        _expected_by_ref(SPEC),
        import_module=_fixtures.make_importer(_fixtures.all_fake_modules()),
    )
    rows = {row["kind"]: row for row in result["rows"]}
    assert rows["docx"]["download_ok"] is False
    assert rows["xlsx"]["download_ok"] is True
    assert result["status"] == "failed"


def test_only_fixed_relative_filenames_accepted(tmp_path):
    base_dir, manifest = _fake_batch(tmp_path)
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "report.docx").write_bytes((base_dir / "report.docx").read_bytes())
    (base_dir / "sub").mkdir()
    (base_dir / "sub" / "report.docx").write_bytes((base_dir / "report.docx").read_bytes())
    (base_dir / "other.docx").write_bytes((base_dir / "report.docx").read_bytes())
    importer = _fixtures.make_importer(_fixtures.all_fake_modules())

    for bad_ref in [str(outside / "report.docx"), "sub/report.docx", "other.docx", "../outside/report.docx"]:
        tampered = json.loads(json.dumps(manifest))
        tampered["artifacts"][0]["path_ref"] = bad_ref
        manifest_path = tmp_path / "manifest-bad.json"
        manifest_path.write_text(json.dumps(tampered, ensure_ascii=False), encoding="utf-8")
        result = verify.verify_artifacts(
            manifest_path, base_dir, _expected_by_ref(SPEC), import_module=importer
        )
        docx_row = next(r for r in result["rows"] if r["kind"] == "docx")
        assert "failed:bad-path-ref" in docx_row["errors"], bad_ref
        assert docx_row["content_ok"] is False
        assert docx_row["download_ok"] is False


def test_manifest_binding_enforced(tmp_path):
    base_dir, manifest = _fake_batch(tmp_path)
    importer = _fixtures.make_importer(_fixtures.all_fake_modules())
    expected = _expected_by_ref(SPEC)
    refs = [entry["artifact_ref"] for entry in manifest["artifacts"]]

    cases = []
    missing = json.loads(json.dumps(manifest))
    missing["artifacts"] = missing["artifacts"][:4]
    cases.append((missing, None))
    reversed_order = json.loads(json.dumps(manifest))
    reversed_order["artifacts"] = list(reversed(reversed_order["artifacts"]))
    cases.append((reversed_order, None))
    no_library = json.loads(json.dumps(manifest))
    del no_library["artifacts"][1]["library"]
    cases.append((no_library, None))
    cases.append((manifest, {"task_ref": "task-other", "artifact_refs": refs}))
    cases.append((manifest, {"task_ref": manifest["task_ref"], "artifact_refs": list(reversed(refs))}))

    for index, (candidate, task_json) in enumerate(cases):
        manifest_path = tmp_path / f"manifest-case{index}.json"
        manifest_path.write_text(json.dumps(candidate, ensure_ascii=False), encoding="utf-8")
        result = verify.verify_artifacts(
            manifest_path, base_dir, expected, task_json=task_json, import_module=importer
        )
        assert result["status"] == "failed", index
        assert result["errors"], index


def _script_env(tmp_path: Path, evidence_root: Path):
    spec_path = tmp_path / "spec.json"
    spec_path.write_text(json.dumps(SPEC, ensure_ascii=False), encoding="utf-8")
    return {
        "ED017_PYTHON": sys.executable,
        "ED017_RUNTIME_REF": RUNTIME_REF,
        "ED017_COMMIT_SHA": SHA,
        "ED017_SOURCE_REF": "agent-runtime@sha256:" + "c" * 64,
        "ED019_ED017_EVIDENCE_DIR": str(evidence_root),
        "ED019_SPEC_JSON": str(spec_path),
    }


def _write_evidence(evidence_root: Path, commit=SHA, runtime_ref=RUNTIME_REF):
    folder = evidence_root / commit
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "result.json").write_text(
        json.dumps({"id": "ED-017", "status": "passed", "commit": commit}), encoding="utf-8"
    )
    (folder / "environment.json").write_text(
        json.dumps({"runtime_ref": runtime_ref}), encoding="utf-8"
    )


def _run_script(tmp_path, base_dir):
    from scripts.ed019_verify_artifacts import main as script_main

    evidence_root = tmp_path / "evidence"
    out_dir = tmp_path / "ED-019" / SHA
    env = _script_env(tmp_path, evidence_root)
    code = script_main(
        ["--manifest", str(base_dir / "manifest.json"), "--output-dir", str(out_dir)],
        env=env,
        import_module=_fixtures.make_importer(_fixtures.all_fake_modules()),
    )
    return code, out_dir


def test_missing_app_render_chain_blocks_signoff(tmp_path):
    base_dir, _manifest = _fake_batch(tmp_path)
    evidence_root = tmp_path / "evidence"
    _write_evidence(evidence_root)
    code, out_dir = _run_script(tmp_path, base_dir)
    assert code == 2
    result = json.loads((out_dir / "verify-result.json").read_text(encoding="utf-8"))
    assert result["status"] == "blocked"
    assert result["app_render"] == "blocked"
    assert result["app_download"] == "blocked"
    assert all(row["content_ok"] and row["download_ok"] for row in result["rows"])


def test_stale_ed017_evidence_blocks(tmp_path):
    base_dir, _manifest = _fake_batch(tmp_path)
    evidence_root = tmp_path / "evidence"
    _write_evidence(evidence_root, commit="b" * 40)
    code, out_dir = _run_script(tmp_path, base_dir)
    assert code == 2
    result = json.loads((out_dir / "verify-result.json").read_text(encoding="utf-8"))
    assert result["status"] == "blocked"
    assert result["app_render"] == "blocked"


def test_rerun_preserves_history_and_redacts(tmp_path):
    base_dir, manifest = _fake_batch(tmp_path)
    evidence_root = tmp_path / "evidence"
    _write_evidence(evidence_root)
    code1, out_dir = _run_script(tmp_path, base_dir)
    first_text = (out_dir / "verify-result.json").read_text(encoding="utf-8")
    code2, _ = _run_script(tmp_path, base_dir)
    assert code1 == 2 and code2 == 2
    assert list(out_dir.glob("verify-result.prev-*.json"))
    second_text = (out_dir / "verify-result.json").read_text(encoding="utf-8")
    assert str(tmp_path) not in first_text
    assert str(tmp_path) not in second_text
    assert manifest["task_ref"] in second_text


def test_missing_expectation_blocks_instead_of_marker_only_green(tmp_path):
    base_dir, _manifest = _fake_batch(tmp_path)
    importer = _fixtures.make_importer(_fixtures.all_fake_modules())

    # No expectations at all: format/path layers still run, but nothing may
    # be reported green on a marker-only basis.
    result = verify.verify_artifacts(
        base_dir / "manifest.json", base_dir, {}, import_module=importer
    )
    assert result["status"] == "blocked"
    for row in result["rows"]:
        assert row["content_ok"] is False, row
        assert row["render_ok"] is False, row
        assert row["download_ok"] is False, row
        assert f"blocked:missing-expectation:{row['kind']}" in row["errors"], row

    # A single missing ref blocks only that kind, still without green.
    partial = _expected_by_ref(SPEC)
    del partial["art-xlsx-1"]
    result = verify.verify_artifacts(
        base_dir / "manifest.json", base_dir, partial, import_module=importer
    )
    rows = {row["kind"]: row for row in result["rows"]}
    assert rows["xlsx"]["content_ok"] is False
    assert "blocked:missing-expectation:xlsx" in rows["xlsx"]["errors"]
    assert rows["docx"]["content_ok"] is True
    assert result["status"] == "blocked"

    # Format rejection still wins over the missing-expectation block.
    (base_dir / "report.docx").write_text("not a docx", encoding="utf-8")
    result = verify.verify_artifacts(
        base_dir / "manifest.json", base_dir, {}, import_module=importer
    )
    docx_row = next(r for r in result["rows"] if r["kind"] == "docx")
    assert "failed:content-format" in docx_row["errors"]
    assert result["status"] == "failed"


def test_renamed_refs_cannot_bypass_expectation(tmp_path):
    base_dir, manifest = _fake_batch(tmp_path)
    tampered = json.loads(json.dumps(manifest))
    renamed_expected = {}
    for entry in tampered["artifacts"]:
        entry["artifact_ref"] = entry["artifact_ref"] + "-renamed"
    for ref, expectation in _expected_by_ref(SPEC).items():
        renamed_expected[ref + "-renamed"] = expectation
    manifest_path = tmp_path / "manifest-renamed.json"
    manifest_path.write_text(json.dumps(tampered, ensure_ascii=False), encoding="utf-8")
    result = verify.verify_artifacts(
        manifest_path,
        base_dir,
        renamed_expected,
        import_module=_fixtures.make_importer(_fixtures.all_fake_modules()),
    )
    assert result["status"] == "failed"
    assert result["rows"] == []


def test_script_spec_task_ref_mismatch_blocks_without_green(tmp_path, capsys):
    base_dir, _manifest = _fake_batch(tmp_path)
    evidence_root = tmp_path / "evidence"
    _write_evidence(evidence_root)
    from scripts.ed019_verify_artifacts import main as script_main

    env = _script_env(tmp_path, evidence_root)
    spec_path = Path(env["ED019_SPEC_JSON"])
    wrong_spec = dict(SPEC)
    wrong_spec["task_ref"] = "task-other-ref"
    spec_path.write_text(json.dumps(wrong_spec, ensure_ascii=False), encoding="utf-8")
    out_dir = tmp_path / "ED-019" / SHA
    code = script_main(
        ["--manifest", str(base_dir / "manifest.json"), "--output-dir", str(out_dir)],
        env=env,
        import_module=_fixtures.make_importer(_fixtures.all_fake_modules()),
    )
    assert code == 2
    text = (out_dir / "verify-result.json").read_text(encoding="utf-8")
    assert json.loads(text)["status"] == "blocked"
    assert "task-binding" in text
    assert str(tmp_path) not in text
    assert str(tmp_path) not in capsys.readouterr().out


def test_script_without_spec_blocks_rows(tmp_path):
    base_dir, _manifest = _fake_batch(tmp_path)
    evidence_root = tmp_path / "evidence"
    _write_evidence(evidence_root)
    from scripts.ed019_verify_artifacts import main as script_main

    env = _script_env(tmp_path, evidence_root)
    del env["ED019_SPEC_JSON"]
    out_dir = tmp_path / "ED-019" / SHA
    code = script_main(
        ["--manifest", str(base_dir / "manifest.json"), "--output-dir", str(out_dir)],
        env=env,
        import_module=_fixtures.make_importer(_fixtures.all_fake_modules()),
    )
    assert code == 2
    result = json.loads((out_dir / "verify-result.json").read_text(encoding="utf-8"))
    assert result["status"] == "blocked"
    assert result["rows"]
    for row in result["rows"]:
        assert row["content_ok"] is False, row
        assert row["render_ok"] is False, row
        assert f"blocked:missing-expectation:{row['kind']}" in row["errors"], row


def test_script_unreadable_spec_redacts_paths(tmp_path, capsys):
    base_dir, _manifest = _fake_batch(tmp_path)
    evidence_root = tmp_path / "evidence"
    _write_evidence(evidence_root)
    from scripts.ed019_verify_artifacts import main as script_main

    env = _script_env(tmp_path, evidence_root)
    env["ED019_SPEC_JSON"] = str(tmp_path / "does-not-exist.json")
    out_dir = tmp_path / "ED-019" / SHA
    code = script_main(
        ["--manifest", str(base_dir / "manifest.json"), "--output-dir", str(out_dir)],
        env=env,
        import_module=_fixtures.make_importer(_fixtures.all_fake_modules()),
    )
    assert code == 2
    text = (out_dir / "verify-result.json").read_text(encoding="utf-8")
    assert "spec-unreadable" in text
    assert str(tmp_path) not in text
    assert str(tmp_path) not in capsys.readouterr().out


def test_real_batch_artifacts_verify_offline_layer(tmp_path):
    for libname in ("docx", "pptx", "fitz", "PIL.Image"):
        pytest.importorskip(libname)
    try:
        importlib.import_module("openpyxl")
    except ImportError:
        pytest.importorskip("xlsxwriter")

    spec_in = {
        "task_ref": "task-ed019-real",
        "title": "A & B 中文标题 <x>",
        "marker": "ACC9f41-ed019-real-marker",
        "paragraphs": ["第一段 A & B 内容。"],
        "rows": [["项目", "金额"], ["研发 <一>", "  spaced  "], ["研发 <一>", "A & B"]],
        "slides": ["中文第1页", "中文第2页", "中文第3页"],
        "lines": ["中文第一行 A & B。"],
        "image_size": [320, 200],
        "image_color": [200, 30, 30],
    }
    base_dir = tmp_path / "realbatch"
    gen018.generate_artifacts(spec_in, base_dir, importlib.import_module)
    before = _snapshot(base_dir)

    result = verify.verify_artifacts(
        base_dir / "manifest.json",
        base_dir,
        _expected_by_ref(spec_in),
        import_module=importlib.import_module,
    )
    assert result["status"] == "blocked"  # app layers blocked offline
    assert result["app_render"] == "blocked"
    assert result["app_download"] == "blocked"
    assert len(result["rows"]) == 5
    for row in result["rows"]:
        assert row["content_ok"] is True, row
        assert row["render_ok"] is True, row
        assert row["download_ok"] is True, row
    image_row = next(r for r in result["rows"] if r["kind"] == "image")
    assert image_row["image_format_ok"] is True
    assert image_row["image_size_ok"] is True
    assert image_row["image_color_ok"] is True
    assert image_row["image_marker_ok"] is True
    assert _snapshot(base_dir) == before

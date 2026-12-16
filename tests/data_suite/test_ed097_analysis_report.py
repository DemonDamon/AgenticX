"""ED-097 analysis report: synthetic rows -> bind -> office file -> reconcile.

Plan: 2026-12-15-ed-097-analysis-report (sections 5/6/7/9, B2 D1-D5).

Composition path actually driven here (B2 D1 = task-layer composition A,
no new export surface, no production composition code):
synthetic in-memory detail rows -> ``secure_bind_widget`` / ``bind_widget``
(``agenticx/data_suite/acl/secure.py`` / ``.../dashboard/binder.py``)
computes per-group summaries -> those computed point values (never
hand-copied literals) become the rows of the existing ED-018
``office_generate`` tool spec (``dispatch_tool`` ->
``agenticx/tools/office_generation.py`` ``generate_artifacts`` ->
``generate_xlsx``) -> the written ``report.xlsx`` is read back with
openpyxl and every summary cell is asserted against an independent
recomputation from the detail rows (explicit per-row accumulation loops
below). A tampered-spec negative control proves the reconciliation is
not vacuous: office write success alone is not calculation evidence.

Per B2: D2 format is xlsx (the ED-018 surface writes docx/xlsx/pptx/
pdf/image; no md generator exists there, so md stays a remainder);
D3 offline = synthetic rows only, real connector/ACL sources blocked;
D4 asserted order is the current redact-then-filter semantics;
D5 only numeric values and grouping structure are reconciled,
narrative copy (titles/paragraphs/marker) is not evidence.
"""

import importlib
import json
from pathlib import Path

import pytest

from agenticx.data_suite.acl.gate import QueryAccessDenied
from agenticx.data_suite.acl.policy import DatasetGrant, QueryAclPolicy
from agenticx.data_suite.acl.secure import secure_bind_widget
from agenticx.data_suite.dashboard.binder import bind_widget
from agenticx.data_suite.dashboard.explore import compare_series
from agenticx.data_suite.dashboard.spec import WidgetSpec
from agenticx.data_suite.masking import MaskingEngine
from agenticx.data_suite.masking.policy import FieldRule, MaskingPolicy

# --- Synthetic detail rows (D3: memory dict rows only, no real dataset) ---
# Fields: grouping key (region), filter key (status), numeric (orders).
# member_id exists only to prove forced masking runs without touching
# the grouped/summed fields. 8 rows: small enough to recompute by hand.
ROWS = [
    {"member_id": "M-001", "region": "east", "status": "active", "orders": 3},
    {"member_id": "M-002", "region": "east", "status": "active", "orders": 1},
    {"member_id": "M-003", "region": "east", "status": "inactive", "orders": 4},
    {"member_id": "M-004", "region": "west", "status": "inactive", "orders": 7},
    {"member_id": "M-005", "region": "west", "status": "active", "orders": 2},
    {"member_id": "M-006", "region": "west", "status": "active", "orders": 6},
    {"member_id": "M-007", "region": "north", "status": "active", "orders": 4},
    {"member_id": "M-008", "region": "north", "status": "inactive", "orders": 9},
]

SUM_WIDGET = WidgetSpec(
    id="orders_sum_by_region",
    title="Orders sum by region",
    chart="bar",
    dataset="members",
    group_by="region",
    metric="sum",
    metric_field="orders",
)
COUNT_WIDGET = WidgetSpec(
    id="members_by_region",
    title="Members by region",
    chart="bar",
    dataset="members",
    group_by="region",
    metric="count",
)
AVG_WIDGET = WidgetSpec(
    id="avg_orders_by_region",
    title="Avg orders by region",
    chart="line",
    dataset="members",
    group_by="region",
    metric="avg",
    metric_field="orders",
)
STAT_WIDGET = WidgetSpec(
    id="row_stat",
    title="Row stat",
    chart="stat",
    dataset="members",
    metric="count",
)

MARKER = "ACC9f41-ed097-example-marker"
TASK_REF = "task-ed097-001"


# --- Independent recomputation (per-row accumulation, plan 5.1) ---
# These loops deliberately do not call binder helpers: each expected
# value is accumulated row by row directly from ROWS above.


def _filtered(rows, filters=None):
    out = []
    for row in rows:  # 逐行来源: every detail row inspected in order
        if filters and not all(row.get(k) == v for k, v in filters.items()):
            continue
        out.append(row)
    return out


def _expected_group_sum(rows, group_key, value_key, filters=None):
    totals = {}
    for row in _filtered(rows, filters):
        key = str(row.get(group_key) or "")
        totals[key] = totals.get(key, 0.0) + float(row.get(value_key) or 0)
    return {key: totals[key] for key in sorted(totals)}


def _expected_group_count(rows, group_key, filters=None):
    counts = {}
    for row in _filtered(rows, filters):
        key = str(row.get(group_key) or "")
        counts[key] = counts.get(key, 0.0) + 1.0
    return {key: counts[key] for key in sorted(counts)}


def _expected_group_avg(rows, group_key, value_key, filters=None):
    sums = {}
    counts = {}
    for row in _filtered(rows, filters):
        key = str(row.get(group_key) or "")
        sums[key] = sums.get(key, 0.0) + float(row.get(value_key) or 0)
        counts[key] = counts.get(key, 0) + 1
    return {key: sums[key] / counts[key] for key in sorted(sums)}


def _points_dict(series):
    return {point.name: point.value for point in series.points}


# --- FR-1 / AC-1.1: grouped sum & count recomputable, sorted, empty zero ---


def test_grouped_sum_is_recomputable_from_rows():
    series = bind_widget(SUM_WIDGET, ROWS)
    expected_sum = _expected_group_sum(ROWS, "region", "orders")
    assert _points_dict(series) == expected_sum
    # Grouping structure / sort order is part of the reconciled evidence (D5).
    assert [p.name for p in series.points] == sorted(expected_sum)
    assert series.meta["row_count"] == len(_filtered(ROWS))

    counted = bind_widget(COUNT_WIDGET, ROWS)
    assert _points_dict(counted) == _expected_group_count(ROWS, "region")
    assert counted.meta["row_count"] == len(_filtered(ROWS))

    # Empty set: grouped bind yields no points and zero row count.
    empty = bind_widget(SUM_WIDGET, ROWS, filters={"region": "nowhere"})
    assert empty.points == []
    assert empty.meta["row_count"] == 0


# --- FR-2 / AC-2.1: filtered avg, row-count meta, empty stat zero ---


def test_filtered_avg_and_row_count():
    filters = {"status": "active"}
    series = bind_widget(AVG_WIDGET, ROWS, filters=filters)
    assert _points_dict(series) == _expected_group_avg(
        ROWS, "region", "orders", filters=filters
    )
    assert series.meta["row_count"] == len(_filtered(ROWS, filters))

    stat = bind_widget(STAT_WIDGET, ROWS, filters=filters)
    assert stat.points[0].value == float(len(_filtered(ROWS, filters)))

    empty_stat = bind_widget(STAT_WIDGET, ROWS, filters={"region": "nowhere"})
    assert empty_stat.points[0].value == 0.0
    assert empty_stat.meta["row_count"] == 0


# --- FR-3 / AC-3.1: masking before filtering (D4 current order), role gate ---


def _status_masking_engine():
    # Synthetic policy: analyst sees status partially masked. The
    # existing engine renders "active" as "a" + "****" + "e".
    policy = MaskingPolicy(
        id="synthetic-ed097-masking",
        rules=[
            FieldRule(
                field="status",
                sensitivity="internal",
                strategies={"analyst": "partial"},
                default_strategy="partial",
            )
        ],
    )
    return MaskingEngine(policy)


def test_masking_applies_before_filtering():
    engine = _status_masking_engine()
    # Raw-value filter misses after masking (filter sees masked rows).
    raw = bind_widget(
        STAT_WIDGET, ROWS, filters={"status": "active"}, masking=engine, role="analyst"
    )
    assert raw.points[0].value == 0.0
    assert raw.meta["row_count"] == 0

    # Masked-value filter hits exactly the originally-active rows:
    # partial("active") == "a****e" by the engine's first/last rule.
    masked_value = "a" + "*" * 4 + "e"
    hit = bind_widget(
        STAT_WIDGET, ROWS, filters={"status": masked_value}, masking=engine, role="analyst"
    )
    expected_hits = float(sum(1 for row in ROWS if row["status"] == "active"))
    assert hit.points[0].value == expected_hits
    assert hit.meta["row_count"] == int(expected_hits)

    # Masking without a role is rejected before any filtering.
    with pytest.raises(ValueError, match="role"):
        bind_widget(STAT_WIDGET, ROWS, masking=engine)


def test_secure_bind_denies_before_binding(monkeypatch):
    import agenticx.data_suite.acl.secure as secure_mod

    calls = []

    def counting_bind_widget(*args, **kwargs):
        calls.append((args, kwargs))
        raise AssertionError("bind_widget must not run when ACL denies")

    monkeypatch.setattr(secure_mod, "bind_widget", counting_bind_widget)
    deny_acl = QueryAclPolicy(id="synthetic-ed097-deny", default_effect="deny", grants=[])
    with pytest.raises(QueryAccessDenied):
        secure_bind_widget(
            COUNT_WIDGET,
            ROWS,
            role="analyst",
            acl=deny_acl,
            masking=_status_masking_engine(),
        )
    assert calls == []


# --- FR-4 / AC-4.1: compare_series both columns recomputable ---


def test_compare_series_recomputable():
    left_filters = {"status": "active"}
    right_filters = {"status": "inactive"}
    left, right = compare_series(
        COUNT_WIDGET,
        ROWS,
        left_filters=left_filters,
        right_filters=right_filters,
        left_label="active",
        right_label="inactive",
    )
    assert _points_dict(left) == _expected_group_count(ROWS, "region", left_filters)
    assert _points_dict(right) == _expected_group_count(ROWS, "region", right_filters)
    assert left.title == f"{COUNT_WIDGET.title} (active)"
    assert right.title == f"{COUNT_WIDGET.title} (inactive)"
    assert left.meta["compare"] == "active"
    assert right.meta["compare"] == "inactive"
    assert left.meta["row_count"] == len(_filtered(ROWS, left_filters))
    assert right.meta["row_count"] == len(_filtered(ROWS, right_filters))


# --- FR-5 / AC-5.1 (B2 D1 task-layer composition): report file evidence ---


def _allow_acl():
    return QueryAclPolicy(
        id="synthetic-ed097-allow",
        default_effect="deny",
        grants=[
            DatasetGrant(
                role="analyst",
                datasets=frozenset({"members"}),
                boards=frozenset(),
            )
        ],
    )


def _member_masking_engine():
    # Forced masking on the secure path touches only member_id, so the
    # region/orders summaries are computed over unmasked grouping and
    # numeric fields while masking demonstrably runs.
    policy = MaskingPolicy(
        id="synthetic-ed097-member-masking",
        rules=[
            FieldRule(
                field="member_id",
                sensitivity="internal",
                strategies={"analyst": "hash"},
                default_strategy="hash",
            )
        ],
    )
    return MaskingEngine(policy)


def _fmt(value):
    number = float(value)
    return str(int(number)) if number.is_integer() else repr(number)


def _computed_report_rows():
    """Secure-bind summaries -> office spec rows built from computed points.

    Returns (rows_for_office_spec, expected) where expected is the
    independent recomputation used later to reconcile the file.
    """
    acl = _allow_acl()
    masking = _member_masking_engine()
    sum_series = secure_bind_widget(
        SUM_WIDGET, ROWS, role="analyst", acl=acl, masking=masking
    )
    count_series = secure_bind_widget(
        COUNT_WIDGET, ROWS, role="analyst", acl=acl, masking=masking
    )
    expected_sum = _expected_group_sum(ROWS, "region", "orders")
    expected_count = _expected_group_count(ROWS, "region")
    # Chain link 1: computed series already equal independent recomputation.
    assert _points_dict(sum_series) == expected_sum
    assert _points_dict(count_series) == expected_count
    assert [p.name for p in sum_series.points] == [p.name for p in count_series.points]
    assert sum_series.meta["row_count"] == len(_filtered(ROWS))

    # Chain link 2: office rows carry the computed point values verbatim
    # (formatted from the binder output above, never hand-copied literals).
    rows = [["region", "orders_sum", "member_count"]]
    for sum_point, count_point in zip(sum_series.points, count_series.points):
        assert sum_point.name == count_point.name
        rows.append([sum_point.name, _fmt(sum_point.value), _fmt(count_point.value)])
    expected = {
        group: (expected_sum[group], expected_count[group]) for group in expected_sum
    }
    return rows, expected


class _FakeGate:
    def __init__(self, approved):
        self._approved = approved

    def is_service_mode(self):
        return True


def _drive_office_generate(tmp_path, monkeypatch, rows, base_name):
    """Drive the anchored ED-018 office_generate tool entry (ED-095 pattern).

    Real libraries only; generation runs through the unpatched
    ``generate_artifacts`` -> ``generate_xlsx`` path. Writes only under
    the pytest ``tmp_path`` workspace.
    """
    for libname in ("docx", "pptx", "fitz", "PIL.Image"):
        pytest.importorskip(libname)
    try:
        importlib.import_module("openpyxl")
    except ImportError:
        pytest.importorskip("xlsxwriter")

    from agenticx.cli import agent_tools
    from agenticx.studio.session_manager import StudioSession
    from agenticx.tools import office_generation as gen

    if gen._find_cjk_fontfile() is None:
        pytest.skip("no CJK fontfile on this host; target-env re-verification required")

    workspace = tmp_path / "workspace"
    workspace.mkdir(exist_ok=True)
    monkeypatch.chdir(workspace)
    calls = []

    async def fake_confirm(question, *, confirm_gate=None, context=None, emit_event=None, session=None):
        calls.append({"question": question, "context": context})
        return True

    monkeypatch.setattr(agent_tools, "_confirm", fake_confirm)
    session = StudioSession()
    session.workspace_dir = str(workspace)
    args = {
        "task_ref": TASK_REF,
        "title": "Synthetic regional summary report",
        "marker": MARKER,
        # Narrative paragraph is intentionally not reconciled (D5).
        "paragraphs": ["Synthetic narrative, not numeric evidence."],
        "rows": rows,
        "slides": ["Synthetic Summary"],
        "lines": [],
        "image_size": [320, 200],
        "image_color": [200, 30, 30],
        "output_dir": base_name,
    }
    result = agent_tools.dispatch_tool(
        "office_generate", args, session, confirm_gate=_FakeGate(True)
    )
    assert result.startswith("OK:"), result
    assert len(calls) == 1
    assert calls[0]["context"]["tool"] == "office_generate"
    target = workspace / base_name / "office-001"
    assert (target / "report.xlsx").is_file()
    return target


def _reconcile_xlsx(path, expected):
    """Assert every summary cell equals independent recomputation (D5).

    Raises AssertionError on any numeric/grouping mismatch; raising is
    the reconciliation verdict, used positively by AC-5.1 and negatively
    by the tampered-spec control.
    """
    openpyxl = pytest.importorskip("openpyxl")
    workbook = openpyxl.load_workbook(str(path))
    sheet = workbook.active
    assert [sheet.cell(row=1, column=c).value for c in (1, 2, 3)] == [
        "region",
        "orders_sum",
        "member_count",
    ]
    groups = [sheet.cell(row=r, column=1).value for r in range(2, 2 + len(expected))]
    assert groups == sorted(expected), f"grouping/order {groups!r} != {sorted(expected)!r}"
    for index, group in enumerate(groups):
        row_idx = 2 + index
        want_sum, want_count = expected[group]
        got_sum = float(sheet.cell(row=row_idx, column=2).value)
        got_count = float(sheet.cell(row=row_idx, column=3).value)
        assert got_sum == want_sum, f"{group} orders_sum {got_sum!r} != recomputed {want_sum!r}"
        assert got_count == want_count, (
            f"{group} member_count {got_count!r} != recomputed {want_count!r}"
        )
    # Marker row written by generate_xlsx after the data rows: structural
    # evidence the ED-018 writer ran, not numeric evidence.
    assert sheet.cell(row=2 + len(expected), column=1).value == MARKER


def test_report_file_matches_recomputed_summaries(tmp_path, monkeypatch):
    """AC-5.1: secure-bind computed values -> office xlsx -> readback == recomputed."""
    rows, expected = _computed_report_rows()
    target = _drive_office_generate(tmp_path, monkeypatch, rows, "outbase")

    manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["task_ref"] == TASK_REF
    xlsx_entry = next(e for e in manifest["artifacts"] if e["kind"] == "xlsx")
    assert xlsx_entry["path_ref"] == "report.xlsx"
    assert xlsx_entry["marker"] == MARKER

    _reconcile_xlsx(target / "report.xlsx", expected)


def test_report_tampered_value_fails_reconciliation(tmp_path, monkeypatch):
    """Negative control: a forged summary cell must fail reconciliation.

    The tampered spec still writes successfully through office_generate,
    proving write-success alone is not calculation evidence (plan FR-5
    classification: hand-copied/forged spec numbers do not count).
    """
    rows, expected = _computed_report_rows()
    tampered = [list(row) for row in rows]
    # Tamper the first data row's orders_sum by +1 relative to the
    # computed value (derived from the computed rows, not a new literal
    # summary): reconciliation against recomputation must reject it.
    tampered[1][1] = _fmt(float(tampered[1][1]) + 1.0)
    assert tampered[1][1] != rows[1][1]

    target = _drive_office_generate(tmp_path, monkeypatch, tampered, "outbase")
    with pytest.raises(AssertionError, match="orders_sum"):
        _reconcile_xlsx(target / "report.xlsx", expected)

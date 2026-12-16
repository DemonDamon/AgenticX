from datetime import datetime

from agenticx.data_suite.jobs.lineage import LineageLog


def test_lineage_append_only():
    log = LineageLog()
    log.record("a", inputs={"n": 1}, outputs={"n": 1})
    log.record("b", inputs={"n": 1}, outputs={"n": 0}, meta={"drop": ["id"]})
    assert len(log.events) == 2
    assert log.events[0]["node_id"] == "a"
    assert "ts" in log.events[0]
    assert log.events[1]["meta"]["drop"] == ["id"]


# ED-087 (b): memory-only event-list boundary regression. LineageLog is an
# in-memory append list with no persistence/query surface (plan FR-3/5.2);
# these pins lock the current semantics without claiming a query surface.
def test_lineage_defaults_and_instance_isolation():
    log = LineageLog()
    log.record("a")
    assert log.events[0]["inputs"] is None
    assert log.events[0]["outputs"] is None
    assert log.events[0]["meta"] == {}
    # No class-level/shared storage: a fresh log starts empty.
    assert LineageLog().events == []


def test_lineage_meta_top_level_copy_isolation():
    log = LineageLog()
    meta = {"drop": ["id"]}
    log.record("a", meta=meta)
    meta["drop"] = ["tampered"]
    meta["extra"] = True
    stored = log.events[0]["meta"]
    assert stored == {"drop": ["id"]}


def test_lineage_order_and_timestamp_shape():
    log = LineageLog()
    log.record("b")
    log.record("a")
    assert [event["node_id"] for event in log.events] == ["b", "a"]
    parsed = datetime.fromisoformat(log.events[0]["ts"])
    assert parsed.tzinfo is not None

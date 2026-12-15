# ED-125 offline tests: real gateway manifests are read-only inputs;
# synthetic observations live only in tmp_path and never sign off ED-125.
import copy
import importlib.util
import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
REAL_DIR = REPO_ROOT / "enterprise" / "deploy" / "gateway"
CHECKER_PATH = REAL_DIR / "check_elastic_scaling.py"
MANIFEST_NAMES = ("deployment.yaml", "hpa.yaml", "service.yaml", "values.example.yaml")

def _load_checker_module():
    spec = importlib.util.spec_from_file_location("ed125_checker", CHECKER_PATH)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


checker = _load_checker_module()

FAKE_COMMIT = "1" * 40
DIGEST = "sha256:" + "a" * 64
LOAD_REF = "ed125-load-window-01"


def _replicas(n):
    return [
        {
            "replica_ref": f"gw-r{i + 1}",
            "ready": True,
            "policy_status": "applied",
            "image_digest": DIGEST,
        }
        for i in range(n)
    ]


def make_observation(**overrides):
    obs = {
        "record_ref": "ed125-gateway-obs-01",
        "source": "authorized-export",
        "captured_at": "2026-12-15T08:05:00+08:00",
        "commit": FAKE_COMMIT,
        "provenance": {
            "exporter_ref": "ed125-authorized-exporter-01",
            "register_ref": "ed125-observation-register-01",
        },
        "scaling_event": {
            "event_ref": "ed125-hpa-event-01",
            "trigger": "autoscaling-hpa",
            "load_ref": LOAD_REF,
            "started_at": "2026-12-15T08:00:00+08:00",
            "observed_at": "2026-12-15T08:05:00+08:00",
        },
        "gateway": {
            "deployment": "agenticx-gateway",
            "desired_replicas_before": 2,
            "ready_replicas_before": 2,
            "desired_replicas_after": 3,
            "ready_replicas_after": 3,
            "replicas": _replicas(3),
            "requests": {
                "window_ref": LOAD_REF,
                "total": 3,
                "succeeded": 3,
                "failed": 0,
            },
        },
        "execution_nodes": {
            "gateway_replicas_substitute": False,
            "agent_runtime_replica_refs": [],
        },
    }
    obs.update(overrides)
    return obs


def _eval(obs, expected=FAKE_COMMIT):
    return checker.evaluate(checker.load_gateway_manifests(REAL_DIR), obs, expected)


def _write_obs(tmp_path, obs):
    path = tmp_path / "obs.json"
    path.write_text(json.dumps(obs), encoding="utf-8")
    return path


def test_gateway_manifests_satisfy_elastic_invariants():
    result = checker.evaluate(checker.load_gateway_manifests(REAL_DIR), None)
    assert result["config_status"] == "passed", result["reasons"]

    tampered = copy.deepcopy(checker.load_gateway_manifests(REAL_DIR))
    tampered["hpa.yaml"]["spec"]["minReplicas"] = 7
    result = checker.evaluate(tampered, None)
    assert result["config_status"] == "failed"
    assert "hpa-range-inverted" in result["reasons"]

    tampered = copy.deepcopy(checker.load_gateway_manifests(REAL_DIR))
    del tampered["deployment.yaml"]["spec"]["template"]["spec"]["containers"][0]["resources"]["requests"]["cpu"]
    result = checker.evaluate(tampered, None)
    assert result["config_status"] == "failed"
    assert "missing-resource-requests-cpu" in result["reasons"]


def test_config_only_never_claims_measured_pass(capsys):
    result = checker.evaluate(checker.load_gateway_manifests(REAL_DIR), None)
    assert result["measured_status"] == "blocked"
    assert "no-authorized-observation-supplied" in result["reasons"]
    assert checker.main(["--deploy-dir", str(REAL_DIR), "--require-measured"]) == 2
    capsys.readouterr()
    assert checker.main(["--deploy-dir", str(REAL_DIR)]) == 0


def test_observation_without_scale_event_is_blocked(tmp_path):
    obs = make_observation()
    gw = obs["gateway"]
    gw["desired_replicas_after"] = 2
    gw["ready_replicas_after"] = 2
    gw["replicas"] = _replicas(2)
    path = _write_obs(tmp_path, obs)
    result = _eval(obs)
    assert result["measured_status"] == "blocked"
    assert "no-scale-up-event-recorded" in result["reasons"]
    assert (
        checker.main(
            ["--deploy-dir", str(REAL_DIR), "--observation", str(path),
             "--expected-commit", FAKE_COMMIT, "--require-measured"]
        )
        == 2
    )


def test_missing_or_mismatched_expected_commit_is_blocked(tmp_path):
    obs = make_observation()
    path = _write_obs(tmp_path, obs)
    base = ["--deploy-dir", str(REAL_DIR), "--observation", str(path), "--require-measured"]

    assert checker.main(base) == 2  # missing expected commit

    assert checker.main(base + ["--expected-commit", "1" * 12]) == 2  # malformed

    result = _eval(obs, expected="2" * 40)
    assert result["measured_status"] == "blocked"
    assert any(r.startswith("commit-mismatch:") for r in result["reasons"])

    missing = tmp_path / "does-not-exist.json"
    assert (
        checker.main(
            ["--deploy-dir", str(REAL_DIR), "--observation", str(missing),
             "--expected-commit", FAKE_COMMIT, "--require-measured"]
        )
        == 2
    )

    # Empty observation path is rejected, never guessed.
    assert (
        checker.main(
            ["--deploy-dir", str(REAL_DIR), "--observation", "",
             "--expected-commit", FAKE_COMMIT, "--require-measured"]
        )
        == 2
    )


def test_authorized_observation_with_scale_up_passes_measured(tmp_path, capsys):
    obs = make_observation()
    path = _write_obs(tmp_path, obs)
    code = checker.main(
        ["--deploy-dir", str(REAL_DIR), "--observation", str(path),
         "--expected-commit", FAKE_COMMIT, "--require-measured"]
    )
    assert code == 0
    out = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert out["measured_status"] == "passed"
    assert out["config_status"] == "passed"


def test_observation_ready_replica_not_applied_fails():
    obs = make_observation()
    obs["gateway"]["replicas"][0]["policy_status"] = "pending"
    result = _eval(obs)
    assert result["measured_status"] == "failed"
    assert any(r.startswith("replica-not-applied:") for r in result["reasons"])


def test_observation_request_counts_must_add_up_and_have_no_failures():
    obs = make_observation()
    obs["gateway"]["requests"].update({"total": 3, "succeeded": 2, "failed": 0})
    result = _eval(obs)
    assert result["measured_status"] == "failed"
    assert any(r.startswith("request-counts:") for r in result["reasons"])

    obs = make_observation()
    obs["gateway"]["requests"].update({"total": 3, "succeeded": 2, "failed": 1})
    result = _eval(obs)
    assert result["measured_status"] == "failed"
    assert any(r.startswith("request-counts:") for r in result["reasons"])


def test_malformed_observation_shape_is_blocked():
    variants = []

    obs = make_observation()
    obs["source"] = "manual-fill"
    variants.append(obs)

    obs = make_observation()
    obs["commit"] = "1" * 12
    variants.append(obs)

    obs = make_observation()
    obs["gateway"]["replicas"][1]["replica_ref"] = obs["gateway"]["replicas"][0]["replica_ref"]
    variants.append(obs)

    obs = make_observation()
    obs["scaling_event"]["trigger"] = "manual-scale"
    variants.append(obs)

    obs = make_observation()
    del obs["provenance"]
    variants.append(obs)

    obs = make_observation()
    obs["gateway"]["requests"]["window_ref"] = "other-window"
    variants.append(obs)

    for variant in variants:
        result = _eval(variant)
        assert result["measured_status"] == "blocked", result
        assert any(
            r.startswith("observation-shape:") or r == "manual-scale-not-autoscaling"
            for r in result["reasons"]
        ), result["reasons"]


def test_non_string_policy_status_and_null_digest_are_blocked():
    # FR-3: non-string policy_status (array/object) must be blocked naming
    # the field, never raise TypeError on set membership.
    for bad_status in ([], {}, ["applied"]):
        obs = make_observation()
        obs["gateway"]["replicas"][0]["policy_status"] = bad_status
        result = checker.measured_reasons(obs, 2, 10, obs["commit"])
        assert result[0] == "blocked", result
        assert "observation-shape:gateway.replicas.policy_status" in result[1]

    # Section 4: image_digest may be omitted, but explicit null is a
    # format error, not absence.
    obs = make_observation()
    obs["gateway"]["replicas"][0]["image_digest"] = None
    result = checker.measured_reasons(obs, 2, 10, obs["commit"])
    assert result[0] == "blocked", result
    assert "observation-shape:gateway.replicas.image_digest" in result[1]


def test_cli_abnormal_shape_returns_2_single_line_json(tmp_path, capsys):
    obs = make_observation()
    obs["gateway"]["replicas"][0]["policy_status"] = []
    path = _write_obs(tmp_path, obs)
    code = checker.main(
        ["--deploy-dir", str(REAL_DIR), "--observation", str(path),
         "--expected-commit", FAKE_COMMIT, "--require-measured"]
    )
    assert code == 2
    out = capsys.readouterr().out
    assert out.strip().count("\n") == 0
    payload = json.loads(out.strip())
    assert payload["measured_status"] == "blocked"
    assert "observation-shape:gateway.replicas.policy_status" in payload["reasons"]


def test_desired_outside_real_hpa_range_fails():
    obs = make_observation()
    gw = obs["gateway"]
    gw["desired_replicas_after"] = 11
    gw["ready_replicas_after"] = 11
    gw["replicas"] = _replicas(11)
    result = _eval(obs)
    assert result["measured_status"] == "failed"
    assert "desired-out-of-hpa-range:after=11" in result["reasons"]

    obs = make_observation()
    gw = obs["gateway"]
    gw["desired_replicas_before"] = 1
    gw["ready_replicas_before"] = 1
    result = _eval(obs)
    assert result["measured_status"] == "failed"
    assert "desired-out-of-hpa-range:before=1" in result["reasons"]


def test_ready_counts_must_be_reconciled_and_increase():
    obs = make_observation()
    obs["gateway"]["ready_replicas_before"] = 1
    result = _eval(obs)
    assert result["measured_status"] == "failed"
    assert "ready-before-mismatch" in result["reasons"]

    obs = make_observation()
    gw = obs["gateway"]
    gw["ready_replicas_after"] = 2
    gw["replicas"] = _replicas(2)
    result = _eval(obs)
    assert result["measured_status"] == "failed"
    assert "ready-not-increased" in result["reasons"]

    obs = make_observation()
    gw = obs["gateway"]
    gw["desired_replicas_before"] = 3
    gw["ready_replicas_before"] = 3
    result = _eval(obs)
    assert result["measured_status"] == "blocked"
    assert "no-scale-up-event-recorded" in result["reasons"]


def test_execution_nodes_never_count_as_gateway_replicas():
    first = _eval(make_observation())
    assert first["measured_status"] == "passed"
    assert first["execution_nodes_status"] == "not-assessed-by-ed-125"

    obs = make_observation()
    obs["execution_nodes"] = {
        "gateway_replicas_substitute": False,
        "agent_runtime_replica_refs": ["exec-1", "exec-2"],
    }
    obs["gateway"]["ready_replicas_after"] = 5
    second = _eval(obs)
    assert second["measured_status"] == "failed"
    assert "ready-count-mismatch" in second["reasons"]
    assert second["execution_nodes_status"] == "not-assessed-by-ed-125"

    obs = make_observation()
    obs["execution_nodes"]["gateway_replicas_substitute"] = True
    third = _eval(obs)
    assert third["measured_status"] == "failed"
    assert "gateway-substitutes-execution-nodes" in third["reasons"]


def test_checker_source_has_no_network_or_cluster_calls():
    source = CHECKER_PATH.read_text(encoding="utf-8")
    for token in ("subprocess", "socket", "urllib", "requests.", "kubectl", "docker", "os.system", "Popen"):
        assert token not in source, token


def test_missing_yaml_is_blocked_not_passed(monkeypatch, capsys):
    monkeypatch.setitem(sys.modules, "yaml", None)
    try:
        fresh = _load_checker_module()
        code = fresh.main(["--deploy-dir", str(REAL_DIR)])
        assert code == 2
        assert "blocked" in capsys.readouterr().out
    finally:
        monkeypatch.undo()
        _load_checker_module()


def test_values_example_matches_gateway_manifests():
    result = checker.evaluate(checker.load_gateway_manifests(REAL_DIR), None)
    assert result["config_status"] == "passed", result["reasons"]

    tampered = copy.deepcopy(checker.load_gateway_manifests(REAL_DIR))
    tampered["values.example.yaml"]["replicaCount"] = 99
    result = checker.evaluate(tampered, None)
    assert result["config_status"] == "failed"
    assert "values-drift:replicaCount" in result["reasons"]


def test_checker_is_deterministic_and_read_only():
    before = {name: (REAL_DIR / name).read_bytes() for name in MANIFEST_NAMES}
    obs = make_observation()
    first = _eval(obs)
    second = _eval(obs)
    assert first == second
    after = {name: (REAL_DIR / name).read_bytes() for name in MANIFEST_NAMES}
    assert before == after

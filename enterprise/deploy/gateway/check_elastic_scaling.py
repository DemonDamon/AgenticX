#!/usr/bin/env python3.12
"""ED-125 offline checker for gateway elastic scaling.

Reads only local manifest files and, when supplied, one authorized
desensitized observation record. It never contacts a cluster or any
network service, and it never runs external commands: the expected
full commit SHA arrives via the --expected-commit argument from the
caller shell. Configuration being present is reported separately
(config_status) from measured scaling evidence (measured_status);
a missing or mismatched record is always blocked, never a pass.
Exit codes: 0 pass, 1 failed assertion, 2 blocked evidence.
"""

import argparse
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

GATEWAY_DEPLOYMENT = "agenticx-gateway"
COMMIT_RE = re.compile(r"^[0-9a-f]{40}$")
DIGEST_RE = re.compile(r"^sha256:[0-9a-f]{64}$")
POLICY_STATUSES = {"applied", "pending", "offline"}
MANIFEST_NAMES = ("deployment.yaml", "hpa.yaml", "service.yaml", "values.example.yaml")
EXPECTED_LABELS = {"app.kubernetes.io/name": "agenticx-gateway"}


class ConfigError(Exception):
    pass


def load_gateway_manifests(deploy_dir):
    if yaml is None:
        raise ConfigError("pyyaml-missing")
    docs = {}
    for name in MANIFEST_NAMES:
        path = Path(deploy_dir) / name
        try:
            text = path.read_text(encoding="utf-8")
        except OSError as exc:
            raise ConfigError(f"manifest-missing:{name}") from exc
        try:
            doc = yaml.safe_load(text)
        except Exception as exc:  # yaml.YAMLError and friends
            raise ConfigError(f"manifest-invalid:{name}") from exc
        if not isinstance(doc, dict):
            raise ConfigError(f"manifest-invalid:{name}")
        docs[name] = doc
    return docs


def _is_int(value):
    return isinstance(value, int) and not isinstance(value, bool)


def _dig(obj, *keys):
    cur = obj
    for key in keys:
        if not isinstance(cur, dict):
            return None
        cur = cur.get(key)
    return cur


def config_reasons(manifests):
    dep = manifests["deployment.yaml"]
    hpa = manifests["hpa.yaml"]
    svc = manifests["service.yaml"]
    vals = manifests["values.example.yaml"]
    reasons = []

    target = _dig(hpa, "spec", "scaleTargetRef") or {}
    expected_target = {"apiVersion": "apps/v1", "kind": "Deployment", "name": GATEWAY_DEPLOYMENT}
    if target != expected_target:
        reasons.append(f"scale-target-mismatch:{target.get('name') if isinstance(target, dict) else 'missing'}")
    for doc in (dep, svc):
        name = _dig(doc, "metadata", "name")
        if name != GATEWAY_DEPLOYMENT:
            reasons.append(f"scale-target-mismatch:{name}")

    if _dig(dep, "spec", "selector", "matchLabels") != EXPECTED_LABELS:
        reasons.append("label-mismatch:deployment-selector")
    if _dig(svc, "spec", "selector") != EXPECTED_LABELS:
        reasons.append("label-mismatch:service-selector")
    template_labels = _dig(dep, "spec", "template", "metadata", "labels") or {}
    if not all(template_labels.get(k) == v for k, v in EXPECTED_LABELS.items()):
        reasons.append("label-mismatch:template-labels")

    hpa_min = _dig(hpa, "spec", "minReplicas")
    hpa_max = _dig(hpa, "spec", "maxReplicas")
    desired = _dig(dep, "spec", "replicas")
    if (
        not _is_int(hpa_min)
        or not _is_int(hpa_max)
        or not _is_int(desired)
        or hpa_min < 1
        or hpa_min > hpa_max
        or not (hpa_min <= desired <= hpa_max)
    ):
        reasons.append("hpa-range-inverted")

    metrics = _dig(hpa, "spec", "metrics") or []
    metric = metrics[0] if isinstance(metrics, list) and len(metrics) == 1 else {}
    cpu_target = _dig(metric, "resource", "target", "averageUtilization")
    if (
        not isinstance(metric, dict)
        or metric.get("type") != "Resource"
        or _dig(metric, "resource", "name") != "cpu"
        or _dig(metric, "resource", "target", "type") != "Utilization"
        or not _is_int(cpu_target)
        or cpu_target <= 0
    ):
        reasons.append("hpa-metric-mismatch")

    container = {}
    containers = _dig(dep, "spec", "template", "spec", "containers") or []
    if isinstance(containers, list) and containers and isinstance(containers[0], dict):
        container = containers[0]
    if not _dig(container, "resources", "requests", "cpu"):
        reasons.append("missing-resource-requests-cpu")

    if vals.get("replicaCount") != desired:
        reasons.append("values-drift:replicaCount")
    vals_hpa = vals.get("hpa") if isinstance(vals.get("hpa"), dict) else {}
    if vals_hpa.get("minReplicas") != hpa_min:
        reasons.append("values-drift:hpa.minReplicas")
    if vals_hpa.get("maxReplicas") != hpa_max:
        reasons.append("values-drift:hpa.maxReplicas")
    if vals_hpa.get("targetCPUUtilizationPercentage") != cpu_target:
        reasons.append("values-drift:hpa.targetCPUUtilizationPercentage")

    return reasons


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


def _nonempty_str(value):
    return isinstance(value, str) and bool(value.strip())


def measured_reasons(obs, hpa_min, hpa_max, expected_commit):
    if not _nonempty_str(expected_commit) or not COMMIT_RE.match(expected_commit):
        return "blocked", ["expected-commit-missing-or-malformed"]
    if not isinstance(obs, dict):
        return "blocked", ["observation-shape:observation"]

    shape = []

    if obs.get("source") != "authorized-export":
        shape.append("observation-shape:source")
    if not _nonempty_str(obs.get("record_ref")):
        shape.append("observation-shape:record_ref")
    captured_at = _parse_ts(obs.get("captured_at"))
    if captured_at is None:
        shape.append("observation-shape:captured_at")
    commit = obs.get("commit")
    if not isinstance(commit, str) or not COMMIT_RE.match(commit):
        shape.append("observation-shape:commit")
    elif commit != expected_commit:
        return "blocked", [f"commit-mismatch:observation={commit}"]

    provenance = obs.get("provenance")
    if not isinstance(provenance, dict):
        shape.append("observation-shape:provenance")
    else:
        for field in ("exporter_ref", "register_ref"):
            if not _nonempty_str(provenance.get(field)):
                shape.append(f"observation-shape:provenance.{field}")

    event = obs.get("scaling_event")
    started_at = observed_at = None
    if not isinstance(event, dict):
        shape.append("observation-shape:scaling_event")
        event = {}
    else:
        for field in ("event_ref", "load_ref"):
            if not _nonempty_str(event.get(field)):
                shape.append(f"observation-shape:scaling_event.{field}")
        started_at = _parse_ts(event.get("started_at"))
        observed_at = _parse_ts(event.get("observed_at"))
        if started_at is None:
            shape.append("observation-shape:scaling_event.started_at")
        if observed_at is None:
            shape.append("observation-shape:scaling_event.observed_at")
    if started_at is not None and observed_at is not None and observed_at < started_at:
        shape.append("observation-shape:scaling_event.observed_at")
    if (
        captured_at is not None
        and started_at is not None
        and observed_at is not None
        and not (started_at <= captured_at <= observed_at)
        and "observation-shape:scaling_event.captured_at" not in shape
    ):
        shape.append("observation-shape:scaling_event.captured_at")

    manual = event.get("trigger") != "autoscaling-hpa"

    gateway = obs.get("gateway")
    if not isinstance(gateway, dict):
        shape.append("observation-shape:gateway")
        gateway = {}
    if gateway.get("deployment") != GATEWAY_DEPLOYMENT:
        shape.append("observation-shape:gateway.deployment")

    count_fields = (
        "desired_replicas_before",
        "ready_replicas_before",
        "desired_replicas_after",
        "ready_replicas_after",
    )
    for field in count_fields:
        value = gateway.get(field)
        if not _is_int(value) or value < 0:
            shape.append(f"observation-shape:gateway.{field}")

    replicas = gateway.get("replicas")
    if not isinstance(replicas, list):
        shape.append("observation-shape:gateway.replicas")
        replicas = []
    seen_refs = set()
    for replica in replicas:
        if not isinstance(replica, dict):
            shape.append("observation-shape:gateway.replicas")
            continue
        ref = replica.get("replica_ref")
        if not _nonempty_str(ref) or ref in seen_refs:
            shape.append("observation-shape:gateway.replicas.replica_ref")
        else:
            seen_refs.add(ref)
        if not isinstance(replica.get("ready"), bool):
            shape.append("observation-shape:gateway.replicas.ready")
        policy_status = replica.get("policy_status")
        if not isinstance(policy_status, str) or policy_status not in POLICY_STATUSES:
            shape.append("observation-shape:gateway.replicas.policy_status")
        if "image_digest" in replica:
            digest = replica["image_digest"]
            if not isinstance(digest, str) or not DIGEST_RE.match(digest):
                shape.append("observation-shape:gateway.replicas.image_digest")

    req_counts = gateway.get("requests")
    if not isinstance(req_counts, dict):
        shape.append("observation-shape:gateway.requests")
        req_counts = {}
    if not _nonempty_str(req_counts.get("window_ref")) or req_counts.get("window_ref") != event.get("load_ref"):
        shape.append("observation-shape:req-window_ref")
    for field in ("total", "succeeded", "failed"):
        value = req_counts.get(field)
        if not _is_int(value) or value < 0:
            shape.append(f"observation-shape:gateway.req-counts.{field}")

    exec_nodes = obs.get("execution_nodes")
    if exec_nodes is not None:
        if not isinstance(exec_nodes, dict):
            shape.append("observation-shape:execution_nodes")
        else:
            refs = exec_nodes.get("agent_runtime_replica_refs")
            if not isinstance(refs, list) or not all(isinstance(r, str) for r in refs):
                shape.append("observation-shape:execution_nodes.agent_runtime_replica_refs")

    if shape or manual:
        reasons = list(shape)
        if manual:
            reasons.append("manual-scale-not-autoscaling")
        return "blocked", reasons

    failed = []
    desired_before = gateway["desired_replicas_before"]
    desired_after = gateway["desired_replicas_after"]
    ready_before = gateway["ready_replicas_before"]
    ready_after = gateway["ready_replicas_after"]

    if not (hpa_min <= desired_before <= hpa_max):
        failed.append(f"desired-out-of-hpa-range:before={desired_before}")
    if not (hpa_min <= desired_after <= hpa_max):
        failed.append(f"desired-out-of-hpa-range:after={desired_after}")
    if ready_before != desired_before:
        failed.append("ready-before-mismatch")
    ready_count = sum(1 for r in replicas if r["ready"])
    if ready_after != ready_count:
        failed.append("ready-count-mismatch")
    if ready_after != desired_after:
        failed.append("ready-after-not-equal-desired")
    if desired_after > desired_before and ready_after <= ready_before:
        failed.append("ready-not-increased")
    for replica in replicas:
        if replica["ready"] and replica["policy_status"] != "applied":
            failed.append(
                f"replica-not-applied:{replica['replica_ref']}:{replica['policy_status']}"
            )
    digests = {r["image_digest"] for r in replicas if r.get("image_digest") is not None}
    if len(digests) > 1:
        failed.append("image-digest-mismatch")
    total = req_counts["total"]
    succeeded = req_counts["succeeded"]
    failed_count = req_counts["failed"]
    if total == 0 or total != succeeded + failed_count or failed_count != 0:
        failed.append(f"request-counts:{total}/{succeeded}/{failed_count}")
    if isinstance(exec_nodes, dict) and exec_nodes.get("gateway_replicas_substitute") is not False:
        failed.append("gateway-substitutes-execution-nodes")

    if failed:
        return "failed", failed

    if desired_after > desired_before and ready_after > ready_before:
        return "passed", []
    return "blocked", ["no-scale-up-event-recorded"]


def evaluate(manifests, observation, expected_commit=None):
    cfg_reasons = config_reasons(manifests)
    config_status = "failed" if cfg_reasons else "passed"
    if observation is None:
        measured_status, measured = "blocked", ["no-authorized-observation-supplied"]
    else:
        hpa_min = _dig(manifests["hpa.yaml"], "spec", "minReplicas")
        hpa_max = _dig(manifests["hpa.yaml"], "spec", "maxReplicas")
        if not _is_int(hpa_min) or not _is_int(hpa_max):
            measured_status, measured = "blocked", ["hpa-range-unavailable"]
        else:
            measured_status, measured = measured_reasons(
                observation, hpa_min, hpa_max, expected_commit
            )
    return {
        "config_status": config_status,
        "measured_status": measured_status,
        "execution_nodes_status": "not-assessed-by-ed-125",
        "reasons": cfg_reasons + measured,
    }


def _print_result(result):
    print(json.dumps(result, sort_keys=True))


def main(argv=None):
    parser = argparse.ArgumentParser(description="ED-125 offline gateway scaling checker")
    parser.add_argument("--deploy-dir", default=str(Path(__file__).resolve().parent))
    parser.add_argument("--observation", default=None)
    parser.add_argument("--expected-commit", default=None)
    parser.add_argument("--require-measured", action="store_true")
    args = parser.parse_args(argv)

    try:
        manifests = load_gateway_manifests(args.deploy_dir)
    except ConfigError as exc:
        _print_result(
            {
                "config_status": "blocked",
                "measured_status": "blocked",
                "execution_nodes_status": "not-assessed-by-ed-125",
                "reasons": [str(exc)],
            }
        )
        return EXIT_BLOCKED

    cfg_reasons = config_reasons(manifests)
    config_status = "failed" if cfg_reasons else "passed"

    observation = None
    if args.require_measured:
        problems = []
        if not _nonempty_str(args.expected_commit) or not COMMIT_RE.match(args.expected_commit):
            problems.append("expected-commit-missing-or-malformed")
        if not args.observation:
            problems.append("no-authorized-observation-supplied")
        else:
            path = Path(args.observation)
            if not path.is_file():
                problems.append("observation-file-missing")
            else:
                try:
                    observation = json.loads(path.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    problems.append("observation-file-invalid-json")
        if problems:
            _print_result(
                {
                    "config_status": config_status,
                    "measured_status": "blocked",
                    "execution_nodes_status": "not-assessed-by-ed-125",
                    "reasons": cfg_reasons + problems,
                }
            )
            return EXIT_FAILED if config_status == "failed" else EXIT_BLOCKED
    elif args.observation:
        path = Path(args.observation)
        if not path.is_file():
            _print_result(
                {
                    "config_status": config_status,
                    "measured_status": "blocked",
                    "execution_nodes_status": "not-assessed-by-ed-125",
                    "reasons": cfg_reasons + ["observation-file-missing"],
                }
            )
            return EXIT_BLOCKED
        try:
            observation = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            _print_result(
                {
                    "config_status": config_status,
                    "measured_status": "blocked",
                    "execution_nodes_status": "not-assessed-by-ed-125",
                    "reasons": cfg_reasons + ["observation-file-invalid-json"],
                }
            )
            return EXIT_BLOCKED

    result = evaluate(manifests, observation, args.expected_commit)
    _print_result(result)
    if result["config_status"] == "failed":
        return EXIT_FAILED
    if args.require_measured and result["measured_status"] != "passed":
        return EXIT_FAILED if result["measured_status"] == "failed" else EXIT_BLOCKED
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())

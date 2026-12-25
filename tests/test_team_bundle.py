#!/usr/bin/env python3
"""Unit tests for team bundles: secret filters, export whitelist, import and rollback.

Author: Damon Li
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List

import pytest

from agenticx.avatar.registry import AvatarRegistry
from agenticx.flow.store import FlowStore
from agenticx.team.audit import AuditWriteError
from agenticx.team.bundle import (
    BundleImportError,
    export_team_bundle,
    import_team_bundle,
    is_secret_name,
    scrub_text,
)
from agenticx.team.registry import (
    TeamNotFoundError,
    TeamPermissionDeniedError,
    TeamRegistry,
    TeamValidationError,
)


# ---- 构造数据（与 tests/test_team_share_api.py 一致） ----


def DEFINITION(agent_id: str) -> Dict[str, Any]:
    return {
        "version": "1.1.0",
        "nodes": [
            {"id": "draft", "type": "prompt", "config": {"instruction": "起草初稿"}},
            {
                "id": "write",
                "type": "role_step",
                "config": {"agent_id": agent_id, "instruction": "撰写正文"},
            },
        ],
        "edges": [{"source": "draft", "target": "write"}],
    }


def MEMBER(
    member_id: str, prompt: str = "你是评审", updated_by: str = "alice"
) -> Dict[str, Any]:
    return {
        "member_id": member_id,
        "role_key": "reviewer",
        "role_name": "评审",
        "mentor_user_id": "alice",
        "co_mentors": [],
        "card_history": [
            {
                "version": 1,
                "card": {"prompt": prompt, "tools": [], "skills": [], "brains": []},
                "updated_by": updated_by,
                "updated_at": "2026-12-18T00:00:00+00:00",
            }
        ],
    }


def FLOW(
    flow_id: str, agent_id: str, name: str = "写作"
) -> Dict[str, Any]:
    return {
        "flow_id": flow_id,
        "name": name,
        "description": "",
        "definition": DEFINITION(agent_id),
    }


def DOCUMENT(
    name: str, members: List[Dict[str, Any]], flows: List[Dict[str, Any]]
) -> Dict[str, Any]:
    return {
        "format": "agx-team-bundle",
        "format_version": 1,
        "exported_at": "2026-12-18T00:00:00+00:00",
        "team": {
            "name": name,
            "description": "",
            "norms": "",
            "cloud_env": {},
            "assistant": {},
        },
        "members": members,
        "flows": flows,
    }


def audit_lines(teams_root: Path, team_id: str) -> List[Dict[str, Any]]:
    path = teams_root / team_id / "audit.jsonl"
    if not path.exists():
        return []
    return [
        json.loads(line)
        for line in path.read_text(encoding="utf-8").splitlines()
        if line
    ]


def _avatar_dirs(avatars: AvatarRegistry) -> List[str]:
    return sorted(p.name for p in avatars.root.iterdir() if p.is_dir())


def _flaky_create_member(original, calls: dict):
    def flaky(self, *args, **kwargs):
        calls["n"] += 1
        if calls["n"] == 2:
            raise OSError("disk full")
        return original(self, *args, **kwargs)

    return flaky


# ---- 名称规则与文本规则 ----


def test_is_secret_name_port_of_desktop_rule() -> None:
    for name in (
        ".env",
        ".env.local",
        "id_rsa_pub",
        "server.key",
        "cert.pem",
        "credentials.json",
        "CLIENT_SECRET",
        "my_credential",
    ):
        assert is_secret_name(name) is True, name
    for name in (
        "environ.yaml",
        "keybindings.json",
        "README.md",
        "penguin.pem.txt",
        "monkey.ts",
    ):
        assert is_secret_name(name) is False, name


def test_scrub_text_replaces_assignments_and_shapes() -> None:
    fake_key = "sk-" + "a" * 24
    fake_aws = "AKIA" + "A" * 16
    fake_bearer = "Bearer " + "b" * 20
    block = (
        "-----"
        + "BEGIN PRIVATE KEY-----"
        + "\n"
        + "x" * 8
        + "\n"
        + "-----"
        + "END PRIVATE KEY-----"
    )

    assert scrub_text("client_secret=abc123") == ("client_secret=[REDACTED]", True)
    assert scrub_text("aws_secret_access_key: abc") == (
        "aws_secret_access_key:[REDACTED]",
        True,
    )
    assert scrub_text("region=cn") == ("region=cn", False)
    assert scrub_text(f"key {fake_key}") == ("key [REDACTED:api-key]", True)
    assert scrub_text(f"token {fake_bearer}") == (
        "token Bearer [REDACTED:token]",
        True,
    )
    assert scrub_text(f"id {fake_aws}") == ("id [REDACTED:aws-key]", True)
    assert scrub_text(block) == ("[REDACTED:private-key]", True)


# ---- 导出 ----


def test_export_includes_flows_and_members(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    team = registry.create_team("导出队", actor="alice")
    member = registry.create_member(
        team.id,
        member_kind="agent",
        avatar_id="av-1",
        role_key="reviewer",
        role_name="评审",
        card={"prompt": "你是评审"},
        actor="alice",
    )
    flow = FlowStore(registry).create_flow(
        team.id, name="写作", definition=DEFINITION(member.member_id), actor="alice"
    )

    document = export_team_bundle(registry, team.id, actor="alice")

    assert set(document) == {
        "format",
        "format_version",
        "exported_at",
        "team",
        "members",
        "flows",
        "redacted",
    }
    assert document["format"] == "agx-team-bundle"
    assert document["format_version"] == 1
    assert document["flows"] == [
        {
            "flow_id": flow.flow_id,
            "name": "写作",
            "description": "",
            "definition": flow.definition,
        }
    ]
    expected_member = MEMBER(member.member_id, prompt="你是评审")
    expected_member["card_history"][0]["updated_at"] = member.card_history[0][
        "updated_at"
    ]
    assert document["members"] == [expected_member]
    assert document["team"]["name"] == "导出队"
    assert set(document["team"]) == {
        "name",
        "description",
        "norms",
        "cloud_env",
        "assistant",
    }
    assert document["redacted"] == []

    with pytest.raises(TeamPermissionDeniedError) as denied:
        export_team_bundle(registry, team.id, actor="bob")
    assert denied.value.code == "mentor_permission_denied"
    with pytest.raises(TeamNotFoundError):
        export_team_bundle(registry, "missing", actor="alice")


# ---- 导入 ----


def test_import_remaps_ids_and_references(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    avatars = AvatarRegistry(root=tmp_path / "avatars")
    source = registry.create_team("搬运队", actor="alice")
    member = registry.create_member(
        source.id,
        member_kind="agent",
        avatar_id="av-1",
        role_key="reviewer",
        role_name="评审",
        card={"prompt": "v1"},
        actor="alice",
    )
    registry.update_member(
        source.id, member.member_id, {"card": {"prompt": "v2"}}, actor="alice"
    )
    source_flow = FlowStore(registry).create_flow(
        source.id, name="写作", definition=DEFINITION(member.member_id), actor="alice"
    )
    registry.update_assistant(
        source.id,
        {
            "model": "m1",
            "capability_registry": [],
            "entry_bindings": [{"entry": "desktop", "target": "stale"}],
        },
        actor="alice",
    )
    document = export_team_bundle(registry, source.id, actor="alice")
    # 团队名在同一个 registry 内必须唯一（D10），同名导入必然 409；导出完成后给源团队改名，
    # 能力包里的名字保持不变。
    registry.update_team(source.id, {"name": "搬运队（源）"}, actor="alice")

    result = import_team_bundle(
        registry, document, actor="carol", avatar_registry=avatars
    )

    assert set(result) == {"team", "members"}
    new_id = result["team"]["id"]
    assert new_id != source.id
    assert result["team"]["created_by"] == "carol"
    assert result["team"]["scope"] == "local"
    assert result["team"]["name"] == "搬运队"
    assert len(result["members"]) == 1
    imported = result["members"][0]
    assert imported["member_id"] != member.member_id
    assert imported["avatar_id"]
    config = avatars.get_avatar(imported["avatar_id"])
    assert config is not None
    assert config.system_prompt == "v2"
    assert config.created_by == f"team_bundle_import:{new_id}"
    assert config.name == "搬运队 · 评审"
    assert imported["card_version"] == 2
    assert [h["version"] for h in imported["card_history"]] == [1, 2]
    assert imported["card_history"][0]["updated_by"] == "alice"
    assert imported["card_history"][0]["card"]["prompt"] == "v1"
    assert imported["card"]["prompt"] == "v2"
    flows = FlowStore(registry).list_flows(new_id)
    assert [f.flow_id for f in flows] != [source_flow.flow_id]
    assert len(flows) == 1
    assert flows[0].definition["nodes"][1]["config"]["agent_id"] == imported["member_id"]
    assert registry.get_team(new_id).assistant["entry_bindings"] == [
        {"entry": "desktop", "target": new_id}
    ]
    assert len(registry.list_members(source.id)) == 1
    assert registry.list_members(source.id)[0].member_id == member.member_id

    audit = audit_lines(tmp_path / "teams", new_id)
    assert len(audit) == 1
    assert list(audit[0]) == ["event", "actor", "at", "detail"]
    assert audit[0]["event"] == "bundle_imported"
    assert audit[0]["actor"] == "carol"
    assert isinstance(audit[0]["at"], str)
    assert audit[0]["at"]
    assert audit[0]["detail"] == {"team_id": new_id, "members": 1, "flows": 1}


def test_import_invalid_flow_definition_rolls_back(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    avatars = AvatarRegistry(root=tmp_path / "avatars")
    document = DOCUMENT(
        "坏流程队",
        [MEMBER("m1")],
        [
            {
                **FLOW("f1", "m1"),
                "definition": {"version": "1.1.0", "nodes": [], "edges": []},
            }
        ],
    )

    with pytest.raises(TeamValidationError) as excinfo:
        import_team_bundle(registry, document, actor="carol", avatar_registry=avatars)

    assert str(excinfo.value).startswith("flows[0]: ")
    assert "工作流节点数量须为 1 至 20 个，实际 0 个" in str(excinfo.value)
    assert registry.list_teams() == []
    assert _avatar_dirs(avatars) == []
    assert list((tmp_path / "teams").rglob("audit.jsonl")) == []


def test_import_rolls_back_everything_on_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    avatars = AvatarRegistry(root=tmp_path / "avatars")
    document = DOCUMENT("回滚队", [MEMBER("m1"), MEMBER("m2")], [FLOW("f1", "m1")])
    source = registry.create_team("源队", actor="alice")

    original = TeamRegistry.create_member
    calls = {"n": 0}
    with monkeypatch.context() as mp:
        mp.setattr(TeamRegistry, "create_member", _flaky_create_member(original, calls))
        with pytest.raises(BundleImportError) as excinfo:
            import_team_bundle(
                registry, document, actor="carol", avatar_registry=avatars
            )

    assert excinfo.value.code == "bundle_import_failed"
    assert [p.name for p in registry.root.iterdir()] == [source.id]
    assert _avatar_dirs(avatars) == []

    result = import_team_bundle(
        registry, document, actor="carol", avatar_registry=avatars
    )
    assert set(result) == {"team", "members"}
    assert len(result["members"]) == 2
    assert len(_avatar_dirs(avatars)) == 2


def test_import_audit_failure_rolls_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    avatars = AvatarRegistry(root=tmp_path / "avatars")

    def failing_append_audit(*args, **kwargs):
        raise AuditWriteError("audit_write_failed")

    monkeypatch.setattr("agenticx.team.bundle.append_audit", failing_append_audit)

    with pytest.raises(BundleImportError):
        import_team_bundle(
            registry,
            DOCUMENT("审计队", [MEMBER("m1")], []),
            actor="carol",
            avatar_registry=avatars,
        )

    assert registry.list_teams() == []
    assert _avatar_dirs(avatars) == []


# ---- 评审修复：凭据过滤、赋值里的引号与比较符、重复的入口绑定 ----


CREDENTIAL_KEY_CASES = (
    ("PASSWORD", "K-PASSWORD"),
    ("db_passwd", "K-PASSWD"),
    ("my_secret", "K-SECRET"),
    ("ACCESS_TOKEN", "K-TOKEN"),
    ("api_key", "K-API-KEY"),
    ("x_apikey", "K-APIKEY"),
    ("ACCESS_KEY", "K-ACCESS-KEY"),
    ("private_key", "K-PRIVATE-KEY"),
    ("DATABASE_URL", "K-DATABASE-URL"),
    ("connection_string", "K-CONNECTION-STRING"),
    ("Authorization", "K-AUTHORIZATION"),
)


def test_is_secret_name_matches_credential_keywords() -> None:
    for keyword in (
        "password",
        "passwd",
        "secret",
        "token",
        "api_key",
        "apikey",
        "access_key",
        "private_key",
        "database_url",
        "connection_string",
        "authorization",
    ):
        assert is_secret_name(keyword) is True, keyword
        assert is_secret_name("Svc_" + keyword.upper() + "_V2") is True, keyword
    for name in ("region", "client_id", "endpoint", "timeout_seconds"):
        assert is_secret_name(name) is False, name


def test_export_drops_credentials_stored_under_credential_keys(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    cloud_env: Dict[str, Any] = {key: value for key, value in CREDENTIAL_KEY_CASES}
    cloud_env["region"] = "cn"
    cloud_env["nested"] = {"api_key": "K-NESTED", "endpoint": "https://example.invalid"}
    team = registry.create_team("凭据键队", actor="alice", cloud_env=cloud_env)

    document = export_team_bundle(registry, team.id, actor="alice")

    assert document["team"]["cloud_env"] == {
        "region": "cn",
        "nested": {"endpoint": "https://example.invalid"},
    }
    exported = json.dumps(document, ensure_ascii=False)
    for key, value in CREDENTIAL_KEY_CASES:
        assert value not in exported, key
        assert f"team.cloud_env.{key}" in document["redacted"], key
    assert "K-NESTED" not in exported
    assert "team.cloud_env.nested.api_key" in document["redacted"]


def _fake_credential_shapes() -> Dict[str, str]:
    # 假凭据一律拼接，不写成字面量。
    return {
        "conn": "postgres://app:" + "pw" * 6 + "@db.internal:5432/app",
        "jwt": ".".join("eyJ" + part for part in ("a" * 20, "b" * 20, "c" * 20)),
        "pat": "github_pat_" + "A" * 22 + "_" + "B" * 59,
        "google": "AIza" + "C" * 35,
        "basic": "Basic " + "Zm9vOmJhcg" * 2 + "==",
    }


def test_scrub_text_replaces_common_credential_shapes() -> None:
    shapes = _fake_credential_shapes()

    assert scrub_text(f"连到 {shapes['conn']} 再跑") == (
        "连到 [REDACTED:connection-string] 再跑",
        True,
    )
    assert scrub_text(f"身份 {shapes['jwt']}") == ("身份 [REDACTED:jwt]", True)
    assert scrub_text(f"令牌 {shapes['pat']}") == ("令牌 [REDACTED:github-token]", True)
    assert scrub_text(f"密钥 {shapes['google']}") == ("密钥 [REDACTED:google-api-key]", True)
    assert scrub_text(f"请求头 {shapes['basic']}") == (
        "请求头 Basic [REDACTED:token]",
        True,
    )
    # 中文与凭据之间没有空格时同样命中。
    assert scrub_text(f"连到{shapes['conn']}再跑") == (
        "连到[REDACTED:connection-string]再跑",
        True,
    )
    assert scrub_text(f"身份{shapes['jwt']}有效") == ("身份[REDACTED:jwt]有效", True)
    # 已知形态先于赋值行替换，否则 Authorization 的值只剩 Basic 一个词，令牌留在原文里。
    assert scrub_text(f"Authorization: Basic {'Zm9vOmJhcg' * 2 + '=='}") == (
        "Authorization:[REDACTED] [REDACTED:token]",
        True,
    )
    assert "Zm9vOmJhcg" not in scrub_text("token=" + "Zm9vOmJhcg" * 2 + "==")[0]


def test_export_replaces_credential_shapes_and_lists_fields(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    shapes = _fake_credential_shapes()
    team = registry.create_team(
        "凭据形态队", actor="alice", norms=f"数据库 {shapes['conn']}"
    )
    member = registry.create_member(
        team.id,
        member_kind="agent",
        avatar_id="av-1",
        role_key="reviewer",
        role_name="评审",
        card={"prompt": f"身份 {shapes['jwt']}"},
        actor="alice",
    )
    registry.update_assistant(
        team.id,
        {
            "model": "m1",
            "capability_registry": [
                {
                    "role_key": "reviewer",
                    "role_name": "评审",
                    "boundaries": [f"不得外传 {shapes['google']}"],
                }
            ],
        },
        actor="alice",
    )
    definition = DEFINITION(member.member_id)
    definition["nodes"][0]["config"]["instruction"] = f"请求头 {shapes['basic']}"
    FlowStore(registry).create_flow(
        team.id,
        name="写作",
        definition=definition,
        description=f"令牌 {shapes['pat']}",
        actor="alice",
    )

    document = export_team_bundle(registry, team.id, actor="alice")

    assert document["team"]["norms"] == "数据库 [REDACTED:connection-string]"
    assert document["team"]["assistant"]["capability_registry"][0]["boundaries"] == [
        "不得外传 [REDACTED:google-api-key]"
    ]
    assert document["members"][0]["card_history"][0]["card"]["prompt"] == (
        "身份 [REDACTED:jwt]"
    )
    assert document["flows"][0]["description"] == "令牌 [REDACTED:github-token]"
    assert document["flows"][0]["definition"]["nodes"][0]["config"]["instruction"] == (
        "请求头 Basic [REDACTED:token]"
    )
    assert document["redacted"] == [
        "team.norms",
        "team.assistant.capability_registry[0].boundaries[0]",
        "members[0].card_history[0].card.prompt",
        "flows[0].description",
        "flows[0].definition.nodes[0].config.instruction",
    ]
    exported = json.dumps(document, ensure_ascii=False)
    for label, secret in shapes.items():
        assert secret not in exported, label
        assert "pw" * 6 not in exported


def test_scrub_text_leaves_ordinary_text_unchanged() -> None:
    for text in (
        "每次调用后检查 token 用量，超限时先总结再继续",
        "输出里出现 password 一词时提醒用户",
        "模型 temperature=0.2，top_p: 0.9",
        "文档见 https://example.com/docs?t=token",
        "联系 alice@example.com，或访问 http://example.com:8080/health",
        "Basic 认证已关闭",
    ):
        assert scrub_text(text) == (text, False), text


def test_export_leaves_ordinary_text_unchanged(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    norms = "每次调用后检查 token 用量；回调地址 https://example.com/callback"
    team = registry.create_team(
        "普通文本队",
        actor="alice",
        description="输出里出现 password 一词时提醒用户",
        norms=norms,
        cloud_env={"region": "cn", "endpoint": "https://example.com:8080/v1"},
    )

    document = export_team_bundle(registry, team.id, actor="alice")

    assert document["team"] == {
        "name": "普通文本队",
        "description": "输出里出现 password 一词时提醒用户",
        "norms": norms,
        "cloud_env": {"region": "cn", "endpoint": "https://example.com:8080/v1"},
        "assistant": {"name": "团队助理"},
    }
    assert document["redacted"] == []


def test_scrub_text_keeps_quotes_and_skips_comparisons() -> None:
    assert scrub_text('last.output contains "client_secret=abc"') == (
        'last.output contains "client_secret=[REDACTED]"',
        True,
    )
    assert scrub_text('password="abc def"') == ('password="[REDACTED]"', True)
    assert scrub_text("client_secret='abc'") == ("client_secret='[REDACTED]'", True)
    assert scrub_text("client_secret=`abc`") == ("client_secret=`[REDACTED]`", True)
    assert scrub_text('aws_secret_access_key: "abc"') == (
        'aws_secret_access_key:"[REDACTED]"',
        True,
    )
    for text in (
        'key=="value"',
        'token=="value"',
        'client_secret.output == "value"',
        'check_token.output != "value"',
        "max_tokens >= 4096",
    ):
        assert scrub_text(text) == (text, False), text


# (流程名, 入口节点 id, predicate, 导出后的 predicate, 是否写进 redacted)
PREDICATE_CASES = (
    (
        "双引号里的赋值",
        "draft",
        'last.output contains "client_secret=PW-A"',
        'last.output contains "client_secret=[REDACTED]"',
        True,
    ),
    ("等号比较", "draft", 'last.output == "value"', 'last.output == "value"', False),
    (
        "单引号",
        "draft",
        "last.output contains \"client_secret='PW-B'\"",
        "last.output contains \"client_secret='[REDACTED]'\"",
        True,
    ),
    (
        "反引号",
        "draft",
        "last.output contains \"client_secret=`PW-C`\"",
        "last.output contains \"client_secret=`[REDACTED]`\"",
        True,
    ),
    (
        "secret 引用的比较",
        "client_secret",
        'client_secret.output == "value"',
        'client_secret.output == "value"',
        False,
    ),
    (
        "token 引用的比较",
        "check_token",
        'check_token.output != "value"',
        'check_token.output != "value"',
        False,
    ),
)


def _conditional_flow(member_id: str, entry_id: str, predicate: str) -> Dict[str, Any]:
    return {
        "version": "1.1.0",
        "nodes": [
            {"id": entry_id, "type": "prompt", "config": {"instruction": "起草初稿"}},
            {
                "id": "check",
                "type": "condition",
                "config": {
                    "predicate": predicate,
                    "true_target": "write",
                    "false_target": entry_id,
                },
            },
            {
                "id": "write",
                "type": "role_step",
                "config": {"agent_id": member_id, "instruction": "撰写正文"},
            },
        ],
        "edges": [
            {"source": entry_id, "target": "check"},
            {"source": "check", "target": "write", "branch": "true"},
            {"source": "check", "target": entry_id, "branch": "false"},
        ],
    }


def test_export_keeps_predicates_valid_for_import(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    avatars = AvatarRegistry(root=tmp_path / "avatars")
    source = registry.create_team("条件队", actor="alice")
    member = registry.create_member(
        source.id,
        member_kind="agent",
        avatar_id="av-1",
        role_key="reviewer",
        role_name="评审",
        card={"prompt": "你是评审"},
        actor="alice",
    )
    store = FlowStore(registry)
    for name, entry_id, predicate, _expected, _redacted in PREDICATE_CASES:
        store.create_flow(
            source.id,
            name=name,
            definition=_conditional_flow(member.member_id, entry_id, predicate),
            actor="alice",
        )

    document = export_team_bundle(registry, source.id, actor="alice")

    assert json.loads(json.dumps(document, ensure_ascii=False)) == document
    index_by_name = {flow["name"]: index for index, flow in enumerate(document["flows"])}
    for name, _entry_id, _predicate, expected, redacted in PREDICATE_CASES:
        index = index_by_name[name]
        nodes = document["flows"][index]["definition"]["nodes"]
        assert nodes[1]["type"] == "condition", name
        assert nodes[1]["config"]["predicate"] == expected, name
        path = f"flows[{index}].definition.nodes[1].config.predicate"
        assert (path in document["redacted"]) is redacted, name
    for sentinel in ("PW-A", "PW-B", "PW-C"):
        assert sentinel not in json.dumps(document, ensure_ascii=False), sentinel

    registry.update_team(source.id, {"name": "条件队（源）"}, actor="alice")
    result = import_team_bundle(registry, document, actor="carol", avatar_registry=avatars)

    imported = FlowStore(registry).list_flows(result["team"]["id"])
    assert {flow.name: flow.definition["nodes"][1]["config"]["predicate"] for flow in imported} == {
        name: expected for name, _entry_id, _predicate, expected, _redacted in PREDICATE_CASES
    }


def test_import_merges_duplicate_desktop_bindings(tmp_path: Path) -> None:
    registry = TeamRegistry(root=tmp_path / "teams")
    avatars = AvatarRegistry(root=tmp_path / "avatars")
    source = registry.create_team("入口队", actor="alice")
    registry.update_assistant(
        source.id,
        {
            "model": "m1",
            "capability_registry": [],
            "entry_bindings": [
                {"entry": "desktop", "target": "stale-a"},
                {"entry": "desktop", "target": "stale-b"},
            ],
        },
        actor="alice",
    )
    document = export_team_bundle(registry, source.id, actor="alice")
    assert document["team"]["assistant"]["entry_bindings"] == [
        {"entry": "desktop", "target": "stale-a"},
        {"entry": "desktop", "target": "stale-b"},
    ]
    registry.update_team(source.id, {"name": "入口队（源）"}, actor="alice")

    result = import_team_bundle(registry, document, actor="carol", avatar_registry=avatars)

    new_id = result["team"]["id"]
    assert registry.get_team(new_id).assistant["entry_bindings"] == [
        {"entry": "desktop", "target": new_id}
    ]

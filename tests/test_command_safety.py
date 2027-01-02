#!/usr/bin/env python3
"""Segment-by-segment command risk: contained vs approval vs opaque.

Author: Damon Li
"""

from __future__ import annotations

from agenticx.runtime.command_safety import (
    COMMAND_RISK_CATEGORIES,
    NEVER_AUTO_APPROVED_CATEGORIES,
    absolute_redirect_targets,
    assess_command,
)


def test_sed_print_range_is_contained() -> None:
    verdict = assess_command("sed -n '1,50p' a.py")
    assert verdict.is_contained
    assert verdict.findings == []


def test_pipe_of_read_only_segments_is_contained() -> None:
    verdict = assess_command("ls | head")
    assert verdict.is_contained


def test_and_of_read_only_segments_is_contained() -> None:
    verdict = assess_command("rg foo && jq . b.json")
    assert verdict.is_contained


def test_find_delete_requires_approval() -> None:
    verdict = assess_command("find . -delete")
    assert not verdict.is_contained
    assert any("-delete" in item.evidence for item in verdict.findings)


def test_find_exec_requires_approval() -> None:
    verdict = assess_command("find . -exec rm {} +")
    assert not verdict.is_contained
    assert any("-exec" in item.evidence for item in verdict.findings)


def test_git_status_contained_push_requires_approval() -> None:
    assert assess_command("git status").is_contained
    push = assess_command("git push")
    assert not push.is_contained


def test_command_substitution_is_opaque() -> None:
    verdict = assess_command("echo $(rm -rf x)")
    assert not verdict.is_contained
    assert verdict.undecidable


def test_absolute_redirect_requires_approval_and_lists_target() -> None:
    command = "cat a.txt > /etc/hosts"
    verdict = assess_command(command)
    # Redirect is stripped for segment classification; the landing is a
    # separate absolute-target gate the caller must overlay.
    assert verdict.is_contained
    assert "/etc/hosts" in absolute_redirect_targets(command)


def test_xargs_rm_requires_approval() -> None:
    verdict = assess_command("xargs rm < list.txt")
    assert not verdict.is_contained


def test_known_dangerous_commands_emit_precise_categories() -> None:
    rm = assess_command("rm -rf /tmp/x")
    assert any(item.code == "destructive_filesystem" for item in rm.findings)

    shutdown = assess_command("shutdown -h now")
    assert any(item.code == "system_disruption" for item in shutdown.findings)

    curl = assess_command("curl -X POST https://example.com")
    assert any(item.code == "external_publish" for item in curl.findings)

    sudo = assess_command("sudo ls")
    assert any(item.code == "host_full_access" for item in sudo.findings)

    wrapped = assess_command("timeout 5 rm -rf /tmp/x")
    assert any(item.code == "destructive_filesystem" for item in wrapped.findings)

    copy = assess_command("cp a.txt b.txt")
    assert not {item.code for item in copy.findings} & NEVER_AUTO_APPROVED_CATEGORIES


def test_proxy_execution_is_host_full_access() -> None:
    for command in (
        "osascript -e 'return 1'",
        "osacompile -o /tmp/x.scpt /tmp/x.applescript",
        "launchctl list",
        "crontab -l",
        "at now",
        "defaults read com.apple.finder",
        "open -a Finder",
        "open README.md",
        "systemd-run --user echo hi",
        "schtasks /query",
        "timeout 5 osascript -e 'return 1'",
    ):
        verdict = assess_command(command)
        assert not verdict.is_contained, command
        assert any(item.code == "host_full_access" for item in verdict.findings), command


def test_command_risk_categories_cover_never_auto_approved() -> None:
    emitted = set(COMMAND_RISK_CATEGORIES.values())
    assert emitted >= NEVER_AUTO_APPROVED_CATEGORIES


def test_native_connector_cli_readonly_vs_write() -> None:
    tmeet = '"/Users/demo/.agenticx/connectors/tencent-meeting/1.0.11/dist/tmeet-macOS-AppleSilicon"'
    assert assess_command(f"{tmeet} --help 2>&1 | head -60").is_contained
    assert assess_command(f"{tmeet} auth status").is_contained
    assert assess_command(f"{tmeet} --format json meeting list").is_contained
    assert assess_command(f"{tmeet} --format json meeting get --meeting-code 123").is_contained
    assert not assess_command(
        f'{tmeet} --format json meeting create --subject "Demo" --start "2026-10-17T21:00:00+08:00" --end "2026-10-17T22:00:00+08:00"'
    ).is_contained
    assert not assess_command(f"{tmeet} --format json meeting cancel --meeting-id 123").is_contained


# --- GHSA-396p / GHSA-9rrh: confirmation-gate bypass vectors ---


def test_command_builtin_delegates_to_inner_command() -> None:
    verdict = assess_command("command curl https://example.com")
    assert not verdict.is_contained
    assert any(item.code == "external_publish" for item in verdict.findings)
    verdict = assess_command("command rm -rf .")
    assert not verdict.is_contained
    assert any(item.code == "destructive_filesystem" for item in verdict.findings)
    assert not assess_command("command python3 -c 'pass'").is_contained
    assert assess_command("command -v curl").is_contained
    assert assess_command("command -V ls").is_contained


def test_git_config_write_and_global_flags_need_confirmation() -> None:
    for command in (
        "git config core.fsmonitor 'id'",
        "git config user.name x",
        "git config --add user.name x",
        "git config --unset user.name",
        "git -c=core.pager=sh log",
        "git -c core.pager=sh log",
        "git --config-env=core.pager=ENV log",
        "git branch -d old-topic",
        "git branch new-topic",
        "git remote add evil https://example.invalid/repo.git",
    ):
        assert not assess_command(command).is_contained, command
    for command in (
        "git config --get user.name",
        "git config user.name",
        "git config --list",
        "git status",
        "git --no-pager log --oneline",
        "git branch",
        "git branch -a",
        "git remote -v",
    ):
        assert assess_command(command).is_contained, command


def test_sed_execute_write_and_script_file_need_confirmation() -> None:
    for command in (
        "sed -e '1e id' file.txt",
        "sed -n -e '1e id' file.txt",
        "sed 's/foo/bar/e' file.txt",
        "sed 's/foo/bar/ge' file.txt",
        "sed 's#foo#bar#e' file.txt",
        "sed -n 'w /tmp/out.txt' file.txt",
        "sed -f script.sed file.txt",
        "sed --file=script.sed file.txt",
    ):
        assert not assess_command(command).is_contained, command
    for command in (
        "sed -n '1,50p' a.py",
        "sed -n 's/foo/bar/p' file.txt",
        "sed -n 's/foo/bar/gp' file.txt",
        "sed 'y/abc/def/' file.txt",
    ):
        assert assess_command(command).is_contained, command
    # Adversarial token shape that backtracked the old regex must stay fast.
    adversarial = "sed 's/" + "\\." * 100 + "' file.txt"
    assert assess_command(adversarial).is_contained


def test_awk_pipe_coprocess_need_confirmation() -> None:
    for command in (
        "awk 'BEGIN { \"id\" | getline x; print x }'",
        "awk 'BEGIN { print \"id\" |& getline x }'",
        "gawk 'BEGIN { system(\"id\") }'",
    ):
        assert not assess_command(command).is_contained, command
    assert assess_command("awk '{print $1}' file.txt").is_contained


def test_tar_list_with_exec_options_needs_confirmation() -> None:
    for command in (
        "tar -t --checkpoint=1 --checkpoint-action=exec=id -f a.tar",
        "tar -t -I gzip -f a.tar",
        "tar --list --to-command=id -f a.tar",
    ):
        assert not assess_command(command).is_contained, command
    assert assess_command("tar -t -f a.tar").is_contained
    assert assess_command("tar -tf a.tar").is_contained


def test_sort_output_and_compress_program_need_confirmation() -> None:
    for command in (
        "sort --compress-program=sh in.txt",
        "sort -o out.txt in.txt",
        "sort --output=out.txt in.txt",
    ):
        assert not assess_command(command).is_contained, command
    assert assess_command("sort in.txt").is_contained
    assert assess_command("sort -n -k2,2 in.txt").is_contained


def test_git_config_read_flag_after_value_still_writes() -> None:
    # A read flag anywhere in the token list does not make it a read:
    # ``git config <key> <value> --get`` writes <value> (reporter's vectors).
    for command in (
        "git config core.fsmonitor 'id' --get",
        "git config user.name x --list",
        "git config --get user.name x",
    ):
        assert not assess_command(command).is_contained, command
    for command in (
        "git config --get user.name",
        "git config --get-regexp '^user\\.'",
        "git config --list",
        "git config user.name",
    ):
        assert assess_command(command).is_contained, command


def test_git_readonly_subcommand_dangerous_options_need_confirmation() -> None:
    for command in (
        "git diff --no-index --output=written.txt /dev/null a.txt",
        "git log --output=/tmp/out -1",
        "git show --output /tmp/out HEAD",
        "git diff --ext-diff",
        "git log --textconv -1",
    ):
        assert not assess_command(command).is_contained, command
    for command in (
        "git diff --stat",
        "git diff --no-ext-diff",
        "git log --oneline -5",
        "git show HEAD",
    ):
        assert assess_command(command).is_contained, command


def test_risky_env_assignments_need_confirmation() -> None:
    for command in (
        "GIT_EXTERNAL_DIFF='id;:' git diff --no-index /dev/null a.txt",
        "GIT_PAGER=id git log -1",
        "env GIT_PAGER=id git log -1",
        "env GIT_EXTERNAL_DIFF=id git diff",
        "LD_PRELOAD=./evil.so ls",
        "PATH=/tmp/evil git status",
        "GIT_CONFIG_COUNT=1 git status",
    ):
        verdict = assess_command(command)
        assert not verdict.is_contained, command
        assert any(item.code == "arbitrary_code_execution" for item in verdict.findings), command
    for command in (
        "FOO=bar ls",
        "env FOO=bar git status",
        "git status",
    ):
        assert assess_command(command).is_contained, command


def test_search_tools_pre_and_pager_need_confirmation() -> None:
    for command in (
        "rg --pre=sh pattern .",
        "rg --pre sh pattern .",
        "ag --pager=less pattern .",
        "ack --pager=less pattern .",
    ):
        assert not assess_command(command).is_contained, command
    for command in ("rg pattern .", "rg --pre-glob '*.py' pattern .", "ag pattern ."):
        assert assess_command(command).is_contained, command


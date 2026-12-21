#!/usr/bin/env python3
"""Opt-in, read-only polling of newly numbered GitHub issues and pull requests.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import subprocess
from contextlib import suppress
from typing import Any

from agenticx.flow.runner import FlowRunner
from agenticx.flow.store import (
    FlowNotFoundError,
    FlowRecord,
    FlowRunLimitError,
    FlowStorageCorruptError,
    FlowValidationError,
    GitHubRunExists,
)
from agenticx.team.registry import TeamNotFoundError

logger = logging.getLogger(__name__)
POLL_SECONDS = 60
GH_TIMEOUT_SECONDS = 10
MAX_STARTS = 4
REPOSITORY = re.compile(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?/[a-zA-Z0-9_.-]{1,100}")
FlowKey = tuple[str, str]


class GitHubUnavailable(Exception):
    """A diagnostic safe to show to the user, never raw gh output."""


def validate_github(config: Any) -> dict[str, str]:
    if not isinstance(config, dict) or set(config) != {"repository", "event"}:
        raise FlowValidationError("invalid_flow_payload", ["github requires repository and event"])
    repo = config["repository"]
    if not isinstance(repo, str) or not REPOSITORY.fullmatch(repo) or repo.endswith(("/.", "/..")):
        raise FlowValidationError("invalid_flow_payload", ["github.repository must be owner/repo"])
    if config["event"] not in ("issues", "pull_request", "both"):
        raise FlowValidationError("invalid_flow_payload", ["github.event must be issues, pull_request or both"])
    return config


def _read_events(repo: str) -> dict[int, str]:
    # The issues endpoint includes PRs. A shared number space also covers closed items.
    endpoint = f"repos/{repo}/issues?state=all&sort=created&direction=desc&per_page=100"
    try:
        result = subprocess.run(
            ["gh", "api", "--hostname", "github.com", "--method", "GET", endpoint],
            shell=False, timeout=GH_TIMEOUT_SECONDS, stdin=subprocess.DEVNULL,
            capture_output=True, encoding="utf-8", errors="replace",
        )
    except subprocess.TimeoutExpired as exc:
        raise GitHubUnavailable("gh 读取 GitHub 仓库超时") from exc
    except FileNotFoundError as exc:
        raise GitHubUnavailable("未找到 gh，请安装 GitHub CLI 并确认 Studio 可从 PATH 启动它") from exc
    except OSError as exc:
        raise GitHubUnavailable("无法启动 gh，请检查 GitHub CLI 是否安装且可执行") from exc
    if result.returncode:
        diagnostic = result.stderr or ""
        if result.returncode == 4 or "HTTP 401" in diagnostic:
            raise GitHubUnavailable("gh 未登录或登录已失效，请先登录 GitHub CLI")
        if "HTTP 403" in diagnostic:
            raise GitHubUnavailable("GitHub 拒绝读取仓库（HTTP 403），请检查访问权限与 API 限额")
        if "HTTP 404" in diagnostic:
            raise GitHubUnavailable("GitHub 仓库不存在或无权访问（HTTP 404）")
        raise GitHubUnavailable("gh 无法读取仓库，请检查仓库名称、登录状态、访问权限和网络")
    try:
        rows = json.loads(result.stdout)
        if not isinstance(rows, list):
            raise ValueError
        events = {}
        for row in rows:
            number = row["number"]
            if type(number) is not int or not 0 < number < 2**63:
                raise ValueError
            events[number] = "pull_request" if "pull_request" in row else "issues"
        return events
    except (KeyError, TypeError, ValueError) as exc:
        raise GitHubUnavailable("gh 返回的 GitHub 事件数据无效") from exc


class GitHubEvents:
    """One lifespan-owned task; each sweep reads each watched repository at most once."""

    def __init__(self, runner: FlowRunner) -> None:
        self.runner = runner
        self.task: asyncio.Task | None = None
        self._active = False
        self._cursors: dict[FlowKey, int] = {}
        self._errors: dict[FlowKey, str] = {}

    def describe(self, flow: FlowRecord) -> dict:
        result = flow.to_dict()
        error = self._errors.get((flow.team_id, flow.flow_id))
        if error:
            result["github_error"] = error
        return result

    async def baseline(self, config: dict[str, str]) -> int:
        if not self._active:
            raise GitHubUnavailable("GitHub 监听服务尚未启动")
        events = await asyncio.to_thread(_read_events, config["repository"])
        return max(events, default=0)

    def _start(self, immediate: bool) -> None:
        if self.task is None or self.task.done():
            self.task = asyncio.create_task(self._run(immediate), name="flow-github")

    def watch(self, flow: FlowRecord, *, restoring: bool = False) -> None:
        key = (flow.team_id, flow.flow_id)
        if type(flow.github_baseline) is not int or flow.github_baseline < 0:
            self._errors[key] = "GitHub 事件基线无效，请重新创建流程"
            return
        try:
            self._start(restoring)
        except Exception as exc:
            if not restoring:
                raise GitHubUnavailable("GitHub 监听启动失败") from exc
            self._errors[key] = "GitHub 监听启动失败"
            return
        self._cursors[key] = flow.github_baseline

    def _saved_flows(self) -> list[FlowRecord]:
        store = self.runner.store
        saved = []
        for team in store.registry.list_teams():
            for path in store._flow_paths(team.id):
                try:
                    flow = store.get_flow(team.id, path.stem)
                except (FlowNotFoundError, FlowStorageCorruptError, TeamNotFoundError, OSError, UnicodeError):
                    logger.warning("Skipping unreadable flow %s", path)
                    continue
                if flow.github is not None and flow.team_id == team.id and flow.flow_id == path.stem:
                    saved.append(flow)
        return saved

    async def restore(self) -> None:
        self._active = True
        for flow in await asyncio.to_thread(self._saved_flows):
            self.watch(flow, restoring=True)

    async def stop(self) -> None:
        self._active = False
        self._cursors.clear()
        self._errors.clear()
        if self.task:
            self.task.cancel()
            with suppress(asyncio.CancelledError):
                await self.task
            self.task = None

    def forget(self, team_id: str, flow_id: str) -> None:
        key = (team_id, flow_id)
        self._cursors.pop(key, None)
        self._errors.pop(key, None)
        if not self._cursors and self.task and self.task is not asyncio.current_task():
            self.task.cancel()
            self.task = None

    async def _run(self, immediate: bool) -> None:
        if not immediate:
            await asyncio.sleep(POLL_SECONDS)
        while self._cursors:
            await self.poll_once()
            if self._cursors:
                await asyncio.sleep(POLL_SECONDS)

    async def poll_once(self) -> None:
        cache: dict[str, dict[int, str] | GitHubUnavailable] = {}
        remaining = MAX_STARTS
        for key in list(self._cursors):
            if key not in self._cursors:
                continue
            # Rotate after each visit so a busy repository cannot starve later flows.
            self._cursors[key] = self._cursors.pop(key)
            try:
                flow = await asyncio.to_thread(self.runner.store.get_flow, *key)
                config = validate_github(flow.github)
                repo = config["repository"]
                if repo not in cache:
                    try:
                        cache[repo] = await asyncio.to_thread(_read_events, repo)
                    except GitHubUnavailable as exc:
                        cache[repo] = exc
                events = cache[repo]
                if isinstance(events, GitHubUnavailable):
                    raise events
                for number, kind in sorted(events.items()):
                    if key not in self._cursors or number <= self._cursors[key]:
                        continue
                    if config["event"] in (kind, "both"):
                        try:
                            await asyncio.to_thread(
                                self.runner.start, team_id=key[0], flow_id=key[1], actor=flow.created_by,
                                trigger_type="github", github_number=number,
                                event_context=f"GitHub {repo} {kind} #{number}",
                            )
                            remaining -= 1
                        except GitHubRunExists:
                            pass
                    if key in self._cursors:
                        self._cursors[key] = number
                    if not remaining:
                        break
                self._errors.pop(key, None)
                if not remaining:
                    break
            except (FlowNotFoundError, TeamNotFoundError):
                self.forget(*key)
            except GitHubUnavailable as exc:
                self._errors[key] = str(exc)
            except FlowRunLimitError:
                self._errors[key] = "流程并发已满，将在下一轮重试"
            except Exception:
                logger.exception("GitHub flow poll failed for %s", key)
                self._errors[key] = "GitHub 触发失败，请检查流程配置和团队成员"

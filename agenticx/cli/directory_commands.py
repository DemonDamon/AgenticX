"""Enterprise directory query commands.

Author: Damon Li
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Callable, Optional
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import typer
import yaml

directory_app = typer.Typer(name="directory", help="查询企业目录", no_args_is_help=True)

HttpGet = Callable[..., Any]


def http_get(url: str, headers: dict[str, str] | None = None, timeout: float = 10) -> Any:
    request = Request(url, headers=headers or {}, method="GET")
    with urlopen(request, timeout=timeout) as response:  # noqa: S310
        payload = response.read().decode("utf-8")
        status = getattr(response, "status", 200)

        class Resp:
            status_code = status

            def json(self) -> dict[str, Any]:
                return json.loads(payload)

        return Resp()


def load_directory_config(path: Path | None = None) -> dict[str, str]:
    config_path = path or (Path.home() / ".agenticx" / "config.yaml")
    if not config_path.is_file():
        return {}
    raw = yaml.safe_load(config_path.read_text(encoding="utf-8")) or {}
    block = raw.get("enterprise_directory") if isinstance(raw, dict) else None
    if not isinstance(block, dict):
        return {}
    return {
        "base_url": str(block.get("base_url") or "").strip(),
        "token": str(block.get("token") or "").strip(),
        "tenant_id": str(block.get("tenant_id") or "").strip(),
        "user_id": str(block.get("user_id") or "").strip(),
        "user_email": str(block.get("user_email") or "").strip(),
        "department_id": str(block.get("department_id") or "").strip(),
    }


def query_directory(
    *,
    action: str,
    kind: str,
    query: str = "",
    item_id: str = "",
    config: Optional[dict[str, str]] = None,
    getter: Optional[HttpGet] = None,
) -> dict[str, Any]:
    cfg = config if config is not None else load_directory_config()
    base = str(cfg.get("base_url") or "").rstrip("/")
    token = str(cfg.get("token") or "").strip()
    tenant_id = str(cfg.get("tenant_id") or "").strip()
    user_id = str(cfg.get("user_id") or "").strip()
    if not base or not token or not tenant_id or not user_id:
        raise RuntimeError("未配置企业目录查询，无法继续")
    params = {
        "tenant_id": tenant_id,
        "user_id": user_id,
        "kind": kind,
    }
    if cfg.get("user_email"):
        params["user_email"] = str(cfg.get("user_email"))
    if cfg.get("department_id"):
        params["department_id"] = str(cfg.get("department_id"))
    if action == "search":
        params["q"] = query
        url = f"{base}/internal/directory/search?{urlencode(params)}"
    elif action == "get":
        params["id"] = item_id
        url = f"{base}/internal/directory/detail?{urlencode(params)}"
    else:
        raise RuntimeError("不支持的目录操作")
    fetch = getter or http_get
    try:
        response = fetch(url, headers={"Authorization": f"Bearer {token}"}, timeout=10)
    except (HTTPError, URLError) as exc:
        raise RuntimeError("目录查询失败") from exc
    if getattr(response, "status_code", 500) == 404:
        raise RuntimeError("未找到")
    if getattr(response, "status_code", 500) >= 400:
        raise RuntimeError("目录查询失败")
    payload = response.json()
    data = payload.get("data") if isinstance(payload, dict) else None
    return data if isinstance(data, dict) else {}


@directory_app.command("search")
def directory_search(
    kind: str = typer.Option(..., "--kind", help="agents、tools 或 skills"),
    query: str = typer.Option("", "--query", help="关键词"),
) -> None:
    try:
        data = query_directory(action="search", kind=kind, query=query)
    except RuntimeError as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(2) from exc
    typer.echo(json.dumps(data, ensure_ascii=False, indent=2))


@directory_app.command("get")
def directory_get(
    kind: str = typer.Option(..., "--kind", help="agent、tool 或 skill"),
    item_id: str = typer.Option(..., "--id", help="资产标识"),
) -> None:
    try:
        data = query_directory(action="get", kind=kind, item_id=item_id)
    except RuntimeError as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(2) from exc
    typer.echo(json.dumps(data, ensure_ascii=False, indent=2))

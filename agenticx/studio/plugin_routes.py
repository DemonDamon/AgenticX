#!/usr/bin/env python3
"""HTTP routes for third-party plugin package import.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
from typing import Callable, Optional

from fastapi import FastAPI, Header, HTTPException

from agenticx.cli.config_manager import ConfigManager
from agenticx.extensions.plugin_package import (
    PluginParseError,
    install_plugin_package,
    list_plugin_packages,
    preview_plugin_package,
    uninstall_plugin_package,
)


def _auto_non_high() -> bool:
    try:
        raw = ConfigManager._load_yaml(ConfigManager.GLOBAL_CONFIG_PATH) or {}
        skills = raw.get("skills") if isinstance(raw, dict) else None
        if isinstance(skills, dict) and "non_high_risk_auto_install" in skills:
            value = skills.get("non_high_risk_auto_install")
            if isinstance(value, bool):
                return value
            if isinstance(value, str):
                return value.strip().lower() in {"true", "1", "yes", "on"}
        return True
    except Exception:
        return True


def register_plugin_routes(
    app: FastAPI,
    check_token: Callable[[Optional[str]], None],
) -> None:
    if getattr(app.state, "_plugin_routes_registered", False):
        return
    app.state._plugin_routes_registered = True

    @app.post("/api/plugins/preview")
    async def plugins_preview(
        payload: dict,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        source = str(payload.get("source") or "").strip()
        if not source:
            raise HTTPException(status_code=400, detail="source is required")
        try:
            return await asyncio.to_thread(preview_plugin_package, source)
        except PluginParseError as exc:
            return {"ok": False, "error": str(exc), "error_code": "invalid_source"}
        except (OSError, ValueError) as exc:
            return {"ok": False, "error": str(exc), "error_code": "download_failed"}

    @app.post("/api/plugins/install")
    async def plugins_install(
        payload: dict,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        source = str(payload.get("source") or "").strip()
        if not source:
            raise HTTPException(status_code=400, detail="source is required")
        import_commands = payload.get("import_commands", True)
        try:
            result = await asyncio.to_thread(
                install_plugin_package,
                source,
                acknowledge_high_risk=bool(payload.get("acknowledge_high_risk")),
                confirm_non_high_risk=bool(payload.get("confirm_non_high_risk")),
                auto_non_high=_auto_non_high(),
                import_commands=bool(import_commands),
            )
        except PluginParseError as exc:
            return {"ok": False, "error": str(exc), "error_code": "invalid_source"}
        except (OSError, ValueError) as exc:
            return {"ok": False, "error": str(exc), "error_code": "download_failed"}
        body = {
            "ok": result.ok,
            "name": result.name,
            "display_name": result.display_name,
            "skills_installed": result.skills_installed,
            "commands_imported": result.commands_imported,
            "bootstrap_candidate": result.bootstrap_candidate,
            "warnings": result.warnings,
        }
        if not result.ok:
            body["error"] = result.error
            body["error_code"] = result.error_code
            if result.scan_summary is not None:
                body["scan_summary"] = result.scan_summary
        return body

    @app.get("/api/plugins")
    async def plugins_list(
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        items = await asyncio.to_thread(list_plugin_packages)
        return {"ok": True, "items": items}

    @app.delete("/api/plugins/{name}")
    async def plugins_delete(
        name: str,
        x_agx_desktop_token: str | None = Header(default=None),
    ) -> dict:
        check_token(x_agx_desktop_token)
        try:
            removed = await asyncio.to_thread(uninstall_plugin_package, name)
        except PluginParseError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if not removed:
            raise HTTPException(status_code=404, detail="plugin not found")
        return {"ok": True, "name": name}

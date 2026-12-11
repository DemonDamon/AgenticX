# AGENTS.md

> **Brand note (2026-05-24):** The Desktop app was renamed from **Machi** to **Near**. Existing references to "Machi" in plan files, conclusions, and historical docs are intentionally preserved.

This file records shared repository architecture facts and high-impact engineering guardrails for all contributors and coding agents working in `AgenticX`.

## Critical Engineering Guardrails

- **Never commit nested independent git repositories / submodules under `examples/`**: Any subdirectory under `examples/` that has its own `.git` or is registered in `.gitmodules` / gitlink (mode `160000`, e.g., `examples/agenticx-for-finance/FinnewsHunter`) must be excluded from `git status` triage, `git add -A`, and `git add examples`. Do not stage files inside it or commit dirty submodule pointer updates to `AgenticX`.
- **`agenticx/studio/server.py` top imports & cold-start smoke gate**: `server.py` is the single entry point for the local Studio backend, and its top-level imports (especially `agenticx.avatar.*` used inside `create_studio_app()`) are highly sensitive.
  1. When editing import blocks or multi-line sections, modify only the exact target lines—never replace surrounding blocks wholesale.
  2. After any edit to `server.py`, run a cold-start smoke test (`agx serve --host 127.0.0.1 --port <temp_port>`) and verify the process stays healthy and core routes (`/api/session`, `/api/avatars`, `/api/sessions`) return HTTP 200.
  3. If Desktop appears completely empty (no avatars/history/workspaces) when data was not deleted, first check whether `agx serve` is alive and listening on the port recorded in `~/.agenticx/serve.port`.
- **Keep `desktop/` and `enterprise/` scopes isolated**: Tasks targeting the Enterprise web portal (`enterprise/apps/web-portal`) must not inadvertently modify `desktop/` or `enterprise/apps/admin-console`. Stage only files directly changed for the current task.

## Core Runtime & Studio Backend

- **Config & Memory Paths**: Global config lives in `~/.agenticx` (main file `~/.agenticx/config.yaml`); identity and long-term memory live in `~/.agenticx/workspace` (`MEMORY.md`, `memory/*.md`, indexed by `WorkspaceMemoryStore`). Runtime parameters like `AGX_MAX_TOOL_ROUNDS` and `onboarding_completed` are read from `~/.agenticx/config.yaml`.
- **Meta-Agent Prompt & Context**: `agenticx/runtime/prompts/meta_agent.py` builds the system prompt, dynamically injecting active subagents (`_build_active_subagents_context`), memory recall (`_build_memory_recall_context`), and full `context_files` contents (`_build_context_files_block` with `--- path ---\ncontent`).
- **Subagents & Delegation**:
  - `agenticx/runtime/team_manager.py` (`AgentTeamManager`) handles concurrency limits, archived snapshots, `owner_session_id` isolation, and `avatar_id` binding.
  - `agenticx/runtime/meta_tools.py`: `spawn_subagent` intercepts registered avatar names and redirects to `delegate_to_avatar`, which runs in the avatar's real session (`_find_or_create_avatar_session` + `_run_delegation_in_avatar_session`), synchronizes `taskspaces`/`context_files` from the parent session, and persists `managed.taskspaces`. Use `AGX_SUBAGENT_MIN_RUN_TIMEOUT_SECONDS` (`0` to disable) if tuning the minimum subagent timeout floor.
- **Runtime Hygiene**: `agenticx/runtime/agent_runtime.py` sanitizes message sequences to keep `assistant(tool_calls)` / `tool` chains valid, normalizes `None` tool names during streaming, excludes `[系统通知]` from `chat_history`, and coordinates loop detection with `agenticx/runtime/loop_detector.py`.
- **Async tool completion delivery**: late async results must reach the model in a shape that survives `_sanitize_context_messages` — orphan `tool` rows whose `tool_call_id` is not declared by an assistant `tool_calls` entry are dropped whole, so recovery injections ride a user-role wrapper (same shape as `rounds_extended`) or a paired synthetic turn. Terminal async events must not ride only the per-call `pending_events` queue: it is discarded as soon as the running placeholder returns, so emit terminal outcomes through the session hub sink (`agenticx/runtime/async_tasks.py` registry → `SessionEventHub.publish`), which re-ensures the hub after the originating turn ends.
- **Studio API (`agenticx/studio/server.py`)**: Pure REST + SSE backend. `chat_history` persists to `~/.agenticx/sessions/<id>/messages.json` (`GET /api/session/messages`). Keep `POST /api/sessions` fast by running heavy work (like MCP auto-connect) asynchronously in the background. Note that switching away from an active SSE session aborts the frontend stream while the backend may finish in the background—distinguish SSE disconnects from `max_tool_rounds` limits or snapshot mismatches during debugging.
- **Avatars & Group Chat**: Managed by `agenticx/avatar/registry.py`, `group_chat.py`, and `group_router.py`. File tools (`file_read`, `liteparse`) must resolve paths against the session/user workspace roots rather than only `~/.agenticx/avatars/<avatar_id>/workspace`.
- **Model Providers & Vision Guard**:
  - `agenticx/llms/minimax_provider.py` auto-prefixes `openai/` via `@model_validator(mode="after")`.
  - Non-vision models (MiniMax M2 series; Zhipu `glm-5` / `glm-5-*` without `vl`/`vision`/`4v`/`5v`) must be blocked from image attachments in Desktop (`desktop/src/utils/model-vision.ts`) and have `image_inputs` stripped in Studio.
  - OpenAI-compatible gateways that reject `tool_choice` raise `UnsupportedParamsError` unless `drop_params` / compatibility mode is enabled.
- **Local Knowledge Base (Stage-1)**: Lives in `agenticx/studio/kb/` (`/api/kb/*`), chat tool `knowledge_search` in `agenticx/cli/agent_tools.py`, config under `knowledge_base` in `~/.agenticx/config.yaml`. Default vector store is Chroma (optional Milvus Lite / Qdrant / FAISS). Document parsing uses `LiteParseAdapter` (`.xlsx/.xls` requires LibreOffice). DashScope/Bailian embeddings enforce `batch size <= 10`, so chunk embedding requests accordingly. Filter `None` values out of ChromaDB upsert metadata.
- **Cross-Session FTS5 & Skill Lifecycle**:
  - `agenticx/memory/session_store.py` maintains SQLite FTS5 (`session_messages` / `session_messages_fts`, `AGX_SESSION_FTS=1` by default) in `~/.agenticx/memory/sessions.sqlite` (`DEFAULT_SESSION_DB_PATH`—do not confuse with `~/.agenticx/workspace/session_store.db`).
  - `agenticx/skills/guard.py` (`scan_skill` / `should_allow`), `fuzzy_patch.py`, `versioning.py`, and `agenticx/learning/` (`observer.py` writing `~/.agenticx/sessions/<session_id>/tool_call_observations.json`, `session_review_hook.py`, `skill_quality_gate.py`, `skill_usage_tracker.py`, `skill_deprecation.py`, `skill_condition_filter.py`) govern skill safety and self-evolution. `AGX_LEARNING_ENABLED` controls both observation and review.

## Desktop App (Near / `desktop/`)

- **Tech Stack & Dev Port**: React + Zustand + Electron + Vite. Local `npm run dev` defaults to Vite port **5713** (`strictPort: true`, overridable via `AGX_DEV_PORT`; `VITE_DEV_SERVER_URL` takes highest priority), kept aligned across `vite.config.ts`, `electron/main.ts`, and `scripts/wait-and-electron.mjs`. Packaged builds load via `file://`.
- **Electron Main Process & Native Modules**:
  - Modifying `desktop/electron/main.ts` or IPC handlers requires recompiling `dist-electron/` and **fully restarting Electron** (⌘Q / restart `npm run dev`); reloading the renderer does not reload main-process handlers.
  - **Main-process proxy fetch (`desktop/electron/proxy-fetch.ts`)**: Electron's `globalThis.fetch` is `net.fetch` (Chromium stack) and silently ignores undici `dispatcher: ProxyAgent`. Main-process outbound requests (`validate-key`, `fetch-models`, `health-check-model`) must use explicit `import { fetch as undiciFetch } from "undici"` via `proxyAwareFetch`. **Pin `undici` to `^6.x` in `desktop/package.json`**—`undici@7+` crashes on Electron 34 / Node 20 (`webidl.util.markAsUncloneable is not a function`).
  - **Integrated Terminal (`node-pty`)**: After any Electron version upgrade, run `npx @electron/rebuild -f -w node-pty`. Keep `checkAgxCli()` timeout `>= 30s` and spawn PTY with `-i` and shell fallback chain (`$SHELL` -> `/bin/zsh` -> `/bin/bash`). Theme the embedded terminal using CSS tokens (`bg-surface-card`) and transparent `.xterm-viewport`.
  - **Window Lifecycle**: Keep `app.requestSingleInstanceLock()`, `show: false` until `ready-to-show`, and fallback error pages if packaged `loadFile` fails.
- **Chat Input & Pane State**:
  - `ChatPane` uses `contenteditable` with inline non-editable `@file` reference tokens (`AttachedFile`/`MessageAttachment` store `sourcePath` and `referenceToken`).
  - Always guard newly added persisted pane fields (e.g., `sessionTokens` in `agx-workspace-state-v1`) with defaults/optional chaining so older `localStorage` snapshots do not crash on render.
  - `SessionHistoryPanel` must filter sessions by `avatar_id` (Meta pane shows only unset/empty `avatar_id`; avatars, groups, and `automation:*` panes show only matching `avatar_id`).
  - Automation sessions (`avatar_id = automation:<task_id>`) run in isolated sessions with `schedule_task`/`list_scheduled_tasks`/`cancel_scheduled_task`/`delegate_to_avatar` filtered out; logs write to `~/.agenticx/logs/automation/<task_id>.log`.
- **Packaging & CI (`.github/workflows/build-desktop.yml`)**:
  - macOS DMG uses PyInstaller (`packaging/pyinstaller/agx_serve_entry.py`, `agx_serve.spec` with `collect_all("agenticx")` and `collect_all("chromadb")`, `packaging/build_backend.sh`); Windows NSIS uses `packaging/build_windows_installer.ps1`.
  - On Windows: disable GPU compositing by default (`disable-gpu` + `disableHardwareAcceleration`), conditionally import `resource`, resolve available shells (`bash`/`pwsh`/`cmd`) instead of hardcoding `/bin/bash`, and defensively optional-chain provider metadata (`provider?.displayName`).
  - For packaged MCP stdio execution, robustly resolve binaries (`shutil.which` + common install locations) and surface clear missing-command messages instead of raw `Errno 2`.
  - GitHub Actions caveats: do not reference `matrix` inside `jobs.<job>.if`; use `macos-14` (arm64) and `macos-15-intel` (x64); install `setuptools` on Python 3.12 runners before building `node-pty`; pass `--publish never` and `CSC_IDENTITY_AUTO_DISCOVERY=false` for unsigned builds; keep Node20-era actions updated to `@v5`.

## Extensions, Skills, MCP & Integrations

- **Extensions & Skills**: `agenticx/extensions/` (`bundle.py`, `installer.py`, `registry_hub.py`). Skills scan `~/.agenticx/skills/` plus configured `skills.preset_paths` / `skills.custom_paths`, filtered by global `skills.disabled` and per-avatar `skills_enabled`. `liteparse` tool must strictly use `LiteParseAdapter` (never fall back to raw binary text reads on PDFs) and read top-level `text` with fallback to joining `pages[*].text`.
- **Hooks**: Declarative hooks via `GET /api/hooks` (`agenticx/hooks/bundled/*/HOOK.yaml` + `agenticx/hooks/loader.py`), bridged into `agent_runtime` via `agenticx/runtime/hooks/legacy_event_bridge_hook.py` (`agent:start`/`stop`, `tool:before_call`/`after_call`).
- **MCP**:
  - Exclude `browser-use` from auto-connect; close session `mcp_hub` on session delete/expiry to avoid orphaned stdio processes contending for CDP.
  - Docker-based MCP servers depend on responsive Docker CLI and reachable container proxy settings.
  - ClawHub API base is `clawhub.ai/api` (download flow: `/v1/packages/.../versions` -> `/v1/versions/{ver}` -> `/v1/download`).
- **IM & Local Bridge**:
  - Feishu long-connection (`agenticx/gateway/feishu_longconn.py`, bindings in `~/.agenticx/feishu_binding.json`, port/token discovered from `~/.agenticx/serve.port` and `serve.token`): bypass system proxies for localhost via `httpx.AsyncHTTPTransport()`.
  - WeChat iLink (`packaging/wechat-sidecar/` Go module + `agenticx/gateway/adapters/wechat_ilink.py`): do not commit compiled sidecar binaries (build via `make build`); bypass proxies (`--noproxy '*'`) when probing localhost ports.
  - Local CC Bridge (`agenticx/cc_bridge/`, CLI `agx cc-bridge serve`, tools `cc_bridge_*` in `STUDIO_TOOLS`): Desktop UI mode handling lives in `desktop/src/utils/cc-bridge-ui.ts` (`headless` must not auto-attach PTY; only `visible_tui` attaches PTY).

## Enterprise Stack (`enterprise/`)

- **Local Startup**: Use `enterprise/scripts/start-dev-with-infra.sh` (starts Postgres/Redis via docker-compose, then `web-portal:3000` and `admin-console:3001`) or `enterprise/scripts/start-dev.sh` (`--all` includes `customers/*`). Manual `turbo run dev` requires exporting `AUTH_JWT_PRIVATE_KEY` / `AUTH_JWT_PUBLIC_KEY` from `*_FILE`.
- **Persistence & Runtime Config**:
  - IAM, chat history, token usage, policy rules, and gateway audit (`gateway_audit_events` best-effort dual-write + append-only JSONL fallback) are backed by PostgreSQL.
  - Runtime config (`enterprise_runtime_*` tables) shares a single legacy migrator in `@agenticx/iam-core/runtime-legacy-migrate` (`pnpm -C enterprise migrate:legacy-runtime`); keep admin, portal, and CLI aligned on this migrator.
  - Admin <-> Gateway policy sync: published (`active`) rules emit `policy-snapshot.json` under `enterprise/.runtime/admin/`; ensure `enterprise/apps/gateway` resolves the exact same `.runtime` path.
  - `enterprise/apps/gateway` calls upstream OpenAI-compatible providers directly via Go `net/http` (`OpenAICompatibleProvider`), independent of the Python `litellm` stack.
- **Enterprise UI (`@agenticx/ui`)**:
  - Design tokens live in `enterprise/packages/ui/src/themes/base.css` (Tailwind v4 + OKLCH tokens + 3-state `system/dark/light` via `useUiTheme`). Do not add `textarea` to global `focus-visible` ring rules if borderless chat inputs manage focus on their outer container.
  - Common library traps: `@radix-ui/react-dialog` requires a `DialogTitle` inside `DialogContent` (use `sr-only` for command palettes); pass explicit `key` on `<React.Fragment>` inside `.map()`; recharts v3 `tick` expects `{ fill, fontSize }`.
- **OIDC SSO**: Configured via `NEXT_PUBLIC_SSO_PROVIDERS` (`id:Label` list) and per-provider env vars (`enterprise/apps/*/src/app/api/auth/sso/oidc/start/route.ts`). Always fully restart Next.js processes after changing SSO env vars.

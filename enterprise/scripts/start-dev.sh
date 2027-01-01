#!/usr/bin/env bash
# 本机一条命令拉起：gateway + web-portal + admin-console
# 前置：已执行 scripts/bootstrap.sh 至少一次，存在 .env.local + .local-secrets/*.pem
#
# 默认只拉起 enterprise 的 2 个 Next 应用（web-portal + admin-console）。
# 如需同时拉起 customers/*（如 hechuang）请加 --all。
# Ctrl+C 会清理所有子进程。
#
# 用法：
#   bash scripts/start-dev.sh              # 仅 enterprise（推荐日常）
#   bash scripts/start-dev.sh --all        # enterprise + customers/*
#   bash scripts/start-dev.sh --ui=stream  # 关闭 Turbo TUI，输出纯日志
#   bash scripts/start-dev.sh --webpack    # Next 不用 Turbopack（本机卡死/Failed to fetch 时用）
#   bash scripts/start-dev.sh -h           # 帮助

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENTERPRISE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ENV_FILE="$ENTERPRISE_DIR/.env.local"
# shellcheck source=lib/logging.sh
source "$SCRIPT_DIR/lib/logging.sh"

ALL_APPS=0
TURBO_UI="tui"
USE_WEBPACK=0
WITH_AGENT_RUNTIME="${AGX_START_AGENT_RUNTIME:-0}"

print_help() {
  cat <<'EOF'
start-dev.sh — 本机启动 enterprise 一条命令

用法：
  bash scripts/start-dev.sh [选项]

选项：
  --all                 同时拉起 customers/* 的客户 app（默认仅 enterprise）
  --ui=tui | --ui=stream
                        Turbo UI 模式：tui（默认，可上下键切任务）
                        或 stream（无交互，纯日志滚动，方便看 Ctrl+C 与日志）
  --webpack             Next 走 webpack（package.json 的 dev:webpack），不用 --turbopack。
                        本机出现「加载很久 → Failed to fetch」、next-server CPU 长期很高时可试。
  --with-agent-runtime  同时拉起托管运行时 agent-runtime（:8092，需本机 Python 已安装 agenticx 与 apps/agent-runtime/requirements.txt）
  -h, --help            显示本帮助

端口：
  web-portal     http://localhost:3000
  admin-console  http://localhost:3001
  gateway        http://localhost:8088/healthz
  agent-runtime  http://localhost:8092/healthz（--with-agent-runtime 时）
  (--all 时) customer-hechuang portal  :3100
  (--all 时) customer-hechuang admin   :3101
EOF
}

for arg in "$@"; do
  case "$arg" in
    --all) ALL_APPS=1 ;;
    --ui=tui) TURBO_UI="tui" ;;
    --ui=stream) TURBO_UI="stream" ;;
    --webpack) USE_WEBPACK=1 ;;
    --with-agent-runtime) WITH_AGENT_RUNTIME=1 ;;
    -h|--help) print_help; exit 0 ;;
    *) echo "[start-dev] 未知参数: $arg (可用 --help 查看)" >&2; exit 2 ;;
  esac
done

if [ ! -f "$ENV_FILE" ]; then
  echo "[start-dev] $ENV_FILE 不存在，先运行：bash scripts/bootstrap.sh" >&2
  exit 1
fi

# 1) 载入 .env.local
# Parent (start-dev-with-infra --db=...) may pin dialect/URL via AGX_INFRA_*;
# re-apply after source so stale .env.local postgres URL cannot win.
_INFRA_DIALECT="${AGX_INFRA_DATABASE_DIALECT:-}"
_INFRA_URL="${AGX_INFRA_DATABASE_URL:-}"
set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a
if [ -n "$_INFRA_DIALECT" ] && [ -n "$_INFRA_URL" ]; then
  export DATABASE_DIALECT="$_INFRA_DIALECT"
  export DATABASE_URL="$_INFRA_URL"
  echo "[start-dev] honor infra pin: DATABASE_DIALECT=$DATABASE_DIALECT"
fi
unset _INFRA_DIALECT _INFRA_URL

# curl 会把 127.0.0.1 送进 http_proxy/all_proxy（Clash）；Go 默认豁免 loopback，但
# 脚本内所有本机探活/子进程 curl 仍依赖 NO_PROXY，否则 wait_for_http 会永久挂起。
_no_proxy_local="127.0.0.1,localhost,::1"
if [ -n "${NO_PROXY:-}${no_proxy:-}" ]; then
  export NO_PROXY="${NO_PROXY:-${no_proxy}},${_no_proxy_local}"
else
  export NO_PROXY="${_no_proxy_local}"
fi
export no_proxy="$NO_PROXY"

# Infer / default DATABASE_DIALECT from URL when unset.
if [ -z "${DATABASE_DIALECT:-}" ]; then
  case "${DATABASE_URL:-}" in
    mysql://*) export DATABASE_DIALECT=mysql ;;
    postgres://*|postgresql://*) export DATABASE_DIALECT=postgresql ;;
    *) export DATABASE_DIALECT=postgresql ;;
  esac
fi

if [ -z "${DATABASE_URL:-}" ]; then
  if [ "$DATABASE_DIALECT" = "mysql" ]; then
    export DATABASE_URL='mysql://agenticx:agenticx@127.0.0.1:3306/agenticx'
  else
    export DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:5432/agenticx'
  fi
  echo "[start-dev] DATABASE_URL 未设置，回退到默认本地地址: $DATABASE_URL"
fi

# Fail-fast on dialect/URL scheme mismatch (same contract as iam-core / gateway).
case "$DATABASE_URL" in
  mysql://*)
    if [ "$DATABASE_DIALECT" != "mysql" ]; then
      echo "[start-dev] DATABASE_DIALECT=$DATABASE_DIALECT 与 DATABASE_URL=mysql:// 冲突" >&2
      exit 1
    fi
    ;;
  postgres://*|postgresql://*)
    if [ "$DATABASE_DIALECT" != "postgresql" ]; then
      echo "[start-dev] DATABASE_DIALECT=$DATABASE_DIALECT 与 DATABASE_URL=postgres(ql):// 冲突" >&2
      echo "          若要用 MySQL：bash scripts/bootstrap.sh --db=mysql 或改 .env.local" >&2
      exit 1
    fi
    ;;
esac

# 2) PEM -> 环境变量（PEM 多行不能直接写进 .env.local）
if [ -n "${AUTH_JWT_PRIVATE_KEY_FILE:-}" ] && [ -f "$AUTH_JWT_PRIVATE_KEY_FILE" ]; then
  AUTH_JWT_PRIVATE_KEY="$(cat "$AUTH_JWT_PRIVATE_KEY_FILE")"; export AUTH_JWT_PRIVATE_KEY
fi
if [ -n "${AUTH_JWT_PUBLIC_KEY_FILE:-}" ] && [ -f "$AUTH_JWT_PUBLIC_KEY_FILE" ]; then
  AUTH_JWT_PUBLIC_KEY="$(cat "$AUTH_JWT_PUBLIC_KEY_FILE")"; export AUTH_JWT_PUBLIC_KEY
fi

# 3) Gateway internal token（与 admin internal API 共用，不落盘到 .env.local 明文）
if [ -n "${GATEWAY_INTERNAL_TOKEN_FILE:-}" ] && [ -f "$GATEWAY_INTERNAL_TOKEN_FILE" ]; then
  GATEWAY_INTERNAL_TOKEN="$(cat "$GATEWAY_INTERNAL_TOKEN_FILE")"; export GATEWAY_INTERNAL_TOKEN
elif [ -n "${GATEWAY_INTERNAL_TOKEN:-}" ]; then
  export GATEWAY_INTERNAL_TOKEN
fi

if [ -z "${AUTH_JWT_PRIVATE_KEY:-}" ] || [ -z "${AUTH_JWT_PUBLIC_KEY:-}" ]; then
  echo "[start-dev] 缺少 AUTH_JWT_PRIVATE_KEY / AUTH_JWT_PUBLIC_KEY，请检查 .env.local 与 .local-secrets/" >&2
  exit 1
fi

if [ -z "${GATEWAY_INTERNAL_TOKEN:-}" ] || [ -z "${GATEWAY_REMOTE_PROVIDERS_URL:-}" ]; then
  echo "[start-dev] 警告：未配置 GATEWAY_INTERNAL_TOKEN（或 GATEWAY_INTERNAL_TOKEN_FILE）/ GATEWAY_REMOTE_PROVIDERS_URL；" >&2
  echo "          gateway 将无法从 admin PG 读取模型厂商配置（前台聊天会回退 mock）。" >&2
  echo "          请重新运行：bash scripts/bootstrap.sh" >&2
fi

# 早期 bootstrap 生成的 .env.local 没有预算快照地址，管理台保存的预算到不了 gateway。
if [ -z "${GATEWAY_REMOTE_BUDGET_CONFIG_URL:-}" ] && [ -n "${GATEWAY_REMOTE_PROVIDERS_URL:-}" ]; then
  export GATEWAY_REMOTE_BUDGET_CONFIG_URL="${GATEWAY_REMOTE_PROVIDERS_URL%/api/internal/providers}/api/internal/budget-snapshot"
fi

if [ -z "${GATEWAY_ADMIN_HEARTBEAT_URL:-}" ] && [ -n "${GATEWAY_REMOTE_PROVIDERS_URL:-}" ]; then
  export GATEWAY_ADMIN_HEARTBEAT_URL="${GATEWAY_REMOTE_PROVIDERS_URL%/api/internal/providers}/api/internal/gateway-heartbeat"
fi

# 早期 bootstrap 生成的 .env.local 没有虚拟模型快照地址，管理台保存的虚拟模型到不了 gateway。
if [ -z "${GATEWAY_REMOTE_VIRTUAL_MODELS_URL:-}" ] && [ -n "${GATEWAY_REMOTE_PROVIDERS_URL:-}" ]; then
  export GATEWAY_REMOTE_VIRTUAL_MODELS_URL="${GATEWAY_REMOTE_PROVIDERS_URL%/api/internal/providers}/api/internal/virtual-models"
fi

# 早期 bootstrap 生成的 .env.local 没有外部签发方快照地址，管理台保存的信任来源到不了 gateway。
if [ -z "${GATEWAY_REMOTE_EXTERNAL_ISSUERS_URL:-}" ] && [ -n "${GATEWAY_REMOTE_PROVIDERS_URL:-}" ]; then
  export GATEWAY_REMOTE_EXTERNAL_ISSUERS_URL="${GATEWAY_REMOTE_PROVIDERS_URL%/api/internal/providers}/api/internal/external-issuers-snapshot"
fi

# 授权版本快照地址（ED-132）：网关按 azv 强校验在途 Bearer，缺省由 providers 地址同根派生。
if [ -z "${GATEWAY_REMOTE_AUTHZ_EPOCHS_URL:-}" ] && [ -n "${GATEWAY_REMOTE_PROVIDERS_URL:-}" ]; then
  export GATEWAY_REMOTE_AUTHZ_EPOCHS_URL="${GATEWAY_REMOTE_PROVIDERS_URL%/api/internal/providers}/api/internal/authz-epochs-snapshot"
fi

# 托管智能体凭证库主密钥（本地开发自动生成；生产由部署方注入 MA_VAULT_MASTER_KEY / _FILE）。
if [ -z "${MA_VAULT_MASTER_KEY:-}" ] && [ -z "${MA_VAULT_MASTER_KEY_FILE:-}" ]; then
  mkdir -p "$ENTERPRISE_DIR/.local-secrets"
  export MA_VAULT_MASTER_KEY_FILE="$ENTERPRISE_DIR/.local-secrets/ma_vault_master.key"
  if [ ! -s "$MA_VAULT_MASTER_KEY_FILE" ]; then
    openssl rand -base64 48 | tr -d '\n' > "$MA_VAULT_MASTER_KEY_FILE"
    chmod 600 "$MA_VAULT_MASTER_KEY_FILE"
    echo "[start-dev] generated $MA_VAULT_MASTER_KEY_FILE"
  fi
fi

# 3) 可选自动迁移：仅本地 DB 默认开启，避免共享库被意外改 schema。
AUTO_MIGRATE="${AGX_AUTO_DB_MIGRATE:-1}"
if [[ "$AUTO_MIGRATE" = "1" ]]; then
  if [[ "$DATABASE_URL" == *"127.0.0.1"* || "$DATABASE_URL" == *"localhost"* ]]; then
    MIGRATE_LOG="$(agx_new_log_file db-migrate)"
    echo "[start-dev] running local database migrations (log: $MIGRATE_LOG) ..."
    (
      cd "$ENTERPRISE_DIR"
      agx_run_with_log "db:migrate" "$MIGRATE_LOG" \
        pnpm --filter @agenticx/db-schema db:migrate
      agx_run_with_log "migrate:legacy-runtime" "$MIGRATE_LOG" \
        pnpm migrate:legacy-runtime
      agx_run_with_log "ma:backfill-agent-versions" "$MIGRATE_LOG" \
        pnpm ma:backfill-agent-versions
    )
  else
    echo "[start-dev] skip auto migration (non-local DATABASE_URL)."
  fi
else
  echo "[start-dev] skip auto migration (AGX_AUTO_DB_MIGRATE=$AUTO_MIGRATE)."
fi

# 3.5) 托管运行时准备（仅 --with-agent-runtime）：内部 token 与本地开发 PAT。
REPO_ROOT="$(cd "$ENTERPRISE_DIR/.." && pwd)"
if [ "$WITH_AGENT_RUNTIME" = "1" ]; then
  SECRETS_DIR="$ENTERPRISE_DIR/.local-secrets"
  mkdir -p "$SECRETS_DIR"
  if [ -z "${MA_INTERNAL_TOKEN_FILE:-}" ] && [ -z "${MA_INTERNAL_TOKEN:-}" ]; then
    export MA_INTERNAL_TOKEN_FILE="$SECRETS_DIR/ma_internal.token"
  fi
  if [ -n "${MA_INTERNAL_TOKEN_FILE:-}" ] && [ ! -s "$MA_INTERNAL_TOKEN_FILE" ]; then
    openssl rand -hex 16 > "$MA_INTERNAL_TOKEN_FILE"
    chmod 600 "$MA_INTERNAL_TOKEN_FILE"
    echo "[start-dev] generated $MA_INTERNAL_TOKEN_FILE"
  fi
  : "${MA_RUNTIME_GATEWAY_TOKEN_FILE:=$SECRETS_DIR/ma_runtime_gateway.pat}"
  : "${MA_RUNTIME_SERVICE_TOKEN_FILE:=$SECRETS_DIR/ma_portal_service.pat}"
  export MA_RUNTIME_GATEWAY_TOKEN_FILE MA_RUNTIME_SERVICE_TOKEN_FILE
  : "${MA_RUNTIME_URL:=http://127.0.0.1:8092}"
  export MA_RUNTIME_URL
  if [ ! -s "$MA_RUNTIME_GATEWAY_TOKEN_FILE" ] || [ ! -s "$MA_RUNTIME_SERVICE_TOKEN_FILE" ]; then
    ( cd "$ENTERPRISE_DIR" && pnpm ma:provision-dev-tokens ) || echo "[start-dev] 警告：ma:provision-dev-tokens 失败，agent-runtime 将无法调用网关" >&2
  fi
fi

# 4) 子进程管理（Ctrl+C 须能一次退出；turbo/next 会起多层子进程，只 kill 父 PID 不够）
PIDS=()
SHUTTING_DOWN=0

kill_process_tree() {
  local pid="$1"
  local child
  kill -0 "$pid" 2>/dev/null || return 0
  while IFS= read -r child; do
    [ -n "$child" ] && kill_process_tree "$child"
  done < <(pgrep -P "$pid" 2>/dev/null || true)
  kill -TERM "$pid" 2>/dev/null || true
}

force_kill_process_tree() {
  local pid="$1"
  local child
  kill -0 "$pid" 2>/dev/null || return 0
  while IFS= read -r child; do
    [ -n "$child" ] && force_kill_process_tree "$child"
  done < <(pgrep -P "$pid" 2>/dev/null || true)
  kill -KILL "$pid" 2>/dev/null || true
}

cleanup() {
  if [ "$SHUTTING_DOWN" -eq 1 ]; then
    for pid in "${PIDS[@]:-}"; do
      force_kill_process_tree "$pid"
    done
    exit 130
  fi
  SHUTTING_DOWN=1
  trap - INT TERM EXIT
  echo
  echo "[start-dev] stopping services... (再按一次 Ctrl+C 强制结束)"
  for pid in "${PIDS[@]:-}"; do
    kill_process_tree "$pid"
  done
  sleep 0.5
  for pid in "${PIDS[@]:-}"; do
    force_kill_process_tree "$pid"
  done
  wait 2>/dev/null || true
  exit 130
}
trap cleanup INT TERM

wait_for_http() {
  local label="$1"
  local url="$2"
  local max_attempts="${3:-60}"
  # 本机探活必须绕过代理：shell 常设 http_proxy/all_proxy=Clash(:7897)，
  # 且 NO_PROXY 为空时 curl 会把 127.0.0.1 也送进代理，无 -m 时会永久挂起，
  # 导致永远走不到后面的 gateway boot（admin 已就绪却仍 502）。
  for i in $(seq 1 "$max_attempts"); do
    if curl -fsS --noproxy '*' -m 2 "$url" >/dev/null 2>&1; then
      echo "[start-dev] $label ready"
      return 0
    fi
    sleep 1
  done
  echo "[start-dev] $label not ready after ${max_attempts}s" >&2
  return 1
}

# 5) 先拉起 Next 应用（gateway 依赖 admin internal API，须 admin 就绪后再启 gateway）
# 用 pnpm --parallel + --filter，不用 turbo run dev：本机若 clone 了 customers/*，
# pnpm workspace 会链到 enterprise 目录外，turbo 2.9+ discovery 会直接失败。
PNPM_DEV_FILTERS=(
  --filter=@agenticx/app-web-portal
  --filter=@agenticx/app-admin-console
)
if [ "$ALL_APPS" -eq 0 ]; then
  SCOPE="enterprise only (web-portal :3000 + admin-console :3001)"
else
  PNPM_DEV_FILTERS+=(
    --filter=@customer-hechuang/portal
    --filter=@customer-hechuang/admin
  )
  SCOPE="ALL workspace apps (enterprise + customers/*)"
fi

NEXT_DEV_SCRIPT="dev"
if [ "$USE_WEBPACK" -eq 1 ]; then
  NEXT_DEV_SCRIPT="dev:webpack"
fi

echo "[start-dev] booting Next apps → $SCOPE (script=$NEXT_DEV_SCRIPT)"
if [ "$USE_WEBPACK" -eq 1 ]; then
  echo "[start-dev] Next bundler: webpack（已跳过 --turbopack）"
fi
if [ "$TURBO_UI" = "tui" ]; then
  echo "[start-dev] 提示：pnpm parallel 无 Turbo TUI；要看纯日志可加 --ui=stream（行为相同）。"
fi
(
  cd "$ENTERPRISE_DIR"
  exec pnpm "${PNPM_DEV_FILTERS[@]}" --parallel "$NEXT_DEV_SCRIPT"
) &
PIDS+=("$!")

# 根路径 / 会 307 重定向，curl -f 可能判失败；用稳定 200 页面探活
wait_for_http "admin-console" "http://127.0.0.1:3001/login" 90 || true
wait_for_http "web-portal" "http://127.0.0.1:3000/auth" 90 || true

# 6) admin 就绪后再拉起 gateway（避免 policy/providers 远程拉取 connection refused）
# Go 访问 https 上游时优先读 HTTP_PROXY/HTTPS_PROXY（大写）。macOS/Clash 常把大写指到
# 7890、shell 小写指到 7897，导致 proxyconnect 127.0.0.1:7890 connection refused。
# 仅对 gateway 子进程去掉失效的大写代理，保留小写 http_proxy/https_proxy（7897）。
if ! command -v go >/dev/null 2>&1; then
  echo "[start-dev] 错误：未找到 go（PATH=$PATH）。gateway 无法启动，请安装 Go 或把 go 加入 PATH。" >&2
else
  if lsof -nP -iTCP:8088 -sTCP:LISTEN >/dev/null 2>&1; then
    echo "[start-dev] 警告：:8088 已被占用，跳过启动新 gateway；若这不是本脚本拉起的进程，请先释放端口。" >&2
    lsof -nP -iTCP:8088 -sTCP:LISTEN >&2 || true
  else
    echo "[start-dev] booting gateway (:8088) ..."
    (
      cd "$ENTERPRISE_DIR/apps/gateway"
      exec env -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY go run ./cmd/gateway
    ) &
    PIDS+=("$!")
  fi
fi

if ! wait_for_http "gateway" "${GATEWAY_BASE_URL:-http://127.0.0.1:8088}/healthz" 45; then
  echo "[start-dev] 警告：gateway 未在 45s 内就绪，前台聊天会报 Gateway request failed。" >&2
  echo "[start-dev] 请检查上方 gateway 日志（常见：admin internal 401 / 端口占用 / go 不在 PATH）。" >&2
  echo "[start-dev] 手动探活：curl --noproxy '*' http://127.0.0.1:8088/healthz" >&2
fi

# 7) 可选：托管运行时（Python）。HOME 必须指向隔离目录，避免读写开发者自己的 ~/.agenticx。
if [ "$WITH_AGENT_RUNTIME" = "1" ]; then
  AGX_PYTHON="${AGX_PYTHON:-python3}"
  RT_HOME="$ENTERPRISE_DIR/.runtime/agent-runtime/home"
  mkdir -p "$RT_HOME"
  if ! "$AGX_PYTHON" -c "import agenticx, sqlalchemy, asyncpg, psycopg2" >/dev/null 2>&1; then
    echo "[start-dev] 警告：$AGX_PYTHON 缺少 agenticx / sqlalchemy / asyncpg / psycopg2，跳过 agent-runtime。" >&2
    echo "          先执行：pip install -e . && pip install -r enterprise/apps/agent-runtime/requirements.txt" >&2
  elif lsof -nP -iTCP:8092 -sTCP:LISTEN >/dev/null 2>&1; then
    echo "[start-dev] 警告：:8092 已被占用，跳过启动 agent-runtime。" >&2
  else
    case "$(uname -s)" in
      Darwin) _rt_sandbox="${MA_RUNTIME_COMMAND_SANDBOX:-required}" ;;
      *) _rt_sandbox="${MA_RUNTIME_COMMAND_SANDBOX:-best_effort}" ;;
    esac
    echo "[start-dev] booting agent-runtime (:8092, sandbox=$_rt_sandbox) ..."
    (
      cd "$ENTERPRISE_DIR/apps/agent-runtime"
      exec env -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u http_proxy -u https_proxy -u all_proxy \
        HOME="$RT_HOME" MA_RUNTIME_HOME="$RT_HOME" \
        PYTHONPATH="$REPO_ROOT:$ENTERPRISE_DIR/apps/agent-runtime" \
        MA_RUNTIME_ADMIN_URL="${MA_RUNTIME_ADMIN_URL:-http://127.0.0.1:3001}" \
        MA_RUNTIME_GATEWAY_URL="${MA_RUNTIME_GATEWAY_URL:-${GATEWAY_BASE_URL:-http://127.0.0.1:8088}/v1}" \
        MA_RUNTIME_COMMAND_SANDBOX="$_rt_sandbox" \
        "$AGX_PYTHON" -m uvicorn ma_agent_runtime.app:create_app --factory --host 127.0.0.1 --port 8092
    ) &
    PIDS+=("$!")
    wait_for_http "agent-runtime" "http://127.0.0.1:8092/healthz" 60 || \
      echo "[start-dev] 警告：agent-runtime 未在 60s 内就绪，查看上方日志（常见：MA_INTERNAL_TOKEN / 网关 PAT 缺失、沙箱探测失败）。" >&2
  fi
fi

echo
echo "[start-dev] all services launching. Ctrl+C 结束（约 1s 内退出；卡住可再按一次强制杀进程树）。"
echo "  - web-portal    http://localhost:3000"
echo "  - admin-console http://localhost:3001"
echo "  - gateway       ${GATEWAY_BASE_URL:-http://127.0.0.1:8088}/healthz"
if [ "$WITH_AGENT_RUNTIME" = "1" ]; then echo "  - agent-runtime http://localhost:8092/healthz"; fi
if [ -n "${GATEWAY_REMOTE_PROVIDERS_URL:-}" ]; then
  echo "    providers ← ${GATEWAY_REMOTE_PROVIDERS_URL}"
fi
if [ "$ALL_APPS" -eq 1 ]; then
  echo "  - hechuang portal  http://localhost:3100"
  echo "  - hechuang admin   http://localhost:3101"
fi
echo "  (UI: $TURBO_UI)  ← 默认 tui 可上下键切任务；卡顿可改 --ui=stream"
wait

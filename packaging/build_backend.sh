#!/usr/bin/env bash
# Build PyInstaller agx-server binary for one macOS architecture.
# Usage: packaging/build_backend.sh [arm64|x64]
# Author: Damon Li

set -euo pipefail

ARCH="${1:-arm64}"
if [[ "$ARCH" != "arm64" && "$ARCH" != "x64" ]]; then
  echo "Usage: $0 [arm64|x64]"
  exit 1
fi

pick_python() {
  if [[ -n "${AGX_PACKAGING_PYTHON:-}" ]]; then
    if [[ -x "${AGX_PACKAGING_PYTHON}" ]] || command -v "${AGX_PACKAGING_PYTHON}" >/dev/null 2>&1; then
      echo "${AGX_PACKAGING_PYTHON}"
      return 0
    fi
    echo "✗ AGX_PACKAGING_PYTHON is set but not usable: ${AGX_PACKAGING_PYTHON}" >&2
    return 1
  fi
  for c in python3.13 python3.12 python3.11 python3; do
    if command -v "$c" &>/dev/null; then
      if "$c" -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)" 2>/dev/null; then
        echo "$c"
        return 0
      fi
    fi
  done
  return 1
}

PYTHON_BIN="$(pick_python)" || {
  echo "✗ Need Python >= 3.11 on PATH (e.g. python3.12). Got: $(command -v python3 || true)"
  exit 1
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DIST_DIR="$SCRIPT_DIR/dist/$ARCH"
WORK_DIR="$SCRIPT_DIR/build/$ARCH"
PY_DIR="$SCRIPT_DIR/pyinstaller"
VENV="$SCRIPT_DIR/.venv-packaging"

echo "=== Building agx-server for $ARCH ==="

if [[ ! -x "$VENV/bin/python" ]]; then
  "$PYTHON_BIN" -m venv "$VENV"
fi
VPY="$VENV/bin/python"
VPIP="$VENV/bin/pip"

"$VPIP" install -q -U pip
"$VPIP" install -q pyinstaller
# Non-editable install so PyInstaller sees a real site-packages tree (editable can miss subpackages).
# Use the `desktop-runtime` extras so the bundled exe ships with PDF / Office
# readers and numpy (issue #10: "Document ingestion fails for PDF files").
"$VPIP" uninstall -y agenticx 2>/dev/null || true
"$VPIP" install -q "${PROJECT_ROOT}[desktop-runtime]"
"$VPY" - <<'PY'
import importlib
import sys

required = ("chromadb", "onnxruntime", "numpy")
missing = []
for name in required:
    try:
        importlib.import_module(name)
    except Exception:
        missing.append(name)
pdf_ok = False
for pdf_mod in ("fitz", "pypdf"):
    try:
        importlib.import_module(pdf_mod)
        pdf_ok = True
        break
    except Exception:
        pass
if not pdf_ok:
    missing.append("pdf (fitz or pypdf)")

if missing:
    print(f"✗ Missing desktop-runtime deps in packaging venv: {', '.join(missing)}")
    sys.exit(1)

print("✓ desktop-runtime dependency import check passed")
PY

cd "$PY_DIR"

# 清理旧产物：onefile 时代的单文件 agx-server 与 onedir 目录同名冲突
rm -rf "$DIST_DIR/agx-server"

"$VPY" -m PyInstaller agx_serve.spec \
  --distpath "$DIST_DIR" \
  --workpath "$WORK_DIR" \
  --clean \
  --noconfirm

# onedir 产物：dist/<arch>/agx-server/agx-server（可执行）+ _internal/（依赖）
BINARY="$DIST_DIR/agx-server/agx-server"
if [[ ! -x "$BINARY" ]]; then
  echo "✗ Expected binary not found or not executable: $BINARY"
  exit 1
fi
if [[ ! -d "$DIST_DIR/agx-server/_internal" ]]; then
  echo "✗ Expected onedir _internal/ not found: $DIST_DIR/agx-server/_internal"
  exit 1
fi

echo "=== Built: $BINARY ($(du -sh "$DIST_DIR/agx-server" | cut -f1) onedir bundle) ==="

echo "=== Bundled runtime dependency check ==="
"$BINARY" --check-desktop-runtime

echo "=== Smoke test ==="
FREE_PORT="$("$VPY" -c "import socket; s=socket.socket(); s.bind(('127.0.0.1',0)); p=s.getsockname()[1]; s.close(); print(p)")"
# The server fails closed without a desktop token; give this loopback
# smoke test its own throwaway token and present it on the probe call.
SMOKE_TOKEN="$(head -c 24 /dev/urandom | base64 | tr -d '/+=\n' | cut -c1-32)"
AGX_DESKTOP_TOKEN="$SMOKE_TOKEN" "$BINARY" --host 127.0.0.1 --port "$FREE_PORT" &
PID=$!
cleanup() {
  kill "$PID" 2>/dev/null || true
  wait "$PID" 2>/dev/null || true
}
trap cleanup EXIT
CODE="000"
for _i in $(seq 1 60); do
  if ! kill -0 "$PID" 2>/dev/null; then
    echo "✗ agx-server exited early"
    exit 1
  fi
  # Avoid HTTP(S)_PROXY routing localhost through a proxy (often yields 502).
  CODE="$(curl --noproxy '*' -s -o /dev/null -w "%{http_code}" -H "x-agx-desktop-token: $SMOKE_TOKEN" "http://127.0.0.1:${FREE_PORT}/api/session" 2>/dev/null || echo "000")"
  if [[ "$CODE" == "200" ]]; then
    break
  fi
  sleep 1
done
if [[ "$CODE" != "200" ]]; then
  echo "✗ /api/session expected 200, got $CODE (after up to 60s wait)"
  exit 1
fi
echo "✓ agx-server smoke test passed"

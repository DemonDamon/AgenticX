---
module_id: packaging
module_name: 打包与发布
roots:
  - packaging
summary_schema: code-module-summaries/v1
---

# 打包与发布

## Responsibility
- 桌面端打包：PyInstaller 后端（`agx-server`）构建、macOS DMG、Windows NSIS、微信 sidecar 构建。
- CI 打包工作流的本地脚本与 spec 文件。
- 明确不负责：应用业务代码（属 `desktop`/`agenticx`）、企业端部署（属 `enterprise`）。

## Entry points and public interfaces
- `packaging/pyinstaller/agx_serve_entry.py`、`agx_serve.spec` — 后端 entry 与收集配置（含 chromadb 的 collect_all）。
- `packaging/build_backend.sh`、`build_dmg.sh` — macOS 后端/DMG 构建；`build_windows_installer.ps1` — Windows 安装包。
- `packaging/wechat-sidecar/` — 微信 iLink Go 模块（`make build` 产物不入库）。
- CI 在 `.github/workflows/build-desktop.yml`（macos-14 arm64、macos-15-intel x64；未签名构建关发现、publish never）。

## Core execution path
1. Python 后端经 PyInstaller 打成 `agx-server`，随 Electron 包分发；桌面启动时拉起本地服务（端口/令牌写 `~/.agenticx/serve.*`）。
2. Windows 默认禁用 GPU 合成、shell 可用性动态解析、provider 元数据可选链（见 AGENTS.md 打包节）。

## Data and configuration
- 签名开关 `CSC_IDENTITY_AUTO_DISCOVERY=false`（无证书构建）。

## Dependencies
- 上游：desktop 与 agenticx 源码。
- 下游：DMG/NSIS 产物、GitHub Actions。

## Tests and operations
- 构建后须全量冷启动冒烟（`agx serve` 三路由 200）再发版；二进制与 sidecar 产物不提交仓库。

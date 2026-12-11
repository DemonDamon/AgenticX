---
module_id: desktop
module_name: Desktop 应用
roots:
  - desktop
summary_schema: code-module-summaries/v1
---

# Desktop 应用

## Responsibility
- Near 桌面应用（Electron + React + Zustand）：多窗格聊天、设置、技能/MCP 市场、工作区终端、焦点模式语音。
- Electron 主进程负责窗口生命周期、IPC、主进程代理请求（undici 显式 fetch）与 node-pty 终端。
- 明确不负责：后端推理（属 `studio`+`runtime`，桌面内嵌后端由打包产物提供）。

## Entry points and public interfaces
- `desktop/electron/main.ts`（主进程入口；改动后须重新编译 `dist-electron/` 并全量重启 Electron）。
- `desktop/electron/proxy-fetch.ts` — 主进程出站请求走 `undici` 显式 `proxyAwareFetch`（Electron 的 fetch 忽略 dispatcher）；`undici` 锁定 `^6.x`（7+ 在 Electron34/Node20 崩溃）。
- `desktop/src/App.tsx` — 渲染主入口；`src/chat/`（窗格与消息）、`src/components/`（设置面板等）、`src/utils/`（模型视觉判定 `model-vision.ts`、cc-bridge UI 形态）。
- 开发端口 Vite 5713（`strictPort`），三处对齐：`vite.config.ts`、`electron/main.ts`、`scripts/wait-and-electron.mjs`。

## Core execution path
1. 启动拉起内嵌 `agx serve`（打包）或连本地开发服务；渲染层经 REST/SSE 与 studio 通信。
2. 聊天窗格状态（模型选择、会话绑定）按窗格/会话维度持久化到本地存储。

## Data and configuration
- 窗口尺寸/位置持久化；主题三态（深色/暗灰/浅色）走 CSS 变量；设置写入 `~/.agenticx/config.yaml`。

## Dependencies
- 上游：用户交互。
- 下游：studio 后端、本地终端（node-pty，Electron 版本升级后须 `@electron/rebuild`）、系统语音（OpenAI Realtime / 豆包 WS）。

## Tests and operations
- 渲染与组件测试以 `desktop/src` 内 `*.test.*` 为准；改主进程后完整重启应用验证（重载渲染层不会更新主进程 handler）。

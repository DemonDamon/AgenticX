# Code Scanning 254 条告警清零（真修 + 分组 dismiss）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1（同一会话规划与实施）

## 背景与证据

- GitHub Code Scanning open = 254（critical 6 / high 168 / medium 80），97 文件，HEAD df851e039 与告警提交一致。
- 大头：py/path-injection 82、py/stack-trace-exposure 79、ReDoS 家族 37、sanitization 家族 ~30。
- 抽样核查：stack-trace 无 `format_exc` 外泄，均为 `logger.warning` 后返回 `str(exc)`，且在桌面 token + localhost 后；path 多处有自定义校验器（`require_safe_session_id`、`validate_ledger_id`、edge-agent `ResolvePath` 的 Rel 前缀校验），CodeQL 不识别；本地智能体工具的 SSRF/路径/命令能力为产品设计。

## FR

- FR-1 真修 A 档：企微 XML 解析拒绝 DOCTYPE/ENTITY；CodeBuddy auth 临时文件 0600 创建；doubao/TerminalEmbed 随机兜底改 Web Crypto；mem0 telemetry md5 声明 `usedforsecurity=False`。
- FR-2 分组 dismiss：误报（已有 sanitizer/非安全用途/argv 无 shell/脱敏后日志）标 `false_positive`；设计如此（本地桌面 token 后详细错误、本地智能体文件/命令/URL 能力、ReDoS 接受风险）标 `wont_fix`；每组附具体理由。
- FR-3 复扫验证：push main 触发 CodeQL，确认真修自动 fixed、其余 dismiss 后 open=0；新增问题不得被静默关闭（CodeQL 配置不删 query、不关扫描）。

## AC

- AC-1 `_parse_xml_safely` 拒绝含 DOCTYPE 的输入、正常 XML 可解析（已手动验证）。
- AC-2 `tests/test_codebuddy_oauth_login.py`、`tests/test_mem0_memory.py` 通过；desktop 两编辑文件 tsc 无新增错误。
- AC-3 CodeQL 复扫后 GitHub open alerts = 0（dismissed 附理由可审计）。

## Out of scope

- 不改桌面端详细错误 UX（不把 `str(exc)` 全替换为通用错误）。
- 不关闭 CodeQL workflow、不删除任何 query；不处理 Dependabot 告警。
- server.py 仅通过 dismiss 处理已有告警，不做结构改动（遵守 server.py 冷启动门禁）。

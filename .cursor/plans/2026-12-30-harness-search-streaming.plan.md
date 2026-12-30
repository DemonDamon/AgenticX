# Harness 搜索展示与流式放行修复

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1（本会话直接实施，跨栈小改动）

## 背景与根因

- 原生 runtime 的 `web_search` 结果经 `WebSearchService.format_results`（标题/URL/摘要）返回，并经 `queue_web_search_batch` 生成结构化 references，前端精确匹配 `web_search` 后渲染引用卡与工具卡 URL。
- Claude Code harness 路径三层丢数据：`stream_json_text.iter_raw_tool_progress` 只产出工具 id/name/状态；`cc_bridge`/`wb_bridge` 的 `drain_midturn_stream_items` 只透出 kind/id/name/is_error；Studio `_midturn_item_to_sse` 把 `arguments` 写死 `{}`、`result` 写死 `"ok"`，且前端白名单与标题格式化只认精确 `web_search`/`bocha_web_search`，不认 `WebSearch` 与 `mcp__<server>__<tool>`。
- 流式：`VisibleTextTracker` 在 `released=False` 时吞掉全部 `text_delta`，只在 `</think>`、完整 assistant block 或 `content_block_stop` 时整段放行；无 thinking 块的模型只有一个 text block，delta 被憋到块结束才整段下发。

## In scope

- FR-1 后端透传（仅搜索/网页类工具）：`agenticx/harness/stream_json_text.py` 的 `ToolProgressEvent`/`ToolProgressTracker`/`MidTurnItem` 增加 `arguments`、`result_text`、`references`；`iter_raw_tool_progress` 从 assistant `tool_use.input` 取参数、从 user `tool_result.content` 取文本与结构化结果；`extract_search_references` 解析 CC `Links: [...]` JSON、结构化 `{title,url}` 条目与裸 URL 文本；工具名归一化 `canonical_search_tool_name`（`WebSearch`/MCP 尾部含 search → `web_search`，`WebFetch` → `web_fetch`）；`ToolProgressTracker.start` 对重复 start 携带新参数时合并/发出 update 事件，`drain_midturn_items_from_lines` 同批合并到已有 tool_start 项。
- FR-2 桥与 SSE：`agenticx/cc_bridge/session_manager.py`、`agenticx/wb_bridge/session_manager.py` 的 drain 出口透出 arguments/result_text/references（存在时才带 key）；`agenticx/studio/server.py` `_midturn_item_to_sse` 搜索类工具用归一化名、透传 arguments 与截断 result_text（`_HARNESS_SEARCH_RESULT_MAX_CHARS=8000`）与 structured references，同 id 的参数 update 不再被 emitted 去重吞掉。
- FR-3 前端归一化：新增 `desktop/src/utils/search-tool-name.ts`（`canonicalSearchToolName` / `isSearchReferenceTool`，去 `mcp__server__` 前缀、大小写不敏感）；接入 `ChatPane.tsx` 两处 `SEARCH_REFERENCE_TOOLS` 判断、`turn-reference-context.ts`、`session-references.ts` 查询提取、`search-reference-sse.ts` 的 web 文本 fallback 解析（`parseWebReferencesFromToolResult`）与 `accumulateReferenceTurn`、`process-timeline-groups.ts` 与 `react-process-summary.ts` 标题格式化（按归一化名取 query）。
- FR-4 流式放行：`drain_midturn_items_from_lines` 检测到 `stream_event.content_block_start` 且 `content_block.type == "text"` 时先 `text_tracker.feed("", release=True)`，使其后 `text_delta` 逐个下发；未闭合 `<think>` 仍由 tracker 内部持有，不泄漏。

## Out of scope

- 非搜索类工具（Bash 等）的参数/结果透传维持现状（不 dump args/大结果，安全门不动）。
- visible_tui 模式的 PTY 解析、原生 runtime 的 `web_search` 行为、任何 UI 视觉重构。

## AC

- AC-1 `python -m pytest tests/test_harness_stream_json_text.py -q` 全绿：含新用例——WebSearch assistant start 携带 query、Bash 不携带；同批 stream_start+assistant start 合并为单个带参 tool_start；tool_result 的 Links JSON 解析出 references、Bash 结果无 result_text；text block start 后 delta 立即可见（无 assistant 行时 `drain_visible_stream_text` 非空）；更新既有断言中「搜索参数不外泄」的旧期望为新契约。
- AC-2 `python -m pytest tests/test_harness_usage_sse.py tests/test_harness_surface.py -q` 全绿（SSE 转发不回归）。
- AC-3 Desktop 定向测试全绿：`search-tool-name` 新增单测、`turn-reference-context.test.ts`、`search-reference-sse.test.ts`、`process-timeline-groups.test.ts`、`react-process-summary.test.ts` 中新增 WebSearch/MCP 名用例。
- AC-4 `npx tsc --noEmit`（desktop）无新增错误。

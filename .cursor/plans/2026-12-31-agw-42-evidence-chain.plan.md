# AGW-42 跨调用证据链

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw42-44-governance`，提交 `adeb9e6e4`，2026-12-31。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

一次任务里的模型、工具、审批、委派事件带上同一任务编号、父调用编号和规则/判定版本；管理台按任务看到完整过程；导出包可离线校验，删除、修改、换序、截断都能被发现，缺失事件显示为缺口而不是通过。对外只写「可发现篡改」。

## 2. 根因与证据

对应主规划 AGW-42、第 2.2 节「一次任务里模型、工具、Agent 调用串成一条可离线校验的证据链」。契约 C-01：关联字段只能来自已验证令牌或服务端生成，不接受客户端自报。

主规划原文：

- **FR-1** 模型、工具、A2A、审批、委派事件都带同一任务编号、父调用编号和规则版本。
- **FR-2** 管理台按时间和调用关系显示完整过程；正文沿用现有内容保留策略，不因此多存原文。
- **FR-3** 导出包含事件、哈希、密钥编号和签名，离线命令可校验完整性。缺失事件须显示为缺口，不能显示为通过。
- **FR-4** 定期把链头签名后写到管理员指定的独立存储，用于发现整体替换。
- **AC：** 删除、修改、换序和尾部截断分别被检出；对外只写「可发现篡改」，不写「不可篡改」。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| `Event` 有 `SessionID`、`TraceID`、`PrevChecksum`、`Checksum`，没有任务编号、父调用编号、规则版本、密钥编号 | `enterprise/apps/gateway/internal/audit/writer.go` `Event` | 55 至 120 |
| JSONL 写入用 blake2b(prev\|payload) 截 64 hex；`signature` 列存在但 PG 写入固定 `nil` | 同上 `FileWriter.Write`；`pg_writer.go` `Insert` | writer 142 至 186；pg_writer 123 至 185 |
| 链校验只重算相邻 checksum，不读独立链头，尾部截断后剩余前缀仍能通过 | `internal/alertdispatch/chaincheck.go` `VerifyAuditChain` | 57 至 109 |
| 管理台链校验按租户 `event_time,id` 排序，不是 JSONL 写入顺序 | `enterprise/features/audit/src/services/pg-store.ts` `verifyGatewayAuditChain` | 331 至 371 |
| 审计页可按 `trace_id` / `session_id` 过滤，没有按任务编号看调用树 | `admin-console/src/app/audit/audit-page.tsx` | 94 至 96 |
| 现有导出是 CSV，不含密钥编号与链头签名 | `admin-console/src/app/api/audit/export/route.ts` | 38 至 77 |
| `fillAuditCorrelation` 只补 session/trace/agent，且多数 `writeAuditEvent` 调用点未调用它 | `internal/server/trace_context.go` `fillAuditCorrelation`；`server.go` `writeAuditEvent` | trace 51 至 74；server 2131 至 2138 |
| Agent 令牌把已验证 `claims.SessionID`、`claims.TraceID` 写入身份；随后 `enrichTraceFromRequest` 可用请求头覆盖 `TraceID` | `internal/server/agent_token.go` `identityFromAgentToken`；`trace_context.go` `enrichTraceFromRequest` | agent_token 197 至 218；trace 35 至 48 |
| MCP 审计写 `mcp_tool_call`，身份已有 Session/Trace/链，未写任务编号 | `internal/mcphost/host.go` `writeToolAudit` | 327 至 366 |
| 访问规则快照版本在 loader 内存中，无 `Version()` 导出 | `internal/authz/loader.go` `snapshot.version` | 23 至 27、154 |
| 选模决策写入 `routing_policy`，无独立判定版本字段 | `internal/virtualmodel/select.go` `Decision`；`audit.Event.RoutingPolicy` | select 65 至 73；writer 110 |
| 仓库无 A2A 代理入口（检索 `a2a`/`A2A` 无命中） | `enterprise/` | 无 |
| Agent 令牌换发成功后不写审计事件 | `internal/server/agent_token.go` `handleAgentTokenExchange` | 41 至 92 |
| 托管会话事件表 `ma_session_events` 以 `session_id`+`seq` 存储，与网关审计分表 | `db-schema/src/schema/ma-sessions.ts` `maSessionEvents` | 37 至 54 |
| 审计正文只存 digest 哈希与摘要，不存完整 prompt | `audit.Digest`；`pg-store.ts` `rowToAuditEvent` | writer 122 至 127；pg-store 57 至 59 |
| 当前迁移水位 PG journal 97 条、末尾 `0097_enterprise_access_rules`；MySQL idx 71；表数 129 | `migration-inventory.test.ts`；`schema-parity.test.ts` | inventory 22 至 34；parity 57 至 58、431 |
| 网关只有 `cmd/gateway`，没有独立校验命令 | `enterprise/apps/gateway/cmd/gateway/main.go` | 全文 |

## 3. In scope / Out of scope

### In scope

- `audit.Event` 增加 `task_id`、`call_id`、`parent_call_id`、`rule_version`、`decision_version`、`key_id`、`signature`。
- 双方言给 `gateway_audit_events` 加列与 `(tenant_id, task_id, event_time)` 索引；PG `0098`、MySQL `0072`。
- 服务端为每次模型/工具/委派调用生成 `call_id`；`task_id` 只取已验证会话或服务端生成值。
- `writeAuditEvent` 与 `writeToolAudit` 统一补齐证据字段。
- Agent 令牌换发写 `delegation` 事件。审批事件字段预留，AGW-43 写入。
- A2A 无入口：事件类型常量 `a2a_call` 与字段保留，不新建代理。
- 管理台任务过程页与按 `task_id` 查询；正文仍只展示 digest。
- 证据导出 JSON 包；离线命令 `cmd/audit-verify`。
- 链头 HMAC 签名定期写入独立目录；校验读取该目录。
- 扩展 `VerifyAuditChain`：在提供链头文件时检出截断。

### Out of scope

- 宣称不可篡改、WORM 存储、外部公证处。
- 改配额账本、选模语义、`GATEWAY_CONSUMER_MODE`。
- 实现 A2A 代理（AGW-31）。
- 把 `ma_session_events` 并入哈希链；任务页可按同一 `session_id` 附带只读列表，缺行不算链通过。
- 改桌面个人模式审批。
- 策略 hold 动作（AGW-43）。
- 历史回放（AGW-44）。
- 修改 `internal/identity` 令牌签发与校验。

## 4. 契约引用

实现 C-01：`task_id`、`parent_call_id`、`rule_version`、`decision_version` 只来自已验证上下文或服务端生成。

C-01 原文：网关内部统一使用调用上下文，字段含 `tenant_id`、`user_id`、`session_id`、`trace_id`。只能来自已验证的令牌或服务端反查，不接受客户端自报。

### 4.1 事件字段

| JSON / 列 | 类型 | 来源 |
| --- | --- | --- |
| `task_id` | varchar(128) | 见 4.2 |
| `call_id` | varchar(128) | 服务端 `call_` + 16 字节 hex，每次模型调用、工具调用、委派、审批各生成一个 |
| `parent_call_id` | varchar(128) 可空 | 同一任务内上一次已写出的 `call_id`；任务首事件为空 |
| `rule_version` | varchar(128) 可空 | 访问规则 loader 当前快照 `version`；未加载则为空字符串 |
| `decision_version` | varchar(128) 可空 | 虚拟模型快照 version；非选模事件为空 |
| `key_id` | varchar(64) 可空 | 签名密钥编号，来自配置，不是密钥本身 |
| `signature` | varchar(256) 可空 | 本事件不逐条签；链头签名写在独立文件。事件行该列保持空，除非将来扩展 |

`event_type` 新增取值（字符串，不改旧值）：`delegation`、`approval`、`a2a_call`。`core-api` `AuditEventType` 同步加上这三项。

### 4.2 任务编号口径

按顺序取第一个非空值：

1. `AuthViaAgentToken == true` 时，令牌内已验证的 `SessionID`。
2. 消费者反查成功且 `ConsumerEnforced` 或反查得到的会话 id（`requestIdentity.SessionID` 在反查成功后的值）。判定：`applyConsumerAttribution` 成功写入的 session，不是请求头。
3. 否则服务端生成 `task_` + 16 字节 hex，挂在该 HTTP 请求的身份上，同一请求内后续事件复用。

禁止：把 `X-AgenticX-Session-Id`、`X-AgenticX-Trace-Id`、请求体里的 session 当作 `task_id`。这些头可以继续写入现有 `session_id`/`trace_id` 列以保持兼容，但 `task_id` 不读它们。

MCP：`Identity` 增加 `TaskID`、`CallID`、`ParentCallID`、`RuleVersion`。`toMCPIdentity` 从已盖章的 `requestIdentity` 拷贝。工具调用生成新的 `call_id`，`parent_call_id` 取该任务在本进程内最近一次 `call_id`（由 Host 按 `task_id` 记录）。

### 4.3 规则版本与判定版本

- `authz.Loader` 增加 `Version() string`，返回当前快照 version。
- 虚拟模型 loader 若已有 version 字段则读取；没有则 `decision_version` 写空，不改选模结果。
- 写入点：`writeAuditEvent` 在事件字段为空时填入。

### 4.4 导出包格式

`POST /api/audit/evidence-export`，scope `audit:export`。body 可选 `task_id`。响应 `application/json`：

```json
{
  "format": "agx-audit-evidence-v1",
  "exported_at": "2026-12-31T00:00:00Z",
  "key_id": "k1",
  "event_count": 3,
  "first_checksum": "...",
  "last_checksum": "...",
  "events": [],
  "head": {
    "last_checksum": "...",
    "event_count": 3,
    "signed_at": "...",
    "key_id": "k1",
    "signature": "..."
  }
}
```

`events` 为完整 JSONL 对象数组（含 `prev_checksum`、`checksum`、digest，不含 prompt 原文）。缺 `head` 时导出仍成功，但离线校验对截断给出 `gap` 或 `truncated`，不得 `pass`。

现有 CSV 导出保持不变。

### 4.5 离线校验命令

```text
go run ./cmd/audit-verify --bundle <export.json> --key-file <hmac.key> [--head <chain-head.json>]
```

也可 `--dir <jsonl目录> --key-file <hmac.key> --head <chain-head.json>`。

退出码：`0` 仅当结果为 `pass`；`2` 为 `fail`（修改/换序/签名不符）；`3` 为 `gap`（缺失或截断）；`1` 为用法错误。

结果 JSON 打到 stdout：

```json
{"status":"pass|fail|gap","reason":"...","gaps":[{"after_checksum":"...","missing":"parent_or_seq"}]}
```

检出规则：

- **修改：** 重算 checksum 与行内不符 → `fail`。
- **换序：** `prev_checksum` 不等于上一行 `checksum` → `fail`。
- **删除：** 中间行消失导致链接断裂 → `fail`；若 `parent_call_id` 指向的 `call_id` 不在包内 → `gap`，`status` 不得为 `pass`。
- **截断：** 提供了 head 且 `head.last_checksum` 不等于包内最后一条 checksum，或 `head.event_count` 大于包内条数 → `gap`（尾部缺失）或 `fail`（head 签名无效）。无 head 时，若包声明 `event_count` 大于实际条数 → `gap`。
- 任何缺口都不得输出 `pass`。

HMAC：`HMAC-SHA256(key, last_checksum + "|" + event_count + "|" + signed_at + "|" + key_id)`，hex。密钥文件内容为原始字节或 hex，命令两种都接受。

### 4.6 链头独立存储接线

配置（只写在部署说明与本 plan，管理台文案不出现变量名）：

| 配置项 | 含义 | 缺省 |
| --- | --- | --- |
| 链签名密钥文件路径 | HMAC 密钥 | 未配置则不签名、不写链头，校验命令仍可做哈希链检查，截断在无 head 且无声明计数时标 `gap` 理由 `head_missing` |
| 密钥编号 | 写入导出与链头 | `k1` |
| 独立存储目录 | 与审计 JSONL 目录分开的绝对路径 | 未配置则不写独立存储 |
| 写入间隔秒 | 定期签名 | `300` |

网关启动后按间隔：读当前 JSONL 链尾 checksum 与累计条数，写 `{独立目录}/chain-head.json`（原子替换）。目录不可写则打错误日志，不中断转发。

管理台审计页增加一句：「链头签名用于发现整体替换；校验失败表示记录可能被改过。」不出现路径和变量名。

### 4.7 管理台任务过程

- 审计查询增加可选 `task_id`。
- 新页或审计页内区块：输入任务编号，按 `event_time` 列出事件，并按 `parent_call_id` → `call_id` 缩进显示调用关系。
- 展示字段：时间、类型、模型或工具名、判定（allow/deny/approval）、规则版本。digest 仍只显示哈希。
- 若某 `parent_call_id` 在结果集中找不到对应 `call_id`，该行标记「缺口」，页面不得显示「校验通过」。

### 关键决策与不变量

- 哈希链算法保持 v2 blake2b，不改旧行校验。
- 新字段进入 checksum payload（它们是 Event 的 JSON 字段），旧行无这些字段仍按原 payload 校验。
- 不把客户端头当作任务编号。
- 不新增多存 prompt 原文。
- 文案只写「可发现篡改」。
- A2A 无入口只留字段。

## 5. 改动清单

### T-1 双方言审计列

- 位置：`enterprise/packages/db-schema/src/schema/gateway-audit-events.ts` 与 `mysql-schema/gateway-audit-events.ts` 增加 4.1 列；迁移 `drizzle/0098_gateway_audit_evidence.sql`、`drizzle-mysql/0072_gateway_audit_evidence.sql`；两套 journal；`migration-inventory.test.ts` 条目 97→98、磁盘 SQL +1、末尾 tag；`schema-parity.test.ts` MySQL 文件列表与 idx 72。表数仍 129。
- 改之前：无 `task_id` 列。最新迁移 PG `0097`、MySQL `0071`。
- 改之后：列可空，旧行保持可读。多语句用 `--> statement-breakpoint`。

### T-2 Event、PG 写入、盖章

- 位置：`internal/audit/writer.go` `Event`；`pg_writer.go` INSERT 列清单；新建 `internal/audit/evidence.go` `StampIDs`；`internal/server/trace_context.go` 增加 `stampAuditEvidence`；`writeAuditEvent` 在 Write 前盖章；`mcphost.Identity` 与 `writeToolAudit`；`mcp_handlers.go` `toMCPIdentity`。
- 改之前：事件无任务编号；PG 不写新列。
- 改之后：空 `task_id` 的网关事件在写出前被填上。测试直接构造 Event 时允许测试自己填。

`requestIdentity` 增加 `TaskID`、`LastCallID`。处理聊天/MCP 的入口在身份解析后调用 `ensureTaskID`。

### T-3 委派事件与规则版本

- 位置：`handleAgentTokenExchange` 成功后 `writeAuditEvent`，`event_type=delegation`，`task_id` 取已验证 session（换发请求里的 session 须能被服务端会话表核对；核对失败则服务端生成 task_id，不采用未核对值）。`authz.Loader.Version()`。
- 改之前：换发不写审计。
- 改之后：成功换发有一条 delegation 事件。

### T-4 链头签名、校验扩展、离线命令

- 位置：新建 `internal/audit/chainhead.go`、`internal/audit/verify.go`、`cmd/audit-verify/main.go`；`alertdispatch.VerifyAuditChain` 增加可选 head 检查函数，保持原函数签名以免破坏现有测试，另增 `VerifyAuditChainWithHead`。`server.New` 启动定期写链头。
- 改之前：截断后前缀校验仍成功。
- 改之后：带 head 的校验对截断返回错误；离线命令对四种篡改分别失败或缺口。

### T-5 管理台查询、任务页、证据导出

- 位置：`core-api/src/audit.ts`；`features/audit` 的 pg/mysql/local store 映射新列并支持 `task_id` 过滤；`admin-console` 审计页任务区块、`/api/audit/evidence-export`；文案。
- 改之前：只能按 trace/session 查；导出 CSV。
- 改之后：按任务看过程；证据包可下载。CSV 导出不改。

## 6. FR / NFR / AC

- **FR-1**：WHEN 同一已验证会话内发生模型调用与工具调用，THEN 两条事件 `task_id` 相同，工具事件 `parent_call_id` 等于模型事件 `call_id`，且带 `rule_version`。
  - AC-1.0 [schema-columns]：`enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts::creates gateway audit evidence columns in both dialects`，双方言 `gateway_audit_events` 含 `task_id`、`call_id`、`parent_call_id`、`rule_version`。
  - AC-1.1 [same-task-id]：`enterprise/apps/gateway/internal/server/evidence_chain_test.go::TestModelAndToolShareTaskID`，Agent 令牌会话下两次写出事件 `task_id` 相等。
  - AC-1.2 [parent-call]：同文件 `TestToolParentCallID`，工具 `parent_call_id` 等于前一条 `call_id`。
  - AC-1.3 [reject-client-task]：同文件 `TestTaskIDIgnoresClientHeader`，仅有会话请求头、无已验证会话时 `task_id` 以 `task_` 开头且不等于该请求头。
  - AC-1.4 [delegation-event]：`enterprise/apps/gateway/internal/server/evidence_chain_test.go::TestTokenExchangeWritesDelegation`，换发成功后 JSONL 含 `event_type=delegation` 且 `task_id` 非空。
- **FR-2**：WHEN 管理员按任务编号查询，THEN 按时间与调用关系列出事件，响应不含 prompt 原文。
  - AC-2.1 [query-task]：`enterprise/features/audit/src/services/local-store.trace-filter.test.ts` 增补或 `enterprise/apps/admin-console/src/app/api/audit/query/__tests__/route.test.ts::filters by task_id`，传入 `task_id` 只返回匹配行。
  - AC-2.2 [no-raw-prompt]：`enterprise/apps/admin-console/src/app/audit/__tests__/task-timeline.test.ts::shows digest hash only`，渲染结果含哈希、不含完整用户句子。
- **FR-3**：WHEN 导出证据包并用离线命令校验，THEN 完好包为 pass；删除、修改、换序为 fail；截断或父调用缺失为 gap，不得 pass。
  - AC-3.1 [verify-pass]：`enterprise/apps/gateway/internal/audit/verify_test.go::TestVerifyBundlePass`，完整包 status=pass。
  - AC-3.2 [detect-modify]：同文件 `TestVerifyDetectsModify`，改一行 model 后 status=fail。
  - AC-3.3 [detect-reorder]：同文件 `TestVerifyDetectsReorder`，交换两行后 status=fail。
  - AC-3.4 [detect-delete]：同文件 `TestVerifyDetectsDelete`，删中间一行后 status=fail。
  - AC-3.5 [detect-truncate]：同文件 `TestVerifyDetectsTruncate`，去掉最后一行且 head.event_count 仍为原值后 status=gap。
  - AC-3.6 [missing-parent-gap]：同文件 `TestVerifyMissingParentIsGap`，`parent_call_id` 指向不存在的 call 时 status=gap。
  - AC-3.7 [cli-exit]：`enterprise/apps/gateway/cmd/audit-verify/main_test.go::TestCLITamperExitCodes`，修改样例退出码 2，截断样例退出码 3。
- **FR-4**：WHEN 配置了独立存储目录与密钥，THEN 间隔到达后写出带签名的链头；WHEN 用另一份完整旧链替换 JSONL 但链头仍是新链，THEN 校验失败。
  - AC-4.1 [head-written]：`enterprise/apps/gateway/internal/audit/chainhead_test.go::TestWriteChainHead`，写出文件含 `last_checksum`、`event_count`、`signature`、`key_id`。
  - AC-4.2 [detect-replace]：同文件 `TestHeadDetectsWholesaleReplace`，替换 JSONL 后 `VerifyAuditChainWithHead` 返回错误。

- **NFR-1**：界面与导出说明只写「可发现篡改」，不出现「不可篡改」。
- **NFR-2**：管理台文案不出现内部路径与环境变量名。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.0 | schema-columns | REQ | T-1 | enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts::creates gateway audit evidence columns in both dialects | 双方言含证据列 |
| AC-1.1 | same-task-id | REQ | T-2 | enterprise/apps/gateway/internal/server/evidence_chain_test.go::TestModelAndToolShareTaskID | 两条 task_id 相等 |
| AC-1.2 | parent-call | REQ | T-2 | enterprise/apps/gateway/internal/server/evidence_chain_test.go::TestToolParentCallID | parent 等于前 call_id |
| AC-1.3 | reject-client-task | REQ | T-2 | enterprise/apps/gateway/internal/server/evidence_chain_test.go::TestTaskIDIgnoresClientHeader | task_id 不等于请求头 |
| AC-1.4 | delegation-event | REQ | T-3 | enterprise/apps/gateway/internal/server/evidence_chain_test.go::TestTokenExchangeWritesDelegation | 含 delegation |
| AC-2.1 | query-task | REQ | T-5 | enterprise/apps/admin-console/src/app/api/audit/query/__tests__/route.test.ts::filters by task_id | 只返回匹配行 |
| AC-2.2 | no-raw-prompt | REQ | T-5 | enterprise/apps/admin-console/src/app/audit/__tests__/task-timeline.test.ts::shows digest hash only | 无原文 |
| AC-3.1 | verify-pass | REQ | T-4 | enterprise/apps/gateway/internal/audit/verify_test.go::TestVerifyBundlePass | status=pass |
| AC-3.2 | detect-modify | REQ | T-4 | enterprise/apps/gateway/internal/audit/verify_test.go::TestVerifyDetectsModify | status=fail |
| AC-3.3 | detect-reorder | REQ | T-4 | enterprise/apps/gateway/internal/audit/verify_test.go::TestVerifyDetectsReorder | status=fail |
| AC-3.4 | detect-delete | REQ | T-4 | enterprise/apps/gateway/internal/audit/verify_test.go::TestVerifyDetectsDelete | status=fail |
| AC-3.5 | detect-truncate | REQ | T-4 | enterprise/apps/gateway/internal/audit/verify_test.go::TestVerifyDetectsTruncate | status=gap |
| AC-3.6 | missing-parent-gap | REQ | T-4 | enterprise/apps/gateway/internal/audit/verify_test.go::TestVerifyMissingParentIsGap | status=gap |
| AC-3.7 | cli-exit | REQ | T-4 | enterprise/apps/gateway/cmd/audit-verify/main_test.go::TestCLITamperExitCodes | 退出码 2 与 3 |
| AC-4.1 | head-written | REQ | T-4 | enterprise/apps/gateway/internal/audit/chainhead_test.go::TestWriteChainHead | 文件含签名 |
| AC-4.2 | detect-replace | REQ | T-4 | enterprise/apps/gateway/internal/audit/chainhead_test.go::TestHeadDetectsWholesaleReplace | 返回错误 |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/audit/... ./internal/alertdispatch/... ./internal/server/... ./internal/mcphost/... ./cmd/audit-verify/... -count=1 && go vet ./...
pnpm -C enterprise --filter @agenticx/db-schema test
pnpm -C enterprise --filter @agenticx/feature-audit test
pnpm -C enterprise --filter @agenticx/app-admin-console test -- audit
```

Go 测试不连真实数据库。admin-console 或 feature-audit 若出现与本次文件无关的既有失败，单独列出，不把它们算作本次失败，也不把未跑的命令写成通过。

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/audit/... ./internal/alertdispatch/... ./internal/server/... ./internal/mcphost/... ./cmd/audit-verify/... -count=1 && go vet ./internal/audit/... ./internal/server/... ./internal/mcphost/... ./cmd/audit-verify/... && cd ../../.. && pnpm -C enterprise --filter @agenticx/db-schema test`

## 8. 回滚方式

回退本提交。新列可空，旧读写路径忽略空值。不配链头目录时行为与升级前哈希链自检兼容。

## 9. 越界边界（no-scope-creep）

```text
enterprise/packages/db-schema/**
enterprise/packages/core-api/**
enterprise/features/audit/**
enterprise/apps/admin-console/**
enterprise/apps/gateway/internal/audit/**
enterprise/apps/gateway/internal/alertdispatch/**
enterprise/apps/gateway/internal/server/**
enterprise/apps/gateway/internal/mcphost/**
enterprise/apps/gateway/internal/authz/**
enterprise/apps/gateway/cmd/audit-verify/**
.cursor/plans/2026-12-31-agw-42-evidence-chain.plan.md
.cursor/plans/pending/2026-12-31-agw-42-evidence-chain.plan.md
```

- 不得碰的文件或函数：`enterprise/apps/gateway/internal/identity/**`、`internal/quota/**`、`internal/virtualmodel/select.go` 的选模结果、`desktop/**`、`enterprise/apps/web-portal/**`、`agenticx/studio/server.py`。
- 清单以外的改动一律先问用户。

## 10. 观察到但未处理

- A2A 代理尚未落地，本期只留 `a2a_call` 字段与类型。
- 管理台 PG 链校验按 `event_time,id` 排序，与 JSONL 写入顺序可能不一致；本期离线命令以 JSONL/导出包顺序为准，不重排 PG 全表校验。
- `enrichTraceFromRequest` 仍允许请求头写入 `trace_id` 列；`task_id` 不使用该值。
- 审批事件类型预留给 AGW-43。

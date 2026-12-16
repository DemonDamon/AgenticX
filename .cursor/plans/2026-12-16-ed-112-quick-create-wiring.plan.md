# ED-112 快速创建智能体执行接线（技能/知识库/连接器）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`；源码树 `06-platform` 分支 `feat/ed-platform`，起草前已 `git merge --ff-only integration/enterprise-delivery` 快进到 `e78cdb104`（`chore(delivery): integrate live policy refresh`），2026-12-16。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本计划只起草，不激活、不实施、不提交。

---

## 1. Goal

一期配置层（`capabilityIds` 的 `skill:`/`mcp:` + `metadata.knowledgeSearchUrl`）已在 HEAD 落库，但「组合创建出的智能体实际带着这些件运行」在协作房间云路径上未接通：纯知识库智能体不进工具循环、技能绑定不进系统提示。本子计划只补这两处既有漏斗（不新建组合引擎）：知识库工具在无 MCP 时也可达；智能体绑定的技能以既有技能块形式进入云路径系统提示；连接器维持既有 `loadActiveMcpServers → runCloudAgentLoop` 漏斗并补钉。工作流维度无实体、无挂载面，本条不发明，仍 blocked（见第 10 节）。

清单原文「智能体快速创建：组合工作流、技能、知识库、连接器」保持黄色；本条完成只更新离线接线证据，不能单独划掉该行（第 4 节）。

## 2. 根因与证据

无主规划 G/C 编号对应 ED-112（enterprise-delivery-master 未列）。依据：`../wave0/06-review.md:10`（优先于 `../wave0/06.md:20`）：112 是「组合工作流、技能、知识库、连接器创建一个智能体」，不是组合多个智能体。

既有 ED-112 计划（`2026-12-15-ed-112-agent-composition.plan.md`，07-integration 与 06-platform 同名文件各一份）第二批决策记录：一期只做技能+连接器（现有 `capabilityIds`），知识库/工作流延后；连接器以 `mcp:` 引用为绑定语义。本子计划是对该「延后」的执行接线跟进，不回改一期口径。

```mermaid
flowchart LR
  form["管理台智能体表单 agents.tsx"] --> post["POST /api/admin/agents"]
  post --> create["createAgent (iam-core repos/agents.ts)"]
  create --> row["enterprise_agents 行 capabilityIds + metadata"]
  row --> reply["协作房间 triggerCloudAgentReply"]
  reply -->|"mcp: 命中"| loop["runCloudAgentLoop (MCP 工具 + knowledge_search)"]
  reply -->|"无 MCP"| direct["直接回复 requestReply（当前漏斗断点）"]
  reply -->|"managedEligible"| ma["托管运行时 MA（技能清单消费未证）"]
```

| # | 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- | --- |
| E1 | 一期配置层已在 HEAD：`capabilityIds` 只允 `skill:`/`mcp:` + ULID（`CAPABILITY_ID_RE`），`kb:`/`workflow:` 引用被 `AgentValidationError` 明确拒绝且不落库。既有钉死：`agents-composition.test.ts`（fake drizzle seam 下 createAgent→getAgent/listAgentsWithMa 读回、dedupe、kb/workflow 拒绝） | `enterprise/packages/iam-core/src/repos/agents.ts` 常量 `CAPABILITY_ID_RE`、函数 `validateAgentInput`；`enterprise/packages/iam-core/src/repos/__tests__/agents-composition.test.ts` | agents.ts 131、377–385；composition test 61–124 |
| E2 | 创建入口：管理台表单（技能/MCP 双列表勾选 + 知识库地址字段）→ `POST` → `prepareCreateInput`（`checkedCapabilityIds` 复用 `assertCapabilityIds`）→ `createAgent(tenantId, input)`。知识库地址经 `metadata.knowledgeSearchUrl` 落库，`assertKnowledgeSearchUrl` 只允 http(s) | `enterprise/apps/admin-console/src/app/admin/_sections/agents.tsx` 表单；`enterprise/apps/admin-console/src/app/api/admin/agents/route.ts` `POST`；`.../agents/shared.ts` `prepareCreateInput`、`checkedCapabilityIds`；`repos/agents.ts` `assertKnowledgeSearchUrl` | agents.tsx 552–578；route.ts 23–28；shared.ts 120、129、152；agents.ts 396–413 |
| E3 | 存储面：`enterprise_agents.capability_ids`（text 数组）+ `metadata`（无结构 jsonb）；无 kb/workflow 绑定列。版本清单层：`skill:` 且有租户版本者进 manifest `skills[]`，`mcp:` 与无版本技能进 `metadata.legacy_capability_ids`；legacy manifest 的 `tools`/`mcp_servers` 恒空 | `enterprise/packages/db-schema/src/schema/agents.ts`；`enterprise/packages/iam-core/src/repos/agent-manifest-legacy.ts` 函数 `buildLegacyManifest`、`deriveProjectionCapabilityIds` | agents.ts 32、48–52；legacy 88–118 |
| E4 | 连接器执行（协作房间云路径）：`triggerCloudAgentReply` 在 `hasMcpCapability` 时 `loadActiveMcpServers(tenantId, capabilityIds)`（按 `mcp:` 行 id 查 active `mcp_servers`，缺行只 warn 跳过），非空才进 `runCloudAgentLoop` 调网关 MCP 工具。既有钉死：agent-reply test 的「mcp → 进循环执行并落 tool_steps」、agent-loop test 的 tools/call | `enterprise/apps/web-portal/src/lib/collab-room/agent-reply.ts` 函数 `hasMcpCapability`、`defaultLoadMcpServers`、`triggerCloudAgentReply`；`agent-mcp-servers.ts` 函数 `loadActiveMcpServers` | agent-reply.ts 206–215、274–303；mcp-servers 6–30 |
| E5 | **知识库漏斗断点**：`runCloudAgentLoop` 本身会在 `knowledgeSearchUrl(agent)` 非空时注册 `knowledge_search` 工具（纯 KB、无 MCP 时循环内亦成立，既有 agent-knowledge test 已钉）；但 `triggerCloudAgentReply` 在 `mcpServers.length === 0` 时直接走 `requestReply(buildCloudAgentPrompt(...))`，永不进循环。故 KB-only 智能体（无 `mcp:`）的知识库工具不可达；KB+MCP 组合才可达 | `enterprise/apps/web-portal/src/lib/collab-room/agent-executor.ts` 注册段；`agent-reply.ts` 直回分支；`__tests__/agent-knowledge.test.ts`「uses the bound endpoint when the model calls knowledge_search」（`mcpServers: []`） | executor 94–114；agent-reply.ts 274–292 |
| E6 | **技能执行断点（协作房间）**：云路径系统提示 `buildCloudAgentPrompt` 只拼 `systemPrompt`+房间说明，不含任何技能块；`runCloudAgentLoop` 只收 MCP 工具+KB 工具。技能维度在协作房间全程未被消费 | `agent-reply.ts` 函数 `buildCloudAgentPrompt`；`agent-executor.ts` 函数 `runCloudAgentLoop`、`collectTools` | agent-reply.ts 73–95；executor 82–115 |
| E7 | 技能在单聊面的现有漏斗是**用户包维度**而非智能体维度：`/api/chat/completions` 调 `applyAssignedSkillPrompt({userId, focusedId})`，其目录来自 `loadUserCapabilityView`（用户 assignmentKeys 命中的能力包成员），与 `enterprise_agents.capabilityIds` 无关。能力包是「发给用户」的分发机制，不是智能体绑定，不得互替（既有计划 E5 同口径） | `enterprise/apps/web-portal/src/app/api/chat/completions/route.ts` `withSkills`；`enterprise/apps/web-portal/src/lib/enterprise-skill-context.ts` 函数 `applyAssignedSkillPrompt`；`enterprise-skill-prompt.ts` 函数 `buildEnterpriseSkillBlock`、`withEnterpriseSkillContext` | route.ts 316–328；skill-context 15–46；prompt 39–57、59–75 |
| E8 | 托管运行时（MA）面：`isManagedEligible` 只排除 `mcp:` 与 KB 地址，技能-only 智能体可进 MA；MA 会话只传 `agent_id`，Python 侧 manifest 规范化保留 `skills[]`（`agenticx/managed/manifest.py`），但 worker/host 侧未检索到 `manifest.skills` 的执行消费点。技能-only 若进 MA，云路径注入永远不跑 | `enterprise/apps/web-portal/src/lib/collab-room/ma-agent-reply.ts` 函数 `isManagedEligible`；`ma-runtime-client.ts` 函数 `createMaSession`；`agenticx/managed/manifest.py` | ma-agent-reply 42–48；client 148–166；manifest.py 626–632 |
| E9 | 网关授权面：portal 循环以调用用户身份（`x-user-id` 等头）调网关 MCP；网关 `EffectiveScopes` 对被能力包引用（governed）的 server 按**用户** assignmentKeys 判定，智能体 `mcp:` 绑定本身不授网关权；未被任何包引用的 server 沿用身份 scopes。被拒载路是工具列表失败后无工具直答（agent-loop test 已钉该降级） | `enterprise/apps/gateway/internal/mcphost/host.go` 函数 `EffectiveScopes`；`entitlement.go` 函数 `Check`；`agent-reply.ts` 请求头组装 | host.go 75–95；entitlement.go 89 起；agent-reply.ts 256–271 |
| E10 | 工作流维度：agents schema、创建路由、管理台表单、执行器中均无 workflow 字段/实体/挂载点（全仓 workflow 字样仅审批流等无关面）；一期对 `workflow:` 引用显式拒绝（E1）。无现成 attach 函数可复用 | `enterprise/packages/db-schema/src/schema/agents.ts`；`agents.tsx` 表单；E1 拒绝测试 | agents.ts 14–57；agents.tsx 540–600 |
| E11 | 连接器定义面：`connector_definitions`/`connector_connections` 由网关 Go `connectorstore` 消费；智能体 `mcp:` 引用指向 `mcp_servers` 行。两者经网关 registry 并存，但智能体侧只有 `mcp:` 一条绑定语义（一期决策 D2 已裁：以 `mcp:` 为一期语义） | `enterprise/packages/db-schema/src/schema/connector-gateway.ts`；`enterprise/apps/gateway/internal/connectorstore/store.go`；`agent-mcp-servers.ts` | connector-gateway.ts 8–38；store.go 66 起 |
| E12 | 探针（起草时实跑，代码与 06 HEAD 逐字节相同者：`agent-reply.ts`、`agent-executor.ts`、`agents.ts` 及对应 test 文件经 `diff -q` 核对一致；在 04-portal 树以既有 vitest 复跑，探针文件已删除、两树均无残留）：①既有测试 21 passed（agent-loop/agent-knowledge/agent-reply 三文件）+ 18 passed（agents-composition + agents-validate 两文件）；②一次性探针（仿 agent-reply harness，`maRuntime: null`）断言「KB-only 智能体请求体带 `knowledge_search` 工具」与「skill 绑定智能体系统提示含技能引用」——**两条均失败**：KB-only 请求 `tools` 为 `undefined`（直回分支）；skill-only 提示文本不含技能行 id | 同上既有 test 文件；探针在起草会话内临时创建后删除 | 见左列 |

结论（逐件）：

| 维度 | 展示 | 配置（落库/读回） | 使用（运行时消费） | 判定 |
| --- | --- | --- | --- | --- |
| 技能 `skill:` | 有（表单勾选） | 有（capabilityIds + manifest skills[]） | 协作房间云路径不消费（E6+E12②）；单聊只消费用户包技能（E7）；MA 清单消费未证（E8） | **缺接线**（本条补云路径） |
| 知识库 | 有（表单地址字段） | 有（metadata.knowledgeSearchUrl，只允 http(s)) | 循环内可达但漏斗门断（E5+E12②）：KB-only 不可达，KB+MCP 可达 | **缺接线**（本条修门） |
| 连接器 `mcp:` | 有（表单勾选） | 有（capabilityIds） | 云路径已接（E4，已有测试钉死）；网关 governed 时另需用户包授权（E9），属交付口径问题非接线缺失 | **已通，补钉+记录口径** |
| 工作流 | 无 | 无（显式拒绝） | 无 | **无实体，blocked**（第 10 节 D-1） |

## 3. In scope / Out of scope

### In scope

- `enterprise/apps/web-portal/src/lib/collab-room/agent-reply.ts`：`triggerCloudAgentReply` 的直回门（E5）与云路径提示组装（E6）两处漏斗改造（见 5.1、5.2）。
- 新增 `enterprise/apps/web-portal/src/lib/collab-room/agent-skills.ts`：智能体技能行解析器（照 `agent-mcp-servers.ts` 形态），产出既有 `buildEnterpriseSkillBlock` 所需目录（见 5.2）。
- `enterprise/apps/web-portal/src/lib/collab-room/ma-agent-reply.ts`：`isManagedEligible` 排除技能绑定智能体（照 `mcp:`/KB 既有排除形态，见 5.3）。
- 测试：扩展 `__tests__/agent-reply.test.ts`（KB-only 进循环、技能块进系统提示、MCP+KB 组合回归）、`__tests__/ma-agent-reply.test.ts`（eligibility 技能断言）；既有 agent-knowledge/agent-loop/agents-composition 测试保持原样复跑（见第 6、7 节）。

### Out of scope

- 工作流维度一切：不新增 workflow 引用类型、不建表、不改 `CAPABILITY_ID_RE`、不放开 `workflow:` 拒绝。维持一期显式拒绝；去留另行裁决（D-1）。
- 技能正文（bundle body）注入智能体：本条只进既有技能**目录块**（`focusedId: null` 形态，与单聊未聚焦时同一形态）。按智能体加载正文属另一切片（D-2）。
- MA 托管运行时对 manifest `skills[]` 的执行消费（Python worker 面，E8）：本条只把技能绑定智能体排除出 MA 路径（与 mcp/KB 同等待遇）；MA 内消费另立项（D-3）。
- 桌面工人（`desktop_worker`）任务面：任务入参不带技能/KB 绑定，Near 侧用用户能力包（E7 同族）。不改 worker protocol。
- 单聊 `/api/chat/completions` 的用户包技能漏斗（E7）：不改，不以其充当智能体绑定证据。
- 网关 governed 授权口径（E9）：不改 Go 侧 entitlement；仅在完成报告中记录「governed 连接器另需用户包授权」。
- 连接器定义面 `connector_definitions` 与 `mcp_servers` 的统一（E11，一期决策已定 `mcp:` 语义，不重开）。
- 管理台表单改动：展示层已有（E2），本条不动表单、不加工作流字段。
- 真实 DB、真实网关、真实模型、目标机验证；不以替身冒充实测（第 4 节）。

## 4. 契约引用

无主规划 C-编号（ED-112 无对应 G/C，主规划口径见第 2 节）。沿用的既有契约原样如下，不新造同义名：

- 能力引用：`skill:<ulid>` / `mcp:<ulid>`（含历史 std-base32 行 id），存 `enterprise_agents.capability_ids`；正则 `^(mcp|skill):(?:[0-9A-HJKMNP-TV-Z]{26}|[A-Z2-7]{26})$`（`repos/agents.ts:131`）。
- 创建入口：`POST /api/admin/agents`（scope `provider:update`）→ `prepareCreateInput` → `createAgent(tenantId, input)`（`route.ts:23-28`）；直建 `published` 被 ED-115 门拒绝，与本条无关不改。
- 知识库地址：`metadata.knowledgeSearchUrl`，http/https 非空（`agents.ts:399-413`）；消费工具名 `knowledge_search`，端点请求体 `{query}`，响应 `{results:[{text}]}`（`agent-knowledge.ts`）。
- 技能块：`buildEnterpriseSkillBlock({catalog, focusedId})` 输出以 `<!-- enterprise-skills -->` 开头、12k 截断；可选性谓词 `selectableSkills`（`shelfStatus=published`、`status=active`、`scanVerdict=safe`、未被用户关闭）；注入经 `withEnterpriseSkillContext` 追加进首条 system 消息（`enterprise-skill-prompt.ts:21-75`）。本条目录项 `optedOut` 恒 `false`（智能体维度无用户关闭记录），`focusedId` 恒 `null`。
- 托管排除：`isManagedEligible` 现排除 runtime≠cloud、`mcp:`、KB 地址（`ma-agent-reply.ts:42-48`）；本条新增排除 `skill:`（照同形态）。
- 网关降级现状（记录用，不改）：governed server 对未获用户包授权的调用者返回 revoked，portal 侧表现为工具列表失败后无工具直答（`host.go:75-95`；agent-loop test「skips a server whose tool list fails」）。

清单项记账口径（本条完成时）：离线接线测试通过只更新离线证据；`sheet` 保持 `yellow`（工作流维度 blocked 第 10 节、目标机实跑未做）；结果记录 `reason` 沿用三段式 `offline_pin=…;target_capture=blocked;sheet=yellow`，`status` 保持 `blocked`，与 ED-038 同口径。

## 5. 改动清单

### 5.1 知识库漏斗门：KB-only 进工具循环

- 位置：`enterprise/apps/web-portal/src/lib/collab-room/agent-reply.ts` 函数 `triggerCloudAgentReply`，直回分支（274–292）。
- 改之前：

```ts
const mcpServers = hasMcpCapability(agent.capabilityIds)
  ? await (deps.loadMcpServers ?? defaultLoadMcpServers)(session.tenantId, agent.capabilityIds)
  : [];
if (mcpServers.length === 0) {
  const reply = await deps.requestReply(buildCloudAgentPrompt(agent, history), { ... });
  // ... 直接回复并 return，knowledge_search 永不注册
}
```

- 改之后：直回的充要条件从「无 MCP」收紧为「无 MCP 且无 KB 地址且无技能块」（技能块在 5.2 计算后并入同一条件），其余一律走既有 `runCloudAgentLoop`（循环内 KB 注册段 94–114、零工具直答段 115 行均已存在，不改 executor）：

```ts
const mcpServers = hasMcpCapability(agent.capabilityIds)
  ? await (deps.loadMcpServers ?? defaultLoadMcpServers)(session.tenantId, agent.capabilityIds)
  : [];
const kbUrl = knowledgeSearchUrl(agent); // 自 ./agent-knowledge 导入，executor 已用同一函数
const skillBlock = hasSkillCapability(agent.capabilityIds)
  ? await (deps.loadSkillBlock ?? defaultLoadSkillBlock)(session.tenantId, agent.capabilityIds)
  : null;
const prompts = withEnterpriseSkillContext(buildCloudAgentPrompt(agent, history), skillBlock);
if (mcpServers.length === 0 && !kbUrl && !skillBlock) {
  const reply = await deps.requestReply(prompts, { ... }); // 形状不变
  // ... appendMessage 原样
  return;
}
// runCloudAgentLoop 的 messages 改传 prompts（300 行处）
```

为什么这样改：漏斗函数（`runCloudAgentLoop` 的 KB 注册）已经存在且对 KB-only 成立（E5 既有测试证明），断点只有进门条件；不改 executor、不加新工具名。

### 5.2 智能体技能块：解析器 + 注入云路径提示

- 位置（新增）：`enterprise/apps/web-portal/src/lib/collab-room/agent-skills.ts`，照 `agent-mcp-servers.ts` 的 `loadActiveMcpServers` 形态（dialect 表 + tenant/status 过滤 + 缺行 warn），新增 `loadAgentSkillBlock(tenantId, capabilityIds)`：

```ts
// 伪代码：行过滤口径与 capability-packs-reader 的技能行查询一致
const ids = groupCapabilityIdsByKind(capabilityIds).skill; // @agenticx/config 既有函数
if (ids.length === 0) return null;
// 查 t.skills: tenantId + status=active + shelfStatus=published + id IN ids
// 目录项: { id:`skill:${row.id}`, displayName: row.displayName||row.slug,
//   description: row.description??"", scanVerdict: row.scanVerdict??null,
//   status:"active", shelfStatus:"published", optedOut:false, body:null }
return buildEnterpriseSkillBlock({ catalog, focusedId: null });
```

- 位置（改）：`agent-reply.ts`：`AgentReplyDeps` 增加可选注入面 `loadSkillBlock?: (tenantId: string, capabilityIds: readonly string[]) => Promise<string | null>`（照 `loadMcpServers` 既有注入形态，测试注入假实现、生产默认动态 import `./agent-skills` 的 `loadAgentSkillBlock`）；`hasMcpCapability` 旁加同形态 `hasSkillCapability`（`skill:` 前缀）。注入点即 5.1 的 `prompts` 组装，两条云分支（直回/循环）共用同一份 `prompts`。
- 改之前：云路径提示文本中无任何技能信息（E6，探针②实证）。
- 改之后：绑定技能∩（active+published+safe）的目录块进系统提示；无命中或解析失败返回 `null`，提示与现状逐字一致（`withEnterpriseSkillContext` 对 null 原样返回，`prompt.ts:59-61`）。技能行解析器只读技能表，不碰能力包成员/分配表（用户维度，E7 不动）。

断言不符时停工并回报。禁止为了让断言变绿去改 `agent-executor.ts` 的 KB 注册段、`capability-packs-reader.ts`、网关 Go 代码或 `enterprise-skill-prompt.ts` 的可选性谓词。

### 5.3 托管排除：技能绑定智能体不进 MA

- 位置：`enterprise/apps/web-portal/src/lib/collab-room/ma-agent-reply.ts` 函数 `isManagedEligible`（42–48）。
- 改之前：`runtime === "cloud" && !mcp: && !knowledgeSearchUrl(agent)`。
- 改之后：追加同形态一项 `&& !agent.capabilityIds.some((id) => id.trim().startsWith("skill:"))`，注释同步改为「托管路径只接管：cloud 运行方式、无 mcp:/skill: 能力、无知识库检索地址的 Agent」。

为什么：MA 内 manifest `skills[]` 无执行消费证据（E8）；技能块只在云路径注入。若不排除，技能-only 智能体在 MA 启用时绕过 5.2，与 mcp/KB 的既有排除先例不一致。代价（MA 启用时技能智能体走云循环而非托管）须在完成报告明示，并登记 D-3。

### 5.4 测试（扩展既有文件，不新增生产路径）

- `__tests__/agent-reply.test.ts`：在既有 harness 上新增三例（构造见第 6 节 AC）；`__tests__/ma-agent-reply.test.ts` 的 `isManagedEligible` 一例追加 skill 断言一行。
- 既有 `agent-knowledge.test.ts`、`agent-loop.test.ts`、`agents-composition.test.ts`、`agents-validate.test.ts`、admin agents `route.test.ts` 不改逻辑，只复跑。

## 6. FR / NFR / AC

- **FR-1 KB-only 进循环**：WHEN 云智能体绑定 `metadata.knowledgeSearchUrl`（合法 https）且无 `mcp:`，THEN `triggerCloudAgentReply` 不走直回分支，模型请求体 `tools` 含名为 `knowledge_search` 的函数（`agent-executor.ts:102-114` 注册形态），且模型调用该工具时请求打到绑定端点并把 `{results[].text}` 回灌。
  - AC-1.1：`agent-reply.test.ts` 新增 `routes a knowledge-only agent into the tool loop`：注入 `loadMcpServers` 未设、`maRuntime: null`、fetchImpl 首呼返回 `tool_calls[knowledge_search]`；断言首呼 `body.tools` 含 `knowledge_search`、端点收到 `{query}`、最终落库内容为端点文本。
- **FR-2 技能块进系统提示**：WHEN 云智能体 `capabilityIds` 含 `skill:` 且注入的 `loadSkillBlock` 返回非空块，THEN 直回与循环两条云分支的系统提示均含 `<!-- enterprise-skills -->` 与块文本（`withEnterpriseSkillContext` 形态）；返回 `null` 时提示与改前逐字一致。
  - AC-2.1：`agent-reply.test.ts` 新增两例：`injects the agent skill block on the direct path`（无 mcp/KB，注入假 skillBlock）与 `injects the agent skill block in the loop path`（带 mcp，`loadMcpServers` 返回一台 server）；断言两例请求体系统消息均含标记与假块字面量，null 对照例不含标记。
- **FR-3 MA 排除技能绑定**：WHEN `isManagedEligible` 收到含 `skill:` 的 cloud 智能体，THEN 返回 `false`；无技能引用时与改前一致。
  - AC-3.1：`ma-agent-reply.test.ts::isManagedEligible` 追加 `expect(isManagedEligible({ ...agent, capabilityIds: ["skill:01ARZ3NDEKTSV4RRFFQ69G5FAV"] })).toBe(false)`。
- **FR-4 连接器+知识库组合回归**：WHEN 智能体同时有 `mcp:` 与 KB 地址，THEN 循环工具集同时含 MCP 工具与 `knowledge_search`（既有接线不回归）。
  - AC-4.1：`agent-reply.test.ts` 新增 `keeps MCP and knowledge tools together` 或在 agent-loop 既有例上复跑确认；断言 `tool_steps` 含 MCP 步且 KB 端点被调。
- **FR-5 配置层不回归**：WHEN 以 skill+mcp `capabilityIds` 及 `kb:`/`workflow:` 引用调 `createAgent`，THEN 前者落库读回一致、`kb:`/`workflow:` 仍被拒且零落库（E1 既有断言）。
  - AC-5.1：既有 `agents-composition.test.ts`（5 例）与 `agents-validate.test.ts` 原样复跑全绿。
- **NFR-1**：离线假注入、不连库、不连网、不启服务；生产改动仅第 9 节三文件，`agent-executor.ts`、网关 Go、能力包读取器零改动。
  - AC-NFR1.1：完成判定命令输出无 `skipped`；实施树 `git diff --name-only` 仅含第 9 节清单。

## 7. 测试命令

运行前准备（实施树 06-platform，企业子仓）：先在 `enterprise/` 安装依赖（`pnpm install`，工作区根一次性），再定向运行下列文件。不需要真实 DB/网关/模型：全部注入面为既有 deps（`loadMcpServers` 形态）与同步提示组装。

```bash
cd enterprise/apps/web-portal
pnpm exec vitest run src/lib/collab-room/__tests__/agent-reply.test.ts src/lib/collab-room/__tests__/agent-knowledge.test.ts src/lib/collab-room/__tests__/agent-loop.test.ts src/lib/collab-room/__tests__/ma-agent-reply.test.ts
cd ../../packages/iam-core
pnpm exec vitest run src/repos/__tests__/agents-composition.test.ts src/repos/__tests__/agents-validate.test.ts
```

### 7.1 完成判定

- 判定命令：`pnpm exec vitest run src/lib/collab-room/__tests__/agent-reply.test.ts src/lib/collab-room/__tests__/agent-knowledge.test.ts src/lib/collab-room/__tests__/agent-loop.test.ts src/lib/collab-room/__tests__/ma-agent-reply.test.ts`（在 06-platform 的 `enterprise/apps/web-portal` 目录执行，依赖已装）。
- 说明：退出码 0 且输出无 `skipped` 表示离线接线钉死成立，C-01 `reason` 第一段记 `offline_pin=passed`；后两段仍 `target_capture=blocked;sheet=yellow`，`status` 仍 `blocked`（工作流 blocked + 无目标机实跑）。iam-core 两文件为回归命令（FR-5），不并入判定命令但须同批全绿并记录在完成报告。

## 8. 回滚方式

按文件回退：`agent-reply.ts`（门条件+提示组装+deps 注入面三处）、`ma-agent-reply.ts`（eligibility 一项）、删除新增 `agent-skills.ts`、测试文件回退。无 schema、无配置键、无数据迁移；回退后行为与 HEAD 一致（KB-only 直回、技能不进提示、技能-only 可进 MA）。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 06-platform，路径相对 `enterprise/` 根：

```text
apps/web-portal/src/lib/collab-room/agent-reply.ts
apps/web-portal/src/lib/collab-room/agent-skills.ts
apps/web-portal/src/lib/collab-room/ma-agent-reply.ts
apps/web-portal/src/lib/collab-room/__tests__/agent-reply.test.ts
apps/web-portal/src/lib/collab-room/__tests__/ma-agent-reply.test.ts
```

- 不得碰的文件或函数：`agent-executor.ts`（`runCloudAgentLoop`、`collectTools`、KB 注册段）；`agent-knowledge.ts`；`agent-mcp-servers.ts`；`capability-packs-reader.ts`（`loadUserCapabilityView`）；`enterprise-skill-context.ts`、`enterprise-skill-prompt.ts`、`enterprise-skill-bundle.ts`；`ma-runtime-client.ts`、`ma-desktop-reply.ts`；`packages/iam-core/src/repos/agents.ts`（含 `CAPABILITY_ID_RE`）、`agent-manifest-legacy.ts`、`agent-version-*.ts`；`packages/db-schema/**`；`apps/gateway/**`（Go entitlement）；`apps/agent-runtime/**`、`agenticx/managed/**`（MA Python 面）；`apps/admin-console/src/app/api/admin/agents/**` 与 `_sections/agents.tsx`（表单与创建路由）；`tests/**` 既有 ED-112 钉死文件（`agents-composition.test.ts`、`agents-validate.test.ts`、admin agents `route.test.ts`）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 决策与划线判定

| 编号 | 决策 | 本条默认 | 影响 |
| --- | --- | --- | --- |
| D-1 | 工作流维度去留：清单原文含「组合工作流」，但仓内无 workflow 实体/挂载面（E10）。选项：(a) 维持 blocked、本行不划；(b) 以既有某实体（如 MA 多智能体/能力包）重新定义口径 | (a) 维持拒绝 `workflow:` 引用、行保持黄 | 决定清单行能否划掉（见下） |
| D-2 | 智能体技能是否加载正文（bundle body）：单聊面以用户聚焦技能加载正文；智能体维度若需「注入正文」须加载绑定技能 bundle 并处理 digest/allowlist | 目录块（`focusedId: null`），不加载正文 | 技能「使用」强度：目录级 vs 正文级 |
| D-3 | MA 托管内 manifest `skills[]` 执行消费（Python worker）何时补；补齐前技能绑定智能体在 MA 启用环境走云循环（5.3 代价） | 排除出 MA + 登记另立项 | MA 环境下技能智能体的运行面 |
| D-4 | governed 连接器对调用用户的包授权要求（E9）是否要在快速创建 UX 上提示（创建时校验或保存时校验目标用户授权） | 本条只记录、不改口径、不改 UX | 交付演示时连接器「选了却调不动」的预期管理 |

划线判定：本条完成后，技能（目录级）、知识库（工具级）、连接器（既有漏斗）三维在协作房间云路径有离线钉死；但工作流维度 blocked（D-1)、正文级技能未做（D-2)、无目标机实跑。**清单行不能凭本条划掉**；仅当 D-1 裁决为「工作流维度以既有机制定义并补齐」或正式降格出清单，且补目标机实抓后，才可划。

## 11. 明确不做（本计划）

- 不激活本计划、不实施、不跑测试连库、不启服务、不执行真实技能/连接器/知识库端点。
- 不新建组合引擎、不建表、不改引用格式与拒绝口径、不动网关与 Python 托管面。
- 不以用户能力包证据（E7）冒充智能体技能绑定证据，不以循环内 KB 注册（E5 前半）冒充 KB-only 可达。

## 决策记录（ED-112 接线，协调方 2026-12-16 确认）

- D-1 工作流维度维持 blocked，不发明实体、workflow: 引用继续显式拒绝，本条不划线。
- D-2 技能只进目录块（focusedId null、body null），不加载正文 bundle。
- D-3 MA 环境技能绑定智能体走云循环（本次排除接线），Python manifest skills[] 执行消费单列后续。
- D-4 governed 连接器用户包授权提示/校验不在本切片，只记录。

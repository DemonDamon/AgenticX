# Near 团队能力补齐 05：工作流定义 v1.1

Planned-with: GLM-5.4
Suggested-Impl-Model: GLM-5.4
Plan-Kind: sub
Parent-Plan: 2026-12-18-near-agent-team-master

**起草时核对过的仓库状态：** 分支 `feat/near-agent-team`，HEAD `d228b876d`，2026-12-18。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

`validateWorkflowDefinition` 在保留 `"1.0.0"` 全部现有校验与规范化行为的前提下，新增接受 `"1.1.0"` 的工作流定义：五种节点类型（`prompt` / `role_step` / `human_confirm` / `condition` / `artifact_out`）与带 `branch` 的边，逐字段校验并输出规范化结果；现有调用方编译不破、行为不变，`"1.1.0"` 的定义不会进入现有的线性执行器。

## 2. 根因与证据

对应主规划差距 G4、G5，只做冻结契约 C-04。G5 中「流程运行没有人工确认、条件退回和产物落盘」的运行器部分属于 `nat-06`，本子规划只负责让定义层能表达这些节点。

### 2.1 现状事实

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 节点类型只有 `prompt`：`export type WorkflowNodeType = "prompt";`；节点 `config` 固定为 `{ instruction: string }` | `enterprise/packages/config/src/workflow-definition.ts`：`WorkflowNodeType`、`WorkflowNodeDefinition` | 15-22 |
| 边是 `{ source: string; target: string }`，没有任何分支字段 | 同上：`WorkflowEdgeDefinition` | 24 |
| `version` 字面量类型只有 `"1.0.0"` | 同上：`WorkflowDefinition` | 26-30 |
| 失败结果是中文字符串数组，没有错误码、没有字段路径：`{ ok: false; errors: string[] }`；成功返回 `{ ok: true; definition }` | 同上：`WorkflowDefinitionValidation` | 32-34 |
| 上限常量：`WORKFLOW_NODE_MAX = 20`、`WORKFLOW_INSTRUCTION_MAX = 4000` | 同上 | 36-37 |
| 私有规则常量：`NODE_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/`、`NODE_NAME_MAX = 64` | 同上 | 39-40 |
| 版本检查：`if (input.version !== "1.0.0") errors.push("工作流定义版本不合法")` | 同上：`validateWorkflowDefinition` | 52-54 |
| 节点类型检查：`if (rawNode.type !== "prompt")`，文案 `节点 ${label} 的类型 ${String(rawNode.type)} 不被支持` | 同上 | 81-83 |
| 指令规则：去首尾空白后长度 1 至 4000 | 同上 | 85-97 |
| 边上只拒绝 `condition` 字段：`if (rawEdge.condition !== undefined)`；边上的 `branch` 字段目前被静默忽略，规范化结果里被丢掉 | 同上 | 136-138 |
| 入口判定：按全图入度为 0 的节点数，须恰为 1；随后沿出边走链，走不完所有节点即报「不是单条完整链」 | 同上：`inDegree`、`entries`、`chainOrder` | 124-188 |
| 规范化：节点按链序、边按链升序重建、指令去首尾空白、`version` 写回 `"1.0.0"` | 同上：函数末尾 | 194-203 |
| 测试框架 vitest（`"test": "vitest run"`），类型检查 `"typecheck": "tsc --noEmit -p tsconfig.json"`；包入口直接指向源码（`"main": "./src/index.ts"`），运行测试前不需要构建依赖包 | `enterprise/packages/config/package.json` | 6-18 |
| 严格模式：`strict: true`、`noUncheckedIndexedAccess: true`、`noImplicitOverride: true`、`isolatedModules: true` | `enterprise/tsconfig.base.json` | 8-14 |
| 包内类型检查在起草时已经是红的：`src/__tests__/ecp-approval-workflow.test.ts(19,12)` 与 `(72,5)` 各一条 `TS2532`，与本规划无关 | `enterprise/packages/config/src/__tests__/ecp-approval-workflow.test.ts` | 19、72 |

### 2.2 v1.0 现有规则回归清单（逐条不变形）

下表每一条在改动后都必须原样成立；「现有测试」一列是 `enterprise/packages/config/src/__tests__/workflow-definition.test.ts` 里已经覆盖它的用例名。

| 编号 | v1.0 规则（不改） | 现有测试 |
| --- | --- | --- |
| V1-01 | 输入不是对象 → `工作流定义须为对象` | `rejects a non-record input and a wrong version` |
| V1-02 | `version` 不是 `"1.0.0"` → `工作流定义版本不合法` | `rejects a non-record input and a wrong version` |
| V1-03 | `nodes` 不是数组 → `工作流节点须为数组`（立即返回） | `rejects empty and oversized node lists` |
| V1-04 | 节点数须为 1 至 20 | `rejects empty and oversized node lists` |
| V1-05 | 节点不是对象 → `工作流节点[i]须为对象`；id 须匹配 `NODE_ID_RE`；id 不得重复 | `rejects malformed and duplicate node ids` |
| V1-06 | 节点类型不是 `prompt` → `节点 X 的类型 T 不被支持` | `rejects non-prompt node types naming the node and the actual type` |
| V1-07 | `config` 须为对象；`instruction` 须为字符串；去首尾空白后长度 1 至 4000 | `rejects empty, whitespace-only and over-limit instructions`、`rejects a missing config and an over-limit or non-string name` |
| V1-08 | `name` 可缺省；给了须为不超过 64 字的字符串 | `rejects a missing config and an over-limit or non-string name` |
| V1-09 | `edges` 缺省当作空数组；不是数组 → `工作流边须为数组` | `accepts a single node with omitted edges` |
| V1-10 | 边不是对象 → `工作流边[i]须为对象`；边带 `condition` → `边 a -> b 不支持 condition` | `rejects a condition-bearing edge` |
| V1-11 | 边指向未声明节点、自边、重复边均拒绝 | `rejects edges to undeclared nodes, self edges and duplicate edges` |
| V1-12 | 每个节点出度不超过 1、入度不超过 1 | `rejects fan-out branching, fan-in, multiple entries, cycles and broken chains` |
| V1-13 | 恰有一个入口节点；沿链必须走完所有节点 | 同上 |
| V1-14 | 规范化：节点按链序、边按链升序重建、指令去首尾空白、`name` 原样保留、`version` 为 `"1.0.0"`、边上只有 `source` 与 `target` 两个键 | `accepts a two-step chain and normalizes node order, edge order and trimmed instructions`、`accepts the canonical chain literal`、`accepts a single node with omitted edges` |

改动后 v1.0 路径只多一条规则：边带 `branch` 时拒绝（见 FR-2）。起草时带 `branch` 的 v1.0 边会被接受并在规范化时丢掉 `branch`，属于静默丢弃字段，按模块头注释的原则改为直接拒绝。

### 2.3 调用方清单

在 `enterprise/` 下搜索 `validateWorkflowDefinition`、`WorkflowDefinition`、`WorkflowNodeDefinition`、`WorkflowEdgeDefinition` 的全部使用点：

| 文件 | 符号与位置 | 用到的能力 | 类型扩展后 | 本规划的处理 |
| --- | --- | --- | --- | --- |
| `enterprise/packages/config/src/index.ts` | `export * from "./workflow-definition";`（第 4 行） | 整包导出 | 不受影响 | 不改 |
| `enterprise/apps/web-portal/src/lib/collab-room/agent-workflows.ts` | `loadAgentWorkflow`（第 61-69 行调用校验器）；`LoadedAgentWorkflow`（第 6 行）；`buildWorkflowStepMessages`（第 84-87 行读取 `node.config.instruction`） | 校验器、`WorkflowDefinition` 类型 | 第 87 行 `node.config.instruction` 报 `TS2339`（已用覆盖式类型检查复现） | 把 `LoadedAgentWorkflow.definition` 的类型收窄为 v1.0 定义类型，并在 `loadAgentWorkflow` 里对 `"1.1.0"` 失败关闭，见 5.5 |
| `enterprise/apps/web-portal/src/lib/collab-room/agent-reply.ts` | `workflowLoad`（第 313 行）、循环读取 `node.id` / `node.name`（第 357-378 行） | 经 `WorkflowLoadResult` 间接使用 | 不受影响 | 不改 |
| `enterprise/apps/admin-console/src/lib/db-stores/postgresql/workflows-store.ts` | `normalizeDefinition`（第 75-79 行）、`WorkflowRecord.definition`（第 23 行）、`.values({ ... definition ... })`（第 133-143 行）、`patch.definition = ...`（第 166 行） | 校验器、`WorkflowDefinition` 类型；把定义写进 `enterpriseWorkflows` 表 | 第 133 行 `TS2769`、第 166 行 `TS2322`（列类型仍是 v1.0 形状，已复现） | 同步表列的镜像类型后消失，文件本身不改，见 5.4 |
| `enterprise/apps/admin-console/src/lib/db-stores/mysql/workflows-store.ts` | 同上，行号相同 | 同上 | 同上 | 同上 |
| `enterprise/apps/admin-console/src/lib/workflows-store.ts` | `export type * from "./db-stores/postgresql/workflows-store";` | 类型转发 | 不受影响 | 不改 |
| `enterprise/apps/admin-console/src/app/api/admin/workflows/route.ts`、`[id]/route.ts` | 请求体里的 `definition` 类型是 `unknown`，直接交给存储层 | 无类型依赖 | 不受影响 | 不改 |
| `enterprise/packages/db-schema/src/schema/workflows.ts`、`mysql-schema/workflows.ts` | 手写的镜像类型 `WorkflowNodeDefinition` / `WorkflowEdgeDefinition` / `WorkflowDefinition`（第 12-29 行），用于 `definition` 列的 `$type<WorkflowDefinition>()` | 类型镜像 | 自身不报错，但让上面两个存储文件报错 | 按文件注释「config 侧改形状时须同步此处」同步镜像，见 5.4 |
| `enterprise/apps/admin-console/src/lib/__tests__/workflows-store.test.ts` | 第 140 行 `created.definition.nodes[1]?.config.instruction` | `WorkflowRecord.definition` 类型 | 第 140 行 `TS2339`（已复现） | 改为整节点相等断言，见 5.7 |
| `enterprise/packages/config/src/__tests__/workflow-definition.test.ts` | 第 30-31 行 `result.definition.nodes[0]?.config.instruction` | 成功分支的 `definition` 类型 | 第 30、31 行 `TS2339`（已复现；vitest 不做类型检查，运行仍通过） | 第 28 行加一句按 `version` 收窄，见 5.3 |
| `enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-workflows.test.ts`、`agent-reply.test.ts`、`enterprise/apps/admin-console/src/app/api/admin/workflows/__tests__/route.test.ts` | 构造 v1.0 定义字面量 | 类型 | 不受影响 | 不改 |

没有任何调用方对节点类型做 `switch` 或联合类型收窄；调用方行为一律不改，上面的改动只有两类：让类型通过的等价写法，以及 5.5 的失败关闭（它保持 `"1.1.0"` 定义在云端执行器上的可观察结果与改动前一致，改动前这类定义因版本不合法被判定为 `unavailable`）。

### 2.4 起草时的基线

| 检查 | 基线结果 |
| --- | --- |
| `pnpm --filter @agenticx/config exec vitest run src/__tests__/workflow-definition.test.ts` | 12 个用例通过 |
| `pnpm --filter @agenticx/db-schema typecheck` | 退出码 0 |
| `packages/config` 全包 `tsc` | 2 条错误，全部在 `ecp-approval-workflow.test.ts`，工作流定义相关文件 0 条 |
| `apps/web-portal` 全量 `tsc` | 19 条错误，全部在其它文件；`agent-workflows.ts`、`agent-reply.ts` 及其测试 0 条 |
| `apps/admin-console` 全量 `tsc` | 9 条错误，全部在其它文件；两个存储文件、路由、`workflows-store.test.ts` 0 条 |

这些基线错误不在本规划范围内，本规划不修；类型检查的判定方式见第 7 节。

## 3. In scope / Out of scope

### In scope

- 修改 `enterprise/packages/config/src/workflow-definition.ts`：类型定义、常量、版本分发、v1.0 边 `branch` 拒绝、新增 v1.1 校验与规范化函数 `validateV11Definition`。
- 修改 `enterprise/packages/config/src/__tests__/workflow-definition.test.ts`：第 28 行加一句按 `version` 收窄，其余 12 个用例的断言一字不改。
- 新增 `enterprise/packages/config/src/__tests__/workflow-definition-v11.test.ts`：v1.0 的 `branch` 拒绝用例与 v1.1 的全部用例。
- 修改 `enterprise/packages/db-schema/src/schema/workflows.ts` 与 `enterprise/packages/db-schema/src/mysql-schema/workflows.ts`：只替换第 12-29 行的镜像类型块。
- 修改 `enterprise/apps/web-portal/src/lib/collab-room/agent-workflows.ts`：`LoadedAgentWorkflow` 的类型名与 `loadAgentWorkflow` 的失败关闭条件。
- 修改 `enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-workflows.test.ts`：新增 1 个用例。
- 修改 `enterprise/apps/admin-console/src/lib/__tests__/workflows-store.test.ts`：改写第 140 行断言，新增 1 个用例。

### Out of scope

- 不实现 FlowRun 状态机、人工确认门、条件退回的执行、产物落盘、Studio API（C-05，属 `nat-06`）。
- 不做画布、自然语言生成草稿、试跑（`nat-07`）；不做定时运行（`nat-08`）；不做产物空间（`nat-09`）。
- 不改 `enterprise/apps/web-portal/src/lib/collab-room/agent-reply.ts` 的线性执行逻辑：云端执行器继续只执行 `"1.0.0"` 定义。
- 不改两个存储文件（`db-stores/postgresql/workflows-store.ts`、`db-stores/mysql/workflows-store.ts`）、`enterprise/apps/admin-console/src/lib/workflows-store.ts` 与两个路由文件。
- 不改数据库表结构，不生成迁移；`definition` 列仍是 JSON。
- 不新增环境变量开关：校验器是纯函数，回滚按提交范围（见第 8 节）。
- 不做「被引用节点是否一定先于引用节点执行」的支配关系分析：`input_refs`、`source_node` 只校验存在性与非自身；运行期遇到缺失的上游输出如何处理由 `nat-06` 定义。
- 不检测「强连通分量没有出口」这类运行期活锁结构，只拒绝只由前进边闭合的环路（FR-10）；运行期的步数上限由 `nat-06` 定义。
- 不修改 `enterprise/packages/config/src/__tests__/ecp-approval-workflow.test.ts` 及第 2.4 节列出的基线类型错误。
- 不新增依赖，不改任何 `package.json`、`tsconfig*.json`。
- 不替换数字专家、专家群聊、子智能体与企业房间（主规划非目标）；不新建网关、权限体系或团队平台服务。

## 4. 契约引用

实现主规划 `C-04 工作流定义 v1.1`，原样照抄：

- 位置：`enterprise/packages/config/src/workflow-definition.ts`。`version` 接受 `"1.0.0"` 与 `"1.1.0"`；`"1.0.0"` 行为与现有校验完全一致（回归不破）。
- v1.1 节点类型：`prompt`（沿用）、`role_step`（`config: {agent_id, instruction, input_refs?, output_contract?}`）、`human_confirm`（`config: {approver, summary?, allow_return?, on_timeout?}`）、`condition`（`config: {predicate, true_target, false_target}`）、`artifact_out`（`config: {title_template, path_template, source_node}`）。
- 边：`prompt` / `role_step` / `artifact_out` 的出边沿用线性约束；`condition` 必须有两条带 `branch: "true" | "false"` 的出边指向 `true_target` / `false_target`，`branch` 字段仅 `condition` 节点出边允许；`human_confirm` 最多一条默认出边 + 可选 `branch: "return"` 退回边。
- 节点上限 `WORKFLOW_NODE_MAX = 20`；`WORKFLOW_INSTRUCTION_MAX = 4000` 沿用。

只为类型对得上而参考的 `C-05 FlowRun 状态机`：`condition` 判定为假时触发 `return` 并记录退回节点，因此本规划把 `branch: "false"` 的边与 `branch: "return"` 的边都当作「由判定节点决定是否走的边」，环路只能由这两类边闭合（见 D3）。`human_confirm` 不存在跳过配置，因此 `on_timeout` 没有「自动通过」的取值（见 D4）。

主规划验收门波 3 中属于本规划的一句：`validateWorkflowDefinition` v1.0 回归用例与 v1.1 新用例全绿。

### 4.1 本子规划定下的取舍

| 编号 | 取舍 | 原因 |
| --- | --- | --- |
| D1 | 成功分支的 `definition` 类型是按 `version` 区分的联合类型：`WorkflowDefinition = WorkflowDefinitionV1 \| WorkflowDefinitionV11` | 调用方可以用 `definition.version` 收窄到确定形状；不引入运行时开关 |
| D2 | v1.0 路径的代码原样保留，`"1.1.0"` 在函数入口处分发到独立函数 `validateV11Definition`；v1.0 路径只加一条「边带 `branch` 即拒绝」 | 回归不靠重写保证，靠「旧代码没动」保证 |
| D3 | 边分两类。前进边：不带 `branch` 的默认边与 `branch: "true"` 的边。判定边：`branch: "false"` 的边与 `branch: "return"` 的边。前进边构成的子图必须无环；判定边可以指向更早的节点，也可以指向只被它进入的节点（例如「退回去补证据」的节点） | 环路必须经过一个会做判定的节点，否则运行器会无限循环；与 C-05「判定为假即退回」一致 |
| D4 | `human_confirm` 规范化后 `allow_return` 恒有值，缺省 `true`；`on_timeout` 恒有值，取值 `"wait" \| "fail" \| "return"`，缺省 `"wait"` | 没有人工确认结果时最保守的行为是继续等待；不提供自动通过 |
| D5 | `human_confirm` 与 `condition` 的出边上限按 C-04：`human_confirm` 最多一条默认出边、最多一条退回边，两者都可以没有（作为流程终点）；`condition` 恰好一条 `true` 边加一条 `false` 边 | 原样照抄契约 |
| D6 | v1.1 允许多个节点指向同一个节点（汇合），不沿用 v1.0 的「不支持汇合」 | 条件分支与退回边会自然汇合 |
| D7 | 长文本字段上限新设 `WORKFLOW_CONFIG_TEXT_MAX = 2000`，用于 `predicate`、`summary`、`output_contract`、`title_template`、`path_template`；`agent_id` 与 `approver` 去首尾空白后 1 至 64 字；`instruction`（含 `role_step.instruction`）沿用 4000 | 防止无上限载荷；指令沿用原常量 |
| D8 | `artifact_out.path_template` 必须是相对路径：不以 `/` 开头、不含反斜杠、按 `/` 切开后每一段非空且不是 `.` 或 `..` | 该字段之后会变成产物空间里的文件路径，定义层先挡住路径穿越的静态写法；模板占位符在运行期展开后的值由 `nat-06` 再校验 |
| D9 | 引用字段（`input_refs` 的元素、`source_node`、`true_target`、`false_target`）必须是合法节点 id、必须已声明、不得指向节点自身；`input_refs` 内不得重复 | 拒绝悬空引用 |
| D10 | 云端线性执行器对 `"1.1.0"` 定义失败关闭，返回 `unavailable`，日志事件名不变 | 线性执行器会把每个节点都当成一步模型调用，放行会绕过人工确认；改动前这类定义本来就是 `unavailable` |
| D11 | `enterprise/packages/db-schema` 下两份镜像类型随本规划同步 | 不同步则两个存储文件的 `.values()` 与 `patch.definition` 编译失败；类型镜像的同步方式写在那个文件自己的注释里 |

## 5. 改动清单

### 5.1 `enterprise/packages/config/src/workflow-definition.ts`

- 位置一：文件头注释（第 1-13 行，锚点 ` * 工作流定义的纯函数校验与规范化（ED-112）。`）。
  - 改之前：注释写明「节点只允许 `prompt` 一种，整图必须是单条完整链」。
  - 改之后：把头注释替换为下面这段，说明两套规则与规范化内容（原因：文件行为变了，注释必须与行为一致）：

```ts
/**
 * 工作流定义的纯函数校验与规范化（ED-112；v1.1 见 Near 团队 nat-05）。
 *
 * 定义是结构化 JSON 而非代码包，按 `version` 分两套规则：
 *
 * - `1.0.0`：节点只允许 `prompt`，边不带 `branch`，整图必须是单条完整链
 *   （每节点入度/出度不超过 1、恰有一个入口、沿链走完所有节点）。规则与
 *   ED-112 落地时逐字一致，只新增一条：边带 `branch` 时拒绝（以前会被
 *   静默丢弃）。
 * - `1.1.0`：节点允许 `prompt` / `role_step` / `human_confirm` / `condition` /
 *   `artifact_out` 五种，边可带 `branch`（`true` / `false` / `return`）。
 *   前进边（默认边与 `branch: "true"`）构成的有向图必须无环；入口唯一且
 *   所有节点从入口可达（沿任意边）；`input_refs` / `source_node` /
 *   `true_target` / `false_target` 引用的节点必须已声明且不是节点自身。
 *
 * 除 `branch` 外，边上的其它条件字段、工具节点、`${}` 之外的模板语义一律
 * 不接受——校验层直接拒绝，不留部分执行或静默丢弃字段的口子。指令文本按
 * 原文注入，不做变量替换，所以 `${...}` 只是普通字符。
 *
 * 本函数不抛错：失败以 errors 数组返回，由存储层决定如何报错；成功返回
 * 规范化拷贝（节点按从入口出发的确定顺序、边按起点顺序与 branch 次序排
 * 列、指令去首尾空白、v1.1 的 `human_confirm` 补齐 `allow_return` /
 * `on_timeout` 默认值），存储与执行都只消费规范化结果。
 */
```

- 位置二：类型定义块（第 15-30 行，锚点 `export type WorkflowNodeType = "prompt";` 到 `export type WorkflowDefinition = {` 的整块）。
  - 改之前：`WorkflowNodeType` 只有 `"prompt"`，`WorkflowNodeDefinition` 是单一对象类型，`WorkflowDefinition.version` 只有 `"1.0.0"`。
  - 改之后：整块替换为下面的类型（原因：D1、C-04 的节点与边形状）。`WorkflowDefinitionValidation`（第 32-34 行）不改。

```ts
export type WorkflowDefinitionVersion = "1.0.0" | "1.1.0";

export type WorkflowNodeType =
  | "prompt"
  | "role_step"
  | "human_confirm"
  | "condition"
  | "artifact_out";

export type WorkflowPromptNode = {
  id: string;
  type: "prompt";
  name?: string;
  config: { instruction: string };
};

export type WorkflowRoleStepNode = {
  id: string;
  type: "role_step";
  name?: string;
  config: {
    agent_id: string;
    instruction: string;
    input_refs?: string[];
    output_contract?: string;
  };
};

export type WorkflowHumanConfirmTimeout = "wait" | "fail" | "return";

export type WorkflowHumanConfirmNode = {
  id: string;
  type: "human_confirm";
  name?: string;
  config: {
    approver: string;
    summary?: string;
    allow_return: boolean;
    on_timeout: WorkflowHumanConfirmTimeout;
  };
};

export type WorkflowConditionNode = {
  id: string;
  type: "condition";
  name?: string;
  config: { predicate: string; true_target: string; false_target: string };
};

export type WorkflowArtifactOutNode = {
  id: string;
  type: "artifact_out";
  name?: string;
  config: { title_template: string; path_template: string; source_node: string };
};

export type WorkflowNodeDefinition =
  | WorkflowPromptNode
  | WorkflowRoleStepNode
  | WorkflowHumanConfirmNode
  | WorkflowConditionNode
  | WorkflowArtifactOutNode;

export type WorkflowEdgeBranch = "true" | "false" | "return";

export type WorkflowEdgeDefinition = {
  source: string;
  target: string;
  branch?: WorkflowEdgeBranch;
};

/** v1.0 定义：单链 prompt 节点。 */
export type WorkflowDefinitionV1 = {
  version: "1.0.0";
  nodes: WorkflowPromptNode[];
  edges: WorkflowEdgeDefinition[];
};

/** v1.1 定义：五种节点与带 branch 的边。 */
export type WorkflowDefinitionV11 = {
  version: "1.1.0";
  nodes: WorkflowNodeDefinition[];
  edges: WorkflowEdgeDefinition[];
};

/** 校验器接受的全部定义，按 `version` 区分。 */
export type WorkflowDefinition = WorkflowDefinitionV1 | WorkflowDefinitionV11;
```

- 位置三：常量区（第 36-40 行，锚点 `export const WORKFLOW_INSTRUCTION_MAX = 4000;` 与 `const NODE_NAME_MAX = 64;`）。
  - 改之前：只有两个导出常量和两个私有常量。
  - 改之后：在 `WORKFLOW_INSTRUCTION_MAX` 之后追加一个导出常量，在 `NODE_NAME_MAX` 之后追加四个私有常量（原因：D3、D4、D7）：

```ts
/** v1.1 节点 config 里长文本字段（predicate、summary、output_contract、title_template、path_template）的字数上限。 */
export const WORKFLOW_CONFIG_TEXT_MAX = 2000;
```

```ts
/** v1.1 的 agent_id、approver 去首尾空白后的字数上限。 */
const ACTOR_TEXT_MAX = 64;
const V11_NODE_TYPES: ReadonlySet<string> = new Set([
  "prompt",
  "role_step",
  "human_confirm",
  "condition",
  "artifact_out",
]);
const HUMAN_CONFIRM_TIMEOUTS: ReadonlySet<string> = new Set(["wait", "fail", "return"]);
/** 出边的固定次序：默认边 0，true 1，false 2，return 3。 */
const EDGE_BRANCH_RANK: Record<WorkflowEdgeBranch, number> = { true: 1, false: 2, return: 3 };
```

- 位置四：`isRecord` 函数（第 42-44 行，锚点 `function isRecord(value: unknown): value is Record<string, unknown> {`）之后追加两个模块级小函数（原因：v1.1 校验与规范化都要用）：

```ts
function edgeRank(branch: WorkflowEdgeBranch | undefined): number {
  return branch === undefined ? 0 : EDGE_BRANCH_RANK[branch];
}

function isBranch(value: unknown): value is WorkflowEdgeBranch {
  return value === "true" || value === "false" || value === "return";
}
```

- 位置五：`validateWorkflowDefinition` 开头（第 46-50 行，锚点 `if (!isRecord(input)) {` 到 `return { ok: false, errors: ["工作流定义须为对象"] };`）。
  - 改之前：对象检查之后直接进入 v1.0 规则。
  - 改之后：在对象检查的右花括号之后、`const errors: string[] = [];` 之前插入一行（原因：D2）：

```ts
  if (input.version === "1.1.0") {
    return validateV11Definition(input);
  }
```

- 位置六：第 65 行，锚点 `const nodesById = new Map<string, WorkflowNodeDefinition>();`。
  - 改之前：`new Map<string, WorkflowNodeDefinition>()`。
  - 改之后：`new Map<string, WorkflowPromptNode>()`（原因：v1.0 路径产出的节点只能是 prompt 节点，否则成功返回值的类型对不上 `WorkflowDefinitionV1`；运行行为不变）。

- 位置七：边循环里的 `condition` 检查（第 136-138 行，锚点 `errors.push(\`边 ${source} -> ${target} 不支持 condition\`);`）。
  - 改之前：只拒绝 `condition` 字段。
  - 改之后：在该 `if` 块之后紧接着插入（原因：FR-2，v1.0 不接受分支）：

```ts
    if (rawEdge.branch !== undefined) {
      errors.push(`边 ${source} -> ${target} 不支持 branch`);
    }
```

- 位置八：文件末尾（第 203 行函数右花括号之后）追加 v1.1 的全部代码（原因：C-04）。追加顺序固定：`type V11Edge`、`type NodeRef`、四个读取函数、`isSafePathTemplate`、`validateV11Definition`。逐条规则、文案与执行顺序见 5.2。

```ts
type V11Edge = { source: string; target: string; branch: WorkflowEdgeBranch | undefined };
type NodeRef = { label: string; key: string; ref: string; owner: string };

/** instruction 字段：与 v1.0 同一条规则、同一组文案。 */
function readInstruction(config: Record<string, unknown>, label: string, errors: string[]): string | null;
/** 必填文本字段：去首尾空白后长度须为 1 至 max；通过返回去空白后的文本，否则返回 null。 */
function readRequiredText(config: Record<string, unknown>, key: string, label: string, max: number, errors: string[]): string | null;
/** 可选文本字段：缺省返回 undefined 且不报错；给了就调用 readRequiredText。 */
function readOptionalText(config: Record<string, unknown>, key: string, label: string, max: number, errors: string[]): string | undefined;
/** 引用其它节点的字段：只查 id 形状（NODE_ID_RE），存在性由 validateV11Definition 统一核对。 */
function readNodeRef(config: Record<string, unknown>, key: string, label: string, errors: string[]): string | null;
function isSafePathTemplate(value: string): boolean;
function validateV11Definition(input: Record<string, unknown>): WorkflowDefinitionValidation;
```

### 5.2 v1.1 校验规则与规范化（`validateV11Definition` 的完整规格）

函数不抛错，错误只收集到 `errors: string[]`；只有两处立即返回：`nodes` 不是数组、`edges` 不是数组（带上已收集的错误）。其余规则全部执行完再统一返回。错误文案沿用现有写法：节点错误以 `节点 <label>` 开头，边错误以 `边 <source> -> <target>` 开头，整图错误以 `工作流` 开头；`label` 与 v1.0 相同，取节点 `id`，`id` 为空字符串时取 `#<下标>`。

**第一步：节点数组与公共字段**（对 `nodes` 的每个元素依次执行）

| 编号 | 条件 | 结果（错误文案） |
| --- | --- | --- |
| N1 | `input.nodes` 不是数组 | 立即返回 `工作流节点须为数组` |
| N2 | 节点数不在 1 至 `WORKFLOW_NODE_MAX` | `工作流节点数量须为 1 至 20 个，实际 N 个` |
| N3 | 节点不是对象 | `工作流节点[i]须为对象`，跳过该节点 |
| N4 | `id` 不匹配 `NODE_ID_RE` | `节点 <label> 的 id 不合法` |
| N5 | `id` 与前面节点重复 | `节点 id 重复：<id>` |
| N6 | `type` 不在五种类型内（含非字符串） | `节点 <label> 的类型 <String(type)> 不被支持`；该节点不再校验 `config` |
| N7 | `name` 给了但不是字符串或超过 64 字 | `节点 <label> 的名称须为不超过 64 字的字符串` |
| N8 | `config` 不是对象 | `节点 <label> 的 config 须为对象` |

**第二步：按 `type` 校验 `config`**（`config` 是对象且类型已知时）

| 编号 | 节点类型与字段 | 条件 | 结果 |
| --- | --- | --- | --- |
| P1 | `prompt`：`instruction` | 不是字符串 | `节点 <label> 的指令须为字符串` |
| P2 | 同上 | 去首尾空白后长度不在 1 至 4000 | `节点 <label> 的指令长度须为 1 至 4000 字，实际 N 字` |
| RS1 | `role_step`：`agent_id` | 不是字符串 | `节点 <label> 的 agent_id 须为字符串` |
| RS2 | 同上 | 去首尾空白后长度不在 1 至 64 | `节点 <label> 的 agent_id 长度须为 1 至 64 字，实际 N 字` |
| RS3 | `role_step`：`instruction` | 同 P1、P2 | 同 P1、P2 |
| RS4 | `role_step`：`input_refs` | 给了但不是数组 | `节点 <label> 的 input_refs 须为数组` |
| RS5 | 同上 | 第 i 个元素不是字符串或不匹配 `NODE_ID_RE` | `节点 <label> 的 input_refs[i] 须为合法的节点 id` |
| RS6 | 同上 | 数组内重复 | `节点 <label> 的 input_refs 重复引用：<ref>` |
| RS7 | `role_step`：`output_contract` | 给了但不是字符串 | `节点 <label> 的 output_contract 须为字符串` |
| RS8 | 同上 | 去首尾空白后长度不在 1 至 2000 | `节点 <label> 的 output_contract 长度须为 1 至 2000 字，实际 N 字` |
| HC1 | `human_confirm`：`approver` | 不是字符串 | `节点 <label> 的 approver 须为字符串` |
| HC2 | 同上 | 去首尾空白后长度不在 1 至 64 | `节点 <label> 的 approver 长度须为 1 至 64 字，实际 N 字` |
| HC3 | `human_confirm`：`summary` | 给了但不是字符串 | `节点 <label> 的 summary 须为字符串` |
| HC4 | 同上 | 去首尾空白后长度不在 1 至 2000 | `节点 <label> 的 summary 长度须为 1 至 2000 字，实际 N 字` |
| HC5 | `human_confirm`：`allow_return` | 给了但不是布尔值 | `节点 <label> 的 allow_return 须为布尔值` |
| HC6 | `human_confirm`：`on_timeout` | 给了但不在 `wait` / `fail` / `return` 内 | `节点 <label> 的 on_timeout 取值 <String(值)> 不被支持` |
| HC7 | `human_confirm`：`allow_return` 与 `on_timeout` | `allow_return` 为 `false` 且 `on_timeout` 为 `"return"` | `节点 <label> 的 allow_return=false 与 on_timeout=return 不能同时配置` |
| C1 | `condition`：`predicate` | 不是字符串 | `节点 <label> 的 predicate 须为字符串` |
| C2 | 同上 | 去首尾空白后长度不在 1 至 2000 | `节点 <label> 的 predicate 长度须为 1 至 2000 字，实际 N 字` |
| C3 | `condition`：`true_target`、`false_target` | 不是字符串或不匹配 `NODE_ID_RE` | `节点 <label> 的 <字段名> 须为合法的节点 id` |
| A1 | `artifact_out`：`title_template`、`path_template` | 不是字符串 | `节点 <label> 的 <字段名> 须为字符串` |
| A2 | 同上 | 去首尾空白后长度不在 1 至 2000 | `节点 <label> 的 <字段名> 长度须为 1 至 2000 字，实际 N 字` |
| A3 | `artifact_out`：`path_template` | 不满足 D8 | `节点 <label> 的 path_template 只能是相对路径，路径段不得为空、"." 或 ".."，不得含反斜杠` |
| A4 | `artifact_out`：`source_node` | 不是字符串或不匹配 `NODE_ID_RE` | `节点 <label> 的 source_node 须为合法的节点 id` |

HC7 在第五步出边检查之前判定：这两个配置互相矛盾（有退回边违反 O10，没有退回边违反 O11，无论有没有出边都无解），命中后只报这一条，第五步不再为该节点叠加 O10、O11。

规范化节点对象在 `id` 被接受（通过 N4、N5 的首次出现）、类型已知且该节点 `config` 没有任何错误时生成，键顺序固定为 `id`、`type`、`name`（给了才有）、`config`。`config` 的键顺序与缺省规则：

| 类型 | `config` 键顺序 | 缺省与空白处理 |
| --- | --- | --- |
| `prompt` | `instruction` | 去首尾空白 |
| `role_step` | `agent_id`、`instruction`、`input_refs`（给了才有）、`output_contract`（给了才有） | 四个文本都去首尾空白；`input_refs` 给了空数组时保留空数组 |
| `human_confirm` | `approver`、`summary`（给了才有）、`allow_return`、`on_timeout` | `allow_return` 缺省 `true`；`on_timeout` 缺省 `"wait"`；两者规范化后恒有值 |
| `condition` | `predicate`、`true_target`、`false_target` | `predicate` 去首尾空白 |
| `artifact_out` | `title_template`、`path_template`、`source_node` | 两个模板去首尾空白 |

`config` 里没有列出的字段不报错，也不进入规范化结果（与 v1.0 对节点未知字段的处理一致）。

**第三步：引用存在性**（全部节点处理完之后，对第二步登记的每个引用执行；`key` 取 `input_refs`、`true_target`、`false_target`、`source_node`）

| 编号 | 条件 | 结果 |
| --- | --- | --- |
| R1 | 被引用的 id 不在已声明的节点 id 集合内 | `节点 <label> 的 <key> 引用了未声明的节点：<ref>` |
| R2 | 被引用的 id 等于引用者自己的 id | `节点 <label> 的 <key> 不得引用节点自身：<ref>` |

**第四步：边的基础规则**（对 `edges` 的每个元素依次执行）

| 编号 | 条件 | 结果 |
| --- | --- | --- |
| E1 | `edges` 缺省视为空数组；不是数组 | 立即返回 `工作流边须为数组` |
| E2 | 边不是对象 | `工作流边[i]须为对象` |
| E3 | 带 `condition` 字段 | `边 <source> -> <target> 不支持 condition` |
| E4 | 带 `branch` 但取值不是 `"true"` / `"false"` / `"return"` | `边 <source> -> <target> 的 branch 取值 <String(值)> 不被支持`，该边按不带 `branch` 继续检查 |
| E5 | `source` 或 `target` 不是已声明的节点 id | `边 <source> -> <target> 指向未声明的节点`，该边不再继续 |
| E6 | `source` 等于 `target` | `边 <source> -> <target> 不允许自边`，该边不再继续 |
| E7 | `<source>-><target>#<branch 或空串>` 与前面的边重复 | `边 <source> -> <target> 重复`，该边不再继续 |

通过 E1 至 E7 的边按「起点」分组，供后续步骤使用。

**第五步：出边按起点类型约束**（对每个 `config` 没有错误的节点执行，节点没有任何出边时按空出边列表检查；`config` 有错误的节点跳过，因为第二步已经报错）

| 编号 | 起点类型 | 条件 | 结果 |
| --- | --- | --- | --- |
| O1 | `prompt`、`role_step`、`artifact_out` | 任一出边带 `branch` | `边 <source> -> <target> 不允许带 branch` |
| O2 | 同上 | 出边多于一条 | `节点 <source> 最多只能有一条出边，实际 N 条` |
| O3 | `condition` | 任一出边的 `branch` 不是 `"true"` 或 `"false"`（含不带 `branch`） | `边 <source> -> <target> 的 branch 须为 true 或 false` |
| O4 | 同上 | `branch: "true"` 的出边不是恰好一条，或 `branch: "false"` 的出边不是恰好一条（节点没有任何出边时同样适用） | `节点 <source> 须恰有一条 branch 为 true 的出边和一条 branch 为 false 的出边，实际 true X 条、false Y 条` |
| O5 | 同上 | 唯一的 `true` 出边终点不等于 `config.true_target` | `节点 <source> 的 branch 为 true 的出边指向 <终点>，与 true_target <config.true_target> 不一致` |
| O6 | 同上 | 唯一的 `false` 出边终点不等于 `config.false_target` | `节点 <source> 的 branch 为 false 的出边指向 <终点>，与 false_target <config.false_target> 不一致` |
| O7 | `human_confirm` | 任一出边的 `branch` 既不是缺省也不是 `"return"` | `边 <source> -> <target> 的 branch 须为 return` |
| O8 | 同上 | 不带 `branch` 的默认出边多于一条 | `节点 <source> 最多只能有一条默认出边，实际 N 条` |
| O9 | 同上 | `branch: "return"` 的退回边多于一条 | `节点 <source> 最多只能有一条退回边，实际 N 条` |
| O10 | 同上 | `allow_return` 为 `false` 且有退回边 | `节点 <source> 配置了 allow_return=false，不允许退回边` |
| O11 | 同上 | `on_timeout` 为 `"return"` 且没有退回边（节点没有任何出边时同样适用） | `节点 <source> 配置了 on_timeout=return，必须有一条 branch 为 return 的退回边` |

**第六步：入口、前进边无环、可达**

术语：前进入度 = 以该节点为终点的「不带 `branch` 的边」加「`branch: "true"` 的边」的条数。`reachableFrom(id)` = 从 `id` 出发沿任意边（含 `false` 与 `return` 边）能到达的全部节点集合（含自身）。

| 编号 | 条件 | 结果 |
| --- | --- | --- |
| G1 | 入口候选 = 前进入度为 0 的节点。入口 = 入口候选中满足「它的 `reachableFrom` 包含全部入口候选」的节点。入口不是恰好一个 | `工作流须恰有一个入口节点，实际 N 个`（N 为入口候选的个数） |
| G2 | 沿前进边做深度优先遍历：先从入口开始，入口的遍历结束后，按节点声明顺序对每个尚未被前进边遍历到的节点（遍历状态仍为未访问）都执行一遍该遍历；遍历中遇到指向「正在遍历中」节点的边 | `工作流存在只由默认边或 branch 为 true 的边闭合的环路：a -> b -> a`（从环路的起点开始列出闭合路径） |
| G3 | `reachableFrom(入口)` 不包含全部已声明节点 | `工作流有 N 个节点从入口不可达：<id1>、<id2>`（按节点声明顺序） |

G2、G3 只在 G1 通过时执行。

只从入口遍历会漏掉只能经 `false` 边或 `return` 边到达的区域里的纯前进边环路，所以入口的遍历结束后，还要对每个遍历状态仍为未访问的节点各执行一遍该遍历；各次遍历共用同一份三态标记。

**第七步：规范化**（仅当 `errors` 为空）

- 节点顺序：从入口出发做先序深度优先遍历；每个节点的出边按 `edgeRank` 升序依次访问（默认边、`true`、`false`、`return`），已访问的节点不重复放入。
- 边顺序：按上面得到的节点顺序逐个起点输出它的全部出边，同一终点的多条边仍按 `edgeRank` 升序。
- 边的形状：不带 `branch` 的边输出 `{ source, target }`（没有 `branch` 键）；带 `branch` 的边输出 `{ source, target, branch }`。
- 返回 `{ ok: true, definition: { version: "1.1.0", nodes, edges } }`。

G2 的遍历用显式栈加三态标记实现（0 未访问、1 遍历中、2 已完成），不用递归；节点上限是 20，递归深度不会成为问题，选显式栈是为了与 v1.0 的迭代写法保持一致。

### 5.3 `enterprise/packages/config/src/__tests__/workflow-definition.test.ts`

- 位置：第一个用例 `accepts a two-step chain and normalizes node order, edge order and trimmed instructions`（第 20-34 行），锚点 `const result = validateWorkflowDefinition(shuffled);` 下面的 `if (!result.ok) throw new Error("expected ok");`。
- 改之前：`if (!result.ok) throw new Error("expected ok");`
- 改之后：`if (!result.ok || result.definition.version !== "1.0.0") throw new Error("expected ok");`（原因：成功分支现在是联合类型，按 `version` 收窄后第 30-31 行的 `config.instruction` 才能通过类型检查；断言与构造数据都不变。文件里其它 `if (!result.ok) throw new Error("expected ok");` 不动）。

### 5.4 `enterprise/packages/db-schema/src/schema/workflows.ts` 与 `enterprise/packages/db-schema/src/mysql-schema/workflows.ts`

- 位置：两个文件各自的第 12-29 行，锚点以 `/**\n * definition 列的静态形状：与 @agenticx/config 的 WorkflowDefinition 结构` 开始，以 `  edges: WorkflowEdgeDefinition[];\n};` 结束。
- 改之前：注释之后是三个类型：`WorkflowNodeDefinition`（只有 `prompt`）、`WorkflowEdgeDefinition`（只有 `source` 与 `target`）、`WorkflowDefinition`（`version: "1.0.0"`）。
- 改之后：原注释六行保留，只把第 5 行括号里的「单链 prompt 节点」改成「v1.0 为单链 prompt 节点；v1.1 另含 role_step、human_confirm、condition、artifact_out 节点与带 branch 的边」，让注释与下面的类型一致；然后把注释下面的三个类型整体替换为 5.1 位置二里从 `export type WorkflowDefinitionVersion` 到 `export type WorkflowDefinition = ...` 的同一段类型声明，两个文件内容完全相同（原因：D11；这两个文件的注释要求与 config 侧结构恒等，且包的 `rootDir` 约束不允许直接导入 config 的类型）。文件其余部分（`enterpriseWorkflows` 表定义、`WorkflowRow`、`NewWorkflowRow`）不动。

### 5.5 `enterprise/apps/web-portal/src/lib/collab-room/agent-workflows.ts`

- 位置一：第 1 行导入，锚点 `import { groupCapabilityIdsByKind, validateWorkflowDefinition, type WorkflowDefinition } from "@agenticx/config";`。
  - 改之前：导入 `type WorkflowDefinition`。
  - 改之后：`import { groupCapabilityIdsByKind, validateWorkflowDefinition, type WorkflowDefinitionV1 } from "@agenticx/config";`
- 位置二：第 6 行，锚点 `export type LoadedAgentWorkflow = { id: string; slug: string; definition: WorkflowDefinition };`。
  - 改之前：`definition: WorkflowDefinition`。
  - 改之后：`definition: WorkflowDefinitionV1`。
- 位置三：`loadAgentWorkflow` 第 61-62 行，锚点 `const validation = validateWorkflowDefinition(row.definition);` 与下一行 `if (!validation.ok) {`。
  - 改之前：`if (!validation.ok) {`
  - 改之后：`if (!validation.ok || validation.definition.version !== "1.0.0") {`
  - 原因：D10。`buildWorkflowStepMessages` 与 `agent-reply.ts` 不改，因为它们的入参类型已经收窄为 v1.0 定义。日志事件名保持 `room.agent.workflow_invalid`。

### 5.6 `enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-workflows.test.ts`

- 位置：`describe("loadAgentWorkflow")` 内，锚点 `it("returns unavailable for multiple workflow bindings instead of taking the first", async () => {` 之前。
- 改之前：没有针对 `"1.1.0"` 行的用例。
- 改之后：新增用例 `returns unavailable when the stored definition is version 1.1.0`，内容见 `AC-12.1`（原因：D10 需要一条先写、先失败的测试钉住）。

### 5.7 `enterprise/apps/admin-console/src/lib/__tests__/workflows-store.test.ts`

- 位置一：第 140 行，锚点 `expect(created.definition.nodes[1]?.config.instruction).toBe("总结");`。
  - 改之前：`expect(created.definition.nodes[1]?.config.instruction).toBe("总结");`
  - 改之后：`expect(created.definition.nodes[1]).toEqual({ id: "summarize", type: "prompt", config: { instruction: "总结" } });`
  - 原因：`WorkflowRecord.definition` 现在是联合类型，`config.instruction` 不能直接取；改成整节点相等，断言只增强不放宽。
- 位置二：锚点 `it("rejects an invalid slug, an invalid status and an invalid definition without inserting", async () => {` 之前。
  - 改之后：新增用例 `stores a v1.1 definition normalized with human_confirm defaults kept explicit`，内容见 `AC-12.2`（原因：钉住「存储层接受并规范化 v1.1 定义」）。

## 6. FR / NFR / AC

测试文件简称：`v11 测试文件` 指 `enterprise/packages/config/src/__tests__/workflow-definition-v11.test.ts`；`v10 测试文件` 指 `enterprise/packages/config/src/__tests__/workflow-definition.test.ts`。v11 测试文件固定包含这些构造函数，下面的构造数据都用它们书写：`prompt(id, instruction = "做点事", extra = {})`、`roleStep(id, config = {})`（默认 `agent_id` 为 `"reviewer"`、`instruction` 为 `"审一遍"`）、`humanConfirm(id, config = {})`（默认 `approver` 为 `"mentor"`）、`condition(id, trueTarget, falseTarget)`（默认 `predicate` 为 `"ok"`）、`artifactOut(id, sourceNode)`（默认 `title_template` 为 `"报告"`、`path_template` 为 `"reports/out.md"`）、`edge(source, target, branch?)`（`branch` 缺省时不输出该键）；辅助函数 `errorsOf(input)` 返回 `errors.join(";")` 并先断言 `ok` 为 `false`。

- **FR-1**：WHEN 输入是对象且 `version === "1.1.0"`，THEN 按 v1.1 规则校验；WHEN `version` 是其它任何值，THEN 按 v1.0 规则校验，其中不等于 `"1.0.0"` 时返回 `工作流定义版本不合法`。
  - AC-1.1：`v11 测试文件` 的 `rejects every version except 1.0.0 and 1.1.0`：对一个合法 v1.1 流程（节点 `collect`（prompt）→ `check`（condition，`true_target` 为 `write`、`false_target` 为 `collect`）→ `write`（role_step）→ `gate`（human_confirm）→ `save`（artifact_out，`source_node` 为 `write`），边 `collect->check`、`check->write`（true）、`check->collect`（false）、`write->gate`、`gate->save`、`gate->write`（return））依次把 `version` 换成 `"2.0.0"`、`"1.1"`、`"1.0"`、`"1.1.0 "`、`1`、`null`、`undefined`，断言 `ok` 为 `false` 且 `errors.join(";")` 包含 `工作流定义版本不合法`。
  - AC-1.2：`v10 测试文件` 的 `rejects a non-record input and a wrong version` 原样通过（断言 `version: "2.0.0"` 的错误包含 `工作流定义版本不合法`）。

- **FR-2**：WHEN `version === "1.0.0"`，THEN 2.2 节 V1-01 至 V1-14 全部成立，规范化结果与现在完全一致；并且边上出现 `branch` 字段时返回失败，错误为 `边 <source> -> <target> 不支持 branch`；v1.0 定义里出现 v1.1 的节点类型时仍然返回 `节点 <label> 的类型 <type> 不被支持`。
  - AC-2.1：`v10 测试文件` 的 12 个用例原样通过：`accepts a two-step chain and normalizes node order, edge order and trimmed instructions`、`accepts the canonical chain literal`、`accepts a single node with omitted edges`、`rejects a non-record input and a wrong version`、`rejects empty and oversized node lists`、`rejects malformed and duplicate node ids`、`rejects non-prompt node types naming the node and the actual type`、`rejects empty, whitespace-only and over-limit instructions`、`rejects a missing config and an over-limit or non-string name`、`rejects edges to undeclared nodes, self edges and duplicate edges`、`rejects a condition-bearing edge`、`rejects fan-out branching, fan-in, multiple entries, cycles and broken chains`（其中第一个用例只按 5.3 加了一句收窄，断言不变）。
  - AC-2.2：`v11 测试文件` 的 `rejects a branch-bearing edge under version 1.0.0`：输入 `{ version: "1.0.0", nodes: [prompt("a"), prompt("b")], edges: [{ source: "a", target: "b", branch }] }`，`branch` 依次为 `"true"`、`"false"`、`"return"`，断言 `ok` 为 `false` 且 `errors` 恰好等于 `["边 a -> b 不支持 branch"]`。
  - AC-2.3：调用方回归，以下现有测试原样通过：`enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-workflows.test.ts` 的 `loadAgentWorkflow` 7 个原有用例与 `buildWorkflowStepMessages` 3 个用例；`enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-reply.test.ts` 的 `executes a bound two-step workflow sequentially and replies with the final step` 及该文件全部 20 个用例；`enterprise/apps/admin-console/src/lib/__tests__/workflows-store.test.ts` 的 7 个原有用例（其中 `creates a workflow under the default tenant with the definition normalized` 只按 5.7 改写一条断言）；`enterprise/apps/admin-console/src/app/api/admin/workflows/__tests__/route.test.ts` 的全部 10 个用例。

- **FR-3**：WHEN 按 v1.1 规则校验节点数组和节点的公共字段，THEN N1 至 N8 按表执行；20 个节点合法，21 个节点失败；节点类型只接受五种。
  - AC-3.1：`v11 测试文件` 的 `rejects wrong node counts, malformed ids and duplicate ids under 1.1.0`：`nodes: []` 断言包含 `工作流节点数量须为 1 至 20 个，实际 0 个`；21 个 `prompt` 节点连成链断言包含 `实际 21 个`；20 个节点连成链断言 `ok` 为 `true`；`id` 依次为 `"Collect"`、`"1abc"`、`""`、`"a b"`、`"-abc"` 断言包含 `节点 <label> 的 id 不合法`（`id` 为空时 `label` 为 `#0`）；两个 `humanConfirm("a")` 断言包含 `节点 id 重复：a`；`nodes: "x"` 断言包含 `工作流节点须为数组`。
  - AC-3.2：`v11 测试文件` 的 `rejects node types outside the five v1.1 types`：`type` 依次为 `"tool"`、`"agent"`、`"human_approval"`、`"approve"`，节点为 `{ id: "a", type, config: {} }`，断言包含 `节点 a 的类型 <type> 不被支持`。

- **FR-4**：WHEN 校验 v1.1 的 `prompt` 与 `role_step` 节点的 `config`，THEN P1、P2、RS1 至 RS8 按表执行；`role_step.instruction` 与 `prompt.instruction` 使用同一条 4000 字规则和同一组文案。
  - AC-4.1：`v11 测试文件` 的 `validates prompt and role_step config field by field`：`{ id: "a", type: "prompt" }` 断言包含 `节点 a 的 config 须为对象`；`config: {}` 断言包含 `节点 a 的指令须为字符串`；`prompt("a", "   ")` 断言包含 `节点 a 的指令长度须为 1 至 4000 字，实际 0 字`；长度恰为 `WORKFLOW_INSTRUCTION_MAX` 的指令断言 `ok` 为 `true`；`roleStep("a", { agent_id: undefined })` 断言包含 `节点 a 的 agent_id 须为字符串`；`agent_id: "  "` 断言包含 `节点 a 的 agent_id 长度须为 1 至 64 字，实际 0 字`；`instruction` 长度 4001 断言包含 `节点 a 的指令长度须为 1 至 4000 字，实际 4001 字`；`input_refs: "b"` 断言包含 `节点 a 的 input_refs 须为数组`；`input_refs: ["Ghost"]` 断言包含 `节点 a 的 input_refs[0] 须为合法的节点 id`；节点 `b`（prompt）指向 `roleStep("a", { input_refs: ["b", "b"] })` 断言包含 `节点 a 的 input_refs 重复引用：b`；`output_contract: " "` 断言包含 `节点 a 的 output_contract 长度须为 1 至 2000 字，实际 0 字`；`name: 42` 与 65 字的 `name` 断言包含 `节点 a 的名称须为不超过 64 字的字符串`。

- **FR-5**：WHEN 校验 v1.1 的 `human_confirm` 节点，THEN HC1 至 HC7 按表执行；`allow_return` 缺省规范化为 `true`，`on_timeout` 缺省规范化为 `"wait"`；显式给出的值原样保留。
  - AC-5.1：`v11 测试文件` 的 `validates human_confirm config and fills allow_return and on_timeout defaults`：`humanConfirm("gate", { approver: undefined })` 断言包含 `节点 gate 的 approver 须为字符串`；`approver: ""` 断言包含 `节点 gate 的 approver 长度须为 1 至 64 字，实际 0 字`；`allow_return: "true"` 断言包含 `节点 gate 的 allow_return 须为布尔值`；`on_timeout: "approve"` 断言包含 `节点 gate 的 on_timeout 取值 approve 不被支持`；`summary` 长度 2001 断言包含 `节点 gate 的 summary 长度须为 1 至 2000 字，实际 2001 字`；只给默认 `approver` 的单节点定义断言 `ok` 为 `true` 且 `nodes[0].config` 等于 `{ approver: "mentor", allow_return: true, on_timeout: "wait" }`；`{ allow_return: false, on_timeout: "fail" }` 断言规范化后 `config` 等于 `{ approver: "mentor", allow_return: false, on_timeout: "fail" }`。

- **FR-6**：WHEN 校验 v1.1 的 `condition` 与 `artifact_out` 节点，THEN C1 至 C3、A1 至 A4 按表执行；`path_template` 不满足 D8 时拒绝。
  - AC-6.1：`v11 测试文件` 的 `validates condition config`：节点 `c`（condition）的 `config` 为 `{ true_target: "y", false_target: "z" }` 断言包含 `节点 c 的 predicate 须为字符串`；`condition("c", "Y", "z")` 断言包含 `节点 c 的 true_target 须为合法的节点 id`。
  - AC-6.2：`v11 测试文件` 的 `validates artifact_out config including path_template safety`：`{ path_template: "out.md", source_node: "write" }` 断言包含 `节点 save 的 title_template 须为字符串`；`{ title_template: "报告", source_node: "write" }` 断言包含 `节点 save 的 path_template 须为字符串`；`path_template` 依次为 `"/abs/out.md"`、`"reports//out.md"`、`"reports/./out.md"`、`"reports/../out.md"`、`"reports\\out.md"`、`"."`，断言包含 `节点 save 的 path_template 只能是相对路径，路径段不得为空、"." 或 ".."，不得含反斜杠`。

- **FR-7**：WHEN 校验 v1.1 的边，THEN E1 至 E7 按表执行；边的唯一键是「起点、终点、branch」三元组。
  - AC-7.1：`v11 测试文件` 的 `rejects malformed edges under 1.1.0`：`edges: "x"` 断言包含 `工作流边须为数组`；`edges: [null]` 断言包含 `工作流边[0]须为对象`；带 `condition: "result_equals"` 的边断言包含 `边 a -> b 不支持 condition`；`branch: "maybe"` 断言包含 `边 a -> b 的 branch 取值 maybe 不被支持`；`edge("a", "ghost")` 断言包含 `边 a -> ghost 指向未声明的节点`；`edge("a", "a")` 断言包含 `边 a -> a 不允许自边`；两条 `edge("a", "b")` 断言包含 `边 a -> b 重复`；节点 `s`（prompt）、`g`（human_confirm）、`a`（prompt）与边 `s->g`、`g->a`、`g->a`（return）断言 `ok` 为 `true`。

- **FR-8**：WHEN 校验每个节点的出边，THEN O1 至 O11 按表执行：`prompt` / `role_step` / `artifact_out` 最多一条出边且不能带 `branch`；`condition` 恰好一条 `true` 边与一条 `false` 边，终点分别等于 `true_target` 与 `false_target`；`human_confirm` 最多一条默认出边、最多一条退回边，其它 `branch` 值拒绝。O4、O11 在节点没有任何出边时同样适用；`human_confirm` 同时配置 `allow_return: false` 与 `on_timeout: "return"` 时按 HC7 在出边检查之前拒绝。
  - AC-8.1：`v11 测试文件` 的 `keeps linear nodes to one branchless out-edge`：起点 `a` 依次取 `prompt("a")`、`roleStep("a")`、`artifactOut("a", "b")`，边为 `a->b` 与 `a->c`，断言包含 `节点 a 最多只能有一条出边，实际 2 条`。
  - AC-8.2：`v11 测试文件` 的 `rejects a branch field on out-edges of prompt role_step and artifact_out nodes`：起点 `a` 依次取三种线性节点，`branch` 依次为 `"true"`、`"false"`、`"return"`，边为 `edge("a", "b", branch)`（`b` 为 `humanConfirm("b")`），断言包含 `边 a -> b 不允许带 branch`。
  - AC-8.3：`v11 测试文件` 的 `requires condition nodes to have exactly one true edge and one false edge matching their targets`：只有一条 `true` 边断言包含 `节点 c 须恰有一条 branch 为 true 的出边和一条 branch 为 false 的出边，实际 true 1 条、false 0 条`；不带 `branch` 的边断言包含 `边 c -> x 的 branch 须为 true 或 false`；`return` 边断言包含 `边 c -> y 的 branch 须为 true 或 false`；`true` 边终点与 `true_target` 不同断言包含 `节点 c 的 branch 为 true 的出边指向 x，与 true_target y 不一致`；`false` 边终点与 `false_target` 不同断言包含 `节点 c 的 branch 为 false 的出边指向 y，与 false_target x 不一致`。
  - AC-8.4：`v11 测试文件` 的 `limits human_confirm nodes to one default edge and one return edge`：两条默认出边断言包含 `节点 g 最多只能有一条默认出边，实际 2 条`；两条退回边断言包含 `节点 g 最多只能有一条退回边，实际 2 条`；`branch: "true"` 的出边断言包含 `边 g -> b 的 branch 须为 return`；`allow_return: false` 且有退回边断言包含 `节点 g 配置了 allow_return=false，不允许退回边`；`on_timeout: "return"` 且没有退回边断言包含 `节点 g 配置了 on_timeout=return，必须有一条 branch 为 return 的退回边`；`human_confirm` 没有出边、只有一条退回边两种情况都断言 `ok` 为 `true`。
  - AC-8.5：`v11 测试文件` 的 `rejects nodes whose out-edge rules fail when they have no out-edges`：节点 `h`（human_confirm）、`p`（prompt）、`c`（condition，`true_target` 为 `h`、`false_target` 为 `p`），边 `h->p`、`p->c`，断言 `ok` 为 `false` 且 `errors` 包含 `节点 c 须恰有一条 branch 为 true 的出边和一条 branch 为 false 的出边，实际 true 0 条、false 0 条`；只有 `humanConfirm("g", { on_timeout: "return" })` 一个节点、没有边，断言包含 `节点 g 配置了 on_timeout=return，必须有一条 branch 为 return 的退回边`；只有 `humanConfirm("g", { allow_return: false, on_timeout: "return" })` 一个节点、没有边，断言包含 `节点 g 的 allow_return=false 与 on_timeout=return 不能同时配置` 且不包含 `必须有一条 branch 为 return 的退回边`；同一节点加上 `prompt("b")` 与一条 `g->b`（return），断言包含 `节点 g 的 allow_return=false 与 on_timeout=return 不能同时配置` 且不包含 `不允许退回边`。

- **FR-9**：WHEN 节点的 `input_refs`、`source_node`、`true_target`、`false_target` 引用其它节点，THEN R1、R2 按表执行。
  - AC-9.1：`v11 测试文件` 的 `requires input_refs source_node true_target and false_target to reference declared nodes`：`roleStep("r", { input_refs: ["ghost"] })` 断言包含 `节点 r 的 input_refs 引用了未声明的节点：ghost`；`artifactOut("s", "ghost")` 断言包含 `节点 s 的 source_node 引用了未声明的节点：ghost`；`true_target` 为 `"ghost"` 的 condition 断言包含 `节点 c 的 true_target 引用了未声明的节点：ghost`；`input_refs: ["r"]` 断言包含 `节点 r 的 input_refs 不得引用节点自身：r`；`artifactOut("s", "s")` 断言包含 `节点 s 的 source_node 不得引用节点自身：s`；`false_target` 指向自己的 condition 断言包含 `节点 c 的 false_target 不得引用节点自身：c`。

- **FR-10**：WHEN 校验 v1.1 的整图，THEN G1 至 G3 按表执行：入口唯一；只由前进边闭合的环路拒绝；所有节点从入口可达；判定边指向入口或只被判定边进入的节点时，入口仍按 G1 唯一确定。
  - AC-10.1：`v11 测试文件` 的 `requires exactly one entry and full reachability under 1.1.0`：两个没有边的 `prompt` 节点断言包含 `工作流须恰有一个入口节点，实际 2 个`；三个节点只有边 `a->b` 断言包含 `工作流须恰有一个入口节点，实际 2 个`；两个 `human_confirm` 节点互相以 `return` 边指向对方断言包含 `工作流须恰有一个入口节点，实际 2 个`；节点 `a`、`x`、`y` 只有边 `x->y`、`y->x` 断言包含 `工作流有 2 个节点从入口不可达：x、y`；`a->g` 加 `g->a`（return）断言 `ok` 为 `true`；`a->c`、`c->b`（true）、`c->a`（false）断言 `ok` 为 `true`；菱形 `q->b`（true）、`q->c`（false）、`b->t`、`c->t` 断言 `ok` 为 `true` 且规范化后节点 id 顺序为 `["q", "b", "t", "c"]`；`draft->gate`、`gate->fix`（return）、`fix->gate` 断言 `ok` 为 `true`。
  - AC-10.2：`v11 测试文件` 的 `rejects cycles made only of forward edges`：`a->b`、`b->c`、`c->b` 断言包含 `工作流存在只由默认边或 branch 为 true 的边闭合的环路：b -> c -> b`；`s->a`、`a->g`、`g->a`（`g` 为 `human_confirm`，最后一条是默认边）断言包含 `工作流存在只由默认边或 branch 为 true 的边闭合的环路：a -> g -> a`；`a->b`、`b->a` 断言包含 `工作流须恰有一个入口节点，实际 0 个`；5.1 中 AC-1.1 使用的带 `false` 边与 `return` 边的流程断言 `ok` 为 `true`。
  - AC-10.3：`v11 测试文件` 的 `rejects forward-edge cycles in regions reachable only through false or return edges`：节点 `a`（prompt）、`c`（condition，`true_target` 为 `end`、`false_target` 为 `x`）、`end`、`x`、`y`（均为 prompt），边 `a->c`、`c->end`（true）、`c->x`（false）、`x->y`、`y->x`，断言 `ok` 为 `false` 且 `errors` 包含 `工作流存在只由默认边或 branch 为 true 的边闭合的环路：x -> y -> x`；节点 `a`（prompt）、`g`（human_confirm）、`t`、`x`、`y`（均为 prompt），边 `a->g`、`g->t`、`g->x`（return）、`x->y`、`y->x`，断言同样包含该文案。

- **FR-11**：WHEN 一个 v1.1 定义通过全部校验，THEN 返回规范化结果：节点按先序遍历顺序、边按起点顺序与 `edgeRank` 排列、文本去首尾空白、`human_confirm` 补齐 `allow_return` 与 `on_timeout`、不带 `branch` 的边没有 `branch` 键；输入节点与边的顺序不同时，规范化结果相同。
  - AC-11.1：`v11 测试文件` 的 `accepts a v1.1 graph and normalizes defaults and order`：输入 AC-1.1 的流程并打乱节点与边的顺序，`collect` 的指令为 `" 收集资料 "` 且带 `name: "收集"`，`write` 的指令为 `" 撰写 "`、`input_refs: ["collect"]`、`output_contract: "markdown"`，`gate` 的 `summary` 为 `" 请确认 "`；断言 `definition` 等于：`version` 为 `"1.1.0"`；节点依次为 `{ id: "collect", type: "prompt", name: "收集", config: { instruction: "收集资料" } }`、`{ id: "check", type: "condition", config: { predicate: "ok", true_target: "write", false_target: "collect" } }`、`{ id: "write", type: "role_step", config: { agent_id: "reviewer", instruction: "撰写", input_refs: ["collect"], output_contract: "markdown" } }`、`{ id: "gate", type: "human_confirm", config: { approver: "mentor", summary: "请确认", allow_return: true, on_timeout: "wait" } }`、`{ id: "save", type: "artifact_out", config: { title_template: "报告", path_template: "reports/out.md", source_node: "write" } }`；边依次为 `collect->check`、`check->write`（true）、`check->collect`（false）、`write->gate`、`gate->save`、`gate->write`（return）。
  - AC-11.2：`v11 测试文件` 的 `normalizes node and edge order deterministically regardless of input order`：同一流程按两种不同的节点与边顺序各校验一次，断言两次结果 `toEqual` 且 `JSON.stringify` 结果相等，节点 id 顺序为 `["collect", "check", "write", "gate", "save"]`，边顺序与 AC-11.1 相同。
  - AC-11.3：`v11 测试文件` 的 `accepts a linear v1.1 chain and emits no branch key on its edges`：节点 `prompt("a")`、`roleStep("b")`、`artifactOut("c", "b")`，边按 `b->c`、`a->b` 的顺序给出，断言 `ok` 为 `true`、节点 id 顺序为 `["a", "b", "c"]`、边等于 `[{ source: "a", target: "b" }, { source: "b", target: "c" }]` 且每条边都没有 `branch` 键。

- **FR-12**：WHEN 一个已启用工作流行的定义是 `"1.1.0"`，THEN 云端执行器的 `loadAgentWorkflow` 返回 `{ state: "unavailable", workflowId }`，不返回 `ready`；WHEN 通过管理台存储层创建或更新工作流且定义为合法的 `"1.1.0"`，THEN 成功保存规范化结果，`"1.0.0"` 定义的保存行为不变。
  - AC-12.1：`enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-workflows.test.ts` 的 `returns unavailable when the stored definition is version 1.1.0`：`loadRows` 返回一行 `{ id: WF_ID, slug: "report-flow", status: "active" }`，其 `definition` 为 `{ version: "1.1.0", nodes: [{ id: "collect", type: "prompt", config: { instruction: "收集资料" } }, { id: "gate", type: "human_confirm", config: { approver: "mentor" } }], edges: [{ source: "collect", target: "gate" }] }`；断言 `loadAgentWorkflow(TENANT, [\`workflow:${WF_ID}\`], { loadRows })` 的结果等于 `{ state: "unavailable", workflowId: WF_ID }`。
  - AC-12.2：`enterprise/apps/admin-console/src/lib/__tests__/workflows-store.test.ts` 的 `stores a v1.1 definition normalized with human_confirm defaults kept explicit`：调用 `createWorkflow({ slug: "review-flow", definition: { version: "1.1.0", nodes: [{ id: "gate", type: "human_confirm", config: { approver: "mentor", allow_return: false, on_timeout: "fail" } }, { id: "draft", type: "prompt", config: { instruction: " 起草 " } }], edges: [{ source: "draft", target: "gate" }] } })`；断言 `created.definition` 等于 `{ version: "1.1.0", nodes: [{ id: "draft", type: "prompt", config: { instruction: "起草" } }, { id: "gate", type: "human_confirm", config: { approver: "mentor", allow_return: false, on_timeout: "fail" } }], edges: [{ source: "draft", target: "gate" }] }`。

- **FR-13**：WHEN 本规划的改动全部落地，THEN 类型检查满足：config 包里 `workflow-definition.ts`、`v10 测试文件`、`v11 测试文件` 没有类型错误；db-schema 包类型检查通过；`apps/web-portal` 与 `apps/admin-console` 的全量类型检查在 5.5、5.6、5.7 涉及的文件上没有错误，且不新增任何文件上的错误。
  - AC-13.1：运行第 7 节「类型检查」代码块里的那条命令（config 三个文件的 `tsc --noEmit`、`pnpm --filter @agenticx/db-schema typecheck`、两个应用的 `tsc --noEmit` 输出过滤），退出码为 0；其中应用侧的判定方式是「全量输出里不出现 `agent-workflows.ts`、`agent-reply.ts`、`workflows-store` 等指定文件的错误行」，基线上已有的其它文件错误不在本规划范围。

- **NFR-1**：校验器保持纯函数：不做 I/O、不读环境变量、不抛错；节点上限 20、每个节点最多两条出边，入口计算最多 20 次可达性遍历。
- **NFR-2**：零新增依赖，不改 `package.json` 与 `tsconfig*.json`。
- **NFR-3**：错误文案只包含节点 id、节点类型、字段名与取值长度，不回显指令正文、`predicate`、模板文本；`path_template` 的静态路径安全在定义层拦截（D8）。

## 7. 测试命令

以下命令都在仓库的 `enterprise/` 目录下执行（先 `cd /Users/damonli/myWork/AgenticX/enterprise`）。运行前不需要构建依赖包：`@agenticx/config` 的入口直接指向源码。起草时的工具版本：pnpm 9.12.0、Node 26.8.1、TypeScript 5.9.3、vitest 5.1.0。

工作流定义的单元测试（现有 12 个 + 新增 21 个）：

```bash
pnpm --filter @agenticx/config exec vitest run src/__tests__/workflow-definition.test.ts src/__tests__/workflow-definition-v11.test.ts
```

调用方回归测试（web-portal 两个文件、admin-console 两个文件）：

```bash
cd apps/web-portal && pnpm exec vitest run src/lib/collab-room/__tests__/agent-workflows.test.ts src/lib/collab-room/__tests__/agent-reply.test.ts; cd ../..
cd apps/admin-console && pnpm exec vitest run src/lib/__tests__/workflows-store.test.ts src/app/api/admin/workflows/__tests__/route.test.ts; cd ../..
```

类型检查。config 包与应用的全量 `tsc` 在起草时就有与本规划无关的错误（第 2.4 节），所以 config 包只对本次的三个文件做类型检查（命令行直接给文件时不读取 `tsconfig.json`，严格程度按参数逐项给出，与 `tsconfig.base.json` 一致）；两个应用用「全量输出里不得出现指定文件的错误行」判定：

```bash
pnpm --filter @agenticx/config exec tsc --noEmit --strict --noUncheckedIndexedAccess --noImplicitOverride --esModuleInterop --skipLibCheck --isolatedModules --target ES2022 --module ESNext --moduleResolution Bundler --types node,vitest/globals src/workflow-definition.ts src/__tests__/workflow-definition.test.ts src/__tests__/workflow-definition-v11.test.ts && pnpm --filter @agenticx/db-schema typecheck && { (cd apps/web-portal && pnpm exec tsc --noEmit -p tsconfig.json --incremental false) > /tmp/nat05-tsc.log 2>&1; ! grep -E "collab-room/agent-workflows\.ts|collab-room/agent-reply\.ts|agent-workflows\.test\.ts|agent-reply\.test\.ts" /tmp/nat05-tsc.log; } && { (cd apps/admin-console && pnpm exec tsc --noEmit -p tsconfig.json --incremental false) > /tmp/nat05-tsc.log 2>&1; ! grep -E "workflows-store|admin/workflows" /tmp/nat05-tsc.log; }
```

### 7.1 完成判定

- 判定命令：`cd /Users/damonli/myWork/AgenticX/enterprise && pnpm --filter @agenticx/config exec vitest run src/__tests__/workflow-definition.test.ts src/__tests__/workflow-definition-v11.test.ts && (cd apps/web-portal && pnpm exec vitest run src/lib/collab-room/__tests__/agent-workflows.test.ts src/lib/collab-room/__tests__/agent-reply.test.ts) && (cd apps/admin-console && pnpm exec vitest run src/lib/__tests__/workflows-store.test.ts src/app/api/admin/workflows/__tests__/route.test.ts) && pnpm --filter @agenticx/config exec tsc --noEmit --strict --noUncheckedIndexedAccess --noImplicitOverride --esModuleInterop --skipLibCheck --isolatedModules --target ES2022 --module ESNext --moduleResolution Bundler --types node,vitest/globals src/workflow-definition.ts src/__tests__/workflow-definition.test.ts src/__tests__/workflow-definition-v11.test.ts && pnpm --filter @agenticx/db-schema typecheck && { (cd apps/web-portal && pnpm exec tsc --noEmit -p tsconfig.json --incremental false) > /tmp/nat05-tsc.log 2>&1; ! grep -E "collab-room/agent-workflows\.ts|collab-room/agent-reply\.ts|agent-workflows\.test\.ts|agent-reply\.test\.ts" /tmp/nat05-tsc.log; } && { (cd apps/admin-console && pnpm exec tsc --noEmit -p tsconfig.json --incremental false) > /tmp/nat05-tsc.log 2>&1; ! grep -E "workflows-store|admin/workflows" /tmp/nat05-tsc.log; }`

起草时在未改动的代码上分别运行过判定命令里的各段：现有用例全部通过，类型检查各段退出码为 0。实施第一步先新增 `v11 测试文件`，此时判定命令因新用例失败而退出非 0，属于预期的先失败。

## 8. 回滚方式

- 本规划对应一个提交，没有配置开关。回滚方式是用 `git revert` 回退该提交，涉及 8 个文件：`enterprise/packages/config/src/workflow-definition.ts`、`enterprise/packages/config/src/__tests__/workflow-definition.test.ts`、删除 `enterprise/packages/config/src/__tests__/workflow-definition-v11.test.ts`、`enterprise/packages/db-schema/src/schema/workflows.ts`、`enterprise/packages/db-schema/src/mysql-schema/workflows.ts`、`enterprise/apps/web-portal/src/lib/collab-room/agent-workflows.ts`、`enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-workflows.test.ts`、`enterprise/apps/admin-console/src/lib/__tests__/workflows-store.test.ts`。
- 回滚后没有数据迁移：`definition` 列是 JSON，表结构不变。回滚前已经保存的 `"1.1.0"` 定义行留在表里；回滚后校验器不再接受 `"1.1.0"`，这些行在云端执行器加载时按校验失败处理，返回 `unavailable`；通过管理台接口更新这些行时会被校验拒绝，直到把定义改回 `"1.0.0"` 或删除该行。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
enterprise/packages/config/src/workflow-definition.ts
enterprise/packages/config/src/__tests__/workflow-definition.test.ts
enterprise/packages/config/src/__tests__/workflow-definition-v11.test.ts
enterprise/packages/db-schema/src/schema/workflows.ts
enterprise/packages/db-schema/src/mysql-schema/workflows.ts
enterprise/apps/web-portal/src/lib/collab-room/agent-workflows.ts
enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-workflows.test.ts
enterprise/apps/admin-console/src/lib/__tests__/workflows-store.test.ts
```

- 不得碰的文件或函数：
  - `enterprise/packages/config/src/workflow-definition.ts` 里 v1.0 路径的现有代码：除 5.1 位置五（分发一行）、位置六（一个类型名）、位置七（`branch` 拒绝三行）之外一行不改；不改变任何现有错误文案。
  - `enterprise/packages/config/src/__tests__/workflow-definition.test.ts` 里除第 28 行以外的全部内容；特别是 12 个用例的构造数据与断言。
  - `enterprise/packages/config/src/index.ts`、`enterprise/packages/config/package.json`、`enterprise/packages/config/tsconfig.json`。
  - `enterprise/packages/config/src/__tests__/ecp-approval-workflow.test.ts`（基线上的 2 条类型错误不在本规划修）。
  - `enterprise/packages/db-schema/src/schema/workflows.ts` 与 `enterprise/packages/db-schema/src/mysql-schema/workflows.ts` 里除第 12-29 行类型块以外的内容（文件头注释第 5 行按 5.4 更新除外），特别是 `enterpriseWorkflows` 表定义、`WorkflowRow`、`NewWorkflowRow`；`enterprise/packages/db-schema` 下的其它文件与迁移目录。
  - `enterprise/apps/web-portal/src/lib/collab-room/agent-reply.ts`、`enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-reply.test.ts`、`enterprise/apps/web-portal/src/lib/collab-room/agent-workflows.ts` 里的 `buildWorkflowStepMessages`。
  - `enterprise/apps/admin-console/src/lib/db-stores/postgresql/workflows-store.ts`、`enterprise/apps/admin-console/src/lib/db-stores/mysql/workflows-store.ts`、`enterprise/apps/admin-console/src/lib/workflows-store.ts`、`enterprise/apps/admin-console/src/app/api/admin/workflows/` 下的全部文件及其测试。
  - `enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-workflows.test.ts` 与 `enterprise/apps/admin-console/src/lib/__tests__/workflows-store.test.ts` 里的原有用例（后者的第 140 行断言改写除外）。
  - `enterprise/` 之外的全部文件，包括 `desktop/`、`agenticx/`、主规划文件 `.cursor/plans/2026-12-18-near-agent-team-master.plan.md` 与其它子规划。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 评审修复记录

- 2026-12-18，独立评审确认 v1.0 路径没有回归，但 `validateV11Definition` 有三处不该放行的流程被放行。修复只改 `enterprise/packages/config/src/workflow-definition.ts` 的 v1.1 路径，v1.0 路径一行未动，现有错误文案不变。
- H-1 环路漏检（G2）：原先只从入口沿前进边遍历一次，只能经 `false` 边或 `return` 边到达的区域里的纯前进边环路被放行。修法：入口遍历结束后，对每个遍历状态仍为未访问的节点各执行一遍该遍历（AC-10.3）。
- M-1 出边规则漏检（O4、O11）：原先只遍历有出边的起点，没有任何出边的 `condition`、配置了 `on_timeout: "return"` 且没有出边的 `human_confirm` 被放行。修法：出边规则改为对全部节点执行，没有出边时按空出边列表检查（AC-8.5）。
- M-2 互相矛盾的配置：`allow_return: false` 与 `on_timeout: "return"` 同时配置时无论有没有出边都无解，原先没有出边时被放行。修法：新增 HC7，在出边检查之前报 `节点 <label> 的 allow_return=false 与 on_timeout=return 不能同时配置`，不再只报缺退回边（AC-8.5）。

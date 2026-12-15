# ed-051-model-access

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `cb6470cbeb5b18e0a12b88bb4426c420a6430a28`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本稿为独立复核退修版（2026-12-15），规格变更点见正文：分配验证改预置只读、真实性正证据改同一请求审计与目标推理记录、删除推测性生产修复授权。

---

## 1. Goal

隔离可丢弃测试租户中，专用预置账号对私有部署模型的可见分配可只读核验、写入与裁剪由隔离集成测试证明、且同一请求的网关审计与目标推理记录双双命中指定私有模型，三件事分别留证且互不冒充；证据不足记 `blocked`，不以任何人工会话或替身通过。

## 2. 根因与证据

对应主规划差距编号 **G-04**（目标环境依赖与模型调用待实证；主规划第 1.2 节与「ED-051 | WT06 私有模型与用户分配 | G-04 | W1a | 无依赖」）。WT06 复核结论（`../wave0/06-review.md` 第 3 行）：「051 分开验私有化部署模型的真实接入、按用户可见与实际调用。仅模型分配不能证明前者。」

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 后台分配读回是**显式分配集**而非门户有效集：`readUserEditPayload` 用 `getUserModels(userId)` 按用户 id 键取落库集合，再算 `parentAllowedIds` 与 `prunedModelIds`；`getUserModels` 只按单个 `assignmentKey=userId` 查表 | `enterprise/apps/admin-console/src/lib/db-stores/postgresql/user-models-store.ts`：`readUserEditPayload()`、`getUserModels()` | 82–110 |
| 分配写入是双键：`PUT` 调 `setUserModels(id, …)` 后紧接着以小写邮箱键 `email:<lower(email)>` 再写一次同一裁剪后集合；`setUserModels` 先按父级允许集 `clipToAllowed` 裁剪并返回 `prunedModelIds`，为空则只删不插 | `enterprise/apps/admin-console/src/app/api/admin/users/[id]/models/route.ts`：`PUT` 两次 `setUserModels` 调用；store：`setUserModels()` | route 25–47（双键写在 37–38）；store 111–131 |
| 门户可见集是**级联有效集**，与后台读回口径不同：`listAvailableModelsForUser` 先经部门祖先链收窄再与用户分配取交，无显式分配时沿用部门有效集；`GET /api/me/models` 返回 `{ models, deptDefaultModelId }`。任何「快照恢复」若误把门户有效集当显式分配写回，会把继承范围误存为显式分配，本规划因此取消快照恢复设计（见 §5.1） | `enterprise/apps/web-portal/src/lib/admin-providers-reader.ts`：`listAvailableModelsForUser()`；`enterprise/apps/web-portal/src/app/api/me/models/route.ts`：`GET` | reader 167–210；route 6–24 |
| 门户模型对象字段以服务端类型为准：`PortalModelOption` 含 `id,provider,providerLabel,model,label,route,isDefault,capabilities?`，其中 `route` 为必填联合类型；但消费方并不都依赖该字段——`WorkspaceShell` 只按 `Array<{ id: string }>` 消费，聊天入口对 `selected.route`/`selected.model` 为可选引用（`if (selected?.route)` 才设 `thinkingModel`）。验收断言只能以 `id` 匹配为准入条件，`route` 字段缺失不单独判失败、无 `id` 匹配则硬失败（见 §4 匹配规则） | `enterprise/apps/web-portal/src/lib/admin-providers-reader.ts`：`PortalModelOption`；`enterprise/apps/web-portal/src/components/WorkspaceShell.tsx` 消费段；`enterprise/apps/web-portal/src/app/api/chat/completions/route.ts` 可见性校验段 | reader 54–63；WorkspaceShell 102–107；route 257–281 |
| 网关审计可为同一请求提供服务端路由正证据：`chat_call` 事件落 `Provider=decision.Provider`、`Model=req.Model`、`Route=decision.Route`、`TraceID=identity.TraceID`（取自请求头 `X-AgenticX-Trace-Id`）、`Digest.PromptHash=hashText(joinMessages(…))`（blake2b-256 十六进制）；审计以 JSONL 写 `AuditDir`（默认 `./.runtime/audit`）。门户转发时写入 `x-agenticx-trace-id` 并在响应头回传同一 trace id，本地可据此把响应、审计行、目标推理记录锁到同一请求 | `enterprise/apps/gateway/internal/server/server.go`：路由决策日志、`chat_call` 审计组装、`writeJSON`；`trace_context.go`：`enrichTraceFromRequest()`；`audit/writer.go`：`Event`；`config/config.go`：`AuditDir` 默认值 | server 843–848、1085–1120；trace_context 14、40；writer 55–118；config 72–73 |
| 响应文本回显与「非 mock」不能证明指定私有模型被调用：网关在端点/Key 缺失时回退 `MockProvider`，且 `Complete` 在上游未回 `model` 时以决策模型回填响应 `model` 字段，故回显内容、mock 标记缺席、响应 `model` 字段均只是必要弱信号。本规划只把它们留在单测层与失败信号层，正证据改§6 的审计行 + 目标推理记录双命中 | `enterprise/apps/gateway/internal/provider/openai_http.go`：`shouldFallback()`、`Complete()` 回填段；`mock.go`：`MockProvider.Complete()`、`MockProvider.Stream()` | openai_http 91–118、153–155；mock 24、55 |
| 现有授权测试夹具可免人工 Cookie：`enterprise/scripts/e2e-iam.ts` 用 Playwright 以开发账号密码（`ADMIN_CONSOLE_LOGIN_PASSWORD` / `AUTH_DEV_OWNER_PASSWORD`，与种子一致）程序化登录后台；后台路由单测惯例为 `vi.mock` 掉 `requireAdminScope` 直接调 handler（如 `users/quota-overview/__tests__/route.test.ts`）。本规划的脚本与隔离测试复用这两类夹具，不接受人工粘贴或重放会话 Cookie | `enterprise/scripts/e2e-iam.ts`：`adminLogin()`、环境变量说明；`enterprise/apps/admin-console/src/app/api/admin/users/quota-overview/__tests__/route.test.ts`：`requireAdminScopeMock` 装配 | e2e-iam 11–36；quota route test 3–41 |
| 既有单测已覆盖：网关真实 HTTP 转发（`TestOpenAIHTTP_Complete_SendsBearerAndDecodesResponse`）、`ResolveByModel` 命中/停用/显式供应商（`runtimeconfig_test.go`）、门户可见级联（`admin-providers-reader.test.ts`）、部门分配裁剪（`dept-models-store.test.ts`）。缺口是：无用户分配写入双键与裁剪的隔离测试、无不可见模型经聊天入口 40301 拦截用例、无同一请求审计+目标记录正证据的端到端脚本 | 上列各测试文件对应测试函数名 | 见第 6、7 节逐条引用 |

## 3. In scope / Out of scope

### In scope

- 新增验收脚本 `enterprise/scripts/e2e-model-access.ts`：对隔离可丢弃测试租户的**专用预置账号**做三段只读/调用验证（真实接入、分配可见、业务调用），以同一请求 trace 关联网关审计行与目标推理记录作正证据，全程不写分配、不动真实用户。
- 新增隔离集成测试证明写入与裁剪（不接触真实服务数据）：门户聊天入口拦截单测、后台用户分配路由双键单测、后台用户分配存储裁剪单测。
- 在既有文件追加用例：`enterprise/apps/gateway/internal/provider/openai_http_test.go` 增加私有端点转发用例；`enterprise/apps/web-portal/src/lib/__tests__/admin-providers-reader.test.ts` 增加私有路由供应商可见用例。既有用例断言不动。

### Out of scope

- ED-052 新旧模型灰度切换：不做百分比分桶、不做版本路由核对、不验证多版本并行响应。
- 虚拟模型（`enterprise/apps/gateway/internal/virtualmodel/` 及门户 `provider: "virtual"` 展示路径）：不验、不改。
- 配额/预算/限流、审计看板与指标告警的**功能建设**：不验、不改；本项只把网关已产出的审计行当作只读证据来源，不建设任何看板或查询接口。
- 对真实租户/真实用户的任何操作：脚本不向非隔离租户写入分配，预置账号之外的账号一律拒绝操作（守卫规则见 §5.1）。
- 后台 UI 布局与文案：不改。
- 主规划第 3.2 节非目标中与本项相关的条目：不改无关默认值、不复制外部资产、不自动提交/推送/合并/部署、不以 httptest 替身冒充目标环境实测、不预建原生应用。
- **一切生产代码修改**：本规划不授权改网关、门户或后台的任何生产文件（处置规则见 §5.4）。

## 4. 契约引用

实现主规划 **C-01** 与 **C-03**，字段原样照抄；不实现 C-02（跨端任务记录属 W1b 联验，非本项范围）。

- **C-01 交付记录**：证据落本地 `.rdflow/local/enterprise-delivery/ED-051/<完整提交SHA>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失、证据源缺失或无匹配记录记 `blocked`，断言不符记 `failed`，仅独立复跑退出 0、无必测跳过且证据齐全才可记 `passed`；重测保留旧记录、不覆写。
- **C-03 目标环境**：同目录旁文件 `environment.json`，字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录；缺实际执行环境记 `blocked`；不得存凭据或原始业务数据。`runtime_ref` 只写隔离租户脱敏别名（如 `ed051-isolated-<env>`）。
- **冻结接口字段**（实现时只读不改名）：
  - 后台显式分配读回：`GET /api/admin/users/:id/models`（权限 `user:read`）→ `data.modelIds`（按用户 id 键的显式集合）、`data.parentAllowedIds`、`data.prunedModelIds`（显式集超出父级允许的部分）。此口径与门户有效集是两个不同集合，断言时不得混用。
  - 门户可见集：`GET /api/me/models` → `data: { models, deptDefaultModelId }`，模型对象按服务端类型含 `id,provider,providerLabel,model,label,route,isDefault,capabilities?`。**匹配规则（退修定死）**：脚本以 `id === ED051_MODEL_ID` 为唯一准入匹配键；匹配行不存在即硬失败（退出 1），禁止用可选链静默放行。`route`/`model`/`provider` 字段存在时做一致性校验（`provider` 须等于 `ED051_PROVIDER_ID`、`model` 须等于 `ED051_MODEL_ID` 的 `/` 后段、`route` 若存在须等于 `ED051_EXPECTED_ROUTE`），字段缺失本身不判失败、也不计通过分。无任何匹配行时（如既有测试桩只回 `{id}` 或返回空数组）结论恒为失败，脚本层与单测层同此规则。术语澄清：本款「无匹配」指模型列表断言不命中，属结果类失败（退出 1）；§5.1 `verify-tests` 的「零匹配」指必测测试用例本身未被执行或未见通过事件，属执行审计类失败（退出 2），两者不得混同、不得互替。
  - 业务调用：门户 `POST /api/chat/completions`（须带 `x-chat-session-id`），`model` 为 `<provider>/<model>`；不可见时 `403` 且 `error.code="40301"`；门户转发网关写头 `x-agenticx-provider=<providerId>` 与 `x-agenticx-trace-id=<traceId>`，且响应头回传 `x-agenticx-trace-id`。
  - 网关审计行（正证据 A）：网关 `AuditDir` 下 JSONL 中的 `event_type="chat_call"` 行，关键字段 `trace_id,provider,model,route,digest.prompt_hash,total_tokens`。其中 `digest.prompt_hash = blake2b-256(joinMessages(messages))` 的十六进制（单条 user 消息时为其修剪后文本；`joinMessages` 对每条消息做 `TrimSpace` 后以 `\n` 连接）。
  - 目标推理记录（正证据 B）：`ED051_TARGET_INFERENCE_LOG_PATH` 指向的隔离部署导出 JSONL，每行至少含 `model`（字符串，等于目标模型名）、`prompt_hash`（字符串，与审计行 `digest.prompt_hash` 字面相等）、`ts`（RFC3339 时间戳，落入请求时间窗）。导出器须按上条同一 `hashText` 定义生成 `prompt_hash`；记录来源为目标推理服务本身的请求日志导出，不得由脚本自造。该记录须为真实服务同步增量导出：导出器随推理实时追加，脚本在每次调用前记录文件字节偏移，只认偏移之后新增的行——调用前已存在的行即使哈希相符也不计。随机提示使本次 `prompt_hash` 在调用前不可预知，预生成的匹配数据必然落在偏移之前而被排除；仅事后批量快照、不随推理增量追加的导出文件记 `blocked`。
  - mock 标记（仅失败信号，非正证据、非修复触发）：非流式「（开发模式 mock 回复，未配置真实模型 Key）」、流式「（mock 流式）」。出现即记该段失败并停止该段判定，不据此修改任何生产代码。

## 5. 改动清单

### 5.1 `enterprise/scripts/e2e-model-access.ts`（新增文件，三段只读/调用验证脚本）

- 位置：新文件顶层 `main()` + `checkRealAccess()`、`checkAssignmentVisibility()`、`checkBusinessCall()`、`verifyTestRuns()`；开关 `--step all|real-access|assignment|business-call|verify-tests`，默认 `all`；`all` 执行顺序固定 `real-access → assignment → business-call`；`verify-tests` 独立可跑，不校验租户引用与登录夹具。真实调用三段均不写分配：分配验证只读预置场景，故不存在「恢复早于 business-call」的矛盾——`all` 模式下预置分配在整跑期间保持原样，业务调用直接使用该预置分配。
- 改之前：目标环境脚本若先 `PUT` 分配再恢复，必然存在恢复时机与业务调用的先后矛盾，且以门户有效集作恢复输入会把继承范围误写为显式分配（§2 已证两口径不等价）；同时依赖人工提供的会话 Cookie 无法复跑。
- 改之后（伪代码，实施时按此结构落地）：

```ts
const REQUIRED_ENV = [
  "ED051_TENANT_REF", // 必须匹配 ^ed051-isolated-[a-z0-9-]+$，否则退出 2（拒绝操作非隔离租户）
  "ED051_PROVIDER_ID", "ED051_MODEL_ID", // <providerId>/<modelName>，前缀必须等于 ED051_PROVIDER_ID
  "ED051_EXPECTED_ROUTE", // private-cloud 或 local，与目标供应商行 route 一致
  "ED051_USER_A_EMAIL", "ED051_USER_A_PASSWORD", // 专用预置账号 A（种子已预置显式分配含目标模型）
  "ED051_USER_B_EMAIL", "ED051_USER_B_PASSWORD", // 专用预置账号 B（种子已预置不含目标模型）
  "ED051_GATEWAY_AUDIT_DIR", "ED051_TARGET_INFERENCE_LOG_PATH",
] as const;
// 守卫: A/B 邮箱不得等于 admin/@owner@/ops@/audit@agenticx.local 等已知开发管理员邮箱（读者文件 LEGACY_ADMIN_EMAIL_TO_USER_ID 名单），命中即退出 2
// 登录: 复用 e2e-iam.ts 的 Playwright 程序化登录夹具（admin 用 ED051_ADMIN_EMAIL 缺省 admin@agenticx.local + ADMIN_CONSOLE_LOGIN_PASSWORD|AUTH_DEV_OWNER_PASSWORD；A/B 用各自预置账号密码经门户登录页登录）；
//       直连网关的 Bearer 取登录后浏览器上下文中 access cookie 值，仅内存使用、不打印；取不到记 blocked(2)。禁止接受外部粘贴的 Cookie 值（不提供此类环境变量）。
function main(): number {
  const missing = REQUIRED_ENV.filter((k) => !process.env[k]?.trim());
  if (missing.length > 0 || !/^ed051-isolated-[a-z0-9-]+$/.test(process.env.ED051_TENANT_REF ?? "")) return 2; // blocked
  // real-access: 记录目标日志字节偏移 offA；直连网关 POST /v1/chat/completions，头带 X-AgenticX-Trace-Id: ed051-a-<random> 与 x-agenticx-provider，stream:false，prompt 为独立唯一合成串 "ED051 probe A <traceA> <randA>"
  //   -> 按 trace_id 在 ED051_GATEWAY_AUDIT_DIR 的 JSONL 中轮询(≤30s)匹配 chat_call 行（正证据 A），记其 prompt_hash 为 hashA
  //   -> 只读偏移 offA 之后新增字节，按 prompt_hash+model+ts 窗口匹配目标增量行（正证据 B）；缺任一记录记 blocked(2)
  // assignment(只读): admin GET users/A/models 断言 data.modelIds(显式) 含 ED051_MODEL_ID 且 prunedModelIds 不含它；
  //   门户 GET /api/me/models(A) 按 id 匹配断言存在并做字段一致性校验；门户(B) 按 id 匹配断言不存在（无匹配行对 A 硬失败、对 B 为期望结果）
  // business-call: 记录新偏移 offB；A 经门户 POST /api/chat/completions(stream:false)，prompt 为另一独立唯一合成串 "ED051 call B <traceB> <randB>"（traceB≠traceA，不得复用第一段提示/哈希），取响应头 x-agenticx-trace-id
  //   再验同一 trace 的审计行(provider/model/route/prompt_hash)+目标记录(prompt_hash/model/ts)双命中且与期望三元组全等，并断言 hashB≠hashA；
  //   B 同路径同模型断言 403 且 error.code=40301
  // 任一段断言不符 return 1(failed)；证据源缺失/无匹配记录/登录失败 return 2(blocked)；三段全过打印 PASS 行 return 0
  // verify-tests: 以子进程跑 portal/admin 两组 vitest（--reporter=json）与 gateway 两包 go test -json，逐文件逐用例机器核对（细节见下方专条）；子命令失败透传其原退出码，零匹配/缺文件/skip 记 2
}
```

- 第一段 `real-access` 取数路径定死：发请求前先以 `statSync(ED051_TARGET_INFERENCE_LOG_PATH).size` 记字节偏移 `offA`（文件不存在即 `blocked` 退出 2）；直连网关 `POST {ED051_GATEWAY_BASE_URL}/v1/chat/completions`（缺省 `http://127.0.0.1:8088`），请求头 `X-AgenticX-Trace-Id: ed051-a-<12位随机十六进制>`（即 `traceA`）、`x-agenticx-provider: <ED051_PROVIDER_ID>`、`Authorization: Bearer <夹具登录所得 access token>`，body `{"model":"<modelName>","messages":[{"role":"user","content":"ED051 probe A <traceA> <randA>"}],"max_tokens":64,"stream":false}`，其中 `<randA>` 为另一次独立随机 16 位十六进制。断言顺序：① 响应 200 且响应 `model` 字段等于 `<modelName>`（仅辅助断言，`Complete` 会以决策模型回填该字段，不得单独计通过）；② 在审计目录轮询到 `trace_id === traceA` 的 `chat_call` 行且 `provider/model/route` 与期望三元组全等、`digest.prompt_hash` 非空（记为 `hashA`）；③ 只读偏移 `offA` 之后新增字节，在其中匹配到同 `hashA` 且 `model` 相等、`ts` 落入 [请求发出前 5 秒, 轮询结束时刻] 的目标增量行（偏移前的行一律不计）。②③缺一即 `blocked` 退出 2，不得以①或回显内容补足。`traceA`/`randA` 在发请求前不可预知，故 ③ 的匹配行不可能预生成。
- 第二段 `assignment` 为纯只读，输入与 §6 AC-2.2 完全一致（预置账号 A/B + 上述两个读口径），脚本不发任何 `PUT`：① 后台 `GET /api/admin/users/{A}/models`（夹具管理员登录态）断言 `data.modelIds` 含 `ED051_MODEL_ID`、`data.prunedModelIds` 不含它；② 门户 `GET /api/me/models`（A 登录态）按 `id` 匹配，匹配行不存在直接失败（退出 1），存在时对其现存字段逐项校验 `provider/model/route` 一致性；③ 门户（B 登录态）同接口断言无 `id` 匹配行。注意①的显式集与②的有效集允许不相等（有效集还受部门级联影响），脚本只分别对各自口径断言，禁止拿②的集合回写①的口径。
- 第三段 `business-call` 定死：发请求前另记字节偏移 `offB`；用预置账号 A 经门户发 `stream:false` 请求（`x-chat-session-id: ed051-b-<12位随机十六进制>`，即 `traceB` 会话键；prompt 为与第一段独立的另一合成串 `ED051 call B <traceB> <randB>`，`<randB>` 为新的独立随机 16 位十六进制），从响应头取 `x-agenticx-trace-id` 作为关联键（记为 `traceBResp`），随后执行与第一段相同的「审计行三元组 + prompt_hash」与「目标记录 prompt_hash+model+ts」双命中核验，但证据只认偏移 `offB` 之后的新增行；`provider/model/route` 任一不等于期望值即失败（表示走了其他模型路径，按 `failed` 记，不自动重试换模型）。独立性硬断言：`traceB !== traceA`、`promptB !== promptA`、`hashB !== hashA` 三者必成立，且命中 `hashB` 的目标增量行不得与命中 `hashA` 的行是同一行（哈希不同已自动保证）；任一不成立记 `failed` 退出 1。B 路径断言 40301 后停止，不再取审计行（门户拦截时网关不应被调用）。
- `verify-tests` 测试执行机器核对定死（在同一脚本内实现，不另增文件）：以 `spawnSync` 依次执行三组子命令——portal 组 `pnpm --filter @agenticx/app-web-portal exec vitest run --reporter=json --outputFile=<临时JSON> src/app/api/chat/completions/__tests__/model-access.test.ts src/lib/__tests__/admin-providers-reader.test.ts`；admin 组 `pnpm --filter @agenticx/app-admin-console exec vitest run --reporter=json --outputFile=<临时JSON> "src/app/api/admin/users/[id]/models/__tests__/route.test.ts" src/lib/__tests__/user-models-store.test.ts src/lib/__tests__/effective-models.test.ts src/lib/__tests__/dept-models-store.test.ts`；gateway 组在 `enterprise/apps/gateway` 下 `go test -json -count=1 -run 'TestOpenAIHTTP_|TestResolveByModel|TestDefaultKeyFromEnv' ./internal/provider/ ./internal/runtimeconfig/`。核对规则：① 任一子命令退出码非零时，脚本按其原退出码透传退出（保留原测试失败码，不改写成统一码；透传前把子命令输出落脱敏日志），后续组不再执行；② 三组子命令皆为 0 时再做事件级核对——Vitest 侧逐文件以相对路径后缀在 JSON `testResults[].name` 中找到每个指定文件（缺文件即失败），必测标题须在该文件 `assertionResults[].fullName` 中出现且 `status === "passed"`，且这些文件内任一断言的 `status` 不得为 `pending`/`todo` 等未执行态；必测标题清单：portal 文件 `rejects chat completion for a model outside the user visible set`、`forwards visible private model without depending on optional fields`、`returns user-assigned models intersected with all enabled when no dept`、`parent=AB child=B user=AB → B (clamped)`、`includes private-cloud provider models by id`；admin 文件 `PUT writes both user id and email assignment keys with clipped ids`、`setUserModels clips to parent allowed and returns pruned ids`、`setUserModels with empty saved list skips insert`、`clipToAllowed prunes out-of-parent ids`、`setDeptModels clips to parent allowed and returns pruned ids`——Go 侧逐包以 `go test -json` 事件核对：`provider` 包必测 `TestOpenAIHTTP_PrivateEndpointCompleteHitsUpstream`、`TestOpenAIHTTP_Complete_SendsBearerAndDecodesResponse`、`TestDefaultKeyFromEnv_PrefersProviderSpecific`，`runtimeconfig` 包必测 `TestResolveByModel_HitProviderModel`、`TestResolveByModel_DisabledProviderSkipped`、`TestResolveByModel_RespectsExplicitProvider`，每项须存在 `Action === "pass"` 且 `Test` 名相等、包名后缀相符的事件，且不得出现该项的 `Action === "skip"` 事件；③ 事件核对发现缺文件、缺用例、零通过事件或 skip 时退出 2 并逐项打印缺失清单；裸 `go test -run` 多包零匹配（退出 0 但无逐用例 pass 事件）与 Vitest 多文件命令部分文件未跑，至此均被机器判定拦下。Why：完成判定不能再依赖裸命令退出码，执行证据须逐项可核且失败码不被吞。
- 为什么这样改：预置只读消除了恢复时机矛盾与双口径误写风险；写入/裁剪移交 §5.2–5.3 的隔离测试在进程内证明；同一 trace 的审计+目标双记录把「真调了指定私有模型」从文本弱信号升级为服务端可核验证据，缺记录即 `blocked`。

### 5.2 新增隔离测试：写入与裁剪（进程内，不接触服务数据）

- 位置：新文件 `enterprise/apps/admin-console/src/app/api/admin/users/*/models/__tests__/route.test.ts`（`vi.mock` 夹具装配镜像 `users/quota-overview/__tests__/route.test.ts`：`requireAdminScopeMock`、`getAdminUser` 桩、`user-models-store` 桩）与新文件 `enterprise/apps/admin-console/src/lib/__tests__/user-models-store.test.ts`（装配镜像 `src/lib/__tests__/dept-models-store.test.ts`：伪造 `getIamDb` 的 select/delete/insert 链、`listAllEnabledModelIds` 桩、`process.env.DEFAULT_TENANT_ID`）。
- 改之前：`setUserModels` 的裁剪与 `PUT` 的双键写在生产代码中存在，但无任何测试在回归改动时变红；部门版（`dept-models-store.test.ts`）有裁剪用例而用户版没有，两版的 `setUserModels`/`setDeptModels` 语义漂移时无人察觉。
- 改之后：

```ts
// route.test.ts 用例 `PUT writes both user id and email assignment keys with clipped ids`:
//   getAdminUser 桩返回 { email: "UserA@Example.com", deptId: "dept-a" }（驼峰混写，验小写化）
//   setUserModels 桩解析为 { modelIds: ["onprem/model-x"], prunedModelIds: ["onprem/model-y"] }
//   断言调用两次: setUserModels("u-a", ["onprem/model-x","onprem/model-y"], "dept-a")
//                且 setUserModels("email:usera@example.com", ["onprem/model-x"], "dept-a")  // 第二次入参为已裁剪集合
//   断言响应 data.modelIds==["onprem/model-x"]、data.prunedModelIds==["onprem/model-y"]
// store.test.ts 用例 `setUserModels clips to parent allowed and returns pruned ids`:
//   listAllEnabledModelIds 桩 ["a/b","c/d","e/f"]，父链无部门分配时 setUserModels("u1", ["a/b","e/f"], null)
//   -> modelIds ["a/b"]、prunedModelIds ["e/f"]、delete 与 insert 均被调用
// store.test.ts 用例 `setUserModels with empty saved list skips insert`:
//   传入全在父级外集合 -> modelIds []、仅 delete、insert 未调用
```

- 为什么这样改：以内存桩证明「写入双键 + 裁剪 + 空集不插」三项冻结行为，无须起服务、无须真实租户、无须 Cookie，回归即红。

### 5.3 新增门户拦截单测与既有测试追加

- 位置：新文件 `enterprise/apps/web-portal/src/app/api/chat/completions/__tests__/model-access.test.ts`（装配镜像 `__tests__/platform-features.test.ts` 的 `vi.mock` 集与 `session`/`request()` 构造）；`enterprise/apps/gateway/internal/provider/openai_http_test.go` 末尾新增用例；`enterprise/apps/web-portal/src/lib/__tests__/admin-providers-reader.test.ts` 的 `describe("listAvailableModelsForUser", …)` 内新增一例。
- 改之前：无「不可见模型经聊天入口拦截」用例；网关转发用例以第三方供应商名义、门户可见用例以 `route: "third-party"` 供应商行，非私有路径无回归网。
- 改之后：

```ts
// model-access.test.ts 用例一 `rejects chat completion for a model outside the user visible set`
//   listAvailableModelsForUser 桩返回 []; POST model="onprem/model-x"
//   -> 403、error.code=="40301"、message 含「不在您的可见范围内」、fetch 未调用
// model-access.test.ts 用例二 `forwards visible private model without depending on optional fields`
//   listAvailableModelsForUser 桩返回 [{ id: "onprem/model-x" }]（故意不给 route/model 字段，与既有桩数据同形）
//   -> fetch 被调用: URL 以 /v1/chat/completions 结尾、头 x-agenticx-provider=="onprem"、body.model=="model-x"；
//      无 id 匹配的桩([])在用例一已证明走拦截分支，代码不得因字段缺失抛错或放行
```

```go
// TestOpenAIHTTP_PrivateEndpointCompleteHitsUpstream:
// httptest 上游计数 hits；Complete 使用本地夹具构造的 Decision，指定 onprem-llm、srv.URL+"/v1" 和 llama-private-8b。
// 断言 hits==1、path=="/v1/chat/completions"、Authorization 与测试夹具期望一致、body.model=="llama-private-8b"、
//      响应内容等于上游返回串。本用例只证明 provider 层按决策端点真实发请求，不构成目标环境正证据（正证据见 §5.1 第一段②③）。
```

```ts
// admin-providers-reader.test.ts 新增用例 `includes private-cloud provider models by id`:
// 供应商行 route="private-cloud"、两模型启用；无分配 -> 结果 id 集合等于 ["<provider>/<m1>","<provider>/<m2>"]（按 id 断言为入准入键）
```

- 为什么这样改：拦截、转发、可见、网关转发四条冻结行为各有可回归断言；用例二故意用缺字段桩钉住「不假设 `route` 必存」的消费口径（与 §2 核对结论一致）。

### 5.4 无生产改动授权与失败处置（退修定死）

- 位置：本规划不修改任何生产文件。任何一段出现失败信号——响应含 mock 标记、审计行 `provider/model/route` 与期望不一致、无审计行、无目标推理记录、门户匹配行缺失——处置只有「记 `failed`（字段不符）或 `blocked`（证据缺失）并输出根因报告」，根因报告固定五要素：复现命令、关联 trace_id、期望三元组与实测三元组、证据源路径（审计目录/目标记录文件）、对应脚本步骤名。
- 改之前：旧稿授权「出现 mock 文本即可收紧网关回退语义」属推测性授权：mock 出现只说明该次调用未走真实端点，可能根因在配置未落盘、快照未刷新或端点不可达，不指向具体代码缺陷，且收紧回退会影响其他模型路径。
- 改之后：确需生产修复时，必须先修订本规划并经用户确认，修订须同时列明：① 可复现的先红命令与输出；② 根因定位到具体函数（文件+符号）；③ 拟改文件清单与先红后绿的测试名；④ 对其他模型路径不改变语义的论证（其他供应商路由、未配置时回退、虚拟模型路径保持原样）。未完成修订前，`enterprise/apps/gateway/internal/provider/openai_http.go`、`mock.go`、门户 `route.ts`、后台 `user-models-store.ts`（双 dialect）、`admin-providers-reader.ts` 一律不得改动。
- 为什么这样改：把「失败信号」与「修复授权」解耦，堵住以文本匹配猜测根因、顺手改动全局回退语义的越界路径。

## 6. FR / NFR / AC

- **FR-1 私有部署模型真实接入**：WHEN 隔离租户中目标供应商 `enabled=true`、模型 `enabled=true`、`route` 为 `private-cloud`（或 `local`）、`baseUrl` 与 Key 非空，THEN 同一请求在网关审计中留下 `provider/model/route` 等于期望三元组的 `chat_call` 行，且目标推理记录中存在同 `prompt_hash`、同模型、时间窗内的条目；响应回显与 mock 标记仅作辅助/失败信号，不单独计通过。
  - AC-1.1：`enterprise/apps/gateway/internal/provider/openai_http_test.go` 中 `TestOpenAIHTTP_PrivateEndpointCompleteHitsUpstream` 通过，断言上游命中 1 次、路径、`Authorization` 头、模型名与响应内容；构造数据为 `httptest` 桩，且该用例通过不计入目标环境通过（证据等级在报告中单列）。
  - AC-1.2：`enterprise/scripts/e2e-model-access.ts --step real-access` 退出 0 并打印 `PASS real-access`；断言点：审计行按 `traceA` 匹配且三元组全等、`digest.prompt_hash` 非空（记 `hashA`），目标记录只认调用前字节偏移 `offA` 之后新增行中按 `prompt_hash === hashA`+`model`+`ts` 窗口命中；构造数据为独立唯一合成提示 `ED051 probe A <traceA> <randA>` 与 `ED051_TARGET_INFERENCE_LOG_PATH` 的真实同步增量导出（偏移前存量行不作证据）。审计行或增量行缺失时退出 2（`blocked`），字段不符时退出 1（`failed`）。
- **FR-2 按用户分配与可见性（预置只读 + 隔离证明写入）**：在已种入预置分配的隔离租户中，WHEN 以管理员夹具登录态读后台分配（显式口径）、以预置账号 A/B 登录态读门户可见集（有效口径），THEN 后台显式集含目标模型且未被列入 `prunedModelIds`，A 的门户有效集按 `id` 匹配命中目标模型、B 的不命中；分配的写入双键与父级裁剪由隔离测试证明，不在目标环境执行任何写入。
  - AC-2.1：既有单测全绿——`enterprise/apps/web-portal/src/lib/__tests__/admin-providers-reader.test.ts` 中 `returns user-assigned models intersected with all enabled when no dept`、`parent=AB child=B user=AB → B (clamped)`、`includes private-cloud provider models by id`（§5.3 新增）；`enterprise/apps/admin-console/src/lib/__tests__/effective-models.test.ts`、`enterprise/apps/admin-console/src/lib/__tests__/dept-models-store.test.ts` 中 `setDeptModels clips to parent allowed and returns pruned ids` 通过。
  - AC-2.2：`enterprise/scripts/e2e-model-access.ts --step assignment` 退出 0 并打印 `PASS assignment`；断言点：后台 GET `data.modelIds` 含 `ED051_MODEL_ID` 且 `data.prunedModelIds` 不含它，门户 A 按 `id` 匹配行存在且现存 `provider/model/route` 字段一致（缺字段不判失败，缺匹配行判失败退出 1），门户 B 按 `id` 无匹配；构造数据为隔离租户种子预置的账号 A/B 与分配（脚本不发送 `PUT`、不做任何恢复动作，与 §5.1 输入定义一致）。
  - AC-2.3：隔离测试通过——`enterprise/apps/admin-console/src/app/api/admin/users/[id]/models/__tests__/route.test.ts` 中 `PUT writes both user id and email assignment keys with clipped ids`（断言双键第二次入参为裁剪后集合）与 `enterprise/apps/admin-console/src/lib/__tests__/user-models-store.test.ts` 中 `setUserModels clips to parent allowed and returns pruned ids`、`setUserModels with empty saved list skips insert` 全绿；构造数据为内存桩（伪造 DB 链与 `listAllEnabledModelIds` 桩），不连服务、不写真实表。
- **FR-3 正常业务调用与不可见拦截**：WHEN 预置账号 A 经门户以 `<provider>/<model>` 调用已分配私有模型，THEN 响应头 `x-agenticx-trace-id` 对应的审计行三元组等于期望值且目标推理记录同 `prompt_hash` 命中，不允许回退其他 provider/model/route；WHEN 预置账号 B 以同一模型调用，THEN 门户转发前返回 40301。
  - AC-3.1：`enterprise/apps/web-portal/src/app/api/chat/completions/__tests__/model-access.test.ts` 中 `rejects chat completion for a model outside the user visible set` 与 `forwards visible private model without depending on optional fields` 通过（断言见 §5.3）；构造数据为镜像 `platform-features.test.ts` 的 `vi.mock` 夹具，其中转发用例的可见行只含 `id` 字段。
  - AC-3.2：`enterprise/scripts/e2e-model-access.ts --step business-call` 退出 0 并打印 `PASS business-call`；断言点：A 路径 HTTP 200、响应头 trace 关联的审计行三元组全等、目标记录在业务调用前字节偏移 `offB` 之后新增行中按 `prompt_hash`+`model`+时间窗命中，且独立性成立——`traceB !== traceA`、业务提示 `ED051 call B <traceB> <randB>` 与第一段提示不同、`hashB !== hashA`、命中行非第一段同一行（无审计行或无增量行记 `blocked` 退出 2，三元组不符或独立性不成立记 `failed` 退出 1），B 路径 HTTP 403 且 `error.code="40301"`；构造数据为预置账号 A/B 的夹具登录态与两段各自独立生成的 `stream:false` 最小提问（回显内容不作通过条件）。
- **FR-4 缺环境或缺证据不得冒充通过**：WHEN 必需环境变量缺失、租户引用非隔离标记、登录夹具失败、审计目录或目标记录文件缺失、轮询期内无匹配 `trace_id` 审计行或无匹配 `prompt_hash` 目标行，THEN 脚本退出 2 并记 `blocked`；字段值不符记 `failed` 退出 1；绝不写 `passed`。
  - AC-4.1：干净 shell（未设置任何 `ED051_*`）执行 `pnpm exec tsx scripts/e2e-model-access.ts --step all`，退出码恰为 2 且 stderr 含 `missing env:`；以非隔离租户引用运行同一命令退出码亦为 2 且 stderr 含 `tenant must be isolated:`。两项由第 7 节命令机械判定。
  - AC-4.2：以第 7.1 节判定命令在无目标环境运行整体退出非零；在隔离目标环境齐备时退出 0。两种结果的脱敏 stdout 各留一份，`result.json.status` 与退出语义一致（2→`blocked`、1→`failed`、0→`passed`）。
  - AC-4.3：测试执行审计——`enterprise/scripts/e2e-model-access.ts --step verify-tests` 子进程跑 portal/admin 两组 Vitest JSON 与 gateway 两包 `go test -json` 后机器核对：每个指定 Vitest 文件须在结果中出现，§5.1 清单内每个必测标题须为 `passed` 且无 `pending`/`todo` 未执行态；`provider` 与 `runtimeconfig` 两包的必测 Go 用例须各有 `Action === "pass"` 事件且无对应 `skip` 事件。任一子命令真实失败时脚本透传其原退出码（不吞、不改）；子命令全为 0 但出现缺文件、缺用例、零通过事件或 skip 时退出 2 并打印缺失清单。裸 `go test -run` 零匹配退出 0、Vitest 多文件部分文件未执行，均不得记通过。
- **NFR-1 安全与脱敏**：脚本、日志与交付记录不得出现供应商 Key、夹具密码、登录所得 access token 明文与原始业务数据；只允许 `providerId`、`modelId`、脱敏租户别名、trace_id 与 `prompt_hash`（单向摘要）出现。
  - AC-N1.1：对脚本 stdout 与交付目录按第 7 节命令扫描所用各凭据环境变量的实际值，无命中才允许记 `passed`。
- **NFR-2 范围纪律**：本项交付不改任何生产文件，不触 ED-052 灰度、虚拟模型、配额与审计功能代码；单测桩与目标环境证据等级在报告中严格分列。
  - AC-N2.1：交付 diff 文件清单与第 9 节范围逐个比对，范围外文件改动为零，生产文件零改动。

## 7. 测试命令

运行前准备（门槛，缺一即按 FR-4 记 `blocked`）：

1. 隔离可丢弃测试租户与专用账号已由种子一次性建好（不属于本脚本职责）：租户引用满足 `^ed051-isolated-[a-z0-9-]+$` 并写入 `ED051_TENANT_REF`；预置账号 A 的显式分配含目标模型且位于父级允许集内、账号 B 不含；A/B 邮箱与密码经 `ED051_USER_A_EMAIL/PASSWORD`、`ED051_USER_B_EMAIL/PASSWORD` 注入进程环境。脚本守卫拒绝已知开发管理员邮箱（`admin@`/`owner@`/`ops@`/`audit@agenticx.local`）作 A/B。
2. 目标供应商已在后台落盘：`id=ED051_PROVIDER_ID`、模型 `enabled=true`、`route=ED051_EXPECTED_ROUTE`、`baseUrl` 为 OpenAI 兼容根地址（带 `/v1`）；网关已配置 `GATEWAY_REMOTE_PROVIDERS_URL`（指向后台内部供应商接口）且与 `GATEWAY_INTERNAL_TOKEN` 一致，供应商变更后快照约 5 秒刷新，每段真实调用前等待至少 6 秒。
3. 证据源就位：`ED051_GATEWAY_AUDIT_DIR` 指向网关审计 JSONL 目录（默认值为网关工作目录下 `./.runtime/audit`，此处须给绝对路径）；`ED051_TARGET_INFERENCE_LOG_PATH` 指向目标推理服务的**同步增量导出** JSONL（字段约定见 §4）：导出器须在推理发生后实时追加成行，脚本每次真实调用前记录字节偏移、只认偏移后新增行——在调用前预置或事后批量补导出本次匹配数据的做法必然被偏移规则排除，属无效证据。
4. 登录凭据经现有夹具变量注入：管理员密码取 `ADMIN_CONSOLE_LOGIN_PASSWORD` 或 `AUTH_DEV_OWNER_PASSWORD`（管理员邮箱缺省 `admin@agenticx.local`，可用 `ED051_ADMIN_EMAIL` 覆盖）；脚本以 Playwright 程序化登录三方账号并在进程内持有登录态，不接受以任何方式粘贴的会话 Cookie。

```bash
# 1) 隔离单测（无须目标服务）：门户拦截/转发 + 门户可见级联
cd enterprise
pnpm --filter @agenticx/app-web-portal exec vitest run src/app/api/chat/completions/__tests__/model-access.test.ts src/lib/__tests__/admin-providers-reader.test.ts
# 2) 隔离单测（无须目标服务）：后台分配双键写入 + 存储裁剪 + 级联纯函数
pnpm --filter @agenticx/app-admin-console exec vitest run "src/app/api/admin/users/[id]/models/__tests__/route.test.ts" src/lib/__tests__/user-models-store.test.ts src/lib/__tests__/effective-models.test.ts src/lib/__tests__/dept-models-store.test.ts
# 3) 网关单测（无须目标服务）：provider 真实转发 + 路由解析
cd apps/gateway && go test ./internal/provider/ ./internal/runtimeconfig/ -count=1 -run 'TestOpenAIHTTP_|TestResolveByModel|TestDefaultKeyFromEnv'
cd ../..
# 4) 隔离目标环境三段联验（须齐备 ED051_* 与夹具凭据；缺环境退出 2，断言不符退出 1，证据缺失退出 2）
pnpm exec tsx scripts/e2e-model-access.ts --step all
# 4b) 测试执行机器核对（无须目标服务；逐文件/逐用例核事件与状态，子命令失败透传原码，零匹配/skip/缺文件退出 2）
pnpm exec tsx scripts/e2e-model-access.ts --step verify-tests
# 5) 缺环境语义自证（期望退出码恰为 2）
env -u ED051_PROVIDER_ID -u ED051_MODEL_ID -u ED051_TENANT_REF pnpm exec tsx scripts/e2e-model-access.ts --step all; test $? -eq 2 && echo "missing-env: exit 2 OK"
# 6) 非隔离租户拒绝自证（期望退出码恰为 2）
ED051_TENANT_REF=prod pnpm exec tsx scripts/e2e-model-access.ts --step all; test $? -eq 2 && echo "non-isolated tenant: exit 2 OK"
# 7) 脱敏扫描（在交付目录执行，期望无输出）
! grep -R "$ED051_USER_A_PASSWORD" "$ED051_EVIDENCE_DIR" && ! grep -R "$ADMIN_CONSOLE_LOGIN_PASSWORD" "$ED051_EVIDENCE_DIR"
```

### 7.1 完成判定

- 判定命令：`cd enterprise && pnpm exec tsx scripts/e2e-model-access.ts --step all && pnpm exec tsx scripts/e2e-model-access.ts --step verify-tests`

说明：判定命令只由同一已规划脚本的两个步骤组成（不另拼裸测试命令）：第一步三段联验在必需变量缺失、租户非隔离、证据源缺失或无匹配记录时退出 2（`blocked`），字段不符退出 1（`failed`）；第二步 `verify-tests` 在脚本内以子进程跑 portal/admin 两组 Vitest（JSON 报告）与 gateway `provider`、`runtimeconfig` 两包 `go test -json`，逐文件、逐必测用例（清单见 §5.1）核对实际执行与 `passed` 状态、无 `skip`/`pending`——任一子命令真实失败时透传其原退出码，子命令全绿但出现缺文件、缺用例、零通过事件或 skip 时退出 2。由此裸 `go test -run` 零匹配仍退出 0、Vitest 多文件部分文件未被执行而被掩盖的情形均无法通过。隔离环境齐备且两步全过时退出 0，验收人只运行这一条命令。

## 8. 回滚方式

- 配置回滚：脚本对目标环境只读（不写分配、不改供应商），无配置回滚动作。预置种子本身属隔离可丢弃租户资产，验收结束后按租户别名整租户销毁即可；供应商停用/模型停用只影响该隔离租户快照。历史交付记录按 C-01 保留不覆写，重测新增记录。
- 代码回滚：回退新增/追加测试与脚本的引入提交即可（脚本 1 个、新单测 3 个、既有测试文件追加用例 2 处），无生产文件改动需要还原；回退后第 7 节前三组单测命令应恢复为仅跑既有用例的状态。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
enterprise/scripts/e2e-model-access.ts
enterprise/apps/web-portal/src/app/api/chat/completions/__tests__/model-access.test.ts
enterprise/apps/web-portal/src/lib/__tests__/admin-providers-reader.test.ts
enterprise/apps/gateway/internal/provider/openai_http_test.go
enterprise/apps/admin-console/src/lib/__tests__/user-models-store.test.ts
enterprise/apps/admin-console/src/app/api/admin/users/*/models/__tests__/route.test.ts
```

- 不得碰的文件或函数：全部生产文件（尤其 `enterprise/apps/gateway/internal/provider/openai_http.go` 的 `shouldFallback()`/`Complete()`/`Stream()`、`mock.go` 全部函数、门户 `chat/completions/route.ts`、`admin/users/[id]/models/route.ts` 本体、两份 `user-models-store.ts`、两份 `model-providers-store.ts`、`admin-providers-reader.ts`、`effective-models.ts` 两份副本的级联函数本体）；`enterprise/apps/gateway/internal/virtualmodel/`、`quota/` 与审计/指标功能代码；`desktop/` 全部文件。发现生产缺陷时只按 §5.4 输出根因报告并另行修订本规划，不在本规划内顺手修复。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

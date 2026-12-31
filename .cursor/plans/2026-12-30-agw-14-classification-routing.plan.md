# AGW-14 按密级选择模型

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw11-14-routing`，提交 `29a75d0eb`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。AGW-11 已把选模管线落到 `internal/virtualmodel.Select`，其中 `filterClassification` 目前原样返回候选。

---

## 1. Goal

策略命中可抬高请求密级；选模只保留能承接该密级的模型。没有合格候选时拒绝，不降级。同一会话出现高密级后保持到会话结束。切换、备用和会话保持都不能绕过密级过滤。

## 2. 根因与证据

对应主规划 B-16 与 AGW-14。网关已有跨境判定，但不会因为内容密级改道。AGW-10 已把 `allowedClassifications` 放进供应商快照，选模尚未读取。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 选模管线在能力过滤后调用空的密级钩子 | `enterprise/apps/gateway/internal/virtualmodel/select.go` `Select`、`filterClassification` | Select 内能力循环之后；`filterClassification` 函数 |
| 供应商模型已有 `AllowedClassifications` | `internal/runtimeconfig/runtimeconfig.go` `ProviderModel` | 46 |
| 策略快照规则把扩展字段放在 `payload` | `internal/server/server.go` `snapshotRuleItem.Payload`、构建规则时读取 `payload.category` | 432 至 441、362 至 364 |
| 策略引擎 `Rule` 与 `HitEvent` 没有密级字段 | `enterprise/packages/policy-engine/types.go` `Rule`、`HitEvent` | 20 至 40、74 至 85 |
| 内置 PII 类型含 `id-card` | `enterprise/packages/policy-engine/engine.go` `baselinePIIRegex` | 197 至 209 |
| 三入口在策略判定之后调用 `admitVirtualRequest` | `server.go` `handleChatCompletions`；`protocol_handlers.go` `dispatchProtocol` | 聊天入口 admission 段；protocol admission 段 |
| 会话保持键含租户与凭证主体 | `internal/virtualmodel/select.go` `StickyKey` | StickyKey 函数 |
| 审计策略命中只写规则编号、级别、动作、类别，不写命中原文 | `internal/server/server.go` `toAuditPolicyHits`；`internal/audit/writer.go` `PolicyHit` | toAuditPolicyHits；writer 16 至 23 |
| 跨境判定在选模前按请求模型做，不按候选过滤 | `internal/server/crossborder_integration.go` `enforceCrossBorder` | 64 至 80 |
| 执行器切换只在已过滤的目标顺序内进行 | `internal/relay/executor.go` `completeVirtual` | completeVirtual 循环 |

本任务文件边界不含 `packages/policy-engine` 与管理台策略编辑页。密级从快照 `payload.classification` 读取；`pii_type=id-card` 的命中视为 `confidential`，用于覆盖主规划「含身份证号」验收，不改引擎结构。

## 3. In scope / Out of scope

### In scope

- 在 AGW-11 的 `Select` 管线中实现密级过滤，位置固定为能力过滤之后、会话保持之前。
- 请求密级来源：策略命中规则的 `payload.classification`，以及 `pii_type` 为 `id-card` 的命中（记为 `confidential`）。多条命中取最高级。
- 密级从低到高：`public`、`internal`、`confidential`。空字符串表示未分级。
- 模型 `allowedClassifications` 缺失或为空时，不能承接 `internal` 与 `confidential`；未分级请求不过滤。
- 无合格候选返回 HTTP 400，消息为 `no eligible model for required classification`，正文不含模型名。
- 同一租户、同一凭证主体、同一会话键上，密级只升不降，直到空闲过期。
- 备用虚拟模型规划、会话保持复用、执行器切换都使用过滤后的候选。
- 地域：候选模型 `region` 与租户数据驻留都非空且跨境，并且租户跨境动作为 `block` 时剔除该候选。地域任一侧未知时不因地域剔除。
- 审计继续不写命中原文。

### Out of scope

- 不改 `internal/taskclass` 分类语义、`internal/mcphost`、`internal/wasmhost`。
- 不改 `packages/policy-engine` 的 Rule/HitEvent 结构。
- 不改管理台策略规则编辑页（不在本任务文件边界）。快照若已带 `payload.classification` 即可生效。
- 不把现有请求级 `enforceCrossBorder` 拦截改掉；选模侧只增加候选过滤。
- 不新增独立数据库列。会话密级复用 AGW-11 的 StickyStore。
- 管理台审计页不改。

## 4. 契约引用

实现 C-02 的「密级与地域过滤」：位于能力过滤之后、会话保持之前。会话保持、切换、备用都不能绕过。密级元数据缺失按不可承接高密级。C-01：会话密级键使用已验证租户与凭证主体。C-04：未分级请求行为与 AGW-11 之后、本改动之前一致。C-05：不新增快照源。C-06：复用供应商模型 JSON 的 `allowedClassifications`。

### 关键决策与不变量

- `classificationRank`：`public=1`，`internal=2`，`confidential=3`，其他非空值按 `confidential` 处理。
- 模型可承接条件：请求密级为空或 `public` 时通过；否则 `allowedClassifications` 必须包含该密级或更高密级名称。
- 过滤原因码：`classification_denied`、`region_denied`。
- 会话密级存储键：`StickyKey(...) + "|cls"`，TTL 与会话保持空闲秒数相同，缺省 3600。
- 400 响应不列出模型名。
- `filterClassification` 在 `Classification` 为空时仍返回原候选。
- 身份证号验收：策略命中 `id-card` 后，即使公有模型优先级更高，也只能选 `allowedClassifications` 含 `confidential` 的模型。

## 5. 改动清单

### T-1 实现密级与地域过滤

- 位置：`enterprise/apps/gateway/internal/virtualmodel/select.go` 的 `filterClassification`；`SelectInput` 增加 `AllowedRegionAction` 与 `SrcRegion`；`Target` 不改。模型地域从 `Meta().Region` 读取。
- 改之前：`filterClassification` 原样返回。
- 改之后：按第 4 节过滤。全部剔除时返回 `ErrNoEligible`，由调用方区分密级失败（`Decision.Filtered` 含 `classification_denied`）。新增 `ErrNoClassification` 亦可，入口统一 400。

### T-2 从策略命中计算请求密级并写入会话

- 位置：`internal/server/server.go` 保存 `ruleClassifications map[string]string`；构建快照规则时读取 `payload.classification`；新建 `internal/server/classification.go`：`requestClassification(hits)`、`raiseSessionClassification`；`admitVirtualInput` 增加 `Classification`；聊天与协议入口在策略判定后计算密级再 admit。
- 改之前：admit 不传密级。
- 改之后：`Classification` 为当前请求与会话已存密级的较高者。无合格候选时 400。

### T-3 回归测试

- 位置：`internal/virtualmodel/select_test.go`、`internal/server/virtual_route_test.go`。
- 改之前：无密级选模用例。
- 改之后：第 6 节 AC 对应测试。身份证号用例构造虚拟模型：公有模型 priority 0 且 `allowedClassifications=["public"]`，私有模型 priority 1 且含 `confidential`，请求命中 id-card 后第一目标为私有模型。

## 6. FR / NFR / AC

- **FR-1**：WHEN 请求密级为 `confidential`，THEN 只保留 `allowedClassifications` 含 `confidential` 的模型；WHEN 模型缺少该元数据，THEN 剔除；WHEN 无一合格，THEN 拒绝且不改选低密级模型。
  - AC-1.1 [id-card-prefers-private]：`enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectClassificationPrefersPrivateModel`，公有模型优先级更高，密级 `confidential` 时第一目标为私有模型。
  - AC-1.2 [missing-meta-denies-high]：同文件 `TestSelectClassificationDropsMissingMeta`，无 `allowedClassifications` 的模型在高密级请求中被剔除。
  - AC-1.3 [no-candidate-reject]：`enterprise/apps/gateway/internal/server/virtual_route_test.go::TestClassificationNoCandidateReturns400`，全部不合格时 admission.err 非空，400 正文不含模型名。
  - AC-1.4 [unclassified-passthrough]：`enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectClassificationEmptyKeepsCandidates`，Classification 为空时两个候选都保留。
- **FR-2**：WHEN 同一会话先出现高密级，THEN 后续未再命中的请求仍按该高密级过滤。
  - AC-2.1 [session-keeps-level]：`enterprise/apps/gateway/internal/server/virtual_route_test.go::TestSessionClassificationPersists`，第一次写入 `confidential` 后，第二次无命中仍得到 `confidential`。
- **FR-3**：WHEN 会话保持或备用模型不能承接当前密级，THEN 不得选用该模型。
  - AC-3.1 [sticky-cannot-bypass]：`enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestStickyCannotBypassClassification`，保持中的公有模型在高密级请求中被重选。
  - AC-3.2 [fallback-refiltered]：`enterprise/apps/gateway/internal/server/virtual_route_test.go::TestFallbackAdmissionHonorsClassification`，备用组规划结果不含不能承接该密级的目标。
- **FR-4**：WHEN 审计记录策略命中，THEN 不含命中原文。
  - AC-4.1 [audit-no-matched-text]：`enterprise/apps/gateway/internal/server/virtual_route_test.go::TestAuditPolicyHitOmitsMatchedText`，`toAuditPolicyHits` 结果序列化后不含身份证号原文。
- **FR-5**：WHEN 租户跨境动作为 block 且候选地域构成跨境，THEN 该候选被剔除。
  - AC-5.1 [region-block-filters]：`enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectRegionBlockFiltersCrossBorder`，源地域 `cn`、候选 `us`、动作为 `block` 时候选被剔除。
- **NFR-1**：密级过滤测试不依赖真实策略引擎进程，使用构造的 Classification 与 Meta。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | id-card-prefers-private | REQ | T-1 | enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectClassificationPrefersPrivateModel | 高密级时第一目标为私有模型 |
| AC-1.2 | missing-meta-denies-high | REQ | T-1 | enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectClassificationDropsMissingMeta | 缺元数据模型被剔除 |
| AC-1.3 | no-candidate-reject | REQ | T-2 | enterprise/apps/gateway/internal/server/virtual_route_test.go::TestClassificationNoCandidateReturns400 | 无合格候选时拒绝且不含模型名 |
| AC-2.1 | session-keeps-level | REQ | T-2 | enterprise/apps/gateway/internal/server/virtual_route_test.go::TestSessionClassificationPersists | 同会话后续请求保持高密级 |
| AC-3.1 | sticky-cannot-bypass | REQ | T-1 | enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestStickyCannotBypassClassification | 会话保持不能绕过密级 |
| AC-3.2 | fallback-refiltered | REQ | T-2 | enterprise/apps/gateway/internal/server/virtual_route_test.go::TestFallbackAdmissionHonorsClassification | 备用顺序不含不合格模型 |
| AC-4.1 | audit-no-matched-text | REQ | T-2 | enterprise/apps/gateway/internal/server/virtual_route_test.go::TestAuditPolicyHitOmitsMatchedText | 审计命中不含原文 |
| AC-5.1 | region-block-filters | REQ | T-1 | enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectRegionBlockFiltersCrossBorder | 跨境且 block 时候选被剔除 |
| AC-1.4 | unclassified-passthrough | REQ | T-3 | enterprise/apps/gateway/internal/virtualmodel/select_test.go::TestSelectClassificationEmptyKeepsCandidates | 未分级时不过滤 |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/virtualmodel/... ./internal/relay/... ./internal/server/... ./internal/channel/... -count=1 && go vet ./...
```

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/virtualmodel/... ./internal/server/... -run 'TestSelectClassification|TestSelectRegion|TestStickyCannotBypass|TestClassification|TestSessionClassification|TestFallbackAdmission|TestAuditPolicyHit' -count=1`

## 8. 回滚方式

回退本提交即恢复 AGW-11 的空密级钩子。未分级请求不依赖本改动。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/virtualmodel/**
enterprise/apps/gateway/internal/server/classification.go
enterprise/apps/gateway/internal/server/virtual_quota.go
enterprise/apps/gateway/internal/server/virtual_route_test.go
enterprise/apps/gateway/internal/server/server.go
enterprise/apps/gateway/internal/server/protocol_handlers.go
.cursor/plans/2026-12-30-agw-14-classification-routing.plan.md
.cursor/plans/pending/2026-12-30-agw-14-classification-routing.plan.md
```

- 不得碰：`packages/policy-engine`、管理台策略页、`internal/taskclass` 分类语义、`internal/mcphost`、`internal/wasmhost`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

## 10. 观察到但未处理

- 管理台策略编辑页尚未提供密级字段；网关只读取快照 payload 中已有的 classification。
- 请求级跨境拦截仍在选模前按入口模型执行，与候选过滤并存。

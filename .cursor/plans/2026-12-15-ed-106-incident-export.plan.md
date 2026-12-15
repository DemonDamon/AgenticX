# ED-106 现场证据导出核验

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 06-platform 分支 `7403dc6d2`，2026-12-15，只读核对。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

**口径优先级：** `../wave0/06-review.md:9` 为准：106 **不是研究来源包，不擅加固定包格式**；与 104/105/107 按同一次普通业务异常关联，但各面数据源不同、不得互证，`trace_id` 不推定为唯一错误身份。`../wave0/06.md:14` 为内部盘点建议，不采用为验收门。上一版以「私有函数不可测」误判不可行，本版退修：私有 `rowToAuditEvent` 可经公开 `exportCsv` 间接验证，应用层逻辑（count 后抛错、CSV 字段写入）离线可测；SQL 真实语义与完整现场导出仍 blocked。只规划：禁真实数据、账号凭据、联网、启服务、连库、浏览器、跑测试、改台账或提交。

---

## 1. Goal

核对普通业务异常的审计导出实际链路——页面入口、API、三方言 store 的真实字段来源与上限语义——并为**双库生产导出方法**规划可行的离线切片：仅替换底层取数返回合成 count 与行，真实运行双库 `exportCsv` 的条件构建、计数检查与 CSV 组装逻辑，验证字段映射与硬顶分支；不模拟 SQL 谓词、不证明真实计数与完整现场导出。束格式未定前不设计打包契约。

## 2. 根因与证据

无主规划 G/C 编号对应 ED-106。依据：`../wave0/06-review.md:9`（优先）、`../wave0/06.md:14`（内部建议，已修正）、ED-104/105 已合入结论。

三者区分（同名不同物）：

| 对象 | 实际入口 | 内容与格式 | 状态 |
| --- | --- | --- | --- |
| 审计导出 | 管理台审计页 `handleExport` → `POST /api/audit/export` | 单文件 CSV，scope `audit:export`、限速 3/min/用户、导出后自审计；生产列数/上限按方言（17 列、10 万硬顶） | 已实现（pg/mysql 双实现） |
| 研究来源包 | portal deep-research `evidence-pack.ts:90 selectRelevantEvidenceExcerpt` | 研究来源摘录选择，与审计导出无关 | 同名不同物 |
| 现场证据（束） | 未见打包实体 | 审计+trace+用量+审批成束为 06.md 内部建议场景 | blocked，§7 D1 |

实际入口与路由层（两方言共用）：

- 页面：`app/audit/audit-page.tsx:254 handleExport` 以当前筛选 POST 并下载 CSV。
- 路由：`app/api/audit/export/route.ts:11` scope `audit:export`；trace_id/session_id 经 `parseOptionalAuditId` 校验；限速 `takeToken(...,3,60_000)` 超限 42900；入参固定 `limit:1000, offset:0`——**pg/mysql 实现并不使用 limit/offset**（见下），路由入参不等于生效上限。导出后写自审计事件，失败不阻断下载。
- 服务：`lib/audit-service.ts:12` 的 `createAuditStore()`（factory.ts:6–17）**只按 dialect 选 PgAuditStore / MysqlAuditStore**，LocalAuditStore 不在生产路径（仅其自身测试使用）。

三方言导出实现逐项对照（核对对象为生产 pg/mysql，local 仅作差异参照）：

| 维度 | pg-store `exportCsv`（:206） | mysql-store `exportCsv`（:209） | local-store（非生产，仅参照） |
| --- | --- | --- | --- |
| 表头/列数 | 17 列：id/tenant_id/event_time/event_type/user_id/trace_id/department_id/provider/model/route/**src_region/dst_region/cross_border/residency_rule**/total_tokens/latency_ms/checksum | 与 pg 相同 17 列 | 13 列（无四列） |
| 执行顺序 | **条件构建在前**：tenant → visibilityPredicates → `applyRetentionWindow`（await 保留窗 cutoff 后才可能 push gte 条件）→ user/trace/session/dept/provider/model/policy_hit(@>)/event_type/cross_border/start(gte)/end(lte) → `and(...)` → **count 查询** → 硬顶检查 → 2000 行分批 select（eventTime/id 降序）逐行映射拼 CSV | 同构（policy_hit 用 JSON_CONTAINS；保留窗同名函数） | query 内过滤后 toCsv |
| 条数上限 | count 返回后 `total > 100_000` 抛 `export exceeds hard cap`；未超则全量分批导出；忽略 limit/offset 入参 | 与 pg 相同（100_000 硬顶、2000 批、降序） | query 将 limit 钳制 ≤1000 |
| 行映射 | 模块私有 `rowToAuditEvent`（:29）逐行 camelCase→AuditEvent 后拼 CSV：17 字段顺序写入、空字段空串、cross_border 真→`"true"` 假→空、数值缺省 0、全字段双引号+内部引号双写；trace_id/event_time/id/route 等均在此写入 | 同构内联（mysql-store.ts:30 私有 rowToAuditEvent） | 模块内 `toCsv`（:27），13 列 |

既有覆盖：local-store 的 trace/session 过滤 5 例与 checksum 2 例（均非生产方言）；pg/mysql 的 exportCsv 与其 query 路径无导出专项测试（本次检索范围内）。

与调用链/告警关联现状：审计行自带 `trace_id`，导出可按 trace 收窄同一次异常的审计行；但 CSV 不含 span 明细（105 两面分别读 spans 表）与告警记录，跨面一致性为人工对照，无束构建器。同 trace 可含多次错误（105 已登记），不得以同 trace 等同同一次错误。

## 3. In scope / Out of scope

### In scope

- 本计划文档：三者区分、双库导出差异证据、§5.2 可行切片设计。
- 引用 ED-104/105 已合入结论（关联键与错误口径），不重验。

### Out of scope

- 现场证据束的格式与打包实现（D1 待决）、统一双详情面（105 D1）。
- pg/mysql 真实 SQL 语义复验（谓词命中、保留窗真实数据、真实计数）——切片的合成 count/行只驱动应用层分支，不证明 SQL。
- 以 local-store 结论外推生产导出行为；新增方言导出字段。

## 4. 契约引用

无主规划 C-编号，不新造束格式。现行契约以代码为准：

- 路由入参：filters（trace_id/session_id/user_id/department_id/provider/model/policy_hit/event_type/cross_border/start/end）+ 固定 limit 1000/offset 0（route.ts:35–50）——limit/offset 在 pg/mysql 实现中**不生效**。
- 生产导出顺序：条件构建（含保留窗 await）在前，count 在后，硬顶抛错在取行前（pg-store.ts:206–258）。
- CSV 契约：17 列固定表头；全字段双引号包裹、内部引号双写；cross_border 真输出 `true`、假输出空（pg-store.ts:284–310，mysql 同构）。

## 5. 改动清单

### 5.1 本计划阶段（唯一）

- 位置：`.cursor/plans/pending/2026-12-15-ed-106-incident-export.plan.md`
- 改之前：退修版规划（误判双库导出离线不可测、整节 blocked）。
- 改之后：按 pg-store.ts:206–315 实际结构重定 §5.2 切片；无代码改动。

### 5.2 离线切片：合成取数驱动真实双库 exportCsv（实施阶段）

- **文件（精确）**：新增 `enterprise/features/audit/src/services/export-csv.test.ts`（与 pg/mysql store 同目录，沿用本包 vitest）。
- **替换点（精确到模块与函数）**：
  - PG：`vi.mock("@agenticx/iam-core")` 提供 `getIamDb`（fake db）与 `getAuditRetentionCutoff`（恒返回 null 表示无保留窗）；`PgAuditStore` 其余导入（drizzle-orm、db-schema 表对象、checksum）保持真实。
  - MySQL：同 mock `@agenticx/iam-core` 的 `getAuditRetentionCutoff`，另 `vi.mock("./mysql-database")` 提供 `getAuditMysqlDb` fake（mysql-store.ts:1 的导入源）。
  - fake db 只做**取数替换**：`select({n:count()})` 分支返回 `[{n: 合成count}]`；行分支 `select().from().where().orderBy().limit().offset()` 返回合成行数组（按 offset/limit 参数切片返回）。fake 不解释、不模拟任何谓词（条件对象由真实 drizzle 函数构建后被忽略），不执行 SQL。
- **真实运行的生产逻辑**：`PgAuditStore.exportCsv` / `MysqlAuditStore.exportCsv` 全链——visibilityPredicates、applyRetentionWindow、全部条件构建、count 后硬顶判定、17 列拼装、`rowToAuditEvent` 与 CSV 转义（私有函数经公开 exportCsv 间接覆盖）。
- **独立断言（双库同参各一遍，互不替代）**：
  1. 同 trace 双行保留与字段：合成 count=2，两行同 trace_id、不同 id 与 eventTime（一行 cross_border=true 且 route 含逗号与双引号、user_id/mixture 空缺省字段），断言 CSV 表头为 17 列固定顺序、两行皆在、trace_id/两行 event_time/id/route 字段正确、引号双写、数值缺省 0。
  2. 硬顶分支：合成 count=100001 时抛 `/exceeds hard cap/`，且行 select 零调用（未再读行）；该断言只证应用分支，不证真实计数。
  3. 条件构建先于 count：断言 `getAuditRetentionCutoff` 在 count select 之前被调用一次（保留窗条件构建序）。
- **不可自证项**：谓词真实命中（tenant/scope/保留窗/trace 过滤的 SQL 语义）、真实计数、排序与分批的 SQL 行为、完整现场导出与跨面一致性，均不在切片结论内。

## 6. FR / NFR / AC

- **FR-1 双库导出应用层**：WHEN 以合成 count/行驱动真实双库 exportCsv，THEN 17 列映射/转义/缺省与硬顶分支按 §4 契约成立，保留窗构建序在 count 之前。
  - AC-1.1：`export-csv.test.ts` 双库各断言 §5.2 的 1–3 组；fake 只换取数不模拟谓词，报告注明 SQL 未验。
- **FR-2 三者分离与实际链登记**：WHEN 报告 106 状态，THEN 审计导出（双库实现）、研究来源包、现场证据束分别登记；路由 limit=1000 标注为入参不生效、实际上限为双库 100_000 硬顶。
  - AC-2.1：实施报告对照 `PgAuditStore.exportCsv`（pg-store.ts:206）、`MysqlAuditStore.exportCsv`（mysql-store.ts:209）与 `createAuditStore`（factory.ts:6）锚点逐项登记，local-store 标非生产参照。
- **FR-3 同一次异常关联口径**：WHEN 将导出与调用链/告警关联，THEN 只登记 trace_id+时间窗人工对照路径；同 trace 多错误不唯一化，束拼装与跨面一致性 blocked。
  - AC-3.1：实施报告对照 `exportCsv`（pg-store.ts:206）列关联登记表（键、每面落点、未验原因），与 ED-104/105 已登记口径一致（同 trace 双行保留恰是人工对照的输入形态）。

- **NFR-1**：切片纯离线：合成行内存构造、无真实审计数据、不连库不联网；mock 仅替换列明的两个模块入口。

## 7. 测试命令

本计划不执行测试。实施阶段定向命令：

```bash
cd enterprise && ./node_modules/.bin/vitest run --no-cache features/audit/src/services/export-csv.test.ts
```

### 7.1 完成判定

- 本计划：文档落盘且 `check-plan` 通过。切片判定（AC-1.1）须待实施授权后复跑上列命令，不在本计划内验收；SQL 与完整现场导出结论不在判定内。

## 8. 待决事项（不擅定）

| 编号 | 事项 | 影响 |
| --- | --- | --- |
| D1 | 现场证据束是否立项及格式（审计+trace+用量+审批成束为内部建议） | 束层定位 |
| D2 | 路由 limit=1000 与双库 10 万硬顶不一致的预期语义（入参保留或路由侧对齐） | 上限口径 |
| D3 | pg/mysql 方言真实一致性验证方式（需真实库，另行授权；切片只证应用层同构） | 方言一致性 |

## 9. 回滚方式

本计划仅文档。切片仅新增一个测试文件，回滚即删除该文件。

## 10. 越界边界（no-scope-creep）

本阶段唯一允许写：

```text
.cursor/plans/pending/2026-12-15-ed-106-incident-export.plan.md
```

- 实施阶段唯一允许新增：`enterprise/features/audit/src/services/export-csv.test.ts`。
- 不得碰：生产代码（双库 store、audit route、factory）、台账 `.rdflow/`、树外脚本；不以合成 count/行冒充真实 SQL，不以 local-store 冒充生产导出。

## 11. 明确不做（本计划）

- 不跑测试、不连库、不启服务、不触真实数据与凭据。
- 不由合成 count 推定真实计数，不由同 trace 双行推定同一次错误。
- 不设计束格式，不把路由 limit 入参宣称为生效上限。

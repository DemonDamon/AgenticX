# ED-021 分享余项：产出钉子存活、删除语义、再分享、下载粒度与审计留存

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 源码树 `04-portal` 分支 `feat/ed-portal`，提交 `13604ecc1544fc6d0d908429cb9caf268f9124a2`（起草时已在该树执行 `git merge --ff-only integration/enterprise-delivery`，由 `ec2ac1542` 快进到 `13604ecc1`，无冲突）；规划树 `07-integration` 同为 `13604ecc1`，2026-12-16。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本计划保持 pending，不激活、不实施；本轮只读调研加进程内探针（探针为一次性 vitest 文件，运行后已删除，`04-portal` 工作树经 `git status` 核验干净，无产品文件改动）。

---

## 1. Goal

把 ED-021 原计划（`2026-12-15-ed-021-session-artifact-sharing.plan.md`）已集成部分之外的五个余项逐项收口到可裁定、可实施的最小切片：产出件钉子在所有者变更/删除后是否仍可查看、原会话删除后冻结快照存废、受授人再分享、下载能力粒度、审计事件在分享过期后的留存与清理。已集成不重做：门户冻结分享（所有者授权、快照冻结、撤销、审计五类事件）、PG 0083 / MySQL 0057 迁移已落且本地合成库验证、仅受邀语义与 90 天租户保留默认（用户决策第一批，`sharing.ts` 的 `DEFAULT_SHARE_RETENTION_DAYS=90` 与 `AGX_SHARE_RETENTION_DAYS` 环境变量）。本条只补缺失强制与钉死已成立行为的回归测试；每项余项的裁定结果（已处理 / 缺失强制 / 需产品决定）见第 2 节证据与第 4 节决策门，激活前未裁定项按分段 blocked 记账，不冒充整项通过。

## 2. 根因与证据

对应主规划 G-03。原 ED-021 计划第 4 节 T1–T5 待决项与本条余项一一对应：(a) 对应原计划与 ED-082 的产物钉子衔接（原计划第 4 节「身份」条与第 5.2 节），(b) 对应 T2 删除语义，(c) 对应原计划 Out of scope「再次转发授权」，(d) 对应 T5 下载粒度，(e) 对应 T1 审计保留期。wave0 `05.md` 第 9 行把 ED-021 记为 C未见（仅桌面导出素材）；`04-review.md` 第 10 行只把 082 联验 018/019/072，未点名 021 余项，故本条以原 ED-021 计划全文加现行 HEAD 代码加进程内探针为据，不引用 wave0 原表述冒充已验收。

起草时在 `04-portal` 用现有 fake-share-store 与 fake-client 测试模式写了一次性探针（6 个用例，跑完删除），逐项模拟「创建分享 → 受授人读完整对话与产出 → 所有者侧变更/删除 → 再读 → 撤销 → 再读被拒」的正常产品路径。探针原文关键输出（`PROBE-*`）逐字抄在下表对应行。

```mermaid
flowchart LR
  create["createShare 冻结正文+钉子清单"] --> snap["chat_session_share_snapshots<br/>frozen_rows + artifact_pins jsonb"]
  snap --> read["readShareForGrantee<br/>只读快照 不查源会话"]
  snap --> prev["previewArtifact<br/>派生预览体优先"]
  snap --> dl["downloadArtifact<br/>钉子内容优先 否则实时读原件"]
  dl -->|"内容被所有者改"| miss["sha 不一致 → artifact-unavailable"]
  dl -->|"原件被删"| miss
  read -->|"源会话被所有者删除"| survives["现状：仍可读（待 D2 裁定）"]
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 服务层钉子机制已齐：`resolvePins` 强校验 `(artifactId, version≥1整数, sha256 64hex)`，不合格整次 `artifact-pin-missing` 终止；下载按钉子读原件并比对完整 SHA256，不一致返回 `artifact-unavailable`，绝不返回新版字节；预览校验派生体 `sourceSha256` 与 `derivedSha256` 双摘要 | `enterprise/apps/web-portal/src/lib/chat-history/sharing.ts` 的 `resolvePins`、`downloadArtifact`、`previewArtifact` | 380–401、554–575、539–552 |
| **但生产装配永远产不出钉子**：四处路由的 `loadSharingService` 副本里，`resolveArtifactPin` 从深度调研产物记录上读 `version`/`sha256` 字段，记录上根本没有这两列，一律返回 `null`；`previewSource.getDerivedPreview` 四处恒返回 `null`；`originalReader` 按 `artifactId` 实时读当前行 `content`，不按版本取数 | `enterprise/apps/web-portal/src/app/api/chat/shares/[shareId]/artifacts/[artifactId]/route.ts` 的 `loadSharingService`（另三处同构副本行号见第 5.1 节） | 58–81 |
| 深度调研产物记录无版本与哈希字段，且写入按 `(sessionId, path)` 原地覆盖 `content`（同 `id` 不变、内容就地替换）；任何会话只要枚举到 ≥1 个深度调研产物，生产路径创建分享必然 `artifact-pin-missing` 整次终止，只有枚举为空集的纯对话会话可成功 | `enterprise/apps/web-portal/src/lib/deep-research/artifact-store.ts` 的 `ArtifactRecord`、`write`（内存版 72–90、SQL 版 151–236 的 onConflictDoUpdate）；探针 `PROBE-A-PRODWIRING recordKeys=byteSize,content,createdAt,id,kind,mimeType,path,runId,sessionId,tenantId,title,userId version=undefined sha256=undefined`、`createErr=artifact-pin-missing sharesStored=0` | 14–27、72–90、151–236 |
| ED-082 版本化产物目前只有 schema 落盘、无运行时接线：`task_artifacts` 表（不可变行、`(tenant,session,artifactId,version)` 唯一、`sha256` 完整哈希）已有 PG/MySQL 两份定义与 schema 测试，但 `enterprise/apps/web-portal/src` 内无任何 store 或路由引用它；ED-082 计划明示运行时存储层不在其首轮批准内。故本条不能假设版本化原件可读，须在第 4 节 D1 明确选「快照内复制内容」或「等 ED-082 接线」 | `enterprise/packages/db-schema/src/schema/task-artifacts.ts`；全仓检索 `TaskArtifact` 仅命中 schema 与其测试；`.cursor/plans/2026-12-15-ed-082-portal-artifacts.plan.md` 抬头裁决段 | task-artifacts 16–57 |
| 探针（生产形状实时读者）：钉子成立后所有者把同一 `artifactId` 内容原地改掉，受授人下载得 `artifact-unavailable`（SHA 不一致拒绝，不返回新版）；原件删除后同样 `artifact-unavailable`；但对话快照行仍完整可读。结论：现状是「安全拒绝对新版冒充」，不是「钉住内容仍可查看」 | 探针 `PROBE-A-MUTATION downloadBefore=ok previewProd=preview-unavailable afterMutate=artifact-unavailable afterDelete=artifact-unavailable convoRows=2` | 见左列探针 |
| 快照表已有钉子列：`artifact_pins` 为 jsonb 存清单，`frozen_rows` 同为 jsonb；外键上快照随分享行 `ON DELETE CASCADE`、审计事件 `ON DELETE RESTRICT`。内容复制（把钉子时刻的产物文本写进同一 jsonb 清单条目）不需要新列；逐产物下载开关同理可进 jsonb 条目。MySQL 0057 与 PG 0083 外键及列定义一致 | `enterprise/packages/db-schema/drizzle/0083_chat_session_shares.sql`；`drizzle-mysql/0057_chat_session_shares.sql` | 0083：18、27、38；0057：28、40 |
| 所有者删除源会话只软删 `chat_sessions.deleted_at`，不碰任何分享行；受授人读路径（`SqlChatHistoryStore.readShareForGrantee`）只按 `id+tenant+grantee` 查分享行加快照，从不联查源会话。现状即「源会话删除后冻结快照仍可读到到期或撤销」，与原计划 T2 的建议口径（删除即失效）相反，属未裁定语义而非已判定行为 | `enterprise/apps/web-portal/src/lib/chat-history/sql-store.ts` 的 `softDeleteChatSessions`、`readShareForGrantee`；探针 `PROBE-B-SURVIVES before=2 after=2 listed=1 sameRows=true`（探针把源读取置为删除后的 404 仍可读出同一批冻结行） | sql-store 899–917、981–999 |
| 再分享现状：服务层 `createShare` 无分享编号入参，受授人只能以自己身份对源会话重新创建，而源读取被所有者圈定挡住（普通来源 `getChatSessionMessages` 按租户加用户；托管来源路由装配里 `createdByUserId !== session.userId` 即 404）。探针：受授人以自己上下文对原会话再分享给第三人得 `ShareNotFoundError`、给自己得 `ShareValidationError`（自授拒绝）、第三人直读得 `ShareNotFoundError`，库内仍只有 1 条分享。拒绝成立，但它是源所有权校验的副产品，服务层没有显式的「受授人不可再分享」断言，后续若源适配放宽所有权，这条拒绝会悄悄消失 | `sharing.ts` 的 `createShare`（435–447 的自授与空受授人校验、普通/托管两分支）；`sessions/[sessionId]/shares/route.ts` 的 `getLastSeq` 闭包；探针 `PROBE-C granteeReshare=ShareNotFoundError granteeSelf=ShareValidationError thirdRead=ShareNotFoundError shares=1` | sharing 435–461；route 50–56 |
| 下载粒度现状：`ShareRecord` 只有整份开关 `allowDownload`（类型与主表列各一份），服务层 `downloadArtifact` 先查整份开关；界面按整份开关显隐下载按钮，预览逐产物。探针：两件产物钉子下开关关时两件皆拒、记录字段只有 `allowDownload` 一个下载位。逐产物粒度无任何字段或入参承载，与原计划 T5 建议（v1 整份单开关）一致，是否扩粒度待 D4 | `enterprise/apps/web-portal/src/lib/chat-history/types.ts` 的 `ShareRecord.allowDownload`；`sharing.ts` 的 `downloadArtifact`；`MachiChatView.tsx` 下载按钮段；探针 `PROBE-D closed art1=ShareAccessDeniedError art2=ShareAccessDeniedError recordKeys=allowDownload` | types 47；sharing 556–559；MachiChatView 1511–1516 |
| 审计留痕已全：创建、查看、预览、下载、撤销五类事件均在同一事务或读路径后写 `chat_session_share_audit_events`，`SHARE_PENDING_DECISIONS` 仍列 T1/T2/T4/T5 待决（T3 有效期已由 90 天保留期落地）。但过期/撤销后的行与审计事件无人清理：`sql-store.ts` 中无任何 `delete from chat_session_shares`、无按 `expires_at` 的清理方法，四处分享路由也没有定时或懒清理调用；附件原件侧的 `purgeExpiredOrphans` 先例存在但门户内亦无调用点。过期拒绝成立（探针 `PROBE-E expiredRead=ShareNotFoundError storedShares=1 audits=created,viewed expiresAt=2027-03-15T00:00:00.000Z`，即第 91 天拒绝但行仍在库） | `sharing.ts` 的 `SHARE_PENDING_DECISIONS`、`authorizeActiveShare`；`sql-store.ts` 的 `shareIsActive`、`appendShareAudit`；探针 `PROBE-E`、`PROBE-E-REVOKE read=ShareNotFoundError granteeRevoke=ShareNotFoundError audits=created,revoked` | sharing 84–110、405–421；sql-store 252、1042–1044 |
| 现有分享测试 24 例覆盖冻结投影、双来源拉齐、摘要复核、钉子下载门（用版本化 Map 假读者演 ED-082 目标形态）、派生预览、撤销四路拒绝、90 天保留与审计分段；没有「删除源会话后受授人读」「真实产物装配产钉子」「受授人再分享」「过期清理」四组用例，这正是本条要补的 | `enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts`（`artifact pin version and download gate` 557–611、`revoke blocks subsequent reads` 672 起、store-backed 段 1002–1108） | 见左列 |

五项判定汇总（激活前须复核）：(a) 缺失强制 — 服务层钉子语义成立，但生产装配产不出钉子、产物内容未进快照，所有者变更或删除后受授人看不到钉住的产出，只有安全拒绝；(b) 需产品决定 — 快照在源删除后仍可读是现行行为，与原 T2 建议相反，决定「保留」则只补回归测试，决定「删除即失效」则补强制；(c) 已处理 — 受授人再分享被源所有权挡住（探针实证），本条只补显式回归测试钉死，不新增 authorize 逻辑；(d) 需产品决定 — 整份开关已成立且与确认口径一致，逐产物粒度待 D4，决定维持则只补测试，决定扩容则补 jsonb 条目级开关（无迁移）；(e) 缺失强制（清理）加需产品决定（保留期数值与可见范围）— 审计写入与过期拒绝已成立，过期后行与审计的清理、审计可见入口均不存在。

## 3. In scope / Out of scope

### In scope

- (a) 产出钉子内容存活：服务层钉子条目增带钉子时刻的内容副本（见第 5.1 节），四处路由装配统一从深度调研产物记录计算完整 SHA256 并产出 `version`（无版本化存储时恒 1，原文如实标注），下载与预览优先用快照内钉子内容并以 SHA256 复核；所有者改、删原件后受授人仍可预览与（开关开时）下载钉住内容。
- (b) 删除语义按 D2 裁定落地：裁「删除即失效」时在所有者软删事务内同事务撤销该源会话全部未撤销分享并写撤销审计（第 5.2 节）；裁「快照保留到撤销/到期」时只补回归测试并回写第 4 节，代码零改。
- (c) 再分享拒绝回归测试（普通与托管各一）加自授拒绝复核，不动服务逻辑。
- (d) 按 D4 裁定：维持整份开关时补两件产物同开关回归测试；扩逐产物粒度时钉子条目加 `allowDownload`、服务层按条目判定、创建入参与界面逐件开关（第 5.4 节，含四处装配拒绝逐件以外的其余装配改动）。
- (e) 过期清理：存储层新增按租户的过期分享清理方法（先删审计事件再删分享行，快照级联），列表读路径惰性触发，保留期参数化（第 5.5 节默认建议值待 D5 批定）；审计可见范围维持「仅库内留存、无读取接口」并在第 4 节如实记账，不新增审计读取端点。
- 上述每项配对的 `sharing.test.ts` 新增用例（第 6 节），以及四处路由装配副本的同步改动（第 5.1 节逐一列出）。

### Out of scope

- ED-082 版本化产物存储的运行时落地（`task_artifacts` 的 put/get/预览派生体生成）：那是 082 的切片，本条在快照内复制内容自立存活，不等待也不冒充 082；D1 若裁定改走 082 接线，须先改本计划第 5.1 节再激活（见第 4 节）。
- 生产数据库应用迁移：本地合成库验证先例维持，生产应用仍待发版窗口；本条默认零新迁移（第 4 节迁移结论），任何新增迁移须另行批准并同步 PG/MySQL 双份与 db-schema 库存测试。
- 托管 MA 会话的源删除联动：托管会话删除路径不在门户 `sql-store`（在 iam-core 侧），D2「删除即失效」本条只覆盖普通门户会话的软删入口；托管侧删除后快照存废记为已知缺口分项，不在本条扩面。
- 审计读取界面与读取端点、审计聚合计数报表：T1 的可见范围裁定前不建读面；本条只保证事件留存与过期清理。
- 匿名/公开链接、跨租户授权、受授人写入与编辑、桌面端受授查看：维持原 ED-021 Out of scope 全部条目。
- 四处 `loadSharingService` 副本的抽取合并：重复装配是既存形态，本条逐处同步同一改动，不顺手重构。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以所有者或管理员账号代替受授人自证、不读取真实用户会话正文与产物内容作样本。

## 4. 契约引用

实现主规划 C-01、C-02、C-03 中与分享相关的冻结与能力口径（原文见原 ED-021 计划第 4 节），并以用户已确认决策（2026-12-15 第一批：仅受邀、保留期随租户策略默认 90 天可调、不得永久；第二批：三表迁移已落、生产应用待发版窗口）为上位约束。既有字符串与字段名逐字沿用，不新造同义名：

- 钉子：`artifact_pins` jsonb 条目 `{artifactId, version, sha256}`，`sha256` 为完整 64 位十六进制；本条扩展条目可选字段 `content`（钉子时刻文本副本）与（仅 D4 扩容时）`allowDownload`。禁止 16 位摘要当身份，禁止钉子缺失时回退最新版。
- 错误与结果码沿用现行：`blocked:freeze-incomplete:artifact-pin-missing`、`blocked:freeze-incomplete:freeze-digest-mismatch`、`artifact-unavailable`、`preview-unavailable`、`preview-integrity-failed`、`download-not-allowed`（服务层 `ShareAccessDeniedError` 文案）；撤销或到期后读路径统一 `share not found` 404。
- 审计事件类型沿用 `created|viewed|previewed|downloaded|revoked`；删除即失效（D2 裁定后）复用 `revoked` 事件，不新造类型。
- 保留参数：分享有效期 `AGX_SHARE_RETENTION_DAYS`（默认 90）不变；审计清理保留期新增环境变量 `AGX_SHARE_AUDIT_RETENTION_DAYS`（默认见 D5），经 `normalizeRetentionDays` 同款归一化，不硬编码永久。

**迁移结论：默认零新迁移。** 证据：钉子列 `artifact_pins` 已存在（PG 0083 第 18 行），内容副本与逐件开关均可进同一 jsonb 条目；清理是删除语句不是结构变更；外键行为（快照级联、审计限制）已满足清理顺序要求。例外触发条件：仅当 D1 改裁「独立内容列」或 D4 改裁「规范化开关列」时才需 PG/MySQL 双迁移加 db-schema 两份定义同步加库存测试更新，届时须用户另行批准并先改本节，不得在本条内默认引入。

决策门（激活前逐项裁定，未裁定项按分段 blocked 记账，不阻塞已裁定分项；裁定偏离推荐项时须先修订对应小节再激活）：

| 门 | 事项 | 推荐默认 | 现行行为（探针/代码证据） |
| --- | --- | --- | --- |
| D1（余项 a） | 钉住内容存活路线：快照内复制内容，还是等 ED-082 版本化存储接线 | 快照内复制（自包含、零迁移、深度调研产物单件 ≤512KB 且每运行 ≤40 件的既有上限保证条目大小有界） | 产不出钉子、内容不复制、变更删除后不可见（仅安全拒绝） |
| D2（余项 b） | 所有者删除源会话后快照存废 | 删除即失效（原 T2 建议：所有者删会话应能预期受授人不可见，审计按 D5 留存） | 快照仍可读到到期/撤销（`PROBE-B-SURVIVES`） |
| D3（余项 c） | 再分享 | 维持现行拒绝（源所有权挡住），只补回归测试 | 已拒绝（`PROBE-C` 全项拒绝） |
| D4（余项 d） | 下载粒度 | 维持整份单开关（确认口径「所有者单独允许下载」按授权计） | 整份开关（`PROBE-D`） |
| D5（余项 e） | 审计保留期与清理 | 分享到期后再留 180 天删除整份（含审计事件）；环境变量可调；可见范围维持仅库内 | 到期只拒绝读取，行与审计永久留存（`PROBE-E`） |

**清单行划线判定（sheet seq 21「分享会话与产出件，被分享人可以查看完整对话和产出」）：** 本切片全部已裁定分项落地且第 7 节判定命令通过后，该行可划线，注记「生产迁移应用待发版窗口」沿用既有口径；若 D1 改裁等 ED-082 接线，则 (a) 分项在 082 运行时落地前保持黄色带 blocked 注记，不得随本条一并划线。未裁定门对应的分项逐项 blocked，不以其余分项通过掩盖。

## 5. 改动清单

### 5.1 钉子内容进快照（余项 a，依赖 D1；以推荐路线「快照内复制」为准）

- 位置：类型 `enterprise/apps/web-portal/src/lib/chat-history/types.ts` 的 `ArtifactPin`（16–21）；服务层 `enterprise/apps/web-portal/src/lib/chat-history/sharing.ts` 的 `resolvePins`（380–401）、`previewArtifact`（539–552）、`downloadArtifact`（554–575）；装配副本四处：`app/api/chat/sessions/[sessionId]/shares/route.ts:59–87`、`app/api/chat/shares/route.ts:56–81`、`app/api/chat/shares/[shareId]/route.ts:58–85`、`app/api/chat/shares/[shareId]/artifacts/[artifactId]/route.ts:58–85` 的 `loadSharingService` 内 `pinResolver.resolveArtifactPin` 与 `previewSource.getDerivedPreview`。
- 改之前：`ArtifactPin` 只有三字段；路由装配读记录的 `version`/`sha256` 不存在字段恒 `null`；预览恒 `preview-unavailable`；下载实时读当前行内容并比 SHA，改删后不可见。
- 改之后（照此写）：

```ts
// types.ts：ArtifactPin 增可选内容副本（钉子时刻的产物文本；无副本的历史分享保持三字段语义）
export type ArtifactPin = {
  artifactId: string;
  version: number;
  sha256: string;
  content?: string; // 快照内钉子内容；存在时读路径优先用它并以 sha256 复核
};

// sharing.ts resolvePins：保留 content（现行重建对象只带三字段，须透传并复核 sha256Hex(content)===pin.sha256，不一致按 artifact-pin-missing 整次终止）
// sharing.ts downloadArtifact：pin.content !== undefined 时直接用 TextEncoder 编码 pin.content 并验 SHA，不再调 originalReader；无副本时维持现行实时读+验 SHA 路径
// sharing.ts previewArtifact：pin.content 存在时派生体即钉子内容本身（文本抽取恒等），sourceSha256=pin.sha256、derivedSha256=sha256Hex(pin.content)；无副本时维持现行 previewSource 路径
// 路由装配 resolveArtifactPin（四处同改）：读 defaultArtifactStore.get(...) 记录后计算
//   version = 1（如实标注：无版本化存储时的钉子代次，ED-082 落地后由其版本字段取代）
//   sha256 = sha256Hex(record.content)（node:crypto createHash，路由文件顶部静态导入）
//   content = record.content（存储层已保证单件 ≤512KB，见 artifact-store MAX_ARTIFACT_BYTES）
//   记录缺失返回 null（维持 artifact-pin-missing 整次终止语义）；枚举为空仍为仅对话分享
```

为什么这样改：钉子三字段只证明「分享时是哪一版」，证明不了「还取得到那一版」；现行深度调研存储原地覆盖、`task_artifacts` 无运行时读者，两条取数路径都断。把内容随钉子进快照 jsonb，冻结语义才对产出件闭环，且复用已落地的快照表与迁移，零新迁移。

### 5.2 删除即失效（余项 b，仅 D2 裁「删除即失效」时实施；裁「保留」则本节无代码、只加第 6 节 FR-2 对应回归用例）

- 位置：`enterprise/apps/web-portal/src/lib/chat-history/sql-store.ts` 的 `softDeleteChatSessions`（899–917）；审计类型见 `types.ts` 的 `ShareAuditEventType`（63，不新增类型）。
- 改之前：软删只写 `chat_sessions.deleted_at/updated_at`，分享行不受影响。
- 改之后：软删改为事务：先按现行语句软删源会话（取 `rowCount` 中实际删除的 ids 子集），再对每个实际删除的源会话执行（方言占位沿文件现行 `placeholders` 规约）：

```sql
select id from chat_session_shares
 where tenant_id = ? and owner_id = ? and source_kind = 'ordinary'
   and source_session_id = ? and revoked_at is null
-- 逐条：update chat_session_shares set revoked_at = ? where id = ?
-- 逐条同事务插审计：event_type='revoked'，actor_user_id=所有者，tenant 同行
```

随后受授人列表、直达、预览、下载四路经既有 `shareIsActive` 与 `authorizeActiveShare` 一律拒绝，无需改读路径。托管来源（`source_kind='hosted'`）不在本节：其源删除入口不在本文件，第 3 节已记缺口，禁止在此顺手扩面。为什么这样改：删除是所有者最强的撤回意图；原 T2 已建议此口径，且冻结副本让「保留」在技术上可行恰恰需要在产品上明示默认，否则所有者删会话后受授人仍可读到 90 天到期，属静默违背预期。

### 5.3 再分享拒绝钉死（余项 c，零至两行代码）

- 位置：仅测试 `enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts` 新增用例（第 6 节 AC-3.1/3.2）；服务逻辑不改。唯一允许的代码改动：实施时逐处核对四处装配副本的 `getLastSeq` 闭包是否均含 `createdByUserId !== session.userId` 校验行（`shares/route.ts:49–53`、`shares/[shareId]/route.ts:50–55`、`shares/[shareId]/artifacts/[artifactId]/route.ts:50–55`、`sessions/[sessionId]/shares/route.ts:51–56`），缺失处只补与现行同款的一行校验，四处齐备时本项代码零改；不得新增独立 authorize 抽象。
- 改之前：拒绝靠源所有权副产品存在，无测试钉死。
- 改之后：普通来源（fake source 按所有者圈定，与现行 `makeOrdinarySource` 的 `ownerId` 选项同款）与托管来源（fake hosted source 的 `getLastSeq` 按创建人抛 `ShareNotFoundError`，与路由闭包同款）各一例断言受授人再分享被拒且库内无新增分享。

### 5.4 下载粒度（余项 d，仅 D4 裁「扩容逐产物」时实施；裁「维持整份」则只加第 6 节 FR-4 回落回归用例、无代码）

- 位置：`types.ts` 的 `ArtifactPin`；`sharing.ts` 的 `createShare` 入参（334–346 的 `SessionSharingService.createShare` 签名内 `allowDownload` 旁）与 `downloadArtifact`（554–559）；创建路由 `sessions/[sessionId]/shares/route.ts` 的 POST 入参校验（124–140）；界面 `MachiChatView.tsx` 分享弹层与受授人视图下载按钮（403、1511–1516）。
- 改之后：钉子条目增 `allowDownload?: boolean`；创建入参增可选 `perArtifactAllowDownload?: Record<string, boolean>`（仅 D4 扩容时进契约）；`resolvePins` 按入参逐件写入条目字段，缺省条目不写字段；`downloadArtifact` 判定改为 `pin.allowDownload ?? record.allowDownload`，为假即 `download-not-allowed`；整份开关仍为逐件未设时的默认值，历史分享（条目无字段、整份位已有值）行为逐字不变。界面逐件开关只在扩容裁定后加。为什么这样写：jsonb 条目级字段让新旧分享同表共存、无迁移；缺省回落整份位保证已发分享的下载策略不被本条改动。

### 5.5 过期分享惰性清理（余项 e，依赖 D5 数值）

- 位置：`types.ts` 的 `ShareStorePort`（82–98）增方法；`sql-store.ts` 分享存储段（917 起）增实现；`sharing.ts` 增保留参数归一化与服务层触发点（`listSharesForGrantee` 509–512）；环境变量在四处装配副本的 `retentionDays` 旁并列读取。
- 改之后：

```ts
// types.ts ShareStorePort 增：
purgeExpiredShares(ctx: ChatHistoryContext, now: Date, auditRetentionDays: number): Promise<number>;
// sql-store 实现（单事务，方言占位沿现行规约）：
//   select id from chat_session_shares where tenant_id=? and expires_at < (?now - auditRetentionDays 天)
//   逐个：delete from chat_session_share_audit_events where share_id=?   （先删审计，满足 RESTRICT 外键）
//        delete from chat_session_shares where id=?                      （快照行 CASCADE 一并删除）
//   返回删除条数；审计保留期由调用方按 normalizeRetentionDays(AGX_SHARE_AUDIT_RETENTION_DAYS) 传入，非法值回退默认（D5 批定值，建议 180）
// sharing.ts listSharesForGrantee：先调 deps.store.purgeExpiredShares(ctx, nowFn(), auditRetentionDays) 再维持现行列表语义；
//   store 端口未实现该方法（旧 fake）以 typeof 检查跳过，禁止 try/catch 吞错冒充已清理
```

为什么这样改：门户无 cron 基础设施（附件侧 `purgeExpiredOrphans` 亦无调用点），受授人列表读路径是唯一必然被触达且天然按租户圈定的入口，惰性触发即达「过期行最终被清理」的产品结果，且不新增后台进程面。清理以 `expires_at + 审计保留期` 为界删除整份：被查看/预览/下载事件只可能发生在到期前，故界后审计事件全数已逾保留期，先删审计再删分享行不违反任何一条事件的保留承诺。

### 5.6 验证步骤（激活实施后执行，均为正常产品操作）

1. 所有者对含深度调研产物的会话创建分享（下载关）：断言创建成功且回执 `containsArtifacts=true`、`artifactCount≥1`（修复前此步必 409 `artifact-pin-missing`）。
2. 所有者原地改写该产物内容并删除另一件产物：受授人预览仍见钉住内容、下载仍被开关拒；所有者打开下载开关（新分享）后下载两件皆为钉住时刻的字节且完整 SHA256 等于钉子，不含新版任何字节。
3. 所有者删除原会话（D2 裁「失效」时）：受授人条目消失、直达 404、审计多一条 `revoked`；裁「保留」时受授人仍可读全量冻结正文且第 4 节回写该裁定。
4. 受授人以自己账号在受授视图内无任何分享/再分享入口；直调创建分享接口以原会话 id 再分享给第三人被拒（正常功能呈现，不构造越权探针矩阵）。
5. 把 `AGX_SHARE_AUDIT_RETENTION_DAYS` 设为便于验证的小值并对一条已到期分享触发列表读取：断言该分享行与审计事件已删、未到期分享不受影响；撤销后四路拒绝与已下载副本不回收的回执文案维持现行。

## 6. FR / NFR / AC

- **FR-1 产出钉子内容在所有者变更/删除后仍可查看**（余项 a，D1 裁「快照内复制」时）：WHEN 所有者在分享创建后原地改写或删除钉住产物，THEN 受授人预览仍返回钉住内容、下载（整份开关开时）仍返回钉住字节且完整 SHA256 等于钉子，响应不含任何新版字节；无内容副本的历史分享维持现行实时读加验 SHA 路径。
  - AC-1.1：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::pinned content survives owner mutation and deletion`，假 pinResolver 产出带 `content` 的钉子、假读者按现行产物行语义（同 id 原地覆盖与删除）运作，两件产物一改一删后断言预览内容与下载字节逐字等于钉子时刻内容、两件 `sha256` 均等于钉子、结果序列化不含改写后的新内容标记。
  - AC-1.2：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::production-shaped resolver produces a consumable pin`，以 `createMemoryArtifactStore` 写一件产物、用第 5.1 节装配公式（版本恒 1 加内容 SHA256 加内容副本）构造的 pinResolver 调 `createShare`，断言创建成功、`manifestDigest` 可由钉子独立重算、受授人下载字节的 SHA256 等于钉子；并断言旧装配公式（读不存在的 `version`/`sha256` 字段）在此夹具上恒 `artifact-pin-missing`（由 5.1 装配代码的字段读取点静态钉死，不另造第二套夹具）。
  - AC-1.3：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::legacy pin without content keeps live-read verification`，钉子无 `content` 时所有者改写后下载返回 `artifact-unavailable` 且不返回新版字节（现行行为回归，防 5.1 改坏存量口径）。
- **FR-2 源会话删除后的快照语义**（余项 b）：WHEN 所有者软删普通源会话，THEN 按 D2 裁定或全部分享即时失效（列表/直达/预览/下载四路拒绝且各留一条 `revoked` 审计），或快照完整保留至撤销/到期。
  - AC-2.1：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::owner delete revokes ordinary-source shares`（仅裁「删除即失效」时），以 `SqlChatHistoryStore` 加现有 fake SQL 客户端模式（该夹具须增 `update chat_sessions set deleted_at` 与分享表联动语句分支，属测试文件内改动）断言：删除前受授人可读、删除后四路皆拒、审计含 `revoked`、所有者本人列表不再含已删源会话、其他源会话的分享不受影响；托管来源分享在本用例中保留可读（第 3 节缺口分项）。
  - AC-2.2：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::snapshot survives source deletion by decision`（仅裁「快照保留」时），同夹具断言删除源会话后受授人仍读出与删除前逐字相同的冻结行，并断言第 4 节 D2 已回写「保留」裁定（代码零改的分项以本用例为唯一交付物）。
- **FR-3 受授人不可再分享**（余项 c，无裁定门）：WHEN 受授人以自己身份对原会话再次创建分享，THEN 普通与托管两来源皆被拒且库内无新增分享记录；所有者自授仍由现行 `self grant not allowed` 拒绝。
  - AC-3.1：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::grantee cannot re-share ordinary source`，所有者建分享后以受授人上下文对同源会话给第三人建分享，断言抛 `ShareNotFoundError`、`shares` 映射条数仍为 1、第三人列表为空。
  - AC-3.2：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::grantee cannot re-share hosted source`，托管夹具（`getLastSeq` 按创建人圈定，与路由闭包同款）断言受授人再分享抛 `ShareNotFoundError` 且无新增记录；自授分支维持既有 `grantee must be the record holder` 用例断言不变。
- **FR-4 下载能力粒度**（余项 d）：WHEN 所有者未逐件设置，THEN 下载能力由整份开关统一决定（维持现行）；D4 裁扩容后，逐件设置覆盖整份默认且未设条目回落整份位。
  - AC-4.1：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::download gate is whole-share by default`，两件产物钉子、整份关时两件皆 `download-not-allowed`、整份开时两件皆可下载（扩容裁定后此用例仍须通过，钉死回落语义）。
  - AC-4.2：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::per-artifact download override`（仅裁扩容时），整份开但逐件关其一时断言该件拒、另一件可下载；整份关但逐件开其一时断言该件可下载、另一件拒；无副本的存量钉子行为与 AC-4.1 一致。
- **FR-5 审计留存与过期清理**（余项 e，依赖 D5 数值）：WHEN 分享超过「到期时间 + 审计保留期」，THEN 下一次受授人列表读取时该分享行、快照与全部审计事件被删除；未达界的分享、审计与撤销留痕不受影响；过期与撤销后的拒绝语义维持现行。
  - AC-5.1：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::expired shares purged after audit retention`，fake store 实现 `purgeExpiredShares` 语义后断言：界前列表读取不删任何行（审计 `created/viewed` 仍在）、越界后列表读取返回空且行与审计皆已删、另一未到期分享完好；注入的审计保留天数经归一化，非法值回退默认。
  - AC-5.2：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::purge deletes audit before share row in SQL store`，以现有 fake SQL 客户端（增 `delete from chat_session_share_audit_events` 与 `delete from chat_session_shares` 分支，两方言各一例）断言删除顺序为审计在先、同事务、返回删除条数与实际删行一致，且未越界行不被删除。
  - AC-5.3：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::audit events and undecided items segmented`（既有）维持通过；D5 裁定后 `SHARE_PENDING_DECISIONS` 中 `T1-audit-retention` 按裁定结果移除或改写，未裁定期间本条在结果中仍分段 blocked（见第 7.1 节）。
- **NFR-1 零迁移与双言方言一致**：本条默认零新迁移（D1/D4 例外触发条件见第 4 节）；任何新增 SQL 必须 PG/MySQL 同语义，方言分支沿 `sql-store.ts` 现行占位符规约，不引入第二套占位写法。
  - AC-NFR1.1：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts` 全文件两方言 `describe.each` 段全绿；`rg -n "delete from chat_session_share" enterprise/apps/web-portal/src/lib/chat-history/sql-store.ts` 仅命中第 5.5 节清理方法两处删除语句。
- **NFR-2 不改既有口径**：90 天有效期、撤销不可逆、已下载副本不回收、仅对话分享标注、工具行无源如实标记等既有断言全部维持；四处装配副本改动逐字一致（同一公式四处落地），不抽取合并。
  - AC-NFR2.1：第 7 节判定命令全绿且无跳过；`git diff --stat` 的文件集等于第 9 节清单（加本计划文件），`enterprise/packages/db-schema/**` 与迁移目录零改动（例外触发时须先改本计划第 4 节与第 9 节再实施）。

## 7. 测试命令

运行前准备：在 `04-portal` 仓库根目录执行，需要已安装的 enterprise 工作区依赖（`pnpm install --frozen-lockfile`，起草时已实测在该树可用）。不需要网络、真实数据库或凭据：分享测试全部走内存 fake 与假 SQL 客户端，生产迁移应用不在本机验证范围（本地合成库先例维持，见原 ED-021 第二批决策）。

```bash
pnpm --prefix enterprise/apps/web-portal exec vitest run src/lib/chat-history/sharing.test.ts
pnpm --prefix enterprise/apps/web-portal exec tsc --noEmit -p tsconfig.json
```

### 7.1 完成判定

- 判定命令：`pnpm --prefix enterprise/apps/web-portal exec vitest run src/lib/chat-history/sharing.test.ts`
- 说明：在 `04-portal` 仓库根目录执行。退出码 0 且输出无 `failed`、无 `skipped`，表示已裁定分项的断言全部成立。分段记账：D1 未裁定或裁「等 ED-082」时 FR-1 分项记 `blocked:D1-pin-route` 并保持清单行黄色带注记；D2 未裁定时 FR-2 记 `blocked:D2-delete-semantics`；D4 未裁定时 FR-4 只认 AC-4.1、AC-4.2 记 `blocked:D4-download-granularity`；D5 未裁定时 FR-5 记 `blocked:D5-audit-retention`。全部五门裁定且对应 AC 全绿时，第 4 节划线判定成立；任一门未裁定不得把整项记为 passed。

## 8. 回滚方式

本阶段只动本计划文件，删除或回退本计划文件即回滚，无产品改动、无数据变更。实施阶段回滚按第 9 节文件清单逐文件还原：类型与服务层回退后，带 `content` 的钉子条目在旧代码下读路径忽略该字段、下载回落现行实时读语义（不删快照数据）；删除即失效（若已实施）回滚后源删除不再联动撤销、已撤销分享按原口径不自动恢复；清理方法回滚后仅停止继续删除，已删行不可恢复（回滚说明须在实施提交信息中写明该不可逆边界）。生产迁移未应用，不存在数据迁移回滚面。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 04-portal，路径相对该仓库根：

```text
.cursor/plans/2026-12-16-ed-021-sharing-remainders.plan.md
enterprise/apps/web-portal/src/lib/chat-history/sharing.ts
enterprise/apps/web-portal/src/lib/chat-history/types.ts
enterprise/apps/web-portal/src/lib/chat-history/sql-store.ts
enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts
enterprise/apps/web-portal/src/app/api/chat/sessions/[sessionId]/shares/route.ts
enterprise/apps/web-portal/src/app/api/chat/shares/route.ts
enterprise/apps/web-portal/src/app/api/chat/shares/[shareId]/route.ts
enterprise/apps/web-portal/src/app/api/chat/shares/[shareId]/artifacts/[artifactId]/route.ts
enterprise/apps/web-portal/src/components/MachiChatView.tsx
enterprise/apps/web-portal/src/components/HistorySessionsPanel.tsx
```

- 不得碰的文件或函数：`enterprise/apps/web-portal/src/lib/deep-research/artifact-store.ts`（ED-082 存储面，本条只经既有 `get/listBySession` 读面计算钉子，不改其记录结构与覆盖语义）；`enterprise/packages/db-schema/**` 全部迁移与定义（第 4 节例外触发条件成立时须先改计划再谈）；`enterprise/packages/iam-core/**`（托管源读取与删除入口不在本条）；既有产物路由 `app/api/chat/artifacts/[id]/route.ts` 的所有者圈定语义；`agenticx/**`、`desktop/**`、`mobile/**` 全部文件；`pyproject.toml`、`.rdflow` 台账；四处 `loadSharingService` 副本只允许在 `pinResolver`、`previewSource`、`originalReader` 装配行内改动（第 5.1 节公式），不得顺手抽取合并、不得改 `shareErrorResponse` 与既有六个导出处理函数的行为。
- `MachiChatView.tsx` 与 `HistorySessionsPanel.tsx` 仅在 D4 裁扩容（逐件开关）或 D2 裁定需要文案变更时允许改动对应段落；D3、D5 与 D1 推荐路线下不得碰界面文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录（ED-021 余项，用户 2026-12-16 确认）

- D1 钉子路线：快照内复制内容 + 装配计算完整 SHA-256，不等 ED-082 运行时版本化存储。
- D2 删除语义：删除源会话即失效，同事务撤销分享并写审计。
- D4 下载粒度：维持整份单开关，不扩容逐件。
- D5 审计留存：到期后留 180 天，惰性清理先删审计后删分享行；可见范围维持仅库内。
- D3 再分享维持拒绝，无需裁定。

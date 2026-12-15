# ED-068 桌面会话与产物分享（受授人可见性验收视角）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 03 树（03-desktop）提交 `04cbb6b75`（ED-025 已合入后快进），2026-12-15，只读核对未改动。口径优先级：`../wave0/03-review.md` 的 ED-068 条与 ED-021（pending）第 4 节已确认决策优先于 `../wave0/03.md` 原表述；ED-082（已激活）负责产物版本身份与归档面。**范围定性：本项是验收视角，不另建分享机制**（ED-021 第 4 节职责划分逐字：068 站在受授人账号验证可见性，其用例落在 021 的 AC 中执行）；本计划同时登记 03 树本地面证据与待决缺口。本轮仅起草计划：不实施、不连真实账号与数据、不启动应用或服务、不联网安装、不提交。

---

## 1. Goal

由另一名授权用户（同租户指定成员）验证：桌面任务的会话与产出经门户分享后对受授人可见、可撤销、按分享时刻版本只读——且桌面内部转发、收藏与静态导出永远不被冒充为分享。分享机制本身归 ED-021（门户授权记录、冻结快照、受授人视图），产物版本身份与归档归 ED-082；本项只负责三件事：(1) 把 03 树现行本地面（转发/收藏/导出）的证据等级钉死为「本地行为证据，非分享证据」并防止冒充；(2) 在 021/082 落地后以受授人视角的正常离线产品流程补齐可见性验收用例；(3) 桌面发起入口与桌面→门户交接未获批准这一缺口单列 blocked，不外推授权、不预建通道冒充已通。

## 2. 根因与证据

对应主规划 G-03（三端同任务关联待实证，总规划 `2026-12-15-enterprise-delivery-master.plan.md:30`；同任务终态与验收状态严格分开见 C-01/C-02，`:70–76`）；关联 ED-021（授权机制）、ED-082（归档与版本）、ED-069（桌面过程展示与产出预览，补验真实任务，`../wave0/03-review.md` ED-068 条同段）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 复核裁决：068 关联 021，由另一授权用户验证会话与产出可见；内部转发不足以证明分享，也不要求公开链接；069 补验真实任务的过程展示、工具记录与产出预览。以下修正优先于 03.md 原表述 | `../wave0/03-review.md` ED-068 条 | 第 11 行 |
| 03.md 原判（被上条修正）：历史搜索、收藏、内部转发卡片已有，未见对外分享链接/分享页证据，列 B需补 | `../wave0/03.md` ED-068 行 | 第 18 行附近 |
| 桌面内部转发是本机同用户语义：`POST /api/messages/forward` 把消息副本追加进同一本机用户的另一会话；不产生跨账号读取权限、不支持撤销 | `agenticx/studio/server.py` 的 `forward_messages` | 9067–9068 |
| 桌面收藏与历史面板是本地行为：`favoriteMessage` 回调与 `SessionHistoryPanel` 均只作用于本机当前用户会话存储 | `desktop/src/components/ChatPane.tsx` 的 `favoriteMessage`；`desktop/src/components/SessionHistoryPanel.tsx` 的 `SessionHistoryPanel` | 6950；62 |
| 桌面静态导出不是授权通道：`messagesForShareExport` 输出裁剪后的静态图片/PDF，无服务端授权记录、无人可撤销 | `desktop/src/utils/export-pdf-html.ts` 的 `messagesForShareExport` | 127 |
| 021 已确认口径（本项验收基准，逐项照抄，不得放宽）：仅门户同租户指定成员可撤销只读快照；可见对话（用户提问、助手可见回复、工具状态摘要，不含内部推理与原始工具参数）与对应产物版本；后续更新须重新分享；默认仅预览，所有者可单独允许下载；撤销阻止后续访问、不收回已下载副本；个人文件留本机（082 口径） | ED-021 第 1、4 节（`2026-12-15-ed-021-session-artifact-sharing.plan.md`，pending） | 12、54–68 |
| 021 明确 desktop 受授查看不在其范围：「桌面 Studio 是本机单用户语义（单一桌面令牌），受授视图只落在门户；个人本地文件不经本项进门户」。故桌面发起入口与门户交接是独立待决项，不得由本项外推批准 | ED-021 第 3 节 Out of scope | 46 |
| 082 已定但执行未批：企业任务产物按稳定 `artifactId`＋独立版本号＋完整 SHA256 归档，个人文件留本机；021 分享表等审计与保留规则待 021 自身裁决，本轮不建；执行迁移到任何数据库未批准，运行时存储层待结构落位后另轮 | ED-082 抬头裁决记录、D4 修订与「跨树写入职责与待确认项」 | 12、64、228–230 |
| 桌面过程与产出预览面已有离线证据可复用（等级限定见第 4 节）：真实 `ToolCallCard` 挂载（运行折叠→展开结果、命令参数可见、错误合并）与真实 `WorkspaceFilePreview` 五类 DTO 派发、保存按钮收到规范化源路径 | ED-069 已落地两测试文件（03 树 04cbb6b75）：`desktop/src/components/messages/tool-call-card-process.test.tsx`、`desktop/src/utils/workspace-file-path.test.ts` | — |

## 3. In scope / Out of scope

### In scope（本轮仅起草；激活后按第 5 节执行）

- 本地证据钉级：新增 03 树边界测试，断言内部转发/收藏/导出只产生本机同用户效果、不产生授权记录或跨账号读路径，结论字段写死 `evidence_class="local-behavior"`，禁止在任何结果记录中记为分享证据。
- 受授人视角验收（依赖 021 授权面与 082 版本钉落地后激活）：合成离线正常产品流程——所有者经门户正常路径把合成会话授予合成同租户受授人（下载关），受授人打开独立只读视图见冻结正文与钉子版本派生预览、下载被拒；所有者单独允许下载后原件完整 SHA256 等于钉子；所有者产生新版本后旧分享仍为分享时版本；撤销后列表条目消失、直达与预览/下载均拒；无产物会话标注「仅对话、不含产物」；个人本地文件永不进入可选分享集。
- 缺口分段记录：桌面发起入口未批、桌面→门户交接未批、021 分享表结构与审计保留（021 T1）待确认、082 迁移执行未批、派生预览体生成面待批——逐项以稳定原因码记 blocked，不以其他分项通过掩盖（NFR-1）。

### Out of scope

- 另建一套分享机制、公开链接、匿名访问、跨租户授权（021 已确认口径之外一律不做）。
- 桌面端受授查看、桌面发起分享入口、桌面→门户交接通道：未获批准前不设计接口、不预埋开关冒充已通；获批后须先回填本计划第 4 节再实施。
- 产物身份、版本字段与归档存储（归 ED-082）、授权记录与冻结/撤销实现（归 ED-021）、网页编辑新版本（ED-020）、桌面过程展示与预览补验（ED-069 已落地面只复跑不改）。
- 真实账号、真实会话正文与真实产物样本、跨账号现场联验、权限攻防与构造越权请求：本项离线段一律合成样本＋合成上下文；现场段待环境与账号就位后另行批准。

## 4. 契约引用

实现主规划 C-01、C-02、C-03（总规划 `:70–80`）：验收状态与任务终态严格分开，结果只留稳定原因码与完整哈希、不含会话正文；跨端标识只用脱敏别名。021/082 已确认口径为本项验收基准（021 第 4 节逐条为准，本节只引用不改写）：

- 可见正文仅三类：用户提问、助手可见回复、工具状态摘要（`tool_name`＋`status`）；排除内部推理、工具原始参数与结果预览及元数据字段。
- 冻结语义：分享时刻冻结正文副本与产物 `(artifactId, version, sha256)` 钉子；事后替换、新消息或新版本不进入既有分享，更新须重新分享。
- 能力：只读基线；预览默认开、下载默认关、所有者逐份单独允许下载；撤销即时阻断后续对话与产物访问，已下载副本明示不回收。
- 身份与存储边界：产物以稳定 `artifactId`＋独立版本号＋完整 SHA256 标识（082），个人文件留本机不在可选分享集；无钉子会话为仅对话分享并如实标注。
- **桌面侧定性（本项独有）**：`POST /api/messages/forward`、收藏、历史搜索与 `messagesForShareExport` 的一切结果证据等级恒为 `local-behavior`；它们通过只证明本地行为，不提升任何分享分项结论。桌面发起入口与门户交接在获批前恒记 `blocked:desktop-initiator-not-approved` / `blocked:desktop-portal-handoff-not-approved`，不得以「已有设备登录/托管会话」等相邻能力外推批准。

**可复用证据 vs 待决缺口（逐项分账）**

| 项 | 等级 | 说明 |
| --- | --- | --- |
| 内部转发进另一本机会话、收藏后可查、历史搜索跳转高亮 | 可复用（local-behavior） | 只证明本地行为；激活后以边界测试复跑锁定，不改语义 |
| 静态导出图片/PDF 生成 | 可复用（local-behavior） | 同上；导出文件不冒充授权交付 |
| ED-069 过程卡与五类预览派发离线用例 | 可复用（preview-surface） | 证明桌面预览面派发与源路径规范化；不证明门户钉子版本预览（派生体面归 021/082） |
| 受授人只读视图、冻结正文、下载门、撤销拦截 | 待决缺口 | 依赖 021 落地；021 T1–T5 未裁定分项逐项 blocked |
| 产物 `(artifactId, version, sha256)` 钉子可解析 | 待决缺口 | 依赖 082 结构与运行时落地；迁移执行未批前产物层 blocked |
| 桌面发起入口、桌面→门户交接 | 待决缺口 | 未批（见上条定性），原因码单列 |
| 分享表结构与审计保留 | 待决缺口 | 021 T1 待确认：保留期、可见范围、删会话后存废建议值见 021 第 4 节，未批前不建表、不以日志冒充审计 |

## 5. 改动清单

### 5.1 `tests/test_ed068_desktop_sharing_boundary.py`（新建，03 树，激活后）

- 位置：03 树根 `tests/`，同 025 隔离范式（进程内 TestClient、合成会话、conftest 临时 HOME 隔离）。
- 行为：以合成消息走既有 `forward_messages` 路由转发到另一本机会话，断言目标会话见副本、源不变；断言转发不写任何授权记录面（无分享存储被触碰、以路由表核对不存在分享端点）；`messagesForShareExport` 静态导出只做既有用例复跑引用（前端文件不改）。结果元数据写 `evidence_class="local-behavior"`。
- 约束：只用既有端点与合成数据，不新增端点、不改转发/收藏/导出语义。

### 5.2 `enterprise/apps/web-portal/src/lib/chat-history/sharing-acceptance.test.ts`（新建，04 树，激活后且 021/082 落地后）

- 位置：与 021 的 `sharing.test.ts` 同层同根，本文件只做受授人视角的正常产品流程串联断言，不重复 021 的存储层单测、不另造授权存储。
- 合成流程（每步均为正常产品动作，合成租户/合成所有者/合成受授人上下文，绝不触真实账号）：创建含可见正文与可解析钉子产物的合成会话 → 所有者授予受授人（下载关）→ 受授人列表见「与我分享」条目、打开只读视图（无写回调面）断言冻结正文三类与版本标注 → 预览响应为钉子版本派生内容（`sourceSha256` 等于钉子、`derivedSha256` 为派生体自身摘要且不等于原件哈希）、下载模式被能力拒绝 → 所有者单独开下载后下载原件且完整 SHA256 等于钉子 → 所有者侧产生新版本后旧分享预览/原件仍指向钉子版本 → 所有者撤销后四路（列表、直达、预览、下载）全拒且已下载副本不变 → 另以无产物合成会话断言「仅对话、不含产物」标注、个人本地文件标识永不出现在可选集与钉子清单。
- 未落地即 blocked：082 版本字段/派生预览体生成面未落地时产物层分项记 `blocked:artifact-pin-missing`；021 T1 未裁定时审计分项记 `blocked:audit-retention-pending`，不跳过冒充。

### 5.3 验证步骤（激活实施后执行，本轮不执行）

1. 本地边界段：跑 5.1 新测试与转发/收藏/导出既有用例复跑，结论只记 local-behavior。
2. 受授人段：跑 5.2 合成流程全段；每段结果按第 4 节表格分账（可复用证据 / 待决缺口），缺口原因码逐项给出。
3. 现场段（另行批准后）：桌面真实任务 → 所有者门户授权 → 受授人账号开只读视图核对正文与钉子版本预览/下载 → 撤销复核；标识只用脱敏别名（C-02）。未批准前恒 blocked，不提前占位冒充。

## 6. FR / NFR / AC

- **FR-1 本地证据钉级**：WHEN 内部转发、收藏、静态导出被用作证据，THEN 结果只记 `evidence_class="local-behavior"`，不提升任何分享分项结论。
  - AC-1.1：`tests/test_ed068_desktop_sharing_boundary.py::internal_forward_is_local_behavior_not_sharing`：合成消息经既有转发端点进另一本机会话后，断言副本可见、源会话不变、无授权记录新增；同文件 `::sharing_verdict_never_claims_local_surfaces` 断言结果结构中 local-behavior 证据不计入分享分项（以本计划第 4 节表格三列为断言面）。
- **FR-2 受授人只读可见**：WHEN 受授人以自己（合成）账号打开分享条目，THEN 见分享时刻冻结的可见对话与钉子版本标注，无输入框与写回调；所有者本人历史行为不变。
  - AC-2.1：`sharing-acceptance.test.ts::grantee sees frozen snapshot read-only`：合成所有者授予→受授人打开，逐行断言冻结正文三类、无推理与参数预览字段、版本标注为分享时版本；所有者侧列表与普通会话不变。
- **FR-3 预览默认、下载单独允许**：WHEN 受授人打开钉子产物，THEN 预览恒为钉子版本派生内容且不返回原件字节；原件只在所有者单独允许下载后返回且完整 SHA256 等于钉子。
  - AC-3.1：`sharing-acceptance.test.ts::preview derived only and download separately gated`：默认下载模式能力拒绝；开开关后下载哈希等于钉子；预览响应 `sourceSha256` 等于钉子、`derivedSha256` 不等于原件哈希；新版产生后旧分享两路仍指向钉子版本。
- **FR-4 撤销即时阻断**：WHEN 所有者撤销，THEN 受授人列表、直达、预览、下载立即拒绝；已下载副本不变且回执不承诺回收。
  - AC-4.1：`sharing-acceptance.test.ts::revoke blocks grantee reads`：撤销前后四路断言。
- **FR-5 仅对话标注与个人文件隔离**：WHEN 会话无产物钉子，THEN 标注「仅对话、不含产物」；个人本地文件永不进入钉子清单。
  - AC-5.1：`sharing-acceptance.test.ts::conversation-only label and personal files excluded`。
- **NFR-1 缺口分账**：桌面发起/交接未批、021 分享表与审计保留（T1）待确认、082 迁移执行未批、派生预览体待批——任一未决对应分项记 blocked 且整项结论非 passed，不得以其他分项通过掩盖；结果只留稳定原因码与完整哈希。
  - AC-6.1：`sharing-acceptance.test.ts::undecided gaps segmented blocked`：在任一依赖未落地构造下断言对应分项原因码（`blocked:desktop-initiator-not-approved`、`blocked:desktop-portal-handoff-not-approved`、`blocked:audit-retention-pending`、`blocked:artifact-pin-missing`）且整项非 passed。

## 7. 测试命令

本轮不运行任何测试（仅起草）。激活后（前置：021 授权面与 082 版本钉子面已落入基线；未落地时 FR-2–FR-5 产物/视图相关分项记 blocked，不跳过冒充；本地段 5.1 不依赖 021/082，可先行）：

```bash
python3.12 -m pytest tests/test_ed068_desktop_sharing_boundary.py -q
pnpm --prefix enterprise/apps/web-portal test -- src/lib/chat-history/sharing-acceptance.test.ts src/lib/chat-history/sharing.test.ts
pnpm --prefix desktop test -- src/components/messages/tool-call-card-process.test.tsx src/utils/workspace-file-path.test.ts
```

### 7.1 完成判定

- 判定命令：`sh -c 'echo "blocked:pending-activation desktop-initiator-not-approved desktop-portal-handoff-not-approved audit-retention-pending artifact-pin-pending" >&2; exit 2'`

激活时须先回填：021 T1–T5 结论、082 落地状态、桌面发起/交接是否获批（含通道与身份口径），再把判定命令换成覆盖第 6 节 AC 的真实复跑命令（03 树边界测试＋门户受授人合成流程＋069 预览复跑），然后进入实施。本阶段执行判定命令恒为 blocked，属预期行为。

## 8. 回滚方式

本阶段只动本计划文件（覆盖既有空草稿），删除或回退本计划即回滚，无产品改动、无数据与会话变更。实施阶段回滚：删除 5.1/5.2 两新测试文件即回滚（均为新增、零生产代码改动）；若届时附带任何生产改动，须先修订本计划第 5、9 节并单独批准，届时按文件清单逐项还原。

## 9. 越界边界（no-scope-creep）

```text
.cursor/plans/pending/2026-12-15-ed-068-desktop-sharing.plan.md
tests/test_ed068_desktop_sharing_boundary.py
enterprise/apps/web-portal/src/lib/chat-history/sharing-acceptance.test.ts
```

- 本阶段只起草，保持 pending。WT03 仅负责桌面边界；门户用例由 WT04 在 ED-021、ED-082 对应功能就绪后复用或补验，不随 WT03 激活开放写入。若 ED-021 已覆盖对应断言，直接引用同一次任务的证据，不重复建测试文件。
- AC-1.1 与 AC-6.1 中的证据分类、待决原因由验收人登记，不能编写返回预设结果的测试替身证明结论。无可观测的授权记录来源时，不得以空列表证明未新增授权。仅有本地转发、收藏、导出证据时，分享仍为 `blocked`。
- 激活后不得碰：转发/收藏/导出既有语义（`agenticx/studio/server.py` 的 `forward_messages`、`desktop/src/utils/export-pdf-html.ts`、`ChatPane` 收藏回调）、021 的授权存储与路由实现、082 的产物存储与 schema、ED-069 两测试文件、`desktop/` 其他组件、`.rdflow` 台账。
- 禁止事项：不以桌面发起、交接、审计表已批为由外推未批授权；不以内部转发/收藏/导出冒充分享证据；不取真实账号、真实会话正文或真实产物作样本；不做权限攻防与构造越权请求；不启动应用或服务、不联网安装。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录

- 决策记录（2026-12-15 用户确认）：分享仅受邀人可见；保留期随租户策略，默认 90 天可调（参数化，不得硬编码为永久保留）。

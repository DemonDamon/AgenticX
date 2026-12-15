# ED-090 企业技能中心自建技能提交与发布

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 产品代码考证于 05-capabilities 工作树分支 `feat/ed-capabilities`、提交 `04cbb6b755e46eec29f1d96009e2ee4493631773`（2026-12-15）；总规划为 07-integration 树 `.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`。需求口径优先序为 `../wave0/05-review.md` 第 10、13 行（090–092 为保留必须项、从企业技能中心验证自建提交发布、CLI 与本地版本库只算复用线索）、总规划 W2 队列（WT05 含 090）、`../wave0/05.md` 第 23 行 ED-090 条。下文行号是起草时的行号；实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。产品代码路径均以 05-capabilities 工作树根目录为基准书写。本计划仅起草，不激活不实施；不做实际发布、不执行任何技能、不连库迁移。

---

## 0. 重大决策清单（先列；未裁决不实施对应部分）

- D1 「自建」主体与入口：现行真实入口是管理台技能面板由管理员经 `POST /api/admin/skills` 建租户技能（`origin=tenant`、`shelfStatus=draft`），门户用户侧 `GET /api/me/skills` 只读列出可选用技能、无自助提交入口。待裁决：090 的「自建提交」是否就以管理台代建租户技能为验收对象，还是须新增门户用户自助提交入口（新入口须另定提交者身份、所有权与撤回语义）。无裁决前只按现行管理台入口规划验证，不预建用户提交面。
- D2 技能包内容与来源证明：现行创建只登记 `bundleUri`/`bundleDigest` 自由字符串（不上传包体、不验 digest 与内容一致）。待裁决：包体托管与摘要校验归谁（登记外部 URI 人工负责，还是中心接收包并复算摘要）。裁决前只验登记字段与状态流转，不宣称「包内容已验真」。
- D3 版本策略与 091 的边界：现行 `version` 为创建时自由字符串（缺省 `0.0.0`），发布不校验版本递增，更新可经 PATCH 改版本。待裁决：版本格式、递增规则与回滚语义 entirely 归 ED-091，本项不自定 semver 或回滚策略，只消费「版本字段随记录存续」这一事实。
- D4 审批预设与发布门：现行发布前经租户/平台审批设置决定是否要求审批（`skillPublishPresetSlug` 预设命中时须有已批准请求并在发布时消费）。待裁决：090 验收环境采用何种预设配置（无预设直发 vs 必审）须在实施记录中写明，两种配置下的发布路径都须有用例，不得只验其一冒充全覆盖。
- D5 签名与远端注册表：`05.md` 原条目称「远端发布、签名与版本策略需运行验证」。现行企业发布链无签名环节，本地/远端注册表（CLI）另有写令牌机制。待裁决：签名是否纳入 090（提案为不纳入、仅登记现状），不得把 CLI 注册表的写令牌冒充企业发布签名。
- D6 可见范围与 092 的边界：发布成功（`shelfStatus=published`）只决定上架状态；「指定范围可见与复用」归 ED-092（复核口径已定：转内部核验、不等待澄清）。本项不决定授予范围、部门可见性与 `SCOPE_REGISTRY` 口径，只验发布后记录状态与门户可选用映射的既有口径。
- D7 发布与消费的原子性：现行 `publishSkill` 先单独更新架状态、再单独消费审批（两次独立写操作，非单事务）。待裁决：该非原子窗口（两次发布并发时同一已批申请可能被双双读取）是否须在本项内收紧（归入同事务或加状态前置条件），还是登记为已知边界后沿用；裁决前本计划不声称原子，证据上限按第 5 节分层表述。

## 1. Goal

自建租户技能经企业技能中心建草稿、记安全扫描结论、（按租户审批预设）提交并消费审批后正式发布，发布前草稿不可用、危险或未扫描结论不可发布、平台来源技能不可经此路径改写，全流程以合成静态文本样本与假存储离线复现。

## 2. 根因与证据

对应主规划 G-04 的能力交付面（目标环境能力待实证）与 TC-14 关联（095–097 以技能实际产出验收的前置）；复核口径见 `../wave0/05-review.md` 第 10 行（从企业技能中心验证自建提交发布，CLI 与本地版本库只算复用线索）。与相邻项分工：091 管版本记录与回滚、092 管指定范围可见、093 管自动审核与人工复审队列，本项只管「提交→扫描门→审批门→上架」这一段生命周期，不决定版本规则、可见范围与审核规则本身。逐项事实如下（05-capabilities 工作树，只读考证）：

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 管理台建技能是自建入口：`POST /api/admin/skills`（`provider:update` 域）调 `createSkill`，落库 `origin=tenant`、`shelfStatus=draft`、`status` 缺省 `active`、`version` 缺省 `0.0.0`、`bundleUri/bundleDigest` 为登记字符串 | `enterprise/apps/admin-console/src/app/api/admin/skills/route.ts` 的 `POST`；`enterprise/apps/admin-console/src/lib/db-stores/postgresql/capability-packs-store.ts` 的 `createSkill` | route 23–57；store 220–248 |
| 扫描结论独立记录、不可随手改：`PUT /api/admin/skills/[id]/scan` 只收已扫结论（校验 verdict 三值与 source 必填、扫描者取自会话），`POST` 经技能注册表服务现场扫描后落库；存储层 `recordSkillScan` 明示不并入通用 PATCH 以防人工把 dangerous 改成 safe | `enterprise/apps/admin-console/src/app/api/admin/skills/[id]/scan/route.ts`；`capability-packs-store.ts` 的 `recordSkillScan` | scan route 全文；store 253–279 |
| 发布双门：`publishSkill` 先拒平台来源技能（只读错误），再以 `assertScanAllowsPublish` 拦未扫描与 dangerous（`ShelfPublishError`），再以 `assertShelfPublishApproval` 按租户/平台预设要求已批请求（无预设返回空放行），通过后置 `shelfStatus=published` 并消费审批；路由把审批未过映射 40901、扫描/形状错误 40000、平台只读 40300 | `capability-packs-store.ts` 的 `publishSkill`；`enterprise/packages/config/src/ecp-shelf-lifecycle.ts` 的 `assertScanAllowsPublish`；`enterprise/apps/admin-console/src/app/api/admin/skills/[id]/publish/route.ts` | store 281–308；lifecycle 23–30；publish route 全文 |
| 提交审批是既有面：`POST /api/admin/skills/[id]/publish-request` 经 `submitShelfPublishApprovalRequest` 以 `resourceType=enterprise_skill` 发起审批；管理台 `SkillsPanel` 已串起建档表单、扫描、上架申请、发布（409 时提示审批未过）、启用停用与删除，架徽标区分 published 与草稿 | `enterprise/apps/admin-console/src/app/api/admin/skills/[id]/publish-request/route.ts`；`enterprise/apps/admin-console/src/components/capabilities/SkillsPanel.tsx` | publish-request 全文；Panel 60–220 |
| 门户侧可见口径（092 边界内的既有消费面）：`GET /api/me/skills` 把技能映射为可选用当且仅当扫描结论 safe 且状态 on，其余带原因码（inactive/caution/dangerous/unscanned）返回 | `enterprise/apps/web-portal/src/app/api/me/skills/route.ts` 的 `GET` | 8–28 |
| 审批状态机（pg/mysql 双实现同构，逐行核对一致）：提交申请只建 `pending` 请求（含 pending 人工步），路由 200 仅代表申请已登记、不代表批准；独立审批动作 `approveApprovalRequest` 通过人工步后派生 `approved`（`rejectApprovalRequest` 失败步派生 `rejected`），均校验请求仍 pending 且审批人租户/域合规；发布门只认 `status=approved` 且 `consumedAt` 为空的最新申请，消费后置 `consumedAt` 不可复用。纯函数门 `assertPublishApprovalGate` 同义：预设命中而状态非 approved 或已消费即抛 `ApprovalRequiredError` | `enterprise/apps/admin-console/src/lib/db-stores/postgresql/ecp-approval-store.ts` 的 `submitShelfPublishApprovalRequest`（391、406）、`approveApprovalRequest`（446–479）、`findLatestApprovedRequest`（540–554）、`consumeApprovalRequest`（565–570）；mysql 同名文件同行号同构；`enterprise/packages/config/src/ecp-approval-workflow.ts` 的 `assertPublishApprovalGate`、`presetRequiredForAction` | pg store 391–610；config 73–153 |
| 发布后消费分两步、非原子：`publishSkill` 先以独立更新置 `shelfStatus=published`，再单独调用 `consumeApprovalRequest` 置消费时间，两次写操作之间无事务包裹 | `capability-packs-store.ts` 的 `publishSkill` 后半段 | 294–303 |
| `enterprise_skills` 插入写点不止建档一处（pg 实现枚举，mysql 为同名文件镜像）：`capability-packs-store.ts:227`（管理台自建登记）、`platform-catalog-store.ts:236`（平台目录同步）、`expert-package-sync.ts:98`（平台模板安装副本）与 `:148`（平台技能物化） | `enterprise/apps/admin-console/src/lib/db-stores/postgresql/` 上述三文件 | 227 / 236 / 98 / 148 |
| CLI 与本地注册表不是企业发布：`agx skills publish` 经 `SkillRegistryClient.publish` 发本地文件注册表（`~/.agenticx/registry.json`）或自带令牌的远端注册表服务，无租户、架状态、审批与扫描门语义；企业技能注册表服务（FastAPI）只提供搜索与扫描端点（内部令牌），亦非发布面 | `agenticx/cli/skills_commands.py` 的 `publish_skill`；`agenticx/skills/registry.py` 的 `SkillRegistry.publish` 与本地存储段；`enterprise/apps/skill-registry/skill_registry/app.py` 的 `/registry/search`、`/registry/scan` | cli 106–128；registry 126、185、358；app 68–84 |
| 既有合成测试可复用：配置包生命周期与审批工作流纯函数测试、扫描路由测试（结论落库与非法结论拒绝、扫描者取会话）、平台只读拒绝测试；发布与建档路由无独立组件/路由测试；PG 集成测试存在但依赖真实库（本项计划阶段禁用） | `enterprise/packages/config/src/__tests__/ecp-shelf-lifecycle.test.ts` 与 `ecp-approval-workflow.test.ts`；`enterprise/apps/admin-console/src/app/api/admin/skills/[id]/scan/__tests__/route.test.ts`；`.../skills/__tests__/platform-readonly.test.ts` | 见左列 |

## 3. In scope / Out of scope

### In scope（本轮仅起草计划；裁决后实施验证段）

- 以合成静态文本技能样本与假会话/业务替身按三层证据复现：层 R 证路由入参与错误映射、层 P 证扫描门与审批门纯判定（pending 不放行、已批未消费放行、已消费不复用）；层 B 真实业务函数加底层数据替身无现成接缝、整体记 `blocked`，不以层 R 串接冒充执行（第 5.0 节）。
- 复用既有纯函数与路由测试为回归门，补发布与建档两条路由的合成测试（第 6 节），不连真实数据库、不写迁移。
- 核实并记录 CLI/本地注册表与企业发布链的不可替代边界（负向断言见第 6 节 FR-5）。

### Out of scope

- 实际发布任何真实技能、执行被发布技能、连真实数据库执行迁移、部署或启动技能注册表服务。
- 门户用户自助提交入口（D1 未裁决前不预建）、包体上传与摘要复算通道（D2）、签名机制（D5）、版本递增与回滚规则（归 091）、可见范围与授予规则（归 092）、扫描规则本身与人工复审队列（归 093）。
- 本地注册表（`registry.py`）与 CLI 发布命令的语义变更。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以 CLI 本地发布冒充企业发布、不以假存储通过冒充真实库联验。

## 4. 契约引用

总规划第 5 节冻结契约原样照抄字段，本项实现 C-01 的证据口径（C-02 跨端联验与 C-03 环境记录默认不产生，发生联验时按同一口径登记）：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-090`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 须分段写明（纯函数回归、路由合成段、审批预设两配置段），真实库联验未取证时上限 `blocked`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名。本项默认不发生跨端联验；若管理台侧与门户侧同环境联验，技能以脱敏别名登记、状态序列以 `draft→scan→published` 事件引用登记，不写真实技能正文与凭据。
- C-03：环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 `blocked`。不得存凭据或原始业务数据。
- 既有错误码口径沿用（不新增）：发布审批未过 `40901`、扫描/参数错误 `40000`、平台只读 `40300`、未登录/无域 `40101` 段式信封（以各路由现行实现为准，实施时逐路由核对回填）。

## 5. 改动清单

本轮不改任何文件。以下为裁决后实施时才允许动工的验证面；默认零生产改动，确切缺口须先在合成测试中复现并另行批准才可改生产文件。

### 5.0 证据分层（先定边界，禁止用替身证明被替身对象）

本项可离线证明的只有三层，实施记录必须逐项标注所属层，不得跨层宣称：

| 层 | 内容 | 替身允许范围 | 证据上限 |
| --- | --- | --- | --- |
| R 路由映射层 | 鉴权域透传、请求体形状、业务异常到错误码/HTTP 状态的映射、响应信封 | 可 mock 业务函数（`createSkill`/`publishSkill`/`submitShelfPublishApprovalRequest`）与会话 | 只证明映射正确；不得据此宣称建档缺省值、扫描门或审批门判定已验（判定在存储层） |
| P 纯函数层 | `assertScanAllowsPublish`、`assertPublishApprovalGate`、`presetRequiredForAction`、`canActorApproveManualStep` 等 `@agenticx/config` 纯判定 | 无替身，真实函数纯入参出参 | 证明给定结论/状态时门的放行拒绝语义；不证明持久化与并发 |
| B 业务执行层 | `createSkill` 缺省落库、`publishSkill` 双门后置 published 并消费、`approveApprovalRequest` 状态流转 | 只允许替换最底层数据访问（drizzle 句柄），业务函数本身必须真实执行 | 现行 pg/mysql 存储函数内部直调 `getIamDb()`，无注入接缝——纯离线接缝不存在时本层整体记 `blocked`，不得以 mock 掉业务函数冒充；引入注入接缝的改造须另行批准（第 9 节） |

申请已提交（路由 200）与审批已通过是两个状态：提交只产生 `pending` 请求，独立审批动作通过人工步后请求才派生 `approved`；已消费（`consumedAt` 非空）的批准申请不可复用（查找面只认 approved 且未消费）。发布后更新与消费是两次独立写操作（非原子，见 D7）。

### 5.1 发布链路由映射测试（新文件，层 R；不证明门判定本身）

- 位置：新建 `enterprise/apps/admin-console/src/app/api/admin/skills/[id]/publish/__tests__/route.test.ts` 与同级 `publish-request/__tests__/route.test.ts`，替身约定照抄既有 `scan/__tests__/route.test.ts`（mock 业务函数与会话、断言调用入参与响应码）。
- 改之前：发布与提交申请两条路由无独立测试。
- 改之后只断言映射：`publishSkill` 替身抛 `ShelfPublishError` → 40000、`ApprovalRequiredError` → 40901、`PlatformSkillMetadataReadonlyError` → 40300、成功 → 200 且把替身返回记录原样放入信封；无 `provider:update` 域时业务替身零调用。`publish-request` 路由只断言以会话租户、`enterprise_skill` 资源类型与请求者登记调用替身并回 200——响应 200 只证明申请已登记（pending），不断言审批结论。注意：发布路由本身不做判定（判定在存储层），故本层用例一律标注「映射证据」。

### 5.2 建档路由映射测试（新文件，层 R；缺省值不在本层证明）

- 位置：新建 `enterprise/apps/admin-console/src/app/api/admin/skills/__tests__/create.test.ts`。
- 改之前：建档路由无测试；`origin=tenant`、`shelfStatus=draft`、版本缺省 `0.0.0` 等缺省值定义在 `createSkill` 存储层（220–248 行），不在路由。
- 改之后只断言：缺 slug 时路由在调用业务替身前回 40000；合法体逐字段透传替身（含未传字段不被路由层补默认）；无域时零调用。缺省落库证据属层 B，无离线接缝时记 `blocked`（见 AC-1.1），不得用假 `createSkill` 返回的记录冒充缺省已验。

### 5.3 回归门（既有测试原样复跑，不改断言）

- 位置：配置包 `ecp-shelf-lifecycle.test.ts` 与 `ecp-approval-workflow.test.ts`（层 P：扫描门、审批门、预设选择、人工步资格）、扫描路由测试（层 R 先例）、平台只读测试、门户能力映射测试（`capability-packs-reader.test.ts`）。
- 改之后：五组全绿为实施完成前提；任一组失败先区分是基线既有失败还是本项引入，基线失败记 `blocked` 分项不得顺手改断言。

## 6. FR / NFR / AC

每条 AC 写明测试文件（实施时新建，见第 9 节）、函数名与断言点；真实库与真实发布段恒为 `blocked`，不以合成段冒充。

- **FR-1 建档落草稿（分层证据）**：WHEN 管理员以合法域提交合成技能登记，THEN 路由层（层 R）只负责 slug 必填与逐字段透传；租户来源、draft 架状态与版本缺省 `0.0.0` 是存储层 `createSkill` 的定义（220–248 行），门户可选用映射中未扫描不可选沿既有口径。
  - AC-1.1：`enterprise/apps/admin-console/src/app/api/admin/skills/__tests__/create.test.ts::test_create_route_requires_slug_and_transparent_passthrough`：替身业务函数断言缺 slug 时路由回 40000 且替身零调用、合法体逐字段透传且未传字段不被路由补默认、无域时零调用——该例只证层 R。缺省落库断言属层 B：现行存储函数内部直调 `getIamDb()` 无注入接缝，纯离线不可行即整分项记 `blocked` 并以代码锚点（227–239 行）为上限证据，禁止以替身返回记录冒充。
- **FR-2 扫描门守发布（层 P 判定 + 层 R 映射）**：WHEN 技能无扫描结论或结论为 dangerous，THEN 纯函数门拒绝发布；safe 与 caution 不被扫描门拒绝（caution 仍须过审批预设门，见 FR-3）。
  - AC-2.1：`enterprise/packages/config/src/__tests__/ecp-shelf-lifecycle.test.ts` 既有 `assertScanAllowsPublish` 用例全绿（层 P 回归）；`publish/__tests__/route.test.ts::test_publish_route_maps_scan_rejection_to_40000` 以替身抛 `ShelfPublishError` 断言路由映射 40000（层 R，只证映射）；两层合并仍不证明存储层发布事务，层 B 记 `blocked`。
- **FR-3 审批分三态、消费不复用**：WHEN 预设命中发布动作，THEN 申请待审（pending）时发布仍得 40901、独立审批动作通过后才可发布、发布成功后消费该申请且不可复用（已消费被查找面排除）；预设未命中时跳过审批直发。提交申请的 200 只代表登记 pending，不代表通过。
  - AC-3.1（层 P）：`ecp-approval-workflow.test.ts` 的 `assertPublishApprovalGate` 既有用例覆盖 pending 状态抛错、approved 且未消费放行、已消费（`consumedAt` 非空）抛错；无预设放行在 §9 新增的 publish 路由测试文件中单独调用真实纯函数验证，不能计作路由或存储层证明。
  - AC-3.2（层 R，新映射测试）：`publish/__tests__/route.test.ts::test_publish_route_maps_approval_required_to_40901` 以替身抛 `ApprovalRequiredError` 断言 40901；`publish-request/__tests__/route.test.ts::test_submit_publish_request_registers_pending_only` 断言替身以 `enterprise_skill` 资源与请求者会话被调用、响应仅回登记结果且测试内不出现任何「已批准」断言。
  - AC-3.3（层 B，完整链路本轮不验）：真实存储序「建档→扫描→提交→审批通过→发布→消费→再发布被拒」不在本轮三份路由测试范围内，不得以层 R 替身串接冒充。发布更新与消费两次写非原子（D7）。复核修正（优先于全文“无接缝”表述）：直调 `getIamDb()` 不等于不能替换模块，`admin/iam/bulk-import/__tests__/route.test.ts` 有模块替身先例；本轮 `blocked` 指尚未验证完整存储行为，不代表技术上不可离线测试。
- **FR-4 平台来源只读（层 R 映射 + 既有回归）**：WHEN 对平台来源技能调用发布，THEN 存储层抛只读错误、路由映射 40300。
  - AC-4.1：`publish/__tests__/route.test.ts::test_publish_route_maps_platform_readonly_to_40300` 以替身抛 `PlatformSkillMetadataReadonlyError` 断言映射（层 R）；既有 `platform-readonly.test.ts`（PATCH 面）复跑全绿为回归门。
- **FR-5 与 CLI 本地注册表分界（限定本次入口、按写点枚举收口）**：本项自建入口限定为管理台建档路由 `POST /api/admin/skills` → `createSkill` 一条写路径；企业技能表还有平台目录与专家包两条无关写路径，只在实施记录中枚举定性，不以其存在否定本入口、也不以任何检索零命中证明功能。
  - AC-5.1：实施记录列全 pg 写点并标入口归属：`capability-packs-store.ts:227`（本项入口，建档登记）、`platform-catalog-store.ts:236`（平台目录同步）、`expert-package-sync.ts:98`（平台模板安装副本）、`expert-package-sync.ts:148`（平台技能物化），mysql 同名文件为镜像写点另行对账；逐项注明触发面与本项关系（仅第一项属本项）。CLI 本地注册表（`~/.agenticx/registry.json` 与自带令牌远端）不在枚举内、天然不写企业技能表——该分界以代码归属记录为证据，不设 rg 零命中门。
- **NFR-1 合成段零真实副作用（按实际调用断言，不用检索退出码）**：新增测试在无数据库环境变量、无网络的进程内运行，只与替身发生调用；样本为静态文本夹具，不被执行。
  - AC-NFR1.1：层 R 三个新测试文件以替身调用记录断言收口：每例断言替身调用清单逐项等于期望（函数名与入参子集），且拒绝路径断言对应业务替身零调用；复跑命令在清除数据库连接相关环境变量后执行并全绿（以测试进程实际通过为准，不以路径检索的退出码为过）；样本技能只以字符串夹具存在于测试文件，不产生文件系统写入与子进程（由替身调用清单之外无其他副作用面这一结构保证，并在实施记录中逐文件复核导入面）。

## 7. 测试命令

实施时在 05-capabilities 工作树根目录执行；依赖未装或环境缺失时命令如实失败，不得以缺席冒充通过：

```bash
pnpm --filter @agenticx/config exec vitest run src/__tests__/ecp-shelf-lifecycle.test.ts src/__tests__/ecp-approval-workflow.test.ts
pnpm --filter @agenticx/app-admin-console exec vitest run src/app/api/admin/skills/__tests__/create.test.ts src/app/api/admin/skills/__tests__/platform-readonly.test.ts "src/app/api/admin/skills/[id]/scan/__tests__/route.test.ts" "src/app/api/admin/skills/[id]/publish/__tests__/route.test.ts" "src/app/api/admin/skills/[id]/publish-request/__tests__/route.test.ts"
```

### 7.1 完成判定

- 判定命令：`test -s ".rdflow/local/enterprise-delivery/ED-090/$(git rev-parse HEAD)/result.json" && grep -q '"status": "passed"' ".rdflow/local/enterprise-delivery/ED-090/$(git rev-parse HEAD)/result.json" && cd enterprise && pnpm --filter @agenticx/config exec vitest run src/__tests__/ecp-shelf-lifecycle.test.ts src/__tests__/ecp-approval-workflow.test.ts`

说明：退出码为 0 只证明记录在位与纯函数层完好；整条 `passed` 还须合成路由段全绿、D4 两配置都覆盖、独立验收人实际核对。真实库中的建档扫描发布联验在真实环境与授权就位前记 `blocked`，不得以合成段冒充。本轮仅起草计划，执行判定命令必然失败，属预期行为。

## 8. 回滚方式

本轮只动本计划文件，删除或回退本计划文件即回滚，无产品改动、无数据变更。实施阶段默认只有新增测试文件，回退即删除新增测试；若合成测试暴露确切缺口而经批准改了生产文件，其回退以该次改动文件清单为准，任何已发布合成记录随测试环境销毁、不保留。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，均为 05-capabilities 工作树根目录下的路径（默认只应触及测试文件；生产文件一项仅在缺口复现并另行批准后生效）：

```text
enterprise/apps/admin-console/src/app/api/admin/skills/__tests__/create.test.ts
enterprise/apps/admin-console/src/app/api/admin/skills/[id]/publish/__tests__/route.test.ts
enterprise/apps/admin-console/src/app/api/admin/skills/[id]/publish-request/__tests__/route.test.ts
```

- 不得碰的文件或函数（只读复用）：`capability-packs-store.ts` 的建档/扫描/发布实现、`ecp-approval-store.ts` 审批实现、`ecp-shelf-lifecycle.ts` 门控判定、`SkillsPanel.tsx` 界面、门户 `/api/me/skills` 映射、CLI 与本地注册表全部代码（`agenticx/cli/skills_commands.py`、`agenticx/skills/registry.py`、版本模块归 ED-091、审核扫描器本体归 ED-093）、`enterprise/packages/db-schema/` 与任何迁移、全部 `package.json` 依赖面，以及 07 树中除本计划外的任何文件与 `.rdflow` 台账（C-01 记录按总规划在实施取证时另行落盘，不属本节改码范围）。
- 重大变化待裁决：D1 自建入口主体、D2 包体来源与摘要证明、D3 版本策略（归 091）、D4 审批预设验收配置、D5 签名、D6 可见范围（归 092）——逐项列于第 0 节；裁决前禁止以新增用户提交入口、包体上传通道或签名环节绕过裁决直接实施。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 与 091 / 092 / 093 的依赖分界（不自定其规则）

- ED-091（版本记录与回退）：依赖本项的技能生命周期存在，但版本格式、递增、历史与回滚全部归 091；本项只断言 `version` 字段随建档与更新存续，不定义 bump 规则。`agenticx/skills/versioning.py` 与本地回滚链路只作复用线索，不作企业版本语义出处。
- ED-092（指定范围可见与复用）：复核口径已定为转内部核验；本项只消费现行门户可选用映射作回归观察点，不决定授予、部门范围与 `SCOPE_REGISTRY` 三义项中技能范围的最终口径。
- ED-093（自动审核）：扫描结论的产生规则、危险模式判定与人工复审队列归 093；本项只消费 `scanVerdict` 三值与既有扫描路由/注册表扫描面，不改扫描器规则、不建复审队列。
- 依赖顺序：091 与 093 在原文中均以 090 生命周期为前置，092 转内部核验后与发布链并行；本项合成段不依赖三者的实施，只依赖其既有判定面保持不变——若其一在实施前变更判定语义，须先回填本节再复跑回归门。

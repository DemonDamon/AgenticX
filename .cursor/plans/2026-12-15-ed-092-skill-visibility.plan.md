# ED-092 企业技能指定范围可见与复用

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 产品代码考证于 05-capabilities 工作树分支 `feat/ed-capabilities`、提交 `dde829bdb1583b416900b453e4215944d685d234`（2026-12-15，ED-090/091 均已合入或落盘在途）；总规划为 07-integration 树 `.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`。需求口径以 `../wave0/05-review.md` 第 10、13 行为准（092 确定为企业技能中心指定范围可见与复用、原表已明确范围对象、转内部核验不等待澄清、090–092 为保留必须项），`../wave0/05.md` 第 25 行「D 待澄清 / 范围一词多义」旧口径已废止、不再作为依据。下文行号是起草时的行号；实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。产品代码路径均以 05-capabilities 工作树根目录为基准书写。本计划仅起草，不激活不实施；只规划合成普通业务数据的离线测试，禁真实身份与越权探测。

---

## 0. 需求记录核对与重大决策（先列）

本地已授权需求记录检索结果（起草时逐项核对）：`../wave0/05-review.md` 第 10 行是 092 的现行定性依据（企业技能中心、指定范围可见与复用、091/093 邻接、CLI 与本地版本库只算线索）；`research/enterprise-delivery/`（brief、proposal、source_notes、gap_analysis）与总规划全文检索无 092 对象枚举原文；`../wave0/05.md` 第 25 行旧条目已被复核口径废止。**未找到「指定范围对象清单」的原文枚举，故本计划不编造对象清单**，范围对象以生产代码实际支持的分配键为准列全（第 2 节），是否完备列为待决：

- D1 对象枚举完备性：代码支持的分配键为 `all`、用户 ulid、`email:<归一化邮箱>`、`dept:<id>`（直属至根的部门祖先链）、`group:<id>`（用户组）五类。待裁决：是否还有角色等键型应纳入验收矩阵，或现行五类即为 092 的对象全集；裁决前验收矩阵只覆盖已有五类，不预建新键型。
- D2 祖先继承确认：现行语义为部门分配对其子树成员生效（祖先链展开），待裁决该继承深度与「直属部门分配是否达子部门成员」保持现状还是收紧为仅直属；计划按现行代码语义设计用例，裁决改变时只改矩阵预期。
- D3 三态口径确认：待裁决并固定「被分配（在用户视图内） / 有效启用（未被用户退出且未被管理员停用） / 可选用（扫描 safe 且有效启用）」三态为 092 验收词表；现行门户映射已按此实现（`/api/me/skills` 的 `selectable/reason`）。草稿可见性无需裁决：读取层查询已在构造上限定技能须 `status=active` 且 `shelfStatus=published`（reader.ts 195–196 行一带）、包须 `status=active`，草稿与停用项在查询层即被排除；离线只验查询条件构造与返回视图组合，真实库匹配执行记 `blocked`（见第 5 节分层）。
- D4 退出与撤销的边界：待裁决用户自助退出（opt-out）与管理员收回分配（替换 assignmentKeys）是两条独立路径的确认——前者只关个人有效态、不删分配，后者删分配使视图消失；桌面端已同步副本在撤销后的本地残留不在服务端下发面保证内（读取层注释已声明停用项不下发而非标记下发），本项只验服务端视图，不验本地缓存清除。
- D5 平台来源技能的归属：平台目录 grant 下发（租户级生效同步）与租户能力包分配是两条并存分发通道；待裁决 092 验收是否覆盖平台来源技能的租户可见性，还是只验租户自建技能经能力包分配的路径。提案为只验租户自建路径，平台通道仅作分界枚举（见第 6 节 FR-5）。

## 1. Goal

企业技能中心按指定范围分配的自建技能，只在范围内的成员门户列表中可见、扫描合格且有效启用时可选用复用，范围外成员不可见、停用与退出成员不可选，祖先部门继承与租户边界以合成数据离线可验。

## 2. 根因与证据

对应总规划 G-03 的跨端任务面（同一账号换端查看能力）与 G-04 能力交付（技能实际可用）；复核口径见 `../wave0/05-review.md` 第 10、13 行。通用 RBAC（`SCOPE_REGISTRY` 权限域注册表）与本地技能库不是本项依据：本项对象是企业技能的分配键与三态视图，090 已证发布链（建档草稿→扫描→审批→上架），092 只证上架后「谁能看见与选用」。逐项事实如下（05-capabilities 工作树，只读考证）：

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 分配键对象集（代码支持全集）：恒含 `all` 与用户 ulid，归一化邮箱，部门祖先链的 `dept:<id>`，用户组 `group:<id>`；管理台能力包以 `assignmentKeys`（同五类口径）增删分配，空清单表示不分配给任何人 | `enterprise/packages/iam-core/src/repos/assignment-keys.ts` 的 `resolveAssignmentKeysForUser`；`enterprise/apps/admin-console/src/lib/db-stores/postgresql/capability-packs-store.ts` 的 `normalizeAssignmentKeys`（159–160）与 `replaceAssignments`（457 起）；`enterprise/apps/admin-console/src/app/api/admin/capability-packs/route.ts` 的 POST 与 `[id]/route.ts` 的 PATCH | iam-core 测试 21–64 为既有锚；packs route 49–72 |
| 门户列表读路径与查询构造：`loadUserCapabilityView(userId, email, deptId)` 先解析分配键集，再三段查询——包查询限定租户加 `status=active` 加分配键命中（160–168 行）、成员行取包内能力 id、技能行限定租户加 `status=active` 加 `shelfStatus=published` 加 id 在候选集（190–199 行，195–196 为后两条件），MCP 行同理限租户加 active；opt-out 集合单独取回后与视图分离携带。草稿、停用包与停用技能在查询构造层即被排除，不进入后续环节（头部注释与行内注释一致） | `enterprise/apps/web-portal/src/lib/capability-packs-reader.ts` 的文件头注释、`loadUserCapabilityView`、`capabilityStatesFromView`（322–330） | 头部 1–12；函数 149–330 |
| 可选用三态映射（精确语义）：`GET /api/me/skills` 先按 `kind=skill`过滤非技能项，`selectable` 当且仅当扫描结论 safe 且状态 on；不可选时 `reason` 优先序为状态非 on 时恒 `inactive`（压过扫描结论）、状态 on 时 caution/dangerous 取结论本身、其余（结论为空或未知）取 `unscanned`；可选时 `reason` 为 undefined、JSON 中省略；状态本身由 `capabilityStatesFromView` 以 `resolveCapabilityState(true, optOuts.has(id))` 给出——进入视图的项企业侧恒启用，off 只来自用户退出 | `enterprise/apps/web-portal/src/app/api/me/skills/route.ts` 的 `GET`；`capability-packs-reader.ts` 的 `capabilityStatesFromView` | me/skills 14–24；reader 322–330 |
| 门户选择到执行的边界：聊天上下文 `applyAssignedSkillPrompt` 以同视图技能构成目录注入提示词，仅当聚焦技能 safe 且未退出时才按 `bundleUri` 与预期摘要加载正文（加载失败只记 warn 并跳过正文）；此后技能的实际执行（模型调用工具、桌面端同步落地）不在门户视图面内 | `enterprise/apps/web-portal/src/lib/enterprise-skill-context.ts` 的 `applyAssignedSkillPrompt` | 全文 44 行内 |
| 桌面下发与门户列表不等价（设计如此）：`GET /api/desktop/capabilities` 返回全部种类能力的状态列表（含已退出项标 off 以便重新开启）并补 MCP 网关端点；与之相对门户 `me/skills` 只列技能并做可选映射，bootstrap 下发则走有效集（退出项不在内）。三者共用同一视图的理由是口径收敛，不意味着集合相等 | `enterprise/apps/web-portal/src/app/api/desktop/capabilities/route.ts` 的 `GET/PATCH`；`capability-packs-reader.ts` 的 `listAvailableCapabilitiesForUser/effectiveFromView` | desktop route 全文；reader 270–300 |
| 有效态纯判定：`resolveEffectiveCapabilities` 按分配与用户 opt-out 集合给出有效启用集（opt-out 命中即不在有效集），`resolveCapabilityState` 给单项三态；配置包已有纯函数测试覆盖 opt-out 与停用两路 | `enterprise/packages/config/src/` 的能力状态纯函数与 `__tests__/capability-state.test.ts` | 见左列 |
| 复用下发面：桌面端经 `GET /api/desktop/capabilities` 取同一用户视图（按身份解析 userId/email/deptId）并补网关端点，桌面策略再在本机应用；停用项不出现在下发结果（读取层注释口径） | `enterprise/apps/web-portal/src/app/api/desktop/capabilities/route.ts`；`enterprise/apps/web-portal/src/lib/capability-packs-reader.ts` 头注释 | 见左列 |
| 既有测试证明范围（逐项核对名与替身方式）：读取层测试 7 例只覆盖依赖未满足报告 4 例、all 键常量 1 例、视图组合 2 例（不下发已退出项、仍列出已退出项），且以手造视图对象加 `@agenticx/iam-core` 模块替身运行，**从不执行 `loadUserCapabilityView` 的真实查询主干**；分配键测试 3 例（恒含键、邮箱归一与祖先组展开）以假部门/组仓替身运行；能力状态纯函数测试覆盖 opt-out 与停用语义；桌面能力路由测试 4 例以模块替身视图加真实 `capabilityStatesFromView`（`importActual`）证明下发组合与切换端点映射，不证明查询过滤 | `enterprise/apps/web-portal/src/lib/__tests__/capability-packs-reader.test.ts`（35–82）；`enterprise/packages/iam-core/src/__tests__/assignment-keys.test.ts`（21–64）；`enterprise/packages/config/src/__tests__/capability-state.test.ts`；`enterprise/apps/web-portal/src/app/api/desktop/capabilities/__tests__/route.test.ts`（53–129） | 见左列 |

代码支持范围 vs 清单明确对象：本地需求记录未找到对象枚举原文（第 0 节），上表五类键是代码实际支持集；本计划不把五类冒充「需求指定清单」，其完备性以 D1 裁决为准，验收矩阵只覆盖已支持集。

## 3. In scope / Out of scope

### In scope（激活仅覆盖既有行为的离线测试）

- 以合成普通业务数据按三层离线证据设计（第 5.0 节）：分配键解析层真实函数加假仓、生产查询构造层只断言构造参数（条件集合）与返回视图组合层只消费查询后行夹具；租户隔离与真实匹配的执行证据记 `blocked`，不用替身预过滤自证。
- 复用既有测试为回归门并补门户列表路由的确切空白（第 6 节）；默认零生产改动，缺口须在合成用例中复现并另行批准才可改生产文件。查询构造参数捕获不可行的部分当场收窄到组合层并在实施记录标明（第 5.2 节）。

### Out of scope

- 用真实身份、真实部门与真实成员做可见性探测（含跨租户或跨用户试探）；一切用例只用合成标识在进程内替身中运行。
- 通用 RBAC 权限域（`SCOPE_REGISTRY`）的验收、本地技能库可见性、桌面端本地同步缓存的清除验证。
- 技能发布链（090）、版本回退链（091）、扫描规则（093）的语义变更；授予范围的任何策略改动须待 D1/D2 裁决。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以合成矩阵冒充真实组织联验。

## 4. 契约引用

总规划第 5 节冻结契约原样照抄字段，本项实现 C-01 的证据口径：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-092`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 须分段写明（分配键层、门户列表层、三态层、桌面下发层），真实环境段未取证时上限 `blocked`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名。本项默认不发生跨端联验；发生时技能与范围以脱敏别名加分配键类别登记，不写真实用户、部门与技能正文。
- C-03：环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 `blocked`。不得存凭据或原始业务数据。
- 既有错误码与三态口径沿用：`me/skills` 的 `selectable` 与 `reason` 取值（inactive/caution/dangerous/unscanned）按现行实现照抄，不新增状态名。

## 5. 改动清单

激活后仅允许第 9 节三个测试文件。D1–D5 不影响记录现状，不得据此新增产品规则或宣称交付通过。

### 5.0 合成分层与替身策略（先定边界，防替身自证）

| 层 | 内容 | 替身策略 | 证据上限 |
| --- | --- | --- | --- |
| K 键解析层 | `resolveAssignmentKeysForUser` 的五类键展开（祖先链、组、邮箱归一） | 假部门祖先仓与假用户组仓（既有测试约定） | 证明键集构造；不证明任何表内匹配 |
| Q 查询构造层 | `loadUserCapabilityView` 三段查询的条件构造（租户、active、published、候选 id 集、分配键集）与 opt-out 取回 | 仅替换最底层表句柄为记录型假查询构造器：逐段记录构造调用入参（表、where 条件中的列与值、limit），返回测试夹具行；业务函数真实执行组装逻辑 | 只证明构造参数与组装（含早退、去重、分组、排序）；夹具行是被测代码的输入而非查询结果，**不得据此宣称租户隔离或 draft 排除在真实库中成立**——真实匹配（层 B）连库禁用、整体 `blocked` |
| V 视图组合层 | `capabilityStatesFromView`、`effectiveFromView`、`resolveEffectiveCapabilities` 的三态与有效集合成 | 直接以手造视图/分配入参调真实函数（既有测试方式） | 只证明组合语义；不证明视图来源真实 |
| R 路由映射层 | `me/skills` 与桌面 `capabilities` 路由的会话/身份透传、过滤与映射、错误码 | mock 读取层与会话（090 同约定）；桌面路由既有测试以 `importActual` 保留真实组合函数 | 只证明路由映射；不证明查询过滤 |

Q 层可行性与收窄规则：假查询构造器须能记录每次查询的 where 条件构成（列名与绑定值）；若 drizzle 条件对象在现行版本下不可完好拆解断言，实施时当场收窄——降级为「只记录调用次数与顺序、断言组装结果依夹具行正确」并把条件构造断言整项标 `blocked`，不得改用手写过滤逻辑的假表冒充真实查询（假表按哪种规则过滤就是测试自己在证明自己的过滤），收窄事实须写入实施记录。

### 5.1 分配键合成矩阵（扩展既有测试文件，层 K）

- 位置：`enterprise/packages/iam-core/src/__tests__/assignment-keys.test.ts` 追加用例（既有假仓替身约定）。
- 改之前：既有三例覆盖恒含键、邮箱归一、祖先与组展开的正向命中。
- 改之后：追加负向与边界例——无部门无组时键集恰为 `all` 加 ulid 加邮箱（若入参给邮箱）、无邮箱入参时不产生 `email:` 键、部门链为空时不产生 `dept:` 键；断言全部以返回键集的精确比较收口，不连库。

### 5.2 门户列表主干合成（Q 层记录型替身 + V 层组合，扩展既有测试文件）

- 位置：`enterprise/apps/web-portal/src/lib/__tests__/capability-packs-reader.test.ts` 追加 `loadUserCapabilityView` 主干用例组（现行 7 例不覆盖该函数）。
- 改之前：该函数零覆盖——其三段查询构造、早退分支（无包/无成员）、分组去重与技能/MCP 行映射均无回归锁。
- 改之后：以记录型假表句柄驱动真实 `loadUserCapabilityView`，逐段断言构造参数（技能段含租户、active、published 与候选 id 集条件，依 5.0 收窄规则执行）与组装结果（夹具行 → 视图的分组、去重、排序、opt-out 集合透传）；夹具行明确标注为查询后输入，不作命中过滤证据。参数捕获不可行时按 5.0 收窄并标 `blocked` 子项。

### 5.3 门户三态路由与桌面下发回归（层 R，新建 me/skills 测试）

- 位置：新建 `enterprise/apps/web-portal/src/app/api/me/skills/__tests__/route.test.ts`；桌面面复跑既有 `.../desktop/capabilities/__tests__/route.test.ts` 不改断言。
- 改之前：`me/skills` 无独立测试，`reason` 优先序与省略规则靠人工读码；桌面下发与门户列表的集合关系无跨面断言（且按设计本不等价）。
- 改之后：路由层以替身视图逐态断言——safe 且 on 时 `selectable=true` 且响应无 `reason` 键；off 时 `reason=inactive`（扫描结论为 dangerous 亦然，证明 inactive 优先于扫描结论）；on 时 caution/dangerous 取结论原文、结论为空取 `unscanned`；非技能项被过滤不出现在响应。桌面面只复跑既有 4 例锁定其自身口径（全种类含 off 列表、切换端点的枚举校验与拒绝），不新设与门户列表的相等断言。

## 6. FR / NFR / AC

每条 AC 写明层级与测试落点；全部用合成普通业务数据，真实身份与真实组织数据恒不出现。

- **FR-1 分配键对象集与祖先继承**：WHEN 合成用户解析分配键，THEN 恒含 `all` 与自身 ulid，部门祖先链产生 `dept:` 键、组产生 `group:` 键、无部门无组不产生对应键。
  - AC-1.1：`enterprise/packages/iam-core/src/__tests__/assignment-keys.test.ts` 的 `normalizes email and expands department ancestors plus groups` 既有用例复跑全绿，追加空祖先/空组时键集精确等于基础集的断言。
- **FR-2 查询构造与视图组装（不证明真实匹配）**：WHEN 以合成用户调 `loadUserCapabilityView`，THEN 三段查询按序构造（包段限租户/active/分配键，技能段限租户/active/published/候选集）、组装结果为夹具行分组去重排序后的视图，空包/空成员时按既有早退返回空视图；真实库按条件匹配的执行证据记 `blocked`。
  - AC-2.1：`capability-packs-reader.test.ts::test_load_view_constructs_queries_and_assembles`：记录型假句柄断言分段构造参数（依 5.0 收窄规则）与组装结果；用例名与记录中明确标注「夹具行为查询后输入」，租户隔离与 draft/active 排除在真实库的成立与否记 `blocked`，不得以本例宣称已证。
- **FR-3 三态可选（精确映射）**：WHEN 技能已在视图内，THEN `me/skills` 的过滤与映射为：先滤非技能项；safe 且 on 时可选且无 `reason` 键；off 时 `reason=inactive`（扫描结论不压过状态）；on 时 caution/dangerous 取结论原文、结论缺失取 `unscanned`。
  - AC-3.1：`me/skills/__tests__/route.test.ts::test_selectable_only_when_safe_and_on`：会话与视图替身逐态断言（含 off 加 dangerous 共存时仍为 inactive、safe 且 on 时响应 JSON 无 reason 键、mcp 项不出现）；视图内状态由真实 `capabilityStatesFromView` 在替身视图上产生（importActual，不以手写状态替身冒充）。停用项不下发属查询构造层，由 AC-2.1 的技能段 published/active 条件断言覆盖至构造层为止，真实排除记 `blocked`。
- **FR-4 退出与收回分界**：WHEN 合成用户 opt-out，THEN 分配关系仍在但有效态为关、不可选；管理员替换分配键移除该键后，视图整体消失。
  - AC-4.1：`enterprise/packages/config/src/__tests__/capability-state.test.ts` 既有 opt-out 用例复跑，加 `capability-packs-reader.test.ts` 收回格断言（键移除后视图不含该技能）；两路不合并断言（前者纯函数层、后者读取层）。
- **FR-5 与相邻链分界**：本项不以 RBAC 权限域、本地技能库或平台授予同步代替分配键视图；桌面下发（全种类含 off、补 MCP 端点）、门户列表（仅技能的可选映射）与 bootstrap 有效集（滤 opt-out、按 surface 收窄）是同一视图的三种不同投影，集合互不等价为现行设计，任何跨面相等断言均不设；门户选中到实际执行的证据止于聊天上下文注入（聚焦技能 safe 且未退出才加载正文），执行本身不在本项。
  - AC-5.1：实施记录枚举三条链入口与投影差异（`me/skills` 技能过滤与可选映射、桌面 `capabilities` 全量状态列表、bootstrap 有效集），并以 `enterprise/apps/web-portal/src/app/api/desktop/capabilities/route.ts` 既有 4 例复跑锁定桌面投影自身口径；跨面相等性记 `blocked`（既有测试证明不了、设计上亦不等），不设任何检索零命中门。
- **NFR-1 合成段零真实数据**：全部用例只用合成标识与内存替身，在清除数据库连接环境变量后进程内复跑；拒绝路径以替身零调用断言收口。
  - AC-NFR1.1：层 R 路由测试断言会话替身与读取替身的实际调用清单（次数与入参子集），复跑进程实际通过为准；夹具中用户、部门与租户一律为合成别名，不含真实邮箱域与真实 id 形态样本。

## 7. 测试命令

实施时在 05-capabilities 工作树根目录执行；全部离线合成，不连库、不启服务：

```bash
cd enterprise
pnpm --filter @agenticx/iam-core exec vitest run src/__tests__/assignment-keys.test.ts
pnpm --filter @agenticx/config exec vitest run src/__tests__/capability-state.test.ts
pnpm --filter @agenticx/app-web-portal exec vitest run src/lib/__tests__/capability-packs-reader.test.ts "src/app/api/me/skills/__tests__/route.test.ts" "src/app/api/desktop/capabilities/__tests__/route.test.ts"
```

### 7.1 完成判定

- 判定命令：`test -s ".rdflow/local/enterprise-delivery/ED-092/$(git rev-parse HEAD)/result.json" && grep -q '"status": "passed"' ".rdflow/local/enterprise-delivery/ED-092/$(git rev-parse HEAD)/result.json" && cd enterprise && pnpm --filter @agenticx/iam-core exec vitest run src/__tests__/assignment-keys.test.ts`

说明：退出码为 0 只证明记录在位与分配键层完好；整条 `passed` 还须读取层与路由层合成矩阵全绿、D1 对象枚举与 D3 三态词表回填、独立验收人实际核对，且判定范围不含层 B 真实匹配（租户隔离与 draft/active 真实排除在连库前恒 `blocked`，桌面与门户跨面相等性不设断言）。真实组织与真实成员联验在真实身份与授权就位前记 `blocked`，不得以合成矩阵冒充。本轮仅起草计划，执行判定命令必然失败，属预期行为。

## 8. 回滚方式

回退本计划与新增测试用例，无生产代码或数据变更。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，均为 05-capabilities 工作树根目录下的路径（默认只触测试文件）：

```text
enterprise/packages/iam-core/src/__tests__/assignment-keys.test.ts
enterprise/apps/web-portal/src/lib/__tests__/capability-packs-reader.test.ts
enterprise/apps/web-portal/src/app/api/me/skills/__tests__/route.test.ts
```

- 不得碰的文件或函数（只读复用）：分配键解析与部门仓实现、读取层视图组合实现、能力包存储与管理台分配路由、opt-out 存储、桌面下发与桌面本地策略、平台目录授予链、通用 RBAC 权限域注册表（`SCOPE_REGISTRY` 及其消费面）、全部 `package.json` 依赖面，以及 07 树中除本计划外的任何文件与 `.rdflow` 台账（C-01 记录按总规划在实施取证时另行落盘，不属本节改码范围）。
- 重大变化待裁决：D1 对象枚举完备性、D2 祖先继承深度、D3 三态词表、D4 退出与撤销边界、D5 平台来源技能归属。草稿排除按既有查询构造核对。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 与 090 / 093 的依赖分界

- ED-090（已合入）：提供技能上架底座（草稿、扫描结论、审批、发布置 published）；本项只消费其架状态与扫描字段作可见前置，不重验发布链。技能未上架或未扫描时本项的可选断言只沿现行映射口径，不定义新的上架规则。
- ED-093（自动审核）：`scanVerdict` 三态是本项可选门槛的输入，判定规则与复审队列归 093；本项不改扫描结论口径，结论变化时三态映射用例随既有口径复跑。
- ED-091（版本）：版本记录与回退改变的是技能行版本字段与包引用，本项视图以技能 id 为对象、不以版本号为可见键；091 裁决后若现行版本变化须同步回填 5.2/5.3 的合成夹具版本形态，不改变分配键矩阵结构。

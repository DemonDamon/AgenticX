# ED-093 企业技能中心自动审核（业务状态核对）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 产品代码考证于 05-capabilities 工作树分支 `feat/ed-capabilities`、提交 `210983d5ef2e4738b7ea7d66ace95e215199f56b`（2026-12-15，ED-090/092 已合入）；总规划为 07-integration 树 `.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`。需求口径优先序为 `../wave0/05-review.md` 第 10 行（从企业技能中心验证自动审核）、`../wave0/05.md` 第 26 行 ED-093 条（本地 guard 静态扫描拦截面）、已合入的 ED-090 计划（发布链分层证据口径）。下文行号是起草时的行号；实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。产品代码路径均以 05-capabilities 工作树根目录为基准书写。本计划仅起草，不激活不实施；本项只规划正常合成元数据的离线业务状态核对，不是对检测机制的安全审查。

---

## 0. 重大决策清单（先列；未裁决不实施对应部分）

- D1 触发时机：现行扫描为管理台手动触发（面板扫描按钮 → `POST /scan`），建档不自动扫、发布不重扫。待裁决保持手动，还是在提交发布申请/发布前自动触发；裁决前只按现行手动触发规划用例，不预建自动触发点。
- D2 结论来源信任：现行有两条入结论路径——`POST /scan` 经技能注册表服务现场扫描（来源记 `community`）与 `PUT /scan` 录入已有结论（`source` 必填、扫描者取会话）。待裁决 `PUT` 的可信来源白名单（谁可录入、哪些 source 可信）；裁决前只验校验与留痕字段，不扩来源。
- D3 结论时效（已核实的现行缺口面）：现行更新技能的包 URI/摘要/版本时不清除既有扫描结论，发布门只看存量结论不比对包标识。待裁决：包标识变更是否自动清结论回未扫描、或要求重扫后结论才刷新；提案为变更即清结论。未裁决前只把现状记为已知边界（见第 6 节 FR-6），不实施失效逻辑。
- D4 caution 与审批的组合：扫描门放行 caution（仅 null 与 dangerous 被拒）；审批预设命中时 caution 仍须过审批（090 已证）。待裁决无预设租户里 caution 是否收紧为必审；本项不自定该产品口径，只按现行两门组合设计用例（D4 与 090 的预设配置记录衔接）。
- D5 结果展示深度与留痕保留：现行面板只显三态徽标，`scanFindings` 原样存库但面板不展示明细。待裁决明细是否向管理员展示、findings 与扫描元数据的保留期；提案为展示结论与来源/时间/扫描者，明细待裁决。
- D6 与人工审批的区分确认：自动扫描步（`auto_scan` 节点结论 passed/failed）与人工审批步（manual 步通过/驳回）是两件事——前者不可人工改判，后者不改变扫描结论。本项只按此分界核对（第 2 节），人工步规则本身归 090 审批链口径，不在此重定。

## 1. Goal

激活范围（优先于后文提案）：只核对现有业务状态。第 9 节路由测试仅增强已有 POST 成功例，使用独立合成 slug，断言读取、转发和记录各一次、先后顺序及响应与记录一致；不重复已有用例。面板离线挂载，按行核对三类徽标的独立变化，不点击或触发下载、发布、审核。其余仅复跑既有 ED-090 离线回归，不能证明真实自动审核、持久化或调用次序。D1–D6 不涉及本轮产品改动。

企业技能中心的自动审核业务状态可核：手动触发扫描、结论与来源留痕落库、发布门按结论拦截、面板三态展示与人工审批分界，以合成元数据与已有结论记录离线复现，不冒充真实扫描执行。

## 2. 根因与证据

对应总规划 G-04 能力交付面；`../wave0/05-review.md` 第 10 行把 093 定在企业技能中心自动审核（090–094 组）；`../wave0/05.md` 第 26 行的本地 guard 面（智能体侧创建/编辑/导入/安装前静态扫描与拦截）是同一结论的另一消费面，企业货架侧的结论记录、发布门与展示是本项对象。已合入 ED-090 提供了发布链底座（草稿、扫描结论记录、双门发布、门户可选映射）。逐项事实如下（05-capabilities 工作树，只读考证）：

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 触发入口有二、皆为管理台手动：`POST /api/admin/skills/[id]/scan` 先取既有记录再以其 slug 调注册表扫描并落结论；面板扫描按钮即此 POST。建档与发布均不自动触发扫描 | `enterprise/apps/admin-console/src/app/api/admin/skills/[id]/scan/route.ts` 的 `POST`；`enterprise/apps/admin-console/src/components/capabilities/SkillsPanel.tsx` 的扫描按钮（197 行一带） | scan route 60–92 |
| 现场扫描的转发面：`scanSkillViaRegistry` 只转发 slug 到技能注册表服务的扫描端点（内部令牌、来源 community），对返回结论做三值白名单校验后回传；注册表服务内取包与扫描合并为一个端点（取包失败或包不安全直接回错误、不给结论） | `enterprise/apps/admin-console/src/lib/skill-registry-scan.ts` 的 `scanSkillViaRegistry`；`enterprise/apps/skill-registry/skill_registry/app.py` 的 `/registry/scan` 处理器 | scanlib 全文；app 83–120 |
| 录入已有结论面：`PUT /scan` 校验结论须为三值之一、`source` 必填、非数组 findings 丢弃，扫描者取会话身份不取请求体；存储层 `recordSkillScan` 独立于通用编辑面落 `scanVerdict/scanSource/scannedAt/scannedBy/scanFindings` 并刷新更新时间 | scan route 的 `PUT`；`enterprise/apps/admin-console/src/lib/db-stores/postgresql/capability-packs-store.ts` 的 `recordSkillScan` | PUT 全文；store 253–279 |
| 发布门消费结论（090 已证部分）：`publishSkill` 在审批门之前先以 `assertScanAllowsPublish` 拒未扫描与 dangerous；自动步纯函数 `evaluateAutoScanStep` 以同门判定 passed/failed 并注明不可人工改判；门户可选映射只认 safe | `capability-packs-store.ts` 的 `publishSkill`（287 行）；`enterprise/packages/config/src/ecp-approval-workflow.ts` 的 `evaluateAutoScanStep`（100–112）与 `assertPublishApprovalGate`；`enterprise/apps/web-portal/src/app/api/me/skills/route.ts` | 见左列 |
| 结果展示三徽标分离：面板对每条技能并列展示扫描结论徽标（safe/caution/dangerous 或「从未扫描」）、启用状态徽标、架状态徽标，互不替代；扫描按钮对已发布与只读技能不设禁用（现行实现），发布与申请按钮才设此禁用 | `enterprise/apps/admin-console/src/components/capabilities/SkillsPanel.tsx` 的徽标与按钮段 | 141–199 |
| 时效缺口（现行行为）：`updateSkill` 更新版本、包 URI、包摘要时不触碰扫描结论字段——结论可与新包标识错位存续，发布门只看存量结论 | `capability-packs-store.ts` 的 `updateSkill` 补丁段 | 320–335 |
| 人工审批与自动结论分界：审批请求含自动步与人工步两类节点，状态由步骤派生；驳回在人工步失败时置请求 rejected。改判结论的路径不存在于审批动作中（审批只通过/驳回人工步，不写扫描结论） | `enterprise/packages/config/src/ecp-approval-workflow.ts` 的步定义与状态派生；`capability-packs-store.ts` 的 `recordSkillScan` 独立写面 | 见左列 |
| 既有测试可复用：扫描路由测试 7 例（PUT 三校验加 POST 注册表成功与失败不落结论）、配置包纯函数测试（自动步与扫描门、审批门）、090 三份路由测试（发布映射与纯函数层）；注册表服务真实取包扫描无离线直测面（依赖外部包源） | `enterprise/apps/admin-console/src/app/api/admin/skills/[id]/scan/__tests__/route.test.ts`；`enterprise/packages/config/src/__tests__/ecp-shelf-lifecycle.test.ts` 与 `ecp-approval-workflow.test.ts` | 见左列 |

## 3. In scope / Out of scope

### In scope（仅离线状态核对）

- 以合成元数据（结论字符串、来源标量、时间与扫描者字段、findings 数组形态）复现业务状态：触发（替身注册表结论回传 → 落库调用入参）、记录字段完整性、发布门拦截映射、面板三态展示口径、自动步与人工步分界。
- 层级沿用 090 已合入口径：层 R 路由映射（mock 注册表扫描函数与会话）、层 P 纯函数（扫描门与自动步判定）、层 B 存储执行（真实结论落库与时效失效）无接缝时记 `blocked`。
- 复用既有扫描路由测试与配置包测试为回归门，只补本计划列明的确切空白（第 6 节）。

### Out of scope

- 对检测机制本身的审查、规则研究、绕过方法研究与风险样本生成；测试夹具只使用结论标签等元数据，不含任何危险模式内容。
- 真实扫描执行、技能包下载/取回、技能发布与执行、连真实库、启注册表服务、联网安装。
- 扫描规则变更、自动触发点建设（D1）、结论时效逻辑建设（D3）、明细展示建设（D5）——均待裁决另行立项。
- 本地智能体侧 guard 的拦截语义变更（`agenticx/skills/guard.py` 只作企业结论来源的出身说明，不在本项改其判定）。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身结论冒充真实自动审核已执行。

## 4. 契约引用

总规划第 5 节冻结契约原样照抄字段，本项实现 C-01 的证据口径：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-093`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 须分段写明（触发记录层、发布门层、展示层、真实扫描段），真实扫描未取证时上限 `blocked`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名。本项默认不发生跨端联验；发生时技能与结论序列以脱敏别名登记，不写真实技能正文、findings 明细与凭据。
- C-03：环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 `blocked`。不得存凭据或原始业务数据。
- 既有口径沿用：结论三值 `safe/caution/dangerous` 与空（未扫描）、发布映射错误码以 090 已合入面为准（扫描拒绝 40000 段、审批未过 40901），不新增结论值。

## 5. 改动清单

仅改第 9 节测试，禁止生产变更。

### 5.0 证据分层（沿用 090 合入口径）

| 层 | 内容 | 替身允许范围 | 证据上限 |
| --- | --- | --- | --- |
| R 路由映射层 | 扫描触发的入参（slug 取自既有记录）、结论落库调用入参、PUT 校验与错误映射 | 可 mock 注册表扫描函数、存储记录函数与会话 | 只证明转发与映射；结论本身由替身给出，不断言扫描已真实执行 |
| P 纯函数层 | `assertScanAllowsPublish`、`evaluateAutoScanStep` 对结论三值与空的判定 | 无替身，真实函数 | 证明给定结论时的门语义；不证明结论来源 |
| B 存储执行层 | 结论四字段真实落库、时效清除、真实注册表取包扫描 | 只允许替换最底层数据访问，业务函数真实执行 | 无注入接缝纯离线不可行即整层 `blocked`；真实扫描执行另记 `blocked`（需服务与包源，本轮禁用） |

### 5.1 扫描触发与记录合成用例（扩展既有扫描路由测试）

- 位置：`enterprise/apps/admin-console/src/app/api/admin/skills/[id]/scan/__tests__/route.test.ts` 增强已有 POST 成功例（现行 POST 两例、PUT 五例）。
- 改之前：POST 用例只锁成功与失败两端，未锁「slug 取自既有记录而非请求体」「注册表回未知结论时的处理面」。
- 改之后：追加三断言——注册表替身被以既有记录的 slug（非请求体任何字段）调用一次；注册表失败时 `recordSkillScan` 零调用；既有记录不存在时回 404 且注册表零调用。结论值一律为替身回传的元数据字符串，样本技能正文不出现在测试文件中。

### 5.2 发布门与自动步纯函数回归（层 P，不改既有断言）

- 位置：配置包既有两测试文件（`ecp-shelf-lifecycle.test.ts`、`ecp-approval-workflow.test.ts`），只复跑不改。
- 改之后：扫描门四态（空、dangerous 拒；safe、caution 放行）与自动步 passed/failed 映射全绿为前提；若断言基线与现行实现不符，先记 `blocked` 分项不得顺手改测试迁就。

### 5.3 展示分界核对（面板徽标口径，代码锚定加可达组件测试）

- 位置：`enterprise/apps/admin-console/src/components/capabilities/SkillsPanel.tsx` 的三徽标段（141–199 行）只读核对；组件级测试仅当该面板在现有基建下可渲染时才新建（`SkillsPanel` 依赖能力目录钩子的会话面，实施时先试）。
- 改之前：三徽标并列、无组件级断言；结论徽标与架状态徽标的独立性靠人工读码。
- 改之后：若可渲染，追加合成列表数据断言（同行三徽标各自取值、结论为空显「从未扫描」文案键）；不可渲染时该子项记 `blocked` 并以代码锚点为上限证据，不为测试重构面板。

### 5.4 时效缺口定格（层 B，只记录不断言已修）

- 位置：`capability-packs-store.ts` 的 `updateSkill` 补丁段（320–335 行）只读核对。
- 改之后：实施记录写明现行行为（改包标识不清结论）与 D3 裁决的对应关系；该行为的修复（清结论）属生产变更，未裁决前不实施、不用层 R 替身绕过。

## 6. FR / NFR / AC

每条 AC 写明层级；真实扫描、真实落库与真实展示环境段恒为 `blocked`，不以替身回传结论冒充自动审核已执行。

- **FR-1 触发转发**：WHEN 管理员对已登记技能点扫描，THEN 路由以记录中的 slug 调注册表替身、成功后把结论与来源落库调用恰一次，失败时不落任何结论。
  - AC-1.1：`scan/__tests__/route.test.ts::test_post_scan_forwards_stored_slug_once`：断言替身调用入参仅为记录 slug、落库替身恰调用一次且结论字段与替身回传一致；既有「注册表失败不落结论」用例复跑全绿。
- **FR-2 结论入参校验**：WHEN 以 PUT 录入已有结论，THEN 仅三值结论且来源非空才落库，非数组 findings 被丢弃为空数组，扫描者取自会话不取请求体。
  - AC-2.1：`enterprise/apps/admin-console/src/app/api/admin/skills/[id]/scan/__tests__/route.test.ts` 既有 PUT 五例复跑全绿，不改变断言。
- **FR-3 发布门消费结论**：WHEN 结论为空或 dangerous，THEN 纯函数门拒绝发布、自动步记 failed；safe 与 caution 过扫描门（审批门另计，见 090 链）。
  - AC-3.1：`ecp-shelf-lifecycle.test.ts` 与 `ecp-approval-workflow.test.ts` 的扫描门与自动步用例复跑全绿（层 P）；路由层映射由 090 已合入 publish 测试覆盖，本项不重复立项。
- **FR-4 三态展示分界**：WHEN 面板列出技能，THEN 结论、启用状态、架状态三个徽标各自取值，互不替代；结论为空显「从未扫描」、已发布技能的扫描按钮 disabling 规则与现行一致。
  - AC-4.1：面板组件测试可达时以合成列表断言三徽标取值组合（至少含结论为空、dangerous、已发布三行夹具）；不可达时整条记 `blocked` 并以 141–199 行锚点为上限证据。
- **FR-5 自动与人工分界**：WHEN 审批请求流转，THEN 自动步只读结论给 passed/failed，人工步通过/驳回只改请求状态、不改结论字段；结论危险时发布门先于审批拒绝（纯函数序）。
  - AC-5.1：仅复跑 `ecp-approval-workflow.test.ts` 既有自动步与派生用例；实际审批与发布顺序未验。
- **FR-6 时效边界（现状定格）**：WHEN 技能包标识被更新，THEN 现行存储层不清除旧结论（待 D3 裁决）。
  - AC-6.1：层 B 子项：以代码锚点（`updateSkill` 补丁段无结论字段）定格现状并写入实施记录；执行层断言（改包后结论仍存续）须真实存储，记 `blocked`，裁决后另行立项修复测试。
- **NFR-1 元数据样本零执行**：测试夹具仅含结论、来源、时间形态的元数据字符串，不含技能正文、不被执行、不触发网络与数据库。
  - AC-NFR1.1：层 R/P 用例以替身调用清单断言收口（次数与入参子集、拒绝路径零调用），复跑在清除连接环境变量后进程内通过为准；逐文件复核新增测试的导入面无执行与下载面依赖。

## 7. 测试命令

实施时在 05-capabilities 工作树根目录执行；全部离线合成，不连库、不启注册表服务、不跑真实扫描：

```bash
cd enterprise
pnpm --filter @agenticx/config exec vitest run src/__tests__/ecp-shelf-lifecycle.test.ts src/__tests__/ecp-approval-workflow.test.ts
pnpm --filter @agenticx/app-admin-console exec vitest run "src/app/api/admin/skills/[id]/scan/__tests__/route.test.ts" "src/app/api/admin/skills/[id]/publish/__tests__/route.test.ts"
```

### 7.1 完成判定

- 判定命令：`test -s ".rdflow/local/enterprise-delivery/ED-093/$(git rev-parse HEAD)/result.json" && grep -q '"status": "passed"' ".rdflow/local/enterprise-delivery/ED-093/$(git rev-parse HEAD)/result.json" && cd enterprise && pnpm --filter @agenticx/config exec vitest run src/__tests__/ecp-shelf-lifecycle.test.ts src/__tests__/ecp-approval-workflow.test.ts`

说明：退出码为 0 只证明记录在位与纯函数层完好；整条 `passed` 还须层 R 合成用例全绿、D1/D3 裁决回填或明确记 `blocked`、独立验收人实际核对。真实扫描执行与真实落库在环境与授权就位前记 `blocked`，不得以替身结论冒充自动审核已执行。本轮仅起草计划，执行判定命令必然失败，属预期行为。

## 8. 回滚方式

本轮只动本计划文件，删除或回退本计划文件即回滚，无产品改动、无数据变更。实施阶段默认只有测试追加，回退即删除新增用例；若 D3 等裁决后另行批准了生产变更，其回退以该次改动清单为准，本计划不预授权任何生产回退以外的变更。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，均为 05-capabilities 工作树根目录下的路径（默认只触测试文件）：

```text
enterprise/apps/admin-console/src/app/api/admin/skills/[id]/scan/__tests__/route.test.ts
enterprise/apps/admin-console/src/components/capabilities/SkillsPanel.test.tsx
```

- 不得碰的文件或函数（只读复用）：扫描转发与记录面（`skill-registry-scan.ts`、`recordSkillScan`、`scan/route.ts` 本体）、发布门与审批流纯函数本体、注册表服务与本地 guard 全部代码（`agenticx/skills/guard.py` 判定规则本体）、090 已合入的建档/发布链语义、092 可见映射、`enterprise/packages/db-schema/` 与任何迁移、全部 `package.json` 依赖面，以及 07 树中除本计划外的任何文件与 `.rdflow` 台账（C-01 记录按总规划在实施取证时另行落盘，不属本节改码范围）。
- 重大变化待裁决：D1 触发时机自动化、D2 PUT 来源白名单、D3 结论时效失效、D4 caution 必审收紧、D5 findings 明细展示与保留、D6 自动步与人工步分界确认——逐项列于第 0 节；裁决前禁止新建自动触发点、改结论写入面或改展示口径。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 与 090 / 092 的依赖分界

- ED-090（已合入）：提供建档（draft 起点）、扫描结论记录面与发布双门；本项只消费结论字段与门控映射，不重定义发布语义。090 的层 B 未验部分（真实落库与消费）不因本项变绿。
- ED-092（已合入）：门户可选映射消费扫描结论（safe 且 on 才可选）；本项结论变化时 092 的三态映射用例需复跑回归，但映射规则本身归 092 口径，不在本项改动。
- 本地 guard（`agenticx/skills/guard.py` 的 `scan_skill/should_allow`）：是注册表服务取包后与智能体侧安装前共用的判定底座；本项只在流程层面引用其「被调用并回传结论」这一事实，不审查、不复述其检测规则，不生成触发性样本。

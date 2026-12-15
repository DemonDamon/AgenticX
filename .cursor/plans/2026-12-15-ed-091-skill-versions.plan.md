# ED-091 企业技能版本记录与回退

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 产品代码考证于 05-capabilities 工作树分支 `feat/ed-capabilities`、提交 `dde829bdb1583b416900b453e4215944d685d234`（2026-12-15，ED-090 三份路由测试已合入）；总规划为 07-integration 树 `.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`，已合入的 ED-090 计划在根目录 `.cursor/plans/2026-12-15-ed-090-skill-publishing.plan.md`。需求口径优先序为 `../wave0/05-review.md` 第 10 行（版本记录回退须从企业技能中心验证、CLI 与本地版本库只算复用线索）、`../wave0/05.md` 第 24 行 ED-091 条、总规划 W2 队列。下文行号是起草时的行号；实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。产品代码路径均以 05-capabilities 工作树根目录为基准书写。本计划仅起草，不激活不实施；真实回退、连库迁移与真实技能执行在本轮恒为 `blocked`。

---

## 0. 重大决策清单（先列；未裁决不实施对应部分）

- D1 版本记录模型与存储前置：企业租户技能现只有单行加版本字符串（见证据表），无版本记录表、无快照。待裁决采用哪种模型：(A) 每次建档/更新/发布在独立版本记录表追加不可变行（技能 id、版本字符串、包 URI 与摘要、扫描结论、架状态、创建时间），当前生效版本由技能行上的现行版本指针指向；(B) 只在技能行上保留版本字符串并另存包体快照（按 URI 加摘要寻址）；(C) 仅本地 `.changelog`/快照目录口径（`proposal` 为不采用：企业中心无法据此核验跨设备一致性）。选 A/B 均涉及新表或新存储面，须单独过迁移与保留策略审批后才可实施，本项不自定。
- D2 版本字符串语义：待裁决格式与递增规则——是否强制 semver、谁负责递增（建档、每次 PATCH、每次发布三选一或其组合）、同租户同技能重复版本字符串拒绝还是新行覆盖。现行实现三者皆不校验（创建与 PATCH 均自由透传），裁决前不把字符串可比大小当版本先后。
- D3 回退语义：待裁决回退是「指针切换」还是「内容回写」。提案为指针切换（历史版本行不可变，回退只改现行版本指针，与平台目录 `setEffectiveCatalogVersion` 的生效版本切换同构）；本地 `skill_manage rollback` 是把旧内容写回文件并另存回滚前快照的回写语义，不得平移到企业技能行。
- D4 回退门禁：待裁决回退是否重走发布双门（目标版本扫描结论须仍允许发布、审批预设命中时须重新申请并批准）。提案为至少重走扫描门（沿 `assertScanAllowsPublish`），审批是否重走按 D4 裁决与租户预设配置记录；未裁决前不宣称任何回退路径可直接上线。
- D5 并发与覆盖：待裁决并发递增/双回退的冲突语义——提案为乐观校验（提交带预期现行版本号，不符整单拒绝并回当前版本），与 ED-090 发布消费的两步非原子边界（其 D7）一并定口径，禁止静默后写覆盖先写。
- D6 与平台目录及安装副本的分界：平台目录版本（`platformCatalogItemVersions` 与生效版本指针、授予同步）是平台来源技能的既有机制，租户自建技能的版本记录不得复用其表与指针；经平台模板安装的租户副本（`installCopyOf`）回退不得反向改平台目录生效版本。待裁决副本技能是否允许租户侧独立回退（提案为不允许，副本跟随平台生效版本）。
- D7 快照粒度与保留：待裁决每版保存什么（仅登记元数据加包 URI/摘要，还是包体本身）、保留数量与过期清理（本地快照有剪枝逻辑可作线索）。提案为元数据加摘要必存、包体沿既有 bundle 通道不复制，保留策略与 D1 同批裁决。

## 1. Goal

企业技能中心的自建租户技能每次登记形成不可变版本记录、可按门禁回退到先前已发布的已扫描版本并留下审计序列，版本字符串只是记录的标签而非恢复能力本身。

## 2. 根因与证据

对应总规划 G-04 能力交付面与 `../wave0/05.md` 第 24 行场景（创建技能后 patch 改动再 rollback 到旧版、逐字比对并核对记录）；复核口径 `../wave0/05-review.md` 第 10 行要求从企业技能中心验证版本记录回退、本地版本库只算线索。上游依赖 ED-090 已合入：其建档（`origin=tenant`、`shelfStatus=draft`）、扫描结论记录、提交审批与双门发布链为本项提供生命周期底座，且 090 明确把版本策略留给本项（090 计划 D3）。逐项事实如下（05-capabilities 工作树，只读考证）：

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 企业租户技能只有版本字符串、无版本记录与回退：表 `enterprise_skills` 的 `version` 为 varchar(32) 缺省 `0.0.0`，列注释明示「固定版本分发；灰度与回滚等有真实需求再引入」；表上只有租户内 slug 唯一与状态索引，无版本行表 | `enterprise/packages/db-schema/src/schema/capability-packs.ts` 的 `enterpriseSkills` 表定义 | 22–63（version 列约 33 行） |
| 版本字符串现仅在建档与编辑时自由透传：创建路由与 PATCH 路由把 `version` 原样交存储层，无格式或递增校验；管理台表单仅展示与编辑该字符串；发布链（090）不读也不改版本字段 | `enterprise/apps/admin-console/src/app/api/admin/skills/route.ts`（31、44 行）；`.../skills/[id]/route.ts` 的 PATCH 版本段（28 行）；`enterprise/apps/admin-console/src/components/capabilities/SkillsPanel.tsx` 的版本展示与输入（40、51、129、248–252 行） | 见左列 |
| 企业侧无租户技能版本历史/回退入口：技能路由全集只有列表建档、单条编辑、scan、publish-request、publish 五个端点，无 versions/history/rollback 路由；存储层亦无版本记录读写函数 | `enterprise/apps/admin-console/src/app/api/admin/skills/` 路由全集；`capability-packs-store.ts` 的导出面 | 路由目录四文件 |
| 平台目录是另一条完整版本链（不得混同）：版本记录独立成行（创建、扫描结论、发布双门、置生效版本、废弃停用），`publishCatalogVersion` 同步授予租户，`setEffectiveCatalogVersion` 只允许已发布版本成为生效版本——这是平台来源技能的先例机制，不是租户自建技能的版本记录 | `enterprise/apps/admin-console/src/lib/db-stores/postgresql/platform-catalog-store.ts` 的 `createCatalogVersion`、`recordCatalogVersionScan`、`publishCatalogVersion`、`setEffectiveCatalogVersion`、`deprecateCatalogItem` | 386–500 |
| 本地版本库有三件套但均为本机文件语义：`.changelog` 仅追加文本条目（`append_changelog/read_changelog/changelog_entry_count`，无内容快照）；`skill_versions` 在技能目录下保存内容快照并可列举、读回（`save_snapshot/list_versions/get_version_content`）；守卫快照另有创建/列表/恢复与旧快照剪枝 | `agenticx/skills/versioning.py`；`agenticx/skills/skill_versions.py`；`agenticx/skills/snapshot.py` | versioning 全文 78 行；skill_versions 18–126；snapshot 70–294 |
| 本地回退链已接线但不是企业回退：`skill_manage` 动作含 `history/rollback`，patch 前先存快照，rollback 读目标版本内容写回文件并在回滚前再存快照、记 changelog；该链无租户、架状态、扫描门与审批语义 | `agenticx/cli/agent_tools.py` 的技能管理动作枚举（1866–1867 行）与 patch/rollback 处理段（11761–12012 行） | 见左列 |
| 既有测试覆盖：本地 changelog 纯函数测试、skill_manage 回滚冒烟测试、平台目录版本集成测试（`ecp-*` 组）存在；企业租户技能的版本历史/回退无任何测试（090 合入的三份路由测试只覆盖建档映射、发布映射与纯函数门，不覆盖版本转移） | `tests/test_smoke_hermes_agent_versioning.py`；`tests/test_skill_manage_rollback.py`；`tests/test_smoke_hermes_agent_skill_manage.py`；`enterprise/apps/admin-console/src/lib/__tests__/ecp-*.test.ts` | 见左列 |

## 3. In scope / Out of scope

### In scope（本轮仅起草计划；D1–D7 裁决后实施验证段）

- 按 090 已合入的分层证据口径规划本项验证面：层 P 纯函数（版本字符串校验与递增判定、回退目标资格判定、乐观校验冲突判定）与层 R 路由映射（版本历史查询、回退申请的入参/错误映射）离线可验；层 B 存储执行（建版本行、切换生效指针）须真实业务函数加底层数据替身，无接缝时记 `blocked`。
- 枚举并锁定与平台目录版本、本地版本库的写点边界（第 6 节 FR-5），企业租户版本写入只允许经本项新入口。
- 合成样本只用静态文本技能夹具（名称、版本号、扫描结论、架状态的记录形态），不执行样本、不连库。

### Out of scope

- 实际回退任何真实技能、执行被回退技能、连真实数据库执行迁移、部署或启动任何服务。
- 平台目录版本的语义改动、本地 `.changelog`/快照机制的企业化改造、本地 `skill_manage` 回滚语义变更。
- 灰度发布、按部门差异化版本、扇出同步策略（092 范围与授予语义另行裁决，本项不预埋）。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以本地回滚证明冒充企业回退、不以版本字符串变化冒充快照恢复。

## 4. 契约引用

总规划第 5 节冻结契约原样照抄字段，本项实现 C-01 的证据口径：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-091`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 须分段写明（纯函数层、路由层、存储执行层、真实回退段），存储与真实段未取证时上限 `blocked`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名。本项默认不发生跨端联验；若管理台侧与门户侧同环境联验，版本序列以技能脱敏别名加版本号引用登记，不写真实技能正文与凭据。
- C-03：环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 `blocked`。不得存凭据或原始业务数据。
- 既有错误码口径沿用 090 已合入面（不新增）：参数与状态错误 `40000` 段、目标版本不可回退按裁决映射、审批未过 `40901`（仅当 D4 裁决回退重走审批时适用），逐项以实施时绑定面为准。

## 5. 改动清单

本轮不改任何文件。以下为 D1–D7 裁决后实施时才允许动工的验证面；默认零生产改动，存储与路由改动须在裁决回填后另行批准并补行号锚点。

### 5.0 证据分层（沿用 090 合入口径，禁止替身自证）

| 层 | 内容 | 替身允许范围 | 证据上限 |
| --- | --- | --- | --- |
| P 纯函数层 | 版本转移判定：字符串格式与递增、回退目标资格（架状态与扫描结论）、乐观校验冲突 | 无替身，真实纯函数 | 证明给定记录形态时判定语义；不证明落库与切换 |
| R 路由映射层 | 版本历史查询、回退请求的鉴权透传、入参形状、业务异常到错误码映射 | 可 mock 业务函数与会话（090 三份测试同约定） | 只证明映射；不证明版本行真实产生或指针真切换 |
| B 业务执行层 | 建版本行、现行版本指针切换、并发冲突的真实拒绝 | 只允许替换最底层数据访问，业务函数真实执行 | 现行存储直调 `getIamDb()` 无注入接缝——无可行纯离线接缝即整层 `blocked`，直调模块可被 mock 不等于本层已验，引入接缝须另行批准 |

### 5.1 版本转移纯函数（新文件，层 P，裁决后实施）

- 位置：提案新建 `enterprise/packages/config/src/ecp-skill-version.ts`（与 090 的 `ecp-shelf-lifecycle.ts` 同包同风格，纯逻辑无 IO），最终落点依 D1 裁决回填。
- 改之前：版本字符串无任何判定函数，建档/PATCH 自由透传。
- 改之后导出三判定（签名随 D2 定版回填）：`validateSkillVersionString`（格式与长度）、`assertVersionMonotonic`（新字符串相对现行版本的递增判定，含重复拒绝）、`assertRollbackTargetEligible`（目标版本架状态与扫描结论资格，及乐观校验的预期现行版本比对）。纯函数只消费记录形态（字符串、状态枚举），不读写存储。

### 5.2 版本记录存储与路由（裁决后新增，层 B）

- 位置（提案，须 D1/D3 裁决后定死）：`enterprise/apps/admin-console/src/lib/db-stores/postgresql/skill-versions-store.ts` 与 mysql 镜像（形态参照平台目录版本存储，但表与指针归租户技能）；路由 `enterprise/apps/admin-console/src/app/api/admin/skills/[id]/versions/route.ts`（历史列表）与回退动作路由（路径随 D3 回填）。
- 改之前：技能路由全集无 versions 端点，`enterprise_skills.version` 单字符串即全部版本信息。
- 改之后：建档与每次发布在事务内追加版本行并更新现行版本指针；回退只切换指针指向既有已发布且扫描合格的历史行（D3/D4 裁决的门禁），历史行不可变；并发以预期现行版本乐观校验拒绝后写（D5）。迁移须单独批准，本项计划阶段不写迁移文件。

### 5.3 管理台历史与回退界面（裁决后追加）

- 位置：`enterprise/apps/admin-console/src/components/capabilities/SkillsPanel.tsx` 的技能行展开区（实施时以其版本展示段 129 行、版本输入段 248 行附近为锚回填）。
- 改之前：面板只展示与编辑版本字符串，无历史列表与回退入口。
- 改之后：展开区列版本记录（版本号、发布时间、扫描结论、架状态），回退按钮仅对裁决允许的目标行可用并弹确认（显示目标版本与当前版本）；平台来源或安装副本技能只读展示、无回退按钮（依 D6）。

## 6. FR / NFR / AC

每条 AC 写明层级；层 B 与真实段恒为 `blocked`，不以层 R/P 通过冒充执行已验。

- **FR-1 版本记录不可变追加（层 P 规划 + 层 B 执行）**：WHEN 管理员登记新版本（建档或更新），THEN 形成独立版本行且既有行不被改写，现行版本指针指向最新行。
  - AC-1.1：`enterprise/packages/config/src/__tests__/ecp-skill-version.test.ts::test_version_record_plan_is_append_only`：以纯函数规划断言「新版本输入 → 追加行形态加指针更新形态」且既有行形态逐字段不变；存储执行（层 B）无接缝时记 `blocked`，新表迁移未批前整条上限 `blocked`。
- **FR-2 版本字符串规则（层 P）**：WHEN 新版本字符串提交，THEN 按裁决格式校验且必须相对现行版本递增，重复与倒退均拒绝。
  - AC-2.1：`ecp-skill-version.test.ts::test_version_string_rules`：合法递增、重复、倒退、非法格式四类夹具逐项断言放行/拒绝与原因；现行自由透传行为不在本项改断言范围，规则生效点依 D2 回填。
- **FR-3 回退资格与指针切换（层 P 判定 + 层 R 映射）**：WHEN 管理员请求回退，THEN 仅已发布且扫描结论合格的历史版本可为目标，在线现行版本之外的草稿、危险结论与未扫描版本拒绝；切换成功历史行不变、当前指针变更。
  - AC-3.1：`ecp-skill-version.test.ts::test_rollback_target_eligibility`：草稿、已发布安全、已发布危险、未扫描四类目标逐项断言资格；层 R 由回退路由测试断言资格不足映射错误码、合格时业务替身被调用一次——两层均不证明指针真切换（层 B blocked）。
- **FR-4 并发冲突拒绝（层 P 乐观判定）**：WHEN 两次转移基于同一预期现行版本后到，THEN 后到者按冲突拒绝并回当前版本信息，不静默覆盖。
  - AC-4.1：`ecp-skill-version.test.ts::test_optimistic_current_version_conflict`：预期版本不符时判定拒绝且回当前版本形态；真实并发执行属层 B blocked。
- **FR-5 三条版本链分界（枚举收口，不以检索零命中证明）**：本项租户版本写入只经 5.2 新入口；平台目录版本（`platformCatalogItemVersions` 生效指针）与本地版本库（`.changelog`、`skill_versions` 快照）各行其是，互不代证。
  - AC-5.1：实施记录枚举写点归属：租户侧新增版本行写点（5.2 落点，裁决后回填行号）、平台目录既有写点（`platform-catalog-store.ts` 的版本创建/发布/置生效三函数）、本地写点（`skill_versions.save_snapshot`、`versioning.append_changelog`）逐项标触发面；本地回滚测试（`tests/test_skill_manage_rollback.py`）只作本地链回归，不作企业回退证据。
- **NFR-1 合成段零真实副作用（按实际调用断言）**：新增测试只用合成静态文本记录与内存替身，不写真实库、不执行样本、不连网络。
  - AC-NFR1.1：层 R 测试以替身调用记录断言收口（拒绝路径业务替身零调用、成功路径恰调用一次），在清除数据库连接环境变量后进程内复跑全绿；样本版本记录只以测试夹具存在，不以路径检索退出码为过。

## 7. 测试命令

实施时在 05-capabilities 工作树根目录执行；全部为离线合成测试，不触发真实建档、发布或回退：

```bash
pnpm --filter @agenticx/config exec vitest run src/__tests__/ecp-skill-version.test.ts
pnpm --filter @agenticx/app-admin-console exec vitest run "src/app/api/admin/skills/[id]/versions/__tests__/route.test.ts"
```

### 7.1 完成判定

- 判定命令：`test -s ".rdflow/local/enterprise-delivery/ED-091/$(git rev-parse HEAD)/result.json" && grep -q '"status": "passed"' ".rdflow/local/enterprise-delivery/ED-091/$(git rev-parse HEAD)/result.json" && cd enterprise && pnpm --filter @agenticx/config exec vitest run src/__tests__/ecp-skill-version.test.ts`

说明：退出码为 0 只证明记录在位与层 P 判定完好；整条 `passed` 还须层 R 映射全绿、D1–D7 回填、层 B 存储序在真实接缝下执行、独立验收人实际核对。迁移未批或层 B 无接缝时上限 `blocked`。本轮仅起草计划，执行判定命令必然失败，属预期行为。

## 8. 回滚方式

本轮只动本计划文件，删除或回退本计划文件即回滚，无产品改动、无数据变更。实施阶段回退为删除新增纯函数与测试文件、还原路由与界面追加段；已落版本行按迁移回滚预案处理（须在 D1 裁决时一并定死回滚脚本边界），平台目录与本地版本链不受影响。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，均为 05-capabilities 工作树根目录下的路径（`db-schema` 与迁移、存储与路由、界面三类均以 D1 裁决生效为条件，未批前只允许前两行纯函数与测试）：

```text
enterprise/packages/config/src/ecp-skill-version.ts
enterprise/packages/config/src/__tests__/ecp-skill-version.test.ts
enterprise/apps/admin-console/src/lib/db-stores/postgresql/skill-versions-store.ts
enterprise/apps/admin-console/src/lib/db-stores/mysql/skill-versions-store.ts
enterprise/packages/db-schema/src/schema/skill-versions.ts
enterprise/apps/admin-console/src/app/api/admin/skills/[id]/versions/route.ts
enterprise/apps/admin-console/src/app/api/admin/skills/[id]/versions/__tests__/route.test.ts
enterprise/apps/admin-console/src/components/capabilities/SkillsPanel.tsx
```

- 不得碰的文件或函数（只读复用）：平台目录版本链（`platform-catalog-store.ts` 的版本创建、发布、置生效与授予同步）、本地版本库三件（`versioning.py`、`skill_versions.py`、`snapshot.py`）与本地 `skill_manage` 回滚链路、ED-090 已合入的建档/扫描/审批/发布实现（其版本自由透传现状只作基线记录）、`enterprise-capability-packs` 既有表结构运行面、全部 `package.json` 依赖面，以及 07 树中除本计划外的任何文件与 `.rdflow` 台账（C-01 记录按总规划在实施取证时另行落盘，不属本节改码范围）。
- 重大变化待裁决：D1 版本记录模型与迁移、D2 版本格式与递增规则、D3 回退语义（指针或回写）、D4 回退门禁是否重走审批、D5 并发冲突语义、D6 平台副本回退边界、D7 快照内容与保留——逐项列于第 0 节；裁决前禁止先建表、先加路由或先改版本字符串校验。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 与 090 / 092 / 093 的依赖分界

- ED-090（已合入）：提供技能生命周期底座（建档草稿、扫描结论、提交审批、双门发布、消费）；090 明确把版本策略留给本项。本项不重验 090 已证的路由映射与纯函数门，只消费其架状态与扫描结论字段；090 的层 B 未验部分（存储执行）不因本项而自动变绿。
- ED-092（指定范围可见）：回退改变现行版本后谁能看见哪个版本归 092 与授予链裁决；本项只产出版本记录与指针切换的判定，不决定部门/用户可见口径，也不改授予同步（平台目录的同步先例只作参照）。
- ED-093（自动审核）：回退目标的扫描资格只消费既有 `scanVerdict` 三态；扫描规则本身、复审队列与结论更新规则归 093，本项不改扫描器判定。
- 顺序：本项在 090 合入后可独立规划；D1 存储裁决与迁移批准是所有后续实施的硬前置，092 的可见口径裁决不阻塞层 P 纯函数，但阻塞真实回退上架的完整验收。

## 决策记录（第三批 B）

- 决策记录（2026-12-15 第三批B用户确认）：D1 模型：A 独立版本记录表追加不可变行 + 技能行现行版本指针；迁移文件创建与本地合成应用验证纳入实施范围，生产应用待发版窗口。D3 回退语义：指针切换（只改现行版本指针，历史行不可变）。D2/D4/D5/D6/D7 待第三批B2裁决，现阶段按层P暂行口径（semver三段式、扫描门、乐观校验）推进存储/路由，审批重走等待D4。

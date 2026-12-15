# ED-094 企业技能中心外部技能甄选与加入

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 产品代码考证于 05-capabilities 工作树分支 `feat/ed-capabilities`、提交 `c9015b55ed47ccf13fc6fd54d3abadb3a6a6a3c4`（2026-12-15，ED-090/092/093 已合入）；总规划为 07-integration 树 `.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`。需求口径优先序为 `../wave0/05-review.md` 第 10 行（企业技能中心外部技能甄选与加入，090–094 组）、总规划 W2 队列（WT05 含 094）；`../wave0/05.md` 第 27 行 ED-094 条是内部建议而非清单原文，其 IM 回调与网关 OpenAPI 内容已由复核明确排除。下文行号是起草时的行号；实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。产品代码路径均以 05-capabilities 工作树根目录为基准书写。本计划仅起草，不激活不实施；不运行测试、不下载安装、不执行审核或发布任何技能。

---

## 0. 重大决策清单（先列；未裁决不实施对应部分）

- D1 甄选主体：现行授予路由由持 `provider:update` 域的管理台管理员以任意 `tenantId` 发起（平台侧授予面）。待裁决甄选主体是平台运营者代租户授予、租户管理员自助从目录挑选，还是两者皆可（权限分别定域）；裁决前只按现行平台侧入口规划验证，不预建租户自助面。`05.md` 内部建议不能单独作为主体依据。
- D2 加入语义：现行授予即物化——同事务链内创建/更新租户技能副本（`origin=platform`、`installCopyOf` 系）并把技能加入该租户全部现役能力包。待裁决是否保留「授予即全包加入」，还是改为先加入企业库为草稿、再由租户经 092 分配键显式分发；本项不自定分发默认。
- D3 副本扫描继承：区分新建和更新。静态未见复制目录版本结论不代表所有副本均为空；继承与重扫策略未决，不实施。
- D4 发布与授予的先后：现行授予要求目录项已发布（未发布整单拒绝）；目录项发布本身走版本扫描与审批双门（091 相邻的平台版本链）。待裁决授予前是否要求新鲜扫描（结论时间窗）——现行只查架状态、不查结论时效，提案为同时要求版本结论非 dangerous。
- D5 撤销策略默认：现行撤销接口默认 `retain_stop_updates`（保留副本停更新），可选 `strip_bootstrap`。待裁决 094 验收默认策略与副本处置（保留只读副本还是连带移除包成员），裁决前只验策略入参透传与缺省回落。
- D6 外部来源边界：现行可甄选对象仅限平台目录已发布项（目录项由管理台登记 `bundleUri`）；技能注册表服务的搜索面（按 slug 检索社区源）不在授予链内。待裁决注册表检索是否属于甄选入口的展示来源，提案为不纳入——目录登记即来源证明，检索面另案。

## 1. Goal

平台目录中已发布的外部技能经管理员授予加入目标租户企业库并进入既有能力包分发，租户副本的扫描与可选状态沿 090/092/093 既有口径生效，全流程以合成元数据离线分段可验，桌面本地安装不冒充企业加入。

## 2. 根因与证据

对应总规划 G-04 能力交付面；复核口径 `../wave0/05-review.md` 第 10 行（094 为企业技能中心外部技能甄选加入、IM 回调无关）。六段分界逐项核实如下（05-capabilities 工作树，只读考证）：

| 段 | 事实与锚点 | 起草时的行号 |
| --- | --- | --- |
| 目录展示 | 平台目录列表 `GET /api/admin/platform-catalog`（`provider:read` 域）调 `listCatalogItems` 平铺返回全部目录项；目录建档 `POST` 同路由（`provider:update`）登记 slug、版本、包 URI/摘要等字段 | `enterprise/apps/admin-console/src/app/api/admin/platform-catalog/route.ts` |
| 甄选 | 授予入口 `POST /api/admin/platform-catalog/[id]/grants`（`provider:update`）：只校验 `tenantId` 必填后调 `grantCatalogToTenant`；存储层先查目录项存在与已发布（未发布抛错），再写/复活授予行（`tenantDistributionGrants`，重复授予复用同行回 granted） | grants 路由全文；`enterprise/apps/admin-console/src/lib/db-stores/postgresql/platform-catalog-store.ts` 的 `grantCatalogToTenant`（565–632） |
| 加入企业库 | 授予同链物化租户副本：非专家包资源调 `upsertTenantSkillFromCatalog`（按租户加目录项查既有副本，无则建 `origin=platform` 行，字段取目录项的 slug/版本/包 URI/摘要，不复制扫描结论），再调 `syncCatalogSkillGrantToTenant` 把该技能加入租户全部现役且非平台目录来源的能力包成员表；专家包资源改走其同步面 | `platform-catalog-store.ts` 的 `upsertTenantSkillFromCatalog`（207–255）、`grantCatalogToTenant` 尾段；`enterprise/apps/admin-console/src/lib/db-stores/postgresql/expert-package-sync.ts` 的 `syncCatalogSkillGrantToTenant`（232–277） |
| 审核 | 目录版本链：版本建档 → 版本扫描记录 → 版本发布双门（扫描结论门加审批预设门，发布后置生效版本并同步至已授予租户） | `platform-catalog-store.ts` 的 `createCatalogVersion/recordCatalogVersionScan/publishCatalogVersion`（386–482）与 `setEffectiveCatalogVersion`（483–500）；版本扫描/发布路由在 `platform-catalog/[id]/versions/` 下 |
| 发布 | 目录项发布后才可授予（授予函数首查架状态）；租户副本的架状态在物化时由目录架状态派生（已发布→published，否则 draft，但授予前置已要求已发布，故正常授予路径下副本为 published） | `grantCatalogToTenant` 的已发布前置；`upsertTenantSkillFromCatalog` 的 `tenantShelf` 派生（213–214） |
| 用户分配 | 加入后的分发沿 092 既有面：副本进入现役能力包成员表后，按分配键（all/部门链/用户/组/邮箱）对成员可见；门户可选仍须租户侧扫描结论 safe（D3：副本初始无结论） | `syncCatalogSkillGrantToTenant`；ED-092 已合入的读取层与三态口径 |
| 撤销 | `DELETE` 授予路由：策略入参仅 `strip_bootstrap` 被识别，其余回落默认 `retain_stop_updates`，调 `revokeCatalogFromTenant` | grants 路由的 DELETE 段 |
| 桌面本地安装（非本项） | 本地技能安装与本地注册表发布写本机目录/本地文件，不产生企业技能行、授予行与包成员——与企业加入无代码路径相连（090 已枚举分界） | `agenticx/skills/registry.py`、`agenticx/cli/skills_commands.py` 的 `publish_skill` |
| 既有测试证明范围 | 目录路由测试 4 例以模块替身覆盖列表、建档、授予成功与默认撤销策略的路由面；授予物化与包同步只有 PG 集成测试（真实库依赖，本轮禁用）；桌面本地安装由本地测试覆盖，与企业链无交叉断言 | `enterprise/apps/admin-console/src/app/api/admin/platform-catalog/__tests__/route.test.ts`（21–73）；`enterprise/apps/admin-console/src/lib/__tests__/ecp-skill-grant-pack.pg.integration.test.ts` 与 `ecp-e5-closed-loop.pg.integration.test.ts` |

## 3. In scope / Out of scope

### In scope（仅激活现有目录路由离线验证）

- 按 090/092 已合入的分层口径验证六段中的可离线段：层 R（目录列表与授予/撤销路由的鉴权、入参、错误映射与策略透传）、层 P（已发布判定与副本状态派生的纯判定面，如可达）。
- 副本不继承扫描结论的现状定格（D3，代码锚点加层 B 阻塞记录），与 093 的租户侧重扫路径衔接说明。
- 桌面本地安装与企业加入的通道分界枚举（见第 6 节 FR-5）。

### Out of scope

- 真实授予、真实物化、真实扫描/发布/执行任何技能；连真实数据库、启服务、联网下载目录包体。
- 租户自助甄选入口建设（D1）、加入语义变更（D2）、副本结论继承逻辑（D3）、撤销策略变更（D5）——均待裁决另行立项。
- 技能注册表检索面（`/registry/search`）的消费面建设、社区源直连加入。
- 平台目录版本链本身的规则变更（发布、生效版本、废弃停用归平台目录既有口径，本项只消费其已发布状态）。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以桌面本地安装冒充企业加入、不以 PG 集成测试冒充本轮已验。

## 4. 契约引用

总规划第 5 节冻结契约原样照抄字段，本项实现 C-01 的证据口径：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-094`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 须分段写明（目录展示层、授予映射层、物化执行层、分配消费面），真实授予与真实库段未取证时上限 `blocked`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名。本项默认不发生跨端联验；发生时目录项与租户副本以脱敏别名登记，不写真实包 URI、凭据与技能正文。
- C-03：环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 `blocked`。不得存凭据或原始业务数据。
- 既有错误码沿用：授予目标不存在或未发布走现行存储错误映射（路由按消息分档：`catalog item not found` 为 40400、其余 40000），撤销无活跃授予为 40400；实施时以路由实际映射为准回填，不新增码值。

## 5. 改动清单

本轮仅允许第 9 节路由测试。以合成元数据验证现有列表、授予及撤销接口的响应和调用参数，含 `active grant not found` 映射。平台授予不等于租户主动甄选，不能由替身推断真实入库、分配、可用或审核结果。

### 5.0 证据分层（沿用 090 合入口径）

| 层 | 内容 | 替身允许范围 | 证据上限 |
| --- | --- | --- | --- |
| R 路由映射层 | 目录列表、授予与撤销路由的鉴权域、入参必填与策略透传、业务异常映射 | 可 mock 目录存储函数与会话（既有目录测试同约定） | 只证明映射；不证明物化与同步已执行 |
| P 纯函数层 | 已发布判定（`isShelfPublished`）、副本状态派生（现为存储层内部函数，未导出则不可达） | 无替身，真实纯函数（可达时） | 证明判定语义；不证明授予事务 |
| B 存储执行层 | 授予行写入、副本物化、能力包成员同步、撤销处置 | 只允许替换最底层数据访问，业务函数真实执行 | 存储直调 `getIamDb()` 无注入接缝纯离线不可行即整层 `blocked`；既有 PG 集成测试需真实库，本轮禁用 |

### 5.1 授予路由映射补强（扩展既有测试文件，层 R）

- 位置：`enterprise/apps/admin-console/src/app/api/admin/platform-catalog/__tests__/route.test.ts`（现行 4 例：列表、建档、授予成功、默认撤销策略）。
- 改之后追加断言：授予缺 `tenantId` 时 40000 且业务替身零调用；目录项不存在映射 40400；未发布拒绝映射 40000（以替身抛存储层现行错误消息驱动路由分档，只证映射）；撤销带 `strip_bootstrap` 时策略逐字透传、带未知策略时回落默认 `retain_stop_updates`；无 `provider:update` 域时授予与撤销业务零调用。

### 5.2 目录展示与发布前置回归（既有面复跑）

- 位置：同上测试文件的列表例与配置包纯函数测试（`isShelfPublished` 语义面）。
- 改之后：列表路由的鉴权域透传与items 透传断言不变；已发布判定纯函数复跑全绿为前提，基线失败记 `blocked` 分项不得顺手改断言。

### 5.3 副本扫描不继承的现状定格（层 B，代码锚点）

- 位置：`platform-catalog-store.ts` 的 `upsertTenantSkillFromCatalog`（207–255 行）只读核对。
- 改之后：实施记录写明物化字段清单不含 `scanVerdict`（新建为无、更新不触碰），与 D3 裁决对应；执行层断言（授予后副本结论为空）须真实存储，记 `blocked`，不以路由替身返回值冒充。

## 6. FR / NFR / AC

每条 AC 写明层级；真实授予、物化与同步执行恒为 `blocked`，不以路由映射冒充加入已验。

- **FR-1 目录展示**：WHEN 管理员以读域查询目录，THEN 返回目录项平铺列表，透传不改写；无读域拒绝。
  - AC-1.1：`platform-catalog/__tests__/route.test.ts::test_lists_catalog_items` 既有用例复跑全绿，加无域零调用断言（层 R）。
- **FR-2 授予前置与映射**：WHEN 授予目标目录项不存在或未发布，THEN 路由分别映射 40400 与 40000 且不产生授予结果；已发布时授予调用恰一次、入参为目标租户与目录项。
  - AC-2.1：`platform-catalog/__tests__/route.test.ts::test_grant_preconditions_map_to_codes`：替身以现行存储错误消息驱动两路映射并断言调用清单（层 R 只证映射，前置判定本身属层 B blocked）。
- **FR-3 撤销策略透传**：WHEN 撤销带策略入参，THEN 仅识别值透传、未知值回落默认保留策略，缺租户标识拒绝。
  - AC-3.1：`platform-catalog/__tests__/route.test.ts::test_revoke_policy_passthrough_and_default`：`strip_bootstrap` 逐字断言、未知策略断言回落 `retain_stop_updates`、缺租户断言零调用（层 R）。
- **FR-4 副本扫描结论（待验）**：只有进入门户列表、有效启用且结论为空的技能才按 ED-092 映射为 `unscanned`；未分配或停用可能不展示，个人已关闭则为 `inactive`。实际副本状态及结论来源仍为 `blocked`。
  - AC-4.1：代码锚点（`upsertTenantSkillFromCatalog` 字段清单无结论字段）加 092 既有 unset 映射回归共同定格；授予后副本真实字段属层 B，记 `blocked`，D3 裁决前不实施继承。
- **FR-5 通道分界枚举**：企业加入只经目录授予链；桌面本地安装与本地注册表发布不产生企业行、授予行与包成员。
  - AC-5.1：实施记录按写点枚举收口：平台目录侧授予物化写点（`grantCatalogToTenant` 链内三处：授予行、租户技能副本、包成员同步）与本地侧写点（`registry.py` 本地文件、本地技能目录安装）逐项标归属；以代码归属为证据，不设检索零命中门，不以本地安装测试冒充企业加入。
- **NFR-1 合成段零真实副作用**：新增断言只用合成租户/目录别名与内存替身，拒绝路径以替身零调用收口。
  - AC-NFR1.1：层 R 用例逐例断言替身调用清单（次数与入参子集），复跑在清除连接环境变量后进程内通过为准；逐文件复核导入面无下载、执行与发布面依赖。

## 7. 测试命令

实施时在 05-capabilities 工作树根目录执行；全部离线合成，不连库、不启服务、不跑真实授予：

```bash
cd enterprise
pnpm --filter @agenticx/app-admin-console exec vitest run "src/app/api/admin/platform-catalog/__tests__/route.test.ts"
pnpm --filter @agenticx/config exec vitest run src/__tests__/ecp-shelf-lifecycle.test.ts
```

### 7.1 完成判定

- 判定命令：`test -s ".rdflow/local/enterprise-delivery/ED-094/$(git rev-parse HEAD)/result.json" && grep -q '"status": "passed"' ".rdflow/local/enterprise-delivery/ED-094/$(git rev-parse HEAD)/result.json" && cd enterprise && pnpm --filter @agenticx/app-admin-console exec vitest run "src/app/api/admin/platform-catalog/__tests__/route.test.ts"`

说明：判定命令中结果路径以仓库实际 `.rdflow` 目录为准（起草时无本地台账样本，实施回填时校准）。退出码为 0 只证明记录在位与层 R 映射完好；整条 `passed` 还须层 B 存储序在真实接缝下执行、D1–D6 回填、独立验收人实际核对。本轮仅起草计划，执行判定命令必然失败，属预期行为。

## 8. 回滚方式

本轮只动本计划文件，删除或回退本计划文件即回滚，无产品改动、无数据变更。实施阶段默认只有测试追加，回退即删除新增用例；若裁决后另行批准了生产变更，其回退以该次改动清单为准，本计划不预授权任何生产变更。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，均为 05-capabilities 工作树根目录下的路径（默认只触测试文件）：

```text
enterprise/apps/admin-console/src/app/api/admin/platform-catalog/__tests__/route.test.ts
```

- 不得碰的文件或函数（只读复用）：平台目录存储与版本链（`platform-catalog-store.ts`、`expert-package-sync.ts` 的物化与同步面）、目录与授予路由本体、090 发布链与审批实现、092 分配键与读取层、093 扫描触发与记录面、桌面本地安装与本地注册表全部代码（`agenticx/skills/registry.py`、`agenticx/cli/skills_commands.py`）、`enterprise/packages/db-schema/` 与任何迁移、全部 `package.json` 依赖面，以及 07 树中除本计划外的任何文件与 `.rdflow` 台账（C-01 记录按总规划在实施取证时另行落盘，不属本节改码范围）。
- 重大变化待裁决：D1 甄选主体、D2 加入语义、D3 副本扫描继承、D4 授予前新鲜度、D5 撤销默认策略、D6 外部来源边界——逐项列于第 0 节；裁决前禁止新建租户自助入口、改授予物化链或改撤销处置。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 与 090 / 092 / 093 的依赖分界

- ED-090（已合入）：目录版本发布复用同一双门模式（扫描结论加审批预设）但作用于平台目录版本行，与租户技能发布是两条链；本项只消费「目录已发布」这一前置事实，不重验目录发布事务。
- ED-092（已合入）：加入后的分发沿其分配键与三态口径（`all`、部门链、用户、组、邮箱；safe 且 on 才可选）；`syncCatalogSkillGrantToTenant` 把副本加入现役包的动作是 092 视图的上游输入，本项不改其分配语义。
- ED-093（已合入）：租户副本的可用性须经其扫描记录面补齐结论（D3 未裁决前副本为 unscanned）；本项不改扫描触发与判定，副本重扫走既有管理台扫描面。
- 顺序：本项在 090/092/093 合入后可独立规划验证段；D1 主体裁决与 D2 加入语义裁决是生产行为变更的硬前置，层 R/P 合成段不受其阻塞。

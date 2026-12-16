# ED-091 后续：技能发布接线版本记录与回退入口

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`、提交 `a0343778ba4493cd0413ef1e821b45ccf45f919c`（2026-12-16）；实施树 `05-capabilities` 分支 `feat/ed-capabilities`，起草前已在该树执行 `git merge --ff-only integration/enterprise-delivery` 快进到同一提交 `a0343778b`。ED-091 第一张计划为 07-integration 树 `.cursor/plans/2026-12-15-ed-091-skill-versions.plan.md`（含文末第三批 B 决策记录，无单独 conclusion 文件）。下文行号是起草时行号；实施时目标行移动的，以锚点代码为准，不按旧行号整段替换。本计划仅起草，不激活不实施；实施只发生在 05-capabilities 树，路径均相对该树根目录。

---

## 1. Goal

管理员在企业技能中心正常发布一次自建技能后，系统自动多出一条不可变的已发布版本记录并把现行版本指针指向它（含发布时刻的扫描结论快照）；重复发布同一版本内容幂等不重复建行，同一版本字符串内容变更时明确拒绝；管理员在技能编辑弹层能看到版本历史并一键回退到合格历史版本。清单原文「技能版本治理：版本记录与回退」（必须完成，sheet seq 91）当前仍为黄色；本条补上唯一缺口——版本存储已集成但从未接进发布链。本条离线合成证据通过只更新 `offline_pin`，`sheet` 保持 `yellow`，真实库发布回退往返保持 `live_roundtrip=blocked`（见第 4 节）。

## 2. 根因与证据

对应总规划 G-04 能力交付面。复核口径 `../wave0/05-review.md` 第 10 行：「090–094：从企业技能中心验证自建提交发布、版本记录回退……CLI 和本地版本库只算复用线索」。`../wave0/05.md` 第 24 行 ED-091 条是本地 `.changelog`/`skill_manage rollback` 线索，复核后以企业技能中心为准。

ED-091 第一张计划已裁决并集成（05-capabilities HEAD `a0343778b` 逐项核实存在，不重做）：D1 模型 A 独立版本记录表加 `enterprise_skills.current_version_id` 指针、D3 回退为指针切换；迁移 PG `0086_skill_versions.sql` / MySQL `0060_skill_versions.sql`；双库存储 `listSkillVersions` / `appendSkillVersion`（扫描门复用、平台与安装副本阻断）/ `rollbackSkillVersion`（指针 CAS）；层 P 纯函数 `@agenticx/config` 的 `ecp-skill-version.ts`；历史与回退路由已挂。唯一缺口是写点：`appendSkillVersion` 在生产代码零调用（只有测试调用），没有任何路由接它；发布链完全不读写版本表；管理台无历史与回退入口。逐项事实：

```mermaid
flowchart LR
  panel["SkillsPanel 发布按钮"] --> route["POST /api/admin/skills/:id/publish"]
  route --> funnel["capability-packs-store.publishSkill（PG/MySQL 双份）"]
  funnel -->|"现有：扫描门 + 审批断言"| shelf["更新 shelfStatus=published"]
  shelf --> consume["consumeApprovalRequest"]
  funnel -.-|"本条新增：发布时记版本"| versions["skill-versions-store.recordSkillVersionOnPublish"]
  versions --> table["enterprise_skill_versions 不可变行"]
  versions --> pointer["enterprise_skills.current_version_id"]
  panel2["编辑弹层版本历史区（本条新增）"] -->|"GET versions / POST rollback"| routes["已有版本路由（不改）"]
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 版本表齐全无需新迁移：`enterprise_skill_versions` 存 version、bundleUri、bundleDigest（varchar 128）、扫描结论全字段（verdict/source/scannedAt/scannedBy/findings)、shelfStatus 快照；`(skill_id, version)` 唯一索引；技能行 `current_version_id` 可空指针，注释明言 null 表示存量技能尚未登记版本行 | `enterprise/packages/db-schema/src/schema/skill-versions.ts` 的 `enterpriseSkillVersions`；`.../schema/capability-packs.ts` 的 `enterpriseSkills.currentVersionId`；迁移 `drizzle/0086_skill_versions.sql`、`drizzle-mysql/0060_skill_versions.sql` | schema 15–50；capability-packs 57–60；迁移全文 21 行 |
| `appendSkillVersion` 已实现但零生产调用：全仓检索只有其自身定义、dispatcher 转发与 `skill-versions-store.test.ts` 测试调用；其注释自述「本函数尚未接线到建档/发布既有流程，接线待 D2/D5 裁决」。指针更新是无条件更新（只按 tenant+id），无 CAS；插入与指针更新是两次顺序 await，无事务 | `enterprise/apps/admin-console/src/lib/db-stores/postgresql/skill-versions-store.ts` 的 `appendSkillVersion`（MySQL 镜像同构）；dispatcher `src/lib/skill-versions-store.ts` | PG 154–203；dispatcher 20–21 |
| 回退已 gated 且带指针 CAS：目标须已发布且扫描门允许、乐观校验、更新条件含 `currentVersionId` 相等或 IS NULL 的 CAS、`returning`/affectedRows 为 0 时抛 `SkillVersionConflictError`；平台来源与安装副本在入口阻断 | 同上文件 `rollbackSkillVersion`；双库共用逻辑 `src/lib/db-stores/skill-versions-logic.ts` 的 `assertTenantOwnedSkillForVersions` | PG 215–277（CAS 240–266）；logic 90–95 |
| 层 P 判定已备且被 append 消费：`planSkillVersionAppend` 拒绝已存在版本字符串（precedence 相等即重复）与相对最后记录的回退/递增违规；`validateSkillVersionString` 只接受三段 semver（可选 v 前缀与 prerelease/build）且 ≤32 字符；回退资格 `assertRollbackTargetEligible` 要求目标 shelfStatus=published 并复用 `assertScanAllowsPublish` | `enterprise/packages/config/src/ecp-skill-version.ts` 的 `planSkillVersionAppend`、`validateSkillVersionString`、`assertRollbackTargetEligible`、`compareSkillVersionStrings` | 170–300 |
| 发布漏斗唯一且双份：管理台「发布」按钮调 `POST /api/admin/skills/{id}/publish`，路由只调 dispatcher 的 `publishSkill(id)`；dispatcher 按 dialect 分发到 PG/MySQL 两份几乎同构的 `publishSkill`——没有第三个写点。桌面端无企业技能发布路径（`desktop/src` 检索 `admin/skills` 零命中）；CLI `publish_skill` 是本地注册表链，不写企业 DB（`agenticx/` 检索 `enterpriseSkills` 零命中） | `enterprise/apps/admin-console/src/app/api/admin/skills/[id]/publish/route.ts`；`src/lib/capability-packs-store.ts`；双库 `db-stores/{postgresql,mysql}/capability-packs-store.ts` 的 `publishSkill` | route 12；dispatcher 25–26；双库各 281–306 |
| 现行 `publishSkill` 顺序：读技能行 → 平台来源阻断 → `assertScanAllowsPublish` 扫描门 → `assertShelfPublishApproval` 审批断言（只查不消费）→ 更新 `shelfStatus=published` → `consumeApprovalRequest` 消费审批 → 回读返回。版本字段（version/bundleUri/bundleDigest/扫描字段）在整个发布链中只读不写；它没有任何 `deps` 注入面，内部直调 `getIamDb()` | 双库 `capability-packs-store.ts` 的 `publishSkill`、`getSkill`、`rowToSkill` | 281–306；getSkill 210–218；rowToSkill 170–197 |
| 平台目录发布是同仓既有先例：`publishCatalogVersion` 同为顺序多次 await（更新版本行 shelf、更新目录行生效版本、同步授予、最后消费审批），不使用事务；admin-console 的 lib 存储层全仓 `db.transaction` 零命中（事务只在 iam-core repos 与 web-portal sql-store 出现） | `enterprise/apps/admin-console/src/lib/db-stores/postgresql/platform-catalog-store.ts` 的 `publishCatalogVersion` | 438–481 |
| 版本历史与回退路由已存在且不需改：`GET .../versions`（provider:read，只读）与 `POST .../versions/rollback`（provider:update，入参 targetVersion + 可选 expectedCurrentVersion，冲突映射 40900、资格不足 40000、平台副本 40300） | `enterprise/apps/admin-console/src/app/api/admin/skills/[id]/versions/route.ts`；同目录 `rollback/route.ts` | versions 7–21；rollback 15–68 |
| 管理台无版本入口：技能行只显示版本号文本与徽章，发布/扫描/编辑/启停/删除按钮排在一行；编辑 Dialog 有版本、Bundle 地址、Bundle 摘要输入框，无历史列表、无回退按钮、无现行版本标记。删除用原生 `confirm()`（本条不沿用此式，见 5.3） | `enterprise/apps/admin-console/src/components/capabilities/SkillsPanel.tsx`；前端类型 `use-capability-catalog.ts` 的 `SkillRecord`（无 currentVersionId 字段）；后端 `SkillRecord` 与 `rowToSkill` 同样不输出 currentVersionId | SkillsPanel 128–129、176–191、230–305；前端类型 34–52 |
| 既有离线接缝可复用：`skill-versions-store.test.ts` 用注入 `deps.db` 的内存假 DB 驱动双库真实存储函数（假 DB 解释 drizzle 条件、二者 `.returning()` 与 thenable affectedRows 均支持）；而 `publishSkill` 无 deps 面，测试须走路线二：`vi.mock("@agenticx/iam-core")` 替换 `getIamDb` 返回假 DB（`capability-packs-store.test.ts` 已有此 mock 先例），并 mock 同目录 `ecp-approval-store` 的断言/消费函数 | `enterprise/apps/admin-console/src/lib/__tests__/skill-versions-store.test.ts` 的 `makeFakeDb`；`capability-packs-store.test.ts` 头部 mock | 前者 75–183；后者 3–7 |
| 建档与 PATCH 自由透传：`createSkill` 缺省 version `0.0.0`、shelfStatus=draft；`updateSkill` 对 version/bundleUri/bundleDigest 无格式校验、无架状态检查，已发布技能也可被 PATCH 改版本字段（与现行指针漂移的既存行为，本条不改） | 双库 `capability-packs-store.ts` 的 `createSkill`、`updateSkill` | 220–247、308–337 |

结论：接线点唯一——双库 `publishSkill` 内、审批断言之后、架更新与审批消费之前，调用版本存储新入口记一条已发布快照。本条不新建表、不新建路由、不改 PATCH/建档语义。

## 3. In scope / Out of scope

### In scope

- 双库 `skill-versions-store.ts` 新增 `recordSkillVersionOnPublish(skillId, deps)`（发布时刻版本登记：同版同内容幂等跳过并修复指针、同版异内容拒绝、新版本追加已发布快照并 CAS 推进指针），并把既有 `appendSkillVersion` 的指针更新改为 CAS（与 `rollbackSkillVersion` 同构），双库镜像。
- 双库 `capability-packs-store.ts` 的 `publishSkill` 在既有顺序中插入上述登记调用（审批消费仍在最后）；`SkillRecord` 与 `rowToSkill` 增加 `currentVersionId` 输出（双库各一处），供发布响应与管理台标现行版本。
- 管理台 `SkillsPanel` 编辑 Dialog 内新增只读版本历史区与回退动作（复用已有 versions/rollback 路由），含中英文案键与前端类型补字段。
- 离线合成测试：双库发布接线层 B 测试（新文件）加管理台面板交互测试扩展；既有 versions 存储测试、publish 路由测试保持全绿。

### Out of scope

- 新迁移、新表、新路由、新错误码、新配置键。schema 字段已齐（见第 2 节第一行）；实施中若发现缺字段，停工回报并把迁移列为待裁决，不得自建。
- 建档（createSkill）或 PATCH（updateSkill）时写版本行；改变二者对 version/bundle 字段的自由透传语义；处理「已发布技能被 PATCH 改内容造成指针漂移」的存量形状（只在第 8 节记录边界）。
- 真实 DB 迁移执行、真实发布/回退、启动服务连库验证——恒为 `live_roundtrip=blocked`。
- 平台目录版本链（`platform-catalog-store.ts`）、本地版本库三件套、CLI 本地发布链的任何改动。
- 回退重走审批（第一张计划 D4 未裁决项）：回退只复用既有扫描门，`rollback/route.ts` 不加审批消费。
- 桌面端与门户端的技能版本 UI；`Publish` 路由的错误映射改动（新错误走既有通用 400 分支，见 5.1）。

## 4. 契约引用

只实现 C-01 记账口径，C-02/C-03 不在本条（无跨端联验与目标环境样本）。

C-01 原样：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-091`，`plan` 为 `2026-12-16-ed-091-publish-wiring`，`command` 为 7.1 节判定命令原文。
- 本条 `status` 保持 `blocked`（真实库往返未取证）。`reason` 固定三段分号连接：`offline_pin=passed|failed|blocked`；`live_roundtrip=blocked`；`sheet=yellow`。后两段在本条永远如此。完成判定退出码 0 只允许第一段写 `offline_pin=passed`，不得把 `status` 写成 `passed`、不得把清单项写成已划掉。
- 划掉清单行的条件（本条之外）：在真实 admin-console 环境发布一次自建技能 → 历史列表出现该版本行且指针行一致 → 对历史版本执行回退 → 技能行版本与 Bundle 字段等于目标版本行、历史行不变，并把该往返证据写入记录后独立复跑通过。是否接受「离线层 B 合成证据」作为划线依据由交付口径裁决，本条默认不接受（与 ED-038 先例一致）。

本条沿用的既有字符串，不新造错误码：

- 发布路由既有映射：`ShelfPublishError` → 40000/400、`ApprovalRequiredError` → 40901/409、平台只读 → 40300/403、`skill not found` → 40400/404，其余错误 → 40000/400 且 `message` 原样透出（`publish/route.ts` 通用分支）。本条新抛的 `SkillVersionError` / `SkillVersionConflictError` / `SkillVersionPlatformCopyBlockedError` 一律走通用 400 分支，不加路由映射、不改路由文件。
- 幂等与拒绝文案（新抛错误，均为 Error.message，无状态码新增）：
  - 同版异内容：`skill version {version} already recorded with different bundle content; bump the version before republishing`
  - 安装副本被发布接线阻断：沿用既有 `SkillVersionPlatformCopyBlockedError` 默认文案（`blocked: platform/install-copy skills cannot roll back tenant skill versions (unsupported)`，logic 文件原文；发布场景下文案仍指版本的写边界，实施时不得改此常量以免破坏既有回退测试断言）
- 版本同一判定：`compareSkillVersionStrings(a, b) === 0`（precedence 相等，v 前缀与 build 元数据一视同仁）；比较抛错时回退到字符串相等（与 `ecp-skill-version.ts` 内部 `versionsEqual` 同口径）。
- 内容同一判定：Bundle 地址与摘要各自归一化 `(value ?? "").trim()` 后全等才算同内容（空字符串与 null 等价，兼容建档缺省空串与存储层 null 两种形态）。

## 5. 改动清单

实施发生在 05-capabilities 树。双库文件是既有「PG/MySQL 各一份同构实现」形态，本条所有后端改动双份落齐，任何一库缺失即不合格；dispatcher 转发文件 `src/lib/skill-versions-store.ts` 与 `src/lib/capability-packs-store.ts` 不改（`publishSkill` 签名不变，新函数由同目录 sibling 存储直接 import，见 5.2）。

### 5.1 `capability-packs-store.ts` 双份：`publishSkill` 插入登记调用，`SkillRecord` 输出指针

- 位置：`enterprise/apps/admin-console/src/lib/db-stores/postgresql/capability-packs-store.ts` 与 `.../mysql/capability-packs-store.ts` 的 `publishSkill`（当前 281–306 行）、`SkillRecord` 接口（40–66 行）、`rowToSkill`（170–197 行）。文件头 import 区增加同目录版本存储的登记函数导入（既有跨 sibling 导入先例：`platform-catalog-store`、`ecp-approval-store`）。
- 改之前：审批断言后直接更新 `shelfStatus=published`，再消费审批；响应记录不含 `currentVersionId`。
- 改之后（两库逐字同构，仅 import 的 store 模块不同库）：

```ts
export interface SkillRecord {
  // ...既有字段不变...
  currentVersionId: string | null;
}

function rowToSkill(row: typeof enterpriseSkills.$inferSelect): SkillRecord {
  return {
    // ...既有字段不变...
    currentVersionId: row.currentVersionId ?? null,
  };
}

export async function publishSkill(id: string): Promise<SkillRecord> {
  const existing = await getSkill(id);
  if (!existing) throw new Error("skill not found");
  if (isPlatformOriginSkill(existing.origin)) {
    throw new PlatformSkillMetadataReadonlyError();
  }
  assertScanAllowsPublish(existing.scanVerdict as "safe" | "caution" | "dangerous" | null);
  const tenantId = requiredTenantId();
  const approval = await assertShelfPublishApproval({
    tenantId,
    resourceType: "enterprise_skill",
    resourceId: id,
  });
  const db = getIamDb();
  // ED-091 接线：登记已发布版本行并推进现行指针（同版同内容幂等）。
  // 抛错时审批不消费、架状态不变，可用修正后的版本字符串直接重试发布。
  await recordSkillVersionOnPublish(id, { db, tenantId, now: new Date() });
  await db
    .update(enterpriseSkills)
    .set({ shelfStatus: "published", updatedAt: new Date() })
    .where(and(eq(enterpriseSkills.tenantId, tenantId), eq(enterpriseSkills.id, id)));
  if (approval) {
    await consumeApprovalRequest(approval.id);
  }
  const updated = await getSkill(id);
  if (!updated) throw new Error("skill not found");
  return updated;
}
```

说明：`recordSkillVersionOnPublish` 从同库 sibling 导入——PG 份从 `./skill-versions-store`、MySQL 份从 `./skill-versions-store`（相对各文件所在目录解析为本库实现）。`existing` 的扫描结论在此已过扫描门，登记函数内部重新读行取快照（5.2），两读之间无写入点。

### 5.2 `skill-versions-store.ts` 双份：新增发布登记入口，`appendSkillVersion` 指针改 CAS

- 位置：`enterprise/apps/admin-console/src/lib/db-stores/postgresql/skill-versions-store.ts` 与 `.../mysql/skill-versions-store.ts`；`appendSkillVersion`（PG 154–203 行、MySQL 152–201 行附近）与文件末尾。既有 `loadSkillRow`、`loadVersionRecords`、`rowToRecord`、`SkillVersionsDeps` 原样复用。
- 改之前：只有列表/追加/回退三函数；`appendSkillVersion` 指针更新无条件按 tenant+id 更新，且注释自述未接线。
- 改之后新增（两库同构，伪代码中 `SKILL` 为 `loadSkillRow` 结果、`records` 为 `loadVersionRecords(..., "asc")`）：

```ts
function versionsEqual(a: string, b: string): boolean {
  try { return compareSkillVersionStrings(a, b) === 0; }
  catch { return a.trim() === b.trim(); }
}
function normBundlePart(v: string | null | undefined): string {
  return (v ?? "").trim();
}

/** ED-091 发布接线：发布时刻登记已发布版本行。幂等/拒绝/CAS 语义见计划 §6 FR-1..FR-4。 */
export async function recordSkillVersionOnPublish(
  skillId: string,
  deps?: SkillVersionsDeps,
): Promise<SkillVersionRecord> {
  const db = resolveDb(deps);
  const tenantId = resolveTenantId(deps);
  const now = deps?.now ?? new Date();
  const skill = await loadSkillRow(db, tenantId, skillId);
  if (!skill) throw new Error("skill not found");
  assertTenantOwnedSkillForVersions(skill);

  const records = await loadVersionRecords(db, tenantId, skillId, "asc");
  const found = records.find((r) => versionsEqual(r.version, skill.version));
  if (found) {
    if (
      normBundlePart(found.bundleDigest) !== normBundlePart(skill.bundleDigest) ||
      normBundlePart(found.bundleUri) !== normBundlePart(skill.bundleUri)
    ) {
      throw new SkillVersionError(
        `skill version ${skill.version} already recorded with different bundle content; bump the version before republishing`,
        { currentVersion: found.version },
      );
    }
    // 同版同内容：幂等跳过追加；指针不在本行时按行 CAS 修复（上次部分失败的重试收敛点）。
    if (skill.currentVersionId !== found.id) {
      await casMoveSkillPointer(db, tenantId, skillId, skill.currentVersionId, found, now);
    }
    return found;
  }
  return appendSkillVersion(
    skillId,
    {
      version: skill.version,
      shelfStatus: "published",
      bundleUri: skill.bundleUri,
      bundleDigest: skill.bundleDigest,
      scanVerdict: skill.scanVerdict,
      scanSource: skill.scanSource,
      scannedAt: skill.scannedAt,
      scannedBy: skill.scannedBy,
      scanFindings: skill.scanFindings,
    },
    { db, tenantId, now },
  );
}
```

`casMoveSkillPointer` 为本文件内私有函数（双库各一份），与 `rollbackSkillVersion` 既有 CAS 同构：更新条件带 `currentVersionId` 等值或 IS NULL（以传入的当前指针为准）、set 内容为目标行的 id/version/bundleUri/bundleDigest/updatedAt；PG 用 `.returning({ id })` 判空、MySQL 用其既有 `affectedRows !== 1` 判法（镜像 rollback 双库写法）；为 0 时抛既有 `SkillVersionConflictError`（文案可沿用回退的 `skill version conflict: ...` 前缀，不新造）。`appendSkillVersion` 的指针更新段同步改为调用同一私有函数（set 内容与现状一致：新行 id、version、bundleUri、bundleDigest），其入参当前指针用函数开头 `loadSkillRow` 已读到的 `skill.currentVersionId`；CAS 失败时抛冲突错误（此时版本行已插入成为孤行，重试发布走幂等跳过加指针修复路径收敛，第 8 节登记此窗口）。

关键语义锚点（实施时逐条核对）：

- 快照 shelfStatus 必须显式传 `"published"`：技能行此刻仍是 draft（架更新在登记之后），依赖 append 的缺省会把行快照成 draft，导致它永远不满足回退资格 `assertRollbackTargetEligible` 的 published 要求。
- 扫描快照取登记时刻技能行自身的五个扫描字段（`appendSkillVersion` 亦有同缺省逻辑），显式传入使发布时刻快照在调用点可见。
- 建档与 PATCH 不写版本行：草稿期多次改版本只在技能行上发生，首次发布才把当刻版本固化成首行；此后每次发布登记当刻行上版本（通常经 PATCH 已递增）。

### 5.3 `SkillsPanel.tsx` 编辑 Dialog：版本历史与回退区

- 位置：`enterprise/apps/admin-console/src/components/capabilities/SkillsPanel.tsx` 的编辑 Dialog 内，Bundle 摘要字段块之后、说明字段之前（当前 275 行附近）；状态与拉取逻辑加在 `openEditor` 与组件 state 区（当前 36–68 行附近）；前端类型 `use-capability-catalog.ts` 的 `SkillRecord`（34–52 行）加 `currentVersionId?: string | null;`；文案键加 `messages/zh.json` 与 `messages/en.json` 的 `pages.admin.capabilityPacks.skills` 块（zh 1225–1249 行）。
- 改之前：Dialog 只有编辑字段，打开不拉版本，行数据无指针字段。
- 改之后：

```tsx
// state 新增
const [versions, setVersions] = useState<SkillVersionRecord[]>([]);
const [versionsLoading, setVersionsLoading] = useState(false);
const [rollbackTarget, setRollbackTarget] = useState<string | null>(null);

// openEditor 末尾追加：仅打开编辑弹层时拉历史（挂载不拉，既有无交互渲染测试的零请求断言仍成立）
void loadVersions(skill.id);

async function loadVersions(skillId: string) {
  setVersionsLoading(true);
  try {
    const res = await fetch(`/api/admin/skills/${skillId}/versions`);
    if (!res.ok) throw new Error("versions load failed");
    const json = (await res.json()) as { data?: { versions?: SkillVersionRecord[] } };
    setVersions(json.data?.versions ?? []);
  } catch {
    setVersions([]);
    toast.error(t("toast.loadFailed"));
  } finally {
    setVersionsLoading(false);
  }
}

async function rollbackTo(version: string) {
  const res = await fetch(`/api/admin/skills/${editing!.id}/versions/rollback`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ targetVersion: version, expectedCurrentVersion: editing!.version }),
  });
  if (res.status === 409) { toast.error(t("skills.rollbackConflict")); return; }
  if (!res.ok) { toast.error(t("skills.rollbackFailed")); return; }
  toast.success(t("skills.rollbackSuccess"));
  setVersionsLoading(true);
  void loadVersions(editing!.id);
  setEditing({ ...editing!, version, currentVersionId: versions.find((v) => v.version === version)?.id ?? editing!.currentVersionId });
  void catalog.load();
}
```

历史区渲染（Dialog 内新段）：标题 `t("skills.versionsTitle")`；加载中显示 `tc("states.loading")`；空列表显示 `t("skills.versionsEmpty")`；每行显示 `version`、架状态文案（复用 `t("shelf.published")` 等既有键）、扫描结论（复用 `t("skills.verdict.safe")` 等既有键，未扫描显示 `t("skills.scanNever")`）、`createdAt` 文本；`v.id === editing.currentVersionId` 的行加 `t("skills.currentVersion")` 徽标且无回退按钮；回退按钮 `t("skills.rollback")` 仅当 `!editing.metadataReadOnly && v.shelfStatus === "published" && (v.scanVerdict === "safe" || v.scanVerdict === "caution")` 时渲染，点击先置 `rollbackTarget` 显示内联确认行（`t("skills.rollbackConfirm", { version, current })` 加确认/取消双按钮，确认才调 `rollbackTo`），不用原生 `confirm()`。
新增文案键（zh/en 双份，键名逐字一致）：`skills.versionsTitle`、`skills.versionsEmpty`、`skills.currentVersion`、`skills.rollback`、`skills.rollbackConfirm`、`skills.rollbackSuccess`、`skills.rollbackFailed`、`skills.rollbackConflict`。Dialog 宽度与既有布局不改。

### 5.4 新增离线合成测试

- 位置：`enterprise/apps/admin-console/src/lib/__tests__/skill-publish-version-wiring.test.ts`（仅在 05-capabilities 树）。文件头注明 ED-091 后续接线、层 B 合成口径。自包含持有假 DB：复制 `skill-versions-store.test.ts` 的 `makeFakeDb`/`matchRow`/`parseOrder` 等辅助（该文件不导出，复制后保持两文件各自独立；禁止改动既有测试文件来共享）。顶部 mock：

```ts
vi.mock("@agenticx/iam-core", () => ({
  getIamDb: vi.fn(() => dbHolder.current),
  resolveDatabaseConfig: () => ({ dialect: "postgresql" }),
}));
vi.mock("../db-stores/postgresql/ecp-approval-store", () => ({
  assertShelfPublishApproval: vi.fn(async () => approvalHolder.current),
  consumeApprovalRequest: vi.fn(async () => undefined),
}));
vi.mock("../db-stores/mysql/ecp-approval-store", () => ({
  assertShelfPublishApproval: vi.fn(async () => approvalHolder.current),
  consumeApprovalRequest: vi.fn(async () => undefined),
}));
```

（工厂内引用外部变量须以 `dbHolder`/`approvalHolder` 对象属性形式读取，遵 vitest mock 工厂提升规则；两库 `ecp-approval-store` mock 形状必须与真实模块被 `capability-packs-store` 用到的导出名一致：`assertShelfPublishApproval`、`consumeApprovalRequest`、`ApprovalRequiredError`。`ApprovalRequiredError` 若被 import 则 mock 必须提供同名类或以真实模块类代替——实施时以两库 `capability-packs-store.ts` 头部 import 清单为准补齐 mock 形状，不得为凑测试改生产 import。）
- 种子形态沿用 `skill-versions-store.test.ts` 的 `skillRow`/`versionRow` 工厂口径（`tenant1`/`sk1`、draft 技能、`version: "1.3.0"`、scanVerdict safe、bundleDigest `sha256:v130`、`currentVersionId: null`），dialects 数组双库参数化驱动 PG 与 MySQL 两份 `publishSkill`（MySQL 份的 schema 表对象由 `@agenticx/db-schema` 既有测试环境解析，与 `skill-versions-store.test.ts` 双库驱动方式一致）。
- 断言与顺序细节按第 6 节 AC 逐条写死；期望值全部独立字面量。

## 6. FR / NFR / AC

- **FR-1 发布登记已发布版本行**：WHEN 管理员对自建 draft 技能（扫描结论 safe 或 caution）调用发布且审批断言通过，THEN 版本表新增一行：version 与 bundle 字段等于技能行当刻值、shelfStatus 快照为 `published`、五个扫描字段等于发布时刻技能行扫描字段；技能行 `currentVersionId` 指向新行、`shelfStatus` 变为 `published`（随后置于既有更新段）；无审批预设时审批消费零调用。
  - AC-1.1：`skill-publish-version-wiring.test.ts::test_publish_records_published_version_and_moves_pointer`（双库参数化）：种子 draft 技能 version `1.3.0`、digest `sha256:v130`、scanSource `synthetic`；调 PG/MySQL `publishSkill("sk1")` 后断言 state 中版本行恰增一行且逐字段等于（shelfStatus=`published`、scanVerdict=`safe`、scanSource=`synthetic`、scannedAt/scannedBy/findings 等于种子行）、技能行 `currentVersionId` 等于新行 id、`version` 与 `bundleDigest` 不变、架状态 `published`、返回记录 `currentVersionId` 为新行 id。
- **FR-2 同版同内容幂等**：WHEN 技能版本的版本行已存在且 bundle 地址与摘要归一化全等（包括上次登记后指针修复未完成的重试、以及审批已消费后的重复发布请求走到登记步之前的情形归扫描/审批门处置，不在本 FR），THEN 不新增版本行：指针已在本行时零指针写；指针不在本行时按行 CAS 把指针（及展示用 version/bundle 字段）修到该行；架更新照常执行；该路径不抛重复版本错误。
  - AC-2.1：`::test_republish_same_version_same_digest_is_idempotent`：种子技能 version `1.3.0` + 已存同版同 digest 已发布行、指针先指到它，发布后断言版本行数不变、指针不变、架状态 `published`；再把种子指针改指到另一旧行（模拟部分失败）重复发布，断言版本行数仍不变且指针被修到该行。
- **FR-3 同版异内容拒绝**：WHEN 已存在版本行与技能行版本 precedence 相等但 bundle 地址或摘要归一化后不全等，THEN 抛 `SkillVersionError`（文案见第 4 节），版本表零新增、技能行零更新、架状态不变、审批断言已发生但消费零调用（调用方把版本字符串递增后可直接重试同一发布端点）。
  - AC-3.1：`::test_same_version_different_digest_rejected_without_consuming_approval`：审批 mock 返回 `{ id: "appr1" }`；种子版本行 digest `sha256:old`、技能行 digest `sha256:new`；断言发布抛错匹配 `/already recorded with different bundle/`、consume mock 零调用、技能行 shelfStatus 仍 `draft`、版本行数不变。地址不同版另设一行种子或并行断言（bundleUri 不同、digest 相同）同样拒绝。
- **FR-4 既有门禁在发布时生效**：WHEN 技能行版本字符串相对最新版本行倒退、或不是三段 semver、或技能为安装副本（installCopyOf 非空），THEN 发布抛错（倒退与格式由 `planSkillVersionAppend` 判定抛 `SkillVersionError`；安装副本由 `assertTenantOwnedSkillForVersions` 抛既有阻断错误），架状态不变、审批不消费。平台来源技能仍由既有 `PlatformSkillMetadataReadonlyError` 在登记步之前阻断（行为不变）。
  - AC-4.1：`::test_publish_rejects_regression_non_semver_and_install_copy`：三组种子逐项断言抛错文案类（倒退匹配 `/greater|regression|duplicate/`、非 semver 如 `v1` 匹配 `/MAJOR.MINOR.PATCH|invalid skill version/`、安装副本匹配 `/blocked|unsupported/`），且三组 consume 均零调用、版本表无新增。
- **FR-5 顺序与审批消费**：WHEN 发布成功（有审批预设命中），THEN 消费恰在版本登记与架更新都非抛错之后恰调用一次；登记抛错的任一 FR-3/FR-4 路径上消费零调用。
  - AC-5.1：`::test_approval_consumed_once_after_success_only`：成功路径断言 consume 以 `appr1` 调用一次；并在一个登记失败种子上复断言零调用（与 AC-3.1 可合并断言于同一测试函数内分两段，函数命名以最终实现为准，覆盖点不得缺）。
- **FR-6 管理台历史与回退入口**：WHEN 管理员打开某技能的编辑弹层，THEN 历史区展示版本行列表（版本、架状态、扫描结论、创建时间）且现行行有标记；仅已发布且扫描非危险、非现行的行出现回退按钮；点击后经内联确认调用既有 rollback 路由，入参 `targetVersion` 为被选版本字符串、`expectedCurrentVersion` 为技能行当前版本字符串；成功后历史刷新且标记随响应移动；冲突（409）显示既有冲突文案键提示，不自动重试。
  - AC-6.1：`SkillsPanel.test.tsx` 新增 `test_editor_shows_version_history_and_rollback_action`：沿用该文件 catalog stub 与合成行（追加 `currentVersionId` 字段给目标行），stub 全局 `fetch`：GET versions 返回三行（现行 published/safe、历史 published/caution 更旧、draft 一行）；挂载渲染后断言 fetch 零调用（保持既有零请求口径）；点击目标行编辑按钮（act 包裹），断言历史区文本含三行版本与现行标记、含回退按钮两处（现行与 draft 行无），点击历史行回退→内联确认→确认按钮后，断言 fetch POST 到 `.../versions/rollback` 且 body 的 `targetVersion`/`expectedCurrentVersion` 逐字等于预期字面量。
- **NFR-1 原子性口径诚实**：本条不是数据库事务——登记内部至多两次顺序写（插行、CAS 推指针）、随后架更新、最后审批消费，与平台目录 `publishCatalogVersion` 既有顺序形态同构；任何一步抛错不回滚已写内容，但审批尚未消费且重试路径由 FR-2 幂等收敛（窗口枚举见第 8 节）。不得在代码注释或交付记录中把本链描述为事务原子。
  - AC-NFR1.1：磁带复核——第 5.1/5.2 节落点代码中无 `transaction` 调用引入（`rg -n "transaction" enterprise/apps/admin-console/src/lib/db-stores/postgresql/capability-packs-store.ts enterprise/apps/admin-console/src/lib/db-stores/mysql/capability-packs-store.ts enterprise/apps/admin-console/src/lib/db-stores/postgresql/skill-versions-store.ts enterprise/apps/admin-console/src/lib/db-stores/mysql/skill-versions-store.ts` 退出码 1）；AC-2.1 的指针修复种子即部分失败重试的合成证据。
- **NFR-2 无迁移无新路由**：schema、路由、错误码、配置零新增；`publish/route.ts` 与 `versions/**` 路由文件零改动。
  - AC-NFR2.1：实施 diff 文件集合 ⊆ 第 9 节清单；`git diff --name-only` 在 05-capabilities 树逐项核对，无 `drizzle/`、无 `route.ts`、无 `package.json` 变更。

## 7. 测试命令

实施在 05-capabilities 树、其 `enterprise/` 子目录（pnpm workspace 根）执行；离线合成，不连真实 DB、不启服务：

```bash
pnpm --filter @agenticx/app-admin-console exec vitest run src/lib/__tests__/skill-publish-version-wiring.test.ts src/lib/__tests__/skill-versions-store.test.ts src/components/capabilities/SkillsPanel.test.tsx "src/app/api/admin/skills/[id]/publish/__tests__/route.test.ts"
pnpm --filter @agenticx/app-admin-console run typecheck
```

期望：第一条退出码 0、无 skipped（`skill-versions-store.test.ts` 的既有 AC 尤其要在 append 改 CAS 后仍全绿）；第二条退出码 0。

### 7.1 完成判定

- 判定命令：`pnpm --filter @agenticx/app-admin-console exec vitest run src/lib/__tests__/skill-publish-version-wiring.test.ts src/lib/__tests__/skill-versions-store.test.ts src/components/capabilities/SkillsPanel.test.tsx "src/app/api/admin/skills/[id]/publish/__tests__/route.test.ts" && pnpm --filter @agenticx/app-admin-console run typecheck`
- 说明：在 05-capabilities 树的 `enterprise/` 子目录执行。退出码 0 表示离线接线钉死成立，C-01 记录第一段记 `offline_pin=passed`，后两段仍为 `live_roundtrip=blocked;sheet=yellow`，`status` 仍为 `blocked`。任一既有测试变红（尤其 append CAS 改动波及 `skill-versions-store.test.ts`）记 `offline_pin=failed` 并停工回报，不放宽断言。真实库发布→历史→回退往返、迁移应用不属本条，恒 blocked。

## 8. 回滚方式

代码回滚：删除双库 `recordSkillVersionOnPublish` 与 `casMoveSkillPointer`、还原 `appendSkillVersion` 指针更新段与 `publishSkill` 内登记调用、删除 `SkillsPanel` 历史区与新增测试、还原 `SkillRecord.currentVersionId` 两处输出与文案键。数据无回滚动作：本条窗口内已写入的版本行是不可变登记（回滚代码不删已写行，与 D3 历史不可变口径一致）；窗口内行造成的唯一可见差异是历史列表多行，指针可经既有回退路由切回。已知失败窗口（诚实登记，非事务）：插行成功而 CAS 失败 → 孤行，靠 FR-2 重试收敛；登记成功而架更新失败 → 行已发布快照但架仍 draft，靠重试收敛；架更新成功而审批消费失败 → 与既有 publish 链同窗口，本条不改变其语义。兜底：发布端点整体退回前一已验版本即上述代码回滚，无配置开关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，均为 05-capabilities 工作树根目录下的路径：

```text
enterprise/apps/admin-console/src/lib/db-stores/postgresql/capability-packs-store.ts
enterprise/apps/admin-console/src/lib/db-stores/mysql/capability-packs-store.ts
enterprise/apps/admin-console/src/lib/db-stores/postgresql/skill-versions-store.ts
enterprise/apps/admin-console/src/lib/db-stores/mysql/skill-versions-store.ts
enterprise/apps/admin-console/src/lib/__tests__/skill-publish-version-wiring.test.ts
enterprise/apps/admin-console/src/components/capabilities/SkillsPanel.tsx
enterprise/apps/admin-console/src/components/capabilities/SkillsPanel.test.tsx
enterprise/apps/admin-console/src/components/capabilities/use-capability-catalog.ts
enterprise/apps/admin-console/messages/zh.json
enterprise/apps/admin-console/messages/en.json
```

- 不得碰的文件或函数：全部迁移与 schema（`enterprise/packages/db-schema/**`）、全部路由（`src/app/api/**` 含 publish/versions/scan/route.ts）、`src/lib/db-stores/skill-versions-logic.ts`、`src/lib/skill-versions-store.ts`、`src/lib/capability-packs-store.ts`（dispatcher 转发）、`ecp-approval-store` 双库与 dispatcher、`platform-catalog-store` 双库、`enterprise/packages/config/src/ecp-shelf-lifecycle.ts` 与 `ecp-skill-version.ts`（既有判定只复用不修改）、`createSkill`/`updateSkill`/`recordSkillScan`/`deleteSkill` 函数体、本地版本库与 CLI 发布链、全部 `package.json` 与锁文件、07-integration 树中除本计划外的任何文件与 `.rdflow` 台账。
- 待裁决项（本计划已给默认，实施前确认）：同版异内容拒绝而非覆盖（唯一索引下覆盖本就不可行，默认拒绝）；非 semver 版本字符串在发布时被拒（存量自由字符串需先经 PATCH 改为三段式才可发布，默认如此）；安装副本发布被版本层阻断（D6 口径，与平台目录跟随语义一致）；是否在真实库往返证据前划掉清单行（默认不划，`sheet=yellow`）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。


## 决策记录（ED-091 发布接线，用户/协调方 2026-12-16 确认）

- 计划默认全部采纳：同版异内容拒绝（不消费审批）；非三段版本由既有判定在发布时拒绝；非事务顺序靠幂等重试收敛，不引入事务改造；安装副本发布被版本层阻断为 D6 顺带行为；最小界面为编辑 Dialog 内历史区 + 内联确认回退。
- 回退按钮资格按 FR-6：现行行与草稿行无按钮，仅已发布且扫描合格的非现行行可回退（AC-6.1 字面与 FR-6 不一致处以 FR-6 为准）。
- 划线口径：离线接线证据成立即划线，真实库发布往返单列后续缺口。

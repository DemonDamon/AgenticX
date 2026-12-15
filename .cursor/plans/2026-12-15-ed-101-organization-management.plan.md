# ed-101-organization-management

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 产品树分支 `feat/ed-platform`，提交 `9cb96f7cae0a85c9050c604abd9fd3d20985d262`，2026-12-15（07 规划树同提交）。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

组织、团队、角色、成员停用与批量导入的正常业务流程在合成样本上离线可核验：部门树可建可移不可成环且有成员/子树时不可删，团队（用户组）可建可纳成员，角色作用域只能在操作者自身权限内授予且内置角色不可改删，成员停用后会话即时失效、恢复后可再入，批量导入对重复与非法行给出逐行回执且重复提交在路由层逐行回放（库面唯一性待真实环境验证）。

## 2. 根因与证据

对应主规划差距 **G-04**（目标环境依赖与模型调用待实证）与子规划清单 W2 波次 WT06「100–102」项（主规划第 8 节）；ED-102 审批范围扩展依赖本项的 `actorScope` 语义，但本项不做审批。口径来源复核优先：`../wave0/06-review.md`「100、101：品牌替换与功能开关分验；批量导入以外补验组织、团队、角色、停用和分权」，优先于 `../wave0/06.md` 第 10 行（该行只提批量导入与部门级委托边界待运行，补验面据复核扩齐）。

先定性两套同名实现，避免把非产品面当证据：

- **产品面（本规划范围）**：admin-console 的 PG 路径——部门/用户/角色/用户组路由经 `@agenticx/iam-core` 仓储（`getIamDb` + drizzle/MySQL 双实现）落库，批量导入由后台向导把 CSV 解析为行数组后调 `POST /api/admin/iam/bulk-import`。
- **非产品面（不作证据）**：`enterprise/features/iam` 包内的 `DepartmentService`/`RoleService`/`BulkImportService`/`IamUserService` 均为进程内 `Map` 内存实现，只被该包自身的 `api/` 层引用，admin-console 未引用这些服务类；其规则（如批量预检拒绝重复邮箱、批事务回滚）与产品路由语义不同，不得互相冒充。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 产品批量导入路由：权限 `user:create`；无默认组织返回 `40000`；行数上限 `MAX_ROWS=5000`；逐行事务内按 `deptPath` 经 `findOrCreateDepartmentPath` 建部门、生成或采用初始口令哈希、`roleCodes` 缺省 `["member"]`，以 `upsertUserByEmailInTx` 按邮箱走仓储 upsert 写入（含 `status/phone/employeeNo/jobTitle`；库面唯一约束与真实幂等不在离线轮断言内）；行级校验失败与单行异常都进 `failures[]`（带 `index/email/reason` 及行快照字段），全程返回 `{success, failed, failures}`，有失败时码 `40002`、全成码 `00000`。路由内无同批重复邮箱预检（与 features 包语义不同，重复行走逐行 upsert） | `enterprise/apps/admin-console/src/app/api/admin/iam/bulk-import/route.ts`：`POST`、`rowSnapshot()`；向导：`enterprise/apps/admin-console/src/components/iam/BulkImportWizard.tsx` 端点常量与 CSV 列映射；模板：`public/templates/iam-bulk-import-example.csv`（列 `email,display_name,dept_path,role_codes,phone,employee_no,job_title`） | route 12、61–160；Wizard 105、167–168；模板全文件 |
| 组织面：`GET /api/admin/departments`（`dept:read`，`shape=tree|flat`）、`POST`（`dept:create`，无默认组织 `40000`）、`PATCH /[id]`（`dept:update`，改名/移动）、`DELETE /[id]`（`dept:delete`）；仓储约束：移动时禁止设为自身子节点/移入自身子孙（`不能移动到子部门下`）、目标父须存在；删除时有子节点报 `dept_has_children`、名下有成员报 `dept_has_members`；祖先链 `listDepartmentAncestorIds`、子树 `listDepartmentSubtreeIds` 供级联权限面读取 | 路由：`enterprise/apps/admin-console/src/app/api/admin/departments/route.ts` 与 `[id]/route.ts`；仓储：`enterprise/packages/iam-core/src/repos/departments.ts` `createDepartment/updateDepartmentName/moveDepartment/deleteDepartment/findOrCreateDepartmentPath/listDepartmentAncestorIds` | route 14、27；[id] 6、15、50；repos 126、182、237、307、371、447 |
| 团队面即用户组：`enterprise/packages/iam-core/src/repos/user-groups.ts` 提供 `listUserGroups/getUserGroup/listUserGroupIdsForUser/createUserGroup/updateUserGroup/deleteUserGroup` 及组级模型分配 `listGroupModelIds/setGroupModelIds`，分配键前缀 `group:`（`groupAssignmentKey`）；后台路由目录 `api/admin/user-groups/`（列表/详情/overview）已存在且有路由单测。团队成员关系同时参与预算组统计与模型分配级联（`assignment-keys.ts` 把组 id 并入用户分配键集合） | `enterprise/packages/iam-core/src/repos/user-groups.ts`；`enterprise/apps/admin-console/src/app/api/admin/user-groups/route.ts` 与 `[id]/route.ts`；既有测试 `user-groups-store.members.test.ts`、`user-groups/[id]/__tests__/route.test.ts`、`user-groups/overview/__tests__/route.test.ts` | repos 39、85、114、120、148、170、192、281、304；assignment-keys 13、46–47 |
| 角色面：`GET /api/admin/roles`（`role:read`，先 `ensureSystemRoles` 播种内置角色）、`POST`（`role:create`，`mode=duplicate` 复制或 `createCustomRole` 新建）；仓储层双闸：`assertActorHasScope(role:create)` 与 `assertActorMayGrantScopes`（所授 scope 必须逐字在操作者自身集合内，含未知 scope 亦不放行、仅 `*` 例外）；代码规范化为小写下划线并查重；内置（`immutable`）角色更新/删除抛错；路由把 `PrivilegeEscalationError` 映射为 `403`/`40300`、其余错误 `400`/`40000` | `enterprise/apps/admin-console/src/app/api/admin/roles/route.ts`：`GET/POST`；仓储 `enterprise/packages/iam-core/src/repos/roles.ts`：`createCustomRole/updateRole` 及不可删校验段；守卫 `repos/privilege-guard.ts`：`assertActorMayGrantScopes` | route 14–60（POST 21 起）；roles 209–250、253–320；guard 37–47 |
| 作用域注册表：`SCOPE_REGISTRY` 按资源列已注册 verb，`ALL_REGISTERED_SCOPES` 并入 PAT 作用域；`expandRoleScopes` 对 `"*"` 展开为全部注册项、普通角色只保留已注册项去重；`mergeUserScopes/hasEveryScope/hasSomeScope` 供最终权限计算。注意展开层过滤未注册项与守卫层逐字比较是两层语义：未注册 scope 能存进角色行（若操作者自持该字面量或 `*`），展开后不生效——本规划按此双层语义钉住预期，不断言单层结论 | `enterprise/packages/iam-core/src/scope-registry.ts`：`SCOPE_REGISTRY`、`expandRoleScopes`、`mergeUserScopes`、`hasEveryScope` | 7–27、34–38、41–58 |
| 分权核心（委托边界）：`assertActorMayGrantRoles` 逐码查角色存在（未知码抛 `unknown role code`）且其作用域须在操作者内；`assertActorMayManageUser` 要求被管用户现有作用域全在操作者内；`assertDepartmentBelongsToTenant` 要求部门归属本租户；`assertAdministrativeActor` 要求同租户显式 actor。用户写路径 `updateAdminUser/softDeleteUser` 在落库前依次执行部门归属、管理者可管、角色可授三闸，路由把守卫错误映射 `403`/`40300`。这就是「部门管理员可授上限」的真实落点：上限=操作者自身作用域集，无独立分级表 | `enterprise/packages/iam-core/src/repos/privilege-guard.ts` 全文件；`enterprise/packages/iam-core/src/repos/users.ts` `updateAdminUser` 守卫段与状态段；路由 `enterprise/apps/admin-console/src/app/api/admin/users/[id]/route.ts` `PATCH/DELETE` | guard 17–80；users 476–478、541、490–520；route 38、54–55、70 |
| 成员停用闭环：后台 `PATCH users/[id]` 只接受 `active|disabled|locked` 三态（`isStatus`），恢复 `active` 时清 `lockedUntil` 与失败计数；门户会话在取实时用户行时遇 `disabled/locked` 直接返回空会话，登录与刷新路径同样拦截停用/锁定账号。故「停用即失效」在产品读面成立，与批量导入行内 `status: "disabled"` 同一状态枚举 | 路由同上 `PATCH`；仓储 `repos/users.ts` 状态归一与更新段；执法点：`enterprise/apps/web-portal/src/lib/session.ts` 实时行校验、`enterprise/apps/web-portal/src/lib/auth-runtime.ts` 登录/刷新校验 | route 12–14、38；users 48–51、498–505；session 39–40；auth-runtime 262、413、428、524–525 |
| 既有离线测试已覆盖：守卫纯函数（`privilege-guard.test.ts`）、用户组存储成员与组路由两文件、批量导入页可见性巡检（`enterprise/scripts/e2e-iam.ts:52` 登录后四页可见，属页面冒烟非业务断言）、真实库用例（`privilege-guard-user-writes.real-db.test.ts`、`pat-grant-boundaries.real-db.test.ts`，需真实 PG，本规划不跑）。缺口：批量导入产品路由无单测、部门路由无单测、角色路由无单测、用户 PATCH/DELETE 路由无单测、作用域注册表展开无专测文件、停用后会话失效无门户侧用例 | 上列文件；`find` 确认 `departments/users/[id]/roles/iam` 路由目录下无 `__tests__` | 见第 6 节逐条引用 |

缺口归纳：产品机制（组织树约束、组、双层作用域语义、三闸分权、停用执法、逐行 upsert 回执）均已在仓储/路由层存在，缺的是产品路由面的离线钉住测试——尤其批量导入的重复行回执、重提的路由层回放与默认角色，及角色/用户路由的越权映射。桩重复调用只能证明路由层入参/回执，库面唯一性与真实幂等属真实环境待验项，不得冒充。features 包内同名内存实现的语义差异（重复预检、批回滚）不得被误当产品行为验收。

## 3. In scope / Out of scope

### In scope（离线可先行，全部合成样本）

- 新增批量导入路由离线测试：合成行集覆盖合法行、非法邮箱/缺名行、部门路径建树、默认成员角色、停用状态行、重复邮箱行与整批重提的路由层入参/回执回放、超行数上限、无默认组织；断言以 mock 事务与仓储函数调用面为准，不连任何数据库，不以重复调用次数证明库面幂等。
- 新增部门、用户、角色三组路由离线测试：权限关口、正常创建/改名/移动/删除与约束错误映射、停用/恢复状态转发与越权 `40300` 映射、角色创建/复制与超授拒绝；
- 新增作用域注册表纯函数测试：展开、合并、包含判断与双层语义（守卫逐字 vs 展开过滤）钉住；
- 新增门户停用会话离线测试：在既有门户测试装配下断言实时用户行 `disabled/locked` 时会话为空（纯函数/既有装配允许范围内）；
- 新增用例红灯指向生产行为时按 §5.4 停报处置：只记录缺口，不在本规划内改任何生产逻辑。

### Out of scope

- 真实交付环境部分（后续授权轮次，本规划只登记不执行）：真实 PG/MySQL 往返、真实账号从 CSV 建号并登录、停用后真实会话失效观察、既有 `e2e-iam` 页巡检在部署环境复跑、真实库用例两文件的运行。
- features 包内存实现（`enterprise/features/iam` 的 `DepartmentService` 等）：不验、不改、不以其语义裁决产品路由行为。
- 审批侧范围扩展（ED-102）与资产预设绑定：本项只钉住 `actorScope` 输入语义，不接审批单。
- 破坏性/攻防类验证：不做越权尝试升级、不做注入/爆破/枚举探测；分权断言只用正常业务入参（操作者自身作用域不足、目标作用域超授、跨租户部门 id）走既有错误映射。
- 界面改版与文案：向导与组织/角色页面不改；批量导入模板列序只作输入契约引用。
- 主规划第 3.2 节非目标相关条目：不改无关默认值、不复制外部资产、不自动提交/推送/合并/部署、不以页面可见冒烟冒充业务闭环、不触碰真实用户与凭据（合成口令只经测试桩哈希入口、仓库内不落任何真实凭据）。

## 4. 契约引用

实现主规划 **C-01** 与 **C-03**，字段原样照抄；不实现 C-02。

- **C-01 交付记录**：`.rdflow/local/enterprise-delivery/ED-101/<完整提交SHA>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失记 `blocked`，断言不符记 `failed`，仅独立复跑退出 0、无必测跳过且证据齐全才可记 `passed`；重测保留旧记录。本规划完成判定仅覆盖离线部分（§7.1），真实交付环境部分单列未覆盖、不得借离线全绿记整项 `passed` 之外的完成结论，验收记录须双栏分记离线结论与真实环境待授权项。
- **C-03 目标环境**：同目录旁 `environment.json`，字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录；缺实际执行环境记 `blocked`，不得存凭据或原始业务数据。离线轮次的 `runtime_ref` 只写合成装配别名（如 `ed101-offline-synthetic`），不指向任何真实租户。
- **冻结接口字段（只读不改名）**：
  - 批量导入：`POST /api/admin/iam/bulk-import`（权限 `user:create`）请求 `{ rows: BulkRow[] }`，行字段 `email,displayName,deptPath?,roleCodes?,phone?,employeeNo?,jobTitle?,status?(active|disabled),initialPassword?`；响应 `data:{success,failed,failures}`，失败项 `{index,email,reason,displayName?,deptPath?,roleCodes?,phone?,employeeNo?,jobTitle?,status?}`（快照字段缺失时为空串）；整单错误码：无组织/空行/超 5000 行 `40000`、非法 JSON `40001`、部分失败 `40002`、全成 `00000`。
  - 部门：`GET /api/admin/departments?shape=tree|flat`（`dept:read`）、`POST {name,parentId?}`（`dept:create`）、`PATCH /[id]`（`dept:update`）、`DELETE /[id]`（`dept:delete`）；约束错误文案原样：`部门不存在`、`不能将部门设为自己的子节点`、`不能移动到子部门下`、`目标父部门不存在`、`dept_has_children`、`dept_has_members`。
  - 用户：`PATCH /api/admin/users/:id`（`user:update`）可带 `displayName/deptId/status/phone/employeeNo/jobTitle/roleCodes`，`status` 只收 `active|disabled|locked`；`DELETE`（`user:delete`）为软删。守卫拒绝统一映射 `403` + 码 `40300`（文案以守卫抛出为准，如 `forbidden: target privileges exceed your own`）；未知角色码经 `assertActorMayGrantRoles` 抛 `unknown role code` 走 `400`/`40000`。
  - 角色：`GET /api/admin/roles`（`role:read`）、`POST`（`role:create`）：复制模式 `{mode:"duplicate",sourceId,newCode,newName}` 或新建 `{code,name,scopes}`；内置角色 `immutable=true` 不可编辑不可删除（文案 `系统内置角色不可编辑`/`系统内置角色不可删除`）。
  - 团队：`api/admin/user-groups/` 列表与 `[id]` 详情/写入口以既有路由与单测口径为准；分配键 `group:<groupId>`（`groupAssignmentKey`），用户组 id 由仓储生成，合成样本只用桩返回 id。

## 5. 改动清单

### 5.1 `enterprise/apps/admin-console/src/app/api/admin/iam/bulk-import/__tests__/route.test.ts`（新增批量导入路由离线测试）

- 位置：新文件。装配镜像同仓路由单测惯例：`vi.mock` 掉 `requireAdminScope`（放行并给合成会话 `{tenantId, userId, scopes:["user:create"]}`）、`@agenticx/iam-core` 的 `getDefaultOrgId/getIamDb/findOrCreateDepartmentPath/upsertUserByEmailInTx` 与 `@agenticx/auth` 的 `hashPassword` 全部桩化；事务桩以回调直跑并记录调用序。
- 改之前：产品批量路由无任何离线测试，重复邮箱、部分失败回执、默认角色全靠 features 包同名类的不同语义被误引（§2 定性）。
- 改之后（伪代码，实施时按此结构落地）：

```ts
// 合成行集 (断言以桩调用与响应体为准, 不连库):
//   [0] {email:"alice@example.com", displayName:"Alice", deptPath:"总部/研发", roleCodes:["member","auditor"]}
//   [1] {email:"bob@example.com", displayName:"Bob"}                      // 无部门无角色 -> roleCodes 缺省 ["member"], deptId null
//   [2] {email:"not-an-email", displayName:"Bad"}                          // -> failures[0] index=2 reason="invalid email or displayName"
//   [3] {email:"alice@example.com", displayName:"Alice2", status:"disabled"} // 同批重复: 仍走 upsert (第 2 次调用同邮箱), 不预检拒绝
// 断言: success=3 failed=1; failures[0] 含 index/email/reason 与快照字段 (displayName="Bad");
//   upsertUserByEmailInTx 共 3 次、[0] 的 deptPath 触发 findOrCreateDepartmentPath 一次且 deptId 回填;
//   [1] 的 roleCodes 入参等于 ["member"]; [3] 的 status 入参为 "disabled"; 响应 code="40002".
// 重提回放: 同一行集再 POST 一次, 路由层 upsert 调用次数再计 3 次且回执结构不变.
//   这只证明路由层逐行回放入参/回执; 库面唯一约束与真实幂等不在离线轮断言内 (真实环境待验).
// 上限与前置: rows=5001 合成条 -> 40000 且事务桩零调用; getDefaultOrgId 返回 null -> 40000 "no organization for tenant".
```

- 为什么这样改：把评审要求的「重复行与非法行逐行回执」钉在产品路由的真实入参面（行数组而非 CSV 文本）；重复提交只钉路由层回放，库面唯一性单列真实环境待验；CSV 列解析属向导前端面，不在本轮。

### 5.2 部门 / 用户 / 角色路由离线测试（既有树下新建五文件，含动态路由）

- 位置：新文件 `enterprise/apps/admin-console/src/app/api/admin/departments/__tests__/route.test.ts`（集合路由，仅 `GET/POST`）、`.../departments/[id]/__tests__/route.test.ts`（动态路由 `GET/PATCH/DELETE`，PATCH/DELETE 用例必须落此文件）、`.../users/[id]/__tests__/route.test.ts`、`.../roles/__tests__/route.test.ts`（集合路由，仅 `GET/POST`）、`.../roles/[id]/__tests__/route.test.ts`（动态路由 `PATCH/DELETE`，内置角色编辑/删除用例必须落此文件）。装配镜像既有路由单测：`requireAdminScope` 桩按用例给定权限集，仓储函数（`createDepartment/moveDepartment/updateDepartmentName/deleteDepartment/updateAdminUser/softDeleteUser/createCustomRole/duplicateRole/updateRole/deleteRole` 等）全桩，断言转发入参与错误映射。桩抛错只证明路由层错误映射，不断言仓储内约束的真实触发（那属真实库轮）。
- 改之前：三组路由均无离线单测，权限关口与 `40300` 映射、状态枚举收窄、复制/新建分流全无回归钉子。
- 改之后（伪代码，实施时按此结构落地）：

```ts
// departments 集合路由: 无 dept:create 时 POST 返回鉴权响应且 createDepartment 零调用;
//   合法 POST {name:"研发",parentId:null} -> 转发 {tenantId, orgId(桩), name, parentId} 并回 00000.
// departments/[id] 动态路由: PATCH 改名/移动转发 updateDepartmentName/moveDepartment,
//   仓储抛 "不能移动到子部门下" -> 40000 同文案, getDepartment 未命中 -> 40400;
//   DELETE 仓储抛 Error("dept_has_children")/"dept_has_members" -> 40900/409 同码.
// roles/[id] 动态路由: PATCH {name,scopes} -> updateRole 转发; 仓储抛普通 Error("系统内置角色不可编辑") -> 40000;
//   DELETE -> deleteRole 转发; 抛 "role_in_use" -> 40900/409, 抛内置不可删文案 -> 40000, 抛 PrivilegeEscalationError -> 40300.
// users/[id]: PATCH {status:"disabled", roleCodes:["member"]} -> updateAdminUser 桩收到 status="disabled" 与 actor{scopes};
//   PATCH {status:"bogus"} -> patch 不含 status 键 (isStatus 收窄), 仍调更新且不报错;
//   updateAdminUser 桩抛 name="PrivilegeEscalationError" -> 40300/403; 抛 "user not found" -> 40400/404.
// roles: POST {mode:"duplicate",...} -> 走 duplicateRole 且不走 createCustomRole;
//   POST {code:"Ops Lead", scopes:["user:read","bogus:thing"]} -> createCustomRole 收到规范化前入参原样
//   (字面量比较在仓储守卫层, 路由层不预过滤); 仓储抛 PrivilegeEscalationError -> 40300/403.
```

- 为什么这样改：路由层只钉权限关口、入参收窄与错误映射三件可离线确定之事；仓储内约束（成环、子树、成员数、不可变）仅以桩抛错文案钉住映射，真实触发条件属真实库轮。集合路由文件（departments/route.ts、roles/route.ts）经核只有 GET/POST，PATCH/DELETE 一律在动态路由文件下测试，不得错放集合文件。

### 5.3 作用域注册表纯函数测试与停用会话测试

- 位置一：新文件 `enterprise/packages/iam-core/src/__tests__/scope-registry.test.ts`（纯函数，无装配）。
- 位置二：新文件 `enterprise/apps/web-portal/src/lib/__tests__/session-disabled.test.ts`，以 `session.ts` 的**公开产品入口** `getSessionAuthFromCookies()` 为被测面（`hydrateFromDatabase` 在 session.ts:22 未导出，禁止为测试导出它、也不直调它）：装配镜像同目录既有测试惯例，桩 `next/headers` 的 `cookies()` 返回合成访问令牌、桩 `../auth-runtime` 的 `verifyAccessToken` 返回合成上下文、桩 `@agenticx/iam-core` 的 `loadAuthUserByEmail` 返回实时用户行，并置合成 `DATABASE_URL` 过闸口（桩后不连库）。不触真实会话与凭据，令牌只是桩字符串。
- 改之后（伪代码）：

```ts
// scope-registry.test.ts:
//   expandRoleScopes(["*"]) 首项 "*" 且包含全部 ALL_REGISTERED_SCOPES;
//   expandRoleScopes(["user:read","bogus:thing","user:read"]) 等于 ["user:read"] (未注册过滤+去重);
//   mergeUserScopes([["user:read"],["*"]]) 含 "*" 且 hasEveryScope(...,["role:create"]) 为 true;
//   hasSomeScope(["user:read"],["audit:read","user:read"]) 为 true; 空 scopes 展开为 [].
// session-disabled: getSessionAuthFromCookies() + 桩 cookies/verifyAccessToken/loadAuthUserByEmail:
//   实时行 status="disabled" -> null; "locked" 或 lockedUntil 未过期 -> null;
//   status="active" -> 返回 {session: 带 live.id/scopes/deptId 的上下文, accessToken} (既有行为对照).
//   桩抛错只证明入口的空会话映射, 不证明真实登录链 (属真实环境轮).
```

### 5.4 产品缺口处置（停报，不改生产代码）

- 本规划删除一切条件性生产修正：新增用例红灯指向生产行为时，**停止该项并单独停报**（写明文件、函数、观测行为与预期行为、涉及的既有用例），等待另行授权立项；不得在实施轮内顺手改生产逻辑。
- 特别禁止：根据桩测试更改权限过滤逻辑（`roles/route.ts` 与 `roles/[id]/route.ts` 对 `scopes` 的字符串过滤、`createCustomRole` 的入参口径）或登录/会话逻辑（`session.ts` 实时行校验、`auth-runtime` 登录/刷新校验）。桩测只能证明路由层的入参转发与错误映射，证明不了过滤策略本身对错；若用例揭示策略与预期不符，按停报处理。
- 已知语义只钉住不断言修正：批量路由无同批重复预检、角色路由只过滤非字符串项、未注册 scope 的取舍在仓储守卫层——均为现状语义，缺口登记到停报清单，不在本轮裁决。

## 6. FR / NFR / AC

- **FR-1**：批量导入逐行回执与路由层重提回放。WHEN 合成行集含合法行、非法行与同批重复邮箱行，THEN 合法行逐行调 upsert、非法行进 `failures[]` 带索引与快照、重复行在路由层按序再调 upsert 不整批拒绝，响应码 `40002`。本项只证明路由层入参/回执面；库面唯一约束与真实幂等（重提后库内仍单行）属真实环境待验，不在本轮断言内。
  - AC-1.1：`enterprise/apps/admin-console/src/app/api/admin/iam/bulk-import/__tests__/route.test.ts::POST imports valid rows and reports invalid rows with snapshots` 按 §5.1 构造断言 `success=3/failed=1`、失败项字段、upsert 调用 3 次与部门路径触发 1 次（测试名须逐字使用此标题）。
  - AC-1.2：`enterprise/apps/admin-console/src/app/api/admin/iam/bulk-import/__tests__/route.test.ts::POST replays row upserts on resubmission and enforces row limits` 断言同行集重提时路由层 upsert 调用再计 3 次、回执结构不变（不断言库面幂等/唯一性，该项真实环境待验）、5001 行时事务零调用返回 `40000`、无默认组织时 `40000`。
- **FR-2**：组织树正常流程与约束文案。WHEN 管理员经集合路由建部门、经动态路由改名/移动/删叶节点，THEN 路由以正确权限与入参转发且成功返回；移动成环类仓储错误透传 `40000`，删非空部门（有子树/有成员）透传 `40900`。集合路由 `departments/route.ts` 只有 GET/POST，PATCH/DELETE 只在 `departments/[id]/route.ts`，用例必须分文件落位。
  - AC-2.1：`enterprise/apps/admin-console/src/app/api/admin/departments/__tests__/route.test.ts::POST forwards create and rejects without dept:create scope` 断言集合路由的关口零调用与创建转发；`enterprise/apps/admin-console/src/app/api/admin/departments/[id]/__tests__/route.test.ts::PATCH and DELETE map constraint errors verbatim` 断言动态路由的改名/移动转发、部门未命中 `40400`、移动约束文案 `40000`、删非空 `40900`（桩抛错只证明映射，仓储真实触发属真实库轮）。
- **FR-3**：角色创建分流与不可变边界。WHEN 提交复制模式或新建模式请求，THEN 分别走复制与新建仓储入口；仓储抛守卫错误时路由映射 `40300`，内置角色不可编辑/删除的仓储拒绝在路由层不被吞为成功。集合路由 `roles/route.ts` 只有 GET/POST，编辑/删除只在动态路由 `roles/[id]/route.ts`（PATCH/DELETE），用例分文件落位。
  - AC-3.1：`enterprise/apps/admin-console/src/app/api/admin/roles/__tests__/route.test.ts::POST routes duplicate mode and maps escalation to 40300` 按 §5.2 伪代码断言两路分流、未注册 scope 字面量原样透传、错误映射。
  - AC-3.2：`enterprise/apps/admin-console/src/app/api/admin/roles/[id]/__tests__/route.test.ts::PATCH and DELETE map immutable and in-use role errors` 断言动态路由 PATCH 转发 `updateRole`、DELETE 转发 `deleteRole`；仓储桩抛普通错误「系统内置角色不可编辑/不可删除」映射 `40000`、抛 `role_in_use` 映射 `40900`、抛 `PrivilegeEscalationError` 映射 `40300`（只证明映射，不断言仓储不可变真实判定）。
- **FR-4**：作用域展开与双层语义。WHEN 角色作用域含 `"*"`、已注册项与未注册项混合，THEN 纯函数展开只保留注册项（`*` 除外展开为全集），而守卫比较层对未注册字面量不预丢弃。
  - AC-4.1：`enterprise/packages/iam-core/src/__tests__/scope-registry.test.ts::expandRoleScopes filters unregistered scopes and expands wildcard` 与 `::mergeUserScopes and scope predicates follow registry semantics` 按 §5.3 伪代码逐项断言。
- **FR-5**：成员停用/恢复与分权映射。WHEN 调用方 PATCH 用户状态或角色，THEN 路由只转发合法三态与字符串数组，守卫拒绝映射 `40300`、用户不存在映射 `40400`；停用后门户实时会话为空、恢复后可再取会话。
  - AC-5.1：`enterprise/apps/admin-console/src/app/api/admin/users/[id]/__tests__/route.test.ts::PATCH forwards status and roleCodes and maps errors` 按 §5.2 伪代码断言收窄与映射。
  - AC-5.2：`enterprise/apps/web-portal/src/lib/__tests__/session-disabled.test.ts::disabled or locked live user yields no session` 断言公开入口 `getSessionAuthFromCookies()` 在桩实时行 `disabled`/`locked`/`lockedUntil` 未过期时返回 `null`、`active` 时返回带实时 scopes/deptId 的会话（桩 `cookies()`/`verifyAccessToken`/`loadAuthUserByEmail`，合成 `DATABASE_URL` 只用于过闸口不连库；不导出未导出的 `hydrateFromDatabase`，不触真实会话或凭据）。
- **FR-6**：团队（用户组）成员关系保持。WHEN 列表/详情路由被请求，THEN 组列表、成员与 `group:` 分配键口径与仓储既有返回一致（本项以既有单测为回归基线，不重复造轮）：
  - AC-6.1：既有 `enterprise/apps/admin-console/src/lib/__tests__/user-groups-store.members.test.ts` 与组路由两测试文件在 §7 命令中一并跑通且无 skip（无新增文件，计数见第 7 节）。

- **NFR-1**：离线分账。全部断言只用合成样本与桩装配，不连数据库、不启服务、不触真实账号；真实库用例文件不纳入离线命令，整项真实环境结论单列待授权。
  - AC-NFR1.1：第 7 节离线命令输出中无 `real-db` 文件被执行（文件名核对，命令清单逐字固定）；任一新增用例若需真实库，整轮记 `blocked` 而非在离线轮内连接。

## 7. 测试命令

运行前准备：仅需既有依赖安装状态（实施轮按同仓惯例由执行者保证），不需环境变量、账号、网络、数据库或已启动服务；`real-db` 后缀用例不运行。第一条命令含既有组路由两测试文件（`user-groups/[id]/__tests__/route.test.ts` 与 `user-groups/overview/__tests__/route.test.ts`，AC-6.1），须与 store 测试同跑并逐文件核对无 skip；首次引入时的隔离计数记录在实施报告。

```bash
pnpm --dir enterprise --filter @agenticx/app-admin-console exec vitest run src/app/api/admin/iam/bulk-import/__tests__/route.test.ts src/app/api/admin/departments/__tests__/route.test.ts "src/app/api/admin/departments/[id]/__tests__/route.test.ts" "src/app/api/admin/users/[id]/__tests__/route.test.ts" src/app/api/admin/roles/__tests__/route.test.ts "src/app/api/admin/roles/[id]/__tests__/route.test.ts" src/lib/__tests__/user-groups-store.members.test.ts "src/app/api/admin/user-groups/[id]/__tests__/route.test.ts" src/app/api/admin/user-groups/overview/__tests__/route.test.ts
pnpm --dir enterprise --filter @agenticx/app-web-portal exec vitest run src/lib/__tests__/session-disabled.test.ts
pnpm --dir enterprise --filter @agenticx/iam-core exec vitest run src/__tests__/scope-registry.test.ts src/repos/__tests__/privilege-guard.test.ts
```

### 7.1 完成判定

- 判定命令：`pnpm --dir enterprise --filter @agenticx/app-admin-console exec vitest run src/app/api/admin/iam/bulk-import/__tests__/route.test.ts src/app/api/admin/departments/__tests__/route.test.ts "src/app/api/admin/departments/[id]/__tests__/route.test.ts" "src/app/api/admin/users/[id]/__tests__/route.test.ts" src/app/api/admin/roles/__tests__/route.test.ts "src/app/api/admin/roles/[id]/__tests__/route.test.ts" src/lib/__tests__/user-groups-store.members.test.ts "src/app/api/admin/user-groups/[id]/__tests__/route.test.ts" src/app/api/admin/user-groups/overview/__tests__/route.test.ts && pnpm --dir enterprise --filter @agenticx/app-web-portal exec vitest run src/lib/__tests__/session-disabled.test.ts && pnpm --dir enterprise --filter @agenticx/iam-core exec vitest run src/__tests__/scope-registry.test.ts src/repos/__tests__/privilege-guard.test.ts`

## 8. 回滚方式

本规划全部为新增离线测试文件（§9 清单均为新建文件，无既有文件修改）：删除这些新增测试文件即回滚，§5.4 已无生产逻辑改动、不产生配置或数据变更。若实施时改为向既有测试文件追加用例（须先征得同意并登记路径），回滚为还原该既有文件的对应改动并保留停报告警记录。无数据写入、无配置开关、无导入脚本需撤销；真实交付环境部分未在本轮执行，不存在环境侧回滚对象。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/admin-console/src/app/api/admin/iam/bulk-import/__tests__/route.test.ts
enterprise/apps/admin-console/src/app/api/admin/departments/__tests__/route.test.ts
enterprise/apps/admin-console/src/app/api/admin/departments/[id]/__tests__/route.test.ts
enterprise/apps/admin-console/src/app/api/admin/users/[id]/__tests__/route.test.ts
enterprise/apps/admin-console/src/app/api/admin/roles/__tests__/route.test.ts
enterprise/apps/admin-console/src/app/api/admin/roles/[id]/__tests__/route.test.ts
enterprise/packages/iam-core/src/__tests__/scope-registry.test.ts
enterprise/apps/web-portal/src/lib/__tests__/session-disabled.test.ts
```

精确路径说明：本节全为测试文件（新建），不含任何生产文件。`session-disabled.test.ts` 若实施时落入既有会话测试文件替代新文件，须先向用户确认并改本节路径。红灯指向生产行为时按 §5.4 停报，不得借测试改权限过滤或登录逻辑。

- 不得碰的文件或函数：`enterprise/features/iam/**` 全部（内存实现只作反面参照）、`enterprise/packages/iam-core/src/repos/**` 生产文件与 `scope-registry.ts` 本体、`enterprise/apps/admin-console/src/app/api/admin/departments/**`、`users/[id]/route.ts`、`roles/**`、`iam/bulk-import/route.ts` 的全部生产路由与 `enterprise/apps/web-portal/src/lib/session.ts`、`auth-runtime.ts` 的登录/会话生产逻辑（只测试不改码，尤其禁止据桩测试更改 scope 过滤与登录校验）、UsersTable/组织页面组件、`.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`、`.rdflow/` 台账。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

# ed-052-model-rollout

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `f4e1037b99d2b07b453dd0e0b9b3520f8f723386`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

新旧模型按部门队列灰度切换、且回滚只改队列分配不改代码：两个同级部门队列的可见模型集与部门默认模型分别钉住新版与旧版，普通用户请求只在转发前按实时可见集校验、网关按显式供应商头与模型名路由，两队列的同一轮实测响应在审计行与目标推理记录中分别命中新版与旧版真实模型。

## 2. 根因与证据

对应主规划差距 **G-04**（目标环境依赖与模型调用待实证）与子规划清单「ED-052 | WT06 | G-04 | W2」（主规划第 8 节 W2 行）。口径来源以复核为准：`../wave0/06-review.md` 第 3 行「052 对象是新旧模型灰度切换，不是技能包；从模型路由和实际响应核对版本，不强制百分比分桶，不依赖 113」，优先于 `../wave0/06.md` 第 8 行的旧表述（该行以能力包版本注释与百分比放量立论、把同技能双版本共存当场景、并挂 ED-113 依赖，三处均被复核推翻，本规划不采）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 门户可见集是级联有效集：先按部门祖先链收窄（`computeEffectiveDeptAllowed`），再与用户已存分配取交（`computeEffectiveUserAllowed`）；无部门时有效集为全部启用模型。灰度队列的隔离面就是这一层：队列部门的有效集只含本队列版本时，另一版本对队列用户不可见 | `enterprise/apps/web-portal/src/lib/admin-providers-reader.ts`：`listAvailableModelsForUser()` | 167–210 |
| 部门默认是独立落盘字段且按叶到根解析：`readDeptDefaultModelForUser()` 取祖先链各部门已存默认，`resolveDeptDefaultModel()` 从叶起返回第一个仍在该用户有效集内的默认，叶默认被裁剪时回落父级、全被裁剪返回 `null`。同级两部门各存不同默认互不影响（解析只读本链祖先）——这是无分桶键的队列切换杠杆 | `enterprise/apps/admin-console/src/lib/dept-default-model.ts`：`resolveDeptDefaultModel()`；reader：`readDeptDefaultModelForUser()` | ts 2–11；reader 290–314 |
| 部门保存已带默认校验：`applyDeptModelSave()` 先裁剪保存集，非空默认不在保存集内抛 `DEFAULT_NOT_ALLOWED` 且不写库；默认未传则保留已存值（不在新保存集则删）、传空删默认。后台 `PUT /api/admin/departments/:id/models`（权限 `dept:update`）以同一入口更新分配与默认，响应回 `modelIds/prunedModelIds/defaultModelId` | `enterprise/apps/admin-console/src/lib/db-stores/postgresql/dept-models-store.ts`：`applyDeptModelSave()`、`DEFAULT_NOT_ALLOWED`；`enterprise/apps/admin-console/src/app/api/admin/departments/[id]/models/route.ts`：`PUT` | store 118–164；route PUT 与 37–49 |
| 门户消费默认的方式：`GET /api/me/models` 返回 `{ models, deptDefaultModelId }`；`WorkspaceShell` 在会话模型未选定时以该默认确定 `activeModel`，`MachiChatView` 同口径。用户仍可从可见集改选其他模型——默认是队列初始值，不是可见性强制（强制面见下一行） | `enterprise/apps/web-portal/src/app/api/me/models/route.ts`；`enterprise/apps/web-portal/src/components/WorkspaceShell.tsx`、`MachiChatView.tsx` | me-models 14–21；Shell 99–118；ChatView 567–620 |
| 转发前实时复核可见性：聊天入口对带 `/` 的模型名重新取实时有效集（不信客户端缓存），未命中返回 `403` 且 `error.code="40301"` 不转发；命中时拆出供应商段写入请求头 `x-agenticx-provider` 并把 body 模型改写为纯模型名。队列隔离在请求时刻生效：切换后旧页面缓存的另一版本请求也过不了这一关 | `enterprise/apps/web-portal/src/app/api/chat/completions/route.ts`：可见性校验段、网关请求头组装段 | 257–281（40301 在 266）；请求头段其后 |
| 网关路由无队列概念、只认模型与供应商：`ResolveByModel(modelName, explicitProvider)` 按「供应商+模型同名优先、模型名唯一命中次之、多供应商同名取默认启用」解析，`explicitProvider` 来自门户写的 `x-agenticx-provider` 头；路由决策 `decider.Decide(r, req.Model)` 后审计 `chat_call` 行落 `provider/route/model` 与 `digest.prompt_hash`。灰度差异因此只能来自门户侧的有效集/默认与请求里显式携带的模型，网关侧无按部门改路的现成面 | `enterprise/apps/gateway/internal/runtimeconfig/runtimeconfig.go`：`ResolveByModel()`；`enterprise/apps/gateway/internal/server/server.go`：`Decide` 调用与 `chat_call` 审计；`audit/writer.go`：`Digest.PromptHash` | runtimeconfig 226–236；server 842、1089–1108；writer 120 |
| 虚拟模型机制存在但不是队列灰度：快照按租户存逻辑名与目标列表（`Model{TenantID, Name, Targets}`），`Loader.Plan(tenantID, name, available)` 在最低可用优先级层内按 `Weight` 每请求独立加权抽样（权重小于 1 按 0、总权重 0 时均匀抽），随机源以当前时间播种；服务端每请求经 `admitVirtual` 抽一次并把计划带入执行上下文避免二次抽样。同一用户连续请求可在同层目标间漂移，且作用域是租户而非部门——拿它当灰度会得到不可复现的随机分布，不是队列切换 | `enterprise/apps/gateway/internal/virtualmodel/plan.go`：`Plan()`、`weightedSample()`；`loader.go`：`Plan()`、`New` 播种处；`server/virtual_quota.go`：`admitVirtual()` | plan 31–60、132–160；loader 49、151–167；virtual_quota 28–40 |
| 虚拟模型门户可见条件是双侧全含：`readEnabledVirtualModels()` 只读本租户启用行，`listAvailableModelsForUser` 仅当逻辑名全部目标都在该用户有效集内才把虚拟行加入可见集（`provider: "virtual"`、`isDefault: false`）。虚拟名本身不携带队列版本信息，不能表达「A 队列见新版、B 队列见旧版」 | reader：`readEnabledVirtualModels()`、`targetVisible()`、虚拟行组装段 | 210–224、234–248、250–278 |
| 能力包版本注释是技能分发面而非模型路由面：`enterprise/packages/db-schema/src/schema/capability-packs.ts:31` 的「固定版本分发；灰度与回滚等有真实需求再引入」与 `:115` 的 `assignmentKey` 讲的是能力包按范围整包分配。复核已定性：与本项无关，不得以其为锚点设计模型灰度，也不得据此认定模型侧已有灰度实体 | `enterprise/packages/db-schema/src/schema/capability-packs.ts` | 31、115 |
| 现有单测已覆盖零件、无队列级闭环：`resolveDeptDefaultModel` 四例（叶命中、裁剪回落父级、归零、跳空白）、`dept-models-store.test.ts` 的裁剪与默认归零、有效集级联、`admin-providers-reader.test.ts`、门户模型访问拦截 `model-access.test.ts`、网关 `ResolveByModel` 五例与虚拟 `Plan`。缺：两同级队列有效集/默认隔离、默认不在保存集时不写库的保存层断言、切换后旧缓存请求被聊天入口拦截的队列场景、两队列实际响应命中不同真实模型的实测脚本 | 上列各测试文件对应测试函数 | 见第 6 节逐条引用 |

缺口归纳：产品侧已具备部门级分配、部门默认、实时可见复核、网关显式供应商路由四件套，缺的不是机制而是队列级证据——同一时刻两队列分别钉住新旧版并各自实际响应的可复核记录、以及切回旧版的回滚复验。百分比随机抽样（虚拟模型权重面）与队列切换是两种不同语义，前者在本规划中明确不用。**本轮验收假设**：以隔离环境种子预置的两个同级部门充当新版/旧版两队列，只验证钉版、切换与回滚机制在该分组上成立；该分组是验收脚手架，不代表已验证任何真实组织分域、流量比例或生产灰度结果，真实灰度上线另行授权与观测。

## 3. In scope / Out of scope

### In scope

- 离线队列级测试（三组既有测试文件追加用例，不新开产品入口）：同级两部门有效集与默认隔离、默认不在保存集时保存层拒绝且不写库、聊天入口对已切换队列的另一版本请求返回 40301。
- 新增授权实测脚本 `enterprise/scripts/e2e-model-rollout.ts`，双模式定死：默认模式只读核验（操作员在隔离环境经既有操作面完成钉版/切换/恢复，脚本不代管管理员登录、不写任何部门）；自动化夹具模式（独立显式授权后才可触发写路径，见 §5.2 写入前检查与 finally 恢复语义）在隔离可丢弃测试租户完成一轮「快照 → 钉版 → 双队列实测 → 回滚复验 → 恢复回读」，证据为每队列网关审计行 + 目标推理增量记录双命中（形状同 ED-051 正证据口径）。两模式均不触碰真实账号与非隔离租户；两队列部门分组为本轮验收假设（见 §2）。
- 条件性最小产品修正（仅当新增离线用例红灯指向具体层时启用，见 §5.4）：按红灯层只改对应单个函数，既有断言不动。

### Out of scope

- 百分比放量与随机分桶：不按比例切流量、不引入分桶键；虚拟模型权重抽样机制不验、不改、不作灰度手段（待确认项 A 见 §5.4）。
- 技能/能力包灰度（`capability-packs` 版本面）：与模型版本切换无关，不验、不改。
- 网关按部门/用户改路、按租户以外的维度路由：`ResolveByModel` 与决策逻辑不改；队列差异由门户有效集与请求显式模型承载（待确认项 B 见 §5.4）。
- 同名模型背后偷换版本（同一供应商同一模型名、仅端点内容升级）：审计 `model` 字段无法区分版本时只认目标推理记录一侧证据，端点侧版本标识字段属待确认项 C。
- 后台界面改版：分配与默认的既有编辑面（`visible-models-editor.tsx`）可完成钉版操作，不改 UI；是否需要「一键切换队列」按钮属待确认项 D。
- 主规划第 3.2 节非目标相关条目：不改无关默认值、不复制外部资产、不自动提交/推送/合并/部署、不以 httptest 替身或合成样本冒充授权实测、不触碰真实账号凭据（预置账号口令只经环境变量）。

## 4. 契约引用

实现主规划 **C-01** 与 **C-03**，字段原样照抄；不实现 C-02（跨端任务记录属联验轮次）。

- **C-01 交付记录**：`.rdflow/local/enterprise-delivery/ED-052/<完整提交SHA>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失、证据源缺失或无匹配记录记 `blocked`，断言不符记 `failed`，仅独立复跑退出 0、无必测跳过且证据齐全才可记 `passed`；重测保留旧记录、不覆写。离线测试通过或脚本合成样本通过都只是局部条件，整项 `passed` 须完成判定串联命令退出 0 且独立验收人核对两队列审计记录来源与同一轮关系（见 §7.1）。
- **C-03 目标环境**：同目录旁 `environment.json`，字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录；缺实际执行环境记 `blocked`；不得存凭据或原始业务数据。`runtime_ref` 只写隔离租户脱敏别名（例如 `ed052-isolated-<env>`）。
- **冻结接口字段（只读不改名）**：
  - 部门分配读写：`GET /api/admin/departments/:id/models`（权限 `dept:read`）→ `data` 含 `modelIds`（该部门显式集）、`parentAllowedIds`、`prunedModelIds`、`defaultModelId`；`PUT` 同路径（权限 `dept:update`）请求体 `{ modelIds: string[], defaultModelId?: string }`，`defaultModelId` 缺省保留、空串删默认、非空须在裁剪后保存集内否则报错不写库。回滚快照以 GET 返回的显式集为准，不得以门户有效集冒充显式集（ED-051 已证两口径不等价）。
  - 门户有效集与默认：`GET /api/me/models` → `data: { models, deptDefaultModelId }`，模型行 `id` 为 `<provider>/<model>`（虚拟行 `provider` 为 `"virtual"`、`isDefault` 恒假，灰度对禁用此形态）。
  - 聊天调用：`POST /api/chat/completions`，`model` 为 `<provider>/<model>`；不可见时 `403` 且 `error.code="40301"`；转发网关写头 `x-agenticx-provider=<providerId>` 与 `x-agenticx-trace-id=<traceId>`，body 模型改写为纯模型名。
  - 网关审计行（正证据 A）：`chat_call` 行关键字段 `trace_id,provider,model,route,digest.prompt_hash`，`digest.prompt_hash` 定义同 ED-051（blake2b-256 十六进制）。灰度断言看 `provider+model` 是否等于该队列钉版的供应商/模型名，逻辑名或虚拟名命中不计。
  - 目标推理记录（正证据 B）：`ED052_OLD_TARGET_INFERENCE_LOG_PATH`、`ED052_NEW_TARGET_INFERENCE_LOG_PATH` 两份增量导出，每行至少含 `model`（与期望真实模型名相等）、`prompt_hash`（与同请求审计行相等）、`ts`（RFC3339，落入请求时间窗）；脚本每次调用前记录两份文件字节偏移，只认偏移之后新增行（口径同 ED-051），事后批量快照记 `blocked`。
  - mock 标记（失败信号）：非流式「（开发模式 mock 回复，未配置真实模型 Key）」、流式「（mock 流式）」，出现即该队列段失败（退出 1），不计任何通过分。
  - 证据包绑定形状（`verify` 输入，字段定死）：根级 `round_ref`（非空）、`commit`（40 位小写十六进制完整 SHA）；`phases.{pre,cohort,rollback,restored}` 每阶段必须自带非空 `round_ref` 与完整 `commit` 且与根逐字相等，并带 `captured_at`（带时区偏移 RFC3339）、`dept_refs{A,B}`（两脱敏别名非空、阶段内互不相同、四阶段取值稳定）、`depts{A,B}` 快照（`modelIds` 字符串数组 + `defaultModelId` 字符串或 null）。队列证据行形状为 `{audit:{provider,model,trace_id,prompt_hash,ts}, target:{model,prompt_hash,trace_id,ts}}`；审计与目标须同 `trace_id` 且同 `prompt_hash`（同一条关联），两 `ts` 均须落在该阶段观察窗内（cohort 窗为 `[pre.captured_at, cohort.captured_at]`，rollback 窗为 `[cohort.captured_at, rollback.captured_at]`，端点含界）。四阶段任一缺失、字段缺失、轮次/提交不一致、部门引用冲突或漂移记 `blocked`（混轮）；同一证据记录（供应商+模型+trace+hash 四元组）不得在两个阶段/队列槽位重复出现，重复记 `blocked`（`evidence-reused:<槽位>`）。期望 SHA 强制绑定：`ED052_EXPECTED_COMMIT` 环境变量优先，缺省时脚本只读解析当前仓库 HEAD（失败记 `blocked`），根与各阶段 `commit` 必须与之逐字相等。回滚阶段 B 的快照必须与 cohort 阶段 B 逐字相等（保持旧版钉住），且 rollback 须含 A、B 两队列证据；恢复阶段两部门快照须与 pre 阶段逐字相等（`modelIds` 顺序敏感，不排序归一）。混轮与缺失一律 `blocked`，不得以其余阶段通过抵扣。

## 5. 改动清单

### 5.1 离线队列级测试（既有文件追加用例，零产品代码改动）

- 位置一：`enterprise/apps/admin-console/src/lib/__tests__/dept-models-store.test.ts` 追加「默认不在保存集时拒绝且不写库」用例，装配镜像该文件既有 mock 链（`getIamDb` select/delete/insert 桩、`listAllEnabledModelIds` 桩、`listAllAssignments` 桩、祖先链桩）。
- 位置二：`enterprise/apps/web-portal/src/lib/__tests__/admin-providers-reader.test.ts` 追加「同级两队列有效集与默认隔离」用例，装配镜像该文件既有读者装配（供应商行、部门祖先链、用户分配映射与部门默认行桩）。
- 位置三：`enterprise/apps/web-portal/src/app/api/chat/completions/__tests__/model-access.test.ts` 追加「已切换队列请求另一版本被 40301 拦截」用例，装配镜像该文件既有 handler 测试（会话桩、有效集桩、转发桩）。
- 改之前：零件级用例齐全，但无「两队列并存钉版」与「切换后旧缓存请求受阻」的队列场景；默认校验只在保存函数注释层存在（§2 表），保存层无拒绝断言。
- 改之后（伪代码，实施时按此结构落地）：

```ts
// dept-models-store.test.ts: 保存集 [a/old] 下请求 defaultModelId="a/new" ->
//   await expect(applyDeptModelSave("dept-a", ["a/old"], "a/new")).rejects.toThrow("default model is not in the department allow-list")
//   且 insert/delete 桩均未被调用 (不写库)

// admin-providers-reader.test.ts: 两同级部门 dept-a/dept-b, 祖先链各为本部门;
//   部门显式集 dept-a=["p/new"] 默认 "p/new", dept-b=["p/old"] 默认 "p/old";
//   用户 A 属 dept-a 无显式用户分配 -> listAvailableModelsForUser(A) 只含 p/new 且 readDeptDefaultModelForUser(A)==="p/new";
//   用户 B 属 dept-b 同理只含 p/old 且默认==="p/old"; 断言 A 的有效集不含 p/old、B 的不含 p/new.

// model-access.test.ts: 有效集桩只含 "p/new" 时以 model="p/old" 调聊天 handler ->
//   响应 403 且 error.code==="40301", 转发桩未被调用.
```

- 为什么这样改：三层各钉一个队列不变量（保存拒绝、有效集隔离、请求时刻复核），全部复用既有用例装配，不引入新夹具、不假定任何未落地字段。

### 5.2 `enterprise/scripts/e2e-model-rollout.ts`（新增授权实测脚本）

- 位置：新文件顶层 `main()` + `snapshotDept()`、`pinQueue()`、`verifyQueue()`、`rollbackQueue()`、`restoreBoth()`、`verifyTests()`、`fixtureSafetyCheck()`；开关 `--step all|verify|rollback|verify-tests|fixture-safety-check`。模式定死：`verify` 为默认只读模式（不持管理员登录、不写部门）；`all` 为自动化夹具模式（独立显式授权门见下）；**无单独 `pin` 步骤**——禁止单独执行钉版段而遗留队列状态，任何脚本写路径都必须同轮进入 `restoreBoth()` 的 finally 恢复。`fixture-safety-check` 与 `verify-tests` 纯离线独立可跑，不校验租户引用、不登录、不写任何部门。
- 改之前：无脚本能证明「同刻两队列的实际响应分别命中新旧真实模型、且切回后响应随之改变」；ED-051 脚本只验单模型可见与调用，不做队列切换与回滚。
- 改之后（伪代码，实施时按此结构落地）：

```ts
const REQUIRED_ENV = [
  "ED052_TENANT_REF", // 必须匹配 ^ed052-isolated-[a-z0-9-]+$ 否则退出 2
  "ED052_NEW_PROVIDER_ID", "ED052_NEW_MODEL_ID", // NEW_MODEL_ID 形如 <provider>/<model>, 前缀须等于 NEW_PROVIDER_ID 且不得为 virtual
  "ED052_OLD_PROVIDER_ID", "ED052_OLD_MODEL_ID",
  "ED052_DEPT_A_ID", "ED052_DEPT_B_ID", // 同级两队列部门 (种子预置), A 钉新版 B 钉旧版
  "ED052_USER_A_EMAIL", "ED052_USER_A_PASSWORD", // A 属 DEPT_A 的预置账号
  "ED052_USER_B_EMAIL", "ED052_USER_B_PASSWORD",
  "ED052_GATEWAY_AUDIT_DIR", "ED052_OLD_TARGET_INFERENCE_LOG_PATH", "ED052_NEW_TARGET_INFERENCE_LOG_PATH",
  "ED052_FIXTURE_AUTHORIZATION_REF", // 仅 --step all 夹具模式必填: 独立于脚本作者的显式授权别名 (登记号), 空或缺失在任何写入前退出 2
] as const;
// 守卫: 新旧模型 id 不得相等、不得缺 "/"、供应商段不得为 "virtual";
//       A/B 邮箱不得命中已知开发管理员名单 (同 ED-051 守卫口径); 任一命中退出 2.
// 登录分模式: 本轮实施构建只实现只读证据核对 —— verify 不登录任何账号、不复用会话、不发业务调用,
//   只读取 ED052_EVIDENCE_PATH 指向的同轮脱敏证据包 (四阶段形状见 §7.1) 并逐阶段复核;
//   all 夹具写路径在本轮构建中一律 blocked (退出 2, 文案注明未授权/未实现), 不以任何口令或会话执行写入.
//   优先路径: 操作员在隔离环境经既有操作面 (后台部门编辑面) 完成钉版/切换/恢复并导出同轮脱敏证据,
//   再以 verify 只读模式复核; 夹具写路径须独立显式授权另行建设, 不是默认路径, 也不是本判定命令的末段.

// 写入前检查 (all 模式, 任一不过在任何 PUT 之前退出 2, 零写入):
//   ① ED052_FIXTURE_AUTHORIZATION_REF 非空 (独立显式授权登记别名);
//   ② ED052_DEPT_A_ID !== ED052_DEPT_B_ID 且两者非空, 新旧模型 id 合法且不相等 (守卫同上);
//   ③ snapshotDept 对两部门 GET 均成功且字段完整 (modelIds 为字符串数组、defaultModelId 键存在可为 null),
//      两份快照先全部到手才允许第一次 PUT —— 原快照可完整恢复是写前置条件, 不是写后补救;
//   ④ 租户引用合规式且为一次性隔离环境标记 (ED052_TENANT_REF 同上正则).
// snapshotDept: 以 admin GET 两队列部门 models, 缓存 {modelIds, defaultModelId} 显式快照 (恢复唯一依据).
// pinQueue: 仅在 all 模式且上述检查全过后 PUT deptA {modelIds:[NEW], defaultModelId:NEW}、deptB {modelIds:[OLD], defaultModelId:OLD};
//   任一保存失败/被裁剪 (saved 不含期望 id 或 defaultModelId 不符) 记原错误并进入 finally 恢复, 不继续后续实测段.
// verifyQueue(队列): 只读复核证据包中该队列对应阶段的脱敏记录 —— 快照断言 deptDefaultModelId===钉版 id
//   且显式集含钉版、不含另一版; 审计行 provider/model 等于钉版三元组且 prompt_hash 与同轮目标增量行
//   的 model+prompt_hash+ts 全等; mock 标记出现 -> 退出 1; 缺阶段/缺审计/缺目标行 -> 退出 2.
//   四阶段 (切换前/分组/回滚/恢复) 各自带 round_ref+commit 并与根一致 (期望 SHA 缺省只读当前 HEAD),
//   dept_refs 两别名阶段内互异且四阶段稳定, 审计/目标同 trace 同 hash 且 ts 落在阶段观察窗内,
//   同一证据记录不得跨槽位复用, rollback.B 快照须保持 cohort.B, restored 与 pre 逐字相等 (顺序敏感).
//   单次当前查询不计任何阶段; 缺失或混轮一律 blocked.
// rollbackQueue: PUT deptA {modelIds:[OLD], defaultModelId:OLD} 后再 verifyQueue(A) 断言响应命中旧版.
//
// finally 恢复语义 (all 模式只要发生过任一 PUT 就生效, 成功失败同规):
//   restoreBoth(): 对 deptA、deptB 分别独立尝试「按快照 PUT -> GET 回读逐字比对」, 两边互不短路:
//   一边抛错/回读不符只记该边 restore-error 继续处理另一边; 全部尝试完毕才汇总.
//   原错误不被吞: 输出首行保留 primary error (原始退出码 1/2 不变), 其后逐条列 restore-errors;
//   任一边恢复或回读失败 -> 整体退出非 0 且绝不打印 PASS, 错误文案含 RESTORE_FAILED 与部门别名.
//   verify 只读模式不写部门, 无 restoreBoth 义务; 其失败直接退出并指出由获授权操作员经既有操作面恢复.
//
// fixtureSafetyCheck(): 纯离线自检段 (内存假实现, 不登录不写部门不读环境).
//   语义定死: 内部模拟的每条被测流程必须断言其自身返回非零退出码 (模拟失败就得真失败),
//   外层自检仅当这些非零断言、恢复尝试计数与错误保留全符预期时才退出 0;
//   任一模拟流程返回 0 或外层断言不符都使自检退出非零. 以可注入假 restore 函数复现三类中途失败并断言:
//   ① 第二部门钉版失败时两边恢复均被尝试且原错误保留; ② 一边恢复失败时另一边仍被尝试且整体非零、无 PASS 行;
//   ③ 无授权别名或两部门相同于写入前被拒、假写计数为 0.
// verifyTests: 以 --dir enterprise 子进程跑 §7 离线四文件 vitest 并逐文件核对必测标题 status==="passed"
//   (口径同 ED-051 verify-tests); 缺文件/缺用例/skip 退出 2, 子命令非零透传原退出码.
```

失败码定死：任一队列断言不符（有效集串扰、默认不符、审计命中错误版本、mock 标记）退出 1；环境或证据源缺失（租户引用不合规式、登录失败、无匹配审计/目标增量行、快照不完整、未获夹具授权）退出 2；恢复任一边失败在原码基础上文案追加 `RESTORE_FAILED` 且保持非零。全部段通过、两边恢复回读均与快照逐字相等后才打印 PASS 行退出 0。脚本只写隔离租户两队列部门，无单独 pin 入口，恢复完成前不得报通过；部分写入同样走 `restoreBoth()` 全量尝试，不存在「写了一半就停手」的退出形态。

### 5.3 条件性最小产品修正（默认不触发）

- 位置（仅红灯点名时）：`readDeptDefaultModelForUser()`（reader 290 起）、`applyDeptModelSave()`（store 118 起）、聊天可见复核段（route 257 起）三处之一，与红灯层一一对应。
- 触发条件（先跑 §5.1 用例再定）：同级队列默认串扰红灯才许改默认解析的链键选取；默认越界写入红灯才许补保存层拒绝；旧缓存请求漏拦红灯才许补聊天复核的模型段校验。无红灯不动任何生产文件，不预写「顺手优化」。
- 改之后（意图伪代码，仅触发时落地）：

```ts
// 默认解析触发时: 默认候选行只允许 assignmentKey 命中本用户祖先链 dept:<id> 键,
// 且返回前用该用户有效集再验一次 (resolveDeptDefaultModel 已有此验, 缺口只可能在候选行选取).
// 保存拒绝触发时: requested 默认非空且不在 clipToAllowed 后 saved 内 -> 抛 DEFAULT_NOT_ALLOWED 且零写库 (与现注释口径一致).
// 聊天复核触发时: model 含 "/" 时以实时有效集全 id 匹配为准入, 未命中即 40301 且不组装转发头.
```

### 5.4 待确认的架构级变更（本规划不实施、不预埋）

- **待确认 A（Sticky 百分比灰度）**：若验收口径要求同一逻辑模型名下按比例自动切流，须在虚拟模型面新增按部门/用户确定的分桶键、把快照作用域从租户扩到队列、并让审计落实际命中模型——属跨栈架构变更，另立规划定口径后实施，本规划以队列钉版覆盖「新旧并存可验证切换」。
- **待确认 B（隔离强制面）**：本规划冻结「分配强制隔离」（队列有效集只含本版、另一版请求 40301）；若口径改为「双版都可见、仅默认不同」，则 §5.1 位置三与 §6 FR-3 的 40301 断言须改为默认断言，实施前须确认。
- **待确认 C（版本对形态）**：灰度对须为两个可区分模型 id（不同供应商段或不同模型段）；若新旧版同名同供应商仅端点内容不同，审计 `model` 不可分，须先确认端点侧可核对的版本标识再定证据形状。
- **待确认 D（切换操作面）**：队列钉版与回滚当前经既有部门编辑接口完成；是否需要后台「队列一键切换」专用入口属产品扩展，确认后另立项，本规划脚本直调既有接口。

## 6. FR / NFR / AC

- **FR-1**：两同级部门队列有效集与默认隔离。WHEN dept-a 显式集与默认钉新版、dept-b 钉旧版，THEN A 用户有效集只含新版且 `deptDefaultModelId` 为新版、B 用户只含旧版且默认旧版，互不串扰。
  - AC-1.1：`enterprise/apps/web-portal/src/lib/__tests__/admin-providers-reader.test.ts::两同级队列有效集与默认隔离` 断言 A 的 `listAvailableModelsForUser` 结果 id 集合等于仅新版、`readDeptDefaultModelForUser` 等于新版 id；B 镜像断言旧版；并断言两集合交集不含任一版本 id（既有用例装配镜像，构造数据为上列钉版桩）。
- **FR-2**：钉版保存的默认合法性。WHEN 请求保存的默认不在裁剪后保存集内，THEN 保存层报错且零写库；合法默认落库后读回一致，默认传空删除既有默认。
  - AC-2.1：`enterprise/apps/admin-console/src/lib/__tests__/dept-models-store.test.ts::applyDeptModelSave rejects default outside saved set without writing` 断言抛错文案含 `default model is not in the department allow-list` 且 insert/delete 桩零调用；`enterprise/apps/admin-console/src/lib/__tests__/dept-models-store.test.ts::applyDeptModelSave persists valid default and clears on empty` 断言合法默认写入后 `getDeptDefaultModel` 读回同值、空串后读回 `null`。
- **FR-3**：切换后实时复核拦截。WHEN 队列已钉新版而请求携带旧版模型名（旧缓存口径），THEN 聊天入口返回 `403` 与 `40301` 且不转发网关；携带本版模型则通过可见关口进入转发。
  - AC-3.1：`enterprise/apps/web-portal/src/app/api/chat/completions/__tests__/model-access.test.ts::队列已切换时旧版请求返回 40301 且不转发` 断言响应状态 403、`error.code==="40301"`、转发桩零调用；同文件既有可见通过用例保持不动作为本版放行对照。
- **FR-4**：双队列实际响应分别命中钉版真实模型（授权实测）。WHEN 隔离租户两队列分别钉新旧版，THEN 每队列以其 `deptDefaultModelId` 为请求模型发一轮调用，审计行 `provider/model` 与目标增量行分别命中本队列版本，双证据同属一轮请求且提示互不相同。
  - AC-4.1：`enterprise/scripts/e2e-model-rollout.ts` 经 `verifyQueue` 段断言：A 段审计行 `provider/model` 等于新版三元组、B 段等于旧版三元组，两段 `prompt_hash` 互不相同、各自命中偏移之后新增的目标增量行（新版日志含 A 行、旧版日志含 B 行）；任一段命中另一版本即退出 1，缺任一证据退出 2（可执行命令见第 7 节，环境变量守卫同 §5.2）。
  - AC-4.2：`enterprise/scripts/e2e-model-rollout.ts` 的 `--step fixture-safety-check` 证据段以合法正例包（四阶段自带轮次/提交/部门引用、同窗同 trace 证据）断言 `passed`，并对十个单字段变异逐一断言单一原因：阶段轮次不一致→`blocked`/`phase-round-mismatch:rollback`、阶段提交不一致→`blocked`/`phase-commit-mismatch:rollback`、根提交与期望不一致→`blocked`/`commit-mismatch:`、部门引用同值→`blocked`/`dept-ref-collision:cohort`、部门引用漂移→`blocked`/`dept-ref-drift:rollback`、目标时间出窗→`failed`/`target-outside-window:cohort.A`、审计目标 trace 不一致→`failed`/`trace-mismatch:cohort.A`、跨槽复用证据→`blocked`/`evidence-reused:rollback.A`、回滚 B 快照被改→`failed`/`rollback-b-not-preserved`、恢复顺序不同→`failed`/`restore-mismatch:A`；每例 `reasons` 长度恒为 1（不靠其他错误挡住）。可执行命令：`pnpm --dir enterprise exec tsx scripts/e2e-model-rollout.ts --step fixture-safety-check`。
- **FR-5**：回滚切换同一轮复验，且失败路径不留残留状态。优先路径为只读模式：获授权操作员在隔离环境经既有操作面把新版队列改钉旧版后，脚本 `verify` 只读复验该队列默认/有效集变为旧版、新一轮实际响应命中旧版真实模型。WHEN 采用自动化夹具模式（独立显式授权、写入前检查全过），THEN `rollbackQueue` 段断言回滚后默认与响应版本，随后 finally 对两部门分别尝试快照恢复并回读逐字比对，两边失败互不短路、原错误不被吞；任一边恢复失败禁止报 PASS。不存在单独 `pin` 步骤，任何写路径同轮必达恢复段。
  - AC-5.1：`enterprise/scripts/e2e-model-rollout.ts` 以 `--step all`（夹具授权别名齐备时）的 `rollbackQueue` 段断言回滚后该队列 `deptDefaultModelId` 为旧版、审计+目标双行命中旧版，随后恢复回读的 `modelIds/defaultModelId` 与运行前快照逐字相等（顺序敏感、不排序归一；命令与退出码口径同 AC-4.1；回滚段失败禁止报 PASS）。只读路径以 `--step verify` 在操作员完成切换后复跑同一组队列断言，脚本不执行任何 PUT。
  - AC-5.2：`enterprise/scripts/e2e-model-rollout.ts` 的 `--step fixture-safety-check` 纯离线段以内存假实现断言中途失败恢复：第二个部门钉版抛错时 `restoreBoth` 对两部门的尝试计数均为 1、输出保留原错误且无 PASS 行、进程退出非 0；可执行命令：`pnpm --dir enterprise exec tsx scripts/e2e-model-rollout.ts --step fixture-safety-check`（不读环境变量、不登录、退出 0 表示自检断言全过）。
  - AC-5.3：`enterprise/scripts/e2e-model-rollout.ts` 的 `--step fixture-safety-check` 断言恢复失败不短路：deptB 恢复假实现抛错时 deptA 恢复仍被尝试且回读结果被报告、整体退出非 0 且输出含 `RESTORE_FAILED` 与 deptB 别名；无授权别名及两部门相同两种入参下假写计数恒为 0（命令同 AC-5.2）。
- **FR-6**：虚拟逻辑名不冒充灰度版本对。WHEN 目标集合含任一目标不在用户有效集内，THEN 该虚拟行不出现在可见集；脚本入参为无 `/` 或供应商段为 `virtual` 的模型 id 时直接阻断，不进入任何钉版或调用段。
  - AC-6.1：`enterprise/apps/web-portal/src/lib/__tests__/admin-providers-reader.test.ts::虚拟模型任一目标不可见时整体隐藏` 断言双目标虚拟名在一目标被有效集排除时不出现于 `listAvailableModelsForUser` 结果。
  - AC-6.2：`enterprise/scripts/e2e-model-rollout.ts` 以 `ED052_NEW_MODEL_ID=virt` 运行 `--step verify` 断言退出 2 且输出含守卫原因、无任何部门写调用（可执行命令：`ED052_NEW_MODEL_ID=virt pnpm --dir enterprise exec tsx scripts/e2e-model-rollout.ts --step verify`，其余必填环境变量齐备时只验守卫触发）；`--step pin` 不存在，传入时脚本以退出 2 拒绝并提示改用只读 `verify` 或授权夹具 `all`。

- **NFR-1**：离线与实测分账。离线用例全绿只证明队列逻辑不变量，从不单独构成整项完成；整项完成判定必须串联离线命令与授权实测脚本（§7.1），任一环非零即不通过，实测证据源缺失记 `blocked`。
  - AC-NFR1.1：`enterprise/scripts/e2e-model-rollout.ts` 的 `verifyTests` 段逐文件核对 §7 离线四文件的必测标题均有 `passed` 事件且无 `skip`，缺一退出 2；无必测用例被执行时整链不得退出 0。

## 7. 测试命令

运行前准备：离线部分只需仓库根与既有依赖（`enterprise/` 下 pnpm 工作区已装），不需账号、网络或集群；实测部分须在已授权隔离环境备齐 §5.2 环境变量（预置账号、两份目标增量日志、网关审计目录；夹具授权别名仅 `--step all` 模式必填，只读 `verify` 模式不需要管理员登录与该别名），本规划起草阶段不执行实测命令。离线四文件与脚本只经下列命令运行：

```bash
pnpm --dir enterprise --filter @agenticx/app-admin-console exec vitest run src/lib/__tests__/dept-models-store.test.ts src/lib/__tests__/dept-default-model.test.ts
pnpm --dir enterprise --filter @agenticx/app-web-portal exec vitest run src/lib/__tests__/admin-providers-reader.test.ts src/app/api/chat/completions/__tests__/model-access.test.ts
pnpm --dir enterprise exec tsx scripts/e2e-model-rollout.ts --step fixture-safety-check
```

三条离线命令均从仓库根执行并显式指定 `--dir enterprise`（工作区根在 `enterprise/`，不带该参数时 filter 解析落点错误）；第三条为失败路径自检段，只用内存假实现断言恢复语义，不读环境变量、不登录、不写部门。

### 7.1 完成判定

串联四段缺一不可：两组离线 vitest、失败路径自检段、只读证据核对段。**末段默认只读 `verify`，不默认执行任何写入的 `all`**：夹具模式 `--step all` 仅在独立显式授权后由获授权操作员另行触发，本判定命令不包含它；本轮实施构建中未实现登录与写入入口，`all` 一律 `blocked`（见 §5.2）。`verify` 只读取同一轮脱敏证据包并逐阶段复核，证据包以同一 `round_ref` 串联四个阶段（每阶段自带 `round_ref/commit/dept_refs` 并与根一致，形状见 §4 证据包绑定形状）、时间戳单调不减、`commit` 全程一致且强制绑定外部候选 SHA（`ED052_EXPECTED_COMMIT` 优先，缺省只读解析当前 HEAD，解析不到即 `blocked`）：①切换前现状（两队列显式快照）；②分组钉版后（A=新版、B=旧版的显式快照/默认与各队列审计+目标增量行）；③回滚后（A 改钉旧版的快照与其实测行，B 保持 cohort 的快照与证据）；④恢复后（两队列回读与①快照逐字相等，顺序敏感）。单次当前查询或任一时刻的状态读回不能冒充历史阶段证据，缺任一阶段、轮次/引用不一致或混轮即 `blocked`。路径由环境变量 `ED052_EVIDENCE_PATH` 传入，未设置/为空/文件不合法即退出 2。失败路径自检段的语义同理：内部模拟失败必须断言被测流程本身退出非零，外层自检仅在这些非零断言与恢复尝试计数全符预期时才退出 0，自检退出 0 不代表任何真实流程通过。

- 判定命令：`pnpm --dir enterprise --filter @agenticx/app-admin-console exec vitest run src/lib/__tests__/dept-models-store.test.ts src/lib/__tests__/dept-default-model.test.ts && pnpm --dir enterprise --filter @agenticx/app-web-portal exec vitest run src/lib/__tests__/admin-providers-reader.test.ts src/app/api/chat/completions/__tests__/model-access.test.ts && pnpm --dir enterprise exec tsx scripts/e2e-model-rollout.ts --step fixture-safety-check && ED052_EVIDENCE_PATH="$ED052_EVIDENCE_PATH" pnpm --dir enterprise exec tsx scripts/e2e-model-rollout.ts --step verify`

## 8. 回滚方式

产品面回滚即队列面回滚：把队列部门的显式集与默认经既有部门保存接口改回旧版（实测脚本的快照恢复段已把此动作做成可复跑步骤），无需发版、无需改默认配置，网关与门户代码零改动故无代码回退对象。夹具模式下任何部分写入或实测失败都经 finally 对两部门分别尝试恢复并回读，两边失败不互相短路、原错误保留在输出首位；恢复也失败时脚本保持非零退出并逐边列出 `RESTORE_FAILED`，由获授权操作员按输出的部门别名经既有操作面手工恢复后重跑只读 `verify` 确认。若实施期触发了 §5.3 条件修正，其回滚为回退对应单个函数的实施提交并保留红灯用例转绿的历史记录；实测脚本本身删除即撤销全部自动化切换能力，不影响既有手动钉版操作。

## 9. 越界边界（no-scope-creep）

```text
enterprise/scripts/e2e-model-rollout.ts
enterprise/apps/admin-console/src/lib/__tests__/dept-models-store.test.ts
enterprise/apps/admin-console/src/lib/__tests__/dept-default-model.test.ts
enterprise/apps/web-portal/src/lib/__tests__/admin-providers-reader.test.ts
enterprise/apps/web-portal/src/app/api/chat/completions/__tests__/model-access.test.ts
```

- 不得碰的文件或函数：`enterprise/apps/gateway/internal/virtualmodel/**`、`enterprise/apps/gateway/internal/runtimeconfig/**` 与网关路由/审计生产代码、`enterprise/apps/admin-console/src/lib/dept-default-model.ts` 与两份 dept-models-store 生产实现以及 `admin-providers-reader.ts` 与聊天路由生产代码（§5.3 条件修正触发并获确认前一律只读）、`enterprise/packages/db-schema/**`、`enterprise/apps/admin-console/src/components/visible-models-editor.tsx`、`.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`、`.rdflow/` 台账。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

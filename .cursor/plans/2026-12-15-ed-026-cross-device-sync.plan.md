# ED-026 跨端任务、额度与配置同步

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划基线分支 `integration/enterprise-delivery`，提交 `210983d5ef2e4738b7ea7d66ace95e215199f56b`；源码考证于 04 树提交 `e68073518eea1f77a0eaac00b2781347bd4ea3b6`（ED-074 测试补强与 ED-082 结构段均已合入），2026-12-15 退修时复核 04 树仍在该提交。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

同一企业账号在桌面发起云任务后，电脑网页与手机网页对同一会话的历史、配置与额度读数完成回显核对；回显时点与计量口径按实际同步路径分段取证，不以独立路由存在冒充跨端同步成立。

## 2. 根因与证据

对应主规划 G-03、G-04（ED-026 在 W2 的 WT04 队列；主规划第 8 节定 ED-019 后联 069、072、082，ED-062 与本条同属跨端联验面）。口径以 `../wave0/04-review.md` 第 7 行优先：同一企业账号在桌面发起云任务，电脑网页与手机网页分别核对同一会话、历史和配置，再比较额度及配置变更后的回显；比对任务、会话标识或映射，不预设必须迁到同一物理库，先验证桌面与门户是否存在真实断点。ED-078 已合入并证明托管会话的本人限定门户面（列表/详情/事件与实时进度）；本条不重复其会话面，只在其上核配置与额度两类面的同源性、同步时点与计量口径。静态考证结论：配置面大体同源、回显时点分端不同；额度面存在三套并存口径（门户摘要、桌面令牌预算、运行时按智能体计量），任何把三者说成同一数字的结论都不成立。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 模型面同源：桌面 bootstrap 与门户我的模型走同一个按用户读取器（用户/邮箱/部门），响应模型集合来源一致 | `enterprise/apps/web-portal/src/app/api/desktop/bootstrap/route.ts` 的 `GET`；`enterprise/apps/web-portal/src/app/api/me/models/route.ts` 的 `GET`（均调 `listAvailableModelsForUser`） | bootstrap 23；models 全文 |
| 桌面 bootstrap 的服务端回执在同步调度段只见能力清单与智能体策略两项被解构使用；静态检索未见模型清单字段在该同步路径被消费——这只是静态未见，不能宣称实际桌面未消费、未回写（渲染层若有其他消费点须现场核对） | `desktop/electron/main.ts` 的 `scheduleEnterpriseCapabilitySync`（响应解构段）；其落盘面为能力同步模块 | 2407 至 2421；`enterprise-capabilities-sync.ts` |
| 能力面同源但下发范围不同：bootstrap 下发当下可用集；桌面能力接口连已关闭项一并返回以便重开；用户级开关经桌面接口写偏好、且企业未启用时开启必须失败；下发前按用户/部门/包发布状态过滤 | bootstrap 路由；`enterprise/apps/web-portal/src/app/api/desktop/capabilities/route.ts` 的 `GET`/`PATCH`（偏好写入）；`enterprise/apps/web-portal/src/lib/capability-packs-reader.ts` 的视图加载（与 ED-053 同面） | 见左列 |
| 桌面回显时点只有三个触发：本地服务就绪、登录轮询成功、手动同步 IPC；无周期推送，变更后桌面读数在下一次触发前恒为旧值 | `desktop/electron/main.ts` 的同步调度与三处调用点（ED-078 已考证） | 2354、8154、9314 |
| 身份映射可核：桌面 PAT 解析与门户 Cookie 会话给出同一用户键，同一账号判定不依赖前端自填 | `enterprise/apps/web-portal/src/lib/desktop-auth.ts` 的 `resolveDesktopIdentity`；门户额度路由的 Cookie 身份读取（忽略客户端身份覆盖） | 26；quota 路由 7 至 18 |
| 额度面三套口径并存：门户摘要读网关写入的用量记录（按用户日/周/月与部门窗）；bootstrap 令牌预算读租户级托管策略；运行时按用户×智能体从托管用量表计量并自行执行配额——三者计量源与窗口互不相同 | `enterprise/packages/iam-core/src/quota-remaining.ts` 的 `getQuotaSummaryForSession`（705 至 732 行用量记录读取）；`enterprise/apps/agent-runtime/ma_agent_runtime/quota.py` 的 `USAGE_SQL`（查托管用量表） | 529 至 557；47 至 53 |
| 用量记录的写入点静态检索只见企业网关计量通道，托管运行时包内未见对该表的写入——同样只是静态未见：运行时是否经其他通道回写、桌面任务用量是否最终进入门户摘要，只能由现场同任务前后读数判定，不得先验宣称「不会出现」 | `enterprise/apps/gateway/internal/metering/reporter.go` 与 `internal/quota/`（全仓 `usage_records` 写入点检索结论） | 见左列 |
| 会话面已由 ED-078/081 证明且本条只消费其结论：托管会话本人列表、事件与实时进度在电脑与手机网页同组件可用，任务标识映射口径与 C-02 字段定义见 ED-078 计划第 4 节 | ED-078/081 已合入面（04 基线）；`enterprise/apps/web-portal/src/lib/ma-public-dto.ts` 白名单口径 | 见 ED-078 |

结论：本条不是新建同步通道，而是逐面核对三件事的时点与口径，且严格分开「现状」与「验收要求」——现状只作待验证的起点，不得改写成验收标准。模型/能力配置：服务端两面同源读数一致可离线钉死到路由响应层；门户路由响应返回新值不证明门户界面即时回显（界面层须现场截图验证）；桌面触发前读旧值是现状记录，不得预先定性为非失败或失败，触发后是否回显、稽核时点合规与否由现场证据判定；模型清单在桌面同步段静态未见消费，只登记为待现场核对的消费面问题，不宣称实际未回显。额度：三口径维度不同，先逐口径列原值；同一口径、同一任务变更前后的数值一致性（方向与幅度可核）仍是待验证项，予以保留——既不取消（不因跨口径不同而放弃同口径核对），也不一概判失败（跨口径数值不等本身不构成失败）；计量统一归后续裁决（见第 4 节待决面）。会话面直接引用 ED-078/062/072/074 的既有证据，不重复造面。

## 3. In scope / Out of scope

### In scope

- 模型面离线钉死：两端真实路由以同一身份参数调用同一读取器并原样透传、二次请求跟随（不以相同预填响应证明同步，部门默认模型字段单列）（见 5.1）。
- 能力面同源与偏好回显离线钉死：本人能力视图在桌面接口与 bootstrap 可用集之间的包含关系、用户级开关写入后两面读数变化、未启用时开启被拒（见 5.2）。
- 桌面消费面核对：同步三处触发作静态登记（不启动桌面执行），响应字段消费范围只报静态未见、实际消费与回写由现场判定；已确认的纯离线同步落盘模块测试可复跑（见 5.3）；额度三口径先列原值、同一维度同任务前后一致性保留待验证（见 5.4）。
- 现场协议：同账号桌面发起托管任务 → 双网页核对会话与配置回显、额度两面各自读数与变更本身（见 5.5）。

### Out of scope

- 额度统一计量改造（用量汇流、窗口与口径对齐属新面建设，待裁决）；桌面实时推送配置变更（现行三点同步之外不自创推送通道）。
- ED-078 会话面与 ED-081 进度面的任何改造（只消费其已合入证据）；ED-082 归档面实现（只引用其契约）。
- 原生移动端（`mobile/` 网关会话）同行核对——复核口径已定手机网页为目标，原生面不并入本条结论。
- 管理端配置编辑面本身（模型分配/能力包发布/额度策略编辑归管理线，本条只读其生效结果）。

## 4. 契约引用

实现 C-01（交付记录）与 C-02（对齐任务），字段原样照抄；跨端映射只用脱敏别名，不回写线上数据：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-026`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 分段写明模型面、能力面、额度面与消费时点四项结论，任一分项未验时整条上限 `blocked`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。本条 `kernel` 沿用 ED-078 同次运行的映射值（同一任务只许一份对齐记录贯穿 078/026/062 联验，禁止三处各造一套别名），配置与额度读数只进本地证据文件不进 `task.json`（该文件无对应字段，不新造字段名）。
- 现状与验收分账口径（实施与验收共用，禁止混写）：现状只记录代码事实——门户路由在请求时读现行值组装响应；桌面配置仅在三个既有触发点后刷新；触发前桌面读数仍为旧值。验收要求另行判定——门户界面是否即时回显以现场截图为准，不由路由响应推出；桌面触发后是否回显、回显值是否与门户一致，以触发后读数为准，触发前旧值只作前值记录、不预判定通过或失败；任何分项的通过结论必须出现其判定证据本身。额度口径：三维度（门户摘要各窗口、bootstrap 令牌预算原样对象、运行时计量探针）先逐项列原值原文；同一维度、同一任务的交易前后一致性（同维度数值随该次任务发生可核变化、无关维度不变）为待验证项，保留核对义务，不得因维度不同而取消，也不得把跨维度数值不等一概判为失败；跨维度之间不做三面相等断言作为通过条件，亦不做跨维度相减冒充一致。
- 待决面（不在本条实施）：① 计量统一是否立项（汇流到同一用量记录或摘要面合并运行时计量），② 桌面配置实时推送是否立项（现行触发点之外的新通道），③ bootstrap 模型清单在桌面渲染层的实际消费点认定（静态未见，须由桌面线确认）。三项均单列，不在本条以模拟跨面相等冒充。

## 5. 改动清单

### 5.1 模型面同源离线钉死（补测试，预期零生产改动）

- 位置：既有两路由测试文件——`enterprise/apps/web-portal/src/app/api/desktop/bootstrap/__tests__/route.test.ts` 与门户我的模型路由的新增同目录测试（`enterprise/apps/web-portal/src/app/api/me/models/__tests__/route.test.ts`，当前无此文件并发起面以当前树为准）。
- 改之后：禁止用「两端各预填相同响应再比全等」冒充同源——相同预填只能证明透传形状，不能证明两端读到同一来源。本节按真实路由的读取器调用面钉死三件事：① 入参一致：以可记录的读取器替身（同一 `vi.fn` 实现，记录每次调用参数并返回当次合成清单）分别驱动两路由，断言 bootstrap 路由以 PAT 身份解析出的 `(userId, email, deptId)` 调用 `listAvailableModelsForUser`，门户我的模型路由以 Cookie 会话的 `(userId, email, deptId)` 调用同一函数，且三参数在构造为同一合用户时逐项相同（`deptId` 的 `undefined`/`null` 归一差异如实记录，不掩盖）；② 字段透传：断言两路由响应中的模型数组与替身当次返回值逐项深相等（原样透传、无路由侧过滤或改写）、部门默认模型字段仅门户面存在且来自其独立读取器 `readDeptDefaultModelForUser` 的替身返回值；③ 二次请求跟随：变更替身返回清单后在同用例内再次调用两路由，断言两面响应同步跟随新清单（证明请求时读、无跨请求缓存串台）。未登录 Cookie 与无效 PAT 仍按既有 401 口径断言（复用既有 bootstrap 用例，不重复造）。本节证明上限是「两路由以同一身份参数读同一读取器且原样透传」；实际跨端同步（桌面是否消费、门户界面是否回显）不在离线面内结论，归 5.3/5.5 现场核对。

### 5.2 能力面包含关系与偏好回显离线钉死（补测试，预期零生产改动）

- 位置：`enterprise/apps/web-portal/src/app/api/desktop/bootstrap/__tests__/route.test.ts` 与 `enterprise/apps/web-portal/src/app/api/desktop/capabilities/__tests__/route.test.ts`（既有能力路由测试面）。
- 改之后：以同一条真实调用链驱动，不以假读取器换返回值冒充同源存储。链路设计（同一测试文件内完成，落 `capabilities/__tests__/route.test.ts`，该文件现已部分 mock `capability-packs-reader` 为 `importActual` + 仅替换 `loadUserCapabilityView`，替身接缝现成）：① 记录型内存偏好仓：`@agenticx/iam-core` 的 `listUserOptOuts`/`setUserOptOut` 改由同一内存仓实现（读返回仓内关闭集、写落仓并记录调用），`resolveAssignmentKeysForUser` 保持既有固定返回；`loadUserCapabilityView` 替身从同一仓读取 `optOuts` 组装合成视图（`assigned` 含：桌面网页双面项、仅网页项 `surfaces: ["web"]`、写入前已关项各一）。② 真实写入：调用真实能力路由 `PATCH`（不 mock `capability-opt-outs-store` 的 `setUserCapabilityPreference`，走真实 `loadUserCapabilityView` 替身 + 真实 `normalizeUserPreferenceWrite` + 仓写），关闭双面项；禁止用例代码手改仓或手改第二次返回——偏好变化只能来自这一次真实 PATCH 调用触发的仓写。③ 真实复读链：随后依次调用真实能力 `GET`（经真实 `capabilityStatesFromView` 派生，断言刚关闭项仍在全集且状态为关、已关项为关、双面未关项为可用的独立期望来自合成视图定义而非路由自产数据）与真实 bootstrap `GET`（经真实 `listAvailableCapabilitiesForUser` → 真实 `effectiveFromView(view, "desktop")` 派生，断言刚关闭项不在可用集、仅网页项不在桌面可用集、未关双面项在内）。④ 403 复用：企业未启用项开启被拒直接复用既有 `enterprise_disabled` 用例断言，不在本链重造。替身范围显式声明：仅 `loadUserCapabilityView` 的数据库查询层与 iam-core 偏好持久化被内存仓替代，路由处理、偏好决策与两条派生函数全部真实。分层 blocked：若同一文件内跨路由导入（bootstrap 路由依赖的模型/策略读取器替身装配）或部分 mock 装配在当前测试装配下无法贯通真实链，则按层标记 blocked 并写明断点（哪一层无法贯通、缺何接缝），禁止退回全 mock 假链冒充通过；既有只验读取派生的用例保持原样不改口径。

#### 5.2 实施限定（优先于上一段）

`capability-packs-reader.ts` 内 `listAvailableCapabilitiesForUser` 直接引用模块局部的 `loadUserCapabilityView`，单独替换导出无法拦截。测试明确使用读取适配替身，记录四个参数并把实际传入的 surface 与内存视图交给真实 `effectiveFromView`，不得硬编码 desktop 或宣称覆盖真实读取器。`requiredCapabilityTenant` 只返回合成租户。用四项区分待关闭、保持开启、仅网页、初始关闭，PATCH 前后分别读两路 GET，核对唯一一次偏好写入与两次读取结果，既有测试替身独立复原。真实存储、桌面消费与界面回显均待验。

### 5.3 桌面消费时点静态核对（只读核对，不改桌面代码）

- 位置：`desktop/electron/main.ts` 的同步调度段与 `desktop/tests/enterprise-capabilities-sync.test.ts`（既有同步测试面）。
- 改之后：本节只做静态登记与已确认纯离线测试复跑，不启动桌面、不执行 Electron 同步调度。登记三项静态事实：同步调度段响应解构只见能力与智能体策略两项、模型清单字段在该段静态未见消费（只报「静态未见」，实际是否消费/回写待 5.5 现场判定，不得登记为「实际未回写」）；触发点静态仅启动就绪、登录轮询成功与手动同步三处；渲染层模型选择来源静态未见与 bootstrap 的接线。复跑范围严格限于已确认的纯离线用例 `desktop/tests/enterprise-capabilities-sync.test.ts`（仅导入落盘模块 `enterprise-capabilities-sync.ts`、依赖全注入，不拉起 Electron 主进程）——证明上限是落盘模块在给定输入下的行为，不证明调度段真实拉取与字段消费；调度段相关结论一律以静态登记 + 5.5 现场分账呈现。

### 5.4 额度三口径字段对照（证据口径，无代码）

- 位置：对照面为门户额度路由与摘要函数、bootstrap 策略对象、运行时计量探针（`quota.py` 的聚合查询口径只读参照）。
- 改之后：证据文件先按表逐维度列原值（不换算、不合并）：门户摘要的日/周/月与部门窗用量及不限标记；bootstrap 令牌预算策略原文；运行时按用户×智能体窗口计量读数。在此之上保留待验证项：同一维度、同一任务（或同一轮交易）变更前后的数值一致性——如门户一轮对话后门户摘要同维度应出现可核变化、桌面托管调用后运行时计量同维度应出现可核变化；该项未验记 blocked，不取消、也不因未验而连带把跨维度不等判为失败。跨维度数值不等只是维度事实（窗口与计量源不同），不作通过条件、不作失败条件；禁止以跨维度相等冒充同步成立，亦禁止以跨维度不等直接判同步失败。现场若发现桌面用量确实进入门户摘要同维度读数（与静态未见结论不符），按现场证据更正分账记录，不维护静态先验。

### 5.5 现场跨端协议（人工证据，环境就位后执行）

- 位置：证据目录 `.rdflow/local/enterprise-delivery/ED-026/<当前完整提交SHA>/`（含 `task.json`、`onsite-evidence.md` 与双端截图），不新增仓库文件。
- 改之后：按序取证——桌面以同一企业账号发起托管任务；记录触发同步前的桌面配置读数（旧值前值，不预判定通过失败）→ 触发一次既有同步（记录触发方式与时刻）后复读桌面配置 → 电脑网页与手机网页打开同一会话核对历史（引用 ED-078 同次证据，不重造映射）→ 两端分别核对配置回显：门户以界面截图加当次响应双证据判定界面是否已回显新值（只有响应无截图最高记路由层通过、界面层 blocked）；桌面以触发后读数与门户读数对照判定触发后回显→ 管理侧改一项能力开关或模型分配后重复上述读数一轮，分开记录触发前桌面读数、触发后桌面读数与两端门户读数 → 额度按 5.4 分账：门户对话一轮与桌面托管调用各记同维度交易前后原值并注明计量源，验证同一维度同任务前后一致性；跨维度只列原值不判相等不等。模型清单实际消费由桌面界面读数判定（模型选择器当前值来源），静态未见不得替代该判定。证据正文须逐字包含机检标记 `ED-026` 与 `terminal_state` 各至少一次；`task.json` 与 ED-078 同次运行共用同一映射。

## 6. FR / NFR / AC

- **FR-1**：WHEN 以同一合成身份分别请求桌面 bootstrap 与门户我的模型两路由，THEN 两路由以相同 `(userId, email, deptId)` 参数调用同一读取器、响应模型数组与当次返回值原样透传，替换返回值后二次请求两面同步跟随；门户独有部门默认模型字段单列记录。
  - AC-1.1：`bootstrap/__tests__/route.test.ts` 与新增 `me/models/__tests__/route.test.ts` 以同一记录型读取器替身断言入参逐项相同、两面响应与当次返回值深相等、二次请求跟随替换值；两端预填相同响应比全等不得作为本条证据，实际同步与界面回显不在本 AC 结论内。
- **FR-2**：WHEN 经真实能力 `PATCH` 关闭一项能力（仅网页项与已关项在合成视图内并存），THEN 本人能力 `GET` 仍列该项且状态为关，bootstrap 可用集经真实派生不再含该项与仅网页项；企业未启用项的开启请求被拒且不落偏好。
  - AC-2.1：`capabilities/__tests__/route.test.ts` 以记录型内存偏好仓驱动真实 PATCH→真实 GET→真实 bootstrap GET 链（见 5.2 替身范围），断言仓写仅由 PATCH 触发、两面读数与独立期望一致；403 复用既有 `enterprise_disabled` 用例；真实链无法贯通的层按 5.2 分层标 blocked，禁止全 mock 假链；命令 `pnpm --filter @agenticx/app-web-portal exec vitest run src/app/api/desktop/capabilities/__tests__/route.test.ts`。
- **FR-3**：WHEN 管理侧变更模型分配或能力开关，THEN 门户路由响应在下一次请求反映新值（仅路由层结论）、门户界面回显另以现场截图判定；桌面触发前读数只记录为旧值前值，触发后读数与门户对照判定回显——任一时点旧值不预判定通过或失败。
  - AC-3.1：离线以读取器替身换值断言两路由二次请求跟随（同 AC-1.1 第二请求，不重复造例）；桌面落盘模块纯离线复跑 `tests/enterprise-capabilities-sync.test.ts` 只证落盘模块行为；现场段按 5.5 以触发前后读数加门户双端截图判定，触发点与字段消费的静态登记单列（静态未见不作实际结论）。
- **FR-4**：WHEN 同一账号在门户与桌面各产生一次可计费交易，THEN 每维度先列交易前后原值，同一维度同任务前后的变化可核性作为待验证项逐维度判定；跨维度数值不等既不取消同维度核对、也不一概判失败。
  - AC-4.1：现场证据按 5.4 表逐维度记录交易前后原值与变化核对结论；同维度无变化时须以现场读数修正静态未见结论并写明计量归属，不以静态检索定案；离线侧以 `quota/summary/__tests__/route.test.ts` 钉死摘要仅信 Cookie 身份与窗口字段口径。
- **NFR-1**：不冒充面：路由存在、返回 200、单测全绿任一都不得记为桌面已消费或跨端已同步；每分项须落到实际响应字段集合或桌面落盘面。
  - AC-NFR1.1：验收核对每分项证据均含响应字段级记录（模型集合、能力键集、额度原值），仅状态码或截图无字段内容的记该分项 blocked。
- **NFR-2**：不造面门：本条不新增同步通道、推送、计量汇流或字段；差异清单全部落在第 9 节允许范围内。
  - AC-NFR2.1：以 `git diff --name-only` 核对变更文件集与第 9 节逐字一致且无依赖清单变更。

## 7. 测试命令

运行前准备：离线部分需 `enterprise/` 已装依赖（工作目录 `enterprise/`）；桌面复跑严格限已确认纯离线用例 `desktop/tests/enterprise-capabilities-sync.test.ts`（仅导入落盘模块、依赖注入，不启动桌面、不拉起 Electron），其余桌面面只作静态登记不执行。现场部分另需同一企业账号的桌面登录态、门户 Cookie 登录态与管理员侧可变更的测试分配，凭据只经运维侧提供不写进仓库。

```bash
pnpm --filter @agenticx/app-web-portal exec vitest run src/app/api/desktop/bootstrap/__tests__/route.test.ts src/app/api/me/models/__tests__/route.test.ts src/app/api/desktop/capabilities/__tests__/route.test.ts
pnpm --filter @agenticx/app-web-portal exec vitest run src/app/api/workspace/quota/summary/__tests__/route.test.ts
```

桌面同步面复跑（在 `desktop/` 目录以其测试入口执行既有同步用例，只跑不改）：

```bash
pnpm exec vitest run tests/enterprise-capabilities-sync.test.ts
```

### 7.1 完成判定

- 判定命令：`EVID=".rdflow/local/enterprise-delivery/ED-026/$(git rev-parse HEAD)/onsite-evidence.md" && test -s "$EVID" && grep -q "ED-026" "$EVID" && test -s ".rdflow/local/enterprise-delivery/ED-026/$(git rev-parse HEAD)/task.json" && cd enterprise && pnpm --filter @agenticx/app-web-portal exec vitest run src/app/api/desktop/bootstrap/__tests__/route.test.ts src/app/api/me/models/__tests__/route.test.ts src/app/api/desktop/capabilities/__tests__/route.test.ts src/app/api/workspace/quota/summary/__tests__/route.test.ts`
- 说明：本命令在仓库根目录执行，先验当前完整提交 SHA 目录下的现场证据与对齐记录，再跑离线面。退出码为 0 且独立验收人实际核对各分项证据后才可按 C-01 记 `passed`；缺任一分项现场证据、界面回显无截图、同一维度同任务前后一致性未核、或真实链某层标 blocked 时上限 `blocked` 并分段记账，离线全绿不等于跨端同步已成立。

## 8. 回滚方式

删除本条新增测试断言即完成回滚；本条预期零生产改动，无接口与数据面变更可回退。现场证据与 C-01/C-02 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符：

```text
enterprise/apps/web-portal/src/app/api/desktop/bootstrap/__tests__/route.test.ts
enterprise/apps/web-portal/src/app/api/me/models/__tests__/route.test.ts
enterprise/apps/web-portal/src/app/api/desktop/capabilities/__tests__/route.test.ts
```

- 不得碰的文件或函数：全部生产代码（bootstrap/额度/能力读取器与路由实现、桌面同步实现、托管运行时计量）、ED-078/081 已合入面（只引用其证据与契约）、原生移动端 `mobile/` 全部、管理员端配置编辑面、任何推送或计量汇流面（待决另行立项）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

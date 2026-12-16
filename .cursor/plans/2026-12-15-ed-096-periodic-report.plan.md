# ED-096 周期报告实际产出核验

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 产品代码考证于 05-capabilities 工作树分支 `feat/ed-capabilities`、提交 `1091ec9ef484a367cb14ae9307fad60fb86c5932`（2026-12-15）；总规划为 07-integration 树 `.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`。需求口径优先序为 `../wave0/05-review.md` 第 11、13 行（096 虽为建议项、因关联 TC-14 提前核对，演示稿/周期报告/数据分析报表分别复核）、`../wave0/05.md` 第 29 行 ED-096 条与场景（周五定时运行后生成结构化周报并投递到指定渠道）、TC-14 索引（`../wave0/07.md:42`）。下文行号是起草时的行号；实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。产品代码路径均以 05-capabilities 工作树根目录为基准书写。本计划仅起草，不激活不实施；不执行技能、不运行测试、不触发真实调度。

---

## 0. 重大决策清单（先列；未裁决不实施对应部分）

- D1 周期与格式不自定：现行模板的统计周期只有提示词自然语言（「本周」），调度频率是 `daily` 加周五 17:00 的触发时刻——两者是不同概念（统计窗 vs 触发钟点），模板中无结构化周期字段、无报告章节格式 schema。待裁决：统计窗是否结构化（起止字段注入提示词）、报告章节是否定版；本项不规定周期数值与格式，只按现行提示词文本设计断言，真实报告的内容对齐口径待裁决回填。
- D2 入口定性（内置模板而非技能）：现行入口是桌面自动化内置模板列表中的一项，套用后建自动化任务，不是一个可安装技能（无 SKILL.md、无技能清单登记）。待裁决 096 按「模板任务链」验收，还是要求先把周报做成技能再验；提案为前者，并把模板与技能的通道差异记入实施记录，不得以模板存在冒充技能存在。
- D3 数据来源：提示词要求汇总本周提交、PR 合并与 Issue 关闭，实际取数由运行会话在执行时以其工具与连接器能力完成，产品 code 内无周期报告专用取数面。待裁决真实取证的数据源环境（本地仓库、代码托管连接器或企业连接器）；未裁决前真实产出段记 `blocked`，离线只验模板、调度与健康面。
- D4 分发闭环：现行运行结果落在自动化会话与运行健康记录中，未见按报告内容向 IM 渠道分发的既有面（089 的健康提醒与 086 的连接器投递是相邻能力）。待裁决分发是否纳入 096 验收（提案为不纳入，只验会话内产出；分发另案），不得把「任务跑完」宣称为「报告已投递」。
- D5 调度模式口径：运行时有桌面调度与服务端调度两条面（配置项 `runtime.automation.scheduler`），且健康侧有连续失败自动暂停、需用户处理标记与中断标记的纯逻辑。待裁决取证使用的调度模式与时区口径（本地时区直接影响周五边界），离线断言只锁纯逻辑与模板字段。

## 1. Goal

**复核决定：保留 pending，实际产出 blocked。** `05.md` 的周五定时与渠道投递是内部建议，不是原表硬性要求。下文周报模板仅为候选场景；不实施提示词逐字匹配、固定键集或调度健康测试。后续应以有明确统计窗口的合成业务记录核对实际报告内容，验证窗内数据、窗外排除和汇总结果，调度成功不能代替正文核对。

每周工作周报模板任务在触发后以其提示词的统计窗汇总本周提交、PR 与 Issue 生成结构化周报，统计周期与调度钟点可区分核对，运行健康与会话产出可追溯到同一次运行。

## 2. 根因与证据

对应总规划 G-04 能力交付面与 TC-14（技能实际产出组，`../wave0/07.md:42` 含 096）；复核口径 `../wave0/05-review.md` 第 11、13 行（096 因 TC-14 提前核对，周期报告单独复核）。相邻分界：ED-095 是演示稿任务层产出，ED-097 是数据分析报表——三者同为 TC-14 的「实际产出」核验，但入口、产物与判据各不相同，本项不与之共用夹具结论。逐项事实如下（05-capabilities 工作树，只读考证）：

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 模板本体在桌面内置列表：`weekly-work-report` 的描述为「每周五汇总仓库 PR 与 Issue 进展，生成结构化周报」，提示词含「本周」「代码提交、PR 合并、Issue 关闭」「按模块分类输出结构化周报」，频率为 `daily` 加 `days:[5]` 加 `17:00`——统计窗只存在于提示词文本，调度字段只表达触发钟点 | `desktop/src/components/automation/templates.ts` 的 `AUTOMATION_TEMPLATES` 中 weekly-work-report 项 | 26–34 |
| 模板套用面：`TemplateGrid` 渲染内置模板列表供用户选用，走既有建任务路径（本项只做映射核对，不重定义套用交互） | `desktop/src/components/automation/TemplateGrid.tsx`（13、47 行一带） | 见左列 |
| 调度执行面：Electron 主进程 `AutomationScheduler` 按任务频率触发并支持立即执行，每次触发新开自动化会话执行提示词（会话失效时重建并重试一次），运行经任务持久化（`_automation_tasks_io` 的载入/保存与 durable job id） | `desktop/electron/main.ts` 的执行与调度段（925–15051 一带，以符号 `AutomationScheduler`、`executeTask` 锚点为准）；`agenticx/runtime/_automation_tasks_io.py` | 见左列 |
| 运行健康纯逻辑：成功/错误/中断三态、连续失败达阈值自动暂停、需用户处理文案标记匹配、启动时中断标记，均为纯函数且不修改入参；已有双侧测试（桌面 TS 与 Python 镜像） | `desktop/electron/automation-run-health.ts` 的 `applyRunOutcome` 等；`agenticx/runtime/automation_run_health.py`；`desktop/tests/automation-run-health.test.ts`、`tests/test_automation_run_health.py` | 见左列 |
| 指令契约已有测试面：自动化任务的指令构造有既有契约测试，模板本身（`templates.ts` 数据）无测试文件 | `tests/runtime/test_automation_instruction_contract.py`；`templates.ts` 的测试检索为零命中 | 见左列 |
| 分发面现状：运行结果落在自动化会话与健康记录中；未见把报告正文按渠道投递的既有面（健康提醒经桌面通知面，与报告分发不是一回事） | `desktop/electron/main.ts` 的执行结果与健康处理段（以符号为准） | 见左列 |

## 3. In scope / Out of scope

### In scope（本轮仅起草计划；裁决后实施离线验证段）

- 模板定义断言：以纯数据测试锁定 weekly-work-report 的提示词关键语义（本周窗、提交/PR/Issue 三类数据、按模块分类结构化输出）与调度字段（周五 17:00）互不冒充（第 6 节 FR-1/FR-2）。
- 模板套用到建任务的字段透传映射（提示词与频率原样进入任务记录）离线组件断言，基建不可达时记 `blocked` 不硬凑。
- 运行健康纯逻辑回归：复用既有双侧测试为门，不改其断言。
- 真实运行证据的规格定格：一次触发运行的会话产出、健康状态迁移与统计窗对账点（D1/D3 裁决后在真实环境取证，离线不冒充）。

### Out of scope

- 本轮触发任何真实调度、立即执行、技能执行与连接器取数；不连账号、不启服务、不跑测试。
- 结构化周期字段、报告格式 schema、分发投递通道的任何建设（D1/D4 裁决前不预建）。
- 把定时模板改造成技能、或把本地技能安装冒充模板任务已建（D2 分界）。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以模板存在或单测通过冒充周报已生成并投递。

## 4. 契约引用

总规划第 5 节冻结契约原样照抄字段，本项实现 C-01 的证据口径：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-096`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 须分段写明（模板定义段、套用映射段、健康回归段、真实运行段），真实运行段未取证时上限 `blocked`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名。本项默认不发生跨端联验；发生时自动化会话标识脱敏登记，不写真实仓库、提交与报告正文。
- C-03：环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 `blocked`。不得存凭据或原始业务数据。
- 既有错误码与健康状态口径沿用：运行健康三态 `success/error/interrupted`、自动暂停阈值与需用户处理标记以既有纯函数为准，不新增状态名。

## 5. 改动清单

本轮不改任何文件。以下为裁决后实施取证时允许动工的验证面；默认零生产改动。

### 5.1 模板定义纯数据测试（新文件）

- 位置：新建 `desktop/src/components/automation/templates.test.ts`（纯数据断言，不渲染组件）。
- 改之前：`AUTOMATION_TEMPLATES` 无测试，提示词语义与调度字段无回归锁。
- 改之后断言：weekly-work-report 项存在且提示词含「本周」「PR」「Issue」与「结构化」关键语义（以包含断言锁文本不漂移）；频率为 `daily`、`days` 恰为 `[5]`、时间 `17:00`；并断言模板项无结构化周期字段（统计窗只在提示词文本中，锁住 D1 的概念分界，不得在测试里自创周期期望值）。

### 5.2 模板套用映射测试（组件层，可达时实施）

- 位置：`desktop/src/components/automation/TemplateGrid.tsx` 的套用路径，以其现有测试基建做组件断言（实施时先试可渲染性）。
- 改之后：点击模板套用后建任务入参的提示词与频率逐字段等于模板项；基建不可达时整子项记 `blocked`，不为测试重构组件。

### 5.3 真实运行取证规格（环境就位后执行，非离线动作）

- 位置：实施记录（本地证据，非仓库文件）。
- 改之后证据链固定：触发记录（任务标识、触发类型为调度或手动、时刻）→ 自动化会话产出（报告正文中的统计窗表述与三类数据条目）→ 健康状态迁移（该次运行置 success 或 error 及计数变化）。任一段缺位整项记 `blocked`；分发投递不在本链（D4）。

## 6. FR / NFR / AC

每条 AC 写明层级；真实运行段恒为 `blocked`，不以下列离线断言冒充周报已生成。

- **FR-1 模板统计语义**：WHEN 读取内置模板定义，THEN weekly-work-report 的提示词含本周统计窗与提交/PR/Issue 三类数据及按模块分类的结构化输出要求。
  - AC-1.1：`desktop/src/components/automation/templates.test.ts::test_weekly_work_report_template_semantics`：对模板项提示词逐项包含断言（本周、PR 合并、Issue 关闭、结构化周报），任一漂移即失败。
- **FR-2 调度与周期分界**：WHEN 核对频率字段，THEN 触发钟点为周五 17:00 的调度配置存在，且模板不含结构化统计周期字段（周期只在提示词文本）。
  - AC-2.1：同文件 `test_weekly_work_report_schedule_is_dispatch_not_period`：断言 `defaultFrequency` 三字段取值，并断言模板项不存在周期起止类键（以键集精确比较收口）。
- **FR-3 套用映射**：WHEN 用户套用该模板，THEN 建任务入参的提示词与频率逐字等于模板项（组件层）。
  - AC-3.1：`TemplateGrid` 组件测试（基建可达时新建）：点击套用后断言建任务回调入参恰等于模板项的提示词与频率对象；不可达整子项记 `blocked` 并以 5.2 的字段透传人工核对为上限证据。
- **FR-4 健康状态机回归**：WHEN 运行结果回写，THEN 三态迁移、连续失败自动暂停与需用户处理标记按纯函数既有口径生效。
  - AC-4.1：`desktop/tests/automation-run-health.test.ts` 与 `tests/test_automation_run_health.py` 双侧既有用例复跑全绿（不改断言）。
- **FR-5 真实产出（blocked）**：WHEN 一次触发运行完成，THEN 自动化会话中存在统计窗与三类数据可对账的周报正文、且健康状态完成对应迁移。
  - AC-5.1：真实取证段以 5.3 证据链四段齐备为通过条件，逐段引用其标识脱敏登记；离线阶段该条恒 `blocked`，不得以模板断言（AC-1.1/2.1）或健康纯函数通过冒充。
- **NFR-1 合成段零副作用**：全部新增断言只读模板常量与合成入参，不触发调度、不写任务文件、不连网络。
  - AC-NFR1.1：模板测试以纯数据断言收口（无渲染副作用面、无时间依赖），复跑进程实际通过为准；逐文件复核导入面无调度与执行面依赖。

## 7. 测试命令

实施取证时在 05-capabilities 工作树根目录执行（本轮仅规划，未运行）：

```bash
npm --prefix desktop run test -- src/components/automation/templates.test.ts tests/automation-run-health.test.ts
python3 -m pytest tests/test_automation_run_health.py tests/runtime/test_automation_instruction_contract.py -q
```

### 7.1 完成判定

- 判定命令：`npm --prefix desktop run test -- src/components/automation/templates.test.ts tests/automation-run-health.test.ts && python3 -m pytest tests/test_automation_run_health.py -q`

说明：退出码为 0 只证明离线模板与健康段成立；整条 `passed` 还须真实环境的一次触发运行证据链（5.3）与独立验收人实际开会话核对。模板存在、套用成功或健康单测通过均不得记 `passed`。本轮仅起草计划，执行判定命令必然失败，属预期行为。

## 8. 回滚方式

本轮只动本计划文件，删除或回退本计划文件即回滚，无产品改动、无数据变更。实施阶段默认只有新增测试文件，回退即删除该文件与证据目录；真实定时任务若在取证时被创建，须在实施记录中列明并由用户决定去留，本计划不授权自动清理用户任务。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，均为 05-capabilities 工作树根目录下的路径（默认只触测试文件）：

```text
desktop/src/components/automation/templates.test.ts
```

- 不得碰的文件或函数（只读复用）：`templates.ts` 模板本体与 `TemplateGrid.tsx` 套用交互、`AutomationScheduler` 与主进程执行链路、运行健康纯函数本体、ED-089 健康判定口径、ED-086 连接器取数面、095/097 各自文件、全部 `package.json` 依赖面，以及 07 树中除本计划外的任何文件与 `.rdflow` 台账（C-01 记录按总规划在实施取证时另行落盘，不属本节改码范围）。
- 重大变化待裁决：D1 统计周期结构化与格式定版、D2 入口定性（模板或技能）、D3 数据来源环境、D4 分发闭环归属、D5 调度模式与时区口径——逐项列于第 0 节；裁决前禁止新建周期字段、报告格式模板库或投递通道。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 与 089 / 095 / 097 的依赖分界

- ED-089（定时运行健康）：本项只消费其健康状态机与既有测试为回归门；健康提醒触达渠道的完整性归 089 本项，不在本项重验。
- ED-095（演示稿实际产出）：同为 TC-14 任务层核验，但入口是会话任务驱动办公工具、产物是结构化文件；本项入口是内置定时模板、产物是会话内报告文本，判据与夹具互不通用。
- ED-097（数据分析报表）：数据看板绑定不能证明报表生成（复核第 11 行）；本项的提交/PR/Issue 汇总同样不得以看板或查询面存在冒充报告已生成，两项在真实取证段各自独立对账。
- ED-086（连接器）：仅在真实取证时作为运行会话的取数面出现；本项不预设其可用性，取数失败按运行失败计入健康段，不以模板文本完整冒充数据齐备。

## 协调方默认口径（ED-096，2026-12-16）

- D1 周期：按现行提示词文本（「本周」）设计断言，不自定结构化周期字段；结构化统计窗单列后续。
- D2 入口：按内置自动化模板任务链验收，模板与技能的通道差异记入实施记录，不以模板冒充技能。
- D3 数据来源：真实取数环境未定，真实产出段 blocked；离线只验模板、调度与健康面。
- D4 分发：不纳入本条验收（只验会话内产出），渠道投递闭环归 ED-089 联验。
- D5 调度：离线以服务端调度模式断言（ED-015 先例），桌面移植只回归；时区按本机口径如实记录。

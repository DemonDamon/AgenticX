# ED-087 文档来源、审计查询与引用消费核验

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 产品代码考证于 05-capabilities 工作树分支 `feat/ed-capabilities`、提交 `4a8e9fec85b204cbd4c3d5c0e843f51ff13d5d32`（2026-12-15，ED-085/028 已落盘在途）；总规划为 07-integration 树 `.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`。需求口径优先序为 `../wave0/05-review.md` 的 085/087 条（本地知识库检索、数据血缘与网关审计均不能证明飞书文档操作、源权限继承与原文引用；须以不同可见范围账号核对问答、操作及引用原文）、ED-085/028 已落盘计划的分界结论；`../wave0/05.md` 第 20 行 ED-087 条（血缘三处证据齐全、缺统一查询面）是内部盘点口径，其「缺」字已被现行审计查询面存在部分覆盖（见第 2 节），不得照抄为现状。下文行号是起草时的行号；实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。产品代码路径均以 05-capabilities 工作树根目录为基准书写。本计划仅起草，不激活不实施；不分析鉴权机制，不接触真实账号、凭据、会话、网络、服务与数据库。

---

## 0. 重大决策清单（先列；分工证据不足不擅定）

- D1 与 ED-085 的分工：检索→拉取→注入→问答链已由 085 立项（其 FR-4 引用回溯段待决），本项 087 的对象是链尾消费面——审计/血缘记录与引用回跳。待裁决：引用格式（085 的 D2）与审计事件模型（本项 D2）孰先孰后、引用消费的验收归属哪一项；在 D1 裁决前，本项只做证据分界与既有面回归，不预建引用消费面。
- D2 文档操作审计的证据地位（非本项验收前提）：现行网关审计事件为模型调用面字段，文档搜索/拉取经桌面子进程发生、不产生审计事件；审计与血缘回归只作背景旁证，不作为本项主验收。待裁决文档操作是否需要独立审计事件类型及其与模型调用事件的关联——该裁决不预设为本项通过条件，未裁决前「文档操作可审计」恒 `blocked`，不得以模型调用审计冒充。
- D3 统一查询面的口径：审计查询 API（按主体/会话/追踪标识过滤）、导出与链校验路由已存在，血缘另有内存事件列表。待裁决按 trace 下钻三段断言（主体、命中规则、处置动作）的统一呈现是否足够、血缘事件是否并入同一查询面；本项只回归既有查询面，不预建合并面。
- D4 源权限继承的核对面：须以不同可见范围的真实账号核对检索/拉取/引用结果（复核原话），本项禁用真实账号故整段 `blocked`；继承语义本身（个人身份拉取、共享连接继承与否）沿 ED-028 的 D1/D3 待决，不在此重定。
- D5 引用消费的证据等级：待裁决何种证据算「引用可回到原文」（标题指认、URL 可达、段落定位三选一或组合）；现行注入层只剩标题键，该等级裁决前本项不宣称任何回溯成立。

## 1. Goal

文档来源的消费链逐段定格：模型调用审计可查、血缘事件可查、文档操作与引用回跳的缺口面如实标明，审计与血缘证据不冒充源权限继承与原文引用已成立。

## 2. 根因与证据

对应总规划 G-04；`../wave0/05.md` 第 20 行只是内部建议条目（非需求原文：血缘三处证据齐全、缺统一查询面，场景为按 trace 下钻验主体/命中规则/处置），复核口径已把验收对象收紧到文档操作、源权限继承与原文引用三件（见第 0 节引用），并明确审计/血缘不能证明后两者。消费链逐段事实如下（05-capabilities 工作树，只读考证）；审计与血缘行只作背景旁证，不作主验收（见第 5、6 节）：

| 段 | 事实与锚点 | 起草时的行号 |
| --- | --- | --- |
| 审计事件模型 | 网关审计事件为模型调用面：主体（租户/用户/部门）、会话、追踪标识、路由、渠道、令牌与尝试序等字段，加校验和链落盘（PG 写面加 JSONL 备面） | `enterprise/apps/gateway/internal/audit/writer.go` 的 `Event` 结构（55 起）、`writer_iface.go`、`pg_writer.go` |
| 统一查询面（已存在，覆盖旧口径） | 管理台经 `@agenticx/feature-audit` 的 `AuditApi` 提供查询（按主体过滤面）、CSV 导出与链校验，路由在 audit/query、audit/export、audit/chain-verify 三处；动作主体由会话与域构建 | `enterprise/apps/admin-console/src/lib/audit-service.ts`（15–33）；`enterprise/apps/admin-console/src/app/api/audit/` 三路由 |
| 查询面既有测试 | 追踪标识过滤与校验和链有独立测试（本地存储替身），证明过滤与链校验的纯逻辑面，不证明真实事件已落库 | `enterprise/features/audit/src/services/local-store.trace-filter.test.ts`、`checksum.test.ts` |
| 血缘记录面 | `LineageLog` 为内存追加式事件列表（节点、输入、输出、元数据加时间戳），无持久化与查询面；既有测试只锁追加语义 | `agenticx/data_suite/jobs/lineage.py`（9–28）；`tests/data_suite/test_jobs_lineage.py` |
| 文档操作审计缺口 | 文档搜索与单篇拉取经桌面子进程发生（ED-085 已核），不经过网关模型调用面，故无对应审计事件——「谁在何时检索/拉取了哪篇文档」在现行审计模型中无记录面 | ED-085 链路锚点（`client.py` 搜索与拉取段）对照审计事件字段表 |
| 引用消费缺口 | 注入层只保留标题键（ED-085 已核），回答侧无引用格式（D2 待决），审计面亦无「回答引用了哪篇文档」的事件字段——引用回跳在现行链路无消费面可验（D1/D5） | ED-085 证据表注入行与本项 D1/D5 |
| 移动端选取链（实际消费者） | 移动端文档选择器按 token 勾选、行内只渲染标题与作者/日期副行（不展示 url）；首页发送映射只保留 `{token, title}`（`mobile/app/index.tsx` 301 行一带，url 在此第一次被丢弃）；会话页把该映射原样放入发送载荷（`mobile/app/sessions/[id].tsx` 420 行一带）；网关仅透传 `doc_refs` 到设备 RPC（`agenticx/gateway/app.py` 603、658 行一带）；桌面客户端再进入 ED-085 已核的拉取与标题键注入。类型定义本身含可选 url（`mobile/src/api/types.ts` 的 MobileDoc），但选取行不展示、映射不携带 | `mobile/app/index.tsx` 301；`mobile/app/sessions/[id].tsx` 420；`mobile/src/components/AddToChatSheet.tsx` 文档视图段；`mobile/src/api/types.ts` MobileDoc；`agenticx/gateway/app.py` 603、658 |
| 答复展示（未见结构化引用） | 会话页使用通用消息与 Markdown 渲染，未见把答案引用绑定到所选文档的结构化来源对象。`doc_refs` 不携带搜索结果的 URL 字段，但文档正文或提问本身仍可能含链接；仅凭字段映射不能断言回答中没有链接，也不能证明链接指向所选原文。 | `mobile/app/sessions/[id].tsx` 的完成态拉取与渲染段；ED-085 注入层锚点对照 |
| 权限继承缺口 | 拉取以选取者个人身份执行（ED-085 已核），其可见范围即结果边界；不同可见范围账号的对照须真实账号（本项禁用） | ED-085 D3 与本项 D4 |

## 3. In scope / Out of scope

### In scope（本轮仅起草计划；裁决后实施回归与定格段）

- 移动端选取链静态定格：选择器行渲染（无 url 展示）、首页映射只保留 token 与标题、会话透传与网关透传三段逐项以锚点定格；审计查询与血缘只作背景旁证复跑，不作为本项主结论。
- 血缘记录面定格：内存事件列表的追加语义与无持久化边界写入实施记录，不建查询面（除非 D3 裁决合并）。
- 文档操作审计缺口与引用消费缺口的证据分界表：每段写明现有面、缺口类型（无事件模型/无引用格式/无真实账号）、待裁决编号。

### Out of scope

- 真实审计事件落库查询、真实 trace 下钻联验、真实账号权限对照；连库、启网关与注册表服务、联网。
- 鉴权机制分析（事件写入的签名/校验链实现细节不审，只消费其查询结果面）。
- 文档操作审计事件的设计与实现（D2）、统一查询面合并建设（D3）、引用格式建设（归 ED-085 的 D2）——均待裁决另行立项。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以审计/血缘存在冒充权限继承或原文引用已成立。

### 无切片则 blocked 的判定

若实施时审计查询面的既有测试已完整覆盖下钻三段且无新缺口，本项离线段只保留回归复跑与分界定格，不新建测试文件；文档操作审计与引用消费两段在 D1/D2 裁决前恒 `blocked`。

## 4. 契约引用

总规划第 5 节冻结契约原样照抄字段，本项实现 C-01 的证据口径：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-087`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 须分段写明（审计查询段、血缘定格段、文档操作审计段、引用消费段、权限继承段），后三段在裁决与真实环境缺位时上限 `blocked`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名。本项默认不发生跨端联验；发生时审计与引用以脱敏别名登记，不写真实文档标题、trace 原值与凭据。
- C-03：环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 `blocked`。不得存凭据或原始业务数据。

## 5. 改动清单

本轮不改任何文件。以下为裁决后实施时允许动工的验证面；默认零生产改动。

### 5.0 证据分层（沿用已合入口径）

| 层 | 内容 | 替身允许范围 | 证据上限 |
| --- | --- | --- | --- |
| P 纯逻辑层 | 追踪过滤、链校验、血缘追加语义 | 无替身（既有测试以内存替身驱动真实函数） | 只证判定与过滤逻辑；不证真实事件存在 |
| R 路由映射层 | 审计查询/导出/校验三路由的鉴权透传与入参映射 | 可 mock 查询服务与会话 | 只证映射；不证库内真有事件 |
| B 真实执行层 | 真实审计落库查询、文档操作事件、引用回跳、权限对照 | 无（真实账号与库禁用） | 恒 `blocked` 至授权环境取证 |

### 5.1 背景旁证复跑（既有测试复跑，不改断言；非本项主切片）

- 位置：`enterprise/features/audit/src/services/local-store.trace-filter.test.ts` 与 `checksum.test.ts` 只读复跑；下钻三段（主体、命中规则、处置动作）与事件字段的对应关系在实施记录中逐项对账（事件字段见第 2 节锚点）。

### 5.2 血缘与文档操作缺口定格（只读核对）

- 位置：`agenticx/data_suite/jobs/lineage.py` 与审计事件字段表只读对照；定格结论：血缘为内存列表无查询面、文档搜索/拉取无审计事件类型、引用无消费面字段——三项分别写明缺口类型与对应待决编号（D2/D3/D1）。

## 6. FR / NFR / AC

- **FR-1 移动端选取与透传定格**：WHEN 移动端选取文档发送，THEN 选择器行不展示 url、首页映射只保留 token 与标题、会话页与网关透传该映射、桌面端再按 token 拉取——四段逐项以锚点定格，url 的第一个丢失点在首页映射而非注入层。
  - AC-1.1：实施记录逐项引用 `mobile/src/components/AddToChatSheet.tsx` 文档视图段、`mobile/app/index.tsx` 301 行一带映射、`mobile/app/sessions/[id].tsx` 420 行一带载荷、`agenticx/gateway/app.py` 603 与 658 行一带路由，并分别记账（搜索归一化本身归 ED-085 已验层、本条不重验）。
- **FR-2 答复展示引用（blocked）**：WHEN 回答引用所据文档，THEN 按 ED-085 D2 确认的引用格式核对引用目标与所选原文是否一致。未见结构化来源不等于无文本链接。
  - AC-2.1：区分选择器未展示 URL、首页发送映射未传 URL、注入未设独立来源字段。待授权后逐项核对选中文档、答复引用及实际打开的原文；仅有 Markdown 链接不算通过。
- **FR-3 文档操作审计缺口（blocked，背景旁证）**：WHEN 发生文档检索/拉取，THEN 现行审计模型无对应事件；审计查询与血缘既有回归只作背景旁证，不作为本项验收条件，新增审计事件亦不预设为通过条件（见 D2 修订）。
  - AC-3.1：以 `enterprise/apps/gateway/internal/audit/writer.go` 事件字段表与 ED-085 链路锚点的对照定格缺口（字段面零命中文档操作类事件）为背景记录；`local-store.trace-filter.test.ts`、`checksum.test.ts`、`tests/data_suite/test_jobs_lineage.py` 复跑结果只记旁证行，不计入本项通过条件。
- **FR-4 源权限继承（blocked）**：WHEN 以不同可见范围核对，THEN 检索/拉取/引用结果应随源权限变化；须真实账号，本项禁用故恒 `blocked`。
  - AC-4.1：实施记录只写 `agenticx/gateway/client.py` 的现行个人身份形态与 D4 待决状态，不以血缘/审计记录冒充权限结论。
- **FR-5 分界收口**：WHEN 依据本项下结论，THEN 选取透传、注入、答复引用、文档操作审计、权限继承五段逐段记账，任一段以另一段证据充数即判失败；审计与血缘行只作背景旁证行。
  - AC-5.1：实施记录含五段分界表（段名、入口锚点、证据类型、上限），以 `agenticx/gateway/client.py` 等代码归属为据，不设检索零命中门。
- **NFR-1 零真实触达**：规划与离线段不触真实账号、凭据、会话、文档与网络；夹具只含字段形态级合成数据。
  - AC-NFR1.1：回归用例以替身调用清单与既有断言收口，复跑在清除连接环境变量后进程内通过为准；逐文件复核导入面无真实连接面依赖。

## 7. 测试命令

实施核对时在 05-capabilities 工作树根目录执行（本轮仅规划，未运行）：

```bash
cd enterprise
pnpm --filter @agenticx/feature-audit exec vitest run src/services/local-store.trace-filter.test.ts src/services/checksum.test.ts
python3 -m pytest tests/data_suite/test_jobs_lineage.py -q
```

### 7.1 完成判定

- 判定命令：`test -s ".rdflow/local/enterprise-delivery/ED-087/$(git rev-parse HEAD)/result.json" && grep -q '"status": "passed"' ".rdflow/local/enterprise-delivery/ED-087/$(git rev-parse HEAD)/result.json" && cd enterprise && pnpm --filter @agenticx/feature-audit exec vitest run src/services/local-store.trace-filter.test.ts src/services/checksum.test.ts`

说明：退出码为 0 只证明记录在位与审计纯逻辑旁证段完好（该复跑不计本项判定）；整条 `passed` 还须移动端选取链与答复引用两段定格齐备、D1 裁决回填或显式 `blocked` 分项不得计入通过、独立验收人实际核对。真实审计落库、引用回跳与真实账号对照在授权环境就位前记 `blocked`。本轮仅起草计划，执行判定命令必然失败，属预期行为。

## 8. 回滚方式

本轮只动本计划文件，删除或回退本计划文件即回滚，无产品改动、无数据变更。实施阶段默认只有既有测试复跑与记录定格，无新增生产面，回退即删除新增记录文件（如有）。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，均为 05-capabilities 工作树根目录下的路径（默认无生产改动；本项预期零文件改动，以下仅为既有测试文件的回归面、非新增）：

```text
enterprise/features/audit/src/services/local-store.trace-filter.test.ts
enterprise/features/audit/src/services/checksum.test.ts
tests/data_suite/test_jobs_lineage.py
```

- 不得碰的文件或函数（只读复用）：审计事件模型与写面（`writer.go`/`pg_writer.go`）、审计查询服务与三路由本体、血缘记录本体、网关搜索与拉取链路（ED-085 面）、ED-028 单篇条目口径、全部 `package.json` 依赖面，以及 07 树中除本计划外的任何文件与 `.rdflow` 台账（C-01 记录按总规划在实施取证时另行落盘，不属本节改码范围）。鉴权与审计链实现细节一律只读引用其结果面，不做分析与改动。
- 重大变化待裁决：D1 与 085 的分工切分、D2 文档操作审计事件模型、D3 统一查询面口径、D4 权限核对账号面、D5 引用证据等级——逐项列于第 0 节；裁决前禁止新建文档操作事件类型、合并血缘查询面或改引用格式。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 与 085 / 028 的依赖分界

- ED-085（pending）：检索→拉取→注入→问答链归其 planning，本项只消费其链路锚点作审计缺口定格；引用格式（其 D2）裁决结果决定本项 FR-2 能否脱离 `blocked`，两项分开记账、不得互相引用通过。
- ED-028（pending）：单篇读取条目与企业/个人分界沿其口径；本项不重复其入口核对，只在其结论之上核对审计与引用消费面。
- ED-027/090/092/093（已合入）：登记、发布、可见、审核结论字段是本项审计字段的相邻面；本项不重验其判定，只在下钻对账时引用其状态口径。

## 决策记录（第二批 B2，用户 2026-12-16 确认）

- D1 分工：本项只做链尾消费面（审计/血缘记录与引用回跳回归），不预建引用消费面；与 085 的先后以引用格式先定为前提。D2：文档操作独立审计事件待定，审计/血缘只作背景旁证，「文档操作可审计」恒 blocked 至另行裁决。D3：只回归既有审计查询面，不预建统一合并面。D4：源权限继承须真实多账号核对，整段 blocked，沿 028 口径。D5 证据等级：标题指认 + URL 可达组合算引用回溯成立，段落级定位不宣称。

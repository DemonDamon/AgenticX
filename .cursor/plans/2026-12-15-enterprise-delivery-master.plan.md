# Enterprise 交付总规划

Planned-with: GPT-6.3 Astra
Suggested-Impl-Model: 本文件是主规划，不直接实施
Plan-Kind: master

**文档类型：** 主规划。只定判断、差距、冻结契约、分层职责、子规划清单、波次和验收门。
**不是：** 实施清单。子规划按第 9 节的要求单独成文，先放 `pending/`，校验通过后再移到规划根目录实施。

**依据：** `research/enterprise-delivery/{brief,source_notes,gap_analysis,proposal}.md`（本地），产品 cb6470cbe，独立引擎 bda3634834d239b5b7158d4992b7e8bc18d5efdd。主规划保留必要事实，不依赖本地报告才能阅读。

---

## 1. 判断：做不做

### 1.1 已经有的（不得重做）

| 能力 | 已落地位置（路径 + 符号） | 依据 |
| --- | --- | --- |
| 适配器、检查点 | agenticx/harness/registry.py default_registry；agenticx/runtime/checkpoint.py CheckpointStore | tests/test_studio_harness_wiring.py、tests/test_ha_checkpoint_resume.py |
| 客户端与托管事件 | desktop/package.json build；desktop/src/hooks/useManagedSession.ts maListEvents | 已有构建与回放入口，非跨端取证 |
| 运行环境 | pyproject.toml desktop-runtime；enterprise/deploy/gateway/deployment.yaml replicas | 有可选依赖及网关双副本配置 |

### 1.2 仍然缺的

| 编号 | 差距 | 证据（路径、符号、行号或复现方式） | 用户能感知的后果 |
| --- | --- | --- | --- |
| G-01 | 跨树交付缺统一验收记录 | agx_flow.py:1602 _plan_problems 仅检查登记项 | 分支测试不能替代集成验收 |
| G-02 | 产品执行和恢复待实证 | registry.py:134、tests/test_ha_checkpoint_resume.py:51 模拟存储 | 不能保证任务跑完 |
| G-03 | 三端同任务关联待实证 | useManagedSession.ts:118,177 只证明本端订阅 | 换端可能找不到结果 |
| G-04 | 目标环境依赖与模型调用待实证 | pyproject.toml:86–93、user-models-store.ts:111 setUserModels | 能配置不代表能产出 |

### 1.3 结论

按 W1 基线与主链、W2 用例与剩余强制项、W3 冻结与复验交付。已满足项只补可复验证据，缺口复现后才准改生产代码。

## 2. 参照：借什么、不借什么

| 参照来源（调研证据编号） | 借鉴 | 不借鉴 |
| --- | --- | --- |
| E-01–03 | 引擎校验规格、文件范围和独立验收 | 不复制工具库，不自动合并 |
| E-04–07 | 复用现有适配、会话、部署 | 不将静态证据当通过 |

## 3. 北极星与非目标

### 3.1 一句话

> 同一账号可发起真实任务，换端查看过程与产物，断开后可追溯结果。

### 3.2 非目标（全计划有效，不得顺手做）

- 不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。

## 4. 分层职责

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| WT01 runtime | 执行与恢复、Studio 公共入口 | 端侧界面 |
| WT02 sandbox | 任务环境及策略产品验收 | 通用入口改写 |
| WT03 desktop | Near、打包 | 门户 |
| WT04 portal | 网页及手机网页、会话外壳 | Electron |
| WT05 capabilities | 办公、连接器、技能 | 直接改公共会话外壳 |
| WT06 platform | 后台、模型、部署 | 桌面设置 |
| WT07 integration | 唯一台账、跨线证据、验收 | 代替各线写产品功能 |

## 5. 冻结契约

子规划只能实现这些契约，不能改写。字段名、文件名、事件名、状态名、错误码都以本节为准。确实要改，先改这里，并在第 10 节记下原因。

### C-01 交付记录（G-01）

仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

### C-02 对齐任务（G-02、G-03）

仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。

### C-03 目标环境（G-04）

环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 blocked。不得存凭据或原始业务数据。无开关，回滚同 C-01。

## 6. 关键数据流

```mermaid
flowchart LR
  A[桌面发起] --> B[目标执行服务]
  B --> C[任务事件与产出]
  C --> D[网页和手机网页复核]
  D --> E[独立验收]
  E -->|未通过| F[回原线修订]
  E -->|通过| G[排队申请集成]
```

## 7. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 多线写同一入口 | 接口先由归属线冻结，其他线等合入后重定位；不并发写锁文件或迁移 |
| 模型临时不可用 | 仅 Muse Ember 1.1 不可用时改用 Grok 4.7，记录原因、实际起草与实施者；验收不换人 |
| 总门要求每份子规划有提交 | 验证型条目只补可维护回归测试或测试说明，不制造空提交；纯材料另在交付侧验收 |

## 8. 子规划清单

规划模型和实施模型由用户指定。用户没定的写「待用户指定」，不要替他填。

| 子规划 | 文件名（先放 `pending/`） | 内容 | 差距 | 波次 | 依赖 | 规划模型（用户指定） | 实施模型（用户指定） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ED-001 | 2026-12-15-ed-001-kernels.plan.md | WT01 产品双内核执行 | G-02 | W1a | 无 | Muse Ember 1.1 | Muse Ember 1.1 |
| ED-031 | 2026-12-15-ed-031-task-sandbox.plan.md | WT02 按任务独享及回收 | G-02 | W1a | 无 | Muse Ember 1.1 | Muse Ember 1.1 |
| ED-057 | 2026-12-15-ed-057-desktop-build.plan.md | WT03 当前版构建启动 | G-03 | W1a | 无 | Muse Ember 1.1 | Muse Ember 1.1 |
| ED-079 | 2026-12-15-ed-079-chat-history.plan.md | WT04 多轮历史续聊 | G-03 | W1a | 无 | Muse Ember 1.1 | Muse Ember 1.1 |
| ED-017 | 2026-12-15-ed-017-office-runtime.plan.md | WT05 执行环境办公库 | G-04 | W1a | 无 | Muse Ember 1.1 | Muse Ember 1.1 |
| ED-051 | 2026-12-15-ed-051-model-access.plan.md | WT06 私有模型与用户分配 | G-04 | W1a | 无 | Muse Ember 1.1 | Muse Ember 1.1 |

后续每编号独立成文 `YYYY-MM-DD-ed-NNN-英文短名.plan.md`，按起草日定名，模型与首批相同，除非触发第 7 节。下列为队列非已激活任务：

- W1b：001 后 003；005 独立；031 后 032、033；057 后 061；079 后 078、081；017 后 018、019；125 独立。061 与 078 就绪联 062、008，019 后联 069、072、082。118、124 并行准备，122 依赖二者。
- W2：WT01 002、004、006、007、009–015（007 等 005 和 125 双执行节点）；WT02 034–049、103；WT03 024–025、058–060、063–066、068、070；WT04 026、053–056、073–074、080；WT05 020–022、027–029、083–097；WT06 052、100–102、104–115、129。先必测关联和必须项，建议项不挤占必测；具体依赖在前批证据确认后冻结。
- 交付侧单列 050、075、118–124、126–128、130–138，逐项独立规格仅存交付私仓。075、127 立即澄清，076、077 只在要求明确后启动。W3 复验和材料收口。中标后 016、023、030、050、067、071、098、099、116、117 不进入当前开发队列。

**合入顺序：** 每项独立过门后即排队，公共契约优先；同文件按归属线、消费线依次合入。逐次取得授权，集成后复跑受影响项再同步基线。不得据另一树的未提交代码起草依赖项。

**起草节奏：** 只起草当前这一波的子规划。上一波合入后，再按实际落地的接口起草下一波。

### 验收门

每一波写明由谁验证。验证人由用户指定，不能是这一波的实施模型。

| 波次 | 进入下一波的条件 | 验证人（用户指定） |
| --- | --- | --- |
| W1a | 六份 `check-plan` 均通过，各自完成判定命令在对应树及集成候选版本复跑，C-01 六份通过 | GPT-6.3 Astra |
| W1b | 同账号发起、换端查看、断开后结果留存及下载一致，C-02 与 C-03 对应同次运行 | GPT-6.3 Astra |
| W2 | 按原始用例逐步实测 14 项，40 题两轮保留 80 条原始结果，按正式判分规范验收；缺规范不得通过 | GPT-6.3 Astra |
| W3 | 冻结候选提交和制品摘要，逐项重跑全部激活规格完成命令，以 `agx_flow.py advance --topic enterprise-delivery --run` 执行汇总命令，送测与投标版本核对一致 | GPT-6.3 Astra |

## 9. 子规划必须包含的内容

1. 标题，随后四行：`Planned-with`、`Suggested-Impl-Model`、`Plan-Kind: sub`、`Parent-Plan: 2026-12-15-enterprise-delivery-master`。
2. Goal：一句话。
3. 根因与证据：对应的 G-编号，实际读过的文件路径、符号、行号。
4. In scope / Out of scope：Out of scope 至少包含第 3.2 节里相关的条目。
5. 契约引用：实现哪些 C-编号，字段原样照抄。
6. 改动清单：文件路径、函数或类名、锚点代码、改之前和改之后。
7. FR / NFR / AC：每条 FR 至少一条 `AC-<FR 号>.<序号>`，写明测试文件、测试函数、断言点。
8. 测试命令：能直接复制运行。
9. 完成判定：一条命令，退出码为 0 就算这份子规划做完了。验证人运行的就是这一条。
10. 回滚方式。
11. 越界边界：不得碰的文件或函数。

一个子规划最多跨两个技术栈。跨三个就拆开。

## 10. 变更记录

| 日期 | 变更 | 原因 |
| --- | --- | --- |
| 2026-12-15 | 初稿 | 六线独立取证，按真实依赖滚动起草，确认备用模型 |

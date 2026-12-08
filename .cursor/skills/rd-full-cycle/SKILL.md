---
name: rd-full-cycle
slug: rd-full-cycle
displayName: 研发全链路.Skill
version: "1.0.0"
summary: 把一个需求从澄清、调研、规划、实施、提交、审查带到上线和知识沉淀。主规划和子规划分层，规划模型和实施模型由用户指定，中断可以冻结再续跑，plan 和提交说明都能用脚本校验。
license: Apache-2.0
description: Use when a user wants to take a feature idea, requirement, or bug through a disciplined engineering process from idea to release, resumes interrupted development work, or is unsure which step comes next. 用户说「我想做一个 X 功能」「帮我调研这个开源项目能不能借鉴」「对比几个同类产品再给方案」「写个主规划再拆子规划」「按 plan 开始实施」「终端卡住了，先停一下」「上次做到哪了，接着做」「帮我提交」「提交前审一下」「准备上线」「更新模块总结」时启用。不用于一句话能答完的技术问题、不涉及代码的纯写作，或只想查某个 API 的用法。
metadata:
  author: Damon Li
  version: "1.0.0"
---

# 研发全链路.Skill

把一个需求从一句话带到上线，再把结果写回项目的知识里。一共八个阶段，每个阶段有产物、有门，过不了门就不往下走。

走到哪一步、plan 写得够不够细、提交说明合不合格式，都由本技能目录里的 `scripts/rd_flow.py` 判定。不要凭感觉说「可以了」。

五条规矩贯穿所有阶段：

1. **规格先于代码。** 行为先写进 plan，再实施。要改行为，先改 plan。
2. **测试先于实现。** 每个功能点先写一个失败的测试，看着它失败，再写代码。
3. **证据先于结论。** 说「通过了」「修好了」「已上线」之前，当场运行能证明它的命令，读完输出。
4. **模型由用户指定。** 主规划、子规划、实施各用什么模型，问用户，记下来，写进 plan 和提交。不替他选，不编。
5. **不越界。** 只改需求和 plan 点到的地方。多改一处先问。

English readers: see [references/quickstart-en.md](references/quickstart-en.md).

## 什么时候用

对照用户的原话：

| 用户在说 | 从哪个阶段开始 |
| --- | --- |
| 我想做一个功能 / 有个需求 / 有个想法 | 1 澄清 |
| 帮我看看这个开源项目能不能借鉴 / 对比几个同类产品 | 1 澄清（先定调研问题），再 2 调研 |
| 写个方案 / 主规划 / 拆成几个子规划 | 3 规划 |
| 按这份 plan 开始做 | 4 实施 |
| 终端卡住了 / 断网了 / 先停一下 | 4 实施里的冻结 |
| 上次做到哪了 / 接着做 | 先 `status`，有冻结记录就 `resume` |
| 帮我提交 | 5 提交 |
| 提交前审一下 / 这份 plan 做完了，看看对不对 | 6 审查 |
| 准备合并 / 发版 / 部署 | 7 上线 |
| 更新模块总结 / 把这次的改动记下来 | 8 沉淀 |
| 不知道下一步该干什么 | `status` |

## 什么时候不用

- 一句话能答完的技术问题，或只想查某个接口怎么用。
- 不涉及代码的纯写作。
- 用户明确说「不用走流程，直接改这一行」。照做，但第 2、3、5 条规矩仍然适用。

## 边界

| 项目 | 约定 |
| --- | --- |
| 系统 | Windows、macOS、Linux。Python 3.8 或更高，只用标准库。阶段 4 之后需要 Git |
| 脚本会写哪里 | 仓库里的 `.rdflow/`、规划目录、调研目录。其余文件不碰 |
| 脚本不做什么 | 不联网，不提交，不推送，不部署，不改写 Git 历史 |
| 唯一会执行外部命令的地方 | `advance --run "<命令>"` 会实际运行你给的测试命令并记录结果 |
| 对外的动作 | 推送、建合并请求、打标签、发布、部署、数据迁移，每一步都要用户明确同意 |
| 敏感信息 | plan 和提交说明里不写客户名称、内网地址、密钥。脚本发现疑似密钥会拒绝，并且不把它再打印一遍 |
| 本机文件 | `.rdflow/local/` 放冻结记录和提交草稿，已被忽略，不提交 |

## 八个阶段

| 阶段 | 做什么 | 产物 | 过门的条件 | 细则 |
| --- | --- | --- | --- | --- |
| 1 澄清 | 把需求问清楚，定规模，给方案 | 需求简报 `brief.md` | 简报写完，有问题、成功标准、非目标 | [01-clarify.md](references/01-clarify.md) |
| 2 调研 | 看相似的开源项目和同类产品，对照本项目现状 | 调研台账、差距分析、方案书 | 台账 S0–S8 完成，方案书有结论；或写明原因跳过 | [02-research.md](references/02-research.md) |
| 3 规划 | 写主规划和子规划 | `*.plan.md` | plan 通过校验并移出 `pending/`，模型已由用户指定 | [03-plan.md](references/03-plan.md) |
| 4 实施 | 逐个功能点先写测试再实现 | 代码和测试 | 当前功能点的测试通过 | [04-implement.md](references/04-implement.md) |
| 5 提交 | 按固定格式提交 | 带需求条目和 trailer 的提交 | 提交说明通过校验 | [05-commit.md](references/05-commit.md) |
| 6 审查 | 先对照规格，再看代码质量 | 审查报告 | 没有必须修的问题；离开这三步时整套测试真的跑过并通过 | [06-review.md](references/06-review.md) |
| 7 上线 | 合并、发版、部署、验证 | 上线记录 | 处理结果和证据已记录 | [07-ship.md](references/07-ship.md) |
| 8 沉淀 | 更新模块总结，归档 plan | 模块总结 | 写明更新了什么，或写明为什么跳过 | [08-knowledge.md](references/08-knowledge.md) |

```mermaid
flowchart LR
  clarify["1 澄清"] --> research["2 调研"]
  research -->|"带着证据再收敛一次"| clarify
  research --> plan["3 规划"]
  plan --> build["4 实施"]
  build --> commit["5 提交"]
  commit --> review["6 审查"]
  review -->|"有问题就修"| build
  review -->|"还有功能点"| build
  review --> ship["7 上线"]
  ship --> learn["8 沉淀"]
  learn -.->|"下一次调研的起点"| research
```

阶段 4、5、6 是一个循环，每个功能点转一圈：实现、提交、对照这条需求自查一遍。一份 plan 的功能点全部做完后，再做一次完整审查。台账里这三步合成一个状态，叫「实施、提交、审查」。

**功能点**指 plan 里的一条 FR 连同它的 AC。几条 FR 分不开时（例如同一个函数的正常路径和出错路径）可以合成一个功能点。

脚本能查的门：简报写没写完、调研台账和结论、plan 的完整度和位置、模型有没有记录、提交说明的格式、测试命令的退出码。脚本查不了的：方案是否经用户确认、审查有没有做、部署后有没有验证。这些靠如实执行。

**进入某个阶段时，先把那一行的细则文件读完，再动手。** 本文件只给顺序和硬规矩。

## 先定规模

| 规模 | 判据 | 怎么走 |
| --- | --- | --- |
| S 小修 | 原因清楚，改动在一两个文件以内，不改接口 | 一段话的需求 → 先写测试再修 → 按格式提交 → 对着需求看一遍 diff → 验证。不调研，不写 plan，不建工作项，可以直接在当前分支上改 |
| M 单功能 | 一个技术栈内的一个功能 | 八个阶段都走，一份 plan |
| L 大特性 | 跨两个以上技术栈，或分几波交付，或有外部方案要比较 | 八个阶段都走，主规划加若干子规划 |

拿不准就往大的一档定，再和用户确认。小修不要硬套全流程。

## 助手按这个顺序做

脚本和本文件在同一个技能目录。下文的 `scripts/rd_flow.py` 要换成技能目录下的实际路径；在项目仓库里运行，或者加 `--repo <仓库路径>`。Windows 上把 `python3` 换成 `py -3`。脚本自己打印出来的「下一步」优先照做。

### 0. 先看现在在哪

```bash
python3 scripts/rd_flow.py init      # 每个仓库只做一次，S 级也做
python3 scripts/rd_flow.py status    # 加 --topic <名称> 看某个工作项的明细，包括已完成的
```

`init` 写下规划目录、调研目录和提交署名。署名默认取 `git config user.name`，它决定提交末尾有没有 `Made-with` 一行；要换用 `--signer "<署名>"`，不要署名用 `--signer ""`。`--test-command "<命令>"` 可以记下整套测试的默认命令。

`.rdflow/config.json`、`.rdflow/.gitignore` 和 `.rdflow/items/` 要提交，单独用一个 `chore` 提交，不和功能代码混在一起。仓库第一次 `init` 时最好在主干上提交配置，各分支共用同一份约定。`status` 会提醒它们还没提交。

`status` 提示有冻结记录时，先 `resume`，别的都往后放。M、L 级的新需求从 `start` 开始：

```bash
python3 scripts/rd_flow.py start --topic <名称> --size S|M|L
```

每个阶段做完，用 `advance` 过门。门没过时它会列出缺什么，退出码 2：

```bash
python3 scripts/rd_flow.py advance --topic <名称>
```

### 1. 澄清

- 先读项目现状，再提问。一次只问一个问题，能给选项就给选项。
- 给两到三个方案和各自的代价，说推荐哪个，由用户拍板。只有一种合理做法时写一个并说明原因。用户没要的能力不进方案。
- 把要去外面找答案的事写成「调研问题」。调研做完再回来收敛一次，定下方案。
- 产物是 `<调研目录>/<工作项>/brief.md`。

### 2. 调研

- 开源仓库先克隆并锁定提交号，结论以本地源码为准。产品以亲手试用和官方资料为准。博客和自动生成的项目百科只能当线索。
- **先核对本项目现状**（路径加符号），再说「我们缺什么」。
- 结论由差距的优先级推出：`ADOPT`、`SELECTIVE_ADOPT`、`DO_NOT_ADOPT`。要进入实施的条目必须有一手证据。
- 克隆失败就停，不下结论。调研期间不改生产代码。
- 不需要调研时：`advance --topic <名称> --skip "原因"`。

### 3. 规划

- **先问用户**：主规划用哪个模型写，子规划用哪个模型写，实施用哪个模型。`models` 的三个参数都可以单独给；M 级的单份 plan 用 `--sub-plan` 记规划模型。然后：

```bash
python3 scripts/rd_flow.py models --topic <名称> --master-plan "<模型>" --sub-plan "<模型>" --impl "<模型>"
python3 scripts/rd_flow.py new-plan --kind master|sub|single --name <名称> --plan-model "<模型>" --topic <名称>
python3 scripts/rd_flow.py check-plan <plan 路径>
python3 scripts/rd_flow.py activate-plan <plan 路径>     # 开始实施前才做
```

- 主规划只定判断、冻结契约、子规划清单、波次和验收门，不写具体改哪一行。
- 子规划要写到「一个中等能力的模型不看这次对话也能做完」：文件、符号、锚点代码、改之前改之后、每条 FR 配能执行的 AC。
- 新 plan 先放 `pending/`。只起草当前这一波的子规划。
- 已有的 plan 用 `link-plan <plan> --topic <名称>` 登记到工作项。
- 项目已经在用 OpenSpec 时，变更目录就是 plan 的载体，对应关系见细则。

### 4. 实施

- 开工前：plan 已激活；开好分支；跑一遍现有测试并记下结果。
- 每个功能点：写失败的测试 → 确认它因为「功能还没有」而失败 → 写最少的代码 → 确认全部通过 → 整理。
- 先写了实现就删掉，从测试重来。
- 查问题先找根因。连续三次修复都没解决，停下来和用户讨论。
- 用子代理时，子代理用用户指定的实施模型；它说「做完了」不算，自己看 diff、自己跑测试。

### 5. 提交

节奏不固定，听用户的。格式固定：

```bash
python3 scripts/rd_flow.py commit-msg --type feat --scope <模块> --desc "<英文标题>" \
  --why "<改了什么，为什么>" --fr "<需求>" --ac "<怎么验证>" \
  --plan <Plan-Id> --impl-model "<用户说的实施模型>"
git add <这个功能点的文件>
git commit --cleanup=whitespace -F .rdflow/local/COMMIT_MSG
python3 scripts/rd_flow.py check-commit
```

- 一个提交只装一个功能点：实现加它的测试。plan 文件随代码一起提交。
- 提交里的 FR、AC 从 1 重新编号。有 plan 时在描述末尾注明 plan 里的编号，如「（plan FR-2）」。
- trailer 只有五种，顺序固定：`Plan-Id`、`Plan-File`、`Plan-Model`、`Impl-Model`、`Made-with`。
- 不把 AI 工具写成署名者。模型只记在 `Plan-Model` 和 `Impl-Model` 里。
- 先把提交计划给用户看，他确认后再提交。他明确说过「直接提交」「不用确认」才省掉这一步；催得急不算。
- 不知道实施模型时，`commit-msg` 会给出预览并拒绝写草稿。把预览和这一个问题一起发给用户，不要提交。

### 6. 审查

- 用 `trace --plan <Plan-Id>` 圈出这份 plan 名下的提交，加上未提交的改动。
- 先逐条对照 FR、NFR、AC，再看代码质量。规格没过就先不看质量。
- 有子代理就让一个不带这次对话历史的子代理来审。
- 有问题：最小修复 → 重跑测试 → 按格式提交 → 再审。
- 报告发在对话里。要换一个模型来审时，先问用户用哪个。

全部功能点做完、审完，离开这三步：

```bash
python3 scripts/rd_flow.py advance --topic <名称> --run "<整套测试的命令>"
```

脚本会真的执行这条命令，退出码不是 0 就过不了门。不写 `--run` 时用 `init` 记下的默认命令。这道门还要求：登记的 plan 都已激活并通过校验；每份子规划或单份规划名下都有提交，说明格式都对；已跟踪的文件没有未提交的改动（无关的改动用 `--allow-dirty "原因"`）。

### 7. 上线

- 合并方式给用户四个选项：本地合并、推送并建合并请求、先保留、丢弃。不要替他选。
- 合并之后在合并的结果上再跑一遍测试。
- 推送、发版、部署、迁移，各自都要用户同意。没成功就说「尚未」，并给出原样的错误。
- 做完记录：`advance --topic <名称> --outcome merged|pr|released|deployed|kept|discarded --note "<证据>"`。

### 8. 沉淀

- 用 `scripts/scan_changes.py` 的 `plan` 和 `checkpoint` 更新模块总结。每个模块以自己上次更新时的提交号为基线。
- 在主规划里记下子规划的完成情况和偏离。做完的 plan 不删。
- 以后还会遇到的教训，给用户看过再写进项目规则。
- 做完：`advance --topic <名称> --note "<更新了什么>"`。项目还没有模块总结、这次也不建时：`--skip "<原因>" --note "<另外做了什么>"`。

## 模型由用户指定

| 时刻 | 做什么 |
| --- | --- |
| 开始规划 | 问用户三个模型：主规划、子规划、实施。用 `models` 记下 |
| 用户说「你推荐」 | 按 [03-plan.md](references/03-plan.md) 的档位表给建议，等他确认再记 |
| 用户说「你定，别再问我」 | 规划由当前会话的模型来写，`Planned-with` 写它；子规划的 `Suggested-Impl-Model` 写「待用户指定」。plan 写完、通过 `check-plan` 后停在规划的门前，等用户回来只问实施模型这一个问题。不写你没在用的模型名 |
| 起草 plan | `new-plan --plan-model` 必填。plan 头部的 `Planned-with` 写实际起草的模型。主规划的 `Suggested-Impl-Model` 用脚本的默认值 |
| 用户指定了模型，而你确知当前会话不是它 | 直接说出来，让用户选：切换模型、派一个指定模型的子代理、或改由当前会话来写。他没回答之前，不要写完再标成指定的模型 |
| 用户明确说「按这个名字记」 | 按他说的记。你有相反的信息就说一句；记录以他的决定为准，不自己改，也不瞒着 |
| 提交 | `Impl-Model` 写这次实际用的实施模型，由用户告诉你。代码是手写的、没用模型，写 `human` |
| 不知道自己是什么模型 | 问用户 |

`models`、`new-plan --plan-model`、`commit-msg --impl-model` 不接受 `TBD`、「待定」、「待用户指定」、留空和尖括号占位。「待用户指定」只能写在 plan 头部的 `Suggested-Impl-Model`。规划的门要求实施模型已经记录，所以最晚在开工前问。

## 冻结与续跑

终端没有输出、工具反复超时、断网、缺凭据、要换会话、用户说先停，都先冻结：

```bash
python3 scripts/rd_flow.py freeze --topic <名称> --plan <plan 路径> \
  --task "<正在做的功能点>" --state red|green|unknown \
  --cmd "<最后一条命令>" --reason "<为什么停>" --next "<回来后第一件事>"
```

- `--state` 填你最后一次**实际看到**的结果。这一版代码的结果没拿到就填 `unknown`，把上一次看到的写进 `--reason`。
- 没有工作项或 plan 时，省略 `--topic` 和 `--plan`。
- 冻结之后不改代码，不开新的功能点，不 `stash`、`reset`、`checkout`、`clean`，不杀来历不明的进程。只读的检查可以做。
- 不把卡住的命令原样再跑。想自己再试，只能换一个新终端、加超时、把输出写进日志地跑**一次**；仍然卡住就等用户。
- 用户希望「回来就看到做完」也一样。如实告诉他停在哪、为什么停、回来后怎么继续。

回来时：

```bash
python3 scripts/rd_flow.py resume          # 读出记录，并对比分支、提交号、改动清单和内容有没有变
python3 scripts/rd_flow.py resume --done   # 重跑测试、弄清哪些通过哪些失败之后
```

续跑以**现在的测试结果**为准，不以记忆为准。`--done` 不要求全部通过，只要求你已经清楚现状。失败的是当前功能点自己的测试，就接着把它做完；失败的是别的测试，只做最小修复。没来得及冻结就断了，`resume` 会给出找回现场的顺序。

## 用户不在线时

| 情况 | 做法 |
| --- | --- |
| 不需要他决定的本地工作：写简报、调研、起草 plan、实施已经激活的 plan | 继续做，照常记录 |
| 方案的取舍 | 按推荐方案继续，在简报里写明「未经用户确认」 |
| 模型、合并方式、要不要建模块总结 | 做到门前停下，把问题列出来。不替他选 |
| 提交 | 他说过「直接提交」才提交；否则把提交计划准备好等他 |
| 推送、发版、部署、迁移 | 一律等他 |
| 终端卡住、缺凭据 | 冻结，见上一节 |

他回来时，先说停在哪、还差他回答什么。

## 出错了怎么办

先看脚本印出的「下一步」。

| 你看到的 | 含义和下一步 |
| --- | --- |
| 退出码 0 | 这一步完成。`commit-msg` 成功只表示草稿写好了，还没有提交 |
| 退出码 1 | 环境问题：这里不是 Git 仓库，或 `self-test` 有失败项 |
| 退出码 2 | 参数不对，或门没过。正文列出了缺什么，补上再跑 |
| 退出码 3 | 提交说明里有疑似密钥。文件没有写，报错只给行号和类型 |
| 「规划模型由用户指定」 | 去问用户，再带 `--plan-model` 重跑 |
| 「预览（缺实施模型，没有写文件）」 | 把预览和「这次实施用的是哪个模型」一起发给用户，等他回答 |
| 「还在 pending/」 | 先 `check-plan`，再 `activate-plan` |
| 「还有 N 处已跟踪文件没提交」 | 属于这个工作项就提交；无关就加 `--allow-dirty "原因"`。不要 stash 别人的改动 |
| 「测试命令退出码是 N」 | 测试没过。回到阶段 4 修，不要换一条能过的命令 |
| 提交后 `##` 开头的两行不见了 | 提交时漏了 `--cleanup=whitespace`，或加了 `-e`。用 `git commit --amend --cleanup=whitespace -F` 重写（仅限还没推送的提交） |
| 中文乱码 | Windows 命令提示符先执行 `set PYTHONUTF8=1`，PowerShell 用 `$env:PYTHONUTF8=1` |

## 不能违反

| 借口 | 实际要求 |
| --- | --- |
| 需求很清楚，直接写代码 | 至少写一段需求，定下规模和非目标 |
| 对方项目很有名，照着做就行 | 锁版本、读源码，并先核对本项目现状 |
| 用户没说用什么模型，我先填一个 | 问用户。模型名不编、不留空 |
| plan 写个大概，实施时再看 | `check-plan` 不过不开工 |
| 实施中发现契约不合适，直接按新的写 | 先改主规划并记原因，再改代码 |
| 先写实现，测试后面补 | 先写失败的测试。先写了实现就删掉重来 |
| 终端卡了，再跑一次试试 | 先 `freeze` |
| 我记得上次做到哪了 | 以 `resume` 和现在的测试结果为准 |
| 提交说明写一句就行 | 格式固定。`check-commit` 不过不算提交好了 |
| 顺手把旁边的代码也优化了 | 清单以外的改动先问用户 |
| 测试应该能过 | 现在就跑，读完输出再说 |
| 子代理说做完了 | 看 diff，自己跑测试 |
| 推送超时，大概成功了 | 查实际状态。没成功就说尚未 |
| 用户很急，先推上去再说 | 对外的动作每一步都要他明确同意 |
| 小改动不用更新总结 | 有工作项的用 `--skip` 写明原因；没建工作项的 S 级在汇报里说一句。不要悄悄跳过 |

## 和其他技能一起用

本技能自成一体，不依赖别的技能。环境里另外装了下面这些技能时，可以在对应阶段用它们做更细的展开；产物位置、plan 头部、提交格式、模型由用户指定这几件事，以本技能为准。

| 阶段 | 可以并用的 |
| --- | --- |
| 1 澄清 | superpowers 的 brainstorming |
| 3 规划 | superpowers 的 writing-plans；OpenSpec |
| 4 实施 | superpowers 的 test-driven-development、systematic-debugging、subagent-driven-development、using-git-worktrees |
| 6 审查 | superpowers 的 requesting-code-review、receiving-code-review |
| 7 上线 | superpowers 的 verification-before-completion、finishing-a-development-branch |

不要把别的技能的全文粘进本技能，也不要把本技能并进别人的技能。

## 维护这个技能

发布或接手之前先运行：

```bash
python3 scripts/rd_flow.py self-test
```

自检不联网、不提交。它在临时仓库里把八个阶段的门走一遍，检查提交格式的十几种错误都能被拦住，并检查技能文件本身：头部两个版本号一致、文档里的链接都存在、每个子命令都写进了本文件。有一项失败就不要发布。

会过时的内容集中在这里：

| 内容 | 写在哪 | 怎么核对 |
| --- | --- | --- |
| 提交类型和 trailer 白名单 | `scripts/rd_flow.py` 的 `COMMIT_TYPES`、`TRAILER_ORDER`，以及 [05-commit.md](references/05-commit.md) | 两处一致；`self-test` 通过 |
| plan 必备章节 | `scripts/rd_flow.py` 的 `MASTER_SECTIONS`、`WORK_SECTIONS`，以及 `templates/` 下两份 plan 模板 | 模板写完后能通过 `check-plan`（自检会验） |
| 模块总结脚本 | `scripts/scan_changes.py` 和 [module-summaries-reference.md](references/module-summaries-reference.md) | 脚本原样打包，不在这里改 |
| OpenSpec 的目录对应 | [03-plan.md](references/03-plan.md) 最后一节 | 对照 OpenSpec 当前版本的目录结构 |

上次核对：2026-12-08。

## 本技能里的文件

| 文件 | 什么时候打开 |
| --- | --- |
| `scripts/rd_flow.py` | 看进度、过门、起草和校验 plan、生成和校验提交说明、冻结和续跑、自检 |
| `scripts/scan_changes.py` | 阶段 8 更新模块总结 |
| `templates/` | `brief.md`、`research-meta.md`、`master.plan.md`、`sub.plan.md` |
| [references/01-clarify.md](references/01-clarify.md) | 进入澄清 |
| [references/02-research.md](references/02-research.md) | 进入调研 |
| [references/03-plan.md](references/03-plan.md) | 进入规划；用户让你推荐模型 |
| [references/04-implement.md](references/04-implement.md) | 进入实施；要冻结或续跑；查问题 |
| [references/05-commit.md](references/05-commit.md) | 要提交 |
| [references/06-review.md](references/06-review.md) | 要审查，或收到审查意见 |
| [references/07-ship.md](references/07-ship.md) | 要合并、发版、部署 |
| [references/08-knowledge.md](references/08-knowledge.md) | 要更新模块总结、归档 plan |
| [references/module-summaries-reference.md](references/module-summaries-reference.md) | 第一次扫描模块、调整模块划分、处理受阻的更新 |
| [references/examples.md](references/examples.md) | 想对照一个完整的例子 |
| [references/faq.md](references/faq.md) | 用户问「为什么要这样」 |
| [references/quickstart-en.md](references/quickstart-en.md) | English quick start |
| [references/credits.md](references/credits.md) | 来源与许可 |

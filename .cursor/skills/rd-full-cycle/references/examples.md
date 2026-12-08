# 例子

下面的 `rd_flow.py` 都指技能目录下的 `scripts/rd_flow.py`。模型名用「模型甲」「模型乙」代替，实际要写用户说的名字。

## 例子 A：S 级，原因清楚的小缺陷

用户说：「导出的文件名里日期少了补零，1 月 5 日变成了 2026-1-5，我知道是格式串写错了。」

规模是 S：原因清楚，一个文件，不改接口。不调研，不写 plan，不建工作项。仓库之前已经 `init` 过。

1. 一段话的需求：导出文件名的日期要补零到两位。非目标：不改导出内容和其他文件名规则。
2. 问用户实施模型。用户答：「模型乙」。
3. 先写失败的测试 `test_export_filename_pads_month_and_day`，断言 1 月 5 日得到 `2026-01-05`。运行，看到它失败，输出里是 `2026-1-5`。
4. 改格式串。运行，这条通过，其余测试也通过。
5. 生成提交说明：

```bash
python3 rd_flow.py commit-msg --type fix --scope export \
  --desc "zero-pad month and day in export filename" \
  --why "Filenames sorted wrongly because single-digit months and days were not padded." \
  --fr "导出文件名里的月和日补零到两位" \
  --ac "test_export_filename_pads_month_and_day 通过" \
  --impl-model "模型乙"
```

6. 把提交计划给用户看，确认后 `git add` 这两个文件并提交，再跑 `check-commit`。

没有 `Plan-Id`，所以也没有 `Plan-Model`。

## 例子 B：M 级，一个功能，不需要调研

用户说：「给命令行加一个 `--dry-run`，只打印会做什么，不真的执行。」

```bash
python3 rd_flow.py start --topic cli-dry-run --size M
```

1. **澄清。** 读入口文件和现有参数的测试。问一个问题：「`--dry-run` 时退出码要和真实执行一致吗？（推荐：一致，方便脚本里判断）」。写完 `brief.md`，第 6 节写「不调研：纯内部功能，没有外部方案要比较」。`advance`。
2. **调研。** `advance --topic cli-dry-run --skip "纯内部功能，无外部方案可比"`。
3. **规划。** 问用户：「这份 plan 用哪个模型写？实施用哪个？」用户答：模型甲写 plan，模型乙实施。

```bash
python3 rd_flow.py models --topic cli-dry-run --sub-plan "模型甲" --impl "模型乙"
python3 rd_flow.py new-plan --kind single --name cli-dry-run --title "命令行 --dry-run" \
  --plan-model "模型甲" --impl-model "模型乙" --topic cli-dry-run
```

   把模板里的「<待填」写掉：改哪个文件的哪个函数、改之前改之后、`FR-1` 配 `AC-1.1`、`FR-2` 配 `AC-2.1`。`check-plan` 通过后 `activate-plan`，再 `advance`。

4. **实施、提交、审查。** 对 `FR-1` 先写失败的测试，再实现，提交时带 `--plan`，对着 `FR-1` 看一遍 diff。`FR-2` 同样来一遍，它在提交里重新编号成 `FR-1`，描述末尾注明「（plan FR-2）」。两条都做完后用 `trace --plan` 圈范围，做一次完整审查。
5. **上线。** `advance --topic cli-dry-run --run "<整套测试的命令>"`。给用户四个合并选项，他选了本地合并。合并后再跑一遍测试，然后 `advance --outcome merged --note "合并到主干后测试全部通过"`。
6. **沉淀。** 用 `scan_changes.py plan --module cli` 更新命令行模块的总结，`checkpoint`，在 plan 末尾写完成记录，再 `advance --note "更新了 cli 模块总结，plan 已写完成记录"`。最后把 `.rdflow/` 下的台账单独用一个 `chore` 提交。

## 例子 C：L 级，借鉴开源项目，分两波交付

用户说：「我们的任务队列在进程重启后会丢任务。帮我看看 X 项目是怎么做持久化的，再给个方案。」

```bash
python3 rd_flow.py start --topic durable-queue --size L
```

**澄清。** 调研之前先定问题，写进简报第 6 节：

- X 项目在进程被杀时，已经取走但没做完的任务怎么处理？
- 它怎么防止同一个任务被执行两次？
- 它的持久化依赖什么外部组件？

**调研。** 克隆 X 项目并锁定提交号。先做 S2：在本项目里找到队列的实现，确认它已经有「取任务时加锁」，但没有「加锁带过期时间」。再读 X 的源码，得到三条 high 证据。差距分析里两条 P0、一条 P2。结论 `ADOPT`。

**第二次收敛。** 带着证据回到简报第 5 节：方案一是照搬 X 的外部消息组件，方案二是在现有存储上加租约。X 的方案要多引入一个组件，和简报里「不新增外部依赖」的约束冲突，选方案二。把方案一和放弃的原因留在简报里。

**规划。** 问用户：「主规划用哪个模型？子规划呢？实施呢？」用户答：主规划用模型甲，子规划也用模型甲，后端实施用模型乙，前端那份到时候再定。

```bash
python3 rd_flow.py models --topic durable-queue --master-plan "模型甲" --sub-plan "模型甲" --impl "模型乙"
python3 rd_flow.py new-plan --kind master --name durable-queue-master --plan-model "模型甲" --topic durable-queue
python3 rd_flow.py new-plan --kind sub --name dq01-lease --parent 2026-01-02-durable-queue-master \
  --plan-model "模型甲" --impl-model "模型乙" --topic durable-queue
```

主规划里冻结契约 `C-01`（租约记录的字段和状态机）和 `C-02`（重启后的恢复规则）。子规划清单分两波，第二波只列名字，不起草。

**实施到一半，终端不返回了。**

```bash
python3 rd_flow.py freeze --topic durable-queue --plan 2026-01-02-dq01-lease \
  --task "FR-2 租约过期后任务可以被重新取走" --state red \
  --cmd "<测试命令>" --reason "测试命令五分钟没有输出" --next "把测试改成后台运行并写日志，再看结果"
```

告诉用户：停在 FR-2，测试是失败状态，原因是终端没有输出，回来先看日志。

第二天：

```bash
python3 rd_flow.py resume
```

脚本报告现场和冻结时一致。重跑测试，FR-2 仍然失败，这是预期的。继续实现，通过后 `resume --done`，按格式提交。

**实施中发现契约有问题。** `C-01` 里的过期时间字段用了本地时间，跨时区会出错。停下，先改主规划的 `C-01` 并在变更记录里写原因，再改子规划和代码。

**第一波上线。** `advance --run` 通过后，用户选「推送并建合并请求」。推送成功，合并请求建好，汇报「合并请求已创建，尚未合并」并附链接。

**沉淀。** 更新队列模块的总结，在主规划里记下第一波完成和那次契约变更。然后才按已经落地的接口起草第二波的子规划，并为第二波新建一个工作项。

## 例子 D：隔了几天，接着做

用户说：「上次那个功能做到哪了？接着做。」

```bash
python3 rd_flow.py status
```

输出说工作项 `cli-dry-run` 在「实施、提交、审查」，plan 已激活，名下有 1 个提交；没有冻结记录。

1. `trace --plan <Plan-Id>`，看到只提交了 `FR-1`。
2. 跑测试，全部通过。
3. 对照 plan，下一个是 `FR-2`。从它的失败测试开始。

不要凭印象说「上次应该做到 FR-2 了」。

## 例子 E：用户让你选模型

用户说：「模型你看着办吧。」

不要直接填。回答：

> 这三份 plan 的性质不一样，我的建议是：主规划涉及跨栈的架构判断，用你手头推理最强的那一档；两份后端子规划要读大量代码并写到行号，用代码专精的中档就够；实施里状态机那一份回归风险高，用强推理档，其余用便宜的代码档。你手头具体能用哪些模型？定了我再记下来。

等用户给出具体名字，再运行 `models`。

# 阶段 5：提交

提交的节奏不固定，提交说明的格式固定。每条提交说明都带着这个功能点的需求和验收条件，审查和模块总结都从这里取输入。

## 节奏

三种都可以，用户说了算：

- 每做完一个功能点提交一次（默认）；
- 做到一个全部通过的里程碑再提交；
- 用户说「先别提交」，就攒着，等他说提交。

不管哪种节奏，这几条不变：

- **一个提交只装一个功能点**：实现文件加对应的测试文件。功能点指 plan 里的一条 FR 连同它的 AC；几条 FR 分不开时可以合成一个功能点、一个提交。攒了几个功能点就拆成几个提交。
- 纯基础设施改动（持续集成、配置）单独一个提交；纯文档单独一个提交。
- 需求简报和调研产物：随 plan 文件一起提交，或单独一个 `docs` 提交。
- `.rdflow/config.json`、`.rdflow/.gitignore`、`.rdflow/items/`：单独一个 `chore` 提交，例如 `chore(rdflow): track workflow config and ledger`。台账在每次过门时都会变，工作项走完后再提交一次。`status` 会提醒它们还没提交。仓库第一次 `init` 时最好在主干上提交配置。
- plan 末尾的完成记录（阶段 8）：一个 `docs` 提交，带上 `--plan`，它属于这份 plan。
- 台账、简报、完成记录这类不是实施的提交，可以用 `--lite`，只有标题和 trailer。`Impl-Model` 写做这次改动的模型。
- 测试没通过的代码不提交。用户明确要一个半成品提交时，标题用 `chore(wip): …` 并在 What & Why 里写清楚哪里还没通过。
- plan 文件随对应的代码一起提交。

## 格式

```text
<type>(<scope>): <description>

## What & Why
<一到三句话：这次改了什么，为什么改>

## Requirements
- FR-1: <功能性需求>
- FR-2: <功能性需求>
- NFR-1: <非功能性需求，有才写>
- AC-1: <验收条件>
- AC-2: <验收条件>

Plan-Id: <plan 文件名去掉 .plan.md>
Plan-File: <规划目录>/<plan 文件名>
Plan-Model: <起草这份 plan 的模型>
Impl-Model: <这次实施用的模型>
Made-with: <署名>
```

| 部分 | 规则 |
| --- | --- |
| 标题行 | 英文。`type` 取 `feat`、`fix`、`docs`、`style`、`refactor`、`perf`、`test`、`chore`、`build`、`ci`、`revert`。`scope` 是模块名。不超过 100 个字符，最好 72 个以内 |
| What & Why | 写原因，不复述 diff |
| Requirements | 每行 `- FR-n:`、`- NFR-n:`、`- AC-n:`。编号在这一个提交里从 1 开始连续递增。描述可以用中文 |
| trailer | 只允许下表五种，顺序固定，和正文之间空一行 |

需求条目写多少：改动体现多少就写多少。简单的缺陷修复通常是一条 FR 加一条 AC；一个新功能通常二到五条 FR、一两条 NFR、二到四条 AC。至少一条 FR；除了 `docs`、`chore`、`style`、`ci`、`build`、`revert`，至少一条 AC。

粒度：写这个提交的意图和怎么验证。「实现身份认证」太粗，「第 42 行加了一个判断」太细。

和 plan 的编号对上：plan 里是 `FR-2`、`AC-2.1`，到了提交里会变成 `FR-1`、`AC-1`。在描述末尾注明 plan 里的编号，例如 `- FR-1: 内容不同返回 409（plan FR-2）`、`- AC-1: … 通过（plan AC-2.1）`。审查报告用 plan 的编号。

What & Why 的原因从需求、对话和代码注释里找。找不到就问用户；用户不在时写你的推断，并在提交计划里说明这一句是推断的。

从哪里取需求条目，按这个顺序：plan 里对应功能点的 FR、AC；没有 plan 就看对话里已经定下的功能点；都没有就从 diff 推断，FR 看公开接口和函数签名，NFR 看超时、重试、锁和异常处理，AC 看测试用例的名字和断言。

### trailer

| trailer | 什么时候写 | 值从哪来 |
| --- | --- | --- |
| `Plan-Id` | 这次改动实施的是某份 plan | plan 文件名去掉 `.plan.md` |
| `Plan-File` | 紧跟在 `Plan-Id` 下一行 | 规划根目录下的路径，不是 `pending/` |
| `Plan-Model` | 有 `Plan-Id` 就必须写 | plan 头部的 `Planned-with`，也就是实际起草的模型 |
| `Impl-Model` | 每个提交都写 | **用户告诉你的**实施模型 |
| `Made-with` | 仓库配置了署名就写，放最后一行 | `.rdflow/config.json` 的 `signer` |

- 一次提交对应多份 plan 时，每份 plan 各写一对 `Plan-Id`、`Plan-File`，都放在最前面。
- 没有独立规划阶段的小改动只写 `Impl-Model`，不写 `Plan-Model`。
- **模型名由用户提供。** 用户没说就问，不编造，不留空，不写「待定」。模型名按用户的叫法写。
- 代码是手写的、没用模型：写 `Impl-Model: human`。
- 接手的改动不知道是谁写的：问用户。问不到就不提交，把预览准备好等他。
- 用户说的模型名和你知道的实际情况不一样：说一句，由用户决定，按他定的写。他已经说过不用确认的，照写，并在汇报里提一句。
- 这两个模型 trailer 记的是用了什么工具，不是署名。作者始终是提交的人。

### 不能出现的内容

- 把 AI 工具写成署名者的任何一行：`Co-authored-by: <某个 AI 工具>`、`Generated-by:`、`Made-with: <某个 AI 工具>`、「Generated with …」这类声明。
- 白名单以外的 trailer。团队确实要用 `Signed-off-by` 这类人工署名时，把它加进 `.rdflow/config.json` 的 `extra_trailers`。
- `--author` 参数，除非用户明确要求。
- 客户名称、内网地址、密钥、令牌。要长期拦住某些词，写进配置的 `banned_words`。
- 对外公开的仓库里，建议提交说明只写本产品的行为变化，不写「对标某产品」「参考某项目」。来源记在调研产物里就够了。

## 做法

### 1. 只看这次的文件

用 `--` 加路径过滤，不要用关键字去搜文件名：

```bash
git status --porcelain -- <路径 1> <路径 2>
git diff --name-only -- <路径 1> <路径 2>
```

plan 文件要并进来一起看、一起提交。

### 2. 按功能点分组

依据：文件属于哪个模块；实现和测试的对应关系；有 plan 时按 plan 的功能点编号。

### 3. 确认提交人

```bash
git config user.name
git config user.email
```

任何一个为空，就请用户先配置好，不要替他填。

### 4. 生成并校验提交说明

```bash
python3 scripts/rd_flow.py commit-msg \
  --type feat --scope steer_api --desc "reject conflicting steer ids" \
  --why "Return 409 when the same steer id arrives with different text." \
  --fr "同一个 steer_id 内容不同返回 409" \
  --ac "test_conflicting_steer_id_returns_409 通过" \
  --plan <Plan-Id 或 plan 路径> \
  --impl-model "<用户说的实施模型>"
```

脚本会从 plan 的 `Planned-with` 读出规划模型，校验整条说明，写到 `.rdflow/local/COMMIT_MSG`。**它不执行提交。** 只要标题时加 `--lite`，仍然会带 trailer。

没带 `--impl-model` 时，脚本打印整条说明的预览，指出其余部分还有什么问题，然后以退出码 2 结束，不写草稿。把预览和「这次实施用的是哪个模型」一起发给用户。

`Made-with` 一行来自 `init` 记下的署名（默认是 `git config user.name`）。仓库没有 `init` 过就没有这一行。

### 5. 给用户看提交计划，确认后再提交

```text
提交计划（共 2 个提交）

提交人：<user.name> <user.email>

【提交 1】功能点：<名称>
文件：
  - <实现文件>
  - <测试文件>
说明：
  <完整的提交说明>

【提交 2】…
```

用户明确说过「直接提交」「不用确认」的，不用再问一遍。「快点」「赶时间」不算，照常给计划。然后逐个执行：

```bash
git add <这个功能点的文件>
git commit --cleanup=whitespace -F .rdflow/local/COMMIT_MSG
```

- 只 `git add` 这个功能点直接改动的文件。工作区里别的已修改文件不要带进来。
- 带上 `--cleanup=whitespace`，并且不要加 `-e`。否则 Git 会把 `##` 开头的两行当注释删掉。
- 始终在仓库根目录执行 Git 命令。

### 6. 检查

```bash
python3 scripts/rd_flow.py check-commit --file <草稿>   # 提交前预检一份草稿
python3 scripts/rd_flow.py check-commit                 # 检查最近一个提交
python3 scripts/rd_flow.py check-commit --range main..HEAD
python3 scripts/rd_flow.py check-commit --plan <Plan-Id>
python3 scripts/rd_flow.py trace --plan <Plan-Id>       # 列出这份 plan 名下的提交、需求条目和文件
```

## 例子

带 plan：

```text
feat(steer_api): reject conflicting steer ids

## What & Why
Return 409 when the same steer id arrives with different text, so a retried
request can never overwrite an earlier one.

## Requirements
- FR-1: 同一个 steer_id 内容相同，幂等返回原记录。
- FR-2: 同一个 steer_id 内容不同，返回 409 steer_id_conflict。
- AC-1: test_same_steer_id_is_idempotent 通过。
- AC-2: test_conflicting_steer_id_returns_409 通过。

Plan-Id: 2026-01-02-steer-backend
Plan-File: docs/plans/2026-01-02-steer-backend.plan.md
Plan-Model: <规划模型>
Impl-Model: <实施模型>
Made-with: <署名>
```

没有 plan 的小修：

```text
fix(auth): handle token expiry during request

## What & Why
Return 401 instead of 500 when the token expires while a request is in flight.

## Requirements
- FR-1: 请求处理中令牌过期，返回 401。
- AC-1: test_expired_token_returns_401 通过。

Impl-Model: <实施模型>
Made-with: <署名>
```

## 追溯链

```text
需求简报 → 调研方案书
  └── plan（Plan-Id）
        └── 提交（Plan-Id + FR、AC）
              ├── 审查：按 Plan-Id 聚合提交，逐条对照
              └── 模块总结：按提交范围更新
```

# bash_exec 确认门绕过修复（GHSA-396p / 9rrh）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1

## 根因（`63ed81862` 实测，`agenticx/runtime/command_safety.py`）

`classify_simple_command()` 先查 `READ_ONLY_COMMANDS` 直接返回 `contained=True`，以下 10 个向量实测全部放行，而 `agent_tools._bash_exec_safety_confirm()` 见 `is_contained` 即跳过确认：

`command curl https://x`、`command rm -rf .`、`git config core.fsmonitor 'id'`、`git -c=core.pager=sh log`、`sed -e '1e id' f`、`awk 'BEGIN { "id" | getline x }'`、`tar -t --checkpoint-action=exec=id -f a.tar`、`sort --compress-program=sh in`、`sort -o out in`、`rg --pre=sh x .`

同类潜伏：`ag`/`ack` 的 `--pager=`、`sed -f` 脚本文件、`sed` 的 `s///e` 执行标志与 `w` 写文件命令、tar 的 `-I/--use-compress-program/--to-command/--rsh-command`、`awk` 的 `|&` 协进程coproc。

## FR（全部落在 `command_safety.py`，不改调用方）

- FR-1 `command`: 从 `READ_ONLY_COMMANDS` 移除，加入 `DELEGATING_COMMANDS`；剥离选项时 `-v`/`-V`/`--help`/`-h` 纯查询直接 contained，`-p`/`--` 跳过，其余递归分类被委托命令（`classify_simple_command` 自身）。
- FR-2 `sort`: 从 `READ_ONLY_COMMANDS` 移到 `GUARDED_COMMANDS`；参数含 `-o`（含短选项簇如 `-om` 与粘连 `-oFILE`）、`--output*`、`--compress-program*` 时判 `destructive_filesystem`/`arbitrary_code_execution` 不放行；其余仍 contained。
- FR-3 `git`: ① 子命令之前的全局参数出现 `-c*`（含 `-c=v`）、`--config-env*`、`--exec-path*`、`--upload-pack*` → `arbitrary_code_execution` 不放行；② 从 `GIT_READ_ONLY_SUBCOMMANDS` 移除 `config`，单列规则：含写标志（`--add`/`--replace-all`/`--unset*`/`--rename-section`/`--remove-section`/`-e`/`--edit`）→ `version_control_change`；含读标志（`--get*`/`--list`/`-l`）→ contained；位置参数只有 0~1 个（纯读 key）→ contained；其余（键值写入）→ `version_control_change`。③ 同根因顺带收口：`branch`/`remote` 从只读集合移除，带位置参数（创建/删除分支、注册远端）→ `version_control_change`，裸列/flag 只读形式仍 contained（原集合会放行 `git branch -d x` 与 `git remote add`，报告未点名但同属一类，修法同为一分支判断）。
- FR-4 `sed`: 除既有 `-i` 外，含 `-f`/`--file*`（含簇 `-f`）、脚本命中 `e` 执行命令（地址后 `e` 加空白行首形式）、`s///e` 替换执行标志、`w`/`W` 写文件命令 → 不放行（执行类归 `arbitrary_code_execution`，写文件归 `destructive_filesystem`）。匹配用保守正则，误判方向只能是多弹一次确认。
- FR-5 `awk`/`gawk`/`mawk`: 程序文本含单个 `|`（正则 `(?<!\|)\|(?!\|)`，覆盖 `"cmd" | getline` 与 `|&`，保留 `||`）→ `arbitrary_code_execution`；既有 `system(`、`>` 检查保留。
- FR-6 `tar`: 即使 `-t/--list`，参数含 `-I*`/`--use-compress-program*`/`--checkpoint*`（含 `--checkpoint-action`）/`--to-command*`/`--rsh-command*`/`--rmt-command*` → 不放行。
- FR-7 `rg`/`ag`/`ack`: 进入 guarded 路径，参数含执行类标志（`rg`: `--pre*`；`ag`/`ack`: `--pager*`）→ 不放行；其余仍 contained（不改变正常搜索的无确认体验）。`rg` 本身不设 `--pager`。

## AC（追加到 `tests/test_command_safety.py`）

- AC-1: 上述 10 个向量 `assess_command(...).is_contained is False`，且关键向量带预期风险类别（`command curl` → `external_publish`、`command rm` → `destructive_filesystem`）。
- AC-2: 正向不退化：`command -v curl`、`sort in.txt`、`git config --get user.name`、`git config user.name`、`git status`、`sed -n 1,5p f`、`awk '{print $1}' f`、`tar -t -f a.tar`、`rg pattern .` 均 contained。
- AC-3: 既有 `tests/test_command_safety.py`、`tests/test_command_sandbox.py`、`tests/test_safety_sandbox_policy.py` 全绿（若既有断言依赖被移除集合成员的旧放行行为，按 FR 逐条修正断言并在 commit 中说明）。

## In scope

仅 `command_safety.py` 与其测试。

## Out of scope

`_bash_exec_safety_confirm` 调用方、确认 UI、沙箱本身（子规划 sandbox-escape-hardening 另行处理）。

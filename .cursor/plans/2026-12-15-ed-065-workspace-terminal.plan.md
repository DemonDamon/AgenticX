# ED-065 工作区终端目录与执行结果核验

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 桌面树分支 `feat/ed-desktop`，提交 `f31d4b3cdcedf601d777c50cdf1b06d13b73c0d8`，2026-12-15。下文行号是核对时的行号，实施时以锚点符号为准。本次仅只读核对源码：未启动或导入执行 Electron 主进程、后端与真实终端，未联网、未读用户数据。

---

## 1. Goal

证明工作区终端确实在所选工作目录启动、命令执行结果可回读核对且多标签互不串扰；工具调用执行与离线桩证据不得冒充桌面终端真实启动。

## 2. 根因与证据

对应总规划 G-02（产品执行与恢复待实证）与交付用例 TC-06（063/064/065 文件操作组）。`../wave0/03-review.md` 第 10 行要求 ED-065 查「终端工作目录及执行结果」；`03.md` 原条目验收形态为工作区打开终端执行 `ls/dir` 与长命令、Ctrl-C 可中断、多标签不串话，并点名 Windows shell 解析、spawn-helper 权限与多标签恢复未验。

**三条执行面必须分开（核对结论）：**

| 执行面 | 真实路径 | 能证明 | 不能证明 |
| --- | --- | --- | --- |
| 桌面终端（node-pty，本项取证对象） | 渲染层把目录交给主进程，主进程以伪终端启动交互 shell，输出经数据事件回渲染层 | 启动目录、可见执行输出、多标签路由 | 智能体工具通道的执行结果 |
| 工具调用（bash_exec 等） | 智能体工具分发以子进程执行命令并回工具结果文本，目录按会话可写根解析 | 模型侧命令执行与落盘副作用 | 桌面终端是否在正确目录起窗、伪终端交互（Ctrl-C 信号语义不同） |
| 离线桩（现有单测） | 纯函数路由测试：标签到伪终端会话的解析规则 | 路由与注册表逻辑 | 真实伪终端启动、shell 解析、spawn-helper 权限 |

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 终端启动：目录参数存在则用之、不存在则回落用户主目录；同标识旧会话先杀；列数行数钳制 | `desktop/electron/main.ts` 的 `terminal-spawn` 处理器，`cwd` 解析段 | 14497、14513 |
| shell 解析：Windows 固定 PowerShell 无徽标参数；其余平台优先环境变量登录 shell 且须存在，否则 zsh 再 bash，均加交互参数 | `desktop/electron/main.ts` 的 `terminal-spawn` 内 shell 选择段 | 14527 |
| 伪终端模块加载前修复 spawn-helper 执行位，加载失败返回不可用错误 | `desktop/electron/main.ts` 的 `requireNodePty`、`ensureNodePtySpawnHelperExecutable` | 7527、7502 |
| 伪终端输出与退出事件回渲染层；写入、改尺寸、按标签写入、关闭各有通道 | `desktop/electron/main.ts` 的 `ptyProcess.onData/onExit` 与 `terminal-write`、`terminal-write-by-tab`、`terminal-resize`、`terminal-kill` 处理器 | 14555、14574、14590、14671、14783 |
| 渲染层以当前目录调用启动桥；目录/标签/启动代次变化即重生，卸载即杀终端 | `desktop/src/components/TerminalEmbed.tsx` 的 `terminalSpawn({ cwd, … })` 调用与清理段 | 322、352 |
| 打开终端入口以任务空间路径为目录：上下文菜单（任务空间或条目目录）、主按钮事件回退当前任务空间 | `desktop/src/components/WorkspacePanel.tsx` 的 `openTerminalForPath` 与打开终端事件处理 | 902、915、1944 |
| 工作面板新增终端标签的目录来源：优先首个既有标签目录，其次面板当前目录逻辑 | `desktop/src/components/work-panel/WorkPanel.tsx` 的 `openTerminalTab` | 2249、2252 |
| 标签状态在全局存储：新增同目录标签自动编号、关闭标签保留其余标签与激活项 | `desktop/src/store.ts` 的 `addPaneTerminalTab` 与关闭标签逻辑 | 3234、3323 |
| 标签到伪终端会话的解析（纯函数，离线可测）：已注册原生伪终端优先于桥会话，纯 shell 标签绝不落桥 | `desktop/electron/terminal-shell-routing.ts` 及 `desktop/tests/terminal-shell-routing.test.ts` | 全文；全文 |
| 工具调用面目录解析与桌面终端无关：可写根优先、引用挂载只读不得作启动目录 | `agenticx/cli/agent_tools.py` 的 `_resolve_bash_cwd`、`_default_bash_cwd` | 572、586 |

**已知行为缺口（须在验收中如实记录，不预设修复）：**

- 目录失效静默回落：渲染层传入的目录不存在时主进程直接改用用户主目录启动且不回告原因——用户可能在错误目录执行命令。是否接受该语义、或改为显式报错由 B-1 决策。
- 恢复语义未验：应用重启后标签状态（存储）恢复与伪终端会话必然新建之间的关系，无离线证据；多标签逐个重生时目录是否逐一还原须现场核对。

**架构决策阻塞：**

- **B-1 目录解析可测性**：启动目录解析（存在性检查加主目录回落）内嵌在主进程通道处理中，离线单测不能直接覆盖。路线甲：抽纯函数到既有路由模块并在通道中调用，单测锁回落语义（最小重构，需动主进程文件）；路线乙：只在现场阶段核验行为，离线不覆盖该段。须拍板后才能定实施范围。
- **B-2 Windows shell 口径**：现行固定 PowerShell 与 `03.md` 所述「Windows shell 解析未验」对应；是否需回退平台默认 shell 或允许用户配置，须平台侧拍板，本规划不擅改。

## 3. In scope / Out of scope

### In scope

- 桌面终端真实路径的离线锁：标签路由既有单测回归、标签状态新增/关闭/激活语义单测（存储层）、B-1 路线甲拍板后的目录解析纯函数单测。
- 现场阶段清单（第 5.2 节）：临时隔离目录中经「在此目录打开终端」启动，执行无害合成命令（列目录、回显标记写文件、长停命令后 Ctrl-C），以终端可见输出与磁盘字节双核对，多标签交叉验证不串扰。
- 三条执行面的证据分层记录：离线桩、工具调用、桌面终端分别标注，互不替代。

### Out of scope

- 不扩到 063 产物落盘本身、064 批量文件、068 历史搜索等相邻项；终端只是这些路径外壳，结论不反哺它们。
- 不改终端协议、通道名与标签数据结构；B-1 之外的任何主进程改动不做。
- 不以 `bash_exec` 工具证据代替桌面终端证据，不以离线路由桩代替真实伪终端启动。
- 不在任何本机真实用户目录执行命令；现场样本只在自建临时目录。总规划第 3.2 节非目标同样适用。

## 4. 契约引用

继承总规划 C-01 与 C-03 的记录规约（字段与状态枚举照抄）；本项不涉及跨端任务标识，不产生 C-02 记录。

- C-01：记录落 `.rdflow/local/enterprise-delivery/ED-065/<完整提交 SHA>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`status` 取 `blocked|failed|passed`。离线段与现场段分别留痕，现场段未完成整项记 `blocked`。
- C-03：同目录 `environment.json` 的 `capabilities` 离线段最多列 `terminal-routing-offline`（及路线甲拍板后的 `terminal-cwd-offline`）；`workspace-terminal-real` 仅在现场留证后列入。
- 现行通道与载荷名照抄、不新增：`terminal-spawn`（载荷 `id,cwd,cols,rows,tabId,shellOnly`）、`terminal-write`、`terminal-write-by-tab`、`terminal-resize`、`terminal-kill`，事件 `terminal-data`、`terminal-exit`；桥接模式会话的标识区分沿用既有路由纯函数语义。

## 5. 改动清单

本轮仅按路线乙做离线回归，不裁决失效目录回落或 Windows 交互策略。只新增 `desktop/src/store-terminal-tabs.test.ts`，直接调用 `desktop/src/store.ts` 的 `addPaneTerminalTab`、`setActivePaneTerminalTab`、`removePaneTerminalTab`，隔离并恢复测试状态。以下路线甲仅供后续决策，本轮不实施。

离线部分只动测试与（拍板后）一个纯函数抽取；现场部分无代码。

### 5.1 `desktop/tests/terminal-shell-routing.test.ts`（追加标签状态语义由存储层测试承担时另见下）与 `desktop/electron/terminal-shell-routing.ts`（条件改动）

- 位置：路由模块尾部（路线甲）；既有测试文件尾部（补纯函数用例）。
- 改之前：目录回落逻辑内嵌主进程通道，离线不可测。
- 改之后（B-1 路线甲拍板后）：抽取纯函数并在通道中调用，伪代码：

```ts
export function resolveTerminalCwd(
  requested: string,
  exists: (p: string) => boolean,
  homeDir: string,
): string {
  const raw = (requested || "").trim();
  return raw && exists(raw) ? raw : homeDir;
}
```

`terminal-spawn` 的目录解析三行改调该函数（行为不变，含回落语义）；测试断言存在透传、缺失/空串回落、仅空白回落。路线乙拍板时本节不实施，仅保留既有路由回归。
- 标签状态离线锁：store 层新增 `addPaneTerminalTab` 语义用例（同目录两标签自动编号、异目录并存、关闭其一保留其余与激活项），落点文件在实施时按既有存储测试文件判定，见第 9 节范围。

### 5.2 现场阶段操作清单（无代码文件，人工执行）

一次性图形环境、同提交代码：

1. 在自建临时目录下放入合成文件，右键该目录选「在此目录打开终端」；执行列目录命令，留证终端首行提示符路径与可见输出，期望目录与所选目录一致。
2. 执行无害写命令向该目录写标记文件，退出终端后以独立方式核对磁盘字节；切到另一已有标签执行同一命令，确认两标签输出各归其目录、多标签切换无串话。
3. 执行长停命令后发送 Ctrl-C，留证命令中断且终端仍可继续输入。
4. 删除该临时目录后再次打开终端并记录实际启动目录与应用提示（预期：按现行代码静默落主目录；B-1 若改显式报错则按新口径记）。
5. 重启应用后核对标签恢复情况并逐一记录每个标签的目录，恢复不符只记录现状，不在本规划内修恢复逻辑。

## 6. FR / NFR / AC

- **FR-1**：终端在所选工作目录启动。WHEN 用户在某任务空间目录打开终端（现场）或以该目录调用启动通道（离线纯函数段），THEN 伪终端进程的工作目录等于所选目录；目录缺失时的回落行为按 B-1 拍板口径记录（现状：主目录）。
  - AC-1.1：`desktop/tests/terminal-shell-routing.test.ts::resolveTerminalCwd returns requested dir when it exists and home otherwise`（路线甲新增）必须通过；路线乙未拍板时本条离线断言记 `blocked`，以现场第 5.2 节第 1、4 步留证替代定位。
  - AC-1.2：`desktop/tests/terminal-shell-routing.test.ts` 既有路由用例（原生伪终端优先于桥、纯 shell 标签绝不落桥）复跑通过。
- **FR-2**：执行结果可见且可核。WHEN 在终端执行列目录/回显类无害命令，THEN 输出经数据事件显示在对应标签且退出码可由命令回显界定；写文件命令的副作用以磁盘字节独立核对。
  - AC-2.1：现场留证含终端输出截图与标记文件字节一致核对记录；无现场环境记 `blocked`，工具调用的 `bash_exec` 结果不计入本条。
- **FR-3**：多标签不串扰。WHEN 同面板开两个不同目录标签并分别执行命令，THEN 输入与输出各自归属、切换激活项后目录不漂移、关闭其一不影响其余。
  - AC-3.1：`desktop/src/store-terminal-tabs.test.ts` 的存储层用例（第 9 节范围内新建）断言两标签（异目录）并存、激活切换与关闭保留语义。
  - AC-3.2：`desktop/tests/terminal-shell-routing.test.ts` 既有路由用例复跑通过，且现场第 5.2 节第 2 步交叉执行留证：WHEN 现场两标签交叉执行，THEN 两边输出与落盘各归其目录。
- **FR-4**：长命令可中断。WHEN 长停命令运行中发送 Ctrl-C，THEN 命令终止、终端回到可输入提示符。
  - AC-4.1：仅现场段验证（第 5.2 节第 3 步），离线记 `blocked`，不用工具调用的中断语义冒充。
- **NFR-1**：离线阶段不导入或执行 Electron 主进程、后端与真实伪终端；一切样本只用临时目录与无害合成命令；不读真实用户目录内容作断言（主目录回落只断言目录值口径，不断言其内容）。
  - AC-NFR1.1：`desktop/tests/terminal-shell-routing.test.ts` 全部用例在无伪终端模块环境可跑通即为证（纯函数与内存注册表，不触 `require("node-pty")`）。

## 7. 测试命令

离线阶段（本机可执行、无需图形环境；依赖缺失记 `blocked`）：

```bash
(cd desktop && ./node_modules/.bin/vitest run --no-cache tests/terminal-shell-routing.test.ts src/store-terminal-tabs.test.ts)
```

现场阶段见第 5.2 节手工清单，不在本判定命令内。

### 7.1 完成判定

- 判定命令：`(cd desktop && ./node_modules/.bin/vitest run --no-cache tests/terminal-shell-routing.test.ts src/store-terminal-tabs.test.ts)`
- 判定标准：退出码为 0 只代表离线路由段通过；整项 `passed` 另须现场段第 5.2 节五步留证与 B-1/B-2 拍板记录，缺任一记 `blocked`。桌面终端证据与工具调用证据在验收记录中分列，不得合并宣称。

## 8. 回滚方式

仅撤回新增标签状态测试。现场阶段只在自建临时目录产生标记文件，由执行者自行清理，不删任何既有文件。无配置迁移。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
desktop/src/store-terminal-tabs.test.ts
```

- 不得碰的文件或函数：`terminal-spawn` 通道外的主进程逻辑（B-1 未拍板时 `main.ts` 一字不改）、伪终端渲染组件 `TerminalEmbed.tsx` 的构造与清理流、工具分发与 `bash_exec` 目录解析（`agenticx/cli/agent_tools.py` 相关段）、063/064 的实现与用例面。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

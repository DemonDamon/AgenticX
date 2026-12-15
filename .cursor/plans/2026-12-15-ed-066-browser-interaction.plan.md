# ED-066 浏览器交互（离线可调用面：脚本生成与结果解析）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 03 树（03-desktop）提交 `985075f72`，2026-12-15，只读核对未改动。**2026-12-15 退修（推翻上一版假定）：** 上一版误把 `browser-bridge.ts` 当作导出 snapshot/click/type/extract 纯函数的模块，并设计了「测试自建合成页面＋索引/点击逻辑自证」的用例——该模块实际不导出任何此类纯函数，动作为 `extract_text`（非 extract），且页面内执行语义只能以 JS 字符串在真实页面上下文运行；自建索引与点击逻辑再断言相等是证明自己，本版废止。密码/敏感字段专项测试与相关专项复跑一并删除（超出本次仅普通字段范围）。本版只认经核对的实际处理模块与已有可离线调用入口；无可行离线入口的执行语义明示 blocked，禁止自行提取生产函数、启动桥或做任何浏览器自动化。仅规划：无测试执行、无联网、无安装、无启服务、无真实数据、无探测，不动其他文件或台账，不激活不提交。

---

## 1. Goal

只验收普通页面交互中**可离线调用的生产代码面**：页面动作脚本的生产端生成（目标索引与合成文本的注入契约）、动作结果的解析保真（快照元素与抽取文本经生产解析器后字段不丢）、抽取文本的生产过滤（查询命中与截断）。页面内执行语义本身（快照真实枚举 DOM、点击真实激活、输入真实进字段、extract_text 真实采集可见文本）无离线入口，恒记 blocked，不以生成/解析通过冒充执行通过，更不以测试自建的索引或点击逻辑自证。

## 2. 根因与证据

对应主规划 G-03 相关（`2026-12-15-enterprise-delivery-master.plan.md:30`）；契约面 C-01/C-03（`:70–80`）。03.md ED-066 行的真实场景（真实页面可见一致）仍为基线，但本版证据等级收紧：离线只到生成与解析层，执行层 blocked。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- | --- |
| 桥主进程模块只做传输与分发，不导出动作纯函数：动作集合为 open/snapshot/click/type/press_key/**extract_text**/screenshot；分发经 NM 通道 `sendAct` 与 `host.send("near-browser-act", message)` 送往渲染层，结果经 IPC `near-browser-act-result` 收回 settle；动作超时按动作名区分。全文导出仅 `readEnterpriseBrowserDenyDomains`（读配置文件）、`formatInjectSourceKey`、`dispatchInjectContext`、`dispatchCopilotChat`、`startNearBrowserBridge`/`stopNearBrowserBridge`——无 snapshot/click/type/extract 的导出纯函数 | `desktop/electron/browser-bridge.ts` 的 `ACTIONS`、`startNearBrowserBridge` 内分发与结果收回段；导出面 `readEnterpriseBrowserDenyDomains`/`dispatchInjectContext`/`dispatchCopilotChat`/`startNearBrowserBridge` | 20–28；742、817、941、976、1026；导出 176、363、518、742、1085 |
| 页面动作的实际处理在渲染层脚本生成模块：索引脚本、采集文本函数、抽取脚本为导出的字符串常量；点击/输入/按键/抽取为导出生成函数，入参即索引、合成文本、查询，产出为在页面上下文执行的 JS 字符串（按 `[data-near-agent-idx="<index>"]` 定位元素；未命中返回 `stale_index` 错误对象） | `desktop/src/components/work-panel/browser-agent-actions.ts` 的 `BROWSER_AGENT_INDEX_JS`、`BROWSER_AGENT_COLLECT_TEXT_FN`、`BROWSER_AGENT_EXTRACT_JS`、`browserAgentClickJs(index)`、`browserAgentTypeJs(index, text, submit)`、`browserAgentPressKeyJs(key)`、`browserAgentExtractJs(query?)` | 30、71、94、105、128、173、188 |
| 可离线调用的纯函数在本模块尾部：`filterExtractedText(raw, query?)` 规范化（trim、逐行清洗、24000 截断）与查询命中过滤（至多 80 行命中，查询为空返回全量截断文本）；`parseBrowserAgentResult(raw)` 解析动作结果载荷（ok/url/title/elements/text/error 等字段保真与畸形输入不抛错、回 `{ok:false,error}`） | 同文件 `filterExtractedText`、`parseBrowserAgentResult` | 207、231 |
| 既有离线测试已直调上述生产纯函数与生成器（11 个用例，导入面与本版拟测面对齐），测试文件本身不实现索引/点击逻辑，只断言生产函数的输入输出——本版在其上补普通字段生成契约与结果保真断言，不另起自建页面模型 | `desktop/src/components/work-panel/browser-agent-actions.test.ts` 导入段与 `parseBrowserAgentResult` 用例组 | 1–12、14 起 |
| 桥的四个既有 bridge 测试覆盖的是 inject_context/copilot_chat 分发与扩展后端（打桩 electron/fetch），不是 snapshot/click/type/extract_text 动作语义；本版删除其专项复跑（与普通字段动作无关，含敏感字段专项在内），不以其通过证明动作面 | `desktop/tests/browser-bridge-copilot.test.ts`、`browser-bridge-inject-context.test.ts`、`browser-bridge-extension-backend.test.ts`、`browser-bridge-safety-audit.test.ts` | 各文件头注释与导入面 |
| 控制器注册面是状态型注册表（注册/接管开关/等待钩子），动作执行仍走上行脚本生成＋页面执行；注册面对本版离线生成/解析断言非必需，不纳入 | `desktop/src/components/work-panel/browser-agent-registry.ts` 导出面 | 34–291 |

## 3. In scope / Out of scope

### In scope（本轮仅规划；激活后仅离线纯函数与生成器段可执行）

- 生成契约：以生产生成器 `browserAgentClickJs(index)`、`browserAgentTypeJs(index, 合成文本)`、`browserAgentExtractJs()`/`browserAgentExtractJs(query)` 为被测对象，断言产出脚本嵌入给定索引与合成文本、定位选择器为生产约定的 `[data-near-agent-idx="<index>"]`、未命中错误语义（`stale_index` 字面）来自生产脚本常量；索引脚本与抽取脚本经生产常量 `BROWSER_AGENT_INDEX_JS`/`BROWSER_AGENT_EXTRACT_JS` 引用核对（导入同一常量，不在测试内复制复写）。
- 结果解析保真：以生产载荷形状（动作在页面执行后回传的 JSON 结果：ok/url/title/elements 数组含 index/tag/type/text 等字段、抽取 text 字段）的合成**结果样本**输入 `parseBrowserAgentResult`，断言字段逐项保真、畸形输入回 `{ok:false}` 不抛错。样本是「页面回传结果录形」，不是测试自建的页面或索引逻辑——索引由样本给定、被测对象只做解析。
- 抽取过滤：以合成原始文本输入 `filterExtractedText(raw, query)`，断言无查询全量（24000 截断口径）、有查询命中行（大小写不敏感、至多 80 行）、无命中回落全量、空行清洗的输出与生产函数定义一致。
- 既有纯函数回归复跑：`browser-agent-actions.test.ts` 原样复跑（只跑不改），结论以 `offline-generation-parse` 等级登记。

### Out of scope

- 页面内执行语义：快照真实枚举、点击真实激活、输入真实进字段、extract_text 真实采集——无离线入口，恒 blocked（见第 4 节），禁止为凑离线入口自行提取/重构生产函数、禁止自建 DOM/索引/点击模拟并断言其自洽。
- 启桥、启 Electron、真实浏览器自动化、真实或托管页面、本地起服务托管页面；联网、安装依赖。
- 密码/敏感字段专项（含 is_password 字段的专项用例与 safety-audit 专项复跑）——本版删除，超出仅普通字段范围；普通字段指生成器与解析面不涉及认证语义的路径。
- URL 守卫验证、站点探测、登录态、账号与凭据：一切不碰。
- 修改桥、生成器、解析器或注册表任何生产代码（缺陷另立项）；handler 侧动作登记（`agenticx/cli/agent_tools.py` 工具面）只读引用不在本项改动。

## 4. 契约引用

实现主规划 C-01（交付记录 `ED-066/<commit>/result.json`，分段：生成段、解析段、过滤段、执行段 blocked）与 C-03（`environment.json` 记 `offline-pure-functions` 环境类）。任务终态与验收状态分开（总规划 `:70–76`）。

- 可离线调用面定死（精确路径/导出/输入输出）：
  - `desktop/src/components/work-panel/browser-agent-actions.ts::browserAgentClickJs(index: number) -> string`：产出含 `data-near-agent-idx` 定位与 `stale_index` 错误分支的脚本字符串；
  - 同文件 `browserAgentTypeJs(index: number, text: string, submit = false) -> string`：产出含索引、转义合成文本、submit 标记的脚本字符串；
  - 同文件 `browserAgentExtractJs(query?: string) -> string`：无查询时返回常量 `BROWSER_AGENT_EXTRACT_JS` 本身，有查询时产出内嵌命中过滤的脚本字符串；
  - 同文件 `filterExtractedText(raw: string, query?: string) -> string`：trim 后 24000 截断口径；有查询且命中时返回至多 80 命中行，否则全量；
  - 同文件 `parseBrowserAgentResult(raw: unknown) -> BrowserAgentResult`：对象载荷字段保真，空/畸形/非对象回 `{ok:false,error}` 不抛错；常量 `BROWSER_AGENT_INDEX_JS`（30）、`BROWSER_AGENT_COLLECT_TEXT_FN`（71）、`BROWSER_AGENT_EXTRACT_JS`（94）只许导入引用。
- **执行面 blocked 定死**：`snapshot/click/type/extract_text` 的页面内执行（JS 字符串在页面上下文对真实 DOM 的枚举、激活、输入、采集）只能在真实浏览器/Electron 页面上下文发生，本轮及离线段禁启桥禁自动化，故记 `blocked:no-offline-execution-entry`；该 blocked 由**验收人在结果单中登记**（见 AC-4.1），不得以任何预设常量、结构断言或 grep 结果冒充证明。
- 自证禁令：测试中禁止实现索引分配、点击命中判定、页面模型等与被测逻辑同构的自建逻辑并对其断言；所有断言对象必须是生产导出函数的输入/输出对。生成器断言只到「脚本嵌入给定索引与文本、选择器与常量面一致」为止，文案上不得写成「点击成功/输入成功」。
- 证据等级：离线三段类恒标 `offline-generation-parse`；执行段恒 blocked；两类不得互换，报告离线通过必须同步列明执行段 blocked 码。

## 5. 改动清单

### 5.1 离线契约用例（新建，激活后）

- 位置：`desktop/src/components/work-panel/browser-agent-actions-contract.test.ts`（与既有 actions 测试同目录同范式；只导入生产模块，不复制其常量与逻辑）。
- 用例面（照此写，断言全为生产函数 I/O）：
  1. 生成：`browserAgentClickJs(3)` 产出含 `const index = 3;`、通过 `index` 动态拼接的 `data-near-agent-idx` 选择器与 `stale_index`，不要求生成时已展开选择器；`browserAgentTypeJs(5, "合成文本", false)` 产出含索引 5 与转义后合成文本、submit 为 false；含引号的合成文本须经生产转义（断言产出不出现未转义的原始引号切断脚本）；`browserAgentExtractJs()` 与导入常量 `BROWSER_AGENT_EXTRACT_JS` 恒等（`toBe`）、带查询时产出含查询串的脚本。
  2. 解析：合成结果样本（ok/url/title/三元素含 index/tag/type/text、抽取 text 含合成标记）经 `parseBrowserAgentResult` 后各字段逐项相等；`null`/`""`/数组样本回 `{ok:false}` 且不抛错。
  3. 过滤：无查询或无命中时仅去整段首尾空白，保留内部空行与空格；命中时去每行首尾空白、跳过空行、保留行内空格，不区分大小写取前 80 条。各分支均验证 24000 字符上限，预期独立于被测函数。
- 约束：夹具文本一律合成字面量；不出现真实 URL 主机名（与功能无关的卫生要求，不作为功能证据）。

### 5.2 执行段登记（无代码）

- 验收人在结果单的执行段登记 `blocked:no-offline-execution-entry` 并注明依据（桥不导出动作纯函数、执行需页面上下文、本轮禁启桥/自动化）；真实可见交互须待真实环境授权后另行立项取证，本计划不预写其用例冒充已验。

## 6. FR / NFR / AC

- **FR-1 生成契约**：WHEN 以给定索引与合成文本调用生产生成器，THEN 产出脚本嵌入该索引与转义文本、定位选择器与常量脚本面与生产定义一致。
  - AC-1.1：`browser-agent-actions-contract.test.ts::generators embed index and synthetic text`：三生成器逐一断言（见 5.1 第 1 组）；`browserAgentExtractJs()` 无查询时与 `BROWSER_AGENT_EXTRACT_JS` 恒等断言。断言对象全为生产导出，脚本含期望标记不作执行成功表述（用例命名与报告文案同受此限）。
- **FR-2 结果解析保真**：WHEN 生产形状的结果样本（快照元素与抽取文本）经 `parseBrowserAgentResult`，THEN 字段逐项保真；畸形输入回错误对象不抛错。
  - AC-2.1：`browser-agent-actions-contract.test.ts::parse preserves snapshot and extract fields`：样本各字段全等断言加畸形样本三组；既有 `browser-agent-actions.test.ts` 原样复跑作回归（等级 `offline-generation-parse`）。
- **FR-3 抽取过滤口径**：WHEN 合成原始文本经 `filterExtractedText`（带/不带查询），THEN 输出与生产口径（清洗、命中≤80、无命中回全量、24000 截断）一致。
  - AC-3.1：`browser-agent-actions-contract.test.ts::filterExtractedText follows production rules`：期望字面手工写死，逐组断言。
- **FR-4 执行面如实 blocked**：WHEN 登记本项结论，THEN 页面内执行语义段记 `blocked:no-offline-execution-entry`，由验收人登记入结果单；离线三段通过不改变该状态。
  - AC-4.1：结果单 `execution` 分段由验收人登记 blocked 码并写明依据（桥导出面无动作纯函数、执行需页面上下文、本轮禁启桥）；不以常量断言、结构断言或检索零命中证明该 blocked 或任何功能结论——检索类结果至多登记为「未发现某字面」的过程记录，不进入通过判据。
- **NFR-1 范围与证据卫生**：本项只测普通字段的生成/解析/过滤面；删除的密码/敏感字段专项不回潮；任何结论不得越过 `offline-generation-parse` 等级。
  - AC-N1.1：以 `git diff --name-only` 核对改动范围（仅新增用例文件，属范围核对而非功能证明）；结果单三账与执行账分开，离线段证据类出现 `onsite-visible` 字样即整单降级 blocked。

## 7. 测试命令

本轮不运行任何测试（仅规划）。激活后离线段命令（前置：`desktop/` 依赖按既有惯例就位；只跑纯函数/生成器文件，不启桥、不开浏览器）：

```bash
pnpm --prefix desktop test -- src/components/work-panel/browser-agent-actions-contract.test.ts src/components/work-panel/browser-agent-actions.test.ts
```

### 7.1 完成判定

- 判定命令：`sh -c 'echo "blocked:pending-activation no-offline-execution-entry(verifier-recorded)" >&2; exit 2'`

激活时先落地 5.1 用例并复跑既有 actions 测试，再登记执行段 blocked（AC-4.1），把判定命令换成「离线两文件退出 0 且结果单执行段为验收人登记的 blocked 码」——整条结论不得 passed（执行段恒 blocked），属本项定性而非失败。本阶段执行判定命令恒为 blocked，属预期行为。

## 8. 回滚方式

本阶段只动本计划文件，删除或回退本计划即回滚，无产品改动。实施阶段：删除新增契约测试文件即回滚（零生产代码设计）；既有 actions 测试只跑不改，无回滚面。

## 9. 越界边界（no-scope-creep）

```text
.cursor/plans/pending/2026-12-15-ed-066-browser-interaction.plan.md
desktop/src/components/work-panel/browser-agent-actions-contract.test.ts
```

- 本阶段（退修规划）不得碰除本计划文件外的任何文件；激活后只允许新增上列契约测试文件，桥、生成器、解析器、注册表与既有测试只读。
- 禁止事项：自行提取或重构生产函数凑离线入口；测试自建索引/点击/页面逻辑自证；启动桥、Electron 或任何浏览器自动化；真实/托管页面与联网；密码/敏感字段专项、登录态与凭据、探测攻防；以生成/解析/过滤通过冒充页面内执行或真实可见交互；以 grep 零命中或常量断言证明功能或 blocked。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

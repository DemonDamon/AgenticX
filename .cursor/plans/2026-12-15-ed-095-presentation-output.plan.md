# ED-095 演示稿技能实际产出核验

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 产品代码考证于 05-capabilities 工作树分支 `feat/ed-capabilities`、提交 `1091ec9ef484a367cb14ae9307fad60fb86c5932`（2026-12-15）；总规划为 07-integration 树 `.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`；已合入的 ED-017/018/019 计划与代码为相邻面依据。需求口径优先序为 `../wave0/05-review.md` 第 11 行（按 TC-14 验技能实际产出，演示稿单独复核）、`../wave0/05.md` 第 28 行 ED-095 条与场景（给定主题生成不少于 5 页演示稿并验可正常播放与内容完整）、总规划 W2 队列与 TC-14 索引（`../wave0/07.md:42`）。下文行号是起草时的行号；实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。产品代码路径均以 05-capabilities 工作树根目录为基准书写。本计划仅起草，不激活不实施；不执行技能、不运行测试，真实会话证据缺位时相关分项恒为 `blocked`。

---

## 0. 重大决策清单（先列；未裁决不实施对应部分）

- D1 「演示稿技能」入口定性：仓库内无专用演示稿技能（bundled 技能清单检索无以演示稿生成命名的技能、`office_generate` 未被任何 SKILL.md 引用）。待裁决：095 按 TC-14 的「技能实际产出」以「会话任务驱动办公工具生成」为入口证据（任务简报 → 智能体调用工具 → 清单登记），还是须先立一个命名演示技能再验其产出。提案为前者，并把「无专用技能」记为核实结论、不得在实施中临时新造技能冒充既有入口。
- D2 验证环境：ED-017 复核结论已定——桌面运行时依赖声明（`pyproject.toml` 的 desktop-runtime 含 python-pptx）不证明云端执行环境已安装。待裁决 095 的真实生成在桌面 Studio 会话验还是托管运行时验；未裁决前真实生成段记 `blocked`，离线只规划结构回读断言。
- D3 内容判据：`05.md` 场景要求不少于 5 页；待裁决标题与大纲的匹配口径（简报大纲逐项相等、允许的改写范围、首项是否带校验标记），本项不自定容差。
- D4 回读口径分工：提案以 python-pptx 结构回读（页数、标题文本）为承重证据，渲染预览标记与门户文本抽取为辅证；版式与图表正确性不在 095 判据内（05.md 已指出现行无版式/图表校验），不得以「能打开」冒充版式已验。
- D5 生成路径：现行生成走内置 python-pptx（018 的 `generate_pptx`）；外部 OfficeCLI 二进制路线已被 ED-017 复核口径覆盖为「不预设、按实际环境核验」。待裁决是否双路径都验，提案只验内置路径，OfficeCLI 仅在环境实测存在时另行登记。

## 1. Goal

复核决定：保留 pending。当前未确认可直接调用的专用技能，未取得真实任务产物。候选入口、页数和标题要求不作为已定验收条件；不执行安装、生成或仅凭夹具的验收。

给定合成主题与大纲的会话任务实际产出一份不少于 5 页的演示稿后，页数、标题与标记经结构回读、渲染与文本抽取三面一致，生成证据链可回溯到该任务的工具调用与清单记录。

## 2. 根因与证据

对应总规划 G-04（目标环境能力待实证）与 TC-14（`../wave0/07.md:42` 索引含 095）；`../wave0/05-review.md` 第 11 行定调演示稿按技能实际产出单独复核、数据看板绑定不能证明报表生成（同理，工具直调夹具不能证明技能产出）。与 ED-018 的分界：018 已证工具层「规格进 → 文件加七字段清单出」；095 要证的是任务层「主题进 → 智能体调用 → 产物出」且内容与大纲对齐，不重复 018 的直调夹具。逐项事实如下（05-capabilities 工作树，只读考证）：

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 内置生成路径真实存在：`generate_pptx` 以 python-pptx 建演示稿，每页标题入 `slide_layouts[5]` 的标题占位框，首页标题附校验标记，清单行由生成工具登记为 `python-pptx` | `agenticx/tools/office_generation.py` 的 `generate_pptx` | 201–211 |
| 运行时依赖已声明但不证明目标环境已装：`pyproject.toml` 在 desktop-runtime 与另一依赖组两处声明 `python-pptx>=0.6.21,<1`，ED-017 复核并定调须在实际任务环境核验而非预设 OfficeCLI | `pyproject.toml`（81–90、149）；`../wave0/05-review.md` ED-017 条 | 见左列 |
| 结构回读已有承重面：ED-019 的离线回读对 pptx 有标题序列期望与内容判定，配套清单夹具含伪造 pptx 的失败口径区分（内容格式不符记失败而非通过） | `agenticx/tools/office_preview_verify.py` 的 pptx 回读段；`tests/tools/test_ed019_artifact_preview.py` 的 pptx 用例段 | 见左列 |
| 渲染辅证已有：桌面渲染测试以真实 python-pptx 文件断言标题与标记被渲染（`@aiden0z/pptx-renderer` Viewer 路径） | `desktop/src/components/workspace/ed019-preview-render.test.ts` 的 pptx 用例 | 206 起 |
| 门户只读抽取面已有：门户 `extractPptxText` 以 JSZip 加 XML 解析提取演示稿文本，供附件解析消费——是回读辅证而非生成路径 | `enterprise/apps/web-portal/src/lib/pptx-text.ts` 的 `extractPptxText`、`enterprise/apps/web-portal/src/lib/attachment-parse.ts` 的 pptx 分支 | pptx-text 155 起 |
| 未见专用内置演示稿技能。另有第三方通用办公技能 `officecli` 推荐项，说明包含 PowerPoint 创建与编辑；推荐安装不证明已装、已分配或已生成。`office_generate` 是已知工具路径，不据此推断为唯一入口。 | `agenticx/skills/` 与 `desktop/src/data/recommended-skills.ts:73–84` | 推荐项仅作入口线索 |
| 既有测试分层：018 两份生成测试（夹具直调与真实文件）只证工具层；019 两份预览测试只证渲染与回读层；095 的任务层（简报→调用→清单→回读）无既有测试文件 | `tests/tools/test_ed018_office_generation.py` 与 `test_ed018_office_generation_real.py`；`tests/tools/test_ed019_artifact_preview.py`；`desktop/src/components/workspace/ed019-preview-render.test.ts` | 见左列 |

## 3. In scope / Out of scope

### In scope（本轮仅起草计划；D1–D5 裁决且环境就位后实施取证段）

- 按第 5 节证据链设计离线可执行部分：合成主题与大纲夹具、结构回读断言（页数与标题序列）、渲染标记回归、门户文本抽取断言——全部只消费已生成产物文件，不触发任何真实生成。
- 任务层证据的规格定格：调用记录形态（工具名、任务引用）、清单 pptx 行形态（七字段与 `library`）、三方哈希对账点，及直调夹具不得冒充任务层证据的分类口径（AC-5.1）。
- 复用 018/019 既有测试为回归门，不改其断言。

### Out of scope

- 本轮执行任何技能、工具生成调用、真实会话或测试运行；下载或安装任何技能与二进制。
- 新建专用演示稿技能、改 `generate_pptx` 生成逻辑、改版式与图表能力（D1/D4 裁决前不预建）。
- 018 的五类工具层复验、019 的全类型预览复验、020 的段落编辑、093 的扫描判定——只作相邻面引用。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以直调夹具或模拟成功冒充技能实际产出。

## 4. 契约引用

总规划第 5 节冻结契约原样照抄字段，本项实现 C-01 的证据口径，并沿用 ED-018 清单契约：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-095`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 须分段写明（任务调用段、结构回读段、渲染与抽取辅证段），任务层证据缺位时上限 `blocked`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名。本项默认只做单机任务层取证；发生联验时 `artifact_refs` 按 ED-018 清单的 pptx 行登记（路径引用加完整哈希），不写本机绝对路径。
- C-03：环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 `blocked`。不得存凭据或原始业务数据。
- ED-018 清单契约沿用：顶层 `task_ref` 与 `artifacts` 五项固定顺序；pptx 项七字段 `artifact_ref,kind,path_ref,sha256,size,marker,library`，`path_ref` 固定为 `report.pptx`、`library` 为落盘实测的生成库标识。

## 5. 改动清单

本轮不改任何文件。以下为裁决后实施取证时允许动工的验证面；默认零生产改动。

### 5.1 任务层取证规格（只定证据形态，不预建入口）

- 位置：实施记录（本地证据目录，非仓库文件）与第 6 节的测试文件；生成调用本身不在本清单的离线动作内。
- 改之后证据链固定四段：合成简报（主题加不少于 5 项大纲加校验标记，落入证据 `sample_ref`）→ 会话工具调用记录（工具名与任务引用可回溯到该简报，D1 裁决的入口形态决定记录字段）→ 清单 pptx 行（七字段与文件完整哈希）→ 结构回读（页数与标题序列与大纲逐项对齐）。

### 5.2 离线结构回读与辅证测试（新测试文件，裁决后实施）

- 位置：新建 `tests/tools/test_ed095_presentation_output.py`，只消费已生成的真实 pptx 文件（由真实生成段在环境就位后产生并按哈希钉住），不自调生成函数造数。
- 改之前：018/019 测试只覆盖夹具直调与渲染层，无「大纲对齐」断言面。
- 改之后：以 python-pptx 重开钉住文件断言页数不少于 5、标题序列与简报大纲逐项对齐（D3 容差裁决后回填）、标记仅在约定位置出现；门户文本抽取与渲染标记两项辅证分别复用既有测试夹具路径（`pptx-text` 抽取断言与 019 渲染用例），不新建渲染管线。

### 5.3 回归门（既有测试原样复跑，不改断言）

- 位置：`tests/tools/test_ed018_office_generation.py`、`test_ed018_office_generation_real.py`、`test_ed019_artifact_preview.py`、`desktop/src/components/workspace/ed019-preview-render.test.ts`。
- 改之后：四组全绿为真实取证前提；任一组失败先区分基线既有失败还是环境缺位，记 `blocked` 分项不得顺手改断言迁就。

## 6. FR / NFR / AC

每条 AC 写明层级；任务层真实生成缺位时整项上限 `blocked`，不以下列离线断言冒充。

- **FR-1 任务驱动生成证据**：WHEN 合成简报经会话任务在真实环境被执行，THEN 产生工具调用记录与钉住哈希的 pptx 清单行，`library` 与实际落盘文件一致。
  - AC-1.1：`tests/tools/test_ed095_presentation_output.py::test_task_driven_pptx_manifest_row`：以已钉住产物的清单与调用记录断言四段链齐备（简报引用、调用任务引用、清单七字段、文件哈希等于复算值）；真实生成段未就位时该函数只以夹具形态存在且整 FR 记 `blocked`。
- **FR-2 结构回读对齐**：WHEN 钉住文件被结构回读，THEN 页数不少于 5 且标题序列与简报大纲逐项对齐（容差依 D3）。
  - AC-2.1：`test_ed095_presentation_output.py::test_pptx_structure_matches_outline`：python-pptx 重开断言 `len(slides)>=5`、各页标题文本与大纲逐项相等、校验标记只出现在裁决约定页。
- **FR-3 渲染与抽取辅证**：WHEN 同一钉住文件分别走渲染与文本抽取，THEN 渲染结果含大纲标题与标记、门户抽取文本含各页标题。
  - AC-3.1：`ed019-preview-render.test.ts` 既有 pptx 渲染用例复跑全绿为渲染侧回归；抽取侧以 `pptx-text` 既有解析面断言标题齐备，两面均只作辅证、不替代 AC-2.1。
- **FR-4 直调不冒充**：WHEN 证据来自生成函数直调夹具，THEN 分类为工具层证据、不得计入任务层通过。
  - AC-4.1：实施记录按出现面枚举定性（018 两份测试为工具层、019 两份为渲染回读层、本项任务层为 FR-1 的四段链），分类以文件与入口为据；无任务层记录时 FR-1 恒 `blocked`。
- **NFR-1 合成简报零真实数据**：简报主题与大纲为业务中性合成文本，不含真实客户与个人数据，不写凭据。
  - AC-NFR1.1：证据记录中简报与大纲仅以 `sample_ref` 引用合成样本，复跑时以夹具文件哈希对账，不以检索退出码为过。

## 7. 测试命令

实施取证时在 05-capabilities 工作树根目录执行（本轮仅规划，未运行）：

```bash
python3 -m pytest tests/tools/test_ed018_office_generation.py tests/tools/test_ed018_office_generation_real.py tests/tools/test_ed019_artifact_preview.py -q
```

### 7.1 完成判定

- 判定命令：`python3 -m pytest tests/tools/test_ed095_presentation_output.py -q`

说明：退出码为 0 只证明离线回读段在钉住文件上成立；整条 `passed` 还须真实环境的任务层四段链证据（D1/D2 裁决与环境就位）、独立验收人实际核对开文件。调用直调夹具或模拟成功不得记 `passed`。本轮仅起草计划，执行判定命令必然失败，属预期行为。

## 8. 回滚方式

本轮只动本计划文件，删除或回退本计划文件即回滚，无产品改动、无数据变更。实施阶段默认只有新增测试文件，回退即删除该文件与证据目录中的钉住副本（用户真实产物不在本项产生面内，不删）。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，均为 05-capabilities 工作树根目录下的路径（默认只触测试文件）：

```text
tests/tools/test_ed095_presentation_output.py
```

- 不得碰的文件或函数（只读复用）：`agenticx/tools/office_generation.py` 的生成与清单逻辑、`office_preview_verify.py` 的回读本体、桌面渲染器与门户抽取面、`agenticx/skills/` 全部技能文件与本地注册表、ED-017/018/019/020 已合入代码面、全部 `package.json` 依赖面，以及 07 树中除本计划外的任何文件与 `.rdflow` 台账（C-01 记录按总规划在实施取证时另行落盘，不属本节改码范围）。
- 重大变化待裁决：D1 入口定性（任务驱动或命名技能）、D2 验证环境、D3 内容判据容差、D4 回读口径权重、D5 生成路径范围——逐项列于第 0 节；裁决前禁止为取证新建专用技能、改生成逻辑或以夹具冒充任务层通过。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 与 017 / 018 / 019 的依赖分界

- ED-017（已合入结论）：提供运行时依赖事实（python-pptx 已声明）与「不预设 OfficeCLI、按实际环境核验」的口径；其结论不证明任何具体执行环境已装依赖，D2 未裁决前真实生成恒 `blocked`。
- ED-018（已合入）：提供工具层生成与七字段清单契约，本项只消费 pptx 行形态，不重复其直调夹具断言。
- ED-019（已合入）：提供渲染与回读的离线判定面，本项只复用其口径作辅证与结构回读基线，不重验五类渲染全量。
- 顺序：本项在 017/018/019 合入后可独立规划；D1 入口裁决与 D2 环境裁决是真实取证段的硬前置，缺一即整项 `blocked`。

## 决策记录（第二批 B2，用户 2026-12-16 确认）

- D1 入口定性：任务驱动办公工具生成（任务简报→智能体调用工具→清单登记），「无专用演示稿技能」记为核实结论，不临时新造技能冒充。D2 环境：桌面 Studio 会话（离线段）；真实生成段待桌面会话取证。D3 判据：不少于 5 页，标题与简报大纲逐项对齐（容差见计划回填）。D4：python-pptx 结构回读承重，预览/文本抽取辅证，版式与图表不判。D5 路径：只验内置 python-pptx，OfficeCLI 仅环境实测存在时另行登记。

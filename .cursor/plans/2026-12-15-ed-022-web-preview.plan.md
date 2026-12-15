# ED-022 网页产物预览、点选引用与续改自动刷新（桌面既有路径核验）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 产品代码考证于 05-capabilities 工作树分支 `feat/ed-capabilities`、提交 `de7ac63df94e95a32015d6f185182246c0a3b6bd`（2026-12-15）；总规划为 07-integration 树 `.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`。下文行号是起草时的行号；实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。产品代码路径均以 05-capabilities 工作树根目录为基准书写。本计划仅起草修订，不激活不实施。

---

## 0. 需求口径核对结论（先于设计；门户扩展不作硬前置）

| 条款来源 | 原文要点 | 结论 |
| --- | --- | --- |
| `../wave0/05.md` ED-022 条（第 10 行） | 「网页产物以单文件 HTML srcDoc 预览并可点选元素回喂续改（html-preview-inspect 选元素桥），非完整 Web 应用开发服务器运行与热重载，续改靠重新生成文件」；场景为「生成网页后预览点选元素追问改样式并确认预览即时更新」 | 需求对象是**网页作为产物**的预览与续改闭环；「网页」指生成产物本身，不是「必须另建门户编辑器」。条文明示排除完整应用运行与热重载。 |
| `../wave0/05-review.md` | 未单列 022（仅第 3 行给出复核基线与范围） | 无针对 022 的改写口径，不以复核条目推导门户要求。 |
| 总规划（07 树主规划） | ED-022 列在 WT05 能力线 W2 队列（020–022 并列）；北极星「换端查看过程与产物」与 WT04 门户层职责是全局分层表述，无 022 必须落门户的条款 | 无原文依据要求 022 在门户实现。门户预览只能在取得新依据后另立扩展（第 10 节 D1），本计划不以门户、082 新增 `html` 类接口、新桥或新 UI 为前置。 |
| 既有桌面实现（05.md 条目锚点本身） | 条目证据锁在 `desktop/src/utils/html-preview-assets.ts:106` 与 html-preview-inspect 选元素桥 | 验收主路径是桌面既有真实路径：生成 → 预览点选 → 引用 → 追问 → 同文件更新 → 预览自动刷新（第 2 节逐段核实）。不得跳过 `ChatPane.tsx` 既有「html-element 引用附件」入口另造回传通道。 |

## 1. Goal

桌面端打开同一 HTML 文件的预览，点选元素引用进对话追问后智能体改同一文件，已打开预览在轮询周期内自动刷新到新内容、选中态不残留旧元素引用，全链以离线组件与纯函数测试复现。

```mermaid
flowchart LR
  G["智能体生成同一 HTML 文件<br/>（任务工作区）"] --> P["桌面预览<br/>HtmlPreviewShell / Body"]
  P -->|"点选（inspect 桥 postMessage）"| Q["HtmlElementSelectPopover"]
  Q -->|"引用到对话"| C["ChatPane html-element 引用附件<br/>context_files + 输入框引用令牌"]
  C -->|"用户追问发送"| A["智能体改同一文件路径"]
  A -->|"WorkPanel mtime 轮询 1s"| P
```

## 2. 根因与证据

对应主规划 G-03（同任务过程与产物可核）；需求场景见第 0 节（`../wave0/05.md` 第 10 行）。本项不是新建预览面：桌面真实链路已存在（生成、srcDoc 预览、桥回传、`ChatPane` 引用附件、mtime 轮询刷新五段俱在），本计划的任务是**逐段核实该链路并只修确切缺口**（第 2 节末缺口表）。前一版计划把门户预览、082 归档 `html` 类与新桥列为前置，无原文依据，已废止（门户扩展降为第 10 节可选待决）。逐项事实如下（05-capabilities 工作树，只读考证）：

| 段 | 事实与锚点 | 起草时的行号 |
| --- | --- | --- |
| 生成与续改落点 | 续改由既有会话工具链改同一文件路径完成：引用片段明确指示「edit the HTML file at `path` on disk」并要求定位匹配 outerHTML 后原地替换、其余文档不变 | `desktop/src/utils/html-preview-inspect.ts` 的 `buildHtmlElementContextSnippet` |
| 预览装配 | `WorkspaceFilePreview` 对 HTML 文件（`showHtmlRender`）挂 `HtmlPreviewShell`，传入 `content=editContent`、`documentPath=preview.absolutePath`、`onQuoteHtmlElement=onQuoteSnippet`，未传外部 `reloadKey`（默认 0） | `desktop/src/components/workspace/WorkspaceFilePreview.tsx` 的 HTML 渲染分支 |
| srcDoc 准备与桥注入 | `HtmlPreviewBody` 在 `[content, documentPath]` 变化时经 `prepareLocalHtmlSrcDoc` 重备本地资产内联（远程引用跳过），`srcDoc` 依次经主题、存储、inspect、画布四桥注入；iframe `sandbox` 为 `allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox`（无 `allow-same-origin`），`key` 仅由 `reloadKey` 构成 | `HtmlPreviewBody.tsx` 的准备 effect 与 `srcDoc` useMemo、iframe 段；`html-preview-assets.ts` 的 `prepareLocalHtmlSrcDoc` |
| 点选回传 | 桥向父页回传 `hover/select/rect-update/leave/escape`；Body 的消息监听先验 `ev.source === iframe.contentWindow` 再验 `isHtmlInspectChildMessage`；开关经 `postToFrame({action:"set-enabled"})` 下发、iframe `onLoad` 后按当前 `inspectEnabled` 重发；Shell 持有 `elementHit` 并以 `HtmlElementSelectPopover` 呈现引用动作 | `HtmlPreviewBody.tsx` 的 `onMessage` 与 `postToFrame`；`html-preview-inspect.ts` 的 `HtmlInspectChildMessage`；`HtmlPreviewShell.tsx` 的 popover 段 |
| 引用附件构造（既有入口，不得跳过） | `ChatPane` 的 `insertWorkspaceSnippetReference` 在 `payload.kind === "html-element"` 分支：以 `buildHtmlElementContextSnippet` 生成片段内容，按 `${abs}:${snippetRef}` 为键写入 `context_files` 附件（`content` 为片段、`sourcePath` 为绝对路径、`referenceToken: true`、`htmlElementRef` 含标签/选择器/评论），先登记 `composerRefMetaOverrideRef` 再以 `buildFileMentionAppend` 把引用令牌插入输入框 | `desktop/src/components/ChatPane.tsx` 的 `insertWorkspaceSnippetReference` html-element 分支（6536 起） |
| 追问发送 | 片段随既有发送路径进入会话；片段内 `user_comment` 语义为本轮首要用户话语（桥片段构建器约定），模型据片段定位同文件节点原地替换 | `buildHtmlElementContextSnippet` 评论分支；`ChatPane` 发送与 `context_files` 既有链路 |
| 同文件更新后自动刷新 | `WorkPanel` 以 `PREVIEW_LIVE_RELOAD_MS=1000` 轮询 `statLocalPath`；`shouldReloadPreviewFromStat` 在非 dirty、非 loading 且 mtime 差大于 1ms 时放行；`silentReloadPreviewTab` 重读预览并以 `textualPreviewUnchanged` 守卫同字节不替换；内容 prop 变化后 Shell 效果清 `localContent`、Body 效果按 `[content, documentPath]` 重备并重注桥，`srcDoc` 变化触发 iframe 重载、`onLoad` 按保留的 `inspectEnabled` 重发开关。手动刷新按钮同链（`HtmlPreviewShell` 的 `refresh` 重读文件并自增内部 `reloadKey`、清选中） | `desktop/src/components/work-panel/preview-live-reload.ts`（1、5、30–52）；`WorkPanel.tsx` 的轮询 effect 与 `silentReloadPreviewTab`（1681–1843）；`HtmlPreviewShell.tsx` 的 `refresh` 与内容重置 effect |
| 既有测试覆盖 | 纯函数层齐：`html-preview-inspect.test.ts`（注入幂等/旧桥升级/无 body 追加、五动作校验、片段构建含 SVG 与评论）、`html-preview-assets.test.ts`、`preview-live-reload.test.ts`（七组轮询判定含 dirty 跳过与 1ms 容差）、`HtmlPreviewBody.test.ts`（仅路径匹配），及相邻的 device/storage/theme 测试。组件层缺：无 `HtmlPreviewShell`/`HtmlPreviewBody` 渲染级测试，无 `ChatPane` html-element 引用分支测试（两文件检索零命中） | 见左列各测试文件 |

**同路径内容变化的触发与卡点（核实结论）：** 自动刷新不靠文件监听事件，靠 1 秒 mtime 轮询加内容 prop 链（见上行），正常追问续改路径（用户未在源码视图留未保存修改）可达。卡点有二：其一，Shell 的内容变化 effect 只清 `localContent`、不清除已选中的 `elementHit`——重载后旧选中浮层与旧 outerHTML 仍可被引用（引用链按旧描述符构造），这是确切缺口（G1）；其二，预览标签 dirty（用户在源码视图有未保存改动）时轮询静默跳过刷新且无可见提示，智能体新内容在保存/放弃前不可见（其三，mtime 与打开快照差在 1ms 内不刷新，属既有文件系统精度设计且有测试锁定，非本场景缺口）。本计划只对 G1 定最小修复与测试；其二列为待决策提示缺口（D2），不擅自扩改。

## 3. In scope / Out of scope

### In scope（本轮仅修订计划；实施时只动确切缺口）

- 按第 2 节真实链路做桌面端离线组件测试补强：同文件内容变化后 Shell 的内容传递、Body 的重备与桥重注、选中态按 G1 规则清除、引用载荷形状（`kind: "html-element"`）。
- 最小修复 G1：`HtmlPreviewShell` 内容/路径变化时清除选中态并通知桥清选中（第 5.1 节），不改轮询判定与既有手动刷新语义。
- 复用既有纯函数测试为回归门：桥注入与校验、片段构建、资产内联判定、轮询判定四组原样复跑。

### Out of scope

- 门户预览、门户新桥、新 UI、ED-082 新增 `html` 类归档：无原文依据，一律不作前置；仅在第 10 节 D1 列为可选扩展待决，本项不实施。
- 完整 Web 应用运行、开发服务器与热重载、多文件工程的运行态预览：原始条款已明示排除，不实施、不借单文件 srcDoc 冒充完整应用运行。
- 画布可视化编辑器（visual editor 样式直编）、在预览内直接改 DOM：不做；续改只走对话重新生成同一文件。
- ED-023 源码包导出、ED-020 docx 直编、ED-069 桌面办公预览、ED-021 分享：边界独立，本项不改其文件与语义。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以纯函数测试冒充真实 Electron 内续改联验（真实段条件见第 7.1 节与第 10 节）。

## 4. 契约引用

总规划第 5 节冻结契约原样照抄字段，本项按桌面本地文件证据口径实现 C-01（并在发生跨端联验时按 C-02 登记）：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-022`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 须分段写明（纯函数回归、组件刷新段、引用附件段、真实应用内段），真实段未取证时上限 `blocked`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名。本项默认路径为桌面本地文件，不产生 `(artifactId,version,sha256)` 归档身份；若联验发生，`artifact_refs` 以同一文件的相对引用加内容完整哈希登记并注明本地路径口径，不得伪造归档版本号。
- C-03：环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 `blocked`。不得存凭据或原始业务数据。
- 需求口径：`../wave0/05.md` 第 10 行 ED-022 条与第 0 节核对结论；桌面既有消息形状保持不变——桥消息类型 `agx-html-inspect`、描述符字段 `tagName/selectorHint/outerHTML/innerText/rect`、引用载荷 `kind: "html-element"` 不在本项改名或扩展。

## 5. 改动清单

实施树为 05-capabilities 工作树。本节只列确切缺口的最小修复与测试；未列文件一律只读。

### 5.1 G1 最小修复：内容变化时清除选中态（`HtmlPreviewShell`）

- 位置：`desktop/src/components/workspace/HtmlPreviewShell.tsx` 的内容重置 effect（现仅 `setLocalContent(null)`，依赖 `[content, absPath]`）。
- 改之前：外部或智能体改同一文件并触发预览轮询重载后，`localContent` 已重置为新内容，但 `elementHit` 与已下发的桥内选中高亮保持旧元素状态；用户此时点引用会以重载前描述符构造附件。
- 改之后：同一 effect 内一并清除选中态——`setElementHit(null)` 并自增 `clearSelectionKey`（既有计数器，Body 据此向桥发 `clear-selection` 并清自身 `lastHitRef`），使内容变更后的任何引用都必须重新点选。首次挂载时清除为空操作，不改变手动刷新（`refresh` 已清选中）与点选开关语义。为什么这样改：引用载荷的真实性只锚定在当前文档版本上，内容一变旧描述符即过期；清选中是引用链最短的失效点，不动轮询与桥协议。

### 5.2 最小离线组件测试（只补缺口，不重写既有纯函数测试）

- 位置：新建 `desktop/src/components/workspace/HtmlPreviewShell.test.tsx`；被测面为 Shell 组件（以模块替身隔离重型子组件，见第 6 节 AC 的替身口径）。
- 改之前：无 Shell 与 Body 的渲染级测试，内容变化刷新与选中失效无回归保护。
- 改之后测试只覆盖三点（第 6 节 AC-4.1/5.1）：内容 prop 由 v1 换 v2 后 Body 收到 v2 内容且选中态被清除；`quoteElement` 的引用载荷形状（`kind/absolutePath/tagName/selectorHint/outerHTML/innerText` 与评论分支）逐字段断言；挂载初始渲染不误清（无选中时计数器变化不产生可见副作用断言仅限状态面）。替身口径：`HtmlPreviewBody` 以捕获 props 的替身替换（其内部准备与桥行为由既有纯函数测试及第 6 节 AC-4.2 在 Body 层另行覆盖），`loadPreparedHtmlSrcDoc` 与桌面窗口 API 以测试内桩函数替换并在每例后还原（`vi.restoreAllMocks`），不新增任何对外测试接口、不改生产导出。

### 5.3 Body 层重备断言（扩展既有测试文件，仅追加用例）

- 位置：`desktop/src/components/workspace/HtmlPreviewBody.test.ts` 追加内容变化用例（现仅路径匹配两例）。
- 改之前：无「同路径内容变化后 srcDoc 重备且桥重注」断言；该行为由 Body 的 `[content, documentPath]` effect 与 `srcDoc` useMemo 实现但无回归锁。
- 改之后追加：以替身替换 `prepareLocalHtmlSrcDoc` 为记录调用次数的桩，内容 prop v1→v2 后断言桩以 v2 内容被再次调用、`srcDoc` 含 v2 文本且含 inspect 桥标记（`__agxHtmlInspectInstalled`），`reloadKey` 不变时 iframe 键不变但 `srcDoc` 已换（自动刷新靠内容属性而非重挂）。若该组件在既有测试基建下不可渲染（依赖主题 store 等），此项记 `blocked` 并在实施记录中注明卡点，不得以纯函数测试冒充组件断言。

## 6. FR / NFR / AC

既有纯函数测试为回归门（实施时原样复跑）；新增 AC 只覆盖确切缺口（G1 与组件层空白面）。真实 Electron 应用内续改联验不在离线 AC 内（见第 7.1 节）。

- **FR-1 生成文件可预览（既有能力回归）**：WHEN 任务工作区生成单文件 HTML 并在桌面打开预览，THEN 经本地资产内联与桥注入的 srcDoc 在沙箱 iframe 中渲染，非 HTML 路径不进 HTML 预览。
  - AC-1.1：`desktop/src/components/workspace/HtmlPreviewBody.test.ts::isHtmlPreviewPath` 既有用例全绿，并复跑 `desktop/src/utils/html-preview-assets.test.ts` 全绿（现有断言不改）。
- **FR-2 点选回传（既有能力回归）**：WHEN 点选模式开启且用户点击元素，THEN 桥回传的描述符经来源与形状双验后成为选中态，浮层显示标签与引用动作。
  - AC-2.1：复跑 `desktop/src/utils/html-preview-inspect.test.ts` 全绿（注入三态、五动作校验、片段构建分支）；组件层选中呈现见 AC-5.1 的替身断言。
- **FR-3 引用附件构造（既有入口核验）**：WHEN 用户在浮层点引用到对话，THEN `ChatPane` 的 html-element 分支以片段内容构造成 `context_files` 附件（键含绝对路径与片段引用、载 `htmlElementRef`）且引用令牌插入输入框，用户补写追问后随既有发送路径发出。
  - AC-3.1：`desktop/src/components/workspace/HtmlPreviewShell.test.tsx::test_quote_payload_shape`：触发替身浮层的引用回调，断言载荷 `kind` 为 `html-element` 且 `absolutePath/tagName/selectorHint/outerHTML/innerText` 与所选元素一致、带评论时 `comment` 与 `label` 同步；`ChatPane` 分支本身已有实现锚点（第 2 节），其附件构造若现有 ChatPane 测试基建不可达整组件渲染，该分项记 `blocked` 并以片段构建器既有测试（`html-preview-inspect.test.ts` 引用构建组）为上限证据，不得宣称分支已组件验。
- **FR-4 同文件更新后预览自动刷新（既有轮询回归）**：WHEN 智能体改写同一 HTML 文件路径，THEN 工作区轮询在一个周期内重读并替换预览内容，iframe 以新内容重备（含桥重注），点选开关状态保持。
  - AC-4.1：复跑 `desktop/src/components/work-panel/preview-live-reload.test.ts` 全绿（dirty 与 loading 跳过、1ms 容差、mtime 移动放行三组口径不变）。
  - AC-4.2：`HtmlPreviewBody.test.ts` 新增内容变化用例（5.3 节）：内容 v1→v2 后准备桩以 v2 再被调用、`srcDoc` 含 v2 与桥标记；基建不可渲染时整项记 `blocked`。
- **FR-5 G1 选中态不跨版本残留（本项唯一生产改动）**：WHEN 预览内容因同文件更新发生变化且此前有选中元素，THEN 选中态与浮层被清除、桥收到清选中，用户须重新点选才能引用。
  - AC-5.1：`HtmlPreviewShell.test.tsx::test_selection_cleared_on_content_change`：以替身 Body 先驱动 `onElementHitChange` 造选中态，再以 v2 内容重渲染，断言浮层消失、`clearSelectionKey` 已自增、Body 收到 v2 内容；修复前该例必须失败（红测留痕）。
- **NFR-1 不破坏既有保护**：dirty 时不刷新、加载中不刷新、手动刷新与点选开关语义不变；沙箱权限与桥协议不变。
  - AC-NFR1.1：`preview-live-reload.test.ts` 的 dirty/loading 两组既有用例复跑全绿（即 AC-4.1 同命令），且第 9 节白名单外文件 `git diff` 为空。

## 7. 测试命令

实施时在 05-capabilities 工作树根目录执行；以下均为离线测试，不启动 Electron 应用、不连真实会话：

```bash
npm --prefix desktop run test -- src/utils/html-preview-inspect.test.ts src/utils/html-preview-assets.test.ts src/components/work-panel/preview-live-reload.test.ts src/components/workspace/HtmlPreviewBody.test.ts src/components/workspace/HtmlPreviewShell.test.tsx
```

### 7.1 完成判定

- 判定命令：`cd desktop && npm run test -- src/components/workspace/HtmlPreviewShell.test.tsx src/components/workspace/HtmlPreviewBody.test.ts src/utils/html-preview-inspect.test.ts src/utils/html-preview-assets.test.ts src/components/work-panel/preview-live-reload.test.ts`

说明：退出码为 0 只证明离线组件与纯函数段全绿。整条 `passed` 还须在真实桌面应用内完成「生成网页 → 预览点选 → 引用追问 → 智能体改同文件 → 预览自动刷新」人工联验并留痕（截图或录屏加各步时间戳），该项在应用内条件就位前记 `blocked` 分项；本轮仅修订计划，执行判定命令必然失败，属预期行为。

## 8. 回滚方式

本轮只动本计划文件，删除或回退本计划文件即回滚，无产品改动、无数据变更。实施阶段的回退为还原 `HtmlPreviewShell.tsx` 的选中清除三行并删除新增测试文件；既有桥协议、轮询判定与引用附件构造均不在回退面内，用户的对话与文件不受影响。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，均为 05-capabilities 工作树根目录下的路径：

```text
desktop/src/components/workspace/HtmlPreviewShell.tsx
desktop/src/components/workspace/HtmlPreviewShell.test.tsx
desktop/src/components/workspace/HtmlPreviewBody.test.ts
```

- 不得碰的文件或函数（只读核验）：`desktop/src/components/ChatPane.tsx` 的 `insertWorkspaceSnippetReference` html-element 分支与发送链路、`html-preview-inspect.ts` 与 `html-preview-assets.ts` 协议本体、`preview-live-reload.ts` 判定口径、`WorkPanel.tsx` 轮询装配、`enterprise/` 全部代码（门户面归第 10 节可选扩展）、`desktop/electron/` 主进程、ED-020/021/069/082 各自文件，以及 07 树中除本计划外的任何文件与 `.rdflow` 台账（C-01 记录按总规划在实施取证时另行落盘，不属本节改码范围）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 待决策缺口与可选扩展（无依据不实施）

- D1 门户扩展（可选，不实施）：把单文件 HTML 预览与点选引用带到企业门户需要新的需求依据，并同时决定字节通道（082 新增 `html` 类归档或门户会话内存储）、门户桥实现与输入框引用接法；在依据与通道冻结前，门户面不列为本项前置、不预建任何门户文件。桌面证明只证明「单文件 srcDoc 预览加对话续改」一条路径，不得扩大宣称为完整网页开发能力或门户能力。
- D2 dirty 静默停滞提示（可选）：预览标签有未保存源码改动时轮询跳过刷新且无提示，重启刷新前用户看不到「外部已更新」。是否加提示条须在实施前裁决；裁决为不加则记为已知边界（防覆盖优先），裁决为加则只允许在 `WorkPanel` 预览区加状态提示并补对应组件测试，二选一写回本节后才可动第 9 节白名单外文件。
- D3 完整应用运行（条款已排除）：多文件工程与开发服务器运行不在原始条款内；若产品后续需要，必须以新条款立项（运行隔离、端口与进程归属、资源服务方式），不得借本项偷渡。
- D4 `ChatPane` 引用分支的组件级验证：该分支位于大型组件内，现有测试基建未见整组件渲染用例；实施时先试以既有基建做分支级组件测试，不可行则该分项以「片段构建器测试加 Shell 载荷测试加代码锚点复核」为上限并记 `blocked` 子项，禁止为测试而重构 `ChatPane`。

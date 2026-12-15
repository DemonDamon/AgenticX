# ED-021 授权用户查看完整对话与任务产出

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `feat/ed-capabilities`（05-capabilities 工作树），提交 `44e3bbe6791f29d08e7e1f483e8160eb21b675a8`，2026-12-15。**用户已确认决策（2026-12-15）：** 仅分享时完整可见对话（用户提问、助手可见回复、工具状态摘要，不含内部推理与原始工具参数）及对应产物版本；后续更新须重新分享。默认仅预览，所有者可单独允许下载；撤销阻止后续访问，不收回已下载副本。按门户先行、所有者授予同租户指定成员、只读可撤销、不匿名的最小路线实施。ED-082 已确定企业门户归档企业任务产物、个人文件留本机，产物身份用稳定 `artifactId` 加独立版本号加完整 SHA256，不用 16 位摘要当身份；ED-020 网页编辑会产生新版本。口径优先级：`../wave0/05-review.md` 第 6 行与 `../wave0/03-review.md` 的 ED-068 条优先于 05.md、03.md 原表述。下文行号是起草时的行号；实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本计划保持 pending，激活与实施由后续流程决定，本轮不实施。

---

## 1. Goal

所有者把自己在门户的某个会话按一次点击授予同租户指定成员只读查看：受授人在自己账号里打开一份独立的只读视图，看到分享时刻冻结的完整可见对话（提问、助手可见回复、工具状态摘要，不含内部推理与原始工具参数）和当时版本的同任务产物；默认只能预览，所有者单独允许后才可下载；所有者更新或编辑产生新版本后受授人看到的仍是分享时版本，必须重新分享才更新；所有者撤销后受授人立即无法再打开，已下载的副本不被收回。现行两个分享入口（无操作按钮与复制假地址）改接到这条真实授权路径。

## 2. 根因与证据

对应主规划 G-03（三端同任务关联待实证，`2026-12-15-enterprise-delivery-master.plan.md:30`）；关联 ED-068（另一授权用户验证会话与产出可见，内部转发不足以证明分享）、ED-082（企业产物归档与身份）、ED-020（网页编辑产生新版本，本项按设计只读不编辑）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 顶栏分享按钮是空操作：`Share` 图标按钮只有 tooltip（`shareConversation`），无 `onClick`，点了不发生任何授权动作 | `enterprise/apps/web-portal/src/components/MachiChatView.tsx` 的顶栏分享按钮 | 1386–1394 |
| 单条消息分享是假地址：`onShare` 只把 `${origin}/workspace?share=${messageId}` 复制到剪贴板并打 console 日志，无服务端记录、无人消费该参数，任何人打开该地址都不会进入授权视图 | `MachiChatView.tsx` 消息列表 props 的 `onShare` | 1463–1467 |
| 真实渲染入口可复用但带写操作：消息列表渲染组件同时挂 `onRetry`、`onUserEditResend`、反馈与删除等写回调，受授人只读视图须走同一渲染面并去掉全部写回调与输入框，拒绝时以渲染层而非仅服务端拦截保证只读呈现 | `MachiChatView.tsx` 的消息列表渲染段 | 1455–1482 |
| 门户会话存储按用户圈定、无授权载体：`ChatHistoryContext` 只有 `tenantId`+`userId`，`sql-store` 列表与详情查询均以双条件读取；`ChatSession` 无来源类型字段，普通聊天会话与托管任务会话在门户历史schema上不以字段区分，产物经 `sessionId`/`runId` 在产物存储另行挂接 | `enterprise/apps/web-portal/src/lib/chat-history/types.ts` 的 `ChatHistoryContext`；`sql-store.ts` 查询段；`enterprise/packages/core-api/src/chat.ts` 的 `ChatSession` | types 4–7；sql-store 215–259；chat.ts 221–235 |
| 现存消息可整表替换：`replaceAllChatSessionMessages` 在事务内删光会话全部消息再重插（编辑重发、上下文整理都会走这条），故用「截止时间水位」引用当前消息不可靠——分享时刻之后一次替换即可让水位指向错误内容，水位法废弃，必须冻结正文副本 | `enterprise/apps/web-portal/src/lib/chat-history/sql-store.ts` 的 `replaceAllChatSessionMessages` | 702–730 |
| 可见范围的字段级定义有现成依据：助手消息上的 `reasoning` 是内部推理（排除），`tool_calls` 的 `ToolCallSummary` 含 `tool_name`+`status`（工具状态摘要，保留）与 `args_preview`/`result_preview`（参数与结果预览，按确认决策排除）；`model`/`provider`/`trace_id`/token 计数字段是元数据，不进入受授人可见正文 | `enterprise/packages/core-api/src/chat.ts` 的消息类型与 `ToolCallSummary` | chat.ts 6–12、213–218 |
| 普通聊天历史的持久化层根本不保存工具调用与推理：`serializeMessageMetadata` 只写 attachments、web_search_sources、deep_research（events 截取最后 200 条）、trace_id、interruption 六键，`mapMessage` 读回同样只还原这六键——普通聊天来源的冻结没有 `tool_calls` 可读，工具状态摘要在该来源无源，必须明示缺口、不得凭空补行；`getChatSessionMessages` 为全量顺序读（无分页），条数即完整性证据 | `enterprise/apps/web-portal/src/lib/chat-history/sql-store.ts` 的 `serializeMessageMetadata`、`mapMessage`、`getChatSessionMessages` | 135–156、176–192、344–362 |
| 助手可见正文的现行投影有两处不可直接复用：`parseAssistantContent` 把内嵌 `<think>` 段拆为 reasoning；`recoverIncompleteCodeFences` 在代码围栏未闭合时会从推理段补文本进可见正文（用推理补文）；另有泄漏的工具调用标记与引用占位须剥离（`stripLeakedToolCallMarkup` 等）。冻结投影必须显式避开补文路径，无法可靠提取的内部内容整段剔除 | `enterprise/features/chat/src/assistant-content.ts` 的 `parseAssistantContent`、`recoverIncompleteCodeFences`、`finalizeAssistantDisplayContent` | 104–132、149、185–221 |
| 托管 MA 会话事件是第二套独立来源，与普通聊天历史不是同一存储：iam-core 的 `MaSessionEventView` 原始线缆事件经服务端白名单投影 `toPublicMaEventRow` 后只剩用户/助手文本块、工具名加状态、`resultSummary`（仅由 `is_error` 派生「状态：完成/失败」、原始工具输入输出从不读取）；事件按 `seq` 游标分页（`after_seq`+`limit`，上限 500），被忽略行也推进游标，工具结果可跨页抵达后按 `toolUseId` 合并（`mapMaPublicRowsToDisplay`） | `enterprise/apps/web-portal/src/lib/ma-public-dto.ts` 的 `toPublicMaEventRow`；`enterprise/apps/web-portal/src/lib/ma-transcript-map.ts` 的 `mapMaPublicRowsToDisplay`；`app/api/ma-sessions/[sessionId]/events/route.ts` 的游标参数 | dto 86–163；map 47–92；route 26–46 |
| 产物存储现行形态与 082 目标身份的差距：`ArtifactRecord` 有稳定 `id`（ULID）及租户/用户/会话/运行维度，但无独立版本号与完整 SHA256 字段；读端点 `GET /api/chat/artifacts/[id]` 与会话产物列表均按所有者上下文圈定，受授人无可达路径。版本号与完整哈希字段由 082 的存储落地负责补齐，本项只消费 `(artifactId, version, sha256)` 不自造身份 | `enterprise/apps/web-portal/src/lib/deep-research/artifact-store.ts` 的 `ArtifactRecord`；`app/api/chat/artifacts/[id]/route.ts`；`app/api/chat/sessions/[sessionId]/artifacts/route.ts` | store 14–27；两路由全文 |
| 桌面内部转发与导出不是本项路径：`POST /api/messages/forward` 把消息副本追加进同一本机用户的另一会话；`messagesForShareExport` 输出裁剪后的静态图片/PDF。二者不产生跨账号读取权限、不支持撤销，仅列为禁止冒充项 | `agenticx/studio/server.py` 的 `forward_messages`；`desktop/src/utils/export-pdf-html.ts` 的 `messagesForShareExport` | server 9067；export 127–133 |

## 3. In scope / Out of scope

### In scope（激活后实施，本轮只修订计划）

- 门户侧授权记录与冻结快照：存储层新表保存授权（所有者、受授人、租户、范围、能力位、撤销时间）与分享时刻冻结的消息正文副本（含工具状态摘要过滤规则）及产物版本钉子 `(artifactId, version, sha256)`；不引用现存消息做水位读取。
- 受授人独立只读视图：历史列表「与我分享」分区、只读渲染（复用 `MachiChatView` 消息渲染面并去掉全部写回调与输入区）、本人历史列表与普通会话行为保持不变。
- 能力分离：预览为默认能力，下载为每份授权单独开关；产物预览/下载走授权校验后的读路径，校验钉子版本与完整 SHA256，版本缺失或已删除时明确不可用，不自动换新版。
- 入口接线：顶栏分享按钮接所有者授权动作（选同租户成员、设下载开关、确认）；删除或替换单条假地址复制（1463 处 `?share=` 拼接），未登录访问授权视图返回 401。
- 审计：授权创建、受授人查看、预览、下载、撤销五类事件的结果留痕（保留期见待决项）。

### Out of scope

- 匿名访问、公开链接免登录阅读、跨租户授权（第 4 节确认口径为同租户指定成员）。
- 受授人写入：不授予回复、编辑、编辑产物（ED-020 的新版本只影响所有者侧产物版本，分享按版本钉子保持旧版）、再次转发授权。
- 桌面端受授查看：桌面 Studio 是本机单用户语义（单一桌面令牌），受授视图只落在门户；个人本地文件不经本项进门户（082 已定个人文件留本机）。
- 产物身份与版本字段的存储层落地（归 ED-082）：本项消费其 `(artifactId, version, sha256)`，字段未落地前产物层如实 blocked，不在分享存储里另造一套版本记录冒充。
- 权限攻防验证、跨账号实际访问的本轮执行：本轮仅静态核对与计划修订；激活后的验收用第 5.3 节正常功能路径。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以导出、转发、本人历史或清单元数据冒充受授人可见证据。

## 4. 契约引用

实现主规划 C-01、C-02、C-03（`2026-12-15-enterprise-delivery-master.plan.md:72、76、80`）。已确认决策（2026-12-15）为本项契约正文，任何后续变更须先改本节：

- 可见正文：仅用户提问、助手可见回复、工具状态摘要（`tool_name`+`status`）；排除 `reasoning` 内部推理、`args_preview`/`result_preview` 原始工具参数与结果预览，以及 `model`、`provider`、`trace_id`、token 计数等元数据字段。
- 冻结语义：授权创建时刻把可见正文副本与产物 `(artifactId, version, sha256)` 钉子一并冻结进分享记录；事后消息替换、新增消息或 ED-020 编辑产生新版本都不进入既有分享，后续更新必须重新分享（新授权或对同一授权重新冻结，形态由实施时按第 5 节锚点定死并回写本节）。
- 能力：只读为基线；预览默认开、下载默认关、所有者逐份授权开关（`allowDownload`）；撤销即时阻断后续对话与产物访问，已下载副本不在回收范围（结果页与撤销回执须写明这一边界，不得文案承诺收回）。
- 身份：产物以稳定 `artifactId` 加独立版本号加完整 SHA256 标识（082 已定），禁止 16 位摘要当身份；钉子版本读取不到时返回明确不可用状态，禁止回退到最新版。
- 存储边界：企业任务产物由门户归档（082），个人文件留本机不在可选分享集内；无产物钉子的会话分享为仅对话分享，界面须如实标注「不含产物」。
- 双来源冻结（两套独立来源，分别读取、分别证明完整性，不得混为一谈）：普通门户聊天取自 `chat_messages` 全量顺序读（`getChatSessionMessages`），该来源持久化层已丢弃 `reasoning` 与 `tool_calls`，冻结工具摘要只能来自文本投影结果中不存在的工具行——即普通聊天来源下工具状态摘要无源，冻结结果如实记「工具行源缺失」而不编造；可见正文由显式投影函数产出（见第 5.1 节）。托管 MA 会话取自 iam-core 事件存储，经 `toPublicMaEventRow` 白名单后按 `seq` 游标逐页拉齐到冻结时刻的 `lastSeq` 为止（被忽略行计入游标推进），再以 `mapMaPublicRowsToDisplay` 同款合并规则得到展示行序列；工具行只有名称、状态与状态派生摘要，原始输入输出从不进入冻结。两来源的产物钉子均在本项创建时刻从 082 产物存储的现行版本解析：普通会话经会话维度列表、托管任务经会话与运行维度列表；枚举到的应有产物任一解析不到钉子即整次终止（见下一条），不自动升级到新版。
- 同一时点冻结一致性策略：冻结按「固定水位、拉齐、钉子、摘要复核」四步执行，任一步失败整次创建终止且不落库（不写半成品授权、不写半截快照冒充成功）。水位定义：托管来源为 `getMaSession` 的 `lastSeq` 快照值（同页后来事件即使随页返回，`seq` 大于水位者一律排除）；普通来源为一次全量读到的有序冻结行序列本身。完整性证据不是条数加末条标识（同 id、同数量的中间消息内容变更可绕过该种核对），而是两份有序摘要：冻结行摘要（对 `FrozenRow[]` 规范序列化求完整 SHA256）与产物版本清单摘要（对排序后的 `(artifactId, version, sha256)` 清单求完整 SHA256），随快照一并落库。落库前按同一读口径复核重读：托管来源复核 `lastSeq` 未变且摘要一致，普通来源复核全量行摘要一致，产物manifest摘要一致；任一不一致以 `blocked:freeze-incomplete:<原因>` 终止（含同 id 内容更新、产物在窗口内换版两种情形的用例见 AC-1.7）。托管分页短读与无进展的判定以真实页语义为准（`page.items` 与 `nextAfterSeq`，见第 5.1 节）：末页游标为 `null` 时核原始末 `seq` 是否达到水位，过滤后为空的页同样推进游标，无进展或未达水位即终止。产物钉子在同一窗口内解析：会话应有的产物（按来源维度列表枚举）任一无法解析到 `(artifactId, version, sha256)` 即整次终止（`blocked:freeze-incomplete:artifact-pin-missing`），不存在「不入钉、记缺失、继续成功」的路径；枚举结果为空集时才按仅对话分享继续。例外仅一条：普通来源工具状态摘要无源是持久化层既定缺口，不阻断对话冻结，但结果单列 `toolSummarySource="missing"` 的 blocked 分项并在受授人视图标注该来源无工具行，待该来源存储补齐 `tool_calls` 后另行裁决是否重分享补齐。

仍待决项（实施前须裁定并回填本节；未裁定项在结果中记 blocked 分项，不阻塞其他分项）：

- T1 审计保留期与存储位置：查看/下载事件保留多久、谁可见审计记录（仅所有者？含租户管理员？）、删除会话后审计存废。建议：授权生命周期事件（创建、撤销、到期）保留 180 天，查看/预览/下载事件保留 90 天，仅所有者与租户管理员可见；到期后仅保留聚合计数。待批。
- T2 所有者删除或会话被替换后的快照存废：所有者删除原会话时，既有分享是立即失效还是快照保留至授权撤销/到期（冻结副本使技术上可保留，产品上须明示默认）。建议：所有者删除原会话即全部失效（撤销语义优先于冻结副本的技术可保留性），冻结正文随失效进入待清理、审计事件按 T1 留存；消息整表替换不影响既有分享（冻结副本本就不引用现存消息）。待批。
- T3 有效期：授权支持可选到期时间还是仅撤销终止；默认无到期是否可接受。建议：可选到期、默认无到期、上限 1 年；到期与撤销走同一拒绝路径。待批。
- T4 重新分享形态：更新版本时是新建授权记录还是同一授权重新冻结正文与钉子（影响审计连续性与受授人列表条目数）。建议：新建授权记录，旧授权保持原冻结内容直至其撤销或到期，审计链天然连续、受授人列表以新条目提示更新。待批。
- T5 下载能力粒度：按整份授权统一开关，还是可按单个产物分别允许。建议：v1 按整份授权单开关（确认口径「所有者可单独允许下载」按授权计），单产物粒度等真实用例出现再扩。待批。

与 ED-082、ED-068 的职责划分：082 负责企业产物字节的归档存储、稳定 `artifactId`、独立版本号、完整 SHA256 与字节读端显示面；021 只负责授权记录、冻结正文、受授人视图、预览/下载能力门与撤销；068 是验收视角（站在受授人账号验证可见性），其用例落在 021 的 AC 中执行，不在本项之外另建分享机制。ED-020 网页编辑产生的新版本在 021 侧只表现为钉子版本落后于当前版本，界面提示「分享时版本，当前已有新版」由所有者决定是否重新分享。

## 5. 改动清单

### 5.1 `enterprise/apps/web-portal/src/lib/chat-history/sharing.ts`（新建）

- 位置：新文件，与 `sql-store.ts` 同层；冻结构建器与授权读写在此，存储表结构随门户既有迁移路径落位（迁移文件清单实施时按门户现行规约补记）。
- 改之前：无授权载体；会话读取一律 `tenantId`+`userId` 双条件。
- 改之后（伪代码，照此写）：

```ts
// 显式可见正文投影: 角色白名单 + 内嵌推理段整段剔除 + 泄漏工具标记剥离。
// 禁止复用 parseAssistantContent 的 recoverIncompleteCodeFences 补文路径:
// 代码围栏未闭合时不得从推理段取文本补进可见正文; 未闭合推理段自首个未闭合
// <think> 起至消息末尾整段丢弃, 该消息输出 hideTailFromUnclosedThink=true 标记。
function projectVisibleAssistantText(raw: string): { text: string; omittedReasoningTail: boolean } {
  const normalized = raw.replaceAll("<think>", "<redacted_thinking>") /* 以现行常量为准 */;
  // 逐段切除 redacted_thinking 段(多段全部切除); 遇未闭合段则保留其之前文本并截断其后一切
  // 再依次 stripLeakedToolCallMarkup / stripModelCitationTags / stripPlaceholderCitationMarkers
  // 工具型角色行(tool)整行不进白名单: 原始返回文本不入快照; 摘要只能来自结构化 tool_calls
  // 或托管事件投影, 普通聊天存储层无 tool_calls 源时工具行如实为空集（见第 4 节双来源）
}
// 冻结联合类型: 行序即展示序。两来源各走各映射, 禁止把托管行硬套普通
// ChatMessage 的 role/content/tool_calls 形状(那会丢 seq 行与独立工具行)。
type FrozenRow =
  | { kind: "user" | "assistant"; refId: string; text: string; createdAt?: string }
  | { kind: "tool"; seq?: number; toolUseId: string; toolName: string; status: string; resultSummary?: string }
  | { kind: "status"; seq: number; text: string };

function freezeOrdinary(messages: ChatMessage[]): FrozenRow[] {
  // 普通分支: 全量顺序读的 ChatMessage[]。角色白名单仅 user/assistant;
  // assistant 经 projectVisibleAssistantText 投影; 对象上若有结构化 tool_calls
  // 则在该助手行之后按序产出独立 tool 行(仅 toolName+status), 存储读回路径下
  // 此字段不存在, 工具行为空集并由来源标记 toolSummarySource="missing" 单列(见 FR-6)
  const out: FrozenRow[] = [];
  for (const m of messages) {
    if (m.role !== "user" && m.role !== "assistant") continue;
    const text = m.role === "assistant" ? projectVisibleAssistantText(m.content).text : m.content;
    out.push({ kind: m.role, refId: m.id, text, createdAt: m.created_at });
    for (const t of m.tool_calls ?? []) out.push({ kind: "tool", toolUseId: t.id, toolName: t.tool_name, status: t.status });
  }
  return out;
}

async function freezeHosted(sessionId: string): Promise<FrozenRow[]> {
  // 托管分支(真实页语义: listMaSessionEvents 返回 {items, nextAfterSeq},
  // nextAfterSeq 仅当本页条数等于 limit 时为末行 seq, 否则 null; 路由以
  // toPublicMaEventRow 逐项映射并过滤 null, 游标仍用原始 nextAfterSeq 推进):
  // 先固定水位 freezeLastSeq = (await getMaSession(tenantId, sessionId)).lastSeq;
  // 水位为 0 直接返回空行且不发任何列表请求。
  if (freezeLastSeq === 0) return [];
  const rows: MaPublicEventRow[] = [];
  let afterSeq = 0;
  let lastRawSeq = 0; // 原始页内最大 seq(含被投影过滤掉的项), 末页核水位用
  for (;;) {
    const page = await listMaSessionEvents(tenantId, sessionId, { afterSeq, limit: 500 });
    for (const item of page.items) {
      if (item.seq > freezeLastSeq) throw new FreezeIncomplete("hosted-short-read"); // 越过尚未读到的水位
      lastRawSeq = item.seq; // 原始事件按 seq 升序，过滤前记录
      const pub = toPublicMaEventRow(item); // 每项必经真实白名单投影, 过滤为空不影响推进
      if (pub) rows.push(pub);
      if (lastRawSeq === freezeLastSeq) break;
    }
    if (lastRawSeq === freezeLastSeq) break; // 满页也立即停止，不追读分享后的新增事件
    if (page.nextAfterSeq === null) {
      if (lastRawSeq < freezeLastSeq) throw new FreezeIncomplete("hosted-short-read");
      break;
    }
    if (page.nextAfterSeq <= afterSeq) throw new FreezeIncomplete("hosted-pagination-stalled");
    afterSeq = page.nextAfterSeq;
  }
  // 与真实渲染同一串联: 先服务端白名单行, 再 mapMaPublicRowsToDisplay 按 seq 排序
  // 并把跨页抵达的结果按 toolUseId 合并回调用行, 最后逐行映射为 FrozenRow(顺序不变)
  return mapMaPublicRowsToDisplay(rows).map((r): FrozenRow =>
    r.kind === "tool"
      ? { kind: "tool", seq: r.seq, toolUseId: r.toolUseId, toolName: r.name, status: r.status, resultSummary: r.resultSummary }
      : r.kind === "status" ? { kind: "status", seq: r.seq, text: r.text }
      : { kind: r.kind, refId: String(r.seq), text: r.text });
}
// 返回字段白名单按行 kind 固定: reasoning/args_preview/result_preview/model/provider/
// trace_id/token 永不在 FrozenRow 字面量中出现(托管行另有 toolUseId, 不含原始工具输入输出)
// 创建授权: granteeId 必须等于受授人本人标识且不得等于 ownerId(自授拒绝, 见 FR-2);
// 钉子在创建时刻从 082 产物存储现行版本解析, 应有产物任一解析不到即整次终止(不落库)
// 受授人读取: ctx.tenantId 与记录一致 && ctx.userId === granteeId && revokedAt 为空, 三者任一不符即拒绝;
// 产物读按钉子 (artifactId,version,sha256) 精确取字节, 不匹配钉子版本即 unavailable, 绝不取最新版冒充
```

为什么这样改：消息可整表替换（`replaceAllChatSessionMessages`），引用现存消息的水位法会随替换悄悄变质；冻结副本加版本钉子把「分享时是什么」变成可核对的静态证据，新版不渗透旧分享，重新分享才更新。

### 5.2 `enterprise/apps/web-portal/src/lib/chat-history/sql-store.ts`（修改）与 `types.ts`（修改）

- 位置：`sql-store.ts` 的会话查询段（215–259）旁新增分享记录的创建、按受授人列表、撤销与冻结读取方法；`types.ts` 的 `ChatHistoryContext`（4–7）不改语义，新增分享记录与冻结消息类型。所有者本人的列表与详情查询保持双条件不变，受授人读取走分享记录路径不放宽所有者查询。
- 改之前：只有按所有者上下文的读写；`ArtifactRecord` 无版本与 SHA 维度（归 082 补齐）。
- 改之后：新增 `createShare / listSharesForGrantee / readFrozenShare / revokeShare` 与审计事件写入；产物侧只消费 082 落地后的 `(artifactId, version, sha256)` 字段名，字段未落地期间产物层恒 blocked：会话枚举出的应有产物必然钉子缺失、整次冻结终止（`artifact-pin-missing`），仅当枚举为空集（纯对话会话）时才可继续对话冻结。
- 待批持久化（表结构与迁移文件本轮只列名，批准后按门户现行迁移路径落位）：建议三表——授权主表（租户、所有者、受授人、来源类型与来源标识、下载能力位、创建与撤销时间）、冻结快照表（授权外键、冻结行 JSON、钉子清单 JSON、来源完整性证据：冻结行有序摘要、产物版本清单摘要、托管来源的冻结水位 `freezeLastSeq`）、审计事件表（授权外键、事件类型、行为人、时间）。表名、索引与迁移编号待批（门户既有 PG/MySQL 双言语义沿 sql-store 的 dialect 占位符规约）；在表结构获批前不得在实现中以内存结构或日志文件冒充持久化。

### 5.3 API 路由（新建，目录沿现行 `app/api/chat` 结构）

- `POST /api/chat/sessions/[sessionId]/shares`：所有者创建授权（校验会话归属、受授人在同租户、写入冻结快照与钉子、记录审计）。
- `GET /api/chat/shares`：受授人列出分享给自己的条目（本人历史列表接口不混入分享条目）。
- `GET /api/chat/shares/[shareId]`：返回冻结正文；产物元信息含版本与完整哈希，页面标注分享时版本。
- `GET /api/chat/shares/[shareId]/artifacts/[artifactId]?mode=preview|download`（缺省 preview）：两模式先验授权与钉子。**预览模式返回绑定钉子版本的派生展示内容**（082 产物显示面由钉子版本字节生成的文本抽取或渲染派生体）：派生体记录须带两个彼此独立的摘要字段——`sourceSha256` 等于钉子原件完整 SHA256（标识派生自哪个原件版本），`derivedSha256` 为派生体自身内容摘要（标识派生体本身）；预览响应同时给出二者，校验时以向产物存储核对 `sourceSha256` 等于钉子为准、并以 `derivedSha256` 核对派生体未被替换，派生体自身摘要永远不是原件摘要，不得拿 `derivedSha256` 当作原件哈希通过下载核对。绝不返回原件字节；无可用派生体时返回明确的 `preview-unavailable` 码，同样不回退原件。**原件字节只有下载模式且 `allowDownload` 为真时才返回**，返回前按完整 SHA256 核对钉子。两模式都禁止 302 转发到原件下载地址、禁止把原件 URL 写进响应或页面（无 URL 只是底线，AC 核对的是响应内容性质）；不支持下载时请求 download 模式返回明确的能力拒绝码。派生预览体的生成方、生成时机与存储形态（随产物版本生成并存，还是读时派生）列待批（归 082 显示面裁决），未裁定前产物层预览分项记 blocked。
- `DELETE /api/chat/shares/[shareId]`：所有者撤销，写撤销时间与审计，后续一切读路径拒绝。
- 既有 `GET /api/chat/artifacts/[id]` 与会话产物列表保持所有者圈定不变（不放宽其上下文语义给受授人）。

### 5.4 `enterprise/apps/web-portal/src/components/MachiChatView.tsx`（修改）与 `HistorySessionsPanel.tsx`（修改）

- `MachiChatView`：顶栏分享按钮（1386–1394）接所有者授权弹层（选同租户成员、下载开关、确认）；单条 `onShare` 假地址（1463–1467）删除，改为不提供单条分享或接同一授权动作，禁止保留 `?share=` 复制行为；受授人视图复用消息渲染面但传入只读形态（去掉 `onRetry`/`onUserEditResend`/反馈/删除回调与输入区），标题区标示「分享于<时间>、只读、产物为分享时版本」。
- `HistorySessionsPanel`：新增「与我分享」分区只读条目（所有者名、分享时间、钉子产物数、是否含产物），不进入本人历史排序与搜索语义；撤销后条目消失。

### 5.5 验证步骤（激活实施后执行，本轮不执行，均为正常产品操作）

1. 所有者打开含文本回复与同任务产物（钉子可解析）的会话，经顶栏分享授予同租户受授人（下载关），生成授权回执。
2. 所有者随后在原会话触发消息替换（编辑重发）并经 ED-020 产生该产物新版本；受授人登录打开分享视图，断言仍为分享时正文与旧版产物且页面标注版本落后，不自动更新。
3. 受授人预览看到的是绑定钉子版本的派生展示内容（页面可核对版本与哈希标注）、下载应被拒；所有者打开下载开关后受授人下载原件且副本完整 SHA256 等于钉子；受授人无任何输入框与编辑入口（界面只读）。
4. 所有者撤销后受授人条目消失、直达地址被拒、已下载副本内容不变且界面说明不回收。
5. 未授权的同租户第三人登录后列表与直达均不可见；跨租户授权动作被拒（正常功能呈现，不做构造越权测试）。

## 6. FR / NFR / AC

- **FR-1 分享时刻冻结正文**：WHEN 所有者创建授权，THEN 可见正文副本按「用户提问、助手可见回复、工具状态摘要」三类冻结，剔除推理与参数预览；事后消息替换或新增消息不改变既有分享内容。
  - AC-1.1：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::freeze strips reasoning and tool params`，构造含 `reasoning`、`args_preview`、`result_preview` 与完整 `tool_calls` 的消息，断言冻结结果仅含允许字段；`::frozen snapshot survives replaceAll`，创建后调用 `replaceAllChatSessionMessages` 改写原会话，断言受授人读取仍为冻结正文。
  - AC-1.2：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::visible projection never imports reasoning`，四组构造逐一断言冻结文本与返回字段集合：多段 `<think>` 全部剔除且段间可见正文保留；未闭合 `<think>` 自起始整段截断且标记 `omittedReasoningTail`、其后任何文本不入快照；代码围栏未闭合且推理段含补全代码时，快照不出现推理段代码（禁止复用 `recoverIncompleteCodeFences`）；工具原始返回行（role=tool 或泄漏的 `tool_call`/`invoke` 标记整段）不入快照、工具行仅含 `toolName` 与 `status`；断言冻结对象键集合等于白名单（`id/role/text/toolSummaries/createdAt`），无 `reasoning`/`args_preview`/`result_preview`/`model`/`provider`/`trace_id` 任一键。
  - AC-1.3：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::ordinary source tool summaries absent not invented`，以经 `SqlChatHistoryStore` 写读往返的消息为冻结源（该存储不保存 `tool_calls`），断言冻结工具行为空集、结果标记普通来源工具行无源，且可见正文不因往返丢失（内嵌 `<think>` 仍被投影剔除）。
  - AC-1.4：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::hosted freeze drains pages to fixed lastSeq and chains transcript map`，用真实 `toPublicMaEventRow` 与 `mapMaPublicRowsToDisplay` 串联喂多页事件（含尾随被忽略行、工具结果在后页抵达、同页混入水位之后的后来事件），断言：冻结行序与真实映射输出逐行一致（user/assistant 文本行、独立 tool 行及跨页合并后的状态、status 行）；水位之后的同页事件不入快照；无原始工具输入输出文本；记录的完整性证据含冻结水位 `freezeLastSeq` 与拉齐页数。
  - AC-1.5：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::incomplete freeze aborts without partial grant`，三组构造断言整次创建终止且无授权记录落库：托管末页游标为 `null` 但原始末 `seq` 未达水位（短读）、普通来源拉齐期间被整表替换、应有产物钉子无法解析；普通来源工具行无源单独断言其为 blocked 分项标记而非终止（对话冻结照常、标记如实）。
  - AC-1.6：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::hosted paging uses real cursor semantics`，以真实页形状 `{items, nextAfterSeq}` 的假仓储构造四组：整页过滤后为空仍按原始 `nextAfterSeq` 推进并最终拉齐；末页 `nextAfterSeq=null` 且原始末 `seq` 等于水位时成功、小于水位时短读终止；`nextAfterSeq` 不前进（无进展）时终止；冻结水位为 0 时列表接口调用次数为 0 且结果为空行序列。
  - AC-1.7：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::ordered digest catches in-window content and version swaps`，两组构造：普通来源首读后将中间某条同 id 消息改内容（条数与末条标识不变），复核重读的有序行摘要变化、整次终止；冻结窗口内产物换版（同 `artifactId` 版本与 SHA 变化），版本清单摘要复核不一致、整次终止；并断言成功冻结记录落库摘要等于按规范序列化重算的冻结行摘要与版本清单摘要。
  - AC-1.8：同文件 `hosted freeze stops at the exact boundary`：固定水位 500，首批 500 条原始事件末条被过滤，游标非空也只请求一次；若第 499 条后直接返回 501，不能以新事件补足缺失的 500，必须报 `hosted-short-read` 且不落库。
- **FR-2 受授人独立只读视图**：WHEN 受授人以自己账号打开分享条目，THEN 渲染为独立只读视图（无输入框、无重试/编辑/反馈写回调），标题标示分享时间与版本信息；所有者本人历史列表与普通会话排序、搜索、删除行为不变。
  - AC-2.1：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::grantee view is read only and owner history unchanged`，断言受授人上下文读写面与所有者上下文隔离、所有者列表结果不变。
  - AC-2.2：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::grantee must be the record holder`，断言所有者自授（受授人等于所有者）被拒、第三名用户以自己上下文请求该分享读路径被拒、跨租户上下文同拒（正常功能呈现，不构造越权请求）。
- **FR-3 产物版本钉子与能力分离**：WHEN 受授人打开钉子产物，THEN 预览模式只返回绑定钉子版本的派生展示内容（校验派生体与钉子 SHA256 对应），无派生体时明确不可预览；原件字节只在下载模式且 `allowDownload` 为真时返回；ED-020 产生新版本后旧分享的派生体与原件都仍指向钉子版本；钉子缺失或版本已删时明确不可用，不回退最新版。
  - AC-3.1：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::artifact pin version and download gate`，断言：默认下载模式被拒、开开关后下载原件哈希等于钉子、新版产生后旧分享派生体与原件仍为钉子版本、删版后预览与下载均不可用且不返回新版任何字节。
  - AC-3.2：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::preview returns derived content not original bytes`，核对实际响应内容而非仅地址：预览响应体不等于原件字节且等于钉子版本派生体（文本为该版本的文本抽取/渲染结果）；响应中 `sourceSha256` 等于钉子原件完整 SHA256、`derivedSha256` 等于派生体自身摘要且在该样本上不等于原件哈希、篡改派生体后以 `derivedSha256` 核对失败被拒；派生体缺失时断言返回 `preview-unavailable` 且响应体不是原件字节；另断言两模式均无重定向到原件地址、无原件 URL 字段（地址断言只是附属项，内容性质断言为主）。
- **FR-4 撤销即时阻断**：WHEN 所有者撤销授权，THEN 受授人的列表条目、冻结正文读取、产物预览与下载立即拒绝；撤销前已下载副本不受影响且界面/回执不承诺回收。
  - AC-4.1：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::revoke blocks subsequent reads`，撤销前后四路断言（列表、直达、预览、下载）由可读变拒绝。
- **FR-5 入口真实化与不匿名**：WHEN 点击顶栏分享，THEN 触发真实授权创建（所有者校验）；单条假地址复制被删除；未登录请求分享读路径返回 401。
  - AC-5.1：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::share entry points require auth and real grant`，未登录断言 401、所有者创建断言授权记录落库、也不存在 `?share=` 拼接的断言点。
- **FR-6 会话来源如实标注**：WHEN 会话无企业任务产物钉子（普通聊天），THEN 分享结果标注「仅对话、不含产物」；有钉子时标注产物数与版本，个人本地文件永不进入可选集。
  - AC-6.1：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::conversation only share labelled`，无产物会话的分享记录断言钉子为空且标注字段正确。
- **NFR-1 审计与待决分项**：创建、查看、预览、下载、撤销五类事件留痕（内容只存标识、能力与时间，不存正文副本的二次复制）；T1–T5 未裁定项逐项记 blocked 分项，不得以其他分项通过掩盖；结果只留稳定原因码与完整哈希，不含会话正文。
  - AC-7.1：`enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts::audit events and undecided items segmented`，断言五类事件各一条且待决项未裁定时整项结论非 passed。

## 7. 测试命令

本轮不运行跨账号验收。激活实施后测试命令为（前置：082 的版本号与完整 SHA256 字段、产物读端与派生预览体生成面已落入基线（派生体生成方与时机待批，见第 5.3 节）；未落地时 AC-3.x 的产物层用例记 blocked，不跳过冒充）：

```bash
pnpm --prefix enterprise/apps/web-portal test -- src/lib/chat-history/sharing.test.ts
pnpm --prefix enterprise/apps/web-portal test -- src/lib/chat-history/contract.test.ts
python3.12 -m pytest tests/test_studio_taskspace_file_preview.py -q
```

### 7.1 完成判定

- 判定命令：`sh -c 'echo "blocked:pending-activation T1-audit-retention T2-delete-semantics T3-expiry T4-reshare-form T5-download-granularity" >&2; exit 2'`

激活时须先回填 T1–T5 结论、把判定命令换成覆盖第 6 节 AC 的真实复跑命令（门户测试加受授人正常功能步骤的留痕要求），再进入实施。本阶段执行判定命令恒为 blocked，属预期行为。

## 8. 回滚方式

本阶段只动本计划文件，删除或回退本计划即回滚，无产品改动、无数据与会话变更。实施阶段回滚按第 5 节文件清单逐项还原，并让所有未撤销分享立即失效、撤销后受授人无法再打开任何冻结副本；已下载副本仍按确认口径不回收（界面须保持该说明，不假装回滚收回）。

## 9. 越界边界（no-scope-creep）

```text
.cursor/plans/pending/2026-12-15-ed-021-session-artifact-sharing.plan.md
enterprise/apps/web-portal/src/lib/chat-history/sharing.ts
enterprise/apps/web-portal/src/lib/chat-history/sql-store.ts
enterprise/apps/web-portal/src/lib/chat-history/types.ts
enterprise/apps/web-portal/src/app/api/chat/sessions/[sessionId]/shares/route.ts
enterprise/apps/web-portal/src/app/api/chat/shares/route.ts
enterprise/apps/web-portal/src/app/api/chat/shares/[shareId]/route.ts
enterprise/apps/web-portal/src/app/api/chat/shares/[shareId]/artifacts/[artifactId]/route.ts
enterprise/apps/web-portal/src/components/MachiChatView.tsx
enterprise/apps/web-portal/src/components/HistorySessionsPanel.tsx
enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts
```

- 本阶段（修订计划）不得碰除本计划文件外的任何文件；上列实施文件仅在激活后生效，届时才允许创建或修改。
- 激活后不得碰：`enterprise/apps/web-portal/src/lib/deep-research/artifact-store.ts` 与既有产物路由 `app/api/chat/artifacts/[id]/route.ts` 的所有者圈定语义（版本号与 SHA 字段归 ED-082 负责，本项只消费）、`agenticx/studio/server.py` 与 `message_forward.py`（转发语义不变）、`desktop/` 全部文件、`pyproject.toml`、`.rdflow` 台账。
- 禁止事项：不做权限攻防探索与构造越权请求、不以所有者或管理员账号代替受授人自证、不读取真实用户会话正文与产物内容作样本、不触碰凭据与登录会话、不以导出文件大小或转发卡片存在冒充授权可见证据；激活后的跨账号验收仅走第 5.3 节正常产品路径。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录

- 决策记录（2026-12-15 用户确认）：分享仅受邀人可见；保留期随租户策略，默认 90 天可调（参数化，不得硬编码为永久保留）。

## 决策记录（第二批）

- 决策记录（2026-12-15 第二批用户确认）：批准创建分享三表迁移文件并在本地合成库应用验证；生产应用待发版窗口。迁移文件超出原 §9 的 db-schema 禁区，系本次批准的例外，仅限创建迁移文件与本地合成验证。T2/T4/T5 与审计保留期细则仍待后续裁决（现实现为提案口径）。

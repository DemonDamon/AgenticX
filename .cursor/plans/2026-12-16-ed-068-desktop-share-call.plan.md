# ED-068 桌面端发起跨用户分享（瘦调用切片）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery` 提交 `481ea7bc5`，实施目标树 `03-desktop` 分支 `feat/ed-desktop`。起草前已在 03-desktop 执行 `git merge --ff-only integration/enterprise-delivery` 快进成功（`24d34c90b..481ea7bc5`，97 文件，含后端接缝三件与 seam 计划本身），工作区干净。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本计划保持 pending，不激活、不实施；本轮探针为一次性 `/tmp` node 脚本（运行后已删除）加既有单测静态核对，03-desktop 工作树经 `git status` 核验干净，无产品文件改动。注意：03-desktop 的 `desktop/node_modules` 当前为空壳（无 `.bin`、无 `vite` 包），起草时尝试运行既有 `collab-room-client.test.ts` 在加载 vite 配置阶段失败，桌面侧离线测试的运行前准备须含 `npm install`（见第 7 节），该失败是环境缺包不是用例失败。

---

## 1. Goal

在桌面 Near 加一条瘦调用链：多选消息条的「分享」菜单新增「分享给企业成员」项，点开受授人选择器（复用既有目录搜索 IPC），确认后由 Electron 主进程以设备 PAT 把选中消息快照（仅 user/assistant 可见正文）POST 到门户 `POST /api/desktop/shares`，回执展示分享号/受授人/到期时间；主进程把回执登记到本地注册表，菜单在会话已有分享时提供撤销入口，本地删会话时尽力撤销该会话已登记分享。后端契约逐字沿用已落地的 seam 三件套，不新增任何后端端点；本切片只动 03-desktop。清单原文「会话历史、收藏、分享在桌面端可用」在离线绿之后仍不直接划线，须再走 seam 第 5.5 节的正常产品路径留痕（见第 4 节）。

## 2. 根因与证据

对应主规划 G-03（换端查看待实证）下 ED-068 的最后一块：切片一（`2026-12-16-ed-068-desktop-sharing.plan.md`，03-desktop 提交 `24d34c90b`）已钉死历史/收藏/本地分享面；后端接缝（`2026-12-16-ed-068-desktop-share-seam.plan.md`，门户提交 `c5eaa4c7f`，经集成 `481ea7bc5` 已在本树）已落地 PAT 创建/撤销端点与快照映射。两边之间只剩桌面调用点：菜单项、快照采集、主进程客户端、受授人选择器、回执登记与撤销入口。

起草时的一次性探针（`/tmp` node 脚本，逻辑与第 5.1 节拟写采集器逐行对应，假数据假传输，运行后删除）关键输出逐字抄在下表探针行；真实代码侧以既有测试 `desktop/tests/collab-room-client.test.ts` 的 `searchDirectoryUsers` 用例（337–372 行）静态核对调用形状（桌面依赖缺包，未能实跑，见起草状态注）。

```mermaid
flowchart LR
  menu["ChatPane 分享菜单<br/>+ 分享给企业成员"] -->|"选中消息 Message[]"| collect["快照采集器<br/>仅 user/assistant·去 think/tool"]
  collect --> picker["受授人选择器<br/>collabDirectorySearch IPC"]
  picker -->|"desktopShareCreate IPC<br/>PAT 不出主进程"| main["主进程 desktop-share-client<br/>enterprise.base_url + Bearer"]
  main -->|"POST /api/desktop/shares"| portal["门户 seam 端点<br/>物化 + ordinary 冻结"]
  portal --> receipt["回执<br/>shareId/到期"]
  receipt --> reg["本地注册表<br/>desktop-shares.json"]
  reg --> revoke["菜单撤销入口<br/>DELETE /api/desktop/shares/[id]"]
  delsess["本地删会话"] -->|"尽力撤销登记分享"| revoke
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 桌面多选条的分享菜单只有三件本地行为：复制文本（`shareSelectedAsText`）、分享为图片（`ShareImagePreviewModal`）、保存 PDF（`exportSelectedMessagesToPdf`），菜单 DOM 在多选条内以 portal 挂 body；内部转发是多选条上独立的「转发」按钮，不在分享下拉里。新增「分享给企业成员」应作第四项追加在 PDF 之后，不得改动前三项与转发按钮 | `desktop/src/components/ChatPane.tsx` 回调 `shareSelectedAsText`、`exportSelectedMessagesToPdf`、`forwardSelectedMessages`；分享菜单 JSX | 回调 7159、7207、7150；菜单 15930–15978（按钮组 15897–15929） |
| 选中消息的既有导出管线：`messagesForShareExport(selected, visible)` 先把部分选中的 ReAct 回合展开为整回合，再过滤 tool（仅留 show_widget）与纯 think 的 assistant；PDF 正文对 assistant 再剥 `<think>`。跨用户快照应复用同一管线取行，再由采集器把 tool 行丢弃、assistant 剥 think、空行丢弃 | `desktop/src/utils/export-pdf-html.ts` 函数 `messagesForShareExport`、`expandSelectionForCompletePdfExport`、`isExportableMessage`、`messageBodyHtml` | 120–168、240–250 |
| 渲染层消息行形状：Studio `GET /api/session/messages` 的 snake_case 行经 `mapLoadedSessionMessage` 映射后，`role` 为 user/assistant/tool（system 行映射为 tool），`content` 为字符串，`timestamp` 为 epoch 毫秒数（可缺省），`reasoning` 等过程字段与正文分离。采集器入参就是这种 `Message[]`，`timestamp→created_at` 的 ISO 映射在采集器内完成，缺失则省略该键由服务端打戳 | `desktop/src/utils/session-message-map.ts` 类型 `LoadedSessionMessage`、函数 `mapLoadedSessionMessage` | 270–330、331–390 |
| `<think>` 剥离既有实现：`parseReasoningContent(content)` 返回 `{hasReasoningTag, response, ...}`，剪贴板管线对 assistant 用 `response` 覆写正文。采集器照此口径剥 assistant 的 think（不落第二套正则）；user 正文逐字保留（见决策 D-mask） | `desktop/src/components/messages/reasoning-parser.ts` 函数 `parseReasoningContent`；`desktop/src/utils/markdown-copy-format.ts` 函数 `messagePlainTextForClipboard` | reasoning-parser 7 起；markdown-copy-format 9–21 |
| **探针 P1**：合成消息（user 提问、assistant 带 think 正文、纯 think assistant、show_widget tool 行、system→tool 行、空白 user、无时间戳 assistant）过拟写采集器，输出 `PROBE-P1 rows=[{"role":"user","content":"ED068-PROBE question","created_at":"2023-11-14T22:13:20.000Z"},{"role":"assistant","content":"ED068-PROBE visible answer","created_at":"2023-11-14T22:13:21.000Z"},{"role":"assistant","content":"final answer no ts"}]`。即 tool/system/纯 think/空白行全丢、think 剥净、时间戳转 ISO 且缺失键省略 | 探针脚本（已删）用例 P1；现行同款过滤见上行两锚点 | 见左列 |
| **探针 P2/P3（上限硬拒文案）**：2001 行输入得 `PROBE-P2 cap-rows: 消息条数超过上限（2001 条，最多 2000 条）`；单条 128001 字符得 `PROBE-P3 cap-chars: 单条消息超过 128000 字符上限`。桌面须在发请求前按同口径预检并给出中文可行动文案，服务端 400 文案只作兜底透传 | 探针脚本（已删）用例 P2/P3；服务端上限源见第 4 节 | — |
| PAT 与门户根地址在主进程既有装配：`resolveCollabRoomDeps()` 读 `loadAgxConfig()` 的 `enterprise.base_url`（`normalizePortalBase` 去尾斜杠）与 `enterprise.token`，`hasEnterprisePat` 只查 `enabled && token 非空`；collab 客户端函数签名 `{baseUrl, token, fetchImpl?}`，主进程调用时注入 `proxyAwareFetch`。分享客户端沿用同一 deps 形状与装配，不新造配置读取 | `desktop/electron/main.ts` 函数 `resolveCollabRoomDeps`、`loadAgxConfig`；`desktop/electron/collab-room-client.ts` 类型 `CollabRoomClientDeps` | main 8151–8158、8186–8190、1727 起；collab-room-client 1–5 |
| **地址陷阱**：`resolveMaEndpoint` 优先取 `enterprise.worker.ma_base_url`（网关托管面），为空才回退 `enterprise.base_url`。分享端点在门户进程（`/api/desktop/shares`），若误用 `resolveMaEndpoint`，云租户下会打到网关地址。故本切片客户端必须走 `resolveCollabRoomDeps` 同款的 `enterprise.base_url` 装配，禁止复用 `resolveMaEndpoint` | `desktop/electron/ma-session-client.ts` 函数 `resolveMaEndpoint` | 27–51 |
| 受授人目录对桌面已全线可用且无需新 IPC：electron `searchDirectoryUsers(deps, q)` 发 `GET /api/desktop/directory/users?q=`（只传 q，limit 由服务端封顶 20、无 q 时本部门直属、过滤 disabled），主进程已开 `collab-directory-search` IPC，preload 已暴露 `collabDirectorySearch`，渲染层已有调用方（项目成员邀请，300ms 防抖，读 `display_name/email/dept_name`） | `enterprise/apps/web-portal/src/app/api/desktop/directory/users/route.ts` 函数 `GET`；`desktop/electron/collab-room-client.ts` 函数 `searchDirectoryUsers`；`desktop/electron/main.ts` IPC；`desktop/src/components/projects/ProjectDetailView.tsx` 邀请搜索 | users route 10–49；collab-room-client 486–503；main 8530–8534；ProjectDetailView 215–237 |
| **探针 P4**：拟写选择器搜索路径与现行客户端逐字同形，输出 `PROBE-P4 picker-path=/api/desktop/directory/users?q=ali`；既有测试 `searchDirectoryUsers requests GET /api/desktop/directory/users?q=ali` 以假 fetch 断言 `https://p.example.com/api/desktop/directory/users?q=ali` 与 Authorization 头，形状已被在册测试钉死（本轮因缺包未能实跑，实施时回归） | `desktop/tests/collab-room-client.test.ts` 用例段 | 336–372 |
| 本地注册表先例齐全：主进程写 `~/.agenticx` 下小 JSON 文件用 `getAgxHomeDir()/agxHomePath` 解析数据根（`AGX_HOME`、data_root 指针、bootstrap config 三级），原子写形为 `写 .tmp → chmod 0600 → rename`，读失败回空不崩。分享注册表照此形落 `<agx-home>/desktop-shares.json`，不写 Studio、不进 config.yaml（避免与用户配置面纠缠） | `desktop/electron/agx-home.ts` 函数 `getAgxHomeDir`、`agxHomePath`、`writeDataRootPointer`；`desktop/electron/mcp-oauth-store.ts` 函数 `readStore`、重置段 | agx-home 20–110、134–149；mcp-oauth-store 30–69 |
| 本地删会话的两个主进程入口：单删 `delete-session` 与批删 `delete-sessions-batch`，成功后都已有一行同款清理钩子 `clearWechatDesktopBindingIfDeleted(...)`，且在返回渲染层之前同步执行。删后撤销联动应挂在同一位置后、同样只对成功删除的会话 id 生效；远程撤销走非阻塞尽力而为，不得拖慢或改变删除结果 | `desktop/electron/main.ts` IPC 处理器 `delete-session`、`delete-sessions-batch` | 10419–10442、10444–10475 |
| 既有本地边界测试不会被本切片碰响，无需改：`ed068_desktop_history_favorite_share.check.py` 的静态禁令只查 `desktop/src` 下出现 `/api/chat/shares`（cookie 门户路由）的_offenders，新选择器不含该字符串；`test_ed068_desktop_sharing_boundary.py` 的缺口推导只看 Studio 路由表与转发响应键，本切片不新增 Studio 路由、转发响应不变 | `tests/ed068_desktop_history_favorite_share.check.py` 静态断言段；`tests/test_ed068_desktop_sharing_boundary.py` 函数 `_build_verdict`、常量 `PLAN_GAP_CODES` | check.py 207–215；boundary 82–87、155–198 |
| **探针 P5/P6（错误体与请求键）**：四种服务端错误体经拟写状态保真解析得 `401 企业登录已失效，请重新登录`、`403 desktop PAT scope required`、`400 messages too large`、`404 share not found`（401 体为顶层 `{code,message}`，403/400/404 体为 `{error:{code,message}}`，解析须两形都认）；创建请求键集 `PROBE-P6 create-req-keys=["granteeId","allowDownload","title","desktopSourceSessionId","messages"]` 与 seam 第 4 节逐字一致 | 探针脚本（已删）用例 P5/P6；`enterprise/apps/web-portal/src/lib/chat-history-http.ts` 函数 `chatHistoryBadRequest`；`desktop-collab-room-http.ts` 函数 `desktopRoomUnauthorized` | chat-history-http 21–23；desktop-collab-room-http 9–14 |

结论：菜单落点、快照管线、目录搜索、PAT 装配、注册表形与删除钩子全部在现行代码里有现成锚点，缺的只是把它们串起来的瘦调用（采集器、主进程客户端、注册表、IPC、新菜单项与选择器）。不需要新后端端点、不需要渲染层持有 PAT、不需要 Studio 改动。

## 3. In scope / Out of scope

### In scope

- 新增快照采集器 `desktop/src/utils/desktop-share-snapshot.ts`：`Message[] → {role, content, created_at?}[]`，丢 tool/system、剥 assistant think、丢空行、时间戳映射、上限硬拒（第 5.1 节）。
- 新增主进程客户端 `desktop/electron/desktop-share-client.ts`：`createDesktopShare`、`revokeDesktopShare`、`revokeSharesForLocalSessions`，状态保真错误映射（第 5.2 节）。
- 新增本地注册表 `desktop/electron/desktop-share-registry.ts`：`desktop-shares.json` 的原子读写与条目增删查（第 5.3 节）。
- `desktop/electron/main.ts` 新增三条 IPC（create/revoke/list）并在本地删会话成功后挂尽力撤销钩子（第 5.4 节）；`preload.ts` 与 `global.d.ts` 同步暴露面（第 5.5 节）。
- 新增受授人选择器组件 `desktop/src/components/DesktopSharePicker.tsx`（搜索→选人→确认→回执，及已分享列表→撤销两模式）（第 5.6 节）。
- `ChatPane.tsx` 分享菜单新增「分享给企业成员」项与「撤销已分享」入口（注册表非空时显示），标题与源会话 id 拼装（第 5.7 节）；中英 locale 新键（第 5.8 节）。
- 新增三份离线测试（采集器、客户端、注册表）全程假传输/临时目录（第 5.9 节）。

### Out of scope

- 任何后端改动：门户 seam 三件、ED-021 服务层、Studio 路由、`agenticx/**`、企业包全部不动；快照恒仅对话（无产物/附件——附件图片不随行发送，widget 图形等 tool 行丢弃，如实为仅对话分享）。
- 桌面内查看「我收到的分享」列表或受授人视图：维持门户 cookie 链，本切片不新增读/list 桌面端点（seam 第 5.3 节同一口径）。注册表只记本机发起的分享，供撤销与删后联动。
- 允许下载开关：创建固定 `allowDownload=false`（确认页明示「对方只能预览」），开关 UI 留后续切片（决策 D-download）。
- 整会话一键分享：本切片快照 = 当前多选管线圈出的消息（回合展开口径与复制文本/PDF 一致）；未多选时分享菜单不出现，与现行三项同门（决策 D-snapshot）。
- 群聊发言人保留：后端行形只有 role/content/created_at，多分身群聊快照会把各分身发言都压成 assistant（与门户冻结投影同口径），本切片不扩契约。
- 受授人再分享、匿名链接、跨租户、分享有效期修改：维持 ED-021 全部口径；到期由服务端 90 天默认决定，回执只展示。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动启动 Electron/服务、不以替身冒充实测。本计划不激活、不提交、不写 C-01 `result.json` 本身。

开放决策（激活前裁定，未裁定按推荐默认实施并在结果分段记账）：

| 门 | 事项 | 推荐默认 | 不裁定的代价 |
| --- | --- | --- | --- |
| D-snapshot | 快照范围 | 当前多选经 `messagesForShareExport` 展开圈定（与复制/PDF 同口径） | 改整会话须另加非多选入口与全量加载路径，超出瘦调用 |
| D-delete | 本地删会话是否自动撤销 | 纳入本切片：删成功后非阻塞尽力撤销登记分享，失败保留注册表条目（见第 5.4 节） | 不做则分享存活至手动撤销/到期（≤90 天），与 ED-021 托管缺口同类 |
| D-download | `allowDownload` | 固定 false，确认页明示仅预览 | 开关是产品决定（下载副本不可回收），须先定口径 |
| D-mask | user 正文是否过密钥掩码 | 逐字保留（快照保真；`messagePlainTextForClipboard` 的掩码只用于剪贴板面） | 若改走掩码，分享内容与原会话不一致且不可逆，须明示 |
| D-menu | 未登录企业账号时菜单项是否显示 | 照常显示，搜索/创建步以明确文案失败（登录失效） | 隐藏则无从发现分享能力，且需渲染层先探登录态 |

## 4. 契约引用

冻结契约逐字沿用 seam（`2026-12-16-ed-068-desktop-share-seam.plan.md` 第 4 节）与落地代码，本计划不新增同义名、不改字段：

- `POST /api/desktop/shares`（门户，PAT `Bearer agx-pat-*` + `desktop:managed` scope）：请求体 `{granteeId: string（必填）, allowDownload?: boolean（本切片恒 false）, title?: string（≤200，空白视为缺省）, desktopSourceSessionId?: string（≤128，仅回显）, messages: [{role:"user"|"assistant", content:string, created_at?: ISO 字符串}]（1..2000 条）}`。注意字段是 `created_at` 蛇形，不是 `createdAt`。响应信封 `{code:"00000",message:"ok",data:{shareId, granteeId, allowDownload, expiresAt, artifactCount, containsArtifacts, toolSummarySource, sourceSessionId, desktopSourceSessionId}}`，恒 `artifactCount=0`、`containsArtifacts=false`、`toolSummarySource="missing"`。
- `DELETE /api/desktop/shares/[shareId]`：无请求体；成功回执与 cookie 撤销同形（含 `downloadedCopiesReclaimable:false`）；非所有者或不存在统一 404。
- 鉴权与错误体两形并存，客户端解析须都认：401 为顶层 `{code:"40101", message:"企业登录已失效，请重新登录"}`；403 scope 为 `{error:{code:"40301", message:"desktop PAT scope required"}}`；400 为 `{error:{code:"40001", message}}`，上限文案服务端原文为 `messages too large`（超 2000）与 `message content too large`（单条超 128000）；404 为 `{error:{code:"40401", message:"share not found"}}`。桌面预检文案（中文可行动）见第 5.1 节，服务端文案只作兜底。
- 目录搜索沿用既有 `GET /api/desktop/directory/users?q=&limit=`（limit 服务端封顶 20）：无 q 时本部门直属用户（需身份带 deptId），过滤 disabled。本切片选择器只调用既有 IPC `collabDirectorySearch`，不新增搜索面。
- 上限常量两处各一份须同值：服务端源是 `MAX_MESSAGE_CONTENT_CHARS=128000`（`chat-message-sanitize.ts` 13 行）与 `DESKTOP_SHARE_MAX_MESSAGES=2000`（`desktop-share-payload.ts` 5 行）；桌面采集器复制这两个字面量并在代码注释标明出处行，测试以独立字面量钉死，漂移时测试先红。

C-01 本条填法（`id=ED-068`，`plan=2026-12-16-ed-068-desktop-share-call`，`command` 为第 7.1 节命令原文）：`status` 表示清单项整体，本切片后仍为 `blocked`；`reason` 固定三段顺序不变：`offline_pin=passed|failed|blocked`、`desktop_thin_call=implemented|blocked`、`sheet=yellow`。第二段在离线判定通过后记 `implemented` 只表示桌面调用链离线成立，不得把 `status` 记 `passed` 或把 `sheet` 记已划掉。理由：清单句要求分享「在桌面端可用」，离线假传输不能代替真实受授人可见性留痕。

**清单行划线判定（sheet seq 68）：** 本切片离线通过单独不得划线。划线条件 = 本切片落地后走 seam 第 5.5 节正常产品路径留痕三步（桌面真机发起→受授人经门户「与我分享」视图可见且本地改动不影响快照→桌面撤销或门户删源后四路皆拒），注记沿用 seam 既有口径「生产迁移应用待发版窗口」。历史、收藏两分项已由切片一钉死，不再重复取证。

## 5. 改动清单

实施发生在 `03-desktop`，路径相对该仓库根。行号为起草时行号，实施时以锚点为准。

### 5.1 新增快照采集器 `desktop/src/utils/desktop-share-snapshot.ts`

- 位置：新文件。导出上限常量、行类型、采集函数与错误类各一；`Message` 类型由 `../store` 导入（`export-pdf-html.ts` 同款，11 行锚点）。
- 改之前：渲染层无「选中消息 → seam 快照行」的纯函数拼装点；各分享面（复制/图片/PDF）各有取行逻辑，跨用户面无从复用。
- 改之后（照此写）：

```ts
import type { Message } from "../store";
import { parseReasoningContent } from "../components/messages/reasoning-parser";

// 与门户 seam 同值（出处：enterprise/apps/web-portal/src/lib/chat-message-sanitize.ts
// MAX_MESSAGE_CONTENT_CHARS=128000；lib/desktop-share-payload.ts DESKTOP_SHARE_MAX_MESSAGES=2000）。
// 桌面无法 import 门户包，复制字面量并由单测独立钉死，漂移先在测试变红。
export const DESKTOP_SHARE_MAX_MESSAGES = 2000;
export const DESKTOP_SHARE_MAX_CONTENT_CHARS = 128000;

export type DesktopShareSnapshotRow = {
  role: "user" | "assistant";
  content: string;
  created_at?: string;
};

export class DesktopShareSnapshotError extends Error {}

/**
 * Message[]（须先过 messagesForShareExport 的回合展开与 think-only 过滤）-> seam 快照行。
 * 只留 user/assistant；assistant 剥 <think>（与 messagePlainTextForClipboard 同口径，
 * user 正文逐字保留）；剥后为空的行丢弃；timestamp 有限且 >0 才转 ISO 写入 created_at，
 * 否则省略该键由服务端打戳；上限硬拒不截断，文案中文可行动。
 */
export function collectDesktopShareSnapshot(messages: readonly Message[]): DesktopShareSnapshotRow[] {
  const rows: DesktopShareSnapshotRow[] = [];
  let oversizeCount = 0;
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    let content = message.content || "";
    if (message.role === "assistant") {
      const parsed = parseReasoningContent(content);
      if (parsed.hasReasoningTag) content = parsed.response;
    }
    if (!content.trim()) continue;
    if (content.length > DESKTOP_SHARE_MAX_CONTENT_CHARS) oversizeCount += 1;
    const row: DesktopShareSnapshotRow = { role: message.role, content };
    const ts = message.timestamp;
    if (typeof ts === "number" && Number.isFinite(ts) && ts > 0) {
      row.created_at = new Date(ts).toISOString();
    }
    rows.push(row);
  }
  if (rows.length === 0) throw new DesktopShareSnapshotError("没有可分享的内容");
  if (rows.length > DESKTOP_SHARE_MAX_MESSAGES) {
    throw new DesktopShareSnapshotError(
      `消息条数超过上限（共 ${rows.length} 条，最多 ${DESKTOP_SHARE_MAX_MESSAGES} 条），请减少选取范围后重试`,
    );
  }
  if (oversizeCount > 0) {
    throw new DesktopShareSnapshotError(
      `有 ${oversizeCount} 条消息超过单条 ${DESKTOP_SHARE_MAX_CONTENT_CHARS} 字符上限，请减少选取范围后重试`,
    );
  }
  return rows;
}
```

为什么这样改：上限先于组装请求在渲染层预检，用户在选择器打开前即得到可行动文案，服务端 400 只兜底；user 逐字、assistant 只剥 think，与门户侧 `projectVisibleAssistantText` 的投影分工一致（服务端还会再剥一次，幂等）；空行预丢避免服务端 `message content required` 的白跑一趟。

### 5.2 新增主进程客户端 `desktop/electron/desktop-share-client.ts`

- 位置：新文件。借形 `collab-room-client.ts`（deps 类型自其导入，不复制）与 `ma-session-client.ts` 的 `readErrorBody`（状态保真解析，自写一份同款小函数——collab 的 `requestJson` 会把错误收敛成固定文案、丢失 400 上限原文，不能复用）。
- 改之前：主进程无 `/api/desktop/shares` 调用点；PAT 只够 collab 目录与托管面。
- 改之后（结构照此写，文案逐字）：

```ts
import { normalizePortalBase, type CollabRoomClientDeps } from "./collab-room-client";
import { proxyAwareFetch } from "./proxy-fetch";
import {
  listDesktopSharesForSession,
  removeDesktopShare,
  type DesktopShareRegistryEntry,
} from "./desktop-share-registry";

export type DesktopShareCreateInput = {
  granteeId: string;
  allowDownload?: boolean;
  title?: string;
  desktopSourceSessionId?: string;
  messages: Array<{ role: "user" | "assistant"; content: string; created_at?: string }>;
};

export type DesktopShareReceipt = {
  shareId: string;
  granteeId: string;
  allowDownload: boolean;
  expiresAt: string;
  artifactCount: number;
  containsArtifacts: boolean;
  toolSummarySource: string;
  sourceSessionId: string;
  desktopSourceSessionId: string | null;
};

export type DesktopShareClientResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; error: string };

// 状态保真请求：成功解 {code,message,data} 信封；失败认 {error:{code,message}} 与
// 顶层 {code,message} 两形（401 是后者），文案映射：401 登录失效、403 scope、
// 400 服务端原文透传、404 分享不存在或已撤销、其余通用失败。错误文本永不含 PAT 与请求体。
async function shareRequest<T>(deps, path, init, timeoutMs = 15_000): Promise<DesktopShareClientResult<T>> { /* 照 ma-session-client readErrorBody 形实现 */ }

export async function createDesktopShare(
  deps: CollabRoomClientDeps,
  input: DesktopShareCreateInput,
): Promise<DesktopShareClientResult<DesktopShareReceipt>> {
  // 只挑四键 + messages 组请求体（渲染层多传的字段如受授人显示名在此剥掉，永不发送）
  return shareRequest(deps, "/api/desktop/shares", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      granteeId: input.granteeId,
      allowDownload: input.allowDownload === true,
      title: input.title,
      desktopSourceSessionId: input.desktopSourceSessionId,
      messages: input.messages,
    }),
  });
}

export async function revokeDesktopShare(
  deps: CollabRoomClientDeps,
  shareId: string,
): Promise<DesktopShareClientResult<{ shareId: string; downloadedCopiesReclaimable: boolean }>> {
  return shareRequest(deps, `/api/desktop/shares/${encodeURIComponent(shareId)}`, { method: "DELETE" });
}

/**
 * 本地删会话后的尽力撤销：逐条撤销登记分享，成功或 404 即摘注册表，
 * 网络类失败保留条目等下次处理。逐条短超时、互不等待语义由调用方 fire-and-forget 兜底。
 */
export async function revokeSharesForLocalSessions(
  deps: CollabRoomClientDeps,
  sessionIds: readonly string[],
  home?: string,
): Promise<{ revoked: string[]; failed: string[] }> { /* 读 registry → 逐条 revokeDesktopShare(5_000) → ok/404 摘条 */ }
```

为什么这样改：deps 与 baseUrl 规范化借 collab 同形（`normalizePortalBase`），但传输与错误解析自带一份保真实现，因为分享链的错误文案（上限、scope）对用户有行动含义，collab 的固定文案映射会吞掉；请求体逐键拼装而非整包转发渲染层对象，堵住显示名等本地字段误送门户。

### 5.3 新增本地注册表 `desktop/electron/desktop-share-registry.ts`

- 位置：新文件。形制照 `mcp-oauth-store.ts`（读失败回空、原子写、0600）+ `agx-home.ts` 的 `agxHomePath`（数据根解析，不硬编码 `~/.agenticx` 字面路径）。
- 改之前：桌面无任何「本地会话 → 门户分享号」映射存处，撤销只能靠用户记分享号，不可能。
- 改之后（照此写）：

```ts
import fs from "node:fs";
import path from "node:path";
import { agxHomePath, getAgxHomeDir } from "./agx-home";

export type DesktopShareRegistryEntry = {
  shareId: string;
  desktopSourceSessionId: string;
  granteeId: string;
  granteeDisplayName: string;
  title: string;
  createdAt: string; // ISO，本机登记时间
  expiresAt: string; // 服务端回执原样
};

type RegistryFile = { version: 1; shares: DesktopShareRegistryEntry[] };

export function desktopShareRegistryPath(home?: string): string {
  return home ? path.join(home, "desktop-shares.json") : agxHomePath("desktop-shares.json");
}

function readRegistry(home?: string): RegistryFile {
  try {
    const parsed = JSON.parse(fs.readFileSync(desktopShareRegistryPath(home), "utf-8")) as unknown;
    if (parsed && typeof parsed === "object" && (parsed as RegistryFile).version === 1
      && Array.isArray((parsed as RegistryFile).shares)) return parsed as RegistryFile;
  } catch { /* 缺失/损坏一律空表，不崩 */ }
  return { version: 1, shares: [] };
}

function writeRegistry(reg: RegistryFile, home?: string): void {
  const file = desktopShareRegistryPath(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(reg, null, 2)}\n`, { encoding: "utf-8", mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

export function recordDesktopShare(entry: DesktopShareRegistryEntry, home?: string): void {
  const reg = readRegistry(home);
  reg.shares = reg.shares.filter((s) => s.shareId !== entry.shareId);
  reg.shares.push(entry);
  writeRegistry(reg, home);
}

export function listDesktopSharesForSession(sessionId: string, home?: string): DesktopShareRegistryEntry[] {
  const sid = String(sessionId || "").trim();
  if (!sid) return [];
  return readRegistry(home).shares.filter((s) => s.desktopSourceSessionId === sid);
}

export function removeDesktopShare(shareId: string, home?: string): boolean {
  const reg = readRegistry(home);
  const next = reg.shares.filter((s) => s.shareId !== shareId);
  if (next.length === reg.shares.length) return false;
  reg.shares = next;
  writeRegistry(reg, home);
  return true;
}
```

为什么这样改：注册表只存撤销与联动必需的最小集（分享号、源会话、受授人 id+显示名、标题、登记/到期时间），不存正文、不存 PAT；`home` 注入参数与 `mcp-oauth-store` 同款以便单测用临时目录；损坏回空保证坏文件永不阻塞删会话/查列表。

### 5.4 主进程 IPC 与删后撤销钩子 `desktop/electron/main.ts`

- 位置：三条 IPC 紧贴既有 `collab-directory-search` 处理器之后（8534 行后）；删后钩子挂在 `delete-session`（10436 行 `clearWechatDesktopBindingIfDeleted([sid])` 之后）与 `delete-sessions-batch`（10469 行同款调用之后）各加一行调用。文件头 import 区加 `desktop-share-client` 与 `desktop-share-registry` 的导入（照 119 行 collab 导入同款，加在 collab 导入附近，不整段替换）。
- 改之前：渲染层无法发起/撤销分享；删本地会话与已发分享零关联。
- 改之后（照此写）：

```ts
// collab-directory-search 处理器之后
ipcMain.handle("desktop-share-create", async (_event, payloadRaw: unknown) => {
  const deps = resolveCollabRoomDeps(); // portal base_url，禁止 resolveMaEndpoint（网关地址陷阱）
  if (!deps) return { ok: false, status: 401, error: "未登录企业账号，无法发起分享" };
  const payload = (payloadRaw && typeof payloadRaw === "object" ? payloadRaw : {}) as Record<string, unknown>;
  const granteeId = typeof payload.granteeId === "string" ? payload.granteeId.trim() : "";
  if (!granteeId) return { ok: false, status: 400, error: "请选择受授人" };
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  if (messages.length === 0) return { ok: false, status: 400, error: "没有可分享的内容" };
  const result = await createDesktopShare(
    { ...deps, fetchImpl: proxyAwareFetch },
    {
      granteeId,
      allowDownload: payload.allowDownload === true,
      title: typeof payload.title === "string" ? payload.title : undefined,
      desktopSourceSessionId:
        typeof payload.desktopSourceSessionId === "string" ? payload.desktopSourceSessionId : undefined,
      messages: messages as DesktopShareCreateInput["messages"],
    },
  );
  if (result.ok) {
    // 登记只在主进程：显示名取渲染层 payload（仅本地展示，永不进门户请求体——client 已逐键拼装）
    recordDesktopShare({
      shareId: result.data.shareId,
      desktopSourceSessionId: result.data.desktopSourceSessionId ?? "",
      granteeId: result.data.granteeId,
      granteeDisplayName: typeof payload.granteeDisplayName === "string" ? payload.granteeDisplayName : "",
      title: typeof payload.title === "string" ? payload.title : "",
      createdAt: new Date().toISOString(),
      expiresAt: result.data.expiresAt,
    });
  }
  return result;
});
ipcMain.handle("desktop-share-revoke", async (_event, shareIdRaw: unknown) => {
  const deps = resolveCollabRoomDeps();
  if (!deps) return { ok: false, status: 401, error: "未登录企业账号，无法撤销分享" };
  const shareId = typeof shareIdRaw === "string" ? shareIdRaw.trim() : "";
  if (!shareId) return { ok: false, status: 400, error: "分享不存在或已撤销" };
  const result = await revokeDesktopShare({ ...deps, fetchImpl: proxyAwareFetch }, shareId);
  if (result.ok || result.status === 404) removeDesktopShare(shareId);
  return result;
});
ipcMain.handle("desktop-share-list", async (_event, sessionIdRaw: unknown) => {
  const sessionId = typeof sessionIdRaw === "string" ? sessionIdRaw.trim() : "";
  return { ok: true, data: { shares: listDesktopSharesForSession(sessionId) } };
});
```

删后钩子（两处各一行调用，helper 定义在删除处理器附近）：

```ts
const revokeSharesAfterLocalDelete = (sessionIds: readonly string[]) => {
  const deps = resolveCollabRoomDeps();
  if (!deps || sessionIds.length === 0) return;
  void revokeSharesForLocalSessions({ ...deps, fetchImpl: proxyAwareFetch }, sessionIds)
    .catch(() => undefined); // 尽力而为：远程失败不改变本地删除结果，条目留在注册表待重试面
};
```

为什么这样改：两个删除入口本就以「成功后同款清理钩子」收尾，挂同一位置对前端零感知；helper 同步返回、远程撤销异步尽力执行，删会话延迟不受门户可用性影响（决策 D-delete 的落地形）。选人搜索不新增 IPC——菜单搜索步直接用既有 `collabDirectorySearch`，其失败文案（登录失效/服务不可用）已在册。

### 5.5 暴露面同步 `desktop/electron/preload.ts` 与 `desktop/src/global.d.ts`

- 位置：preload 紧贴 `collabDirectorySearch`（159 行）之后；global.d.ts 紧贴 `collabDirectorySearch` 类型（733–737 行）之后。两处各加三行同款转发与类型，类型逐字用第 5.2/5.3 节的 `DesktopShareReceipt`/`DesktopShareRegistryEntry` 结构手写（渲染层类型不从 electron 目录 import，照 collab 现行做法在 global.d.ts 内联结构）：

```ts
desktopShareCreate: async (payload: {
  granteeId: string; allowDownload?: boolean; title?: string;
  desktopSourceSessionId?: string; granteeDisplayName?: string;
  messages: Array<{ role: "user" | "assistant"; content: string; created_at?: string }>;
}) => ipcRenderer.invoke("desktop-share-create", payload),
desktopShareRevoke: async (shareId: string) => ipcRenderer.invoke("desktop-share-revoke", shareId),
desktopShareList: async (sessionId: string) => ipcRenderer.invoke("desktop-share-list", sessionId),
```

为什么这样改：PAT 与注册表路径永不进渲染层，渲染层只拿回执与条目；`granteeDisplayName` 只在 IPC payload 里单向进主进程登记，client 逐键拼装保证不外发。

### 5.6 新增选择器组件 `desktop/src/components/DesktopSharePicker.tsx`

- 位置：新文件，props `{ open, mode: "share" | "manage", messageCount?, shares?, onClose, onShareToUser, onRevokeShare }`；文案走 `useTranslation`（照 `ProjectDetailView.tsx` 3 行），样式用主题 token（`bg-surface-panel`、`border-border`、`text-text-strong`，与分享菜单 portal 同款语言），不硬编码颜色。
- 改之前：桌面无受授人选择面；目录搜索结果只被项目邀请面消费。
- 改之后（行为照此写）：

  - share 模式：标题「分享给企业成员」；搜索框自带 300ms 防抖（照 ProjectDetailView 215–237 的定时器形）调 `window.agenticxDesktop.collabDirectorySearch(q)`，空 q 即拉本部门直属（服务端默认）。结果行显示 `display_name`、部门 `dept_name`、邮箱 `email`（空项省略），点行进确认态：受授人姓名/部门、消息条数（props 注入）、固定文案「对方只能预览对话内容，无法下载文件」、确认/返回按钮。确认调 `onShareToUser(user)`（ChatPane 侧拼 IPC 或直调 `desktopShareCreate`，见 5.7），进行中按钮禁用防连点。
  - 回执态：成功显示「已分享给 {name}」+ 分享号后 8 位 + 到期日期（`expiresAt` 前 10 位），只有一个「完成」按钮关闭；失败在选择器内就地显示错误文案（靠触发点展示，不用顶栏 toast），含 401 登录失效、403 scope、400 上限原文透传三种。
  - manage 模式：列表渲染登记条目（受授人显示名优先、退 id；标题；到期日），每行「撤销」按钮，调 `onRevokeShare(shareId)`，成功后该行即时消失（父层刷新 list），404 同样消失并提示已失效；空态文案「暂无已分享记录」。
  - 关闭：遮罩点击、右上角 ✕、Escape 三路同现行弹层惯例；打开期间 Escape 不与 ChatPane 其他浮层冲突（组件内监听，照 ProjectDetailView 238–252 形）。

为什么这样改：搜索/IPC/回执全在一个小组件内收口，ChatPane 只管开/关与回调，不把选择器状态塞进 17k 行的 ChatPane 本体；两模式共用一个组件避免再建第二个弹层。

### 5.7 `ChatPane.tsx` 菜单项与接线

- 位置：分享菜单 JSX（15940–15975），在「保存为 PDF」按钮之后、闭合 `</div>` 之前追加两项；回调与状态定义在 `exportSelectedMessagesToPdf`（7207 行 `shareSelectedAsText` 附近）之后新增 `openDesktopShare`；import 区在 514–515 行既有 share 导入旁追加采集器与选择器导入。state 照既有 `shareMenuOpen`（3796 行）同款新增 `desktopSharePicker`（`{mode:"share"} | {mode:"manage"} | null`）。
- 改之前：分享菜单三项全本地；无发起/撤销跨用户分享的路径。
- 改之后（新增菜单项照此写；`t()` 键见第 5.8 节）：

```tsx
<button
  type="button"
  role="menuitem"
  className="rounded-lg px-2.5 py-2 text-left text-[13px] text-text-strong transition-colors hover:bg-surface-hover"
  onClick={() => {
    setShareMenuOpen(false);
    openDesktopShare();
  }}
>
  {t("share.toEnterpriseUser")}
</button>
{paneShares.length > 0 ? (
  <button type="button" role="menuitem" className="...同上..."
    onClick={() => { setShareMenuOpen(false); setDesktopSharePicker({ mode: "manage" }); }}>
    {t("share.manageShares", { count: paneShares.length })}
  </button>
) : null}
```

其中 `openDesktopShare` 照此写（采集失败走既有 `setStallHintToast` 就地提示，如 PDF 导出失败的现行形）：

```ts
const openDesktopShare = useCallback(() => {
  if (!pane.sessionId) return;
  let snapshot: ReturnType<typeof collectDesktopShareSnapshot>;
  try {
    snapshot = collectDesktopShareSnapshot(
      messagesForShareExport(selectedMessages, visibleMessages),
    );
  } catch (e) {
    setStallHintToast(
      e instanceof DesktopShareSnapshotError ? e.message : t("share.toEnterpriseUserFailed"),
    );
    return;
  }
  setPendingDesktopShare({
    messages: snapshot,
    title: paneAvatarMeta.name || pane?.avatarName || t("share.conversationRecord"),
    desktopSourceSessionId: pane.sessionId,
  });
  setDesktopSharePicker({ mode: "share" });
}, [locale, pane?.avatarName, pane.sessionId, paneAvatarMeta.name, selectedMessages, t, visibleMessages]);
```

`paneShares` 在 `pane.sessionId` 变化与分享菜单打开时经 `window.agenticxDesktop.desktopShareList(pane.sessionId)` 刷新（失败回空不抛）；`onShareToUser(user)` 直调 `desktopShareCreate({...pending, granteeId: user.id, granteeDisplayName: user.display_name, allowDownload: false})` 并把结果交选择器呈回执，成功后刷新 `paneShares` 并 `setSelectedMessageIds(new Set())`（与 PDF 成功收口同款，7190 行）；`onRevokeShare(shareId)` 调 `desktopShareRevoke` 后刷新 `paneShares`。选择器渲染挂在既有 `ShareImagePreviewModal`（16916 行）旁。

为什么这样改：新项只追加不改既有三项与转发按钮；采集在打开选择器前同步完成，上限问题在选人之前就拦下；标题取数复用 PDF 导出同链（分身名 → 会话名 → 默认记录名），服务端再拼「桌面分享源 · 」前缀。

### 5.8 locale 新键 `desktop/locales/zh/chat.json` 与 `en/chat.json`

- 位置：`share` 对象内紧贴 `asPdf`（113–115 行）之后追加同批键（双语同键集，英文为回退）：

```text
zh: toEnterpriseUser「分享给企业成员」、toEnterpriseUserFailed「无法发起分享，请稍后重试」、
    pickerSearchPlaceholder「搜索姓名或邮箱」、pickerNoDownloadNote「对方只能预览对话内容，无法下载文件」、
    pickerSend「确认分享」、pickerSending「分享中…」、pickerDone「完成」、
    shareReceiptTitle「已分享给 {{name}}」、shareExpiresOn「有效期至 {{date}}」、
    manageShares「撤销已分享（{{count}}）」、manageEmpty「暂无已分享记录」、
    revokeShare「撤销」、revokedNote「该分享已失效」
en: 对应英文句（Share to enterprise user / …
```

为什么这样改：菜单与选择器文案集中进既有 `share.*` 命名空间，不新造 locale 文件；计数与姓名走 `{{}}` 插值，照同文件 `exportMeta` 现行形。

### 5.9 新增离线测试（三份，假传输/临时目录）

- 位置：`desktop/src/utils/desktop-share-snapshot.test.ts`（渲染层纯函数，照 `session-message-map.test.ts` 形）；`desktop/tests/desktop-share-client.test.ts` 与 `desktop/tests/desktop-share-registry.test.ts`（主进程模块，照 `collab-room-client.test.ts` 的假 fetch 注入形：DEPS_BASE 同款 `{baseUrl:"https://p.example.com", token:SYNTHETIC_PAT_VALUE, fetchImpl}` 逐例捕获 url/init 后断言，401 形体、403 scope、上限 400、404 四种错误体逐字用第 4 节原文）。
- 改之前：无本切片测试；现行在册的 collab/ma 客户端测试不覆盖 shares 链。
- 改之后：断言点见第 6 节 AC；构造数据独立字面量（哨兵串 `ED068-SHARE-QUESTION`、`ED068-SHARE-ANSWER`，受授人 id 用合成 ULID 形串）。注册表用例以临时目录作 `home` 参数，删文件清理；禁止改名、禁止联网、禁止真 HOME。

## 6. FR / NFR / AC

- **FR-1 菜单入口**：WHEN 用户多选至少一条消息打开分享菜单，THEN 菜单在既有三项之后显示「分享给企业成员」；WHEN 当前会话注册表非空，THEN 另显示「撤销已分享（N）」项；WHEN 无选中消息，THEN 分享菜单整体不出现（与现行同门，不新增常驻入口）。
  - AC-1.1：静态断言对 `ChatPane.tsx` 恰含 `t("share.toEnterpriseUser")` 与 `t("share.manageShares"` 各一处新增菜单项、且既有 `share.copyText`/`share.asImage`/`share.asPdf` 三键仍各一处（写入 `desktop-share-snapshot.test.ts` 同文件顶部静态段或单立 `desktop/tests/desktop-share-menu.test.ts`，实施时二选一并在结果记账）；菜单项位置在 PDF 项之后由源码序断言钉死。
- **FR-2 快照采集映射**：WHEN 采集器收到含 tool/system 行、带 think 的 assistant、纯 think assistant、空白 user、无 timestamp 行的 `Message[]`，THEN 输出仅 user/assistant 行，assistant 正文无 think 残留，空行剔除，timestamp 有限正数转 ISO 的 `created_at` 且缺失时无该键。
  - AC-2.1：`desktop/src/utils/desktop-share-snapshot.test.ts::collectDesktopShareSnapshot maps Studio-derived rows to seam payload`，以探针 P1 同款合成行（哨兵 `ED068-SHARE-QUESTION`/`ED068-SHARE-ANSWER`）断言输出逐字等于三行期望；纯 think 与空白行不出现、tool 行不出现、无 timestamp 行无 `created_at` 键。
- **FR-3 上限硬拒（预检）**：WHEN 采集后行数 >2000 或任一行内容 >128000 字符或可用行数为 0，THEN 抛 `DesktopShareSnapshotError` 且文案为第 5.1 节字面句（条数句含实际条数与上限数、超长句含超长条数与单条上限），不截断、不发请求。
  - AC-3.1：同文件 `::collectDesktopShareSnapshot rejects over-cap snapshots without truncation`：2001 行合成输入断言抛错文案含 `共 2001 条` 与 `最多 2000 条`；单条 128001 字符断言文案含 `单条 128000 字符`；全 tool 输入断言文案为 `没有可分享的内容`。
- **FR-4 PAT 管道与门户地址**：WHEN 主进程装配分享请求，THEN baseUrl 取 `enterprise.base_url`（去尾斜杠），Authorization 为 `Bearer <enterprise.token>`，渲染层任何回执/IPC 结果都不含 PAT；WHEN 未配企业账号，THEN IPC 回 401 形失败（`未登录企业账号，无法发起分享`）而不发请求。
  - AC-4.1：`desktop/tests/desktop-share-client.test.ts::createDesktopShare posts snapshot to portal shares endpoint`，假 fetch 捕获断言 url 为 `https://p.example.com/api/desktop/shares`、method POST、Authorization 头逐字、请求体键集恰为 `granteeId/allowDownload/title/desktopSourceSessionId/messages`（含渲染层多传显示名时断言其不在请求体）；回执 `data` 四形体（200 信封）解出 `shareId/expiresAt` 逐字。
  - AC-4.2：同文件 `::share client maps auth and scope errors without leaking token`：401 顶层形、403 scope 形、400 上限形、404 形四组假响应，断言 status 保真、error 文案分别为第 4 节句、且 error 不含 `synthetic-pat-value` 与行内容哨兵。
- **FR-5 创建回执与登记**：WHEN 门户回 200 摘要，THEN 选择器呈「已分享给 {显示名}」+ 分享号尾段 + 到期日期（回执态）；WHEN 创建成功，THEN 主进程注册表新增一条（shareId、源会话、受授人 id 与显示名、标题、登记时间、服务端到期原样落盘）。
  - AC-5.1：`desktop/tests/desktop-share-registry.test.ts::record and list round-trips a share for its session`：临时 home 下 record 两条（异会话各一）后 `listDesktopSharesForSession` 只回本会话一条且字段逐字；再 record 同 shareId 覆盖更新后列表仍一条（去重）。
  - AC-5.2：同文件 `::removeDesktopShare drops the entry and reports absence`：删已存回 true 且列表空、再删回 false；写入损坏 JSON 后读回空表不抛。
- **FR-6 撤销平价**：WHEN 所有者在 manage 列表对一条登记分享点撤销，THEN 主进程发 `DELETE /api/desktop/shares/<shareId>`，成功或 404 时摘注册表该条并在列表即时消失；WHEN 撤销失败（网络/5xx），THEN 条目保留、选择器就地显错。
  - AC-6.1：`desktop/tests/desktop-share-client.test.ts::revokeDesktopShare deletes by share id and maps not-found`：假 fetch 断言 DELETE 路径与回执 `downloadedCopiesReclaimable=false`；404 假响应断言 status 404 且由 IPC 层摘条（摘条断言在 registry 用例以 `revokeSharesForLocalSessions` 覆盖，见 AC-7.1）。
- **FR-7 删会话联动（尽力）**：WHEN 本地删会话成功且该会话有登记分享，THEN 非阻塞尽力逐条撤销：成功/404 摘条，网络类失败保留条目；WHEN 删除本身失败，THEN 不触发任何撤销。
  - AC-7.1：`desktop/tests/desktop-share-client.test.ts::revokeSharesForLocalSessions revokes registered shares best-effort`：临时 home 预置两会话登记条目，假 fetch 一条回 200、一条抛网络错，断言返回 `{revoked:[id1], failed:[id2]}`、注册表只剩失败条目、且未登记会话 id 不产生请求。
- **FR-8 选择器目录搜索**：WHEN 选择器打开或搜索词变化（300ms 防抖），THEN 经既有 `collabDirectorySearch` IPC 取目录（空词为服务端本部门直属默认、结果 ≤20），选中行以 `id` 为受授人、显示名进确认态与登记；WHEN 搜索失败，THEN 就地显错且不发创建请求。
  - AC-8.1：`desktop/tests/collab-room-client.test.ts` 既有 `searchDirectoryUsers` 用例回归全绿（第 7 节命令覆盖，不新测同形）；选择器组件本身无单测面（薄 UI），其 IPC 入参/回执接线由 AC-4.1 与静态断言（组件内恰含 `collabDirectorySearch` 调用一处）钉死。
- **NFR-1 零后端与最小面**：本切片零改门户/Studio/企业包；新代码不新增读/list 端点调用，不把 PAT 或注册表路径带进渲染层。
  - AC-NFR1.1：03-desktop 根 `rg -n "api/chat/shares" desktop/src desktop/electron` 退出码 1（既有 check.py 静态禁令回归）；`rg -n "Authorization" desktop/src/components/DesktopSharePicker.tsx desktop/src/utils/desktop-share-snapshot.ts` 退出码 1。
- **NFR-2 离线可验**：全部新增测试假传输或临时目录，不连网、不启 Electron、不读真 `~/.agenticx`、不依赖门户进程在跑。
  - AC-NFR2.1：`git status --short` 改动集等于第 9 节清单；新增测试文件内无 `process.env.HOME` 覆写真目录的写操作（registry 用注入 home 参数）。

## 7. 测试命令

运行前准备：在 `03-desktop` 仓库根目录执行。桌面依赖当前未装（起草时 `desktop/node_modules` 为空壳），首次须在 `desktop/` 下执行 `npm install`（用现有 lockfile，不改依赖清单）。不需要网络做测试本身（npm install 除外）、不需要门户进程、真实 PAT 或 Electron。

```bash
npm --prefix desktop exec -- vitest run tests/desktop-share-client.test.ts tests/desktop-share-registry.test.ts src/utils/desktop-share-snapshot.test.ts tests/collab-room-client.test.ts
npm --prefix desktop exec -- tsc -p electron/tsconfig.json --noEmit
npm --prefix desktop exec -- tsc --noEmit -p tsconfig.json
python3 -m pytest tests/test_ed068_desktop_sharing_boundary.py -q --no-cov -p no:cacheprovider --import-mode=importlib
```

第一条期望退出码 0、输出无 `failed` 无 `skipped`；第二、三条期望退出码 0；第四条期望退出码 0（既有本地边界逻辑回归——本切片不改 Studio 路由 expectations，processors 断言应保持原样全绿）。收集数以实现时新测试文件实际用例数为准，判定只认退出码与无失败/跳过。

### 7.1 完成判定

- 判定命令：`npm --prefix desktop exec -- vitest run tests/desktop-share-client.test.ts tests/desktop-share-registry.test.ts src/utils/desktop-share-snapshot.test.ts tests/collab-room-client.test.ts`
- 说明：在 `03-desktop` 仓库根目录执行（先按第 7 节完成 `npm install`）。退出码 0 且无失败无跳过，表示第 6 节 FR-1 至 FR-8 的离线断言成立，C-01 `reason` 第一段记 `offline_pin=passed`、第二段记 `desktop_thin_call=implemented`；同份 `reason` 第三段必须仍是 `sheet=yellow`，`status` 仍是 `blocked`。退出码 0 不表示 seq 68 可划线：真实受授人可见性与撤销留痕待 seam 第 5.5 节产品路径三步（见第 4 节）。断言不符记 `offline_pin=failed` 且 `status=failed`，按第 5 节停工回报，不放宽断言、不改后端契约凑绿。验收人运行的就是这一条命令。

## 8. 回滚方式

删除新增五文件（采集器、客户端、注册表、选择器、三份新测试）并还原 `main.ts`/`preload.ts`/`global.d.ts`/`ChatPane.tsx`/两份 locale 的新增行即回到实施前：门户 seam 端点与已建分享不受影响（仍可经门户 cookie 链撤销），本地注册表文件 `desktop-shares.json` 留置无害（新版不再读它；如需清理手动删该文件即可）。无开关可关、无迁移、无数据结构变更。已通过本切片发出的分享在回滚后继续有效至撤销/到期，与 seam 回滚口径一致。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 03-desktop，路径相对该仓库根：

```text
desktop/src/utils/desktop-share-snapshot.ts
desktop/src/utils/desktop-share-snapshot.test.ts
desktop/src/components/DesktopSharePicker.tsx
desktop/src/components/ChatPane.tsx
desktop/src/global.d.ts
desktop/electron/desktop-share-client.ts
desktop/electron/desktop-share-registry.ts
desktop/electron/main.ts
desktop/electron/preload.ts
desktop/locales/zh/chat.json
desktop/locales/en/chat.json
desktop/tests/desktop-share-client.test.ts
desktop/tests/desktop-share-registry.test.ts
```

- `main.ts` 只允许在 collab-directory-search 处理器后新增三条 IPC、`delete-session`/`delete-sessions-batch` 成功分支后各加一行钩子调用、删除处理器附近新增 `revokeSharesAfterLocalDelete` helper、collab 导入附近加两行 import；其余内容不得碰。
- `ChatPane.tsx` 只允许在分享菜单内追加两项、新增 `openDesktopShare` 回调与选择器渲染、`shareMenuOpen` 状态旁新增选择器状态、514–515 行导入旁加采集器/选择器导入；`shareSelectedAsText`/`exportSelectedMessagesToPdf`/`forwardSelectedMessages` 与既有三项菜单行为逐字不动。
- 不得碰的文件或函数：`enterprise/**` 全部（seam 契约冻结）、`agenticx/**` 全部 Studio 与后端代码、`desktop/electron/collab-room-client.ts` 逻辑（只许 import 其 deps 类型与 `normalizePortalBase`）、`desktop/electron/ma-session-client.ts`（尤其禁止改走 `resolveMaEndpoint`）、`desktop/src/utils/export-pdf-html.ts` 与 `markdown-copy-format.ts` 逻辑（只许 import）、`desktop/src/utils/session-message-map.ts`、`pyproject.toml`、`.rdflow` 台账、`desktop/package.json` 依赖清单；不得新增任何后端端点、迁移或 Studio 路由，不得把 PAT 暴露给渲染层，不得绕过 `proxyAwareFetch` 直连门户（Electron 主进程 fetch 陷阱与 collab 同口径）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录（ED-068 桌面瘦调用，起草方 2026-12-16 待协调方确认）

- D-snapshot 推荐默认：多选范围经既有回合展开管线圈定，与复制文本/PDF 同口径；整会话一键分享不在本切片。
- D-delete 推荐默认：纳入本切片的尽力撤销（删成功后非阻塞、失败保留条目），修正 seam 中“留跟进切片决定”的悬置——决定为「做，但尽力而为」。
- D-download 推荐默认：`allowDownload` 固定 false。
- D-mask 推荐默认：user 正文逐字、不走剪贴板掩码。
- D-menu 推荐默认：未登录时菜单项照常显示、失败在步内明示。
- 起草时已核：后端契约字段为 `created_at` 蛇形（与任务简报口径差异以落地代码为准）；`desktop/node_modules` 未安装，实施前须先装依赖。

## 协调方定版（ED-068 薄调用，2026-12-16）

- D-snapshot 整会话快照（不做多选子集）。D-delete 删会话尽力撤销（fire-and-forget，失败保留条目）。D-download 固定不可下载。D-mask user 正文逐字。D-menu 常显、步内失败。
- PAT 管道必须走 resolveCollabRoomDeps（enterprise.base_url），禁止 resolveMaEndpoint。
- 脚手架常量已按仓内敏感扫描口径改中性命名，断言语义不变。

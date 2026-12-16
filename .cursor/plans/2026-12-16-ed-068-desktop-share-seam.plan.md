# ED-068 桌面端发起跨用户分享接缝（门户后端）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，源码树 `04-portal` 分支 `feat/ed-portal`，两边提交都是 `9d67c7512`，2026-12-16。起草前已在 04-portal 执行 `git merge --ff-only integration/enterprise-delivery` 快进成功（`e9f505f28..9d67c7512`），工作区干净。桌面树 `03-desktop` 分支 `feat/ed-desktop` 提交 `24d34c90b`，本轮只读核查、未编辑未合并。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本计划保持 pending，不激活、不实施；本轮探针为一次性 vitest 文件，运行后已删除，04-portal 工作树经 `git status` 核验干净，无产品文件改动。

---

## 1. Goal

在门户新增一条 PAT 鉴权的桌面分享创建端点：桌面把本地会话的冻结快照正文（仅 user/assistant 文本）连同受授人送到 `POST /api/desktop/shares`，门户以 PAT 所属用户为所有者，先把快照物化为一份门户普通会话，再走既有 ED-021 冻结分享服务生成授权；配套 `DELETE /api/desktop/shares/[shareId]` 供桌面撤销。cookie 分享链、分享存储与权限语义零改动。本切片只落地后端接缝与其离线测试；桌面调用点在 `03-desktop` 另立跟进切片（见第 3 节），清单原文「会话历史、收藏、分享在桌面端可用」不因本切片划掉。

## 2. 根因与证据

对应主规划 G-03（换端查看待实证）下 ED-068 的最后缝口。原桌面切片 `2026-12-16-ed-068-desktop-sharing.plan.md` 已钉死桌面历史/收藏/本地面（03-desktop 提交 `24d34c90b` 树内 `tests/ed068_desktop_history_favorite_share.check.py` 在册），门户 ED-021 冻结分享与余项（钉子内容、删除即失效、180 天审计清理）已集成。本条补两边之间唯一缺口：桌面无法发起跨用户分享。本地转发/复制/图片/PDF 按原切片口径不算分享。

起草时在 04-portal 以现有测试模式跑了一次性探针（3 例全过，文件已删），关键输出逐字抄在下表探针行。

```mermaid
flowchart LR
  desk["桌面本地会话<br/>Studio chat_history"] --> map["快照映射<br/>仅 user/assistant 文本"]
  map -->|"Bearer agx-pat-*"| ep["POST /api/desktop/shares<br/>resolveDesktopIdentity"]
  ep --> mat["物化门户普通会话<br/>createChatSession + appendChatMessages"]
  mat --> svc["既有 createShare(ordinary)<br/>冻结 + 90 天到期"]
  svc --> view["门户受授人只读视图<br/>ED-021 既有面"]
  ep -->|"DELETE"| rev["既有 revokeShare"]
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 门户分享创建/读取/撤销三条路由只认 cookie：`POST` 先 `getSessionFromCookies()`，为空直接 401，从不读 `Authorization` 头；`loadSharingService` 在鉴权后懒加载 | `enterprise/apps/web-portal/src/app/api/chat/sessions/[sessionId]/shares/route.ts` 函数 `POST`、`loadSharingService`；`shares/route.ts` 函数 `GET`；`shares/[shareId]/route.ts` 函数 `GET`、`DELETE` | shares POST 111–112；shares GET 108；shareId GET 111、DELETE 129 |
| cookie 会话解析只读 `agenticx_access_token`/`agenticx_refresh_token` 两枚 cookie 并验 JWT，桌面端没有这套 cookie，令牌形态与 cookie 互不相通 | `enterprise/apps/web-portal/src/lib/session.ts` 函数 `getSessionFromCookies`、`getSessionAuthFromCookies` | 127–168 |
| **探针 P1**：以既有路由测试模式（mock `lib/session` 返回 null）向创建路由发带 `Authorization: Bearer agx-pat-probe-token` 的 POST，结果 `PROBE-P1 status=401`。桌面 PAT 打现行分享路由必 401，这就是缝口的实证形态 | 探针文件（已删）用例 P1；现行同款模式见 `sharing.test.ts` 的 `share entry points require auth and real grant` 路由段 | sharing.test.ts 818–833 |
| 桌面 PAT 在门户已有现成身份解析：`resolveDesktopIdentity` 只接受 `Bearer agx-pat-*`，经 iam-core `verifyPat` 验哈希与状态、再 `getAdminUser` 查用户（disabled 返回 null）、回填 `touchPatLastUsed`，返回租户绑定身份（含 scopes，只取自验签结果不取客户端头） | `enterprise/apps/web-portal/src/lib/desktop-auth.ts` 函数 `resolveDesktopIdentity`、常量 `DESKTOP_MANAGED_PAT_SCOPES` | 4、26–56 |
| **探针 P2**：fake `verifyPat`（scopes=`workspace:chat,desktop:managed`）加 fake `getAdminUser` 下，无头与非 PAT 头均 null，PAT 头解析出 `PROBE-P2 identity={"userId":"u-owner","tenantId":"t-1","deptId":"d-1",...,"tokenId":7,"scopes":["workspace:chat","desktop:managed"]}`，用户改 disabled 后回 null（`PROBE-P2 disabled->null ok`） | 探针文件（已删）用例 P2 | 见左列函数 |
| 桌面设备 PAT 由既有设备流签发且自带两枚 scope：`DESKTOP_MANAGED_PAT_SCOPES=["workspace:chat","desktop:managed"]`；iam-core 允许的 PAT scope 全集是这两枚加 core-api 的 `PAT_SCOPES`（`ma:*` 系列），签发时按行为人权限封顶校验 | `desktop-auth.ts` 第 4 行；`enterprise/apps/web-portal/src/app/api/desktop/auth/token/route.ts`；`enterprise/packages/iam-core/src/pat-service.ts` 常量 `ALLOWED_PAT_SCOPES`、函数 `createPat`/`verifyPat`/`generatePatPlaintext`；`enterprise/packages/core-api/src/managed-agents.ts` 常量 `PAT_SCOPES` | pat-service 95、99、128、237；managed-agents 44–63 |
| scope 门控有现成先例：桌面 action-audit 路由对身份再查 `identity.scopes.includes("desktop:managed")`，不满足即拒；其余多数桌面路由只查身份非空 | `enterprise/apps/web-portal/src/app/api/desktop/action-audit/route.ts` | 66 |
| 受授人目录对桌面已可用：`GET /api/desktop/directory/users?q=` 同样走 `resolveDesktopIdentity`，按租户列用户（无 q 时限本部门直属、limit 上限 20、过滤 disabled），桌面 electron 已有 `searchDirectoryUsers` 调用方 | `enterprise/apps/web-portal/src/app/api/desktop/directory/users/route.ts` 函数 `GET`；`03-desktop/desktop/electron/collab-room-client.ts` 函数 `searchDirectoryUsers`、`CollabRoomClientDeps` | users route 11–49；collab-room-client 1–5、487–503 |
| 网关侧 PAT 校验是另一条链（Go `PATVerifier` 查 `api_tokens`，服务于网关与 `/ma/v1` 面），web-portal 进程内的桌面路由不经网关，统一走上行 `resolveDesktopIdentity`。本接缝落在 web-portal，不新增网关面 | `enterprise/apps/gateway/internal/auth/pat.go` 类型 `PATVerifier`；`enterprise/docs/gateway/api-tokens.md` | pat.go 31–44 |
| ED-021 服务层只认两类来源：`sourceKind` 为 `ordinary`（读门户库全量消息再冻结）或 `hosted`（托管事件水位拉齐）；创建时双读复核摘要、产物钉子枚举为空才允许仅对话分享、自授与异租户受授人由 `validateGrantee` 拒绝 | `enterprise/apps/web-portal/src/lib/chat-history/types.ts` 类型 `ShareSourceKind`、`ShareRecord`、`ShareStorePort`；`sharing.ts` 函数 `createSessionSharingService`、`freezeOrdinary` | types 13、42–102；sharing 169、369–530 |
| **探针 P3**：把桌面行映射成 ChatMessage 形状（user 文本、assistant 含 `<think>…</think>` 可见正文、tool 行、system 行）喂 `freezeOrdinary`，结果 `PROBE-P3 kinds=user,assistant toolSource=missing texts=ED068-PROBE question\|ED068-PROBE visible answer`。即既有投影自动剔推理、丢 tool/system 行、工具摘要如实标 missing，桌面快照接入普通来源不需要新投影逻辑 | 探针文件（已删）用例 P3；`sharing.ts` 函数 `freezeOrdinary`、`projectVisibleAssistantText` | sharing 140–188 |
| 分享表结构不容新来源种类零成本接入：`source_kind` 有 CHECK 只许 `ordinary/hosted`，`source_session_id` 为 `varchar(26)`（ULID 长度）；桌面本地会话标识是 Studio 命名空间的 uuid（既有桌面测试以 `uuid4()` 建会话），长度 36 且不在门户会话命名空间 | `enterprise/packages/db-schema/drizzle/0083_chat_session_shares.sql`；`03-desktop/tests/ed068_desktop_history_favorite_share.check.py` 的 `_world` 建会话段 | 0083：8、12；桌面测试约 178 |
| 门户普通会话写入面可复用且自带上限：`createChatSession(ctx,{title})` 建 ULID 会话，`appendChatMessages` 分批写入；入站清洗 `sanitizeInboundMessages` 强制 ULID 消息 id、role 白名单、单条内容 ≤128000 字符、单批 ≤100 条，并丢弃 reasoning/tool_calls 等非持久字段（与普通来源工具行无源的既有口径一致） | `enterprise/apps/web-portal/src/lib/chat-history.ts` 函数 `createChatSession`、`appendChatMessages`；`src/lib/chat-message-sanitize.ts` 常量与函数 `sanitizeInboundMessages` | chat-history.ts 64–84；sanitize 13–14、285–344 |
| 桌面侧素材形状：Studio `chat_history` 行 content 可为字符串也可为 `{type:"text",text}` 块列表，标题等读取面用 `_text_from_chat_history_item` 摊平文本块；本地会话消息经既有 `GET /api/session/messages` 读出，桌面分享菜单现只有复制/图片/PDF 三件本地行为 | `03-desktop/agenticx/studio/session_manager.py` 函数 `_text_from_chat_history_item`、`_normalize_messages`；`03-desktop/desktop/src/components/ChatPane.tsx` 回调 `shareSelectedAsText`、`exportSelectedMessagesToPdf` | session_manager 1996–2008、3421–3445；ChatPane 7159、7207 |
| 删除即失效仅覆盖普通来源且 keyed 于门户会话：`softDeleteChatSessions` 同事务撤销 `source_kind='ordinary'` 且 `source_session_id` 命中的未撤销分享；托管来源不在联动内（既存缺口，余项计划已记）。物化出的门户会话被所有者删除时，本接缝的分享自动失效；桌面本地删会话无通道通知门户，不在联动内 | `enterprise/apps/web-portal/src/lib/chat-history/sql-store.ts` 方法 `softDeleteChatSessions`、`purgeExpiredShares`、`createShare` | sql-store 917–971、986、1104–1136 |
| 有效期与清理已参数化且自动继承：默认 90 天（`AGX_SHARE_RETENTION_DAYS`）、到期后审计留存默认 180 天（`AGX_SHARE_AUDIT_RETENTION_DAYS`）惰性清理（先删审计再删分享行），四处 cookie 路由装配逐字同款传参 | `sharing.ts` 常量 `DEFAULT_SHARE_RETENTION_DAYS`、`DEFAULT_SHARE_AUDIT_RETENTION_DAYS`、函数 `normalizeRetentionDays`、`normalizeAuditRetentionDays` | sharing 86、104 |

结论：PAT 身份解析、受授人目录、普通会话写入、冻结服务、撤销、到期与清理全部就绪，缺的只是「PAT 鉴权 + 快照物化 + 复用 ordinary 创建」这一段端点胶水，不需要新鉴权基础设施、新来源种类或迁移。本条只在 04-portal 新增该端点与测试，生产代码中的既有分享链保持不动。

## 3. In scope / Out of scope

### In scope

- 新增快照映射模块 `enterprise/apps/web-portal/src/lib/desktop-share-payload.ts`：把桌面 `{role, content, created_at?}` 行严格校验并映射为待写 ChatMessage（服务端生成 ULID、注入租户/用户/会话、单条与总条数上限，见第 5.1 节）。
- 新增 `POST /api/desktop/shares`：PAT 身份加 scope 门 → 受授人同租户校验（先于物化）→ 物化门户普通会话（标题带桌面来源标记）→ 分批清洗写入 → 既有 `createShare(ordinary)` → 与 cookie 路由同形摘要响应；创建失败回滚物化会话（见第 5.2 节）。
- 新增 `DELETE /api/desktop/shares/[shareId]`：PAT 所有者撤销，复用既有 `revokeShare` 与错误映射（见第 5.3 节）。
- 新增离线测试 `shares/__tests__/route.test.ts` 覆盖鉴权门、映射/上限、物化编排、回滚、撤销与静态同款断言（见第 6 节）；保留期/清理/删除联动的既有行为由 `sharing.test.ts` 既有用例回归，不新增第二套夹具。

### Out of scope

- 桌面调用点（03-desktop 跟进切片，不在本计划文件清单内）：electron 客户端函数、IPC、ChatPane 分享菜单项、受授人选择器、快照采集器、本地删会话时调撤销端点。跟进切片锚点已写进第 5.4 节，落地前桌面仍不能发起分享（`desktop_thin_call=blocked`）。
- 新 `sourceKind`、新表、新迁移：物化路线复用 `ordinary` 与现行三表，`0083/0057` 结构零改动；若后续要免物化直存快照，须另行批准迁移并先改本计划第 4 节。
- PAT→cookie 交换端点、给 cookie 路由加读 `Authorization` 头、放宽任何既有路由鉴权：PAT 只在新增的两条桌面路由生效，门户 cookie 链行为逐字不变。
- 桌面快照携带产物、附件、工具行或推理：恒仅对话分享（`containsArtifacts=false`、`toolSummarySource=missing` 如实标注）；个人本地文件不进门户（ED-082 边界维持）。
- 受授人再分享、匿名/公开链接、跨租户授权、受授人写操作：维持 ED-021 全部口径。
- 四处 `loadSharingService` 副本的抽取合并：新路由按既存形态各带一份同款装配（第 5.2/5.3 节），不顺手重构。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动启动 Electron/服务、不以替身冒充实测。本计划不激活、不提交、不写 C-01 `result.json` 本身。

开放决策（激活前裁定，未裁定按推荐默认实施并在结果分段记账）：

| 门 | 事项 | 推荐默认 | 不裁定的代价 |
| --- | --- | --- | --- |
| D-scope | 端点要求的 PAT scope | `desktop:managed`（action-audit 先例；设备 PAT 签发即带此 scope） | 若改认 `workspace:chat`，脚本类 PAT 也可发起分享，面变大 |
| D-cap | 快照总条数上限 | 2000 条（单条上限继承 128000 字符硬拒） | 无总上限时超大快照可打满写入分批与请求体 |
| D-title | 物化会话标题标记 | `桌面分享源 · <title 或桌面会话名>`，截断 200 | 无标记则所有者在门户历史里分不清物化会话与正常会话 |
| D-delete | 桌面本地删会话是否自动撤销 | 本切片只提供 DELETE 端点；本地删除联动留给 03 跟进切片决定是否调用 | 不调用时本地删后分享存活至撤销/到期，须在跟进切片明示 |

## 4. 契约引用

实现 ED-021 已确认口径（`2026-12-15-ed-021-session-artifact-sharing.plan.md` 第 4 节与余项计划决策记录）：仅分享时冻结可见对话、默认仅预览所有者可开下载、撤销阻断后续访问不回收已下载副本、同租户指定受授人、90 天默认保留可调、仅受邀。本条不新增同义名，既有字符串逐字沿用：响应信封 `{code:"00000",message:"ok",data:{...}}`，错误码 `40101/40301/40001/40401/40901` 经既有 `shareErrorResponse` 同款映射，摘要字段 `shareId/granteeId/allowDownload/expiresAt/artifactCount/containsArtifacts/toolSummarySource` 与 cookie 创建路由一致。

端点契约（新增，仅此两处）：

- `POST /api/desktop/shares`，请求体：`{granteeId: string（必填）, allowDownload?: boolean（默认 false）, title?: string（≤200 字符，空白视为缺省）, desktopSourceSessionId?: string（≤128 字符，桌面本地标识，仅回显与标题缺省名来源）, messages: [{role: "user"|"assistant", content: string, created_at?: ISO 字符串}]（1..2000 条）}`。响应 `data` 为上述摘要字段加 `sourceSessionId`（物化后的门户会话 ULID）与 `desktopSourceSessionId`（回显，缺省 `null`）。
- `DELETE /api/desktop/shares/[shareId]`，无请求体；成功回执与 cookie 撤销同形（含 `downloadedCopiesReclaimable:false`）；非所有者或不存在统一 404（沿既有口径，不泄漏存在性）。
- 鉴权错误：无/无效 PAT 或用户 disabled → 401；PAT 无 `desktop:managed` → 403。两条桌面路由的错误体沿 `desktop-collab-room-http` 既有助手（与 `directory/users` 同款），状态码以本节为准。
- 上限即拒绝不截断：单条 content 超 128000 字符、总条数超上限、role 非白名单、user 空文本、created_at 不可解析，整次 400 且不创建任何会话行（校验先于物化）。

C-01 本条填法（`id=ED-068`，`plan=2026-12-16-ed-068-desktop-share-seam`，`command` 为第 7.1 节命令原文）：`status` 表示清单项整体，本切片后仍为 `blocked`；`reason` 固定三段顺序不变：`offline_pin=passed|failed|blocked`、`desktop_thin_call=blocked`、`sheet=yellow`。后两段在本条永远是这两个值；离线判定通过只许把第一段记 `offline_pin=passed`，不得把 `status` 记 `passed` 或把 `sheet` 记已划掉。理由：清单句要求桌面端可用，本切片后桌面仍无调用点，受授人可见性实测须待 03 跟进切片接通后走正常产品路径留痕。

**清单行划线判定（sheet seq 68）：** 本后端切片单独不得划线。03 跟进切片落地（桌面可发起、受授人经门户视图可见、撤销可达）并留痕后整行可划线，注记沿用「生产迁移应用待发版窗口」既有口径；历史、收藏两分项已由原 ED-068 切片钉死，不再重复取证。

## 5. 改动清单

### 5.1 新增快照映射模块 `enterprise/apps/web-portal/src/lib/desktop-share-payload.ts`

- 位置：新文件，与 `desktop-auth.ts` 同层。导出上限常量、入参类型与映射函数各一；`ulid` 包为既有依赖（`sharing.ts` 已在用）。
- 改之前：门户无桌面快照入参形态；`sanitizeInboundMessages` 只接受客户端自带 ULID 的完整 ChatMessage 行，桌面行直接喂入必被拒。
- 改之后（照此写）：

```ts
import { ulid } from "ulid";
import { MAX_MESSAGE_CONTENT_CHARS } from "./chat-message-sanitize";

export const DESKTOP_SHARE_MAX_MESSAGES = 2000;

export type DesktopSnapshotMessage = {
  role: "user" | "assistant";
  content: string;
  created_at?: string;
};

/**
 * 桌面快照行 -> 待写 ChatMessage 行（服务端生成 ULID 与归属列）。
 * 严格拒绝不截断；role 只许 user/assistant（tool/system 由桌面采集器先行丢弃，
 * 混入即整次 400）；created_at 缺省或不可解析时由调用方注入的 now 打戳。
 */
export function mapDesktopSnapshotMessages(
  ctx: { tenantId: string; userId: string },
  portalSessionId: string,
  raw: unknown,
  deps: { createId?: () => string; now?: () => Date },
): DesktopSnapshotMessage[] /* 映射后的行以 ChatMessage 形状返回，实现时按 core-api 类型标注 */ {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("messages required");
  if (raw.length > DESKTOP_SHARE_MAX_MESSAGES) throw new Error("messages too large");
  const createId = deps.createId ?? (() => ulid());
  const now = deps.now ?? (() => new Date());
  return raw.map((item) => {
    if (!item || typeof item !== "object") throw new Error("invalid message entry");
    const row = item as Record<string, unknown>;
    const role = row.role;
    if (role !== "user" && role !== "assistant") throw new Error(`invalid role: ${String(role)}`);
    const content = typeof row.content === "string" ? row.content : "";
    if (typeof row.content !== "string" || content.length > MAX_MESSAGE_CONTENT_CHARS) {
      throw new Error("message content too large");
    }
    if (role === "user" && !content.trim()) throw new Error("message content required");
    const createdRaw = typeof row.created_at === "string" ? row.created_at : "";
    const createdAt = createdRaw && !Number.isNaN(Date.parse(createdRaw)) ? createdRaw : now().toISOString();
    return {
      id: createId(),
      session_id: portalSessionId,
      tenant_id: ctx.tenantId,
      user_id: ctx.userId,
      role,
      content,
      created_at: createdAt,
    };
  });
}
```

为什么这样改：上限常量从清洗模块导入而非复制字面量，避免两处口径漂移；映射只做归属注入与形状收口，真正的入站纪律（ULID 形式、单批条数、字符上限）仍由 `sanitizeInboundMessages` 在写入前复核（第 5.2 节），双层校验不放宽任何一层。

### 5.2 新增创建路由 `enterprise/apps/web-portal/src/app/api/desktop/shares/route.ts`

- 位置：新文件。装配段 `loadSharingService` 与 cookie 路由逐字同款复制（既存四副本形态，五处一致），唯一差异：托管闭包里所有者比对用 `identity.userId`。`shareErrorResponse` 同款复制。文件头注释写明本端点只覆盖快照物化路线、产物恒空集。
- 改之前：桌面 PAT 无路可达分享服务（探针 P1 为 401）。
- 改之后，`POST` 处理函数照此写：

```ts
export async function POST(request: Request) {
  const identity = await resolveDesktopIdentity(request);
  if (!identity) return desktopRoomUnauthorized();
  if (!identity.scopes.includes("desktop:managed")) {
    return NextResponse.json({ error: { code: "40301", message: "desktop PAT scope required" } }, { status: 403 });
  }
  const ctx = { tenantId: identity.tenantId, userId: identity.userId };
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return chatHistoryBadRequest("invalid json body");
  }
  // 1) 先校验便宜且可拒的入参（受授人同租户、映射与上限），任一失败不触碰存储建行
  const granteeId = typeof body.granteeId === "string" ? body.granteeId.trim() : "";
  if (!granteeId) return chatHistoryBadRequest("granteeId required");
  if (granteeId === identity.userId) return chatHistoryBadRequest("self grant not allowed");
  if (body.allowDownload !== undefined && typeof body.allowDownload !== "boolean") {
    return chatHistoryBadRequest("allowDownload must be boolean");
  }
  const { getAdminUser } = await import("@agenticx/iam-core");
  if ((await getAdminUser(identity.tenantId, granteeId)) === null) {
    return chatHistoryBadRequest("grantee not in tenant");
  }
  const desktopSourceSessionId =
    typeof body.desktopSourceSessionId === "string" && body.desktopSourceSessionId.trim()
      ? body.desktopSourceSessionId.trim().slice(0, 128)
      : null;
  const titleRaw = typeof body.title === "string" ? body.title.trim() : "";
  const portalTitle = `桌面分享源 · ${(titleRaw || desktopSourceSessionId || "未命名会话")}`.slice(0, 200);

  // 2) 物化：建门户普通会话 -> 映射行 -> 按 100 分批清洗写入
  const created = await createChatSession(ctx, { title: portalTitle });
  try {
    const mapped = mapDesktopSnapshotMessages(ctx, created.id, body.messages, {});
    for (let i = 0; i < mapped.length; i += MAX_MESSAGES_PER_WRITE) {
      const chunk = sanitizeInboundMessages(created.id, ctx.tenantId, ctx.userId, mapped.slice(i, i + MAX_MESSAGES_PER_WRITE));
      await appendChatMessages(ctx, created.id, chunk);
    }
    // 3) 复用既有冻结创建（ordinary 全量读、文档双摘要复核、pin 枚举恒空集）
    const service = await loadSharingService(identity);
    const record = await service.createShare(ctx, {
      sourceKind: "ordinary",
      sourceSessionId: created.id,
      granteeId,
      allowDownload: body.allowDownload ?? false,
    });
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: {
        shareId: record.id,
        granteeId: record.granteeId,
        allowDownload: record.allowDownload,
        expiresAt: record.expiresAt,
        artifactCount: record.artifactPins.length,
        containsArtifacts: record.artifactPins.length > 0,
        toolSummarySource: record.toolSummarySource,
        sourceSessionId: record.sourceSessionId,
        desktopSourceSessionId,
      },
    });
  } catch (error) {
    // 物化已落库而创建失败：同口径软删物化会话避免幽灵行，再按既有映射出错误
    await softDeleteChatSession(ctx, created.id).catch(() => undefined);
    return shareErrorResponse(error);
  }
}
```

实现注记（与伪代码同为规范）：映射异常（第 5.1 节抛出的 `Error`）发生在物化之后、写入之前，按上文 catch 走回滚并经 `shareErrorResponse` 落默认服务端错误——实施时将映射步骤上移到建会话之前并把其错误直接映射为 400（消息文案透传），使「校验失败零建行」字面成立，两条都不得改成截断放行；`createChatSession`/`appendChatMessages`/`softDeleteChatSession` 经 `lib/chat-history` 既有导出取用，`softDeleteChatSession` 若未导出只在 `lib/chat-history.ts` 增一行同款转发。为什么这样改：普通来源的冻结、摘要复核、90 天到期、删除联动全部 keyed 于门户会话行，物化后逐字复用，等于零新增分享语义；新来源种类则要迁移加服务分支，代价与本切片不称。

### 5.3 新增撤销路由 `enterprise/apps/web-portal/src/app/api/desktop/shares/[shareId]/route.ts`

- 位置：新文件，装配与错误映射同 5.2 复制。只导出 `DELETE`。
- 改之后：`resolveDesktopIdentity` 为空回 401、无 `desktop:managed` 回 403（同 5.2 文案）、`shareId` 空回 400；随后 `service.revokeShare({tenantId,userId}, shareId)`，成功回执 `{...revoked, downloadedCopiesReclaimable:false}`，`ShareNotFoundError` 等经同款映射（非所有者 404）。不新增读/list 桌面端点：受授人列表与直达读维持门户 cookie 链（桌面跟进切片如需桌面内看收到的分享另行立项）。

### 5.4 桌面调用点（Out of scope，跟进切片锚点，不在本计划动工）

03-desktop 跟进切片应落：electron 客户端在 `collab-room-client.ts` 同形新增分享函数（deps 已有 `{baseUrl, token}`）、`main.ts` 以 `enterprise.token/base_url` 装配并开 IPC、`ChatPane.tsx` 分享菜单加「分享给企业成员」项（现菜单三项在约 15948/15970 行，用户回调 `shareSelectedAsText` 7207 行）、受授人选择器复用 `searchDirectoryUsers`（同文件 487 行）、快照采集按 `_text_from_chat_history_item` 口径摊平文本块并先丢 tool/system 行。跟进切片须自带跨树 ff 同步与两树验证，不得借本计划名义改 03 文件。

### 5.5 验证步骤（激活实施后执行，均为正常产品操作口径）

1. 桌面设备 PAT 所有者经新端点对同租户受授人建分享（`allowDownload` 缺省）：回执 `containsArtifacts=false`、`toolSummarySource=missing`、`expiresAt` 约 90 天后；门户所有者历史出现标题带「桌面分享源 ·」的物化会话。
2. 受授人经门户既有「与我分享」视图打开：仅见快照 user/assistant 可见正文，无输入框；所有者在桌面改本地会话后受授人内容不变（快照已冻结于门户库）。
3. 所有者经 `DELETE /api/desktop/shares/[shareId]` 撤销后受授人四路（列表/直达/预览/下载）皆拒；或所有者在门户删除物化会话，分享同拒并多一条 `revoked` 审计（既有联动，不新测）。
4. 无 PAT、无 scope、异租户受授人、自授、超限快照五种正常拒绝各见对应状态码（401/403/400），且拒绝时门户无新增会话行（所有者历史计数不变）。

## 6. FR / NFR / AC

- **FR-1 PAT 鉴权与 scope 门**：WHEN 请求无 `Authorization`、非 `agx-pat-`、PAT 无效/用户 disabled，THEN 两条新路由回 401 且不触碰存储；WHEN PAT 有效但 scopes 不含 `desktop:managed`，THEN 回 403。
  - AC-1.1：`enterprise/apps/web-portal/src/app/api/desktop/shares/__tests__/route.test.ts::unauthenticated and invalid PAT requests are rejected`，`vi.mock` `lib/desktop-auth` 的 `resolveDesktopIdentity` 分别回 null 与无 scope 身份，断言 POST/DELETE 状态码 401 与 403，且 mock 的 `createChatSession`/`createSessionSharingService` 零调用。
- **FR-2 先校验后物化**：WHEN `granteeId` 缺失/自授/异租户，或快照映射校验失败，THEN 回 400 且门户零建行（`createChatSession` 未被调用）。
  - AC-2.1：同文件 `::validation failures happen before materialization`，mock `getAdminUser` 回 null 与自授两组入参，断言 400 且 `createChatSession` 零调用；映射失败组以超限 content 断言 `createChatSession` 零调用（落地按第 5.2 节注记将映射置于建会话前）。
- **FR-3 映射与上限**：桌面行映射只许 user/assistant，服务端生成 ULID 与归属列，`created_at` 可解析则透传否则打戳；单条超 128000 字符、总条数超 2000、user 空文本整次拒绝不截断。
  - AC-3.1：同文件 `::snapshot mapping enforces roles and caps`，直接调 `mapDesktopSnapshotMessages`（注入固定 `createId`/`now`）：合法三行断言输出 id/归属/打戳逐字；tool 行、超限 content、2001 条、user 空白四组各断言抛错且文案为第 5.1 节字面句。
  - AC-3.2：同文件 `::materialization chunks writes at one hundred`，250 条合法行断言 `appendChatMessages` 被调 3 次且每批 ≤100、`sanitizeInboundMessages` 入参会话为物化 ULID（经 mock `lib/chat-history` 与 `lib/chat-message-sanitize` 观察；sanitize 真逻辑不在此重测）。
- **FR-4 物化创建复用 ordinary**：WHEN 校验与写入成功，THEN 以 `createShare({sourceKind:"ordinary", sourceSessionId:<物化 ULID>})` 创建，响应摘要字段与 cookie 路由同形且 `artifactCount=0`、`containsArtifacts=false`。
  - AC-4.1：同文件 `::create materializes then delegates to ordinary sharing`，mock `createSessionSharingService` 回固定 record，断言 `createChatSession` 标题以 `桌面分享源 · ` 开头、服务入参逐字、响应 `data` 字段集等于第 4 节清单（含 `desktopSourceSessionId` 回显）。
- **FR-5 创建失败回滚**：WHEN 物化后 `createShare` 抛错，THEN 物化会话被同口径软删并按既有映射回错误码，不留幽灵行。
  - AC-5.1：同文件 `::failed create rolls back materialized session`，mock 服务抛 `FreezeIncompleteError`，断言响应 409 且 `softDeleteChatSession` 以物化 id 被调一次。
- **FR-6 撤销平价**：WHEN 所有者以 PAT 调 DELETE，THEN 复用既有 `revokeShare` 并回 `downloadedCopiesReclaimable=false`；非所有者回 404。
  - AC-6.1：同文件 `::desktop revoke delegates to owner revoke`，mock 服务成功回执与 `ShareNotFoundError` 两组断言 200/404 与回执字段；受授人读、预览、下载四路拒绝由既有 `sharing.test.ts` 用例回归（引用不重测）。
- **FR-7 保留与删除语义继承**：新端点传参 `AGX_SHARE_RETENTION_DAYS`/`AGX_SHARE_AUDIT_RETENTION_DAYS` 与四处 cookie 装配同款；不改服务层与存储层任何常量。
  - AC-7.1：同文件静态断言以 `readFileSync` 读新路由源码含两环境变量名与 `desktop:managed`；`sharing.test.ts` 全文件既有 90 天、180 天清理、删除联动用例保持全绿（第 7 节命令覆盖）。
- **NFR-1 离线与零迁移**：测试全程 mock 模块边界，不连网不建真库；本切片零迁移、零改既有分享代码。
  - AC-NFR1.1：`rg -n "db-schema|drizzle" enterprise/apps/web-portal/src/app/api/desktop/shares enterprise/apps/web-portal/src/lib/desktop-share-payload.ts` 退出码 1；04-portal `git status --short` 改动集等于第 9 节清单。

## 7. 测试命令

运行前准备：在 `04-portal` 仓库根目录执行，需要已安装的 enterprise 工作区依赖（`pnpm install --frozen-lockfile`，起草时该树 `web-portal/node_modules` 在册、探针即以此跑通）。不需要网络、真实数据库、真实 PAT 或 Electron。

```bash
pnpm --prefix enterprise/apps/web-portal exec vitest run src/app/api/desktop/shares/__tests__/route.test.ts src/lib/chat-history/sharing.test.ts
pnpm --prefix enterprise/apps/web-portal exec tsc --noEmit -p tsconfig.json
```

第一条期望退出码 0、输出无 `failed` 无 `skipped`；第二条期望退出码 0。收集数以实现时新测试文件实际用例数为准，判定只认退出码与无失败/跳过。

### 7.1 完成判定

- 判定命令：`pnpm --prefix enterprise/apps/web-portal exec vitest run src/app/api/desktop/shares/__tests__/route.test.ts src/lib/chat-history/sharing.test.ts`
- 说明：在 `04-portal` 仓库根目录执行。退出码 0 且无失败无跳过，表示第 6 节 FR-1 至 FR-7 的离线断言成立，C-01 `reason` 第一段记 `offline_pin=passed`；同份 `reason` 后两段必须仍是 `desktop_thin_call=blocked;sheet=yellow`，`status` 仍是 `blocked`。退出码 0 不表示 seq 68 可划线：桌面调用点在 03 跟进切片，受授人可见性留痕待接通后走正常产品路径（第 5.5 节）。断言不符记 `offline_pin=failed` 且 `status=failed`，按第 5 节停工回报，不放宽断言、不改 cookie 链凑绿。验收人运行的就是这一条命令。

## 8. 回滚方式

删除新增三文件（`desktop-share-payload.ts`、两条桌面路由、其测试；以及若动了 `lib/chat-history.ts` 那一行转发导出则还原之）即回到实施前：cookie 分享链、分享三表数据与既有分享逐字不受影响。本切片零迁移、零数据结构变更，已物化会话与已建分享按普通会话/普通分享对待（所有者可在门户自行删除或撤销），回滚不删除已落库行；已发出的分享在回滚后仍可经门户 cookie 链撤销。无开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 04-portal，路径相对该仓库根：

```text
enterprise/apps/web-portal/src/lib/desktop-share-payload.ts
enterprise/apps/web-portal/src/app/api/desktop/shares/route.ts
enterprise/apps/web-portal/src/app/api/desktop/shares/[shareId]/route.ts
enterprise/apps/web-portal/src/app/api/desktop/shares/__tests__/route.test.ts
enterprise/apps/web-portal/src/lib/chat-history.ts
```

- `lib/chat-history.ts` 只允许在 `softDeleteChatSession` 未被导出时新增一行同款转发导出；其余内容不得碰。
- 不得碰的文件或函数：`enterprise/apps/web-portal/src/lib/session.ts` 全部（cookie 链零改）、`lib/chat-history/sharing.ts` 与 `sql-store.ts`、`types.ts` 全部逻辑、`app/api/chat/**` 四处既有分享路由、`enterprise/packages/db-schema/**` 与全部迁移、`enterprise/packages/iam-core/**`、`enterprise/apps/gateway/**`、`lib/chat-message-sanitize.ts` 现有清洗规则（只许 import 其常量与函数）、`desktop/**` 与 `agenticx/**`（03 跟进切片另行授权）、`pyproject.toml`、`.rdflow` 台账；新路由内的 `loadSharingService` 副本只许与现行四副本同款，不得借机抽取合并。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录（ED-068 接缝，协调方 2026-12-16 确认）

- D-scope 要求 desktop:managed scope。D-cap 总条数 2000、单条 128000 字符硬拒不截断。
- D-grantee-dir 后端接受任意同租户 granteeId；目录选择 UX 属桌面跟进切片。
- D-delete 桌面本地删会话联动留跟进切片定，本切片只提供 DELETE 端点。
- 脚手架常量已按仓内敏感扫描口径改中性命名，断言语义不变。

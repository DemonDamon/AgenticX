# 桌面分享携带会话制品（工作区文本文件随快照冻结）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，HEAD `ae0ae019d`，2026-12-18。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

桌面端「分享到企业用户」不再恒为纯对话：会话工作区内本轮新增/修改的文本文件随快照送至门户落入制品库并冻结为分享钉子，受授人在门户可预览/下载（飞书《投标前自测执行清单》序号 3 缺口关闭）。

## 2. 根因与证据

对应主规划 `2026-12-15-enterprise-delivery-master`；服务序号 3（终端本地与云端操作后第 3 号「文件预览下载」类用例，桌面分享恒不带制品）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 桌面分享接缝恒仅对话：`artifactPins 恒空集`、物化后走 ordinary 冻结，pinResolver 按物化会话 id 枚举制品（恒空） | `enterprise/apps/web-portal/src/app/api/desktop/shares/route.ts` 头注释、`loadSharingService` pinResolver、POST 物化+`createShare` | 1-6, 62-76, 153-168 |
| 门户制品库为文本存储：`content: string`、超 512KB 截断、每 run 上限 40；kind `memo\|report\|other` | `enterprise/apps/web-portal/src/lib/deep-research/artifact-store.ts` `ArtifactRecord`/`ArtifactWriteInput`/`MAX_ARTIFACT_BYTES` | 11-47 |
| 路由可达性：POST 先做便宜校验（grantee 同租户、消息映射）后才建会话，失败软删回滚 | 同上 route.ts POST | 114-190 |
| 桌面主进程分享入口：IPC `desktop-share-create` 透传 payload 至 `createDesktopShare`（请求体逐键拼装，只发五键） | `desktop/electron/main.ts` IPC 处理；`desktop/electron/desktop-share-client.ts` `createDesktopShare` | main 8554-8580；client 109-124 |
| 渲染层 pending 分享仅含 messages/title/sessionId；工作区经 `listTaskspaces` IPC 取 taskspaces[{id,label,path}]，活跃以 `pane.activeTaskspaceId` 为准 | `desktop/src/components/ChatPane.tsx` `openDesktopShare`、taskspace 浏览状态 | 7257-7280, 5160-5180 |
| 门户路由测试 harness 已 mock 制品库（恒空）与真实 sharing 工厂，可扩展为有状态 mock 断言钉子 | `enterprise/apps/web-portal/src/app/api/desktop/shares/__tests__/route.test.ts` artifact-store mock、`create materializes...` 用例 | 162-167, 384-430 |
| 桌面测试入口 `vitest run src tests`，分享 client 测试已存在 | `desktop/package.json`；`desktop/tests/desktop-share-client.test.ts` | — |

## 3. In scope / Out of scope

### In scope

- 门户（`enterprise/apps/web-portal`）：
  - 新增 `src/lib/desktop-share-artifacts.ts`：`parseDesktopShareArtifacts(raw)` 纯校验函数（上限/字段/内容类型校验，失败抛错带行内原因）。
  - `src/app/api/desktop/shares/route.ts`：POST 解析 `body.artifacts`（在物化前校验，失败 400 零建行）；物化会话后、调 `createShare` 前逐条 `defaultArtifactStore.write`（`sessionId=created.id`、`runId=created.id`、`kind="other"`）；响应新增 `artifactsSkipped`（校验阶段没有跳过项则恒为入参条数之外的省略计数——实现时定为「因校验被剔除的条数」，见 §5.1）。
- 桌面（`desktop/`）：
  - 新增 `electron/desktop-share-artifacts.ts`：`collectShareArtifacts({roots, sinceMs})` 纯 fs 采集（上限/过滤/排序/读内容），返回 `{artifacts, skipped}`。
  - `electron/desktop-share-client.ts`：`DesktopShareCreateInput` 增 `artifacts?`；请求体在非空时带 `artifacts`（其余键不变）；`DesktopShareReceipt` 增 `artifactsSkipped?: number`。
  - `electron/main.ts`：`desktop-share-create` IPC 透传 `artifactWorkspacePaths`/`artifactSinceMs`，调用采集后并入 createDesktopShare 入参；采集异常降级为空制品（不阻断对话分享）。
  - `electron/preload.ts` + `src/global.d.ts`：IPC payload 类型同步加两字段（按既有通道形态最小改动）。
  - `src/components/ChatPane.tsx`：`openDesktopShare` 组装 pending 时补 `artifactWorkspacePaths`（taskspaces 的 path，上限 3 个）与 `artifactSinceMs`（可见消息最早 created_at 毫秒；无时间戳则不带字段）。
- 测试：
  - `enterprise/apps/web-portal/src/app/api/desktop/shares/__tests__/route.test.ts`：mock 制品库改为有状态；新增「带制品创建→钉子非空→受授人可读」与「制品校验失败→400 且零建行」用例。
  - `desktop/tests/desktop-share-artifacts.test.ts`（新增）：tmp 目录夹具断言采集过滤与上限。
  - `desktop/tests/desktop-share-client.test.ts`：断言 artifacts 非空时进请求体、空时不带键。

### Out of scope

- 二进制制品（xlsx/pdf/png 等）：制品库为文本存储（512KB 截断），二进制一律跳过计数，不改存储形态。
- 分享选择器 UI 改版（不新增勾选清单）；采集口径为自动（会话增量文本文件），受授人预览/下载复用既有门户分享页。
- 桌面端工作区文件写入路径变更、taskspace 既有 API 变更。
- 制品事后删除/清理 API（存储层无 delete，失败回滚产生的孤儿行接受并在代码注释标明）。

## 4. 契约引用

- 门户请求新增字段 `artifacts?: Array<{path, title, mimeType, content}>`（桌面 client 与门户校验共用此形）：
  - `path`：工作区相对路径（≤200 字符，不以 `/` 开头，不含 `..` 段）；
  - `title`：展示名（≤200 字符；缺省取 path basename）；
  - `mimeType`：文本类型（≤100 字符；缺省 `text/plain`）；
  - `content`：UTF-8 文本（同一字符集内字节数 ≤ 512×1024）；
  - 数组长度 ≤ 40（与制品库 `MAX_ARTIFACTS_PER_RUN` 对齐）。
- 采集口径（桌面端）：递归深度 ≤3；跳过目录：以 `.` 开头、`node_modules`、`__pycache__`、`.git`、`dist`、`build`；扩展名白名单：`.md .txt .csv .json .log .py .js .ts .tsx .jsx .html .htm .xml .yaml .yml .toml .ini .sh .sql .go .rs .java .c .cpp .h .css .scss`；文件名命中 `.env*`/`*.key`/`*.pem`/`id_rsa*`/`credentials*`/`*secret*`（大小写不敏感）跳过；`mtime ≥ sinceMs`（sinceMs≤0 时不采集）；单文件 >512KB 跳过；总条数 ≤40（按相对路径字典序截断）。
- 门户响应不新增字段：既有 `artifactCount` / `containsArtifacts` 已能反映钉子数；桌面采集侧 skipped 计数仅本地展示，不进请求体。

## 5. 改动清单

### 5.1 新增 `enterprise/apps/web-portal/src/lib/desktop-share-artifacts.ts`

- 位置：新文件。锚点：`parseDesktopShareArtifacts(raw: unknown): DesktopShareArtifactInput[]` 与类型 `DesktopShareArtifactInput`。
- 改之前：无此文件（路由内联校验）。
- 改之后：
  - `raw === undefined` → 返回 `[]`；非数组 → 抛 `Error("artifacts must be an array")`；长度 >40 → 抛错（`artifacts exceeds max 40`）。
  - 逐条：必须是对象；`path` 必填字符串 trim 后非空、≤200、不以 `/` 开头、不含 `..` 路径段（按 `/` 切段判）；`content` 必填字符串且 UTF-8 字节 ≤512×1024；`title` 缺省取 path 最后一段；`mimeType` 缺省 `text/plain`。任一条不合规整批抛错（错误信息带下标），路由转 400——fail-closed，不部分落库。
  - 导出常量复用 artifact-store 的 `MAX_ARTIFACT_BYTES`/`MAX_ARTIFACTS_PER_RUN`（import，不另立魔数）。

### 5.2 改 `enterprise/apps/web-portal/src/app/api/desktop/shares/route.ts`

- 位置：`POST` 处理器，锚点代码：
  ```ts
  let mapped;
  try {
    mapped = mapDesktopSnapshotMessages(ctx, ulid(), body.messages, {});
  } catch (error) { ... }
  ```
- 改之前：仅校验 messages 映射后建会话写入，再 `loadSharingService` + `createShare`。
- 改之后：
  1. mapped 成功后、建会话前：`const shareArtifacts = parseDesktopShareArtifacts(body.artifacts)`（try/catch 转 `chatHistoryBadRequest`）。
  2. 物化写入循环后、`loadSharingService` 前：懒加载 artifact-store（route 顶部已有 `import("../../../../lib/deep-research/artifact-store")` 的动态加载在 loadSharingService 内；此处复用同一动态 import 模式取 `defaultArtifactStore`），逐条：
     ```ts
     await defaultArtifactStore.write({
       tenantId: ctx.tenantId, userId: ctx.userId,
       sessionId: created.id, runId: created.id,
       path: a.path, title: a.title, kind: "other",
       mimeType: a.mimeType, content: a.content,
     });
     ```
  3. `createShare` 的 pinResolver `listBySession(ctx.tenantId, ctx.userId, source.sessionId)` 自然枚举到刚写入的制品 → `artifactPins` 非空。头注释同步改写（不再恒空）。
  4. 响应保持既有字段（`artifactCount`/`containsArtifacts` 自动反映钉子数）。

### 5.3 新增 `desktop/electron/desktop-share-artifacts.ts`

- 位置：新文件。锚点：`collectShareArtifacts(input: {roots: string[]; sinceMs: number}, deps?)`。
- 改之前：无此文件。
- 改之后：
  - 仅用 `node:fs`/`node:path`；同步或异步皆可（选异步 `fs.promises`，IPC 不阻塞渲染进程主线程过久）。
  - 按 §4 口径实现：`TEXT_EXTENSIONS` 白名单集合、跳过目录名集合、秘密文件名判定函数（小写匹配）、深度/条数/字节上限常量（与门户 `MAX_ARTIFACTS_PER_RUN=40`、512KB 对齐，注释注明双端同口径）。
  - 每根目录独立走查（相对路径以该根为基；多根同名相对路径冲突时后者覆盖——按「根下标+相对路径」去重键保留先入者，实现时定版并写注释）。
  - 单文件读取失败（权限/已删）跳过并计 `skipped`；结果按 `path` 字典序排序后截断 40（截断部分计 skipped）。
  - 返回 `{artifacts: Array<{path,title,mimeType,content}>, skipped: number}`；`mimeType` 按扩展名粗映射（`.md→text/markdown`、`.json→application/json`、`.html→text/html`，其余 `text/plain`）。

### 5.4 改 `desktop/electron/desktop-share-client.ts`

- 位置：`DesktopShareCreateInput` 类型与 `createDesktopShare` 请求体拼装。
- 改之前：五键拼装（granteeId/allowDownload/title/desktopSourceSessionId/messages）。
- 改之后：`DesktopShareCreateInput` 增 `artifacts?: DesktopShareArtifact[]`（本地镜像类型，与 §5.3 返回形一致）；请求体在 `input.artifacts?.length` 非空时加 `artifacts` 键，空时不带键（向后兼容旧门户）。

### 5.5 改 `desktop/electron/main.ts` IPC `desktop-share-create`

- 位置：锚点 `ipcMain.handle("desktop-share-create", ...)` 中 `createDesktopShare({...})` 调用前。
- 改之前：payload 只有 granteeId/allowDownload/title/desktopSourceSessionId/messages(+显示名)。
- 改之后：从 payload 读 `artifactWorkspacePaths`（字符串数组，滤空、上限 3）与 `artifactSinceMs`（有限数否则 0）；`sinceMs>0` 时 `await collectShareArtifacts(...)`（try/catch 降级 `[]`），结果并入 `createDesktopShare` 的 artifacts；采集为空则行为与改造前一致。

### 5.6 改 `desktop/electron/preload.ts`、`desktop/src/global.d.ts`、`desktop/src/components/ChatPane.tsx`

- preload/global.d.ts：`desktopShareCreate` 入参类型增可选 `artifactWorkspacePaths?: string[]`、`artifactSinceMs?: number`（按既有类型定义风格最小追加）。
- ChatPane `openDesktopShare`：组装 pending 前异步取 taskspaces——复用 `resolveTaskspaceApiSessionId()` + `window.agenticxDesktop.listTaskspaces(sid)`，取 `workspaces.slice(0,3).map(w=>w.path)`；`artifactSinceMs` = `visibleMessages` 中可解析 `created_at` 的最小毫秒值（无则不带字段）。两者经 pendingDesktopShare (state 类型同步加可选字段）透传到 IPC payload。taskspaces 拉取失败降级为不带字段（对话分享不受影响）。

### 5.7 测试改动

- 门户 route.test.ts：artifact-store mock 改为有状态（`write` 记录行、`listBySession` 按 sessionId 返回），新增两用例：(a) `artifacts` 两条 → 响应 `artifactCount=2, containsArtifacts=true`，受授人 `readShareForGrantee` 读到制品钉子（断言其返回中制品条目 id/标题）；(b) artifacts 含超限/非法 path → 400 且 `createSessionCalls` 为 0。既有「恒空」用例保持（无 artifacts 字段时 artifactCount=0）。
- 新增 `enterprise/apps/web-portal/src/lib/__tests__/desktop-share-artifacts.test.ts`：校验函数边界（40 上限、512KB、路径穿越、缺省 title/mimeType）。
- 新增 `desktop/tests/desktop-share-artifacts.test.ts`：tmp 夹具（嵌套目录、隐藏目录、二进制文件、秘密文件、大文件、旧 mtime 文件）断言采集结果集合与 skipped 计数。
- `desktop/tests/desktop-share-client.test.ts`：fake fetch 断言请求体在 artifacts 非空时含键、缺省不含键。

## 6. FR / NFR / AC

- **FR-1**：WHEN 桌面分享请求带 `artifacts`（合法），THEN 门户在冻结前把每条写入制品库（以物化会话为键），分享钉子数等于条数，受授人可读到制品内容。
  - AC-1.1：`route.test.ts` 新增用例（a)：`artifactCount=2` 且受授人读取含两条制品钉子（标题/path 一致）。
- **FR-2**：WHEN `artifacts` 不合规（超 40/超 512KB/路径穿越/缺 content），THEN 整批 400 且门户零建行（不建会话、不写制品）。
  - AC-2.1：`route.test.ts` 新增用例（b) + `desktop-share-artifacts.test.ts`（门户 lib）逐项边界断言。
- **FR-3**：WHEN 桌面端分享且工作区存在会话期间新增的文本文件，THEN 采集器只收口径内文件（深度/扩展名/秘密/大小/mtime/条数上限），二进制与秘密文件计 skipped 不发送。
  - AC-3.1：`desktop/tests/desktop-share-artifacts.test.ts` 夹具断言（收集集合、skipped≥5 类原因各一、`path` 相对且排序）。
- **FR-4**：WHEN 无 artifacts（旧客户端/无工作区/采集为空），THEN 行为与改造前一致（纯对话分享、artifactCount=0）。
  - AC-4.1：既有 route.test.ts「恒空」用例不变通过；`desktop-share-client.test.ts` 断言缺省不带 artifacts 键。
- **FR-5**：桌面 client 仅在非空时发送 artifacts 键；接收方旧门户忽略未知字段（既有行为），不破坏互通。
  - AC-5.1：`desktop-share-client.test.ts` 请求体断言（与 AC-4.1 同文件）。
- **NFR-1**：秘密类文件（`.env*`/`*.key`/`*.pem`/`id_rsa*`/`credentials*`/`*secret*`）永不采集；错误文案不回显文件内容与 PAT（沿用 client 既有错误处理口径）。

## 7. 测试命令

前置：门户在 `enterprise/` 下装好依赖；桌面在 `desktop/` 下装好依赖。

```bash
pnpm -C enterprise --filter @agenticx/app-web-portal exec vitest run src/app/api/desktop/shares src/lib/__tests__/desktop-share-artifacts.test.ts
pnpm -C desktop exec vitest run tests/desktop-share-artifacts.test.ts tests/desktop-share-client.test.ts
```

### 7.1 完成判定

- 判定命令：`pnpm -C enterprise --filter @agenticx/app-web-portal exec vitest run src/app/api/desktop/shares src/lib/__tests__/desktop-share-artifacts.test.ts && pnpm -C desktop exec vitest run tests/desktop-share-artifacts.test.ts tests/desktop-share-client.test.ts`

## 8. 回滚方式

各端独立回滚：门户删 §5.1 新文件并回退 route.ts 两处增量；桌面删 §5.3 新文件并回退 client/main/preload/ChatPane 增量字段。无 DB schema 变更（制品表既有），回滚不涉及数据迁移；已建分享钉子不受回滚影响（历史分享照常可读）。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
enterprise/apps/web-portal/src/lib/desktop-share-artifacts.ts
enterprise/apps/web-portal/src/lib/__tests__/desktop-share-artifacts.test.ts
enterprise/apps/web-portal/src/app/api/desktop/shares/route.ts
enterprise/apps/web-portal/src/app/api/desktop/shares/__tests__/route.test.ts
desktop/electron/desktop-share-artifacts.ts
desktop/electron/desktop-share-client.ts
desktop/electron/main.ts
desktop/electron/preload.ts
desktop/src/global.d.ts
desktop/src/components/ChatPane.tsx
desktop/tests/desktop-share-artifacts.test.ts
desktop/tests/desktop-share-client.test.ts
```

- 不得碰的文件或函数：`enterprise/apps/web-portal/src/lib/deep-research/artifact-store.ts`（存储形态不变）、`enterprise/apps/web-portal/src/lib/chat-history/sharing/`（冻结服务不变）、`desktop/electron/desktop-share-registry.ts`、`agenticx/` 全部（服务端运行时不变）、`pyproject.toml`（他人在途改动）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

# ntw-01-workspace

Planned-with: GPT-6.3 Astra
Suggested-Impl-Model: GPT-6.3 Astra
Plan-Kind: sub
Parent-Plan: 2026-12-20-near-team-workspace-master

**起草时核对过的仓库状态：** feat/near-team-workspace aa2504271，2026-12-20。以锚点代码为准。

---

## 1. Goal

一个协作入口切换本机与企业团队，邀请真人接续助理会话，管理团队生命周期与多个可选项目。

## 2. 根因与证据

G-01、G-02。企业房间已有服务端身份、Meta 回复和消息流，本机团队只有 local-owner，二者须显式区分。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 导航割裂 | desktop/src/components/AvatarSidebar.tsx VIEW_NAV_DEFS | 57 |
| 本机选择不保留 | desktop/src/components/teams/TeamSpaceView.tsx selectedTeamId | 71 |
| 只有普通房间 | enterprise/apps/web-portal/src/lib/collab-room/sql-store.ts createRoom | 331 |
| 只有房间读取和发送 | desktop/electron/main.ts collab-room-list | 8243 |

## 3. In scope / Out of scope

### In scope

- 第 5 节列出的导航、团队工作区、企业命令、桥接、测试和双语文案。

### Out of scope

- 不改本机身份体系、私聊权限或既有主群。不迁移数据，不自动上传。资源执行和任务看板归后续波次。

## 4. 契约引用

C-01、C-02。`teams` 主入口，保留 `collab`。仅 `room_kind=team`、`project_id=null`、未归档；`POST /api/desktop/team-workspaces` 由 `teamWorkspaceCommand(input)` 调用，`{action:"create",title:string}` 或 `{action:"invite"|"transfer",team_id:string,user_id:string}` 或 `{action:"dissolve",team_id:string}` 或 `{action:"link"|"unlink",team_id:string,project_id:string}`，ULID。IPC `{ok:boolean,data?:{team_id:string},error?:string}`。400/401/403/404 分别为参数、登录、权限、缺失。`settings.team_id?:string` 为项目归属。

`user_id` 例外：复用 `isValidCollabUserId` 的 `/^[A-Za-z0-9_-]{1,64}$/`，兼容目录中的存量用户；`team_id` 和 `project_id` 保持 ULID。`route.test.ts` 用短 ID 验证邀请和转让。

## 5. 改动清单

### 5.1 desktop/src/components/AvatarSidebar.tsx 与 teams/

- `VIEW_NAV_DEFS` 从主 collab + 次 teams 改为单一 teams，关闭开关回退 collab，过滤旧置顶。`TeamSpaceView` 顶部接入 `SharedTeamWorkspace` 及原项目入口。切换身份销毁旧共享状态，切换团队按 id 重挂 `CollabRoomConversation`。`desktop/locales/{zh,en}/workspace.json` 增加文案。

### 5.2 企业命令

- `enterprise/apps/web-portal/src/lib/collab-room/{types,index,sql-store}.ts` 从 createRoom 仅 room 扩展团队类型、执行 teamWorkspaceCommand，事务内查租户和角色，解散置 archived_at 和 left_at，保留 created_by、消息，禁止其他入口绕开团队管理；项目 settings 增减 team_id 保留其他字段。`src/app/api/desktop/team-workspaces/route.ts` POST 取 resolveDesktopIdentity，错误按现有房间映射。
- `desktop/electron/collab-room-client.ts` 沿用 fetchCollabRooms 请求封装，`main.ts` 在 collab-room-list 邻近增加命令 IPC，`preload.ts`、`desktop/src/global.d.ts` 暴露类型化接口。核实列表透传 room_kind、settings.team_id。不得把 token 交给渲染端。

## 6. FR / NFR / AC

- **FR-1**：开启时只有团队主入口，关闭仍能访问原项目。
  - AC-1.1：`team-space-sidebar-entry.test.tsx` sidebarShowsTeamsEntryWhenTeamApiIsAvailable、sidebarHidesTeamsEntryWhenEntryFlagIsOff 验证唯一入口和降级；`team-space-view.test.tsx` 验证项目跳转及本机恢复。
- **FR-2**：真人创建团队、邀请、转让、归档和手动关联，原项目权限不变。
  - AC-2.1：`enterprise/apps/web-portal/src/lib/collab-room/team-workspace.test.ts` 创建后邀请第二人，验证成员无法解散，所有者转让后旧权限失效，关联、解绑及归档不删历史；验证跨租户拒绝。
- **FR-3**：桌面端能调用上述接口，进入共享会话邀请其他成员接续。
  - AC-3.1：`desktop/tests/team-workspace-client.test.ts` 验证命令路径、请求体和失败透传；`shared-team-workspace.test.tsx` 验证切换团队、管理员按钮、项目选择、会话 roomId 及失败反馈。
- **NFR-1**：异步返回不能覆盖新团队，不信任客户端角色，不复用本地 actor，不自动放大访问范围。

## 7. 测试命令

已安装 Desktop 与企业前台开发依赖，仓库根执行：
```bash
npm --prefix desktop test -- src/components/teams
pnpm -C enterprise/apps/web-portal exec vitest run src/lib/collab-room
```

### 7.1 完成判定

- 判定命令：`(cd desktop && npx vitest run src/components/teams src/components/AvatarSidebar.test.tsx src/components/projects src/components/collab tests/team-workspace-client.test.ts) && pnpm -C enterprise/apps/web-portal exec vitest run src/lib/collab-room src/app/api/desktop/rooms src/app/api/desktop/team-workspaces`

## 8. 回滚方式

关闭 TEAM_SPACE_ENTRY_ENABLED 回到原项目入口；按 W1 范围撤回代码，保留历史数据。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
desktop/src/components/AvatarSidebar*.tsx
desktop/src/components/teams/*
desktop/locales/*/workspace.json
desktop/src/global.d.ts
desktop/electron/main.ts
desktop/electron/preload.ts
desktop/electron/collab-room-client.ts
desktop/tests/team-workspace-client.test.ts
enterprise/apps/web-portal/src/lib/collab-room/*
enterprise/apps/web-portal/src/app/api/desktop/team-workspaces/**
```

- 不得碰的文件或函数：个人聊天、Studio、企业后台、数据库迁移、全局样式、其他未提交修改。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

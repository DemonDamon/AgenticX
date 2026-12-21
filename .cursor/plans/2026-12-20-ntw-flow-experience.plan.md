# ntw-flow-experience

Planned-with: GPT-6.3 Astra
Suggested-Impl-Model: GPT-6.3 Astra
Plan-Kind: sub
Parent-Plan: 2026-12-20-near-team-workspace-master

**起草时核对过的仓库状态：** feat/near-team-workspace 32ea1571c，2026-12-20。以锚点为准。

---

## 1. Goal

用户用一段话和团队成员创建可复用的 Agent Flow，在列表和详情完成分享、运行和回看；仅主动打开高级编辑器时展示节点表单。

## 2. 根因与证据

G-05。用户图 1、2 为旧界面，3–7 是目标操作路径。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 创建和工程画布耦合 | desktop/src/components/teams/flows/TeamFlowsPanel.tsx submitCreate、FlowCanvas | 123、179 |
| 成员与工作区堆叠 | desktop/src/components/teams/TeamSpaceView.tsx LocalTeamWorkspace | 425–497 |
| 历史未接入 | agenticx/studio/flow_routes.py list_team_runs、list_flow_runs | 60、239 |
| 本机只有一个作者 | agenticx/flow/store.py FlowStore.create_flow | 169–195 |

## 3. In scope / Out of scope

### In scope

- 第 5、9 节的 TS 工作台和共享接口、Python 流程构建与触发，相关测试及双语资源。

### Out of scope

- 不改聊天窗格、项目权限、企业后台、团队成员编辑逻辑或其他任务功能。不自动上传本机数据，不对外开通服务，不实现通用工作流编辑器。

## 4. 契约引用

C-01/C-04。`POST /api/flows/compose {team_id,description,agent_ids:string[]}` 返回 `{name,summary,definition,mode:"model"|"rules"}`，只生成不执行；`POST /api/flows` 保存 v1.1，事件可选 `github:{repository:string,event:"pull_request"|"issues"|"both"}`。`GET /api/flows/runs?team_id=...` 返回 runs，`trigger_type?:manual|schedule|github`。每日 `saveAutomationTask` 绑定 `{type:"run_flow",team_id,flow_id,flow_name}`；注册失败展示实际状态，不重复建流程。`GET/POST /api/desktop/team-flows` 发布 `{team_id,name,description,steps:[{name,role}],trigger_type}`，服务端返回 `{shares:[{id,team_id,team_name,author_name,mine,created_at,name,description,steps,trigger_type}]}` 或 `{id}`。仅已登录有效团队成员可见，401/403/404/422 明确处理。快照不含工牌与运行内容。

## 5. 改动清单

### 5.1 desktop/src/components/teams/

- `TeamSpaceView.LocalTeamWorkspace` 团队列表/配置/流程纵向堆叠改为紧凑选择器和分页。`flows/TeamFlowsPanel` 从名称+目标改为描述、@、三触发，保存后展示构建摘要与缩略图；列表三筛选、执行人、来源、最近运行。`FlowDetail` 默认历史与配置，展开预览与高级 `FlowCanvas` 分离，保留审批、取消、删除、保存。`flows/api.ts` 和 `flow-types.ts` 增加上述契约。
- `agenticx/studio/flow_routes.py` 注册 compose 与事件；`agenticx/flow/{store,runner}.py` 记录触发来源和事件上下文，兼容旧记录。`desktop/electron/automation-flow-run.ts` 传 schedule；本机事件用 gh 读取指定仓库新 PR/Issue，建立基线，去重并限制频率。
- `enterprise/apps/web-portal/src/lib/collab-room/` 复用成员鉴权与消息元数据，在 `src/app/api/desktop/team-flows/route.ts` 实现只读快照的发布和列举，桌面 `electron/{main,preload,collab-room-client}.ts`、`src/global.d.ts` 暴露 `listTeamFlowShares`、`shareTeamFlow`。切换账号清空；用户主动从描述重新构建。

## 6. FR / NFR / AC

- **FR-1**：列表、详情与高级编辑器分离，历史可搜索、实际运行和审批可用。
  - AC-1.1：`team-flows-panel.test.tsx` 与 `flow-detail.test.tsx` 验证点击行、历史、展开收起和没有默认节点表单。
- **FR-2**：自然语言构建支持团队 Agent 顺序、无模型回退和三触发。
  - AC-2.1：`tests/test_flow_compose.py`、`tests/test_flow_github.py` 验证成员、非法输出、首轮不补跑和去重；桌面构建测试断言创建、调度失败及触发请求。
- **FR-3**：主动分享到团队，接收者在共享给我预览。`SharedTeamWorkspace.TeamHome` 同级加入 Agent Flow 只读入口，按当前 team_id 过滤快照，不要求先建本机团队；`shared-team-workspace.test.tsx` 断言切换前不出现他队数据，返回会话仍保留草稿。
  - AC-3.1：`team-flows` 路由及客户端测试验证身份、隔离、快照字段和切号清空。
- **NFR-1**：不执行未确认的共享内容，旧记录不编造来源，关闭入口不加载数据。全程遵循 Near 三主题。

## 7. 测试命令

在仓库根目录、已安装依赖的 Python 3.10+ 环境中执行（本机 `python3` 指向旧 3.9，使用 `python`）：
```bash
python -m pytest -o addopts='' tests/test_flow_*.py -q
(cd desktop && npx vitest run src/components/teams tests/automation-flow-run.test.ts tests/team-flow*.test.ts)
pnpm -C enterprise/apps/web-portal exec vitest run src/app/api/desktop/team-flows src/lib/collab-room
```

### 7.1 完成判定

- 判定命令：`python -m pytest -o addopts='' tests/test_flow_*.py -q && (cd desktop && npx vitest run src/components/teams tests/automation-flow-run.test.ts tests/team-flow*.test.ts tests/team-workspace-client.test.ts) && pnpm -C enterprise/apps/web-portal exec vitest run src/app/api/desktop/team-flows src/lib/collab-room src/app/api/desktop/team-workspaces src/app/api/desktop/rooms`

## 8. 回滚方式

停用事件监听与相关定时任务后关闭 FLOW_CANVAS_ENTRY_ENABLED，回退本子项代码，保留历史。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
desktop/src/components/teams/**
desktop/locales/*/workspace.json
desktop/src/global.d.ts
desktop/electron/automation-flow-run.ts
desktop/electron/main.ts
desktop/electron/preload.ts
desktop/electron/collab-room-client.ts
desktop/tests/automation-flow-run.test.ts
desktop/tests/team-flow*.test.ts
enterprise/apps/web-portal/src/lib/collab-room/*
enterprise/apps/web-portal/src/app/api/desktop/team-flows/**
agenticx/flow/*.py
agenticx/studio/flow_routes.py
tests/test_flow_*.py
```

- 不得碰的文件或函数：Studio server.py、个人聊天、企业后台、全局主题和旧项目权限。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

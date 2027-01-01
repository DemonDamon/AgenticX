# PROD-02 桌面端企业审批 GUI 实机验收

核对日期：2027-01-01。分支 `feat/prod02-desktop-approval`。实施提交 `9f0754bff0b680168583e8a5319a28301825dc5b`。

本包把企业调用审批接到桌面现有待审批收件箱，并用真实 Near 开发版窗口和计算机控制点击复验。界面上真正点过的步骤才记通过。明文令牌只放在本机 `/tmp/agx-prod02-secrets/`，不入库、不写入本记录、不出现在截图中。

## 结论表

| 项 | 结果 | 证据摘要 |
| --- | --- | --- |
| PG / 迁移 / 种子 | 通过 | 容器 `agw-prod-pg2`，端口 15622。`db:migrate` 退出码 0，journal 102 行。`db:seed` 退出码 0。 |
| 管理台与网关 | 通过 | 管理台 `127.0.0.1:13001`。网关 `127.0.0.1:18096`，`/healthz` 与 `/readyz` HTTP 200。访问规则快照加载 1 条。 |
| 真实开单 | 通过 | 申请人 PAT 调用 `demo/echo`，JSON-RPC 错误 `mcp:approval_required:<ticket>`，库内 pending。 |
| GUI 打开收件箱 | 通过 | 侧栏「待审批」出现角标。弹出层显示「企业调用」「demo/echo」「等待批准」。截图 `01`、`02`。 |
| GUI 详情 | 通过 | 点开工单后可见「审批详情」、完整参数摘要、过期时间。截图 `03`。 |
| GUI 拒绝 | 通过 | 第一次点击后界面乐观清空，但库内仍 pending，随后用本地代理补做了拒绝，该次不记 GUI 通过。重新开单后再次点击「拒绝」，库内 `rejected`，批准人为桌面登录用户。申请人带原 ticket 重试得到 `approval ticket is not usable`。 |
| GUI 批准 | 通过 | 再开一张单，界面点击「批准」。库内 `approved`。申请人以相同参数并带 `X-Agenticx-Approval-Ticket` 重试，返回 `prod02-approve`，单被消费。截图 `04`。 |
| 令牌不下发 | 通过 | 截图扫描无 `agx-pat-` 与内部令牌原文。渲染进程只请求本地 serve。 |

未把替身单测或 curl 结果写成 GUI 通过。调用方重试属于命令行核对，界面步骤仍以真实点击为准。

## 设计口径

- 身份：当前桌面已登录企业用户，来自本机 PAT。
- 链路：渲染进程 → 本地 serve `/api/enterprise-approval-tickets` → 管理台 `/api/internal/desktop/approval-tickets`。内部令牌守卫，PAT 放在 `x-agx-pat`。
- PAT 需要已有 `desktop:managed`。批准权看用户角色是否含 `policy:publish` 或 `*`。
- 收件箱：复用现有 `ApprovalInboxButton`，新增企业调用分区。个人模式审批路径未改。

## 环境

| 角色 | 值 |
| --- | --- |
| 工作目录 | `/Users/damon/myWork/agx-prod2-desktop` |
| PG 容器 / 端口 | `agw-prod-pg2` / 15622 |
| 镜像 | `postgres:16-alpine`（本机已有） |
| 管理台 | `127.0.0.1:13001` |
| 网关 | `127.0.0.1:18096` |
| 非缺省开关 | `GATEWAY_MCP_HOSTING=on`，`GATEWAY_ACCESS_RULES_MODE=enforce`，`GATEWAY_REMOTE_ACCESS_RULES_URL=http://127.0.0.1:13001/api/internal/access-rules-snapshot` |
| 桌面 | 本 worktree `desktop/` 开发版，Vite `5713`，窗口标题 Near |
| Studio | 桌面拉起的本机 serve，验收当时端口 61109 |
| 本机访问 | `curl --noproxy '*'`；桌面进程设置 `NO_PROXY=127.0.0.1,localhost,::1` |

迁移前临时软链了主仓 `desktop/node_modules`、`enterprise/node_modules` 及若干 package `node_modules`。本机 `agx` 可编辑安装指向主仓；桌面拉起的 serve 继承了指向本 worktree 的 `PYTHONPATH`，`GET /api/enterprise-approval-tickets` 返回本次工单，确认加载了本分支代理路由。

网关第一次按 `GATEWAY_HTTP_ADDR` 启动失败：设置了 `GATEWAY_CONFIG_PATH` 后该环境变量不生效，进程去绑已被其他验收占用的 `:8088`。改为在临时 yaml 写 `http_addr: 127.0.0.1:18096` 后监听成功。该中断记在环境准备，不记为界面通过。

## 登录路径

1. 备份 `~/.agenticx/config.yaml`、`serve.port`、`serve.token` 到 `/tmp/agx-prod02-*.bak`。
2. 写入 `enterprise.enabled=true`、批准人 PAT、`enterprise.base_url=http://127.0.0.1:18096`、`enterprise.admin_url=http://127.0.0.1:13001`。未走门户浏览器授权。
3. 启动本 worktree 桌面开发版。

## 身份夹具

生成方式：随机 16 字节 hex，前缀 `agx-pat-`；哈希为完整明文 SHA256 hex。

| 角色 | user_id | 角色权限 | PAT scopes | token_hash 前 12 位 |
| --- | --- | --- | --- | --- |
| 申请人 | `01PROD02EMP000000000000001` | 仅 `workspace:chat` | `workspace:chat`、`desktop:managed`、`mcp:*` | `3422173806ce` |
| 批准人 | `01J00000000000000000000004` | 种子超管 `*` | `workspace:chat`、`desktop:managed`、`mcp:*` | `a53b4ab8740d` |

访问规则：`demo/echo`，`require_approval`，`allow_self_approve=false`，`status=published`。

## GUI 逐步动作与结果

操作方式：计算机控制读取窗口树并点击控件。每步均在 Near 窗口内完成。窗口当时被其他窗口遮挡，截图仍取自该 Near 窗口。

### GUI-1 打开收件箱

- 动作：点击侧栏「待审批」。
- 结果：弹出层出现「企业调用」、`demo/echo`、「等待批准」、拒绝、批准。
- 截图：`01-inbox-badge.png`、`02-inbox-list.png`。

### GUI-2 查看详情

- 动作：点击 `demo/echo`。
- 结果：展开「审批详情」、参数摘要全文、过期时间。
- 截图：`03-ticket-detail.png`。

### GUI-3 拒绝

- 第一次动作：点击「拒绝」。界面变为「没有等待你决定的操作」，但随后查库仍为 pending。该次点击未形成可核对的落库结果，不记通过。
- 诊断：本地代理 `POST` 拒绝成功，说明链路可用。该诊断不记 GUI 通过。
- 重做：申请人再次调用开出新单 `ff1a3b003f268c996107c8fee7`。界面再次出现待审批。动作：点击「拒绝」。
- 结果：库内 `rejected`，`approver_id=01J00000000000000000000004`。申请人带该 ticket 重试返回 `approval ticket is not usable`。
- 截图：`05-after-reject.png`。该图在窗口遮挡下复用了点击前画面，拒绝结果以控件点击记录和库内状态为准。

### GUI-4 批准

- 申请人以参数 `prod02-approve` 再次调用，开出 `0ed957ec3db88892a4d9b96349`。
- 动作：打开收件箱，点击「批准」。
- 结果：库内 `approved`。申请人带 ticket 以相同参数重试，返回文本 `prod02-approve`，`consumed_at` 已写入。
- 截图：`04-after-approve.png`。批准后收件箱按钮消失。

## 截图索引

目录：`docs/verification/2027-01-02-production-hardening/prod-02-evidence/`。共 5 张，均检查无令牌明文。

| 文件 | 步骤 | 画面要点 |
| --- | --- | --- |
| `01-inbox-badge.png` | GUI-1 | 侧栏待审批角标 |
| `02-inbox-list.png` | GUI-1 | 企业调用、`demo/echo`、拒绝 / 批准 |
| `03-ticket-detail.png` | GUI-2 | 参数摘要与过期时间 |
| `04-after-approve.png` | GUI-4 | 批准后待审批入口消失 |
| `05-after-reject.png` | GUI-3 | 拒绝后的窗口；遮挡导致画面可能滞后 |

## 测试命令

```bash
cd /Users/damon/myWork/agx-prod2-desktop
/opt/miniconda3/bin/python -m pytest tests/test_enterprise_approval_routes.py --override-ini addopts= -q
cd desktop && npx vitest run src/components/ApprovalInbox.test.tsx src/components/ApprovalInbox.enterprise.test.tsx
cd ../enterprise/apps/admin-console && npx vitest run src/lib/__tests__/approval-tickets-desktop-filter.test.ts src/app/api/internal/desktop/approval-tickets
cd ../gateway && go test ./internal/approval/... ./internal/mcphost/... ./internal/authz/... -count=1
```

撰写本记录前：Python 5 passed；桌面 2 files / 13 tests passed；管理台 3 files / 8 tests passed；网关三包 ok。

## 偏离及遗留

- 第一次 GUI 拒绝点击未落库，已重做并通过。
- 批准与拒绝后的截图受窗口遮挡影响，可能滞后；关键结论同时核对了控件树、数据库状态和调用方返回。
- 本次登录是写入 PAT，不是门户设备授权。
- 为取证又开出并拒绝了一张工单 `d5239b67b5c92a1f7bd5e0d46e`。
- 未改审批单状态机与个人模式审批。

## 清理

验收记录撰写后执行：停本包桌面、serve、网关、管理台；删除 `agw-prod-pg2`；删除本包 node_modules 软链；还原 `config.yaml`、`serve.port`、`serve.token`。不停止其他验收包进程。

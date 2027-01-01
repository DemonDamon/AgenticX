# ACC-04 桌面端边节点共享 GUI 实机验收

核对日期：2027-01-01。分支 `feat/acc04-gui-acceptance`。起点提交 `9fb947000cd91c209cca036e33b675c100a7ef56`。

本包用真实桌面开发版窗口和计算机控制点击完成界面验收。协议层结论沿用 ACC-03；本包不把接口探测写成 GUI 通过。界面上真正点过的步骤才记通过。明文令牌只放在本机 `/tmp/agx-acc04-secrets/`，不入库、不写入本记录、不出现在截图中。

## 结论表

| 项 | 结果 | 证据摘要 |
| --- | --- | --- |
| 后端 PG / 迁移 / 网关 | 通过 | 容器 `agw-acc-pg3`，端口 15533。`db:migrate` 退出码 0，journal 102 行。网关 `127.0.0.1:18093`，`/healthz` 与 `/readyz` HTTP 200。 |
| PAT 夹具 | 通过 | 员工 connect 返回 SSE `hello`；同事 connect HTTP 403，`desktop:managed required`。记录只保留哈希前缀。 |
| 登录路径 | 通过 | 写入本机企业 PAT 后，设置 → 用户账号显示企业账号「当前已登录」，门户 `http://127.0.0.1:18093`。侧栏出现「企业 Worker」。 |
| GUI-1 打开边节点页 | 通过 | 设置 → 企业 Worker。共享开关关闭，文案「未连接」。截图 `01`。 |
| GUI-2 启用共享 | 部分通过 | 点击「向企业共享本机工具」后开关打开，文案变为「已连接到企业」。库内本机 device 为 `online`。截图 `02`。 |
| GUI-2 勾选本机工具 | 失败（界面缺陷） | 实景没有工具勾选控件，只有「尚未选择要共享的本机工具」。无法登记示例工具。截图 `02`、`03`。 |
| GUI-2 改有效期 | 失败（界面缺陷） | 实景只有只读文案「有效期：默认 8 小时」，没有输入控件。截图 `02`、`03`。 |
| GUI-2 调用范围 | 通过 | 下拉从「仅自己」改为「本部门」并落盘。截图 `03`。 |
| GUI-3 同事调用已登记工具 | 未做 | 前置失败：界面无法登记工具，`enterprise_edge_shares` 0 行。同事 registry 只有 `demo`、`catalog`，无 `edg-`。 |
| GUI-4 写工具确认 | 未做 | 前置失败：没有已登记写工具，界面未出现待确认条，批准/拒绝按钮未出现，故未点击。 |
| GUI-5 断开共享 | 通过 | 点击「断开共享」后开关关闭，文案「未连接」。库内 device `offline`。同事访问不存在的边节点入口 HTTP 404，`mcp:server_not_found`。截图 `04`。 |
| GUI-6 重新启用 | 通过 | 再次打开共享开关后文案回到「已连接到企业」，device 再次 `online`。截图 `05`。 |
| 配置还原 | 通过 | 验收结束后 `~/.agenticx/config.yaml` 与备份逐字节语义一致：`enterprise.enabled` 为空，token 为空，`base_url` 回到 `http://127.0.0.1:3000`。 |

未把替身单测或 curl 结果写成 GUI 通过。

## 环境

| 角色 | 值 |
| --- | --- |
| 工作目录 | `/Users/damon/myWork/agx-acc4-gui` |
| PG 容器 / 端口 | `agw-acc-pg3` / 15533 |
| 镜像 | `postgres:16-alpine`（本机已有，未拉新镜像） |
| 迁移方法 | `enterprise/packages/db-schema` 的 `pnpm --filter @agenticx/db-schema db:migrate` |
| 网关 | `127.0.0.1:18093` |
| 非缺省开关 | `GATEWAY_MCP_HOSTING=on`，`GATEWAY_EDGE_NODE=enforce`，`GATEWAY_HTTP_ADDR=127.0.0.1:18093` |
| 桌面 | 本 worktree `desktop/` 开发版，Vite `5713`，窗口标题 Near |
| Studio | 本 worktree 后端，验收当时端口 61406 |
| 本机访问 | `curl --noproxy '*'` |

迁移前临时软链了主仓 `enterprise/node_modules` 与 `enterprise/packages/db-schema/node_modules`。桌面按任务要求软链了主仓 `desktop/node_modules`。验收结束后上述软链均已删除。

第一次用普通后台方式拉起的网关在启动 shell 退出后消失，边节点一度 `All connection attempts failed`。改为保持网关进程后，界面显示「已连接到企业」。该中断记在环境准备，不记为界面通过。

把 `enterprise.base_url` 指到本次网关后，Worker 任务领取接口返回 404：`Client error '404 Not Found' for url 'http://127.0.0.1:18093/api/desktop/worker/tasks/claim'`。这是 Worker 心跳路径，不是边节点开关本身。

## 登录路径

1. 备份 `~/.agenticx/config.yaml` 到 `/tmp/agx-acc04-config.yaml.bak`。
2. 写入 `enterprise.enabled=true`、员工本人 PAT、`enterprise.base_url=http://127.0.0.1:18093`。未走门户浏览器授权。
3. 启动本 worktree 桌面开发版。
4. 点击侧栏「设置」。
5. 点击「用户账号」：企业账号显示「当前已登录」，门户为本次网关地址，按钮为「退出企业账号」。截图 `06`（裁切企业账号区块，不含令牌）。
6. 点击「企业 Worker」进入边节点页。

桌面是否展示「企业 Worker」取决于本机是否已有企业 PAT。本次用写入配置模拟已登录，没有点击「登录企业账号」走浏览器授权。

## 身份夹具

生成方式：随机 16 字节 hex，前缀按网关 PAT 格式拼接；哈希与 `hashPAT` 相同，对完整明文做 SHA256 再 hex。

| 角色 | user_id | dept_id | scopes | token_hash 前 12 位 |
| --- | --- | --- | --- | --- |
| 员工本人 | `01ACC04OWNER0000000000001` | `01ACC04DEPT00000000000001` | `workspace:chat`、`desktop:managed`、`mcp:*` | `0d2a24ef9832` |
| 同事 | `01ACC04COLLEG000000000001` | 同上 | `workspace:chat`、`mcp:*` | `64126922aa4c` |

租户行 `01ACC04TENANT000000000001`。INSERT 列：`tenant_id, user_id, dept_id, name, token_hash, token_prefix, scopes, status, created_by`。

## GUI 逐步动作与结果

操作方式：计算机控制读取窗口树并点击控件。每步均在 Near 窗口内完成。

### GUI-1 打开设置与边节点页

- 动作：点击「设置」→「用户账号」→「企业 Worker」。
- 登录：企业账号「当前已登录」。
- 连接：共享开关关闭，「未连接」。
- 当时 Worker 最近错误为 `All connection attempts failed`（网关进程已不在，见环境节）。
- 结果：通过。截图 `01-worker-page-before-share.png`。

### GUI-2 启用共享，并核对待查控件

- 动作：点击「向企业共享本机工具」开关。
- 结果：开关打开。网关恢复后，界面刷新为「已连接到企业」。Studio 状态 `enabled=true`、`connected=true`。库内 `near-09579b49499840fb86771f24e148441e` 为 `online`。
- 必查项 1，勾选本机工具：界面无复选框、无工具列表、无登记按钮。可见文案是说明里的「只上传你勾选的工具名称和调用结果」，以及「尚未选择要共享的本机工具」。辅助树里边节点区域只有共享开关、范围下拉、断开按钮。
- 必查项 2，改有效期：界面无输入框、无日期控件。只有「有效期：默认 8 小时」。
- 随后把「允许谁调用」改为「本部门」，界面回显「本部门」，配置写入 `caller_scope=department`。
- 登记示例工具：做不到，记界面缺陷。未改配置文件冒充登记。
- 截图：`02-share-on-connected-missing-controls.png`、`03-scope-department-no-tool-picker.png`。

### GUI-3 同事调用已登记工具

- 跳过。原因：GUI-2 无法登记工具，前置失败。
- 旁证（不是 GUI 通过）：同事 `GET /mcp/registry` HTTP 200，servers 为 `demo`、`catalog`，没有 `edg-` 服务；`enterprise_edge_shares` 0 行。

### GUI-4 写类工具确认

- 跳过。原因：没有已登记写工具，同事无法发起写调用，界面没有「有一项写操作需要确认」，批准/拒绝按钮未出现。
- 未在界面上点过批准或拒绝，本步不得写通过。

### GUI-5 关闭共享 / 断开

- 动作：点击「断开共享」。
- 结果：开关关闭，文案「未连接」。配置 `enterprise.edge.enabled=false`。库内该 device `offline`。
- 命令行：同事再访问边节点 MCP 入口（当时没有 hosted share，使用不存在的 `edg-` 名）HTTP 404，正文 `mcp:server_not_found`。registry 仍无 `edg-`。
- 截图：`04-disconnected.png`。

### GUI-6 重新启用

- 动作：再次点击「向企业共享本机工具」开关。
- 结果：开关打开，文案「已连接到企业」，范围仍为「本部门」，仍显示「尚未选择要共享的本机工具」。device 再次 `online`。
- 截图：`05-reenabled-reconnected.png`。

## 截图索引

目录：`docs/verification/2027-01-01-gateway-live-acceptance/acc-04-gui-evidence/`。共 6 张，均检查无令牌明文。

| 文件 | 步骤 | 画面要点 |
| --- | --- | --- |
| `01-worker-page-before-share.png` | GUI-1 | 企业 Worker 页；共享关闭；未连接；无工具勾选；有效期只读 |
| `02-share-on-connected-missing-controls.png` | GUI-2 | 共享打开；已连接到企业；仍无工具勾选和有效期输入 |
| `03-scope-department-no-tool-picker.png` | GUI-2 | 范围为本部门；仍显示尚未选择要共享的本机工具 |
| `04-disconnected.png` | GUI-5 | 点击断开后开关关闭；未连接 |
| `05-reenabled-reconnected.png` | GUI-6 | 重新打开后已连接到企业 |
| `06-account-enterprise-logged-in.png` | 登录路径 | 企业账号当前已登录，门户为本次网关 |

## 界面缺陷清单

1. **缺少「勾选本机工具」控件。** 文案要求勾选后才上传工具名，但页面不能列出或勾选本机 MCP 工具，因此无法从界面登记共享。对应代码：`EnterpriseWorkerPanel.tsx` 只渲染共享开关、范围下拉、只读有效期、shares 名称列表和断开按钮。
2. **缺少有效期输入控件。** 页面只展示「默认 8 小时」或已有 `expiresAt` 字符串，不能改有效期。后端 `PUT /api/enterprise-edge/share` 接受 `expires_at`，界面没有入口。
3. **因此无法完成「保存后显示已共享状态」。** shares 列表在空态停留在「尚未选择要共享的本机工具」。

上述缺口要补工具发现、勾选、有效期编辑和 shares 提交，超出「可直接修复的界面小缺陷」。本包只记录，不改代码。

## 未做项及原因

| 项 | 原因 |
| --- | --- |
| 门户浏览器授权登录 | 任务要求写入本机 PAT 作为登录夹具；界面据此显示已登录。未点「登录企业账号」。 |
| 登记示例工具并保存已共享状态 | 界面无勾选控件。 |
| 修改有效期 | 界面无输入控件。 |
| 同事调用已登记只读工具 | 前置登记失败。 |
| 写工具批准一次、拒绝一次 | 前置登记失败，待确认条未出现。 |
| 断开后同事调用「刚才那条已登记工具」 | 从未登记成功；断开后仅能验证边节点入口不可发现。 |
| 代码修复 | 缺口不是最小文案或开关修复，本包不改产品代码。 |

## 清理

2027-01-01 验收结束后已执行：

- 桌面开发版、Vite、本 worktree 的 Studio 后端已停，5713 空闲。
- 网关已停，18093 空闲。
- `docker rm -f agw-acc-pg3`，容器已删除，15533 空闲。
- 已删除 `desktop/node_modules`、`enterprise/node_modules`、`enterprise/packages/db-schema/node_modules` 软链，以及本 worktree 临时 `.venv` 包装。
- 已还原 `~/.agenticx/config.yaml` 备份。还原后 `enterprise.enabled` 为空，token 为空，`base_url=http://127.0.0.1:3000`，无 `enterprise.edge`。
- `~/.agenticx/mcp.json` 与验收前备份一致。
- `serve.port` 回到验收前的 `58648`。
- 未改会话与分身数据。

## 遗留

- 边节点共享的工具勾选和有效期编辑仍缺界面，GUI 无法完成登记、同事调用和写确认。
- 本次登录是写入 PAT，不是门户设备授权。
- Worker 任务领取在网关 base_url 下 404，与边节点开关分开，本包未修。

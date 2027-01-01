# ACC-05 桌面端边节点共享控件补齐与 GUI 复验

核对日期：2027-01-01。分支 `feat/acc05-edge-panel-controls`。起点提交 `85164038579709613413aa72e333285dd2cc3e1d`。

本包补齐企业 Worker 页缺失的本机工具勾选和有效期输入，再用真实桌面开发版窗口和计算机控制点击复验：登记 → 同事调用 → 写确认 → 断开失效。协议层结论沿用 ACC-03。界面上真正点过的步骤才记通过。明文令牌只放在本机 `/tmp/agx-acc05-secrets/`，不入库、不写入本记录、不出现在截图中。

## 结论表

| 项 | 结果 | 证据摘要 |
| --- | --- | --- |
| 后端 PG / 迁移 / 网关 | 通过 | 容器 `agx-acc5-pg`，端口 15534。`db:migrate` 退出码 0，journal 102 行。网关 `127.0.0.1:18095`，`/healthz` 与 `/readyz` HTTP 200。 |
| PAT 夹具 | 通过 | 员工 connect 返回 SSE `hello`；同事 connect HTTP 403，`desktop:managed required`。记录只保留哈希前缀。 |
| 登录路径 | 通过 | 写入本机企业 PAT 后，设置 → 用户账号显示「当前已登录」，门户 `http://127.0.0.1:18095`。侧栏出现「企业 Worker」。 |
| GUI-1 打开边节点页 | 通过 | 设置 → 企业 Worker。可见工具勾选列表、有效期小时输入、保存共享。截图 `01`。 |
| GUI-2 启用共享并连接 | 通过 | 共享开关打开后文案「已连接到企业」。库内本机 device 为 `online`。 |
| GUI-2 勾选本机工具 | 通过 | 勾选 `echo`、`write_echo`。截图 `02`。 |
| GUI-2 改有效期 | 通过 | 小时输入改为 4 并保存后，界面有效期变为 `2027-01-01T06:57:22Z`。截图 `03`。 |
| GUI-2 调用范围 | 通过 | 下拉改为「本部门」并落盘 `caller_scope=department`。 |
| GUI-2 保存后显示已登记 | 通过 | 共享列表出现 `acc05-edge-echo`。库内 shares 1 行，hosted_name `edg-d27d2f56617b86fa`。截图 `04`。 |
| GUI-3 同事调用已登记只读工具 | 通过 | 同事 PAT 经网关 `tools/call` `echo`，返回文本含 `acc05-ping`。stdio 日志有对应行。 |
| GUI-4 写工具批准 | 通过 | 同事调用 `write_echo` 后界面出现「有一项写操作需要确认」。点击「批准」后返回含 `wrote:acc05-write`，日志出现 `write_echo`。截图 `05`。 |
| GUI-4 写工具拒绝 | 通过 | 再次发起写调用，界面再次出现确认条，点击「拒绝」。返回 `edge:confirm_denied`，日志无 `acc05-reject`。 |
| GUI-5 断开共享 | 通过 | 点击「断开共享」后开关关闭，文案「未连接」。库内 device `offline`。同事再调用 `echo` 得到 `mcp:server_not_found`，registry 不再列出该 `edg-`。截图 `06`。 |
| 配置还原 | 验收记录撰写时尚未执行；清理步骤见文末，提交后执行。 |  |

未把替身单测或 curl 结果写成 GUI 通过。同事调用、断开后失败属于命令行核对，界面步骤仍以真实点击为准。

## 发现来源

边节点启动本机工具的既有路径是 `EnterpriseEdgeNode._ensure_stdio_clients`：读取 `agx_home()/mcp.json` 的 `mcpServers`，只接受带 `command` 且无 `url` 的 stdio 条目。本包发现接口沿用同一来源，对每个 stdio 服务做 MCP `tools/list`，状态接口只返回 `name`、`write`、`local_name`。界面与登记请求都不出现 command、args、env、cwd 或本机路径。

验收时先把 `mcp.json` 收成只含 echo 夹具。桌面启动后该文件被产品逻辑补入了已配置的 `firecrawl` stdio 服务，因此列表同时出现 echo 夹具工具和 firecrawl 工具。复验只勾选 `echo` 与 `write_echo`。

## 环境

| 角色 | 值 |
| --- | --- |
| 工作目录 | `/Users/damon/myWork/agx-acc5-guifix` |
| PG 容器 / 端口 | `agx-acc5-pg` / 15534 |
| 镜像 | `postgres:16-alpine`（本机已有，未拉新镜像） |
| 迁移方法 | `enterprise/packages/db-schema` 的 `pnpm --filter @agenticx/db-schema db:migrate` |
| 网关 | `127.0.0.1:18095` |
| 非缺省开关 | `GATEWAY_MCP_HOSTING=on`，`GATEWAY_EDGE_NODE=enforce`，`GATEWAY_HTTP_ADDR=127.0.0.1:18095` |
| 桌面 | 本 worktree `desktop/` 开发版，Vite `5713`，窗口标题 Near |
| Studio | 本 worktree 后端，验收当时端口 62749 |
| 本机访问 | `curl --noproxy '*'`；桌面进程设置 `NO_PROXY=127.0.0.1,localhost,::1` |

迁移前临时软链了主仓 `enterprise/node_modules` 与 `enterprise/packages/db-schema/node_modules`。桌面按任务要求软链了主仓 `desktop/node_modules`。本机 `agx` 可编辑安装指向主仓，因此用本 worktree `.venv/bin/agx` 包装，保证 Studio 加载本分支代码。

第一次用普通后台方式拉起的网关在启动 shell 退出后消失，边节点 `All connection attempts failed`。改为保持网关进程，并让桌面绕过本机代理访问回环地址后，界面显示「已连接到企业」。该中断记在环境准备，不记为界面通过。

把 `enterprise.base_url` 指到本次网关后，Worker 任务领取接口返回 404。这是 Worker 心跳路径，不是边节点开关本身。

## 登录路径

1. 备份 `~/.agenticx/config.yaml`、`mcp.json`、`serve.port`、`serve.token` 到 `/tmp/agx-acc05-*.bak`。
2. 写入 `enterprise.enabled=true`、员工本人 PAT、`enterprise.base_url=http://127.0.0.1:18095`。未走门户浏览器授权。
3. 启动本 worktree 桌面开发版。
4. 点击侧栏「设置」。
5. 点击「用户账号」：企业账号显示「当前已登录」，门户为本次网关地址。
6. 点击「企业 Worker」进入边节点页。

桌面是否展示「企业 Worker」取决于本机是否已有企业 PAT。本次用写入配置模拟已登录，没有点击「登录企业账号」走浏览器授权。

## 身份夹具

生成方式：随机 16 字节 hex，前缀按网关 PAT 格式拼接；哈希与 `hashPAT` 相同，对完整明文做 SHA256 再 hex。

| 角色 | user_id | dept_id | scopes | token_hash 前 12 位 |
| --- | --- | --- | --- | --- |
| 员工本人 | `01ACC05OWNER0000000000001` | `01ACC05DEPT00000000000001` | `workspace:chat`、`desktop:managed`、`mcp:*` | `238fc57fb497` |
| 同事 | `01ACC05COLLEG000000000001` | 同上 | `workspace:chat`、`mcp:*` | `b66d9b38d734` |

租户行 `01ACC05TENANT000000000001`。INSERT 列：`tenant_id, user_id, dept_id, name, token_hash, token_prefix, scopes, status, created_by`。

## GUI 逐步动作与结果

操作方式：计算机控制读取窗口树并点击控件。每步均在 Near 窗口内完成。

### GUI-1 打开设置与边节点页

- 动作：点击「设置」→「用户账号」→「企业 Worker」。
- 登录：企业账号「当前已登录」。
- 连接：共享开关随后打开前，页上已出现「本机工具」列表、「有效期（小时）」输入和「保存共享」。
- 结果：通过。截图 `01-tool-picker-and-hours.png`。

### GUI-2 启用共享、勾选工具、改有效期并保存

- 动作：点击「向企业共享本机工具」开关。
- 结果：开关打开。网关保持运行且本机回环绕过代理后，界面刷新为「已连接到企业」。
- 动作：将「允许谁调用」改为「本部门」。
- 动作：勾选 `echo`、`write_echo`；将有效期小时改为 `4`；点击「保存共享」。
- 结果：界面有效期显示 `2027-01-01T06:57:22Z`，共享列表出现 `acc05-edge-echo`。Studio 状态 `expires_at` 与库内 shares 一致，`caller_scope=department`，tools 为 `echo`、`write_echo`。
- 截图：`02-checked-tools-expiry-4h.png`、`03-saved-expiry-updated.png`、`04-registered-share-listed.png`。

### GUI-3 同事调用已登记只读工具

- 命令行：同事 PAT `GET /mcp/registry` 出现 `edg-d27d2f56617b86fa`。`tools/call` `echo` 返回文本含 `acc05-ping`。
- 本步是登记成功后的调用核对，不是界面点击项。前置 GUI-2 已在界面完成。

### GUI-4 写类工具确认

- 命令行：同事带 `Idempotency-Key` 调用 `write_echo`。
- 界面：出现「有一项写操作需要确认」、批准、拒绝。截图 `05-write-confirm-pending.png`。confirm 前 stdio 日志无 `write_echo`。
- 动作：点击「批准」。
- 结果：调用返回含 `wrote:acc05-write`，日志出现 `write_echo acc05-write`。
- 再次发起写调用，界面再次出现确认条。动作：点击「拒绝」。
- 结果：返回 `edge:confirm_denied`，日志无 `acc05-reject`。

### GUI-5 关闭共享 / 断开

- 动作：点击「断开共享」。
- 结果：开关关闭，文案「未连接」。配置 `enterprise.edge.enabled=false`。库内该 device `offline`。
- 命令行：同事再 `tools/call` `echo` 得到 `mcp:server_not_found`；registry 不再列出该 `edg-`。stdio 日志无断开后的 echo。
- 截图：`06-disconnected.png`。

## 截图索引

目录：`docs/verification/2027-01-01-gateway-live-acceptance/acc-05-gui-evidence/`。共 6 张，均检查无令牌明文。

| 文件 | 步骤 | 画面要点 |
| --- | --- | --- |
| `01-tool-picker-and-hours.png` | GUI-1 | 本机工具勾选列表；有效期小时输入；保存共享 |
| `02-checked-tools-expiry-4h.png` | GUI-2 | `echo`、`write_echo` 已勾选；小时为 4 |
| `03-saved-expiry-updated.png` | GUI-2 | 保存后有效期显示 `2027-01-01T06:57:22Z` |
| `04-registered-share-listed.png` | GUI-2 | 共享列表出现 `acc05-edge-echo` |
| `05-write-confirm-pending.png` | GUI-4 | 写操作确认条，批准 / 拒绝 |
| `06-disconnected.png` | GUI-5 | 断开后开关关闭；未连接 |

## 测试命令

```bash
/opt/miniconda3/bin/python -m pytest tests/test_enterprise_edge_share_controls.py tests/test_enterprise_edge_node.py --override-ini addopts= -q
cd desktop && npx vitest run src/components/settings/enterprise/enterprise-edge-status.test.ts src/components/settings/enterprise/EnterpriseWorkerPanel.test.tsx
```

撰写本记录时：Python 12 passed；桌面 2 files / 9 tests passed。

## 未做项及原因

| 项 | 原因 |
| --- | --- |
| 门户浏览器授权登录 | 任务要求写入本机 PAT 作为登录夹具；界面据此显示已登录。未点「登录企业账号」。 |
| 代码改网关或协议语义 | 任务明确禁止。本包只补桌面控件与本地状态/登记写回。 |

## 清理

提交完成后执行，并在最终回复中核对：

- 停桌面开发版、Studio、网关。
- `docker rm -f agx-acc5-pg`。
- 删除 `desktop/node_modules`、`enterprise/node_modules`、`enterprise/packages/db-schema/node_modules` 软链，以及本 worktree 临时 `.venv` 包装。
- 还原 `~/.agenticx/config.yaml`、`mcp.json`、`serve.port`、`serve.token`。

## 遗留

- Worker 任务领取在网关 base_url 下 404，与边节点开关分开，本包未修。
- 本次登录是写入 PAT，不是门户设备授权。
- 发现列表会包含本机已配置的其它 stdio 服务；验收时桌面把 `firecrawl` 补进了 `mcp.json`。
- 本机若开启系统代理，边节点访问回环网关需要 `NO_PROXY` 或等价绕过，否则会出现 `All connection attempts failed`。

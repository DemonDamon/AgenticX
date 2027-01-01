# 企业桌面联动产品演示

核对日期：2027-01-01。分支 `feat/prod06-linkage-demo`。起点提交 `e8b3cdee61ffbb15f449c031d06e40311ff4e4ec`。

本包在真实管理台、门户、网关和 Near 开发版窗口上走完写类工具批准链路，并制成带神经旁白、硬字幕和蓝色焦点框的演示视频。界面上真正操作过的步骤才记通过。明文令牌和密码不入库、不写入本记录。

## 成片

| 项 | 值 |
| --- | --- |
| 视频 | `docs/verification/2027-01-02-production-hardening/product-demo/enterprise-linkage-demo.mp4` |
| 字幕 | `docs/verification/2027-01-02-production-hardening/product-demo/enterprise-linkage-demo.srt` |
| 时长 | 96.0 秒 |
| 大小 | 约 1.5 MB |
| 旁白 | `zh-CN-XiaoxiaoNeural`，语速 `+8%` |
| 画面 | 网页 1600×1000；桌面计算机控制截图 1280×800，统一画布时按比例缩放 |
| 焦点框 | 每段一个 2px 蓝色框，无页面 CSS 缩放 |
| 原始帧与坐标 | `steps/`、`steps/focal.json` |

## 环境

| 角色 | 值 |
| --- | --- |
| 工作目录 | `/Users/damon/myWork/agx-prod6-video` |
| PG 容器 / 端口 | `agw-prod6-pg` / 15666 |
| Redis 容器 / 端口 | `agw-prod6-redis` / 16380 |
| 管理台 | `http://localhost:33001` |
| 门户 | `http://localhost:33000` |
| 网关 | `http://127.0.0.1:18086` |
| 假上游 | `http://127.0.0.1:18087/v1`，OpenAI 兼容夹具，不调用真实模型 |
| 桌面 | 本 worktree 开发版，Vite `5713` |
| 登录 | 管理台与门户使用仓库开发态账号机制；密码来自本 worktree 本地环境文件，不写入本记录 |
| 本机访问 | `curl --noproxy '*'`；桌面进程设置 `NO_PROXY` |

迁移与种子：空库执行 `db:migrate` 与 `db:seed`。管理台登记演示厂商，模型 id 为 `demo-fixture/demo-chat`。网关打开 `GATEWAY_MCP_HOSTING=on`、`GATEWAY_EDGE_NODE=enforce`、`GATEWAY_ACCESS_RULES_MODE=enforce`。

桌面登录采用写入本机企业 PAT 夹具，门户地址指向本次网关。边节点本机工具使用既有 `echo` / `write_echo` stdio 夹具。

访问规则：

- 允许 `demo-fixture/demo-chat`
- 允许 `edg-6a4ddc78825b2499/echo`
- 写类工具 `edg-6a4ddc78825b2499/write_echo` 为 `require_approval`，在管理台页面点击发布

发布后默认拒绝生效，因此先发布允许规则，再在镜头前发布写类批准规则。规则通过管理台页面发布，不是只改数据库。

## 步骤表

| 步 | 操作 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | 管理台打开访问规则页，展示写类工具需批准规则并点击发布 | 通过 | `steps/01-admin-access-rules.png`、`steps/01b-admin-rule-published.png`。页面出现「已发布」。 |
| 2 | 桌面打开企业 Worker，开启共享，勾选 `echo` / `write_echo`，有效期改为 4 小时并保存 | 通过 | `steps/02a-desktop-share-on.png`、`steps/02-desktop-share-saved-cu.png`。界面显示已连接，共享列表出现 `prod6-edge-echo`。 |
| 3 | 员工登录门户；写类调用返回待批准 | 通过（调用走网关，状态在门户审批页展示） | `steps/03-portal-pending.png`。门户聊天页本身不能发起 MCP 工具调用，员工身份经网关发起 `write_echo`，门户 `/approvals` 显示「等待批准」。 |
| 4 | 桌面待审批收件箱出现该单，打开详情并批准 | 通过 | `steps/04a-desktop-inbox-cu.png`、`steps/04b-desktop-ticket-detail-cu.png`。库内状态变为 approved。 |
| 5 | 同一调用继续并返回工具结果 | 通过 | 批准后调用继续；桌面出现写操作确认并再次批准。网关返回文本含 `wrote:prod6-result`。门户审批页显示 approved。`steps/05a-desktop-write-confirm-cu.png`、`steps/05-portal-approved.png`。 |
| 6 | 管理台打开审计，查看这条链的选模与工具调用 | 部分完成 | `steps/06b-admin-audit-mcp-detail.png` 列出 `chat_call` / `demo-chat` 与 `mcp_tool_call` / `write_echo`。详情抽屉和选模页在复拍时管理台登录失败，未能再次打开。 |

未把未点开的审计详情写成通过。

## 未覆盖项

- 门户聊天不能直接发起 MCP 写调用，第 3 步的调用走员工身份的网关链路，待批准状态在门户审批页核对。
- 写类工具在访问规则批准之后，边节点仍要求桌面再确认一次，第 5 步包含这次确认。
- 审计详情抽屉、规则命中字段和选模决策页未在成片复拍中打开。列表已能看到选模对应的 `chat_call` 与工具调用 `mcp_tool_call`。
- 桌面窗口当时被遮挡，计算机控制截图与窗口编号截取同时保留；成片使用计算机控制画布。
- 桌面焦点框坐标来自 1280×800 截图目视定位，网页焦点框坐标来自 Playwright `boundingBox`。

## 自检

- 成片 96 秒，落在 90–150 秒；体积约 1.5 MB，落在 1–4 MB。
- 抽帧检查焦点框蓝色像素、字幕带对比度和画面未裁切。
- 旁白按 16 秒一段对齐，每段前半有语音、后半留操作画面。

## 清理

提交完成后执行：停本包桌面、管理台、门户、网关、假上游；删除 `agw-prod6-pg` 与 `agw-prod6-redis`；删除本包 node_modules 软链和临时 `.venv`；还原 `~/.agenticx/config.yaml`、`mcp.json`、`serve.port`、`serve.token`。

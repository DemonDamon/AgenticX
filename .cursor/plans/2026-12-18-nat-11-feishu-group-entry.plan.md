# Near 团队能力补齐 11：飞书群绑定入口

Planned-with: GLM-5.4
Suggested-Impl-Model: GLM-5.4
Plan-Kind: sub
Parent-Plan: 2026-12-18-near-agent-team-master

**起草时核对过的仓库状态：** 分支 `feat/near-agent-team`，HEAD `0eb8e8e7a`（起草开始时为 `fe0a67347`，起草期间主会话提交了 nat-08，`desktop/electron/main.ts` 的行号已按新 HEAD 复核），2026-12-18。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

团队创建者可以在 Studio 里把一个团队与一个飞书群登记为一条绑定（登记、列出、查询、解除），并能为每条绑定查到「绑定的当前状态」和「绑定流程最近一次运行的进展卡数据」；全部结果只落在团队目录与 nat-06 的运行记录上，不发送任何飞书消息，不处理任何飞书入站消息。

## 2. 根因与证据

对应主规划差距 G8（团队与飞书群没有绑定，群里没有团队助理入口），实现冻结契约 C-08 中「首版只做绑定与状态查询 API，不新造消息协议」界定的部分。

### 2.1 已落地的团队后端

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 团队目录解析：`def _teams_root() -> Path: return lazy_home_path(__name__, "TEAMS_ROOT", "teams")`；团队 id 白名单 `_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")`；操作者规范化 `def _normalize_actor(actor: Any) -> str`，缺省 `DEFAULT_ACTOR = "local-owner"` | `agenticx/team/registry.py` | 28-29、33-35、49-53 |
| 错误类：`class TeamRegistryError(Exception): code = "team_error"`、`TeamNotFoundError`（`team_not_found`）、`TeamPermissionDeniedError`（`mentor_permission_denied`）、`TeamValidationError`（`invalid_team_payload`） | `agenticx/team/registry.py` | 134-159 |
| 原子写：`def _atomic_write_text(path: Path, text: str) -> None`（临时文件加 `os.replace`）；团队目录 `def _team_dir(self, team_id: str) -> Path \| None`；团队必须存在 `def _require_team(self, team_id: str) -> Team` | `agenticx/team/registry.py` | 331-341、353-356、435-439 |
| 文件损坏的既有口径：`_read_members` 解析失败或形状不对时 `raise TeamRegistryError("team_storage_corrupt")`；检查顺序的既有口径：`update_team` 先 `_require_team`、再 `if actor != team.created_by: raise TeamPermissionDeniedError`、最后才检查未知字段 | `agenticx/team/registry.py`：`_read_members`、`update_team` | 404-419、506-520 |
| 团队删除是整目录删除 `shutil.rmtree(team_dir)` | `agenticx/team/registry.py`：`delete_team` | 545-552 |
| 路由写法：`def team_space_enabled() -> bool:`（读 `AGX_TEAM_SPACE`）、`def _resolve_actor(payload: dict \| None, query_actor: str \| None) -> str:`、`def _team_http_error(exc: TeamRegistryError) -> HTTPException`（`TeamValidationError` 转 422 且 `detail` 是消息文本；未知子类落到 400）、`def register_team_routes(app: FastAPI, *, registry: TeamRegistry, check_token: Callable[[Optional[str]], None]) -> None:`；每个处理函数第一句 `check_token(x_agx_desktop_token)`，形参 `x_agx_desktop_token: str \| None = Header(default=None)` | `agenticx/studio/team_routes.py` | 39-41、44-51、54-75、78-84、94-109 |
| 注册点与令牌：`def _check_token(x_agx_desktop_token: str \| None) -> None:`；`if team_space_enabled():` 分支内 `app.state.team_registry = team_registry` 与 `register_team_routes(app, registry=team_registry, check_token=_check_token)` | `agenticx/studio/server.py` | 2457-2461、2505-2512 |
| 运行记录契约（nat-06 规划 4.1、5.3；起草收尾时工作区里已有 nat-06 未提交的实现 `agenticx/flow/store.py`、`agenticx/studio/flow_routes.py`，下列签名与规划一致）：`FlowStore(registry)`，`list_runs(self, team_id: str, flow_id: Optional[str] = None) -> List[FlowRun]`（只读 `<root>/<team_id>/flow_runs/*.json`，按 `created_at` 倒序再按 `run_id`）、`get_flow(self, team_id: str, flow_id: str) -> FlowRecord`、`create_run(self, team_id, flow_id, *, actor=DEFAULT_ACTOR)`、`save_run(self, run)`；`app.state.flow_store = store` 在 `register_flow_routes` 里挂载；运行记录 14 个键含 `run_id`、`team_id`、`flow_id`、`status`、`current_node_id`、`artifact_refs`、`created_at`、`updated_at`；错误类 `FlowError`、`FlowNotFoundError`（`flow_not_found`）、`FlowStorageCorruptError`（`flow_storage_corrupt`） | `.cursor/plans/2026-12-18-nat-06-flow-runner.plan.md` | 125-150、283-371、560-618 |
| 测试写法：夹具 `@pytest.fixture() def team_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):`（设置 `AGX_HOME`、清除 `AGX_TEAM_SPACE` 与 `AGX_DESKTOP_TOKEN`、`app = create_studio_app()`、`client = TestClient(app)`）；非创建者带未知字段仍返回 403 的既有口径 | `tests/test_team_api.py` | 35-43、177-181 |

### 2.2 飞书与「sidecar」通道的事实

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 仓库里名字带 sidecar 的进程有两个，都和飞书无关：桌面端连接器网关 `connector-runtime`（文档「Client for the local connector gateway (``connector-runtime`` sidecar)」，数据目录 `~/.agenticx/connector-runtime`，靠 `sidecar.json` 发现）与微信 sidecar（`startWechatSidecar()`） | `agenticx/connectors/gateway_client.py`；`desktop/electron/main.ts` | 1-16、45-47、90-99；7131-7178 |
| 飞书长连接的真实形态：桌面端把 `agx feishu` 作为独立子进程拉起（`spawnAgx(agxResolved, ["feishu", "--app-id", lc.app_id, "--app-secret", lc.app_secret], ...)`），配置来自 `feishu_longconn: {enabled, app_id, app_secret}`；命令入口 `@app.command("feishu") def feishu_longconn(...)` 构造 `FeishuLongConnRunner` 并 `runner.run()` | `desktop/electron/main.ts`：`startFeishuProcess`；`agenticx/cli/main.py`：`feishu_longconn` | 433-437、3514-3532；979-1059 |
| 该进程用 WebSocket 长连接飞书开放平台，而不是连接本机 Studio：`ws_client = lark.ws.Client(self._app_id, self._app_secret, event_handler=self._build_event_handler(), ...)`、`ws_client.start()`；事件订阅 `lark.EventDispatcherHandler.builder("", "").register_p2_im_message_receive_v1(self._on_message_sync)` | `agenticx/gateway/feishu_longconn.py`：`FeishuLongConnRunner.run`、`_build_event_handler` | 1147-1154、1299-1318 |
| 入站事件落在本机的位置：`async def _process(self, data: P2ImMessageReceiveV1) -> None`，只取 `message_type`、`content`、`sender_id.open_id`、`chat_id = str(message.chat_id or "")`、`message_id`；随后按「确认指令 → `/bind` 等指令 → 新对话 → 状态 → 对话回合」的顺序分支，对话回合调用本机 Studio 的 `/api/chat`。全文件没有读取 `mentions`，没有任何「消息 @ 了机器人」的判断 | `agenticx/gateway/feishu_longconn.py`：`_on_message_sync`、`_handle`、`_process` | 1156-1166、1168-1173、1175-1297（`chat_id` 在 1206） |
| 桌面个人会话绑定：`_BINDING_FILE = os.path.expanduser("~/.agenticx/feishu_binding.json")`、`_DESKTOP_BINDING_KEY = "_desktop"`，`def _resolve_binding_for_sender(open_id: str)` 按「发送者 open_id → 桌面全局键」解析出 `session_id`、`avatar_id`、`provider`、`model`；桌面端用 `load-feishu-binding`、`save-feishu-desktop-binding` 读写同一个文件；该文件被列为智能体文件工具的禁改路径 | `agenticx/gateway/feishu_longconn.py`；`desktop/electron/main.ts`；`agenticx/cli/agent_tools.py`：`_is_protected_path` | 44-48、293-295、345-355；686、9538-9581；5255-5284 |
| 第二条入站路径（HTTP 回调网关）：`@app.post("/webhook/feishu")` → `feishu.process_json(body)` 产出 `GatewayMessage`（含 `chat_id`，不含 mention 信息）→ `asyncio.create_task(router.route(msg, feishu))` → 按 `platform` 加 `sender_id` 找到设备 → 经 `@app.websocket("/ws/device/{device_id}")` 下发 `im_message` 帧 → 本机 `GatewayClient._consume_loop` → `asyncio.create_task(self._handle_im_message(ws, cid, payload))` → `_execute_turn`。Studio 在启动钩子里按配置拉起 `GatewayClient` | `agenticx/gateway/app.py`：`webhook_feishu`、`ws_device`；`agenticx/gateway/adapters/feishu.py`：`process_json`；`agenticx/gateway/router.py`：`MessageRouter.route`；`agenticx/gateway/client.py`：`GatewayClient`；`agenticx/studio/server.py` | 211-235、751-818；57-120；66-213；348-426；1852-1863 |
| 出站消息：长连接侧 `async def _send_reply(lark_client, receive_id, receive_id_type, text, message_id=None)` 把文本经 `md_to_feishu_post(markdown, title="")` 转成 `msg_type` 为 `post` 的富文本，用 `lark_client.im.v1.message.reply` 或 `.create` 发送，群聊按 `if chat_id and chat_id.startswith("oc_"):` 改用 `receive_id_type = "chat_id"`；网关侧 `async def send_reply(self, reply: GatewayReply) -> bool` 只向 `reply.reply_to_sender_id` 发 `msg_type` 为 `text` 的文本。`agenticx/` 下没有任何 `interactive` 卡片的构造函数 | `agenticx/gateway/feishu_longconn.py`：`md_to_feishu_post`、`_send_reply`；`agenticx/gateway/adapters/feishu.py`：`send_reply` | 158-259、1012-1104、1284-1289；127-173 |
| 测试环境没有安装 `lark-oapi`（`importlib.util.find_spec("lark_oapi")` 为 `None`），`FeishuLongConnRunner` 的构造函数在缺少该依赖时抛 `ImportError` | `/opt/miniconda3/bin/python3` 3.13.12 | — |
| 现有代码里没有 `binding_id` 这个标识；相近的先例是网关的「绑定码」`register_binding_code(code, device_id)` 与发送者到设备的映射 `set_binding(platform, sender_id, device_id)` | `agenticx/gateway/user_device_map.py` | 76-100 |

### 2.3 起草时的基线

| 检查 | 基线结果 |
| --- | --- |
| `/opt/miniconda3/bin/python3 -m pytest tests/test_team_api.py -q --no-cov` | 13 passed（5.53 秒） |
| 在 `agenticx/team/`、`agenticx/studio/`、`tests/` 下查找 `channels.py`、`channel_routes.py`、`test_team_channel` | 都不存在 |
| `agenticx/flow/` 目录 | 起草开始时只有 nat-06 的 `definition.py`、`predicate.py` 与 `agenticx/team/artifacts.py` 落了盘；起草收尾时工作区里出现了 nat-06 未提交的 `store.py`、`executor.py`、`runner.py`、`agenticx/studio/flow_routes.py`，以及 `agenticx/studio/server.py` 里追加的 `register_flow_routes` 调用。本规划按 nat-06 规划文本取接口，实施前以 nat-06 验收后的代码复核一次 5.2、5.3 的锚点 |

### 2.4 入站处理与发卡为什么不在本规划内

入站处理不覆盖。飞书群消息到达本机的入口函数是存在的（长连接进程的 `FeishuLongConnRunner._process`，以及网关路径的 `GatewayClient._handle_im_message`），但接线必须改连接器的消息处理逻辑：两处入口都没有读取 `mentions`，要判断「消息 @ 了团队助理」就得在 `_process` 的分支链里新增一个分支并解析 SDK 事件对象里的 mention 列表；长连接进程与运行 `FlowRunner` 的 Studio 进程不是同一个进程，启动运行只能再走一次跨进程的 HTTP 调用。这两点都属于「改动连接器的消息处理逻辑」，按本任务的界定整体列为不覆盖。

进展卡的发送不覆盖。仓库里现成的发送函数只有 `_send_reply` 与 `FeishuAdapter.send_reply`，两者都要求飞书应用凭据并访问飞书开放平台接口，前者只在长连接进程里持有 `lark_client`，后者只面向个人 `open_id` 发文本；仓库里也没有卡片（`interactive`）构造函数，只有富文本 `post` 的 `md_to_feishu_post`。「运行状态变化时调用」还要求改 nat-06 的 `agenticx/flow/runner.py`。这些函数不能被 Studio 进程直接复用，所以本规划只交付进展卡的数据结构（纯函数），把发送列为不覆盖。

## 3. In scope / Out of scope

### In scope

- 新增 `agenticx/team/channels.py`：飞书群绑定的数据类、错误类、`ChannelBindingRegistry`（登记、列出、读取、解除，落盘 `channels.yaml`），以及三个纯函数 `derive_binding_status`、`latest_run_for_binding`、`build_progress_card` 与视图函数 `binding_view`。
- 新增 `agenticx/studio/channel_routes.py`：`/api/teams/{team_id}/channels/feishu*` 四个接口与错误转换。
- 修改 `agenticx/studio/server.py`：在团队路由注册块里追加一次 `register_channel_routes` 调用（唯一一处改动）。
- 新增测试：`tests/test_team_channels.py`、`tests/test_team_channel_api.py`。

### Out of scope

- 不处理任何飞书入站消息：不解析「@ 团队助理」，不按 `chat_id` 分发事件，不启动运行，不写入入站记录（原因见 2.4）。
- 不发送任何飞书消息：不在运行状态变化时调用发送函数，不构造飞书卡片消息体，不申请、不读取飞书应用凭据（原因见 2.4）。
- 不新造消息协议，不修改连接器的消息格式与处理逻辑：`agenticx/gateway/` 下的任何文件一行不改。
- 不读写 `~/.agenticx/feishu_binding.json`，不改变桌面个人会话绑定的行为；不新增桌面端界面。
- 不提供修改绑定的接口（不改绑定的 `flow_id`，也没有「暂停」状态）。
- 不修改 `agenticx/team/registry.py`、`agenticx/team/__init__.py`、`agenticx/studio/team_routes.py`；不修改 `agenticx/flow/` 下 nat-06 的任何文件。
- 主规划非目标里相关的条目：不新建独立网关、权限体系或团队平台服务（沿用 Studio API 与 `AGX_TEAM_SPACE` 开关）；不替换数字专家、专家群聊、子智能体与企业房间；不把本地个人会话数据上传企业侧。

## 4. 契约引用

实现主规划 `C-08 飞书群绑定`，原样照抄：

- `POST /api/teams/{team_id}/channels/feishu` 登记 `{chat_id, binding_id}`；回传进展卡携带 `team_id`、`run_id`、产物入口。首版只做绑定与状态查询 API，不新造消息协议。

沿用 `C-02` 的错误码与操作者约定，原样照抄：团队不存在 404 `team_not_found`；无权限 403 `mentor_permission_denied`；非法字段 422；操作者由请求体或查询参数 `actor` 传入，缺省 `"local-owner"`。沿用 `C-01` 的回滚开关 `AGX_TEAM_SPACE`（关闭时 `/api/teams*` 返回 404）。

主规划验收门波 6 中属于本规划的一句：「飞书群绑定与回传进展卡 API/事件测试通过」里的绑定 API 与状态查询 API 部分。「回传进展卡」的发送、事件与「端到端冒烟」不在本规划内（原因见 2.4，口径见 4.3）。

### 4.1 本子规划新增、未在主规划冻结的约定

接口都在 `/api/teams/{team_id}/channels/feishu` 之下，先 `check_token`，只在 `AGX_TEAM_SPACE` 开启时注册：

| 方法与路径 | 入参 | 成功响应 |
| --- | --- | --- |
| `POST /api/teams/{team_id}/channels/feishu` | 请求体 `{chat_id, binding_id, flow_id?, actor?}` | `{binding: {...}}` |
| `GET /api/teams/{team_id}/channels/feishu` | 无 | `{bindings: [...]}`，顺序等于登记顺序 |
| `GET /api/teams/{team_id}/channels/feishu/{binding_id}` | 无 | `{binding: {...}, card: {...} 或 null}` |
| `DELETE /api/teams/{team_id}/channels/feishu/{binding_id}` | 查询参数 `actor?` | `{ok: true}` |

绑定记录（落盘内容的元素）的键与顺序（共 7 个）：`binding_id, team_id, chat_id, flow_id, created_by, created_at, updated_at`。

接口返回的绑定对象（列表元素与详情里的 `binding`）的键与顺序（共 10 个）：`binding_id, team_id, chat_id, flow_id, status, last_run_id, last_run_status, created_by, created_at, updated_at`。其中 `status`、`last_run_id`、`last_run_status` 是读取时推导出来的，不落盘。

进展卡数据（详情接口里的 `card`，以及纯函数 `build_progress_card` 的返回值）的键与顺序（共 7 个）：`team_id, run_id, flow_id, status, current_node_id, artifact_refs, updated_at`。

校验规则：

- `chat_id`、`binding_id`：必须是字符串，去掉首尾空白后长度为 1 至 64，且每个字符都在 `A-Z a-z 0-9 _ -` 之内（即 `^[A-Za-z0-9_-]{1,64}$`）。
- `flow_id`：可选；缺省、`null` 或全是空白时记为空串；给了值时与 `binding_id` 同一条规则，并且必须是本团队已保存的流程。
- `POST` 请求体只允许 `chat_id`、`binding_id`、`flow_id`、`actor` 四个键。
- 422 的响应形状沿用 `/api/teams*` 的写法：`detail` 是一条消息文本。消息固定为四种：`unknown field: <按键名排序的第一个未知键>`、`chat_id must be a non-empty string of at most 64 characters using letters, digits, '_' or '-'`（`binding_id`、`flow_id` 把开头的字段名换掉）、`flow_id must reference a flow of this team`。

错误码（`team_not_found`、`mentor_permission_denied`、422 是 C-02 已冻结的，其余为本规划新增）：

| HTTP | `detail` | 触发条件 |
| --- | --- | --- |
| 404 | `team_not_found` | 团队不存在 |
| 404 | `channel_binding_not_found` | `binding_id` 在该团队里不存在 |
| 403 | `mentor_permission_denied` | 登记或解除绑定的操作者不是团队创建者 |
| 409 | `channel_binding_conflict` | 同一团队里 `binding_id` 或 `chat_id` 已经登记过 |
| 422 | 消息文本（见上面的四种） | 请求体不合法，或 `flow_id` 不是本团队的流程 |
| 500 | `team_storage_corrupt` | `channels.yaml` 读不出来 |
| 500 | `flow_storage_corrupt` | 流程文件或运行记录文件读不出来 |

检查顺序固定：团队不存在 404 → 无权限 403 → 未知字段 422 → 字段格式 422 → 重复 409 → `flow_id` 不是本团队流程 422。查询接口不检查操作者（与 `GET /api/teams*` 的只读语义一致）。

### 4.2 本子规划定下的约定

| 编号 | 约定 | 原因 |
| --- | --- | --- |
| D1 | 存储位置：`~/.agenticx/teams/<team_id>/channels.yaml`（随 `AGX_HOME`，经 `TeamRegistry.root` 解析），内容是 YAML 列表，元素是 4.1 的 7 键绑定记录；文件不存在表示没有绑定；写入复用 `registry._atomic_write_text` | 团队是主键；团队删除时整目录随之删除，不留孤儿文件 |
| D2 | `binding_id` 由调用方提供（契约的请求体就是 `{chat_id, binding_id}`），本规划不生成、不改写 | 契约 C-08 原样照抄；字符集与团队 id 的 `_SAFE_ID_RE` 一致，可以安全地出现在 URL 路径里 |
| D3 | 唯一性按团队：同一团队里 `binding_id` 不能重复、`chat_id` 不能重复；跨团队不去重（两个团队各用自己的 `binding_id` 绑定同一个群是允许的） | 所有查询路径都带 `team_id`，团队内唯一即可定位；跨团队是否去重由用户决定（见 4.3） |
| D4 | `flow_id` 需要保留：它是绑定与运行记录之间唯一的关联键，没有它「最近运行」无从查询；它可选，登记时必须指向本团队已保存的流程 | 关联运行的定义见 D6，只能靠 `flow_id` 对上 nat-06 的运行记录 |
| D5 | 绑定状态 `status` 是读取时推导的，取值固定三种：`active`（`flow_id` 非空且该流程仍在本团队里）、`no_flow`（`flow_id` 为空）、`flow_missing`（`flow_id` 非空但该流程已不在本团队里） | 本版本没有修改绑定的接口，可存储的「暂停」没有任何入口可以到达；按流程是否可用推导，三个取值都能真实出现 |
| D6 | 绑定关联的运行：该团队目录下 `flow_id` 等于绑定 `flow_id` 的运行记录（按 `team_id` 过滤即只读该团队目录）；最近一次关联运行取其中 `created_at` 最大的一条，`created_at` 相同时取 `run_id` 较大的一条；`last_run_id`、`last_run_status` 取它的 `run_id`、`status`；`flow_id` 为空或没有这样的运行时两者都是 `null`，`card` 也是 `null` | nat-06 的运行记录自带 `team_id` 与 `flow_id`，不需要往运行记录或绑定记录里写任何回填字段 |
| D7 | 进展卡只交付数据结构（`build_progress_card`），不发送；入站 @ 事件不处理 | 原因见 2.4 |

### 4.3 与主规划措辞不一致、需要用户确认的地方

- C-08 写「入站 @ 团队助理事件走 sidecar 事件通道」。仓库里没有一个叫 sidecar 事件通道的东西：飞书事件由桌面端拉起的独立进程 `agx feishu` 经长连接接收（2.2），Studio 进程收不到事件对象。入站分发需要单独一份改连接器的规划，并回头修订 C-08 的这句措辞（改契约要先改主规划并记原因）。
- 验收门波 6 写「飞书群绑定与回传进展卡 API/事件测试通过；端到端冒烟通过」。本规划完成后满足的是绑定 API 与状态查询 API 两项；「回传进展卡」的发送、「事件」与「端到端冒烟」需要上面那份规划，波 6 的验收口径要相应拆开。
- 跨团队不去重（4.2 的 D3）是本规划的选择：两个团队可以各自绑定同一个飞书群。如果产品上要求一个群只能属于一个团队，把 D3 改成跨团队也冲突即可，改动只在 `ChannelBindingRegistry.create_binding` 的查重范围，接口与错误码不变。
- 绑定状态用推导值 `active` / `no_flow` / `flow_missing`（D5），没有可存储的「暂停」。需要「暂停」时要新增修改绑定的接口，属于另一份规划。

## 5. 改动清单

以下除 5.3 外都是新文件，「改之前」为空。

### 5.1 `agenticx/team/channels.py`

- 位置：新文件，只依赖标准库、`yaml` 与 `agenticx.team.registry`，不导入 `agenticx.gateway` 与 `agenticx.flow`。
- 改之后（模块骨架）：

```python
CHANNELS_CONFIG_FILE = "channels.yaml"
CHANNEL_ID_MAX = 64
CHANNEL_PLATFORM = "feishu"
BINDING_STATUSES = ("active", "no_flow", "flow_missing")
CARD_KEYS = ("team_id", "run_id", "flow_id", "status", "current_node_id", "artifact_refs", "updated_at")

class ChannelError(TeamRegistryError):
    code = "channel_error"

class ChannelValidationError(TeamValidationError):          # 继承后 _team_http_error 自动转成 422
    code = "invalid_channel_payload"

class ChannelBindingNotFoundError(ChannelError):
    code = "channel_binding_not_found"

class ChannelBindingConflictError(ChannelError):
    code = "channel_binding_conflict"

@dataclass
class ChannelBinding:
    binding_id: str; team_id: str; chat_id: str; flow_id: str
    created_by: str; created_at: str; updated_at: str
    def to_dict(self) -> Dict[str, Any]: ...                # asdict，键序即字段序

def _clean_channel_id(value: Any, field_name: str) -> str: ...
def derive_binding_status(flow_id: str, flow_exists: bool) -> str: ...
def latest_run_for_binding(flow_id: str, runs: Iterable[Mapping[str, Any]]) -> Optional[Dict[str, Any]]: ...
def build_progress_card(run: Mapping[str, Any]) -> Dict[str, Any]: ...
def binding_view(binding: ChannelBinding, *, status: str, last_run: Optional[Mapping[str, Any]]) -> Dict[str, Any]: ...

class ChannelBindingRegistry:
    def __init__(self, registry: TeamRegistry, flow_exists: Callable[[str, str], bool] | None = None) -> None: ...
    def list_bindings(self, team_id: str) -> List[ChannelBinding]: ...
    def create_binding(self, team_id: str, *, chat_id: Any, binding_id: Any, flow_id: Any = "",
                       actor: str = DEFAULT_ACTOR, **unknown: Any) -> ChannelBinding: ...
    def get_binding(self, team_id: str, binding_id: str) -> ChannelBinding: ...
    def delete_binding(self, team_id: str, binding_id: str, *, actor: str = DEFAULT_ACTOR) -> None: ...
    def _read(self, team_id: str) -> List[ChannelBinding]: ...
    def _write(self, team_id: str, bindings: List[ChannelBinding]) -> None: ...
```

- 规则：
  1. `_clean_channel_id(value, field_name)`：`value` 不是字符串，或去掉首尾空白后不匹配 `^[A-Za-z0-9_-]{1,64}$` 时抛 `ChannelValidationError(f"{field_name} must be a non-empty string of at most 64 characters using letters, digits, '_' or '-'")`；否则返回去掉首尾空白后的值。正则写成 `re.compile(r"^[A-Za-z0-9_-]{1,64}$")`。
  2. `create_binding` 的步骤：`actor = _normalize_actor(actor)` → `team = self.registry._require_team(team_id)` → `actor != team.created_by` 时抛 `TeamPermissionDeniedError("mentor_permission_denied")` → `unknown` 非空时抛 `ChannelValidationError(f"unknown field: {sorted(unknown, key=str)[0]}")` → `clean_chat = _clean_channel_id(chat_id, "chat_id")`、`clean_binding = _clean_channel_id(binding_id, "binding_id")` → `flow_id` 是 `None` 或去掉首尾空白后为空串时记为 `""`，否则 `_clean_channel_id(flow_id, "flow_id")` → 读取已有绑定，`binding_id` 或 `chat_id` 已存在时抛 `ChannelBindingConflictError("channel_binding_conflict")` → `clean_flow` 非空、`self._flow_exists` 不为 `None` 且 `self._flow_exists(team_id, clean_flow)` 为假时抛 `ChannelValidationError("flow_id must reference a flow of this team")` → 生成记录（`created_by = actor`，`created_at` 与 `updated_at` 都取 `registry._now_iso()`）并追加后写盘。
  3. `_read`：路径是 `self.registry._team_dir(team_id)` 下的 `CHANNELS_CONFIG_FILE`（`_team_dir` 返回 `None` 时抛 `TeamNotFoundError`）；文件不存在返回空列表；`yaml.safe_load` 抛错、结果不是列表、元素不是字典、或元素缺少 7 个字段中任何一个时抛 `TeamRegistryError("team_storage_corrupt")`。
  4. `_write`：目录按 `mkdir(parents=True, exist_ok=True)` 创建；内容是 `yaml.safe_dump([b.to_dict() for b in bindings], sort_keys=False, allow_unicode=True)`，经 `_atomic_write_text` 写入。
  5. `list_bindings` 与 `get_binding` 第一句调用 `self.registry._require_team(team_id)`；`get_binding`、`delete_binding` 找不到对应 `binding_id` 时抛 `ChannelBindingNotFoundError("channel_binding_not_found")`；`delete_binding` 在查找之前先检查 `actor == team.created_by`，否则抛 `TeamPermissionDeniedError`。
  6. `flow_exists` 参数是「团队 id、流程 id → 是否存在」的回调；传 `None` 时跳过第 2 步里的流程存在性检查，只有单元测试会传 `None`。
- 纯函数：
  - `derive_binding_status(flow_id, flow_exists)`：`flow_id` 为空串时返回 `"no_flow"`；`flow_exists` 为真返回 `"active"`，为假返回 `"flow_missing"`。
  - `latest_run_for_binding(flow_id, runs)`：`flow_id` 为空串或 `runs` 里没有 `flow_id` 相等的元素时返回 `None`；否则返回 `created_at` 最大、相同时 `run_id` 较大的那个元素的 `dict(...)` 拷贝。比较写成 `max(matches, key=lambda r: (str(r.get("created_at") or ""), str(r.get("run_id") or "")))`。
  - `build_progress_card(run)`：返回 `{key: 取值 for key in CARD_KEYS}`，其中 `artifact_refs` 取 `[dict(ref) for ref in run.get("artifact_refs") or []]`，`current_node_id` 与 `updated_at` 原样取。
  - `binding_view(binding, status=..., last_run=...)`：按 4.1 的 10 个键的顺序返回新字典，`last_run` 为 `None` 时 `last_run_id`、`last_run_status` 都是 `None`。

原因：绑定只依赖团队目录；运行记录与流程的读取放在路由层，团队包不反向依赖 flow 包。

### 5.2 `agenticx/studio/channel_routes.py`

- 位置：新文件，放在 `agenticx/studio/team_routes.py` 旁边。
- 改之后（模块骨架）：

```python
def register_channel_routes(app: FastAPI, *, registry: TeamRegistry,
                            check_token: Callable[[Optional[str]], None]) -> None:
    """Attach /api/teams/{team_id}/channels/feishu* routes. 只在 AGX_TEAM_SPACE 开启时由 server.py 调用。"""

def _channel_http_error(exc: Exception) -> HTTPException: ...
def _binding_view(app: FastAPI, binding: ChannelBinding) -> Tuple[Dict[str, Any], Optional[Dict[str, Any]]]: ...
```

- `register_channel_routes` 开头的装配（对象挂在 `app.state` 上，写法与 nat-06 的 `app.state.flow_store = store` 相同）：

```python
    from agenticx.flow.store import FlowNotFoundError
    from agenticx.team.channels import ChannelBindingRegistry

    def _flow_exists(team_id: str, flow_id: str) -> bool:
        store = getattr(app.state, "flow_store", None)
        try:
            store.get_flow(team_id, flow_id)
        except FlowNotFoundError:
            return False
        return True

    channel_registry = ChannelBindingRegistry(registry, flow_exists=_flow_exists)
    app.state.channel_registry = channel_registry
```

- `_channel_http_error(exc)` 的映射（其余一律交给 `team_routes._team_http_error`，其中 `ChannelValidationError` 作为 `TeamValidationError` 的子类转成 422、`TeamNotFoundError` 转 404、`TeamPermissionDeniedError` 转 403、`team_storage_corrupt` 转 500）：

| 异常 | 结果 |
| --- | --- |
| `ChannelBindingNotFoundError` | `HTTPException(status_code=404, detail="channel_binding_not_found")` |
| `ChannelBindingConflictError` | `HTTPException(status_code=409, detail="channel_binding_conflict")` |
| `FlowStorageCorruptError` | `HTTPException(status_code=500, detail="flow_storage_corrupt")` |
| 其它 `TeamRegistryError` | `return _team_http_error(exc)` |

- `_binding_view(app, binding)`：`flow_id` 为空时 `status = derive_binding_status("", True)`、`last_run = None`；否则 `status = derive_binding_status(binding.flow_id, _flow_exists(binding.team_id, binding.flow_id))`，`last_run = latest_run_for_binding(binding.flow_id, app.state.flow_store.list_runs(binding.team_id))`。返回 `(binding_view(binding, status=status, last_run=last_run), build_progress_card(last_run) if last_run else None)`。
- 四个路由的处理函数约定与团队路由相同：第一句 `check_token(x_agx_desktop_token)`；形参 `x_agx_desktop_token: str | None = Header(default=None)`；操作者用 `from agenticx.studio.team_routes import _resolve_actor` 解析；凡是调用 `channel_registry`、`flow_store` 的代码都包在 `try: ... except (TeamRegistryError, FlowError) as exc: raise _channel_http_error(exc)` 里（`FlowError` 从 `agenticx.flow.store` 导入）。
  - `POST`：`resolved_actor = _resolve_actor(payload, actor)`；`kwargs = {k: v for k, v in payload.items() if k != "actor"}` 后 `kwargs["actor"] = resolved_actor`；`binding = channel_registry.create_binding(team_id, **kwargs)`；返回 `{"binding": _binding_view(app, binding)[0]}`。
  - `GET`（列表）：返回 `{"bindings": [_binding_view(app, b)[0] for b in channel_registry.list_bindings(team_id)]}`。
  - `GET`（详情）：`view, card = _binding_view(app, channel_registry.get_binding(team_id, binding_id))`；返回 `{"binding": view, "card": card}`。
  - `DELETE`：`channel_registry.delete_binding(team_id, binding_id, actor=_resolve_actor(None, actor))`；返回 `{"ok": True}`。
- 路由注册顺序：先注册 `GET /api/teams/{team_id}/channels/feishu`，再注册 `GET /api/teams/{team_id}/channels/feishu/{binding_id}`；两条路径段数不同，不会互相抢占。

原因：接口集合覆盖登记、列出、查询、解除四个入口；令牌、开关、错误转换与团队路由保持同一套写法。

### 5.3 `agenticx/studio/server.py`

- 位置：`create_studio_app` 函数内，团队路由注册块（第 2505-2517 行，含 nat-06 追加的两段）。锚点代码：

```python
    from agenticx.studio.team_routes import register_team_routes, team_space_enabled

    if team_space_enabled():
        from agenticx.team import TeamRegistry

        team_registry = TeamRegistry()
        app.state.team_registry = team_registry
        register_team_routes(app, registry=team_registry, check_token=_check_token)

        from agenticx.studio.flow_routes import register_flow_routes

        register_flow_routes(app, registry=team_registry, check_token=_check_token)
```

- 改之前：这个 `if team_space_enabled():` 分支以 `register_flow_routes(app, registry=team_registry, check_token=_check_token)` 这一行结束（起草收尾时这一行来自 nat-06、尚未提交；本规划在 nat-06 验收之后实施）。
- 改之后：在同一个 `if` 分支的末尾、`register_flow_routes(...)` 这一行之后追加一段空行与两行代码：

```python
        from agenticx.studio.channel_routes import register_channel_routes

        register_channel_routes(app, registry=team_registry, check_token=_check_token)
```

- 原因：绑定路由与团队路由、flow 路由受同一个开关控制、共用同一个 `TeamRegistry`；`_binding_view` 读取 `app.state.flow_store`，而它由 `register_flow_routes` 挂载，所以本规划的调用必须排在其后。只加一次调用，`_studio_lifespan` 与其它路由注册代码一行不改。

### 5.4 `tests/test_team_channels.py`

- 位置：新文件。不创建 Studio 应用，直接用 `TeamRegistry(root=tmp_path / "teams")` 与 `ChannelBindingRegistry`。
- 夹具与构造数据：`registry = TeamRegistry(root=tmp_path / "teams")`；`team = registry.create_team("频道队")`（创建者 `local-owner`）；`channels = ChannelBindingRegistry(registry)`；运行记录用字典字面量构造，只写用到的键。

### 5.5 `tests/test_team_channel_api.py`

- 位置：新文件。夹具 `channel_client` 照抄 `tests/test_team_api.py` 的 `team_client`（设置 `AGX_HOME`、清除 `AGX_TEAM_SPACE` 与 `AGX_DESKTOP_TOKEN`、`app = create_studio_app()`、`client = TestClient(app)`），`yield client, app, tmp_path / "agx_home" / "teams"`。
- 构造数据（写在文件里）：
  - 单节点流程定义 `SINGLE_NODE_DEFINITION = {"version": "1.1.0", "nodes": [{"id": "a", "type": "prompt", "config": {"instruction": "做点事"}}], "edges": []}`；`make_flow(client, team_id, name)` 用 `POST /api/flows` 请求体 `{"team_id": team_id, "name": name, "definition": SINGLE_NODE_DEFINITION}` 保存并返回 `flow_id`。
  - `make_run(app, team_id, flow_id, status, created_at)`：`run = app.state.flow_store.create_run(team_id, flow_id)`，改 `run.status` 与 `run.created_at` 后 `app.state.flow_store.save_run(run)`，返回 `run`。只写运行记录、不启动执行线程，所以任何测试都不触达模型。

## 6. FR / NFR / AC

测试文件简称：`注册表测试文件` 指 `tests/test_team_channels.py`；`接口测试文件` 指 `tests/test_team_channel_api.py`。下面的状态写成字典或 JSON 字面量时，`None` 表示 Python 的 `None`，`True` 表示布尔值。接口状态与进展卡相关的用例依赖 nat-06 已落地的 `app.state.flow_store`。

- **FR-1**：WHEN 团队创建者登记一条绑定，THEN 绑定以 7 个键的记录追加到 `channels.yaml`，重新构造注册表后能读回同一条记录；字段格式不合法、出现未知字段、同一团队里 `binding_id` 或 `chat_id` 重复、`flow_id` 不是本团队流程时都不写盘并抛出对应错误；非创建者与不存在的团队被拒绝。
  - AC-1.1：`注册表测试文件` 的 `test_create_binding_persists_channels_yaml`：`binding = channels.create_binding(team.id, chat_id=" oc_chat01 ", binding_id="bind-1")`；断言 `list(binding.to_dict()) == ["binding_id", "team_id", "chat_id", "flow_id", "created_by", "created_at", "updated_at"]`、`binding.chat_id == "oc_chat01"`、`binding.flow_id == ""`、`binding.created_by == "local-owner"`、`binding.team_id == team.id`、`binding.created_at == binding.updated_at` 且非空；`yaml.safe_load((registry.root / team.id / "channels.yaml").read_text(encoding="utf-8"))` 等于 `[binding.to_dict()]`；`ChannelBindingRegistry(TeamRegistry(root=registry.root)).get_binding(team.id, "bind-1").to_dict() == binding.to_dict()`。
  - AC-1.2：`注册表测试文件` 的 `test_binding_validation_rejects_bad_ids_and_unknown_fields`：对 `chat_id` 依次取 `""`、`"   "`、`"a" * 65`、`"a b"`、`"a/b"`、`"群1"`、`None`、`1`（`binding_id` 固定为 `"b1"`），断言抛 `ChannelValidationError` 且 `str(exc).startswith("chat_id must be")`；对 `binding_id` 用同一组取值（`chat_id` 固定为 `"oc_a"`），断言消息以 `binding_id must be` 开头；`flow_id=None` 与 `flow_id="  "` 都登记成功且 `flow_id == ""`；`flow_id="bad id"` 抛 `ChannelValidationError` 且消息以 `flow_id must be` 开头；`channels.create_binding(team.id, chat_id="oc_a", binding_id="b1", bogus=1)` 抛 `ChannelValidationError` 且 `str(exc) == "unknown field: bogus"`；最后断言 `channels.list_bindings(team.id) == []` 且 `(registry.root / team.id / "channels.yaml").exists() is False`。
  - AC-1.3：`注册表测试文件` 的 `test_binding_conflicts_are_scoped_to_one_team`：先登记 `("oc_a", "b1")`；再登记 `("oc_b", "b1")` 与 `("oc_a", "b2")`，断言都抛 `ChannelBindingConflictError` 且 `exc.code == "channel_binding_conflict"`，`list_bindings(team.id)` 长度仍为 1；`other = registry.create_team("二队")` 后登记 `channels.create_binding(other.id, chat_id="oc_a", binding_id="b1")` 成功。
  - AC-1.4：`注册表测试文件` 的 `test_binding_permission_and_not_found`：`owned = registry.create_team("归属队", actor="alice")`；`channels.create_binding(owned.id, chat_id="oc_a", binding_id="b1", actor="bob")` 与 `channels.delete_binding(owned.id, "b1", actor="bob")` 抛 `TeamPermissionDeniedError`；`channels.create_binding("missing", chat_id="oc_a", binding_id="b1")` 与 `channels.list_bindings("missing")` 抛 `TeamNotFoundError`；`channels.get_binding(owned.id, "ghost")` 与 `channels.delete_binding(owned.id, "ghost", actor="alice")` 抛 `ChannelBindingNotFoundError` 且 `exc.code == "channel_binding_not_found"`；`channels.list_bindings(owned.id) == []`。
  - AC-1.5：`注册表测试文件` 的 `test_binding_requires_existing_flow_when_checker_given`：`checked = ChannelBindingRegistry(registry, flow_exists=lambda team_id, flow_id: flow_id == "flow-ok")`；`checked.create_binding(team.id, chat_id="oc_a", binding_id="b1", flow_id="flow-ok").flow_id == "flow-ok"`；`flow_id="flow-ghost"` 抛 `ChannelValidationError` 且 `str(exc) == "flow_id must reference a flow of this team"`；随后 `checked.create_binding(team.id, chat_id="oc_b", binding_id="b1", flow_id="flow-ghost")` 抛 `ChannelBindingConflictError`（重复检查先于流程存在性检查）。

- **FR-2**：WHEN 解除绑定，THEN 只删除指定的那一条，其余绑定保持原顺序；WHEN `channels.yaml` 读不出来，THEN 所有读写都抛 `team_storage_corrupt`，文件内容不被改写。
  - AC-2.1：`注册表测试文件` 的 `test_delete_binding_removes_only_the_target`：依次登记 `("oc_a", "b1")`、`("oc_b", "b2")`、`("oc_c", "b3")` 后 `channels.delete_binding(team.id, "b2")`；断言 `[b.binding_id for b in channels.list_bindings(team.id)] == ["b1", "b3"]`，文件解析结果是两条记录的列表。
  - AC-2.2：`注册表测试文件` 的 `test_corrupt_channels_yaml_raises_storage_corrupt`：先登记一条，再把 `channels.yaml` 的内容改成 `"not: [valid: yaml"`；断言 `channels.list_bindings(team.id)` 与 `channels.create_binding(team.id, chat_id="oc_b", binding_id="b2")` 都抛 `TeamRegistryError` 且 `str(exc) == "team_storage_corrupt"`，文件内容仍是 `"not: [valid: yaml"`。

- **FR-3**：WHEN 调用 `derive_binding_status(flow_id, flow_exists)`，THEN 返回 4.2 的 D5 规定的三种状态之一。
  - AC-3.1：`注册表测试文件` 的 `test_derive_binding_status`：断言 `derive_binding_status("flow-1", True) == "active"`、`derive_binding_status("flow-1", False) == "flow_missing"`、`derive_binding_status("", True) == "no_flow"`、`derive_binding_status("", False) == "no_flow"`。

- **FR-4**：WHEN 调用 `latest_run_for_binding(flow_id, runs)`，THEN 只在 `flow_id` 相等的运行记录里选 `created_at` 最大的一条（相同时取 `run_id` 较大者），返回它的拷贝；没有匹配时返回 `None`。
  - AC-4.1：`注册表测试文件` 的 `test_latest_run_picks_newest_run_of_bound_flow`：`runs = [{"run_id": "r1", "flow_id": "f1", "created_at": "2026-12-18T01:00:00+00:00"}, {"run_id": "r2", "flow_id": "f2", "created_at": "2026-12-18T09:00:00+00:00"}, {"run_id": "r3", "flow_id": "f1", "created_at": "2026-12-18T05:00:00+00:00"}]`；断言 `latest_run_for_binding("f1", runs)["run_id"] == "r3"`，`latest_run_for_binding("f1", list(reversed(runs)))["run_id"] == "r3"`，`latest_run_for_binding("f2", runs)["run_id"] == "r2"`，`latest_run_for_binding("", runs) is None`，`latest_run_for_binding("f9", runs) is None`；`latest_run_for_binding("f1", []) is None`；两条 `created_at` 都是 `"2026-12-18T00:00:00+00:00"`、`run_id` 为 `"r9"` 与 `"ra"` 时返回 `run_id == "ra"` 的那条；返回值 `is not runs[2]`（是拷贝）。

- **FR-5**：WHEN 调用 `build_progress_card(run)`，THEN 返回 4.1 规定的 7 个键的进展卡数据，取值来自运行记录，`artifact_refs` 是逐项拷贝，输入不被修改。
  - AC-5.1：`注册表测试文件` 的 `test_build_progress_card_projects_seven_keys`：`run = {"run_id": "r1", "team_id": "t1", "flow_id": "f1", "flow_version": "1.1.0", "status": "waiting_human", "current_node_id": "gate", "definition": {"version": "1.1.0", "nodes": [], "edges": []}, "node_runs": {}, "artifact_refs": [{"artifact_id": "art1", "node_id": "a", "path": "out/r1.md", "title": "报告"}], "returns": [], "error": None, "created_by": "local-owner", "created_at": "2026-12-18T01:00:00+00:00", "updated_at": "2026-12-18T02:00:00+00:00"}`；`snapshot = copy.deepcopy(run)`；`card = build_progress_card(run)`；断言 `list(card) == ["team_id", "run_id", "flow_id", "status", "current_node_id", "artifact_refs", "updated_at"]`、`card == {"team_id": "t1", "run_id": "r1", "flow_id": "f1", "status": "waiting_human", "current_node_id": "gate", "artifact_refs": [{"artifact_id": "art1", "node_id": "a", "path": "out/r1.md", "title": "报告"}], "updated_at": "2026-12-18T02:00:00+00:00"}`、`card["artifact_refs"] is not run["artifact_refs"]`、`card["artifact_refs"][0] is not run["artifact_refs"][0]`、`run == snapshot`；`build_progress_card(run) == card`。
  - AC-5.2：`注册表测试文件` 的 `test_build_progress_card_passes_through_nulls`：`card = build_progress_card({"run_id": "r2", "team_id": "t1", "flow_id": "f1", "status": "succeeded", "current_node_id": None, "artifact_refs": [], "updated_at": "2026-12-18T03:00:00+00:00"})`；断言 `card["current_node_id"] is None`、`card["artifact_refs"] == []`、`card["status"] == "succeeded"`。

- **FR-6**：WHEN 通过接口登记、列出、查询、解除绑定，THEN 四个接口返回 4.1 规定的形状，绑定对象带 10 个键，刚登记且流程存在的绑定 `status` 为 `active`、`last_run_id` 与 `last_run_status` 为 `None`。
  - AC-6.1：`接口测试文件` 的 `test_register_list_get_delete_binding_via_api`：`team_id = client.post("/api/teams", json={"name": "群绑定队"}).json()["team"]["id"]`，`flow_id = make_flow(client, team_id, "群流程")`；`POST /api/teams/{team_id}/channels/feishu` 请求体 `{"chat_id": "oc_chat01", "binding_id": "bind-1", "flow_id": flow_id}` → 200，响应键集合等于 `{"binding"}`，`list(binding) == ["binding_id", "team_id", "chat_id", "flow_id", "status", "last_run_id", "last_run_status", "created_by", "created_at", "updated_at"]`，`binding["binding_id"] == "bind-1"`、`binding["chat_id"] == "oc_chat01"`、`binding["flow_id"] == flow_id`、`binding["status"] == "active"`、`binding["last_run_id"] is None`、`binding["last_run_status"] is None`、`binding["created_by"] == "local-owner"`；`GET /api/teams/{team_id}/channels/feishu` → 200 且等于 `{"bindings": [binding]}`；`GET /api/teams/{team_id}/channels/feishu/bind-1` → 200 且等于 `{"binding": binding, "card": None}`；`DELETE /api/teams/{team_id}/channels/feishu/bind-1` → 200 且等于 `{"ok": True}`；此后详情接口 → 404 且 `detail == "channel_binding_not_found"`，列表接口 → `{"bindings": []}`。

- **FR-7**：WHEN 通过接口登记时同一团队里 `binding_id` 或 `chat_id` 已存在，THEN 返回 409 `channel_binding_conflict`；WHEN 请求体不合法或 `flow_id` 不是本团队流程，THEN 返回 422 且 `detail` 是 4.1 规定的消息文本；两种情况都不新增绑定。
  - AC-7.1：`接口测试文件` 的 `test_binding_conflicts_and_validation_via_api`：建队后登记 `{"chat_id": "oc_a", "binding_id": "b1"}`；再发 `{"chat_id": "oc_b", "binding_id": "b1"}` 与 `{"chat_id": "oc_a", "binding_id": "b2"}`，断言都返回 409 且 `detail == "channel_binding_conflict"`；请求体 `{"chat_id": "", "binding_id": "b9"}`、`{"chat_id": "oc_c"}`、`{"chat_id": "oc_c", "binding_id": "b9", "bogus": 1}`、`{"chat_id": "a" * 65, "binding_id": "b9"}`、`{"chat_id": "oc c", "binding_id": "b9"}`、`{"chat_id": 1, "binding_id": "b9"}`、`{"chat_id": "oc_c", "binding_id": "b9", "flow_id": "ghostflow"}` 都返回 422 且 `isinstance(resp.json()["detail"], str)`，其中 `{"chat_id": "oc_c"}` 的 `detail == "binding_id must be a non-empty string of at most 64 characters using letters, digits, '_' or '-'"`，带 `bogus` 的 `detail == "unknown field: bogus"`，带 `flow_id` 的 `detail == "flow_id must reference a flow of this team"`；最后列表接口的 `bindings` 长度为 1。

- **FR-8**：WHEN 非团队创建者登记或解除绑定，THEN 返回 403 `mentor_permission_denied`；WHEN 团队不存在，THEN 四个接口都返回 404 `team_not_found`。
  - AC-8.1：`接口测试文件` 的 `test_binding_permission_and_team_not_found_via_api`：`team_id = client.post("/api/teams", json={"name": "权限群", "actor": "alice"}).json()["team"]["id"]`；登记请求体 `{"chat_id": "oc_a", "binding_id": "b1", "actor": "bob"}` → 403 且 `detail == "mentor_permission_denied"`；登记 `?actor=bob` 且请求体带 `"actor": "alice"` → 200（请求体优先）；`DELETE /api/teams/{team_id}/channels/feishu/b1?actor=bob` → 403 且 `detail == "mentor_permission_denied"`；`DELETE /api/teams/{team_id}/channels/feishu/b1?actor=alice` → 200；对 `/api/teams/missing/channels/feishu` 的列表与登记、`/api/teams/missing/channels/feishu/b1` 的详情与解除，断言都返回 404 且 `detail == "team_not_found"`。

- **FR-9**：WHEN 查询绑定的状态与最近运行，THEN `status` 按 D5 推导，`last_run_id`、`last_run_status` 与 `card` 取自该团队目录下绑定流程的最近一次运行，其它团队目录下的运行记录不参与。
  - AC-9.1：`接口测试文件` 的 `test_binding_status_and_latest_run_card`：建队「状态队」；`f1 = make_flow(client, team_id, "群流程一")`、`f2 = make_flow(client, team_id, "群流程二")`；登记 `("oc_a", "b-flow", f1)`、`("oc_b", "b-noflow")`、`("oc_c", "b-missing", f2)`；`r1 = make_run(app, team_id, f1, "succeeded", "2026-12-18T01:00:00+00:00")`，并给 `r1.artifact_refs` 追加 `{"artifact_id": "art1", "node_id": "a", "path": "out/r1.md", "title": "报告"}`、`r1.current_node_id = None` 后再 `app.state.flow_store.save_run(r1)`；`r2 = make_run(app, team_id, f1, "running", "2026-12-18T02:00:00+00:00")`（`current_node_id` 保持 `"a"`）；`r3 = make_run(app, team_id, f2, "succeeded", "2026-12-18T03:00:00+00:00")`；`client.delete(f"/api/flows/{f2}?team_id={team_id}")` 删除流程二；再建一个团队「旁队」，把 `dict(r1.to_dict(), run_id="rx", team_id=<旁队 id>, created_at="2026-12-18T09:00:00+00:00")` 写进 `<root>/<旁队 id>/flow_runs/rx.json`。断言列表接口三个元素依次为：`binding_id == "b-flow"` 的 `status == "active"`、`last_run_id == r2.run_id`、`last_run_status == "running"`；`"b-noflow"` 的 `status == "no_flow"`、`last_run_id is None`、`last_run_status is None`；`"b-missing"` 的 `status == "flow_missing"`、`last_run_id == r3.run_id`、`last_run_status == "succeeded"`。详情接口 `b-flow` 的 `card == {"team_id": team_id, "run_id": r2.run_id, "flow_id": f1, "status": "running", "current_node_id": "a", "artifact_refs": [], "updated_at": app.state.flow_store.get_run(r2.run_id).updated_at}`；详情接口 `b-missing` 的 `card == {"team_id": team_id, "run_id": r3.run_id, "flow_id": f2, "status": "succeeded", "current_node_id": "a", "artifact_refs": [], "updated_at": app.state.flow_store.get_run(r3.run_id).updated_at}`；详情接口 `b-noflow` 的 `card is None`；旁队的列表接口返回 `{"bindings": []}`。

- **FR-10**：WHEN `AGX_TEAM_SPACE` 关闭，THEN 四个接口不注册（返回 404）且 `app.state` 上没有 `channel_registry`；WHEN 配置了 `AGX_DESKTOP_TOKEN`，THEN 四个接口在令牌缺失或不匹配时返回 401，带正确令牌时正常进入业务判断。
  - AC-10.1：`接口测试文件` 的 `test_channel_routes_require_switch_and_token`：`AGX_TEAM_SPACE` 依次为 `"0"`、`"false"`、`" FALSE "` 时 `create_studio_app()` 后列表、登记、详情、解除四个请求都返回 404，`getattr(app.state, "channel_registry", None) is None`，`GET /api/groups` 返回 200；清除开关并设置 `AGX_DESKTOP_TOKEN` 为 `"secret-token"` 后，不带令牌与带 `X-AGX-Desktop-Token: wrong` 时四个请求都返回 401，带 `X-AGX-Desktop-Token: secret-token` 时 `GET /api/teams/x/channels/feishu` 返回 404 且 `detail == "team_not_found"`。

- **FR-11**：WHEN `channels.yaml` 读不出来，THEN 列表与登记接口返回 500 `team_storage_corrupt`，文件内容不被改写。
  - AC-11.1：`接口测试文件` 的 `test_corrupt_channels_yaml_returns_500`：建队并登记一条后，把 `<root>/<team_id>/channels.yaml` 的内容改成 `"not: [valid: yaml"`；`GET /api/teams/{team_id}/channels/feishu` 与登记请求体 `{"chat_id": "oc_b", "binding_id": "b2"}` 都返回 500 且 `detail == "team_storage_corrupt"`；文件内容仍是 `"not: [valid: yaml"`。

- **NFR-1**：全部测试不访问网络、不依赖飞书凭据，不导入 `lark_oapi`，不实例化 `FeishuLongConnRunner`，不启动流程执行线程。
- **NFR-2**：零新增依赖，不新增环境变量；`agenticx/team/channels.py` 只用标准库、`yaml` 与 `agenticx.team.registry`。写入都用临时文件加 `os.replace`；绑定文件损坏时只读失败、不覆盖。
- **NFR-3**：所有本规划的路由第一句执行令牌校验；422 消息只包含字段名与未知键名，不回显 `chat_id`、`binding_id`、`flow_id` 的取值；运行记录与进展卡数据里不包含节点输出正文（`build_progress_card` 不读取 `node_runs` 与 `definition`）。

## 7. 测试命令

以下命令都在仓库根目录执行。运行前只有一个条件：nat-06 已验收（`agenticx/flow/store.py` 与 `agenticx/studio/flow_routes.py` 已落盘，`app.state.flow_store` 可用）；接口状态类用例要靠它保存流程与运行记录。测试用 `tmp_path` 隔离 `AGX_HOME`，仓库根目录的 `tests/conftest.py` 还会把 `HOME` 重定向到临时目录。起草时的环境：Python 3.13.12、pytest 9.1.0、FastAPI、PyYAML。

本次改动新增的测试（2 个文件）：

```bash
cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_team_channels.py tests/test_team_channel_api.py -q --no-cov
```

受 `server.py` 注册改动影响的既有测试（回归）：

```bash
cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_team_api.py tests/test_team_assistant_api.py -q --no-cov
```

起草时在未改动的代码上运行过 `tests/test_team_api.py`：13 passed。

### 7.1 完成判定

- 判定命令：`cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_team_channels.py tests/test_team_channel_api.py tests/test_team_api.py -q --no-cov`

实施第一步先新增 `tests/test_team_channels.py`（此时判定命令因 `agenticx/team/channels.py` 不存在而导入失败），属于预期的先失败；注册表与纯函数落地后再写接口测试文件。

## 8. 回滚方式

- 开关：`AGX_TEAM_SPACE=0` 时 `server.py` 不注册 `/api/teams*`、`/api/flows*` 与本规划的 `/api/teams/{team_id}/channels/feishu*`（都返回 404），`register_channel_routes` 不被调用。已经写在团队目录下的 `channels.yaml` 保留在磁盘上，不被读取，也不影响其它功能；桌面个人会话绑定 `~/.agenticx/feishu_binding.json` 与飞书长连接进程的行为不受影响（本规划没有改它们）。
- 提交范围：本规划对应一个提交，用 `git revert` 回退，共 5 个文件——新增的 `agenticx/team/channels.py`、`agenticx/studio/channel_routes.py`、`tests/test_team_channels.py`、`tests/test_team_channel_api.py` 被删除；`agenticx/studio/server.py` 只回退 5.3 追加的那一次调用。
- 回滚后没有数据迁移：绑定记录是 YAML 文件，回滚后留在团队目录里；重新启用后按原样读回，读不出来的文件只会让查询返回 500，不会被覆盖。
- 4.3 的三条选择如果改变（跨团队去重、增加「暂停」状态、补充入站分发），都不改本规划的接口路径与错误码；跨团队去重只改 `ChannelBindingRegistry.create_binding` 的查重范围。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
agenticx/team/channels.py
agenticx/studio/channel_routes.py
agenticx/studio/server.py
tests/test_team_channels.py
tests/test_team_channel_api.py
```

- 不得碰的文件或函数：
  - `agenticx/studio/server.py` 里除 5.3 那一处之外的任何代码，特别是 `_studio_lifespan`、`_check_token`、`create_studio_app` 的其它路由注册语句、启动 `GatewayClient` 的那段。
  - `agenticx/team/registry.py`、`agenticx/team/__init__.py`、`agenticx/team/avatar_sync.py`、`agenticx/team/assistant.py`、`agenticx/team/artifacts.py`（只允许从 `registry` 导入 `_atomic_write_text`、`_normalize_actor`、`_now_iso`、错误类与 `TeamRegistry`）。
  - `agenticx/studio/team_routes.py` 的全部函数（只允许导入 `_resolve_actor` 与 `_team_http_error`）。
  - `agenticx/gateway/` 下的全部文件，特别是 `feishu_longconn.py` 的 `FeishuLongConnRunner._process`、`_send_reply`、`_resolve_binding_for_sender`，`adapters/feishu.py` 的 `FeishuAdapter.process_json` 与 `send_reply`，`client.py` 的 `GatewayClient._handle_im_message`，`app.py` 的 `webhook_feishu`，`router.py` 的 `MessageRouter.route`，`models.py` 的 `GatewayMessage` 与 `GatewayReply`。
  - `agenticx/flow/` 下 nat-06 的全部文件；`desktop/` 与 `enterprise/` 下的全部文件；`~/.agenticx/feishu_binding.json`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 实施记录（实施时与起草稿的差异，行为与设计决定一致）

- 路由对请求体缺少 `chat_id`、`binding_id` 时补 `None` 再交给注册表，由注册表按字段格式报 422。
- `_flow_exists` 提为模块级函数；路由先把运行记录用 `run.to_dict()` 转成映射再交给进展卡的纯函数。
- 测试写法上的调整（断言内容不变）：AC-1.2 把两条登记放到同一注册表下的第二个团队。
- 已知限制（本规划范围外）：入站 @ 团队助理事件的处理、进展卡的发送、修改绑定、桌面端界面都不在本版；主规划 C-08 所称的「sidecar 事件通道」在仓库里不存在，详见主规划 C-08 下的核对说明。

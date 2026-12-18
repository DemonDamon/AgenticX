# Near 团队能力补齐 09：团队产物空间

Planned-with: GLM-5.4
Suggested-Impl-Model: GLM-5.4
Plan-Kind: sub
Parent-Plan: 2026-12-18-near-agent-team-master

**起草时核对过的仓库状态：** 分支 `feat/near-agent-team`，HEAD `fe0a67347`，2026-12-18。起草时 nat-06 正在实施（`tests/test_flow_artifacts.py` 已出现，`agenticx/team/artifacts.py`、`agenticx/flow/store.py`、`agenticx/studio/flow_routes.py` 尚未落盘），本规划以 `2026-12-18-nat-06-flow-runner.plan.md` 写定的契约为准。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

做完之后，团队目录里登记的产物可以通过 Studio 接口按来源查出来、看到同路径的全部版本、下载到正文；团队创建者可以上传文件，也可以把桌面会话里的成果连同正文登记进团队产物空间；每条登记都能追到产生它的流程运行或团队成员，来路不明的登记被 422 拒绝，路径穿越、历史版本正文、开关关闭与令牌校验都有确定的响应。

## 2. 根因与证据

对应主规划差距 G6（没有团队级产物空间），实现冻结契约 C-06 的接口部分（列表、上传 / 登记、详情）和主规划验收门波 5 中「产物追溯 run/member 可查」一句。产物的落盘、去重与版本号由 `2026-12-18-nat-06-flow-runner.plan.md` 的 5.6 节（`agenticx/team/artifacts.py`）负责；本规划不重写登记逻辑，只在同一个模块上补查询、读取、上传与追溯校验，再加一组 Studio 路由。

### 2.1 现状事实

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 产物登记核心（已定稿、正在实施）：`ARTIFACTS_DIR_NAME = "artifacts"`、`ARTIFACT_INDEX_FILE = "index.json"`、`SOURCE_KINDS = frozenset({"session", "flow_run", "upload"})`、`ARTIFACT_MIME_BY_SUFFIX`；`class ArtifactPathError(ValueError)`（`code = "flow_artifact_path_invalid"`）、`class ArtifactStorageCorruptError(ValueError)`（`code = "flow_storage_corrupt"`）；`@dataclass class ArtifactRecord` 共 11 个字段 `team_id, artifact_id, path, title, mime, digest, version, source_kind, source_run, source_member, created_at`；`validate_artifact_path(path)`、`guess_mime(path)`；`class ArtifactRegistry` 的 `__init__(self, root: Path)`、`register_artifact(self, team_id, *, path, title, content, source_kind, source_run="", source_member="")`、`list_artifacts(team_id)`、`_artifacts_dir`、`_index_path`、`_read_index`；模块级 `_atomic_write_bytes` | `.cursor/plans/2026-12-18-nat-06-flow-runner.plan.md` 第 5.6 节 | 508-558 |
| `register_artifact` 的登记步骤：第 1 步校验 `source_kind` 与路径，第 2 步算 `digest = hashlib.sha256(data).hexdigest()`，第 3 步同路径同 `digest` 返回已有记录，第 4 步 `version` 取该路径最大版本加 1、`artifact_id = uuid.uuid4().hex[:12]`、`mime = guess_mime(path)`，第 5 步写文件，第 6 步写索引；`_read_index` 在元素缺少 11 个字段中任何一个时抛 `ArtifactStorageCorruptError` | 同上 | 548-555 |
| D15：同一路径不同 `digest` 新增一条 `version` 加 1 的记录，`artifact_id` 每条各自生成，文件内容覆盖为最新；「历史版本正文的保留方式由产物空间子规划决定」 | 同上第 4.2 节 D15 | 169 |
| 运行记录落盘位置：`~/.agenticx/teams/<team_id>/flow_runs/<run_id>.json`，常量 `FLOW_RUNS_DIR_NAME = "flow_runs"`；`FlowStore.get_run(run_id)` 会遍历全部团队目录查找，不限定团队 | 同上第 4.2 节 D1、第 5.3 节 `agenticx/flow/store.py` | 155、290、369 |
| 流程路由在注册时创建 `ArtifactRegistry(registry.root)` 并挂到 `app.state.artifact_registry`，同时挂 `app.state.flow_store`、`app.state.flow_runner`；`server.py` 在团队路由注册块里追加 `register_flow_routes(app, registry=team_registry, check_token=_check_token)` | 同上第 5.7 节、第 5.8 节 | 587-594、620-644 |
| 路由注册写法：`def register_team_routes(app: FastAPI, *, registry: TeamRegistry, check_token: Callable[[Optional[str]], None]) -> None:`，函数体内逐个 `@app.get` / `@app.post`，每个路由第一句 `check_token(x_agx_desktop_token)`；操作者解析 `def _resolve_actor(payload: dict \| None, query_actor: str \| None) -> str:`；错误转换 `def _team_http_error(exc: TeamRegistryError) -> HTTPException:`；开关 `def team_space_enabled() -> bool:` | `agenticx/studio/team_routes.py` | 78-84、86-92、44-51、54-75、39-41 |
| 团队存在的判断写法：`team = registry.get_team(team_id)`，为 `None` 时 `raise HTTPException(status_code=404, detail="team_not_found")` | `agenticx/studio/team_routes.py`：`get_team` | 117-119 |
| 注册点：`from agenticx.studio.team_routes import register_team_routes, team_space_enabled`；`if team_space_enabled():` 分支内 `team_registry = TeamRegistry()`、`app.state.team_registry = team_registry`、`register_team_routes(app, registry=team_registry, check_token=_check_token)` | `agenticx/studio/server.py` | 2505-2512 |
| 令牌校验：`def _check_token(x_agx_desktop_token: str \| None) -> None:`，未配置 `AGX_DESKTOP_TOKEN` 时直接放行，不一致时 `raise HTTPException(status_code=401, detail="invalid desktop token")` | `agenticx/studio/server.py` | 2457-2461 |
| 团队与成员的既有能力：`_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")`；`created_by: str = DEFAULT_ACTOR`；`class TeamPermissionDeniedError(TeamRegistryError)`（`code = "mentor_permission_denied"`）；`def list_members(self, team_id: str)`；成员 id 由 `member_id=uuid.uuid4().hex[:12]` 生成 | `agenticx/team/registry.py` | 29、92、154-155、578-580、635 |
| 桌面会话的产物路径在渲染进程里从消息文本中抽取：`export function collectSessionArtifactPaths(messages, subAgents?, extraPaths?, ownerSessionId?)`，来源是 `file_write` / `file_edit` 的 `toolArgs.path`、`bash_exec` 的重定向目标、工具输出里的绝对路径、助手正文里的「保存路径」标签、子智能体的 `outputFiles` / `resultFile`；文件位置是 `~/.agenticx/taskspaces/<sid>/<name>[/rel]` 或磁盘上任意绝对路径 | `desktop/src/utils/session-artifacts.ts` | 1-13、1136、706-777 |
| `SessionArtifactList` 只负责展示：入参 `paths: string[]`，用 `window.agenticxDesktop?.statLocalPath` 取大小，用 `window.agenticxDesktop?.shellOpenPath?.(path)` 打开；`WorkPanel` 用 `collectSessionArtifactPaths(paneMessages, subAgents, [...extraArtifactPaths, ...diskArtifactPaths], sessionId)` 算出路径 | `desktop/src/components/work-panel/SessionArtifactList.tsx`；`desktop/src/components/work-panel/WorkPanel.tsx` | 21-32、90、120；1485-1496 |
| `RunArtifactList` 的入参是 `resultFile?`、`outputFiles?`（绝对路径），预览走 `fetchArtifactPreview(apiBase, apiToken, sessionId, runId, path)`，即 `GET /api/subagent/run/artifact-preview` | `desktop/src/components/subagent/RunArtifactList.tsx`；`desktop/src/components/subagent/run-drawer-api.ts` | 14-21、44-45；93-101 |
| 后端只有两处能读到会话产物：`@app.get("/api/artifacts")` 返回 `managed.studio_session.artifacts`（`{str(path): code for path, code in ...}`，是会话内的代码片段字典 `session.artifacts = {Path(path): deepcopy(value) ...}`，不是工具写到磁盘的文件）；`subagent_run_artifact_preview` 只在请求的路径出现在该子智能体运行记录的白名单里时才读文件（`resolve_artifact_path` 里 `if resolved in whitelist_resolved:`）。没有任何接口能从一个 `session_id` 列出该会话的工具产出文件 | `agenticx/studio/server.py`；`agenticx/studio/session_manager.py`；`agenticx/studio/subagent_review.py` | 3187-3199、6621-6653；2290-2293；152-174、177-203 |
| 分享链路是桌面端自己读文件再提交正文：`export type DesktopShareArtifact = { path: string; title: string; mimeType: string; content: string; }`，`MAX_ARTIFACT_BYTES = 512 * 1024`、`MAX_ARTIFACTS = 40`，`export async function collectShareArtifacts(input)` | `desktop/electron/desktop-share-artifacts.ts` | 13-18、31-32、87 |
| 会话 id 的形态：`sid = (session_id or "").strip() or str(uuid.uuid4())` | `agenticx/studio/session_manager.py` | 782 |
| 桌面端团队接口客户端对写请求固定带操作者：`export const TEAM_SPACE_ACTOR = "local-owner";`，`body: JSON.stringify({ ...body, actor: TEAM_SPACE_ACTOR })` | `desktop/src/components/teams/api.ts` | 4、161 |
| 二进制响应的既有写法：`from fastapi import APIRouter, FastAPI, Header, HTTPException, Query, Response`，`return Response(content=content, media_type="text/markdown; charset=utf-8")` | `agenticx/studio/run_replay_routes.py` | 14、255 |
| 测试写法：夹具 `@pytest.fixture() def team_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):` 里设置 `AGX_HOME`、清除 `AGENTICX_HOME`、`AGX_TEAM_SPACE`、`AGX_DESKTOP_TOKEN`，`app = create_studio_app()`、`client = TestClient(app)`，产出 `(client, app, tmp_path / "agx_home" / "teams")`；开关用例 `test_team_space_switch_off_returns_404`、令牌用例 `test_teams_routes_require_desktop_token_when_configured` | `tests/test_team_api.py` | 35-43、451-473、608-633 |
| 测试隔离：autouse 夹具 `_isolated_agenticx_home` 把 `HOME` 重定向到临时目录 | `tests/conftest.py` | 32-44 |

### 2.2 桌面会话产物在哪里、后端能不能读到

桌面端的「会话产物」没有后端可查的清单。`SessionArtifactList` 拿到的 `paths` 是渲染进程用 `collectSessionArtifactPaths` 从消息文本里抽出来的绝对路径，文件可能落在会话任务空间（`~/.agenticx/taskspaces/<sid>/...`），也可能落在桌面、项目目录或临时目录。后端侧，`GET /api/artifacts?session_id=` 只返回会话内的代码片段字典，`GET /api/subagent/run/artifact-preview` 只认子智能体运行记录白名单里的路径，两者都不是「一个会话产出了哪些文件」的登记表，而且后端不掌握会话与团队成员的关系。

所以本规划把 `session` 来源限定为：调用方提供存储路径、标题与正文，后端只登记，不校验会话是否存在；后端不接收、不读取任何来自请求的绝对路径。桌面端已有同样的做法先例：分享链路由 `collectShareArtifacts` 在桌面端读出文件正文，再以 `{path, title, mimeType, content}` 提交。

### 2.3 起草时的基线

| 检查 | 基线结果 |
| --- | --- |
| `/opt/miniconda3/bin/python3 -m pytest tests/test_team_api.py tests/test_team_assistant_api.py -q --no-cov` | 18 passed（7.13 秒） |
| 在 `agenticx/team/`、`agenticx/studio/team_routes.py`、`agenticx/studio/server.py` 里搜索 `/artifacts`、`artifact_routes`、`query_artifacts` | 只有 `server.py` 第 3187 行的 `/api/artifacts` 与第 6621 行的 `/api/subagent/run/artifact-preview`，没有团队产物空间的接口 |
| `agenticx/team/artifacts.py`、`agenticx/studio/artifact_routes.py` 是否存在 | 都不存在（前者由 nat-06 落地，后者由本规划新增） |

## 3. In scope / Out of scope

### In scope

- 修改 `agenticx/team/artifacts.py`：`register_artifact` 追加关键字参数 `mime` 与 `source_session`；`ArtifactRecord` 追加可选字段 `source_session`（空串不落盘，旧索引按空串读回）；新增常量、3 个异常类、4 个纯函数（`validate_artifact_payload`、`find_artifact`、`filter_artifacts`、`artifact_view`）和 1 个读取方法 `ArtifactRegistry.read_artifact_content`。
- 新增 `agenticx/studio/artifact_routes.py`：`register_artifact_routes` 与四个 `/api/teams/{team_id}/artifacts*` 路由。
- 修改 `agenticx/studio/server.py`：在团队路由注册块里追加一次 `register_artifact_routes` 调用（唯一一处改动）。
- 新增测试：`tests/test_team_artifacts.py`（模块层）、`tests/test_artifact_api.py`（接口层）。

### Out of scope

- 不重写登记、去重与版本逻辑：`register_artifact` 的六个步骤只改第 4 步取 `mime`、写入 `source_session` 的两行；`ArtifactRecord` 的既有 11 个字段不变，只追加可选的 `source_session`；`index.json` 对非会话来源的条目结构不变（仍是 11 个键）。
- 不保留历史版本正文：文件按 nat-06 的 D15 覆盖为最新，历史版本只有记录可查，正文下载返回 404。
- 不做桌面界面（产物空间视图、上传按钮、下载交互归界面子规划）。
- 不做删除产物、修改标题、按路径下载、列表分页、全文搜索。
- 不校验 `source_session` 是否对应真实会话，后端也不读取任何绝对路径。
- 不做邀请链接、能力包导出 / 导入、审计（`nat-10`）；不做飞书进展卡（`nat-11`）。
- 不给读取接口加权限，不引入新的角色或成员权限模型（沿用 C-02 的团队创建者写权限口径）。
- 不修改 `agenticx/team/__init__.py` 的导出列表，不修改 `agenticx/flow/` 下任何文件。

## 4. 契约引用

实现主规划 `C-06 ArtifactSpace`，原样照抄：

- 记录字段：`team_id, artifact_id, path, title, mime, digest, version, source_kind（session | flow_run | upload）, source_run, source_member, created_at`。
- 在 C-06 的 11 个字段之外，本规划给记录追加可选的 `source_session`（会话来源的会话标识，其它来源为空串）。它不占用 `source_run`：`source_run` 只用于流程运行来源。
- 落盘：`~/.agenticx/teams/<team_id>/artifacts/`（索引 `index.json`）；同名同 digest 去重，内容变化生成新 `version`。
- API：`GET /api/teams/{team_id}/artifacts`、`POST /api/teams/{team_id}/artifacts`（上传/登记）、`GET /api/teams/{team_id}/artifacts/{artifact_id}`。

实现主规划 `C-05 FlowRun 状态机` 中与产物有关的一句，原样照抄：`artifact_out` 汇总节点产物写入产物空间并回填 `artifact_refs`。本规划不改这一句的写入方（流程运行器），只保证运行器写入的记录能被列表与详情接口按 `source_run`、`source_member` 查到。

沿用 `C-01` 的开关与 `C-02` 的错误码与操作者约定：`AGX_TEAM_SPACE`（默认开启），关闭时 `/api/teams*` 返回 404；团队不存在 404 `team_not_found`；无权限 403 `mentor_permission_denied`；非法字段 422；操作者由请求体或查询参数 `actor` 传入，缺省 `"local-owner"`。

主规划验收门波 5 中属于本规划的一句：产物追溯 run/member 可查。

### 4.1 本子规划定下的约定

C-06 只写了三个接口的路径，没有定查询参数、请求体与响应形状。以下由本规划写死。

接口根路径 `/api/teams/{team_id}/artifacts`，全部接口先 `check_token`，只在 `AGX_TEAM_SPACE` 开启时注册：

| 方法与路径 | 入参 | 成功响应 |
| --- | --- | --- |
| `GET /api/teams/{team_id}/artifacts` | 查询参数 `source_kind`、`source_run`、`source_member`、`source_session`，四个都可省略 | `{artifacts: [...]}`，按 `created_at` 倒序 |
| `POST /api/teams/{team_id}/artifacts` | 请求体见下表 | `{artifact: {...}}` |
| `GET /api/teams/{team_id}/artifacts/{artifact_id}` | 无 | `{artifact: {...}}` |
| `GET /api/teams/{team_id}/artifacts/{artifact_id}/content` | 无 | 文件字节，`Content-Type` 为记录的 `mime` |

产物对象（`artifacts` 的元素与响应里的 `artifact`）：键与顺序是 C-06 的 11 个字段 `team_id, artifact_id, path, title, mime, digest, version, source_kind, source_run, source_member, created_at`，再加 `source_session`（会话来源的会话标识，其它来源为空串）与 `versions`，共 13 个键。`versions` 是同一路径全部版本的列表，按 `version` 升序，包含该记录自身；每个元素固定 8 个键：`artifact_id, version, digest, source_kind, source_run, source_member, created_at, source_session`。`artifacts` 的元素是索引里的每一条记录，一个路径有几个版本就有几个元素。

列表的查询参数：`source_kind` 取 `session`、`flow_run`、`upload` 之一，其它取值 422；四个参数都是去掉首尾空白后与记录的同名字段精确比较，空串或省略表示不过滤；排序先按 `artifact_id` 升序，再按 `created_at` 倒序稳定排序（同一时间的记录按 `artifact_id` 升序）。

`POST` 的请求体（JSON 对象）：

| 键 | 规则 |
| --- | --- |
| `source_kind` | 必填，字符串，只接受 `upload`、`session`；`flow_run` 与其它取值 422 |
| `path` | 必填，产物空间内的相对路径，必须通过 `validate_artifact_path` |
| `title` | 必填，字符串，去掉首尾空白后 1 至 200 字 |
| `mime` | 可选，字符串，形如 `type/subtype`（正则 `ARTIFACT_MIME_RE`）；省略或空串时取 `guess_mime(path)` |
| 正文 | `content`（UTF-8 文本）与 `content_base64`（标准 base64，不含换行）必须恰好出现一个；编码后的字节数上限 `ARTIFACT_CONTENT_MAX_BYTES = 512 * 1024`（524288 字节） |
| `source_session` | `source_kind` 为 `session` 时必填，其它来源不允许出现；取值匹配 `^[A-Za-z0-9_-]{1,200}$`，原样记进记录的 `source_session` 字段（此时 `source_run` 为空串） |
| `source_run` | `source_kind` 为 `upload` 时可选，`session` 时不允许出现；取值匹配 `^[A-Za-z0-9_-]{1,200}$`，且 `FlowStore.get_run(source_run)` 必须能读到 `team_id` 等于本团队的运行记录 |
| `source_member` | 可选；取值匹配 `^[A-Za-z0-9_-]{1,200}$`，且必须是该团队某个成员的 `member_id` |
| `actor` | 可选，操作者，与查询参数 `actor` 都交给 `_resolve_actor`；请求体优先 |

请求体出现上表之外的键时 422。`POST` 只允许团队创建者（解析出的操作者等于 `team.created_by`）。

错误码（`team_not_found`、`mentor_permission_denied` 照抄 C-01 / C-02，其余为本规划新增）：

| HTTP | `detail` | 触发条件 |
| --- | --- | --- |
| 404 | `team_not_found` | 团队不存在 |
| 404 | `artifact_not_found` | `artifact_id` 在该团队的索引里不存在 |
| 404 | `artifact_content_not_found` | 记录存在但正文取不到：文件内容与记录的 `digest` 不一致（含已被新版本覆盖的历史版本）、文件在磁盘上不存在、记录里的 `path` 不合法或经符号链接落在产物目录之外 |
| 403 | `mentor_permission_denied` | `POST` 的操作者不是团队创建者 |
| 422 | 对象 `{"code": "invalid_artifact_payload", "errors": [<消息>, ...]}` | 请求体或查询参数不合法，含 `source_kind` 为 `flow_run` |
| 500 | `flow_storage_corrupt` | `index.json` 读不出来（沿用 `ArtifactStorageCorruptError.code`） |

### 4.2 本子规划定下的取舍

| 编号 | 取舍 | 原因 |
| --- | --- | --- |
| D1 | 路由放在新文件 `agenticx/studio/artifact_routes.py`，注册点在 `server.py` 的 `if team_space_enabled():` 分支内、nat-06 追加的 `register_flow_routes(...)` 之后；路由里复用 `app.state.artifact_registry` 这同一个 `ArtifactRegistry` 实例 | 与流程运行器共用同一把索引锁，上传与运行器写索引不会交错；`team_routes.py` 与 `flow_routes.py` 一行不改 |
| D2 | 请求体正文二选一：`content`（UTF-8 文本）或 `content_base64`（标准 base64），必须恰好出现一个；字节数上限 524288 | 文本由桌面端直接提交，图片、表格等二进制文件只能走 base64；上限对齐 `desktop-share-artifacts.ts` 的 `MAX_ARTIFACT_BYTES = 512 * 1024` |
| D3 | `session` 来源：调用方提供 `path`、`title`、正文与 `source_session`；`source_session` 原样记进记录新增的独立字段 `source_session`，`source_run` 只用于 `flow_run` 来源；不校验会话是否存在，后端不接收绝对路径 | 2.2 节的结论；会话标识不借用 `source_run`，所以给记录追加可选的 `source_session`：空串不落盘（非会话来源的索引条目仍是 11 个键，nat-06 的既有断言不受影响），旧索引没有这个键时按空串读回；`session` 来源不接受 `source_run` |
| D4 | `flow_run` 来源只能由流程运行器调用 `ArtifactRegistry.register_artifact` 写入，`POST` 一律 422 | 防止调用方伪造「流程运行产出的产物」；运行器写入的记录自带 `source_run`，不需要经过接口 |
| D5 | 追溯校验：`source_run` 给出时用 `FlowStore.get_run(source_run)` 读取运行记录，读不到或 `run.team_id` 不等于本团队都记 `source_run not found`；`source_member` 给出时必须是本团队的 `member_id`；否则 422，两条都不满足时两条消息都在 `errors` 里；被引用的运行记录文件本身损坏时 500 `flow_storage_corrupt` | 验收门要求「产物追溯 run/member 可查」；运行记录统一经 `FlowStore` 读取，与 `GET /api/flows/runs/{run_id}` 同一个口径；`get_run` 会遍历全部团队目录，所以另外核对 `team_id`，跨团队的运行记录不算数 |
| D6 | `POST` 只允许团队创建者；读取不设权限 | 与 C-02「团队管理员（本地为团队创建者）可改…」以及 `create_member`、`update_team`、nat-06 的 D6 同一口径；桌面端写请求固定带 `actor: "local-owner"` |
| D7 | 历史版本正文不保留：`content` 接口在文件内容的 SHA-256 与记录的 `digest` 不一致时返回 404 `artifact_content_not_found` | 不改 nat-06 的登记逻辑；按 digest 判断比按版本号判断多覆盖一种情况：文件被外部改动后不再冒充登记时的内容 |
| D8 | 下载响应带 `Content-Disposition: attachment; filename*=UTF-8''<URL 编码的文件名>` 与 `X-Content-Type-Options: nosniff` | 产物可能是 HTML，强制下载可以避免在 Studio 同源下直接执行产物里的脚本 |
| D9 | 去重命中时 `POST` 返回已有记录（200），不用本次请求的 `title`、`mime`、来源字段覆盖它 | nat-06 的 D15 规定同路径同 digest 返回已有记录，本规划不改变它 |

## 5. 改动清单

### 5.1 `agenticx/team/artifacts.py`

- 位置一：`ArtifactRegistry.register_artifact` 的签名与第 4 步。锚点代码（nat-06 第 5.6 节写定的签名与 `mime = guess_mime(path)`）：

```python
    def register_artifact(self, team_id: str, *, path: str, title: str, content: Union[str, bytes],
                          source_kind: str, source_run: str = "", source_member: str = "") -> ArtifactRecord: ...
```

- 改之前：签名没有 `mime`；第 4 步固定写 `mime = guess_mime(path)`。
- 改之后：签名末尾追加 `mime: str = ""` 与 `source_session: str = ""`；第 4 步改成 `mime=mime if mime else guess_mime(path)` 并写入 `source_session=source_session`。其余五个步骤、第 3 步的去重判断、第 6 步的索引写入一行不改。

```python
    def register_artifact(self, team_id: str, *, path: str, title: str, content: Union[str, bytes],
                          source_kind: str, source_run: str = "", source_member: str = "",
                          mime: str = "", source_session: str = "") -> ArtifactRecord: ...
```

- 原因：上传请求要带 `mime`（第 4.1 节），而 `ARTIFACT_MIME_BY_SUFFIX` 只认识 `.md`、`.txt`、`.json`、`.csv`，图片、表格等文件没有它就会落成 `text/plain`；`mime` 缺省为空串时行为与 nat-06 完全一致，流程运行器的调用不受影响。`source_session` 是会话来源专用的独立字段（D3），缺省为空串，流程运行器的调用同样不受影响。

- 位置一之前：`ArtifactRecord` 追加可选字段，共三处小改动，既有 11 个字段的名称与顺序不变。
  - 在 `created_at` 之后追加 `source_session: str = ""`。
  - `to_dict()`：`asdict` 之后，`source_session` 为空串时把这个键删掉再返回（空串不落盘，非会话来源的索引条目仍是 11 个键）。
  - `from_dict()` 只取 `data` 里存在的字段；`_read_index` 的必需字段检查只针对没有默认值的字段（即原来的 11 个）。两者合起来，旧索引里没有 `source_session` 的记录按空串读回，缺少原 11 个字段中任何一个的条目仍抛 `ArtifactStorageCorruptError`。

- 位置二：模块末尾（`_atomic_write_bytes` 之后）追加下面这段；模块顶部的 `import` 只增加标准库的 `base64`、`re`、`MISSING`（`dataclasses`）与 `Tuple`（`typing`）。

```python
ARTIFACT_CONTENT_MAX_BYTES = 512 * 1024
ARTIFACT_TITLE_MAX = 200
ARTIFACT_SOURCE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,200}$")
ARTIFACT_MIME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,63}/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,63}$")
POST_SOURCE_KINDS = frozenset({"upload", "session"})
POST_PAYLOAD_KEYS = ("source_kind", "path", "title", "mime", "content", "content_base64",
                     "source_session", "source_run", "source_member", "actor")
_VERSION_KEYS = ("artifact_id", "version", "digest", "source_kind", "source_run", "source_member",
                "created_at", "source_session")

class ArtifactNotFoundError(ValueError):
    code = "artifact_not_found"

class ArtifactContentNotFoundError(ValueError):
    code = "artifact_content_not_found"

class ArtifactPayloadError(ValueError):
    code = "invalid_artifact_payload"
    def __init__(self, errors: List[str]) -> None: ...     # self.errors = errors

def validate_artifact_payload(payload: Any) -> Dict[str, Any]: ...
def find_artifact(records: List[ArtifactRecord], artifact_id: str) -> ArtifactRecord: ...
def filter_artifacts(records: List[ArtifactRecord], *, source_kind: str = "", source_run: str = "",
                     source_member: str = "", source_session: str = "") -> List[ArtifactRecord]: ...
def artifact_view(record: ArtifactRecord, records: List[ArtifactRecord]) -> Dict[str, Any]: ...
```

- `ArtifactRegistry` 追加一个方法：

```python
    def read_artifact_content(self, team_id: str, artifact_id: str) -> Tuple[ArtifactRecord, bytes]: ...
```

- `validate_artifact_payload(payload)`：返回可以直接展开给 `register_artifact` 的字典；按下面的顺序检查，把所有问题收进 `errors`，最后一次性抛 `ArtifactPayloadError(errors)`。
  1. `payload` 不是字典：抛 `["payload must be an object"]`，不再继续。
  2. 出现 `POST_PAYLOAD_KEYS` 之外的键：`f"unknown field: {按键名排序的第一个键}"`。
  3. `source_kind`：不是字符串记 `"source_kind must be a string"`；等于 `"flow_run"` 记 `"source_kind flow_run can only be written by the flow runner"`；不在 `POST_SOURCE_KINDS` 里记 `"source_kind must be upload or session"`。这三种情况下后面与来源种类有关的检查（第 8、9 步）按 `upload` 处理。
  4. `path`：`validate_artifact_path(path)` 抛 `ArtifactPathError` 时记 `"path must be a relative path without empty, '.' or '..' segments"`（不回显路径值）。
  5. `title`：不是字符串，或去掉首尾空白后长度不在 1 至 `ARTIFACT_TITLE_MAX` 之间，记 `"title must be a non-empty string of at most 200 characters"`。
  6. `mime`：缺省、`None` 或空串视为未提供；否则必须是匹配 `ARTIFACT_MIME_RE.fullmatch` 的字符串，不满足记 `"mime must look like type/subtype"`。
  7. 正文：`content` 与 `content_base64` 同时出现或都不出现，记 `"exactly one of content or content_base64 is required"` 并跳过本步其余检查。`content` 不是字符串记 `"content must be a string"`，否则按 UTF-8 编码成字节，超过 `ARTIFACT_CONTENT_MAX_BYTES` 记 `"content exceeds 524288 bytes"`。`content_base64` 不是字符串记 `"content_base64 must be a string"`；字符串长度超过 `4 * ((ARTIFACT_CONTENT_MAX_BYTES + 2) // 3)` 时先记 `"content exceeds 524288 bytes"`（不解码）；`base64.b64decode(value, validate=True)` 抛错记 `"content_base64 must be a valid base64 string"`；解码后超过上限记 `"content exceeds 524288 bytes"`。
  8. `source_session`：来源为 `session` 时缺省、`None` 或空白记 `"source_session is required when source_kind is session"`；否则不是匹配 `ARTIFACT_SOURCE_ID_RE` 的字符串记 `"source_session must be a string matching ^[A-Za-z0-9_-]{1,200}$"`。来源为 `upload` 时出现非空值记 `"source_session is only allowed when source_kind is session"`。
  9. `source_run`：缺省或 `None` 取空串；否则不是匹配 `ARTIFACT_SOURCE_ID_RE` 的字符串记 `"source_run must be a string matching ^[A-Za-z0-9_-]{1,200}$"`；来源为 `session` 且取值非空记 `"source_run is not allowed when source_kind is session"`。
  10. `source_member`：缺省或 `None` 取空串；否则不是匹配 `ARTIFACT_SOURCE_ID_RE` 的字符串记 `"source_member must be a string matching ^[A-Za-z0-9_-]{1,200}$"`。
  11. `errors` 非空时抛 `ArtifactPayloadError(errors)`；否则返回 `{"path": path, "title": title.strip(), "mime": mime, "content": <字节>, "source_kind": source_kind, "source_session": <来源为 session 时取 source_session，否则取空串>, "source_run": <来源为 session 时恒为空串，否则取 source_run>, "source_member": source_member}`。
- `find_artifact(records, artifact_id)`：返回第一条 `artifact_id` 相等的记录；找不到抛 `ArtifactNotFoundError("artifact not found")`。
- `filter_artifacts(records, source_kind=..., source_run=..., source_member=..., source_session=...)`：`source_kind` 非空且不在 `SOURCE_KINDS` 里时抛 `ArtifactPayloadError(["source_kind must be one of session, flow_run, upload"])`；四个参数非空时要求记录的同名字段相等；结果先按 `artifact_id` 升序排一次，再按 `created_at` 倒序做稳定排序；不修改入参列表。
- `artifact_view(record, records)`：`view = record.to_dict()` 后补上 `view["source_session"] = record.source_session`；`view["versions"]` 取 `records` 里 `path` 与 `record.path` 相等的记录，按 `version` 升序，每个元素只保留 `_VERSION_KEYS` 列出的 8 个键（同样先补上 `source_session`）；返回 `view`，键的顺序是 11 个字段、`source_session`、`versions`。
- `read_artifact_content(team_id, artifact_id)`：
  1. `record = find_artifact(self._read_index(team_id), artifact_id)`。
  2. `validate_artifact_path(record.path)` 抛 `ArtifactPathError` 时改抛 `ArtifactContentNotFoundError("artifact content not found")`。
  3. `base = self._artifacts_dir(team_id).resolve()`，`target = (base / record.path).resolve()`；`target.is_relative_to(base)` 为假时抛 `ArtifactContentNotFoundError`（符号链接指向目录外时 `resolve()` 之后不再落在目录内）。
  4. `target.read_bytes()` 抛 `OSError` 时抛 `ArtifactContentNotFoundError`。
  5. `hashlib.sha256(data).hexdigest()` 不等于 `record.digest` 时抛 `ArtifactContentNotFoundError`；否则返回 `(record, data)`。

原因：查询、过滤、视图与请求体校验都是纯函数，测试不需要磁盘；只有 `read_artifact_content` 碰文件，并且把路径校验、目录围栏、digest 核对放在同一个地方。

### 5.2 `agenticx/studio/artifact_routes.py`

- 位置：新文件，放在 `agenticx/studio/team_routes.py` 旁边。
- 改之后（模块骨架）：

```python
def register_artifact_routes(app: FastAPI, *, registry: TeamRegistry,
                              check_token: Callable[[Optional[str]], None]) -> None:
    """Attach /api/teams/{team_id}/artifacts* routes. 只在 AGX_TEAM_SPACE 开启时由 server.py 调用。"""

def _require_team(registry: TeamRegistry, team_id: str) -> Team: ...
def _check_source(registry: TeamRegistry, store: FlowStore, team_id: str, data: Dict[str, Any]) -> None: ...
def _content_disposition(path: str) -> str: ...
def _artifact_http_error(exc: Exception) -> HTTPException: ...
```

- 依赖：`from urllib.parse import quote`；`from fastapi import FastAPI, Header, HTTPException, Query, Response`；`from agenticx.flow.store import FlowNotFoundError, FlowStorageCorruptError, FlowStore`（只从 `agenticx.flow.store` 导入，不修改 `agenticx/flow/`）；`from agenticx.studio.team_routes import _resolve_actor, _team_http_error`；`from agenticx.team.artifacts import ARTIFACT_MIME_RE, ArtifactContentNotFoundError, ArtifactNotFoundError, ArtifactPayloadError, ArtifactRegistry, ArtifactStorageCorruptError, artifact_view, filter_artifacts, find_artifact, validate_artifact_payload`；`from agenticx.team.registry import Team, TeamPermissionDeniedError, TeamRegistry, TeamRegistryError`。
- `register_artifact_routes` 开头的装配：

```python
    if getattr(app.state, "_artifact_routes_registered", False):
        return
    app.state._artifact_routes_registered = True

    artifacts = getattr(app.state, "artifact_registry", None)
    if artifacts is None:
        artifacts = ArtifactRegistry(registry.root)
        app.state.artifact_registry = artifacts

    store = getattr(app.state, "flow_store", None)
    if store is None:
        store = FlowStore(registry)
```

- `_require_team(registry, team_id)`：`team = registry.get_team(team_id)`，为 `None` 时 `raise HTTPException(status_code=404, detail="team_not_found")`，否则返回 `team`（写法同 `team_routes.get_team`）。
- `_check_source(registry, store, team_id, data)`：`errors = []`；`data["source_run"]` 非空时调用 `store.get_run(data["source_run"])`，抛 `FlowNotFoundError` 或读到的 `run.team_id != team_id` 记 `"source_run not found"`（`get_run` 会遍历全部团队目录，所以另外核对 `team_id`；`FlowStorageCorruptError` 不接，由路由转成 500）；`data["source_member"]` 非空时，`registry.list_members(team_id)` 里没有 `member_id` 相等的成员记 `"source_member not found"`；`errors` 非空时抛 `ArtifactPayloadError(errors)`。`session` 来源不允许带 `source_run`，所以只有 `upload` 来源会读取运行记录。
- `_content_disposition(path)`：`name = path.rsplit("/", 1)[-1]`，返回 `f"attachment; filename*=UTF-8''{quote(name, safe='')}"`。
- `_artifact_http_error(exc)` 的映射：

| 异常 | 结果 |
| --- | --- |
| `TeamRegistryError` | `return _team_http_error(exc)` |
| `ArtifactPayloadError` | `HTTPException(status_code=422, detail={"code": exc.code, "errors": exc.errors})` |
| `ArtifactNotFoundError`、`ArtifactContentNotFoundError` | `HTTPException(status_code=404, detail=exc.code)` |
| `ArtifactStorageCorruptError`、`FlowStorageCorruptError` | `HTTPException(status_code=500, detail="flow_storage_corrupt")` |

- 各路由的要点（每个路由第一句 `check_token(x_agx_desktop_token)`，形参 `x_agx_desktop_token: str | None = Header(default=None)`）：
  - `GET /api/teams/{team_id}/artifacts`：形参 `source_kind: str = Query(default="")`、`source_run: str = Query(default="")`、`source_member: str = Query(default="")`、`source_session: str = Query(default="")`；先 `_require_team`；`try` 里 `records = artifacts.list_artifacts(team_id)`，`selected = filter_artifacts(records, source_kind=source_kind.strip(), source_run=source_run.strip(), source_member=source_member.strip(), source_session=source_session.strip())`；`except (ArtifactPayloadError, ArtifactStorageCorruptError) as exc: raise _artifact_http_error(exc)`；返回 `{"artifacts": [artifact_view(r, records) for r in selected]}`。
  - `POST /api/teams/{team_id}/artifacts`：形参 `payload: dict[str, Any]`、`actor: str | None = Query(default=None)`；先 `team = _require_team(registry, team_id)`；`resolved_actor = _resolve_actor(payload, actor)`，不等于 `team.created_by` 时 `raise _team_http_error(TeamPermissionDeniedError("mentor_permission_denied"))`；`try` 里依次执行 `data = validate_artifact_payload(payload)`、`_check_source(registry, store, team_id, data)`、`record = artifacts.register_artifact(team_id, path=data["path"], title=data["title"], content=data["content"], source_kind=data["source_kind"], source_run=data["source_run"], source_member=data["source_member"], source_session=data["source_session"], mime=data["mime"])`、`records = artifacts.list_artifacts(team_id)`；`except (TeamRegistryError, ArtifactPayloadError, ArtifactStorageCorruptError, FlowStorageCorruptError) as exc: raise _artifact_http_error(exc)`；返回 `{"artifact": artifact_view(record, records)}`。
  - `GET /api/teams/{team_id}/artifacts/{artifact_id}`：先 `_require_team`；`try` 里 `records = artifacts.list_artifacts(team_id)`、`record = find_artifact(records, artifact_id)`；`except (ArtifactNotFoundError, ArtifactStorageCorruptError) as exc: raise _artifact_http_error(exc)`；返回 `{"artifact": artifact_view(record, records)}`。
  - `GET /api/teams/{team_id}/artifacts/{artifact_id}/content`：先 `_require_team`；`try` 里 `record, data = artifacts.read_artifact_content(team_id, artifact_id)`；`except (ArtifactNotFoundError, ArtifactContentNotFoundError, ArtifactStorageCorruptError) as exc: raise _artifact_http_error(exc)`；`media_type = record.mime if ARTIFACT_MIME_RE.fullmatch(record.mime) else "application/octet-stream"`；返回 `Response(content=data, media_type=media_type, headers={"Content-Disposition": _content_disposition(record.path), "X-Content-Type-Options": "nosniff"})`。

原因：接口集合覆盖 C-06 的三个接口加一个正文下载；令牌、开关、错误转换、操作者解析与团队路由保持同一套写法；`media_type` 的复核只针对手工改过的索引，防止把带换行的 `mime` 写进响应头。

### 5.3 `agenticx/studio/server.py`

- 位置：`create_studio_app` 函数内，团队路由注册块（起草时第 2505-2512 行）。nat-06 落地后，这段的末尾是下面两行（nat-06 第 5.8 节追加的内容），本规划以它为锚点：

```python
        from agenticx.studio.flow_routes import register_flow_routes

        register_flow_routes(app, registry=team_registry, check_token=_check_token)
```

- 改之前：`if team_space_enabled():` 分支在 `register_flow_routes(app, registry=team_registry, check_token=_check_token)` 之后就结束。
- 改之后：在它下面、同一个 `if` 分支内追加一段空行与两行代码：

```python
        from agenticx.studio.artifact_routes import register_artifact_routes

        register_artifact_routes(app, registry=team_registry, check_token=_check_token)
```

- 原因：产物路由与团队路由、流程路由受同一个开关控制、共用同一个 `TeamRegistry`；排在 `register_flow_routes` 之后，`app.state.artifact_registry` 已经挂好，产物路由与流程运行器用的是同一个实例。只加一次调用，`_studio_lifespan` 与其它路由注册代码一行不改。

### 5.4 `tests/test_team_artifacts.py`

- 位置：新文件。
- 改之后（固定的构造数据）：
  - `rec(artifact_id, path, version=1, created_at="2026-01-01T00:00:00+00:00", source_kind="upload", source_run="", source_member="", source_session="", content=b"x")`：返回 `ArtifactRecord(team_id="t1", artifact_id=artifact_id, path=path, title=path, mime="text/plain", digest=hashlib.sha256(content).hexdigest(), version=version, source_kind=source_kind, source_run=source_run, source_member=source_member, created_at=created_at, source_session=source_session)`。
  - `write_index(root, team_id, records)`：把 `{"artifacts": [r.to_dict() for r in records]}` 用 `json.dumps` 写到 `<root>/<team_id>/artifacts/index.json`，父目录不存在时先创建。
- 原因：纯函数用例直接构造记录，不依赖系统时钟；读取用例通过手写索引模拟被改过的记录。

### 5.5 `tests/test_artifact_api.py`

- 位置：新文件。
- 改之后（固定的夹具与构造数据）：
  - 夹具 `artifact_client` 照抄 `tests/test_team_api.py` 的 `team_client`（设置 `AGX_HOME`、清除 `AGENTICX_HOME`、`AGX_TEAM_SPACE`、`AGX_DESKTOP_TOKEN`、`create_studio_app()`、`TestClient(app)`），产出 `(client, app, root)`，`root = tmp_path / "agx_home" / "teams"`。
  - `create_team(client, name="产物队", actor=None)`：`POST /api/teams` 建队，再 `POST /api/teams/<team_id>/members` 创建一个 agent 成员（`avatar_id` 为 `"av-1"`）；`actor` 为 `None` 时两个请求都不带 `actor`，否则两个请求体都带 `"actor": actor`（建成员同样要求团队创建者）；返回 `(team_id, member_id)`。
  - `upload(client, team_id, **body)`：`client.post(f"/api/teams/{team_id}/artifacts", json=body)`。
  - `write_run_file(root, team_id, run_id)`：在 `<root>/<team_id>/flow_runs/<run_id>.json` 写入一条完整的运行记录（14 个键：`run_id, team_id, flow_id="f1", flow_version="1.1.0", status="succeeded", current_node_id=None, definition={}, node_runs={}, artifact_refs=[], returns=[], error=None, created_by="local-owner", created_at, updated_at`）。
  - `ScriptedExecutor(outputs)`：`execute(request)` 返回 `outputs.get(request.node_id, f"{request.node_id} done")`，保证任何用例都不触达真实模型。
  - 流程 J：节点 `write`（`role_step`，`config` 为 `{"agent_id": <member_id>, "instruction": "撰写", "output_contract": "markdown"}`）、`save`（`artifact_out`，`config` 为 `{"title_template": "报告", "path_template": "reports/{{run_id}}.md", "source_node": "write"}`）；边 `write->save`；`version` 为 `"1.1.0"`。
- 原因：接口用例全部经由 `create_studio_app()` 创建的应用，覆盖开关、令牌与注册点；真实运行器用例只用两个节点的流程，证明运行器写入的记录能被接口追到。

## 6. FR / NFR / AC

测试文件简称：`产物查询测试文件` 指 `tests/test_team_artifacts.py`；`产物接口测试文件` 指 `tests/test_artifact_api.py`。下面的状态写成字典或 JSON 字面量时，`None` 表示 Python 的 `None`，`True`、`False` 表示布尔值；`sha256(x)` 指 `hashlib.sha256(x).hexdigest()`。

- **FR-1**：WHEN 调用 `validate_artifact_payload(payload)`，THEN 合法的请求体被规范化为可以直接交给 `register_artifact` 的字典（`content` 是字节，`title` 去掉首尾空白，`mime` 未提供时为空串，`session` 来源的 `source_session` 取请求里的 `source_session` 且 `source_run` 为空串，其它来源的 `source_session` 为空串）；WHEN 请求体不合法，THEN 抛 `ArtifactPayloadError`，`errors` 按第 5.1 节的检查顺序列出全部问题。
  - AC-1.1：`产物查询测试文件` 的 `test_validate_artifact_payload_accepts_upload_session_and_base64`：`validate_artifact_payload({"source_kind": "upload", "path": "docs/plan.md", "title": " 计划 ", "mime": "text/markdown", "content": "# 计划", "source_run": "run-1", "source_member": "m-1", "actor": "alice"})` 等于 `{"path": "docs/plan.md", "title": "计划", "mime": "text/markdown", "content": "# 计划".encode(), "source_kind": "upload", "source_run": "run-1", "source_member": "m-1", "source_session": ""}`；`validate_artifact_payload({"source_kind": "upload", "path": "img/a.png", "title": "图", "content_base64": base64.b64encode(b"\x89PNG\r\n\x1a\n").decode()})` 的 `content == b"\x89PNG\r\n\x1a\n"`、`mime == ""`；`validate_artifact_payload({"source_kind": "session", "path": "s.md", "title": "s", "content": "x", "source_session": "sess-1"})` 的 `source_kind == "session"`、`source_session == "sess-1"`、`source_run == ""`、`source_member == ""`；`content` 恰为 524288 个字节的 `upload` 请求体被接受。
  - AC-1.2：`产物查询测试文件` 的 `test_validate_artifact_payload_reports_every_problem`：对下表每个请求体断言抛 `ArtifactPayloadError` 且 `errors` 等于给定列表。公共部分为 `{"path": "a.md", "title": "t", "content": "x"}`，只写出被改动的键；标注「去掉 `content`」的两行不带 `content`（同时带两个正文键会先触发「恰好一个」）。

    | 请求体 | `errors` |
    | --- | --- |
    | `{"source_kind": "flow_run", ...}` | `["source_kind flow_run can only be written by the flow runner"]` |
    | `{"source_kind": "other", ...}` | `["source_kind must be upload or session"]` |
    | `{"source_kind": ["upload"], ...}` | `["source_kind must be a string"]` |
    | `{"source_kind": "upload", ..., "content_base64": "eA=="}` | `["exactly one of content or content_base64 is required"]` |
    | `{"source_kind": "upload", ...}` 且去掉 `content` | `["exactly one of content or content_base64 is required"]` |
    | `{"source_kind": "upload", ..., "content": "x" * 524289}` | `["content exceeds 524288 bytes"]` |
    | `{"source_kind": "upload", ..., "content_base64": "not base64"}`（去掉 `content`） | `["content_base64 must be a valid base64 string"]` |
    | `{"source_kind": "upload", ..., "content_base64": base64.b64encode(b"x" * 524289).decode()}`（去掉 `content`） | `["content exceeds 524288 bytes"]` |
    | `{"source_kind": "upload", "path": "../escape.md", ...}` | `["path must be a relative path without empty, '.' or '..' segments"]` |
    | `{"source_kind": "upload", ..., "bogus": 1}` | `["unknown field: bogus"]` |
    | `{"source_kind": "upload", "title": "  ", ...}` | `["title must be a non-empty string of at most 200 characters"]` |
    | `{"source_kind": "upload", ..., "mime": "text"}` | `["mime must look like type/subtype"]` |
    | `{"source_kind": "session", ...}`（没有 `source_session`） | `["source_session is required when source_kind is session"]` |
    | `{"source_kind": "session", ..., "source_session": "../x"}` | `["source_session must be a string matching ^[A-Za-z0-9_-]{1,200}$"]` |
    | `{"source_kind": "session", ..., "source_session": "s1", "source_run": "r1"}` | `["source_run is not allowed when source_kind is session"]` |
    | `{"source_kind": "upload", ..., "source_session": "s1"}` | `["source_session is only allowed when source_kind is session"]` |
    | `{"source_kind": "upload", ..., "source_run": "../../x"}` | `["source_run must be a string matching ^[A-Za-z0-9_-]{1,200}$"]` |
    | `{"source_kind": "upload", ..., "source_member": "m y"}` | `["source_member must be a string matching ^[A-Za-z0-9_-]{1,200}$"]` |

    另外断言：`validate_artifact_payload({"source_kind": "upload", "path": "/abs/a.md", "title": "", "content": "x", "bogus": 1, "mime": "x"})` 的 `errors == ["unknown field: bogus", "path must be a relative path without empty, '.' or '..' segments", "title must be a non-empty string of at most 200 characters", "mime must look like type/subtype"]`，且 `"abs" not in str(exc.errors)`；`validate_artifact_payload([])` 的 `errors == ["payload must be an object"]`。

- **FR-2**：WHEN 调用 `filter_artifacts`、`find_artifact`、`artifact_view`，THEN 列表按 `source_kind`、`source_run`、`source_member`、`source_session` 精确过滤并按 `created_at` 倒序排列；`artifact_view` 输出 13 个键，`versions` 是同路径全部版本按 `version` 升序的列表（每个元素 8 个键）；`source_kind` 取值非法时抛 `ArtifactPayloadError`；`artifact_id` 不存在时抛 `ArtifactNotFoundError`。
  - AC-2.1：`产物查询测试文件` 的 `test_filter_artifacts_filters_and_sorts_newest_first`：`a1 = rec("a1", "a.md", created_at="2026-01-02T00:00:00+00:00")`、`b1 = rec("b1", "b.md", created_at="2026-01-03T00:00:00+00:00", source_kind="flow_run", source_run="r1", source_member="m1")`、`c1 = rec("c1", "c.md", created_at="2026-01-01T00:00:00+00:00", source_kind="session", source_session="s1")`、`d1 = rec("d1", "d.md", created_at="2026-01-03T00:00:00+00:00")`，`records = [a1, b1, c1, d1]`；断言 `[r.artifact_id for r in filter_artifacts(records)] == ["b1", "d1", "a1", "c1"]`（同一时间按 `artifact_id` 升序）；`filter_artifacts(records, source_kind="flow_run")` 的 `artifact_id` 列表为 `["b1"]`；`source_session="s1"` 为 `["c1"]`；`source_run="s1"` 为 `[]`；`source_member="m1"` 为 `["b1"]`；`source_kind="upload", source_member="m1"` 为 `[]`；调用后 `records` 的顺序仍是 `[a1, b1, c1, d1]`。
  - AC-2.2：`产物查询测试文件` 的 `test_artifact_view_lists_same_path_versions_in_order`：`a1 = rec("a1", "a.md", version=1, created_at="2026-01-01T00:00:00+00:00")`、`a2 = rec("a2", "a.md", version=2, created_at="2026-01-02T00:00:00+00:00", source_kind="flow_run", source_run="r1", source_member="m1", content=b"v2")`、`b1 = rec("b1", "b.md")`，`records = [b1, a2, a1]`；`view = artifact_view(a2, records)`；断言 `list(view.keys()) == ["team_id", "artifact_id", "path", "title", "mime", "digest", "version", "source_kind", "source_run", "source_member", "created_at", "source_session", "versions"]`，`view["artifact_id"] == "a2"`，`view["versions"] == [{"artifact_id": "a1", "version": 1, "digest": sha256(b"x"), "source_kind": "upload", "source_run": "", "source_member": "", "created_at": "2026-01-01T00:00:00+00:00", "source_session": ""}, {"artifact_id": "a2", "version": 2, "digest": sha256(b"v2"), "source_kind": "flow_run", "source_run": "r1", "source_member": "m1", "created_at": "2026-01-02T00:00:00+00:00", "source_session": ""}]`；`artifact_view(a1, records)["versions"] == view["versions"]`；`len(artifact_view(b1, records)["versions"]) == 1`。
  - AC-2.3：`产物查询测试文件` 的 `test_find_artifact_and_invalid_filter_kind`：`find_artifact([a1, a2], "a2") is a2`；`find_artifact([a1], "missing")` 抛 `ArtifactNotFoundError` 且 `code == "artifact_not_found"`；`filter_artifacts([a1], source_kind="bogus")` 抛 `ArtifactPayloadError` 且 `errors == ["source_kind must be one of session, flow_run, upload"]`。
  - AC-2.4：`产物查询测试文件` 的 `test_artifact_view_exposes_source_session_of_session_records`：`s1 = rec("s1", "s.md", source_kind="session", source_session="sess-1")`，`artifact_view(s1, [s1])` 的 `source_run == ""`、`source_session == "sess-1"`、`versions[0]["source_session"] == "sess-1"`。

- **FR-3**：WHEN 团队创建者 `POST` 一个 `source_kind` 为 `upload` 的请求，THEN 正文写到 `teams/<team_id>/artifacts/<path>`，索引新增一条 `source_kind` 为 `upload` 的记录，响应为 `{artifact}`；同路径同 `digest` 返回已有记录，同路径不同 `digest` 生成 `version` 加 1 的新记录；给了 `mime` 就用 `mime`，没给按后缀推断；之后 `GET .../content` 能下载到同样的字节，`Content-Type` 为记录的 `mime`。
  - AC-3.1：`产物查询测试文件` 的 `test_register_artifact_uses_given_mime_and_dedups_without_rewriting`：`registry = ArtifactRegistry(tmp_path / "teams")`；`first = registry.register_artifact("team-1", path="img/a.png", title="p", content=b"\x89PNG", source_kind="upload", mime="image/png")`，断言 `first.mime == "image/png"`、`first.version == 1`；同样的调用再来一次，断言返回的 `artifact_id` 等于 `first.artifact_id`、`len(registry.list_artifacts("team-1")) == 1`；第三次调用改成 `mime="text/plain"`，断言返回记录的 `mime == "image/png"`（去重命中不改写）；`registry.register_artifact("team-1", path="notes/a.txt", title="n", content="n", source_kind="upload")` 的 `mime == "text/plain"`。
  - AC-3.2：`产物接口测试文件` 的 `test_upload_text_dedup_new_version_and_download_via_api`：`team_id, _ = create_team(client)`；`upload(client, team_id, source_kind="upload", path="docs/plan.md", title="计划", mime="text/markdown", content="# 计划")` 断言响应码 200、键集合为 `{"artifact"}`、`artifact` 的键按顺序为第 4.1 节的 13 个键，且 `team_id == team_id`、`path == "docs/plan.md"`、`title == "计划"`、`mime == "text/markdown"`、`digest == sha256("# 计划".encode())`、`version == 1`、`source_kind == "upload"`、`source_run == ""`、`source_member == ""`、`source_session == ""`、`created_at` 非空、`artifact_id` 匹配 `^[0-9a-f]{12}$`、`versions == [{"artifact_id": <该 artifact_id>, "version": 1, "digest": <同上>, "source_kind": "upload", "source_run": "", "source_member": "", "source_session": "", "created_at": <同上>}]`；文件 `root / team_id / "artifacts" / "docs" / "plan.md"` 的内容为 `b"# \xe8\xae\xa1\xe5\x88\x92"`；同样的请求再发一次，断言 `artifact_id` 不变；把 `content` 换成 `"# 计划 v2"` 再发一次，断言得到新的 `artifact_id`、`version == 2`、`versions` 长度为 2、第一个元素的 `artifact_id` 是第一次的 `artifact_id`；`GET /api/teams/<team_id>/artifacts/<v2 的 artifact_id>` 断言 200、`artifact["version"] == 2`；`GET .../artifacts/<v2 的 artifact_id>/content` 断言 200、`resp.content == "# 计划 v2".encode()`、`resp.headers["content-type"].startswith("text/markdown")`、`resp.headers["content-disposition"] == "attachment; filename*=UTF-8''plan.md"`、`resp.headers["x-content-type-options"] == "nosniff"`。
  - AC-3.3：`产物接口测试文件` 的 `test_upload_base64_uses_mime_and_defaults_mime_by_suffix`：`team_id, _ = create_team(client)`；`payload = b"\x89PNG\r\n\x1a\n"`；`resp = upload(client, team_id, source_kind="upload", path="img/a.png", title="图", mime="image/png", content_base64=base64.b64encode(payload).decode())`，断言 200、`artifact["mime"] == "image/png"`、`artifact["digest"] == sha256(payload)`；`GET .../artifacts/<artifact_id>/content` 断言 `resp.content == payload`、`resp.headers["content-type"] == "image/png"`、`resp.headers["content-disposition"] == "attachment; filename*=UTF-8''a.png"`；不带 `mime` 再上传 `path="notes/b.txt"`、`content="b"`，断言 `artifact["mime"] == "text/plain"`。

- **FR-4**：WHEN `POST` 一个 `source_kind` 为 `session` 的请求，THEN 登记 `source_kind` 为 `session`、`source_session` 等于请求里的 `source_session`、`source_run` 为空串的记录，后端不查询任何会话存储；WHEN 缺少 `source_session`、`session` 来源带 `source_run`，或 `upload` 来源带 `source_session`，THEN 422。
  - AC-4.1：`产物接口测试文件` 的 `test_session_source_is_registered_without_session_lookup`：`team_id, _ = create_team(client)`；`resp = upload(client, team_id, source_kind="session", path="sessions/report.md", title="会话报告", content="正文", source_session="0b0f5d2e-9c3a-4c1e-8a7f-1d2e3f4a5b6c")`，断言 200、`artifact["source_kind"] == "session"`、`artifact["source_session"] == "0b0f5d2e-9c3a-4c1e-8a7f-1d2e3f4a5b6c"`、`artifact["source_run"] == ""`、`artifact["source_member"] == ""`、`artifact["mime"] == "text/markdown"`，文件 `root / team_id / "artifacts" / "sessions" / "report.md"` 的内容为 `b"\xe6\xad\xa3\xe6\x96\x87"`；`GET /api/teams/<team_id>/artifacts?source_session=0b0f5d2e-9c3a-4c1e-8a7f-1d2e3f4a5b6c` 的 `artifacts` 只有这条记录，`?source_run=0b0f5d2e-9c3a-4c1e-8a7f-1d2e3f4a5b6c` 的 `artifacts` 为空列表；`source_session` 换成 `"not-a-registered-session"` 再登记到 `sessions/other.md`，断言 200（后端不校验会话）；`upload(client, team_id, source_kind="session", path="s.md", title="t", content="x")` 断言 422 且 `detail == {"code": "invalid_artifact_payload", "errors": ["source_session is required when source_kind is session"]}`；`upload(client, team_id, source_kind="session", path="s.md", title="t", content="x", source_session="s1", source_run="r1")` 断言 422 且 `detail["errors"] == ["source_run is not allowed when source_kind is session"]`；`upload(client, team_id, source_kind="upload", path="s.md", title="t", content="x", source_session="s1")` 断言 422 且 `detail["errors"] == ["source_session is only allowed when source_kind is session"]`。
  - AC-4.2：`产物查询测试文件` 的 `test_source_session_is_kept_separate_from_source_run`：`register_artifact("team-1", path="s.md", title="s", content="x", source_kind="session", source_session="sess-1")` 返回的记录 `source_run == ""`、`source_session == "sess-1"`；`register_artifact("team-1", path="r.md", title="r", content="x", source_kind="flow_run", source_run="run-1")` 返回的记录 `source_session == ""`；`index.json` 里会话来源的条目带 `source_session`，流程运行来源的条目不带它（仍是 11 个键）。
  - AC-4.3：`产物查询测试文件` 的 `test_index_without_source_session_key_reads_back_as_empty`：手写一条只有 11 个键的旧格式记录，`list_artifacts` 读回的 `source_session == ""`；条目缺少必需字段（如只有 `team_id`）时仍抛 `ArtifactStorageCorruptError`。

- **FR-5**：WHEN `POST` 的 `source_kind` 为 `flow_run`，或请求体不合法，THEN 返回 422 `invalid_artifact_payload`，不写文件、不新增索引；WHEN 团队不存在，THEN 404 `team_not_found`；WHEN 操作者不是团队创建者，THEN 403 `mentor_permission_denied`。
  - AC-5.1：`产物接口测试文件` 的 `test_post_rejects_flow_run_source_and_invalid_payloads`：`team_id, _ = create_team(client)`；`upload(client, team_id, source_kind="flow_run", path="reports/fake.md", title="伪造", content="x", source_run="run-1")` 断言 422 且 `detail == {"code": "invalid_artifact_payload", "errors": ["source_kind flow_run can only be written by the flow runner"]}`；对下列请求逐个断言 422 且 `detail["code"] == "invalid_artifact_payload"`：`path="../escape.md"`（`detail["errors"] == ["path must be a relative path without empty, '.' or '..' segments"]`，`"escape" not in resp.text`）、`path="/etc/hosts"`（同一条消息，`"etc" not in resp.text`）、`content` 与 `content_base64` 同时出现、两个都不带、`content` 为 524289 个字符、`content_base64="not base64"`、`title=""`、`mime="text"`、多带 `"bogus": 1`（`detail["errors"] == ["unknown field: bogus"]`）；最后断言 `GET /api/teams/<team_id>/artifacts` 为 `{"artifacts": []}`、`root / team_id / "artifacts"` 目录不存在、`root / team_id / "escape.md"` 与 `root / "escape.md"` 都不存在。
  - AC-5.2：`产物接口测试文件` 的 `test_post_requires_existing_team_and_team_creator`：`client.post("/api/teams/missing/artifacts", json={"source_kind": "upload", "path": "a.md", "title": "t", "content": "x"})` 断言 404 且 `detail == "team_not_found"`；`team_id, _ = create_team(client, name="权限队", actor="alice")`；同一个上传请求带 `"actor": "bob"`、不带 `actor`、带 `"actor": "alice"` 三次，断言前两次 403 且 `detail == "mentor_permission_denied"`、第三次 200；`client.post(f"/api/teams/{team_id}/artifacts?actor=bob", json=<不带 actor 的请求体>)` 断言 403；两次 403 之后 `GET /api/teams/<team_id>/artifacts` 的 `artifacts` 为空列表。

- **FR-6**：WHEN `POST` 带 `source_run` 或 `source_member`，THEN 运行记录文件或成员必须存在于本团队，否则 422；WHEN 流程运行器写入一条产物，THEN 列表与详情接口能按 `source_run`、`source_member` 查到这条记录并读到对应字段。
  - AC-6.1：`产物接口测试文件` 的 `test_source_run_and_member_must_exist_to_register`：`team_id, member_id = create_team(client)`；`write_run_file(root, team_id, "run-1")`；`resp = upload(client, team_id, source_kind="upload", path="docs/with-source.md", title="带来源", content="x", source_run="run-1", source_member=member_id)`，断言 200、`artifact["source_kind"] == "upload"`、`artifact["source_run"] == "run-1"`、`artifact["source_member"] == member_id`；`source_run="run-missing"` 断言 422 且 `detail["errors"] == ["source_run not found"]`；`source_member="ghost"` 断言 422 且 `detail["errors"] == ["source_member not found"]`；两个都给错时断言 `detail["errors"] == ["source_run not found", "source_member not found"]`；`other_id, _ = create_team(client, name="另一队")` 后对 `other_id` 用 `source_run="run-1"` 断言 422 且 `detail["errors"] == ["source_run not found"]`（运行记录在别的团队目录下，不算数）；全部请求结束后 `GET /api/teams/<team_id>/artifacts` 只有 1 条记录。
  - AC-6.2：`产物接口测试文件` 的 `test_run_artifact_is_traceable_to_run_and_member_via_api`：`team_id, member_id = create_team(client)`；用 `member_id` 拼出流程 J，`flow_id = client.post("/api/flows", json={"team_id": team_id, "name": "产出流程", "definition": <流程 J>}).json()["flow"]["flow_id"]`；`app.state.flow_runner.executor = ScriptedExecutor({"write": "# 报告正文"})`；`run = client.post(f"/api/flows/{flow_id}/runs", json={"team_id": team_id}).json()["run"]`；`app.state.flow_runner.wait_for_status(run["run_id"], {"succeeded"})`；`ref = client.get(f"/api/flows/runs/{run['run_id']}").json()["run"]["artifact_refs"][0]`；断言 `ref["path"] == f"reports/{run['run_id']}.md"`、`ref["title"] == "报告"`；`client.get(f"/api/teams/{team_id}/artifacts?source_run={run['run_id']}")` 断言 200、`artifacts` 长度为 1、元素 `artifact_id == ref["artifact_id"]`、`source_kind == "flow_run"`、`source_run == run["run_id"]`、`source_session == ""`、`source_member == member_id`、`path == ref["path"]`、`title == "报告"`、`mime == "text/markdown"`、`version == 1`、`versions` 长度为 1；`?source_member={member_id}` 返回同一条记录；`?source_run=other-run` 的 `artifacts == []`；`GET .../artifacts/<artifact_id>` 的 `artifact["source_run"] == run["run_id"]`；`GET .../artifacts/<artifact_id>/content` 断言 200 且 `resp.content == "# 报告正文".encode()`。

- **FR-7**：WHEN 请求 `GET .../artifacts/{artifact_id}/content`，THEN 只读取解析后落在该团队产物目录内的文件，并且文件内容的 SHA-256 必须等于记录的 `digest`；WHEN 记录是已被覆盖的历史版本、文件不存在、记录里的 `path` 穿越目录或经符号链接指向目录外，THEN 404 `artifact_content_not_found`；WHEN `artifact_id` 不存在，THEN 404 `artifact_not_found`。
  - AC-7.1：`产物查询测试文件` 的 `test_read_artifact_content_rejects_escape_symlink_and_digest_mismatch`：`root = tmp_path / "teams"`，`registry = ArtifactRegistry(root)`；`v1 = registry.register_artifact("team-1", path="reports/out.md", title="r", content="v1", source_kind="upload")`，`v2 = registry.register_artifact("team-1", path="reports/out.md", title="r", content="v2", source_kind="upload")`；断言 `registry.read_artifact_content("team-1", v2.artifact_id) == (v2, b"v2")`；`read_artifact_content("team-1", v1.artifact_id)` 抛 `ArtifactContentNotFoundError` 且 `code == "artifact_content_not_found"`；`read_artifact_content("team-1", "missing")` 抛 `ArtifactNotFoundError` 且 `code == "artifact_not_found"`；删除文件 `teams/team-1/artifacts/reports/out.md` 后对 `v2.artifact_id` 抛 `ArtifactContentNotFoundError`。随后写入 `teams/team-1/team.yaml`（内容 `"name: t1\n"`），在 `teams/team-1/artifacts/` 下建符号链接 `link.md` 指向它，写入 `teams/team-1/artifacts/bad.md`（内容 `"xyz"`），`write_index(root, "team-1", [rec("link1escape1", "link.md", content=b"name: t1\n"), rec("evil1escape1", "../team.yaml", content=b"name: t1\n"), rec("bad1escape11", "bad.md", content=b"abc")])`；断言 `read_artifact_content("team-1", "link1escape1")`、`read_artifact_content("team-1", "evil1escape1")`、`read_artifact_content("team-1", "bad1escape11")` 都抛 `ArtifactContentNotFoundError`，三条依次对应「符号链接指向目录外」「路径穿越」「文件内容与 digest 不一致」。
  - AC-7.2：`产物接口测试文件` 的 `test_content_download_rejects_path_traversal_and_symlink`：`team_id, _ = create_team(client)`；经接口把 `reports/out.md` 登记两版（`content` 依次为 `"v1"`、`"v2"`）；`GET .../artifacts/<v2 的 artifact_id>/content` 断言 200、`resp.content == b"v2"`、`resp.headers["content-disposition"] == "attachment; filename*=UTF-8''out.md"`；`GET .../artifacts/<v1 的 artifact_id>/content` 断言 404 且 `detail == "artifact_content_not_found"`。随后读出 `root / team_id / "artifacts" / "index.json"`，在 `artifacts` 列表末尾追加三条 11 个字段齐全的记录（不带 `source_session`，读回时按空串处理）并写回：第一条为 `{"artifact_id": "evil1escape1", "path": "../team.yaml", "title": "e", "mime": "text/yaml", "digest": sha256(<team.yaml 的字节>), "version": 1, "source_kind": "upload", "source_run": "", "source_member": "", "team_id": <team_id>, "created_at": "2026-12-18T00:00:00+00:00"}`；第二条把它的 `artifact_id` 换成 `"link1escape1"`、`path` 换成 `"link.md"`；第三条为 `{"artifact_id": "bad1escape11", "path": "bad.md", "title": "b", "mime": "text/plain\r\nX-Injected: yes", "digest": sha256(b"bad"), "version": 1, "source_kind": "upload", "source_run": "", "source_member": "", "team_id": <team_id>, "created_at": "2026-12-18T00:00:00+00:00"}`。在 `root / team_id / "artifacts"` 下建符号链接 `link.md` 指向 `root / team_id / "team.yaml"`，写入文件 `bad.md`（内容 `"bad"`）。断言：`GET .../artifacts/evil1escape1/content` 与 `GET .../artifacts/link1escape1/content` 都返回 404 且 `detail == "artifact_content_not_found"`，两个响应的 `text` 都不包含 `产物队`（`team.yaml` 里的团队名）；`GET .../artifacts/bad1escape11/content` 返回 200、`resp.content == b"bad"`、`resp.headers["content-type"] == "application/octet-stream"`、`"x-injected" not in resp.headers`；删除文件 `root / team_id / "artifacts" / "reports" / "out.md"` 后 `GET .../artifacts/<v2 的 artifact_id>/content` 返回 404 且 `detail == "artifact_content_not_found"`；`GET .../artifacts/missing/content` 与 `GET .../artifacts/missing` 返回 404 且 `detail == "artifact_not_found"`；`GET /api/teams/missing/artifacts/x/content` 返回 404 且 `detail == "team_not_found"`。

- **FR-8**：WHEN `AGX_TEAM_SPACE` 关闭，THEN 四个产物接口都不注册（返回 404）且 `app.state` 上没有 `artifact_registry`；WHEN 配置了 `AGX_DESKTOP_TOKEN`，THEN 四个接口在令牌缺失或不匹配时返回 401，令牌正确时到达路由；WHEN `index.json` 读不出来，THEN 500 `flow_storage_corrupt`。
  - AC-8.1：`产物接口测试文件` 的 `test_artifact_routes_require_switch_and_token`：`AGX_TEAM_SPACE` 依次为 `"0"`、`"false"`、`" FALSE "` 时 `create_studio_app()` 后，`GET /api/teams/abc/artifacts`、`GET /api/teams/abc/artifacts/x`、`GET /api/teams/abc/artifacts/x/content` 与 `POST /api/teams/abc/artifacts` 请求体 `{}` 都返回 404，`getattr(app.state, "artifact_registry", None) is None`，`GET /api/groups` 返回 200；清除开关并设置 `AGX_DESKTOP_TOKEN` 为 `"secret-token"` 后，`GET /api/teams/abc/artifacts` 与 `POST /api/teams/abc/artifacts` 请求体 `{}` 在不带令牌与带错误令牌 `X-AGX-Desktop-Token: wrong` 时都返回 401，带 `X-AGX-Desktop-Token: secret-token` 时 `GET /api/teams/abc/artifacts` 返回 404 且 `detail == "team_not_found"`（令牌通过后到达路由）。
  - AC-8.2：`产物接口测试文件` 的 `test_corrupt_artifact_index_returns_500`：`team_id, _ = create_team(client)`；经接口登记 `a.md`；把 `root / team_id / "artifacts" / "index.json"` 覆盖为 `{"artifacts": [{"team_id": "x"}]}`，断言 `GET /api/teams/<team_id>/artifacts` 返回 500 且 `detail == "flow_storage_corrupt"`，`POST` 一个合法的 `upload` 请求返回 500 且 `detail == "flow_storage_corrupt"`，`GET .../artifacts/<已登记的 artifact_id>/content` 返回 500 且 `detail == "flow_storage_corrupt"`。

- **NFR-1**：零新增依赖，不新增环境变量；只用标准库与仓库里已有的 `fastapi`。`POST` 正文上限 524288 字节，超过就在解码前（base64）或编码后（文本）拒绝。
- **NFR-2**：所有产物路由第一句执行令牌校验；`content` 接口不读取解析后落在该团队产物目录之外的任何文件，错误消息只包含字段名与固定文案，不回显路径值、标题与正文。
- **NFR-3**：全部测试不触达真实模型：唯一执行流程的用例（AC-6.2）在启动运行之前把 `app.state.flow_runner.executor` 换成 `ScriptedExecutor`。

## 7. 测试命令

以下命令都在仓库根目录执行。运行前的前提：nat-06 已经合入本分支（`agenticx/team/artifacts.py`、`agenticx/flow/store.py`、`agenticx/studio/flow_routes.py` 与 `tests/test_flow_*.py` 在磁盘上）；除此外不需要准备，测试用 `tmp_path` 隔离 `AGX_HOME`，`tests/conftest.py` 还会把 `HOME` 重定向到临时目录。起草时的环境：Python 3.13.12、pytest 9.1.0、PyYAML 6.0.3、FastAPI 0.135.3。

本次改动新增的测试（2 个文件）：

```bash
cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_team_artifacts.py tests/test_artifact_api.py -q --no-cov
```

受本次改动影响的既有测试（回归）：`register_artifact` 追加了 `mime` 参数、`server.py` 多注册一组路由，所以 nat-06 的产物、运行器与接口测试和团队接口回归一起跑：

```bash
cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_flow_artifacts.py tests/test_flow_runner.py tests/test_flow_api.py tests/test_team_api.py tests/test_team_assistant_api.py -q --no-cov
```

起草时在未改动的代码上运行过其中的团队接口回归部分（`tests/test_team_api.py tests/test_team_assistant_api.py`）：18 passed。

### 7.1 完成判定

- 判定命令：`cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_team_artifacts.py tests/test_artifact_api.py tests/test_flow_artifacts.py tests/test_team_api.py tests/test_team_assistant_api.py -q --no-cov`

实施第一步先新增 `tests/test_team_artifacts.py`（此时 `ArtifactPayloadError`、`filter_artifacts`、`read_artifact_content` 等还不存在而导入失败），属于预期的先失败；5.1 落地后再新增 `tests/test_artifact_api.py`（此时路由未注册，四个接口返回 404），也是预期的先失败。

## 8. 回滚方式

- 开关：`AGX_TEAM_SPACE=0` 时 `server.py` 不注册 `/api/teams/{team_id}/artifacts*`（与 `/api/teams*`、`/api/flows*` 一起关闭，返回 404）。已经写在团队目录下的 `artifacts/` 保留在磁盘上，不被读取，也不影响其它功能。
- 提交范围：本规划对应一个提交，用 `git revert` 回退，共 5 个文件——新增的 `agenticx/studio/artifact_routes.py`、`tests/test_team_artifacts.py`、`tests/test_artifact_api.py` 被删除；`agenticx/team/artifacts.py` 去掉本规划追加的常量、异常类、4 个纯函数、`read_artifact_content` 与 `register_artifact` 的 `mime` 参数；`agenticx/studio/server.py` 只回退 5.3 追加的那一次调用。
- 回滚后没有数据迁移：`index.json` 里非会话来源的条目仍是 C-06 的 11 个字段；回滚前登记的会话来源条目多一个 `source_session` 键，nat-06 的 `from_dict` 只按字段名取值，多出来的键被忽略，留在团队目录里的记录由 nat-06 的 `list_artifacts` 照常读取，流程运行器的 `artifact_out` 不受影响。
- 以后要改变 D3（`source_session` 独立成字段）、D6（只有团队创建者能写）、D7（历史版本正文不保留）这三项取舍时，分别只涉及 `agenticx/team/artifacts.py` 的 `validate_artifact_payload`、`agenticx/studio/artifact_routes.py` 的 `POST` 路由与 `ArtifactRegistry.register_artifact` 的写入步骤，不改接口路径与响应形状。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
agenticx/team/artifacts.py
agenticx/studio/artifact_routes.py
agenticx/studio/server.py
tests/test_team_artifacts.py
tests/test_artifact_api.py
```

- 不得碰的文件或函数：
  - `agenticx/studio/server.py` 里除 5.3 那一处之外的任何代码，特别是 `_studio_lifespan`、`_check_token`、`create_studio_app` 的其它路由注册语句。
  - `agenticx/team/artifacts.py` 里 nat-06 已定稿的部分：`ArtifactRecord` 的既有 11 个字段、`validate_artifact_path`、`guess_mime`、`list_artifacts`、`_artifacts_dir`、`_index_path`、`_read_index`、`_atomic_write_bytes`、`ArtifactPathError`、`ArtifactStorageCorruptError`、`SOURCE_KINDS`、`ARTIFACT_MIME_BY_SUFFIX` 不得改；例外只有 5.1「位置一之前」写明的三处：`ArtifactRecord` 追加可选的 `source_session`，并相应调整 `to_dict`、`from_dict` 与 `_read_index` 的必需字段检查；`register_artifact` 只允许按 5.1 追加 `mime`、`source_session` 两个参数并改第 4 步的两行。
  - `agenticx/team/registry.py`、`agenticx/team/assistant.py`、`agenticx/team/avatar_sync.py`、`agenticx/team/__init__.py`（只允许 import，不修改）。
  - `agenticx/studio/team_routes.py`（只允许 import 其中的 `_resolve_actor` 与 `_team_http_error`，不修改）。
  - `agenticx/flow/` 下全部文件与 `agenticx/studio/flow_routes.py`（只允许 import `agenticx.flow.store` 里的 `FlowStore` 及其异常类，不修改）。
  - `desktop/`、`enterprise/` 下的全部文件。
  - 既有测试：`tests/test_team_api.py`、`tests/test_team_assistant_api.py`、`tests/test_team_registry.py`、`tests/test_team_assistant.py`、`tests/test_team_avatar_sync.py`，以及 nat-06 的 `tests/test_flow_definition.py`、`tests/test_flow_artifacts.py`、`tests/test_flow_runner.py`、`tests/test_flow_api.py`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

# Near 团队能力补齐 10：邀请链接与能力包

Planned-with: GLM-5.4
Suggested-Impl-Model: GLM-5.4
Plan-Kind: sub
Parent-Plan: 2026-12-18-near-agent-team-master

**起草时核对过的仓库状态：** 分支 `feat/near-agent-team`，HEAD `fe0a67347`（nat-01 至 nat-04 已落地；nat-06 的 `agenticx/flow/store.py` 起草时尚未落盘，本规划按它的 plan 第 5.3 节约定的函数名调用），2026-12-18。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

做完之后，团队创建者可以为团队生成一条带角色的邀请链接，拿到链接的人通过接口加入团队，链接过期、被撤销或已被使用后一律拒绝；团队创建者还可以把团队（成员、工牌与历史、能力注册表、flows）导出成一份不含原始会话、知识正文与凭据的 JSON 能力包，并把能力包导入成一个新团队，成员与 flow 的标识全部重新生成且引用关系保持正确，任何一步失败都整体回滚；导出、下载、导入与邀请的创建、接受、撤销都留下审计记录。

## 2. 根因与证据

对应主规划差距 G7（没有邀请链接与可安全分享的能力包），实现冻结契约 C-07 全部。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 桌面端密钥过滤口径是「按名称的关键词规则」，不扫正文：`function isSecretFileName(name: string): boolean`，名称转小写后满足任一条即判为秘密文件：等于 `.env`、以 `.env.` 开头、以 `.key` 或 `.pem` 结尾、以 `id_rsa` / `id_ed25519` / `id_ecdsa` / `id_dsa` 开头、包含 `credential` 或 `secret`。命中 的文件名永不采集 | `desktop/electron/desktop-share-artifacts.ts`：`isSecretFileName` | 67-81 |
| 同一文件的文件名口径：每个分享制品记为 `{path, title, mimeType, content}`，`path` 是相对根目录的路径（分隔符统一为 `/`），`title` 是文件名；按 `path` 去重并排序；上限 40 个、单个不超过 512KB；`sinceMs` 未知时返回空（fail-closed） | 同上：`collectShareArtifacts`、`MAX_ARTIFACT_BYTES`、`MAX_ARTIFACTS` | 31-33、87-161 |
| `chat_session_shares` 的撤销口径：记录带 `expiresAt` 与可空的 `revokedAt`；有效判定是 `!record.revokedAt && Date.parse(record.expiresAt) > now.getTime()`；撤销是「把 `revoked_at` 写成当前时间，不删记录」，条件带 `revoked_at is null`，更新到 0 行即视为不存在；撤销与写入一条 `revoked` 审计事件在同一个事务里完成，只有所有者能撤销 | `enterprise/apps/web-portal/src/lib/chat-history/sql-store.ts`：`shareIsActive`、`revokeShare`；`sharing.ts`：`revokeShare`、`authorizeActiveShare`；`enterprise/packages/db-schema/src/schema/chat-session-shares.ts`：`chatSessionShares` | sql-store.ts 252-254、1080-1097；sharing.ts 429-446、554-565；schema 15-28 |
| 同一套分享的审计口径：事件类型 `created` / `viewed` / `previewed` / `downloaded` / `revoked`，每条审计只存标识、操作者与时间，不存正文副本 | `enterprise/apps/web-portal/src/lib/chat-history/types.ts`：`ShareAuditEventType`、`ShareAuditEvent` | 67-77 |
| 桌面端没有注册任何深链协议：主进程只注册了本地媒体协议 `protocol.registerSchemesAsPrivileged([...LOCAL_MEDIA_SCHEME_PRIVILEGES]);`，协议名是 `export const LOCAL_MEDIA_SCHEME = "agx-media";`；打包配置里没有 `protocols` 一节；全仓库没有 `setAsDefaultProtocolClient` 调用；`app.on("second-instance", () => {` 不读取启动参数 | `desktop/electron/main.ts`、`desktop/electron/local-media-protocol.ts`、`desktop/electron-builder.yml` | main.ts 261、14948；local-media-protocol.ts 3；electron-builder.yml 1-67 |
| 团队与成员的落盘、原子写、操作者规范化：`def _atomic_write_text(path: Path, text: str) -> None:`、`def _normalize_actor(actor: Any) -> str:`、`def _teams_root() -> Path: return lazy_home_path(__name__, "TEAMS_ROOT", "teams")`、`_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")` | `agenticx/team/registry.py` | 29、33-35、49-53、331-341 |
| 现有权限判断（本规划一行不动）：`create_team` 之外的写操作都要求操作者等于团队创建者：`if actor != team.created_by: raise TeamPermissionDeniedError("mentor_permission_denied")`，出现在 `update_team`、`delete_team`、`update_assistant`、`create_member`、`delete_member`，以及 `update_member` 的 `if has_admin and actor != team.created_by:` | 同上：`TeamRegistry.update_team`、`delete_team`、`update_assistant`、`create_member`、`update_member`、`delete_member` | 511-512、548-549、564-565、599-600、679-680、801-802 |
| `create_member` 的其余行为：`member_id=uuid.uuid4().hex[:12]`；`mentor_user_id` 缺省取操作者（`if mentor_user_id is None: clean_mentor = actor`）；`card_history` 初始为一条 `{"version": 1, "card": ..., "updated_by": actor, "updated_at": now}`；human 成员必须有 `user_id` | 同上：`create_member` | 613-614、617-622、633-653 |
| 建队重名冲突：`for existing in self.list_teams(): if existing.name == clean_name: raise TeamNameConflictError("team_name_conflict")`；团队 id 取 `uuid.uuid4().hex[:12]` | 同上：`create_team` | 470-475 |
| 校验函数可直接复用：`_clean_text(value, field_name)`、`_clean_cloud_env(value)`、`_clean_co_mentors(value)`、`_clean_assistant(payload)`、`normalize_card(value)`（失败抛 `ValueError`） | 同上 | 60-78、168-171、199-208、211-226、318-328 |
| 批量建队与回滚的参照：`apply_team_roles` 先预检、再逐个创建；新建数字专家用 `build_avatar_patch(card)` 加 `avatars.create_avatar(name=..., role=..., description=..., system_prompt=patch["system_prompt"], tools_enabled=..., skills_enabled=..., resident_skills=..., brains_enabled=..., created_by=f"team_apply:{team_id}")`，调用前用 `_avatar_dir_names(avatars)` 记下已有目录、失败时把差集补进新建清单；回滚函数 `_rollback_apply(registry, team_id, member_ids, avatar_ids, actor, avatar_registry)` 逆序删除成员与数字专家，单步失败只记日志 | `agenticx/team/assistant.py`：`apply_team_roles`、`_rollback_apply`、`_avatar_dir_names`、`_ensure_avatar_registry`；`agenticx/team/avatar_sync.py`：`build_avatar_patch` | assistant.py 298-338、341-433；avatar_sync.py 61-75 |
| 数字专家：`create_avatar` 自己生成 12 位十六进制 id；`delete_avatar` 删除整个目录，目录不存在或出错时返回 `False`；`AvatarRegistry(root=...)` 可注入根目录 | `agenticx/avatar/registry.py`：`AvatarRegistry.__init__`、`create_avatar`、`delete_avatar` | 163-165、291-381、480-492 |
| 路由注册方式：`def register_team_routes(app: FastAPI, *, registry: TeamRegistry, check_token: Callable[[Optional[str]], None]) -> None:`，函数体内逐个 `@app.get` / `@app.post`，处理函数第一句 `check_token(x_agx_desktop_token)`；操作者解析 `def _resolve_actor(payload: dict | None, query_actor: str | None) -> str:`；错误转换 `def _team_http_error(exc: TeamRegistryError) -> HTTPException`（`TeamValidationError` → 422，`detail` 为消息文本；无法识别的异常落到兜底的 400）；开关 `def team_space_enabled() -> bool:`；数字专家注册表用 `getattr(app.state, "avatar_registry", None)` 取 | `agenticx/studio/team_routes.py`：`register_team_routes`（最后一个路由是 `apply_team_roles_route`）、`_resolve_actor`、`_team_http_error`、`team_space_enabled` | 39-41、44-51、54-75、78-84、317-336 |
| 开关关闭时整个 `register_team_routes` 不被调用，新路由写进这个函数就自动遵守 `AGX_TEAM_SPACE`，不需要改 `server.py` | `agenticx/studio/server.py`：`if team_space_enabled():` 块 | 2505-2512 |
| flow 的存储契约（nat-06 第 5.3 节，起草时 `agenticx/flow/store.py` 尚未落盘）：`FlowStore(registry)`，`list_flows(team_id) -> List[FlowRecord]`、`create_flow(team_id, *, name, definition, description="", actor=DEFAULT_ACTOR) -> FlowRecord`（保存前执行定义校验与成员引用检查）；`FlowRecord` 的键为 `flow_id, team_id, name, description, definition, created_by, created_at, updated_at`；`FlowValidationError(code, errors)`、`FlowStorageCorruptError` 定义在该文件 | `.cursor/plans/2026-12-18-nat-06-flow-runner.plan.md` 第 4.1 节与第 5.3 节 | 123、297-316、344-359 |
| `role_step.agent_id` 指向成员的 `member_id`，保存 flow 时必须是 agent 成员；`human_confirm` 的 `approver` 是操作者字符串，不是成员 id | 同上：D3、`check_team_flow` 规则 3、决策权限规则 | 157、232、489 |
| 测试写法：夹具 `@pytest.fixture() def team_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):` 里设置 `AGX_HOME`、清除 `AGX_TEAM_SPACE` 与 `AGX_DESKTOP_TOKEN`、`app = create_studio_app()`、`client = TestClient(app)`；失败注入用 `with monkeypatch.context() as mp:` 加 `mp.setattr(TeamRegistry, "create_member", flaky)` | `tests/test_team_api.py`：`team_client`；`tests/test_team_assistant_api.py`：`assistant_client`、`_flaky_create_member`、`test_apply_via_api_rolls_back_and_returns_500` | 35-43；166-175、213-220、430-458 |

起草时的测试基线（2026-12-18 实跑）：`/opt/miniconda3/bin/python3 -m pytest tests/test_team_api.py tests/test_team_assistant_api.py -q --no-cov` 结果为 `18 passed`（9.41 秒）。

根因：团队对象只有「团队创建者直接写」这一种成员来源，没有「凭链接加入」的入口，也没有任何把团队配置整体带走的导出路径；仓库里现成的两段分享代码（桌面分享制品的名称过滤、会话分享的撤销）都没有被团队侧复用。

## 3. In scope / Out of scope

### In scope

- 新增 `agenticx/team/audit.py`：审计事件追加 `append_audit`。
- 新增 `agenticx/team/invites.py`：邀请的创建、列表、撤销、接受与落盘。
- 新增 `agenticx/team/bundle.py`：名称与文本过滤、能力包导出、导入与回滚。
- 修改 `agenticx/studio/team_routes.py`：`register_team_routes` 内追加 6 条路由，`_team_http_error` 追加 4 条映射；`server.py` 零改动。
- 新增测试 `tests/test_team_invites.py`、`tests/test_team_bundle.py`、`tests/test_team_share_api.py`。

### Out of scope

- 不改 `agenticx/team/registry.py` 里任何一处 `actor != team.created_by` 权限判断。邀请里的 `admin`、`mentor` 角色在这一版只是成员身上的 `role_key` 标记，不带来任何额外权限（团队设置仍只有团队创建者能改，成员工牌仍只有该成员的导师能改）；管理员角色的实际权限留给后续规划。
- 不做桌面界面：不注册深链协议、不做邀请落地页、不做能力包的预览与另存界面。
- 能力包不导出这些内容：原始会话、知识正文、团队产物与运行记录、邀请、审计记录、human 成员行、`repo_bindings`（本机路径）、`avatar_id`（导入时重新生成）、`entry` 不是 `desktop` 的入口绑定（外部群标识）。
- 导入只新建团队，不合并到已有团队；导入时不再次执行凭据过滤（导出时已执行）。
- 凭据过滤是尽力而为：键名不含 5.3 名称规则的关键词、值也不符合已知凭据形态的凭据，不保证被识别。键名关键词与文本形态以 5.3 的清单为准；要扩充时先改 5.3 再改代码。
- 不修改 `agenticx/studio/server.py`、`agenticx/team/__init__.py`、`agenticx/team/registry.py`、`agenticx/team/assistant.py`、`agenticx/team/avatar_sync.py`、`agenticx/avatar/registry.py`、`agenticx/flow/` 下的任何文件；不新增第三方依赖。
- 主规划的非目标在本规划同样适用：不新建权限体系或团队平台服务，不替换数字专家，不把本地个人会话数据默认上传企业侧。

## 4. 契约引用

实现主规划 `C-07 邀请与能力包` 全部，原样照抄：

- 邀请链接：`POST /api/teams/{team_id}/invites`（body `{role, expires_at?}`）→ `{invite_id, token, url, role, expires_at}`；`POST /api/teams/invites/accept`（body `{token, actor}`）加入团队；过期/撤销 → 410 `invite_expired`。
- 能力包：导出 Team/Flow 为 bundle，默认排除原始会话、知识库正文、凭据；沿用 `desktop/electron/desktop-share-artifacts.ts` 的文件名与密钥过滤口径；导出/导入/下载写审计事件；分享链接可撤销（`chat_session_shares` 口径）。

沿用的已有契约：

- `C-01`：团队不存在 404 `team_not_found`；重名 409 `team_name_conflict`；非法字段 422；回滚开关 `AGX_TEAM_SPACE`，关闭时 `/api/teams*` 返回 404。
- `C-02`：无权限 403 `mentor_permission_denied`；本地模式下操作者由请求体或查询参数 `actor` 传入，缺省 `"local-owner"`。
- 主规划验收门波 5 中属于本规划的部分：邀请链接按角色加入、过期拒绝；能力包导出不含原始会话/知识正文/凭据且可导入。
- 主规划风险表「分享泄露敏感信息」一行：复用分享过滤器；能力包默认排除会话/知识正文/凭据；可撤销可审计；回滚方式是撤销链接并清理导入副本。

### 本子规划定下的约定

契约没有写明、由本规划写死的部分如下，实施时以本节为准。

| 编号 | 约定 | 原因 |
| --- | --- | --- |
| D1 邀请存储 | 邀请落在 `~/.agenticx/teams/<team_id>/invites.yaml`，内容是列表，每项键顺序固定为 `invite_id, team_id, role, token_sha256, created_by, created_at, expires_at, revoked_at, accepted_at, accepted_by`；`invite_id` 取 `uuid.uuid4().hex[:12]`；`token` 用 `secrets.token_urlsafe(32)` 生成，只在创建接口的响应里出现一次，文件里只存 `hashlib.sha256(token.encode("utf-8")).hexdigest()`；`expires_at` 缺省为创建时刻后 7 天；`revoked_at`、`accepted_at`、`accepted_by` 未发生时为 `null`；时间一律是带时区的 ISO 8601 字符串 | 团队是主键，邀请随团队目录走；只存摘要后即使文件被读走也无法反推出链接 |
| D2 角色 | `role` 只允许 `member`、`mentor`、`admin` 三个取值，对应 `role_name`「成员」「导师」「管理员」；接受邀请后成员记为 `member_kind="human"`、`user_id=<接受者>`、`role_key=<邀请里的角色>`、`role_name=<对应的名称>` | 与 C-02 里「普通成员 / 导师 / 团队管理员」三种身份的说法一一对应；这一版只是标记，见 Out of scope 第一条 |
| D3 接受时的写入 | 接受邀请时调用 `registry.create_member(team_id, member_kind="human", user_id=<接受者>, role_key=..., role_name=..., actor=team.created_by)`，即以团队创建者的身份写入；新成员的 `mentor_user_id` 因此是团队创建者 | 邀请由团队创建者签发，等于创建者事先授权了这次写入；这样 `create_member` 里的权限判断一行不用改 |
| D4 链接格式 | `url` 固定为 `agx-team://invite?token=<token>` | 桌面端目前没有注册任何深链协议（见第 2 节证据），本规划只定下格式；协议注册与打开后的接受流程由后续界面子规划对接，对接时不得更改这个格式 |
| D5 撤销口径 | 撤销是把 `revoked_at` 写成当前时间，不删记录；邀请有效当且仅当 `revoked_at` 为空、`accepted_at` 为空且 `expires_at` 晚于当前时刻；不满足时接受接口一律返回 410 `invite_expired`；重复撤销（`revoked_at` 已有值或 `invite_id` 不存在）返回 404 `invite_not_found` | 与 `chat_session_shares` 的「写 `revoked_at`、`revoked_at is null` 才可撤销、更新不到即不存在」一致 |
| D6 审计 | 审计文件是 `~/.agenticx/teams/<team_id>/audit.jsonl`，每行一条 JSON，键顺序固定为 `event, actor, at, detail`；`detail` 只存标识与数量，不存任何正文、不存 token 或它的摘要；事件名见下表；审计追加失败时接口返回 500：创建邀请、撤销邀请、导出与下载返回 `audit_write_failed`（已完成的单文件写入不回退），接受邀请与导入能力包按各自的回退处理后返回 `invite_accept_failed`、`bundle_import_failed` | 与会话分享的审计口径一致：只存标识、操作者与时间 |
| D7 能力包文档 | `{format: "agx-team-bundle", format_version: 1, exported_at, team, members, flows}`，各部分的键与白名单见 5.3 的表 | 顶层六个键写死，导入时逐项校验 |
| D8 过滤规则 | 白名单导出；`cloud_env` 的键名按 5.3 的 `is_secret_name` 命中即整项丢弃；所有导出的字符串值都过一遍文本规则；命中时把字段的完整路径写进响应的 `redacted` 列表（去重，按首次出现的顺序） | `desktop-share-artifacts.ts` 的密钥过滤口径就是名称关键词规则，Python 侧逐条移植；该文件不扫正文，所以文本规则在关键词之外补上已知凭据形态 |
| D9 导入重映射 | 导入新建团队；`member_id` 由 `create_member` 重新生成，`flow_id` 由 `create_flow` 重新生成；flows 里 `role_step.agent_id` 按新旧 `member_id` 对照表替换；`entry` 为 `desktop` 的入口绑定 `target` 改写为新团队 id | nat-06 的 D3 约定 `role_step.agent_id` 就是成员的 `member_id`；`avatar_id` 换机器后不稳定，不进能力包 |
| D10 导入回滚 | `create_team` 是第一步写入，重名冲突直接返回 409；此后的任何一步失败都删除本次新建的全部数字专家与整个新团队目录，再返回错误 | 与 `apply_team_roles` 的做法一致：全部成功或全部撤销 |
| D11 下载 | `GET /api/teams/{team_id}/bundle?download=1` 返回同一份文档，外加响应头 `Content-Disposition: attachment; filename="<文件名>"`，文件名为 `agx-team-bundle-<team_id>-<YYYYMMDD>.json`（日期取导出时刻的 UTC 日期）；不带 `download=1` 的请求不写审计 `bundle_downloaded` | 契约要求「下载」也留审计，下载与导出用同一个接口，靠参数区分 |
| D12 权限 | 创建、撤销邀请与导出、下载能力包只允许团队创建者；邀请列表、接受邀请、导入能力包不校验操作者（导入者成为新团队的创建者） | 与现有路由「写操作看团队创建者、读操作不校验操作者」的约定一致 |

审计事件名与触发时机（`detail` 的键写在括号里）：

| 事件名 | 触发 | 写入位置 | `detail` |
| --- | --- | --- | --- |
| `invite_created` | 创建邀请成功 | 被邀请的团队目录 | `{invite_id, role, expires_at}` |
| `invite_accepted` | 接受邀请并新增了成员 | 被加入的团队目录 | `{invite_id, role, member_id}` |
| `invite_revoked` | 撤销成功 | 被撤销邀请所在的团队目录 | `{invite_id}` |
| `bundle_exported` | `GET /api/teams/{team_id}/bundle`，不带 `download=1` | 被导出的团队目录 | `{team_id, members, flows, redacted}`（后三个是数量） |
| `bundle_downloaded` | `GET /api/teams/{team_id}/bundle?download=1` | 被导出的团队目录 | `{team_id, file_name}` |
| `bundle_imported` | 导入成功 | 新建的团队目录 | `{team_id, members, flows}`（新团队 id 与两个数量） |

## 5. 改动清单

以下 5.1 至 5.3 是新文件，「改之前」为空。三个文件都带文件头 docstring（末行 `Author: Damon Li`）、`from __future__ import annotations`，只用标准库与包内导入。

### 5.1 `agenticx/team/audit.py`（新增）

- 位置：新文件。
- 改之后（模块骨架）：

```python
class AuditWriteError(TeamRegistryError):
    code = "audit_write_failed"

def append_audit(registry: TeamRegistry, team_id: str, *, event: str, actor: str,
                 detail: Dict[str, Any]) -> None:
    line = json.dumps({"event": event, "actor": actor, "at": registry._now_iso(), "detail": detail},
                      ensure_ascii=False, sort_keys=False) + "\n"
    team_dir = registry._team_dir(team_id)
    # team_dir 为 None 时抛 TeamNotFoundError("team not found")；path = team_dir / "audit.jsonl"
    # 以追加方式写入；打开或写入抛 OSError 时抛 AuditWriteError("audit_write_failed")
```

- 规则：`at` 取 `registry._now_iso()`；`detail` 原样写入（调用方保证只放标识与数量）；文件不存在时创建。原因：邀请与能力包共用一个落点，放一处避免两份追加逻辑。

### 5.2 `agenticx/team/invites.py`（新增）

- 位置：新文件。
- 改之后（模块骨架）：

```python
INVITES_CONFIG_FILE = "invites.yaml"
INVITE_ROLES = ("member", "mentor", "admin")
INVITE_ROLE_NAMES = {"member": "成员", "mentor": "导师", "admin": "管理员"}
INVITE_URL_BASE = "agx-team://invite"
INVITE_DEFAULT_TTL_DAYS = 7
_TOKEN_MAX_LEN = 512

class InviteNotFoundError(TeamRegistryError):
    code = "invite_not_found"

class InviteExpiredError(TeamRegistryError):
    code = "invite_expired"

class InviteAcceptError(TeamRegistryError):
    code = "invite_accept_failed"

def invite_url(token: str) -> str: ...            # f"{INVITE_URL_BASE}?token={token}"

def _read_invites(registry: TeamRegistry, team_id: str) -> List[Dict[str, Any]]: ...
    # 文件不存在 -> []；yaml.safe_load 失败或结果不是列表 -> raise TeamRegistryError("team_storage_corrupt")

def _write_invites(registry: TeamRegistry, team_id: str, invites: List[Dict[str, Any]]) -> None:
    # registry._atomic_write_text(path, yaml.safe_dump(invites, sort_keys=False, allow_unicode=True))

def _parse_ts(value: str) -> datetime: ...
    # 末尾是 "Z" 时换成 "+00:00" 再 datetime.fromisoformat；没有时区时按 UTC 补 timezone.utc

def create_invite(registry: TeamRegistry, team_id: str, payload: Dict[str, Any], *,
                  actor: str = DEFAULT_ACTOR) -> Dict[str, Any]: ...
def list_invites(registry: TeamRegistry, team_id: str) -> List[Dict[str, Any]]: ...
def revoke_invite(registry: TeamRegistry, team_id: str, invite_id: str, *,
                  actor: str = DEFAULT_ACTOR) -> None: ...
def accept_invite(registry: TeamRegistry, payload: Dict[str, Any], *,
                  actor: str = DEFAULT_ACTOR) -> Dict[str, Any]: ...
```

- `create_invite` 的步骤与校验（顺序固定）：
  1. `team = registry._require_team(team_id)`（团队不存在抛 `TeamNotFoundError`）；`actor != team.created_by` 时抛 `TeamPermissionDeniedError("mentor_permission_denied")`。
  2. `payload` 去掉 `actor` 后出现 `role`、`expires_at` 以外的键 → `TeamValidationError(f"unknown field: {按键名排序的第一个键}")`。
  3. `role` 不是字符串，或 `strip()` 后不在 `INVITE_ROLES` 里 → `TeamValidationError("role must be one of: member, mentor, admin")`。
  4. `expires_at` 缺省或为 `None` 时取创建时刻后 7 天；否则必须是字符串，按 `_parse_ts` 解析，失败 → `TeamValidationError("expires_at must be an ISO 8601 timestamp")`；解析结果没有时区 → `TeamValidationError("expires_at must include a timezone")`；不晚于当前时刻 → `TeamValidationError("expires_at must be later than now")`。存储值取解析结果的 `isoformat()`。
  5. 生成 `invite_id` 与 `token`，按 D1 的键顺序拼出一条记录，追加到 `_read_invites` 的结果末尾并写盘；随后 `append_audit(..., event="invite_created", actor=actor, detail={"invite_id": ..., "role": ..., "expires_at": ...})`。审计写入抛出的 `AuditWriteError` 直接向上抛，不回退邀请文件（创建接口返回 500 时链接没有交付给任何人，创建者可在列表里看到并撤销）。
  6. 返回 `{"invite_id", "token", "url", "role", "expires_at"}`（`url = invite_url(token)`）。
- `list_invites`：`registry._require_team(team_id)` 后读文件，每项去掉 `token_sha256` 与 `team_id` 后按文件顺序返回。
- `revoke_invite`：团队不存在 404 → 非团队创建者 403 → 在列表里找 `invite_id`；找不到或该项 `revoked_at` 不为空 → `InviteNotFoundError("invite_not_found")`；否则把 `revoked_at` 写成当前时间并写盘，再写审计 `invite_revoked`；审计写入抛出的 `AuditWriteError` 直接向上抛，不回退（邀请已撤销，重复撤销返回 404）。
- `accept_invite` 的步骤（顺序固定）：
  1. `payload` 出现 `token`、`actor` 以外的键 → 422 `unknown field: <键>`；`token` 不是非空字符串或去首尾空白后超过 512 个字符 → `TeamValidationError("token must be a non-empty string")`。
  2. 计算 token 的 sha256 摘要，在 `registry.root` 下按目录名排序、名称匹配 `registry._SAFE_ID_RE` 的团队目录里逐个读 `invites.yaml`，找到第一条 `token_sha256` 相等的记录；找不到，或所在团队读不出 `team.yaml` → `InviteExpiredError("invite_expired")`。
  3. 该记录的 `revoked_at`、`accepted_at` 任一不为空，或 `expires_at` 不晚于当前时刻 → `InviteExpiredError("invite_expired")`。
  4. 幂等：团队里已有 `member_kind == "human"` 且 `user_id == actor` 的成员时，不写任何文件、不写审计，直接返回 `{"team": team.to_dict(), "members": [该团队全部成员的 to_dict()]}`。
  5. 先消耗链接：把该项的 `accepted_at` 写成当前时间、`accepted_by` 写成 `actor` 并写盘（写盘前记下文件原有文本）。
  6. 再按 D3 调用 `registry.create_member(...)`，然后写审计 `invite_accepted`。
  7. 第 5 步之后任何一步抛出异常：如果成员已经建成就调用 `registry.delete_member(team_id, member_id, actor=team.created_by)` 删除它；把邀请文件恢复成第 5 步之前记下的文本；两步各自包在 `except Exception` 里并记日志 `_logger.exception("team_invite rollback_failed team_id=%s id=%s", team_id, 标识)`；最后抛 `InviteAcceptError("invite_accept_failed")`（用 `from` 保留原始异常）。
  8. 成功时返回 `{"team": team.to_dict(), "members": [该团队全部成员的 to_dict()]}`。
- 原因：先消耗链接再建成员，即使回退也失败，最坏结果是「链接已作废但人没进来」，不会出现「人已加入但链接仍可用」；`create_member` 里的权限判断因此完全不用改。

### 5.3 `agenticx/team/bundle.py`（新增）

- 位置：新文件。
- 改之后（模块骨架）：

```python
BUNDLE_FORMAT = "agx-team-bundle"
BUNDLE_FORMAT_VERSION = 1
REDACTED = "[REDACTED]"

class BundleImportError(TeamRegistryError):
    code = "bundle_import_failed"

_SECRET_NAME_KEYWORDS = ("credential", "secret", "password", "passwd", "token", "api_key", "apikey",
                        "access_key", "private_key", "database_url", "connection_string", "authorization")

def is_secret_name(name: str) -> bool:
    lower = name.lower()
    if (lower == ".env" or lower.startswith(".env.") or lower.endswith(".key")
            or lower.endswith(".pem") or lower.startswith("id_rsa")
            or lower.startswith("id_ed25519") or lower.startswith("id_ecdsa")
            or lower.startswith("id_dsa")):
        return True
    return any(keyword in lower for keyword in _SECRET_NAME_KEYWORDS)

_ASSIGNMENT_RE = re.compile(
    r"(?P<name>[A-Za-z_][A-Za-z0-9_.\-]*)[ \t]*(?P<op>[=!<>]*)[ \t]*(?P<sep>:=|[=:])[ \t]*"
    r"(?P<value>\"[^\"]*\"|'[^']*'|`[^`]*`|[^\s,;]*[^\s,;\"'`])")

def scrub_text(text: str) -> Tuple[str, bool]: ...
def _scrub_value(value: Any, path: str, redacted: List[str]) -> Any: ...
def export_team_bundle(registry: TeamRegistry, team_id: str, *, actor: str = DEFAULT_ACTOR,
                       flow_store: Any = None) -> Dict[str, Any]: ...
def import_team_bundle(registry: TeamRegistry, document: Dict[str, Any], *, actor: str = DEFAULT_ACTOR,
                       avatar_registry: Any = None, flow_store: Any = None) -> Dict[str, Any]: ...
```

- **名称规则** `is_secret_name`：与 `isSecretFileName` 的十个判断逐条对应（等于 `.env`、以 `.env.` 开头、以 `.key` 或 `.pem` 结尾、以 `id_rsa` / `id_ed25519` / `id_ecdsa` / `id_dsa` 开头、包含 `credential`、包含 `secret`），名称先转小写；此外按子串匹配凭据关键词 `_SECRET_NAME_KEYWORDS`（`password`、`passwd`、`secret`、`token`、`api_key`、`apikey`、`access_key`、`private_key`、`database_url`、`connection_string`、`authorization`；其中 `credential`、`secret` 两项与前十条重合，合并在同一张表里）。命中任一条即判为密钥名。关键词是子串匹配，`max_tokens`、`token_limit` 这类非凭据名称也会命中，对应项被丢弃并列进 `redacted`。
- **文本规则** `scrub_text(text)` 返回 `(替换后的文本, 是否发生替换)`，对每个字符串值依次做两步。顺序是先形态、后赋值行：`Authorization: Basic <令牌>` 若先做赋值行，值只会被替换掉 `Basic` 一个词，令牌留在原文里。
  1. 已知凭据形态：按下表逐条 `re.sub`（前六行的写法取自 `agenticx/harness/handoff/security.py` 的 `_RE_PATTERNS`，只保留凭据类、不取内网地址类；该模块的包初始化会加载整个 handoff 子系统，所以不直接导入）：

| 正则 | 替换成 |
| --- | --- |
| `sk-[A-Za-z0-9_\-]{16,}` | `[REDACTED:api-key]` |
| `Bearer\s+[A-Za-z0-9_\-\.]{16,}` | `Bearer [REDACTED:token]` |
| `\bghp_[A-Za-z0-9]{20,}\b` 与 `\bgho_[A-Za-z0-9]{20,}\b`（各一条） | `[REDACTED:github-token]` |
| `\bAKIA[0-9A-Z]{16}\b` | `[REDACTED:aws-key]` |
| `\bxox[baprs]-[A-Za-z0-9\-]{10,}` | `[REDACTED:slack-token]` |
| `-----BEGIN [A-Z ]*PRIVATE KEY-----(?:.|\n)*?-----END [A-Z ]*PRIVATE KEY-----` | `[REDACTED:private-key]` |
| `(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9_]{40,}(?![A-Za-z0-9_])` | `[REDACTED:github-token]` |
| `(?<![A-Za-z0-9_\-])AIza[0-9A-Za-z_\-]{35}(?![0-9A-Za-z_\-])` | `[REDACTED:google-api-key]` |
| `Basic\s+[A-Za-z0-9+/=]{16,}` | `Basic [REDACTED:token]` |
| `(?<![A-Za-z0-9_\-])eyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+`（三段式 JWT） | `[REDACTED:jwt]` |
| ``(?<![A-Za-z0-9+.\-])[A-Za-z][A-Za-z0-9+.\-]*://[^\s/@:"'`]*:[^\s@/"'`?#]+@[A-Za-z0-9_.\-]+(?::[0-9]*)?(?:/[A-Za-z0-9\-._~/?#=&%+@:]*)?``（带 `scheme://` 且含 `user:password@` 的连接串，连同主机、端口与路径一起替换） | `[REDACTED:connection-string]` |

  后五行是评审修复时补充的。新增几行的两端用「前面不是字母数字」的断言代替 `\b`，中文紧贴凭据、中间没有空格时同样命中；连接串必须带 `scheme://` 前缀，不带前缀的 `user:password@host` 不在识别范围内（避免把 `mailto:a@b.com` 这类文本当成连接串）。
  2. 赋值行：用 `_ASSIGNMENT_RE` 逐个匹配「名称、`=` 或 `:`（含 `:=`）、值」，名称满足 `is_secret_name` 时把这一处替换成占位，其余匹配原样保留。带引号的值（`"…"`、`'…'`、反引号）从引号整体匹配到同一种右引号，替换成 `名称 + 分隔符 + 引号 + "[REDACTED]" + 引号`；不带引号的值到空白、逗号、分号为止，值末尾的引号不吞掉。名称与分隔符之间出现 `==`、`!=`、`>=`、`<=` 时按比较处理，原样保留。例：`client_secret=abc123` 变成 `client_secret=[REDACTED]`；`aws_secret_access_key: abc` 变成 `aws_secret_access_key:[REDACTED]`；`aws_secret_access_key: "abc"` 变成 `aws_secret_access_key:"[REDACTED]"`；`last.output contains "client_secret=abc"` 变成 `last.output contains "client_secret=[REDACTED]"`（能力包因此仍可导入）；`region=cn`、`key=="value"` 不变。

  注意：名称不含关键词、值也不符合上表形态的赋值行不会被替换（见第 3 节 Out of scope）。
- **递归过滤** `_scrub_value(value, path, redacted)`：字符串 → `scrub_text`，有替换时把 `path` 加入 `redacted`（已存在则不重复加）；字典 → 按键的顺序处理，键名满足 `is_secret_name` 的整项丢弃并把 `path + "." + 键名` 加入 `redacted`，其余键递归；列表 → 逐项递归，下标路径写成 `path[i]`；其它类型原样返回。路径示例：`team.norms`、`team.cloud_env.client_secret`、`members[0].card_history[1].card.prompt`、`flows[1].definition.nodes[0].config.instruction`。
- **导出白名单**（只导出下表列出的键，其余一律不读取）：

| 文档位置 | 导出的键 | 来源与规则 |
| --- | --- | --- |
| `team` | `name, description, norms, cloud_env, assistant` | `team.to_dict()`；`assistant` 里的 `entry_bindings` 只保留 `entry` 等于 `desktop` 的条目 |
| `members[]` | `member_id, role_key, role_name, mentor_user_id, co_mentors, card_history` | `registry.list_members(team_id)` 里 `member_kind == "agent"` 的成员，保持原顺序；`card_history` 每项的 `version, card, updated_by, updated_at` 原样导出 |
| `flows[]` | `flow_id, name, description, definition` | `FlowStore(registry).list_flows(team_id)`，保持返回顺序 |
| 顶层 | `format, format_version, exported_at, team, members, flows, redacted` | `exported_at` 取当前 UTC 时间的 `isoformat()`；`redacted` 是字段路径列表，没有命中时为空列表 |

- `export_team_bundle` 的步骤：`registry._require_team(team_id)` → `actor != team.created_by` 时抛 `TeamPermissionDeniedError("mentor_permission_denied")` → 按白名单取出数据（`flow_store` 为 `None` 时在函数内 `from agenticx.flow.store import FlowStore` 后再构造；`list_flows` 抛 `FlowStorageCorruptError` 时转成 `TeamRegistryError("team_storage_corrupt")`）→ 对 `team`、`members`、`flows` 三部分分别以路径 `team`、`members`、`flows` 起点执行 `_scrub_value` → 返回顶层七个键。审计由路由层写（见 5.4），导出函数本身不写审计。
- **导入预检** `import_team_bundle` 的第一步，不写任何文件；不满足时抛 `TeamValidationError`，消息都以 `invalid team bundle: ` 开头：
  1. 文档是字典；`format` 等于 `agx-team-bundle`，`format_version` 等于 `1`（不满足时消息分别为 `unsupported format`、`unsupported format_version`）；顶层只允许六个文档键加可选的 `redacted`、`actor`，多出的键报 `unknown field: <键>`；`team`、`members` 必须存在。
  2. `team` 只允许五个键；`name` 经 `_clean_name`，`description`、`norms` 经 `_clean_text`，`cloud_env` 经 `_clean_cloud_env`，`assistant` 非空字典时经 `_clean_assistant`。
  3. `members` 是列表；每项只允许六个键；`member_id` 是非空字符串且互不重复（重复时报 `duplicate member_id: <值>`）；`card_history` 是非空列表，第 i 项的 `version` 等于 i + 1，每项只允许 `version, card, updated_by, updated_at` 四个键，`card` 经 `normalize_card`，另外三个是字符串；`co_mentors` 经 `_clean_co_mentors`；`role_key`、`role_name`、`mentor_user_id` 是字符串。
  4. `flows` 缺省为 `[]`，是列表；每项只允许 `flow_id, name, description, definition`；`flow_id`、`name` 是非空字符串，`description` 是字符串，`definition` 是字典；`definition` 里的 `nodes` 是列表时，其中 `type` 等于 `role_step` 的节点，其 `config` 里的 `agent_id` 必须等于 `members` 里某个 `member_id`，否则报 `flows[<下标>] 引用了能力包里不存在的成员：<agent_id>`。
- **导入写入**（预检通过后按顺序执行）：
  5. `team = registry.create_team(<name>, actor=actor, description=<>, norms=<>, cloud_env=<>)`。重名时抛 `TeamNameConflictError`，接口返回 409，此时尚未写入任何文件。
  6. 此后的步骤都在 `try` 里执行。`assistant` 非空时调用 `registry.update_assistant(team.id, <assistant>, actor=actor)`，调用前把 `entry_bindings` 里 `entry` 为 `desktop` 的条目的 `target` 改写成 `team.id`，再按 `(entry, target)` 去重，只保留首次出现的一条（几条 `desktop` 绑定原来的 `target` 不同，改写后相同，不去重会被 `update_assistant` 以 `duplicate entry binding` 拒绝）。
  7. 按顺序处理每个成员。先新建数字专家，写法与 `apply_team_roles` 相同（`build_avatar_patch(card)`、调用前用 `_avatar_dir_names(avatars)` 记下已有目录、失败时把差集补进新建清单），参数为 `name=f"{team.name} · {display}"`、`role=display`、`description=f"团队「{team.name}」成员"`、`created_by=f"team_bundle_import:{team.id}"`，其中 `display` 取 `role_name` 去首尾空白后的值，为空时依次取 `role_key`、`"成员"`；`card` 取 `card_history` 最后一条的 `card`。再调用 `registry.create_member(team.id, member_kind="agent", avatar_id=<新建的 id>, role_key=<>, role_name=<>, mentor_user_id=<>, co_mentors=<>, card=<同一份 card>, actor=actor)`，记下 `member_id_map[旧 member_id] = member.member_id`。最后恢复工牌历史：`members_now = registry._read_members(team.id)`，找到 `member_id` 等于新成员的那一项，把它的 `card_version`、`card`、`card_history` 设成 `card_history[-1]["version"]`、`card_history[-1]["card"]` 与能力包里的 `card_history`，再 `registry._write_members(team.id, members_now)`。
  8. 按顺序处理每个 flow：深拷贝 `definition`，把 `role_step` 节点 `config` 里的 `agent_id` 换成 `member_id_map[旧值]`，调用 `flow_store.create_flow(team.id, name=<>, definition=<替换后的定义>, description=<>, actor=actor)`。
  9. 写审计 `bundle_imported`（`detail` 为 `{"team_id": team.id, "members": <成员数>, "flows": <flow 数>}`）。
  10. 返回 `{"team": registry.get_team(team.id).to_dict(), "members": [m.to_dict() for m in registry.list_members(team.id)]}`。
- **导入回滚**：第 6 至 9 步里抛出 `FlowValidationError` 时，回滚后抛 `TeamValidationError(f"flows[<下标>]: {用分号连接的 exc.errors}")`，接口返回 422；抛出其它任何异常时，回滚后抛 `BundleImportError("bundle_import_failed")`（用 `from` 保留原始异常），接口返回 500。回滚固定两步：先 `_rollback_apply(registry, team.id, [], created_avatar_ids, actor, avatars)` 删除本次新建的数字专家，再 `registry.delete_team(team.id, actor=actor)` 删除整个新团队目录；两步各自包在 `except Exception` 里并记日志 `_logger.exception("team_bundle_import rollback_failed kind=%s team_id=%s id=%s", ...)`，然后继续抛出上面的错误。回滚只影响本次新建的内容。
- 原因：白名单保证会话、知识正文、产物、邀请与审计从一开始就不在读取范围内；`avatar_id` 与 `member_id` 在新机器上重新生成，所以引用关系必须显式重映射；新团队整体是本次新建的，删除整个团队目录就是最干净的回滚。

### 5.4 `agenticx/studio/team_routes.py`（修改，三处）

**(a) 导入**

- 位置：`from agenticx.team.assistant import (` 这一段之后。锚点代码（改之前，30-36 行一带）：

```python
from agenticx.team.assistant import (
    AvatarNotFoundError,
    RepoPathNotFoundError,
    TeamApplyError,
    apply_team_roles,
    propose_team_roles,
)
```

- 改之前：没有邀请、能力包、审计相关的导入。
- 改之后：在这一段之后追加四行：

```python
from agenticx.team.audit import AuditWriteError
from agenticx.team.bundle import BundleImportError, export_team_bundle, import_team_bundle
from agenticx.team.invites import (
    InviteAcceptError,
    InviteExpiredError,
    InviteNotFoundError,
    accept_invite,
    create_invite,
    list_invites,
    revoke_invite,
)
```

- 原因：路由层只做参数解析、调用与错误转换。

**(b) `_team_http_error` 增加映射**

- 位置：函数末尾的兜底返回之前。锚点代码（改之前，73-75 行）：

```python
    if isinstance(exc, TeamPermissionDeniedError):
        return HTTPException(status_code=403, detail=exc.code)
    return HTTPException(status_code=400, detail=exc.code)
```

- 改之前：新的三个异常类都会落到兜底的 400。
- 改之后：在 `return HTTPException(status_code=400, detail=exc.code)` 之前插入：

```python
    if isinstance(exc, InviteExpiredError):
        return HTTPException(status_code=410, detail=exc.code)
    if isinstance(exc, InviteNotFoundError):
        return HTTPException(status_code=404, detail=exc.code)
    if isinstance(exc, (InviteAcceptError, BundleImportError, AuditWriteError)):
        return HTTPException(status_code=500, detail=exc.code)
```

- 原因：C-07 规定过期与撤销返回 410 `invite_expired`；其余三个是本规划新增的失败码。

**(c) `register_team_routes` 追加 6 条路由**

- 位置：闭包内最后一个路由 `apply_team_roles_route` 之后。锚点代码（改之前，317-336 行）：

```python
    @app.post("/api/teams/{team_id}/assistant/apply")
    async def apply_team_roles_route(
        ...
        return {"members": [m.to_dict() for m in members]}
```

- 改之前：函数到 `apply_team_roles_route` 结束。
- 改之后：在 `return {"members": [m.to_dict() for m in members]}` 之后追加下表 6 条路由（处理函数体按表下的伪代码）：

| 方法与路径 | 处理函数名 | 入参 | 成功响应 |
| --- | --- | --- | --- |
| `POST /api/teams/{team_id}/invites` | `create_team_invite` | JSON 请求体；可选 query `actor` | `{"invite_id", "token", "url", "role", "expires_at"}` |
| `GET /api/teams/{team_id}/invites` | `list_team_invites` | 无 | `{"invites": [...]}` |
| `DELETE /api/teams/{team_id}/invites/{invite_id}` | `revoke_team_invite` | 可选 query `actor` | `{"ok": true}` |
| `POST /api/teams/invites/accept` | `accept_team_invite` | JSON 请求体；可选 query `actor` | `{"team": {...}, "members": [...]}` |
| `GET /api/teams/{team_id}/bundle` | `export_team_bundle_route` | 可选 query `actor`、`download` | 顶层七个键 |
| `POST /api/teams/bundles` | `import_team_bundle_route` | JSON 请求体；可选 query `actor` | `{"team": {...}, "members": [...]}` |

```python
    @app.post("/api/teams/{team_id}/invites")
    async def create_team_invite(team_id: str, payload: dict[str, Any],
                                 actor: str | None = Query(default=None),
                                 x_agx_desktop_token: str | None = Header(default=None)) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(payload, actor)
        try:
            return create_invite(registry, team_id, payload, actor=resolved_actor)
        except TeamRegistryError as exc:
            raise _team_http_error(exc)

    # list_team_invites：check_token 后 return {"invites": list_invites(registry, team_id)}
    # revoke_team_invite：check_token；resolved_actor = _resolve_actor(None, actor)；
    #     revoke_invite(registry, team_id, invite_id, actor=resolved_actor)；return {"ok": True}
    # accept_team_invite：check_token；resolved_actor = _resolve_actor(payload, actor)；
    #     return accept_invite(registry, payload, actor=resolved_actor)
    # export_team_bundle_route：check_token；resolved_actor = _resolve_actor(None, actor)；
    #     document = export_team_bundle(registry, team_id, actor=resolved_actor)；
    #     download 为 1 时写审计 bundle_downloaded（file_name 按 D11 用 exported_at 的 UTC 日期拼出）并设置
    #     Content-Disposition，否则写审计 bundle_exported；return document
    # import_team_bundle_route：check_token；resolved_actor = _resolve_actor(payload, actor)；
    #     return import_team_bundle(registry, payload, actor=resolved_actor,
    #                               avatar_registry=getattr(app.state, "avatar_registry", None))
    # 六个处理函数的异常处理都是：
    #     except TeamRegistryError as exc: raise _team_http_error(exc)
```

- `download` 形参写成 `download: int = Query(default=0)`；`Content-Disposition` 的值是 `attachment; filename="<文件名>"`，通过给处理函数加 `response: Response` 形参后 `response.headers["Content-Disposition"] = ...` 设置。
- 原因：写进 `register_team_routes` 就自动受 `AGX_TEAM_SPACE` 与桌面令牌约束，`server.py` 不用改；操作者解析与错误转换沿用现有两个函数。

## 6. FR / NFR / AC

测试文件简称：`邀请测试文件` 指 `tests/test_team_invites.py`；`能力包测试文件` 指 `tests/test_team_bundle.py`；`接口测试文件` 指 `tests/test_team_share_api.py`。两个单元测试文件都用 `registry = TeamRegistry(root=tmp_path / "teams")` 直接建数据，`avatars = AvatarRegistry(root=tmp_path / "avatars")` 作为数字专家注册表；接口测试文件的夹具 `share_client` 与 `tests/test_team_api.py` 的 `team_client` 写法相同，另外清除 `AGX_TEAM_AVATAR_SYNC`，并多返回 `tmp_path / "agx_home"`。

三个文件共用的构造数据（各自文件里写一份，内容相同）：

- `DEFINITION(agent_id)`：`{"version": "1.1.0", "nodes": [{"id": "draft", "type": "prompt", "config": {"instruction": "起草初稿"}}, {"id": "write", "type": "role_step", "config": {"agent_id": agent_id, "instruction": "撰写正文"}}], "edges": [{"source": "draft", "target": "write"}]}`。
- `MEMBER(member_id, prompt="你是评审", updated_by="alice")`：`{"member_id": member_id, "role_key": "reviewer", "role_name": "评审", "mentor_user_id": "alice", "co_mentors": [], "card_history": [{"version": 1, "card": {"prompt": prompt, "tools": [], "skills": [], "brains": []}, "updated_by": updated_by, "updated_at": "2026-12-18T00:00:00+00:00"}]}`。
- `FLOW(flow_id, agent_id, name="写作")`：`{"flow_id": flow_id, "name": name, "description": "", "definition": DEFINITION(agent_id)}`。
- `DOCUMENT(name, members, flows)`：`{"format": "agx-team-bundle", "format_version": 1, "exported_at": "2026-12-18T00:00:00+00:00", "team": {"name": name, "description": "", "norms": "", "cloud_env": {}, "assistant": {}}, "members": members, "flows": flows}`。
- 读审计：`audit_lines(team_id)` 把 `<agx_home>/teams/<team_id>/audit.jsonl` 逐行 `json.loads` 成列表。

- **FR-1**：WHEN 团队创建者对存在的团队发起 `POST /api/teams/{team_id}/invites`，请求体 `{role, expires_at?}`，THEN 返回 `{invite_id, token, url, role, expires_at}`，`url` 为 `agx-team://invite?token=<token>`，`expires_at` 缺省为创建时刻后 7 天，团队目录下的 `invites.yaml` 只保存 token 的 sha256 摘要，并写一条审计 `invite_created`。
  - AC-1.1：`邀请测试文件` 的 `test_create_invite_stores_only_token_digest`：建名为「邀请队」的团队（`actor="alice"`），调用 `create_invite(registry, team_id, {"role": "mentor"}, actor="alice")`；断言返回值的键恰为 `{invite_id, token, url, role, expires_at}`，`token` 匹配 `^[A-Za-z0-9_-]{43}$`，`url == f"agx-team://invite?token={token}"`，`role == "mentor"`，`expires_at` 解析后与「当前时刻加 7 天」相差不超过 5 秒；`yaml.safe_load` 读 `invites.yaml` 得到长度为 1 的列表，首项的键顺序恰为 `invite_id, team_id, role, token_sha256, created_by, created_at, expires_at, revoked_at, accepted_at, accepted_by`，`token_sha256 == hashlib.sha256(token.encode("utf-8")).hexdigest()`，`created_by == "alice"`，三个可空字段都是 `None`；文件全文不含 `token`；`audit_lines(team_id)` 长度为 1，`event == "invite_created"`，`actor == "alice"`，键顺序为 `event, actor, at, detail`。
  - AC-1.2：`接口测试文件` 的 `test_create_invite_via_api_defaults_and_custom_expiry`：`POST /api/teams`（`{"name": "链接队", "actor": "alice"}`）后，`POST /api/teams/{team_id}/invites` 带 `{"role": "admin", "actor": "alice"}` 返回 200，键集合同 AC-1.1；带 `{"role": "member", "expires_at": "2030-01-02T03:04:05Z", "actor": "alice"}` 返回 200 且 `expires_at == "2030-01-02T03:04:05+00:00"`；`GET /api/teams/{team_id}/invites` 返回 `{"invites": [两条]}`，每条的键恰为 `{invite_id, role, created_by, created_at, expires_at, revoked_at, accepted_at, accepted_by}`，两条的 `role` 依次为 `"admin"`、`"member"`，响应全文不含任何 `token`。
- **FR-2**：WHEN 创建邀请时团队不存在、操作者不是团队创建者，或请求体不合法，THEN 依次返回 404 `team_not_found`、403 `mentor_permission_denied`、422（`detail` 为 5.2 第 2 至 4 步的消息），且不写任何文件。
  - AC-2.1：`接口测试文件` 的 `test_invite_create_errors_404_403_422`：`POST /api/teams/missing/invites` 带 `{"role": "member"}` 返回 404 `team_not_found`；对 alice 建的团队带 `{"role": "member", "actor": "bob"}` 返回 403 `mentor_permission_denied`；请求体 `{"role": "owner", "actor": "alice"}`、`{"role": 1, "actor": "alice"}`、`{"expires_at": "2030-01-01T00:00:00Z", "actor": "alice"}` 都返回 422 且 `detail == "role must be one of: member, mentor, admin"`；`{"role": "member", "expires_at": "not-a-date", "actor": "alice"}` 的 `detail == "expires_at must be an ISO 8601 timestamp"`；`{"role": "member", "expires_at": "2030-01-01T00:00:00", "actor": "alice"}` 的 `detail == "expires_at must include a timezone"`；`{"role": "member", "expires_at": "2000-01-01T00:00:00Z", "actor": "alice"}` 的 `detail == "expires_at must be later than now"`；`{"role": "member", "bogus": 1, "actor": "alice"}` 的 `detail == "unknown field: bogus"`；这些请求之后团队目录下不存在 `invites.yaml` 与 `audit.jsonl`。
- **FR-3**：WHEN 任何人用有效 token 调用 `POST /api/teams/invites/accept`（请求体 `{token, actor}`），THEN 返回 200 `{team, members}`，团队里新增一个 `member_kind="human"`、`user_id` 等于 `actor`、`role_key` 等于邀请里的角色的人类成员，邀请记为已接受，并写一条审计 `invite_accepted`。
  - AC-3.1：`接口测试文件` 的 `test_accept_invite_joins_team_with_role`：alice 建团队并创建 `role="mentor"` 的邀请；`POST /api/teams/invites/accept` 带 `{"token": <token>, "actor": "bob"}` 返回 200，键恰为 `{team, members}`；`members` 长度为 1，且 `member_kind == "human"`、`user_id == "bob"`、`role_key == "mentor"`、`role_name == "导师"`、`avatar_id == ""`、`mentor_user_id == "alice"`、`card_version == 1`；`GET /api/teams/{team_id}` 的 `members` 与之相同；`audit_lines(team_id)` 的事件依次为 `["invite_created", "invite_accepted"]`，第二条的 `actor == "bob"`，`detail == {"invite_id": <invite_id>, "role": "mentor", "member_id": <新成员的 member_id>}`。
  - AC-3.2：`接口测试文件` 的 `test_admin_role_is_marker_only`：alice 建团队并创建 `role="admin"` 的邀请，bob 接受成功；随后 bob `PATCH /api/teams/{team_id}` 带 `{"norms": "x", "actor": "bob"}` 返回 403 `mentor_permission_denied`，bob `POST /api/teams/{team_id}/members` 带 `{"member_kind": "human", "user_id": "carol", "actor": "bob"}` 返回 403 `mentor_permission_denied`；团队规范与成员数量都没有变化（成员仍只有 bob 一条）。
- **FR-4**：WHEN 邀请已过期或已被撤销，THEN 接受接口返回 410 `invite_expired`，团队与邀请文件都不被改写；撤销接口只允许团队创建者调用，重复撤销返回 404 `invite_not_found`，撤销成功写一条审计 `invite_revoked`。
  - AC-4.1：`邀请测试文件` 的 `test_accept_rejects_expired_invite`：创建邀请后读出 `invites.yaml`，把首项的 `expires_at` 改成 `2000-01-01T00:00:00+00:00` 并写回；记下文件字节；`accept_invite(registry, {"token": token}, actor="bob")` 抛 `InviteExpiredError` 且 `code == "invite_expired"`；`registry.list_members(team_id) == []`；文件字节与改写后相同。
  - AC-4.2：`接口测试文件` 的 `test_revoked_invite_rejected_410`：alice 建团队并创建 `role="member"` 的邀请；`DELETE /api/teams/{team_id}/invites/{invite_id}?actor=bob` 返回 403 `mentor_permission_denied`；`DELETE /api/teams/missing/invites/{invite_id}?actor=alice` 返回 404 `team_not_found`；`DELETE /api/teams/{team_id}/invites/nosuch?actor=alice` 返回 404 `invite_not_found`；`DELETE /api/teams/{team_id}/invites/{invite_id}?actor=alice` 返回 200 `{"ok": true}`；`GET /api/teams/{team_id}/invites` 里该条的 `revoked_at` 非空；接受接口带 `{"token": <token>, "actor": "bob"}` 返回 410 `invite_expired`；再撤销一次返回 404 `invite_not_found`；`audit_lines(team_id)` 的事件依次为 `["invite_created", "invite_revoked"]`，第二条的 `detail == {"invite_id": <invite_id>}`、`actor == "alice"`。
- **FR-5**：WHEN 一个 token 已经被成功接受过，或 token 不存在，THEN 再次接受返回 410 `invite_expired`；请求体不合法返回 422。
  - AC-5.1：`接口测试文件` 的 `test_invite_token_is_single_use`：创建 `role="member"` 的邀请；bob 接受返回 200；同一 token 再由 carol 接受返回 410 `invite_expired`；同一 token 再由 bob 接受同样返回 410 `invite_expired`；`GET /api/teams/{team_id}/members` 仍只有 bob 一条人类成员。
  - AC-5.2：`接口测试文件` 的 `test_accept_invalid_token_410_and_body_422`：`{"token": "no-such-token", "actor": "bob"}` 返回 410 `invite_expired`；`{"token": "", "actor": "bob"}`、`{"token": 1, "actor": "bob"}`、`{"actor": "bob"}` 都返回 422 `token must be a non-empty string`；`{"token": "x", "bogus": 1, "actor": "bob"}` 返回 422 `unknown field: bogus`。
- **FR-6**：WHEN 接受者已经是该团队的人类成员（`user_id` 相同），THEN 接受接口返回 200 `{team, members}`，不新增成员、不消耗邀请、不写审计。
  - AC-6.1：`邀请测试文件` 的 `test_accept_is_idempotent_for_existing_member`：alice 建团队，用 `registry.create_member(team_id, member_kind="human", user_id="bob", actor="alice")` 加入 bob，再创建邀请；记下 `invites.yaml`、`members.yaml`、`audit.jsonl` 三个文件的字节；`accept_invite(registry, {"token": token}, actor="bob")` 返回值的键恰为 `{team, members}`，`members` 长度为 1；三个文件的字节都与之前相同。
- **FR-7**：WHEN 接受邀请在消耗链接之后的任何一步失败，THEN 接口返回 500 `invite_accept_failed`，已建成的成员被删除、邀请文件恢复原样，token 仍可再次使用。
  - AC-7.1：`接口测试文件` 的 `test_accept_rolls_back_when_audit_write_fails`：创建邀请后记下 `invites.yaml` 的字节；用 `monkeypatch.setattr("agenticx.team.invites.append_audit", <抛出 AuditWriteError 的函数>)` 注入失败；接受返回 500，`detail == "invite_accept_failed"`，`GET /api/teams/{team_id}/members` 为 `[]`，`invites.yaml` 的字节与之前相同；撤销注入后同一 token 接受返回 200 且团队里有一条 bob 的人类成员。
- **FR-8**：WHEN `AGX_TEAM_SPACE` 为 `0` 或 `false`，THEN 本规划的 6 条路由都返回 404；WHEN 配置了 `AGX_DESKTOP_TOKEN`，THEN 不带或带错 `X-AGX-Desktop-Token` 的请求返回 401。
  - AC-8.1：`接口测试文件` 的 `test_share_routes_follow_team_space_switch_and_token`：开关关闭时 `POST /api/teams/abc/invites`、`GET /api/teams/abc/invites`、`DELETE /api/teams/abc/invites/x`、`POST /api/teams/invites/accept`、`GET /api/teams/abc/bundle`、`POST /api/teams/bundles` 都返回 404，且 `tmp_path / "agx_off" / "teams"` 不存在；开关打开并设置 `AGX_DESKTOP_TOKEN=secret-token` 后，这 6 条路径不带令牌头都返回 401，`POST /api/teams/invites/accept` 带正确令牌头与请求体 `{"token": "no-such-token"}` 返回 410 `invite_expired`。
- **FR-9**：WHEN 团队创建者调用 `GET /api/teams/{team_id}/bundle`，THEN 返回能力包文档（顶层七个键，`redacted` 是字段路径列表），文档只包含 5.3 白名单里的键，不含原始会话、知识正文、团队产物、运行记录、邀请与审计的内容，并写一条审计 `bundle_exported`；非团队创建者返回 403，团队不存在返回 404。
  - AC-9.1：`接口测试文件` 的 `test_export_bundle_whitelist_and_permission`：alice 建团队，请求体为 `{"name": "能力队", "actor": "alice", "norms": "先写测试", "repo_bindings": [{"path": "/users/someone/LOCAL-SENTINEL", "kind": "git"}], "cloud_env": {"region": "cn"}}`；加一个 agent 成员（`avatar_id` 为 `"av-1"`、`card` 为 `{"prompt": "你是评审"}`）和一个 human 成员（`user_id` 为 `"HUMAN-SENTINEL"`）；`PUT /api/teams/{team_id}/assistant` 写入 `{"model": "m1", "capability_registry": [{"role_key": "reviewer", "role_name": "评审"}], "entry_bindings": [{"entry": "desktop", "target": "<team_id>"}, {"entry": "feishu", "target": "CHAT-SENTINEL"}], "actor": "alice"}`；创建一条邀请；在团队目录下手写 `artifacts/index.json`（内容含 `ARTIFACT-SENTINEL`）与 `flow_runs/x.json`（内容含 `RUN-SENTINEL`）；在 `tmp_path / "agx_home"` 下手写 `sessions/s.json`（内容含 `SESSION-SENTINEL`）与 `brains/b/content.md`（内容含 `BRAIN-SENTINEL`）。`GET /api/teams/{team_id}/bundle?actor=alice` 返回 200，键恰为 `{format, format_version, exported_at, team, members, flows, redacted}`，`format == "agx-team-bundle"`，`format_version == 1`；`set(team) == {"name", "description", "norms", "cloud_env", "assistant"}`，`team["norms"] == "先写测试"`，`team["cloud_env"] == {"region": "cn"}`，`team["assistant"]["entry_bindings"] == [{"entry": "desktop", "target": "<team_id>"}]`；`members` 长度为 1，键恰为 5.3 白名单的六个；`flows == []`，`redacted == []`；响应全文不含 `LOCAL-SENTINEL`、`HUMAN-SENTINEL`、`CHAT-SENTINEL`、`ARTIFACT-SENTINEL`、`RUN-SENTINEL`、`SESSION-SENTINEL`、`BRAIN-SENTINEL`，也不含那条邀请的 token；`audit_lines(team_id)` 最后一条的 `event == "bundle_exported"`，`detail == {"team_id": "<team_id>", "members": 1, "flows": 0, "redacted": 0}`；`GET /api/teams/{team_id}/bundle?actor=bob` 返回 403 `mentor_permission_denied`；`GET /api/teams/missing/bundle?actor=alice` 返回 404 `team_not_found`。
- **FR-10**：WHEN 团队里有 flows，THEN 导出的 `flows` 每项只含 `flow_id, name, description, definition` 四个键，`definition` 与保存后的定义相同，`role_step` 节点的 `agent_id` 是导出时的 `member_id`。
  - AC-10.1：`能力包测试文件` 的 `test_export_includes_flows_and_members`：alice 建团队；`member = registry.create_member(team_id, member_kind="agent", avatar_id="av-1", role_key="reviewer", role_name="评审", card={"prompt": "你是评审"}, actor="alice")`；`flow = FlowStore(registry).create_flow(team_id, name="写作", definition=DEFINITION(member.member_id), actor="alice")`；`document = export_team_bundle(registry, team_id, actor="alice")`；断言 `document["flows"] == [{"flow_id": flow.flow_id, "name": "写作", "description": "", "definition": flow.definition}]`，`document["members"] == [MEMBER(member.member_id, prompt="你是评审")]`，`document["team"]["name"]` 等于团队名，`set(document["team"]) == {"name", "description", "norms", "cloud_env", "assistant"}`；`export_team_bundle(registry, team_id, actor="bob")` 抛 `TeamPermissionDeniedError` 且 `code == "mentor_permission_denied"`；`export_team_bundle(registry, "missing", actor="alice")` 抛 `TeamNotFoundError`。
- **FR-11**：WHEN 导出的数据里有键名命中名称规则、或文本里命中文本规则，THEN 能力包里对应项被丢弃或替换成占位，并把字段路径写进 `redacted`（去重，按首次出现的顺序）。
  - AC-11.1：`能力包测试文件` 的 `test_is_secret_name_port_of_desktop_rule`：对 `is_secret_name` 断言以下输入返回 `True`：`.env`、`.env.local`、`id_rsa_pub`、`server.key`、`cert.pem`、`credentials.json`、`CLIENT_SECRET`、`my_credential`；以下输入返回 `False`：`environ.yaml`、`keybindings.json`、`README.md`、`penguin.pem.txt`、`monkey.ts`。
  - AC-11.2：`能力包测试文件` 的 `test_scrub_text_replaces_assignments_and_shapes`：假密钥一律在测试里拼接，不写成字面量：`fake_key = "sk-" + "a" * 24`，`fake_aws = "AKIA" + "A" * 16`，`fake_bearer = "Bearer " + "b" * 20`，`block = "-----" + "BEGIN PRIVATE KEY-----" + "\n" + "x" * 8 + "\n" + "-----" + "END PRIVATE KEY-----"`；断言 `scrub_text("client_secret=abc123") == ("client_secret=[REDACTED]", True)`，`scrub_text("aws_secret_access_key: abc") == ("aws_secret_access_key:[REDACTED]", True)`，`scrub_text("region=cn") == ("region=cn", False)`，`scrub_text(f"key {fake_key}") == ("key [REDACTED:api-key]", True)`，`scrub_text(f"token {fake_bearer}") == ("token Bearer [REDACTED:token]", True)`，`scrub_text(f"id {fake_aws}") == ("id [REDACTED:aws-key]", True)`，`scrub_text(block) == ("[REDACTED:private-key]", True)`。
  - AC-11.3：`接口测试文件` 的 `test_export_redacts_secrets_and_lists_fields`：alice 建团队，请求体为 `{"name": "脱敏队", "actor": "alice", "cloud_env": {"region": "cn", "client_secret": "S-1", "client_id": "id-1"}}`；加 agent 成员，`card` 为 `{"prompt": "调用时使用 client_secret=S-2 ，密钥 " + "sk-" + "a" * 24}`；`PUT /api/teams/{team_id}/assistant` 带 `{"model": "m1", "capability_registry": [{"role_key": "reviewer", "role_name": "评审", "boundaries": ["不要泄露 AWS_SECRET_ACCESS_KEY=S-3"]}], "actor": "alice"}`；导出后断言 `team["cloud_env"] == {"region": "cn", "client_id": "id-1"}`，`members[0]["card_history"][0]["card"]["prompt"] == "调用时使用 client_secret=[REDACTED] ，密钥 [REDACTED:api-key]"`，`team["assistant"]["capability_registry"][0]["boundaries"] == ["不要泄露 AWS_SECRET_ACCESS_KEY=[REDACTED]"]`，`redacted == ["team.cloud_env.client_secret", "members[0].card_history[0].card.prompt", "team.assistant.capability_registry[0].boundaries[0]"]`；响应全文不含 `S-1`、`S-2`、`S-3`；`audit_lines(team_id)` 最后一条的 `detail["redacted"] == 3`。
- **FR-12**：WHEN 带 `download=1` 调用 `GET /api/teams/{team_id}/bundle`，THEN 返回同一份文档，响应头 `Content-Disposition` 为 `attachment; filename="agx-team-bundle-<team_id>-<YYYYMMDD>.json"`（日期取 `exported_at` 的 UTC 日期），并写一条审计 `bundle_downloaded`；此时不写 `bundle_exported`。
  - AC-12.1：`接口测试文件` 的 `test_download_bundle_sets_filename_and_audit`：alice 建团队；`GET /api/teams/{team_id}/bundle?actor=alice&download=1` 返回 200，`response.headers["content-disposition"] == f'attachment; filename="agx-team-bundle-{team_id}-{date}.json"'`（`date` 取响应里 `exported_at` 的前 10 位并去掉连字符），响应 JSON 的键与不带参数时相同；`audit_lines(team_id)` 只有 1 条，`event == "bundle_downloaded"`，`detail == {"team_id": "<team_id>", "file_name": "<同一个文件名>"}`；不带参数再请求一次后，审计变为两条，最后一条是 `bundle_exported`。
- **FR-13**：WHEN 把能力包文档提交到 `POST /api/teams/bundles`，THEN 新建一个团队（新的 `team_id`，`created_by` 为操作者，`scope` 为 `local`），每个 agent 成员绑定一个新建的数字专家并保留完整工牌历史，成员与 flow 的标识重新生成，flow 里的 `agent_id` 指向新成员，`entry` 为 `desktop` 的入口绑定指向新团队，返回 `{team, members}`，并在新团队目录下写一条审计 `bundle_imported`。
  - AC-13.1：`能力包测试文件` 的 `test_import_remaps_ids_and_references`：alice 建团队；成员用 `registry.create_member(team_id, member_kind="agent", avatar_id="av-1", role_key="reviewer", role_name="评审", card={"prompt": "v1"}, actor="alice")` 建立后再 `registry.update_member(team_id, member.member_id, {"card": {"prompt": "v2"}}, actor="alice")`；`FlowStore(registry).create_flow(team_id, name="写作", definition=DEFINITION(member.member_id), actor="alice")`；`registry.update_assistant(team_id, {"model": "m1", "capability_registry": [], "entry_bindings": [{"entry": "desktop", "target": "stale"}]}, actor="alice")`；`document = export_team_bundle(registry, team_id, actor="alice")`；`result = import_team_bundle(registry, document, actor="carol", avatar_registry=avatars)`；断言 `set(result) == {"team", "members"}`；新团队 `new_id = result["team"]["id"]` 不等于源团队 id，`created_by == "carol"`，`scope == "local"`，`name` 等于源团队名；`members` 长度为 1，`member_id` 不等于源成员的 id，`avatar_id` 非空，`avatars.get_avatar(avatar_id)` 的 `system_prompt == "v2"`、`created_by == f"team_bundle_import:{new_id}"`、`name == "<团队名> · 评审"`；`card_version == 2`，`[h["version"] for h in card_history] == [1, 2]`，`card_history[0]["updated_by"] == "alice"`，`card_history[0]["card"]["prompt"] == "v1"`，`card["prompt"] == "v2"`；`[f.flow_id for f in FlowStore(registry).list_flows(new_id)]` 不等于源 flow 的 id，且该 flow 的 `definition["nodes"][1]["config"]["agent_id"] == <新成员的 member_id>`；`registry.get_team(new_id).assistant["entry_bindings"] == [{"entry": "desktop", "target": new_id}]`；源团队的成员数仍为 1、`list_members(源团队 id)[0].member_id` 不变；`audit_lines(new_id) == [{"event": "bundle_imported", "actor": "carol", "at": <任意>, "detail": {"team_id": new_id, "members": 1, "flows": 1}}]`（`at` 只断言是非空字符串）。
- **FR-14**：WHEN 能力包文档不合法，或新团队与已有团队重名，THEN 导入返回 422（`detail` 以 `invalid team bundle: ` 开头，flow 定义不合法时以 `flows[<下标>]: ` 开头）或 409 `team_name_conflict`，且不留下任何新团队、数字专家与审计文件。
  - AC-14.1：`接口测试文件` 的 `test_import_bundle_validation_and_name_conflict`：alice 建团队「重名队」；`POST /api/teams/bundles` 带 `DOCUMENT("重名队", [], [])` 返回 409 `team_name_conflict`；带 `DOCUMENT("新队", [MEMBER("m1")], [FLOW("f1", "m1")])` 加 `{"actor": "carol"}` 返回 200，键恰为 `{team, members}`，`team["created_by"] == "carol"`，`members[0]["role_key"] == "reviewer"`；随后依次提交以下文档，都返回 422：`{}`（`detail == "invalid team bundle: unsupported format"`）、`{**DOCUMENT("再导一次", [], []), "format_version": 2}`（`detail == "invalid team bundle: unsupported format_version"`）、`{**DOCUMENT("字段队", [], []), "bogus": 1}`（`detail == "invalid team bundle: unknown field: bogus"`）、`DOCUMENT("成员队", [{**MEMBER("m1"), "avatar_id": "x"}], [])`（`detail == "invalid team bundle: unknown field: avatar_id"`）、`DOCUMENT("引用队", [MEMBER("m1")], [FLOW("f1", "m2")])`（`detail == "invalid team bundle: flows[0] 引用了能力包里不存在的成员：m2"`）；每次失败后 `GET /api/teams` 的团队数都为 2，`tmp_path / "agx_home" / "avatars"` 不存在或为空。
  - AC-14.2：`能力包测试文件` 的 `test_import_invalid_flow_definition_rolls_back`：`document = DOCUMENT("坏流程队", [MEMBER("m1")], [{**FLOW("f1", "m1"), "definition": {"version": "1.1.0", "nodes": [], "edges": []}}])`；`import_team_bundle(registry, document, actor="carol", avatar_registry=avatars)` 抛 `TeamValidationError`，消息以 `flows[0]: ` 开头且包含 `工作流节点数量须为 1 至 20 个，实际 0 个`；`registry.list_teams() == []`，`avatars.root` 下没有子目录，`tmp_path / "teams"` 下没有 `audit.jsonl`。
- **FR-15**：WHEN 导入在新建团队之后的任何一步失败（包括写审计失败），THEN 接口返回 500 `bundle_import_failed`，本次新建的数字专家与新团队目录全部删除，源数据不受影响；同一份文档之后可以重新导入成功。
  - AC-15.1：`能力包测试文件` 的 `test_import_rolls_back_everything_on_failure`：`document = DOCUMENT("回滚队", [MEMBER("m1"), MEMBER("m2")], [FLOW("f1", "m1")])`；`registry.create_team("源队", actor="alice")` 记下团队目录名；用 `monkeypatch.setattr` 把 `TeamRegistry.create_member` 换成「第 2 次调用抛 `OSError("disk full")`、其余调用原样执行」的函数；`import_team_bundle(registry, document, actor="carol", avatar_registry=avatars)` 抛 `BundleImportError` 且 `code == "bundle_import_failed"`；`[p.name for p in registry.root.iterdir()]` 只有源团队的目录名；`avatars.root` 下没有子目录；撤销替换后重新导入返回 200 形状的结果（`set(result) == {"team", "members"}`，`members` 长度为 2），`avatars.root` 下有 2 个子目录。
  - AC-15.2：`接口测试文件` 的 `test_import_via_api_rolls_back_and_returns_500`：alice 先建一个团队「已有队」；把 `TeamRegistry.create_member` 替换成 AC-15.1 的函数后，`POST /api/teams/bundles` 带 `DOCUMENT("回滚队", [MEMBER("m1"), MEMBER("m2")], [])` 返回 500 `{"detail": "bundle_import_failed"}`；`GET /api/teams` 仍只有 1 个团队，`tmp_path / "agx_home" / "avatars"` 不存在或为空。
  - AC-15.3：`能力包测试文件` 的 `test_import_audit_failure_rolls_back`：把 `agenticx.team.bundle.append_audit` 替换成抛 `AuditWriteError("audit_write_failed")` 的函数；`import_team_bundle(registry, DOCUMENT("审计队", [MEMBER("m1")], []), actor="carol", avatar_registry=avatars)` 抛 `BundleImportError`；`registry.list_teams() == []`，`avatars.root` 下没有子目录。
- **NFR-1**：token 只以 sha256 摘要落盘，审计记录不含任何正文、token 或摘要（AC-1.1、AC-3.1 覆盖）。
- **NFR-2**：导出只读取团队目录下的 `team.yaml`、`members.yaml` 与 `flows/*.yaml`，不读取其它目录（AC-9.1 覆盖）。

## 7. 测试命令

以下命令都在仓库根目录执行，运行前不需要额外准备（测试用 `tmp_path` 隔离 `AGX_HOME`，仓库根目录的 `tests/conftest.py` 还会把 `HOME` 重定向到临时目录）。前提：nat-06 的 `agenticx/flow/store.py` 已落地（FR-10、FR-13 至 FR-15 的构造数据调用 `FlowStore`）。起草时的环境：Python 3.13.12、pytest、PyYAML、FastAPI。

本次改动新增的测试（3 个文件）：

```bash
cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_team_invites.py tests/test_team_bundle.py tests/test_team_share_api.py -q --no-cov
```

受 `team_routes.py` 改动影响的既有测试（回归）：

```bash
cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_team_api.py tests/test_team_assistant_api.py -q --no-cov
```

起草时在未改动的代码上运行过第二条命令：18 passed。

### 7.1 完成判定

- 判定命令：`cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_team_invites.py tests/test_team_bundle.py tests/test_team_share_api.py tests/test_team_api.py tests/test_team_assistant_api.py -q --no-cov`

实施第一步先新增三个测试文件（此时判定命令因 `agenticx/team/invites.py`、`agenticx/team/bundle.py`、`agenticx/team/audit.py` 还不存在而导入失败），属于预期的先失败；三个模块落地后再改 `team_routes.py` 让接口测试通过。

## 8. 回滚方式

- 开关：`AGX_TEAM_SPACE=0` 时 `server.py` 不调用 `register_team_routes`，本规划的 6 条路由与原有 `/api/teams*` 一起返回 404；已经写在团队目录下的 `invites.yaml` 与 `audit.jsonl` 保留在磁盘上，不被读取。
- 提交范围：本规划对应一个提交，用 `git revert` 回退，共 7 个文件——新增的 `agenticx/team/audit.py`、`agenticx/team/invites.py`、`agenticx/team/bundle.py` 与 3 个测试文件被删除；`agenticx/studio/team_routes.py` 只回退 5.4 的三处改动（导入、`_team_http_error` 的四条映射、追加的 6 条路由）。
- 回滚后没有数据迁移：邀请与审计都是团队目录下的普通文件，回滚后留着；重新启用本规划后，原有邀请按 D5 的有效性规则继续判断。
- 导入出的团队要清理时，由该团队的创建者调用 `DELETE /api/teams/{team_id}` 删除团队目录，并删除导入时新建的数字专家（`created_by` 为 `team_bundle_import:<team_id>` 的那些）；对外发出过能力包时，按主规划风险表的回滚方式处理：撤销链接并清理导入副本。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
agenticx/team/audit.py
agenticx/team/invites.py
agenticx/team/bundle.py
agenticx/studio/team_routes.py
tests/test_team_invites.py
tests/test_team_bundle.py
tests/test_team_share_api.py
```

- 不得碰的文件或函数：`agenticx/team/registry.py` 整个文件，尤其是 `TeamRegistry.update_team`、`delete_team`、`update_assistant`、`create_member`、`update_member`、`delete_member` 里的 `if actor != team.created_by:` 判断与 `raise TeamPermissionDeniedError("mentor_permission_denied")`；`agenticx/team/assistant.py`、`agenticx/team/avatar_sync.py`、`agenticx/team/__init__.py`；`agenticx/studio/server.py`；`agenticx/avatar/registry.py`；`agenticx/flow/` 下的全部文件；`desktop/` 与 `enterprise/` 下的全部文件；`pyproject.toml`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 实施记录（实施时与起草稿的差异，行为与设计决定一致）

- `FlowStore` 的签名与 `FlowRecord` 字段与 plan 一致，按磁盘上的真实代码调用；`_now_iso`、`_atomic_write_text`、`_SAFE_ID_RE` 是 `registry` 的模块级函数，改为从 `registry` 导入。
- 导入能力包时只改写 `desktop` 入口绑定的 `target`（按 D9）；5.3 第 6 步写的是「每条」，两者只对非导出能力包有差别。
- 测试写法上的调整（断言内容不变）：AC-10.1 比较成员时注入真实时间戳；AC-13.1 导出后先给源团队改名再导入（同名导入必然 409，见 D10）；AC-11.3 的 `redacted` 顺序按 D8；AC-14.1 断言每次失败后不新增数字专家；AC-1.1 按「文件全文不含 token 的值」断言（键名 `token_sha256` 本身含该词）。
- 已知限制：邀请里的角色（`member` / `mentor` / `admin`）只是成员身上的标记，团队现有权限判断没有改变；桌面端没有注册深链协议，`agx-team://invite?token=…` 链接目前不会被应用直接打开。

## 11. 评审修复记录

- 2026-12-18（独立代码评审）：导出的密钥过滤太弱，`cloud_env` 里的 `password`、`api_key`、`access_token`、`database_url` 等被原样导出，`redacted` 里也没有提示。修法：`is_secret_name` 增加按子串匹配的凭据关键词（`password`、`passwd`、`secret`、`token`、`api_key`、`apikey`、`access_key`、`private_key`、`database_url`、`connection_string`、`authorization`）；`_SHAPE_PATTERNS` 增加连接串、JWT、`github_pat_`、Google `AIza`、`Basic` 五种形态；`scrub_text` 改为先替换形态、再做赋值行。规则以 5.3 为准，第 3 节原先「不扩充关键词表」的限制随之取消。
- 2026-12-18：赋值行会吞掉右引号，并把 `==` 当成分隔符，`last.output contains "client_secret=abc"` 导出后变成未闭合的字面量，能力包无法导入。修法：带引号的值从引号整体匹配到同一种右引号并保留引号，不带引号的值不再吞掉末尾的引号；`==`、`!=`、`>=`、`<=` 按比较处理，不当作键值分隔符。
- 2026-12-18：两条 `desktop` 入口绑定的 `target` 不同时，导入改写后重复，恒 500。修法：`import_team_bundle` 改写后按 `(entry, target)` 去重（5.3 第 6 步）。评审同时指出数字专家回滚的日志标签是 `team_apply`：核对后 `bundle.py` 自己的日志已是 `team_bundle_import`，`team_apply` 出自 `agenticx/team/assistant.py` 的 `_rollback_apply`，该文件不在本次允许修改的范围内，未改。
- 2026-12-18：`tests/test_team_bundle.py` 追加 9 个用例，先失败后修复：`test_is_secret_name_matches_credential_keywords`、`test_export_drops_credentials_stored_under_credential_keys`、`test_scrub_text_replaces_common_credential_shapes`、`test_export_replaces_credential_shapes_and_lists_fields`、`test_scrub_text_leaves_ordinary_text_unchanged`、`test_export_leaves_ordinary_text_unchanged`、`test_scrub_text_keeps_quotes_and_skips_comparisons`、`test_export_keeps_predicates_valid_for_import`、`test_import_merges_duplicate_desktop_bindings`。


# Near 团队能力补齐 04：团队助理与冷启动建队

Planned-with: GLM-5.4
Suggested-Impl-Model: GLM-5.4
Plan-Kind: sub
Parent-Plan: 2026-12-18-near-agent-team-master

**起草时核对过的仓库状态：** 分支 `feat/near-agent-team`，HEAD `d228b876d`（nat-01、nat-02 已落地），2026-12-18。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

做完之后，每个团队对象多一个随 `team.yaml` 持久化的 `assistant` 字段（模型、岗位能力注册表、入口登记），可以通过 `GET/PUT /api/teams/{team_id}/assistant` 读写；对团队调用 `POST /api/teams/{team_id}/assistant/propose` 能按写死的规则（仓库标志性文件 + 目标文本关键词）得到确定的岗位方案；调用 `POST /api/teams/{team_id}/assistant/apply` 能按岗位方案一次性建好成员（以及成员所需的数字专家），中途任何一步失败都整体回滚并返回错误。

## 2. 根因与证据

对应主规划差距 G3（没有团队助理，不能读仓库自动搭班）。证据：`desktop/src/components/groups/group-templates.ts` 只有静态角色预设；`agenticx/team/registry.py` 的 `Team` 对象没有 `assistant` 字段；`agenticx/studio/team_routes.py` 没有任何 `/assistant` 路由。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| `Team` 没有助理字段。`to_dict()` 用 `asdict(self)` 全量输出；`from_dict` 只取 dataclass 的已知字段（`known = set(cls.__dataclass_fields__.keys())`），文件里的未知键被静默丢弃。因此旧 `team.yaml`（没有 `assistant` 键）可以直接读取，新字段必须带默认值并放在字段列表末尾 | `agenticx/team/registry.py`：`class Team`、`Team.to_dict`、`Team.from_dict` | 81-103 |
| 错误体系：异常都继承 `TeamRegistryError` 并带 `code`；422 的 `detail` 是 `TeamValidationError` 的消息文本；路由统一用 `_team_http_error(exc)` 映射，没有识别的异常落到兜底的 400 | `agenticx/team/registry.py`：`class TeamRegistryError` 到 `class TeamValidationError`；`agenticx/studio/team_routes.py`：`_team_http_error` | registry.py 133-158；team_routes.py 47-64 |
| 现成的校验顺序写法：先 `_require_team`（404），再 `actor != team.created_by` 抛 403，然后未知字段与字段校验（422），最后写盘。`update_team` 的允许键集合是 `{"name", "description", "norms", "repo_bindings", "cloud_env"}`，不含 `assistant` | `agenticx/team/registry.py`：`TeamRegistry._require_team`、`update_team`、`delete_team` | 332-336；403-440；442-449 |
| nat-01 对成员的 avatar 只有一条要求：agent 成员的 `avatar_id` 必须是非空字符串，不检查 avatar 是否存在（`if member_kind == "agent" and not clean_avatar_id:`）。`delete_member` 只允许团队创建者调用 | `agenticx/team/registry.py`：`TeamRegistry.create_member`、`delete_member` | 457-532（480-487）；669-679 |
| 路由全部在 `register_team_routes` 的闭包内注册；请求体类型是 `dict[str, Any]`；每个处理函数第一句是 `check_token(x_agx_desktop_token)`；avatar 注册表用 `getattr(app.state, "avatar_registry", None)` 取得 | `agenticx/studio/team_routes.py`：`register_team_routes`、`update_team_member`、`rollback_team_member_card` | 67-73；177-202；217-243 |
| 开关关闭时整个 `register_team_routes` 不会被调用。新路由写进这个函数，就自动遵守 `AGX_TEAM_SPACE`，本规划不需要改 `server.py` | `agenticx/studio/server.py`：`if team_space_enabled():` 块 | 2505-2512 |
| nat-02 的工牌到 `AvatarConfig` 的固定映射 `build_avatar_patch(card)` 输出 5 个固定键，可以原样复用；新建成员不触发同步，同步只发生在带 `card` 的 PATCH 与 rollback | `agenticx/team/avatar_sync.py`：`build_avatar_patch`、`publish_member_card`、`avatar_sync_enabled` | 61-75；164-180；41-42 |
| `AvatarRegistry(root=...)` 的根目录可以注入；`get_avatar` 在不存在时返回 `None`；`create_avatar` 生成 12 位十六进制 id 并建立 workspace；`delete_avatar` 删除整个目录，失败时返回 `False`。它不校验 id 的字符，调用方要先用 `^[A-Za-z0-9_-]+$` 过滤 | `agenticx/avatar/registry.py`：`AvatarRegistry.__init__`、`get_avatar`、`create_avatar`、`delete_avatar` | 163-165；288-289；291-381；480-492 |
| 现有「批量建队 + 回滚」的参照（只读，不修改）：逐个创建 avatar，失败时逆序删除本次新建的 avatar；`created_by` 写成 `group_template:<模板id>` | `desktop/src/components/groups/group-template-creation.ts`：`createGroupFromTemplate`、`rollbackCreatedAvatars` | 117-216；73-103 |
| 静态角色预设的提示词拼法（只作参照，不依赖、不修改） | `desktop/src/components/groups/group-templates.ts`：`buildMember` | 36-60 |
| 两个 nat-01 用例把团队对象的键集合写死为 10 个键，新增 `assistant` 后这两处要各补一项 | `tests/test_team_registry.py`：`TEAM_KEY_ORDER` 与 `assert list(raw.keys()) == TEAM_KEY_ORDER`；`tests/test_team_api.py`：`TEAM_KEYS` 与 `assert set(team.keys()) == TEAM_KEYS` | 25-36、75；20-31、60 |
| API 测试写法：`monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))`，清掉 `AGX_TEAM_SPACE`、`AGX_TEAM_AVATAR_SYNC`、`AGX_DESKTOP_TOKEN`，`app = create_studio_app()`、`client = TestClient(app)`；失败注入的写法是 `with monkeypatch.context() as mp:` 加 `mp.setattr(AvatarRegistry, "update_avatar", ...)` | `tests/test_team_avatar_sync.py`：`sync_client`、`test_avatar_write_failure_restores_member_and_returns_500`；`tests/conftest.py`：`_isolated_agenticx_home`、`_guard_real_agenticx_home` | 28-37；578-639；32-51、98-135 |
| 测试配置：`asyncio_mode = "auto"`、`import-mode=importlib`，`addopts` 默认带覆盖率，运行时加 `--no-cov` 关闭 | `pyproject.toml`：`[tool.pytest.ini_options]` | 307-318 |

起草时的测试基线（2026-12-18 实跑）：`/opt/miniconda3/bin/python3 -m pytest tests/test_team_registry.py tests/test_team_api.py tests/test_team_avatar_sync.py -q --no-cov` 结果为 `36 passed`（10 + 13 + 13）。

根因：团队对象没有助理配置的落点，也没有任何代码把「仓库特征 + 目标」翻译成岗位方案；nat-01 只提供了逐个创建成员的接口，批量创建缺少「全部成功或全部撤销」的编排。

## 3. In scope / Out of scope

### In scope

- `agenticx/team/registry.py`：`Team` 新增 `assistant` 字段；新增助理注册表、岗位条目、入口登记的校验函数；`TeamRegistry` 新增 `get_assistant`、`update_assistant`。
- 新增 `agenticx/team/assistant.py`：岗位目录与选取规则、仓库特征扫描、只读上下文生成、`propose_team_roles`、`apply_team_roles`（含整体回滚）、三个新异常类。
- `agenticx/studio/team_routes.py`：新增 4 条路由，`_team_http_error` 增加 3 条映射。
- 新增测试 `tests/test_team_assistant.py`、`tests/test_team_assistant_api.py`；`tests/test_team_registry.py` 与 `tests/test_team_api.py` 各改一个键列表常量。

### Out of scope

- 不调用大模型：propose 是确定性规则，apply 不生成自然语言内容。
- 不做团队助理的运行时（不发起会话、不调用模型、不渲染 UI），主规划分层表里「团队对象层不渲染 UI，不直接调用模型」保持不变；桌面入口属于 `nat-03`。
- 不新增权限体系：写操作沿用「团队创建者」规则，读操作不校验操作者。
- 不改 `agenticx/avatar/registry.py`、`agenticx/team/avatar_sync.py`、`agenticx/team/__init__.py`、`agenticx/studio/server.py`；不改旧群聊、旧数字专家的行为；绑定已有数字专家的岗位不改写它的配置。
- 不做飞书群绑定（属于 `nat-11`，它有独立的 `channels/feishu` 接口）；`entry_bindings` 只做登记与读取。
- apply 不改写团队的 `assistant`（岗位方案要进注册表时由调用方另行 `PUT`）；apply 不与团队里已有成员按 `role_key` 去重。
- 不新增第三方依赖，不修改 `pyproject.toml`；主规划非目标中的「不新建权限体系或团队平台服务」「不替换数字专家」在本规划中同样适用。

## 4. 契约引用

实现主规划 `C-03 TeamAssistant 能力注册表` 全部三条，字段、路径原样照抄：

- 挂在 Team 下：`assistant` 字段 `{model, capability_registry: [{role_key, role_name, skills, tools, deliverables, boundaries}], entry_bindings}`；随 `team.yaml` 持久化。
- API：`GET/PUT /api/teams/{team_id}/assistant`；注册表内容可注入团队助理系统提示（只读上下文）。
- 冷启动建队：`POST /api/teams/{team_id}/assistant/propose`（body `{repo_path?, goal}`）返回岗位方案 `{roles: [...]}`；`POST /api/teams/{team_id}/assistant/apply` 批量创建成员，失败时整体回滚（删除本次已创建成员，返回错误）。

同时沿用的已有契约：

- `C-01`：`AGX_TEAM_SPACE` 默认开启，关闭时 `/api/teams*` 返回 404；团队不存在 404 `detail="team_not_found"`；非法字段 422。
- `C-02`：无权限 403 `detail="mentor_permission_denied"`；本地模式下操作者由请求体或 query 的 `actor` 传入，缺省 `"local-owner"`；agent 成员必须有 `avatar_id`；成员字段与 `card` 结构不变。
- nat-02：`PATCH` 团队成员带 `card` 与 `card/rollback` 的同步行为不变，本规划不触碰这两条路径。
- 主规划验收门波 2 中属于本规划的一项：冷启动 propose / apply 失败整体回滚测试通过。

契约没有写明、由本规划定死的补充约定（错误码、`entry_bindings` 结构、propose 规则、apply 细节）见下一节「设计决定」，实施时以该节为准。

## 设计决定

### D1 `assistant` 字段的取值与存储

- `Team` 新增字段 `assistant: Dict[str, Any] = field(default_factory=dict)`，放在字段列表末尾（`updated_at` 之后）。`to_dict()` 输出的键顺序因此变为 11 个：`id, scope, name, description, norms, repo_bindings, cloud_env, created_by, created_at, updated_at, assistant`。
- 未配置时的取值固定为空字典 `{}`：新建团队的 `team.yaml` 写出 `assistant: {}`；nat-01 落地的旧 `team.yaml` 没有 `assistant` 键，`Team.from_dict` 取默认值，读回同样是 `{}`，不需要迁移。
- 已配置时固定为三个键、顺序固定：`{"model": str, "capability_registry": [...], "entry_bindings": [...]}`。每个岗位条目固定六个键、顺序固定：`role_key, role_name, skills, tools, deliverables, boundaries`；每个入口登记固定两个键：`entry, target`。
- 读写入口只有两个：`GET /api/teams/{team_id}/assistant` 与 `PUT /api/teams/{team_id}/assistant`。`POST /api/teams` 与 `PATCH /api/teams/{team_id}` 的请求体不接受 `assistant` 键（沿用 nat-01 规则，出现即 422 `unknown field: assistant`）；但这两个接口返回的 `team` 对象里带有 `assistant`。
- `team.yaml` 里手改出非映射的 `assistant` 值时，`get_assistant` 按 `{}` 返回，不抛错。

### D2 注册表校验规则（`PUT` 请求体）

请求体允许的键：`model`、`capability_registry`、`entry_bindings`、`actor`。`PUT` 是整体替换：请求体里没出现的 `capability_registry` 或 `entry_bindings` 写成 `[]`。`actor` 只用于权限判断，不存储。

| 字段 | 规则 | 不满足时的 `detail`（均为 HTTP 422） |
| --- | --- | --- |
| 请求体 | 多出允许范围以外的键 | `unknown field: <按字符串排序后的第一个多余键>` |
| `model` | 必填；字符串；`strip()` 后非空；按 `strip()` 后的值存储 | `model must be a non-empty string` |
| `capability_registry` | 可省略；出现时必须是 list | `capability_registry must be a list` |
| 岗位条目 | 每项必须是 dict | `capability_registry[i] must be a mapping` |
| 岗位条目 | 只允许 `role_key, role_name, skills, tools, deliverables, boundaries` 六个键 | `capability_registry[i] unknown field: <第一个多余键>` |
| `role_key`、`role_name` | 必填；字符串；`strip()` 后非空；按 `strip()` 后的值存储 | `capability_registry[i].role_key must be a non-empty string`（`role_name` 同理） |
| `skills`、`tools`、`deliverables`、`boundaries` | 可省略（存为 `[]`）；出现时必须是字符串数组；元素原样存储，不去空白、不去重 | `capability_registry[i].skills must be a list of strings`（其余三个字段同理） |
| `role_key` 唯一性 | 同一份注册表内 `role_key` 不得重复 | `duplicate role_key: <重复的 role_key>` |
| `entry_bindings` | 可省略；出现时必须是 list | `entry_bindings must be a list` |
| 入口登记 | 每项必须是 dict，且键集合恰为 `{entry, target}` | `entry_bindings[i] must have exactly entry and target` |
| `entry` | 字符串；`strip()` 后匹配 `^[a-z][a-z0-9_]*$` | `entry_bindings[i].entry must match ^[a-z][a-z0-9_]*$` |
| `target` | 字符串；`strip()` 后非空 | `entry_bindings[i].target must be a non-empty string` |
| 入口唯一性 | 同一份 `entry_bindings` 内 `(entry, target)` 不得重复 | `duplicate entry binding: <entry>:<target>` |

`entry_bindings` 的结构定为「团队助理调用入口的登记表」：`entry` 是入口类型标识（本版约定使用 `desktop` 与 `feishu` 两个取值，校验只做格式检查，方便后续波次登记新的入口类型）；`target` 是该入口下的目标标识（桌面入口填团队 id，飞书入口填群 id）。本版对它只做存取与只读展示，不根据它发起任何动作。

条目按列表顺序逐项校验，遇到第一处不合格就抛出该处的消息。消息里的 `i` 是条目在列表里的下标，从 0 起。

### D3 接口、权限与错误码

四个新接口都在 `register_team_routes` 里注册，处理函数第一句是 `check_token(x_agx_desktop_token)`。操作者解析沿用 nat-01 的 `_resolve_actor(payload, actor)`（请求体 `actor` 优先于 query，缺省 `"local-owner"`）。

| 方法与路径 | 请求 | 成功响应 | 权限 |
| --- | --- | --- | --- |
| `GET /api/teams/{team_id}/assistant` | 无 | 200 `{"assistant": {...}}` | 不校验操作者 |
| `PUT /api/teams/{team_id}/assistant` | JSON 请求体（允许键见 D2）+ 可选 query `actor` | 200 `{"assistant": <写入后的完整注册表>}` | 仅团队创建者 |
| `POST /api/teams/{team_id}/assistant/propose` | JSON 请求体，允许键 `repo_path`、`goal`、`actor` | 200 `{"roles": [...]}` | 不校验操作者（只读计算，不写任何文件） |
| `POST /api/teams/{team_id}/assistant/apply` | JSON 请求体，允许键 `roles`、`actor`；可选 query `actor` | 200 `{"members": [成员对象, ...]}` | 仅团队创建者 |

四个接口的检查顺序都遵守 nat-01 的「存在 404 → 权限 403 → 校验 422 → 引用对象存在性 404 → 写入」。请求体不是 JSON 对象时由 FastAPI 直接返回 422。

| 异常（`agenticx/team/assistant.py` 中定义，均继承 `TeamRegistryError`） | HTTP | `detail` | 触发场景 |
| --- | --- | --- | --- |
| `RepoPathNotFoundError`（`code = "repo_path_not_found"`） | 404 | `repo_path_not_found` | propose 的 `repo_path` 经 `expanduser()` 后不是已存在的目录 |
| `AvatarNotFoundError`（`code = "avatar_not_found"`） | 404 | `avatar_not_found` | apply 的岗位带了 `avatar_id`，但它不匹配 `^[A-Za-z0-9_-]+$`，或 `AvatarRegistry.get_avatar` 返回 `None` |
| `TeamApplyError`（`code = "team_apply_failed"`） | 500 | `team_apply_failed` | apply 创建过程中任何一步抛出异常；此时已执行回滚 |

沿用 nat-01、nat-02 的错误：团队不存在 404 `team_not_found`；非团队创建者 403 `mentor_permission_denied`；校验失败 422，`detail` 为消息文本；`members.yaml` 损坏 500 `team_storage_corrupt`。

propose 的 422 消息：多余键 `unknown field: <键>`；`goal` 缺失、不是字符串或 `strip()` 后为空时 `goal must be a non-empty string`；`repo_path` 不是 `None`，但又不是非空字符串（例如 `123` 或 `""`）时 `repo_path must be a non-empty string`。`repo_path` 展开时无法确定家目录（例如 `~` 后面是不存在的用户名）同样按 404 `repo_path_not_found` 处理。岗位条目的 `avatar_id` 出现但不是字符串（包括 `null`）时返回 422 `roles[i].avatar_id must be a string`。

apply 的 422 消息：多余键 `unknown field: <键>`；`roles` 缺失、不是 list 或为空列表时 `roles must be a non-empty list`；岗位条目不是 dict 时 `roles[i] must be a mapping`；岗位条目出现六个键与 `avatar_id` 之外的键时 `roles[i] unknown field: <键>`；`role_key`、`role_name` 不合格时 `roles[i].role_key must be a non-empty string`（`role_name` 同理）；四个数组字段不合格时 `roles[i].skills must be a list of strings`（其余同理）；`role_key` 重复时 `duplicate role_key: <role_key>`；`avatar_id` 出现但不是字符串时 `roles[i].avatar_id must be a string`。

### D4 只读上下文

本版不实现团队助理的会话运行时，只提供两个纯函数，供调用方把注册表内容作为只读上下文拼进团队助理的系统提示：

- `build_assistant_context(assistant: Any) -> str`：把注册表渲染成一段文本。`assistant` 不是 dict 时按 `{}` 处理；`model` 为空且没有岗位条目、没有入口登记时返回空字符串 `""`。否则输出各行以 `\n` 连接，行内容固定为：
  1. `## 团队能力注册表（只读上下文，不要改写）`
  2. `- 助理模型：<model>`；`model` 为空时写 `- 助理模型：（未指定）`
  3. 有岗位条目时输出 `- 岗位：`，随后每个条目一行：`<序号>. <role_key>（<role_name>）技能：<技能>；工具：<工具>；交付物：<交付物>；边界：<边界>`，序号从 1 起
  4. 有入口登记时输出 `- 入口：`，随后每条一行：`<序号>. <entry> → <target>`
- 列表的展示规则：只保留字符串元素，逐个 `strip()`、丢弃空串，用 `、` 连接；没有可展示的元素时写 `（无）`。不是 dict 的岗位条目或入口条目直接跳过。
- `inject_assistant_context(system_prompt: str, assistant: Any) -> str`：上下文为空时原样返回 `system_prompt`；否则返回 `system_prompt.rstrip() + "\n\n" + 上下文`（`system_prompt` 去掉尾部空白后为空时只返回上下文）。

### D5 propose 的确定性规则（不调用模型）

输出只由两样输入决定：仓库特征信号 `signals`（六个布尔值）和目标文本 `goal`。输出里不含时间戳、随机数或团队数据，同样的输入必然得到同样的输出。

**第一层：仓库特征扫描 `scan_repo_signals(repo_root: Path) -> Dict[str, bool]`**

1. 只读取目录项的名称，不读取任何文件内容。最多看两层：仓库根目录的直接子项（第 0 层集合），以及根目录下每个子目录的直接子项（第 1 层集合）。名称一律转小写后比较。
2. 第 1 层只扫描名字不在跳过表里的子目录，并且不跟随符号链接。跳过表 `SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", "target", "vendor", ".tox", ".mypy_cache", ".pytest_cache", ".idea", ".vscode"}`。
3. 列目录时遇到 `OSError`，该目录按空集合处理，不抛错。
4. 六个信号的判定，对「第 0 层集合」和「每个第 1 层集合（连同它所属子目录的名字）」逐一判断，任一命中即为真：

| 信号 | 判定（集合之间的「含有」指小写名称的成员判断） |
| --- | --- |
| `frontend` | 同一个集合里既有 `package.json`，又含有 `FRONTEND_FILES` 里的任一项；或者第 1 层子目录的名字在 `FRONTEND_DIRS` 里且该集合含有 `package.json` |
| `backend` | 集合含有 `BACKEND_FILES` 里的任一项，或含有以 `.csproj` 结尾的名称；或者第 1 层子目录的名字在 `BACKEND_DIRS` 里且该集合含有 `package.json` |
| `tests` | 集合含有 `TEST_DIRS` 或 `TEST_FILES` 里的任一项 |
| `data` | 集合含有 `DATA_DIRS` 里的任一项 |
| `api` | 集合含有 `API_FILES` 或 `API_DIRS` 里的任一项，或含有以 `.proto` 结尾的名称 |
| `docs` | 只看第 0 层集合：含有 `DOCS_DIRS` 或 `DOCS_FILES` 里的任一项 |

```python
FRONTEND_FILES = {"vite.config.ts", "vite.config.js", "vite.config.mjs", "next.config.js", "next.config.mjs",
                  "next.config.ts", "svelte.config.js", "svelte.config.ts", "nuxt.config.ts", "nuxt.config.js",
                  "angular.json", "vue.config.js", "astro.config.mjs", "astro.config.ts", "remix.config.js", "expo.json"}
FRONTEND_DIRS = {"frontend", "front-end", "web", "client", "desktop", "ui", "mobile", "electron"}
BACKEND_FILES = {"pyproject.toml", "requirements.txt", "setup.py", "pipfile", "go.mod", "pom.xml", "build.gradle",
                 "build.gradle.kts", "cargo.toml", "gemfile", "composer.json", "mix.exs"}
BACKEND_DIRS = {"backend", "back-end", "server", "api", "service", "services"}
TEST_DIRS = {"test", "tests", "__tests__", "spec", "e2e"}
TEST_FILES = {"pytest.ini", "tox.ini", "jest.config.js", "jest.config.ts", "vitest.config.ts", "vitest.config.mjs",
              "playwright.config.ts", "playwright.config.js", "cypress.config.js", "cypress.config.ts"}
DATA_DIRS = {"data", "datasets", "dataset", "sql", "migrations", "migration", "db", "database", "etl", "notebooks", "warehouse"}
API_FILES = {"openapi.json", "openapi.yaml", "openapi.yml", "swagger.json", "swagger.yaml", "swagger.yml",
             "asyncapi.yaml", "asyncapi.yml", "schema.graphql"}
API_DIRS = {"proto", "protos", "graphql", "gql"}
DOCS_DIRS = {"docs", "doc", "documentation", "adr", "design-docs", "specs"}
DOCS_FILES = {"changelog.md", "contributing.md"}
```

**第二层：目标文本关键词 `GOAL_KEYWORDS`**

先把 `goal` 转小写。纯 ASCII 的关键词按整词匹配（正则 `(?<![a-z0-9])<关键词>(?![a-z0-9])`，所以 `ui` 不会命中 `build`，`api` 不会命中 `capability`）；含非 ASCII 字符的关键词按子串匹配。一个岗位的关键词列表里任意一个命中即触发。

| 岗位 `role_key` | 关键词 |
| --- | --- |
| `product-manager` | `产品`、`需求`、`prd`、`用户故事`、`原型` |
| `frontend-engineer` | `前端`、`页面`、`界面`、`ui`、`交互`、`组件`、`小程序`、`桌面端` |
| `backend-engineer` | `后端`、`服务端`、`接口`、`api`、`数据库`、`微服务`、`sdk`、`插件` |
| `api-designer` | `接口定义`、`openapi`、`swagger`、`契约`、`协议`、`graphql`、`proto` |
| `test-engineer` | `测试`、`质量`、`用例`、`回归`、`缺陷`、`bug`、`验收` |
| `data-analyst` | `数据`、`指标`、`报表`、`统计`、`数仓`、`etl`、`看板`、`dashboard` |
| `tech-writer` | `文档`、`手册`、`教程`、`知识库`、`faq`、`wiki` |

**第三层：合成岗位列表 `select_roles(goal: str, signals: Dict[str, bool]) -> List[str]`**

触发集合 = `{"tech-lead"}`（每个方案都带技术负责人）∪ {信号对应的岗位：`frontend→frontend-engineer`，`backend→backend-engineer`，`tests→test-engineer`，`data→data-analyst`，`api→api-designer`，`docs→tech-writer`，信号为真时取} ∪ {关键词命中的岗位}。输出按下面 `ROLE_CATALOGUE` 的键顺序过滤触发集合得到 `role_key` 列表。只有 `tech-lead` 被触发时，方案就是一个岗位。

**岗位目录 `ROLE_CATALOGUE`（键的先后就是输出顺序；每个岗位的内容原样作为方案里的岗位条目）**

```python
ROLE_CATALOGUE = {
    "product-manager": {"role_name": "产品经理",
        "skills": ["需求澄清", "PRD 撰写", "优先级排序", "验收标准定义"],
        "tools": ["file_read", "file_write", "web_search", "web_fetch", "request_clarification"],
        "deliverables": ["需求澄清清单", "结构化 PRD", "优先级与验收标准"],
        "boundaries": ["不编写代码", "不替技术负责人做技术选型"]},
    "tech-lead": {"role_name": "技术负责人",
        "skills": ["技术方案设计", "任务拆解", "依赖与风险评估", "代码评审"],
        "tools": ["file_read", "file_write", "file_edit", "code_outline", "list_files", "bash_exec", "todo_write"],
        "deliverables": ["技术方案与关键决策", "任务拆解与依赖清单", "评审意见"],
        "boundaries": ["不跳过测试直接宣布完成", "不对职责范围外的产品需求做最终决定"]},
    "frontend-engineer": {"role_name": "前端工程师",
        "skills": ["组件与状态管理", "接口对接", "可访问性与响应式布局", "前端测试"],
        "tools": ["file_read", "file_write", "file_edit", "code_outline", "bash_exec", "list_files"],
        "deliverables": ["可运行的前端实现", "交互与异常状态说明", "自测记录"],
        "boundaries": ["不修改服务端业务逻辑", "不擅自变更接口契约"]},
    "backend-engineer": {"role_name": "后端工程师",
        "skills": ["业务逻辑实现", "数据一致性与事务", "接口实现", "可观测性"],
        "tools": ["file_read", "file_write", "file_edit", "code_outline", "bash_exec", "list_files"],
        "deliverables": ["后端实现与迁移说明", "接口测试与异常用例", "运行诊断说明"],
        "boundaries": ["不修改前端界面代码", "不绕过权限与校验规则"]},
    "api-designer": {"role_name": "接口设计师",
        "skills": ["接口契约设计", "错误码与版本兼容", "协议文档"],
        "tools": ["file_read", "file_write", "web_search", "web_fetch"],
        "deliverables": ["接口契约与字段说明", "错误码表", "兼容与废弃策略"],
        "boundaries": ["不实现服务端或客户端代码"]},
    "test-engineer": {"role_name": "测试工程师",
        "skills": ["测试用例设计", "自动化测试", "缺陷定位", "回归验证"],
        "tools": ["file_read", "file_write", "file_edit", "bash_exec", "list_files", "todo_write"],
        "deliverables": ["测试用例与测试矩阵", "缺陷清单", "回归与验收结论"],
        "boundaries": ["不为通过测试而放宽断言", "不修改业务需求的验收标准"]},
    "data-analyst": {"role_name": "数据分析师",
        "skills": ["指标口径定义", "SQL 与数据清洗", "图表与看板", "结论校验"],
        "tools": ["file_read", "file_write", "bash_exec", "query_data_source", "list_data_sources", "web_search"],
        "deliverables": ["指标字典", "分析结果与图表", "数据质量与缺口说明"],
        "boundaries": ["不改动生产数据", "不输出无法追溯到数据来源的结论"]},
    "tech-writer": {"role_name": "文档工程师",
        "skills": ["技术文档写作", "SOP 与 FAQ 整理", "信息架构", "示例校验"],
        "tools": ["file_read", "file_write", "web_search", "web_fetch", "document_read_pages"],
        "deliverables": ["使用手册或 SOP", "FAQ 与示例", "文档修订记录"],
        "boundaries": ["不修改代码实现", "不发布未经实现验证的操作步骤"]},
}
```

岗位条目的输出形状：`{"role_key": <目录键>, "role_name": ..., "skills": [...], "tools": [...], "deliverables": [...], "boundaries": [...]}`，是从目录深拷贝出来的新对象；`tools` 里使用的名字都是 Studio 现有工具名。

`propose_team_roles` 对请求的处理：`repo_path` 缺省或为 `None` 时不扫描仓库，六个信号全为 `False`；给了 `repo_path` 时按 D3 校验后调用 `scan_repo_signals`。`goal` 按 `strip()` 后的值参与匹配。

### D6 apply 的建成员方式与整体回滚

**请求体**：`{"roles": [岗位条目, ...], "actor": "..."}`。岗位条目允许的键是 propose 返回的六个键，再加上可选的 `avatar_id`。

- 没带 `avatar_id`（或为空串）：apply 为这个岗位新建一个数字专家，并把成员绑定到它。新建的数字专家记入「本次新建清单」。
- 带了 `avatar_id`：成员绑定到这个已有的数字专家。它的配置不会被改写（与 nat-02「新建成员不同步」一致）。`avatar_id` 必须已存在，否则在创建任何东西之前就返回 404 `avatar_not_found`。

**执行步骤**

1. 预检（此阶段不写任何文件）：团队存在（404 `team_not_found`）→ 操作者是团队创建者（403 `mentor_permission_denied`）→ 请求体去掉 `actor` 后出现 `roles` 以外的键（422）→ `roles` 的形状校验（422，规则与消息见 D3；岗位条目按 D2 的岗位条目规则校验，`label` 换成 `roles[i]`，另允许 `avatar_id`）→ 逐个检查带 `avatar_id` 的岗位：`avatar_id.strip()` 不匹配 `^[A-Za-z0-9_-]+$`，或 `avatar_registry.get_avatar(...)` 返回 `None`，抛 `AvatarNotFoundError`。
2. 按岗位列表顺序逐个创建，每个岗位依次做下面三件事：
   - 定成员工牌：`card = {"prompt": build_role_prompt(role, team.name, team.norms), "tools": list(role["tools"]), "skills": list(role["skills"]), "brains": []}`。
   - 岗位没有 `avatar_id` 时新建数字专家：`patch = build_avatar_patch(card)`（复用 nat-02 的固定映射），调用 `avatar_registry.create_avatar(name=f"{team.name} · {role_name}", role=role_name, description=("、".join(deliverables) if deliverables else f"团队「{team.name}」成员"), system_prompt=patch["system_prompt"], tools_enabled=patch["tools_enabled"], skills_enabled=patch["skills_enabled"], resident_skills=patch["resident_skills"], brains_enabled=patch["brains_enabled"], created_by=f"team_apply:{team_id}")`，把返回的 `id` 记入本次新建清单。
   - 调用 `registry.create_member(team_id, member_kind="agent", avatar_id=<新建或给定的 id>, role_key=role["role_key"], role_name=role["role_name"], card=card, actor=actor)`，把返回的 `member_id` 记入本次已创建清单。成员的 `mentor_user_id` 由 nat-01 规则定为操作者，`card_version` 为 1。
3. 第 2 步任何一处抛出异常：先执行回滚，再抛 `TeamApplyError("team_apply_failed")`（用 `from` 保留原始异常），接口返回 500 `team_apply_failed`。
4. 全部成功：按岗位顺序返回成员对象列表，接口返回 `{"members": [...]}`。

`build_role_prompt(role, team_name, norms)` 的输出是以下各行用 `\n` 连接：`你是「<team_name>」团队中的<role_name>（岗位标识 <role_key>）。`、`技能：<技能>`、`可用工具：<工具>`、`默认交付物：<交付物>`、`职责边界：<边界>`、（仅当 `norms.strip()` 非空时）`团队规范：<norms>`、`协作规则：先确认目标、输入、约束与验收标准；只对本岗位职责范围内的结论负责；输出区分事实、假设、风险与待确认项。`。列表展示规则与 D4 相同（`strip()` 后用 `、` 连接，空列表写 `（无）`）。

**回滚规则**

1. 先按创建顺序的逆序删除本次已创建的成员：对每个 `member_id` 调用 `registry.delete_member(team_id, member_id, actor=actor)`。
2. 再按创建顺序的逆序删除本次新建的数字专家：对每个 `avatar_id` 调用 `avatar_registry.delete_avatar(avatar_id)`，返回值不是 `True` 算作删除失败。如果 `create_avatar` 在写出配置之后、返回之前失败，这个数字专家的 id 不会进入新建清单；因此调用前记下数字专家根目录的子目录名，失败时把差集补进新建清单，保证它也会被删除。
3. 每一步都单独包在 `except Exception` 里：某一步失败时写日志 `_logger.exception("team_apply rollback_failed kind=%s team_id=%s id=%s", kind, team_id, item_id)`（`kind` 为 `"member"` 或 `"avatar"`，`item_id` 为对应的 `member_id` 或 `avatar_id`），然后继续执行下一步。
4. 全部回滚步骤执行完后，无论是否有失败的步骤，都抛 `TeamApplyError("team_apply_failed")`（与 nat-02 对 `restore_failed` 的处理一致：失败写进日志，接口仍返回同一个错误码）。
5. 回滚只删除本次 apply 创建的成员与数字专家；绑定已有数字专家的岗位不删除该数字专家；`team.yaml` 在 apply 全程不被改写。

### D7 开关与隔离

- 四个新路由注册在 `register_team_routes` 内，`AGX_TEAM_SPACE` 为 `0` 或 `false` 时整个函数不被调用，新路由与原有 `/api/teams*` 一起返回 404。
- `AGX_TEAM_AVATAR_SYNC` 只管 nat-02 的两条同步路径（带 `card` 的 PATCH 与 rollback）。apply 为新岗位新建数字专家时在创建那一刻写入岗位内容，不经过 `sync_member_card_to_avatar`，因此不受这个开关影响；这个开关关闭时 nat-02 的既有测试保持通过。
- `AvatarRegistry` 在 `assistant.py` 的函数内部延迟导入（与 nat-02 相同），`agenticx/studio/server.py` 零改动。

## 5. 改动清单

### 5.1 `agenticx/team/registry.py`（修改，三处）

**(a) `Team` 增加字段**

- 位置：`@dataclass class Team` 的字段列表末尾。锚点代码（改之前，99-103 行一带）：

```python
    created_by: str = DEFAULT_ACTOR
    created_at: str = ""
    updated_at: str = ""

    def to_dict(self) -> Dict[str, Any]:
```

- 改之前：`Team` 只有 10 个字段，`to_dict()` 输出 10 个键。
- 改之后：在 `updated_at: str = ""` 与空行之间插入一行 `    assistant: Dict[str, Any] = field(default_factory=dict)`。`to_dict`、`from_dict` 不用改：`asdict(self)` 自动带上新字段，`from_dict` 的已知字段集合来自 `__dataclass_fields__`，旧文件缺这个键时取默认值 `{}`。
- 原因：C-03 要求 `assistant` 挂在 Team 下并随 `team.yaml` 持久化；带默认值放在末尾保证旧文件兼容、位置参数不受影响。

**(b) 新增注册表校验函数**

- 位置：`_clean_co_mentors` 之后、`_atomic_write_text` 之前。锚点代码（改之前，228 行）：

```python
def _atomic_write_text(path: Path, text: str) -> None:
```

- 改之前：两个函数之间没有任何助理相关代码。
- 改之后：在该定义之前插入下面的常量与函数（全部只做校验与规范化，不读写文件）：

```python
_ROLE_LIST_FIELDS = ("skills", "tools", "deliverables", "boundaries")
_ROLE_KEY_ORDER = ("role_key", "role_name", "skills", "tools", "deliverables", "boundaries")
_ENTRY_KEY_RE = re.compile(r"^[a-z][a-z0-9_]*$")


def _clean_string_list(value: Any, label: str) -> List[str]:
    if value is None:
        return []
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        raise TeamValidationError(f"{label} must be a list of strings")
    return list(value)


def _clean_capability_role(value: Any, label: str, *, allow_avatar_id: bool = False) -> Dict[str, Any]:
    # 按 D2 逐项校验；allow_avatar_id 为 True 时（apply 的岗位）额外接受 avatar_id，缺省存 ""。
    ...


def _clean_capability_registry(value: Any) -> List[Dict[str, Any]]:
    # None -> []；非 list -> "capability_registry must be a list"；逐项 _clean_capability_role(item, f"capability_registry[{index}]")；role_key 重复 -> "duplicate role_key: <key>"
    ...


def _clean_entry_bindings(value: Any) -> List[Dict[str, str]]:
    # None -> []；非 list -> "entry_bindings must be a list"；逐项按 D2 校验 entry / target 与唯一性
    ...


def _clean_assistant(payload: Any) -> Dict[str, Any]:
    # 非 dict -> "assistant must be a mapping"；model 必填非空；返回 {"model", "capability_registry", "entry_bindings"} 三键、顺序固定
    ...
```

- 原因：注册表、apply 岗位共用同一套岗位条目规则，集中放一处，避免两份校验各写一遍。

**(c) `TeamRegistry` 增加两个方法**

- 位置：`delete_team` 之后、成员小节标题之前。锚点代码（改之前，449-451 行）：

```python
        if team_dir is not None:
            shutil.rmtree(team_dir)

    # ---- member CRUD ----
```

- 改之前：`TeamRegistry` 没有读写 `assistant` 的方法，`update_team` 的允许键也不含它。
- 改之后：在 `# ---- member CRUD ----` 之前插入：

```python
    def get_assistant(self, team_id: str) -> Dict[str, Any]:
        team = self._require_team(team_id)
        assistant = team.assistant
        return copy.deepcopy(assistant) if isinstance(assistant, dict) else {}

    def update_assistant(
        self, team_id: str, payload: Any, *, actor: str = DEFAULT_ACTOR
    ) -> Team:
        actor = _normalize_actor(actor)
        team = self._require_team(team_id)
        if actor != team.created_by:
            raise TeamPermissionDeniedError("mentor_permission_denied")
        if not isinstance(payload, dict):
            raise TeamValidationError("assistant must be a mapping")
        unknown = set(payload) - {"model", "capability_registry", "entry_bindings"}
        if unknown:
            raise TeamValidationError(f"unknown field: {sorted(unknown, key=str)[0]}")
        team.assistant = _clean_assistant(payload)
        team.updated_at = _now_iso()
        self._write_team(team)
        return team
```

- 原因：与 `update_team` 的顺序（存在 → 权限 → 校验 → 写入）保持一致；`_write_team` 原样复用，`team.yaml` 因此多出 `assistant` 一节。`update_team`、`create_team`、`create_member` 等其余方法一行不改。

### 5.2 `agenticx/team/assistant.py`（新增）

- 位置：新文件。文件首 docstring 说明「Team assistant registry helpers: role proposal, batch apply with rollback」，末尾 `Author: Damon Li`；`from __future__ import annotations`；只用标准库与包内导入。
- 改之前：无此文件。
- 改之后：模块内容按下面的骨架实现（细节以 D3 至 D6 为准）：

```python
import copy
import logging
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

from agenticx.team.avatar_sync import build_avatar_patch
from agenticx.team.registry import (
    DEFAULT_ACTOR,
    TeamMember,
    TeamNotFoundError,
    TeamPermissionDeniedError,
    TeamRegistry,
    TeamRegistryError,
    TeamValidationError,
    _clean_capability_role,
)

_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")
_logger = logging.getLogger(__name__)


class RepoPathNotFoundError(TeamRegistryError):
    code = "repo_path_not_found"


class AvatarNotFoundError(TeamRegistryError):
    code = "avatar_not_found"


class TeamApplyError(TeamRegistryError):
    code = "team_apply_failed"
```

  三个异常类都直接继承 `TeamRegistryError`，不继承 `TeamNotFoundError`，这样 `_team_http_error` 里现有的 `isinstance(exc, TeamNotFoundError)` 分支不会把它们抢先映射成 `team_not_found`。

  其余成员：

| 名称 | 作用 |
| --- | --- |
| `SKIP_DIRS`、`FRONTEND_FILES`、`FRONTEND_DIRS`、`BACKEND_FILES`、`BACKEND_DIRS`、`TEST_DIRS`、`TEST_FILES`、`DATA_DIRS`、`API_FILES`、`API_DIRS`、`DOCS_DIRS`、`DOCS_FILES` | D5 的特征表，常量值照抄 D5 的代码块 |
| `ROLE_CATALOGUE`、`GOAL_KEYWORDS`、`SIGNAL_TO_ROLE` | D5 的岗位目录、关键词表、信号到岗位的映射（`{"frontend": "frontend-engineer", "backend": "backend-engineer", "tests": "test-engineer", "data": "data-analyst", "api": "api-designer", "docs": "tech-writer"}`） |
| `_match_keyword(keyword: str, goal_lower: str) -> bool` | 纯 ASCII 关键词整词匹配，其余子串匹配 |
| `scan_repo_signals(repo_root: Path) -> Dict[str, bool]` | D5 第一层 |
| `select_roles(goal: str, signals: Dict[str, bool]) -> List[str]` | D5 第三层，返回 `role_key` 列表 |
| `propose_roles(goal: str, repo_path: Optional[str] = None) -> List[Dict[str, Any]]` | `signals = scan_repo_signals(Path(repo_path).expanduser()) if repo_path else 全 False`；返回 `[{"role_key": key, **copy.deepcopy(ROLE_CATALOGUE[key])} for key in select_roles(goal, signals)]` |
| `propose_team_roles(registry, team_id, payload, *, unknown_fields=None) -> List[Dict[str, Any]]` | 团队存在性（`registry.get_team(team_id) is None` 时抛 `TeamNotFoundError`）→ 多余键（422）→ `goal`、`repo_path` 校验（D3）→ 调用 `propose_roles` |
| `build_assistant_context(assistant) -> str`、`inject_assistant_context(system_prompt, assistant) -> str` | D4 |
| `_join_list(value: Any) -> str` | 列表展示规则：只留字符串元素，`strip()`、去空串，用 `、` 连接，结果为空时返回 `（无）` |
| `build_role_prompt(role, team_name, norms="") -> str` | D6 的成员提示词 |
| `apply_team_roles(registry, team_id, payload, *, actor=DEFAULT_ACTOR, avatar_registry=None) -> List[TeamMember]` | D6：预检 → 逐个创建 → 异常时 `_rollback_apply` 后抛 `TeamApplyError("team_apply_failed")`；`avatar_registry` 为 `None` 时在函数内 `from agenticx.avatar.registry import AvatarRegistry` 并实例化 |
| `_rollback_apply(registry, team_id, member_ids, avatar_ids, actor, avatar_registry) -> List[str]` | D6 回滚规则；返回失败步骤的描述列表（只用于日志） |

- 原因：岗位规则与编排逻辑独立成模块，`registry.py` 只保留存储与校验；不在模块顶层导入 `agenticx.avatar.registry`，与 nat-02 的做法一致。

### 5.3 `agenticx/studio/team_routes.py`（修改，四处）

- **(a) 导入**。锚点代码（改之前，25-29 行）：

```python
from agenticx.team.avatar_sync import (
    AvatarSyncError,
    publish_member_card,
    rollback_member_card,
)
```

  改之后：在这一段之后追加

```python
from agenticx.team.assistant import (
    AvatarNotFoundError,
    RepoPathNotFoundError,
    TeamApplyError,
    apply_team_roles,
    propose_team_roles,
)
```

- **(b) 错误映射**。位置：`_team_http_error`。锚点代码（改之前，48-49 行）：

```python
    if isinstance(exc, AvatarSyncError):
        return HTTPException(status_code=500, detail="avatar_sync_failed")
```

  改之前：新异常没有映射，会落到函数末尾的兜底 400。
  改之后：在 `TeamValidationError` 判断之前追加三条，并把 `AvatarSyncError` 那条放在最前：

```python
    if isinstance(exc, AvatarSyncError):
        return HTTPException(status_code=500, detail="avatar_sync_failed")
    if isinstance(exc, TeamApplyError):
        return HTTPException(status_code=500, detail="team_apply_failed")
    if isinstance(exc, (RepoPathNotFoundError, AvatarNotFoundError)):
        return HTTPException(status_code=404, detail=exc.code)
```

- **(c) 文档字符串**。锚点代码（改之前，73 行）：`"""Register C-01 / C-02 /api/teams* routes."""`，改之后：`"""Register C-01 / C-02 / C-03 /api/teams* routes."""`。
- **(d) 新路由**。位置：`register_team_routes` 的末尾、`delete_team_member` 之后。锚点代码（改之前，245-258 行的末尾）：

```python
    @app.delete("/api/teams/{team_id}/members/{member_id}")
    async def delete_team_member(
```

  改之前：函数到 `delete_team_member` 为止。
  改之后：在 `delete_team_member` 的 `return {"ok": True}` 之后追加下面四个处理函数（函数名分别为 `get_team_assistant`、`update_team_assistant`、`propose_team_roles_route`、`apply_team_roles_route`；请求头参数统一写成 `x_agx_desktop_token: str | None = Header(default=None)`）：

```python
    @app.get("/api/teams/{team_id}/assistant")
    async def get_team_assistant(team_id: str, ...) -> dict:
        check_token(x_agx_desktop_token)
        try:
            return {"assistant": registry.get_assistant(team_id)}
        except TeamRegistryError as exc:
            raise _team_http_error(exc)

    @app.put("/api/teams/{team_id}/assistant")
    async def update_team_assistant(team_id: str, payload: dict[str, Any], ...) -> dict:
        check_token(x_agx_desktop_token)
        body = {k: v for k, v in payload.items() if k != "actor"}
        resolved_actor = _resolve_actor(payload, actor)
        try:
            registry.update_assistant(team_id, body, actor=resolved_actor)
            return {"assistant": registry.get_assistant(team_id)}
        except TeamRegistryError as exc:
            raise _team_http_error(exc)

    @app.post("/api/teams/{team_id}/assistant/propose")
    async def propose_team_roles_route(team_id: str, payload: dict[str, Any], ...) -> dict:
        check_token(x_agx_desktop_token)
        unknown_fields = sorted((k for k in payload if k not in {"repo_path", "goal", "actor"}), key=str)
        try:
            return {"roles": propose_team_roles(registry, team_id, payload, unknown_fields=unknown_fields)}
        except TeamRegistryError as exc:
            raise _team_http_error(exc)

    @app.post("/api/teams/{team_id}/assistant/apply")
    async def apply_team_roles_route(team_id: str, payload: dict[str, Any], ...) -> dict:
        check_token(x_agx_desktop_token)
        resolved_actor = _resolve_actor(payload, actor)
        try:
            members = apply_team_roles(
                registry, team_id, payload, actor=resolved_actor,
                avatar_registry=getattr(app.state, "avatar_registry", None),
            )
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        return {"members": [m.to_dict() for m in members]}
```

  其中 `update_team_assistant` 与 `apply_team_roles_route` 的签名里带 `actor: str | None = Query(default=None)`，与 `update_team`、`create_team_member` 的写法相同。
- 原因：新路由写进 `register_team_routes`，就随 `AGX_TEAM_SPACE` 一起开关，`server.py` 不需要改动；`apply` 通过 `app.state.avatar_registry` 拿到 Studio 已有的 avatar 注册表，与 nat-02 的两个路由一致。`register_team_routes` 的签名、`team_space_enabled`、`_resolve_actor` 和原有 10 个处理函数都不改。

### 5.4 `tests/test_team_registry.py`（修改一处）

- 位置：模块常量 `TEAM_KEY_ORDER`。锚点代码（改之前，34-36 行）：

```python
    "created_at",
    "updated_at",
]
```

- 改之前：列表共 10 项。
- 改之后：在 `"updated_at",` 后追加一行 `    "assistant",`。再在 `test_create_team_persists_yaml_and_reads_back` 中 `assert list(raw.keys()) == TEAM_KEY_ORDER`（75 行）的下一行追加 `assert raw["assistant"] == {}`。
- 原因：D1 给 `team.yaml` 增加了第 11 个键；这个用例把键顺序写死，需要同步。

### 5.5 `tests/test_team_api.py`（修改一处）

- 位置：模块常量 `TEAM_KEYS`。锚点代码（改之前，29-31 行）：

```python
    "created_at",
    "updated_at",
}
```

- 改之前：集合共 10 项。
- 改之后：在 `"updated_at",` 后追加一行 `    "assistant",`；并在 `test_create_list_get_rename_delete_team_via_api` 的 `assert set(team.keys()) == TEAM_KEYS`（60 行）下一行追加 `assert team["assistant"] == {}`。
- 原因：`GET /api/teams` 等接口返回的 `team` 对象多了 `assistant` 键。

### 5.6 `tests/test_team_assistant.py`（新增）

- 位置：新文件。文件首 docstring 说明覆盖助理注册表校验、只读上下文、propose 规则、apply 与回滚，末尾 `Author: Damon Li`；`from __future__ import annotations`；绝对导入。
- 改之前：无此文件。
- 改之后：注册表与团队用 `TeamRegistry(root=tmp_path / "teams")`，数字专家用 `AvatarRegistry(root=tmp_path / "avatars")`，两者都直接注入根目录，不依赖环境变量。合成仓库用 `tmp_path` 下的目录构造。用例清单见第 6 节 AC 中引用 `tests/test_team_assistant.py` 的条目，共 9 个：`test_assistant_field_defaults_and_reads_old_team_yaml`、`test_update_assistant_validates_and_persists`、`test_assistant_context_and_injection`、`test_scan_repo_signals_detects_markers`、`test_select_roles_follows_written_rules`、`test_apply_team_roles_creates_avatars_and_members`、`test_apply_team_roles_preflight_errors_create_nothing`、`test_apply_team_roles_rolls_back_on_midway_failure`、`test_apply_team_roles_rollback_failure_is_logged`。

### 5.7 `tests/test_team_assistant_api.py`（新增）

- 位置：新文件。文件首 docstring 说明覆盖 `/api/teams/{team_id}/assistant*` 四个接口与开关，末尾 `Author: Damon Li`；`from __future__ import annotations`；绝对导入。
- 改之前：无此文件。
- 改之后：夹具与 nat-02 的 `sync_client` 相同，可直接照抄 `tests/test_team_avatar_sync.py` 的 28-37 行：

```python
@pytest.fixture()
def assistant_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.delenv("AGX_TEAM_AVATAR_SYNC", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    app = create_studio_app()
    client = TestClient(app)
    yield client, app, tmp_path / "agx_home"
```

  用例共 5 个：`test_assistant_get_put_and_validation_via_api`、`test_propose_via_api_returns_roles_and_errors`、`test_apply_via_api_creates_members`、`test_apply_via_api_rolls_back_and_returns_500`、`test_assistant_routes_follow_team_space_switch_and_token`。建团队与建成员的小工具函数照抄 `tests/test_team_avatar_sync.py` 的 `_create_team`、`_create_member`（40-51 行）。

## 6. FR / NFR / AC

以下测试文件 `tests/test_team_assistant.py`、`tests/test_team_assistant_api.py` 与其中的测试函数都是本规划要新建的；实施时每条 AC 先写成失败的测试，再写实现。`ROLE_CATALOGUE`、`scan_repo_signals`、`select_roles`、`propose_roles`、`build_assistant_context`、`inject_assistant_context`、`build_role_prompt`、`propose_team_roles`、`apply_team_roles` 都从 `agenticx.team.assistant` 导入。

### FR-1 `assistant` 字段

- **FR-1**：WHEN 团队被创建、读取或经接口返回，THEN `team` 对象带有 `assistant` 字段，未配置时为 `{}`；WHEN 读取 nat-01 时期落盘的、没有 `assistant` 键的旧 `team.yaml`，THEN 读出的 `assistant` 为 `{}`，之后任何一次团队写盘都会带上 `assistant: {}`；WHEN `POST /api/teams` 或 `PATCH /api/teams/{team_id}` 的请求体里出现 `assistant` 键，THEN 返回 422，`detail` 为 `unknown field: assistant`。
  - AC-1.1：`tests/test_team_registry.py::test_create_team_persists_yaml_and_reads_back`（既有用例，按 5.4 补断言）。构造数据：`registry = TeamRegistry(root=tmp_path / "teams")`，`team = registry.create_team(name="产品研发组", actor="alice")`，读 `root / team.id / "team.yaml"`。断言：`list(raw.keys()) == TEAM_KEY_ORDER`（11 项，`"assistant"` 排在 `"updated_at"` 之后）、`raw["assistant"] == {}`、`TeamRegistry(root=root).get_team(team.id).assistant == {}`。
  - AC-1.2：`tests/test_team_assistant.py::test_assistant_field_defaults_and_reads_old_team_yaml`。构造数据：用 `TeamRegistry(root=tmp_path / "teams")` 建团队 `actor="alice"`；读出 `team.yaml`，`yaml.safe_load` 后 `del raw["assistant"]`，用 `yaml.safe_dump(raw, sort_keys=False, allow_unicode=True)` 写回，模拟旧文件。断言：`TeamRegistry(root=root).get_team(team.id).assistant == {}`；`TeamRegistry(root=root).update_team(team.id, {"norms": "新规范"}, actor="alice")` 成功且返回值的 `assistant == {}`，重写后的 `team.yaml` 解析出 `assistant == {}`；`Team.from_dict({"id": "t1", "scope": "local", "name": "旧队", "bogus": 1})` 的 `assistant == {}` 且对象没有 `bogus` 属性。
  - AC-1.3：`tests/test_team_assistant_api.py::test_assistant_get_put_and_validation_via_api`（第一段断言）。构造数据：`POST /api/teams` body `{"name": "注册表队", "actor": "alice"}`。断言：响应的 `set(team.keys()) == TEAM_KEYS`（`TEAM_KEYS` 已按 5.5 补上 `"assistant"`）且 `team["assistant"] == {}`；`PATCH /api/teams/{team_id}` body `{"assistant": {"model": "m1"}, "actor": "alice"}` 返回 422 且 `detail == "unknown field: assistant"`；`POST /api/teams` body `{"name": "另一队", "assistant": {}}` 返回 422 且 `detail == "unknown field: assistant"`。

### FR-2 注册表读写接口

- **FR-2**：WHEN 调用 `GET /api/teams/{team_id}/assistant`，THEN 返回 200 `{"assistant": <当前注册表>}`，团队不存在返回 404 `team_not_found`；WHEN 团队创建者调用 `PUT /api/teams/{team_id}/assistant` 且请求体符合 D2，THEN 整体替换注册表、刷新团队的 `updated_at`、写入 `team.yaml`，返回 200 `{"assistant": <规范化后的注册表>}`；WHEN 操作者不是团队创建者，THEN 403 `mentor_permission_denied`；WHEN 请求体不符合 D2 的任一规则，THEN 422，`detail` 为 D2 表中对应的消息，磁盘上的注册表不变。
  - AC-2.1：`tests/test_team_assistant.py::test_update_assistant_validates_and_persists`。构造数据：建团队 `name="注册表队"`、`actor="alice"`；合法请求 `payload = {"model": " m1 ", "capability_registry": [{"role_key": " tech-lead ", "role_name": "技术负责人", "skills": ["方案设计"], "tools": ["bash_exec", "file_read"], "deliverables": ["技术方案"], "boundaries": ["不写代码"]}, {"role_key": "tester", "role_name": "测试"}], "entry_bindings": [{"entry": "desktop", "target": "team-1"}, {"entry": "feishu", "target": "chat-1"}]}`。断言：`registry.update_assistant(team_id, payload, actor="alice")` 返回后，`registry.get_assistant(team_id)` 等于 `{"model": "m1", "capability_registry": [{"role_key": "tech-lead", "role_name": "技术负责人", "skills": ["方案设计"], "tools": ["bash_exec", "file_read"], "deliverables": ["技术方案"], "boundaries": ["不写代码"]}, {"role_key": "tester", "role_name": "测试", "skills": [], "tools": [], "deliverables": [], "boundaries": []}], "entry_bindings": [{"entry": "desktop", "target": "team-1"}, {"entry": "feishu", "target": "chat-1"}]}`；`list(assistant.keys()) == ["model", "capability_registry", "entry_bindings"]`，每个岗位条目的键顺序为 `["role_key", "role_name", "skills", "tools", "deliverables", "boundaries"]`；新建 `TeamRegistry(root=root)` 读回的结果相同；`team.yaml` 解析出的 `assistant` 与之相等；更新后的 `updated_at` 不早于更新前。随后的非法请求各抛 `TeamValidationError`，`str(exc)` 等于：`{}` → `model must be a non-empty string`；`{"model": "   "}` 与 `{"model": 1}` 同前；`{"model": "m", "bogus": 1}` → `unknown field: bogus`；`{"model": "m", "capability_registry": "x"}` → `capability_registry must be a list`；`{"model": "m", "capability_registry": [1]}` → `capability_registry[0] must be a mapping`；条目 `{"role_name": "x"}` → `capability_registry[0].role_key must be a non-empty string`；条目 `{"role_key": "x"}` → `capability_registry[0].role_name must be a non-empty string`；条目 `{"role_key": "x", "role_name": "y", "skills": "a"}` → `capability_registry[0].skills must be a list of strings`；条目 `{"role_key": "x", "role_name": "y", "tools": [1]}` → `capability_registry[0].tools must be a list of strings`；条目 `{"role_key": "x", "role_name": "y", "bogus": 1}` → `capability_registry[0] unknown field: bogus`；两个条目都是 `role_key="x"` → `duplicate role_key: x`；`{"model": "m", "entry_bindings": {}}` → `entry_bindings must be a list`；`{"model": "m", "entry_bindings": [{"entry": "desktop"}]}` → `entry_bindings[0] must have exactly entry and target`；`entry_bindings=[{"entry": "Desktop", "target": "t"}]` → `entry_bindings[0].entry must match ^[a-z][a-z0-9_]*$`；`entry_bindings=[{"entry": "desktop", "target": ""}]` → `entry_bindings[0].target must be a non-empty string`；两条 `{"entry": "desktop", "target": "team-1"}` → `duplicate entry binding: desktop:team-1`。这些非法请求之后 `get_assistant` 仍等于前述合法结果。另外断言：`actor="bob"` 的合法请求抛 `TeamPermissionDeniedError`（`code == "mentor_permission_denied"`）；`update_assistant("missing", {"model": "m"})` 抛 `TeamNotFoundError`；`get_assistant("missing")` 抛 `TeamNotFoundError`。
  - AC-2.2：`tests/test_team_assistant_api.py::test_assistant_get_put_and_validation_via_api`（第二段断言）。构造数据：团队创建者 `alice`；`PUT` body 取 AC-2.1 的合法请求并加 `"actor": "alice"`。断言：`GET /api/teams/{team_id}/assistant` 返回 200 且等于 `{"assistant": {}}`；`PUT` 返回 200，响应等于 `{"assistant": <AC-2.1 的规范化结果>}`；再次 `GET` 结果相同；`GET /api/teams/{team_id}` 的 `team["assistant"]` 等于同一对象；用同一个 `AGX_HOME` 新建 `create_studio_app()` 与 `TestClient` 后 `GET` 结果相同；`PUT` body `{"model": "m"}`（由 `alice`）返回 200 且 `assistant == {"model": "m", "capability_registry": [], "entry_bindings": []}`（整体替换，未出现的两项写为 `[]`）。非法请求逐条返回 422 且 `detail` 等于 AC-2.1 列出的对应消息（每条都带 `"actor": "alice"`）。权限与存在性：`PUT` 由 `bob`（query `?actor=bob`）发送返回 403 且 `detail == "mentor_permission_denied"`；query 为 `bob` 但 body 带 `"actor": "alice"` 时返回 200；`GET` 与 `PUT /api/teams/missing/assistant` 均返回 404 且 `detail == "team_not_found"`。

### FR-3 只读上下文

- **FR-3**：WHEN 调用 `build_assistant_context(assistant)`，THEN 按 D4 输出固定的文本块，`assistant` 为空或没有可展示内容时返回空字符串；WHEN 调用 `inject_assistant_context(system_prompt, assistant)`，THEN 上下文为空时原样返回 `system_prompt`，否则把上下文接在系统提示之后。
  - AC-3.1：`tests/test_team_assistant.py::test_assistant_context_and_injection`。构造数据：`assistant = {"model": "m1", "capability_registry": [{"role_key": "tech-lead", "role_name": "技术负责人", "skills": ["方案设计", "评审"], "tools": ["bash_exec"], "deliverables": [], "boundaries": ["不写代码"]}, "不是字典"], "entry_bindings": [{"entry": "desktop", "target": "team-1"}]}`；`context = "\n".join(["## 团队能力注册表（只读上下文，不要改写）", "- 助理模型：m1", "- 岗位：", "1. tech-lead（技术负责人）技能：方案设计、评审；工具：bash_exec；交付物：（无）；边界：不写代码", "- 入口：", "1. desktop → team-1"])`。断言：`build_assistant_context(assistant) == context`；`build_assistant_context({}) == ""`、`build_assistant_context(None) == ""`、`build_assistant_context({"model": "", "capability_registry": [], "entry_bindings": []}) == ""`；`build_assistant_context({"model": "", "entry_bindings": [{"entry": "feishu", "target": "c1"}]}) == "## 团队能力注册表（只读上下文，不要改写）\n- 助理模型：（未指定）\n- 入口：\n1. feishu → c1"`；`inject_assistant_context("  ", assistant) == context`；`inject_assistant_context("你是团队助理。 ", {}) == "你是团队助理。 "`；`inject_assistant_context("你是团队助理。 ", assistant) == "你是团队助理。\n\n" + context`。

### FR-4 propose 岗位方案

- **FR-4**：WHEN 对已存在的团队调用 `POST /api/teams/{team_id}/assistant/propose`（body `{repo_path?, goal}`），THEN 返回 200 `{"roles": [...]}`，岗位列表只由 D5 的规则决定：`goal` 的关键词命中的岗位、`repo_path` 指向的仓库特征信号对应的岗位，再加上固定带有的 `tech-lead`，按 `ROLE_CATALOGUE` 的键顺序输出；`repo_path` 缺省或为 `None` 时不扫描仓库；WHEN `goal` 缺失、不是字符串或去空白后为空，THEN 422 `goal must be a non-empty string`；WHEN `repo_path` 既不是 `None`、又不是非空字符串（例如 `123` 或 `""`），THEN 422 `repo_path must be a non-empty string`；WHEN `repo_path` 指向的路径不是已存在的目录，THEN 404 `repo_path_not_found`；WHEN 请求体带有多余的键，THEN 422 `unknown field: <键>`；WHEN 团队不存在，THEN 404 `team_not_found`；propose 不写入任何文件。
  - AC-4.1：`tests/test_team_assistant.py::test_scan_repo_signals_detects_markers`。构造数据：`repo_a = tmp_path / "repo_a"`，根目录放文件 `pyproject.toml`、`README.md`、`openapi.yaml`、`user.proto`，建目录 `tests`、`docs`、`migrations`，`desktop` 目录放 `package.json`、`vite.config.ts`，`server` 目录放 `package.json`，`node_modules/pkg` 目录放 `package.json`；`repo_b = tmp_path / "repo_b"` 只放 `README.md`；`repo_c = tmp_path / "repo_c"` 根目录只放 `vite.config.ts`，`src/app` 目录只放 `package.json`。断言：`scan_repo_signals(repo_a) == {"frontend": True, "backend": True, "tests": True, "data": True, "api": True, "docs": True}`；`scan_repo_signals(repo_b)` 与 `scan_repo_signals(repo_c)` 的六个值全是 `False`。
  - AC-4.2：`tests/test_team_assistant.py::test_select_roles_follows_written_rules`。构造数据：`none = {"frontend": False, "backend": False, "tests": False, "data": False, "api": False, "docs": False}`，`all_on` 为六个值全是 `True`。断言：`select_roles("给移动端做一个记账页面", none) == ["tech-lead", "frontend-engineer"]`；`select_roles("提升接口测试质量", none) == ["tech-lead", "backend-engineer", "test-engineer"]`；`select_roles("写接口定义文档", none) == ["tech-lead", "backend-engineer", "api-designer", "tech-writer"]`；`select_roles("搭建数据看板", none) == ["tech-lead", "data-analyst"]`；`select_roles("整理 PRD 与验收标准", none) == ["product-manager", "tech-lead", "test-engineer"]`；`select_roles("build capability", none) == ["tech-lead"]`；`select_roles("尽快上线", {"frontend": True, "tests": True, "backend": False, "data": False, "api": False, "docs": False}) == ["tech-lead", "frontend-engineer", "test-engineer"]`；`select_roles("", all_on) == ["tech-lead", "frontend-engineer", "backend-engineer", "api-designer", "test-engineer", "data-analyst", "tech-writer"]`（`product-manager` 只由关键词触发，见 D5）；`select_roles("产品", all_on) == ["product-manager", "tech-lead", "frontend-engineer", "backend-engineer", "api-designer", "test-engineer", "data-analyst", "tech-writer"]`。再断言：`result = propose_roles("写接口定义文档")` 的 `[r["role_key"] for r in result] == ["tech-lead", "backend-engineer", "api-designer", "tech-writer"]`；`result[1] == {"role_key": "backend-engineer", **ROLE_CATALOGUE["backend-engineer"]}`；执行 `result[1]["skills"].append("污染")` 后，`ROLE_CATALOGUE["backend-engineer"]["skills"]` 不含 `"污染"`，再次调用 `propose_roles("写接口定义文档")` 的结果与第一次相同；`propose_roles("写接口定义文档")` 调用两次的结果相等。
  - AC-4.3：`tests/test_team_assistant_api.py::test_propose_via_api_returns_roles_and_errors`。构造数据：按 AC-4.1 构造 `repo_a`；建团队 `{"name": "冷启动队", "actor": "alice"}`，记下 `team.yaml` 与 `members.yaml` 的字节。断言：`POST /api/teams/{team_id}/assistant/propose` body `{"repo_path": str(repo_a), "goal": "写接口定义文档"}` 返回 200，响应键集合为 `{"roles"}`，`[r["role_key"] for r in roles] == ["tech-lead", "frontend-engineer", "backend-engineer", "api-designer", "test-engineer", "data-analyst", "tech-writer"]`，`roles[0] == {"role_key": "tech-lead", **ROLE_CATALOGUE["tech-lead"]}`；body `{"goal": "提升接口测试质量"}` 返回的 `role_key` 列表为 `["tech-lead", "backend-engineer", "test-engineer"]`；body `{"goal": "尽快上线", "repo_path": None}` 返回 `["tech-lead"]`。错误：对 `/api/teams/missing/assistant/propose` body `{"goal": "x"}` 返回 404 `team_not_found`；body `{"repo_path": str(repo_a)}`、`{"goal": "   "}`、`{"goal": 1}` 均返回 422 且 `detail == "goal must be a non-empty string"`；body `{"goal": "x", "bogus": 1}` 返回 422 且 `detail == "unknown field: bogus"`；body `{"goal": "x", "repo_path": 123}` 与 `{"goal": "x", "repo_path": ""}` 均返回 422 且 `detail == "repo_path must be a non-empty string"`；body `{"goal": "x", "repo_path": str(tmp_path / "missing")}` 与 `{"goal": "x", "repo_path": str(repo_a / "README.md")}` 均返回 404 且 `detail == "repo_path_not_found"`。全部请求结束后，团队目录下没有新增文件，`team.yaml` 与 `members.yaml` 的字节与请求前相同。

### FR-5 apply 建队（成功路径）

- **FR-5**：WHEN 团队创建者对已存在的团队调用 `POST /api/teams/{team_id}/assistant/apply`（body `{roles: [...]}`，岗位条目可带 `avatar_id`）且所有检查通过，THEN 按岗位顺序为每个岗位创建一个 `member_kind="agent"` 的成员，返回 200 `{"members": [...]}`；岗位没带 `avatar_id` 时先新建一个数字专家（名称 `<团队名> · <岗位名>`、`created_by` 为 `team_apply:<team_id>`、配置内容按 nat-02 的固定映射取自成员工牌）再把成员绑定到它；岗位带了已存在的 `avatar_id` 时直接绑定，不改写该数字专家的配置；成员的工牌 `card` 为 `{"prompt": build_role_prompt(...), "tools": ..., "skills": ..., "brains": []}`，`card_version` 为 1，`mentor_user_id` 为操作者；apply 全程不改写 `team.yaml`。WHEN 请求体或岗位条目不符合 D3 的规则，THEN 422，`detail` 为对应消息；WHEN 岗位带的 `avatar_id` 不存在，THEN 404 `avatar_not_found`；WHEN 操作者不是团队创建者，THEN 403 `mentor_permission_denied`；WHEN 团队不存在，THEN 404 `team_not_found`；这些失败都发生在创建任何东西之前。
  - AC-5.1：`tests/test_team_assistant.py::test_apply_team_roles_creates_avatars_and_members`。构造数据：`registry = TeamRegistry(root=tmp_path / "teams")`，`avatars = AvatarRegistry(root=tmp_path / "avatars")`，`team = registry.create_team(name="交付队", norms="每次改动先说明影响范围", actor="alice")`，`existing = avatars.create_avatar("已有专家", role="架构", system_prompt="旧指令")`，记下 `existing` 的 `avatar.yaml` 字节与 `team.yaml` 字节；`roles = [{"role_key": "tech-lead", "role_name": "技术负责人", "skills": ["技术方案设计", "任务拆解"], "tools": ["file_read", "bash_exec"], "deliverables": ["技术方案"], "boundaries": ["不跳过测试"]}, {"role_key": "frontend-engineer", "role_name": "前端工程师", "skills": ["组件"], "tools": [], "deliverables": ["前端实现"], "boundaries": [], "avatar_id": existing.id}]`。断言：`members = apply_team_roles(registry, team.id, {"roles": roles}, actor="alice", avatar_registry=avatars)` 返回 2 个成员，`[m.role_key for m in members] == ["tech-lead", "frontend-engineer"]`；每个成员 `member_kind == "agent"`、`mentor_user_id == "alice"`、`card_version == 1`、`len(card_history) == 1`；`members[0].card == {"prompt": "你是「交付队」团队中的技术负责人（岗位标识 tech-lead）。\n技能：技术方案设计、任务拆解\n可用工具：file_read、bash_exec\n默认交付物：技术方案\n职责边界：不跳过测试\n团队规范：每次改动先说明影响范围\n协作规则：先确认目标、输入、约束与验收标准；只对本岗位职责范围内的结论负责；输出区分事实、假设、风险与待确认项。", "tools": ["file_read", "bash_exec"], "skills": ["技术方案设计", "任务拆解"], "brains": []}`；`members[1].avatar_id == existing.id`；`new_cfg = avatars.get_avatar(members[0].avatar_id)` 不为 `None`，且 `new_cfg.name == "交付队 · 技术负责人"`、`new_cfg.role == "技术负责人"`、`new_cfg.system_prompt == members[0].card["prompt"]`、`new_cfg.tools_enabled == {"file_read": True, "bash_exec": True}`、`new_cfg.skills_enabled is None`、`new_cfg.resident_skills == ["技术方案设计", "任务拆解"]`、`new_cfg.brains_enabled is None`、`new_cfg.created_by == f"team_apply:{team.id}"`、`new_cfg.description == "技术方案"`；`tmp_path / "avatars"` 下的目录名集合等于 `{existing.id, members[0].avatar_id}`；`existing` 的 `avatar.yaml` 字节与请求前相同；`team.yaml` 字节与请求前相同；`registry.list_members(team.id)` 的 `member_id` 列表与返回值的 `member_id` 列表相同。另外断言：`build_role_prompt(roles[1], "交付队", "")` 等于 `"你是「交付队」团队中的前端工程师（岗位标识 frontend-engineer）。\n技能：组件\n可用工具：（无）\n默认交付物：前端实现\n职责边界：（无）\n协作规则：先确认目标、输入、约束与验收标准；只对本岗位职责范围内的结论负责；输出区分事实、假设、风险与待确认项。"`（没有 `norms` 时不输出「团队规范」一行）。
  - AC-5.2：`tests/test_team_assistant_api.py::test_apply_via_api_creates_members`。构造数据：`assistant_client`；`POST /api/teams` body `{"name": "冷启动队", "norms": "先写测试", "actor": "alice"}`，记下响应的 `updated_at`；`POST /api/teams/{team_id}/assistant/apply` body `{"roles": [{"role_key": "tech-lead", "role_name": "技术负责人", "skills": [], "tools": ["bash_exec"], "deliverables": ["技术方案"], "boundaries": []}, {"role_key": "test-engineer", "role_name": "测试工程师", "skills": ["用例设计"], "tools": [], "deliverables": [], "boundaries": []}], "actor": "alice"}`。断言：返回 200，响应键集合为 `{"members"}`，`[m["role_key"] for m in members] == ["tech-lead", "test-engineer"]`；每个成员 `member_kind == "agent"`、`card_version == 1`、`mentor_user_id == "alice"`、`card["brains"] == []`；第一个成员 `card["tools"] == ["bash_exec"]` 且 `card["skills"] == []`，第二个成员 `card["tools"] == []` 且 `card["skills"] == ["用例设计"]`；`GET /api/teams/{team_id}/members` 返回 `{"members": <与 apply 响应相同的列表>}`；`agx_home / "avatars"` 下恰有 2 个目录，目录名等于两个成员的 `avatar_id`；`AvatarRegistry().get_avatar(<avatar_id>)` 的 `system_prompt == card["prompt"]`、`tools_enabled == {"bash_exec": True}`（第二个成员为 `{}`）、`created_by == f"team_apply:{team_id}"`；`GET /api/teams/{team_id}` 返回的 `team["assistant"] == {}` 且 `updated_at` 等于建队时的值。权限与存在性：以 `bob` 为操作者（query `?actor=bob`，请求体不带 `actor`）发送相同的 `roles` 返回 403 且 `detail == "mentor_permission_denied"`；`POST /api/teams/missing/assistant/apply` 返回 404 且 `detail == "team_not_found"`。非法请求体逐条返回 422 且 `detail` 等于：`{}`、`{"roles": []}`、`{"roles": "x"}` → `roles must be a non-empty list`；`{"roles": [1]}` → `roles[0] must be a mapping`；`{"roles": [{"role_key": "a", "role_name": "b", "bogus": 1}]}` → `roles[0] unknown field: bogus`；`{"roles": [{"role_name": "b"}]}` → `roles[0].role_key must be a non-empty string`；`{"roles": [{"role_key": "a", "role_name": "b", "skills": "x"}]}` → `roles[0].skills must be a list of strings`；两个条目都是 `role_key="a"` → `duplicate role_key: a`；`{"roles": [{"role_key": "a", "role_name": "b", "avatar_id": 1}]}` → `roles[0].avatar_id must be a string`；`{"roles": [{"role_key": "a", "role_name": "b"}], "bogus": 1}` → `unknown field: bogus`（以上每条都带 `"actor": "alice"`）。岗位带 `"avatar_id": "missing"` 或 `"avatar_id": "../escape"` 时返回 404 且 `detail == "avatar_not_found"`。全部错误请求结束后成员列表仍只有第一次成功创建的 2 个成员，`agx_home / "avatars"` 下仍只有 2 个目录。

### FR-6 apply 整体回滚

- **FR-6**：WHEN apply 在创建过程中任何一步抛出异常（例如创建第 2 个成员时磁盘写入失败），THEN 按 D6 的回滚规则删除本次已创建的全部成员与本次新建的全部数字专家，然后返回 500，`detail` 为 `team_apply_failed`；回滚不删除 apply 之前就存在的成员与数字专家，不改写 `team.yaml`；WHEN 某个回滚步骤自身失败，THEN 记录 `team_apply rollback_failed` 日志后继续执行其余回滚步骤，接口仍返回 500 `team_apply_failed`。
  - AC-6.1：`tests/test_team_assistant.py::test_apply_team_roles_preflight_errors_create_nothing`。构造数据：按 AC-5.1 建 `registry`、`avatars`、团队（`actor="alice"`）与 `existing`，记下 `members.yaml` 字节与 `tmp_path / "avatars"` 的目录名列表；`role = {"role_key": "tech-lead", "role_name": "技术负责人", "skills": [], "tools": [], "deliverables": [], "boundaries": []}`。断言：`apply_team_roles(registry, "missing", {"roles": [role]}, actor="alice", avatar_registry=avatars)` 抛 `TeamNotFoundError`；对本团队以 `actor="bob"` 调用抛 `TeamPermissionDeniedError`（`code == "mentor_permission_denied"`）；请求体 `{"bogus": 1}` 抛 `TeamValidationError` 且 `str(exc) == "unknown field: bogus"`；`{"roles": []}` 抛 `TeamValidationError` 且 `str(exc) == "roles must be a non-empty list"`；`{"roles": [dict(role, avatar_id="missing")]}` 与 `{"roles": [dict(role, avatar_id="../escape")]}` 都抛 `AvatarNotFoundError`（`code == "avatar_not_found"`）。这些调用之后 `members.yaml` 字节与调用前相同，`tmp_path / "avatars"` 的目录名列表仍只有 `existing.id`。
  - AC-6.2：`tests/test_team_assistant.py::test_apply_team_roles_rolls_back_on_midway_failure`。构造数据：按 AC-5.1 建 `registry`、`avatars`、团队与 `existing`，记下 `members.yaml`、`team.yaml`、`existing` 的 `avatar.yaml` 三者的字节；`roles = [dict(role_a, avatar_id=existing.id), role_b, role_c]`（三个岗位的 `role_key` 分别为 `tech-lead`、`backend-engineer`、`test-engineer`，`role_name` 分别为 `技术负责人`、`后端工程师`、`测试工程师`，四个数组字段都是 `[]`）；`original = TeamRegistry.create_member`，`calls = {"n": 0}`，`def flaky(self, *args, **kwargs): calls["n"] += 1; if calls["n"] == 2: raise OSError("disk full"); return original(self, *args, **kwargs)`；在 `with monkeypatch.context() as mp:` 内执行 `mp.setattr(TeamRegistry, "create_member", flaky)` 后调用 `apply_team_roles(registry, team.id, {"roles": roles}, actor="alice", avatar_registry=avatars)`。断言：调用抛 `TeamApplyError`，`exc_info.value.code == "team_apply_failed"`，`isinstance(exc_info.value.__cause__, OSError)`，`calls["n"] == 2`；退出 `with` 之后 `members.yaml`、`team.yaml`、`existing` 的 `avatar.yaml` 三者字节都与调用前相同；`registry.list_members(team.id) == []`；`sorted(p.name for p in (tmp_path / "avatars").iterdir()) == [existing.id]`。随后在失败注入已撤销的状态下用同样的请求体再次调用 `apply_team_roles`：返回 3 个成员，`registry.list_members(team.id)` 长度为 3，`len(list((tmp_path / "avatars").iterdir())) == 3`（`existing` 加本次新建的 2 个）。
  - AC-6.3：`tests/test_team_assistant.py::test_apply_team_roles_rollback_failure_is_logged`。构造数据：按 AC-6.2 建团队与 `avatars`（不绑定已有数字专家，两个岗位都不带 `avatar_id`）；在同一个 `with monkeypatch.context() as mp:` 内同时设置 `mp.setattr(TeamRegistry, "create_member", flaky)`（第 2 次调用抛 `OSError`）与 `mp.setattr(AvatarRegistry, "delete_avatar", lambda self, avatar_id: False)`，并用 `caplog.at_level(logging.ERROR, logger="agenticx.team.assistant")` 捕获日志。断言：调用抛 `TeamApplyError`（`code == "team_apply_failed"`）；`registry.list_members(team.id) == []`（成员的回滚步骤成功）；`len(list((tmp_path / "avatars").iterdir())) == 2`（两个本次新建的数字专家因注入的失败而保留）；`caplog.text` 包含 `"team_apply rollback_failed kind=avatar team_id=" + team.id`，且包含这两个数字专家的 id。
  - AC-6.4：`tests/test_team_assistant_api.py::test_apply_via_api_rolls_back_and_returns_500`。构造数据：`assistant_client`；建团队 `{"name": "回滚队", "actor": "alice"}`；3 个不带 `avatar_id` 的岗位（`tech-lead`、`backend-engineer`、`test-engineer`，四个数组字段都是 `[]`）；按 AC-6.2 的 `flaky` 在 `with monkeypatch.context() as mp:` 内 `mp.setattr(TeamRegistry, "create_member", flaky)`，然后 `POST /api/teams/{team_id}/assistant/apply` body `{"roles": [...], "actor": "alice"}`。断言：返回 500 且响应等于 `{"detail": "team_apply_failed"}`；`GET /api/teams/{team_id}/members` 返回 `{"members": []}`；`sorted(p.name for p in (agx_home / "avatars").iterdir()) == []`；退出 `with` 之后用同样的请求体再次 `POST` 返回 200，响应里有 3 个成员，`agx_home / "avatars"` 下有 3 个目录。

  - AC-6.5：`tests/test_team_assistant.py::test_apply_team_roles_removes_avatar_left_by_failed_create`。构造数据：建 `registry`、`avatars` 与团队（`actor="alice"`）；把 `AvatarRegistry.create_avatar` 替换成「先调用原方法、再抛 `OSError`」。断言：`apply_team_roles` 抛 `TeamApplyError`，`code == "team_apply_failed"`，团队没有成员，`avatars` 根目录为空。同文件的 `test_apply_team_roles_rejects_non_string_avatar_id`：岗位带 `avatar_id=None` 时抛 `TeamValidationError`，消息为 `roles[0].avatar_id must be a string`，且没有创建任何成员。

### FR-7 开关、鉴权与兼容

- **FR-7**：WHEN `AGX_TEAM_SPACE` 为 `0` 或 `false`（忽略大小写与首尾空白），THEN 四个新接口与原有 `/api/teams*` 一起返回 404，不创建 `teams` 目录；WHEN 设置了 `AGX_DESKTOP_TOKEN`，THEN 四个新接口在缺少或带错请求头 `X-AGX-Desktop-Token` 时返回 401；WHEN 本规划改动落地，THEN nat-01、nat-02 的既有测试保持通过，`AvatarConfig` 的字段不变，`agenticx/studio/server.py` 没有改动。
  - AC-7.1：`tests/test_team_assistant_api.py::test_assistant_routes_follow_team_space_switch_and_token`。构造数据：对 `value in ("0", "false", " FALSE ")`，每次 `monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_off"))`、`monkeypatch.setenv("AGX_TEAM_SPACE", value)`、`monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)` 后 `app = create_studio_app()`、`client = TestClient(app)`。断言：`GET /api/teams/abc/assistant`、`PUT /api/teams/abc/assistant`（body `{"model": "m"}`）、`POST /api/teams/abc/assistant/propose`（body `{"goal": "x"}`）、`POST /api/teams/abc/assistant/apply`（body `{"roles": []}`）都返回 404；`GET /api/groups` 返回 200；`(tmp_path / "agx_off" / "teams").exists() is False`。随后删除 `AGX_TEAM_SPACE`、设置 `AGX_DESKTOP_TOKEN=secret-token` 并新建 app 与 client。断言：四个接口不带请求头都返回 401；带 `X-AGX-Desktop-Token: wrong` 的 `GET /api/teams/abc/assistant` 返回 401；带 `X-AGX-Desktop-Token: secret-token` 的 `GET /api/teams/abc/assistant` 返回 404 且 `detail == "team_not_found"`（已通过鉴权并进入处理函数）。
  - AC-7.2：`tests/test_team_api.py::test_avatar_config_and_groups_routes_untouched` 与 `tests/test_team_avatar_sync.py` 的全部既有用例继续通过（两个文件都在「完成判定」命令里）；前者同时断言 `AvatarConfig.__dataclass_fields__` 不含 `mentor_user_id`、`card_history`、`co_mentors`。
  - AC-7.3：`tests/test_team_assistant.py` 与 `tests/test_team_assistant_api.py` 的全部用例只写 `tmp_path` 下的路径（注册表与数字专家用 `root=` 注入，接口测试用 `AGX_HOME=tmp_path / "agx_home"`）；「完成判定」命令运行期间 `tests/conftest.py` 的 `_guard_real_agenticx_home` 不报错。

### NFR

- **NFR-1 冷启动安全**：`agenticx/studio/server.py` 零改动；`agenticx/team/assistant.py` 的顶层导入只有标准库与 `agenticx.team.registry`、`agenticx.team.avatar_sync`；`agenticx.avatar.registry` 只在 `apply_team_roles` 内部延迟导入。
- **NFR-2 确定性**：propose 的输出不含时间戳、随机数、团队数据或文件内容；相同的 `goal` 与相同的仓库目录结构必然得到相同的岗位列表（AC-4.2）。
- **NFR-3 路径安全**：`repo_path` 只做两层目录项名称的列举，不读取文件内容，跳过 `SKIP_DIRS` 与符号链接；`avatar_id` 必须匹配 `^[A-Za-z0-9_-]+$` 才会传给 `AvatarRegistry`；`team_id` 的合法性由 `_require_team` 按原有方式处理，不合法时返回 404。
- **NFR-4 依赖零新增**：只使用标准库、`pyyaml`、`fastapi` 与测试用的 `fastapi.testclient`；不修改 `pyproject.toml`。
- **NFR-5 错误契约**：新增的 404 与 500 响应 `detail` 固定为 `repo_path_not_found`、`avatar_not_found`、`team_apply_failed`；422 的 `detail` 是 D2、D3 列出的消息文本，不夹带其它自由文本。

## 7. 测试命令

以下命令都在仓库根目录 `/Users/damonli/myWork/AgenticX` 执行，解释器用 `/opt/miniconda3/bin/python3`（Python 3.13.12，pytest 9.1.0）。运行前不需要额外准备：测试只写 `tmp_path`，由 `tests/conftest.py` 的 `_isolated_agenticx_home` 把 `HOME` 指向每用例的临时目录。

```bash
# 本规划新增的单元测试（注册表校验、只读上下文、propose 规则、apply 与回滚）
cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_team_assistant.py -q --no-cov
# 本规划新增的接口测试（四个 /assistant 路由、开关、令牌）
cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_team_assistant_api.py -q --no-cov
# nat-01、nat-02 的既有测试（本次改了 registry.py 与两个键列表常量，必须保持全绿）
cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_team_registry.py tests/test_team_api.py tests/test_team_avatar_sync.py -q --no-cov
```

`agenticx/studio/server.py` 没有改动，不需要单独做冷启动冒烟：每个接口测试用例都会执行 `create_studio_app()`，也就是会导入 `team_routes.py` 并注册全部团队路由，导入或注册出错会直接让这些用例失败。

### 7.1 完成判定

- 判定命令：`cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_team_assistant.py tests/test_team_assistant_api.py tests/test_team_registry.py tests/test_team_api.py tests/test_team_avatar_sync.py -q --no-cov`

## 8. 回滚方式

- **运行时回滚**：设置 `AGX_TEAM_SPACE=0`（或 `false`）后重启 Studio，`/api/teams*`（包括本规划新增的四个接口）全部返回 404，旧群聊与数字专家的行为不变。apply 已经建出的成员与数字专家不会被自动删除：成员用 `DELETE /api/teams/{team_id}/members/{member_id}` 删除（需先恢复开关），数字专家用现有的 `DELETE /api/avatars/{avatar_id}` 删除；apply 新建的数字专家可以通过 `created_by` 是否以 `team_apply:` 开头来辨认。
- **代码回滚**：回退本规划对应的那一个提交，删除 `agenticx/team/assistant.py`、`tests/test_team_assistant.py`、`tests/test_team_assistant_api.py`，还原 `agenticx/team/registry.py`、`agenticx/studio/team_routes.py`、`tests/test_team_registry.py`、`tests/test_team_api.py`。回退后不需要迁移数据：新版本写出的 `team.yaml` 多出的 `assistant` 键会被旧代码的 `Team.from_dict` 忽略（旧代码下一次写这个文件时会丢掉该键）；`members.yaml` 与 apply 新建的数字专家使用的都是 nat-01 与现有 avatar 的格式，旧代码可以继续读取。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
agenticx/team/assistant.py
agenticx/team/registry.py
agenticx/studio/team_routes.py
tests/test_team_assistant.py
tests/test_team_assistant_api.py
tests/test_team_registry.py
tests/test_team_api.py
```

- 不得碰的文件或函数：
  - `agenticx/avatar/registry.py`（`AvatarConfig`、`AvatarRegistry` 一律不改，只允许调用现有的 `create_avatar`、`get_avatar`、`delete_avatar`）。
  - `agenticx/team/avatar_sync.py`（只允许导入 `build_avatar_patch`，不改它的任何函数）；`agenticx/team/__init__.py`。
  - `agenticx/team/registry.py` 中除 5.1 列出的三处以外的内容，特别是 `TeamMember`、`normalize_card`、`TeamRegistry.create_team`、`update_team`、`create_member`、`update_member`、`rollback_card`、`delete_member` 与全部异常类。
  - `agenticx/studio/team_routes.py` 中除 5.3 列出的四处以外的内容，特别是 `team_space_enabled`、`_resolve_actor`、`register_team_routes` 的签名与原有 10 个处理函数。
  - `agenticx/studio/server.py`（全部不改，包括 `if team_space_enabled():` 注册块与顶部导入区）；`agenticx/runtime/*`、`agenticx/studio/session_manager.py`、`agenticx/studio/storage/*`。
  - `tests/test_team_registry.py`、`tests/test_team_api.py` 中除 5.4、5.5 写明的键列表常量与两条补充断言以外的内容；`tests/test_team_avatar_sync.py`、`tests/test_group_human_members.py`、`tests/test_work_item_api.py`、`tests/conftest.py` 等其余既有测试文件。
  - `desktop/*`（含 `group-templates.ts`、`group-template-creation.ts`）、`enterprise/*`、`packaging/*`、`pyproject.toml`。
  - 主规划文件 `.cursor/plans/2026-12-18-near-agent-team-master.plan.md` 及其它子规划文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

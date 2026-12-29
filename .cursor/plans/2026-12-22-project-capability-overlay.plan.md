# project-capability-overlay

Planned-with: Gemini Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: single

**起草时核对过的仓库状态：** `feat/near-team-workspace` `b24493536`，2026-12-22。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

纠正成员卡的作用域语义：项目成员卡发布默认只影响本项目（运行时按项目覆盖解析），只有显式勾选才回写基础分身；同一专家加入多个项目互不干扰。

## 2. 根因与证据

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 成员卡发布/回滚默认整表覆写基础分身：提示词整段替换、`skills_enabled` 被清空、工具按卡面列表重置 | `agenticx/team/avatar_sync.py` `build_avatar_patch` 与 `publish_member_card` / `rollback_member_card`（发布即同步，无选择参数） | 60–76 / 169–206 |
| 路由层发布入口不传任何同步选择，`avatar_sync` 结果直接回给前端 | `agenticx/studio/team_routes.py` `update_team_member` 与 `rollback_team_member_card` | 790–855 |
| 群成员运行时只读基础分身的提示词，根本不读成员卡；工具走全量工具表，项目卡面的工具/技能/大脑配置当前不生效 | `agenticx/runtime/group_router.py` `_run_one_target` 基础解析段与工具传入段 | 2180–2200 / 2356 附近（实施时以锚点为准） |
| 常驻技能正文已有可按名构建的公开接口，可直接喂项目卡面的技能名列表 | `agenticx/skills/resident.py` `build_resident_skills_block` | 100 附近 |

## 3. In scope / Out of scope

### In scope

- `agenticx/team/avatar_sync.py`：
  - `publish_member_card` 与 `rollback_member_card` 新增关键字参数 `sync_to_avatar: bool = False`。为假时只写成员卡（记录版本与历史照旧），不调用 `sync_member_card_to_avatar`，返回同步结果 `{\"avatar_id\": <id>, \"card_version\": <n>, \"status\": \"project_only\"}`；为真时保持现有同步语义（含环境开关 `AGX_TEAM_AVATAR_SYNC` 与失败补偿）。
  - 无 `card` 字段的普通成员更新路径保持不变（返回 `None` 同步结果）。
- `agenticx/studio/team_routes.py`：
  - `update_team_member`：从 payload 弹出 `sync_to_avatar`（布尔，非布尔按假处理）传入 `publish_member_card`，确保该键不进入 `registry.update_member` 的 patch。
  - `rollback_team_member_card`：允许键追加 `sync_to_avatar`，同样弹出并传入 `rollback_member_card`。
- `agenticx/runtime/group_router.py`：
  - 新增模块级纯函数 `apply_member_card_overlay(*, base_prompt, tools, card) -> tuple[str, list]`：`card` 为空或非 dict 时原样返回；`card.prompt` 非空时替换提示词；`card.tools` 非空时按名字过滤工具列表（工具条目为 dict 时取 `function.name`），过滤后为空则回落原列表。
  - `_run_one_target` 在解析基础配置后（组长 `__meta__` 跳过）：按 `group_id` 查所属团队与成员卡（群记录取 `team_id` → 团队成员列表按 `avatar_id` 匹配；注册表惰性构造并缓存、任何失败回落基础配置不中断回合），把卡面提示词/工具列表经纯函数生效；卡面 `skills` 非空时在系统提示词组装完成后用 `build_resident_skills_block(names)` 的现成接口把常驻技能正文追加进去（异常吞掉回落无追加）。把生效的 `card_version` 与 `team_id` 记到本地会话的私有属性上供可观测（属性名自拟但在代码中一致）。
- `desktop/src/components/teams/api.ts`：`updateMember` 增加可选参数 `syncToAvatar?: boolean` 并写入请求体 `sync_to_avatar`；`rollbackMemberCard` 增加同名可选参数。
- `desktop/src/components/teams/MemberCardPanel.tsx`：发布区新增默认未勾选的复选框「同时更新基础分身（对所有项目和单聊生效）」（文案走带 `defaultValue` 的 t，不改 locale 文件），勾选状态同时作用于发布与回滚确认；未勾选时提示语说明「仅在当前项目生效」。
- 测试：
  - `tests/test_team_avatar_sync.py`（若存在；不存在则并入 `tests/test_member_card_overlay.py`）：发布默认不改基础分身、`sync_to_avatar=True` 才同步、回滚同理。
  - `tests/test_member_card_overlay.py`（新建）：`apply_member_card_overlay` 纯函数（提示词替换/保留、工具过滤/回落、空卡原样）与同步开关路由级断言中未覆盖的纯函数部分。

### Out of scope

- 不做基础版不可变快照与项目升级三方 diff（P2，触发条件为同一专家加入第二个项目）。
- 不做技能文件层面的暂存与提升（技能文件仍是全局库，项目层只管启用口径）。
- 不改 1:1 单聊按项目解析配置（单聊会话目前无项目绑定，群聊路径先行；单聊保持读基础分身）。
- 不改 `brains` 字段的运行时消费（群成员运行时当前不消费该字段，保持现状）。

## 4. 契约引用

实现用户 2026-12-22 决策：成员配置「仅限于这个项目」，只有显式动作才回落到基础分身。

- 发布/回滚请求体新增可选布尔 `sync_to_avatar`，默认 `false`；响应 `avatar_sync.status` 新增取值 `project_only`，其余取值（`applied`/`disabled`/`skipped`/`avatar_not_found`）不变。
- 运行时生效顺序冻结：基础分身配置为底，项目成员卡（同群所属团队、按 `avatar_id` 匹配）覆盖提示词、过滤工具、追加常驻技能；解析失败一律回落基础配置。

## 5. 改动清单

- `agenticx/team/avatar_sync.py`：`publish_member_card` / `rollback_member_card` 的同步开关与 `project_only` 结果。
- `agenticx/studio/team_routes.py`：两个入口的 `sync_to_avatar` 弹出与透传。
- `agenticx/runtime/group_router.py`：`apply_member_card_overlay` 纯函数与 `_run_one_target` 的项目解析接入。
- `desktop/src/components/teams/api.ts`、`MemberCardPanel.tsx`：勾选框与请求参数。
- 测试：`tests/test_member_card_overlay.py`（新建）与既有 avatar_sync 测试口径更新、`member-card-panel.test.tsx` 勾选行为断言。

## 6. FR / NFR / AC

- **FR-1**：WHEN 用户在项目内发布成员卡且未勾选同步基础分身，THEN 基础分身配置保持不变，该成员在其他项目与单聊中的表现不变。
  - AC-1.1：后端测试断言默认发布后基础分身提示词/技能开关未被改动，响应 `avatar_sync.status == "project_only"`；勾选同步后基础分身被更新。
- **FR-2**：WHEN 专家在所属项目群聊中被执行，THEN 本回合提示词、工具表与常驻技能按成员卡生效；无项目卡或解析失败时与现状一致。
  - AC-2.1：`tests/test_member_card_overlay.py` 纯函数断言提示词替换、工具过滤与回落、空卡原样。
- **FR-3**：WHEN 回滚成员卡，THEN 默认同样只回滚项目层；勾选同步后才同步回滚基础分身。
  - AC-3.1：后端测试断言默认回滚不改基础分身、显式同步回滚恢复基础分身对应字段。
- **NFR-1**：导师权限（现有 `canEditCard` 口径）与卡版本历史行为不变；环境开关关闭同步时显式勾选仍不写基础分身（`status == "disabled"`）。

## 7. 测试命令

```bash
python -m pytest -o addopts='' tests/test_member_card_overlay.py tests/test_team_api.py tests/test_team_project_groups.py -q
(cd desktop && npx vitest run src/components/teams/member-card-panel.test.tsx)
```

### 7.1 完成判定

- 判定命令：`python -m pytest -o addopts='' tests/test_member_card_overlay.py tests/test_team_api.py tests/test_team_project_groups.py -q && (cd desktop && npx vitest run src/components/teams/member-card-panel.test.tsx)`

## 8. 回滚方式

按提交范围回退；`sync_to_avatar` 为可选字段，旧前端不传该字段时回退到「默认仅项目」的新语义（回滚后恢复旧的全量同步，属行为回退但不影响数据）。

## 9. 越界边界（no-scope-creep）

```text
agenticx/team/avatar_sync.py
agenticx/studio/team_routes.py
agenticx/runtime/group_router.py
tests/test_member_card_overlay.py
tests/test_team_avatar_sync.py
desktop/src/components/teams/api.ts
desktop/src/components/teams/MemberCardPanel.tsx
desktop/src/components/teams/member-card-panel.test.tsx
```

- 不得碰的文件或函数：成员卡存储结构（`TeamRegistry.update_member` 字段集）、前端 locale 文件、基础分身设置面板（单聊全局配置仍由原入口负责）。
- 清单以外的改动一律先问用户。

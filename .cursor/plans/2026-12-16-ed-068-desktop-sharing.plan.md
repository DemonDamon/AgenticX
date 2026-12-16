# ED-068 桌面端会话历史、收藏与分享可用性

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，实施树 `03-desktop` 分支 `feat/ed-desktop`，两边提交都是 `4a4d2f9bde7d816a0c2fd6685052a4b25352b1f4`，2026-12-16。起草前在 03-desktop 执行 `git merge --ff-only integration/enterprise-delivery` 快进成功（`e15a25f6e..4a4d2f9bd`），工作区干净。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

用一条不连网的合成测试把桌面端已有的三件事钉死：会话历史列表可按分身过滤、正文搜索命中后可打开原会话、消息收藏保存去重后可查；桌面的复制/图片/PDF/内部转发只记为本地行为。跨用户分享保持 `blocked`，不新增桌面分享后端，清单原文「会话历史、收藏、分享在桌面端可用」不因离线钉死划掉。

## 2. 根因与证据

对应主规划 G-03（换端查看待实证）。主规划第 8 节把 WT03 的 068 放在 W2 队列。本条是该队列里的 ED-068，只钉桌面本地面，跨端可见性留给 ED-021 联验。

复核文件 `../wave0/03-review.md` 已通读且优先于 `../wave0/03.md`：第 11 行写明「ED-068：关联 021，由另一授权用户验证会话与产出可见，内部转发不足以证明分享，也不要求公开链接」。本条按这句执行：不做公开链接，不把内部转发冒充分享，跨用户可见性由另一授权用户经 ED-021 门户冻结分享验证，不由桌面离线测试代替。

`../wave0/03.md` 第 18 行把 ED-068 记为 B需补：`SessionHistoryPanel`、`favoriteMessage`、`POST /api/messages/forward` 已有，缺对外分享链接/分享页证据；验收句是历史面板搜索正文跳转高亮、收藏后可查、转发到另一会话可打开原卡片。起草时逐项复核的结论是：前三件在桌面端确实存在且可离线钉死；对外分享在桌面端不存在，门户侧 ED-021 已落地但桌面没有合格的发起路径（见下表缝口行）。

```mermaid
flowchart LR
  ui["桌面 Near 界面"] --> studio["本地 Studio 路由"]
  studio --> hist["会话列表 / 搜索 / 消息"]
  studio --> fav["收藏 favorites.json"]
  studio --> fwd["内部转发到本地会话"]
  ui --> localshare["复制 / 图片 / PDF 本文件"]
  portal["门户 ED-021 冻结分享"] -. "Cookie 鉴权 + 门户库会话" .- blocked["桌面发起缝口 blocked"]
  blocked -.-> ui
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 侧栏历史列表由 `window.agenticxDesktop.listSessions()` 拉取，`avatarFilter` 状态本地持久化；过滤走 `matchesSidebarAvatarFilter(row, avatarFilter)`，点行走 `openSession` 调 `loadSessionMessages(row.session_id)` 后 `setPaneSessionId` 在原窗格打开续聊 | `desktop/src/components/sidebar/SidebarSessionHistory.tsx` 组件 `SidebarSessionHistory`、`loadSessions`、`openSession` | 125、159、210 至 212、408 至 417、723、813 |
| 过滤键是 `"all"` 或 `"__meta__"`（空 `avatar_id` 即 Meta）或具体 `avatar_id` 或 `group:<id>`，与侧栏过滤菜单同源 | `desktop/src/utils/sidebar-session-history.ts` 函数 `matchesSidebarAvatarFilter` | 460 至 469 |
| `SessionHistoryPanel` 不是会话列表，是当前会话内的用户提问导航：搜索框过滤提问、点条目 `setPaneHistoryJumpMessageId` 跳转高亮，数据来自 `loadSessionMessages` 全会话快照兜底 live 消息。它证明的是会话内跳转，不是跨会话列表 | `desktop/src/components/SessionHistoryPanel.tsx` 组件 `SessionHistoryPanel`、函数 `jumpToQuery` | 62、114、133 至 140、165 至 175 |
| 跨会话正文搜索走全局搜索的「对话」类：`searchSessions({q})` 取 FTS 命中、`listSessions()` 补标题与分身，命中项按会话与身份选窗格打开 | `desktop/src/hooks/useGlobalSearch.ts` 函数 `fetchConversationHits`、`findPaneForGlobalSearchHit` | 42 至 50、141 至 185 |
| 本地后端同名面齐全：`GET /api/sessions?avatar_id=` 按分身过滤列表；`GET /api/sessions/search?q=&avatar_id=` 正文搜索（先在过滤后的列表集合内做 FTS 再 LIKE 兜底）；`GET /api/session/messages?session_id=` 打开原会话消息。无可列历史的空壳会话会被列表隐藏，所以合成会话必须先写入消息再持久化 | `agenticx/studio/server.py` 处理函数 `list_sessions`、`search_sessions_by_messages`、`get_session_messages`；`agenticx/studio/session_manager.py` 方法 `list_sessions`、`search_sessions_by_message_text` | server.py 7506 至 7535、3133 至 3166；session_manager.py 1651 至 1664、1782 至 1837 |
| 收藏在桌面是消息级不是会话级：气泡与选中条上的收藏动作调 `favoriteMessage`，POST 到 `/api/memory/save` 带 `session_id/message_id/content/role` | `desktop/src/components/ChatPane.tsx` 回调 `favoriteMessage`；`desktop/src/utils/favorite-selection.ts` 函数 `favoriteStorageMessageId` | ChatPane.tsx 6950 至 6978；favorite-selection.ts 27 |
| 保存端 upsert 到工作区根 `favorites.json`：同 `(message_id, content)` 或同正文重复不写入，成功时追加 `[用户收藏]` 长期记忆并回 `already_saved`；列表、删行、改标签是同组三条路由；设置页「收藏」Tab 是列表的桌面读面 | `agenticx/studio/server.py` 处理函数 `save_message_memory`、`get_memory_favorites`、`delete_memory_favorite`、`patch_memory_favorite_tags`；`agenticx/workspace/loader.py` 函数 `load_favorites`、`upsert_favorite`；`desktop/src/components/SettingsPanel.tsx` 收藏 Tab | server.py 8827 至 8880、8948 至 8951；loader.py 206 至 250；SettingsPanel.tsx 4416、9385 |
| 会话级「置顶」与消息收藏是两回事：侧栏右键 `toggle_pin` 调 `pinSession` 只改排序优先级，不写 `favorites.json`。清单里的「收藏」按 wave0 锚点就是消息收藏，本条不新造会话星标 | `desktop/src/components/sidebar/SidebarSessionHistory.tsx` 的 `toggle_pin` 分支；`agenticx/studio/server.py` 的 `POST /api/sessions/{session_id}/pin` | SidebarSessionHistory.tsx 968；server.py 8016 |
| ED-117 的会话收藏只落在后台：admin-console 给托管会话写 `metadata.adminFavorite` 并可按 `favorite=1/0` 过滤，与桌面 `favorites.json` 不是同一个存处。本条不把后台收藏算桌面证据，也不改它 | `enterprise/packages/iam-core/src/repos/ma-sessions-admin-write.ts` 函数 `setMaSessionFavorite`；`enterprise/apps/admin-console/src/app/api/admin/ma-sessions/shared.ts` 函数 `metadataFavorite` | ma-sessions-admin-write.ts 30、50；shared.ts 106、133 至 140 |
| 桌面「分享」入口真实存在但只产本地文件/剪贴板：多选条的分享菜单三项是复制文本、生成图片、导出 PDF，分别走 `shareSelectedAsText`、`ShareImagePreviewModal`（复制图片或存 PNG 文件）、`exportSelectedMessagesToPdf`（存 PDF 文件）。三者都不选受授人、不建授权记录 | `desktop/src/components/ChatPane.tsx` 的分享菜单与回调 `shareSelectedAsText`、`exportSelectedMessagesToPdf`；`desktop/src/components/ShareImagePreviewModal.tsx` 组件 `ShareImagePreviewModal` | ChatPane.tsx 15910 至 15974、7159 至 7223；ShareImagePreviewModal.tsx 100 |
| 内部转发只把卡片追加到另一个本地会话：请求带源/目标本地会话与消息列表，响应恒为 `{ok, forwarded, appended_messages}`，没有分享或授权字段；目标会话多一条 `forwarded_history` 卡片，源会话不变 | `agenticx/studio/server.py` 处理函数 `forward_messages`；`tests/test_ed068_desktop_sharing_boundary.py` 函数 `_run_local_forward` | server.py 9104 至 9155；既有测试 200 至 270 |
| 门户 ED-021 冻结分享已落地且只认门户会话：创建路由先 `getSessionFromCookies()` 取 Cookie 会话，普通来源读门户库 `getChatSessionMessages`，托管来源读托管会话事件且要求创建者本人，受授人须同租户存在，响应只有摘要字段 | `enterprise/apps/web-portal/src/app/api/chat/sessions/[sessionId]/shares/route.ts` 函数 `POST`、`loadSharingService`；`enterprise/apps/web-portal/src/lib/session.ts` 函数 `getSessionFromCookies`；`enterprise/apps/web-portal/src/components/MachiChatView.tsx` 函数 `submitShareGrant` | route.ts 22 至 90、110 至 156；session.ts 165 至 168；MachiChatView.tsx 395 至 415 |
| 桌面发起分享的缝口是实缺不是没试：桌面确有门户根地址与企业令牌，但令牌只够托管面 `/ma/v1`（`resolveMaEndpoint` 要求 `agx-pat-` 前缀），门户分享路由只读 Cookie 不读该令牌；桌面本地会话标识也不在门户库会话命名空间里。补齐需要门户侧接受非 Cookie 鉴权、会话命名空间桥接与受授人选择界面，超出一个瘦调用，属于新产品设计。本条按要求记 blocked 缝口，不发明桌面分享后端 | `desktop/electron/ma-session-client.ts` 函数 `resolveMaEndpoint`；`desktop/electron/main.ts` 的 `enterprise.base_url` 读取；既有测试的缺口码 `blocked:desktop-initiator-not-approved`、`blocked:desktop-portal-handoff-not-approved` | ma-session-client.ts 27 至 51；main.ts 2403；既有测试 78 至 83 |
| 门户侧自身也未全绿：保留期已有参数化 90 天默认，但审计保留、删除语义、再分享形态、下载粒度仍在待决枚举；产物钉子在版本与 SHA 字段落库前返回空；生产库迁移待发版窗口。所以「另一授权用户可见」的实测属于 ED-021/ED-082 的目标环境联验，不在本条 | `enterprise/apps/web-portal/src/lib/chat-history/sharing.ts` 头注、`SHARE_PENDING_DECISIONS`、`DEFAULT_SHARE_RETENTION_DAYS`；创建路由的 `resolveArtifactPin` | sharing.ts 1 至 19、82 至 110；route.ts 62 至 69 |
| 既有桌面边界测试在当前 HEAD 已过期一处：它断言门户分享基线不存在并要求四个缺口码；起草时实跑（见证明段）第二条用例在该断言处失败，第一条内部转发用例通过。ED-021 合入后基线已存在，缺口应只剩桌面发起两码 | `tests/test_ed068_desktop_sharing_boundary.py` 常量 `PLAN_GAP_CODES`、函数 `_build_verdict`、用例 `test_sharing_verdict_never_claims_local_surfaces` | 78 至 83、159 至 197、329 至 361 |
| 起草时在 03-desktop 以隔离 HOME 的一次性进程实探本地后端（脚本只活在进程，临时 HOME 在系统临时目录，未改仓库文件）：建两会话（分身 `av-a`/`av-b`，正文分别是 `ED068-HIST-AAA alpha`、`ED068-HIST-BBB beta`）并持久化。`GET /api/sessions?avatar_id=av-a` 只回 A；无过滤回 A、B 两行。`GET /api/sessions/search?q=ED068-HIST-AAA&avatar_id=av-a` 命中 A 且片段含查询串；同查询带 `avatar_id=av-b` 回空命中。`GET /api/session/messages?session_id=A` 回 `ok=true` 且正文依次为提问与回复。收藏同一条两次：第一次 `{ok: true, saved_count: 1, already_saved: false}`，第二次 `already_saved: true` 且 `saved_count` 不变；`GET /api/memory/favorites` 只回一行。Studio 路由表里 `/share` 类路由命中为空 | 同上现有路由，进程内 `TestClient` 观测 | 见左列路由 |

结论：历史、消息收藏、本地分享三件事在桌面端已经发生，可以离线钉死；跨用户分享从桌面发起缺合格路径，门户冻结分享是另一侧的存处与鉴权。本条只新增离线测试并修既有测试的过期断言，生产代码保持不动。清单项仍要 ED-021 的另一授权用户实测留下痕，这条测试不能代替它。

## 3. In scope / Out of scope

### In scope

- 在 03-desktop 仓库根新增 `tests/ed068_desktop_history_favorite_share.check.py`：用隔离 HOME 的真实 Studio `TestClient` 钉历史列表过滤与打开、搜索过滤、收藏保存去重与列表，并以源码静态断言钉桌面分享面只有本地三件套且桌面源码无门户分享调用（见 5.1）。
- 修改 `tests/test_ed068_desktop_sharing_boundary.py` 的过期基线断言：门户基线改为已存在，缺口码只剩桌面发起两码；内部转发本地行为断言不变（见 5.2）。
- 交付记录把离线钉死和清单项分开写：离线命令通过只更新 `offline_pin`；`desktop_cross_user_share` 保持 `blocked`，`sheet` 保持 `yellow`（见第 4 节）。

### Out of scope

- 任何生产代码改动：不改桌面界面（`ChatPane.tsx`、`SessionHistoryPanel.tsx`、`SidebarSessionHistory.tsx`、`SettingsPanel.tsx`）、不改 Studio 路由、不改收藏存处、不改 `pyproject.toml`。
- 桌面直连门户分享的新路径：门户路由接受桌面令牌、本地会话进门户命名空间、桌面受授人选择界面，全部不在本条；缝口记为 `blocked:desktop-initiator-not-approved` 与 `blocked:desktop-portal-handoff-not-approved`。
- 公开分享链接/分享页。复核第 11 行已明示不要求公开链接。
- 会话级星标收藏、把侧栏置顶改名收藏、把 ED-117 后台 `adminFavorite` 同步到桌面。
- 门户侧 ED-021 的受授人只读视图、撤销、预览/下载门禁、产物钉子与保留期（ED-021/ED-082 的面），以及另一授权用户的目标环境实测。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 启动 Electron、真实模型、网络。不写 C-01 的 `result.json` 文件本身，不激活本计划，不提交。

开放决策（不在本条定）：桌面端「收藏」若指会话级星标则仍缺，需产品先定语义再立项；桌面发起跨用户分享若要做，需先由门户侧裁定非 Cookie 鉴权与会话命名空间，属新设计。

## 4. 契约引用

本条只实现 C-01 的记账口径。C-02、C-03 不在本条：没有跨端任务实测，也没有目标环境样本。另一授权用户可见性仍缺，所以不产出 `task.json` 或 `environment.json`。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-068`。`plan` 为 `2026-12-16-ed-068-desktop-sharing`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「会话历史、收藏、分享在桌面端可用」整体，不是离线命令本身。本条这项保持 `blocked`。完成判定退出码为 0、输出为 13 通过且无跳过、第 9 节以外没有生产改动时，仍不得把 `status` 写成 `passed`。解释器缺依赖或收集失败同样是 `blocked`。断言不符是 `failed`。
- `reason` 固定三段，分号连接，顺序不变：`offline_pin=passed` 或 `offline_pin=failed` 或 `offline_pin=blocked`；`desktop_cross_user_share=blocked`；`sheet=yellow`。后两段在本条永远是这两个值。退出码 0 只允许把第一段写成 `offline_pin=passed`。谁把 `status` 写成 `passed`，或把 `sheet` 写成已划掉，这条记录就不合格。

清单项不能由离线测试划掉，原因有四条：

1. 复核第 11 行要的是另一授权用户验证会话与产出可见。门户冻结分享的实测面在 ED-021，本条桌面本地钉死没有第二个用户。
2. 主规划第 3.2 节禁止以替身冒充实测。
3. `03-review.md` 第 1 行写明 03.md 里的线索尚未实际验收。新的合成测试仍是线索。
4. 桌面发起跨用户分享的缝口本条明确保持 blocked：门户 Cookie 鉴权与门户库会话命名空间都不由桌面瘦调用穿过。

本条沿用的既有字符串，不新造同义名：

- 历史正文哨兵：`ED068-HIST-AAA alpha`、`ED068-HIST-BBB beta`，查询串取其首词
- 收藏正文哨兵：`ED068-FAV-CONTENT`，消息标识：`m1`
- 合成分身标识：`av-a`、`av-b`
- 本地行为面名（既有测试常量）：`internal_forward`、`favorite`、`history_search`、`static_export`
- 分享分项名（既有测试常量）：`grantee_readonly_view`、`preview_download_gating`、`revoke_blocks_reads`、`conversation_only_label`
- 缺口码：`blocked:desktop-initiator-not-approved`、`blocked:desktop-portal-handoff-not-approved`；门户基线缺失时才追加的旧码 `blocked:audit-retention-pending`、`blocked:artifact-pin-missing` 在当前 HEAD 不应出现，见 5.2
- 转发响应原文：`{"ok": true, "forwarded": 2, "appended_messages": 1}`
- 政策契约（既有测试常量）：`visibility=invited-only`、`default_retention_days=90`、`retention_parameterized=true`、`tenant_wide_default=false`

## 5. 改动清单

### 5.1 新增离线合成测试（预期零生产改动）

- 位置：只在 03-desktop 仓库根新建 `tests/ed068_desktop_history_favorite_share.check.py`。文件名不是 `test_*.py`，默认套件不会收它。07-integration 不新增这个测试文件。文件头模块说明写明钉死的四件事，并写 `Author: Damon Li`。导入全部放在文件顶部。
- 改之前：既有 `tests/test_ed068_desktop_sharing_boundary.py` 只钉内部转发的本地行为与 verdict 记账；历史列表过滤、搜索过滤、打开原消息、收藏保存去重没有放在同一条 ED-068 用例里；收藏的存处单测在 `tests/test_workspace_favorites_loader.py` 与 `tests/test_favorite_to_memory.py`，不走真实路由。
- 改之后：写入下面这个文件。期望值全部是独立字面量。服务启动模式与既有测试相同：先把 `HOME`/`AGX_HOME` 钉到临时目录再导入服务端模块，每条用例用 `monkeypatch` 换隔离 HOME，令牌用合成值，不连网、不启 Electron、不调模型。

断言不符时停工并回报。禁止为了让断言变绿去改 `agenticx/studio/server.py`、`agenticx/studio/session_manager.py`、`agenticx/workspace/loader.py` 或任何桌面源码。禁止把文件改名为 `test_*.py`，禁止改 `pyproject.toml` 的 `python_files`。

```python
#!/usr/bin/env python3
"""ED-068 desktop: history, message favorite, and local-only sharing boundary.

Plan: 2026-12-16-ed-068-desktop-sharing §5.1/§6.

Pins only local desktop behavior: session list filtered by avatar, body
search filtered by avatar, opening a stored session, and message-favorite
save/dedupe/list through the real Studio routes. Desktop share surfaces
(copy text, share image, PDF export, internal forward) are local-file /
local-session behavior; no portal sharing route is called from desktop
sources and no Studio sharing route exists. Cross-user sharing stays
blocked at the desktop initiator seam (ED-021 owns the portal side).

Author: Damon Li
"""

from __future__ import annotations

import os
import tempfile
import uuid
from pathlib import Path
from typing import Any

_BOOT_HOME = tempfile.mkdtemp(prefix="ed068-home-")
_BOOT_AGX = tempfile.mkdtemp(prefix="ed068-agx-")
os.environ.setdefault("HOME", _BOOT_HOME)
os.environ.setdefault("AGX_HOME", _BOOT_AGX)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[1]
SYNTHETIC_SESSION_VALUE = "ed068-synthetic-token"
HIST_A = "ED068-HIST-AAA alpha"
HIST_B = "ED068-HIST-BBB beta"
FAV_CONTENT = "ED068-FAV-CONTENT"
_SHARE_ROUTE_SYNTHETIC_SESSION_VALUES = ("/share", "sharing", "/grant", "/invite", "grantee")


def _world(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[TestClient, Any, str, str]:
    """Real Studio app over synthetic local sessions in an isolated HOME."""
    home = tmp_path / "home"
    agx = tmp_path / "agx-home"
    home.mkdir(exist_ok=True)
    agx.mkdir(exist_ok=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("AGX_HOME", str(agx))
    monkeypatch.setenv("AGENTICX_HOME", str(agx))
    monkeypatch.setenv("AGENTICX_WORKSPACE_DIR", str(agx / "workspace"))
    monkeypatch.setenv("AGX_DESKTOP_TOKEN", SYNTHETIC_SESSION_VALUE)

    from agenticx.studio.server import create_studio_app

    app = create_studio_app()
    manager = app.state.session_manager
    client = TestClient(app)

    def make(avatar_id: str, body: str) -> str:
        sid = str(uuid.uuid4())
        managed = manager.create(session_id=sid)
        managed.avatar_id = avatar_id
        managed.studio_session.chat_history.append(
            {"role": "user", "content": body, "timestamp": 1}
        )
        managed.studio_session.chat_history.append(
            {"role": "assistant", "content": "reply " + body, "timestamp": 2}
        )
        assert manager.persist(sid) is True
        return sid

    sess_a = make("av-a", HIST_A)
    sess_b = make("av-b", HIST_B)
    return client, app, sess_a, sess_b


def _headers() -> dict[str, str]:
    return {"x-agx-desktop-token": SYNTHETIC_SESSION_VALUE}


def _read(rel: str) -> str:
    return (REPO_ROOT / rel).read_text(encoding="utf-8", errors="ignore")


def test_history_list_filters_by_avatar_and_opens_messages(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _app, sess_a, sess_b = _world(tmp_path, monkeypatch)

    all_resp = client.get("/api/sessions", headers=_headers())
    assert all_resp.status_code == 200
    all_rows = all_resp.json()["sessions"]
    assert {row["session_id"] for row in all_rows} == {sess_a, sess_b}

    filtered_resp = client.get(
        "/api/sessions", headers=_headers(), params={"avatar_id": "av-a"}
    )
    assert filtered_resp.status_code == 200
    filtered = filtered_resp.json()["sessions"]
    assert [row["session_id"] for row in filtered] == [sess_a]
    assert filtered[0]["avatar_id"] == "av-a"

    opened = client.get(
        "/api/session/messages",
        headers=_headers(),
        params={"session_id": sess_a},
    )
    assert opened.status_code == 200
    body = opened.json()
    assert body["ok"] is True
    assert [m["content"] for m in body["messages"]] == [HIST_A, "reply " + HIST_A]


def test_history_search_respects_avatar_filter(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _app, sess_a, _sess_b = _world(tmp_path, monkeypatch)
    query = HIST_A.split()[0]

    hit_resp = client.get(
        "/api/sessions/search",
        headers=_headers(),
        params={"q": query, "avatar_id": "av-a"},
    )
    assert hit_resp.status_code == 200
    hits = hit_resp.json()["hits"]
    assert [h["session_id"] for h in hits] == [sess_a]
    assert query in hits[0]["snippet"]

    miss_resp = client.get(
        "/api/sessions/search",
        headers=_headers(),
        params={"q": query, "avatar_id": "av-b"},
    )
    assert miss_resp.status_code == 200
    assert miss_resp.json()["hits"] == []


def test_favorite_save_dedupe_and_list(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _app, sess_a, _sess_b = _world(tmp_path, monkeypatch)
    payload = {
        "session_id": sess_a,
        "message_id": "m1",
        "content": FAV_CONTENT,
        "role": "assistant",
    }

    first = client.post("/api/memory/save", headers=_headers(), json=payload)
    assert first.status_code == 200
    assert first.json()["ok"] is True
    assert first.json()["already_saved"] is False
    assert first.json()["saved_count"] == 1

    second = client.post("/api/memory/save", headers=_headers(), json=payload)
    assert second.status_code == 200
    assert second.json()["already_saved"] is True
    assert second.json()["saved_count"] == 1

    listed = client.get("/api/memory/favorites", headers=_headers())
    assert listed.status_code == 200
    items = listed.json()["items"]
    assert [(i["message_id"], i["content"], i["session_id"]) for i in items] == [
        ("m1", FAV_CONTENT, sess_a)
    ]


def test_desktop_share_surfaces_are_local_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _client, app, _sess_a, _sess_b = _world(tmp_path, monkeypatch)

    paths = [
        route.path
        for route in getattr(app, "routes", []) or []
        if isinstance(getattr(route, "path", None), str)
    ]
    assert "/api/messages/forward" in paths
    lowered = [p.lower() for p in paths]
    assert [
        p for p in lowered
        if any(token in p for token in _SHARE_ROUTE_SYNTHETIC_SESSION_VALUES)
    ] == []

    chat_pane = _read("desktop/src/components/ChatPane.tsx")
    for anchor in (
        "/api/memory/save",
        "favoriteMessage",
        "shareSelectedAsText",
        "exportMessagesPdf",
        "ShareImagePreviewModal",
    ):
        assert anchor in chat_pane

    assert "setPaneHistoryJumpMessageId" in _read(
        "desktop/src/components/SessionHistoryPanel.tsx"
    )
    assert "matchesSidebarAvatarFilter(row, avatarFilter)" in _read(
        "desktop/src/components/sidebar/SidebarSessionHistory.tsx"
    )
    assert "/api/memory/favorites" in _read(
        "desktop/src/components/SettingsPanel.tsx"
    )

    offenders = [
        str(p.relative_to(REPO_ROOT))
        for p in (REPO_ROOT / "desktop/src").rglob("*")
        if p.is_file()
        and p.suffix in {".ts", ".tsx"}
        and "/api/chat/shares" in p.read_text(encoding="utf-8", errors="ignore")
    ]
    assert offenders == []
```

合成会话必须先写 `chat_history` 再 `persist`，否则列表按空壳规则隐藏（见第 2 节后端行）。

### 5.2 修既有边界测试的过期基线断言（只改测试）

- 位置：`tests/test_ed068_desktop_sharing_boundary.py` 常量 `PLAN_GAP_CODES`（78 至 83 行）、模块说明第 18 至 31 行、用例 `test_sharing_verdict_never_claims_local_surfaces` 第 340 至 361 行一带。函数 `_build_verdict` 的推导逻辑（159 至 197 行）不改：它已按「无分享路由加桌面两码、门户基线缺失才加审计/产物两码」推导，`sharing_overall` 恒为 `blocked`。
- 改之前：常量含四个缺口码；用例断言 `set(verdict["blocked_gaps"]) == PLAN_GAP_CODES`、`portal_sharing_baseline_present is False` 且 `PORTAL_SHARING_TEST.is_file() is False`；模块说明写「本树尚无可观测的门户分享基线」。
- 改之后：

```python
# ED-021 portal baseline is observable in-tree at current HEAD; the only
# remaining gaps are the desktop initiator/handoff seam, so
# blocked:audit-retention-pending and blocked:artifact-pin-missing no
# longer apply to this desktop verdict.
assert verdict["observed"]["portal_sharing_baseline_present"] is True
assert PORTAL_SHARING_TEST.is_file() is True
assert set(verdict["blocked_gaps"]) == {
    "blocked:desktop-initiator-not-approved",
    "blocked:desktop-portal-handoff-not-approved",
}
```

  同时把模块说明中「No observable portal sharing baseline exists in this tree yet」一句改为基线已存在、桌面发起仍缺；四码常量 `PLAN_GAP_CODES` 改名为只含桌面两码的集合或删除后由用例直接写字面量，二选一，期望值必须是上面两码的字面量集合。`sharing_overall == "blocked"` 与四分项全 `blocked` 的断言保持原样：基线存在不等于桌面分享通过。
- 改之前若 ED-021 基线文件再次不在树中（`PORTAL_SHARING_TEST.is_file()` 为假），停工并回报，不把断言改回对缺失基线的原始形状。

### 5.3 生产路径保持原样（零生产改动）

- 位置：不修改 `desktop/src/components/ChatPane.tsx` 的 `favoriteMessage` 与分享菜单、不修改 `desktop/src/components/sidebar/SidebarSessionHistory.tsx`、`desktop/src/components/SessionHistoryPanel.tsx`、`desktop/src/components/SettingsPanel.tsx` 收藏 Tab、不修改 `agenticx/studio/server.py` 的列表/搜索/消息/收藏/转发路由、不修改 `agenticx/workspace/loader.py` 的收藏函数、不修改门户分享路由与服务。
- 改之前：桌面历史、消息收藏、本地分享/转发已经按第 2 节各行工作；既有边界测试一条过期断言会红。
- 改之后：仍是这样。本条不增加参数、不新增路由、不把置顶改名收藏、不把 ED-117 后台收藏接进桌面。

## 6. FR / NFR / AC

- **FR-1**：WHEN 两条合成会话分别属于分身 `av-a`、`av-b` 且都已写入并持久化消息，THEN `GET /api/sessions` 无过滤回两行、带 `avatar_id=av-a` 只回 A 行且其 `avatar_id` 为 `av-a`；`GET /api/session/messages?session_id=A` 回 `ok=true` 且正文依次是提问与回复原文。
  - AC-1.1：`tests/ed068_desktop_history_favorite_share.check.py::test_history_list_filters_by_avatar_and_opens_messages` 用第 5.1 节字面量断言两行集合、过滤单行、打开消息全文。
- **FR-2**：WHEN 以 A 会话正文中的 `ED068-HIST-AAA` 为查询调 `GET /api/sessions/search`，THEN 带 `avatar_id=av-a` 命中恰好 `[A]` 且片段含查询串，带 `avatar_id=av-b` 命中为空。
  - AC-2.1：`tests/ed068_desktop_history_favorite_share.check.py::test_history_search_respects_avatar_filter` 断言两次响应的状态码、`hits` 会话列表与片段包含关系。
- **FR-3**：WHEN 对 A 会话同一条收藏内容重复 POST `/api/memory/save` 两次，THEN 第一次 `already_saved=false` 且 `saved_count=1`，第二次 `already_saved=true` 且 `saved_count=1`；`GET /api/memory/favorites` 只回一行 `(m1, ED068-FAV-CONTENT, A)`。
  - AC-3.1：`tests/ed068_desktop_history_favorite_share.check.py::test_favorite_save_dedupe_and_list` 断言两次响应字段与列表单行三元组。
- **FR-4**：桌面分享面保持本地行为：Studio 路由表含 `/api/messages/forward` 且不含任何 `/share`、`sharing`、`/grant`、`/invite`、`grantee` 路由；`ChatPane.tsx` 含收藏与本地分享三件套锚点，桌面源码（`desktop/src` 全部 `.ts/.tsx`）不含 `/api/chat/shares` 调用。
  - AC-4.1：`tests/ed068_desktop_history_favorite_share.check.py::test_desktop_share_surfaces_are_local_only` 断言路由表与源码静态面。内部转发的运行时追加行为继续由既有测试覆盖（AC-5.1），不在新文件重复长链路。
- **FR-5**：桌面记账 verdict 在 ED-021 基线已入树的当前 HEAD 下：门户基线观察为真、缺口集合恰好是桌面发起两码、整体与四分项仍全 `blocked`，本地证据不升级任何分享分项。
  - AC-5.1：`tests/test_ed068_desktop_sharing_boundary.py::test_sharing_verdict_never_claims_local_surfaces` 按 5.2 新断言执行；同文件 `::test_internal_forward_is_local_behavior_not_sharing` 保持原断言并通过。
- **NFR-1**：全程离线合成。不启 Electron、不连网、不调真实模型、不写真实 HOME。解释器缺依赖导致收集失败记 `offline_pin=blocked`，不记通过。
  - AC-NFR1.1：在 03-desktop 根目录执行 `rg -n "pytest.skip|xfail|ENTERPRISE|portal.*fetch|urllib.request" tests/ed068_desktop_history_favorite_share.check.py`，退出码为 1。完成判定命令的输出含 `13 passed`，且不含 `skipped`。
- **NFR-2**：差异只允许出现第 9 节那两个测试文件，并且只加在 03-desktop。生产模块、门户分享代码、ED-117 后台收藏代码保持不动。
  - AC-NFR2.1：在 03-desktop 执行 `git diff --name-only` 与 `git status --short`，改动只有 `tests/ed068_desktop_history_favorite_share.check.py` 与 `tests/test_ed068_desktop_sharing_boundary.py`，没有依赖清单变更。

## 7. 测试命令

运行前准备：在 03-desktop 仓库根目录执行。需要能导入该仓库的 Python 3.12 以及仓库的测试依赖（能 import `numpy`/`fastapi`/`pytest`）；起草时系统默认 `python3.12` 缺 `numpy` 收集失败，同一命令在依赖齐全的解释器上可跑通，缺依赖记 blocked 不记 passed。不需要网络、模型凭据、Docker 或目标机。不要在 07-integration 里创建这些测试文件。不要启动 Electron。

```bash
python3.12 -m pytest tests/ed068_desktop_history_favorite_share.check.py tests/test_ed068_desktop_sharing_boundary.py tests/test_workspace_favorites_loader.py -q --no-cov -p no:cacheprovider --import-mode=importlib
rg -n "pytest.skip|xfail|ENTERPRISE|portal.*fetch|urllib.request" tests/ed068_desktop_history_favorite_share.check.py
```

第一条期望退出码 0，输出含 `13 passed`（新文件 4 条 + 既有边界测试 2 条 + 收藏存处 7 条），不含 `skipped`。收集数不是 13 时记 `offline_pin=blocked`。第二条期望退出码 1。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed068_desktop_history_favorite_share.check.py tests/test_ed068_desktop_sharing_boundary.py tests/test_workspace_favorites_loader.py -q --no-cov -p no:cacheprovider --import-mode=importlib`
- 说明：在 03-desktop 仓库根目录执行。退出码为 0、输出为 13 通过且无跳过，表示离线钉死成立，C-01 的 `reason` 第一段记 `offline_pin=passed`。同一份 `reason` 的后两段必须仍是 `desktop_cross_user_share=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。退出码 0 不表示清单项「会话历史、收藏、分享在桌面端可用」可以划掉：跨用户分享从桌面发起仍缺路径（缝口见第 2 节），另一授权用户的可见性实测属于 ED-021。收集到的用例不是 13 个，或输出含 `skipped`，记 `offline_pin=blocked`。断言不符记 `offline_pin=failed`，同时 `status=failed`，并按 5.1 节停工，不改生产代码。验收人运行的就是这一条命令。

## 8. 回滚方式

删除 03-desktop 的 `tests/ed068_desktop_history_favorite_share.check.py` 并还原 `tests/test_ed068_desktop_sharing_boundary.py` 的断言即回到本条实施前。本条预期没有生产代码、接口、配置键或数据变更（合成数据只写进程隔离的临时 HOME）。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。没有开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 03-desktop，路径相对该仓库根：

```text
tests/ed068_desktop_history_favorite_share.check.py
tests/test_ed068_desktop_sharing_boundary.py
```

- 不得碰的文件或函数：`desktop/src/components/ChatPane.tsx` 的 `favoriteMessage`、分享菜单、`shareSelectedAsText`、`exportSelectedMessagesToPdf`；`desktop/src/components/ShareImagePreviewModal.tsx`；`desktop/src/components/SessionHistoryPanel.tsx` 的 `SessionHistoryPanel`；`desktop/src/components/sidebar/SidebarSessionHistory.tsx` 与 `desktop/src/utils/sidebar-session-history.ts` 的过滤/置顶/打开逻辑；`desktop/src/components/SettingsPanel.tsx` 收藏 Tab；`desktop/src/hooks/useGlobalSearch.ts` 的 `fetchConversationHits`；`agenticx/studio/server.py` 的 `list_sessions`、`search_sessions_by_messages`、`get_session_messages`、`save_message_memory`、`get_memory_favorites` 与 `forward_messages`；`agenticx/studio/session_manager.py` 的 `list_sessions`、`search_sessions_by_message_text`；`agenticx/workspace/loader.py` 的四个收藏函数；`enterprise/apps/web-portal/src/lib/chat-history/sharing.ts`、`enterprise/apps/web-portal/src/app/api/chat/sessions/[sessionId]/shares/route.ts`；`enterprise/packages/iam-core/src/repos/ma-sessions-admin-write.ts`；`tests/test_workspace_favorites_loader.py`、`tests/test_favorite_to_memory.py`；`pyproject.toml`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

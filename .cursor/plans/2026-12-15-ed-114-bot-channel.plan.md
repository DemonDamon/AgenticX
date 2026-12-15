# ED-114 飞书机器人渠道单验

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 06-platform 分支 `8bce0a419`，2026-12-15，只读核对。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

**口径优先级：** `../wave0/06-review.md:10` 为准：**114 单验飞书机器人**，独立于 113。上一版漏查企业 agent-runtime 的飞书运行时，本版按实际链路退修：`ma_agent_runtime/channels/feishu_child.py`、`router.py`、`feishu_api.py` 及其同应用测试构成普通文本收发链路，不得由 Go gateway 无 IM 适配推断企业运行时缺失。只规划，不实施：禁接触凭据与账号、禁联网、禁连库、禁启服务、禁浏览器、禁发消息、禁跑测试。

---

## 1. Goal

单验飞书机器人，分四层核验并互不冒充：**企业渠道配置**（ma-channels）、**预配置与真实发布的区别**（可绑草稿的预配置 ≠ 可用的已发布使用）、**普通文本收发链路**（agent-runtime 子进程→路由器→会话→回复构造）、**真实使用**（真实飞书应用收发，blocked）。只为既有覆盖之外的离线缺口规划精确用例，且明确真实运行函数与外部边界替身，不能自证实际收发。

## 2. 根因与证据

无主规划 G/C 编号对应 ED-114。依据：`../wave0/06-review.md:10`（优先）、`../wave0/06.md:22`（内部盘点，已修正）。

实际普通文本链路（06 只读核对）：

1. **接收桥**：`feishu_child.py:25 on_message` 将 `lark_oapi` 事件 marshal 为 JSON，从子进程 stdout 以 `{"kind":"event","body":...}` 一行送出（stdin 首行读 app_id/app_secret/domain 配置）。
2. **路由入口**：`router.py:138 ChannelRouter.handle_event(channel, body, api)` → `_handle`（:196）：`FeishuAdapter.process_json` 解析、claim 去重、非文本回提示、@提及剥离、`_chat_type` 与 `conversation_identity`（:96：p2p 按 sender_id、group 按 chat_id）。
3. **选智能体与发布门禁**：`_turn`（:218）以 `channel.agent_id` 调 `registry.get_agent(tenant_id, agent_id)`；agent 不存在/非 active/非 published → 回「未发布」提示且不建会话；目标版本按 `channel.routing` 取 latest_version（follow_latest）或 pinned_version。
4. **会话与回复归属**：按（channel, conversation key）映射复用会话（idle/版本校验），group 消息以 `short_sender` 前缀发送人；`wait_for_idle` 汇聚后经 `_message_text`（:411，从会话事件 content 的 text 块拼接）或停机提示，交 `feishu_api.py:51 reply`（先富文本 post，失败回退纯文本）。
5. **外部边界**：`feishu_api._post` 调真实飞书 OpenAPI（token 获取/401 刷新）、child 调真实 WS——均为出界面，离线替身只能止步于 API 对象边界。

| # | 事实 | 路径与锚点 | 行号 |
| --- | --- | --- | --- |
| E1 | 企业渠道配置：`createMaChannel`（agentId/platform 仅 feishu/appId/credential/routing/pinnedVersion/config/enabled），纯函数 `normalizeChannelInput` 已覆盖（appId 形态、pinned 必填、config 白名单、owner 防伪造、禁改 appId、默认值） | `enterprise/packages/iam-core/src/repos/ma-channels.ts`；`repos/__tests__/ma-channels-validate.test.ts:19–54` | 422、617、329 |
| E2 | **预配置 ≠ 真实发布**：`assertRefs`（ma-channels.ts:456）只验 agent 存在与 pinned 版本存在，`getAgent`（agents.ts:483）不滤 lifecycle——草稿智能体可被渠道预配置绑定；但运行时 `_turn` 对非 published 直接回未发布提示（router.py:237–239），草稿**不可用**于机器人问答。不得由引用校验推断草稿可使用 | `ma-channels.ts:456`；`repos/agents.ts:483`；`channels/router.py:237` | 456、483、237 |
| E3 | 既有覆盖（同应用，勿重复）：`test_channel_router.py` 含首会话创建、次消息复用、group 前缀、重复 message_id 去重、new_chat 重置、idle 重置、follow_latest 切换、pinned 保持、requires_action 中断、stop 提示集、超时中断、未发布提示（draft 记录）、非文本提示、日志不含密文；`test_feishu_api.py` 富文本/回退/token 缓存/repr 藏密；`test_channel_supervisor.py` 子进程启停/重启/凭据失败/配置读取（含 on_message marshal 烟测） | `enterprise/apps/agent-runtime/tests/test_{channel_router,feishu_api,channel_supervisor}.py` | — |
| E4 | 既有替身的证明力边界：router 测试的 `FakeRegistry.get_agent` 忽略入参恒返回同一记录——**按 channel.agent_id 的真实选择未被证明**；registry 返回 None（agent 不存在）走 `agent is None` 分支回未发布提示，该分支无用例；`_message_text`（router.py:411）的块级拼接/跳过非 text 块/非 list 内容边界无直接用例（仅被流程间接触发） | `tests/test_channel_router.py` FakeRegistry；`channels/router.py:411` | — |
| E5 | 后台 CRUD 与桌面绑定均不替代收发链路：ma-channels CRUD 只证配置面（E1）；桌面飞书长连接绑定为个人链路，与企业 agent-runtime 渠道子进程是两套面 | `ma/v1/__tests__/channels-route.test.ts:26`（06.md:22 锚点） | — |

## 3. In scope / Out of scope

### In scope

- 本计划文档：四层证据、可验证差距与离线用例设计（§5.2）。
- 实施阶段仅新增 §5.2 三项非重复离线用例（同文件扩展），真实函数与替身边界逐项写明。

### Out of scope

- 真实飞书应用接入、真实 WS/OpenAPI 收发、发任何真实消息（blocked，须另行授权真实环境）。
- lifecycle 门禁前移至配置期、渠道发布态机等生产改动（E2 仅登记现状：预配置允许、运行时拦截）。
- 凭据审计纯函数测试（上一版方案删除：与文本收发链路无关）。
- 多平台扩展（契约仅 feishu）、桌面绑定链路改造。

## 4. 契约引用

无主规划 C-编号。现行契约以代码为准：

- 渠道→智能体选择：`registry.get_agent(channel.tenant_id, channel.agent_id)`；可用条件 `status == "active" and lifecycle == "published"`，否则回未发布提示（router.py:236–239）。
- 版本目标：`follow_latest → agent.latest_version`，`pinned → channel.pinned_version`，非 int 回 unavailable（router.py:241–244）。
- 会话键：p2p 按 sender_id、group 按 chat_id（conversation_identity，:96）；group 正文加 `short_sender` 前缀（:282）。
- 回复归属：`api.reply(message_id=入站消息 id, text=...)`，先富文本后纯文本回退（feishu_api.py:51）。

## 5. 改动清单

### 5.1 本计划阶段（唯一）

- 位置：`.cursor/plans/pending/2026-12-15-ed-114-bot-channel.plan.md`
- 改之前：初版规划（漏查 agent-runtime，按 Go gateway 无实现错误推断，并含无关凭据审计方案）。
- 改之后：按实际文本链路重建四层证据，删除凭据审计切片，新增 §5.2 非重复用例。

### 5.2 离线用例（实施阶段，真实函数 + 边界替身）

- **文件（精确）**：扩展 `enterprise/apps/agent-runtime/tests/test_channel_router.py`（既有 fakes/harness 同文件，不新建文件）。
- **真实运行的函数**：`ChannelRouter.handle_event → _handle → _turn`（含 `conversation_identity`、`_chat_type`、`_message_text`、`wait_for_idle` 汇聚逻辑）与 `ChannelConfig` 组装；外部边界替身仅三：`FakeRegistry`（agent 查询）、`FakeSessions/FakeStore`（既有会话替身）、`FakeApi`（记录 reply 的 message_id/text，不触真实 OpenAPI）。
- **新增用例（与 E3/E4 对照，非重复）**：
  1. `test_message_text_joins_text_blocks`：直接调用 `_message_text(StoredEvent)`——混合块 `[text A, 非text 块, text B]` 得 `"A\nB"`（strip 后）；content 非 list 得 `""`；空 list 得 `""`。
  2. `test_registry_miss_replies_unpublished`：registry 对 channel.agent_id 返回 None（按 id 查表式替身），断言 `get_agent` 被以 `(channel.tenant_id, channel.agent_id)` 精确调用、回复为 `[(om_1, 未发布提示)]`、`service.created == []`。
  3. `test_agent_selected_by_channel_agent_id`：registry 按 agent_id 字典返回两条记录，channel 绑定其一（published，latest_version=3、routing=follow_latest），断言新建会话的 `agent_id/agent_version` 与被选记录一致（3），且未选另一条。
- **不可自证项**：三项均止步 FakeApi/registry 边界，不证明 child WS 接收、OpenAPI 真实投递与送达（E3 supervisor/feishu_api 既有覆盖亦止步于此），报告须如此声明。

## 6. FR / NFR / AC

- **FR-1 渠道到智能体的实际选择**：WHEN 入站文本到达 _turn，THEN 以 channel.agent_id 精确查询 registry，命中且 published/active 才建会话；查不到回未发布提示。
  - AC-1.1：`tests/test_channel_router.py` 新增 `test_registry_miss_replies_unpublished` 与 `test_agent_selected_by_channel_agent_id`：断言调用入参、回提示文案与 message_id 归属、新建会话的 agent/version（§5.2）。
- **FR-2 单聊/群聊文本与回复归属**：WHEN p2p/group 正常文本进入，THEN 会话键分别为 sender_id/chat_id，group 正文带发送者前缀，回复以入站 message_id 归属；`_message_text` 对会话事件文本块拼接正确。
  - AC-2.1：既有 `test_group_message_uses_chat_key_and_prefix`（E3）不重复；新增 `test_message_text_joins_text_blocks` 断言块级拼接与非 list 边界。回复归属断言沿用既有用例的 `api.replies == [(om_1, ...)]` 形态，仅在新增用例中复核。
- **FR-3 预配置与真实发布分离**：WHEN 渠道绑定 draft 智能体，THEN 配置层可创建（E2），运行时回未发布提示且不建会话；报告不得由引用校验推断草稿可用。
  - AC-3.1：引用既有 `test_unpublished_agent_notice`（draft 记录）为运行时拦截证据 + E2 的 assertRefs/getAgent 行号为预配置证据；不新增重复用例。
- **FR-4 真实收发 blocked**：WHEN 涉及真实飞书应用 WS 接收与 OpenAPI 投递送达，THEN 标 blocked（须真实应用/凭据/网络，均为禁区）；child 与 reply 的既有替身覆盖（E3）不冒充真实收发。
  - AC-4.1：实施报告对照 `feishu_child.py` 与 `feishu_api.py` 列 blocked 项并与四层对账；以 feishu_child.py 的真实 WS 入口与 feishu_api.py 的真实 HTTP 边界为据。

- **NFR-1**：用例不接触真实凭据与网络：child 的 app_secret、OpenAPI token、WS 均不触发；替身入参一律合成标识。

## 7. 测试命令

本计划不执行测试。实施阶段定向命令（仅新用例，避开同文件既有重型用例重复跑可加 `-k`）：

```bash
cd enterprise/apps/agent-runtime && /opt/miniconda3/bin/python -c 'import os,sys,tempfile,subprocess
with tempfile.TemporaryDirectory() as h:
 sys.exit(subprocess.call([sys.executable,"-m","pytest","tests/test_channel_router.py","-o","addopts=","-q","-rs","-p","no:cacheprovider","--asyncio-mode=auto","--tb=short","--disable-warnings"],env=dict(PATH=os.environ["PATH"],HOME=h,AGX_HOME=h+"/agx",PYTHONPATH=os.path.abspath("../../.."),MPLCONFIGDIR=h+"/mpl")))'
```

### 7.1 完成判定

- 本计划：文档落盘且 `check-plan` 通过。切片判定（AC-1.1、AC-2.1 的新用例）须待实施授权后复跑上列命令，不在本计划内验收。

## 8. 待决事项（不擅定）

| 编号 | 事项 | 影响 |
| --- | --- | --- |
| D1 | 配置期是否前移 published 门禁（现为预配置允许、运行时拦截，E2） | 渠道配置层 |
| D2 | 真实飞书应用接入与收发验收环境（应用/机器人/网络授权） | 真实使用层 |
| D3 | 「上线/下线」是否需要独立发布态机（现行仅 enabled 开关 + 运行时门禁） | 发布语义 |

## 9. 回滚方式

本计划仅文档。切片仅在既有测试文件新增三用例，回滚即删除新增用例，不涉及生产行为。

## 10. 越界边界（no-scope-creep）

本阶段唯一允许写：

```text
.cursor/plans/pending/2026-12-15-ed-114-bot-channel.plan.md
```

- 实施阶段唯一允许改：`enterprise/apps/agent-runtime/tests/test_channel_router.py`（新增 §5.2 三用例及必要的 registry 替身变体）。
- 不得碰：生产代码（channels/*、ma-channels.ts、gateway）、桌面绑定链路、台账 `.rdflow/`、树外脚本；不得为用例改生产接缝。

## 11. 明确不做（本计划）

- 不接触任何凭据/账号，不联网、不连库、不启服务、不发消息、不跑测试。
- 不由 Go gateway 无 IM 适配推断企业运行时缺失（已按 agent-runtime 实际链路纠正）。
- 不以替身自证实际收发，不以引用校验推断草稿可用，不以桌面绑定或后台 CRUD 替代本链路。

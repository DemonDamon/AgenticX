# 飞书 webhook 鉴权（GHSA-2668 / 8gvq / pc56 / 39x4）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1

## 根因（`63ed81862` 实测）

- `agenticx/gateway/adapters/feishu.py:38` 存 `_verification_token` 后无人读取；`verify_webhook()`（L42-43）是空操作恒返回 `None`。
- `_normalize_body()`（L46-55）只在含 `encrypt` 字段时解密，其余原样返回——配了 `encrypt_key` 也接受明文。
- `process_json()` 从 body 建 `GatewayMessage`，`header.token` 从不比对；`url_verification` 分支直接回显 challenge。
- `agenticx/gateway/app.py` 的 `webhook_feishu()` 未调用任何校验直接 `process_json` + `router.route`。
- `agenticx/gateway/router.py` 绑定分支无尝试次数限制，静态 6 位绑定码可被无限爆破（文档示例 `882291`）。
- 实测：token 配为 `real`、encrypt_key 已配时，错误 token 的明文事件仍被接受。

## FR

- FR-1: `FeishuAdapter.verify_webhook(request)` 真正校验并在失败时返回 403 `JSONResponse`，成功返回 `None`（沿用适配器协议）：两密钥都未配置 → 一律拒绝（fail closed）；配了 `encrypt_key` → 必须有 `encrypt` 字段且 `X-Lark-Signature` 通过 `sha256(timestamp + nonce + encrypt_key + raw_body)` 常量时间比对；解出明文（含 `url_verification`）后若配了 `verification_token`，必须与 `header.token`（v2）或顶层 `token`（v1）常量时间比对一致，缺失或不符一律拒绝。
- FR-2: `app.py webhook_feishu()` 在 `process_json` 之前调用 `feishu.verify_webhook(request)`，有响应直接返回。注意 Starlette 的 `request.body()` 缓存可支持先读 raw 再 `request.json()`。
- FR-3: `MessageRouter` 绑定尝试限速：同一 `(platform, sender)` 失败 5 次后 60 秒内不再处理绑定命令（直接回通用无效提示），成功绑定清零计数；实现为实例内 dict + `time.monotonic()`，构造参数带默认值不破坏现有调用方。
- FR-4: `process_json` 不改签名，但配置了密钥时同步做纵深校验（加密模式拒明文、token 不符返回 `(None, None)`），与 Slack/QQ 在解析层自校验的既有范式一致；未配置任何密钥时保持纯解析语义，供内部调用，fail-closed 由 FR-1 的网络边界保证。

## AC（新增 `tests/test_gateway_feishu_auth.py`）

- AC-1: 未配任何密钥时任何事件经网关 app 收到 403。
- AC-2: 配 token 时错误 token / 缺 token 的 `im.message.receive_v1` 与 `url_verification` 均被拒，正确 token 放行并完成绑定流程。
- AC-3: 配 encrypt_key 时明文 body 被拒；伪造签名被拒；用真 encrypt_key 生成的加密 body + 正确签名 + 解密后 token 不符时被拒。
- AC-4: 路由器连续 5 次错绑定码后第 6 次（正确的码）在锁定窗内同样被拒；窗口过后或成功一次后恢复。
- AC-5: 既有 `tests/test_gateway_*`、`tests/ed086_feishu_ops_alignment.check.py` 全绿。

## In scope

`feishu.py`、`app.py`（仅 webhook_feishu 出口）、`router.py`（限速）、新增测试、必要的既有测试迁移。

## Out of scope

绑定码生成与熵（桌面端生成侧）、长连接模式、其他适配器（Slack/QQ/DingTalk/WeCom 已校验）。

# Gateway 运行时配置

Enterprise 将模型服务、用户可见模型、Token 配额、策略快照 **PG 化**，Gateway 通过轮询 admin internal API 或读本地文件获取配置。

---

## 数据表

| 表 | 内容 |
|---|---|
| `enterprise_runtime_model_providers` | Provider、base_url、加密 Key、models[] |
| `enterprise_runtime_user_visible_models` | 用户 → model id 可见性 |
| `enterprise_runtime_token_quotas` | 租户配额 JSON |
| `enterprise_runtime_policy_snapshots` | 已发布策略 |
| `gateway_channels` | Channel 中继上游 |

Schema 详解：[database/schema.md](../database/schema.md)

---

## Legacy JSON 迁移

历史路径：`enterprise/.runtime/admin/`

| 文件 | 目标表 |
|---|---|
| `providers.json` | `enterprise_runtime_model_providers` |
| `user-models.json` | `enterprise_runtime_user_visible_models` |
| `quotas.json` | `enterprise_runtime_token_quotas` |

```bash
pnpm -C enterprise migrate:legacy-runtime
```

`bootstrap.sh` 与本地 `start-dev.sh`（`DATABASE_URL` 指向 localhost）自动执行。

**导入后**：admin / portal / gateway **只读 PG**；JSON 仅作一次性导入源。

---

## Admin GUI 工作流

### 模型服务（/admin/models）

1. 添加 Provider（模板或手动）
2. 填 API Key → 「检测」探活
3. 模型列表勾选 enabled
4. IAM 用户详情 → 「可见模型分配」

Gateway ~5s 内热更新，**无需重启**。

### 配额（/metering/quota）

写入 `enterprise_runtime_token_quotas.config` JSON。

Gateway `quota.Tracker` 读取；远程 URL 时 ~10s 缓存。

**现状**：用户/部门/角色/模型级配额已生效；下述 consumer 维度在其之上叠加，不替换原语义。

#### Consumer 维度（按人 / 按 Agent）

一次托管调用可同时受三层上限约束，每层独立计数、只结算一份实际用量：

| 层 | 配置来源 | 计量口径 |
|---|---|---|
| 原用户/部门/角色/模型/PAT 规则 | 本节配额配置 | 既有语义；托管调用以业务身份求值 |
| Agent 总限额（`agentLimits[agentId]`） | 本节配额配置显式设置，含日/周/月 Token、TPM、RPM、并发 | 同租户同 Agent 共享；未配置不限制 |
| Agent 内每人规则 | MA 配额（`ma_agent_quotas`：default=每人默认、user=指定覆盖） | 每人独立计数；覆盖整条替代默认，0 表示该周期不限制 |

内部配额响应在原字段之外附 `consumerV1`：管理台读取时聚合 MA 规则并按部署租户输出，网关按租户校验后使用。MA 的 per-user 默认值绝不生成 Agent 共享池。

**归属**：托管运行时用服务 PAT 调用网关，PAT 所有者不是业务发起人。仅当 PAT ID 命中 `GATEWAY_CONSUMER_SERVICE_PAT_IDS` 且请求携带会话关联时，网关以同租户会话行的创建人作为业务用户、会话主 Agent 作为计费 Agent（须同租户有效）；请求头 Agent 作为执行 Agent 还须登记在会话主 Agent 固定版本的成员清单中且部署版本一致，核验失败仅清空执行维度。服务 PAT 缺会话关联按无效归属处理（`enforce` 拒绝）。归属在服务端核对，不采信自报用户。

**模式与启用组合**（`GATEWAY_CONSUMER_MODE`，默认 `off`）：

- `off`：保持改造前路径。`observe`：只解析归属并填审计字段，不改变准入。`enforce`：附加 consumer 配额目标，且要求快照新鲜。
- `enforce` 还要求：远程快照在最近一次成功拉取 60 秒内（文件模式有快照即可）、`GATEWAY_QUOTA_POOL=on`（consumer Token 窗依赖共享池计数器；consumer 与原有的日/周窗另需 `GATEWAY_TOKEN_WINDOW_QUOTA=on`，月窗始终生效）。不满足时托管准入返回不可用错误，不静默放行。
- 明确无效的托管归属（会话不存在或不属本租户）在 `enforce` 返回 403；归属依赖不可用返回 503。

**双层计量的区别**：MA 运行时在轮次前按 `ma_session_usage` 提前拦截；网关按请求预留、按实际量结算。两层读同一份 MA 规则，但累计数不相加。网关新桶不回填历史用量：首次启用应落在新周期边界，或在每项新桶覆盖完整周期前不宣称历史完全对齐。

**审计**：`gateway_audit_events` 新增 `agent_id`（计费 Agent）、`execution_agent_id`（执行 Agent）、`business_user_id`（业务发起人）；`user_id/api_token_id` 仍为认证主体。配额拒绝统一记 `quota.block`、预算拒绝记 `budget.block`、存储异常记 `quota.error`，拒绝事件不产生实际用量。

### 策略（/policy）

发布 → `enterprise_runtime_policy_snapshots`

---

## Gateway 环境变量

### 远程（Vercel admin + 自建 gateway）

| 变量 | 对应 internal 路由 |
|---|---|
| `GATEWAY_REMOTE_PROVIDERS_URL` | `/api/internal/providers` |
| `GATEWAY_REMOTE_QUOTA_CONFIG_URL` | `/api/internal/quotas` |
| `GATEWAY_REMOTE_POLICY_SNAPSHOT_URL` | `/api/internal/policy-snapshot` |
| `GATEWAY_REMOTE_CHANNELS_URL` | `/api/internal/channels` |
| `GATEWAY_INTERNAL_TOKEN` | Bearer 认证 |

### 本地文件回退

| 变量 | 默认路径倾向 |
|---|---|
| `GATEWAY_ADMIN_PROVIDERS_FILE` | `.runtime/admin/providers.json` |
| `GATEWAY_QUOTA_CONFIG_FILE` | `.runtime/admin/quotas.json` |
| `GATEWAY_POLICY_SNAPSHOT_FILE` | `.runtime/admin/policy-snapshot.json` |
| `GATEWAY_POLICY_OVERRIDE_FILE` | `.runtime/admin/policy-overrides.json` |

**部署陷阱**：`policy-snapshot.json` 路径必须与实际 admin 发布路径一致；指错仓库根 `.runtime` 会导致「规则已发布但不拦截」。

---

## API Key 加密

- 算法：AES-256-GCM
- 密钥 env：`AGX_PROVIDER_SECRET_KEY`（admin 加密，gateway 解密需相同或配对的密钥分发）
- 存库字段：`api_key_cipher`（无明文）

轮换密钥需重新加密所有 provider 或批量更新。

---

## 环境变量 Key 回退

未在 PG 配置 Key 的 provider：

```
<PROVIDER>_API_KEY  →  LLM_API_KEY  →  mock
```

变量名规则：provider id 大写，`-` → `_`。

---

## 用户可见模型 vs Gateway

| 层 | 控制 |
|---|---|
| Portal | 用户能看到哪些 model id（下拉） |
| Gateway | 哪些 upstream 可调用、Key 是否有效 |

用户可见但未配置 upstream → 调用失败；配置了但未分配 → Portal 不展示。

---

## 相关文档

- [internal-api.md](../api/internal-api.md)
- [deployment/vercel-env-checklist.md](../deployment/vercel-env-checklist.md)
- [../../scripts/README.md](../../scripts/README.md) — migrate-runtime-legacy

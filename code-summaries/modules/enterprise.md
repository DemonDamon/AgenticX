---
module_id: enterprise
module_name: 企业端
roots:
  - enterprise
summary_schema: code-module-summaries/v1
---

# 企业端

## Responsibility
- 企业交付面：web-portal（终端用户聊天门户）、admin-console（治理后台）、gateway（模型网关）、agent-runtime/context-service/skill-registry 等服务与共享包。
- 明确不负责：本地 Near 桌面端运行时（属 `desktop`/`runtime`）、通用产品内核的演进决策不在此目录（共享内核在根仓）。

## Entry points and public interfaces
- `enterprise/apps/web-portal`（Next.js 门户，:3000）、`enterprise/apps/admin-console`（治理后台，:3001）、`enterprise/apps/gateway`（Go 网关直连上游 OpenAI 兼容端点）。
- `enterprise/packages/` — `iam-core`（身份/运行时迁移器）、`ui`（设计令牌 `@agenticx/ui`）、`db-schema`、`policy-engine`、`auth`、`config`、`core-api`、`sdk-py`/`sdk-ts`、`telemetry`。
- 启动脚本：`enterprise/scripts/start-dev-with-infra.sh`（Postgres/Redis + 两前端）；运行时配置迁移统一走 `@agenticx/iam-core/runtime-legacy-migrate`。

## Core execution path
1. IAM、聊天历史、Token 用量、策略规则与网关审计均落 PostgreSQL（无内存假数据）；网关审计双写 PG + JSONL 兜底。
2. 已发布策略经 `policy-snapshot.json`（`enterprise/.runtime/admin/`）同步到网关；三端路径必须一致。
3. OIDC SSO 经 `NEXT_PUBLIC_SSO_PROVIDERS` 配置，改环境变量后须全量重启 Next 进程。

## Data and configuration
- 设计令牌在 `enterprise/packages/ui/src/themes/base.css`（OKLCH + 三态主题）；鉴权与密钥走环境变量文件，手册里的开发默认口令不写在本总结。

## Dependencies
- 上游：企业用户与管理员。
- 下游：PostgreSQL、Redis、上游模型供应商。

## Tests and operations
- 本地启动用 `start-dev-with-infra.sh`；策略点删除/拦截显示/token 归零类问题先查中间件与 snapshot 路径再查代码（见仓库约定）。视觉 e2e 在 `enterprise/scripts/` 下。

## Unverified or ambiguous
- apps 内部子服务（agent-runtime/context-service/skill-registry）的职责边界以各自目录 README 为准，本总结第一版未逐个展开。

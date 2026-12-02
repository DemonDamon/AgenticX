# Enterprise deploy/ 模块总结

> 结论生成时间：2026-12-02（target cd5471bb）

> 说明：本文档是 **Enterprise 部署资产目录**的结论。如实核对每个文件实际存在内容，区分「可用模板 / 覆盖层 / 冒烟样例 / 占位」，不夸大未落地的生产能力（如 PG 主从复制、客户自备证书与 TLS 运维、MySQL 生产 profile）。

## 模块概述

`deploy/` 是 AgenticX Enterprise 的**部署资产合集**，覆盖四种形态：

| 形态 | 适用 | 入口 |
|---|---|---|
| 本地 Docker Compose dev | 开发期中间件（PG + MySQL + Redis） | `docker-compose/dev.yml` |
| 生产 Docker Compose prod | 单机/小集群生产模板 | `docker-compose/prod.yml` + 镜像覆盖层 |
| Kubernetes 生产 | 企业集群 | `gateway/{deployment,service,hpa}.yaml` |
| 公私混合云路由 | 公有云 + 私有词元池 | `gateway/hybrid/` |

生产 compose 默认镜像为 `${ENTERPRISE_IMAGE_PREFIX:-ghcr.io/demondamon}/enterprise-*:${ENTERPRISE_IMAGE_TAG:-latest}`（可覆盖为私有仓库与不可变 tag）；K8s 清单仍示例 `ghcr.io/agenticx/enterprise-gateway:latest`。启动须注入 PG / Redis / JWT、admin 口令、Provider/SSO 加密密钥等（见 `prod.yml`）。

## 目录结构（如实核对）

```
deploy/
├── README.md                          # 部署总入口（含移动云 / 阿里云 ACR 全流程）
├── config/
│   └── policies.yaml                  # 网关 policy 装载清单（2 行，极简）
├── docker-compose/
│   ├── dev.yml                        # 开发：PG + MySQL + Redis（profile 化）
│   ├── prod.yml                       # 生产模板：Nginx + 双网关 + 前后台 + PG 主从 + Redis
│   ├── prod.aliyun.yml                # 阿里云 ACR 镜像覆盖层（只改 image）
│   ├── prod.ecloud.yml                # 移动云私有仓库镜像覆盖层（只改 image）
│   └── mysql-init/
│       └── 00-session.sql             # MySQL 全局 UTC 时区初始化（2 行）
├── nginx/
│   ├── gateway.conf                   # 默认 HTTP：Portal/Gateway :80 + Admin :8081
│   ├── gateway.tls.conf                 # HTTPS 模板：:443/:8443 + HTTP 跳转 + HSTS
│   ├── includes/
│   │   ├── portal-locations.conf        # Portal/Gateway/MA 公共 location（两模板复用）
│   │   └── admin-locations.conf         # Admin Console 独立入口片段
│   └── certs/
│       ├── README.md                    # 证书放置与启用 TLS 步骤
│       └── .gitignore                   # 忽略 *.pem 等，防私钥入库
└── gateway/                           # K8s 部署资产
    ├── README.md                      # K8s 部署指南（探针 / 指标 / HPA）
    ├── deployment.yaml                # 2 副本 + 探针 + 资源 + Prometheus 注解
    ├── service.yaml                   # ClusterIP service
    ├── hpa.yaml                       # HPA v2：CPU 70%，min2/max10
    ├── values.example.yaml            # Helm/Kustomize 迁移参考（plain YAML）
    ├── compose.smoke.yml              # 冒烟 compose（mock 上游 + gateway）
    ├── lint-manifests.sh              # 清单 lint（kubeconform / kubectl / PyYAML）
    └── hybrid/                        # 公私混合部署
        ├── README.md                  # 混合部署指南
        ├── policies.hybrid.yaml       # 混合 policy（4 个模型映射）
        ├── channels.example.json      # channel 配置示例（4 channel，含 region/weight）
        ├── smoke-policies.yaml        # 冒烟 policy（mock 上游）
        ├── channels.smoke.json        # 冒烟 channel（2 mock channel）
        └── smoke-runtime/
            ├── quotas.json            # 冒烟配额（default 租户超高上限）
            └── policy-snapshot.json   # 冒烟快照（空 tenants）
```

## docker-compose 详解

### `dev.yml`（开发中间件）

三容器，全部 profile 化：
- `postgres:16-alpine`（profile `postgresql`）：DB `agenticx`，user `postgres`/`postgres`，端口 5432，`pg_isready` healthcheck
- `mysql:8.0.36`（profile `mysql`）：DB `agenticx`，user `agenticx`/`agenticx`，root `root`，端口 3306；`utf8mb4` + `STRICT_TRANS_TABLES`；挂 `./mysql-init` 只读；`mysqladmin ping` healthcheck
- `redis:7-alpine`（无 profile，默认起）：端口 6379，`--save "" --appendonly no`（无持久化纯缓存），`redis-cli ping` healthcheck

卷：`pgdata` / `mysqldata` / `redisdata`。

### `prod.yml`（生产单机模板，仅 `postgresql` profile）

8 个核心服务（另可选 profile `managed-agents` 拉起第 9 个 `agent-runtime`）：

| 服务 | 镜像 | 说明 |
|---|---|---|
| `nginx` | `nginx:1.27-alpine` | 映射 `${NGINX_HTTP_PORT:-80}` / `${NGINX_HTTPS_PORT:-443}` / Admin `${NGINX_ADMIN_HTTP_PORT:-8081}` / `${NGINX_ADMIN_HTTPS_PORT:-8443}`；配置 `${NGINX_CONF_FILE:-../nginx/gateway.conf}` + `includes/` + `certs/`（只读） |
| `gateway-a` + `gateway-b` | `${ENTERPRISE_IMAGE_PREFIX:-ghcr.io/demondamon}/enterprise-gateway:${ENTERPRISE_IMAGE_TAG:-latest}` | **双副本网关**；挂 `config/policies.yaml` + `../../plugins` 只读 + `gateway_runtime` 共享卷 |
| `web-portal` | 同上前缀的 `enterprise-web-portal` | 容器 3000；必填 `GATEWAY_INTERNAL_TOKEN`、`AGX_PROVIDER_SECRET_KEY`、`SSO_PROVIDER_SECRET_KEY`、`DEFAULT_TENANT_ID`；默认 `GATEWAY_COMPLETIONS_URL=http://gateway-a:8088/v1/chat/completions`（禁止容器内 `127.0.0.1`）；可选 Managed Agents env |
| `admin-console` | 同上前缀的 `enterprise-admin-console` | 容器 3001；必填 `ADMIN_CONSOLE_SESSION_SECRET` 及上述 Provider/SSO 密钥；默认 `GATEWAY_BASE_URL` / `GATEWAY_INTERNAL_BASE_URL` 指向 `gateway-a:8088`；`AUTH_COOKIE_SECURE` 默认 `true`（TLS 场景须与 cookie 一致） |
| `agent-runtime` | 同上前缀的 `enterprise-agent-runtime` | **profile `managed-agents`**；`MA_RUNTIME_ADMIN_URL` / `MA_RUNTIME_GATEWAY_URL` 指 admin/gateway；`security_opt` 放开 seccomp/apparmor；卷 `agent_runtime_data:/data` |
| `postgres-primary` | `postgres:16-alpine`（profile `postgresql`） | 主库；`pg_isready` healthcheck |
| `postgres-replica` | `postgres:16-alpine`（profile `postgresql`） | 从库；`depends_on` primary healthy |
| `redis` | `redis:7-alpine` | AOF 持久化（`--appendonly yes --save 900/300`） |

强制环境变量（`${VAR:?...}` 语法）：`DATABASE_URL`、`DEFAULT_TENANT_ID`、`ADMIN_CONSOLE_LOGIN_PASSWORD`、`ADMIN_CONSOLE_SESSION_SECRET`、`GATEWAY_INTERNAL_TOKEN`（gateway-a/b、admin-console、web-portal）；`AGX_PROVIDER_SECRET_KEY`（模型厂商 API Key 加密）、`SSO_PROVIDER_SECRET_KEY`（SSO `client_secret` 加密，须与前者独立强随机）；`JWT_PUBLIC_KEY` / `JWT_PRIVATE_KEY`、`POSTGRES_PASSWORD` 由调用方注入。gateway 关键 env：`GATEWAY_PORT=8088`、`GATEWAY_CONFIG_PATH=/app/config/policies.yaml`、`GATEWAY_QUOTA_*`、`GATEWAY_REMOTE_POLICY_SNAPSHOT_URL`（默认 `http://admin-console:3001/api/internal/policy-snapshot`）、`GATEWAY_POLICY_SNAPSHOT_FILE` / `GATEWAY_POLICY_OVERRIDE_FILE`。

> 诚实缺口：(1) **PG 主从复制参数仍未在 compose 内配置**（replica 为骨架）。(2) **无 MySQL 生产 profile**。(3) **`ENTERPRISE_IMAGE_TAG` 默认仍为 `latest`**，生产应显式设不可变 tag 或走 `prod.aliyun.yml` / `prod.ecloud.yml` 覆盖。(4) **`NEXT_PUBLIC_*` 为构建期内联**，运行期改 env 不生效，须按 README 在 `docker build` 传 `--build-arg`。

### `prod.aliyun.yml` / `prod.ecloud.yml`（镜像覆盖层，只改 image）

两个覆盖层结构一致，仅替换 8 个服务的 `image` 字段为私有仓库地址：
- 阿里云：`${ALIYUN_ACR_PREFIX:?...}/<repo>:${*_IMAGE_TAG:?...}`
- 移动云：`${ECLOUD_IMAGE_PREFIX:?...}/<repo>:${*_IMAGE_TAG:?...}`

均强制 4 个 tag 变量（`NGINX_IMAGE_TAG` / `REDIS_IMAGE_TAG` / `POSTGRES_IMAGE_TAG` / `ENTERPRISE_IMAGE_TAG`），**禁止 `latest`**。编排 / 网络 / 卷一律以 `prod.yml` 为准，覆盖层不动。README 提供完整的「登录 → 同步镜像 → 准备 env 文件（600 权限）→ 校验 / 拉取 / 启动」四步流程，并要求每条 compose 命令显式带同一 `--env-file`。

### `mysql-init/00-session.sql`

仅 2 行：`SET GLOBAL time_zone = '+00:00';`——强制 MySQL 连接 UTC 时区。无表结构初始化（schema 由 `db:migrate` 在应用侧处理）。

## nginx / config 详解

### 入口架构（Admin 独立端口 + 共享 includes）

- **不再**将 admin-console 挂于 Portal 同源 `/admin/`（避免 Next.js 绝对路径 `/_next/*` 与 web-portal 静态资源冲突）。
- 默认 HTTP（`gateway.conf`）：Portal + Gateway + `/ma/v1/*` → **`:80`**；Admin Console → **`:8081`**（`prod.yml` 可用 `NGINX_*_PORT` 覆写）。
- HTTPS（`gateway.tls.conf`，经 `NGINX_CONF_FILE=../nginx/gateway.tls.conf` 切换）：Portal/Gateway **`:443`**（HTTP `:80` 除 `/healthz` 外 301 跳转）、Admin **`:8443`**（HTTP `:8081` 301 跳转）；TLSv1.2/1.3、HSTS、`fullchain.pem` / `privkey.pem` 挂自 `nginx/certs/`（详见 `nginx/certs/README.md`；`.gitignore` 忽略 PEM，仓库不含真实证书）。
- 路由细节集中在 `nginx/includes/portal-locations.conf` 与 `admin-locations.conf`，由 `gateway.conf` 与 `gateway.tls.conf` 共同 `include`。

### `nginx/includes/portal-locations.conf`

- `/healthz` → `gateway_backend`；`/v1/` 限流 + SSE 禁缓冲（600s）→ gateway；`/api/chat/`（1800s）→ web-portal BFF；`/ma/v1/` 控制面 rewrite 至 `admin-console` `/api/ma/v1/`，会话面 / Worker 长轮询经变量指向 `agent-runtime:8092`（`resolver 127.0.0.11`，未起 runtime 时会话面 502）；`/` → web-portal。

### `nginx/includes/admin-locations.conf`

- 独立 server 块内 `location /` 反代 `admin_console_backend`（`client_max_body_size 50m`，补全 `X-Forwarded-*`）。

### `nginx/gateway.conf` / `gateway.tls.conf`

- 两者共享 upstream 与限流 zone 定义；`gateway.conf` 仅双 HTTP server；`gateway.tls.conf` 增加 ssl 基线、443/8443 server 与 HTTP 跳转逻辑。

> 诚实缺口：**默认仍走 HTTP 的 `gateway.conf`**；TLS 模板已就绪但**证书生成、续期与 `AUTH_COOKIE_SECURE=true` 联动须客户完成**。亦可将 Admin 改为独立子域（改 `server_name` / 证书 SAN）。

### `config/policies.yaml`

仅 2 行：`policy_manifest: /app/plugins/moderation-*/manifest.yaml` + `audit_dir: /runtime/audit`。通配符让 gateway 启动时扫所有 `moderation-*` 包 manifest（容器内 `/app/plugins/` 是 `enterprise/plugins/` 的只读挂载）。生产策略扩展由 admin 发布快照接管（`GATEWAY_POLICY_SNAPSHOT_FILE` 优先加载，回退到本文件 + override）。

## gateway/ K8s 详解

### `deployment.yaml`

- `replicas: 2`，镜像 `ghcr.io/agenticx/enterprise-gateway:latest`，`imagePullPolicy: IfNotPresent`
- 端口 `8088`（http）；Prometheus annotation：`scrape=true` / `path=/metrics` / `port=8088`
- env：`GATEWAY_HTTP_ADDR=:8088`、`GATEWAY_METRICS=on`、`GATEWAY_CHANNEL_REGISTRY=on`、`GATEWAY_CONFIG_PATH=/app/config/policies.yaml`、`GATEWAY_QUOTA_CONFIG_FILE=/runtime/admin/quotas.json`、`GATEWAY_POLICY_SNAPSHOT_FILE=/runtime/admin/policy-snapshot.json`、`GATEWAY_ADMIN_CHANNELS_FILE=/runtime/admin/channels.json`
- Secret 注入（`agenticx-gateway-env`，全部 `optional: true`）：`DATABASE_URL` / `REDIS_URL` / `AUTH_JWT_PUBLIC_KEY`
- 探针：readiness `/readyz`（initialDelay 10s / period 10s）、liveness `/healthz`（initialDelay 5s / period 10s）
- 资源：requests `250m / 256Mi` → limits `2 / 1Gi`
- 卷：`runtime`（emptyDir）、`gateway-config`（configMap `agenticx-gateway-config`，optional）

### `service.yaml` / `hpa.yaml` / `values.example.yaml`

- `service.yaml`：ClusterIP，`port 8088 → targetPort http`
- `hpa.yaml`：autoscaling/v2，`minReplicas: 2` / `maxReplicas: 10`，CPU `averageUtilization: 70`；自定义指标 `agx_gateway_active_streams`（averageValue 20）**以注释块给出**，需 Prometheus Adapter 才能启用；scaleUp 60s/100%、scaleDown 300s/50%
- `values.example.yaml`：plain YAML 参数模板（image / replicaCount / service / resources / hpa / env / probes / volumes），供迁移 Helm/Kustomize 参考——**本目录不是 Helm chart**

### `compose.smoke.yml` / `lint-manifests.sh`

- `compose.smoke.yml`：本地冒烟，三服务——`mock-cloud`（build `scripts/perf/mock-upstream`，19099:9099）、`redis:7-alpine`、`gateway`（build `apps/gateway/Dockerfile`，18088:8088）；挂 `smoke-policies.yaml` / `channels.smoke.json` / `smoke-runtime` / `moderation-perf` fixture
- `lint-manifests.sh`：对 deployment/service/hpa 三清单做 lint，优先 `kubeconform`，次选 `kubectl apply --dry-run=client`，离线回退 PyYAML 语法检查

### 探针与指标（来自 gateway/README.md）

| 路径 | 用途 |
|---|---|
| `GET /healthz` | 存活探针（进程可用即 200） |
| `GET /readyz` | 就绪探针（配置了 `DATABASE_URL`/`REDIS_URL` 时检查依赖 + 策略快照） |
| `GET /metrics` | Prometheus：`agx_gateway_http_requests_total` / `agx_gateway_http_request_duration_seconds` / `agx_gateway_active_streams` 等 |

`GATEWAY_METRICS=off` 可关 `/metrics`（默认 on）。

## gateway/hybrid/ 公私混合详解

**用途**：同一集群内部分流量走公有云 provider、部分走私有化词元池（Ollama / vLLM），复用 gateway 现有 channel relay + YAML 路由，不引入新路由引擎。

- `policies.hybrid.yaml`：4 个模型映射——`deepseek-chat`（third-party）、`moonshot-v1-8k`（private-cloud）、`local-ollama-llama3`（local）、`qwen2.5-72b-instruct`（local）；含 `default_route: third-party` + `local_route_header: x-agenticx-route`
- `channels.example.json`：4 个 channel——`cloud-deepseek-primary`（w80/p10/cn-north）、`cloud-moonshot-fallback`（w20/p20/cn-east）、`private-ollama-local`（w100/p5/on-prem）、`private-vllm-cluster`（w50/p15/on-prem）；含 `metadata.pool`（public-cloud / private-token-pool）与 `region` 字段
- `smoke-policies.yaml` + `channels.smoke.json`：冒烟用，2 个 mock channel 指向 `mock-cloud:9099`
- `smoke-runtime/quotas.json`：`{"tenants":{"default":{"monthlyTokenLimit":1000000000,"monthlyRequestLimit":1000000}}}`——冒烟配额上限极高（实质不限）
- `smoke-runtime/policy-snapshot.json`：`{"tenants":{}}`——空快照

启用方式（README）：`GATEWAY_CHANNEL_REGISTRY=on` + `GATEWAY_ADMIN_CHANNELS_FILE=/runtime/admin/channels.json`；多周期配额需额外开 `GATEWAY_REQUEST_COUNT_QUOTA=on` / `GATEWAY_TOKEN_WINDOW_QUOTA=on` / `GATEWAY_REQUEST_COUNT_BACKEND=pg`（默认关闭，升级零行为变化）。

## 诚实缺口汇总

| 项 | 现状 | 影响 |
|---|---|---|
| PG 主从复制 | `postgres-replica` 容器存在但复制参数未配（注释交客户脚本） | 开箱不自动复制，需客户侧补 `wal_level`/`primary_conninfo` |
| MySQL 生产 profile | `prod.yml` 仅 `postgresql` profile，无 `mysql` 生产 profile | 生产模板暂不支持 MySQL 后端 |
| TLS | 默认 `gateway.conf` 仅 HTTP；`gateway.tls.conf` + `certs/README.md` 提供模板与步骤，无私钥入库 | 客户自备 PEM；未切 `NGINX_CONF_FILE` 时仍明文入口 |
| 镜像 tag | compose 默认 `ENTERPRISE_IMAGE_TAG:-latest`；K8s `deployment.yaml` 仍示例 `latest` | 生产须设不可变 tag 或私有覆盖层 |
| Admin 入口 | 独立 `:8081` / `:8443`，非 `/admin/` 子路径 | 浏览器须用独立端口或构建时设 `NEXT_PUBLIC_ADMIN_CONSOLE_URL` |
| `values.example.yaml` | plain YAML，非 Helm chart | 仅作迁移参考，不能直接 `helm install` |
| HPA 自定义指标 | `agx_gateway_active_streams` 以注释给出 | 需 Prometheus Adapter 才能基于流式连接数扩缩 |
| 压测基线 | README 引用 `../../docs/perf-baselines/gateway-baseline-report.md` | 本目录不含基线数据，需另查 |

## 与 Enterprise 其他模块的关系

| 关联 | 形态 | 说明 |
|---|---|---|
| `apps/gateway` | 被部署对象 | compose / K8s 都拉此镜像 |
| `apps/web-portal` / `apps/admin-console` | 被部署对象 | `prod.yml` 中两个 Next.js 服务 |
| `plugins/moderation-*` | 运行时挂载 | compose 把 `enterprise/plugins/` 只读挂到 `/app/plugins/`；gateway 经 `policies.yaml` 扫描装载 |
| `scripts/{bootstrap,start-dev,start-dev-with-infra,reset-dev-data}.sh` | 入口脚本 | README 推荐命令路由到这里 |
| `apps/gateway/scripts/build-image.sh` | 镜像构建 | K8s 部署前置 |
| `scripts/perf/mock-upstream` + `moderation-perf` fixture | 冒烟上游 | `compose.smoke.yml` 引用 |


## 增量（8ebec3b5 → 30e57496）

- 压测/集成 compose：`docker-compose/{test,portal,portal_test,admin_test,gateway_test,nginx_test}.yml` + `load-test-runtime-env.sh`。
- `prod.yml`：补 portal 相关服务块。
- `nginx/gateway.conf`：入口小改（仍无 TLS server 块）。

## 增量（30e57496 → 22d051f5）

- **`prod.yml`**：`web-portal` 新增 **`GATEWAY_INTERNAL_TOKEN`**（`${GATEWAY_INTERNAL_TOKEN:?...}`）；服务/端口/nginx 依赖链不变（仍 `80/443` 入口、`NEXT_PUBLIC_GATEWAY_BASE: http://nginx`）。
- **`portal.yml`**（覆盖层，`web-portal` 宿主机 **3000:3000**）：同步必填 **`GATEWAY_INTERNAL_TOKEN`**；注释预留 **`PORTAL_HSTS_MAX_AGE`**（仅 HTTPS 且证书稳定后手动开启，默认不注入）。
- **`gateway_test.yml`**（覆盖层，`gateway-a` **8088:8088**、`gateway-b` **8089:8088**）：`gateway-a`/`gateway-b` 各增可选 **`GATEWAY_REMOTE_BUDGET_CONFIG_URL`**、**`GATEWAY_BUDGET_BACKEND`**（`${...:-}` 空默认，不配则走网关进程内默认）；其余 remote/internal/JWT 必填项与端口映射不变。

## 增量（22d051f5 → cebdabd5）

- **`prod.yml`**：新增可选服务 **`agent-runtime`**（profile **`managed-agents`**，镜像 `ghcr.io/agenticx/enterprise-agent-runtime:latest`）；`web-portal` / `admin-console` 补 Managed Agents 相关 env；卷 **`agent_runtime_data`**。
- **`nginx/gateway.conf`**：公网入口增加 **`/ma/v1/`** 分流（控制面 → admin-console，会话面 / Worker 长轮询 → agent-runtime；仍仅 listen 80）。

## 增量（cebdabd5 → cd5471bb）

- **Admin 独立端口**：移除同源 **`/admin/`** 反代；`gateway.conf` 为 Portal `:80` + Admin `:8081`；路由迁入 **`nginx/includes/{portal,admin}-locations.conf`**。
- **`nginx/gateway.tls.conf`（新增）**：HTTPS Portal **`:443`**、Admin **`:8443`**，HTTP 跳转 + HSTS；`nginx/certs/{README.md,.gitignore}` 约定 PEM 与防误提交。
- **`prod.yml` / `test.yml`**：`NGINX_CONF_FILE`、四套 **`NGINX_*_PORT`**、挂 **`includes/`**；镜像改为 **`ENTERPRISE_IMAGE_PREFIX` / `ENTERPRISE_IMAGE_TAG`**；`web-portal` 默认 **`GATEWAY_COMPLETIONS_URL`**；必填 **`AGX_PROVIDER_SECRET_KEY`**、**`SSO_PROVIDER_SECRET_KEY`**、`ADMIN_CONSOLE_SESSION_SECRET`、`DEFAULT_TENANT_ID`；admin 补 **`GATEWAY_BASE_URL`** / **`GATEWAY_INTERNAL_BASE_URL`**、`AUTH_COOKIE_SECURE`。
- **`README.md`**：容器内网关寻址、`NEXT_PUBLIC_*` 构建期约束、TLS 启用步骤、GHCR 默认前缀与 Provider/SSO 密钥说明。

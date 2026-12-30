# Enterprise Deploy Notes (Hechuang)

## Production Template

- `docker-compose/dev.yml`：开发期基础依赖（Postgres + Redis）。
- `docker-compose/prod.yml`：生产模板（Nginx 入口 + 双网关 + 前后台 + PostgreSQL 主从 + Redis）。
- `docker-compose/prod.ecloud.yml`：移动云私有镜像仓库覆盖层（只改 `image`，与 `prod.yml` 叠加使用）。
- `docker-compose/prod.aliyun.yml`：国内/阿里云镜像覆盖层（只改 `image`，与 `prod.yml` 叠加使用）。
- `nginx/gateway.conf`：默认 HTTP 入口反向代理模板（Portal/Gateway 走 `:80`，Admin Console 走独立端口 `:8081`，避免与 Portal 的 `/_next/*` 静态资源冲突）。
- `nginx/gateway.tls.conf`：HTTPS/TLS 入口模板（Portal/Gateway `:443` + Admin Console `:8443`，HTTP `:80`/`:8081` 自动跳转 HTTPS），配合 `nginx/certs/` 使用（详见 `nginx/certs/README.md`）。
- `nginx/includes/`：Portal 与 Admin Console 公共路由片段（由 `gateway.conf` 与 `gateway.tls.conf` 复用）。
- `nginx/certs/`：TLS 证书挂载目录（含 `.gitignore` 防止误提交私钥，详见 `nginx/certs/README.md`）。
- `config/policies.yaml`：网关策略包装载清单（生产可按客户策略扩展）。
- `gateway/`：K8s Deployment / Service / HPA、混合部署样例与 compose 冒烟（见 `gateway/README.md`）。

## Usage

启动前在 shell 中设置强口令的 `ADMIN_CONSOLE_LOGIN_PASSWORD`（勿写入仓库），再执行：

```bash
cd enterprise/deploy/docker-compose
POSTGRES_PASSWORD=replace-me \
ADMIN_CONSOLE_LOGIN_PASSWORD=replace-me \
AGX_PROVIDER_SECRET_KEY=replace-me \
SSO_PROVIDER_SECRET_KEY=replace-me \
JWT_PUBLIC_KEY="$(cat /path/to/jwt.pub)" \
JWT_PRIVATE_KEY="$(cat /path/to/jwt.key)" \
DATABASE_URL="postgresql://agenticx:replace-me@postgres-primary:5432/agenticx?sslmode=disable" \
docker compose -f prod.yml --profile postgresql up -d
```

（`prod.yml` 会通过 `${ADMIN_CONSOLE_LOGIN_PASSWORD?...}` / `${DATABASE_URL?...}` / `${AGX_PROVIDER_SECRET_KEY?...}` / `${SSO_PROVIDER_SECRET_KEY?...}` 强制要求相关变量已导出；内置 Postgres 需加 `--profile postgresql`。`AGX_PROVIDER_SECRET_KEY` 用于加密模型厂商 API Key、`SSO_PROVIDER_SECRET_KEY` 用于加密 SSO client_secret，生产环境缺失任一都会直接启动失败；两者须分别生成强随机值（如各自执行 `openssl rand -hex 32`），勿复用同一值、勿写入仓库。首次部署全新 PostgreSQL 时，起栈前须先执行一次 `db-migrate` 建表（见下「离线部署包」节中的气隙证明序列，普通在线部署同理在 `up` 前执行），否则 gateway 会因策略快照查询落空表拒绝启动。）

### 容器部署的两个坑（每套环境都要确认）

1. **web-portal 调网关不能用 `127.0.0.1`。** `127.0.0.1` 在容器内指向容器自己，网关根本不在那儿。`prod.yml` 已默认 `GATEWAY_COMPLETIONS_URL=http://gateway-a:8088/v1/chat/completions`；网关不在同一 compose 网络时，改成实际可达的内网地址。缺失时聊天会报 `Gateway 不可用：connect http://127.0.0.1:8088/v1/chat/completions: fetch failed`。
2. **`NEXT_PUBLIC_*` 是构建期内联，运行期改环境变量不生效。** 生产构建必须按实际对外地址传参，否则前端会回落到 `127.0.0.1` / `localhost`：

```bash
docker build -f apps/Dockerfile.next \
  --build-arg APP_NAME=admin-console \
  --build-arg APP_PACKAGE=@agenticx/app-admin-console \
  --build-arg APP_PORT=3001 \
  --build-arg NEXT_PUBLIC_GATEWAY_PUBLIC_BASE_URL=https://<网关对外域名> \
  -t <registry>/enterprise-admin-console:<tag> .
```

`NEXT_PUBLIC_ADMIN_CONSOLE_URL` 默认留空：浏览器侧从 Portal 点击管理后台入口时，会按当前协议和主机自动推导独立端口（HTTP → `:8081`，HTTPS → `:8443`，本地开发 `:3000` → `:3001`）；如生产环境为管理后台配置了独立子域（如 `https://admin.example.com`），可在构建 `web-portal` 镜像时显式传入 `--build-arg NEXT_PUBLIC_ADMIN_CONSOLE_URL=https://admin.example.com`。

### 入口端口、TLS 与镜像发布

1. **Admin Console 独立入口**：`admin-console` 不再挂载于同源 `/admin/`（Next.js 绝对路径 `/_next/*` 会与 `web-portal` 冲突）。默认端口：
   - HTTP（`gateway.conf`）：Portal/Gateway `:80`，Admin Console `:8081`（可通过 `NGINX_HTTP_PORT` / `NGINX_ADMIN_HTTP_PORT` 覆写）。
   - HTTPS（`gateway.tls.conf`）：Portal/Gateway `:443`，Admin Console `:8443`（可通过 `NGINX_HTTPS_PORT` / `NGINX_ADMIN_HTTPS_PORT` 覆写）。
2. **启用 TLS**：将 `fullchain.pem` 与 `privkey.pem` 放入 `enterprise/deploy/nginx/certs/`（详见 `nginx/certs/README.md`），启动时指定：
   ```bash
   NGINX_CONF_FILE=../nginx/gateway.tls.conf \
   AUTH_COOKIE_SECURE=true \
   docker compose -f prod.yml --profile postgresql up -d
   ```
3. **默认镜像与发布流水线**：`prod.yml` 默认拉取 `${ENTERPRISE_IMAGE_PREFIX:-ghcr.io/demondamon}/enterprise-{gateway,web-portal,admin-console,agent-runtime}:${ENTERPRISE_IMAGE_TAG:-latest}`，由 `.github/workflows/enterprise-images.yml` 在 `main` 变更、发布 Release 或手动触发时自动构建并推送至 GHCR。若希望匿名免登录拉取，仓库管理员需在 GitHub Packages 中将对应镜像包可见性设为 Public；私有/自定义镜像仓库只需覆盖 `ENTERPRISE_IMAGE_PREFIX` 与 `ENTERPRISE_IMAGE_TAG`。

改完环境变量必须重建容器（`docker compose up -d --force-recreate web-portal`），`restart` 不会重新读取。

3. **依赖 lockfile 不入库与版本不可复现风险。** `enterprise/pnpm-lock.yaml` 按 `enterprise/.gitignore` 策略不入库（避免开源仓被本地私有扩展目录污染），因此 `enterprise/apps/Dockerfile.next` 使用 `pnpm install --no-frozen-lockfile`。不同时间点重新执行 `docker build` 可能解析到不同的依赖小版本；生产交付请始终以已构建并固化 digest 的镜像为准，如需源码级完全可复现构建，可在私有交付分支提交锁定后的 `pnpm-lock.yaml` 并将 Dockerfile 改回 `--frozen-lockfile`。

## 移动云私有镜像仓库生产部署

移动云部署优先使用移动云控制台提供的私有镜像仓库访问地址，避免运行时依赖 Docker Hub、GHCR、公共代理或跨云 ACR。`prod.ecloud.yml` 不内置任何猜测的域名：不同地域、网络类型或交付环境的地址可能不同，必须从当前移动云项目的控制台复制实际 Registry 域名。

### 1. 准备仓库并登录

在移动云控制台创建 namespace，以及 `nginx`、`redis`、`postgres`、`enterprise-gateway`、`enterprise-web-portal`、`enterprise-admin-console` 六个仓库。部署主机与镜像仓库网络可达时，优先选择控制台提供的内网/专网访问地址。

```bash
# 以下值必须从移动云控制台复制，不要照抄示例域名。
export ECLOUD_REGISTRY_HOST="COPY_ACTUAL_REGISTRY_HOST_FROM_CONSOLE"
export ECLOUD_NAMESPACE=agenticx
export ECLOUD_IMAGE_PREFIX="$ECLOUD_REGISTRY_HOST/$ECLOUD_NAMESPACE"
export ECLOUD_REGISTRY_USERNAME="COPY_ACTUAL_USERNAME_FROM_CONSOLE"

read -rsp "Registry password: " ECLOUD_REGISTRY_PASSWORD
echo
printf '%s' "$ECLOUD_REGISTRY_PASSWORD" \
  | docker login --username "$ECLOUD_REGISTRY_USERNAME" \
      --password-stdin "$ECLOUD_REGISTRY_HOST"
unset ECLOUD_REGISTRY_PASSWORD
```

登录域名必须与后续镜像地址中的域名完全一致。生产部署账号只授予镜像拉取权限；同步镜像使用独立的推送账号。

### 2. 将全部镜像同步到移动云

在能同时访问 Docker Hub、GHCR 和移动云镜像仓库的受控机器执行。目标 tag 使用唯一发布版本，禁止 `latest`：

```bash
export NGINX_IMAGE_TAG=1.27-alpine-20260716
export REDIS_IMAGE_TAG=7-alpine-20260716
export POSTGRES_IMAGE_TAG=16-alpine-20260716
export SOURCE_IMAGE_PREFIX="${SOURCE_IMAGE_PREFIX:-ghcr.io/demondamon}"
export SOURCE_ENTERPRISE_IMAGE_TAG="published-source-tag"
export ENTERPRISE_IMAGE_TAG="2026.07.16-gitsha"

mirror_to_ecloud() {
  source_image="$1"
  target_repo="$2"
  target_tag="$3"
  target_image="$ECLOUD_IMAGE_PREFIX/$target_repo:$target_tag"

  docker pull "$source_image"
  docker tag "$source_image" "$target_image"
  docker push "$target_image"
}

mirror_to_ecloud nginx:1.27-alpine nginx "$NGINX_IMAGE_TAG"
mirror_to_ecloud redis:7-alpine redis "$REDIS_IMAGE_TAG"
mirror_to_ecloud postgres:16-alpine postgres "$POSTGRES_IMAGE_TAG"
mirror_to_ecloud "$SOURCE_IMAGE_PREFIX/enterprise-gateway:$SOURCE_ENTERPRISE_IMAGE_TAG" \
  enterprise-gateway "$ENTERPRISE_IMAGE_TAG"
mirror_to_ecloud "$SOURCE_IMAGE_PREFIX/enterprise-web-portal:$SOURCE_ENTERPRISE_IMAGE_TAG" \
  enterprise-web-portal "$ENTERPRISE_IMAGE_TAG"
mirror_to_ecloud "$SOURCE_IMAGE_PREFIX/enterprise-admin-console:$SOURCE_ENTERPRISE_IMAGE_TAG" \
  enterprise-admin-console "$ENTERPRISE_IMAGE_TAG"
```

若 GHCR 仓库不是公开仓库，同步前需用具备 `read:packages` 权限的凭证执行 `docker login ghcr.io`。同步后应记录目标镜像 digest，供发布审计和回滚核对。

### 3. 准备部署环境变量

在仓库外创建 `/etc/agenticx/prod.ecloud.env` 并设置 `600` 权限：

```dotenv
ECLOUD_IMAGE_PREFIX=COPY_ACTUAL_REGISTRY_HOST_FROM_CONSOLE/agenticx
NGINX_IMAGE_TAG=1.27-alpine-20260716
REDIS_IMAGE_TAG=7-alpine-20260716
POSTGRES_IMAGE_TAG=16-alpine-20260716
ENTERPRISE_IMAGE_TAG=2026.07.16-gitsha

POSTGRES_PASSWORD=REPLACE_WITH_STRONG_PASSWORD
ADMIN_CONSOLE_LOGIN_PASSWORD=REPLACE_WITH_STRONG_PASSWORD
AGX_PROVIDER_SECRET_KEY=REPLACE_WITH_STRONG_RANDOM_SECRET
SSO_PROVIDER_SECRET_KEY=REPLACE_WITH_STRONG_RANDOM_SECRET
DATABASE_URL=postgresql://agenticx:REPLACE_WITH_URL_ENCODED_PASSWORD@postgres-primary:5432/agenticx?sslmode=disable
```

```bash
sudo chown root:root /etc/agenticx/prod.ecloud.env
sudo chmod 600 /etc/agenticx/prod.ecloud.env

export JWT_PUBLIC_KEY="$(cat /secure/path/jwt.pub)"
export JWT_PRIVATE_KEY="$(cat /secure/path/jwt.key)"
```

### 4. 校验、拉取并启动

```bash
cd enterprise/deploy/docker-compose

# 输出的 8 行镜像必须全部以实际 ECLOUD_IMAGE_PREFIX 开头，且不能出现 latest。
docker compose --env-file /etc/agenticx/prod.ecloud.env \
  -f prod.yml -f prod.ecloud.yml --profile postgresql config --images

docker compose --env-file /etc/agenticx/prod.ecloud.env \
  -f prod.yml -f prod.ecloud.yml --profile postgresql pull

docker compose --env-file /etc/agenticx/prod.ecloud.env \
  -f prod.yml -f prod.ecloud.yml --profile postgresql up -d

docker compose --env-file /etc/agenticx/prod.ecloud.env \
  -f prod.yml -f prod.ecloud.yml --profile postgresql ps
curl --fail http://127.0.0.1/healthz
```

排障要点：

- `ECLOUD_IMAGE_PREFIX is required`：确认每条命令都带同一个 `--env-file`。
- `unauthorized`：确认登录域名与镜像域名一致，并检查部署账号的拉取权限。
- `i/o timeout`：核对移动云仓库访问地址、部署主机网络和访问控制，不要静默回退公共代理。
- `manifest unknown`：目标仓库或 tag 尚未同步，或者同步到了其他地域/namespace。
- 当前 `prod.yml` 仅定义 PostgreSQL profile；以后生产模板加入 MySQL 服务时，`prod.ecloud.yml` 还需同步增加 MySQL 镜像覆盖，现阶段不能只靠 override 凭空启用 MySQL。

## 阿里云 ACR 生产部署

直连 Docker Hub 或 GHCR 在国内机房可能超时。生产环境不依赖公共代理：先把全部基础镜像和业务镜像同步到私有 ACR，再将 `prod.aliyun.yml` 与 `prod.yml` 叠加使用。

### 1. 准备 ACR

1. 从 ACR 控制台复制部署网络对应的实际访问域名。企业版公网域名通常形如 `<instance>-registry.cn-hangzhou.cr.aliyuncs.com`；VPC 部署必须使用控制台提供的专有网络域名，不要根据示例猜测。
2. 创建 namespace，以及 `nginx`、`redis`、`postgres`、`enterprise-gateway`、`enterprise-web-portal`、`enterprise-admin-console` 六个仓库。
3. 对仓库开启镜像版本不可变，并为部署账号配置最小只读权限和网络白名单。
4. 在部署主机登录 ACR。登录域名必须和后续拉取使用的域名一致：

```bash
export ALIYUN_ACR_HOST="your-instance-registry.cn-hangzhou.cr.aliyuncs.com"
export ALIYUN_ACR_NAMESPACE=agenticx
export ALIYUN_ACR_PREFIX="$ALIYUN_ACR_HOST/$ALIYUN_ACR_NAMESPACE"
export ALIYUN_ACR_USERNAME="your-ram-user@your-account-alias"

read -rsp "ACR password: " ALIYUN_ACR_PASSWORD
echo
printf '%s' "$ALIYUN_ACR_PASSWORD" \
  | docker login --username "$ALIYUN_ACR_USERNAME" --password-stdin "$ALIYUN_ACR_HOST"
unset ALIYUN_ACR_PASSWORD
```

### 2. 同步并固化镜像

在能够访问 Docker Hub、GHCR 和 ACR 的受控机器执行。目标 tag 必须是唯一发布版本，禁止使用 `latest`；同步完成后记录 ACR 返回的 digest。

```bash
export NGINX_IMAGE_TAG=1.27-alpine-20260716
export REDIS_IMAGE_TAG=7-alpine-20260716
export POSTGRES_IMAGE_TAG=16-alpine-20260716
export SOURCE_IMAGE_PREFIX="${SOURCE_IMAGE_PREFIX:-ghcr.io/demondamon}"
export SOURCE_ENTERPRISE_IMAGE_TAG="published-source-tag"
export ENTERPRISE_IMAGE_TAG="2026.07.16-gitsha"

mirror_image() {
  source_image="$1"
  target_repo="$2"
  target_tag="$3"
  target_image="$ALIYUN_ACR_PREFIX/$target_repo:$target_tag"

  docker pull "$source_image"
  docker tag "$source_image" "$target_image"
  docker push "$target_image"
}

mirror_image nginx:1.27-alpine nginx "$NGINX_IMAGE_TAG"
mirror_image redis:7-alpine redis "$REDIS_IMAGE_TAG"
mirror_image postgres:16-alpine postgres "$POSTGRES_IMAGE_TAG"
mirror_image "$SOURCE_IMAGE_PREFIX/enterprise-gateway:$SOURCE_ENTERPRISE_IMAGE_TAG" \
  enterprise-gateway "$ENTERPRISE_IMAGE_TAG"
mirror_image "$SOURCE_IMAGE_PREFIX/enterprise-web-portal:$SOURCE_ENTERPRISE_IMAGE_TAG" \
  enterprise-web-portal "$ENTERPRISE_IMAGE_TAG"
mirror_image "$SOURCE_IMAGE_PREFIX/enterprise-admin-console:$SOURCE_ENTERPRISE_IMAGE_TAG" \
  enterprise-admin-console "$ENTERPRISE_IMAGE_TAG"
```

如果 GHCR 仓库不是公开仓库，同步前还需用具备 `read:packages` 权限的凭证执行 `docker login ghcr.io`。

### 3. 准备生产环境变量

在仓库外创建 `/etc/agenticx/prod.env`，权限设为 `600`。以下变量均为必填；数据库密码中的 URL 特殊字符必须进行百分号编码：

```dotenv
ALIYUN_ACR_PREFIX=your-instance-registry.cn-hangzhou.cr.aliyuncs.com/agenticx
NGINX_IMAGE_TAG=1.27-alpine-20260716
REDIS_IMAGE_TAG=7-alpine-20260716
POSTGRES_IMAGE_TAG=16-alpine-20260716
ENTERPRISE_IMAGE_TAG=2026.07.16-gitsha

POSTGRES_PASSWORD=REPLACE_WITH_STRONG_PASSWORD
ADMIN_CONSOLE_LOGIN_PASSWORD=REPLACE_WITH_STRONG_PASSWORD
AGX_PROVIDER_SECRET_KEY=REPLACE_WITH_STRONG_RANDOM_SECRET
SSO_PROVIDER_SECRET_KEY=REPLACE_WITH_STRONG_RANDOM_SECRET
DATABASE_URL=postgresql://agenticx:REPLACE_WITH_URL_ENCODED_PASSWORD@postgres-primary:5432/agenticx?sslmode=disable
```

```bash
sudo chown root:root /etc/agenticx/prod.env
sudo chmod 600 /etc/agenticx/prod.env
```

JWT PEM 保持从受控文件读取，避免写入仓库：

```bash
export JWT_PUBLIC_KEY="$(cat /secure/path/jwt.pub)"
export JWT_PRIVATE_KEY="$(cat /secure/path/jwt.key)"
```

### 4. 校验、拉取并启动

每条 Compose 命令都显式传同一个 `--env-file`，避免 `pull` 与 `up` 使用不同环境变量：

```bash
cd enterprise/deploy/docker-compose

# 输出必须全部以实际 ALIYUN_ACR_PREFIX 开头，且不能出现 latest。
docker compose --env-file /etc/agenticx/prod.env \
  -f prod.yml -f prod.aliyun.yml --profile postgresql config --images

docker compose --env-file /etc/agenticx/prod.env \
  -f prod.yml -f prod.aliyun.yml --profile postgresql pull

docker compose --env-file /etc/agenticx/prod.env \
  -f prod.yml -f prod.aliyun.yml --profile postgresql up -d
```

启动后至少检查：

```bash
docker compose --env-file /etc/agenticx/prod.env \
  -f prod.yml -f prod.aliyun.yml --profile postgresql ps
curl --fail http://127.0.0.1/healthz
```

### 排障

- `ALIYUN_ACR_PREFIX is required` 或 tag 变量缺失：确认每条命令都带 `--env-file /etc/agenticx/prod.env`。
- `unauthorized`：确认已 `docker login`，登录域名与 `ALIYUN_ACR_PREFIX` 的域名完全一致，并检查 RAM 权限。
- `i/o timeout`：检查部署主机到 ACR 域名的网络、VPC 访问控制和公网/VPC 白名单；该覆盖文件不会回退到 Docker Hub、GHCR 或公共代理。
- `manifest unknown`：目标仓库或目标 tag 尚未同步，或同步到了另一个地域/namespace。
- `--profile mysql`：当前 `prod.yml` 只有 `postgresql` profile；MySQL 生产 profile 尚未并入该模板。

## 离线部署包（ED-129）

断网/无外网环境只能安装已授权导出的离线包。离线检查器 `offline/check_offline_bundle.py` 只做本地文件核对：以仓库真实 `prod.yml` 为准冻结应携带的镜像与文件闭包，核对清单中的镜像引用、tar 文件、文件条目、sha256 与大小是否完整且无凭据混入。检查器退出 0 只代表清单结论通过（`manifest_status: passed`）；输出恒含 `onsite_install_status: blocked-not-verified-on-airgap-machine`，清单齐不等于断网装成——真实断网机器上的导入与起栈必须现场取证，未取证前结论上限为 blocked。

### 包布局

包根目录保持与仓库一致的相对布局，不许压扁（compose 的 `../` 挂载在现场须能原样指向）：

- 包根：`manifest.json`（清单，见下模板）、`images/*.tar`（镜像 tar，一个条目一个文件）。
- 五项必填文件按仓库相对路径保存：`enterprise/deploy/docker-compose/prod.yml`、`enterprise/deploy/nginx/gateway.conf`、`enterprise/deploy/nginx/includes/admin-locations.conf`、`enterprise/deploy/nginx/includes/portal-locations.conf`、`enterprise/deploy/config/policies.yaml`；允许出现的可选文件只有 `enterprise/deploy/nginx/gateway.tls.conf`。
- `enterprise/plugins/` 整树随包携带（至少含基线插件 `enterprise/plugins/moderation-pii-baseline/manifest.yaml`）。
- 凭据禁入：任一路径段为 `certs`、以 `.pem`/`.key` 结尾、或基名为 `.env`/`.env.*` 的条目一律整包失败——证书与环境变量文件只能在断网现场生成，绝不入包；包内出现即整包作废重导。

清单模板（脱敏抄本，字段名定死；`<64位小写十六进制>` 以导出机器 `sha256sum` 取值手工填入）：

```json
{
  "bundle_ref": "ed129-offline-bundle-01",
  "source": "authorized-export",
  "commit": "<导出所用完整提交 SHA，40 位小写十六进制>",
  "created_at": "2026-12-15T08:00:00+08:00",
  "provenance": {
    "exporter_ref": "ed129-authorized-exporter-01",
    "register_ref": "ed129-bundle-register-01"
  },
  "enterprise_image_prefix": "ghcr.io/demondamon",
  "enterprise_image_tag": "2026.07.16-gitsha",
  "agent_runtime_included": true,
  "entries": [
    {"kind": "image", "ref": "ghcr.io/demondamon/enterprise-gateway:2026.07.16-gitsha",
     "path": "images/enterprise-gateway.tar", "sha256": "<64位小写十六进制>", "size_bytes": 12345},
    {"kind": "file", "path": "enterprise/deploy/docker-compose/prod.yml",
     "sha256": "<64位小写十六进制>", "size_bytes": 6789}
  ]
}
```

`enterprise_image_tag` 必须钉死、禁止 `latest`；`agent_runtime_included` 为清单必填布尔，由导出操作者当场选定（D1）：`true` 时离线包携带 `enterprise-agent-runtime` 镜像（共 7 个 distinct 镜像），`false` 时不携带（共 6 个）、且断网现场禁止启用 `managed-agents` profile。

### 导出侧步骤（在线机器）

1. 按 `prod.yml` 导出要求集合逐个拉取镜像并保存为条目声明的 tar 路径；企业族镜像在导出机器上改写为清单前缀加钉死标签后重新保存（标签改写只能在导出机器完成，断网侧不做任何 retag），基础镜像（nginx/postgres/redis）保持模板中的钉版本原始引用：

   ```bash
   docker pull <要求引用>
   docker tag <源引用> <清单 enterprise_image_prefix>/<仓库名>:<清单 enterprise_image_tag>
   docker save -o images/<仓库名>.tar <清单 ref>
   sha256sum images/<仓库名>.tar
   ```

2. 五项必填文件与 `enterprise/plugins/` 整树按相对路径原样复制入包；逐文件以 `sha256sum` 取值手工填写清单（`commit` 填导出所用完整提交 SHA，`agent_runtime_included` 当场定死）。
3. 出门前在导出机器先跑检查器自验，清单结论非 passed 的包不得出门：

   ```bash
   python3.12 enterprise/deploy/offline/check_offline_bundle.py \
     --bundle-dir "<离线包目录>" --expected-commit "$(git rev-parse HEAD)"
   ```

### 断网侧顺序（现场执行，检查器不验）

1. 先离线核 sha：按清单逐项与包内文件比对（系统自带 `sha256sum -c` 形态），任一不符停手回查包完整性。
2. 再逐个导入条目的 tar（在包根执行，逐条目重复）：`docker load -i images/<仓库名>.tar`。
3. 把清单的 `enterprise_image_prefix`/`enterprise_image_tag` 写入现场 env 文件（`ENTERPRISE_IMAGE_PREFIX`/`ENTERPRISE_IMAGE_TAG`），证书、env 文件与 JWT 密钥全部现场生成，然后起栈：

   ```bash
   cd enterprise/deploy/docker-compose
   docker compose -f prod.yml --profile postgresql up -d
   ```

   `agent_runtime_included` 为 `true` 时另加 `--profile managed-agents`；为 `false` 时禁止启用该 profile。

4. 全程禁止 `pull` 与 `build` 子命令：缺镜像立即停手回查包完整性，不许联网补拉。

### 未决面（未决前均不在断网操作范围内）

- D2 K8s 离线路径（逐节点预拉 vs 内网镜像中转、镜像引用以谁为准）未决，K8s 离线安装整项 blocked，本节只覆盖 compose 路径。
- D3 桌面安装器（DMG/NSIS）归 WT03 制品决策，不得当作企业服务端离线包交付，清单不收桌面制品条目。
- D4 清单生成脚本未立项：清单一律按上模板手工填写（`sha256sum` 取值），检查器只验不生成。

### 气隙安装证明（ED-129 跟进）

本机模拟序列只证明「无注册表、无公网出口（容器侧）条件下可装」，分段记账：`assembly`（真包组装加检查器清单结论）、`simulated_install`（`docker load` 加全新库建表加 internal 网络起栈加探活）、`true_airgap=blocked`（真断网机取证未做，恒为此值）、`sheet=yellow`（本切片恒为此值）。检查器输出的 `onsite_install_status` 仍恒为 `blocked-not-verified-on-airgap-machine`，模拟结论只进分段记录、不回写检查器。包目录固定 `/tmp/ed129-airgap-bundle/`，现场 env 固定 `/tmp/ed129-airgap.env`（权限 `600`，只住 `/tmp`）；证据落 `.rdflow/local/enterprise-delivery/ED-129/<完整提交SHA>/`，密钥值不入证据。

前置闸（任一不过即停并记 `assembly=blocked` 点名引用，禁止跳过、禁止 prune 换空间）：

1. 容器名与端口未被既有容器占用：人工核对 8 个 `agenticx-*-prod` 容器名名单，并即时复核宿主机端口 `80`/`443`/`8081`/`8443` 空闲；端口被占用即记 blocked，禁止杀他人进程。
2. 远程清单可达性先行核验（先于任何 pull）：对清单钉死标签（禁止 `latest`，标签由 `prod.yml` 模板的 `ENTERPRISE_IMAGE_PREFIX`/`ENTERPRISE_IMAGE_TAG` 求值导出）的企业三镜像逐个执行 `docker manifest inspect <ref>`；任一不可达即停在组装阶段并记确切引用，不许替换标签。
3. 本地库存只读探测与磁盘闸：先运行库存脚本，再按闸公式核算：

   ```bash
   python3.12 enterprise/deploy/offline/inventory_local_images.py \
     --prefix ghcr.io/demondamon --tag <钉死标签>
   ```

   磁盘闸：`sum(docker image inspect 实测大小) × 2 ≤ df 可用空间 × 70%`（组装时 tar 副本与守护进程镜像并存，峰值约 2 倍镜像总量）。任一镜像大小未知（尚未 pull 入账）闸结论为假，不得放行组包；pull 后逐个 `inspect` 复算全绿才继续。

导出侧组装（在线机器，只此阶段允许 pull）：按库存脚本的 `required` 集合逐个 pull，基础三镜像保持模板原引用，企业三镜像从已发布源标签 retag 到清单前缀加钉死标签后 `docker save` 至 `images/<仓库名>.tar`；五项必填文件与 `enterprise/plugins/` 整树按仓库相对路径复制入包，逐文件 `sha256sum` 手工填 `manifest.json`（`commit` 为当时 HEAD、`agent_runtime_included=false`、标签非 `latest`）。随后闸 A：检查器对真包须退出 0 且 `manifest_status: passed`：

```bash
python3.12 enterprise/deploy/offline/check_offline_bundle.py \
  --bundle-dir /tmp/ed129-airgap-bundle --expected-commit "$(git rev-parse HEAD)"
```

断网模拟侧（禁止 `pull`/`build`，镜像只许来自 `load`）：逐个 `docker load -i images/*.tar`（同标签已存在时 `load` 覆盖标签，属预期行为，须在证据中报备）；现场 env 全部必填项（以 `prod.yml` 的 `:?` 变量为准，如 `POSTGRES_PASSWORD`、`DATABASE_URL`、`DEFAULT_TENANT_ID`、`GATEWAY_INTERNAL_TOKEN`、`AGX_PROVIDER_SECRET_KEY`、`SSO_PROVIDER_SECRET_KEY`、`ADMIN_CONSOLE_LOGIN_PASSWORD`、`ADMIN_CONSOLE_SESSION_SECRET`）用 `openssl rand -hex 32` 现场生成、各自独立且密码做 URL 编码，JWT 密钥对现场生成；`ENTERPRISE_IMAGE_PREFIX`/`ENTERPRISE_IMAGE_TAG` 与清单一致。起栈前再次复核端口 `80`/`443`/`8081`/`8443` 空闲，冲突即记 blocked。全新 PostgreSQL 卷上必须在起栈前执行一次建表（模板自带的一次性 `db-migrate` 服务，用已导入的 postgres 镜像按 drizzle journal 顺序应用 `enterprise/packages/db-schema/drizzle` 的 SQL，脚本为 `offline/run_db_migrations.sh`，重复执行自动跳过；离线包须携带该 drizzle 目录与脚本，见导出侧组装）：

   ```bash
   docker compose -p ed129airgap --env-file /tmp/ed129-airgap.env \
     -f prod.yml -f ../offline/compose.airgap.yml \
     --profile postgresql --profile migrate run --rm db-migrate
   ```

叠加覆盖层 `offline/compose.airgap.yml`（全部 8 个生产服务与一次性 `db-migrate` 服务均 `pull_policy: never`、`agenticx-backbone` 网络 `internal: true`，不叠加任何云覆盖层）：

```bash
cd enterprise/deploy/docker-compose
docker compose -p ed129airgap --env-file /tmp/ed129-airgap.env \
  -f prod.yml -f ../offline/compose.airgap.yml --profile postgresql \
  config --images
docker compose -p ed129airgap --env-file /tmp/ed129-airgap.env \
  -f prod.yml -f ../offline/compose.airgap.yml --profile postgresql up -d
```

探活闸 B（全绿才许 `simulated_install=passed`）：`config --images` 输出集合与要求集合（6 引用）逐字相等；8 个 `postgresql` profile 服务全部 Running（`postgres-primary` 为 Healthy，`postgres-replica` 只要求 Running）；`agenticx-backbone` 网络 `Internal` 为真；`curl --fail http://127.0.0.1/healthz` 返回 200；`docker exec agenticx-postgres-primary pg_isready -U agenticx -d agenticx` 输出 accepting connections；模拟阶段 transcript 中 `pull`/`build` 子命令零出现。amd64-only 企业镜像在 arm64 机器上靠 emulation 运行，起栈与探活超时须放宽；超时或起不来记 `simulated_install=blocked` 并点名镜像，不许换架构镜像冒充。任一断言不符按分段记 `failed`（断言不符）或 `blocked`（环境项缺失）并点名服务与端点后停工回报。

拆栈（证据落盘确认后执行；包与 env 在验收人确认前保留在 `/tmp`）：只拆本切片自起项目，禁止全局 prune、禁止动他人容器与卷：

```bash
docker compose -p ed129airgap --env-file /tmp/ed129-airgap.env \
  -f prod.yml -f ../offline/compose.airgap.yml --profile postgresql down -v
```

## Local Development Startup Order

推荐顺序（本地开发）：

1. 先起中间件：Postgres + Redis（Docker）
2. 再起应用：gateway + web-portal + admin-console（脚本）

一条命令（推荐）：

```bash
cd enterprise
bash scripts/start-dev-with-infra.sh
```

常用变体：

```bash
# 仅起中间件
bash scripts/start-dev-with-infra.sh --infra-only

# 中间件已起，仅起应用
bash scripts/start-dev-with-infra.sh --skip-infra --ui=stream

# 同时拉起 customers/*
bash scripts/start-dev-with-infra.sh --all

# 关闭中间件
bash scripts/start-dev-with-infra.sh --down
```

## Reset Local Dev Data

当前后台 metering 与前台聊天历史对不上时，可用一键重置脚本回到干净基线。

```bash
cd enterprise

# 交互确认后清空（聊天历史 + 用量记录）
bash scripts/reset-dev-data.sh

# 无确认直接清空
bash scripts/reset-dev-data.sh --yes

# 清空后回填默认租户/用户种子
bash scripts/reset-dev-data.sh --with-seed --yes
```

会清空的数据：

- PostgreSQL：`chat_messages`、`chat_sessions`、`usage_records`
- 本地文件：`apps/gateway/.runtime/usage.jsonl`、`apps/gateway/.runtime/gateway/quota-usage.json`

## Managed Agents 入口

默认 `nginx/includes/portal-locations.conf` 把 `/ma/v1` 转到网关。网关用 API 令牌判权，按用户、部门、Agent 做每分钟次数和并发上限，再按路径转到运行时或管理台。运行时仍是单副本，本期不宣称 Agent 层高可用。

网关环境变量：

- `GATEWAY_MA_RUNTIME_URL`：运行时根地址，compose 默认 `http://agent-runtime:8092`
- `GATEWAY_MA_ADMIN_URL`：管理台根地址，compose 默认 `http://admin-console:3001`
- `GATEWAY_MA_PROXY`：`off` 时网关对 `/ma/v1` 返回 404；缺省开启
- `GATEWAY_MA_PROXY_TIMEOUT`：`/ma/v1` 请求超时，缺省 `60m`

路径分流：`/ma/v1/environments/{id}/work/*` 与 `/ma/v1/work/*` 以及会话面到运行时；`agents`、`environments`、`vaults`、`memory_stores`、`schedules`、`channels`、`webhooks` 改写到管理台 `/api/ma/v1/*`。上游地址为空时该组路由返回 503，不会改转到其它主机。

切回直连：

1. 编辑 `nginx/includes/portal-locations.conf`，把「MA 入口：网关」三段换成 `include /etc/nginx/includes/portal-locations-ma-direct.conf;`
2. 对入口进程 reload
3. 已建立的连接继续走旧上游，直到客户端断开；只有 reload 之后的新连接走直连。运行时会话状态不因入口切换而迁移

再切回网关：恢复默认三段并 reload。若入口仍指向网关，不要只把 `GATEWAY_MA_PROXY` 设为 `off`，否则新请求会得到 404。

## Important

- `prod.yml` 为模板，不直接承诺客户侧最终网络拓扑；上云前按客户 VPC、WAF、证书体系做二次适配。
- 阿里云部署须先将全部镜像同步到私有 ACR，再叠加 `prod.aliyun.yml`；不要改 `prod.yml` 本体（见上文「阿里云 ACR 生产部署」）。
- `config/policies.yaml` 是 Gateway 配置片段，默认挂载 `/app/plugins/moderation-*/manifest.yaml`；Admin 策略启停与额度配置写入共享 `/runtime/admin`。
- Gateway 新增 `GATEWAY_POLICY_SNAPSHOT_FILE=/runtime/admin/policy-snapshot.json`：
  - 优先加载 PG 发布生成的快照文件；
  - 若快照不存在，则回退到 `config/policies.yaml + GATEWAY_POLICY_OVERRIDE_FILE`；
  - `GATEWAY_POLICY_OVERRIDE_FILE` 仅保留兼容路径，后续版本会逐步弃用。
- PostgreSQL 主从复制参数（`wal_level`、`primary_conninfo` 等）由客户环境初始化脚本补齐。

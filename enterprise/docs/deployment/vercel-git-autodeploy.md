# Vercel Git 自动部署与 Ignored Build Step

> 适用：`agxbuilder-admin-console`、`agxbuilder-web-portal` 两个独立 Project，仓库根为 `DemonDamon/AgenticX`。

## 1. 不要从 AgenticX 主仓库自动部署

Vercel 自动部署只属于 `DemonDamon/AgenticX-Website` 上的 `agentic-x-website` 项目。`agxbuilder-admin-console` 和 `agxbuilder-web-portal` 即使仍连着 `DemonDamon/AgenticX`，也不能因为主仓库的 push 再创建部署。

两个 App 的 `vercel.json` 已设置 `git.deploymentEnabled: false`。项目设置里的 Ignored Build Step 为 `exit 0`，Preview 部署已关闭。官网仓库的连接不要动。

## 2. Root Directory / Build（与 checklist 一致）

| Project | Root Directory | Build Command |
| --- | --- | --- |
| admin-console | `enterprise/apps/admin-console` | `cd ../.. && pnpm exec turbo run build --filter=@agenticx/app-admin-console` |
| web-portal | `enterprise/apps/web-portal` | `cd ../.. && pnpm exec turbo run build --filter=@agenticx/app-web-portal` |

Install / Build（两端，**必须**用 `npx pnpm@9.12.0`，Vercel 默认 `pnpm` 为 6.x 且会盖过 `npm i -g`）：

```bash
# install
cd ../.. && npx --yes pnpm@9.12.0 install --no-frozen-lockfile

# build
cd ../.. && npx --yes pnpm@9.12.0 exec turbo run build --filter=@agenticx/app-admin-console
```

`--no-frozen-lockfile` 原因：`enterprise/pnpm-lock.yaml` 在 `enterprise/.gitignore` 中，Git 克隆后无 lockfile。

各 App 目录下 `vercel.json` 已固化上述命令；请提交并 push，避免 Dashboard 仍显示旧的 `cd ../.. && pnpm install` 触发 pnpm 6 报错。

## 3. 不要改回按目录触发

Ignored Build Step 保持 `exit 0`。不要再改成「改了 enterprise 就构建」的脚本，否则主仓库的 push 会重新创建 Vercel 部署。这两个 App 需要发布时，在 Vercel 里手动创建部署。官网只跟随 `AgenticX-Website`。

## 4. 手动发布最新 main（Git 未接通时的应急）

**Deployments → Create Deployment** → Branch `main` → 选最新 commit（如 `e652e91`）。

勿对旧 deployment 点 **Redeploy**（会继续保持 `95e2add` 等旧 SHA）。

## 5. 验收

| 检查项 | 期望 |
| --- | --- |
| Production `gitCommitSha` | ≥ `27166b0`（含 Channel） |
| 触发来源 | Git push，而非仅 `cursor-cli` redeploy |
| admin 侧栏 | 「Channel 管理」可见 |
| URL | `/admin/channels` 非 404 |

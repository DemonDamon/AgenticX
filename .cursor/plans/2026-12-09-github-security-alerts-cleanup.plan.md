# GitHub Security Alerts 分阶段清理与加固方案

Planned-with: gemini-4-neon
Suggested-Impl-Model: 见下方「分阶段推荐实施模型」表（按阶段复杂度匹配高性价比模型）

> 基线核对日期：2026-12-09（来源：`gh api` 拉取 `DemonDamon/AgenticX` 全量 Open 告警）
> 当前基线：Secret scanning **1** | Dependabot **46** | Code scanning **391**（合计 **438**）

---

## 1. 背景与证据链（根因汇总）

仓库当前 438 条 Open 告警由三类不同性质的问题叠加放大，不能一刀切“全改”或“全忽略”：

1. **Secret scanning（1 条）= 测试假密钥误报**：
   - Alert `#3`（`stripe_webhook_signing_secret`）位于 `enterprise/apps/admin-console/src/app/api/internal/ma/__tests__/schedule-webhook-internal-routes.test.ts:23`，值为 `whsec_AAAA...=`，行尾已加 `// gitleaks:allow`，但 GitHub 原生 Secret Scanning 不识别该注释。
2. **Dependabot（46 条）= 两个未纳入 CI 审计的 npm lockfile**：
   - Python / Go 为 0 条；全部 46 条位于 `desktop/package-lock.json`（37 条）与 `mobile/package-lock.json`（9 条）。
   - 仅 `desktop/package.json` 的直接依赖 `"tar": "^7.5.23"` 一项就贡献 **23 条**（22 High + 1 Medium，patched `8.0.0`/`8.0.2`）；`desktop/electron/main.ts` 仅在 5 处调用 `extractTar(...)`。
3. **Code scanning（391 条）= CodeQL Default Setup（`threat_model: remote`，全语言扫描）+ 少量真实线上风险**：
   - **真实线上风险（优先修复）**：
     - `enterprise/apps/gateway/internal/server/plugin_handlers.go:62-85`（Alerts `#8, #10, #11`）：`r.FormValue("name")` 未做路径穿越校验即拼入 `filepath.Join(root, name)` 并 `os.MkdirAll` / `os.WriteFile`，存在真实 Path Traversal。
     - `enterprise/apps/admin-console/src/lib/model-admission-store.ts:194-200`（Alerts `#364, #365`）：外部导入 JSON 的 `entry.model` 直接用作普通对象索引，存在原型污染风险。
     - `enterprise/` 下 9 处随机数/密钥生成问题：2 处 `sessionId` 用 `Math.random()`（`auth.ts:117`、`auth-runtime.ts:330`），5 处初始密码与 PAT Token 用 `randomBytes()[i] % len` 引入模偏差（`pat-service.ts:61`、`users.ts:77`、`mysql/users.ts:56`、`bulk-import/route.ts:43`、`desktop-agent-publish.ts:61`）。
     - `.github/workflows/build-desktop.yml` 与 `enterprise-db-compat.yml` 缺失显式 `permissions`（5 条）。
   - **结构性放大噪音（通过 CodeQL 规则治理 + 统一路径屏障压降）**：
     - `py/path-injection`（157 条，占 40%）：CodeQL 仅认“normalize + `startswith(root + os.sep)`”作为路径屏障，单纯正则不认（`agenticx/studio/session_manager.py:71` 的 `require_safe_session_id` 已验证该机制，但未覆盖其余文件）。
     - `py/stack-trace-exposure`（78 条，占 20%）：`agenticx/studio/server.py`（44 条）等接口向本地桌面端返回 `str(exc)`。
     - 非生产目录（`examples/`、`tests/`、`.cursor/`、`enterprise/scripts/`、`**/*.test.ts`）被 Default Setup 全量纳入扫描，贡献数十条低价值告警。
   - **已核实带防护或属设计特性的 Critical（需确认后收口/记录理由）**：
     - `#6`（`enterprise/apps/gateway/internal/mcphost/backend_openapi.go:144`）：`NewOpenAPIBackend()` 已在 L27–L32 装配 `egress.NewHTTPClient(..., egress.ModeFromEnv(), egress.AllowlistFromEnv(), nil)` 做 SSRF 出站防护，但需补充 `baseURL` scheme 白名单（仅 `http`/`https`）并确认默认模式安全。
     - `#239`（`agenticx/extensions/skillhub_adapter.py:286`）与 `#238`（`agenticx/wb_bridge/session_manager.py:316`）：均使用列表参数无 `shell=True`，仅存在低风险参数 flag 注入（如搜索词以 `-` 开头）。

---

## 2. 清理路线与目标收益

```mermaid
flowchart LR
    P0["Phase 0: 零风险速清<br/>Secret #3 + Workflow permissions<br/>预期压降: 6 条"]
    P1["Phase 1: Enterprise 真实高危加固<br/>Go 路径穿越 / 原型污染 / CSPRNG / SSRF<br/>预期压降: ~22 条 (高价值)"]
    P2["Phase 2: Dependabot 依赖升级<br/>desktop tar>=8 + mobile lockfile<br/>预期压降: 46 -> <=5 条"]
    P3["Phase 3: CodeQL 扫描范围治理<br/>自定义 codeql.yml + paths-ignore<br/>预期压降: ~40-60 条测试/脚本噪音"]
    P4["Phase 4: Studio 路径屏障统一<br/>safe_join_under + Top 8 文件收口<br/>预期压降: ~100-130 条"]

    P0 --> P1 --> P2 --> P3 --> P4
```

### 分阶段推荐实施模型（Suggested-Impl-Model）

| 阶段 | 范围与性质 | 推荐模型 | 理由 |
|---|---|---|---|
| **Phase 0** | 1 次 GitHub API dismiss + 2 个 workflow YAML 补 `permissions` | `composer-2.5` | 纯配置/小样板，零回归风险，最低成本 |
| **Phase 1** | `enterprise/` Go + TS 真实安全漏洞修复与单测 | `gpt-5.6-sol-high`（或 Codex 后端中档） | 跨 Go/TS 多租户鉴权与加密边界，需严格单测与零回归 |
| **Phase 2** | `desktop/` 与 `mobile/` npm 依赖升级 + 打包/构建验证 | `composer-2.5` | 依赖升级 + `tar@8` API 兼容检查 + 构建回归，按 AC 执行即可 |
| **Phase 3** | 从 CodeQL Default Setup 切换为自定义 `.github/workflows/codeql.yml` | `composer-2.5` | 标准 GitHub Actions YAML 模板配置 |
| **Phase 4** | `agenticx/studio` + `agenticx/runtime` 路径屏障统一与 `agx serve` 验证 | `gpt-5.6-sol-high` | 触及 `agenticx/studio/server.py` 与持久化核心路径，回归风险高 |

---

## 3. 详细需求与精确落点

### Phase 0：零风险速清（Secret #3 + Workflow Permissions）

#### FR-0.1：关闭 Secret scanning 误报（Alert `#3`）
- **落点**：GitHub Alert [secret-scanning #3](https://github.com/DemonDamon/AgenticX/security/secret-scanning/3)
  - 对应源码：`enterprise/apps/admin-console/src/app/api/internal/ma/__tests__/schedule-webhook-internal-routes.test.ts:23`
- **操作**：
  1. 通过 GitHub CLI 将该告警标记为测试用途误报（**不修改**业务逻辑，可选把测试常量改为非 `whsec_` 形态仅当确认被测代码不强校验 `whsec_` 前缀时；默认仅 dismiss 即可）：
     ```bash
     gh api -X PATCH repos/DemonDamon/AgenticX/secret-scanning/alerts/3 \
       -f state=resolved -f resolution=used_in_tests \
       -f resolution_comment="Unit test dummy signing secret (all-A placeholder) in schedule-webhook-internal-routes.test.ts"
     ```
- **AC-0.1**：`gh api "repos/DemonDamon/AgenticX/secret-scanning/alerts?state=open"` 返回 `[]`。

#### FR-0.2：为 2 个 GitHub Workflows 补齐最小 `permissions`（Alerts `#3, #4, #5, #366, #405`）
- **精确落点**：
  1. `.github/workflows/build-desktop.yml`（当前缺失顶层 `permissions`；告警在 L33, L138, L200, L305 四个 job）
  2. `.github/workflows/enterprise-db-compat.yml`（当前缺失顶层 `permissions`；告警在 L15 `db-compat` job）
- **改动意图（before / after）**：
  - 在两个 workflow 文件的 `on:` 块之后、`jobs:` 块之前，增加最小只读权限块：
    ```yaml
    permissions:
      contents: read
    ```
  - **校验**：检查 `.github/workflows/build-desktop.yml` 中是否包含上传 release asset 或写 PR/issue 的步骤；经查 `build-desktop.yml` 仅执行构建与 `actions/upload-artifact`（Release 附加由独立 `attach-desktop-release.yml` 完成），`contents: read` 足够；若任一 job 需要 `contents: write`，只在该 job 级别单独声明，不放开顶层权限。
- **AC-0.2**：
  - `python3 -c 'import yaml; [yaml.safe_load(open(f)) for f in (".github/workflows/build-desktop.yml", ".github/workflows/enterprise-db-compat.yml")]'` 通过且顶层存在 `permissions: {contents: read}`。
  - 合入主干且 CodeQL 重扫后，5 条 `actions/missing-workflow-permissions` 自动关闭。

---

### Phase 1：Enterprise 线上高危修复 + 2 条 Python Critical 参数收口

#### FR-1.1：修复 Gateway WASM 插件上传 Path Traversal（Alerts `#8, #10, #11`）
- **精确落点**：`enterprise/apps/gateway/internal/server/plugin_handlers.go` 函数 `handleUploadPlugin`（L62–L88）
- **根因**：`name := strings.TrimSpace(r.FormValue("name"))` 未做字符白名单与路径边界验证，直接 `dir := filepath.Join(root, name)` 后 `os.MkdirAll` 和 `os.WriteFile`，传入 `../../tmp/pwn` 可逃逸 `DefaultPluginsRoot()`。
- **Before / After**：
  ```go
  // Before (L62-L69)
  name := strings.TrimSpace(r.FormValue("name"))
  if name == "" {
      writeAPIError(w, openai.BadRequest("name is required"))
      return
  }
  root := wasmhost.DefaultPluginsRoot()
  dir := filepath.Join(root, name)
  ```
  ```go
  // After: 包级别定义白名单正则 + 路径边界校验
  var safePluginNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

  // 在 handleUploadPlugin 内：
  name := strings.TrimSpace(r.FormValue("name"))
  if !safePluginNameRe.MatchString(name) || strings.Contains(name, "..") {
      writeAPIError(w, openai.BadRequest("invalid plugin name"))
      return
  }
  rootAbs, err := filepath.Abs(wasmhost.DefaultPluginsRoot())
  if err != nil {
      writeAPIError(w, openai.Internal("failed to resolve plugins root"))
      return
  }
  dir := filepath.Clean(filepath.Join(rootAbs, name))
  rel, err := filepath.Rel(rootAbs, dir)
  if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
      writeAPIError(w, openai.BadRequest("invalid plugin path"))
      return
  }
  ```
- **AC-1.1**：在 `enterprise/apps/gateway/internal/server/plugin_handlers_test.go` 新增单元测试覆盖 `name="../escape"`、`name="a/b"`、`name=".."` 均返回 `400 Bad Request` 且不创建目录；合法名称如 `"my-plugin_v1"` 正常落盘在 `rootAbs/my-plugin_v1`。运行 `cd enterprise/apps/gateway && go test ./internal/server/...` 全绿。

#### FR-1.2：修复 Admin Console 原型污染风险（Alerts `#364, #365`）
- **精确落点**：`enterprise/apps/admin-console/src/lib/model-admission-store.ts`（L194–L203，函数 `importEvaluationCard` 内 `tenant.scorecards[entry.model]` 处，以及同文件内任何以 `tenantId`/`model` 索引普通对象处）
- **Before / After**：
  ```ts
  // 文件顶部新增常量与守卫函数
  const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  function isSafeObjectKey(key: string): boolean {
    return key.length > 0 && !FORBIDDEN_KEYS.has(key);
  }

  // L194 之前检查
  if (!isSafeObjectKey(entry.model)) {
    continue; // 或 throw new Error("Invalid model key")，保持与上层调用契约一致
  }
  const existing = Object.prototype.hasOwnProperty.call(tenant.scorecards, entry.model)
    ? tenant.scorecards[entry.model]
    : undefined;
  ```
  - 同时对 `tenantId` 写入 `config.tenants[tenantId]` 前增加 `if (!isSafeObjectKey(tenantId)) throw new Error("Invalid tenantId");`。
- **AC-1.2**：在 `enterprise/apps/admin-console/src/lib/__tests__/model-admission-store.test.ts`（若不存在则新建）测试传入 `model: "__proto__"` 和 `model: "constructor"` 不会修改 `Object.prototype` 且被拒绝/跳过；运行 `pnpm --filter @agenticx/admin-console test` 与 `typecheck` 通过。

#### FR-1.3：替换 Enterprise Auth / IAM 中 7 处弱随机与模偏差（Alerts `#293, #295, #298, #299, #300, #301, #322`）
- **精确落点与改法**：
  1. **Session ID 改用 CSPRNG**（Alerts `#295, #293`）：
     - `enterprise/packages/auth/src/services/auth.ts:117`：从 `node:crypto` 导入 `randomBytes`，将 `Math.random().toString(36).slice(2, 8)` 替换为 `randomBytes(8).toString("hex")`。
     - `enterprise/apps/web-portal/src/lib/auth-runtime.ts:330`：同上，用 `randomBytes(8).toString("hex")`。
     - 同步核查 `enterprise/features/iam/src/services/user.ts:73` 与 `enterprise/features/iam/src/services/bulk-import.ts:197`（Alerts `#294, #296`，追踪其调用链中生成 ID 的 `Math.random()` 辅助函数，统一替换为 `randomBytes(8).toString("hex")` 或 `randomUUID()`）。
  2. **PAT Token 与初始密码消除模偏差**（Alerts `#298, #299, #300, #301, #322`）：
     - `enterprise/packages/iam-core/src/pat-service.ts:58-63`（`toBase62`）：将 `randomBytes` + `b % BASE62.length` 改为使用 `crypto.randomInt(0, BASE62.length)` 生成定长字符（保持原调用处 token 长度不变，如原来 32 字节对应 32 字符，新增 `randomBase62(length: number)` 并在调用处替换）。
     - `enterprise/packages/iam-core/src/repos/users.ts:73-79`（`generateInitialPassword`）：导入 `randomInt` from `node:crypto`，循环 12 次 `out += chars[randomInt(0, chars.length)]!`。
     - `enterprise/packages/iam-core/src/repos/mysql/users.ts:52-58`（`generateInitialPassword`）：同上。
     - `enterprise/apps/admin-console/src/app/api/admin/iam/bulk-import/route.ts:39-45`（`genPw`）：同上。
     - `enterprise/apps/web-portal/src/lib/desktop-agent-publish.ts:57-64`（`randomSuffix`）：导入 `randomInt` from `node:crypto`，循环 6 次 `suffix += BASE36[randomInt(0, 36)]!`。
- **AC-1.3**：
  - `grep` 确认上述 5 个函数不再出现 `% BASE62.length` / `% chars.length` / `% 36`，上述 auth sessionId 不再使用 `Math.random()`。
  - 运行 `pnpm -C enterprise --filter @agenticx/auth --filter @agenticx/iam-core --filter @agenticx/admin-console --filter @agenticx/web-portal test`（或对应 workspace 的 `typecheck` + `test`）全部通过。

#### FR-1.4：修复 Web Portal Deep Research 路径边界（Alerts `#267–#271`）
- **精确落点**：`enterprise/apps/web-portal/src/lib/deep-research/run-wait.ts` 函数 `pendingPath`（L91–L94）及调用处（L104–L121）
- **Before / After**：
  ```ts
  // Before (L91-L94)
  function pendingPath(runId: string): string {
    const safe = runId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
    return path.join(resolveClarifyWaitDir(), `${safe}.json`);
  }
  ```
  ```ts
  // After: 增加 path.resolve + startsWith(base + path.sep) 静态分析可识别屏障
  function pendingPath(runId: string): string {
    const baseDir = path.resolve(resolveClarifyWaitDir());
    const safe = runId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128) || "invalid";
    const resolved = path.resolve(baseDir, `${safe}.json`);
    if (!resolved.startsWith(baseDir + path.sep)) {
      throw new Error("Invalid deep-research runId path");
    }
    return resolved;
  }
  ```
- **AC-1.4**：在 `enterprise/apps/web-portal` 对应测试套件下新增用例验证 `runId = "../../etc/passwd"` 仍落在 `resolveClarifyWaitDir()` 内部且文件名不含路径分隔符；`pnpm --filter @agenticx/web-portal typecheck` 通过。

#### FR-1.5：Enterprise Gateway OpenAPI Backend 与 Python Critical 参数加固（Alerts `#6, #239`）
- **精确落点 1**：`enterprise/apps/gateway/internal/mcphost/backend_openapi.go:125-138`（Alert `#6`）
  - 现状：`NewOpenAPIBackend()` 已通过 `egress.NewHTTPClient` 实施 SSRF 校验，但 `baseURL` 未在构造请求前校验 scheme。
  - 改动：在 L131 之后增加 `parsedBase, err := url.Parse(baseURL)` 检查，仅允许 `http`/`https` 且 `parsedBase.Host != ""`；若不合法直接返回 `textResult("openapi backend: invalid base_url", true), nil`。随后在 GitHub Code Scanning 将 `#6` 注释“已由 `egress.NewHTTPClient` 强制内网段阻断 + scheme 白名单防护”。
- **精确落点 2**：`agenticx/extensions/skillhub_adapter.py:278-291`（Alert `#239`）
  - 现状：`argv_sets = ([exe, "search", q, "--json"], ...)`，当 `q` 以 `-` 开头时可能被 CLI 解析为额外选项。
  - 改动：在调用前对 `q` 做校验：`if not q or q.startswith("-") or "\x00" in q or "\n" in q or "\r" in q: return []`（或在确认 `skillhub search` 支持 `--` 后改为 `[exe, "search", "--", q, "--json"]`；优先拒绝前导 `-` 与控制字符，零 CLI 兼容风险）。
- **AC-1.5**：
  - `cd enterprise/apps/gateway && go test ./internal/mcphost/...` 通过（补充 `baseURL="file:///etc/passwd"` 返回错误用例）。
  - `pytest tests/` 中 `skillhub_adapter` 相关测试通过，新增用例断言 `q="--help"` 返回 `[]` 且不调用 `subprocess.run`。

---

### Phase 2：Dependabot 漏洞清理（46 → ≤5）

#### FR-2.1：升级 `desktop/` 高危依赖（37 条 → 接近 0）
- **精确落点**：`desktop/package.json` + `desktop/package-lock.json` + `desktop/electron/main.ts`（L54, L3607, L4106, L5020, L5769, L6556 的 `extractTar` 调用）
- **升级清单**：
  1. 直接依赖升级：
     - `"tar": "^7.5.23"` → `"tar": "^8.0.2"`（一次消掉 **23 条**，含 22 High）
     - `"mermaid": "^11.13.0"` → `"mermaid": "^11.16.1"`（消掉 **5 条**）
     - `"echarts": "^5.6.0"` → 核查 `echarts@6.1.0` 是否存在 breaking change；若兼容则升级，否则先记录在 PR 说明里。
  2. 传递依赖收口：
     - 通过 `npm --prefix desktop audit fix`（**禁止**加 `--force`，避免拉高 `undici` 到 7.x——**硬约束：`desktop/package.json` 的 `undici` 必须保持 `^6.x`，严禁升级到 7.x**，因 Electron 34 / Node 20 下 `undici@7+` 会启动崩溃！）
     - 检查 `@hono/node-server`（patched `>=1.19.18`/`2.1.3`）、`zod`（patched `>=4.6.6`）、`minimatch`、`glob`、`katex` 是否在 `package-lock.json` 中升级到修复版本；必要时在 `desktop/package.json` 的 `overrides` 仅钉最小安全版本。
  3. **`tar@8` 兼容性核对**：逐一检查 `desktop/electron/main.ts` 中 5 处 `extractTar({...})` 参数（`file`、`cwd`、`strip`、`filter` 等）在 `tar@8` 的类型与运行时行为，确保 `tsc -p electron/tsconfig.json` 零报错。
- **AC-2.1**：
  - 确认 `desktop/package.json` 与 `desktop/package-lock.json` 中 `undici` 主版本仍为 `6.x`。
  - `npm --prefix desktop run build` 与 `npm --prefix desktop test` 全部通过。
  - `npm --prefix desktop audit --audit-level=high` 输出 0 High / 0 Critical。

#### FR-2.2：升级 `mobile/` 依赖（9 条 → 0）
- **精确落点**：`mobile/package.json` + `mobile/package-lock.json`
- **现状**：9 条全为传递依赖：`markdown-it`（5 条，patched `>=14.3.3`）、`minimatch`（2 条，patched `>=11.0.8`）、`linkify-it`（2 条，patched `>=5.0.2`），来源为 `react-native-markdown-display` / Expo 工具链。
- **改法**：
  - 优先在 `mobile/` 执行 `npm audit fix`（不加 `--force`）；若 `react-native-markdown-display` 锁死旧范围，通过 `mobile/package.json` 的 `overrides` 覆盖 `markdown-it`、`linkify-it`、`minimatch` 至 patched 版本并重新生成 `mobile/package-lock.json`。
- **AC-2.2**：
  - `npm --prefix mobile exec tsc -- --noEmit` 与 `npm --prefix mobile test` 通过。
  - `npm --prefix mobile audit --audit-level=high` 输出 0 High / 0 Critical。

---

### Phase 3：CodeQL 扫描范围治理（消除测试/示例/脚本噪音）

#### FR-3.1：从 CodeQL Default Setup 迁移到显式配置
- **根因**：当前 GitHub Default Setup（`query_suite: default`, `threat_model: remote`）无法配置 `paths-ignore`，导致 `examples/`、`tests/`、`.cursor/`、`scripts/`、`enterprise/scripts/`、`**/*.test.ts` 全部产出安全告警（合计 ~40–60 条）。
- **精确落点**：
  1. 新增 `.github/codeql/codeql-config.yml`：
     ```yaml
     name: "AgenticX CodeQL Config"
     paths-ignore:
       - "examples/**"
       - "tests/**"
       - "scripts/**"
       - ".cursor/**"
       - "enterprise/scripts/**"
       - "**/__tests__/**"
       - "**/*.test.ts"
       - "**/*.test.tsx"
       - "**/*.spec.ts"
     ```
  2. 新增 `.github/workflows/codeql.yml`（显式声明 `permissions: { actions: read, contents: read, security-events: write }`，引用 `config-file: ./.github/codeql/codeql-config.yml`，覆盖 `python`、`javascript-typescript`、`go`、`actions` 四种语言，每周定时 + PR/main push 触发）。
  3. 在 GitHub Repo Settings → Code security → Code scanning 关闭 Default Setup（或 `gh api -X PATCH repos/DemonDamon/AgenticX/code-scanning/default-setup -f state=not-configured`），切换至上述自定义 workflow。
- **AC-3.1**：
  - Workflow 在 PR 触发下 4 个语言矩阵全部绿灯通过，上传 SARIF 成功。
  - 原先位于 `examples/`、`tests/`、`.cursor/`、`enterprise/scripts/`、`**/*.test.ts` 的告警自动转为 `fixed` / 不再产生新告警。

---

### Phase 4：Studio & Runtime 路径屏障统一（压降 157 条 `py/path-injection`）

#### FR-4.1：抽象公共路径安全工具 `agenticx/studio/path_guard.py`
- **背景与证据**：`agenticx/studio/session_manager.py:71-92` 已有 `require_safe_session_id()`，采用正则 + `os.path.normpath(os.path.join(root, seg))` + `startswith(root + os.sep)` 组合，这是 CodeQL `py/path-injection` 可识别的标准 barrier。
- **精确落点**：新建 `agenticx/studio/path_guard.py`，提供两个纯函数（不引入重依赖，不触发循环导入）：
  ```python
  """Path normalization and root-containment guards for Studio persistence.

  Author: Damon Li
  """
  from __future__ import annotations

  import os
  import re
  from pathlib import Path

  _SAFE_SEGMENT_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")


  def safe_path_segment(value: object, *, label: str = "id") -> str:
      seg = str(value or "").strip()
      if not seg or seg in (".", "..") or not _SAFE_SEGMENT_RE.fullmatch(seg):
          raise ValueError(f"invalid {label}")
      return seg


  def safe_join_under(root: str | Path, *segments: object) -> Path:
      root_abs = os.path.abspath(str(root))
      clean_segs = [safe_path_segment(s) for s in segments]
      joined = os.path.normpath(os.path.join(root_abs, *clean_segs))
      if joined != root_abs and not joined.startswith(root_abs + os.sep):
          raise ValueError("path escapes root directory")
      return Path(joined)
  ```
- **优先接入的 Top 8 高频文件（按告警数排序，合计覆盖 >90 条）**：
  1. `agenticx/studio/session_manager.py`（16 条，L2280–L3878 区间拼会话目录处改调 `safe_join_under`）
  2. `agenticx/studio/chat_attachments.py`（15 条，L83–L395 附件读写路径改调 `safe_join_under`）
  3. `agenticx/studio/session_event_log.py`（12 条，L104–L186 事件日志路径改调 `safe_join_under`）
  4. `agenticx/runtime/work_items.py`（10 条，L110–L414）
  5. `agenticx/harness/codex_settings.py`（8 条，L273–L294）
  6. `agenticx/studio/server.py`（7 条，L2397, L3197, L3251, L3279, L5708, L5805, L9217 — **严格遵守只精确增删目标行、不整段替换 import 区块**）
  7. `agenticx/reliability/turn_admission.py`（6 条，L44–L67）
  8. `agenticx/runtime/execution_journal.py`（5 条，L208–L221）

- **AC-4.1**：
  - 新建 `tests/test_studio_path_guard.py`，验证 `safe_join_under` 正常拼接、拒绝 `../`、拒绝绝对路径 `/etc/passwd`、拒绝空串及 NUL 字节。
  - 运行相关 pytest（`tests/test_studio_path_guard.py` + `tests/test_smoke_*` + 已有 session/attachment 测试）全绿。
  - **强制冷启动烟雾验证（改动 `agenticx/studio/server.py` 必跑）**：
    ```bash
    agx serve --host 127.0.0.1 --port 18976 &
    SRV_PID=$!
    sleep 3
    curl --noproxy '*' -sf http://127.0.0.1:18976/api/sessions >/dev/null
    curl --noproxy '*' -sf http://127.0.0.1:18976/api/avatars >/dev/null
    kill $SRV_PID
    ```

---

## 4. 范围边界（In Scope / Out of Scope & `no-scope-creep`）

### In Scope
- Phase 0–4 明确列出的 GitHub 告警修复、依赖升级、CodeQL 配置文件新增与路径安全屏障接入。
- 每个阶段可独立建分支、独立测试、独立提交。

### Out of Scope（严禁顺手修改）
- **不做** `agenticx/studio/server.py` 44 条 `py/stack-trace-exposure` 的全面改写：Desktop 端依赖接口返回的详细错误文案做排障（见项目规范：解析/入库/保存失败须透出底层错误上下文，不得吞掉异常细节）；后续如有远程部署需求再另立 plan 按 `AGX_EXPOSE_INTERNAL_ERRORS` 开关治理。
- **不做** `agenticx/cli/agent_tools.py` 的 `py/full-ssrf`（#14, #15）改造：单机 Agent 工具需要访问用户指定的本机/内网开发服务（如 `localhost`），盲目封内网会破坏正常开发工作流。
- **不升级** `desktop/package.json` 的 `undici` 至 `7.x`（Electron 34 Node 20 不兼容）。
- **不触碰** `examples/agenticx-for-finance/FinnewsHunter` 或任何无关模块的顺手重构。
- **不顺手改** `enterprise/apps/admin-console/src/lib/admin-session.ts:48`（Alert `#367`）：该处是会话 Token 的 HMAC-SHA256 签名，并非密码存储哈希，直接以 `false_positive` 在 GitHub 页面关闭并备注即可。

---

## 5. 建议推进顺序

建议按 **Phase 0 → Phase 1 → Phase 2 → Phase 3 → Phase 4** 分 3~5 个独立小 PR / commit 落地，每完成一阶段验证一次构建/测试绿灯后再进入下一阶段，避免单次大改动引入回归。开始实施某阶段前，按规范将本文件从 `.cursor/plans/pending/` 移至 `.cursor/plans/` 根目录。

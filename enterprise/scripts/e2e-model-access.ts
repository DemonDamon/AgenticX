/**
 * ED-051 模型接入端到端验收（隔离可丢弃测试租户，只读预置账号三段验证）。
 *
 * 前提（缺任一即 blocked、退出 2）：ED051_TENANT_REF 匹配 ^ed051-isolated-[a-z0-9-]+$；
 * 专用预置账号 A（显式已分配目标模型）/B（未分配）与管理员夹具经环境变量注入；
 * ED051_GATEWAY_AUDIT_DIR 与 ED051_TARGET_INFERENCE_LOG_PATH 指向被测系统产出的
 * 审计 JSONL 目录与同步增量导出的目标推理记录（每次调用前记字节偏移，只认偏移后新增行）。
 *
 * 用法（在 enterprise/ 目录）：
 *   pnpm exec tsx scripts/e2e-model-access.ts --step all
 *   pnpm exec tsx scripts/e2e-model-access.ts --step verify-tests
 *
 * 退出码：0=passed；1=failed（断言不符，含透传的测试子命令原失败码）；
 * 2=blocked（缺环境/缺证据/零匹配/skip）。任何凭据不打印，登录走既有 Playwright 夹具。
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type Step = "all" | "real-access" | "assignment" | "business-call" | "verify-tests";

class Fail extends Error {
  readonly code = 1;
}
class Blocked extends Error {
  readonly code = 2;
}

const REQUIRED_ENV = [
  "ED051_TENANT_REF",
  "ED051_PROVIDER_ID",
  "ED051_MODEL_ID",
  "ED051_EXPECTED_ROUTE",
  "ED051_USER_A_EMAIL",
  "ED051_USER_A_PASSWORD",
  "ED051_USER_B_EMAIL",
  "ED051_USER_B_PASSWORD",
  "ED051_GATEWAY_AUDIT_DIR",
  "ED051_TARGET_INFERENCE_LOG_PATH",
] as const;

const DENY_EMAILS = new Set([
  "admin@agenticx.local",
  "owner@agenticx.local",
  "ops@agenticx.local",
  "audit@agenticx.local",
]);

const MOCK_MARKERS = ["（开发模式 mock 回复，未配置真实模型 Key）", "（mock 流式）"];

function env(name: string): string {
  return (process.env[name] ?? "").trim();
}

function portalBase(): string {
  return env("ED051_PORTAL_BASE_URL") || "http://127.0.0.1:3000";
}
function adminBase(): string {
  return env("ED051_ADMIN_BASE_URL") || "http://127.0.0.1:3001";
}
function gatewayBase(): string {
  return env("ED051_GATEWAY_BASE_URL") || "http://127.0.0.1:8088";
}
function modelId(): string {
  return env("ED051_MODEL_ID");
}
function modelName(): string {
  const id = modelId();
  const slash = id.indexOf("/");
  return slash >= 0 ? id.slice(slash + 1) : id;
}

function guardLiveEnv(): void {
  const missing = REQUIRED_ENV.filter((k) => !env(k));
  if (missing.length > 0) {
    throw new Blocked(`missing env: ${missing.join(",")}`);
  }
  const tenantRef = env("ED051_TENANT_REF");
  if (!/^ed051-isolated-[a-z0-9-]+$/.test(tenantRef)) {
    throw new Blocked(`tenant must be isolated: ${tenantRef || "(empty)"}`);
  }
  if (!modelId().startsWith(`${env("ED051_PROVIDER_ID")}/`)) {
    throw new Blocked("model id prefix must equal provider id");
  }
  for (const email of [env("ED051_USER_A_EMAIL"), env("ED051_USER_B_EMAIL")]) {
    if (DENY_EMAILS.has(email.trim().toLowerCase())) {
      throw new Blocked(`refusing non-fixture account: ${email}`);
    }
  }
  if (!existsSync(env("ED051_GATEWAY_AUDIT_DIR"))) {
    throw new Blocked(`audit dir not found: ${env("ED051_GATEWAY_AUDIT_DIR")}`);
  }
  if (!existsSync(env("ED051_TARGET_INFERENCE_LOG_PATH"))) {
    throw new Blocked(`target inference log not found: ${env("ED051_TARGET_INFERENCE_LOG_PATH")}`);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function randHex(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

interface AuditRow {
  trace_id?: string;
  event_type?: string;
  provider?: string;
  model?: string;
  route?: string;
  digest?: { prompt_hash?: string };
  [k: string]: unknown;
}

function readAuditRows(): AuditRow[] {
  const dir = env("ED051_GATEWAY_AUDIT_DIR");
  const rows: AuditRow[] = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".jsonl")).sort()) {
    const text = readFileSync(join(dir, name), "utf8");
    for (const line of text.split("\n")) {
      const t = line.trim();
      if (!t) continue;
      try {
        rows.push(JSON.parse(t) as AuditRow);
      } catch {
        // 增量写入中的半行忽略，轮询会再读到完整行。
      }
    }
  }
  return rows;
}

async function waitForAudit(traceId: string, timeoutMs = 30_000): Promise<AuditRow> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = readAuditRows().find((r) => r.trace_id === traceId && r.event_type === "chat_call");
    if (row) return row;
    if (Date.now() >= deadline) throw new Blocked(`audit row not found for trace ${traceId}`);
    await sleep(1_000);
  }
}

interface TargetRow {
  model?: string;
  prompt_hash?: string;
  ts?: string;
  [k: string]: unknown;
}

function readTargetTail(offset: number): TargetRow[] {
  const buf = readFileSync(env("ED051_TARGET_INFERENCE_LOG_PATH"));
  const text = buf.subarray(offset).toString("utf8");
  const rows: TargetRow[] = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      rows.push(JSON.parse(t) as TargetRow);
    } catch {
      // 半行忽略。
    }
  }
  return rows;
}

async function waitForTarget(
  offset: number,
  promptHash: string,
  sinceMs: number,
  timeoutMs = 30_000,
): Promise<TargetRow> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = readTargetTail(offset).find(
      (r) =>
        r.prompt_hash === promptHash &&
        r.model === modelName() &&
        typeof r.ts === "string" &&
        Date.parse(r.ts) >= sinceMs - 5_000 &&
        Date.parse(r.ts) <= Date.now(),
    );
    if (row) return row;
    if (Date.now() >= deadline) {
      throw new Blocked(`target inference row not found for prompt_hash ${promptHash} after offset ${offset}`);
    }
    await sleep(1_000);
  }
}

function assertTriple(row: AuditRow): string {
  if (row.provider !== env("ED051_PROVIDER_ID")) {
    throw new Fail(`audit provider mismatch: expected ${env("ED051_PROVIDER_ID")}, got ${row.provider ?? "(empty)"}`);
  }
  if (row.model !== modelName()) {
    throw new Fail(`audit model mismatch: expected ${modelName()}, got ${row.model ?? "(empty)"}`);
  }
  if (row.route !== env("ED051_EXPECTED_ROUTE")) {
    throw new Fail(`audit route mismatch: expected ${env("ED051_EXPECTED_ROUTE")}, got ${row.route ?? "(empty)"}`);
  }
  const hash = row.digest?.prompt_hash;
  if (!hash) throw new Blocked("audit digest.prompt_hash empty");
  return hash;
}

function assertNoMockMarker(text: string, where: string): void {
  for (const marker of MOCK_MARKERS) {
    if (text.includes(marker)) throw new Fail(`mock marker present in ${where} response`);
  }
}

interface LiveCtx {
  adminRequest: import("playwright").APIRequestContext;
  portalARequest: import("playwright").APIRequestContext;
  portalBRequest: import("playwright").APIRequestContext;
  accessTokenA: string;
  close: () => Promise<void>;
}

async function loginLiveCtx(): Promise<LiveCtx> {
  const { chromium } = await import("playwright");
  const adminEmail = env("ED051_ADMIN_EMAIL") || "admin@agenticx.local";
  const adminPassword = env("ADMIN_CONSOLE_LOGIN_PASSWORD") || env("AUTH_DEV_OWNER_PASSWORD");
  if (!adminPassword) throw new Blocked("missing env: ADMIN_CONSOLE_LOGIN_PASSWORD|AUTH_DEV_OWNER_PASSWORD");
  const browser = await chromium.launch();
  try {
    const adminCtx = await browser.newContext();
    const adminPage = await adminCtx.newPage();
    await adminPage.goto(`${adminBase()}/login`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await adminPage.getByLabel(/邮箱/).fill(adminEmail, { timeout: 5_000 });
    await adminPage.getByLabel(/密码/).fill(adminPassword, { timeout: 5_000 });
    await adminPage.getByRole("button", { name: /登录并进入控制台|Sign in to console/i }).click({ timeout: 5_000 });
    await adminPage.waitForURL(/\/dashboard/, { timeout: 20_000 }).catch(() => undefined);

    async function portalCtx(email: string, password: string) {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      await page.goto(`${portalBase()}/auth`, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await page.getByLabel(/邮箱|Email/i).fill(email, { timeout: 5_000 });
      await page.getByLabel(/^密码$|^Password$/i).fill(password, { timeout: 5_000 });
      await page.getByRole("button", { name: /登录并进入|Login and enter/i }).click({ timeout: 5_000 });
      await page.waitForURL(/\/workspace/, { timeout: 15_000 }).catch(() => undefined);
      return ctx;
    }
    const ctxA = await portalCtx(env("ED051_USER_A_EMAIL"), env("ED051_USER_A_PASSWORD"));
    const ctxB = await portalCtx(env("ED051_USER_B_EMAIL"), env("ED051_USER_B_PASSWORD"));
    const cookiesA = await ctxA.cookies();
    const tokenCookie = cookiesA.find((c) => c.name === "agenticx_access_token");
    if (!tokenCookie?.value) throw new Blocked("fixture access token not found after portal login");
    return {
      adminRequest: adminCtx.request,
      portalARequest: ctxA.request,
      portalBRequest: ctxB.request,
      accessTokenA: tokenCookie.value,
      close: async () => {
        await browser.close().catch(() => undefined);
      },
    };
  } catch (error) {
    await browser.close().catch(() => undefined);
    if (error instanceof Blocked) throw error;
    throw new Blocked(`fixture login failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

interface LiveState {
  hashA?: string;
  traceA?: string;
}

async function checkRealAccess(ctx: LiveCtx, state: LiveState): Promise<void> {
  const targetPath = env("ED051_TARGET_INFERENCE_LOG_PATH");
  const offA = statSync(targetPath).size;
  const traceA = `ed051-a-${randHex(6)}`;
  const randA = randHex(8);
  state.traceA = traceA;
  const since = Date.now();
  const prompt = `ED051 probe A ${traceA} ${randA}`;
  const res = await ctx.portalARequest.post(`${gatewayBase()}/v1/chat/completions`, {
    headers: {
      Authorization: `Bearer ${ctx.accessTokenA}`,
      "X-AgenticX-Trace-Id": traceA,
      "x-agenticx-provider": env("ED051_PROVIDER_ID"),
      "Content-Type": "application/json",
    },
    data: {
      model: modelName(),
      messages: [{ role: "user", content: prompt }],
      max_tokens: 64,
      stream: false,
    },
  });
  const text = await res.text();
  assertNoMockMarker(text, "gateway direct");
  if (res.status() !== 200) throw new Fail(`gateway direct status ${res.status()}`);
  const body = JSON.parse(text) as { model?: string };
  if (body.model !== modelName()) throw new Fail(`response model mismatch: ${body.model ?? "(empty)"}`);
  const row = await waitForAudit(traceA);
  state.hashA = assertTriple(row);
  await waitForTarget(offA, state.hashA, since);
  console.log("PASS real-access");
}

async function findUserIdByEmail(ctx: LiveCtx, email: string): Promise<string> {
  const res = await ctx.adminRequest.get(`${adminBase()}/api/admin/users`);
  if (res.status() !== 200) throw new Blocked(`admin user list status ${res.status()}`);
  const payload = (await res.json()) as Record<string, unknown>;
  const data = payload.data as Record<string, unknown> | unknown[] | undefined;
  const list = (Array.isArray(data) ? data : ((data as Record<string, unknown>)?.users ?? (data as Record<string, unknown>)?.data ?? [])) as Array<
    Record<string, unknown>
  >;
  const found = list.find((u) => String(u.email ?? "").toLowerCase() === email.trim().toLowerCase());
  const id = found?.id ?? found?.userId;
  if (typeof id !== "string" || !id) throw new Blocked(`preset user not found by email: ${email}`);
  return id;
}

async function checkAssignmentVisibility(ctx: LiveCtx): Promise<void> {
  const userAId = await findUserIdByEmail(ctx, env("ED051_USER_A_EMAIL"));
  const adminRes = await ctx.adminRequest.get(`${adminBase()}/api/admin/users/${userAId}/models`);
  if (adminRes.status() !== 200) throw new Fail(`admin models readback status ${adminRes.status()}`);
  const adminBody = (await adminRes.json()) as {
    data?: { modelIds?: string[]; prunedModelIds?: string[] };
  };
  const explicit = adminBody.data?.modelIds ?? [];
  const pruned = adminBody.data?.prunedModelIds ?? [];
  if (!explicit.includes(modelId())) throw new Fail("admin explicit assignment missing target model");
  if (pruned.includes(modelId())) throw new Fail("target model listed in prunedModelIds");

  for (const [label, request, expectPresent] of [
    ["A", ctx.portalARequest, true],
    ["B", ctx.portalBRequest, false],
  ] as const) {
    const res = await request.get(`${portalBase()}/api/me/models`);
    if (res.status() !== 200) throw new Fail(`portal models (${label}) status ${res.status()}`);
    const body = (await res.json()) as {
      data?: { models?: Array<Record<string, unknown>> };
    };
    const models = body.data?.models ?? [];
    const hit = models.find((m) => m.id === modelId());
    if (expectPresent) {
      if (!hit) throw new Fail("portal visible set (A) missing target model by id");
      if ("provider" in hit && hit.provider !== env("ED051_PROVIDER_ID")) {
        throw new Fail("portal model provider mismatch");
      }
      if ("model" in hit && hit.model !== modelName()) throw new Fail("portal model name mismatch");
      if ("route" in hit && hit.route !== env("ED051_EXPECTED_ROUTE")) {
        throw new Fail("portal model route mismatch");
      }
    } else if (hit) {
      throw new Fail("portal visible set (B) unexpectedly contains target model");
    }
  }
  console.log("PASS assignment");
}

async function checkBusinessCall(ctx: LiveCtx, state: LiveState): Promise<void> {
  const targetPath = env("ED051_TARGET_INFERENCE_LOG_PATH");
  const offB = statSync(targetPath).size;
  const traceB = `ed051-b-${randHex(6)}`;
  const randB = randHex(8);
  const since = Date.now();
  const promptB = `ED051 call B ${traceB} ${randB}`;
  const res = await ctx.portalARequest.post(`${portalBase()}/api/chat/completions`, {
    headers: {
      "Content-Type": "application/json",
      "x-chat-session-id": traceB,
    },
    data: {
      model: modelId(),
      messages: [{ role: "user", content: promptB }],
      max_tokens: 64,
      stream: false,
    },
  });
  const text = await res.text();
  assertNoMockMarker(text, "portal business");
  if (res.status() !== 200) throw new Fail(`portal business status ${res.status()}`);
  const traceBResp = res.headers()["x-agenticx-trace-id"];
  if (!traceBResp) throw new Blocked("portal response missing x-agenticx-trace-id");
  const row = await waitForAudit(traceBResp);
  const hashB = assertTriple(row);
  const targetRow = await waitForTarget(offB, hashB, since);
  void targetRow;
  if (state.traceA && traceB === state.traceA) throw new Fail("business trace reused real-access trace");
  if (state.hashA && hashB === state.hashA) throw new Fail("business prompt_hash reused real-access hash");
  if (state.hashA && hashB === state.hashA) throw new Fail("business hit same target row as real-access");

  const resB = await ctx.portalBRequest.post(`${portalBase()}/api/chat/completions`, {
    headers: {
      "Content-Type": "application/json",
      "x-chat-session-id": `ed051-b-neg-${randHex(6)}`,
    },
    data: {
      model: modelId(),
      messages: [{ role: "user", content: promptB }],
      max_tokens: 64,
      stream: false,
    },
  });
  if (resB.status() !== 403) throw new Fail(`invisible user status ${resB.status()}, expected 403`);
  const bodyB = (await resB.json().catch(() => ({}))) as { error?: { code?: string } };
  if (bodyB.error?.code !== "40301") throw new Fail(`invisible user error code ${bodyB.error?.code ?? "(empty)"}`);
  console.log("PASS business-call");
}

// ---- verify-tests：测试执行机器核对（离线，无须租户/登录夹具） ----

const EXPECTED_VITEST: Array<{ file: string; titles: string[] }> = [
  {
    file: "src/app/api/chat/completions/__tests__/model-access.test.ts",
    titles: [
      "rejects chat completion for a model outside the user visible set",
      "forwards visible private model without depending on optional fields",
    ],
  },
  {
    file: "src/lib/__tests__/admin-providers-reader.test.ts",
    titles: [
      "returns user-assigned models intersected with all enabled when no dept",
      "parent=AB child=B user=AB → B (clamped)",
      "includes private-cloud provider models by id",
    ],
  },
  {
    file: "src/app/api/admin/users/[id]/models/__tests__/route.test.ts",
    titles: ["PUT writes both user id and email assignment keys with clipped ids"],
  },
  {
    file: "src/lib/__tests__/user-models-store.test.ts",
    titles: [
      "setUserModels clips to parent allowed and returns pruned ids",
      "setUserModels with empty saved list skips insert",
    ],
  },
  {
    file: "src/lib/__tests__/effective-models.test.ts",
    titles: ["clipToAllowed prunes out-of-parent ids"],
  },
  {
    file: "src/lib/__tests__/dept-models-store.test.ts",
    titles: ["setDeptModels clips to parent allowed and returns pruned ids"],
  },
];

const REQUIRED_GO: Array<{ pkgSuffix: string; tests: string[] }> = [
  {
    pkgSuffix: "/internal/provider",
    tests: [
      "TestOpenAIHTTP_PrivateEndpointCompleteHitsUpstream",
      "TestOpenAIHTTP_Complete_SendsBearerAndDecodesResponse",
      "TestDefaultKeyFromEnv_PrefersProviderSpecific",
    ],
  },
  {
    pkgSuffix: "/internal/runtimeconfig",
    tests: [
      "TestResolveByModel_HitProviderModel",
      "TestResolveByModel_DisabledProviderSkipped",
      "TestResolveByModel_RespectsExplicitProvider",
    ],
  },
];

interface VitestJson {
  testResults?: Array<{
    name?: string;
    assertionResults?: Array<{ fullName?: string; title?: string; status?: string }>;
  }>;
}

function runVitestGroup(
  filter: string,
  files: string[],
  enterpriseRoot: string,
): { code: number; json: VitestJson | null } {
  const outFile = join(mkdtempSync(join(tmpdir(), "ed051-vitest-")), "report.json");
  const res = spawnSync(
    "pnpm",
    ["--filter", filter, "exec", "vitest", "run", "--reporter=json", `--outputFile=${outFile}`, ...files],
    { cwd: enterpriseRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (res.stdout) process.stdout.write(String(res.stdout).slice(-2000));
  if (res.stderr) process.stderr.write(String(res.stderr).slice(-2000));
  if (res.error) return { code: 2, json: null };
  const status = res.status ?? 2;
  if (status !== 0) return { code: status, json: null };
  try {
    return { code: 0, json: JSON.parse(readFileSync(outFile, "utf8")) as VitestJson };
  } catch {
    return { code: 2, json: null };
  }
}

function verifyTestRuns(): number {
  const enterpriseRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
  const violations: string[] = [];

  const portalFiles = EXPECTED_VITEST.slice(0, 2).map((e) => e.file);
  const adminFiles = EXPECTED_VITEST.slice(2).map((e) => e.file);
  const portalRun = runVitestGroup("@agenticx/app-web-portal", portalFiles, enterpriseRoot);
  if (portalRun.code !== 0) return portalRun.code;
  const adminRun = runVitestGroup("@agenticx/app-admin-console", adminFiles, enterpriseRoot);
  if (adminRun.code !== 0) return adminRun.code;

  for (const [run, expected] of [
    [portalRun.json, EXPECTED_VITEST.slice(0, 2)],
    [adminRun.json, EXPECTED_VITEST.slice(2)],
  ] as const) {
    for (const exp of expected) {
      const result = run?.testResults?.find((r) => (r.name ?? "").replaceAll("\\", "/").endsWith(exp.file));
      if (!result) {
        violations.push(`missing vitest file: ${exp.file}`);
        continue;
      }
      for (const title of exp.titles) {
        const assertion = result.assertionResults?.find((a) => (a.title ?? "") === title);
        if (!assertion) violations.push(`missing vitest case in ${exp.file}: ${title}`);
        else if (assertion.status !== "passed") {
          violations.push(`vitest case not passed in ${exp.file}: ${title} (${assertion.status ?? "unknown"})`);
        }
      }
      for (const assertion of result.assertionResults ?? []) {
        if (assertion.status !== "passed") {
          violations.push(`unexecuted/failed assertion in ${exp.file}: ${assertion.fullName ?? assertion.title} (${assertion.status})`);
        }
      }
    }
  }

  const goRes = spawnSync(
    "go",
    [
      "test",
      "-json",
      "-count=1",
      "-run",
      "TestOpenAIHTTP_|TestResolveByModel|TestDefaultKeyFromEnv",
      "./internal/provider/",
      "./internal/runtimeconfig/",
    ],
    { cwd: join(enterpriseRoot, "apps/gateway"), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (goRes.stdout) process.stdout.write(String(goRes.stdout).slice(-2000));
  if (goRes.error) return 2;
  if ((goRes.status ?? 2) !== 0) return goRes.status ?? 2;
  const events = String(goRes.stdout ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l) as { Package?: string; Test?: string; Action?: string };
      } catch {
        return null;
      }
    })
    .filter((e): e is NonNullable<typeof e> => e !== null);
  for (const req of REQUIRED_GO) {
    const pkgPass = events.some((e) => e.Package?.endsWith(req.pkgSuffix) && e.Action === "pass" && !e.Test);
    if (!pkgPass) violations.push(`go package-level pass event missing: ${req.pkgSuffix}`);
    for (const testName of req.tests) {
      const passed = events.some(
        (e) => e.Package?.endsWith(req.pkgSuffix) && e.Test === testName && e.Action === "pass",
      );
      const skipped = events.some(
        (e) => e.Package?.endsWith(req.pkgSuffix) && e.Test === testName && e.Action === "skip",
      );
      if (!passed) violations.push(`go required test not passed: ${req.pkgSuffix} ${testName}`);
      if (skipped) violations.push(`go required test skipped: ${req.pkgSuffix} ${testName}`);
    }
  }

  if (violations.length > 0) {
    for (const v of violations) console.error(`verify-tests violation: ${v}`);
    return 2;
  }
  console.log("PASS verify-tests");
  return 0;
}

function parseStep(): Step {
  const idx = process.argv.indexOf("--step");
  const raw = idx >= 0 ? process.argv[idx + 1] : undefined;
  if (raw === undefined) return "all";
  if (raw === "all" || raw === "real-access" || raw === "assignment" || raw === "business-call" || raw === "verify-tests") {
    return raw;
  }
  throw new Blocked(`unknown --step: ${raw}`);
}

async function main(): Promise<number> {
  let step: Step;
  try {
    step = parseStep();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  if (step === "verify-tests") return verifyTestRuns();

  try {
    guardLiveEnv();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }

  const ctx = await loginLiveCtx().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    return null;
  });
  if (!ctx) return 2;
  const state: LiveState = {};
  try {
    if (step === "all" || step === "real-access") await checkRealAccess(ctx, state);
    if (step === "all" || step === "assignment") await checkAssignmentVisibility(ctx);
    if (step === "all" || step === "business-call") await checkBusinessCall(ctx, state);
    return 0;
  } catch (error) {
    if (error instanceof Fail) {
      console.error(`FAIL: ${error.message}`);
      return 1;
    }
    console.error(`BLOCKED: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  } finally {
    await ctx.close();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  },
);

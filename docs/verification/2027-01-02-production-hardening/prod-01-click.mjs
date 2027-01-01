#!/usr/bin/env node
/**
 * PROD-01 browser click-through: trust sources, policy classification, audit routing.
 */
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../enterprise/package.json"));
const { chromium } = require("playwright");
const pg = require("pg");

const ADMIN_BASE = process.env.ADMIN_BASE_URL ?? "http://127.0.0.1:3001";
const PORTAL_BASE = process.env.PORTAL_BASE_URL ?? "http://127.0.0.1:3000";
const ADMIN_PASSWORD =
  process.env.ADMIN_CONSOLE_LOGIN_PASSWORD ?? process.env.AUTH_DEV_OWNER_PASSWORD ?? "change-me";
const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:15611/agenticx";
const TENANT_ID = process.env.DEFAULT_TENANT_ID ?? "01J00000000000000000000001";
const EVIDENCE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "prod-01-evidence");
const EVENT_ID = "01PROD01AUDITROUTE0000001";

function assertNoInternalLeak(text, label) {
  for (const needle of [".runtime", "GATEWAY_", "external-issuers.json"]) {
    if (text.includes(needle)) {
      throw new Error(`${label} leaked internal string: ${needle}`);
    }
  }
}

async function seedAuditEvent() {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  const payload = JSON.stringify({
    id: EVENT_ID,
    tenant_id: TENANT_ID,
    event_time: new Date().toISOString(),
    event_type: "chat_call",
    client_type: "web-portal",
    route: "third-party",
    routing_policy: {
      route_rule: "weight",
      candidate_count: 2,
      filtered: ["capability_tools"],
      source: "rule",
      switch_count: 0,
      points_estimate: 1200,
      requested_model: "team-default",
    },
    prev_checksum: "GENESIS",
    checksum: "",
    checksum_version: "v2",
  });
  const checksum = createHash("blake2b512").update(`GENESIS|${payload}`).digest("hex").slice(0, 64);
  try {
    await client.query(
      `INSERT INTO gateway_audit_events (
         id, tenant_id, event_time, event_type, client_type, route,
         prev_checksum, checksum, checksum_version, checksum_payload, created_at, updated_at
       ) VALUES ($1,$2,NOW(),'chat_call','web-portal','third-party','GENESIS',$3,'v2',$4,NOW(),NOW())
       ON CONFLICT (id) DO UPDATE SET checksum = EXCLUDED.checksum, checksum_payload = EXCLUDED.checksum_payload, event_time = NOW()`,
      [EVENT_ID, TENANT_ID, checksum, payload],
    );
  } finally {
    await client.end();
  }
}

async function loginAdmin(page) {
  await page.goto(`${ADMIN_BASE}/login`, { waitUntil: "networkidle", timeout: 30_000 });
  await page.locator("#email").waitFor({ timeout: 15_000 });
  await page.locator("#email").fill("admin@agenticx.local");
  await page.locator("#password").fill(ADMIN_PASSWORD);
  const typed = await page.locator("#password").inputValue();
  if (typed !== ADMIN_PASSWORD) {
    throw new Error("password field did not keep the typed value");
  }
  await Promise.all([
    page.waitForURL(/\/dashboard/, { timeout: 60_000 }),
    page.getByRole("button", { name: "登录并进入控制台" }).click(),
  ]);
}

async function main() {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await seedAuditEvent();

  const portal = await fetch(`${PORTAL_BASE}/auth`);
  if (!portal.ok) {
    throw new Error(`portal /auth status ${portal.status}`);
  }

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await loginAdmin(page);

    await page.goto(`${ADMIN_BASE}/admin/external-issuers`, { waitUntil: "networkidle", timeout: 60_000 });
    await page.getByTestId("external-issuers-page").waitFor({ timeout: 30_000 });
    assertNoInternalLeak(await page.locator("body").innerText(), "trust sources");
    await page.getByTestId("external-issuer-create").click();
    await page.getByTestId("external-issuer-name").waitFor({ timeout: 15_000 });
    const issuerName = `PROD01 合作方 ${Date.now()}`;
    await page.getByTestId("external-issuer-name").fill(issuerName);
    await page.getByTestId("external-issuer-issuer").fill(`https://idp.prod01.example/${Date.now()}`);
    await page.getByTestId("external-issuer-jwks").fill("https://idp.prod01.example/jwks");
    await page.getByTestId("external-issuer-audience").fill("agenticx-gateway");
    await page.getByTestId("external-issuer-save").click();
    await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 15_000 });
    await page.getByTestId("external-issuer-row").filter({ hasText: issuerName }).waitFor({ timeout: 15_000 });
    await page.screenshot({ path: path.join(EVIDENCE_DIR, "01-external-issuers.png"), fullPage: true });

    await page.goto(`${ADMIN_BASE}/policy`, { waitUntil: "networkidle", timeout: 60_000 });
    await page.getByRole("button", { name: "新建规则" }).click();
    await page.getByTestId("policy-rule-classification").waitFor({ timeout: 15_000 });
    await page.getByTestId("policy-rule-classification").selectOption("confidential");
    const code = `prod01-cls-${Date.now()}`;
    const dialog = page.getByRole("dialog");
    await dialog.locator("input").first().fill(code);
    await dialog.locator("textarea").first().fill("prod01-secret");
    await page.getByRole("button", { name: "保存草稿" }).click();
    await page.getByText(code).waitFor({ timeout: 15_000 });
    assertNoInternalLeak(await page.locator("body").innerText(), "policy");
    await page.screenshot({ path: path.join(EVIDENCE_DIR, "03-policy-classification.png"), fullPage: true });

    await page.goto(`${ADMIN_BASE}/ops/logs?tab=audit`, { waitUntil: "networkidle", timeout: 60_000 });
    const chatRow = page.getByRole("row").filter({ hasText: "chat_call" }).first();
    await chatRow.waitFor({ timeout: 20_000 });
    await chatRow.click();
    await page.getByRole("tab", { name: "选模决策" }).click();
    await page.getByTestId("audit-routing-decision").waitFor({ timeout: 10_000 });
    const routingText = await page.getByTestId("audit-routing-decision").innerText();
    if (!routingText.includes("weight")) {
      throw new Error(`routing decision missing weight: ${routingText}`);
    }
    if (!routingText.includes("capability_tools")) {
      throw new Error(`routing decision missing filter reason: ${routingText}`);
    }
    await page.screenshot({ path: path.join(EVIDENCE_DIR, "02-audit-routing.png"), fullPage: true });
  } finally {
    await browser.close();
  }
  console.log("PROD-01 click-through passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

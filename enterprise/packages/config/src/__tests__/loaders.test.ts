import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigLoaderError, loadBrand, loadFeatures } from "../loaders";
import { DEFAULT_BRAND_CONFIG } from "../schemas";

describe("loadBrand", () => {
  const tempDirs: string[] = [];

  async function withTempFile(content: string, name = "brand.yaml") {
    const dir = await mkdtemp(path.join(os.tmpdir(), "agenticx-config-"));
    tempDirs.push(dir);
    const target = path.join(dir, name);
    await writeFile(target, content, "utf-8");
    return target;
  }

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0, tempDirs.length).map((dir) => rm(dir, { recursive: true, force: true })));
    delete process.env.NEXT_PUBLIC_BRAND_CONFIG;
    delete process.env.NEXT_PUBLIC_FEATURES_CONFIG;
  });

  it("loads valid yaml and applies default fallback fields", async () => {
    const brandPath = await withTempFile(`
brand:
  name: "Acme Enterprise"
  short_name: "Acme"
  primary_color: "220 90% 50%"
copyright:
  company: "Acme Inc"
  year: 2026
legal:
  privacy_url: "/privacy"
  terms_url: "/terms"
`);

    const result = await loadBrand(brandPath);

    expect(result.brand.name).toBe("Acme Enterprise");
    expect(result.brand.primary_color).toBe("220 90% 50%");
    expect(result.brand.secondary_color).toBeDefined();
    expect(result.compliance.enable_user_consent).toBe(true);
  });

  it("throws FILE_NOT_FOUND when file is missing", async () => {
    await expect(loadBrand("/tmp/does-not-exist-brand.yaml")).rejects.toMatchObject({
      code: "FILE_NOT_FOUND",
    });
  });

  it("throws YAML_PARSE_ERROR for invalid yaml content", async () => {
    const brandPath = await withTempFile("brand: [");
    await expect(loadBrand(brandPath)).rejects.toMatchObject({
      code: "YAML_PARSE_ERROR",
    });
  });

  it("throws SCHEMA_INVALID when yaml value has wrong type", async () => {
    const brandPath = await withTempFile(`
brand:
  name: "Acme"
  short_name: "A"
  primary_color: 123
copyright:
  company: "Acme"
  year: 2026
legal:
  privacy_url: "/privacy"
  terms_url: "/terms"
`);

    await expect(loadBrand(brandPath)).rejects.toMatchObject({
      code: "SCHEMA_INVALID",
    });
  });
});

describe("loadFeatures", () => {
  const tempDirs: string[] = [];

  async function withTempFile(content: string, name = "features.yaml") {
    const dir = await mkdtemp(path.join(os.tmpdir(), "agenticx-config-features-"));
    tempDirs.push(dir);
    const target = path.join(dir, name);
    await writeFile(target, content, "utf-8");
    return target;
  }

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0, tempDirs.length).map((dir) => rm(dir, { recursive: true, force: true })));
    delete process.env.NEXT_PUBLIC_FEATURES_CONFIG;
  });

  it("loads feature flags and merges defaults", async () => {
    const featurePath = await withTempFile(`
features:
  chat: true
  chat.web_search: false
  audit.query_ui: true
`);

    const result = await loadFeatures(featurePath);
    expect(result.chat).toBe(true);
    expect(result["chat.web_search"]).toBe(false);
    expect(result["audit.query_ui"]).toBe(true);
    expect(result["chat.multi_round"]).toBe(true);
  });
});


// ED-100 §5.2: path resolution priority and partial-section merge
// branches not covered above. Synthetic temp files only; env vars are
// restored by the describes' afterEach hooks (extended below).
describe("loadBrand/loadFeatures path resolution (ED-100)", () => {
  const tempDirs: string[] = [];

  async function withTempFile(content: string, name: string) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "agenticx-config-ed100-"));
    tempDirs.push(dir);
    const target = path.join(dir, name);
    await writeFile(target, content, "utf-8");
    return target;
  }

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0, tempDirs.length).map((dir) => rm(dir, { recursive: true, force: true })));
    vi.unstubAllEnvs();
  });

  it("throws MISSING_PATH when neither argument nor env is provided", async () => {
    vi.stubEnv("NEXT_PUBLIC_BRAND_CONFIG", "");
    vi.stubEnv("NEXT_PUBLIC_FEATURES_CONFIG", "");
    await expect(loadBrand()).rejects.toMatchObject({ code: "MISSING_PATH" });
    await expect(loadFeatures()).rejects.toMatchObject({ code: "MISSING_PATH" });
  });

  it("loads features from the env-pointed file when no argument is given", async () => {
    const envPath = await withTempFile(
      `
features:
  chat.multi_round: false
`,
      "features-env.yaml",
    );
    vi.stubEnv("NEXT_PUBLIC_FEATURES_CONFIG", envPath);
    const result = await loadFeatures();
    expect(result["chat.multi_round"]).toBe(false);
    expect(result.chat).toBe(true);
    expect(result["chat.web_search"]).toBe(true);
  });

  it("prefers the explicit argument over the env-pointed file on conflict", async () => {
    const argPath = await withTempFile(
      `
features:
  chat: false
`,
      "features-arg.yaml",
    );
    const envPath = await withTempFile(
      `
features:
  chat: true
  gateway.policy_engine: false
`,
      "features-env2.yaml",
    );
    vi.stubEnv("NEXT_PUBLIC_FEATURES_CONFIG", envPath);
    const result = await loadFeatures(argPath);
    expect(result.chat).toBe(false);
    expect(result["gateway.policy_engine"]).toBe(true);
  });

  it("applies partial brand and compliance overrides keeping sibling defaults", async () => {
    const brandPath = await withTempFile(
      `
brand:
  name: "Zeta Enterprise"
compliance:
  pipl_notice: false
`,
      "brand-partial.yaml",
    );
    const result = await loadBrand(brandPath);
    expect(result.brand.name).toBe("Zeta Enterprise");
    // Observation only (undecided, not a correctness requirement):
    // BrandCoreSchema.partial() applies the schema default for omitted
    // slogan, and the section merge lets it overwrite
    // DEFAULT_BRAND_CONFIG.brand.slogan; tracked as 待决 in the plan.
    expect(result.brand.primary_color).toBe(DEFAULT_BRAND_CONFIG.brand.primary_color);
    expect(result.compliance.pipl_notice).toBe(false);
    expect(result.compliance.enable_user_consent).toBe(true);
    expect(result.copyright.company).toBe(DEFAULT_BRAND_CONFIG.copyright.company);
  });
});

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

describe("TestHostedFormCopyIsChineseAndSafe", () => {
  it("uses Chinese labels and hides internal paths and env names", () => {
    const zh = JSON.parse(readFileSync(join(here, "../../../messages/zh.json"), "utf8")) as {
      pages: { admin: { mcpServers: Record<string, unknown> } };
    };
    const copy = zh.pages.admin.mcpServers;
    const text = JSON.stringify(copy);
    for (const label of ["镜像地址", "启动配置", "启动", "停止", "运行状态"]) {
      expect(text).toContain(label);
    }
    for (const leak of [
      "MCP_RUNNER_INTERNAL_TOKEN",
      "MCP_RUNNER_URL",
      "docker.sock",
      "/var/run",
      "mcp-runner.sock",
    ]) {
      expect(text).not.toContain(leak);
    }
  });
});

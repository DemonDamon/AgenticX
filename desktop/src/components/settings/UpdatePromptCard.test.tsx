import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { UpdatePromptCard, UpdatePromptView } from "./UpdatePromptCard";
import { describeVersionCheckResult, type VersionCheckResult } from "../../update/version-check";

function renderView(result: VersionCheckResult | null, checking = false): string {
  return renderToStaticMarkup(
    <UpdatePromptView
      currentVersionLabel="0.6.5"
      checking={checking}
      prompt={result ? describeVersionCheckResult(result) : null}
      onCheck={vi.fn()}
    />,
  );
}

describe("UpdatePromptView (ED-060 user-facing prompt path)", () => {
  it("idle state shows current version and check button without claiming up-to-date", () => {
    const html = renderView(null);
    expect(html).toContain("版本更新");
    expect(html).toContain("当前版本");
    expect(html).toContain("0.6.5");
    expect(html).toContain("检查更新");
    expect(html).not.toContain("已是最新版本");
    expect(html).not.toContain("手动下载新版本");
  });

  it("checking state disables the button with progress copy", () => {
    const html = renderView(null, true);
    expect(html).toContain("正在检查更新…");
    expect(html).toContain("disabled");
  });

  it("update-available state prompts manual download only, never auto-install", () => {
    const html = renderView({
      kind: "update-available",
      currentVersion: "0.6.5",
      latestVersion: "0.7.0",
      downloadUrl: "https://example.invalid/releases/v0.7.0",
      releaseNotes: "修复启动崩溃",
    });
    expect(html).toContain("发现新版本");
    expect(html).toContain("0.7.0");
    expect(html).toContain("手动下载并安装，不会自动替换当前版本");
    expect(html).toContain('href="https://example.invalid/releases/v0.7.0"');
    expect(html).toContain("手动下载新版本");
  });

  it("up-to-date state says already latest without a download entry", () => {
    const html = renderView({ kind: "up-to-date", currentVersion: "0.6.5", latestVersion: "0.6.5" });
    expect(html).toContain("已是最新版本");
    expect(html).not.toContain("手动下载新版本");
  });

  it("check-failed/no-source state honestly reports no update source configured", () => {
    const html = renderView({ kind: "check-failed", currentVersion: "0.6.5", reason: "no-source" });
    expect(html).toContain("暂无可用更新源");
    expect(html).not.toContain("已是最新版本");
    expect(html).not.toContain("手动下载新版本");
  });

  it("check-failed/unreachable state reports failure instead of up-to-date", () => {
    const html = renderView({
      kind: "check-failed",
      currentVersion: "0.6.5",
      reason: "unreachable",
      detail: "network unreachable",
    });
    expect(html).toContain("检查更新失败");
    expect(html).not.toContain("已是最新版本");
  });
});

describe("UpdatePromptCard container", () => {
  it("renders the idle prompt with the probed current version", () => {
    const html = renderToStaticMarkup(<UpdatePromptCard metadataUrl="" />);
    expect(html).toContain("版本更新");
    expect(html).toContain("检查更新");
  });
});

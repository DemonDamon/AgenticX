import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { i18n } from "../../i18n/i18n";
import { PluginPackageImportModal } from "./PluginPackageImportModal";

describe("PluginPackageImportModal", () => {
  it("shows warnings in amber and keeps the dialog when preview failed", () => {
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
      <PluginPackageImportModal
        open
        apiBase="http://127.0.0.1:9"
        apiToken=""
        onClose={() => {}}
        onInstalled={() => {}}
        initialError="manifest not found"
        initialErrorCode="manifest_not_found"
        initialPreview={{
          ok: true,
          warnings: ["插件包含会话钩子，Near 不会执行脚本"],
          manifest: {
            name: "mini",
            display_name: "Mini",
            version: "1",
            description: "",
            author: "",
            license: "",
            format: "claude",
          },
          skills: [],
          commands: [],
        }}
      />,
      </I18nextProvider>,
    );
    expect(html).toContain("插件包含会话钩子");
    expect(html).toContain("manifest not found (manifest_not_found)");
    expect(html).toContain(i18n.t("pluginImport.title", { ns: "marketplace" }));
    expect(html).toContain(i18n.t("pluginImport.chooseFolder", { ns: "marketplace" }));
  });
});

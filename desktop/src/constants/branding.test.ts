import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  APP_DISPLAY_NAME,
  APP_VERSION,
  LEGACY_META_DISPLAY_NAMES,
  META_AGENT_DISPLAY_NAME,
  resolveBrandingDisplayName,
} from "./branding";
import { currentAppVersion } from "../update/version-check";

describe("ED-060 FR-1 version probe consistency", () => {
  it("APP_VERSION matches desktop/package.json version (single source of truth, no drift)", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
      version?: unknown;
    };
    expect(typeof pkg.version).toBe("string");
    expect(currentAppVersion()).toBe(pkg.version);
    expect(APP_VERSION.replace(/^v/, "")).toBe(pkg.version);
  });
});

function desktopRootFile(...parts: string[]): string {
  return readFileSync(
    new URL(["../..", ...parts].join("/"), import.meta.url),
    "utf8",
  );
}

describe("ED-071 display name resolver", () => {
  it("falls back to Near when the env value is unset", () => {
    expect(resolveBrandingDisplayName(undefined)).toBe("Near");
  });

  it("falls back to Near for null, empty, and whitespace-only values", () => {
    expect(resolveBrandingDisplayName(null)).toBe("Near");
    expect(resolveBrandingDisplayName("")).toBe("Near");
    expect(resolveBrandingDisplayName("   ")).toBe("Near");
  });

  it("trims a provided display name", () => {
    expect(resolveBrandingDisplayName("  Acme Corp  ")).toBe("Acme Corp");
  });

  it("defaults both display constants to Near byte-identically", () => {
    expect(APP_DISPLAY_NAME).toBe("Near");
    expect(META_AGENT_DISPLAY_NAME).toBe("Near");
  });

  it("keeps the legacy Machi/meta alias set unchanged", () => {
    expect([...LEGACY_META_DISPLAY_NAMES].sort()).toEqual([
      "Machi",
      "machi",
      "meta",
    ]);
  });
});

describe("ED-071 packaging brand surface pins (structure only)", () => {
  it("pins productName and the artifact/Dmg macro propagation points", () => {
    expect(desktopRootFile("package.json")).toContain('"productName": "Near"');
    for (const yml of ["electron-builder.yml", "electron-builder.signing.yml"]) {
      const text = desktopRootFile(yml);
      expect(text).toContain("productName: Near");
      expect(text).toContain('title: "${productName}"');
      expect(text).toContain("${productName}-${version}-${arch}.${ext}");
      expect(text).toContain("${productName}-${version}-win-x64.${ext}");
      expect(text).toContain("icon: assets/icon.icns");
      expect(text).toContain("icon: assets/icon.ico");
      expect(text).toContain("background: assets/dmg-background.png");
    }
  });

  it("pins the bundled brand asset files on disk", () => {
    for (const asset of [
      "assets/icon.icns",
      "assets/icon.ico",
      "assets/icon.png",
      "assets/dmg-background.png",
      "assets/trayTemplate.png",
    ]) {
      expect(
        existsSync(new URL(["../..", asset].join("/"), import.meta.url)),
        asset,
      ).toBe(true);
    }
  });

  it("pins the static html titles as fixed surfaces", () => {
    expect(desktopRootFile("index.html")).toContain("<title>Near</title>");
    expect(desktopRootFile("electron/splash.html")).toContain(
      "<title>Near</title>",
    );
  });

  it("pins main-process chrome surfaces to the single display-name const", () => {
    const main = desktopRootFile("electron/main.ts");
    expect(main).toContain("app.setName(DESKTOP_DISPLAY_NAME)");
    expect(main).toContain("title: DESKTOP_DISPLAY_NAME");
    expect(main).toContain("tray.setToolTip(DESKTOP_DISPLAY_NAME)");
    expect(main).not.toContain('app.setName("Near")');
    expect(main).not.toContain('label: "AgenticX"');
  });
});

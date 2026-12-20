import { describe, expect, it } from "vitest";

import {
  buildSplashGlassOptions,
  buildSplashMouseIgnoreOptions,
  buildSplashWindowLayerOptions,
  calculateSplashBounds,
  focusSplashIfOpen,
} from "../electron/splash";

describe("splash window layer", () => {
  it("does not pin the startup splash above other desktop apps", () => {
    expect(buildSplashWindowLayerOptions()).toEqual({ alwaysOnTop: false });
  });

  it("uses theme-neutral native frosted glass on macOS and Windows", () => {
    expect(buildSplashGlassOptions("darwin")).toEqual({
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: true,
      roundedCorners: true,
      vibrancy: "hud",
      visualEffectState: "active",
    });
    expect(buildSplashGlassOptions("win32")).toEqual({
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: true,
      roundedCorners: true,
      backgroundMaterial: "acrylic",
    });
    expect(buildSplashGlassOptions("linux")).toEqual({
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: true,
      roundedCorners: true,
    });
  });

  it("lets clicks pass through the glass so the app underneath can come forward", () => {
    expect(buildSplashMouseIgnoreOptions()).toEqual({ ignore: true, forward: true });
    expect(buildSplashMouseIgnoreOptions({ fading: true })).toEqual({
      ignore: true,
      forward: true,
    });
  });

  it("keeps clicks on the splash only when an interactive control needs them", () => {
    expect(buildSplashMouseIgnoreOptions({ captureClicks: true })).toEqual({ ignore: false });
  });

  it("sizes the splash as a wide centered glass canvas across displays", () => {
    expect(
      calculateSplashBounds({ x: 0, y: 0, width: 1440, height: 900 }),
    ).toEqual({ x: 410, y: 258, width: 620, height: 384 });
    expect(
      calculateSplashBounds({ x: 0, y: 0, width: 1728, height: 1117 }),
    ).toEqual({ x: 501, y: 334, width: 726, height: 450 });
    expect(
      calculateSplashBounds({ x: 0, y: 0, width: 2560, height: 1440 }),
    ).toEqual({ x: 910, y: 491, width: 740, height: 459 });
  });

  it("does not focus a splash that was never created", () => {
    expect(focusSplashIfOpen()).toBe(false);
  });
});

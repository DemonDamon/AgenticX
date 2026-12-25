import { describe, expect, it } from "vitest";
import {
  DEFAULT_PROJECT_AVATAR,
  PROJECT_AVATAR_PRESETS,
  resolveProjectAvatarSrc,
} from "./project-avatars";

describe("project avatar presets", () => {
  it("provides exactly 8 local SVG presets with preset: keys", () => {
    expect(PROJECT_AVATAR_PRESETS).toHaveLength(8);
    expect(PROJECT_AVATAR_PRESETS.map((p) => p.id)).toEqual([
      "meadow",
      "horizon",
      "cloudsea",
      "prism",
      "orb",
      "ocean",
      "portal",
      "dunes",
    ]);
    expect(PROJECT_AVATAR_PRESETS.map((p) => p.key)).toEqual([
      "preset:meadow",
      "preset:horizon",
      "preset:cloudsea",
      "preset:prism",
      "preset:orb",
      "preset:ocean",
      "preset:portal",
      "preset:dunes",
    ]);
    expect(PROJECT_AVATAR_PRESETS.map((p) => p.label)).toEqual([
      "翠野晴空",
      "彩虹山谷",
      "云端之境",
      "光影棱镜",
      "琉璃水镜",
      "蔚蓝潮汐",
      "暮色光门",
      "暖阳山脊",
    ]);
    expect(DEFAULT_PROJECT_AVATAR).toBe("preset:meadow");
    for (const preset of PROJECT_AVATAR_PRESETS) {
      expect(preset.key).toBe(`preset:${preset.id}`);
      expect(preset.dataUrl.startsWith("data:image/svg+xml;utf8,")).toBe(true);
      const svg = decodeURIComponent(preset.dataUrl.slice("data:image/svg+xml;utf8,".length));
      expect(svg).toContain("<svg");
      // 100% 本地：不得引入任何外部图片/资源引用（xmlns 命名空间除外）。
      expect(svg).not.toMatch(/(?:href|src)\s*=\s*"https?:\/\//i);
      expect(svg).not.toMatch(/<image[\s>]/i);
      expect(svg.length).toBeGreaterThan(300);
    }
    // 8 款互不相同。
    expect(new Set(PROJECT_AVATAR_PRESETS.map((p) => p.dataUrl)).size).toBe(8);
  });

  it("resolves preset keys to their data URLs", () => {
    for (const preset of PROJECT_AVATAR_PRESETS) {
      expect(resolveProjectAvatarSrc(preset.key, "any-seed")).toBe(preset.dataUrl);
    }
  });

  it("passes through custom data / http(s) / absolute-path avatars unchanged", () => {
    const custom = [
      "data:image/png;base64,iVBORw0KGgo=",
      "data:image/jpeg;base64,/9j/abc",
      "https://cdn.example.com/avatar.png",
      "http://localhost:1234/avatar.png",
      "/static/avatars/p1.png",
    ];
    for (const url of custom) {
      expect(resolveProjectAvatarSrc(url, "seed-1")).toBe(url);
    }
  });

  it("deterministically falls back to a preset by seed hash for missing/unknown values", () => {
    const presetUrls = new Set(PROJECT_AVATAR_PRESETS.map((p) => p.dataUrl));
    for (const seed of ["team-1", "研发交付项目", "t-new", ""]) {
      const first = resolveProjectAvatarSrc(undefined, seed);
      expect(presetUrls.has(first)).toBe(true);
      expect(resolveProjectAvatarSrc(undefined, seed)).toBe(first);
      expect(resolveProjectAvatarSrc("", seed)).toBe(first);
      expect(resolveProjectAvatarSrc("preset:unknown", seed)).toBe(first);
    }
  });
});

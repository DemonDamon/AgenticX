import { describe, expect, it } from "vitest";

import { isArchivableStatus, mergeAdminFavorite } from "../ma-sessions-admin-write";

const KEPT = { topic: "keep", count: 0, note: null } as const;

describe("mergeAdminFavorite", () => {
  it("sets the two favorite keys and leaves the input unchanged", () => {
    const input = Object.freeze({ ...KEPT });
    const atIso = "2026-12-16T00:00:00.000Z";
    const merged = mergeAdminFavorite(input, true, atIso);
    expect(merged).toEqual({
      topic: "keep",
      count: 0,
      note: null,
      adminFavorite: true,
      adminFavoriteAt: atIso,
    });
    expect(merged).not.toBe(input);
    expect(input).toEqual({ topic: "keep", count: 0, note: null });
    expect(Object.keys(input)).not.toContain("adminFavorite");
  });

  it("removes only the two favorite keys", () => {
    const input = Object.freeze({
      ...KEPT,
      adminFavorite: true,
      adminFavoriteAt: "2026-01-01T00:00:00.000Z",
    });
    const merged = mergeAdminFavorite(input, false, "2026-12-16T00:00:00.000Z");
    expect(merged).toEqual({ topic: "keep", count: 0, note: null });
    expect(merged).not.toHaveProperty("adminFavorite");
    expect(merged).not.toHaveProperty("adminFavoriteAt");
    expect(input.adminFavorite).toBe(true);
    expect(input.adminFavoriteAt).toBe("2026-01-01T00:00:00.000Z");
  });
});

describe("isArchivableStatus", () => {
  it("rejects the two running statuses and accepts the other current statuses", () => {
    expect(isArchivableStatus("running")).toBe(false);
    expect(isArchivableStatus("rescheduling")).toBe(false);
    expect(isArchivableStatus("idle")).toBe(true);
    expect(isArchivableStatus("terminated")).toBe(true);
    expect(isArchivableStatus("archived")).toBe(true);
  });
});

// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ED-093: real SkillsPanel mount with the catalog hook stubbed to synthetic
// rows. No clicks: rendering must not trigger send/load/scan/publish calls.

const catalogSend = vi.fn(async () => true);
const catalogLoad = vi.fn();

const syntheticSkills = [
  {
    id: "sk_a",
    slug: "synth-alpha",
    displayName: "Synth Alpha",
    description: "",
    version: "1.0.0",
    bundleUri: "",
    bundleDigest: "",
    requiredCapabilities: [],
    shelfStatus: "published",
    metadataReadOnly: false,
    origin: "tenant",
    status: "active",
    scanVerdict: "safe",
    currentVersionId: "ver-current",
  },
  {
    id: "sk_b",
    slug: "synth-beta",
    displayName: "Synth Beta",
    description: "",
    version: "2.0.0",
    bundleUri: "",
    bundleDigest: "",
    requiredCapabilities: [],
    shelfStatus: "draft",
    metadataReadOnly: false,
    origin: "tenant",
    status: "disabled",
    scanVerdict: "dangerous",
  },
  {
    id: "sk_c",
    slug: "synth-gamma",
    displayName: "Synth Gamma",
    description: "",
    version: "0.1.0",
    bundleUri: "",
    bundleDigest: "",
    requiredCapabilities: [],
    shelfStatus: "deprecated",
    metadataReadOnly: false,
    origin: "tenant",
    status: "active",
    scanVerdict: null,
  },
];

vi.mock("./use-capability-catalog", () => ({
  useCapabilityCatalog: () => ({
    packs: [],
    skills: syntheticSkills,
    mcpServers: [],
    depts: [],
    users: [],
    groups: [],
    choices: [],
    grouped: { mcp: [], skill: [] },
    loading: false,
    load: catalogLoad,
    send: catalogSend,
  }),
  toggleId: (list: string[], id: string) =>
    list.includes(id) ? list.filter((existing) => existing !== id) : [...list, id],
}));

const stableT = (key: string) => key;
vi.mock("next-intl", () => ({
  useTranslations: () => stableT,
}));

import { SkillsPanel } from "./SkillsPanel";

let root: Root | undefined;
let container: HTMLDivElement | undefined;

function mountPanel(): HTMLDivElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(createElement(SkillsPanel));
  });
  return container;
}

function rowFor(slug: string): HTMLElement {
  const label = Array.from(container!.querySelectorAll("div")).find(
    (el) => el.childElementCount === 0 && el.textContent?.startsWith(`${slug} ·`),
  );
  const row = label?.parentElement?.parentElement;
  if (!row) throw new Error(`row not found for ${slug}`);
  return row;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  catalogSend.mockClear();
  catalogLoad.mockClear();
});

afterEach(async () => {
  if (root) {
    const current = root;
    await act(async () => {
      current.unmount();
    });
    root = undefined;
  }
  container?.remove();
  container = undefined;
  vi.unstubAllGlobals();
});

describe("SkillsPanel badges (offline mount, no interactions)", () => {
  it("shows verdict, status and shelf badges independently per row", () => {
    mountPanel();

    const alpha = rowFor("synth-alpha");
    expect(alpha.textContent).toContain("skills.verdict.safe");
    expect(alpha.textContent).toContain("status.active");
    expect(alpha.textContent).toContain("shelf.published");

    const beta = rowFor("synth-beta");
    expect(beta.textContent).toContain("skills.verdict.dangerous");
    expect(beta.textContent).toContain("status.disabled");
    expect(beta.textContent).toContain("shelf.draft");

    const gamma = rowFor("synth-gamma");
    expect(gamma.textContent).toContain("skills.scanNever");
    expect(gamma.textContent).toContain("status.active");
    expect(gamma.textContent).toContain("shelf.deprecated");

    expect(catalogSend).not.toHaveBeenCalled();
    expect(catalogLoad).not.toHaveBeenCalled();
  });
});

function buttonsByText(text: string): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll("button")).filter(
    (el) => el.textContent?.trim() === text,
  ) as HTMLButtonElement[];
}

async function flushAct(): Promise<void> {
  await act(async () => {});
  await act(async () => {});
}

describe("SkillsPanel version history and rollback (ED-091 wiring)", () => {
  it("test_editor_shows_version_history_and_rollback_action", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const versionRows = [
      {
        id: "ver-current",
        version: "1.0.0",
        shelfStatus: "published",
        scanVerdict: "safe",
        createdAt: "2026-01-03T00:00:00.000Z",
      },
      {
        id: "ver-old",
        version: "0.9.0",
        shelfStatus: "published",
        scanVerdict: "caution",
        createdAt: "2026-01-02T00:00:00.000Z",
      },
      {
        id: "ver-draft",
        version: "1.1.0",
        shelfStatus: "draft",
        scanVerdict: "safe",
        createdAt: "2026-01-04T00:00:00.000Z",
      },
    ];
    const fetchMock = vi.fn(async (input: unknown, init?: { method?: string }) => {
      const url = String(input);
      if (url.includes("/versions/rollback")) {
        return { ok: true, status: 200, json: async () => ({ code: "00000" }) } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: { versions: versionRows } }),
      } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    mountPanel();
    await flushAct();
    expect(fetchMock).not.toHaveBeenCalled();

    const editButtons = Array.from(rowFor("synth-alpha").querySelectorAll("button")).filter(
      (el) => el.textContent?.trim() === "actions.edit",
    ) as HTMLButtonElement[];
    expect(editButtons).toHaveLength(1);
    await act(async () => {
      editButtons[0]!.click();
    });
    await flushAct();
    await flushAct();

    expect(fetchMock).toHaveBeenCalledWith("/api/admin/skills/sk_a/versions");
    const bodyText = document.body.textContent ?? "";
    expect(bodyText).toContain("skills.versionsTitle");
    expect(bodyText).toContain("1.0.0");
    expect(bodyText).toContain("0.9.0");
    expect(bodyText).toContain("1.1.0");
    expect(bodyText).toContain("skills.currentVersion");

    // Only the published, non-dangerous, non-current row offers rollback.
    const rollbackButtons = buttonsByText("skills.rollback");
    expect(rollbackButtons).toHaveLength(1);

    await act(async () => {
      rollbackButtons[0]!.click();
    });
    await flushAct();
    expect(document.body.textContent).toContain("skills.rollbackConfirm");

    const confirmButtons = buttonsByText("actions.confirm");
    expect(confirmButtons).toHaveLength(1);
    await act(async () => {
      confirmButtons[0]!.click();
    });
    await flushAct();
    await flushAct();

    const rollbackCall = fetchMock.mock.calls.find(
      ([input]) => String(input) === "/api/admin/skills/sk_a/versions/rollback",
    );
    expect(rollbackCall).toBeDefined();
    expect(rollbackCall![1]?.method).toBe("POST");
    expect(JSON.parse((rollbackCall![1] as { body: string }).body)).toEqual({
      targetVersion: "0.9.0",
      expectedCurrentVersion: "1.0.0",
    });
  });
});

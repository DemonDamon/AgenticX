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

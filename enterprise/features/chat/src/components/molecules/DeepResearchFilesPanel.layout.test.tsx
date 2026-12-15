import * as React from "react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@agenticx/ui";
import { DeepResearchFilesPanel } from "./DeepResearchFilesPanel";
import { click, key, mount, setViewport } from "../../__tests__/viewport-test-utils";
async function flushTicks(times = 2) {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function installBlobCapture() {
  const blobs: Blob[] = [];
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = vi.fn((blob: Blob) => {
    blobs.push(blob);
    return "blob:fake";
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn() as typeof URL.revokeObjectURL;
  return {
    blobs,
    restore() {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    },
  };
}

function stubArtifactFetch(
  list: Array<Record<string, unknown>>,
  detailsById: Record<string, string>,
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = String(input);
      if (url.includes("/api/chat/sessions/")) {
        return { ok: true, json: async () => ({ data: { artifacts: list } }) };
      }
      for (const [id, content] of Object.entries(detailsById)) {
        if (url.includes(`/api/chat/artifacts/${id}`)) {
          const item = list.find((a) => a.id === id);
          return {
            ok: true,
            json: async () => ({
              data: { artifact: { id, path: item?.path, mimeType: item?.mimeType, content } },
            }),
          };
        }
      }
      return { ok: true, json: async () => ({ data: {} }) };
    }),
  );
}

function expectBytesEqual(actual: Uint8Array, expected: Uint8Array) {
  // Cross-realm typed arrays fail vitest deep equality despite identical
  // bytes ("no visual difference"); compare as plain number arrays.
  expect(Array.from(actual)).toEqual(Array.from(expected));
}

function parseStoreZip(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const entries = new Map<string, Uint8Array>();
  let offset = 0;
  while (offset + 30 <= bytes.length) {
    const sig = view.getUint32(offset, true);
    if (sig !== 0x04034b50) break;
    const compressedSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
    const dataStart = nameStart + nameLen + extraLen;
    entries.set(name, bytes.slice(dataStart, dataStart + compressedSize));
    offset = dataStart + compressedSize;
  }
  return entries;
}

describe("research files preview layout and pointer lifecycle", () => {
  let view: Awaited<ReturnType<typeof mount>> | undefined;
  beforeEach(() => {
    setViewport();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: { artifacts: [] } }) }));
  });
  afterEach(async () => { await view?.unmount(); view = undefined; vi.unstubAllGlobals(); document.body.style.cursor = ""; document.body.style.userSelect = ""; });
  const renderPanel = (close = vi.fn(), open = true) => <TooltipProvider><DeepResearchFilesPanel open={open} sessionId="synthetic-session" onOpenChange={close} /></TooltipProvider>;
  const pointer = async (target: EventTarget, type: string, clientX = 600) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX });
    await act(async () => { target.dispatchEvent(event); });
  };

  it("overlays small containers and restores a readable dock after a parent-only resize", async () => {
    const close = vi.fn(); view = await mount(renderPanel(close), 390);
    const panel = view.container.querySelector<HTMLElement>("aside")!;
    expect(panel.dataset.layout).toBe("overlay");
    expect(view.container.querySelector("[role=separator]")).toBeNull();
    await key("Escape"); expect(close).toHaveBeenCalledWith(false);
    await view.resize(1200);
    expect(panel.dataset.layout).toBe("docked");
    expect(Number(panel.dataset.panelWidth)).toBeGreaterThanOrEqual(360);
    expect(view.container.querySelector("[role=separator]")).not.toBeNull();
  });

  it("preserves keyboard resizing on a docked panel", async () => {
    view = await mount(renderPanel(), 1200);
    const panel = view.container.querySelector<HTMLElement>("aside")!;
    const handle = view.container.querySelector<HTMLElement>("[role=separator]")!;
    const before = Number(panel.dataset.panelWidth);
    await act(async () => { handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); });
    expect(Number(panel.dataset.panelWidth)).toBe(before + 16);
    await view.resize(1000);
    expect(Number(panel.dataset.panelWidth)).toBeLessThanOrEqual(680);
  });

  it("ends a drag on pointercancel and preserves the previous body styles", async () => {
    view = await mount(renderPanel(), 1200);
    document.body.style.cursor = "crosshair"; document.body.style.userSelect = "text";
    const panel = view.container.querySelector<HTMLElement>("aside")!;
    await pointer(view.container.querySelector("[role=separator]")!, "pointerdown");
    expect(document.body.style.cursor).toBe("col-resize");
    await pointer(window, "pointermove", 520);
    const width = panel.dataset.panelWidth;
    await pointer(window, "pointercancel");
    expect(document.body.style.cursor).toBe("crosshair"); expect(document.body.style.userSelect).toBe("text");
    await pointer(window, "pointermove", 400); expect(panel.dataset.panelWidth).toBe(width);
  });

  it.each(["overlay", "closed", "unmounted"])("removes an active drag when %s", async (ending) => {
    view = await mount(renderPanel(), 1200);
    await pointer(view.container.querySelector("[role=separator]")!, "pointerdown");
    if (ending === "overlay") await view.resize(500);
    else if (ending === "closed") await view.render(renderPanel(vi.fn(), false));
    else { await view.unmount(); view = undefined; }
    expect(document.body.style.cursor).toBe(""); expect(document.body.style.userSelect).toBe("");
    await pointer(window, "pointermove", 300);
    expect(document.body.style.cursor).toBe("");
  });

  it("keeps the close action reachable in the overlay", async () => {
    const close = vi.fn(); view = await mount(renderPanel(close), 500);
    await click(view.container.querySelector("[data-preview-close]")); expect(close).toHaveBeenCalledWith(false);
  });

  it.each([390, 1200])("previews markdown without think markup and downloads the display text (%ipx)", async (width) => {
    const RAW_MD = "<think>SECRET_THINK_SHOULD_NOT_SHOW</think>\n\n# 标题测试\n\n正文段落内容。";
    stubArtifactFetch(
      [
        { id: "a-md", path: "research/r1/report.md", title: "report.md", kind: "report", mimeType: "text/markdown", byteSize: 64, createdAt: "2026-12-15T00:00:00.000Z", runId: "r1" },
      ],
      { "a-md": RAW_MD },
    );
    const capture = installBlobCapture();
    try {
      setViewport(width, 800);
      view = await mount(renderPanel(), width);
      await flushTicks();
      const row = Array.from(view.container.querySelectorAll('[data-testid="deep-research-browse-file"]')).find((n) => n.textContent?.includes("report.md"))!;
      expect(row).toBeDefined();
      await click(row);
      await flushTicks();
      const previewText = view.container.querySelector("aside")?.textContent ?? "";
      expect(previewText).toContain("正文段落内容。");
      expect(previewText).not.toContain("SECRET_THINK_SHOULD_NOT_SHOW");
      const beforeDownload = capture.blobs.length;
      await click(view.container.querySelector("[aria-label='下载']")!);
      await flushTicks(1);
      expect(capture.blobs.length).toBe(beforeDownload + 1);
      const downloaded = new TextDecoder().decode(new Uint8Array(await capture.blobs[beforeDownload]!.arrayBuffer()));
      expect(downloaded).toContain("正文段落内容。");
      expect(downloaded).not.toContain("SECRET_THINK_SHOULD_NOT_SHOW");
    } finally {
      capture.restore();
    }
  });

  it.each([390, 1200])("downloads clean markdown byte-identically (%ipx)", async (width) => {
    const CLEAN_MD = "# 标题测试\n\n正文段落内容。";
    stubArtifactFetch(
      [
        { id: "a-clean", path: "research/r1/clean.md", title: "clean.md", kind: "report", mimeType: "text/markdown", byteSize: 32, createdAt: "2026-12-15T00:00:00.000Z", runId: "r1" },
      ],
      { "a-clean": CLEAN_MD },
    );
    const capture = installBlobCapture();
    try {
      setViewport(width, 800);
      view = await mount(renderPanel(), width);
      await flushTicks();
      await click(Array.from(view.container.querySelectorAll('[data-testid="deep-research-browse-file"]')).find((n) => n.textContent?.includes("clean.md"))!);
      await flushTicks();
      const beforeDownload = capture.blobs.length;
      await click(view.container.querySelector("[aria-label='下载']")!);
      await flushTicks(1);
      expect(capture.blobs.length).toBe(beforeDownload + 1);
      const bytes = new Uint8Array(await capture.blobs[beforeDownload]!.arrayBuffer());
      expectBytesEqual(bytes, new TextEncoder().encode(CLEAN_MD));
    } finally {
      capture.restore();
    }
  });

  it.each([390, 1200])("keeps HTML bytes intact on download and packs identical entries into ZIP (%ipx)", async (width) => {
    const RAW_HTML = "<html><body><h1>网页标题</h1><p>网页正文</p></body></html>";
    const CLEAN_MD = "# 标题测试\n\n正文段落内容。";
    stubArtifactFetch(
      [
        { id: "a-md", path: "research/r1/report.md", title: "report.md", kind: "report", mimeType: "text/markdown", byteSize: 32, createdAt: "2026-12-15T00:00:00.000Z", runId: "r1" },
        { id: "a-html", path: "research/r1/report.html", title: "report.html", kind: "report", mimeType: "text/html", byteSize: 64, createdAt: "2026-12-15T00:00:00.000Z", runId: "r1" },
      ],
      { "a-html": RAW_HTML, "a-md": CLEAN_MD },
    );
    const capture = installBlobCapture();
    try {
      setViewport(width, 800);
      view = await mount(renderPanel(), width);
      await flushTicks();
      await click(Array.from(view.container.querySelectorAll('[data-testid="deep-research-browse-file"]')).find((n) => n.textContent?.includes("report.html"))!);
      await flushTicks();
      const frame = view.container.querySelector("iframe");
      const srcdoc = frame?.getAttribute("srcdoc") ?? "";
      expect(srcdoc).toContain("<h1>网页标题</h1>");
      expect(srcdoc).toContain("<p>网页正文</p>");
      const beforeDownload = capture.blobs.length;
      await click(view.container.querySelector("[aria-label='下载']")!);
      await flushTicks(1);
      expect(capture.blobs.length).toBe(beforeDownload + 1);
      expectBytesEqual(
        new Uint8Array(await capture.blobs[beforeDownload]!.arrayBuffer()),
        new TextEncoder().encode(RAW_HTML),
      );

      await click(view.container.querySelector("[aria-label='返回全部文件']")!);
      await flushTicks(1);
      const beforeZip = capture.blobs.length;
      await click(view.container.querySelector("[aria-label='下载所有文件']")!);
      await flushTicks();
      expect(capture.blobs.length).toBe(beforeZip + 1);
      const zipEntries = parseStoreZip(new Uint8Array(await capture.blobs[beforeZip]!.arrayBuffer()));
      expect([...zipEntries.keys()].sort()).toEqual(["report.html", "report.md"]);
      expectBytesEqual(zipEntries.get("report.md")!, new TextEncoder().encode(CLEAN_MD));
      expectBytesEqual(zipEntries.get("report.html")!, new TextEncoder().encode(RAW_HTML));
    } finally {
      capture.restore();
    }
  });
});

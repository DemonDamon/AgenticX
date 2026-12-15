// @vitest-environment jsdom

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n/i18n";
import type { Message } from "../../store";
import { selectOpenableArtifactPath } from "../../utils/workspace-file-path";
import { officePreviewMime } from "../workspace/office-preview-kind";
import { WorkspaceFilePreview } from "../workspace/WorkspaceFilePreview";
import type { WorkspacePreview } from "../workspace/workspace-preview-types";
import { ToolCallCard } from "./ToolCallCard";

vi.mock("../workspace/DocxPreview", () => ({
  DocxPreview: () => <div>DOCX-LEAF-MARKER</div>,
}));
vi.mock("../workspace/SpreadsheetPreview", () => ({
  SpreadsheetPreview: () => <div>XLSX-LEAF-MARKER</div>,
}));
vi.mock("../workspace/PptxPreview", () => ({
  PptxPreview: () => <div>PPTX-LEAF-MARKER</div>,
}));
vi.mock("../workspace/PdfPreview", () => ({
  PdfPreview: () => <div>PDF-LEAF-MARKER</div>,
}));

function toolMessage(overrides: Partial<Message>): Message {
  return {
    id: "tool-1",
    role: "tool",
    toolName: "file_write",
    toolStatus: "done",
    toolArgs: { path: "/tmp/ws/report.txt" },
    content: "",
    ...overrides,
  };
}

function renderCard(message: Message) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ToolCallCard message={message} />
    </I18nextProvider>,
  );
}

describe("ToolCallCard process states", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
  });

  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, "agenticxDesktop");
  });

  it("folds running tool calls and expands to args and result", async () => {
    // bash_exec is the tool whose arguments are genuinely visible in this
    // UI: its command renders in the card title row even while folded.
    const bashToolMessage = (overrides: Partial<Message>): Message =>
      toolMessage({
        toolName: "bash_exec",
        toolArgs: { command: "echo ARGS-MARKER-7" },
        ...overrides,
      });
    const running = renderCard(bashToolMessage({ toolStatus: "running", content: "" }));
    expect(screen.getByText(/ARGS-MARKER-7/)).toBeTruthy();
    expect(screen.getByText(/运行中/)).toBeTruthy();
    expect(screen.queryByText("RESULT-MARKER-42")).toBeNull();

    running.rerender(
      <I18nextProvider i18n={i18n}>
        <ToolCallCard
          message={bashToolMessage({ toolStatus: "done", content: "RESULT-MARKER-42" })}
        />
      </I18nextProvider>,
    );
    expect(screen.queryByText(/运行中/)).toBeNull();
    expect(screen.queryByText("RESULT-MARKER-42")).toBeNull();
    // Arguments stay visible in the folded title.
    expect(screen.getByText(/ARGS-MARKER-7/)).toBeTruthy();

    fireEvent.click(screen.getByText(/ARGS-MARKER-7/));
    await waitFor(() => {
      expect(screen.getByText("RESULT-MARKER-42")).toBeTruthy();
    });
    expect(screen.getByText(/ARGS-MARKER-7/)).toBeTruthy();
  });

  it("merges tool errors without dumping the raw envelope", async () => {
    renderCard(
      toolMessage({
        toolName: "bash_exec",
        toolStatus: "error",
        toolArgs: { command: "definitely-missing-cmd-xyz" },
        content: "exit_code=127\nstdout:\n(empty)\nstderr:\nbash: definitely-missing-cmd-xyz: command not found",
      }),
    );

    expect(screen.queryByText(/exit_code=/)).toBeNull();
    fireEvent.click(screen.getByText(/definitely-missing-cmd-xyz/));
    await waitFor(() => {
      expect(screen.getByText(/command not found/)).toBeTruthy();
    });
    expect(screen.queryAllByText(/command not found/)).toHaveLength(1);
    expect(screen.queryByText(/exit_code=/)).toBeNull();
  });
});

describe("WorkspaceFilePreview dispatch and save-as source", () => {
  const copyLocalFileAs = vi.fn(async () => ({ ok: true }));

  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    copyLocalFileAs.mockClear();
    Object.assign(window, {
      agenticxDesktop: {
        copyLocalFileAs,
        loadLocalImageDataUrl: vi.fn(async () => ({
          ok: true,
          dataUrl: "data:image/png;base64,fake",
        })),
      },
    });
  });

  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(window, "agenticxDesktop");
  });

  it("dispatches five preview kinds to their leaf renderers and saves the selected source", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "ed069-preview-"));
    try {
      const root = path.join(base, "ws");
      fs.mkdirSync(root, { recursive: true });
      const names = ["report.docx", "report.xlsx", "report.pptx", "report.pdf", "report.png"];
      for (const name of names) {
        fs.writeFileSync(path.join(root, name), `ED069-NOFORMAT ${name}\n`, "utf8");
      }
      const taskspaces = [{ id: "default", label: "默认工作区", path: root }];
      const exists = (candidate: string) => fs.existsSync(candidate);
      const saveTitle = String(i18n.t("preview.saveAs", { ns: "workspace" }));

      const cases: Array<{ name: string; kind: "office" | "pdf" | "image"; leaf: string }> = [
        { name: "report.docx", kind: "office", leaf: "DOCX-LEAF-MARKER" },
        { name: "report.xlsx", kind: "office", leaf: "XLSX-LEAF-MARKER" },
        { name: "report.pptx", kind: "office", leaf: "PPTX-LEAF-MARKER" },
        { name: "report.pdf", kind: "pdf", leaf: "PDF-LEAF-MARKER" },
        { name: "report.png", kind: "image", leaf: "img" },
      ];

      for (const { name, kind, leaf } of cases) {
        const selected = selectOpenableArtifactPath(`${root}/default/${name}`, exists, taskspaces);
        if (!selected) throw new Error(`no openable path for ${name}`);
        const preview: WorkspacePreview =
          kind === "image"
            ? { kind: "image", path: name, absolutePath: selected, size: 8, mimeType: "image/png" }
            : kind === "pdf"
              ? { kind: "pdf", path: name, absolutePath: selected, size: 8, mimeType: "application/pdf", message: "BINARY-SHOULD-NOT-SHOW" }
              : { kind: "office", path: name, absolutePath: selected, size: 8, mimeType: officePreviewMime(name), message: "BINARY-SHOULD-NOT-SHOW" };
        const { container } = render(
          <I18nextProvider i18n={i18n}>
            <WorkspaceFilePreview
              layout="panel"
              preview={preview}
              copied={false}
              onCopy={() => undefined}
              onClose={() => undefined}
            />
          </I18nextProvider>,
        );
        if (kind === "image") {
          await waitFor(() => {
            expect(container.querySelector('img[src^="data:image/png"]')).toBeTruthy();
          });
        } else {
          await waitFor(() => {
            expect(screen.getByText(leaf)).toBeTruthy();
          });
        }
        expect(screen.queryByText("BINARY-SHOULD-NOT-SHOW")).toBeNull();
        const saveButton = container.querySelector(`button[title="${saveTitle}"]`);
        expect(saveButton).toBeTruthy();
        copyLocalFileAs.mockClear();
        fireEvent.click(saveButton as HTMLElement);
        await waitFor(() => {
          expect(copyLocalFileAs).toHaveBeenCalledWith({ sourcePath: selected });
        });
        cleanup();
      }
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

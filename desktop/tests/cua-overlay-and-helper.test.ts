import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electronMock = vi.hoisted(() => {
  const ipcHandlers = new Map<string, (event: unknown, payload: unknown) => unknown>();
  return {
    ipcHandlers,
    ipcMain: {
      handle: (channel: string, fn: (event: unknown, payload: unknown) => unknown) => {
        ipcHandlers.set(channel, fn);
      },
      removeHandler: (channel: string) => {
        ipcHandlers.delete(channel);
      },
    },
    BrowserWindow: class {
      constructor() {
        throw new Error("BrowserWindow must not be constructed at startup or in unit tests");
      }
    },
    screen: {
      getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1280, height: 800 } }),
    },
  };
});
vi.mock("electron", () => electronMock);

import {
  CuaOverlayManager,
  buildOverlayHtml,
  type OverlayAnnotation,
  type OverlayWindowLike,
} from "../electron/cua-overlay";
import { CuaHelperBridge, registerCuaIpcHandlers } from "../electron/cua-helper-bridge";

type MockOverlayWindow = OverlayWindowLike & {
  ignoreCalls: Array<{ ignore: boolean; options?: { forward?: boolean } }>;
  loadedHtml: string[];
  destroyed: boolean;
};

function createMockOverlayWindow(): MockOverlayWindow {
  const win: MockOverlayWindow = {
    ignoreCalls: [],
    loadedHtml: [],
    destroyed: false,
    setIgnoreMouseEvents(ignore: boolean, options?: { forward?: boolean }) {
      win.ignoreCalls.push({ ignore, options });
    },
    loadURL(url: string) {
      win.loadedHtml.push(url);
    },
    show() {},
    hide() {},
    destroy() {
      win.destroyed = true;
    },
    isDestroyed() {
      return win.destroyed;
    },
    close() {
      win.destroyed = true;
    },
  };
  return win;
}

function sampleAnnotation(overrides: Partial<OverlayAnnotation> = {}): OverlayAnnotation {
  return {
    kind: "ring",
    bbox: { x: 10, y: 20, width: 80, height: 40 },
    label: "Submit",
    ...overrides,
  };
}

async function startMockHelper(expectedToken: string): Promise<{
  dir: string;
  close: () => Promise<void>;
}> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agx-cua-helper-"));
  const server = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      let request: { id?: string; token?: string; method?: string; params?: Record<string, unknown> };
      try {
        request = JSON.parse(line) as typeof request;
      } catch {
        socket.write(`${JSON.stringify({ ok: false, error: "unknown_method" })}\n`);
        return;
      }
      if (request.token !== expectedToken) {
        socket.write(
          `${JSON.stringify({ id: request.id, ok: false, error: "auth_failed" })}\n`,
        );
        return;
      }
      if (request.method === "ping") {
        socket.write(
          `${JSON.stringify({ id: request.id, ok: true, result: { pong: true } })}\n`,
        );
        return;
      }
      if (request.method === "execute_action") {
        socket.write(
          `${JSON.stringify({
            id: request.id,
            ok: true,
            result: { executed: true, params: request.params ?? {} },
          })}\n`,
        );
        return;
      }
      if (request.method === "trust_app") {
        socket.write(
          `${JSON.stringify({
            id: request.id,
            ok: true,
            result: { trusted: request.params?.app ?? request.params?.name ?? "" },
          })}\n`,
        );
        return;
      }
      if (request.method === "preempt") {
        socket.write(
          `${JSON.stringify({ id: request.id, ok: true, result: { preempted: true } })}\n`,
        );
        return;
      }
      socket.write(
        `${JSON.stringify({ id: request.id, ok: false, error: "unknown_method" })}\n`,
      );
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("mock helper failed to bind tcp port");
  }
  fs.writeFileSync(
    path.join(dir, "cua_helper.endpoint"),
    JSON.stringify({
      transport: "tcp",
      host: "127.0.0.1",
      port: address.port,
      pid: process.pid,
    }),
    "utf8",
  );
  fs.writeFileSync(path.join(dir, "cua_helper.token"), expectedToken, { encoding: "utf8", mode: 0o600 });

  return {
    dir,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

const ENV_KEYS = ["AGX_CUA_HELPER_DIR", "AGX_CUA_HELPER_ENABLED"] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
  }
  electronMock.ipcHandlers.clear();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const previous = savedEnv[key];
    if (previous === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = previous;
    }
  }
});

describe("cua overlay and helper bridge", () => {
  it("buildOverlayHtml renders ring box callout and escapes script tags", () => {
    const html = buildOverlayHtml([
      sampleAnnotation({ kind: "ring", label: "Ring target" }),
      sampleAnnotation({ kind: "box", label: "Box target", bbox: { x: 40, y: 50, width: 90, height: 30 } }),
      sampleAnnotation({
        kind: "callout",
        label: "<script>alert(1)</script>",
        color: 'red" onclick="alert(1)',
        bbox: { x: 70, y: 80, width: 100, height: 36 },
      }),
    ]);

    expect(html).toContain("ring");
    expect(html).toContain("box");
    expect(html).toContain("callout");
    expect(html).toContain("Ring target");
    expect(html).toContain("Box target");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain('onclick="alert(1)"');
  });

  it("CuaOverlayManager lazily creates click-through window and clears cleanly", () => {
    const created: MockOverlayWindow[] = [];
    const manager = new CuaOverlayManager({
      createWindow: () => {
        const win = createMockOverlayWindow();
        created.push(win);
        return win;
      },
    });

    expect(created).toHaveLength(0);
    expect(manager.getActiveAnnotations()).toHaveLength(0);

    manager.showAnnotation(sampleAnnotation({ kind: "box", label: "Focus" }));

    expect(created).toHaveLength(1);
    expect(created[0]?.ignoreCalls).toEqual([{ ignore: true, options: { forward: true } }]);
    expect(manager.getActiveAnnotations()).toHaveLength(1);

    manager.clearAll();
    expect(manager.getActiveAnnotations()).toHaveLength(0);
    manager.destroy();
  });

  it("CuaHelperBridge communicates over local NDJSON socket with token auth", async () => {
    const token = crypto.randomBytes(16).toString("hex");
    const helper = await startMockHelper(token);
    process.env.AGX_CUA_HELPER_DIR = helper.dir;
    delete process.env.AGX_CUA_HELPER_ENABLED;

    try {
      const bridge = new CuaHelperBridge({ helperDir: helper.dir });
      const ping = await bridge.status();
      expect(ping.ok).toBe(true);

      const action = await bridge.executeAction({ action: "click", x: 12, y: 34 });
      expect(action.ok).toBe(true);

      const trusted = await bridge.trustApp("Notes");
      expect(trusted.ok).toBe(true);

      fs.writeFileSync(
        path.join(helper.dir, "cua_helper.token"),
        crypto.randomBytes(16).toString("hex"),
        "utf8",
      );
      const denied = await bridge.status();
      expect(denied.ok).toBe(false);
      expect(denied.error).toBe("auth_failed");
    } finally {
      await helper.close();
      fs.rmSync(helper.dir, { recursive: true, force: true });
    }
  });

  it("CuaHelperBridge degrades gracefully when helper is absent or disabled", async () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "agx-cua-empty-"));
    process.env.AGX_CUA_HELPER_DIR = emptyDir;
    delete process.env.AGX_CUA_HELPER_ENABLED;

    try {
      const absent = new CuaHelperBridge({ helperDir: emptyDir });
      await expect(absent.status()).resolves.toEqual({
        ok: false,
        error: "helper_unavailable",
        degraded: true,
      });
      await expect(absent.executeAction({ action: "click" })).resolves.toEqual({
        ok: false,
        error: "helper_unavailable",
        degraded: true,
      });

      process.env.AGX_CUA_HELPER_ENABLED = "0";
      const disabled = new CuaHelperBridge({ helperDir: emptyDir });
      await expect(disabled.status()).resolves.toEqual({
        ok: false,
        error: "helper_unavailable",
        degraded: true,
      });
      await expect(disabled.executeAction({ action: "click" })).resolves.toEqual({
        ok: false,
        error: "helper_unavailable",
        degraded: true,
      });
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  it("registerCuaIpcHandlers wires all 6 channels and clears overlay on preempt", async () => {
    const created: MockOverlayWindow[] = [];
    const overlayManager = new CuaOverlayManager({
      createWindow: () => {
        const win = createMockOverlayWindow();
        created.push(win);
        return win;
      },
    });
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "agx-cua-ipc-"));
    process.env.AGX_CUA_HELPER_DIR = emptyDir;
    delete process.env.AGX_CUA_HELPER_ENABLED;

    try {
      registerCuaIpcHandlers({
        overlayManager,
        helperBridge: new CuaHelperBridge({ helperDir: emptyDir }),
      });

      const channels = [
        "cua-helper:status",
        "cua-helper:action",
        "cua-helper:preempt",
        "cua-helper:trust-app",
        "cua-overlay:show",
        "cua-overlay:clear",
      ];
      for (const channel of channels) {
        expect(electronMock.ipcHandlers.has(channel)).toBe(true);
      }

      const show = electronMock.ipcHandlers.get("cua-overlay:show");
      const preempt = electronMock.ipcHandlers.get("cua-helper:preempt");
      expect(show).toBeTypeOf("function");
      expect(preempt).toBeTypeOf("function");

      await show?.({}, sampleAnnotation({ kind: "callout", label: "Step 1" }));
      expect(overlayManager.getActiveAnnotations()).toHaveLength(1);
      expect(created).toHaveLength(1);

      await preempt?.({}, { reason: "double_esc" });
      expect(overlayManager.getActiveAnnotations()).toHaveLength(0);
    } finally {
      overlayManager.destroy();
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});

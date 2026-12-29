/**
 * Electron main-process NDJSON client and IPC bridge for the local CUA Helper.
 *
 * Author: Damon Li
 */

import { ipcMain } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  CuaOverlayManager,
  type OverlayAnnotation,
  type OverlayAnnotationKind,
} from "./cua-overlay";

export type CuaHelperTransport = "unix" | "tcp";

export type CuaHelperEndpoint = {
  transport: CuaHelperTransport;
  socket_path?: string;
  host?: string;
  port?: number;
  pid: number;
};

export type CuaHelperResponse = {
  id?: string;
  ok: boolean;
  result?: Record<string, unknown>;
  error?: string;
  detail?: string;
  degraded?: boolean;
};

export type CuaHelperDiscovery = {
  endpoint: CuaHelperEndpoint;
  token: string;
};

export type CuaHelperBridgeOptions = {
  helperDir?: string;
  timeoutMs?: number;
};

export type RegisterCuaIpcHandlersOptions = {
  overlayManager?: CuaOverlayManager;
  helperBridge?: CuaHelperBridge;
};

const HELPER_UNAVAILABLE: CuaHelperResponse = {
  ok: false,
  error: "helper_unavailable",
  degraded: true,
};

const DEFAULT_TIMEOUT_MS = 2500;

let sharedOverlayManager: CuaOverlayManager | null = null;
let sharedHelperBridge: CuaHelperBridge | null = null;

export function resolveCuaHelperDir(explicitDir?: string): string {
  const fromArg = String(explicitDir ?? "").trim();
  if (fromArg) return fromArg;
  const fromEnv = String(process.env.AGX_CUA_HELPER_DIR ?? "").trim();
  if (fromEnv) return fromEnv;
  return path.join(os.homedir(), ".agenticx");
}

export function isCuaHelperEnabled(): boolean {
  return String(process.env.AGX_CUA_HELPER_ENABLED ?? "").trim() !== "0";
}

function parseTransport(value: unknown): CuaHelperTransport | null {
  if (value === "unix" || value === "tcp") return value;
  return null;
}

export function readCuaHelperDiscovery(dir?: string): CuaHelperDiscovery | null {
  const helperDir = resolveCuaHelperDir(dir);
  const endpointPath = path.join(helperDir, "cua_helper.endpoint");
  const tokenPath = path.join(helperDir, "cua_helper.token");
  try {
    if (!fs.existsSync(endpointPath) || !fs.existsSync(tokenPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(endpointPath, "utf8")) as Record<string, unknown>;
    const transport = parseTransport(parsed.transport);
    if (!transport) return null;
    const pid = typeof parsed.pid === "number" ? parsed.pid : Number(parsed.pid);
    if (!Number.isFinite(pid)) return null;
    const endpoint: CuaHelperEndpoint = {
      transport,
      pid,
    };
    if (typeof parsed.socket_path === "string" && parsed.socket_path.trim()) {
      endpoint.socket_path = parsed.socket_path;
    }
    if (typeof parsed.host === "string" && parsed.host.trim()) {
      endpoint.host = parsed.host;
    }
    if (typeof parsed.port === "number" && Number.isFinite(parsed.port)) {
      endpoint.port = parsed.port;
    } else if (typeof parsed.port === "string" && parsed.port.trim()) {
      const port = Number(parsed.port);
      if (Number.isFinite(port)) endpoint.port = port;
    }
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    if (!token) return null;
    return { endpoint, token };
  } catch {
    return null;
  }
}

function connectHelperSocket(endpoint: CuaHelperEndpoint): net.Socket {
  switch (endpoint.transport) {
    case "unix": {
      const socketPath = String(endpoint.socket_path ?? "").trim();
      if (!socketPath) {
        throw new Error("unix endpoint missing socket_path");
      }
      return net.connect({ path: socketPath });
    }
    case "tcp": {
      const host = String(endpoint.host ?? "127.0.0.1").trim() || "127.0.0.1";
      const port = Number(endpoint.port);
      if (!Number.isFinite(port) || port <= 0) {
        throw new Error("tcp endpoint missing port");
      }
      return net.connect({ host, port });
    }
    default: {
      const exhaustive: never = endpoint.transport;
      throw new Error(`unsupported transport: ${String(exhaustive)}`);
    }
  }
}

function parseHelperResponse(line: string): CuaHelperResponse {
  const parsed = JSON.parse(line) as Record<string, unknown>;
  const response: CuaHelperResponse = {
    ok: parsed.ok === true,
  };
  if (typeof parsed.id === "string") response.id = parsed.id;
  if (parsed.result && typeof parsed.result === "object" && !Array.isArray(parsed.result)) {
    response.result = parsed.result as Record<string, unknown>;
  }
  if (typeof parsed.error === "string") response.error = parsed.error;
  if (typeof parsed.detail === "string") response.detail = parsed.detail;
  if (typeof parsed.degraded === "boolean") response.degraded = parsed.degraded;
  return response;
}

export function sendCuaHelperRequest(
  endpoint: CuaHelperEndpoint,
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<CuaHelperResponse> {
  return new Promise((resolve) => {
    let settled = false;
    let socket: net.Socket | null = null;
    const finish = (response: CuaHelperResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket?.destroy();
      } catch {
        // ignore
      }
      resolve(response);
    };

    const timer = setTimeout(() => {
      finish({ ...HELPER_UNAVAILABLE, detail: "helper_timeout" });
    }, timeoutMs);

    try {
      socket = connectHelperSocket(endpoint);
    } catch (err) {
      finish({
        ...HELPER_UNAVAILABLE,
        detail: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      const payload = {
        id: crypto.randomBytes(8).toString("hex"),
        token,
        method,
        params,
      };
      socket?.write(`${JSON.stringify(payload)}\n`);
    });
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      const line = buffer.slice(0, newline).trim();
      if (!line) return;
      try {
        finish(parseHelperResponse(line));
      } catch (err) {
        finish({
          ...HELPER_UNAVAILABLE,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    });
    socket.on("error", (err) => {
      finish({
        ...HELPER_UNAVAILABLE,
        detail: err instanceof Error ? err.message : String(err),
      });
    });
    socket.on("close", () => {
      if (!settled) {
        finish({ ...HELPER_UNAVAILABLE, detail: "helper_closed" });
      }
    });
  });
}

export class CuaHelperBridge {
  private readonly helperDir?: string;
  private readonly timeoutMs: number;

  constructor(options: CuaHelperBridgeOptions = {}) {
    this.helperDir = options.helperDir;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async request(method: string, params: Record<string, unknown> = {}): Promise<CuaHelperResponse> {
    if (!isCuaHelperEnabled()) {
      return { ...HELPER_UNAVAILABLE };
    }
    const discovery = readCuaHelperDiscovery(this.helperDir);
    if (!discovery) {
      return { ...HELPER_UNAVAILABLE };
    }
    return sendCuaHelperRequest(
      discovery.endpoint,
      discovery.token,
      method,
      params,
      this.timeoutMs,
    );
  }

  status(): Promise<CuaHelperResponse> {
    return this.request("ping");
  }

  executeAction(params: Record<string, unknown> = {}): Promise<CuaHelperResponse> {
    return this.request("execute_action", params);
  }

  preempt(params: Record<string, unknown> = {}): Promise<CuaHelperResponse> {
    return this.request("preempt", params);
  }

  trustApp(appName: string, extra: Record<string, unknown> = {}): Promise<CuaHelperResponse> {
    return this.request("trust_app", { ...extra, app: appName });
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function parseOverlayKind(value: unknown): OverlayAnnotationKind | null {
  if (value === "ring" || value === "box" || value === "callout") return value;
  return null;
}

function parseOverlayAnnotation(payload: unknown): OverlayAnnotation | null {
  const raw = asRecord(payload);
  const kind = parseOverlayKind(raw.kind);
  const bboxRaw = asRecord(raw.bbox);
  if (!kind) return null;
  const x = Number(bboxRaw.x);
  const y = Number(bboxRaw.y);
  const width = Number(bboxRaw.width);
  const height = Number(bboxRaw.height);
  if (![x, y, width, height].every((n) => Number.isFinite(n))) return null;
  const annotation: OverlayAnnotation = {
    kind,
    bbox: { x, y, width, height },
    label: typeof raw.label === "string" ? raw.label : "",
  };
  if (typeof raw.id === "string") annotation.id = raw.id;
  if (typeof raw.stepIndex === "number") annotation.stepIndex = raw.stepIndex;
  if (typeof raw.color === "string") annotation.color = raw.color;
  if (typeof raw.durationMs === "number") annotation.durationMs = raw.durationMs;
  return annotation;
}

function getSharedOverlayManager(): CuaOverlayManager {
  if (!sharedOverlayManager) {
    sharedOverlayManager = new CuaOverlayManager();
  }
  return sharedOverlayManager;
}

function getSharedHelperBridge(): CuaHelperBridge {
  if (!sharedHelperBridge) {
    sharedHelperBridge = new CuaHelperBridge();
  }
  return sharedHelperBridge;
}

export function registerCuaIpcHandlers(options: RegisterCuaIpcHandlersOptions = {}): void {
  const overlayManager = options.overlayManager ?? getSharedOverlayManager();
  const helperBridge = options.helperBridge ?? getSharedHelperBridge();
  sharedOverlayManager = overlayManager;
  sharedHelperBridge = helperBridge;

  ipcMain.handle("cua-helper:status", async () => helperBridge.status());
  ipcMain.handle("cua-helper:action", async (_event, payload: unknown) =>
    helperBridge.executeAction(asRecord(payload)),
  );
  ipcMain.handle("cua-helper:preempt", async (_event, payload: unknown) => {
    overlayManager.clearAll();
    return helperBridge.preempt(asRecord(payload));
  });
  ipcMain.handle("cua-helper:trust-app", async (_event, payload: unknown) => {
    if (typeof payload === "string") {
      return helperBridge.trustApp(payload);
    }
    const raw = asRecord(payload);
    const appName = String(raw.app ?? raw.name ?? raw.appName ?? "").trim();
    return helperBridge.trustApp(appName, raw);
  });
  ipcMain.handle("cua-overlay:show", async (_event, payload: unknown) => {
    const annotation = parseOverlayAnnotation(payload);
    if (!annotation) {
      return { ok: false, error: "invalid_annotation" };
    }
    overlayManager.showAnnotation(annotation);
    return { ok: true, count: overlayManager.getActiveAnnotations().length };
  });
  ipcMain.handle("cua-overlay:clear", async () => {
    overlayManager.clearAll();
    return { ok: true };
  });
}

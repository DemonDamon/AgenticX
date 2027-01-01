/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "../../../i18n/i18n";
import { useAppStore } from "../../../store";
import { EnterpriseWorkerPanel } from "./EnterpriseWorkerPanel";

const studioFetchMock = vi.hoisted(() => vi.fn());

vi.mock("../../../utils/studio-fetch", () => ({
  studioFetch: (...args: unknown[]) => studioFetchMock(...args),
}));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const RUNNING = {
  enabled: true,
  running: true,
  ma_enabled: true,
  ma_environments: [{ id: "W1", name: "研发桌面" }],
  ma_work: [
    {
      work_id: "work-1",
      session_id: "sess-1",
      agent_id: "01JAGENTX",
      agent_version: 3,
      environment_id: "W1",
      started_at: "2026-10-26T08:00:00Z",
      workdir: "~/.agenticx/sessions/sess-1/work",
      interactive: false,
    },
  ],
  agents: [{ displayName: "旧助手" }],
  last_heartbeat_at: "2026-10-26T08:00:05Z",
  last_error: "上游超时",
};

describe("EnterpriseWorkerPanel", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh");
    useAppStore.setState({ apiToken: "tok" });
    studioFetchMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders environments and running work", async () => {
    studioFetchMock.mockResolvedValue(jsonResponse(RUNNING));
    render(<EnterpriseWorkerPanel />);
    expect(await screen.findByText("研发桌面")).toBeTruthy();
    expect(screen.getByText("01JAGENTv3")).toBeTruthy();
    expect(screen.getByText("企业分派")).toBeTruthy();
    expect(screen.getByText("~/.agenticx/sessions/sess-1/work")).toBeTruthy();
    expect(screen.getByText(/上游超时/)).toBeTruthy();
  });

  it("toggle accept switch is optimistic and rolls back on failure", async () => {
    let resolvePut: (response: Response) => void = () => undefined;
    studioFetchMock.mockImplementation(async (_path: string, init?: { method?: string }) => {
      if (init?.method === "PUT") {
        return new Promise<Response>((resolve) => {
          resolvePut = resolve;
        });
      }
      return jsonResponse({ enabled: false, running: false, ma_enabled: false });
    });
    render(<EnterpriseWorkerPanel />);
    const accept = await screen.findByRole("switch", { name: "让这台电脑承接企业智能体任务" });
    expect(accept.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(accept);
    await waitFor(() => {
      expect(accept.getAttribute("aria-checked")).toBe("true");
    });
    resolvePut(jsonResponse({ enabled: false }, 500));
    expect(await screen.findByText("保存失败（500）")).toBeTruthy();
    await waitFor(() => {
      expect(accept.getAttribute("aria-checked")).toBe("false");
    });
  });

  it("toggle ma switch sends ma_enabled", async () => {
    studioFetchMock.mockImplementation(async (_path: string, init?: { method?: string; body?: string }) => {
      if (init?.method === "PUT") {
        return jsonResponse({ enabled: false, running: false, ma_enabled: true, ma_environments: [] });
      }
      return jsonResponse({ enabled: false, running: false, ma_enabled: false });
    });
    render(<EnterpriseWorkerPanel />);
    const ma = await screen.findByRole("switch", { name: "承接托管智能体任务" });
    fireEvent.click(ma);
    await waitFor(() => {
      const put = studioFetchMock.mock.calls.find((call) => (call[1] as { method?: string } | undefined)?.method === "PUT");
      expect(put).toBeTruthy();
      expect(JSON.parse(String((put?.[1] as { body?: string }).body))).toEqual({ ma_enabled: true });
    });
  });

  it("uses SettingsSwitch", async () => {
    studioFetchMock.mockResolvedValue(jsonResponse({ enabled: false, running: false }));
    render(<EnterpriseWorkerPanel />);
    expect(await screen.findAllByRole("switch")).toHaveLength(3);
  });

  it("lists discoverable local tools as checkboxes", async () => {
    studioFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/api/enterprise-edge/status")) {
        return jsonResponse({
          enabled: true,
          connected: true,
          caller_scope: "self",
          expires_at: "",
          shares: [],
          pending: [],
          available_tools: [
            { name: "echo", write: false, local_name: "echo-fixture" },
            { name: "write_echo", write: true, local_name: "echo-fixture" },
          ],
        });
      }
      return jsonResponse({ enabled: false, running: false });
    });
    render(<EnterpriseWorkerPanel />);
    expect(await screen.findByRole("checkbox", { name: "echo" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "write_echo" })).toBeTruthy();
    expect(screen.queryByText("/secret")).toBeNull();
  });

  it("saves checked tools and expiry hours", async () => {
    studioFetchMock.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (init?.method === "PUT" && String(path).includes("/api/enterprise-edge/share")) {
        const body = JSON.parse(String(init.body || "{}")) as {
          shares?: Array<{ local_name?: string; tools?: Array<{ name?: string }> }>;
          expires_at?: string;
        };
        return jsonResponse({
          enabled: true,
          connected: true,
          caller_scope: "department",
          expires_at: body.expires_at,
          shares: body.shares || [],
          pending: [],
          available_tools: [
            { name: "echo", write: false, local_name: "echo-fixture" },
            { name: "write_echo", write: true, local_name: "echo-fixture" },
          ],
        });
      }
      if (String(path).includes("/api/enterprise-edge/status")) {
        return jsonResponse({
          enabled: true,
          connected: true,
          caller_scope: "department",
          expires_at: "",
          shares: [],
          pending: [],
          available_tools: [
            { name: "echo", write: false, local_name: "echo-fixture" },
            { name: "write_echo", write: true, local_name: "echo-fixture" },
          ],
        });
      }
      return jsonResponse({ enabled: false, running: false });
    });
    render(<EnterpriseWorkerPanel />);
    const echo = await screen.findByRole("checkbox", { name: "echo" });
    fireEvent.click(echo);
    const hours = screen.getByLabelText("有效期（小时）");
    fireEvent.change(hours, { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "保存共享" }));
    await waitFor(() => {
      const put = studioFetchMock.mock.calls.find(
        (call) =>
          String(call[0]).includes("/api/enterprise-edge/share") &&
          (call[1] as { method?: string } | undefined)?.method === "PUT" &&
          String((call[1] as { body?: string }).body || "").includes("shares"),
      );
      expect(put).toBeTruthy();
      const body = JSON.parse(String((put?.[1] as { body?: string }).body));
      expect(body.shares[0].local_name).toBe("echo-fixture");
      expect(body.shares[0].tools.map((tool: { name: string }) => tool.name)).toEqual(["echo"]);
      expect(typeof body.expires_at).toBe("string");
      expect(JSON.stringify(body)).not.toContain("command");
    });
    expect(await screen.findByText("echo-fixture")).toBeTruthy();
  });

  it("renders already registered share names", async () => {
    studioFetchMock.mockImplementation(async (path: string) => {
      if (String(path).includes("/api/enterprise-edge/status")) {
        return jsonResponse({
          enabled: true,
          connected: true,
          shares: [{ local_name: "echo-fixture", tools: [{ name: "echo" }] }],
          available_tools: [{ name: "echo", write: false, local_name: "echo-fixture" }],
        });
      }
      return jsonResponse({ enabled: false, running: false });
    });
    render(<EnterpriseWorkerPanel />);
    expect(await screen.findByText("echo-fixture")).toBeTruthy();
    expect(screen.queryByText("尚未选择要共享的本机工具")).toBeNull();
  });
});

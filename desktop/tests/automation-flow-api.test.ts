import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isTeamRouteMissing, listTeams } from "../src/components/teams/api";
import { getFlowRun, listFlows } from "../src/components/automation/flow-api";
import {
  flowFailureTextKey,
  isFlowTask,
  runNowHintKey,
} from "../src/components/automation/flow-task";

const { studioFetchMock } = vi.hoisted(() => ({
  studioFetchMock: vi.fn(),
}));

vi.mock("../src/utils/studio-fetch", () => ({
  studioFetch: (...args: unknown[]) => studioFetchMock(...args),
}));

const RUN = {
  run_id: "r1",
  team_id: "t1",
  flow_id: "f1",
  status: "waiting_human",
  current_node_id: "n2",
  node_runs: {
    n1: { status: "succeeded", attempts: 1, output_summary: "草稿" },
    n2: { status: "running", attempts: 1, output_summary: "" },
  },
  artifact_refs: [],
  error: null,
  created_at: "2026-12-18T01:00:00.000Z",
  updated_at: "2026-12-18T01:05:00.000Z",
};

type Call = [string, (RequestInit & { apiToken?: string; headers?: Record<string, string> })?];

function okJson(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

function errJson(status: number, statusText: string, body: unknown): Response {
  return {
    ok: false,
    status,
    statusText,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

describe("automation flow api and helpers (renderer)", () => {
  beforeEach(() => {
    studioFetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("listFlowsAndTeamsFollowStudioContract", async () => {
    const flows = [{ flow_id: "f1", team_id: "t1", name: "周报流程", description: "" }];
    studioFetchMock.mockImplementation(async (path: string) => {
      if (path === "/api/teams") return okJson({ teams: [{ id: "t1", name: "一组" }] });
      if (path === "/api/flows?team_id=t1") return okJson({ flows });
      throw new Error(`unexpected request ${path}`);
    });

    const listed = await listFlows("tok", "t1");
    const teams = await listTeams("tok");

    expect(listed).toEqual(flows);
    expect(teams).toEqual([{ id: "t1", name: "一组" }]);
    expect(studioFetchMock.mock.calls.map((call) => (call as Call)[0])).toEqual([
      "/api/flows?team_id=t1",
      "/api/teams",
    ]);
    for (const call of studioFetchMock.mock.calls as Call[]) {
      expect(call[1]?.method ?? "GET").toBe("GET");
      expect(call[1]?.apiToken).toBe("tok");
    }

    studioFetchMock.mockReset();
    studioFetchMock.mockResolvedValueOnce(errJson(404, "Not Found", { detail: "Not Found" }));
    let caught: unknown;
    try {
      await listFlows("tok", "t1");
      throw new Error("expected listFlows to reject");
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({ status: 404, detail: "Not Found" });
    expect(isTeamRouteMissing(caught)).toBe(true);
  });

  it("listFlowsEncodesTeamIdAndReturnsEmptyListWhenFlowsMissing", async () => {
    studioFetchMock.mockResolvedValue(okJson({}));
    expect(await listFlows("tok", "a/b c")).toEqual([]);
    expect((studioFetchMock.mock.calls[0] as Call)[0]).toBe("/api/flows?team_id=a%2Fb%20c");
  });

  it("runNowHintSelectsFlowCopyForFlowTasks", () => {
    expect(runNowHintKey({ action: { type: "run_flow", team_id: "t1", flow_id: "f1" } })).toBe(
      "automation.flow.runTriggered",
    );
    expect(runNowHintKey({})).toBe("automation.runTriggered");
    expect(runNowHintKey({ action: { type: "other" } })).toBe("automation.runTriggered");
    expect(runNowHintKey({ action: null })).toBe("automation.runTriggered");
  });

  it("isFlowTaskAppliesTheSameShapeRuleAsTheMainProcess", () => {
    // Same cases as readAutomationFlowAction in tests/automation-flow-run.test.ts.
    expect(isFlowTask({})).toBe(false);
    expect(isFlowTask({ action: undefined })).toBe(false);
    expect(isFlowTask({ action: null })).toBe(false);
    expect(isFlowTask({ action: { type: "run_flow" } })).toBe(false);
    expect(isFlowTask({ action: { type: "run_flow", team_id: "t1", flow_id: "" } })).toBe(false);
    expect(isFlowTask({ action: { type: "run_flow", team_id: "t1", flow_id: "f1" } })).toBe(true);
  });

  it("flowFailureTextKeyMapsEveryFailureCode", () => {
    expect(flowFailureTextKey("network_error")).toBe("automation.flow.failureReason.network_error");
    expect(flowFailureTextKey("flow_api_unavailable")).toBe(
      "automation.flow.failureReason.flow_api_unavailable",
    );
  });

  it("getFlowRunReadsRunRecord", async () => {
    studioFetchMock.mockResolvedValueOnce(okJson({ run: RUN }));
    const run = await getFlowRun("tok", "r1");
    expect(run).toEqual(RUN);
    expect(studioFetchMock).toHaveBeenCalledTimes(1);
    const call = studioFetchMock.mock.calls[0] as Call;
    expect(call[0]).toBe("/api/flows/runs/r1");
    expect(call[1]?.method ?? "GET").toBe("GET");
    expect(call[1]?.apiToken).toBe("tok");
  });

  it("getFlowRunEncodesRunIdAndSurfacesErrors", async () => {
    studioFetchMock.mockResolvedValueOnce(okJson({ run: RUN }));
    await getFlowRun("tok", "a/b c");
    expect((studioFetchMock.mock.calls[0] as Call)[0]).toBe("/api/flows/runs/a%2Fb%20c");

    studioFetchMock.mockResolvedValueOnce(errJson(404, "Not Found", { detail: "flow_run_not_found" }));
    await expect(getFlowRun("tok", "r_missing")).rejects.toMatchObject({
      status: 404,
      detail: "flow_run_not_found",
    });
  });
});

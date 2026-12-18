import type { FlowRun, FlowRunStatus } from "./flow-types";

export const FLOW_RUN_POLL_INTERVAL_MS = 1500;
export const FLOW_RUN_TERMINAL_STATUSES: ReadonlySet<FlowRunStatus> = new Set([
  "succeeded",
  "failed",
  "returned",
  "cancelled",
]);

export function isFlowRunTerminal(run: FlowRun): boolean {
  return FLOW_RUN_TERMINAL_STATUSES.has(run.status);
}

export type RunPollerOptions = {
  fetchRun: (runId: string) => Promise<FlowRun>;
  onRun: (run: FlowRun) => void;
  onError: (err: unknown) => void;
  intervalMs?: number;
  setInterval?: (handler: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
};

export type RunPoller = { start: (run: FlowRun) => void; stop: () => void; isActive: () => boolean };

function isRunMissingError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const candidate = err as { status?: unknown; detail?: unknown };
  return candidate.status === 404 && candidate.detail === "flow_run_not_found";
}

export function createRunPoller(options: RunPollerOptions): RunPoller {
  const setTimer =
    options.setInterval ?? ((handler: () => void, ms: number) => window.setInterval(handler, ms));
  const clearTimer = options.clearInterval ?? ((handle: unknown) => window.clearInterval(handle as number));
  let handle: unknown = null;
  let generation = 0;
  let inFlight = false;
  let runId = "";

  const stop = () => {
    // 递增代号后，之前发出的请求即使返回也会被丢弃。
    generation += 1;
    if (handle !== null) {
      clearTimer(handle);
      handle = null;
    }
  };

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    const tickGeneration = generation;
    try {
      const run = await options.fetchRun(runId);
      if (tickGeneration !== generation) return;
      options.onRun(run);
      if (isFlowRunTerminal(run)) stop();
    } catch (err) {
      if (tickGeneration !== generation) return;
      options.onError(err);
      if (isRunMissingError(err)) stop();
    } finally {
      inFlight = false;
    }
  };

  return {
    start(run: FlowRun) {
      stop();
      runId = run.run_id;
      options.onRun(run);
      if (isFlowRunTerminal(run)) return;
      handle = setTimer(() => void tick(), options.intervalMs ?? FLOW_RUN_POLL_INTERVAL_MS);
    },
    stop,
    isActive: () => handle !== null,
  };
}

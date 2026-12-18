import { useCallback, useEffect, useRef, useState } from "react";
import { getFlowRun, isFlowRunNotFound } from "./api";
import { createRunPoller, type RunPoller } from "./run-poller";
import type { FlowRun } from "./flow-types";

export type FlowRunErrorKey = "runMissing" | "loadFailed";

export type FlowRunState = {
  run: FlowRun | null;
  /** 轮询出错时的文案键：runMissing 对应 teams.flows.error.runMissing，loadFailed 对应 teams.flows.loadFailed。 */
  errorKey: FlowRunErrorKey | null;
  /** 用接口返回的 run 更新界面并重新开始计时；run 是终态时只更新界面。 */
  track: (run: FlowRun) => void;
  /** 停止计时并清空运行记录（切换流程或返回列表时调用）。 */
  reset: () => void;
};

export function useFlowRun(apiToken: string): FlowRunState {
  const [run, setRun] = useState<FlowRun | null>(null);
  const [errorKey, setErrorKey] = useState<FlowRunErrorKey | null>(null);
  const pollerRef = useRef<RunPoller | null>(null);
  const mountedRef = useRef(true);
  const apiTokenRef = useRef(apiToken);
  apiTokenRef.current = apiToken;

  if (pollerRef.current === null) {
    pollerRef.current = createRunPoller({
      fetchRun: (runId) => getFlowRun(apiTokenRef.current, runId),
      onRun: (next) => {
        if (!mountedRef.current) return;
        setRun(next);
        setErrorKey(null);
      },
      onError: (err) => {
        if (!mountedRef.current) return;
        setErrorKey(isFlowRunNotFound(err) ? "runMissing" : "loadFailed");
      },
    });
  }

  useEffect(() => {
    mountedRef.current = true;
    const poller = pollerRef.current;
    return () => {
      mountedRef.current = false;
      poller?.stop();
    };
  }, []);

  const track = useCallback((next: FlowRun) => {
    if (!mountedRef.current) return;
    setErrorKey(null);
    pollerRef.current?.start(next);
  }, []);

  const reset = useCallback(() => {
    pollerRef.current?.stop();
    if (!mountedRef.current) return;
    setRun(null);
    setErrorKey(null);
  }, []);

  return { run, errorKey, track, reset };
}
